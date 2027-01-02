'use strict';
'require baseclass';
'require zora.dom as dom';
'require zora.i18n as zi18n';
'require zora.rpc as zrpc';
'require zora.icons as zicons';
'require zora.ui_controls as zui';
'require zora.overview.format as F';

var esc = dom.esc, asArr = dom.asArr, hRow = dom.row;
var safeCall = zrpc.safeCall, fmtBytes = zrpc.fmtBytes;
var T = F.T, Ltxt = F.Ltxt, hBtn = F.hBtn, bindActivate = F.bindActivate, syncSegSlidersSafe = F.syncSegSlidersSafe;
var fmtBytesCompact = F.fmtBytesCompact, ingressTagHtml = F.ingressTagHtml;

function normalizeCustomBound(raw) {
	var s = String(raw || '').trim();
	var m = /^(\d{4}-\d{2}-\d{2})(?:\s+(\d{2}))?$/.exec(s);
	if (!m) return '';
	if (typeof zui.parseYmd === 'function' && !zui.parseYmd(m[1])) return '';
	if (m[2] != null) {
		var hr = Number(m[2]);
		if (hr < 0 || hr > 23) return '';
		return m[1] + ' ' + m[2];
	}
	return m[1];
}

function hasCustomHourBounds(scope) {
	return !!(scope && scope.kind === 'range' && scope.range === 'custom' &&
		(/\s+\d{2}$/.test(String(scope.cs || '').trim()) || /\s+\d{2}$/.test(String(scope.ce || '').trim())));
}

function rangeTitle(range, cs, ce) {
	if (range === 'today') return Ltxt('今日', 'Today');
	if (range === 'yesterday') return Ltxt('昨天', 'Yesterday');
	if (range === 'this_week') return Ltxt('本周', 'This Week');
	if (range === 'week' || range === '7d') return Ltxt('近 7 天', 'Last 7 Days');
	if (range === 'this_month') return Ltxt('本月', 'This Month');
	if (range === '30d') return Ltxt('近 30 天', 'Last 30 Days');
	if (range === 'all') return Ltxt('全部时间', 'All Time');
	if (range === 'custom' && cs && ce) return String(cs) + ' ~ ' + String(ce);
	return Ltxt('当前范围', 'Selected Range');
}

function ledgerRangeOf(scope) {
	if (!scope) return 'total';
	if (scope.kind === 'bar') {
		var k = String(scope.key || '').trim();
		if (/^\d{4}-\d{2}-\d{2}\s+\d{2}$/.test(k)) return k.slice(0, 10);
		if (/^\d{4}-\d{2}-\d{2}$/.test(k)) return k;
	}
	var r = scope.range || 'today';
	if (r === 'custom') {
		var s = normalizeCustomBound(scope.cs).slice(0, 10);
		var e = normalizeCustomBound(scope.ce).slice(0, 10);
		if (s && e) {
			if (s > e) { var sw = s; s = e; e = sw; }
			return s === e ? s : (s + '..' + e);
		}
		return 'today';
	}
	if (r === 'week') return '7d';
	if (r === 'all') return 'total';
	return r;
}

function appStatsCallFor(scope) {
	if (!scope) return zrpc.callAppStats('today');
	if (scope.kind === 'bar') {
		var k = String(scope.key || '').trim();
		if (/^\d{4}-\d{2}-\d{2}\s+\d{2}$/.test(k) || /^\d{4}-\d{2}-\d{2}$/.test(k)) return zrpc.callAppStats('custom', k, k);
	}
	var r = scope.range || 'today';
	if (r === 'custom') {
		var cs = normalizeCustomBound(scope.cs), ce = normalizeCustomBound(scope.ce);
		if (cs && ce) {
			var csCmp = cs.length === 10 ? (cs + ' 00') : cs;
			var ceCmp = ce.length === 10 ? (ce + ' 23') : ce;
			if (csCmp > ceCmp) { var sw = cs; cs = ce; ce = sw; }
			return zrpc.callAppStats('custom', cs, ce);
		}
		return zrpc.callAppStats('today');
	}
	return zrpc.callAppStats(r);
}

