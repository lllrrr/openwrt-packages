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
'require zora.dom as dom';
'require zora.ui_controls as zui';
'require zora.overview.format as F';
'require zora.overview.bento as ovBento';
'require zora.overview.time_slice as ovTimeSlice';
'require zora.overview.trend_drawer as ovTrendDrawer';
'require zora.overview.icon_picker as ovIconPicker';
'require zora.overview.inspector_apps as ovInspApps';
'require zora.overview.inspector_endpoints as ovInspEndpoints';
'require zora.overview.inspector_flows_history as ovInspFlowsHist';
'require zora.overview.inspector as ovInspector';

var esc = dom.esc, asArr = dom.asArr, pad2 = dom.pad2;
var safeCall = zrpc.safeCall, fmtBytes = zrpc.fmtBytes, fmtRate = zrpc.fmtRate, fmtUptime = zrpc.fmtUptime, fmtTime = zrpc.fmtTime, toast = zrpc.toast;
var setAttrIf = dom.setAttrIf, setTextIf = dom.setTextIf, setClassIf = dom.setClassIf, setStyleIf = dom.setStyleIf, setTitleIf = dom.setTitleIf;
var clearTransientAnim = dom.clearTransientAnim, triggerTransientAnim = dom.triggerTransientAnim;
var tweenNum = dom.tweenNum, cancelTween = dom.cancelTween, cancelTweensWithPrefix = dom.cancelTweensWithPrefix, cancelAllTweens = dom.cancelAllTweens;
var hEl = dom.el, hRow = dom.row, hBadge = dom.badge;

var T = F.T, isEn = F.isEn, Ltxt = F.Ltxt, getDepApi = F.getDepApi;
var fmtGeoFlag = F.fmtGeoFlag, fmtCountryFlag = F.fmtCountryFlag, fmtGeoHtml = F.fmtGeoHtml, fmtCountryHtml = F.fmtCountryHtml;
var readSlowPollSec = F.readSlowPollSec, hasZoraCore = F.hasZoraCore;
var hBtn = F.hBtn, hEmpty = F.hEmpty, makeIconBtn = F.makeIconBtn, actIcoBtn = F.actIcoBtn, bindActivate = F.bindActivate;
var formatAppName = F.formatAppName, fmtBytesCompact = F.fmtBytesCompact, fmtMins = F.fmtMins, readAppQuad = F.readAppQuad;
var fmtDirTip = F.fmtDirTip, fmtDirCompact = F.fmtDirCompact, ingressTagTitle = F.ingressTagTitle, ingressTagHtml = F.ingressTagHtml;
var calcAppBarPcts = F.calcAppBarPcts, buildAppBarHtml = F.buildAppBarHtml, dscpPillCls = F.dscpPillCls, securityPillCls = F.securityPillCls;
var VALID_SORTS = F.VALID_SORTS, rangeTriggerInner = F.rangeTriggerInner;
var SVG_LIVE_PLAY = F.SVG_LIVE_PLAY, SVG_LIVE_PAUSE = F.SVG_LIVE_PAUSE, SVG_CHEVRON_RIGHT = F.SVG_CHEVRON_RIGHT;
var SVG_SEARCH = F.SVG_SEARCH, SVG_CLOSE_X = F.SVG_CLOSE_X, SVG_SHIELD_OK = F.SVG_SHIELD_OK, SVG_CLOCK = F.SVG_CLOCK;
var SVG_SETTINGS_SM = F.SVG_SETTINGS_SM;
var ACT_ICO_SHIELD_CHECK = F.ACT_ICO_SHIELD_CHECK, ACT_ICO_BAN = F.ACT_ICO_BAN, ACT_ICO_UNLOCK = F.ACT_ICO_UNLOCK;
var parseSchedule = F.parseSchedule, fmtScheduleRange = F.fmtScheduleRange, fmtScheduleDays = F.fmtScheduleDays;
var copyText = F.copyText, dismissDynamicOverlay = F.dismissDynamicOverlay, positionAnchoredPopover = F.positionAnchoredPopover, fmtOrbHwInfo = F.fmtOrbHwInfo;
function parseRoute(rawHash) { return F.parseRoute(rawHash, zsettings.normalizeSection); }
function patchHtmlAnchored(box, html, scrollSelectors) {
	if (!box) return;
	if (typeof window !== 'undefined' && window.ZoraShell && typeof window.ZoraShell.patchHtmlAnchored === 'function') {
		window.ZoraShell.patchHtmlAnchored(box, html, scrollSelectors);
		return;
	}
	var savedTop = box.scrollTop || 0, savedNested = [];
	if (Array.isArray(scrollSelectors) && typeof box.querySelector === 'function') {
		for (var i = 0; i < scrollSelectors.length; i++) {
			var el = box.querySelector(scrollSelectors[i]);
			if (el) savedNested.push([scrollSelectors[i], el.scrollTop || 0, el.scrollLeft || 0]);
		}
	}
	box.innerHTML = (typeof html === 'function') ? html() : String(html || '');
	if (savedTop > 0) box.scrollTop = savedTop;
	for (var j = 0; j < savedNested.length; j++) {
		var target = typeof box.querySelector === 'function' ? box.querySelector(savedNested[j][0]) : null;
		if (target) { if (savedNested[j][1] > 0) target.scrollTop = savedNested[j][1]; if (savedNested[j][2] > 0) target.scrollLeft = savedNested[j][2]; }
	}
}

function capabilitySig(cap) {
	var c = (cap && typeof cap === 'object') ? cap : {};
	var deps = (c.deps && typeof c.deps === 'object') ? c.deps : {};
	var depSt = function(k) { return (deps[k] && typeof deps[k] === 'object') ? String(deps[k].status || '') : ''; };
	var wg = (c.wghome !== undefined) ? c.wghome : c.wg_home;
	var b = function(v) { return v === true ? '1' : (v === false ? '0' : ''); };
	return [
		String(c.proxy_engine || ''),
		b(c.proxy_active),
		b(c.proxy_installed),
		depSt('proxy'),
		b(c.qosmate),
		depSt('qosmate'),
		b(wg),
		depSt('wg'),
		b(c.lucky),
		depSt('lucky'),
		b(c.autodirect),
		depSt('autodirect'),
		b(c.supports_1s_sampling)
	].join('|');
}

function summarizeOrbServices(svcs, capProxyLbl) {
	var installed = 0, running = 0, downNames = [], tipLines = [];
	var proxyFallback = String(capProxyLbl || '').trim() || Ltxt('代理', 'Proxy');
	asArr(svcs).forEach(function(sv) {
		if (!sv || typeof sv !== 'object') return;
		var ok = !!sv.ok;
		var isOptUninst = !ok && (sv.state === 'not_installed' || sv.installed === false) && sv.optional !== false;
		if (isOptUninst) return;
		var idStr = String(sv.id || '').trim();
		var lbl = String(sv.label || '').trim() || (idStr === 'honk' ? proxyFallback : idStr);
		if (!lbl) return;
		installed++;
		if (ok) running++; else downNames.push(lbl);
		tipLines.push(lbl + ': ' + (ok ? Ltxt('运行中', 'running') : Ltxt('已停止', 'stopped')));
	});
	var allOk = downNames.length === 0;
	var summaryTxt = installed > 0
		? (allOk ? Ltxt(running + '/' + installed + ' 服务', running + '/' + installed + ' svcs') : (downNames[0] + Ltxt(' 异常', ' down')))
		: Ltxt('服务', 'Services');
	return { installed: installed, running: running, downNames: downNames, tipLines: tipLines, allOk: allOk, summaryTxt: summaryTxt };
}

