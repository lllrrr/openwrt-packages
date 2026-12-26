'use strict';
'require baseclass';
'require zora.dom as dom';
'require zora.rpc as zrpc';
'require zora.i18n as zi18n';
'require zora.icons as zicons';

var esc = zrpc.esc, safeCall = zrpc.safeCall, fmtBytes = zrpc.fmtBytes, fmtUptime = zrpc.fmtUptime, fmtTime = zrpc.fmtTime, stripEmoji = zrpc.stripEmoji, toast = zrpc.toast;

// 8 client-side connectivity targets (fast zero-redirect CDN/204 endpoints; warm HTTP RTT after 1st TLS handshake)
var WP_SITES = [
	{ id: 'taobao',     group: 'cn',   icon: 'taobao',     zh: '淘宝',     en: 'Taobao',     url: 'https://g.alicdn.com/favicon.ico' },
	{ id: 'wechat',     group: 'cn',   icon: 'wechat',     zh: '微信',     en: 'WeChat',     url: 'https://res.wx.qq.com/a/wx_fed/assets/res/NTI4MWU5.ico' },
	{ id: 'bytedance',  group: 'cn',   icon: 'bytedance',  zh: '字节',     en: 'ByteDance',  url: 'https://lf3-cdn-tos.bytescm.com/obj/static/xitu_juejin_web/static/favicons/favicon-32x32.png' },
	{ id: 'bilibili',   group: 'cn',   icon: 'bilibili',   zh: '哔哩哔哩', en: 'Bilibili',   url: 'https://i0.hdslb.com/bfs/static/jinkela/long/images/favicon.ico' },
	{ id: 'github',     group: 'intl', icon: 'github',     zh: 'GitHub',   en: 'GitHub',     url: 'https://github.githubassets.com/favicons/favicon.svg' },
	{ id: 'cloudflare', group: 'intl', icon: 'cloudflare', zh: 'Cloudflare', en: 'Cloudflare', url: 'https://cp.cloudflare.com/generate_204' },
	{ id: 'google',     group: 'intl', icon: 'google',     zh: 'Google',   en: 'Google',     url: 'https://www.google.com/generate_204' },
	{ id: 'youtube',    group: 'intl', icon: 'youtube',    zh: 'YouTube',  en: 'YouTube',    url: 'https://www.youtube.com/generate_204' }
];
var WP_SITE_MAP = {};
WP_SITES.forEach(function(s) { WP_SITE_MAP[s.id] = s; });
var WP_PROBE_TIMEOUT_MS = 4500;
var WP_WARM_WINDOW_MS = 30000;

function wpCopy(text, label) {
	var v = String(text || '').trim(); if (!v) return;
	var en = zi18n.isEn();
	dom.copyText(v, function() { toast(en ? ('Copied ' + (label || v)) : ('已复制 ' + (label || v)), 'ok'); }, function() { toast(en ? 'Copy failed' : '复制失败', 'warn'); });
}

function wpSiteStateCls(site, st) {
	if (!st || st.state === 'idle' || st.state === 'probing') return 'is-probing';
	if (st.state !== 'ok' || st.ms == null) return 'is-danger';
	var ms = Number(st.ms);
	if (site && site.group === 'cn') return ms < 150 ? 'is-ok' : (ms < 400 ? 'is-warn' : 'is-danger');
	return ms < 300 ? 'is-ok' : (ms < 800 ? 'is-warn' : 'is-danger');
}

function wpFetchTimeout(url, opts, timeoutMs) {
	var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
	var timer = ctrl ? setTimeout(function() { try { ctrl.abort(); } catch (e) {} }, timeoutMs || WP_PROBE_TIMEOUT_MS) : null;
	var o = Object.assign({ cache: 'no-store', credentials: 'omit' }, opts || {});
	if (ctrl) o.signal = ctrl.signal;
	return fetch(url, o).finally(function() { if (timer) clearTimeout(timer); });
}

function parseCfTrace(txt) {
	var out = {};
	String(txt || '').split(/\r?\n/).forEach(function(line) {
		var i = line.indexOf('=');
		if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
	});
	return out;
}

function L(zh, en) { return zi18n.isEn() ? en : zh; }
function pad2(x) { return (x < 10 ? '0' : '') + x; }
function filterSchedTemplates(rules) { return Array.isArray(rules) ? rules.filter(function(r) { return r && (r.is_template || !r.mac); }) : []; }

function formatSchedDays(days, en) {
	var list = Array.isArray(days) ? days.map(Number).filter(function(n) { return isFinite(n) && n >= 0 && n <= 6; }) : [];
	if (!list.length) return '';
	var uniq = {}; list.forEach(function(d) { uniq[d] = true; });
	var keys = Object.keys(uniq).map(Number);
	if (keys.length === 7) return en ? 'Daily' : '每天';
	if (keys.length === 5 && uniq[1] && uniq[2] && uniq[3] && uniq[4] && uniq[5]) return en ? 'Weekdays' : '工作日';
	if (keys.length === 2 && uniq[0] && uniq[6]) return en ? 'Weekends' : '周末';
	var dayZh = ['日', '一', '二', '三', '四', '五', '六'], dayEn = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
	return [1, 2, 3, 4, 5, 6, 0].filter(function(d) { return !!uniq[d]; }).map(function(d) { return en ? dayEn[d] : ('周' + dayZh[d]); }).join(' ');
}

function mkSvg(sz, attrs, body) { return '<svg width="' + sz + '" height="' + sz + '" viewBox="0 0 24 24" ' + attrs + ' aria-hidden="true">' + body + '</svg>'; }
var S_STROKE = 'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';
var SVG_ARROW_RIGHT = mkSvg(11, S_STROKE, '<line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/>');
var SVG_GEAR = mkSvg(13, S_STROKE, '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l-.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.78 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>');
var SVG_PAUSE = mkSvg(10, 'fill="currentColor"', '<rect x="5" y="4" width="5" height="16" rx="1.2"/><rect x="14" y="4" width="5" height="16" rx="1.2"/>');
var SVG_PLAY = mkSvg(10, 'fill="currentColor"', '<polygon points="6 4 20 12 6 20 6 4"/>');
var SVG_PROBE = mkSvg(13, S_STROKE, '<path d="M9 3h6"/><path d="M10 3v6.5L4.5 18.6A2 2 0 0 0 6.2 21h11.6a2 2 0 0 0 1.7-2.4L14 9.5V3"/><path d="M7.5 15h9"/>');
var SVG_SPINNER = mkSvg(13, 'fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"', '<path d="M21 12a9 9 0 1 1-6.219-8.56"/>');
var SVG_INACTIVE = mkSvg(26, 'fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"', '<circle cx="12" cy="12" r="9"/><line x1="8.5" y1="8.5" x2="15.5" y2="15.5"/>');
var SVG_PLUS = mkSvg(12, 'fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"', '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>');
var SVG_SEARCH = mkSvg(13, 'fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"', '<circle cx="11" cy="11" r="7"/><line x1="20" y1="20" x2="16.65" y2="16.65"/>');
var SVG_CLEAR = mkSvg(11, 'fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"', '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>');

function fmtClockShort(ts) {
	var n = Number(ts) || 0; if (!n) return '--:--';
	var d = new Date(n * 1000); return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}
function fmtMsNum(v) { var n = Number(v); return isFinite(n) ? (Math.round(n * 10) / 10).toFixed(1).replace(/\.0$/, '') : '--'; }

function computeSeriesStats(arr) {
	if (!arr || !arr.length) return null;
	var sorted = arr.slice().sort(function(a, b) { return a - b; }), sum = 0;
	for (var i = 0; i < sorted.length; i++) sum += sorted[i];
	return { min: sorted[0], avg: sum / sorted.length, p95: sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * 0.95) - 1))], max: sorted[sorted.length - 1], count: sorted.length };
}

function isIpOrCidr(s) {
	var v = String(s || '').trim();
	if (!/^\d{1,3}(\.\d{1,3}){3}(\/\d{1,2})?$/.test(v)) return false;
	var parts = v.split('/'), octets = parts[0].split('.');
	for (var i = 0; i < 4; i++) { var n = Number(octets[i]); if (isNaN(n) || n < 0 || n > 255) return false; }
	if (parts.length === 2) { var p = Number(parts[1]); if (isNaN(p) || p < 1 || p > 32) return false; }
	return true;
}

function safeHtmlPatch(box, sigKey, nextSig, htmlBuilder, scrollSelectors) {
	if (!box || (box[sigKey] === nextSig && box.childNodes.length > 0)) return false;
	var savedTop = box.scrollTop || 0, savedNested = [];
	if (Array.isArray(scrollSelectors)) {
		for (var i = 0; i < scrollSelectors.length; i++) {
			var el = box.querySelector(scrollSelectors[i]);
			if (el) savedNested.push([scrollSelectors[i], el.scrollTop || 0, el.scrollLeft || 0]);
		}
	}
	box.innerHTML = typeof htmlBuilder === 'function' ? htmlBuilder() : String(htmlBuilder || '');
	box[sigKey] = nextSig;
	if (savedTop > 0) box.scrollTop = savedTop;
	for (var j = 0; j < savedNested.length; j++) {
		var target = box.querySelector(savedNested[j][0]);
		if (target) { if (savedNested[j][1] > 0) target.scrollTop = savedNested[j][1]; if (savedNested[j][2] > 0) target.scrollLeft = savedNested[j][2]; }
	}
	return true;
}

/* Compact HTML / DOM factories */
function emptyBox(txt, style) { return '<div class="clients-empty"' + (style ? ' style="' + style + '"' : '') + '>' + txt + '</div>'; }
function pill(cls, txt, extra) { return '<span class="badge-pill' + (cls ? ' ' + cls : '') + '"' + (extra || '') + '>' + txt + '</span>'; }
function kv(cls, lbl, valHtml, subHtml, titleAttr) {
	return '<div class="' + cls + '"' + (titleAttr ? ' title="' + esc(titleAttr) + '"' : '') + '><span class="zora-kpi-lbl">' + lbl + '</span>' + valHtml + (subHtml || '') + '</div>';
}
function switchSec(titleHtml, bodyHtml, gap) {
	return '<div class="switch-row" style="flex-direction:column;align-items:stretch;gap:' + (gap || 8) + 'px;"><span class="switch-title">' + titleHtml + '</span>' + bodyHtml + '</div>';
}
function finishSpin(btn, startTs) {
	if (!btn) return;
	var reduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
	var wait = reduced ? 0 : Math.max(0, 350 - (Date.now() - startTs));
	var done = function() { btn.classList.remove('is-spinning'); btn.disabled = false; };
	if (wait > 0) setTimeout(done, wait); else done();
}
function syncFreezeBtn(btn, frozen, sigProp) {
	if (!btn) return;
	var tip = frozen ? L('已暂停 · 点击恢复', 'Paused · Click to resume') : L('实时刷新中 · 点击暂停', 'Live · Click to pause');
	btn.classList.add('zora-icon-pill');
	btn.classList.toggle('is-live', !frozen); btn.classList.toggle('is-paused', !!frozen); btn.classList.remove('is-active');
	if (btn.title !== tip) btn.title = tip;
	if (btn.getAttribute('aria-label') !== tip) btn.setAttribute('aria-label', tip);
	btn.setAttribute('aria-pressed', frozen ? 'true' : 'false');
	var sig = (frozen ? '1' : '0') + '|' + zi18n.getLang();
	if (btn[sigProp] !== sig || !btn.childNodes.length) { btn[sigProp] = sig; btn.innerHTML = frozen ? SVG_PLAY : SVG_PAUSE; }
}
function openOverlayPanel(el) {
	var scrim = document.getElementById('zora-scrim');
	if (scrim) scrim.classList.add('is-open');
	document.body.classList.add('zora-overlay-lock');
	el.classList.add('is-open');
}