return baseclass.extend({
	mountTrendDrawer: function() {
		var old = dom.byId('zora-trend-drawer');
		if (old) old.remove();
		var self = this, host = dom.byId('zora-overlays-root') || document.body;
		var drawer = E('aside', { 'class': 'glass-drawer glass-overlay-panel zora-trend-drawer', 'id': 'zora-trend-drawer', 'aria-label': Ltxt('历史流量排行', 'Traffic Rankings') }, [
			E('div', { 'class': 'sheet-grabber', 'aria-hidden': 'true' }),
			E('div', { 'id': 'zora-td-content', 'class': 'zora-td-content' })
		]);
		host.appendChild(drawer);
		if (window.ZoraShell && window.ZoraShell.bindSheetSwipe) window.ZoraShell.bindSheetSwipe(drawer, function() { self.closeTrendDrawer(true); });
		this.trendDrawerEl = drawer;
	},

	_prepareTrendDrawerOpen: function() {
		var self = this;
		if (!this.trendDrawerEl) return false;
		if (window.ZoraShell && window.ZoraShell.bindSheetSwipe) window.ZoraShell.bindSheetSwipe(this.trendDrawerEl, function() { self.closeTrendDrawer(true); });
		var alreadyOpen = !!(this.trendDrawerEl && this.trendDrawerEl.classList.contains('is-open'));
		if (!alreadyOpen) {
			if (window.ZoraShell) window.ZoraShell.closeOverlays();
			else {
				this.closeInspector(false); this.closeWidgetDrawer(false); this.closeTimeSliceDrawer(false); this.closeRangePopover(false);
				if (this.zwidgets) this.zwidgets.closeAllOverlays(false);
				if (this.zproxymap) this.zproxymap.closeOverlays(false);
			}
			var oldCal = dom.byId('zora-td-cal-host');
			if (oldCal && typeof oldCal._zoraCalDestroy === 'function') oldCal._zoraCalDestroy();
			var oldBox = dom.byId('zora-td-content');
			if (oldBox) oldBox.innerHTML = '';
			this._trendDrawerCalOpen = false;
			this._trendDrawerComputed = null;
		}
		this.trendDrawerSort = this.trendDrawerSort || 'total';
		this.trendDrawerTab = this.trendDrawerTab || 'clients';
		this.trendDrawerProxyKind = this.trendDrawerProxyKind || 'groups';
		var scrim = dom.byId('zora-scrim');
		if (scrim) scrim.classList.add('is-open');
		document.body.classList.add('zora-overlay-lock');
		this.trendDrawerEl.classList.add('is-open');
		return true;
	},

	openTrendDrawer: function(idx) {
		var st = this._trendState, self = this;
		if (!st || !st.pts || !st.pts.length || !this._prepareTrendDrawerOpen()) return;
		var clampedIdx = Math.max(0, Math.min(st.pts.length - 1, Number(idx) || 0)), item = st.pts[clampedIdx];
		if (!item) return;
		var keyStr = String((item.pt && item.pt.key) || '').trim();
		var isHour = /^\d{4}-\d{2}-\d{2}\s+\d{2}$/.test(keyStr);
		var isDay = /^\d{4}-\d{2}-\d{2}$/.test(keyStr);
		var scope = {
			kind: 'bar',
			idx: clampedIdx,
			item: item,
			key: keyStr,
			isHour: isHour,
			isDay: isDay,
			label: this.formatTrendDetailTitle(item.pt.label),
			scopeId: 'bar:' + keyStr + ':' + clampedIdx
		};
		this.trendDrawerIdx = clampedIdx;
		this._trendDrawerBarOrigin = clampedIdx;
		var reqSeq = ++this._trendDrawerSeq;
		this._trendDrawerData = { scope: scope, idx: clampedIdx, item: item, res: null, loading: true, appsRes: null, appsLoading: false, proxyRes: null, proxyLoading: false };
		this.renderTrendDrawerBody();

		var wantOpts = { want_1s: this.wants1sSampling() };
		var rpcCall = isHour ? zrpc.callTrafficLive('custom', '', keyStr, keyStr, undefined, undefined, wantOpts)
			: (isDay ? zrpc.callTrafficLive('day', keyStr, '', '', undefined, undefined, wantOpts)
			: zrpc.callTrafficLive(this.trafficRange || 'today', '', this.trafficRange === 'custom' ? (this.customStart || '') : '', this.trafficRange === 'custom' ? (this.customEnd || '') : '', undefined, undefined, wantOpts));
		safeCall(rpcCall).then(function(res) {
			if (reqSeq !== self._trendDrawerSeq || !self.trendDrawerEl || !self.trendDrawerEl.classList.contains('is-open')) return;
			if (!self._trendDrawerData || self._trendDrawerData.scope.scopeId !== scope.scopeId) return;
			self._trendDrawerData.res = res || {};
			self._trendDrawerData.loading = false;
			self.renderTrendDrawerBody();
			self._ensureTrendDrawerTabData(reqSeq);
		});
	},

	openTrendDrawerRange: function(range, cs, ce) {
		var self = this;
		if (!this._prepareTrendDrawerOpen()) return;
		var r = range || this.trafficRange || 'today';
		var useCs = '', useCe = '';
		if (r === 'custom') {
			useCs = normalizeCustomBound(cs != null ? cs : (this.customStart || ''));
			useCe = normalizeCustomBound(ce != null ? ce : (this.customEnd || ''));
			if (useCs && useCe) {
				var csCmp = useCs.length === 10 ? (useCs + ' 00') : useCs;
				var ceCmp = useCe.length === 10 ? (useCe + ' 23') : useCe;
				if (csCmp > ceCmp) { var sw = useCs; useCs = useCe; useCe = sw; }
			} else {
				r = 'today';
				useCs = '';
				useCe = '';
			}
		}
		var scope = {
			kind: 'range',
			range: r,
			cs: useCs,
			ce: useCe,
			isHour: false,
			isDay: false,
			label: rangeTitle(r, useCs, useCe),
			scopeId: 'range:' + r + ':' + useCs + ':' + useCe
		};
		this.trendDrawerIdx = null;
		var reqSeq = ++this._trendDrawerSeq;
		this._trendDrawerData = { scope: scope, idx: null, item: null, res: null, loading: true, appsRes: null, appsLoading: false, proxyRes: null, proxyLoading: false };
		this.renderTrendDrawerBody();

		var wantOpts = { want_1s: this.wants1sSampling() };
		safeCall(zrpc.callTrafficLive(r, '', useCs, useCe, undefined, undefined, wantOpts)).then(function(res) {
			if (reqSeq !== self._trendDrawerSeq || !self.trendDrawerEl || !self.trendDrawerEl.classList.contains('is-open')) return;
			if (!self._trendDrawerData || self._trendDrawerData.scope.scopeId !== scope.scopeId) return;
			self._trendDrawerData.res = res || {};
			self._trendDrawerData.loading = false;
			self.renderTrendDrawerBody();
			self._ensureTrendDrawerTabData(reqSeq);
		});
	},

	_ensureTrendDrawerTabData: function(reqSeq) {
		var self = this, data = this._trendDrawerData;
		if (!data || !data.scope) return;
		var seq = reqSeq != null ? reqSeq : this._trendDrawerSeq;
		var sid = data.scope.scopeId;
		var tab = this.trendDrawerTab || 'clients';
		var canRenderFor = function(wantApps) {
			if (!self.trendDrawerEl || !self.trendDrawerEl.classList.contains('is-open')) return false;
			if (!self._trendDrawerData || self._trendDrawerData.loading) return false;
			var curTab = self.trendDrawerTab || 'clients';
			return wantApps ? (curTab === 'apps' || curTab === 'direct') : (curTab === 'proxy');
		};
		if ((tab === 'apps' || tab === 'direct') && !data.appsRes && !data.appsLoading) {
			data.appsLoading = true;
			safeCall(appStatsCallFor(data.scope)).then(function(r) {
				if (seq !== self._trendDrawerSeq || !self._trendDrawerData || self._trendDrawerData.scope.scopeId !== sid) return;
				self._trendDrawerData.appsRes = r || {};
				self._trendDrawerData.appsLoading = false;
				if (canRenderFor(true)) self._renderTrendDrawerList(false);
			}).catch(function() {
				if (seq !== self._trendDrawerSeq || !self._trendDrawerData || self._trendDrawerData.scope.scopeId !== sid) return;
				self._trendDrawerData.appsRes = {};
				self._trendDrawerData.appsLoading = false;
				if (canRenderFor(true)) self._renderTrendDrawerList(false);
			});
		}
		if (tab === 'proxy' && !data.proxyRes && !data.proxyLoading) {
			data.proxyLoading = true;
			safeCall(zrpc.callProxyLedger(ledgerRangeOf(data.scope), false)).then(function(r) {
				if (seq !== self._trendDrawerSeq || !self._trendDrawerData || self._trendDrawerData.scope.scopeId !== sid) return;
				self._trendDrawerData.proxyRes = r || {};
				self._trendDrawerData.proxyLoading = false;
				if (canRenderFor(false)) self._renderTrendDrawerList(false);
			}).catch(function() {
				if (seq !== self._trendDrawerSeq || !self._trendDrawerData || self._trendDrawerData.scope.scopeId !== sid) return;
				self._trendDrawerData.proxyRes = {};
				self._trendDrawerData.proxyLoading = false;
				if (canRenderFor(false)) self._renderTrendDrawerList(false);
			});
		}
	},

	renderTrendDrawerBody: function() {
		var box = dom.byId('zora-td-content'), data = this._trendDrawerData, st = this._trendState;
		if (!box || !data || !data.scope) return;
		var self = this, scope = data.scope, isBar = scope.kind === 'bar';
		var idx = data.idx, item = data.item, totalPts = (st && st.pts) ? st.pts.length : 0, honkOn = this.isHonkRunning();
		var titleText = scope.label + ' · ' + Ltxt('流量排行', 'Rankings');
		var prevSvg = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6"/></svg>';
		var nextSvg = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>';

		var headerHtml = function(subText) {
			var navBtns = isBar ? [
				hBtn('micro-pill zora-icon-pill', prevSvg, { id: 'zora-td-prev', title: Ltxt('上一时段', 'Previous'), 'aria-label': Ltxt('上一时段', 'Previous'), disabled: idx <= 0 }),
				hBtn('micro-pill zora-icon-pill', nextSvg, { id: 'zora-td-next', title: Ltxt('下一时段', 'Next'), 'aria-label': Ltxt('下一时段', 'Next'), disabled: idx >= totalPts - 1 })
			] : [];
			navBtns.push(hBtn('btn-ghost is-sm', esc(T('common.close')), { id: 'zora-td-close' }));
			return hRow('ztd-head', [
				'<div class="ztd-head-info"><div class="ztd-title">' + esc(titleText) + '</div><div class="ztd-sub tabular">' + esc(subText) + '</div></div>',
				hRow('ztd-head-actions', navBtns)
			]);
		};
		var patchHeader = function(subText) {
			var tEl = box.querySelector('.ztd-title'), sEl = box.querySelector('.ztd-sub');
			var p = dom.byId('zora-td-prev'), n = dom.byId('zora-td-next');
			if (tEl) tEl.textContent = titleText;
			if (sEl) sEl.textContent = subText;
			if (p) { p.style.display = isBar ? '' : 'none'; p.disabled = !isBar || idx <= 0; }
			if (n) { n.style.display = isBar ? '' : 'none'; n.disabled = !isBar || idx >= totalPts - 1; }
		};
		var buildScopeRow = function() {
			var items = [];
			if (self._trendDrawerBarOrigin != null && st && st.pts && st.pts[self._trendDrawerBarOrigin]) {
				items.push({ k: 'bar', l: Ltxt('当前时段', 'Bucket'), on: scope.kind === 'bar' });
			}
			items.push({ k: 'today', l: Ltxt('今天', 'Today'), on: scope.kind === 'range' && scope.range === 'today' });
			items.push({ k: 'this_week', l: Ltxt('本周', 'This Week'), on: scope.kind === 'range' && scope.range === 'this_week' });
			items.push({ k: 'this_month', l: Ltxt('本月', 'This Month'), on: scope.kind === 'range' && scope.range === 'this_month' });
			items.push({ k: 'all', l: Ltxt('全部', 'All Time'), on: scope.kind === 'range' && scope.range === 'all' });
			items.push({ k: 'custom', l: Ltxt('自定义', 'Custom'), on: (scope.kind === 'range' && scope.range === 'custom') || !!self._trendDrawerCalOpen });
			return '<div class="ztd-scope-row" id="zora-td-scopes">' + items.map(function(o) {
				return hBtn('micro-pill is-xs' + (o.on ? ' is-live' : ''), esc(o.l), { 'data-td-scope': o.k, 'aria-pressed': String(o.on) });
			}).join('') + '</div>';
		};
		var calBoxHtml = '<div class="ztd-cal-box" id="zora-td-cal-box" hidden><div id="zora-td-cal-host"></div></div>';
		var toggleCalBox = function(forceOpen) {
			var calBox = dom.byId('zora-td-cal-box'), calHost = dom.byId('zora-td-cal-host');
			if (!calBox || !calHost) return;
			var nextOpen = typeof forceOpen === 'boolean' ? forceOpen : calBox.hidden;
			self._trendDrawerCalOpen = nextOpen;
			calBox.hidden = !nextOpen;
			var cBtn = box.querySelector('[data-td-scope="custom"]');
			if (cBtn) {
				var curScope = self._trendDrawerData && self._trendDrawerData.scope;
				var isCustom = nextOpen || (curScope && curScope.kind === 'range' && curScope.range === 'custom');
				cBtn.classList.toggle('is-live', !!isCustom);
				cBtn.setAttribute('aria-pressed', String(!!isCustom));
			}
			if (!nextOpen) {
				if (typeof calHost._zoraCalDestroy === 'function') calHost._zoraCalDestroy();
				return;
			}
			var cur = (self._trendDrawerData && self._trendDrawerData.scope) || {};
			var nowDt = new Date();
			var parseK = function(raw) {
				var m = /^(\d{4})-(\d{2})-(\d{2})(?:\s+(\d{2}))?/.exec(String(raw || '').trim());
				return m ? { ymd: m[1] + '-' + m[2] + '-' + m[3], hr: m[4] != null ? Number(m[4]) : null } : null;
			};
			var sP = parseK(cur.cs), eP = parseK(cur.ce);
			var activeDays = {};
			asArr(self.trafficTrend && self.trafficTrend.daily).forEach(function(pt) {
				if (pt && pt.day && ((Number(pt.dd) || 0) + (Number(pt.du) || 0) + (Number(pt.pd) || 0) + (Number(pt.pu) || 0)) > 0) activeDays[String(pt.day).slice(0, 10)] = true;
			});
			zui.mountRangeCalendar(calHost, {
				presets: [],
				startDate: (sP && sP.ymd) || zui.fmtYmd(nowDt),
				endDate: (eP && eP.ymd) || zui.fmtYmd(nowDt),
				startHour: (sP && sP.hr != null) ? sP.hr : 0,
				endHour: (eP && eP.hr != null) ? eP.hr : 23,
				activeDays: activeDays,
				showHours: true,
				applyLabel: Ltxt('应用', 'Apply'),
				onCancel: function() { toggleCalBox(false); },
				onApply: function(res) {
					toggleCalBox(false);
					var fullDay = (res.startHour === 0 && res.endHour === 23);
					var sKey = fullDay ? res.startDate : (res.startKey || res.startDate);
					var eKey = fullDay ? res.endDate : (res.endKey || res.endDate);
					self.openTrendDrawerRange('custom', sKey, eKey);
				}
			});
		};
		var bindStaticEvents = function() {
			box.addEventListener('click', function(ev) {
				var target = ev.target;
				if (!target || !target.closest) return;
				if (target.closest('#zora-td-close')) {
					self.closeTrendDrawer(true);
					return;
				}
				if (target.closest('#zora-td-prev')) {
					toggleCalBox(false);
					var cur = self._trendDrawerData ? self._trendDrawerData.idx : self.trendDrawerIdx;
					if (cur != null && cur > 0) self.openTrendDrawer(cur - 1);
					return;
				}
				if (target.closest('#zora-td-next')) {
					toggleCalBox(false);
					var cur2 = self._trendDrawerData ? self._trendDrawerData.idx : self.trendDrawerIdx;
					var pts = self._trendState && self._trendState.pts ? self._trendState.pts : null;
					if (cur2 != null && pts && cur2 < pts.length - 1) self.openTrendDrawer(cur2 + 1);
					return;
				}
				var scBtn = target.closest('[data-td-scope]');
				if (scBtn) {
					var sk = scBtn.getAttribute('data-td-scope');
					if (sk === 'custom') { toggleCalBox(); return; }
					toggleCalBox(false);
					if (sk === 'bar' && self._trendDrawerBarOrigin != null) self.openTrendDrawer(self._trendDrawerBarOrigin);
					else if (sk && sk !== 'bar') self.openTrendDrawerRange(sk);
					return;
				}
				var tabBtn = target.closest('[data-td-tab]');
				if (tabBtn) {
					if (tabBtn.hidden) return;
					var nt = tabBtn.getAttribute('data-td-tab') || 'clients';
					if (self.trendDrawerTab === nt) return;
					self.trendDrawerTab = nt;
					box.querySelectorAll('[data-td-tab]').forEach(function(b) {
						var on = (b.getAttribute('data-td-tab') || 'clients') === nt;
						b.classList.toggle('is-active', on);
						b.setAttribute('aria-selected', String(on));
					});
					var sortEl = dom.byId('zora-td-sort-seg');
					if (sortEl) sortEl.hidden = (nt !== 'clients');
					var pkEl = dom.byId('zora-td-proxy-seg');
					if (pkEl) pkEl.hidden = (nt !== 'proxy');
					syncSegSlidersSafe(box);
					self._ensureTrendDrawerTabData();
					self._renderTrendDrawerList(true);
					return;
				}
				var sortBtn = target.closest('[data-td-sort]');
				if (sortBtn) {
					if (sortBtn.hidden) return;
					var nextSort = sortBtn.getAttribute('data-td-sort') || 'total';
					if (self.trendDrawerSort === nextSort) return;
					self.trendDrawerSort = nextSort;
					box.querySelectorAll('[data-td-sort]').forEach(function(b) {
						var on = (b.getAttribute('data-td-sort') || 'total') === nextSort;
						b.classList.toggle('is-active', on);
						b.setAttribute('aria-selected', String(on));
					});
					syncSegSlidersSafe(box);
					self._renderTrendDrawerList(false);
					return;
				}
				var pkBtn = target.closest('[data-td-pk]');
				if (pkBtn) {
					var nextPk = pkBtn.getAttribute('data-td-pk') || 'groups';
					if (self.trendDrawerProxyKind === nextPk) return;
					self.trendDrawerProxyKind = nextPk;
					box.querySelectorAll('[data-td-pk]').forEach(function(b) {
						var on = (b.getAttribute('data-td-pk') || 'groups') === nextPk;
						b.classList.toggle('is-active', on);
						b.setAttribute('aria-selected', String(on));
					});
					syncSegSlidersSafe(box);
					self._renderTrendDrawerList(true);
				}
			});
		};

		var langKey = zi18n.isEn() ? 'en' : 'zh';
		var sameLang = box.getAttribute('data-td-lang') === langKey;
		var headEl = sameLang ? box.querySelector('.ztd-head') : null;
		var scopeEl = sameLang ? dom.byId('zora-td-scopes') : null;
		var kpiEl = sameLang ? dom.byId('zora-td-kpi') : null;
		var listEl = sameLang ? dom.byId('zora-td-list') : null;
		var hasDataShell = !!(headEl && kpiEl && listEl);

		if (data.loading || !data.res) {
			var loadSub = Ltxt('正在加载流量统计…', 'Loading traffic statistics…');
			if (hasDataShell) {
				patchHeader(loadSub);
				if (scopeEl) scopeEl.outerHTML = buildScopeRow();
				kpiEl.style.transition = 'opacity 140ms ease'; kpiEl.style.opacity = '0.55';
				listEl.style.transition = 'opacity 140ms ease'; listEl.style.opacity = '0.55';
				return;
			}
			box.innerHTML = headerHtml(loadSub) + buildScopeRow() + calBoxHtml + '<div class="ztd-skel-wrap">' + zui.skeletonRowsHtml(6) + '</div>';
			box.setAttribute('data-td-lang', langKey);
			if (!box._ztdBound) { box._ztdBound = true; bindStaticEvents(); }
			return;
		}

		var res = data.res || {}, invByIp = {}, invByMac = {}, devs = [];
		asArr(this.devInv).forEach(function(d) { if (d.ip) invByIp[d.ip] = d; if (d.mac) invByMac[String(d.mac).toLowerCase()] = d; });
		var devSumTotal = 0, devSumDirect = 0, devSumProxy = 0, devSumDD = 0, devSumDU = 0, devSumPD = 0, devSumPU = 0;
		asArr(res.devices).forEach(function(d) {
			var inv = (d.ip && invByIp[d.ip]) || (d.mac ? invByMac[String(d.mac).toLowerCase()] : null);
			var mac = d.mac || (inv && inv.mac) || '', ip = d.ip || (inv && inv.ip) || '', rawHost = (inv && inv.host) || '', vendor = (inv && inv.vendor) || '';
			var d_dn = Math.max(0, Number(d.direct_dn != null ? d.direct_dn : (d.direct || 0)) || 0), d_up = Math.max(0, Number(d.direct_up || 0) || 0);
			var p_dn = honkOn ? Math.max(0, Number(d.proxy_dn != null ? d.proxy_dn : (d.proxy || 0)) || 0) : 0, p_up = honkOn ? Math.max(0, Number(d.proxy_up || 0) || 0) : 0;
			var directTot = Math.max(0, Number(d.direct != null ? d.direct : (d_dn + d_up)) || 0), proxyTot = honkOn ? Math.max(0, Number(d.proxy != null ? d.proxy : (p_dn + p_up)) || 0) : 0;
			var tot = honkOn ? Math.max(0, Number(d.total != null ? d.total : (directTot + proxyTot)) || 0) : directTot;
			if (!(tot > 0)) return;
			devSumTotal += tot; devSumDirect += directTot; devSumProxy += proxyTot; devSumDD += d_dn; devSumDU += d_up; devSumPD += p_dn; devSumPU += p_up;
			devs.push({ ip: ip, mac: mac, host: rawHost, vendor: vendor, device_type: (inv && inv.device_type) || d.device_type || '', icon: (inv && inv.icon != null) ? inv.icon : (d.icon || ''), ingress: d.ingress || (inv && inv.ingress) || '', ingress_tag: d.ingress_tag || (inv && inv.ingress_tag) || '', name: zrpc.stripEmoji(rawHost || vendor || d.name || '') || ip || mac || '-', total: tot, direct: directTot, proxy: proxyTot, direct_dn: d_dn, direct_up: d_up, proxy_dn: p_dn, proxy_up: p_up });
		});

		var sumObj = res.summary || {}, bucketTotal = Number(sumObj.total_bytes || 0) || devSumTotal || (item ? item.tot : 0) || 0;
		var sumDD = sumObj.direct_dn != null ? Number(sumObj.direct_dn) : (devSumTotal > 0 ? devSumDD : ((item ? item.dd : 0) || 0));
		var sumDU = sumObj.direct_up != null ? Number(sumObj.direct_up) : (devSumTotal > 0 ? devSumDU : ((item ? item.du : 0) || 0));
		var sumPD = honkOn ? (sumObj.proxy_dn != null ? Number(sumObj.proxy_dn) : (devSumTotal > 0 ? devSumPD : ((item ? item.pd : 0) || 0))) : 0;
		var sumPU = honkOn ? (sumObj.proxy_up != null ? Number(sumObj.proxy_up) : (devSumTotal > 0 ? devSumPU : ((item ? item.pu : 0) || 0))) : 0;
		var topDev = null;
		devs.forEach(function(d) { if (!topDev || d.total > topDev.total) topDev = d; });
		var sortKey = this.trendDrawerSort || 'total', tabKey = this.trendDrawerTab || 'clients', pkKey = this.trendDrawerProxyKind || 'groups';
		if (!honkOn && sortKey === 'proxy') { sortKey = 'total'; this.trendDrawerSort = 'total'; }
		if (!honkOn && tabKey === 'proxy') { tabKey = 'clients'; this.trendDrawerTab = 'clients'; }
		var maxDevTotal = Math.max(1, devs.reduce(function(m, d) { return Math.max(m, d.total); }, 0));
		var shareBase = Math.max(1, devSumTotal > 0 ? devSumTotal : bucketTotal);
		this._trendDrawerComputed = {
			devs: devs,
			shareBase: shareBase,
			maxDevTotal: maxDevTotal,
			honkOn: honkOn,
			sumDirect: sumDD + sumDU,
			sumProxy: sumPD + sumPU,
			devSumTotal: devSumTotal,
			devSumDirect: devSumDirect,
			devSumProxy: devSumProxy
		};

		var totLbl = isBar ? Ltxt('时段总计', 'Bucket Total') : Ltxt('范围总计', 'Range Total');
		var kpiCards = [
			'<div class="ztd-kpi"><span class="zora-kpi-lbl">' + totLbl + '</span><span class="zora-kpi-val">' + fmtBytes(bucketTotal) + '</span><span class="zora-kpi-sub">' + Ltxt(devs.length + ' 台有流量设备', devs.length + ' active clients') + '</span></div>',
			'<div class="ztd-kpi"><span class="zora-kpi-lbl"><span class="cbd-dot is-direct"></span>' + T('common.direct') + '</span><span class="zora-kpi-val">' + fmtBytes(sumDD + sumDU) + '</span><span class="zora-kpi-sub">' + Ltxt('下', 'Dn ') + fmtBytes(sumDD) + Ltxt(' · 上', ' · Up ') + fmtBytes(sumDU) + '</span></div>',
			'<div class="ztd-kpi"><span class="zora-kpi-lbl"><span class="cbd-dot is-proxy"></span>' + T('common.proxy') + '</span><span class="zora-kpi-val">' + (honkOn ? fmtBytes(sumPD + sumPU) : T('common.disabled')) + '</span><span class="zora-kpi-sub">' + (honkOn ? (Ltxt('下', 'Dn ') + fmtBytes(sumPD) + Ltxt(' · 上', ' · Up ') + fmtBytes(sumPU)) : Ltxt('纯直连模式', 'Direct-only')) + '</span></div>',
			'<div class="ztd-kpi"><span class="zora-kpi-lbl">' + Ltxt('最大消耗终端', 'Top Client') + '</span><span class="zora-kpi-val">' + esc(topDev ? topDev.name : Ltxt('暂无', 'None')) + '</span><span class="zora-kpi-sub">' + (topDev ? (fmtBytes(topDev.total) + ' (' + Math.min(100, Math.round(topDev.total * 100 / shareBase)) + '%)') : '--') + '</span></div>'
		];
		var kpiHtml = hRow('ztd-kpi-grid tabular', kpiCards, { id: 'zora-td-kpi' });

		var tabs = [['clients', Ltxt('设备', 'Clients')], ['apps', Ltxt('应用', 'Apps')], ['proxy', Ltxt('代理', 'Proxy')], ['direct', Ltxt('直连', 'Direct')]];
		var sorts = [['total', Ltxt('总量', 'Total')], ['proxy', Ltxt('代理', 'Proxy')], ['direct', Ltxt('直连', 'Direct')]];

		var controlsHtml = hRow('ztd-sort-row', [
			hRow('seg-control zora-mini-seg', tabs.map(function(o) {
				var on = tabKey === o[0];
				return hBtn('seg-btn' + (on ? ' is-active' : ''), esc(o[1]), { role: 'tab', 'aria-selected': String(on), 'data-td-tab': o[0], hidden: o[0] === 'proxy' && !honkOn });
			}), { role: 'tablist', 'aria-label': Ltxt('排行维度', 'Ranking dimension') }),
			hRow('seg-control zora-mini-seg', sorts.map(function(o) {
				var on = sortKey === o[0];
				return hBtn('seg-btn' + (on ? ' is-active' : ''), esc(o[1]), { role: 'tab', 'aria-selected': String(on), 'data-td-sort': o[0], hidden: o[0] === 'proxy' && !honkOn });
			}), { id: 'zora-td-sort-seg', role: 'tablist', 'aria-label': Ltxt('排序', 'Sort'), hidden: tabKey !== 'clients' }),
			hRow('seg-control zora-mini-seg', [['groups', Ltxt('策略组', 'Groups')], ['nodes', Ltxt('节点', 'Nodes')]].map(function(o) {
				var on = pkKey === o[0];
				return hBtn('seg-btn' + (on ? ' is-active' : ''), esc(o[1]), { role: 'tab', 'aria-selected': String(on), 'data-td-pk': o[0] });
			}), { id: 'zora-td-proxy-seg', role: 'tablist', 'aria-label': Ltxt('代理层级', 'Proxy level'), hidden: tabKey !== 'proxy' })
		]);
		var subText = Ltxt('共 ' + devs.length + ' 台活跃终端', devs.length + ' active clients');

		if (hasDataShell) {
			patchHeader(subText);
			if (scopeEl) scopeEl.outerHTML = buildScopeRow();
			kpiEl.innerHTML = kpiCards.join('');
			kpiEl.style.opacity = '';
			box.querySelectorAll('[data-td-tab]').forEach(function(b) {
				var tk = b.getAttribute('data-td-tab') || 'clients';
				if (tk === 'proxy') b.hidden = !honkOn;
				var on = tk === tabKey;
				b.classList.toggle('is-active', on);
				b.setAttribute('aria-selected', String(on));
			});
			box.querySelectorAll('[data-td-sort]').forEach(function(b) {
				var sk = b.getAttribute('data-td-sort') || 'total';
				if (sk === 'proxy') b.hidden = !honkOn;
				var on = sk === sortKey;
				b.classList.toggle('is-active', on);
				b.setAttribute('aria-selected', String(on));
			});
			var sortEl = dom.byId('zora-td-sort-seg'); if (sortEl) sortEl.hidden = (tabKey !== 'clients');
			var pkEl = dom.byId('zora-td-proxy-seg'); if (pkEl) pkEl.hidden = (tabKey !== 'proxy');
			syncSegSlidersSafe(box);
			this._renderTrendDrawerList(true);
			return;
		}

		var skel = box.querySelector('.ztd-skel-wrap');
		if (headEl) {
			patchHeader(subText);
			if (scopeEl) scopeEl.outerHTML = buildScopeRow();
			if (!dom.byId('zora-td-cal-box')) {
				var scAfter = dom.byId('zora-td-scopes');
				if (scAfter) scAfter.insertAdjacentHTML('afterend', calBoxHtml);
			}
			if (skel) skel.remove();
			box.insertAdjacentHTML('beforeend', kpiHtml + controlsHtml + '<div class="ztd-dev-list" id="zora-td-list"></div>');
		} else {
			box.innerHTML = headerHtml(subText) + buildScopeRow() + calBoxHtml + kpiHtml + controlsHtml + '<div class="ztd-dev-list" id="zora-td-list"></div>';
			box.setAttribute('data-td-lang', langKey);
		}
		if (!box._ztdBound) { box._ztdBound = true; bindStaticEvents(); }
		syncSegSlidersSafe(box);
		this._renderTrendDrawerList(true);
	},

	_renderTrendDrawerList: function(resetScroll) {
		var listEl = dom.byId('zora-td-list'), comp = this._trendDrawerComputed, data = this._trendDrawerData;
		if (!listEl || !comp || !data || data.loading) return;
		var self = this, honkOn = comp.honkOn, tab = this.trendDrawerTab || 'clients';
		if (!honkOn && tab === 'proxy') { tab = 'clients'; this.trendDrawerTab = 'clients'; }
		var mkSeg = function(cls, v, sum) { return (sum > 0 && v > 0) ? ('<span class="' + cls + '" style="width:' + (v * 100 / sum).toFixed(2) + '%"></span>') : ''; };
		var appsFallbackNoteHtml = (data.appsRes && data.appsRes.fallback_daily_only && hasCustomHourBounds(data.scope))
			? ('<div class="ztd-note">' + esc(Ltxt('所选范围暂无小时级应用账本，已回退为按日汇总。', 'Hourly app ledger unavailable for this range; showing daily totals.')) + '</div>')
			: '';

		if (tab === 'apps') {
			if (data.appsLoading) { listEl.innerHTML = zui.skeletonRowsHtml(5); listEl.style.opacity = ''; if (resetScroll) listEl.scrollTop = 0; return; }
			var apps = asArr(data.appsRes && data.appsRes.apps).map(function(a) {
				if (!a) return null;
				var dd = Math.max(0, Number(a.dd_bytes) || 0), du = Math.max(0, Number(a.du_bytes) || 0);
				var pd = honkOn ? Math.max(0, Number(a.pd_bytes) || 0) : 0, pu = honkOn ? Math.max(0, Number(a.pu_bytes) || 0) : 0;
				var hasSplit = a.dd_bytes != null || a.du_bytes != null || a.pd_bytes != null || a.pu_bytes != null;
				var tot = honkOn ? Math.max(0, Number(a.bytes) || (dd + du + pd + pu)) : (hasSplit ? (dd + du) : Math.max(0, Number(a.bytes) || 0));
				var dir = (!honkOn && !hasSplit) ? tot : (dd + du);
				return { name: a.name, tot: tot, dd: dd, du: du, pd: pd, pu: pu, dir: dir, prx: pd + pu };
			}).filter(function(a) { return a && a.tot > 0; }).sort(function(a, b) { return b.tot - a.tot; });
			var appSum = Math.max(1, apps.reduce(function(s, a) { return s + a.tot; }, 0));
			var appMax = Math.max(1, apps.reduce(function(m, a) { return Math.max(m, a.tot); }, 0));
			var fallbackSeg = honkOn ? '<span class="seg-pd" style="width:100%"></span>' : '<span class="seg-dd" style="width:100%"></span>';
			listEl.innerHTML = appsFallbackNoteHtml + (apps.length ? apps.map(function(a) {
				var tot = a.tot, dd = a.dd, du = a.du, pd = a.pd, pu = a.pu;
				var dir = a.dir, prx = a.prx, sharePct = tot > 0 ? Math.min(100, Math.round(tot * 100 / appSum)) : 0;
				var fillPct = Math.max(8, Math.min(100, Math.round(Math.pow(tot / appMax, 0.45) * 100)));
				var segSum = dd + du + pd + pu;
				var cleanName = zrpc.stripEmoji(a.name || '') || a.name || '-';
				return hRow('ztd-dev-row ztd-simple-row zora-drawer-card', [
					hRow('ztd-dev-top', [
						'<div class="ztd-dev-id"><div class="ztd-dev-name-row"><span class="ztd-dev-name">' + esc(cleanName) + '</span></div></div>',
						'<span class="z-tag is-mono">' + sharePct + '%</span>',
						'<strong class="ztd-dev-total tabular">' + fmtBytes(tot) + '</strong>'
					]),
					'<div class="luminous-track is-slim" aria-hidden="true"><div class="luminous-fill" style="width:' + fillPct + '%">' + (segSum > 0 ? (mkSeg('seg-dd', dd, segSum) + mkSeg('seg-du', du, segSum) + mkSeg('seg-pd', pd, segSum) + mkSeg('seg-pu', pu, segSum)) : fallbackSeg) + '</div></div>',
					'<div class="ztd-dev-meta tabular"><span class="cbd-item"><span class="cbd-dot is-direct"></span>' + T('common.direct') + ' <strong>' + fmtBytes(dir) + '</strong></span>' +
					(honkOn ? '<span class="cbd-item"><span class="cbd-dot is-proxy"></span>' + T('common.proxy') + ' <strong>' + fmtBytes(prx) + '</strong></span>' : '') +
					'<span class="cbd-io mono">' + zicons.ARROW_DN + ' ' + esc(fmtBytesCompact(dd + pd)) + ' · ' + zicons.ARROW_UP + ' ' + esc(fmtBytesCompact(du + pu)) + '</span></div>'
				]);
			}).join('') : '<div class="clients-empty">' + Ltxt('该范围暂无应用流量记录', 'No app traffic in this range') + '</div>');
			listEl.style.opacity = '';
			if (resetScroll) listEl.scrollTop = 0;
			return;
		}

		if (tab === 'proxy') {
			if (data.proxyLoading) { listEl.innerHTML = zui.skeletonRowsHtml(5); listEl.style.opacity = ''; if (resetScroll) listEl.scrollTop = 0; return; }
			var pRes = data.proxyRes || {};
			if (pRes.available === false) {
				listEl.innerHTML = '<div class="clients-empty">' + esc(pRes.reason || Ltxt('暂无代理账本数据', 'Proxy ledger unavailable')) + '</div>';
				listEl.style.opacity = '';
				if (resetScroll) listEl.scrollTop = 0;
				return;
			}
			var pk = this.trendDrawerProxyKind === 'nodes' ? 'nodes' : 'groups';
			var rows = asArr(pRes[pk]).filter(function(x) { return (Number(x && x.bytes) || 0) > 0; });
			var pSum = Math.max(1, rows.reduce(function(s, x) { return s + (Number(x.bytes) || 0); }, 0));
			var pMax = Math.max(1, rows.reduce(function(m, x) { return Math.max(m, Number(x.bytes) || 0); }, 0));
			var noteText = data.scope.isHour
				? Ltxt('代理节点统计按天归档，以下展示当日累计排行', 'Proxy ledger is tracked daily; showing full-day totals')
				: (hasCustomHourBounds(data.scope)
					? Ltxt('代理节点账本仅按日统计，已显示所选日期的整日汇总（忽略小时边界）。', 'Proxy ledger is recorded daily; showing full-day totals for the selected date(s) (hour bounds ignored).')
					: '');
			var noteHtml = noteText ? ('<div class="ztd-note">' + esc(noteText) + '</div>') : '';
			listEl.innerHTML = noteHtml + (rows.length ? rows.map(function(x) {
				var b = Number(x.bytes) || 0, mult = Number(x.mult) || 1, eff = Number(x.effective_bytes) || b;
				var sharePct = b > 0 ? Math.min(100, Math.round(b * 100 / pSum)) : 0, fillPct = Math.max(8, Math.min(100, Math.round(Math.pow(b / pMax, 0.45) * 100)));
				var hosts = asArr(x.top_hosts).slice(0, 3);
				var hostsHtml = hosts.length ? ('<div class="ztd-host-chips mono">' + hosts.map(function(h) { return '<span class="z-tag" title="' + esc(h.host || '') + '">' + esc(h.host || '') + ' · ' + esc(fmtBytesCompact(Number(h.bytes) || 0)) + '</span>'; }).join('') + '</div>') : '';
				return hRow('ztd-dev-row ztd-simple-row zora-drawer-card', [
					hRow('ztd-dev-top', [
						'<div class="ztd-dev-id"><div class="ztd-dev-name-row"><span class="ztd-dev-name">' + esc(x.name || '-') + '</span>' + (mult !== 1 ? '<span class="z-tag is-mono">' + esc(mult) + 'x</span>' : '') + '</div></div>',
						'<span class="z-tag is-mono">' + sharePct + '%</span>',
						'<strong class="ztd-dev-total tabular">' + fmtBytes(b) + '</strong>'
					]),
					'<div class="luminous-track is-slim" aria-hidden="true"><div class="luminous-fill" style="width:' + fillPct + '%"><span class="seg-pd" style="width:100%"></span></div></div>',
					(mult !== 1 ? ('<div class="ztd-dev-meta tabular"><span class="cbd-io mono">' + esc(Ltxt('折算 ', 'Effective ')) + esc(fmtBytes(eff)) + '</span></div>') : '') + hostsHtml
				]);
			}).join('') : '<div class="clients-empty">' + Ltxt('该范围暂无代理流量记录', 'No proxy traffic in this range') + '</div>');
			listEl.style.opacity = '';
			if (resetScroll) listEl.scrollTop = 0;
			return;
		}

		if (tab === 'direct') {
			var dirDevs = comp.devs.filter(function(d) { return d.direct > 0; }).sort(function(a, b) { return (b.direct - a.direct) || (b.total - a.total); });
			var dirBase = Math.max(1, comp.devSumDirect > 0 ? comp.devSumDirect : comp.sumDirect);
			var dirMax = Math.max(1, dirDevs.reduce(function(m, d) { return Math.max(m, d.direct); }, 0));
			var devHtml = '<div class="ztd-sec-lbl">' + esc(Ltxt('直连设备排行', 'Direct by Client')) + '</div>' +
				(dirDevs.length ? dirDevs.map(function(d, i) {
					var sharePct = d.direct > 0 ? Math.min(100, Math.round(d.direct * 100 / dirBase)) : 0, fillPct = Math.max(8, Math.min(100, Math.round(Math.pow(d.direct / dirMax, 0.45) * 100)));
					return hRow('ztd-dev-row ztd-simple-row zora-drawer-card is-interactive', [
						hRow('ztd-dev-top', [zicons.deviceBadgeHTML(self.devInfoFor(d), 26), '<div class="ztd-dev-id"><div class="ztd-dev-name-row"><span class="ztd-dev-name">' + esc(d.name) + '</span>' + ingressTagHtml(d) + '</div><span class="ztd-dev-ip mono">' + esc(d.ip || d.mac || '—') + '</span></div>', '<span class="z-tag is-mono">' + sharePct + '%</span>', '<strong class="ztd-dev-total tabular">' + fmtBytes(d.direct) + '</strong>']),
						'<div class="luminous-track is-slim" aria-hidden="true"><div class="luminous-fill" style="width:' + fillPct + '%">' + mkSeg('seg-dd', d.direct_dn, d.direct) + mkSeg('seg-du', d.direct_up, d.direct) + '</div></div>',
						'<div class="ztd-dev-meta tabular"><span class="cbd-io mono">' + zicons.ARROW_DN + ' ' + esc(fmtBytesCompact(d.direct_dn)) + ' · ' + zicons.ARROW_UP + ' ' + esc(fmtBytesCompact(d.direct_up)) + '</span></div>'
					], { role: 'button', tabindex: '0', 'data-td-dir-idx': i, 'data-td-ip': d.ip, 'data-td-mac': d.mac });
				}).join('') : '<div class="clients-empty">' + Ltxt('该范围暂无直连设备流量', 'No direct client traffic') + '</div>');

			var dirAppsHtml = '';
			if (data.appsLoading) {
				dirAppsHtml = '<div class="ztd-sec-lbl">' + esc(Ltxt('直连应用排行', 'Direct by App')) + '</div>' + zui.skeletonRowsHtml(3);
			} else {
				var dApps = asArr(data.appsRes && data.appsRes.apps).map(function(a) {
					var dd = Math.max(0, Number(a && a.dd_bytes) || 0), du = Math.max(0, Number(a && a.du_bytes) || 0);
					return { name: (a && a.name) || '-', dd: dd, du: du, dir: dd + du };
				}).filter(function(a) { return a.dir > 0; }).sort(function(a, b) { return b.dir - a.dir; });
				if (dApps.length) {
					var dAppSum = Math.max(1, dApps.reduce(function(s, a) { return s + a.dir; }, 0));
					var dAppMax = Math.max(1, dApps[0].dir);
					dirAppsHtml = '<div class="ztd-sec-lbl">' + esc(Ltxt('直连应用排行', 'Direct by App')) + '</div>' + appsFallbackNoteHtml + dApps.slice(0, 20).map(function(a) {
						var sharePct = a.dir > 0 ? Math.min(100, Math.round(a.dir * 100 / dAppSum)) : 0, fillPct = Math.max(8, Math.min(100, Math.round(Math.pow(a.dir / dAppMax, 0.45) * 100)));
						return hRow('ztd-dev-row ztd-simple-row zora-drawer-card', [
							hRow('ztd-dev-top', ['<div class="ztd-dev-id"><div class="ztd-dev-name-row"><span class="ztd-dev-name">' + esc(zrpc.stripEmoji(a.name) || a.name) + '</span></div></div>', '<span class="z-tag is-mono">' + sharePct + '%</span>', '<strong class="ztd-dev-total tabular">' + fmtBytes(a.dir) + '</strong>']),
							'<div class="luminous-track is-slim" aria-hidden="true"><div class="luminous-fill" style="width:' + fillPct + '%">' + mkSeg('seg-dd', a.dd, a.dir) + mkSeg('seg-du', a.du, a.dir) + '</div></div>',
							'<div class="ztd-dev-meta tabular"><span class="cbd-io mono">' + zicons.ARROW_DN + ' ' + esc(fmtBytesCompact(a.dd)) + ' · ' + zicons.ARROW_UP + ' ' + esc(fmtBytesCompact(a.du)) + '</span></div>'
						]);
					}).join('');
				} else if (appsFallbackNoteHtml) {
					dirAppsHtml = '<div class="ztd-sec-lbl">' + esc(Ltxt('直连应用排行', 'Direct by App')) + '</div>' + appsFallbackNoteHtml;
				}
			}
			listEl.innerHTML = devHtml + dirAppsHtml;
			listEl.style.opacity = '';
			if (resetScroll) listEl.scrollTop = 0;
			listEl.querySelectorAll('[data-td-dir-idx]').forEach(function(row) {
				bindActivate(row, function() {
					var rIdx = Number(row.getAttribute('data-td-dir-idx'));
					self.openInspector(row.getAttribute('data-td-ip') || '', row.getAttribute('data-td-mac') || '', false, (!isNaN(rIdx) && dirDevs[rIdx]) ? dirDevs[rIdx] : null);
				});
			});
			return;
		}

		var sortKey = this.trendDrawerSort || 'total';
		if (!honkOn && sortKey === 'proxy') { sortKey = 'total'; this.trendDrawerSort = 'total'; }
		var isProxyOnly = sortKey === 'proxy' && honkOn;
		var isDirectOnly = sortKey === 'direct';
		var devs = comp.devs.filter(function(d) {
			return isProxyOnly ? d.proxy > 0 : (isDirectOnly ? d.direct > 0 : d.total > 0);
		}).sort(function(a, b) {
			return isProxyOnly ? ((b.proxy - a.proxy) || (b.total - a.total)) : (isDirectOnly ? ((b.direct - a.direct) || (b.total - a.total)) : (b.total - a.total));
		});
		var metricOf = function(d) { return isProxyOnly ? d.proxy : (isDirectOnly ? d.direct : d.total); };
		var shareBase = isProxyOnly ? Math.max(1, comp.devSumProxy > 0 ? comp.devSumProxy : comp.sumProxy)
			: (isDirectOnly ? Math.max(1, comp.devSumDirect > 0 ? comp.devSumDirect : comp.sumDirect) : comp.shareBase);
		var maxVal = Math.max(1, devs.reduce(function(m, d) { return Math.max(m, metricOf(d)); }, 0));
		var emptyMsg = isProxyOnly ? Ltxt('该范围暂无代理设备流量', 'No proxy client traffic in this range')
			: (isDirectOnly ? Ltxt('该范围暂无直连设备流量', 'No direct client traffic in this range') : Ltxt('该时段暂无设备流量记录', 'No client traffic in this bucket'));
		listEl.innerHTML = devs.length ? devs.map(function(d, i) {
			var mv = metricOf(d), sharePct = mv > 0 ? Math.min(100, Math.round(mv * 100 / shareBase)) : 0;
			var fillPct = mv > 0 ? Math.max(8, Math.min(100, Math.round(Math.pow(mv / maxVal, 0.45) * 100))) : 0;
			var barInner, metaHtml, tdTip;
			if (isProxyOnly) {
				barInner = mkSeg('seg-pd', d.proxy_dn, d.proxy) + mkSeg('seg-pu', d.proxy_up, d.proxy);
				tdTip = T('common.proxy') + ' ↓' + fmtBytes(d.proxy_dn) + ' ↑' + fmtBytes(d.proxy_up);
				metaHtml = '<span class="cbd-item"><span class="cbd-dot is-proxy"></span>' + T('common.proxy') + ' <strong>' + fmtBytes(d.proxy) + '</strong></span>' +
					'<span class="cbd-io mono">' + zicons.ARROW_DN + ' ' + esc(fmtBytesCompact(d.proxy_dn)) + ' · ' + zicons.ARROW_UP + ' ' + esc(fmtBytesCompact(d.proxy_up)) + '</span>';
			} else if (isDirectOnly) {
				barInner = mkSeg('seg-dd', d.direct_dn, d.direct) + mkSeg('seg-du', d.direct_up, d.direct);
				tdTip = T('common.direct') + ' ↓' + fmtBytes(d.direct_dn) + ' ↑' + fmtBytes(d.direct_up);
				metaHtml = '<span class="cbd-item"><span class="cbd-dot is-direct"></span>' + T('common.direct') + ' <strong>' + fmtBytes(d.direct) + '</strong></span>' +
					'<span class="cbd-io mono">' + zicons.ARROW_DN + ' ' + esc(fmtBytesCompact(d.direct_dn)) + ' · ' + zicons.ARROW_UP + ' ' + esc(fmtBytesCompact(d.direct_up)) + '</span>';
			} else {
				var segSum = d.direct_dn + d.direct_up + (honkOn ? (d.proxy_dn + d.proxy_up) : 0);
				barInner = mkSeg('seg-dd', d.direct_dn, segSum) + mkSeg('seg-du', d.direct_up, segSum) + (honkOn ? (mkSeg('seg-pd', d.proxy_dn, segSum) + mkSeg('seg-pu', d.proxy_up, segSum)) : '');
				tdTip = T('common.direct') + ' ↓' + fmtBytes(d.direct_dn) + ' ↑' + fmtBytes(d.direct_up) + (honkOn ? (' · ' + T('common.proxy') + ' ↓' + fmtBytes(d.proxy_dn) + ' ↑' + fmtBytes(d.proxy_up)) : '');
				metaHtml = '<span class="cbd-item"><span class="cbd-dot is-direct"></span>' + T('common.direct') + ' <strong>' + fmtBytes(d.direct) + '</strong></span>' +
					(honkOn ? '<span class="cbd-item"><span class="cbd-dot is-proxy"></span>' + T('common.proxy') + ' <strong>' + fmtBytes(d.proxy) + '</strong></span>' : '') +
					'<span class="cbd-io mono">' + zicons.ARROW_DN + ' ' + esc(fmtBytesCompact(d.direct_dn + (honkOn ? d.proxy_dn : 0))) + ' · ' + zicons.ARROW_UP + ' ' + esc(fmtBytesCompact(d.direct_up + (honkOn ? d.proxy_up : 0))) + '</span>';
			}
			return hRow('ztd-dev-row zora-drawer-card is-interactive', [
				hRow('ztd-dev-top', [zicons.deviceBadgeHTML(self.devInfoFor(d), 28), '<div class="ztd-dev-id"><div class="ztd-dev-name-row"><span class="ztd-dev-name">' + esc(d.name) + '</span>' + ingressTagHtml(d) + '</div><span class="ztd-dev-ip mono">' + esc(d.ip || d.mac || '—') + '</span></div>', '<span class="z-tag is-mono">' + sharePct + '%</span>', '<strong class="ztd-dev-total tabular">' + fmtBytes(mv) + '</strong>']),
				'<div class="luminous-track is-slim" aria-hidden="true"><div class="luminous-fill" style="width:' + fillPct + '%">' + barInner + '</div></div>',
				'<div class="ztd-dev-meta tabular" title="' + esc(tdTip) + '">' + metaHtml + '</div>'
			], { role: 'button', tabindex: '0', 'data-td-idx': i, 'data-td-ip': d.ip, 'data-td-mac': d.mac });
		}).join('') : '<div class="clients-empty">' + emptyMsg + '</div>';
		listEl.style.opacity = '';
		if (resetScroll) listEl.scrollTop = 0;
		listEl.querySelectorAll('[data-td-idx]').forEach(function(row) {
			bindActivate(row, function() {
				var rIdx = Number(row.getAttribute('data-td-idx'));
				self.openInspector(row.getAttribute('data-td-ip') || '', row.getAttribute('data-td-mac') || '', false, (!isNaN(rIdx) && devs[rIdx]) ? devs[rIdx] : null);
			});
		});
	},

	closeTrendDrawer: function(alsoCloseScrim) {
		var calHost = dom.byId('zora-td-cal-host');
		if (calHost && typeof calHost._zoraCalDestroy === 'function') calHost._zoraCalDestroy();
		this.trendDrawerIdx = null; this._trendDrawerBarOrigin = null; this._trendDrawerCalOpen = false; this._trendDrawerSeq++;
		if (this.trendDrawerEl) this.trendDrawerEl.classList.remove('is-open');
		if (alsoCloseScrim) { var scrim = dom.byId('zora-scrim'); if (scrim) scrim.classList.remove('is-open'); document.body.classList.remove('zora-overlay-lock'); }
	}
});
