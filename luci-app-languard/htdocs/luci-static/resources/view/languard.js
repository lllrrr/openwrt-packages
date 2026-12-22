'use strict';
'require view';
'require rpc';
'require ui';
'require poll';

'require languard.common as common';

var STYLE = common.STYLE;
var fmtBytes = common.fmtBytes, fmtGeo = common.fmtGeo, fmtTime = common.fmtTime;
var appChip = common.appChip, appHue = common.appHue, catMeta = common.catMeta;
var typeLabel = common.typeLabel;

// 应用筛选状态。common.js 里也有一份同名变量供 appChip 使用,
// 严格模式下给未声明的标识符赋值会抛 ReferenceError。
var APP_FILTER = null;
var APP_CHIP_CLICK = null;

// RPC 声明全部来自 common.js
var callList = common.callList;
var callBlock = common.callBlock;
var callUnblock = common.callUnblock;
var callUnblockAll = common.callUnblockAll;
var callIpList = common.callIpList;
var callSync = common.callSync;
var callAppList = common.callAppList;
var callAppStats = common.callAppStats;
var callBlockAudit = common.callBlockAudit;
var callFix = common.callFix;
var callAppImport = common.callAppImport;
var callAppDel = common.callAppDel;
var callSigList = common.callSigList;
var callDomainHits = common.callDomainHits;
var callDomainLog = common.callDomainLog;
var callSigAdd = common.callSigAdd;
var callSigDel = common.callSigDel;
var callAppReset = common.callAppReset;
var callSampleStart = common.callSampleStart;
var callSampleStop = common.callSampleStop;
var callSampleResult = common.callSampleResult;
var callSampleSave = common.callSampleSave;
var callQosList = common.callQosList;
var callQosAdd = common.callQosAdd;
var callQosDel = common.callQosDel;
var callDevMerge = common.callDevMerge;
var callDevUnmerge = common.callDevUnmerge;
var callDomainList = common.callDomainList;
var callDomainAdd = common.callDomainAdd;
var callDomainDel = common.callDomainDel;
var callDomainToggle = common.callDomainToggle;
var callProxyList = common.callProxyList;
var callProxyAdd = common.callProxyAdd;
var callProxyDel = common.callProxyDel;
var callIpAdd = common.callIpAdd;
var callIpDel = common.callIpDel;
var callDashboard = common.callDashboard;
var callTrend = common.callTrend;
var callPanicState = common.callPanicState;
var callPanic = common.callPanic;
var callIpv6Get = common.callIpv6Get;
var callIpv6Set = common.callIpv6Set;
var callTrafficLive = common.callTrafficLive;
var callTrafficReset = common.callTrafficReset;
var callLimitList = common.callLimitList;
var callLimitSet = common.callLimitSet;
var callLimitDel = common.callLimitDel;
var callSysHealth = common.callSysHealth;
var callAlertCfgGet = common.callAlertCfgGet;
var callAlertCfgSet = common.callAlertCfgSet;
var callStunCheck = common.callStunCheck;
var callKnownAdd = common.callKnownAdd;
var callKnownList = common.callKnownList;
var callWlList = common.callWlList;
var callWlAdd = common.callWlAdd;
var callWlDel = common.callWlDel;
var callFeedList = common.callFeedList;
var callFeedAdd = common.callFeedAdd;
var callFeedSet = common.callFeedSet;
var callFeedDel = common.callFeedDel;
var callFeedRefresh = common.callFeedRefresh;
var callPortPresets = common.callPortPresets;
var callPortTemplate = common.callPortTemplate;
var callExport = common.callExport;
var callExportFile = common.callExportFile;
var callImportFile = common.callImportFile;
var callImport = common.callImport;
var callGroupList = common.callGroupList;
var callGroupAdd = common.callGroupAdd;
var callGroupDel = common.callGroupDel;
var callGroupSet = common.callGroupSet;
var callCurfew = common.callCurfew;
var callPortList = common.callPortList;
var callPortAdd = common.callPortAdd;
var callPortDel = common.callPortDel;
var callGameQosGet = common.callGameQosGet;
var callGameQosSet = common.callGameQosSet;
var callTagView = common.callTagView;
var callFlows = common.callFlows;
var callGroupFinals = common.callGroupFinals;
var callNotifyGet = common.callNotifyGet;
var callNotifyAdd = common.callNotifyAdd;
var callNotifyDel = common.callNotifyDel;
var callNotifyToggle = common.callNotifyToggle;
var callNotifyEvents = common.callNotifyEvents;
var callNotifyTest = common.callNotifyTest;
var callSchedList = common.callSchedList;
var callSchedAdd = common.callSchedAdd;
var callSchedDel = common.callSchedDel;
var callSchedToggle = common.callSchedToggle;
var callSelfCheck = common.callSelfCheck;
var callLogList = common.callLogList;
var callLogClear = common.callLogClear;
var callAutoGet = common.callAutoGet;
var callAutoSet = common.callAutoSet;
var callScan = common.callScan;
var callWgGet = common.callWgGet;
var callWgAdd = common.callWgAdd;
var callWgDel = common.callWgDel;
var callWgService = common.callWgService;
var callWgSet = common.callWgSet;
var callWgPeerIps = common.callWgPeerIps;
var callWgRename = common.callWgRename;
var callWgKeygen = common.callWgKeygen;
var callIpFlush = common.callIpFlush;
var callRename = common.callRename;

