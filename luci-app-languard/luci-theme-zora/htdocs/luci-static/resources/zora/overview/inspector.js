'use strict';
'require baseclass';
'require zora.dom as dom';
'require zora.i18n as zi18n';
'require zora.rpc as zrpc';
'require zora.icons as zicons';
'require zora.ui_controls as zui';
'require zora.overview.format as F';

var esc = dom.esc, asArr = dom.asArr, prefersReducedMotion = dom.prefersReducedMotion;
var setTextIf = dom.setTextIf, triggerTransientAnim = dom.triggerTransientAnim, hRow = dom.row;
var fmtBytes = zrpc.fmtBytes, fmtRate = zrpc.fmtRate, toast = zrpc.toast;
var T = F.T, Ltxt = F.Ltxt, hBtn = F.hBtn, makeIconBtn = F.makeIconBtn;
var formatAppName = F.formatAppName, ingressTagHtml = F.ingressTagHtml;
var SVG_ARROW_LEFT = F.SVG_ARROW_LEFT, SVG_EDIT_PEN = F.SVG_EDIT_PEN;

function confirmIdentityAction(message, opts) {
	var o = Object.assign({ message: message }, opts || {});
	if (typeof window !== 'undefined' && window && window.ZoraShell && typeof window.ZoraShell.confirm === 'function') return window.ZoraShell.confirm(o);
	return Promise.resolve(typeof window !== 'undefined' && typeof window.confirm === 'function' ? window.confirm(message) : false);
}

