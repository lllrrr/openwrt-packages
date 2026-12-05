'use strict';
'require view';
'require systools.kit as kit';
'require fs';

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
				kit.waitAndReload();
			});
		}

		/* ---------- 高级设置（对 WAN 生效） ---------- */
		var advMac  = kit.textInput({ placeholder: '留空 = 不克隆，例如 11:22:33:44:55:66' });
		var advMtu  = kit.textInput({ placeholder: '留空 = 默认 1500', width: 160 });
		var advDns1 = kit.textInput({ placeholder: '留空 = 跟随运营商下发', width: 240 });
		var advDns2 = kit.textInput({ placeholder: '可选，第二个 DNS', width: 240 });

		function advancedArgs() {
			var a = [];
			var mac = advMac.value.trim();
			var mtu = advMtu.value.trim();
			var d1  = advDns1.value.trim();
			var d2  = advDns2.value.trim();

			if (mac) {
				if (!/^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/.test(mac))
					throw new Error('MAC 格式不对，应为 11:22:33:44:55:66');
				a.push('mac=' + mac);
			}
			if (mtu) {
				var n = parseInt(mtu, 10);
				if (isNaN(n) || n < 576 || n > 9000)
					throw new Error('MTU 应在 576-9000 之间');
				a.push('mtu=' + n);
			}
			if (d1) a.push('dns1=' + d1);
			if (d2) a.push('dns2=' + d2);
			return a;
		}

		var advancedCard = kit.card({
			title: '高级设置',
			desc: '对 WAN 生效。三项都留空表示保持默认；DNS 留空时会跟随运营商下发。'
		}, [
			kit.field('MAC 克隆', advMac, '上游绑定了旧设备 MAC 时用'),
			kit.field('MTU', advMtu, 'PPPoE 常见 1492；不确定就别填'),
			kit.field('DNS 1', advDns1),
			kit.field('DNS 2', advDns2)
		]);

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
					var p = pppoePass.value;
					if (!u) throw new Error('请填宽带账号');
					if (!p) throw new Error('请填宽带密码');

					var args = advancedArgs();

					// 密码优先写临时文件传给后端，避免明文出现在 ps 命令行里；
					// 写文件失败再退回命令行传参。
					var pwArg = p;
					function go() {
						return apply([ 'pppoe', u, pwArg ].concat(args), 'PPPoE 已下发，正在重连');
					}

					return fs.write('/tmp/systools-pppoe-pass', p).then(function () {
						pwArg = '@/tmp/systools-pppoe-pass';
						return go();
					}, function () {
						return go();
					});
				}
			})
		]);

		/* ---------- 静态 IP ---------- */
		var stIp   = kit.textInput({ placeholder: '192.168.1.2' });
		var stGw   = kit.textInput({ placeholder: '192.168.1.1' });
		var stMask = kit.textInput({ placeholder: '255.255.255.0', width: 200 });
		var stDns  = kit.textInput({ placeholder: '可不填，默认跟随运营商' });

		var staticCard = kit.card({
			title: '静态 IP',
			desc: '专线或上游给了固定地址时用。网关必须和 IP 在同一网段。'
		}, [
			kit.field('IP 地址', stIp),
			kit.field('子网掩码', stMask),
			kit.field('网关', stGw),
			kit.field('DNS', stDns),
			kit.btn({
				label: '应用静态 IP',
				tone: 'apply',
				confirm: '应用后 WAN 会重启，当前连接会中断。确定继续？',
				busyText: '应用中…',
				run: function () {
					var ip = stIp.value.trim(), gw = stGw.value.trim();
					var mask = stMask.value.trim() || '255.255.255.0';
					if (!ip || !gw) throw new Error('IP 和网关都要填');
					if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(mask)) throw new Error('掩码格式不对');
					return apply([ 'static', ip, gw, mask, stDns.value.trim() ].concat(advancedArgs()),
						'静态 IP 已应用');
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
				run: function () { return apply([ 'dhcp' ].concat(advancedArgs()), '已切换为 DHCP'); }
			})
		]);

		/* ---------- 备份 / 恢复 ---------- */
		var backupCard = kit.card({
			title: '配置备份',
			desc: '每次应用前都会自动备份网络配置。改坏了可以用这里的「恢复上一次」退回去。'
		}, [
			E('div', { 'style': 'display:flex;gap:8px;flex-wrap:wrap' }, [
				kit.btn({
					label: '手动备份', tone: 'action', busyText: '备份中…',
					done: function (out) { kit.showText('备份结果', out); },
					run: function () { return kit.exec(SH, [ 'backup' ]); }
				}),
				kit.btn({
					label: '恢复上一次备份', tone: 'reset', busyText: '恢复中…',
					confirm: '恢复会用上一次备份覆盖当前网络配置，WAN 会重连。继续？',
					done: function () { kit.notify('ok', '已恢复，正在重连'); kit.waitAndReload({ first: 4000 }); },
					run: function () { return kit.exec(SH, [ 'restore' ]); }
				})
			])
		]);

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, [ '上网设置' ]),

			kit.card({ title: '当前状态' }, [
				kit.kv([
					[ 'WAN 协议', st.wan_proto || '—' ],
					[ '外网连通', kit.badge(online ? '已连通' : '未连通', online ? 'ok' : 'err') ],
					[ 'LAN 地址', st.lan_ip || '—' ],
					[ 'WAN MAC', st.wan_mac || '默认（未克隆）' ],
					[ 'WAN MTU', st.wan_mtu || '默认' ],
					[ '自定义 DNS', st.wan_dns || '跟随运营商' ]
				])
			]),

			advancedCard,
			pppoeCard,
			dhcpCard,
			staticCard,
			backupCard,

			kit.card({ title: '改完连不上了怎么办' }, [
				kit.note('接显示器或用串口进管理地址，执行 ' +
				         'network_wizard.sh restore 可以先退回上一次配置。', 'muted')
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
