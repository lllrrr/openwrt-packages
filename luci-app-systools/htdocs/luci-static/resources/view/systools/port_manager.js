'use strict';
'require view';
'require systools.kit as kit';
'require ui';

var SH = '/usr/libexec/systools/port_manager.sh';

function parse(txt) {
	var ports = [], name = null, o = { ports: ports };

	(txt || '').split(/\r?\n/).forEach(function (line) {
		if (line.indexOf('===') === 0) return;
		var i = line.indexOf('=');
		if (i <= 0) return;
		var k = line.slice(0, i), v = line.slice(i + 1);

		var m = k.match(/^port_(.+)_(role|speed|carrier)$/);
		if (m) {
			if (name !== m[1]) {
				name = m[1];
				ports.push({ name: name, role: 'unused', speed: '', carrier: 'down' });
			}
			ports[ports.length - 1][m[2]] = v;
			return;
		}
		o[k] = v;
	});

	return o;
}

var ROLE = { wan: [ 'WAN', 'info' ], lan: [ 'LAN', 'ok' ], unused: [ '未使用', 'muted' ] };

return view.extend({
	load: function () {
		return kit.run(SH, [ 'status' ]).then(function (r) { return parse(r.out); });
	},

	render: function (st) {
		var all = (st.all_ports || '').split(/\s+/).filter(Boolean);
		var lan = (st.lan_ports || '').split(/\s+/).filter(Boolean);
		var pending = st.pending_rollback === 'yes';

		/* apply/default/rollback 都会重启网络：响应先回来，页面自己等
		 * LuCI 重新能访问了再刷新（kit.waitAndReload 内部轮询，不靠固定秒数）。 */
		function act(args, okText) {
			return kit.exec(SH, args).then(function () {
				kit.notify('ok', okText);
				kit.waitAndReload();
			});
		}

		/* ---------- 端口表 ---------- */
		var rows = st.ports.map(function (p) {
			var r = ROLE[p.role] || ROLE.unused;
			return E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td' }, [ E('strong', {}, [ p.name ]) ]),
				E('td', { 'class': 'td' }, [ kit.badge(r[0], r[1]) ]),
				E('td', { 'class': 'td' }, [
					kit.badge(p.carrier === 'up' ? '已连接' : '未连接', p.carrier === 'up' ? 'ok' : 'muted')
				]),
				E('td', { 'class': 'td' }, [ /^[0-9]+$/.test(p.speed || '') && p.speed !== '0'
					? p.speed + ' Mbps' : '—' ])
			]);
		});

		/* ---------- 重分配 ---------- */
		/* 当前 WAN 口不在探测到的端口列表里时（配置写的是别的名字），
		 * 不能什么都不做——select 会默认选中第一项，一点「应用」就把 WAN 改掉了。
		 * 这种情况补一个空选项，强制用户自己选。 */
		var wanOpts = all.map(function (p) { return [ p, p ]; });
		if (st.wan_port && all.indexOf(st.wan_port) < 0)
			wanOpts = [ [ '', '— 当前配置的 ' + st.wan_port + ' 不在端口列表里，请选择 —' ] ].concat(wanOpts);
		var wanSel = kit.selectInput({ value: st.wan_port || '' }, wanOpts);

		var lanBoxes = all.map(function (p) {
			var cb = E('input', { 'type': 'checkbox', 'value': p });
			if (lan.indexOf(p) >= 0) cb.checked = true;
			return E('label', {
				'style': 'display:inline-flex;align-items:center;gap:5px;margin:0 16px 8px 0;font-size:13px'
			}, [ cb, p ]);
		});

		var body = [ E('h2', {}, [ '网口' ]) ];

		if (pending) {
			var left = E('span', {}, [ '—' ]);
			var deadline = parseInt(st.rollback_time || '0', 10) * 1000;
			if (deadline > 0) {
				var timer = null;
				var tick = function () {
					var s = Math.max(0, Math.round((deadline - Date.now()) / 1000));
					left.textContent = s > 0 ? (s + ' 秒' ) : '已到点，正在回滚…';
					if (s <= 0) {
						/* 到点后后端会自己回滚并重启网络，这里只需要等它回来 */
						clearInterval(timer);
						kit.waitAndReload({ first: 15000 });
					}
				};
				tick();
				if (deadline > Date.now()) timer = setInterval(tick, 1000);
			}

			body.push(kit.card({
				title: '有配置等待确认',
				desc: '到点前不确认会自动恢复原配置。'
			}, [
				E('div', { 'style': 'margin:-4px 0 10px' }, [
					kit.note('如果你已经能从新地址访问这台路由器，点「确认」保留；否则什么都不用做，等它自己回滚。', 'warn'),
					E('div', { 'style': 'font-size:13px;margin-top:-4px' }, [ '剩余时间：', left ])
				]),
				E('div', { 'style': 'display:flex;gap:8px;flex-wrap:wrap' }, [
					kit.btn({
						label: '确认保留新配置', tone: 'apply', busyText: '确认中…',
						run: function () { return act([ 'confirm' ], '已确认，不再回滚'); }
					}),
					kit.btn({
						label: '立即回滚', tone: 'reset', busyText: '回滚中…',
						run: function () { return act([ 'rollback' ], '已回滚到原配置'); }
					})
				])
			]));
		}

		body.push(kit.card({ title: '端口状态' }, [
			rows.length ? E('table', { 'class': 'table', 'style': 'margin:0' }, [
				E('tr', { 'class': 'tr table-titles' }, [
					E('th', { 'class': 'th' }, [ '端口' ]),
					E('th', { 'class': 'th' }, [ '角色' ]),
					E('th', { 'class': 'th' }, [ '链路' ]),
					E('th', { 'class': 'th' }, [ '速率' ])
				])
			].concat(rows)) : kit.empty('没有检测到物理端口')
		]));

		body.push(kit.card({
			title: '重新分配',
			desc: '应用后网络会重启，大约 3 分钟内没有确认就自动回滚。'
		}, [
			kit.field('WAN 口', wanSel, '拨号/上网走的那个口'),
			kit.field('LAN 口', E('div', {}, lanBoxes), '除了 WAN 之外的都勾上'),
			kit.btn({
				label: '应用分配', tone: 'apply', busyText: '应用中…',
				confirm: '网络会立刻重启，当前连接会断开。确定继续？',
				run: function () {
					var wan = wanSel.value;
					if (!wan) throw new Error('先选一个 WAN 口');
					var picked = [];
					lanBoxes.forEach(function (lbl) {
						var cb = lbl.querySelector('input');
						if (cb && cb.checked) picked.push(cb.value);
					});
					if (!picked.length) throw new Error('至少选一个 LAN 口');
					if (picked.indexOf(wan) >= 0) throw new Error('WAN 口不能再当 LAN 用');
					return act([ 'apply', picked.join(' '), wan ], '已下发，网络重启完会自动刷新');
				}
			}),
			' ',
			kit.btn({
				label: '恢复默认分配', tone: 'reset',
				confirm: '恢复出厂端口分配？',
				busyText: '恢复中…',
				run: function () { return act([ 'default' ], '已恢复默认分配'); }
			})
		]));

		return E('div', { 'class': 'cbi-map' }, body);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