return baseclass.extend({
	mountDeviceDrawer: function() {
		var old = dom.byId('zora-device-drawer');
		if (old) old.remove();
		var self = this, host = dom.byId('zora-overlays-root') || document.body;
		var backBtn = makeIconBtn(SVG_ARROW_LEFT, 'zora-insp-back', T('ep.back'), function(ev) { ev.stopPropagation(); self.popInspector(); }, { 'id': 'zora-insp-back', 'hidden': '' });
		var drawer = E('aside', { 'class': 'glass-drawer glass-overlay-panel', 'id': 'zora-device-drawer', 'aria-label': Ltxt('设备详情与策略控制', 'Client Inspector & Policy') }, [
			E('div', { 'class': 'sheet-grabber', 'aria-hidden': 'true' }),
			E('div', { 'class': 'zora-insp-head-wrap' }, [
				E('div', { 'class': 'zora-insp-head' }, [
					E('div', { 'class': 'zora-insp-head-left' }, [
						backBtn,
						E('button', { 'type': 'button', 'class': 'zora-insp-icon-btn', 'id': 'zora-insp-icon-btn', 'title': T('icon.change'), 'aria-label': T('icon.change'), 'aria-expanded': 'false', 'aria-haspopup': 'true', 'click': function(ev) { ev.stopPropagation(); self.toggleIconPicker(); } }),
						E('div', { 'class': 'zora-insp-head-text' }, [
							E('div', { 'class': 'zora-insp-title-live' }, [
								E('div', { 'class': 'zora-overlay-title', 'id': 'zora-insp-name' }, '-'),
								E('span', { 'id': 'zora-insp-ingress' }),
								E('span', { 'class': 'zora-insp-rate-slot', 'id': 'zora-insp-rate' })
							]),
							E('div', { 'class': 'zora-overlay-sub mono', 'id': 'zora-insp-meta' }, '-'),
							E('div', { 'class': 'zora-insp-identity', 'id': 'zora-insp-identity', 'hidden': '' })
						])
					]),
					E('button', { 'type': 'button', 'class': 'btn-ghost is-sm', 'id': 'zora-insp-close', 'click': function() { self.closeInspector(true); } }, T('common.close'))
				]),
				E('div', { 'id': 'zora-icon-picker', 'class': 'zora-icon-picker', 'role': 'dialog', 'aria-label': T('icon.change'), 'hidden': '' })
			]),
			E('div', { 'id': 'zora-insp-body', 'style': 'display:flex;flex-direction:column;gap:12px;flex:1;' })
		]);
		host.appendChild(drawer);
		if (window.ZoraShell && window.ZoraShell.bindSheetSwipe) window.ZoraShell.bindSheetSwipe(drawer, function() { self.closeInspector(true); });
		this.drawerEl = drawer;
	},

	renderInspectorAppIconBtn: function(appName, appClass, devInfo) {
		var btn = dom.byId('zora-insp-icon-btn');
		if (!btn) return;
		var label = formatAppName(appName) || appName || '';
		btn.disabled = true; btn.title = label; btn.setAttribute('aria-label', label); btn.setAttribute('aria-expanded', 'false'); btn.innerHTML = '';
		btn.appendChild(zicons.appBadgeEl(appName, appClass || '', 36, 'is-insp'));
		if (devInfo) {
			var sub = document.createElement('span'); sub.className = 'zora-insp-icon-sub'; sub.setAttribute('aria-hidden', 'true');
			sub.appendChild(zicons.deviceBadgeEl(devInfo, 18, 'is-micro')); btn.appendChild(sub);
		}
	},

	renderInspectorIconBtn: function(dev) {
		var btn = dom.byId('zora-insp-icon-btn');
		if (!btn) return;
		var info = this.devInfoFor(dev), canPick = !!(info && info.mac), lbl = canPick ? T('icon.change') : (info.name || '');
		btn.disabled = !canPick; btn.title = lbl; btn.setAttribute('aria-label', lbl); btn.innerHTML = '';
		btn.appendChild(zicons.deviceBadgeEl(info, 36, 'is-insp'));
		if (canPick) { var pen = document.createElement('span'); pen.className = 'zora-insp-icon-edit'; pen.setAttribute('aria-hidden', 'true'); pen.innerHTML = SVG_EDIT_PEN; btn.appendChild(pen); }
	},

	findDevice: function(ip, mac, fallbackDev) {
		var targetIp = ip || '', targetMac = String(mac || '').toLowerCase(), devs = asArr(this.trafficClients && this.trafficClients.devices), raw = null;
		for (var i = 0; i < devs.length; i++) {
			if ((targetIp && devs[i].ip === targetIp) || (targetMac && devs[i].mac && String(devs[i].mac).toLowerCase() === targetMac)) { raw = devs[i]; break; }
		}
		var inv = asArr(this.devInv).find(function(x) {
			var xm = String(x.mac || '').toLowerCase();
			return (targetMac && xm === targetMac) || (targetIp && x.ip === targetIp) || (raw && raw.mac && xm === String(raw.mac).toLowerCase());
		});
		if (!raw && !inv) {
			if (!fallbackDev) return null;
			return {
				ip: fallbackDev.ip || targetIp || '', mac: fallbackDev.mac || mac || '', rawHost: fallbackDev.rawHost || fallbackDev.host || '', host: fallbackDev.rawHost || fallbackDev.host || '',
				vendor: fallbackDev.vendor || '', device_type: fallbackDev.device_type || '', icon: fallbackDev.icon || '',
				ingress: fallbackDev.ingress || '', ingress_tag: fallbackDev.ingress_tag || '',
				name: fallbackDev.name || fallbackDev.host || fallbackDev.vendor || fallbackDev.ip || fallbackDev.mac || '', blocked: !!fallbackDev.blocked, is_new: !!fallbackDev.is_new,
				dn_bps: Number(fallbackDev.dn_bps || 0), up_bps: Number(fallbackDev.up_bps || 0), dn: Number(fallbackDev.dn || ((fallbackDev.direct_dn || 0) + (fallbackDev.proxy_dn || 0))),
				up: Number(fallbackDev.up || ((fallbackDev.direct_up || 0) + (fallbackDev.proxy_up || 0))), direct: Number(fallbackDev.direct || 0), proxy: Number(fallbackDev.proxy || 0),
				conns: Number(fallbackDev.conns || 0), online: !!fallbackDev.online, rule: fallbackDev.rule || null,
				device_id: fallbackDev.device_id || fallbackDev.deviceId || '', identity_mode: fallbackDev.identity_mode || fallbackDev.identityMode || '',
				alias_key: fallbackDev.alias_key || fallbackDev.merge_key || fallbackDev.merge_alias || '', merge_key: fallbackDev.merge_key || '',
				merged: !!fallbackDev.merged, merged_from: fallbackDev.merged_from || null
			};
		}
		if (!raw) {
			return {
				ip: inv.ip || targetIp || '', mac: inv.mac || mac || '', rawHost: inv.host || '', host: inv.host || '', vendor: inv.vendor || '', device_type: inv.device_type || '',
				icon: inv.icon || '', ingress: inv.ingress || (fallbackDev && fallbackDev.ingress) || '', ingress_tag: inv.ingress_tag || (fallbackDev && fallbackDev.ingress_tag) || '',
				name: inv.host || inv.vendor || inv.ip || inv.mac || '', blocked: !!inv.blocked, is_new: !!inv.is_new,
				dn_bps: 0, up_bps: 0, dn: 0, up: 0, direct: 0, proxy: 0, conns: 0, online: !!(inv.online || (fallbackDev && fallbackDev.online)), rule: null,
				device_id: inv.device_id || inv.deviceId || (fallbackDev && (fallbackDev.device_id || fallbackDev.deviceId)) || '',
				identity_mode: inv.identity_mode || inv.identityMode || (fallbackDev && (fallbackDev.identity_mode || fallbackDev.identityMode)) || '',
				alias_key: inv.alias_key || inv.merge_key || inv.merge_alias || (fallbackDev && (fallbackDev.alias_key || fallbackDev.merge_key || fallbackDev.merge_alias)) || '',
				merge_key: inv.merge_key || (fallbackDev && fallbackDev.merge_key) || '',
				merged: !!(inv.merged || (fallbackDev && fallbackDev.merged)), merged_from: inv.merged_from || (fallbackDev && fallbackDev.merged_from) || null
			};
		}
		var rawHost = (inv && inv.host) || '', vendor = (inv && inv.vendor) || '';
		return {
			ip: raw.ip || (inv && inv.ip) || '', mac: raw.mac || (inv && inv.mac) || mac || '', rawHost: rawHost, host: rawHost, vendor: vendor,
			device_type: (inv && inv.device_type) || raw.device_type || '', icon: (inv && inv.icon != null) ? inv.icon : (raw.icon || ''),
			ingress: raw.ingress || (inv && inv.ingress) || (fallbackDev && fallbackDev.ingress) || '', ingress_tag: raw.ingress_tag || (inv && inv.ingress_tag) || (fallbackDev && fallbackDev.ingress_tag) || '',
			name: rawHost || vendor || raw.name || '', blocked: !!(raw.blocked || (inv && inv.blocked)), is_new: !!(inv && inv.is_new),
			dn_bps: raw.dn_bps || 0, up_bps: raw.up_bps || 0, dn: raw.dn || 0, up: raw.up || 0, direct: raw.direct || 0, proxy: raw.proxy || 0, conns: raw.conns || 0, online: !!(raw.online || (inv && inv.online) || (fallbackDev && fallbackDev.online)), rule: raw.rule || null,
			device_id: raw.device_id || raw.deviceId || (inv && (inv.device_id || inv.deviceId)) || (fallbackDev && (fallbackDev.device_id || fallbackDev.deviceId)) || '',
			identity_mode: raw.identity_mode || raw.identityMode || (inv && (inv.identity_mode || inv.identityMode)) || (fallbackDev && (fallbackDev.identity_mode || fallbackDev.identityMode)) || '',
			alias_key: raw.alias_key || raw.merge_key || raw.merge_alias || (inv && (inv.alias_key || inv.merge_key || inv.merge_alias)) || (fallbackDev && (fallbackDev.alias_key || fallbackDev.merge_key || fallbackDev.merge_alias)) || '',
			merge_key: raw.merge_key || (inv && inv.merge_key) || (fallbackDev && fallbackDev.merge_key) || '',
			merged: !!(raw.merged || (inv && inv.merged) || (fallbackDev && fallbackDev.merged)), merged_from: raw.merged_from || (inv && inv.merged_from) || (fallbackDev && fallbackDev.merged_from) || null
		};
	},

	_currentInspEntry: function() { return (this._inspStack && this._inspStack.length) ? this._inspStack[this._inspStack.length - 1] : null; },
	_inspEntryTitle: function(entry) {
		if (!entry) return '';
		if (entry.kind === 'device') { var d = entry.dev || {}; return zrpc.stripEmoji(d.name) || d.ip || d.mac || '-'; }
		if (entry.kind === 'app') return formatAppName(entry.app) || entry.app || '-';
		if (entry.kind === 'devapp') { var a = formatAppName(entry.app) || entry.app || '-', dv = entry.dev || {}, dn = zrpc.stripEmoji(dv.name) || dv.ip || ''; return dn ? (a + ' · ' + dn) : a; }
		return '';
	},

	syncInspectorBackBtn: function() {
		var backBtn = dom.byId('zora-insp-back'), self = this;
		if (!backBtn) return;
		var len = (this._inspStack && this._inspStack.length) || 0;
		if (this._inspBackHideTimer) { clearTimeout(this._inspBackHideTimer); this._inspBackHideTimer = null; }
		if (len > 1) {
			var tip = '← ' + (this._inspEntryTitle(this._inspStack[len - 2]) || T('ep.back'));
			var wasHidden = backBtn.hidden;
			backBtn.hidden = false; if (wasHidden) void backBtn.offsetWidth;
			backBtn.classList.add('is-visible'); backBtn.title = tip; backBtn.setAttribute('aria-label', tip);
		} else {
			backBtn.classList.remove('is-visible');
			if (prefersReducedMotion() || backBtn.hidden) backBtn.hidden = true;
			else this._inspBackHideTimer = setTimeout(function() { self._inspBackHideTimer = null; if (backBtn && !backBtn.classList.contains('is-visible')) backBtn.hidden = true; }, 150);
			backBtn.title = T('ep.back'); backBtn.setAttribute('aria-label', T('ep.back'));
		}
	},

	_openDrawerShell: function() {
		if (!this.drawerEl) return false;
		var self = this;
		if (window.ZoraShell && window.ZoraShell.bindSheetSwipe) window.ZoraShell.bindSheetSwipe(this.drawerEl, function() { self.closeInspector(true); });
		if (!this.drawerEl.classList.contains('is-open')) {
			if (window.ZoraShell) window.ZoraShell.closeOverlays();
			else {
				this.closeTrendDrawer(false); this.closeWidgetDrawer(false); this.closeTimeSliceDrawer(false); this.closeRangePopover(false);
				if (this.zwidgets) this.zwidgets.closeAllOverlays(false);
				if (this.zproxymap) this.zproxymap.closeOverlays(false);
			}
		}
		var scrim = dom.byId('zora-scrim');
		if (scrim) scrim.classList.add('is-open');
		document.body.classList.add('zora-overlay-lock');
		this.drawerEl.classList.add('is-open');
		return true;
	},

	openInspector: function(ip, mac, focusLimits, fallbackDev, initialTab) {
		if (typeof mac === 'boolean') { initialTab = fallbackDev; fallbackDev = focusLimits; focusLimits = mac; mac = ''; }
		var dev = this.findDevice(ip, mac, fallbackDev);
		if (!dev || !this._openDrawerShell()) return;
		this._inspStack = [{ kind: 'device', dev: dev, focusLimits: !!focusLimits, initialTab: (initialTab === 'apps' && !focusLimits) ? 'apps' : 'overview' }];
		this.renderInspectorEntry(this._inspStack[0]); this.drawerEl.scrollTop = 0;
	},

	openAppInspector: function(appName, appClass) {
		var name = String(appName || '').trim();
		if (!name || !this._openDrawerShell()) return;
		this._inspStack = [{ kind: 'app', app: name, appClass: appClass || '', tab: 'devices' }];
		this.renderInspectorEntry(this._inspStack[0]); this.drawerEl.scrollTop = 0;
	},

	pushInspector: function(entry) {
		if (!entry || !this._openDrawerShell()) return;
		if (!Array.isArray(this._inspStack)) this._inspStack = [];
		var cur = this._currentInspEntry();
		if (cur) {
			if (cur.kind === 'device') { cur.initialTab = this._inspTab || 'overview'; cur.focusLimits = false; }
			else if (cur.kind === 'app') cur.tab = this._inspAppTab || 'devices';
		}
		this._inspStack.push(entry); this.renderInspectorEntry(entry, 'push'); this.drawerEl.scrollTop = 0;
	},

	popInspector: function() {
		if (!this._inspStack || this._inspStack.length <= 1) { this.closeInspector(true); return; }
		this._inspStack.pop();
		var top = this._currentInspEntry();
		if (top && top.kind === 'device' && top.dev) top.dev = this.findDevice(top.dev.ip, top.dev.mac, top.dev) || top.dev;
		if (top) { this.renderInspectorEntry(top, 'pop'); if (this.drawerEl) this.drawerEl.scrollTop = 0; }
		else this.closeInspector(true);
	},

	renderInspectorEntry: function(entry, dir) {
		if (!entry) return;
		this.closeIconPicker();
		this._inspHistToken = (this._inspHistToken || 0) + 1; this._inspAppsToken = (this._inspAppsToken || 0) + 1; this._inspEpToken = (this._inspEpToken || 0) + 1;
		this._inspEpRefresh = null; this._inspEpBusy = false; this._inspEpExpanded = {};
		this._inspDevFlowsToken = (this._inspDevFlowsToken || 0) + 1;
		this._inspDevFlowsRefresh = null; this._inspDevFlowsBusy = false; this._inspDevFlowsExpanded = false; this._inspDevFlowsPaused = false;
		this.syncInspectorBackBtn();
		var rateEl = dom.byId('zora-insp-rate'), ingEl = dom.byId('zora-insp-ingress'), metaEl = dom.byId('zora-insp-meta');
		if (rateEl) { rateEl.innerHTML = ''; rateEl._zoraRateHtml = ''; }
		if (ingEl) ingEl.innerHTML = '';
		if (metaEl && metaEl.hasAttribute('data-tip')) metaEl.removeAttribute('data-tip');
		var identityEl = dom.byId('zora-insp-identity');
		if (identityEl) { identityEl.innerHTML = ''; identityEl.hidden = true; }
		if (entry.kind === 'app') this.renderAppInspector(entry);
		else if (entry.kind === 'devapp') this.renderDevAppInspector(entry);
		else this.renderDeviceInspector(entry);
		var bodyEl = dom.byId('zora-insp-body');
		if (bodyEl) triggerTransientAnim(bodyEl, dir === 'push' ? 'zora-insp-push' : (dir === 'pop' ? 'zora-insp-pop' : ''), ['zora-insp-push', 'zora-insp-pop'], 260);
	},

	renderDeviceInspector: function(entry) {
		var dev = entry.dev, focusLimits = !!entry.focusLimits, initialTab = entry.initialTab || 'overview', self = this;
		var devKey = (dev.mac || '') + '|' + (dev.ip || '');
		if (this._inspAppsDevKey !== devKey) { this._inspAppsHour = null; this._inspAppsPinnedHour = null; this._inspAppsDevKey = devKey; }
		this.activeDrawerIp = dev.ip || ''; this.activeDrawerMac = dev.mac || ''; this._activeInspDev = dev;
		var histToken = this._inspHistToken, appsToken = this._inspAppsToken, activeTab = (initialTab === 'apps' && !focusLimits) ? 'apps' : 'overview';
		this._inspTab = activeTab; this._inspAppsLoaded = false; this._inspSchedApp = null;
		var r = dev.rule || {}, initD = Number(r.down_mbps || 0), initU = Number(r.up_mbps || 0), initC = Number(r.ct_limit || 0), initBlocked = !!dev.blocked, blocked = initBlocked;
		var devMacLower = dev.mac ? String(dev.mac).trim().toLowerCase() : '';
		var zw = self.zwidgets || self.widgets;
		var gcCache = (zw && zw.data && zw.data.groups_curfew) ? zw.data.groups_curfew : null;
		var cachedGroups = (gcCache && Array.isArray(gcCache.groups)) ? gcCache.groups : null;
		var groupList = [], initGroupIds = {}, selectedGroupIds = {};
		var dispTitle = zrpc.stripEmoji(dev.name) || dev.ip || dev.mac;
		dom.byId('zora-insp-name').textContent = dispTitle;
		var ingSlot = dom.byId('zora-insp-ingress');
		if (ingSlot) ingSlot.innerHTML = ingressTagHtml(dev);
		dom.byId('zora-insp-meta').textContent = (dev.ip || Ltxt('无 IP', 'No IP')) + (dev.mac ? (' · ' + dev.mac) : (dev.ingress_tag ? (' · ' + Ltxt('隧道接入', 'Tunnel Ingress')) : ''));
		var identityEl = dom.byId('zora-insp-identity');
		var deviceId = String(dev.device_id || dev.deviceId || '').trim();
		var isTunnelPeer = (!dev.mac && !!dev.ingress) || deviceId.indexOf('ing_') === 0;
		var identityMode = String(dev.identity_mode || dev.identityMode || '').trim().toLowerCase();
		var modeNorm = identityMode === 'ip' ? 'ip' : (identityMode === 'mac' ? 'mac' : '');
		var mergeKey = String(dev.alias_key || dev.merge_key || dev.merge_alias || (dev.merge && dev.merge.alias_key) || (Array.isArray(dev.alias_keys) && dev.alias_keys[0]) || '').trim();
		var isMerged = !!(dev.merged || dev.merged_from || mergeKey);
		var isCurrentIdentityInspector = function() {
			if (!self.drawerEl || !self.drawerEl.classList || !self.drawerEl.classList.contains('is-open')) return false;
			var top = (typeof self._currentInspEntry === 'function') ? self._currentInspEntry() : null;
			if (!top || top.kind !== 'device' || !top.dev) return false;
			var topId = String(top.dev.device_id || top.dev.deviceId || '').trim();
			return topId === deviceId;
		};
		var renderIdentityBadges = function() {
			// Keep technical dev_<hash> out of the hero header; shown dimmed inside the bottom identity section.
			if (!identityEl) return;
			identityEl.hidden = true;
			identityEl.innerHTML = '';
		};
		renderIdentityBadges();
		this.renderInspectorIconBtn(dev);

		var bwPresets = [{ v: 0, l: Ltxt('不限 0', 'Unlimited') }, { v: 10, l: '10M' }, { v: 50, l: '50M' }, { v: 100, l: '100M' }, { v: 300, l: '300M' }];
		var ctPresets = [{ v: 0, l: Ltxt('不限 0', 'Unlimited') }, { v: 512, l: '512' }, { v: 1024, l: '1024' }, { v: 2048, l: '2048' }, { v: 4096, l: '4096' }];
		var renderPresets = function(attr, list, cur) {
			return hRow('zora-day-pills', list.map(function(p) { return '<button type="button" class="micro-pill ' + (Number(cur) === p.v ? 'is-live' : '') + '" ' + attr + '="' + p.v + '">' + p.l + '</button>'; }));
		};

		var devIsOnline = !!(dev.online || Number(dev.conns || 0) > 0 || Number(dev.dn_bps || 0) > 0 || Number(dev.up_bps || 0) > 0);
		var forgetTip = devIsOnline ? Ltxt('在线设备不可移除，请先断开或等待离线', 'Online devices cannot be removed; disconnect or wait until offline') : Ltxt('移除该离线终端（保留历史与应用排行）', 'Remove this offline client (keeps history and app rankings)');
		var body = dom.byId('zora-insp-body');
		body.innerHTML =
			hRow('seg-control zora-insp-tabs', [
				hBtn('seg-btn' + (activeTab === 'overview' ? ' is-active' : ''), esc(T('insp.tab_overview')), { role: 'tab', 'aria-selected': String(activeTab === 'overview'), 'data-insp-tab': 'overview' }),
				hBtn('seg-btn' + (activeTab === 'apps' ? ' is-active' : ''), esc(T('insp.tab_apps')), { role: 'tab', 'aria-selected': String(activeTab === 'apps'), 'data-insp-tab': 'apps' })
			], { role: 'tablist' }) +
			'<div id="zora-insp-pane-overview" class="zora-insp-pane' + (activeTab === 'overview' ? '' : ' is-hidden') + '">' +
				'<div class="zora-drawer-kpi-band tabular">' +
					'<div class="zora-drawer-kpi"><strong id="zora-insp-dn" class="zora-dir-dn">' + zicons.ARROW_DN + '<span id="zora-insp-dn-val">' + esc(fmtRate(dev.dn_bps)) + '</span></strong><span class="zora-drawer-kpi-sub">' + esc(T('insp.live_dn_tot')) + '<span id="zora-insp-dn-tot">' + fmtBytes(dev.dn) + '</span></span></div>' +
					'<div class="zora-drawer-kpi"><strong id="zora-insp-up" class="zora-dir-up">' + zicons.ARROW_UP + '<span id="zora-insp-up-val">' + esc(fmtRate(dev.up_bps)) + '</span></strong><span class="zora-drawer-kpi-sub">' + esc(T('insp.live_up_tot')) + '<span id="zora-insp-up-tot">' + fmtBytes(dev.up) + '</span></span></div>' +
				'</div>' +
				'<div class="zora-drawer-stat-bar"><div class="switch-info"><span class="switch-title">' + Ltxt('分流流量分布', 'Traffic Split') + '</span><span class="switch-desc mono" id="zora-insp-split">' + T('common.direct') + ' ' + fmtBytes(dev.direct) + ' · ' + T('common.proxy') + ' ' + fmtBytes(dev.proxy) + '</span></div><span class="z-tag is-mono" id="zora-insp-conns">CT ' + dev.conns + '</span></div>' +
				(dev.ip ? ('<section class="zora-df-wrap" id="zora-insp-liveflows" aria-label="' + esc(T('insp.flows_title')) + '"></section>') : '') +
				'<section class="zora-dh-wrap" id="zora-insp-history" aria-label="' + esc(Ltxt('流量时光轴', 'Traffic Timeline')) + '"></section>' +
				(!dev.mac && dev.ingress ? ('<div class="zora-drawer-stat-bar"><div class="switch-info"><span class="switch-title">' + Ltxt('隧道接入终端', 'Tunnel Ingress Peer') + ' ' + ingressTagHtml(dev) + '</span><span class="switch-desc">' + Ltxt('经由 ' + esc(dev.ingress_tag || dev.ingress) + ' 隧道连入 · 方向按家庭宽带出口统计（访问家里内网影音/NAS 计为宽带上传）', 'Connected via ' + esc(dev.ingress_tag || dev.ingress) + ' tunnel · Directions reflect home WAN exit (LAN media/NAS counts as WAN upload)') + '</span></div><button type="button" class="btn-ghost is-xs" id="zora-insp-tunnel-btn">' + Ltxt('隧道设置', 'Tunnel Settings') + '</button></div>') : '') +
				(dev.mac ? ('<div class="zora-drawer-sec is-divided"><div class="zora-drawer-sec-head"><span>' + Ltxt('设备备注名称', 'Client Alias') + '</span></div><div class="zora-inline-form"><input type="text" class="zora-input" id="zora-insp-rename-inp" value="' + esc(dev.rawHost || '') + '" placeholder="' + esc(dev.vendor ? (Ltxt('输入设备名称 (厂商: ', 'Client name (Vendor: ') + dev.vendor + ')') : Ltxt('输入设备名称，留空清除', 'Enter alias (blank to clear)')) + '"><button type="button" class="btn-tactile" id="zora-insp-rename-btn">' + Ltxt('改名', 'Rename') + '</button></div></div>') : '') +
				((!isTunnelPeer && (deviceId || modeNorm || mergeKey || isMerged || dev.mac || dev.ip)) ? (function() {
					var seenIds = {}, mergeOpts = ['<option value="">' + esc(Ltxt('选择要合并的目标设备…', 'Select target device…')) + '</option>'];
					var addMergeCandidate = function(cand) {
						if (!cand || (!cand.mac && cand.ingress)) return;
						var cid = String(cand.device_id || cand.deviceId || '').trim();
						if (!cid || cid === deviceId || cid.indexOf('ing_') === 0 || seenIds[cid]) return;
						seenIds[cid] = 1;
						var cname = zrpc.stripEmoji(cand.host || cand.name || cand.vendor || '') || cand.ip || cand.mac || cid;
						var cmeta = [cand.ip || '', cand.mac || ''].filter(Boolean).join(' · ');
						mergeOpts.push('<option value="' + esc(cid) + '">' + esc(cname + (cmeta ? (' (' + cmeta + ')') : '')) + '</option>');
					};
					asArr(self.devInv).forEach(addMergeCandidate);
					asArr(self.trafficClients && self.trafficClients.devices).forEach(addMergeCandidate);
					return '<details class="zora-drawer-sec is-divided zora-insp-id-fold" id="zora-insp-identity-box">' +
						'<summary class="zora-insp-id-summary"><span>' + Ltxt('设备身份与合并', 'Device Identity & Merge') + '</span><span class="zora-insp-id-fold-hint mono">' + esc(modeNorm || '') + '</span></summary>' +
						'<div class="zora-insp-id-body">' +
							'<div class="zora-insp-id-meta-row">' +
								'<span class="zora-muted-note mono zora-insp-id-meta" id="zora-insp-identity-meta">device_id: ' + esc(deviceId || Ltxt('未提供', 'unavailable')) + ' · identity_mode: ' + esc(modeNorm || Ltxt('未提供', 'unavailable')) + '</span>' +
								(deviceId ? '<button type="button" class="btn-ghost is-xs" id="zora-insp-id-copy">' + esc(Ltxt('复制', 'Copy')) + '</button>' : '') +
							'</div>' +
							'<div class="zora-inline-form">' +
								'<button type="button" class="btn-tactile is-sm' + (modeNorm === 'mac' ? ' is-primary' : '') + '" id="zora-insp-pin-mac" data-insp-pin="mac">' + Ltxt('固定 MAC', 'Pin MAC') + '</button>' +
								'<button type="button" class="btn-tactile is-sm' + (modeNorm === 'ip' ? ' is-primary' : '') + '" id="zora-insp-pin-ip" data-insp-pin="ip">' + Ltxt('固定 IP', 'Pin IP') + '</button>' +
							'</div>' +
							'<div class="zora-inline-form">' +
								'<select class="zora-select" id="zora-insp-merge-target" aria-label="' + esc(Ltxt('目标设备', 'Target device')) + '">' + mergeOpts.join('') + '</select>' +
								'<button type="button" class="btn-tactile" id="zora-insp-merge-btn">' + Ltxt('合并设备', 'Merge') + '</button>' +
								(mergeKey ? '<button type="button" class="btn-ghost is-danger-txt" id="zora-insp-merge-undo-btn">' + Ltxt('撤销合并', 'Undo Merge') + '</button>' : '') +
							'</div>' +
						'</div>' +
					'</details>';
				})() : '') +
				(dev.ip ? (
					'<div class="zora-drawer-sec is-divided" id="zora-insp-limit-box" style="gap:12px;">' +
						zui.buildLogSliderHtml({ inputId: 'zora-rng-dncap', label: Ltxt('下行限速', 'Download Limit'), value: initD, unit: 'Mbps', unitShort: 'M', max: 10000, stops: [0, 5, 10, 25, 50, 100, 300, 1000, 10000], labels: [Ltxt('不限', 'Unl'), '5M', '10M', '25M', '50M', '100M', '300M', '1G', '10G'] }) +
						zui.buildLogSliderHtml({ inputId: 'zora-rng-upcap', label: Ltxt('上行限速', 'Upload Limit'), value: initU, unit: 'Mbps', unitShort: 'M', max: 10000, stops: [0, 5, 10, 25, 50, 100, 300, 1000, 10000], labels: [Ltxt('不限', 'Unl'), '5M', '10M', '25M', '50M', '100M', '300M', '1G', '10G'] }) +
						zui.buildLogSliderHtml({ inputId: 'zora-rng-ctcap', label: Ltxt('Conntrack 上限', 'Conntrack Limit'), value: initC, unit: '', unitShort: '', max: 65535, stops: [0, 256, 512, 1024, 2048, 4096, 8192, 65535], labels: [Ltxt('不限', 'Unl'), '256', '512', '1k', '2k', '4k', '8k', '64k'] }) +
					'</div>'
				) : '<div class="zora-drawer-stat-bar" id="zora-insp-limit-box"><div class="switch-info"><span class="switch-title">' + Ltxt('IP 限速与连接数管控', 'IP Rate & Conntrack Limits') + '</span><span class="switch-desc">' + Ltxt('该设备当前未分配 IP，仅支持改名与 MAC 断网控制', 'No IP assigned; only rename and MAC block available') + '</span></div></div>') +
				(devMacLower && (cachedGroups === null || cachedGroups.length > 0) ? ('<div class="zora-drawer-sec is-divided" id="zora-insp-groups-box"' + (cachedGroups && cachedGroups.length > 0 ? '' : ' hidden') + '></div>') : '') +
				(dev.mac ? ('<div class="zora-drawer-toggle-row"><div class="switch-info"><span class="switch-title">' + Ltxt('阻断外网访问', 'Block WAN Access') + '</span><span class="switch-desc">' + Ltxt('按 MAC 实时阻断或恢复访问', 'Block or allow outbound access by MAC') + '</span></div><button type="button" class="zora-switch is-danger" id="zora-insp-block-sw" role="switch" aria-checked="' + blocked + '"></button></div>') : '') +
				'<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-top:auto;padding-top:12px;border-top:1px solid var(--hairline);">' + '<div style="display:flex;gap:8px;flex-wrap:wrap;">' + ((!isTunnelPeer && (dev.ip || dev.mac || deviceId)) ? '<button type="button" class="btn-ghost is-danger-txt" id="zora-insp-forget-btn"' + (devIsOnline ? ' disabled aria-disabled="true"' : '') + ' title="' + esc(forgetTip) + '">' + Ltxt('移除设备', 'Remove Device') + '</button>' : '') + ((dev.ip && dev.rule) ? '<button type="button" class="btn-ghost is-danger-txt" id="zora-insp-del-btn">' + Ltxt('清除限速规则', 'Clear Limit') + '</button>' : '') + '</div>' + '<button type="button" class="btn-tactile is-primary" id="zora-insp-apply-btn">' + Ltxt('保存并下发内核', 'Apply Policy') + '</button></div>' +
			'</div><div id="zora-insp-pane-apps" class="zora-insp-pane' + (activeTab === 'apps' ? '' : ' is-hidden') + '"></div>';

		var paneOverview = dom.byId('zora-insp-pane-overview'), paneApps = dom.byId('zora-insp-pane-apps');
		body.querySelectorAll('[data-insp-tab]').forEach(function(b) {
			b.addEventListener('click', function() {
				var tab = b.getAttribute('data-insp-tab');
				self._inspTab = tab;
				body.querySelectorAll('[data-insp-tab]').forEach(function(x) { var on = x.getAttribute('data-insp-tab') === tab; x.classList.toggle('is-active', on); x.setAttribute('aria-selected', String(on)); });
				if (paneOverview) paneOverview.classList.toggle('is-hidden', tab !== 'overview');
				if (paneApps) paneApps.classList.toggle('is-hidden', tab !== 'apps');
				if (tab === 'apps' && paneApps && !self._inspAppsLoaded) { self._inspAppsLoaded = true; self.mountInspectorApps(paneApps, dev, appsToken); }
			});
		});

		var histEl = dom.byId('zora-insp-history');
		if (histEl) this.mountInspectorHistory(histEl, dev, histToken);
		if (dev.ip) this.mountDeviceInspectorFlows(dev);
		if (activeTab === 'apps' && paneApps) { this._inspAppsLoaded = true; this.mountInspectorApps(paneApps, dev, appsToken); }

		var tunBtn = dom.byId('zora-insp-tunnel-btn');
		if (tunBtn) tunBtn.addEventListener('click', function() { self.closeInspector(true); self.switchSurface('settings', false, 'wg'); });

		var renameBtn = dom.byId('zora-insp-rename-btn'), renameInp = dom.byId('zora-insp-rename-inp');
		if (renameBtn && renameInp) {
			renameBtn.addEventListener('click', function() {
				var newName = zrpc.stripEmoji(renameInp.value.trim());
				renameInp.value = newName; renameBtn.disabled = true;
				zrpc.callRename(dev.mac, newName).then(function() {
					dev.rawHost = newName; dev.name = newName || dev.vendor || dev.ip || dev.mac; dispTitle = zrpc.stripEmoji(dev.name) || dev.ip || dev.mac;
					dom.byId('zora-insp-name').textContent = dispTitle;
					toast(Ltxt('设备名称已更新', 'Client alias updated'), 'ok');
					return self.fetchAllDashboardData(true);
				}).then(function() { self.updateAllWidgets(true); }).catch(function(err) { toast(Ltxt('改名失败: ', 'Rename failed: ') + (err.message || ''), 'danger'); }).finally(function() { renameBtn.disabled = false; });
			});
		}

		var identityBox = dom.byId('zora-insp-identity-box');
		if (identityBox) {
			var identityBusy = false;
			var runIdentity = function(btn, label, callFn, onOk) {
				if (identityBusy) return Promise.resolve();
				if (typeof callFn !== 'function') { toast(Ltxt('后端设备身份 RPC 不可用', 'Device identity RPC unavailable'), 'warn'); return Promise.resolve(); }
				identityBusy = true;
				if (btn) btn.disabled = true;
				return Promise.resolve().then(function() { return callFn(); }).then(function(res) {
					if (res && res.success === false) throw new Error(res.error || res.message || Ltxt('操作失败', 'Operation failed'));
					if (typeof onOk === 'function') return onOk(res);
					return null;
				}).then(function() {
					toast(label + ' ✓', 'ok');
				}).catch(function(err) {
					toast(Ltxt('操作失败: ', 'Operation failed: ') + ((err && err.message) || Ltxt('后端 RPC 不可用', 'backend RPC unavailable')), 'danger');
				}).finally(function() {
					identityBusy = false;
					if (btn) btn.disabled = false;
				});
			};
			identityBox.querySelectorAll('[data-insp-pin]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var mode = btn.getAttribute('data-insp-pin');
					if (!deviceId) { toast(Ltxt('后端未提供 device_id', 'Backend did not provide device_id'), 'warn'); return; }
					confirmIdentityAction(Ltxt('确认将设备 ' + dispTitle + ' 的身份模式固定为 ' + String(mode).toUpperCase() + '？', 'Pin identity mode of ' + dispTitle + ' to ' + String(mode).toUpperCase() + '?'), {
						title: Ltxt('固定身份模式', 'Pin Identity Mode'), confirmText: Ltxt('确认', 'Confirm')
					}).then(function(ok) {
						if (!ok || !isCurrentIdentityInspector()) return;
						return runIdentity(btn, Ltxt('身份模式已更新', 'Identity mode updated'), function() {
							if (typeof zrpc.callDevicePinMode !== 'function') throw new Error(Ltxt('devicepinmode RPC 不可用', 'devicepinmode RPC unavailable'));
							return zrpc.callDevicePinMode(deviceId, mode);
						}, function(res) {
							var nextMode = (res && res.device && res.device.identity_mode) ? String(res.device.identity_mode).toLowerCase() : mode;
							dev.identity_mode = nextMode;
							renderIdentityBadges();
							var metaNote = dom.byId('zora-insp-identity-meta');
							if (metaNote) metaNote.textContent = 'device_id: ' + (deviceId || Ltxt('未提供', 'unavailable')) + ' · identity_mode: ' + (nextMode || Ltxt('未提供', 'unavailable'));
							identityBox.querySelectorAll('[data-insp-pin]').forEach(function(x) { x.classList.toggle('is-primary', x.getAttribute('data-insp-pin') === nextMode); });
							if (typeof self.fetchAllDashboardData === 'function') return self.fetchAllDashboardData(true).then(function() { if (typeof self.updateAllWidgets === 'function') self.updateAllWidgets(true); }).catch(function() {});
							return null;
						});
					});
				});
			});
			var idCopyBtn = dom.byId('zora-insp-id-copy');
			if (idCopyBtn && deviceId) idCopyBtn.addEventListener('click', function() { if (F.copyText) F.copyText(deviceId, deviceId); });
			var mergeBtn = dom.byId('zora-insp-merge-btn'), mergeInp = dom.byId('zora-insp-merge-target');
			if (mergeBtn && mergeInp) {
				mergeBtn.addEventListener('click', function() {
					var targetId = String(mergeInp.value || '').trim();
					if (!deviceId) { toast(Ltxt('后端未提供 device_id', 'Backend did not provide device_id'), 'warn'); return; }
					if (!targetId) { toast(Ltxt('请选择要合并的目标设备', 'Select a target device to merge into'), 'warn'); return; }
					if (targetId === deviceId) { toast(Ltxt('不能合并到自身', 'Cannot merge a device into itself'), 'warn'); return; }
					confirmIdentityAction(Ltxt('确认将 ' + deviceId + ' 合并到 ' + targetId + '？合并可撤销。', 'Merge ' + deviceId + ' into ' + targetId + '? This can be undone.'), {
						title: Ltxt('合并设备', 'Merge Devices'), confirmText: Ltxt('合并', 'Merge')
					}).then(function(ok) {
						if (!ok || !isCurrentIdentityInspector()) return;
						return runIdentity(mergeBtn, Ltxt('设备已合并', 'Devices merged'), function() {
							if (typeof zrpc.callDeviceMerge !== 'function') throw new Error(Ltxt('devicemerge RPC 不可用', 'devicemerge RPC unavailable'));
							return zrpc.callDeviceMerge(deviceId, targetId);
						}, function() {
							if (typeof self.closeInspector === 'function') self.closeInspector(true);
							if (typeof self.fetchAllDashboardData === 'function') return self.fetchAllDashboardData(true).then(function() { if (typeof self.updateAllWidgets === 'function') self.updateAllWidgets(true); }).catch(function() {});
							return null;
						});
					});
				});
			}
			var undoMergeBtn = dom.byId('zora-insp-merge-undo-btn');
			if (undoMergeBtn) {
				undoMergeBtn.addEventListener('click', function() {
					if (!mergeKey) { toast(Ltxt('没有可撤销的合并记录', 'No merge alias to undo'), 'warn'); return; }
					confirmIdentityAction(Ltxt('确认撤销合并记录 ' + mergeKey + '？设备将恢复合并前的独立身份。', 'Undo merge record ' + mergeKey + '? Devices return to their pre-merge identities.'), {
						title: Ltxt('撤销设备合并', 'Undo Device Merge'), confirmText: Ltxt('撤销合并', 'Undo Merge'), danger: true
					}).then(function(ok) {
						if (!ok || !isCurrentIdentityInspector()) return;
						return runIdentity(undoMergeBtn, Ltxt('合并已撤销', 'Merge undone'), function() {
							if (typeof zrpc.callDeviceMergeUndo !== 'function') throw new Error(Ltxt('devicemergeundo RPC 不可用', 'devicemergeundo RPC unavailable'));
							return zrpc.callDeviceMergeUndo(mergeKey);
						}, function() {
							if (typeof self.closeInspector === 'function') self.closeInspector(true);
							if (typeof self.fetchAllDashboardData === 'function') return self.fetchAllDashboardData(true).then(function() { if (typeof self.updateAllWidgets === 'function') self.updateAllWidgets(true); }).catch(function() {});
							return null;
						});
					});
				});
			}
		}

		var rngDn = dom.byId('zora-rng-dncap'), rngUp = dom.byId('zora-rng-upcap'), rngCt = dom.byId('zora-rng-ctcap');
		zui.bindLogSliders(body);

		var groupsBox = dom.byId('zora-insp-groups-box');
		var hydrateGroupsBox = function(groups) {
			groupList = asArr(groups).filter(function(g) { return g && g.id != null; });
			initGroupIds = {};
			selectedGroupIds = {};
			if (!groupsBox) return;
			if (!groupList.length) { groupsBox.remove(); return; }
			groupList.forEach(function(g) {
				var gid = String(g.id);
				var member = asArr(g.macs).some(function(m) { return String(m || '').trim().toLowerCase() === devMacLower; });
				if (member) { initGroupIds[gid] = true; selectedGroupIds[gid] = true; }
			});
			groupsBox.innerHTML =
				'<div class="zora-drawer-sec-head"><span>' + Ltxt('所属分组', 'Control Groups') + '</span></div>' +
				hRow('zora-day-pills', groupList.map(function(g) {
					var gid = String(g.id), on = !!selectedGroupIds[gid];
					var lbl = zrpc.stripEmoji(g.name) || g.name || ('#' + gid);
					return '<button type="button" class="micro-pill' + (on ? ' is-live' : '') + '" aria-pressed="' + String(on) + '" data-insp-gid="' + esc(gid) + '">' + esc(lbl) + '</button>';
				}));
			groupsBox.hidden = false;
			groupsBox.querySelectorAll('[data-insp-gid]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var gid = btn.getAttribute('data-insp-gid');
					if (!gid) return;
					var next = !selectedGroupIds[gid];
					if (next) selectedGroupIds[gid] = true; else delete selectedGroupIds[gid];
					btn.classList.toggle('is-live', next);
					btn.setAttribute('aria-pressed', String(next));
				});
			});
		};
		if (devMacLower && groupsBox) {
			if (cachedGroups !== null) {
				hydrateGroupsBox(cachedGroups);
			} else {
				Promise.resolve(zrpc.callGroupList()).then(function(res) {
					if (self._inspHistToken !== histToken || self._inspAppsToken !== appsToken || !groupsBox.isConnected) return;
					hydrateGroupsBox(res && res.groups);
				}).catch(function() {
					if (groupsBox && groupsBox.isConnected) groupsBox.remove();
				});
			}
		}

		var swBlock = dom.byId('zora-insp-block-sw');
		if (swBlock) swBlock.addEventListener('click', function() { blocked = !blocked; swBlock.setAttribute('aria-checked', String(blocked)); });
		var delBtn = dom.byId('zora-insp-del-btn');
		if (delBtn) delBtn.addEventListener('click', function() {
			delBtn.disabled = true;
			zrpc.callLimitDel(dev.ip).then(function() { toast(Ltxt('已清除 ' + dev.ip + ' 限速规则', 'Cleared limit rule for ' + dev.ip), 'ok'); self.closeInspector(true); return self.fetchAllDashboardData(true); })
				.then(function() { self.updateAllWidgets(true); }).catch(function(err) { delBtn.disabled = false; toast(Ltxt('操作失败: ', 'Operation failed: ') + (err.message || ''), 'danger'); });
		});

		var forgetBtn = dom.byId('zora-insp-forget-btn');
		if (forgetBtn) forgetBtn.addEventListener('click', function() {
			if (forgetBtn.disabled) return;
			var meta = [dev.ip || '', dev.mac || ''].filter(Boolean).join(' · ');
			var msgZh = '确认移除设备「' + dispTitle + '」' + (meta ? ' (' + meta + ')' : '') + '？\n将从终端列表移除，并删除备注名称、图标、已知设备、分组、上下线记录及 DNS/连接日志；历史流量榜与应用榜中的历史记录将原样保留。封禁规则和静态 DHCP 租约不受影响。';
			var msgEn = 'Remove "' + dispTitle + '"' + (meta ? ' (' + meta + ')' : '') + '?\nIt will be removed from Clients along with its alias, icon, known device entry, groups, presence, and DNS/flow logs. Historical traffic and app ranking records are kept unchanged. Firewall blocks and static DHCP leases are kept.';
			confirmIdentityAction(Ltxt(msgZh, msgEn), {
				title: Ltxt('移除设备', 'Remove Device'), confirmText: Ltxt('移除', 'Remove'), danger: true
			}).then(function(ok) {
				if (!ok) return;
				forgetBtn.disabled = true;
				if (typeof zrpc.callDeviceForget !== 'function') {
					forgetBtn.disabled = false;
					toast(Ltxt('deviceforget RPC 不可用', 'deviceforget RPC unavailable'), 'danger');
					return;
				}
				zrpc.callDeviceForget(dev.ip || '', dev.mac || '', deviceId || '', '').then(function(res) {
					if (res && res.success === false) {
						throw new Error(res.online ? Ltxt('该设备当前仍在线，请等待离线后再移除', 'Device is currently online; wait until offline before removing') : (res.error || Ltxt('移除失败', 'Remove failed')));
					}
					toast(Ltxt('已移除设备 ' + dispTitle, 'Removed device ' + dispTitle), 'ok');
					self.closeInspector(true);
					return self.fetchAllDashboardData(true).then(function() { self.updateAllWidgets(true); });
				}).catch(function(err) {
					forgetBtn.disabled = false;
					toast(Ltxt('移除失败: ', 'Remove failed: ') + (err.message || ''), 'danger');
				});
			});
		});

		var applyBtn = dom.byId('zora-insp-apply-btn');
		applyBtn.addEventListener('click', function() {
			var jobs = [], groupMutations = [];
			if (dev.ip && rngDn && rngUp && rngCt) {
				var dVal = Number(rngDn.value), uVal = Number(rngUp.value), cVal = Number(rngCt.value);
				if (isNaN(dVal) || dVal < 0 || dVal > 10000 || isNaN(uVal) || uVal < 0 || uVal > 10000 || isNaN(cVal) || cVal < 0 || cVal > 65535) {
					toast(Ltxt('请输入有效的限速 (0–10000 Mbps) 或连接数上限 (0–65535)', 'Enter valid rate limit (0–10000 Mbps) or CT limit (0–65535)'), 'danger'); return;
				}
				cVal = Math.floor(cVal);
				if (dVal !== initD || uVal !== initU || cVal !== initC) {
					if (dVal > 0 || uVal > 0 || cVal > 0) jobs.push(zrpc.callLimitSet(dev.ip, dev.mac || '', String(uVal), String(dVal), String(cVal), Array.isArray(r.days) ? r.days.join(',') : '', r.start || '', r.stop || '', '1', (r.note != null && r.note !== '') ? r.note : (dev.rawHost || '')));
					else if (dev.rule) jobs.push(zrpc.callLimitDel(dev.ip));
				}
			}
			if (devMacLower && groupList.length) {
				groupList.forEach(function(g) {
					var gid = String(g.id), wasIn = !!initGroupIds[gid], wantIn = !!selectedGroupIds[gid];
					if (wasIn === wantIn) return;
					var seen = {}, nextMacs = [];
					asArr(g.macs).forEach(function(m) {
						var low = String(m || '').trim().toLowerCase();
						if (!low || seen[low]) return;
						if (!wantIn && low === devMacLower) return;
						seen[low] = true;
						nextMacs.push(low);
					});
					if (wantIn && !seen[devMacLower]) nextMacs.push(devMacLower);
					groupMutations.push({ gid: gid, name: String(g.name || ''), macs: nextMacs.join(',') });
				});
				if (groupMutations.length) {
					// Serialize groupset calls so concurrent writes cannot race on groups.json; omit schedules/policy/extra to preserve them verbatim.
					jobs.push(groupMutations.reduce(function(chain, gm) {
						return chain.then(function() { return zrpc.callGroupSet(gm.gid, gm.name, gm.macs); });
					}, Promise.resolve()));
				}
			}
			if (dev.mac && blocked !== initBlocked) jobs.push(blocked ? zrpc.callBlock(dev.mac, dev.rawHost || '', dev.ip || '') : zrpc.callUnblock(dev.mac));
			if (!jobs.length) { toast(Ltxt('策略未发生变化', 'No policy changes')); self.closeInspector(true); return; }
			applyBtn.disabled = true;
			Promise.all(jobs).then(function() {
				toast(Ltxt('已更新 ' + dispTitle + ' 内核策略', 'Updated policy for ' + dispTitle), 'ok');
				self.closeInspector(true);
				var refreshJobs = [self.fetchAllDashboardData(true)];
				if (groupMutations.length) {
					var gcRef = (zw && typeof zw.refreshGroupsCurfew === 'function')
						? function() { return zw.refreshGroupsCurfew(); }
						: ((zw && typeof zw.fetchGroupsCurfew === 'function')
							? function() { return zw.fetchGroupsCurfew(); }
							: ((typeof self.fetchGroupsCurfew === 'function') ? function() { return self.fetchGroupsCurfew(); } : null));
					if (gcRef) refreshJobs.push(Promise.resolve().then(gcRef).catch(function() {}));
				}
				return Promise.all(refreshJobs);
			}).then(function() { self.updateAllWidgets(true); }).catch(function(err) { applyBtn.disabled = false; toast(Ltxt('下发失败: ', 'Apply failed: ') + (err.message || ''), 'danger'); });
		});

		if (focusLimits && rngDn) {
			var limBox = dom.byId('zora-insp-limit-box');
			if (limBox) {
				var reduced = prefersReducedMotion();
				limBox.classList.add('is-focused');
				var focusLim = function() {
					if (limBox.scrollIntoView) limBox.scrollIntoView({ block: 'nearest', behavior: reduced ? 'auto' : 'smooth' });
					var target = limBox.querySelector('.zora-lslider-thumb') || limBox.querySelector('[data-ls-valbtn]') || rngDn;
					if (target && target.focus) target.focus();
				};
				if (reduced) focusLim(); else setTimeout(focusLim, 180);
				setTimeout(function() { limBox.classList.remove('is-focused'); }, 1400);
			}
		}
	},

	refreshOpenInspectorValues: function() {
		var top = this._currentInspEntry();
		if (!top) return;
		if (top.kind === 'device') {
			var dev = this.findDevice(this.activeDrawerIp, this.activeDrawerMac);
			if (!dev) return;
			setTextIf(dom.byId('zora-insp-dn-val'), fmtRate(dev.dn_bps));
			setTextIf(dom.byId('zora-insp-up-val'), fmtRate(dev.up_bps));
			setTextIf(dom.byId('zora-insp-dn-tot'), fmtBytes(dev.dn));
			setTextIf(dom.byId('zora-insp-up-tot'), fmtBytes(dev.up));
			setTextIf(dom.byId('zora-insp-split'), T('common.direct') + ' ' + fmtBytes(dev.direct) + ' · ' + T('common.proxy') + ' ' + fmtBytes(dev.proxy));
			setTextIf(dom.byId('zora-insp-conns'), 'CT ' + dev.conns);
			if (this._inspDevFlowsPrefetched) {
				var pf = this._inspDevFlowsPrefetched;
				this._inspDevFlowsPrefetched = null;
				if (pf.token === this._inspDevFlowsToken && this._inspTab === 'overview' && this._inspDevFlowsExpanded && !this._inspDevFlowsPaused && !this.livePaused && !document.hidden && this.drawerEl && this.drawerEl.classList.contains('is-open') && typeof this._inspDevFlowsApply === 'function') {
					this._inspDevFlowsApply(pf.res, true);
					return;
				}
			}
			if (this._inspTab === 'overview' && this._inspDevFlowsExpanded && typeof this._inspDevFlowsRefresh === 'function' && !this._inspDevFlowsPaused && !this._inspDevFlowsBusy && !this.livePaused && !document.hidden && this.drawerEl && this.drawerEl.classList.contains('is-open')) {
				this._inspDevFlowsRefresh();
			}
			return;
		}
		if (top.kind === 'app' || top.kind === 'devapp') {
			if (typeof this._inspEpRefresh !== 'function' || this._inspEpBusy) return;
			if (this.livePaused || document.hidden || !this.drawerEl || !this.drawerEl.classList.contains('is-open')) return;
			this._inspEpRefresh();
		}
	},

	closeInspector: function(alsoCloseScrim) {
		this.closeIconPicker();
		this._inspHistToken = (this._inspHistToken || 0) + 1; this._inspAppsToken = (this._inspAppsToken || 0) + 1; this._inspEpToken = (this._inspEpToken || 0) + 1;
		this._inspEpRefresh = null; this._inspEpBusy = false; this._inspEpExpanded = {};
		this._inspDevFlowsToken = (this._inspDevFlowsToken || 0) + 1;
		this._inspDevFlowsRefresh = null; this._inspDevFlowsApply = null; this._inspDevFlowsPrefetched = null; this._inspDevFlowsBusy = false; this._inspDevFlowsExpanded = false; this._inspDevFlowsPaused = false;
		this._inspStack = []; this._inspDevAppSchedOpen = false; this._inspAppsHour = null; this._inspAppsPinnedHour = null; this._inspAppsDevKey = null; this.activeDrawerIp = null; this.activeDrawerMac = null; this._activeInspDev = null;
		var identityEl = dom.byId('zora-insp-identity');
		if (identityEl) { identityEl.innerHTML = ''; identityEl.hidden = true; }
		this.syncInspectorBackBtn();
		if (this.drawerEl) this.drawerEl.classList.remove('is-open');
		if (alsoCloseScrim) { var scrim = dom.byId('zora-scrim'); if (scrim) scrim.classList.remove('is-open'); document.body.classList.remove('zora-overlay-lock'); }
	}
});
