'use strict';
'require view';
'require systools.kit as kit';

var SH = '/usr/libexec/systools/network_wizard.sh';

return view.extend({
	load: function () {
		return kit.run(SH, [ 'status' ]).then(function (r) { return kit.parseKV(r.out); });
	},

	render: function (st) {
		var online = st.connected === 'yes';

		function apply(args, okText) {
			return kit.exec(SH, args).then(function () {
				kit.notify('ok', okText);
				kit.reload(1500);
			});
		}

		/* ---------- PPPoE ---------- */
		var pppoeUser = kit.textInput({ placeholder: '宽带账号或手机号' });
		var pppoePass = kit.textInput({ password: true, placeholder: '宽带密码' });

		var pppoeCard = kit.card({
			title: 'PPPoE 拨号',
			desc: '光猫桥接、由路由器拨号时选这个。填完点拨号，WAN 会重新协商，断十几秒。'
		}, [
			kit.field('宽带账号', pppoeUser),
			kit.field('宽带密码', pppoePass),
			kit.btn({
				label: '开始拨号',
				tone: 'apply',
				busyText: '拨号中…',
				run: function () {
					var u = pppoeUser.value.trim();
					if (!u) throw new Error('请填宽带账号');
					return apply([ 'pppoe', u, pppoePass.value ], 'PPPoE 已下发，正在重连');
				}
			})
		]);

		/* ---------- 静态 IP ---------- */
		var stIp  = kit.textInput({ placeholder: '192.168.1.2' });
		var stGw  = kit.textInput({ placeholder: '192.168.1.1' });
		var stDns = kit.textInput({ placeholder: '可不填，默认跟随运营商' });

		var staticCard = kit.card({
			title: '静态 IP',
			desc: '专线或上游给了固定地址时用。掩码固定按 255.255.255.0 下发。'
		}, [
			kit.field('IP 地址', stIp),
			kit.field('网关', stGw),
			kit.field('DNS', stDns),
			kit.btn({
				label: '应用静态 IP',
				tone: 'apply',
				confirm: '应用后 WAN 会重启，当前连接会中断。确定继续？',
				busyText: '应用中…',
				run: function () {
					var ip = stIp.value.trim(), gw = stGw.value.trim();
					if (!ip || !gw) throw new Error('IP 和网关都要填');
					return apply([ 'static', ip, gw, '255.255.255.0', stDns.value.trim() ], '静态 IP 已应用');
				}
			})
		]);

		/* ---------- DHCP ---------- */
		var dhcpCard = kit.card({
			title: 'DHCP 自动获取',
			desc: '光猫已经拨号、路由器接在光猫后面时选这个。'
		}, [
			kit.btn({
				label: '切换为 DHCP',
				tone: 'action',
				busyText: '切换中…',
				run: function () { return apply([ 'dhcp' ], '已切换为 DHCP'); }
			})
		]);

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, [ '上网设置' ]),

			kit.card({ title: '当前状态' }, [
				kit.kv([
					[ 'WAN 协议', st.wan_proto || '—' ],
					[ '外网连通', kit.badge(online ? '已连通' : '未连通', online ? 'ok' : 'err') ],
					[ 'LAN 地址', st.lan_ip || '—' ],
					[ 'WAN MAC', st.wan_mac || '默认（未克隆）' ],
					[ 'WAN MTU', st.wan_mtu || '默认' ]
				])
			]),

			pppoeCard,
			dhcpCard,
			staticCard,

			kit.card({ title: '改完连不上了怎么办' }, [
				kit.note('接显示器或用串口进 192.168.1.1 之外的地址，执行 ' +
				         'network_wizard.sh dhcp 可以先退回自动获取。', 'muted')
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
