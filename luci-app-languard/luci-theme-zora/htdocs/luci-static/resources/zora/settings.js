'use strict';
'require baseclass';
'require zora.dom as dom';
'require zora.i18n as zi18n';
'require zora.rpc as zrpc';
'require zora.ui_controls as zui';
'require zora.settings.shared as S';

var esc = S.esc, triggerTransientAnim = S.triggerTransientAnim, safeCall = S.safeCall;
var L = S.L, zConfirm = S.zConfirm, callUpdateCheck = S.callUpdateCheck;
var getSections = S.getSections, normalizeSection = S.normalizeSection, normalizeLogsSubtab = S.normalizeLogsSubtab;

var SECTION_RENDERERS = {
	appearance: 'renderAppearance',
	guard: 'renderGuard',
	feeds: 'renderFeeds',
	modules: 'renderModules',
	qos: 'renderQos',
	wg: 'renderWg',
	notify: 'renderNotify',
	system: 'renderSystem',
	logs: 'renderLogs'
};

// Tab modules are loaded lazily via L.require('zora.settings.<tab>') on first
// open of that tab; the module-level cache deduplicates concurrent opens.
var TAB_METHODS = {
	appearance: ['formatWallpaperMeta', 'syncAppearanceSegments', 'renderAppearance'],
	guard: ['renderGuard', 'paintGuard', 'formatDomainCountHint', 'renderDomainChipsHtml', 'renderDomainAllowChipsHtml', 'renderIpRowsHtml', 'bindGuardEvents'],
	feeds: ['renderFeeds', 'paintFeeds', 'buildGeoipCardInner', 'updateGeoipCardDom', 'startGeoipPoll', 'bindGeoipHandlers'],
	modules: ['renderModules', 'paintModules', 'bindModulesEvents', '_ensureCatalogState', 'toggleCatalogSources', 'setCatalogSourceFilter', 'loadCatalogSources', 'addCatalogSource', 'removeCatalogSource', 'toggleCatalogSource', 'saveCatalogUrl', 'loadCatalog', 'handleCatalogInstall', 'confirmUninstallModule', 'handleModuleAction', '_syncModOverlayKey', '_syncModOverlayLock', '_cancelPendingDrawer', '_openConfigDrawer', '_closeConfigDrawer', '_paintModuleVersionsModal', 'openModuleVersions', 'closeModuleVersions', '_closeAutoDirectConfig', '_openAutoDirectConfig', '_paintAutoDirectConfigCard', '_closeApConfig', '_openApConfig', '_paintApConfigCard', 'stopModulesViewer'],
	qos: ['renderQos', 'paintQos'],
	wg: ['renderWg', 'paintWg', 'showWgModal'],
	notify: ['renderNotify', 'bindNotifyEvents', 'paintNotify'],
	system: ['renderSystem', 'updateSystemUpdateCard', 'refreshDoctorStatus', 'handleDbRestoreFileChange', 'buildDoctorParts', 'buildStorageParts', 'bindStorageHandlers', 'refreshStorageCard', 'renderUpdateStatusBadge', 'paintSystem'],
	logs: ['stopLogsPoll', 'updateLogsLatestButton', 'isLogsAutoPausedByPage', 'refreshActiveLogs', 'syncLogsPollTimer', 'renderLogs', 'switchLogsSubtab', 'renderActiveLogsPanel', 'jumpToStorageRetention', 'renderLogsEventsPanel', 'renderLogsDnsPanel', 'loadDnsLog', 'paintDnsLogState', 'renderLogsFlowsPanel', 'loadFlowLog', 'paintFlowLogState', 'loadLogs', 'paintLogsState', 'renderLogRowsHtml', 'exportLogs']
};

var _settingsTabPromises = Object.create(null);
var _settingsTabModules = Object.create(null);

function loadSettingsTab(tabKey) {
	if (_settingsTabModules[tabKey]) return Promise.resolve(_settingsTabModules[tabKey]);
	if (_settingsTabPromises[tabKey]) return _settingsTabPromises[tabKey];
	var modName = 'zora.settings.' + tabKey;
	var luciL = (typeof window !== 'undefined' && window && window.L) ? window.L
		: ((typeof globalThis !== 'undefined' && globalThis && globalThis.L) ? globalThis.L : null);
	if (!luciL || typeof luciL.require !== 'function')
		return Promise.reject(new Error('L.require unavailable for ' + modName));
	var p = Promise.resolve().then(function() {
		return luciL.require(modName);
	}).then(function(mod) {
		if (!mod || (typeof mod !== 'object' && typeof mod !== 'function'))
			throw new Error('Invalid settings module: ' + modName);
		_settingsTabModules[tabKey] = mod;
		delete _settingsTabPromises[tabKey];
		return mod;
	}, function(err) {
		// Clear the cached promise so the retry button can try loading again.
		delete _settingsTabPromises[tabKey];
		throw err;
	});
	_settingsTabPromises[tabKey] = p;
	return p;
}

