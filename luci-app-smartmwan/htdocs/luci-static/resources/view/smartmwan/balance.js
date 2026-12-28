'use strict';
/*
 * smartmwan —— 负载均衡视图（零 Lua）
 * 数据源：smartmwan.getBalance / getConfig；
 * 写操作：switchMode（模式切换）/ save（+ apply）/ setAlgorithm。
 *
 * 编辑区走「先保存、再应用」两步：save 只写盘并返回差异，apply 才让守护进程
 * 跑一次完整事务。界面绝不直接把一份配置塞给内核，也不把写盘成功说成已下发。
 */
'require smartmwan';
'require view';
'require rpc';
'require ui';

var ROOT = 'smw-balance-root';

var Form = smartmwan.ui.Form;

/* 与 src/config/schema.rs::Algorithm 的 UCI 取值一一对应。 */
var ALGORITHMS = [
	{ value: 'src_ip_dst_ip', label: '源 + 目的地址哈希（推荐：按会话目标分流）' },
	{ value: 'src_ip', label: '源地址哈希（同一客户端固定出口）' },
	{ value: 'src_ip_src_port', label: '源地址 + 源端口哈希（单客户端多连接打散）' },
	{ value: 'src_ip_dst_ip_dst_port', label: '源 + 目的地址 + 目的端口哈希' },
	{ value: 'full_five_tuple', label: '完整五元组哈希（连接间最细粒度打散）' },
	{ value: 'weighted_hash', label: '加权哈希（按权重比例分配桶）' },
	{ value: 'weighted_ecmp', label: '加权 ECMP（未实现内核多路径，自动降级加权哈希）' },
	{ value: 'least_traffic', label: '流量动态均衡（按实时吞吐与剩余容量分配）' },
	{ value: 'least_new_connections', label: '连接动态均衡（按连接负载动态分配）' }
];

var ALGO_INFO = {
	src_ip: '按客户端源 IP 哈希进桶：同一内网主机的所有连接稳定走同一出口，不同客户端按权重比例分布。适合怕多端关联风控的业务，但单台大流量主机不会拆分到多线。',
	src_ip_src_port: '按「源 IP + 源端口」哈希（TCP/UDP 生效；非 TCP/UDP 自动回退按源 IP 哈希）：同一客户端的不同连接可落到不同线路，均衡更细，但同一服务器可能看到来自多 IP 的连接。',
	src_ip_dst_ip: '按「源 IP + 目的 IP」哈希：同一客户端访问同一目的地址保持稳定出口，不同目的地址按权重在多线间展开。兼顾会话稳定与分流均匀。',
	src_ip_dst_ip_dst_port: '按「源 IP + 目的 IP + 目的端口」哈希（非 TCP/UDP 回退地址对哈希）：比地址对更细，访问同一机房不同端口服务的流量也能分散。',
	full_five_tuple: '按协议、源/目的地址、源/目的端口五元组哈希（非 TCP/UDP 回退地址对哈希）：连接间分散最充分；若业务强依赖「同一客户端固定 IP」请改用源地址哈希。',
	weighted_hash: '按源 + 目的地址哈希进桶，桶数严格按各线有效权重比例分配（降级线路权重自动减半，维护/仅观察线路为 0）。权重是最直接、可预期的比例分配依据。',
	weighted_ecmp: '诚实说明：本版本未实现独立的内核多路径（nexthop ECMP）下发。选择该项后，数据面会真实降级为「加权哈希」生成桶规则并显示降级提示，不会留下空桶导致退回系统默认路由。',
	least_traffic: '流量动态均衡：按各线实时吞吐分配桶。填了带宽上限（下行/上行 kbps）时按带宽利用率算剩余空间；未填带宽上限也能按各线流量相对权重的压力自动分配。已建立连接默认保持原出口。',
	least_new_connections: '连接动态均衡：按各线并发连接压力分配新建连接的桶。设了「单线连接数上限」时按上限利用率算；未设上限时按各线并发连接相对权重的压力算。要求 conntrack 已完成至少两轮采样，否则暂退回静态权重。'
};

function call(method, params) {
	/* params 必须作为模板声明：本机 LuCI 的 rpc.declare 只把模板里
	 * 出现的键装进请求，缺了模板实参会被整个丢弃（真机实测）。 */
	return rpc.declare({ object: 'smartmwan', method: method, params: params, reject: true });
}

function fmtClock(ms) {
	if (!ms)
		return '';
	var d = new Date(ms);
	function pad(n) { return (n < 10 ? '0' : '') + n; }
	return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
}

