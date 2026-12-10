'use strict';
'require view';
'require dom';
'require poll';
'require ui';
'require mosdns.common as mc';
'require mosdns.chart as chart';

/*
 * Tab 1 - Overview dashboard
 * status bar + quick actions, KPI cards, traffic split donut,
 * dual-axis query / block trend (SVG, hover tooltip).
 */

const C = {
	total: 'var(--m-c1)',
	blocked: 'var(--m-c3)',
	cache: 'var(--m-c2)',
	cn: 'var(--m-c1)',
	foreign: 'var(--m-c2)',
	native: 'var(--m-c4)',
	hosts: 'var(--m-c5)',
	lazy: 'var(--m-c4)'
};

return view.extend({
	range: '24h',
	splitSrc: 'h24',
	hiddenSeries: { cache: true },
	lastStatus: null,
	lastTrend: null,
	trendAt: 0,
	wasUpdating: false,

	load: function() {
		return Promise.all([ mc.status(), mc.trend(this.range) ]);
	},

	render: function(data) {
		this.lastStatus = data[0];
		this.lastTrend = data[1];
		this.trendAt = Date.now();
		this.wasUpdating = !!(data[0] && data[0].updating);

		this.nodes = {
			alert: E('div'),
			status: E('div', { 'class': 'mdns-card' }),
			kpis: E('div', { 'class': 'mdns-kpis' }),
			donut: chart.donut({ items: [] }),
			trend: chart.trend({ times: [], series: [], height: 260 }),
			trendNote: E('span', { 'class': 'mdns-card-note' }),
			legend: E('div', { 'class': 'mdns-legend-inline' }),
			splitNote: E('span', { 'class': 'mdns-card-note' })
		};

		const splitCard = E('div', { 'class': 'mdns-card' }, [
			E('div', { 'class': 'mdns-card-h' }, [
				E('h3', { 'class': 'mdns-card-title' }, _('分流占比')),
				E('span', { 'class': 'mdns-spacer' }),
				mc.segmented([
					{ value: 'h24', label: _('24 小时') },
					{ value: 'run', label: _('本次运行') }
				], this.splitSrc, L.bind(function(v) { this.splitSrc = v; this.drawSplit(); }, this))
			]),
			this.nodes.donut,
			E('div', { 'style': 'margin-top:8px' }, this.nodes.splitNote)
		]);

		const trendCard = E('div', { 'class': 'mdns-card' }, [
			E('div', { 'class': 'mdns-card-h' }, [
				E('h3', { 'class': 'mdns-card-title' }, _('查询与拦截趋势')),
				this.nodes.trendNote,
				E('span', { 'class': 'mdns-spacer' }),
				this.nodes.legend,
				mc.segmented([
					{ value: '1h', label: '1h' },
					{ value: '6h', label: '6h' },
					{ value: '24h', label: '24h' }
				], this.range, L.bind(function(v) { this.range = v; this.refreshTrend(); }, this))
			]),
			this.nodes.trend
		]);

		const root = mc.page(_('MosDNS'), _('原生 MosDNS v5 运行概览：查询量、广告拦截、缓存（含乐观缓存）与分流统计。数据来自本机 127.0.0.1:9099 指标，按分钟采样存于内存盘 /tmp。'), [
			this.nodes.alert,
			this.nodes.status,
			this.nodes.kpis,
			E('div', { 'class': 'mdns-grid mdns-grid-dash' }, [ splitCard, trendCard ])
		]);

		this.drawStatus();
		this.drawKpis();
		this.drawSplit();
		this.drawLegend();
		this.drawTrend();

		poll.add(L.bind(this.tick, this), mc.lowPower() ? 15 : 5);
		return root;
	},

	/* ------------------------------------------------------------ data */

	tick: function() {
		if (mc.hidden())
			return Promise.resolve();
		const jobs = [ mc.status().then(L.bind(function(st) {
			this.lastStatus = st;
			this.checkUpdateDone(st);
			this.drawStatus();
			this.drawKpis();
			if (this.splitSrc === 'run') this.drawSplit();
		}, this)) ];
		if (Date.now() - this.trendAt >= 60000)
			jobs.push(this.refreshTrend());
		return Promise.all(jobs);
	},

	refreshTrend: function() {
		this.trendAt = Date.now();
		return mc.trend(this.range).then(L.bind(function(tr) {
			this.lastTrend = tr;
			this.drawTrend();
			this.drawKpis();
			if (this.splitSrc === 'h24') this.drawSplit();
		}, this));
	},

	refreshStatus: function() {
		return mc.status().then(L.bind(function(st) {
			this.lastStatus = st;
			this.drawStatus();
			this.drawKpis();
		}, this));
	},

	checkUpdateDone: function(st) {
		if (!st || !st.ok) return;
		if (this.wasUpdating && !st.updating) {
			const lu = st.last_update || {};
			mc.notify(lu.ok !== false, lu.ok !== false ? _('规则更新完成') : _('规则更新失败，请查看「自定义规则与日志」中的更新日志'));
		}
		this.wasUpdating = !!st.updating;
	},

	/* ------------------------------------------------------ status bar */

	drawStatus: function() {
		const st = this.lastStatus || {};
		const box = this.nodes.status;
		const alert = this.nodes.alert;

		dom.content(alert, (!st.ok && st.error)
			? E('div', { 'class': 'mdns-callout is-err' }, [ E('b', {}, _('无法读取后端状态：')), ' ', st.error,
				E('br'), E('span', { 'class': 'mdns-note' }, _('请确认 rpcd 已加载 /usr/share/rpcd/ucode/luci.mosdns，并且当前账号具备 luci-app-mosdns-ui 权限。')) ])
			: '');

		const running = !!st.running;
		const lu = st.last_update || {};
		const updTxt = st.updating
			? mc.badge(_('更新中…'), 'info')
			: E('span', {}, [ mc.fmtAgo(lu.ts), ' ', lu.ts ? mc.badge(lu.ok === false ? _('失败') : _('成功'), lu.ok === false ? 'err' : 'ok') : '' ]);

		dom.content(box, E('div', { 'class': 'mdns-statusbar' }, [
			E('div', { 'class': 'mdns-state' }, [
				mc.dot(running ? (st.api_ok === false ? 'warn' : 'ok') : 'err'),
				E('div', {}, [
					E('div', { 'class': 'mdns-state-title' }, running ? _('运行中') : _('未运行')),
					E('div', { 'class': 'mdns-state-sub' }, [
						st.version ? st.version : 'MosDNS', ' · ',
						running ? (st.api_ok === false ? _('API 不可达') : _('API 正常')) : _('服务已停止')
					])
				])
			]),
			E('div', { 'class': 'mdns-facts' }, [
				this.fact('PID', running && st.pid ? String(st.pid) : '—'),
				this.fact(_('内存'), running ? mc.fmtKB(st.rss_kb) : '—'),
				this.fact(_('运行时长'), running ? mc.fmtDuration(st.uptime_s) : '—'),
				this.fact(_('并发'), st.run && st.run.threads != null ? String(st.run.threads) : '—'),
				E('div', { 'class': 'mdns-fact' }, [ E('span', {}, _('规则更新')), E('b', { 'style': 'font-family:inherit;font-size:var(--m-fs)' }, updTxt) ])
			]),
			E('div', { 'class': 'mdns-actions' }, [
				E('button', { 'class': 'btn cbi-button cbi-button-neutral', 'click': ui.createHandlerFn(this, 'handleFlush'), 'disabled': running ? null : '' }, _('清空缓存')),
				E('button', { 'class': 'btn cbi-button cbi-button-action', 'click': ui.createHandlerFn(this, 'handleUpdate'), 'disabled': st.updating ? '' : null }, st.updating ? _('正在更新规则…') : _('立即更新规则')),
				E('button', { 'class': 'btn cbi-button cbi-button-apply', 'click': ui.createHandlerFn(this, 'handleRestart') }, _('重启 MosDNS'))
			])
		]));
	},

	fact: function(label, value) {
		return E('div', { 'class': 'mdns-fact' }, [ E('span', {}, label), E('b', {}, value) ]);
	},

	/* ------------------------------------------------------------ KPIs */

	h24: function() {
		const tr = this.lastTrend;
		return (tr && tr.ok && tr.h24 && tr.sample_count > 0) ? tr.h24 : null;
	},

	drawKpis: function() {
		const st = this.lastStatus || {};
		const run = st.run || {};
		const h = this.h24();
		const cache = run.cache || {};
		const ups = st.upstreams_summary || {};

		const kpi = function(color, label, value, sub, extra) {
			return E('div', { 'class': 'mdns-kpi', 'style': '--kpi-c:' + color }, [
				E('div', { 'class': 'mdns-kpi-label' }, label),
				E('div', { 'class': 'mdns-kpi-value' }, value),
				extra || '',
				E('div', { 'class': 'mdns-kpi-sub' }, sub)
			]);
		};

		const totalMain = h ? h.total : run.total;
		const blocked = h ? h.blocked : run.blocked;
		const rate = mc.pct(blocked, totalMain);
		const runRate = mc.pct(run.blocked, run.total);

		const cacheCard = function(title, tag, c) {
			c = c || {};
			const q = mc.num(c.query), hit = mc.num(c.hit), lazy = mc.num(c.lazy_hit);
			const fresh = Math.max(0, hit - lazy);
			const p = mc.pct(hit, q);
			return kpi(C.cache, [ title, E('code', { 'class': 'mdns-note' }, tag) ],
				[ mc.fmtPct(p), E('small', {}, _('命中')) ],
				[
					E('span', {}, [ _('乐观 '), E('b', {}, mc.fmtPct(mc.pct(lazy, q))) ]),
					E('span', {}, [ _('查询 '), E('b', {}, mc.fmtCompact(q)) ]),
					E('span', {}, [ _('条目 '), E('b', {}, mc.fmtInt(c.size) + (c.max_size ? ' / ' + mc.fmtInt(c.max_size) : '')) ])
				],
				E('div', { 'class': 'mdns-meter', 'title': _('常规命中 / 乐观缓存命中 / 未命中') }, [
					E('i', { 'style': 'width:' + (q > 0 ? fresh * 100 / q : 0) + '%;background:' + C.cache }),
					E('i', { 'style': 'width:' + (q > 0 ? lazy * 100 / q : 0) + '%;background:' + C.lazy })
				]));
		};

		const upLine = function(tag, label) {
			const g = ups[tag];
			if (!g) return '';
			return E('span', {}, [ label + ' ', E('b', {}, g.active + '/' + g.total), g.concurrent ? E('em', { 'class': 'mdns-note' }, ' ×' + g.concurrent) : '' ]);
		};

		dom.content(this.nodes.kpis, [
			kpi(C.total, h ? _('总查询 · 24 小时') : _('总查询 · 本次运行'),
				mc.fmtInt(totalMain),
				[
					E('span', {}, [ _('本次运行 '), E('b', {}, mc.fmtInt(run.total)) ]),
					E('span', {}, [ _('错误 '), E('b', {}, mc.fmtInt(run.err)) ])
				]),
			kpi(C.blocked, h ? _('广告拦截 · 24 小时') : _('广告拦截 · 本次运行'),
				[ mc.fmtInt(blocked), E('small', {}, mc.fmtPct(rate)) ],
				[
					E('span', {}, [ _('本次 '), E('b', {}, mc.fmtInt(run.blocked)), ' (' + mc.fmtPct(runRate) + ')' ]),
					E('span', {}, [ _('Hosts 命中 '), E('b', {}, mc.fmtInt(h ? h.hosts : run.hosts)) ])
				],
				E('div', { 'class': 'mdns-meter' }, [ E('i', { 'style': 'width:' + Math.min(100, rate || 0) + '%;background:' + C.blocked }) ])),
			cacheCard(_('主缓存'), 'cache_main', cache.main),
			cacheCard(_('原生缓存'), 'cache_native', cache.native),
			kpi(C.native, h ? _('平均响应 · 24 小时') : _('平均响应 · 本次运行'),
				mc.fmtMs(h ? h.latency_avg_ms : run.latency_avg_ms),
				[
					E('span', {}, [ _('本次 '), E('b', {}, mc.fmtMs(run.latency_avg_ms)) ]),
					h && h.cache_query ? E('span', {}, [ _('24h 缓存命中 '), E('b', {}, mc.fmtPct(mc.pct(h.cache_hit, h.cache_query))) ]) : ''
				]),
			kpi(C.hosts, _('上游 · 启用/候选'),
				E('a', { 'href': L.url('admin/services/mosdns/upstreams'), 'style': 'color:inherit' },
					[ String(Object.keys(ups).reduce(function(a, k) { return a + mc.num(ups[k].active); }, 0) || '—'), E('small', {}, _('条启用')) ]),
				[ upLine('forward_local', _('国内')), upLine('forward_native', _('原生')), upLine('forward_remote', _('海外')) ])
		]);
	},

	/* ----------------------------------------------------------- donut */

	drawSplit: function() {
		const st = this.lastStatus || {};
		let src = this.splitSrc === 'h24' ? this.h24() : null;
		let label = _('24 小时');
		if (!src) {
			src = st.run || {};
			label = _('本次运行');
		}
		const items = [
			{ key: 'cn', label: _('国内分流'), value: src.cn, color: C.cn },
			{ key: 'foreign', label: _('海外分流'), value: src.foreign, color: C.foreign },
			{ key: 'native', label: _('原生直连'), value: src.native, color: C.native },
			{ key: 'hosts', label: _('Hosts 覆写'), value: src.hosts, color: C.hosts },
			{ key: 'blocked', label: _('广告拦截'), value: src.blocked, color: C.blocked }
		];
		const sum = items.reduce(function(a, it) { return a + mc.num(it.value); }, 0);
		this.nodes.donut.update({ items: items, center: mc.fmtCompact(sum), sub: label, fmt: L.bind(mc.fmtCompact, mc) });
		dom.content(this.nodes.splitNote, (this.splitSrc === 'h24' && !this.h24())
			? _('暂无 24 小时采样，当前显示本次运行累计。采样每分钟一次。')
			: _('原生直连 = 直走原生上游分组（native_sequence）的流量；其余未覆盖的流量（缓存命中、拒绝等）不计入分流。'));
	},

	/* ----------------------------------------------------------- trend */

	drawLegend: function() {
		const defs = [
			{ key: 'total', label: _('查询'), color: C.total },
			{ key: 'blocked', label: _('拦截（右轴）'), color: C.blocked },
			{ key: 'cache', label: _('缓存命中'), color: C.cache }
		];
		dom.content(this.nodes.legend, defs.map(L.bind(function(d) {
			const cb = E('input', { 'type': 'checkbox', 'checked': this.hiddenSeries[d.key] ? null : '' });
			cb.addEventListener('change', L.bind(function() {
				this.hiddenSeries[d.key] = !cb.checked;
				this.drawTrend();
			}, this));
			return E('label', {}, [ cb, E('i', { 'style': 'background:' + d.color }), d.label ]);
		}, this)));
	},

	drawTrend: function() {
		const tr = this.lastTrend || {};
		const pts = (tr.ok && Array.isArray(tr.points)) ? tr.points : [];
		const times = pts.map(function(p) { return p.ts; });
		const step = pts.length > 1 ? (pts[pts.length - 1].ts - pts[0].ts) / (pts.length - 1) : 0;
		const stepTxt = step >= 3600 ? Math.round(step / 3600) + _(' 小时') : step >= 60 ? Math.round(step / 60) + _(' 分钟') : '';
		const pick = function(k) { return pts.map(function(p) { return p[k] == null ? null : +p[k]; }); };
		const hs = this.hiddenSeries;

		dom.content(this.nodes.trendNote, tr.ok
			? (stepTxt ? _('每点 = ') + stepTxt + _(' 合计') : '') + (tr.sample_count != null ? ' · ' + mc.fmtInt(tr.sample_count) + _(' 个采样') : '')
			: (tr.error || ''));

		const fmtTip = (this.range === '24h')
			? function(ts) { return mc.fmtClock(ts, true); }
			: function(ts) { return mc.fmtClock(ts, false); };

		this.nodes.trend.update({
			height: 260,
			times: times,
			empty: tr.ok ? _('暂无采样数据 — 采样脚本每分钟运行一次，部署后约 2 分钟出现') : (_('趋势读取失败：') + (tr.error || '')),
			fmtTime: function(ts) { return mc.fmtClock(ts, false); },
			fmtTip: fmtTip,
			series: [
				{ key: 'total', label: _('查询'), color: C.total, axis: 'left', values: pick('total'), hidden: hs.total },
				{ key: 'cache', label: _('缓存命中'), color: C.cache, axis: 'left', values: pick('cache_hit'), hidden: hs.cache, area: false },
				{ key: 'blocked', label: _('拦截'), color: C.blocked, axis: 'right', values: pick('blocked'), hidden: hs.blocked }
			],
			extraTip: function(i) {
				const p = pts[i] || {};
				const r = mc.pct(p.blocked, p.total);
				return E('div', { 'class': 'mdns-tip-row' }, [
					E('i', { 'style': 'background:transparent' }),
					E('span', {}, _('拦截率 / 耗时')),
					E('b', {}, mc.fmtPct(r) + ' · ' + mc.fmtMs(p.avg_ms))
				]);
			}
		});
	},

	/* --------------------------------------------------------- actions */

	handleFlush: function() {
		return new Promise(L.bind(function(resolve) {
			const go = L.bind(function(tag) {
				ui.hideModal();
				mc.flushCache(tag).then(L.bind(function(res) {
					mc.notify(res.ok, res.ok
						? _('已清空缓存：') + ((res.flushed || []).join(', ') || tag)
						: _('清空缓存失败：') + (res.error || ''));
					return this.refreshStatus();
				}, this)).then(resolve, resolve);
			}, this);
			ui.showModal(_('清空 DNS 缓存'), [
				E('div', { 'class': 'mdns-root mdns-modal-body' }, [
					E('p', {}, _('通过 MosDNS API 在线清空内存缓存，不重启进程、不中断解析。清空后短时间内查询会回源，响应稍慢。'))
				]),
				E('div', { 'class': 'right' }, [
					E('button', { 'class': 'btn', 'click': function() { ui.hideModal(); resolve(); } }, _('取消')), ' ',
					E('button', { 'class': 'btn cbi-button-neutral', 'click': function() { go('cache_native'); } }, _('仅 cache_native')), ' ',
					E('button', { 'class': 'btn cbi-button-neutral', 'click': function() { go('cache_main'); } }, _('仅 cache_main')), ' ',
					E('button', { 'class': 'btn cbi-button-action', 'click': function() { go('all'); } }, _('全部清空'))
				])
			]);
		}, this));
	},

	handleUpdate: function() {
		return mc.confirm(_('立即更新规则'),
			_('将在后台执行规则更新脚本下载最新 geosite / 广告规则，完成后会自动重启 MosDNS（DNS 约中断 1–3 秒）。是否继续？'),
			_('开始更新')).then(L.bind(function(yes) {
			if (!yes) return;
			return mc.updateRules().then(L.bind(function(res) {
				if (res.ok && res.started !== false) {
					mc.notify(true, _('规则更新已在后台启动，可在「自定义规则与日志」查看更新日志'));
					this.wasUpdating = true;
				}
				else {
					mc.notify(false, _('无法启动规则更新：') + (res.error || _('可能已有更新任务在运行')));
				}
				return this.refreshStatus();
			}, this));
		}, this));
	},

	handleRestart: function() {
		return mc.confirm(_('重启 MosDNS'),
			_('重启期间全屋 DNS 将中断约 1–3 秒，缓存会从 /tmp 中的 dump 文件恢复。是否继续？'),
			_('重启'), 'cbi-button-negative').then(L.bind(function(yes) {
			if (!yes) return;
			return mc.runApply(_('重启 MosDNS'), mc.restart(), {
				steps: [ [ 'restart', _('重启 MosDNS') ], [ 'alive', _('存活探测 (:53 / API)') ] ],
				busyText: _('正在重启 MosDNS…'),
				okText: _('MosDNS 已重启')
			}).then(L.bind(function() {
				return this.refreshStatus();
			}, this));
		}, this));
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
