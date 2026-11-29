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

		/* enable/disable 会重启网络，刷新给足 6 秒，免得刷新时接口还没起来 */
		function act(args, okText, delay) {
			return kit.exec(SH, args).then(function () {
				kit.notify('ok', okText);
				kit.reload(delay || 1200);
			});
		}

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
					kit.btn({
						label: '启用旁路由', tone: 'apply', busyText: '切换中…',
						confirm: '会关闭本机 DHCP 和 WAN NAT，需要重新连主路由的网段。继续？',
						run: function () { return act([ 'enable' ], '已切换为旁路由', 6000); }
					}),
					kit.btn({
						label: '恢复普通路由', tone: 'action', busyText: '切换中…',
						run: function () { return act([ 'disable' ], '已恢复普通路由', 6000); }
					}),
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