function lazySettingsMethod(tabKey, methodName) {
	return function() {
		var self = this, args = arguments;
		var loaded = _settingsTabModules[tabKey];
		if (loaded && typeof loaded[methodName] === 'function')
			return loaded[methodName].apply(self, args);
		return loadSettingsTab(tabKey).then(function(mod) {
			if (!mod || typeof mod[methodName] !== 'function')
				throw new Error('Settings tab method missing: ' + tabKey + '.' + methodName);
			return mod[methodName].apply(self, args);
		});
	};
}

function renderSettingsTabLoading(ctrl, sec) {
	if (!ctrl.bodyEl) return;
	ctrl.bodyEl.innerHTML = '<div class="zora-settings-grid"><article class="bento-card zora-set-card" style="grid-column:1 / -1;" data-zora-tab-loading="' + esc(sec) + '"><div class="zora-empty"><div class="spinning">' + esc(L('正在加载设置…', 'Loading settings…')) + '</div></div></article></div>';
}

function renderSettingsTabError(ctrl, sec, err) {
	if (!ctrl.bodyEl) return;
	var msg = (err && err.message) ? String(err.message) : L('未知错误', 'Unknown error');
	ctrl.bodyEl.innerHTML = '<div class="zora-settings-grid"><article class="bento-card zora-set-card" style="grid-column:1 / -1;" data-zora-tab-error="' + esc(sec) + '"><div class="zora-empty">' + esc(L('设置页加载失败：', 'Failed to load settings: ')) + esc(msg) + '<div style="margin-top:12px;"><button type="button" class="btn-tactile" id="zora-settings-tab-retry" data-zora-tab-retry="' + esc(sec) + '">' + esc(L('重试', 'Retry')) + '</button></div></div></article></div>';
	var retry = ctrl.byId ? ctrl.byId('zora-settings-tab-retry') : null;
	if (retry && typeof retry.addEventListener === 'function') {
		retry.addEventListener('click', function() { ctrl.switchSection(sec, false, true); });
	}
}

