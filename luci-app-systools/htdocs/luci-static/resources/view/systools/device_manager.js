'use strict';
'require view';
'require systools.kit as kit';
'require ui';

var SH = '/usr/libexec/systools/device_manager.sh';

function callList() {
	return kit.run(SH, [ 'list' ]).then(function (r) {
		return (r.out || '').split(/\r?\n/).filter(function (l) { return l.indexOf('|') > 0; })
			.map(function (line) {
				var p = line.split('|');
				return {
					ip: p[0] || '',
					mac: p[1] || '',
					name: p[2] || '',
					iface: p[3] || '',
					static: p[4] === '是'
				};
			});
	});
}

return view.extend({
	load: function () { return callList(); },

	render: function (devices) {
		var self = this;

		function rename(dev) {
			var input = kit.textInput({ value: dev.name, placeholder: '留空则清除备注' });

			ui.showModal('修改备注名', [
				E('p', { 'style': 'margin:0 0 10px;font-size:13px' }, [
					'MAC ', E('code', {}, [ dev.mac ])
				]),
				input,
				E('div', { 'class': 'right', 'style': 'margin-top:16px' }, [
					E('button', { 'class': 'btn', 'click': ui.hideModal }, [ '取消' ]),
					' ',
					kit.btn({
						label: '保存', tone: 'apply', busyText: '保存中…',
						run: function () {
							return kit.exec(SH, [ 'set-nickname', dev.mac, input.value.trim() ])
								.then(function () {
									ui.hideModal();
									kit.notify('ok', '备注已保存');
									kit.reload();
								});
						}
					})
				])
			]);
		}

		function toggleStatic(dev) {
			var enable = dev.static ? '0' : '1';
			if (enable === '1' && !/^(\d{1,3}\.){3}\d{1,3}$/.test(dev.ip))
				throw new Error('这台设备没有可用 IP（离线或未分配），无法绑定');
			return kit.exec(SH, [ 'set-static', dev.mac, dev.ip, enable ])
				.then(function () {
					kit.notify('ok', dev.static ? '已取消绑定' : ('已绑定 ' + dev.ip));
					kit.reload();
				});
		}

		var rows = devices.map(function (d) {
			return E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td' }, [ E('code', {}, [ d.ip ]) ]),
				E('td', { 'class': 'td', 'style': 'font-size:12px;opacity:.75' }, [ d.mac ]),
				E('td', { 'class': 'td' }, [
					d.name ? E('strong', {}, [ d.name ]) : E('span', { 'style': 'opacity:.45' }, [ '未命名' ]),
					' ',
					E('button', {
						'class': 'cbi-button cbi-button-action',
						'style': 'padding:1px 8px;font-size:12px',
						'click': function (ev) { ev.preventDefault(); rename(d); }
					}, [ '改名' ])
				]),
				E('td', { 'class': 'td', 'style': 'font-size:12px' }, [ d.iface || '—' ]),
				E('td', { 'class': 'td' }, [
					kit.badge(d.static ? '已绑定' : '动态', d.static ? 'ok' : 'muted')
				]),
				E('td', { 'class': 'td' }, [
					kit.btn({
						label: d.static ? '取消绑定' : '绑定此 IP',
						tone: d.static ? 'reset' : 'apply',
						confirm: d.static ? null : ('把 ' + d.ip + ' 固定分配给这台设备？'),
						busyText: '处理中…',
						run: function () { return toggleStatic(d); }
					})
				])
			]);
		});

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, [ '设备' ]),

			kit.card({
				title: '设备列表',
				desc: '在线设备来自 ARP 邻居表和 DHCP 租约；已离线但仍有静态绑定的设备也会列出来，方便解绑。',
				actions: [
					kit.btn({
						label: '刷新', tone: 'action', busyText: '刷新中…',
						run: function () { return callList().then(function () { kit.reload(); }); }
					}),
					kit.btn({
						label: '撤销上一次操作', tone: 'reset', busyText: '回滚中…',
						confirm: '回滚会把 DHCP 配置恢复到上一次操作之前。继续？',
						done: function () { kit.notify('ok', '已回滚'); kit.reload(); },
						run: function () { return kit.exec(SH, [ 'rollback' ]); }
					})
				]
			}, [
				rows.length ? E('table', { 'class': 'table', 'style': 'margin:0' }, [
					E('tr', { 'class': 'tr table-titles' }, [
						E('th', { 'class': 'th' }, [ 'IP' ]),
						E('th', { 'class': 'th' }, [ 'MAC' ]),
						E('th', { 'class': 'th' }, [ '名称' ]),
						E('th', { 'class': 'th' }, [ '接口' ]),
						E('th', { 'class': 'th' }, [ '绑定' ]),
						E('th', { 'class': 'th' }, [ '操作' ])
					])
				].concat(rows)) : kit.empty('当前没有在线设备')
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
