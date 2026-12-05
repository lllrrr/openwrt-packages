'use strict';
'require view';
'require systools.kit as kit';

var SH = '/usr/libexec/systools/lan_ip.sh';

return view.extend({
	load: function () {
		return kit.run(SH, [ 'status' ]).then(function (r) { return kit.parseKV(r.out); });
	},

	render: function (st) {
		var ip = kit.textInput({ placeholder: '192.168.1.1' });
		var mask = kit.textInput({
			placeholder: '255.255.255.0',
			width: 200,
			value: st.netmask && st.netmask !== 'N/A' ? st.netmask : ''
		});
		var doneBox = E('div', {});

		var cur = st.ipaddr && st.ipaddr !== 'N/A' ? st.ipaddr : '未知';

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, [ 'LAN 地址' ]),

			kit.card({ title: '当前' }, [
				kit.kv([
					[ 'LAN IP', E('code', {}, [ cur ]) ],
					[ '子网掩码', st.netmask && st.netmask !== 'N/A' ? st.netmask : '默认 255.255.255.0' ],
					[ '登录地址', E('a', { 'href': 'http://' + (st.ipaddr || '') }, [ 'http://' + cur ]) ]
				])
			]),

			kit.card({
				title: '修改',
				desc: '改完当前页面会立刻断开，要用新地址重新打开。DHCP 池会自动跟着调整。'
			}, [
				kit.field('新地址', ip, '不能和 WAN 侧网段冲突'),
				kit.field('子网掩码', mask, '留空按 255.255.255.0'),
				kit.btn({
					label: '应用并重启网络',
					tone: 'apply',
					busyText: '应用并重启中…',
					run: function () {
						var v = ip.value.trim(), mk = mask.value.trim();
						if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(v)) throw new Error('地址格式不对');
						if (mk && !/^(\d{1,3}\.){3}\d{1,3}$/.test(mk)) throw new Error('掩码格式不对');

						var args = [ 'apply', v ];
						if (mk) args.push(mk);

						return kit.exec(SH, args).then(function () {
							// 改地址后当前页面必然失效，不要自动 reload，直接给新地址入口
							doneBox.appendChild(kit.note('已改为 ' + v + '。当前页面稍后会断开，请用新地址重新登录。', 'ok'));
							doneBox.appendChild(E('p', {}, [
								E('a', { 'href': 'http://' + v + '/', 'style': 'font-weight:600' },
									[ '打开 http://' + v + '/' ])
							]));
							kit.notify('warn', 'LAN 地址已改，正在重启网络');
						});
					}
				})
			]),

			kit.card({ title: '提示' }, [
				kit.note('新地址和你现在用的网段不同时，电脑的 DHCP 租约不会立刻更新，' +
				         '可能需要手动设一次同网段地址再连。', 'muted')
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
