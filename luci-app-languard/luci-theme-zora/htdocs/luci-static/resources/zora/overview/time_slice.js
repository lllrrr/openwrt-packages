'use strict';
'require baseclass';
'require zora.dom as dom';
'require zora.i18n as zi18n';
'require zora.rpc as zrpc';
'require zora.icons as zicons';
'require zora.ui_controls as zui';
'require zora.overview.format as F';

var esc = dom.esc, asArr = dom.asArr;
var fmtBytes = zrpc.fmtBytes, fmtRate = zrpc.fmtRate, fmtTime = zrpc.fmtTime;
var T = F.T, Ltxt = F.Ltxt, Tf = F.Tf, syncSegSlidersSafe = F.syncSegSlidersSafe;
var fmtSliceTs = F.fmtSliceTs, fmtSliceShortTs = F.fmtSliceShortTs;
var hBtn = F.hBtn, formatAppName = F.formatAppName, SVG_SETTINGS_SM = F.SVG_SETTINGS_SM;
var SVG_SEARCH = F.SVG_SEARCH, SVG_CLOSE_X = F.SVG_CLOSE_X;

function parseTsFlowTokens(q) {
	return String(q || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
}

function matchTsFlowQuery(f, tokens, clientNameMap) {
	if (!tokens || !tokens.length) return true;
	if (!f || typeof f !== 'object') return false;
	var srcIp = String(f.src_ip || f.src || '').trim();
	var devName = (clientNameMap && srcIp && clientNameMap[srcIp]) ? clientNameMap[srcIp] : '';
	var rawProto = String(f.proto || f.network || '').trim().toLowerCase();
	var dport = (f.dst_port != null && f.dst_port !== '') ? f.dst_port : ((f.dport != null && f.dport !== '') ? f.dport : (f.port || ''));
	var isQuic = (rawProto === 'udp' && Number(dport) === 443);
	var dstIp = String(f.dst_ip || f.dst || '').trim();
	var rawApp = String(f.app || '').trim();
	var appFmt = rawApp ? (formatAppName(rawApp) || '') : '';
	var routeKind = f.is_final ? 'final' : (f.is_direct ? 'direct 直连' : 'proxy 代理');
	var hay = [
		f.target || '', f.host || '', f.domain || '',
		dstIp, dport, (dstIp && dport ? (dstIp + ':' + dport) : ''),
		srcIp, f.client || '', f.dev_name || '', devName,
		rawApp, appFmt,
		f.route || '', f.chain || '', f.outbound || '', f.node || '', routeKind,
		rawProto, isQuic ? 'quic' : ''
	].join(' ').toLowerCase();
	for (var i = 0; i < tokens.length; i++) {
		if (hay.indexOf(tokens[i]) === -1) return false;
	}
	return true;
}

return baseclass.extend({
	mountTimeSliceDrawer: function() {
		var old = dom.byId('zora-timeslice-drawer');
		if (old) old.remove();
		var self = this, host = dom.byId('zora-overlays-root') || document.body;
		var drawer = E('aside', { 'class': 'glass-drawer glass-overlay-panel zora-timeslice-drawer', 'id': 'zora-timeslice-drawer', 'aria-label': Ltxt('时刻透视', 'Time Slice') }, [
			E('div', { 'class': 'sheet-grabber', 'aria-hidden': 'true' }),
			E('div', { 'id': 'zora-ts-content', 'class': 'zora-ts-content' })
		]);
		host.appendChild(drawer);
		if (window.ZoraShell && window.ZoraShell.bindSheetSwipe) window.ZoraShell.bindSheetSwipe(drawer, function() { self.closeTimeSliceDrawer(true); });
		this.timeSliceDrawerEl = drawer;
	},

	openTimeSliceDrawer: function(ts, source) {
		var self = this;
		var windowSec = arguments.length > 2 ? arguments[2] : 0;
		ts = Number(ts) || Math.floor(Date.now() / 1000);
		var winSec = (Number(windowSec) > 0) ? Math.round(Number(windowSec)) : 30;
		if (!this.timeSliceDrawerEl) this.mountTimeSliceDrawer();
		if (!this.timeSliceDrawerEl) return;
		var alreadyOpen = !!(this.timeSliceDrawerEl && this.timeSliceDrawerEl.classList.contains('is-open'));
		var existingBody = alreadyOpen ? dom.byId('zora-ts-body') : null;
		var hasRenderedFrame = !!(existingBody && this._tsLastData && !existingBody.querySelector('.zora-ts-loading'));
		if (!alreadyOpen) {
			if (window.ZoraShell) window.ZoraShell.closeOverlays();
			else {
				this.closeInspector(false); this.closeTrendDrawer(false); this.closeWidgetDrawer(false); this.closeRangePopover(false);
				if (this.zwidgets) this.zwidgets.closeAllOverlays(false);
				if (this.zproxymap) this.zproxymap.closeOverlays(false);
			}
			var oldBox = dom.byId('zora-ts-content');
			if (oldBox) oldBox.innerHTML = '';
			this._tsLastData = null;
			this._tsFlowQuery = '';
		} else if (!hasRenderedFrame) {
			this._tsLastData = null;
		}
		if (window.ZoraShell && window.ZoraShell.bindSheetSwipe) window.ZoraShell.bindSheetSwipe(this.timeSliceDrawerEl, function() { self.closeTimeSliceDrawer(true); });
		var scrim = dom.byId('zora-scrim');
		if (scrim) scrim.classList.add('is-open');
		document.body.classList.add('zora-overlay-lock');
		this.timeSliceDrawerEl.classList.add('is-open');
		var reqSeq = ++this._timeSliceSeq;
		this._timeSliceTs = ts; this._timeSliceSource = source || ''; this._timeSliceWinSec = winSec;
		this._tsExpanded = { apps: false, flows: false, dns: false };
		this._timeSliceData = { ts: ts, source: source || '', windowSec: winSec, loading: true, res: null, error: '', softLoading: hasRenderedFrame };
		this.renderTimeSliceDrawer();
		Promise.resolve().then(function() {
			if (!zrpc || typeof zrpc.callSnapshotSlice !== 'function') throw new Error(Ltxt('时刻透视接口不可用', 'Time slice API unavailable'));
			return winSec === 30 ? zrpc.callSnapshotSlice(String(ts), '30') : zrpc.callSnapshotSlice(String(ts), String(winSec));
		}).then(function(res) {
			if (reqSeq !== self._timeSliceSeq || !self.timeSliceDrawerEl || !self.timeSliceDrawerEl.classList.contains('is-open')) return;
			if (!res || res.success === false || res.ok === false) {
				self._tsLastData = null;
				self._timeSliceData = { ts: ts, source: source || '', windowSec: winSec, loading: false, res: null, error: (res && res.error) || Ltxt('查询失败', 'Query failed'), softLoading: false };
			} else {
				self._tsLastData = res;
				self._timeSliceData = { ts: ts, source: source || '', windowSec: winSec, loading: false, res: res, error: '', softLoading: false };
			}
			self.renderTimeSliceDrawer();
		}).catch(function(err) {
			if (reqSeq !== self._timeSliceSeq || !self.timeSliceDrawerEl || !self.timeSliceDrawerEl.classList.contains('is-open')) return;
			self._tsLastData = null;
			self._timeSliceData = { ts: ts, source: source || '', windowSec: winSec, loading: false, res: null, error: (err && err.message) || Ltxt('查询失败', 'Query failed'), softLoading: false };
			self.renderTimeSliceDrawer();
		});
	},

	renderTimeSliceDrawer: function() {
		var box = dom.byId('zora-ts-content'), data = this._timeSliceData;
		if (!box || !data) return;
		var self = this, res = this._tsLastData || data.res || {}, ts = Number(data.ts) || 0;
		var winSec = data.loading ? (Number(data.windowSec) || Number(res.window_sec) || 30) : (Number(res.window_sec) || Number(data.windowSec) || 30), source = String(res.source || '');
		var isSnap = source === 'snapshot_2s', isMinute = source === 'minute_ring_1m', isArchive = source === 'archive_1m';
		var bsec = Number(res && res.bucket_sec) || 60;
		var badgeCls = '', badgeTxt = '', badgeHtml = '';
		if (data.loading) {
			badgeCls = 'is-muted';
			badgeTxt = Ltxt('查询中…', 'Querying…');
			badgeHtml = '<span class="z-status zora-ts-badge is-muted"><span class="z-status-dot" aria-hidden="true"></span><span>' + esc(badgeTxt) + '</span></span>';
		} else if (!data.error) {
			badgeCls = isSnap ? 'is-ok' : ((isArchive || isMinute) ? 'is-accent' : 'is-warn');
			badgeTxt = isSnap
				? Ltxt('精确 2s 快照', 'Exact 2s Snapshot')
				: (isArchive
					? ((bsec > 0 && bsec < 60)
						? Tf('ts.src_archive_sec', { sec: bsec }, '{sec} 秒磁盘归档', '{sec}s Disk Archive')
						: Tf('ts.src_archive_1m', null, '1 分钟磁盘归档', '1m Disk Archive'))
					: (isMinute
						? ((bsec > 0 && bsec < 60)
							? Tf('ts.src_agg_sec', { sec: bsec }, '{sec} 秒聚合快照', '{sec}s Aggregated Snapshot')
							: Tf('ts.src_minute_1m', null, '1 分钟聚合快照', '1m Aggregated Snapshot'))
						: Ltxt('历史日志窗口', 'Historical Window')));
			badgeHtml = '<span class="z-status zora-ts-badge ' + badgeCls + '"><span class="z-status-dot" aria-hidden="true"></span><span>' + esc(badgeTxt) + '</span></span>';
		}
		var subParts = [Ltxt('约前后 ' + winSec + ' 秒', 'Around ±' + winSec + 's')];
		if (!data.loading && (isSnap || isMinute || isArchive) && res.frame_ts != null) subParts.push(Ltxt('采样时刻 ', 'Sampled at ') + fmtSliceTs(res.frame_ts));
		var ret = (res.retention && typeof res.retention === 'object') ? res.retention : null;
		var earliestTs = 0;
		if (ret) {
			[Number(ret.archive_oldest_ts) || 0, Number(ret.minute_oldest_ts) || 0, Number(ret.flow_log_oldest_ts) || 0, Number(ret.snapshot_oldest_ts) || 0].forEach(function(v) {
				if (v > 0 && (earliestTs === 0 || v < earliestTs)) earliestTs = v;
			});
		}
		var retLineText = '', retLineHtml = '';
		if (!data.loading && !data.error && ret) {
			var archDays = (ret.archive_days != null && isFinite(Number(ret.archive_days))) ? Number(ret.archive_days) : 0;
			var archOld = Number(ret.archive_oldest_ts) || 0;
			var minHrs = (ret.minute_hours != null && isFinite(Number(ret.minute_hours))) ? Number(ret.minute_hours) : null;
			var minOld = Number(ret.minute_oldest_ts) || 0;
			if (archDays > 0 && archOld > 0) {
				retLineText = Tf('ts.retention_archive', { time: fmtSliceShortTs(archOld), days: archDays }, '可回溯至 {time}（磁盘归档 {days} 天）', 'History back to {time} ({days}d disk archive)');
			} else if (minHrs && minHrs > 0 && minOld > 0) {
				retLineText = Tf('ts.retention_until', { time: fmtSliceShortTs(minOld), hours: minHrs }, '保留范围至 {time}（约 {hours}h 分钟级历史）', 'Retained back to {time} (~{hours}h minute history)');
			} else if (earliestTs > 0) {
				retLineText = Tf('ts.retention_short', { time: fmtSliceShortTs(earliestTs) }, '当前记录保留至 {time}', 'Retained back to {time}');
			}
			if (retLineText) retLineHtml = '<div class="zora-ts-ret-note">' + esc(retLineText) + '</div>';
		}
		var view = (this._tsView === 'app') ? 'app' : 'device';
		var viewSegHtml = '<div class="zora-ts-view-seg seg-control zora-mini-seg" id="zora-ts-view-seg" role="tablist" aria-label="' + esc(Ltxt('透视视图', 'Slice View')) + '">' +
			'<button type="button" class="seg-btn' + (view === 'device' ? ' is-active' : '') + '" role="tab" aria-selected="' + (view === 'device' ? 'true' : 'false') + '" data-ts-view="device">' + esc(Ltxt('按设备', 'By Device')) + '</button>' +
			'<button type="button" class="seg-btn' + (view === 'app' ? ' is-active' : '') + '" role="tab" aria-selected="' + (view === 'app' ? 'true' : 'false') + '" data-ts-view="app">' + esc(Ltxt('按应用', 'By App')) + '</button></div>';
		var tsSt = data;
		var baseTs = Number((!data.loading && (isSnap || isMinute || isArchive) && res.frame_ts != null) ? res.frame_ts : ts) || ts;
		var stepSec = isSnap ? 2 : ((isMinute || isArchive) ? (bsec || 60) : Math.max(60, Number(res && res.window_sec) || 60));
		var stepLbl = stepSec < 60 ? (stepSec + 's') : ((stepSec % 60 === 0) ? ((stepSec / 60) + 'm') : (stepSec + 's'));
		var prevDisabled = data.loading || (baseTs <= stepSec);
		var nextDisabled = data.loading || (baseTs + stepSec > Math.floor(Date.now() / 1000) + 2);
		var prevTip = Tf('ts.step_prev', null, '上一帧', 'Previous frame') + ' (-' + stepLbl + ')';
		var nextTip = Tf('ts.step_next', null, '下一帧', 'Next frame') + ' (+' + stepLbl + ')';
		this._tsStepMeta = { baseTs: baseTs, stepSec: stepSec, source: tsSt.source };

		var langKey = zi18n.isEn() ? 'en' : 'zh';
		var existingBodyEl = dom.byId('zora-ts-body');
		var shellMounted = !!(existingBodyEl && box.contains(existingBodyEl) && box.getAttribute('data-ts-lang') === langKey);
		if (shellMounted) {
			var titleRow = box.querySelector('.zora-ts-title-row');
			if (titleRow) {
				var titleEl = titleRow.querySelector('.zora-ts-title');
				if (titleEl) titleEl.textContent = fmtSliceTs(ts);
				if (!(data.loading && data.softLoading)) {
					var oldBadge = titleRow.querySelector('.zora-ts-badge');
					if (badgeHtml) {
						if (oldBadge) {
							oldBadge.className = 'z-status zora-ts-badge ' + badgeCls;
							oldBadge.innerHTML = '<span class="z-status-dot" aria-hidden="true"></span><span>' + esc(badgeTxt) + '</span>';
						} else {
							titleRow.insertAdjacentHTML('beforeend', badgeHtml);
						}
					} else if (oldBadge) {
						oldBadge.remove();
					}
				}
			}
			var headInfo = box.querySelector('.zora-ts-head-info');
			if (headInfo) {
				var subEl = headInfo.querySelector('.zora-ts-sub');
				if (subEl) subEl.textContent = subParts.join(' · ');
				if (!(data.loading && data.softLoading)) {
					var retEl = headInfo.querySelector('.zora-ts-ret-note');
					if (retLineText) {
						if (retEl) retEl.textContent = retLineText;
						else headInfo.insertAdjacentHTML('beforeend', retLineHtml);
					} else if (retEl) {
						retEl.remove();
					}
				}
			}
			var pBtn = dom.byId('zora-ts-prev'), nBtn = dom.byId('zora-ts-next'), lblEl = box.querySelector('.zora-ts-step-lbl');
			if (pBtn) { pBtn.disabled = prevDisabled; pBtn.title = prevTip; pBtn.setAttribute('aria-label', prevTip); }
			if (nBtn) { nBtn.disabled = nextDisabled; nBtn.title = nextTip; nBtn.setAttribute('aria-label', nextTip); }
			if (lblEl) lblEl.textContent = stepLbl;
			this.renderTimeSliceBody();
			return;
		}

		var stepGrpHtml = '<div class="zora-ts-step-grp">' +
			'<button type="button" class="micro-pill is-xs zora-ts-step-btn" id="zora-ts-prev" title="' + esc(prevTip) + '" aria-label="' + esc(prevTip) + '"' + (prevDisabled ? ' disabled' : '') + '><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 12H5"/><path d="m12 19-7-7 7-7"/></svg></button>' +
			'<span class="zora-ts-step-lbl mono tabular">' + esc(stepLbl) + '</span>' +
			'<button type="button" class="micro-pill is-xs zora-ts-step-btn" id="zora-ts-next" title="' + esc(nextTip) + '" aria-label="' + esc(nextTip) + '"' + (nextDisabled ? ' disabled' : '') + '><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/><path d="m12 5 7 7-7 7"/></svg></button>' +
			'</div>';
		var cfgTip = Tf('ts.open_sampling_cfg', null, '调整单分钟采样上限', 'Configure per-minute flow cap');
		var header = '<div class="zora-ts-head"><div class="zora-ts-head-info"><div class="zora-ts-kicker">' + esc(Ltxt('时刻透视', 'Time Slice')) + '</div><div class="zora-ts-title-row"><div class="zora-ts-title mono tabular">' + esc(fmtSliceTs(ts)) + '</div>' + badgeHtml + '</div><div class="zora-ts-sub">' + esc(subParts.join(' · ')) + '</div>' + retLineHtml + '</div><div class="zora-ts-actions">' +
			hBtn('btn-ghost is-sm', esc(Ltxt('连接日志', 'Flow Logs')), { 'data-ts-open-logs': 'flows' }) +
			hBtn('btn-ghost is-sm', esc(Ltxt('DNS 日志', 'DNS Logs')), { 'data-ts-open-logs': 'dns' }) +
			'<button type="button" class="zora-ts-cfg-btn" id="zora-ts-open-cfg" title="' + esc(cfgTip) + '" aria-label="' + esc(cfgTip) + '">' + SVG_SETTINGS_SM + '</button>' +
			hBtn('btn-ghost is-sm', esc(T('common.close')), { id: 'zora-ts-close' }) +
			'</div></div><div class="zora-ts-topbar">' + viewSegHtml + stepGrpHtml + '</div><div id="zora-ts-body" class="zora-ts-body"></div>';

		box.innerHTML = header;
		box.setAttribute('data-ts-lang', langKey);
		box.querySelectorAll('[data-ts-open-logs]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var subtab = btn.getAttribute('data-ts-open-logs') || 'flows';
				self.closeTimeSliceDrawer(true);
				window.dispatchEvent(new CustomEvent('zora:open-logs', { detail: { subtab: subtab } }));
			});
		});
		var prevBtn = dom.byId('zora-ts-prev');
		if (prevBtn) prevBtn.addEventListener('click', function() {
			if (prevBtn.disabled) return;
			var sm = self._tsStepMeta;
			if (!sm) return;
			var baseTs = sm.baseTs, stepSec = sm.stepSec;
			self.openTimeSliceDrawer(baseTs - stepSec, sm.source, Math.max(1, Math.floor(stepSec / 2)));
		});
		var nextBtn = dom.byId('zora-ts-next');
		if (nextBtn) nextBtn.addEventListener('click', function() {
			if (nextBtn.disabled) return;
			var sm = self._tsStepMeta;
			if (!sm) return;
			var baseTs = sm.baseTs, stepSec = sm.stepSec;
			self.openTimeSliceDrawer(baseTs + stepSec, sm.source, Math.max(1, Math.floor(stepSec / 2)));
		});
		var cfgBtn = dom.byId('zora-ts-open-cfg');
		if (cfgBtn) cfgBtn.addEventListener('click', function() {
			self.closeTimeSliceDrawer(true);
			window.dispatchEvent(new CustomEvent('zora:open-settings', { detail: { tab: 'system', focus: 'zora-sp-ts1m-f' } }));
		});
		var cBtn = dom.byId('zora-ts-close'); if (cBtn) cBtn.addEventListener('click', function() { self.closeTimeSliceDrawer(true); });
		box.querySelectorAll('[data-ts-view]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var next = btn.getAttribute('data-ts-view') === 'app' ? 'app' : 'device';
				if (self._tsView === next) return;
				self._tsView = next;
				box.querySelectorAll('[data-ts-view]').forEach(function(b) {
					var on = b.getAttribute('data-ts-view') === next;
					b.classList.toggle('is-active', on); b.setAttribute('aria-selected', String(on));
				});
				syncSegSlidersSafe(box);
				self.renderTimeSliceBody();
			});
		});
		syncSegSlidersSafe(box);
		this.renderTimeSliceBody();
	},

	renderTimeSliceBody: function() {
		var body = dom.byId('zora-ts-body'), data = this._timeSliceData;
		if (!body || !data) return;
		var self = this;
		if (data.loading) {
			if (data.softLoading) {
				body.style.transition = 'opacity 140ms ease';
				body.style.opacity = '0.55';
				return;
			}
			body.style.opacity = '';
			body.innerHTML = '<div class="zora-ts-loading">' + zui.skeletonRowsHtml(6) + '</div>';
			return;
		}
		if (data.error) {
			body.style.opacity = '';
			body.innerHTML = '<div class="z-banner is-danger" role="alert"><span class="z-banner-dot" aria-hidden="true"></span><div class="z-banner-body"><div class="z-banner-title">' + esc(Ltxt('时刻透视加载失败', 'Time Slice query failed')) + '</div><div class="mono" style="font-size:var(--fs-xs);white-space:pre-wrap;overflow-wrap:anywhere;">' + esc(data.error) + '</div></div><div class="z-banner-acts">' + hBtn('btn-ghost is-sm', esc(Ltxt('重试', 'Retry')), { id: 'zora-ts-retry' }) + '</div></div>';
			var rBtn = dom.byId('zora-ts-retry');
			if (rBtn) rBtn.addEventListener('click', function() { self.openTimeSliceDrawer(data.ts, data.source, data.windowSec); });
			return;
		}
		var res = this._tsLastData || data.res || {};
		var source = String(res.source || ''), isSnap = source === 'snapshot_2s', isMinute = source === 'minute_ring_1m', isArchive = source === 'archive_1m';
		var bsec = Number(res && res.bucket_sec) || 60;
		var isExactSlice = isSnap || isMinute || isArchive;
		var deltaTip = isSnap
			? Ltxt('本 2 秒增量', '2s delta')
			: (isExactSlice
				? ((bsec > 0 && bsec < 60) ? Ltxt('本 ' + bsec + ' 秒增量', bsec + 's delta') : Ltxt('本分钟增量', '1m delta'))
				: '');
		var fmtSliceBytes = function(v) {
			var n = Number(v) || 0;
			if (!isExactSlice) return fmtBytes(n);
			return n > 0 ? ('+' + fmtBytes(n)) : '0 B';
		};
		var deltaCls = isExactSlice ? ' is-delta' : '';
		var deltaTitleAttr = deltaTip ? (' title="' + esc(deltaTip) + '"') : '';
		var view = (this._tsView === 'app') ? 'app' : 'device';
		var exp = this._tsExpanded || (this._tsExpanded = { apps: false, flows: false, dns: false });
		var openFolds = {};
		body.querySelectorAll('details[data-ts-section]').forEach(function(el) {
			if (el.open) openFolds[el.getAttribute('data-ts-section')] = true;
		});
		var clients = asArr(res.clients), flows = asArr(res.flows), dns = asArr(res.dns);
		var note = (!isExactSlice)
			? '<div class="z-banner is-warn"><span class="z-banner-dot" aria-hidden="true"></span><div class="z-banner-body">' + esc(Ltxt('历史日志窗口为已关闭流与 DNS 日志的近似汇总；速率为窗口均值。', 'Historical window is an approximation aggregated from closed flows and DNS logs; rates are window averages.')) + '</div></div>'
			: '';

		var lat = (res.latency && typeof res.latency === 'object') ? res.latency : null;
		var hasLat = !!(lat && ((lat.wan_ms != null && isFinite(Number(lat.wan_ms))) || (lat.dns_ms != null && isFinite(Number(lat.dns_ms))) || (lat.proxy_ms != null && isFinite(Number(lat.proxy_ms))) || (lat.loss_pct != null && isFinite(Number(lat.loss_pct)))));
		var fmtMs = function(v) {
			if (v == null || !isFinite(Number(v))) return '—';
			var n = Number(v);
			return (n >= 100 ? Math.round(n) : (Math.round(n * 10) / 10)) + ' ms';
		};
		var fmtLoss = function(v) {
			if (v == null || !isFinite(Number(v))) return '—';
			return (Math.round(Number(v) * 10) / 10) + '%';
		};
		var latHtml = '';
		if (hasLat) {
			var lossNum = (lat.loss_pct != null && isFinite(Number(lat.loss_pct))) ? Number(lat.loss_pct) : 0;
			var lossCls = lossNum >= 5 ? ' is-danger' : (lossNum > 0 ? ' is-warn' : '');
			latHtml = '<div class="zora-ts-latency-bar">' +
				'<div class="zora-ts-lat-item"><span class="zora-ts-lat-lbl">' + esc(Tf('ts.lat_wan', null, 'WAN 延迟', 'WAN RTT')) + '</span><span class="zora-ts-lat-val mono tabular">' + esc(fmtMs(lat.wan_ms)) + '</span></div>' +
				'<div class="zora-ts-lat-item"><span class="zora-ts-lat-lbl">' + esc(Tf('ts.lat_dns', null, '本地 DNS', 'Local DNS')) + '</span><span class="zora-ts-lat-val mono tabular">' + esc(fmtMs(lat.dns_ms)) + '</span></div>' +
				'<div class="zora-ts-lat-item"><span class="zora-ts-lat-lbl">' + esc(Tf('ts.lat_proxy', null, '代理节点', 'Proxy RTT')) + '</span><span class="zora-ts-lat-val mono tabular">' + esc(fmtMs(lat.proxy_ms)) + '</span></div>' +
				'<div class="zora-ts-lat-item"><span class="zora-ts-lat-lbl">' + esc(Tf('ts.lat_loss', null, '丢包', 'Loss')) + '</span><span class="zora-ts-lat-val mono tabular' + lossCls + '">' + esc(fmtLoss(lat.loss_pct)) + '</span></div>' +
			'</div>';
		}

		var capNoteHtml = '';
		var capFlows = Number(res.cap_flows) || 0, totalFlowsRaw = Number(res.total_flows) || 0;
		if (capFlows > 0 && totalFlowsRaw > capFlows) {
			var capCfgTip = Tf('ts.open_sampling_cfg', null, '调整单分钟采样上限', 'Configure per-minute flow cap');
			capNoteHtml = '<button type="button" class="zora-ts-cap-note is-clickable mono tabular" data-ts-open-cfg="1" title="' + esc(capCfgTip) + '" aria-label="' + esc(capCfgTip) + '">' + esc(Tf('ts.cap_note', { cap: capFlows, total: totalFlowsRaw }, '单帧上限保留前 {cap} 条流（原始共 {total} 条）', 'Frame cap keeps top {cap} flows ({total} total)')) + '</button>';
		}

		var fmtCountBadge = function(shown, total) {
			if (total > shown) return Tf('ts.shown_of', { shown: shown, total: total }, '显示 {shown} / {total}', '{shown} of {total}');
			return String(shown);
		};
		var secHead = function(title, countTxt) { return '<div class="zora-ts-sec-head"><span>' + esc(title) + '</span><span class="z-tag is-mono">' + esc(countTxt) + '</span></div>'; };
		var emptyHtml = function(txt) { return '<div class="zora-ts-empty">' + esc(txt) + '</div>'; };
		var routeInfo = function(isDirect, isProxy, directBps, proxyBps) {
			var dir = !!isDirect || (Number(directBps) || 0) > 0;
			var prx = !!isProxy || (Number(proxyBps) || 0) > 0;
			if (dir && prx) return { cls: 'is-warn', kind: 'is-mixed', label: Ltxt('混合', 'Mixed') };
			if (prx) return { cls: 'is-accent', kind: 'is-proxy', label: Ltxt('代理', 'Proxy') };
			if (dir) return { cls: 'is-ok', kind: 'is-direct', label: Ltxt('直连', 'Direct') };
			return { cls: 'is-muted', kind: 'is-unknown', label: '—' };
		};
		var routePillHtml = function(info) { return '<span class="z-status ' + info.cls + '" data-route-kind="' + info.kind + '"><span class="z-status-dot" aria-hidden="true"></span><span>' + esc(info.label) + '</span></span>'; };
		var ratePairHtml = function(dn, up, fallback) {
			return (Number(dn) || Number(up)) ? (zicons.ARROW_DN + ' ' + esc(fmtRate(dn)) + ' ' + zicons.ARROW_UP + ' ' + esc(fmtRate(up))) : (fallback || '');
		};
		var subflowHtml = function(f) {
			var target = f.target || '-';
			var routeTxt = String(f.route || (f.is_direct ? 'direct' : 'proxy'));
			var pill = routePillHtml(routeInfo(!!f.is_direct, !f.is_direct, 0, 0));
			var rateHtml = ratePairHtml(f.dn_bps, f.up_bps, '');
			var nodeHtml = (routeTxt && routeTxt.toLowerCase() !== 'direct' && routeTxt.toLowerCase() !== 'proxy') ? '<span class="zora-ts-subflow-node" title="' + esc(routeTxt) + '">' + esc(routeTxt) + '</span>' : '';
			return '<div class="zora-ts-subflow" data-ts-flow="' + esc(target) + '">' +
				'<span class="zora-ts-subflow-target mono" title="' + esc(target) + '">' + esc(target) + '</span>' +
				nodeHtml + pill + (f.is_final ? '<span class="z-tag">Final</span>' : '') +
				(rateHtml ? '<span class="zora-ts-subflow-rate mono tabular">' + rateHtml + '</span>' : '') +
				'<span class="zora-ts-subflow-bytes mono tabular' + deltaCls + '"' + deltaTitleAttr + '>' + esc(fmtSliceBytes(f.bytes || 0)) + '</span></div>';
		};
		var appFlowsFor = function(clientIp, appName) {
			var ipStr = String(clientIp || ''), appKey = String(appName || '').trim();
			return flows.filter(function(f) { return String(f.src_ip || '') === ipStr && String(f.app || '').trim() === appKey; });
		};
		var appFlowsHtml = function(clientIp, appName) {
			var af = appFlowsFor(clientIp, appName);
			if (af.length) return af.map(subflowHtml).join('');
			var emptyMsg = (capFlows > 0 && totalFlowsRaw > capFlows)
				? Tf('ts.no_app_flows_capped', { cap: capFlows, total: totalFlowsRaw }, '该应用连接未进入本帧 Top {cap} 采样（全网共 {total} 条流），可在「设置 → 系统 → 存储策略」调大单分钟流采样上限', 'Connection fell outside this frame\'s Top {cap} sample ({total} total flows). Increase Max Flows/Min in Settings → System → Storage Policy.')
				: Tf('ts.no_app_flows_agg', null, '本时刻仅保留了应用流量汇总，未记录该应用的单条连接明细', 'Only aggregated app traffic was kept for this slice; no individual flow target was retained.');
			return '<div class="zora-ts-empty zora-ts-subempty">' + esc(emptyMsg) + '</div>';
		};
		var appIconHtml = function(appRaw, appClass) {
			return (zicons && typeof zicons.appBadgeHTML === 'function') ? zicons.appBadgeHTML(appRaw, appClass || '', 16, 'is-micro') : '';
		};
		var sortedClients = clients.slice().sort(function(a, b) {
			var aT = Number(a.total_bps) || 0, bT = Number(b.total_bps) || 0;
			var aB = Number(a.bytes) || 0, bB = Number(b.bytes) || 0;
			if (isExactSlice) return (bT - aT) || (bB - aB) || String(a.ip || '').localeCompare(String(b.ip || ''));
			return (bB - aB) || (bT - aT) || String(a.ip || '').localeCompare(String(b.ip || ''));
		});
		var appGroupMap = {};
		sortedClients.forEach(function(c) {
			asArr(c.apps).forEach(function(a) {
				var appRaw = String(a.app || '').trim();
				var g = appGroupMap[appRaw];
				if (!g) g = appGroupMap[appRaw] = { app: appRaw, class: a.class || '', dn_bps: 0, up_bps: 0, total_bps: 0, bytes: 0, direct_bps: 0, proxy_bps: 0, is_direct: false, is_proxy: false, devices: [] };
				if (!g.class && a.class) g.class = a.class;
				g.dn_bps += Number(a.dn_bps) || 0;
				g.up_bps += Number(a.up_bps) || 0;
				g.total_bps += Number(a.total_bps) || 0;
				g.bytes += Number(a.bytes) || 0;
				g.direct_bps += Number(a.direct_bps) || 0;
				g.proxy_bps += Number(a.proxy_bps) || 0;
				g.is_direct = g.is_direct || !!a.is_direct || (Number(a.direct_bps) || 0) > 0;
				g.is_proxy = g.is_proxy || !!a.is_proxy || (Number(a.proxy_bps) || 0) > 0;
				g.devices.push({ client: c, app: a });
			});
		});
		var appGroups = Object.keys(appGroupMap).map(function(k) { return appGroupMap[k]; });
		if (!appGroups.length && asArr(res.apps).length) {
			asArr(res.apps).forEach(function(a) {
				if (!a) return;
				var appRaw = String(a.app || a.name || '').trim();
				if (!appRaw) return;
				appGroups.push({
					app: appRaw, class: a.class || '', dn_bps: Number(a.dn_bps) || 0, up_bps: Number(a.up_bps) || 0,
					total_bps: Number(a.total_bps) || 0, bytes: Number(a.bytes) || 0,
					direct_bps: Number(a.direct_bps) || 0, proxy_bps: Number(a.proxy_bps) || 0,
					is_direct: !!a.is_direct || (Number(a.direct_bps) || 0) > 0,
					is_proxy: !!a.is_proxy || (Number(a.proxy_bps) || 0) > 0, devices: []
				});
			});
		}
		appGroups.sort(function(a, b) {
			if (isExactSlice) return ((b.total_bps || 0) - (a.total_bps || 0)) || ((b.bytes || 0) - (a.bytes || 0)) || String(a.app).localeCompare(String(b.app));
			return ((b.bytes || 0) - (a.bytes || 0)) || ((b.total_bps || 0) - (a.total_bps || 0)) || String(a.app).localeCompare(String(b.app));
		});

		var allEmpty = (!sortedClients.length && !appGroups.length && !flows.length && !dns.length);
		if (allEmpty) {
			var ret = (res.retention && typeof res.retention === 'object') ? res.retention : null;
			var reqTs = Number(res.requested_ts || data.ts) || 0;
			var earliestTs = 0;
			var archDaysEmpty = (ret && ret.archive_days != null && isFinite(Number(ret.archive_days))) ? Number(ret.archive_days) : 0;
			if (ret) {
				[Number(ret.archive_oldest_ts) || 0, Number(ret.minute_oldest_ts) || 0, Number(ret.flow_log_oldest_ts) || 0, Number(ret.snapshot_oldest_ts) || 0].forEach(function(v) {
					if (v > 0 && (earliestTs === 0 || v < earliestTs)) earliestTs = v;
				});
			}
			var emptyTip = '';
			if (ret && ret.minute_hours != null && Number(ret.minute_hours) === 0 && !(archDaysEmpty > 0)) {
				emptyTip = Tf('ts.retention_off_tip', null, '分钟级历史保留已关闭，仅保留近期实时快照与流日志。可在「设置 → 系统」中调整保留时长。', 'Minute-level history retention is disabled; only recent 2s snapshots and flow logs are kept. Adjust retention in Settings → System.');
			} else if (earliestTs > 0 && reqTs > 0 && reqTs < earliestTs) {
				emptyTip = Tf('ts.retention_empty_tip', { time: fmtSliceShortTs(earliestTs) }, '该时刻早于当前最早保留记录（{time}），历史明细已滚动清理。', 'This timestamp is earlier than the oldest retained record ({time}) and has rotated out.');
			}
			if (emptyTip) {
				body.innerHTML = latHtml + '<div class="zora-ts-empty-guide">' + esc(emptyTip) + '</div>';
				return;
			}
		}

		var APP_CAP = 12, FLOW_CAP = 15, DNS_CAP = 15;
		var visClients = sortedClients;
		var visApps = (exp.apps || appGroups.length <= APP_CAP) ? appGroups : appGroups.slice(0, APP_CAP);
		var visDns = (exp.dns || dns.length <= DNS_CAP) ? dns : dns.slice(0, DNS_CAP);
		var trueClients = Math.max(sortedClients.length, Number(res.total_clients) || 0);
		var trueApps = Math.max(appGroups.length, Number(res.total_apps) || 0);
		var trueFlows = Math.max(flows.length, Number(res.total_flows) || 0);
		var trueDns = Math.max(dns.length, Number(res.total_dns) || 0);
		var clientNameMap = {};
		clients.forEach(function(c) {
			if (c && c.ip) {
				var nm = zrpc.stripEmoji(c.name) || c.name || '';
				if (nm) clientNameMap[String(c.ip)] = nm;
			}
		});
		var moreBtnHtml = function(key, expanded, label) {
			return '<button type="button" class="zora-ts-more-btn" data-ts-more="' + key + '" aria-expanded="' + (expanded ? 'true' : 'false') + '">' + esc(label) + '</button>';
		};
		var lessLabel = Tf('ts.show_less', null, '收起', 'Show less');

		var renderAppDetails = function(c, a) {
			var appRaw = String(a.app || '').trim();
			var appName = formatAppName(a.app) || a.app || Ltxt('未知应用', 'Unknown App');
			var info = routeInfo(!!a.is_direct, !!a.is_proxy, a.direct_bps, a.proxy_bps);
			var hasRate = !!(Number(a.dn_bps) || Number(a.up_bps));
			var rateHtml = hasRate ? (zicons.ARROW_DN + ' ' + esc(fmtRate(a.dn_bps)) + ' ' + zicons.ARROW_UP + ' ' + esc(fmtRate(a.up_bps))) : '—';
			var rateCls = (isExactSlice && hasRate) ? ' is-primary-rate' : '';
			var bytesTxt = isExactSlice ? ((Number(a.bytes) || 0) > 0 ? ('+' + fmtBytes(a.bytes || 0)) : '0 B') : fmtBytes(a.bytes || 0);
			return '<details class="zora-ts-app" data-ts-app="' + esc(appRaw) + '" data-ts-app-ip="' + esc(String(c.ip || '')) + '">' +
				'<summary class="zora-ts-app-row">' +
					'<span class="zora-ts-app-chev" aria-hidden="true">▸</span>' +
					'<span class="zora-ts-app-ico" aria-hidden="true">' + appIconHtml(appRaw, a.class) + '</span>' +
					'<span class="zora-ts-app-name" title="' + esc(appName) + '">' + esc(appName) + '</span>' +
					routePillHtml(info) +
					'<span class="zora-ts-app-rate tabular' + rateCls + '">' + rateHtml + '</span>' +
					'<span class="zora-ts-app-bytes mono tabular' + deltaCls + '"' + deltaTitleAttr + '>' + esc(bytesTxt) + '</span>' +
				'</summary>' +
				'<div class="zora-ts-app-flows">' + appFlowsHtml(c.ip, appRaw) + '</div></details>';
		};
		var renderDeviceCard = function(c) {
			var devName = zrpc.stripEmoji(c.name) || c.name || c.ip || '-';
			var dn = Number(c.dn_bps) || 0, up = Number(c.up_bps) || 0;
			var rateHtml = (dn || up) ? ratePairHtml(dn, up, '—') : '—';
			var rateCls = (isExactSlice && (dn || up)) ? ' is-primary-rate' : '';
			var dirBps = Number(c.direct_bps) || 0, prxBps = Number(c.proxy_bps) || 0;
			var splitTag = (dirBps > 0 && prxBps > 0) ? '<span class="z-tag"><span class="zora-ts-split-dot is-dir" aria-hidden="true"></span><span class="zora-ts-split-dot is-prx" aria-hidden="true"></span><span>' + esc(Ltxt('直连/代理', 'Direct/Proxy')) + '</span></span>' : '';
			var cApps = asArr(c.apps);
			var nestedApps = cApps.length ? '<div class="zora-ts-apps">' + cApps.map(function(a) { return renderAppDetails(c, a); }).join('') + '</div>'
				: '<div class="zora-ts-empty zora-ts-dev-empty">' + esc(Ltxt('该设备无应用明细', 'No app breakdown for this device')) + '</div>';
			return '<div class="zora-ts-dev-card zora-drawer-card" data-ts-device="' + esc(String(c.ip || '')) + '">' +
				'<div class="zora-ts-dev-head"><div class="zora-ts-dev-id"><span class="zora-ts-dev-name" title="' + esc(devName) + '">' + esc(devName) + '</span><span class="zora-ts-dev-ip mono">' + esc(c.ip || '-') + '</span></div>' +
				'<div class="zora-ts-dev-stats"><span class="zora-ts-dev-rate tabular' + rateCls + '">' + rateHtml + '</span><span class="zora-ts-dev-bytes mono tabular' + deltaCls + '"' + deltaTitleAttr + '>' + esc(fmtSliceBytes(c.bytes || 0)) + '</span>' + splitTag + '</div></div>' +
				nestedApps + '</div>';
		};
		var renderAppGroupCard = function(g) {
			var appName = formatAppName(g.app) || g.app || Ltxt('未知应用', 'Unknown App');
			var info = routeInfo(g.is_direct, g.is_proxy, g.direct_bps, g.proxy_bps);
			var gDn = Number(g.dn_bps) || 0, gUp = Number(g.up_bps) || 0;
			var rateHtml = (gDn || gUp) ? ratePairHtml(gDn, gUp, '—') : '—';
			var gRateCls = (isExactSlice && (gDn || gUp)) ? ' is-primary-rate' : '';
			var devCountTxt = g.devices.length === 1 ? Ltxt('1 台设备', '1 device') : (g.devices.length + Ltxt(' 台设备', ' devices'));
			var devRows = g.devices.map(function(d) {
				var c = d.client, a = d.app;
				var devName = zrpc.stripEmoji(c.name) || c.name || c.ip || '-';
				var dInfo = routeInfo(!!a.is_direct, !!a.is_proxy, a.direct_bps, a.proxy_bps);
				var dDn = Number(a.dn_bps) || 0, dUp = Number(a.up_bps) || 0;
				var dRateHtml = (dDn || dUp) ? ratePairHtml(dDn, dUp, '—') : '—';
				var dRateCls = (isExactSlice && (dDn || dUp)) ? ' is-primary-rate' : '';
				return '<details class="zora-ts-app-dev" data-ts-app-dev="' + esc(String(c.ip || '')) + '">' +
					'<summary class="zora-ts-app-dev-row">' +
						'<span class="zora-ts-app-chev" aria-hidden="true">▸</span>' +
						'<span class="zora-ts-app-dev-id"><span class="zora-ts-app-dev-name">' + esc(devName) + '</span><span class="zora-ts-app-dev-ip mono">' + esc(c.ip || '-') + '</span></span>' +
						routePillHtml(dInfo) +
						'<span class="zora-ts-app-rate tabular' + dRateCls + '">' + dRateHtml + '</span>' +
						'<span class="zora-ts-app-bytes mono tabular' + deltaCls + '"' + deltaTitleAttr + '>' + esc(fmtSliceBytes(a.bytes || 0)) + '</span>' +
					'</summary>' +
					'<div class="zora-ts-app-flows">' + appFlowsHtml(c.ip, g.app) + '</div></details>';
			}).join('');
			return '<div class="zora-ts-app-card zora-drawer-card" data-ts-app-card="' + esc(g.app) + '">' +
				'<div class="zora-ts-app-card-head">' +
					'<span class="zora-ts-app-ico" aria-hidden="true">' + appIconHtml(g.app, g.class) + '</span>' +
					'<span class="zora-ts-app-name" title="' + esc(appName) + '">' + esc(appName) + '</span>' +
					routePillHtml(info) +
					'<span class="zora-ts-app-rate tabular' + gRateCls + '">' + rateHtml + '</span>' +
					'<span class="zora-ts-app-bytes mono tabular' + deltaCls + '"' + deltaTitleAttr + '>' + esc(fmtSliceBytes(g.bytes || 0)) + '</span>' +
					(g.devices.length ? ('<span class="z-tag is-mono">' + esc(devCountTxt) + '</span>') : '') +
				'</div>' + (devRows ? ('<div class="zora-ts-app-devs">' + devRows + '</div>') : '') + '</div>';
		};
		var appsMoreHtml = appGroups.length > APP_CAP
			? moreBtnHtml('apps', !!exp.apps, exp.apps ? lessLabel : Tf('ts.show_more_apps', { n: appGroups.length - APP_CAP, total: trueApps }, '显示其余 {n} 个应用（共 {total}）', 'Show {n} more apps ({total} total)'))
			: '';
		var dnsMoreHtml = dns.length > DNS_CAP
			? moreBtnHtml('dns', !!exp.dns, exp.dns ? lessLabel : Tf('ts.show_more_dns', { n: dns.length - DNS_CAP, total: trueDns }, '展开其余 {n} 条 DNS（共 {total}）', 'Show {n} more DNS ({total} total)'))
			: '';
		var heroTitle = view === 'app' ? Ltxt('按应用透视', 'By App') : Ltxt('按设备透视', 'By Device');
		var heroCount = view === 'app' ? fmtCountBadge(visApps.length, trueApps) : fmtCountBadge(visClients.length, trueClients);
		var heroHtml = view === 'app'
			? (visApps.length ? '<div class="zora-ts-app-cards">' + visApps.map(renderAppGroupCard).join('') + appsMoreHtml + '</div>' : emptyHtml(Ltxt('该时刻无活跃应用数据', 'No active app breakdown at this moment')))
			: (visClients.length ? '<div class="zora-ts-dev-list">' + visClients.map(renderDeviceCard).join('') + '</div>' : emptyHtml(Ltxt('该时刻无活跃终端数据', 'No active devices at this moment')));
		var heroSection = view === 'app'
			? ('<section class="zora-ts-section zora-ts-hero" data-ts-section="apps" data-ts-view-panel="app">' + secHead(heroTitle, heroCount) + heroHtml + '</section>')
			: ('<section class="zora-ts-section zora-ts-hero" data-ts-section="devices" data-ts-view-panel="device">' + secHead(heroTitle, heroCount) + heroHtml + '</section>');
		var buildFlowsState = function(queryStr) {
			var qTokens = parseTsFlowTokens(queryStr);
			var hasQ = qTokens.length > 0;
			var matched = hasQ ? flows.filter(function(f) { return matchTsFlowQuery(f, qTokens, clientNameMap); }) : flows;
			var vis = (exp.flows || matched.length <= FLOW_CAP) ? matched : matched.slice(0, FLOW_CAP);
			var badge = hasQ ? (matched.length + ' / ' + flows.length) : fmtCountBadge(vis.length, trueFlows);
			var moreHtml = matched.length > FLOW_CAP
				? moreBtnHtml('flows', !!exp.flows, exp.flows ? lessLabel : (hasQ
					? Ltxt('展开其余 ' + (matched.length - FLOW_CAP) + ' 条匹配连接（共 ' + matched.length + '）', 'Show ' + (matched.length - FLOW_CAP) + ' more matching flows (' + matched.length + ' total)')
					: Tf('ts.show_more_flows', { n: flows.length - FLOW_CAP, kept: flows.length, total: trueFlows }, '展开其余 {n} 条连接（已采样 {kept} / 共 {total}）', 'Show {n} more flows ({kept} sampled / {total} total)')))
				: '';
			var html = vis.length
				? '<div class="zora-ts-list">' + vis.map(function(f) {
					var route = f.route || (f.is_direct ? 'direct' : 'proxy'), target = f.target || '-';
					return '<div class="zora-ts-row"><div class="zora-ts-row-main"><div class="zora-ts-line"><span class="zora-ts-name">' + esc(formatAppName(f.app) || f.app || Ltxt('未知应用', 'Unknown App')) + '</span><span class="z-status ' + (f.is_direct ? 'is-ok' : 'is-accent') + '"><span class="z-status-dot" aria-hidden="true"></span><span>' + esc(f.is_direct ? Ltxt('直连', 'Direct') : Ltxt('代理', 'Proxy')) + '</span></span>' + (f.is_final ? '<span class="z-tag">Final</span>' : '') + '</div><span class="zora-ts-meta mono" title="' + esc(target) + '">' + esc((f.src_ip || '-') + ' → ' + target + ' · ' + route) + '</span></div><div class="zora-ts-metrics"><strong class="tabular">' + zicons.ARROW_DN + ' ' + esc(fmtRate(f.dn_bps)) + ' ' + zicons.ARROW_UP + ' ' + esc(fmtRate(f.up_bps)) + '</strong><span class="zora-ts-meta mono' + deltaCls + '"' + deltaTitleAttr + '>' + esc(fmtSliceBytes(f.bytes)) + '</span></div></div>';
				}).join('') + '</div>' + moreHtml
				: (hasQ && flows.length
					? '<div class="z-empty is-inline">' + esc(Ltxt('没有匹配的活跃连接', 'No matching active connections')) + '</div>'
					: emptyHtml(Ltxt('该时刻无活跃连接明细', 'No active flow details at this moment')));
			return { badge: badge, html: html };
		};
		var flowQuery = String(this._tsFlowQuery || '');
		var flowState = buildFlowsState(flowQuery);
		var flowSearchBarHtml = flows.length
			? '<div class="zora-conn-search-bar zora-ts-flow-search">' +
				'<span class="zora-conn-search-ico" aria-hidden="true">' + SVG_SEARCH + '</span>' +
				'<input type="text" class="zora-bare-input zora-conn-search-inp" data-ts-flow-search="1" value="' + esc(flowQuery) + '" placeholder="' + esc(Ltxt('筛选域名 / IP / 端口 / 设备 / 应用 / 节点 / 协议…', 'Filter domain / IP / port / client / app / route / proto…')) + '" aria-label="' + esc(Ltxt('筛选连接明细', 'Filter flows')) + '" autocomplete="off" spellcheck="false" />' +
				'<button type="button" class="zora-conn-search-clear" data-ts-flow-search-clear="1"' + (flowQuery ? '' : ' hidden') + ' aria-label="' + esc(Ltxt('清除搜索', 'Clear search')) + '" title="' + esc(Ltxt('清除搜索', 'Clear search')) + '">' + SVG_CLOSE_X + '</button>' +
			'</div>'
			: '';
		var dnsHtml = visDns.length ? '<div class="zora-ts-list">' + visDns.map(function(d) {
			var status = String(d.status || '').toLowerCase();
			var stCls = (status === 'blocked' || status === 'error') ? 'is-danger' : (status === 'nxdomain' ? 'is-warn' : 'is-ok');
			var statusLabel = status === 'blocked' ? Ltxt('已拦截', 'Blocked')
				: (status === 'nxdomain' ? Ltxt('域名不存在', 'NXDOMAIN')
				: (status === 'ok' ? Ltxt('正常', 'OK')
				: (String(d.status || '').trim() || '-')));
			var client = zrpc.stripEmoji(d.client_name) || d.client_ip || '';
			var meta = [d.qtype || '', client, d.ts ? fmtTime(d.ts) : ''].filter(Boolean).join(' · ');
			return '<div class="zora-ts-row"><div class="zora-ts-row-main"><div class="zora-ts-line"><span class="zora-ts-name mono">' + esc(d.domain || '-') + '</span><span class="z-status ' + stCls + '"><span class="z-status-dot" aria-hidden="true"></span><span>' + esc(statusLabel) + '</span></span></div><span class="zora-ts-meta mono">' + esc(meta) + '</span></div></div>';
		}).join('') + '</div>' + dnsMoreHtml : emptyHtml(Ltxt('该窗口无 DNS 查询记录', 'No DNS queries in this window'));
		var flowsFold = '<details class="zora-ts-section zora-ts-fold" data-ts-section="flows"' + (openFolds.flows ? ' open' : '') + '><summary class="zora-ts-fold-sum"><span>' + esc(Ltxt('全部连接明细', 'All Flows')) + '</span><span class="z-tag is-mono" data-ts-flows-cnt="1">' + esc(flowState.badge) + '</span></summary><div class="zora-ts-fold-body">' + flowSearchBarHtml + '<div class="zora-ts-flows-wrap" data-ts-flows-wrap="1">' + flowState.html + '</div></div></details>';
		var dnsFold = '<details class="zora-ts-section zora-ts-fold" data-ts-section="dns"' + (openFolds.dns ? ' open' : '') + '><summary class="zora-ts-fold-sum"><span>' + esc(Ltxt('DNS 查询', 'DNS')) + '</span><span class="z-tag is-mono">' + esc(fmtCountBadge(visDns.length, trueDns)) + '</span></summary><div class="zora-ts-fold-body">' + dnsHtml + '</div></details>';
		body.innerHTML = latHtml + capNoteHtml + note + heroSection + flowsFold + dnsFold;
		body.style.opacity = '';
		var flowsWrapEl = body.querySelector('[data-ts-flows-wrap]');
		var flowsCntEl = body.querySelector('[data-ts-flows-cnt]');
		var flowSearchInp = body.querySelector('[data-ts-flow-search]');
		var flowSearchClr = body.querySelector('[data-ts-flow-search-clear]');
		var patchFlowsView = function() {
			var next = buildFlowsState(self._tsFlowQuery || '');
			if (flowsCntEl) flowsCntEl.textContent = next.badge;
			if (flowsWrapEl) flowsWrapEl.innerHTML = next.html;
			if (flowSearchClr) flowSearchClr.hidden = !String(self._tsFlowQuery || '');
		};
		if (flowSearchInp) {
			flowSearchInp.addEventListener('input', function() {
				self._tsFlowQuery = flowSearchInp.value || '';
				patchFlowsView();
			});
			flowSearchInp.addEventListener('keydown', function(ev) {
				if (ev && ev.key === 'Escape' && (flowSearchInp.value || self._tsFlowQuery)) {
					ev.stopPropagation();
					ev.preventDefault();
					self._tsFlowQuery = '';
					flowSearchInp.value = '';
					patchFlowsView();
				}
			});
		}
		if (flowSearchClr) {
			flowSearchClr.addEventListener('click', function(ev) {
				if (ev) ev.stopPropagation();
				self._tsFlowQuery = '';
				if (flowSearchInp) {
					flowSearchInp.value = '';
					flowSearchInp.focus();
				}
				patchFlowsView();
			});
		}
		if (flowsWrapEl) {
			flowsWrapEl.addEventListener('click', function(ev) {
				var btn = ev && ev.target && ev.target.closest ? ev.target.closest('[data-ts-more="flows"]') : null;
				if (!btn) return;
				exp.flows = !exp.flows;
				patchFlowsView();
			});
		}
		body.querySelectorAll('[data-ts-more]').forEach(function(btn) {
			if (btn.getAttribute('data-ts-more') === 'flows') return;
			btn.addEventListener('click', function() {
				var key = btn.getAttribute('data-ts-more');
				if (!key || !Object.prototype.hasOwnProperty.call(exp, key)) return;
				exp[key] = !exp[key];
				self.renderTimeSliceBody();
			});
		});
		body.querySelectorAll('[data-ts-open-cfg]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				self.closeTimeSliceDrawer(true);
				window.dispatchEvent(new CustomEvent('zora:open-settings', { detail: { tab: 'system', focus: 'zora-sp-ts1m-f' } }));
			});
		});
	},

	closeTimeSliceDrawer: function(alsoCloseScrim) {
		this._timeSliceSeq++;
		if (this.timeSliceDrawerEl) this.timeSliceDrawerEl.classList.remove('is-open');
		if (alsoCloseScrim) {
			var scrim = dom.byId('zora-scrim'); if (scrim) scrim.classList.remove('is-open');
			document.body.classList.remove('zora-overlay-lock');
		}
	}
});
