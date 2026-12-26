'use strict';
'require baseclass';
'require zora.rpc as zrpc';
'require zora.i18n as zi18n';
'require zora.icons as zicons';

var esc = zrpc.esc;
var safeCall = zrpc.safeCall;
var fmtBytes = zrpc.fmtBytes;
var fmtUptime = zrpc.fmtUptime;
var fmtTime = zrpc.fmtTime;
var stripEmoji = zrpc.stripEmoji;
var toast = zrpc.toast;

var SVG_ARROW_RIGHT = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg>';
var SVG_REFRESH = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>';
var SVG_PLAY = '<svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"/></svg>';
var LIVE_DOT_HTML = '<span class="zora-live-btn-dot" aria-hidden="true"></span>';
var SVG_INACTIVE = '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><line x1="8.5" y1="8.5" x2="15.5" y2="15.5"/></svg>';
var SVG_PLUS = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>';
var SVG_SEARCH = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><line x1="20" y1="20" x2="16.65" y2="16.65"/></svg>';
var SVG_CLEAR = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';

function fmtClockShort(ts) {
	var n = Number(ts) || 0;
	if (!n) return '--:--';
	var d = new Date(n * 1000);
	var p = function(x) { return (x < 10 ? '0' : '') + x; };
	return p(d.getHours()) + ':' + p(d.getMinutes());
}

function fmtMsNum(v) {
	var n = Number(v);
	if (!isFinite(n)) return '--';
	return (Math.round(n * 10) / 10).toFixed(1).replace(/\.0$/, '');
}

function computeSeriesStats(arr) {
	if (!arr || !arr.length) return null;
	var sorted = arr.slice().sort(function(a, b) { return a - b; });
	var sum = 0;
	for (var i = 0; i < sorted.length; i++) sum += sorted[i];
	var p95Idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * 0.95) - 1));
	return {
		min: sorted[0],
		avg: sum / sorted.length,
		p95: sorted[p95Idx],
		max: sorted[sorted.length - 1],
		count: sorted.length
	};
}

function isIpOrCidr(s) {
	var v = String(s || '').trim();
	if (!/^\d{1,3}(\.\d{1,3}){3}(\/\d{1,2})?$/.test(v)) return false;
	var parts = v.split('/');
	var octets = parts[0].split('.');
	for (var i = 0; i < 4; i++) {
		var n = Number(octets[i]);
		if (isNaN(n) || n < 0 || n > 255) return false;
	}
	if (parts.length === 2) {
		var p = Number(parts[1]);
		if (isNaN(p) || p < 1 || p > 32) return false;
	}
	return true;
}

function safeHtmlPatch(box, sigKey, nextSig, htmlBuilder, scrollSelectors) {
	if (!box) return false;
	if (box[sigKey] === nextSig && box.childNodes.length > 0) return false;
	var savedTop = box.scrollTop || 0;
	var savedNested = [];
	if (Array.isArray(scrollSelectors)) {
		for (var i = 0; i < scrollSelectors.length; i++) {
			var sel = scrollSelectors[i];
			var el = box.querySelector(sel);
			if (el) savedNested.push([sel, el.scrollTop || 0, el.scrollLeft || 0]);
		}
	}
	box.innerHTML = typeof htmlBuilder === 'function' ? htmlBuilder() : String(htmlBuilder || '');
	box[sigKey] = nextSig;
	if (savedTop > 0) box.scrollTop = savedTop;
	for (var j = 0; j < savedNested.length; j++) {
		var target = box.querySelector(savedNested[j][0]);
		if (target) {
			if (savedNested[j][1] > 0) target.scrollTop = savedNested[j][1];
			if (savedNested[j][2] > 0) target.scrollLeft = savedNested[j][2];
		}
	}
	return true;
}

