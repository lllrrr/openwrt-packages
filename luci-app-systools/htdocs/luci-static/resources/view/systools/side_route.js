'use strict';
'require view';
'require systools.kit as kit';

var SH = '/usr/libexec/systools/side_route.sh';

return view.extend({
	load: function () {
		return kit.run(SH, [ 'status' ]).then(function (r) { return kit.parseKV(r.out); });
	},

	render: function (st) {
		var on = st.mode === 'side_route';

		/* enable/disable 会重启网络，重连耗时不确定，轮询到 LuCI 能访问再刷新 */
		function act(args, okText) {
			return kit.exec(SH, args).then(function () {
				kit.notify('ok', okText);
				kit.waitAndReload();
			});
		}

		var enableBtn = kit.btn({
			label: '启用旁路由', tone: 'apply', busyText: '切换中…',
			confirm: '会关闭本机 DHCP 和 WAN NAT，需要重新连主路由的网段。继续？',
			run: function () { return act([ 'enable' ], '已切换为旁路由'); }
		});
		var disableBtn = kit.btn({
			label: '恢复普通路由', tone: 'action', busyText: '切换中…',
			confirm: '恢复成进入旁路由之前的网络配置？',
			run: function () { return act([ 'disable' ], '已恢复普通路由'); }
		});

		/* 已经处于某种模式时，只留能往回走的那一个按钮：
		 * 重复点「启用」后端会拒绝，点「恢复」在没有备份时也会报错，放出来只会让人迷惑 */
		enableBtn.setBlocked(on);
		disableBtn.setBlocked(!on);

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, [ '旁路由' ]),

			kit.card({ title: '当前状态' }, [
				kit.kv([
					[ '模式', kit.badge(on ? '旁路由' : '普通路由', on ? 'info' : 'ok') ],
					[ 'LAN IP', st.lan_ip || '—' ],
					[ '默认网关', st.gateway || '—' ],
					[ 'LAN DHCP', kit.badge(st.dhcp_enabled === 'yes' ? '开启' : '关闭',
					                        st.dhcp_enabled === 'yes' ? 'ok' : 'muted') ],
					[ 'WAN 区域 NAT', kit.badge(st.masq_status === 'enabled' ? '开启' : '关闭',
					                            st.masq_status === 'enabled' ? 'ok' : 'muted') ],
					[ 'IPv4 转发', kit.badge(st.ip_forward === 'enabled' ? '开启' : '关闭',
					                         st.ip_forward === 'enabled' ? 'ok' : 'err') ]
				])
			]),

			kit.card({
				title: '旁路由模式',
				desc: '当作主路由后面的二级设备用：关掉本机 DHCP、关掉 WAN 的 NAT，把网关指到主路由。'
			}, [
				kit.note('开启后本机的 DHCP 会关闭，局域网里的设备要靠主路由分配地址。' +
				         '如果这台设备是唯一的路由器，不要开。', 'warn'),
				E('div', { 'style': 'display:flex;gap:8px;flex-wrap:wrap' }, [
					enableBtn,
					disableBtn,
					kit.btn({
						label: '重新探测网络', tone: 'reset', busyText: '探测中…',
						done: function (out) { kit.showText('探测结果', out); },
						run: function () { return kit.exec(SH, [ 'detect' ]); }
					})
				])
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
