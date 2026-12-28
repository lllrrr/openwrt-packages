'use strict';
/*
 * smartmwan —— 主备切换视图（零 Lua）
 * 数据源：smartmwan.getFailover / getConfig；
 * 写操作：switchMode / setPrimary / setBackupOrder / failback / forceWan / releaseForced / save（+ apply）。
 *
 * 强制切换有二次确认（Modal Bottom Sheet，与后端 require_confirm 语义一致）。
 * 「立即回切到主线路」是一次性动作：不写持久 forced 标记，主线路此刻不够格
 * 就如实不切，也不会留下将来悄悄生效的指令。
 */
'require smartmwan';
'require view';
'require rpc';
'require ui';
'require fs';

var ROOT = 'smw-failover-root';

var Form = smartmwan.ui.Form;

var FAILBACKS = [
	{ value: 'auto', label: '自动回切（满足稳定时长、预热与连续成功条件后切回）' },
	{ value: 'manual', label: '手动回切（主线路恢复后仍保持当前备用，不自动切回）' }
];

var GAME_POLICIES = [
	{ value: 'follow', label: '跟随主备（follow：游戏与普通流量同走活动线路）' },
	{ value: 'exception', label: '游戏例外择优（exception：允许游戏跨线选低延迟，普通流量严格主备）' }
];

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
		return E('p', { 'class': 'smw-muted' }, [ '暂无切换与状态变更记录' ]);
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
	draft: null,

	load: function() {
		return Promise.all([
			call('getFailover')(),
			call('getConfig')(),
			/* 网口清单：fs.list 走 rpcd-mod-file（luci-base ACL 必授），
			 * 不走 network.getDevices —— 后者依赖的 network ubus 方法在本机
			 * ACL 未授，且 initNetworkState 会记忆化失败状态。 */
			fs.list('/sys/class/net')
		]).then(function(rv) {
			return {
				failover: rv[0],
				config: rv[1],
				devices: (rv[2] || []).filter(function(e) { return e.type !== 'file'; })
					.map(function(e) { return e.name; })
					.filter(function(n) { return n && n !== 'lo'; })
			};
		}).catch(function(e) {
			return { __error: errText(e) };
		});
	},

	render: function(data) {
		var smw = smartmwan;
		if (data == null || data.__error != null)
			return this.errorBox(data && data.__error);

		var parsed = smw.parse(data.failover);
		if (parsed.state == 'error')
			return E('div', { 'id': ROOT }, smw.states(parsed, {
				loadingText: '正在读取主备状态…'
			}));
		if (parsed.state != 'ready')
			return E('div', { 'id': ROOT }, smw.states(parsed, { emptyText: '暂无主备数据' }));

		var f = parsed.data;
		var cfgParsed = smw.parse(data.config);
		this.base = cfgParsed.state == 'ready' ? cfgParsed.data.config : null;
		var self = this;
		var root = E('div', { 'id': ROOT, 'class': 'smw-panel' }, [
			E('h2', {}, [ '主备切换' ])
		]);

		var g = this.base ? this.base.global : null;
		var wans = this.base ? (this.base.wans || []) : [];
		var curMode = g ? (g.mode || f.mode || 'failover') : (f.mode || 'failover');

		/* —— 工作模式一键切换 —— */
		root.appendChild(smw.section('工作模式', [
			E('div', { 'class': 'smw-mode-banner' }, [
				Form.field({
					label: '当前工作模式',
					control: Form.select({
						options: [
							{ value: 'failover', label: '主备模式（单线承载，故障自动切换）' },
							{ value: 'balance', label: '均衡模式（多线按算法与权重共同分流）' }
						],
						value: curMode,
						onchange: function(v) { self.switchMode(v); }
					}),
					help: '切换后立即写盘并触发一轮完整事务下发内核。'
				}).el
			]),
			E('p', { 'class': 'smw-muted' }, [
				'主备模式下普通流量同一时刻只走「活动线路」；游戏是否允许跨线走更优链路见下方「游戏流量策略」。'
			])
		]));
		if (curMode !== 'failover') {
			root.appendChild(E('div', { 'class': 'smw-notice' }, [
				E('div', {}, [
					'当前生效工作模式是「' + smw.mode(curMode) + '」，普通流量按负载均衡算法分流，不执行单线主备接管。上方可直接切换到「主备模式」。'
				])
			]));
		}

		/* —— 现状（只读） —— */
		var statusChildren = [];
		if (f.all_dead)
			statusChildren.push(E('div', { 'class': 'smw-notice smw-notice-bad' }, [
				E('strong', {}, [ '全部参与主备的线路当前均不可用（all_dead）：活动线路为空，插件不标记流量，退回系统默认路由。' ])
			]));
		if (f.applied_ok === false)
			statusChildren.push(E('div', { 'class': 'smw-notice smw-notice-bad' }, [
				E('strong', {}, [ '最近一次内核下发未成功：内核实际出口可能与页面显示的活动线路不一致。' ]),
				f.last_error ? E('span', {}, [ '回执错误：' + f.last_error ]) : ''
			]));
		statusChildren.push(smw.kv([
			[ '当前工作模式', smw.mode(f.mode || curMode) ],
			[ '活动线路', f.active || '无（不分流）' ],
			[ '配置主线路', f.primary || '自动（按主角色与优先级）' ],
			[ '强制指定', f.forced ? (f.forced + '（持久强制中，不会自动回切）') : '无' ],
			[ '待命线路', f.standby && f.standby.length ? f.standby.join('、') : '无其它可用待命线路' ],
			[ '等待回切', f.waiting ? (f.waiting.wan + '：' + f.waiting.reason) : '—' ],
			[ '最近决策依据', f.reason || '—' ],
			[ '上次切换', f.last_switch_ms ? smartmwan.ago(f.last_switch_ms) : '从未切换' ]
		]));
		statusChildren.push(E('h4', {}, [ '当前主备接管顺序（与调度器同源）' ]));
		var wanByName = {};
		wans.forEach(function(w) { wanByName[w.name] = w; });
		var orderList = (f.order || []).map(function(n, idx) {
			var tag = idx === 0 ? '主位' : '备 ' + idx;
			var meta = wanByName[n];
			var extra = meta && !meta.enabled ? '（已停用）' : '';
			return E('li', { 'class': 'smw-order-row' }, [
				E('span', { 'class': 'smw-badge ' + (idx === 0 ? 'smw-badge-info' : 'smw-badge-muted') }, [ tag ]),
				E('span', {}, [ ' ' + n + extra + (n === f.active ? ' ' : '') ]),
				n === f.active ? E('span', { 'class': 'smw-badge smw-badge-ok' }, [ '当前活动' ]) : ''
			]);
		});
		statusChildren.push(E('ol', { 'class': 'smw-order' },
			orderList.length ? orderList : [ E('li', { 'class': 'smw-muted' }, [ '暂无可参与主备的线路' ]) ]));
		var monitorNames = wans.filter(function(w) { return w.role === 'monitor'; })
			.map(function(w) { return w.name; });
		if (monitorNames.length)
			statusChildren.push(E('p', { 'class': 'smw-muted' }, [
				'仅观察（monitor）线路永不参与接管，也不会出现在上面的主备顺序中：' + monitorNames.join('、')
			]));
		if (f.notes && f.notes.length)
			statusChildren.push(smw.notes(f.notes));
		root.appendChild(smw.section('当前状态', statusChildren));

		/* —— 编辑区 —— */
		if (this.base) {
			/* 主线路：非 monitor、未停用线路可选；仅观察/停用线路显示但禁用并写明原因。 */
			var primaryOptions = [ { value: '', label: '自动（按 primary 角色 → priority 数值 → 名称排序）' } ];
			wans.forEach(function(w) {
				var dis = w.role === 'monitor' || !w.enabled || g.backup_order && g.backup_order.indexOf(w.name) >= 0;
				var suffix = w.role === 'monitor' ? '（仅观察，不可选）' :
					(!w.enabled ? '（已停用，不可选）' : '') +
					(w.name !== g.primary && g.backup_order && g.backup_order.indexOf(w.name) >= 0 ? '（已在备用列表）' : '');
				primaryOptions.push({ value: w.name, label: w.name + suffix, disabled: dis });
			});
			root.appendChild(smw.section('主线路', [
				E('div', { 'class': 'smw-form' }, [
					Form.field({
						label: '主线路',
						control: Form.select({
							options: primaryOptions,
							value: g.primary || '',
							onchange: function(v) { self.setPrimary(v); }
						}),
						help: '改动立即写盘并触发事务。选择「自动」时优先取角色为 primary 的启用线路，再按 priority 数值小者优先。已在备用列表中的线路需先调整备用顺位才能设为主。'
					}).el
				])
			]));

			/* 备用顺序：候选排除主线路与 monitor 仅观察线路。 */
			var backupCandidates = wans.filter(function(w) {
				return w.role !== 'monitor' && w.name !== g.primary && w.role !== 'primary';
			});
			var bo = g.backup_order || [];
			var maxPos = Math.max(backupCandidates.length, bo.length, 1);
			var orderFields = backupCandidates.map(function(w) {
				var idx = bo.indexOf(w.name);
				return Form.field({
					label: w.name + ' 备用顺位',
					control: Form.select({
						options: [ { value: '', label: '自动顺延（排在显式备用之后）' } ].concat(
							Array.apply(null, { length: maxPos }).map(function(_, i) {
								return { value: String(i + 1), label: '第 ' + (i + 1) + ' 顺位' };
							})
						),
						value: idx < 0 ? '' : String(idx + 1),
						onchange: function(v) {
							self.reorder(w.name, v === '' ? NaN : parseInt(v, 10));
						}
					}),
					help: idx < 0
						? '未显式指定：会在显式备用之后按优先级自动补齐接管'
						: '当前第 ' + (idx + 1) + ' 顺位，改选后即时写盘并下发'
				});
			});
			var orderFormChildren = orderFields.length
				? [ E('div', { 'class': 'smw-form' }, orderFields.map(function(f) { return f.el; })) ]
				: [ E('p', { 'class': 'smw-muted' }, [ '暂无可作为备用的其它线路。' ]) ];
			root.appendChild(smw.section('备用顺序', orderFormChildren.concat([
				E('p', { 'class': 'smw-muted' }, [
					'接管顺序：主线路 → 上方显式备用顺位 → 其余普通线路（非 monitor）按「启用优先、priority 数值小优先、名称字典序」自动补齐。'
				]),
				E('p', { 'class': 'smw-muted' }, [
					'注意：「自动顺延」不是排除该线路——若完全不希望某条线接管普通流量，请在配置页把其角色改为「仅观察（monitor）」或停用。'
				])
			])));

			/* 接管优先级 priority：直接在本页可调，无需去 JSON 编辑器。 */
			var prioWans = wans.filter(function(w) { return w.role !== 'monitor'; });
			var prioFields = prioWans.map(function(w) {
				return Form.field({
					label: w.name + ' 优先级 priority',
					required: true,
					control: Form.number({
						value: w.priority != null ? w.priority : 100, min: 0, max: 65535, step: 10,
						onchange: function(v) {
							self.stage(function(d) {
								for (var i = 0; i < d.wans.length; i++)
									if (d.wans[i].name === w.name)
										d.wans[i].priority = parseInt(v, 10);
							});
						}
					}),
					help: '数值越小越优先（默认 100）。在未显式写进主/备顺序的自动补齐阶段生效；显式主线路和备用顺位始终优先。',
					validate: Form.validators.intBetween(0, 65535)
				});
			});

			var deviceFields = wans.map(function(w) {
				return Form.field({
					label: w.name + ' 网口',
					control: Form.select({
						options: [ { value: '', label: '自动（跟随 netifd）' } ].concat(
							(data.devices || []).map(function(d) {
								return { value: d, label: d + (d === (w.device || '') ? '（当前）' : '') };
							})
						),
						value: w.device || '',
						onchange: function(v) {
							self.stage(function(d) {
								for (var i = 0; i < d.wans.length; i++)
									if (d.wans[i].name === w.name)
										d.wans[i].device = v;
							});
						}
					}),
					help: '留空 = 跟随 netifd 自动识别；手动绑定后该线路固定使用所选网口，自动探测不再改写。'
				});
			});
			root.appendChild(smw.section('网口绑定', [
				E('div', { 'class': 'smw-form' }, deviceFields.map(function(f) { return f.el; })),
				E('p', { 'class': 'smw-muted' }, [
					'网口绑定改动先进入草稿，点「保存并应用」后下发；应用后线路按新网口重新探测。'
				])
			]));

			/* 回切与游戏策略：多字段，走草稿 + save（+ apply）。 */
			var fbFields = [
				Form.field({
					label: '回切方式',
					control: Form.select({
						options: FAILBACKS,
						value: g.failback || 'auto',
						onchange: function(v) {
							self.stage(function(d) { d.global.failback = v; });
						}
					}),
					help: '手动方式下主线路恢复也不会自动切回，保持当前备用线直到你手动切回或当前线故障。'
				}),
				Form.field({
					label: '游戏流量策略',
					control: Form.select({
						options: GAME_POLICIES,
						value: g.game_policy || 'follow',
						onchange: function(v) {
							self.stage(function(d) { d.global.game_policy = v; });
						}
					}),
					help: 'follow：游戏与普通流量一样严格跟随活动主备线路；exception：命中游戏规则的流量可跨线路择优走低延迟线路，普通流量仍严格主备。'
				}),
				Form.field({
					label: '回切延迟（毫秒）',
					required: true,
					control: Form.number({
						value: g.failback_delay_ms, min: 0, max: 3600000, step: 1000,
						onchange: function(v) {
							self.stage(function(d) { d.global.failback_delay_ms = parseInt(v, 10); });
						}
					}),
					help: '主线路恢复健康状态后还需持续稳定这么久才回切；建议 ≥30000，避免抖动来回切。',
					validate: Form.validators.intBetween(0, 3600000)
				}),
				Form.field({
					label: '连续成功次数',
					required: true,
					control: Form.number({
						value: g.failback_success_threshold, min: 1, max: 100,
						onchange: function(v) {
							self.stage(function(d) { d.global.failback_success_threshold = parseInt(v, 10); });
						}
					}),
					help: '自动回切前要求主线路连续探测成功的最少次数（此外还须处于 HEALTHY 且预热结束）。',
					validate: Form.validators.intBetween(1, 100)
				}),
				Form.field({
					label: '最小自动回切间隔（毫秒）',
					required: true,
					control: Form.number({
						value: g.min_switch_interval_ms, min: 0, max: 3600000, step: 1000,
						onchange: function(v) {
							self.stage(function(d) { d.global.min_switch_interval_ms = parseInt(v, 10); });
						}
					}),
					help: '只约束「自动回切」两次出口变更的最小间隔；故障切出、强制切换与手动立即回切为保业务优先立即执行，不受此间隔阻塞。',
					validate: Form.validators.intBetween(0, 3600000)
				})
			];
			this.fields = fbFields.concat(prioFields);
			root.appendChild(smw.section('回切与游戏策略', [
				E('div', { 'class': 'smw-form' }, fbFields.map(function(f) { return f.el; }))
			]));
			root.appendChild(smw.section('自动补齐优先级（priority）', [
				E('div', { 'class': 'smw-form' }, prioFields.map(function(f) { return f.el; }))
			]));
		}

		/* —— 操作区 —— */
		var actions = [];
		var enabledNames = {};
		wans.forEach(function(w) { enabledNames[w.name] = !!w.enabled; });
		if (f.forced) {
			actions.push(smartmwan.button('取消强制，回到自动决策', {
				variant: 'outlined',
				click: ui.createHandlerFn(this, 'handleRelease')
			}));
		} else {
			/* 只在「已配主线路且当前不在主线路」时展示立即回切按钮，避免无意义点击。 */
			if (f.primary && f.active !== f.primary) {
				actions.push(smartmwan.button('立即回切到主线路', {
					variant: 'filled',
					click: ui.createHandlerFn(this, 'handleFailback')
				}));
			}
			(f.order || []).filter(function(n) {
				return n !== f.active && enabledNames[n] !== false;
			}).forEach(function(n) {
				actions.push(smartmwan.button('强制切换到 ' + n, {
					variant: 'tonal',
					click: ui.createHandlerFn(self, 'handleForce', n)
				}));
			});
		}
		var actionHints = [
			'强制切换（持久）：全部普通流量切到指定线路，需二次确认；若目标暂不可用，指令保留到其恢复后生效，之后也不会自动回切。',
			'立即回切（一次性）：只把出口切回配置主线路一次，不写入持久强制标记——主线路再次故障时仍会按顺序自动切出。若主线路不够格则如实不切、不留指令。'
		];
		if (!f.forced && !f.primary)
			actionHints.push('当前未指定主线路：页面按自动顺序接管，可先在上方「主线路」下拉中选定主线路后即可使用一键回切。');
		root.appendChild(smw.section('操作', [
			E('div', { 'class': 'smw-actions' }, actions),
			E('div', { 'class': 'smw-notes-block' },
				actionHints.map(function(t) { return E('p', { 'class': 'smw-muted' }, [ t ]); }))
		]));

		root.appendChild(smw.section('最近切换与状态变更记录', [ historyNode(f.history || []) ]));

		/* 草稿保存栏 */
		this.slot = E('div', {});
		root.appendChild(this.slot);
		this.renderActions();

		return root;
	},

	/* ---------- 编辑辅助 ---------- */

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

	/** 改主线路：单个字段，走专门的 RPC。空字符串 = 清除显式主线路回自动排序。 */
	setPrimary: function(wan) {
		var self = this;
		call('setPrimary', { wan: '' })({ wan: wan }).then(function(env) {
			/* 便捷设置返回 {changed, saved, applied, change, receipt}：
			 * 已写盘不等于已下发，receipt.ok=false 时按未成功提示。 */
			var d = env && env.data;
			var txFailed = d && (d.applied === false || (d.receipt && d.receipt.ok === false));
			if (env && env.ok && d && (d.changed || d.saved) && !txFailed) {
				smartmwan.notify(E('p', [
					wan ? ('主线路已设为 ' + wan) : '已清除显式主线路，回到按角色/优先级自动排序'
				]), 'success');
			} else if (env && env.ok && d && !d.changed && !d.saved && !txFailed) {
				smartmwan.notify(E('p', [ d.note || '主线路未变化' ]), 'info');
			} else {
				smartmwan.notify(E('p', [
					'设置未完全生效（配置已写盘）：' + ((d && d.receipt && (d.receipt.error || d.receipt.summary)) ||
						(env && env.error && env.error.message) || (d && d.note) || '事务未提交')
				]), txFailed ? 'warning' : 'error');
			}
			smartmwan.refresh(self, ROOT);
		}).catch(function(e) {
			smartmwan.notify(E('p', [ 'RPC 失败：' + errText(e) ]), 'error');
			smartmwan.refresh(self, ROOT);
		});
	},

	/** 备用顺序：把某条线路放到第 n 位；序号留空 = 移出显式列表（末尾自动顺延）。
	 * 后端 setBackupOrder 拒绝空数组，因此最后一条显式备用不能清空，前端先拦截。 */
	reorder: function(wan, pos) {
		var self = this;
		var cur = (this.base.global.backup_order || []).slice();
		var without = cur.filter(function(n) { return n !== wan; });
		if (pos != null && !isNaN(pos) && pos >= 1)
			without.splice(Math.max(0, Math.min(pos - 1, without.length)), 0, wan);
		if (!pos || isNaN(pos)) {
			if (cur.indexOf(wan) < 0) {
				smartmwan.notify(E('p', [ wan + ' 本就不在显式备用列表中（当前已是自动顺延）' ]), 'info');
				smartmwan.refresh(self, ROOT);
				return;
			}
		}
		if (!without.length) {
			smartmwan.notify(E('p', [
				'无法清空唯一的显式备用顺位：如需让它自动按优先级排序，请先为另一条线路指定备用顺位后再调整它。'
			]), 'warning');
			smartmwan.refresh(self, ROOT);
			return;
		}
		call('setBackupOrder', { order: [] })({ order: without }).then(function(env) {
			var d = env && env.data;
			var txFailed = d && (d.applied === false || (d.receipt && d.receipt.ok === false));
			if (env && env.ok && d && (d.changed || d.saved) && !txFailed) {
				smartmwan.notify(E('p', [
					(d.change || ('备用顺序已更新：' + without.join(' → '))) + '（其余线路自动顺延）'
				]), 'success');
			}
			else if (txFailed) {
				smartmwan.notify(E('p', [
					'备用顺序已写盘，但下发未成功：' + ((d.receipt && (d.receipt.error || d.receipt.summary)) || '事务未提交')
				]), 'warning');
			}
			else if (env && env.ok && d) {
				smartmwan.notify(E('p', [ d.note || '顺序未变化（与当前一致）' ]), 'info');
			}
			else {
				smartmwan.notify(E('p', [
					'设置失败：' + ((env && env.error && env.error.message) || errText(env && env.error))
				]), 'error');
			}
			smartmwan.refresh(self, ROOT);
		}).catch(function(e) {
			smartmwan.notify(E('p', [ 'RPC 失败：' + errText(e) ]), 'error');
			smartmwan.refresh(self, ROOT);
		});
	},

	/* ---------- 写操作 ---------- */

	handleFailback: function() {
		var self = this;
		call('failback')({}).then(function(env) {
			if (!env || !env.ok) {
				smartmwan.notify(E('p', [
					'回切失败：' + ((env && env.error && env.error.message) || '未知错误')
				]), 'error');
				return;
			}
			var d = env.data || {};
			if (d.switched && !(d.receipt && d.receipt.ok === false))
				smartmwan.notify(E('p', [
					'已一次性切回主线路 ' + (d.primary || '') + '（未留下持久强制标记）'
				]), 'success');
			else if (d.already_active)
				smartmwan.notify(E('p', [ d.reason || '当前已在主线路上' ]), 'info');
			else
				smartmwan.notify(E('p', [
					'未回切：' + (d.reason || (d.receipt && (d.receipt.error || d.receipt.summary)) ||
						d.note || '主线路当前不可用作活动线路')
				]), 'warning');
			smartmwan.refresh(self, ROOT);
		}).catch(function(e) {
			smartmwan.notify(E('p', [ 'RPC 失败：' + errText(e) ]), 'error');
		});
	},

	handleForce: function(wan) {
		var self = this;
		smartmwan.confirm({
			title: '强制切换线路',
			message: '确认把全部普通流量强制切换到 ' + wan + ' ？',
			details: [
				'目标暂不可用时指令会保留，恢复后自动生效。',
				'强制期间主线路恢复健康也不会自动回切；点「取消强制，回到自动决策」解除。'
			],
			confirmText: '确认切换'
		}).then(function(ok) {
			if (!ok)
				return;
			call('forceWan', { wan: '', confirm: true })({ wan: wan, confirm: true }).then(function(env) {
				if (env && env.ok && env.data && env.data.ok)
					smartmwan.notify(E('p', [
						'已提交强制切换（事务 ' + (env.data.id || '—') + '）'
					]), 'success');
				else
					smartmwan.notify(E('p', [
						'强制切换未生效：' + ((env && env.data && (env.data.error || env.data.summary)) ||
							(env && env.error && env.error.message) || '未知错误')
					]), 'error');
				smartmwan.refresh(self, ROOT);
			}).catch(function(e) {
				smartmwan.notify(E('p', [ 'RPC 失败：' + errText(e) ]), 'error');
			});
		});
	},

	handleRelease: function() {
		var self = this;
		call('releaseForced')({}).then(function(env) {
			if (env && env.ok && env.data && env.data.ok)
				smartmwan.notify(E('p', [ '已取消强制，回到自动决策（活动线路按回切规则决定何时调整）' ]), 'success');
			else
				smartmwan.notify(E('p', [
					'取消强制未成功：' + ((env && env.data && (env.data.error || env.data.summary)) ||
						(env && env.error && env.error.message) || '未知错误')
				]), 'error');
			smartmwan.refresh(self, ROOT);
		}).catch(function(e) {
			smartmwan.notify(E('p', [ 'RPC 失败：' + errText(e) ]), 'error');
		});
	},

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
			smartmwan.notify(E('p', [
				'已写盘（' + ((env.data && env.data.changes) || []).length + ' 项变更）'
			]), 'info');
			self.draft = null;
			self.base = cfg;
			self.renderActions();
			return applyAfter ? call('apply')() : null;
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
					'应用失败：' + errText(env.error)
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
			E('span', {}, [ msg || '无法读取主备状态' ])
		]);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
