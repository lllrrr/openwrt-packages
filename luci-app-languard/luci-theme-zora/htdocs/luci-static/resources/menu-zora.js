'use strict';
'require baseclass';
'require ui';
'require rpc';
'require uci';
'require zora.i18n as zi18n';
'require zora.rpc as zrpc';

var callZoraPrefsSet = rpc.declare({ object: 'zora.core', method: 'prefsset', params: ['payload'] });
var callZoraUpdateCheck = rpc.declare({ object: 'zora.core', method: 'updatecheck', params: ['force'] });
var callZoraUpdateStatus = rpc.declare({ object: 'zora.core', method: 'updatestatus' });
var callZoraUpdateApply = rpc.declare({ object: 'zora.core', method: 'updateapply', params: ['version'] });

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

function Ltxt(zh, en) {
	return isEn() ? en : zh;
}

function escHtml(s) {
	return String(s == null ? '' : s)
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
}

function prefersReducedMotion() {
	return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
}

function syncLuciLangDirect(pref) {
	var p = (pref === 'zh' || pref === 'en' || pref === 'auto') ? pref : 'auto';
	var recordLastLuciLang = function(target) {
		try {
			if (target === 'zh_cn') localStorage.setItem('zora_last_luci_lang', 'zh-cn');
			else if (target === 'zh_tw') localStorage.setItem('zora_last_luci_lang', 'zh-tw');
			else if (target === 'en') localStorage.setItem('zora_last_luci_lang', 'en');
			else localStorage.removeItem('zora_last_luci_lang');
		} catch (e) {}
	};
	if (!uci || typeof uci.load !== 'function') {
		return Promise.resolve(false);
	}
	return uci.load('luci').then(function() {
		var cur = String(uci.get('luci', 'main', 'lang') || '').trim();
		var target = (p === 'auto') ? 'auto' : (p === 'en' ? 'en' : (cur === 'zh_tw' ? 'zh_tw' : 'zh_cn'));
		if (cur === target) {
			recordLastLuciLang(target);
			return false;
		}
		uci.set('luci', 'main', 'lang', target);
		return Promise.resolve(uci.save()).then(function() {
			return uci.apply();
		}).then(function() {
			recordLastLuciLang(target);
			return true;
		});
	}).catch(function() {
		return false;
	});
}

