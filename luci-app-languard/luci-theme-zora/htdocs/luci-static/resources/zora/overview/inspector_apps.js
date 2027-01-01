'use strict';
'require baseclass';
'require zora.dom as dom';
'require zora.i18n as zi18n';
'require zora.rpc as zrpc';
'require zora.icons as zicons';
'require zora.ui_controls as zui';
'require zora.overview.format as F';

var esc = dom.esc, asArr = dom.asArr, pad2 = dom.pad2, hRow = dom.row, hBadge = dom.badge;
var safeCall = zrpc.safeCall, fmtBytes = zrpc.fmtBytes, toast = zrpc.toast;
var T = F.T, Ltxt = F.Ltxt, Tf = F.Tf, hBtn = F.hBtn, hStatus = F.hStatus, hEmpty = F.hEmpty, hSkel = F.hSkel;
var bindActivate = F.bindActivate, formatAppName = F.formatAppName, fmtBytesCompact = F.fmtBytesCompact;
var readAppQuad = F.readAppQuad, fmtDirTip = F.fmtDirTip, fmtDirCompact = F.fmtDirCompact;
var DA_PALETTE = F.DA_PALETTE, fmtMins = F.fmtMins, fmtHHMM = F.fmtHHMM, dscpPillCls = F.dscpPillCls;
var SVG_CHEVRON_RIGHT = F.SVG_CHEVRON_RIGHT, SVG_CLOCK = F.SVG_CLOCK;
var parseSchedule = F.parseSchedule, fmtScheduleRange = F.fmtScheduleRange, fmtScheduleDays = F.fmtScheduleDays;
var buildSchedEditorHtml = F.buildSchedEditorHtml, bindSchedEditor = F.bindSchedEditor;

