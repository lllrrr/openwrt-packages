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

var esc = zrpc.esc;
var safeCall = zrpc.safeCall;
var fmtBytes = zrpc.fmtBytes;
var fmtRate = zrpc.fmtRate;
var fmtMbps = zrpc.fmtMbps;
var fmtUptime = zrpc.fmtUptime;
var fmtTime = zrpc.fmtTime;
var toast = zrpc.toast;

function T(key, vars) {
	return zi18n.t(key, vars);
}

function isEn() {
	return zi18n.isEn();
}

function Ltxt(zh, en) {
	return zi18n.isEn() ? en : zh;
}

var VALID_SORTS = {
	total_desc: 1, total_asc: 1, proxy_desc: 1, proxy_asc: 1,
	direct_desc: 1, direct_asc: 1, live_desc: 1
};

var SVG_CHEVRON_RIGHT = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>';
var SVG_BENTO_GRID = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>';
var SVG_SEARCH = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>';
var SVG_CLOSE_X = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';
var SVG_SHIELD_OK = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><polyline points="9 12 11 14 15 10"/></svg>';
var SVG_GATEWAY_HOST = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="13" width="20" height="7" rx="2"/><path d="M6 13V7a2 2 0 0 1 2-2M18 13V7a2 2 0 0 0-2-2M12 13V4"/><circle cx="6.5" cy="16.5" r="0.8" fill="currentColor"/><circle cx="10.5" cy="16.5" r="0.8" fill="currentColor"/><path d="M15 16.5h3.5"/></svg>';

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
		this._pollInFlight = false;
		this._fetchPromise = null;
		this._queuedFullRefresh = false;
		this._queuedPromise = null;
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
		this.activeDrawerIp = null;
		this.activeDrawerMac = null;

		this.dash = {};
		this.trafficClients = {};
		this.trafficTrend = {};
		this.health = {};
		this.selfcheck = {};
		this.devInv = [];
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

		if (remotePrefs.lang === 'zh' || remotePrefs.lang === 'en') {
			var hasLocalLang = false;
			try { hasLocalLang = !!localStorage.getItem(zi18n.STORAGE_KEY); } catch (e) {}
			if (!hasLocalLang && zi18n.getLang() !== remotePrefs.lang) {
				zi18n.setLang(remotePrefs.lang);
			}
		}

		if (remotePrefs.wallpaper === 'bing' || remotePrefs.wallpaper === 'solid') {
			var hasLocalWp = false;
			try { hasLocalWp = !!localStorage.getItem('zora_wallpaper'); } catch (e) {}
			if (!hasLocalWp) {
				zrpc.setWallpaperMode(remotePrefs.wallpaper, true);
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

	fetchAllDashboardData: function(forceSlow) {
		var self = this;
		if (this._fetchPromise) {
			if (forceSlow) {
				this._queuedFullRefresh = true;
				if (!this._queuedPromise) {
					this._queuedPromise = this._fetchPromise.then(function() {
						self._queuedPromise = null;
						if (self._queuedFullRefresh) {
							self._queuedFullRefresh = false;
							return self.fetchAllDashboardData(true);
						}
					}, function() {
						self._queuedPromise = null;
						if (self._queuedFullRefresh) {
							self._queuedFullRefresh = false;
							return self.fetchAllDashboardData(true);
						}
					});
				}
				return this._queuedPromise;
			}
			return this._fetchPromise;
		}

		var now = Date.now();
		var needSlow = !!forceSlow || (now - this.lastSlowFetch >= 10000);
		var isHistorical = (this.trafficRange === 'yesterday' || this.trafficRange === 'custom');
		if (!needSlow && isHistorical) {
			return Promise.resolve({ didSlow: false, skipped: true });
		}

		var cs = (this.trafficRange === 'custom') ? (this.customStart || '') : '';
		var ce = (this.trafficRange === 'custom') ? (this.customEnd || '') : '';
		var reqSeq = ++this._trafficReqSeq;
		var slowSeq = this._slowReqSeq;
		this._pollInFlight = true;

		var jobs = [
			safeCall(zrpc.callTrafficLive(this.trafficRange, '', cs, ce))
		];

		var dashIdx = -1, healthIdx = -1, invIdx = -1;
		var appsIdx = -1, qosListIdx = -1, logsIdx = -1, tagIdx = -1, flowsIdx = -1;
		var snapIdx = -1, snapWants = [];

		if (needSlow) {
			this.lastSlowFetch = now;
			slowSeq = ++this._slowReqSeq;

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
				jobs.push(safeCall(zrpc.callLogList('12')));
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
				flowsIdx = jobs.length;
				jobs.push(safeCall(zrpc.callFlows()));
			}
		}

		this._fetchPromise = Promise.all(jobs).then(function(res) {
			self._pollInFlight = false;
			self._fetchPromise = null;
			if (reqSeq === self._trafficReqSeq) {
				self.trafficClients = res[0] || {};
				self.trafficTrend = self.trafficClients;
				if (self.zlivechart && self.trafficRange !== 'yesterday' && self.trafficRange !== 'custom') {
					self.zlivechart.ingestTraffic(self.trafficClients);
				}
			}
			if (needSlow && slowSeq === self._slowReqSeq) {
				self.selfcheck = {};
				if (dashIdx >= 0) self.dash = res[dashIdx] || {};
				if (healthIdx >= 0) self.health = res[healthIdx] || {};
				if (invIdx >= 0) self.devInv = (res[invIdx] && res[invIdx].devices) || [];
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
				if (flowsIdx >= 0) self.flowsData = res[flowsIdx] || {};
			}
			return { didSlow: needSlow };
		}, function(err) {
			self._pollInFlight = false;
			self._fetchPromise = null;
			throw err;
		});

		return this._fetchPromise;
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
				if (self.surface !== 'dashboard' || self.livePaused || document.hidden || self._pollInFlight)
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
				if (res && res.ready && res.url) {
					document.documentElement.style.setProperty('--zora-wallpaper-url', "url('" + res.url + "')");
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

	rebuildBentoGrid: function() {
		var self = this;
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
		cfg.visible = !!visible;
		zrpc.saveBentoLayout(this.layout);
		this.rebuildBentoGrid();
		var self = this;
		if (visible) {
			this.fetchAllDashboardData(true).then(function() { self.updateAllWidgets(); });
		} else {
			this.updateAllWidgets();
		}
		this.renderWidgetDrawerList();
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
					E('div', { 'style': 'font-size:16px;font-weight:700;' }, T('studio.widget_library', { count: catalog.length })),
					E('div', { 'style': 'font-size:12px;color:var(--ink-muted);' }, Ltxt('切换卡片显示或隐藏，所有卡片均支持 4/6/8/12 列与 1/2/3 行自适应', 'Toggle widget visibility; cards adapt across 4/6/8/12 cols and 1/2/3 rows'))
				]),
				E('button', { 'type': 'button', 'class': 'btn-ghost', 'id': 'zora-wdg-close', 'click': function() { self.closeWidgetDrawer(true); } }, T('common.close'))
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
				'click': function() {
					if (disableEnable) return;
					self.toggleWidgetVisibility(meta.id, !on);
				}
			};
			if (disableEnable) swAttrs.disabled = 'disabled';

			var row = E('div', { 'class': 'switch-row widget-drawer-row' + (!capOk ? ' is-cap-missing' : '') }, [
				E('div', { 'class': 'switch-info' }, [
					titleLine,
					metaLine,
					E('span', { 'class': 'switch-desc' }, !capOk ? (meta.desc + '（' + capReason + '）') : meta.desc)
				]),
				E('button', swAttrs)
			]);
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
						E('div', { 'class': 'wan-capsule tabular' }, [
							E('span', { 'class': 'mono wan-iface' }, 'pppoe-wan'),
							E('span', { 'class': 'wan-metric' }, [Ltxt('下 ', 'Dn '), E('strong', { 'id': 'zora-wan-dn' }, '0 B/s')]),
							E('span', { 'class': 'wan-metric' }, [Ltxt('上 ', 'Up '), E('strong', { 'id': 'zora-wan-up' }, '0 B/s')]),
							E('span', { 'class': 'mode-chip', 'id': 'zora-wan-mode' }, '4-Way')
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
							'class': 'micro-pill',
							'id': 'zora-cl-filter-btn',
							'click': function() {
								var order = self.isHonkRunning() ? ['all', 'proxy', 'direct', 'limits'] : ['all', 'direct', 'limits'];
								var idx = order.indexOf(self.clientsFilter);
								self.clientsFilter = order[(idx + 1) % order.length];
								self.updateClientsHeader();
								self.updateClientsWidget();
							}
						}, E('span', { 'id': 'zora-cl-filter-lbl' }, T('common.all'))),
						E('button', {
							'type': 'button',
							'class': 'micro-pill is-live tabular',
							'id': 'zora-live-toggle',
							'click': function() {
								self.livePaused = !self.livePaused;
								self.updateClientsHeader();
								self.updateOrbCard();
								toast(self.livePaused
									? Ltxt('已暂停实时采样', 'Live sampling paused')
									: Ltxt('已恢复 ' + self.pollSec + 's 实时采样', 'Resumed ' + self.pollSec + 's live sampling'));
							}
						}, [
							E('span', { 'class': 'status-dot', 'id': 'zora-live-dot' }),
							E('span', { 'id': 'zora-live-lbl' }, self.pollSec + 's ' + T('common.live'))
						])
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
			var orbForm = E('form', {
				'class': 'orb-cmd-row',
				'submit': function(ev) { ev.preventDefault(); self.handleOrbCommand(); }
			}, [
				E('input', {
					'type': 'text',
					'class': 'orb-cmd-input',
					'id': 'zora-orb-input',
					'placeholder': Ltxt('命令或设备名/IP (sync, dark, qos, wg)...', 'Command or device/IP (sync, dark, qos, wg)...'),
					'autocomplete': 'off'
				}),
				E('button', { 'type': 'submit', 'class': 'orb-send-btn', 'title': T('common.run') })
			]);
			orbForm.querySelector('.orb-send-btn').innerHTML =
				'<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>';

			var orbStage = E('div', { 'class': 'zora-orb-stage' }, [
				E('div', { 'class': 'zora-gw-icon zora-orb', 'id': 'zora-orb', 'data-gw-state': 'healthy', 'data-orb-state': 'healthy' })
			]);
			orbStage.querySelector('#zora-orb').innerHTML = SVG_GATEWAY_HOST;

			var orbSetBtn = E('button', {
				'type': 'button',
				'class': 'orb-action-pill',
				'click': function() { self.switchSurface('settings', false, 'appearance'); }
			});
			orbSetBtn.innerHTML = '<span>' + esc(Ltxt('进入设置', 'Settings')) + '</span>' + SVG_CHEVRON_RIGHT;

			var orbCmdChip = E('button', {
				'type': 'button',
				'class': 'orb-mini-chip',
				'click': function() { if (window.ZoraShell) window.ZoraShell.openCommandPalette(); }
			});
			orbCmdChip.innerHTML = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg><span>K</span>';

			var orbEditChip = E('button', {
				'type': 'button',
				'class': 'orb-mini-chip',
				'click': function() { self.setEditMode(!self.editMode); }
			});
			orbEditChip.innerHTML = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg><span>' + esc(T('nav.layout')) + '</span>';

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
							E('span', { 'class': 'badge-pill mono', 'id': 'zora-orb-ver' }, 'v3.1.0'),
							orbUpdPill,
							E('span', { 'class': 'badge-pill is-ok', 'id': 'zora-orb-status-pill' }, T('common.healthy'))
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
							orbSetBtn
						]),
						E('div', { 'class': 'orb-cmd-box' }, [
							orbForm,
							E('div', { 'class': 'orb-cmd-toolbar' }, [
								E('div', { 'class': 'orb-mini-btns' }, [
									orbCmdChip,
									E('button', { 'type': 'button', 'class': 'orb-mini-chip', 'click': function() { self.handleSync(); } }, Ltxt('同步内核', 'Sync')),
									orbEditChip
								]),
								E('span', { 'class': 'orb-live-tag tabular', 'id': 'zora-orb-live-tag' }, self.pollSec + 's ' + T('common.live'))
							])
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
					detailEl.innerHTML = self.buildTrendDetailHtml(item, st.isDirectOnly);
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
						}, '4-Way')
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
			return E('div', { 'class': 'bento-inner' }, [
				E('div', { 'class': 'card-head' }, [
					E('h2', { 'class': 'card-title' }, meta.title),
					E('div', { 'class': 'card-head-right' }, [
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
						makeRoutePill(Ltxt('QoS 设置', 'QoS'), function() { self.switchSurface('settings', false, 'qos'); })
					])
				]),
				E('div', { 'class': 'bento-body', 'id': 'zora-apps-body' })
			]);
		}

		if (id === 'events') {
			return E('div', { 'class': 'bento-inner' }, [
				E('div', { 'class': 'card-head' }, [
					E('div', { 'class': 'card-head-left' }, [
						E('h2', { 'class': 'card-title' }, meta.title)
					]),
					E('div', { 'class': 'card-head-right' }, [
						E('div', { 'class': 'seg-control zora-mini-seg', 'id': 'zora-ev-tabs' }, [
							{ k: 'audit',   l: Ltxt('拦截审计', 'Audit') },
							{ k: 'pending', l: Ltxt('待审终端', 'Pending') },
							{ k: 'attacks', l: Ltxt('攻击画像', 'Sources') }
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
						makeRoutePill(T('nav.settings'), function() { self.switchSurface('settings', false, 'guard'); })
					])
				]),
				E('div', { 'class': 'bento-body', 'id': 'zora-events-stack' })
			]);
		}

		if (id === 'qos') {
			return E('div', { 'class': 'bento-inner' }, [
				E('div', { 'class': 'card-head' }, [
					E('h2', { 'class': 'card-title' }, meta.title),
					makeRoutePill(Ltxt('QoS 设置', 'QoS'), function() { self.switchSurface('settings', false, 'qos'); })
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
		if (dnEl) dnEl.textContent = fmtRate(s.dn_bps);
		if (upEl) upEl.textContent = fmtRate(s.up_bps);
		if (modeEl) modeEl.textContent = honkOn ? '4-Way' : '2-Way';

		var rngBtn = this.byId('zora-cl-range-btn');
		if (rngBtn) rngBtn.textContent = this.getRangePillText();

		var sortEl = this.byId('zora-clients-sort');
		if (sortEl && sortEl.value !== this.clientsSort) sortEl.value = this.clientsSort;

		var dotEl = this.byId('zora-live-dot');
		var lblEl = this.byId('zora-live-lbl');
		var liveBtn = this.byId('zora-live-toggle');
		if (dotEl) dotEl.classList.toggle('is-paused', this.livePaused);
		if (lblEl) lblEl.textContent = this.livePaused ? T('common.paused') : (this.pollSec + 's ' + T('common.live'));
		if (liveBtn) liveBtn.classList.toggle('is-live', !this.livePaused);

		var fltLbl = this.byId('zora-cl-filter-lbl');
		var map = {
			all: T('common.all'),
			proxy: T('common.proxy'),
			direct: T('common.direct'),
			limits: T('common.limited')
		};
		if (fltLbl) fltLbl.textContent = map[this.clientsFilter] || T('common.all');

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
		if (searchWrap) searchWrap.hidden = !(this.clientsSearchOpen || this.clientsQuery);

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

			var wanDirectLive = Ltxt('直连速率 下', 'Direct Dn ') + fmtRate(s.direct_dn_bps || 0) + Ltxt(' 上', ' Up ') + fmtRate(s.direct_up_bps || 0);
			var wanProxyLive = honkOn ? (Ltxt(' · 代理速率 下', ' · Proxy Dn ') + fmtRate(s.proxy_dn_bps || 0) + Ltxt(' 上', ' Up ') + fmtRate(s.proxy_up_bps || 0)) : '';

			splitEl.innerHTML =
				'<div class="split-metrics tabular">' +
					'<span style="font-weight:600;color:var(--ink-primary);">' + esc(this.getRangeTotalPrefix()) + ' ' + fmtBytes(s.total_bytes || sumAll) + '</span>' +
					'<span class="split-ct mono">' + wanDirectLive + wanProxyLive + ' · CT ' + Number(s.ct_count || 0) + ' / ' + (Number(s.ct_max || 0) || '--') + '</span>' +
				'</div>' +
				'<div class="split-track">' +
					(pDD > 0 ? '<div class="split-seg is-dd" style="width:' + pDD.toFixed(2) + '%"></div>' : '') +
					(pDU > 0 ? '<div class="split-seg is-du" style="width:' + pDU.toFixed(2) + '%"></div>' : '') +
					(pPD > 0 ? '<div class="split-seg is-pd" style="width:' + pPD.toFixed(2) + '%"></div>' : '') +
					(pPU > 0 ? '<div class="split-seg is-pu" style="width:' + pPU.toFixed(2) + '%"></div>' : '') +
				'</div>' +
				'<div class="split-metrics tabular">' +
					'<div class="split-metric-group">' +
						'<span class="split-metric"><span class="split-legend-dot" style="background:var(--direct-down)"></span>' + Ltxt('直连 下', 'Direct Dn ') + fmtBytes(dd) + '</span>' +
						'<span class="split-metric"><span class="split-legend-dot" style="background:var(--direct-up)"></span>' + Ltxt('上', 'Up ') + fmtBytes(du) + '</span>' +
						(honkOn
							? '<span class="split-metric"><span class="split-legend-dot" style="background:var(--proxy-down)"></span>' + Ltxt('代理 下', 'Proxy Dn ') + fmtBytes(pd) + '</span>' +
							  '<span class="split-metric"><span class="split-legend-dot" style="background:var(--proxy-up)"></span>' + Ltxt('上', 'Up ') + fmtBytes(pu) + '</span>'
							: '') +
					'</div>' +
				'</div>';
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
				vendor: vendor,
				name: name,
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
				vendor: vendor,
				name: rawHost || vendor || ip || mac,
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
			listEl.innerHTML = '<div class="clients-empty">' + (q || self.clientsFilter !== 'all'
				? Ltxt('当前筛选条件下暂无匹配终端', 'No matching clients for current filter')
				: Ltxt('暂无活跃终端数据（等待采样或设备上线）', 'No active client telemetry yet')) + '</div>';
			return;
		}

		var scaleDim = (sortMode.indexOf('proxy_') === 0) ? 'proxy' : ((sortMode.indexOf('direct_') === 0) ? 'direct' : 'total');
		var maxDim = 1;
		for (var i = 0; i < shown.length; i++) {
			var mv = shown[i][scaleDim];
			if (mv > maxDim) maxDim = mv;
		}

		var avatarPalette = zrpc.AVATAR_PALETTE;

		var rangeTag = this.getRangeLabel();

		listEl.innerHTML = shown.map(function(d, idx) {
			var kind = zrpc.guessDevKind(d);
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

			var r = d.rule;
			var hasRule = !!(r && r.enabled !== false && ((r.down_mbps || 0) > 0 || (r.up_mbps || 0) > 0 || (r.ct_limit || 0) > 0));
			var statusPill = '';
			if (d.blocked) {
				statusPill = '<button type="button" class="flow-status-pill is-blocked" style="cursor:pointer;" data-open-ip="' + esc(d.ip) + '" data-open-mac="' + esc(d.mac) + '" title="' + esc(Ltxt('点击打开设备详情解除断网', 'Click to inspect & unblock')) + '"><span class="pill-mini-dot"></span>' + Ltxt('已断网', 'Blocked') + '</button>';
			} else if (hasRule) {
				var limTxt = (r.down_mbps || 0) > 0 ? (Ltxt('下', 'Dn ') + r.down_mbps + 'M') : ((r.up_mbps || 0) > 0 ? (Ltxt('上', 'Up ') + r.up_mbps + 'M') : ('CT ' + r.ct_limit));
				statusPill = '<button type="button" class="flow-status-pill is-limit-glass" data-limit-ip="' + esc(d.ip) + '" data-limit-mac="' + esc(d.mac) + '"><span class="pill-mini-dot"></span>' + Ltxt('限速 ', 'Limit ') + esc(limTxt) + '</button>';
			} else if (d.is_new) {
				statusPill = '<button type="button" class="flow-status-pill is-new" style="cursor:pointer;" data-open-ip="' + esc(d.ip) + '" data-open-mac="' + esc(d.mac) + '" title="' + esc(Ltxt('点击打开设备详情审核准入', 'Click to inspect & review device')) + '"><span class="pill-mini-dot"></span>' + Ltxt('待准入', 'Pending') + '</button>';
			}

			var rateHtml = liveBps > 0
				? (Ltxt('下 ', 'Dn ') + fmtRate(d.dn_bps) + Ltxt(' · 上 ', ' · Up ') + fmtRate(d.up_bps))
				: '<span class="is-idle">' + Ltxt('空闲 · 0 B/s', 'Idle · 0 B/s') + '</span>';
			var rateTip = (honkOn && liveBps > 0 && (directLive > 0 || proxyLive > 0))
				? (T('common.direct') + ' ' + fmtRate(directLive) + ' · ' + T('common.proxy') + ' ' + fmtRate(proxyLive))
				: '';

			var dispName = zrpc.stripEmoji(d.name) || d.ip || d.mac;
			var subCompact = (d.ip ? esc(d.ip) : (d.mac ? esc(d.mac) : '-')) + ' · ' + d.conns + ' CT';
			var fullTip = [dispName, d.ip, d.mac, d.conns + ' CT'].filter(Boolean).join(' · ');

			return '<div class="client-card" role="button" tabindex="0" title="' + esc(fullTip) + '" data-open-ip="' + esc(d.ip) + '" data-open-mac="' + esc(d.mac) + '" data-total="' + d.total + '" data-direct="' + d.direct + '" data-proxy="' + proxy + '" data-live="' + liveBps + '">' +
				'<div class="client-id">' +
					'<span class="dev-avatar is-hero" style="background:' + avatarPalette[idx % avatarPalette.length] + '">' + zrpc.devIconSVG(kind) + '</span>' +
					'<div class="client-id-text">' +
						'<span class="client-name">' + esc(dispName) + '</span>' +
						'<span class="client-sub mono">' + subCompact + '</span>' +
					'</div>' +
				'</div>' +
				'<div class="client-bar-zone">' +
					'<div class="client-bar-top">' +
						'<div class="luminous-track" aria-hidden="true">' +
							(fillPct > 0
								? '<div class="luminous-fill' + (d.blocked ? ' is-blocked' : '') + '" style="width:' + fillPct + '%">' +
									(pDD > 0 ? '<span class="seg-dd" style="width:' + pDD.toFixed(2) + '%"></span>' : '') +
									(pDU > 0 ? '<span class="seg-du" style="width:' + pDU.toFixed(2) + '%"></span>' : '') +
									(pPD > 0 ? '<span class="seg-pd" style="width:' + pPD.toFixed(2) + '%"></span>' : '') +
									(pPU > 0 ? '<span class="seg-pu" style="width:' + pPU.toFixed(2) + '%"></span>' : '') +
								  '</div>'
								: '') +
						'</div>' +
						statusPill +
					'</div>' +
					'<div class="client-breakdown tabular">' +
						'<span class="cbd-item"><span class="cbd-dot is-direct"></span>' + T('common.direct') + ' <strong>' + fmtBytes(d.direct) + '</strong><span class="cbd-io">' + Ltxt('下', 'Dn ') + fmtBytes(d.direct_dn) + Ltxt(' · 上', ' · Up ') + fmtBytes(d.direct_up) + '</span></span>' +
						(honkOn
							? '<span class="cbd-item"><span class="cbd-dot is-proxy"></span>' + T('common.proxy') + ' <strong>' + fmtBytes(proxy) + '</strong><span class="cbd-io">' + Ltxt('下', 'Dn ') + fmtBytes(d.proxy_dn) + Ltxt(' · 上', ' · Up ') + fmtBytes(d.proxy_up) + '</span></span>'
							: '') +
					'</div>' +
				'</div>' +
				'<div class="client-metrics tabular">' +
					'<div class="client-rate"' + (rateTip ? (' title="' + esc(rateTip) + '"') : '') + '>' + rateHtml + '</div>' +
					'<div class="client-total">' + esc(rangeTag) + ' ' + fmtBytes(tot) + '<span class="client-chevron" aria-hidden="true">' + SVG_CHEVRON_RIGHT + '</span></div>' +
				'</div>' +
			'</div>';
		}).join('');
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
			orb.setAttribute('data-gw-state', gwState);
			orb.setAttribute('data-orb-state', gwState);
		}
		var orbMeta = zrpc.getWidgetMeta('orb');
		if (title) title.textContent = (orbMeta && orbMeta.title) || Ltxt('网关', 'Gateway');

		var curVer = (this.updateInfo && this.updateInfo.current) || d.version || h.version || '3.1.0';
		if (verEl) verEl.textContent = 'v' + curVer;
		if (updPill) {
			if (this.updateInfo && this.updateInfo.has_update && this.updateInfo.latest) {
				updPill.hidden = false;
				updPill.textContent = '↑ v' + this.updateInfo.latest;
				updPill.title = T('update.available') + ': v' + this.updateInfo.latest;
			} else {
				updPill.hidden = true;
			}
		}

		if (statusPill) {
			if (panicOn) {
				statusPill.textContent = T('common.lockdown');
				statusPill.className = 'badge-pill is-danger';
			} else if (mismatch) {
				statusPill.textContent = T('common.drift');
				statusPill.className = 'badge-pill is-warn';
			} else {
				statusPill.textContent = T('common.healthy');
				statusPill.className = 'badge-pill is-ok';
			}
		}

		if (hwLine) {
			var hw = fmtOrbHwInfo(gw);
			hwLine.textContent = hw.line || ('Load ' + (sysm.load1 || '--') + ' · Up ' + fmtUptime(sysm.uptime_s));
			if (hw.title) hwLine.title = hw.title;
		}

		if (specsEl) {
			var cpuRaw = gw.cpu_pct != null ? gw.cpu_pct : sysm.cpu_pct;
			var cpuPct = Math.max(0, Math.min(100, Number(cpuRaw) || 0));
			var cpuVal = (cpuRaw != null) ? (Math.round(cpuPct) + '%') : '--';
			var tempVal = gw.temp_c != null ? gw.temp_c : sysm.temp_c;
			var cpuSub = (tempVal != null) ? (tempVal + '°C') : ('Load ' + (sysm.load1 || '--'));
			var cpuTone = cpuPct >= 85 ? 'is-danger' : (cpuPct >= 65 ? 'is-warn' : 'is-accent');

			var usedKb = Number(mem.used_kb) || 0;
			var totKb = Number(mem.total_kb) || 0;
			var ramPct = mem.pct != null ? Math.max(0, Math.min(100, Number(mem.pct) || 0))
				: (totKb > 0 ? Math.round((usedKb / totKb) * 1000) / 10 : 0);
			var ramVal = totKb > 0 ? (Math.round(ramPct) + '%') : '--';
			var ramSub = totKb >= 1048576
				? ((usedKb / 1048576).toFixed(1) + '/' + (totKb / 1048576).toFixed(1) + ' GB')
				: (Math.round(usedKb / 1024) + '/' + (totKb > 0 ? Math.round(totKb / 1024) : '--') + 'M');
			var ramTone = ramPct >= 85 ? 'is-danger' : (ramPct >= 70 ? 'is-warn' : 'is-ok');

			var ctCount = ct.count != null ? Number(ct.count) : null;
			var ctPct = ct.pct != null ? Math.max(0, Math.min(100, Number(ct.pct) || 0)) : 0;
			var romPct = (sto && sto.pct != null) ? Math.round(Number(sto.pct)) : null;
			var ctVal = ctCount != null ? ('CT ' + ctCount) : 'CT --';
			var ctSub = (ct.pct != null ? (ctPct + '%') : '--') + (romPct != null ? (' · ROM ' + romPct + '%') : '');
			var ctTone = ctPct >= 80 ? 'is-danger' : (ctPct >= 60 ? 'is-warn' : 'is-accent');

			var upS = gw.uptime_s != null ? gw.uptime_s : sysm.uptime_s;
			var upVal = fmtUptime(upS);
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
			var wanMeta = [ispTxt, cnMs != null ? (Math.round(cnMs) + 'ms') : ''].filter(Boolean).join(' · ');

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

			specsEl.innerHTML =
				'<div class="orb-metric-grid tabular">' +
					'<div class="orb-metric-cell">' +
						'<div class="orb-metric-top"><span class="orb-metric-k">CPU</span><span class="orb-metric-v">' + esc(cpuVal) + '</span></div>' +
						'<div class="orb-metric-sub">' + esc(cpuSub) + '</div>' +
						'<div class="orb-mini-bar"><span class="orb-mini-fill ' + cpuTone + '" style="width:' + cpuPct.toFixed(1) + '%"></span></div>' +
					'</div>' +
					'<div class="orb-metric-cell">' +
						'<div class="orb-metric-top"><span class="orb-metric-k">' + esc(Ltxt('内存', 'Memory')) + '</span><span class="orb-metric-v">' + esc(ramVal) + '</span></div>' +
						'<div class="orb-metric-sub">' + esc(ramSub) + '</div>' +
						'<div class="orb-mini-bar"><span class="orb-mini-fill ' + ramTone + '" style="width:' + ramPct.toFixed(1) + '%"></span></div>' +
					'</div>' +
					'<div class="orb-metric-cell">' +
						'<div class="orb-metric-top"><span class="orb-metric-k">' + esc(Ltxt('连接 / 存储', 'Conn / Disk')) + '</span><span class="orb-metric-v">' + esc(ctVal) + '</span></div>' +
						'<div class="orb-metric-sub">' + esc(ctSub) + '</div>' +
						'<div class="orb-mini-bar"><span class="orb-mini-fill ' + ctTone + '" style="width:' + ctPct.toFixed(1) + '%"></span></div>' +
					'</div>' +
					'<div class="orb-metric-cell">' +
						'<div class="orb-metric-top"><span class="orb-metric-k">' + esc(Ltxt('运行时长', 'Uptime')) + '</span><span class="orb-metric-v">' + esc(upVal) + '</span></div>' +
						'<div class="orb-metric-sub' + (oomCnt > 0 ? ' is-warn' : '') + '">' + esc(upSub) + '</div>' +
						'<div class="orb-mini-bar"><span class="orb-mini-fill is-ok" style="width:' + devPct + '%"></span></div>' +
					'</div>' +
				'</div>' +
				'<div class="orb-net-rows">' +
					'<div class="orb-net-row">' +
						'<span class="orb-net-k"><i class="orb-dot is-wan' + (wanUp ? '' : ' is-down') + '" aria-hidden="true"></i>WAN · ' + esc(wanDev) + '</span>' +
						'<span class="orb-net-v tabular">' +
							(wanIp
								? ('<button type="button" class="orb-net-copy mono" id="zora-orb-wan-copy" data-copy-ip="' + esc(wanIp) + '" title="' + esc(Ltxt('点击复制 WAN IP: ', 'Copy WAN IP: ') + wanIp) + '">' + esc(wanIp) + '</button>')
								: '<span class="orb-net-empty">' + esc(Ltxt('未分配', 'Unassigned')) + '</span>') +
							(wanMeta ? ('<span class="orb-net-meta" title="' + esc(wanMeta) + '">' + esc(wanMeta) + '</span>') : '') +
						'</span>' +
					'</div>' +
					'<div class="orb-net-row">' +
						'<span class="orb-net-k"><i class="orb-dot is-lan" aria-hidden="true"></i>LAN · <span class="mono">' + esc(lanIp) + '</span></span>' +
						'<div class="orb-svc-dots" id="zora-orb-svc-dots">' + svcHtml + '</div>' +
					'</div>' +
				'</div>';
		}

		if (liveTag) liveTag.textContent = this.livePaused ? T('common.paused') : (this.pollSec + 's ' + T('common.live'));
		if (ipv6Btn) ipv6Btn.classList.toggle('is-on', !!d.ipv6_on);
		if (panicBtn) panicBtn.classList.toggle('is-on', panicOn);
	},

	buildTrendDetailHtml: function(item, isDirectOnly) {
		return '<span class="ztd-time">' + esc(this.formatTrendDetailTitle(item.pt.label)) + '</span>' +
			'<span class="ztd-sep">·</span>' +
			'<span class="ztd-total">' + T('common.total') + ' <strong>' + fmtBytes(item.tot) + '</strong></span>' +
			'<span class="ztd-seg"><span class="cbd-dot is-direct"></span>' + Ltxt('直连 下', 'Direct Dn ') + fmtBytes(item.dd) + Ltxt(' 上', ' Up ') + fmtBytes(item.du) + '</span>' +
			(!isDirectOnly ? ('<span class="ztd-seg"><span class="cbd-dot is-proxy"></span>' + Ltxt('代理 下', 'Proxy Dn ') + fmtBytes(item.pd) + Ltxt(' 上', ' Up ') + fmtBytes(item.pu) + '</span>') : '') +
			'<span class="ztd-drill-link">' + Ltxt('设备明细 ', 'By Client ') + SVG_CHEVRON_RIGHT + '</span>';
	},

	updateTrendHeader: function() {
		var rngBtn = this.byId('zora-tr-range-btn');
		if (rngBtn) rngBtn.textContent = this.getRangePillText();
		var mBtn = this.byId('zora-tr-mode-btn');
		if (mBtn) mBtn.textContent = this.trendMode === 'direct' ? Ltxt('仅直连', 'Direct') : '4-Way';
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
		if (granEl) granEl.textContent = isHourly ? Ltxt('按小时', 'Hourly') : Ltxt('按天', 'Daily');

		if (!series.length) {
			this._trendState = null;
			this.trendSelectedIdx = null;
			box.innerHTML = '<div class="clients-empty">' + Ltxt('暂无当前时间段趋势采样数据', 'No trend samples for selected range') + '</div>';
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

		var peakLabel = pts[peakIdx] ? this.formatTrendXLabel(pts[peakIdx].pt.label) : '--';
		var kpiHtml =
			'<div class="zora-trend-kpis tabular">' +
				'<div class="zora-trend-kpi">' +
					'<span class="zora-kpi-lbl">' + esc(this.getRangeLabel()) + Ltxt('总流量', ' Total') + '</span>' +
					'<span class="zora-kpi-val">' + fmtBytes(sTotal) + '</span>' +
				'</div>' +
				'<div class="zora-trend-kpi">' +
					'<span class="zora-kpi-lbl"><span class="cbd-dot is-direct"></span>' + T('common.direct') + '</span>' +
					'<span class="zora-kpi-val">' + fmtBytes(sDirect) + '</span>' +
					'<span class="zora-kpi-sub">' + Ltxt('下', 'Dn ') + fmtBytes(sDD) + Ltxt(' · 上', ' · Up ') + fmtBytes(sDU) + '</span>' +
				'</div>' +
				(!isDirectOnly ? (
					'<div class="zora-trend-kpi">' +
						'<span class="zora-kpi-lbl"><span class="cbd-dot is-proxy"></span>' + T('common.proxy') + '</span>' +
						'<span class="zora-kpi-val">' + fmtBytes(sProxy) + '</span>' +
						'<span class="zora-kpi-sub">' + Ltxt('下', 'Dn ') + fmtBytes(sPD) + Ltxt(' · 上', ' · Up ') + fmtBytes(sPU) + '</span>' +
					'</div>'
				) : '') +
				'<div class="zora-trend-kpi">' +
					'<span class="zora-kpi-lbl">' + Ltxt('峰值时段', 'Peak Bucket') + '</span>' +
					'<span class="zora-kpi-val">' + (rawMax > 0 ? (esc(peakLabel) + ' · ' + fmtBytes(rawMax)) : '0 B') + '</span>' +
				'</div>' +
			'</div>';

		var isNarrow = (window.innerWidth <= 760) || (cfg.w <= 4);
		var maxTicks = isNarrow ? 5 : (cfg.w >= 12 ? 12 : 8);
		var stride = pts.length <= 10 ? 1 : Math.max(1, Math.ceil(pts.length / maxTicks));

		var barsHtml = pts.map(function(item, idx) {
			var pct = item.tot > 0 ? Math.max(3, Math.min(100, (item.tot / axisMax) * 100)) : 0;
			var showTopVal = item.tot > 0 && ((pts.length <= 10) || (idx === peakIdx));
			var segsHtml = '';
			if (item.tot > 0) {
				if (item.pu > 0) segsHtml += '<span class="zora-bar-seg is-pu" style="height:' + (item.pu * 100 / item.tot).toFixed(2) + '%"></span>';
				if (item.pd > 0) segsHtml += '<span class="zora-bar-seg is-pd" style="height:' + (item.pd * 100 / item.tot).toFixed(2) + '%"></span>';
				if (item.du > 0) segsHtml += '<span class="zora-bar-seg is-du" style="height:' + (item.du * 100 / item.tot).toFixed(2) + '%"></span>';
				if (item.dd > 0) segsHtml += '<span class="zora-bar-seg is-dd" style="height:' + (item.dd * 100 / item.tot).toFixed(2) + '%"></span>';
			}
			var aria = self.formatTrendDetailTitle(item.pt.label) + ' ' + T('common.total') + ' ' + fmtBytes(item.tot) + ' ' + T('common.direct') + ' ' + Ltxt('下', 'Dn ') + fmtBytes(item.dd) + ' ' + Ltxt('上', 'Up ') + fmtBytes(item.du) + (isDirectOnly ? '' : (' ' + T('common.proxy') + ' ' + Ltxt('下', 'Dn ') + fmtBytes(item.pd) + ' ' + Ltxt('上', 'Up ') + fmtBytes(item.pu)));
			return '<div class="zora-trend-col' + (idx === activeIdx ? ' is-active' : '') + '" data-trend-idx="' + idx + '" tabindex="0" role="button" aria-label="' + esc(aria) + '">' +
				(showTopVal ? '<span class="zora-bar-top-val tabular" style="--bar-h:' + pct.toFixed(2) + '%">' + fmtBytes(item.tot) + '</span>' : '') +
				(pct > 0 ? '<div class="zora-bar-stack" style="height:' + pct.toFixed(2) + '%">' + segsHtml + '</div>' : '') +
			'</div>';
		}).join('');

		var xaxisHtml = pts.map(function(item, idx) {
			var show = (idx === 0) || (idx === pts.length - 1) || (idx % stride === 0 && (pts.length - 1 - idx) >= Math.max(1, Math.floor(stride * 0.55)));
			var cls = 'zora-xaxis-tick tabular' + (idx === 0 ? ' is-first' : '') + (idx === pts.length - 1 ? ' is-last' : '');
			return '<span class="' + cls + '">' + (show ? esc(self.formatTrendXLabel(item.pt.label)) : '') + '</span>';
		}).join('');

		box.innerHTML =
			'<div class="zora-trend-chart" id="zora-trend-chart" data-loaded-range="' + esc(t.range || this.trafficRange || 'today') + '">' +
				kpiHtml +
				'<div class="zora-trend-detail tabular" id="zora-trend-detail"></div>' +
				'<div class="zora-trend-plot">' +
					'<div class="zora-trend-yaxis tabular">' +
						'<span>' + fmtBytes(axisMax) + '</span>' +
						'<span>' + fmtBytes(axisMax * 2 / 3) + '</span>' +
						'<span>' + fmtBytes(axisMax / 3) + '</span>' +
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

		this._trendState = { pts: pts, isDirectOnly: isDirectOnly, activeIdx: activeIdx };
		var detailEl = box.querySelector('#zora-trend-detail');
		var item = pts[activeIdx] || pts[0];
		if (detailEl && item) {
			detailEl.innerHTML = this.buildTrendDetailHtml(item, isDirectOnly);
		}
	},

	updateAppsHeader: function() {
		if (this.cardEls.apps) {
			this.cardEls.apps.querySelectorAll('[data-app-rng]').forEach(function(b) {
				b.classList.toggle('is-active', b.getAttribute('data-app-rng') === this.appsRange);
			}, this);
		}
	},

	updateAppsCard: function() {
		var box = this.byId('zora-apps-body');
		if (!box) return;
		var apps = (this.appStats && Array.isArray(this.appStats.apps)) ? this.appStats.apps : [];
		if (!apps.length) {
			box.innerHTML = '<div class="clients-empty">' + Ltxt('暂无已识别的应用流量（仅统计可信特征匹配）', 'No recognized app traffic yet') + '</div>';
			return;
		}
		var dscpByApp = {};
		(this.qosRules || []).forEach(function(r) {
			if (r.app) dscpByApp[r.app] = r.action === 'block' ? 'BLOCK' : String(r.dscp || 'cs0').toUpperCase();
		});
		var proxySet = {};
		((this.appStats && Array.isArray(this.appStats.proxy)) ? this.appStats.proxy : []).forEach(function(p) {
			if (p && p.name && (p.bytes || 0) > 0) proxySet[p.name] = true;
		});

		var top = apps.slice(0, 20);
		var maxBytes = Math.max(1, top[0].bytes || 1);
		var palette = zrpc.AVATAR_PALETTE;

		box.innerHTML = '<div class="zora-app-list">' + top.map(function(a, idx) {
			var dispName = zrpc.stripEmoji(a.name) || a.name;
			var badgeBg = palette[idx % palette.length];
			var barColor = proxySet[a.name] ? 'var(--proxy-down)' : 'var(--accent)';
			var pct = Math.max(4, Math.round((a.bytes || 0) * 100 / maxBytes));
			var letter = esc((dispName || '?').slice(0, 1).toUpperCase());
			var dscpTag = dscpByApp[a.name] || '';
			return '<div class="zora-app-row">' +
				'<span class="zora-app-badge" style="background:' + badgeBg + '">' + letter + '</span>' +
				'<div class="zora-app-mid">' +
					'<div class="zora-app-top">' +
						'<span class="zora-app-name">' + esc(dispName) + '</span>' +
						(dscpTag ? '<span class="badge-pill is-accent mono">' + esc(dscpTag) + '</span>' : '') +
						'<span class="zora-app-bytes mono tabular">' + fmtBytes(a.bytes || 0) + '</span>' +
					'</div>' +
					'<div class="zora-app-track"><div class="zora-app-fill" style="width:' + pct + '%;background:' + barColor + '"></div></div>' +
				'</div>' +
			'</div>';
		}).join('') + '</div>';
	},

	updateEventsCard: function() {
		var stack = this.byId('zora-events-stack');
		if (!stack) return;
		var self = this;
		var d = this.dash || {};
		var sc = this.selfcheck || {};
		var ir = this.ingressRadar || {};
		var cfg = this.getWidgetCfg('events') || { w: 4, h: 2 };
		var mismatch = (d.health_ok === false) || (sc.ok === false);
		var blockedIps = Number(d.ips_blocked || 0);
		var logs = (this.logEntries || []).slice(0, cfg.h >= 3 ? 12 : 8);

		var pending = Array.isArray(ir.pending) ? ir.pending : [];
		var countries = Array.isArray(ir.countries) ? ir.countries : [];
		var recentBlocks = Array.isArray(ir.recent_blocks) ? ir.recent_blocks : [];
		var fail24h = (ir.fail_24h != null) ? Number(ir.fail_24h) : Number(d.logins_fail_24h || 0);
		var auto24h = (ir.auto_24h != null) ? Number(ir.auto_24h) : Number(d.ips_auto || 0);
		var arp24h = Number(d.arp_24h || 0);
		var realipOk = (ir.realip_ok !== false);

		var defaultTab = pending.length > 0 ? 'pending' : 'audit';
		var activeTab = this._eventsTabPicked ? (this.eventsTab || defaultTab) : defaultTab;
		this.eventsTab = activeTab;

		var tabsEl = this.byId('zora-ev-tabs');
		if (tabsEl) {
			tabsEl.querySelectorAll('[data-ev-tab]').forEach(function(b) {
				var k = b.getAttribute('data-ev-tab');
				b.classList.toggle('is-active', k === activeTab);
				if (k === 'pending') {
					b.textContent = pending.length > 0 ? (Ltxt('待审终端', 'Pending') + ' (' + pending.length + ')') : Ltxt('待审终端', 'Pending');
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

		var healHtml =
			'<div class="sunburst-card is-compact ' + (mismatch ? 'is-mismatch' : '') + '" id="zora-sunburst-heal" title="' + esc(Ltxt('点击执行 sync 同步内核状态', 'Click to sync kernel sets')) + '">' +
				'<div class="event-top">' +
					'<div style="min-width:0;">' +
						'<div class="event-title">' + (mismatch ? (Ltxt('内核状态偏差 · ', 'Kernel Drift · ') + blockedIps + ' IPs') : ('zora_block · ' + blockedIps + ' IPs')) + '</div>' +
						'<div class="event-sub">' + esc(mismatch ? (nftDetail || Ltxt('点击运行 sync 修复 nftables', 'Click to run sync and reconcile nftables')) : Ltxt('O(1) nftset 计数 · 受信任反代已豁免', 'O(1) nftset counters · Trusted proxies exempted')) + '</div>' +
					'</div>' +
					'<span class="event-badge-white"><span class="pill-mini-dot"></span>' + (mismatch ? Ltxt('需同步', 'Needs Sync') : 'Synced') + '</span>' +
				'</div>' +
				'<div class="event-meta-row">' +
					'<div class="event-chips">' +
						'<span class="sunburst-chip tabular">' + Ltxt('24h 失败 ', '24h Fails ') + fail24h + '</span>' +
						'<span class="sunburst-chip tabular">' + Ltxt('自动封禁 ', 'Auto Ban ') + auto24h + '</span>' +
						'<span class="sunburst-chip tabular">' + Ltxt('ARP 告警 ', 'ARP Alerts ') + arp24h + '</span>' +
						'<span class="sunburst-chip ' + (realipOk ? '' : 'is-warn') + '">' + Ltxt('反代 Real-IP ', 'Real-IP ') + (realipOk ? Ltxt('正常', 'OK') : Ltxt('异常', 'Warn')) + '</span>' +
					'</div>' +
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
									'<button type="button" class="micro-pill is-live" data-ev-trust="' + idx + '">' + Ltxt('信任', 'Trust') + '</button>' +
									'<button type="button" class="btn-ghost is-danger-txt" data-ev-ban="' + idx + '">' + Ltxt('封禁', 'Block') + '</button>' +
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

			var blocksHtml = recentBlocks.length
				? '<div class="zora-audit-list">' + recentBlocks.slice(0, 8).map(function(b) {
					var blockTip = [b.ip || '', b.user || '', b.note || '', b.cc || '', b.source || 'manual'].filter(Boolean).join(' · ');
					return '<div class="zora-audit-row" title="' + esc(blockTip) + '">' +
						(b.cc ? '<span class="badge-pill mono">' + esc(b.cc) + '</span>' : '<span class="badge-pill mono">--</span>') +
						'<span class="mono zora-audit-ip" title="' + esc(blockTip) + '">' + esc(b.ip || '-') + '</span>' +
						'<span class="badge-pill ' + (b.source === 'auto' ? 'is-danger' : '') + '">' + esc(b.source || 'manual') + '</span>' +
						'<span class="zora-audit-time mono">' + fmtTime(b.ts) + '</span>' +
					'</div>';
				}).join('') + '</div>'
				: '<div class="zora-muted-note">' + Ltxt('暂无近期封禁公网 IP', 'No recent WAN IP blocks') + '</div>';

			tabHtml =
				'<div class="zora-ir-section"><div class="zora-field-label">' + Ltxt('24h 公网扫描攻击来源', '24h Attack Sources') + '</div>' + ccHtml + '</div>' +
				'<div class="zora-ir-section"><div class="zora-field-label">' + Ltxt('最近自动/手动封禁 IP', 'Recent Blocked IPs') + '</div>' + blocksHtml + '</div>';
		} else {
			tabHtml = '<div class="zora-audit-list">' +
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
			'</div>';
		}

		stack.innerHTML = healHtml + tabHtml;

		var heal = this.byId('zora-sunburst-heal');
		if (heal) heal.addEventListener('click', function() { self.handleSync(); });

		stack.querySelectorAll('[data-ev-trust]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var p = pending[Number(btn.getAttribute('data-ev-trust'))];
				if (!p || !p.mac) return;
				btn.disabled = true;
				zrpc.callKnownAdd(p.mac).then(function() {
					toast(Ltxt('已信任终端 ', 'Trusted ') + (p.host || p.ip || p.mac), 'ok');
					return safeCall(zrpc.callIngressRadar());
				}).then(function(res) {
					if (res && res.success !== false) {
						self.ingressRadar = res;
						self.updateEventsCard();
					}
					self.fetchAllDashboardData(true).then(function() { self.updateAllWidgets(true); });
				}).catch(function(err) {
					btn.disabled = false;
					toast(Ltxt('信任操作失败: ', 'Trust failed: ') + (err.message || ''), 'danger');
				});
			});
		});

		stack.querySelectorAll('[data-ev-ban]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var p = pending[Number(btn.getAttribute('data-ev-ban'))];
				if (!p || !p.mac) return;
				btn.disabled = true;
				zrpc.callBlock(p.mac, p.host || p.vendor || '', p.ip || '', 'manual', '0').then(function() {
					toast(Ltxt('已断网隔离陌生终端 ', 'Blocked unknown device ') + (p.ip || p.mac), 'warn');
					return safeCall(zrpc.callIngressRadar());
				}).then(function(res) {
					if (res && res.success !== false) {
						self.ingressRadar = res;
						self.updateEventsCard();
					}
					self.fetchAllDashboardData(true).then(function() { self.updateAllWidgets(true); });
				}).catch(function(err) {
					btn.disabled = false;
					toast(Ltxt('封禁失败: ', 'Block failed: ') + (err.message || ''), 'danger');
				});
			});
		});
	},

	updateQosCard: function() {
		var box = this.byId('zora-qos-widget-body');
		if (!box) return;
		var tv = this.tagData || {};
		var fl = this.flowsData || {};
		var classes = Array.isArray(tv.classes) ? tv.classes : [];
		var rules = Array.isArray(tv.rules) ? tv.rules : [];
		var flows = Array.isArray(fl.flows) ? fl.flows : [];
		var directTagged = flows.filter(function(f) { return (f.dscp || 0) > 0; }).slice(0, 10);

		var maxClassBytes = 1;
		classes.forEach(function(c) { if ((c.bytes || 0) > maxClassBytes) maxClassBytes = c.bytes; });

		box.innerHTML =
			'<div class="zora-qos-split">' +
				'<div>' +
					'<div class="zora-field-label">' + Ltxt('QoSmate 5 级队列 (pppoe-wan)', 'QoSmate 5-Tier Queues (pppoe-wan)') + '</div>' +
					(classes.length ? classes.map(function(c) {
						var pct = Math.max(4, Math.round((c.bytes || 0) * 100 / maxClassBytes));
						return '<div class="zora-qos-cls-row">' +
							'<span class="mono" style="width:42px;font-weight:600;">' + esc(c.cls) + '</span>' +
							'<span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + esc(c.name) + '</span>' +
							'<div class="zora-app-track" style="width:90px;"><div class="zora-app-fill" style="width:' + pct + '%;background:var(--accent)"></div></div>' +
							'<span class="mono tabular" style="font-size:11px;min-width:62px;text-align:right;">' + fmtBytes(c.bytes || 0) + '</span>' +
						'</div>';
					}).join('') : '<div class="zora-muted-note">' + Ltxt('未检测到 HFSC 队列', 'No HFSC queues detected') + '</div>') +
				'</div>' +
				'<div>' +
					'<div class="zora-field-label">' + Ltxt('活跃 DSCP 标记流', 'Active DSCP Flows') + ' (' + directTagged.length + ' / ' + flows.length + ')</div>' +
					(directTagged.length ? directTagged.map(function(f) {
						return '<div class="zora-audit-row">' +
							'<span class="badge-pill is-accent mono">' + esc((f.dscp_name || 'cs0').toUpperCase()) + '</span>' +
							'<span class="mono zora-audit-ip">' + esc(f.domain || f.dst || f.src || '-') + '</span>' +
							'<span class="zora-muted-note mono">' + esc(zrpc.stripEmoji(f.outbound || 'direct') || 'direct') + '</span>' +
						'</div>';
					}).join('') : '<div class="zora-muted-note">' + Ltxt('当前无活跃高优标记流', 'No active DSCP-marked flows') + '</div>') +
				'</div>' +
			'</div>' +
			(rules.length ? (
				'<div style="margin-top:12px;">' +
					'<div class="zora-field-label">' + Ltxt('直连标记规则命中', 'Direct Marking Hits') + ' (inet zora_tag · ' + rules.length + ')</div>' +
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
			) : '');
	},

	/* ======================================================================
	   DEVICE INSPECTOR DRAWER (#zora-device-drawer) WITH RENAME, LIMIT & BLOCK
	   ====================================================================== */
	mountDeviceDrawer: function() {
		var old = document.getElementById('zora-device-drawer');
		if (old) old.remove();

		var self = this;
		var host = document.getElementById('zora-overlays-root') || document.body;
		var drawer = E('aside', { 'class': 'glass-drawer glass-overlay-panel', 'id': 'zora-device-drawer', 'aria-label': Ltxt('设备详情与策略控制', 'Client Inspector & Policy') }, [
			E('div', { 'class': 'sheet-grabber', 'aria-hidden': 'true' }),
			E('div', { 'style': 'display:flex;justify-content:space-between;align-items:flex-start;gap:10px;' }, [
				E('div', {}, [
					E('div', { 'style': 'font-size:16px;font-weight:700;', 'id': 'zora-insp-name' }, '-'),
					E('div', { 'class': 'mono', 'style': 'font-size:12px;color:var(--ink-muted);', 'id': 'zora-insp-meta' }, '-')
				]),
				E('button', { 'type': 'button', 'class': 'btn-ghost', 'id': 'zora-insp-close', 'click': function() { self.closeInspector(true); } }, T('common.close'))
			]),
			E('div', { 'id': 'zora-insp-body', 'style': 'display:flex;flex-direction:column;gap:12px;flex:1;' })
		]);
		host.appendChild(drawer);
		if (window.ZoraShell && window.ZoraShell.bindSheetSwipe) {
			window.ZoraShell.bindSheetSwipe(drawer, function() { self.closeInspector(true); });
		}
		this.drawerEl = drawer;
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
				vendor: fallbackDev.vendor || '',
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
				vendor: inv.vendor || '',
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
			vendor: vendor,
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

	openInspector: function(ip, mac, focusLimits, fallbackDev) {
		if (typeof mac === 'boolean') {
			focusLimits = mac;
			mac = '';
		}
		var dev = this.findDevice(ip, mac, fallbackDev);
		if (!dev || !this.drawerEl) return;
		if (window.ZoraShell && window.ZoraShell.bindSheetSwipe) {
			var selfSwipe = this;
			window.ZoraShell.bindSheetSwipe(this.drawerEl, function() { selfSwipe.closeInspector(true); });
		}

		if (window.ZoraShell) window.ZoraShell.closeOverlays();
		else {
			this.closeTrendDrawer(false);
			this.closeWidgetDrawer(false);
			this.closeRangePopover(false);
			if (this.zwidgets) this.zwidgets.closeAllOverlays(false);
			if (this.zproxymap) this.zproxymap.closeOverlays(false);
		}

		this.activeDrawerIp = dev.ip || '';
		this.activeDrawerMac = dev.mac || '';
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
			'<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;" class="tabular">' +
				'<div class="switch-row" style="flex-direction:column;align-items:flex-start;"><strong id="zora-insp-dn" style="font-size:16px;">' + Ltxt('下 ', 'Dn ') + fmtRate(dev.dn_bps) + '</strong><span style="font-size:11px;color:var(--ink-muted);">' + Ltxt('实时下行 · 累计 ', 'Live Dn · Total ') + fmtBytes(dev.dn) + '</span></div>' +
				'<div class="switch-row" style="flex-direction:column;align-items:flex-start;"><strong id="zora-insp-up" style="font-size:16px;">' + Ltxt('上 ', 'Up ') + fmtRate(dev.up_bps) + '</strong><span style="font-size:11px;color:var(--ink-muted);">' + Ltxt('实时上行 · 累计 ', 'Live Up · Total ') + fmtBytes(dev.up) + '</span></div>' +
			'</div>' +
			'<div class="switch-row">' +
				'<div class="switch-info"><span class="switch-title">' + Ltxt('分流流量分布', 'Traffic Split') + '</span><span class="switch-desc mono">' + T('common.direct') + ' ' + fmtBytes(dev.direct) + ' · ' + T('common.proxy') + ' ' + fmtBytes(dev.proxy) + '</span></div>' +
				'<span class="badge-pill is-accent" id="zora-insp-conns">CT ' + dev.conns + '</span>' +
			'</div>' +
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
					'<div class="switch-info"><span class="switch-title">' + Ltxt('阻断 WAN 出网 (zora_block)', 'Block WAN Access (zora_block)') + '</span><span class="switch-desc">' + Ltxt('按 MAC 实时阻断或恢复访问', 'Block or allow outbound access by MAC') + '</span></div>' +
					'<button type="button" class="zora-switch is-danger" id="zora-insp-block-sw" role="switch" aria-checked="' + blocked + '"></button>' +
				'</div>'
			) : '') +
			'<div style="display:flex;justify-content:space-between;gap:8px;margin-top:auto;padding-top:8px;">' +
				((dev.ip && dev.rule) ? '<button type="button" class="btn-ghost" id="zora-insp-del-btn">' + Ltxt('清除限速规则', 'Clear Limit') + '</button>' : '<span></span>') +
				'<button type="button" class="btn-tactile is-primary" id="zora-insp-apply-btn">' + Ltxt('保存并下发内核', 'Apply Policy') + '</button>' +
			'</div>';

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

		var scrim = document.getElementById('zora-scrim');
		if (scrim) scrim.classList.add('is-open');
		document.body.classList.add('zora-overlay-lock');
		this.drawerEl.classList.add('is-open');

		if (focusLimits && rngDn) {
			var limBox = document.getElementById('zora-insp-limit-box');
			if (limBox) {
				limBox.classList.add('is-focused');
				setTimeout(function() {
					if (limBox.scrollIntoView) limBox.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
					rngDn.focus();
				}, 180);
				setTimeout(function() { limBox.classList.remove('is-focused'); }, 1400);
			}
		}
	},

	refreshOpenInspectorValues: function() {
		var dev = this.findDevice(this.activeDrawerIp, this.activeDrawerMac);
		if (!dev) return;
		var dnEl = document.getElementById('zora-insp-dn');
		var upEl = document.getElementById('zora-insp-up');
		var ctEl = document.getElementById('zora-insp-conns');
		if (dnEl) dnEl.textContent = Ltxt('下 ', 'Dn ') + fmtRate(dev.dn_bps);
		if (upEl) upEl.textContent = Ltxt('上 ', 'Up ') + fmtRate(dev.up_bps);
		if (ctEl) ctEl.textContent = 'CT ' + dev.conns;
	},

	closeInspector: function(alsoCloseScrim) {
		this.activeDrawerIp = null;
		this.activeDrawerMac = null;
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
					'<button type="button" class="btn-ghost" id="zora-td-close" style="min-height:32px;padding:0 12px;font-size:12px;">' + esc(T('common.close')) + '</button>' +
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
				name: name,
				kind: zrpc.guessDevKind({ name: name, host: rawHost, ip: ip }),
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

		var avatarPalette = zrpc.AVATAR_PALETTE;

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
					'<span class="dev-avatar" style="background:' + avatarPalette[i % avatarPalette.length] + '">' + zrpc.devIconSVG(d.kind) + '</span>' +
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
				'<div><div class="zora-range-pop-title">' + esc(Ltxt('时间范围选择', 'Time Range')) + '</div><div style="font-size:11px;color:var(--ink-muted);">' + esc(Ltxt('终端排行与流量趋势同步联动', 'Syncs client rankings and history')) + '</div></div>' +
				'<button type="button" class="btn-ghost" id="zora-range-pop-close" style="min-height:32px;padding:0 12px;font-size:11.5px;">' + esc(T('common.close')) + '</button>' +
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
				'<div><div style="font-size:14px;font-weight:600;">' + esc(Ltxt('路由器服务状态', 'Router Services')) + '</div><div style="font-size:11px;color:var(--ink-muted);">' + esc(Ltxt('来自 Zora 内核服务健康检查', 'Zora kernel service probes')) + '</div></div>' +
				'<button type="button" class="btn-ghost" id="zora-svc-pop-close" style="min-height:32px;padding:0 12px;font-size:11.5px;">' + esc(T('common.close')) + '</button>' +
			'</div>' +
			'<div class="switch-list">' +
				(svcs.length ? svcs.map(function(s) {
					return '<div class="switch-row">' +
						'<div class="switch-info"><span class="switch-title">' + esc(s.label || s.id) + '</span><span class="switch-desc mono">' + esc(s.detail || '') + '</span></div>' +
						'<span class="badge-pill ' + (s.ok ? 'is-ok' : 'is-warn') + '">' + (s.ok ? 'Running' : 'Stopped') + '</span>' +
					'</div>';
				}).join('') : '<div style="font-size:12px;color:var(--ink-muted);">' + esc(Ltxt('无服务数据', 'No service data')) + '</div>') +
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

	handleSync: function() {
		var self = this;
		toast(Ltxt('正在执行内核 nftables 同步...', 'Syncing kernel nftables...'));
		return zrpc.callSync().then(function() {
			toast(Ltxt('内核 nftables 与磁盘状态已同步', 'Kernel nftables synced'), 'ok');
			return Promise.all([
				self.fetchAllDashboardData(true),
				safeCall(zrpc.callSelfCheck())
			]);
		}).then(function(res) {
			self.selfcheck = res[1] || {};
			self.updateAllWidgets(true);
		}).catch(function(err) {
			toast(Ltxt('同步失败: ', 'Sync failed: ') + (err.message || ''), 'danger');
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

	handleOrbCommand: function() {
		var inp = document.getElementById('zora-orb-input');
		if (!inp) return;
		var raw = inp.value.trim();
		if (!raw) return;
		var q = raw.toLowerCase();
		inp.value = '';

		if (/^cmd$|^help$/.test(q)) {
			if (window.ZoraShell) window.ZoraShell.openCommandPalette();
		} else if (/^menu$|^菜单$/.test(q)) {
			if (window.ZoraShell) window.ZoraShell.openMenuDrawer();
		} else if (/^dark$|^深色$/.test(q)) {
			if (window.ZoraShell) window.ZoraShell.setThemePref('dark');
			toast(Ltxt('已切换至深色模式', 'Switched to Dark mode'));
		} else if (/^light$|^浅色$/.test(q)) {
			if (window.ZoraShell) window.ZoraShell.setThemePref('light');
			toast(Ltxt('已切换至浅色模式', 'Switched to Light mode'));
		} else if (/^auto$|^自动$/.test(q)) {
			if (window.ZoraShell) window.ZoraShell.setThemePref('auto');
			toast(Ltxt('已切换至跟随系统主题', 'Switched to Auto mode'));
		} else if (/^edit$|^编排$/.test(q)) {
			this.setEditMode(!this.editMode);
		} else if (/^sync$|^heal$|^同步$/.test(q)) {
			this.handleSync();
		} else if (/^update$|^upgrade$|^更新$/.test(q)) {
			if (window.ZoraShell && window.ZoraShell.openUpdateModal) window.ZoraShell.openUpdateModal(this.updateInfo);
		} else if (/^feed$|^feeds$|^订阅$/.test(q)) {
			this.switchSurface('settings', false, 'feeds');
		} else if (/^qos$|^dscp$|^游戏$/.test(q)) {
			this.switchSurface('settings', false, 'qos');
		} else if (/^wg$|^wireguard$/.test(q)) {
			this.switchSurface('settings', false, 'wg');
		} else if (/^guard$|^ip$|^拦截$|^黑名单$/.test(q)) {
			this.switchSurface('settings', false, 'guard');
		} else if (/^sys$|^system$|^系统$|^自检$|^备份$/.test(q)) {
			this.switchSurface('settings', false, 'system');
		} else if (/^set$|^settings$|^设置$/.test(q)) {
			this.switchSurface('settings', false, 'appearance');
		} else if (/^cbi$|^network$/.test(q)) {
			window.location.href = L.url('admin/network/network');
		} else {
			var devs = (this.trafficClients && Array.isArray(this.trafficClients.devices)) ? this.trafficClients.devices : [];
			var inv = Array.isArray(this.devInv) ? this.devInv : [];
			var matchDev = function(d) {
				if (!d) return false;
				return (d.name || '').toLowerCase().indexOf(q) !== -1 ||
					(d.host || '').toLowerCase().indexOf(q) !== -1 ||
					(d.vendor || '').toLowerCase().indexOf(q) !== -1 ||
					(d.ip || '').toLowerCase().indexOf(q) !== -1 ||
					(d.mac || '').toLowerCase().indexOf(q) !== -1;
			};
			var match = devs.find(matchDev) || inv.find(matchDev);
			if (match) {
				this.openInspector(match.ip || '', match.mac || '', false, match);
			} else if (window.ZoraShell) {
				window.ZoraShell.openCommandPalette();
				var cmdInp = document.getElementById('zora-cmd-input');
				if (cmdInp) {
					cmdInp.value = raw;
					cmdInp.dispatchEvent(new Event('input'));
				}
			}
		}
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
				return;
			}
			if (!document.hidden && self.surface === 'dashboard' && !self.livePaused) {
				if (Date.now() - self.lastSlowFetch >= 10000) {
					self.fetchAllDashboardData(true).then(function() {
						self.updateAllWidgets(true);
					});
				}
			}
		};
		document.addEventListener('visibilitychange', this._onVisibilityChange);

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
