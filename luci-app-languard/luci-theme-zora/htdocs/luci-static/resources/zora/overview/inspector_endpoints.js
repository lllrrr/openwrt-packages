'use strict';
'require baseclass';
'require zora.dom as dom';
'require zora.i18n as zi18n';
'require zora.rpc as zrpc';
'require zora.icons as zicons';
'require zora.ui_controls as zui';
'require zora.widgets as zwidgets';
'require zora.overview.format as F';

var esc = dom.esc, asArr = dom.asArr, setTextIf = dom.setTextIf, setStyleIf = dom.setStyleIf, setTitleIf = dom.setTitleIf, hRow = dom.row;
var safeCall = zrpc.safeCall, fmtBytes = zrpc.fmtBytes, toast = zrpc.toast;
var T = F.T, isEn = F.isEn, Ltxt = F.Ltxt, fmtGeoFlag = F.fmtGeoFlag, fmtGeoHtml = F.fmtGeoHtml;
var hBtn = F.hBtn, hEmpty = F.hEmpty, hSkel = F.hSkel, bindActivate = F.bindActivate;
var formatAppName = F.formatAppName, fmtBytesCompact = F.fmtBytesCompact, readAppQuad = F.readAppQuad;
var fmtDirTip = F.fmtDirTip, fmtDirCompact = F.fmtDirCompact, buildLiveRatePillHtml = F.buildLiveRatePillHtml;
var ingressTagHtml = F.ingressTagHtml, setInspMetaWithRate = F.setInspMetaWithRate, buildAppBarHtml = F.buildAppBarHtml;
var fmtHHMM = F.fmtHHMM, fmtHHMMSS = F.fmtHHMMSS, isDomainHost = F.isDomainHost;
var SVG_CHEVRON_RIGHT = F.SVG_CHEVRON_RIGHT, SVG_COPY = F.SVG_COPY, SVG_REFRESH = F.SVG_REFRESH, SVG_CLOCK = F.SVG_CLOCK;
var parseSchedule = F.parseSchedule, fmtScheduleRange = F.fmtScheduleRange, fmtScheduleDays = F.fmtScheduleDays;
var buildBlockStatusBadge = F.buildBlockStatusBadge, buildSchedEditorHtml = F.buildSchedEditorHtml, bindSchedEditor = F.bindSchedEditor;
var copyText = F.copyText;