function renderMarkdown(md) {
	var raw = String(md == null ? '' : md).replace(/\u0000/g, '').replace(/\r\n?/g, '\n');
	if (!raw.trim()) return '';

	var formatEmphasis = function(text) {
		return text
			.replace(/\*\*([^\s*](?:(?!\*\*)[^\n])*?[^\s*]|[^\s*])\*\*/g, '<strong>$1</strong>')
			.replace(/(^|[^*])\*([^\s*](?:[^*\n]*?[^\s*])?)\*(?!\*)/g, '$1<em>$2</em>');
	};

	var formatInline = function(escapedLine) {
		var codeSlots = [];
		var s = escapedLine.replace(/`([^`\n]+)`/g, function(_, code) {
			var idx = codeSlots.length;
			codeSlots.push('<code>' + code + '</code>');
			return '\u0000ZC' + idx + '\u0000';
		});

		var linkSlots = [];
		s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, function(m, label, url) {
			if (!/^https?:\/\//i.test(url) || /&(?:quot|#39|lt|gt);/i.test(url)) {
				return m;
			}
			var idx = linkSlots.length;
			linkSlots.push('<a href="' + url + '" target="_blank" rel="noopener noreferrer">' + formatEmphasis(label) + '</a>');
			return '\u0000ZL' + idx + '\u0000';
		});

		s = formatEmphasis(s);
		s = s.replace(/\u0000ZL(\d+)\u0000/g, function(_, idx) { return linkSlots[Number(idx)] || ''; });
		s = s.replace(/\u0000ZC(\d+)\u0000/g, function(_, idx) { return codeSlots[Number(idx)] || ''; });
		return s;
	};

	var lines = escHtml(raw).split('\n');
	var out = [];
	var i = 0;

	var isBlockStart = function(line) {
		return /^\s*```/.test(line) ||
			/^\s*#{1,6}\s+/.test(line) ||
			/^\s*(?:---+|___+|\*\*\*+)\s*$/.test(line) ||
			/^\s*&gt;(?:\s|$)/.test(line) ||
			/^\s*[-*•]\s+/.test(line) ||
			/^\s*\d+\.\s+/.test(line);
	};

	while (i < lines.length) {
		var line = lines[i];

		if (/^\s*$/.test(line)) {
			i++;
			continue;
		}

		// Fenced code block
		if (/^\s*```([a-zA-Z0-9_+-]*)\s*$/.test(line)) {
			i++;
			var codeLines = [];
			while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
				codeLines.push(lines[i]);
				i++;
			}
			if (i < lines.length) i++;
			out.push('<pre><code>' + codeLines.join('\n') + '</code></pre>');
			continue;
		}

		// Horizontal rule
		if (/^\s*(?:---+|___+|\*\*\*+)\s*$/.test(line)) {
			out.push('<hr>');
			i++;
			continue;
		}

		// Heading (#..####)
		var hMatch = line.match(/^\s*(#{1,6})\s+(.+?)\s*#*$/);
		if (hMatch) {
			var tag = hMatch[1].length <= 2 ? 'h3' : 'h4';
			out.push('<' + tag + '>' + formatInline(hMatch[2]) + '</' + tag + '>');
			i++;
			continue;
		}

		// Blockquote
		if (/^\s*&gt;(?:\s|$)/.test(line)) {
			var qLines = [];
			while (i < lines.length) {
				var qm = lines[i].match(/^\s*&gt;(?:\s?(.*))?$/);
				if (!qm) break;
				qLines.push(formatInline(qm[1] || ''));
				i++;
			}
			out.push('<blockquote>' + qLines.join('<br>') + '</blockquote>');
			continue;
		}

		// Unordered list
		if (/^\s*[-*•]\s+/.test(line)) {
			var ulItems = [];
			while (i < lines.length) {
				var um = lines[i].match(/^\s*[-*•]\s+(.+)$/);
				if (!um) break;
				ulItems.push('<li>' + formatInline(um[1]) + '</li>');
				i++;
			}
			out.push('<ul>' + ulItems.join('') + '</ul>');
			continue;
		}

		// Ordered list
		if (/^\s*\d+\.\s+/.test(line)) {
			var olItems = [];
			while (i < lines.length) {
				var om = lines[i].match(/^\s*\d+\.\s+(.+)$/);
				if (!om) break;
				olItems.push('<li>' + formatInline(om[1]) + '</li>');
				i++;
			}
			out.push('<ol>' + olItems.join('') + '</ol>');
			continue;
		}

		// Paragraph
		var pLines = [];
		while (i < lines.length && !/^\s*$/.test(lines[i]) && !isBlockStart(lines[i])) {
			pLines.push(formatInline(lines[i].trim()));
			i++;
		}
		if (pLines.length) {
			out.push('<p>' + pLines.join('<br>') + '</p>');
		}
	}

	return out.join('');
}

function getZoraTabs() {
	return [
		{ id: 'dashboard',           label: T('nav.dashboard'),                                      kbd: 'Overview', search: 'zora dashboard overview bento 总览 仪表盘' },
		{ id: 'edit',                label: T('nav.layout_title'),                                   kbd: 'Layout',   search: 'edit layout bento 编排 布局 模块' },
		{ id: 'settings:appearance', label: T('nav.settings') + ' · ' + T('settings.appearance_full'), kbd: 'Theme',  search: 'settings appearance theme poll 刷新 外观 主题 回退' },
		{ id: 'settings:guard',      label: T('nav.settings') + ' · ' + T('settings.guard_full'),    kbd: 'Guard',    search: 'settings guard auto ban proxy ip domain whitelist schedule 防爆破 反代 黑名单 域名 白名单 定时' },
		{ id: 'settings:feeds',      label: T('nav.settings') + ' · ' + T('settings.feeds_full'),    kbd: 'Feeds',    search: 'settings feeds upload 订阅 黑名单 上传' },
		{ id: 'settings:qos',        label: T('nav.settings') + ' · ' + T('settings.qos_full'),      kbd: 'QoS',      search: 'settings qos dscp game udp qosmate 分流 优先级' },
		{ id: 'settings:wg',         label: T('nav.settings') + ' · ' + T('settings.wg_full'),       kbd: 'WG',       search: 'settings wireguard wg-home vpn 隧道 二维码' },
		{ id: 'settings:system',     label: T('nav.settings') + ' · ' + T('settings.system_full'),   kbd: 'System',   search: 'settings notify bark telegram selfcheck stun backup update 通知 自检 备份 更新' },
		{ id: 'settings:logs',       label: T('nav.settings') + ' · ' + T('settings.logs_full'),     kbd: 'Logs',     search: 'settings logs audit events syslog debug error warn info 日志 审计 登录 调试 错误 告警' }
	];
}

var _zoraSyncAllSegs = function() {};
var _zoraEnhanceSelects = function() {};
var _zoraSyncScrollFades = function() {};

function initAutoHideScrollbars() {
	if (window.__zoraScrollInit) return _zoraSyncScrollFades;
	window.__zoraScrollInit = true;

	var SCROLL_FADE_SEL = '.bento-body, .zora-ut-scroll, .zora-dh-axis, .ztd-dev-list, .zora-scroll-table, .zora-evlog-list, .zora-gd-dev-list, .zora-ad-pri-wrap, .zora-menu-grid, .cmd-results, .zora-cls-combo-list, .zora-upd-notes, .zora-cselect-menu, .zora-cselect-list, .zora-check-grid, .zora-sig-list';
	var timers = new WeakMap();
	var heldEls = new Set();
	var lastUserScrollAt = 0;
	var pointerDown = false;
	var fadeRafId = 0;
	var fadeResizeTimer = 0;
	var SCROLL_KEYS = {
		ArrowUp: 1, ArrowDown: 1, ArrowLeft: 1, ArrowRight: 1,
		PageUp: 1, PageDown: 1, Home: 1, End: 1, ' ': 1, Spacebar: 1
	};

	var updateScrollFade = function(el) {
		if (!el || el.nodeType !== 1 || !el.matches || !el.matches(SCROLL_FADE_SEL)) return;
		var maxS = el.scrollHeight - el.clientHeight;
		var canUp = maxS > 4 && el.scrollTop > 3;
		var canDown = maxS > 4 && (el.scrollTop + el.clientHeight) < (el.scrollHeight - 3);
		if (el.classList.contains('has-scroll-top') !== canUp) {
			el.classList.toggle('has-scroll-top', canUp);
		}
		if (el.classList.contains('has-scroll-bottom') !== canDown) {
			el.classList.toggle('has-scroll-bottom', canDown);
		}
	};

	var syncAllScrollFades = function(root) {
		var scope = (root && root.querySelectorAll) ? root : document;
		if (scope.nodeType === 1 && scope.matches && scope.matches(SCROLL_FADE_SEL)) {
			updateScrollFade(scope);
		}
		var list = scope.querySelectorAll(SCROLL_FADE_SEL);
		for (var i = 0; i < list.length; i++) {
			updateScrollFade(list[i]);
		}
	};

	var scheduleScrollFadeSync = function() {
		if (fadeRafId) return;
		fadeRafId = requestAnimationFrame(function() {
			fadeRafId = 0;
			syncAllScrollFades();
		});
	};

	_zoraSyncScrollFades = syncAllScrollFades;
	if (window.ZoraShell) window.ZoraShell.syncScrollFades = syncAllScrollFades;

	var scheduleHide = function(el) {
		var prev = timers.get(el);
		if (prev) clearTimeout(prev);
		timers.set(el, setTimeout(function() {
			timers.delete(el);
			if (pointerDown) {
				heldEls.add(el);
				return;
			}
			el.classList.remove('is-scrolling');
		}, 850));
	};

	var markIntent = function() {
		lastUserScrollAt = Date.now();
	};
	var onPointerDown = function() {
		pointerDown = true;
		lastUserScrollAt = Date.now();
	};
	var onPointerUp = function() {
		if (!pointerDown) return;
		pointerDown = false;
		if (heldEls.size) {
			heldEls.forEach(function(el) {
				scheduleHide(el);
			});
			heldEls.clear();
		}
	};
	var onKeyDown = function(e) {
		if (SCROLL_KEYS[e.key]) lastUserScrollAt = Date.now();
	};

	window.addEventListener('wheel', markIntent, { passive: true });
	window.addEventListener('touchmove', markIntent, { passive: true });
	window.addEventListener('pointerdown', onPointerDown, { passive: true });
	window.addEventListener('pointerup', onPointerUp, { passive: true });
	window.addEventListener('pointercancel', onPointerUp, { passive: true });
	window.addEventListener('blur', onPointerUp, { passive: true });
	window.addEventListener('keydown', onKeyDown, { passive: true });

	var onScroll = function(e) {
		var el = (e.target === document || e.target === document.body) ? document.documentElement : e.target;
		if (!el || el.nodeType !== 1) return;
		updateScrollFade(el);
		if (!el.classList.contains('is-scrolling') && !pointerDown && (Date.now() - lastUserScrollAt > 1200)) return;
		if (!el.classList.contains('is-scrolling')) el.classList.add('is-scrolling');
		heldEls.delete(el);
		scheduleHide(el);
	};

	document.addEventListener('scroll', onScroll, { capture: true, passive: true });

	// Initial pass + resize + DOM subtree updates for newly rendered lists
	syncAllScrollFades();
	scheduleScrollFadeSync();
	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', scheduleScrollFadeSync, { once: true });
	}
	window.addEventListener('resize', function() {
		clearTimeout(fadeResizeTimer);
		fadeResizeTimer = setTimeout(scheduleScrollFadeSync, 90);
	}, { passive: true });
	window.addEventListener('zora:lang-changed', scheduleScrollFadeSync);
	if (document.fonts && document.fonts.ready) {
		document.fonts.ready.then(scheduleScrollFadeSync).catch(function() {});
	}
	if (typeof MutationObserver === 'function' && document.body) {
		var fadeThrottleTimer = 0;
		var queueFadeSync = function() {
			if (fadeThrottleTimer) return;
			fadeThrottleTimer = setTimeout(function() {
				fadeThrottleTimer = 0;
				scheduleScrollFadeSync();
			}, 140);
		};
		var fadeMo = new MutationObserver(function(mutations) {
			if (fadeThrottleTimer) return;
			for (var i = 0; i < mutations.length; i++) {
				var m = mutations[i];
				var mt = m.target;
				if (mt && mt.nodeType === 1) {
					var tag = mt.tagName;
					if (tag === 'SVG' || tag === 'G' || tag === 'PATH' || mt.id === 'zora-toast-stack' || mt.id === 'zora-tooltip') continue;
					if ((mt.matches && mt.matches(SCROLL_FADE_SEL)) || (mt.closest && mt.closest(SCROLL_FADE_SEL))) {
						queueFadeSync();
						return;
					}
				}
				var added = m.addedNodes;
				if (added && added.length) {
					for (var j = 0; j < added.length; j++) {
						var n = added[j];
						if (!n || n.nodeType !== 1) continue;
						if (n.tagName === 'SVG' || n.classList.contains('seg-thumb') || n.classList.contains('zora-toast')) continue;
						if ((n.matches && n.matches(SCROLL_FADE_SEL)) || (n.firstElementChild && n.querySelector && n.querySelector(SCROLL_FADE_SEL))) {
							queueFadeSync();
							return;
						}
					}
				}
			}
		});
		fadeMo.observe(document.body, { childList: true, subtree: true });
	}

	return syncAllScrollFades;
}

function initSegSlider() {
	if (window.__zoraSegInit) return _zoraSyncAllSegs;
	window.__zoraSegInit = true;

	var SEG_SELECTOR = '.seg-control, .zora-dh-seg, .zora-settings-pills, #maincontent ul.cbi-tabmenu, #modal_overlay > .modal ul.cbi-tabmenu';
	var pending = new Map();
	var rafId = 0;
	var resizeTimer = 0;
	var observed = (typeof WeakSet === 'function') ? new WeakSet() : null;
	var ro = null;

	var scheduleSeg = function(ctrl, instant, forceInstant) {
		if (!ctrl || ctrl.nodeType !== 1) return;
		var prev = pending.get(ctrl);
		if (prev === undefined) {
			pending.set(ctrl, !!instant);
		} else if (prev === false) {
			// Keep queued smooth glide unless an explicit/major resize forces instant snap
			if (instant && forceInstant) pending.set(ctrl, true);
		} else if (!instant) {
			pending.set(ctrl, false);
		}
		if (!rafId) {
			rafId = requestAnimationFrame(function() {
				rafId = 0;
				var batch = [];
				pending.forEach(function(inst, el) {
					batch.push([el, inst]);
				});
				pending.clear();
				for (var i = 0; i < batch.length; i++) {
					syncSeg(batch[i][0], batch[i][1]);
				}
			});
		}
	};

	if (typeof ResizeObserver === 'function') {
		ro = new ResizeObserver(function(entries) {
			for (var i = 0; i < entries.length; i++) {
				var entry = entries[i];
				var el = entry.target;
				if (!el || !el.isConnected) continue;
				var newW = Math.round(el.offsetWidth || (entry.contentRect ? entry.contentRect.width : 0) || 0);
				var prevW = (typeof el._zoraLastBoxW === 'number' && el._zoraLastBoxW > 0) ? el._zoraLastBoxW : newW;
				el._zoraLastBoxW = newW;
				var isMajor = newW > 0 && Math.abs(newW - prevW) > 6;
				scheduleSeg(el, isMajor, isMajor);
			}
		});
	}

	var observeResize = function(ctrl) {
		if (!ro || !observed || !ctrl) return;
		if (observed.has(ctrl)) return;
		observed.add(ctrl);
		ctrl._zoraLastBoxW = Math.round(ctrl.offsetWidth || 0);
		try { ro.observe(ctrl); } catch (e) {}
	};

	function syncSeg(ctrl, instant) {
		if (!ctrl || ctrl.nodeType !== 1) return;
		var isCbiTab = ctrl.classList && ctrl.classList.contains('cbi-tabmenu');
		if (isCbiTab && ctrl.closest && ctrl.closest('.oc')) return;
		observeResize(ctrl);

		var active = isCbiTab
			? ctrl.querySelector(':scope > li.cbi-tab, :scope > li.active')
			: ctrl.querySelector(':scope > .seg-btn.is-active, :scope > .zora-dh-seg-btn.is-active, :scope > .zora-ws-tab.is-active');
		var thumb = ctrl.querySelector(':scope > .seg-thumb');

		if (ctrl.offsetWidth === 0 || !active) {
			if (thumb) thumb.style.opacity = '0';
			if (ctrl.offsetWidth === 0) ctrl._zoraThumbReady = false;
			return;
		}

		if (!thumb) {
			thumb = document.createElement('span');
			thumb.className = 'seg-thumb';
			thumb.setAttribute('aria-hidden', 'true');
			ctrl.insertBefore(thumb, ctrl.firstChild);
		}
		if (!ctrl.classList.contains('has-thumb')) {
			ctrl.classList.add('has-thumb');
		}

		var x = Math.round(active.offsetLeft);
		var y = isCbiTab ? Math.round(active.offsetTop) : 0;
		var w = Math.round(active.offsetWidth);
		var h = isCbiTab ? Math.round(active.offsetHeight) : 0;
		if (w <= 0) return;

		ctrl._zoraLastBoxW = Math.round(ctrl.offsetWidth || 0);

		if (ctrl._zoraThumbReady && ctrl._zoraThumbX === x && ctrl._zoraThumbY === y && ctrl._zoraThumbW === w && ctrl._zoraThumbH === h && thumb.style.opacity === '1') {
			return;
		}

		var tf = isCbiTab ? ('translate3d(' + x + 'px, ' + y + 'px, 0)') : ('translate3d(' + x + 'px, 0, 0)');
		if (!ctrl._zoraThumbReady || instant === true) {
			thumb.classList.add('is-no-anim');
			thumb.style.opacity = '1';
			thumb.style.width = w + 'px';
			if (isCbiTab && h > 0) thumb.style.height = h + 'px';
			thumb.style.transform = tf;
			void thumb.offsetWidth;
			thumb.classList.remove('is-no-anim');
			ctrl._zoraThumbReady = true;
			ctrl._zoraThumbX = x;
			ctrl._zoraThumbY = y;
			ctrl._zoraThumbW = w;
			ctrl._zoraThumbH = h;
			return;
		}

		thumb.style.opacity = '1';
		thumb.style.width = w + 'px';
		if (isCbiTab && h > 0) thumb.style.height = h + 'px';
		thumb.style.transform = tf;
		ctrl._zoraThumbX = x;
		ctrl._zoraThumbY = y;
		ctrl._zoraThumbW = w;
		ctrl._zoraThumbH = h;
	}

	function syncAllSegs(instant) {
		var list = document.querySelectorAll(SEG_SELECTOR);
		for (var i = 0; i < list.length; i++) {
			syncSeg(list[i], !!instant);
		}
	}

	_zoraSyncAllSegs = syncAllSegs;
	if (window.ZoraShell) window.ZoraShell.syncSegControls = syncAllSegs;

	// Initial pass + next-frame pass for async mounted cards
	syncAllSegs(true);
	requestAnimationFrame(function() { syncAllSegs(true); });
	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', function() { syncAllSegs(true); }, { once: true });
	}

	// Capture-phase click catches synchronous .is-active toggles with smooth glide
	document.addEventListener('click', function(ev) {
		var t = ev.target;
		if (!t || !t.closest) return;
		var ctrl = t.closest(SEG_SELECTOR);
		if (ctrl) {
			scheduleSeg(ctrl, false);
		}
	}, true);

	// Observe class toggles on segment buttons & dynamically inserted segment controls
	if (typeof MutationObserver === 'function' && document.body) {
		var mo = new MutationObserver(function(mutations) {
			for (var i = 0; i < mutations.length; i++) {
				var m = mutations[i];
				if (m.type === 'attributes') {
					var target = m.target;
					if (!target || target.nodeType !== 1) continue;
					if (target.classList.contains('seg-thumb')) continue;
					if (target.classList.contains('seg-btn') || target.classList.contains('zora-dh-seg-btn') || target.classList.contains('zora-ws-tab') || target.tagName === 'LI') {
						var parent = target.parentElement;
						if (parent && (parent.classList.contains('seg-control') || parent.classList.contains('zora-dh-seg') || parent.classList.contains('zora-settings-pills') || parent.classList.contains('cbi-tabmenu'))) {
							scheduleSeg(parent, false);
						}
					}
				} else if (m.type === 'childList' && m.addedNodes && m.addedNodes.length) {
					var mt = m.target;
					var parentIsSeg = mt && mt.nodeType === 1 && (mt.classList.contains('seg-control') || mt.classList.contains('zora-dh-seg') || mt.classList.contains('zora-settings-pills') || mt.classList.contains('cbi-tabmenu'));
					for (var j = 0; j < m.addedNodes.length; j++) {
						var node = m.addedNodes[j];
						if (!node || node.nodeType !== 1) continue;
						if (node.classList.contains('seg-thumb')) continue;
						if (parentIsSeg) {
							scheduleSeg(mt, true);
							continue;
						}
						if (node.matches && node.matches(SEG_SELECTOR)) {
							scheduleSeg(node, true);
						} else if (node.firstElementChild && node.querySelectorAll) {
							var found = node.querySelectorAll(SEG_SELECTOR);
							for (var k = 0; k < found.length; k++) {
								scheduleSeg(found[k], true);
							}
						}
					}
				}
			}
		});
		mo.observe(document.body, {
			subtree: true,
			childList: true,
			attributes: true,
			attributeFilter: ['class']
		});
	}

	window.addEventListener('resize', function() {
		clearTimeout(resizeTimer);
		resizeTimer = setTimeout(function() { syncAllSegs(true); }, 80);
	}, { passive: true });

	window.addEventListener('zora:lang-changed', function() {
		requestAnimationFrame(function() { syncAllSegs(true); });
	});

	if (document.fonts && document.fonts.ready) {
		document.fonts.ready.then(function() { syncAllSegs(true); }).catch(function() {});
	}

	return syncAllSegs;
}

function initZoraSelects() {
	if (window.__zoraCSelectInit) return _zoraEnhanceSelects;
	window.__zoraCSelectInit = true;

	var SELECT_SELECTOR = 'select.zora-sort-select, select.zora-select, #maincontent select:not([multiple]):not([size]), #modal_overlay > .modal select:not([multiple]):not([size])';
	var SEARCH_MIN_OPTS = 8;
	var CHEVRON_SVG = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>';
	var CHECK_SVG = '<svg class="zora-cselect-check" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';
	var SEARCH_SVG = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>';

	var nativeValDesc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
	var nativeIdxDesc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'selectedIndex');
	var nativeDisDesc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'disabled');

	var openState = null;

	function closeOpenMenu(returnFocus) {
		if (!openState) return;
		var st = openState;
		openState = null;
		st.trigger.setAttribute('aria-expanded', 'false');
		st.trigger.classList.remove('is-open');
		st.menu.classList.remove('is-open');
		var menuEl = st.menu;
		var closeDelay = prefersReducedMotion() ? 0 : 190;
		if (closeDelay === 0) {
			if (menuEl.parentNode) menuEl.parentNode.removeChild(menuEl);
		} else {
			setTimeout(function() {
				if (menuEl.parentNode) menuEl.parentNode.removeChild(menuEl);
			}, closeDelay);
		}
		if (returnFocus && st.trigger && typeof st.trigger.focus === 'function') {
			try { st.trigger.focus(); } catch (e) {}
		}
	}

	function getVisibleEnabledButtons() {
		if (!openState) return [];
		var btns = openState.listEl.querySelectorAll('.zora-cselect-opt');
		var out = [];
		for (var i = 0; i < btns.length; i++) {
			if (!btns[i].hidden && !btns[i].disabled) out.push(btns[i]);
		}
		return out;
	}

	function setFocusedOption(idx, scrollIntoView) {
		if (!openState) return;
		var btns = openState.listEl.querySelectorAll('.zora-cselect-opt');
		if (!btns.length) return;
		var targetBtn = null;
		for (var i = 0; i < btns.length; i++) {
			var bIdx = Number(btns[i].getAttribute('data-idx'));
			var isMatch = (bIdx === idx && !btns[i].hidden && !btns[i].disabled);
			btns[i].classList.toggle('is-focused', isMatch);
			if (isMatch) targetBtn = btns[i];
		}
		openState.focusedIdx = targetBtn ? idx : -1;
		if (scrollIntoView && targetBtn && targetBtn.scrollIntoView) {
			try { targetBtn.scrollIntoView({ block: 'nearest' }); } catch (e) {}
		}
	}

	function moveFocus(delta) {
		if (!openState) return;
		var vis = getVisibleEnabledButtons();
		if (!vis.length) {
			openState.focusedIdx = -1;
			return;
		}
		var pos = -1;
		for (var i = 0; i < vis.length; i++) {
			if (Number(vis[i].getAttribute('data-idx')) === openState.focusedIdx) {
				pos = i;
				break;
			}
		}
		var nextPos = pos < 0 ? (delta > 0 ? 0 : vis.length - 1) : ((pos + delta + vis.length) % vis.length);
		setFocusedOption(Number(vis[nextPos].getAttribute('data-idx')), true);
	}

	function commitSelection(sel, idx, syncTrigger) {
		var opts = sel.options;
		if (idx < 0 || idx >= opts.length || opts[idx].disabled) return;
		var prevIdx = nativeIdxDesc && nativeIdxDesc.get ? nativeIdxDesc.get.call(sel) : sel.selectedIndex;
		if (nativeIdxDesc && nativeIdxDesc.set) nativeIdxDesc.set.call(sel, idx);
		else sel.selectedIndex = idx;
		syncTrigger();
		closeOpenMenu(true);
		if (prevIdx !== idx) {
			sel.dispatchEvent(new Event('change', { bubbles: true }));
		}
	}

	function openMenuFor(sel, trigger, isPill, syncTrigger) {
		if (sel.disabled) return;
		if (openState && openState.sel === sel) {
			closeOpenMenu(false);
			return;
		}
		closeOpenMenu(false);

		var menu = document.createElement('div');
		menu.className = 'zora-cselect-menu';
		var ariaLbl = sel.getAttribute('aria-label');

		var opts = sel.options;
		var curIdx = nativeIdxDesc && nativeIdxDesc.get ? nativeIdxDesc.get.call(sel) : sel.selectedIndex;
		var searchAttr = sel.getAttribute('data-searchable');
		var searchable = (searchAttr === 'true') || (searchAttr !== 'false' && opts.length >= SEARCH_MIN_OPTS);

		var searchInput = null;
		var searchCount = null;
		var searchClear = null;
		var emptyEl = null;

		if (searchable) {
			var sWrap = document.createElement('div');
			sWrap.className = 'zora-cselect-search-wrap';
			var sIco = document.createElement('span');
			sIco.className = 'zora-cselect-search-ico';
			sIco.setAttribute('aria-hidden', 'true');
			sIco.innerHTML = SEARCH_SVG;

			searchInput = document.createElement('input');
			searchInput.type = 'text';
			searchInput.className = 'zora-cselect-search-input';
			searchInput.autocomplete = 'off';
			searchInput.spellcheck = false;
			searchInput.placeholder = Ltxt('搜索选项…', 'Search options...');
			searchInput.setAttribute('aria-label', Ltxt('搜索选项', 'Search options'));

			searchCount = document.createElement('span');
			searchCount.className = 'zora-cselect-search-count';
			searchCount.textContent = String(opts.length);

			searchClear = document.createElement('button');
			searchClear.type = 'button';
			searchClear.className = 'zora-cselect-search-clear';
			searchClear.hidden = true;
			searchClear.setAttribute('aria-label', Ltxt('清空搜索', 'Clear search'));
			searchClear.innerHTML = '&times;';

			sWrap.appendChild(sIco);
			sWrap.appendChild(searchInput);
			sWrap.appendChild(searchCount);
			sWrap.appendChild(searchClear);
			menu.appendChild(sWrap);
		}

		var listEl = document.createElement('div');
		listEl.className = 'zora-cselect-list';
		listEl.setAttribute('role', 'listbox');
		if (ariaLbl) listEl.setAttribute('aria-label', ariaLbl);

		var optBtns = [];
		for (var i = 0; i < opts.length; i++) {
			(function(idx) {
				var opt = opts[idx];
				var isSel = (idx === curIdx);
				var btn = document.createElement('button');
				btn.type = 'button';
				btn.className = 'zora-cselect-opt' + (isSel ? ' is-selected' : '');
				btn.setAttribute('role', 'option');
				btn.setAttribute('aria-selected', isSel ? 'true' : 'false');
				btn.setAttribute('data-idx', String(idx));
				var txt = String(opt.textContent || opt.label || opt.value || '').trim();
				btn._zoraSearchKey = (txt + ' ' + String(opt.value || '')).toLowerCase();
				if (opt.disabled) {
					btn.disabled = true;
					btn.setAttribute('aria-disabled', 'true');
				}

				var txtSpan = document.createElement('span');
				txtSpan.className = 'zora-cselect-opt-lbl';
				txtSpan.textContent = txt;
				btn.appendChild(txtSpan);
				btn.insertAdjacentHTML('beforeend', CHECK_SVG);

				btn.addEventListener('pointerenter', function() {
					if (openState && openState.menu === menu && !opt.disabled && !btn.hidden) {
						setFocusedOption(idx, false);
					}
				});
				btn.addEventListener('click', function(ev) {
					ev.preventDefault();
					ev.stopPropagation();
					commitSelection(sel, idx, syncTrigger);
				});
				optBtns.push(btn);
				listEl.appendChild(btn);
			})(i);
		}

		if (searchable) {
			emptyEl = document.createElement('div');
			emptyEl.className = 'zora-cselect-empty';
			emptyEl.hidden = true;
			emptyEl.textContent = Ltxt('无匹配选项', 'No matching options');
			listEl.appendChild(emptyEl);

			var applyFilter = function(raw) {
				var q = String(raw || '').trim().toLowerCase();
				var tokens = q ? q.split(/\s+/).filter(Boolean) : [];
				var shown = 0;
				var firstVisIdx = -1;
				var keepFocused = false;
				for (var k = 0; k < optBtns.length; k++) {
					var b = optBtns[k];
					var ok = true;
					for (var t = 0; t < tokens.length; t++) {
						if (b._zoraSearchKey.indexOf(tokens[t]) === -1) { ok = false; break; }
					}
					b.hidden = !ok;
					if (ok) {
						shown++;
						if (!b.disabled) {
							var bi = Number(b.getAttribute('data-idx'));
							if (firstVisIdx < 0) firstVisIdx = bi;
							if (openState && openState.focusedIdx === bi) keepFocused = true;
						}
					}
				}
				if (searchClear) searchClear.hidden = !q;
				if (searchCount) searchCount.textContent = q ? (shown + '/' + optBtns.length) : String(optBtns.length);
				if (emptyEl) emptyEl.hidden = shown > 0;
				if (openState && openState.menu === menu) {
					if (!keepFocused) setFocusedOption(firstVisIdx, false);
				}
			};

			searchInput.addEventListener('input', function() { applyFilter(searchInput.value); });
			searchClear.addEventListener('click', function(ev) {
				ev.preventDefault();
				ev.stopPropagation();
				searchInput.value = '';
				applyFilter('');
				try { searchInput.focus({ preventScroll: true }); } catch (e) {}
			});
		}

		menu.appendChild(listEl);
		document.body.appendChild(menu);

		var rect = trigger.getBoundingClientRect();
		var vw = window.innerWidth || document.documentElement.clientWidth || 1024;
		var vh = window.innerHeight || document.documentElement.clientHeight || 768;
		var minW = Math.max(rect.width, searchable ? 210 : (isPill ? 148 : rect.width));
		menu.style.minWidth = Math.round(minW) + 'px';
		menu.style.maxWidth = Math.max(180, vw - 16) + 'px';

		var menuW = Math.max(minW, menu.offsetWidth || minW);
		var menuH = menu.offsetHeight || Math.min(310, menu.scrollHeight || 200);
		var left = Math.max(8, Math.min(rect.left, vw - menuW - 8));
		var spaceBelow = vh - rect.bottom;
		var spaceAbove = rect.top;
		var openAbove = (spaceBelow < menuH + 12) && (spaceAbove > spaceBelow);
		var top;

		if (openAbove) {
			menu.classList.add('is-above');
			var availAbove = Math.max(120, spaceAbove - 14);
			if (menuH > availAbove) {
				menu.style.maxHeight = Math.round(availAbove) + 'px';
				menuH = availAbove;
			}
			top = Math.max(8, rect.top - menuH - 6);
		} else {
			var availBelow = Math.max(120, spaceBelow - 14);
			if (menuH > availBelow) {
				menu.style.maxHeight = Math.round(availBelow) + 'px';
			}
			top = rect.bottom + 6;
		}

		menu.style.left = Math.round(left) + 'px';
		menu.style.top = Math.round(top) + 'px';

		trigger.setAttribute('aria-expanded', 'true');
		trigger.classList.add('is-open');

		var initialFocus = (curIdx >= 0 && curIdx < opts.length && !opts[curIdx].disabled) ? curIdx : 0;
		openState = {
			sel: sel,
			trigger: trigger,
			menu: menu,
			listEl: listEl,
			searchInput: searchInput,
			focusedIdx: initialFocus,
			syncTrigger: syncTrigger,
			isPill: isPill
		};
		setFocusedOption(initialFocus, false);

		requestAnimationFrame(function() {
			if (openState && openState.menu === menu) {
				menu.classList.add('is-open');
				var selBtn = listEl.querySelector('.zora-cselect-opt.is-selected');
				if (selBtn && selBtn.scrollIntoView) {
					try { selBtn.scrollIntoView({ block: 'nearest' }); } catch (e) {}
				}
				if (searchInput && window.matchMedia && window.matchMedia('(pointer: fine)').matches) {
					try { searchInput.focus({ preventScroll: true }); } catch (e) {}
				}
			}
		});
	}

	function enhanceSelect(sel) {
		if (!sel || sel.tagName !== 'SELECT' || sel._zoraCSelect || !sel.parentNode) return;
		if (sel.multiple || (sel.size && Number(sel.size) > 1)) return;
		if (sel.hasAttribute('data-zora-native')) return;
		if (sel.hidden || (sel.style && sel.style.display === 'none')) return;
		if (sel.closest && (sel.closest('.oc') || sel.closest('.cbi-dropdown') || sel.closest('[data-zora-no-enhance]'))) return;

		var isPill = sel.classList.contains('zora-sort-select');
		var isCbi = !isPill && !sel.classList.contains('zora-select');
		var isBlock = false;
		if (!isPill) {
			if (sel.style && sel.style.width === '100%') {
				isBlock = true;
			} else if (sel.classList.contains('zora-select')) {
				isBlock = true;
			} else if (sel.parentElement) {
				var par = sel.parentElement;
				var inFormField = !!(par.classList.contains('cbi-value-field') || par.classList.contains('zora-field') || par.classList.contains('zora-inline-form') || par.tagName === 'TD' || par.classList.contains('td'));
				var hasInlineSiblings = false;
				for (var si = 0; si < par.childNodes.length; si++) {
					var sn = par.childNodes[si];
					if (sn === sel) continue;
					if (sn.nodeType === 3 && sn.nodeValue && sn.nodeValue.trim()) { hasInlineSiblings = true; break; }
					if (sn.nodeType === 1 && (sn.tagName === 'LABEL' || sn.tagName === 'INPUT' || sn.tagName === 'SPAN' || sn.tagName === 'BUTTON' || sn.tagName === 'SELECT')) { hasInlineSiblings = true; break; }
				}
				isBlock = inFormField && !hasInlineSiblings;
			}
		}

		var wrap = document.createElement('span');
		wrap.className = 'zora-cselect-wrap' + (isBlock ? ' is-block' : '') + (isCbi ? ' is-cbi' : '');

		var trigger = document.createElement('button');
		trigger.type = 'button';
		trigger.className = isPill
			? 'micro-pill zora-cselect-trigger is-pill'
			: 'zora-cselect-trigger is-form';
		trigger.setAttribute('aria-haspopup', 'listbox');
		trigger.setAttribute('aria-expanded', 'false');
		if (sel.id) {
			try {
				var assocLbl = document.querySelector('label[for="' + sel.id.replace(/"/g, '\"') + '"]');
				if (assocLbl) {
					if (!assocLbl.id) assocLbl.id = 'zora-lbl-' + sel.id;
					trigger.setAttribute('aria-labelledby', assocLbl.id);
				}
			} catch (e) {}
		}

		var lblSpan = document.createElement('span');
		lblSpan.className = 'zora-cselect-lbl';
		var chevSpan = document.createElement('span');
		chevSpan.className = 'zora-cselect-chevron';
		chevSpan.setAttribute('aria-hidden', 'true');
		chevSpan.innerHTML = CHEVRON_SVG;
		trigger.appendChild(lblSpan);
		trigger.appendChild(chevSpan);

		// Insert trigger before native select so ancestor <label> clicks activate trigger
		sel.parentNode.insertBefore(wrap, sel);
		wrap.appendChild(trigger);
		wrap.appendChild(sel);

		sel.classList.add('zora-native-select-hidden');
		sel.tabIndex = -1;
		sel.setAttribute('aria-hidden', 'true');

		var syncTrigger = function() {
			var opts = sel.options;
			var idx = nativeIdxDesc && nativeIdxDesc.get ? nativeIdxDesc.get.call(sel) : sel.selectedIndex;
			var opt = (idx >= 0 && idx < opts.length) ? opts[idx] : null;
			if (!opt && opts.length) {
				var curVal = nativeValDesc && nativeValDesc.get ? nativeValDesc.get.call(sel) : '';
				for (var i = 0; i < opts.length; i++) {
					if (opts[i].value === curVal) {
						opt = opts[i];
						break;
					}
				}
				if (!opt) opt = opts[0];
			}
			var txt = opt ? String(opt.textContent || opt.label || opt.value || '').trim() : '';
			if (lblSpan.textContent !== txt) lblSpan.textContent = txt;

			var aLbl = sel.getAttribute('aria-label');
			if (aLbl) trigger.setAttribute('aria-label', aLbl);
			var ttl = sel.getAttribute('title');
			if (ttl) trigger.setAttribute('title', ttl);

			var isDis = !!(nativeDisDesc && nativeDisDesc.get ? nativeDisDesc.get.call(sel) : sel.disabled);
			if (trigger.disabled !== isDis) trigger.disabled = isDis;
			if (isDis && openState && openState.sel === sel) {
				closeOpenMenu(false);
			}
		};

		// Intercept programmatic .value / .selectedIndex / .disabled mutations
		if (nativeValDesc && nativeValDesc.get && nativeValDesc.set) {
			try {
				Object.defineProperty(sel, 'value', {
					configurable: true,
					get: function() { return nativeValDesc.get.call(this); },
					set: function(v) {
						nativeValDesc.set.call(this, v);
						syncTrigger();
					}
				});
			} catch (e) {}
		}
		if (nativeIdxDesc && nativeIdxDesc.get && nativeIdxDesc.set) {
			try {
				Object.defineProperty(sel, 'selectedIndex', {
					configurable: true,
					get: function() { return nativeIdxDesc.get.call(this); },
					set: function(v) {
						nativeIdxDesc.set.call(this, v);
						syncTrigger();
					}
				});
			} catch (e) {}
		}
		if (nativeDisDesc && nativeDisDesc.get && nativeDisDesc.set) {
			try {
				Object.defineProperty(sel, 'disabled', {
					configurable: true,
					get: function() { return nativeDisDesc.get.call(this); },
					set: function(v) {
						nativeDisDesc.set.call(this, v);
						syncTrigger();
					}
				});
			} catch (e) {}
		}

		sel.addEventListener('change', syncTrigger);

		if (typeof MutationObserver === 'function') {
			var optMo = new MutationObserver(function() {
				syncTrigger();
			});
			optMo.observe(sel, {
				childList: true,
				subtree: true,
				characterData: true,
				attributes: true,
				attributeFilter: ['disabled', 'label', 'selected', 'aria-label', 'title']
			});
		}

		trigger.addEventListener('click', function(ev) {
			ev.preventDefault();
			ev.stopPropagation();
			openMenuFor(sel, trigger, isPill, syncTrigger);
		});

		trigger.addEventListener('keydown', function(ev) {
			if (ev.defaultPrevented) return;
			if (openState && openState.sel === sel) return;
			if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp' || ev.key === 'Enter' || ev.key === ' ') {
				ev.preventDefault();
				openMenuFor(sel, trigger, isPill, syncTrigger);
			}
		});

		sel._zoraCSelect = {
			wrap: wrap,
			trigger: trigger,
			sync: syncTrigger
		};

		syncTrigger();
	}

	function enhanceSelectsIn(root) {
		var scope = (root && root.querySelectorAll) ? root : document;
		if (scope.nodeType === 1 && scope.tagName === 'SELECT' && scope.matches && scope.matches(SELECT_SELECTOR)) {
			enhanceSelect(scope);
			return;
		}
		var list = scope.querySelectorAll(SELECT_SELECTOR);
		for (var i = 0; i < list.length; i++) {
			enhanceSelect(list[i]);
		}
	}

	_zoraEnhanceSelects = enhanceSelectsIn;
	if (window.ZoraShell) window.ZoraShell.enhanceSelects = enhanceSelectsIn;

	// Global keyboard & dismissal handlers while a select menu is open
	document.addEventListener('keydown', function(ev) {
		if (!openState) return;
		if (!openState.sel.isConnected) {
			closeOpenMenu(false);
			return;
		}
		var inSearch = !!(openState.searchInput && ev.target === openState.searchInput);
		if (ev.key === 'ArrowDown') {
			ev.preventDefault();
			moveFocus(1);
		} else if (ev.key === 'ArrowUp') {
			ev.preventDefault();
			moveFocus(-1);
		} else if (ev.key === 'Home' && !inSearch) {
			ev.preventDefault();
			var visH = getVisibleEnabledButtons();
			if (visH.length) setFocusedOption(Number(visH[0].getAttribute('data-idx')), true);
		} else if (ev.key === 'End' && !inSearch) {
			ev.preventDefault();
			var visE = getVisibleEnabledButtons();
			if (visE.length) setFocusedOption(Number(visE[visE.length - 1].getAttribute('data-idx')), true);
		} else if (ev.key === 'Enter' || (ev.key === ' ' && !inSearch)) {
			ev.preventDefault();
			ev.stopPropagation();
			if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
			if (openState.focusedIdx >= 0) {
				commitSelection(openState.sel, openState.focusedIdx, openState.syncTrigger);
			}
		} else if (ev.key === 'Escape') {
			ev.preventDefault();
			ev.stopPropagation();
			if (inSearch && openState.searchInput.value) {
				openState.searchInput.value = '';
				openState.searchInput.dispatchEvent(new Event('input'));
			} else {
				closeOpenMenu(true);
			}
		} else if (ev.key === 'Tab') {
			closeOpenMenu(true);
		}
	}, true);

	document.addEventListener('pointerdown', function(ev) {
		if (!openState) return;
		var t = ev.target;
		if (openState.menu.contains(t) || openState.trigger.contains(t)) return;
		closeOpenMenu(false);
	}, true);

	window.addEventListener('resize', function() {
		if (openState) closeOpenMenu(false);
	}, { passive: true });

	document.addEventListener('scroll', function(ev) {
		if (!openState) return;
		if (ev.target && openState.menu.contains(ev.target)) return;
		closeOpenMenu(false);
	}, { capture: true, passive: true });

	window.addEventListener('zora:overlays-close', function() {
		if (openState) closeOpenMenu(false);
	});

	window.addEventListener('zora:lang-changed', function() {
		requestAnimationFrame(function() {
			var list = document.querySelectorAll(SELECT_SELECTOR);
			for (var i = 0; i < list.length; i++) {
				if (list[i]._zoraCSelect) list[i]._zoraCSelect.sync();
				else enhanceSelect(list[i]);
			}
		});
	});

	// Initial pass + automatic upgrade for dynamically rendered Dashboard / Settings / LuCI CBI views
	enhanceSelectsIn(document);
	requestAnimationFrame(function() { enhanceSelectsIn(document); });

	if (typeof MutationObserver === 'function' && document.body) {
		var SKIP_SEL_SUBTREE = '.active-clients-list, .zora-flow-list, .zora-chart-wrap, .zora-timeline, .zora-pm-wrap, #zora-toast-stack, #zora-tooltip';
		var pendingSelNodes = [];
		var selRaf = 0;
		var flushSelQueue = function() {
			selRaf = 0;
			var batch = pendingSelNodes;
			pendingSelNodes = [];
			for (var i = 0; i < batch.length; i++) {
				var node = batch[i];
				if (!node || !node.isConnected) continue;
				if (node.tagName === 'SELECT') {
					if (node.matches && node.matches(SELECT_SELECTOR)) enhanceSelect(node);
				} else {
					enhanceSelectsIn(node);
				}
			}
		};
		var selMo = new MutationObserver(function(mutations) {
			for (var i = 0; i < mutations.length; i++) {
				var mt = mutations[i].target;
				if (mt && mt.nodeType === 1) {
					var mtag = mt.tagName;
					if (mtag === 'SVG' || mtag === 'G' || (mt.closest && mt.closest(SKIP_SEL_SUBTREE))) continue;
				}
				var added = mutations[i].addedNodes;
				if (!added || !added.length) continue;
				for (var j = 0; j < added.length; j++) {
					var n = added[j];
					if (!n || n.nodeType !== 1) continue;
					if (n.tagName === 'SVG' || n.tagName === 'CANVAS' || n.classList.contains('zora-cselect-wrap') || n.classList.contains('zora-cselect-menu') || n.classList.contains('seg-thumb')) continue;
					if (n.tagName === 'SELECT' || (n.firstElementChild && n.querySelectorAll)) {
						pendingSelNodes.push(n);
					}
				}
			}
			if (pendingSelNodes.length && !selRaf) {
				selRaf = requestAnimationFrame(flushSelQueue);
			}
		});
		selMo.observe(document.body, { childList: true, subtree: true });
	}

	return enhanceSelectsIn;
}

function initCbiDropdownSearch() {
	if (window.__zoraCbiDdSearchInit) return;
	window.__zoraCbiDdSearchInit = true;

	var MIN_ITEMS = 8;
	var SEARCH_SVG = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>';

	function getRealItems(ul) {
		var out = [];
		for (var i = 0; i < ul.children.length; i++) {
			var li = ul.children[i];
			if (li.tagName !== 'LI') continue;
			if (li.classList.contains('zora-dd-search-item') || li.classList.contains('zora-dd-empty-item')) continue;
			if (li.hasAttribute('unselectable')) continue;
			if (li.querySelector('input.create-item-input')) continue;
			out.push(li);
		}
		return out;
	}

	function cleanupDropdown(dd) {
		var ul = dd.querySelector(':scope > ul.dropdown');
		if (!ul) return;
		var sItem = ul.querySelector(':scope > li.zora-dd-search-item');
		if (sItem && sItem.parentNode) sItem.parentNode.removeChild(sItem);
		var eItem = ul.querySelector(':scope > li.zora-dd-empty-item');
		if (eItem && eItem.parentNode) eItem.parentNode.removeChild(eItem);
		var hidden = ul.querySelectorAll(':scope > li.zora-dd-filtered-out');
		for (var i = 0; i < hidden.length; i++) hidden[i].classList.remove('zora-dd-filtered-out');
	}

	function attachDropdown(dd) {
		if (!dd || dd.nodeType !== 1 || !dd.classList.contains('cbi-dropdown')) return;
		if (dd.closest && dd.closest('.oc')) return;
		if (!dd.hasAttribute('open')) {
			cleanupDropdown(dd);
			return;
		}
		var ul = dd.querySelector(':scope > ul.dropdown');
		if (!ul) return;
		if (ul.querySelector(':scope > li.zora-dd-search-item')) return;
		var items = getRealItems(ul);
		// Guard against LuCI ui.js computing tiny/0px maxHeight inside nested scroll parents
		requestAnimationFrame(function() {
			requestAnimationFrame(function() {
				if (!dd.hasAttribute('open')) return;
				var mh = parseFloat(ul.style.maxHeight);
				if (!isNaN(mh) && mh < 48) {
					var r = dd.getBoundingClientRect();
					var vh = window.innerHeight || document.documentElement.clientHeight || 768;
					var spaceBelow = vh - r.bottom - 16;
					var avail = Math.max(140, Math.min(310, spaceBelow > 140 ? spaceBelow : 180));
					ul.style.maxHeight = Math.round(avail) + 'px';
				}
			});
		});
		if (items.length < MIN_ITEMS) return;

		var sLi = document.createElement('li');
		sLi.className = 'zora-dd-search-item';
		sLi.setAttribute('unselectable', '');

		var ico = document.createElement('span');
		ico.className = 'zora-cselect-search-ico';
		ico.setAttribute('aria-hidden', 'true');
		ico.innerHTML = SEARCH_SVG;

		var inp = document.createElement('input');
		inp.type = 'text';
		inp.className = 'zora-dd-search-input';
		inp.autocomplete = 'off';
		inp.spellcheck = false;
		inp.placeholder = Ltxt('搜索选项…', 'Search options...');
		inp.setAttribute('aria-label', Ltxt('搜索选项', 'Search options'));

		var cnt = document.createElement('span');
		cnt.className = 'zora-cselect-search-count';
		cnt.textContent = String(items.length);

		var clr = document.createElement('button');
		clr.type = 'button';
		clr.className = 'zora-cselect-search-clear';
		clr.hidden = true;
		clr.setAttribute('aria-label', Ltxt('清空搜索', 'Clear search'));
		clr.innerHTML = '&times;';

		sLi.appendChild(ico);
		sLi.appendChild(inp);
		sLi.appendChild(cnt);
		sLi.appendChild(clr);

		var eLi = document.createElement('li');
		eLi.className = 'zora-dd-empty-item';
		eLi.setAttribute('unselectable', '');
		eLi.hidden = true;
		eLi.textContent = Ltxt('无匹配选项', 'No matching options');

		['mousedown', 'pointerdown', 'click'].forEach(function(evName) {
			sLi.addEventListener(evName, function(ev) {
				ev.stopPropagation();
			});
		});

		var activeIdx = -1;
		var getSelectableVisible = function() {
			var out = [];
			for (var i = 0; i < items.length; i++) {
				var li = items[i];
				if (li.classList.contains('zora-dd-filtered-out')) continue;
				if (li.hasAttribute('unselectable') || li.hasAttribute('placeholder') || li.hasAttribute('disabled')) continue;
				out.push(li);
			}
			return out;
		};
		var setActiveRow = function(nextIdx, scroll) {
			var vis = getSelectableVisible();
			for (var i = 0; i < items.length; i++) items[i].classList.remove('is-kbd-active');
			if (!vis.length) { activeIdx = -1; return; }
			if (nextIdx < 0) nextIdx = vis.length - 1;
			if (nextIdx >= vis.length) nextIdx = 0;
			activeIdx = nextIdx;
			vis[activeIdx].classList.add('is-kbd-active');
			if (scroll && vis[activeIdx].scrollIntoView) {
				try { vis[activeIdx].scrollIntoView({ block: 'nearest' }); } catch (e) {}
			}
		};

		var runFilter = function() {
			var q = String(inp.value || '').trim().toLowerCase();
			var tokens = q ? q.split(/\s+/).filter(Boolean) : [];
			var shown = 0;
			for (var i = 0; i < items.length; i++) {
				var li = items[i];
				var key = li._zoraDdKey;
				if (!key) {
					key = ((li.textContent || '') + ' ' + (li.getAttribute('data-value') || '')).toLowerCase();
					li._zoraDdKey = key;
				}
				var ok = true;
				for (var t = 0; t < tokens.length; t++) {
					if (key.indexOf(tokens[t]) === -1) { ok = false; break; }
				}
				li.classList.toggle('zora-dd-filtered-out', !ok);
				if (ok) shown++;
			}
			clr.hidden = !q;
			cnt.textContent = q ? (shown + '/' + items.length) : String(items.length);
			eLi.hidden = shown > 0;
			setActiveRow(shown > 0 ? 0 : -1, false);
		};

		inp.addEventListener('input', runFilter);
		inp.addEventListener('keydown', function(ev) {
			if (ev.key === 'Escape') {
				if (inp.value) {
					ev.preventDefault();
					ev.stopPropagation();
					inp.value = '';
					runFilter();
				}
				return;
			}
			if (ev.key === 'ArrowDown') {
				ev.preventDefault();
				ev.stopPropagation();
				setActiveRow(activeIdx + 1, true);
				return;
			}
			if (ev.key === 'ArrowUp') {
				ev.preventDefault();
				ev.stopPropagation();
				setActiveRow(activeIdx - 1, true);
				return;
			}
			if (ev.key === 'Home') {
				ev.preventDefault();
				ev.stopPropagation();
				setActiveRow(0, true);
				return;
			}
			if (ev.key === 'End') {
				ev.preventDefault();
				ev.stopPropagation();
				var visEnd = getSelectableVisible();
				setActiveRow(visEnd.length - 1, true);
				return;
			}
			if (ev.key === 'Enter') {
				ev.preventDefault();
				ev.stopPropagation();
				var vis = getSelectableVisible();
				var pick = (activeIdx >= 0 && vis[activeIdx]) ? vis[activeIdx] : vis[0];
				if (pick) pick.click();
				return;
			}
			ev.stopPropagation();
		});
		clr.addEventListener('click', function(ev) {
			ev.preventDefault();
			ev.stopPropagation();
			inp.value = '';
			runFilter();
			try { inp.focus({ preventScroll: true }); } catch (e) {}
		});

		ul.insertBefore(sLi, ul.firstChild);
		ul.appendChild(eLi);

		if (window.matchMedia && window.matchMedia('(pointer: fine)').matches) {
			requestAnimationFrame(function() {
				if (dd.hasAttribute('open')) {
					try { inp.focus({ preventScroll: true }); } catch (e) {}
				}
			});
		}
	}

	if (typeof MutationObserver === 'function' && document.body) {
		var ddMo = new MutationObserver(function(mutations) {
			for (var i = 0; i < mutations.length; i++) {
				var t = mutations[i].target;
				if (t && t.nodeType === 1 && t.classList.contains('cbi-dropdown')) {
					attachDropdown(t);
				}
			}
		});
		ddMo.observe(document.body, {
			subtree: true,
			attributes: true,
			attributeFilter: ['open']
		});
	}
}

return baseclass.extend({
	__init__: function() {
		this.routes = [];
		this.categories = [];
		this.logoutNode = null;
		this.menuCatFilter = 'all';
		this.cmdFiltered = [];
		this.cmdSel = 0;
		this.tipTimer = 0;
		this.tipWarmTimer = 0;
		this.tipIsWarm = false;
		this.openCatEl = null;
		this._cmdHideTimer = 0;
		this.zoraVersion = '3.6.0';
		this.updateInfo = null;
		this._updPollTimer = 0;
		this._updApplying = false;
		this._updLastStatus = null;
		this._updTargetVer = '';
		this._updChecking = false;
		this._autoUpdScheduled = false;
		this._langSwitching = false;

		var syncPageVisibility = function() {
			if (document.documentElement) {
				document.documentElement.classList.toggle('zora-page-hidden', !!document.hidden);
			}
		};
		syncPageVisibility();
		if (!window.__zoraVisInit) {
			window.__zoraVisInit = true;
			document.addEventListener('visibilitychange', syncPageVisibility);
		}

		this.bindTopbar();
		this.mountOverlays();
		this.mountDock();
		this.syncShellLocale();
		this.bindGlobalShortcuts();
		initAutoHideScrollbars();
		initSegSlider();
		initZoraSelects();
		initCbiDropdownSearch();
		this.scheduleAutoUpdateCheck();

		var self = this;
		ui.menu.load().then(function(tree) {
			self.render(tree);
		}).catch(function() {});
	},

	currentPathKey: function() {
		var p = Array.isArray(L.env.requestpath) ? L.env.requestpath.join('/') : '';
		if (!p && Array.isArray(L.env.dispatchpath))
			p = L.env.dispatchpath.join('/');
		return p;
	},

	isZoraRoute: function(pathKey) {
		var k = pathKey || this.currentPathKey();
		return k === 'admin/zora' || k === 'admin' || k === '' || k.indexOf('admin/zora/') === 0 || !!document.getElementById('zora-surface-settings');
	},

	currentZoraTab: function() {
		var h = (window.location.hash || '').replace(/^#/, '').toLowerCase();
		if (h === 'edit') return 'edit';
		if (h === 'settings' || h.indexOf('settings:') === 0) return 'settings';
		var settingsSurf = document.getElementById('zora-surface-settings');
		if (settingsSurf && !settingsSurf.hidden) return 'settings';
		return 'dashboard';
	},

	isHiddenRoute: function(path) {
		return path === 'admin/dashboard' ||
			path.indexOf('admin/dashboard/') === 0;
	},

	render: function(tree) {
		var node = tree;
		var url = '';
		this.renderModeMenu(tree);

		if (L.env.dispatchpath && L.env.dispatchpath.length >= 3) {
			for (var i = 0; i < 3 && node; i++) {
				node = node.children ? node.children[L.env.dispatchpath[i]] : null;
				url = url + (url ? '/' : '') + L.env.dispatchpath[i];
			}
			if (node)
				this.renderTabMenu(node, url);
		}

		this.routes = [];
		this.collectRoutes(tree, '', []);
		this.extractAdminCategories(tree);
		this.renderTopNav();
		this.renderMenuDrawerBody();
		this.syncActiveNav();
	},

	extractAdminCategories: function(tree) {
		var self = this;
		this.categories = [];
		this.logoutNode = null;

		var adminNode = tree && tree.children ? tree.children.admin : null;
		if (!adminNode)
			return;

		var topChildren = ui.menu.getChildren(adminNode);
		topChildren.forEach(function(child) {
			var catPath = 'admin/' + child.name;
			if (child.name === 'zora' || child.name === 'dashboard' || self.isHiddenRoute(catPath))
				return;

			if (child.name === 'logout') {
				self.logoutNode = {
					name: 'logout',
					title: _(child.title || 'Logout'),
					path: catPath,
					url: L.url(catPath)
				};
				return;
			}

			var subItems = self.flattenCategoryItems(child, catPath);
			if (subItems.length > 0 || (child.action && child.action.type)) {
				self.categories.push({
					name: child.name,
					title: _(child.title || child.name),
					path: catPath,
					url: L.url(catPath),
					items: subItems
				});
			}
		});
	},

	flattenCategoryItems: function(catNode, catPath) {
		var self = this;
		var list = [];
		var direct = ui.menu.getChildren(catNode);

		direct.forEach(function(item) {
			var itemPath = catPath + '/' + item.name;
			if (self.isHiddenRoute(itemPath))
				return;

			var itemTitle = _(item.title || item.name);
			var grand = ui.menu.getChildren(item);

			if (item.action && item.action.type) {
				list.push({
					name: item.name,
					title: itemTitle,
					path: itemPath,
					url: L.url(itemPath),
					search: (itemTitle + ' ' + itemPath).toLowerCase()
				});
			} else if (grand.length > 0) {
				list.push({
					name: item.name,
					title: itemTitle,
					path: itemPath,
					url: L.url(itemPath),
					search: (itemTitle + ' ' + itemPath).toLowerCase()
				});
			}
		});

		return list;
	},

	renderTopNav: function() {
		var nav = document.getElementById('zora-top-nav');
		if (!nav)
			return;

		var self = this;
		var pathKey = this.currentPathKey();
		var isZora = this.isZoraRoute(pathKey);
		var canHover = window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches;

		nav.innerHTML = '';

		var curTab = this.currentZoraTab();
		var dashLink = E('a', {
			'class': 'tactile-pill' + (isZora && curTab !== 'settings' ? ' is-active' : ''),
			'href': L.url('admin/zora'),
			'data-zora-nav': 'dashboard',
			'click': function(ev) {
				if (self.isZoraRoute()) {
					ev.preventDefault();
					self.navigateZoraSubView('dashboard');
				}
			}
		}, T('nav.dashboard'));
		nav.appendChild(dashLink);

		this.categories.forEach(function(cat) {
			var catActive = !isZora && (pathKey === cat.path || pathKey.indexOf(cat.path + '/') === 0);

			if (!cat.items.length) {
				nav.appendChild(E('a', {
					'class': 'tactile-pill' + (catActive ? ' is-active' : ''),
					'href': cat.url
				}, cat.title));
				return;
			}

			var itemWrap = E('div', {
				'class': 'zora-nav-item',
				'data-nav-cat': cat.name
			});

			var caretEl = E('span', { 'class': 'zora-nav-caret', 'aria-hidden': 'true' });
			caretEl.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>';
			var btn = E('button', {
				'type': 'button',
				'class': 'tactile-pill zora-nav-cat-btn' + (catActive ? ' is-active' : ''),
				'aria-expanded': 'false',
				'aria-haspopup': 'true'
			}, [
				E('span', {}, cat.title),
				caretEl
			]);

			var menu = E('div', {
				'class': 'zora-cat-dropdown glass-overlay-panel',
				'hidden': 'hidden',
				'role': 'menu'
			});

			cat.items.forEach(function(sub) {
				var subActive = (pathKey === sub.path || pathKey.indexOf(sub.path + '/') === 0);
				menu.appendChild(E('a', {
					'class': 'zora-cat-link' + (subActive ? ' is-active' : ''),
					'href': sub.url,
					'role': 'menuitem'
				}, sub.title));
			});

			var closeTimer = 0;
			var openDropdown = function() {
				clearTimeout(closeTimer);
				if (self.openCatEl && self.openCatEl !== itemWrap)
					self.closeCatDropdown(self.openCatEl);
				if (menu._zoraHideTimer) {
					clearTimeout(menu._zoraHideTimer);
					menu._zoraHideTimer = 0;
				}
				menu.hidden = false;
				void menu.offsetWidth;
				menu.classList.add('is-open');
				itemWrap.classList.add('is-open');
				btn.setAttribute('aria-expanded', 'true');
				self.openCatEl = itemWrap;
			};
			var scheduleClose = function() {
				clearTimeout(closeTimer);
				closeTimer = setTimeout(function() {
					self.closeCatDropdown(itemWrap);
				}, 130);
			};

			btn.addEventListener('click', function(ev) {
				ev.stopPropagation();
				if (itemWrap.classList.contains('is-open'))
					self.closeCatDropdown(itemWrap);
				else
					openDropdown();
			});

			if (canHover) {
				itemWrap.addEventListener('pointerenter', function(ev) {
					if (ev.pointerType && ev.pointerType !== 'mouse') return;
					openDropdown();
				});
				itemWrap.addEventListener('pointerleave', function(ev) {
					if (ev.pointerType && ev.pointerType !== 'mouse') return;
					scheduleClose();
				});
			}

			itemWrap.appendChild(btn);
			itemWrap.appendChild(menu);
			nav.appendChild(itemWrap);
		});

		if (this.logoutNode) {
			nav.appendChild(E('a', {
				'class': 'tactile-pill zora-nav-logout',
				'href': this.logoutNode.url
			}, T('nav.logout')));
		}
	},

	closeCatDropdown: function(wrap) {
		var target = wrap || this.openCatEl;
		if (!target)
			return;
		var menu = target.querySelector('.zora-cat-dropdown');
		var btn = target.querySelector('.zora-nav-cat-btn');
		if (btn) btn.setAttribute('aria-expanded', 'false');
		target.classList.remove('is-open');
		if (menu) {
			if (menu._zoraHideTimer) {
				clearTimeout(menu._zoraHideTimer);
				menu._zoraHideTimer = 0;
			}
			menu.classList.remove('is-open');
			var delay = prefersReducedMotion() ? 0 : 140;
			if (delay === 0) {
				menu.hidden = true;
			} else {
				menu._zoraHideTimer = setTimeout(function() {
					menu._zoraHideTimer = 0;
					if (!menu.classList.contains('is-open')) menu.hidden = true;
				}, delay);
			}
		}
		if (this.openCatEl === target)
			this.openCatEl = null;
	},

	renderTabMenu: function(tree, url, level) {
		var container = document.querySelector('#tabmenu');
		if (!container)
			return E([]);

		var ul = E('ul', { 'class': 'tabs' });
		var children = ui.menu.getChildren(tree);
		var activeNode = null;
		var idx = 3 + (level || 0);
		var self = this;

		children.forEach(function(child) {
			var childPath = url + '/' + child.name;
			if (self.isHiddenRoute(childPath))
				return;
			var isActive = (L.env.dispatchpath && L.env.dispatchpath[idx] == child.name);
			var activeClass = isActive ? ' active' : '';
			var className = 'tabmenu-item-%s%s'.format(child.name, activeClass);
			ul.appendChild(E('li', { 'class': className }, [
				E('a', { 'href': L.url(url, child.name) }, [ _(child.title) ])
			]));
			if (isActive)
				activeNode = child;
		});

		if (ul.children.length == 0)
			return E([]);

		container.appendChild(ul);
		container.style.display = '';

		if (activeNode)
			this.renderTabMenu(activeNode, url + '/' + activeNode.name, (level || 0) + 1);

		return ul;
	},

	renderModeMenu: function(tree) {
		var ul = document.querySelector('#modemenu');
		if (!ul)
			return;

		var children = ui.menu.getChildren(tree);
		children.forEach(function(child, index) {
			var isActive = L.env.requestpath && L.env.requestpath.length
				? child.name === L.env.requestpath[0]
				: index === 0;
			ul.appendChild(E('li', { 'class': isActive ? 'active' : '' }, [
				E('a', { 'href': L.url(child.name) }, [ _(child.title) ])
			]));
		});

		if (ul.children.length > 1)
			ul.style.display = '';
	},

	collectRoutes: function(node, prefix, trail) {
		if (!node)
			return;
		var children = ui.menu.getChildren(node);
		var self = this;

		children.forEach(function(child) {
			var path = prefix ? (prefix + '/' + child.name) : child.name;
			if (self.isHiddenRoute(path))
				return;

			var title = _(child.title || child.name);
			var nextTrail = trail.concat([ title ]);
			var sub = ui.menu.getChildren(child);

			if (child.action && child.action.type) {
				self.routes.push({
					group: trail[1] || trail[0] || 'LuCI',
					title: nextTrail.slice(1).join(' / ') || title,
					path: path,
					url: L.url(path),
					search: (nextTrail.join(' ') + ' ' + path).toLowerCase()
				});
			}

			if (sub.length > 0)
				self.collectRoutes(child, path, nextTrail);
		});
	},

	bindTopbar: function() {
		var self = this;
		var btnCmd = document.getElementById('zora-btn-cmd');
		var btnMode = document.getElementById('zora-btn-mode-toggle');
		var btnLang = document.getElementById('zora-btn-lang-toggle');
		var btnUpd = document.getElementById('zora-btn-update');

		if (btnCmd)
			btnCmd.addEventListener('click', function() { self.openCommandPalette(); });
		if (btnMode) {
			btnMode.addEventListener('click', function() {
				var cur = self.getThemePref();
				var next = (cur === 'auto') ? 'light' : (cur === 'light' ? 'dark' : 'auto');
				self.setThemePref(next);
				self.showToast(next === 'light'
					? Ltxt('已切换至浅色模式', 'Switched to Light mode')
					: (next === 'dark' ? Ltxt('已切换至深色模式', 'Switched to Dark mode') : Ltxt('已切换至跟随系统', 'Switched to Auto mode')));
			});
		}
		if (btnLang) {
			btnLang.addEventListener('click', function() {
				self.toggleLanguage(btnLang);
			});
		}
		if (btnUpd) {
			btnUpd.addEventListener('click', function() {
				self.openUpdateModal(self.updateInfo);
			});
		}
		this.syncThemeButton();
		this.syncLangButton();

		window.addEventListener('zora:lang-changed', function() {
			self.syncShellLocale();
		});
		window.addEventListener('zora:wallpaper-changed', function() {
			self.syncStudioUI();
		});

		if (window.matchMedia) {
			var mq = window.matchMedia('(prefers-color-scheme: dark)');
			var onOs = function() {
				if (self.getThemePref() === 'auto') {
					var resolved = mq.matches ? 'dark' : 'light';
					document.documentElement.setAttribute('data-zora-mode', resolved);
					document.documentElement.setAttribute('data-darkmode', resolved === 'dark' ? 'true' : 'false');
					self.syncStudioUI();
					window.dispatchEvent(new CustomEvent('zora:theme-changed', { detail: { pref: 'auto', mode: resolved } }));
				}
			};
			if (mq.addEventListener) mq.addEventListener('change', onOs);
			else if (mq.addListener) mq.addListener(onOs);
		}

		document.querySelectorAll('[data-zora-nav]').forEach(function(link) {
			link.addEventListener('click', function(ev) {
				var target = link.getAttribute('data-zora-nav');
				if (self.isZoraRoute()) {
					ev.preventDefault();
					self.navigateZoraSubView(target);
				}
			});
		});

		document.addEventListener('click', function(ev) {
			if (self.openCatEl && !self.openCatEl.contains(ev.target))
				self.closeCatDropdown(self.openCatEl);
		});

		window.addEventListener('hashchange', function() {
			self.syncActiveNav();
		});
		window.addEventListener('popstate', function() {
			self.syncActiveNav();
		});
		window.addEventListener('zora:subview-changed', function(ev) {
			var detail = ev && ev.detail ? ev.detail : {};
			self.syncActiveNav(detail.sub, detail.edit);
		});
		window.addEventListener('zora:bento-edit-state', function(ev) {
			var detail = ev && ev.detail ? ev.detail : {};
			self.syncActiveNav(detail.surface, detail.editing);
		});
	},

	navigateZoraSubView: function(sub) {
		var tab = sub || 'dashboard';
		if (tab === 'overview') tab = 'dashboard';
		var targetHash = (tab === 'dashboard') ? '' : ('#' + tab);
		var curIsSettings = this.currentZoraTab() === 'settings';
		var nextIsSettings = (tab === 'settings' || tab.indexOf('settings:') === 0);
		if (window.location.hash !== targetHash) {
			try {
				if (curIsSettings !== nextIsSettings)
					history.pushState(null, '', L.url('admin/zora') + targetHash);
				else
					history.replaceState(null, '', L.url('admin/zora') + targetHash);
			} catch (e) {
				window.location.hash = targetHash;
			}
		}
		window.dispatchEvent(new CustomEvent('zora:navigate', { detail: { sub: tab } }));
		this.syncActiveNav(nextIsSettings ? 'settings' : 'dashboard', tab === 'edit');
	},

	syncActiveNav: function(explicitSub, explicitEdit) {
		var pathKey = this.currentPathKey();
		var isZora = this.isZoraRoute(pathKey);
		var rawTab = explicitSub || this.currentZoraTab();
		var isSettings = (rawTab === 'settings' || String(rawTab).indexOf('settings:') === 0);
		var isEdit = (typeof explicitEdit === 'boolean') ? explicitEdit : (rawTab === 'edit');

		var topNav = document.getElementById('zora-top-nav');
		if (topNav) {
			topNav.querySelectorAll('.tactile-pill').forEach(function(el) {
				if (el.hasAttribute('data-zora-nav')) {
					el.classList.toggle('is-active', isZora && !isSettings);
				} else if (isZora) {
					el.classList.remove('is-active');
				}
			});
		} else {
			document.querySelectorAll('[data-zora-nav]').forEach(function(el) {
				el.classList.toggle('is-active', isZora && !isSettings);
			});
		}

		var menuDrawer = document.getElementById('zora-menu-drawer');
		var menuOpen = !!(menuDrawer && menuDrawer.classList.contains('is-open'));
		var dockLauncher = document.querySelector('#zora-dock-root [data-dock-launcher]');
		if (dockLauncher) {
			dockLauncher.classList.remove('is-launcher');
			dockLauncher.classList.toggle('is-active', menuOpen);
		}

		document.querySelectorAll('#zora-dock-root [data-dock-route]').forEach(function(el) {
			var r = el.getAttribute('data-dock-route');
			var active = false;
			if (!menuOpen) {
				if (isZora) {
					if (r === 'settings') active = isSettings;
					else if (r === 'edit') active = (!isSettings && isEdit);
					else if (r === 'dashboard') active = (!isSettings && !isEdit);
				} else if (pathKey.indexOf('admin/network') === 0) {
					active = (r === 'network');
				} else if (pathKey.indexOf('admin/system') === 0) {
					active = (r === 'system');
				}
			}
			el.classList.toggle('is-active', active);
		});
	},

	mountDock: function() {
		var root = document.getElementById('zora-dock-root');
		if (!root)
			return;

		var self = this;
		var zoraUrl = L.url('admin/zora');
		var netUrl = L.url('admin/network/network');
		var sysUrl = L.url('admin/system/system');

		var makeIcon = function(d) {
			return '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + d + '</svg>';
		};

		var dock = E('aside', { 'class': 'zora-bottom-dock', 'aria-label': 'Zora Floating Dock' });

		var mark = E('a', {
			'class': 'zora-mark',
			'href': zoraUrl,
			'data-tip': 'Zora v' + (this.zoraVersion || '3.6.0') + ' · OpenWrt 25.12',
			'data-dock-route': 'mark',
			'click': function(ev) {
				if (self.isZoraRoute()) {
					ev.preventDefault();
					self.navigateZoraSubView('dashboard');
				}
			}
		});
		mark.innerHTML =
			'<svg width="24" height="24" viewBox="0 0 28 28" fill="none" aria-hidden="true">' +
				'<rect x="4" y="8" width="4.5" height="14" rx="2.25" fill="var(--accent)"/>' +
				'<rect x="10.5" y="4" width="4.5" height="20" rx="2.25" fill="var(--accent)"/>' +
				'<rect x="17" y="10" width="4.5" height="12" rx="2.25" fill="var(--accent)"/>' +
				'<circle cx="24" cy="7.5" r="2.2" fill="var(--accent)"/>' +
			'</svg>';
		dock.appendChild(mark);
		dock.appendChild(E('span', { 'class': 'dock-divider', 'aria-hidden': 'true' }));

		var stack = E('nav', { 'class': 'rail-stack', 'aria-label': 'Dock Navigation' });

		var btnDash = E('a', {
			'class': 'rail-btn',
			'href': zoraUrl,
			'data-tip': T('dock.overview'),
			'data-dock-route': 'dashboard',
			'click': function(ev) {
				if (self.isZoraRoute()) {
					ev.preventDefault();
					self.navigateZoraSubView('dashboard');
				}
			}
		});
		btnDash.innerHTML = makeIcon('<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>');

		var btnEdit = E('a', {
			'class': 'rail-btn',
			'href': zoraUrl + '#edit',
			'data-tip': T('dock.layout'),
			'data-dock-route': 'edit',
			'click': function(ev) {
				if (self.isZoraRoute()) {
					ev.preventDefault();
					window.dispatchEvent(new CustomEvent('zora:toggle-bento-edit'));
				}
			}
		});
		btnEdit.innerHTML = makeIcon('<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>');

		var btnAllMenu = E('button', {
			'type': 'button',
			'class': 'rail-btn',
			'data-tip': T('dock.menu'),
			'data-dock-launcher': '1',
			'aria-label': T('dock.menu'),
			'click': function() { self.openMenuDrawer(); }
		});
		btnAllMenu.innerHTML = makeIcon('<line x1="4" y1="7" x2="20" y2="7"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="17" x2="20" y2="17"/>');

		var btnNetwork = E('a', {
			'class': 'rail-btn',
			'href': netUrl,
			'data-tip': Ltxt('网络接口', 'Network'),
			'data-dock-route': 'network'
		});
		btnNetwork.innerHTML = makeIcon('<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M2 14h4M10 8h4M18 16h4"/>');

		var btnSystem = E('a', {
			'class': 'rail-btn',
			'href': sysUrl,
			'data-tip': T('dock.system'),
			'data-dock-route': 'system'
		});
		btnSystem.innerHTML = makeIcon('<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M2 20h20"/>');

		var btnSettings = E('a', {
			'class': 'rail-btn',
			'href': zoraUrl + '#settings',
			'data-tip': T('nav.settings'),
			'data-dock-route': 'settings',
			'click': function(ev) {
				if (self.isZoraRoute()) {
					ev.preventDefault();
					self.navigateZoraSubView('settings');
				}
			}
		});
		btnSettings.innerHTML = makeIcon('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.78 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>');

		[btnDash, btnEdit, btnAllMenu, btnNetwork, btnSystem, btnSettings].forEach(function(b) {
			stack.appendChild(b);
		});
		dock.appendChild(stack);

		root.appendChild(dock);
		this.bindTooltips(dock);
		this.syncActiveNav();
	},

	bindTooltips: function(scope) {
		var self = this;
		var tipEl = document.getElementById('zora-tooltip');
		if (!tipEl)
			return;
		var canHover = window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches;
		if (!canHover)
			return;

		var hideTip = function() {
			clearTimeout(self.tipTimer);
			tipEl.classList.remove('is-visible');
		};

		var showFor = function(btn) {
			var text = btn.getAttribute('data-tip');
			if (!text)
				return;
			var r = btn.getBoundingClientRect();
			tipEl.textContent = text;
			var tipW = tipEl.offsetWidth || 120;
			var cx = Math.min(window.innerWidth - tipW / 2 - 12, Math.max(tipW / 2 + 12, r.left + r.width / 2));
			tipEl.style.left = cx + 'px';
			tipEl.style.top = Math.max(14, r.top - 10) + 'px';
			tipEl.classList.toggle('is-instant', self.tipIsWarm);
			tipEl.classList.add('is-visible');
			self.tipIsWarm = true;
			clearTimeout(self.tipWarmTimer);
		};

		scope.querySelectorAll('[data-tip]').forEach(function(btn) {
			btn.addEventListener('pointerenter', function(ev) {
				if (ev.pointerType && ev.pointerType !== 'mouse')
					return;
				clearTimeout(self.tipTimer);
				if (self.tipIsWarm) showFor(btn);
				else self.tipTimer = setTimeout(function() { showFor(btn); }, 280);
			});
			btn.addEventListener('pointerleave', function() {
				hideTip();
				self.tipWarmTimer = setTimeout(function() { self.tipIsWarm = false; }, 450);
			});
			btn.addEventListener('pointerdown', hideTip);
			btn.addEventListener('click', hideTip);
		});
	},

	mountOverlays: function() {
		var root = document.getElementById('zora-overlays-root');
		if (!root)
			return;

		var self = this;
		root.innerHTML =
			'<div class="zora-tooltip" id="zora-tooltip" role="tooltip"></div>' +
			'<div class="glass-scrim" id="zora-scrim"></div>' +
			'<div class="cmd-palette glass-overlay-panel" id="zora-cmd-palette" hidden role="dialog" aria-modal="true" aria-label="Command Palette">' +
				'<div class="cmd-input-row">' +
					'<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" style="color:var(--accent)"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>' +
					'<input type="text" class="cmd-input" id="zora-cmd-input" placeholder="' + escHtml(T('cmd.placeholder')) + '" autocomplete="off">' +
					'<button type="button" class="kbd-chip cmd-close-btn" id="zora-cmd-close" aria-label="' + escHtml(T('cmd.close')) + '">' + escHtml(T('cmd.close')) + '</button>' +
				'</div>' +
				'<div class="cmd-results" id="zora-cmd-results"></div>' +
			'</div>' +
			'<div class="glass-modal zora-menu-drawer glass-overlay-panel" id="zora-menu-drawer" role="dialog" aria-modal="true" aria-label="' + escHtml(T('cmd.menu_title')) + '">' +
				'<div class="sheet-grabber" aria-hidden="true"></div>' +
				'<div class="zora-menu-drawer-head">' +
					'<div>' +
						'<div class="zora-menu-drawer-title" id="zora-menu-drawer-title">' + escHtml(T('cmd.menu_title')) + '</div>' +
						'<div class="zora-menu-drawer-sub" id="zora-menu-drawer-sub">' + escHtml(T('cmd.menu_sub')) + '</div>' +
					'</div>' +
					'<button type="button" class="btn-ghost is-sm" id="zora-menu-close">' + escHtml(T('common.close')) + '</button>' +
				'</div>' +
				'<div class="zora-menu-search-wrap">' +
					'<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" style="color:var(--ink-muted);flex-shrink:0;"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>' +
					'<input type="text" id="zora-menu-filter" class="zora-menu-filter-input" placeholder="' + escHtml(T('cmd.menu_filter')) + '" autocomplete="off">' +
				'</div>' +
				'<div class="zora-menu-cat-pills" id="zora-menu-cats"></div>' +
				'<div class="zora-menu-grid" id="zora-menu-grid"></div>' +
				'<div class="zora-menu-drawer-foot" id="zora-menu-foot"></div>' +
			'</div>' +
			'<div class="glass-modal glass-overlay-panel" id="zora-studio-modal" role="dialog" aria-modal="true" aria-label="Zora Appearance and Theme Fallback">' +
				'<div class="sheet-grabber" aria-hidden="true"></div>' +
				'<div style="display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:16px;">' +
					'<div>' +
						'<div id="zora-studio-title" class="zora-overlay-title">' + escHtml(T('studio.appearance_title')) + '</div>' +
						'<div id="zora-studio-sub" class="zora-overlay-sub">Zora v' + escHtml(this.zoraVersion || '3.6.0') + ' · Light / Dark / Auto</div>' +
					'</div>' +
					'<button type="button" class="btn-ghost is-sm" id="zora-studio-close">' + escHtml(T('common.close')) + '</button>' +
				'</div>' +
				'<div style="display:flex;flex-direction:column;gap:14px;">' +
					'<div>' +
						'<div id="zora-studio-lbl-theme" class="zora-sec-label" style="margin-bottom:6px;">' + escHtml(T('studio.theme_mode')) + '</div>' +
						'<div class="seg-control">' +
							'<button type="button" class="seg-btn" data-zora-set-pref="light">' + escHtml(T('nav.theme_light')) + '</button>' +
							'<button type="button" class="seg-btn" data-zora-set-pref="dark">' + escHtml(T('nav.theme_dark')) + '</button>' +
							'<button type="button" class="seg-btn" data-zora-set-pref="auto">' + escHtml(T('nav.theme_auto')) + '</button>' +
						'</div>' +
					'</div>' +
					'<div>' +
						'<div id="zora-studio-lbl-wallpaper" class="zora-sec-label" style="margin-bottom:6px;">' + escHtml(T('wallpaper.label')) + '</div>' +
						'<div class="seg-control">' +
							'<button type="button" class="seg-btn" data-zora-set-wallpaper="solid">' + escHtml(T('wallpaper.solid')) + '</button>' +
							'<button type="button" class="seg-btn" data-zora-set-wallpaper="bing">' + escHtml(T('wallpaper.bing')) + '</button>' +
							'<button type="button" class="seg-btn" data-zora-set-wallpaper="custom">' + escHtml(T('wallpaper.custom')) + '</button>' +
						'</div>' +
					'</div>' +
					'<div>' +
						'<div id="zora-studio-lbl-poll" class="zora-sec-label" style="margin-bottom:6px;">' + escHtml(T('studio.poll_interval')) + '</div>' +
						'<div class="seg-control">' +
							'<button type="button" class="seg-btn" data-zora-set-poll="1">1s</button>' +
							'<button type="button" class="seg-btn" data-zora-set-poll="2">2s</button>' +
							'<button type="button" class="seg-btn" data-zora-set-poll="5">5s</button>' +
						'</div>' +
					'</div>' +
					'<div class="switch-row">' +
						'<div class="switch-info"><span class="switch-title" id="zora-studio-lbl-bento-title">' + escHtml(Ltxt('Bento 布局', 'Bento Layout')) + '</span><span class="switch-desc" id="zora-studio-lbl-bento-desc">' + escHtml(Ltxt('重置所有卡片列宽、行高与显隐状态', 'Reset card widths, heights, and visibility')) + '</span></div>' +
						'<button type="button" class="btn-tactile" id="zora-studio-reset-bento">' + escHtml(T('studio.reset_layout')) + '</button>' +
					'</div>' +
					'<div class="switch-row" style="flex-direction:column;align-items:stretch;gap:10px;">' +
						'<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">' +
							'<div class="switch-info"><span class="switch-title" id="zora-studio-lbl-fallback-title">' + escHtml(Ltxt('主题回退', 'Theme Fallback')) + '</span><span class="switch-desc" id="zora-studio-lbl-fallback-desc">' + escHtml(Ltxt('通过 UCI 切回官方默认主题，不触碰 fw4 / dnsmasq', 'Switch back to official theme via UCI without touching fw4 or dnsmasq')) + '</span></div>' +
							'<a class="btn-ghost" id="zora-studio-sys-link" href="' + L.url('admin/system/system') + '">' + escHtml(Ltxt('系统语言与主题设置', 'System Theme Settings')) + ' <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17 17 7M7 7h10v10"/></svg></a>' +
						'</div>' +
						'<div id="zora-escape-buttons" style="display:flex;gap:8px;flex-wrap:wrap;">' +
							'<button type="button" class="btn-tactile" id="zora-studio-bootstrap-btn" data-escape-theme="/luci-static/bootstrap">' + escHtml(Ltxt('切换回官方默认 Bootstrap', 'Switch to Bootstrap')) + '</button>' +
						'</div>' +
					'</div>' +
				'</div>' +
			'</div>' +
			'<div class="toast-stack" id="zora-toast-stack" aria-live="polite"></div>';

		document.getElementById('zora-scrim').addEventListener('click', function() { self.closeOverlays(); });
		document.getElementById('zora-studio-close').addEventListener('click', function() { self.closeOverlays(); });
		var cmdClose = document.getElementById('zora-cmd-close');
		if (cmdClose) cmdClose.addEventListener('click', function() { self.closeOverlays(); });
		var menuClose = document.getElementById('zora-menu-close');
		if (menuClose) menuClose.addEventListener('click', function() { self.closeOverlays(); });

		var menuFilter = document.getElementById('zora-menu-filter');
		if (menuFilter) {
			menuFilter.addEventListener('input', function() {
				self.renderMenuGrid();
			});
		}

		root.querySelectorAll('[data-zora-set-pref]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				self.setThemePref(btn.getAttribute('data-zora-set-pref'));
			});
		});

		root.querySelectorAll('[data-zora-set-wallpaper]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var m = btn.getAttribute('data-zora-set-wallpaper');
				self.setWallpaperPref(m);
				var msg = (m === 'solid')
					? Ltxt('已切换至纯净画布', 'Switched to Solid canvas')
					: (m === 'custom'
						? Ltxt('已切换至自定义壁纸（可在「设置 → 外观与语言」上传图片）', 'Switched to Custom wallpaper (upload in Settings → Appearance)')
						: Ltxt('已切换至必应每日壁纸', 'Switched to Bing Daily wallpaper'));
				self.showToast(msg, 'ok');
			});
		});

		root.querySelectorAll('[data-zora-set-poll]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var sec = Number(btn.getAttribute('data-zora-set-poll'));
				if (sec !== 1 && sec !== 2 && sec !== 5) sec = 2;
				try { localStorage.setItem('zora_poll_sec', String(sec)); } catch (e) {}
				if (self.isZoraRoute()) {
					window.dispatchEvent(new CustomEvent('zora:poll-changed', { detail: { sec: sec } }));
				} else {
					try { callZoraPrefsSet(JSON.stringify({ poll_sec: sec })).catch(function() {}); } catch (e) {}
				}
				self.syncStudioUI();
				self.showToast(Ltxt('已将实时刷新频率设为 ' + sec + ' 秒', 'Poll interval set to ' + sec + 's'), 'ok');
			});
		});

		var resetBentoBtn = document.getElementById('zora-studio-reset-bento');
		if (resetBentoBtn) {
			resetBentoBtn.addEventListener('click', function() {
				try { localStorage.removeItem('zora_bento_v4'); } catch (e) {}
				if (self.isZoraRoute()) {
					window.dispatchEvent(new CustomEvent('zora:reset-bento'));
				} else {
					try { callZoraPrefsSet(JSON.stringify({ bento: [] })).catch(function() {}); } catch (e) {}
				}
				self.showToast(Ltxt('已恢复默认 Bento 布局', 'Bento layout reset to default'), 'ok');
			});
		}

		root.querySelectorAll('[data-escape-theme]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				self.switchLuciTheme(btn.getAttribute('data-escape-theme'), btn);
			});
		});

		var cmdInput = document.getElementById('zora-cmd-input');
		cmdInput.addEventListener('input', function(ev) {
			self.filterCommands(ev.target.value);
		});

		this.syncStudioUI();

		var menuDrawer = document.getElementById('zora-menu-drawer');
		if (menuDrawer) this.bindSheetSwipe(menuDrawer, function() { self.closeOverlays(); });
		var studioModal = document.getElementById('zora-studio-modal');
		if (studioModal) this.bindSheetSwipe(studioModal, function() { self.closeOverlays(); });

		window.ZoraShell = {
			openCommandPalette: function() { self.openCommandPalette(); },
			openMenuDrawer: function() { self.openMenuDrawer(); },
			openStudio: function() { self.openStudio(); },
			openUpdateModal: function(checkData) { self.openUpdateModal(checkData); },
			syncUpdateBadge: function(checkData) { self.syncUpdateBadge(checkData); },
			syncLangButton: function() { self.syncLangButton(); },
			syncShellLocale: function() { self.syncShellLocale(); },
			closeOverlays: function() { self.closeOverlays(); },
			dismissDynamicOverlay: function(el) { self.dismissDynamicOverlay(el); },
			bindSheetSwipe: function(sheetEl, onClose) { self.bindSheetSwipe(sheetEl, onClose); },
			navigateZoraTab: function(tab) { self.navigateZoraSubView(tab); },
			showToast: function(msg, tone) { self.showToast(msg, tone); },
			confirm: function(opts) { return self.openConfirm(opts); },
			getThemePref: function() { return self.getThemePref(); },
			setThemePref: function(p) { self.setThemePref(p); },
			getWallpaperPref: function() { return self.getWallpaperPref(); },
			setWallpaperPref: function(m) { self.setWallpaperPref(m); },
			setMode: function(m) { self.setThemePref(m); },
			syncStudioUI: function() { self.syncStudioUI(); },
			syncThemeButton: function() { self.syncThemeButton(); },
			syncSegControls: function(instant) { _zoraSyncAllSegs(instant); },
			syncScrollFades: function(root) { _zoraSyncScrollFades(root); },
			enhanceSelects: function(root) { _zoraEnhanceSelects(root); },
			renderMarkdown: renderMarkdown
		};
	},

	bindSheetSwipe: function(sheetEl, onClose) {
		if (!sheetEl || typeof onClose !== 'function') return;
		if (sheetEl.getAttribute('data-zora-swipe-bound') === '1') return;
		sheetEl.setAttribute('data-zora-swipe-bound', '1');

		sheetEl.addEventListener('pointerdown', function(ev) {
			if (window.innerWidth > 760) return;
			if (!sheetEl.classList.contains('is-open')) return;
			if (ev.button && ev.button !== 0) return;
			var grabber = ev.target && ev.target.closest ? ev.target.closest('.sheet-grabber') : null;
			if (!grabber) return;

			ev.preventDefault();
			var pointerId = ev.pointerId;
			var startY = ev.clientY;
			var startT = Date.now();
			var dragging = true;

			try { sheetEl.setPointerCapture(pointerId); } catch (e) {}
			sheetEl.style.transition = 'none';

			var onMove = function(me) {
				if (!dragging || me.pointerId !== pointerId) return;
				var rawDy = me.clientY - startY;
				var dy = rawDy >= 0 ? rawDy : (rawDy / (1 + Math.abs(rawDy) / 48));
				sheetEl.style.transform = 'translateY(' + dy.toFixed(1) + 'px)';
			};

			var onEnd = function(ue) {
				if (!dragging || ue.pointerId !== pointerId) return;
				dragging = false;
				try { sheetEl.releasePointerCapture(pointerId); } catch (e) {}
				sheetEl.removeEventListener('pointermove', onMove);
				sheetEl.removeEventListener('pointerup', onEnd);
				sheetEl.removeEventListener('pointercancel', onEnd);

				var rawDy = ue.clientY - startY;
				var dt = Math.max(1, Date.now() - startT);
				var velocity = rawDy / dt;
				var shouldClose = ue.type !== 'pointercancel' && (rawDy > 88 || (rawDy > 18 && velocity > 0.11));

				sheetEl.style.transition = '';
				sheetEl.style.transform = '';
				if (shouldClose) onClose();
			};

			sheetEl.addEventListener('pointermove', onMove);
			sheetEl.addEventListener('pointerup', onEnd);
			sheetEl.addEventListener('pointercancel', onEnd);
		});
	},

	dismissDynamicOverlay: function(el) {
		if (!el || el.getAttribute('data-zora-closing') === '1') return;
		el.setAttribute('data-zora-closing', '1');
		el.removeAttribute('id');
		el.classList.remove('is-open');
		var delay = prefersReducedMotion() ? 0 : 190;
		if (delay === 0) {
			if (el.parentNode) el.parentNode.removeChild(el);
		} else {
			setTimeout(function() {
				if (el.parentNode) el.parentNode.removeChild(el);
			}, delay);
		}
	},

	renderMenuDrawerBody: function() {
		var catsEl = document.getElementById('zora-menu-cats');
		var footEl = document.getElementById('zora-menu-foot');
		if (!catsEl || !footEl)
			return;

		var self = this;
		catsEl.innerHTML = '';

		var makeCatBtn = function(key, label) {
			var b = E('button', {
				'type': 'button',
				'class': 'micro-pill' + (self.menuCatFilter === key ? ' is-active' : ''),
				'click': function() {
					self.menuCatFilter = key;
					catsEl.querySelectorAll('button').forEach(function(x) {
						x.classList.toggle('is-active', x === b);
					});
					self.renderMenuGrid();
				}
			}, label);
			return b;
		};

		catsEl.appendChild(makeCatBtn('all', T('cmd.cat_all')));
		this.categories.forEach(function(cat) {
			catsEl.appendChild(makeCatBtn(cat.name, cat.title));
		});

		footEl.innerHTML = '';
		footEl.appendChild(E('a', {
			'class': 'btn-tactile',
			'href': L.url('admin/zora'),
			'click': function(ev) {
				if (self.isZoraRoute()) {
					ev.preventDefault();
					self.closeOverlays();
					self.navigateZoraSubView('overview');
				}
			}
		}, Ltxt('返回 Zora 控制台', 'Back to Zora Console')));

		if (this.logoutNode) {
			footEl.appendChild(E('a', {
				'class': 'btn-ghost zora-logout-pill',
				'href': this.logoutNode.url
			}, T('nav.logout')));
		}

		this.renderMenuGrid();
	},

	renderMenuGrid: function() {
		var grid = document.getElementById('zora-menu-grid');
		var inp = document.getElementById('zora-menu-filter');
		if (!grid)
			return;

		var q = inp ? (inp.value || '').trim().toLowerCase() : '';
		var pathKey = this.currentPathKey();
		var catFilter = this.menuCatFilter || 'all';
		grid.innerHTML = '';

		var shownGroups = 0;
		this.categories.forEach(function(cat) {
			if (catFilter !== 'all' && cat.name !== catFilter)
				return;

			var items = cat.items.filter(function(item) {
				if (!q) return true;
				return item.search.indexOf(q) !== -1 || cat.title.toLowerCase().indexOf(q) !== -1;
			});
			if (!items.length && cat.items.length > 0)
				return;

			shownGroups++;
			var sec = E('section', { 'class': 'zora-menu-group' }, [
				E('div', { 'class': 'zora-menu-group-head' }, [
					E('span', {}, cat.title),
					E('span', { 'class': 'zora-menu-group-count tabular' }, String(items.length || 1))
				])
			]);

			var list = E('div', { 'class': 'zora-menu-group-links' });
			var arrowSvg = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>';
			if (items.length) {
				items.forEach(function(sub) {
					var isAct = (pathKey === sub.path || pathKey.indexOf(sub.path + '/') === 0);
					var arrowEl = E('span', { 'class': 'zora-menu-link-arrow', 'aria-hidden': 'true' });
					arrowEl.innerHTML = arrowSvg;
					list.appendChild(E('a', {
						'class': 'zora-menu-link' + (isAct ? ' is-active' : ''),
						'href': sub.url
					}, [
						E('span', { 'class': 'zora-menu-link-title' }, sub.title),
						arrowEl
					]));
				});
			} else {
				var isCatAct = (pathKey === cat.path);
				var catArrowEl = E('span', { 'class': 'zora-menu-link-arrow', 'aria-hidden': 'true' });
				catArrowEl.innerHTML = arrowSvg;
				list.appendChild(E('a', {
					'class': 'zora-menu-link' + (isCatAct ? ' is-active' : ''),
					'href': cat.url
				}, [
					E('span', { 'class': 'zora-menu-link-title' }, cat.title),
					catArrowEl
				]));
			}
			sec.appendChild(list);
			grid.appendChild(sec);
		});

		if (!shownGroups) {
			grid.appendChild(E('div', { 'class': 'zora-empty' }, T('cmd.empty')));
		}
	},

	openMenuDrawer: function() {
		var drawer = document.getElementById('zora-menu-drawer');
		var wasOpen = drawer && drawer.classList.contains('is-open');
		this.closeOverlays();
		if (wasOpen)
			return;

		this.renderMenuDrawerBody();
		var scrim = document.getElementById('zora-scrim');
		var inp = document.getElementById('zora-menu-filter');
		if (scrim) scrim.classList.add('is-open');
		if (drawer) drawer.classList.add('is-open');
		document.body.classList.add('zora-overlay-lock');
		this.syncActiveNav();
		if (inp) {
			inp.value = '';
			this.renderMenuGrid();
		}
	},

	switchLuciTheme: function(mediaUrlBase, btn) {
		var self = this;
		if (btn) btn.disabled = true;
		self.showToast(Ltxt('正在通过 UCI 切换主题: ', 'Switching theme via UCI: ') + mediaUrlBase);

		uci.load('luci').then(function() {
			uci.set('luci', 'main', 'mediaurlbase', mediaUrlBase);
			return uci.save();
		}).then(function() {
			return uci.apply();
		}).then(function() {
			window.location.reload();
		}).catch(function(err) {
			if (btn) btn.disabled = false;
			self.showToast(Ltxt('切换失败，请前往 系统 / 系统设置 手动切换: ', 'Theme switch failed, please switch under System -> System: ') + (err && err.message ? err.message : ''), 'danger');
		});
	},

	getThemePref: function() {
		var p = document.documentElement.getAttribute('data-zora-pref');
		if (p === 'light' || p === 'dark' || p === 'auto') return p;
		try {
			var ls = localStorage.getItem('zora_theme_pref') || localStorage.getItem('zora_mode') || 'auto';
			if (ls === 'light' || ls === 'dark' || ls === 'auto') return ls;
		} catch (e) {}
		return 'auto';
	},

	syncThemeButton: function() {
		var p = this.getThemePref();
		var ico = document.getElementById('zora-theme-ico');
		var lbl = document.getElementById('zora-theme-lbl');
		var icons = {
			light: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg>',
			dark: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>',
			auto: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8"/><path d="M12 4v16"/></svg>'
		};
		if (ico) ico.innerHTML = icons[p] || icons.auto;
		if (lbl) lbl.textContent = p === 'light' ? T('nav.theme_light') : (p === 'dark' ? T('nav.theme_dark') : T('nav.theme_auto'));
	},

	renderMarkdown: renderMarkdown,

	toggleLanguage: function(btnEl) {
		var self = this;
		var isZora = this.isZoraRoute();
		if (!isZora && this._langSwitching) return;

		var cur = (zi18n && zi18n.getLang) ? zi18n.getLang() : (isEn() ? 'en' : 'zh');
		var next = (cur === 'zh') ? 'en' : 'zh';
		var syncPromise;

		if (zrpc && typeof zrpc.setLang === 'function') {
			syncPromise = Promise.resolve(zrpc.setLang(next));
		} else {
			if (zi18n && zi18n.setLang) zi18n.setLang(next);
			try { callZoraPrefsSet(JSON.stringify({ lang: next })).catch(function() {}); } catch (e) {}
			syncPromise = syncLuciLangDirect(next);
		}

		if (!isZora) {
			this._langSwitching = true;
			if (btnEl) btnEl.disabled = true;
			self.showToast(next === 'en' ? 'Switching language…' : '切换语言中…');
			syncPromise.catch(function() {}).then(function() {
				window.location.reload();
			});
		} else {
			self.showToast(next === 'en' ? 'Language switched to English' : '界面语言已切换为中文');
		}
	},

	syncLangButton: function() {
		var btn = document.getElementById('zora-btn-lang-toggle');
		if (!btn) return;
		var en = isEn();
		btn.textContent = en ? '中文' : 'EN';
		btn.title = T('nav.lang_toggle');
		btn.setAttribute('aria-label', T('nav.lang_toggle'));
	},

	syncUpdateBadge: function(checkData) {
		if (checkData && typeof checkData === 'object') {
			this.updateInfo = checkData;
			if (checkData.current) {
				this.zoraVersion = String(checkData.current);
				var fv = document.getElementById('zora-footer-ver');
				if (fv) fv.textContent = 'Zora v' + this.zoraVersion;
				var mark = document.querySelector('#zora-dock-root [data-dock-route="mark"]');
				if (mark) mark.setAttribute('data-tip', 'Zora v' + this.zoraVersion + ' · OpenWrt 25.12');
				var studioSub = document.getElementById('zora-studio-sub');
				if (studioSub) studioSub.textContent = 'Zora v' + this.zoraVersion + ' · Light / Dark / Auto';
			}
		}
		var btn = document.getElementById('zora-btn-update');
		if (!btn) return;
		var info = this.updateInfo;
		if (info && info.has_update && info.latest) {
			var label = isEn() ? ('Update v' + info.latest) : ('新版本 v' + info.latest);
			btn.textContent = label;
			btn.title = T('update.available') + ': v' + info.latest;
			btn.setAttribute('aria-label', label);
			btn.classList.add('is-available');
		} else {
			btn.classList.remove('is-available');
			btn.textContent = '';
		}
	},

	syncShellLocale: function() {
		var btnCmd = document.getElementById('zora-btn-cmd');
		if (btnCmd) {
			btnCmd.title = T('nav.cmd_title');
			btnCmd.setAttribute('aria-label', T('nav.search'));
		}
		var btnMode = document.getElementById('zora-btn-mode-toggle');
		if (btnMode) {
			btnMode.title = T('nav.theme_cycle');
			btnMode.setAttribute('aria-label', T('nav.theme_cycle'));
		}
		this.syncThemeButton();
		this.syncLangButton();
		this.syncUpdateBadge(this.updateInfo);
		this.renderTopNav();
		this.syncActiveNav();

		var dockRoot = document.getElementById('zora-dock-root');
		if (dockRoot) {
			var dockMap = {
				mark: 'Zora v' + (this.zoraVersion || '3.6.0') + ' · OpenWrt 25.12',
				dashboard: T('dock.overview'),
				edit: T('dock.layout'),
				network: Ltxt('网络接口', 'Network'),
				system: T('dock.system'),
				settings: T('nav.settings')
			};
			Object.keys(dockMap).forEach(function(route) {
				var el = dockRoot.querySelector('[data-dock-route="' + route + '"]');
				if (el) el.setAttribute('data-tip', dockMap[route]);
			});
			var launcher = dockRoot.querySelector('[data-dock-launcher]');
			if (launcher) {
				launcher.setAttribute('data-tip', T('dock.menu'));
				launcher.setAttribute('aria-label', T('dock.menu'));
			}
		}

		var cmdInput = document.getElementById('zora-cmd-input');
		if (cmdInput) cmdInput.placeholder = T('cmd.placeholder');
		var cmdClose = document.getElementById('zora-cmd-close');
		if (cmdClose) {
			cmdClose.textContent = T('cmd.close');
			cmdClose.setAttribute('aria-label', T('cmd.close'));
		}
		var cmdPal = document.getElementById('zora-cmd-palette');
		if (cmdPal && !cmdPal.hidden && cmdPal.classList.contains('is-open')) {
			this.filterCommands(cmdInput ? cmdInput.value : '');
		}

		var menuDrawer = document.getElementById('zora-menu-drawer');
		if (menuDrawer) menuDrawer.setAttribute('aria-label', T('cmd.menu_title'));
		var menuTitle = document.getElementById('zora-menu-drawer-title');
		if (menuTitle) menuTitle.textContent = T('cmd.menu_title');
		var menuSub = document.getElementById('zora-menu-drawer-sub');
		if (menuSub) menuSub.textContent = T('cmd.menu_sub');
		var menuClose = document.getElementById('zora-menu-close');
		if (menuClose) menuClose.textContent = T('common.close');
		var menuFilter = document.getElementById('zora-menu-filter');
		if (menuFilter) menuFilter.placeholder = T('cmd.menu_filter');
		this.renderMenuDrawerBody();

		var setText = function(id, val) {
			var el = document.getElementById(id);
			if (el) el.textContent = val;
		};
		setText('zora-studio-title', T('studio.appearance_title'));
		setText('zora-studio-sub', 'Zora v' + (this.zoraVersion || '3.6.0') + ' · Light / Dark / Auto');
		setText('zora-studio-close', T('common.close'));
		setText('zora-studio-lbl-theme', T('studio.theme_mode'));
		setText('zora-studio-lbl-wallpaper', T('wallpaper.label'));
		setText('zora-studio-lbl-poll', T('studio.poll_interval'));
		setText('zora-studio-lbl-bento-title', Ltxt('Bento 布局', 'Bento Layout'));
		setText('zora-studio-lbl-bento-desc', Ltxt('重置所有卡片列宽、行高与显隐状态', 'Reset card widths, heights, and visibility'));
		setText('zora-studio-reset-bento', T('studio.reset_layout'));
		setText('zora-studio-lbl-fallback-title', Ltxt('主题回退', 'Theme Fallback'));
		setText('zora-studio-lbl-fallback-desc', Ltxt('通过 UCI 切回官方默认主题，不触碰 fw4 / dnsmasq', 'Switch back to official theme via UCI without touching fw4 or dnsmasq'));
		setText('zora-studio-bootstrap-btn', Ltxt('切换回官方默认 Bootstrap', 'Switch to Bootstrap'));

		var sysLink = document.getElementById('zora-studio-sys-link');
		if (sysLink) {
			sysLink.innerHTML = escHtml(Ltxt('系统语言与主题设置', 'System Theme Settings')) +
				' <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17 17 7M7 7h10v10"/></svg>';
		}
		var prefLight = document.querySelector('[data-zora-set-pref="light"]');
		if (prefLight) prefLight.textContent = T('nav.theme_light');
		var prefDark = document.querySelector('[data-zora-set-pref="dark"]');
		if (prefDark) prefDark.textContent = T('nav.theme_dark');
		var prefAuto = document.querySelector('[data-zora-set-pref="auto"]');
		if (prefAuto) prefAuto.textContent = T('nav.theme_auto');
		var wpSolid = document.querySelector('[data-zora-set-wallpaper="solid"]');
		if (wpSolid) wpSolid.textContent = T('wallpaper.solid');
		var wpBing = document.querySelector('[data-zora-set-wallpaper="bing"]');
		if (wpBing) wpBing.textContent = T('wallpaper.bing');
		var wpCustom = document.querySelector('[data-zora-set-wallpaper="custom"]');
		if (wpCustom) wpCustom.textContent = T('wallpaper.custom');

		if (document.getElementById('zora-update-modal')) {
			this.renderUpdateModal();
		}
	},

	setThemePref: function(pref) {
		var p = (pref === 'light' || pref === 'dark' || pref === 'auto') ? pref : 'auto';
		var resolved = (p === 'auto')
			? (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
			: p;
		document.documentElement.setAttribute('data-zora-pref', p);
		document.documentElement.setAttribute('data-zora-mode', resolved);
		document.documentElement.setAttribute('data-darkmode', resolved === 'dark' ? 'true' : 'false');
		try {
			localStorage.setItem('zora_theme_pref', p);
			localStorage.setItem('zora_mode', p);
		} catch (e) {}
		this.syncThemeButton();
		this.syncStudioUI();
		window.dispatchEvent(new CustomEvent('zora:theme-changed', { detail: { pref: p, mode: resolved } }));
	},

	setMode: function(mode) {
		this.setThemePref(mode);
	},

	getWallpaperPref: function() {
		var attr = document.documentElement.getAttribute('data-zora-wallpaper');
		if (attr === 'solid' || attr === 'bing' || attr === 'custom') return attr;
		try {
			var ls = localStorage.getItem('zora_wallpaper');
			if (ls === 'solid' || ls === 'bing' || ls === 'custom') return ls;
		} catch (e) {}
		return 'solid';
	},

	setWallpaperPref: function(mode) {
		var m = (mode === 'bing' || mode === 'custom' || mode === 'solid') ? mode : 'solid';
		try { localStorage.setItem('zora_wallpaper', m); } catch (e) {}
		document.documentElement.setAttribute('data-zora-wallpaper', m);
		try { callZoraPrefsSet(JSON.stringify({ wallpaper: m })).catch(function() {}); } catch (e) {}
		this.syncStudioUI();
		window.dispatchEvent(new CustomEvent('zora:wallpaper-changed', { detail: { wallpaper: m } }));
	},

	scheduleAutoUpdateCheck: function() {
		var self = this;
		if (this._autoUpdScheduled) return;
		this._autoUpdScheduled = true;
		setTimeout(function() {
			if (self.isZoraRoute() || self.updateInfo || self._updChecking || self._updApplying) return;
			self._updChecking = true;
			callZoraUpdateCheck('').then(function(res) {
				self._updChecking = false;
				if (res && typeof res === 'object' && res.current) {
					self.syncUpdateBadge(res);
					if (document.getElementById('zora-update-modal')) {
						self.renderUpdateModal();
					}
				}
			}).catch(function() {
				self._updChecking = false;
			});
		}, 2000);
	},

	syncStudioUI: function() {
		var pref = this.getThemePref();
		var wp = this.getWallpaperPref();
		var pollSec = 2;
		try {
			var pv = Number(localStorage.getItem('zora_poll_sec') || '2');
			if (pv === 1 || pv === 2 || pv === 5) pollSec = pv;
		} catch (e) {}

		document.querySelectorAll('[data-zora-set-pref]').forEach(function(btn) {
			btn.classList.toggle('is-active', btn.getAttribute('data-zora-set-pref') === pref);
		});
		document.querySelectorAll('[data-zora-set-wallpaper]').forEach(function(btn) {
			btn.classList.toggle('is-active', btn.getAttribute('data-zora-set-wallpaper') === wp);
		});
		document.querySelectorAll('[data-zora-set-poll]').forEach(function(btn) {
			btn.classList.toggle('is-active', Number(btn.getAttribute('data-zora-set-poll')) === pollSec);
		});
	},

	stopUpdatePoll: function() {
		if (this._updPollTimer) {
			clearInterval(this._updPollTimer);
			this._updPollTimer = 0;
		}
	},

	closeOverlays: function() {
		var self = this;
		this.closeCatDropdown();
		this.stopUpdatePoll();
		var cfmBd = document.getElementById('zora-confirm-backdrop');
		if (cfmBd && typeof cfmBd._resolve === 'function') {
			try { cfmBd._resolve(false); } catch (e) {}
		}
		var scrim = document.getElementById('zora-scrim');
		var cmd = document.getElementById('zora-cmd-palette');
		var menu = document.getElementById('zora-menu-drawer');
		var studio = document.getElementById('zora-studio-modal');
		var pop = document.getElementById('zora-svc-popover');
		var rangePop = document.getElementById('zora-range-popover');
		var wgModal = document.getElementById('zora-wg-modal');
		var updModal = document.getElementById('zora-update-modal');
		if (scrim) {
			scrim.classList.remove('is-instant');
			scrim.classList.remove('is-open');
		}
		if (cmd) {
			clearTimeout(this._cmdHideTimer);
			this._cmdHideTimer = 0;
			if (cmd.classList.contains('is-open') || !cmd.hidden) {
				cmd.classList.remove('is-open');
				var cmdDelay = prefersReducedMotion() ? 0 : 150;
				if (cmdDelay === 0) {
					cmd.hidden = true;
				} else {
					this._cmdHideTimer = setTimeout(function() {
						self._cmdHideTimer = 0;
						if (!cmd.classList.contains('is-open')) cmd.hidden = true;
					}, cmdDelay);
				}
			}
		}
		if (menu) menu.classList.remove('is-open');
		if (studio) studio.classList.remove('is-open');
		if (pop) this.dismissDynamicOverlay(pop);
		if (rangePop) this.dismissDynamicOverlay(rangePop);
		if (wgModal) this.dismissDynamicOverlay(wgModal);
		if (updModal) this.dismissDynamicOverlay(updModal);
		document.body.classList.remove('zora-overlay-lock');
		this.syncActiveNav();
		window.dispatchEvent(new CustomEvent('zora:overlays-close'));
	},

	openStudio: function() {
		this.closeOverlays();
		this.syncStudioUI();
		var scrim = document.getElementById('zora-scrim');
		var studio = document.getElementById('zora-studio-modal');
		if (scrim) scrim.classList.add('is-open');
		if (studio) studio.classList.add('is-open');
		document.body.classList.add('zora-overlay-lock');
	},

	openUpdateModal: function(checkData) {
		if (checkData && typeof checkData === 'object') {
			this.syncUpdateBadge(checkData);
		}
		this.closeOverlays();

		var self = this;
		var root = document.getElementById('zora-overlays-root') || document.body;
		root.querySelectorAll('.zora-upd-modal[data-zora-closing="1"]').forEach(function(el) {
			if (el.parentNode) el.parentNode.removeChild(el);
		});

		var modal = E('div', {
			'id': 'zora-update-modal',
			'class': 'glass-modal glass-overlay-panel zora-upd-modal',
			'role': 'dialog',
			'aria-modal': 'true',
			'aria-label': T('update.modal_title')
		});
		root.appendChild(modal);
		this.renderUpdateModal();
		this.bindSheetSwipe(modal, function() { self.closeOverlays(); });
		modal.style.setProperty('--zora-pop-origin', window.innerWidth <= 760 ? 'bottom center' : 'center center');

		var scrim = document.getElementById('zora-scrim');
		if (scrim) scrim.classList.add('is-open');
		document.body.classList.add('zora-overlay-lock');

		void modal.offsetWidth;
		modal.classList.add('is-open');

		if (!this.updateInfo && !this._updApplying && !this._updChecking) {
			this.refreshUpdateCheck(false);
		}
	},

	refreshUpdateCheck: function(force) {
		var self = this;
		this._updChecking = true;
		this.renderUpdateModal();
		callZoraUpdateCheck(force ? '1' : '').then(function(res) {
			self._updChecking = false;
			if (res && typeof res === 'object') {
				self.syncUpdateBadge(res);
			}
			self.renderUpdateModal();
		}).catch(function(err) {
			self._updChecking = false;
			self.updateInfo = self.updateInfo || {
				current: self.zoraVersion || '3.6.0',
				latest: self.zoraVersion || '3.6.0',
				has_update: false,
				status: 'offline',
				error: (err && err.message) || Ltxt('检查更新失败', 'Update check failed')
			};
			self.renderUpdateModal();
		});
	},

	formatUpdateStageText: function(st) {
		var state = (st && st.state) || 'starting';
		var pct = Math.max(0, Math.min(100, Number(st && st.progress) || 0));
		if (state === 'downloading') return T('update.downloading', { pct: pct });
		if (state === 'verifying') return T('update.verifying');
		if (state === 'staging') return T('update.staging');
		if (state === 'installing') return T('update.installing');
		if (state === 'restarting') return T('update.restarting');
		if (state === 'done') return Ltxt('更新完成，正在刷新...', 'Update complete, reloading...');
		if (state === 'error') return T('update.error', { msg: (st && (st.error || st.message)) || Ltxt('未知错误', 'Unknown error') });
		return Ltxt('正在启动更新程序...', 'Starting updater...');
	},

	renderUpdateModal: function() {
		var modal = document.getElementById('zora-update-modal');
		if (!modal) return;

		var self = this;
		var info = this.updateInfo || {};
		var curVer = info.current || this.zoraVersion || '3.6.0';
		var hasUpd = !!(info.has_update && info.latest);
		var latestVer = info.latest || curVer;
		var st = this._updLastStatus;
		var stState = (st && st.state) || '';
		var isProgressMode = this._updApplying || stState === 'done' || stState === 'error';

		var bodyHtml = '';
		if (isProgressMode) {
			var pct = Math.max(0, Math.min(100, Number(st && st.progress) || 0));
			var barCls = 'zora-upd-bar' + (stState === 'done' ? ' is-done' : (stState === 'error' ? ' is-error' : ''));
			var stageKey = 'update.state.' + stState;
			var stageBadge = (stState && T(stageKey) !== stageKey) ? T(stageKey) : Ltxt('处理中', 'Running');
			bodyHtml =
				'<div class="zora-upd-progress">' +
					'<div class="zora-upd-progress-meta">' +
						'<span>' + escHtml(this.formatUpdateStageText(st)) + '</span>' +
						'<span class="mono tabular">' + pct + '%</span>' +
					'</div>' +
					'<div class="zora-upd-track"><div class="' + barCls + '" style="width:' + pct + '%"></div></div>' +
					'<div style="display:flex;justify-content:space-between;align-items:center;font-size:11px;color:var(--ink-muted);">' +
						'<span>' + escHtml(stageBadge) + '</span>' +
						'<span class="mono">' + escHtml(st && st.message ? st.message : '') + '</span>' +
					'</div>' +
				'</div>';
		} else {
			var bodyStr = (typeof info.body === 'string') ? info.body.trim() : '';
			var releaseUrl = (typeof info.html_url === 'string' && /^https?:\/\//i.test(info.html_url.trim()))
				? info.html_url.trim()
				: (latestVer
					? ('https://github.com/rheatin/zora/releases/tag/v' + String(latestVer).replace(/^[vV]/, ''))
					: 'https://github.com/rheatin/zora/releases');
			var linkIconSvg = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17 17 7M7 7h10v10"/></svg>';
			var notesInner = '';
			var showNotesHead = false;
			var isMdNotes = false;

			if (this._updChecking) {
				notesInner = escHtml(T('update.checking'));
			} else if (bodyStr) {
				showNotesHead = true;
				isMdNotes = true;
				notesInner = self.renderMarkdown(bodyStr);
			} else if (info.status === 'offline') {
				notesInner = escHtml(Ltxt('无法连接 GitHub 发布服务：', 'Unable to reach release service: ') + (info.error || 'offline'));
			} else if (info.status === 'no_release') {
				notesInner = escHtml(Ltxt('当前仓库暂无已发布的 Release 包。', 'No published releases found.'));
			} else if (hasUpd) {
				showNotesHead = true;
				notesInner =
					'<div>' + escHtml(Ltxt('已检测到新版本，点击下方「立即更新」即可执行校验安装。', 'A new release is available for installation.')) + '</div>' +
					'<div style="white-space:normal;margin-top:8px;">' +
						'<a class="btn-ghost" href="' + escHtml(releaseUrl) + '" target="_blank" rel="noopener noreferrer" style="display:inline-flex;align-items:center;gap:5px;">' +
							escHtml(Ltxt('在 GitHub 查看更新说明', 'View Release Notes on GitHub')) + ' ' + linkIconSvg +
						'</a>' +
					'</div>';
			} else if (info.checked_at) {
				notesInner =
					'<div>' + escHtml(T('update.uptodate') + ' (v' + curVer + ')') + '</div>' +
					'<div style="white-space:normal;margin-top:8px;">' +
						'<a class="btn-ghost" href="' + escHtml(releaseUrl) + '" target="_blank" rel="noopener noreferrer" style="display:inline-flex;align-items:center;gap:5px;">' +
							escHtml(Ltxt('查看 GitHub Release 页面', 'View GitHub Release')) + ' ' + linkIconSvg +
						'</a>' +
					'</div>';
			} else {
				notesInner = escHtml(T('update.checking'));
			}

			var notesHeadHtml = showNotesHead
				? ('<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:-6px;">' +
					'<span class="zora-sec-label">' + escHtml(T('update.release_notes')) + '</span>' +
					(bodyStr ? ('<a href="' + escHtml(releaseUrl) + '" target="_blank" rel="noopener noreferrer" style="display:inline-flex;align-items:center;gap:3px;font-size:11px;color:var(--accent);text-decoration:none;">GitHub ' + linkIconSvg + '</a>') : '') +
				'</div>')
				: '';

			bodyHtml =
				notesHeadHtml +
				'<div class="zora-upd-notes' + (isMdNotes ? ' zora-md' : '') + '">' + notesInner + '</div>' +
				(hasUpd ? '<div class="zora-muted-note">' + escHtml(T('update.confirm_hint')) + '</div>' : '');
		}

		var actionsHtml = '<button type="button" class="btn-ghost" id="zora-upd-close-btn"' + (this._updApplying ? ' disabled' : '') + '>' + escHtml(T('common.close')) + '</button>';
		if (!this._updApplying && stState !== 'done') {
			actionsHtml += '<button type="button" class="btn-tactile' + (hasUpd ? '' : ' is-primary') + '" id="zora-upd-recheck-btn"' + (this._updChecking ? ' disabled' : '') + '>' +
				escHtml(this._updChecking ? T('update.checking') : Ltxt('重新检查', 'Check Again')) +
			'</button>';
			if (hasUpd) {
				actionsHtml += '<button type="button" class="btn-tactile is-primary" id="zora-upd-apply-btn">' + escHtml(T('update.now')) + '</button>';
			}
		}

		modal.innerHTML =
			'<div class="sheet-grabber" aria-hidden="true"></div>' +
			'<div class="zora-upd-head">' +
				'<h3 class="zora-upd-title">' + escHtml(T('update.modal_title')) + '</h3>' +
				'<span class="badge-pill ' + (hasUpd ? 'is-ok' : '') + '">' + escHtml(hasUpd ? T('update.available') : T('update.uptodate')) + '</span>' +
			'</div>' +
			'<div class="zora-upd-versions">' +
				'<div class="zora-upd-ver-box">' +
					'<span class="zora-upd-ver-lbl">' + escHtml(T('update.current_ver')) + '</span>' +
					'<span class="zora-upd-ver-val">v' + escHtml(curVer) + '</span>' +
				'</div>' +
				'<div class="zora-upd-ver-box">' +
					'<span class="zora-upd-ver-lbl">' + escHtml(T('update.latest_ver')) + '</span>' +
					'<span class="zora-upd-ver-val" style="' + (hasUpd ? 'color:var(--ok)' : '') + '">v' + escHtml(this._updTargetVer || latestVer) + '</span>' +
				'</div>' +
			'</div>' +
			bodyHtml +
			'<div class="zora-upd-actions">' + actionsHtml + '</div>';

		var closeBtn = modal.querySelector('#zora-upd-close-btn');
		if (closeBtn) closeBtn.addEventListener('click', function() { self.closeOverlays(); });
		var recheckBtn = modal.querySelector('#zora-upd-recheck-btn');
		if (recheckBtn) recheckBtn.addEventListener('click', function() { self._updLastStatus = null; self.refreshUpdateCheck(true); });
		var applyBtn = modal.querySelector('#zora-upd-apply-btn');
		if (applyBtn) applyBtn.addEventListener('click', function() { self.startHotUpdate(info.latest); });
	},

	startHotUpdate: function(targetVer) {
		var self = this;
		var ver = String(targetVer || (this.updateInfo && this.updateInfo.latest) || '').replace(/^[vV]/, '');
		if (!ver) return;

		this.stopUpdatePoll();
		this._updApplying = true;
		this._updTargetVer = ver;
		this._updLastStatus = {
			state: 'starting',
			progress: 5,
			target: ver,
			current: this.zoraVersion || '3.6.0',
			message: Ltxt('正在启动更新...', 'Starting update')
		};
		this.renderUpdateModal();

		callZoraUpdateApply(ver).then(function(res) {
			if (!res || res.success === false) {
				throw new Error((res && res.error) || Ltxt('启动更新失败', 'Failed to start update'));
			}
			var errSince = 0;
			var sawRestarting = false;
			var pollInFlight = false;
			var pollOnce = function() {
				if (pollInFlight || !self._updApplying) return;
				pollInFlight = true;
				callZoraUpdateStatus().then(function(st) {
					pollInFlight = false;
					if (!self._updApplying) return;
					errSince = 0;
					st = st || {};
					if (st.state === 'restarting') sawRestarting = true;
					self._updLastStatus = st;

					var isDone = (st.state === 'done') ||
						(sawRestarting && st.current && st.current === ver) ||
						(st.state === 'idle' && sawRestarting && st.current === ver);
					if (isDone) {
						self.stopUpdatePoll();
						self._updApplying = false;
						self._updLastStatus = {
							state: 'done',
							progress: 100,
							target: ver,
							current: ver,
							message: Ltxt('更新完成，正在刷新...', 'Update complete, reloading...')
						};
						self.renderUpdateModal();
						setTimeout(function() { window.location.reload(); }, 800);
						return;
					}
					if (st.state === 'error') {
						self.stopUpdatePoll();
						self._updApplying = false;
						self.renderUpdateModal();
						return;
					}
					self.renderUpdateModal();
				}).catch(function() {
					pollInFlight = false;
					if (!self._updApplying) return;
					if (!errSince) errSince = Date.now();
					// Tolerate up to 10s of transient rpcd/uhttpd restart errors
					if (Date.now() - errSince >= 10000) {
						self.stopUpdatePoll();
						self._updApplying = false;
						self._updLastStatus = {
							state: 'error',
							progress: (self._updLastStatus && self._updLastStatus.progress) || 90,
							error: Ltxt('等待服务重载超时，请手动刷新页面确认版本', 'Timed out waiting for service reload; refresh to verify')
						};
						self.renderUpdateModal();
					} else if (sawRestarting || ((self._updLastStatus && self._updLastStatus.progress) || 0) >= 80) {
						self._updLastStatus = {
							state: 'restarting',
							progress: 92,
							target: ver,
							current: (self._updLastStatus && self._updLastStatus.current) || self.zoraVersion,
							message: T('update.restarting')
						};
						self.renderUpdateModal();
					}
				});
			};
			self._updPollTimer = setInterval(pollOnce, 1200);
		}).catch(function(err) {
			self.stopUpdatePoll();
			self._updApplying = false;
			self._updLastStatus = {
				state: 'error',
				progress: 0,
				error: (err && err.message) || Ltxt('启动更新失败', 'Failed to start update')
			};
			self.renderUpdateModal();
		});
	},

	buildCommandList: function() {
		var self = this;
		var actGroup = Ltxt('Zora 快捷动作', 'Zora Actions');
		var viewGroup = T('cmd.group_views');
		var items = [
			{
				group: actGroup,
				title: Ltxt('打开系统全部菜单 (状态 / 系统 / 服务 / 网络 / VPN)', 'Open All System Menus'),
				kbd: 'Menu',
				search: 'menu all categories status system services network vpn 全部菜单 分类',
				run: function() { self.openMenuDrawer(); }
			},
			{
				group: actGroup,
				title: Ltxt('切换界面语言 (中文 / English)', 'Switch Language (中文 / English)'),
				kbd: 'Lang',
				search: 'language lang zh en english chinese 语言 切换',
				run: function() {
					self.toggleLanguage();
				}
			},
			{
				group: actGroup,
				title: T('nav.theme_cycle'),
				kbd: 'Theme',
				search: 'theme dark light auto system mode 浅色 深色 自动 跟随系统 切换',
				run: function() {
					var cur = self.getThemePref();
					var next = (cur === 'auto') ? 'light' : (cur === 'light' ? 'dark' : 'auto');
					self.setThemePref(next);
					self.showToast(next === 'light'
						? Ltxt('已切换至浅色模式', 'Switched to Light mode')
						: (next === 'dark' ? Ltxt('已切换至深色模式', 'Switched to Dark mode') : Ltxt('已切换至跟随系统', 'Switched to Auto mode')));
				}
			},
			{
				group: actGroup,
				title: Ltxt('打开 Zora 外观设置与主题回退 (Bootstrap)', 'Open Appearance & Theme Fallback'),
				kbd: 'Theme',
				search: 'studio theme fallback bootstrap 外观 回退 主题',
				run: function() { self.openStudio(); }
			},
			{
				group: actGroup,
				title: T('update.check') + ' (v' + (this.zoraVersion || '3.6.0') + ')',
				kbd: 'Update',
				search: 'update upgrade version hot update check 更新 升级 版本',
				run: function() { self.openUpdateModal(self.updateInfo); }
			}
		];

		getZoraTabs().forEach(function(tab) {
			items.push({
				group: viewGroup,
				title: 'Zora · ' + tab.label,
				kbd: tab.kbd,
				search: tab.search,
				run: function() {
					if (self.isZoraRoute()) self.navigateZoraSubView(tab.id);
					else window.location.href = L.url('admin/zora') + (tab.id === 'dashboard' ? '' : '#' + tab.id);
				}
			});
		});

		this.routes.forEach(function(r) {
			if (r.path === 'admin/zora')
				return;
			items.push({
				group: r.group,
				title: r.title,
				kbd: r.path,
				search: r.search,
				run: function() { window.location.href = r.url; }
			});
		});

		return items;
	},

	openCommandPalette: function() {
		var cmd = document.getElementById('zora-cmd-palette');
		var wasOpen = cmd && cmd.classList.contains('is-open');
		this.closeOverlays();
		if (wasOpen)
			return;

		var scrim = document.getElementById('zora-scrim');
		var inp = document.getElementById('zora-cmd-input');
		if (scrim) {
			scrim.classList.remove('is-instant');
			scrim.classList.add('is-open');
		}
		if (cmd) {
			clearTimeout(this._cmdHideTimer);
			this._cmdHideTimer = 0;
			cmd.hidden = false;
			void cmd.offsetWidth;
			cmd.classList.add('is-open');
		}
		document.body.classList.add('zora-overlay-lock');
		if (inp) {
			inp.value = '';
			this.filterCommands('');
			inp.focus();
		}
	},

	filterCommands: function(query) {
		var q = (query || '').trim().toLowerCase();
		var all = this.buildCommandList();
		if (!q) {
			this.cmdFiltered = all.slice(0, 45);
		} else {
			var tokens = q.split(/\s+/);
			this.cmdFiltered = all.filter(function(item) {
				return tokens.every(function(tok) {
					return item.search.indexOf(tok) !== -1 || item.title.toLowerCase().indexOf(tok) !== -1;
				});
			}).slice(0, 50);
		}
		this.cmdSel = 0;
		this.renderCommandResults();
	},

	renderCommandResults: function() {
		var box = document.getElementById('zora-cmd-results');
		if (!box)
			return;

		var self = this;
		box.innerHTML = '';

		if (!this.cmdFiltered.length) {
			box.appendChild(E('div', { 'class': 'zora-empty' }, T('cmd.empty')));
			return;
		}

		var lastGroup = '';
		this.cmdFiltered.forEach(function(item, idx) {
			if (item.group !== lastGroup) {
				lastGroup = item.group;
				box.appendChild(E('div', { 'class': 'cmd-group-label' }, item.group));
			}
			var btn = E('button', {
				'type': 'button',
				'class': 'cmd-item',
				'aria-selected': idx === self.cmdSel ? 'true' : 'false',
				'click': function() {
					self.closeOverlays();
					item.run();
				}
			}, [
				E('span', {}, item.title),
				E('span', { 'class': 'kbd-chip' }, item.kbd)
			]);
			box.appendChild(btn);
		});
	},


	openConfirm: function(opts) {
		var o = (typeof opts === 'string') ? { message: opts } : (opts || {});
		var isEn = (zi18n && typeof zi18n.isEn === 'function') ? zi18n.isEn() : false;
		var title = o.title || (isEn ? 'Confirm Action' : '确认操作');
		var message = o.message || '';
		var confirmText = o.confirmText || (o.danger ? (isEn ? 'Confirm' : '确认执行') : (isEn ? 'OK' : '确定'));
		var cancelText = o.cancelText || (isEn ? 'Cancel' : '取消');
		var danger = (o.danger !== false);
		var prevFocus = document.activeElement;

		var existing = document.getElementById('zora-confirm-backdrop');
		if (existing && existing._resolve) {
			try { existing._resolve(false); } catch (e) {}
		}

		return new Promise(function(resolve) {
			var settled = false;
			var bd = document.createElement('div');
			bd.id = 'zora-confirm-backdrop';
			bd.className = 'zora-confirm-backdrop';
			bd.setAttribute('role', 'dialog');
			bd.setAttribute('aria-modal', 'true');
			bd.setAttribute('aria-labelledby', 'zora-confirm-title');
			bd.setAttribute('aria-describedby', 'zora-confirm-msg');
			bd.innerHTML =
				'<div class="zora-confirm-dialog glass-overlay-panel">' +
					'<h3 class="zora-confirm-title" id="zora-confirm-title">' + escHtml(title) + '</h3>' +
					'<p class="zora-confirm-msg" id="zora-confirm-msg">' + escHtml(message) + '</p>' +
					'<div class="zora-confirm-acts">' +
						'<button type="button" class="btn-ghost is-sm" data-zconfirm="cancel">' + escHtml(cancelText) + '</button>' +
						'<button type="button" class="btn-tactile is-sm ' + (danger ? 'is-danger' : 'is-primary') + '" data-zconfirm="ok">' + escHtml(confirmText) + '</button>' +
					'</div>' +
				'</div>';

			var hadScrollLock = document.body.classList.contains('zora-overlay-lock');
			document.body.classList.add('zora-overlay-lock');

			function finish(val) {
				if (settled) return;
				settled = true;
				document.removeEventListener('keydown', onKey, true);
				if (!hadScrollLock) document.body.classList.remove('zora-overlay-lock');
				bd.classList.remove('is-open');
				setTimeout(function() {
					if (bd.parentNode) bd.parentNode.removeChild(bd);
					if (prevFocus && typeof prevFocus.focus === 'function') {
						try { prevFocus.focus(); } catch (e) {}
					}
				}, 180);
				resolve(!!val);
			}
			bd._resolve = finish;

			var cBtn = bd.querySelector('[data-zconfirm="cancel"]');
			var oBtn = bd.querySelector('[data-zconfirm="ok"]');

			function onKey(e) {
				if (e.key === 'Escape') {
					e.preventDefault();
					e.stopPropagation();
					finish(false);
				} else if (e.key === 'Tab') {
					var focusables = [cBtn, oBtn].filter(Boolean);
					if (focusables.length >= 2) {
						e.preventDefault();
						var idx = focusables.indexOf(document.activeElement);
						var next = e.shiftKey
							? focusables[(idx <= 0 ? focusables.length - 1 : idx - 1)]
							: focusables[(idx + 1) % focusables.length];
						try { next.focus(); } catch (err) {}
					}
				} else if (e.key === 'Enter') {
					var act = document.activeElement;
					if (act && act.getAttribute && act.getAttribute('data-zconfirm') === 'cancel') return;
					if (danger && act !== oBtn) return;
					e.preventDefault();
					e.stopPropagation();
					finish(true);
				}
			}

			bd.addEventListener('click', function(ev) {
				if (ev.target === bd) finish(false);
			});
			if (cBtn) cBtn.addEventListener('click', function() { finish(false); });
			if (oBtn) oBtn.addEventListener('click', function() { finish(true); });
			document.addEventListener('keydown', onKey, true);
			document.body.appendChild(bd);
			requestAnimationFrame(function() {
				bd.classList.add('is-open');
				var initFocus = danger ? (cBtn || oBtn) : (oBtn || cBtn);
				if (initFocus) {
					try { initFocus.focus(); } catch (e) {}
				}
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
				var en = (zi18n && typeof zi18n.isEn === 'function') ? zi18n.isEn() : false;
				var done = function() { self.showToast((en ? 'Copied ' : '已复制 ') + txt, 'ok'); };
				if (navigator.clipboard && navigator.clipboard.writeText) {
					navigator.clipboard.writeText(txt).then(done).catch(function() {});
				} else {
					try {
						var ta = document.createElement('textarea');
						ta.value = txt; ta.style.position = 'fixed'; ta.style.opacity = '0';
						document.body.appendChild(ta); ta.select(); document.execCommand('copy');
						document.body.removeChild(ta); done();
					} catch (err) {}
				}
			});
		}
		document.addEventListener('keydown', function(e) {
			if (document.getElementById('zora-confirm-backdrop')) return;
			if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
				e.preventDefault();
				self.openCommandPalette();
				return;
			}
			if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey) {
				var tag = (e.target && e.target.tagName || '').toLowerCase();
				if (tag !== 'input' && tag !== 'textarea' && tag !== 'select' && !(e.target && e.target.isContentEditable)) {
					var sBtn = document.getElementById('zora-cl-search-btn');
					var sInp = document.getElementById('zora-cl-search');
					if (sInp && sInp.offsetParent !== null) {
						e.preventDefault();
						sInp.focus();
						return;
					} else if (sBtn) {
						e.preventDefault();
						sBtn.click();
						return;
					}
				}
			}
			if (e.key === 'Escape') {
				var clInp = document.getElementById('zora-cl-search');
				if (clInp && document.activeElement === clInp) {
					var clBtn = document.getElementById('zora-cl-search-btn');
					if (clBtn) clBtn.click();
					return;
				}
				self.closeOverlays();
				return;
			}
			var cmd = document.getElementById('zora-cmd-palette');
			if (cmd && !cmd.hidden && cmd.classList.contains('is-open')) {
				if (e.key === 'ArrowDown') {
					e.preventDefault();
					self.cmdSel = (self.cmdSel + 1) % Math.max(1, self.cmdFiltered.length);
					self.renderCommandResults();
					var selDown = cmd.querySelector('[aria-selected="true"]');
					if (selDown && selDown.scrollIntoView) selDown.scrollIntoView({ block: 'nearest' });
				} else if (e.key === 'ArrowUp') {
					e.preventDefault();
					self.cmdSel = (self.cmdSel - 1 + Math.max(1, self.cmdFiltered.length)) % Math.max(1, self.cmdFiltered.length);
					self.renderCommandResults();
					var selUp = cmd.querySelector('[aria-selected="true"]');
					if (selUp && selUp.scrollIntoView) selUp.scrollIntoView({ block: 'nearest' });
				} else if (e.key === 'Enter' && self.cmdFiltered[self.cmdSel]) {
					e.preventDefault();
					var item = self.cmdFiltered[self.cmdSel];
					self.closeOverlays();
					item.run();
				}
			}
		});
	},

	showToast: function(msg, tone) {
		var stack = document.getElementById('zora-toast-stack');
		if (!stack)
			return;
		var leaveDelay = prefersReducedMotion() ? 0 : 170;
		var dismissDelay = prefersReducedMotion() ? 0 : 220;
		var activeToasts = [];
		for (var i = 0; i < stack.children.length; i++) {
			var child = stack.children[i];
			if (!child.classList.contains('is-leaving')) activeToasts.push(child);
		}
		var evictIdx = 0;
		while (activeToasts.length - evictIdx >= 4) {
			var old = activeToasts[evictIdx++];
			if (old._zoraDismissTimer) {
				clearTimeout(old._zoraDismissTimer);
				old._zoraDismissTimer = 0;
			}
			old.classList.remove('is-shown');
			old.classList.add('is-leaving');
			if (leaveDelay === 0) {
				if (old.parentNode) old.parentNode.removeChild(old);
			} else {
				(function(node) {
					setTimeout(function() {
						if (node.parentNode) node.parentNode.removeChild(node);
					}, leaveDelay);
				})(old);
			}
		}
		var color = tone === 'ok' ? 'var(--ok)' : tone === 'warn' ? 'var(--warn)' : tone === 'danger' ? 'var(--danger)' : 'var(--accent)';
		var el = E('div', { 'class': 'zora-toast' }, [
			E('span', { 'style': 'width:7px;height:7px;border-radius:50%;background:' + color + ';flex-shrink:0;' }),
			E('span', {}, String(msg || ''))
		]);
		stack.appendChild(el);
		void el.offsetWidth;
		el.classList.add('is-shown');
		el._zoraDismissTimer = setTimeout(function() {
			el._zoraDismissTimer = 0;
			if (el.classList.contains('is-leaving')) return;
			el.classList.remove('is-shown');
			el.classList.add('is-leaving');
			if (dismissDelay === 0) {
				if (el.parentNode) el.parentNode.removeChild(el);
			} else {
				setTimeout(function() {
					if (el.parentNode) el.parentNode.removeChild(el);
				}, dismissDelay);
			}
		}, 2800);
	}
});