var settingsProto = {
	SECTIONS: getSections(),
	getSections: getSections,
	normalizeSection: normalizeSection,

	create: function(opts) {
		var self = Object.create(this);
		self.opts = opts || {}; self.section = normalizeSection(opts && opts.section); self.currentVersion = '4.6.2';
		self.cache = { devices: [], apps: [], wgConfigs: {} };
		self._ipCatSeq = 0; self._updPollTimer = null; self._geoipPollTimer = null; self._logsPollTimer = null; self._logsSearchTimer = null; self._logsReqSeq = 0;
		self._logsSubtab = 'events';
		self._logsState = { level: 'all', source: 'all', q: '', auto: false, debug: false, items: [], counts: {}, sources: {}, total: 0, limit: 200 };
		self._dnsLogReqSeq = 0; self._dnsLogSearchTimer = null;
		self._dnsLogState = { q: '', client: '', status: 'all', qtype: 'all', offset: 0, limit: 50, total: 0, matched: 0, max_rows: 2000, stats: {}, entries: [], running: true };
		self._flowLogReqSeq = 0; self._flowLogSearchTimer = null;
		self._flowLogState = { q: '', client: '', mode: 'all', proto: 'all', app: '', offset: 0, limit: 50, total: 0, matched: 0, max_rows: 2000, stats: {}, entries: [], running: true };
		self.geoipData = {};
		self.caps = {};
		self._renderSeq = 0;
		self._destroyed = false;
		self._shellMounted = false;
		self._lastSectionRenderTs = 0;
		self._mountedLang = '';
		self.wallpaperMeta = null; self._wpFetched = false; self.rootEl = null; self.bodyEl = null; self.pillsEl = null;
		self._onOpenLogs = function(ev) {
			var d = (ev && ev.detail) || {};
			self.openLogsSubtab(d.subtab || d.tab || 'events');
		};
		self._onOpenSettings = function(ev) {
			var d = (ev && ev.detail) || {};
			var sec = normalizeSection(d.tab || d.section || 'appearance');
			if (d.anchor) window._zoraSettingsAnchor = (typeof d.anchor === 'string') ? { id: d.anchor } : d.anchor;
			if (d.focus) window.__zoraPendingSettingsFocus = String(d.focus);
			if (self.hostEl && !self.hostEl.hidden) {
				if (self.section !== sec) self.switchSection(sec, false);
				else {
					if (sec === 'modules' && typeof window !== 'undefined' && window.__zoraPendingModuleConfig) self.renderSection('modules', true);
					self._consumePendingAnchor(); self._consumePendingFocus();
				}
			} else if (!(self.ov || (self.opts && self.opts.ov))) {
				window.dispatchEvent(new CustomEvent('zora:navigate', { detail: { sub: 'settings:' + sec } }));
				if (self.opts && typeof self.opts.onSectionChange === 'function') self.opts.onSectionChange(sec);
			}
		};
		window.addEventListener('zora:open-logs', self._onOpenLogs);
		window.addEventListener('zora:open-settings', self._onOpenSettings);
		return self;
	},

	getCaps: function() {
		if (this.caps && typeof this.caps === 'object' && Object.keys(this.caps).length) return this.caps;
		if (this.ov && this.ov.capabilities && typeof this.ov.capabilities === 'object') return this.ov.capabilities;
		return {};
	},

	openLogsSubtab: function(subtab) {
		if (this._destroyed) return;
		var sub = normalizeLogsSubtab(subtab);
		window._zoraPendingLogsSubtab = sub;
		this._logsSubtab = sub;
		if (this.hostEl && !this.hostEl.hidden) {
			if (this.section !== 'logs') this.switchSection('logs', false);
			else if (_settingsTabModules.logs) this.switchLogsSubtab(sub);
			else this.renderSection('logs', false);
		} else {
			window.dispatchEvent(new CustomEvent('zora:navigate', { detail: { sub: 'settings:logs' } }));
			if (this.opts && typeof this.opts.onSectionChange === 'function') this.opts.onSectionChange('logs');
		}
	},

	mount: function(hostEl, initialSection) {
		var self = this;
		try {
			var pendingLogs = sessionStorage.getItem('zora_pending_logs_subtab');
			if (pendingLogs) {
				sessionStorage.removeItem('zora_pending_logs_subtab');
				window._zoraPendingLogsSubtab = normalizeLogsSubtab(pendingLogs);
				this._logsSubtab = window._zoraPendingLogsSubtab;
			}
			var pendingAncRaw = sessionStorage.getItem('zora_pending_anchor');
			if (pendingAncRaw) {
				sessionStorage.removeItem('zora_pending_anchor');
				var pendingAnc = JSON.parse(pendingAncRaw);
				if (pendingAnc && pendingAnc.anchor) window._zoraSettingsAnchor = { id: String(pendingAnc.anchor) };
			}
			var pendingMod = sessionStorage.getItem('zora_pending_module_config');
			if (pendingMod) {
				sessionStorage.removeItem('zora_pending_module_config');
				window.__zoraPendingModuleConfig = String(pendingMod);
			}
		} catch (e) {}
		var targetSec = normalizeSection(initialSection || this.section);
		var alreadyMounted = !!(this._shellMounted && this.hostEl === hostEl && this.rootEl && this.rootEl.parentNode === hostEl && this.bodyEl && this._mountedLang === zi18n.getLang());
		this.hostEl = hostEl;
		if (!this._boundGlobalSync) {
			this._boundGlobalSync = true;
			if (this._evAbort) { try { this._evAbort.abort(); } catch (e) {} }
			this._evAbort = (typeof AbortController === 'function') ? new AbortController() : null;
			var evSig = this._evAbort ? { signal: this._evAbort.signal } : undefined;
			var syncApp = function() {
				if (self._destroyed) return;
				if (self.section === 'appearance' && self.bodyEl && self.hostEl && !self.hostEl.hidden && _settingsTabModules.appearance)
					self.syncAppearanceSegments();
			};
			var onPollChanged = function(ev) {
				if (self._destroyed) return;
				syncApp();
				var k = ev && ev.detail && ev.detail.key;
				if (_settingsTabModules.logs && (!k || k === 'evlog_poll_sec')) self.syncLogsPollTimer();
			};
			window.addEventListener('zora:theme-changed', syncApp, evSig);
			window.addEventListener('zora:poll-changed', onPollChanged, evSig);
			window.addEventListener('zora:slow-poll-changed', syncApp, evSig);
			window.addEventListener('zora:wallpaper-changed', syncApp, evSig);
			window.addEventListener('zora:surface-changed', syncApp, evSig);
			window.addEventListener('zora:palette-changed', syncApp, evSig);
			window.addEventListener('zora:byte-unit-changed', syncApp, evSig);
			window.addEventListener('zora:settings-anchor', function(ev) {
				if (self._destroyed) return;
				var d = ev && ev.detail;
				if (d && d.id) window._zoraSettingsAnchor = d;
				if (self.hostEl && !self.hostEl.hidden) self._consumePendingAnchor();
			}, evSig);
			window.addEventListener('zora:lang-changed', function() { if (self._destroyed) return; if (self.hostEl && !self.hostEl.hidden) { self.buildShell(); self._shellMounted = true; self.switchSection(self.section, true); } }, evSig);
			window.addEventListener('zora:subview-changed', function(ev) {
				if (self._destroyed) return;
				if ((ev && ev.detail ? ev.detail : {}).sub !== 'settings') {
					if (self._updPollTimer) { clearInterval(self._updPollTimer); self._updPollTimer = null; }
					self.stopLogsPoll(); self.stopGeoipPoll(); self.stopModulesViewer();
				}
			}, evSig);
		}
		if (!this._verFetched) {
			this._verFetched = true;
			safeCall(callUpdateCheck('0')).then(function(res) {
				if (res && res.current) {
					self.currentVersion = String(res.current);
					var sub = self.byId('zora-settings-sub');
					if (sub) sub.textContent = 'Zora v' + self.currentVersion + ' · OpenWrt';
				}
			});
		}
		if (alreadyMounted) {
			this.syncPills();
			this.updateDirtyBar();
			if (targetSec && targetSec !== this.section) {
				this.switchSection(targetSec, true);
			} else if (this.bodyEl.childNodes && this.bodyEl.childNodes.length > 0) {
				// Keep existing DOM, form state, filters, and scroll intact when returning to the same tab.
				if (this.section === 'modules' && typeof window !== 'undefined' && window.__zoraPendingModuleConfig) {
					this.renderSection('modules', true);
				} else if (this.section === 'logs' && _settingsTabModules.logs && typeof this.syncLogsPollTimer === 'function') {
					this.syncLogsPollTimer();
				} else if (!this.hasDirtyChanges() && (Date.now() - (this._lastSectionRenderTs || 0)) > 60000) {
					this.renderSection(this.section, true);
				}
				this._consumePendingAnchor();
				this._consumePendingFocus();
			} else {
				this.section = targetSec;
				this.switchSection(this.section, true);
			}
			return this.rootEl;
		}
		this.section = targetSec;
		this.buildShell();
		this._shellMounted = true;
		this.switchSection(this.section, true);
		return this.rootEl;
	},

	buildShell: function() {
		var self = this;
		this._mountedLang = zi18n.getLang();
		this.hostEl.innerHTML = '';
		var backBtn = E('button', {
			type: 'button', 'class': 'btn-tactile', id: 'zora-settings-back',
			click: function() {
				var goBack = function() { if (self._updPollTimer) { clearInterval(self._updPollTimer); self._updPollTimer = null; } self.stopLogsPoll(); self.stopGeoipPoll(); self.stopModulesViewer(); if (self.opts.onBack) self.opts.onBack(); };
				if (self.hasDirtyChanges()) {
					self.confirmDiscard(
						goBack,
						'当前页面有未保存的设置更改，确定放弃并返回总览吗？',
						'You have unsaved settings on this tab. Discard changes and return to Dashboard?',
						'放弃并返回',
						'Discard & Leave'
					);
					return;
				}
				goBack();
			}
		});
		backBtn.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/></svg><span>' + esc(L('返回总览', 'Overview')) + '</span>';
		var header = E('header', { 'class': 'zora-settings-header bento-card' }, [
			E('div', { 'class': 'zora-settings-title-row' }, [
				backBtn,
				E('div', { 'class': 'zora-settings-heading' }, [
					E('h1', { 'class': 'zora-settings-title' }, L('Zora 设置', 'Zora Settings')),
					E('p', { 'class': 'zora-settings-sub', id: 'zora-settings-sub' }, 'Zora v' + (this.currentVersion || '4.6.2') + ' · OpenWrt')
				])
			]),
			this.pillsEl = E('nav', { 'class': 'zora-settings-pills', 'aria-label': L('设置分组', 'Settings sections') }, getSections().map(function(sec) {
				return E('button', {
					type: 'button', 'class': 'zora-ws-tab' + (sec.id === self.section ? ' is-active' : ''),
					'data-sec-id': sec.id, click: function() { self.switchSection(sec.id); }
				}, sec.label);
			}))
		]);
		this.bodyEl = E('div', { 'class': 'zora-settings-body', id: 'zora-settings-body' });
		if (!this.bodyEl._zoraDirtyBound) {
			this.bodyEl._zoraDirtyBound = true;
			var SKIP_DIRTY = { 'zora-g-ip-filter': 1, 'zora-evlog-q': 1, 'zora-dnslog-q': 1, 'zora-dnslog-qtype': 1, 'zora-flowlog-q': 1, 'zora-flowlog-proto': 1, 'zora-sig-search': 1, 'zora-wp-url-inp': 1, 'zora-geoip-custom-url': 1, 'zora-nt-type': 1, 'zora-nt-name': 1, 'zora-nt-url': 1, 'zora-nt-token': 1, 'zora-nt-chat': 1, 'zora-ad-excl-search': 1, 'zora-ad-excl-input': 1, 'zora-dp-name': 1, 'zora-dp-group': 1, 'zora-dp-url': 1, 'zora-ds-host': 1, 'zora-ds-port': 1, 'zora-ds-region': 1, 'zora-q-dev': 1, 'zora-q-app': 1, 'zora-q-dscp': 1 };
			var DIRTY_SAVE_IDS = { 'zora-g-auto-save': 1, 'zora-q-game-save': 1, 'zora-wg-save-cfg': 1, 'zora-nt-events-save': 1, 'zora-ad-set-save': 1, 'zora-dg-save': 1, 'zora-ac-save': 1, 'zora-sp-save': 1, 'zora-geoip-save': 1 };
			var findCardSaveBtn = function(card) {
				if (!card || !card.querySelectorAll) return null;
				var btns = card.querySelectorAll('.btn-tactile.is-primary:not([disabled])');
				for (var i = 0; i < btns.length; i++) {
					if (btns[i].id && DIRTY_SAVE_IDS[btns[i].id]) return btns[i];
				}
				return null;
			};
			var markDirty = function(ev) {
				var t = ev.target;
				if (!t || !t.closest) return;
				var tag = (t.tagName || '').toLowerCase();
				if ((tag !== 'input' && tag !== 'select' && tag !== 'textarea') || t.type === 'search' || t.type === 'file' || SKIP_DIRTY[t.id]) return;
				var card = t.closest('.zora-set-card'), saveBtn = findCardSaveBtn(card);
				if (saveBtn) {
					saveBtn.classList.add('is-dirty');
					self.updateDirtyBar();
				}
			};
			this.bodyEl.addEventListener('input', markDirty);
			this.bodyEl.addEventListener('change', markDirty);
		}
		this.bodyEl.addEventListener('change', function(ev) {
			var inp = ev.target;
			if (!inp || inp.type !== 'checkbox' || !inp.closest) return;
			var pill = inp.closest('.zora-check-pill');
			if (pill) pill.classList.toggle('is-on', !!inp.checked);
		});
		var dirtyBar = E('div', { 'class': 'zora-dirty-bar', id: 'zora-dirty-bar', role: 'status', 'aria-live': 'polite', 'aria-hidden': 'true' }, [
			E('span', { 'class': 'zora-dirty-bar-dot', 'aria-hidden': 'true' }),
			E('span', { 'class': 'zora-dirty-bar-lbl', id: 'zora-dirty-bar-lbl' }, L('有未保存更改', 'Unsaved changes')),
			E('button', { type: 'button', 'class': 'btn-ghost is-sm', id: 'zora-dirty-bar-revert', click: function() { self.revertDirtyChanges(); } }, L('还原', 'Revert')),
			E('button', { type: 'button', 'class': 'btn-tactile is-primary is-sm', id: 'zora-dirty-bar-save', click: function() { self.saveDirtyCards(); } }, L('保存', 'Save'))
		]);
		this.rootEl = E('section', { 'class': 'zora-settings-shell' }, [header, this.bodyEl, dirtyBar]);
		this.hostEl.appendChild(this.rootEl);
	},

	byId: function(id) { return (this.hostEl && this.hostEl.querySelector('[id="' + id + '"]')) || dom.byId(id); },

	updateDirtyBar: function() {
		var bar = (this.rootEl && this.rootEl.querySelector ? this.rootEl.querySelector('#zora-dirty-bar') : null) || document.getElementById('zora-dirty-bar');
		if (!bar) return;
		var cards = [];
		if (this.bodyEl) {
			this.bodyEl.querySelectorAll('.btn-tactile.is-primary.is-dirty').forEach(function(btn) {
				var card = (btn.closest && btn.closest('.zora-set-card')) || btn;
				if (cards.indexOf(card) === -1) cards.push(card);
			});
		}
		var n = cards.length;
		var lbl = (bar.querySelector && bar.querySelector('.zora-dirty-bar-lbl')) || document.getElementById('zora-dirty-bar-lbl');
		if (n > 0) {
			if (lbl) lbl.textContent = L('有 ' + n + ' 张卡片未保存', n + ' unsaved card' + (n === 1 ? '' : 's'));
			bar.classList.add('is-open');
			bar.setAttribute('aria-hidden', 'false');
		} else {
			if (lbl) lbl.textContent = L('有未保存更改', 'Unsaved changes');
			bar.classList.remove('is-open');
			bar.setAttribute('aria-hidden', 'true');
		}
	},

	hasDirtyChanges: function() {
		return !!(this.bodyEl && this.bodyEl.querySelector('.btn-tactile.is-primary.is-dirty'));
	},

	clearDirtyMarks: function() {
		if (!this.bodyEl) return;
		this.bodyEl.querySelectorAll('.btn-tactile.is-primary.is-dirty').forEach(function(btn) { btn.classList.remove('is-dirty'); });
	},

	clearDirtyState: function() {
		this.clearDirtyMarks();
		this.updateDirtyBar();
	},

	confirmDiscard: function(onConfirm, msgZh, msgEn, okZh, okEn) {
		var self = this;
		return zConfirm(L(msgZh || '当前页面有未保存的设置更改，确定放弃吗？', msgEn || 'You have unsaved settings on this tab. Discard changes?'), {
			title: L('放弃未保存更改', 'Discard Unsaved Changes'),
			confirmText: L(okZh || '放弃更改', okEn || 'Discard'),
			danger: true
		}).then(function(ok) {
			if (!ok) return false;
			self.clearDirtyState();
			if (typeof onConfirm === 'function') onConfirm();
			return true;
		});
	},

	destroy: function() {
		this._destroyed = true;
		this._shellMounted = false;
		this._renderSeq++;
		if (this._evAbort) { try { this._evAbort.abort(); } catch (e) {} this._evAbort = null; }
		this._boundGlobalSync = false;
		if (this._colorPicker) { try { this._colorPicker.close(); } catch (e) {} this._colorPicker = null; }
		if (this._onOpenLogs) { window.removeEventListener('zora:open-logs', this._onOpenLogs); this._onOpenLogs = null; }
		if (this._onOpenSettings) { window.removeEventListener('zora:open-settings', this._onOpenSettings); this._onOpenSettings = null; }
		if (this._onGuardComboDocDown) { try { document.removeEventListener('pointerdown', this._onGuardComboDocDown, true); } catch (e) {} this._onGuardComboDocDown = null; }
		if (this._dirtyObserver) { try { this._dirtyObserver.disconnect(); } catch (e) {} this._dirtyObserver = null; }
		if (this._updPollTimer) { clearInterval(this._updPollTimer); this._updPollTimer = null; }
		this.stopGeoipPoll();
		this.stopLogsPoll();
		this.stopModulesViewer();
		this.clearDirtyState();
		var bar = (this.rootEl && this.rootEl.querySelector ? this.rootEl.querySelector('#zora-dirty-bar') : null) || document.getElementById('zora-dirty-bar');
		if (bar && bar.parentNode) bar.parentNode.removeChild(bar);
	},

	revertDirtyChanges: function() {
		if (this._destroyed) return Promise.resolve();
		this.clearDirtyState();
		return this.renderSection(this.section, true);
	},

	saveDirtyCards: function() {
		if (this.bodyEl) {
			this.bodyEl.querySelectorAll('.btn-tactile.is-primary.is-dirty').forEach(function(btn) { if (!btn.disabled) btn.click(); });
		}
		this.updateDirtyBar();
	},

	_consumePendingAnchor: function() {
		var pending = window._zoraSettingsAnchor;
		if (!pending || !this.hostEl || this.hostEl.hidden) return;
		var targetId = typeof pending === 'string' ? pending : (pending && pending.id ? String(pending.id) : '');
		if (!targetId) return;
		var el = this.hostEl.querySelector('[id="' + targetId.replace(/"/g, '\\"') + '"]');
		if (!el) return;
		window._zoraSettingsAnchor = null;
		requestAnimationFrame(function() {
			var behavior = dom.prefersReducedMotion() ? 'auto' : 'smooth';
			try { el.scrollIntoView({ behavior: behavior, block: 'start' }); } catch (e) { try { el.scrollIntoView(); } catch (e2) {} }
			el.classList.remove('zora-anchor-flash');
			void el.offsetWidth;
			el.classList.add('zora-anchor-flash');
			setTimeout(function() { el.classList.remove('zora-anchor-flash'); }, 1800);
		});
	},

	_consumePendingFocus: function() {
		var focusId = window.__zoraPendingSettingsFocus;
		if (!focusId || !this.hostEl || this.hostEl.hidden) return;
		var safeId = String(focusId).replace(/"/g, '\\"');
		var el = this.hostEl.querySelector('[id="' + safeId + '"]') || document.getElementById(String(focusId));
		if (!el) return;
		window.__zoraPendingSettingsFocus = null;
		var wrap = (el.closest && el.closest('.zora-field, .switch-row, .zora-compact-row')) || el;
		requestAnimationFrame(function() {
			var behavior = dom.prefersReducedMotion() ? 'auto' : 'smooth';
			try { el.scrollIntoView({ behavior: behavior, block: 'center' }); } catch (e) { try { el.scrollIntoView(); } catch (e2) {} }
			try {
				if (!el.disabled && typeof el.focus === 'function') el.focus({ preventScroll: true });
			} catch (e) {
				try { if (!el.disabled && typeof el.focus === 'function') el.focus(); } catch (e2) {}
			}
			wrap.classList.remove('is-focus-pulse');
			void wrap.offsetWidth;
			wrap.classList.add('is-focus-pulse');
			setTimeout(function() { wrap.classList.remove('is-focus-pulse'); }, 1900);
		});
	},

	paintPreservingScroll: function(silent, paintFn) {
		var hadAnchor = !!(window._zoraSettingsAnchor || window.__zoraPendingSettingsFocus);
		if (!silent || hadAnchor) {
			paintFn();
			this._consumePendingAnchor();
			this._consumePendingFocus();
			return;
		}
		var prevScroll = window.scrollY || document.documentElement.scrollTop || 0;
		paintFn();
		window.scrollTo(0, prevScroll);
		if (window.requestAnimationFrame) {
			window.requestAnimationFrame(function() { window.scrollTo(0, prevScroll); });
		}
	},

	syncPills: function() {
		if (!this.pillsEl) return;
		var sec = this.section, activeBtn = null;
		this.pillsEl.querySelectorAll('[data-sec-id]').forEach(function(btn) {
			var on = btn.getAttribute('data-sec-id') === sec;
			btn.classList.toggle('is-active', on);
			if (on) activeBtn = btn;
		});
		if (activeBtn && activeBtn.scrollIntoView) {
			activeBtn.scrollIntoView({ block: 'nearest', inline: 'center' });
			if (window.requestAnimationFrame) window.requestAnimationFrame(function() { if (activeBtn.scrollIntoView) activeBtn.scrollIntoView({ block: 'nearest', inline: 'center' }); });
		}
	},

	renderSection: function(sec, silent) {
		var self = this;
		if (this._destroyed) return Promise.resolve();
		var name = SECTION_RENDERERS[sec];
		if (!name) return Promise.resolve();
		var reqId = ++this._renderSeq;
		this.clearDirtyState();
		var loaded = _settingsTabModules[sec];
		if (loaded && typeof loaded[name] === 'function') {
			if (this._destroyed || reqId !== this._renderSeq) return Promise.resolve();
			try {
				this._lastSectionRenderTs = Date.now();
				var r = loaded[name].call(this, silent);
				if (this._destroyed || reqId !== this._renderSeq) return Promise.resolve();
				return Promise.resolve(r);
			} catch (err) {
				if (!this._destroyed && reqId === this._renderSeq) renderSettingsTabError(this, sec, err);
				return Promise.resolve();
			}
		}
		renderSettingsTabLoading(this, sec);
		var reqSec = sec;
		return loadSettingsTab(sec).then(function(mod) {
			if (self._destroyed || reqId !== self._renderSeq || self.section !== reqSec) return;
			var fn = (mod && typeof mod[name] === 'function') ? mod[name] : self[name];
			if (typeof fn !== 'function') throw new Error('Settings renderer missing: ' + sec + '.' + name);
			self._lastSectionRenderTs = Date.now();
			return Promise.resolve(fn.call(self, silent)).then(function(res) {
				if (!self._destroyed && reqId === self._renderSeq && self.section === reqSec) {
					self._consumePendingAnchor();
					self._consumePendingFocus();
				}
				return res;
			});
		}).catch(function(err) {
			if (self._destroyed || reqId !== self._renderSeq || self.section !== reqSec) return;
			renderSettingsTabError(self, reqSec, err);
			return Promise.resolve();
		});
	},

	stopGeoipPoll: function() {
		if (this._geoipPollTimer) { clearInterval(this._geoipPollTimer); this._geoipPollTimer = null; }
	},

	// Lightweight orchestrator-owned stop so switching away from another tab
	// never forces the lazy logs module to load; delegate if it is already loaded.
	stopLogsPoll: function() {
		if (this._logsPollTimer) { clearInterval(this._logsPollTimer); this._logsPollTimer = null; }
		var loaded = _settingsTabModules.logs;
		if (loaded && typeof loaded.stopLogsPoll === 'function') {
			try { loaded.stopLogsPoll.call(this); } catch (e) {}
		}
	},

	stopModulesViewer: function() {
		var loaded = _settingsTabModules.modules;
		if (loaded && typeof loaded.stopModulesViewer === 'function') {
			try { loaded.stopModulesViewer.call(this); } catch (e) {}
		}
	},

	switchSection: function(rawSec, silent, forceDiscard) {
		if (this._destroyed) return Promise.resolve();
		var self = this, sec = normalizeSection(rawSec);
		if (!silent && !forceDiscard && this.section && this.section !== sec && this.hasDirtyChanges()) {
			this.confirmDiscard(
				function() { self.switchSection(sec, false, true); },
				'当前页面有未保存的设置更改，确定放弃并切换标签页吗？',
				'You have unsaved settings on this tab. Discard changes and switch?',
				'放弃并切换',
				'Discard & Switch'
			);
			return;
		}
		if (this._colorPicker) { try { this._colorPicker.close(); } catch (e) {} this._colorPicker = null; }
		var changed = !!(this.section && this.section !== sec);
		if (changed) {
			this.clearDirtyState();
		}
		if (this.section === 'system' && sec !== 'system' && this._updPollTimer) { clearInterval(this._updPollTimer); this._updPollTimer = null; }
		if (sec !== 'feeds') this.stopGeoipPoll();
		if (sec !== 'logs') this.stopLogsPoll();
		if (sec !== 'modules') this.stopModulesViewer();
		this.section = sec;
		this.syncPills();
		if (!silent && this.opts.onSectionChange) this.opts.onSectionChange(sec);
		var hadPendingJump = !!(window._zoraSettingsAnchor || window.__zoraPendingSettingsFocus);
		var renderPromise = this.renderSection(sec, silent);
		if (!silent && changed && !hadPendingJump) window.scrollTo(0, 0);
		if (this.bodyEl) triggerTransientAnim(this.bodyEl, 'zora-sec-enter', ['zora-sec-enter'], 260);
		return renderPromise;
	}
};

Object.keys(TAB_METHODS).forEach(function(tabKey) {
	TAB_METHODS[tabKey].forEach(function(methodName) {
		if (!Object.prototype.hasOwnProperty.call(settingsProto, methodName))
			settingsProto[methodName] = lazySettingsMethod(tabKey, methodName);
	});
});

var parseGameExprPreview = S.parseGameExprPreview, normGameMode = S.normGameMode;
var hexToRgb = S.hexToRgb, rgbToHex = S.rgbToHex, rgbToHsv = S.rgbToHsv, hsvToRgb = S.hsvToRgb, hsvToHex = S.hsvToHex, hexToHsv = S.hexToHsv;

return baseclass.extend(settingsProto);