function historyNode(items) {
	items = items || [];
	if (!items.length)
		return E('p', { 'class': 'smw-muted' }, [ '暂无桶图变更记录（桶图或失效槽位未发生过变化）' ]);
	return E('ul', { 'class': 'smw-history-list' }, items.map(function(it) {
		var t = typeof it === 'string' ? '' : fmtClock(it.at_ms);
		var text = typeof it === 'string' ? it : (it.text || '');
		return E('li', { 'class': 'smw-history-item' }, [
			t ? E('span', { 'class': 'smw-history-time' }, [ t ]) : '',
			E('span', {}, [ text ])
		]);
	}));
}

/* 兼容旧版共享模块缓存:errText 缺失时退化为原始消息,页面不因混缓存崩溃 */
var errText = smartmwan.errText || function(e) { return String(e && e.message || e); };
return view.extend({
	/* 编辑中的草稿：null 表示「还没改过」。只有非 null 才渲染保存栏。 */
	draft: null,

	load: function() {
		return Promise.all([
			call('getBalance')(),
			call('getConfig')()
		]).then(function(rv) {
			return { balance: rv[0], config: rv[1] };
		}).catch(function(e) {
			return { __error: errText(e) };
		});
	},

	render: function(data) {
		var smw = smartmwan;
		var parsed = data && data.__error == null ? smw.parse(data.balance) : null;

		if (data == null || data.__error != null)
			return this.errorBox(data && data.__error);

		if (parsed == null || parsed.state == 'error')
			return E('div', { 'id': ROOT }, smw.states(
				parsed || { state: 'error', error: { message: data && data.__error } },
				{ loadingText: '正在读取均衡状态…' }));

		if (parsed.state != 'ready')
			return E('div', { 'id': ROOT }, smw.states(parsed, { emptyText: '暂无均衡数据' }));

		var b = parsed.data;
		var cfgParsed = smw.parse(data.config);
		this.base = cfgParsed.state == 'ready' ? cfgParsed.data.config : null;
		var self = this;

		var root = E('div', { 'id': ROOT, 'class': 'smw-panel' }, [
			E('h2', {}, [ '负载均衡' ])
		]);

		/* —— 工作模式切换：直接在均衡页一键切换/切回，不必去 JSON 编辑器改 mode —— */
		if (this.base) {
			var gm = this.base.global;
			var curMode = gm.mode || b.mode || 'balance';
			root.appendChild(smw.section('工作模式', [
				E('div', { 'class': 'smw-mode-banner' }, [
					Form.field({
						label: '当前工作模式',
						control: Form.select({
							options: [
								{ value: 'balance', label: '均衡模式（多线按算法与权重共同分流）' },
								{ value: 'failover', label: '主备模式（单线承载，故障自动切换）' }
							],
							value: curMode,
							onchange: function(v) { self.switchMode(v); }
						}),
						help: '切换后立即写盘并触发一轮完整事务；不必手动改 JSON。'
					}).el
				]),
				E('p', { 'class': 'smw-muted' }, [
					'均衡模式：所有非仅观察的健康线路按算法分配新建连接桶；主备模式：同一时刻仅一条活动线路承载普通流量，其余线路待命。'
				])
			]));
			if (curMode !== 'balance') {
				root.appendChild(E('div', { 'class': 'smw-notice' }, [
					E('div', {}, [ '当前生效工作模式是「' + smw.mode(curMode) + '」，桶图与均衡参数暂不参与普通流量接管（由主备活动线路承载）。上方可直接切回「均衡模式」，或前往主备切换页查看切换状态。' ])
				]));
			}
		}

		/* —— 编辑区 —— */
		if (this.base) {
			var g = this.base.global;
			this.algoNote = E('div', { 'class': 'smw-algo-note' }, [
				ALGO_INFO[g.algorithm] || '选择上方算法查看其分流口径与适用边界。'
			]);
			var fields = [
				Form.field({
					label: '负载均衡算法',
					control: Form.select({
						options: ALGORITHMS,
						value: g.algorithm,
						onchange: function(v) {
							if (self.algoNote)
								self.algoNote.textContent = ALGO_INFO[v] || '';
							self.stage(function(d) { d.global.algorithm = v; });
						}
					}),
					help: '哈希类算法按所选字段哈希进桶；动态算法按剩余容量分配桶，重排桶映射时默认不改变已建立连接的标记。'
				}),
				Form.field({
					label: '桶数',
					required: true,
					control: Form.number({
						value: g.buckets, min: 2, max: 64, step: 2,
						onchange: function(v) {
							self.stage(function(d) { d.global.buckets = parseInt(v, 10); });
						}
					}),
					help: '桶数允许范围 2~64（上限 64 桶）。桶越多比例越细，改动会重排新建连接分布。',
					validate: Form.validators.intBetween(2, 64)
				}),
				Form.field({
					label: '会话保持（已建立连接不换出口）',
					control: Form.switch({
						checked: g.conn_sticky !== false,
						onchange: function(v) {
							self.stage(function(d) { d.global.conn_sticky = v; });
						}
					}).el,
					help: '开启后已打标的连接凭 ct mark 继承原出口；关闭后桶重排会让已建连接换出口（可能瞬断）。'
				}),
				Form.field({
					label: '最小重排间隔（毫秒）',
					required: true,
					control: Form.number({
						value: g.rebalance_interval_ms, min: 0, max: 600000, step: 100,
						onchange: function(v) {
							self.stage(function(d) { d.global.rebalance_interval_ms = parseInt(v, 10); });
						}
					}),
					help: '普通动态重排的最小时间间隔（失效线路的桶强制搬离不受此间隔阻塞）。',
					validate: Form.validators.intBetween(0, 600000)
				}),
				Form.field({
					label: '平滑度（千分比，越大越稳）',
					required: true,
					control: Form.number({
						value: g.smoothing_permille != null ? g.smoothing_permille : 700,
						min: 1, max: 999, step: 1,
						onchange: function(v) {
							self.stage(function(d) { d.global.smoothing_permille = parseInt(v, 10); });
						}
					}),
					help: '取值范围 1~999（后端校验不允许 0 或 1000+）：单轮最多搬动 (1000 − 平滑度)‰ 的桶。默认 700 即每轮最多平滑迁移 30%。',
					validate: Form.validators.intBetween(1, 999)
				}),
				Form.field({
					label: '重排优势门槛（千分比）',
					required: true,
					control: Form.number({
						value: g.min_rebalance_advantage_permille != null ? g.min_rebalance_advantage_permille : 150,
						min: 0, max: 1000, step: 10,
						onchange: function(v) {
							self.stage(function(d) { d.global.min_rebalance_advantage_permille = parseInt(v, 10); });
						}
					}),
					help: '目标线路的剩余容量得分至少比源线路高出该比例才搬桶，防止微小负载波动引起抖动。独立于游戏评分滞回（默认 150 = 15%）。',
					validate: Form.validators.intBetween(0, 1000)
				}),
				Form.field({
					label: '单线连接数上限（0 = 不限）',
					required: true,
					control: Form.number({
						value: g.max_connections_per_wan || 0,
						min: 0, max: 100000000, step: 100,
						onchange: function(v) {
							self.stage(function(d) { d.global.max_connections_per_wan = parseInt(v, 10); });
						}
					}),
					help: '主要供连接动态均衡使用：设上限后按「并发连接 / 上限」利用率分配；设为 0 时自动改用相对并发压力，不会退回静态。',
					validate: Form.validators.intBetween(0, 100000000)
				})
			];

			/* 权重：所有均衡算法都按有效权重分配桶比例（后端校验要求 ≥ 1，不再是旧的 0 禁用）。
			 * 仅观察（monitor）线路永不参与桶分配，不给无意义的权重输入。 */
			var wans = this.base.wans || [];
			var nonMonitor = wans.filter(function(w) { return w.role !== 'monitor'; });
			var monitorNames = wans.filter(function(w) { return w.role === 'monitor'; })
				.map(function(w) { return w.name; });
			var weightFields = nonMonitor.map(function(w) {
				return Form.field({
					label: w.name + ' 权重' + (w.enabled ? '' : '（已停用）'),
					required: true,
					control: Form.number({
						value: w.weight || 1, min: 1, max: 1000, step: 1,
						onchange: function(v) {
							self.stage(function(d) {
								for (var i = 0; i < d.wans.length; i++)
									if (d.wans[i].name === w.name)
										d.wans[i].weight = parseInt(v, 10);
							});
						}
					}),
					help: '取值 1~1000（后端校验拒绝 0）。例如 3 与 1 表示该线桶配额约为另一线的 3 倍。',
					validate: Form.validators.intBetween(1, 1000)
				});
			});

			this.fields = fields.concat(weightFields);

			root.appendChild(smw.section('均衡参数', [
				E('div', { 'class': 'smw-form' }, fields.map(function(f) { return f.el; }))
			].concat([ this.algoNote ])));
			var weightChildren = [
				E('div', { 'class': 'smw-form' }, weightFields.map(function(f) { return f.el; })),
				E('p', { 'class': 'smw-muted' }, [
					'所有均衡算法（包括纯哈希算法）均按有效权重比例分配桶数，差别只在哈希输入字段；权重控制的是桶比例而非带宽叠加，单条连接仍只走一条线路。'
				])
			];
			if (monitorNames.length)
				weightChildren.push(E('p', { 'class': 'smw-muted' }, [
					'仅观察（monitor）线路不参与分流：' + monitorNames.join('、')
				]));
			root.appendChild(smw.section('线路权重', weightChildren));
		}

		/* —— 生效情况（只读）：编辑区写的是「意图」，这里显示的是「实际」 —— */
		var statusChildren = [];
		if (b.all_dead)
			statusChildren.push(E('div', { 'class': 'smw-notice smw-notice-bad' }, [
				E('strong', {}, [ '无可用分流线路：桶图当前全为 0（不标记），普通流量走系统默认路由（main 表）。' ])
			]));
		if (b.applied_ok === false)
			statusChildren.push(E('div', { 'class': 'smw-notice smw-notice-bad' }, [
				E('strong', {}, [ '最近一次内核下发未成功或未确认：当前内核规则可能与桶图显示不一致。' ]),
				b.last_error ? E('span', {}, [ '回执错误：' + b.last_error ]) : ''
			]));
		if (b.algorithm !== b.configured_algorithm)
			statusChildren.push(E('div', { 'class': 'smw-notice' }, [
				E('span', {}, [
					'配置算法「' + smw.algorithm(b.configured_algorithm) + '」已按数据面能力降级为「' +
					smw.algorithm(b.algorithm) + '」下发桶规则（非故障漏配）。'
				])
			]));
		statusChildren.push(smw.kv([
			[ '生效模式', smw.mode(b.mode || 'balance') ],
			[ '生效算法', smw.algorithm(b.algorithm) + (b.algorithm !== b.configured_algorithm ? '（已降级）' : '') ],
			[ '配置算法', smw.algorithm(b.configured_algorithm) ],
			[ '决策依据', b.reason || '—' ],
			[ '桶数', String(b.buckets_total) ],
			[ '上轮搬动', String(b.moved || 0) + ' 桶' ],
			[ '平滑系数', b.smoothing_permille != null ? (b.smoothing_permille / 1000).toFixed(2) : '—' ],
			[ '哈希种子', '0x' + (b.hash_seed || 0).toString(16) ],
			[ '算法说明', b.limitations || '—' ]
		]));
		if (b.notes && b.notes.length)
			statusChildren.push(smw.notes(b.notes));
		root.appendChild(smw.section('当前生效', statusChildren));

		if (b.share_permille && b.share_permille.length) {
			root.appendChild(smw.section('各线桶配额占比', [
				E('div', { 'class': 'smw-bars' },
					b.share_permille.map(function(r) {
						return E('div', { 'class': 'smw-bar-row' }, [
							E('span', { 'class': 'smw-bar-label' }, [ r.wan ]),
							E('span', { 'class': 'smw-bar-track' },
								E('span', {
									'class': 'smw-bar-fill',
									'style': 'width:' + (r.permille / 10) + '%'
								})),
							E('span', { 'class': 'smw-bar-value' }, [ (r.permille / 10).toFixed(1) + '%' ])
						]);
					})
				)
			]));
		}

		if (b.buckets && b.buckets.length) {
			root.appendChild(smw.section('桶图（槽位）', [
				E('div', { 'class': 'smw-bucketmap' },
					b.buckets.map(function(slot, i) {
						return E('span', { 'class': 'smw-bucket' + (slot ? '' : ' smw-bucket-zero') },
							[ String(i) + '→' + (slot || '—') ]);
					})
				),
				E('p', { 'class': 'smw-muted' }, [
					'格式：桶号→槽位（槽位编号见线路页）；— 表示该桶不标记、走系统默认路由。桶哈希带种子，映射关系确定可复现。'
				])
			]));
		}

		root.appendChild(smw.section('最近桶图变更记录', [ historyNode(b.history || []) ]));

		/* —— 保存栏：只在真的改过之后出现 —— */
		this.slot = E('div', {});
		root.appendChild(this.slot);
		this.renderActions();

		return root;
	},

	/** 工作模式切换：走专门 RPC（写盘 + 主循环事务下发）。 */
	switchMode: function(mode) {
		var self = this;
		call('switchMode', { mode: '' })({ mode: mode }).then(function(env) {
			var d = env && env.data;
			var txFailed = d && (d.applied === false || (d.receipt && d.receipt.ok === false));
			if (env && env.ok && d && (d.changed || d.saved) && !txFailed) {
				smartmwan.notify(E('p', [
					'已切换到「' + smartmwan.mode(mode) + '」模式并完成事务下发'
				]), 'success');
			} else if (env && env.ok && d && !d.changed && !d.saved && !txFailed) {
				smartmwan.notify(E('p', [ d.note || '工作模式未变化' ]), 'info');
			} else {
				smartmwan.notify(E('p', [
					'模式切换未成功完成：' + ((d && d.receipt && (d.receipt.error || d.receipt.summary)) ||
						(d && d.note) || (env && env.error && env.error.message) || '事务未提交')
				]), txFailed ? 'warning' : 'error');
			}
			smartmwan.refresh(self, ROOT);
		}).catch(function(e) {
			smartmwan.notify(E('p', [ '模式切换失败：' + errText(e) ]), 'error');
			smartmwan.refresh(self, ROOT);
		});
	},

	/** 把一次改动写进草稿（不改 this.base，避免「取消」无从恢复）。 */
	stage: function(fn) {
		if (this.draft == null)
			this.draft = JSON.parse(JSON.stringify(this.base));
		fn(this.draft);
		this.renderActions();
	},

	renderActions: function() {
		var self = this;
		if (this.slot == null)
			return;
		/* 清空后重建：LuCI 没有内建的重绘，局部替换要自己来。 */
		while (this.slot.firstChild)
			this.slot.removeChild(this.slot.firstChild);

		if (this.draft == null)
			return;

		this.slot.appendChild(smartmwan.dirty('有未保存的修改（保存并应用后才会下发到内核）', [
			smartmwan.button('保存', {
				variant: 'text',
				click: ui.createHandlerFn(self, 'saveConfig', false)
			}),
			smartmwan.button('保存并应用', {
				variant: 'filled',
				click: ui.createHandlerFn(self, 'saveConfig', true)
			}),
			smartmwan.button('放弃修改', {
				variant: 'outlined',
				click: function() { self.draft = null; self.renderActions(); }
			})
		]));
	},

	/** 保存（写盘）。applyAfter 为真时再触发一次完整事务。 */
	/* 不叫 handleSave：那是 LuCI 表单视图的保留钩子，占用它会凭空多出一个
	 * 全局「保存」按钮，语义与本页的「保存并应用」完全不同。 */
	saveConfig: function(applyAfter) {
		var self = this;
		var check = Form.validate(this.fields || []);
		if (!check.ok) {
			smartmwan.notify(E('p', [ '有字段填写不合法，请先修正标红的输入框。' ]), 'warning');
			return;
		}
		var cfg = this.draft || this.base;
		call('save', { config: {} })({ config: cfg }).then(function(env) {
			if (!env || !env.ok) {
				smartmwan.notify(E('p', [
					'保存失败：' + ((env && env.error && env.error.message) || '未知错误')
				]), 'error');
				return null;
			}
			var changes = (env.data && env.data.changes) || [];
			var listNode = changes.length
				? E('div', { 'class': 'smw-change-list' }, [
					E('div', { 'class': 'smw-muted' }, [ '已写盘（' + changes.length + ' 项变更）' ]),
					E('ul', { 'class': 'smw-notes' }, changes.map(function(c) {
						return E('li', {}, [ c.path + '：' + c.old + ' → ' + c.new ]);
					}))
				])
				: E('span', {}, [ '已写盘（无字段差异）' ]);
			smartmwan.notify(listNode, 'success');
			self.draft = null;
			self.base = cfg;
			self.renderActions();
			if (applyAfter)
				return call('apply')();
			return null;
		}).then(function(env) {
			if (env == null)
				return;
			if (env.ok) {
				var r = env.data || {};
				smartmwan.notify(E('p', [
					'事务 ' + (r.id || '—') + '：' +
					(r.ok ? (r.changed ? '已提交' : '无变更（幂等复核通过）') : ('未提交' + (r.error ? '：' + r.error : (r.summary ? '（' + r.summary + '）' : ''))))
				]), r.ok ? 'info' : 'warning');
			} else {
				smartmwan.notify(E('p', [
					'应用失败：' + ((env.error && env.error.message) || '未知错误')
				]), 'error');
			}
			smartmwan.refresh(self, ROOT);
		}).catch(function(e) {
			smartmwan.notify(E('p', [ 'RPC 失败：' + errText(e) ]), 'error');
		});
	},

	errorBox: function(msg) {
		return E('div', { 'id': ROOT, 'class': 'smw-state smw-state-error' }, [
			E('strong', {}, [ 'RPC 失败：' ]),
			E('span', {}, [ msg || '无法读取均衡状态' ])
		]);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