return baseclass.extend({
	renderAppInspector: function(entry) {
		var self = this, appName = entry.app || '', appClass = entry.appClass || '', activeTab = entry.tab === 'endpoints' ? 'endpoints' : 'devices', token = this._inspEpToken;
		this._inspAppTab = activeTab; this.activeDrawerIp = null; this.activeDrawerMac = null; this._activeInspDev = null;
		var dispTitle = formatAppName(appName) || appName, cachedApp = null, statsApps = asArr(this.appStats && this.appStats.apps);
		for (var i = 0; i < statsApps.length; i++) { if (statsApps[i] && statsApps[i].name === appName) { cachedApp = statsApps[i]; break; } }
		if (!appClass && cachedApp && cachedApp.class) appClass = cachedApp.class;

		dom.byId('zora-insp-name').textContent = dispTitle;
		var initMeta = [];
		if (appClass) initMeta.push(appClass);
		if (cachedApp && cachedApp.bytes) initMeta.push(fmtBytes(cachedApp.bytes));
		dom.byId('zora-insp-meta').textContent = initMeta.length ? initMeta.join(' · ') : T('common.loading');
		this.renderInspectorAppIconBtn(appName, appClass, null);

		var body = dom.byId('zora-insp-body');
		body.innerHTML =
			hRow('seg-control zora-insp-tabs', [
				hBtn('seg-btn' + (activeTab === 'devices' ? ' is-active' : ''), esc(T('ep.tab_devices')), { role: 'tab', 'aria-selected': String(activeTab === 'devices'), 'data-app-insp-tab': 'devices', id: 'zora-app-tab-devices' }),
				hBtn('seg-btn' + (activeTab === 'endpoints' ? ' is-active' : ''), esc(T('ep.tab_endpoints')), { role: 'tab', 'aria-selected': String(activeTab === 'endpoints'), 'data-app-insp-tab': 'endpoints', id: 'zora-app-tab-endpoints' })
			], { role: 'tablist' }) +
			hRow('zora-insp-pane' + (activeTab === 'devices' ? '' : ' is-hidden'), hSkel([74, 52, 66]), { id: 'zora-app-pane-devices' }) +
			hRow('zora-insp-pane' + (activeTab === 'endpoints' ? '' : ' is-hidden'), hSkel([82, 60]), { id: 'zora-app-pane-endpoints' });

		var paneDevs = dom.byId('zora-app-pane-devices'), paneEp = dom.byId('zora-app-pane-endpoints');
		body.querySelectorAll('[data-app-insp-tab]').forEach(function(b) {
			b.addEventListener('click', function() {
				var tab = b.getAttribute('data-app-insp-tab');
				self._inspAppTab = tab; entry.tab = tab;
				body.querySelectorAll('[data-app-insp-tab]').forEach(function(x) {
					var on = x.getAttribute('data-app-insp-tab') === tab;
					x.classList.toggle('is-active', on); x.setAttribute('aria-selected', String(on));
				});
				if (paneDevs) paneDevs.classList.toggle('is-hidden', tab !== 'devices');
				if (paneEp) paneEp.classList.toggle('is-hidden', tab !== 'endpoints');
			});
		});

		var loadData = function(silent) {
			self._inspEpBusy = true;
			zrpc.callAppEndpoints(appName, '', '').then(function(res) {
				if (self._inspEpToken !== token) return;
				self._inspEpBusy = false;
				if (!document.body.contains(body)) return;
				var drawerSc = self.drawerEl ? self.drawerEl.scrollTop : 0, bodySc = body.scrollTop;
				res = res || {};
				var resolvedApp = res.app || appName, resolvedCls = res.app_class || appClass || '';
				entry.appClass = resolvedCls;
				if (resolvedCls !== appClass) { appClass = resolvedCls; self.renderInspectorAppIconBtn(resolvedApp, resolvedCls, null); }
				var devs = asArr(res.devices), eps = asArr(res.endpoints), totalBytes = Number(res.total_bytes || 0);
				if (totalBytes === 0 && devs.length) devs.forEach(function(d) { totalBytes += Number(d.bytes || 0); });
				if (totalBytes === 0 && cachedApp && cachedApp.bytes) totalBytes = Number(cachedApp.bytes || 0);
				var dirB = Number(res.direct_bytes || 0), prxB = Number(res.proxy_bytes || 0), metaParts = [];
				var totUp = Number(res.total_up_bytes != null ? res.total_up_bytes : (res.up_bytes || 0)) || 0;
				var totDn = Number(res.total_dn_bytes != null ? res.total_dn_bytes : (res.dn_bytes || 0)) || 0;
				if (totUp + totDn <= 0 && devs.length) devs.forEach(function(d) { totUp += Number(d.up_bytes || 0); totDn += Number(d.dn_bytes || 0); });
				if (totUp + totDn <= 0 && cachedApp) { totUp = Number(cachedApp.up_bytes || 0); totDn = Number(cachedApp.dn_bytes || 0); }
				var appUpBps = Number(res.up_bps || 0), appDnBps = Number(res.dn_bps || 0);
				if (appUpBps + appDnBps <= 0 && devs.length) devs.forEach(function(d) { appUpBps += Number(d.up_bps || 0); appDnBps += Number(d.dn_bps || 0); });
				if (appUpBps + appDnBps <= 0 && eps.length) eps.forEach(function(ep) { appUpBps += Number(ep.up_bps || 0); appDnBps += Number(ep.dn_bps || 0); });
				if (resolvedCls) metaParts.push(resolvedCls);
				metaParts.push(fmtBytes(totalBytes));
				if (dirB > 0 || prxB > 0) metaParts.push(T('ep.direct') + ' ' + fmtBytes(dirB) + ' / ' + T('ep.proxy') + ' ' + fmtBytes(prxB));
				metaParts.push(T('apps.dev_count', { n: devs.length }));
				setInspMetaWithRate(metaParts, appUpBps, appDnBps, fmtDirTip(totUp, totDn, res));
				setTextIf(dom.byId('zora-app-tab-devices'), T('ep.tab_devices') + (devs.length ? (' (' + devs.length + ')') : ''));
				setTextIf(dom.byId('zora-app-tab-endpoints'), T('ep.tab_endpoints') + (eps.length ? (' (' + eps.length + ')') : ''));

				if (paneDevs) {
					if (!devs.length) {
						paneDevs.innerHTML = hEmpty(T('ep.dev_list_empty'), 'zora-dh-empty');
					} else {
						var sumDevBytes = 0;
						devs.forEach(function(d) { sumDevBytes += Number(d.bytes || 0); });
						var denom = Math.max(1, sumDevBytes || totalBytes || 1), maxDevB = Math.max(1, Number(devs[0].bytes || 0)), honkOnApp = self.isHonkRunning();
						paneDevs.innerHTML = hRow('zora-app-dev-list', devs.map(function(d, idx) {
							var info = self.devInfoFor(d), dn = zrpc.stripEmoji(info.name || d.name) || d.ip || d.mac || '-';
							var bytesVal = Number(d.bytes || 0);
							var fillPct = bytesVal > 0 ? Math.max(8, Math.min(100, Math.round(Math.pow(bytesVal / maxDevB, 0.45) * 100))) : 0;
							var share = Math.round((bytesVal * 100) / denom);
							var epCnt = Number(d.endpoints_count || 0), lastStr = fmtHHMM(d.last_ts), subParts = [];
							var dQ = readAppQuad(d);
							var dUp = Number(d.up_bytes || 0) || (dQ ? (dQ.du + dQ.pu) : 0), dDn = Number(d.dn_bytes || 0) || (dQ ? (dQ.dd + dQ.pd) : 0);
							var dDirTip = fmtDirTip(dUp, dDn, d), dTipAttr = dDirTip ? (' data-tip="' + esc(dDirTip) + '"') : '';
							var dLiveHtml = buildLiveRatePillHtml(d.up_bps, d.dn_bps), dHasLive = !!dLiveHtml;
							if (d.ip && dn !== d.ip) subParts.push(d.ip);
							if (epCnt > 0) subParts.push(T('ep.ep_count', { n: epCnt }));
							if (lastStr) subParts.push(lastStr);
							var subLineTxt = subParts.length ? subParts.join(' · ') : (d.ip || d.mac || '—');
							var barHtml = '';
							if (dQ && (dQ.dd + dQ.du + dQ.pd + dQ.pu) > 0) {
								var qSum = dQ.dd + dQ.du + (honkOnApp ? (dQ.pd + dQ.pu) : 0);
								var mkQSeg = function(cls, v) { return (qSum > 0 && v > 0) ? ('<span class="' + cls + '" style="width:' + (v * 100 / qSum).toFixed(2) + '%"></span>') : ''; };
								barHtml = '<div class="luminous-track is-slim" aria-hidden="true"><div class="luminous-fill" style="width:' + fillPct + '%">' + mkQSeg('seg-dd', dQ.dd) + mkQSeg('seg-du', dQ.du) + (honkOnApp ? (mkQSeg('seg-pd', dQ.pd) + mkQSeg('seg-pu', dQ.pu)) : '') + '</div></div>';
							} else {
								barHtml = buildAppBarHtml(fillPct, dUp, dDn, 'var(--accent)', d);
							}
							var metaHtml = '';
							if (dQ && (dQ.dd + dQ.du + dQ.pd + dQ.pu) > 0) {
								var dirTot = dQ.dd + dQ.du, prxTot = honkOnApp ? (dQ.pd + dQ.pu) : 0;
								metaHtml = '<div class="ztd-dev-meta tabular"' + dTipAttr + '>' +
									(dirTot > 0 ? '<span class="cbd-item"><span class="cbd-dot is-direct"></span>' + T('common.direct') + ' <strong>' + fmtBytes(dirTot) + '</strong></span>' : '') +
									(prxTot > 0 ? '<span class="cbd-item"><span class="cbd-dot is-proxy"></span>' + T('common.proxy') + ' <strong>' + fmtBytes(prxTot) + '</strong></span>' : '') +
									(dUp + dDn > 0 ? '<span class="cbd-io mono">↓ ' + esc(fmtBytesCompact(dDn)) + ' · ↑ ' + esc(fmtBytesCompact(dUp)) + '</span>' : '') +
									'</div>';
							} else if (dUp + dDn > 0) {
								metaHtml = '<div class="ztd-dev-meta mono tabular"' + dTipAttr + '><span>↓ ' + esc(fmtBytesCompact(dDn)) + ' · ↑ ' + esc(fmtBytesCompact(dUp)) + '</span></div>';
							} else {
								metaHtml = '<div class="ztd-dev-meta mono tabular"><span>—</span></div>';
							}
							return hRow('ztd-dev-row zora-app-dev-card zora-drawer-card is-interactive', [
								hRow('ztd-dev-top', [
									zicons.deviceBadgeHTML(info, 28),
									'<div class="ztd-dev-id"><div class="ztd-dev-name-row">' + ((d.active || dHasLive) ? '<span class="zora-ep-live-dot" title="' + esc(T('ep.live')) + '"></span>' : '') + '<span class="ztd-dev-name">' + esc(dn) + '</span>' + ingressTagHtml(info) + '</div><span class="ztd-dev-ip mono tabular">' + esc(subLineTxt) + '</span></div>',
									dHasLive ? dLiveHtml : '<span class="badge-pill is-accent tabular">' + share + '%</span>',
									'<strong class="ztd-dev-total tabular"' + dTipAttr + '>' + fmtBytes(bytesVal) + '</strong>',
									'<span class="zora-app-chev">' + SVG_CHEVRON_RIGHT + '</span>'
								]),
								barHtml,
								metaHtml
							], { role: 'button', tabindex: '0', 'data-app-dev-idx': idx });
						}));
						paneDevs.querySelectorAll('[data-app-dev-idx]').forEach(function(card) {
							bindActivate(card, function() {
								var d = devs[Number(card.getAttribute('data-app-dev-idx'))];
								if (!d) return;
								var info = self.devInfoFor(d), dn = zrpc.stripEmoji(info.name || d.name) || d.ip || d.mac || '';
								var devObj = self.findDevice(d.ip, d.mac, { ip: d.ip || '', mac: d.mac || '', name: dn, vendor: info.vendor || '', ingress: info.ingress || '', ingress_tag: info.ingress_tag || '' });
								if (devObj) self.pushInspector({ kind: 'devapp', dev: devObj, app: resolvedApp, appClass: resolvedCls });
							});
						});
					}
				}
				if (paneEp) self.renderEndpointsSection(paneEp, res, { mode: 'app', app: resolvedApp, onRefresh: function() { loadData(false); } });
				if (silent) { body.scrollTop = bodySc; if (self.drawerEl) self.drawerEl.scrollTop = drawerSc; }
			}).catch(function() {
				if (self._inspEpToken !== token) return;
				self._inspEpBusy = false;
				if (silent || !document.body.contains(body)) return;
				var errHtml = hEmpty(T('ep.load_failed'), 'zora-dh-empty');
				if (paneDevs) paneDevs.innerHTML = errHtml;
				if (paneEp) paneEp.innerHTML = errHtml;
			});
		};
		this._inspEpRefresh = function() { loadData(true); };
		loadData(false);
	},

	renderDevAppInspector: function(entry) {
		var self = this, dev = entry.dev || {}, appName = entry.app || '', appClass = entry.appClass || '', token = this._inspEpToken;
		this._inspDevAppSchedOpen = false; this.activeDrawerIp = dev.ip || ''; this.activeDrawerMac = dev.mac || ''; this._activeInspDev = dev;
		var devInfo = this.devInfoFor(dev), devTitle = zrpc.stripEmoji(devInfo.name || dev.name) || dev.ip || dev.mac || '-', dispApp = formatAppName(appName) || appName;
		var prevEntry = (this._inspStack && this._inspStack.length > 1) ? this._inspStack[this._inspStack.length - 2] : null;
		var showDevShortcut = !!(prevEntry && prevEntry.kind === 'app');

		dom.byId('zora-insp-name').textContent = dispApp;
		dom.byId('zora-insp-meta').textContent = devTitle + (dev.ip ? (' · ' + dev.ip) : '');
		this.renderInspectorAppIconBtn(appName, appClass, devInfo);

		var body = dom.byId('zora-insp-body');
		body.innerHTML =
			hRow('zora-ep-kpis tabular', [
				['ep.total', 'zora-devapp-tot', true], ['ep.direct', 'zora-devapp-dir', false], ['ep.proxy', 'zora-devapp-prx', false], ['ep.count', 'zora-devapp-cnt', false]
			].map(function(k) {
				return '<div class="zora-ep-kpi"><span class="zora-ep-kpi-lbl">' + esc(T(k[0])) + '</span><strong class="mono" id="' + k[1] + '">-</strong>' + (k[2] ? '<span class="zora-ep-kpi-sub zora-app-dir mono tabular" id="zora-devapp-dirsplit" style="display:none"></span>' : '') + '</div>';
			}), { id: 'zora-devapp-kpis' }) +
			'<div id="zora-devapp-actbar"></div>' +
			'<div id="zora-devapp-endpoints">' + hSkel([78, 58, 68]) + '</div>';

		var resolvedIp = dev.ip || '', resolvedApp = appName, actBarEl = dom.byId('zora-devapp-actbar'), epBox = dom.byId('zora-devapp-endpoints'), loadData = null;

		var renderActBar = function() {
			if (!actBarEl || !document.body.contains(actBarEl)) return;
			var rule = self.findDevAppBlockRule(resolvedIp, resolvedApp), canAct = !!resolvedIp;
			var isBlk = !!(rule && rule.id != null), schedObj = isBlk ? parseSchedule(rule.schedule, rule.schedule_str) : null;
			var isSched = !!schedObj, blkActive = isBlk ? (rule.block_active !== false) : false, isEditorOpen = !!self._inspDevAppSchedOpen && canAct;
			var btnLbl = isBlk ? T('da.unblock') : T('da.block');
			var schedBtnCls = 'zora-da-sched-btn' + (isSched ? (blkActive ? ' is-active' : ' is-waiting') : '') + (isEditorOpen ? ' is-open' : '');
			var schedBtnTitle = !canAct ? T('da.no_ip_block') : (isSched ? (T('da.sched_title') + ' · ' + fmtScheduleRange(schedObj) + ' (' + fmtScheduleDays(schedObj.days) + ')') : T('da.sched_title'));
			var statusHtml = buildBlockStatusBadge(isBlk, isSched, blkActive, schedObj);
			var editorHtml = isEditorOpen ? buildSchedEditorHtml({ isBlk: isBlk, isSched: isSched, schedObj: schedObj, extraCls: 'zora-ep-sched-box' }) : '';

			actBarEl.innerHTML = hRow('zora-ep-toolbar', [
				hRow('zora-ep-toolbar-left', [
					hBtn('zora-da-act-btn' + (isBlk ? ' is-blocked' : ''), esc(btnLbl), { disabled: !canAct, title: !canAct ? T('da.no_ip_block') : btnLbl, id: 'zora-devapp-blk-btn' }),
					hBtn(schedBtnCls, SVG_CLOCK, { disabled: !canAct, title: schedBtnTitle, 'aria-label': T('da.sched_title'), 'aria-expanded': String(isEditorOpen), id: 'zora-devapp-sched-btn' }),
					statusHtml
				]),
				hRow('zora-ep-toolbar-right', [
					showDevShortcut ? hBtn('zora-ep-dev-link', esc(T('ep.dev_detail')) + ' ' + SVG_CHEVRON_RIGHT, { id: 'zora-devapp-dev-link' }) : '',
					hBtn('zora-ep-refresh-btn', SVG_REFRESH, { id: 'zora-devapp-refresh-btn', title: T('common.refresh'), 'aria-label': T('common.refresh') })
				])
			]) + editorHtml;

			var refreshRules = function() {
				return safeCall(zrpc.callQosList()).then(function(qr) {
					if (qr && Array.isArray(qr.rules)) {
						self.qosRules = qr.rules;
						self.updateAppsCard();
						if (self.isWidgetVisible('qos')) self.updateQosCard();
					}
					if (self._inspEpToken === token) renderActBar();
				});
			};
			var blkBtn = dom.byId('zora-devapp-blk-btn');
			if (blkBtn) blkBtn.addEventListener('click', function() {
				if (!resolvedIp) return;
				blkBtn.disabled = true;
				(isBlk ? zrpc.callQosDel(String(rule.id)) : zrpc.callQosAdd(resolvedIp, resolvedApp, 'block', '')).then(function() {
					self._inspDevAppSchedOpen = false;
					toast(T(isBlk ? 'da.toast_unblocked' : 'da.toast_blocked', { app: dispApp }), 'ok');
					return refreshRules();
				}).catch(function(err) { blkBtn.disabled = false; toast(T('da.toast_failed', { msg: (err && err.message) || '' }), 'danger'); });
			});
			var schedBtn = dom.byId('zora-devapp-sched-btn');
			if (schedBtn) schedBtn.addEventListener('click', function() { if (!resolvedIp) return; self._inspDevAppSchedOpen = !self._inspDevAppSchedOpen; renderActBar(); });
			var devLink = dom.byId('zora-devapp-dev-link');
			if (devLink) devLink.addEventListener('click', function() { self.pushInspector({ kind: 'device', dev: self.findDevice(resolvedIp, dev.mac, dev) || dev, focusLimits: false, initialTab: 'overview' }); });
			var refBtn = dom.byId('zora-devapp-refresh-btn');
			if (refBtn && loadData) refBtn.addEventListener('click', function() {
				refBtn.classList.add('is-spinning');
				loadData(function() { if (refBtn && document.body.contains(refBtn)) refBtn.classList.remove('is-spinning'); });
			});
			bindSchedEditor(actBarEl.querySelector('.zora-da-sched-editor'), {
				getIp: function() { return resolvedIp; },
				getApp: function() { return resolvedApp; },
				onCancel: function() { self._inspDevAppSchedOpen = false; renderActBar(); },
				onSaved: function() { self._inspDevAppSchedOpen = false; },
				onRefresh: refreshRules
			});
		};

		loadData = function(doneCb, silent) {
			self._inspEpBusy = true;
			zrpc.callAppEndpoints(appName, dev.ip || '', dev.mac || '').then(function(res) {
				if (self._inspEpToken !== token) return;
				self._inspEpBusy = false;
				if (!document.body.contains(body)) return;
				var drawerSc = self.drawerEl ? self.drawerEl.scrollTop : 0, bodySc = body.scrollTop;
				res = res || {};
				var prevIp = resolvedIp;
				resolvedApp = res.app || appName;
				if (res.ip) resolvedIp = res.ip;
				var resolvedCls = res.app_class || appClass || '';
				if (resolvedCls !== appClass) { appClass = resolvedCls; entry.appClass = resolvedCls; self.renderInspectorAppIconBtn(resolvedApp, resolvedCls, devInfo); }
				var eps = asArr(res.endpoints), totB = Number(res.total_bytes || 0), dirB = Number(res.direct_bytes || 0), prxB = Number(res.proxy_bytes || 0);
				var totUp = Number(res.total_up_bytes != null ? res.total_up_bytes : (res.up_bytes || 0)) || 0;
				var totDn = Number(res.total_dn_bytes != null ? res.total_dn_bytes : (res.dn_bytes || 0)) || 0;
				if (totUp + totDn <= 0 && eps.length) eps.forEach(function(ep) { totUp += Number(ep.up_bytes || 0); totDn += Number(ep.dn_bytes || 0); });
				var daUpBps = Number(res.up_bps || 0), daDnBps = Number(res.dn_bps || 0);
				if (daUpBps + daDnBps <= 0 && eps.length) eps.forEach(function(ep) { daUpBps += Number(ep.up_bps || 0); daDnBps += Number(ep.dn_bps || 0); });
				var mParts = [devTitle];
				if (resolvedIp) mParts.push(resolvedIp);
				if (totB > 0) mParts.push(fmtBytes(totB));
				setInspMetaWithRate(mParts, daUpBps, daDnBps, fmtDirTip(totUp, totDn, res));
				setTextIf(dom.byId('zora-devapp-tot'), fmtBytes(totB));
				setTextIf(dom.byId('zora-devapp-dir'), fmtBytes(dirB));
				setTextIf(dom.byId('zora-devapp-prx'), fmtBytes(prxB));
				setTextIf(dom.byId('zora-devapp-cnt'), String(eps.length));
				var dirSplitEl = dom.byId('zora-devapp-dirsplit');
				if (dirSplitEl) {
					if (totUp + totDn > 0) {
						setStyleIf(dirSplitEl, 'display', '');
						setTitleIf(dirSplitEl, fmtDirTip(totUp, totDn, res));
						dirSplitEl.innerHTML = fmtDirCompact(totUp, totDn);
					} else {
						setStyleIf(dirSplitEl, 'display', 'none');
						setTitleIf(dirSplitEl, '');
						dirSplitEl.innerHTML = '';
					}
				}
				if (!silent || (resolvedIp !== prevIp && !self._inspDevAppSchedOpen)) renderActBar();
				if (epBox) self.renderEndpointsSection(epBox, res, { mode: 'devapp', app: resolvedApp, onRefresh: function() { loadData(null, false); } });
				if (silent) { body.scrollTop = bodySc; if (self.drawerEl) self.drawerEl.scrollTop = drawerSc; }
				if (typeof doneCb === 'function') doneCb();
			}).catch(function() {
				if (self._inspEpToken !== token) return;
				self._inspEpBusy = false;
				if (!silent && document.body.contains(body) && epBox) epBox.innerHTML = hEmpty(T('ep.load_failed'), 'zora-dh-empty');
				if (typeof doneCb === 'function') doneCb();
			});
		};
		this._inspEpRefresh = function() { loadData(null, true); };
		renderActBar();
		loadData(null, false);
	},

	renderEndpointsSection: function(container, res, opts) {
		if (!container) return;
		var self = this; opts = opts || {};
		var refWasOpen = !!(container.querySelector('.zora-ep-ref[open]'));
		var mode = opts.mode || 'devapp', curApp = (res && res.app) || opts.app || '';
		var endpoints = asArr(res && res.endpoints), sigs = asArr(res && res.sigs), learnedIps = asArr(res && res.learned_ips);
		var ipGeos = (res && res.ip_geos && typeof res.ip_geos === 'object') ? res.ip_geos : {};
		var geoOf = function(ip) {
			if (!ip || typeof ip !== 'string' || !Object.prototype.hasOwnProperty.call(ipGeos, ip)) return '';
			var raw = String(ipGeos[ip] || '').trim();
			return raw ? fmtGeoFlag(raw, '') : '';
		};
		var geoHtmlOf = function(ip) {
			if (!ip || typeof ip !== 'string' || !Object.prototype.hasOwnProperty.call(ipGeos, ip)) return '';
			var raw = String(ipGeos[ip] || '').trim();
			return raw ? fmtGeoHtml(raw, '') : '';
		};
		var sortMode = (self._inspEpSort === 'bytes' || self._inspEpSort === 'time') ? self._inspEpSort : 'active';
		var rateOf = function(x) { return (Number(x && x.up_bps) || 0) + (Number(x && x.dn_bps) || 0); };
		var sorted = endpoints.slice().sort(function(a, b) {
			var ra = rateOf(a), rb = rateOf(b);
			var ba = Number(a && a.bytes) || 0, bb = Number(b && b.bytes) || 0;
			var ta = Number(a && a.last_ts) || 0, tb = Number(b && b.last_ts) || 0;
			if (sortMode === 'bytes') {
				if (bb !== ba) return bb - ba;
				if (rb !== ra) return rb - ra;
				return tb - ta;
			}
			if (sortMode === 'time') {
				if (tb !== ta) return tb - ta;
				if (rb !== ra) return rb - ra;
				return bb - ba;
			}
			if (rb !== ra) return rb - ra;
			var aa = (a && a.active) ? 1 : 0, ab = (b && b.active) ? 1 : 0;
			if (ab !== aa) return ab - aa;
			if (bb !== ba) return bb - ba;
			return tb - ta;
		});
		var activeCnt = 0;
		for (var ei = 0; ei < sorted.length; ei++) {
			if ((sorted[ei] && sorted[ei].active) || rateOf(sorted[ei]) > 0) activeCnt++;
		}
		var en = isEn();
		var sortSummary = sorted.length + (en ? ' targets' : ' 个目标') + (activeCnt ? (' · ' + activeCnt + (en ? ' active' : ' 活跃')) : '');
		var sortOpts = [
			{ k: 'active', l: Ltxt('活跃', 'Active') },
			{ k: 'bytes', l: Ltxt('流量', 'Size') },
			{ k: 'time', l: Ltxt('时间', 'Recent') }
		];
		var sortBarHtml = sorted.length ? hRow('zora-ep-sortbar', [
			'<span class="zora-ep-sort-sum tabular">' + esc(sortSummary) + '</span>',
			hRow('seg-control zora-mini-seg', sortOpts.map(function(o) {
				var on = sortMode === o.k;
				return hBtn('seg-btn' + (on ? ' is-active' : ''), esc(o.l), { role: 'tab', 'aria-selected': String(on), 'data-ep-sort': o.k });
			}), { role: 'tablist' })
		]) : '';
		var listHtml = !sorted.length ? hEmpty(T('ep.empty'), 'zora-dh-empty') : hRow('zora-ep-list', sorted.map(function(ep) {
			var host = String(ep.host || '').trim(), primary = host || String(ep.key || '').trim() || '-', rawIps = asArr(ep.ips);
			var dispIps = host ? rawIps.filter(Boolean) : rawIps.filter(function(ip) { return ip && ip !== primary; });
			var dB = Number(ep.direct_bytes || 0), pB = Number(ep.proxy_bytes || 0), outTip = ep.outbound ? String(ep.outbound) : '';
			var modePill = (dB > 0 && pB === 0) ? ('<span class="zora-ep-mode is-direct">' + esc(T('ep.direct')) + '</span>')
				: ((pB > 0 && dB === 0) ? ('<span class="zora-ep-mode is-proxy"' + (outTip ? (' title="' + esc(outTip) + '"') : '') + '>' + esc(T('ep.proxy')) + '</span>')
				: ((dB > 0 && pB > 0) ? ('<span class="zora-ep-mode is-mix"' + (outTip ? (' title="' + esc(outTip) + '"') : '') + '>' + esc(T('ep.mix')) + '</span>') : ''));
			var mkIpChip = function(ip) {
				var g = geoOf(ip), gHtml = geoHtmlOf(ip);
				var body = esc(ip) + (gHtml ? ('<span class="zora-muted-note" style="margin-left:4px;font-family:var(--font-sans);font-size:inherit;">' + gHtml + '</span>') : '');
				var tip = g ? (ip + ' · ' + g + ' (' + T('ep.copy') + ')') : T('ep.copy');
				return hBtn('zora-ep-ip-chip mono', body, { 'data-ep-copy': ip, title: tip });
			};
			var epKey = String(ep.key || '').trim();
			var epExpandKey = (curApp || '') + '|' + (host || epKey || primary);
			var ipsHtml = '';
			if (dispIps.length) {
				var headIps = dispIps.slice(0, 1), tailIps = dispIps.slice(1);
				var isExpIps = !!(self._inspEpExpanded && self._inspEpExpanded[epExpandKey]);
				ipsHtml = hRow('zora-ep-ips', [
					headIps.map(mkIpChip).join(''),
					tailIps.length ? (
						'<span class="zora-ep-ips-extra"' + (isExpIps ? '' : ' hidden') + '>' + tailIps.map(mkIpChip).join('') + '</span>' +
						hBtn('zora-ep-more-btn mono' + (isExpIps ? ' is-open' : ''), esc(isExpIps ? Ltxt('收起', 'Collapse') : ('+' + tailIps.length + ' IP')), { 'data-ep-expand-ips': epExpandKey, 'data-ep-tail-cnt': String(tailIps.length), 'aria-expanded': String(isExpIps) })
					) : ''
				]);
			}
			var metaItems = [], hits = Number(ep.hits || 0), tStr = fmtHHMMSS(ep.last_ts);
			if (hits > 0) metaItems.push(T('ep.hits', { n: hits }));
			if (tStr) metaItems.push(tStr);
			if (mode === 'app' && Number(ep.dev_count || 0) > 1) metaItems.push(T('apps.dev_count', { n: Number(ep.dev_count) }));
			var epQ = readAppQuad(ep);
			var epUp = Number(ep.up_bytes || 0) || (epQ ? (epQ.du + epQ.pu) : 0), epDn = Number(ep.dn_bytes || 0) || (epQ ? (epQ.dd + epQ.pd) : 0);
			var epLiveHtml = buildLiveRatePillHtml(ep.up_bps, ep.dn_bps), epHasLive = !!epLiveHtml;
			var epDirTip = fmtDirTip(epUp, epDn, ep), epTipAttr = epDirTip ? (' data-tip="' + esc(epDirTip) + '"') : '';
			var epDirText = (epUp + epDn > 0) ? ('&darr;&nbsp;' + esc(fmtBytesCompact(epDn)) + ' &uarr;&nbsp;' + esc(fmtBytesCompact(epUp))) : '';
			var epSubParts = [];
			if (epHasLive) {
				var totFrag = '<span class="zora-ep-tot tabular"' + epTipAttr + '>' + esc(fmtBytes(ep.bytes || 0)) + '</span>';
				if (epDirText) totFrag += ' <span class="zora-ep-dir-muted tabular"' + epTipAttr + '>(' + epDirText + ')</span>';
				epSubParts.push('<span class="zora-ep-tot-grp">' + totFrag + '</span>');
			} else if (epDirText) {
				epSubParts.push('<span class="zora-ep-dir-muted tabular"' + epTipAttr + '>' + epDirText + '</span>');
			}
			if (metaItems.length) epSubParts.push('<span>' + esc(metaItems.join(' · ')) + '</span>');
			var epSubBody = epSubParts.join('<span class="zora-dir-sep">&middot;</span>');
			var epSubHtml = epSubBody ? ('<div class="zora-ep-sub mono tabular">' + epSubBody + '</div>') : '';
			var copyTarget = host || rawIps[0] || primary, canDomAct = isDomainHost(host), primaryVal = (primary && primary !== '-') ? primary : '';
			var epHost = canDomAct ? host : '', epIp = rawIps[0] || (!canDomAct ? primaryVal : ''), canClassify = !!(canDomAct || rawIps.length > 0 || primaryVal);
			var isUnclassified = !curApp || curApp === '未识别' || curApp === 'Unclassified';
			var clsLbl = isUnclassified ? Ltxt('归类', 'Classify') : Ltxt('改归类', 'Reassign');
			var clsTip = isUnclassified ? Ltxt('手动标记所属应用（最高优先级）', 'Classify domain/IP to an app (highest priority)') : Ltxt('重新指定所属应用（最高优先级覆盖）', 'Reassign to another app (highest-priority override)');
			var actsHtml = hRow('zora-ep-acts', [
				canDomAct ? (hBtn('zora-ep-act-btn is-danger', esc(T('ep.block')), { 'data-ep-block': host, title: T('ep.block') + ' ' + host }) + hBtn('zora-ep-act-btn is-ok', esc(T('ep.allow')), { 'data-ep-allow': host, title: T('dom.allow_title', { domain: host }) })) : '',
				canClassify ? hBtn('zora-ep-act-btn zora-ep-cls-btn' + (isUnclassified ? '' : ' is-reassign'), esc(clsLbl), { 'data-ep-classify': '1', 'data-ep-host': epHost, 'data-ep-ip': epIp, title: clsTip }) : ''
			]);
			var epTopRightHtml = hRow('zora-ep-top-r', epHasLive
				? [epLiveHtml, modePill]
				: [modePill, '<span class="zora-ep-bytes mono tabular"' + epTipAttr + '>' + esc(fmtBytes(ep.bytes || 0)) + '</span>']);
			var primaryGeo = !isDomainHost(primary) ? (geoOf(primary) || geoOf(epKey)) : '';
			var primaryGeoHtml = !isDomainHost(primary) ? (geoHtmlOf(primary) || geoHtmlOf(epKey)) : '';
			return hRow('zora-ep-row', [
				hRow('zora-ep-top', [
					(ep.active || epHasLive) ? '<span class="zora-ep-live-dot" title="' + esc(T('ep.live')) + '"></span>' : '',
					'<div class="zora-ep-target-wrap"><span class="zora-ep-target mono" title="' + esc(primary + (primaryGeo ? (' · ' + primaryGeo) : '')) + '">' + esc(primary) + '</span>' + (primaryGeoHtml ? ('<span class="zora-muted-note" style="font-size:var(--fs-xs);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:140px;" title="' + esc(primaryGeo) + '">' + primaryGeoHtml + '</span>') : '') + hBtn('zora-ep-copy-inline', SVG_COPY, { 'data-ep-copy': copyTarget, title: T('ep.copy'), 'aria-label': T('ep.copy') }) + '</div>',
					epTopRightHtml
				]),
				hRow('zora-ep-bot', [hRow('zora-ep-meta-wrap', [ipsHtml, epSubHtml]), actsHtml])
			]);
		}));

		var mkRefGrp = function(lblKey, arr, withGeo) {
			return arr.length ? hRow('zora-ep-ref-grp', ['<div class="zora-ep-ref-lbl">' + esc(T(lblKey)) + '</div>', hRow('zora-ep-ref-chips', arr.map(function(s) {
				var g = withGeo ? geoOf(s) : '', gHtml = withGeo ? geoHtmlOf(s) : '';
				var body = esc(s) + (gHtml ? ('<span class="zora-muted-note" style="margin-left:4px;font-family:var(--font-sans);font-size:inherit;">' + gHtml + '</span>') : '');
				var tip = g ? (s + ' · ' + g + ' (' + T('ep.copy') + ')') : T('ep.copy');
				return hBtn('zora-ep-ref-chip mono', body, { 'data-ep-copy': s, title: tip });
			}))]) : '';
		};
		var refHtml = (sigs.length || learnedIps.length)
			? ('<details class="zora-ep-ref"' + (refWasOpen ? ' open' : '') + '><summary class="zora-ep-ref-sum"><span>' + esc(T('ep.ref_title')) + '</span><span class="zora-ep-ref-cnt mono tabular">(' + esc(sigs.length + ' · ' + learnedIps.length) + ')</span><span class="zora-ep-ref-chev">' + SVG_CHEVRON_RIGHT + '</span></summary>' + hRow('zora-ep-ref-body', [mkRefGrp('ep.ref_sigs', sigs, false), mkRefGrp('ep.ref_ips', learnedIps, true)]) + '</details>') : '';
		container.innerHTML = sortBarHtml + listHtml + refHtml;

		container.querySelectorAll('[data-ep-sort]').forEach(function(btn) {
			btn.addEventListener('click', function(ev) {
				if (ev) ev.stopPropagation();
				var k = btn.getAttribute('data-ep-sort');
				if ((k !== 'active' && k !== 'bytes' && k !== 'time') || k === self._inspEpSort) return;
				self._inspEpSort = k;
				try { localStorage.setItem('zora_ep_sort', k); } catch (_) {}
				var scrollEl = self.drawerEl, prevTop = scrollEl ? scrollEl.scrollTop : 0;
				self.renderEndpointsSection(container, res, opts);
				if (scrollEl) scrollEl.scrollTop = prevTop;
			});
		});
		container.querySelectorAll('[data-ep-classify]').forEach(function(btn) {
			btn.addEventListener('click', function(ev) {
				if (ev) ev.stopPropagation();
				if (!self.zwidgets || typeof self.zwidgets.openClassifyModal !== 'function') return;
				var epDom = btn.getAttribute('data-ep-host') || '', ip = btn.getAttribute('data-ep-ip') || '';
				if (!epDom && !ip) return;
				self.zwidgets.openClassifyModal({ domain: epDom, dst_ip: ip, network: 'tcp', dst_port: '' }, { currentApp: curApp, keepInspector: true, onSaved: function() { if (opts && typeof opts.onRefresh === 'function') opts.onRefresh(); } });
			});
		});
		container.querySelectorAll('[data-ep-copy]').forEach(function(btn) {
			btn.addEventListener('click', function(ev) { if (ev) ev.stopPropagation(); var val = btn.getAttribute('data-ep-copy') || ''; if (val) copyText(val, val); });
		});
		container.querySelectorAll('[data-ep-expand-ips]').forEach(function(btn) {
			btn.addEventListener('click', function(ev) {
				if (ev) ev.stopPropagation();
				var key = btn.getAttribute('data-ep-expand-ips') || '';
				var tailCnt = Number(btn.getAttribute('data-ep-tail-cnt') || 0);
				var extra = btn.parentNode && btn.parentNode.querySelector('.zora-ep-ips-extra');
				if (!extra) return;
				var nextOpen = extra.hidden;
				extra.hidden = !nextOpen;
				btn.classList.toggle('is-open', nextOpen);
				btn.setAttribute('aria-expanded', String(nextOpen));
				btn.textContent = nextOpen ? Ltxt('收起', 'Collapse') : ('+' + tailCnt + ' IP');
				if (!self._inspEpExpanded) self._inspEpExpanded = {};
				if (key) {
					if (nextOpen) self._inspEpExpanded[key] = true;
					else delete self._inspEpExpanded[key];
				}
			});
		});
		var bindDomBtn = function(sel, attr, rpcFn, okKey, failKey) {
			container.querySelectorAll(sel).forEach(function(btn) {
				btn.addEventListener('click', function(ev) {
					if (ev) ev.stopPropagation();
					var epDom = btn.getAttribute(attr) || '';
					if (!epDom) return;
					btn.disabled = true;
					rpcFn(epDom, 'from app inspector').then(function() { toast(T(okKey, { domain: epDom }), 'ok'); })
						.catch(function(err) { toast(T(failKey, { msg: (err && err.message) || '' }), 'danger'); })
						.finally(function() { if (document.body.contains(btn)) btn.disabled = false; });
				});
			});
		};
		bindDomBtn('[data-ep-block]', 'data-ep-block', zrpc.callDomainAdd, 'ep.toast_blocked', 'ep.toast_block_failed');
		bindDomBtn('[data-ep-allow]', 'data-ep-allow', zrpc.callDomainAllow, 'dom.toast_allowed', 'dom.toast_allow_failed');
	}
});