return view.extend({
	load: function () {
		// Nothing is fetched here. The shell paints immediately and each
		// section fills itself as its own call returns, so a slow iplist
		// (100 KB+ once a subscription is loaded) no longer blocks the page.
		return Promise.resolve({});
	},

	handleBlock: function (dev, ev) {
		var btn = ev.currentTarget;
		btn.disabled = true;
		btn.textContent = _('Blocking…');
		return callBlock(dev.mac, dev.host || '', dev.ip || '').then(function (res) {
			if (!res || res.success === false)
				throw new Error((res && res.error) || _('Failed'));
			ui.addNotification(null, E('p', {}, _('Blocked') + ' ' + (dev.host || dev.mac)), 'info');
			return this.refresh();
		}.bind(this)).catch(function (e) {
			ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
			return this.refresh();
		}.bind(this));
	},

	handleUnblock: function (dev, ev) {
		var btn = ev.currentTarget;
		btn.disabled = true;
		btn.textContent = _('Unblocking…');
		return callUnblock(dev.mac).then(function (res) {
			if (!res || res.success === false)
				throw new Error((res && res.error) || _('Failed'));
			ui.addNotification(null, E('p', {}, _('Unblocked') + ' ' + (dev.host || dev.mac)), 'info');
			return this.refresh();
		}.bind(this)).catch(function (e) {
			ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
			return this.refresh();
		}.bind(this));
	},

	handleUnblockAll: function (ev) {
		if (!confirm(_('Unblock all devices?')))
			return;
		var btn = ev.currentTarget;
		btn.disabled = true;
		return callUnblockAll('yes').then(function () {
			ui.addNotification(null, E('p', {}, _('All devices unblocked')), 'info');
			return this.tab === 'traffic' ? this.refreshTrafficLive() : this.refresh();
		}.bind(this)).catch(function (e) {
			ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
			return this.tab === 'traffic' ? this.refreshTrafficLive() : this.refresh();
		}.bind(this));
	},

	handleRename: function (dev) {
		var self = this;
		var name = prompt(_('Device name'), dev.name || dev.host || '');
		if (name === null) return;
		return callRename(dev.mac, name).then(function (res) {
			if (res && res.success === false)
				throw new Error(res.error || _('Failed'));
			return self.tab === 'traffic' ? self.refreshTrafficLive() : self.refresh();
		}).catch(function (e) {
			ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
			return self.tab === 'traffic' ? self.refreshTrafficLive() : self.refresh();
		});
	},

	handleProbe: function (ev) {
		var btn = ev.currentTarget;
		btn.disabled = true;
		btn.textContent = _('Scanning…');
		return callList('1').then(function (res) {
			this.devices = (res && res.devices) || [];
			this.blockedCount = (res && res.blocked_count) || 0;
			this.renderTable();
			if (this.tab === 'traffic') return this.refreshTrafficLive();
		}.bind(this)).catch(function (e) {
			ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
		}).finally(function () {
			btn.disabled = false;
			btn.textContent = _('Rescan devices');
		});
	},

	refresh: function () {
		var self = this;
		return callList('1').then(function (res) {
			self.devices = (res && res.devices) || [];
			self.blockedCount = (res && res.blocked_count) || 0;
			self.renderTable();
		}).catch(common.fail).then(function () {
			self.renderTable();
		});
	},

	filterRows: function () {
		var q = (this.query || '').toLowerCase().trim();
		if (!q) return this.devices;
		return this.devices.filter(function (d) {
			return (d.host || '').toLowerCase().indexOf(q) !== -1 ||
				(d.ip || '').indexOf(q) !== -1 ||
				(d.mac || '').toLowerCase().indexOf(q) !== -1;
		});
	},

	refreshAlertCfg: function () {
		var self = this;
		return callAlertCfgGet().then(function (r) {
			self.alertCfg = (r && r.config) || {};
			var c = self.alertCfg;
			var sv = function (id, v) { var el = document.getElementById(id); if (el) el.value = String(v !== undefined ? v : ''); };
			var sc = function (id, v) { var el = document.getElementById(id); if (el) el.checked = (v !== false); };
			sv('lg-ac-hour', c.report_hour !== undefined ? c.report_hour : 8);
			sv('lg-ac-top', c.report_top !== undefined ? c.report_top : 3);
			sv('lg-ac-ct', c.ct_pct !== undefined ? c.ct_pct : 80);
			sv('lg-ac-mem', c.mem_avail_mb !== undefined ? c.mem_avail_mb : 200);
			sc('lg-ac-oom', c.oom_enabled !== false);
			sv('lg-ac-syscd', c.sys_cooldown_min !== undefined ? c.sys_cooldown_min : 30);
			sc('lg-ac-qosdn', c.qos_check_down !== false);
			sv('lg-ac-qosdrop', c.qos_rt_drop_min !== undefined ? c.qos_rt_drop_min : 1);
			sv('lg-ac-qoscd', c.qos_cooldown_min !== undefined ? c.qos_cooldown_min : 30);
		}).catch(function () {});
	},

	handleAlertCfgSave: function (ev) {
		var btn = ev.currentTarget;
		var g = function (id) { var el = document.getElementById(id); return el ? el.value : ''; };
		var gc = function (id) { var el = document.getElementById(id); return (el && el.checked) ? '1' : '0'; };
		btn.disabled = true;
		return callAlertCfgSet(g('lg-ac-hour'), g('lg-ac-top'), g('lg-ac-ct'), g('lg-ac-mem'),
			gc('lg-ac-oom'), g('lg-ac-syscd'), gc('lg-ac-qosdn'), g('lg-ac-qosdrop'), g('lg-ac-qoscd'))
			.then(function () {
				ui.addNotification(null, E('p', {}, '已保存日报与告警阈值设置'), 'info');
			}).catch(function (e) {
				ui.addNotification(null, E('p', {}, e.message || '保存失败'), 'error');
			}).finally(function () { btn.disabled = false; });
	},

	refreshNotify: function () {
		var self = this;
		self.refreshAlertCfg();
		return callNotifyGet().then(function (res) {
			self.notify = res || {};
			self.renderNotify();
			self.renderFlows();
		}).catch(function () { self.renderNotify(); });
	},

	handleNotifyAdd: function (ev) {
		var self = this;
		var g = function (id) { var e = document.getElementById(id); return e ? e.value : ''; };
		var type = g('cb-nt-type');
		var btn = ev.currentTarget;
		btn.disabled = true;
		return callNotifyAdd(type, g('cb-nt-name'), g('cb-nt-url'), g('cb-nt-token'), g('cb-nt-chat'))
			.then(function (res) {
				if (res && res.success === false) throw new Error(res.error || _('Failed'));
				return self.refreshNotify();
			}).catch(function (e) {
				ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
			}).finally(function () { btn.disabled = false; });
	},

	handleNotifyDel: function (id, ev) {
		var self = this;
		ev.currentTarget.disabled = true;
		return callNotifyDel(id).then(function () { return self.refreshNotify(); })
			.catch(function (e) { ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error'); });
	},

	handleNotifyToggle: function (ch, ev) {
		var self = this;
		return callNotifyToggle(ch.id, ch.enabled ? '0' : '1')
			.then(function () { return self.refreshNotify(); });
	},

	handleNotifyTest: function (ch, ev) {
		var self = this;
		var btn = ev.currentTarget;
		btn.disabled = true;
		return callNotifyTest(ch.id).then(function (res) {
			if (res && res.success === false) throw new Error(res.error || _('Send failed'));
			ui.addNotification(null, E('p', {}, _('Test message sent')), 'info');
		}).catch(function (e) {
			ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
		}).finally(function () { btn.disabled = false; });
	},

	handleNotifyEvents: function (ev) {
		var self = this;
		var picked = [];
		document.querySelectorAll('#cb-nt-events .cb-dchip.on').forEach(function (d) {
			picked.push(d.getAttribute('data-event'));
		});
		return callNotifyEvents(picked.join(',')).then(function () {
			ui.addNotification(null, E('p', {}, _('Saved')), 'info');
			return self.refreshNotify();
		}).catch(function (e) {
			ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
		});
	},

	// ---- 流量标记诊断 ------------------------------------------------
	renderFlows: function () {
		var self = this;
		callGameQosGet().then(function (r) {
			self.qosInterval = (r && r.interval) || 10;
			var el = document.getElementById('cb-flow-interval');
			if (el && document.activeElement !== el) el.value = self.qosInterval;
		}).catch(function () {});
		var pf = callFlows().then(function (res) {
			self.paintFlows(res || {});
		}).catch(function () { self.paintFlows({}); });
		this.renderGroupFinals();
		return pf;
	},

	handleFlowInterval: function (ev) {
		var self = this;
		var v = parseInt(ev.currentTarget.value, 10);
		if (!(v >= 3 && v <= 300)) return;
		self.qosInterval = v;
		return callGameQosSet('1', '', '', String(v)).catch(function () {});
	},

	// IPv6 太长会撑坏行。取前三段做标识,完整值放 title。
	shortIp: function (x) {
		if (!x) return '?';
		if (x.charAt(0) === '[' && x.indexOf(']') > 0) {
			var inner = x.slice(1, x.indexOf(']'));
			var parts = inner.split(':').filter(function (p) { return p.length; });
			if (parts.length > 3) return '[' + parts.slice(0, 3).join(':') + '\u2026]';
			return x;
		}
		return x;
	},

	dscpBadge: function (dscp, name, mark, role) {
		var ds = dscp || 0;
		var cls = 'cb-badge cb-badge-dscp ';
		if (ds === 0) cls += 'cb-dscp-none';
		else if (ds >= 46) cls += 'cb-dscp-high';
		else if (ds >= 32) cls += 'cb-dscp-mid';
		else cls += 'cb-dscp-low';
		// 只显示名字。数字对使用者没有意义,悬停才给细节。
		return E('span', { 'class': cls,
			'title': 'DSCP ' + ds + (role ? ' · ' + role : '') + ' · mark=' + (mark || 0) },
			(name || 'cs0').toUpperCase());
	},

	tagBadge: function (tag) {
		var t = tag || '?';
		var cls = 'cb-badge ';
		if (t === 'direct') cls += 'cb-badge-ok';
		else if (t === 'block') cls += 'cb-badge-bad';
		else cls += 'cb-badge-group';
		return E('span', { 'class': cls }, t);
	},

	// 多个徽章用这个:一次构建一个扁平的节点列表
	tagBadges: function (tags) {
		var self = this;
		var out = [];
		tags.forEach(function (t) { out.push(self.tagBadge(t)); });
		return out;
	},

	renderGroupFinals: function () {
		return callGroupFinals().then(function (res) {
			var tbody = document.getElementById('cb-gf-body');
			if (!tbody) return;
			tbody.innerHTML = '';
			var gs = (res && res.groups) || [];
			if (gs.length === 0) {
				tbody.appendChild(E('div', { 'style': 'opacity:.6;font-size:.8rem' }, _('no groups')));
				return;
			}
			gs.forEach(function (g) {
				var fin = g.final;
				var finEl;
				if (fin === 'direct' || fin === 'block') {
					finEl = E('span', { 'class': 'cb-badge ' + (fin === 'direct' ? 'cb-badge-ok' : 'cb-badge-bad') }, fin);
				} else if (fin) {
					// 指向另一个组:蓝色徽章,点开看那个组
					finEl = E('span', { 'class': 'cb-badge cb-badge-group' }, fin);
				} else {
					finEl = E('span', { 'style': 'opacity:.5;font-size:.75rem' }, '\u2014');
				}
				var nowEl = (g.now && g.now !== '')
					? E('span', { 'style': 'font-size:.75rem;opacity:.75;font-family:var(--font-mono,monospace)' }, g.now)
					: E('span', { 'style': 'opacity:.4;font-size:.75rem' }, '\u2014');

				tbody.appendChild(E('tr', {}, [
					E('td', { 'class': 'cb-ft-ip' }, g.name),
					E('td', {}, String(g.policy)),
					E('td', { 'style': 'text-align:right;color:var(--text-muted)' }, String(g.members)),
					E('td', {}, finEl),
					E('td', {}, nowEl)
				]));
			});
			var sum = document.getElementById('cb-gf-sum');
			if (sum) sum.textContent = (res.n_final || 0) + ' ' + _('with final') + ' \u00b7 ' + (res.n_direct || 0) + ' ' + _('direct fallback');
		}).catch(function () {});
	},

	paintFlows: function (d) {
		if (d && d.flows) this.lastFlows = d;
		var rows = d.flows || [];
		var self = this;

		// 概览
		var st = document.getElementById('cb-flow-stats');
		if (st) {
			st.innerHTML = '';
			var devs = {}, labels = {};
			rows.forEach(function (f) {
				devs[f.src] = 1;
				labels[f.outbound || '?'] = 1;
			});
			var tagged = rows.filter(function (f) { return (f.dscp || 0) > 0; }).length;
			var stats = [
				[_('Active flows'), String(rows.length), false],
				[_('Devices'), String(Object.keys(devs).length), false],
				[_('DSCP tagged'), tagged + ' / ' + rows.length, tagged > 0],
				[_('Labels'), String(Object.keys(labels).length), false]
			];
			stats.forEach(function (x) {
				st.appendChild(E('div', { 'class': 'cb-stat' + (x[2] ? ' cb-stat-ok' : '') }, [
					E('div', { 'class': 'cb-stat-k' }, x[0]),
					E('div', { 'class': 'cb-stat-v' }, x[1])
				]));
			});
		}

		// DSCP 横条
		var bars = document.getElementById('cb-flows-dscp');
		if (bars) {
			bars.innerHTML = '';
			var dl = d.by_dscp || [];
			var total = 0;
			dl.forEach(function (x) { total += x.count; });
			if (dl.length === 0) {
				bars.appendChild(E('div', { 'style': 'opacity:.6;font-size:.8rem' }, _('no flows yet')));
			}
			dl.forEach(function (x) {
				var pct = total ? (x.count * 100 / total) : 0;
				var seg = (x.dscp === 0) ? 'cb-dseg-none' :
					(x.dscp >= 46 ? 'cb-dseg-high' :
					 (x.dscp >= 32 ? 'cb-dseg-mid' : 'cb-dseg-low'));
				bars.appendChild(E('div', { 'class': 'cb-dbar' }, [
					E('div', { 'class': 'cb-dlab' }, [
						E('span', { 'class': 'cb-dval' }, String(x.dscp)),
						E('span', { 'class': 'cb-dname' }, x.name || '')
					]),
					E('div', { 'class': 'cb-dtrack' }, [
						E('div', { 'class': 'cb-dfill ' + seg,
							'style': 'width:' + Math.max(Math.min(pct, 100), 0.4) + '%' })
					]),
					E('div', { 'class': 'cb-dnum' }, [
						String(x.count),
						E('span', { 'class': 'cb-dpct' }, pct.toFixed(1) + '%')
					])
				]));
			});
		}

		// 按设备分组
		var host = document.getElementById('cb-flows-body');
		if (host) {
			host.innerHTML = '';
			if (rows.length === 0) {
				host.appendChild(E('div', { 'style': 'opacity:.6;font-size:.8rem' }, _('no active flows')));
				return;
			}

			var groups = {}, order = [];
			rows.forEach(function (f) {
				var k = f.src || '?';
				if (!groups[k]) { groups[k] = []; order.push(k); }
				groups[k].push(f);
			});
			order.sort(function (a, b) { return groups[b].length - groups[a].length; });

			order.forEach(function (dev, idx) {
				var list = groups[dev];

				// 有域名按域名聚合;无域名按目标 IP 聚合,端口单独列
				var agg = {}, korder = [];
				list.forEach(function (f) {
					var dom = f.domain;
					var dst = f.dst || '';
					var ip = dst.indexOf(':') >= 0 ? dst.split(':')[0] : dst;
					var key = dom || ('ip:' + ip);
					if (!agg[key]) {
						agg[key] = { dom: dom, ip: ip, n: 0, tags: {}, dscps: {}, ports: {} };
						korder.push(key);
					}
					var e = agg[key];
					e.n++;
					e.tags[f.outbound || '?'] = 1;
					e.dscps[(f.dscp || 0) + '|' + (f.dscp_name || '') + '|' + (f.mark || 0) + '|' + (f.dscp_role || '')] = 1;
					var p = dst.indexOf(':') >= 0 ? dst.split(':').pop() : '';
					if (p) e.ports[p] = 1;
				});

				var tagset = {};
				list.forEach(function (f) { tagset[f.outbound || '?'] = 1; });

				var allItems = korder.sort(function (a, b) { return agg[b].n - agg[a].n; });
				// 每台设备独立的展开计数,点一次多给 20 条
				if (!self.flowPage) self.flowPage = {};
				var page = self.flowPage[dev] || 20;
				var shown = allItems.slice(0, page);
				var rest = allItems.slice(page);

				var body = E('div', { 'class': 'cb-devbody' }, [
					E('table', { 'class': 'cb-flow-table' }, [
						E('thead', {}, E('tr', {}, [
							E('th', {}, _('Destination')),
							E('th', { 'style': 'text-align:right' }, _('Flows')),
							E('th', { 'class': 'cb-ft-lbl' }, _('Label')),
							E('th', { 'class': 'cb-ft-dscp' }, _('DSCP')),
							E('th', {}, _('Ports'))
						])),
						E('tbody', {}, shown.map(function (k) {
							var e = agg[k];
							var tags = Object.keys(e.tags).sort();
							var dscps = Object.keys(e.dscps).sort();
							var ports = Object.keys(e.ports).sort();
							return E('tr', {}, [
								E('td', { 'class': e.dom ? 'cb-ft-dom' : 'cb-ft-ip' },
									e.dom || e.ip || '?'),
								E('td', { 'style': 'text-align:right;color:var(--text-muted);font-size:.72rem' },
									String(e.n)),
								E('td', { 'class': 'cb-ft-lbl' }, tags.map(function (t) { return self.tagBadge(t); })),
								E('td', { 'class': 'cb-ft-dscp' }, dscps.map(function (x) {
									var p = x.split('|');
									return self.dscpBadge(parseInt(p[0], 10), p[1], parseInt(p[2], 10), p[3]);
								})),
								E('td', { 'class': 'cb-ft-ports' },
									ports.slice(0, 3).map(function (p) {
										return E('span', { 'class': 'cb-port' }, ':' + p);
									}).concat(ports.length > 3
										? [E('span', { 'class': 'cb-port cb-port-more' }, '+' + (ports.length - 3))]
										: []))
							]);
						}).concat(rest.length ? [
							E('tr', { 'class': 'cb-ft-rest' }, E('td', { 'colspan': '5' },
								E('button', { 'class': 'cb-loadmore',
									'click': function (ev) {
										ev.stopPropagation();
										self.flowPage[dev] = page + 20;
										self.paintFlows(self.lastFlows || {});
									} },
									_('Show') + ' ' + Math.min(20, rest.length) + ' ' + _('more') +
									' \u00b7 ' + rest.reduce(function (a, k) { return a + agg[k].n; }, 0) + ' ' + _('flows')
								))
							)
						] : []))
					])
				]);

				// 默认全部折叠。展开状态只由用户点击决定,刷新不重置,
				// 否则正在看的那台会被挤掉。
				var open = !!(self.flowsOpen && self.flowsOpen[dev]);
				body.style.display = open ? '' : 'none';

				// 折叠时把每个标签的数量标出来,不用展开也知道这台设备在跑什么。
				// 注意:E() 的子节点必须是扁平的 DOM 节点数组 —— 嵌套数组会被
				// 当成文本拼进去,null 会渲染成字面量 "null"。
				var tagCount = {};
				list.forEach(function (f) {
					var t = f.outbound || '?';
					tagCount[t] = (tagCount[t] || 0) + 1;
				});
				// E() 只接受 3 个参数(标签、属性、内容),多传的会被丢掉。
				// 所以子节点一律包成数组。
				var badgeKids = [];
				Object.keys(tagCount).sort(function (a, b) { return tagCount[b] - tagCount[a]; })
					.forEach(function (t) {
						badgeKids.push(E('span', { 'class': 'cb-badgewrap' }, [
							self.tagBadge(t),
							E('span', { 'class': 'cb-badgecount' }, String(tagCount[t]))
						]));
					});
				var head = E('div', { 'class': 'cb-devhead' }, [
					E('span', { 'class': 'cb-caret' }, open ? '\u25be' : '\u25b8'),
					E('span', { 'class': 'cb-devname', 'title': dev }, self.shortIp(dev)),
					E('span', { 'class': 'cb-devmeta' }, String(list.length) + ' ' + _('flows')),
					E('span', { 'class': 'cb-devbadges' }, badgeKids)
				]);

				head.addEventListener('click', function () {
					if (!self.flowsOpen) self.flowsOpen = {};
					self.flowsOpen[dev] = !self.flowsOpen[dev];
					// 重绘整块而不是局部 toggle:展开时才构建 body,
					// 折叠的设备连表格都不生成,几百台时省很多 DOM。
					self.paintFlows(self.lastFlows || {});
				});

				var kids = [head];
				if (open) kids.push(body);
				host.appendChild(E('div', { 'class': 'cb-dev' }, kids));
			});
		}

		var cnt = document.getElementById('cb-flows-count');
		if (cnt) cnt.textContent = String(rows.length) + ' ' + _('flows');

		// 队列结果
		var rt = document.getElementById('cb-tag-rules');
		if (rt) {
			rt.innerHTML = '';
			var rl = d.rules || [];
			if (rl.length === 0) {
				rt.appendChild(E('tr', {}, E('td', { 'colspan': '3', 'style': 'opacity:.6' },
					_('no QoS rules loaded'))));
			}
			rl.forEach(function (r) {
				rt.appendChild(E('tr', {}, [
					E('td', { 'style': 'font-size:.75rem' }, r.tag),
					E('td', { 'style': 'text-align:right' }, String(r.packets)),
					E('td', { 'style': 'text-align:right;opacity:.7' }, fmtBytes(r.bytes))
				]));
			});
		}

		var ct = document.getElementById('cb-tag-classes');
		if (ct) {
			ct.innerHTML = '';
			(d.classes || []).forEach(function (c) {
				ct.appendChild(E('tr', {}, [
					E('td', { 'style': 'font-family:var(--font-mono,monospace)' }, c.cls),
					E('td', {}, c.name),
					E('td', { 'style': 'text-align:right' }, String(c.packets)),
					E('td', { 'style': 'text-align:right;opacity:.7' }, fmtBytes(c.bytes))
				]));
			});
		}
	},

	renderTags: function () {
		var self = this;
		return callTagView().then(function (res) {
			self.paintTags(res || {});
		}).catch(function () { self.paintTags({}); });
	},

	paintTags: function (d) {
		// 规则命中
		var rt = document.getElementById('cb-tag-rules');
		if (rt) {
			rt.innerHTML = '';
			var rows = d.rules || [];
			if (rows.length === 0) {
				rt.appendChild(E('tr', {}, E('td', { 'colspan': '3', 'style': 'opacity:.6' },
					_('no QoS rules loaded'))));
			}
			rows.forEach(function (r) {
				var cls = r.cls ? ('1:' + r.cls.split(':')[1]) : '?';
				rt.appendChild(E('tr', {}, [
					E('td', { 'style': 'font-size:.8rem' }, r.tag),
					E('td', { 'style': 'text-align:right' }, String(r.packets)),
					E('td', { 'style': 'text-align:right;opacity:.7' }, fmtBytes(r.bytes))
				]));
			});
		}

		// tc 类
		var ct = document.getElementById('cb-tag-classes');
		if (ct) {
			ct.innerHTML = '';
			(d.classes || []).forEach(function (c) {
				ct.appendChild(E('tr', {}, [
					E('td', { 'style': 'font-family:monospace' }, c.cls),
					E('td', {}, c.name),
					E('td', { 'style': 'text-align:right' }, String(c.packets)),
					E('td', { 'style': 'text-align:right;opacity:.7' }, fmtBytes(c.bytes))
				]));
			});
		}

		// DSCP 分布
		var dt = document.getElementById('cb-tag-dscp');
		if (dt) {
			dt.innerHTML = '';
			(d.dscp || []).forEach(function (x) {
				var pct = d.total_flows ? Math.round(x.count * 100 / d.total_flows) : 0;
				dt.appendChild(E('tr', {}, [
					E('td', { 'style': 'font-family:monospace' }, String(x.dscp)),
					E('td', {}, x.name),
					E('td', { 'style': 'text-align:right' }, String(x.count)),
					E('td', { 'style': 'text-align:right;opacity:.7' }, pct + '%')
				]));
			});
			var tot = document.getElementById('cb-tag-total');
			if (tot) tot.textContent = String(d.total_flows || 0);
		}
	},

	renderNotify: function () {
		var tbody = document.getElementById('cb-nt-tbody');
		if (!tbody) return;
		while (tbody.firstChild) tbody.removeChild(tbody.firstChild);

		var self = this;
		var n = this.notify || {};
		var list = n.channels || [];

		if (!list.length) {
			tbody.appendChild(E('tr', {}, E('td', { 'colspan': 4, 'class': 'cb-empty' },
				_('No notification channels yet'))));
		}

		list.forEach(function (c) {
			var target = c.type === 'telegram'
				? ('chat ' + (c.chat || '?'))
				: (c.url || '');
			tbody.appendChild(E('tr', {}, [
				E('td', {}, E('span', { 'class': 'cb-res ' + (c.enabled ? 'cb-health-ok' : 'cb-sched-idle') },
					c.type)),
				E('td', { 'class': 'cb-u' }, c.name || ''),
				E('td', { 'class': 'cb-val', 'style': 'font-size:.78rem;color:var(--text-muted)' },
					String(target).slice(0, 48)),
				E('td', { 'style': 'text-align:right;white-space:nowrap' }, [
					E('button', { 'class': 'cb-btn', 'style': 'margin-right:.3rem',
						'click': function (ev) { self.handleNotifyTest(c, ev); } }, _('Test')),
					E('button', { 'class': 'cb-btn', 'style': 'margin-right:.3rem',
						'click': function (ev) { self.handleNotifyToggle(c, ev); } },
						c.enabled ? _('Pause') : _('Resume')),
					E('button', { 'class': 'cb-btn cb-btn-danger',
						'click': function (ev) { self.handleNotifyDel(c.id, ev); } }, _('Delete'))
				])
			]));
		});

		// event chips
		var evBox = document.getElementById('cb-nt-events');
		if (evBox) {
			while (evBox.firstChild) evBox.removeChild(evBox.firstChild);
			var labels = { auto_block: _('Auto block'), new_device: _('New device'), expire: _('Block expired'), final_fallback: _('Final fallback'), dep_down: _('Dependency down'), dep_up: _('Dependency recovered'), daily_report: '每日流量日报', sys_alert: '系统资源/OOM告警', qos_alert: 'QoSmate异常/丢包' };
			(n.event_names || []).forEach(function (e) {
				var on = n.events && n.events[e];
				evBox.appendChild(E('div', { 'class': 'cb-dchip' + (on ? ' on' : ''), 'data-event': e,
					'style': 'width:auto;padding:0 .6rem',
					'click': function (ev) { ev.currentTarget.classList.toggle('on'); } }, labels[e] || e));
			});
		}
	},

	refreshDash: function () {
		var self = this;
		return Promise.all([ callDashboard(), callTrend() ]).then(function (r) {
			self.dash = r[0] || {};
			self.trend = r[1] || {};
			self.renderDash();
		}).catch(function () { self.renderDash(); });
	},

	renderDash: function () {
		var box = document.getElementById('cb-dash-body');
		if (!box) return;
		while (box.firstChild) box.removeChild(box.firstChild);

		if (!this.dash) {
			// still loading: keep the layout stable instead of flashing dashes
			box.appendChild(E('div', { 'class': 'cb-stats' },
				[ 0, 1, 2, 3, 4, 5 ].map(function () {
					return E('div', { 'class': 'cb-stat cb-skel' }, [
						E('div', { 'class': 'cb-skel-line', 'style': 'width:45%;height:1.3rem' }),
						E('div', { 'class': 'cb-skel-line', 'style': 'width:70%;margin-top:.35rem' })
					]);
				})));
			return;
		}

		var d = this.dash || {};
		var self = this;
		function card(n, label, cls) {
			return E('div', { 'class': 'cb-stat' + (cls ? ' ' + cls : '') }, [
				E('div', { 'class': 'cb-n' }, String(n == null ? '-' : n)),
				E('div', { 'class': 'cb-l' }, label)
			]);
		}
		function row(k, v) {
			return E('div', { 'class': 'cb-dash-row' }, [
				E('span', { 'class': 'cb-k' }, k),
				E('span', { 'class': 'cb-v' }, String(v))
			]);
		}

		box.appendChild(E('div', { 'class': 'cb-stats' }, [
			card(d.devices_online, _('Devices online'), 'ok'),
			card(d.devices_blocked, _('Devices blocked'), d.devices_blocked ? 'warn' : ''),
			card(d.ips_blocked, _('Blocked IPs'), d.ips_blocked ? 'accent' : ''),
			card(d.logins_fail_today, _('Login failures today'), d.logins_fail_today ? 'warn' : '')
		]));

		if (d.arp_recent && d.arp_recent.length) {
			box.appendChild(E('div', { 'class': 'cb-card' }, [
				E('div', { 'class': 'cb-card-head' }, [
					E('span', { 'class': 'cb-dot', 'style': 'background:var(--danger)' }),
					E('span', {}, _('MAC conflicts'))
				]),
				E('div', { 'class': 'cb-card-body' }, E('div', { 'class': 'cb-dash-rows' },
					d.arp_recent.slice(-6).reverse().map(function (ev) {
						return E('div', { 'class': 'cb-dash-row' }, [
							E('span', { 'class': 'cb-k' }, (ev.severity === 'gateway'
								? _('gateway') : _('conflict')) + ' · ' + fmtTime(ev.ts)),
							E('span', { 'class': 'cb-v', 'style': 'color:var(--danger)' },
								ev.ip + '  ' + ev.was + ' → ' + ev.now)
						]);
					})))
			]));
		}

		box.appendChild(E('div', { 'class': 'cb-card' }, [
			E('div', { 'class': 'cb-card-head' }, [
				E('span', { 'class': 'cb-dot' }), E('span', {}, _('Login failures, last 24 hours'))
			]),
			E('div', { 'class': 'cb-card-body' }, [
				E('div', { 'class': 'cb-trend', 'id': 'cb-trend' }),
				E('div', { 'class': 'cb-trend-legend' }, [
					E('span', {}, '-24h'),
					E('span', {}, _('now'))
				])
			])
		]));

		box.appendChild(E('div', { 'class': 'cb-card' }, [
			E('div', { 'class': 'cb-card-head' }, [
				E('span', { 'class': 'cb-dot', 'style': d.panic_on ? 'background:var(--danger)' : null }),
				E('span', {}, _('Protection')),
				d.panic_on
					? E('span', { 'class': 'cb-src cb-src-panic', 'style': 'margin-left:auto' },
						_('blocking new devices only'))
					: ''
			]),
			E('div', { 'class': 'cb-card-body' }, E('div', { 'class': 'cb-dash-rows' }, [
				row(_('Automatic protection'), d.auto_enabled
					? (_('on') + ' · ' + (d.threshold || '-') + ' / ' + (d.window || '-') + 's')
					: _('off')),
				row(_('Blocked addresses from auto-block'), (d.ips_auto || 0)),
				row(_('Schedule rules'), (d.schedules || 0) + ' (' + (d.schedules_active || 0) + ' ' + _('active now') + ')'),
				row(_('Trusted devices'), d.trusted || 0),
				row(_('New devices awaiting review'), d.pending || 0),
				row(_('MAC changes, last 24 hours'),
					(d.arp_24h || 0) + (d.arp_24h ? '' : '')),
				row(_('Groups'), d.groups || 0),
				row(_('Port restrictions'), d.ports || 0),
				row(_('Notification channels'), d.channels || 0),
				row(_('Logins today'), (d.logins_ok_today || 0) + ' ' + _('ok') + ' · ' + (d.logins_fail_today || 0) + ' ' + _('failed')),
				row(_('Failures in last 24h'), d.logins_fail_24h || 0),
				E('div', { 'class': 'cb-dash-row' }, [
					E('span', { 'class': 'cb-k' }, _('Current mode')),
					E('span', {
						'class': 'cb-v',
						'style': d.panic_on ? 'color:var(--danger)' : 'color:var(--success)'
					}, d.panic_on
						? _('blocking new devices only') +
						  (d.panic_since ? ' · ' + _('since') + ' ' + fmtTime(d.panic_since) : '')
						: _('normal'))
				]),
				E('div', { 'class': 'cb-actions', 'style': 'margin-top:.8rem' }, [
					d.panic_on
						? E('button', { 'class': 'cb-btn cb-btn-primary',
							'click': function (ev) { self.handlePanic(false, ev); } }, _('Back to normal'))
						: E('button', { 'class': 'cb-btn cb-btn-danger',
							'click': function (ev) { self.handlePanic(true, ev); } }, _('Block new devices only'))
				])
			]))
		]));

		var healthCard = E('div', { 'class': 'cb-card cb-card-hero' }, [
			E('div', { 'class': 'cb-card-head' }, [
				E('span', { 'class': 'cb-dot' }), E('span', {}, _('Health'))
			]),
			E('div', { 'class': 'cb-card-body' }, (function () {
				var wrap = E('div', {});
				// tab 红点跟着健康状态走,不用点进设置页才知道有问题
				(self._alertTabs || []).forEach(function (pair) {
					if (!d.health_ok) pair[1].setAttribute('data-alert', '1');
					else pair[1].removeAttribute('data-alert');
				});
				wrap.appendChild(E('span', { 'class': 'cb-res ' + (d.health_ok ? 'cb-health-ok' : 'cb-health-bad') },
					d.health_ok ? _('all checks passed') : _('attention needed')));
				if (!d.health_ok && (d.health_failing || []).length) {
					var list = E('div', { 'class': 'cb-fail-list' });
					// 每一项失败都给一个能直接点的恢复动作,不必再切到健康页
					var FIXABLE = { nftset: 1, rulesfile: 1, nfthook: 1,
					                watcher: 1, appstats: 1, logread: 1, luci_realip: 1 };
					d.health_failing.forEach(function (c) {
						list.appendChild(E('div', { 'class': 'cb-fail-item' }, [
							E('span', {}, '✕ ' + (c.detail || c.id)),
							FIXABLE[c.id]
								? E('button', {
									'class': 'cb-btn cb-btn-primary',
									'style': 'font-size:.72rem;padding:.05rem .5rem;margin-left:.5rem;white-space:nowrap',
									'click': function (ev) { self.handleFix(ev, c.id); }
								}, _('Fix'))
								: ''
						]));
					});
					wrap.appendChild(list);
				}
				wrap.appendChild(E('div', { 'class': 'cb-actions', 'style': 'margin-top:.7rem' }, [
					E('button', { 'class': 'cb-btn cb-btn-primary',
						'click': function (ev) { self.refreshDash(); } }, _('Refresh')),
					!d.health_ok ? E('button', { 'class': 'cb-btn',
						'click': function (ev) { self.handleSync(ev); } }, _('Sync to kernel')) : ''
				]));
				return wrap;
			})())
		]);
		box.appendChild(healthCard);

		if ((d.recent || []).length) {
			var rl = E('div', { 'class': 'cb-dash-rows' });
			d.recent.forEach(function (e) {
				var label = e.result === 'success' ? _('login ok')
					: (e.result === 'failure' ? _('login failed') : _('session closed'));
				rl.appendChild(E('div', { 'class': 'cb-dash-row' }, [
					E('span', { 'class': 'cb-k' }, fmtTime(e.ts)),
					E('span', { 'class': 'cb-v' }, (e.kind || '') + ' · ' + label)
				]));
			});
			box.appendChild(E('div', { 'class': 'cb-card' }, [
				E('div', { 'class': 'cb-card-head' }, [
					E('span', { 'class': 'cb-dot' }), E('span', {}, _('Recent activity'))
				]),
				E('div', { 'class': 'cb-card-body' }, rl)
			]));
		}

		// the chart markup is rebuilt above, so paint it now
		self.renderTrend();
	},

	refreshFeeds: function () {
		var self = this;
		return callFeedList().then(function (res) {
			self.feeds = (res && res.feeds) || [];
			self.renderFeeds();
		}).catch(function () { self.renderFeeds(); });
	},

	// The browser sends the file straight to a small CGI, which writes it to
	// /tmp; the feed then points at that path with file://, so nothing has to
	// be served over the network or typed by hand.
	handleFeedUpload: function (ev) {
		var self = this;
		var input = document.getElementById('cb-feed-file');
		var f = input && input.files && input.files[0];
		if (!f) { ui.addNotification(null, E('p', {}, _('Pick a file first')), 'warning'); return; }
		var kind = (document.getElementById('cb-feed-kind') || {}).value || 'ip';
		var name = (document.getElementById('cb-feed-name') || {}).value || f.name;
		var btn = ev.currentTarget;
		btn.disabled = true;
		return fetch('/cgi-bin/lg-upload?name=' + encodeURIComponent(f.name), {
			method: 'POST', body: f, credentials: 'same-origin'
		}).then(function (r) { return r.json(); }).then(function (res) {
			if (!res || !res.path) throw new Error(_('Upload failed'));
			return callFeedAdd(name, 'file://' + res.path, '', kind, '');
		}).then(function (res) {
			if (res && res.success === false) throw new Error(res.error || _('Failed'));
			input.value = '';
			return self.refreshFeeds();
		}).catch(function (e) {
			ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
		}).finally(function () { btn.disabled = false; });
	},

	handleFeedAdd: function (ev) {
		var self = this;
		var n = (document.getElementById('cb-feed-name') || {}).value || '';
		var u = (document.getElementById('cb-feed-url') || {}).value || '';
		var k = (document.getElementById('cb-feed-kind') || {}).value || 'ip';
		if (!u) { ui.addNotification(null, E('p', {}, _('List URL is required')), 'warning'); return; }
		var btn = ev.currentTarget; btn.disabled = true;
		return callFeedAdd(n, u, '', k, '').then(function (res) {
			if (res && res.success === false) throw new Error(res.error || _('Failed'));
			document.getElementById('cb-feed-url').value = '';
			return self.refreshFeeds();
		}).catch(function (e) {
			ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
		}).finally(function () { btn.disabled = false; });
	},

	handleFeedRefresh: function (f, ev) {
		var self = this;
		var btn = ev.currentTarget;
		btn.disabled = true; btn.textContent = _('Fetching…');
		return callFeedRefresh(f.id).then(function (res) {
			if (res && res.success === false) throw new Error(res.error || _('Failed'));
			ui.addNotification(null, E('p', {}, _('Imported') + ' ' + (res.added || 0) + ', ' + _('removed') + ' ' + (res.removed || 0)), 'info');
			return Promise.all([ self.refreshFeeds(), self.refreshIps() ]);
		}).catch(function (e) {
			ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
		}).finally(function () { btn.disabled = false; btn.textContent = _('Fetch'); });
	},

	handleFeedDel: function (f, ev) {
		var self = this;
		ev.currentTarget.disabled = true;
		return callFeedDel(f.id).then(function () { return Promise.all([ self.refreshFeeds(), self.refreshIps() ]); })
			.catch(function (e) { ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error'); });
	},

	renderFeeds: function () {
		var tbody = document.getElementById('cb-feed-tbody');
		if (!tbody) return;
		while (tbody.firstChild) tbody.removeChild(tbody.firstChild);
		var self = this;
		var list = this.feeds || [];
		if (!list.length) {
			tbody.appendChild(E('tr', {}, E('td', { 'colspan': 7, 'class': 'cb-empty' },
				_('No subscriptions yet'))));
			return;
		}
		var INTERVALS = [
			{ v: 0,      l: _('manual') },
			{ v: 3600,   l: _('hourly') },
			{ v: 21600,  l: _('every 6 hours') },
			{ v: 86400,  l: _('daily') },
			{ v: 604800, l: _('weekly') }
		];

		list.forEach(function (f) {
			var cur = Number(f.interval) || 0;
			var sel = E('select', {
				'class': 'cb-sel',
				'change': function (ev) {
					var v = ev.target.value;
					callFeedSet(f.id, v).then(function () { self.renderFeeds(); })
						.catch(function (e) {
							ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
						});
				}
			}, INTERVALS.map(function (o) {
				return E('option', { 'value': o.v, 'selected': cur === o.v ? 'selected' : null }, o.l);
			}));

			tbody.appendChild(E('tr', {}, [
				E('td', { 'class': 'cb-u' }, [
					f.name || '',
					f.last_error
						? E('div', { 'class': 'cb-drop', 'title': f.last_error, 'style': 'color:var(--danger)' },
							_('last fetch failed'))
						: '',
					f.truncated
						? E('div', { 'class': 'cb-drop', 'style': 'color:var(--warning)',
							'title': _('only the first entries of a large list are imported') },
							_('truncated to') + ' ' + (f.imported || 0) + ' / ' + (f.total || 0))
						: ''
				]),
				E('td', { 'class': 'cb-hide-sm' }, f.kind || 'ip'),
				E('td', { 'class': 'cb-hide-sm' }, (f.kind === 'domain') ? _('domain blocking')
					: (f.kind === 'app') ? _('app recognition') : _('address blocking')),
				E('td', { 'class': 'cb-t' }, String(f.imported || 0)),
				E('td', {}, sel),
				E('td', { 'style': 'font-size:.78rem;color:var(--text-muted)' },
					f.last ? fmtTime(f.last) : _('never')),
				E('td', { 'style': 'text-align:right;white-space:nowrap' }, [
					E('button', { 'class': 'cb-btn', 'style': 'margin-right:.3rem',
						'click': function (ev) { self.handleFeedRefresh(f, ev); } }, _('Fetch')),
					E('button', { 'class': 'cb-btn cb-btn-danger',
						'click': function (ev) { self.handleFeedDel(f, ev); } }, _('Delete'))
				])
			]));
		});
	},

	refreshDomains: function () {
		var self = this;
		return callDomainList().then(function (res) {
			self.domains = (res && res.domains) || [];
			self.domainCount = (res && res.count) || 0;
			self.domainsEnabled = !!(res && res.enabled);
			self.renderDomains();
		}).catch(common.fail);
	},

	renderDomains: function () {
		var box = document.getElementById('cb-domain-list');
		if (!box) return;
		var self = this;
		while (box.firstChild) box.removeChild(box.firstChild);

		var en = document.getElementById('cb-domain-enabled');
		if (en) en.checked = this.domainsEnabled !== false;

		var cnt = document.getElementById('cb-domain-count');
		if (cnt) cnt.textContent = (this.domainCount || 0) + ' ' + _('domains');

		var list = this.domains || [];
		if (!list.length) {
			box.appendChild(E('span', { 'class': 'cb-note' }, _('None configured')));
			return;
		}
		list.slice(0, 200).forEach(function (d) {
			box.appendChild(E('span', { 'class': 'cb-proxychip' }, [
				E('span', { 'class': 'cb-mono' }, d.domain),
				E('button', {
					'class': 'cb-proxyx', 'title': _('Remove'),
					'click': function () {
						return callDomainDel(d.domain).then(function () { return self.refreshDomains(); });
					}
				}, '\u00d7')
			]));
		});
		if (list.length > 200)
			box.appendChild(E('span', { 'class': 'cb-note' }, '+ ' + (this.domainCount - 200)));
	},

	handleDomainAdd: function (ev) {
		var self = this;
		var el = document.getElementById('cb-domain-input');
		if (!el) return;
		var name = (el.value || '').trim();
		if (!name) { el.focus(); return; }
		var btn = ev.currentTarget;
		btn.disabled = true;
		return callDomainAdd(name).then(function (res) {
			if (res && res.success === false) throw new Error(res.error || _('Failed'));
			el.value = '';
			return self.refreshDomains();
		}).catch(function (e) {
			ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
		}).finally(function () { btn.disabled = false; });
	},

	handleDomainToggle: function (on) {
		var self = this;
		return callDomainToggle(on ? '1' : '0').then(function () {
			return self.refreshDomains();
		}).catch(function (e) {
			ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
		});
	},

	refreshApps: function () {
		var self = this;
		return callAppList().then(function (res) {
			self.apps = (res && res.apps) || [];
			var cnt = document.getElementById('cb-app-count');
			if (cnt) cnt.textContent = self.apps.length + ' ' + _('apps');
			var sel = document.getElementById('cb-sig-app');
			if (sel) delete sel.dataset.filled;
		}).catch(common.fail);
	},

	refreshAppStats: function (range) {
		var self = this;
		if (typeof range !== 'string') range = self.appRange || 'today';
		self.appStatsAt = Date.now();
		self.appRange = range;
		return Promise.all([ callAppList(), callAppStats(range) ]).then(function (r) {
			self.apps = (r[0] && r[0].apps) || [];
			self.appStats = r[1] || {};
			self.renderAppStats();
			var cnt = document.getElementById('cb-app-count');
			if (cnt) cnt.textContent = self.apps.length + ' ' + _('apps');
			var sel = document.getElementById('cb-sig-app');
			if (sel) delete sel.dataset.filled;
			var day = document.getElementById('cb-app-day');
			if (day) day.textContent = self.appStats.day || '';
		}).catch(function (e) { console.error('languard: app stats refresh failed', e); });
	},

	probeCard: function () {
		var self = this;
		return E('div', { 'class': 'cb-card' }, [
			E('div', { 'class': 'cb-card-head' }, [
				E('span', { 'class': 'cb-dot' }), E('span', {}, _('Route probe')),
				E('span', { 'class': 'cb-count', 'style': 'margin-left:auto' }, _('Which group handles a site?'))
			]),
			E('div', { 'class': 'cb-card-body' }, [
				E('div', { 'style': 'display:flex;gap:.4rem' }, [
					E('input', {
						'id': 'cb-probe-input', 'type': 'text',
						'placeholder': _('e.g. www.wikipedia.org'),
						'style': 'flex:1 1 auto',
						'keydown': function (ev) {
							if (ev.key === 'Enter') self.runProbe();
						}
					}),
					E('button', { 'class': 'cb-btn', 'click': function () { self.runProbe(); } }, _('Probe'))
				]),
				E('div', { 'id': 'cb-probe-result', 'style': 'margin-top:.6rem;display:none' })
			])
		]);
	},

	runProbe: function () {
		var self = this;
		var input = document.getElementById('cb-probe-input');
		var box = document.getElementById('cb-probe-result');
		var host = (input.value || '').trim();
		if (!host) return;
		box.style.display = 'block';
		box.textContent = _('Probing...') + ' ' + host;
		common.callProbeUrl(host).then(function (r) {
			if (!r || r.success === false) {
				box.textContent = (r && r.error) || _('Probe failed');
				return;
			}
			box.innerHTML = '';
			var row = function (k, v, mono) {
				return E('div', { 'style': 'display:flex;gap:.5rem;margin:.15rem 0' }, [
					E('span', { 'style': 'opacity:.6;flex:0 0 7.5rem' }, k),
					E('span', mono ? { 'class': 'cb-mono' } : {}, String(v))
				]);
			};
			var rows = [];
			rows.push(row(_('DNS answers'), (r.dns || []).join(', ') || '-', true));
			if (r.captured) {
				rows.push(row(_('Chain'), (r.chains || []).join('  ->  ')));
				rows.push(row(_('Rule'), (r.rule || '') + (r.rulePayload ? ' ' + r.rulePayload : '')));
			} else {
				rows.push(row(_('Chain'), _('Not captured - it went direct or closed too fast')));
			}
			rows.push(row(_('Direct reach'), r.direct === '000' ? _('Unreachable') : r.direct));
			rows.push(row(_('Via proxy'), r.proxy === '000' ? _('Unreachable') : r.proxy));
			var verdict;
			if (r.direct === '200') verdict = _('Direct works; no rule change needed');
			else if (r.captured && r.proxy === '200') verdict = _('Handled by the group above; proxy path works');
			else if (r.proxy === '200') verdict = _('Direct fails but the proxy path works - add a rule for this site');
			else verdict = _('Both paths fail; check the site itself or the group nodes');
			var v = E('div', {
				'style': 'margin-top:.5rem;padding:.4rem .6rem;border-radius:.35rem;',
				'class': 'cb-mono'
			}, verdict);
			rows.push(v);
			rows.forEach(function (n) { box.appendChild(n); });
		}).catch(function (e) {
			box.textContent = _('Probe failed') + ': ' + e;
		});
	},

	renderAppStats: function () {
		var selfC = this;
		APP_FILTER = this.appFilter || null;
		APP_CHIP_CLICK = function (name) {
			selfC.appFilter = (selfC.appFilter === name) ? null : name;
			selfC.renderAppStats();
		};
		// appChip 在 common.js 里,状态要同步过去
		common.setAppFilter(APP_FILTER, APP_CHIP_CLICK);
		var plist = (this.appStats && this.appStats.proxy) || [];
		var ptot = (this.appStats && this.appStats.proxy_total) || 0;
		var hlist = (this.appStats && this.appStats.hosts) || [];
		var ptb = document.getElementById('cb-proxy-tbody');
		if (ptb) {
			while (ptb.firstChild) ptb.removeChild(ptb.firstChild);
			var phead = document.getElementById('cb-proxy-total');
			if (phead) phead.textContent = ptot ? fmtBytes(ptot) : '';
			var q = (this.proxyFilter || '').trim().toLowerCase();
			if (q) {
				hlist = hlist.filter(function (x) {
					var hay = [ x.host || '' ];
					(x.nodes || []).forEach(function (n) { hay.push(n.node); });
					(x.groups || []).forEach(function (g) { hay.push(g.group); });
					return hay.join(' ').toLowerCase().indexOf(q) !== -1;
				});
			}
			if (!hlist.length) {
				ptb.appendChild(E('tr', {}, E('td', { 'colspan': 3, 'class': 'cb-empty' },
					q ? _('Nothing matches this filter') : _('Nothing went through the proxy in this window'))));
			}
			var lim = (this.proxyTop === undefined) ? 10 : this.proxyTop;
			var shown = lim ? hlist.slice(0, lim) : hlist;
			var top = shown.length ? shown[0].bytes : 0;
			shown.forEach(function (x) {
				var tags = [];
				(x.groups || []).forEach(function (g, i) {
					if (i < 4) tags.push(E('span', { 'class': 'cb-tag', 'title': fmtBytes(g.bytes) }, g.group));
				});
				(x.nodes || []).forEach(function (n, i) {
					if (i < 4) tags.push(E('span', { 'class': 'cb-tag cb-tag-node', 'title': fmtBytes(n.bytes) }, n.node));
				});
				ptb.appendChild(E('tr', {}, [
					E('td', { 'class': 'cb-mono', 'style': 'font-size:.78rem' }, x.host || '(ip)'),
					E('td', { 'class': 'cb-hide-sm' }, tags),
					E('td', { 'style': 'text-align:right;white-space:nowrap' }, [
						E('span', { 'style': 'display:inline-block;height:.5rem;border-radius:2px;background:var(--accent);opacity:.55;vertical-align:middle;margin-right:.5rem;width:' +
							(top ? Math.max(2, Math.round(56 * x.bytes / top)) : 0) + 'px' }),
						E('span', {}, fmtBytes(x.bytes))
					])
				]));
			});
		}

		var tbody = document.getElementById('cb-app-tbody');
		if (!tbody) return;
		while (tbody.firstChild) tbody.removeChild(tbody.firstChild);

		// 首次请求还没回来:先放骨架行,空表不会像坏了
		if (this.appStatsAt === undefined) {
			for (var si = 0; si < 3; si++) {
				tbody.appendChild(E('tr', {}, [
					E('td', {}, E('span', { 'class': 'cb-skel', 'style': 'width:' + (60 + si * 12) + '%' })),
					E('td', { 'class': 'cb-hide-sm' }, E('span', { 'class': 'cb-skel', 'style': 'width:3rem' })),
					E('td', { 'class': 'cb-hide-sm' }),
					E('td', {}, E('span', { 'class': 'cb-skel', 'style': 'width:4rem;display:inline-block' }))
				]));
			}
			return;
		}

		var self = this;
		var list = (this.appStats && this.appStats.apps) || [];
		if (!list.length) {
			tbody.appendChild(E('tr', {}, E('td', { 'colspan': 4, 'class': 'cb-empty' },
				_('No traffic attributed yet'))));
			this.renderAppDevices();
			return;
		}
		list.slice(0, 50).forEach(function (a) {
			var meta = null;
			(self.apps || []).forEach(function (x) { if (x.name === a.name) meta = x; });
			var active = self.appFilter === a.name;
			tbody.appendChild(E('tr', {
				'style': 'cursor:pointer' +
					(active ? ';background:var(--brand-subtle)' : '') +
					((self.appFilter && !active) ? ';opacity:.32' : ''),
				'click': function () {
					self.appFilter = active ? null : a.name;
					self.renderAppStats();
				}
			}, [
				E('td', { 'class': 'cb-u' }, [
					E('span', {
						'style': 'display:inline-block;width:.55rem;height:.55rem;border-radius:50%;' +
							'margin-right:.45rem;background:hsl(' + appHue(a.name) + ',62%,52%)'
					}),
					a.name,
					(meta && meta.generic)
						? E('span', { 'class': 'cb-src cb-src-manual', 'style': 'margin-left:.35rem',
							'title': _('a broad vendor category, not a single app') }, _('broad'))
						: '',
					a.low > 0
						? E('span', { 'class': 'cb-src cb-src-panic', 'style': 'margin-left:.35rem',
							'title': _('part of this was matched by port only, without checking the packet') },
							_('port match'))
						: ''
				]),
				E('td', { 'class': 'cb-hide-sm' }, meta ? (meta.class || '') : ''),
				E('td', { 'class': 'cb-hide-sm cb-t' }, meta ? String(meta.sigs) : ''),
				E('td', { 'style': 'text-align:right;font-family:var(--font-mono)' }, fmtBytes(a.bytes))
			]));
		});
		this.renderAppDevices();
	},

	renderAppDevices: function () {
		var box = document.getElementById('cb-app-dev');
		if (!box) return;
		var self = this;
		while (box.firstChild) box.removeChild(box.firstChild);

		var devs = (this.appStats && this.appStats.dev) || [];
		var filter = this.appFilter;

		if (!devs.length) {
			box.appendChild(E('span', { 'class': 'cb-note' }, _('None')));
			return;
		}
		devs.slice(0, 20).forEach(function (d) {
			box.appendChild(E('div', { 'class': 'cb-dash-row' }, [
				E('span', { 'class': 'cb-k' }, [
					(d.name || d.ip),
					E('span', { 'class': 'cb-drop' }, '  ' + d.ip)
				]),
				E('span', { 'class': 'cb-v' }, d.apps.slice(0, 4).map(function (x) {
					return appChip(x.name, x.name + ' ' + fmtBytes(x.bytes));
				}))
			]));
		});
	},

	refreshSample: function () {
		var self = this;
		return callSampleResult().then(function (res) {
			self.sample = res || {};
			self.renderSample();
			if (res && res.running) {
				if (!self.sampleTimer) {
					self.sampleTimer = window.setInterval(function () { self.refreshSample(); }, 3000);
				}
			} else if (self.sampleTimer) {
				window.clearInterval(self.sampleTimer);
				self.sampleTimer = null;
			}
		}).catch(common.fail);
	},

	renderSample: function () {
		var tbody = document.getElementById('cb-sample-tbody');
		if (!tbody) return;
		var self = this;
		while (tbody.firstChild) tbody.removeChild(tbody.firstChild);

		var running = !!(this.sample && this.sample.running);
		var pkts = (this.sample && this.sample.packets) || 0;
		var started = (this.sample && this.sample.started) || 0;
		var dur = (this.sample && this.sample.duration) || 0;
		var left = running && started && dur ? Math.max(0, dur - (Math.floor(Date.now() / 1000) - started)) : 0;

		var st = document.getElementById('cb-sample-state');
		if (st) st.textContent = running ? _('capturing') : (pkts ? _('stopped') : '');

		// the state has to be unmistakable: a dot, the remaining time, and the
		// button that would do nothing is disabled
		var live = document.getElementById('cb-sample-live');
		if (live) {
			while (live.firstChild) live.removeChild(live.firstChild);
			if (running) {
				live.appendChild(E('span', {
					'class': 'cb-res cb-health-ok', 'style': 'margin-right:.35rem' },
					'● ' + _('capturing') + ' · ' + pkts + ' ' + _('packets') +
					(left ? ' · ' + left + 's' : '')));
			} else if (pkts) {
				live.appendChild(E('span', { 'class': 'cb-drop' },
					'○ ' + _('stopped') + ' · ' + pkts + ' ' + _('packets')));
			} else {
				live.appendChild(E('span', { 'class': 'cb-drop' }, '○ ' + _('not sampling')));
			}
		}
		var sb = document.getElementById('cb-sample-start');
		if (sb) sb.disabled = running;
		var tb = document.getElementById('cb-sample-stop');
		if (tb) tb.disabled = !running;

		var groups = (this.sample && this.sample.groups) || [];
		if (!groups.length) {
			tbody.appendChild(E('tr', {}, E('td', { 'colspan': 7, 'class': 'cb-empty' },
				_('No capture yet'))));
			return;
		}
		groups.forEach(function (g) {
			tbody.appendChild(E('tr', {}, [
				E('td', { 'class': 'cb-mono' }, g.proto),
				E('td', { 'class': 'cb-mono' }, String(g.dport)),
				E('td', { 'class': 'cb-mono', 'style': 'font-size:.75rem' }, g.prefix),
				E('td', { 'class': 'cb-hide-sm cb-t' }, String(g.count)),
				E('td', { 'class': 'cb-hide-sm', 'style': 'font-size:.75rem' }, (g.dsts || []).slice(0, 2).join(' ')),
				E('td', { 'style': 'text-align:right' },
					E('button', { 'class': 'cb-btn',
						'click': function () {
							var name = prompt(_('Name this app'), '');
							if (!name) return;
							callSampleSave(name, g.proto, String(g.dport), g.prefix, 'game')
								.then(function () { return self.refreshAppStats(); })
								.catch(function (e) {
									ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
								});
						} }, _('Save as signature')))
			]));
		});
	},

	handleSampleStart: function (ev) {
		var self = this;
		var dur = (document.getElementById('cb-sample-dur') || {}).value || '60';
		return callSampleStart(dur).then(function () {
			return self.refreshSample();
		}).catch(function (e) {
			ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
		});
	},

	handleSampleStop: function (ev) {
		var self = this;
		return callSampleStop().then(function () { return self.refreshSample(); })
			.catch(common.fail);
	},

	refreshQos: function () {
		var self = this;
		return callQosList().then(function (res) {
			self.qos = (res && res.rules) || [];
			self.renderQos();
		}).catch(common.fail);
	},

	renderQos: function () {
		var self = this;
		var tbody = document.getElementById('cb-qos-tbody');
		if (!tbody) return;
		while (tbody.firstChild) tbody.removeChild(tbody.firstChild);

		// device picker
		var dev = document.getElementById('cb-qos-dev');
		if (dev && !dev.dataset.filled) {
			dev.appendChild(E('option', { 'value': '' }, _('All devices')));
			(this.devices || []).forEach(function (d) {
				if (!d.ip) return;
				dev.appendChild(E('option', { 'value': d.ip },
					(d.host || d.mac) + ' · ' + d.ip));
			});
			dev.dataset.filled = '1';
		}
		var appSel = document.getElementById('cb-qos-app');
		if (appSel && !appSel.dataset.filled) {
			appSel.appendChild(E('option', { 'value': '' }, _('All apps')));
			(this.apps || []).forEach(function (a) {
				appSel.appendChild(E('option', { 'value': a.name }, a.name));
			});
			appSel.dataset.filled = '1';
		}

		var list = this.qos || [];
		if (!list.length) {
			tbody.appendChild(E('tr', {}, E('td', { 'colspan': 7, 'class': 'cb-empty' },
				_('No rate rules yet'))));
			return;
		}
		list.forEach(function (r) {
			tbody.appendChild(E('tr', {}, [
				E('td', {}, r.ip || _('All devices')),
				E('td', { 'class': 'cb-u' }, r.app || _('All apps')),
				E('td', { 'class': 'cb-mono' },
					r.action === 'block'
						? E('span', { 'class': 'cb-src cb-src-panic' }, _('blocked'))
						: r.dscp),
				E('td', { 'class': 'cb-hide-sm cb-t' }, String(r.ips || 0)),
				E('td', { 'style': 'text-align:right' },
					E('button', { 'class': 'cb-btn cb-btn-danger',
						'click': function () {
							callQosDel(r.id).then(function () { return self.refreshQos(); });
						} }, _('Delete')))
			]));
		});
	},

	handleQosAdd: function (ev) {
		var self = this;
		var ip = (document.getElementById('cb-qos-dev') || {}).value || '';
		var app = (document.getElementById('cb-qos-app') || {}).value || '';
		var dscp = (document.getElementById('cb-qos-dscp') || {}).value || 'cs1';
		if (!ip && !app) {
			ui.addNotification(null, E('p', {}, _('Pick a device, an app, or both')), 'warning');
			return;
		}
		var btn = ev.currentTarget;
		btn.disabled = true;
		return callQosAdd(ip, app, dscp).then(function () {
			return self.refreshQos();
		}).catch(function (e) {
			ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
		}).finally(function () { btn.disabled = false; });
	},

	refreshDomainHits: function () {
		var self = this;
		return callDomainHits(40).then(function (res) {
			self.dh = res || {};
			var st = document.getElementById('cb-dh-state');
			if (st) st.textContent = self.dh.enabled
				? (self.dh.count || 0) + ' ' + _('hits')
				: _('logging off');
			var tb = document.getElementById('cb-dh-tbody');
			if (!tb) return;
			while (tb.firstChild) tb.removeChild(tb.firstChild);
			var hits = (self.dh.hits || []);
			if (!hits.length) {
				tb.appendChild(E('tr', {}, E('td', { 'colspan': 2, 'class': 'cb-empty' },
					self.dh.enabled ? _('No blocked domain was queried yet') : _('Enable DNS logging to see hits'))));
				return;
			}
			hits.forEach(function (h) {
				tb.appendChild(E('tr', {}, [
					E('td', { 'class': 'cb-mono' }, h.domain),
					E('td', { 'class': 'cb-mono' }, h.ip)
				]));
			});
		}).catch(common.fail);
	},

	handleDomainLog: function (ev) {
		var self = this;
		var on = !(this.dh && this.dh.enabled);
		return callDomainLog(on ? '1' : '0').then(function () {
			return self.refreshDomainHits();
		}).catch(function (e) {
			ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
		});
	},

	handleAppUrlImport: function (ev) {
		var self = this;
		var url = (document.getElementById('cb-app-url') || {}).value || '';
		var name = (document.getElementById('cb-app-urlname') || {}).value || '';
		if (!url.trim()) return;
		if (!name.trim()) {
			ui.addNotification(null, E('p', {}, _('Give the app a name first')), 'warning');
			return;
		}
		var btn = ev.currentTarget;
		btn.disabled = true;
		return callFeedAdd(name.trim(), url.trim(), '', 'app', 'other').then(function (res) {
			if (res && res.success === false) throw new Error(res.error || _('Failed'));
			document.getElementById('cb-app-url').value = '';
			document.getElementById('cb-app-urlname').value = '';
			return self.refreshAppStats();
		}).catch(function (e) {
			ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
		}).finally(function () { btn.disabled = false; });
	},

	loadSigs: function (name) {
		var self = this;
		var sel = document.getElementById('cb-sig-app');
		if (sel && !sel.dataset.filled) {
			sel.appendChild(E('option', { 'value': '' }, _('Pick an app')));
			(this.apps || []).forEach(function (a) {
				sel.appendChild(E('option', { 'value': a.name }, a.name));
			});
			sel.dataset.filled = '1';
			if (name) sel.value = name;
		}
		if (!name) return;
		return callSigList(name).then(function (res) {
			self.sigs = (res && res.sigs) || [];
			self.sigApp = name;
			self.renderSigs();
		}).catch(common.fail);
	},

	renderSigs: function () {
		var tbody = document.getElementById('cb-sig-tbody');
		if (!tbody) return;
		var self = this;
		while (tbody.firstChild) tbody.removeChild(tbody.firstChild);
		var cnt = document.getElementById('cb-sig-count');
		if (cnt) cnt.textContent = (this.sigs || []).length + ' ' + _('signatures');
		if (!(this.sigs || []).length) {
			tbody.appendChild(E('tr', {}, E('td', { 'colspan': 5, 'class': 'cb-empty' }, _('None'))));
			return;
		}
		this.sigs.forEach(function (sg) {
			tbody.appendChild(E('tr', {}, [
				E('td', { 'class': 'cb-mono' }, sg.proto || '-'),
				E('td', { 'class': 'cb-mono' }, sg.dport || '-'),
				E('td', { 'class': 'cb-mono' }, sg.host || '-'),
				E('td', { 'class': 'cb-mono', 'style': 'font-size:.72rem' }, sg.dict || '-'),
				E('td', { 'style': 'text-align:right' },
					E('button', { 'class': 'cb-btn cb-btn-danger', 'style': 'padding:.05rem .5rem',
						'click': function () {
							callSigDel(self.sigApp, sg.idx).then(function () {
								return self.loadSigs(self.sigApp);
							});
						} }, _('Delete')))
			]));
		});
	},

	handleAppImport: function (ev) {
		var self = this;
		var ta = document.getElementById('cb-app-import');
		if (!ta || !ta.value.trim()) { if (ta) ta.focus(); return; }
		var btn = ev.currentTarget;
		btn.disabled = true;
		return callAppImport(ta.value).then(function (res) {
			if (res && res.success === false) throw new Error(res.error || _('Failed'));
			ta.value = '';
			ui.addNotification(null, E('p', {},
				_('Imported') + ' ' + (res.added || 0) + ' · ' + _('total') + ' ' + (res.total || 0)), 'info');
			return self.refreshAppStats();
		}).catch(function (e) {
			ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
		}).finally(function () { btn.disabled = false; });
	},

	handleAppReset: function (ev) {
		var self = this;
		if (!confirm(_('Reset the traffic counters?'))) return;
		var btn = ev.currentTarget;
		btn.disabled = true;
		return callAppReset('yes').then(function () { return self.refreshAppStats(); })
			.catch(common.fail)
			.finally(function () { btn.disabled = false; });
	},

	refreshTrend: function () {
		var self = this;
		return callTrend().then(function (res) {
			self.trend = res || {};
			self.renderTrend();
		}).catch(common.fail);
	},

	renderTrend: function () {
		var box = document.getElementById('cb-trend');
		if (!box) return;
		while (box.firstChild) box.removeChild(box.firstChild);
		var h = (this.trend && this.trend.hourly) || [];
		if (!h.length) return;
		var max = 1;
		h.forEach(function (p) { if (p.fail > max) max = p.fail; });
		h.forEach(function (p) {
			var pct = Math.max(2, Math.round((p.fail / max) * 100));
			box.appendChild(E('div', {
				'class': 'cb-bar' + (p.fail ? ' has' : ''),
				'style': 'height:' + pct + '%',
				'title': (24 - p.ago) + 'h ago · ' + p.fail + ' ' + _('failures') + ' / ' + p.ok + ' ' + _('ok')
			}));
		});
	},

	handlePanic: function (on, ev) {
		var self = this;
		var btn = ev.currentTarget;
		btn.disabled = true;
		return callPanic(on ? '1' : '0').then(function (res) {
			if (res && res.success === false) throw new Error(res.error || _('Failed'));
			ui.addNotification(null, E('p', {}, on
				? _('Locked down') + ' · ' + (res.blocked || 0) + ' ' + _('devices')
				: _('Lockdown released')), 'info');
			return Promise.all([ self.refreshDash(), self.refresh() ]);
		}).catch(function (e) {
			ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
		}).finally(function () { btn.disabled = false; });
	},

	refreshIpv6: function () {
		var self = this;
		return callIpv6Get().then(function (res) {
			self.ipv6 = res || { enabled: false, wan_ip6: '' };
			self.renderIpv6();
		}).catch(function () {});
	},

	renderIpv6: function () {
		var box = document.getElementById('cb-ipv6-body');
		if (!box) return;
		var self = this;
		var d = this.ipv6 || { enabled: false, wan_ip6: '' };
		var on = !!d.enabled;
		var dot = document.getElementById('cb-ipv6-dot');
		if (dot) dot.style.background = on ? 'var(--success)' : 'var(--muted)';
		box.innerHTML = '';
		box.appendChild(E('div', { 'style': 'display:flex;align-items:center;justify-content:space-between;gap:1rem;flex-wrap:wrap' }, [
			E('div', {}, [
				E('div', { 'style': 'font-weight:600;color:' + (on ? 'var(--success)' : 'var(--muted)') },
					on ? ('已开启' + (d.wan_ip6 ? ' · WAN: ' + d.wan_ip6 : '（获取前缀中…）')) : '已关闭（纯 IPv4 模式）'),
				E('div', { 'class': 'cb-card-hint', 'style': 'margin-top:.3rem' },
					'一键开关 WAN IPv6 与内网 DHCPv6 / RA；开启前自动确保 WAN 转发策略为 REJECT，防止内网设备裸露公网。')
			]),
			E('div', { 'class': 'cb-actions' }, [
				on
					? E('button', { 'class': 'cb-btn',
						'click': function (ev) { self.handleIpv6(false, ev); } }, '关闭 IPv6')
					: E('button', { 'class': 'cb-btn cb-btn-primary',
						'click': function (ev) { self.handleIpv6(true, ev); } }, '开启 IPv6')
			])
		]));
	},

	handleIpv6: function (on, ev) {
		var self = this;
		var btn = ev.currentTarget;
		btn.disabled = true;
		return callIpv6Set(on ? '1' : '0').then(function (res) {
			if (res && res.success === false) throw new Error(res.error || _('Failed'));
			ui.addNotification(null, E('p', {}, on
				? 'IPv6 已开启（正在向运营商获取前缀…）'
				: 'IPv6 已彻底关闭'), 'info');
			window.setTimeout(function () { self.refreshIpv6(); }, 2500);
			return self.refreshIpv6();
		}).catch(function (e) {
			ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
		}).finally(function () { btn.disabled = false; });
	},

	handleAccept: function (dev, ev) {
		var self = this;
		var btn = ev.currentTarget;
		btn.disabled = true;
		return callKnownAdd(dev.mac).then(function (res) {
			if (res && res.success === false) throw new Error(res.error || _('Failed'));
			ui.addNotification(null, E('p', {}, _('Device accepted')), 'info');
			return self.refresh();
		}).catch(function (e) {
			ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
		}).finally(function () { btn.disabled = false; });
	},

	handleTrust: function (dev, ev) {
		var self = this;
		var btn = ev.currentTarget;
		btn.disabled = true;
		var call = dev.trusted ? callWlDel : callWlAdd;
		return call(dev.mac).then(function (res) {
			if (res && res.success === false) throw new Error(res.error || _('Failed'));
			return self.refresh();
		}).catch(function (e) {
			ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
		}).finally(function () { btn.disabled = false; });
	},

	handleExport: function (ev) {
		var btn = ev.currentTarget; btn.disabled = true;
		return callExportFile().then(function (res) {
			// 应用库有 2MB,ubus 一次传不完:后端写到 /www 下,这里交给浏览器
			if (!res || res.success === false) throw new Error((res && res.error) || _('Failed'));
			var d = new Date();
			var p = function (n) { return (n < 10 ? '0' : '') + n; };
			var name = 'languard-backup-' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate())
				+ '-' + p(d.getHours()) + p(d.getMinutes()) + '.json';
			var a = document.createElement('a');
			a.href = (res.url || '/languard-backup.json') + '?t=' + Date.now();
			a.download = name;
			document.body.appendChild(a); a.click();
			document.body.removeChild(a);
			ui.addNotification(null, E('p', {},
				_('Saved') + ' ' + name + ' (' + Math.round((res.size || 0) / 1024) + ' KB, '
				+ (res.sections || 0) + ' ' + _('sections') + ')'), 'info');
		}).catch(function (e) {
			ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
		}).finally(function () { btn.disabled = false; });
	},

	handleImportFile: function (ev) {
		var self = this;
		var f = ev.target.files && ev.target.files[0];
		if (!f) return;
		if (!confirm(_('Replace all lists and rules with this backup?'))) return;
		fetch('/cgi-bin/lg-upload?name=languard-backup.json', { method: 'POST', body: f })
			.then(function (r) { if (!r.ok) throw new Error('upload failed'); return callImportFile('languard-backup.json'); })
			.then(function (res) {
				if (res && res.success === false) throw new Error(res.error || _('Failed'));
				ui.addNotification(null, E('p', {},
					_('Restored') + ' ' + (res.imported || 0) + ' ' + _('sections')), 'info');
				return Promise.all([ self.refresh(), self.refreshIps(), self.refreshDash() ]);
			})
			.catch(function (e) {
				ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
			});
	},

	handleImport: function (ev) {
		var self = this;
		var ta = document.getElementById('cb-backup-text');
		var payload = ta ? ta.value.trim() : '';
		if (!payload) { ui.addNotification(null, E('p', {}, _('Paste a backup first')), 'warning'); return; }
		if (!confirm(_('Replace all lists and rules with this backup?'))) return;
		var btn = ev.currentTarget; btn.disabled = true;
		return callImport(payload).then(function (res) {
			if (res && res.success === false) throw new Error(res.error || _('Failed'));
			ui.addNotification(null, E('p', {}, _('Restored') + ' ' + (res.imported || 0) + ' ' + _('sections')), 'info');
			return Promise.all([ self.refresh(), self.refreshIps(), self.refreshDash() ]);
		}).catch(function (e) {
			ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
		}).finally(function () { btn.disabled = false; });
	},

	handlePortPreset: function (ev) {
		var self = this;
		var mac = (document.getElementById('cb-port-mac') || {}).value || '';
		var preset = (document.getElementById('cb-port-preset') || {}).value || 'iot';
		if (!mac) { ui.addNotification(null, E('p', {}, _('Pick a device')), 'warning'); return; }
		var btn = ev.currentTarget; btn.disabled = true;
		return callPortTemplate(mac, preset).then(function (res) {
			if (res && res.success === false) throw new Error(res.error || _('Failed'));
			ui.addNotification(null, E('p', {}, _('Added') + ' ' + (res.added || 0) + ' ' + _('rules')), 'info');
			return self.refreshPorts();
		}).catch(function (e) {
			ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
		}).finally(function () { btn.disabled = false; });
	},

	refreshPorts: function () {
		var self = this;
		return callPortList().then(function (res) {
			self.ports = (res && res.rules) || [];
			self.renderPorts();
		}).catch(function () { self.renderPorts(); });
	},

	refreshGroups: function () {
		var self = this;
		return callGroupList().then(function (res) {
			self.groups = (res && res.groups) || [];
			self.renderGroups();
		}).catch(function () { self.renderGroups(); });
	},

	handlePortAdd: function (ev) {
		var self = this;
		var mac = (document.getElementById('cb-port-mac') || {}).value || '';
		var proto = (document.getElementById('cb-port-proto') || {}).value || 'tcp';
		var port = (document.getElementById('cb-port-num') || {}).value || '';
		var note = (document.getElementById('cb-port-note') || {}).value || '';
		if (!mac) { ui.addNotification(null, E('p', {}, _('Pick a device')), 'warning'); return; }
		var btn = ev.currentTarget; btn.disabled = true;
		return callPortAdd(mac, proto, port, note).then(function (res) {
			if (res && res.success === false) throw new Error(res.error || _('Failed'));
			return self.refreshPorts();
		}).catch(function (e) {
			ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
		}).finally(function () { btn.disabled = false; });
	},

	handlePortDel: function (id, ev) {
		var self = this;
		ev.currentTarget.disabled = true;
		return callPortDel(id).then(function () { return self.refreshPorts(); })
			.catch(function (e) { ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error'); });
	},

	renderPorts: function () {
		var tbody = document.getElementById('cb-port-tbody');
		if (!tbody) return;
		while (tbody.firstChild) tbody.removeChild(tbody.firstChild);
		var self = this;

		var sel = document.getElementById('cb-port-mac');
		if (sel) {
			var keep = sel.value;
			while (sel.firstChild) sel.removeChild(sel.firstChild);
			(this.devices || []).forEach(function (d) {
				sel.appendChild(E('option', { 'value': d.mac }, (d.host || d.mac) + (d.ip ? '  ' + d.ip : '')));
			});
			if (keep) sel.value = keep;
		}

		var list = this.ports || [];
		if (!list.length) {
			tbody.appendChild(E('tr', {}, E('td', { 'colspan': 4, 'class': 'cb-empty' },
				_('No port restrictions yet'))));
			return;
		}
		list.forEach(function (r) {
			tbody.appendChild(E('tr', {}, [
				E('td', { 'class': 'cb-u' }, r.host || r.mac),
				E('td', { 'class': 'cb-t' }, r.proto + '/' + r.port),
				E('td', { 'style': 'font-size:.78rem;color:var(--text-muted)' }, r.note || ''),
				E('td', { 'style': 'text-align:right' },
					E('button', { 'class': 'cb-btn cb-btn-danger',
						'click': function (ev) { self.handlePortDel(r.id, ev); } }, _('Delete')))
			]));
		});
	},

	handleGroupAdd: function (ev) {
		var self = this;
		var el = document.getElementById('cb-group-name');
		var name = el ? el.value : '';
		if (!name) return;
		var btn = ev.currentTarget; btn.disabled = true;
		return callGroupAdd(name, '').then(function (res) {
			if (res && res.success === false) throw new Error(res.error || _('Failed'));
			if (el) el.value = '';
			return self.refreshGroups();
		}).catch(function (e) {
			ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
		}).finally(function () { btn.disabled = false; });
	},

	handleGroupDel: function (id, ev) {
		var self = this;
		ev.currentTarget.disabled = true;
		return callGroupDel(id).then(function () { return self.refreshGroups(); })
			.catch(function (e) { ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error'); });
	},

	handleCurfew: function (g, ev) {
		var self = this;
		var btn = ev.currentTarget; btn.disabled = true;
		return callCurfew(g.id, '0').then(function (res) {
			if (res && res.success === false) throw new Error(res.error || _('Failed'));
			ui.addNotification(null, E('p', {} , _('Curfew applied to') + ' ' + (res.blocked || 0) + ' ' + _('devices')), 'info');
			return self.refresh();
		}).catch(function (e) {
			ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
		}).finally(function () { btn.disabled = false; });
	},

	renderGroups: function () {
		var box = document.getElementById('cb-sched-groups');
		if (!box) return;
		while (box.firstChild) box.removeChild(box.firstChild);
		var self = this;
		var list = this.groups || [];
		if (!list.length) {
			box.appendChild(E('div', { 'class': 'cb-empty' }, _('No groups yet')));
			return;
		}
		list.forEach(function (g) {
			var pick = E('select', { 'multiple': 'multiple', 'size': '3',
				'style': 'min-width:16rem;font-size:.78rem;padding:.2rem;border-radius:.3rem;border:1px solid var(--hairline);background:var(--surface-sunken);color:inherit' });
			(self.devices || []).forEach(function (d) {
				var sel = (g.macs || []).indexOf(d.mac) !== -1;
				pick.appendChild(E('option', { 'value': d.mac, 'selected': sel ? 'selected' : null },
					(d.host || d.mac)));
			});
			box.appendChild(E('div', { 'style': 'display:flex;gap:.6rem;align-items:flex-start;flex-wrap:wrap;padding:.5rem 0;border-bottom:1px solid var(--hairline)' }, [
				E('div', { 'style': 'min-width:9rem' }, [
					E('div', { 'class': 'cb-u' }, g.name),
					E('div', { 'class': 'cb-drop' }, (g.count || 0) + ' ' + _('devices'))
				]),
				pick,
				E('div', { 'style': 'display:flex;gap:.35rem' }, [
					E('button', { 'class': 'cb-btn', 'click': function () {
						var macs = [];
						Array.prototype.forEach.call(pick.options, function (o) { if (o.selected) macs.push(o.value); });
						callGroupSet(g.id, macs.join(',')).then(function () { return self.refreshGroups(); })
							.catch(function (e) { ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error'); });
					} }, _('Save')),
					E('button', { 'class': 'cb-btn cb-btn-primary',
						'click': function (ev) { self.handleCurfew(g, ev); } }, _('Curfew')),
					E('button', { 'class': 'cb-btn cb-btn-danger',
						'click': function (ev) { self.handleGroupDel(g.id, ev); } }, _('Delete'))
				])
			]));
		});
	},

	refreshSched: function () {
		var self = this;
		return callSchedList().then(function (res) {
			self.sched = (res && res.rules) || [];
			self.renderSched();
		}).catch(function () { self.renderSched(); });
	},

	handleSchedAdd: function (ev) {
		var self = this;
		var sel = document.getElementById('cb-sched-mac');
		var st = document.getElementById('cb-sched-start');
		var sp = document.getElementById('cb-sched-stop');
		if (!sel || !sel.value) { ui.addNotification(null, E('p', {}, _('Pick a device')), 'warning'); return; }
		var days = [];
		document.querySelectorAll('#cb-sched-days .cb-dchip.on').forEach(function (d) {
			days.push(parseInt(d.getAttribute('data-day'), 10));
		});
		if (!days.length) { ui.addNotification(null, E('p', {}, _('Pick at least one day')), 'warning'); return; }
		if (!st.value || !sp.value) { ui.addNotification(null, E('p', {}, _('Set both times')), 'warning'); return; }
		if (st.value === sp.value) { ui.addNotification(null, E('p', {}, _('Start and end must differ')), 'warning'); return; }

		var btn = ev.currentTarget;
		btn.disabled = true;
		return callSchedAdd(sel.value, days.join(','), st.value, sp.value, sel.options[sel.selectedIndex].text)
			.then(function (res) {
				if (res && res.success === false) throw new Error(res.error || _('Failed'));
				self.sched = (res && res.rules) || [];
				self.renderSched();
				return self.refresh();
			}).catch(function (e) {
				ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
			}).finally(function () { btn.disabled = false; });
	},

	handleSchedDel: function (id, ev) {
		var self = this;
		var btn = ev.currentTarget;
		btn.disabled = true;
		return callSchedDel(id).then(function (res) {
			self.sched = (res && res.rules) || [];
			self.renderSched();
			return self.refresh();
		}).catch(function (e) {
			ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
		});
	},

	handleSchedToggle: function (rule, ev) {
		var self = this;
		return callSchedToggle(rule.id, rule.enabled ? '0' : '1').then(function (res) {
			self.sched = (res && res.rules) || [];
			self.renderSched();
			return self.refresh();
		}).catch(function (e) {
			ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
		});
	},

	renderSched: function () {
		var tbody = document.getElementById('cb-sched-tbody');
		if (!tbody) return;
		while (tbody.firstChild) tbody.removeChild(tbody.firstChild);

		var self = this;
		var names = [_('Sun'), _('Mon'), _('Tue'), _('Wed'), _('Thu'), _('Fri'), _('Sat')];
		var list = this.sched || [];

		// device picker options
		var sel = document.getElementById('cb-sched-mac');
		if (sel) {
			var keep = sel.value;
			while (sel.firstChild) sel.removeChild(sel.firstChild);
			(this.devices || []).slice().sort(function (a, b) {
				return String(a.host || a.ip || '').localeCompare(String(b.host || b.ip || ''));
			}).forEach(function (d) {
				sel.appendChild(E('option', { 'value': d.mac },
					(d.host || d.mac) + (d.ip ? '  ' + d.ip : '')));
			});
			if (keep) sel.value = keep;
		}

		if (!list.length) {
			tbody.appendChild(E('tr', {}, E('td', { 'colspan': 7, 'class': 'cb-empty' },
				_('No schedule rules yet'))));
			return;
		}

		list.forEach(function (r) {
			var dayTxt = (r.days || []).map(function (d) { return names[d] || d; }).join(' ');
			tbody.appendChild(E('tr', {}, [
				E('td', { 'class': 'cb-u' }, r.name || r.mac),
				E('td', { 'style': 'font-size:.8rem' }, dayTxt),
				E('td', { 'class': 'cb-t' }, (r.start || '') + ' - ' + (r.stop || '')),
				E('td', {}, E('span', { 'class': 'cb-res ' + (r.active ? 'cb-sched-on' : 'cb-sched-idle') },
					r.active ? _('blocking now') : (r.enabled ? _('scheduled') : _('disabled')))),
				E('td', { 'style': 'text-align:right;white-space:nowrap' }, [
					E('button', { 'class': 'cb-btn', 'style': 'margin-right:.35rem',
						'click': function (ev) { self.handleSchedToggle(r, ev); } },
						r.enabled ? _('Pause') : _('Resume')),
					E('button', { 'class': 'cb-btn cb-btn-danger',
						'click': function (ev) { self.handleSchedDel(r.id, ev); } }, _('Delete'))
				])
			]));
		});
	},

	// Rebuild the two kernel sets from saved state. This only touches set
	// elements, so it is safe to run while the LAN is busy.
	handleSync: function (ev) {
		var self = this;
		var btn = ev && ev.currentTarget;
		if (btn) btn.disabled = true;
		return callSync().then(function () {
			ui.addNotification(null, E('p', {}, _('Kernel set rebuilt from saved state')), 'info');
			return Promise.all([ self.refreshHealth(), self.refreshDash() ]);
		}).catch(function (e) {
			ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
		}).finally(function () { if (btn) btn.disabled = false; });
	},

	refreshTrafficLive: function (range, day, startAt, endAt) {
		var self = this;
		if (day !== undefined) {
			self.trDay = day || '';
			if (day) {
				self.trRange = 'day';
				self.trStart = '';
				self.trEnd = '';
			}
		}
		if (range === 'custom') {
			self.trRange = 'custom';
			self.trDay = '';
			if (startAt !== undefined) self.trStart = startAt;
			if (endAt !== undefined) self.trEnd = endAt;
		} else if (range && range !== 'day') {
			self.trRange = range;
			self.trDay = '';
			self.trStart = '';
			self.trEnd = '';
		}
		var r = self.trRange || 'today';
		return callTrafficLive(r, self.trDay || '', self.trStart || '', self.trEnd || '').then(function (res) {
			self.trafficData = res || {};
			self.renderTrafficLive();
		}).catch(function () {});
	},

	fmtBps: function (bytesPerSec) {
		var v = Number(bytesPerSec) || 0;
		if (v < 1024) return v.toFixed(0) + ' B/s';
		if (v < 1024 * 1024) return (v / 1024).toFixed(1) + ' KB/s';
		return (v / (1024 * 1024)).toFixed(2) + ' MB/s';
	},

	renderTrafficLive: function () {
		var d = this.trafficData || {};
		var s = d.summary || {};
		var self = this;
		var curRange = self.trRange || 'today';
		var curDay = self.trDay || '';
		var rangeNames = { today: '今日', yesterday: '昨天', this_week: '本周', this_month: '本月', '24h': '近24小时', '7d': '近7天', '30d': '近30天' };
		var shortDt = function (v) { return (v || '').replace(/^\d{4}-/, '').replace('T', ' '); };
		var scopeLabel = curDay ? curDay : (curRange === 'custom'
			? (shortDt(self.trStart) + ' ~ ' + shortDt(self.trEnd))
			: (rangeNames[curRange] || '今日'));

		var scopePill = document.getElementById('lg-tr-scope-pill');
		if (scopePill) scopePill.textContent = scopeLabel;
		var cBtn = document.getElementById('lg-tr-custom-btn');
		if (cBtn) {
			cBtn.classList.toggle('active', curRange === 'custom' && !curDay);
			cBtn.classList.toggle('open', !!self.trCustomOpen);
			var cLbl = cBtn.querySelector('.lg-custom-lbl');
			if (cLbl) cLbl.textContent = (curRange === 'custom' && !curDay) ? scopeLabel : '自定义';
		}
		var pop = document.getElementById('lg-tr-range-pop');
		if (pop) pop.hidden = !self.trCustomOpen;
		document.querySelectorAll('#cb-pane-traffic .lg-tr-rng').forEach(function (b) {
			var rk = b.getAttribute('data-range');
			b.classList.toggle('active', !curDay && rk === curRange);
		});

		var kpiBox = document.getElementById('lg-tr-kpis');
		if (kpiBox) {
			while (kpiBox.firstChild) kpiBox.removeChild(kpiBox.firstChild);
			var ctPct = s.ct_max ? ((s.ct_count || 0) * 100 / s.ct_max).toFixed(1) : '0.0';
			var tot = s.total_bytes || 0;
			var dirPct = tot ? Math.round((s.direct_bytes || 0) * 100 / tot) : 0;
			var prxPct = tot ? (100 - dirPct) : 0;
			var wanTot = (s.wan_rx || 0) + (s.wan_tx || 0);
			var kpi = function (lbl, val, sub, color, tone) {
				return E('div', { 'class': 'lg-kpi', 'data-tone': tone || '' }, [
					E('div', { 'class': 'lg-kpi-label' }, lbl),
					E('div', { 'class': 'lg-kpi-val', 'style': color ? ('color:' + color) : '' }, val),
					E('div', { 'class': 'lg-kpi-sub' }, sub || '')
				]);
			};
			kpiBox.appendChild(E('div', { 'class': 'lg-kpi', 'data-tone': 'emerald' }, [
				E('div', { 'class': 'lg-kpi-label' }, '实时速率'),
				E('div', { 'class': 'lg-kpi-val lg-rate-pair' }, [
					E('span', { 'style': 'color:var(--success)' }, '↓ ' + this.fmtBps(s.dn_bps)),
					E('span', { 'style': 'color:var(--sky)' }, '↑ ' + this.fmtBps(s.up_bps))
				]),
				E('div', { 'class': 'lg-kpi-sub' },
					'直连 ↓' + this.fmtBps(s.direct_dn_bps) + ' ↑' + this.fmtBps(s.direct_up_bps) +
					' · 代理 ↓' + this.fmtBps(s.proxy_dn_bps) + ' ↑' + this.fmtBps(s.proxy_up_bps))
			]));
			kpiBox.appendChild(kpi(scopeLabel + ' 总入站', fmtBytes(s.dn_bytes || 0),
				'直连 ' + fmtBytes(s.direct_dn || 0) + ' · 代理 ' + fmtBytes(s.proxy_dn || 0), 'var(--success)', 'emerald'));
			kpiBox.appendChild(kpi(scopeLabel + ' 总出站', fmtBytes(s.up_bytes || 0),
				'直连 ' + fmtBytes(s.direct_up || 0) + ' · 代理 ' + fmtBytes(s.proxy_up || 0), 'var(--sky)', 'sky'));
			kpiBox.appendChild(kpi(scopeLabel + ' 直连 vs 代理',
				fmtBytes(tot),
				'直连 ' + fmtBytes(s.direct_bytes || 0) + ' (' + dirPct + '%) · 代理 ' + fmtBytes(s.proxy_bytes || 0) + ' (' + prxPct + '%)',
				'var(--accent)', 'amber'));
			kpiBox.appendChild(kpi('WAN 基准 / 连接数',
				fmtBytes(wanTot),
				'↓' + fmtBytes(s.wan_rx || 0) + ' ↑' + fmtBytes(s.wan_tx || 0) + ' · CT ' + (s.ct_count || 0) + ' (' + ctPct + '%)',
				Number(ctPct) > 75 ? 'var(--danger)' : '', Number(ctPct) > 75 ? 'danger' : ''));
		}

		// 图表: 支持 3 种视图 (direct_proxy / in_out / quad)
		var chartMode = self.trChartMode || 'quad';
		var chart = document.getElementById('lg-tr-chart');
		if (chart) {
			while (chart.firstChild) chart.removeChild(chart.firstChild);
			var series = Array.isArray(d.series) ? d.series : [];
			var maxV = 1;
			series.forEach(function (pt) {
				var tot = (pt.du || 0) + (pt.dd || 0) + (pt.pu || 0) + (pt.pd || 0);
				if (tot > maxV) maxV = tot;
			});
			series.forEach(function (pt) {
				var du = pt.du || 0, dd = pt.dd || 0, pu = pt.pu || 0, pd = pt.pd || 0;
				var tot = du + dd + pu + pd;
				var segs = [];
				if (chartMode === 'direct_proxy') {
					var hD = Math.round((du + dd) * 90 / maxV);
					var hP = Math.round((pu + pd) * 90 / maxV);
					if (tot > 0 && hD + hP < 3) hD = 3;
					if (hD > 0) segs.push(E('div', { 'class': 'lg-bar-direct', 'style': 'height:' + hD + 'px' }));
					if (hP > 0) segs.push(E('div', { 'class': 'lg-bar-proxy', 'style': 'height:' + hP + 'px' }));
				} else if (chartMode === 'in_out') {
					var hI = Math.round((dd + pd) * 90 / maxV);
					var hO = Math.round((du + pu) * 90 / maxV);
					if (tot > 0 && hI + hO < 3) hI = 3;
					if (hI > 0) segs.push(E('div', { 'class': 'lg-bar-dd', 'style': 'height:' + hI + 'px' }));
					if (hO > 0) segs.push(E('div', { 'class': 'lg-bar-du', 'style': 'height:' + hO + 'px' }));
				} else {
					var hDD = Math.round(dd * 90 / maxV);
					var hDU = Math.round(du * 90 / maxV);
					var hPD = Math.round(pd * 90 / maxV);
					var hPU = Math.round(pu * 90 / maxV);
					if (tot > 0 && hDD + hDU + hPD + hPU < 3) hDD = 3;
					if (hDD > 0) segs.push(E('div', { 'class': 'lg-bar-dd', 'style': 'height:' + hDD + 'px' }));
					if (hDU > 0) segs.push(E('div', { 'class': 'lg-bar-du', 'style': 'height:' + hDU + 'px' }));
					if (hPD > 0) segs.push(E('div', { 'class': 'lg-bar-pd', 'style': 'height:' + hPD + 'px' }));
					if (hPU > 0) segs.push(E('div', { 'class': 'lg-bar-pu', 'style': 'height:' + hPU + 'px' }));
				}
				var isDayBar = (pt.key && pt.key.length === 10);
				chart.appendChild(E('div', {
					'class': 'lg-bar-col' + (isDayBar ? ' clickable' : '') + (curDay && pt.key === curDay ? ' active' : ''),
					'title': (pt.key || pt.label) + '\n总计: ' + fmtBytes(tot) +
						'\n直连入站: ' + fmtBytes(dd) + '  |  直连出站: ' + fmtBytes(du) +
						'\n代理入站: ' + fmtBytes(pd) + '  |  代理出站: ' + fmtBytes(pu),
					'click': isDayBar ? function () { self.refreshTrafficLive('day', pt.key); } : null
				}, [
					E('div', { 'class': 'lg-bar-stack' }, segs),
					E('div', { 'class': 'lg-bar-lbl' }, pt.label || '')
				]));
			});
		}

		var legend = document.getElementById('lg-tr-legend');
		if (legend) {
			while (legend.firstChild) legend.removeChild(legend.firstChild);
			var items = chartMode === 'direct_proxy' ? [
				[ 'var(--success)', '直连 (入+出)' ], [ 'var(--brand)', '代理 (入+出)' ]
			] : (chartMode === 'in_out' ? [
				[ 'var(--success)', '总入站 ↓' ], [ 'var(--sky)', '总出站 ↑' ]
			] : [
				[ 'var(--success)', '直连入站 ↓' ], [ 'var(--sky)', '直连出站 ↑' ],
				[ 'var(--brand)', '代理入站 ↓' ], [ 'var(--rose)', '代理出站 ↑' ]
			]);
			items.forEach(function (it) {
				legend.appendChild(E('span', {}, [ E('span', { 'class': 'lg-sw', 'style': 'background:' + it[0] }), it[1] ]));
			});
		}

		// 设备流量占比条 + 入站/出站/代理 排行
		var shareBox = document.getElementById('lg-tr-share');
		var allDevs = Array.isArray(d.devices) ? d.devices : [];
		var sumTotal = (s.total_bytes || 0);
		if (!sumTotal) {
			allDevs.forEach(function (x) { sumTotal += (x.total || 0); });
		}
		if (shareBox) {
			while (shareBox.firstChild) shareBox.removeChild(shareBox.firstChild);
			var palette = [ '#10b981', '#f59e0b', '#38bdf8', '#f43f5e', '#a78bfa', '#eab308', '#64748b' ];
			var byTot = allDevs.filter(function (x) { return (x.total || 0) > 0; }).slice()
				.sort(function (a, b) { return (b.total || 0) - (a.total || 0); });
			if (sumTotal > 0 && byTot.length) {
				var top6 = byTot.slice(0, 6);
				var restBytes = 0;
				byTot.slice(6).forEach(function (x) { restBytes += (x.total || 0); });
				var segs = top6.map(function (x, i) {
					return { name: x.name || x.ip, ip: x.ip, bytes: x.total || 0, color: palette[i % 6] };
				});
				if (restBytes > 0) segs.push({ name: '其他设备', ip: '', bytes: restBytes, color: palette[6] });
				shareBox.appendChild(E('div', { 'class': 'lg-share-bar' }, segs.map(function (sg) {
					var pct = (sg.bytes * 100 / sumTotal);
					return E('div', {
						'class': 'lg-share-seg',
						'style': 'width:' + pct.toFixed(2) + '%;background:' + sg.color,
						'title': sg.name + (sg.ip ? ' (' + sg.ip + ')' : '') + ' — ' + fmtBytes(sg.bytes) + ' (' + pct.toFixed(1) + '%)'
					});
				})));
				self.trExpandShare = !!self.trExpandShare;
				var legSegs = self.trExpandShare ? byTot.map(function (x, i) {
					return { name: x.name || x.ip, ip: x.ip, bytes: x.total || 0, color: i < 6 ? palette[i] : palette[6] };
				}) : segs;
				shareBox.appendChild(E('div', { 'class': 'lg-share-legend' }, legSegs.map(function (sg) {
					var pct = (sg.bytes * 100 / sumTotal).toFixed(1);
					return E('span', {}, [
						E('span', { 'class': 'lg-sw', 'style': 'background:' + sg.color }),
						sg.name + ' ' + pct + '% (' + fmtBytes(sg.bytes) + ')'
					]);
				}).concat(byTot.length > 6 ? [
					E('button', {
						'class': 'cb-btn lg-top-toggle',
						'style': 'margin-left:0',
						'click': function () { self.trExpandShare = !self.trExpandShare; self.renderTrafficLive(); }
					}, self.trExpandShare ? '收起图例' : ('展开全部 (' + byTot.length + ')'))
				] : [])));

				self.trExpandTop = self.trExpandTop || {};
				var mkTopList = function (title, field, color) {
					var denom = 0;
					var ranked = allDevs.filter(function (x) { return (x[field] || 0) > 0; }).slice()
						.sort(function (a, b) { return (b[field] || 0) - (a[field] || 0); });
					ranked.forEach(function (x) { denom += (x[field] || 0); });
					var expanded = !!self.trExpandTop[field];
					var shown = expanded ? ranked : ranked.slice(0, 5);
					var headChildren = [
						E('span', {}, title + (denom > 0 ? (' · ' + fmtBytes(denom)) : ''))
					];
					if (ranked.length > 5) {
						headChildren.push(E('button', {
							'class': 'cb-btn lg-top-toggle',
							'click': function () {
								self.trExpandTop[field] = !self.trExpandTop[field];
								self.renderTrafficLive();
							}
						}, expanded ? '收起' : ('展开全部 (' + ranked.length + ')')));
					}
					return E('div', { 'class': 'lg-top-col' }, [
						E('div', { 'class': 'lg-top-title' }, headChildren)
					].concat(shown.length ? shown.map(function (x, i) {
						var v = x[field] || 0;
						var pct = denom > 0 ? (v * 100 / denom) : 0;
						var rankCls = 'lg-rank' + (i === 0 ? ' lg-rank-1' : (i === 1 ? ' lg-rank-2' : (i === 2 ? ' lg-rank-3' : '')));
						return E('div', { 'class': 'lg-top-item' }, [
							E('div', { 'class': 'lg-top-meta' }, [
								E('span', { 'class': rankCls }, String(i + 1)),
								E('span', { 'class': 'lg-top-name', 'title': (x.name || x.ip) + ' (' + x.ip + ')' }, x.name || x.ip),
								E('span', { 'class': 'lg-top-ip' }, x.ip),
								E('span', { 'class': 'lg-top-val' }, fmtBytes(v) + ' · ' + pct.toFixed(1) + '%')
							]),
							E('div', { 'class': 'lg-top-track' }, [
								E('div', { 'class': 'lg-top-fill', 'style': 'width:' + pct.toFixed(1) + '%;background:' + color })
							])
						]);
					}) : [ E('div', { 'style': 'font-size:.72rem;color:var(--text-subtle)' }, '该时段无数据') ]));
				};
				shareBox.appendChild(E('div', { 'class': 'lg-top-grid' }, [
					mkTopList('入站排行 ↓', 'dn', 'var(--success)'),
					mkTopList('出站排行 ↑', 'up', 'var(--sky)'),
					mkTopList('代理流量排行', 'proxy', 'var(--brand)')
				]));
			} else {
				shareBox.appendChild(E('div', { 'class': 'cb-empty' }, '暂无设备流量占比数据'));
			}
		}

		// 每日总流量汇总表
		var dailyBody = document.getElementById('lg-tr-daily-tbody');
		if (dailyBody) {
			while (dailyBody.firstChild) dailyBody.removeChild(dailyBody.firstChild);
			var drows = Array.isArray(d.daily) ? d.daily : [];
			if (!drows.length) {
				dailyBody.appendChild(E('tr', {}, E('td', { 'colspan': 9, 'class': 'cb-empty' }, '暂无每日记录')));
			} else {
				drows.forEach(function (dr) {
					var active = (curDay === dr.day) || (!curDay && curRange === 'today' && dr === drows[0]);
					dailyBody.appendChild(E('tr', {
						'class': 'lg-day-row' + (active ? ' active' : ''),
						'title': '点击查看 ' + dr.day + ' 当天各设备流量',
						'click': function () { self.refreshTrafficLive('day', dr.day); }
					}, [
						E('td', { 'style': 'font-weight:650;white-space:nowrap' }, dr.day),
						E('td', { 'style': 'text-align:right;font-variant-numeric:tabular-nums', 'class': 'lg-dir-in' }, fmtBytes(dr.dd || 0)),
						E('td', { 'style': 'text-align:right;font-variant-numeric:tabular-nums', 'class': 'lg-dir-out' }, fmtBytes(dr.du || 0)),
						E('td', { 'style': 'text-align:right;font-variant-numeric:tabular-nums', 'class': 'lg-prx-in' }, fmtBytes(dr.pd || 0)),
						E('td', { 'style': 'text-align:right;font-variant-numeric:tabular-nums', 'class': 'lg-prx-out' }, fmtBytes(dr.pu || 0)),
						E('td', { 'style': 'text-align:right;font-variant-numeric:tabular-nums;font-weight:600' }, fmtBytes(dr.dn || 0)),
						E('td', { 'style': 'text-align:right;font-variant-numeric:tabular-nums;font-weight:600' }, fmtBytes(dr.up || 0)),
						E('td', { 'style': 'text-align:right;font-variant-numeric:tabular-nums;font-weight:700' }, fmtBytes(dr.total || 0)),
						E('td', { 'style': 'text-align:right;font-variant-numeric:tabular-nums;opacity:.72;font-size:.72rem' },
							'↓' + fmtBytes(dr.wan_rx || 0) + ' ↑' + fmtBytes(dr.wan_tx || 0))
					]));
				});
			}
		}

		// 更新设备表标题提示
		var devHead = document.getElementById('lg-tr-dev-scope');
		if (devHead) {
			devHead.textContent = '当前查看：' + scopeLabel + '（点击任意设备行展开逐日明细）';
		}

		// 各设备 4 维明细表
		var tbody = document.getElementById('lg-tr-tbody');
		if (!tbody) return;
		while (tbody.firstChild) tbody.removeChild(tbody.firstChild);
		var q = (self.trFilter || '').trim().toLowerCase();
		var sortBy = self.trSort || 'total';
		var sortDir = self.trSortDir || 'desc';
		var list = (Array.isArray(d.devices) ? d.devices : []).slice();
		if (q) {
			list = list.filter(function (x) {
				return ((x.ip || '') + ' ' + (x.name || '') + ' ' + (x.mac || '')).toLowerCase().indexOf(q) >= 0;
			});
		}
		var sortVal = function (x) {
			if (sortBy === 'device') return (x.name || x.ip || '').toLowerCase();
			if (sortBy === 'speed') return (x.up_bps || 0) + (x.dn_bps || 0);
			if (sortBy === 'direct') return x.direct || 0;
			if (sortBy === 'proxy') return x.proxy || 0;
			if (sortBy === 'up') return x.up || 0;
			if (sortBy === 'dn') return x.dn || 0;
			if (sortBy === 'conns') return x.conns || 0;
			return x.total || 0;
		};
		list.sort(function (a, b) {
			var va = sortVal(a), vb = sortVal(b);
			var cmp = (typeof va === 'string') ? va.localeCompare(vb) : (va - vb);
			return sortDir === 'asc' ? cmp : -cmp;
		});
		// 同步表头排序箭头与下拉框
		document.querySelectorAll('#cb-pane-traffic .lg-th-sort').forEach(function (th) {
			var key = th.getAttribute('data-sort');
			var on = (key === sortBy);
			th.classList.toggle('active', on);
			var base = th.getAttribute('data-label') || th.textContent;
			th.textContent = base + (on ? (sortDir === 'asc' ? ' ▲' : ' ▼') : '');
		});
		var sSel = document.getElementById('lg-tr-sort');
		if (sSel && sSel.value !== sortBy) {
			var hasOpt = false;
			for (var oi = 0; oi < sSel.options.length; oi++) if (sSel.options[oi].value === sortBy) hasOpt = true;
			if (hasOpt) sSel.value = sortBy;
		}

		if (!list.length) {
			tbody.appendChild(E('tr', {}, E('td', { 'colspan': 7, 'class': 'cb-empty' }, '暂无设备流量数据')));
			return;
		}

		var dayNames = [ '一', '二', '三', '四', '五', '六', '日' ];
		list.forEach(function (dev) {
			var du = dev.direct_up || 0, dd = dev.direct_dn || 0;
			var pu = dev.proxy_up || 0, pd = dev.proxy_dn || 0;
			var tot = du + dd + pu + pd;
			var isExp = (self.trExpandIp === dev.ip);

			var badges = [];
			if (dev.blocked) badges.push(E('span', { 'class': 'cb-badge cb-badge-blocked', 'style': 'margin-left:.3rem' }, '已封禁'));
			if (dev.ct_capped) badges.push(E('span', { 'class': 'cb-badge cb-badge-bad', 'style': 'margin-left:.3rem' }, '连接受限'));
			if (dev.rule) {
				var rt = [];
				if (dev.rule.down_mbps > 0) rt.push('↓' + dev.rule.down_mbps + 'M');
				if (dev.rule.up_mbps > 0) rt.push('↑' + dev.rule.up_mbps + 'M');
				if (dev.rule.ct_limit > 0) rt.push('CT≤' + dev.rule.ct_limit);
				if (dev.rule.start && dev.rule.stop) rt.push(dev.rule.start + '-' + dev.rule.stop);
				if (rt.length) {
					badges.push(E('span', {
						'class': 'cb-badge ' + (dev.rule.active ? 'cb-badge-group' : 'cb-badge-plain'),
						'style': 'margin-left:.3rem'
					}, rt.join(' ')));
				}
			}

			var connText = String(dev.conns || 0);
			if (dev.ct_limit > 0) connText += ' / ' + dev.ct_limit;
			var devSharePct = sumTotal > 0 ? (tot * 100 / sumTotal) : 0;

			tbody.appendChild(E('tr', { 'class': 'lg-day-row' + (isExp ? ' active' : '') }, [
				E('td', {
					'click': function () {
						self.trExpandIp = isExp ? null : dev.ip;
						self.renderTrafficLive();
					}
				}, [
					E('div', { 'style': 'display:flex;align-items:center;flex-wrap:wrap;gap:.2rem' }, [
						E('span', { 'style': 'opacity:.6;font-size:.7rem' }, isExp ? '▼' : '▶'),
						E('strong', {}, dev.name || dev.ip),
						badges
					]),
					E('div', { 'class': 'cb-sub', 'style': 'font-size:.7rem;opacity:.7;padding-left:.9rem' },
						dev.ip + (dev.mac ? (' · ' + dev.mac) : ''))
				]),
				E('td', {}, [
					E('div', { 'class': 'lg-spd lg-dir-in' }, '↓ ' + self.fmtBps(dev.dn_bps)),
					E('div', { 'class': 'lg-spd lg-dir-out' }, '↑ ' + self.fmtBps(dev.up_bps))
				]),
				E('td', { 'style': 'text-align:right;font-variant-numeric:tabular-nums' }, [
					E('div', { 'class': 'lg-spd lg-dir-in' }, '↓ ' + fmtBytes(dd)),
					E('div', { 'class': 'lg-spd lg-dir-out' }, '↑ ' + fmtBytes(du))
				]),
				E('td', { 'style': 'text-align:right;font-variant-numeric:tabular-nums' }, [
					E('div', { 'class': 'lg-spd lg-prx-in' }, '↓ ' + fmtBytes(pd)),
					E('div', { 'class': 'lg-spd lg-prx-out' }, '↑ ' + fmtBytes(pu))
				]),
				E('td', { 'style': 'text-align:right;font-variant-numeric:tabular-nums' }, [
					E('div', { 'style': 'font-weight:700' }, fmtBytes(tot) + (sumTotal > 0 ? (' · ' + devSharePct.toFixed(1) + '%') : '')),
					E('div', { 'style': 'font-size:.68rem;opacity:.7' },
						'↓' + fmtBytes(dd + pd) + ' ↑' + fmtBytes(du + pu)),
					E('div', { 'class': 'lg-pct-bar' }, [
						E('div', { 'class': 'lg-top-fill', 'style': 'width:' + devSharePct.toFixed(1) + '%;background:var(--accent,#ffb35c)' })
					])
				]),
				E('td', { 'style': 'text-align:right;font-variant-numeric:tabular-nums;' + (dev.ct_capped ? 'color:var(--danger,#ef6b6b);font-weight:700' : '') },
					connText),
				E('td', { 'style': 'text-align:right;white-space:nowrap' }, [
					E('button', {
						'class': 'cb-btn',
						'style': 'font-size:.72rem;padding:.18rem .48rem;margin-right:.3rem',
						'click': function (ev) {
							ev.stopPropagation();
							self.trEditIp = (self.trEditIp === dev.ip) ? null : dev.ip;
							self.renderTrafficLive();
						}
					}, '限速/保护'),
					dev.mac ? E('button', {
						'class': 'cb-btn',
						'style': 'font-size:.72rem;padding:.18rem .48rem;margin-right:.3rem',
						'click': function (ev) {
							ev.stopPropagation();
							self.handleRename(dev);
						}
					}, '改名') : '',
					dev.mac ? E('button', {
						'class': 'cb-btn ' + (dev.blocked ? 'cb-btn-ok' : 'cb-btn-danger'),
						'style': 'font-size:.72rem;padding:.18rem .48rem',
						'click': function (ev) {
							ev.stopPropagation();
							ev.currentTarget.disabled = true;
							var p = dev.blocked ? callUnblock(dev.mac) : callBlock(dev.mac, dev.name || '', dev.ip);
							p.then(function () { return self.refreshTrafficLive(); })
								.catch(function (e) { ui.addNotification(null, E('p', {}, e.message || '操作失败'), 'error'); });
						}
					}, dev.blocked ? '解封' : '封禁') : ''
				])
			]));

			// 展开: 该设备逐日流量明细
			if (isExp) {
				var dlist = Array.isArray(dev.days) ? dev.days : [];
				tbody.appendChild(E('tr', {}, E('td', { 'colspan': 7, 'style': 'padding:.35rem .65rem;background:var(--hover-faint)' },
					E('div', {}, [
						E('div', { 'style': 'font-size:.74rem;font-weight:650;margin-bottom:.25rem' },
							(dev.name || dev.ip) + ' (' + dev.ip + ') — 每日流量明细'),
						dlist.length ? E('table', { 'class': 'lg-sub-tbl' }, [
							E('thead', {}, E('tr', {}, [
								E('th', { 'style': 'text-align:left' }, '日期'),
								E('th', { 'style': 'text-align:right' }, '直连入站 ↓'),
								E('th', { 'style': 'text-align:right' }, '直连出站 ↑'),
								E('th', { 'style': 'text-align:right' }, '代理入站 ↓'),
								E('th', { 'style': 'text-align:right' }, '代理出站 ↑'),
								E('th', { 'style': 'text-align:right' }, '总入站 ↓'),
								E('th', { 'style': 'text-align:right' }, '总出站 ↑'),
								E('th', { 'style': 'text-align:right' }, '合计')
							])),
							E('tbody', {}, dlist.map(function (xd) {
								return E('tr', {}, [
									E('td', { 'style': 'font-weight:600' }, xd.day),
									E('td', { 'style': 'text-align:right', 'class': 'lg-dir-in' }, fmtBytes(xd.dd || 0)),
									E('td', { 'style': 'text-align:right', 'class': 'lg-dir-out' }, fmtBytes(xd.du || 0)),
									E('td', { 'style': 'text-align:right', 'class': 'lg-prx-in' }, fmtBytes(xd.pd || 0)),
									E('td', { 'style': 'text-align:right', 'class': 'lg-prx-out' }, fmtBytes(xd.pu || 0)),
									E('td', { 'style': 'text-align:right' }, fmtBytes(xd.dn || 0)),
									E('td', { 'style': 'text-align:right' }, fmtBytes(xd.up || 0)),
									E('td', { 'style': 'text-align:right;font-weight:700' }, fmtBytes(xd.total || 0))
								]);
							}))
						]) : E('div', { 'style': 'font-size:.72rem;opacity:.68' }, '暂无历史日数据')
					])
				)));
			}

			if (self.trEditIp === dev.ip) {
				var r0 = dev.rule || {};
				var selDays = {};
				(r0.days || []).forEach(function (n) { selDays[String(n)] = true; });
				var upIn = E('input', { 'type': 'number', 'min': '0', 'step': '1', 'style': 'width:76px', 'value': String(r0.up_mbps || 0) });
				var dnIn = E('input', { 'type': 'number', 'min': '0', 'step': '1', 'style': 'width:76px', 'value': String(r0.down_mbps || 0) });
				var ctIn = E('input', { 'type': 'number', 'min': '0', 'step': '100', 'style': 'width:90px', 'value': String(r0.ct_limit || 0) });
				var stIn = E('input', { 'type': 'text', 'placeholder': '19:00', 'style': 'width:70px', 'value': r0.start || '' });
				var edIn = E('input', { 'type': 'text', 'placeholder': '23:30', 'style': 'width:70px', 'value': r0.stop || '' });
				var enChk = E('input', { 'type': 'checkbox', 'checked': r0.enabled !== false ? 'checked' : null });
				var dayBtns = dayNames.map(function (dn, i) {
					var id = String(i + 1);
					return E('button', {
						'class': 'lg-day-btn' + (selDays[id] ? ' on' : ''),
						'click': function (ev) {
							ev.preventDefault();
							selDays[id] = !selDays[id];
							ev.currentTarget.classList.toggle('on', !!selDays[id]);
						}
					}, dn);
				});
				tbody.appendChild(E('tr', {}, E('td', { 'colspan': 7, 'style': 'padding:.35rem .5rem' },
					E('div', { 'class': 'lg-edit-box' }, [
						E('div', { 'class': 'lg-edit-field' }, [ E('span', {}, '上行限速 (Mbps, 0不限)'), upIn ]),
						E('div', { 'class': 'lg-edit-field' }, [ E('span', {}, '下行限速 (Mbps, 0不限)'), dnIn ]),
						E('div', { 'class': 'lg-edit-field' }, [ E('span', {}, '连接数上限 (0不限)'), ctIn ]),
						E('div', { 'class': 'lg-edit-field' }, [ E('span', {}, '开始时间'), stIn ]),
						E('div', { 'class': 'lg-edit-field' }, [ E('span', {}, '结束时间'), edIn ]),
						E('div', { 'class': 'lg-edit-field' }, [ E('span', {}, '星期 (留空=每天)'), E('div', { 'style': 'display:flex;gap:.2rem' }, dayBtns) ]),
						E('label', { 'style': 'display:flex;align-items:center;gap:.3rem;font-size:.76rem;padding-bottom:.25rem' }, [ enChk, '启用' ]),
						E('button', {
							'class': 'cb-btn cb-btn-primary',
							'click': function (ev) {
								ev.currentTarget.disabled = true;
								var ds = Object.keys(selDays).filter(function (k) { return selDays[k]; }).join(',');
								callLimitSet(dev.ip, dev.mac || '', upIn.value, dnIn.value, ctIn.value,
									ds, stIn.value.trim(), edIn.value.trim(), enChk.checked ? '1' : '0', dev.name || '')
									.then(function () {
										self.trEditIp = null;
										ui.addNotification(null, E('p', {}, '已保存 ' + dev.ip + ' 限速/保护策略'), 'info');
										return self.refreshTrafficLive();
									}).catch(function (e) {
										ui.addNotification(null, E('p', {}, e.message || '保存失败'), 'error');
									});
							}
						}, '保存'),
						dev.rule ? E('button', {
							'class': 'cb-btn cb-btn-danger',
							'click': function (ev) {
								ev.currentTarget.disabled = true;
								callLimitDel(dev.ip).then(function () {
									self.trEditIp = null;
									return self.refreshTrafficLive();
								});
							}
						}, '清除规则') : '',
						E('button', {
							'class': 'cb-btn',
							'click': function () { self.trEditIp = null; self.renderTrafficLive(); }
						}, '取消')
					])
				)));
			}
		});
	},

	refreshSysHealth: function () {
		var self = this;
		return callSysHealth().then(function (res) {
			self.sysHealth = res || {};
			self.renderSysHealth();
		}).catch(function () {});
	},

	renderSysHealth: function () {
		var box = document.getElementById('lg-sysh-body');
		if (!box) return;
		while (box.firstChild) box.removeChild(box.firstChild);
		var h = this.sysHealth || {};
		var ct = h.conntrack || {}, mem = h.memory || {}, sysm = h.system || {};
		var upH = Math.floor((sysm.uptime_s || 0) / 3600);
		var upD = Math.floor(upH / 24);
		var upStr = (upD > 0 ? (upD + '天 ') : '') + (upH % 24) + '小时';

		var kpi = function (lbl, val, sub, color) {
			return E('div', { 'class': 'lg-kpi' }, [
				E('div', { 'class': 'lg-kpi-label' }, lbl),
				E('div', { 'class': 'lg-kpi-val', 'style': color ? ('color:' + color) : '' }, val),
				E('div', { 'class': 'lg-kpi-sub' }, sub || '')
			]);
		};
		box.appendChild(E('div', { 'class': 'lg-kpi-grid' }, [
			kpi('Conntrack 连接表', (ct.count || 0) + ' / ' + (ct.max || 0),
				'占用 ' + (ct.pct || 0) + '% · drop ' + (ct.drop || 0) + ' · early ' + (ct.early_drop || 0),
				(ct.pct || 0) > 75 ? 'var(--danger,#ef6b6b)' : ''),
			kpi('内存占用 (2GB)', Math.round((mem.used_kb || 0) / 1024) + ' / ' + Math.round((mem.total_kb || 0) / 1024) + ' MB',
				'可用 ' + Math.round((mem.avail_kb || 0) / 1024) + ' MB (' + (mem.pct || 0) + '%)',
				(mem.pct || 0) > 85 ? 'var(--danger,#ef6b6b)' : ''),
			kpi('系统负载 / 运行时间', (sysm.load1 || '0') + ' / ' + (sysm.load5 || '0'), '已运行 ' + upStr),
			kpi('OOM 记录', String(sysm.oom_count || 0),
				(sysm.oom_count || 0) > 0 ? '历史记录（见 dmesg）' : '无异常内存杀进程',
				(sysm.oom_count || 0) > 0 ? 'var(--warning,#f0b35e)' : 'var(--success,#3ecf8e)')
		]));

		var svcs = Array.isArray(h.services) ? h.services : [];
		if (svcs.length) {
			box.appendChild(E('div', { 'class': 'lg-svc-grid' }, svcs.map(function (s) {
				return E('span', { 'class': 'lg-svc-pill ' + (s.ok ? 'ok' : 'bad') }, [
					E('span', {}, s.ok ? '●' : '○'),
					E('span', {}, s.label),
					E('span', { 'style': 'opacity:.7;font-size:.68rem' }, s.ok ? '' : '已停止')
				]);
			})));
		}

		var qos = h.qos || {};
		var renderQosTbl = function (title, rows) {
			rows = Array.isArray(rows) ? rows : [];
			if (!rows.length) return '';
			return E('div', { 'style': 'margin-top:.65rem' }, [
				E('div', { 'style': 'font-size:.76rem;font-weight:650;margin-bottom:.3rem;opacity:.85' }, title),
				E('div', { 'class': 'cb-tablewrap' }, E('table', { 'class': 'cb-table' }, [
					E('thead', {}, E('tr', {}, [
						E('th', {}, '档位'),
						E('th', { 'style': 'text-align:right' }, '已发流量'),
						E('th', { 'style': 'text-align:right' }, '包数'),
						E('th', { 'style': 'text-align:right' }, '丢包'),
						E('th', { 'style': 'text-align:right' }, '平均延迟'),
						E('th', { 'style': 'text-align:right' }, '峰值延迟')
					])),
					E('tbody', {}, rows.map(function (r) {
						return E('tr', {}, [
							E('td', {}, r.id + ' · ' + r.label),
							E('td', { 'style': 'text-align:right;font-variant-numeric:tabular-nums' }, fmtBytes(r.bytes || 0)),
							E('td', { 'style': 'text-align:right;font-variant-numeric:tabular-nums' }, String(r.pkts || 0)),
							E('td', { 'style': 'text-align:right;font-variant-numeric:tabular-nums;' + ((r.drops || 0) > 0 ? 'color:var(--warning,#f0b35e)' : '') }, String(r.drops || 0)),
							E('td', { 'style': 'text-align:right;font-variant-numeric:tabular-nums' }, r.av_delay || '-'),
							E('td', { 'style': 'text-align:right;font-variant-numeric:tabular-nums' }, r.pk_delay || '-')
						]);
					}))
				]))
			]);
		};
		box.appendChild(renderQosTbl('QoSmate 上行队列 (pppoe-wan · 只读)', qos.up));
		box.appendChild(renderQosTbl('QoSmate 下行队列 (ifb-pppoe-wan · 只读)', qos.down));
	},

	handleStunCheck: function (ev) {
		var self = this;
		var btn = ev.currentTarget;
		var out = document.getElementById('lg-stun-out');
		btn.disabled = true;
		if (out) { while (out.firstChild) out.removeChild(out.firstChild); out.appendChild(E('div', { 'class': 'cb-drop' }, '正在探测国内外 6 个 STUN 节点...')); }
		return callStunCheck().then(function (r) {
			if (!out) return;
			while (out.firstChild) out.removeChild(out.firstChild);
			if (!r || !r.success) {
				out.appendChild(E('div', { 'class': 'cb-hint' }, (r && r.error) || 'STUN 检测失败'));
				return;
			}
			out.appendChild(E('div', { 'style': 'margin:.4rem 0;display:flex;gap:.5rem;align-items:center' }, [
				E('span', { 'class': 'cb-res ' + (r.fullcone ? 'cb-health-ok' : 'cb-health-bad') },
					r.fullcone ? ('Fullcone / EIM 一致 (' + (r.unique_ports || 0) + ' 个外部端口)') : (r.verdict || '异常')),
				E('span', { 'class': 'cb-drop' }, '本地端口 :' + (r.local_port || '-') + '（路由器 WAN 直测；LAN 3478/3479/19302 已绕过 Honk）')
			]));
			var rows = Array.isArray(r.results) ? r.results : [];
			out.appendChild(E('div', { 'class': 'cb-tablewrap' }, E('table', { 'class': 'cb-table' }, [
				E('thead', {}, E('tr', {}, [
					E('th', {}, 'STUN 服务器'), E('th', {}, '区域'), E('th', {}, '映射公网地址'), E('th', {}, '状态')
				])),
				E('tbody', {}, rows.map(function (x) {
					return E('tr', {}, [
						E('td', { 'style': 'font-family:var(--font-mono,monospace);font-size:.76rem' }, x.server),
						E('td', {}, x.region),
						E('td', { 'style': 'font-family:var(--font-mono,monospace);font-size:.76rem' }, x.mapped || '-'),
						E('td', { 'style': x.ok ? 'color:var(--success,#3ecf8e)' : 'color:var(--danger,#ef6b6b)' }, x.ok ? 'OK' : (x.error || '超时'))
					]);
				}))
			])));
		}).catch(function (e) {
			if (out) { while (out.firstChild) out.removeChild(out.firstChild); out.appendChild(E('div', { 'class': 'cb-hint' }, e.message || '检测失败')); }
		}).finally(function () { btn.disabled = false; });
	},

	refreshHealth: function () {
		var self = this;
		self.refreshSysHealth();
		return callSelfCheck().then(function (res) {
			self.health = res || {};
			self.renderHealth();
		}).catch(function (e) {
			self.health = { ok: false, checks: [], error: e && e.message };
			self.renderHealth();
		});
	},

	renderHealth: function () {
		var box = document.getElementById('cb-health-body');
		if (!box) return;
		while (box.firstChild) box.removeChild(box.firstChild);

		var h = this.health || {};
		var names = {
			watcher: _('Service process'),
			logread: _('Log stream'),
			rulesfile: _('Generated rules'),
			nftset: _('Kernel IP set'),
			nfthook: _('Firewall rules'),
			geodb: _('Region database'),
			state: _('State storage'),
			autoprot: _('Automatic protection'),
			appstats: _('Traffic counters'),
			luci_realip: _('LuCI client address')
		};

		var head = document.getElementById('cb-health-head');
		if (head) {
			while (head.firstChild) head.removeChild(head.firstChild);
			head.appendChild(E('span', {
				'class': 'cb-res ' + (h.ok ? 'cb-health-ok' : 'cb-health-bad')
			}, h.ok ? _('all checks passed') : _('attention needed')));
			if (h.error) head.appendChild(E('span', { 'class': 'cb-drop' }, h.error));
		}

		var list = h.checks || [];
		if (!list.length) {
			box.appendChild(E('div', { 'class': 'cb-empty' }, _('No results yet')));
			return;
		}

		var self = this;
		// 每一项都对应后端 methods.fix 里的一条恢复动作
		var FIXABLE = { nftset: 1, rulesfile: 1, nfthook: 1,
		                watcher: 1, appstats: 1, logread: 1, luci_realip: 1 };

		list.forEach(function (c) {
			var bad = !c.ok;
			var extra = [];
			if (bad && c.hint) extra.push(E('span', { 'class': 'cb-hint' }, c.hint));
			if (bad && FIXABLE[c.id]) {
				extra.push(E('span', { 'class': 'cb-hint' },
					E('button', {
						'class': 'cb-btn cb-btn-primary',
						'style': 'font-size:.75rem;padding:.1rem .55rem',
						'click': function (ev) { self.handleFix(ev, c.id); }
					}, _('Fix now'))));
			}
			box.appendChild(E('div', { 'class': 'cb-check' + (bad ? ' bad' : '') }, [
				E('span', { 'class': 'cb-mark ' + (bad ? 'bad' : 'ok') }, bad ? '\u2715' : '\u2713'),
				E('span', { 'class': 'cb-name' }, names[c.id] || c.id),
				E('span', { 'class': 'cb-val' }, c.detail || '')
			].concat(extra)));
		});
	},

	refreshLogs: function () {
		var self = this;
		// 封禁记录和登录记录合成一条时间线:它们回答的是同一类问题
		var audit = callBlockAudit('100').then(function (r) {
			return ((r && r.events) || []).map(function (e) {
				var ts = Math.round(new Date(String(e.ts).replace(' ', 'T')).getTime() / 1000) || 0;
				var t = ts ? fmtTime(ts) : String(e.ts || '');
				return { ts: ts, kind: e.kind === 'panic' ? 'panic' : e.kind,
				         result: e.kind === 'unblock' ? 'closed' : 'failure',
				         ip: e.ip && e.ip !== '-' ? e.ip : '',
				         user: e.mac && e.mac !== '-' ? e.mac : '',
				         detail: (e.note || '') };
			});
		}).catch(function () { return []; });
		return Promise.all([ callLogList('5000'), audit ]).then(function (both) {
			var res = both[0];
			var merged = ((res && res.entries) || []).concat(both[1]);
			merged.sort(function (a, b) { return (b.ts || 0) - (a.ts || 0); });
			res = { entries: merged };
			var next = (res && res.entries) || [];
			var prev = self.logs || [];
			// Only touch the DOM when the head changed, so the flash animation
			// on new rows is not restarted by every poll.
			var head = function (a) {
				return a.length ? [ a[0].ts, a[0].ip, a[0].kind, a[0].result ].join('|') : '';
			};
			if (head(prev) === head(next) && prev.length === next.length) {
				return;
			}
			// remember which entries are new so they can be highlighted
			var prevKeys = {};
			prev.forEach(function (e) { prevKeys[e.ts + '|' + e.ip + '|' + e.kind + '|' + e.result] = 1; });
			self.newKeys = {};
			next.forEach(function (e) {
				var k = e.ts + '|' + e.ip + '|' + e.kind + '|' + e.result;
				if (!prevKeys[k]) self.newKeys[k] = 1;
			});
			self.logs = next;
			self.renderLogs();
		}).catch(common.fail);
	},

	handleFix: function (ev, id) {
		var self = this;
		var btn = ev.currentTarget;
		btn.disabled = true;
		return callFix(id).then(function (r) {
			var what = (r && r.action) || 'done';
			ui.addNotification(null, E('p', {}, _('Repair started') + ': ' + what), 'info');
			window.setTimeout(function () { self.refreshHealth(); }, 2500);
			window.setTimeout(function () { self.refreshHealth(); }, 8000);
		}).catch(function (e) {
			ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
		}).finally(function () { btn.disabled = false; });
	},

	handleLogClear: function (ev) {
		var self = this;
		if (!confirm(_('Clear the login log?'))) return;
		var btn = ev.currentTarget;
		btn.disabled = true;
		return callLogClear().then(function () {
			self.logs = [];
			self.newKeys = {};
			self.renderLogs();
			ui.addNotification(null, E('p', {}, _('Log cleared')), 'info');
		}).catch(function (e) {
			ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
		}).finally(function () {
			btn.disabled = false;
		});
	},

	logDayLabel: function (ts) {
		var d = new Date(ts * 1000);
		var now = new Date();
		var same = function (a, b) {
			return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth()
				&& a.getDate() === b.getDate();
		};
		var y = new Date(now.getTime() - 86400000);
		function p(x) { return (x < 10 ? '0' : '') + x; }
		if (same(d, now)) return { label: _('Today'), key: 'today' };
		if (same(d, y)) return { label: _('Yesterday'), key: 'yday' };
		return { label: d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()),
		         key: 'd' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) };
	},

	logResultClass: function (r) {
		if (r === 'success') return 'r-ok';
		if (r === 'failure') return 'r-fail';
		return 'r-end';
	},

	// ssh_password / ssh_user -> SSH, web / web_auth -> LuCI
	logSource: function (kind) {
		if (!kind) return null;
		if (kind.indexOf('ssh') === 0) return { label: 'SSH', cls: 'cb-src-ssh' };
		if (kind.indexOf('web') === 0) return { label: 'LuCI', cls: 'cb-src-web' };
		return null;
	},

	// only auth=... details carry a method
	logAuth: function (detail) {
		var m = (detail || '').match(/^auth=(\w+)$/);
		return m ? m[1] : null;
	},

	// Flip a folded group (log entries by IP, policy IPs by source).
	// Member rows carry data-grp=<key> in the same tbody as the header.
	toggleGrp: function (store, key, hdr) {
		var open = !store[key];
		store[key] = open;
		var arrow = hdr.querySelector('.cb-grp-arrow');
		if (arrow) arrow.textContent = open ? '▾' : '▸';
		var tbody = hdr.parentNode;
		if (!tbody) return;
		var kids = tbody.children;
		for (var i = 0; i < kids.length; i++)
			if (kids[i].getAttribute('data-grp') === key)
				kids[i].style.display = open ? '' : 'none';
	},

	renderLogs: function () {
		var tbody = document.getElementById('cb-log-tbody');
		if (!tbody) return;
		while (tbody.firstChild) tbody.removeChild(tbody.firstChild);

		var self = this;
		var all = this.logs || [];
		var q = (this.logQuery || '').toLowerCase().trim();
		var kindF = this.logKind || 'all';
		var resF = this.logResult || 'all';
		var newKeys = this.newKeys || {};

		var list = all.filter(function (e) {
			if (kindF !== 'all') {
				if (kindF === 'ssh') { if (String(e.kind).indexOf('ssh') !== 0) return false; }
				else if (kindF === 'web') { if (String(e.kind).indexOf('web') !== 0) return false; }
				else if (e.kind !== kindF) return false;
			}
			if (resF === 'ok' && e.result !== 'success') return false;
			if (resF === 'fail' && e.result !== 'failure') return false;
			if (resF === 'end' && e.result !== 'disconnect') return false;
			if (q) {
				var hay = [ e.ip, e.user, e.detail, e.host ].join(' ').toLowerCase();
				if (hay.indexOf(q) === -1) return false;
			}
			return true;
		});

		if (!list.length) {
			tbody.appendChild(E('tr', {}, E('td', { 'colspan': 7, 'class': 'cb-empty' },
				all.length ? _('No entries match the filter') : _('No activity recorded yet'))));
		}

		// One entry row; shared by the flat and the folded rendering below.
		var entryRow = function (e) {
			var resLabel = e.result === 'success' ? 'success'
				: (e.result === 'failure' ? 'failure' : 'closed');
			var resBadge = E('span', { 'class': 'cb-res cb-res-' +
				(e.result === 'success' ? 'ok' : (e.result === 'failure' ? 'fail' : 'end')) }, resLabel);

			var src = self.logSource(e.kind);
			var srcBadge = src
				? E('span', { 'class': 'cb-res ' + src.cls }, src.label)
				: E('span', { 'class': 'cb-drop' }, '-');

			var auth = self.logAuth(e.detail);
			var authBadge = auth
				? E('span', { 'class': 'cb-auth cb-auth-' + auth }, auth)
				: E('span', { 'class': 'cb-auth cb-auth-na' }, 'n/a');

			// the auth method is its own column now; drop it from the detail text
			var reason = String(e.detail || '').replace(/^auth=\w+\s*/, '').trim();

			var cc = e.geo ? (String(e.geo).split('|')[4] || '').trim() : '';
			var geoCell = e.geo
				? E('span', { 'class': 'cb-geo', 'title': fmtGeo(e.geo) }, cc || '?')
				: '';

			var key = e.ts + '|' + e.ip + '|' + e.kind + '|' + e.result;
			var cls = self.logResultClass(e.result) + (newKeys[key] ? ' cb-new' : '');

			return E('tr', { 'class': cls }, [
				E('td', { 'class': 'cb-t' }, (function () {
					// the day separator already carries the date; on a phone the
					// column only needs the clock
					var ft = fmtTime(e.ts), sp = ft.indexOf(' ');
					if (sp < 0) return ft;
					return [ E('span', { 'class': 'cb-date' }, ft.slice(0, sp)), ' ', ft.slice(sp + 1) ];
				})()),
				E('td', {}, resBadge),
				E('td', {}, srcBadge),
				E('td', { 'class': 'cb-hide-sm' }, authBadge),
				E('td', { 'class': 'cb-ip' }, [
					e.ip || '-',
					e.host ? E('span', { 'class': 'cb-drop' }, ' ' + e.host) : ''
				]),
				E('td', { 'class': 'cb-u cb-hide-sm' }, e.user || '-'),
				E('td', { 'class': 'cb-detail' }, reason || geoCell
					? [ geoCell, geoCell && reason ? ' ' : '', reason ]
					: '')
			]);
		};

		if (this.logFold === false) {
			var lastDay = null;
			list.forEach(function (e) {
				var day = self.logDayLabel(e.ts);
				if (day.key !== lastDay) {
					lastDay = day.key;
					tbody.appendChild(E('tr', { 'class': 'cb-day' }, E('td', { 'colspan': 7 },
						day.key === 'today' || day.key === 'yday'
							? E('span', {}, E('em', {}, day.label), ' ', fmtTime(e.ts).split(' ')[0])
							: day.label)));
				}
				tbody.appendChild(entryRow(e));
			});
		} else {
			// Folded by source IP: an address with several entries collapses
			// into one summary row at its newest entry's position; singletons
			// and address-less entries stay ordinary rows in place.
			this.logOpen = this.logOpen || {};
			var byIp = {};
			list.forEach(function (e) {
				if (e.ip) (byIp[e.ip] = byIp[e.ip] || []).push(e);
			});
			var emitted = {};
			list.forEach(function (e) {
				var entries = e.ip ? byIp[e.ip] : null;
				if (!entries || entries.length === 1) { tbody.appendChild(entryRow(e)); return; }
				if (emitted[e.ip]) return;
				emitted[e.ip] = 1;
				var open = !!self.logOpen[e.ip];
				var latest = entries[0];
				var tally = {};
				entries.forEach(function (x) { tally[x.result] = (tally[x.result] || 0) + 1; });
				var resParts = [];
				[ 'failure', 'success', 'disconnect' ].forEach(function (r) {
					if (!tally[r]) return;
					if (resParts.length) resParts.push(' ');
					resParts.push(E('span', { 'class': 'cb-res cb-res-' +
						(r === 'success' ? 'ok' : (r === 'failure' ? 'fail' : 'end')) },
						(r === 'disconnect' ? 'closed' : r) + ' ×' + tally[r]));
				});
				var users = {};
				entries.forEach(function (x) { if (x.user) users[x.user] = 1; });
				var userNames = Object.keys(users);
				var src0 = self.logSource(latest.kind);
				var reason0 = String(latest.detail || '').replace(/^auth=\w+\s*/, '').trim();
				tbody.appendChild(E('tr', { 'class': 'cb-grp-hdr',
					'click': function (ev) { self.toggleGrp(self.logOpen, e.ip, ev.currentTarget); } }, [
					E('td', { 'class': 'cb-t' }, fmtTime(latest.ts)),
					E('td', {}, resParts),
					E('td', {}, src0
						? E('span', { 'class': 'cb-res ' + src0.cls }, src0.label)
						: E('span', { 'class': 'cb-drop' }, '-')),
					E('td', { 'class': 'cb-hide-sm' }, E('span', { 'class': 'cb-drop' }, '-')),
					E('td', { 'class': 'cb-ip' }, [
						E('span', { 'class': 'cb-grp-arrow' }, open ? '▾' : '▸'), ' ',
						e.ip, ' ',
						E('span', { 'class': 'cb-grp-n' }, '×' + entries.length)
					]),
					E('td', { 'class': 'cb-u cb-hide-sm' },
						userNames.length === 1 ? userNames[0]
							: (userNames.length ? userNames.length + ' ' + _('users') : '-')),
					E('td', { 'class': 'cb-detail' },
						reason0.length > 60 ? reason0.slice(0, 60) + '…' : reason0)
				]));
				entries.forEach(function (x) {
					var tr = entryRow(x);
					tr.setAttribute('data-grp', e.ip);
					if (!open) tr.style.display = 'none';
					tbody.appendChild(tr);
				});
			});
		}

		var cnt = document.getElementById('cb-log-count');
		if (cnt) cnt.textContent = list.length + ' / ' + all.length + ' ' + _('entries');
	},

	refreshAuto: function () {
		var self = this;
		return callAutoGet().then(function (res) {
			self.auto = res || {};
			self.renderAuto();
		}).catch(common.fail);
	},

	handleAutoToggle: function (ev) {
		var self = this;
		var on = ev.target.checked;
		return callAutoSet(on, this.auto.threshold, this.auto.window, this.auto.ttl)
			.then(function (res) {
				self.auto = res || self.auto;
				ui.addNotification(null, E('p', {},
					on ? _('Automatic blocking enabled') : _('Automatic blocking disabled')), 'info');
			}).catch(function (e) {
				ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
			});
	},

	handleAutoSave: function (ev) {
		var self = this;
		var t = document.getElementById('cb-auto-threshold');
		var w = document.getElementById('cb-auto-window');
		var l = document.getElementById('cb-auto-ttl');
		function trig(key) {
			var el = document.getElementById('cb-trig-' + key);
			return el && el.checked ? '1' : '0';
		}
		var btn = ev.currentTarget;
		btn.disabled = true;
		return callAutoSet(
				self.auto.enabled ? '1' : '0',
				t ? t.value : '', w ? w.value : '', l ? l.value : '',
				trig('ssh_password'), trig('ssh_user'), trig('web_auth'))
			.then(function (res) {
				if (res && res.success === false) throw new Error(res.error || _('Failed'));
				self.auto = res || self.auto;
				self.renderAuto();
				ui.addNotification(null, E('p', {}, _('Settings saved')), 'info');
			}).catch(function (e) {
				ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
			}).finally(function () {
				btn.disabled = false;
			});
	},

	handleScanNow: function (ev) {
		var self = this;
		var btn = ev.currentTarget;
		btn.disabled = true;
		return callScan().then(function (res) {
			var banned = (res && res.banned) || [];
			ui.addNotification(null, E('p', {}, banned.length
				? _('Blocked') + ' ' + banned.length + ': ' + banned.join(', ')
				: _('No new offenders')), 'info');
			return self.refreshIps();
		}).catch(function (e) {
			ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
		}).finally(function () {
			btn.disabled = false;
		});
	},

	refreshWg: function () {
		var self = this;
		return callWgGet().then(function (res) {
			if (!res || res.success === false)
				throw new Error((res && res.error) || _('Failed'));
			self.wg = res;
			self.paintWg();
		}).catch(function (e) {
			var box = document.getElementById('cb-wg-server');
			if (box) {
				while (box.firstChild) box.removeChild(box.firstChild);
				box.appendChild(E('div', { 'class': 'cb-empty' }, e.message || _('Failed')));
			}
			return common.fail(e);
		});
	},

	paintWg: function () {
		var data = this.wg || {};
		var server = document.getElementById('cb-wg-server');
		var peersBox = document.getElementById('cb-wg-peers');
		if (!server || !peersBox) return;
		while (server.firstChild) server.removeChild(server.firstChild);
		while (peersBox.firstChild) peersBox.removeChild(peersBox.firstChild);

		var self = this;
		var listening = !!data.listening;
		var running = !!data.service_running;
		var busy = !!this._wgSvcBusy;
		var endpoint = (data.endpoint_host || '') + (data.listen_port ? ':' + data.listen_port : '');
		var shortKey = function (key) {
			key = key || '';
			return key.length > 22 ? key.slice(0, 12) + '…' + key.slice(-6) : key;
		};
		var detail = function (label, value, title) {
			return E('div', { 'class': 'cb-wg-detail' }, [
				E('span', { 'class': 'cb-wg-detail-label' }, label),
				E('span', { 'class': 'cb-wg-detail-value cb-mono', 'title': title || value || '' }, value || '-')
			]);
		};
		var svcBtn = function (label, action, disabled) {
			return E('button', {
				'class': 'cb-btn',
				'disabled': disabled ? 'disabled' : null,
				'click': function (ev) { self.handleWgService(action, ev); }
			}, label);
		};

		server.appendChild(E('div', { 'class': 'cb-wg-server-main' }, [
			E('span', { 'class': 'cb-wg-status ' + (listening ? 'on' : 'off') }, [
				E('span', { 'class': 'cb-wg-dot' }),
				!running ? _('Stopped') : (listening ? _('Listening') : _('Not listening'))
			]),
			E('span', { 'class': 'cb-wg-endpoint cb-mono' }, endpoint)
		]));
		server.appendChild(E('div', { 'class': 'cb-wg-details' }, [
			detail(_('Tunnel address'), (data.addresses || []).join(', ')),
			detail(_('Server public key'), shortKey(data.server_public_key), data.server_public_key),
			detail(_('Devices'), String((data.peers || []).length)),
			detail(_('Version'), data.version)
		]));
		server.appendChild(E('div', { 'class': 'cb-wg-controls' }, [
			svcBtn(_('Start'), 'start', busy || running),
			svcBtn(_('Stop'), 'stop', busy || !running),
			svcBtn(_('Restart'), 'restart', busy),
			E('span', { 'class': 'cb-wg-controls-spacer' }),
			E('label', { 'class': 'cb-switch' }, [
				E('input', {
					'type': 'checkbox',
					'checked': data.enabled ? 'checked' : null,
					'disabled': busy ? 'disabled' : null,
					'change': function (ev) { self.handleWgAuto(ev); }
				}),
				E('span', { 'class': 'cb-track' }),
				E('span', {}, _('Start on boot'))
			])
		]));
		if (!running) {
			server.appendChild(E('div', { 'class': 'cb-wg-note' },
				_('The wg-home service is stopped — the tunnel is down. Configuration changes are still saved and take effect when it starts.')));
		} else if (!listening) {
			server.appendChild(E('div', { 'class': 'cb-wg-note' },
				_('The service is running but not listening on its UDP port. Check the wg-home service logs.')));
		}

		// 配置表单只在首次加载和保存成功后同步:轮询每 5 秒重画状态区,
		// 绝不能顺手把用户正在编辑的表单覆盖掉
		if (!this._wgCfgSync) this.paintWgConfig(data);

		var peers = data.peers || [];
		if (!peers.length) {
			peersBox.appendChild(E('div', { 'class': 'cb-empty' }, _('No devices yet')));
			return;
		}

		var grid = E('div', { 'class': 'cb-wg-grid' });
		peers.forEach(function (peer) {
			grid.appendChild(E('div', { 'class': 'cb-wg-peer' }, [
				E('div', { 'class': 'cb-wg-peer-head' }, [
					E('span', { 'class': 'cb-wg-peer-name' }, peer.name || _('Unnamed device')),
					E('button', {
						'class': 'cb-btn cb-btn-danger',
						'click': function (ev) { self.handleWgDel(peer, ev); }
					}, _('Delete'))
				]),
				E('div', { 'class': 'cb-wg-peer-ip cb-mono' }, peer.tunnel_ip || '-'),
				E('div', { 'class': 'cb-wg-peer-meta cb-mono', 'title': peer.public_key || '' },
					_('Public key') + ' ' + shortKey(peer.public_key)),
				E('div', { 'class': 'cb-wg-peer-meta cb-mono' },
					_('Allowed IPs') + ' ' + (peer.allowed_ips || []).join(', ')),
				E('div', { 'class': 'cb-wg-peer-actions' }, [
					E('button', {
						'class': 'cb-btn',
						'click': function (ev) { self.handleWgRename(peer, ev); }
					}, _('Rename')),
					E('button', {
						'class': 'cb-btn',
						'click': function (ev) { self.handleWgPeerIps(peer, ev); }
					}, _('Allowed IPs'))
				])
			]));
		});
		peersBox.appendChild(grid);
	},

	paintWgConfig: function (data) {
		var port = document.getElementById('cb-wg-cfg-port');
		var addr = document.getElementById('cb-wg-cfg-addr');
		var mtu = document.getElementById('cb-wg-cfg-mtu');
		var pub = document.getElementById('cb-wg-cfg-pubkey');
		if (!port || !addr || !mtu || !pub) return;
		var addrVal = (data.addresses || [])[0] || '';
		port.value = data.listen_port != null ? String(data.listen_port) : '';
		addr.value = addrVal;
		mtu.value = data.mtu != null ? String(data.mtu) : '';
		pub.textContent = data.server_public_key || '-';
		// 保存时的 diff 基准:提交只发改过的字段,过期表单不会覆盖新状态
		this._wgCfgBase = {
			listen_port: data.listen_port != null ? data.listen_port : null,
			address: addrVal,
			mtu: data.mtu != null ? data.mtu : null
		};
		this._wgCfgSync = true;
	},

	handleWgAdd: function (ev) {
		var self = this;
		var input = document.getElementById('cb-wg-name');
		var name = input ? input.value : '';
		var btn = ev.currentTarget;
		btn.disabled = true;
		return callWgAdd(name).then(function (res) {
			if (!res || res.success === false)
				throw new Error((res && res.error) || _('Failed'));
			if (input) input.value = '';
			var result = document.getElementById('cb-wg-result');
			var conf = document.getElementById('cb-wg-conf');
			if (result) result.style.display = '';
			if (conf) conf.textContent = res.config || '';
			self.renderWgQr(res.config || '');
			ui.addNotification(null, E('p', {}, _('WireGuard device added') + ' ' + (res.name || '')), 'info');
			return self.refreshWg();
		}).catch(function (e) {
			ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
		}).finally(function () {
			btn.disabled = false;
		});
	},

	handleWgDel: function (peer, ev) {
		var self = this;
		var label = peer.name || peer.tunnel_ip || _('this device');
		if (!confirm(_('Remove the WireGuard device') + ' ' + label + '?'))
			return;
		var btn = ev.currentTarget;
		btn.disabled = true;
		return callWgDel(peer.public_key).then(function (res) {
			if (!res || res.success === false)
				throw new Error((res && res.error) || _('Failed'));
			ui.addNotification(null, E('p', {}, _('WireGuard device removed') + ' ' + label), 'info');
			return self.refreshWg();
		}).catch(function (e) {
			ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
			btn.disabled = false;
		});
	},

	handleWgService: function (action, ev) {
		var self = this;
		if (action === 'stop' && !confirm(_('Stop the WireGuard service? Every device loses tunnel access until it is started again.')))
			return;
		// start/stop 在服务端要轮询监听状态才返回,这段时间按钮全禁用,
		// 免得连点叠出互相打架的动作
		this._wgSvcBusy = true;
		this.paintWg();
		return callWgService(action).then(function (res) {
			if (!res || res.success === false)
				throw new Error((res && res.error) || _('Failed'));
			ui.addNotification(null, E('p', {}, _('WireGuard service') + ': ' + action), 'info');
		}).catch(function (e) {
			ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
		}).finally(function () {
			self._wgSvcBusy = false;
			return self.refreshWg();
		});
	},

	handleWgAuto: function (ev) {
		var self = this;
		var box = ev.currentTarget;
		var action = box.checked ? 'enable' : 'disable';
		box.disabled = true;
		return callWgService(action).then(function (res) {
			if (!res || res.success === false)
				throw new Error((res && res.error) || _('Failed'));
			ui.addNotification(null, E('p', {}, action === 'enable'
				? _('WireGuard will start on boot')
				: _('WireGuard will not start on boot')), 'info');
		}).catch(function (e) {
			ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
		}).finally(function () {
			// 无论成败都按服务端真实状态重画,开关不会停在假位置上
			return self.refreshWg();
		});
	},

	handleWgSet: function (ev) {
		var self = this;
		var base = this._wgCfgBase || {};
		var portEl = document.getElementById('cb-wg-cfg-port');
		var addrEl = document.getElementById('cb-wg-cfg-addr');
		var mtuEl = document.getElementById('cb-wg-cfg-mtu');
		if (!portEl || !addrEl || !mtuEl) return;
		// 只提交改过的字段:整表提交会让一份打开很久的表单把期间别处
		// 改过的值(比如刚加的设备占的端口)悄悄盖回去
		var args = [undefined, undefined, undefined];
		var port = portEl.value.trim();
		var addr = addrEl.value.trim();
		var mtu = mtuEl.value.trim();
		if (port !== '' && Number(port) !== base.listen_port) args[0] = Number(port);
		if (addr !== '' && addr !== base.address) args[1] = addr;
		if (mtu === '' && base.mtu != null) args[2] = '';
		else if (mtu !== '' && Number(mtu) !== base.mtu) args[2] = Number(mtu);
		if (args[0] === undefined && args[1] === undefined && args[2] === undefined) {
			ui.addNotification(null, E('p', {}, _('Nothing changed')), 'info');
			return;
		}
		var btn = ev.currentTarget;
		btn.disabled = true;
		return callWgSet(args[0], args[1], args[2]).then(function (res) {
			if (!res || res.success === false)
				throw new Error((res && res.error) || _('Failed'));
			self._wgCfgSync = false;
			ui.addNotification(null, E('p', {}, _('WireGuard configuration saved')), 'info');
			return self.refreshWg();
		}).catch(function (e) {
			ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
		}).finally(function () {
			btn.disabled = false;
		});
	},

	handleWgRename: function (peer, ev) {
		var self = this;
		var name = prompt(_('Device name'), peer.name || '');
		if (name === null) return;
		return callWgRename(peer.public_key, name).then(function (res) {
			if (!res || res.success === false)
				throw new Error((res && res.error) || _('Failed'));
			ui.addNotification(null, E('p', {}, _('WireGuard device renamed')), 'info');
			return self.refreshWg();
		}).catch(function (e) {
			ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
		});
	},

	handleWgPeerIps: function (peer, ev) {
		var self = this;
		var val = prompt(_('Allowed IPs, comma-separated'), (peer.allowed_ips || []).join(', '));
		if (val === null) return;
		if (!val.trim()) {
			ui.addNotification(null, E('p', {}, _('Allowed IPs must not be empty')), 'error');
			return;
		}
		return callWgPeerIps(peer.public_key, val).then(function (res) {
			if (!res || res.success === false)
				throw new Error((res && res.error) || _('Failed'));
			ui.addNotification(null, E('p', {}, _('Allowed IPs updated') + ' ' + (peer.name || peer.tunnel_ip || '')), 'info');
			return self.refreshWg();
		}).catch(function (e) {
			ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
		});
	},

	handleWgKeygen: function (ev) {
		var self = this;
		if (!confirm(_('Regenerate the WireGuard server key? ALL existing client configurations will stop working immediately — every device must be set up again with a new configuration.')))
			return;
		var btn = ev.currentTarget;
		btn.disabled = true;
		return callWgKeygen().then(function (res) {
			if (!res || res.success === false)
				throw new Error((res && res.error) || _('Failed'));
			self._wgCfgSync = false;
			ui.addNotification(null, E('p', {}, _('Server key regenerated — re-issue every client configuration')), 'info');
			return self.refreshWg();
		}).catch(function (e) {
			ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
		}).finally(function () {
			btn.disabled = false;
		});
	},

	loadWgQr: function () {
		if (window.qrcode) return Promise.resolve();
		if (this._wgQrPromise) return this._wgQrPromise;
		var src = '/luci-static/resources/languard/qrcode.js';
		if (window.L && typeof L.resource === 'function')
			src = L.resource('languard/qrcode.js');
		this._wgQrPromise = new Promise(function (resolve, reject) {
			var script = document.createElement('script');
			script.src = src;
			script.onload = function () { resolve(); };
			script.onerror = function () { reject(new Error('QR library failed to load')); };
			document.head.appendChild(script);
		});
		return this._wgQrPromise;
	},

	renderWgQr: function (text) {
		var box = document.getElementById('cb-wg-qr');
		if (!box) return;
		while (box.firstChild) box.removeChild(box.firstChild);
		if (!text) return;
		this.loadWgQr().then(function () {
			try {
				if (window.qrcode.stringToBytesFuncs && window.qrcode.stringToBytesFuncs['UTF-8'])
					window.qrcode.stringToBytes = window.qrcode.stringToBytesFuncs['UTF-8'];
				var qr = window.qrcode(0, 'M');
				qr.addData(text);
				qr.make();
				box.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 8, scalable: true });
			} catch (e) {
				box.textContent = _('QR code unavailable');
			}
		}).catch(function () {
			box.textContent = _('QR code unavailable');
		});
	},

	renderAuto: function () {
		var box = document.getElementById('cb-auto-body');
		if (!box) return;
		while (box.firstChild) box.removeChild(box.firstChild);

		var a = this.auto || {};
		var self = this;
		var on = !!a.enabled;

		box.appendChild(E('label', { 'class': 'cb-switch' }, [
			E('input', {
				'type': 'checkbox',
				'checked': on ? 'checked' : null,
				'change': function (ev) { self.handleAutoToggle(ev); }
			}),
			E('span', { 'class': 'cb-track' }),
			E('span', {}, on ? _('Protection on') : _('Protection off'))
		]));

		var kinds = [
			{ key: 'ssh_password', label: _('SSH password failure'), code: 'Bad password / Max auth tries' },
			{ key: 'ssh_user',     label: _('SSH unknown user'),     code: 'nonexistent user' },
			{ key: 'web_auth',     label: _('LuCI login failure'),   code: 'failed login' }
		];
		var chips = E('div', { 'class': 'cb-triggers', 'id': 'cb-trigger-group' });
		kinds.forEach(function (k) {
			var checked = a[k.key] !== false;
			chips.appendChild(E('label', { 'class': 'cb-chip' + (checked ? ' on' : '') }, [
				E('input', {
					'type': 'checkbox',
					'id': 'cb-trig-' + k.key,
					'checked': checked ? 'checked' : null,
					'change': function (ev) {
						ev.target.parentNode.classList.toggle('on', ev.target.checked);
					}
				}),
				E('span', {}, k.label),
				E('span', { 'class': 'cb-chip-code' }, k.code)
			]));
		});

		box.appendChild(chips);
		box.appendChild(E('div', { 'class': 'cb-fields' }, [
			E('label', { 'class': 'cb-field' }, [
				E('span', {}, _('Trigger after')),
				E('input', { 'type': 'number', 'id': 'cb-auto-threshold', 'min': '1', 'max': '100',
					'value': a.threshold || 5 })
			]),
			E('label', { 'class': 'cb-field' }, [
				E('span', {}, _('Within (seconds)')),
				E('input', { 'type': 'number', 'id': 'cb-auto-window', 'min': '60', 'max': '86400',
					'value': a.window || 600 })
			]),
			E('label', { 'class': 'cb-field' }, [
				E('span', {}, _('Expire after (0 = never)')),
				E('input', { 'type': 'number', 'id': 'cb-auto-ttl', 'min': '0', 'max': '2592000',
					'value': a.ttl === 0 ? 0 : (a.ttl || 86400) })
			]),
			E('div', { 'class': 'cb-actions' }, [
				E('button', { 'class': 'cb-btn cb-btn-primary',
					'click': function (ev) { self.handleAutoSave(ev); } }, _('Save')),
				E('button', { 'class': 'cb-btn',
					'click': function (ev) { self.handleScanNow(ev); } }, _('Scan now'))
			])
		]));

		box.appendChild(E('div', { 'class': 'cb-subhead' }, _('Trusted proxies')));
		box.appendChild(E('p', { 'class': 'cb-note' },
			_('A reverse proxy in front of the LAN makes every request look like it came from the proxy itself. Addresses listed here are never blocked, and when a log line names one of them as the source, the real client is read from X-Forwarded-For / X-Real-IP instead.')));
		box.appendChild(E('div', { 'class': 'cb-proxylist', 'id': 'cb-proxy-list' }, []));
		box.appendChild(E('div', { 'class': 'cb-actions' }, [
			E('input', {
				'type': 'text', 'id': 'cb-proxy-input', 'class': 'cb-input',
				'placeholder': '192.168.1.5',
				'style': 'max-width:14rem'
			}),
			E('button', { 'class': 'cb-btn cb-btn-primary',
				'click': function (ev) { self.handleProxyAdd(ev); } }, _('Add')),
			E('button', { 'class': 'cb-btn',
				'click': function () {
					var el = document.getElementById('cb-proxy-input');
					if (el) el.value = '192.168.1.5';
				} }, _('Use router address'))
		]));

	},

	refreshProxies: function () {
		var self = this;
		var box = document.getElementById('cb-proxy-list');
		if (!box) return;
		return callProxyList().then(function (res) {
			var list = (res && res.proxies) || [];
			while (box.firstChild) box.removeChild(box.firstChild);
			if (!list.length) {
				box.appendChild(E('span', { 'class': 'cb-note' }, _('None configured')));
				return;
			}
			list.forEach(function (p) {
				box.appendChild(E('span', { 'class': 'cb-proxychip' }, [
					E('span', { 'class': 'cb-mono' }, p.ip),
					E('button', {
						'class': 'cb-proxyx',
						'title': _('Remove'),
						'click': function () {
							return callProxyDel(p.ip).then(function () {
								return self.refreshProxies();
							});
						}
					}, '\u00d7')
				]));
			});
		}).catch(common.fail);
	},

	handleProxyAdd: function (ev) {
		var self = this;
		var el = document.getElementById('cb-proxy-input');
		if (!el) return;
		var ip = (el.value || '').trim();
		if (!ip) { el.focus(); return; }
		var btn = ev.currentTarget;
		btn.disabled = true;
		return callProxyAdd(ip).then(function (res) {
			if (res && res.success === false)
				throw new Error(res.error || _('Failed'));
			el.value = '';
			return self.refreshProxies();
		}).catch(function (e) {
			ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
		}).finally(function () {
			btn.disabled = false;
		});
	},

	refreshIps: function () {
		var self = this;
		return callIpList(0, this.ipCat || '').then(function (res) {
			self.ips = (res && res.ips) || [];
			self.ipCount = (res && res.count) || 0;
			self.ipMatched = (res && res.matched) || 0;
			self.ipCats = (res && res.categories) || [];
			self.renderIpChips();
			self.renderIps();
		}).catch(function () {
			self.renderIps();
		});
	},

	handleIpAdd: function (ev) {
		var self = this;
		var ipEl = document.getElementById('cb-ip-input');
		var noteEl = document.getElementById('cb-ip-note');
		if (!ipEl) return;
		var ip = (ipEl.value || '').trim();
		if (!ip) {
			ipEl.focus();
			return;
		}
		var btn = ev.currentTarget;
		btn.disabled = true;
		return callIpAdd(ip, (noteEl && noteEl.value) || '').then(function (res) {
			if (res && res.success === false)
				throw new Error(res.error || _('Failed'));
			ipEl.value = '';
			if (noteEl) noteEl.value = '';
			return self.refreshIps();
		}).catch(function (e) {
			ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
		}).finally(function () {
			btn.disabled = false;
		});
	},

	handleIpDel: function (ip, ev) {
		var self = this;
		var btn = ev.currentTarget;
		btn.disabled = true;
		return callIpDel(ip).then(function (res) {
			if (res && res.success === false)
				throw new Error(res.error || _('Failed'));
			return self.refreshIps();
		}).catch(function (e) {
			ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
			return self.refreshIps();
		});
	},

	handleIpFlush: function (ev) {
		var self = this;
		if (!confirm(_('Remove all blocked IPs?')))
			return;
		var btn = ev.currentTarget;
		btn.disabled = true;
		return callIpFlush('yes').then(function () {
			return self.refreshIps();
		}).catch(function (e) {
			ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
			return self.refreshIps();
		});
	},

	renderIpChips: function () {
		var box = document.getElementById('cb-ip-cats');
		if (!box) return;
		var self = this;
		while (box.firstChild) box.removeChild(box.firstChild);

		var counts = { '': this.ipCount || 0 };
		(this.ipCats || []).forEach(function (c) { counts[c.key] = c.count; });

		IP_CATS.forEach(function (c) {
			var n = counts[c.key];
			// keep the full taxonomy visible so it is discoverable; "other" is
			// the catch-all and only appears when something landed in it
			if (c.key === 'other' && !n) return;
			var on = (self.ipCat || '') === c.key;
			box.appendChild(E('button', {
				'class': 'cb-catchip' + (on ? ' cb-catchip-on' : '') + (n ? '' : ' cb-catchip-zero'),
				'click': function () {
					self.ipCat = c.key;
					self.refreshIps();
				}
			}, [
				E('span', { 'class': 'cb-src ' + c.cls, 'style': 'margin-right:.35rem' }, c.label),
				E('span', {}, String(n || 0))
			]));
		});
	},

	renderIps: function () {
		var tbody = document.getElementById('cb-ip-tbody');
		if (!tbody) return;
		while (tbody.firstChild) tbody.removeChild(tbody.firstChild);

		var list = this.ips || [];
		var self = this;
		var q = (this.ipQuery || '').toLowerCase().trim();
		if (q)
			list = list.filter(function (r) {
				return (r.ip || '').toLowerCase().indexOf(q) !== -1 ||
					(r.note || '').toLowerCase().indexOf(q) !== -1;
			});

		if (!list.length) {
			var emptyCell = E('td', { 'colspan': 6, 'class': 'cb-empty' });
			if (this.ipCat && !q) {
				emptyCell.appendChild(document.createTextNode(
					_('No entries in this category')));
				tbody.appendChild(E('tr', {}, emptyCell));
				var cnt0 = document.getElementById('cb-ip-count');
				if (cnt0) cnt0.textContent = '0 / ' + (this.ipCount || 0) + ' ' + _('blocked');
				return;
			}
			if (q) {
				emptyCell.appendChild(document.createTextNode(_('No entries match the filter')));
			} else {
				emptyCell.appendChild(E('div', { 'style': 'font-weight:600;margin-bottom:.35rem' },
					_('No blocked IPs yet')));
				emptyCell.appendChild(E('div', {},
					_('Type an address above and press Block IP. Single addresses and CIDR ranges both work.')));
				emptyCell.appendChild(E('div', { 'style': 'margin-top:.9rem' },
					E('button', {
						'style': 'font-size:.78rem;padding:.15rem .5rem;opacity:.55;cursor:pointer;background:none;border:none;color:inherit;text-decoration:underline',
						'click': function () {
							var el = document.getElementById('cb-ip-input');
							if (el) el.focus();
						}
					}, _('Jump to the input field'))));
			}
			tbody.appendChild(E('tr', {}, emptyCell));
		}

		// One blocked-address row; shared by the grouped rendering below.
		var ipRow = function (r) {
			return E('tr', {}, [
				E('td', { 'style': 'white-space:nowrap' }, [
					r.ip,
					' ',
					E('span', { 'class': 'cb-fam' }, '(IPv' + (r.family === 'ipv6' ? '6' : '4') + ')')
				].concat((function () {
					var c = catMeta(r.category);
					var text = (r.category === 'feed' && r.feed_name) ? r.feed_name : c.label;
					return [ ' ', E('span', { 'class': 'cb-src ' + c.cls, 'title': c.label }, text) ];
				})())),
				E('td', { 'class': 'cb-hide-sm', 'style': 'font-size:.8rem;opacity:.85' }, fmtGeo(r.geo) || E('span', { 'class': 'cb-drop' }, '-')),
				E('td', {}, r.note || ''),
				E('td', { 'class': 'cb-drop cb-hide-sm' }, (r.drop_packets || 0) + ' pkt / ' + fmtBytes(r.drop_bytes)),
				E('td', { 'class': 'cb-drop' }, fmtTime(r.since)),
				E('td', { 'style': 'text-align:right' },
					E('button', {
						'class': 'cb-btn cb-btn-ok',
						'click': function (ev) { self.handleIpDel(r.ip, ev); }
					}, _('Unblock')))
			]);
		};

		// Fold by source: a feed carrying two thousand addresses becomes
		// one row. Groups sort by size; an active filter opens every group
		// so matches are visible without clicking through.
		var groups = [], byKey = {};
		list.forEach(function (r) {
			var k = r.category === 'feed' ? 'feed:' + (r.feed_name || '') : (r.category || 'other');
			var g = byKey[k];
			if (!g) { g = byKey[k] = { key: k, rows: [] }; groups.push(g); }
			g.rows.push(r);
		});
		groups.sort(function (a, b) { return b.rows.length - a.rows.length; });

		this.ipOpen = this.ipOpen || {};
		groups.forEach(function (g) {
			if (groups.length === 1 && g.rows.length === 1) {
				tbody.appendChild(ipRow(g.rows[0]));
				return;
			}
			var c = catMeta(g.rows[0].category);
			var label = (g.rows[0].category === 'feed' && g.rows[0].feed_name)
				? g.rows[0].feed_name : c.label;
			var open = self.ipOpen[g.key];
			if (open === undefined)
				open = q !== '' || list.length <= 40 || groups.length === 1;
			tbody.appendChild(E('tr', { 'class': 'cb-grp-hdr',
				'click': function (ev) { self.toggleGrp(self.ipOpen, g.key, ev.currentTarget); } }, [
				E('td', { 'colspan': 6 }, [
					E('span', { 'class': 'cb-grp-arrow' }, open ? '▾' : '▸'), ' ',
					E('span', { 'class': 'cb-src ' + c.cls }, label), ' ',
					E('span', { 'class': 'cb-grp-n' }, g.rows.length + ' ' + _('addresses'))
				])
			]));
			// Cap the DOM per group; anything deeper is a filter query away.
			var shown = g.rows.slice(0, 300);
			shown.forEach(function (r) {
				var tr = ipRow(r);
				tr.setAttribute('data-grp', g.key);
				if (!open) tr.style.display = 'none';
				tbody.appendChild(tr);
			});
			if (g.rows.length > shown.length) {
				var more = E('tr', {}, E('td', { 'colspan': 6, 'class': 'cb-empty' },
					'… ' + (g.rows.length - shown.length) + ' ' + _('more — narrow the filter to see them')));
				more.setAttribute('data-grp', g.key);
				if (!open) more.style.display = 'none';
				tbody.appendChild(more);
			}
		});

		var cnt = document.getElementById('cb-ip-count');
		if (cnt) {
			var matched = this.ipCat ? (this.ipMatched || 0) : (this.ipCount || 0);
			var txt = (this.ipCat ? matched + ' / ' + (this.ipCount || 0) : matched) + ' ' + _('blocked');
			if (matched > list.length)
				txt += ' · ' + _('showing first') + ' ' + list.length;
			cnt.textContent = txt;
		}
	},

	// One tab may own several panes (Settings groups protection, notifications,
	// health and backup).
	tabPanes: {
		overview: [ 'dash' ],
		traffic: [ 'traffic' ],
		apps: [ 'apps' ],
		ips: [ 'ips', 'sched' ],
		feeds: [ 'feeds' ],
		logs: [ 'logs' ],
		tags: [ 'tags' ],
		wg: [ 'wg' ],
		settings: [ 'ipv6', 'auto', 'notify', 'health', 'backup' ]
	},

	switchTab: function (name) {
		this.tab = name;
		var self = this;
		var all = [];
		Object.keys(this.tabPanes).forEach(function (k) { all = all.concat(self.tabPanes[k]); });
		var mine = this.tabPanes[name] || [];
		all.forEach(function (p) {
			var el = document.getElementById('cb-pane-' + p);
			if (el) el.classList.toggle('active', mine.indexOf(p) !== -1);
		});
		['overview', 'traffic', 'apps', 'ips', 'feeds', 'logs', 'tags', 'wg', 'settings'].forEach(function (t) {
			var btn = document.getElementById('cb-tab-' + t);
			if (btn) btn.classList.toggle('active', t === name);
		});
		if (name === 'overview') return this.refreshDash();
		if (name === 'traffic') {
			var selfT = this;
			return Promise.all([ this.refreshTrafficLive(), callList('0'), this.refreshApps(), this.refreshPorts() ]).then(function (r) {
				selfT.devices = (r[1] && r[1].devices) || selfT.devices || [];
				return selfT.refreshQos();
			});
		}
		if (name === 'tags') return this.renderFlows();
		if (name === 'ips') return Promise.all([ this.refreshIps(), this.refreshDomains(),
			this.refreshSched(), this.refreshGroups(), this.refreshPorts() ]);
		if (name === 'apps') {
			var selfA = this;
			return Promise.all([ this.refreshApps(), this.refreshAppStats(), callList('0'), this.refreshSample(), this.refreshDomainHits() ])
				.then(function (r) {
					selfA.devices = (r[2] && r[2].devices) || selfA.devices || [];
					return selfA.refreshQos();
				});
		}
		if (name === 'feeds') return this.refreshFeeds();
		if (name === 'logs') return this.refreshLogs();
		if (name === 'wg') return this.refreshWg();
		if (name === 'settings') {
			var self2 = this;
			return Promise.all([ this.refreshIpv6(), this.refreshAuto(), this.refreshNotify(), this.refreshHealth() ])
				.then(function () { return self2.refreshProxies(); });
		}
	},

	renderTable: function () {
		var tbody = document.getElementById('cb-tbody');
		if (!tbody) return;
		while (tbody.firstChild) tbody.removeChild(tbody.firstChild);

		var rows = this.filterRows() || [];
		var self = this;

		if (!rows.length) {
			tbody.appendChild(E('tr', {}, E('td', { 'colspan': 7, 'class': 'cb-empty' },
				_('No devices match the filter'))));
		}

		rows.forEach(function (d) {
			var newBadge = d.is_new
				? E('span', { 'class': 'cb-res cb-sched-on', 'style': 'margin-left:.35rem' }, _('new'))
				: '';
			var conflictBadge = d.conflict
				? E('span', {
					'class': 'cb-src cb-src-panic', 'style': 'margin-left:.35rem',
					'title': _('this address is also claimed by') + ' ' + d.conflict
				}, _('IP conflict'))
				: '';

			var stateBadge = d.blocked
				? E('span', { 'class': 'cb-badge cb-badge-blocked' }, _('Blocked'))
				: (d.online
					? E('span', { 'class': 'cb-badge cb-badge-on' }, _('Online'))
					: E('span', { 'class': 'cb-badge cb-badge-off' }, _('Offline')));

			var trustBtn = d.is_new
				? E('button', {
					'class': 'cb-btn cb-btn-primary',
					'style': 'margin-right:.3rem',
					'title': _('Accept this device as known'),
					'click': function (ev) { self.handleAccept(d, ev); }
				}, _('Allow'))
				: '';

			var action;
			if (d.blocked) {
				action = E('button', {
					'class': 'cb-btn cb-btn-ok',
					'click': function (ev) { self.handleUnblock(d, ev); }
				}, _('Unblock'));
			} else {
				action = E('button', {
					'class': 'cb-btn cb-btn-danger',
					'click': function (ev) { self.handleBlock(d, ev); }
				}, _('Block'));
			}

			var dropText = d.blocked
				? E('span', { 'class': 'cb-drop' },
					(d.drop_packets || 0) + ' pkt / ' + fmtBytes(d.drop_bytes))
				: '';

			var nameCell = d.blocked
				? E('a', {
					'href': '#',
					'title': _('Rename'),
					'style': 'color:inherit;text-decoration:none;border-bottom:1px dotted currentColor',
					'click': function (ev) {
						ev.preventDefault();
						self.handleRename(d);
					}
				}, d.host || _('(unnamed)'))
				: (d.host || E('span', { 'class': 'cb-mono' }, _('(unnamed)')));

			// a container or VM on the same box answers with its own generated
			// MAC; offer to fold it into the physical device
			var mergeBtn = (d.local_mac && d.conflict)
				? E('button', {
					'class': 'cb-btn', 'style': 'margin-right:.3rem',
					'title': _('this interface belongs to another device'),
					'click': function () {
						callDevMerge(d.mac, d.conflict).then(function () {
							return self.refresh();
						}).catch(function (e) {
							ui.addNotification(null, E('p', {}, e.message || _('Failed')), 'error');
						});
					}
				}, _('Merge into') + ' ' + d.conflict)
				: '';

			var aliasNote = (d.aliases && d.aliases.length)
				? E('div', { 'class': 'cb-drop', 'style': 'margin-top:.15rem' }, [
					d.aliases.length + ' ' + _('merged interface(s)'),
					E('button', {
						'class': 'cb-proxyx', 'title': _('Undo merge'),
						'click': function () {
							callDevUnmerge(d.aliases[0]).then(function () { return self.refresh(); })
								.catch(common.fail);
						}
					}, '\u00d7')
				])
				: '';

			tbody.appendChild(E('tr', { 'class': d.blocked ? 'cb-blocked' : (d.online ? '' : 'cb-offline') }, [
				E('td', {}, [ stateBadge, newBadge, conflictBadge ]),
				E('td', {}, [
					nameCell,
					(d.vendor || d.device_type)
						? E('div', { 'class': 'cb-drop cb-vendor', 'title': (d.vendor || '') + ' · ' + typeLabel(d.device_type) },
							(d.vendor || _('unknown vendor')) + ' · ' + typeLabel(d.device_type))
						: '',
					aliasNote
				]),
				E('td', { 'class': 'cb-mono' }, d.ip || '-'),
				E('td', { 'class': 'cb-mono cb-hide-sm' }, d.mac),
				E('td', { 'class': 'cb-drop cb-hide-sm' }, d.first_seen
					? ((d.first_assumed ? '≈ ' : '') + fmtTime(d.first_seen))
					: '-'),
				E('td', { 'class': 'cb-hide-sm' }, d.blocked ? [ dropText, E('br'), E('span', { 'class': 'cb-drop' }, fmtTime(d.blocked_at)) ] : ''),
				E('td', { 'style': 'text-align:right;white-space:nowrap' }, [ mergeBtn, trustBtn, action ])
			]));
		});

		var cnt = document.getElementById('cb-count');
		if (cnt)
			cnt.textContent = (this.devices || []).length + ' ' + _('devices') + ', ' +
				(this.blockedCount || 0) + ' ' + _('blocked');
	},

	render: function (data) {
		this.devices = (data && data.devices) || [];
		this.blockedCount = (data && data.blocked_count) || 0;
		this.ips = (data && data.ips) || [];
		this.ipCount = (data && data.ip_count) || 0;
		this.auto = (data && data.auto) || {};
		this.logs = (data && data.logs) || [];
		this.sched = (data && data.sched) || [];
		this.logQuery = '';
		this.logKind = 'all';
		this.logResult = 'all';
		this.query = '';
		this.ipQuery = '';
		this.tab = 'overview';
		var self = this;

		var search = E('input', {
			'type': 'text',
			'placeholder': _('Filter by name, IP or MAC'),
			'value': this.query || '',
			'input': function (ev) {
				self.query = ev.target.value;
				self.renderTable();
			}
		});

		var rescanBtn = E('button', { 'class': 'cb-btn', 'click': function (ev) { self.handleProbe(ev); } },
			_('Rescan devices'));
		var unblockAllBtn = E('button', { 'class': 'cb-btn', 'click': function (ev) { self.handleUnblockAll(ev); } },
			_('Unblock all'));

		var ipSearch = E('input', {
			'type': 'text',
			'placeholder': _('Filter by IP or note'),
			'input': function (ev) {
				self.ipQuery = ev.target.value;
				self.renderIps();
			}
		});

		var ipInput = E('input', {
			'type': 'text',
			'class': 'cb-ip',
			'id': 'cb-ip-input',
			'placeholder': '1.2.3.4  /  1.2.3.0/24  /  2001:db8::1',
			'keydown': function (ev) { if (ev.key === 'Enter') self.handleIpAdd(ev); }
		});
		var ipNote = E('input', {
			'type': 'text',
			'class': 'cb-note',
			'id': 'cb-ip-note',
			'placeholder': _('Note (optional)'),
			'keydown': function (ev) { if (ev.key === 'Enter') self.handleIpAdd(ev); }
		});

		var tabBtn = function (name, label) {
			var btn = E('button', {
				'class': 'cb-tab' + (name === 'overview' ? ' active' : ''),
				'id': 'cb-tab-' + name,
				'click': function () { self.switchTab(name); }
			}, label);
			// 健康项失败时给对应 tab 打红点,不用点开就知道
			if (name === 'overview' || name === 'settings') {
				self._alertTabs = self._alertTabs || [];
				self._alertTabs.push([ name, btn ]);
			}
			return btn;
		};

		var ipv6Pane = E('div', {
			'class': 'cb-pane',
			'id': 'cb-pane-ipv6'
		}, [
			E('div', { 'class': 'cb-card' }, [
				E('div', { 'class': 'cb-card-head' }, [
					E('span', { 'class': 'cb-dot', 'id': 'cb-ipv6-dot' }),
					E('span', {}, 'IPv6 网络开关')
				]),
				E('div', { 'class': 'cb-card-body', 'id': 'cb-ipv6-body' })
			])
		]);

		var autoPane = E('div', {
			'class': 'cb-pane',
			'id': 'cb-pane-auto'
		}, [
			E('div', { 'class': 'cb-card' }, [
				E('div', { 'class': 'cb-card-head' }, [
					E('span', { 'class': 'cb-dot' }),
					E('span', {}, _('Automatic protection'))
				]),
				E('div', { 'class': 'cb-card-body' }, [
					E('div', { 'class': 'cb-auto-body', 'id': 'cb-auto-body' }),
					E('div', { 'class': 'cb-card-hint', 'style': 'margin-top:.75rem' },
						_('A source is blocked once it produces the selected failures often enough within the window. Detection is live, not polled.'))
				])
			])
		]);

		var backupPane = E('div', {
			'class': 'cb-pane',
			'id': 'cb-pane-backup'
		}, [
			E('div', { 'class': 'cb-card' }, [
				E('div', { 'class': 'cb-card-head' }, [
					E('span', { 'class': 'cb-dot' }),
					E('span', {}, _('Backup and restore'))
				]),
				E('div', { 'class': 'cb-card-body' }, [
					E('div', { 'class': 'cb-card-hint', 'style': 'margin-bottom:.7rem' },
						_('Everything that survives a reflash: block lists, schedules, groups, ports, whitelist, feeds, protection settings, the app library and the addresses it learned. Traffic counters and caches rebuild themselves and are not included.')),
					E('div', { 'style': 'display:flex;gap:.5rem;flex-wrap:wrap' }, [
						E('button', { 'class': 'cb-btn cb-btn-primary',
							'click': function (ev) { self.handleExport(ev); } }, _('Download backup')),
						E('label', { 'class': 'cb-btn', 'style': 'cursor:pointer;margin:0' }, [
							_('Choose file'),
							E('input', {
								'type': 'file', 'accept': '.json,application/json',
								'style': 'display:none',
								'change': function (ev) { self.handleImportFile(ev); }
							})
						]),
						E('button', { 'class': 'cb-btn',
							'click': function (ev) { self.handleImport(ev); } }, _('Import'))
					]),
					E('textarea', {
						'id': 'cb-backup-text',
						'style': 'width:100%;height:9rem;margin-top:.7rem;font-family:var(--font-mono);font-size:.75rem;' +
							'padding:.5rem;border-radius:.3rem;border:1px solid var(--hairline);background:var(--surface-sunken);color:inherit',
						'placeholder': _('Paste a backup here, then press Import')
					})
				])
			])
		]);

		var dashPane = E('div', {
			'class': 'cb-pane active',
			'id': 'cb-pane-dash'
		}, [
			E('p', { 'style': 'opacity:.75;margin:.25rem 0 1rem' },
				_('Overview only. No device addresses are shown here; open the Devices tab for the full inventory.')),
			E('div', { 'id': 'cb-dash-body' })
		]);

		var ipsPane = E('div', {
			'class': 'cb-pane',
			'id': 'cb-pane-ips'
		}, [
			E('p', { 'style': 'opacity:.75;margin:.25rem 0 1rem' },
				_('Blocked addresses cannot be reached from your LAN, and cannot reach it. Both directions are dropped. CIDR ranges are supported.')),
			,
			E('div', { 'style': 'display:flex;gap:.35rem;flex-wrap:wrap;margin-bottom:.6rem' }, [
				E('span', { 'style': 'font-size:.8rem;opacity:.6;align-self:center' }, _('Quick fill:')),
				E('button', {
					'class': 'cb-btn', 'style': 'font-size:.75rem;padding:.15rem .5rem',
					'click': function () { document.getElementById('cb-ip-input').value = '1.1.1.1'; }
				}, '1.1.1.1'),
				E('button', {
					'class': 'cb-btn', 'style': 'font-size:.75rem;padding:.15rem .5rem',
					'click': function () { document.getElementById('cb-ip-input').value = '8.8.8.8'; }
				}, '8.8.8.8'),
				E('button', {
					'class': 'cb-btn', 'style': 'font-size:.75rem;padding:.15rem .5rem',
					'click': function () { document.getElementById('cb-ip-input').value = '1.2.3.0/24'; document.getElementById('cb-ip-input').focus(); }
				}, '1.2.3.0/24')
			]),
			E('div', { 'class': 'cb-ipform' }, [
				ipInput,
				ipNote,
				E('button', { 'class': 'cb-btn', 'click': function (ev) { self.handleIpAdd(ev); } }, _('Block IP')),
				E('button', { 'class': 'cb-btn cb-btn-danger', 'click': function (ev) { self.handleIpFlush(ev); } }, _('Unblock all'))
			]),
			E('div', { 'class': 'cb-ipcats', 'id': 'cb-ip-cats' }, []),
			E('div', { 'class': 'cb-toolbar' }, [
				ipSearch,
				E('span', { 'class': 'cb-count', 'id': 'cb-ip-count' }, '')
			]),
			E('table', { 'class': 'cb-table' }, [
				E('thead', {}, E('tr', {}, [
					E('th', {}, _('Address')),
					E('th', { 'class': 'cb-hide-sm' }, _('Region')),
					E('th', {}, _('Note')),
					E('th', {}, _('Dropped')),
					E('th', {}, _('Since')),
					E('th', { 'style': 'text-align:right' }, _('Action'))
				])),
				E('tbody', { 'id': 'cb-ip-tbody' })
			]),
			E('div', { 'class': 'cb-card', 'style': 'margin-top:1rem' }, [
				E('div', { 'class': 'cb-card-head' }, [
					E('span', { 'class': 'cb-dot' }),
					E('span', {}, _('Domain blocking')),
					E('span', { 'class': 'cb-count', 'id': 'cb-domain-count', 'style': 'margin-left:auto' }, '')
				]),
				E('div', { 'class': 'cb-card-body' }, [
					E('p', { 'class': 'cb-note' },
						_('Domains are answered with 0.0.0.0 and :: by dnsmasq, so the whole LAN is covered without touching the firewall. Feed entries that are hostnames land here instead of the address list.')),
					E('div', { 'class': 'cb-actions', 'style': 'margin-bottom:.6rem' }, [
						E('input', { 'type': 'text', 'id': 'cb-domain-input', 'class': 'cb-input',
							'placeholder': 'ads.example.com', 'style': 'max-width:16rem' }),
						E('button', { 'class': 'cb-btn cb-btn-primary',
							'click': function (ev) { self.handleDomainAdd(ev); } }, _('Block domain')),
						E('label', { 'class': 'cb-chip', 'style': 'margin:0' }, [
							E('input', { 'type': 'checkbox', 'id': 'cb-domain-enabled',
								'change': function (ev) { self.handleDomainToggle(ev.target.checked); } }),
							E('span', {}, _('enabled'))
						])
					]),
					E('div', { 'class': 'cb-proxylist', 'id': 'cb-domain-list' }, [])
				])
			])
		]);

		var feedsPane = E('div', {
			'class': 'cb-pane',
			'id': 'cb-pane-feeds'
		}, [
			E('p', { 'style': 'opacity:.75;margin:.25rem 0 1rem' },
				_('Lists pulled from the internet. Each one declares what it feeds: an IP list becomes blocked addresses, a domain list becomes DNS blocks, an app list becomes the signatures used to recognise an app.')),
			E('div', { 'class': 'cb-note', 'style': 'margin:0 0 1rem;line-height:1.7' }, [
				E('div', {}, _('IP list') + ' — ' + _('one address or CIDR per line; # comments, CSV columns and Spamhaus ; tails are tolerated')),
				E('div', {}, _('Domain list') + ' — ' + _('one hostname per line; # comments ignored')),
				E('div', {}, _('App signatures') + ' — ' + _('OAF format v3.0: id name:[proto;sport;dport;host;request;dict]')),
				E('div', {}, _('Geosite bundle') + ' — ' + _('a v2ray .dat file holding every category at once; routing categories are skipped'))
			]),
E('div', { 'class': 'cb-card' }, [
				E('div', { 'class': 'cb-card-head' }, [
					E('span', { 'class': 'cb-dot' }),
					E('span', {}, _('Blocklist subscriptions'))
				]),
				E('div', { 'class': 'cb-card-body' }, [
					E('div', { 'class': 'cb-card-hint', 'style': 'margin-bottom:.7rem' },
						_('Pull public blocklists on demand and merge them here. Entries are tagged with their feed so removing the feed also removes them.')),
					E('div', { 'class': 'cb-sched-form', 'style': 'padding:0;border:none;background:none;margin-bottom:.6rem' }, [
						E('label', {}, [ E('span', {}, _('Name')),
							E('input', { 'type': 'text', 'id': 'cb-feed-name', 'placeholder': _('optional'),
								'style': 'width:9rem;padding:.35rem .5rem;border-radius:.3rem;border:1px solid var(--hairline);background:var(--surface-sunken);color:inherit' }) ]),
						E('label', {}, [ E('span', {}, _('Type')),
							E('select', { 'id': 'cb-feed-kind', 'class': 'cb-sel' }, [
								E('option', { 'value': 'ip' }, _('IP list')),
								E('option', { 'value': 'domain' }, _('Domain list')),
								E('option', { 'value': 'app' }, _('App signatures')),
								E('option', { 'value': 'geosite' }, _('Geosite bundle'))
							]) ]),
						E('label', {}, [ E('span', {}, _('List URL')),
							E('input', { 'type': 'text', 'id': 'cb-feed-url', 'placeholder': 'https://host/list.netset',
								'style': 'width:18rem;padding:.35rem .5rem;border-radius:.3rem;border:1px solid var(--hairline);background:var(--surface-sunken);color:inherit' }) ]),
						E('button', { 'class': 'cb-btn',
							'click': function (ev) { self.handleFeedAdd(ev); } }, _('Add feed')),
						E('input', { 'type': 'file', 'id': 'cb-feed-file', 'style': 'max-width:14rem' }),
						E('button', { 'class': 'cb-btn',
							'click': function (ev) { self.handleFeedUpload(ev); } }, _('Upload file'))
					]),
					E('div', { 'class': 'cb-tablewrap' }, [
						E('table', { 'class': 'cb-table' }, [
							E('thead', {}, E('tr', {}, [
								E('th', {}, _('Name')), E('th', { 'class': 'cb-hide-sm' }, _('Type')),
							E('th', { 'class': 'cb-hide-sm' }, _('Feeds into')), E('th', {}, _('Imported')),
								E('th', {}, _('Refresh')), E('th', {}, _('Last fetch')),
								E('th', { 'style': 'text-align:right' }, _('Action'))
							])),
							E('tbody', { 'id': 'cb-feed-tbody' })
						])
					])
				])
			])
		]);

		var savedPoll = 5;
		try {
			var sp = localStorage.getItem('lg_tr_poll');
			if (sp !== null && sp !== '') savedPoll = Number(sp);
		} catch (e) {}
		self.trPollSec = isNaN(savedPoll) ? 5 : savedPoll;
		self.trLastPollSec = self.trPollSec > 0 ? self.trPollSec : 5;

		var syncPauseUI = function () {
			var paused = !self.trPollSec || self.trPollSec <= 0;
			var ps = document.getElementById('lg-tr-poll-sel');
			if (ps) ps.value = String(self.trPollSec);
			var pd = document.getElementById('lg-tr-poll-dot');
			if (pd) pd.classList.toggle('paused', paused);
			var pb = document.getElementById('lg-tr-pause-btn');
			if (pb) {
				pb.textContent = paused ? '▶' : '⏸';
				pb.title = paused ? '恢复自动刷新' : '暂停自动刷新';
				pb.classList.toggle('paused', paused);
			}
		};

		var pollSel = E('select', {
			'class': 'cb-sel',
			'id': 'lg-tr-poll-sel',
			'title': '自动刷新间隔',
			'change': function (ev) {
				self.trPollSec = Number(ev.currentTarget.value);
				if (self.trPollSec > 0) self.trLastPollSec = self.trPollSec;
				try { localStorage.setItem('lg_tr_poll', String(self.trPollSec)); } catch (e) {}
				self.trPollAt = 0;
				syncPauseUI();
			}
		}, [
			E('option', { 'value': '1' }, '1s'),
			E('option', { 'value': '2' }, '2s'),
			E('option', { 'value': '5' }, '5s'),
			E('option', { 'value': '10' }, '10s'),
			E('option', { 'value': '30' }, '30s'),
			E('option', { 'value': '0' }, '暂停')
		]);
		pollSel.value = String(self.trPollSec);

		var pauseBtn = E('button', {
			'class': 'lg-icon-btn' + ((!self.trPollSec || self.trPollSec <= 0) ? ' paused' : ''),
			'id': 'lg-tr-pause-btn',
			'title': (!self.trPollSec || self.trPollSec <= 0) ? '恢复自动刷新' : '暂停自动刷新',
			'click': function () {
				if (self.trPollSec > 0) {
					self.trLastPollSec = self.trPollSec;
					self.trPollSec = 0;
				} else {
					self.trPollSec = self.trLastPollSec || 5;
					self.trPollAt = 0;
					self.refreshTrafficLive();
				}
				try { localStorage.setItem('lg_tr_poll', String(self.trPollSec)); } catch (e) {}
				syncPauseUI();
			}
		}, (!self.trPollSec || self.trPollSec <= 0) ? '▶' : '⏸');

		var fmtLocalDt = function (dt) {
			var p = function (n) { return (n < 10 ? '0' : '') + n; };
			return dt.getFullYear() + '-' + p(dt.getMonth() + 1) + '-' + p(dt.getDate()) +
				'T' + p(dt.getHours()) + ':' + p(dt.getMinutes());
		};

		var sortTh = function (key, label, align) {
			return E('th', {
				'class': 'lg-th-sort',
				'data-sort': key,
				'data-label': label,
				'style': align ? ('text-align:' + align) : '',
				'click': function () {
					if ((self.trSort || 'total') === key) {
						self.trSortDir = (self.trSortDir || 'desc') === 'desc' ? 'asc' : 'desc';
					} else {
						self.trSort = key;
						self.trSortDir = (key === 'device') ? 'asc' : 'desc';
					}
					self.renderTrafficLive();
				}
			}, label);
		};

		var trStartIn = E('input', { 'type': 'datetime-local', 'id': 'lg-tr-start' });
		var trEndIn = E('input', { 'type': 'datetime-local', 'id': 'lg-tr-end' });
		var closePop = function () {
			self.trCustomOpen = false;
			var popEl = document.getElementById('lg-tr-range-pop');
			if (popEl) popEl.hidden = true;
			var cBtnEl = document.getElementById('lg-tr-custom-btn');
			if (cBtnEl) cBtnEl.classList.remove('open');
		};
		var applyQuickHours = function (hrs) {
			var now = new Date();
			var from = new Date(now.getTime() - hrs * 3600 * 1000);
			trStartIn.value = fmtLocalDt(from);
			trEndIn.value = fmtLocalDt(now);
		};

		var customRangePop = E('div', {
			'class': 'lg-range-pop',
			'id': 'lg-tr-range-pop',
			'hidden': 'hidden',
			'keydown': function (ev) { if (ev.key === 'Escape') closePop(); }
		}, [
			E('div', { 'class': 'lg-range-pop-head' }, [
				E('span', {}, '自定义时间范围'),
				E('button', {
					'class': 'lg-icon-btn',
					'title': '关闭',
					'click': closePop
				}, '✕')
			]),
			E('div', { 'class': 'lg-range-pop-grid' }, [
				E('label', { 'class': 'lg-range-field' }, [ E('span', {}, '开始时间'), trStartIn ]),
				E('label', { 'class': 'lg-range-field' }, [ E('span', {}, '结束时间'), trEndIn ])
			]),
			E('div', { 'class': 'lg-quick-chips' }, [
				E('button', { 'class': 'lg-chip-btn', 'click': function () { applyQuickHours(1); } }, '近1小时'),
				E('button', { 'class': 'lg-chip-btn', 'click': function () { applyQuickHours(6); } }, '近6小时'),
				E('button', { 'class': 'lg-chip-btn', 'click': function () { applyQuickHours(12); } }, '近12小时'),
				E('button', { 'class': 'lg-chip-btn', 'click': function () { applyQuickHours(48); } }, '近48小时'),
				E('button', { 'class': 'lg-chip-btn', 'click': function () { trStartIn.value = ''; trEndIn.value = ''; } }, '清空')
			]),
			E('div', { 'class': 'lg-range-pop-foot' }, [
				E('span', { 'class': 'lg-range-hint' }, '近 7 天精确到小时，更早按天汇总'),
				E('div', { 'style': 'display:flex;gap:.35rem' }, [
					E('button', { 'class': 'cb-btn cb-range', 'click': closePop }, '取消'),
					E('button', {
						'class': 'cb-btn cb-btn-primary cb-range',
						'click': function () {
							if (!trStartIn.value && !trEndIn.value) {
								ui.addNotification(null, E('p', {}, '请先选择开始或结束时间'), 'warning');
								return;
							}
							closePop();
							self.refreshTrafficLive('custom', '', trStartIn.value, trEndIn.value);
						}
					}, '应用')
				])
			])
		]);

		var trafficPane = E('div', {
			'class': 'cb-pane',
			'id': 'cb-pane-traffic'
		}, [
			E('div', { 'class': 'cb-card lg-card-pop' }, [
				E('div', { 'class': 'cb-card-head lg-tr-head' }, [
					E('span', { 'class': 'lg-tr-title-wrap' }, [
						E('span', { 'class': 'cb-dot' }),
						E('span', {}, '流量监控'),
						E('span', { 'class': 'lg-tr-scope-pill', 'id': 'lg-tr-scope-pill' }, '今日')
					]),
					E('div', { 'class': 'lg-tr-controls' }, [
						E('div', { 'class': 'lg-seg-wrap' }, [
							E('div', { 'class': 'lg-seg' },
								[ [ 'today', '今天' ], [ 'yesterday', '昨天' ], [ 'this_week', '本周' ], [ 'this_month', '本月' ],
								  [ '24h', '24h' ], [ '7d', '7天' ], [ '30d', '30天' ] ].map(function (p) {
									return E('button', {
										'class': 'lg-seg-btn lg-tr-rng' + (p[0] === (self.trRange || 'today') ? ' active' : ''),
										'data-range': p[0],
										'click': function () {
											closePop();
											self.refreshTrafficLive(p[0]);
										}
									}, p[1]);
								}).concat([
									E('button', {
										'class': 'lg-seg-btn is-custom',
										'id': 'lg-tr-custom-btn',
										'click': function (ev) {
											self.trCustomOpen = !self.trCustomOpen;
											var popEl = document.getElementById('lg-tr-range-pop');
											if (popEl) popEl.hidden = !self.trCustomOpen;
											ev.currentTarget.classList.toggle('open', !!self.trCustomOpen);
											if (self.trCustomOpen && !trStartIn.value && !trEndIn.value) applyQuickHours(6);
										}
									}, [
										E('span', { 'class': 'lg-custom-lbl' }, '自定义'),
										E('span', { 'class': 'lg-seg-caret' }, '▾')
									])
								])
							),
							customRangePop
						]),
						E('div', { 'class': 'lg-poll-pill' }, [
							E('span', { 'class': 'lg-poll-dot' + ((!self.trPollSec || self.trPollSec <= 0) ? ' paused' : ''), 'id': 'lg-tr-poll-dot' }),
							pollSel,
							E('span', { 'class': 'lg-poll-sep' }),
							pauseBtn,
							E('button', {
								'class': 'lg-icon-btn',
								'title': '立即刷新',
								'click': function () { self.refreshTrafficLive(); }
							}, '↻')
						])
					])
				]),
				E('div', { 'class': 'cb-card-body' }, [
					E('div', { 'id': 'lg-tr-kpis', 'class': 'lg-kpi-grid' }),
					E('div', { 'class': 'lg-chart-bar-head' }, [
						E('div', { 'class': 'lg-seg' },
							[ [ 'quad', '4维明细' ], [ 'direct_proxy', '直连 vs 代理' ], [ 'in_out', '入站 vs 出站' ] ].map(function (m) {
								return E('button', {
									'class': 'lg-seg-btn lg-cmode' + (m[0] === (self.trChartMode || 'quad') ? ' active' : ''),
									'click': function (ev) {
										ev.currentTarget.parentNode.querySelectorAll('.lg-cmode')
											.forEach(function (b) { b.classList.remove('active'); });
										ev.currentTarget.classList.add('active');
										self.trChartMode = m[0];
										self.renderTrafficLive();
									}
								}, m[1]);
							})
						),
						E('span', { 'id': 'lg-tr-legend', 'class': 'lg-legend' })
					]),
					E('div', { 'id': 'lg-tr-chart', 'class': 'lg-chart-wrap' })
				])
			]),
			E('div', { 'class': 'cb-card' }, [
				E('div', { 'class': 'cb-card-head' }, [
					E('span', { 'class': 'cb-dot' }),
					E('span', {}, '设备流量占比排行')
				]),
				E('div', { 'class': 'cb-card-body', 'id': 'lg-tr-share' })
			]),
			E('div', { 'class': 'cb-card' }, [
				E('div', { 'class': 'cb-card-head' }, [
					E('span', { 'class': 'cb-dot' }),
					E('span', {}, '每日总流量汇总')
				]),
				E('div', { 'class': 'cb-card-body' }, [
					E('div', { 'class': 'cb-tablewrap' }, [
						E('table', { 'class': 'cb-table' }, [
							E('thead', {}, E('tr', {}, [
								E('th', {}, '日期'),
								E('th', { 'style': 'text-align:right' }, '直连入站 ↓'),
								E('th', { 'style': 'text-align:right' }, '直连出站 ↑'),
								E('th', { 'style': 'text-align:right' }, '代理入站 ↓'),
								E('th', { 'style': 'text-align:right' }, '代理出站 ↑'),
								E('th', { 'style': 'text-align:right' }, '总入站 ↓'),
								E('th', { 'style': 'text-align:right' }, '总出站 ↑'),
								E('th', { 'style': 'text-align:right' }, '当日总计'),
								E('th', { 'style': 'text-align:right' }, 'WAN 基准')
							])),
							E('tbody', { 'id': 'lg-tr-daily-tbody' })
						])
					])
				])
			]),
			E('div', { 'class': 'cb-card' }, [
				E('div', { 'class': 'cb-card-head lg-tr-head' }, [
					E('span', { 'class': 'cb-dot' }),
					E('span', { 'id': 'lg-tr-dev-scope' }, '当前查看：今日（点击任意设备行展开逐日明细）')
				]),
				E('div', { 'class': 'cb-card-body' }, [
					E('div', { 'class': 'cb-actions', 'style': 'margin:0 0 .65rem;flex-wrap:wrap;align-items:center' }, [
						E('input', {
							'class': 'cb-input', 'type': 'text', 'style': 'max-width:220px',
							'placeholder': '筛选设备名 / IP / MAC',
							'input': function (ev) { self.trFilter = ev.currentTarget.value; self.renderTrafficLive(); }
						}),
						E('select', {
							'class': 'cb-sel',
							'id': 'lg-tr-sort',
							'change': function (ev) { self.trSort = ev.currentTarget.value; self.trSortDir = 'desc'; self.renderTrafficLive(); }
						}, [
							E('option', { 'value': 'total' }, '按总流量排序'),
							E('option', { 'value': 'direct' }, '按直连流量排序'),
							E('option', { 'value': 'dn' }, '按入站流量排序'),
							E('option', { 'value': 'up' }, '按出站流量排序'),
							E('option', { 'value': 'proxy' }, '按代理流量排序'),
							E('option', { 'value': 'speed' }, '按实时速率排序'),
							E('option', { 'value': 'conns' }, '按连接数排序'),
							E('option', { 'value': 'device' }, '按设备名排序')
						]),
						rescanBtn,
						unblockAllBtn,
						E('button', {
							'class': 'cb-btn cb-btn-danger',
							'click': function () {
								if (!confirm('确认清空流量统计历史并重建冷启动基线？')) return;
								callTrafficReset().then(function () {
									ui.addNotification(null, E('p', {}, '已重置流量统计基线'), 'info');
									return self.refreshTrafficLive('today');
								});
							}
						}, '重置统计')
					]),
					E('div', { 'class': 'cb-tablewrap' }, [
						E('table', { 'class': 'cb-table' }, [
							E('thead', {}, E('tr', {}, [
								sortTh('device', '设备'),
								sortTh('speed', '实时速率 (↓/↑)'),
								sortTh('direct', '直连 (入/出)', 'right'),
								sortTh('proxy', '代理 (入/出)', 'right'),
								sortTh('total', '合计 · 占比', 'right'),
								sortTh('conns', '连接数', 'right'),
								E('th', { 'style': 'text-align:right' }, '操作')
							])),
							E('tbody', { 'id': 'lg-tr-tbody' })
						])
					]),
					E('div', { 'class': 'lg-footnote' },
						'冷启动仅建基线不灌历史字节；直连取自 nf_conntrack 与 honk 直连，代理取自 honk 代理出口组（零重复计费）。后台 2 秒采样存 tmpfs 并每分钟落盘；限速与连接保护独立于 table inet languard_limit，不触碰 QoSmate。')
				])
			]),
			E('details', { 'class': 'cb-card' }, [
				E('summary', { 'class': 'cb-card-head' }, [
					E('span', { 'class': 'cb-dot' }),
					E('span', {}, '设备端口限制')
				]),
				E('div', { 'class': 'cb-card-body' }, [
					E('div', { 'class': 'cb-card-hint', 'style': 'margin-bottom:.7rem' },
						_('Let a device use the internet but block specific local services, e.g. keep IoT off SMB/445 or telnet.')),
					E('div', { 'class': 'cb-sched-form', 'style': 'padding:0;border:none;background:none;margin-bottom:.8rem' }, [
						E('label', {}, [ E('span', {}, _('Device')),
							E('select', { 'id': 'cb-port-mac', 'style': 'min-width:14rem' }) ]),
						E('label', {}, [ E('span', {}, _('Protocol')),
							E('select', { 'id': 'cb-port-proto' }, [
								E('option', { 'value': 'tcp' }, 'tcp'),
								E('option', { 'value': 'udp' }, 'udp') ]) ]),
						E('label', {}, [ E('span', {}, _('Port')),
							E('input', { 'type': 'number', 'id': 'cb-port-num', 'min': '1', 'max': '65535', 'value': '445',
								'style': 'width:6rem;padding:.35rem .5rem;border-radius:.3rem;border:1px solid var(--hairline);background:var(--surface-sunken);color:inherit' }) ]),
						E('label', {}, [ E('span', {}, _('Note')),
							E('input', { 'type': 'text', 'id': 'cb-port-note', 'placeholder': _('optional'),
								'style': 'width:10rem;padding:.35rem .5rem;border-radius:.3rem;border:1px solid var(--hairline);background:var(--surface-sunken);color:inherit' }) ]),
						E('label', {}, [ E('span', {}, _('Preset')),
							E('select', { 'id': 'cb-port-preset' }, [
								E('option', { 'value': 'iot' }, 'IoT'),
								E('option', { 'value': 'smb' }, 'SMB'),
								E('option', { 'value': 'remote' }, 'Remote')
							]) ]),
						E('button', { 'class': 'cb-btn cb-btn-primary',
							'click': function (ev) { self.handlePortAdd(ev); } }, _('Block port')),
						E('button', { 'class': 'cb-btn',
							'click': function (ev) { self.handlePortPreset(ev); } }, _('Apply preset'))
					]),
					E('div', { 'class': 'cb-tablewrap' }, [
						E('table', { 'class': 'cb-table' }, [
							E('thead', {}, E('tr', {}, [
								E('th', {}, _('Device')), E('th', {}, _('Port')),
								E('th', {}, _('Note')), E('th', { 'style': 'text-align:right' }, _('Action'))
							])),
							E('tbody', { 'id': 'cb-port-tbody' })
						])
					])
				])
			]),
			E('details', { 'class': 'cb-card' }, [
				E('summary', { 'class': 'cb-card-head' }, [
					E('span', { 'class': 'cb-dot' }),
					E('span', {}, '应用 DSCP 速率规则')
				]),
				E('div', { 'class': 'cb-card-body' }, [
					E('p', { 'class': 'cb-note' },
						_('Sets a DSCP class on matching traffic; qosmate turns that into an hfsc class. Choosing block drops the traffic outright, which also works for proxied apps because the drop happens before Clash can pick the packet up. Leave the device empty to cover every device.')),
					E('div', { 'class': 'cb-actions', 'style': 'margin-bottom:.6rem' }, [
						E('select', { 'id': 'cb-qos-dev', 'class': 'cb-sel' }, []),
						E('select', { 'id': 'cb-qos-app', 'class': 'cb-sel' }, []),
						E('select', { 'id': 'cb-qos-dscp', 'class': 'cb-sel' }, [
							E('option', { 'value': 'cs1' }, _('lowest (cs1)')),
							E('option', { 'value': 'af11' }, _('low (af11)')),
							E('option', { 'value': 'cs0' }, _('normal (cs0)')),
							E('option', { 'value': 'cs4' }, _('high (cs4)')),
							E('option', { 'value': 'ef' }, _('highest (ef)')),
							E('option', { 'value': 'block' }, _('block entirely'))
						]),
						E('button', { 'class': 'cb-btn cb-btn-primary',
							'click': function (ev) { self.handleQosAdd(ev); } }, _('Add rule'))
					]),
					E('div', { 'class': 'cb-tablewrap' }, [
						E('table', { 'class': 'cb-table' }, [
							E('thead', {}, E('tr', {}, [
								E('th', {}, _('Device')),
								E('th', {}, _('App')),
								E('th', {}, _('Class')),
								E('th', { 'class': 'cb-hide-sm' }, _('Addresses')),
								E('th', { 'style': 'text-align:right' }, _('Action'))
							])),
							E('tbody', { 'id': 'cb-qos-tbody' })
						])
					])
				])
			])
		]);

		var appsPane = E('div', {
			'class': 'cb-pane',
			'id': 'cb-pane-apps'
		}, [
			E('p', { 'style': 'opacity:.75;margin:.25rem 0 1rem' },
				_('Traffic attributed to applications. Proxied flows are named by the hostname Clash reports; everything else is matched from the router flow table by port or address range.')),
			E('div', { 'class': 'cb-card' }, [
				E('div', { 'class': 'cb-card-head' }, [
					E('span', { 'class': 'cb-dot' }),
					E('span', {}, _('Traffic by app')),
					E('span', { 'style': 'margin-left:auto;display:flex;gap:.3rem' },
						[ [ 'today', _('Today') ], [ 'yesterday', _('Yesterday') ],
						  [ 'week', _('Last 7 days') ] ].map(function (p) {
							return E('button', {
								'class': 'cb-btn cb-range' + (p[0] === 'today' ? ' cb-range-on' : ''),
								'click': function (ev) {
									ev.currentTarget.parentNode.querySelectorAll('.cb-range')
										.forEach(function (b) { b.classList.remove('cb-range-on'); });
									ev.currentTarget.classList.add('cb-range-on');
									self.refreshAppStats(p[0]);
								}
							}, p[1]);
						}))
				]),
				E('div', { 'class': 'cb-card-body' }, [
					E('div', { 'class': 'cb-tablewrap' }, [
						E('table', { 'class': 'cb-table' }, [
							E('thead', {}, E('tr', {}, [
								E('th', {}, _('App')),
								E('th', { 'class': 'cb-hide-sm' }, _('Class')),
								E('th', { 'class': 'cb-hide-sm' }, _('Rules')),
								E('th', { 'style': 'text-align:right' }, _('Traffic'))
							])),
							E('tbody', { 'id': 'cb-app-tbody' })
						])
					]),
					E('div', { 'class': 'cb-actions', 'style': 'margin-top:.7rem' }, [
						E('button', { 'class': 'cb-btn', 'click': function (ev) { self.refreshAppStats(ev); } }, _('Refresh')),
						E('button', { 'class': 'cb-btn cb-btn-danger', 'click': function (ev) { self.handleAppReset(ev); } }, _('Reset counters'))
					])
				])
			]),
			this.probeCard(),
			E('div', { 'class': 'cb-card' }, [
				E('div', { 'class': 'cb-card-head' }, [
					E('span', { 'class': 'cb-dot' }), E('span', {}, _('Proxy quota')),
					E('span', { 'id': 'cb-proxy-total', 'class': 'cb-count', 'style': 'margin-left:auto' }, ''),
					E('span', { 'style': 'display:flex;gap:.3rem;margin-left:.6rem' },
						[ [ 10, '10' ], [ 20, '20' ], [ 30, '30' ], [ 0, _('All') ] ].map(function (p) {
							return E('button', {
								'class': 'cb-btn cb-range' + (p[0] === (self.proxyTop === undefined ? 10 : self.proxyTop) ? ' cb-range-on' : ''),
								'click': function (ev) {
									ev.currentTarget.parentNode.querySelectorAll('.cb-range')
										.forEach(function (b) { b.classList.remove('cb-range-on'); });
									ev.currentTarget.classList.add('cb-range-on');
									self.proxyTop = p[0];
									self.renderAppStats();
								}
							}, p[1]);
						}))
				]),
				E('div', { 'class': 'cb-card-body' }, [
					E('div', { 'style': 'margin-bottom:.6rem' }, [
						E('input', {
							'class': 'cb-input', 'type': 'text', 'placeholder': _('Filter domains, nodes or groups'),
							'value': this.proxyFilter || '',
							'input': function (ev) { self.proxyFilter = ev.currentTarget.value; self.renderAppStats(); }
						})
					]),
					E('div', { 'class': 'cb-tablewrap' }, [
						E('table', { 'class': 'cb-table' }, [
							E('thead', {}, E('tr', {}, [
								E('th', {}, _('Domain')),
								E('th', { 'class': 'cb-hide-sm' }, _('Route')),
								E('th', { 'style': 'text-align:right;width:9rem' }, _('Traffic'))
							])),
							E('tbody', { 'id': 'cb-proxy-tbody' })
						])
					]),
					E('div', { 'style': 'margin-top:.5rem;font-size:.78rem;opacity:.65' },
						_('Counted from the routing decision Clash already made. Nothing is added to the packet path.'))
				])
			]),
			E('div', { 'class': 'cb-card' }, [
				E('div', { 'class': 'cb-card-head' }, [
					E('span', { 'class': 'cb-dot' }), E('span', {}, _('Blocked domains')),
					E('span', { 'class': 'cb-count', 'id': 'cb-dh-state', 'style': 'margin-left:auto' }, '')
				]),
				E('div', { 'class': 'cb-card-body' }, [
					E('div', { 'class': 'cb-actions', 'style': 'margin-bottom:.5rem' }, [
						E('button', { 'class': 'cb-btn',
							'click': function (ev) { self.handleDomainLog(ev); } }, _('Enable DNS logging')),
						E('span', { 'class': 'cb-note' },
							_('Hits are only visible in dnsmasq\'s query log, which records one line per query.'))
					]),
					E('div', { 'class': 'cb-tablewrap' }, [
						E('table', { 'class': 'cb-table' }, [
							E('thead', {}, E('tr', {}, [
								E('th', {}, _('Domain')),
								E('th', {}, _('Device'))
							])),
							E('tbody', { 'id': 'cb-dh-tbody' })
						])
					])
				])
			]),
			E('div', { 'class': 'cb-card' }, [
				E('div', { 'class': 'cb-card-head' }, [
					E('span', { 'class': 'cb-dot' }), E('span', {}, _('By device'))
				]),
				E('div', { 'class': 'cb-card-body' }, E('div', { 'id': 'cb-app-dev', 'class': 'cb-dash-rows' }))
			]),
			E('div', { 'class': 'cb-card' }, [
				E('div', { 'class': 'cb-card-head' }, [
					E('span', { 'class': 'cb-dot' }), E('span', {}, _('Signature library'))
				]),
				E('div', { 'class': 'cb-card-body' }, [
					E('p', { 'class': 'cb-note' },
						_('Paste a feature library (OAF format v3.0) to import it. Entries are matched by hostname, address range or a distinctive port; signatures that only name port 80/443 are skipped because they would claim the whole web.')),
					E('textarea', {
						'id': 'cb-app-import', 'class': 'cb-import',
						'rows': '6', 'placeholder': '#class game 2 游戏\n2001 王者荣耀:[tcp;;6000-9000;;;]'
					}),
					E('div', { 'class': 'cb-actions', 'style': 'margin-top:.6rem' }, [
						E('button', { 'class': 'cb-btn cb-btn-primary',
							'click': function (ev) { self.handleAppImport(ev); } }, _('Import')),
						E('span', { 'class': 'cb-count', 'id': 'cb-app-count' }, '')
					]),
					E('div', { 'class': 'cb-actions', 'style': 'margin:.6rem 0' }, [
						E('input', { 'type': 'text', 'id': 'cb-app-url', 'class': 'cb-input',
							'placeholder': 'https://raw.githubusercontent.com/v2fly/domain-list-community/master/data/bilibili',
							'style': 'flex:1 1 18rem' }),
						E('input', { 'type': 'text', 'id': 'cb-app-urlname', 'class': 'cb-input',
							'placeholder': _('app name'), 'style': 'max-width:10rem' }),
						E('button', { 'class': 'cb-btn cb-btn-primary',
							'click': function (ev) { self.handleAppUrlImport(ev); } }, _('Add from URL'))
					]),
					E('div', { 'class': 'cb-actions', 'style': 'margin-bottom:.5rem' }, [
						E('select', { 'id': 'cb-sig-app', 'class': 'cb-sel',
							'change': function (ev) { self.loadSigs(ev.target.value); } }, []),
						E('span', { 'class': 'cb-count', 'id': 'cb-sig-count' }, '')
					]),
					E('div', { 'class': 'cb-tablewrap' }, [
						E('table', { 'class': 'cb-table' }, [
							E('thead', {}, E('tr', {}, [
								E('th', {}, _('Proto')),
								E('th', {}, _('Port')),
								E('th', {}, _('Host')),
								E('th', {}, _('Fingerprint')),
								E('th', { 'style': 'text-align:right' }, _('Action'))
							])),
							E('tbody', { 'id': 'cb-sig-tbody' })
						])
					])
				])
			]),
			
			E('div', { 'class': 'cb-card' }, [
				E('div', { 'class': 'cb-card-head' }, [
					E('span', { 'class': 'cb-dot' }), E('span', {}, _('Sample traffic')),
					E('span', { 'class': 'cb-count', 'id': 'cb-sample-state', 'style': 'margin-left:auto' }, '')
				]),
				E('div', { 'class': 'cb-card-body' }, [
					E('p', { 'class': 'cb-note' },
						_('Game signatures are not published anywhere, so record them: start a capture, play, then save the flow that appears. Flows are grouped by port and by the first four bytes of the payload.')),
					E('div', { 'class': 'cb-actions', 'style': 'margin-bottom:.6rem' }, [
						E('select', { 'id': 'cb-sample-dur', 'class': 'cb-sel' }, [
							E('option', { 'value': '30' }, '30 s'),
							E('option', { 'value': '60', 'selected': 'selected' }, '60 s'),
							E('option', { 'value': '120' }, '120 s')
						]),
						E('button', { 'class': 'cb-btn cb-btn-primary', 'id': 'cb-sample-start',
							'click': function (ev) { self.handleSampleStart(ev); } }, _('Start sampling')),
						E('button', { 'class': 'cb-btn', 'id': 'cb-sample-stop',
							'click': function (ev) { self.handleSampleStop(ev); } }, _('Stop')),
						E('span', { 'id': 'cb-sample-live', 'style': 'align-self:center;font-size:.8rem' }, '')
					]),
					E('div', { 'class': 'cb-tablewrap' }, [
						E('table', { 'class': 'cb-table' }, [
							E('thead', {}, E('tr', {}, [
								E('th', {}, _('Proto')),
								E('th', {}, _('Port')),
								E('th', {}, _('First bytes')),
								E('th', { 'class': 'cb-hide-sm' }, _('Hits')),
								E('th', { 'class': 'cb-hide-sm' }, _('Peer')),
								E('th', { 'style': 'text-align:right' }, _('Action'))
							])),
							E('tbody', { 'id': 'cb-sample-tbody' })
						])
					])
				])
			])
		]);

		var logsPane = E('div', {
			'class': 'cb-pane',
			'id': 'cb-pane-logs'
		}, [
			E('p', { 'style': 'opacity:.75;margin:.25rem 0 1rem' },
				_('Every successful and failed login through SSH or LuCI, newest first. Kept in memory-backed storage, capped at 5,000 entries.')),
			E('div', { 'class': 'cb-log-filters' }, [
				E('input', {
					'type': 'text',
					'placeholder': _('Filter by IP, user or detail'),
					'input': function (ev) { self.logQuery = ev.target.value; self.renderLogs(); }
				}),
				E('select', {
					'change': function (ev) { self.logKind = ev.target.value; self.renderLogs(); }
				}, [
					E('option', { 'value': 'all' }, _('All sources')),
					E('option', { 'value': 'ssh' }, 'SSH'),
					E('option', { 'value': 'web' }, 'LuCI')
				]),
				E('select', {
					'change': function (ev) { self.logResult = ev.target.value; self.renderLogs(); }
				}, [
					E('option', { 'value': 'all' }, _('All results')),
					E('option', { 'value': 'ok' }, _('Success only')),
					E('option', { 'value': 'fail' }, _('Failures only'))
				]),
				E('label', { 'class': 'cb-fold-toggle' }, [
					E('input', { 'type': 'checkbox', 'checked': 'checked',
						'change': function (ev) { self.logFold = ev.target.checked; self.renderLogs(); } }),
					_('Fold by IP')
				]),
				E('span', { 'class': 'cb-count', 'id': 'cb-log-count' }, ''),
				E('button', { 'class': 'cb-btn cb-btn-danger',
					'click': function (ev) { self.handleLogClear(ev); } }, _('Clear log'))
			]),
			E('div', { 'class': 'cb-tablewrap' }, [
				E('table', { 'class': 'cb-table cb-log' }, [
					E('thead', {}, E('tr', {}, [
						E('th', {}, _('Time')),
						E('th', {}, _('Result')),
						E('th', {}, _('Source')),
						E('th', { 'class': 'cb-hide-sm' }, _('Auth')),
						E('th', {}, _('IP')),
						E('th', { 'class': 'cb-hide-sm' }, _('User')),
						E('th', {}, _('Detail'))
					])),
					E('tbody', { 'id': 'cb-log-tbody' })
				])
			])
		]);

		var schedPane = E('div', {
			'class': 'cb-pane',
			'id': 'cb-pane-sched'
		}, [
			E('p', { 'style': 'opacity:.75;margin:.25rem 0 1rem' },
				_('Block a device on a weekly schedule. A window that ends before it starts crosses midnight, and its days refer to the day the window begins.')),
			E('div', { 'class': 'cb-sched-form' }, [
				E('label', {}, [
					E('span', {}, _('Device')),
					E('select', { 'id': 'cb-sched-mac', 'style': 'min-width:14rem' })
				]),
				E('label', {}, [
					E('span', {}, _('Days')),
					E('div', { 'class': 'cb-days', 'id': 'cb-sched-days' },
						['S','M','T','W','T','F','S'].map(function (ch, i) {
							return E('div', { 'class': 'cb-dchip', 'data-day': String(i),
								'click': function (ev) { ev.currentTarget.classList.toggle('on'); } }, ch);
						}))
				]),
				E('label', {}, [
					E('span', {}, _('From')),
					E('input', { 'type': 'time', 'id': 'cb-sched-start', 'value': '21:00' })
				]),
				E('label', {}, [
					E('span', {}, _('To')),
					E('input', { 'type': 'time', 'id': 'cb-sched-stop', 'value': '07:00' })
				]),
				E('button', { 'class': 'cb-btn cb-btn-primary',
					'click': function (ev) { self.handleSchedAdd(ev); } }, _('Add rule'))
			]),
			E('table', { 'class': 'cb-table' }, [
				E('thead', {}, E('tr', {}, [
					E('th', {}, _('Device')),
					E('th', {}, _('Days')),
					E('th', {}, _('Window')),
					E('th', {}, _('Status')),
					E('th', { 'style': 'text-align:right' }, _('Action'))
				])),
				E('tbody', { 'id': 'cb-sched-tbody' })
			]),
			E('div', { 'class': 'cb-card', 'style': 'margin-top:1.2rem' }, [
				E('div', { 'class': 'cb-card-head' }, [
					E('span', { 'class': 'cb-dot' }),
					E('span', {}, _('Groups and curfew'))
				]),
				E('div', { 'class': 'cb-card-body' }, [
					E('div', { 'class': 'cb-card-hint', 'style': 'margin-bottom:.7rem' },
						_('Group devices (family / kids / IoT) and block them all at once. Curfew blocks the group until 08:00.')),
					E('div', { 'class': 'cb-sched-form', 'style': 'padding:0;border:none;background:none;margin-bottom:.6rem' }, [
						E('label', {}, [ E('span', {}, _('New group')),
							E('input', { 'type': 'text', 'id': 'cb-group-name', 'placeholder': _('e.g. Kids'),
								'style': 'width:12rem;padding:.35rem .5rem;border-radius:.3rem;border:1px solid var(--hairline);background:var(--surface-sunken);color:inherit' }) ]),
						E('button', { 'class': 'cb-btn',
							'click': function (ev) { self.handleGroupAdd(ev); } }, _('Add group'))
					]),
					E('div', { 'id': 'cb-sched-groups' })
				])
			])
		]);

		var tagsPane = E('div', {
			'class': 'cb-pane',
			'id': 'cb-pane-tags'
		}, [
			E('div', { 'class': 'cb-stats', 'id': 'cb-flow-stats' }),
			E('div', { 'class': 'cb-card' }, [
				E('div', { 'class': 'cb-card-head' }, [
					E('span', { 'class': 'cb-dot' }),
					E('span', {}, _('DSCP distribution')),
					E('span', { 'id': 'cb-flows-count',
						'style': 'margin-left:auto;font-size:.7rem;color:var(--text-muted)' }, '0')
				]),
				E('div', { 'class': 'cb-card-body', 'id': 'cb-flows-dscp' })
			]),
			E('div', { 'class': 'cb-card', 'style': 'margin-top:1rem' }, [
				E('div', { 'class': 'cb-card-head' }, [
					E('span', { 'class': 'cb-dot' }),
					E('span', {}, _('Active flows')),
					E('span', { 'style': 'margin-left:auto;display:flex;align-items:center;gap:.35rem' }, [
						E('span', { 'style': 'font-size:.7rem;color:var(--text-muted)' }, _('refresh')),
						E('input', { 'type': 'number', 'id': 'cb-flow-interval', 'min': '3', 'max': '300',
							'placeholder': '10', 'change': function (ev) { self.handleFlowInterval(ev); },
							'style': 'width:3.6rem;padding:.1rem .35rem;font-size:.7rem;' +
								'border:1px solid var(--hairline);border-radius:.25rem;' +
								'background:var(--surface-sunken);color:inherit' }),
						E('span', { 'style': 'font-size:.7rem;color:var(--text-muted)' }, _('s'))
					])
				]),
				E('div', { 'class': 'cb-card-body', 'id': 'cb-flows-body' })
			]),
			E('div', { 'class': 'cb-card', 'style': 'margin-top:1rem' }, [
				E('div', { 'class': 'cb-card-head' }, [
					E('span', { 'class': 'cb-dot' }),
					E('span', {}, _('Group fallback chain')),
					E('span', { 'id': 'cb-gf-sum',
						'style': 'margin-left:auto;font-size:.7rem;color:var(--text-muted)' }, '')
				]),
				E('div', { 'class': 'cb-card-body' }, [
					E('div', { 'class': 'cb-card-hint', 'style': 'margin-bottom:.6rem' },
						_('Each group\'s final: what it falls back to when none of its members is alive. Region groups point at their backup-subscription counterpart, so traffic never crosses regions.')),
					E('table', { 'class': 'cb-flow-table' }, [
						E('thead', {}, E('tr', {}, [
							E('th', {}, _('Group')),
							E('th', {}, _('Policy')),
							E('th', { 'style': 'text-align:right' }, _('Members')),
							E('th', {}, _('Final')),
							E('th', {}, _('Current'))
						])),
						E('tbody', { 'id': 'cb-gf-body' })
					])
				])
			]),
			E('div', { 'class': 'cb-card', 'style': 'margin-top:1rem' }, [
				E('div', { 'class': 'cb-card-head' }, [
					E('span', { 'class': 'cb-dot' }),
					E('span', {}, _('Where the queue ended up'))
				]),
				E('div', { 'class': 'cb-card-body' }, [
					E('div', { 'class': 'cb-card-hint', 'style': 'margin-bottom:.6rem' },
						_('A rule that matches but a class that stays at zero means something downstream overwrote the mark.')),
					E('table', { 'class': 'cb-table' }, [
						E('thead', {}, E('tr', {}, [
							E('th', {}, _('Tag')), E('th', { 'style': 'text-align:right' }, _('Packets')),
							E('th', { 'style': 'text-align:right' }, _('Bytes'))
						])),
						E('tbody', { 'id': 'cb-tag-rules' })
					]),
					E('table', { 'class': 'cb-table', 'style': 'margin-top:.7rem' }, [
						E('thead', {}, E('tr', {}, [
							E('th', {}, _('Class')), E('th', {}, _('Name')),
							E('th', { 'style': 'text-align:right' }, _('Packets')),
							E('th', { 'style': 'text-align:right' }, _('Bytes'))
						])),
						E('tbody', { 'id': 'cb-tag-classes' })
					])
				])
			])
		]);

		var notifyPane = E('div', {
			'class': 'cb-pane',
			'id': 'cb-pane-notify'
		}, [
			E('p', { 'style': 'opacity:.75;margin:.25rem 0 1rem' },
				_('Send a message when something happens. Every channel is tried independently; a broken one never blocks the action.')),
			E('div', { 'class': 'cb-sched-form' }, [
				E('label', {}, [ E('span', {}, _('Type')),
					E('select', { 'id': 'cb-nt-type' }, [
						E('option', { 'value': 'telegram' }, 'Telegram'),
						E('option', { 'value': 'bark' }, 'Bark'),
						E('option', { 'value': 'webhook' }, _('Webhook'))
					]) ]),
				E('label', {}, [ E('span', {}, _('Name')),
					E('input', { 'type': 'text', 'id': 'cb-nt-name', 'placeholder': _('optional'),
						'style': 'width:9rem;padding:.35rem .5rem;border-radius:.3rem;border:1px solid var(--hairline);background:var(--surface-sunken);color:inherit' }) ]),
				E('label', {}, [ E('span', {}, _('URL (bark / webhook)')),
					E('input', { 'type': 'text', 'id': 'cb-nt-url', 'placeholder': 'https://api.day.app/KEY',
						'style': 'width:16rem;padding:.35rem .5rem;border-radius:.3rem;border:1px solid var(--hairline);background:var(--surface-sunken);color:inherit' }) ]),
				E('label', {}, [ E('span', {}, _('Bot token (telegram)')),
					E('input', { 'type': 'text', 'id': 'cb-nt-token',
						'style': 'width:12rem;padding:.35rem .5rem;border-radius:.3rem;border:1px solid var(--hairline);background:var(--surface-sunken);color:inherit' }) ]),
				E('label', {}, [ E('span', {}, _('Chat ID (telegram)')),
					E('input', { 'type': 'text', 'id': 'cb-nt-chat',
						'style': 'width:8rem;padding:.35rem .5rem;border-radius:.3rem;border:1px solid var(--hairline);background:var(--surface-sunken);color:inherit' }) ]),
				E('button', { 'class': 'cb-btn cb-btn-primary',
					'click': function (ev) { self.handleNotifyAdd(ev); } }, _('Add channel'))
			]),
			E('div', { 'style': 'margin:.2rem 0 .5rem;font-size:.8rem;color:var(--text-muted)' }, _('Notify me when:')),
			E('div', { 'class': 'cb-days', 'id': 'cb-nt-events', 'style': 'margin-bottom:1rem' }),
			E('button', { 'class': 'cb-btn', 'style': 'margin-bottom:1rem',
				'click': function (ev) { self.handleNotifyEvents(ev); } }, _('Save events')),
			E('table', { 'class': 'cb-table' }, [
				E('thead', {}, E('tr', {}, [
					E('th', {}, _('Type')), E('th', {}, _('Name')),
					E('th', {}, _('Target')), E('th', { 'style': 'text-align:right' }, _('Action'))
				])),
				E('tbody', { 'id': 'cb-nt-tbody' })
			]),
			E('div', { 'class': 'cb-card', 'style': 'margin-top:1rem' }, [
				E('div', { 'class': 'cb-card-head' }, [
					E('span', { 'class': 'cb-dot' }),
					E('span', {}, '日报与告警参数（全部可调）')
				]),
				E('div', { 'class': 'cb-card-body' }, [
					E('div', { 'class': 'lg-edit-box', 'style': 'background:transparent;border:none;padding:0' }, [
						E('div', { 'class': 'lg-edit-field' }, [ E('span', {}, '日报推送时间 (0-23点)'), E('input', { 'type': 'number', 'id': 'lg-ac-hour', 'min': '0', 'max': '23', 'style': 'width:82px' }) ]),
						E('div', { 'class': 'lg-edit-field' }, [ E('span', {}, '日报 Top N 设备 (1-10)'), E('input', { 'type': 'number', 'id': 'lg-ac-top', 'min': '1', 'max': '10', 'style': 'width:82px' }) ]),
						E('div', { 'class': 'lg-edit-field' }, [ E('span', {}, 'Conntrack 告警阈值 (%)'), E('input', { 'type': 'number', 'id': 'lg-ac-ct', 'min': '10', 'max': '99', 'style': 'width:86px' }) ]),
						E('div', { 'class': 'lg-edit-field' }, [ E('span', {}, '可用内存告警阈值 (MB)'), E('input', { 'type': 'number', 'id': 'lg-ac-mem', 'min': '32', 'max': '1500', 'style': 'width:90px' }) ]),
						E('div', { 'class': 'lg-edit-field' }, [ E('span', {}, '系统告警冷却 (分钟)'), E('input', { 'type': 'number', 'id': 'lg-ac-syscd', 'min': '1', 'max': '1440', 'style': 'width:86px' }) ]),
						E('div', { 'class': 'lg-edit-field' }, [ E('span', {}, '1:11 新增丢包阈值 (包)'), E('input', { 'type': 'number', 'id': 'lg-ac-qosdrop', 'min': '1', 'max': '100000', 'style': 'width:90px' }) ]),
						E('div', { 'class': 'lg-edit-field' }, [ E('span', {}, 'QoS 告警冷却 (分钟)'), E('input', { 'type': 'number', 'id': 'lg-ac-qoscd', 'min': '1', 'max': '1440', 'style': 'width:86px' }) ]),
						E('label', { 'style': 'display:flex;align-items:center;gap:.3rem;font-size:.76rem;padding-bottom:.25rem' }, [
							E('input', { 'type': 'checkbox', 'id': 'lg-ac-oom' }), '监测新 OOM kill'
						]),
						E('label', { 'style': 'display:flex;align-items:center;gap:.3rem;font-size:.76rem;padding-bottom:.25rem' }, [
							E('input', { 'type': 'checkbox', 'id': 'lg-ac-qosdn' }), '监测 QoSmate 停止'
						]),
						E('button', { 'class': 'cb-btn cb-btn-primary', 'click': function (ev) { self.handleAlertCfgSave(ev); } }, '保存告警参数')
					])
				])
			])
		]);

		var healthPane = E('div', {
			'class': 'cb-pane',
			'id': 'cb-pane-health'
		}, [
			E('div', { 'class': 'cb-card', 'style': 'margin-bottom:1rem' }, [
				E('div', { 'class': 'cb-card-head' }, [
					E('span', { 'class': 'cb-dot' }),
					E('span', {}, '系统健康与 QoSmate 自检'),
					E('button', { 'class': 'cb-btn cb-btn-primary', 'style': 'margin-left:auto',
						'click': function (ev) { self.handleStunCheck(ev); } }, '一键 Fullcone STUN 检测'),
					E('button', { 'class': 'cb-btn',
						'click': function () { self.refreshSysHealth(); } }, '刷新状态')
				]),
				E('div', { 'class': 'cb-card-body' }, [
					E('div', { 'id': 'lg-sysh-body' }),
					E('div', { 'id': 'lg-stun-out', 'style': 'margin-top:.65rem' })
				])
			]),
			E('p', { 'style': 'opacity:.75;margin:.25rem 0 1rem' },
				_('Live checks on the parts that silently fail: the watcher process, the log stream it reads, and whether saved state actually reached the kernel.')),
			E('div', { 'class': 'cb-health-head' }, [
				E('span', { 'id': 'cb-health-head', 'style': 'display:flex;gap:.5rem;align-items:center' }),
				E('button', { 'class': 'cb-btn', 'style': 'margin-left:auto',
					'click': function (ev) { self.refreshHealth(); } }, _('Re-run')),
				E('button', { 'class': 'cb-btn',
					'click': function (ev) { self.handleSync(ev); } }, _('Sync to kernel'))
			]),
			E('div', { 'class': 'cb-checks', 'id': 'cb-health-body' })
		]);

		var wgPane = E('div', {
			'class': 'cb-pane',
			'id': 'cb-pane-wg'
		}, [
			E('div', { 'class': 'cb-card cb-wg-card' }, [
				E('div', { 'class': 'cb-card-head' }, [
					E('span', { 'class': 'cb-dot' }),
					E('span', {}, _('WireGuard server'))
				]),
				E('div', { 'class': 'cb-card-body', 'id': 'cb-wg-server' }, [
					E('div', { 'class': 'cb-empty' }, _('Loading…'))
				])
			]),
			E('div', { 'class': 'cb-card cb-wg-card' }, [
				E('div', { 'class': 'cb-card-head' }, [
					E('span', { 'class': 'cb-dot' }),
					E('span', {}, _('Basic configuration'))
				]),
				E('div', { 'class': 'cb-card-body' }, [
					E('div', { 'class': 'cb-wg-cfg-grid' }, [
						E('label', { 'class': 'cb-wg-name-label' }, [
							E('span', {}, _('Listen port (UDP)')),
							E('input', {
								'type': 'number', 'id': 'cb-wg-cfg-port',
								'min': '1', 'max': '65535'
							})
						]),
						E('label', { 'class': 'cb-wg-name-label' }, [
							E('span', {}, _('Tunnel address')),
							E('input', {
								'type': 'text', 'id': 'cb-wg-cfg-addr',
								'placeholder': '10.66.0.1/24'
							})
						]),
						E('label', { 'class': 'cb-wg-name-label' }, [
							E('span', {}, _('MTU (empty = default)')),
							E('input', {
								'type': 'number', 'id': 'cb-wg-cfg-mtu',
								'min': '576', 'max': '9000', 'placeholder': _('Default')
							})
						])
					]),
					E('div', { 'class': 'cb-wg-pubkey' }, [
						E('span', { 'class': 'cb-wg-detail-label' }, _('Server public key')),
						E('span', { 'class': 'cb-wg-detail-value cb-mono', 'id': 'cb-wg-cfg-pubkey' }, '-')
					]),
					E('div', { 'class': 'cb-wg-cfg-actions' }, [
						E('button', {
							'class': 'cb-btn cb-btn-primary',
							'click': function (ev) { self.handleWgSet(ev); }
						}, _('Save configuration')),
						E('button', {
							'class': 'cb-btn cb-btn-danger',
							'click': function (ev) { self.handleWgKeygen(ev); }
						}, _('Regenerate server key'))
					]),
					E('div', { 'class': 'cb-card-hint', 'style': 'margin-top:.75rem' },
						_('Saving restarts the service while it is running. Regenerating the server key invalidates every client configuration already handed out — each device must be set up again.'))
				])
			]),
			E('div', { 'class': 'cb-card cb-wg-card' }, [
				E('div', { 'class': 'cb-card-head' }, [
					E('span', { 'class': 'cb-dot' }),
					E('span', {}, _('Devices'))
				]),
				E('div', { 'class': 'cb-card-body', 'id': 'cb-wg-peers' }, [
					E('div', { 'class': 'cb-empty' }, _('Loading…'))
				])
			]),
			E('div', { 'class': 'cb-card cb-wg-card' }, [
				E('div', { 'class': 'cb-card-head' }, [
					E('span', { 'class': 'cb-dot' }),
					E('span', {}, _('Add a device'))
				]),
				E('div', { 'class': 'cb-card-body' }, [
					E('div', { 'class': 'cb-wg-form' }, [
						E('label', { 'class': 'cb-wg-name-label' }, [
							E('span', {}, _('Device name')),
							E('input', {
								'type': 'text',
								'id': 'cb-wg-name',
								'placeholder': _('e.g. Phone or work laptop'),
								'keydown': function (ev) { if (ev.key === 'Enter') self.handleWgAdd(ev); }
							})
						]),
						E('button', {
							'class': 'cb-btn cb-btn-primary',
							'click': function (ev) { self.handleWgAdd(ev); }
						}, _('Add device'))
					]),
					E('div', { 'class': 'cb-card-hint', 'style': 'margin-top:.75rem' },
						_('The private key and QR code are shown once, immediately after the device is created. Save the configuration before closing this tab.')),
					E('div', { 'class': 'cb-wg-result', 'id': 'cb-wg-result', 'style': 'display:none' }, [
						E('div', { 'class': 'cb-wg-qr', 'id': 'cb-wg-qr' }),
						E('pre', { 'class': 'cb-wg-conf', 'id': 'cb-wg-conf' })
					])
				])
			])
		]);

		var logoSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
		logoSvg.setAttribute('width', '18');
		logoSvg.setAttribute('height', '18');
		logoSvg.setAttribute('viewBox', '0 0 24 24');
		logoSvg.setAttribute('fill', 'none');
		logoSvg.setAttribute('stroke', 'currentColor');
		logoSvg.setAttribute('stroke-width', '2');
		logoSvg.setAttribute('stroke-linecap', 'round');
		logoSvg.setAttribute('stroke-linejoin', 'round');
		var logoPath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
		logoPath.setAttribute('d', 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z');
		var logoCheck = document.createElementNS('http://www.w3.org/2000/svg', 'path');
		logoCheck.setAttribute('d', 'M9 12l2 2 4-4');
		logoSvg.appendChild(logoPath);
		logoSvg.appendChild(logoCheck);

		var root = E('div', { 'class': 'cb-wrap' }, [
			E('div', { 'class': 'cb-strip', 'id': 'cb-status-strip', 'hidden': 'hidden' }),
			E('style', {}, STYLE),
			E('header', { 'class': 'lg-topbar' }, [
				E('div', { 'class': 'lg-brand' }, [
					E('span', { 'class': 'lg-logo' }, logoSvg),
					E('div', { 'class': 'lg-brand-text' }, [
						E('h2', { 'class': 'lg-brand-name' }, _('LAN Guard')),
						E('span', { 'class': 'lg-live-pill' }, [
							E('span', { 'class': 'lg-live-dot' }),
							'LIVE'
						])
					])
				]),
				E('nav', { 'class': 'cb-tabs' }, [
					tabBtn('overview', _('Overview')),
					tabBtn('traffic', '流量'),
					tabBtn('apps', '应用'),
					tabBtn('ips', _('Policy')),
					tabBtn('feeds', _('Feeds')),
					tabBtn('logs', _('Log')),
					tabBtn('tags', _('Tags')),
					tabBtn('wg', _('WireGuard')),
					tabBtn('settings', _('Settings'))
				])
			]),
			dashPane,
			ipsPane,
			trafficPane,
			appsPane,
			feedsPane,
			ipv6Pane,
			autoPane,
			backupPane,
			logsPane,
			schedPane,
			tagsPane,
			notifyPane,
			healthPane,
			wgPane
		]);

		window.setTimeout(function () {
			// skeletons first so the page is never blank
			self.renderDash();
			self.renderTable();
			self.renderAuto();
			self.renderLogs();
			self.renderSched();
			self.renderNotify();
			self.renderPorts();
			self.renderGroups();
			self.renderFeeds();
			self.renderTrend();

			// the visible tab streams in; the device list is prefetched right
			// after so switching to it is instant, while the two heavy panes
			// (addresses, log) stay lazy until they are opened
			self.refreshDash().then(function () {
				window.setTimeout(function () { self.refresh(); }, 30);
			});
		}, 0);

		poll.add(function () {
			// a hidden tab has no business polling
			if (document.hidden) return;
			if (self.tab === 'traffic') {
				var ivt = Number(self.trPollSec);
				if (!ivt || ivt <= 0) return;
				var nt = Date.now();
				if (nt - (self.trPollAt || 0) < Math.max(0, ivt * 1000 - 150)) return;
				self.trPollAt = nt;
				return self.refreshTrafficLive();
			}
			var tnow = Date.now();
			if (self.tab !== 'tags') {
				if (tnow - (self.otherPollAt || 0) < 5000) return;
				self.otherPollAt = tnow;
			}
			if (self.tab === 'overview') return self.refreshDash();
			if (self.tab === 'ips') return self.refreshIps();
			if (self.tab === 'logs') return self.refreshLogs();
			if (self.tab === 'policy') return self.refreshSched();
			if (self.tab === 'apps') {
				var now = Date.now();
				if (now - (self.appStatsAt || 0) < 15000) return;
				self.appStatsAt = now;
				return self.refreshAppStats();
			}
			if (self.tab === 'tags') {
				// 标签页的刷新间隔可配,和其它页的 10 秒不同
				var iv = (self.qosInterval || 10) * 1000;
				var n = Date.now();
				if (n - (self.tagsAt || 0) < iv) return;
				self.tagsAt = n;
				return self.renderFlows();
			}
			if (self.tab === 'settings') return self.refreshNotify();
			if (self.tab === 'wg') return self.refreshWg();

			return self.refresh();
		}, 1);

		return root;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