function parseOrbProxyDns(rawProxyDns) {
	if (!rawProxyDns) return null;
	var isArr = Array.isArray(rawProxyDns);
	if (!isArr && typeof rawProxyDns !== 'object') return null;
	var rawList = isArr ? rawProxyDns : asArr(rawProxyDns.upstreams || rawProxyDns.servers);
	if (!rawList.length) return null;
	var normProto = function(rawP, addr) {
		var p = String(rawP || '').trim().toLowerCase();
		if (!p && addr) {
			var a = addr.toLowerCase();
			if (a.indexOf('https://') === 0) p = 'doh';
			else if (a.indexOf('h3://') === 0) p = 'doh3';
			else if (a.indexOf('tls://') === 0) p = 'dot';
			else if (a.indexOf('quic://') === 0) p = 'doq';
			else if (a.indexOf('tcp://') === 0) p = 'tcp';
			else if (a.indexOf('udp://') === 0) p = 'udp';
		}
		if (p === 'doh' || p === 'https') return 'DoH';
		if (p === 'doh3' || p === 'h3') return 'DoH3';
		if (p === 'dot' || p === 'tls') return 'DoT';
		if (p === 'doq' || p === 'quic') return 'DoQ';
		if (p === 'tcp') return 'TCP';
		if (p === 'udp') return 'UDP';
		return p ? p.toUpperCase() : '';
	};
	var hostFromAddr = function(addr) {
		var s = String(addr || '').trim().replace(/^[a-z0-9+.-]+:\/\//i, '');
		s = s.split('/')[0] || s;
		return s.replace(/:(53|443|853)$/, '');
	};
	var upstreams = [], protos = [], seenProto = {};
	rawList.forEach(function(item) {
		var name = '', addr = '', proto = '';
		if (typeof item === 'string') {
			addr = item.trim();
			name = hostFromAddr(addr);
			proto = normProto('', addr);
		} else if (item && typeof item === 'object') {
			addr = String(item.addr || item.server || item.url || '').trim();
			name = String(item.name || item.tag || '').trim() || hostFromAddr(addr);
			proto = normProto(item.proto || item.protocol || item.type || '', addr);
		}
		if (!name && !addr) return;
		upstreams.push({ name: name, addr: addr, proto: proto });
		if (proto && !seenProto[proto]) { seenProto[proto] = true; protos.push(proto); }
	});
	if (!upstreams.length) return null;
	var engine = !isArr ? String(rawProxyDns.engine || '').trim() : '';
	var label = !isArr ? String(rawProxyDns.label || '').trim() : '';
	if (!label && engine) {
		var lowEng = engine.toLowerCase();
		if (lowEng === 'honk') label = 'Honk';
		else if (lowEng === 'openclash') label = 'OpenClash';
		else if (lowEng === 'singbox' || lowEng === 'sing-box') label = 'sing-box';
		else if (lowEng === 'mihomo') label = 'Mihomo';
		else if (lowEng === 'nikki') label = 'Nikki';
		else label = engine;
	}
	var cnt = upstreams.length;
	var shortNames = upstreams.slice(0, 2).map(function(u) { return u.name || u.addr; }).filter(Boolean).join(', ');
	var mainTxt = label
		? (label + ' · ' + Ltxt(cnt + ' 上游', cnt + (cnt === 1 ? ' server' : ' servers')))
		: (shortNames + (cnt > 2 ? (' +' + (cnt - 2)) : ''));
	var protoTxt = protos.join(' / ');
	var tip = (label ? (label + ' · ') : '') + Ltxt('代理 DNS 上游 (' + cnt + ')', 'Proxy DNS Upstreams (' + cnt + ')') + (protoTxt ? (' · ' + protoTxt) : '');
	var tipSub = upstreams.map(function(u) {
		var detail = (u.addr && u.addr !== u.name) ? (u.name + ' (' + u.addr + ')') : (u.addr || u.name);
		return u.proto ? (detail + ' [' + u.proto + ']') : detail;
	}).join(' · ');
	return { engine: engine, label: label, upstreams: upstreams, mainTxt: mainTxt, protoTxt: protoTxt, tip: tip, tipSub: tipSub };
}

function fmtWanPing(v) {
	var n = Number(v);
	if (!isFinite(n) || n <= 0) return '0ms';
	if (n < 10) {
		var r = Math.round(n * 10) / 10;
		if (r >= 10) return Math.round(n) + 'ms';
		return (r > 0 ? r : 0.1).toFixed(1) + 'ms';
	}
	return Math.round(n) + 'ms';
}

function collectExtraWans(h, gw, wanDev, wanPhys) {
	var raw = asArr(h && h.wan_devs).length ? asArr(h.wan_devs) : asArr(gw && gw.wan_devs);
	if (!raw.length) return [];
	var primarySet = {}, seen = {}, active = [];
	if (wanDev) primarySet[String(wanDev).trim()] = true;
	if (wanPhys) primarySet[String(wanPhys).trim()] = true;
	raw.forEach(function(item) {
		var dev = '', ip = '', up = true;
		if (typeof item === 'string') {
			dev = item.trim();
		} else if (item && typeof item === 'object') {
			dev = String(item.dev || item.iface || item.name || '').trim();
			ip = String(item.ip || item.wan_ip || '').trim();
			up = item.up !== false && item.active !== false;
		}
		if (!dev || !up || seen[dev]) return;
		seen[dev] = true;
		active.push({ dev: dev, ip: ip, up: up });
	});
	var extras = active.filter(function(w) { return !primarySet[w.dev]; });
	var totalDistinct = extras.length + (Object.keys(primarySet).length > 0 ? 1 : 0);
	return (totalDistinct > 1 && extras.length > 0) ? extras : [];
}

function collectLanVlans(gw, lanDev, lanPhys, wanDev, wanPhys) {
	var g = (gw && typeof gw === 'object') ? gw : {};
	var wanSet = {}, seen = {}, out = [];
	if (wanDev) wanSet[String(wanDev).trim()] = true;
	if (wanPhys) wanSet[String(wanPhys).trim()] = true;
	var inferVlanLabel = function(dev) {
		var m = /\.(\d+)$/.exec(dev) || /^vlan[_-]?(\d+)$/i.exec(dev);
		return m ? ('VLAN ' + m[1]) : dev;
	};
	if (Array.isArray(g.lan_vlans)) {
		g.lan_vlans.forEach(function(item) {
			if (!item || typeof item !== 'object') return;
			var dev = String(item.dev || item.iface || item.name || '').trim();
			var ip = String(item.ip || '').trim();
			var subnet = String(item.subnet || item.cidr || '').trim();
			var label = String(item.label || '').trim();
			if (!dev && !label) return;
			if (dev && wanSet[dev]) return;
			var key = dev || label;
			if (seen[key]) return;
			seen[key] = true;
			out.push({ dev: dev, ip: ip, subnet: subnet, label: label || inferVlanLabel(dev) });
		});
		return out;
	}
	var primarySet = {};
	if (lanDev) primarySet[String(lanDev).trim()] = true;
	if (lanPhys) primarySet[String(lanPhys).trim()] = true;
	asArr(g.lan_devs).forEach(function(item, idx) {
		var dev = '', ip = '', subnet = '', label = '';
		if (typeof item === 'string') {
			dev = item.trim();
		} else if (item && typeof item === 'object') {
			dev = String(item.dev || item.iface || item.name || '').trim();
			ip = String(item.ip || '').trim();
			subnet = String(item.subnet || item.cidr || '').trim();
			label = String(item.label || '').trim();
		}
		if (!dev || wanSet[dev] || primarySet[dev] || seen[dev]) return;
		if (idx === 0 && !Object.keys(primarySet).length) return;
		seen[dev] = true;
		out.push({ dev: dev, ip: ip, subnet: subnet, label: label || inferVlanLabel(dev) });
	});
	return out;
}

function syncOrbTreeLast(childrenEl) {
	if (!childrenEl || typeof childrenEl.querySelectorAll !== 'function') return;
	var rows = childrenEl.querySelectorAll('.orb-tree-row');
	var lastVis = null;
	for (var i = 0; i < rows.length; i++) {
		if (rows[i].style.display !== 'none') lastVis = rows[i];
	}
	for (var j = 0; j < rows.length; j++) {
		var isLast = rows[j] === lastVis;
		if (rows[j].classList.contains('is-last') !== isLast) rows[j].classList.toggle('is-last', isLast);
	}
}

var viewSpec = {
	handleSaveApply: null,
	handleSave: null,
	handleReset: null,

	load: function() {
		var route = parseRoute(window.location.hash), self = this, savedEpSort = 'active', savedAppsMetric = 'bytes';
		try {
			var _epS = localStorage.getItem('zora_ep_sort');
			if (_epS === 'active' || _epS === 'bytes' || _epS === 'time') savedEpSort = _epS;
			var _amS = localStorage.getItem('zora_apps_metric');
			if (_amS === 'bytes' || _amS === 'mins') savedAppsMetric = _amS;
		} catch (_) {}
		Object.assign(this, {
			surface: route.surface, editMode: route.edit, settingsSection: route.section,
			_surfaceScrollY: { dashboard: 0, settings: 0 }, _dashInnerScroll: [],
			pollSec: zrpc.getPollIntervalSec(), slowPollSec: readSlowPollSec(), pollTick: 0, livePaused: false,
			layout: zrpc.loadBentoLayout(), trafficRange: 'today', customStart: '', customEnd: '',
			_trafficReqSeq: 0, _slowReqSeq: 0, _appsReqSeq: 0, _trendDrawerSeq: 0,
			_fastInFlight: false, _fastPromise: null, _slowInFlight: false, _slowPromise: null, _queuedSlowRefresh: false, _queuedSlowPromise: null, _moduleLanes: {},
			_lastCapReprobeTs: 0, _capReprobeInFlight: null,
			clientsFilter: 'all', clientsSort: 'total_desc', clientsQuery: '', clientsSearchOpen: false,
			trendMode: '4way', trendSelectedIdx: null, _trendState: null, trendDrawerIdx: null, trendDrawerSort: 'total', _trendDrawerData: null,
			appsRange: 'today', appsCustomStart: '', appsCustomEnd: '', appsViewMode: 'app', appsMetric: savedAppsMetric, _inspStack: [], activeDrawerIp: null, activeDrawerMac: null,
			_inspTab: 'overview', _inspAppTab: 'devices', _inspDevAppSchedOpen: false, _inspAppsRange: 'today', _inspAppsMetric: savedAppsMetric, _inspAppsHour: null, _inspAppsPinnedHour: null,
			_inspAppsToken: 0, _inspEpToken: 0, _inspEpRefresh: null, _inspEpBusy: false, _inspEpSort: savedEpSort, _inspEpExpanded: {},
			_inspDevFlowsToken: 0, _inspDevFlowsRefresh: null, _inspDevFlowsBusy: false, _inspDevFlowsExpanded: false, _inspDevFlowsPaused: false,
			timeSliceDrawerEl: null, _timeSliceSeq: 0, _timeSliceData: null, _timeSliceTs: 0, _timeSliceSource: '', _timeSliceWinSec: 30, _tsView: 'device', _tsExpanded: { apps: false, flows: false, dns: false }, _tsLastData: null, _onTimeSlice: null, _onOpenSettings: null,
			_tweens: {}, _cardObserver: null, _uptimeBaseSec: null, _uptimeSyncedAt: 0, _uptimeTimer: null,
			dash: {}, trafficClients: {}, trafficTrend: {}, health: {}, selfcheck: {}, devInv: [], devInvByMac: {}, devInvByIp: {},
			appStats: {}, qosRules: [], logEntries: [], ingressRadar: {}, eventsTab: null, _eventsTabPicked: false,
			tagData: {}, flowsData: {}, capabilities: {}, appList: [], updateInfo: null, _updateCheckScheduled: false, _wallpaperLoaded: false,
			lastSlowFetch: 0, dashboardLoaded: false, _needSlowRefetch: false,
			themeOnly: !hasZoraCore(), coreUnavailable: false, _lastInvRes: null
		});
		if (this.themeOnly) return Promise.resolve([]);
		if (typeof zrpc.callCustomIconsGet === 'function') {
			zrpc.callCustomIconsGet().then(function(r) {
				if (r && r.icons && Object.keys(r.icons).length) {
					zicons.hydrateCustomIcons(r.icons);
					if (self.rootEl && self.surface === 'dashboard') self._rerenderDeviceIconSurfaces();
				}
			}).catch(function() {});
		}
		this.bentoLayout = this.layout;
		this.zwidgets = zwidgets.create(this); this.zlivechart = zlivechart.create(this);
		this.zproxymap = zproxymap.create(this); this.zdevtimeline = zdevtimeline.create(this);

		if (this.surface === 'settings') {
			return safeCall(zrpc.callCapabilities()).then(function(cap) {
				cap = cap || {};
				if (Object.keys(cap).length) self._applyLiveCapabilities(cap);
				return Promise.all([safeCall(zrpc.hydrateRemotePrefs()), safeCall(zrpc.callList('0'))]).then(function(r) {
					var inv = r[1] || {};
					if (!Object.keys(cap).length && !Object.keys(inv).length) {
						if (hasZoraCore()) self.coreUnavailable = true;
						else self.themeOnly = true;
						return [];
					}
					self.capabilities = cap;
					self.applyRemotePrefs(r[0]);
					return [];
				});
			});
		}
		this.dashboardLoaded = true;
		var prevVisible = {};
		this.layout.forEach(function(w) { prevVisible[w.id] = w.visible !== false; });
		return Promise.all([safeCall(zrpc.hydrateRemotePrefs()), safeCall(zrpc.callCapabilities())]).then(function(initial) {
			var rp = initial[0], cap = initial[1] || {};
			if (Object.keys(cap).length) {
				self.capabilities = cap;
				self._applyLiveCapabilities(cap);
			}
			var hasRp = !!(rp && typeof rp === 'object' && Object.keys(rp).length > 0);
			if (hasRp) {
				self.applyRemotePrefs(rp, prevVisible);
				self._needSlowRefetch = false;
			}
			return self.fetchAllDashboardData(true).then(function() {
				var noCaps = !self.capabilities || Object.keys(self.capabilities).length === 0;
				var noList = !self._lastInvRes || Object.keys(self._lastInvRes).length === 0;
				if (!hasRp && noCaps && noList) {
					if (hasZoraCore()) self.coreUnavailable = true;
					else self.themeOnly = true;
					return [];
				}
				if (!hasRp) {
					self.applyRemotePrefs(rp, prevVisible);
					self._needSlowRefetch = false;
				}
				return [];
			});
		});
	},

	_applyLiveCapabilities: function(caps) {
		if (!caps || typeof caps !== 'object' || !Object.keys(caps).length) return;
		var ok = caps.supports_1s_sampling === true;
		if (typeof zrpc.setLive1sSupport === 'function') zrpc.setLive1sSupport(ok);
		this._supports1s = ok;
		if (this.settingsCtrl && caps) this.settingsCtrl.caps = caps;
		if (window.ZoraShell && typeof window.ZoraShell.applyLive1sSupportUI === 'function') window.ZoraShell.applyLive1sSupportUI(ok);
		var cur = zrpc.getPollIntervalSec();
		if (cur !== this.pollSec) {
			this.pollSec = cur;
			this.pollTick = 0;
			if (this.surface === 'dashboard') this.updateClientsHeader();
		}
	},

	reprobeCapabilities: function(opts) {
		var self = this, o = opts || {}, force = !!o.force;
		if (this.themeOnly || this.coreUnavailable) return Promise.resolve(false);
		if (this._capReprobeInFlight) return this._capReprobeInFlight;
		var now = Date.now();
		if (!force && this._lastCapReprobeTs && (now - this._lastCapReprobeTs) < 3000) {
			return Promise.resolve(false);
		}
		if (this.surface === 'dashboard') {
			if (this.livePaused && !force) return Promise.resolve(false);
			this._lastCapReprobeTs = now;
			var prevDashSig = capabilitySig(this.capabilities);
			var dashJob = this.fetchSlowDashboard(true).then(function() {
				var changed = capabilitySig(self.capabilities) !== prevDashSig;
				if (self.surface === 'dashboard') self.updateAllWidgets(true);
				var wdgDrawer = self.widgetDrawerEl || dom.byId('zora-widget-drawer');
				if (wdgDrawer && wdgDrawer.classList.contains('is-open') && typeof self.renderWidgetDrawerList === 'function') {
					self.renderWidgetDrawerList();
				}
				if (o.toast) {
					toast(changed
						? Ltxt('已重新检测组件能力并刷新状态', 'Capabilities updated')
						: Ltxt('已完成重新检测，组件状态无变化', 'Re-detected — no capability changes'),
						changed ? 'ok' : 'info');
				}
				return changed;
			}).catch(function() {
				if (o.toast) toast(Ltxt('重新检测失败，请稍后重试', 'Capability re-detection failed'), 'warn');
				return false;
			}).finally(function() {
				self._capReprobeInFlight = null;
			});
			this._capReprobeInFlight = dashJob;
			return dashJob;
		}
		if (this.surface === 'settings') {
			this._lastCapReprobeTs = now;
			var prevSetSig = capabilitySig(this.capabilities);
			var setJob = safeCall(zrpc.callCapabilities()).then(function(cap) {
				if (!cap || typeof cap !== 'object' || !Object.keys(cap).length) {
					if (o.toast) toast(Ltxt('重新检测失败，请稍后重试', 'Capability re-detection failed'), 'warn');
					return false;
				}
				var changed = capabilitySig(cap) !== prevSetSig;
				self.capabilities = cap;
				self._applyLiveCapabilities(cap);
				if (self.settingsCtrl) self.settingsCtrl.caps = cap;
				var AFFECTED = { qos: 1, wg: 1, system: 1, appearance: 1, modules: 1 };
				var sec = self.settingsCtrl && self.settingsCtrl.section;
				var dirty = !!(self.settingsCtrl && typeof self.settingsCtrl.hasDirtyChanges === 'function' && self.settingsCtrl.hasDirtyChanges());
				if ((changed || force) && self.surface === 'settings' && self.settingsCtrl && AFFECTED[sec] && !dirty) {
					self.settingsCtrl.renderSection(sec, true);
				}
				if (o.toast) {
					toast(changed
						? Ltxt('已重新检测组件能力并更新页面', 'Capabilities updated')
						: Ltxt('已完成重新检测，组件状态无变化', 'Re-detected — no capability changes'),
						changed ? 'ok' : 'info');
				}
				return changed;
			}).catch(function() {
				if (o.toast) toast(Ltxt('重新检测失败，请稍后重试', 'Capability re-detection failed'), 'warn');
				return false;
			}).finally(function() {
				self._capReprobeInFlight = null;
			});
			this._capReprobeInFlight = setJob;
			return setJob;
		}
		return Promise.resolve(false);
	},

	wants1sSampling: function() {
		return !this.livePaused && !document.hidden && this.pollSec === 1
			&& !!(this.capabilities && this.capabilities.supports_1s_sampling === true);
	},

	applyRemotePrefs: function(remotePrefs, prevVisible) {
		if (!remotePrefs || typeof remotePrefs !== 'object') remotePrefs = {};
		var hasLS = function(k) { try { return !!localStorage.getItem(k); } catch (e) { return false; } };
		if ((remotePrefs.lang === 'auto' || remotePrefs.lang === 'zh' || remotePrefs.lang === 'en') && !hasLS(zi18n.STORAGE_KEY)) {
			if (remotePrefs.lang === 'auto' || zi18n.getLangPref() !== remotePrefs.lang || zi18n.getLang() !== remotePrefs.lang) zi18n.setLang(remotePrefs.lang);
		}
		if ((remotePrefs.wallpaper === 'bing' || remotePrefs.wallpaper === 'solid' || remotePrefs.wallpaper === 'custom') && !hasLS('zora_wallpaper')) {
			zrpc.setWallpaperMode(remotePrefs.wallpaper, true);
		}
		if (typeof remotePrefs.wallpaper_url === 'string' && typeof zrpc.setCustomWallpaperUrl === 'function' && !hasLS('zora_wallpaper_url') && remotePrefs.wallpaper_url) {
			zrpc.setCustomWallpaperUrl(remotePrefs.wallpaper_url, true);
		}
		if ((remotePrefs.surface === 'flat' || remotePrefs.surface === 'liquid') && !hasLS('zora_surface')) {
			if (typeof zrpc.applySurfaceMode === 'function') zrpc.applySurfaceMode(remotePrefs.surface);
		}
		if (remotePrefs.poll_sec !== undefined && remotePrefs.poll_sec !== null && remotePrefs.poll_sec !== '') {
			var pSec = Number(remotePrefs.poll_sec);
			var pNorm = (pSec === 1 || pSec === 2 || pSec === 5 || pSec === 10) ? pSec : 2;
			this.pollSec = (typeof zrpc.setPollIntervalSec === 'function') ? zrpc.setPollIntervalSec(pNorm, true) : pNorm;
		}
		if (remotePrefs.slow_poll_sec !== undefined && remotePrefs.slow_poll_sec !== null && remotePrefs.slow_poll_sec !== '') {
			var spSec = Number(remotePrefs.slow_poll_sec);
			var spNorm = (spSec === 5 || spSec === 15 || spSec === 30) ? spSec : 15;
			this.slowPollSec = (typeof zrpc.setSlowPollIntervalSec === 'function') ? zrpc.setSlowPollIntervalSec(spNorm, true) : spNorm;
			if (this.surface === 'dashboard' && this.byId && this.byId('zora-orb-live-tag')) this.updateOrbCard();
		}
		if (remotePrefs.dns_poll_sec !== undefined && remotePrefs.dns_poll_sec !== null && remotePrefs.dns_poll_sec !== '') {
			var dpSec = Number(remotePrefs.dns_poll_sec);
			var dpNorm = (dpSec === 0 || dpSec === 1 || dpSec === 3 || dpSec === 10) ? dpSec : 3;
			if (typeof zrpc.setDnsPollSec === 'function') zrpc.setDnsPollSec(dpNorm, true);
		}
		if (remotePrefs.history_poll_sec !== undefined && remotePrefs.history_poll_sec !== null && remotePrefs.history_poll_sec !== '') {
			var hpSec = Number(remotePrefs.history_poll_sec);
			var hpNorm = (hpSec === 5 || hpSec === 15 || hpSec === 30) ? hpSec : 15;
			if (typeof zrpc.setHistoryPollSec === 'function') zrpc.setHistoryPollSec(hpNorm, true);
		}
		if (remotePrefs.site_probe_sec !== undefined && remotePrefs.site_probe_sec !== null && remotePrefs.site_probe_sec !== '') {
			var wpSec = Number(remotePrefs.site_probe_sec);
			var wpNorm = (wpSec === 0 || wpSec === 15 || wpSec === 30 || wpSec === 60) ? wpSec : 30;
			if (typeof zrpc.setSiteProbeSec === 'function') zrpc.setSiteProbeSec(wpNorm, true);
		}
		if (remotePrefs.evlog_poll_sec !== undefined && remotePrefs.evlog_poll_sec !== null && remotePrefs.evlog_poll_sec !== '') {
			var epSec = Number(remotePrefs.evlog_poll_sec);
			var epNorm = (epSec === 1 || epSec === 3 || epSec === 10) ? epSec : 3;
			if (typeof zrpc.setEvlogPollSec === 'function') zrpc.setEvlogPollSec(epNorm, true);
		}
		if (remotePrefs.sort && VALID_SORTS[remotePrefs.sort]) this.clientsSort = remotePrefs.sort;
		if (remotePrefs.trend_mode === '4way' || remotePrefs.trend_mode === 'direct') this.trendMode = remotePrefs.trend_mode;

		if (Array.isArray(remotePrefs.bento) && remotePrefs.bento.length) {
			var isPreV5 = zrpc.isPreV5Bento(remotePrefs.bento);
			var norm = isPreV5 ? zrpc.migratePreV5Bento(remotePrefs.bento) : zrpc.normalizeBentoLayout(remotePrefs.bento);
			zrpc.saveBentoLayout(norm, !isPreV5);
			this.layout = norm; this.bentoLayout = norm;
			if (prevVisible) {
				for (var i = 0; i < norm.length; i++) { if (norm[i].visible !== false && !prevVisible[norm[i].id]) { this._needSlowRefetch = true; break; } }
			}
			var gridEl = this.gridEl || dom.byId('zora-bento-grid');
			if (gridEl) {
				this.rebuildBentoGrid();
				this.updateAllWidgets(true);
				if (this._needSlowRefetch && this.surface === 'dashboard') {
					var self = this;
					this._needSlowRefetch = false;
					this.fetchAllDashboardData(true).then(function() { self.updateAllWidgets(true); });
				}
			}
		} else if (hasLS(zrpc.BENTO_STORAGE_KEY)) {
			zrpc.syncRemotePrefs({ bento: this.layout, poll_sec: this.pollSec, sort: this.clientsSort, trend_mode: this.trendMode });
		}
	},

	isWidgetVisible: function(id) { var c = this.getWidgetCfg(id); return c ? c.visible !== false : false; },
	getWidgetCfg: function(id) {
		for (var i = 0; i < this.layout.length; i++) if (this.layout[i].id === id) return this.layout[i];
		return null;
	},

	_canRefreshInspDevFlows: function() {
		return !!(this._inspTab === 'overview' && this._inspDevFlowsExpanded && typeof this._inspDevFlowsRefresh === 'function' && !this._inspDevFlowsPaused && !this._inspDevFlowsBusy && !this.livePaused && !document.hidden && this.drawerEl && this.drawerEl.classList.contains('is-open') && this.activeDrawerIp);
	},

	fetchFastTraffic: function() {
		var self = this;
		if (this._fastPromise) return this._fastPromise;
		var cs = this.trafficRange === 'custom' ? (this.customStart || '') : '', ce = this.trafficRange === 'custom' ? (this.customEnd || '') : '';
		var reqSeq = ++this._trafficReqSeq;
		var wantFlows = this._canRefreshInspDevFlows(), flowsIp = wantFlows ? String(this.activeDrawerIp) : '';
		var flowsToken = wantFlows ? this._inspDevFlowsToken : 0;
		var trafficJob = safeCall(zrpc.callTrafficLive(this.trafficRange, '', cs, ce, undefined, undefined, { want_1s: self.wants1sSampling() }));
		var flowsJob = wantFlows ? safeCall(zrpc.callLiveFlows('20', 'all', flowsIp)) : Promise.resolve(null);
		this._fastInFlight = true;
		this._fastPromise = Promise.all([trafficJob, flowsJob]).then(function(pair) {
			self._fastInFlight = false; self._fastPromise = null;
			var res = pair[0], flowsRes = pair[1];
			if (reqSeq === self._trafficReqSeq) {
				self.trafficClients = res || {}; self.trafficTrend = self.trafficClients;
				if (wantFlows && flowsRes && flowsRes.success !== false && Array.isArray(flowsRes.flows) && self._inspDevFlowsToken === flowsToken && typeof self._inspDevFlowsApply === 'function') {
					self._inspDevFlowsPrefetched = { token: flowsToken, res: flowsRes };
				}
				if (self.zlivechart && self.trafficRange !== 'yesterday' && self.trafficRange !== 'custom') self.zlivechart.ingestTraffic(self.trafficClients);
			}
			return true;
		}, function(err) { self._fastInFlight = false; self._fastPromise = null; throw err; });
		return this._fastPromise;
	},

	fetchSlowDashboard: function(forceSlow) {
		var self = this;
		if (this._slowPromise) {
			if (!forceSlow) return this._slowPromise;
			this._queuedSlowRefresh = true;
			if (!this._queuedSlowPromise) {
				var drain = function() {
					self._queuedSlowPromise = null;
					if (self._queuedSlowRefresh) { self._queuedSlowRefresh = false; return self.fetchSlowDashboard(true); }
					return false;
				};
				this._queuedSlowPromise = this._slowPromise.then(drain, drain);
			}
			return this._queuedSlowPromise;
		}
		this.lastSlowFetch = Date.now();
		var slowSeq = ++this._slowReqSeq;
		this._slowInFlight = true;

		var jobs = [], pushJob = function(p) { var i = jobs.length; jobs.push(safeCall(p)); return i; };
		var dashIdx = pushJob(zrpc.callDashboard()), healthIdx = pushJob(zrpc.callSysHealth()), invIdx = pushJob(zrpc.callList('0'));
		var appsIdx = -1, qosListIdx = -1, logsIdx = -1, tagIdx = -1, snapWants = [];
		['wan_pulse', 'autodirect', 'live_flows', 'dns_radar', 'groups_curfew', 'proxy_map', 'device_timeline'].forEach(function(mid) {
			if (self.isWidgetVisible(mid) && !(mid === 'live_flows' && self.zwidgets && self.zwidgets.flowsFrozen)) snapWants.push(mid);
		});
		if (this.isWidgetVisible('proxy_map')) snapWants.push('proxy_ledger');
		if (this.isWidgetVisible('events')) { snapWants.push('ingress_radar'); logsIdx = pushJob(zrpc.callLogList('25')); }
		var snapIdx = pushJob(snapWants.length > 0 ? zrpc.callModulesSnapshot(snapWants.join(',')) : zrpc.callCapabilities());
		if (this.isWidgetVisible('apps')) { appsIdx = pushJob(this.appsRange === 'custom' && this.appsCustomStart && this.appsCustomEnd ? zrpc.callAppStats('custom', this.appsCustomStart, this.appsCustomEnd) : zrpc.callAppStats(this.appsRange)); qosListIdx = pushJob(zrpc.callQosList()); }
		if (this.isWidgetVisible('qos')) tagIdx = pushJob(zrpc.callTagView());

		this._slowPromise = Promise.all(jobs).then(function(res) {
			self._slowInFlight = false; self._slowPromise = null;
			if (slowSeq === self._slowReqSeq) {
				self.selfcheck = {};
				if (dashIdx >= 0) self.dash = res[dashIdx] || {};
				if (healthIdx >= 0) {
					self.health = res[healthIdx] || {};
					var hGw = self.health.gateway || {}, hSys = self.health.system || {};
					var freshUp = (hGw.uptime_s != null) ? hGw.uptime_s : ((hSys.uptime_s != null) ? hSys.uptime_s : (self.dash && self.dash.uptime_s));
					if (freshUp != null) self.syncUptimeClock(freshUp);
				}
				if (invIdx >= 0) { self._lastInvRes = (res[invIdx] && typeof res[invIdx] === 'object') ? res[invIdx] : {}; self.devInv = self._lastInvRes.devices || []; self.rebuildDevInvIndex(); }
				if (snapIdx >= 0) {
					var snapRes = res[snapIdx] || {};
					if (snapWants.length > 0) {
						self.capabilities = snapRes.capabilities || {};
						self._applyLiveCapabilities(self.capabilities);
						var mods = snapRes.modules;
						if (mods) {
							if (self.zwidgets) self.zwidgets.ingestSnapshot(snapRes);
							if (self.zproxymap && mods.proxy_map) self.zproxymap.ingest(mods.proxy_map);
							if (self.zproxymap && mods.proxy_ledger) self.zproxymap.ingestLedger(mods.proxy_ledger);
							if (self.zdevtimeline && mods.device_timeline) self.zdevtimeline.ingest(mods.device_timeline);
							if (mods.ingress_radar) self.ingressRadar = mods.ingress_radar;
						}
					} else {
						self.capabilities = snapRes;
						self._applyLiveCapabilities(self.capabilities);
					}
				}
				if (appsIdx >= 0) { self.appStats = res[appsIdx] || {}; self.updateAppsHeader(); }
				if (qosListIdx >= 0) self.qosRules = (res[qosListIdx] && res[qosListIdx].rules) || [];
				if (logsIdx >= 0) self.logEntries = (res[logsIdx] && res[logsIdx].entries) || [];
				if (tagIdx >= 0) self.tagData = res[tagIdx] || {};
			}
			return true;
		}, function(err) { self._slowInFlight = false; self._slowPromise = null; throw err; });
		return this._slowPromise;
	},

	getSlowPollSecSafe: function() {
		var s = Number(this.slowPollSec);
		return (s === 5 || s === 15 || s === 30) ? s : readSlowPollSec();
	},
	getSlowPollMs: function() { return Math.max(5, Number(this.slowPollSec) || 15) * 1000; },
	formatOrbLiveTag: function() {
		return this.livePaused ? T('common.paused') : (this.getSlowPollSecSafe() + 's ' + T('common.sync'));
	},
	applySlowPollSec: function(sec) {
		var n = Number(sec);
		this.slowPollSec = (n === 5 || n === 15 || n === 30) ? n : readSlowPollSec();
		if (this.surface === 'dashboard') {
			this.updateOrbCard();
			if (!this.livePaused && !document.hidden && !this._slowInFlight && (Date.now() - this.lastSlowFetch >= this.getSlowPollMs())) {
				var self = this;
				this.fetchSlowDashboard(false).then(function(ok) { if (ok) self.updateAllWidgets(true); }).catch(function() {});
			}
		}
	},

	// Lane C: isolated per-module background scheduler.
	// Any L2/external plugin runs detached with single-flight, timeout, and exponential backoff
	// so a slow or hung plugin can NEVER stall 1s fast polling or first-load core paint.
	scheduleModulePoll: function(modId, opts) {
		var self = this, o = opts || {};
		if (!modId || typeof o.run !== 'function') return;
		if (o.widgetId && !this.isWidgetVisible(o.widgetId)) return;
		if (!this._moduleLanes) this._moduleLanes = {};
		var lane = this._moduleLanes[modId];
		if (!lane) lane = this._moduleLanes[modId] = { inFlight: false, lastFetch: 0, fails: 0, nextRetryAt: 0 };
		if (lane.inFlight) return;
		var now = Date.now();
		var intervalMs = Math.max(5000, Number(o.intervalMs) || 15000);
		var timeoutMs = Math.max(2000, Number(o.timeoutMs) || 8000);
		if (!o.force) {
			if (now < lane.nextRetryAt) return;
			if (lane.lastFetch > 0 && (now - lane.lastFetch) < intervalMs) return;
		}
		lane.inFlight = true;
		lane.lastFetch = now;
		var timer = 0, settled = false;
		var finish = function(ok) {
			if (settled) return;
			settled = true;
			if (timer) { clearTimeout(timer); timer = 0; }
			lane.inFlight = false;
			if (ok) {
				lane.fails = 0;
				lane.nextRetryAt = 0;
			} else {
				lane.fails = Math.min(6, lane.fails + 1);
				lane.nextRetryAt = Date.now() + Math.min(120000, intervalMs * Math.pow(2, lane.fails));
			}
		};
		timer = setTimeout(function() { finish(false); }, timeoutMs + Math.max(0, Number(o.deferMs) || 0));
		// Defer out of the current microtask/tick so LuCI rpc.batch() NEVER packs a slow
		// plugin call into the same POST /ubus/ HTTP batch array as core Zora RPCs.
		var deferMs = Math.max(16, Number(o.deferMs) || 20);
		setTimeout(function() {
			if (settled) return;
			Promise.resolve().then(function() { return o.run(); }).then(function(res) {
				if (settled) return;
				finish(res !== false);
			}, function() {
				if (settled) return;
				finish(false);
			});
		}, deferMs);
	},

	scheduleExternalModules: function(force) {
		var self = this;
		if (!this.zwidgets || typeof this.zwidgets.getExternalModules !== 'function') return;
		var timingForScope = function(scope) {
			var isRemote = String(scope || '').toLowerCase() === 'remote';
			return {
				intervalMs: Math.max(isRemote ? 30000 : 15000, self.getSlowPollMs()),
				timeoutMs: isRemote ? 8000 : 4000
			};
		};
		var scopes = this._moduleScopes || {};
		var deferMs = this._corePainted ? 30 : 260;
		var list = this.zwidgets.getExternalModules();
		if (!list.length && typeof this.zwidgets.discoverExternalModules === 'function') {
			this.scheduleModulePoll('_discover', {
				intervalMs: 60000,
				timeoutMs: 5000,
				deferMs: deferMs,
				force: false,
				run: function() { return self.zwidgets.discoverExternalModules(!!force); }
			});
			return;
		}
		for (var i = 0; i < list.length; i++) {
			(function(spec) {
				if (!spec || !spec.id || typeof spec.run !== 'function') return;
				var tm = timingForScope(scopes[spec.id] || spec.defaultScope || 'remote');
				self.scheduleModulePoll(spec.id, {
					widgetId: spec.widgetId || '',
					intervalMs: tm.intervalMs,
					timeoutMs: tm.timeoutMs,
					deferMs: deferMs,
					force: !!force,
					run: function() { return spec.run(); }
				});
			})(list[i]);
		}
	},

	// Decoupled per-client link metadata registry (populated by any module such as zora.ap.ssh
	// or a future switch/bridge module). Clients card reads only this normalized map.
	setClientMeta: function(sourceId, metaMap) {
		var src = String(sourceId || '').trim();
		if (!src) return;
		if (!this._clientMetaBySource) this._clientMetaBySource = {};
		if (!metaMap || typeof metaMap !== 'object' || !Object.keys(metaMap).length) {
			delete this._clientMetaBySource[src];
		} else {
			this._clientMetaBySource[src] = metaMap;
		}
		var merged = {};
		var sources = Object.keys(this._clientMetaBySource);
		for (var i = 0; i < sources.length; i++) {
			var sId = sources[i], sMap = this._clientMetaBySource[sId];
			if (!sMap || typeof sMap !== 'object') continue;
			var macs = Object.keys(sMap);
			for (var j = 0; j < macs.length; j++) {
				var rawMac = macs[j], k = String(rawMac || '').trim().toLowerCase(), entry = sMap[rawMac];
				if (!k || !entry || typeof entry !== 'object') continue;
				var link = String(entry.link || '').toLowerCase();
				if (link !== 'wifi' && link !== 'wired') continue;
				var prev = merged[k];
				if (prev && prev.link === 'wifi' && link === 'wifi') {
					var pSig = Number(prev.signalLevel || 0), nSig = Number(entry.signalLevel || 0);
					if (nSig < pSig) continue;
				}
				merged[k] = {
					source: sId,
					link: link,
					band: String(entry.band || ''),
					bandShort: String(entry.bandShort || ''),
					apName: String(entry.apName || ''),
					rssi: (entry.rssi != null && isFinite(Number(entry.rssi))) ? Number(entry.rssi) : null,
					snr: (entry.snr != null && isFinite(Number(entry.snr))) ? Number(entry.snr) : null,
					signalLevel: Math.max(0, Math.min(4, Number(entry.signalLevel || 0) | 0)),
					txrate: String(entry.txrate || ''),
					mode: String(entry.mode || ''),
					mlo: !!entry.mlo,
					note: String(entry.note || '')
				};
			}
		}
		this._clientMeta = merged;
		this._clientMetaVer = (this._clientMetaVer || 0) + 1;
		if (this.surface === 'dashboard' && this.isWidgetVisible) {
			if (this.isWidgetVisible('clients')) this.updateClientsWidget(false);
			if (this.isWidgetVisible('device_timeline') && this.zdevtimeline && this.zdevtimeline.data && typeof this.zdevtimeline.render === 'function') {
				this.zdevtimeline.render();
			}
		}
	},

	getClientMeta: function(macRaw) {
		var k = String(macRaw || '').trim().toLowerCase();
		if (!k || !this._clientMeta) return null;
		return this._clientMeta[k] || null;
	},

	fetchAllDashboardData: function(forceSlow) {
		var self = this;
		// Always trigger external L2 plugins completely detached on Lane C.
		this.scheduleExternalModules(!!forceSlow);
		if (forceSlow) {
			// Stream fast (20ms) and slow core (~170ms) independently; never wait on Lane C plugins.
			var fJob = this.fetchFastTraffic().then(function() {
				if (self.surface === 'dashboard') self.updateAllWidgets(false);
			}).catch(function() {});
			var sJob = this.fetchSlowDashboard(true).then(function() {
				self._corePainted = true;
				if (self.surface === 'dashboard') self.updateAllWidgets(true);
			}).catch(function() {});
			return Promise.all([fJob, sJob]).then(function() { return { didSlow: true }; });
		}
		var needSlow = (Date.now() - this.lastSlowFetch >= this.getSlowPollMs()), isHistorical = (this.trafficRange === 'yesterday' || this.trafficRange === 'custom');
		if (needSlow && !this._slowInFlight) {
			// Detached Lane B: slow core refreshes without delaying Lane A 1s traffic ticks.
			this.fetchSlowDashboard(false).then(function(ok) {
				if (ok && self.surface === 'dashboard') self.updateAllWidgets(true);
			}).catch(function() {});
		}
		if (isHistorical || this._fastInFlight) return Promise.resolve({ didSlow: false, skipped: true });
		return this.fetchFastTraffic().then(function() { return { didSlow: false }; });
	},

	getWanDev: function() {
		var h = this.health || {}, gw = h.gateway || {}, d = this.dash || {};
		return gw.wan_dev || h.wan_dev || d.wan_dev || 'wan';
	},

	renderThemeOnly: function() {
		var self = this, root = E('div', { 'class': 'zora-overview-root zora-theme-only-wrap' });
		this.rootEl = root;
		var isBooting = !!this.coreUnavailable;
		var draw = function() {
			root.innerHTML = '';
			var ico = E('span', { 'class': 'zora-theme-only-ico', 'aria-hidden': 'true' });
			ico.innerHTML = '<svg width="20" height="20" viewBox="0 0 28 28" fill="none"><rect x="4" y="8" width="4.5" height="14" rx="2.25" fill="currentColor"/><rect x="10.5" y="4" width="4.5" height="20" rx="2.25" fill="currentColor"/><rect x="17" y="10" width="4.5" height="12" rx="2.25" fill="currentColor"/><circle cx="24" cy="7.5" r="2.2" fill="currentColor"/></svg>';
			var card = isBooting
				? E('section', { 'class': 'zora-theme-only-card', 'aria-label': Ltxt('Zora 后端启动中', 'Zora Backend Starting') }, [
					E('div', { 'class': 'zora-theme-only-head' }, [
						ico,
						E('div', {}, [
							E('h2', { 'class': 'zora-theme-only-title' }, Ltxt('Zora 后端启动中 / 暂不可用', 'Zora Backend Starting / Unavailable')),
							E('span', { 'class': 'badge-pill' }, Ltxt('正在等待 zora.core 响应', 'Waiting for zora.core'))
						])
					]),
					E('p', { 'class': 'zora-theme-only-desc' }, Ltxt(
						'已检测到 /usr/sbin/zorad，但后端服务尚未在 ubus 上就绪（常见于路由器刚开机或服务正在重启）。页面将在 3 秒后自动重试连接。',
						'zora-core (/usr/sbin/zorad) is installed, but the backend has not registered on ubus yet (typical right after boot or a service restart). This page will retry automatically in 3 seconds.'
					)),
					E('p', { 'class': 'zora-theme-only-hint' }, Ltxt(
						'如果持续无法连接，可在 SSH 中执行 /etc/init.d/zorad status_detail 或 /etc/init.d/zorad restart 查看服务状态。',
						'If it remains unavailable, run /etc/init.d/zorad status_detail or /etc/init.d/zorad restart over SSH to inspect the daemon.'
					)),
					E('div', { 'class': 'zora-theme-only-acts' }, [
						E('button', { 'type': 'button', 'class': 'btn-tactile is-primary', 'click': function() { window.location.reload(); } }, Ltxt('立即重试', 'Retry Now')),
						E('a', { 'class': 'btn-ghost', 'href': L.url('admin/status/overview') }, Ltxt('前往 LuCI 状态总览', 'Go to LuCI Status Overview'))
					])
				])
				: E('section', { 'class': 'zora-theme-only-card', 'aria-label': Ltxt('Zora 仅主题模式', 'Zora Theme-Only Mode') }, [
					E('div', { 'class': 'zora-theme-only-head' }, [
						ico,
						E('div', {}, [
							E('h2', { 'class': 'zora-theme-only-title' }, Ltxt('Zora 仅主题模式', 'Zora Theme-Only Mode')),
							E('span', { 'class': 'badge-pill' }, Ltxt('纯主题 · 未安装 zora-core', 'Theme-Only · zora-core not installed'))
						])
					]),
					E('p', { 'class': 'zora-theme-only-desc' }, Ltxt(
						'luci-theme-zora 正在为原生 LuCI 界面提供视觉主题。未检测到 zora-core 后端服务，因此此处不展示实时遥测与控制台卡片；所有原生 LuCI 页面、浅色/深色外观、语言切换与主题回退均可正常使用。',
						'luci-theme-zora is active for styling LuCI, and the optional zora-core backend is not installed. Telemetry and console widgets are disabled; all native LuCI pages, Light/Dark mode, language switching, and Theme Fallback work normally.'
					)),
					E('p', { 'class': 'zora-theme-only-hint' }, Ltxt(
						'如需启用 4 维实时流量、设备时间线、被动应用识别与防火墙控制台，请按需安装 zora-core 软件包。',
						'Install the optional zora-core package if you want 4-way live telemetry, device timeline, passive AppID, and the firewall console.'
					)),
					E('div', { 'class': 'zora-theme-only-acts' }, [
						E('a', { 'class': 'btn-tactile is-primary', 'href': L.url('admin/status/overview') }, Ltxt('前往 LuCI 状态总览', 'Go to LuCI Status Overview')),
						E('button', { 'type': 'button', 'class': 'btn-ghost', 'click': function() { if (window.ZoraShell && window.ZoraShell.openStudio) window.ZoraShell.openStudio(); } }, Ltxt('外观与主题回退', 'Appearance & Fallback'))
					])
				]);
			root.appendChild(card);
		};
		draw();
		if (isBooting && !this._coreRetryScheduled) {
			this._coreRetryScheduled = true;
			setTimeout(function() {
				if (self.rootEl && document.body.contains(self.rootEl)) {
					safeCall(zrpc.callCapabilities()).then(function(cap) {
						if (cap && typeof cap === 'object' && Object.keys(cap).length > 0) {
							window.location.reload();
						}
					});
				}
			}, 3000);
		}
		if (!this._themeOnlyLangBound) {
			this._themeOnlyLangBound = true;
			window.addEventListener('zora:lang-changed', function() {
				if (self.rootEl && document.body.contains(self.rootEl)) draw();
			});
		}
		return root;
	},

	render: function() {
		if (this.themeOnly || this.coreUnavailable) return this.renderThemeOnly();
		var self = this, root = E('div', { 'class': 'zora-overview-root' });
		this.rootEl = root;
		this.dashWrapEl = E('div', { 'id': 'zora-surface-dashboard', 'class': 'dashboard-stack' });
		this.editToolbarEl = E('div', { 'id': 'zora-edit-toolbar', 'class': 'bento-edit-toolbar', 'hidden': 'hidden' });
		this.gridEl = E('div', { 'id': 'zora-bento-grid', 'class': 'bento-grid' });
		this.dashWrapEl.appendChild(this.editToolbarEl);
		this.dashWrapEl.appendChild(this.gridEl);
		this.settingsWrapEl = E('div', { 'id': 'zora-surface-settings', 'hidden': 'hidden' });
		this.settingsCtrl = zsettings.create({
			ov: this,
			section: this.settingsSection,
			onBack: function() { self.switchSurface('dashboard', false); },
			onSectionChange: function(sec) { self.settingsSection = sec; self.syncUrlHash(); },
			onPollChange: function(sec) { self.pollSec = sec; self.pollTick = 0; self.updateClientsHeader(); },
			onSlowPollChange: function(sec) { self.applySlowPollSec(sec); },
			onResetBento: function() {
				self.layout = zrpc.resetBentoLayout(); self.bentoLayout = self.layout;
				if (self.surface === 'dashboard') { self.rebuildBentoGrid(); self.fetchAllDashboardData(true).then(function() { self.updateAllWidgets(); }); }
			}
		});
		this.settingsCtrl.ov = this;
		this.settingsCtrl.caps = this.capabilities || {};
		root.appendChild(this.dashWrapEl); root.appendChild(this.settingsWrapEl);

		this.buildEditToolbar(); this.rebuildBentoGrid();
		this.mountDeviceDrawer(); this.mountTrendDrawer(); this.mountWidgetDrawer(); this.mountTimeSliceDrawer();
		if (this.zwidgets) this.zwidgets.mountOverlays();
		if (this.zproxymap) this.zproxymap.mountOverlays();
		this.bindEvents();

		this.switchSurface(this.surface, this.editMode, this.settingsSection, true);
		if (this.surface === 'dashboard') {
			this.updateAllWidgets(true);
			if (this._needSlowRefetch) { this._needSlowRefetch = false; this.fetchAllDashboardData(true).then(function() { self.updateAllWidgets(true); }); }
		}
		if (!this._pollAdded) {
			this._pollAdded = true;
			this._pollFn = function() {
				if (self.surface !== 'dashboard' || self.livePaused || document.hidden) return Promise.resolve();
				self.pollTick = (self.pollTick + 1) % Math.max(1, self.pollSec);
				if (self.pollTick !== 0) return Promise.resolve();
				return self.fetchAllDashboardData(false).then(function(meta) { if (!meta || !meta.skipped) self.updateAllWidgets(meta ? meta.didSlow : false); });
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
					setTextIf(dom.byId('zora-footer-ver'), 'Zora v' + res.current);
					if (window.ZoraShell && window.ZoraShell.syncUpdateBadge) window.ZoraShell.syncUpdateBadge(res);
					if (self.surface === 'dashboard' && self.isWidgetVisible('orb')) self.updateOrbCard();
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

	byId: function(id) { return (this.rootEl && this.rootEl.querySelector('[id="' + id + '"]')) || dom.byId(id); },

	syncUrlHash: function(usePush) {
		var h = this.surface === 'settings' ? ((this.settingsSection && this.settingsSection !== 'appearance') ? ('#settings:' + this.settingsSection) : '#settings') : (this.editMode ? '#edit' : '');
		var targetUrl = L.url('admin/zora') + h;
		try { if (usePush && window.location.hash !== h) history.pushState(null, '', targetUrl); else history.replaceState(null, '', targetUrl); } catch (e) {}
		window.dispatchEvent(new CustomEvent('zora:subview-changed', { detail: { sub: this.surface, section: this.settingsSection, edit: this.editMode } }));
	},

	switchSurface: function(surface, editMode, section, silent, forceDiscard) {
		var prevSurf = this.surface, prevSec = this.settingsSection;
		var nextSurf = (surface === 'settings') ? 'settings' : 'dashboard', surfaceChanged = (prevSurf !== nextSurf), self = this;
		var nextSec = section ? zsettings.normalizeSection(section) : this.settingsSection;
		var sectionChanged = !!(nextSurf === 'settings' && nextSec && nextSec !== prevSec);
		if (!forceDiscard && prevSurf === 'settings' && nextSurf === 'dashboard' &&
			this.settingsCtrl && typeof this.settingsCtrl.hasDirtyChanges === 'function' && this.settingsCtrl.hasDirtyChanges() &&
			typeof this.settingsCtrl.confirmDiscard === 'function') {
			// Restore URL hash and nav active state while confirmation is open (covers Dock/Topbar clicks)
			setTimeout(function() { if (self.surface === 'settings') self.syncUrlHash(false); }, 0);
			this.settingsCtrl.confirmDiscard(function() {
				self.switchSurface(nextSurf, editMode, section, false, true);
			});
			return;
		}
		if (surfaceChanged) {
			this._surfaceScrollY = this._surfaceScrollY || { dashboard: 0, settings: 0 };
			this._surfaceScrollY[prevSurf] = window.scrollY || window.pageYOffset || 0;
			if (prevSurf === 'dashboard' && this.dashWrapEl && typeof this.dashWrapEl.querySelectorAll === 'function') {
				var savedInner = [];
				this.dashWrapEl.querySelectorAll('.bento-body, .active-clients-list, .zora-ut-scroll').forEach(function(el) {
					if (el && el.scrollTop > 0) savedInner.push([el, el.scrollTop]);
				});
				this._dashInnerScroll = savedInner;
			}
			if (nextSurf === 'settings' && window.ZoraShell && typeof window.ZoraShell.closeOverlays === 'function') {
				window.ZoraShell.closeOverlays();
			}
		}
		if (surfaceChanged && nextSurf === 'dashboard' && this.settingsCtrl) {
			if (typeof this.settingsCtrl.clearDirtyMarks === 'function') this.settingsCtrl.clearDirtyMarks();
			if (typeof this.settingsCtrl.updateDirtyBar === 'function') this.settingsCtrl.updateDirtyBar();
		}
		this.surface = nextSurf;
		if (typeof editMode === 'boolean') this.editMode = (nextSurf === 'dashboard') ? editMode : false;
		if (section) this.settingsSection = nextSec;
		this.dashWrapEl.hidden = (nextSurf !== 'dashboard');
		this.settingsWrapEl.hidden = (nextSurf !== 'settings');
		if (surfaceChanged) {
			var activeWrap = nextSurf === 'settings' ? this.settingsWrapEl : this.dashWrapEl;
			var inactiveWrap = nextSurf === 'settings' ? this.dashWrapEl : this.settingsWrapEl;
			if (inactiveWrap) clearTransientAnim(inactiveWrap, ['zora-sec-enter']);
			if (activeWrap) triggerTransientAnim(activeWrap, 'zora-sec-enter', ['zora-sec-enter'], 260);
		}
		var hadSettingsJump = !!(nextSurf === 'settings' && (window._zoraSettingsAnchor || window.__zoraPendingSettingsFocus));
		if (nextSurf === 'settings') {
			this.setEditMode(false, true);
			this.settingsCtrl.mount(this.settingsWrapEl, this.settingsSection);
		} else {
			this.setEditMode(this.editMode, true);
			if (!this.dashboardLoaded) {
				this.dashboardLoaded = true;
				this.fetchAllDashboardData(true).then(function() { self.updateAllWidgets(true); });
			} else {
				this.updateAllWidgets(true);
				if (Date.now() - this.lastSlowFetch >= this.getSlowPollMs()) this.fetchAllDashboardData(true).then(function() { self.updateAllWidgets(true); });
			}
		}
		if (surfaceChanged && !(nextSurf === 'settings' && (hadSettingsJump || window._zoraSettingsAnchor || window.__zoraPendingSettingsFocus))) {
			var targetY = (nextSurf === 'settings' && sectionChanged) ? 0 : ((this._surfaceScrollY && this._surfaceScrollY[nextSurf]) || 0);
			var innerSnap = (nextSurf === 'dashboard') ? (this._dashInnerScroll || []) : null;
			var restoreScroll = function() {
				if (typeof window.scrollTo === 'function') window.scrollTo(0, targetY);
				if (innerSnap && innerSnap.length) {
					for (var ii = 0; ii < innerSnap.length; ii++) {
						var pair = innerSnap[ii];
						if (pair && pair[0] && pair[1] > 0) pair[0].scrollTop = pair[1];
					}
				}
			};
			if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(restoreScroll);
			else restoreScroll();
		}
		if (!silent) this.syncUrlHash(surfaceChanged);
		window.dispatchEvent(new CustomEvent('zora:bento-edit-state', { detail: { editing: this.editMode, surface: this.surface } }));
	},

	/* ======================================================================
	   8 BENTO WIDGET SHELLS
	   ====================================================================== */
	buildWidgetShell: function(cfg, meta) {
		var self = this, id = cfg.id;

		if (id === 'clients') {
			var searchBtn = makeIconBtn(SVG_SEARCH, 'micro-pill zora-icon-pill' + ((this.clientsSearchOpen || this.clientsQuery) ? ' is-live is-active' : ''), Ltxt('搜索终端', 'Search clients'), function() {
				self.clientsSearchOpen = !self.clientsSearchOpen;
				if (!self.clientsSearchOpen && self.clientsQuery) { self.clientsQuery = ''; var sInp = self.byId('zora-cl-search'); if (sInp) sInp.value = ''; }
				self.updateClientsHeader(); self.updateClientsWidget();
				if (self.clientsSearchOpen) { var inp = self.byId('zora-cl-search'); if (inp) inp.focus(); }
			}, { 'id': 'zora-cl-search-btn' });
			var searchIco = E('span', { 'class': 'zora-cl-search-ico', 'aria-hidden': 'true' }); searchIco.innerHTML = SVG_SEARCH;
			var searchClear = makeIconBtn(SVG_CLOSE_X, 'zora-search-clear-btn', Ltxt('清除并收起搜索', 'Clear search'), function() {
				self.clientsQuery = ''; self.clientsSearchOpen = false;
				var inp = self.byId('zora-cl-search'); if (inp) inp.value = '';
				self.updateClientsHeader(); self.updateClientsWidget();
			}, { 'id': 'zora-cl-search-clear' });
			var initTip = self.livePaused ? Ltxt('已暂停 · 点击恢复', 'Paused · Click to resume') : Ltxt(self.pollSec + 's 实时 · 点击暂停', self.pollSec + 's Live · Click to pause');
			var liveBtn = makeIconBtn(self.livePaused ? SVG_LIVE_PLAY : SVG_LIVE_PAUSE, 'micro-pill zora-icon-pill ' + (self.livePaused ? 'is-paused' : 'is-live'), initTip, function() {
				self.livePaused = !self.livePaused; self.updateClientsHeader(); self.updateOrbCard();
				toast(self.livePaused ? Ltxt('已暂停实时刷新', 'Live refresh paused') : Ltxt('已恢复 ' + self.pollSec + 's 实时刷新', 'Resumed ' + self.pollSec + 's live refresh'));
			}, { 'id': 'zora-live-toggle', 'aria-pressed': self.livePaused ? 'true' : 'false' });
			liveBtn._liveSig = (self.livePaused ? '1' : '0') + '|' + self.pollSec + '|' + zi18n.getLang();

			var listEl = E('div', { 'class': 'active-clients-list', 'id': 'zora-active-clients' });
			bindActivate(listEl, function(ev) {
				var t = ev.target && ev.target.closest;
				var limBtn = t ? ev.target.closest('[data-limit-ip], [data-limit-mac]') : null;
				if (limBtn) { ev.stopPropagation(); self.openInspector(limBtn.getAttribute('data-limit-ip') || '', limBtn.getAttribute('data-limit-mac') || '', true); return true; }
				var card = t ? ev.target.closest('[data-open-ip], [data-open-mac]') : null;
				if (card) {
					var rowEl = (card.classList && card.classList.contains('client-card')) ? card : (card.closest ? card.closest('.client-card') : null);
					var devObj = (rowEl && rowEl._dev) || null;
					if (devObj && !devObj.mac && devObj.ingress && !devObj.ip) {
						self.switchSurface('settings', false, 'wg');
						return true;
					}
					self.openInspector(card.getAttribute('data-open-ip') || '', card.getAttribute('data-open-mac') || '', false, devObj);
					return true;
				}
				return false;
			});

			return E('div', { 'class': 'bento-inner' }, [
				E('div', { 'class': 'card-head' }, [
					E('div', { 'class': 'card-head-left' }, [
						E('h2', { 'class': 'card-title' }, meta.title),
						E('div', { 'class': 'wan-capsule tabular', 'id': 'zora-wan-meta' }, [
							E('span', { 'class': 'mono wan-iface zora-wan-if zora-muted-note', 'id': 'zora-wan-iface' }, this.getWanDev()),
							E('span', { 'class': 'zora-wan-mode-sep', 'style': 'opacity:0.35;' }, '·'),
							E('span', { 'id': 'zora-wan-mode', 'class': 'z-status is-accent' }, [E('span', { 'class': 'z-status-dot', 'aria-hidden': 'true' }), E('span', { 'class': 'z-status-lbl' }, Ltxt('分流', 'Split'))])
						])
					]),
					E('div', { 'class': 'card-head-right' }, [
						searchBtn,
						E('select', {
							'class': 'micro-pill zora-sort-select', 'id': 'zora-clients-sort', 'aria-label': Ltxt('终端排序方式', 'Sort clients'),
							'change': function(ev) { self.clientsSort = ev.target.value || 'total_desc'; zrpc.syncRemotePrefs({ sort: self.clientsSort }); self.updateClientsWidget(); }
						}, [
							{ v: 'total_desc', l: Ltxt('总量最高', 'Total ↓') }, { v: 'total_asc', l: Ltxt('总量最低', 'Total ↑') },
							{ v: 'proxy_desc', l: Ltxt('代理最高', 'Proxy ↓') }, { v: 'proxy_asc', l: Ltxt('代理最低', 'Proxy ↑') },
							{ v: 'direct_desc', l: Ltxt('直连最高', 'Direct ↓') }, { v: 'direct_asc', l: Ltxt('直连最低', 'Direct ↑') },
							{ v: 'live_desc', l: Ltxt('实时最快', 'Live ↓') }
						].map(function(o) { return E('option', { 'value': o.v, 'selected': self.clientsSort === o.v ? 'selected' : null }, o.l); })),
						E('button', { 'type': 'button', 'class': 'micro-pill zora-range-trigger', 'id': 'zora-cl-range-btn', 'data-range-trigger': '1', 'click': function(ev) { self.toggleRangePopover(ev.currentTarget); } }, rangeTriggerInner(self.getRangePillText())),
						E('button', {
							'type': 'button', 'class': 'micro-pill' + (self.clientsFilter !== 'all' ? ' is-active' : ''), 'id': 'zora-cl-filter-btn', 'aria-pressed': self.clientsFilter !== 'all' ? 'true' : 'false',
							'title': Ltxt('筛选终端：全部 / 代理 / 直连 / 已管控', 'Filter clients: All / Proxy / Direct / Limited'),
							'click': function() {
								var order = self.isHonkRunning() ? ['all', 'proxy', 'direct', 'limits'] : ['all', 'direct', 'limits'];
								self.clientsFilter = order[(order.indexOf(self.clientsFilter) + 1) % order.length];
								self.updateClientsHeader(); self.updateClientsWidget();
							}
						}, [E('span', { 'class': 'pill-mini-dot', 'aria-hidden': 'true' }), E('span', { 'id': 'zora-cl-filter-lbl' }, T('common.all'))]),
						liveBtn
					])
				]),
				E('div', { 'class': 'bento-body' }, [
					E('div', { 'class': 'traffic-split-bar', 'id': 'zora-traffic-split' }),
					E('div', { 'class': 'zora-cl-search-bar', 'id': 'zora-cl-search-wrap', 'hidden': (this.clientsSearchOpen || this.clientsQuery) ? null : 'hidden' }, [
						searchIco,
						E('input', {
							'type': 'text', 'class': 'zora-bare-input', 'id': 'zora-cl-search',
							'placeholder': Ltxt('搜索终端名称 / IP / MAC…', 'Search name / IP / MAC…'), 'autocomplete': 'off', 'value': self.clientsQuery || '',
							'input': function(ev) { self.clientsQuery = ev.target.value || ''; self.updateClientsHeader(); self.updateClientsWidget(); },
							'keydown': function(ev) {
								if (ev.key === 'Escape') { ev.stopPropagation(); self.clientsQuery = ''; self.clientsSearchOpen = false; ev.target.value = ''; self.updateClientsHeader(); self.updateClientsWidget(); }
							}
						}),
						searchClear
					]),
					listEl
				])
			]);
		}

		if (id === 'orb') {
			var orbSyncBtn = E('button', { 'type': 'button', 'class': 'orb-action-pill', 'id': 'zora-act-sync', 'data-orb-act': 'sync', 'title': Ltxt('重新下发并校验防火墙规则', 'Re-apply and verify firewall rules'), 'click': function(ev) { self.handleSync(ev.currentTarget); } });
			orbSyncBtn.innerHTML = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/></svg><span>' + esc(Ltxt('刷新规则', 'Sync Rules')) + '</span>';
			var orbAdBtn = E('button', { 'type': 'button', 'class': 'orb-action-pill', 'id': 'zora-act-adblock', 'data-orb-act': 'adblock', 'title': Ltxt('点击停用 DNS 广告防护（持续放行，再次点击恢复）', 'Disable DNS adblock persistently until toggled off'), 'click': function(ev) { self.handleToggleAdblock(ev.currentTarget); } }, [E('span', { 'class': 'pill-dot' }), E('span', { 'id': 'zora-act-adblock-lbl' }, Ltxt('广告放行', 'Allow Ads'))]);
			var specsEl = E('div', { 'class': 'orb-specs', 'id': 'zora-orb-specs' });
			specsEl.addEventListener('click', function(ev) {
				var t = ev.target && ev.target.closest;
				if (!t) return;
				var copyBtn = ev.target.closest('[data-copy-ip]');
				if (copyBtn) { var ip = copyBtn.getAttribute('data-copy-ip') || ''; if (ip) copyText(ip, copyBtn.getAttribute('data-copy-lbl') || 'WAN IP'); return; }
				if (ev.target.closest('[data-orb-stun]')) { self.handleOrbStunProbe(); return; }
				var capBtn = ev.target.closest('[data-cap-sec]');
				if (capBtn) { var sec = capBtn.getAttribute('data-cap-sec') || ''; if (sec) self.switchSurface('settings', false, sec); return; }
				var allSvcBtn = ev.target.closest('[data-orb-svc-all]');
				if (allSvcBtn) self.toggleServicesPopover(allSvcBtn);
			});
			return E('div', { 'class': 'bento-inner orb-widget-inner' }, [
				E('div', { 'class': 'orb-hero-band', 'id': 'zora-orb-hero', 'data-gw-state': 'healthy', 'data-orb-state': 'healthy' }, [
					E('div', { 'class': 'orb-heading-wrap' }, [
						E('div', { 'class': 'orb-title-row' }, [
							E('h2', { 'class': 'orb-title', 'id': 'zora-orb-title' }, meta.title),
							E('span', { 'class': 'z-status is-ok', 'id': 'zora-orb-status-pill' }, [E('span', { 'class': 'z-status-dot', 'aria-hidden': 'true' }), E('span', {}, T('common.healthy'))]),
							E('span', { 'class': 'orb-title-meta' }, [
								E('span', { 'class': 'mono zora-muted-note zora-orb-ver', 'id': 'zora-orb-ver' }, 'v4.6.2'),
								E('span', { 'class': 'orb-title-meta-sep', 'aria-hidden': 'true' }, '·'),
								E('span', { 'class': 'orb-live-tag mono tabular zora-muted-note', 'id': 'zora-orb-live-tag', 'title': T('orb.live_tag_title') }, self.formatOrbLiveTag())
							])
						]),
						E('div', { 'class': 'orb-hw-line mono tabular', 'id': 'zora-orb-hw-line' }, 'Load -- · Up --')
					])
				]),
				E('div', { 'class': 'bento-body orb-body' }, [
					specsEl,
					E('div', { 'class': 'orb-footer-controls' }, [
						E('div', { 'class': 'orb-quick-row' }, [
							E('button', { 'type': 'button', 'class': 'orb-action-pill', 'id': 'zora-act-ipv6', 'data-orb-act': 'ipv6', 'click': function(ev) { self.handleToggleIpv6(ev.currentTarget); } }, [E('span', { 'class': 'pill-dot' }), E('span', {}, Ltxt('IPv6 双栈', 'IPv6'))]),
							E('button', { 'type': 'button', 'class': 'orb-action-pill', 'id': 'zora-act-panic', 'data-orb-act': 'panic', 'click': function(ev) { self.handleTogglePanic(ev.currentTarget); } }, [E('span', { 'class': 'pill-dot' }), E('span', {}, Ltxt('陌生隔离', 'Lockdown'))]),
							orbSyncBtn, orbAdBtn
						])
					])
				])
			]);
		}

		if (id === 'trend') {
			var trendBody = E('div', { 'class': 'bento-body', 'id': 'zora-trend-body' });
			var trendScrubbed = false;
			var syncTrendFocus = function(idx, spotlight) {
				var st = self._trendState;
				if (!st || !st.pts || !st.pts.length) return;
				var item = st.pts[idx] || st.pts[0], detailEl = trendBody.querySelector('#zora-trend-detail'), barsEl = trendBody.querySelector('#zora-trend-bars');
				if (detailEl && item) { var detHtml = self.buildTrendDetailHtml(item, st.isDirectOnly); if (detailEl._lastHtml !== detHtml) { detailEl.innerHTML = detHtml; detailEl._lastHtml = detHtml; } }
				if (barsEl) {
					if (typeof spotlight === 'boolean') barsEl.classList.toggle('is-spotlight', spotlight);
					barsEl.querySelectorAll('.zora-trend-col').forEach(function(col) { col.classList.toggle('is-active', Number(col.getAttribute('data-trend-idx')) === idx); });
				}
			};
			var onTrendHover = function(ev) { var col = ev.target && ev.target.closest ? ev.target.closest('.zora-trend-col') : null; if (col) syncTrendFocus(Number(col.getAttribute('data-trend-idx')), true); };
			trendBody.addEventListener('pointerover', onTrendHover);
			trendBody.addEventListener('focusin', onTrendHover);
			// Horizontal scrub across trend bars
			trendBody.addEventListener('pointerdown', function(ev) {
				if (ev.button && ev.button !== 0) return;
				var barsEl = ev.target && ev.target.closest ? ev.target.closest('#zora-trend-bars') : null;
				if (!barsEl) return;
				var pid = ev.pointerId, startX = ev.clientX;
				trendScrubbed = false;
				var scrubAt = function(cx) {
					var cols = barsEl.querySelectorAll('.zora-trend-col');
					if (!cols.length) return;
					var rect = barsEl.getBoundingClientRect();
					if (rect.width <= 0) return;
					var ratio = Math.max(0, Math.min(0.9999, (cx - rect.left) / rect.width));
					var idx = Math.floor(ratio * cols.length);
					self.trendSelectedIdx = idx;
					syncTrendFocus(idx, true);
				};
				var onMove = function(me) {
					if (me.pointerId !== pid) return;
					if (Math.abs(me.clientX - startX) > 6) { trendScrubbed = true; scrubAt(me.clientX); }
				};
				var onUp = function(ue) {
					if (ue.pointerId !== pid) return;
					window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp); window.removeEventListener('pointercancel', onUp);
					if (trendScrubbed) setTimeout(function() { trendScrubbed = false; }, 60);
				};
				window.addEventListener('pointermove', onMove); window.addEventListener('pointerup', onUp); window.addEventListener('pointercancel', onUp);
			});
			bindActivate(trendBody, function(ev) {
				if (trendScrubbed) return true;
				var col = ev.target && ev.target.closest ? ev.target.closest('.zora-trend-col') : null;
				if (col) { var idx = Number(col.getAttribute('data-trend-idx')); self.trendSelectedIdx = idx; syncTrendFocus(idx, false); self.openTrendDrawer(idx); return true; }
				if (ev.type === 'click') {
					var detailHit = ev.target && ev.target.closest ? ev.target.closest('#zora-trend-detail') : null;
					if (detailHit && self._trendState && self._trendState.pts && self._trendState.pts.length) {
						var curIdx = (self.trendSelectedIdx != null && self.trendSelectedIdx >= 0 && self.trendSelectedIdx < self._trendState.pts.length) ? self.trendSelectedIdx : self._trendState.activeIdx;
						self.openTrendDrawer(curIdx);
					}
				}
				return false;
			});
			trendBody.addEventListener('pointerleave', function() {
				var st = self._trendState;
				if (!st || !st.pts || !st.pts.length) return;
				syncTrendFocus((self.trendSelectedIdx != null && self.trendSelectedIdx >= 0 && self.trendSelectedIdx < st.pts.length) ? self.trendSelectedIdx : st.activeIdx, false);
			});
			return E('div', { 'class': 'bento-inner' }, [
				E('div', { 'class': 'card-head' }, [
					/* space #1: compact total/peak summary lives in the card header at normal heights */
					E('div', { 'class': 'card-head-left' }, [E('h2', { 'class': 'card-title' }, meta.title), E('span', { 'class': 'zora-tr-head-summary tabular zora-muted-note', 'id': 'zora-tr-head-summary' }, '')]),
					E('div', { 'class': 'card-head-right' }, [
						E('button', { 'type': 'button', 'class': 'micro-pill zora-range-trigger', 'id': 'zora-tr-range-btn', 'data-range-trigger': '1', 'click': function(ev) { self.toggleRangePopover(ev.currentTarget); } }, rangeTriggerInner(self.getRangePillText())),
						E('button', { 'type': 'button', 'class': 'btn-ghost is-sm', 'id': 'zora-tr-rank-btn', 'title': Ltxt('查看当前范围设备 / 应用 / 代理 / 直连排行', 'View Client / App / Proxy / Direct rankings for this range'), 'click': function() { self.openTrendDrawerRange(self.trafficRange || 'today'); } }, Ltxt('排行', 'Rank')),
						E('button', { 'type': 'button', 'class': 'micro-pill' + (self.trendMode === 'direct' ? ' is-active' : ''), 'id': 'zora-tr-mode-btn', 'aria-pressed': self.trendMode === 'direct' ? 'true' : 'false', 'title': Ltxt('切换视图：分流 / 直连', 'Toggle view: Split / Direct'), 'click': function() { self.trendMode = (self.trendMode === '4way') ? 'direct' : '4way'; zrpc.syncRemotePrefs({ trend_mode: self.trendMode }); self.updateTrendHeader(); self.updateTrendCard(); } }, [E('span', { 'class': 'pill-mini-dot', 'aria-hidden': 'true' }), E('span', { 'id': 'zora-tr-mode-lbl' }, self.trendMode === 'direct' ? Ltxt('直连', 'Direct') : Ltxt('分流', 'Split'))])
					])
				]),
				trendBody
			]);
		}

		if (id === 'apps') {
			var appsBody = E('div', { 'class': 'bento-body', 'id': 'zora-apps-body' });
			bindActivate(appsBody, function(ev) {
				var t = ev.target;
				if (!t || !t.closest) return false;
				var appRow = t.closest('[data-open-app]');
				if (appRow && appsBody.contains(appRow)) { var name = appRow.getAttribute('data-open-app') || ''; if (name) self.openAppInspector(name, appRow.getAttribute('data-open-app-class') || ''); return true; }
				var devCard = t.closest('.zora-apps-dev-card');
				if (devCard && appsBody.contains(devCard)) {
					var dip = devCard.getAttribute('data-dev-ip') || '', dmac = devCard.getAttribute('data-dev-mac') || '';
					self._inspAppsMetric = self.appsMetric || 'bytes';
					self.openInspector(dip, dmac, false, { ip: dip, mac: dmac, name: devCard.getAttribute('data-dev-name') || '', vendor: devCard.getAttribute('data-dev-vendor') || '', ingress: devCard.getAttribute('data-dev-ingress') || '', ingress_tag: devCard.getAttribute('data-dev-ingress-tag') || '' }, 'apps');
					return true;
				}
				return false;
			});
			return E('div', { 'class': 'bento-inner' }, [
				E('div', { 'class': 'card-head' }, [
					E('div', { 'class': 'card-head-left' }, [E('h2', { 'class': 'card-title' }, meta.title), E('span', { 'class': 'zora-muted-note', 'id': 'zora-apps-hour-note', 'hidden': 'hidden' })]),
					E('div', { 'class': 'card-head-right' }, [
						E('div', { 'class': 'seg-control zora-mini-seg' }, [{ k: 'app', l: T('apps.mode_app') }, { k: 'device', l: T('apps.mode_device') }].map(function(o) {
							return E('button', { 'type': 'button', 'class': 'seg-btn' + (self.appsViewMode === o.k ? ' is-active' : ''), 'data-app-mode': o.k, 'click': function() { self.appsViewMode = o.k; self.updateAppsHeader(); self.updateAppsCard(); } }, o.l);
						})),
						E('div', { 'class': 'seg-control zora-mini-seg' }, [{ k: 'bytes', l: T('apps.metric_bytes') }, { k: 'mins', l: T('apps.metric_mins'), tip: T('apps.metric_mins_tip') }].map(function(o) {
							return E('button', {
								'type': 'button', 'class': 'seg-btn' + (self.appsMetric === o.k ? ' is-active' : ''), 'data-app-metric': o.k, 'title': o.tip || '',
								'click': function() {
									self.appsMetric = o.k;
									self._inspAppsMetric = o.k;
									try { localStorage.setItem('zora_apps_metric', o.k); } catch (_) {}
									self.updateAppsHeader();
									self.updateAppsCard();
								}
							}, o.l);
						})),
						E('button', {
							'type': 'button', 'class': 'micro-pill zora-range-trigger' + (self.appsRange === 'custom' ? ' is-active' : ''), 'id': 'zora-apps-range-btn',
							'data-range-trigger': '1', 'aria-haspopup': 'dialog',
							'title': Ltxt('选择应用统计时间范围', 'Select app stats time range'),
							'click': function(ev) { self._openAppsCalPopover(ev.currentTarget); }
						}, rangeTriggerInner(self.getAppsRangeLabel())),
						makeIconBtn(SVG_SETTINGS_SM, 'micro-pill zora-icon-pill', Ltxt('QoS 设置', 'QoS Settings'), function() { self.switchSurface('settings', false, 'qos'); })
					])
				]),
				appsBody
			]);
		}

		if (id === 'events') {
			var evStack = E('div', { 'class': 'bento-body', 'id': 'zora-events-stack' });
			var refreshIngress = function() {
				return safeCall(zrpc.callIngressRadar()).then(function(res) {
					if (res && res.success !== false) { self.ingressRadar = res; self.updateEventsCard(); }
					self.fetchAllDashboardData(true).then(function() { self.updateAllWidgets(true); });
				});
			};
			bindActivate(evStack, function(ev) {
				var t = ev.target;
				if (!t || !t.closest) return false;
				var healEl = t.closest('#zora-sunburst-heal');
				if (healEl && evStack.contains(healEl)) { self.handleSync(); return true; }
				if (ev.type !== 'click') return false;
				var openLogsBtn = t.closest('[data-ev-open-logs]');
				if (openLogsBtn && evStack.contains(openLogsBtn)) { self.switchSurface('settings', false, 'logs'); return true; }
				var openIpsBtn = t.closest('[data-ev-open-ips]');
				if (openIpsBtn && evStack.contains(openIpsBtn)) {
					window._zoraSettingsAnchor = 'zora-guard-ip-card';
					self.switchSurface('settings', false, 'guard');
					window.dispatchEvent(new CustomEvent('zora:settings-anchor', { detail: { id: 'zora-guard-ip-card' } }));
					return true;
				}
				var trustBtn = t.closest('[data-ev-trust]');
				if (trustBtn && evStack.contains(trustBtn)) {
					var pTrust = (evStack._pending || [])[Number(trustBtn.getAttribute('data-ev-trust'))];
					if (!pTrust || !pTrust.mac) return false;
					trustBtn.disabled = true;
					zrpc.callKnownAdd(pTrust.mac).then(function() { toast(Ltxt('已信任终端 ', 'Trusted ') + (pTrust.host || pTrust.ip || pTrust.mac), 'ok'); return refreshIngress(); })
						.catch(function(err) { trustBtn.disabled = false; toast(Ltxt('信任操作失败: ', 'Trust failed: ') + (err.message || ''), 'danger'); });
					return true;
				}
				var banBtn = t.closest('[data-ev-ban]');
				if (banBtn && evStack.contains(banBtn)) {
					var pBan = (evStack._pending || [])[Number(banBtn.getAttribute('data-ev-ban'))];
					if (!pBan || !pBan.mac) return false;
					banBtn.disabled = true;
					zrpc.callBlock(pBan.mac, pBan.host || pBan.vendor || '', pBan.ip || '', 'manual', '0').then(function() { toast(Ltxt('已断网隔离陌生终端 ', 'Blocked unknown device ') + (pBan.ip || pBan.mac), 'warn'); return refreshIngress(); })
						.catch(function(err) { banBtn.disabled = false; toast(Ltxt('封禁失败: ', 'Block failed: ') + (err.message || ''), 'danger'); });
					return true;
				}
				var unblockBtn = t.closest('[data-ev-unblock-ip]');
				if (unblockBtn && evStack.contains(unblockBtn)) {
					var ubIp = (unblockBtn.getAttribute('data-ev-unblock-ip') || '').trim();
					if (!ubIp) return false;
					unblockBtn.disabled = true;
					zrpc.callIpDel(ubIp).then(function() { toast(Ltxt('已解禁 ' + ubIp, 'Unblocked ' + ubIp), 'ok'); return self.fetchSlowDashboard(true); })
						.then(function() { self.updateEventsCard(); self.updateOrbCard(); })
						.catch(function(err) { unblockBtn.disabled = false; toast(Ltxt('解禁失败: ', 'Unblock failed: ') + ((err && err.message) || ''), 'danger'); });
					return true;
				}
				return false;
			});
			return E('div', { 'class': 'bento-inner' }, [
				E('div', { 'class': 'card-head' }, [
					E('div', { 'class': 'card-head-left' }, [E('h2', { 'class': 'card-title' }, meta.title)]),
					E('div', { 'class': 'card-head-right' }, [
						E('div', { 'class': 'seg-control zora-mini-seg', 'id': 'zora-ev-tabs' }, [{ k: 'audit', l: Ltxt('审计', 'Audit') }, { k: 'pending', l: Ltxt('待审', 'Pending') }, { k: 'attacks', l: Ltxt('攻击', 'Sources') }].map(function(o) {
							return E('button', { 'type': 'button', 'class': 'seg-btn', 'data-ev-tab': o.k, 'click': function() { self._eventsTabPicked = true; self.eventsTab = o.k; self.updateEventsCard(); } }, o.l);
						})),
						makeIconBtn(SVG_SETTINGS_SM, 'micro-pill zora-icon-pill', T('nav.settings'), function() { self.switchSurface('settings', false, 'guard'); })
					])
				]),
				evStack
			]);
		}

		if (id === 'qos') {
			return E('div', { 'class': 'bento-inner' }, [
				E('div', { 'class': 'card-head' }, [
					E('div', { 'class': 'card-head-left' }, [E('h2', { 'class': 'card-title' }, meta.title)]),
					E('div', { 'class': 'card-head-right' }, [
						makeIconBtn(SVG_SETTINGS_SM, 'micro-pill zora-icon-pill', Ltxt('QoS 设置', 'QoS Settings'), function() { self.switchSurface('settings', false, 'qos'); })
					])
				]),
				E('div', { 'class': 'bento-body', 'id': 'zora-qos-widget-body' })
			]);
		}

		if (id === 'live_chart' && this.zlivechart) return this.zlivechart.buildShell(cfg, meta);
		if (id === 'proxy_map' && this.zproxymap) return this.zproxymap.buildShell(cfg, meta);
		if (id === 'device_timeline' && this.zdevtimeline) return this.zdevtimeline.buildShell(cfg, meta);
		if (this.zwidgets) { var customShell = this.zwidgets.buildShell(cfg, meta); if (customShell) return customShell; }
		return E('div', { 'class': 'bento-inner' });
	},

	isHonkRunning: function() {
		if (this.capabilities && typeof this.capabilities.proxy_active === 'boolean') return this.capabilities.proxy_active;
		var svcs = asArr(this.health && this.health.services);
		for (var i = 0; i < svcs.length; i++) if (svcs[i].id === 'honk') return !!svcs[i].ok;
		var s = (this.trafficClients && this.trafficClients.summary) || {};
		return ((s.proxy_bytes || 0) > 0 || (s.proxy_dn_bps || 0) > 0 || (s.proxy_up_bps || 0) > 0);
	},

	updateAllWidgets: function(didSlow) {
		if (this.surface !== 'dashboard') return;
		var isFastTick = (didSlow === false);
		if (this.isWidgetVisible('clients')) { this.updateClientsHeader(); this.updateClientsWidget(isFastTick); }
		if (this.isWidgetVisible('orb')) this.updateOrbCard();
		if (this.isWidgetVisible('live_chart') && this.zlivechart) this.zlivechart.render(isFastTick);
		if (this.isWidgetVisible('trend')) { this.updateTrendHeader(); this.updateTrendCard(isFastTick); }
		if (!isFastTick) {
			if (this.isWidgetVisible('proxy_map') && this.zproxymap) this.zproxymap.render();
			if (this.isWidgetVisible('device_timeline') && this.zdevtimeline) this.zdevtimeline.render();
			if (this.isWidgetVisible('apps')) { this.updateAppsHeader(); this.updateAppsCard(); }
			if (this.isWidgetVisible('events')) this.updateEventsCard();
			if (this.isWidgetVisible('qos')) this.updateQosCard();
			if (this.zwidgets) this.zwidgets.updateAll();
		}
		if (this.zwidgets && typeof this.zwidgets.tickLiveFlows === 'function') this.zwidgets.tickLiveFlows(didSlow);
		if (this.activeDrawerIp || this.activeDrawerMac || this._inspEpRefresh) this.refreshOpenInspectorValues();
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
		return m ? (m[1] + ' ' + m[2] + Ltxt('时', ':00')) : (s || '--');
	},
	getRangeLabel: function() {
		var r = this.trafficRange || 'today';
		if (r === 'yesterday') return T('range.yesterday');
		if (r === 'this_week') return T('range.week');
		if (r === 'this_month') return T('range.month');
		if (r === 'all') return T('range.all');
		if (r === 'custom') return this.fmtCustomBound(this.customStart) + ' ~ ' + this.fmtCustomBound(this.customEnd);
		return T('range.today');
	},
	getRangePillText: function() { return this.getRangeLabel(); },
	getRangeTotalPrefix: function() {
		var r = this.trafficRange || 'today';
		if (r === 'yesterday') return Ltxt('昨日总计', 'Yesterday Total');
		if (r === 'this_week') return Ltxt('本周总计', 'Week Total');
		if (r === 'this_month') return Ltxt('本月总计', 'Month Total');
		if (r === 'all') return Ltxt('全部总计', 'All-Time Total');
		if (r === 'custom') return Ltxt('自定义总计', 'Range Total');
		return Ltxt('今日总计', 'Today Total');
	},
	formatTrendXLabel: function(rawLabel) {
		var lb = String(rawLabel || '').trim(), hm = lb.match(/^(\d{2})-(\d{2})\s+(\d{2})$/);
		if (hm) return hm[1] + '/' + hm[2] + ' ' + hm[3] + (isEn() ? ':00' : '时');
		if (/^\d{2}-\d{2}$/.test(lb)) return lb.replace('-', '/');
		if (/^\d{2}$/.test(lb)) return lb + (isEn() ? ':00' : '时');
		return lb;
	},
	formatTrendDetailTitle: function(rawLabel) {
		var lb = String(rawLabel || '').trim(), hm = lb.match(/^(\d{2})-(\d{2})\s+(\d{2})$/);
		if (hm) return isEn() ? (hm[1] + '/' + hm[2] + ' ' + hm[3] + ':00') : (Number(hm[1]) + '月' + Number(hm[2]) + '日 ' + hm[3] + ':00');
		var dm = lb.match(/^(\d{2})-(\d{2})$/);
		if (dm) return isEn() ? (dm[1] + '/' + dm[2]) : (Number(dm[1]) + '月' + Number(dm[2]) + '日');
		var hr = lb.match(/^(\d{2})$/);
		if (hr) { var h0 = Number(hr[1]); return pad2(h0) + ':00–' + pad2(h0 + 1) + ':00'; }
		return lb || '-';
	},

	applyTrafficRange: function(range, cs, ce) {
		var self = this;
		this.trafficRange = range || 'today';
		if (this.trafficRange === 'custom') { this.customStart = cs || ''; this.customEnd = ce || ''; }
		this.trendSelectedIdx = null;
		this.updateClientsHeader(); this.updateTrendHeader();
		var reqCs = this.trafficRange === 'custom' ? this.customStart : '', reqCe = this.trafficRange === 'custom' ? this.customEnd : '';
		var reqSeq = ++this._trafficReqSeq;
		return safeCall(zrpc.callTrafficLive(this.trafficRange, '', reqCs, reqCe, undefined, undefined, { want_1s: self.wants1sSampling() })).then(function(r) {
			if (reqSeq !== self._trafficReqSeq) return;
			self.trafficClients = r || {}; self.trafficTrend = self.trafficClients;
			if (self.zlivechart && self.trafficRange !== 'yesterday' && self.trafficRange !== 'custom') {
				self.zlivechart.ingestTraffic(self.trafficClients);
				if (self.isWidgetVisible('live_chart')) self.zlivechart.render(false);
			}
			self.updateClientsHeader(); self.updateClientsWidget();
			self.updateTrendHeader(); self.updateTrendCard(); self.updateOrbCard();
		});
	},

	updateClientsHeader: function() {
		var s = (this.trafficClients && this.trafficClients.summary) || {}, honkOn = this.isHonkRunning();
		if (!honkOn && this.clientsFilter === 'proxy') this.clientsFilter = 'all';
		setTextIf(this.byId('zora-wan-iface'), this.getWanDev());
		var dnEl = this.byId('zora-wan-dn'), upEl = this.byId('zora-wan-up');
		if (dnEl) tweenNum(this._tweens, 'wan-dn', dnEl, Number(s.dn_bps) || 0, fmtRate, 240);
		if (upEl) tweenNum(this._tweens, 'wan-up', upEl, Number(s.up_bps) || 0, fmtRate, 240);
		var wanModeEl = this.byId('zora-wan-mode');
		if (wanModeEl) {
			var wmTone = honkOn ? 'is-accent' : 'is-muted';
			var wmTxt = honkOn ? Ltxt('分流', 'Split') : Ltxt('纯直连', 'Direct Only');
			setClassIf(wanModeEl, 'z-status ' + wmTone);
			var wmLbl = wanModeEl.querySelector('.z-status-lbl');
			if (wmLbl) setTextIf(wmLbl, wmTxt);
			else wanModeEl.innerHTML = '<span class="z-status-dot" aria-hidden="true"></span><span class="z-status-lbl">' + esc(wmTxt) + '</span>';
		}
		var clRangeBtn = this.byId('zora-cl-range-btn'), clRangeLbl = clRangeBtn ? clRangeBtn.querySelector('.zora-range-trigger-lbl') : null;
		if (clRangeLbl) setTextIf(clRangeLbl, this.getRangePillText()); else setTextIf(clRangeBtn, this.getRangePillText());
		var sortEl = this.byId('zora-clients-sort');
		if (sortEl && sortEl.value !== this.clientsSort) sortEl.value = this.clientsSort;

		var liveBtn = this.byId('zora-live-toggle');
		if (liveBtn) {
			var liveTip = this.livePaused ? Ltxt('已暂停 · 点击恢复', 'Paused · Click to resume') : Ltxt(this.pollSec + 's 实时 · 点击暂停', this.pollSec + 's Live · Click to pause');
			liveBtn.classList.add('zora-icon-pill');
			liveBtn.classList.toggle('is-live', !this.livePaused);
			liveBtn.classList.toggle('is-paused', !!this.livePaused);
			liveBtn.classList.remove('is-active');
			setTitleIf(liveBtn, liveTip); setAttrIf(liveBtn, 'aria-label', liveTip); setAttrIf(liveBtn, 'aria-pressed', this.livePaused ? 'true' : 'false');
			var liveSig = (this.livePaused ? '1' : '0') + '|' + this.pollSec + '|' + zi18n.getLang();
			if (liveBtn._liveSig !== liveSig || !liveBtn.childNodes.length) { liveBtn.innerHTML = this.livePaused ? SVG_LIVE_PLAY : SVG_LIVE_PAUSE; liveBtn._liveSig = liveSig; }
		}
		var map = { all: T('common.all'), proxy: T('common.proxy'), direct: T('common.direct'), limits: T('common.limited') };
		setTextIf(this.byId('zora-cl-filter-lbl'), map[this.clientsFilter] || T('common.all'));
		var filterBtn = this.byId('zora-cl-filter-btn');
		if (filterBtn) {
			var fltA = this.clientsFilter !== 'all';
			filterBtn.classList.toggle('is-active', fltA);
			filterBtn.classList.toggle('is-proxy', this.clientsFilter === 'proxy');
			filterBtn.classList.toggle('is-direct', this.clientsFilter === 'direct');
			filterBtn.classList.toggle('is-limits', this.clientsFilter === 'limits');
			setAttrIf(filterBtn, 'aria-pressed', fltA ? 'true' : 'false');
		}
		var sBtn = this.byId('zora-cl-search-btn');
		if (sBtn) { var sA = !!(this.clientsSearchOpen || this.clientsQuery); sBtn.classList.toggle('is-live', sA); sBtn.classList.toggle('is-active', sA); }
	},

	updateClientsWidget: function(isFastTick) {
		var splitEl = this.byId('zora-traffic-split'), listEl = this.byId('zora-active-clients'), searchWrap = this.byId('zora-cl-search-wrap');
		if (!listEl) return;
		var self = this, cfg = this.getWidgetCfg('clients') || { w: 8, h: 2 };
		listEl.classList.toggle('is-compact-cards', window.innerWidth <= 760 || cfg.w <= 6);
		if (searchWrap) { var hideS = !(this.clientsSearchOpen || this.clientsQuery); if (searchWrap.hidden !== hideS) searchWrap.hidden = hideS; }

		var honkOn = this.isHonkRunning(), s = (this.trafficClients && this.trafficClients.summary) || {}, devs = asArr(this.trafficClients && this.trafficClients.devices);
		var mode = (this.clientsFilter === 'proxy' && honkOn) ? 'proxy' : (this.clientsFilter === 'direct' ? 'direct' : 'all');
		var invByIp = {}, invByMac = {};
		asArr(this.devInv).forEach(function(d) { if (d.ip) invByIp[d.ip] = d; if (d.mac) invByMac[String(d.mac).toLowerCase()] = d; });

		if (splitEl) {
			var dd = Number(s.direct_dn || 0), du = Number(s.direct_up || 0), pd = honkOn ? Number(s.proxy_dn || 0) : 0, pu = honkOn ? Number(s.proxy_up || 0) : 0;
			var sumDir = dd + du, sumPrx = pd + pu, sumAll = sumDir + sumPrx;
			var pDD = 0, pDU = 0, pPD = 0, pPU = 0;
			if (mode === 'proxy') {
				if (sumPrx > 0) { pPD = pd * 100 / sumPrx; pPU = pu * 100 / sumPrx; }
			} else if (mode === 'direct') {
				if (sumDir > 0) { pDD = dd * 100 / sumDir; pDU = du * 100 / sumDir; }
			} else if (sumAll > 0) {
				pDD = dd * 100 / sumAll; pDU = du * 100 / sumAll; pPD = pd * 100 / sumAll; pPU = pu * 100 / sumAll;
			}
			var showDir = mode !== 'proxy', showPrx = honkOn && mode !== 'direct';
			var splitSig = (honkOn ? '1' : '0') + ':' + mode + ':' + zi18n.getLang();
			if (splitEl.getAttribute('data-split-sig') !== splitSig) {
				cancelTweensWithPrefix(this._tweens, 'sp-'); cancelTween(this._tweens, 'wan-dn'); cancelTween(this._tweens, 'wan-up');
				splitEl.innerHTML =
					'<div class="split-metrics tabular"><span style="font-weight:600;color:var(--ink-primary);"><span data-sp="prefix"></span> <span class="tabular" data-sp="total"></span></span>' +
					'<span class="split-ct mono tabular">' +
					(showDir ? (esc(T('common.direct')) + ' ' + zicons.ARROW_DN + ' <span class="tabular" data-sp="dd-bps"></span> ' + zicons.ARROW_UP + ' <span class="tabular" data-sp="du-bps"></span>') : '') +
					(showDir && showPrx ? ' · ' : '') +
					(showPrx ? (esc(T('common.proxy')) + ' ' + zicons.ARROW_DN + ' <span class="tabular" data-sp="pd-bps"></span> ' + zicons.ARROW_UP + ' <span class="tabular" data-sp="pu-bps"></span>') : '') +
					' · CT <span class="tabular" data-sp="ct"></span>' + (mode === 'all' ? ' / <span data-sp="ct-max"></span>' : '') + '</span></div>' +
					'<div class="split-track"><div class="split-seg is-dd" data-sp="seg-dd" style="width:0%"></div><div class="split-seg is-du" data-sp="seg-du" style="width:0%"></div><div class="split-seg is-pd" data-sp="seg-pd" style="width:0%"></div><div class="split-seg is-pu" data-sp="seg-pu" style="width:0%"></div></div>' +
					'<div class="split-metrics split-metrics-bottom tabular"><div class="split-metric-group">' +
					(showDir ? '<span class="split-metric"><span class="split-legend-dot" style="background:var(--direct-down)"></span>' + esc(T('common.direct')) + ' ' + zicons.ARROW_DN + ' <span class="tabular" data-sp="dd-b"></span> <span class="split-legend-dot" style="background:var(--direct-up);margin-left:3px"></span>' + zicons.ARROW_UP + ' <span class="tabular" data-sp="du-b"></span></span>' : '') +
					(showPrx ? '<span class="split-metric"><span class="split-legend-dot" style="background:var(--proxy-down)"></span>' + esc(T('common.proxy')) + ' ' + zicons.ARROW_DN + ' <span class="tabular" data-sp="pd-b"></span> <span class="split-legend-dot" style="background:var(--proxy-up);margin-left:3px"></span>' + zicons.ARROW_UP + ' <span class="tabular" data-sp="pu-b"></span></span>' : '') + '</div>' +
					'<span class="split-live-speed mono tabular"><span class="split-live-item">' + zicons.ARROW_DN + '<strong id="zora-wan-dn" class="tabular">0 B/s</strong></span><span class="split-live-item">' + zicons.ARROW_UP + '<strong id="zora-wan-up" class="tabular">0 B/s</strong></span></span></div>';
				splitEl.setAttribute('data-split-sig', splitSig);
				var qSp = function(k) { return splitEl.querySelector('[data-sp="' + k + '"]'); };
				splitEl._refs = {
					prefix: qSp('prefix'), total: qSp('total'), ddBps: qSp('dd-bps'), duBps: qSp('du-bps'), pdBps: qSp('pd-bps'), puBps: qSp('pu-bps'),
					ct: qSp('ct'), ctMax: qSp('ct-max'), segDD: qSp('seg-dd'), segDU: qSp('seg-du'), segPD: qSp('seg-pd'), segPU: qSp('seg-pu'),
					ddB: qSp('dd-b'), duB: qSp('du-b'), pdB: qSp('pd-b'), puB: qSp('pu-b'),
					wanDn: splitEl.querySelector('#zora-wan-dn'), wanUp: splitEl.querySelector('#zora-wan-up')
				};
			}
			var sr = splitEl._refs;
			if (sr) {
				var spPrefix = this.getRangeTotalPrefix() + (mode === 'proxy' ? (' (' + T('common.proxy') + ')') : (mode === 'direct' ? (' (' + T('common.direct') + ')') : ''));
				var spTotal = mode === 'proxy' ? Number(s.proxy_bytes || sumPrx) : (mode === 'direct' ? Number(s.direct_bytes || sumDir) : Number(s.total_bytes || sumAll));
				var spCt = mode === 'proxy' ? Number(s.proxy_ct_count != null ? s.proxy_ct_count : (s.ct_count || 0)) : (mode === 'direct' ? Number(s.direct_ct_count != null ? s.direct_ct_count : (s.ct_count || 0)) : Number(s.ct_count || 0));
				var spWanDn = mode === 'proxy' ? Number(s.proxy_dn_bps || 0) : (mode === 'direct' ? Number(s.direct_dn_bps || 0) : (Number(s.dn_bps) || 0));
				var spWanUp = mode === 'proxy' ? Number(s.proxy_up_bps || 0) : (mode === 'direct' ? Number(s.direct_up_bps || 0) : (Number(s.up_bps) || 0));
				setTextIf(sr.prefix, spPrefix);
				tweenNum(this._tweens, 'sp-total', sr.total, spTotal, fmtBytes, 240);
				if (sr.ddBps) tweenNum(this._tweens, 'sp-dd-bps', sr.ddBps, Number(s.direct_dn_bps || 0), fmtRate, 240);
				if (sr.duBps) tweenNum(this._tweens, 'sp-du-bps', sr.duBps, Number(s.direct_up_bps || 0), fmtRate, 240);
				if (sr.pdBps) tweenNum(this._tweens, 'sp-pd-bps', sr.pdBps, Number(s.proxy_dn_bps || 0), fmtRate, 240);
				if (sr.puBps) tweenNum(this._tweens, 'sp-pu-bps', sr.puBps, Number(s.proxy_up_bps || 0), fmtRate, 240);
				tweenNum(this._tweens, 'sp-ct', sr.ct, spCt, Math.round, 240);
				if (sr.ctMax) setTextIf(sr.ctMax, String(Number(s.ct_max || 0) || '--'));
				[[sr.segDD, pDD], [sr.segDU, pDU], [sr.segPD, pPD], [sr.segPU, pPU]].forEach(function(p) { if (p[0]) { setStyleIf(p[0], 'width', p[1].toFixed(1) + '%'); setStyleIf(p[0], 'display', p[1] > 0 ? '' : 'none'); } });
				if (sr.ddB) setTextIf(sr.ddB, fmtBytes(dd));
				if (sr.duB) setTextIf(sr.duB, fmtBytes(du));
				if (sr.pdB) setTextIf(sr.pdB, fmtBytes(pd));
				if (sr.puB) setTextIf(sr.puB, fmtBytes(pu));
				if (sr.wanDn) tweenNum(this._tweens, 'wan-dn', sr.wanDn, spWanDn, fmtRate, 240);
				if (sr.wanUp) tweenNum(this._tweens, 'wan-up', sr.wanUp, spWanUp, fmtRate, 240);
			}
		}

		if (isFastTick && ((listEl.matches && listEl.matches(':active')) || (document.activeElement && listEl.contains(document.activeElement)))) return;

		var q = (this.clientsQuery || '').trim().toLowerCase(), seenIps = {}, seenMacs = {};
		var enriched = devs.map(function(d) {
			var inv = (d.ip && invByIp[d.ip]) || (d.mac ? invByMac[String(d.mac).toLowerCase()] : null);
			var mac = d.mac || (inv && inv.mac) || '', ip = d.ip || (inv && inv.ip) || '';
			if (ip) seenIps[ip] = true;
			if (mac) seenMacs[String(mac).toLowerCase()] = true;
			var rawHost = (inv && inv.host) || '', vendor = (inv && inv.vendor) || '';
			var d_dn = Number(d.direct_dn != null ? d.direct_dn : (d.direct || 0)), d_up = Number(d.direct_up || 0);
			var p_dn = honkOn ? Number(d.proxy_dn != null ? d.proxy_dn : (d.proxy || 0)) : 0, p_up = honkOn ? Number(d.proxy_up || 0) : 0;
			var directTot = Number(d.direct != null ? d.direct : (d_dn + d_up)), proxyTot = honkOn ? Number(d.proxy != null ? d.proxy : (p_dn + p_up)) : 0;
			var ddBps = Number(d.direct_dn_bps || 0), duBps = Number(d.direct_up_bps || 0), pdBps = honkOn ? Number(d.proxy_dn_bps || 0) : 0, puBps = honkOn ? Number(d.proxy_up_bps || 0) : 0;
			return {
				raw: d, ip: ip, mac: mac, rawHost: rawHost, host: rawHost, vendor: vendor,
				device_type: (inv && inv.device_type) || d.device_type || '', icon: (inv && inv.icon != null) ? inv.icon : (d.icon || ''),
				ingress: d.ingress || (inv && inv.ingress) || '', ingress_tag: d.ingress_tag || (inv && inv.ingress_tag) || '',
				name: rawHost || vendor || d.name || '', online: typeof d.online === 'boolean' ? d.online : (inv && typeof inv.online === 'boolean' ? inv.online : true),
				blocked: !!(d.blocked || (inv && inv.blocked)), is_new: !!(inv && inv.is_new),
				total: honkOn ? Number(d.total != null ? d.total : (directTot + proxyTot)) : directTot, direct: directTot, proxy: proxyTot,
				direct_dn: d_dn, direct_up: d_up, proxy_dn: p_dn, proxy_up: p_up,
				dn_bps: Number(d.dn_bps || (ddBps + pdBps)), up_bps: Number(d.up_bps || (duBps + puBps)),
				direct_dn_bps: ddBps, direct_up_bps: duBps, proxy_dn_bps: pdBps, proxy_up_bps: puBps,
				conns: Number(d.conns || 0),
				direct_conns: d.direct_conns != null ? Number(d.direct_conns) : Number(d.conns || 0),
				proxy_conns: d.proxy_conns != null ? Number(d.proxy_conns) : 0,
				rule: d.rule || null
			};
		});
		asArr(this.devInv).forEach(function(d) {
			if (!d || (!d.blocked && !d.is_new)) return;
			var mac = d.mac || '', macKey = mac.toLowerCase(), ip = d.ip || '';
			if ((macKey && seenMacs[macKey]) || (ip && seenIps[ip])) return;
			if (macKey) seenMacs[macKey] = true; if (ip) seenIps[ip] = true;
			var rawHost = d.host || '', vendor = d.vendor || '';
			enriched.push({
				raw: d, ip: ip, mac: mac, rawHost: rawHost, host: rawHost, vendor: vendor, device_type: d.device_type || '', icon: d.icon || '',
				ingress: d.ingress || '', ingress_tag: d.ingress_tag || '',
				name: rawHost || vendor || ip || mac, online: d.online !== false, blocked: !!d.blocked, is_new: !!d.is_new,
				total: 0, direct: 0, proxy: 0, direct_dn: 0, direct_up: 0, proxy_dn: 0, proxy_up: 0,
				dn_bps: 0, up_bps: 0, direct_dn_bps: 0, direct_up_bps: 0, proxy_dn_bps: 0, proxy_up_bps: 0,
				conns: 0, direct_conns: 0, proxy_conns: 0, rule: null
			});
		});

		var filtered = enriched.filter(function(d) {
			if (self.clientsFilter === 'proxy' && !(honkOn && (d.proxy > 0 || (d.proxy_dn_bps + d.proxy_up_bps) > 0 || d.proxy_conns > 0))) return false;
			if (self.clientsFilter === 'direct' && !(d.direct > 0 || (d.direct_dn_bps + d.direct_up_bps) > 0 || d.direct_conns > 0)) return false;
			if (self.clientsFilter === 'limits') {
				var r = d.rule, hasRule = !!(r && r.enabled !== false && ((r.down_mbps || 0) > 0 || (r.up_mbps || 0) > 0 || (r.ct_limit || 0) > 0));
				if (!d.blocked && !hasRule) return false;
			}
			return !q || (((d.name || '') + ' ' + (d.ip || '') + ' ' + (d.mac || '') + ' ' + (d.ingress_tag || '')).toLowerCase().indexOf(q) !== -1);
		});
		var sortMode = this.clientsSort || 'total_desc';
		var sortKey = mode === 'proxy' ? 'proxy' : (mode === 'direct' ? 'direct' : 'total');
		filtered.sort(function(a, b) {
			var ra = mode === 'proxy' ? (a.proxy_dn_bps + a.proxy_up_bps) : (mode === 'direct' ? (a.direct_dn_bps + a.direct_up_bps) : (a.dn_bps + a.up_bps));
			var rb = mode === 'proxy' ? (b.proxy_dn_bps + b.proxy_up_bps) : (mode === 'direct' ? (b.direct_dn_bps + b.direct_up_bps) : (b.dn_bps + b.up_bps));
			if (sortMode === 'total_asc') return (a[sortKey] - b[sortKey]) || (rb - ra);
			if (sortMode === 'proxy_desc') return (b.proxy - a.proxy) || (b.total - a.total);
			if (sortMode === 'proxy_asc') return (a.proxy - b.proxy) || (a.total - b.total);
			if (sortMode === 'direct_desc') return (b.direct - a.direct) || (b.total - a.total);
			if (sortMode === 'direct_asc') return (a.direct - b.direct) || (a.total - b.total);
			if (sortMode === 'live_desc') return (rb - ra) || (b[sortKey] - a[sortKey]);
			return (b[sortKey] - a[sortKey]) || (rb - ra);
		});

		var shown = filtered.slice(0, cfg.h >= 3 ? 60 : 18);
		if (!shown.length) {
			cancelTweensWithPrefix(this._tweens, 'cl-');
			var emptyMsg = (q || self.clientsFilter !== 'all') ? Ltxt('当前筛选条件下暂无匹配终端', 'No matching clients for current filter') : Ltxt('暂无活跃终端数据（等待采样或设备上线）', 'No active client telemetry yet');
			if (listEl._emptySig !== emptyMsg || !listEl.firstElementChild) { listEl._emptySig = emptyMsg; listEl.innerHTML = '<div class="clients-empty">' + emptyMsg + '</div>'; }
			return;
		}
		listEl._emptySig = '';

		var scaleDim = mode === 'proxy' ? 'proxy' : (mode === 'direct' ? 'direct' : (sortMode.indexOf('proxy_') === 0 ? 'proxy' : (sortMode.indexOf('direct_') === 0 ? 'direct' : 'total'))), maxDim = 1;
		for (var i = 0; i < shown.length; i++) if (shown[i][scaleDim] > maxDim) maxDim = shown[i][scaleDim];
		var rangeTag = this.getRangeLabel(), directLbl = T('common.direct'), proxyLbl = T('common.proxy'), offlineLbl = T('common.offline'), idleLbl = Ltxt('空闲 · 0 B/s', 'Idle · 0 B/s');
		var usedKeys = {}, shownKeys = new Array(shown.length), keepMap = {};
		for (var ki = 0; ki < shown.length; ki++) {
			var kd = shown[ki], baseKey = (kd.mac ? String(kd.mac).toLowerCase() : '') || String(kd.ip || '') || ('dev-' + ki);
			var cKey = usedKeys[baseKey] ? (baseKey + '#' + ki) : baseKey;
			usedKeys[baseKey] = true; shownKeys[ki] = cKey; keepMap[cKey] = true;
		}
		var nodeByKey = {}, staleNodes = [], children = listEl.children;
		for (var ci = 0; ci < children.length; ci++) {
			var ch = children[ci], ek = ch.getAttribute ? ch.getAttribute('data-client-key') : '';
			if (ek && keepMap[ek] && !nodeByKey[ek] && ch._refs) nodeByKey[ek] = ch; else staleNodes.push(ch);
		}
		for (var si = 0; si < staleNodes.length; si++) {
			var stale = staleNodes[si], sk = stale.getAttribute ? stale.getAttribute('data-client-key') : '';
			if (sk && !keepMap[sk]) { cancelTween(this._tweens, 'cl-dn:' + sk); cancelTween(this._tweens, 'cl-up:' + sk); }
			if (stale.parentNode === listEl) listEl.removeChild(stale);
		}
		var isHoveringList = !!(listEl.matches && listEl.matches(':hover'));
		for (var idx = 0; idx < shown.length; idx++) {
			var key = shownKeys[idx], el = nodeByKey[key] || this._createClientCardEl(key);
			this._patchClientCardEl(el, key, shown[idx], maxDim, scaleDim, honkOn, rangeTag, directLbl, proxyLbl, offlineLbl, idleLbl, mode);
			if (el.parentNode !== listEl) {
				if (isHoveringList) listEl.appendChild(el); else listEl.insertBefore(el, listEl.children[idx] || null);
			} else if (!isHoveringList && listEl.children[idx] !== el) {
				listEl.insertBefore(el, listEl.children[idx] || null);
			}
		}
	},

	_createClientCardEl: function(key) {
		var el = document.createElement('div');
		el.className = 'client-card'; el.setAttribute('role', 'button'); el.setAttribute('tabindex', '0'); el.setAttribute('data-client-key', key);
		el.innerHTML =
			'<div class="client-id"><span class="zora-ico-badge is-hero" aria-hidden="true"></span><div class="client-id-text"><span class="client-name-row"><span class="client-name"></span></span><span class="client-sub mono tabular"></span></div></div>' +
			'<div class="client-bar-zone client-mid"><div class="client-bar-top"><div class="luminous-track" aria-hidden="true"><div class="luminous-fill" style="width:0%"><span class="seg-dd" style="width:0%;display:none"></span><span class="seg-du" style="width:0%;display:none"></span><span class="seg-pd" style="width:0%;display:none"></span><span class="seg-pu" style="width:0%;display:none"></span></div></div>' +
			'<div class="client-total tabular"><span data-cl="tot-txt"></span><span class="client-chevron" aria-hidden="true">' + SVG_CHEVRON_RIGHT + '</span></div></div>' +
			'<div class="client-split-meta tabular"><span class="client-split-item" data-cl="dir-item"><span class="split-dot is-dir"></span><span class="client-split-k" data-cl="dir-k"></span> <strong class="tabular" data-cl="dir-v"></strong><span class="client-split-sub tabular" data-cl="dir-sub">' + zicons.ARROW_DN + '<span data-cl="dir-dn"></span> ' + zicons.ARROW_UP + '<span data-cl="dir-up"></span></span></span>' +
			'<span class="client-split-item" data-cl="prx-item"><span class="split-dot is-prx"></span><span class="client-split-k" data-cl="prx-k"></span> <strong class="tabular" data-cl="prx-v"></strong><span class="client-split-sub tabular" data-cl="prx-sub">' + zicons.ARROW_DN + '<span data-cl="prx-dn"></span> ' + zicons.ARROW_UP + '<span data-cl="prx-up"></span></span></span>' +
			'<div class="client-rate tabular"><span class="client-state-dot is-idle" aria-hidden="true"></span><span class="client-rate-live" style="display:none"><span class="zora-dir-dn">' + zicons.ARROW_DN + ' <span class="tabular" data-cl="r-dn"></span></span> <span class="zora-dir-sep" aria-hidden="true">·</span> <span class="zora-dir-up">' + zicons.ARROW_UP + ' <span class="tabular" data-cl="r-up"></span></span></span><span class="is-idle" data-cl="r-state"></span></div></div></div>';
		var qC = function(k) { return el.querySelector('[data-cl="' + k + '"]'); }, idWrap = el.querySelector('.client-id');
		el._refs = {
			idWrap: idWrap, badgeEl: idWrap.firstElementChild, badgeSig: '', nameRow: el.querySelector('.client-name-row'), nameEl: el.querySelector('.client-name'), linkEl: null, linkSig: '', ingressEl: null, ingressSig: '', subEl: el.querySelector('.client-sub'),
			barTop: el.querySelector('.client-bar-top'), fillEl: el.querySelector('.luminous-fill'),
			segDD: el.querySelector('.seg-dd'), segDU: el.querySelector('.seg-du'), segPD: el.querySelector('.seg-pd'), segPU: el.querySelector('.seg-pu'),
			pillEl: null, pillSig: '', splitMeta: el.querySelector('.client-split-meta'),
			dirItem: qC('dir-item'), dirK: qC('dir-k'), dirV: qC('dir-v'), dirSub: qC('dir-sub'), dirDn: qC('dir-dn'), dirUp: qC('dir-up'),
			prxItem: qC('prx-item'), prxK: qC('prx-k'), prxV: qC('prx-v'), prxSub: qC('prx-sub'), prxDn: qC('prx-dn'), prxUp: qC('prx-up'),
			rateWrap: el.querySelector('.client-rate'), rateDot: el.querySelector('.client-state-dot'), rateLive: el.querySelector('.client-rate-live'),
			rateDn: qC('r-dn'), rateUp: qC('r-up'), rateState: qC('r-state'), totTxt: qC('tot-txt')
		};
		return el;
	},

	_patchClientCardEl: function(el, key, d, maxDim, scaleDim, honkOn, rangeTag, directLbl, proxyLbl, offlineLbl, idleLbl, mode) {
		var refs = el._refs;
		el._dev = d;
		mode = mode || 'all';
		var tot = d.total, proxy = honkOn ? d.proxy : 0;
		var viewTot = (mode === 'proxy') ? proxy : (mode === 'direct' ? d.direct : tot);
		var viewConns = (mode === 'proxy') ? d.proxy_conns : (mode === 'direct' ? d.direct_conns : d.conns);
		var viewDnBps = (mode === 'proxy') ? d.proxy_dn_bps : (mode === 'direct' ? d.direct_dn_bps : d.dn_bps);
		var viewUpBps = (mode === 'proxy') ? d.proxy_up_bps : (mode === 'direct' ? d.direct_up_bps : d.up_bps);
		var viewLiveBps = viewDnBps + viewUpBps;
		var directLive = d.direct_dn_bps + d.direct_up_bps, proxyLive = honkOn ? (d.proxy_dn_bps + d.proxy_up_bps) : 0;
		var dimVal = d[scaleDim], fillPct = dimVal > 0 ? Math.max(8, Math.min(100, Math.round(dimVal * 100 / maxDim))) : 0;
		var pDD = 0, pDU = 0, pPD = 0, pPU = 0, segSum = 0;
		if (mode === 'proxy') {
			segSum = d.proxy_dn + d.proxy_up;
			if (segSum > 0) { pPD = d.proxy_dn * 100 / segSum; pPU = d.proxy_up * 100 / segSum; }
		} else if (mode === 'direct') {
			segSum = d.direct_dn + d.direct_up;
			if (segSum > 0) { pDD = d.direct_dn * 100 / segSum; pDU = d.direct_up * 100 / segSum; }
		} else {
			segSum = d.direct_dn + d.direct_up + (honkOn ? (d.proxy_dn + d.proxy_up) : 0);
			if (segSum > 0) {
				pDD = d.direct_dn * 100 / segSum; pDU = d.direct_up * 100 / segSum;
				if (honkOn) { pPD = d.proxy_dn * 100 / segSum; pPU = d.proxy_up * 100 / segSum; }
			}
		}
		var isOffline = (d.online === false && viewLiveBps === 0);
		el.classList.toggle('is-offline', isOffline); el.classList.toggle('is-active', viewLiveBps > 0);
		var dispName = zrpc.stripEmoji(d.name) || d.ip || d.mac;
		setAttrIf(el, 'title', [dispName, d.ingress_tag, d.ip, d.mac, viewConns + ' CT'].filter(Boolean).join(' · '));
		setAttrIf(el, 'data-open-ip', d.ip || ''); setAttrIf(el, 'data-open-mac', d.mac || '');
		setAttrIf(el, 'data-total', String(d.total)); setAttrIf(el, 'data-direct', String(d.direct));
		setAttrIf(el, 'data-proxy', String(proxy)); setAttrIf(el, 'data-live', String(viewLiveBps));

		var devInfo = this.devInfoFor(d), badgeSig = zicons.resolveDeviceKey(devInfo);
		if (refs.badgeSig !== badgeSig) {
			refs.badgeSig = badgeSig;
			var tmp = document.createElement('div');
			tmp.innerHTML = zicons.deviceBadgeHTML(devInfo, 32, 'is-hero');
			if (tmp.firstElementChild && refs.badgeEl && refs.badgeEl.parentNode === refs.idWrap) { refs.idWrap.replaceChild(tmp.firstElementChild, refs.badgeEl); refs.badgeEl = refs.idWrap.firstElementChild; }
		}
		setTextIf(refs.nameEl, dispName);
		var cMeta = this.getClientMeta(d.mac);
		var linkSig = cMeta ? [cMeta.link, cMeta.band, cMeta.bandShort, cMeta.signalLevel, cMeta.apName, cMeta.rssi, cMeta.snr, cMeta.txrate, cMeta.mlo ? '1' : '0', cMeta.note, zi18n.getLang()].join('|') : '';
		if (refs.linkSig !== linkSig) {
			refs.linkSig = linkSig;
			if (refs.linkEl && refs.linkEl.parentNode === refs.nameRow) { refs.nameRow.removeChild(refs.linkEl); refs.linkEl = null; }
			if (cMeta && refs.nameRow) {
				var lSpan = document.createElement('span');
				var isWifi = cMeta.link === 'wifi';
				var bLow = String(cMeta.band || cMeta.bandShort || '').toLowerCase();
				var bandCls = isWifi ? (bLow.indexOf('6') >= 0 ? ' is-6g' : (bLow.indexOf('5') >= 0 ? ' is-5g' : ((bLow.indexOf('2.4') >= 0 || bLow.indexOf('2g') >= 0) ? ' is-2g' : ''))) : ' is-wired';
				var weakCls = (isWifi && cMeta.signalLevel === 1) ? ' is-weak' : '';
				lSpan.className = 'client-link-badge mono' + bandCls + weakCls;
				var tipParts = [];
				if (cMeta.apName) tipParts.push(cMeta.apName);
				tipParts.push(isWifi ? (cMeta.band || 'Wi-Fi') : Ltxt('有线连接', 'Wired LAN'));
				if (isWifi && cMeta.rssi != null) tipParts.push(Math.round(cMeta.rssi) + ' dBm');
				else if (isWifi && cMeta.snr != null) tipParts.push('SNR ' + Math.round(cMeta.snr) + ' dB');
				if (isWifi && cMeta.txrate) tipParts.push(cMeta.txrate);
				if (isWifi && cMeta.mlo) tipParts.push('MLO');
				if (cMeta.note) tipParts.push(cMeta.note);
				lSpan.title = tipParts.join(' · ');
				var lblTxt = isWifi ? (cMeta.bandShort || (bLow.indexOf('6') >= 0 ? '6G' : (bLow.indexOf('5') >= 0 ? '5G' : ((bLow.indexOf('2.4') >= 0 || bLow.indexOf('2g') >= 0) ? '2.4G' : 'Wi-Fi')))) : Ltxt('有线', 'LAN');
				var linkSvg = isWifi
					? '<svg width="11" height="9" viewBox="3 9.5 18 12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.55a11 11 0 0 1 14.08 0"/><path d="M8.53 16.11a6 6 0 0 1 6.95 0"/><circle cx="12" cy="20" r="1" fill="currentColor"/></svg>'
					: '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8M12 17v4"/></svg>';
				lSpan.innerHTML = linkSvg + '<span>' + esc(lblTxt) + '</span>';
				if (refs.ingressEl && refs.ingressEl.parentNode === refs.nameRow) refs.nameRow.insertBefore(lSpan, refs.ingressEl);
				else refs.nameRow.appendChild(lSpan);
				refs.linkEl = lSpan;
			}
		}
		var ingSig = (d.ingress || '') + '|' + (d.ingress_tag || '') + '|' + zi18n.getLang();
		if (refs.ingressSig !== ingSig) {
			refs.ingressSig = ingSig;
			if (refs.ingressEl && refs.ingressEl.parentNode === refs.nameRow) { refs.nameRow.removeChild(refs.ingressEl); refs.ingressEl = null; }
			if (d.ingress_tag && refs.nameRow) {
				var ingSpan = document.createElement('span');
				ingSpan.className = 'zora-ingress-tag' + (d.ingress ? (' is-' + d.ingress) : '');
				ingSpan.title = ingressTagTitle(String(d.ingress_tag));
				ingSpan.textContent = d.ingress_tag;
				refs.nameRow.appendChild(ingSpan);
				refs.ingressEl = ingSpan;
			}
		}
		setTextIf(refs.subEl, (d.ip || d.mac || '-') + ' · ' + viewConns + ' CT');
		setStyleIf(refs.fillEl, 'width', fillPct + '%'); setStyleIf(refs.fillEl, 'opacity', fillPct > 0 ? '' : '0');
		refs.fillEl.classList.toggle('is-blocked', !!d.blocked);
		[[refs.segDD, pDD], [refs.segDU, pDU], [refs.segPD, pPD], [refs.segPU, pPU]].forEach(function(p) { setStyleIf(p[0], 'width', p[1].toFixed(1) + '%'); setStyleIf(p[0], 'display', p[1] > 0 ? '' : 'none'); });

		var r = d.rule, hasRule = !!(r && r.enabled !== false && ((r.down_mbps || 0) > 0 || (r.up_mbps || 0) > 0 || (r.ct_limit || 0) > 0));
		var pillKind = d.blocked ? '' : (hasRule ? 'limit' : (d.is_new ? 'new' : ''));
		var limTxt = hasRule ? ((r.down_mbps || 0) > 0 ? ('↓' + r.down_mbps + 'M') : ((r.up_mbps || 0) > 0 ? ('↑' + r.up_mbps + 'M') : ('CT ' + r.ct_limit))) : '';
		var pillSig = pillKind ? (pillKind + '|' + limTxt + '|' + (d.ip || '') + '|' + (d.mac || '') + '|' + zi18n.getLang()) : '';
		if (refs.pillSig !== pillSig) {
			refs.pillSig = pillSig;
			if (refs.pillEl && refs.pillEl.parentNode) { refs.pillEl.parentNode.removeChild(refs.pillEl); refs.pillEl = null; }
			if (pillKind) {
				var pBtn = document.createElement('button');
				pBtn.type = 'button'; pBtn.style.cursor = 'pointer';
				if (pillKind === 'limit') {
					var limHtml = (r.down_mbps || 0) > 0 ? (zicons.ARROW_DN + esc(r.down_mbps + 'M')) : ((r.up_mbps || 0) > 0 ? (zicons.ARROW_UP + esc(r.up_mbps + 'M')) : esc('CT ' + r.ct_limit));
					pBtn.className = 'flow-status-pill is-limit-glass'; pBtn.setAttribute('data-limit-ip', d.ip || ''); pBtn.setAttribute('data-limit-mac', d.mac || '');
					pBtn.innerHTML = '<span class="pill-mini-dot"></span>' + Ltxt('限速 ', 'Limit ') + limHtml;
				} else {
					pBtn.className = 'flow-status-pill is-new'; pBtn.setAttribute('data-open-ip', d.ip || ''); pBtn.setAttribute('data-open-mac', d.mac || '');
					pBtn.title = Ltxt('点击打开设备详情审核准入', 'Click to inspect & review device'); pBtn.innerHTML = '<span class="pill-mini-dot"></span>' + Ltxt('待准入', 'Pending');
				}
				refs.splitMeta.insertBefore(pBtn, refs.rateWrap); refs.pillEl = pBtn;
			}
		}

		var showDirItem = mode !== 'proxy', showPrxItem = honkOn && mode !== 'direct';
		var metaTitleParts = [];
		if (showDirItem) metaTitleParts.push(directLbl + ' ' + fmtBytes(d.direct) + ' (↓ ' + fmtBytes(d.direct_dn) + ' · ↑ ' + fmtBytes(d.direct_up) + ')');
		if (showPrxItem) metaTitleParts.push(proxyLbl + ' ' + fmtBytes(proxy) + ' (↓ ' + fmtBytes(d.proxy_dn) + ' · ↑ ' + fmtBytes(d.proxy_up) + ')');
		setTitleIf(refs.splitMeta, metaTitleParts.join(' · '));
		setStyleIf(refs.dirItem, 'display', showDirItem ? '' : 'none');
		if (showDirItem) { setTextIf(refs.dirK, directLbl); setTextIf(refs.dirV, fmtBytes(d.direct)); setTextIf(refs.dirDn, fmtBytesCompact(d.direct_dn)); setTextIf(refs.dirUp, fmtBytesCompact(d.direct_up)); }
		setStyleIf(refs.prxItem, 'display', showPrxItem ? '' : 'none');
		if (showPrxItem) { setTextIf(refs.prxK, proxyLbl); setTextIf(refs.prxV, fmtBytes(proxy)); setTextIf(refs.prxDn, fmtBytesCompact(d.proxy_dn)); setTextIf(refs.prxUp, fmtBytesCompact(d.proxy_up)); }
		if (d.blocked) {
			cancelTween(this._tweens, 'cl-dn:' + key); cancelTween(this._tweens, 'cl-up:' + key);
			setTitleIf(refs.rateWrap, Ltxt('点击打开设备详情解除断网', 'Click to inspect & unblock'));
			setClassIf(refs.rateDot, 'client-state-dot is-blocked');
			setStyleIf(refs.rateLive, 'display', 'none'); setStyleIf(refs.rateState, 'display', '');
			setClassIf(refs.rateState, 'is-blocked'); setTextIf(refs.rateState, Ltxt('已断网', 'Blocked'));
		} else if (viewLiveBps > 0) {
			setTitleIf(refs.rateWrap, (mode === 'all' && honkOn && (directLive > 0 || proxyLive > 0)) ? (directLbl + ' ' + fmtRate(directLive) + ' · ' + proxyLbl + ' ' + fmtRate(proxyLive)) : '');
			setClassIf(refs.rateDot, 'client-state-dot is-active'); setStyleIf(refs.rateLive, 'display', ''); setStyleIf(refs.rateState, 'display', 'none');
			tweenNum(this._tweens, 'cl-dn:' + key, refs.rateDn, viewDnBps, fmtRate, 240);
			tweenNum(this._tweens, 'cl-up:' + key, refs.rateUp, viewUpBps, fmtRate, 240);
		} else {
			cancelTween(this._tweens, 'cl-dn:' + key); cancelTween(this._tweens, 'cl-up:' + key);
			setTitleIf(refs.rateWrap, '');
			setClassIf(refs.rateDot, 'client-state-dot ' + (isOffline ? 'is-offline' : 'is-idle'));
			setStyleIf(refs.rateLive, 'display', 'none'); setStyleIf(refs.rateState, 'display', '');
			setClassIf(refs.rateState, isOffline ? 'is-offline' : 'is-idle'); setTextIf(refs.rateState, isOffline ? offlineLbl : idleLbl);
		}
		setTextIf(refs.totTxt, rangeTag + ' ' + fmtBytes(viewTot));
	},

	syncUptimeClock: function(sec) {
		var n = Number(sec);
		if (sec == null || !isFinite(n) || n < 0) return;
		this._uptimeBaseSec = Math.floor(n); this._uptimeSyncedAt = Date.now();
		if (!this._uptimeTimer) this.startUptimeTicker();
	},
	getCurrentUptimeSec: function(fallbackSec) {
		if (this._uptimeBaseSec != null && this._uptimeSyncedAt) return this._uptimeBaseSec + Math.max(0, Math.floor((Date.now() - this._uptimeSyncedAt) / 1000));
		var fb = Number(fallbackSec);
		return (fallbackSec != null && isFinite(fb) && fb >= 0) ? Math.floor(fb) : null;
	},
	tickUptimeDisplay: function() {
		if (this.rootEl && !document.body.contains(this.rootEl)) { this.stopUptimeTicker(); this.disconnectCardObserver(); cancelAllTweens(this._tweens); return; }
		if (document.hidden || this.surface !== 'dashboard' || this._uptimeBaseSec == null || !this._uptimeSyncedAt) return;
		var upEl = this.byId('zora-gw-uptime');
		if (upEl) setTextIf(upEl, fmtUptime(this._uptimeBaseSec + Math.max(0, Math.floor((Date.now() - this._uptimeSyncedAt) / 1000))));
	},
	startUptimeTicker: function() { this.stopUptimeTicker(); var self = this; this._uptimeTimer = setInterval(function() { self.tickUptimeDisplay(); }, 1000); },
	stopUptimeTicker: function() { if (this._uptimeTimer) { clearInterval(this._uptimeTimer); this._uptimeTimer = null; } },

	updateOrbCard: function() {
		var d = this.dash || {}, h = this.health || {}, gw = h.gateway || {}, mem = h.memory || {}, sysm = h.system || {}, ct = h.conntrack || {}, sto = gw.storage || {}, svcs = asArr(h.services);
		var orbHero = this.byId('zora-orb-hero'), statusPill = this.byId('zora-orb-status-pill'), hwLine = this.byId('zora-orb-hw-line'), specsEl = this.byId('zora-orb-specs');
		var mismatch = d.health_ok === false, panicOn = !!d.panic_on, gwState = (mismatch || panicOn) ? 'mismatch' : 'healthy';
		if (orbHero) { setAttrIf(orbHero, 'data-gw-state', gwState); setAttrIf(orbHero, 'data-orb-state', gwState); }
		var orbMeta = zrpc.getWidgetMeta('orb');
		setTextIf(this.byId('zora-orb-title'), (orbMeta && orbMeta.title) || Ltxt('网关', 'Gateway'));
		setTextIf(this.byId('zora-orb-ver'), 'v' + ((this.updateInfo && this.updateInfo.current) || d.version || h.version || '4.6.2'));
		if (statusPill) {
			var stTone = panicOn ? 'is-danger' : (mismatch ? 'is-warn' : 'is-ok');
			var stLabel = panicOn ? T('common.lockdown') : (mismatch ? T('common.drift') : T('common.healthy'));
			var stSig = stTone + '|' + stLabel;
			if (statusPill.getAttribute('data-st-sig') !== stSig) {
				statusPill.setAttribute('data-st-sig', stSig); setClassIf(statusPill, 'z-status ' + stTone); setStyleIf(statusPill, 'color', '');
				statusPill.innerHTML = '<span class="z-status-dot" aria-hidden="true"></span><span>' + esc(stLabel) + '</span>';
			}
		}
		var rawUpS = (gw.uptime_s != null) ? gw.uptime_s : ((sysm.uptime_s != null) ? sysm.uptime_s : d.uptime_s);
		if (rawUpS != null && this._uptimeBaseSec == null) this.syncUptimeClock(rawUpS);
		var curUpSec = this.getCurrentUptimeSec(rawUpS);
		if (hwLine) {
			var hw = fmtOrbHwInfo(gw);
			setTextIf(hwLine, hw.line || ('Load ' + (sysm.load1 || '--') + ' · Up ' + fmtUptime(curUpSec != null ? curUpSec : 0)));
			if (hw.title) setTitleIf(hwLine, hw.title);
		}

		if (specsEl) {
			var cpuRaw = gw.cpu_pct != null ? gw.cpu_pct : sysm.cpu_pct, cpuPct = Math.max(0, Math.min(100, Number(cpuRaw) || 0));
			var tempVal = gw.temp_c != null ? gw.temp_c : sysm.temp_c, cpuSub = (tempVal != null) ? (tempVal + '°C') : ('Load ' + (sysm.load1 || '--'));
			var cpuTone = cpuPct >= 85 ? 'is-danger' : (cpuPct >= 65 ? 'is-warn' : 'is-accent');
			var usedKb = Number(mem.used_kb) || 0, totKb = Number(mem.total_kb) || 0, rssKb = Number(mem.rss_kb) || 0;
			var ramPct = mem.pct != null ? Math.max(0, Math.min(100, Number(mem.pct) || 0)) : (totKb > 0 ? Math.round((usedKb / totKb) * 1000) / 10 : 0);
			var ramSub = totKb >= 1048576 ? ((usedKb / 1048576).toFixed(1) + '/' + (totKb / 1048576).toFixed(1) + ' GB') : (Math.round(usedKb / 1024) + '/' + (totKb > 0 ? Math.round(totKb / 1024) : '--') + 'M');
			var ramTone = ramPct >= 85 ? 'is-danger' : (ramPct >= 70 ? 'is-warn' : 'is-ok');
			var ramUsedDisp = totKb >= 1048576 ? ((usedKb / 1048576).toFixed(1) + ' GB') : (Math.round(usedKb / 1024) + ' MB');
			var ramTotDisp = totKb >= 1048576 ? ((totKb / 1048576).toFixed(1) + ' GB') : (Math.round(totKb / 1024) + ' MB');
			var ramTip = totKb > 0
				? Ltxt('实际占用 ' + ramUsedDisp + ' / 总计 ' + ramTotDisp + '（不含可回收缓存）', 'Used ' + ramUsedDisp + ' / Total ' + ramTotDisp + ' (excluding reclaimable cache)')
				: '';
			var rssMb = rssKb >= 10240 ? Math.round(rssKb / 1024) : (Math.round((rssKb / 1024) * 10) / 10);
			var ramTipSub = rssKb > 0 ? Ltxt('zorad 进程占用 ' + rssMb + ' MB', 'zorad process RSS ' + rssMb + ' MB') : '';
			var ctCount = ct.count != null ? Number(ct.count) : null, ctPct = ct.pct != null ? Math.max(0, Math.min(100, Number(ct.pct) || 0)) : 0;
			var romPct = (sto && sto.pct != null) ? Math.round(Number(sto.pct)) : null;
			var ctSub = (ct.pct != null ? (ctPct + '%') : '--') + (romPct != null ? (' · ROM ' + romPct + '%') : ''), ctTone = ctPct >= 80 ? 'is-danger' : (ctPct >= 60 ? 'is-warn' : 'is-accent');
			var upVal = fmtUptime(curUpSec != null ? curUpSec : 0), onlineDev = d.devices_online != null ? Math.max(0, Number(d.devices_online) || 0) : null, totalDev = d.devices_total != null ? Math.max(0, Number(d.devices_total) || 0) : null, oomCnt = Number(sysm.oom_count) || 0;
			var blockedDev = Math.max(0, Number(d.devices_blocked || 0));
			var offlineDev = (onlineDev != null && totalDev != null) ? Math.max(0, totalDev - onlineDev) : 0;
			var devTxt = (onlineDev != null && totalDev != null) ? (Ltxt('终端 ', 'Clients ') + onlineDev + '/' + totalDev) : Ltxt('终端 --', 'Clients --');
			var upSub = oomCnt > 0 ? ('OOM ' + oomCnt + ' · ' + devTxt) : devTxt;
			var devOkCnt = 0, devBlkCnt = 0, devOffCnt = 0, devPct = 0, devBlkPct = 0, devOffPct = 0;
			if (onlineDev != null && totalDev > 0) {
				devBlkCnt = Math.min(totalDev, blockedDev);
				devOkCnt = Math.max(0, Math.min(totalDev, onlineDev) - Math.min(onlineDev, devBlkCnt));
				devOffCnt = Math.max(0, totalDev - devOkCnt - devBlkCnt);
				devPct = Math.round((devOkCnt / totalDev) * 1000) / 10;
				devBlkPct = Math.round((devBlkCnt / totalDev) * 1000) / 10;
				devOffPct = Math.round((devOffCnt / totalDev) * 1000) / 10;
			}
			var upTip = (onlineDev != null && totalDev != null)
				? Ltxt(
					'在线 ' + onlineDev + ' · 离线 ' + offlineDev + (blockedDev > 0 ? (' · 已断网 ' + blockedDev) : ''),
					'Online ' + onlineDev + ' · Offline ' + offlineDev + (blockedDev > 0 ? (' · Blocked ' + blockedDev) : '')
				)
				: '';
			var upTipSub = upTip
				? Ltxt('已连续运行 ' + upVal + (oomCnt > 0 ? (' · OOM ' + oomCnt) : ''), 'Uptime ' + upVal + (oomCnt > 0 ? (' · OOM ' + oomCnt) : ''))
				: '';

			var wanDev = this.getWanDev(), wanPhys = String(gw.wan_phys || wanDev || 'wan').trim(), lanDev = String(gw.lan_dev || 'br-lan').trim(), lanPhys = String(gw.lan_phys || lanDev || 'lan').trim();
			var wanIp = gw.wan_ip || '', wanIp6 = String(gw.wan_ip6 || d.ipv6_addr || '').trim(), wanIp6Prefix = String(gw.wan_ip6_prefix || '').trim();
			var wanUp = (gw.wan_up !== false) && !!(wanIp || wanIp6);
			var wanV6Info = wanIp6 ? ('IPv6: ' + wanIp6 + (wanIp6Prefix ? (' · PD: ' + wanIp6Prefix) : '')) : '';
			var locObj = (gw.wan_loc && typeof gw.wan_loc === 'object') ? gw.wan_loc : null;
			var locProv = (locObj && locObj.province && locObj.province !== '0') ? String(locObj.province).trim() : '';
			var locCity = (locObj && locObj.city && locObj.city !== '0') ? String(locObj.city).trim() : '';
			var locRaw = locObj
				? ((locProv && locCity && locProv !== locCity) ? (locProv + locCity) : (locCity || locProv || locObj.cc || ''))
				: (gw.wan_loc ? String(gw.wan_loc).trim() : '');
			var locCc = (locObj && locObj.cc) ? String(locObj.cc).trim() : '';
			// Compact inline Chinese geo (strip province prefix & trailing admin suffix); hover tooltip retains full location
			var compactCnLoc = function(s) {
				var t = String(s || '').trim();
				if (!t) return '';
				t = t.replace(/^中国(?=[\u4e00-\u9fff]{2,})/, '');
				t = t.replace(/^[\u4e00-\u9fff]{2,6}(?:省|自治区|特别行政区)(?=[\u4e00-\u9fff]{2,})/, '');
				if (t.length > 2) t = t.replace(/(?:市|地区|自治州|盟)$/, '');
				return t;
			};
			var locCompactRaw = locCity ? compactCnLoc(locCity) : compactCnLoc(locRaw);
			var locCompactCc = locCc || (/^[\u4e00-\u9fff]{2,}(?:省|自治区|市)/.test(locRaw) ? 'CN' : '');
			var locTxt = (locRaw || locCc) ? fmtGeoFlag(locRaw, locCc) : '';
			var ispOnly = String(gw.wan_isp || (locObj ? locObj.isp : '') || '').trim();
			var ispTxt = [locTxt, ispOnly].filter(Boolean).join(' · ');
			var ispCompactTxt = [locCompactRaw, ispOnly].filter(Boolean).join(' · ');
			var ispHtml = '';
			if (locCompactRaw || locCompactCc) {
				var geoInput = locCompactRaw ? ispCompactTxt : (ispOnly ? (locCompactCc + ' · ' + ispOnly) : locCompactCc);
				ispHtml = fmtGeoHtml(geoInput, locCompactCc);
				if (ispHtml && ispHtml.indexOf('zora-geo-wrap') === -1) {
					ispHtml = '<span class="zora-geo-txt">' + ispHtml + '</span>';
				}
			} else if (ispOnly) {
				ispHtml = '<span class="zora-geo-txt">' + esc(ispOnly) + '</span>';
			}
			var cnMs = (gw.wan_latency && gw.wan_latency.cn_ms != null) ? gw.wan_latency.cn_ms : gw.wan_latency_ms, hasPing = (cnMs != null && isFinite(Number(cnMs)) && Number(cnMs) > 0);
			var wanMeta = [ispTxt, hasPing ? fmtWanPing(Number(cnMs)) : ''].filter(Boolean).join(' · '), lanIp = gw.lan_ip || window.location.hostname || '--', lanIp6 = String(gw.lan_ip6 || '').trim();

			var svcSum = summarizeOrbServices(svcs, this.capabilities && this.capabilities.proxy_label);
			var svcHtml = '<button type="button" class="orb-svc-chip ' + (svcSum.installed === 0 ? 'is-idle' : (svcSum.allOk ? 'is-ok' : 'is-down')) + '" data-orb-svc-all="1" title="' + esc((svcSum.tipLines.length ? (svcSum.tipLines.join(' · ') + ' · ') : '') + Ltxt('点击查看全部服务', 'Click to view all services')) + '"><i class="orb-svc-dot" aria-hidden="true"></i><span>' + esc(svcSum.summaryTxt) + '</span><span style="opacity:0.55;margin-left:2px;">···</span></button>';

			var stun = this._orbStun || gw.stun || null, stunBusy = !!this._orbStunBusy, natDotCls = 'is-nat', natStatusHtml = '';
			var buildStunTip = function(st, fallbackVerdict, okCnt, totCnt) {
				if (!st) return '';
				var lines = [st.verdict || st.error || fallbackVerdict || ''];
				var hasRes = Array.isArray(st.results) && st.results.length > 0;
				var proxiedCnt = Number(st.proxied_count || 0);
				if (hasRes && !proxiedCnt) {
					proxiedCnt = st.results.filter(function(r) { return r && r.ok && r.proxied; }).length;
				}
				var effOk = okCnt != null ? okCnt : (st.ok_count != null ? Number(st.ok_count) : (hasRes ? st.results.filter(function(r) { return r && r.ok && !r.proxied; }).length : null));
				var effTot = totCnt != null ? totCnt : (st.total_count != null ? Number(st.total_count) : (hasRes ? st.results.filter(function(r) { return r && !r.proxied; }).length : null));
				if (hasRes) {
					var totalProbed = st.results.length;
					if (effOk != null && effTot != null) {
						lines.push(Ltxt(
							'直连统计 ' + effOk + '/' + effTot + (proxiedCnt > 0 ? ('（另有 ' + proxiedCnt + ' 个经代理已排除，共 ' + totalProbed + ' 个节点）') : ('（共 ' + totalProbed + ' 个节点）')),
							'Direct ' + effOk + '/' + effTot + (proxiedCnt > 0 ? (' (' + proxiedCnt + ' proxied excluded, ' + totalProbed + ' probed)') : (' (' + totalProbed + ' probed)'))
						));
					}
					st.results.forEach(function(r) {
						if (!r || typeof r !== 'object') return;
						var reg = r.region ? ('[' + r.region + '] ') : '';
						var srv = r.server || ((r.host && r.port) ? (r.host + ':' + r.port) : (r.host || ''));
						var detail = r.ok
							? (r.proxied ? (Ltxt('代理 ', 'proxy ') + (r.mapped || '')) : ('✓ ' + (r.mapped || '')))
							: ('✗ ' + (r.error || Ltxt('超时', 'timeout')));
						lines.push(reg + srv + ' · ' + detail);
					});
				} else if (effOk != null && effTot != null && effTot > 0) {
					var estTotal = effTot + proxiedCnt;
					lines.push(Ltxt(
						'直连统计 ' + effOk + '/' + effTot + (proxiedCnt > 0 ? ('（另有 ' + proxiedCnt + ' 个经代理已排除，共 ' + estTotal + ' 个节点）') : ('（共 ' + estTotal + ' 个节点）')),
						'Direct ' + effOk + '/' + effTot + (proxiedCnt > 0 ? (' (' + proxiedCnt + ' proxied excluded, ' + estTotal + ' probed)') : (' (' + estTotal + ' probed)'))
					));
				}
				return lines.filter(Boolean).join('\n');
			};
			var natMetaTxt = '', natMetaTip = '', natMetaMono = false;
			if (stunBusy) {
				natStatusHtml = '<span class="orb-nat-val is-idle">' + esc(Ltxt('检测中…', 'Probing…')) + '</span>';
			} else if (stun && stun.fullcone === true) {
				var okCnt = stun.ok_count != null ? Number(stun.ok_count) : (Array.isArray(stun.results) ? stun.results.filter(function(r) { return r && r.ok && !r.proxied; }).length : null);
				var totCnt = stun.total_count != null ? Number(stun.total_count) : (Array.isArray(stun.results) ? stun.results.filter(function(r) { return r && !r.proxied; }).length : null);
				var ratioTxt = (okCnt != null && totCnt != null && totCnt > 0) ? (okCnt + '/' + totCnt) : '';
				var stunTip = buildStunTip(stun, 'Fullcone (NAT1)', okCnt, totCnt);
				natStatusHtml = '<span class="orb-nat-val is-ok" title="' + esc(stunTip) + '">Fullcone (NAT1)</span>';
				natMetaTxt = ratioTxt; natMetaTip = stunTip; natMetaMono = true;
			} else if (stun && stun.ok && !stun.fullcone) {
				var uPorts = Number(stun.unique_ports) || 0, portTxt = uPorts > 0 ? ('(' + uPorts + Ltxt(' 端口', ' ports') + ')') : '';
				var symTip = buildStunTip(stun, 'Symmetric');
				natStatusHtml = '<span class="orb-nat-val is-warn" title="' + esc(symTip) + '">Symmetric</span>';
				natMetaTxt = portTxt; natMetaTip = symTip;
			} else if (stun) {
				var failTip = buildStunTip(stun, '');
				natStatusHtml = '<span class="orb-nat-val is-idle" title="' + esc(failTip) + '">' + esc(Ltxt('探测失败', 'Inconclusive')) + '</span>';
			} else {
				natStatusHtml = '<span class="orb-net-empty">' + esc(Ltxt('未检测', 'Not probed')) + '</span>';
			}
			var stunBtnLabel = stun ? Ltxt('重测', 'Re-test') : Ltxt('检测', 'Probe'), lang = zi18n.getLang();
			var fmtShortCnt = function(n) { n = Number(n) || 0; return n >= 1000 ? ((n / 1000).toFixed(1).replace(/\.0$/, '') + 'k') : String(n); };
			var adFeatOff = (d.adblock_feature === false), adBypassed = !adFeatOff && (d.adblock_enabled === false);
			var adCnt = Number(d.adblock_count) || 0;
			var dnsMsRaw = (gw.wan_latency && gw.wan_latency.dns_ms != null && isFinite(Number(gw.wan_latency.dns_ms))) ? Number(gw.wan_latency.dns_ms) : null;
			var dnssecOn = gw.dnssec_proxy === true;
			var dnsServers = Array.isArray(gw.dns_servers) ? gw.dns_servers : [];
			var dnsV4 = [], dnsV6 = [];
			dnsServers.forEach(function(s) {
				if (!s || typeof s !== 'object') return;
				var addr = String(s.addr || '').trim();
				if (!addr) return;
				var fam = s.family || (addr.indexOf(':') >= 0 ? 'v6' : 'v4');
				if (fam === 'v6') dnsV6.push(addr);
				else if (fam === 'v4') dnsV4.push(addr);
			});
			var dnsUpstreamCnt = dnsV4.length + dnsV6.length;
			var dnsMainCls = adFeatOff ? 'is-idle' : (adBypassed ? 'is-warn' : 'is-ok');
			var dnsMainTxt = adFeatOff ? Ltxt('未启用', 'Off') : (adBypassed ? Ltxt('放行中', 'Ads On') : (adCnt > 0 ? (fmtShortCnt(adCnt) + Ltxt(' 规则', ' rules')) : Ltxt('拦截中', 'Active')));
			var dnsMetaParts = [];
			if (dnssecOn) dnsMetaParts.push('DNSSEC');
			if (dnsMsRaw != null) dnsMetaParts.push((dnsMsRaw < 10 ? (Math.round(dnsMsRaw * 10) / 10) : Math.round(dnsMsRaw)) + 'ms');
			var dnsMetaTxt = dnsMetaParts.join(' · ');
			var dnsTip = [
				'Dnsmasq',
				Ltxt('广告防护: ', 'Adblock: ') + (adFeatOff ? Ltxt('模块未启用', 'module off') : (adBypassed ? Ltxt('放行中', 'bypassed') : (adCnt + Ltxt(' 条规则', ' rules')))),
				Ltxt('DNSSEC 透传：', 'DNSSEC Proxy: ') + (dnssecOn ? Ltxt('已启用', 'Enabled') : Ltxt('未启用', 'Off')),
				dnsMsRaw != null ? (Ltxt('本地解析: ', 'Local DNS: ') + dnsMsRaw + 'ms') : ''
			].filter(Boolean).join(' · ');
			var dnsSubParts = [];
			if (dnsV4.length) dnsSubParts.push('IPv4: ' + dnsV4.join(', '));
			if (dnsV6.length) dnsSubParts.push('IPv6: ' + dnsV6.join(', '));
			var dnsTipSub = dnsSubParts.join(' · ');
			var dnsUpTip = Ltxt('直连上游 DNS (' + dnsUpstreamCnt + ')', 'Direct Upstream DNS (' + dnsUpstreamCnt + ')');
			var dnsUpValTxt = Ltxt(dnsUpstreamCnt + ' 个上游', dnsUpstreamCnt + (dnsUpstreamCnt === 1 ? ' server' : ' servers'));
			var dnsFamTxt = (dnsV4.length && dnsV6.length) ? 'IPv4 + IPv6' : (dnsV4.length ? 'IPv4' : (dnsV6.length ? 'IPv6' : ''));
			var proxyDns = parseOrbProxyDns(gw.proxy_dns);
			var extraWans = collectExtraWans(h, gw, wanDev, wanPhys);
			var dnsStatusHtml = '<span class="orb-nat-val ' + dnsMainCls + '" title="' + esc(dnsTip) + '">' + esc(dnsMainTxt) + '</span>';

			if (!specsEl._refs || specsEl.getAttribute('data-gw-lang') !== lang) {
				specsEl.innerHTML =
					'<div class="orb-metric-grid tabular" id="zora-gw-specs-root">' +
						[['CPU', 'zora-gw-cpu-val', '--', 'cpu-sub', 'is-accent', 'cpu-fill', 'cpu-cell'],
						 [Ltxt('内存', 'Memory'), 'zora-gw-ram-val', '--', 'ram-sub', 'is-ok', 'ram-fill', 'ram-cell'],
						 [Ltxt('连接 / 存储', 'Conn / Disk'), 'zora-gw-ct-val', 'CT --', 'ct-sub', 'is-accent', 'ct-fill', 'ct-cell'],
						 [Ltxt('运行时长', 'Uptime'), 'zora-gw-uptime', '--', 'up-sub', 'is-ok', 'dev-fill', 'up-cell']].map(function(m) {
							var barHtml = m[6] === 'up-cell'
								? '<div class="orb-mini-bar is-segmented"><span class="orb-mini-fill is-ok" data-gw="dev-fill" style="width:0%"></span><span class="orb-mini-fill is-danger" data-gw="dev-blk-fill" style="width:0%;display:none"></span><span class="orb-mini-fill is-offline" data-gw="dev-off-fill" style="width:0%;display:none"></span></div>'
								: '<div class="orb-mini-bar"><span class="orb-mini-fill ' + m[4] + '" data-gw="' + m[5] + '" style="width:0%"></span></div>';
							return '<div class="orb-metric-cell" data-gw="' + m[6] + '"><div class="orb-metric-top"><span class="orb-metric-k">' + esc(m[0]) + '</span><span class="orb-metric-v tabular" id="' + m[1] + '">' + m[2] + '</span></div><div class="orb-metric-sub" data-gw="' + m[3] + '">--</div>' + barHtml + '</div>';
						}).join('') +
					'</div>' +
					'<div class="orb-tree tabular">' +
						'<div class="orb-tree-grp" data-gw-grp="wan">' +
							'<div class="orb-tree-hd"><i class="orb-dot is-wan" data-gw="wan-dot" aria-hidden="true"></i><span class="orb-tree-hd-txt" data-gw="wan-lbl">WAN · eth1</span></div>' +
							'<div class="orb-tree-children" data-gw="wan-children">' +
								'<div class="orb-tree-row is-last" data-gw="wan-v4-row"><span class="orb-tree-k">IPv4</span><span class="orb-tree-v tabular" data-gw="wan-ip-slot"></span><span class="orb-tree-end tabular"><span class="orb-net-meta orb-wan-meta tabular" data-gw="wan-meta" style="display:none"><span class="orb-wan-isp" data-gw="wan-isp"></span></span></span></div>' +
								'<div class="orb-tree-row" data-gw="wan-v6-row" style="display:none"><span class="orb-tree-k">IPv6</span><span class="orb-tree-v tabular" data-gw="wan-ip6-slot"></span><span class="orb-tree-end tabular"><span class="orb-nat-val is-ok" data-gw="wan-v6-meta">' + esc(Ltxt('双栈', 'Dual-Stack')) + '</span></span></div>' +
								'<div class="orb-tree-extra-slot" data-gw="wan-extra-slot" style="display:none"></div>' +
							'</div>' +
						'</div>' +
						'<div class="orb-tree-grp" data-gw-grp="lan">' +
							'<div class="orb-tree-hd"><i class="orb-dot is-lan" aria-hidden="true"></i><span class="orb-tree-hd-txt" data-gw="lan-lbl">LAN · eth0</span></div>' +
							'<div class="orb-tree-children" data-gw="lan-children">' +
								'<div class="orb-tree-row is-last" data-gw="lan-v4-row"><span class="orb-tree-k">' + esc(Ltxt('主网', 'Primary')) + '</span><span class="orb-tree-v tabular" data-gw="lan-ip-slot"></span><div class="orb-tree-end tabular"><div class="orb-svc-dots" id="zora-orb-svc-dots"></div></div></div>' +
								'<div class="orb-tree-row" data-gw="lan-v6-row" style="display:none"><span class="orb-tree-k">IPv6</span><span class="orb-tree-v tabular" data-gw="lan-ip6-slot"></span><span class="orb-tree-end tabular"><span class="orb-net-meta" data-gw="lan-v6-meta">' + esc(Ltxt('内网前缀', 'LAN Prefix')) + '</span></span></div>' +
								'<div class="orb-tree-extra-slot" data-gw="lan-vlan-slot" style="display:none"></div>' +
							'</div>' +
						'</div>' +
						'<div class="orb-tree-grp" data-gw-grp="dns">' +
							'<div class="orb-tree-hd"><span class="orb-dot is-dns" data-gw="dns-dot" aria-hidden="true"></span><span class="orb-tree-hd-txt">DNS · Dnsmasq</span></div>' +
							'<div class="orb-tree-children" data-gw="dns-children">' +
								'<div class="orb-tree-row is-last" data-gw="dns-row"><span class="orb-tree-k">' + esc(Ltxt('本地过滤', 'Filter')) + '</span><span class="orb-tree-v tabular" data-gw="dns-status"></span><span class="orb-tree-end tabular"><span class="orb-net-meta tabular" data-gw="dns-meta" style="display:none"></span></span></div>' +
								'<div class="orb-tree-row" data-gw="dns-up-row" style="display:none"><span class="orb-tree-k">' + esc(Ltxt('直连上游', 'Direct DNS')) + '</span><span class="orb-tree-v tabular" data-gw="dns-up-val"></span><span class="orb-tree-end tabular"><span class="orb-net-meta mono" data-gw="dns-up-meta"></span></span></div>' +
								'<div class="orb-tree-row" data-gw="dns-proxy-row" style="display:none"><span class="orb-tree-k">' + esc(Ltxt('代理 DNS', 'Proxy DNS')) + '</span><span class="orb-tree-v tabular" data-gw="dns-proxy-val"></span><span class="orb-tree-end tabular"><span class="orb-net-meta mono" data-gw="dns-proxy-meta"></span></span></div>' +
							'</div>' +
						'</div>' +
						'<div class="orb-tree-grp" data-gw-grp="nat">' +
							'<div class="orb-tree-hd"><span class="orb-dot is-nat" data-gw="nat-dot" aria-hidden="true"></span><span class="orb-tree-hd-txt">NAT · STUN</span></div>' +
							'<div class="orb-tree-children" data-gw="nat-children">' +
								'<div class="orb-tree-row is-last" data-gw="nat-row"><span class="orb-tree-k">' + esc(Ltxt('类型', 'Type')) + '</span><span class="orb-tree-v tabular" data-gw="nat-status"></span><span class="orb-tree-end tabular"><span class="orb-net-meta mono" data-gw="nat-meta" style="display:none"></span><button type="button" class="orb-stun-btn" data-orb-stun="1" data-gw="stun-btn"></button></span></div>' +
							'</div>' +
						'</div>' +
					'</div>';
				specsEl.setAttribute('data-gw-lang', lang);
				var qG = function(k) { return specsEl.querySelector('[data-gw="' + k + '"]'); };
				specsEl._refs = {
					cpuVal: specsEl.querySelector('#zora-gw-cpu-val'), cpuSub: qG('cpu-sub'), cpuFill: qG('cpu-fill'),
					ramCell: qG('ram-cell'), ramVal: specsEl.querySelector('#zora-gw-ram-val'), ramSub: qG('ram-sub'), ramFill: qG('ram-fill'),
					ctVal: specsEl.querySelector('#zora-gw-ct-val'), ctSub: qG('ct-sub'), ctFill: qG('ct-fill'),
					upCell: qG('up-cell'), upVal: specsEl.querySelector('#zora-gw-uptime'), upSub: qG('up-sub'),
					devFill: qG('dev-fill'), devBlkFill: qG('dev-blk-fill'), devOffFill: qG('dev-off-fill'),
					wanDot: qG('wan-dot'), wanLbl: qG('wan-lbl'), wanChildren: qG('wan-children'),
					wanIpSlot: qG('wan-ip-slot'), wanIpSig: null,
					wanV6Row: qG('wan-v6-row'), wanIp6Slot: qG('wan-ip6-slot'), wanIp6Sig: null, wanV6Meta: qG('wan-v6-meta'),
					wanExtraSlot: qG('wan-extra-slot'), wanExtraSig: null,
					wanMeta: qG('wan-meta'), wanIsp: qG('wan-isp'), wanIspSig: null,
					lanLbl: qG('lan-lbl'), lanChildren: qG('lan-children'),
					lanIpSlot: qG('lan-ip-slot'), lanIpSig: null, svcDots: specsEl.querySelector('#zora-orb-svc-dots'), svcHtmlSig: null,
					lanV6Row: qG('lan-v6-row'), lanIp6Slot: qG('lan-ip6-slot'), lanIp6Sig: null,
					lanVlanSlot: qG('lan-vlan-slot'), lanVlanSig: null,
					dnsChildren: qG('dns-children'), dnsRow: qG('dns-row'), dnsDot: qG('dns-dot'), dnsStatus: qG('dns-status'), dnsMeta: qG('dns-meta'), dnsHtmlSig: null,
					dnsUpRow: qG('dns-up-row'), dnsUpVal: qG('dns-up-val'), dnsUpMeta: qG('dns-up-meta'), dnsUpSig: null,
					dnsProxyRow: qG('dns-proxy-row'), dnsProxyVal: qG('dns-proxy-val'), dnsProxyMeta: qG('dns-proxy-meta'), dnsProxySig: null,
					natDot: qG('nat-dot'), natStatus: qG('nat-status'), natMeta: qG('nat-meta'), natHtmlSig: null, stunBtn: qG('stun-btn')
				};
			}

			var gr = specsEl._refs;
			if (cpuRaw != null) tweenNum(this._tweens, 'gw-cpu', gr.cpuVal, cpuPct, function(v) { return Math.round(v) + '%'; }, 240); else { cancelTween(this._tweens, 'gw-cpu'); setTextIf(gr.cpuVal, '--'); }
			setTextIf(gr.cpuSub, cpuSub); setClassIf(gr.cpuFill, 'orb-mini-fill ' + cpuTone); setStyleIf(gr.cpuFill, 'width', cpuPct.toFixed(1) + '%');
			if (totKb > 0) tweenNum(this._tweens, 'gw-ram', gr.ramVal, ramPct, function(v) { return Math.round(v) + '%'; }, 240); else { cancelTween(this._tweens, 'gw-ram'); setTextIf(gr.ramVal, '--'); }
			setTextIf(gr.ramSub, ramSub); setClassIf(gr.ramFill, 'orb-mini-fill ' + ramTone); setStyleIf(gr.ramFill, 'width', ramPct.toFixed(1) + '%');
			setTitleIf(gr.ramCell, ramTip);
			if (ramTipSub) setAttrIf(gr.ramCell, 'data-tip-sub', ramTipSub);
			else if (gr.ramCell && gr.ramCell.hasAttribute('data-tip-sub')) gr.ramCell.removeAttribute('data-tip-sub');
			if (ctCount != null) tweenNum(this._tweens, 'gw-ct', gr.ctVal, ctCount, function(v) { return 'CT ' + Math.round(v); }, 240); else { cancelTween(this._tweens, 'gw-ct'); setTextIf(gr.ctVal, 'CT --'); }
			setTextIf(gr.ctSub, ctSub); setClassIf(gr.ctFill, 'orb-mini-fill ' + ctTone); setStyleIf(gr.ctFill, 'width', ctPct.toFixed(1) + '%');
			setTextIf(gr.upVal, upVal); setTextIf(gr.upSub, upSub); setClassIf(gr.upSub, 'orb-metric-sub' + (oomCnt > 0 ? ' is-warn' : ''));
			setStyleIf(gr.devFill, 'width', devPct + '%'); setStyleIf(gr.devFill, 'display', devPct > 0 ? '' : 'none');
			setStyleIf(gr.devBlkFill, 'width', devBlkPct + '%'); setStyleIf(gr.devBlkFill, 'display', devBlkPct > 0 ? '' : 'none');
			setStyleIf(gr.devOffFill, 'width', devOffPct + '%'); setStyleIf(gr.devOffFill, 'display', devOffPct > 0 ? '' : 'none');
			setTitleIf(gr.upCell, upTip);
			if (upTipSub) setAttrIf(gr.upCell, 'data-tip-sub', upTipSub);
			else if (gr.upCell && gr.upCell.hasAttribute('data-tip-sub')) gr.upCell.removeAttribute('data-tip-sub');

			// Group 1: WAN
			var wanLblBase = wanDev !== wanPhys ? (wanPhys + ' (' + wanDev + ')') : wanPhys;
			setClassIf(gr.wanDot, 'orb-dot is-wan' + (wanUp ? '' : ' is-down')); setTextIf(gr.wanLbl, 'WAN · ' + wanPhys); setTitleIf(gr.wanLbl, [wanLblBase, wanV6Info].filter(Boolean).join(' · '));
			var wanIpSig = wanIp + '|' + lang;
			if (gr.wanIpSig !== wanIpSig) {
				gr.wanIpSig = wanIpSig;
				gr.wanIpSlot.innerHTML = wanIp
					? hBtn('orb-net-copy mono', esc(wanIp), { id: 'zora-orb-wan-copy', 'data-copy-ip': wanIp, 'data-copy-lbl': 'WAN IP', title: Ltxt('点击复制 WAN IP: ', 'Copy WAN IP: ') + wanIp })
					: '<span class="orb-net-empty">' + esc(Ltxt('未分配', 'Unassigned')) + '</span>';
			}
			if (ispHtml) {
				setStyleIf(gr.wanMeta, 'display', ''); setTitleIf(gr.wanMeta, [wanMeta, wanV6Info].filter(Boolean).join(' · '));
				if (gr.wanIspSig !== ispHtml) { gr.wanIspSig = ispHtml; gr.wanIsp.innerHTML = ispHtml; }
			} else { setStyleIf(gr.wanMeta, 'display', 'none'); }
			setStyleIf(gr.wanV6Row, 'display', wanIp6 ? '' : 'none');
			if (wanIp6) {
				var wanIp6Sig = wanIp6 + '|' + wanIp6Prefix + '|' + lang;
				if (gr.wanIp6Sig !== wanIp6Sig) {
					gr.wanIp6Sig = wanIp6Sig;
					var wanV6Tip = ['WAN IPv6: ' + wanIp6, wanIp6Prefix ? (Ltxt('前缀: ', 'Prefix: ') + wanIp6Prefix) : '', Ltxt('点击复制', 'Click to copy')].filter(Boolean).join(' · ');
					gr.wanIp6Slot.innerHTML = hBtn('orb-net-copy mono', esc(wanIp6), { id: 'zora-orb-wan6-copy', 'data-copy-ip': wanIp6, 'data-copy-lbl': 'WAN IPv6', title: wanV6Tip });
					setTitleIf(gr.wanV6Meta, wanIp6Prefix ? (Ltxt('前缀: ', 'Prefix: ') + wanIp6Prefix) : wanIp6);
				}
			}
			var wanExtraSig = extraWans.map(function(w) { return w.dev + '=' + w.ip; }).join(',') + '|' + lang;
			if (gr.wanExtraSig !== wanExtraSig) {
				gr.wanExtraSig = wanExtraSig;
				if (extraWans.length) {
					setStyleIf(gr.wanExtraSlot, 'display', '');
					gr.wanExtraSlot.innerHTML = extraWans.map(function(w, idx) {
						var rowLbl = 'WAN' + (idx + 2);
						var valHtml = w.ip
							? hBtn('orb-net-copy mono', esc(w.ip), { 'data-copy-ip': w.ip, 'data-copy-lbl': rowLbl + ' IP', title: Ltxt('点击复制 ' + rowLbl + ' IP: ', 'Copy ' + rowLbl + ' IP: ') + w.ip })
							: ('<span class="orb-tree-val mono">' + esc(w.dev) + '</span>');
						var endHtml = w.ip
							? ('<span class="orb-net-meta mono">' + esc(w.dev) + '</span>')
							: ('<span class="orb-nat-val is-ok">' + esc(Ltxt('在线', 'Online')) + '</span>');
						return '<div class="orb-tree-row"><span class="orb-tree-k">' + esc(rowLbl) + '</span><span class="orb-tree-v tabular">' + valHtml + '</span><span class="orb-tree-end tabular">' + endHtml + '</span></div>';
					}).join('');
				} else {
					setStyleIf(gr.wanExtraSlot, 'display', 'none');
					gr.wanExtraSlot.innerHTML = '';
				}
			}
			syncOrbTreeLast(gr.wanChildren);

			// Group 2: LAN
			var lanVlans = collectLanVlans(gw, lanDev, lanPhys, wanDev, wanPhys), lanSubnets = asArr(gw.lan_subnets);
			var lanLblTxt = 'LAN · ' + lanPhys;
			var lanLblTip = lanDev !== lanPhys ? (lanPhys + ' (' + lanDev + ')') : lanPhys;
			if (lanVlans.length) lanLblTip = [lanLblTip, lanVlans.map(function(v) { return v.label || v.dev; }).join(', ')].filter(Boolean).join(' · ');
			else if (lanSubnets.length) lanLblTip = [lanLblTip, lanSubnets.join(', ')].filter(Boolean).join(' · ');
			if (lanIp6) lanLblTip = [lanLblTip, 'LAN IPv6: ' + lanIp6].filter(Boolean).join(' · ');
			setTextIf(gr.lanLbl, lanLblTxt); setTitleIf(gr.lanLbl, lanLblTip);
			var lanIpSig = lanIp + '|' + lang;
			if (gr.lanIpSig !== lanIpSig) {
				gr.lanIpSig = lanIpSig;
				var lanCopyTip = Ltxt('点击复制 LAN IP: ', 'Copy LAN IP: ') + lanIp;
				gr.lanIpSlot.innerHTML = (lanIp && lanIp !== '--')
					? hBtn('orb-net-copy mono', esc(lanIp), { id: 'zora-orb-lan-copy', 'data-copy-ip': lanIp, 'data-copy-lbl': 'LAN IP', title: lanCopyTip })
					: '<span class="orb-net-empty">--</span>';
			}
			if (gr.svcHtmlSig !== svcHtml) { gr.svcHtmlSig = svcHtml; gr.svcDots.innerHTML = svcHtml; }
			setStyleIf(gr.lanV6Row, 'display', lanIp6 ? '' : 'none');
			if (lanIp6) {
				var lanIp6Sig = lanIp6 + '|' + lang;
				if (gr.lanIp6Sig !== lanIp6Sig) {
					gr.lanIp6Sig = lanIp6Sig;
					var lanV6Tip = 'LAN IPv6: ' + lanIp6 + ' · ' + Ltxt('点击复制', 'Click to copy');
					gr.lanIp6Slot.innerHTML = hBtn('orb-net-copy mono', esc(lanIp6), { id: 'zora-orb-lan6-copy', 'data-copy-ip': lanIp6, 'data-copy-lbl': 'LAN IPv6', title: lanV6Tip });
				}
			}
			var lanVlanSig = lanVlans.map(function(v) { return [v.dev, v.ip, v.subnet, v.label].join('='); }).join(',') + '|' + lang;
			if (gr.lanVlanSig !== lanVlanSig) {
				gr.lanVlanSig = lanVlanSig;
				if (lanVlans.length) {
					setStyleIf(gr.lanVlanSlot, 'display', '');
					gr.lanVlanSlot.innerHTML = lanVlans.map(function(v) {
						var rowLbl = v.label || v.dev;
						var copyVal = v.ip || v.dev;
						var copyLbl = v.ip ? (rowLbl + ' IP') : rowLbl;
						var copyTip = Ltxt('点击复制 ' + copyLbl + ': ', 'Copy ' + copyLbl + ': ') + copyVal;
						var valHtml = copyVal
							? hBtn('orb-net-copy mono', esc(copyVal), { 'data-copy-ip': copyVal, 'data-copy-lbl': copyLbl, title: copyTip })
							: '<span class="orb-net-empty">--</span>';
						var endTxt = v.subnet || v.dev;
						var endTip = [v.dev, v.subnet].filter(Boolean).join(' · ');
						var endHtml = endTxt ? ('<span class="orb-net-meta mono" title="' + esc(endTip) + '">' + esc(endTxt) + '</span>') : '';
						return '<div class="orb-tree-row"><span class="orb-tree-k" title="' + esc(rowLbl) + '">' + esc(rowLbl) + '</span><span class="orb-tree-v tabular">' + valHtml + '</span><span class="orb-tree-end tabular">' + endHtml + '</span></div>';
					}).join('');
				} else {
					setStyleIf(gr.lanVlanSlot, 'display', 'none');
					gr.lanVlanSlot.innerHTML = '';
				}
			}
			syncOrbTreeLast(gr.lanChildren);

			// Group 3: DNS · Dnsmasq
			setTitleIf(gr.dnsRow, dnsTip);
			if (gr.dnsHtmlSig !== dnsStatusHtml) { gr.dnsHtmlSig = dnsStatusHtml; gr.dnsStatus.innerHTML = dnsStatusHtml; }
			if (dnsMetaTxt) {
				setStyleIf(gr.dnsMeta, 'display', ''); setTextIf(gr.dnsMeta, dnsMetaTxt); setTitleIf(gr.dnsMeta, dnsTip);
			} else {
				setStyleIf(gr.dnsMeta, 'display', 'none'); setTextIf(gr.dnsMeta, '');
			}
			setStyleIf(gr.dnsUpRow, 'display', dnsUpstreamCnt > 0 ? '' : 'none');
			if (dnsUpstreamCnt > 0) {
				var dnsUpSig = dnsUpValTxt + '|' + dnsFamTxt + '|' + dnsTipSub;
				if (gr.dnsUpSig !== dnsUpSig) {
					gr.dnsUpSig = dnsUpSig;
					setTitleIf(gr.dnsUpRow, dnsUpTip);
					if (dnsTipSub) setAttrIf(gr.dnsUpRow, 'data-tip-sub', dnsTipSub);
					else if (gr.dnsUpRow && gr.dnsUpRow.hasAttribute('data-tip-sub')) gr.dnsUpRow.removeAttribute('data-tip-sub');
					var subAttr = dnsTipSub ? (' data-tip-sub="' + esc(dnsTipSub) + '"') : '';
					gr.dnsUpVal.innerHTML = '<span class="orb-tree-val" title="' + esc(dnsUpTip) + '"' + subAttr + '>' + esc(dnsUpValTxt) + '</span>';
					setTextIf(gr.dnsUpMeta, dnsFamTxt);
				}
			}
			setStyleIf(gr.dnsProxyRow, 'display', proxyDns ? '' : 'none');
			if (proxyDns) {
				var dnsProxySig = proxyDns.mainTxt + '|' + proxyDns.protoTxt + '|' + proxyDns.tip + '|' + proxyDns.tipSub;
				if (gr.dnsProxySig !== dnsProxySig) {
					gr.dnsProxySig = dnsProxySig;
					setTitleIf(gr.dnsProxyRow, proxyDns.tip);
					if (proxyDns.tipSub) setAttrIf(gr.dnsProxyRow, 'data-tip-sub', proxyDns.tipSub);
					else if (gr.dnsProxyRow && gr.dnsProxyRow.hasAttribute('data-tip-sub')) gr.dnsProxyRow.removeAttribute('data-tip-sub');
					var pSubAttr = proxyDns.tipSub ? (' data-tip-sub="' + esc(proxyDns.tipSub) + '"') : '';
					gr.dnsProxyVal.innerHTML = '<span class="orb-tree-val" title="' + esc(proxyDns.tip) + '"' + pSubAttr + '>' + esc(proxyDns.mainTxt) + '</span>';
					setStyleIf(gr.dnsProxyMeta, 'display', proxyDns.protoTxt ? '' : 'none');
					setTextIf(gr.dnsProxyMeta, proxyDns.protoTxt);
				}
			}
			syncOrbTreeLast(gr.dnsChildren);

			// Group 4: NAT · STUN
			setClassIf(gr.natDot, 'orb-dot ' + natDotCls);
			if (gr.natHtmlSig !== natStatusHtml) { gr.natHtmlSig = natStatusHtml; gr.natStatus.innerHTML = natStatusHtml; }
			if (natMetaTxt) {
				setStyleIf(gr.natMeta, 'display', ''); setClassIf(gr.natMeta, 'orb-net-meta' + (natMetaMono ? ' mono' : ''));
				setTextIf(gr.natMeta, natMetaTxt); setTitleIf(gr.natMeta, natMetaTip);
			} else {
				setStyleIf(gr.natMeta, 'display', 'none'); setTextIf(gr.natMeta, '');
			}
			setTextIf(gr.stunBtn, stunBtnLabel);
			if (gr.stunBtn.disabled !== stunBusy) gr.stunBtn.disabled = stunBusy;
		}
		var liveTagEl = this.byId('zora-orb-live-tag');
		setTextIf(liveTagEl, this.formatOrbLiveTag());
		setTitleIf(liveTagEl, T('orb.live_tag_title'));
		var ipv6Btn = this.byId('zora-act-ipv6'), panicBtn = this.byId('zora-act-panic'), adBtn = this.byId('zora-act-adblock');
		if (ipv6Btn) ipv6Btn.classList.toggle('is-on', !!d.ipv6_on);
		if (panicBtn) panicBtn.classList.toggle('is-on', panicOn);
		if (adBtn) {
			var adFeatOff = (d.adblock_feature === false);
			var adBypassed = !adFeatOff && (d.adblock_enabled === false);
			adBtn.disabled = adFeatOff;
			adBtn.classList.toggle('is-on', adBypassed);
			setAttrIf(adBtn, 'aria-pressed', adBypassed ? 'true' : 'false');
			setTextIf(adBtn.querySelector('#zora-act-adblock-lbl') || this.byId('zora-act-adblock-lbl'), adBypassed ? Ltxt('放行中', 'Ads On') : Ltxt('广告放行', 'Allow Ads'));
			setTitleIf(adBtn, adFeatOff
				? Ltxt('DNS 广告防护模块未启用（可在 设置 → 系统 → 模块 中开启）', 'DNS Adblock module is disabled in Settings → System → Modules')
				: (adBypassed ? Ltxt('当前处于广告放行状态（DNS 防护已停用），再次点击恢复拦截', 'Ads are currently allowed (DNS adblock off); click to resume blocking') : Ltxt('点击停用 DNS 广告防护（持续放行，再次点击恢复）', 'Disable DNS adblock persistently until toggled off')));
		}
	},

	buildTrendDetailHtml: function(item, isDirectOnly) {
		return '<span class="ztd-time" style="white-space:nowrap;flex-shrink:0;">' + esc(this.formatTrendDetailTitle(item.pt.label)) + '</span>' +
			'<span class="ztd-sep" style="flex-shrink:0;">·</span><span class="ztd-total" style="white-space:nowrap;flex-shrink:0;"><strong>' + fmtBytes(item.tot) + '</strong></span>' +
			'<span class="ztd-seg" style="min-width:0;overflow:hidden;text-overflow:ellipsis;"><span class="cbd-dot is-direct"></span>' + zicons.ARROW_DN + fmtBytesCompact(item.dd) + ' ' + zicons.ARROW_UP + fmtBytesCompact(item.du) + '</span>' +
			(!isDirectOnly ? ('<span class="ztd-seg" style="min-width:0;overflow:hidden;text-overflow:ellipsis;"><span class="cbd-dot is-proxy"></span>' + zicons.ARROW_DN + fmtBytesCompact(item.pd) + ' ' + zicons.ARROW_UP + fmtBytesCompact(item.pu) + '</span>') : '') +
			'<span class="ztd-drill-link" style="flex-shrink:0;">' + Ltxt('明细 ', 'By Client ') + SVG_CHEVRON_RIGHT + '</span>';
	},

	updateTrendHeader: function() {
		var trRangeBtn = this.byId('zora-tr-range-btn'), trRangeLbl = trRangeBtn ? trRangeBtn.querySelector('.zora-range-trigger-lbl') : null;
		if (trRangeLbl) setTextIf(trRangeLbl, this.getRangePillText()); else setTextIf(trRangeBtn, this.getRangePillText());
		var isDirect = this.trendMode === 'direct';
		var modeBtn = this.byId('zora-tr-mode-btn');
		var modeLbl = (modeBtn && modeBtn.querySelector('#zora-tr-mode-lbl')) || this.byId('zora-tr-mode-lbl');
		setTextIf(modeLbl, isDirect ? Ltxt('直连', 'Direct') : Ltxt('分流', 'Split'));
		if (modeBtn) {
			modeBtn.classList.toggle('is-active', isDirect);
			setAttrIf(modeBtn, 'aria-pressed', isDirect ? 'true' : 'false');
		}
	},

	updateTrendCard: function(isFastTick) {
		var box = this.byId('zora-trend-body');
		if (!box) return;
		var existingBars = this.byId('zora-trend-bars');
		if (isFastTick && ((existingBars && existingBars.matches && existingBars.matches(':hover')) || (document.activeElement && box.contains(document.activeElement)))) return;
		var self = this, cfg = this.getWidgetCfg('trend') || { w: 6, h: 2 }, stageH = cfg.h === 1 ? 84 : (cfg.h === 3 ? 228 : 142), lang = zi18n.getLang();
		var t = this.trafficTrend || {}, series = asArr(t.series);
		if (!series.length && Array.isArray(t.daily) && t.daily.length) {
			series = t.daily.slice().reverse().map(function(pt) { return { label: (pt.day || '').slice(5), key: pt.day, du: pt.du || 0, dd: pt.dd || 0, pu: pt.pu || 0, pd: pt.pd || 0 }; });
		}
		if (!series.length) {
			this._trendState = null; this.trendSelectedIdx = null;
			var hsEmpty = this.byId('zora-tr-head-summary'); if (hsEmpty) { setTextIf(hsEmpty, ''); setTitleIf(hsEmpty, ''); setStyleIf(hsEmpty, 'display', 'none'); }
			var emptySig = 'empty:' + lang;
			if (box._lastTrendSig !== emptySig || !box.firstElementChild) {
				box._lastTrendSig = emptySig; box._trendStructSig = ''; box._trendRefs = null;
				patchHtmlAnchored(box, '<div class="clients-empty">' + Ltxt('暂无当前时间段趋势采样数据', 'No trend samples for selected range') + '</div>');
			}
			return;
		}

		var isDirectOnly = (this.trendMode === 'direct') || !this.isHonkRunning();
		var rawMax = 0, peakIdx = 0, latestNonZeroIdx = -1, ptsSumDD = 0, ptsSumDU = 0, ptsSumPD = 0, ptsSumPU = 0;
		var pts = series.map(function(pt, idx) {
			var dd = Number(pt.dd || 0), du = Number(pt.du || 0), pd = isDirectOnly ? 0 : Number(pt.pd || 0), pu = isDirectOnly ? 0 : Number(pt.pu || 0), tot = dd + du + pd + pu;
			ptsSumDD += dd; ptsSumDU += du; ptsSumPD += pd; ptsSumPU += pu;
			if (tot > rawMax) { rawMax = tot; peakIdx = idx; }
			if (tot > 0) latestNonZeroIdx = idx;
			return { pt: pt, dd: dd, du: du, pd: pd, pu: pu, tot: tot };
		});
		var axisMax = rawMax > 0 ? rawMax : 1024, activeIdx = latestNonZeroIdx >= 0 ? latestNonZeroIdx : peakIdx;
		if (this.trendSelectedIdx != null && this.trendSelectedIdx >= 0 && this.trendSelectedIdx < pts.length) activeIdx = this.trendSelectedIdx;
		var sumObj = t.summary || {};
		var sDD = Number(sumObj.direct_dn != null ? sumObj.direct_dn : ptsSumDD), sDU = Number(sumObj.direct_up != null ? sumObj.direct_up : ptsSumDU);
		var sPD = isDirectOnly ? 0 : Number(sumObj.proxy_dn != null ? sumObj.proxy_dn : ptsSumPD), sPU = isDirectOnly ? 0 : Number(sumObj.proxy_up != null ? sumObj.proxy_up : ptsSumPU);
		if (sDD + sDU + sPD + sPU === 0 && rawMax > 0) { sDD = ptsSumDD; sDU = ptsSumDU; sPD = ptsSumPD; sPU = ptsSumPU; }
		var sDirect = sDD + sDU, sProxy = sPD + sPU, sTotal = sDirect + sProxy;

		var loadedRange = t.range || this.trafficRange || 'today', rangeLabel = this.getRangeLabel();
		var isNarrow = (window.innerWidth <= 760) || (cfg.w <= 4), maxTicks = isNarrow ? 5 : (cfg.w >= 12 ? 12 : 8);
		var stride = pts.length <= 10 ? 1 : Math.max(1, Math.ceil(pts.length / maxTicks));
		var peakLabel = pts[peakIdx] ? this.formatTrendXLabel(pts[peakIdx].pt.label) : '--';
		var labelsSig = pts.map(function(x) { return (x.pt.key || '') + ':' + (x.pt.label || ''); }).join('|');
		var structSig = [loadedRange, isDirectOnly ? 1 : 0, lang, cfg.w, cfg.h, isNarrow ? 1 : 0, pts.length, labelsSig].join('\x1d');
		var valsSig = pts.map(function(x) { return x.dd + ',' + x.du + ',' + x.pd + ',' + x.pu; }).join(';');
		var trendSig = [structSig, rangeLabel, activeIdx, peakIdx, sDD, sDU, sPD, sPU, valsSig].join('\x1d');
		if (box._lastTrendSig === trendSig && box._trendRefs && existingBars) return;

		var totalLblTxt = rangeLabel + Ltxt('总流量', ' Total');
		var dirSubTitle = '↓ ' + fmtBytes(sDD) + ' · ↑ ' + fmtBytes(sDU), dirDnCompact = fmtBytesCompact(sDD), dirUpCompact = fmtBytesCompact(sDU);
		var prxSubTitle = '↓ ' + fmtBytes(sPD) + ' · ↑ ' + fmtBytes(sPU), prxDnCompact = fmtBytesCompact(sPD), prxUpCompact = fmtBytesCompact(sPU);
		var peakTitle = rawMax > 0 ? (peakLabel + ' · ' + fmtBytes(rawMax)) : '0 B', peakText = rawMax > 0 ? (peakLabel + ' · ' + fmtBytesCompact(rawMax)) : '0 B';
		/* space #1: compact header summary replaces the duplicate 4-cell KPI row unless tall/wide */
		var compactKpi = !(cfg.h >= 3 || cfg.w >= 8);
		var headSumEl = this.byId('zora-tr-head-summary');
		var headSumTxt = compactKpi ? (Ltxt('总 ', 'Σ ') + fmtBytesCompact(sTotal) + ' · ' + Ltxt('峰 ', 'Peak ') + (rawMax > 0 ? fmtBytesCompact(rawMax) : '0 B')) : '';
		var headSumTip = totalLblTxt + ' ' + fmtBytes(sTotal) + ' · ' + T('common.direct') + ' ' + fmtBytes(sDirect) + (!isDirectOnly ? (' · ' + T('common.proxy') + ' ' + fmtBytes(sProxy)) : '') + ' · ' + Ltxt('峰值时段 ', 'Peak bucket ') + peakTitle;
		if (headSumEl) { setTextIf(headSumEl, headSumTxt); setTitleIf(headSumEl, headSumTip); setStyleIf(headSumEl, 'display', compactKpi ? '' : 'none'); }
		var fmtAria = function(it) {
			return self.formatTrendDetailTitle(it.pt.label) + ' ' + T('common.total') + ' ' + fmtBytes(it.tot) + ' ' + T('common.direct') + ' ' + Ltxt('下', 'Dn ') + fmtBytes(it.dd) + ' ' + Ltxt('上', 'Up ') + fmtBytes(it.du) + (isDirectOnly ? '' : (' ' + T('common.proxy') + ' ' + Ltxt('下', 'Dn ') + fmtBytes(it.pd) + ' ' + Ltxt('上', 'Up ') + fmtBytes(it.pu)));
		};

		if (box._trendStructSig === structSig && box._trendRefs && existingBars) {
			var tr = box._trendRefs;
			setTextIf(tr.kpiTotalLbl, totalLblTxt); setTextIf(tr.kpiTotalVal, fmtBytes(sTotal)); setTextIf(tr.kpiDirectVal, fmtBytes(sDirect));
			if (tr.kpiDirectSub) { setTextIf(tr.kpiDirectDn, dirDnCompact); setTextIf(tr.kpiDirectUp, dirUpCompact); setAttrIf(tr.kpiDirectSub, 'title', dirSubTitle); }
			if (!isDirectOnly) { setTextIf(tr.kpiProxyVal, fmtBytes(sProxy)); if (tr.kpiProxySub) { setTextIf(tr.kpiProxyDn, prxDnCompact); setTextIf(tr.kpiProxyUp, prxUpCompact); setAttrIf(tr.kpiProxySub, 'title', prxSubTitle); } }
			if (tr.kpiPeakVal) { setTextIf(tr.kpiPeakVal, peakText); setAttrIf(tr.kpiPeakVal, 'title', peakTitle); }
			setTextIf(tr.yMax, fmtBytes(axisMax)); setTextIf(tr.yTwoThirds, fmtBytes(axisMax * 2 / 3)); setTextIf(tr.yOneThird, fmtBytes(axisMax / 3));

			var hoveringBars = !!(existingBars.matches && existingBars.matches(':hover')), focusIdx = activeIdx;
			if (hoveringBars) {
				var hoveredCol = existingBars.querySelector('.zora-trend-col:hover') || existingBars.querySelector('.zora-trend-col.is-active');
				if (hoveredCol) { var hIdx = Number(hoveredCol.getAttribute('data-trend-idx')); if (hIdx >= 0 && hIdx < pts.length) focusIdx = hIdx; }
			}
			for (var i = 0; i < pts.length; i++) {
				var pItem = pts[i], cr = tr.cols[i];
				if (!cr) continue;
				var pPct = pItem.tot > 0 ? Math.max(3, Math.min(100, (pItem.tot / axisMax) * 100)) : 0, pPctStr = pPct.toFixed(1) + '%';
				var showTop = pItem.tot > 0 && ((pts.length <= 10) || (i === peakIdx));
				setAttrIf(cr.col, 'aria-label', fmtAria(pItem));
				if (!hoveringBars) cr.col.classList.toggle('is-active', i === activeIdx);
				if (cr.topVal) {
					if (showTop) { setStyleIf(cr.topVal, 'display', ''); if (cr.topVal.style.getPropertyValue('--bar-h') !== pPctStr) cr.topVal.style.setProperty('--bar-h', pPctStr); setTextIf(cr.topVal, fmtBytes(pItem.tot)); }
					else setStyleIf(cr.topVal, 'display', 'none');
				}
				if (cr.stack) { setStyleIf(cr.stack, 'height', pPct > 0 ? pPctStr : '0%'); setStyleIf(cr.stack, 'opacity', pPct > 0 ? '' : '0'); }
				[[cr.segPU, pItem.pu], [cr.segPD, pItem.pd], [cr.segDU, pItem.du], [cr.segDD, pItem.dd]].forEach(function(p) {
					if (!p[0]) return;
					if (pItem.tot > 0 && p[1] > 0) { setStyleIf(p[0], 'display', ''); setStyleIf(p[0], 'height', (p[1] * 100 / pItem.tot).toFixed(1) + '%'); }
					else { setStyleIf(p[0], 'display', 'none'); setStyleIf(p[0], 'height', '0%'); }
				});
			}
			this._trendState = { pts: pts, isDirectOnly: isDirectOnly, activeIdx: activeIdx };
			var focusItem = pts[focusIdx] || pts[0];
			if (tr.detailEl && focusItem) { var detHtml = this.buildTrendDetailHtml(focusItem, isDirectOnly); if (tr.detailEl._lastHtml !== detHtml) { tr.detailEl.innerHTML = detHtml; tr.detailEl._lastHtml = detHtml; } }
			box._lastTrendSig = trendSig;
			return;
		}

		var kpiHtml = compactKpi ? '' : hRow('zora-trend-kpis tabular', [
			'<div class="zora-trend-kpi"><span class="zora-kpi-lbl" data-tk="tot-lbl">' + esc(totalLblTxt) + '</span><span class="zora-kpi-val" data-tk="tot-val">' + fmtBytes(sTotal) + '</span></div>',
			'<div class="zora-trend-kpi"><span class="zora-kpi-lbl"><span class="cbd-dot is-direct"></span>' + T('common.direct') + '</span><span class="zora-kpi-val" data-tk="dir-val">' + fmtBytes(sDirect) + '</span><span class="zora-kpi-sub" data-tk="dir-sub" title="' + esc(dirSubTitle) + '">' + zicons.ARROW_DN + '<span data-tk="dir-dn">' + esc(dirDnCompact) + '</span> ' + zicons.ARROW_UP + '<span data-tk="dir-up">' + esc(dirUpCompact) + '</span></span></div>',
			!isDirectOnly ? '<div class="zora-trend-kpi"><span class="zora-kpi-lbl"><span class="cbd-dot is-proxy"></span>' + T('common.proxy') + '</span><span class="zora-kpi-val" data-tk="prx-val">' + fmtBytes(sProxy) + '</span><span class="zora-kpi-sub" data-tk="prx-sub" title="' + esc(prxSubTitle) + '">' + zicons.ARROW_DN + '<span data-tk="prx-dn">' + esc(prxDnCompact) + '</span> ' + zicons.ARROW_UP + '<span data-tk="prx-up">' + esc(prxUpCompact) + '</span></span></div>' : '',
			'<div class="zora-trend-kpi"><span class="zora-kpi-lbl">' + Ltxt('峰值时段', 'Peak Bucket') + '</span><span class="zora-kpi-val" data-tk="peak-val" title="' + esc(peakTitle) + '">' + esc(peakText) + '</span></div>'
		]);
		var barsHtml = pts.map(function(item, idx) {
			var pct = item.tot > 0 ? Math.max(3, Math.min(100, (item.tot / axisMax) * 100)) : 0, pctStr = pct.toFixed(2) + '%';
			var showTopVal = item.tot > 0 && ((pts.length <= 10) || (idx === peakIdx));
			var segStyle = function(val) { return (item.tot > 0 && val > 0) ? ('height:' + (val * 100 / item.tot).toFixed(2) + '%') : 'height:0%;display:none'; };
			return '<div class="zora-trend-col' + (idx === activeIdx ? ' is-active' : '') + '" data-trend-idx="' + idx + '" tabindex="0" role="button" aria-label="' + esc(fmtAria(item)) + '">' +
				'<span class="zora-bar-top-val tabular" style="--bar-h:' + pctStr + (showTopVal ? '' : ';display:none') + '">' + (showTopVal ? fmtBytes(item.tot) : '') + '</span>' +
				'<div class="zora-bar-stack" style="height:' + (pct > 0 ? pctStr : '0%') + (pct > 0 ? '' : ';opacity:0') + '">' +
				'<span class="zora-bar-seg is-pu" style="' + segStyle(item.pu) + '"></span><span class="zora-bar-seg is-pd" style="' + segStyle(item.pd) + '"></span>' +
				'<span class="zora-bar-seg is-du" style="' + segStyle(item.du) + '"></span><span class="zora-bar-seg is-dd" style="' + segStyle(item.dd) + '"></span></div></div>';
		}).join('');
		var xaxisHtml = pts.map(function(item, idx) {
			var show = (idx === 0) || (idx === pts.length - 1) || (idx % stride === 0 && (pts.length - 1 - idx) >= Math.max(1, Math.floor(stride * 0.55)));
			return '<span class="zora-xaxis-tick tabular' + (idx === 0 ? ' is-first' : '') + (idx === pts.length - 1 ? ' is-last' : '') + '">' + (show ? esc(self.formatTrendXLabel(item.pt.label)) : '') + '</span>';
		}).join('');

		patchHtmlAnchored(box,
			'<div class="zora-trend-chart" id="zora-trend-chart" data-loaded-range="' + esc(loadedRange) + '">' + kpiHtml +
				'<div class="zora-trend-detail tabular" id="zora-trend-detail" style="flex-wrap:nowrap;overflow:hidden;gap:7px;"></div>' +
				'<div class="zora-trend-plot">' +
					'<div class="zora-trend-yaxis tabular"><span data-ty="max">' + fmtBytes(axisMax) + '</span><span data-ty="two">' + fmtBytes(axisMax * 2 / 3) + '</span><span data-ty="one">' + fmtBytes(axisMax / 3) + '</span><span>0</span></div>' +
					'<div class="zora-trend-bars-wrap"><div class="zora-trend-stage" style="height:' + stageH + 'px;">' +
						'<div class="zora-trend-gridlines"><div class="zora-trend-gridline" style="bottom:100%"></div><div class="zora-trend-gridline" style="bottom:66.67%"></div><div class="zora-trend-gridline" style="bottom:33.33%"></div><div class="zora-trend-gridline is-base" style="bottom:0"></div></div>' +
						'<div class="zora-trend-bars" id="zora-trend-bars">' + barsHtml + '</div></div><div class="zora-trend-xaxis">' + xaxisHtml + '</div></div>' +
				'</div></div>');

		var colNodes = box.querySelectorAll('#zora-trend-bars > .zora-trend-col'), colRefs = [];
		for (var ci = 0; ci < colNodes.length; ci++) {
			var cEl = colNodes[ci];
			colRefs.push({ col: cEl, topVal: cEl.querySelector('.zora-bar-top-val'), stack: cEl.querySelector('.zora-bar-stack'), segPU: cEl.querySelector('.zora-bar-seg.is-pu'), segPD: cEl.querySelector('.zora-bar-seg.is-pd'), segDU: cEl.querySelector('.zora-bar-seg.is-du'), segDD: cEl.querySelector('.zora-bar-seg.is-dd') });
		}
		var detailEl = box.querySelector('#zora-trend-detail'), qTk = function(k) { return box.querySelector('[data-tk="' + k + '"]'); };
		box._trendRefs = { kpiTotalLbl: qTk('tot-lbl'), kpiTotalVal: qTk('tot-val'), kpiDirectVal: qTk('dir-val'), kpiDirectSub: qTk('dir-sub'), kpiDirectDn: qTk('dir-dn'), kpiDirectUp: qTk('dir-up'), kpiProxyVal: qTk('prx-val'), kpiProxySub: qTk('prx-sub'), kpiProxyDn: qTk('prx-dn'), kpiProxyUp: qTk('prx-up'), kpiPeakVal: qTk('peak-val'), yMax: box.querySelector('[data-ty="max"]'), yTwoThirds: box.querySelector('[data-ty="two"]'), yOneThird: box.querySelector('[data-ty="one"]'), detailEl: detailEl, cols: colRefs };
		box._trendStructSig = structSig; box._lastTrendSig = trendSig;
		this._trendState = { pts: pts, isDirectOnly: isDirectOnly, activeIdx: activeIdx };
		var item = pts[activeIdx] || pts[0];
		if (detailEl && item) { var initDetHtml = this.buildTrendDetailHtml(item, isDirectOnly); detailEl.innerHTML = initDetHtml; detailEl._lastHtml = initDetHtml; }
	},

	getAppsRangeLabel: function() {
		var r = this.appsRange || 'today', en = zi18n.isEn();
		if (r === 'yesterday') return T('range.yesterday');
		if (r === 'week' || r === '7d') return T('range.7d');
		if (r === 'this_week') return T('range.week');
		if (r === 'this_month') return T('range.month');
		if (r === '30d') return Ltxt('30天', '30 Days');
		if (r === 'all') return T('range.all');
		if (r === 'custom' && this.appsCustomStart && this.appsCustomEnd) {
			var fmtMd = function(ymd) {
				var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd || ''));
				if (!m) return String(ymd || '');
				return en ? (['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m[2]) - 1] + ' ' + Number(m[3])) : (Number(m[2]) + '月' + Number(m[3]) + '日');
			};
			var parseK = function(raw) {
				var m = /^(\d{4})-(\d{2})-(\d{2})(?:\s+(\d{2}))?$/.exec(String(raw || '').trim());
				return m ? { ymd: m[1] + '-' + m[2] + '-' + m[3], hr: m[4] != null ? m[4] : null } : null;
			};
			var sK = parseK(this.appsCustomStart), eK = parseK(this.appsCustomEnd);
			if (sK && eK && (sK.hr != null || eK.hr != null)) {
				var fullDay = sK.hr === '00' && eK.hr === '23';
				if (!fullDay) {
					if (sK.ymd === eK.ymd) {
						if (sK.hr === eK.hr) return fmtMd(sK.ymd) + ' ' + sK.hr + (en ? ':00' : '时');
						return fmtMd(sK.ymd) + ' ' + (sK.hr || '00') + '–' + (eK.hr || '23');
					}
					return fmtMd(sK.ymd) + ' ' + (sK.hr || '00') + '–' + fmtMd(eK.ymd) + ' ' + (eK.hr || '23');
				}
				return sK.ymd === eK.ymd ? fmtMd(sK.ymd) : (fmtMd(sK.ymd) + '–' + fmtMd(eK.ymd));
			}
			return this.appsCustomStart === this.appsCustomEnd ? fmtMd(this.appsCustomStart) : (fmtMd(this.appsCustomStart) + '–' + fmtMd(this.appsCustomEnd));
		}
		return T('range.today');
	},

	_fetchAppsForRange: function(range, startDate, endDate) {
		var self = this, aSeq = ++this._appsReqSeq;
		var call = (range === 'custom' && startDate && endDate) ? zrpc.callAppStats('custom', startDate, endDate) : zrpc.callAppStats(range);
		return Promise.all([safeCall(call), safeCall(zrpc.callQosList())]).then(function(r) {
			if (aSeq !== self._appsReqSeq) return;
			self.appStats = r[0] || {}; self.qosRules = (r[1] && r[1].rules) || []; self.updateAppsHeader(); self.updateAppsCard();
		});
	},

	_openAppsCalPopover: function(anchor) {
		var self = this, en = zi18n.isEn();
		var old = document.getElementById('zora-apps-cal-pop');
		if (old) {
			if (window.ZoraShell && typeof window.ZoraShell.closeOverlays === 'function') window.ZoraShell.closeOverlays();
			else { dismissDynamicOverlay(old); var sEl = dom.byId('zora-scrim'); if (sEl) sEl.classList.remove('is-open'); document.body.classList.remove('zora-overlay-lock'); }
			return;
		}
		if (window.ZoraShell && typeof window.ZoraShell.closeOverlays === 'function') window.ZoraShell.closeOverlays();
		var overlays = document.getElementById('zora-overlays-root') || document.body;
		var pop = E('div', { 'id': 'zora-apps-cal-pop', 'class': 'glass-popover zora-range-popover glass-overlay-panel', 'role': 'dialog', 'aria-modal': 'true', 'aria-label': en ? 'App stats time range' : '应用统计时间范围' });
		pop.innerHTML =
			'<div class="sheet-grabber" aria-hidden="true"></div>' +
			'<div class="zora-range-pop-head"><div><div class="zora-range-pop-title">' + esc(en ? 'Time Range' : '时间范围选择') +
			'</div><div class="zora-overlay-sub">' + esc(en ? 'Filter app and per-device traffic by date and hour' : '按日期与小时筛选应用与终端流量排行') +
			'</div></div>' + hBtn('btn-ghost is-sm', esc(T('common.close')), { id: 'zora-apps-cal-close' }) + '</div>' +
			'<div id="zora-apps-cal-host"></div>';
		var closePop = function() {
			if (window.ZoraShell && typeof window.ZoraShell.closeOverlays === 'function') window.ZoraShell.closeOverlays();
			else { dismissDynamicOverlay(pop); var sEl = dom.byId('zora-scrim'); if (sEl) sEl.classList.remove('is-open'); document.body.classList.remove('zora-overlay-lock'); }
		};
		var scrim = dom.byId('zora-scrim');
		if (scrim) scrim.classList.add('is-open');
		document.body.classList.add('zora-overlay-lock');
		overlays.appendChild(pop);
		var activeDays = {};
		asArr(this.appStats && this.appStats.avail_days).forEach(function(d) {
			if (d) activeDays[String(d).slice(0, 10)] = true;
		});
		var parseKey = function(raw) {
			var m = /^(\d{4})-(\d{2})-(\d{2})(?:\s+(\d{2}))?/.exec(String(raw || '').trim());
			return m ? { ymd: m[1] + '-' + m[2] + '-' + m[3], hr: m[4] != null ? Number(m[4]) : null } : null;
		};
		var nowD = new Date(), curRange = this.appsRange || 'today';
		var startDate = zui.fmtYmd(nowD), endDate = startDate;
		var startHour = 0, endHour = 23;
		if (curRange === 'custom' && this.appsCustomStart && this.appsCustomEnd) {
			var sP = parseKey(this.appsCustomStart), eP = parseKey(this.appsCustomEnd);
			startDate = (sP && sP.ymd) || this.appsCustomStart;
			endDate = (eP && eP.ymd) || this.appsCustomEnd;
			if (sP && sP.hr != null) startHour = Math.max(0, Math.min(23, sP.hr));
			if (eP && eP.hr != null) endHour = Math.max(0, Math.min(23, eP.hr));
		} else if (curRange === 'yesterday') {
			startDate = zui.fmtYmd(new Date(nowD.getFullYear(), nowD.getMonth(), nowD.getDate() - 1));
			endDate = startDate;
		} else if (curRange === 'week' || curRange === '7d') {
			startDate = zui.fmtYmd(new Date(nowD.getFullYear(), nowD.getMonth(), nowD.getDate() - 6));
		}
		zui.mountRangeCalendar(pop.querySelector('#zora-apps-cal-host'), {
			presets: [
				{ k: 'today', zh: '今天', en: 'Today' },
				{ k: 'yesterday', zh: '昨天', en: 'Yesterday' },
				{ k: 'this_week', zh: '本周', en: 'This Week' },
				{ k: 'week', zh: '7 天', en: '7 Days' },
				{ k: 'this_month', zh: '本月', en: 'This Month' },
				{ k: 'all', zh: '全部', en: 'All' },
				{ k: 'custom', zh: '自定义', en: 'Custom' }
			],
			activePreset: curRange,
			startDate: startDate,
			endDate: endDate,
			startHour: startHour,
			endHour: endHour,
			activeDays: activeDays,
			showHours: true,
			applyLabel: en ? 'Apply' : '查看',
			onCancel: closePop,
			onPreset: function(k) {
				self.appsRange = k; closePop(); self.updateAppsHeader();
				self._fetchAppsForRange(k);
			},
			onApply: function(res) {
				var fullDay = (res.startHour === 0 && res.endHour === 23);
				var sKey = fullDay ? res.startDate : (res.startKey || res.startDate);
				var eKey = fullDay ? res.endDate : (res.endKey || res.endDate);
				self.appsCustomStart = sKey; self.appsCustomEnd = eKey;
				self.appsRange = 'custom'; closePop(); self.updateAppsHeader();
				self._fetchAppsForRange('custom', sKey, eKey);
			}
		});
		positionAnchoredPopover(pop, anchor, 468, 390);
		if (window.ZoraShell && window.ZoraShell.bindSheetSwipe) window.ZoraShell.bindSheetSwipe(pop, closePop);
		void pop.offsetWidth; pop.classList.add('is-open');
		pop.querySelector('#zora-apps-cal-close').addEventListener('click', closePop);
	},

	updateAppsHeader: function() {
		if (!this.cardEls || !this.cardEls.apps) return;
		this.cardEls.apps.querySelectorAll('[data-app-mode]').forEach(function(b) {
			var k = b.getAttribute('data-app-mode');
			b.classList.toggle('is-active', k === this.appsViewMode);
			b.textContent = T('apps.mode_' + k);
		}, this);
		this.cardEls.apps.querySelectorAll('[data-app-metric]').forEach(function(b) {
			var k = b.getAttribute('data-app-metric');
			b.classList.toggle('is-active', k === (this.appsMetric || 'bytes'));
			b.textContent = T('apps.metric_' + k);
			if (k === 'mins') b.title = T('apps.metric_mins_tip');
		}, this);
		var rngBtn = this.cardEls.apps.querySelector('#zora-apps-range-btn');
		var st = this.appStats || {};
		var customHour = this.appsRange === 'custom' && (/\s+\d{2}$/.test(String(this.appsCustomStart || '')) || /\s+\d{2}$/.test(String(this.appsCustomEnd || '')));
		var fallbackDaily = !!st.fallback_daily_only || (customHour && st.hourly_available === false);
		var dailyOnly = st.hourly_available === false;
		var noteEl = this.cardEls.apps.querySelector('#zora-apps-hour-note');
		if (noteEl) {
			var noteTxt = fallbackDaily ? zi18n.t('apps.hour_fallback_note') : (dailyOnly ? zi18n.t('apps.daily_only_note') : '');
			noteEl.textContent = noteTxt;
			noteEl.hidden = !noteTxt;
			noteEl.title = noteTxt ? zi18n.t('apps.daily_only_tip') : '';
		}
		if (rngBtn) {
			var isCustom = (this.appsRange === 'custom' && this.appsCustomStart && this.appsCustomEnd);
			var lbl = rngBtn.querySelector('.zora-range-trigger-lbl');
			if (lbl) lbl.textContent = this.getAppsRangeLabel();
			rngBtn.classList.toggle('is-active', !!isCustom);
			var tip = isCustom ? (this.appsCustomStart + ' ~ ' + this.appsCustomEnd) : Ltxt('选择应用统计时间范围', 'Select app stats time range');
			if (fallbackDaily) tip += ' · ' + zi18n.t('apps.hour_fallback_note');
			else if (dailyOnly) tip += ' · ' + zi18n.t('apps.daily_only_note');
			rngBtn.title = tip; rngBtn.setAttribute('aria-label', tip);
		}
	},

	updateAppsCard: function() {
		var box = this.byId('zora-apps-body');
		if (!box) return;
		var self = this, lang = zi18n.getLang(), metric = (this.appsMetric === 'mins') ? 'mins' : 'bytes', isMins = (metric === 'mins');
		var fmtActiveMins = function(m, b) {
			var mv = Number(m || 0);
			if (mv > 0) return fmtMins(mv);
			return (Number(b || 0) > 0) ? T('da.less_1m') : '0m';
		};

		if (this.appsViewMode === 'device') {
			cancelTweensWithPrefix(this._tweens, 'app-b:');
			box._lastAppsEmptySig = '';
			var devs = asArr(this.appStats && this.appStats.dev);
			if (!devs.length) {
				var devEmptySig = 'device:empty:' + metric + ':' + lang;
				if (box._lastAppsDevSig === devEmptySig && box.firstElementChild) return;
				box._lastAppsDevSig = devEmptySig;
				patchHtmlAnchored(box, '<div class="clients-empty">' + Ltxt('暂无已识别的终端应用流量', 'No recognized per-device app traffic yet') + '</div>');
				return;
			}
			var sortedDevs = isMins
				? devs.slice().sort(function(a, b) { return (Number(b.mins || 0) - Number(a.mins || 0)) || (Number(b.bytes || 0) - Number(a.bytes || 0)); })
				: devs;
			var topDevs = sortedDevs.slice(0, 20);
			var devEntries = topDevs.map(function(d) {
				var dispName = zrpc.stripEmoji(d.name) || d.ip || d.mac || '-', devInfo = self.devInfoFor(d), devApps = asArr(d.apps);
				var orderedApps = isMins
					? devApps.slice().sort(function(a, b) { return (Number(b.mins || 0) - Number(a.mins || 0)) || (Number(b.bytes || 0) - Number(a.bytes || 0)); })
					: devApps;
				return { d: d, dispName: dispName, devInfo: devInfo, iconKey: zicons.resolveDeviceKey(devInfo), topApps: orderedApps.slice(0, 3), appTotal: orderedApps.length };
			});
			var devSig = 'device:' + metric + ':' + lang + ':' + devEntries.map(function(ent) {
				var d = ent.d, apSig = ent.topApps.map(function(ap) { return [ap.app || ap.name || '', ap.class || '', Number(ap.bytes || 0), Number(ap.mins || 0)].join(','); }).join(';') + ':' + ent.appTotal;
				return [d.ip || '', d.mac || '', ent.dispName, d.vendor || '', ent.devInfo.ingress || '', ent.devInfo.ingress_tag || '', ent.iconKey, Number(d.bytes || 0), Number(d.mins || 0), Number(d.up_bytes || 0), Number(d.dn_bytes || 0), Number(d.dd_bytes || 0), Number(d.du_bytes || 0), Number(d.pd_bytes || 0), Number(d.pu_bytes || 0), apSig].join('\x1f');
			}).join('\x1e');
			if (box._lastAppsDevSig === devSig && box.firstElementChild) return;

			var maxDevVal = Math.max(1, isMins ? Number(topDevs[0].mins || 0) : Number(topDevs[0].bytes || 0));
			patchHtmlAnchored(box, hRow('zora-app-list', devEntries.map(function(ent) {
				var d = ent.d, dispName = ent.dispName, subIp = (d.ip && dispName !== d.ip) ? d.ip : '';
				var curVal = isMins ? Number(d.mins || 0) : Number(d.bytes || 0);
				var pct = curVal > 0 ? Math.max(4, Math.round(curVal * 100 / maxDevVal)) : 0;
				var dQ = readAppQuad(d);
				var dUp = Number(d.up_bytes || 0) || (dQ ? (dQ.du + dQ.pu) : 0);
				var dDn = Number(d.dn_bytes || 0) || (dQ ? (dQ.dd + dQ.pd) : 0);
				var dDirRaw = fmtDirCompact(dUp, dDn), dDirTip = fmtDirTip(dUp, dDn, d);
				var dDirHtml = isMins
					? (esc(fmtBytes(d.bytes || 0)) + (dDirRaw ? (' <span class="zora-app-dir-sep">·</span> ' + dDirRaw) : ''))
					: dDirRaw;
				var dMetricDisp = isMins ? esc(fmtActiveMins(d.mins, d.bytes)) : fmtBytes(d.bytes || 0);
				var dMetricTip = isMins
					? (fmtActiveMins(d.mins, d.bytes) + ' · ' + fmtBytes(d.bytes || 0) + ' · ' + T('apps.metric_mins_tip'))
					: (fmtBytes(d.bytes || 0) + ((Number(d.mins || 0) > 0) ? (' · ' + fmtMins(d.mins)) : ''));
				/* space #10A: compact inline micro app icons on the device row replace the second-row wide chips */
				var appTip = ent.topApps.map(function(ap) {
					var rawApp = ap.app || ap.name || '';
					var appLabel = formatAppName(rawApp) || rawApp;
					return isMins
						? (appLabel + ' ' + fmtActiveMins(ap.mins, ap.bytes) + ' (' + fmtBytesCompact(ap.bytes || 0) + ')')
						: (appLabel + ' ' + fmtBytesCompact(ap.bytes || 0) + ((Number(ap.mins || 0) > 0) ? (' · ' + fmtMins(ap.mins)) : ''));
				}).join(' · ') + (ent.appTotal > 3 ? (' · +' + (ent.appTotal - 3)) : '');
				var appAria = Ltxt('应用：', 'Apps: ') + appTip;
				var appIconsHtml = ent.topApps.length ? '<span class="zora-apps-inline-icons" role="img" title="' + esc(appTip) + '" aria-label="' + esc(appAria) + '">' +
					ent.topApps.map(function(ap) {
						var rawApp = ap.app || ap.name || '';
						var badgeHtml = zicons.appBadgeHTML(rawApp, ap.class || '', 16, 'is-micro').replace(/\s+title="[^"]*"/, '');
						return '<span class="zora-apps-inline-ico" aria-hidden="true">' + badgeHtml + '</span>';
					}).join('') +
					(ent.appTotal > 3 ? '<span class="z-tag zora-apps-more-pill is-mono" aria-hidden="true">+' + (ent.appTotal - 3) + '</span>' : '') +
				'</span>' : '';
				/* space #10A: keep the top row light; inline icons sit right-aligned on the bottom meta line */
				var appBottomHtml = (dDirHtml || appIconsHtml) ? ('<div class="zora-app-bottom">' +
					(dDirHtml ? ('<div class="zora-app-dir mono tabular"' + (dDirTip ? (' title="' + esc(dDirTip) + '"') : '') + '>' + dDirHtml + '</div>') : '') +
					appIconsHtml + '</div>') : '';
				return hRow('zora-apps-dev-card', [
					hRow('zora-app-row', [
						zicons.deviceBadgeHTML(ent.devInfo, 30),
						hRow('zora-app-mid', [
							'<div class="zora-app-top"><span class="zora-app-name">' + esc(dispName) + '</span>' + ingressTagHtml(ent.devInfo) + (subIp ? '<span class="zora-apps-sub mono">' + esc(subIp) + '</span>' : '') + '<span class="zora-app-bytes mono tabular" title="' + esc(dMetricTip) + '">' + dMetricDisp + '</span></div>',
							buildAppBarHtml(pct, dUp, dDn, 'var(--accent)', d),
							appBottomHtml
						])
					])
				], { role: 'button', tabindex: '0', 'data-dev-ip': d.ip || '', 'data-dev-mac': d.mac || '', 'data-dev-name': dispName, 'data-dev-vendor': d.vendor || '', 'data-dev-ingress': ent.devInfo.ingress || '', 'data-dev-ingress-tag': ent.devInfo.ingress_tag || '' });
			})));
			box._lastAppsDevSig = devSig;
			return;
		}

		box._lastAppsDevSig = '';
		var apps = asArr(this.appStats && this.appStats.apps);
		if (!apps.length) {
			cancelTweensWithPrefix(this._tweens, 'app-b:');
			var appEmptySig = 'app:empty:' + metric + ':' + lang;
			if (box._lastAppsEmptySig === appEmptySig && box.firstElementChild) return;
			box._lastAppsEmptySig = appEmptySig;
			patchHtmlAnchored(box, '<div class="clients-empty">' + Ltxt('暂无已识别的应用流量（仅统计可信特征匹配）', 'No recognized app traffic yet') + '</div>');
			return;
		}
		box._lastAppsEmptySig = '';
		var dscpByApp = {}, proxySet = {};
		asArr(this.qosRules).forEach(function(r) { if (r.app) dscpByApp[r.app] = r.action === 'block' ? 'BLOCK' : String(r.dscp || 'cs0').toUpperCase(); });
		asArr(this.appStats && this.appStats.proxy).forEach(function(p) { if (p && p.name && (p.bytes || 0) > 0) proxySet[p.name] = true; });
		var perApp = (this.appStats && this.appStats.per_app && typeof this.appStats.per_app === 'object') ? this.appStats.per_app : {};
		var sortedApps = isMins
			? apps.slice().sort(function(a, b) { return (Number(b.mins || 0) - Number(a.mins || 0)) || (Number(b.bytes || 0) - Number(a.bytes || 0)); })
			: apps;
		var top = sortedApps.slice(0, 20);
		var maxVal = Math.max(1, isMins ? Number(top[0].mins || 0) : Number(top[0].bytes || 0));

		var listEl = box.querySelector('.zora-app-list[data-apps-mode="app"]');
		if (!listEl) {
			patchHtmlAnchored(box, '<div class="zora-app-list" data-apps-mode="app"></div>');
			listEl = box.querySelector('.zora-app-list[data-apps-mode="app"]');
			if (!listEl) { listEl = document.createElement('div'); listEl.className = 'zora-app-list'; listEl.setAttribute('data-apps-mode', 'app'); box.appendChild(listEl); }
		}

		var keepMap = {}, topKeys = new Array(top.length), usedKeys = {};
		for (var ki = 0; ki < top.length; ki++) {
			var baseAppKey = String(top[ki].name || ('app-' + ki)), appKey = usedKeys[baseAppKey] ? (baseAppKey + '#' + ki) : baseAppKey;
			usedKeys[baseAppKey] = true; topKeys[ki] = appKey; keepMap[appKey] = true;
		}
		var nodeByKey = {}, staleNodes = [], children = listEl.children;
		for (var ci = 0; ci < children.length; ci++) {
			var ch = children[ci], ek = ch.getAttribute ? ch.getAttribute('data-app-key') : '';
			if (ek && keepMap[ek] && !nodeByKey[ek] && ch._refs) nodeByKey[ek] = ch; else staleNodes.push(ch);
		}
		for (var si = 0; si < staleNodes.length; si++) {
			var stale = staleNodes[si], sk = stale.getAttribute ? stale.getAttribute('data-app-key') : '';
			if (sk && !keepMap[sk]) cancelTween(this._tweens, 'app-b:' + sk);
			if (stale.parentNode === listEl) listEl.removeChild(stale);
		}

		var isHoveringApps = !!(listEl.matches && listEl.matches(':hover'));
		for (var idx = 0; idx < top.length; idx++) {
			var a = top[idx], key = topKeys[idx], dispName = formatAppName(a.name) || a.name;
			var barColor = proxySet[a.name] ? 'var(--proxy-down)' : 'var(--accent)';
			var curAppVal = isMins ? Number(a.mins || 0) : Number(a.bytes || 0);
			var pct = curAppVal > 0 ? Math.max(4, Math.round(curAppVal * 100 / maxVal)) : 0;
			var aQ = readAppQuad(a);
			var aUp = Number(a.up_bytes || 0) || (aQ ? (aQ.du + aQ.pu) : 0);
			var aDn = Number(a.dn_bytes || 0) || (aQ ? (aQ.dd + aQ.pd) : 0);
			var barPcts = calcAppBarPcts(pct, aUp, aDn, a);
			var dscpTag = dscpByApp[a.name] || '', appDevs = asArr(perApp[a.name]), el = nodeByKey[key];
			if (!el) {
				el = document.createElement('div');
				el.className = 'zora-app-item'; el.setAttribute('data-app-key', key);
				el.innerHTML =
					'<div class="zora-app-row is-clickable" role="button" tabindex="0"><span class="zora-ico-badge" aria-hidden="true"></span>' +
					'<div class="zora-app-mid"><div class="zora-app-top"><span class="zora-app-name"></span><span class="badge-pill mono" data-app="dscp" style="display:none"></span><span class="z-tag tabular" data-app="sub" style="display:none"></span><span class="zora-app-bytes mono tabular"></span><span class="zora-app-chev">' + SVG_CHEVRON_RIGHT + '</span></div>' +
					'<div class="zora-app-track"><div class="zora-app-fill" data-app="fill-dd" style="width:0%"></div><div class="zora-app-fill is-pd" data-app="fill-pd" style="width:0%;display:none"></div><div class="zora-app-fill is-du" data-app="fill-du" style="width:0%;display:none"></div><div class="zora-app-fill is-pu" data-app="fill-pu" style="width:0%;display:none"></div></div>' +
					'<div class="zora-app-dir mono tabular" data-app="dir" style="display:none"></div></div></div>';
				var rowEl = el.firstElementChild;
				el._refs = { rowEl: rowEl, badgeEl: rowEl.firstElementChild, badgeSig: '', dirSig: '', nameEl: el.querySelector('.zora-app-name'), dscpEl: el.querySelector('[data-app="dscp"]'), subEl: el.querySelector('[data-app="sub"]'), bytesEl: el.querySelector('.zora-app-bytes'), trackEl: el.querySelector('.zora-app-track'), fillDdEl: el.querySelector('[data-app="fill-dd"]'), fillPdEl: el.querySelector('[data-app="fill-pd"]'), fillDuEl: el.querySelector('[data-app="fill-du"]'), fillPuEl: el.querySelector('[data-app="fill-pu"]'), dirEl: el.querySelector('[data-app="dir"]') };
			}
			var ar = el._refs;
			setAttrIf(ar.rowEl, 'data-open-app', a.name || ''); setAttrIf(ar.rowEl, 'data-open-app-class', a.class || '');
			var badgeSig = (a.name || '') + '|' + (a.class || '');
			if (ar.badgeSig !== badgeSig) {
				ar.badgeSig = badgeSig;
				var tmp = document.createElement('div'); tmp.innerHTML = zicons.appBadgeHTML(a.name, a.class || '', 30);
				if (tmp.firstElementChild && ar.badgeEl && ar.badgeEl.parentNode === ar.rowEl) { ar.rowEl.replaceChild(tmp.firstElementChild, ar.badgeEl); ar.badgeEl = ar.rowEl.firstElementChild; }
			}
			setTextIf(ar.nameEl, dispName);
			if (dscpTag) { setStyleIf(ar.dscpEl, 'display', ''); setClassIf(ar.dscpEl, 'badge-pill ' + dscpPillCls(dscpTag) + ' mono'); setTextIf(ar.dscpEl, dscpTag); }
			else setStyleIf(ar.dscpEl, 'display', 'none');
			if (appDevs.length) { setStyleIf(ar.subEl, 'display', ''); setTextIf(ar.subEl, T('apps.dev_count', { n: appDevs.length })); }
			else setStyleIf(ar.subEl, 'display', 'none');
			if (isMins) {
				cancelTween(this._tweens, 'app-b:' + key);
				var minsDisp = fmtActiveMins(a.mins, a.bytes);
				setTextIf(ar.bytesEl, minsDisp);
				setTitleIf(ar.bytesEl, minsDisp + ' · ' + fmtBytes(a.bytes || 0) + ' · ' + T('apps.metric_mins_tip'));
			} else {
				tweenNum(this._tweens, 'app-b:' + key, ar.bytesEl, Number(a.bytes) || 0, fmtBytes, 240);
				setTitleIf(ar.bytesEl, fmtBytes(a.bytes || 0) + ((Number(a.mins || 0) > 0) ? (' · ' + fmtMins(a.mins)) : ''));
			}
			var wrapDirMeta = function(dirHtml) {
				if (!isMins) return dirHtml;
				var bStr = esc(fmtBytes(a.bytes || 0));
				return dirHtml ? (bStr + ' <span class="zora-app-dir-sep">·</span> ' + dirHtml) : bStr;
			};
			if (barPcts.mode === 'quad') {
				var aDirTip4 = fmtDirTip(aUp, aDn, a), aDirHtml4 = wrapDirMeta(fmtDirCompact(aUp, aDn));
				setClassIf(ar.trackEl, 'zora-app-track is-quad' + (barPcts.split ? ' is-split' : ''));
				setTitleIf(ar.trackEl, aDirTip4);
				var qSegs = [
					[ar.fillDdEl, 'is-dd', barPcts.ddPct],
					[ar.fillPdEl, 'is-pd', barPcts.pdPct],
					[ar.fillDuEl, 'is-du', barPcts.duPct],
					[ar.fillPuEl, 'is-pu', barPcts.puPct]
				];
				var firstVis = -1, lastVis = -1, qi;
				for (qi = 0; qi < 4; qi++) {
					if (qSegs[qi][2] > 0) { if (firstVis < 0) firstVis = qi; lastVis = qi; }
				}
				for (qi = 0; qi < 4; qi++) {
					var sEl = qSegs[qi][0], sCls = qSegs[qi][1], sW = qSegs[qi][2];
					if (sW > 0) {
						setClassIf(sEl, 'zora-app-fill ' + sCls + (barPcts.split && qi === firstVis ? ' is-first' : '') + (barPcts.split && qi === lastVis ? ' is-last' : ''));
						setStyleIf(sEl, 'display', '');
						setStyleIf(sEl, 'background', '');
						setStyleIf(sEl, 'width', sW + '%');
					} else {
						setClassIf(sEl, 'zora-app-fill ' + sCls);
						setStyleIf(sEl, 'display', 'none');
						setStyleIf(sEl, 'width', '0%');
					}
				}
				setStyleIf(ar.dirEl, 'display', '');
				setTitleIf(ar.dirEl, aDirTip4);
				if (ar.dirSig !== aDirHtml4) { ar.dirSig = aDirHtml4; ar.dirEl.innerHTML = aDirHtml4; }
			} else if (barPcts.dual) {
				var aDirTip = fmtDirTip(aUp, aDn), aDirHtml = wrapDirMeta(fmtDirCompact(aUp, aDn));
				setClassIf(ar.trackEl, 'zora-app-track is-dual' + (barPcts.split ? ' is-split' : ''));
				setTitleIf(ar.trackEl, aDirTip);
				if (barPcts.dnPct > 0) {
					setClassIf(ar.fillDdEl, 'zora-app-fill is-dn' + (barPcts.split ? ' is-first' : ''));
					setStyleIf(ar.fillDdEl, 'display', '');
					setStyleIf(ar.fillDdEl, 'background', '');
					setStyleIf(ar.fillDdEl, 'width', barPcts.dnPct + '%');
				} else {
					setClassIf(ar.fillDdEl, 'zora-app-fill is-dn');
					setStyleIf(ar.fillDdEl, 'display', 'none');
					setStyleIf(ar.fillDdEl, 'width', '0%');
				}
				if (barPcts.upPct > 0) {
					setClassIf(ar.fillPdEl, 'zora-app-fill is-up' + (barPcts.split ? ' is-last' : ''));
					setStyleIf(ar.fillPdEl, 'display', '');
					setStyleIf(ar.fillPdEl, 'background', '');
					setStyleIf(ar.fillPdEl, 'width', barPcts.upPct + '%');
				} else {
					setClassIf(ar.fillPdEl, 'zora-app-fill is-up');
					setStyleIf(ar.fillPdEl, 'display', 'none');
					setStyleIf(ar.fillPdEl, 'width', '0%');
				}
				setStyleIf(ar.fillDuEl, 'display', 'none'); setStyleIf(ar.fillDuEl, 'width', '0%');
				setStyleIf(ar.fillPuEl, 'display', 'none'); setStyleIf(ar.fillPuEl, 'width', '0%');
				setStyleIf(ar.dirEl, 'display', '');
				setTitleIf(ar.dirEl, aDirTip);
				if (ar.dirSig !== aDirHtml) { ar.dirSig = aDirHtml; ar.dirEl.innerHTML = aDirHtml; }
			} else {
				setClassIf(ar.trackEl, 'zora-app-track');
				setTitleIf(ar.trackEl, '');
				setClassIf(ar.fillDdEl, 'zora-app-fill');
				setStyleIf(ar.fillDdEl, 'display', '');
				setStyleIf(ar.fillDdEl, 'background', barColor);
				setStyleIf(ar.fillDdEl, 'width', pct + '%');
				setStyleIf(ar.fillPdEl, 'display', 'none'); setStyleIf(ar.fillPdEl, 'width', '0%');
				setStyleIf(ar.fillDuEl, 'display', 'none'); setStyleIf(ar.fillDuEl, 'width', '0%');
				setStyleIf(ar.fillPuEl, 'display', 'none'); setStyleIf(ar.fillPuEl, 'width', '0%');
				if (isMins && (Number(a.bytes || 0) > 0)) {
					var fbHtml = esc(fmtBytes(a.bytes || 0));
					setStyleIf(ar.dirEl, 'display', '');
					if (ar.dirSig !== fbHtml) { ar.dirSig = fbHtml; ar.dirEl.innerHTML = fbHtml; }
				} else {
					setStyleIf(ar.dirEl, 'display', 'none');
				}
			}
			if (el.parentNode !== listEl) {
				if (isHoveringApps) listEl.appendChild(el); else listEl.insertBefore(el, listEl.children[idx] || null);
			} else if (!isHoveringApps && listEl.children[idx] !== el) listEl.insertBefore(el, listEl.children[idx] || null);
		}
	},

	updateEventsCard: function() {
		var stack = this.byId('zora-events-stack');
		if (!stack) return;
		var d = this.dash || {}, sc = this.selfcheck || {}, ir = this.ingressRadar || {};
		var mismatch = (d.health_ok === false) || (sc.ok === false), blockedIps = Number(d.ips_blocked || 0), logs = asArr(this.logEntries).slice(0, 25);
		var pending = asArr(ir.pending), countries = asArr(ir.countries), recentBlocks = asArr(ir.recent_blocks), shownBlocks = recentBlocks.slice(0, 50);
		var activeBlockCnt = ir.active_blocks != null ? Number(ir.active_blocks) : recentBlocks.length;
		var feedRuleCnt = ir.feed_rules != null ? Number(ir.feed_rules) : Math.max(0, blockedIps - activeBlockCnt);
		var fail24h = ir.fail_24h != null ? Number(ir.fail_24h) : Number(d.logins_fail_24h || 0), auto24h = ir.auto_24h != null ? Number(ir.auto_24h) : Number(d.ips_auto || 0);
		var arp24h = Number(d.arp_24h || 0), realipOk = (ir.realip_ok !== false), okCnt = 0, failCnt = 0;
		logs.forEach(function(e) { if (e.result === 'success') okCnt++; else if (e.result === 'failure') failCnt++; });

		var defaultTab = pending.length > 0 ? 'pending' : 'audit', activeTab = this._eventsTabPicked ? (this.eventsTab || defaultTab) : defaultTab;
		this.eventsTab = activeTab;
		var tabsEl = this.byId('zora-ev-tabs');
		if (tabsEl) {
			tabsEl.querySelectorAll('[data-ev-tab]').forEach(function(b) {
				var k = b.getAttribute('data-ev-tab');
				b.classList.toggle('is-active', k === activeTab);
				if (k === 'pending') setTextIf(b, pending.length > 0 ? (Ltxt('待审', 'Pending') + ' (' + pending.length + ')') : Ltxt('待审', 'Pending'));
			});
		}
		var nftDetail = '', failing = asArr(d.health_failing);
		failing.forEach(function(c) { if (c.id === 'nftset') nftDetail = c.detail || ''; });
		if (!nftDetail && failing.length) nftDetail = failing[0].detail || failing[0].id || '';
		if (!nftDetail) asArr(sc.checks).forEach(function(c) { if (c.id === 'nftset' && !c.ok) nftDetail = c.detail; });

		var lang = zi18n.getLang(), tabDataSig = '';
		if (activeTab === 'pending') tabDataSig = pending.slice(0, 50).map(function(p) { return [p.mac || '', p.ip || '', p.host || '', p.vendor || ''].join('\x1f'); }).join('\x1e');
		else if (activeTab === 'attacks') tabDataSig = countries.map(function(c) { return (c.cc || '') + ':' + Number(c.count || 0); }).join(',') + '|' + shownBlocks.map(function(b) { return [b.ip || '', b.user || '', b.note || '', b.cc || '', b.geo || '', b.source || '', b.ts || '', b.expires || ''].join('\x1f'); }).join('\x1e');
		else tabDataSig = logs.map(function(e) { return [e.result || '', e.kind || '', e.ip || '', e.geo || '', e.cc || '', e.user || '', e.note || e.detail || e.msg || '', e.ts || ''].join('\x1f'); }).join('\x1e');
		var evSig = [lang, activeTab, mismatch ? 1 : 0, nftDetail, blockedIps, activeBlockCnt, feedRuleCnt, fail24h, auto24h, arp24h, realipOk ? 1 : 0, okCnt, failCnt, d.devices_online || 0, d.devices_total || 0, pending.length, tabDataSig].join('\x1d');
		if (stack._lastEventsSig === evSig && stack.firstElementChild) return;

		var ipsFmt = blockedIps.toLocaleString ? blockedIps.toLocaleString('en-US') : String(blockedIps);
		var activeFmt = activeBlockCnt.toLocaleString ? activeBlockCnt.toLocaleString('en-US') : String(activeBlockCnt);
		var feedFmt = feedRuleCnt.toLocaleString ? feedRuleCnt.toLocaleString('en-US') : String(feedRuleCnt);
		var moreLogsHtml = hBtn('zora-ev-more-link', esc(Ltxt('查看完整历史日志 →', 'View full history →')), { 'data-ev-open-logs': '1' });
		var attacksFooterHtml = hRow('zora-sec-footer-links', [
			hBtn('zora-ev-more-link', esc(Ltxt('查看完整历史日志 →', 'View full logs →')), { 'data-ev-open-logs': '1' }),
			hBtn('zora-ev-more-link is-accent', esc(Ltxt('查看完整 IP →', 'View all blocked IPs →')), { 'data-ev-open-ips': '1' })
		]);
		/* space #2: collapse healthy banner to one thin line; keep full meta on drift/anomaly */
		var healExpanded = mismatch || !realipOk || fail24h > 0;
		var healTip = (mismatch ? (nftDetail || Ltxt('点击刷新防火墙规则', 'Click to sync firewall rules')) : Ltxt('点击刷新防火墙规则', 'Click to sync firewall rules')) +
			' · ' + fail24h + Ltxt(' 失败', ' Fails') + ' · ' + auto24h + Ltxt(' 自动封禁', ' Auto Ban') + ' · ' + arp24h + ' ARP · ' + (realipOk ? Ltxt('Real-IP 正常', 'Real-IP OK') : Ltxt('Real-IP 异常', 'Real-IP Warn')) +
			' · ' + Ltxt('活跃封禁 ', 'Active blocks ') + activeFmt + ' · ' + Ltxt('规则库 ', 'Feed rules ') + feedFmt + ' · ' + Ltxt('近期成功 ', 'Recent ok ') + okCnt + Ltxt(' / 失败 ', ' / failed ') + failCnt;
		var healMetaHtml = '<div class="zora-heal-meta tabular">' + fail24h + Ltxt(' 失败', ' Fails') + ' · ' + auto24h + Ltxt(' 自动封禁', ' Auto Ban') + ' · ' + arp24h + ' ARP · ' + (realipOk ? Ltxt('Real-IP 正常', 'Real-IP OK') : ('<span style="color:var(--danger);font-weight:600;">' + Ltxt('Real-IP 异常', 'Real-IP Warn') + '</span>')) + '</div>';
		var healTone = mismatch ? 'is-warn' : 'is-ok';
		var healHtml =
			'<div id="zora-sunburst-heal" class="z-banner ' + healTone + (healExpanded ? ' is-expanded' : ' is-compact') + '" role="button" tabindex="0" style="cursor:pointer;" title="' + esc(healTip) + '">' +
				'<span class="z-banner-dot" aria-hidden="true"></span>' +
				'<div class="z-banner-body">' +
					'<div class="zora-heal-row"><span class="z-banner-title zora-heal-title tabular">' + (mismatch ? (Ltxt('规则偏差 · ', 'Rule Drift · ') + ipsFmt + ' IPs') : (Ltxt('防护拦截 · ', 'Blocklist · ') + ipsFmt + ' IPs')) + '</span>' +
					'<span class="zora-heal-status ' + healTone + '">' + (mismatch ? Ltxt('需同步', 'Needs Sync') : Ltxt('已同步', 'Synced')) + '</span></div>' +
					(healExpanded ? healMetaHtml : '') + '</div></div>';

		var tabHtml = '';
		if (activeTab === 'pending') {
			tabHtml = pending.length > 0 ? hRow('zora-ir-inbox zora-ing-pending', [
				'<div class="zora-field-label zora-ir-pend-head"><span class="z-status-dot" aria-hidden="true"></span><span>' + Ltxt('陌生新设备准入收件箱', 'Unknown Device Inbox') + ' (' + pending.length + ')</span></div>',
				hRow('zora-ir-pend-list zora-ing-scroll', pending.slice(0, 50).map(function(p, idx) {
					var title = zrpc.stripEmoji(p.host) || zrpc.stripEmoji(p.vendor) || Ltxt('未知厂商终端', 'Unknown Device');
					return hRow('zora-ir-pend-row zora-ing-row', [
						'<div class="zora-ir-pend-info"><span class="zora-ir-pend-name">' + esc(title) + '</span><span class="mono zora-muted-note">' + esc((p.ip || Ltxt('无 IP', 'No IP')) + ' · ' + (p.mac || '')) + '</span></div>',
						'<div class="zora-ir-pend-acts">' + actIcoBtn(ACT_ICO_SHIELD_CHECK, 'is-ok-txt', Ltxt('信任终端', 'Trust device'), { 'data-ev-trust': idx }) + actIcoBtn(ACT_ICO_BAN, 'is-danger-txt', Ltxt('封禁终端', 'Block device'), { 'data-ev-ban': idx }) + '</div>'
					]);
				}))
			]) : ('<div class="zora-ir-clean"><span class="zora-ir-clean-ico">' + SVG_SHIELD_OK + '</span><span>' + Ltxt('当前无陌生待审终端 · ', 'No pending unknown devices · ') + (realipOk ? Ltxt('反代 Real-IP 透传正常', 'Proxy Real-IP OK') : Ltxt('反代 Real-IP 透传待修复', 'Proxy Real-IP needs check')) + '</span></div>');
		} else if (activeTab === 'attacks') {
			var maxCc = Math.max(1, countries.reduce(function(m, c) { return Math.max(m, Number(c.count || 0)); }, 0));
			var ccHtml = countries.length ? hRow('zora-ir-cc-list', countries.map(function(c) {
				var pct = Math.max(6, Math.round((Number(c.count || 0) * 100) / maxCc));
				var ccLblHtml = c.cc ? fmtCountryHtml(c.cc) : '--';
				return '<div class="zora-ir-cc-row">' + hEl('span', { 'class': 'z-tag is-mono zora-ir-cc-code' }, ccLblHtml) + '<div class="zora-app-track" style="flex:1;"><div class="zora-app-fill" style="width:' + pct + '%;background:var(--danger)"></div></div><span class="mono tabular zora-muted-note">' + Number(c.count || 0) + '</span></div>';
			})) : '<div class="zora-muted-note">' + Ltxt('近 24h 暂无公网失败登录来源地区记录', 'No failed WAN login sources in last 24h') + '</div>';
			var nowSec = Math.floor(Date.now() / 1000);
			var blocksHtml = shownBlocks.length ? hRow('zora-audit-list', shownBlocks.map(function(b) {
				var ipStr = b.ip || '', srcRaw = b.source || 'manual', isAuto = srcRaw === 'auto', sourceLabel = isAuto ? Ltxt('自动', 'Auto') : (srcRaw === 'manual' ? Ltxt('手动', 'Manual') : srcRaw);
				var expTs = Number(b.expires || 0), expHint = '';
				if (expTs > nowSec) {
					var left = Math.max(0, Math.floor(expTs - nowSec)), leftTxt = left < 60 ? '<1m' : (left < 3600 ? (Math.ceil(left / 60) + 'm') : (left < 86400 ? (Math.round(left / 3600) + 'h') : (Math.round(left / 86400) + 'd')));
					expHint = Ltxt('剩余 ' + leftTxt + ' (至 ' + fmtTime(expTs) + ')', leftTxt + ' left (until ' + fmtTime(expTs) + ')');
				}
				var bGeo = b.geo ? fmtGeoFlag(b.geo, b.cc || '') : '';
				var bGeoHtml = b.geo ? fmtGeoHtml(b.geo, b.cc || '') : '';
				var bCcHtml = b.cc ? fmtCountryHtml(b.cc) : (bGeoHtml || '--');
				var blockTip = [ipStr, bGeo || (b.cc ? fmtCountryFlag(b.cc) : ''), b.user || '', b.note || '', sourceLabel, expHint].filter(Boolean).join(' · ');
				return hRow('zora-audit-row', [
					hEl('span', { 'class': 'z-tag is-mono zora-ir-cc-badge' }, bCcHtml),
					'<span class="mono zora-audit-ip" title="' + esc(blockTip) + '">' + esc(ipStr || '-') + '</span>',
					(bGeoHtml && b.cc) ? ('<span class="zora-muted-note zora-audit-geo" title="' + esc(bGeo) + '">' + bGeoHtml + '</span>') : '',
					'<span class="zora-audit-time mono">' + fmtTime(b.ts) + '</span>',
					'<span class="z-status is-danger"><span class="z-status-dot" aria-hidden="true"></span><span>' + esc(sourceLabel) + '</span></span>',
					ipStr ? actIcoBtn(ACT_ICO_UNLOCK, 'is-ok-txt', Ltxt('解禁 IP ', 'Unblock IP ') + ipStr, { 'data-ev-unblock-ip': ipStr }) : ''
				], { title: blockTip });
			})) : '<div class="zora-muted-note">' + Ltxt('暂无近期封禁公网 IP', 'No recent WAN IP blocks') + '</div>';
			/* space #2: active/feed counts moved into the heal banner tooltip */
			tabHtml = '<div class="zora-ir-section"><div class="zora-field-label">' + Ltxt('24h 公网扫描攻击来源', '24h Attack Sources') + '</div>' + ccHtml + '</div>' +
				'<div class="zora-ir-section"><div class="zora-field-label">' + Ltxt('最近自动/手动封禁 IP', 'Recent Blocked IPs') + '</div>' + blocksHtml + '</div>' + attacksFooterHtml;
		} else {
			/* space #2: audit ok/fail counts moved into the heal banner tooltip */
			tabHtml = hRow('zora-audit-list', logs.length ? logs.map(function(e) {
					var eGeo = (e.geo || e.cc) ? fmtGeoFlag(e.geo || '', e.cc || '') : '';
					var eGeoHtml = (e.geo || e.cc) ? fmtGeoHtml(e.geo || '', e.cc || '') : '';
					var auditTip = [e.ip || '', eGeo, e.user || '', e.result || '', e.note || e.detail || e.msg || ''].filter(Boolean).join(' · ') || (e.kind || 'log');
					var evTone = securityPillCls(e.kind, e.result) || 'is-muted';
					return hRow('zora-audit-row', [
						'<span class="z-status ' + evTone + '"><span class="z-status-dot" aria-hidden="true"></span><span>' + esc(e.kind || 'log') + '</span></span>',
						'<span class="mono zora-audit-ip" title="' + esc(auditTip) + '">' + esc(e.ip || e.user || '-') + '</span>',
						eGeoHtml ? ('<span class="zora-muted-note zora-audit-geo" title="' + esc(eGeo) + '">' + eGeoHtml + '</span>') : '',
						'<span class="zora-audit-time mono">' + fmtTime(e.ts) + '</span>'
					], { title: auditTip });
				}) : '<div class="zora-empty"><div class="event-title">' + Ltxt('24h 安全防线平稳', '24h Security Nominal') + '</div><div class="event-sub" style="color:var(--ink-muted);opacity:1;">' + Ltxt('在线设备 ', 'Online ') + (d.devices_online || 0) + ' / ' + (d.devices_total || 0) + ' · ' + Ltxt('待审新设备 ', 'Pending ') + pending.length + '</div></div>') + moreLogsHtml;
		}

		stack._pending = pending;
		patchHtmlAnchored(stack, healHtml + tabHtml, ['.zora-ing-scroll']);
		stack._lastEventsSig = evSig;
	},

	updateQosCard: function() {
		var box = this.byId('zora-qos-widget-body');
		if (!box) return;
		var self = this;
		var tv = this.tagData || {}, fl = this.flowsData || {}, classes = asArr(tv.classes), rules = asArr(tv.rules), hasMarked = Array.isArray(tv.marked_flows);
		var markedFlows = hasMarked ? tv.marked_flows : asArr(fl.flows).filter(function(f) { return (f.dscp || 0) > 0; });
		var markedTotal = hasMarked ? (Number(tv.marked_total) || markedFlows.length) : markedFlows.length, topFlows = markedFlows.slice(0, 30);

		var dscpTiers = [];
		if (Array.isArray(tv.dscp)) {
			tv.dscp.forEach(function(item) {
				if (!item) return;
				var nm = String(item.name || '').toLowerCase(), cnt = Number(item.count || 0);
				if (nm && nm !== 'cs0' && Number(item.dscp) !== 0 && cnt > 0) dscpTiers.push({ name: nm.toUpperCase(), count: cnt });
			});
		} else if (tv.dscp && typeof tv.dscp === 'object') {
			Object.keys(tv.dscp).forEach(function(k) { var nm = String(k || '').toLowerCase(), cnt = Number(tv.dscp[k] || 0); if (nm && nm !== 'cs0' && cnt > 0) dscpTiers.push({ name: nm.toUpperCase(), count: cnt }); });
		}
		dscpTiers.sort(function(a, b) { return b.count - a.count; });
		var dscpStripText = dscpTiers.map(function(t) { return t.name + ' ' + t.count; }).join(' · ');
		var blkRules = asArr(this.qosRules).filter(function(r) { return r && r.action === 'block'; });
		var ifaceName = tv.iface || this.getWanDev();
		var qdiscKind = String(tv.qdisc || (classes.some(function(c) { return c && String(c.cls || '').indexOf('cake:') === 0; }) ? 'cake' : (classes.length ? 'hfsc' : 'none')));
		var diffservMode = String(tv.diffserv || '');
		var isCake = (qdiscKind === 'cake');
		var dscpAware = isCake ? (tv.dscp_aware === true || /^diffserv|^precedence/i.test(diffservMode)) : true;
		var clsById = {};
		classes.forEach(function(c) { if (c && c.cls) clsById[String(c.cls)] = c; });
		var tiers;
		if (isCake) {
			var cakeMeta = {
				'cake:voice': { dscp: 'EF/CS5', label: Ltxt('语音', 'Voice'), color: 'var(--ok)' },
				'cake:video': { dscp: 'AF41/CS4', label: Ltxt('视频', 'Video'), color: 'var(--accent)' },
				'cake:besteffort': { dscp: 'CS0', label: Ltxt('默认', 'Best Effort'), color: 'var(--ink-muted)' },
				'cake:bulk': { dscp: 'CS1/LE', label: Ltxt('后台', 'Bulk'), color: 'rgba(148, 163, 184, 0.56)' }
			};
			var dynColors = ['var(--ok)', 'var(--accent)', 'var(--warn)', 'var(--ink-muted)', 'rgba(148, 163, 184, 0.56)'];
			tiers = classes.map(function(raw, idx) {
				var cid = String(raw.cls || '');
				var meta = cakeMeta[cid] || { dscp: raw.name || cid, label: String(raw.name || cid), color: dynColors[idx % dynColors.length] };
				return Object.assign({ id: cid }, meta, { name: raw.name || meta.dscp, bytes: Number(raw.bytes || 0), packets: Number(raw.packets || 0) });
			});
		} else {
			tiers = [
				{ id: '1:11', dscp: 'EF/CS5', label: Ltxt('实时', 'Realtime'), color: 'var(--ok)' },
				{ id: '1:12', dscp: 'CS4/AF41', label: Ltxt('视频', 'Video'), color: 'var(--accent)' },
				{ id: '1:13', dscp: 'CS0', label: Ltxt('默认', 'Default'), color: 'var(--ink-muted)' },
				{ id: '1:14', dscp: 'AF11/CS2', label: Ltxt('低优', 'Low'), color: 'var(--warn)' },
				{ id: '1:15', dscp: 'CS1', label: Ltxt('后台', 'Bulk'), color: 'rgba(148, 163, 184, 0.56)' }
			].map(function(td) { var raw = clsById[td.id] || {}; return Object.assign({}, td, { name: raw.name || td.dscp, bytes: Number(raw.bytes || 0), packets: Number(raw.packets || 0) }); });
		}
		var totalBytes = tiers.reduce(function(a, t) { return a + t.bytes; }, 0), totalPkts = tiers.reduce(function(a, t) { return a + t.packets; }, 0);
		var usePkts = (totalBytes <= 0 && totalPkts > 0), totalMetric = usePkts ? totalPkts : totalBytes;

		var caps = this.capabilities || this.caps || {}, depApi = getDepApi(this);
		var qosDepObj = (caps.deps && caps.deps.qosmate) ? caps.deps.qosmate : null;
		var qosActiveCap = !!(caps.qos_active || caps.qosmate || caps.sqm);
		var qosCapSig = (qosActiveCap ? '1' : '0') + ':' + qdiscKind + ':' + diffservMode + ':' + (qosDepObj ? String(qosDepObj.status || ((qosDepObj.installed ? 'i' : '') + (qosDepObj.running ? 'r' : ''))) : '');
		var qosSig = [
			zi18n.getLang(), qosCapSig, ifaceName, markedFlows.length, markedTotal, dscpStripText,
			classes.map(function(c) { return [c.cls || '', c.name || '', Number(c.bytes || 0), Number(c.packets || 0)].join('\x1f'); }).join('\x1e'),
			topFlows.map(function(f) { return [f.dscp_name || f.dscp || '', f.dst || '', f.dport != null ? f.dport : '', f.domain || '', f.geo || '', f.cc || '', f.src || '', f.proto || f.network || '', Number(f.bytes || 0)].join('\x1f'); }).join('\x1e'),
			rules.length + ':' + rules.slice(0, 8).map(function(r) { return [r.cls || '', r.tag || '', Number(r.packets || 0), Number(r.bytes || 0)].join('\x1f'); }).join('\x1e'),
			blkRules.length + ':' + blkRules.slice(0, 8).map(function(r) { var sObj = parseSchedule(r.schedule, r.schedule_str); return [r.app || '', r.ip || '', r.active_now !== false ? 1 : 0, sObj ? (fmtScheduleDays(sObj.days) + '@' + fmtScheduleRange(sObj)) : ''].join('\x1f'); }).join('\x1e')
		].join('\x1d');
		if (box._lastQosSig === qosSig && box.firstElementChild) return;

		var noQosBodyHtml = (!qosActiveCap && depApi && typeof depApi.renderDepGuideHtml === 'function')
			? (depApi.renderDepGuideHtml('qosmate', caps, { compact: true }) || ('<div class="zora-muted-note">' + Ltxt('未检测到带宽队列', 'No traffic queues detected') + '</div>'))
			: ('<div class="zora-muted-note">' + Ltxt('未检测到带宽队列', 'No traffic queues detected') + '</div>');
		var queueMeta = ifaceName + (isCake ? (' · CAKE ' + (diffservMode || 'diffserv')) : '') + (totalBytes > 0 ? (' · ' + fmtBytesCompact(totalBytes)) : '');
		var cakeWarnHtml = (isCake && !dscpAware)
			? ('<div class="z-banner is-warn" style="margin-top:6px;padding:7px 10px;font-size:var(--fs-xs);"><span class="z-banner-dot" aria-hidden="true"></span><div class="z-banner-body">' + esc(Ltxt('当前 CAKE 为 besteffort 模式，会忽略 DSCP 标签；切换为 layer_cake.qos（diffserv）后生效', 'CAKE is in besteffort mode and ignores DSCP tags; switch to layer_cake.qos (diffserv)')) + '</div></div>')
			: '';
		var barAria = isCake
			? ('CAKE ' + (diffservMode || 'diffserv') + ' traffic share')
			: Ltxt('HFSC 五级队列流量占比', 'HFSC 5-tier traffic share');
		var barSectionHtml = classes.length ? hRow('zora-qos-bar-wrap', [
			'<div class="zora-qos-sec-head"><span class="zora-qos-sec-title">' + Ltxt('带宽分级', 'Traffic Tiers') + '</span><span class="zora-qos-sec-meta">' + esc(queueMeta) + '</span></div>',
			'<div class="zora-qos-stack-bar" role="img" aria-label="' + esc(barAria) + '">' + (totalMetric > 0 ? tiers.filter(function(t) { return (usePkts ? t.packets : t.bytes) > 0; }).map(function(t) {
				var val = usePkts ? t.packets : t.bytes, share = (val * 100) / totalMetric, shareDisp = share < 1 ? '<1%' : (Math.round(share) + '%');
				return '<div class="zora-qos-stack-seg" style="flex:' + share.toFixed(3) + ' 0 auto;background:' + t.color + ';" title="' + esc(t.label + ' (' + t.dscp + ' · ' + t.id + ') · ' + fmtBytes(t.bytes) + (t.packets > 0 ? (' · ' + t.packets + ' pkts') : '') + ' (' + shareDisp + ')') + '"></div>';
			}).join('') : '') + '</div>',
			hRow('zora-qos-legend', tiers.map(function(t) {
				var val = usePkts ? t.packets : t.bytes, share = totalMetric > 0 ? ((val * 100) / totalMetric) : 0, shareDisp = val <= 0 ? '0%' : (share < 1 ? '<1%' : (Math.round(share) + '%'));
				var compactVal = t.bytes > 0 ? (fmtBytesCompact(t.bytes) + (share >= 1 ? (' ' + Math.round(share) + '%') : '')) : (t.packets > 0 ? (t.packets + 'p') : '0B');
				var tip = t.label + ' (' + t.dscp + ' · ' + t.id + ') · ' + fmtBytes(t.bytes) + (t.packets > 0 ? (' · ' + t.packets + ' pkts') : '') + ' (' + shareDisp + ')';
				return '<span class="zora-qos-leg-item' + (val <= 0 ? ' is-empty' : '') + '" title="' + esc(tip) + '"><span class="zora-qos-tier-dot" style="background:' + t.color + '"></span><span class="zora-qos-leg-lbl">' + esc(t.label) + '</span><span class="zora-qos-leg-val">' + esc(compactVal) + '</span></span>';
			})),
			cakeWarnHtml
		]) : ('<div class="zora-qos-bar-wrap"><div class="zora-qos-sec-head"><span class="zora-qos-sec-title">' + Ltxt('带宽分级', 'Traffic Tiers') + '</span><span class="zora-qos-sec-meta">' + esc(ifaceName + (rules.length ? (' · ' + rules.length + (zi18n.isEn() ? ' tags' : ' 条打标')) : '')) + '</span></div>' + noQosBodyHtml + '</div>');

		var prevFlowsEl = box.querySelector('.zora-qos-flows-wrap'), prevFlowsScroll = prevFlowsEl ? prevFlowsEl.scrollTop : 0;
		/* Guard mid-close slow-poll race: treat an actively closing <details> as closed before repainting */
		box.querySelectorAll('details[data-qos-fold]').forEach(function(det) {
			var k = det.getAttribute('data-qos-fold');
			if (!k) return;
			self._qosFoldOpen = self._qosFoldOpen || {};
			self._qosFoldOpen[k] = !!(det.open && !det.classList.contains('is-closing') && det._zoraDetState !== 'closing');
		});
		var flowsHtml = hRow('zora-qos-flows-wrap', [
			/* space #12: compact default-collapsed direct rules & app blocks sit above marked flows for quick glance */
			rules.length ? ('<details class="zora-qos-fold" data-qos-fold="rules"' + (self._qosFoldOpen && self._qosFoldOpen.rules ? ' open' : '') + '><summary class="zora-qos-sec-head zora-qos-fold-sum"><span class="zora-qos-sec-title">' + Ltxt('直连规则', 'Direct Rules') + '</span><span class="zora-qos-sec-meta"><span>' + rules.length + '</span><span class="zora-qos-fold-chev" aria-hidden="true">▸</span></span></summary>' +
				hRow('zora-audit-list zora-qos-fold-body', rules.slice(0, 8).map(function(r) {
					return '<div class="zora-audit-row">' + hBadge(String(r.cls || '-').toUpperCase(), dscpPillCls(r.cls) + ' mono') + '<span class="mono zora-audit-ip">' + esc(r.tag || '-') + '</span><span class="zora-muted-note mono tabular">' + Number(r.packets || 0) + ' pkts · ' + fmtBytes(r.bytes || 0) + '</span></div>';
				})) + '</details>') : '',
			blkRules.length ? ('<details class="zora-qos-fold" data-qos-fold="blocks"' + (self._qosFoldOpen && self._qosFoldOpen.blocks ? ' open' : '') + '><summary class="zora-qos-sec-head zora-qos-fold-sum"><span class="zora-qos-sec-title">' + Ltxt('应用封禁', 'App Blocks') + '</span><span class="zora-qos-sec-meta"><span>' + blkRules.length + '</span><span class="zora-qos-fold-chev" aria-hidden="true">▸</span></span></summary>' +
				hRow('zora-audit-list zora-qos-fold-body', blkRules.slice(0, 8).map(function(r) {
					var sObj = parseSchedule(r.schedule, r.schedule_str), actNow = r.active_now !== false;
					var target = (formatAppName(r.app) || r.app || Ltxt('整机', 'Device')) + (r.ip ? (' · ' + r.ip) : '');
					var stPill = sObj
						? ('<span class="z-status ' + (actNow ? 'is-danger' : 'is-warn') + ' tabular"><span class="z-status-dot" aria-hidden="true"></span><span>' + esc(T(actNow ? 'da.sched_blocking' : 'da.sched_waiting')) + '</span></span>')
						: '<span class="badge-pill is-danger mono">BLOCK</span>';
					var schedPill = sObj ? ('<span class="z-tag is-mono" title="' + esc(fmtScheduleDays(sObj.days)) + '">' + SVG_CLOCK + '<span>' + esc(fmtScheduleRange(sObj)) + '</span></span>') : ('<span class="z-tag">' + esc(T('da.sched_always')) + '</span>');
					return '<div class="zora-audit-row">' + stPill + (r.app ? zicons.appBadgeHTML(r.app, '', 18, 'is-micro') : '') + '<span class="mono zora-audit-ip">' + esc(target) + '</span>' + schedPill + '</div>';
				})) + '</details>') : '',
			'<div class="zora-qos-sec-head"><span class="zora-qos-sec-title">' + Ltxt('标记流量', 'Marked Flows') + '</span><span class="zora-qos-sec-meta">' + topFlows.length + ' / ' + markedTotal + '</span></div>',
			/* space #12: DSCP counts are already shown in the traffic-tier legend above */
			topFlows.length ? hRow('zora-qos-flow-list', topFlows.map(function(f) {
				var dscpName = String(f.dscp_name || (typeof f.dscp === 'string' ? f.dscp : '') || 'cs0').toUpperCase();
				var dstHost = String(f.dst || ''), dport = (f.dport !== undefined && f.dport !== null && String(f.dport) !== '') ? String(f.dport) : '', dstLabel = dstHost + (dport ? ':' + dport : '');
				var fDom = (f.domain && String(f.domain).trim()) ? String(f.domain).trim() : '', target = fDom ? (dport ? (fDom + ':' + dport) : fDom) : (dstLabel || String(f.src || '-'));
				var fGeoRaw = (f.geo && String(f.geo).trim()) ? String(f.geo).trim() : '';
				var fCc = (f.cc && String(f.cc).trim()) ? String(f.cc).trim() : '';
				var fGeo = (fGeoRaw || fCc) ? fmtGeoFlag(fGeoRaw, fCc) : '';
				var fGeoHtml = (fGeoRaw || fCc) ? fmtGeoHtml(fGeoRaw, fCc) : '';
				var proto = String(f.proto || f.network || '').toUpperCase(), rowTitle = (proto ? proto + ' ' : '') + String(f.src || '') + ' → ' + dstLabel + (fDom ? (' (' + fDom + ')') : '') + (fGeo ? (' · ' + fGeo) : '');
				return hRow('zora-audit-row', [
					hBadge(dscpName, dscpPillCls(dscpName) + ' mono'),
					'<span class="mono zora-qos-flow-target">' + esc(target) + '</span>',
					fGeoHtml ? ('<span class="zora-muted-note" style="font-size:var(--fs-xs);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:110px;min-width:0;">' + fGeoHtml + '</span>') : '',
					'<span class="zora-qos-flow-bytes mono tabular">' + esc(fmtBytesCompact(f.bytes || 0)) + '</span>'
				], { title: rowTitle });
			})) : '<div class="zora-muted-note">' + Ltxt('当前无活跃高优标记流', 'No active DSCP-marked flows') + '</div>'
		]);

		patchHtmlAnchored(box, barSectionHtml + flowsHtml, ['.zora-qos-flows-wrap']); box._lastQosSig = qosSig;
		if (depApi && typeof depApi.bindDepGuideActions === 'function') depApi.bindDepGuideActions(box);
		box.querySelectorAll('details[data-qos-fold]').forEach(function(det) {
			det.addEventListener('toggle', function() {
				self._qosFoldOpen = self._qosFoldOpen || {};
				self._qosFoldOpen[det.getAttribute('data-qos-fold')] = !!(det.open && !det.classList.contains('is-closing') && det._zoraDetState !== 'closing');
				if (window.ZoraShell && window.ZoraShell.syncScrollFades) window.ZoraShell.syncScrollFades(box);
			});
		});
		if (prevFlowsScroll > 0) { var nextFlowsEl = box.querySelector('.zora-qos-flows-wrap'); if (nextFlowsEl) nextFlowsEl.scrollTop = prevFlowsScroll; }
		if (window.ZoraShell && window.ZoraShell.syncScrollFades) window.ZoraShell.syncScrollFades(box);
	},

	rebuildDevInvIndex: function() {
		var byMac = {}, byIp = {};
		asArr(this.devInv).forEach(function(x) { if (!x) return; if (x.mac) byMac[String(x.mac).toLowerCase()] = x; if (x.ip) byIp[x.ip] = x; });
		this.devInvByMac = byMac; this.devInvByIp = byIp;
	},

	devInfoFor: function(d) {
		var src = (d && typeof d === 'object') ? d : {}, macL = src.mac ? String(src.mac).toLowerCase() : '';
		var inv = (macL && this.devInvByMac && this.devInvByMac[macL]) || (src.ip && this.devInvByIp && this.devInvByIp[src.ip]) || null;
		return {
			name: src.name || (inv && inv.host) || src.host || src.rawHost || '', host: src.host || src.rawHost || (inv && inv.host) || '',
			vendor: src.vendor || (inv && inv.vendor) || '', device_type: (inv && inv.device_type) || src.device_type || '',
			icon: (inv && inv.icon != null) ? inv.icon : (src.icon || ''), mac: src.mac || (inv && inv.mac) || '', ip: src.ip || (inv && inv.ip) || '',
			ingress: src.ingress || (inv && inv.ingress) || '', ingress_tag: src.ingress_tag || (inv && inv.ingress_tag) || ''
		};
	},

	closeRangePopover: function(alsoCloseScrim) {
		var pop = dom.byId('zora-range-popover');
		if (pop) dismissDynamicOverlay(pop);
		if (alsoCloseScrim) { var scrim = dom.byId('zora-scrim'); if (scrim) scrim.classList.remove('is-open'); document.body.classList.remove('zora-overlay-lock'); }
	},

	toggleRangePopover: function(anchor) {
		var existing = dom.byId('zora-range-popover'), self = this;
		if (existing) { if (window.ZoraShell) window.ZoraShell.closeOverlays(); else this.closeRangePopover(true); return; }
		if (window.ZoraShell) window.ZoraShell.closeOverlays();
		var overlays = dom.byId('zora-overlays-root') || document.body;
		overlays.querySelectorAll('.zora-range-popover[data-zora-closing="1"]').forEach(function(el) { if (el.parentNode) el.parentNode.removeChild(el); });
		var pop = E('div', { 'id': 'zora-range-popover', 'class': 'glass-popover zora-range-popover glass-overlay-panel', 'role': 'dialog', 'aria-modal': 'true', 'aria-label': Ltxt('选择时间范围', 'Select Time Range') });
		var parseKey = function(hk) {
			var m = String(hk || '').match(/^(\d{4}-\d{2}-\d{2})(?:\s+(\d{2}))?/);
			return m ? { ymd: m[1], hr: m[2] != null ? Number(m[2]) : null } : { ymd: '', hr: null };
		};
		var nowDt = new Date(), sP = parseKey(this.customStart), eP = parseKey(this.customEnd);
		var activeDays = {};
		asArr(this.trafficTrend && this.trafficTrend.daily).forEach(function(pt) {
			if (pt && pt.day && ((Number(pt.dd) || 0) + (Number(pt.du) || 0) + (Number(pt.pd) || 0) + (Number(pt.pu) || 0)) > 0) activeDays[String(pt.day).slice(0, 10)] = true;
		});
		pop.innerHTML =
			'<div class="sheet-grabber" aria-hidden="true"></div>' +
			'<div class="zora-range-pop-head"><div><div class="zora-range-pop-title">' + esc(Ltxt('时间范围选择', 'Time Range')) + '</div><div class="zora-overlay-sub">' + esc(Ltxt('终端排行与流量趋势同步联动', 'Syncs client rankings and history')) + '</div></div>' + hBtn('btn-ghost is-sm', esc(T('common.close')), { id: 'zora-range-pop-close' }) + '</div>' +
			'<div id="zora-range-cal-host"></div>';
		var scrim = dom.byId('zora-scrim'), closePop = function() { if (window.ZoraShell) window.ZoraShell.closeOverlays(); else self.closeRangePopover(true); };
		if (scrim) scrim.classList.add('is-open');
		document.body.classList.add('zora-overlay-lock');
		overlays.appendChild(pop);
		var curRange = this.trafficRange || 'today';
		var initStartYmd, initEndYmd, initStartHr = 0, initEndHr = nowDt.getHours();
		if (curRange === 'custom' && sP.ymd && eP.ymd) {
			initStartYmd = sP.ymd; initEndYmd = eP.ymd;
			initStartHr = sP.hr != null ? sP.hr : 0; initEndHr = eP.hr != null ? eP.hr : nowDt.getHours();
		} else if (curRange === 'yesterday') {
			var yDt = new Date(nowDt.getFullYear(), nowDt.getMonth(), nowDt.getDate() - 1);
			initStartYmd = zui.fmtYmd(yDt); initEndYmd = initStartYmd; initEndHr = 23;
		} else if (curRange === 'this_week') {
			var monOff = (nowDt.getDay() + 6) % 7;
			initStartYmd = zui.fmtYmd(new Date(nowDt.getFullYear(), nowDt.getMonth(), nowDt.getDate() - monOff));
			initEndYmd = zui.fmtYmd(nowDt);
		} else if (curRange === 'this_month') {
			initStartYmd = zui.fmtYmd(new Date(nowDt.getFullYear(), nowDt.getMonth(), 1));
			initEndYmd = zui.fmtYmd(nowDt);
		} else {
			initStartYmd = zui.fmtYmd(nowDt); initEndYmd = initStartYmd;
		}
		zui.mountRangeCalendar(pop.querySelector('#zora-range-cal-host'), {
			activePreset: curRange,
			startDate: initStartYmd,
			endDate: initEndYmd,
			startHour: initStartHr,
			endHour: initEndHr,
			activeDays: activeDays,
			showHours: true,
			applyLabel: T('range.apply'),
			onPreset: function(k) { closePop(); self.applyTrafficRange(k); },
			onApply: function(res) { closePop(); self.applyTrafficRange('custom', res.startKey, res.endKey); }
		});
		positionAnchoredPopover(pop, anchor, 468, 390);
		if (window.ZoraShell && window.ZoraShell.bindSheetSwipe) window.ZoraShell.bindSheetSwipe(pop, closePop);
		void pop.offsetWidth; pop.classList.add('is-open');
		pop.querySelector('#zora-range-pop-close').addEventListener('click', closePop);
	},

	toggleServicesPopover: function(anchor) {
		var existing = dom.byId('zora-svc-popover');
		var closeSvc = function(el) {
			if (window.ZoraShell) window.ZoraShell.closeOverlays();
			else { dismissDynamicOverlay(el); var sEl = dom.byId('zora-scrim'); if (sEl) sEl.classList.remove('is-open'); document.body.classList.remove('zora-overlay-lock'); }
		};
		if (existing) { closeSvc(existing); return; }
		if (window.ZoraShell) window.ZoraShell.closeOverlays();
		var overlays = dom.byId('zora-overlays-root') || document.body;
		overlays.querySelectorAll('[data-zora-popover="svc"][data-zora-closing="1"]').forEach(function(el) { if (el.parentNode) el.parentNode.removeChild(el); });
		var svcs = asArr(this.health && this.health.services);
		var pop = E('div', { 'id': 'zora-svc-popover', 'class': 'glass-popover glass-overlay-panel', 'data-zora-popover': 'svc' });
		pop.innerHTML =
			'<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;"><div><div class="zora-pop-title">' + esc(Ltxt('路由器服务状态', 'Router Services')) + '</div><div class="zora-overlay-sub">' + esc(Ltxt('来自 Zora 内核服务健康检查', 'Zora kernel service probes')) + '</div></div>' + hBtn('btn-ghost is-sm', esc(T('common.close')), { id: 'zora-svc-pop-close' }) + '</div>' +
			hRow('switch-list', svcs.length ? svcs.map(function(s) {
				var isOptUninst = !s.ok && (s.state === 'not_installed' || s.installed === false) && s.optional !== false;
				var badgeTxt = s.ok ? Ltxt('运行中', 'Running') : (isOptUninst ? Ltxt('未安装', 'Not installed') : Ltxt('已停止', 'Stopped'));
				var badgeCls = s.ok ? 'is-ok' : (isOptUninst ? 'is-muted' : 'is-danger');
				var desc = isOptUninst ? (s.detail || Ltxt('可选插件，未安装', 'Optional plugin not installed')) : (s.detail || '');
				return '<div class="switch-row"><div class="switch-info"><span class="switch-title">' + esc(s.label || s.id) + '</span><span class="switch-desc mono">' + esc(desc) + '</span></div><span class="z-status ' + badgeCls + '"><span class="z-status-dot" aria-hidden="true"></span><span>' + esc(badgeTxt) + '</span></span></div>';
			}) : hEmpty(Ltxt('无服务数据', 'No service data')));
		var scrim = dom.byId('zora-scrim');
		if (scrim) scrim.classList.add('is-open');
		document.body.classList.add('zora-overlay-lock');
		overlays.appendChild(pop); positionAnchoredPopover(pop, anchor, 340, 320);
		void pop.offsetWidth; pop.classList.add('is-open');
		pop.querySelector('#zora-svc-pop-close').addEventListener('click', function() { closeSvc(pop); });
	},

	handleSync: function(btn) {
		var self = this;
		if (btn) btn.disabled = true;
		toast(Ltxt('正在刷新防火墙规则…', 'Syncing firewall rules…'));
		return zrpc.callSync().then(function() {
			toast(Ltxt('防火墙规则已刷新同步', 'Firewall rules synced'), 'ok');
			return Promise.all([self.fetchAllDashboardData(true), safeCall(zrpc.callSelfCheck())]);
		}).then(function(res) { self.selfcheck = res[1] || {}; self.updateAllWidgets(true); })
			.catch(function(err) { toast(Ltxt('刷新失败: ', 'Sync failed: ') + (err.message || ''), 'danger'); })
			.finally(function() { if (btn) btn.disabled = false; });
	},

	handleOrbStunProbe: function() {
		var self = this;
		if (this._orbStunBusy) return;
		this._orbStunBusy = true; this.updateOrbCard();
		return zrpc.callStunCheck().then(function(res) {
			if (!res || res.success === false) throw new Error((res && res.error) || Ltxt('STUN 探测失败', 'STUN probe failed'));
			self._orbStun = res;
			if (self.health && self.health.gateway) self.health.gateway.stun = res;
			if (res.fullcone) toast(Ltxt('NAT 类型：Fullcone (NAT1)', 'NAT Type: Fullcone (NAT1)'), 'ok');
			else if (res.ok) toast(Ltxt('NAT 类型：Symmetric (' + (res.unique_ports || 0) + ' 端口)', 'NAT Type: Symmetric (' + (res.unique_ports || 0) + ' ports)'), 'warn');
			else toast(Ltxt('NAT 探测失败或无明确结论', 'NAT probe inconclusive'), 'warn');
		}).catch(function(err) {
			self._orbStun = { ok: false, fullcone: false, error: (err && err.message) || '' };
			toast(Ltxt('STUN 探测失败: ', 'STUN probe failed: ') + ((err && err.message) || ''), 'danger');
		}).finally(function() { self._orbStunBusy = false; self.updateOrbCard(); });
	},

	handleToggleIpv6: function(btn) {
		var self = this, next = !(this.dash && this.dash.ipv6_on);
		if (btn) btn.disabled = true;
		return zrpc.callIpv6Set(next ? '1' : '0').then(function(res) {
			if (res && res.success === false) throw new Error(res.error || 'Failed');
			toast(next ? Ltxt('IPv6 双栈已开启', 'IPv6 enabled') : Ltxt('IPv6 已关闭（纯 IPv4 模式）', 'IPv6 disabled (IPv4 only)'), 'ok');
			return self.fetchAllDashboardData(true);
		}).then(function() { self.updateAllWidgets(); })
			.catch(function(err) { toast(Ltxt('IPv6 切换失败: ', 'IPv6 toggle failed: ') + (err.message || ''), 'danger'); })
			.finally(function() { if (btn) btn.disabled = false; });
	},

	handleTogglePanic: function(btn) {
		var self = this, next = !(this.dash && this.dash.panic_on);
		if (btn) btn.disabled = true;
		return zrpc.callPanic(next ? '1' : '0').then(function(res) {
			if (res && res.success === false) throw new Error(res.error || 'Failed');
			toast(next ? Ltxt('陌生设备隔离已开启 (' + (res.blocked || 0) + ' 台)', 'Lockdown enabled (' + (res.blocked || 0) + ' blocked)') : Ltxt('已解除陌生设备隔离', 'Lockdown disabled'), next ? 'warn' : 'ok');
			return self.fetchAllDashboardData(true);
		}).then(function() { self.updateAllWidgets(); })
			.catch(function(err) { toast(Ltxt('隔离操作失败: ', 'Lockdown failed: ') + (err.message || ''), 'danger'); })
			.finally(function() { if (btn) btn.disabled = false; });
	},

	handleToggleAdblock: function(btn, silentUndo, forceEnable) {
		var self = this;
		if (this.dash && this.dash.adblock_feature === false) return;
		var currentlyBypassed = !!(this.dash && this.dash.adblock_enabled === false);
		var nextEnable = (typeof forceEnable === 'boolean') ? forceEnable : currentlyBypassed;
		if (btn) btn.disabled = true;
		return zrpc.callDomainToggle(nextEnable ? '1' : '0').then(function(res) {
			if (res && res.success === false) throw new Error(res.error || 'Failed');
			if (self.dash) self.dash.adblock_enabled = nextEnable;
			var toastOpts = silentUndo ? null : {
				actionLabel: Ltxt('撤销', 'Undo'),
				onAction: function() { return self.handleToggleAdblock(null, true, !nextEnable); }
			};
			toast(nextEnable ? Ltxt('已关闭广告放行，DNS 广告防护已恢复', 'DNS Adblock resumed') : Ltxt('已开启广告放行（DNS 防护将保持停用，再次点击恢复）', 'Ads allowed (DNS Adblock off until toggled)'), nextEnable ? 'ok' : 'warn', toastOpts);
			return self.fetchAllDashboardData(true);
		}).then(function() { self.updateAllWidgets(); })
			.catch(function(err) { toast(Ltxt('广告放行切换失败: ', 'Adblock toggle failed: ') + (err.message || ''), 'danger'); })
			.finally(function() { if (btn && !(self.dash && self.dash.adblock_feature === false)) btn.disabled = false; });
	},

	destroy: function() {
		if (this._teardown) { this._teardown(); this._teardown = null; }
	},

	bindEvents: function() {
		if (this._boundWindowEvents) return;
		this._boundWindowEvents = true;
		var self = this;
		if (window.ZoraShell && typeof window.ZoraShell.registerCommandProvider === 'function') {
			window.ZoraShell.registerCommandProvider('overview', function() {
				var out = [], gAct = Ltxt('网关快捷操作', 'Gateway Quick Actions'), gDev = Ltxt('局域网终端', 'LAN Clients');
				var abBypassed = !!(self.dash && self.dash.adblock_enabled === false);
				if (!(self.dash && self.dash.adblock_feature === false)) {
					out.push({ id: 'gw:adblock', icon: 'shield', group: gAct, title: abBypassed ? Ltxt('恢复 DNS 广告防护', 'Resume DNS Adblock') : Ltxt('开启广告放行（停用 DNS 拦截）', 'Allow Ads (Disable DNS Adblock)'), kbd: 'DNS', search: 'adblock adguard ads dns allow bypass 广告 放行 拦截 屏蔽', run: function() { self.handleToggleAdblock(dom.byId('zora-act-adblock')); } });
				}
				out.push({ id: 'gw:ipv6', icon: 'action', group: gAct, title: (self.dash && self.dash.ipv6_on) ? Ltxt('关闭 IPv6 双栈（切换纯 IPv4）', 'Disable IPv6 (IPv4 Only)') : Ltxt('开启 IPv6 双栈', 'Enable IPv6 Dual-Stack'), kbd: 'IPv6', search: 'ipv6 ipv4 dual stack network toggle 双栈 开关 网络', run: function() { self.handleToggleIpv6(dom.byId('zora-act-ipv6')); } });
				if (self.zwidgets && typeof self.zwidgets.openSplitDrawer === 'function') {
					out.push({ id: 'gw:splitip', icon: 'action', group: gAct, title: Ltxt('打开出口分流自检 (国内 / 海外 / ASN)', 'Open Split-Routing IP Check'), kbd: 'IP', search: 'split ip asn skk proxy check 分流 自检 出口 延迟', run: function() { self.zwidgets.openSplitDrawer(); } });
				}
				out.push({ id: 'gw:sync', icon: 'shield', group: gAct, title: Ltxt('刷新并校验防火墙规则', 'Re-sync Firewall Rules'), kbd: 'Sync', search: 'sync firewall nft rules 刷新 规则 对账 防火墙', run: function() { self.handleSync(dom.byId('zora-act-sync')); } });
				out.push({ id: 'gw:panic', icon: 'shield', group: gAct, title: (self.dash && self.dash.panic_on) ? Ltxt('解除陌生设备隔离', 'Disable Lockdown') : Ltxt('开启陌生设备隔离', 'Enable Lockdown'), kbd: 'Guard', search: 'panic lockdown stranger block 陌生 隔离 封禁', run: function() { self.handleTogglePanic(dom.byId('zora-act-panic')); } });
				var seen = {};
				asArr(self.devInv).forEach(function(d) {
					var mac = String(d.mac || '').toLowerCase(), ip = String(d.ip || '');
					var key = mac || ip; if (!key || seen[key]) return; seen[key] = true;
					var nm = zrpc.stripEmoji(d.alias || d.name || d.host || d.vendor || '') || ip || mac;
					var srch = [d.alias, d.name, d.host, nm, ip, mac, d.vendor, d.device_type, d.ingress].filter(Boolean).join(' ').toLowerCase();
					out.push({
						id: 'dev:' + key, icon: 'device', iconHtml: zicons.deviceBadgeHTML(d, 18, 'is-micro'), group: gDev,
						title: nm, kbd: ip || mac, search: srch,
						run: function() { self.openInspector(ip, mac, false, d); }
					});
				});
				return out;
			});
		}
		if (this._evAbort) { try { this._evAbort.abort(); } catch (e) {} }
		this._evAbort = (typeof AbortController === 'function') ? new AbortController() : null;
		var evSig = this._evAbort ? { signal: this._evAbort.signal } : undefined;
		var evCapSig = this._evAbort ? { capture: true, signal: this._evAbort.signal } : true;
		var teardown = function() {
			if (window.ZoraShell && typeof window.ZoraShell.registerCommandProvider === 'function') window.ZoraShell.registerCommandProvider('overview', null);
			if (self._evAbort) { try { self._evAbort.abort(); } catch (e) {} self._evAbort = null; }
			self._boundWindowEvents = false;
			self._onPollChanged = null;
			self._onSlowPollChanged = null;
			self._onTimeSlice = null;
			self._onOpenSettings = null;
			self._onVisibilityChange = null;
			self._onWindowFocus = null;
			self._onDepReprobeClick = null;
			self._onBeforeUnload = null;
			self.stopUptimeTicker(); self.disconnectCardObserver(); cancelAllTweens(self._tweens);
			if (self.zwidgets && typeof self.zwidgets.destroy === 'function') self.zwidgets.destroy();
			if (self.zlivechart && self.zlivechart.destroy) self.zlivechart.destroy();
			if (self.zproxymap && self.zproxymap.destroy) self.zproxymap.destroy();
			if (self.settingsCtrl && typeof self.settingsCtrl.destroy === 'function') self.settingsCtrl.destroy();
		};
		this._teardown = teardown;
		this._onTimeSlice = function(ev) {
			var d = (ev && ev.detail) || {}, ts = Number(d.ts);
			if (!isFinite(ts) || ts <= 0) return;
			var winSec = (d && Number(d.windowSec) > 0) ? Number(d.windowSec) : 30;
			self.openTimeSliceDrawer(ts, d.source || '', winSec);
		};
		window.addEventListener('zora:time-slice', this._onTimeSlice, evSig);
		this._onOpenSettings = function(ev) {
			if (self.surface === 'settings') return;
			var d = (ev && ev.detail) || {};
			var sec = zsettings.normalizeSection(d.section || d.tab || 'feeds');
			if (d.focus) window.__zoraPendingSettingsFocus = String(d.focus);
			if (d.anchor) window._zoraSettingsAnchor = (typeof d.anchor === 'string') ? { id: d.anchor } : d.anchor;
			if (window.ZoraShell && typeof window.ZoraShell.closeOverlays === 'function') window.ZoraShell.closeOverlays();
			else {
				self.closeInspector(true); self.closeTrendDrawer(true); self.closeWidgetDrawer(true); self.closeTimeSliceDrawer(true); self.closeRangePopover(true);
				if (self.zwidgets) self.zwidgets.closeAllOverlays(true);
				if (self.zproxymap) self.zproxymap.closeOverlays(true);
			}
			self.switchSurface('settings', false, sec);
		};
		window.addEventListener('zora:open-settings', this._onOpenSettings, evSig);
		var focusWidgetById = function(wid, title) {
			var id = String(wid || '').trim();
			if (!id) return;
			if (self.surface !== 'dashboard') self.switchSurface('dashboard', false);
			var scrollAndFlash = function(el) {
				if (!el) return;
				var behavior = dom.prefersReducedMotion() ? 'auto' : 'smooth';
				try { el.scrollIntoView({ behavior: behavior, block: 'center' }); } catch (e) { try { el.scrollIntoView(); } catch (e2) {} }
				el.classList.remove('zora-anchor-flash');
				void el.offsetWidth;
				el.classList.add('zora-anchor-flash');
				setTimeout(function() { el.classList.remove('zora-anchor-flash'); }, 1800);
			};
			var locate = function() {
				var safeId = id.replace(/"/g, '\\"');
				var card = (self.gridEl && self.gridEl.querySelector('[data-widget-id="' + safeId + '"]')) ||
					(document && document.querySelector && document.querySelector('[data-widget-id="' + safeId + '"]'));
				if (card) { scrollAndFlash(card); return; }
				var meta = zrpc.getWidgetMeta ? zrpc.getWidgetMeta(id) : null;
				var label = String(title || (meta && meta.title) || id);
				toast(Ltxt('卡片「' + label + '」当前已隐藏', 'Card "' + label + '" is currently hidden'), 'info', {
					actionLabel: Ltxt('启用并显示', 'Enable & Show'),
					onAction: function() {
						if (typeof self.toggleWidgetVisibility === 'function') {
							self.toggleWidgetVisibility(id, true, true);
							requestAnimationFrame(function() {
								var shown = (self.gridEl && self.gridEl.querySelector('[data-widget-id="' + safeId + '"]')) ||
									(document && document.querySelector && document.querySelector('[data-widget-id="' + safeId + '"]'));
								if (shown) scrollAndFlash(shown);
							});
						}
					}
				});
			};
			if (typeof requestAnimationFrame === 'function') requestAnimationFrame(locate);
			else locate();
		};
		window.addEventListener('zora:focus-widget', function(ev) {
			var d = (ev && ev.detail) || {};
			focusWidgetById(d.id, d.title);
		}, evSig);
		try {
			var pendingWidget = sessionStorage.getItem('zora_pending_widget');
			if (pendingWidget) {
				sessionStorage.removeItem('zora_pending_widget');
				setTimeout(function() { focusWidgetById(pendingWidget, ''); }, 60);
			}
		} catch (e) {}
		window.addEventListener('zora:navigate', function(ev) {
			if (!ev || !ev.detail) return;
			var sub = String(ev.detail.sub || '');
			if (sub === 'settings') {
				var targetSec = self.settingsSection || 'appearance';
				self.switchSurface('settings', false, targetSec, true);
				self.syncUrlHash(false);
				return;
			}
			var r = parseRoute(sub);
			self.switchSurface(r.surface, r.edit, r.section, true);
		}, evSig);
		window.addEventListener('zora:toggle-bento-edit', function() { if (self.surface !== 'dashboard') self.switchSurface('dashboard', true, 'appearance', false); else self.setEditMode(!self.editMode); }, evSig);
		var onRouteSync = function() { var r = parseRoute(window.location.hash); self.switchSurface(r.surface, r.edit, r.section, true); };
		window.addEventListener('hashchange', onRouteSync, evSig);
		window.addEventListener('popstate', onRouteSync, evSig);
		window.addEventListener('zora:overlays-close', function() {
			self.closeInspector(false); self.closeTrendDrawer(false); self.closeWidgetDrawer(false); self.closeTimeSliceDrawer(false); self.closeRangePopover(false);
			if (self.zwidgets) self.zwidgets.closeAllOverlays(false);
			if (self.zproxymap) self.zproxymap.closeOverlays(false);
		}, evSig);
		document.addEventListener('keydown', function(ev) {
			if (!ev || ev.key !== 'Escape') return;
			var cmd = dom.byId('zora-cmd-palette'); if (cmd && !cmd.hidden) return;
			var picker = dom.byId('zora-icon-picker'); if (picker && !picker.hidden) return;
			var clsModal = dom.byId('zora-classify-modal');
			if (clsModal && clsModal.classList.contains('is-open') && self.zwidgets && self.zwidgets._classifyKeepInspector) {
				var clsList = dom.byId('zora-cls-app-list'); if (clsList && !clsList.hidden) return;
				ev.preventDefault(); ev.stopImmediatePropagation(); ev.stopPropagation(); self.zwidgets.closeClassifyModal(); return;
			}
			if (self.drawerEl && self.drawerEl.classList.contains('is-open') && self._inspStack && self._inspStack.length > 1) {
				ev.preventDefault(); ev.stopImmediatePropagation(); ev.stopPropagation(); self.popInspector();
			}
		}, evCapSig);
		this._onPollChanged = function(ev) {
			var d = (ev && ev.detail) || {};
			var key = d.key || 'poll_sec';
			if (key === 'poll_sec') {
				var sec = (d.sec !== undefined && d.sec !== null) ? Number(d.sec) : zrpc.getPollIntervalSec();
				var cur = zrpc.getPollIntervalSec();
				if (sec !== cur && !d.fromSetter) self.pollSec = zrpc.setPollIntervalSec(sec, !!d.skipRemote);
				else {
					self.pollSec = cur;
					if (!d.skipRemote && !d.fromSetter) zrpc.syncRemotePrefs({ poll_sec: cur });
				}
				self.pollTick = 0;
				if (self.surface === 'dashboard') { self.updateClientsHeader(); }
			} else if (key === 'slow_poll_sec') {
				var sp = (d.sec !== undefined && d.sec !== null) ? Number(d.sec) : readSlowPollSec();
				self.applySlowPollSec(sp);
			} else if (key === 'dns_poll_sec') {
				if (self.zwidgets && typeof self.zwidgets.syncDnsLiveTimer === 'function') self.zwidgets.syncDnsLiveTimer();
			} else if (key === 'site_probe_sec') {
				if (self.zwidgets && typeof self.zwidgets.syncWpSiteTimer === 'function') self.zwidgets.syncWpSiteTimer();
			} else if (key === 'history_poll_sec') {
				if (self.zlivechart && typeof self.zlivechart.onHistoryPollChanged === 'function') self.zlivechart.onHistoryPollChanged();
			}
		};
		window.addEventListener('zora:poll-changed', this._onPollChanged, evSig);
		this._onSlowPollChanged = function(ev) {
			var sec = (ev && ev.detail && ev.detail.sec !== undefined && ev.detail.sec !== null) ? Number(ev.detail.sec) : readSlowPollSec();
			self.applySlowPollSec(sec);
		};
		window.addEventListener('zora:slow-poll-changed', this._onSlowPollChanged, evSig);
		window.addEventListener('zora:reset-bento', function() {
			self.layout = zrpc.resetBentoLayout(); self.bentoLayout = self.layout;
			if (self.surface === 'dashboard') { self.rebuildBentoGrid(); self.fetchAllDashboardData(true).then(function() { self.updateAllWidgets(true); }); }
		}, evSig);
		window.addEventListener('zora:lang-changed', function() {
			self.buildEditToolbar();
			if (window.ZoraShell && window.ZoraShell.closeOverlays) window.ZoraShell.closeOverlays();
			else { self.closeRangePopover(false); var svcPop = dom.byId('zora-svc-popover'); if (svcPop) dismissDynamicOverlay(svcPop); }
			self.mountWidgetDrawer(); self.mountDeviceDrawer(); self.mountTrendDrawer(); self.mountTimeSliceDrawer();
			if (self.zwidgets && self.zwidgets.mountOverlays) self.zwidgets.mountOverlays();
			if (self.zproxymap && self.zproxymap.mountOverlays) self.zproxymap.mountOverlays();
			if (self.surface === 'dashboard') { self.rebuildBentoGrid(); self.updateAllWidgets(true); }
			else if (self.surface === 'settings' && self.settingsCtrl) self.settingsCtrl.mount(self.settingsWrapEl, self.settingsSection);
		}, evSig);
		window.addEventListener('zora:byte-unit-changed', function() {
			if (self.surface === 'dashboard') self.updateAllWidgets(true);
			if (self.timeSliceDrawerEl && self.timeSliceDrawerEl.classList.contains('is-open') && typeof self.renderTimeSliceDrawer === 'function') self.renderTimeSliceDrawer();
			if (self.trendDrawerEl && self.trendDrawerEl.classList.contains('is-open') && typeof self._renderTrendDrawerList === 'function') self._renderTrendDrawerList(false);
			if (self.deviceDrawerEl && self.deviceDrawerEl.classList.contains('is-open') && self.inspectedDev && typeof self.renderDeviceInspector === 'function') self.renderDeviceInspector();
		}, evSig);
		this._onVisibilityChange = function() {
			if (self.rootEl && !document.body.contains(self.rootEl)) { teardown(); return; }
			if (!document.hidden) {
				if (self.surface === 'dashboard') self.tickUptimeDisplay();
				self.reprobeCapabilities();
			}
		};
		document.addEventListener('visibilitychange', this._onVisibilityChange, evSig);
		this._onWindowFocus = function() {
			if (self.rootEl && !document.body.contains(self.rootEl)) { teardown(); return; }
			if (!document.hidden) self.reprobeCapabilities();
		};
		window.addEventListener('focus', this._onWindowFocus, evSig);
		this._onDepReprobeClick = function(ev) {
			var btn = ev && ev.target && ev.target.closest ? ev.target.closest('[data-zora-reprobe]') : null;
			if (!btn || btn.disabled) return;
			if (self.rootEl && !document.body.contains(self.rootEl)) { teardown(); return; }
			ev.stopPropagation();
			var origTxt = btn.textContent;
			btn.disabled = true;
			btn.textContent = Ltxt('检测中…', 'Detecting…');
			Promise.resolve(self.reprobeCapabilities({ force: true, toast: true })).finally(function() {
				if (btn && btn.isConnected) {
					btn.disabled = false;
					btn.textContent = origTxt;
				}
			});
		};
		document.addEventListener('click', this._onDepReprobeClick, evSig);
		this._onBeforeUnload = teardown;
		window.addEventListener('beforeunload', this._onBeforeUnload, evSig);
		window.addEventListener('storage', function(ev) {
			if (!ev || !ev.key) return;
			if (ev.key === 'zora_poll_sec') {
				self.pollSec = zrpc.getPollIntervalSec(); self.pollTick = 0;
				if (self.surface === 'dashboard') self.updateClientsHeader();
				if (window.ZoraShell && window.ZoraShell.syncStudioUI) window.ZoraShell.syncStudioUI();
				window.dispatchEvent(new CustomEvent('zora:poll-changed', { detail: { key: 'poll_sec', sec: self.pollSec, skipRemote: true, fromSetter: true } }));
			} else if (ev.key === 'zora_slow_poll_sec') {
				self.applySlowPollSec(readSlowPollSec());
				if (window.ZoraShell && window.ZoraShell.syncStudioUI) window.ZoraShell.syncStudioUI();
				window.dispatchEvent(new CustomEvent('zora:slow-poll-changed', { detail: { sec: self.slowPollSec } }));
				window.dispatchEvent(new CustomEvent('zora:poll-changed', { detail: { key: 'slow_poll_sec', sec: self.slowPollSec, skipRemote: true, fromSetter: true } }));
			} else if (ev.key === 'zora_dns_poll_sec') {
				var dp = (typeof zrpc.getDnsPollSec === 'function') ? zrpc.getDnsPollSec() : 3;
				window.dispatchEvent(new CustomEvent('zora:poll-changed', { detail: { key: 'dns_poll_sec', sec: dp, skipRemote: true, fromSetter: true } }));
			} else if (ev.key === 'zora_history_poll_sec') {
				var hp = (typeof zrpc.getHistoryPollSec === 'function') ? zrpc.getHistoryPollSec() : 15;
				window.dispatchEvent(new CustomEvent('zora:poll-changed', { detail: { key: 'history_poll_sec', sec: hp, skipRemote: true, fromSetter: true } }));
			} else if (ev.key === 'zora_site_probe_sec') {
				var wp = (typeof zrpc.getSiteProbeSec === 'function') ? zrpc.getSiteProbeSec() : 30;
				window.dispatchEvent(new CustomEvent('zora:poll-changed', { detail: { key: 'site_probe_sec', sec: wp, skipRemote: true, fromSetter: true } }));
			} else if (ev.key === 'zora_evlog_poll_sec') {
				var ep = (typeof zrpc.getEvlogPollSec === 'function') ? zrpc.getEvlogPollSec() : 3;
				window.dispatchEvent(new CustomEvent('zora:poll-changed', { detail: { key: 'evlog_poll_sec', sec: ep, skipRemote: true, fromSetter: true } }));
			} else if (ev.key === zrpc.BENTO_STORAGE_KEY) {
				var prevVis = {};
				asArr(self.layout).forEach(function(w) { prevVis[w.id] = w.visible !== false; });
				self.layout = zrpc.loadBentoLayout(); self.bentoLayout = self.layout;
				if (self.surface === 'dashboard') {
					var needRefetch = self.layout.some(function(w) { return w.visible !== false && !prevVis[w.id]; });
					self.rebuildBentoGrid(); self.updateAllWidgets(true);
					if (needRefetch) self.fetchAllDashboardData(true).then(function() { self.updateAllWidgets(true); });
				}
			} else if (ev.key === 'zora_theme_pref' || ev.key === 'zora_mode') {
				var p = (ev.newValue === 'light' || ev.newValue === 'dark' || ev.newValue === 'auto') ? ev.newValue : 'auto';
				var resolved = p === 'auto' ? (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : p;
				document.documentElement.setAttribute('data-zora-pref', p);
				document.documentElement.setAttribute('data-zora-mode', resolved);
				document.documentElement.setAttribute('data-darkmode', resolved === 'dark' ? 'true' : 'false');
				if (window.ZoraShell && window.ZoraShell.syncThemeButton) window.ZoraShell.syncThemeButton();
				if (window.ZoraShell && window.ZoraShell.syncStudioUI) window.ZoraShell.syncStudioUI();
				window.dispatchEvent(new CustomEvent('zora:theme-changed', { detail: { pref: p, mode: resolved } }));
			} else if (ev.key === 'zora_surface') {
				if (typeof zrpc.applySurfaceMode === 'function') zrpc.applySurfaceMode(ev.newValue || 'flat');
				else {
					var sf = String(ev.newValue || '').trim().toLowerCase() === 'liquid' ? 'liquid' : 'flat';
					document.documentElement.setAttribute('data-zora-surface', sf);
					window.dispatchEvent(new CustomEvent('zora:surface-changed', { detail: { surface: sf } }));
				}
			} else if (ev.key === 'zora_byte_unit') {
				if (typeof zrpc.applyByteUnitMode === 'function') zrpc.applyByteUnitMode(ev.newValue || 'si');
				else window.dispatchEvent(new CustomEvent('zora:byte-unit-changed', { detail: { byte_unit: ev.newValue === 'iec' ? 'iec' : 'si' } }));
			}
		}, evSig);
		window.addEventListener('resize', function() {
			var listEl = self.byId('zora-active-clients');
			if (listEl) { var cfg = self.getWidgetCfg('clients') || { w: 8, h: 2 }; listEl.classList.toggle('is-compact-cards', window.innerWidth <= 760 || cfg.w <= 6); }
		}, evSig);
	}
};

var SKIP_MIXIN_KEYS = {
	__init__: 1, __name__: 1, __base__: 1, __id__: 1, 'super': 1, extend: 1,
	instantiate: 1, singleton: 1, isSubclass: 1, varargs: 1,
	call: 1, apply: 1, bind: 1, constructor: 1, toString: 1
};
[ovBento, ovTimeSlice, ovTrendDrawer, ovIconPicker, ovInspApps, ovInspEndpoints, ovInspFlowsHist, ovInspector].forEach(function(mod) {
	if (!mod) return;
	// OpenWrt LuCI Class.extend defines methods via Object.create with enumerable:false.
	var src = (typeof mod === 'function' && mod.prototype) ? mod.prototype : mod;
	for (var cur = src; cur && cur !== Object.prototype; cur = Object.getPrototypeOf ? Object.getPrototypeOf(cur) : null) {
		var keys = Object.getOwnPropertyNames ? Object.getOwnPropertyNames(cur) : Object.keys(cur);
		keys.forEach(function(k) {
			if (SKIP_MIXIN_KEYS[k] || Object.prototype.hasOwnProperty.call(Object.prototype, k)) return;
			if (typeof src[k] === 'function' && !Object.prototype.hasOwnProperty.call(viewSpec, k)) viewSpec[k] = src[k];
		});
	}
});

return view.extend(viewSpec);
