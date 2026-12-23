'use strict';
'require baseclass';
'require zora.rpc as zrpc';

var esc = zrpc.esc;
var safeCall = zrpc.safeCall;
var fmtBytes = zrpc.fmtBytes;
var fmtUptime = zrpc.fmtUptime;
var fmtTime = zrpc.fmtTime;
var stripEmoji = zrpc.stripEmoji;
var toast = zrpc.toast;

var SVG_ARROW_RIGHT = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg>';
var SVG_REFRESH = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>';
var SVG_PAUSE = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>';
var SVG_PLAY = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"/></svg>';
var SVG_INACTIVE = '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><line x1="8.5" y1="8.5" x2="15.5" y2="15.5"/></svg>';
var SVG_PLUS = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>';

function fmtClockShort(ts) {
	var n = Number(ts) || 0;
	if (!n) return '--:--';
	var d = new Date(n * 1000);
	var p = function(x) { return (x < 10 ? '0' : '') + x; };
	return p(d.getHours()) + ':' + p(d.getMinutes());
}

return baseclass.extend({
	create: function(ov) {
		var inst = Object.create(this);
		inst.ov = ov;
		inst.data = {};
		inst.flowsMode = 'all';
		inst.flowsFrozen = false;
		inst.dnsTab = 'samples';
		inst.editingGroupId = null;
		inst._flowsSeq = 0;
		inst._classifyTarget = null;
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
			self.data[k] = mods[k];
		});
		if (mods.live_flows && this.flowsMode !== 'all' && !this.flowsFrozen && this.ov.isWidgetVisible('live_flows')) {
			this.refreshLiveFlows(true);
		}
	},

	buildShell: function(cfg, meta) {
		var self = this;
		var id = cfg.id;

		if (id === 'wan_pulse') {
			var refBtn = E('button', {
				'type': 'button',
				'class': 'micro-pill zora-icon-pill',
				'id': 'zora-wp-refresh',
				'title': '立即探测 WAN 链路',
				'aria-label': '刷新链路脉搏',
				'click': function() { self.refreshWanPulse(refBtn); }
			});
			refBtn.innerHTML = SVG_REFRESH;

			return E('div', { 'class': 'bento-inner' }, [
				E('div', { 'class': 'card-head' }, [
					E('div', { 'class': 'card-head-left' }, [
						E('h2', { 'class': 'card-title' }, meta.title)
					]),
					E('div', { 'class': 'card-head-right' }, [
						E('span', { 'class': 'badge-pill', 'id': 'zora-wp-status' }, '探测中'),
						E('span', { 'class': 'badge-pill', 'id': 'zora-wp-q11' }, '1:11 --'),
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
						E('h2', { 'class': 'card-title' }, meta.title),
						E('span', { 'class': 'badge-pill', 'id': 'zora-ad-mode' }, '探测中')
					]),
					E('div', { 'class': 'card-head-right' }, [
						E('button', {
							'type': 'button',
							'class': 'micro-pill',
							'id': 'zora-ad-dryrun',
							'click': function(ev) { self.handleAutoDirectDryRun(ev.currentTarget); }
						}, '试运行巡检')
					])
				]),
				E('div', { 'class': 'bento-body', 'id': 'zora-ad-body' })
			]);
		}

		if (id === 'live_flows') {
			var freezeBtn = E('button', {
				'type': 'button',
				'class': 'micro-pill is-live',
				'id': 'zora-lf-freeze',
				'click': function() {
					self.flowsFrozen = !self.flowsFrozen;
					self.updateLiveFlowsHeader();
					if (!self.flowsFrozen) self.refreshLiveFlows();
					toast(self.flowsFrozen ? '已冻结实时连接快照' : '已恢复连接流采样');
				}
			});
			freezeBtn.innerHTML = SVG_PAUSE + '<span>冻结</span>';

			var lfRefBtn = E('button', {
				'type': 'button',
				'class': 'micro-pill zora-icon-pill',
				'id': 'zora-lf-refresh',
				'title': '刷新连接流',
				'aria-label': '刷新连接流',
				'click': function() { self.refreshLiveFlows(); }
			});
			lfRefBtn.innerHTML = SVG_REFRESH;

			return E('div', { 'class': 'bento-inner' }, [
				E('div', { 'class': 'card-head' }, [
					E('div', { 'class': 'card-head-left' }, [
						E('h2', { 'class': 'card-title' }, meta.title),
						E('span', { 'class': 'badge-pill is-accent', 'id': 'zora-lf-mode' }, '4-Way')
					]),
					E('div', { 'class': 'card-head-right' }, [
						E('div', { 'class': 'seg-control zora-mini-seg', 'id': 'zora-lf-filters' }, [
							{ k: 'all',    l: '全部' },
							{ k: 'proxy',  l: '代理' },
							{ k: 'direct', l: '直连' },
							{ k: 'final',  l: 'Final' }
						].map(function(o) {
							return E('button', {
								'type': 'button',
								'class': 'seg-btn' + (self.flowsMode === o.k ? ' is-active' : ''),
								'data-lf-filter': o.k,
								'click': function() {
									self.flowsMode = o.k;
									self.updateLiveFlowsHeader();
									self.refreshLiveFlows();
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
			return E('div', { 'class': 'bento-inner' }, [
				E('div', { 'class': 'card-head' }, [
					E('div', { 'class': 'card-head-left' }, [
						E('h2', { 'class': 'card-title' }, meta.title)
					]),
					E('div', { 'class': 'card-head-right' }, [
						E('div', { 'class': 'seg-control zora-mini-seg', 'id': 'zora-dr-tabs' }, [
							{ k: 'samples', l: '国内直连学习流' },
							{ k: 'hits',    l: '广告/域名拦截榜' }
						].map(function(o) {
							return E('button', {
								'type': 'button',
								'class': 'seg-btn' + (self.dnsTab === o.k ? ' is-active' : ''),
								'data-dr-tab': o.k,
								'click': function() {
									self.dnsTab = o.k;
									self.updateDnsRadar();
								}
							}, o.l);
						}))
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
			addBtn.innerHTML = SVG_PLUS + '<span>新建分组</span>';

			return E('div', { 'class': 'bento-inner' }, [
				E('div', { 'class': 'card-head' }, [
					E('div', { 'class': 'card-head-left' }, [
						E('h2', { 'class': 'card-title' }, meta.title)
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
		return '<div class="zora-inactive-card">' +
			'<div class="zora-inactive-icon">' + SVG_INACTIVE + '</div>' +
			'<div class="zora-inactive-title">' + esc(title || '模块未激活') + '</div>' +
			'<div class="zora-inactive-reason">' + esc(reason || '依赖服务未运行') + '</div>' +
			'<button type="button" class="btn-ghost" data-hide-widget="' + esc(widgetId) + '">隐藏此卡片</button>' +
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
	   1. WAN PULSE
	   ====================================================================== */
	refreshWanPulse: function(btn) {
		var self = this;
		if (btn) btn.disabled = true;
		safeCall(zrpc.callWanPulse()).then(function(res) {
			if (res && res.success !== false) {
				self.data.wan_pulse = res;
				self.updateWanPulse();
				toast('WAN 链路探针已刷新', 'ok');
			}
		}).finally(function() {
			if (btn) btn.disabled = false;
		});
	},

	updateWanPulse: function() {
		var ov = this.ov;
		var box = ov.byId('zora-wp-body');
		if (!box) return;
		var d = this.data.wan_pulse;
		if (!d) {
			box.innerHTML = '<div class="clients-empty">正在采样 WAN 延迟与公网链路…</div>';
			return;
		}

		var statusEl = ov.byId('zora-wp-status');
		var q11El = ov.byId('zora-wp-q11');
		var latest = d.latest || {};
		var samples = Array.isArray(d.samples) ? d.samples : [];
		if (!latest.ts && samples.length) latest = samples[samples.length - 1] || {};

		if (statusEl) {
			statusEl.className = 'badge-pill tabular ' + (d.wan_up ? 'is-ok' : 'is-danger');
			statusEl.textContent = d.wan_up ? ('在线 · Up ' + fmtUptime(d.wan_uptime || 0)) : '离线';
		}

		if (q11El) {
			if (d.qosmate) {
				var q11 = Number(latest.q11_drops || 0);
				q11El.className = 'badge-pill tabular ' + (q11 > 0 ? 'is-warn' : 'is-ok');
				q11El.textContent = '1:11 ' + q11 + ' 丢包';
			} else {
				q11El.className = 'badge-pill';
				q11El.textContent = 'QoSmate 未启用';
			}
		}

		var cnVal = (latest.cn_ms != null) ? (latest.cn_ms + ' ms') : (latest.cn_loss === 1 ? '超时' : '--');
		var dnsVal = (latest.dns_ms != null) ? (latest.dns_ms + ' ms') : '--';
		var prxVal = d.proxy_active
			? ((latest.proxy_ms != null) ? (latest.proxy_ms + ' ms') : '待采样')
			: '未启用';
		var prxSub = d.proxy_active
			? (d.proxy_label || '代理引擎')
			: '未检测到代理内核';
		var lossPct = (d.loss_pct != null) ? d.loss_pct : 0;
		var peakJitter = null;
		var prevCn = null;
		samples.forEach(function(s) {
			if (s.cn_loss !== 1 && s.cn_ms != null) {
				var cur = Number(s.cn_ms);
				if (!isNaN(cur)) {
					if (prevCn != null) {
						var diff = Math.abs(cur - prevCn);
						if (peakJitter == null || diff > peakJitter) peakJitter = diff;
					}
					prevCn = cur;
				}
			} else {
				prevCn = null;
			}
		});
		var peakJitterStr = peakJitter != null ? (Math.round(peakJitter * 10) / 10 + ' ms') : '--';
		var lossSub = d.qosmate
			? ('1:11 丢包 ' + Number(latest.q11_drops || 0) + ' · 峰抖 ' + peakJitterStr)
			: ('窗口抖动峰值 ' + peakJitterStr);

		var chartHtml = this.buildWanSparklineHtml(samples);

		box.innerHTML =
			'<div class="zora-wp-kpis tabular">' +
				'<div class="zora-wp-kpi">' +
					'<span class="zora-kpi-lbl">国内基准 RTT</span>' +
					'<span class="zora-kpi-val">' + esc(cnVal) + '</span>' +
					'<span class="zora-kpi-sub">抖动 ' + esc(d.jitter_ms != null ? (d.jitter_ms + ' ms') : '--') + '</span>' +
				'</div>' +
				'<div class="zora-wp-kpi">' +
					'<span class="zora-kpi-lbl">DNS 解析耗时</span>' +
					'<span class="zora-kpi-val">' + esc(dnsVal) + '</span>' +
					'<span class="zora-kpi-sub mono">127.0.0.1:53</span>' +
				'</div>' +
				'<div class="zora-wp-kpi">' +
					'<span class="zora-kpi-lbl">代理引擎响应</span>' +
					'<span class="zora-kpi-val' + (d.proxy_active ? '' : ' is-muted') + '">' + esc(prxVal) + '</span>' +
					'<span class="zora-kpi-sub">' + esc(prxSub) + '</span>' +
				'</div>' +
				'<div class="zora-wp-kpi">' +
					'<span class="zora-kpi-lbl">' + (d.qosmate ? '丢包与 QoS 队列' : '丢包与抖动峰值') + '</span>' +
					'<span class="zora-kpi-val">' + esc(lossPct + '%') + '</span>' +
					'<span class="zora-kpi-sub">' + esc(lossSub) + '</span>' +
				'</div>' +
			'</div>' +
			chartHtml;
	},

	buildWanSparklineHtml: function(samples) {
		if (!samples.length) {
			return '<div class="clients-empty" style="margin-top:8px;">暂无脉搏历史采样点</div>';
		}

		var validCn = [];
		var maxAll = 20;
		samples.forEach(function(s) {
			if (s.cn_loss !== 1 && s.cn_ms != null) {
				var cv = Number(s.cn_ms);
				validCn.push(cv);
				if (cv > maxAll) maxAll = cv;
			}
			if (s.dns_ms != null) {
				var dv = Number(s.dns_ms);
				if (dv > maxAll) maxAll = dv;
			}
		});

		var yMin = 0;
		var yMax = Math.ceil(maxAll * 1.15);
		if (validCn.length >= 2) {
			var minVal = Math.min.apply(null, validCn);
			var maxVal = Math.max.apply(null, validCn);
			if (minVal > 15 && (maxVal - minVal) < maxVal * 0.4) {
				yMin = Math.max(0, Math.floor(minVal * 0.72));
				yMax = Math.ceil(maxVal * 1.18);
			}
		}
		if (yMax <= yMin) yMax = yMin + 10;
		var yMid = Math.round((yMin + yMax) / 2);

		var W = 320;
		var H = 74;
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
			if (s.dns_ms != null) {
				dnsPts.push(x.toFixed(1) + ',' + yOf(s.dns_ms).toFixed(1));
			}
		});

		if (cnAreaPath && cnAreaLastX !== null && cnAreaStartX !== null) {
			cnAreaPath += ' L' + cnAreaLastX.toFixed(1) + ',' + (H - 2) + ' Z';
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

		return '<div class="zora-wp-chart-wrap zora-wan-chart-box">' +
			'<div class="zora-wp-chart-head">' +
				'<div class="zora-wp-legend">' +
					'<span class="zora-wp-leg-item"><span class="cbd-dot" style="background:var(--accent)"></span>国内 RTT</span>' +
					'<span class="zora-wp-leg-item"><span class="cbd-dot" style="background:var(--ok)"></span>DNS 耗时</span>' +
					'<span class="zora-wp-leg-item"><span class="cbd-dot" style="background:var(--danger)"></span>丢包</span>' +
				'</div>' +
				'<span class="mono zora-muted-note tabular">近 ' + n + ' 次采样</span>' +
			'</div>' +
			'<div class="zora-wp-plot">' +
				'<div class="zora-wp-yaxis mono tabular"><span>' + yMax + 'ms</span><span>' + yMid + 'ms</span><span>' + yMin + 'ms</span></div>' +
				'<div class="zora-wp-svg-box">' +
					'<div class="zora-wp-svg-stage">' +
						'<svg class="zora-wp-svg" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" aria-hidden="true">' +
							'<defs><linearGradient id="zoraWanRttGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="var(--accent)" stop-opacity="0.26"/><stop offset="100%" stop-color="var(--accent)" stop-opacity="0"/></linearGradient></defs>' +
							'<line x1="0" y1="' + (H * 0.33).toFixed(1) + '" x2="' + W + '" y2="' + (H * 0.33).toFixed(1) + '" stroke="var(--hairline)" stroke-width="1" vector-effect="non-scaling-stroke"/>' +
							'<line x1="0" y1="' + (H * 0.67).toFixed(1) + '" x2="' + W + '" y2="' + (H * 0.67).toFixed(1) + '" stroke="var(--hairline)" stroke-width="1" vector-effect="non-scaling-stroke"/>' +
							(cnAreaPath ? '<path d="' + cnAreaPath + '" fill="url(#zoraWanRttGrad)"/>' : '') +
							lossLines.join('') +
							(dnsPts.length > 1 ? '<polyline fill="none" stroke="var(--ok)" stroke-width="1.6" vector-effect="non-scaling-stroke" points="' + dnsPts.join(' ') + '"/>' : '') +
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
	handleAutoDirectDryRun: function(btn) {
		var self = this;
		if (btn) btn.disabled = true;
		zrpc.callAutoDirectAct('dry_run', '').then(function() {
			toast('已触发 AutoDirect 试运行巡检', 'ok');
			setTimeout(function() {
				safeCall(zrpc.callAutoDirectView()).then(function(res) {
					if (res && res.success !== false) {
						self.data.autodirect = res;
						self.updateAutoDirect();
					}
				});
			}, 1800);
		}).catch(function(err) {
			toast('巡检失败: ' + (err.message || ''), 'danger');
		}).finally(function() {
			if (btn) btn.disabled = false;
		});
	},

	updateAutoDirect: function() {
		var ov = this.ov;
		var box = ov.byId('zora-ad-body');
		if (!box) return;
		var d = this.data.autodirect;

		var modeEl = ov.byId('zora-ad-mode');
		var dryBtn = ov.byId('zora-ad-dryrun');

		if (!d) {
			box.innerHTML = '<div class="clients-empty">正在读取 Final 兜底观测队列…</div>';
			return;
		}

		if (modeEl) {
			if (!d.available) {
				modeEl.className = 'badge-pill is-warn';
				modeEl.textContent = '未启用';
			} else if (d.writable) {
				modeEl.className = 'badge-pill is-ok';
				modeEl.textContent = 'Honk · 可写入';
			} else {
				modeEl.className = 'badge-pill is-warn';
				modeEl.textContent = '只读 · OpenClash/sing-box';
			}
		}

		if (dryBtn) {
			dryBtn.hidden = !d.available;
			dryBtn.disabled = !(d.available && d.writable);
			dryBtn.title = d.writable ? '后台运行一次试运行探测' : '当前内核仅支持观测兜底域名；自动写入直连规则需 Honk';
		}

		if (!d.available) {
			box.innerHTML = this.renderInactiveCard('autodirect', 'AutoDirect 巡检未激活', d.reason || '未检测到代理内核');
			this.bindHideButtons(box);
			return;
		}

		var candidates = Array.isArray(d.candidates) ? d.candidates : [];
		var priorities = Array.isArray(d.priorities) ? d.priorities : [];
		var lastRun = d.last_run || {};
		var writable = !!d.writable;
		var roTitle = '当前内核仅支持观测兜底域名；自动写入直连规则需 Honk';

		var roBanner = !writable
			? '<div class="zora-ad-readonly-note">当前内核仅支持观测兜底域名；自动写入直连规则需 Honk</div>'
			: '';

		var summaryHtml =
			'<div class="zora-ad-summary tabular">' +
				'<div class="zora-ad-stat"><span class="zora-kpi-lbl">待审兜底</span><strong>' + candidates.length + '</strong></div>' +
				'<div class="zora-ad-stat"><span class="zora-kpi-lbl">优先队列</span><strong>' + priorities.length + '</strong></div>' +
				'<div class="zora-ad-stat"><span class="zora-kpi-lbl">已晋升直连</span><strong>' + Number(lastRun.members_count || 0) + '</strong></div>' +
				'<div class="zora-ad-stat"><span class="zora-kpi-lbl">上次巡检</span><strong>' + esc(lastRun.updated ? fmtTime(lastRun.updated) : '未运行') + '</strong></div>' +
			'</div>';

		var candHtml = candidates.length
			? '<div class="zora-ad-list">' + candidates.slice(0, 30).map(function(c) {
				var pri = !!c.in_priority;
				var priAct = pri ? 'unprioritize' : 'prioritize';
				var priLbl = pri ? '取消优先' : '优先直连';
				return '<div class="zora-ad-row">' +
					'<div class="zora-ad-main">' +
						'<span class="mono zora-ad-dom" title="' + esc(c.domain) + '">' + esc(c.domain) + '</span>' +
						'<span class="zora-muted-note tabular">' + fmtBytes(c.bytes || 0) + ' · ' + Number(c.hits || 1) + ' 次' + (pri ? ' · 已在优先队列' : '') + '</span>' +
					'</div>' +
					'<div class="zora-ad-actions">' +
						'<button type="button" class="micro-pill' + (pri ? ' is-active' : '') + '" data-ad-act="' + priAct + '" data-ad-target="' + esc(c.domain) + '"' + (!writable ? (' disabled title="' + esc(roTitle) + '"') : '') + '>' + priLbl + '</button>' +
						'<button type="button" class="btn-ghost" data-ad-act="ignore" data-ad-target="' + esc(c.domain) + '" title="确认该域名应当走代理，移出候选列表">忽略</button>' +
					'</div>' +
				'</div>';
			}).join('') + '</div>'
			: '<div class="clients-empty">当前暂无落入 Final 兜底组的疑似直连域名</div>';

		var priHtml = priorities.length
			? '<div class="zora-ad-pri-box zora-ad-pri-wrap">' +
				'<div class="zora-field-label" style="margin-bottom:4px;">优先探测白名单 (' + priorities.length + ')</div>' +
				'<div class="zora-chip-list">' + priorities.slice(0, 70).map(function(p) {
					return '<span class="zora-chip zora-ad-chip mono">' + esc(p) +
						(writable ? '<button type="button" class="zora-chip-x" data-ad-act="unprioritize" data-ad-target="' + esc(p) + '" title="移出优先队列" aria-label="移出优先队列">x</button>' : '') +
					'</span>';
				}).join('') + '</div>' +
			'</div>'
			: '';

		box.innerHTML = roBanner + summaryHtml + candHtml + priHtml;

		var self = this;
		box.querySelectorAll('[data-ad-act]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var act = btn.getAttribute('data-ad-act');
				var tgt = btn.getAttribute('data-ad-target');
				if (!act || !tgt) return;
				btn.disabled = true;
				zrpc.callAutoDirectAct(act, tgt).then(function() {
					toast(act === 'ignore' ? ('已忽略 ' + tgt) : (act === 'prioritize' ? ('已加入优先探测: ' + tgt) : ('已移出优先队列: ' + tgt)), 'ok');
					return safeCall(zrpc.callAutoDirectView());
				}).then(function(res) {
					if (res && res.success !== false) {
						self.data.autodirect = res;
						self.updateAutoDirect();
					}
				}).catch(function(err) {
					btn.disabled = false;
					toast('操作失败: ' + (err.message || ''), 'danger');
				});
			});
		});
	},

	/* ======================================================================
	   4. LIVE FLOWS INSPECTOR
	   ====================================================================== */
	refreshLiveFlows: function(silent) {
		var self = this;
		var seq = ++this._flowsSeq;
		var mode = this.flowsMode || 'all';
		return safeCall(zrpc.callLiveFlows('30', mode, '')).then(function(res) {
			if (seq !== self._flowsSeq) return;
			if (res && res.success !== false) {
				self.data.live_flows = res;
				self.updateLiveFlows();
				if (!silent) toast('连接流已刷新', 'ok');
			}
		});
	},

	updateLiveFlowsHeader: function() {
		var ov = this.ov;
		var d = this.data.live_flows || {};
		var caps = ov.capabilities || {};
		var isDirectOnly = (d.mode === 'direct_only') || (caps.proxy_active === false);

		var modeEl = ov.byId('zora-lf-mode');
		if (modeEl) {
			if (isDirectOnly) {
				modeEl.className = 'badge-pill';
				modeEl.textContent = '纯直连 · Conntrack';
			} else {
				modeEl.className = 'badge-pill is-accent';
				modeEl.textContent = '4-Way · ' + (d.engine_label || caps.proxy_label || 'Honk');
			}
		}

		if (isDirectOnly && (this.flowsMode === 'proxy' || this.flowsMode === 'final')) {
			this.flowsMode = 'all';
		}

		var fltEl = ov.byId('zora-lf-filters');
		if (fltEl) {
			var self = this;
			fltEl.querySelectorAll('[data-lf-filter]').forEach(function(b) {
				var k = b.getAttribute('data-lf-filter');
				var dis = isDirectOnly && (k === 'proxy' || k === 'final');
				b.disabled = dis;
				b.title = dis ? '未检测到代理内核' : '';
				b.classList.toggle('is-active', self.flowsMode === k);
			});
		}

		var freezeBtn = ov.byId('zora-lf-freeze');
		if (freezeBtn) {
			freezeBtn.classList.toggle('is-live', !this.flowsFrozen);
			freezeBtn.classList.toggle('is-active', this.flowsFrozen);
			freezeBtn.innerHTML = this.flowsFrozen
				? (SVG_PLAY + '<span>恢复</span>')
				: (SVG_PAUSE + '<span>冻结</span>');
		}
	},

	updateLiveFlows: function() {
		var ov = this.ov;
		var box = ov.byId('zora-lf-body');
		if (!box) return;
		this.updateLiveFlowsHeader();

		var d = this.data.live_flows;
		if (!d) {
			box.innerHTML = '<div class="clients-empty">正在读取实时连接四元组…</div>';
			return;
		}

		var flows = Array.isArray(d.flows) ? d.flows : [];
		if (!flows.length) {
			box.innerHTML = '<div class="clients-empty">当前筛选条件下暂无活跃连接</div>';
			return;
		}

		box.innerHTML = '<div class="zora-lf-list">' + flows.map(function(f, idx) {
			var devLabel = stripEmoji(f.dev_name) || f.src_ip || '-';
			var dom = f.domain || '';
			var dstAddr = (f.dst_ip || '-') + (f.dst_port ? (':' + f.dst_port) : '');
			var targetMain = dom || dstAddr;
			var proto = String(f.network || 'tcp').toUpperCase();

			var routePill = '';
			if (f.is_final) {
				routePill = '<span class="flow-status-pill is-new"><span class="pill-mini-dot"></span>Final</span>';
			} else if (f.is_direct) {
				routePill = '<span class="flow-status-pill"><span class="pill-mini-dot"></span>直连</span>';
			} else {
				var rTxt = [stripEmoji(f.outbound), stripEmoji(f.node)].filter(Boolean).join(' · ') || '代理';
				routePill = '<span class="flow-status-pill is-proxy"><span class="pill-mini-dot"></span>' + esc(rTxt) + '</span>';
			}

			var appName = stripEmoji(f.app) || f.app || '';
			var appEl = appName
				? '<span class="badge-pill is-accent">' + esc(appName) + '</span>'
				: '<button type="button" class="badge-pill zora-lf-uncls" data-lf-classify="' + idx + '" title="点击归类进应用特征库">未归类</button>';

			return '<div class="zora-lf-row">' +
				'<div class="zora-lf-line1">' +
					'<span class="zora-lf-dev" title="' + esc(f.src_ip + ':' + (f.src_port || 0)) + '">' + esc(devLabel) + '</span>' +
					'<span class="zora-lf-arrow">' + SVG_ARROW_RIGHT + '</span>' +
					'<span class="zora-lf-target mono" title="' + esc(dstAddr + (dom ? (' (' + dom + ')') : '')) + '">' + esc(targetMain) + '</span>' +
					appEl +
				'</div>' +
				'<div class="zora-lf-line2">' +
					'<div class="zora-lf-meta tabular">' +
						'<span class="badge-pill mono">' + esc(proto) + '</span>' +
						routePill +
						'<span class="mono zora-muted-note">' + fmtBytes(f.bytes || 0) + ' (下' + fmtBytes(f.dn || 0) + ' / 上' + fmtBytes(f.up || 0) + ')</span>' +
					'</div>' +
					'<div class="zora-lf-acts">' +
						'<button type="button" class="btn-ghost" data-lf-classify="' + idx + '">归类</button>' +
						'<button type="button" class="btn-ghost" data-lf-blockdom="' + idx + '"' + (!dom ? ' disabled title="纯 IP 流无域名可屏蔽"' : '') + '>屏蔽域名</button>' +
						'<button type="button" class="btn-ghost is-danger-txt" data-lf-blockip="' + idx + '"' + (!f.dst_ip ? ' disabled' : '') + '>封禁 IP</button>' +
					'</div>' +
				'</div>' +
			'</div>';
		}).join('') + '</div>';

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
					toast('已屏蔽域名 ' + f.domain, 'ok');
				}).catch(function(err) {
					btn.disabled = false;
					toast('屏蔽域名失败: ' + (err.message || ''), 'danger');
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
					toast('已封禁 IP ' + f.dst_ip, 'ok');
				}).catch(function(err) {
					btn.disabled = false;
					toast('封禁 IP 失败: ' + (err.message || ''), 'danger');
				});
			});
		});
	},

	mountClassifyModal: function() {
		var old = document.getElementById('zora-classify-modal');
		if (old) old.remove();
		var self = this;
		var host = document.getElementById('zora-overlays-root') || document.body;
		var modal = E('div', {
			'class': 'glass-modal glass-overlay-panel',
			'id': 'zora-classify-modal',
			'role': 'dialog',
			'aria-modal': 'true',
			'aria-label': '收录流量特征到应用库'
		}, [
			E('div', { 'class': 'sheet-grabber', 'aria-hidden': 'true' }),
			E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:12px;' }, [
				E('div', {}, [
					E('div', { 'style': 'font-size:15.5px;font-weight:700;' }, '归类连接流特征'),
					E('div', { 'class': 'mono', 'style': 'font-size:11.5px;color:var(--ink-muted);', 'id': 'zora-cls-sub' }, '-')
				]),
				E('button', { 'type': 'button', 'class': 'btn-ghost', 'click': function() { self.closeAllOverlays(true); } }, '关闭')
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

		var sub = document.getElementById('zora-cls-sub');
		var body = document.getElementById('zora-cls-body');
		var dom = flow.domain || '';
		var proto = String(flow.network || 'tcp').toLowerCase();
		var dport = flow.dst_port ? String(flow.dst_port) : '';

		sub.textContent = (dom || (flow.dst_ip + ':' + dport)) + ' (' + proto.toUpperCase() + ')';
		body.innerHTML = '<div class="clients-empty">正在加载应用列表…</div>';

		var scrim = document.getElementById('zora-scrim');
		if (scrim) scrim.classList.add('is-open');
		document.body.classList.add('zora-overlay-lock');
		this.classifyModalEl.classList.add('is-open');

		var self = this;
		safeCall(zrpc.callAppList()).then(function(res) {
			var apps = (res && Array.isArray(res.apps)) ? res.apps : [];
			self.ov.appList = apps;

			var quickApps = apps.slice(0, 12);
			body.innerHTML =
				'<label class="zora-field">' +
					'<span>选择归属应用（AppID 数据库）</span>' +
					'<select class="zora-select" id="zora-cls-app-sel">' +
						(apps.length
							? apps.map(function(a) {
								return '<option value="' + esc(a.name) + '">' + esc(stripEmoji(a.name) || a.name) + ' (' + esc(a.class || 'other') + ')</option>';
							}).join('')
							: '<option value="">暂无预设应用，请先在 QoS 设置初始化应用库</option>') +
					'</select>' +
				'</label>' +
				(quickApps.length ? (
					'<div class="zora-day-pills">' +
						quickApps.map(function(a) {
							return '<button type="button" class="micro-pill" data-cls-pick="' + esc(a.name) + '">' + esc(stripEmoji(a.name) || a.name) + '</button>';
						}).join('') +
					'</div>'
				) : '') +
				'<div class="zora-form-grid-3">' +
					'<label class="zora-field" style="grid-column:span 2;"><span>域名特征 (推荐，如 api.example.com)</span><input type="text" class="zora-input mono" id="zora-cls-host" value="' + esc(dom) + '" placeholder="example.com"></label>' +
					'<label class="zora-field"><span>端口 (游戏可用)</span><input type="text" class="zora-input mono" id="zora-cls-port" value="' + esc(dom ? '' : dport) + '" placeholder="留空仅匹配域名"></label>' +
				'</div>' +
				'<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">' +
					'<span class="zora-muted-note">提示：若应用未在列表中，请先在 QoS 设置中导入或初始化</span>' +
					'<button type="button" class="btn-tactile is-primary" id="zora-cls-save"' + (!apps.length ? ' disabled' : '') + '>加入特征库</button>' +
				'</div>';

			var sel = document.getElementById('zora-cls-app-sel');
			var hostInp = document.getElementById('zora-cls-host');
			var portInp = document.getElementById('zora-cls-port');
			var saveBtn = document.getElementById('zora-cls-save');

			body.querySelectorAll('[data-cls-pick]').forEach(function(b) {
				b.addEventListener('click', function() {
					if (sel) sel.value = b.getAttribute('data-cls-pick');
					body.querySelectorAll('[data-cls-pick]').forEach(function(x) {
						x.classList.toggle('is-live', x === b);
					});
				});
			});

			if (saveBtn) {
				saveBtn.addEventListener('click', function() {
					var appName = sel ? sel.value : '';
					var hVal = hostInp ? hostInp.value.trim() : '';
					var pVal = portInp ? portInp.value.trim() : '';
					if (!appName) {
						toast('请选择目标应用', 'warn');
						return;
					}
					if (!hVal && !pVal) {
						toast('请至少填写域名特征或端口', 'warn');
						return;
					}
					saveBtn.disabled = true;
					zrpc.callSigAdd(appName, pVal ? proto : '', pVal, hVal).then(function() {
						toast('已将特征收录至 ' + (stripEmoji(appName) || appName), 'ok');
						self.closeAllOverlays(true);
						self.refreshLiveFlows(true);
					}).catch(function(err) {
						saveBtn.disabled = false;
						toast('收录失败: ' + (err.message || ''), 'danger');
					});
				});
			}
		});
	},

	/* ======================================================================
	   4. DNS RADAR & PASSIVE LEARNING
	   ====================================================================== */
	updateDnsRadar: function() {
		var ov = this.ov;
		var box = ov.byId('zora-dr-body');
		if (!box) return;
		var d = this.data.dns_radar;

		var tabsEl = ov.byId('zora-dr-tabs');
		if (tabsEl) {
			var self = this;
			tabsEl.querySelectorAll('[data-dr-tab]').forEach(function(b) {
				b.classList.toggle('is-active', b.getAttribute('data-dr-tab') === self.dnsTab);
			});
		}

		if (!d) {
			box.innerHTML = '<div class="clients-empty">正在读取 DNS 拦截与被动学习池…</div>';
			return;
		}

		var dnssecBadge = d.dnssec_proxy
			? '<span class="badge-pill is-ok">DNSSEC AD: 已透传</span>'
			: '<span class="badge-pill is-warn">DNSSEC AD: 未开启 proxy-dnssec</span>';

		var learnBadge = d.dns_learn_active
			? '<span class="badge-pill is-ok">DNS 学习池: 运行中 · ' + Number(d.learned_count || 0) + ' IP</span>'
			: '<span class="badge-pill is-warn" title="' + esc(d.dns_learn_reason || '') + '">DNS 学习池: ' + esc(d.dns_learn_reason || '未启用') + '</span>';

		var statusStrip = '<div class="zora-dr-health">' + dnssecBadge + learnBadge + '</div>';
		var bodyHtml = '';

		if (this.dnsTab === 'samples') {
			var samples = Array.isArray(d.samples) ? d.samples : [];
			if (!samples.length) {
				bodyHtml = '<div class="clients-empty">' + esc(d.dns_learn_active ? '暂无被动 DNS 学习样本（等待国内 CDN 解析）' : (d.dns_learn_reason || '被动 DNS 学习未启用')) + '</div>';
			} else {
				bodyHtml = '<div class="zora-dr-list">' + samples.map(function(s) {
					var appLabel = stripEmoji(s.app) || s.app || '';
					return '<div class="zora-dr-row">' +
						'<span class="mono zora-dr-host" title="' + esc(s.host) + '">' + esc(s.host || '-') + '</span>' +
						'<span class="zora-lf-arrow">' + SVG_ARROW_RIGHT + '</span>' +
						'<span class="mono zora-dr-ip">' + esc(s.ip || '-') + '</span>' +
						(appLabel ? '<span class="badge-pill is-accent">' + esc(appLabel) + '</span>' : '') +
						'<span class="zora-audit-time mono">' + fmtClockShort(s.ts) + '</span>' +
					'</div>';
				}).join('') + '</div>';
			}
		} else {
			if (!d.domain_log) {
				bodyHtml = '<div class="zora-dr-off-box">' +
					'<div class="zora-muted-note">未开启 Dnsmasq 查询日志（零额外 I/O 模式）</div>' +
					'<button type="button" class="btn-tactile" id="zora-dr-log-on">开启拦截命中统计</button>' +
				'</div>';
			} else {
				var hits = Array.isArray(d.hits) ? d.hits : [];
				var topClients = Array.isArray(d.top_clients) ? d.top_clients : [];
				var domCounts = {};
				hits.forEach(function(h) {
					if (!h || !h.domain) return;
					domCounts[h.domain] = (domCounts[h.domain] || 0) + 1;
				});
				var domRank = Object.keys(domCounts).map(function(k) {
					return { domain: k, count: domCounts[k] };
				}).sort(function(a, b) { return b.count - a.count; }).slice(0, 15);

				bodyHtml =
					'<div class="zora-dr-hits-bar">' +
						'<span class="zora-muted-note tabular">近期命中 ' + Number(d.hit_count || hits.length) + ' 次</span>' +
						'<button type="button" class="btn-ghost" id="zora-dr-log-off">关闭统计</button>' +
					'</div>' +
					(domRank.length ? '<div class="zora-dr-list">' + domRank.map(function(item) {
						return '<div class="zora-audit-row">' +
							'<span class="mono zora-audit-ip">' + esc(item.domain) + '</span>' +
							'<span class="badge-pill is-danger tabular">' + item.count + ' 次</span>' +
						'</div>';
					}).join('') + '</div>' : '<div class="clients-empty">已开启日志，近期暂无黑名单域名命中</div>') +
					(topClients.length ? (
						'<div style="margin-top:8px;">' +
							'<div class="zora-field-label">高频查询终端</div>' +
							'<div class="zora-chip-list">' + topClients.slice(0, 6).map(function(c) {
								var lbl = stripEmoji(c.name) || c.ip || '-';
								return '<span class="zora-chip mono">' + esc(lbl) + ' · ' + Number(c.count || 0) + '</span>';
							}).join('') + '</div>' +
						'</div>'
					) : '');
			}
		}

		box.innerHTML = statusStrip + bodyHtml;

		var self2 = this;
		var onBtn = ov.byId('zora-dr-log-on');
		if (onBtn) {
			onBtn.addEventListener('click', function() {
				onBtn.disabled = true;
				zrpc.callDomainToggleLog('1').then(function() {
					toast('已开启 Dnsmasq 拦截命中统计', 'ok');
					return safeCall(zrpc.callDnsRadar());
				}).then(function(res) {
					if (res && res.success !== false) {
						self2.data.dns_radar = res;
						self2.updateDnsRadar();
					}
				}).catch(function(err) {
					onBtn.disabled = false;
					toast('开启失败: ' + (err.message || ''), 'danger');
				});
			});
		}

		var offBtn = ov.byId('zora-dr-log-off');
		if (offBtn) {
			offBtn.addEventListener('click', function() {
				offBtn.disabled = true;
				zrpc.callDomainToggleLog('0').then(function() {
					toast('已关闭 Dnsmasq 查询日志（零 I/O 模式）', 'ok');
					return safeCall(zrpc.callDnsRadar());
				}).then(function(res) {
					if (res && res.success !== false) {
						self2.data.dns_radar = res;
						self2.updateDnsRadar();
					}
				}).catch(function(err) {
					offBtn.disabled = false;
					toast('关闭失败: ' + (err.message || ''), 'danger');
				});
			});
		}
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
		var d = this.data.groups_curfew;
		if (!d) {
			box.innerHTML = '<div class="clients-empty">正在加载设备场景分组…</div>';
			return;
		}

		var groups = Array.isArray(d.groups) ? d.groups : [];
		if (!groups.length) {
			box.innerHTML =
				'<div class="zora-gc-empty">' +
					'<div class="zora-muted-note">尚未创建设备场景组（如：儿童设备、IoT 智能家居、客厅影音）</div>' +
					'<button type="button" class="btn-tactile" id="zora-gc-create-first">+ 创建第一个分组</button>' +
				'</div>';
			var firstBtn = ov.byId('zora-gc-create-first');
			var self0 = this;
			if (firstBtn) firstBtn.addEventListener('click', function() { self0.openGroupDrawer(null); });
			return;
		}

		var invByMac = {};
		(ov.devInv || []).forEach(function(dv) {
			if (dv && dv.mac) invByMac[String(dv.mac).toLowerCase()] = dv;
		});
		var nowSec = Math.floor(Date.now() / 1000);

		box.innerHTML = '<div class="zora-gc-list">' + groups.map(function(g) {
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

			var statusBadge = '';
			if (blockedMacs.length > 0) {
				statusBadge = maxRemMin > 0
					? ('<span class="badge-pill is-danger tabular">宵禁中 · 剩余 ' + maxRemMin + ' 分钟</span>')
					: ('<span class="badge-pill is-danger tabular">断网中 (' + blockedMacs.length + '/' + macs.length + ')</span>');
			} else {
				statusBadge = '<span class="badge-pill is-ok">正常联网</span>';
			}

			return '<div class="zora-gc-card">' +
				'<div class="zora-gc-top">' +
					'<div class="zora-gc-title-wrap">' +
						'<span class="zora-gc-name">' + esc(stripEmoji(g.name) || g.name || '未命名分组') + '</span>' +
						'<span class="badge-pill tabular">' + macs.length + ' 台设备</span>' +
					'</div>' +
					statusBadge +
				'</div>' +
				'<div class="zora-gc-acts">' +
					'<button type="button" class="micro-pill" data-gc-curfew="' + esc(String(g.id)) + '" data-gc-mins="30"' + (!macs.length ? ' disabled' : '') + '>30分</button>' +
					'<button type="button" class="micro-pill" data-gc-curfew="' + esc(String(g.id)) + '" data-gc-mins="120"' + (!macs.length ? ' disabled' : '') + '>2小时</button>' +
					'<button type="button" class="micro-pill" data-gc-curfew="' + esc(String(g.id)) + '" data-gc-mins="morning"' + (!macs.length ? ' disabled' : '') + '>至明早</button>' +
					(blockedMacs.length > 0
						? '<button type="button" class="micro-pill is-live" data-gc-release="' + esc(String(g.id)) + '">解除</button>'
						: '') +
					'<button type="button" class="btn-ghost" data-gc-edit="' + esc(String(g.id)) + '" style="margin-left:auto;">编辑</button>' +
				'</div>' +
			'</div>';
		}).join('') + '</div>';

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
					toast('已对分组执行 ' + (res.minutes || mins) + ' 分钟宵禁 (' + (res.blocked || 0) + ' 台)', 'warn');
					return self.ov.fetchAllDashboardData(true);
				}).then(function() {
					self.ov.updateAllWidgets(true);
				}).catch(function(err) {
					btn.disabled = false;
					toast('宵禁执行失败: ' + (err.message || ''), 'danger');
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
					toast('已解除分组宵禁 (' + toUnblock.length + ' 台)', 'ok');
					return self.ov.fetchAllDashboardData(true);
				}).then(function() {
					self.ov.updateAllWidgets(true);
				}).catch(function(err) {
					btn.disabled = false;
					toast('解除失败: ' + (err.message || ''), 'danger');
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
		var host = document.getElementById('zora-overlays-root') || document.body;
		var drawer = E('aside', {
			'class': 'glass-drawer glass-overlay-panel',
			'id': 'zora-group-drawer',
			'aria-label': '设备分组与端口模板配置'
		}, [
			E('div', { 'class': 'sheet-grabber', 'aria-hidden': 'true' }),
			E('div', { 'style': 'display:flex;justify-content:space-between;align-items:flex-start;gap:10px;' }, [
				E('div', {}, [
					E('div', { 'style': 'font-size:16px;font-weight:700;', 'id': 'zora-gd-title' }, '新建设备分组'),
					E('div', { 'style': 'font-size:11.5px;color:var(--ink-muted);', 'id': 'zora-gd-sub' }, '选择终端加入场景组，支持一键宵禁与端口管控')
				]),
				E('button', { 'type': 'button', 'class': 'btn-ghost', 'id': 'zora-gd-close', 'click': function() { self.closeAllOverlays(true); } }, '关闭')
			]),
			E('div', { 'id': 'zora-gd-body', 'style': 'display:flex;flex-direction:column;gap:12px;flex:1;' })
		]);
		host.appendChild(drawer);
		this.groupDrawerEl = drawer;
	},

	openGroupDrawer: function(grp) {
		if (!this.groupDrawerEl) return;
		if (window.ZoraShell) window.ZoraShell.closeOverlays();
		var isEdit = !!(grp && grp.id != null);
		this.editingGroupId = isEdit ? grp.id : null;

		document.getElementById('zora-gd-title').textContent = isEdit ? ('编辑分组: ' + (stripEmoji(grp.name) || grp.name)) : '新建设备分组';
		document.getElementById('zora-gd-sub').textContent = isEdit ? '调整分组成员或下发端口安全模板' : '编组终端以执行一键宵禁与端口管控';

		var gcData = this.data.groups_curfew || {};
		var presets = Array.isArray(gcData.presets) ? gcData.presets : [];
		var ports = Array.isArray(gcData.ports) ? gcData.ports : [];

		var selectedMap = {};
		if (isEdit && Array.isArray(grp.macs)) {
			grp.macs.forEach(function(m) { selectedMap[String(m).toLowerCase()] = true; });
		}

		var devMap = {};
		var allDevs = [];
		var pushDev = function(mac, host, ip, vendor) {
			if (!mac) return;
			var ml = String(mac).toLowerCase();
			if (devMap[ml]) return;
			devMap[ml] = true;
			allDevs.push({
				mac: ml,
				name: stripEmoji(host) || stripEmoji(vendor) || ip || ml,
				ip: ip || ''
			});
		};
		(this.ov.devInv || []).forEach(function(d) { pushDev(d.mac, d.host, d.ip, d.vendor); });
		var tDevs = (this.ov.trafficClients && Array.isArray(this.ov.trafficClients.devices)) ? this.ov.trafficClients.devices : [];
		tDevs.forEach(function(d) { pushDev(d.mac, d.name, d.ip, ''); });
		if (isEdit && Array.isArray(grp.members)) {
			grp.members.forEach(function(m) { pushDev(m.mac, m.host, m.ip, ''); });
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
					'<span>分组名称</span>' +
					'<input type="text" class="zora-input" id="zora-gd-name" placeholder="例如：儿童设备 / IoT 智能家居">' +
				'</label>'
			) : '') +
			'<div class="switch-row" style="flex-direction:column;align-items:stretch;gap:8px;">' +
				'<span class="switch-title">选择成员终端 (' + allDevs.length + ' 台可选)</span>' +
				'<div class="zora-gd-dev-list">' +
					(allDevs.length ? allDevs.map(function(d) {
						var chk = !!selectedMap[d.mac];
						return '<label class="zora-gd-dev-item">' +
							'<input type="checkbox" class="zora-gd-chk" value="' + esc(d.mac) + '"' + (chk ? ' checked' : '') + '>' +
							'<span class="zora-gd-dev-name">' + esc(d.name) + '</span>' +
							'<span class="mono zora-muted-note">' + esc(d.ip || d.mac) + '</span>' +
						'</label>';
					}).join('') : '<div class="zora-muted-note">暂无可用终端记录</div>') +
				'</div>' +
			'</div>' +
			(presets.length ? (
				'<div class="switch-row" style="flex-direction:column;align-items:stretch;gap:8px;">' +
					'<span class="switch-title">一键下发端口管控模板（对所选成员生效）</span>' +
					'<div class="zora-day-pills">' +
						presets.map(function(pr) {
							return '<button type="button" class="micro-pill" data-gd-preset="' + esc(pr.name) + '" title="' + esc(pr.ports || '') + '">' + esc(pr.name.toUpperCase()) + ' · ' + esc(pr.ports || '') + '</button>';
						}).join('') +
					'</div>' +
				'</div>'
			) : '') +
			(groupPorts.length ? (
				'<div class="switch-row" style="flex-direction:column;align-items:stretch;gap:6px;">' +
					'<span class="switch-title">成员已绑定端口封禁 (' + groupPorts.length + ')</span>' +
					groupPorts.slice(0, 10).map(function(r) {
						return '<div class="zora-audit-row">' +
							'<span class="badge-pill mono">' + esc(String(r.proto || '').toUpperCase() + '/' + r.port) + '</span>' +
							'<span class="mono zora-audit-ip">' + esc(r.host || r.mac) + '</span>' +
							'<button type="button" class="micro-pill' + (r.enabled ? ' is-live' : '') + '" data-gd-ptoggle="' + esc(String(r.id)) + '" data-gd-pon="' + (r.enabled ? '0' : '1') + '">' + (r.enabled ? '已启用' : '已停用') + '</button>' +
							'<button type="button" class="btn-ghost is-danger-txt" data-gd-pdel="' + esc(String(r.id)) + '">删除</button>' +
						'</div>';
					}).join('') +
				'</div>'
			) : '') +
			'<div style="display:flex;justify-content:space-between;gap:8px;margin-top:auto;padding-top:8px;">' +
				(isEdit ? '<button type="button" class="btn-ghost is-danger-txt" id="zora-gd-del">删除分组</button>' : '<span></span>') +
				'<button type="button" class="btn-tactile is-primary" id="zora-gd-save">' + (isEdit ? '保存成员变更' : '创建分组') + '</button>' +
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
					toast('请输入分组名称', 'warn');
					return;
				}
				p = zrpc.callGroupAdd(gName, macsStr);
			}
			p.then(function() {
				toast(isEdit ? '分组已更新' : '分组已创建', 'ok');
				self.closeAllOverlays(true);
				return self.refreshGroupsCurfew();
			}).catch(function(err) {
				saveBtn.disabled = false;
				toast('保存失败: ' + (err.message || ''), 'danger');
			});
		});

		var delBtn = document.getElementById('zora-gd-del');
		if (delBtn && isEdit) {
			delBtn.addEventListener('click', function() {
				delBtn.disabled = true;
				zrpc.callGroupDel(String(grp.id)).then(function() {
					toast('已删除分组', 'ok');
					self.closeAllOverlays(true);
					return self.refreshGroupsCurfew();
				}).catch(function(err) {
					delBtn.disabled = false;
					toast('删除失败: ' + (err.message || ''), 'danger');
				});
			});
		}

		body.querySelectorAll('[data-gd-preset]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var macsStr = getCheckedMacs();
				if (!macsStr) {
					toast('请先勾选至少一台成员设备', 'warn');
					return;
				}
				var preset = btn.getAttribute('data-gd-preset');
				btn.disabled = true;
				zrpc.callPortTemplate(macsStr, preset).then(function(res) {
					toast('已下发 ' + preset + ' 端口模板 (新增 ' + (res.added || 0) + ' 条)', 'ok');
					return self.refreshGroupsCurfew();
				}).then(function() {
					var latestGrp = (self.data.groups_curfew && self.data.groups_curfew.groups || []).find(function(x) {
						return String(x.id) === String(grp && grp.id);
					});
					if (latestGrp) self.openGroupDrawer(latestGrp);
				}).catch(function(err) {
					btn.disabled = false;
					toast('下发模板失败: ' + (err.message || ''), 'danger');
				});
			});
		});

		body.querySelectorAll('[data-gd-ptoggle]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var pid = btn.getAttribute('data-gd-ptoggle');
				var pon = btn.getAttribute('data-gd-pon');
				btn.disabled = true;
				zrpc.callPortToggle(pid, pon).then(function() {
					toast('端口规则状态已切换', 'ok');
					return self.refreshGroupsCurfew();
				}).then(function() {
					var latestGrp = (self.data.groups_curfew && self.data.groups_curfew.groups || []).find(function(x) {
						return String(x.id) === String(grp && grp.id);
					});
					if (latestGrp) self.openGroupDrawer(latestGrp);
				}).catch(function(err) {
					btn.disabled = false;
					toast('切换失败: ' + (err.message || ''), 'danger');
				});
			});
		});

		body.querySelectorAll('[data-gd-pdel]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var pid = btn.getAttribute('data-gd-pdel');
				btn.disabled = true;
				zrpc.callPortDel(pid).then(function() {
					toast('已删除端口规则', 'ok');
					return self.refreshGroupsCurfew();
				}).then(function() {
					var latestGrp = (self.data.groups_curfew && self.data.groups_curfew.groups || []).find(function(x) {
						return String(x.id) === String(grp && grp.id);
					});
					if (latestGrp) self.openGroupDrawer(latestGrp);
				}).catch(function(err) {
					btn.disabled = false;
					toast('删除失败: ' + (err.message || ''), 'danger');
				});
			});
		});

		var scrim = document.getElementById('zora-scrim');
		if (scrim) scrim.classList.add('is-open');
		document.body.classList.add('zora-overlay-lock');
		this.groupDrawerEl.classList.add('is-open');
	}
});