return baseclass.extend({
	create: function(ov) {
		var inst = Object.create(this);
		Object.assign(inst, {
			ov: ov, data: {}, flowsMode: 'all', flowsFrozen: false, dnsTab: 'samples', dnsRange: '24h', dnsHitsView: 'top', dnsFrozen: false,
			_dnsLiveTimer: null, _dnsLiveIntervalMs: 0, _dnsInFlight: false, editingGroupId: null, _flowsSeq: 0, _classifyTarget: null,
			_adDryOpen: false, _adDryPending: false, _adDryDismissed: false, _adDryTimers: [],
			groupDrawerEl: null, classifyModalEl: null, splitDrawerEl: null, _classifyKeepInspector: false,
			_wpSites: {}, _wpProbeInFlight: false, _wpProbeAutoDone: false, _wpSplitState: null, _wpSplitSeq: 0, _wpAsnCache: {},
			_schedProfiles: null, _schedFetching: false, _schedMenuEl: null, _schedMenuGid: null, _schedMenuCleanup: null
		});
		return inst;
	},

	mountOverlays: function() { this.mountGroupDrawer(); this.mountClassifyModal(); this.mountSplitDrawer(); },

	closeClassifyModal: function() {
		var keep = !!this._classifyKeepInspector;
		this._classifyKeepInspector = false;
		if (keep) { if (this.classifyModalEl) this.classifyModalEl.classList.remove('is-open'); return; }
		this.closeAllOverlays(true);
	},

	closeAllOverlays: function(alsoScrim) {
		this._classifyKeepInspector = false;
		this.closeGroupSchedMenu();
		if (this.groupDrawerEl) this.groupDrawerEl.classList.remove('is-open');
		if (this.classifyModalEl) this.classifyModalEl.classList.remove('is-open');
		if (this.splitDrawerEl) this.splitDrawerEl.classList.remove('is-open');
		if (alsoScrim) {
			var scrim = document.getElementById('zora-scrim');
			if (scrim) scrim.classList.remove('is-open');
			document.body.classList.remove('zora-overlay-lock');
		}
	},

	ingestSnapshot: function(snap) {
		if (!snap || typeof snap !== 'object') return;
		var mods = snap.modules || {}, self = this;
		Object.keys(mods).forEach(function(k) {
			if (k === 'live_flows' && (self.flowsFrozen || self.flowsMode !== 'all')) return;
			if (k === 'dns_radar' && (self.dnsFrozen || (self.dnsRange && self.dnsRange !== '24h'))) return;
			self.data[k] = mods[k];
		});
		if (mods.live_flows && this.flowsMode !== 'all' && !this.flowsFrozen && this.ov.isWidgetVisible('live_flows')) this.refreshLiveFlows(true, false);
		if (mods.dns_radar && this.dnsRange && this.dnsRange !== '24h' && !this.dnsFrozen && this.ov.isWidgetVisible('dns_radar')) this.refreshDnsRadar(true);
	},

	buildShell: function(cfg, meta) {
		var self = this, id = cfg.id, en = zi18n.isEn(); meta = meta || {};
		var shell = function(title, leftExtra, rightEls, bodyId) {
			return E('div', { 'class': 'bento-inner' }, [
				E('div', { 'class': 'card-head' }, [
					E('div', { 'class': 'card-head-left' }, [E('h2', { 'class': 'card-title' }, title)].concat(leftExtra || [])),
					E('div', { 'class': 'card-head-right' }, rightEls)
				]),
				E('div', { 'class': 'bento-body', id: bodyId })
			]);
		};
		var mkFreeze = function(btnId, frozen, sigProp, onClick) {
			var b = E('button', { type: 'button', 'class': 'micro-pill zora-icon-pill', id: btnId, click: onClick });
			syncFreezeBtn(b, frozen, sigProp); return b;
		};

		if (id === 'wan_pulse') {
			var wpSplitBtn = E('button', { type: 'button', 'class': 'micro-pill', id: 'zora-wp-split-btn', title: en ? 'Check domestic vs proxy exit IPs (on-demand)' : '手动检测国内直连与海外代理出口 IP', click: function() { self.openSplitDrawer(); } }, en ? 'Split IP' : '分流');
			var wpProbeBtn = E('button', { type: 'button', 'class': 'micro-pill', id: 'zora-wp-probe-btn', title: en ? 'Re-probe all 8 sites from this browser' : '从浏览器重新测速全部 8 个站点', click: function(ev) { self.probeAllSites(true, ev.currentTarget); } }, en ? 'Probe' : '测速');
			var wpShell = shell(meta.title || zi18n.t('card.wan_pulse.title'), [E('span', { 'class': 'zora-wp-grade is-ok', id: 'zora-wp-grade', hidden: 'hidden' }, '')], [
				E('span', { 'class': 'zora-card-status tabular', id: 'zora-wp-status' }, zi18n.t('common.probing')),
				wpSplitBtn, wpProbeBtn
			], 'zora-wp-body');
			var wpBody = wpShell.querySelector('#zora-wp-body');
			if (wpBody) wpBody.addEventListener('click', function(ev) {
				var siteBtn = ev.target && ev.target.closest ? ev.target.closest('[data-wp-site]') : null;
				if (siteBtn) { self.probeSingleSite(siteBtn.getAttribute('data-wp-site')); return; }
				var copyEl = ev.target && ev.target.closest ? ev.target.closest('[data-copy-ip]') : null;
				if (copyEl) wpCopy(copyEl.getAttribute('data-copy-ip'), copyEl.getAttribute('data-copy-lbl') || 'WAN IP');
			});
			return wpShell;
		}
		if (id === 'autodirect') {
			var adSetLbl = en ? 'Auto-Direct Settings' : '自动巡检设置', adDryLbl = L('试跑直连探测 (Dry Run)', 'Dry-run direct probe');
			var adSetBtn = E('button', { type: 'button', 'class': 'micro-pill zora-icon-pill', id: 'zora-ad-settings', title: adSetLbl, 'aria-label': adSetLbl, click: function() { self.ov.switchSurface('settings', false, 'notify'); } });
			adSetBtn.innerHTML = SVG_GEAR; adSetBtn._adLang = zi18n.getLang();
			var adDryBtn = E('button', { type: 'button', 'class': 'micro-pill zora-icon-pill', id: 'zora-ad-dryrun', 'data-ad-dry': '1', title: adDryLbl, 'aria-label': adDryLbl, click: function(ev) { self.handleAutoDirectDryRun(ev.currentTarget); } });
			adDryBtn.innerHTML = SVG_PROBE; adDryBtn._adDrySig = '0|' + zi18n.getLang();
			return shell(meta.title || zi18n.t('card.autodirect.title'), [E('span', { 'class': 'badge-pill', id: 'zora-ad-mode' }, zi18n.t('common.probing'))], [
				E('button', { type: 'button', 'class': 'micro-pill', id: 'zora-ad-toggle', 'data-ad-toggle': '1', 'aria-pressed': 'false', click: function(ev) { self.handleAutoDirectToggle(ev.currentTarget); } }, [E('span', { 'class': 'pill-mini-dot', 'aria-hidden': 'true' }), E('span', { id: 'zora-ad-toggle-lbl' }, en ? 'Auto: Off' : '自动巡检: 关')]),
				adDryBtn, adSetBtn
			], 'zora-ad-body');
		}
		if (id === 'live_flows') {
			var freezeBtn = mkFreeze('zora-lf-freeze', self.flowsFrozen, '_lfFreezeSig', function() {
				var isEn = zi18n.isEn(); self.flowsFrozen = !self.flowsFrozen; self.updateLiveFlowsHeader();
				if (!self.flowsFrozen) self.refreshLiveFlows(false, true);
				toast(self.flowsFrozen ? (isEn ? 'Live flows paused' : '实时流已暂停') : (isEn ? 'Live flows resumed' : '实时流已恢复'));
			});
			return shell(meta.title || zi18n.t('card.live_flows.title'), [E('span', { 'class': 'badge-pill is-accent', id: 'zora-lf-mode' }, '4-Way')], [
				E('div', { 'class': 'seg-control zora-mini-seg', id: 'zora-lf-filters' }, [
					{ k: 'all', l: en ? 'All' : '全部' }, { k: 'proxy', l: en ? 'Proxy' : '代理' }, { k: 'direct', l: en ? 'Direct' : '直连' }, { k: 'final', l: 'Final' }
				].map(function(o) {
					return E('button', { type: 'button', 'class': 'seg-btn' + (self.flowsMode === o.k ? ' is-active' : ''), 'data-lf-filter': o.k, click: function() { self.flowsMode = o.k; self.updateLiveFlowsHeader(); self.refreshLiveFlows(false, true); } }, o.l);
				})), freezeBtn
			], 'zora-lf-body');
		}
		if (id === 'dns_radar') {
			var drFreezeBtn = mkFreeze('zora-dr-freeze', self.dnsFrozen, '_drFreezeSig', function() {
				var isEn = zi18n.isEn(); self.dnsFrozen = !self.dnsFrozen; self.updateDnsRadarHeader(); self.syncDnsLiveTimer();
				if (!self.dnsFrozen) self.refreshDnsRadar(false);
				toast(self.dnsFrozen ? (isEn ? 'Domains live updates paused' : '域名实时刷新已暂停') : (isEn ? 'Domains live updates resumed' : '域名实时刷新已恢复'));
			});
			return shell(meta.title || zi18n.t('card.dns_radar.title'), [], [
				E('div', { 'class': 'seg-control zora-mini-seg', id: 'zora-dr-tabs' }, [
					{ k: 'samples', l: en ? 'DNS Samples' : '学习样本' }, { k: 'hits', l: en ? 'Blocked Hits' : '拦截排行' }
				].map(function(o) {
					return E('button', { type: 'button', 'class': 'seg-btn' + (self.dnsTab === o.k ? ' is-active' : ''), 'data-dr-tab': o.k, click: function() { self.dnsTab = o.k; self.updateDnsRadarHeader(); self.updateDnsRadar(); self.syncDnsLiveTimer(); if (!self.dnsFrozen) self.refreshDnsRadar(true); } }, o.l);
				})), drFreezeBtn
			], 'zora-dr-body');
		}
		if (id === 'groups_curfew') {
			var addLbl = en ? 'New Group' : '新建分组';
			var addBtn = E('button', { type: 'button', 'class': 'micro-pill zora-icon-pill', id: 'zora-gc-add-btn', title: addLbl, 'aria-label': addLbl, click: function() { self.openGroupDrawer(null); } });
			addBtn.innerHTML = SVG_PLUS; addBtn._gcLang = zi18n.getLang();
			return shell(meta.title || zi18n.t('card.groups_curfew.title'), [], [addBtn], 'zora-gc-body');
		}
		return null;
	},

	updateAll: function() {
		var ov = this.ov;
		['wan_pulse', 'autodirect', 'live_flows', 'dns_radar', 'groups_curfew'].forEach(function(id) { if (ov.isWidgetVisible(id)) this.updateWidget(id); }, this);
	},

	updateWidget: function(id) {
		var map = { wan_pulse: 'updateWanPulse', autodirect: 'updateAutoDirect', live_flows: 'updateLiveFlows', dns_radar: 'updateDnsRadar', groups_curfew: 'updateGroupsCurfew' };
		if (map[id]) this[map[id]]();
	},

	renderInactiveCard: function(widgetId, title, reason) {
		var en = zi18n.isEn();
		return '<div class="zora-inactive-card"><div class="zora-inactive-icon">' + SVG_INACTIVE + '</div><div class="zora-inactive-title">' + esc(title || (en ? 'Module Inactive' : '模块未激活')) + '</div><div class="zora-inactive-reason">' + esc(reason || (en ? 'Dependent service not running' : '依赖服务未运行')) + '</div><button type="button" class="btn-ghost" data-hide-widget="' + esc(widgetId) + '">' + (en ? 'Hide Card' : '隐藏此卡片') + '</button></div>';
	},

	bindHideButtons: function(box) {
		var self = this; if (!box) return;
		box.querySelectorAll('[data-hide-widget]').forEach(function(btn) {
			btn.addEventListener('click', function() { self.ov.toggleWidgetVisibility(btn.getAttribute('data-hide-widget'), false); });
		});
	},

	/* ======================================================================
	   1. WAN LATENCY
	   ====================================================================== */
	refreshWanPulse: function(btn) {
		var self = this, startTs = Date.now();
		if (btn) { btn.disabled = true; btn.classList.add('is-spinning'); }
		safeCall(zrpc.callWanPulse()).then(function(res) {
			if (res && res.success !== false) { self.data.wan_pulse = res; self.updateWanPulse(); toast(zi18n.isEn() ? 'WAN latency refreshed' : 'WAN 延迟已刷新', 'ok'); }
		}).finally(function() { finishSpin(btn, startTs); });
	},

	buildSiteTileInner: function(site, en) {
		var st = (this._wpSites && this._wpSites[site.id]) || { state: 'idle' };
		var cls = wpSiteStateCls(site, st);
		var name = en ? site.en : site.zh;
		var valTxt = st.state === 'ok' ? (Math.round(st.ms) + 'ms') : (st.state === 'err' ? (en ? 'Fail' : '超时') : '···');
		return '<span class="zora-wp-site-left">' + zicons.appBadgeHTML(site.icon, '', 16, 'zora-wp-site-ico') +
			'<span class="zora-wp-site-name">' + esc(name) + '</span></span>' +
			'<span class="zora-wp-site-ms mono tabular ' + cls + '"><span class="zora-wp-site-dot" aria-hidden="true"></span><span>' + esc(valTxt) + '</span></span>';
	},

	siteTileTitle: function(site, en) {
		var st = (this._wpSites && this._wpSites[site.id]) || { state: 'idle' };
		var grp = site.group === 'cn' ? (en ? 'Domestic Direct' : '国内直连') : (en ? 'Global / Proxy' : '海外节点');
		var val = st.state === 'ok'
			? ((en ? 'Warm RTT ' : '热连接 RTT ') + Math.round(st.ms) + ' ms' + (st.coldMs ? (en ? (' (Cold ' + Math.round(st.coldMs) + ' ms)') : ('（首次建连 ' + Math.round(st.coldMs) + ' ms）')) : ''))
			: (st.state === 'err' ? (en ? 'Timeout / Unreachable' : '超时或不可达') : (en ? 'Probing...' : '探测中...'));
		var at = st.at ? (' · ' + fmtClockShort(Math.floor(st.at / 1000))) : '';
		return (en ? site.en : site.zh) + ' (' + grp + ') · ' + val + at + '\n' + site.url + '\n' + (en ? 'Click to re-probe' : '点击单独重测');
	},

	buildSitesGridHtml: function(en) {
		var self = this;
		return '<div class="zora-wp-sites" id="zora-wp-sites">' + WP_SITES.map(function(s) {
			return '<button type="button" class="zora-wp-site" id="zora-wp-site-' + s.id + '" data-wp-site="' + s.id + '" title="' + esc(self.siteTileTitle(s, en)) + '">' + self.buildSiteTileInner(s, en) + '</button>';
		}).join('') + '</div>';
	},

	patchSiteTileDom: function(siteId) {
		var s = WP_SITE_MAP[siteId]; if (!s) return;
		var en = zi18n.isEn();
		var el = document.getElementById('zora-wp-site-' + siteId);
		if (el) { el.innerHTML = this.buildSiteTileInner(s, en); el.title = this.siteTileTitle(s, en); }
		var drawerEl = document.getElementById('zora-sp-site-' + siteId);
		if (drawerEl) { drawerEl.innerHTML = this.buildSiteTileInner(s, en); drawerEl.title = this.siteTileTitle(s, en); }
	},

	probeSingleSite: function(siteId) {
		var s = WP_SITE_MAP[siteId]; if (!s) return Promise.resolve();
		var self = this, prev = this._wpSites[siteId];
		var isWarm = !!(prev && prev.state === 'ok' && prev.at && (Date.now() - prev.at) < WP_WARM_WINDOW_MS);
		this._wpSites[siteId] = { state: 'probing', ms: null, coldMs: null, at: 0 };
		this.patchSiteTileDom(siteId);
		var nowMs = function() { return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now(); };
		var mkUrl = function() {
			var sep = s.url.indexOf('?') >= 0 ? '&' : '?';
			return s.url + sep + '_=' + Date.now() + Math.random().toString(36).slice(2, 6);
		};
		var measureOnce = function() {
			var t0 = nowMs();
			return wpFetchTimeout(mkUrl(), { mode: 'no-cors' }, WP_PROBE_TIMEOUT_MS).then(function() {
				return Math.max(1, Math.round(nowMs() - t0));
			});
		};
		// When socket is cold, 1st request warms DNS+TCP+TLS and 2nd measures true HTTP/2 RTT (matching ip.skk.moe)
		var p = isWarm
			? measureOnce().then(function(ms) { return { ms: ms, coldMs: prev && prev.coldMs || null }; })
			: measureOnce().then(function(coldMs) {
				return measureOnce().then(function(warmMs) { return { ms: warmMs, coldMs: coldMs }; }, function() { return { ms: coldMs, coldMs: coldMs }; });
			});
		return p.then(function(res) {
			self._wpSites[siteId] = { state: 'ok', ms: res.ms, coldMs: res.coldMs, at: Date.now() };
		}, function() {
			self._wpSites[siteId] = { state: 'err', ms: null, coldMs: null, at: Date.now() };
		}).then(function() { self.patchSiteTileDom(siteId); });
	},

	probeAllSites: function(force, btn) {
		if (this._wpProbeInFlight && !force) return Promise.resolve();
		var self = this, en = zi18n.isEn();
		this._wpProbeInFlight = true; this._wpProbeAutoDone = true;
		var pBtn = btn || document.getElementById('zora-wp-probe-btn');
		if (pBtn) { pBtn.disabled = true; pBtn.textContent = en ? 'Probing...' : '测速中'; }
		return Promise.all(WP_SITES.map(function(s) { return self.probeSingleSite(s.id); })).finally(function() {
			self._wpProbeInFlight = false;
			if (pBtn) { pBtn.disabled = false; pBtn.textContent = zi18n.isEn() ? 'Probe' : '测速'; }
		});
	},

	updateWanPulse: function() {
		var ov = this.ov, box = ov.byId('zora-wp-body'); if (!box) return;
		var lang = zi18n.getLang(), en = (lang === 'en'), d = this.data.wan_pulse;
		var splitBtn = ov.byId('zora-wp-split-btn'), probeBtn = ov.byId('zora-wp-probe-btn');
		if (splitBtn && splitBtn._wpLang !== lang) { splitBtn._wpLang = lang; splitBtn.textContent = en ? 'Split IP' : '分流'; splitBtn.title = en ? 'Check domestic vs proxy exit IPs (on-demand)' : '手动检测国内直连与海外代理出口 IP'; }
		if (probeBtn && !this._wpProbeInFlight && probeBtn._wpLang !== lang) { probeBtn._wpLang = lang; probeBtn.textContent = en ? 'Probe' : '测速'; probeBtn.title = en ? 'Re-probe all 8 sites from this browser' : '从浏览器重新测速全部 8 个站点'; }
		if (!d) { safeHtmlPatch(box, '_wpSig', 'loading:' + lang, function() { return emptyBox(esc(zi18n.t('common.loading'))); }); return; }

		var statusEl = ov.byId('zora-wp-status'), gradeEl = ov.byId('zora-wp-grade'), latest = d.latest || {}, samples = Array.isArray(d.samples) ? d.samples : [];
		if (!latest.ts && samples.length) latest = samples[samples.length - 1] || {};
		var ipChanges = Array.isArray(d.ip_changes) ? d.ip_changes : [], uptimeDisp = fmtUptime(d.wan_uptime || 0);

		if (statusEl) {
			var statusSig = (d.wan_up ? '1' : '0') + '|' + uptimeDisp + '|' + lang;
			if (statusEl._wpStatusSig !== statusSig || !statusEl.childNodes.length) {
				statusEl.className = 'zora-card-status tabular'; statusEl.style.color = d.wan_up ? 'var(--ok)' : 'var(--danger)';
				statusEl.innerHTML = '<span class="zora-status-dot"></span><span>' + esc(d.wan_up ? ((en ? 'Up ' : '在线 ') + uptimeDisp) : zi18n.t('common.offline')) + '</span>';
				statusEl._wpStatusSig = statusSig;
			}
		}

		var wanSig = [
			lang, d.wan_up ? 1 : 0, uptimeDisp, latest.ts || 0, latest.cn_ms != null ? latest.cn_ms : '', latest.cn_loss || 0,
			latest.dns_ms != null ? latest.dns_ms : '', latest.proxy_ms != null ? latest.proxy_ms : '', latest.q11_drops || 0,
			d.loss_pct != null ? d.loss_pct : '', d.jitter_ms != null ? d.jitter_ms : '', d.proxy_active ? 1 : 0, d.proxy_label || '', d.qosmate ? 1 : 0,
			d.wan_dev || '', d.wan_ip || '', d.wan_ip6 || '', d.wan_target || '', d.wan_target_label || '', d.dns_target || '', d.proxy_target || '',
			samples.length, samples.length ? (samples[0].ts || 0) : 0, samples.length ? (samples[samples.length - 1].ts || 0) : 0,
			ipChanges.length, ipChanges.length ? (ipChanges[ipChanges.length - 1].ts || 0) : 0
		].join('|');

		var self = this;
		safeHtmlPatch(box, '_wpSig', wanSig, function() {
			var wanTarget = String(d.wan_target || '').trim() || '223.5.5.5', wanTargetLabel = String(d.wan_target_label || '').trim() || wanTarget;
			var wanTargetFull = (wanTargetLabel !== wanTarget) ? (wanTargetLabel + ' (' + wanTarget + ')') : wanTarget;
			var dnsTarget = String(d.dns_target || '').trim() || '127.0.0.1:53', proxyTarget = String(d.proxy_target || '').trim();
			var cnVal = (latest.cn_ms != null) ? (fmtMsNum(latest.cn_ms) + ' ms') : (latest.cn_loss === 1 ? (en ? 'Timeout' : '超时') : '--');
			var dnsVal = (latest.dns_ms != null) ? (fmtMsNum(latest.dns_ms) + ' ms') : '--';
			var prxVal = d.proxy_active ? ((latest.proxy_ms != null) ? (fmtMsNum(latest.proxy_ms) + ' ms') : (en ? 'Pending' : '待采样')) : (en ? 'Disabled' : '未启用');
			var lossNum = (d.loss_pct != null && isFinite(Number(d.loss_pct))) ? Number(d.loss_pct) : 0;

			var cnVals = [], dnsVals = [], proxyVals = [], peakJitter = null, prevCn = null, firstQ11 = null, lastQ11 = null;
			samples.forEach(function(s) {
				if (s.cn_loss !== 1 && s.cn_ms != null) {
					var cur = Number(s.cn_ms);
					if (isFinite(cur)) { cnVals.push(cur); if (prevCn != null) { var diff = Math.abs(cur - prevCn); if (peakJitter == null || diff > peakJitter) peakJitter = diff; } prevCn = cur; }
				} else prevCn = null;
				if (s.dns_ms != null && isFinite(Number(s.dns_ms))) dnsVals.push(Number(s.dns_ms));
				if (d.proxy_active && s.proxy_ms != null && isFinite(Number(s.proxy_ms))) proxyVals.push(Number(s.proxy_ms));
				if (s.q11_drops != null && isFinite(Number(s.q11_drops))) { if (firstQ11 == null) firstQ11 = Number(s.q11_drops); lastQ11 = Number(s.q11_drops); }
			});

			var cnStats = computeSeriesStats(cnVals), dnsStats = computeSeriesStats(dnsVals), proxyStats = d.proxy_active ? computeSeriesStats(proxyVals) : null;
			var deltaDrops = (firstQ11 != null && lastQ11 != null) ? Math.max(0, lastQ11 - firstQ11) : 0;
			var peakJitterStr = peakJitter != null ? (fmtMsNum(peakJitter) + 'ms') : '--';
			var lossSub = d.qosmate ? (en ? (Number(latest.q11_drops || 0) + ' drops · Peak ' + peakJitterStr) : (Number(latest.q11_drops || 0) + ' 丢包 · 峰 ' + peakJitterStr)) : (en ? ('Peak ' + peakJitterStr) : ('峰抖 ' + peakJitterStr));
			var jitterNum = (d.jitter_ms != null && isFinite(Number(d.jitter_ms))) ? Number(d.jitter_ms) : null;
			var jitterSub = cnStats ? ((en ? 'Jit ' : '抖动 ') + (jitterNum != null ? (fmtMsNum(jitterNum) + 'ms') : '--') + ' · P95 ' + fmtMsNum(cnStats.p95)) : ((en ? 'Jitter ' : '抖动 ') + (jitterNum != null ? (fmtMsNum(jitterNum) + 'ms') : '--'));
			var cnTitle = wanTargetFull + (cnStats ? (' · ' + zi18n.t('wp.dist_cn_stat') + ': ' + fmtMsNum(cnStats.min) + ' / ' + fmtMsNum(cnStats.avg) + ' / ' + fmtMsNum(cnStats.p95) + ' ms') : '');
			var dnsSub = dnsStats ? ((en ? 'Avg ' : '均 ') + fmtMsNum(dnsStats.avg) + ' / ' + fmtMsNum(dnsStats.max) + 'ms') : dnsTarget;
			var dnsTitle = dnsTarget + (dnsStats ? (' · ' + zi18n.t('wp.dist_dns') + ': ' + fmtMsNum(dnsStats.avg) + ' / ' + fmtMsNum(dnsStats.max) + ' ms') : '');
			var prxSub = d.proxy_active ? (proxyStats ? ((en ? 'Avg ' : '均 ') + fmtMsNum(proxyStats.avg) + ' / ' + fmtMsNum(proxyStats.max) + 'ms') : (proxyTarget || d.proxy_label || (en ? 'Proxy Engine' : '代理引擎'))) : (en ? 'No proxy engine' : '未检测到代理');
			var prxTitle = (proxyTarget || d.proxy_label || zi18n.t('wp.leg_proxy')) + (proxyStats ? (' · ' + fmtMsNum(proxyStats.avg) + ' / ' + fmtMsNum(proxyStats.max) + ' ms') : '');

			var gradeKey = 'wp.grade_stable', gradeCls = 'is-ok';
			if (!d.wan_up || lossNum >= 5 || (cnStats && cnStats.p95 >= 180) || (jitterNum != null && jitterNum >= 25)) { gradeKey = 'wp.grade_degraded'; gradeCls = 'is-danger'; }
			else if (lossNum > 0 || (jitterNum != null && jitterNum >= 8) || (peakJitter != null && peakJitter >= 20) || deltaDrops > 0) { gradeKey = 'wp.grade_jitter'; gradeCls = 'is-warn'; }
			if (gradeEl) { gradeEl.hidden = false; gradeEl.className = 'zora-wp-grade ' + gradeCls; gradeEl.textContent = zi18n.t(gradeKey); }

			var wanDev = String(d.wan_dev || '').trim() || 'wan', wanIp = String(d.wan_ip || '').trim(), wanIp6 = String(d.wan_ip6 || '').trim(), chgHtml;
			if (ipChanges.length > 0) {
				var lc = ipChanges[ipChanges.length - 1] || {}, chgKind = String(lc.kind || 'ipv4').toLowerCase() === 'ipv6' ? 'IPv6' : 'IPv4';
				var chgOld = String(lc.old_ip || '').trim(), chgNew = String(lc.new_ip || '').trim();
				var chgTitle = chgKind + ' ' + (chgOld ? (chgOld + ' -> ' + chgNew) : ('(init) -> ' + chgNew)) + (lc.ts ? (' · ' + fmtTime(lc.ts)) : '');
				chgHtml = '<span class="zora-wp-chg" title="' + esc(chgTitle) + '"><span class="zora-wp-chg-dot" aria-hidden="true"></span><span class="tabular">' + esc(zi18n.t('wp.ip_rotated', { kind: chgKind, time: fmtClockShort(lc.ts) })) + '</span><span class="zora-wp-chg-cnt tabular">×' + esc(String(ipChanges.length)) + '</span></span>';
			} else {
				chgHtml = '<span class="zora-wp-nochg"><span class="zora-wp-ok-dot" aria-hidden="true"></span><span>' + esc(zi18n.t('wp.no_ip_changes')) + '</span></span>';
			}
			var ipHtml = wanIp
				? '<button type="button" class="zora-wp-ip-btn mono tabular" data-copy-ip="' + esc(wanIp) + '" data-copy-lbl="WAN IPv4" title="' + esc((en ? 'Click to copy WAN IPv4: ' : '点击复制 WAN IPv4: ') + wanIp) + '">' + esc(wanIp) + '</button>'
				: '<span class="zora-wp-ip mono tabular">--</span>';
			var v6Html = wanIp6
				? '<button type="button" class="zora-wp-v6-pill" data-copy-ip="' + esc(wanIp6) + '" data-copy-lbl="WAN IPv6" title="' + esc((en ? 'Dual-stack IPv6 (click to copy): ' : '双栈 IPv6（点击复制）: ') + wanIp6) + '">' + (en ? 'Dual IPv6' : '双栈 IPv6') + '</button>'
				: '';
			var wanBarHtml = '<div class="zora-wp-wanbar"><div class="zora-wp-wanbar-left"><span class="zora-wp-dev-pill mono">' + esc(wanDev) + '</span>' + ipHtml + v6Html + '</div><div class="zora-wp-wanbar-right">' + chgHtml + '</div></div>';

			var wpKpi = function(lbl, val, vCls, sub, sCls, sTitle, boxTitle) {
				return kv('zora-wp-kpi', lbl, '<span class="zora-kpi-val' + (vCls || '') + '">' + esc(val) + '</span>', '<span class="zora-kpi-sub' + (sCls || '') + '" title="' + esc(sTitle || sub) + '">' + esc(sub) + '</span>', boxTitle);
			};
			return '<div class="zora-wp-kpis tabular">' +
				wpKpi(en ? 'WAN Ping' : '宽带延迟', cnVal, '', jitterSub, '', cnTitle, cnTitle) +
				wpKpi(en ? 'DNS Latency' : 'DNS 耗时', dnsVal, '', dnsSub, '', dnsTitle, dnsTitle) +
				wpKpi(en ? 'Proxy Resolve' : '代理解析', prxVal, d.proxy_active ? '' : ' is-muted', prxSub, '', prxTitle, prxTitle) +
				wpKpi(d.qosmate ? (en ? 'Loss & QoS 1:11' : '丢包与 QoS') : (en ? 'Loss & Jitter' : '丢包与峰抖'), fmtMsNum(lossNum) + '%', '', lossSub, '', lossSub) +
			'</div>' + self.buildWanSparklineHtml(samples, { proxyActive: !!d.proxy_active, cnAvg: cnStats ? cnStats.avg : null }) + self.buildSitesGridHtml(en) + wanBarHtml;
		});
		if (!this._wpProbeAutoDone && !this._wpProbeInFlight) this.probeAllSites(false);
	},

	buildWanSparklineHtml: function(samples, opts) {
		var en = zi18n.isEn(); opts = opts || {};
		var proxyActive = !!opts.proxyActive, cnAvg = (opts.cnAvg != null && isFinite(Number(opts.cnAvg))) ? Number(opts.cnAvg) : null;
		if (!samples.length) return emptyBox(en ? 'No latency samples' : '暂无延迟采样', 'margin-top:8px;');

		var validCn = [], maxAll = 20;
		samples.forEach(function(s) {
			if (s.cn_loss !== 1 && s.cn_ms != null && isFinite(Number(s.cn_ms))) { var cv = Number(s.cn_ms); validCn.push(cv); if (cv > maxAll) maxAll = cv; }
			if (s.dns_ms != null && isFinite(Number(s.dns_ms)) && Number(s.dns_ms) > maxAll) maxAll = Number(s.dns_ms);
			if (proxyActive && s.proxy_ms != null && isFinite(Number(s.proxy_ms)) && Number(s.proxy_ms) > maxAll) maxAll = Number(s.proxy_ms);
		});
		var yMin = 0, yMax = Math.ceil(maxAll * 1.15);
		if (validCn.length >= 2) {
			var minVal = Math.min.apply(null, validCn), maxVal = Math.max.apply(null, validCn);
			if (minVal > 15 && (maxVal - minVal) < maxVal * 0.4 && maxAll <= maxVal * 1.1) { yMin = Math.max(0, Math.floor(minVal * 0.72)); yMax = Math.ceil(maxVal * 1.18); }
		}
		if (yMax <= yMin) yMax = yMin + 10;
		var yMid = Math.round((yMin + yMax) / 2), W = 320, H = 90, n = samples.length;
		var xOf = function(i) { return n <= 1 ? W / 2 : (i / (n - 1)) * W; };
		var yOf = function(ms) { return H - 4 - Math.max(0, Math.min(1, (Number(ms) - yMin) / (yMax - yMin))) * (H - 10); };

		var cnPts = [], dnsPts = [], proxyPts = [], lossLines = [], cnAreaPath = '', cnAreaStartX = null, cnAreaLastX = null, lastCnX = null, lastCnY = null;
		samples.forEach(function(s, i) {
			var x = xOf(i);
			if (s.cn_loss === 1 || s.cn_ms == null) {
				lossLines.push('<line x1="' + x.toFixed(1) + '" y1="4" x2="' + x.toFixed(1) + '" y2="' + (H - 2) + '" stroke="var(--danger)" stroke-width="1.8" vector-effect="non-scaling-stroke" opacity="0.78"/>');
			} else {
				var y = yOf(s.cn_ms); cnPts.push(x.toFixed(1) + ',' + y.toFixed(1)); lastCnX = x; lastCnY = y;
				if (cnAreaStartX === null) { cnAreaStartX = x; cnAreaPath = 'M' + x.toFixed(1) + ',' + (H - 2) + ' L' + x.toFixed(1) + ',' + y.toFixed(1); }
				else cnAreaPath += ' L' + x.toFixed(1) + ',' + y.toFixed(1);
				cnAreaLastX = x;
			}
			if (s.dns_ms != null && isFinite(Number(s.dns_ms))) dnsPts.push(x.toFixed(1) + ',' + yOf(s.dns_ms).toFixed(1));
			if (proxyActive && s.proxy_ms != null && isFinite(Number(s.proxy_ms))) proxyPts.push(x.toFixed(1) + ',' + yOf(s.proxy_ms).toFixed(1));
		});
		if (cnAreaPath && cnAreaLastX !== null && cnAreaStartX !== null) cnAreaPath += ' L' + cnAreaLastX.toFixed(1) + ',' + (H - 2) + ' Z';

		var avgGuideHtml = (cnAvg != null && validCn.length >= 2)
			? '<line x1="0" y1="' + yOf(cnAvg).toFixed(1) + '" x2="' + W + '" y2="' + yOf(cnAvg).toFixed(1) + '" stroke="rgba(var(--accent-rgb), 0.25)" stroke-width="1.1" stroke-dasharray="4 3" vector-effect="non-scaling-stroke"><title>' + esc(zi18n.t('wp.avg_guide', { val: fmtMsNum(cnAvg) })) + '</title></line>' : '';
		var liveDotHtml = (lastCnX !== null && lastCnY !== null)
			? '<span class="zora-wan-live-dot' + ((samples[n - 1] && (samples[n - 1].cn_loss === 1 || samples[n - 1].cn_ms == null)) ? ' is-loss' : '') + '" style="left:' + Math.max(1.5, Math.min(100, (lastCnX / W) * 100)).toFixed(2) + '%;top:' + Math.max(4, Math.min(96, (lastCnY / H) * 100)).toFixed(2) + '%;" aria-hidden="true"></span>' : '';
		var leg = function(col, key) { return '<span class="zora-wp-leg-item"><span class="cbd-dot" style="background:' + col + '"></span>' + esc(zi18n.t(key)) + '</span>'; };

		return '<div class="zora-wp-chart-wrap zora-wan-chart-box"><div class="zora-wp-chart-head"><div class="zora-wp-legend">' +
			leg('var(--accent)', 'wp.leg_cn') + leg('var(--ok)', 'wp.leg_dns') +
			(proxyActive && proxyPts.length > 0 ? '<span class="zora-wp-leg-item"><span class="zora-wp-leg-dash" aria-hidden="true"></span>' + esc(zi18n.t('wp.leg_proxy')) + '</span>' : '') +
			leg('var(--danger)', 'wp.leg_loss') + '</div><span class="mono zora-muted-note tabular">' + (en ? ('Last ' + n + ' samples') : ('近 ' + n + ' 次采样')) + '</span></div>' +
			'<div class="zora-wp-plot"><div class="zora-wp-yaxis mono tabular"><span>' + yMax + 'ms</span><span>' + yMid + 'ms</span><span>' + yMin + 'ms</span></div>' +
			'<div class="zora-wp-svg-box"><div class="zora-wp-svg-stage"><svg class="zora-wp-svg" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" aria-hidden="true">' +
				'<defs><linearGradient id="zoraWanRttGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="var(--accent)" stop-opacity="0.26"/><stop offset="100%" stop-color="var(--accent)" stop-opacity="0"/></linearGradient></defs>' +
				'<line x1="0" y1="' + (H * 0.33).toFixed(1) + '" x2="' + W + '" y2="' + (H * 0.33).toFixed(1) + '" stroke="var(--hairline)" stroke-width="1" vector-effect="non-scaling-stroke"/>' +
				'<line x1="0" y1="' + (H * 0.67).toFixed(1) + '" x2="' + W + '" y2="' + (H * 0.67).toFixed(1) + '" stroke="var(--hairline)" stroke-width="1" vector-effect="non-scaling-stroke"/>' +
				avgGuideHtml + (cnAreaPath ? '<path d="' + cnAreaPath + '" fill="url(#zoraWanRttGrad)"/>' : '') + lossLines.join('') +
				(dnsPts.length > 1 ? '<polyline fill="none" stroke="var(--ok)" stroke-width="1.6" vector-effect="non-scaling-stroke" points="' + dnsPts.join(' ') + '"/>' : '') +
				(proxyActive && proxyPts.length > 1 ? '<polyline fill="none" stroke="var(--proxy-down)" stroke-width="1.4" stroke-dasharray="3 2.5" opacity="0.88" vector-effect="non-scaling-stroke" points="' + proxyPts.join(' ') + '"/>' : '') +
				(cnPts.length > 1 ? '<polyline fill="none" stroke="var(--accent)" stroke-width="2" vector-effect="non-scaling-stroke" points="' + cnPts.join(' ') + '"/>' : '') +
			'</svg>' + liveDotHtml + '</div><div class="zora-wp-xaxis mono tabular">' +
				'<span>' + esc(fmtClockShort(samples[0] && samples[0].ts)) + '</span><span>' + esc(fmtClockShort(samples[Math.floor((n - 1) / 2)] && samples[Math.floor((n - 1) / 2)].ts)) + '</span><span>' + esc(fmtClockShort(samples[n - 1] && samples[n - 1].ts)) + '</span>' +
			'</div></div></div></div>';
	},

	/* ======================================================================
	   2. AUTODIRECT & FINAL FALLBACK CONSOLE
	   ====================================================================== */
	handleAutoDirectToggle: function(btn) {
		var self = this, en = zi18n.isEn(), next = !(this.data.autodirect && this.data.autodirect.enabled);
		if (btn) btn.disabled = true;
		zrpc.callAutoDirectAct('set_enabled', next ? '1' : '0').then(function() {
			toast(next ? (en ? 'AutoDirect daily patrol enabled' : '已开启每日自动巡检') : (en ? 'AutoDirect daily patrol disabled' : '已关闭每日自动巡检'), 'ok');
			return safeCall(zrpc.callAutoDirectView());
		}).then(function(res) {
			if (res && res.success !== false) { self.data.autodirect = res; self.updateAutoDirect(); }
		}).catch(function(err) { toast((en ? 'Toggle failed: ' : '切换失败: ') + (err.message || ''), 'danger'); })
		.finally(function() { if (btn) btn.disabled = false; });
	},

	handleAutoDirectDryRun: function(btn) {
		var self = this, en = zi18n.isEn();
		if (Array.isArray(this._adDryTimers)) this._adDryTimers.forEach(clearTimeout);
		this._adDryTimers = []; this._adDryOpen = true; this._adDryPending = true; this._adDryDismissed = false;
		this.updateAutoDirect();
		if (btn) { btn.disabled = true; btn.classList.add('is-spinning'); btn.innerHTML = SVG_SPINNER; btn._adDrySig = '1|' + zi18n.getLang(); }
		zrpc.callAutoDirectAct('dry_run', '').then(function() {
			toast(en ? 'AutoDirect dry run triggered' : '已触发 AutoDirect 试运行', 'ok');
			var pollDry = function(isFinal) {
				safeCall(zrpc.callAutoDirectView()).then(function(res) {
					if (res && res.success !== false) {
						self.data.autodirect = res;
						var dr = res.dry_run || {};
						if (isFinal || (!dr.running && Array.isArray(dr.log) && dr.log.length > 0)) self._adDryPending = false;
						self.updateAutoDirect();
					} else if (isFinal) { self._adDryPending = false; self.updateAutoDirect(); }
				});
			};
			self._adDryTimers.push(setTimeout(function() { pollDry(false); }, 3000), setTimeout(function() { pollDry(true); }, 8000));
		}).catch(function(err) {
			self._adDryPending = false; self.updateAutoDirect();
			toast((en ? 'Dry run failed: ' : '试运行失败: ') + (err.message || ''), 'danger');
		}).finally(function() {
			if (btn && !self._adDryPending) { btn.classList.remove('is-spinning'); btn.disabled = false; btn.innerHTML = SVG_PROBE; btn._adDrySig = '0|' + zi18n.getLang(); }
			self.updateAutoDirect();
		});
	},

	updateAutoDirect: function() {
		var ov = this.ov, box = ov.byId('zora-ad-body'); if (!box) return;
		var lang = zi18n.getLang(), en = (lang === 'en'), d = this.data.autodirect, self = this;
		var modeEl = ov.byId('zora-ad-mode'), toggleBtn = ov.byId('zora-ad-toggle'), dryBtn = ov.byId('zora-ad-dryrun'), adSetBtn = ov.byId('zora-ad-settings');
		if (adSetBtn && adSetBtn._adLang !== lang) {
			var adSetLbl = en ? 'Auto-Direct Settings' : '自动巡检设置';
			adSetBtn.title = adSetLbl; adSetBtn.setAttribute('aria-label', adSetLbl); adSetBtn._adLang = lang;
		}
		if (!d) { safeHtmlPatch(box, '_adSig', 'loading:' + lang, function() { return emptyBox(esc(zi18n.t('common.loading'))); }); return; }

		if (modeEl) {
			var nextCls = (d.available && d.writable) ? 'badge-pill is-ok' : 'badge-pill is-warn';
			var nextTxt = !d.available ? (en ? 'Disabled' : '未启用') : (d.writable ? (en ? 'Honk · Writable' : 'Honk · 可写') : (en ? 'Read-only · OpenClash/sing-box' : '只读 · OpenClash/sing-box'));
			if (modeEl.className !== nextCls) modeEl.className = nextCls;
			if (modeEl.textContent !== nextTxt) modeEl.textContent = nextTxt;
		}
		var roTitle = en ? 'Current engine only supports observing fallback domains; writing direct rules requires Honk' : '当前内核仅支持观测兜底域名；自动写入直连规则需 Honk';
		if (toggleBtn) {
			var adOn = !!d.enabled, runHr = (typeof d.run_hour === 'number' && !isNaN(d.run_hour)) ? d.run_hour : 2, hrStr = pad2(runHr) + ':00';
			toggleBtn.hidden = !d.available; toggleBtn.disabled = !(d.available && d.writable);
			toggleBtn.classList.toggle('is-on', adOn); toggleBtn.setAttribute('aria-pressed', adOn ? 'true' : 'false');
			var nextTogTxt = adOn ? (en ? 'Auto: On' : '自动巡检: 开') : (en ? 'Auto: Off' : '自动巡检: 关');
			var adTogLbl = toggleBtn.querySelector('#zora-ad-toggle-lbl');
			if (adTogLbl && adTogLbl.textContent !== nextTogTxt) adTogLbl.textContent = nextTogTxt;
			toggleBtn.title = d.writable ? (en ? ('Daily AutoDirect patrol at ' + hrStr + ' (' + (adOn ? 'Enabled' : 'Disabled') + ')') : ('每日 ' + hrStr + ' 自动巡检 (' + (adOn ? '已开启' : '已关闭') + ')')) : roTitle;
		}
		var dryRun = d.dry_run || {}, dryBusy = !!dryRun.running || !!this._adDryPending;
		if (dryBtn) {
			dryBtn.hidden = !d.available; dryBtn.classList.add('zora-icon-pill'); dryBtn.classList.toggle('is-spinning', dryBusy);
			dryBtn.disabled = !(d.available && d.writable) || dryBusy; dryBtn.setAttribute('aria-busy', dryBusy ? 'true' : 'false');
			var dryTip = !d.writable ? roTitle : (dryBusy ? L('试跑直连探测进行中…', 'Dry-run direct probe running…') : L('试跑直连探测 (Dry Run)', 'Dry-run direct probe'));
			if (dryBtn.title !== dryTip) dryBtn.title = dryTip;
			if (dryBtn.getAttribute('aria-label') !== dryTip) dryBtn.setAttribute('aria-label', dryTip);
			var drySig = (dryBusy ? '1' : '0') + '|' + lang;
			if (dryBtn._adDrySig !== drySig || !dryBtn.childNodes.length) { dryBtn.innerHTML = dryBusy ? SVG_SPINNER : SVG_PROBE; dryBtn._adDrySig = drySig; }
		}
		if (!d.available) {
			if (safeHtmlPatch(box, '_adSig', 'inactive:' + lang + ':' + (d.reason || ''), function() {
				return self.renderInactiveCard('autodirect', en ? 'AutoDirect Inactive' : 'AutoDirect 未激活', d.reason || (en ? 'No proxy engine detected' : '未检测到代理内核'));
			})) this.bindHideButtons(box);
			return;
		}

		var candidates = Array.isArray(d.candidates) ? d.candidates : [], priorities = Array.isArray(d.priorities) ? d.priorities : [];
		var lastRun = d.last_run || {}, dryLog = Array.isArray(dryRun.log) ? dryRun.log : [], dryTs = Number(dryRun.ts || 0), writable = !!d.writable;
		if (!dryBusy) this._adDryDismissed = false;

		var adSig = [
			lang, d.enabled ? 1 : 0, d.run_hour != null ? d.run_hour : '', writable ? 1 : 0, lastRun.updated || 0, Number(lastRun.members_count || 0),
			dryRun.running ? 1 : 0, dryTs, dryLog.length, dryLog.length ? dryLog[dryLog.length - 1] : '',
			this._adDryOpen ? 1 : 0, this._adDryPending ? 1 : 0, this._adDryDismissed ? 1 : 0,
			candidates.length + ':' + candidates.slice(0, 30).map(function(c) { return (c.domain || '') + '~' + (c.bytes || 0) + '~' + (c.hits || 1) + '~' + (c.in_priority ? 1 : 0); }).join(','),
			priorities.length + ':' + priorities.slice(0, 70).join(',')
		].join('|');

		var patched = safeHtmlPatch(box, '_adSig', adSig, function() {
			var lastRunStr = lastRun.updated ? fmtTime(lastRun.updated) : (en ? 'Never' : '未运行');
			var summaryHtml = '<div class="zora-ad-summary tabular">' +
				kv('zora-ad-stat', en ? 'Pending' : '待审兜底', '<strong style="white-space:nowrap;">' + candidates.length + '</strong>') +
				kv('zora-ad-stat', en ? 'Priority' : '优先队列', '<strong style="white-space:nowrap;">' + priorities.length + '</strong>') +
				kv('zora-ad-stat', en ? 'Promoted' : '已晋升直连', '<strong style="white-space:nowrap;">' + Number(lastRun.members_count || 0) + '</strong>') +
				kv('zora-ad-stat', en ? 'Last Run' : '上次运行', '<strong style="white-space:nowrap;font-size:12px;overflow:hidden;text-overflow:ellipsis;" title="' + esc(lastRunStr) + '">' + esc(lastRunStr) + '</strong>') + '</div>';

			var dryHtml = '';
			if (self._adDryOpen || (dryBusy && !self._adDryDismissed)) {
				var dryTitle = dryBusy ? (en ? 'Dry Run Output · Running…' : '试运行输出 · 试运行中…') : ((en ? 'Dry Run Output' : '试运行输出') + (dryTs ? (' · ' + fmtTime(dryTs)) : ''));
				dryHtml = '<div class="zora-ad-dry-box"><div class="zora-ad-dry-head"><span class="tabular">' + esc(dryTitle) + '</span><span class="zora-ad-dry-acts">' +
					'<button type="button" class="btn-ghost is-xs" data-ad-dry-refresh="1">' + (en ? 'Refresh' : '刷新') + '</button>' +
					'<button type="button" class="btn-ghost is-xs" data-ad-dry-close="1">' + (en ? 'Hide' : '收起') + '</button></span></div>' +
					'<pre class="zora-ad-dry-pre mono">' + esc(dryLog.length ? dryLog.join('\n') : (dryBusy ? (en ? 'Running dry-run probe…' : '试运行中…') : (en ? 'No dry-run output yet' : '暂无试运行输出'))) + '</pre></div>';
			} else if (dryLog.length > 0 || dryBusy) {
				var dryCol = dryBusy ? (en ? 'Dry Run Output · Running…' : '试运行输出 · 试运行中…') : ((en ? 'Dry Run Output' : '上次试运行输出') + (dryTs ? (' · ' + fmtTime(dryTs)) : ''));
				dryHtml = '<div class="zora-ad-dry-box is-collapsed"><div class="zora-ad-dry-head"><span class="tabular">' + esc(dryCol) + '</span><span class="zora-ad-dry-acts"><button type="button" class="btn-ghost is-xs" data-ad-dry-open="1">' + (en ? 'Show' : '展开') + '</button></span></div></div>';
			}

			var candHtml = candidates.length
				? '<div class="zora-ad-list">' + candidates.slice(0, 30).map(function(c) {
					var pri = !!c.in_priority;
					return '<div class="zora-ad-row"><div class="zora-ad-main"><span class="mono zora-ad-dom" title="' + esc(c.domain) + '">' + esc(c.domain) + '</span>' +
						'<span class="zora-muted-note tabular">' + fmtBytes(c.bytes || 0) + ' · ' + Number(c.hits || 1) + (en ? ' hits' : ' 次') + (pri ? (en ? ' · Priority' : ' · 已在优先队列') : '') + '</span></div>' +
						'<div class="zora-ad-actions"><button type="button" class="micro-pill is-xs' + (pri ? ' is-active' : '') + '" data-ad-act="' + (pri ? 'unprioritize' : 'prioritize') + '" data-ad-target="' + esc(c.domain) + '"' + (!writable ? (' disabled title="' + esc(roTitle) + '"') : '') + '>' + (pri ? (en ? 'Unprioritize' : '取消优先') : (en ? 'Prioritize' : '优先直连')) + '</button>' +
						'<button type="button" class="btn-ghost is-xs" data-ad-act="ignore" data-ad-target="' + esc(c.domain) + '" title="' + (en ? 'Confirm domain should stay proxied and remove from candidates' : '确认该域名应当走代理，移出候选列表') + '">' + (en ? 'Ignore' : '忽略') + '</button></div></div>';
				}).join('') + '</div>'
				: emptyBox(en ? 'No suspected direct domains hitting Final fallback' : '当前暂无落入 Final 兜底组的疑似直连域名');

			var priHtml = priorities.length
				? '<div class="zora-ad-pri-box zora-ad-pri-wrap"><div class="zora-field-label" style="margin-bottom:4px;">' + (en ? ('Priority Whitelist (' + priorities.length + ')') : ('优先探测白名单 (' + priorities.length + ')')) + '</div><div class="zora-chip-list">' +
					priorities.slice(0, 70).map(function(p) {
						var rmLbl = en ? 'Remove from priority queue' : '移出优先队列';
						return '<span class="zora-chip zora-ad-chip mono">' + esc(p) + (writable ? '<button type="button" class="zora-chip-x" data-ad-act="unprioritize" data-ad-target="' + esc(p) + '" title="' + rmLbl + '" aria-label="' + rmLbl + '">' + SVG_CLEAR + '</button>' : '') + '</span>';
					}).join('') + '</div></div>' : '';

			return (!writable ? '<div class="zora-ad-readonly-note">' + esc(roTitle) + '</div>' : '') + summaryHtml + dryHtml + candHtml + priHtml;
		}, ['.zora-ad-dry-pre', '.zora-ad-pri-wrap']);
		if (!patched) return;

		var bOpen = box.querySelector('[data-ad-dry-open]'), bClose = box.querySelector('[data-ad-dry-close]'), bRef = box.querySelector('[data-ad-dry-refresh]');
		if (bOpen) bOpen.addEventListener('click', function() { self._adDryOpen = true; self._adDryDismissed = false; self.updateAutoDirect(); });
		if (bClose) bClose.addEventListener('click', function() { self._adDryOpen = false; self._adDryPending = false; self._adDryDismissed = true; self.updateAutoDirect(); });
		if (bRef) bRef.addEventListener('click', function() {
			bRef.disabled = true;
			safeCall(zrpc.callAutoDirectView()).then(function(res) {
				if (res && res.success !== false) { self.data.autodirect = res; if (!(res.dry_run && res.dry_run.running)) self._adDryPending = false; self.updateAutoDirect(); }
			}).finally(function() { bRef.disabled = false; });
		});
		box.querySelectorAll('[data-ad-act]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var act = btn.getAttribute('data-ad-act'), tgt = btn.getAttribute('data-ad-target');
				if (!act || !tgt) return;
				btn.disabled = true;
				zrpc.callAutoDirectAct(act, tgt).then(function() {
					toast(act === 'ignore' ? (en ? ('Ignored ' + tgt) : ('已忽略 ' + tgt)) : (act === 'prioritize' ? (en ? ('Prioritized ' + tgt) : ('已加入优先探测: ' + tgt)) : (en ? ('Removed from priority: ' + tgt) : ('已移出优先队列: ' + tgt))), 'ok');
					return safeCall(zrpc.callAutoDirectView());
				}).then(function(res) {
					if (res && res.success !== false) { self.data.autodirect = res; self.updateAutoDirect(); }
				}).catch(function(err) { btn.disabled = false; toast((en ? 'Action failed: ' : '操作失败: ') + (err.message || ''), 'danger'); });
			});
		});
	},

	/* ======================================================================
	   4. LIVE FLOWS
	   ====================================================================== */
	refreshLiveFlows: function(silent, force, btn) {
		var self = this, seq = ++this._flowsSeq, startTs = Date.now();
		if (btn) { btn.disabled = true; btn.classList.add('is-spinning'); }
		return safeCall(zrpc.callLiveFlows('30', this.flowsMode || 'all', '')).then(function(res) {
			if (seq !== self._flowsSeq) return;
			if (res && res.success !== false) { self.data.live_flows = res; self.updateLiveFlows(!!force); if (!silent) toast(zi18n.isEn() ? 'Flows refreshed' : '连接已刷新', 'ok'); }
		}).finally(function() { finishSpin(btn, startTs); });
	},

	updateLiveFlowsHeader: function() {
		var ov = this.ov, en = zi18n.isEn(), d = this.data.live_flows || {}, caps = ov.capabilities || {};
		var isDirectOnly = (d.mode === 'direct_only') || (caps.proxy_active === false);
		var modeEl = ov.byId('zora-lf-mode');
		if (modeEl) {
			var nextCls = isDirectOnly ? 'badge-pill' : 'badge-pill is-accent';
			var nextTxt = isDirectOnly ? (en ? 'Direct Only · Conntrack' : '纯直连 · Conntrack') : ('4-Way · ' + (d.engine_label || caps.proxy_label || 'Honk'));
			if (modeEl.className !== nextCls) modeEl.className = nextCls;
			if (modeEl.textContent !== nextTxt) modeEl.textContent = nextTxt;
		}
		if (isDirectOnly && (this.flowsMode === 'proxy' || this.flowsMode === 'final')) this.flowsMode = 'all';
		var fltEl = ov.byId('zora-lf-filters');
		if (fltEl) {
			var self = this, fltLabels = { all: en ? 'All' : '全部', proxy: en ? 'Proxy' : '代理', direct: en ? 'Direct' : '直连', final: 'Final' };
			fltEl.querySelectorAll('[data-lf-filter]').forEach(function(b) {
				var k = b.getAttribute('data-lf-filter'), dis = isDirectOnly && (k === 'proxy' || k === 'final');
				if (fltLabels[k] && b.textContent !== fltLabels[k]) b.textContent = fltLabels[k];
				b.disabled = dis; b.title = dis ? (en ? 'No proxy engine detected' : '未检测到代理内核') : '';
				b.classList.toggle('is-active', self.flowsMode === k);
			});
		}
		syncFreezeBtn(ov.byId('zora-lf-freeze'), this.flowsFrozen, '_lfFreezeSig');
	},

	updateLiveFlows: function(force) {
		var ov = this.ov, box = ov.byId('zora-lf-body'); if (!box) return;
		var lang = zi18n.getLang(), en = (lang === 'en');
		this.updateLiveFlowsHeader();
		var d = this.data.live_flows;
		if (!d) { safeHtmlPatch(box, '_lfSig', 'loading:' + lang, function() { return emptyBox(esc(zi18n.t('common.loading'))); }); return; }
		// Preserve hover & clickable action buttons while the user is inspecting a flow row
		if (!this.flowsFrozen && !force && box.querySelector('.zora-lf-row:hover')) return;
		var flows = Array.isArray(d.flows) ? d.flows : [];
		if (!flows.length) { safeHtmlPatch(box, '_lfSig', 'empty:' + lang + ':' + this.flowsMode, function() { return emptyBox(en ? 'No active flows matching filter' : '当前筛选条件下暂无活跃连接'); }); return; }

		var lfSig = lang + '|' + this.flowsMode + '|' + flows.map(function(f) {
			var rk = f.is_final ? 'F' : (f.is_direct ? 'D' : ('P:' + (f.outbound || '') + ':' + (f.node || '')));
			return [f.src_ip || '', f.src_port || 0, f.dev_name || '', f.dst_ip || '', f.dst_port || 0, f.domain || '', f.network || '', f.app || '', f.app_class || f.class || '', rk, f.bytes || 0, f.dn || 0, f.up || 0].join('~');
		}).join('|');

		var patched = safeHtmlPatch(box, '_lfSig', lfSig, function() {
			return '<div class="zora-lf-list">' + flows.map(function(f, idx) {
				var devLabel = stripEmoji(f.dev_name) || f.src_ip || '-', dom = f.domain || '', dstAddr = (f.dst_ip || '-') + (f.dst_port ? (':' + f.dst_port) : '');
				var routeColor = f.is_final ? 'var(--warn)' : (f.is_direct ? 'var(--direct-down)' : 'var(--proxy-down)');
				var routeText = f.is_final ? 'Final' : (f.is_direct ? (en ? 'Direct' : '直连') : ([stripEmoji(f.outbound), stripEmoji(f.node)].filter(Boolean).join(' · ') || (en ? 'Proxy' : '代理')));
				var rawApp = f.app || '', appName = stripEmoji(rawApp) || rawApp || '', hasFlowApp = !!(rawApp && rawApp !== '未识别' && rawApp !== 'Unclassified');
				var clsTip = hasFlowApp ? L('重新指定所属应用（最高优先级覆盖）', 'Reassign to another app (highest-priority override)') : L('手动标记所属应用（最高优先级）', 'Classify domain/IP to an app (highest priority)');
				var appEl = appName ? ('<span class="zora-lf-app">' + zicons.appBadgeHTML(rawApp, f.app_class || f.class || '', 16, 'is-micro') + '<span class="zora-lf-app-lbl">' + esc(appName) + '</span></span>') : ('<span style="font-size:11px;color:var(--ink-muted);white-space:nowrap;flex-shrink:0;">' + (en ? 'Unclassified' : '未归类') + '</span>');
				var bytesTip = (dom && f.dst_ip ? (dstAddr + ' · ') : '') + fmtBytes(f.bytes || 0) + (en ? (' (↓' + fmtBytes(f.dn || 0) + ' / ↑' + fmtBytes(f.up || 0) + ')') : (' (下' + fmtBytes(f.dn || 0) + ' / 上' + fmtBytes(f.up || 0) + ')'));

				return '<div class="zora-lf-row"><div class="zora-lf-line1">' +
					'<span class="zora-lf-dev" title="' + esc(f.src_ip + ':' + (f.src_port || 0)) + '">' + esc(devLabel) + '</span>' +
					'<span class="zora-lf-arrow">' + SVG_ARROW_RIGHT + '</span>' +
					'<span class="zora-lf-target mono" title="' + esc(dom ? (dom + ' (' + dstAddr + ')') : dstAddr) + '">' + esc(dom || dstAddr) + '</span>' + appEl + '</div>' +
					'<div class="zora-lf-line2" style="flex-wrap:nowrap;gap:6px;min-width:0;">' +
						'<div class="zora-lf-meta tabular" style="flex-wrap:nowrap;overflow:hidden;min-width:0;gap:5px;white-space:nowrap;">' +
							'<span class="mono" style="color:var(--ink-secondary);font-weight:600;flex-shrink:0;">' + esc(String(f.network || 'tcp').toUpperCase()) + '</span><span style="opacity:0.35;flex-shrink:0;">·</span>' +
							'<span style="display:inline-flex;align-items:center;gap:4px;min-width:0;overflow:hidden;color:' + routeColor + ';font-weight:500;" title="' + esc(routeText) + '"><span class="zora-status-dot"></span><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + esc(routeText) + '</span></span>' +
							'<span style="opacity:0.35;flex-shrink:0;">·</span><span class="mono zora-muted-note tabular" style="flex-shrink:0;" title="' + esc(bytesTip) + '">' + fmtBytes(f.bytes || 0) + '</span></div>' +
						'<div class="zora-lf-acts" style="gap:2px;flex-shrink:0;">' +
							'<button type="button" class="zora-ep-act-btn zora-ep-cls-btn' + (hasFlowApp ? ' is-reassign' : '') + '" data-lf-classify="' + idx + '" title="' + esc(clsTip) + '">' + esc(hasFlowApp ? L('改归类', 'Reassign') : L('归类', 'Classify')) + '</button>' +
							'<button type="button" class="btn-ghost is-xs is-bare" data-lf-blockdom="' + idx + '"' + (!dom ? (' disabled title="' + (en ? 'Pure IP flow — no hostname to block' : '纯 IP 连接，无域名可屏蔽') + '"') : (' title="' + (en ? 'Add hostname to Dnsmasq blocklist (undo in Settings → Guard → Domains)' : '将该域名加入 Dnsmasq 拦截表（可在 设置 → 防护 → 域名拦截 中取消）') + '"')) + '>' + (en ? 'Block Host' : '屏蔽域名') + '</button>' +
							'<button type="button" class="btn-ghost is-xs is-bare is-danger-txt" data-lf-blockip="' + idx + '"' + (!f.dst_ip ? (' disabled title="' + (en ? 'No destination IP' : '无目标 IP') + '"') : (' title="' + (en ? 'Block destination IP in nftables (undo in Settings → Guard)' : '在 nftables 中封禁该目标 IP（可在 设置 → 防护 中解封）') + '"')) + '>' + (en ? 'Block IP' : '封禁 IP') + '</button>' +
						'</div></div></div>';
			}).join('') + '</div>';
		});
		if (!patched) return;

		var self = this;
		box.querySelectorAll('[data-lf-classify]').forEach(function(btn) {
			btn.addEventListener('click', function() { var f = flows[Number(btn.getAttribute('data-lf-classify'))]; if (f) self.openClassifyModal(f, f.app ? { currentApp: f.app } : null); });
		});
		box.querySelectorAll('[data-lf-blockdom]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var f = flows[Number(btn.getAttribute('data-lf-blockdom'))]; if (!f || !f.domain) return;
				btn.disabled = true;
				zrpc.callDomainAdd(f.domain).then(function() { toast(en ? ('Blocked domain ' + f.domain + ' (undo in Settings → Guard)') : ('已屏蔽域名 ' + f.domain + '（可在 设置 → 防护 → 域名拦截 取消）'), 'ok'); })
					.catch(function(err) { btn.disabled = false; toast((en ? 'Block domain failed: ' : '屏蔽域名失败: ') + (err.message || ''), 'danger'); });
			});
		});
		box.querySelectorAll('[data-lf-blockip]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var f = flows[Number(btn.getAttribute('data-lf-blockip'))]; if (!f || !f.dst_ip) return;
				btn.disabled = true;
				zrpc.callIpAdd(f.dst_ip, 'liveflow:' + (f.domain || f.dst_ip), 'manual', '1', '').then(function() { toast(en ? ('Blocked IP ' + f.dst_ip + ' (undo in Settings → Guard)') : ('已封禁 IP ' + f.dst_ip + '（可在 设置 → 防护 中解封）'), 'ok'); })
					.catch(function(err) { btn.disabled = false; toast((en ? 'Block IP failed: ' : '封禁 IP 失败: ') + (err.message || ''), 'danger'); });
			});
		});
	},

	mountClassifyModal: function() {
		var old = document.getElementById('zora-classify-modal'); if (old) old.remove();
		var self = this, en = zi18n.isEn();
		var modal = E('div', { 'class': 'glass-modal glass-overlay-panel', id: 'zora-classify-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': en ? 'Classify flow signature' : '收录流量特征到应用库' }, [
			E('div', { 'class': 'sheet-grabber', 'aria-hidden': 'true' }),
			E('div', { style: 'display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:12px;' }, [
				E('div', {}, [E('div', { 'class': 'zora-overlay-title', id: 'zora-cls-title' }, en ? 'Classify Flow' : '归类连接特征'), E('div', { 'class': 'zora-overlay-sub mono', id: 'zora-cls-sub' }, '-')]),
				E('button', { type: 'button', 'class': 'btn-ghost is-sm', id: 'zora-cls-close', click: function() { self.closeClassifyModal(); } }, zi18n.t('common.close'))
			]),
			E('div', { id: 'zora-cls-body', style: 'display:flex;flex-direction:column;gap:12px;' })
		]);
		(document.getElementById('zora-overlays-root') || document.body).appendChild(modal);
		this.classifyModalEl = modal;
	},

	openClassifyModal: function(flow, opts) {
		if (!this.classifyModalEl || !flow) return;
		opts = opts || {}; var keepInspector = !!opts.keepInspector;
		this._classifyKeepInspector = keepInspector;
		if (!keepInspector && window.ZoraShell) window.ZoraShell.closeOverlays();
		this._classifyTarget = flow;
		var self = this, en = zi18n.isEn(), curApp = String(opts.currentApp || '').trim(), curAppDisp = stripEmoji(curApp) || curApp;
		var hasCurrentApp = !!(curApp && curApp !== '未识别' && curApp !== 'Unclassified');

		var titleEl = document.getElementById('zora-cls-title'), closeEl = document.getElementById('zora-cls-close');
		if (titleEl) titleEl.textContent = en ? 'Classify Flow' : '归类连接特征';
		if (closeEl) closeEl.textContent = zi18n.t('common.close');

		var sub = document.getElementById('zora-cls-sub'), body = document.getElementById('zora-cls-body');
		var dom = flow.domain || '', dstIp = flow.dst_ip || '', proto = String(flow.network || 'tcp').toLowerCase(), dport = flow.dst_port ? String(flow.dst_port) : '';
		var prefillTarget = dom || dstIp || '', genericPorts = { '80': true, '443': true, '8080': true, '8443': true, '53': true };
		var prefillPort = (dom || (isIpOrCidr(prefillTarget) && genericPorts[dport])) ? '' : dport;
		sub.textContent = (dom || (dstIp + (dport ? (':' + dport) : ''))) + (dport ? (' (' + proto.toUpperCase() + ')') : '') + (hasCurrentApp ? (' · ' + (en ? ('Currently: ' + curAppDisp) : ('当前归属：' + curAppDisp))) : '');
		body.innerHTML = emptyBox(esc(zi18n.t('common.loading')));
		openOverlayPanel(this.classifyModalEl);

		safeCall(zrpc.callAppList()).then(function(res) {
			var apps = (res && Array.isArray(res.apps)) ? res.apps : []; self.ov.appList = apps;
			var indexed = [], byLc = {};
			apps.forEach(function(a) {
				var rawName = String(a && a.name || '').trim(); if (!rawName) return;
				var disp = stripEmoji(rawName) || rawName, cls = String(a.class || 'other');
				var item = { name: rawName, disp: disp, lc: rawName.toLowerCase(), dispLc: disp.toLowerCase(), cls: cls, clsLc: cls.toLowerCase(), curated: !!a.curated, custom: !!a.custom, bytes: Number(a.bytes) || 0 };
				indexed.push(item); if (!byLc[item.lc]) byLc[item.lc] = item; if (!byLc[item.dispLc]) byLc[item.dispLc] = item;
			});
			var defaultTop = indexed.slice().sort(function(a, b) {
				return ((b.curated ? 2 : (b.custom ? 1 : 0)) - (a.curated ? 2 : (a.custom ? 1 : 0))) || ((b.bytes > 0 ? 1 : 0) - (a.bytes > 0 ? 1 : 0)) || (b.bytes - a.bytes) || (a.dispLc < b.dispLc ? -1 : (a.dispLc > b.dispLc ? 1 : 0));
			}).slice(0, 30);

			body.innerHTML =
				'<div class="zora-field"><span class="zora-cls-field-head"><label for="zora-cls-app">' + (en ? 'Target Application (AppID)' : '选择或新建归属应用（AppID 数据库）') + '</label><span class="badge-pill tabular" id="zora-cls-app-state"></span></span>' +
					'<div class="zora-cls-combo" id="zora-cls-combo"><div class="zora-cls-combo-box"><span class="zora-cls-combo-ico" aria-hidden="true">' + SVG_SEARCH + '</span>' +
					'<input type="text" class="zora-input zora-cls-combo-input" id="zora-cls-app" autocomplete="off" spellcheck="false" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="zora-cls-app-list" placeholder="' + (en ? 'Search 1,400+ apps or type a new name...' : '搜索 1400+ 应用或直接输入新应用名...') + '">' +
					'<button type="button" class="zora-cls-combo-clear" id="zora-cls-app-clear" hidden aria-label="' + (en ? 'Clear search' : '清空输入') + '">' + SVG_CLEAR + '</button></div>' +
					'<div class="zora-cls-combo-list" id="zora-cls-app-list" role="listbox" hidden></div></div></div>' +
				'<div class="zora-form-grid-2-1" style="align-items:end;">' +
					'<label class="zora-field"><span style="display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:22px;"><span>' + (en ? 'Target (Domain or IP / CIDR)' : '匹配目标 (域名或 IP / CIDR)') + '</span><span class="badge-pill" id="zora-cls-kind"></span></span>' +
					'<input type="text" class="zora-input mono" id="zora-cls-target" value="' + esc(prefillTarget) + '" placeholder="e.g. apple.com / 114.94.64.6 / 114.94.64.0/24"></label>' +
					'<label class="zora-field"><span style="display:flex;align-items:center;min-height:22px;">' + (en ? 'Port (optional)' : '端口 (可选)') + '</span><input type="text" class="zora-input mono" id="zora-cls-port" value="' + esc(prefillPort) + '" placeholder="' + (en ? 'Any port' : '留空全端口') + '"></label></div>' +
				'<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;"><span class="zora-muted-note">' +
					(hasCurrentApp ? (en ? ('Re-classifying from "' + esc(curAppDisp) + '" — saves as a highest-priority manual override') : ('将从「' + esc(curAppDisp) + '」重新归类 — 作为最高优先级手动规则覆盖内置/订阅匹配'))
						: (en ? 'Manual classification saves as a highest-priority override (or type a new name)' : '手动归类将作为最高优先级规则覆盖内置/订阅匹配，也可输入新名称创建')) +
					'</span><button type="button" class="btn-tactile is-primary" id="zora-cls-save" disabled>' + (en ? 'Add Signature' : '加入特征库') + '</button></div>';

			var appInp = document.getElementById('zora-cls-app'), clearBtn = document.getElementById('zora-cls-app-clear'), listEl = document.getElementById('zora-cls-app-list');
			var appStateEl = document.getElementById('zora-cls-app-state'), targetInp = document.getElementById('zora-cls-target'), kindEl = document.getElementById('zora-cls-kind');
			var portInp = document.getElementById('zora-cls-port'), saveBtn = document.getElementById('zora-cls-save');
			var isOpen = false, activeIdx = -1, currentItems = [], closeTimer = null;

			function findExactApp(raw) { var k = String(raw || '').trim().toLowerCase(); return k ? (byLc[k] || null) : null; }
			function isValidNewAppName(raw) { var s = String(raw || '').trim(); return s.length > 0 && s.length <= 64 && !/[\x00-\x1f";{}]/.test(s); }
			function updateAppState() {
				var raw = appInp ? appInp.value.trim() : '', exact = findExactApp(raw), valid = !!exact || isValidNewAppName(raw);
				if (clearBtn) clearBtn.hidden = !raw;
				if (saveBtn) saveBtn.disabled = !raw || !valid;
				if (!appStateEl) return;
				if (!raw) { appStateEl.className = 'badge-pill tabular'; appStateEl.textContent = indexed.length + (en ? ' apps' : ' 个应用'); }
				else if (exact) { appStateEl.className = 'badge-pill is-ok'; appStateEl.textContent = (exact.curated ? (en ? 'Preset · ' : '精选 · ') : '') + exact.cls; }
				else if (valid) { appStateEl.className = 'badge-pill is-accent'; appStateEl.textContent = en ? 'New App' : '新建应用'; }
				else { appStateEl.className = 'badge-pill is-danger'; appStateEl.textContent = en ? 'Invalid Name' : '名称无效'; }
			}
			function rankQuery(raw) {
				var q = String(raw || '').trim(), ql = q.toLowerCase();
				if (!ql) {
					var items = defaultTop.map(function(a) { return { kind: 'app', name: a.name, item: a }; });
					return { items: items, metaText: en ? ('Curated presets · Top ' + items.length + ' of ' + indexed.length) : ('精选应用 · 显示前 ' + items.length + ' / 共 ' + indexed.length) };
				}
				var matched = [];
				for (var i = 0; i < indexed.length; i++) {
					var a = indexed[i], tier = (a.lc === ql || a.dispLc === ql) ? 0 : ((a.lc.indexOf(ql) === 0 || a.dispLc.indexOf(ql) === 0) ? 1 : ((a.lc.indexOf(ql) !== -1 || a.dispLc.indexOf(ql) !== -1) ? 2 : (a.clsLc.indexOf(ql) !== -1 ? 3 : -1)));
					if (tier !== -1) matched.push({ tier: tier, item: a });
				}
				matched.sort(function(x, y) {
					return (x.tier - y.tier) || ((y.item.curated ? 2 : (y.item.custom ? 1 : 0)) - (x.item.curated ? 2 : (x.item.custom ? 1 : 0))) || (x.item.disp.length - y.item.disp.length) || (y.item.bytes - x.item.bytes) || (x.item.dispLc < y.item.dispLc ? -1 : (x.item.dispLc > y.item.dispLc ? 1 : 0));
				});
				var out = matched.slice(0, 30).map(function(m) { return { kind: 'app', name: m.item.name, item: m.item }; });
				if (!(matched.length > 0 && matched[0].tier === 0) && isValidNewAppName(q)) out.push({ kind: 'create', name: q });
				return { items: out, metaText: en ? ('Matched ' + matched.length + ' / ' + indexed.length + (matched.length > 30 ? ' (top 30)' : '')) : ('匹配 ' + matched.length + ' / ' + indexed.length + (matched.length > 30 ? '（显示前 30）' : '')) };
			}
			function closeList() {
				isOpen = false; activeIdx = -1;
				if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; }
				if (listEl) {
					listEl.classList.remove('is-open');
					if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) listEl.hidden = true;
					else if (!listEl.hidden) closeTimer = setTimeout(function() { closeTimer = null; if (!isOpen && listEl) listEl.hidden = true; }, 150);
				}
				if (appInp) { appInp.setAttribute('aria-expanded', 'false'); appInp.removeAttribute('aria-activedescendant'); }
			}
			function setActive(idx) {
				if (!listEl || !currentItems.length) { activeIdx = -1; if (appInp) appInp.removeAttribute('aria-activedescendant'); return; }
				activeIdx = Math.max(0, Math.min(currentItems.length - 1, idx));
				var optsEl = listEl.querySelectorAll('.zora-cls-combo-opt');
				for (var i = 0; i < optsEl.length; i++) {
					var on = i === activeIdx; optsEl[i].classList.toggle('is-active', on); optsEl[i].setAttribute('aria-selected', on ? 'true' : 'false');
					if (on) { if (appInp) appInp.setAttribute('aria-activedescendant', optsEl[i].id); if (optsEl[i].scrollIntoView) optsEl[i].scrollIntoView({ block: 'nearest' }); }
				}
			}
			function renderList(shouldOpen) {
				if (!listEl || !appInp) return;
				var ranked = rankQuery(appInp.value); currentItems = ranked.items; activeIdx = currentItems.length ? 0 : -1;
				var rowsHtml = '<div class="zora-cls-combo-meta tabular">' + esc(ranked.metaText) + '</div>';
				if (!currentItems.length) rowsHtml += '<div class="zora-cls-combo-empty">' + (en ? 'No matching applications' : '无匹配应用') + '</div>';
				else {
					rowsHtml += '<div class="zora-cls-combo-items">' + currentItems.map(function(entry, i) {
						var isAct = i === activeIdx;
						if (entry.kind === 'create') {
							return '<div class="zora-cls-combo-create-wrap' + (i > 0 ? ' has-sep' : '') + '"><button type="button" class="zora-cls-combo-opt is-create' + (isAct ? ' is-active' : '') + '" id="zora-cls-opt-' + i + '" role="option" aria-selected="' + (isAct ? 'true' : 'false') + '" data-cls-idx="' + i + '"><span class="zora-cls-opt-name">' + SVG_PLUS + '<span>' + (en ? ('Create "' + esc(entry.name) + '"') : ('新建应用 "' + esc(entry.name) + '"')) + '</span></span><span class="zora-cls-combo-tags"><span class="zora-cls-tag-new">' + (en ? 'New' : '自定义') + '</span></span></button></div>';
						}
						var a = entry.item, isCur = hasCurrentApp && (a.name === curApp || a.disp === curAppDisp);
						var badgeHtml = a.curated ? '<span class="zora-cls-tag-curated">' + (en ? 'Preset' : '精选') + '</span>' : (a.custom ? '<span class="zora-cls-tag-custom">' + (en ? 'Custom' : '自定义') + '</span>' : '');
						return '<button type="button" class="zora-cls-combo-opt' + (isAct ? ' is-active' : '') + '" id="zora-cls-opt-' + i + '" role="option" aria-selected="' + (isAct ? 'true' : 'false') + '" data-cls-idx="' + i + '"><span class="zora-cls-opt-name">' + esc(a.disp) + '</span><span class="zora-cls-combo-tags">' + (isCur ? '<span class="zora-cls-tag-custom">' + (en ? 'Current' : '当前') + '</span>' : '') + badgeHtml + '<span class="zora-cls-tag-cls mono">' + esc(a.cls) + '</span></span></button>';
					}).join('') + '</div>';
				}
				listEl.innerHTML = rowsHtml;
				if (shouldOpen) {
					var wasOpen = isOpen && !listEl.hidden && listEl.classList.contains('is-open'); isOpen = true;
					if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; }
					listEl.hidden = false; if (!wasOpen) void listEl.offsetWidth;
					listEl.classList.add('is-open'); appInp.setAttribute('aria-expanded', 'true');
					if (activeIdx >= 0) appInp.setAttribute('aria-activedescendant', 'zora-cls-opt-' + activeIdx); else appInp.removeAttribute('aria-activedescendant');
				}
			}
			function selectItem(idx) {
				var entry = currentItems[idx]; if (!entry || !appInp) return;
				appInp.value = entry.kind === 'app' ? entry.item.disp : entry.name; updateAppState(); closeList();
			}
			function updateKindBadge(val) {
				if (!kindEl) return; var v = String(val || '').trim();
				kindEl.className = !v ? 'badge-pill' : (isIpOrCidr(v) ? 'badge-pill is-accent' : 'badge-pill is-ok');
				kindEl.textContent = !v ? (en ? 'Auto-detect' : '自动识别') : (isIpOrCidr(v) ? (en ? 'IP / CIDR' : '纯 IP / CIDR') : (en ? 'Domain' : '域名匹配'));
			}

			updateAppState(); updateKindBadge(prefillTarget);
			if (targetInp) targetInp.addEventListener('input', function() { updateKindBadge(targetInp.value); });
			if (listEl) {
				listEl.addEventListener('mousedown', function(ev) { ev.preventDefault(); });
				listEl.addEventListener('click', function(ev) { var btn = ev.target && ev.target.closest ? ev.target.closest('[data-cls-idx]') : null; if (btn) selectItem(Number(btn.getAttribute('data-cls-idx'))); });
			}
			if (clearBtn) {
				clearBtn.addEventListener('mousedown', function(ev) { ev.preventDefault(); });
				clearBtn.addEventListener('click', function() { if (appInp) { appInp.value = ''; appInp.focus(); } updateAppState(); renderList(true); });
			}
			if (appInp) {
				appInp.addEventListener('focus', function() { renderList(true); });
				appInp.addEventListener('click', function() { if (!isOpen) renderList(true); });
				appInp.addEventListener('input', function() { updateAppState(); renderList(true); });
				appInp.addEventListener('blur', closeList);
				appInp.addEventListener('keydown', function(ev) {
					if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
						ev.preventDefault();
						if (!isOpen) renderList(true);
						else if (currentItems.length) setActive((activeIdx + (ev.key === 'ArrowDown' ? 1 : -1) + currentItems.length) % currentItems.length);
					} else if (ev.key === 'Enter' && isOpen && activeIdx >= 0 && currentItems[activeIdx]) { ev.preventDefault(); selectItem(activeIdx); }
					else if (ev.key === 'Escape' && isOpen) { ev.preventDefault(); ev.stopPropagation(); closeList(); }
				});
				setTimeout(function() { if (self.classifyModalEl && self.classifyModalEl.classList.contains('is-open') && document.body.contains(appInp)) appInp.focus(); }, 40);
			}
			if (saveBtn) saveBtn.addEventListener('click', function() {
				var rawApp = appInp ? appInp.value.trim() : '', targetVal = targetInp ? targetInp.value.trim() : '', pVal = portInp ? portInp.value.trim() : '';
				if (!rawApp) { toast(en ? 'Select or type an application name' : '请选择或输入目标应用', 'warn'); if (appInp) appInp.focus(); return; }
				var exact = findExactApp(rawApp);
				if (!exact && !isValidNewAppName(rawApp)) { toast(en ? 'Invalid app name (max 64 chars, no quotes or braces)' : '应用名称无效（最多 64 字符且不能含引号或括号）', 'warn'); if (appInp) appInp.focus(); return; }
				if (!targetVal && !pVal) { toast(en ? 'Enter a domain, IP/CIDR, or port' : '请至少填写域名、IP/CIDR 或端口', 'warn'); return; }
				var appName = exact ? exact.name : rawApp, targetIsIp = targetVal ? isIpOrCidr(targetVal) : false;
				saveBtn.disabled = true;
				zrpc.callSigAdd(appName, pVal ? proto : '', pVal, (!targetIsIp && targetVal) ? targetVal : '', targetIsIp ? targetVal : '').then(function(r) {
					var disp = stripEmoji((r && r.name) || appName) || appName;
					toast((r && r.created) ? (en ? ('Created "' + disp + '" and added signature') : ('已新建应用「' + disp + '」并收录特征')) : (en ? ('Added signature to ' + disp) : ('已将特征收录至 ' + disp)), 'ok');
					self.closeClassifyModal(); self.refreshLiveFlows(true);
					if (typeof opts.onSaved === 'function') try { opts.onSaved(r, appName); } catch (e) {}
				}).catch(function(err) { saveBtn.disabled = false; toast((en ? 'Save failed: ' : '收录失败: ') + (err.message || ''), 'danger'); });
			});
		});
	},

	/* ======================================================================
	   5. DOMAINS & PASSIVE DNS LEARNING
	   ====================================================================== */
	updateDnsRadarHeader: function() {
		var fBtn = this.ov.byId('zora-dr-freeze');
		if (fBtn) { fBtn.style.display = ''; syncFreezeBtn(fBtn, this.dnsFrozen, '_drFreezeSig'); }
	},

	refreshDnsRadar: function(quiet, refBtn) {
		if (this._dnsInFlight) return Promise.resolve();
		this._dnsInFlight = true; if (refBtn) refBtn.classList.add('is-spinning');
		var self = this, rng = this.dnsRange || '24h';
		return safeCall(zrpc.callDnsRadar(rng)).then(function(res) {
			if (res && res.success !== false && (self.dnsRange || '24h') === rng) { self.data.dns_radar = res; self.updateDnsRadar(); }
		}).catch(function(err) {
			if (!quiet) toast((zi18n.isEn() ? 'Refresh failed: ' : '刷新失败: ') + ((err && err.message) || ''), 'danger');
		}).finally(function() { self._dnsInFlight = false; if (refBtn) refBtn.classList.remove('is-spinning'); });
	},

	syncDnsLiveTimer: function() {
		var self = this, shouldRun = (!this.dnsFrozen && this.ov && this.ov.isWidgetVisible('dns_radar'));
		var clearT = function() { if (self._dnsLiveTimer) { clearInterval(self._dnsLiveTimer); self._dnsLiveTimer = null; self._dnsLiveIntervalMs = 0; } };
		if (!shouldRun) { clearT(); return; }
		var wantMs = (this.dnsTab === 'hits') ? 3000 : 5000;
		if (this._dnsLiveTimer && this._dnsLiveIntervalMs === wantMs) return;
		clearT(); this._dnsLiveIntervalMs = wantMs;
		this._dnsLiveTimer = setInterval(function() {
			if (!document.getElementById('zora-dr-body')) { clearT(); return; }
			if (!document.hidden && !self.dnsFrozen && self.ov && self.ov.isWidgetVisible('dns_radar')) self.refreshDnsRadar(true);
		}, wantMs);
	},

	updateDnsRadar: function() {
		var ov = this.ov, box = ov.byId('zora-dr-body'); if (!box) return;
		this.updateDnsRadarHeader(); this.syncDnsLiveTimer();
		var lang = zi18n.getLang(), en = (lang === 'en'), d = this.data.dns_radar, self2 = this;
		var tabsEl = ov.byId('zora-dr-tabs');
		if (tabsEl) {
			var tabLabels = { samples: en ? 'DNS Samples' : '学习样本', hits: en ? 'Blocked Hits' : '拦截排行' };
			tabsEl.querySelectorAll('[data-dr-tab]').forEach(function(b) {
				var k = b.getAttribute('data-dr-tab');
				if (tabLabels[k] && b.textContent !== tabLabels[k]) b.textContent = tabLabels[k];
				b.classList.toggle('is-active', k === self2.dnsTab);
			});
		}
		if (!d) { safeHtmlPatch(box, '_drSig', 'loading:' + lang, function() { return emptyBox(esc(zi18n.t('common.loading'))); }); return; }

		var samples = Array.isArray(d.samples) ? d.samples : [], hits = Array.isArray(d.hits) ? d.hits : [];
		var topDomains = Array.isArray(d.top_domains) ? d.top_domains : [], topClients = Array.isArray(d.top_clients) ? d.top_clients : [];
		var series = Array.isArray(d.series) ? d.series : [], curRange = d.range || this.dnsRange || '24h', retDays = Number(d.retention_days || 30);
		var selfTab = this.dnsTab, selfHitsView = this.dnsHitsView || 'top';

		var fmtRuleBadge = function(item) {
			var src = item.source || 'manual', by = String(item.blocked_by || '').trim(), rule = String(item.rule || item.domain || '').trim();
			var isSuffix = (rule && item.domain && rule !== item.domain), cls = 'zora-dr-badge' + (src === 'feed' ? ' is-accent' : '');
			var label = src === 'feed' ? ((en ? 'Feed: ' : '订阅: ') + (by || (item.feed ? ('#' + item.feed) : 'List')))
				: (src === 'removed' ? (en ? 'Removed' : '规则已移除') : (by && by !== 'manual' ? ((en ? 'Manual: ' : '手动: ') + by.replace(/^manual:\s*/, '')) : (en ? 'Manual' : '手动规则')));
			var tip = label + (isSuffix ? (en ? (' (suffix match: ' + rule + ')') : ('（泛子域命中: ' + rule + '）')) : (item.mode === 'hosts' ? (en ? ' (exact hosts)' : '（精确 hosts）') : ''));
			return pill(cls, esc(label) + (isSuffix ? ' *' : ''), ' title="' + esc(tip) + '"');
		};
		var fmtBucketTime = function(ts) {
			var dt = new Date((Number(ts) || 0) * 1000);
			if (curRange === '1h' || curRange === '24h') return pad2(dt.getHours()) + ':' + pad2(dt.getMinutes());
			return pad2(dt.getMonth() + 1) + '-' + pad2(dt.getDate()) + (curRange === '7d' ? (' ' + pad2(dt.getHours()) + ':00') : '');
		};
		var bindToggleLog = function(btn, on) {
			if (!btn) return;
			btn.addEventListener('click', function() {
				btn.disabled = true;
				zrpc.callDomainToggleLog(on ? '1' : '0').then(function() {
					toast(on ? (en ? 'Enabled Dnsmasq block hit stats' : '已开启 Dnsmasq 拦截命中统计') : (en ? 'Disabled Dnsmasq query log (zero I/O)' : '已关闭 Dnsmasq 查询日志（零 I/O 模式）'), 'ok');
					return self2.refreshDnsRadar(false);
				}).catch(function(err) { btn.disabled = false; toast((on ? (en ? 'Enable failed: ' : '开启失败: ') : (en ? 'Disable failed: ' : '关闭失败: ')) + (err.message || ''), 'danger'); });
			});
		};
		var bindDrActionHandlers = function(root) {
			root.querySelectorAll('[data-dr-block]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var dom = btn.getAttribute('data-dr-block'); if (!dom) return; btn.disabled = true;
					zrpc.callDomainAdd(dom).then(function() { toast((en ? 'Blocked domain ' : '已拦截域名 ') + dom, 'ok'); return self2.refreshDnsRadar(false); })
						.catch(function(err) { btn.disabled = false; toast((en ? 'Block domain failed: ' : '拦截域名失败: ') + (err.message || ''), 'danger'); });
				});
			});
			root.querySelectorAll('[data-dr-allow]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var dom = btn.getAttribute('data-dr-allow'); if (!dom) return; btn.disabled = true;
					zrpc.callDomainAllow(dom, 'unblocked from hits').then(function() { toast(zi18n.t('dom.toast_allowed', { domain: dom }), 'ok'); return self2.refreshDnsRadar(false); })
						.catch(function(err) { btn.disabled = false; toast(zi18n.t('dom.toast_allow_failed', { msg: (err && err.message) || '' }), 'danger'); });
				});
			});
			bindToggleLog(root.querySelector('#zora-dr-log-on'), true);
			bindToggleLog(root.querySelector('#zora-dr-log-off'), false);
		};

		/* Keep segmented controls mounted separately in Hits mode so the sliding glass .seg-thumb never resets during 3s refreshes. */
		if (selfTab === 'hits' && d.feature_enabled !== false && d.domain_log) {
			if (!box.querySelector('#zora-dr-controls')) {
				box._drSig = '';
				box.innerHTML = '<div id="zora-dr-controls" class="zora-dr-controls"><div class="seg-control zora-mini-seg" id="zora-dr-range-seg">' +
					[{ k: '1h', l: en ? '1h' : '1小时' }, { k: '24h', l: en ? '24h' : '24小时' }, { k: '7d', l: en ? '7d' : '7天' }, { k: '30d', l: en ? '30d' : '30天' }, { k: 'all', l: en ? 'All' : '全部' }].map(function(r) {
						return '<button type="button" class="seg-btn' + (curRange === r.k ? ' is-active' : '') + '" data-dr-range="' + r.k + '">' + esc(r.l) + '</button>';
					}).join('') + '</div><div class="zora-dr-controls-right"><div class="seg-control zora-mini-seg" id="zora-dr-view-seg">' +
					[{ k: 'top', l: en ? 'Top' : '排行' }, { k: 'log', l: en ? 'Log' : '明细' }].map(function(v) {
						return '<button type="button" class="seg-btn' + (selfHitsView === v.k ? ' is-active' : '') + '" data-dr-view="' + v.k + '">' + esc(v.l) + '</button>';
					}).join('') + '</div><button type="button" class="btn-ghost is-xs" id="zora-dr-log-off">' + (en ? 'Disable' : '关闭统计') + '</button></div></div><div id="zora-dr-panel"></div>';
				box.querySelectorAll('[data-dr-range]').forEach(function(btn) {
					btn.addEventListener('click', function() {
						var rng = btn.getAttribute('data-dr-range') || '24h'; if (self2.dnsRange === rng) return;
						self2.dnsRange = rng; box.querySelectorAll('[data-dr-range]').forEach(function(b) { b.classList.toggle('is-active', b.getAttribute('data-dr-range') === rng); });
						self2.refreshDnsRadar(false);
					});
				});
				box.querySelectorAll('[data-dr-view]').forEach(function(btn) {
					btn.addEventListener('click', function() {
						var vw = btn.getAttribute('data-dr-view') || 'top'; self2.dnsHitsView = vw;
						box.querySelectorAll('[data-dr-view]').forEach(function(b) { b.classList.toggle('is-active', b.getAttribute('data-dr-view') === vw); });
						self2.updateDnsRadar();
					});
				});
				bindToggleLog(box.querySelector('#zora-dr-log-off'), false);
			} else {
				var activeRng = this.dnsRange || curRange;
				box.querySelectorAll('[data-dr-range]').forEach(function(b) { b.classList.toggle('is-active', b.getAttribute('data-dr-range') === activeRng); });
				box.querySelectorAll('[data-dr-view]').forEach(function(b) { b.classList.toggle('is-active', b.getAttribute('data-dr-view') === selfHitsView); });
			}

			var panel = box.querySelector('#zora-dr-panel'); if (!panel) return;
			var domRank = topDomains.length ? topDomains.slice(0, 15) : (function() {
				var dc = {};
				hits.forEach(function(h) {
					if (!h || !h.domain) return;
					if (!dc[h.domain]) dc[h.domain] = { domain: h.domain, count: 0, rule: h.rule || h.domain, source: h.source || 'manual', blocked_by: h.blocked_by || '', mode: h.mode || '' };
					dc[h.domain].count += 1;
				});
				return Object.keys(dc).map(function(k) { return dc[k]; }).sort(function(a, b) { return b.count - a.count; }).slice(0, 15);
			})();

			var panelSig = [
				lang, curRange, selfHitsView, this.dnsFrozen ? 1 : 0, Number(d.hit_count || hits.length), retDays,
				series.map(function(b) { return Number(b.count || 0); }).join('.'),
				domRank.map(function(it) { return it.domain + '~' + it.count + '~' + (it.blocked_by || '') + '~' + (it.rule || ''); }).join(','),
				hits.slice(0, 25).map(function(h) { return (h.ts || 0) + '~' + (h.domain || '') + '~' + (h.ip || '') + '~' + (h.blocked_by || ''); }).join(','),
				topClients.slice(0, 6).map(function(c) { return (c.name || c.ip || '') + '~' + Number(c.count || 0); }).join(',')
			].join('|');

			var panelPatched = safeHtmlPatch(panel, '_drPanelSig', panelSig, function() {
				var maxBar = 1; series.forEach(function(b) { if (Number(b.count || 0) > maxBar) maxBar = Number(b.count || 0); });
				var axisHtml = series.length >= 3 ? ('<div class="zora-dr-axis mono tabular"><span>' + esc(fmtBucketTime(series[0].ts)) + '</span><span>' + esc(fmtBucketTime(series[Math.floor(series.length / 2)].ts)) + '</span><span>' + esc(fmtBucketTime(series[series.length - 1].ts)) + '</span></div>') : '';
				var trendHtml = series.length ? ('<div class="zora-dr-trend-wrap"><div class="zora-dr-trend">' + series.map(function(b) {
					var c = Number(b.count || 0);
					return '<span class="zora-dr-bar' + (c > 0 ? ' is-hit' : '') + '" title="' + esc(fmtBucketTime(b.ts) + ' · ' + c + (en ? ' hits' : ' 次拦截')) + '" style="height:' + (c > 0 ? Math.max(12, Math.round((c / maxBar) * 100)) : 5) + '%;"></span>';
				}).join('') + '</div>' + axisHtml + '</div>') : '';
				var metaHtml = '<div class="zora-dr-meta tabular"><span class="zora-dr-meta-left">' +
					(self2.dnsFrozen ? '<span class="zora-status-dot" style="background:var(--warn);"></span>' : '<span class="zora-status-dot is-pulse" style="background:var(--ok);"></span>') +
					'<span>' + esc(en ? (Number(d.hit_count || hits.length) + ' hits · ' + (self2.dnsFrozen ? 'paused' : 'live 3s') + ' · saved ' + retDays + 'd') : ('命中 ' + Number(d.hit_count || hits.length) + ' 次 · ' + (self2.dnsFrozen ? '已暂停' : '实时 3s') + ' · 持久化 ' + retDays + ' 天')) + '</span></span>' +
					'<span class="zora-dr-meta-hint">' + esc(en ? '* suffix rule' : '* 泛子域规则') + '</span></div>';

				var allowBtn = function(dom) { return '<button type="button" class="btn-ghost is-xs is-bare is-ok-txt" data-dr-allow="' + esc(dom) + '" style="flex-shrink:0;" title="' + esc(zi18n.t('dom.allow_title', { domain: dom })) + '">' + esc(zi18n.t('dom.allow')) + '</button>'; };
				var listHtml = (selfHitsView === 'log')
					? (hits.length ? '<div class="zora-dr-list">' + hits.slice(0, 25).map(function(h) {
						var dt = new Date((Number(h.ts) || 0) * 1000), cliLbl = stripEmoji(h.name) || h.ip || '-';
						var tsTxt = (curRange === '1h' || curRange === '24h') ? (pad2(dt.getHours()) + ':' + pad2(dt.getMinutes()) + ':' + pad2(dt.getSeconds())) : (pad2(dt.getMonth() + 1) + '-' + pad2(dt.getDate()) + ' ' + pad2(dt.getHours()) + ':' + pad2(dt.getMinutes()));
						return '<div class="zora-dr-row zora-dr-log-row"><span class="zora-audit-time mono tabular">' + esc(tsTxt) + '</span><span class="mono zora-dr-host" title="' + esc((h.domain || '') + ' ← ' + cliLbl + ' (' + (h.ip || '') + ')') + '">' + esc(h.domain || '-') + '</span>' + fmtRuleBadge(h) + '<span class="zora-dr-cli mono" title="' + esc(cliLbl + ' (' + (h.ip || '') + ')') + '">' + esc(cliLbl) + '</span>' + allowBtn(h.domain || '') + '</div>';
					}).join('') + '</div>' : emptyBox(en ? 'No blocked hits in this window' : '当前时间窗口内暂无拦截明细'))
					: (domRank.length ? '<div class="zora-dr-list">' + domRank.map(function(item) {
						return '<div class="zora-dr-row"><span class="mono zora-dr-host" title="' + esc(item.domain + (item.rule && item.rule !== item.domain ? ('\nrule: ' + item.rule) : '')) + '">' + esc(item.domain) + '</span>' + fmtRuleBadge(item) + pill('is-danger tabular', item.count + (en ? ' hits' : ' 次'), ' style="flex-shrink:0;"') + allowBtn(item.domain) + '</div>';
					}).join('') + '</div>' : emptyBox(en ? 'Query log enabled; no blocklist hits in this window' : '已开启日志，当前窗口暂无黑名单域名命中'));

				return metaHtml + trendHtml + listHtml + (topClients.length ? ('<div style="margin-top:8px;"><div class="zora-field-label">' + (en ? 'Top Blocked Clients' : '高频拦截终端') + '</div><div class="zora-chip-list">' + topClients.slice(0, 6).map(function(c) { return '<span class="zora-chip mono">' + esc(stripEmoji(c.name) || c.ip || '-') + ' · ' + Number(c.count || 0) + '</span>'; }).join('') + '</div></div>') : '');
			});
			if (panelPatched) bindDrActionHandlers(panel);
			return;
		}

		var drSig = [
			lang, selfTab, d.feature_enabled === false ? 0 : 1, d.dnssec_proxy ? 1 : 0, d.dns_learn_active ? 1 : 0,
			d.dns_learn_reason || '', Number(d.learned_count || 0), d.domain_log ? 1 : 0,
			samples.map(function(s) { return (s.host || '') + '~' + (s.ip || '') + '~' + (s.app || '') + '~' + fmtClockShort(s.ts); }).join(',')
		].join('|');

		var patched = safeHtmlPatch(box, '_drSig', drSig, function() {
			var dnssecOk = !!d.dnssec_proxy, learnOk = !!d.dns_learn_active;
			var dnssecTxt = dnssecOk ? (en ? 'DNSSEC Passed' : 'DNSSEC 已透传') : (en ? 'DNSSEC Off' : 'DNSSEC 未开启');
			var learnTxt = learnOk ? (en ? ('DNS Learn ' + Number(d.learned_count || 0) + ' IPs') : ('DNS 学习 ' + Number(d.learned_count || 0) + ' IP')) : (en ? ('DNS Learn ' + (d.dns_learn_reason || 'Off')) : ('DNS 学习 ' + (d.dns_learn_reason || '未启用')));
			var statusStrip = '<div class="zora-dr-health tabular" style="gap:6px;flex-wrap:nowrap;overflow:hidden;font-size:11.5px;color:var(--ink-secondary);margin-bottom:8px;"><span class="zora-status-dot" style="background:' + ((dnssecOk && learnOk) ? 'var(--ok)' : 'var(--warn)') + ';"></span>' +
				'<span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="' + esc(dnssecTxt + ' · ' + learnTxt) + '"><span style="color:' + (dnssecOk ? 'var(--ink-primary)' : 'var(--warn)') + ';font-weight:500;">' + esc(dnssecTxt) + '</span><span style="opacity:0.38;margin:0 5px;">·</span><span style="color:' + (learnOk ? 'var(--ink-secondary)' : 'var(--warn)') + ';">' + esc(learnTxt) + '</span></span></div>';

			var bodyHtml;
			if (selfTab === 'samples') {
				bodyHtml = !samples.length
					? emptyBox(esc(d.dns_learn_active ? (en ? 'No passive DNS samples yet (waiting for domestic CDN lookups)' : '暂无被动 DNS 学习样本（等待国内 CDN 解析）') : (d.dns_learn_reason || (en ? 'Passive DNS learning disabled' : '被动 DNS 学习未启用'))))
					: '<div class="zora-dr-list">' + samples.map(function(s) {
						var appLabel = stripEmoji(s.app) || s.app || '', host = String(s.host || '').trim();
						return '<div class="zora-dr-row"><span class="mono zora-dr-host" title="' + esc(host) + '">' + esc(host || '-') + '</span><span class="zora-lf-arrow">' + SVG_ARROW_RIGHT + '</span><span class="mono zora-dr-ip">' + esc(s.ip || '-') + '</span>' +
							(appLabel ? '<span style="font-size:11px;font-weight:600;color:var(--accent);white-space:nowrap;flex-shrink:0;">' + esc(appLabel) + '</span>' : '') +
							'<span class="zora-audit-time mono tabular">' + fmtClockShort(s.ts) + '</span>' +
							(host ? '<button type="button" class="btn-ghost is-xs is-bare is-danger-txt" data-dr-block="' + esc(host) + '" style="flex-shrink:0;" title="' + esc(en ? ('Block ' + host) : ('拦截域名 ' + host)) + '">' + (en ? 'Block' : '拦截') + '</button>' : '') + '</div>';
					}).join('') + '</div>';
			} else if (d.feature_enabled === false) {
				bodyHtml = emptyBox(esc(en ? 'DNS Radar module is disabled in System → Modules.' : 'DNS 命中雷达已在「系统 → 功能模块」中停用'));
			} else {
				bodyHtml = '<div class="zora-dr-off-box"><div class="zora-muted-note">' + (en ? 'Dnsmasq query log disabled (zero extra I/O)' : '未开启 Dnsmasq 查询日志（零额外 I/O 模式）') + '</div><button type="button" class="btn-tactile" id="zora-dr-log-on">' + (en ? 'Enable Hit Stats' : '开启拦截统计') + '</button></div>';
			}
			return statusStrip + bodyHtml;
		});
		if (patched) bindDrActionHandlers(box);
	},

	/* ======================================================================
	   7. DEVICE GROUPS
	   ====================================================================== */
	refreshGroupsCurfew: function() {
		var self = this;
		return Promise.all([safeCall(zrpc.callGroupList()), safeCall(zrpc.callPortList()), safeCall(zrpc.callPortPresets()), safeCall(zrpc.callSchedList())]).then(function(res) {
			var schedRules = (res[3] && Array.isArray(res[3].rules)) ? res[3].rules : [];
			self._schedProfiles = filterSchedTemplates(schedRules);
			self.data.groups_curfew = { groups: (res[0] && res[0].groups) || [], ports: (res[1] && res[1].rules) || [], presets: (res[2] && res[2].presets) || [], schedules: schedRules };
			self.updateGroupsCurfew();
		});
	},

	updateGroupsCurfew: function() {
		var ov = this.ov, box = ov.byId('zora-gc-body'); if (!box) return;
		var lang = zi18n.getLang(), en = (lang === 'en'), self = this;
		var addBtn = ov.byId('zora-gc-add-btn');
		if (addBtn && (addBtn._gcLang !== lang || !addBtn.childNodes.length)) {
			var addLbl = en ? 'New Group' : '新建分组';
			addBtn.innerHTML = SVG_PLUS; addBtn.title = addLbl; addBtn.setAttribute('aria-label', addLbl); addBtn._gcLang = lang;
		}
		var d = this.data.groups_curfew;
		if (!d) { safeHtmlPatch(box, '_gcSig', 'loading:' + lang, function() { return emptyBox(esc(zi18n.t('common.loading'))); }); return; }

		if (Array.isArray(d.schedules)) this._schedProfiles = filterSchedTemplates(d.schedules);
		else if (this._schedProfiles === null && !this._schedFetching) {
			this._schedFetching = true;
			safeCall(zrpc.callSchedList()).then(function(res) {
				self._schedFetching = false;
				var rules = (res && Array.isArray(res.rules)) ? res.rules : [];
				self._schedProfiles = filterSchedTemplates(rules);
				if (self.data.groups_curfew) self.data.groups_curfew.schedules = rules;
				self.updateGroupsCurfew();
			});
		}

		var schedProfiles = Array.isArray(this._schedProfiles) ? this._schedProfiles : [], schedById = {};
		schedProfiles.forEach(function(r) { if (r && r.id != null) schedById[Number(r.id)] = r; });

		var groups = Array.isArray(d.groups) ? d.groups : [];
		if (!groups.length) {
			if (safeHtmlPatch(box, '_gcSig', 'empty:' + lang, function() {
				return '<div class="zora-empty" style="display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;"><div class="zora-muted-note">' + (en ? 'No device groups yet (e.g. Kids, IoT, Living Room)' : '尚未创建设备分组（如：儿童设备、IoT、客厅影音）') + '</div><button type="button" class="btn-ghost is-sm is-bare is-accent-txt" id="zora-gc-create-first">' + (en ? 'Create a group' : '立即创建分组') + '</button></div>';
			})) {
				var firstBtn = ov.byId('zora-gc-create-first');
				if (firstBtn) firstBtn.addEventListener('click', function() { self.openGroupDrawer(null); });
			}
			return;
		}

		var invByMac = {}, nowSec = Math.floor(Date.now() / 1000);
		(ov.devInv || []).forEach(function(dv) { if (dv && dv.mac) invByMac[String(dv.mac).toLowerCase()] = dv; });

		var groupStates = groups.map(function(g) {
			var macs = Array.isArray(g.macs) ? g.macs : [], blockedMacs = [], maxRemMin = 0, permCount = 0, timedCount = 0;
			macs.forEach(function(m) {
				var dv = invByMac[String(m).toLowerCase()];
				if (!dv || !dv.blocked) return;
				blockedMacs.push(m);
				var until = dv.blocked_until ? Number(dv.blocked_until) : 0;
				if (!until || until <= 0) permCount++;
				else { timedCount++; if (until > nowSec) { var rem = Math.max(1, Math.ceil((until - nowSec) / 60)); if (rem > maxRemMin) maxRemMin = rem; } }
			});
			var gScheds = Array.isArray(g.schedules) ? g.schedules.map(Number).filter(function(n) { return isFinite(n) && n > 0; }) : [];
			var boundProfiles = [], activeSchedIds = [];
			gScheds.forEach(function(sid) { var sp = schedById[sid]; if (sp) { boundProfiles.push(sp); if (sp.active) activeSchedIds.push(sid); } });
			return {
				g: g, macs: macs, blockedMacs: blockedMacs, total: macs.length, blockedCnt: blockedMacs.length,
				allBlocked: macs.length > 0 && blockedMacs.length === macs.length, partialBlocked: blockedMacs.length > 0 && blockedMacs.length < macs.length,
				permCount: permCount, timedCount: timedCount, maxRemMin: maxRemMin, gScheds: gScheds, boundProfiles: boundProfiles, activeSchedIds: activeSchedIds
			};
		});

		var schedSig = schedProfiles.map(function(r) { return r.id + ':' + (r.name || '') + ':' + (r.start || '') + '-' + (r.stop || '') + ':' + (r.active ? 1 : 0) + ':' + (r.enabled !== false ? 1 : 0); }).join(',');
		var polSig = function(p) {
			if (!p || typeof p !== 'object') return 'wan_only:reject';
			return [p.scope || 'wan_only', p.action || 'reject', p.allow_dhcp ? 1 : 0, p.allow_dns ? 1 : 0, p.allow_ping ? 1 : 0, p.allow_lan_fwd ? 1 : 0, p.allow_local_ports || ''].join(':');
		};
		var gcSig = lang + '|' + schedSig + '|' + groupStates.map(function(gs) {
			return [gs.g.id, gs.g.name || '', gs.total, gs.blockedCnt, gs.permCount, gs.timedCount, gs.maxRemMin, gs.macs.join(','), gs.blockedMacs.join(','), gs.gScheds.join(','), gs.activeSchedIds.join(','), polSig(gs.g.policy)].join('~');
		}).join('|');

		var patched = safeHtmlPatch(box, '_gcSig', gcSig, function() {
			return '<div class="zora-gc-list">' + groupStates.map(function(gs) {
				var g = gs.g, total = gs.total, blockedCnt = gs.blockedCnt, maxRemMin = gs.maxRemMin, gidAttr = esc(String(g.id)), statusBadge;
				var gPol = (g.policy && typeof g.policy === 'object') ? g.policy : { scope: 'wan_only', action: 'reject' };
				var gScope = gPol.scope || 'wan_only';
				var scopeLbl = gScope === 'full_isolate' ? (en ? 'Isolate' : '完全隔离') : (gScope === 'infra_only' ? (en ? 'Infra Only' : '仅留心跳') : (en ? 'WAN Only' : '仅断外网'));
				var scopeTip = gScope === 'full_isolate'
					? (en ? 'Full Isolate: drop all input & forwarded traffic' : '完全隔离：丢弃全部入站与转发流量')
					: (gScope === 'infra_only'
						? (en ? 'Infra Only: allow DHCP/NDP (+ selected DNS/ports), block WAN & router UI' : '仅留心跳：放行 DHCP/NDP 与勾选端口，阻断外网与路由管理页')
						: (en ? 'WAN Only: block WAN & proxy TPROXY bypass, keep LAN & router services' : '仅断外网：拦截外网与代理 TPROXY 绕过，保留局域网与路由服务'));
				var scopePill = '<span class="badge-pill is-xs" title="' + esc(scopeTip + ' · ' + ((gPol.action === 'drop') ? 'Drop' : 'Reject')) + '">' + esc(scopeLbl) + '</span>';
				if (gs.allBlocked) {
					if (maxRemMin > 0) statusBadge = pill('is-danger tabular', gs.permCount > 0 ? (en ? ('Blocked (' + blockedCnt + '/' + total + ') · ' + maxRemMin + 'm') : ('已断网 (' + blockedCnt + '/' + total + ') · 剩余 ' + maxRemMin + ' 分钟')) : (en ? ('Scheduled · ' + maxRemMin + 'm left') : ('定时断网中 · 剩余 ' + maxRemMin + ' 分钟')));
					else if (gs.activeSchedIds.length > 0 && gs.permCount === 0) statusBadge = pill('is-danger', en ? 'Scheduled' : '定时断网中');
					else statusBadge = pill('is-danger', en ? 'Blocked' : '已断网');
				} else if (gs.partialBlocked) {
					statusBadge = pill('is-warn tabular', en ? ('Partial (' + blockedCnt + '/' + total + ')' + (maxRemMin > 0 ? (' · ' + maxRemMin + 'm') : '')) : ('部分断网 (' + blockedCnt + '/' + total + ')' + (maxRemMin > 0 ? (' · ' + maxRemMin + '分') : '')));
				} else if (gs.activeSchedIds.length > 0) {
					statusBadge = pill('is-warn', en ? 'Scheduled' : '定时断网中');
				} else {
					statusBadge = pill('is-ok', en ? 'Active' : '正常');
				}

				var permBtn = '<button type="button" class="micro-pill is-xs is-danger-txt" data-gc-curfew="' + gidAttr + '" data-gc-mins="0"' +
					(!total ? (' disabled title="' + (en ? 'No devices in group' : '分组内暂无终端') + '"') : (' title="' + (en ? 'Permanently block WAN internet for all devices in this group (manual release required)' : '永久断开该组所有终端外网，不会到期自动恢复（需手动解除）') + '"')) + '>' + (en ? 'Forever' : '永久') + '</button>';
				var relBtn = function(lbl, tip) { return '<button type="button" class="micro-pill is-xs is-danger-txt" data-gc-release="' + gidAttr + '" title="' + esc(tip) + '">' + lbl + '</button>'; };
				var actionBtns = gs.allBlocked
					? relBtn(en ? 'Release' : '解除', en ? ('Unblock all ' + blockedCnt + ' device(s) in this group (shared members in other groups will also be unblocked)') : ('解除本组全部 ' + blockedCnt + ' 台设备的断网状态（若含跨分组共享设备，也会一并恢复）'))
					: (permBtn + (gs.partialBlocked ? relBtn(en ? ('Release (' + blockedCnt + ')') : ('解除 (' + blockedCnt + ')'), en ? ('Unblock ' + blockedCnt + ' blocked device(s) in this group (shared members in other groups will also be unblocked)') : ('解除本组内已断网的 ' + blockedCnt + ' 台设备（若该设备同时属于其他分组，也会一并恢复上网）')) : ''));
				var schedTagsHtml = gs.boundProfiles.length ? ('<div class="zora-gc-sched-tags' + (gs.activeSchedIds.length ? ' is-active' : '') + '">' + esc(L('定时: ', 'Schedules: ') + gs.boundProfiles.map(function(r) { return stripEmoji(r.name) || (r.start + '–' + r.stop); }).join(en ? ', ' : '、')) + '</div>') : '';

				return '<div class="zora-gc-card"><div class="zora-gc-top"><div class="zora-gc-title-wrap"><span class="zora-gc-name">' + esc(stripEmoji(g.name) || g.name || (en ? 'Unnamed Group' : '未命名分组')) + '</span>' + pill('tabular', total + (en ? ' devices' : ' 台设备')) + scopePill + '</div>' + statusBadge + '</div>' +
					schedTagsHtml + '<div class="zora-gc-acts"><span class="zora-gc-curfew-lbl" title="' + (en ? 'Permanently block WAN internet or bind block schedules for devices in this group' : '对该分组内终端执行永久断网或绑定定时断网策略') + '">' + (en ? 'Control' : '管控') + '</span>' +
					actionBtns + '<button type="button" class="micro-pill is-xs zora-gc-sched-btn' + (gs.gScheds.length ? ' has-sched' : '') + '" data-gc-sched-gid="' + gidAttr + '" aria-haspopup="dialog" aria-expanded="false" title="' + esc(en ? 'Bind reusable block schedule profiles to this group' : '为本分组多选绑定定时断网策略') + '">' +
					esc(gs.gScheds.length ? L('定时 (' + gs.gScheds.length + ') ▾', 'Schedule (' + gs.gScheds.length + ') ▾') : L('定时 ▾', 'Schedule ▾')) + '</button>' +
					'<button type="button" class="btn-ghost is-xs" data-gc-edit="' + gidAttr + '" style="margin-left:auto;">' + zi18n.t('common.edit') + '</button></div></div>';
			}).join('') + '</div>';
		});
		if (!patched) return;

		var findGrp = function(gid) { return groups.find(function(x) { return String(x.id) === String(gid); }); };
		box.querySelectorAll('[data-gc-curfew]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				btn.disabled = true;
				zrpc.callCurfew(btn.getAttribute('data-gc-curfew'), btn.getAttribute('data-gc-mins') || '0').then(function(res) {
					toast(en ? ('Group permanently blocked (' + ((res && res.blocked) || 0) + ' devices)') : ('已对分组永久断网 (' + ((res && res.blocked) || 0) + ' 台)'), 'warn');
					return self.ov.fetchAllDashboardData(true);
				}).then(function() { self.ov.updateAllWidgets(true); btn.disabled = false; })
				.catch(function(err) { btn.disabled = false; toast((en ? 'Block failed: ' : '断网执行失败: ') + ((err && err.message) || ''), 'danger'); });
			});
		});
		box.querySelectorAll('[data-gc-release]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var grp = findGrp(btn.getAttribute('data-gc-release')); if (!grp) return;
				var toUnblock = (grp.macs || []).filter(function(m) { var dv = invByMac[String(m).toLowerCase()]; return dv && dv.blocked; });
				if (!toUnblock.length) return;
				btn.disabled = true;
				Promise.all(toUnblock.map(function(m) { return zrpc.callUnblock(m); })).then(function() {
					toast(en ? ('Unblocked group (' + toUnblock.length + ' devices)') : ('已解除分组断网 (' + toUnblock.length + ' 台)'), 'ok');
					return self.ov.fetchAllDashboardData(true);
				}).then(function() { self.ov.updateAllWidgets(true); btn.disabled = false; })
				.catch(function(err) { btn.disabled = false; toast((en ? 'Release failed: ' : '解除失败: ') + ((err && err.message) || ''), 'danger'); });
			});
		});
		box.querySelectorAll('[data-gc-sched-gid]').forEach(function(btn) {
			btn.addEventListener('click', function(ev) { ev.stopPropagation(); var grp = findGrp(btn.getAttribute('data-gc-sched-gid')); if (grp) self.openGroupSchedMenu(btn, grp); });
		});
		box.querySelectorAll('[data-gc-edit]').forEach(function(btn) {
			btn.addEventListener('click', function() { var grp = findGrp(btn.getAttribute('data-gc-edit')); if (grp) self.openGroupDrawer(grp); });
		});
	},

	closeGroupSchedMenu: function() {
		if (this._schedMenuCleanup) { this._schedMenuCleanup(); this._schedMenuCleanup = null; }
		if (this._schedMenuEl && this._schedMenuEl.parentNode) this._schedMenuEl.parentNode.removeChild(this._schedMenuEl);
		this._schedMenuEl = null; this._schedMenuGid = null;
	},

	openGroupSchedMenu: function(btn, groupObj) {
		var gidStr = String(groupObj.id);
		if (this._schedMenuEl && this._schedMenuGid === gidStr) { this.closeGroupSchedMenu(); return; }
		this.closeGroupSchedMenu();

		var self = this, en = zi18n.isEn(), menu = document.createElement('div');
		menu.className = 'zora-gc-sched-menu'; menu.setAttribute('role', 'dialog');
		menu.setAttribute('aria-label', L('分组定时断网策略', 'Group Block Schedules'));
		menu.style.position = 'fixed'; document.body.appendChild(menu);
		this._schedMenuEl = menu; this._schedMenuGid = gidStr;
		if (btn) btn.setAttribute('aria-expanded', 'true');

		var findTriggerBtn = function() {
			if (btn && btn.isConnected) return btn;
			var box = self.ov && self.ov.byId ? self.ov.byId('zora-gc-body') : null; if (!box) return null;
			var list = box.querySelectorAll('[data-gc-sched-gid]');
			for (var i = 0; i < list.length; i++) if (list[i].getAttribute('data-gc-sched-gid') === gidStr) return list[i];
			return null;
		};
		var positionMenu = function() {
			var anchor = findTriggerBtn(); if (!anchor || !menu.isConnected) return;
			var rect = anchor.getBoundingClientRect(), pad = 8, gap = 6, vw = window.innerWidth || document.documentElement.clientWidth || 1024, vh = window.innerHeight || document.documentElement.clientHeight || 768;
			var mw = menu.offsetWidth || 240, mh = menu.offsetHeight || 160, top = rect.bottom + gap;
			if (top + mh > vh - pad && rect.top - mh - gap >= pad) top = rect.top - mh - gap;
			menu.style.left = Math.round(Math.max(pad, Math.min(vw - mw - pad, rect.left))) + 'px';
			menu.style.top = Math.round(Math.max(pad, Math.min(vh - mh - pad, top))) + 'px';
		};
		var renderMenu = function(isLoading) {
			var savedScroll = menu.scrollTop || 0, profiles = Array.isArray(self._schedProfiles) ? self._schedProfiles : [];
			var curIds = Array.isArray(groupObj.schedules) ? groupObj.schedules.map(Number).filter(function(n) { return isFinite(n) && n > 0; }) : [];
			if (isLoading) { menu.innerHTML = '<div class="zora-gc-sched-empty">' + esc(L('正在加载定时策略…', 'Loading schedules...')) + '</div>'; return; }
			if (!profiles.length) { menu.innerHTML = '<div class="zora-gc-sched-empty">' + esc(L('暂无定时策略，请在「设置 → 防护 → 定时断网策略」中创建', 'No block schedules yet. Create one in Settings → Guard → Block Schedules')) + '</div>'; return; }

			menu.innerHTML = profiles.map(function(r) {
				var rid = Number(r.id), checked = curIds.indexOf(rid) !== -1, dayTxt = formatSchedDays(r.days, en);
				var statusHtml = r.active ? '<span class="zora-gc-sched-dot" title="' + esc(L('当前生效中', 'Active now')) + '"></span>' : (r.enabled === false ? pill('', esc(L('已暂停', 'Paused'))) : '');
				return '<label class="zora-gc-sched-opt' + (checked ? ' is-checked' : '') + '"><input type="checkbox" value="' + esc(String(rid)) + '"' + (checked ? ' checked' : '') + '>' +
					'<span class="zora-gc-sched-opt-main"><span class="zora-gc-sched-opt-name">' + esc(stripEmoji(r.name) || (r.start + '–' + r.stop)) + '</span><span class="zora-gc-sched-opt-meta mono">' + esc((dayTxt ? (dayTxt + ' · ') : '') + (r.start || '') + '–' + (r.stop || '')) + '</span></span>' + statusHtml + '</label>';
			}).join('');
			if (savedScroll > 0) menu.scrollTop = savedScroll;

			menu.querySelectorAll('input[type="checkbox"]').forEach(function(cb) {
				cb.addEventListener('change', function() {
					var rid = Number(cb.value), cur = Array.isArray(groupObj.schedules) ? groupObj.schedules.map(Number).filter(function(n) { return isFinite(n) && n > 0; }) : [];
					var nextIds = cb.checked ? (cur.indexOf(rid) === -1 ? cur.concat([rid]) : cur.slice()) : cur.filter(function(n) { return n !== rid; });
					var rowEl = cb.closest ? cb.closest('.zora-gc-sched-opt') : null;
					cb.disabled = true;
					zrpc.callGroupSet(gidStr, String(groupObj.name || ''), (Array.isArray(groupObj.macs) ? groupObj.macs : []).join(','), nextIds.join(',')).then(function() {
						groupObj.schedules = nextIds;
						if (self.data.groups_curfew && Array.isArray(self.data.groups_curfew.groups)) {
							self.data.groups_curfew.groups.forEach(function(it) { if (String(it.id) === gidStr) it.schedules = nextIds.slice(); });
						}
						if (rowEl) rowEl.classList.toggle('is-checked', cb.checked);
						cb.disabled = false; toast(L('已更新分组定时策略', 'Group schedules updated'), 'ok');
						self.updateGroupsCurfew();
						var liveBtn = findTriggerBtn(); if (liveBtn) liveBtn.setAttribute('aria-expanded', 'true');
						if (self.ov && typeof self.ov.fetchSlowDashboard === 'function') self.ov.fetchSlowDashboard(true);
					}).catch(function(err) {
						cb.checked = !cb.checked; if (rowEl) rowEl.classList.toggle('is-checked', cb.checked);
						cb.disabled = false; toast((en ? 'Update failed: ' : '更新失败: ') + ((err && err.message) || ''), 'danger');
					});
				});
			});
		};

		if (!this._schedProfiles || !this._schedProfiles.length) {
			renderMenu(this._schedProfiles === null); positionMenu();
			safeCall(zrpc.callSchedList()).then(function(res) {
				var rules = (res && Array.isArray(res.rules)) ? res.rules : [];
				self._schedProfiles = filterSchedTemplates(rules);
				if (self.data.groups_curfew) self.data.groups_curfew.schedules = rules;
				if (!menu.isConnected) return;
				renderMenu(false); positionMenu(); self.updateGroupsCurfew();
				var liveBtn = findTriggerBtn(); if (liveBtn) liveBtn.setAttribute('aria-expanded', 'true');
			});
		} else { renderMenu(false); positionMenu(); }

		var onDocClick = function(ev) {
			if (!menu.isConnected || menu.contains(ev.target)) return;
			var trig = ev.target && ev.target.closest ? ev.target.closest('[data-gc-sched-gid]') : null;
			if (!trig || trig.getAttribute('data-gc-sched-gid') !== gidStr) self.closeGroupSchedMenu();
		};
		var onKeyDown = function(ev) { if (ev.key === 'Escape') self.closeGroupSchedMenu(); };
		var onScroll = function(ev) { if (!ev || !ev.target || (ev.target !== menu && !(menu.contains && menu.contains(ev.target)))) self.closeGroupSchedMenu(); };
		var onResize = function() { self.closeGroupSchedMenu(); };
		document.addEventListener('click', onDocClick, true); document.addEventListener('keydown', onKeyDown);
		window.addEventListener('scroll', onScroll, true); window.addEventListener('resize', onResize);
		this._schedMenuCleanup = function() {
			document.removeEventListener('click', onDocClick, true); document.removeEventListener('keydown', onKeyDown);
			window.removeEventListener('scroll', onScroll, true); window.removeEventListener('resize', onResize);
			var liveBtn = findTriggerBtn(); if (liveBtn) liveBtn.setAttribute('aria-expanded', 'false');
		};
	},

	mountGroupDrawer: function() {
		var old = document.getElementById('zora-group-drawer'); if (old) old.remove();
		var self = this, en = zi18n.isEn();
		var drawer = E('aside', { 'class': 'glass-drawer glass-overlay-panel', id: 'zora-group-drawer', 'aria-label': en ? 'Device Group & Port Rules' : '设备分组与端口模板配置' }, [
			E('div', { 'class': 'sheet-grabber', 'aria-hidden': 'true' }),
			E('div', { style: 'display:flex;justify-content:space-between;align-items:flex-start;gap:10px;' }, [
				E('div', {}, [
					E('div', { 'class': 'zora-overlay-title', id: 'zora-gd-title' }, en ? 'New Group' : '新建设备分组'),
					E('div', { 'class': 'zora-overlay-sub', id: 'zora-gd-sub' }, en ? 'Group clients for block schedules and port rules' : '选择终端加入分组，支持永久断网、定时策略与端口管控')
				]),
				E('button', { type: 'button', 'class': 'btn-ghost is-sm', id: 'zora-gd-close', click: function() { self.closeAllOverlays(true); } }, zi18n.t('common.close'))
			]),
			E('div', { id: 'zora-gd-body', style: 'display:flex;flex-direction:column;gap:12px;flex:1;' })
		]);
		(document.getElementById('zora-overlays-root') || document.body).appendChild(drawer);
		this.groupDrawerEl = drawer;
		if (window.ZoraShell && typeof window.ZoraShell.bindSheetSwipe === 'function') window.ZoraShell.bindSheetSwipe(drawer, function() { self.closeAllOverlays(true); });
	},

	openGroupDrawer: function(grp) {
		if (!this.groupDrawerEl) return;
		if (window.ZoraShell) window.ZoraShell.closeOverlays();
		var self = this, en = zi18n.isEn(), isEdit = !!(grp && grp.id != null);
		this.editingGroupId = isEdit ? grp.id : null;

		var closeEl = document.getElementById('zora-gd-close'); if (closeEl) closeEl.textContent = zi18n.t('common.close');
		document.getElementById('zora-gd-title').textContent = isEdit ? ((en ? 'Edit Group: ' : '编辑分组: ') + (stripEmoji(grp.name) || grp.name)) : (en ? 'New Group' : '新建设备分组');
		document.getElementById('zora-gd-sub').textContent = isEdit ? (en ? 'Update members or apply port rules' : '调整分组成员或下发端口安全模板') : (en ? 'Group clients for block schedules and port rules' : '编组终端以执行永久断网、定时策略与端口管控');

		var gcData = this.data.groups_curfew || {}, presets = Array.isArray(gcData.presets) ? gcData.presets : [], ports = Array.isArray(gcData.ports) ? gcData.ports : [];
		var selectedMap = {}, devMap = {}, allDevs = [];
		if (isEdit && Array.isArray(grp.macs)) grp.macs.forEach(function(m) { selectedMap[String(m).toLowerCase()] = true; });
		var pushDev = function(mac, host, ip, vendor, dtype, icon) {
			if (!mac) return; var ml = String(mac).toLowerCase();
			if (devMap[ml]) { if (icon && !devMap[ml].icon) devMap[ml].icon = icon; if (dtype && !devMap[ml].device_type) devMap[ml].device_type = dtype; if (vendor && !devMap[ml].vendor) devMap[ml].vendor = vendor; return; }
			var item = { mac: ml, host: host || '', name: stripEmoji(host) || stripEmoji(vendor) || ip || ml, ip: ip || '', vendor: vendor || '', device_type: dtype || '', icon: icon || '' };
			devMap[ml] = item; allDevs.push(item);
		};
		(this.ov.devInv || []).forEach(function(d) { pushDev(d.mac, d.host, d.ip, d.vendor, d.device_type, d.icon); });
		((this.ov.trafficClients && Array.isArray(this.ov.trafficClients.devices)) ? this.ov.trafficClients.devices : []).forEach(function(d) { pushDev(d.mac, d.name, d.ip, d.vendor, d.device_type, d.icon); });
		if (isEdit && Array.isArray(grp.members)) grp.members.forEach(function(m) { pushDev(m.mac, m.host, m.ip, m.vendor, m.device_type, m.icon); });
		allDevs.sort(function(a, b) { return ((selectedMap[a.mac] ? 0 : 1) - (selectedMap[b.mac] ? 0 : 1)) || String(a.name).localeCompare(String(b.name)); });

		var groupPorts = isEdit ? ports.filter(function(r) { return selectedMap[String(r.mac || '').toLowerCase()]; }) : [];
		var POLICY_DEFS = {
			wan_only:     { scope: 'wan_only',     action: 'reject', allow_dhcp: true,  allow_dns: true,  allow_ping: true,  allow_lan_fwd: true,  allow_local_ports: '' },
			infra_only:   { scope: 'infra_only',   action: 'reject', allow_dhcp: true,  allow_dns: true,  allow_ping: false, allow_lan_fwd: true,  allow_local_ports: '' },
			full_isolate: { scope: 'full_isolate', action: 'drop',   allow_dhcp: false, allow_dns: false, allow_ping: false, allow_lan_fwd: false, allow_local_ports: '' }
		};
		var rawPol = (isEdit && grp.policy && typeof grp.policy === 'object') ? grp.policy : {};
		var initScope = POLICY_DEFS[rawPol.scope] ? rawPol.scope : 'wan_only';
		var pDef = POLICY_DEFS[initScope];
		var curPol = {
			scope: initScope,
			action: (rawPol.action === 'drop' || rawPol.action === 'reject') ? rawPol.action : pDef.action,
			allow_dhcp: rawPol.allow_dhcp !== undefined ? !!rawPol.allow_dhcp : pDef.allow_dhcp,
			allow_dns: rawPol.allow_dns !== undefined ? !!rawPol.allow_dns : pDef.allow_dns,
			allow_ping: rawPol.allow_ping !== undefined ? !!rawPol.allow_ping : pDef.allow_ping,
			allow_lan_fwd: rawPol.allow_lan_fwd !== undefined ? !!rawPol.allow_lan_fwd : pDef.allow_lan_fwd,
			allow_local_ports: typeof rawPol.allow_local_ports === 'string' ? rawPol.allow_local_ports : ''
		};
		var scopeDesc = function(sc) {
			if (sc === 'full_isolate') return en ? 'Drop all input & forwarded traffic from group devices (strongest isolation).' : '丢弃所有入站与转发流量，设备无法访问外网及路由器任何服务。';
			if (sc === 'infra_only') return en ? 'Keep Wi-Fi/DHCP lease alive while hiding router UI, SSH & reverse proxy; blocks WAN & TPROXY.' : '仅保留 DHCP/NDP 心跳防掉线，隐藏路由器管理页与反代，同时拦截外网与代理绕过。';
			return en ? 'Block WAN & Honk/Clash TPROXY bypass while keeping LAN, DHCP, DNS & router services (Lucky/HA/NAS).' : '拦截外网与 Honk/代理 TPROXY 绕过，完整保留局域网、DHCP、本地 DNS 与路由器服务（Lucky / HA / NAS）。';
		};
		var mkChkPill = function(id, checked, lbl) {
			return '<label class="zora-check-pill' + (checked ? ' is-on' : '') + '" data-gd-chk-wrap="' + id + '"><input type="checkbox" id="' + id + '"' + (checked ? ' checked' : '') + '><span>' + esc(lbl) + '</span></label>';
		};
		var policyHtml =
			'<div style="display:flex;flex-direction:column;gap:8px;">' +
				'<div class="seg-control" id="zora-gd-scope" style="width:100%;justify-content:space-between;">' +
					'<button type="button" class="seg-btn' + (curPol.scope === 'wan_only' ? ' is-active' : '') + '" data-gd-scope="wan_only" style="flex:1;">' + esc(en ? 'WAN Only' : '仅断外网') + '</button>' +
					'<button type="button" class="seg-btn' + (curPol.scope === 'infra_only' ? ' is-active' : '') + '" data-gd-scope="infra_only" style="flex:1;">' + esc(en ? 'Infra Only' : '仅留心跳') + '</button>' +
					'<button type="button" class="seg-btn' + (curPol.scope === 'full_isolate' ? ' is-active' : '') + '" data-gd-scope="full_isolate" style="flex:1;">' + esc(en ? 'Full Isolate' : '完全隔离') + '</button>' +
				'</div>' +
				'<div class="zora-muted-note" id="zora-gd-scope-desc">' + esc(scopeDesc(curPol.scope)) + '</div>' +
				'<details class="zora-ep-ref" id="zora-gd-adv">' +
					'<summary class="zora-ep-ref-sum">' + esc(en ? 'Advanced Policy Details (Action, DNS/DHCP & Local Ports)' : '高级规则细节（拦截方式、基础协议与放行端口）') + '</summary>' +
					'<div class="zora-ep-ref-body" style="display:flex;flex-direction:column;gap:10px;padding-top:8px;">' +
						'<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">' +
							'<span class="zora-field-label" style="margin:0;">' + esc(en ? 'Block Action' : '拦截动作') + '</span>' +
							'<div class="seg-control zora-mini-seg" id="zora-gd-action">' +
								'<button type="button" class="seg-btn' + (curPol.action === 'reject' ? ' is-active' : '') + '" data-gd-act="reject">' + esc(en ? 'Reject (Fast Fail)' : '拒绝 (秒断不转圈)') + '</button>' +
								'<button type="button" class="seg-btn' + (curPol.action === 'drop' ? ' is-active' : '') + '" data-gd-act="drop">' + esc(en ? 'Drop (Silent)' : '静默丢弃') + '</button>' +
							'</div>' +
						'</div>' +
						'<div class="zora-chip-toggles" id="zora-gd-flags">' +
							mkChkPill('zora-gd-dhcp', curPol.allow_dhcp, en ? 'DHCP & IPv6 NDP' : 'DHCP / IPv6 邻居发现') +
							mkChkPill('zora-gd-dns', curPol.allow_dns, en ? 'Local DNS (53)' : '本地 DNS (53)') +
							mkChkPill('zora-gd-ping', curPol.allow_ping, en ? 'Ping / ICMP' : 'Ping / ICMP') +
							mkChkPill('zora-gd-lanfwd', curPol.allow_lan_fwd, en ? 'Keep LAN Forward' : '保留内网转发 (br-lan)') +
						'</div>' +
						'<label class="zora-field" id="zora-gd-ports-wrap"><span>' + esc(en ? 'Allowed Router Local Ports (Infra Only, comma-separated)' : '额外放行的路由器本机端口（仅「仅留心跳」生效，逗号分隔）') + '</span>' +
							'<input type="text" class="zora-input mono" id="zora-gd-ports" value="' + esc(curPol.allow_local_ports) + '" placeholder="' + esc(en ? 'e.g. 8123, 1443 (Home Assistant / Lucky)' : '例如：8123, 1443（如 Home Assistant / Lucky）') + '">' +
						'</label>' +
					'</div>' +
				'</details>' +
			'</div>';

		var body = document.getElementById('zora-gd-body');
		body.innerHTML =
			'<label class="zora-field"><span>' + (en ? 'Group Name' : '分组名称') + '</span><input type="text" class="zora-input" id="zora-gd-name" value="' + esc(isEdit ? (stripEmoji(grp.name) || grp.name || '') : '') + '" placeholder="' + (en ? 'e.g. Kids / IoT / Living Room' : '例如：儿童设备 / IoT 智能家居') + '"></label>' +
			switchSec(en ? 'Curfew Policy' : '宵禁阻断策略', policyHtml) +
			switchSec(en ? ('Select Members (' + allDevs.length + ' available)') : ('选择成员终端 (' + allDevs.length + ' 台可选)'),
				'<div class="zora-gd-dev-list">' + (allDevs.length ? allDevs.map(function(d) {
					return '<label class="zora-gd-dev-item"><input type="checkbox" class="zora-gd-chk" value="' + esc(d.mac) + '"' + (selectedMap[d.mac] ? ' checked' : '') + '>' + zicons.deviceBadgeHTML(d, 18, 'is-micro') + '<span class="zora-gd-dev-name">' + esc(d.name) + '</span><span class="mono zora-muted-note">' + esc(d.ip || d.mac) + '</span></label>';
				}).join('') : '<div class="zora-muted-note">' + (en ? 'No clients available' : '暂无可用终端记录') + '</div>') + '</div>') +
			(presets.length ? switchSec(en ? 'Port Restriction Templates (applied to selected)' : '一键下发端口管控模板（对所选成员生效）',
				'<div class="zora-day-pills">' + presets.map(function(pr) { return '<button type="button" class="micro-pill" data-gd-preset="' + esc(pr.name) + '" title="' + esc(pr.ports || '') + '">' + esc(pr.name.toUpperCase()) + ' · ' + esc(pr.ports || '') + '</button>'; }).join('') + '</div>') : '') +
			(groupPorts.length ? switchSec(en ? ('Member Port Rules (' + groupPorts.length + ')') : ('成员已绑定端口封禁 (' + groupPorts.length + ')'),
				groupPorts.slice(0, 10).map(function(r) {
					return '<div class="zora-audit-row">' + pill('mono', esc(String(r.proto || '').toUpperCase() + '/' + r.port)) + '<span class="mono zora-audit-ip">' + esc(r.host || r.mac) + '</span>' +
						'<button type="button" class="micro-pill is-xs' + (r.enabled ? ' is-live' : '') + '" data-gd-ptoggle="' + esc(String(r.id)) + '" data-gd-pon="' + (r.enabled ? '0' : '1') + '">' + (r.enabled ? zi18n.t('common.enabled') : zi18n.t('common.disabled')) + '</button>' +
						'<button type="button" class="btn-ghost is-xs is-danger-txt" data-gd-pdel="' + esc(String(r.id)) + '">' + zi18n.t('common.delete') + '</button></div>';
				}).join(''), 6) : '') +
			'<div style="display:flex;justify-content:space-between;gap:8px;margin-top:auto;padding-top:8px;">' +
				(isEdit ? '<button type="button" class="btn-ghost is-danger-txt" id="zora-gd-del">' + (en ? 'Delete Group' : '删除分组') + '</button>' : '<span></span>') +
				'<button type="button" class="btn-tactile is-primary" id="zora-gd-save">' + (isEdit ? (en ? 'Save Changes' : '保存变更') : (en ? 'Create Group' : '创建分组')) + '</button></div>';

		var syncPolicyUi = function(applyPreset) {
			var scBtn = body.querySelector('#zora-gd-scope .seg-btn.is-active');
			var sc = scBtn ? scBtn.getAttribute('data-gd-scope') : 'wan_only';
			var def = POLICY_DEFS[sc] || POLICY_DEFS.wan_only;
			var setChk = function(id, val, dis) {
				var cb = document.getElementById(id), wrap = cb && cb.closest ? cb.closest('label') : null;
				if (!cb) return;
				if (applyPreset) cb.checked = !!val;
				cb.disabled = !!dis;
				if (dis && !val) cb.checked = false;
				if (dis && val) cb.checked = true;
				if (wrap) { wrap.classList.toggle('is-on', !!cb.checked); wrap.style.opacity = dis ? '0.58' : ''; }
			};
			if (applyPreset) {
				body.querySelectorAll('#zora-gd-action .seg-btn').forEach(function(b) { b.classList.toggle('is-active', b.getAttribute('data-gd-act') === def.action); });
			}
			var descEl = document.getElementById('zora-gd-scope-desc');
			if (descEl) descEl.textContent = scopeDesc(sc);
			var isIso = sc === 'full_isolate', isWan = sc === 'wan_only';
			setChk('zora-gd-dhcp', isWan ? true : def.allow_dhcp, isIso || isWan);
			setChk('zora-gd-dns', def.allow_dns, isIso);
			setChk('zora-gd-ping', isWan ? true : def.allow_ping, isIso || isWan);
			setChk('zora-gd-lanfwd', def.allow_lan_fwd, isIso);
			var pWrap = document.getElementById('zora-gd-ports-wrap');
			if (pWrap) pWrap.hidden = (sc !== 'infra_only');
		};
		syncPolicyUi(false);

		body.querySelectorAll('#zora-gd-scope [data-gd-scope]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				body.querySelectorAll('#zora-gd-scope .seg-btn').forEach(function(b) { b.classList.remove('is-active'); });
				btn.classList.add('is-active');
				syncPolicyUi(true);
			});
		});
		body.querySelectorAll('#zora-gd-action [data-gd-act]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				body.querySelectorAll('#zora-gd-action .seg-btn').forEach(function(b) { b.classList.remove('is-active'); });
				btn.classList.add('is-active');
			});
		});
		body.querySelectorAll('#zora-gd-flags input[type="checkbox"]').forEach(function(cb) {
			cb.addEventListener('change', function() {
				var wrap = cb.closest ? cb.closest('label') : null;
				if (wrap) wrap.classList.toggle('is-on', !!cb.checked);
			});
		});

		var collectPolicy = function() {
			var scBtn = body.querySelector('#zora-gd-scope .seg-btn.is-active');
			var actBtn = body.querySelector('#zora-gd-action .seg-btn.is-active');
			var sc = scBtn ? scBtn.getAttribute('data-gd-scope') : 'wan_only';
			var chk = function(id) { var el = document.getElementById(id); return !!(el && el.checked); };
			var pEl = document.getElementById('zora-gd-ports');
			return {
				scope: sc,
				action: actBtn ? actBtn.getAttribute('data-gd-act') : (sc === 'full_isolate' ? 'drop' : 'reject'),
				allow_dhcp: chk('zora-gd-dhcp'),
				allow_dns: chk('zora-gd-dns'),
				allow_ping: chk('zora-gd-ping'),
				allow_lan_fwd: chk('zora-gd-lanfwd'),
				allow_local_ports: (sc === 'infra_only' && pEl) ? String(pEl.value || '').trim() : ''
			};
		};

		var getCheckedMacs = function() { var arr = []; body.querySelectorAll('.zora-gd-chk:checked').forEach(function(cb) { arr.push(cb.value); }); return arr; };
		var reopenAfterRefresh = function() {
			return self.refreshGroupsCurfew().then(function() {
				var latestGrp = ((self.data.groups_curfew && self.data.groups_curfew.groups) || []).find(function(x) { return String(x.id) === String(grp && grp.id); });
				if (latestGrp) self.openGroupDrawer(latestGrp);
			});
		};

		var saveBtn = document.getElementById('zora-gd-save');
		saveBtn.addEventListener('click', function() {
			var macsStr = getCheckedMacs().join(','); saveBtn.disabled = true;
			var gName = stripEmoji((document.getElementById('zora-gd-name') || {}).value ? document.getElementById('zora-gd-name').value.trim() : '');
			if (!gName) { saveBtn.disabled = false; toast(en ? 'Enter a group name' : '请输入分组名称', 'warn'); return; }
			var polJson = JSON.stringify(collectPolicy());
			var p;
			if (isEdit) p = zrpc.callGroupSet(String(grp.id), gName, macsStr, null, polJson);
			else p = zrpc.callGroupAdd(gName, macsStr, '', polJson);
			p.then(function() { toast(isEdit ? (en ? 'Group & curfew policy updated' : '分组与宵禁策略已更新') : (en ? 'Group created' : '分组已创建'), 'ok'); self.closeAllOverlays(true); return self.refreshGroupsCurfew(); })
				.catch(function(err) { saveBtn.disabled = false; toast((en ? 'Save failed: ' : '保存失败: ') + (err.message || ''), 'danger'); });
		});

		var delBtn = document.getElementById('zora-gd-del');
		if (delBtn && isEdit) delBtn.addEventListener('click', function() {
			delBtn.disabled = true;
			zrpc.callGroupDel(String(grp.id)).then(function() { toast(en ? 'Group deleted' : '已删除分组', 'ok'); self.closeAllOverlays(true); return self.refreshGroupsCurfew(); })
				.catch(function(err) { delBtn.disabled = false; toast((en ? 'Delete failed: ' : '删除失败: ') + (err.message || ''), 'danger'); });
		});

		body.querySelectorAll('[data-gd-preset]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var macsStr = getCheckedMacs().join(','); if (!macsStr) { toast(en ? 'Select at least one member device first' : '请先勾选至少一台成员设备', 'warn'); return; }
				var preset = btn.getAttribute('data-gd-preset'); btn.disabled = true;
				zrpc.callPortTemplate(macsStr, preset).then(function(res) {
					toast(en ? ('Applied ' + preset + ' template (' + (res.added || 0) + ' added)') : ('已下发 ' + preset + ' 端口模板 (新增 ' + (res.added || 0) + ' 条)'), 'ok');
					return reopenAfterRefresh();
				}).catch(function(err) { btn.disabled = false; toast((en ? 'Apply template failed: ' : '下发模板失败: ') + (err.message || ''), 'danger'); });
			});
		});
		body.querySelectorAll('[data-gd-ptoggle]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				btn.disabled = true;
				zrpc.callPortToggle(btn.getAttribute('data-gd-ptoggle'), btn.getAttribute('data-gd-pon')).then(function() { toast(en ? 'Port rule toggled' : '端口规则状态已切换', 'ok'); return reopenAfterRefresh(); })
					.catch(function(err) { btn.disabled = false; toast((en ? 'Toggle failed: ' : '切换失败: ') + (err.message || ''), 'danger'); });
			});
		});
		body.querySelectorAll('[data-gd-pdel]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				btn.disabled = true;
				zrpc.callPortDel(btn.getAttribute('data-gd-pdel')).then(function() { toast(en ? 'Port rule deleted' : '已删除端口规则', 'ok'); return reopenAfterRefresh(); })
					.catch(function(err) { btn.disabled = false; toast((en ? 'Delete failed: ' : '删除失败: ') + (err.message || ''), 'danger'); });
			});
		});
		openOverlayPanel(this.groupDrawerEl);
	},

	mountSplitDrawer: function() {
		var old = document.getElementById('zora-split-drawer'); if (old) old.remove();
		var self = this, en = zi18n.isEn();
		var drawer = E('aside', { 'class': 'glass-drawer glass-overlay-panel', id: 'zora-split-drawer', 'aria-label': en ? 'Split-Routing IP Check' : '出口分流自检' }, [
			E('div', { 'class': 'sheet-grabber', 'aria-hidden': 'true' }),
			E('div', { style: 'display:flex;justify-content:space-between;align-items:flex-start;gap:10px;' }, [
				E('div', {}, [
					E('div', { 'class': 'zora-overlay-title', id: 'zora-sp-title' }, en ? 'Split-Routing IP Check' : '出口分流自检'),
					E('div', { 'class': 'zora-overlay-sub', id: 'zora-sp-sub' }, en ? 'On-demand browser probes verifying domestic direct vs proxy exit IPs' : '由浏览器按需发起探测，真实反映本机经分流后的国内直连与海外代理出口')
				]),
				E('div', { style: 'display:flex;align-items:center;gap:6px;flex-shrink:0;' }, [
					E('button', { type: 'button', 'class': 'btn-ghost is-sm', id: 'zora-sp-rerun', click: function() { self.runSplitIpProbes(); } }, en ? 'Re-check' : '重新检测'),
					E('button', { type: 'button', 'class': 'btn-ghost is-sm', id: 'zora-sp-close', click: function() { self.closeAllOverlays(true); } }, zi18n.t('common.close'))
				])
			]),
			E('div', { id: 'zora-sp-body', style: 'display:flex;flex-direction:column;gap:12px;flex:1;' })
		]);
		var body = drawer.querySelector('#zora-sp-body');
		if (body) body.addEventListener('click', function(ev) {
			var copyEl = ev.target && ev.target.closest ? ev.target.closest('[data-copy-ip]') : null;
			if (copyEl) { wpCopy(copyEl.getAttribute('data-copy-ip'), copyEl.getAttribute('data-copy-lbl') || 'IP'); return; }
			var siteBtn = ev.target && ev.target.closest ? ev.target.closest('[data-wp-site]') : null;
			if (siteBtn) { self.probeSingleSite(siteBtn.getAttribute('data-wp-site')); return; }
			var reprobeBtn = ev.target && ev.target.closest ? ev.target.closest('[data-sp-reprobe-sites]') : null;
			if (reprobeBtn) { self.probeAllSites(true); }
		});
		(document.getElementById('zora-overlays-root') || document.body).appendChild(drawer);
		this.splitDrawerEl = drawer;
		if (window.ZoraShell && typeof window.ZoraShell.bindSheetSwipe === 'function') window.ZoraShell.bindSheetSwipe(drawer, function() { self.closeAllOverlays(true); });
	},

	openSplitDrawer: function() {
		if (!this.splitDrawerEl) return;
		if (window.ZoraShell) window.ZoraShell.closeOverlays();
		var en = zi18n.isEn();
		var titleEl = document.getElementById('zora-sp-title'), subEl = document.getElementById('zora-sp-sub');
		var rerunEl = document.getElementById('zora-sp-rerun'), closeEl = document.getElementById('zora-sp-close');
		if (titleEl) titleEl.textContent = en ? 'Split-Routing IP Check' : '出口分流自检';
		if (subEl) subEl.textContent = en ? 'On-demand browser probes verifying domestic direct vs proxy exit IPs' : '由浏览器按需发起探测，真实反映本机经分流后的国内直连与海外代理出口';
		if (rerunEl) rerunEl.textContent = en ? 'Re-check' : '重新检测';
		if (closeEl) closeEl.textContent = zi18n.t('common.close');
		openOverlayPanel(this.splitDrawerEl);
		this.runSplitIpProbes();
	},

	lookupIpAsn: function(ip) {
		var key = String(ip || '').trim();
		if (!key || key.indexOf('*') >= 0) return Promise.resolve(null);
		if (!this._wpAsnCache) this._wpAsnCache = {};
		var cached = this._wpAsnCache[key];
		if (cached && !cached._pending) return Promise.resolve(cached);
		if (cached && cached._promise) return cached._promise;
		var self = this;
		var parseGeoJs = function(j) {
			return { asn: j && j.asn ? ('AS' + j.asn) : '', org: (j && (j.organization_name || j.organization)) || '', loc: [j && j.country, j && j.city].filter(Boolean).join(' · ') };
		};
		var parseIpSb = function(j) {
			return { asn: j && j.asn ? ('AS' + j.asn) : '', org: (j && (j.asn_organization || j.organization || j.isp)) || '', loc: [j && j.country, j && j.city].filter(Boolean).join(' · ') };
		};
		var p = wpFetchTimeout('https://get.geojs.io/v1/ip/geo/' + encodeURIComponent(key) + '.json', { mode: 'cors' }, 4500)
			.then(function(r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
			.then(parseGeoJs)
			.catch(function() {
				return wpFetchTimeout('https://api-ipv4.ip.sb/geoip/' + encodeURIComponent(key), { mode: 'cors' }, 4500)
					.then(function(r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
					.then(parseIpSb);
			})
			.then(function(info) { self._wpAsnCache[key] = info || { asn: '', org: '', loc: '' }; return self._wpAsnCache[key]; })
			.catch(function() { delete self._wpAsnCache[key]; return null; });
		this._wpAsnCache[key] = { _pending: true, _promise: p };
		return p;
	},

	runSplitIpProbes: function() {
		var self = this, seq = ++this._wpSplitSeq;
		var initItem = function(id, group, zh, enLbl, src) { return { id: id, group: group, zh: zh, en: enLbl, src: src, state: 'probing', ip: '', asn: '', loc: '', meta: '', ms: null }; };
		var state = {
			wanAsn: '', wanOrg: '',
			items: [
				initItem('cn_direct', 'cn',   '国内直连出口',    'Domestic Direct', 'UpYun'),
				initItem('intl_main', 'intl', '海外代理出口',    'Global Proxy',    'IP.SB'),
				initItem('cf_edge',   'intl', 'Cloudflare 边缘', 'Cloudflare Edge', 'CF Trace')
			]
		};
		this._wpSplitState = state;
		this.renderSplitDrawerBody();

		var d = this.data.wan_pulse || {}, wanIp = String(d.wan_ip || '').trim();
		if (wanIp) {
			this.lookupIpAsn(wanIp).then(function(info) {
				if (self._wpSplitSeq !== seq || !info) return;
				state.wanAsn = info.asn || ''; state.wanOrg = info.org || '';
				self.renderSplitDrawerBody();
			});
		}

		var fetchCandidate = function(cand) {
			var t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
			return wpFetchTimeout(cand.url, { mode: 'cors' }, 5500).then(function(resp) {
				if (!resp.ok) throw new Error('HTTP ' + resp.status);
				return resp.text();
			}).then(function(txt) {
				var dt = Math.max(1, Math.round(((typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now()) - t0));
				var parsed = cand.parse(txt) || {};
				if (!parsed.ip) throw new Error('No IP');
				parsed.ms = dt; parsed.src = cand.src;
				return parsed;
			});
		};

		var runWithFallback = function(idx, cands) {
			var tryAt = function(ci) {
				if (ci >= cands.length) return Promise.reject(new Error('All failed'));
				return fetchCandidate(cands[ci]).catch(function() { return tryAt(ci + 1); });
			};
			return tryAt(0).then(function(parsed) {
				if (self._wpSplitSeq !== seq) return;
				var it = state.items[idx];
				it.state = 'ok'; it.ip = parsed.ip; it.asn = parsed.asn || ''; it.loc = parsed.loc || ''; it.meta = parsed.meta || ''; it.ms = parsed.ms;
				if (parsed.src) it.src = parsed.src;
				if (it.asn) {
					if (!self._wpAsnCache) self._wpAsnCache = {};
					self._wpAsnCache[it.ip] = { asn: it.asn, org: it.meta || '', loc: it.loc || '' };
				}
				self.renderSplitDrawerBody();
				if (!it.asn && it.ip && it.ip.indexOf('*') < 0) {
					self.lookupIpAsn(it.ip).then(function(info) {
						if (self._wpSplitSeq !== seq || !info) return;
						if (info.asn) it.asn = info.asn;
						if (!it.meta && info.org) it.meta = info.org;
						else if (info.org && it.meta.indexOf(info.org) < 0) it.meta = it.meta + ' · ' + info.org;
						self.renderSplitDrawerBody();
					});
				}
			}).catch(function() {
				if (self._wpSplitSeq !== seq) return;
				var it = state.items[idx];
				it.state = 'err'; it.ms = null;
				self.renderSplitDrawerBody();
			});
		};

		var sepTs = String(Date.now());
		runWithFallback(0, [
			{
				src: 'UpYun', url: 'https://pubstatic.b0.upaiyun.com/?_upnode&_=' + sepTs,
				parse: function(txt) {
					var j = JSON.parse(txt), l = j.remote_addr_location || {};
					return { ip: j.remote_addr || '', loc: [l.country, l.province, l.city].filter(Boolean).join(' '), meta: l.isp || '' };
				}
			},
			{
				src: 'Speedtest.cn', url: 'https://api-v3.speedtest.cn/ip?_=' + sepTs,
				parse: function(txt) {
					var j = JSON.parse(txt), dd = (j && j.data) || {};
					return { ip: dd.ip || '', loc: [dd.country, dd.province, dd.city].filter(Boolean).join(' '), meta: dd.isp || dd.operator || '' };
				}
			}
		]);

		runWithFallback(1, [
			{
				src: 'IP.SB', url: 'https://api-ipv4.ip.sb/geoip',
				parse: function(txt) {
					var j = JSON.parse(txt);
					return { ip: j.ip || '', asn: j.asn ? ('AS' + j.asn) : '', loc: [j.country, j.city].filter(Boolean).join(' · '), meta: j.asn_organization || j.organization || j.isp || '' };
				}
			},
			{
				src: 'GeoJS', url: 'https://get.geojs.io/v1/ip/geo.json',
				parse: function(txt) {
					var j = JSON.parse(txt);
					return { ip: j.ip || '', asn: j.asn ? ('AS' + j.asn) : '', loc: [j.country, j.city].filter(Boolean).join(' · '), meta: j.organization_name || j.organization || '' };
				}
			}
		]);

		runWithFallback(2, [
			{
				src: 'CF DNS Trace', url: 'https://cloudflare-dns.com/cdn-cgi/trace?_=' + sepTs,
				parse: function(txt) {
					var m = parseCfTrace(txt);
					return { ip: m.ip || '', loc: [m.loc ? ('Region ' + m.loc) : '', m.colo ? ('PoP ' + m.colo) : ''].filter(Boolean).join(' · '), meta: '' };
				}
			},
			{
				src: 'CF Trace', url: 'https://www.cloudflare.com/cdn-cgi/trace?_=' + sepTs,
				parse: function(txt) {
					var m = parseCfTrace(txt);
					return { ip: m.ip || '', loc: [m.loc ? ('Region ' + m.loc) : '', m.colo ? ('PoP ' + m.colo) : ''].filter(Boolean).join(' · '), meta: '' };
				}
			}
		]);
	},

	renderSplitDrawerBody: function() {
		var body = document.getElementById('zora-sp-body'); if (!body) return;
		var en = zi18n.isEn(), st = this._wpSplitState, d = this.data.wan_pulse || {};
		var wanIp = String(d.wan_ip || '').trim(), wanIp6 = String(d.wan_ip6 || '').trim(), wanDev = String(d.wan_dev || 'wan').trim();
		var items = (st && st.items) ? st.items : [];
		var cnItem = items[0] && items[0].state === 'ok' ? items[0] : null;
		var intlItem = (items[1] && items[1].state === 'ok') ? items[1] : ((items[2] && items[2].state === 'ok') ? items[2] : null);
		var anyPending = items.some(function(x) { return x.state === 'probing'; });

		var verdictCls = 'is-muted', verdictTitle = en ? 'Probing exit routes...' : '正在并行探测各路出口...';
		var verdictSub = en ? 'Comparing domestic direct vs global exit against router WAN IP' : '正在将浏览器测得的国内外出口 IP 与路由器 WAN 口比对';
		if (cnItem && intlItem) {
			var sameCnIntl = cnItem.ip && intlItem.ip && cnItem.ip === intlItem.ip;
			var cnMatchesWan = !!(wanIp && cnItem.ip && (cnItem.ip === wanIp || cnItem.ip.split('.').slice(0, 3).join('.') === wanIp.split('.').slice(0, 3).join('.')));
			if (!sameCnIntl) {
				verdictCls = 'is-ok';
				verdictTitle = en ? 'Split Routing Active' : '分流正常 · 国内直连 / 海外代理';
				verdictSub = (en ? 'CN ' : '国内 ') + cnItem.ip + (cnItem.asn ? (' (' + cnItem.asn + ')') : '') + ' · ' + (en ? 'Global ' : '海外 ') + intlItem.ip + (intlItem.asn ? (' (' + intlItem.asn + ')') : '');
			} else if (cnMatchesWan) {
				verdictCls = 'is-muted';
				verdictTitle = en ? 'Direct-Only Exit' : '全直连模式（国内与海外同出口）';
				verdictSub = (en ? 'All probes exited via WAN ' : '所有探测均走宽带出口 ') + cnItem.ip + (cnItem.asn ? (' (' + cnItem.asn + ')') : '');
			} else {
				verdictCls = 'is-warn';
				verdictTitle = en ? 'Global Proxy Active' : '全局代理模式（国内探测亦走代理）';
				verdictSub = (en ? 'Both domestic and global exited via ' : '国内外探测均通过代理出口 ') + cnItem.ip + (cnItem.asn ? (' (' + cnItem.asn + ')') : '');
			}
		} else if (!anyPending) {
			verdictCls = 'is-warn';
			verdictTitle = en ? 'Partial Probe Result' : '部分出口探测未返回';
			verdictSub = en ? 'Some endpoints timed out or were blocked by local rules' : '部分接口超时或被本地规则拦截，可点击重新检测';
		}

		var cardHtml = function(it) {
			var badge = it.group === 'cn' ? (en ? 'CN' : '国内') : (en ? 'Global' : '海外');
			var ipTxt = it.state === 'ok' ? it.ip : (it.state === 'probing' ? (en ? 'Probing...' : '探测中...') : (en ? 'Unavailable' : '探测失败'));
			var subTxt = it.state === 'ok' ? [it.loc, it.meta].filter(Boolean).join(' · ') : (it.state === 'err' ? (en ? 'Timeout or blocked' : '超时或不可达') : it.src);
			var msTxt = it.ms != null ? (it.ms + 'ms') : (it.state === 'err' ? (en ? 'Fail' : '失败') : '···');
			var msCls = it.state === 'ok' ? (it.ms < 300 ? 'is-ok' : (it.ms < 900 ? 'is-warn' : 'is-danger')) : (it.state === 'err' ? 'is-danger' : 'is-probing');
			var asnHtml = (it.state === 'ok' && it.asn) ? ('<span class="zora-sp-asn mono">' + esc(it.asn) + '</span>') : '';
			return '<div class="zora-sp-card">' +
				'<div class="zora-sp-card-head"><span class="zora-sp-card-lbl"><span class="zora-sp-tag is-' + it.group + '">' + esc(badge) + '</span><span>' + esc(en ? it.en : it.zh) + '</span></span><span class="zora-sp-card-src mono">' + esc(it.src) + ' · <span class="' + msCls + '">' + esc(msTxt) + '</span></span></div>' +
				'<div class="zora-sp-ip-row">' +
				(it.state === 'ok'
					? '<button type="button" class="zora-sp-ip mono tabular" data-copy-ip="' + esc(it.ip) + '" data-copy-lbl="' + esc(en ? it.en : it.zh) + '" title="' + esc(en ? 'Click to copy IP' : '点击复制 IP') + '">' + esc(ipTxt) + '</button>'
					: '<div class="zora-sp-ip is-muted mono tabular">' + esc(ipTxt) + '</div>') +
				asnHtml + '</div>' +
				'<div class="zora-sp-meta" title="' + esc(subTxt || '') + '">' + esc(subTxt || '--') + '</div></div>';
		};

		var wanAsnHtml = (st && st.wanAsn) ? ('<span class="zora-sp-asn mono">' + esc(st.wanAsn) + '</span>') : '';
		var routerCard = '<div class="zora-sp-card is-router">' +
			'<div class="zora-sp-card-head"><span class="zora-sp-card-lbl"><span class="zora-sp-tag is-wan">' + esc(wanDev) + '</span><span>' + esc(en ? 'Router WAN Interface' : '路由器广域网出口') + '</span></span><span class="zora-sp-card-src mono">' + esc(d.wan_up ? (en ? 'Online' : '在线') : (en ? 'Offline' : '离线')) + '</span></div>' +
			'<div class="zora-sp-ip-row">' +
				(wanIp ? '<button type="button" class="zora-sp-ip mono tabular" data-copy-ip="' + esc(wanIp) + '" data-copy-lbl="WAN IPv4">' + esc(wanIp) + '</button>' : '<span class="zora-sp-ip is-muted mono">--</span>') +
				wanAsnHtml +
				(wanIp6 ? '<button type="button" class="zora-wp-v6-pill" style="margin-left:auto;" data-copy-ip="' + esc(wanIp6) + '" data-copy-lbl="WAN IPv6" title="' + esc(wanIp6) + '">IPv6</button>' : '') +
			'</div>' +
			((st && st.wanOrg) ? ('<div class="zora-sp-meta" title="' + esc(st.wanOrg) + '">' + esc(st.wanOrg) + '</div>') : '') +
		'</div>';

		var self = this;
		var sitesSection = '<div class="zora-sp-sites-sec">' +
			'<div class="zora-sp-sec-head"><span>' + esc(en ? '8-Site Connectivity (Click tile to re-probe)' : '8 站点实时连通性（点击单格重测）') + '</span><button type="button" class="micro-pill" data-sp-reprobe-sites="1">' + esc(en ? 'Probe All' : '全部重测') + '</button></div>' +
			'<div class="zora-wp-sites is-drawer">' + WP_SITES.map(function(s) {
				return '<button type="button" class="zora-wp-site" id="zora-sp-site-' + s.id + '" data-wp-site="' + s.id + '" title="' + esc(self.siteTileTitle(s, en)) + '">' + self.buildSiteTileInner(s, en) + '</button>';
			}).join('') + '</div></div>';

		body.innerHTML =
			'<div class="zora-sp-verdict ' + verdictCls + '"><div class="zora-sp-verdict-title">' + esc(verdictTitle) + '</div><div class="zora-sp-verdict-sub mono tabular">' + esc(verdictSub) + '</div></div>' +
			routerCard +
			'<div class="zora-sp-grid">' + items.map(cardHtml).join('') + '</div>' +
			sitesSection;
	}
});