return baseclass.extend({
	create: function(ov) {
		var inst = Object.create(this);
		inst.ov = ov;
		inst.data = {};
		inst.flowsMode = 'all';
		inst.flowsFrozen = false;
		inst.dnsTab = 'samples';
		inst.dnsRange = '24h';
		inst.dnsHitsView = 'top';
		inst.dnsFrozen = false;
		inst._dnsLiveTimer = null;
		inst._dnsInFlight = false;
		inst.editingGroupId = null;
		inst._flowsSeq = 0;
		inst._classifyTarget = null;
		inst._adDryOpen = false;
		inst._adDryPending = false;
		inst._adDryDismissed = false;
		inst._adDryTimers = [];
		inst.groupDrawerEl = null;
		inst.classifyModalEl = null;
		return inst;
	},

	mountOverlays: function() {
		this.mountGroupDrawer();
		this.mountClassifyModal();
	},

	closeAllOverlays: function(alsoScrim) {
		if (this.groupDrawerEl) this.groupDrawerEl.classList.remove('is-open');
		if (this.classifyModalEl) this.classifyModalEl.classList.remove('is-open');
		if (alsoScrim) {
			var scrim = document.getElementById('zora-scrim');
			if (scrim) scrim.classList.remove('is-open');
			document.body.classList.remove('zora-overlay-lock');
		}
	},

	ingestSnapshot: function(snap) {
		if (!snap || typeof snap !== 'object') return;
		var mods = snap.modules || {};
		var self = this;
		Object.keys(mods).forEach(function(k) {
			if (k === 'live_flows' && self.flowsFrozen) return;
			if (k === 'live_flows' && self.flowsMode !== 'all') return;
			if (k === 'dns_radar' && self.dnsFrozen) return;
			if (k === 'dns_radar' && self.dnsRange && self.dnsRange !== '24h') return;
			self.data[k] = mods[k];
		});
		if (mods.live_flows && this.flowsMode !== 'all' && !this.flowsFrozen && this.ov.isWidgetVisible('live_flows')) {
			this.refreshLiveFlows(true, false);
		}
		if (mods.dns_radar && this.dnsRange && this.dnsRange !== '24h' && !this.dnsFrozen && this.ov.isWidgetVisible('dns_radar')) {
			this.refreshDnsRadar(true);
		}
	},

	buildShell: function(cfg, meta) {
		var self = this;
		var id = cfg.id;
		var en = zi18n.isEn();
		meta = meta || {};

		if (id === 'wan_pulse') {
			var refBtn = E('button', {
				'type': 'button',
				'class': 'micro-pill zora-icon-pill',
				'id': 'zora-wp-refresh',
				'title': en ? 'Probe WAN latency' : '探测 WAN 延迟',
				'aria-label': en ? 'Refresh latency' : '刷新延迟',
				'click': function() { self.refreshWanPulse(refBtn); }
			});
			refBtn.innerHTML = SVG_REFRESH;

			return E('div', { 'class': 'bento-inner' }, [
				E('div', { 'class': 'card-head' }, [
					E('div', { 'class': 'card-head-left' }, [
						E('h2', { 'class': 'card-title' }, meta.title || zi18n.t('card.wan_pulse.title'))
					]),
					E('div', { 'class': 'card-head-right' }, [
						E('span', { 'class': 'zora-card-status tabular', 'id': 'zora-wp-status' }, zi18n.t('common.probing')),
						refBtn
					])
				]),
				E('div', { 'class': 'bento-body', 'id': 'zora-wp-body' })
			]);
		}

		if (id === 'autodirect') {
			return E('div', { 'class': 'bento-inner' }, [
				E('div', { 'class': 'card-head' }, [
					E('div', { 'class': 'card-head-left' }, [
						E('h2', { 'class': 'card-title' }, meta.title || zi18n.t('card.autodirect.title')),
						E('span', { 'class': 'badge-pill', 'id': 'zora-ad-mode' }, zi18n.t('common.probing'))
					]),
					E('div', { 'class': 'card-head-right' }, [
						E('button', {
							'type': 'button',
							'class': 'micro-pill',
							'id': 'zora-ad-toggle',
							'data-ad-toggle': '1',
							'aria-pressed': 'false',
							'click': function(ev) { self.handleAutoDirectToggle(ev.currentTarget); }
						}, en ? 'Auto: Off' : '自动巡检: 关'),
						E('button', {
							'type': 'button',
							'class': 'micro-pill',
							'id': 'zora-ad-dryrun',
							'data-ad-dry': '1',
							'click': function(ev) { self.handleAutoDirectDryRun(ev.currentTarget); }
						}, en ? 'Dry Run' : '试运行')
					])
				]),
				E('div', { 'class': 'bento-body', 'id': 'zora-ad-body' })
			]);
		}

		if (id === 'live_flows') {
			var lfTip = self.flowsFrozen
				? (en ? 'Paused — click to resume live updates' : '已暂停，点击恢复实时刷新')
				: (en ? 'Click to pause live updates' : '点击暂停实时刷新');
			var freezeBtn = E('button', {
				'type': 'button',
				'class': 'micro-pill ' + (self.flowsFrozen ? 'is-paused' : 'is-live'),
				'id': 'zora-lf-freeze',
				'title': lfTip,
				'aria-label': lfTip,
				'aria-pressed': self.flowsFrozen ? 'true' : 'false',
				'click': function() {
					var isEn = zi18n.isEn();
					self.flowsFrozen = !self.flowsFrozen;
					self.updateLiveFlowsHeader();
					if (!self.flowsFrozen) self.refreshLiveFlows(false, true);
					toast(self.flowsFrozen
						? (isEn ? 'Live flows paused' : '实时流已暂停')
						: (isEn ? 'Live flows resumed' : '实时流已恢复'));
				}
			});
			freezeBtn.innerHTML = self.flowsFrozen
				? (SVG_PLAY + '<span>' + (en ? 'Paused' : '已暂停') + '</span>')
				: (LIVE_DOT_HTML + '<span>' + (en ? 'Live' : '实时') + '</span>');
			freezeBtn._lfFreezeSig = (self.flowsFrozen ? '1' : '0') + '|' + zi18n.getLang();

			var lfRefBtn = E('button', {
				'type': 'button',
				'class': 'micro-pill zora-icon-pill',
				'id': 'zora-lf-refresh',
				'title': en ? 'Refresh flows' : '刷新连接',
				'aria-label': en ? 'Refresh flows' : '刷新连接',
				'click': function() { self.refreshLiveFlows(false, true, lfRefBtn); }
			});
			lfRefBtn.innerHTML = SVG_REFRESH;

			return E('div', { 'class': 'bento-inner' }, [
				E('div', { 'class': 'card-head' }, [
					E('div', { 'class': 'card-head-left' }, [
						E('h2', { 'class': 'card-title' }, meta.title || zi18n.t('card.live_flows.title')),
						E('span', { 'class': 'badge-pill is-accent', 'id': 'zora-lf-mode' }, '4-Way')
					]),
					E('div', { 'class': 'card-head-right' }, [
						E('div', { 'class': 'seg-control zora-mini-seg', 'id': 'zora-lf-filters' }, [
							{ k: 'all',    l: en ? 'All' : '全部' },
							{ k: 'proxy',  l: en ? 'Proxy' : '代理' },
							{ k: 'direct', l: en ? 'Direct' : '直连' },
							{ k: 'final',  l: 'Final' }
						].map(function(o) {
							return E('button', {
								'type': 'button',
								'class': 'seg-btn' + (self.flowsMode === o.k ? ' is-active' : ''),
								'data-lf-filter': o.k,
								'click': function() {
									self.flowsMode = o.k;
									self.updateLiveFlowsHeader();
									self.refreshLiveFlows(false, true);
								}
							}, o.l);
						})),
						freezeBtn,
						lfRefBtn
					])
				]),
				E('div', { 'class': 'bento-body', 'id': 'zora-lf-body' })
			]);
		}

		if (id === 'dns_radar') {
			var drTip = self.dnsFrozen
				? (en ? 'Paused — click to resume live updates' : '已暂停，点击恢复实时刷新')
				: (en ? 'Click to pause live updates' : '点击暂停实时刷新');
			var drFreezeBtn = E('button', {
				'type': 'button',
				'class': 'micro-pill ' + (self.dnsFrozen ? 'is-paused' : 'is-live'),
				'id': 'zora-dr-freeze',
				'style': self.dnsTab === 'hits' ? '' : 'display:none;',
				'title': drTip,
				'aria-label': drTip,
				'aria-pressed': self.dnsFrozen ? 'true' : 'false',
				'click': function() {
					var isEn = zi18n.isEn();
					self.dnsFrozen = !self.dnsFrozen;
					self.updateDnsRadarHeader();
					self.syncDnsLiveTimer();
					if (!self.dnsFrozen) self.refreshDnsRadar(false);
					toast(self.dnsFrozen
						? (isEn ? 'Blocked hits live updates paused' : '拦截命中实时刷新已暂停')
						: (isEn ? 'Blocked hits live updates resumed' : '拦截命中实时刷新已恢复'));
				}
			});
			drFreezeBtn.innerHTML = self.dnsFrozen
				? (SVG_PLAY + '<span>' + (en ? 'Paused' : '已暂停') + '</span>')
				: (LIVE_DOT_HTML + '<span>' + (en ? 'Live' : '实时') + '</span>');
			drFreezeBtn._drFreezeSig = (self.dnsFrozen ? '1' : '0') + '|' + zi18n.getLang();

			var drRefBtn = E('button', {
				'type': 'button',
				'class': 'micro-pill zora-icon-pill',
				'id': 'zora-dr-refresh',
				'style': self.dnsTab === 'hits' ? '' : 'display:none;',
				'title': en ? 'Refresh DNS hits' : '立即刷新拦截记录',
				'aria-label': en ? 'Refresh DNS hits' : '立即刷新拦截记录',
				'click': function() { self.refreshDnsRadar(false, drRefBtn); }
			});
			drRefBtn.innerHTML = SVG_REFRESH;

			return E('div', { 'class': 'bento-inner' }, [
				E('div', { 'class': 'card-head' }, [
					E('div', { 'class': 'card-head-left' }, [
						E('h2', { 'class': 'card-title' }, meta.title || zi18n.t('card.dns_radar.title'))
					]),
					E('div', { 'class': 'card-head-right' }, [
						E('div', { 'class': 'seg-control zora-mini-seg', 'id': 'zora-dr-tabs' }, [
							{ k: 'samples', l: en ? 'DNS Samples' : '学习样本' },
							{ k: 'hits',    l: en ? 'Blocked Hits' : '拦截排行' }
						].map(function(o) {
							return E('button', {
								'type': 'button',
								'class': 'seg-btn' + (self.dnsTab === o.k ? ' is-active' : ''),
								'data-dr-tab': o.k,
								'click': function() {
									self.dnsTab = o.k;
									self.updateDnsRadarHeader();
									self.updateDnsRadar();
									self.syncDnsLiveTimer();
									if (o.k === 'hits' && !self.dnsFrozen) self.refreshDnsRadar(true);
								}
							}, o.l);
						})),
						drFreezeBtn,
						drRefBtn
					])
				]),
				E('div', { 'class': 'bento-body', 'id': 'zora-dr-body' })
			]);
		}

		if (id === 'groups_curfew') {
			var addBtn = E('button', {
				'type': 'button',
				'class': 'micro-pill is-live',
				'id': 'zora-gc-add-btn',
				'click': function() { self.openGroupDrawer(null); }
			});
			addBtn.innerHTML = SVG_PLUS + '<span>' + (en ? 'New Group' : '新建分组') + '</span>';
			addBtn._gcLang = zi18n.getLang();

			return E('div', { 'class': 'bento-inner' }, [
				E('div', { 'class': 'card-head' }, [
					E('div', { 'class': 'card-head-left' }, [
						E('h2', { 'class': 'card-title' }, meta.title || zi18n.t('card.groups_curfew.title'))
					]),
					E('div', { 'class': 'card-head-right' }, [
						addBtn
					])
				]),
				E('div', { 'class': 'bento-body', 'id': 'zora-gc-body' })
			]);
		}

		return null;
	},

	updateAll: function() {
		var ov = this.ov;
		if (ov.isWidgetVisible('wan_pulse')) this.updateWanPulse();
		if (ov.isWidgetVisible('autodirect')) this.updateAutoDirect();
		if (ov.isWidgetVisible('live_flows')) this.updateLiveFlows();
		if (ov.isWidgetVisible('dns_radar')) this.updateDnsRadar();
		if (ov.isWidgetVisible('groups_curfew')) this.updateGroupsCurfew();
	},

	updateWidget: function(id) {
		if (id === 'wan_pulse') this.updateWanPulse();
		else if (id === 'autodirect') this.updateAutoDirect();
		else if (id === 'live_flows') this.updateLiveFlows();
		else if (id === 'dns_radar') this.updateDnsRadar();
		else if (id === 'groups_curfew') this.updateGroupsCurfew();
	},

	renderInactiveCard: function(widgetId, title, reason) {
		var en = zi18n.isEn();
		return '<div class="zora-inactive-card">' +
			'<div class="zora-inactive-icon">' + SVG_INACTIVE + '</div>' +
			'<div class="zora-inactive-title">' + esc(title || (en ? 'Module Inactive' : '模块未激活')) + '</div>' +
			'<div class="zora-inactive-reason">' + esc(reason || (en ? 'Dependent service not running' : '依赖服务未运行')) + '</div>' +
			'<button type="button" class="btn-ghost" data-hide-widget="' + esc(widgetId) + '">' + (en ? 'Hide Card' : '隐藏此卡片') + '</button>' +
		'</div>';
	},

	bindHideButtons: function(box) {
		var self = this;
		if (!box) return;
		box.querySelectorAll('[data-hide-widget]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				self.ov.toggleWidgetVisibility(btn.getAttribute('data-hide-widget'), false);
			});
		});
	},

	/* ======================================================================
	   1. WAN LATENCY
	   ====================================================================== */
	refreshWanPulse: function(btn) {
		var self = this;
		var startTs = Date.now();
		if (btn) {
			btn.disabled = true;
			btn.classList.add('is-spinning');
		}
		safeCall(zrpc.callWanPulse()).then(function(res) {
			if (res && res.success !== false) {
				self.data.wan_pulse = res;
				self.updateWanPulse();
				toast(zi18n.isEn() ? 'WAN latency refreshed' : 'WAN 延迟已刷新', 'ok');
			}
		}).finally(function() {
			if (!btn) return;
			var reduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
			var wait = reduced ? 0 : Math.max(0, 350 - (Date.now() - startTs));
			if (wait > 0) {
				setTimeout(function() {
					btn.classList.remove('is-spinning');
					btn.disabled = false;
				}, wait);
			} else {
				btn.classList.remove('is-spinning');
				btn.disabled = false;
			}
		});
	},

	updateWanPulse: function() {
		var ov = this.ov;
		var box = ov.byId('zora-wp-body');
		if (!box) return;
		var lang = zi18n.getLang();
		var en = (lang === 'en');

		var refBtn = ov.byId('zora-wp-refresh');
		if (refBtn && refBtn._wpLang !== lang) {
			refBtn.title = en ? 'Probe WAN latency' : '探测 WAN 延迟';
			refBtn.setAttribute('aria-label', en ? 'Refresh latency' : '刷新延迟');
			refBtn._wpLang = lang;
		}

		var d = this.data.wan_pulse;
		if (!d) {
			safeHtmlPatch(box, '_wpSig', 'loading:' + lang, function() {
				return '<div class="clients-empty">' + esc(zi18n.t('common.loading')) + '</div>';
			});
			return;
		}

		var statusEl = ov.byId('zora-wp-status');
		var latest = d.latest || {};
		var samples = Array.isArray(d.samples) ? d.samples : [];
		if (!latest.ts && samples.length) latest = samples[samples.length - 1] || {};
		var ipChanges = Array.isArray(d.ip_changes) ? d.ip_changes : [];
		var uptimeDisp = fmtUptime(d.wan_uptime || 0);

		if (statusEl) {
			var statusSig = (d.wan_up ? '1' : '0') + '|' + uptimeDisp + '|' + lang;
			if (statusEl._wpStatusSig !== statusSig || !statusEl.childNodes.length) {
				statusEl.className = 'zora-card-status tabular';
				statusEl.style.color = d.wan_up ? 'var(--ok)' : 'var(--danger)';
				var statusTxt = d.wan_up
					? ((en ? 'Online · Up ' : '在线 · ') + uptimeDisp)
					: zi18n.t('common.offline');
				statusEl.innerHTML = '<span class="zora-status-dot"></span><span>' + esc(statusTxt) + '</span>';
				statusEl._wpStatusSig = statusSig;
			}
		}

		var lastChgTs = ipChanges.length ? (ipChanges[ipChanges.length - 1].ts || 0) : 0;
		var wanSig = [
			lang,
			d.wan_up ? 1 : 0,
			uptimeDisp,
			latest.ts || 0,
			latest.cn_ms != null ? latest.cn_ms : '',
			latest.cn_loss || 0,
			latest.dns_ms != null ? latest.dns_ms : '',
			latest.proxy_ms != null ? latest.proxy_ms : '',
			latest.q11_drops || 0,
			d.loss_pct != null ? d.loss_pct : '',
			d.jitter_ms != null ? d.jitter_ms : '',
			d.proxy_active ? 1 : 0,
			d.proxy_label || '',
			d.qosmate ? 1 : 0,
			d.wan_dev || '',
			d.wan_ip || '',
			d.wan_ip6 || '',
			samples.length,
			samples.length ? (samples[0].ts || 0) : 0,
			samples.length ? (samples[samples.length - 1].ts || 0) : 0,
			ipChanges.length,
			lastChgTs
		].join('|');

		var self = this;
		safeHtmlPatch(box, '_wpSig', wanSig, function() {
			var cnVal = (latest.cn_ms != null) ? (fmtMsNum(latest.cn_ms) + ' ms') : (latest.cn_loss === 1 ? (en ? 'Timeout' : '超时') : '--');
			var dnsVal = (latest.dns_ms != null) ? (fmtMsNum(latest.dns_ms) + ' ms') : '--';
			var prxVal = d.proxy_active
				? ((latest.proxy_ms != null) ? (fmtMsNum(latest.proxy_ms) + ' ms') : (en ? 'Pending' : '待采样'))
				: (en ? 'Disabled' : '未启用');
			var prxSub = d.proxy_active
				? (d.proxy_label || (en ? 'Proxy Engine' : '代理引擎'))
				: (en ? 'No proxy engine' : '未检测到代理');
			var lossNum = (d.loss_pct != null && isFinite(Number(d.loss_pct))) ? Number(d.loss_pct) : 0;
			var lossStr = fmtMsNum(lossNum) + '%';

			var cnVals = [];
			var dnsVals = [];
			var proxyVals = [];
			var peakJitter = null;
			var prevCn = null;
			var firstQ11 = null;
			var lastQ11 = null;
			samples.forEach(function(s) {
				if (s.cn_loss !== 1 && s.cn_ms != null) {
					var cur = Number(s.cn_ms);
					if (isFinite(cur)) {
						cnVals.push(cur);
						if (prevCn != null) {
							var diff = Math.abs(cur - prevCn);
							if (peakJitter == null || diff > peakJitter) peakJitter = diff;
						}
						prevCn = cur;
					}
				} else {
					prevCn = null;
				}
				if (s.dns_ms != null) {
					var dv = Number(s.dns_ms);
					if (isFinite(dv)) dnsVals.push(dv);
				}
				if (d.proxy_active && s.proxy_ms != null) {
					var pv = Number(s.proxy_ms);
					if (isFinite(pv)) proxyVals.push(pv);
				}
				if (s.q11_drops != null) {
					var qv = Number(s.q11_drops);
					if (isFinite(qv)) {
						if (firstQ11 == null) firstQ11 = qv;
						lastQ11 = qv;
					}
				}
			});

			var cnStats = computeSeriesStats(cnVals);
			var dnsStats = computeSeriesStats(dnsVals);
			var proxyStats = d.proxy_active ? computeSeriesStats(proxyVals) : null;
			var deltaDrops = (firstQ11 != null && lastQ11 != null) ? Math.max(0, lastQ11 - firstQ11) : 0;

			var peakJitterStr = peakJitter != null ? (fmtMsNum(peakJitter) + 'ms') : '--';
			var lossSub = d.qosmate
				? (en ? (Number(latest.q11_drops || 0) + ' drops · Peak ' + peakJitterStr) : (Number(latest.q11_drops || 0) + ' 丢包 · 峰 ' + peakJitterStr))
				: (en ? ('Peak ' + peakJitterStr) : ('峰抖 ' + peakJitterStr));
			var jitterNum = (d.jitter_ms != null && isFinite(Number(d.jitter_ms))) ? Number(d.jitter_ms) : null;
			var jitterSub = (en ? 'Jitter ' : '抖动 ') + (jitterNum != null ? (fmtMsNum(jitterNum) + 'ms') : '--');

			var firstTs = samples.length ? Number(samples[0].ts || 0) : 0;
			var lastTs = samples.length ? Number(samples[samples.length - 1].ts || 0) : 0;
			var spanSec = (firstTs && lastTs && lastTs > firstTs) ? (lastTs - firstTs) : 0;
			var spanStr = spanSec >= 60
				? ('~' + Math.max(1, Math.round(spanSec / 60)) + 'm')
				: (spanSec > 0 ? (spanSec + 's') : (samples.length ? (samples.length + '×') : '--'));

			var gradeKey = 'wp.grade_stable';
			var gradeCls = 'is-ok';
			if (!d.wan_up || lossNum >= 5 || (cnStats && cnStats.p95 >= 180) || (jitterNum != null && jitterNum >= 25)) {
				gradeKey = 'wp.grade_degraded';
				gradeCls = 'is-danger';
			} else if (lossNum > 0 || (jitterNum != null && jitterNum >= 8) || (peakJitter != null && peakJitter >= 20) || deltaDrops > 0) {
				gradeKey = 'wp.grade_jitter';
				gradeCls = 'is-warn';
			}

			var cnDistVal = cnStats
				? (fmtMsNum(cnStats.min) + ' / ' + fmtMsNum(cnStats.avg) + ' / ' + fmtMsNum(cnStats.p95) + ' ms')
				: '--';
			var dnsDistVal = dnsStats
				? (fmtMsNum(dnsStats.avg) + ' / ' + fmtMsNum(dnsStats.max) + ' ms')
				: '--';
			var hasProxyDist = !!(d.proxy_active && proxyStats);
			var thirdLbl = hasProxyDist ? zi18n.t('wp.dist_proxy') : zi18n.t('wp.dist_drops');
			var thirdVal = hasProxyDist
				? (fmtMsNum(proxyStats.avg) + ' / ' + fmtMsNum(proxyStats.max) + ' ms')
				: ('+' + deltaDrops);
			var thirdValCls = (!hasProxyDist && deltaDrops > 0) ? ' is-warn' : '';
			var thirdTitle = hasProxyDist
				? ((d.proxy_label || zi18n.t('wp.leg_proxy')) + ' · ' + thirdVal + (d.qosmate ? (' · 1:11 Δ+' + deltaDrops) : ''))
				: (zi18n.t('wp.dist_drops') + ': +' + deltaDrops + ' (' + spanStr + ')');

			var distHtml =
				'<div class="zora-wp-dist tabular">' +
					'<div class="zora-wp-dist-cell" title="' + esc('223.5.5.5 · ' + zi18n.t('wp.dist_cn_stat') + ': ' + cnDistVal) + '">' +
						'<div class="zora-wp-dist-head">' +
							'<span class="zora-wp-dist-lbl">' + esc(zi18n.t('wp.dist_cn')) + '</span>' +
							'<span class="zora-wp-dist-meta">' + esc(zi18n.t('wp.dist_cn_stat')) + '</span>' +
						'</div>' +
						'<div class="zora-wp-dist-val">' + esc(cnDistVal) + '</div>' +
					'</div>' +
					'<div class="zora-wp-dist-cell" title="' + esc('127.0.0.1:53 · ' + spanStr + ' · ' + dnsDistVal) + '">' +
						'<div class="zora-wp-dist-head">' +
							'<span class="zora-wp-dist-lbl">' + esc(zi18n.t('wp.dist_dns')) + '</span>' +
							'<span class="zora-wp-dist-meta mono">' + esc(spanStr) + '</span>' +
						'</div>' +
						'<div class="zora-wp-dist-val">' + esc(dnsDistVal) + '</div>' +
					'</div>' +
					'<div class="zora-wp-dist-cell" title="' + esc(thirdTitle) + '">' +
						'<div class="zora-wp-dist-head">' +
							'<span class="zora-wp-dist-lbl">' + esc(thirdLbl) + '</span>' +
							'<span class="zora-wp-grade ' + gradeCls + '">' + esc(zi18n.t(gradeKey)) + '</span>' +
						'</div>' +
						'<div class="zora-wp-dist-val' + thirdValCls + '">' + esc(thirdVal) + '</div>' +
					'</div>' +
				'</div>';

			var wanDev = String(d.wan_dev || '').trim() || 'wan';
			var wanIp = String(d.wan_ip || '').trim();
			var wanIp6 = String(d.wan_ip6 || '').trim();
			var chgHtml = '';
			if (ipChanges.length > 0) {
				var lastChg = ipChanges[ipChanges.length - 1] || {};
				var chgKind = String(lastChg.kind || 'ipv4').toLowerCase() === 'ipv6' ? 'IPv6' : 'IPv4';
				var chgTime = fmtClockShort(lastChg.ts);
				var chgOld = String(lastChg.old_ip || '').trim();
				var chgNew = String(lastChg.new_ip || '').trim();
				var chgDiff = chgOld ? (chgOld + ' -> ' + chgNew) : ('(init) -> ' + chgNew);
				var chgTitle = chgKind + ' ' + chgDiff + (lastChg.ts ? (' · ' + fmtTime(lastChg.ts)) : '');
				chgHtml =
					'<span class="zora-wp-chg" title="' + esc(chgTitle) + '">' +
						'<span class="zora-wp-chg-dot" aria-hidden="true"></span>' +
						'<span class="tabular">' + esc(zi18n.t('wp.ip_rotated', { kind: chgKind, time: chgTime })) + '</span>' +
						'<span class="zora-wp-chg-cnt tabular">' + esc(String(ipChanges.length)) + '</span>' +
					'</span>';
			} else {
				chgHtml =
					'<span class="zora-wp-nochg">' +
						'<span class="zora-wp-ok-dot" aria-hidden="true"></span>' +
						'<span>' + esc(zi18n.t('wp.no_ip_changes')) + '</span>' +
					'</span>';
			}

			var wanBarHtml =
				'<div class="zora-wp-wanbar">' +
					'<div class="zora-wp-wanbar-left">' +
						'<span class="zora-wp-dev-pill mono">' + esc(wanDev) + '</span>' +
						'<span class="zora-wp-ip mono tabular" title="' + esc(wanIp || '--') + '">' + esc(wanIp || '--') + '</span>' +
						(wanIp6 ? ('<span class="zora-wp-v6-pill mono" title="' + esc('IPv6: ' + wanIp6) + '">IPv6</span>') : '') +
					'</div>' +
					'<div class="zora-wp-wanbar-right">' + chgHtml + '</div>' +
				'</div>';

			var chartHtml = self.buildWanSparklineHtml(samples, {
				proxyActive: !!d.proxy_active,
				cnAvg: cnStats ? cnStats.avg : null
			});

			return '<div class="zora-wp-kpis tabular">' +
				'<div class="zora-wp-kpi" title="' + esc('223.5.5.5 · ' + jitterSub) + '">' +
					'<span class="zora-kpi-lbl">' + (en ? 'WAN Ping' : '宽带延迟') + '</span>' +
					'<span class="zora-kpi-val">' + esc(cnVal) + '</span>' +
					'<span class="zora-kpi-sub" title="' + esc('223.5.5.5 · ' + jitterSub) + '">' + esc(jitterSub) + '</span>' +
				'</div>' +
				'<div class="zora-wp-kpi">' +
					'<span class="zora-kpi-lbl">' + (en ? 'DNS Latency' : 'DNS 耗时') + '</span>' +
					'<span class="zora-kpi-val">' + esc(dnsVal) + '</span>' +
					'<span class="zora-kpi-sub mono">127.0.0.1:53</span>' +
				'</div>' +
				'<div class="zora-wp-kpi">' +
					'<span class="zora-kpi-lbl">' + (en ? 'Proxy Resolve' : '代理解析') + '</span>' +
					'<span class="zora-kpi-val' + (d.proxy_active ? '' : ' is-muted') + '">' + esc(prxVal) + '</span>' +
					'<span class="zora-kpi-sub" title="' + esc(prxSub) + '">' + esc(prxSub) + '</span>' +
				'</div>' +
				'<div class="zora-wp-kpi">' +
					'<span class="zora-kpi-lbl">' + (d.qosmate ? (en ? 'Loss & QoS 1:11' : '丢包与 QoS') : (en ? 'Loss & Jitter' : '丢包与峰抖')) + '</span>' +
					'<span class="zora-kpi-val">' + esc(lossStr) + '</span>' +
					'<span class="zora-kpi-sub" title="' + esc(lossSub) + '">' + esc(lossSub) + '</span>' +
				'</div>' +
			'</div>' +
			chartHtml +
			distHtml +
			wanBarHtml;
		});
	},

	buildWanSparklineHtml: function(samples, opts) {
		var en = zi18n.isEn();
		opts = opts || {};
		var proxyActive = !!opts.proxyActive;
		var cnAvg = (opts.cnAvg != null && isFinite(Number(opts.cnAvg))) ? Number(opts.cnAvg) : null;

		if (!samples.length) {
			return '<div class="clients-empty" style="margin-top:8px;">' + (en ? 'No latency samples' : '暂无延迟采样') + '</div>';
		}

		var validCn = [];
		var maxAll = 20;
		samples.forEach(function(s) {
			if (s.cn_loss !== 1 && s.cn_ms != null) {
				var cv = Number(s.cn_ms);
				if (isFinite(cv)) {
					validCn.push(cv);
					if (cv > maxAll) maxAll = cv;
				}
			}
			if (s.dns_ms != null) {
				var dv = Number(s.dns_ms);
				if (isFinite(dv) && dv > maxAll) maxAll = dv;
			}
			if (proxyActive && s.proxy_ms != null) {
				var pv = Number(s.proxy_ms);
				if (isFinite(pv) && pv > maxAll) maxAll = pv;
			}
		});

		var yMin = 0;
		var yMax = Math.ceil(maxAll * 1.15);
		if (validCn.length >= 2) {
			var minVal = Math.min.apply(null, validCn);
			var maxVal = Math.max.apply(null, validCn);
			if (minVal > 15 && (maxVal - minVal) < maxVal * 0.4 && maxAll <= maxVal * 1.1) {
				yMin = Math.max(0, Math.floor(minVal * 0.72));
				yMax = Math.ceil(maxVal * 1.18);
			}
		}
		if (yMax <= yMin) yMax = yMin + 10;
		var yMid = Math.round((yMin + yMax) / 2);

		var W = 320;
		var H = 90;
		var n = samples.length;
		var xOf = function(i) {
			if (n <= 1) return W / 2;
			return (i / (n - 1)) * W;
		};
		var yOf = function(ms) {
			var ratio = Math.max(0, Math.min(1, (Number(ms) - yMin) / (yMax - yMin)));
			return H - 4 - ratio * (H - 10);
		};

		var cnPts = [];
		var dnsPts = [];
		var proxyPts = [];
		var lossLines = [];
		var cnAreaPath = '';
		var cnAreaStartX = null;
		var cnAreaLastX = null;
		var lastCnX = null;
		var lastCnY = null;

		samples.forEach(function(s, i) {
			var x = xOf(i);
			if (s.cn_loss === 1 || s.cn_ms == null) {
				lossLines.push('<line x1="' + x.toFixed(1) + '" y1="4" x2="' + x.toFixed(1) + '" y2="' + (H - 2) + '" stroke="var(--danger)" stroke-width="1.8" vector-effect="non-scaling-stroke" opacity="0.78"/>');
			} else {
				var y = yOf(s.cn_ms);
				cnPts.push(x.toFixed(1) + ',' + y.toFixed(1));
				lastCnX = x;
				lastCnY = y;
				if (cnAreaStartX === null) {
					cnAreaStartX = x;
					cnAreaPath = 'M' + x.toFixed(1) + ',' + (H - 2) + ' L' + x.toFixed(1) + ',' + y.toFixed(1);
				} else {
					cnAreaPath += ' L' + x.toFixed(1) + ',' + y.toFixed(1);
				}
				cnAreaLastX = x;
			}
			if (s.dns_ms != null && isFinite(Number(s.dns_ms))) {
				dnsPts.push(x.toFixed(1) + ',' + yOf(s.dns_ms).toFixed(1));
			}
			if (proxyActive && s.proxy_ms != null && isFinite(Number(s.proxy_ms))) {
				proxyPts.push(x.toFixed(1) + ',' + yOf(s.proxy_ms).toFixed(1));
			}
		});

		if (cnAreaPath && cnAreaLastX !== null && cnAreaStartX !== null) {
			cnAreaPath += ' L' + cnAreaLastX.toFixed(1) + ',' + (H - 2) + ' Z';
		}

		var avgGuideHtml = '';
		if (cnAvg != null && validCn.length >= 2) {
			var avgY = yOf(cnAvg);
			avgGuideHtml = '<line x1="0" y1="' + avgY.toFixed(1) + '" x2="' + W + '" y2="' + avgY.toFixed(1) + '" stroke="rgba(var(--accent-rgb), 0.25)" stroke-width="1.1" stroke-dasharray="4 3" vector-effect="non-scaling-stroke"><title>' + esc(zi18n.t('wp.avg_guide', { val: fmtMsNum(cnAvg) })) + '</title></line>';
		}

		var liveDotHtml = '';
		if (lastCnX !== null && lastCnY !== null) {
			var leftPct = Math.max(1.5, Math.min(100, (lastCnX / W) * 100));
			var topPct = Math.max(4, Math.min(96, (lastCnY / H) * 100));
			var latestLost = samples[n - 1] && (samples[n - 1].cn_loss === 1 || samples[n - 1].cn_ms == null);
			liveDotHtml = '<span class="zora-wan-live-dot' + (latestLost ? ' is-loss' : '') + '" style="left:' + leftPct.toFixed(2) + '%;top:' + topPct.toFixed(2) + '%;" aria-hidden="true"></span>';
		}

		var firstTs = samples[0] && samples[0].ts;
		var midTs = samples[Math.floor((n - 1) / 2)] && samples[Math.floor((n - 1) / 2)].ts;
		var lastTs = samples[n - 1] && samples[n - 1].ts;
		var hasProxySeries = proxyActive && proxyPts.length > 0;

		return '<div class="zora-wp-chart-wrap zora-wan-chart-box">' +
			'<div class="zora-wp-chart-head">' +
				'<div class="zora-wp-legend">' +
					'<span class="zora-wp-leg-item"><span class="cbd-dot" style="background:var(--accent)"></span>' + esc(zi18n.t('wp.leg_cn')) + '</span>' +
					'<span class="zora-wp-leg-item"><span class="cbd-dot" style="background:var(--ok)"></span>' + esc(zi18n.t('wp.leg_dns')) + '</span>' +
					(hasProxySeries ? '<span class="zora-wp-leg-item"><span class="zora-wp-leg-dash" aria-hidden="true"></span>' + esc(zi18n.t('wp.leg_proxy')) + '</span>' : '') +
					'<span class="zora-wp-leg-item"><span class="cbd-dot" style="background:var(--danger)"></span>' + esc(zi18n.t('wp.leg_loss')) + '</span>' +
				'</div>' +
				'<span class="mono zora-muted-note tabular">' + (en ? ('Last ' + n + ' samples') : ('近 ' + n + ' 次采样')) + '</span>' +
			'</div>' +
			'<div class="zora-wp-plot">' +
				'<div class="zora-wp-yaxis mono tabular"><span>' + yMax + 'ms</span><span>' + yMid + 'ms</span><span>' + yMin + 'ms</span></div>' +
				'<div class="zora-wp-svg-box">' +
					'<div class="zora-wp-svg-stage">' +
						'<svg class="zora-wp-svg" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" aria-hidden="true">' +
							'<defs><linearGradient id="zoraWanRttGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="var(--accent)" stop-opacity="0.26"/><stop offset="100%" stop-color="var(--accent)" stop-opacity="0"/></linearGradient></defs>' +
							'<line x1="0" y1="' + (H * 0.33).toFixed(1) + '" x2="' + W + '" y2="' + (H * 0.33).toFixed(1) + '" stroke="var(--hairline)" stroke-width="1" vector-effect="non-scaling-stroke"/>' +
							'<line x1="0" y1="' + (H * 0.67).toFixed(1) + '" x2="' + W + '" y2="' + (H * 0.67).toFixed(1) + '" stroke="var(--hairline)" stroke-width="1" vector-effect="non-scaling-stroke"/>' +
							avgGuideHtml +
							(cnAreaPath ? '<path d="' + cnAreaPath + '" fill="url(#zoraWanRttGrad)"/>' : '') +
							lossLines.join('') +
							(dnsPts.length > 1 ? '<polyline fill="none" stroke="var(--ok)" stroke-width="1.6" vector-effect="non-scaling-stroke" points="' + dnsPts.join(' ') + '"/>' : '') +
							(proxyActive && proxyPts.length > 1 ? '<polyline fill="none" stroke="var(--proxy-down)" stroke-width="1.4" stroke-dasharray="3 2.5" opacity="0.88" vector-effect="non-scaling-stroke" points="' + proxyPts.join(' ') + '"/>' : '') +
							(cnPts.length > 1 ? '<polyline fill="none" stroke="var(--accent)" stroke-width="2" vector-effect="non-scaling-stroke" points="' + cnPts.join(' ') + '"/>' : '') +
						'</svg>' +
						liveDotHtml +
					'</div>' +
					'<div class="zora-wp-xaxis mono tabular">' +
						'<span>' + esc(fmtClockShort(firstTs)) + '</span>' +
						'<span>' + esc(fmtClockShort(midTs)) + '</span>' +
						'<span>' + esc(fmtClockShort(lastTs)) + '</span>' +
					'</div>' +
				'</div>' +
			'</div>' +
		'</div>';
	},

	/* ======================================================================
	   2. AUTODIRECT & FINAL FALLBACK CONSOLE
	   ====================================================================== */
	handleAutoDirectToggle: function(btn) {
		var self = this;
		var en = zi18n.isEn();
		var d = this.data.autodirect || {};
		var next = !d.enabled;
		if (btn) btn.disabled = true;
		zrpc.callAutoDirectAct('set_enabled', next ? '1' : '0').then(function() {
			toast(next
				? (en ? 'AutoDirect daily patrol enabled' : '已开启每日自动巡检')
				: (en ? 'AutoDirect daily patrol disabled' : '已关闭每日自动巡检'), 'ok');
			return safeCall(zrpc.callAutoDirectView());
		}).then(function(res) {
			if (res && res.success !== false) {
				self.data.autodirect = res;
				self.updateAutoDirect();
			}
		}).catch(function(err) {
			toast((en ? 'Toggle failed: ' : '切换失败: ') + (err.message || ''), 'danger');
		}).finally(function() {
			if (btn) btn.disabled = false;
		});
	},

	handleAutoDirectDryRun: function(btn) {
		var self = this;
		var en = zi18n.isEn();
		if (Array.isArray(this._adDryTimers)) {
			this._adDryTimers.forEach(function(tid) { clearTimeout(tid); });
		}
		this._adDryTimers = [];
		this._adDryOpen = true;
		this._adDryPending = true;
		this._adDryDismissed = false;
		this.updateAutoDirect();

		if (btn) btn.disabled = true;
		zrpc.callAutoDirectAct('dry_run', '').then(function() {
			toast(en ? 'AutoDirect dry run triggered' : '已触发 AutoDirect 试运行', 'ok');
			var pollDry = function(isFinal) {
				safeCall(zrpc.callAutoDirectView()).then(function(res) {
					if (res && res.success !== false) {
						self.data.autodirect = res;
						var dr = res.dry_run || {};
						if (isFinal || (!dr.running && Array.isArray(dr.log) && dr.log.length > 0)) {
							self._adDryPending = false;
						}
						self.updateAutoDirect();
					}
				});
			};
			self._adDryTimers.push(setTimeout(function() { pollDry(false); }, 3000));
			self._adDryTimers.push(setTimeout(function() { pollDry(true); }, 8000));
		}).catch(function(err) {
			self._adDryPending = false;
			self.updateAutoDirect();
			toast((en ? 'Dry run failed: ' : '试运行失败: ') + (err.message || ''), 'danger');
		}).finally(function() {
			if (btn) btn.disabled = false;
		});
	},

	updateAutoDirect: function() {
		var ov = this.ov;
		var box = ov.byId('zora-ad-body');
		if (!box) return;
		var lang = zi18n.getLang();
		var en = (lang === 'en');
		var d = this.data.autodirect;

		var modeEl = ov.byId('zora-ad-mode');
		var toggleBtn = ov.byId('zora-ad-toggle');
		var dryBtn = ov.byId('zora-ad-dryrun');

		if (!d) {
			safeHtmlPatch(box, '_adSig', 'loading:' + lang, function() {
				return '<div class="clients-empty">' + esc(zi18n.t('common.loading')) + '</div>';
			});
			return;
		}

		if (modeEl) {
			var nextModeCls = !d.available ? 'badge-pill is-warn' : (d.writable ? 'badge-pill is-ok' : 'badge-pill is-warn');
			var nextModeTxt = !d.available
				? (en ? 'Disabled' : '未启用')
				: (d.writable ? (en ? 'Honk · Writable' : 'Honk · 可写') : (en ? 'Read-only · OpenClash/sing-box' : '只读 · OpenClash/sing-box'));
			if (modeEl.className !== nextModeCls) modeEl.className = nextModeCls;
			if (modeEl.textContent !== nextModeTxt) modeEl.textContent = nextModeTxt;
		}

		var roTitle = en
			? 'Current engine only supports observing fallback domains; writing direct rules requires Honk'
			: '当前内核仅支持观测兜底域名；自动写入直连规则需 Honk';

		if (toggleBtn) {
			var adOn = !!d.enabled;
			var runHr = (typeof d.run_hour === 'number' && !isNaN(d.run_hour)) ? d.run_hour : 2;
			var hrStr = (runHr < 10 ? '0' : '') + runHr + ':00';
			toggleBtn.hidden = !d.available;
			toggleBtn.disabled = !(d.available && d.writable);
			toggleBtn.classList.toggle('is-on', adOn);
			toggleBtn.setAttribute('aria-pressed', adOn ? 'true' : 'false');
			var nextTogTxt = adOn
				? (en ? 'Auto: On' : '自动巡检: 开')
				: (en ? 'Auto: Off' : '自动巡检: 关');
			if (toggleBtn.textContent !== nextTogTxt) toggleBtn.textContent = nextTogTxt;
			toggleBtn.title = d.writable
				? (en
					? ('Daily AutoDirect patrol at ' + hrStr + ' (' + (adOn ? 'Enabled' : 'Disabled') + ')')
					: ('每日 ' + hrStr + ' 自动巡检 (' + (adOn ? '已开启' : '已关闭') + ')'))
				: roTitle;
		}

		if (dryBtn) {
			dryBtn.hidden = !d.available;
			dryBtn.disabled = !(d.available && d.writable);
			var nextDryTxt = en ? 'Dry Run' : '试运行';
			if (dryBtn.textContent !== nextDryTxt) dryBtn.textContent = nextDryTxt;
			dryBtn.title = d.writable ? (en ? 'Run a background dry-run probe' : '后台运行一次试运行探测') : roTitle;
		}

		var self = this;
		if (!d.available) {
			if (safeHtmlPatch(box, '_adSig', 'inactive:' + lang + ':' + (d.reason || ''), function() {
				return self.renderInactiveCard('autodirect', en ? 'AutoDirect Inactive' : 'AutoDirect 未激活', d.reason || (en ? 'No proxy engine detected' : '未检测到代理内核'));
			})) {
				this.bindHideButtons(box);
			}
			return;
		}

		var candidates = Array.isArray(d.candidates) ? d.candidates : [];
		var priorities = Array.isArray(d.priorities) ? d.priorities : [];
		var lastRun = d.last_run || {};
		var dryRun = d.dry_run || {};
		var dryLog = Array.isArray(dryRun.log) ? dryRun.log : [];
		var dryRunning = !!dryRun.running;
		var dryTs = Number(dryRun.ts || 0);
		var writable = !!d.writable;

		var dryBusy = dryRunning || this._adDryPending;
		if (!dryBusy) this._adDryDismissed = false;

		var candSig = candidates.length + ':' + candidates.slice(0, 30).map(function(c) {
			return (c.domain || '') + '~' + (c.bytes || 0) + '~' + (c.hits || 1) + '~' + (c.in_priority ? 1 : 0);
		}).join(',');
		var priSig = priorities.length + ':' + priorities.slice(0, 70).join(',');
		var adSig = [
			lang,
			d.enabled ? 1 : 0,
			d.run_hour != null ? d.run_hour : '',
			writable ? 1 : 0,
			lastRun.updated || 0,
			Number(lastRun.members_count || 0),
			dryRunning ? 1 : 0,
			dryTs,
			dryLog.length,
			dryLog.length ? dryLog[dryLog.length - 1] : '',
			this._adDryOpen ? 1 : 0,
			this._adDryPending ? 1 : 0,
			this._adDryDismissed ? 1 : 0,
			candSig,
			priSig
		].join('|');

		var patched = safeHtmlPatch(box, '_adSig', adSig, function() {
			var roBanner = !writable
				? '<div class="zora-ad-readonly-note">' + esc(roTitle) + '</div>'
				: '';

			var lastRunStr = lastRun.updated ? fmtTime(lastRun.updated) : (en ? 'Never' : '未运行');
			var summaryHtml =
				'<div class="zora-ad-summary tabular">' +
					'<div class="zora-ad-stat"><span class="zora-kpi-lbl">' + (en ? 'Pending' : '待审兜底') + '</span><strong style="white-space:nowrap;">' + candidates.length + '</strong></div>' +
					'<div class="zora-ad-stat"><span class="zora-kpi-lbl">' + (en ? 'Priority' : '优先队列') + '</span><strong style="white-space:nowrap;">' + priorities.length + '</strong></div>' +
					'<div class="zora-ad-stat"><span class="zora-kpi-lbl">' + (en ? 'Promoted' : '已晋升直连') + '</span><strong style="white-space:nowrap;">' + Number(lastRun.members_count || 0) + '</strong></div>' +
					'<div class="zora-ad-stat"><span class="zora-kpi-lbl">' + (en ? 'Last Run' : '上次运行') + '</span><strong style="white-space:nowrap;font-size:12px;overflow:hidden;text-overflow:ellipsis;" title="' + esc(lastRunStr) + '">' + esc(lastRunStr) + '</strong></div>' +
				'</div>';

			var dryHtml = '';
			if (self._adDryOpen || (dryBusy && !self._adDryDismissed)) {
				var dryTitle = dryBusy
					? (en ? 'Dry Run Output · Running…' : '试运行输出 · 试运行中…')
					: ((en ? 'Dry Run Output' : '试运行输出') + (dryTs ? (' · ' + fmtTime(dryTs)) : ''));
				var dryText = dryLog.length
					? dryLog.join('\n')
					: (dryBusy ? (en ? 'Running dry-run probe…' : '试运行中…') : (en ? 'No dry-run output yet' : '暂无试运行输出'));
				dryHtml =
					'<div class="zora-ad-dry-box">' +
						'<div class="zora-ad-dry-head">' +
							'<span class="tabular">' + esc(dryTitle) + '</span>' +
							'<span class="zora-ad-dry-acts">' +
								'<button type="button" class="btn-ghost is-xs" data-ad-dry-refresh="1">' + (en ? 'Refresh' : '刷新') + '</button>' +
								'<button type="button" class="btn-ghost is-xs" data-ad-dry-close="1">' + (en ? 'Hide' : '收起') + '</button>' +
							'</span>' +
						'</div>' +
						'<pre class="zora-ad-dry-pre mono">' + esc(dryText) + '</pre>' +
					'</div>';
			} else if (dryLog.length > 0 || dryBusy) {
				var dryCollapsedLbl = dryBusy
					? (en ? 'Dry Run Output · Running…' : '试运行输出 · 试运行中…')
					: ((en ? 'Dry Run Output' : '上次试运行输出') + (dryTs ? (' · ' + fmtTime(dryTs)) : ''));
				dryHtml =
					'<div class="zora-ad-dry-box is-collapsed">' +
						'<div class="zora-ad-dry-head">' +
							'<span class="tabular">' + esc(dryCollapsedLbl) + '</span>' +
							'<span class="zora-ad-dry-acts">' +
								'<button type="button" class="btn-ghost is-xs" data-ad-dry-open="1">' + (en ? 'Show' : '展开') + '</button>' +
							'</span>' +
						'</div>' +
					'</div>';
			}

			var candHtml = candidates.length
				? '<div class="zora-ad-list">' + candidates.slice(0, 30).map(function(c) {
					var pri = !!c.in_priority;
					var priAct = pri ? 'unprioritize' : 'prioritize';
					var priLbl = pri ? (en ? 'Unprioritize' : '取消优先') : (en ? 'Prioritize' : '优先直连');
					return '<div class="zora-ad-row">' +
						'<div class="zora-ad-main">' +
							'<span class="mono zora-ad-dom" title="' + esc(c.domain) + '">' + esc(c.domain) + '</span>' +
							'<span class="zora-muted-note tabular">' + fmtBytes(c.bytes || 0) + ' · ' + Number(c.hits || 1) + (en ? ' hits' : ' 次') + (pri ? (en ? ' · Priority' : ' · 已在优先队列') : '') + '</span>' +
						'</div>' +
						'<div class="zora-ad-actions">' +
							'<button type="button" class="micro-pill is-xs' + (pri ? ' is-active' : '') + '" data-ad-act="' + priAct + '" data-ad-target="' + esc(c.domain) + '"' + (!writable ? (' disabled title="' + esc(roTitle) + '"') : '') + '>' + priLbl + '</button>' +
							'<button type="button" class="btn-ghost is-xs" data-ad-act="ignore" data-ad-target="' + esc(c.domain) + '" title="' + (en ? 'Confirm domain should stay proxied and remove from candidates' : '确认该域名应当走代理，移出候选列表') + '">' + (en ? 'Ignore' : '忽略') + '</button>' +
						'</div>' +
					'</div>';
				}).join('') + '</div>'
				: '<div class="clients-empty">' + (en ? 'No suspected direct domains hitting Final fallback' : '当前暂无落入 Final 兜底组的疑似直连域名') + '</div>';

			var priHtml = priorities.length
				? '<div class="zora-ad-pri-box zora-ad-pri-wrap">' +
					'<div class="zora-field-label" style="margin-bottom:4px;">' + (en ? ('Priority Whitelist (' + priorities.length + ')') : ('优先探测白名单 (' + priorities.length + ')')) + '</div>' +
					'<div class="zora-chip-list">' + priorities.slice(0, 70).map(function(p) {
						return '<span class="zora-chip zora-ad-chip mono">' + esc(p) +
							(writable ? '<button type="button" class="zora-chip-x" data-ad-act="unprioritize" data-ad-target="' + esc(p) + '" title="' + (en ? 'Remove from priority queue' : '移出优先队列') + '" aria-label="' + (en ? 'Remove from priority queue' : '移出优先队列') + '">' + SVG_CLEAR + '</button>' : '') +
						'</span>';
					}).join('') + '</div>' +
				'</div>'
				: '';

			return roBanner + summaryHtml + dryHtml + candHtml + priHtml;
		}, ['.zora-ad-dry-pre', '.zora-ad-pri-wrap']);

		if (!patched) return;

		var dryOpenBtn = box.querySelector('[data-ad-dry-open]');
		if (dryOpenBtn) {
			dryOpenBtn.addEventListener('click', function() {
				self._adDryOpen = true;
				self._adDryDismissed = false;
				self.updateAutoDirect();
			});
		}
		var dryCloseBtn = box.querySelector('[data-ad-dry-close]');
		if (dryCloseBtn) {
			dryCloseBtn.addEventListener('click', function() {
				self._adDryOpen = false;
				self._adDryPending = false;
				self._adDryDismissed = true;
				self.updateAutoDirect();
			});
		}
		var dryRefBtn = box.querySelector('[data-ad-dry-refresh]');
		if (dryRefBtn) {
			dryRefBtn.addEventListener('click', function() {
				dryRefBtn.disabled = true;
				safeCall(zrpc.callAutoDirectView()).then(function(res) {
					if (res && res.success !== false) {
						self.data.autodirect = res;
						if (!(res.dry_run && res.dry_run.running)) self._adDryPending = false;
						self.updateAutoDirect();
					}
				}).finally(function() {
					dryRefBtn.disabled = false;
				});
			});
		}
		box.querySelectorAll('[data-ad-act]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var act = btn.getAttribute('data-ad-act');
				var tgt = btn.getAttribute('data-ad-target');
				if (!act || !tgt) return;
				btn.disabled = true;
				zrpc.callAutoDirectAct(act, tgt).then(function() {
					var msg = act === 'ignore'
						? (en ? ('Ignored ' + tgt) : ('已忽略 ' + tgt))
						: (act === 'prioritize' ? (en ? ('Prioritized ' + tgt) : ('已加入优先探测: ' + tgt)) : (en ? ('Removed from priority: ' + tgt) : ('已移出优先队列: ' + tgt)));
					toast(msg, 'ok');
					return safeCall(zrpc.callAutoDirectView());
				}).then(function(res) {
					if (res && res.success !== false) {
						self.data.autodirect = res;
						self.updateAutoDirect();
					}
				}).catch(function(err) {
					btn.disabled = false;
					toast((en ? 'Action failed: ' : '操作失败: ') + (err.message || ''), 'danger');
				});
			});
		});
	},

	/* ======================================================================
	   4. LIVE FLOWS
	   ====================================================================== */
	refreshLiveFlows: function(silent, force, btn) {
		var self = this;
		var seq = ++this._flowsSeq;
		var mode = this.flowsMode || 'all';
		var startTs = Date.now();
		if (btn) {
			btn.disabled = true;
			btn.classList.add('is-spinning');
		}
		return safeCall(zrpc.callLiveFlows('30', mode, '')).then(function(res) {
			if (seq !== self._flowsSeq) return;
			if (res && res.success !== false) {
				self.data.live_flows = res;
				self.updateLiveFlows(!!force);
				if (!silent) toast(zi18n.isEn() ? 'Flows refreshed' : '连接已刷新', 'ok');
			}
		}).finally(function() {
			if (!btn) return;
			var reduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
			var wait = reduced ? 0 : Math.max(0, 350 - (Date.now() - startTs));
			if (wait > 0) {
				setTimeout(function() {
					btn.classList.remove('is-spinning');
					btn.disabled = false;
				}, wait);
			} else {
				btn.classList.remove('is-spinning');
				btn.disabled = false;
			}
		});
	},

	updateLiveFlowsHeader: function() {
		var ov = this.ov;
		var lang = zi18n.getLang();
		var en = (lang === 'en');
		var d = this.data.live_flows || {};
		var caps = ov.capabilities || {};
		var isDirectOnly = (d.mode === 'direct_only') || (caps.proxy_active === false);

		var modeEl = ov.byId('zora-lf-mode');
		if (modeEl) {
			var nextCls = isDirectOnly ? 'badge-pill' : 'badge-pill is-accent';
			var nextTxt = isDirectOnly
				? (en ? 'Direct Only · Conntrack' : '纯直连 · Conntrack')
				: ('4-Way · ' + (d.engine_label || caps.proxy_label || 'Honk'));
			if (modeEl.className !== nextCls) modeEl.className = nextCls;
			if (modeEl.textContent !== nextTxt) modeEl.textContent = nextTxt;
		}

		if (isDirectOnly && (this.flowsMode === 'proxy' || this.flowsMode === 'final')) {
			this.flowsMode = 'all';
		}

		var fltEl = ov.byId('zora-lf-filters');
		if (fltEl) {
			var self = this;
			var fltLabels = {
				all: en ? 'All' : '全部',
				proxy: en ? 'Proxy' : '代理',
				direct: en ? 'Direct' : '直连',
				final: 'Final'
			};
			fltEl.querySelectorAll('[data-lf-filter]').forEach(function(b) {
				var k = b.getAttribute('data-lf-filter');
				var dis = isDirectOnly && (k === 'proxy' || k === 'final');
				if (fltLabels[k] && b.textContent !== fltLabels[k]) b.textContent = fltLabels[k];
				b.disabled = dis;
				b.title = dis ? (en ? 'No proxy engine detected' : '未检测到代理内核') : '';
				b.classList.toggle('is-active', self.flowsMode === k);
			});
		}

		var freezeBtn = ov.byId('zora-lf-freeze');
		if (freezeBtn) {
			var lfTip = this.flowsFrozen
				? (en ? 'Paused — click to resume live updates' : '已暂停，点击恢复实时刷新')
				: (en ? 'Click to pause live updates' : '点击暂停实时刷新');
			freezeBtn.classList.toggle('is-live', !this.flowsFrozen);
			freezeBtn.classList.toggle('is-paused', !!this.flowsFrozen);
			freezeBtn.classList.remove('is-active');
			if (freezeBtn.title !== lfTip) freezeBtn.title = lfTip;
			if (freezeBtn.getAttribute('aria-label') !== lfTip) freezeBtn.setAttribute('aria-label', lfTip);
			freezeBtn.setAttribute('aria-pressed', this.flowsFrozen ? 'true' : 'false');
			var freezeSig = (this.flowsFrozen ? '1' : '0') + '|' + lang;
			if (freezeBtn._lfFreezeSig !== freezeSig || !freezeBtn.childNodes.length) {
				freezeBtn.innerHTML = this.flowsFrozen
					? (SVG_PLAY + '<span>' + (en ? 'Paused' : '已暂停') + '</span>')
					: (LIVE_DOT_HTML + '<span>' + (en ? 'Live' : '实时') + '</span>');
				freezeBtn._lfFreezeSig = freezeSig;
			}
		}

		var lfRefBtn = ov.byId('zora-lf-refresh');
		if (lfRefBtn && lfRefBtn._lfLang !== lang) {
			lfRefBtn.title = en ? 'Refresh flows' : '刷新连接';
			lfRefBtn.setAttribute('aria-label', en ? 'Refresh flows' : '刷新连接');
			lfRefBtn._lfLang = lang;
		}
	},

	updateLiveFlows: function(force) {
		var ov = this.ov;
		var box = ov.byId('zora-lf-body');
		if (!box) return;
		var lang = zi18n.getLang();
		var en = (lang === 'en');
		this.updateLiveFlowsHeader();

		var d = this.data.live_flows;
		if (!d) {
			safeHtmlPatch(box, '_lfSig', 'loading:' + lang, function() {
				return '<div class="clients-empty">' + esc(zi18n.t('common.loading')) + '</div>';
			});
			return;
		}

		// Preserve hover & clickable action buttons while the user is inspecting a flow row
		if (!this.flowsFrozen && !force && box.querySelector('.zora-lf-row:hover')) {
			return;
		}

		var flows = Array.isArray(d.flows) ? d.flows : [];
		if (!flows.length) {
			safeHtmlPatch(box, '_lfSig', 'empty:' + lang + ':' + this.flowsMode, function() {
				return '<div class="clients-empty">' + (en ? 'No active flows matching filter' : '当前筛选条件下暂无活跃连接') + '</div>';
			});
			return;
		}

		var lfSig = lang + '|' + this.flowsMode + '|' + flows.map(function(f) {
			var routeKey = f.is_final ? 'F' : (f.is_direct ? 'D' : ('P:' + (f.outbound || '') + ':' + (f.node || '')));
			return [
				f.src_ip || '', f.src_port || 0, f.dev_name || '',
				f.dst_ip || '', f.dst_port || 0, f.domain || '',
				f.network || '', f.app || '', f.app_class || f.class || '',
				routeKey, f.bytes || 0, f.dn || 0, f.up || 0
			].join('~');
		}).join('|');

		var patched = safeHtmlPatch(box, '_lfSig', lfSig, function() {
			return '<div class="zora-lf-list">' + flows.map(function(f, idx) {
				var devLabel = stripEmoji(f.dev_name) || f.src_ip || '-';
				var dom = f.domain || '';
				var dstAddr = (f.dst_ip || '-') + (f.dst_port ? (':' + f.dst_port) : '');
				var targetMain = dom || dstAddr;
				var proto = String(f.network || 'tcp').toUpperCase();

				var routeColor = 'var(--direct-down)';
				var routeText = en ? 'Direct' : '直连';
				if (f.is_final) {
					routeColor = 'var(--warn)';
					routeText = 'Final';
				} else if (!f.is_direct) {
					routeColor = 'var(--proxy-down)';
					routeText = [stripEmoji(f.outbound), stripEmoji(f.node)].filter(Boolean).join(' · ') || (en ? 'Proxy' : '代理');
				}

				var rawApp = f.app || '';
				var appName = stripEmoji(rawApp) || rawApp || '';
				var appEl = appName
					? '<span class="zora-lf-app">' + zicons.appBadgeHTML(rawApp, f.app_class || f.class || '', 16, 'is-micro') + '<span class="zora-lf-app-lbl">' + esc(appName) + '</span></span>'
					: '<span style="font-size:11px;color:var(--ink-muted);white-space:nowrap;flex-shrink:0;">' + (en ? 'Unclassified' : '未归类') + '</span>';
				var bytesTip = (dom && f.dst_ip ? (dstAddr + ' · ') : '') +
					fmtBytes(f.bytes || 0) + (en ? (' (↓' + fmtBytes(f.dn || 0) + ' / ↑' + fmtBytes(f.up || 0) + ')') : (' (下' + fmtBytes(f.dn || 0) + ' / 上' + fmtBytes(f.up || 0) + ')'));

				return '<div class="zora-lf-row">' +
					'<div class="zora-lf-line1">' +
						'<span class="zora-lf-dev" title="' + esc(f.src_ip + ':' + (f.src_port || 0)) + '">' + esc(devLabel) + '</span>' +
						'<span class="zora-lf-arrow">' + SVG_ARROW_RIGHT + '</span>' +
						'<span class="zora-lf-target mono" title="' + esc(dom ? (dom + ' (' + dstAddr + ')') : dstAddr) + '">' + esc(targetMain) + '</span>' +
						appEl +
					'</div>' +
					'<div class="zora-lf-line2" style="flex-wrap:nowrap;gap:6px;min-width:0;">' +
						'<div class="zora-lf-meta tabular" style="flex-wrap:nowrap;overflow:hidden;min-width:0;gap:5px;white-space:nowrap;">' +
							'<span class="mono" style="color:var(--ink-secondary);font-weight:600;flex-shrink:0;">' + esc(proto) + '</span>' +
							'<span style="opacity:0.35;flex-shrink:0;">·</span>' +
							'<span style="display:inline-flex;align-items:center;gap:4px;min-width:0;overflow:hidden;color:' + routeColor + ';font-weight:500;" title="' + esc(routeText) + '">' +
								'<span class="zora-status-dot"></span>' +
								'<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + esc(routeText) + '</span>' +
							'</span>' +
							'<span style="opacity:0.35;flex-shrink:0;">·</span>' +
							'<span class="mono zora-muted-note tabular" style="flex-shrink:0;" title="' + esc(bytesTip) + '">' + fmtBytes(f.bytes || 0) + '</span>' +
						'</div>' +
						'<div class="zora-lf-acts" style="gap:2px;flex-shrink:0;">' +
							'<button type="button" class="btn-ghost is-xs is-bare" data-lf-classify="' + idx + '" title="' + (en ? 'Map this host/IP to an application' : '将该域名或 IP 归类到指定应用') + '">' + (en ? 'Classify' : '归类') + '</button>' +
							'<button type="button" class="btn-ghost is-xs is-bare" data-lf-blockdom="' + idx + '"' + (!dom ? (' disabled title="' + (en ? 'Pure IP flow — no hostname to block' : '纯 IP 连接，无域名可屏蔽') + '"') : (' title="' + (en ? 'Add hostname to Dnsmasq blocklist (undo in Settings → Guard → Domains)' : '将该域名加入 Dnsmasq 拦截表（可在 设置 → 防护 → 域名拦截 中取消）') + '"')) + '>' + (en ? 'Block Host' : '屏蔽域名') + '</button>' +
							'<button type="button" class="btn-ghost is-xs is-bare is-danger-txt" data-lf-blockip="' + idx + '"' + (!f.dst_ip ? (' disabled title="' + (en ? 'No destination IP' : '无目标 IP') + '"') : (' title="' + (en ? 'Block destination IP in nftables (undo in Settings → Guard)' : '在 nftables 中封禁该目标 IP（可在 设置 → 防护 中解封）') + '"')) + '>' + (en ? 'Block IP' : '封禁 IP') + '</button>' +
						'</div>' +
					'</div>' +
				'</div>';
			}).join('') + '</div>';
		});

		if (!patched) return;

		var self = this;
		box.querySelectorAll('[data-lf-classify]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var f = flows[Number(btn.getAttribute('data-lf-classify'))];
				if (f) self.openClassifyModal(f);
			});
		});

		box.querySelectorAll('[data-lf-blockdom]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var f = flows[Number(btn.getAttribute('data-lf-blockdom'))];
				if (!f || !f.domain) return;
				btn.disabled = true;
				zrpc.callDomainAdd(f.domain).then(function() {
					toast(en ? ('Blocked domain ' + f.domain + ' (undo in Settings → Guard)') : ('已屏蔽域名 ' + f.domain + '（可在 设置 → 防护 → 域名拦截 取消）'), 'ok');
				}).catch(function(err) {
					btn.disabled = false;
					toast((en ? 'Block domain failed: ' : '屏蔽域名失败: ') + (err.message || ''), 'danger');
				});
			});
		});

		box.querySelectorAll('[data-lf-blockip]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var f = flows[Number(btn.getAttribute('data-lf-blockip'))];
				if (!f || !f.dst_ip) return;
				btn.disabled = true;
				var note = 'liveflow:' + (f.domain || f.dst_ip);
				zrpc.callIpAdd(f.dst_ip, note, 'manual', '1', '').then(function() {
					toast(en ? ('Blocked IP ' + f.dst_ip + ' (undo in Settings → Guard)') : ('已封禁 IP ' + f.dst_ip + '（可在 设置 → 防护 中解封）'), 'ok');
				}).catch(function(err) {
					btn.disabled = false;
					toast((en ? 'Block IP failed: ' : '封禁 IP 失败: ') + (err.message || ''), 'danger');
				});
			});
		});
	},

	mountClassifyModal: function() {
		var old = document.getElementById('zora-classify-modal');
		if (old) old.remove();
		var self = this;
		var en = zi18n.isEn();
		var host = document.getElementById('zora-overlays-root') || document.body;
		var modal = E('div', {
			'class': 'glass-modal glass-overlay-panel',
			'id': 'zora-classify-modal',
			'role': 'dialog',
			'aria-modal': 'true',
			'aria-label': en ? 'Classify flow signature' : '收录流量特征到应用库'
		}, [
			E('div', { 'class': 'sheet-grabber', 'aria-hidden': 'true' }),
			E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:12px;' }, [
				E('div', {}, [
					E('div', { 'class': 'zora-overlay-title', 'id': 'zora-cls-title' }, en ? 'Classify Flow' : '归类连接特征'),
					E('div', { 'class': 'zora-overlay-sub mono', 'id': 'zora-cls-sub' }, '-')
				]),
				E('button', { 'type': 'button', 'class': 'btn-ghost is-sm', 'id': 'zora-cls-close', 'click': function() { self.closeAllOverlays(true); } }, zi18n.t('common.close'))
			]),
			E('div', { 'id': 'zora-cls-body', 'style': 'display:flex;flex-direction:column;gap:12px;' })
		]);
		host.appendChild(modal);
		this.classifyModalEl = modal;
	},

	openClassifyModal: function(flow) {
		if (!this.classifyModalEl || !flow) return;
		if (window.ZoraShell) window.ZoraShell.closeOverlays();
		this._classifyTarget = flow;
		var en = zi18n.isEn();

		var titleEl = document.getElementById('zora-cls-title');
		if (titleEl) titleEl.textContent = en ? 'Classify Flow' : '归类连接特征';
		var closeEl = document.getElementById('zora-cls-close');
		if (closeEl) closeEl.textContent = zi18n.t('common.close');

		var sub = document.getElementById('zora-cls-sub');
		var body = document.getElementById('zora-cls-body');
		var dom = flow.domain || '';
		var dstIp = flow.dst_ip || '';
		var proto = String(flow.network || 'tcp').toLowerCase();
		var dport = flow.dst_port ? String(flow.dst_port) : '';
		var prefillTarget = dom || dstIp || '';
		var genericPorts = { '80': true, '443': true, '8080': true, '8443': true, '53': true };
		var prefillPort = (dom || (isIpOrCidr(prefillTarget) && genericPorts[dport])) ? '' : dport;

		sub.textContent = (dom || (dstIp + ':' + dport)) + ' (' + proto.toUpperCase() + ')';
		body.innerHTML = '<div class="clients-empty">' + esc(zi18n.t('common.loading')) + '</div>';

		var scrim = document.getElementById('zora-scrim');
		if (scrim) scrim.classList.add('is-open');
		document.body.classList.add('zora-overlay-lock');
		this.classifyModalEl.classList.add('is-open');

		var self = this;
		safeCall(zrpc.callAppList()).then(function(res) {
			var apps = (res && Array.isArray(res.apps)) ? res.apps : [];
			self.ov.appList = apps;

			var indexed = [];
			var byLc = {};
			apps.forEach(function(a) {
				var rawName = String(a && a.name || '').trim();
				if (!rawName) return;
				var disp = stripEmoji(rawName) || rawName;
				var cls = String(a.class || 'other');
				var item = {
					name: rawName,
					disp: disp,
					lc: rawName.toLowerCase(),
					dispLc: disp.toLowerCase(),
					cls: cls,
					clsLc: cls.toLowerCase(),
					curated: !!a.curated,
					custom: !!a.custom,
					bytes: Number(a.bytes) || 0
				};
				indexed.push(item);
				if (!byLc[item.lc]) byLc[item.lc] = item;
				if (!byLc[item.dispLc]) byLc[item.dispLc] = item;
			});

			var defaultTop = indexed.slice().sort(function(a, b) {
				var pa = a.curated ? 2 : (a.custom ? 1 : 0);
				var pb = b.curated ? 2 : (b.custom ? 1 : 0);
				if (pa !== pb) return pb - pa;
				var ha = a.bytes > 0 ? 1 : 0;
				var hb = b.bytes > 0 ? 1 : 0;
				if (ha !== hb) return hb - ha;
				if (a.bytes !== b.bytes) return b.bytes - a.bytes;
				return a.dispLc < b.dispLc ? -1 : (a.dispLc > b.dispLc ? 1 : 0);
			}).slice(0, 30);

			body.innerHTML =
				'<div class="zora-field">' +
					'<span class="zora-cls-field-head">' +
						'<label for="zora-cls-app">' + (en ? 'Target Application (AppID)' : '选择或新建归属应用（AppID 数据库）') + '</label>' +
						'<span class="badge-pill tabular" id="zora-cls-app-state"></span>' +
					'</span>' +
					'<div class="zora-cls-combo" id="zora-cls-combo">' +
						'<div class="zora-cls-combo-box">' +
							'<span class="zora-cls-combo-ico" aria-hidden="true">' + SVG_SEARCH + '</span>' +
							'<input type="text" class="zora-input zora-cls-combo-input" id="zora-cls-app" autocomplete="off" spellcheck="false" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="zora-cls-app-list" placeholder="' + (en ? 'Search 1,400+ apps or type a new name...' : '搜索 1400+ 应用或直接输入新应用名...') + '">' +
							'<button type="button" class="zora-cls-combo-clear" id="zora-cls-app-clear" hidden aria-label="' + (en ? 'Clear search' : '清空输入') + '">' + SVG_CLEAR + '</button>' +
						'</div>' +
						'<div class="zora-cls-combo-list" id="zora-cls-app-list" role="listbox" hidden></div>' +
					'</div>' +
				'</div>' +
				'<div class="zora-form-grid-2-1" style="align-items:end;">' +
					'<label class="zora-field">' +
						'<span style="display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:22px;">' +
							'<span>' + (en ? 'Target (Domain or IP / CIDR)' : '匹配目标 (域名或 IP / CIDR)') + '</span>' +
							'<span class="badge-pill" id="zora-cls-kind"></span>' +
						'</span>' +
						'<input type="text" class="zora-input mono" id="zora-cls-target" value="' + esc(prefillTarget) + '" placeholder="e.g. apple.com / 114.94.64.6 / 114.94.64.0/24">' +
					'</label>' +
					'<label class="zora-field">' +
						'<span style="display:flex;align-items:center;min-height:22px;">' + (en ? 'Port (optional)' : '端口 (可选)') + '</span>' +
						'<input type="text" class="zora-input mono" id="zora-cls-port" value="' + esc(prefillPort) + '" placeholder="' + (en ? 'Any port' : '留空全端口') + '">' +
					'</label>' +
				'</div>' +
				'<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">' +
					'<span class="zora-muted-note">' + (en ? 'Search 1,400+ apps instantly, or type a new name to create it' : '支持即时搜索 1,400+ 应用，或直接输入新名称自动创建') + '</span>' +
					'<button type="button" class="btn-tactile is-primary" id="zora-cls-save" disabled>' + (en ? 'Add Signature' : '加入特征库') + '</button>' +
				'</div>';

			var appInp = document.getElementById('zora-cls-app');
			var clearBtn = document.getElementById('zora-cls-app-clear');
			var listEl = document.getElementById('zora-cls-app-list');
			var appStateEl = document.getElementById('zora-cls-app-state');
			var targetInp = document.getElementById('zora-cls-target');
			var kindEl = document.getElementById('zora-cls-kind');
			var portInp = document.getElementById('zora-cls-port');
			var saveBtn = document.getElementById('zora-cls-save');

			var isOpen = false;
			var activeIdx = -1;
			var currentItems = [];
			var closeTimer = null;

			function findExactApp(raw) {
				var k = String(raw || '').trim().toLowerCase();
				return k ? (byLc[k] || null) : null;
			}

			function isValidNewAppName(raw) {
				var s = String(raw || '').trim();
				return s.length > 0 && s.length <= 64 && !/[\x00-\x1f";{}]/.test(s);
			}

			function updateAppState() {
				var raw = appInp ? appInp.value.trim() : '';
				if (clearBtn) clearBtn.hidden = !raw;
				var exact = findExactApp(raw);
				var valid = !!exact || isValidNewAppName(raw);
				if (saveBtn) saveBtn.disabled = !raw || !valid;
				if (!appStateEl) return;
				if (!raw) {
					appStateEl.className = 'badge-pill tabular';
					appStateEl.textContent = indexed.length + (en ? ' apps' : ' 个应用');
				} else if (exact) {
					appStateEl.className = 'badge-pill is-ok';
					appStateEl.textContent = (exact.curated ? (en ? 'Preset · ' : '精选 · ') : '') + exact.cls;
				} else if (valid) {
					appStateEl.className = 'badge-pill is-accent';
					appStateEl.textContent = en ? 'New App' : '新建应用';
				} else {
					appStateEl.className = 'badge-pill is-danger';
					appStateEl.textContent = en ? 'Invalid Name' : '名称无效';
				}
			}

			function rankQuery(raw) {
				var q = String(raw || '').trim();
				var ql = q.toLowerCase();
				var items = [];
				var metaText = '';
				if (!ql) {
					items = defaultTop.map(function(a) {
						return { kind: 'app', name: a.name, item: a };
					});
					metaText = en
						? ('Curated presets · Top ' + items.length + ' of ' + indexed.length)
						: ('精选应用 · 显示前 ' + items.length + ' / 共 ' + indexed.length);
					return { items: items, metaText: metaText };
				}

				var matched = [];
				for (var i = 0; i < indexed.length; i++) {
					var a = indexed[i];
					var tier = -1;
					if (a.lc === ql || a.dispLc === ql) {
						tier = 0;
					} else if (a.lc.indexOf(ql) === 0 || a.dispLc.indexOf(ql) === 0) {
						tier = 1;
					} else if (a.lc.indexOf(ql) !== -1 || a.dispLc.indexOf(ql) !== -1) {
						tier = 2;
					} else if (a.clsLc.indexOf(ql) !== -1) {
						tier = 3;
					}
					if (tier !== -1) matched.push({ tier: tier, item: a });
				}

				matched.sort(function(x, y) {
					if (x.tier !== y.tier) return x.tier - y.tier;
					var cx = x.item.curated ? 2 : (x.item.custom ? 1 : 0);
					var cy = y.item.curated ? 2 : (y.item.custom ? 1 : 0);
					if (cx !== cy) return cy - cx;
					if (x.item.disp.length !== y.item.disp.length) return x.item.disp.length - y.item.disp.length;
					if (x.item.bytes !== y.item.bytes) return y.item.bytes - x.item.bytes;
					return x.item.dispLc < y.item.dispLc ? -1 : (x.item.dispLc > y.item.dispLc ? 1 : 0);
				});

				var hasExact = matched.length > 0 && matched[0].tier === 0;
				var top = matched.slice(0, 30);
				items = top.map(function(m) {
					return { kind: 'app', name: m.item.name, item: m.item };
				});
				if (!hasExact && isValidNewAppName(q)) {
					items.push({ kind: 'create', name: q });
				}

				metaText = en
					? ('Matched ' + matched.length + ' / ' + indexed.length + (matched.length > 30 ? ' (top 30)' : ''))
					: ('匹配 ' + matched.length + ' / ' + indexed.length + (matched.length > 30 ? '（显示前 30）' : ''));
				return { items: items, metaText: metaText };
			}

			function closeList() {
				isOpen = false;
				activeIdx = -1;
				if (closeTimer) {
					clearTimeout(closeTimer);
					closeTimer = null;
				}
				if (listEl) {
					listEl.classList.remove('is-open');
					var prefersReduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
					if (prefersReduced) {
						listEl.hidden = true;
					} else if (!listEl.hidden) {
						closeTimer = setTimeout(function() {
							closeTimer = null;
							if (!isOpen && listEl) listEl.hidden = true;
						}, 150);
					}
				}
				if (appInp) {
					appInp.setAttribute('aria-expanded', 'false');
					appInp.removeAttribute('aria-activedescendant');
				}
			}

			function setActive(idx) {
				if (!listEl || !currentItems.length) {
					activeIdx = -1;
					if (appInp) appInp.removeAttribute('aria-activedescendant');
					return;
				}
				var next = Math.max(0, Math.min(currentItems.length - 1, idx));
				activeIdx = next;
				var opts = listEl.querySelectorAll('.zora-cls-combo-opt');
				for (var i = 0; i < opts.length; i++) {
					var on = i === next;
					opts[i].classList.toggle('is-active', on);
					opts[i].setAttribute('aria-selected', on ? 'true' : 'false');
					if (on) {
						if (appInp) appInp.setAttribute('aria-activedescendant', opts[i].id);
						if (opts[i].scrollIntoView) opts[i].scrollIntoView({ block: 'nearest' });
					}
				}
			}

			function renderList(shouldOpen) {
				if (!listEl || !appInp) return;
				var ranked = rankQuery(appInp.value);
				currentItems = ranked.items;
				activeIdx = currentItems.length ? 0 : -1;

				var rowsHtml = '<div class="zora-cls-combo-meta tabular">' + esc(ranked.metaText) + '</div>';
				if (!currentItems.length) {
					rowsHtml += '<div class="zora-cls-combo-empty">' + (en ? 'No matching applications' : '无匹配应用') + '</div>';
				} else {
					rowsHtml += '<div class="zora-cls-combo-items">';
					for (var i = 0; i < currentItems.length; i++) {
						var entry = currentItems[i];
						var isAct = i === activeIdx;
						if (entry.kind === 'create') {
							var needSep = i > 0 ? ' has-sep' : '';
							rowsHtml +=
								'<div class="zora-cls-combo-create-wrap' + needSep + '">' +
									'<button type="button" class="zora-cls-combo-opt is-create' + (isAct ? ' is-active' : '') + '" id="zora-cls-opt-' + i + '" role="option" aria-selected="' + (isAct ? 'true' : 'false') + '" data-cls-idx="' + i + '">' +
										'<span class="zora-cls-opt-name">' + SVG_PLUS + '<span>' + (en ? ('Create "' + esc(entry.name) + '"') : ('新建应用 "' + esc(entry.name) + '"')) + '</span></span>' +
										'<span class="zora-cls-combo-tags"><span class="zora-cls-tag-new">' + (en ? 'New' : '自定义') + '</span></span>' +
									'</button>' +
								'</div>';
						} else {
							var a = entry.item;
							var badgeHtml = a.curated
								? '<span class="zora-cls-tag-curated">' + (en ? 'Preset' : '精选') + '</span>'
								: (a.custom ? '<span class="zora-cls-tag-custom">' + (en ? 'Custom' : '自定义') + '</span>' : '');
							rowsHtml +=
								'<button type="button" class="zora-cls-combo-opt' + (isAct ? ' is-active' : '') + '" id="zora-cls-opt-' + i + '" role="option" aria-selected="' + (isAct ? 'true' : 'false') + '" data-cls-idx="' + i + '">' +
									'<span class="zora-cls-opt-name">' + esc(a.disp) + '</span>' +
									'<span class="zora-cls-combo-tags">' +
										badgeHtml +
										'<span class="zora-cls-tag-cls mono">' + esc(a.cls) + '</span>' +
									'</span>' +
								'</button>';
						}
					}
					rowsHtml += '</div>';
				}

				listEl.innerHTML = rowsHtml;
				if (shouldOpen) {
					var wasOpen = isOpen && !listEl.hidden && listEl.classList.contains('is-open');
					isOpen = true;
					if (closeTimer) {
						clearTimeout(closeTimer);
						closeTimer = null;
					}
					listEl.hidden = false;
					if (!wasOpen) void listEl.offsetWidth;
					listEl.classList.add('is-open');
					appInp.setAttribute('aria-expanded', 'true');
					if (activeIdx >= 0) appInp.setAttribute('aria-activedescendant', 'zora-cls-opt-' + activeIdx);
					else appInp.removeAttribute('aria-activedescendant');
				}
			}

			function selectItem(idx) {
				var entry = currentItems[idx];
				if (!entry || !appInp) return;
				appInp.value = entry.kind === 'app' ? entry.item.disp : entry.name;
				updateAppState();
				closeList();
			}

			function updateKindBadge(val) {
				if (!kindEl) return;
				var v = String(val || '').trim();
				if (!v) {
					kindEl.className = 'badge-pill';
					kindEl.textContent = en ? 'Auto-detect' : '自动识别';
				} else if (isIpOrCidr(v)) {
					kindEl.className = 'badge-pill is-accent';
					kindEl.textContent = en ? 'IP / CIDR' : '纯 IP / CIDR';
				} else {
					kindEl.className = 'badge-pill is-ok';
					kindEl.textContent = en ? 'Domain' : '域名匹配';
				}
			}

			updateAppState();
			updateKindBadge(prefillTarget);

			if (targetInp) {
				targetInp.addEventListener('input', function() {
					updateKindBadge(targetInp.value);
				});
			}

			if (listEl) {
				listEl.addEventListener('mousedown', function(ev) {
					ev.preventDefault();
				});
				listEl.addEventListener('click', function(ev) {
					var btn = ev.target && ev.target.closest ? ev.target.closest('[data-cls-idx]') : null;
					if (!btn) return;
					selectItem(Number(btn.getAttribute('data-cls-idx')));
				});
			}

			if (clearBtn) {
				clearBtn.addEventListener('mousedown', function(ev) {
					ev.preventDefault();
				});
				clearBtn.addEventListener('click', function() {
					if (appInp) {
						appInp.value = '';
						appInp.focus();
					}
					updateAppState();
					renderList(true);
				});
			}

			if (appInp) {
				appInp.addEventListener('focus', function() {
					renderList(true);
				});
				appInp.addEventListener('click', function() {
					if (!isOpen) renderList(true);
				});
				appInp.addEventListener('input', function() {
					updateAppState();
					renderList(true);
				});
				appInp.addEventListener('blur', function() {
					closeList();
				});
				appInp.addEventListener('keydown', function(ev) {
					if (ev.key === 'ArrowDown') {
						ev.preventDefault();
						if (!isOpen) {
							renderList(true);
						} else if (currentItems.length) {
							setActive((activeIdx + 1) % currentItems.length);
						}
					} else if (ev.key === 'ArrowUp') {
						ev.preventDefault();
						if (!isOpen) {
							renderList(true);
						} else if (currentItems.length) {
							setActive((activeIdx - 1 + currentItems.length) % currentItems.length);
						}
					} else if (ev.key === 'Enter') {
						if (isOpen && activeIdx >= 0 && currentItems[activeIdx]) {
							ev.preventDefault();
							selectItem(activeIdx);
						}
					} else if (ev.key === 'Escape') {
						if (isOpen) {
							ev.preventDefault();
							ev.stopPropagation();
							closeList();
						}
					}
				});

				setTimeout(function() {
					if (self.classifyModalEl && self.classifyModalEl.classList.contains('is-open') && document.body.contains(appInp)) {
						appInp.focus();
					}
				}, 40);
			}

			if (saveBtn) {
				saveBtn.addEventListener('click', function() {
					var rawApp = appInp ? appInp.value.trim() : '';
					var targetVal = targetInp ? targetInp.value.trim() : '';
					var pVal = portInp ? portInp.value.trim() : '';
					if (!rawApp) {
						toast(en ? 'Select or type an application name' : '请选择或输入目标应用', 'warn');
						if (appInp) appInp.focus();
						return;
					}
					var exact = findExactApp(rawApp);
					if (!exact && !isValidNewAppName(rawApp)) {
						toast(en ? 'Invalid app name (max 64 chars, no quotes or braces)' : '应用名称无效（最多 64 字符且不能含引号或括号）', 'warn');
						if (appInp) appInp.focus();
						return;
					}
					if (!targetVal && !pVal) {
						toast(en ? 'Enter a domain, IP/CIDR, or port' : '请至少填写域名、IP/CIDR 或端口', 'warn');
						return;
					}
					var appName = exact ? exact.name : rawApp;
					var targetIsIp = targetVal ? isIpOrCidr(targetVal) : false;
					var hostArg = (!targetIsIp && targetVal) ? targetVal : '';
					var ipArg = targetIsIp ? targetVal : '';
					saveBtn.disabled = true;
					zrpc.callSigAdd(appName, pVal ? proto : '', pVal, hostArg, ipArg).then(function(res) {
						var disp = stripEmoji((res && res.name) || appName) || appName;
						if (res && res.created) {
							toast(en ? ('Created "' + disp + '" and added signature') : ('已新建应用「' + disp + '」并收录特征'), 'ok');
						} else {
							toast(en ? ('Added signature to ' + disp) : ('已将特征收录至 ' + disp), 'ok');
						}
						self.closeAllOverlays(true);
						self.refreshLiveFlows(true);
					}).catch(function(err) {
						saveBtn.disabled = false;
						toast((en ? 'Save failed: ' : '收录失败: ') + (err.message || ''), 'danger');
					});
				});
			}
		});
	},

	/* ======================================================================
	   5. DOMAINS & PASSIVE DNS LEARNING
	   ====================================================================== */
	updateDnsRadarHeader: function() {
		var ov = this.ov;
		var en = zi18n.isEn();
		var showHits = (this.dnsTab === 'hits');
		var fBtn = ov.byId('zora-dr-freeze');
		if (fBtn) {
			var drTip = this.dnsFrozen
				? (en ? 'Paused — click to resume live updates' : '已暂停，点击恢复实时刷新')
				: (en ? 'Click to pause live updates' : '点击暂停实时刷新');
			fBtn.style.display = showHits ? '' : 'none';
			fBtn.classList.toggle('is-live', !this.dnsFrozen);
			fBtn.classList.toggle('is-paused', !!this.dnsFrozen);
			fBtn.classList.remove('is-active');
			if (fBtn.title !== drTip) fBtn.title = drTip;
			if (fBtn.getAttribute('aria-label') !== drTip) fBtn.setAttribute('aria-label', drTip);
			fBtn.setAttribute('aria-pressed', this.dnsFrozen ? 'true' : 'false');
			var sig = (this.dnsFrozen ? '1' : '0') + '|' + zi18n.getLang();
			if (fBtn._drFreezeSig !== sig || !fBtn.childNodes.length) {
				fBtn._drFreezeSig = sig;
				fBtn.innerHTML = this.dnsFrozen
					? (SVG_PLAY + '<span>' + (en ? 'Paused' : '已暂停') + '</span>')
					: (LIVE_DOT_HTML + '<span>' + (en ? 'Live' : '实时') + '</span>');
			}
		}
		var rBtn = ov.byId('zora-dr-refresh');
		if (rBtn) rBtn.style.display = showHits ? '' : 'none';
	},

	refreshDnsRadar: function(quiet, refBtn) {
		if (this._dnsInFlight) return Promise.resolve();
		this._dnsInFlight = true;
		if (refBtn) refBtn.classList.add('is-spinning');
		var self = this;
		var rng = this.dnsRange || '24h';
		return safeCall(zrpc.callDnsRadar(rng)).then(function(res) {
			if (res && res.success !== false && (self.dnsRange || '24h') === rng) {
				self.data.dns_radar = res;
				self.updateDnsRadar();
			}
		}).catch(function(err) {
			if (!quiet) toast((zi18n.isEn() ? 'Refresh failed: ' : '刷新失败: ') + ((err && err.message) || ''), 'danger');
		}).finally(function() {
			self._dnsInFlight = false;
			if (refBtn) refBtn.classList.remove('is-spinning');
		});
	},

	syncDnsLiveTimer: function() {
		var self = this;
		var shouldRun = (this.dnsTab === 'hits' && !this.dnsFrozen && this.ov && this.ov.isWidgetVisible('dns_radar'));
		if (!shouldRun) {
			if (this._dnsLiveTimer) {
				clearInterval(this._dnsLiveTimer);
				this._dnsLiveTimer = null;
			}
			return;
		}
		if (this._dnsLiveTimer) return;
		this._dnsLiveTimer = setInterval(function() {
			if (!document.getElementById('zora-dr-body')) {
				clearInterval(self._dnsLiveTimer);
				self._dnsLiveTimer = null;
				return;
			}
			if (document.hidden || self.dnsTab !== 'hits' || self.dnsFrozen) return;
			self.refreshDnsRadar(true);
		}, 3000);
	},

	updateDnsRadar: function() {
		var ov = this.ov;
		var box = ov.byId('zora-dr-body');
		if (!box) return;
		this.updateDnsRadarHeader();
		this.syncDnsLiveTimer();
		var lang = zi18n.getLang();
		var en = (lang === 'en');
		var d = this.data.dns_radar;

		var tabsEl = ov.byId('zora-dr-tabs');
		if (tabsEl) {
			var self = this;
			var tabLabels = {
				samples: en ? 'DNS Samples' : '学习样本',
				hits: en ? 'Blocked Hits' : '拦截排行'
			};
			tabsEl.querySelectorAll('[data-dr-tab]').forEach(function(b) {
				var k = b.getAttribute('data-dr-tab');
				if (tabLabels[k] && b.textContent !== tabLabels[k]) b.textContent = tabLabels[k];
				b.classList.toggle('is-active', k === self.dnsTab);
			});
		}

		if (!d) {
			safeHtmlPatch(box, '_drSig', 'loading:' + lang, function() {
				return '<div class="clients-empty">' + esc(zi18n.t('common.loading')) + '</div>';
			});
			return;
		}

		var samples = Array.isArray(d.samples) ? d.samples : [];
		var hits = Array.isArray(d.hits) ? d.hits : [];
		var topDomains = Array.isArray(d.top_domains) ? d.top_domains : [];
		var topClients = Array.isArray(d.top_clients) ? d.top_clients : [];
		var series = Array.isArray(d.series) ? d.series : [];
		var curRange = d.range || this.dnsRange || '24h';
		var retDays = Number(d.retention_days || 30);
		var selfTab = this.dnsTab;
		var selfHitsView = this.dnsHitsView || 'top';

		var fmtRuleBadge = function(item) {
			var src = item.source || 'manual';
			var by = String(item.blocked_by || '').trim();
			var rule = String(item.rule || item.domain || '').trim();
			var isSuffix = (rule && item.domain && rule !== item.domain);
			var label = '';
			var cls = 'badge-pill zora-dr-badge';
			if (src === 'feed') {
				label = (en ? 'Feed: ' : '订阅: ') + (by || (item.feed ? ('#' + item.feed) : 'List'));
				cls += ' is-accent';
			} else if (src === 'removed') {
				label = en ? 'Removed' : '规则已移除';
			} else {
				label = by && by !== 'manual' ? ((en ? 'Manual: ' : '手动: ') + by.replace(/^manual:\s*/, '')) : (en ? 'Manual' : '手动规则');
			}
			var tip = label + (isSuffix ? (en ? (' (suffix match: ' + rule + ')') : ('（泛子域命中: ' + rule + '）')) : (item.mode === 'hosts' ? (en ? ' (exact hosts)' : '（精确 hosts）') : ''));
			return '<span class="' + cls + '" title="' + esc(tip) + '">' + esc(label) + (isSuffix ? ' *' : '') + '</span>';
		};
		var fmtBucketTime = function(ts) {
			var dt = new Date((Number(ts) || 0) * 1000);
			var p = function(x) { return (x < 10 ? '0' : '') + x; };
			if (curRange === '1h' || curRange === '24h') return p(dt.getHours()) + ':' + p(dt.getMinutes());
			return p(dt.getMonth() + 1) + '-' + p(dt.getDate()) + (curRange === '7d' ? (' ' + p(dt.getHours()) + ':00') : '');
		};

		var self2 = this;
		var bindDrActionHandlers = function(root) {
			root.querySelectorAll('[data-dr-block]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var dom = btn.getAttribute('data-dr-block');
					if (!dom) return;
					btn.disabled = true;
					zrpc.callDomainAdd(dom).then(function() {
						toast((en ? 'Blocked domain ' : '已拦截域名 ') + dom, 'ok');
						return self2.refreshDnsRadar(false);
					}).catch(function(err) {
						btn.disabled = false;
						toast((en ? 'Block domain failed: ' : '拦截域名失败: ') + (err.message || ''), 'danger');
					});
				});
			});
			root.querySelectorAll('[data-dr-allow]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var dom = btn.getAttribute('data-dr-allow');
					if (!dom) return;
					btn.disabled = true;
					zrpc.callDomainAllow(dom, 'unblocked from hits').then(function() {
						toast(zi18n.t('dom.toast_allowed', { domain: dom }), 'ok');
						return self2.refreshDnsRadar(false);
					}).catch(function(err) {
						btn.disabled = false;
						toast(zi18n.t('dom.toast_allow_failed', { msg: (err && err.message) || '' }), 'danger');
					});
				});
			});
			var onBtn = root.querySelector('#zora-dr-log-on');
			if (onBtn) {
				onBtn.addEventListener('click', function() {
					onBtn.disabled = true;
					zrpc.callDomainToggleLog('1').then(function() {
						toast(en ? 'Enabled Dnsmasq block hit stats' : '已开启 Dnsmasq 拦截命中统计', 'ok');
						return self2.refreshDnsRadar(false);
					}).catch(function(err) {
						onBtn.disabled = false;
						toast((en ? 'Enable failed: ' : '开启失败: ') + (err.message || ''), 'danger');
					});
				});
			}
			var offBtn = root.querySelector('#zora-dr-log-off');
			if (offBtn) {
				offBtn.addEventListener('click', function() {
					offBtn.disabled = true;
					zrpc.callDomainToggleLog('0').then(function() {
						toast(en ? 'Disabled Dnsmasq query log (zero I/O)' : '已关闭 Dnsmasq 查询日志（零 I/O 模式）', 'ok');
						return self2.refreshDnsRadar(false);
					}).catch(function(err) {
						offBtn.disabled = false;
						toast((en ? 'Disable failed: ' : '关闭失败: ') + (err.message || ''), 'danger');
					});
				});
			}
		};

		/* Keep segmented controls mounted separately in Hits mode so the sliding
		   glass .seg-thumb never resets during 3-second live refreshes. */
		var showHitsControls = (selfTab === 'hits' && d.feature_enabled !== false && d.domain_log);
		if (showHitsControls) {
			if (!box.querySelector('#zora-dr-controls')) {
				box._drSig = '';
				box.innerHTML =
					'<div id="zora-dr-controls" class="zora-dr-controls">' +
						'<div class="seg-control zora-mini-seg" id="zora-dr-range-seg">' +
							[
								{ k: '1h',  l: en ? '1h' : '1小时' },
								{ k: '24h', l: en ? '24h' : '24小时' },
								{ k: '7d',  l: en ? '7d' : '7天' },
								{ k: '30d', l: en ? '30d' : '30天' },
								{ k: 'all', l: en ? 'All' : '全部' }
							].map(function(r) {
								return '<button type="button" class="seg-btn' + (curRange === r.k ? ' is-active' : '') + '" data-dr-range="' + r.k + '">' + esc(r.l) + '</button>';
							}).join('') +
						'</div>' +
						'<div class="zora-dr-controls-right">' +
							'<div class="seg-control zora-mini-seg" id="zora-dr-view-seg">' +
								[
									{ k: 'top', l: en ? 'Top' : '排行' },
									{ k: 'log', l: en ? 'Log' : '明细' }
								].map(function(v) {
									return '<button type="button" class="seg-btn' + (selfHitsView === v.k ? ' is-active' : '') + '" data-dr-view="' + v.k + '">' + esc(v.l) + '</button>';
								}).join('') +
							'</div>' +
							'<button type="button" class="btn-ghost is-xs" id="zora-dr-log-off">' + (en ? 'Disable' : '关闭统计') + '</button>' +
						'</div>' +
					'</div>' +
					'<div id="zora-dr-panel"></div>';
				box.querySelectorAll('[data-dr-range]').forEach(function(btn) {
					btn.addEventListener('click', function() {
						var rng = btn.getAttribute('data-dr-range') || '24h';
						if (self2.dnsRange === rng) return;
						self2.dnsRange = rng;
						box.querySelectorAll('[data-dr-range]').forEach(function(b) {
							b.classList.toggle('is-active', b.getAttribute('data-dr-range') === rng);
						});
						self2.refreshDnsRadar(false);
					});
				});
				box.querySelectorAll('[data-dr-view]').forEach(function(btn) {
					btn.addEventListener('click', function() {
						var vw = btn.getAttribute('data-dr-view') || 'top';
						self2.dnsHitsView = vw;
						box.querySelectorAll('[data-dr-view]').forEach(function(b) {
							b.classList.toggle('is-active', b.getAttribute('data-dr-view') === vw);
						});
						self2.updateDnsRadar();
					});
				});
				var offCtrl = box.querySelector('#zora-dr-log-off');
				if (offCtrl) {
					offCtrl.addEventListener('click', function() {
						offCtrl.disabled = true;
						zrpc.callDomainToggleLog('0').then(function() {
							toast(en ? 'Disabled Dnsmasq query log (zero I/O)' : '已关闭 Dnsmasq 查询日志（零 I/O 模式）', 'ok');
							return self2.refreshDnsRadar(false);
						}).catch(function(err) {
							offCtrl.disabled = false;
							toast((en ? 'Disable failed: ' : '关闭失败: ') + (err.message || ''), 'danger');
						});
					});
				}
			} else {
				var activeRng = this.dnsRange || curRange;
				box.querySelectorAll('[data-dr-range]').forEach(function(b) {
					b.classList.toggle('is-active', b.getAttribute('data-dr-range') === activeRng);
				});
				box.querySelectorAll('[data-dr-view]').forEach(function(b) {
					b.classList.toggle('is-active', b.getAttribute('data-dr-view') === selfHitsView);
				});
			}

			var panel = box.querySelector('#zora-dr-panel');
			if (!panel) return;
			var domRank = [];
			if (topDomains.length) {
				domRank = topDomains.slice(0, 15);
			} else {
				var domCounts = {};
				hits.forEach(function(h) {
					if (!h || !h.domain) return;
					if (!domCounts[h.domain]) {
						domCounts[h.domain] = {
							domain: h.domain,
							count: 0,
							rule: h.rule || h.domain,
							source: h.source || 'manual',
							blocked_by: h.blocked_by || '',
							mode: h.mode || ''
						};
					}
					domCounts[h.domain].count += 1;
				});
				domRank = Object.keys(domCounts).map(function(k) { return domCounts[k]; })
					.sort(function(a, b) { return b.count - a.count; }).slice(0, 15);
			}
			var panelSig = [
				lang, curRange, selfHitsView, this.dnsFrozen ? 1 : 0,
				Number(d.hit_count || hits.length), retDays,
				series.map(function(b) { return Number(b.count || 0); }).join('.'),
				domRank.map(function(item) { return item.domain + '~' + item.count + '~' + (item.blocked_by || '') + '~' + (item.rule || ''); }).join(','),
				hits.slice(0, 25).map(function(h) { return (h.ts || 0) + '~' + (h.domain || '') + '~' + (h.ip || '') + '~' + (h.blocked_by || ''); }).join(','),
				topClients.slice(0, 6).map(function(c) { return (c.name || c.ip || '') + '~' + Number(c.count || 0); }).join(',')
			].join('|');
			var panelPatched = safeHtmlPatch(panel, '_drPanelSig', panelSig, function() {
				var maxBar = 1;
				for (var bi = 0; bi < series.length; bi++) {
					var bc = Number(series[bi].count || 0);
					if (bc > maxBar) maxBar = bc;
				}
				var axisHtml = '';
				if (series.length >= 3) {
					var midIdx = Math.floor(series.length / 2);
					axisHtml = '<div class="zora-dr-axis mono tabular">' +
						'<span>' + esc(fmtBucketTime(series[0].ts)) + '</span>' +
						'<span>' + esc(fmtBucketTime(series[midIdx].ts)) + '</span>' +
						'<span>' + esc(fmtBucketTime(series[series.length - 1].ts)) + '</span>' +
					'</div>';
				}
				var trendHtml = series.length ? (
					'<div class="zora-dr-trend-wrap">' +
						'<div class="zora-dr-trend">' +
						series.map(function(b) {
							var c = Number(b.count || 0);
							var hPct = c > 0 ? Math.max(12, Math.round((c / maxBar) * 100)) : 5;
							var barCls = c > 0 ? 'zora-dr-bar is-hit' : 'zora-dr-bar';
							var tip = fmtBucketTime(b.ts) + ' · ' + c + (en ? ' hits' : ' 次拦截');
							return '<span class="' + barCls + '" title="' + esc(tip) + '" style="height:' + hPct + '%;"></span>';
						}).join('') +
						'</div>' +
						axisHtml +
					'</div>'
				) : '';
				var liveDot = self2.dnsFrozen
					? '<span class="zora-status-dot" style="background:var(--warn);"></span>'
					: '<span class="zora-status-dot is-pulse" style="background:var(--ok);"></span>';
				var metaHtml = '<div class="zora-dr-meta tabular">' +
					'<span class="zora-dr-meta-left">' + liveDot +
						'<span>' + esc(en
							? (Number(d.hit_count || hits.length) + ' hits · ' + (self2.dnsFrozen ? 'paused' : 'live 3s') + ' · saved ' + retDays + 'd')
							: ('命中 ' + Number(d.hit_count || hits.length) + ' 次 · ' + (self2.dnsFrozen ? '已暂停' : '实时 3s') + ' · 持久化 ' + retDays + ' 天')) +
						'</span>' +
					'</span>' +
					'<span class="zora-dr-meta-hint">' + esc(en ? '* suffix rule' : '* 泛子域规则') + '</span>' +
				'</div>';
				var listHtml = '';
				if (selfHitsView === 'log') {
					listHtml = hits.length ? '<div class="zora-dr-list">' + hits.slice(0, 25).map(function(h) {
						var dt = new Date((Number(h.ts) || 0) * 1000);
						var p = function(x) { return (x < 10 ? '0' : '') + x; };
						var tsTxt = (curRange === '1h' || curRange === '24h')
							? (p(dt.getHours()) + ':' + p(dt.getMinutes()) + ':' + p(dt.getSeconds()))
							: (p(dt.getMonth() + 1) + '-' + p(dt.getDate()) + ' ' + p(dt.getHours()) + ':' + p(dt.getMinutes()));
						var cliLbl = stripEmoji(h.name) || h.ip || '-';
						return '<div class="zora-dr-row zora-dr-log-row">' +
							'<span class="zora-audit-time mono tabular">' + esc(tsTxt) + '</span>' +
							'<span class="mono zora-dr-host" title="' + esc((h.domain || '') + ' ← ' + cliLbl + ' (' + (h.ip || '') + ')') + '">' + esc(h.domain || '-') + '</span>' +
							fmtRuleBadge(h) +
							'<span class="zora-dr-cli mono" title="' + esc(cliLbl + ' (' + (h.ip || '') + ')') + '">' + esc(cliLbl) + '</span>' +
							'<button type="button" class="btn-ghost is-xs is-bare is-ok-txt" data-dr-allow="' + esc(h.domain || '') + '" style="flex-shrink:0;" title="' + esc(zi18n.t('dom.allow_title', { domain: h.domain || '' })) + '">' + esc(zi18n.t('dom.allow')) + '</button>' +
						'</div>';
					}).join('') + '</div>' : '<div class="clients-empty">' + (en ? 'No blocked hits in this window' : '当前时间窗口内暂无拦截明细') + '</div>';
				} else {
					listHtml = domRank.length ? '<div class="zora-dr-list">' + domRank.map(function(item) {
						return '<div class="zora-dr-row">' +
							'<span class="mono zora-dr-host" title="' + esc(item.domain + (item.rule && item.rule !== item.domain ? ('\nrule: ' + item.rule) : '')) + '">' + esc(item.domain) + '</span>' +
							fmtRuleBadge(item) +
							'<span class="badge-pill is-danger tabular" style="flex-shrink:0;">' + item.count + (en ? ' hits' : ' 次') + '</span>' +
							'<button type="button" class="btn-ghost is-xs is-bare is-ok-txt" data-dr-allow="' + esc(item.domain) + '" style="flex-shrink:0;" title="' + esc(zi18n.t('dom.allow_title', { domain: item.domain })) + '">' + esc(zi18n.t('dom.allow')) + '</button>' +
						'</div>';
					}).join('') + '</div>' : '<div class="clients-empty">' + (en ? 'Query log enabled; no blocklist hits in this window' : '已开启日志，当前窗口暂无黑名单域名命中') + '</div>';
				}
				return metaHtml + trendHtml + listHtml + (topClients.length ? (
					'<div style="margin-top:8px;">' +
						'<div class="zora-field-label">' + (en ? 'Top Blocked Clients' : '高频拦截终端') + '</div>' +
						'<div class="zora-chip-list">' + topClients.slice(0, 6).map(function(c) {
							var lbl = stripEmoji(c.name) || c.ip || '-';
							return '<span class="zora-chip mono">' + esc(lbl) + ' · ' + Number(c.count || 0) + '</span>';
						}).join('') + '</div>' +
					'</div>'
				) : '');
			});
			if (panelPatched) bindDrActionHandlers(panel);
			return;
		}

		var tabDataSig = samples.map(function(s) {
			return (s.host || '') + '~' + (s.ip || '') + '~' + (s.app || '') + '~' + fmtClockShort(s.ts);
		}).join(',');
		var drSig = [
			lang,
			selfTab,
			d.feature_enabled === false ? 0 : 1,
			d.dnssec_proxy ? 1 : 0,
			d.dns_learn_active ? 1 : 0,
			d.dns_learn_reason || '',
			Number(d.learned_count || 0),
			d.domain_log ? 1 : 0,
			tabDataSig
		].join('|');

		var patched = safeHtmlPatch(box, '_drSig', drSig, function() {
			var dnssecOk = !!d.dnssec_proxy;
			var learnOk = !!d.dns_learn_active;
			var healthDot = (dnssecOk && learnOk) ? 'var(--ok)' : 'var(--warn)';
			var dnssecTxt = dnssecOk
				? (en ? 'DNSSEC Passed' : 'DNSSEC 已透传')
				: (en ? 'DNSSEC Off' : 'DNSSEC 未开启');
			var learnTxt = learnOk
				? (en ? ('DNS Learn ' + Number(d.learned_count || 0) + ' IPs') : ('DNS 学习 ' + Number(d.learned_count || 0) + ' IP'))
				: (en ? ('DNS Learn ' + (d.dns_learn_reason || 'Off')) : ('DNS 学习 ' + (d.dns_learn_reason || '未启用')));

			var statusStrip =
				'<div class="zora-dr-health tabular" style="gap:6px;flex-wrap:nowrap;overflow:hidden;font-size:11.5px;color:var(--ink-secondary);margin-bottom:8px;">' +
					'<span class="zora-status-dot" style="background:' + healthDot + ';"></span>' +
					'<span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="' + esc(dnssecTxt + ' · ' + learnTxt) + '">' +
						'<span style="color:' + (dnssecOk ? 'var(--ink-primary)' : 'var(--warn)') + ';font-weight:500;">' + esc(dnssecTxt) + '</span>' +
						'<span style="opacity:0.38;margin:0 5px;">·</span>' +
						'<span style="color:' + (learnOk ? 'var(--ink-secondary)' : 'var(--warn)') + ';">' + esc(learnTxt) + '</span>' +
					'</span>' +
				'</div>';
			var bodyHtml = '';

			if (selfTab === 'samples') {
				if (!samples.length) {
					bodyHtml = '<div class="clients-empty">' + esc(d.dns_learn_active
						? (en ? 'No passive DNS samples yet (waiting for domestic CDN lookups)' : '暂无被动 DNS 学习样本（等待国内 CDN 解析）')
						: (d.dns_learn_reason || (en ? 'Passive DNS learning disabled' : '被动 DNS 学习未启用'))) + '</div>';
				} else {
					bodyHtml = '<div class="zora-dr-list">' + samples.map(function(s) {
						var appLabel = stripEmoji(s.app) || s.app || '';
						var host = String(s.host || '').trim();
						return '<div class="zora-dr-row">' +
							'<span class="mono zora-dr-host" title="' + esc(host) + '">' + esc(host || '-') + '</span>' +
							'<span class="zora-lf-arrow">' + SVG_ARROW_RIGHT + '</span>' +
							'<span class="mono zora-dr-ip">' + esc(s.ip || '-') + '</span>' +
							(appLabel ? '<span style="font-size:11px;font-weight:600;color:var(--accent);white-space:nowrap;flex-shrink:0;">' + esc(appLabel) + '</span>' : '') +
							'<span class="zora-audit-time mono tabular">' + fmtClockShort(s.ts) + '</span>' +
							(host ? '<button type="button" class="btn-ghost is-xs is-bare is-danger-txt" data-dr-block="' + esc(host) + '" style="flex-shrink:0;" title="' + esc(en ? ('Block ' + host) : ('拦截域名 ' + host)) + '">' + (en ? 'Block' : '拦截') + '</button>' : '') +
						'</div>';
					}).join('') + '</div>';
				}
			} else if (d.feature_enabled === false) {
				bodyHtml = '<div class="clients-empty">' + esc(en ? 'DNS Radar module is disabled in System → Modules.' : 'DNS 命中雷达已在「系统 → 功能模块」中停用') + '</div>';
			} else {
				bodyHtml = '<div class="zora-dr-off-box">' +
					'<div class="zora-muted-note">' + (en ? 'Dnsmasq query log disabled (zero extra I/O)' : '未开启 Dnsmasq 查询日志（零额外 I/O 模式）') + '</div>' +
					'<button type="button" class="btn-tactile" id="zora-dr-log-on">' + (en ? 'Enable Hit Stats' : '开启拦截统计') + '</button>' +
				'</div>';
			}

			return statusStrip + bodyHtml;
		});

		if (!patched) return;
		bindDrActionHandlers(box);
	},

	/* ======================================================================
	   7. DEVICE GROUPS & ONE-CLICK CURFEW
	   ====================================================================== */
	refreshGroupsCurfew: function() {
		var self = this;
		return Promise.all([
			safeCall(zrpc.callGroupList()),
			safeCall(zrpc.callPortList()),
			safeCall(zrpc.callPortPresets())
		]).then(function(res) {
			self.data.groups_curfew = {
				groups: (res[0] && res[0].groups) || [],
				ports: (res[1] && res[1].rules) || [],
				presets: (res[2] && res[2].presets) || []
			};
			self.updateGroupsCurfew();
		});
	},

	updateGroupsCurfew: function() {
		var ov = this.ov;
		var box = ov.byId('zora-gc-body');
		if (!box) return;
		var lang = zi18n.getLang();
		var en = (lang === 'en');

		var addBtn = ov.byId('zora-gc-add-btn');
		if (addBtn && (addBtn._gcLang !== lang || !addBtn.childNodes.length)) {
			addBtn.innerHTML = SVG_PLUS + '<span>' + (en ? 'New Group' : '新建分组') + '</span>';
			addBtn._gcLang = lang;
		}

		var d = this.data.groups_curfew;
		if (!d) {
			safeHtmlPatch(box, '_gcSig', 'loading:' + lang, function() {
				return '<div class="clients-empty">' + esc(zi18n.t('common.loading')) + '</div>';
			});
			return;
		}

		var groups = Array.isArray(d.groups) ? d.groups : [];
		if (!groups.length) {
			if (safeHtmlPatch(box, '_gcSig', 'empty:' + lang, function() {
				return '<div class="zora-empty" style="display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;">' +
					'<div class="zora-muted-note">' + (en ? 'No device groups yet (e.g. Kids, IoT, Living Room)' : '尚未创建设备分组（如：儿童设备、IoT、客厅影音）') + '</div>' +
					'<button type="button" class="btn-ghost is-sm is-bare is-accent-txt" id="zora-gc-create-first">' + (en ? 'Create a group' : '立即创建分组') + '</button>' +
				'</div>';
			})) {
				var firstBtn = ov.byId('zora-gc-create-first');
				var self0 = this;
				if (firstBtn) firstBtn.addEventListener('click', function() { self0.openGroupDrawer(null); });
			}
			return;
		}

		var invByMac = {};
		(ov.devInv || []).forEach(function(dv) {
			if (dv && dv.mac) invByMac[String(dv.mac).toLowerCase()] = dv;
		});
		var nowSec = Math.floor(Date.now() / 1000);

		var groupStates = groups.map(function(g) {
			var macs = Array.isArray(g.macs) ? g.macs : [];
			var blockedMacs = [];
			var maxRemMin = 0;
			macs.forEach(function(m) {
				var dv = invByMac[String(m).toLowerCase()];
				if (dv && dv.blocked) {
					blockedMacs.push(m);
					if (dv.blocked_until && Number(dv.blocked_until) > nowSec) {
						var rem = Math.max(1, Math.ceil((Number(dv.blocked_until) - nowSec) / 60));
						if (rem > maxRemMin) maxRemMin = rem;
					}
				}
			});
			return { g: g, macs: macs, blockedMacs: blockedMacs, maxRemMin: maxRemMin };
		});

		var gcSig = lang + '|' + groupStates.map(function(gs) {
			return [
				gs.g.id, gs.g.name || '', gs.macs.length,
				gs.blockedMacs.length, gs.maxRemMin,
				gs.macs.join(','), gs.blockedMacs.join(',')
			].join('~');
		}).join('|');

		var patched = safeHtmlPatch(box, '_gcSig', gcSig, function() {
			return '<div class="zora-gc-list">' + groupStates.map(function(gs) {
				var g = gs.g;
				var macs = gs.macs;
				var blockedMacs = gs.blockedMacs;
				var maxRemMin = gs.maxRemMin;

				var statusBadge = '';
				if (blockedMacs.length > 0) {
					statusBadge = maxRemMin > 0
						? ('<span class="badge-pill is-danger tabular">' + (en ? ('Curfew · ' + maxRemMin + 'm left') : ('宵禁中 · 剩余 ' + maxRemMin + ' 分钟')) + '</span>')
						: ('<span class="badge-pill is-danger tabular">' + (en ? 'Blocked (' : '断网中 (') + blockedMacs.length + '/' + macs.length + ')</span>');
				} else {
					statusBadge = '<span class="badge-pill is-ok">' + (en ? 'Active' : '正常') + '</span>';
				}

				return '<div class="zora-gc-card">' +
					'<div class="zora-gc-top">' +
						'<div class="zora-gc-title-wrap">' +
							'<span class="zora-gc-name">' + esc(stripEmoji(g.name) || g.name || (en ? 'Unnamed Group' : '未命名分组')) + '</span>' +
							'<span class="badge-pill tabular">' + macs.length + (en ? ' devices' : ' 台设备') + '</span>' +
						'</div>' +
						statusBadge +
					'</div>' +
					'<div class="zora-gc-acts">' +
						'<span class="zora-gc-curfew-lbl" title="' + (en ? 'Temporarily block WAN internet for all devices in this group' : '对该分组内所有终端执行一键临时断网，到期自动恢复') + '">' + (en ? 'Curfew' : '断网宵禁') + '</span>' +
						'<button type="button" class="micro-pill is-xs" data-gc-curfew="' + esc(String(g.id)) + '" data-gc-mins="30"' + (!macs.length ? ' disabled title="' + (en ? 'No devices in group' : '分组内暂无终端') + '"' : ' title="' + (en ? 'Block group internet for 30 minutes (auto-unblocks)' : '将该组终端临时断网 30 分钟，到期自动恢复') + '"') + '>' + (en ? '30m' : '30分') + '</button>' +
						'<button type="button" class="micro-pill is-xs" data-gc-curfew="' + esc(String(g.id)) + '" data-gc-mins="120"' + (!macs.length ? ' disabled title="' + (en ? 'No devices in group' : '分组内暂无终端') + '"' : ' title="' + (en ? 'Block group internet for 2 hours (auto-unblocks)' : '将该组终端临时断网 2 小时，到期自动恢复') + '"') + '>' + (en ? '2h' : '2小时') + '</button>' +
						'<button type="button" class="micro-pill is-xs" data-gc-curfew="' + esc(String(g.id)) + '" data-gc-mins="morning"' + (!macs.length ? ' disabled title="' + (en ? 'No devices in group' : '分组内暂无终端') + '"' : ' title="' + (en ? 'Block group internet until 07:00 tomorrow (auto-unblocks)' : '将该组终端断网至次日 07:00，到期自动恢复') + '"') + '>' + (en ? 'Until 7am' : '至明早') + '</button>' +
						(blockedMacs.length > 0
							? '<button type="button" class="micro-pill is-xs is-live" data-gc-release="' + esc(String(g.id)) + '">' + (en ? 'Release' : '解除') + '</button>'
							: '') +
						'<button type="button" class="btn-ghost is-xs" data-gc-edit="' + esc(String(g.id)) + '" style="margin-left:auto;">' + zi18n.t('common.edit') + '</button>' +
					'</div>' +
				'</div>';
			}).join('') + '</div>';
		});

		if (!patched) return;

		var self = this;
		box.querySelectorAll('[data-gc-curfew]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var gid = btn.getAttribute('data-gc-curfew');
				var rawM = btn.getAttribute('data-gc-mins');
				var mins = rawM;
				if (rawM === 'morning') {
					var nowDt = new Date();
					var tgtDt = new Date(nowDt);
					tgtDt.setHours(7, 0, 0, 0);
					if (tgtDt <= nowDt) tgtDt.setDate(tgtDt.getDate() + 1);
					mins = String(Math.max(5, Math.ceil((tgtDt.getTime() - nowDt.getTime()) / 60000)));
				}
				btn.disabled = true;
				zrpc.callCurfew(gid, mins).then(function(res) {
					var m = res.minutes || mins;
					var b = res.blocked || 0;
					toast(en ? ('Curfew active for ' + m + 'm (' + b + ' devices)') : ('已对分组执行 ' + m + ' 分钟宵禁 (' + b + ' 台)'), 'warn');
					return self.ov.fetchAllDashboardData(true);
				}).then(function() {
					self.ov.updateAllWidgets(true);
				}).catch(function(err) {
					btn.disabled = false;
					toast((en ? 'Curfew failed: ' : '宵禁执行失败: ') + (err.message || ''), 'danger');
				});
			});
		});

		box.querySelectorAll('[data-gc-release]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var gid = btn.getAttribute('data-gc-release');
				var grp = groups.find(function(x) { return String(x.id) === String(gid); });
				if (!grp) return;
				var toUnblock = (grp.macs || []).filter(function(m) {
					var dv = invByMac[String(m).toLowerCase()];
					return dv && dv.blocked;
				});
				if (!toUnblock.length) return;
				btn.disabled = true;
				Promise.all(toUnblock.map(function(m) { return zrpc.callUnblock(m); })).then(function() {
					toast(en ? ('Released curfew (' + toUnblock.length + ' devices)') : ('已解除分组宵禁 (' + toUnblock.length + ' 台)'), 'ok');
					return self.ov.fetchAllDashboardData(true);
				}).then(function() {
					self.ov.updateAllWidgets(true);
				}).catch(function(err) {
					btn.disabled = false;
					toast((en ? 'Release failed: ' : '解除失败: ') + (err.message || ''), 'danger');
				});
			});
		});

		box.querySelectorAll('[data-gc-edit]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var gid = btn.getAttribute('data-gc-edit');
				var grp = groups.find(function(x) { return String(x.id) === String(gid); });
				if (grp) self.openGroupDrawer(grp);
			});
		});
	},

	mountGroupDrawer: function() {
		var old = document.getElementById('zora-group-drawer');
		if (old) old.remove();
		var self = this;
		var en = zi18n.isEn();
		var host = document.getElementById('zora-overlays-root') || document.body;
		var drawer = E('aside', {
			'class': 'glass-drawer glass-overlay-panel',
			'id': 'zora-group-drawer',
			'aria-label': en ? 'Device Group & Port Rules' : '设备分组与端口模板配置'
		}, [
			E('div', { 'class': 'sheet-grabber', 'aria-hidden': 'true' }),
			E('div', { 'style': 'display:flex;justify-content:space-between;align-items:flex-start;gap:10px;' }, [
				E('div', {}, [
					E('div', { 'class': 'zora-overlay-title', 'id': 'zora-gd-title' }, en ? 'New Group' : '新建设备分组'),
					E('div', { 'class': 'zora-overlay-sub', 'id': 'zora-gd-sub' }, en ? 'Group clients for curfew and port rules' : '选择终端加入分组，支持一键宵禁与端口管控')
				]),
				E('button', { 'type': 'button', 'class': 'btn-ghost is-sm', 'id': 'zora-gd-close', 'click': function() { self.closeAllOverlays(true); } }, zi18n.t('common.close'))
			]),
			E('div', { 'id': 'zora-gd-body', 'style': 'display:flex;flex-direction:column;gap:12px;flex:1;' })
		]);
		host.appendChild(drawer);
		this.groupDrawerEl = drawer;
		if (window.ZoraShell && typeof window.ZoraShell.bindSheetSwipe === 'function') {
			window.ZoraShell.bindSheetSwipe(drawer, function() { self.closeAllOverlays(true); });
		}
	},

	openGroupDrawer: function(grp) {
		if (!this.groupDrawerEl) return;
		if (window.ZoraShell) window.ZoraShell.closeOverlays();
		var en = zi18n.isEn();
		var isEdit = !!(grp && grp.id != null);
		this.editingGroupId = isEdit ? grp.id : null;

		var closeEl = document.getElementById('zora-gd-close');
		if (closeEl) closeEl.textContent = zi18n.t('common.close');
		document.getElementById('zora-gd-title').textContent = isEdit
			? ((en ? 'Edit Group: ' : '编辑分组: ') + (stripEmoji(grp.name) || grp.name))
			: (en ? 'New Group' : '新建设备分组');
		document.getElementById('zora-gd-sub').textContent = isEdit
			? (en ? 'Update members or apply port rules' : '调整分组成员或下发端口安全模板')
			: (en ? 'Group clients for curfew and port rules' : '编组终端以执行一键宵禁与端口管控');

		var gcData = this.data.groups_curfew || {};
		var presets = Array.isArray(gcData.presets) ? gcData.presets : [];
		var ports = Array.isArray(gcData.ports) ? gcData.ports : [];

		var selectedMap = {};
		if (isEdit && Array.isArray(grp.macs)) {
			grp.macs.forEach(function(m) { selectedMap[String(m).toLowerCase()] = true; });
		}

		var devMap = {};
		var allDevs = [];
		var pushDev = function(mac, host, ip, vendor, dtype, icon) {
			if (!mac) return;
			var ml = String(mac).toLowerCase();
			if (devMap[ml]) {
				if (icon && !devMap[ml].icon) devMap[ml].icon = icon;
				if (dtype && !devMap[ml].device_type) devMap[ml].device_type = dtype;
				if (vendor && !devMap[ml].vendor) devMap[ml].vendor = vendor;
				return;
			}
			var item = {
				mac: ml,
				host: host || '',
				name: stripEmoji(host) || stripEmoji(vendor) || ip || ml,
				ip: ip || '',
				vendor: vendor || '',
				device_type: dtype || '',
				icon: icon || ''
			};
			devMap[ml] = item;
			allDevs.push(item);
		};
		(this.ov.devInv || []).forEach(function(d) { pushDev(d.mac, d.host, d.ip, d.vendor, d.device_type, d.icon); });
		var tDevs = (this.ov.trafficClients && Array.isArray(this.ov.trafficClients.devices)) ? this.ov.trafficClients.devices : [];
		tDevs.forEach(function(d) { pushDev(d.mac, d.name, d.ip, d.vendor, d.device_type, d.icon); });
		if (isEdit && Array.isArray(grp.members)) {
			grp.members.forEach(function(m) { pushDev(m.mac, m.host, m.ip, m.vendor, m.device_type, m.icon); });
		}
		allDevs.sort(function(a, b) {
			var sa = selectedMap[a.mac] ? 0 : 1;
			var sb = selectedMap[b.mac] ? 0 : 1;
			if (sa !== sb) return sa - sb;
			return String(a.name).localeCompare(String(b.name));
		});

		var groupPorts = isEdit ? ports.filter(function(r) { return selectedMap[String(r.mac || '').toLowerCase()]; }) : [];

		var body = document.getElementById('zora-gd-body');
		body.innerHTML =
			(!isEdit ? (
				'<label class="zora-field">' +
					'<span>' + (en ? 'Group Name' : '分组名称') + '</span>' +
					'<input type="text" class="zora-input" id="zora-gd-name" placeholder="' + (en ? 'e.g. Kids / IoT / Living Room' : '例如：儿童设备 / IoT 智能家居') + '">' +
				'</label>'
			) : '') +
			'<div class="switch-row" style="flex-direction:column;align-items:stretch;gap:8px;">' +
				'<span class="switch-title">' + (en ? ('Select Members (' + allDevs.length + ' available)') : ('选择成员终端 (' + allDevs.length + ' 台可选)')) + '</span>' +
				'<div class="zora-gd-dev-list">' +
					(allDevs.length ? allDevs.map(function(d) {
						var chk = !!selectedMap[d.mac];
						return '<label class="zora-gd-dev-item">' +
							'<input type="checkbox" class="zora-gd-chk" value="' + esc(d.mac) + '"' + (chk ? ' checked' : '') + '>' +
							zicons.deviceBadgeHTML(d, 18, 'is-micro') +
							'<span class="zora-gd-dev-name">' + esc(d.name) + '</span>' +
							'<span class="mono zora-muted-note">' + esc(d.ip || d.mac) + '</span>' +
						'</label>';
					}).join('') : '<div class="zora-muted-note">' + (en ? 'No clients available' : '暂无可用终端记录') + '</div>') +
				'</div>' +
			'</div>' +
			(presets.length ? (
				'<div class="switch-row" style="flex-direction:column;align-items:stretch;gap:8px;">' +
					'<span class="switch-title">' + (en ? 'Port Restriction Templates (applied to selected)' : '一键下发端口管控模板（对所选成员生效）') + '</span>' +
					'<div class="zora-day-pills">' +
						presets.map(function(pr) {
							return '<button type="button" class="micro-pill" data-gd-preset="' + esc(pr.name) + '" title="' + esc(pr.ports || '') + '">' + esc(pr.name.toUpperCase()) + ' · ' + esc(pr.ports || '') + '</button>';
						}).join('') +
					'</div>' +
				'</div>'
			) : '') +
			(groupPorts.length ? (
				'<div class="switch-row" style="flex-direction:column;align-items:stretch;gap:6px;">' +
					'<span class="switch-title">' + (en ? ('Member Port Rules (' + groupPorts.length + ')') : ('成员已绑定端口封禁 (' + groupPorts.length + ')')) + '</span>' +
					groupPorts.slice(0, 10).map(function(r) {
						return '<div class="zora-audit-row">' +
							'<span class="badge-pill mono">' + esc(String(r.proto || '').toUpperCase() + '/' + r.port) + '</span>' +
							'<span class="mono zora-audit-ip">' + esc(r.host || r.mac) + '</span>' +
							'<button type="button" class="micro-pill is-xs' + (r.enabled ? ' is-live' : '') + '" data-gd-ptoggle="' + esc(String(r.id)) + '" data-gd-pon="' + (r.enabled ? '0' : '1') + '">' + (r.enabled ? zi18n.t('common.enabled') : zi18n.t('common.disabled')) + '</button>' +
							'<button type="button" class="btn-ghost is-xs is-danger-txt" data-gd-pdel="' + esc(String(r.id)) + '">' + zi18n.t('common.delete') + '</button>' +
						'</div>';
					}).join('') +
				'</div>'
			) : '') +
			'<div style="display:flex;justify-content:space-between;gap:8px;margin-top:auto;padding-top:8px;">' +
				(isEdit ? '<button type="button" class="btn-ghost is-danger-txt" id="zora-gd-del">' + (en ? 'Delete Group' : '删除分组') + '</button>' : '<span></span>') +
				'<button type="button" class="btn-tactile is-primary" id="zora-gd-save">' + (isEdit ? (en ? 'Save Members' : '保存成员变更') : (en ? 'Create Group' : '创建分组')) + '</button>' +
			'</div>';

		var getCheckedMacs = function() {
			var arr = [];
			body.querySelectorAll('.zora-gd-chk:checked').forEach(function(cb) {
				arr.push(cb.value);
			});
			return arr.join(',');
		};

		var self = this;
		var saveBtn = document.getElementById('zora-gd-save');
		saveBtn.addEventListener('click', function() {
			var macsStr = getCheckedMacs();
			saveBtn.disabled = true;
			var p;
			if (isEdit) {
				p = zrpc.callGroupSet(String(grp.id), macsStr);
			} else {
				var nameInp = document.getElementById('zora-gd-name');
				var gName = stripEmoji(nameInp ? nameInp.value.trim() : '');
				if (!gName) {
					saveBtn.disabled = false;
					toast(en ? 'Enter a group name' : '请输入分组名称', 'warn');
					return;
				}
				p = zrpc.callGroupAdd(gName, macsStr);
			}
			p.then(function() {
				toast(isEdit ? (en ? 'Group updated' : '分组已更新') : (en ? 'Group created' : '分组已创建'), 'ok');
				self.closeAllOverlays(true);
				return self.refreshGroupsCurfew();
			}).catch(function(err) {
				saveBtn.disabled = false;
				toast((en ? 'Save failed: ' : '保存失败: ') + (err.message || ''), 'danger');
			});
		});

		var delBtn = document.getElementById('zora-gd-del');
		if (delBtn && isEdit) {
			delBtn.addEventListener('click', function() {
				delBtn.disabled = true;
				zrpc.callGroupDel(String(grp.id)).then(function() {
					toast(en ? 'Group deleted' : '已删除分组', 'ok');
					self.closeAllOverlays(true);
					return self.refreshGroupsCurfew();
				}).catch(function(err) {
					delBtn.disabled = false;
					toast((en ? 'Delete failed: ' : '删除失败: ') + (err.message || ''), 'danger');
				});
			});
		}

		body.querySelectorAll('[data-gd-preset]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var macsStr = getCheckedMacs();
				if (!macsStr) {
					toast(en ? 'Select at least one member device first' : '请先勾选至少一台成员设备', 'warn');
					return;
				}
				var preset = btn.getAttribute('data-gd-preset');
				btn.disabled = true;
				zrpc.callPortTemplate(macsStr, preset).then(function(res) {
					toast(en ? ('Applied ' + preset + ' template (' + (res.added || 0) + ' added)') : ('已下发 ' + preset + ' 端口模板 (新增 ' + (res.added || 0) + ' 条)'), 'ok');
					return self.refreshGroupsCurfew();
				}).then(function() {
					var latestGrp = (self.data.groups_curfew && self.data.groups_curfew.groups || []).find(function(x) {
						return String(x.id) === String(grp && grp.id);
					});
					if (latestGrp) self.openGroupDrawer(latestGrp);
				}).catch(function(err) {
					btn.disabled = false;
					toast((en ? 'Apply template failed: ' : '下发模板失败: ') + (err.message || ''), 'danger');
				});
			});
		});

		body.querySelectorAll('[data-gd-ptoggle]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var pid = btn.getAttribute('data-gd-ptoggle');
				var pon = btn.getAttribute('data-gd-pon');
				btn.disabled = true;
				zrpc.callPortToggle(pid, pon).then(function() {
					toast(en ? 'Port rule toggled' : '端口规则状态已切换', 'ok');
					return self.refreshGroupsCurfew();
				}).then(function() {
					var latestGrp = (self.data.groups_curfew && self.data.groups_curfew.groups || []).find(function(x) {
						return String(x.id) === String(grp && grp.id);
					});
					if (latestGrp) self.openGroupDrawer(latestGrp);
				}).catch(function(err) {
					btn.disabled = false;
					toast((en ? 'Toggle failed: ' : '切换失败: ') + (err.message || ''), 'danger');
				});
			});
		});

		body.querySelectorAll('[data-gd-pdel]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var pid = btn.getAttribute('data-gd-pdel');
				btn.disabled = true;
				zrpc.callPortDel(pid).then(function() {
					toast(en ? 'Port rule deleted' : '已删除端口规则', 'ok');
					return self.refreshGroupsCurfew();
				}).then(function() {
					var latestGrp = (self.data.groups_curfew && self.data.groups_curfew.groups || []).find(function(x) {
						return String(x.id) === String(grp && grp.id);
					});
					if (latestGrp) self.openGroupDrawer(latestGrp);
				}).catch(function(err) {
					btn.disabled = false;
					toast((en ? 'Delete failed: ' : '删除失败: ') + (err.message || ''), 'danger');
				});
			});
		});

		var scrim = document.getElementById('zora-scrim');
		if (scrim) scrim.classList.add('is-open');
		document.body.classList.add('zora-overlay-lock');
		this.groupDrawerEl.classList.add('is-open');
	}
});