return baseclass.extend({
	_ensureInspectorAppsShell: function(container, dev, token) {
		var self = this, range = this._inspAppsRange || 'today', metric = this._inspAppsMetric || 'bytes';
		if (!container._daCtx) container._daCtx = {};
		container._daCtx.dev = dev; container._daCtx.token = token;
		var controlsEl = container.querySelector(':scope > .zora-da-controls'), contentEl = container.querySelector(':scope > #zora-da-content');
		if (!controlsEl || !contentEl) {
			container.innerHTML =
				hRow('zora-da-controls zora-da-toolbar', [
					hRow('seg-control zora-mini-seg', ['today', 'yesterday', 'week'].map(function(k) {
						return hBtn('seg-btn' + (range === k ? ' is-active' : ''), esc(T('da.range_' + k)), { 'data-da-rng': k });
					})),
					hRow('seg-control zora-mini-seg', ['bytes', 'mins'].map(function(k) {
						return hBtn('seg-btn' + (metric === k ? ' is-active' : ''), esc(T('da.metric_' + k)), { 'data-da-metric': k });
					}))
				]) +
				'<div id="zora-da-content" class="zora-da-content" style="display:flex;flex-direction:column;gap:12px;min-width:0;"></div>';
			controlsEl = container.querySelector(':scope > .zora-da-controls');
			contentEl = container.querySelector(':scope > #zora-da-content');
			controlsEl.querySelectorAll('[data-da-rng]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var r = btn.getAttribute('data-da-rng');
					if (!r || r === self._inspAppsRange) return;
					self._inspAppsRange = r;
					self._inspAppsHour = null;
					self._inspAppsPinnedHour = null;
					controlsEl.querySelectorAll('[data-da-rng]').forEach(function(b) { b.classList.toggle('is-active', b === btn); });
					var ctx = container._daCtx || {};
					self.mountInspectorApps(container, ctx.dev || dev, ctx.token != null ? ctx.token : token);
				});
			});
			controlsEl.querySelectorAll('[data-da-metric]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var m = btn.getAttribute('data-da-metric');
					if (!m || m === self._inspAppsMetric) return;
					self._inspAppsMetric = m;
					controlsEl.querySelectorAll('[data-da-metric]').forEach(function(b) { b.classList.toggle('is-active', b === btn); });
					var ctx = container._daCtx || {};
					if (ctx.data) self.renderInspectorApps(container, ctx.dev || dev, ctx.data, ctx.token != null ? ctx.token : token);
				});
			});
		} else {
			controlsEl.querySelectorAll('[data-da-rng]').forEach(function(b) { b.classList.toggle('is-active', b.getAttribute('data-da-rng') === range); });
			controlsEl.querySelectorAll('[data-da-metric]').forEach(function(b) { b.classList.toggle('is-active', b.getAttribute('data-da-metric') === metric); });
		}
		return contentEl;
	},

	mountInspectorApps: function(container, dev, token) {
		var self = this, range = this._inspAppsRange || 'today';
		var contentEl = this._ensureInspectorAppsShell(container, dev, token);
		var reqSeq = (container._daFetchSeq = (container._daFetchSeq || 0) + 1);
		contentEl.innerHTML = hSkel([72, 54, 84]);
		zrpc.callDevApps(dev.ip || '', dev.mac || '', range).then(function(res) {
			if (self._inspAppsToken !== token || container._daFetchSeq !== reqSeq || !document.body.contains(container)) return;
			self.renderInspectorApps(container, dev, res || {}, token);
		}).catch(function() {
			if (self._inspAppsToken !== token || container._daFetchSeq !== reqSeq || !document.body.contains(container)) return;
			contentEl.innerHTML = hEmpty(T('da.load_failed'), 'zora-dh-empty');
		});
	},

	renderInspectorApps: function(container, dev, data, token) {
		var self = this, range = this._inspAppsRange || data.range || 'today', metric = this._inspAppsMetric || 'bytes';
		this._inspAppsRange = range; this._inspAppsMetric = metric;
		var contentEl = this._ensureInspectorAppsShell(container, dev, token);
		container._daCtx.data = data;
		var resolvedIp = data.ip || dev.ip || '';
		var rawApps = asArr(data.apps).slice(), hours = asArr(data.hours), activeNow = asArr(data.active_now);

		rawApps.sort(function(a, b) {
			var p = metric === 'mins' ? 'mins' : 'bytes', s = metric === 'mins' ? 'bytes' : 'mins';
			if ((b[p] || 0) !== (a[p] || 0)) return (b[p] || 0) - (a[p] || 0);
			if ((b[s] || 0) !== (a[s] || 0)) return (b[s] || 0) - (a[s] || 0);
			return String(a.name || '').localeCompare(String(b.name || ''));
		});
		var colorByApp = {}, dayAppByName = {};
		rawApps.forEach(function(a, idx) {
			colorByApp[a.name] = idx < 5 ? DA_PALETTE[idx] : DA_PALETTE[5];
			if (a && a.name) dayAppByName[a.name] = a;
		});

		var totUp = Number(data.total_up_bytes != null ? data.total_up_bytes : (data.up_bytes || 0)) || 0;
		var totDn = Number(data.total_dn_bytes != null ? data.total_dn_bytes : (data.dn_bytes || 0)) || 0;
		if (totUp + totDn <= 0 && rawApps.length) {
			rawApps.forEach(function(a) { totUp += Number(a.up_bytes || 0); totDn += Number(a.dn_bytes || 0); });
		}
		var kpiDirHtml = (totUp + totDn > 0)
			? ('<span class="zora-da-kpi-sub zora-app-dir mono tabular" title="' + esc(fmtDirTip(totUp, totDn)) + '">' + fmtDirCompact(totUp, totDn, true, true) + '</span>')
			: '';
		var kpiHtml = hRow('zora-da-kpis tabular', [
			'<div class="zora-da-kpi"><span class="zora-da-kpi-lbl">' + esc(T('da.total_traffic')) + '</span><strong class="mono">' + fmtBytes(data.total_bytes || 0) + '</strong>' + kpiDirHtml + '</div>',
			'<div class="zora-da-kpi"><span class="zora-da-kpi-lbl">' + esc(T('da.total_time')) + '</span><strong class="mono">' + ((Number(data.total_mins) || 0) > 0 ? esc(fmtMins(data.total_mins)) : '0m') + '</strong></div>'
		]);

		var activeHtml = activeNow.length ? hRow('zora-da-active-strip', [
			'<span class="zora-da-active-lbl"><span class="zora-da-live-dot"></span>' + esc(T('da.now_active')) + '</span>',
			hRow('zora-da-active-pills', activeNow.slice(0, 6).map(function(n) {
				return hBtn('btn-ghost is-xs zora-da-live-pill is-clickable', zicons.appBadgeHTML(n, '', 14, 'is-micro') + '<span>' + esc(formatAppName(n) || n) + '</span>', { 'data-da-drill': n, 'data-da-drill-cls': '' });
			}))
		]) : '';

		var shareHtml = '', shareTotal = 0;
		rawApps.forEach(function(a) { shareTotal += Number(metric === 'mins' ? a.mins : a.bytes) || 0; });
		if (shareTotal > 0) {
			var segs = [], otherVal = 0;
			rawApps.forEach(function(a, idx) {
				var v = Number(metric === 'mins' ? a.mins : a.bytes) || 0;
				if (v <= 0) return;
				if (idx < 5) segs.push({ label: formatAppName(a.name) || a.name, val: v, color: DA_PALETTE[idx] });
				else otherVal += v;
			});
			if (otherVal > 0) segs.push({ label: T('da.other'), val: otherVal, color: DA_PALETTE[5] });
			shareHtml = hRow('zora-da-section', [
				'<div class="zora-da-sec-head"><span>' + esc(T('da.share_title')) + '</span><span class="mono tabular">' + (metric === 'mins' ? esc(fmtMins(shareTotal)) : fmtBytes(shareTotal)) + '</span></div>',
				hRow('zora-da-share-bar', segs.map(function(s) {
					var pct = Math.max(1.5, (s.val * 100) / shareTotal);
					var tip = s.label + ' · ' + Math.round((s.val * 100) / shareTotal) + '% (' + (metric === 'mins' ? fmtMins(s.val) : fmtBytes(s.val)) + ')';
					return '<span class="zora-da-share-seg" style="width:' + pct.toFixed(2) + '%;background:' + s.color + '" title="' + esc(tip) + '"></span>';
				})),
				hRow('zora-da-legend', segs.map(function(s) {
					return '<span class="zora-da-leg-item"><span class="zora-da-dot" style="background:' + s.color + '"></span><span class="zora-da-leg-name">' + esc(s.label) + '</span><span class="mono tabular">' + Math.round((s.val * 100) / shareTotal) + '%</span></span>';
				}))
			]);
		}

		var hourList = [];
		if (hours.length === 24) hourList = hours;
		else {
			var byH = {};
			hours.forEach(function(h) { if (h && h.hour != null) byH[String(h.hour)] = h; });
			for (var hi = 0; hi < 24; hi++) { var hh = pad2(hi); hourList.push(byH[hh] || { hour: hh, total_bytes: 0, total_mins: 0, apps: [] }); }
		}
		var hourByKey = {};
		hourList.forEach(function(h) { if (h && h.hour != null) hourByKey[String(h.hour)] = h; });
		var isHourUsable = function(hObj) {
			return !!(hObj && (asArr(hObj.apps).length > 0 || (Number(hObj.total_bytes) || 0) > 0 || (Number(hObj.total_mins) || 0) > 0));
		};
		var selHr = this._inspAppsHour != null ? String(this._inspAppsHour) : null;
		if (selHr && !isHourUsable(hourByKey[selHr])) {
			selHr = null;
			this._inspAppsHour = null;
		}
		var pinHr = this._inspAppsPinnedHour != null ? String(this._inspAppsPinnedHour) : selHr;
		if (pinHr && !isHourUsable(hourByKey[pinHr])) {
			pinHr = null;
			this._inspAppsPinnedHour = null;
			selHr = null;
			this._inspAppsHour = null;
		} else if (selHr && this._inspAppsPinnedHour !== selHr) {
			this._inspAppsPinnedHour = selHr;
			pinHr = selHr;
		}
		var fmtHourSpan = function(hhStr) {
			var n = parseInt(hhStr, 10);
			if (isNaN(n) || n < 0 || n > 23) return String(hhStr) + ':00';
			return pad2(n) + ':00–' + pad2(n + 1) + ':00';
		};

		var maxHourVal = 0;
		hourList.forEach(function(h) { var v = Number(metric === 'mins' ? h.total_mins : h.total_bytes) || 0; if (v > maxHourVal) maxHourVal = v; });
		var defaultHourReadout = maxHourVal > 0 ? (Ltxt('峰值 ', 'Peak ') + (metric === 'mins' ? fmtMins(maxHourVal) : fmtBytesCompact(maxHourVal))) : '0';
		var hourlyHtml = hRow('zora-da-section', [
			'<div class="zora-da-sec-head"><span>' + esc(T('da.hourly_title')) + '</span><span class="zora-da-hour-readout mono tabular' + (selHr ? ' is-selected' : '') + '" id="zora-da-hour-readout" data-default="' + esc(defaultHourReadout) + '">' + esc(defaultHourReadout) + '</span></div>',
			hRow('zora-da-hours-well', [
				hRow('zora-da-hours-bars' + (selHr ? ' has-selection' : ''), hourList.map(function(h) {
					var hv = Number(metric === 'mins' ? h.total_mins : h.total_bytes) || 0;
					var barH = (maxHourVal > 0 && hv > 0) ? Math.max(6, Math.round((hv * 100) / maxHourVal)) : 0;
					var hApps = asArr(h.apps);
					var hUp = Number(h.total_up_bytes != null ? h.total_up_bytes : (h.up_bytes || 0)) || 0;
					var hDn = Number(h.total_dn_bytes != null ? h.total_dn_bytes : (h.dn_bytes || 0)) || 0;
					var hDirTip = (hUp + hDn > 0) ? (' (↓ ' + fmtBytes(hDn) + ' · ↑ ' + fmtBytes(hUp) + ')') : '';
					var tipLines = [h.hour + ':00 · ' + fmtBytes(h.total_bytes || 0) + hDirTip + ((h.total_mins || 0) > 0 ? (' · ' + fmtMins(h.total_mins)) : '')];
					hApps.slice(0, 4).forEach(function(ha) {
						var haUp = Number(ha.up_bytes || 0), haDn = Number(ha.dn_bytes || 0);
						var haDir = (haUp + haDn > 0) ? (' (↓ ' + fmtBytes(haDn) + ' · ↑ ' + fmtBytes(haUp) + ')') : '';
						tipLines.push((formatAppName(ha.name) || ha.name) + ': ' + fmtBytes(ha.bytes || 0) + ((ha.mins || 0) > 0 ? (' (' + fmtMins(ha.mins) + ')') : '') + haDir);
					});
					var canClick = barH > 0;
					if (canClick) tipLines.push(T('da.hour_click_hint'));
					var topHApp = hApps[0] ? (formatAppName(hApps[0].name) || hApps[0].name) : '';
					var shortReadout = h.hour + ':00 · ' + (metric === 'mins' ? fmtMins(h.total_mins || 0) : fmtBytesCompact(h.total_bytes || 0)) + (topHApp ? (' · ' + topHApp) : '');
					var slicesHtml = '';
					if (barH > 0 && hv > 0) {
						var byColor = {}, colorOrder = [];
						hApps.forEach(function(ha) {
							var av = Number(metric === 'mins' ? ha.mins : ha.bytes) || 0;
							if (av <= 0) return;
							var c = colorByApp[ha.name] || DA_PALETTE[5];
							if (!byColor[c]) { byColor[c] = 0; colorOrder.push(c); }
							byColor[c] += av;
						});
						slicesHtml = colorOrder.map(function(c) { return '<span class="zora-da-hour-seg" style="height:' + Math.max(4, Math.round((byColor[c] * 100) / hv)) + '%;background:' + c + '"></span>'; }).join('');
					}
					var isSel = canClick && selHr === String(h.hour);
					var clickAttrs = canClick
						? (' role="button" tabindex="0" data-da-hr="' + esc(h.hour) + '" aria-pressed="' + (isSel ? 'true' : 'false') + '"')
						: '';
					return '<div class="zora-da-hour-col' + (canClick ? ' has-val' : '') + (isSel ? ' is-selected' : '') + '"' + clickAttrs + ' data-da-hr-txt="' + esc(shortReadout) + '" title="' + esc(tipLines.join('\n')) + '"><div class="zora-da-hour-stack" style="height:' + barH + '%">' + slicesHtml + '</div></div>';
				})),
				'<div class="zora-da-hours-axis mono tabular"><span>00</span><span>06</span><span>12</span><span>18</span><span>24</span></div>'
			])
		]);

		contentEl.innerHTML =
			'<div class="zora-da-fullrange-head' + (selHr ? ' is-dimmed' : '') + '">' + kpiHtml + activeHtml + shareHtml + '</div>' +
			hourlyHtml +
			'<div id="zora-da-list-wrap" class="zora-da-list-wrap"><div class="zora-da-list-slot"></div></div>';

		var fullHeadEl = contentEl.querySelector('.zora-da-fullrange-head');
		var hrReadout = contentEl.querySelector('#zora-da-hour-readout');
		var hrBars = contentEl.querySelector('.zora-da-hours-bars');
		var listWrapEl = contentEl.querySelector('#zora-da-list-wrap');
		var listSlotEl = listWrapEl ? listWrapEl.querySelector('.zora-da-list-slot') : null;

		var refreshAfterQos = function() {
			return Promise.all([safeCall(zrpc.callDevApps(dev.ip || '', dev.mac || '', self._inspAppsRange || 'today')), safeCall(zrpc.callQosList())]).then(function(r) {
				if (r[1] && Array.isArray(r[1].rules)) {
					self.qosRules = r[1].rules;
					self.updateAppsCard();
					if (self.isWidgetVisible('qos')) self.updateQosCard();
				}
				if (self._inspAppsToken === token && document.body.contains(container)) self.renderInspectorApps(container, dev, r[0] || {}, token);
			});
		};

		var bindDrillItems = function(scopeEl) {
			if (!scopeEl) return;
			scopeEl.querySelectorAll('[data-da-drill]').forEach(function(el) {
				bindActivate(el, function(ev) {
					if (ev && ev.target && ev.target.closest && ev.target.closest('.zora-da-row-acts')) return false;
					var appName = el.getAttribute('data-da-drill') || '', appCls = el.getAttribute('data-da-drill-cls') || '';
					if (!appName) return false;
					self.pushInspector({ kind: 'devapp', dev: Object.assign({}, dev, { ip: resolvedIp || dev.ip || '' }), app: appName, appClass: appCls });
				});
			});
		};
		bindDrillItems(contentEl.querySelector('.zora-da-active-strip'));

		var buildAppItemsHtml = function(appsArr, opts) {
			var openSchedApp = self._inspSchedApp || null, hourTotal = (opts && opts.hourTotal) || 0, isHourSlice = !!(opts && opts.isHourSlice);
			return appsArr.map(function(a) {
				var disp = formatAppName(a.name) || a.name, lastStr = isHourSlice ? '' : fmtHHMM(a.last_ts), canAct = !!resolvedIp;
				var isBlk = !!a.blocked && a.rule_id != null, schedObj = isBlk ? parseSchedule(a.schedule, a.schedule_str) : null;
				var isSched = !!schedObj, blkActive = isBlk ? (a.block_active !== false) : false, isEditorOpen = (openSchedApp === a.name) && canAct;
				var rowTone = isBlk ? (blkActive ? ' is-blocked' : ' is-waiting') : '';
				var btnLbl = isBlk ? T('da.unblock') : T('da.block');
				var schedBtnCls = 'zora-da-sched-btn' + (isSched ? (blkActive ? ' is-active' : ' is-waiting') : '') + (isEditorOpen ? ' is-open' : '');
				var schedBtnTitle = !canAct ? T('da.no_ip_block') : (isSched ? (T('da.sched_title') + ' · ' + fmtScheduleRange(schedObj) + ' (' + fmtScheduleDays(schedObj.days) + ')') : T('da.sched_title'));
				var statusBadge = isBlk ? (isSched
					? hStatus((blkActive ? T('da.sched_blocking') : T('da.sched_waiting')) + ' ' + fmtScheduleRange(schedObj), (blkActive ? 'is-danger' : 'is-warn') + ' tabular', { title: fmtScheduleDays(schedObj.days) })
					: hStatus(T('da.blocked'), blkActive ? 'is-danger' : 'is-muted')) : '';
				var editorHtml = isEditorOpen ? buildSchedEditorHtml({ isBlk: isBlk, isSched: isSched, schedObj: schedObj, panelApp: a.name, saveApp: a.name }) : '';
				var aQ = readAppQuad(a);
				var aUp = Number(a.up_bytes || 0) || (aQ ? (aQ.du + aQ.pu) : 0), aDn = Number(a.dn_bytes || 0) || (aQ ? (aQ.dd + aQ.pd) : 0);
				var aDirHtml = fmtDirCompact(aUp, aDn), aDirTip = fmtDirTip(aUp, aDn, a);
				var tailMeta = '';
				if (isHourSlice) {
					var sv = Number(metric === 'mins' ? a.mins : a.bytes) || 0;
					var rawPct = hourTotal > 0 ? (sv * 100) / hourTotal : 0;
					var pctStr = sv > 0 ? (rawPct < 1 ? '<1%' : (Math.round(rawPct) + '%')) : '0%';
					tailMeta = '<span>·</span><span class="zora-da-share-pct">' + esc(pctStr) + '</span>';
				} else if (lastStr) {
					tailMeta = '<span>·</span><span>' + esc(lastStr) + '</span>';
				}
				return hRow('zora-da-item zora-drawer-card is-interactive', [
					hRow('zora-da-row is-clickable' + rowTone, [
						zicons.appBadgeHTML(a.name, a.class || '', 20, 'is-sm'),
						hRow('zora-da-row-mid', [
							hRow('zora-da-row-top', [
								'<span class="zora-da-row-name">' + esc(disp) + '</span>',
								a.active ? hStatus(T('da.active_badge'), 'is-ok') : '',
								statusBadge,
								(!isBlk && a.global_blocked) ? hStatus(T('da.global_blocked'), 'is-danger') : '',
								(!isBlk && a.dscp) ? hBadge(String(a.dscp).toUpperCase(), dscpPillCls(a.dscp) + ' mono') : ''
							]),
							'<div class="zora-da-row-meta mono tabular"><span>' + fmtBytes(a.bytes || 0) + '</span>' + (aDirHtml ? ('<span>·</span><span class="zora-app-dir"' + (aDirTip ? (' title="' + esc(aDirTip) + '"') : '') + '>' + aDirHtml + '</span>') : '') + '<span>·</span><span>' + esc(fmtMins(a.mins || 0)) + '</span>' + tailMeta + '</div>'
						]),
						hRow('zora-da-row-acts', [
							hBtn(schedBtnCls, SVG_CLOCK, { disabled: !canAct, title: schedBtnTitle, 'aria-label': T('da.sched_title'), 'aria-expanded': isEditorOpen ? 'true' : 'false', 'data-da-sched-toggle': a.name }),
							hBtn('btn-ghost is-xs' + (isBlk ? ' is-danger-txt' : ''), esc(btnLbl), { disabled: !canAct, title: !canAct ? T('da.no_ip_block') : btnLbl, 'data-da-act': isBlk ? 'unblock' : 'block', 'data-da-app': a.name, 'data-da-rid': isBlk ? String(a.rule_id) : null })
						]),
						'<span class="zora-da-chev">' + SVG_CHEVRON_RIGHT + '</span>'
					], { role: 'button', tabindex: '0', 'data-da-drill': a.name, 'data-da-drill-cls': a.class || '' }),
					editorHtml
				]);
			});
		};

		var enrichHourApps = function(hObj) {
			var enriched = asArr(hObj && hObj.apps).map(function(ha) {
				var base = (ha && ha.name && dayAppByName[ha.name]) ? dayAppByName[ha.name] : {};
				return Object.assign({}, base, {
					name: ha.name,
					bytes: Number(ha.bytes) || 0,
					up_bytes: Number(ha.up_bytes) || 0,
					dn_bytes: Number(ha.dn_bytes) || 0,
					dd_bytes: Number(ha.dd_bytes != null ? ha.dd_bytes : (ha.dd || 0)) || 0,
					du_bytes: Number(ha.du_bytes != null ? ha.du_bytes : (ha.du || 0)) || 0,
					pd_bytes: Number(ha.pd_bytes != null ? ha.pd_bytes : (ha.pd || 0)) || 0,
					pu_bytes: Number(ha.pu_bytes != null ? ha.pu_bytes : (ha.pu || 0)) || 0,
					mins: Number(ha.mins) || 0
				});
			});
			enriched.sort(function(a, b) {
				var p = metric === 'mins' ? 'mins' : 'bytes', s = metric === 'mins' ? 'bytes' : 'mins';
				if ((b[p] || 0) !== (a[p] || 0)) return (b[p] || 0) - (a[p] || 0);
				if ((b[s] || 0) !== (a[s] || 0)) return (b[s] || 0) - (a[s] || 0);
				return String(a.name || '').localeCompare(String(b.name || ''));
			});
			var hourTotal = Number(metric === 'mins' ? (hObj && hObj.total_mins) : (hObj && hObj.total_bytes)) || 0;
			if (hourTotal <= 0 && enriched.length) {
				enriched.forEach(function(a) { hourTotal += Number(metric === 'mins' ? a.mins : a.bytes) || 0; });
			}
			return { apps: enriched, total: hourTotal };
		};

		var paintHourAndList = function() {
			var curHr = self._inspAppsHour != null ? String(self._inspAppsHour) : null;
			var hObj = curHr ? hourByKey[curHr] : null;
			if (curHr && !isHourUsable(hObj)) {
				curHr = null; hObj = null; self._inspAppsHour = null;
			}
			var pinnedHr = self._inspAppsPinnedHour != null ? String(self._inspAppsPinnedHour) : curHr;
			var pinObj = pinnedHr ? hourByKey[pinnedHr] : null;
			if (pinnedHr && !isHourUsable(pinObj)) {
				pinnedHr = null; pinObj = null; self._inspAppsPinnedHour = null;
				curHr = null; hObj = null; self._inspAppsHour = null;
			} else if (curHr && self._inspAppsPinnedHour !== curHr) {
				self._inspAppsPinnedHour = curHr;
				pinnedHr = curHr;
				pinObj = hObj;
			}
			if (fullHeadEl) fullHeadEl.classList.toggle('is-dimmed', !!curHr);
			if (hrBars) {
				hrBars.classList.toggle('has-selection', !!curHr);
				hrBars.querySelectorAll('.zora-da-hour-col[data-da-hr]').forEach(function(col) {
					var on = !!(curHr && col.getAttribute('data-da-hr') === curHr);
					col.classList.toggle('is-selected', on);
					col.setAttribute('aria-pressed', on ? 'true' : 'false');
				});
			}
			if (hrReadout) {
				var activeReadout = defaultHourReadout;
				if (curHr && hObj) {
					var hTotCompact = metric === 'mins' ? fmtMins(hObj.total_mins || 0) : fmtBytesCompact(hObj.total_bytes || 0);
					activeReadout = T('da.hour_readout_sel', { span: fmtHourSpan(curHr), total: hTotCompact, n: asArr(hObj.apps).length });
				}
				hrReadout.setAttribute('data-default', activeReadout);
				hrReadout.textContent = activeReadout;
				hrReadout.classList.toggle('is-selected', !!curHr);
			}
			if (!listWrapEl || !listSlotEl) return;

			var existingBar = listWrapEl.querySelector(':scope > .zora-da-scope-sticky');
			if (!pinnedHr || !pinObj) {
				if (existingBar) existingBar.remove();
			} else {
				var pinInfo = enrichHourApps(pinObj);
				var pinMetricDisp = metric === 'mins' ? fmtMins(pinInfo.total) : fmtBytesCompact(pinInfo.total);
				var allKey = 'da.scope_all_' + (range === 'yesterday' ? 'yesterday' : (range === 'week' ? 'week' : 'today'));
				var allFbZh = range === 'yesterday' ? '昨日全部' : (range === 'week' ? '7天全部' : '今日全部');
				var allFbEn = range === 'yesterday' ? 'All Yesterday' : (range === 'week' ? 'All 7d' : 'All Today');
				var allLbl = Tf(allKey, null, allFbZh, allFbEn);
				var allTabInner = '<span>' + esc(allLbl) + '</span><span class="zora-da-scope-cnt mono tabular">' + rawApps.length + '</span>';
				var hrTabInner = '<span class="zora-da-scope-dot"></span><span class="mono tabular">' + esc(fmtHourSpan(pinnedHr)) + '</span><span class="zora-da-scope-cnt mono tabular">' + pinInfo.apps.length + '</span>';
				var clearLbl = Tf('da.scope_clear', null, '清除时段筛选', 'Clear hour filter');
				var isHourActive = !!curHr;
				if (existingBar && existingBar.getAttribute('data-da-pin-hr') === pinnedHr) {
					var bAll = existingBar.querySelector('[data-da-scope="all"]');
					var bHr = existingBar.querySelector('[data-da-scope="hour"]');
					var metaEl = existingBar.querySelector('.zora-da-scope-meta');
					if (bAll) { bAll.classList.toggle('is-active', !isHourActive); bAll.setAttribute('aria-selected', String(!isHourActive)); bAll.innerHTML = allTabInner; }
					if (bHr) { bHr.classList.toggle('is-active', isHourActive); bHr.setAttribute('aria-selected', String(isHourActive)); bHr.innerHTML = hrTabInner; }
					if (metaEl) metaEl.textContent = pinMetricDisp;
				} else {
					if (existingBar) existingBar.remove();
					var barWrap = document.createElement('div');
					barWrap.innerHTML =
						'<div class="zora-da-scope-sticky" data-da-pin-hr="' + esc(pinnedHr) + '">' +
							'<div class="zora-da-scope-tabs" role="tablist">' +
								'<button type="button" class="zora-da-scope-tab' + (!isHourActive ? ' is-active' : '') + '" role="tab" aria-selected="' + String(!isHourActive) + '" data-da-scope="all">' + allTabInner + '</button>' +
								'<button type="button" class="zora-da-scope-tab' + (isHourActive ? ' is-active' : '') + '" role="tab" aria-selected="' + String(isHourActive) + '" data-da-scope="hour">' + hrTabInner + '</button>' +
							'</div>' +
							'<span class="zora-da-scope-meta mono tabular">' + esc(pinMetricDisp) + '</span>' +
							'<button type="button" class="zora-da-scope-close" data-da-clear-hr="1" title="' + esc(clearLbl) + '" aria-label="' + esc(clearLbl) + '"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg></button>' +
						'</div>';
					var newBar = barWrap.firstElementChild;
					if (newBar) {
						listWrapEl.insertBefore(newBar, listSlotEl);
						var allBtn = newBar.querySelector('[data-da-scope="all"]');
						var hrBtn = newBar.querySelector('[data-da-scope="hour"]');
						var closeBtn = newBar.querySelector('[data-da-clear-hr]');
						if (allBtn) allBtn.addEventListener('click', function() {
							if (self._inspAppsHour === null) return;
							self._inspAppsHour = null;
							paintHourAndList();
						});
						if (hrBtn) hrBtn.addEventListener('click', function() {
							var pHr = self._inspAppsPinnedHour;
							if (!pHr || self._inspAppsHour === pHr) return;
							self._inspAppsHour = pHr;
							paintHourAndList();
						});
						if (closeBtn) closeBtn.addEventListener('click', function() {
							self._inspAppsHour = null;
							self._inspAppsPinnedHour = null;
							paintHourAndList();
						});
					}
				}
			}

			if (!curHr || !hObj) {
				listSlotEl.innerHTML = rawApps.length ? hRow('zora-da-list', buildAppItemsHtml(rawApps, null)) : hEmpty(T('da.empty'), 'zora-dh-empty');
			} else {
				var curInfo = enrichHourApps(hObj);
				listSlotEl.innerHTML = curInfo.apps.length
					? hRow('zora-da-list', buildAppItemsHtml(curInfo.apps, { isHourSlice: true, hourTotal: curInfo.total }))
					: hEmpty(T('da.hour_empty'), 'zora-dh-empty');
			}

			listSlotEl.querySelectorAll('[data-da-sched-toggle]').forEach(function(btn) {
				btn.addEventListener('click', function(ev) {
					if (ev) ev.stopPropagation();
					if (!resolvedIp) return;
					var appName = btn.getAttribute('data-da-sched-toggle') || '';
					self._inspSchedApp = (self._inspSchedApp === appName) ? null : appName;
					paintHourAndList();
				});
			});
			bindSchedEditor(listSlotEl.querySelector('.zora-da-sched-editor'), {
				ip: resolvedIp,
				onCancel: function() { self._inspSchedApp = null; paintHourAndList(); },
				onSaved: function() { self._inspSchedApp = null; },
				onRefresh: refreshAfterQos
			});
			listSlotEl.querySelectorAll('[data-da-act]').forEach(function(btn) {
				btn.addEventListener('click', function(ev) {
					if (ev) ev.stopPropagation();
					if (!resolvedIp) return;
					var act = btn.getAttribute('data-da-act'), appName = btn.getAttribute('data-da-app') || '', rid = btn.getAttribute('data-da-rid') || '', disp = formatAppName(appName) || appName;
					btn.disabled = true;
					(act === 'unblock' ? zrpc.callQosDel(rid) : zrpc.callQosAdd(resolvedIp, appName, 'block', '')).then(function() {
						if (self._inspSchedApp === appName) self._inspSchedApp = null;
						toast(T(act === 'unblock' ? 'da.toast_unblocked' : 'da.toast_blocked', { app: disp }), 'ok');
						return refreshAfterQos();
					}).catch(function(err) { btn.disabled = false; toast(T('da.toast_failed', { msg: (err && err.message) || '' }), 'danger'); });
				});
			});
			bindDrillItems(listSlotEl);
		};

		if (hrReadout && hrBars) {
			hrBars.addEventListener('pointerover', function(ev) {
				var col = ev.target && ev.target.closest ? ev.target.closest('.zora-da-hour-col') : null;
				if (!col) return;
				hrReadout.textContent = col.getAttribute('data-da-hr-txt') || hrReadout.getAttribute('data-default') || '';
			});
			hrBars.addEventListener('pointerleave', function() {
				hrReadout.textContent = hrReadout.getAttribute('data-default') || '';
			});
			hrBars.querySelectorAll('.zora-da-hour-col.has-val[data-da-hr]').forEach(function(col) {
				bindActivate(col, function() {
					var hrKey = col.getAttribute('data-da-hr');
					if (!hrKey) return false;
					if (self._inspAppsHour === hrKey) {
						self._inspAppsHour = null;
						self._inspAppsPinnedHour = null;
					} else {
						self._inspAppsHour = hrKey;
						self._inspAppsPinnedHour = hrKey;
					}
					paintHourAndList();
				});
			});
		}

		paintHourAndList();
	},

	findDevAppBlockRule: function(ip, appName) {
		var targetIp = String(ip || '').trim(), targetApp = String(appName || '').trim().toLowerCase();
		if (!targetIp || !targetApp) return null;
		var rules = asArr(this.qosRules);
		for (var i = 0; i < rules.length; i++) {
			var r = rules[i];
			if (r && r.action === 'block' && String(r.ip || '').trim() === targetIp && String(r.app || '').trim().toLowerCase() === targetApp) return r;
		}
		return null;
	}
});
