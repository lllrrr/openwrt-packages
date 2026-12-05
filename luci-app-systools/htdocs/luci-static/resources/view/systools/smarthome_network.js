'use strict';
'require view';
'require systools.kit as kit';

var SH = '/usr/libexec/systools/smarthome_network.sh';

return view.extend({
	load: function () {
		return Promise.all([
			kit.run(SH, [ 'ports_list' ]),
			kit.run(SH, [ 'mdns_status' ]),
			kit.run(SH, [ 'upnp_status' ])
		]).then(function (r) {
			var ports = (r[0].out || '').split(/\r?\n/).filter(function (l) { return l.indexOf('|') > 0; })
				.map(function (l) {
					var p = l.split('|');
					return { port: p[0], name: p[1], proto: p[2], open: p[3] === 'open' };
				});
			return {
				ports: ports,
				mdns: /running|enabled/i.test(r[1].out || ''),
				upnp: /running|enabled/i.test(r[2].out || '')
			};
		});
	},

	render: function (data) {
		var ports = data.ports || [];

		function act(args, okText) {
			return kit.exec(SH, args).then(function () {
				kit.notify('ok', okText);
				kit.reload(1200);
			});
		}

		var rows = ports.map(function (p) {
			return E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td' }, [ E('code', {}, [ p.port ]) ]),
				E('td', { 'class': 'td' }, [ p.name ]),
				E('td', { 'class': 'td' }, [ p.proto ]),
				E('td', { 'class': 'td' }, [
					kit.badge(p.open ? '已放行' : '未放行', p.open ? 'ok' : 'muted')
				]),
				E('td', { 'class': 'td' }, [
					kit.btn({
						label: p.open ? '关闭' : '放行',
						tone: p.open ? 'reset' : 'apply',
						busyText: '处理中…',
						run: function () {
							return p.open
								? act([ 'port_close', p.port, p.proto ], '已关闭 ' + p.port)
								: act([ 'port_open', p.port, p.proto, p.name ], '已放行 ' + p.port);
						}
					})
				])
			]);
		});

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, [ '智能家居网络' ]),

			kit.card({
				title: '常用端口',
				desc: '放行规则默认只对局域网（LAN）生效。把这类服务暴露到公网风险很高，需要时请用 VPN。'
			}, [
				rows.length ? E('table', { 'class': 'table', 'style': 'margin:0' }, [
					E('tr', { 'class': 'tr table-titles' }, [
						E('th', { 'class': 'th' }, [ '端口' ]),
						E('th', { 'class': 'th' }, [ '用途' ]),
						E('th', { 'class': 'th' }, [ '协议' ]),
						E('th', { 'class': 'th' }, [ '状态' ]),
						E('th', { 'class': 'th' }, [ '操作' ])
					])
				].concat(rows)) : kit.empty('读不到端口列表')
			]),

			kit.card({
				title: '自动发现',
				desc: 'Home Assistant 要靠 mDNS 才能被局域网里的设备搜到，Apple 设备还需要 UPnP。'
			}, [
				kit.kv([
					[ 'mDNS', E('div', {}, [
						kit.badge(data.mdns ? '运行中' : '未启用', data.mdns ? 'ok' : 'muted'), ' ',
						kit.btn({
							label: data.mdns ? '关闭' : '启用', tone: 'action', busyText: '处理中…',
							run: function () {
								return act([ data.mdns ? 'mdns_disable' : 'mdns_enable' ],
								           data.mdns ? 'mDNS 已关闭' : 'mDNS 已启用');
							}
						})
					]) ],
					[ 'UPnP', E('div', {}, [
						kit.badge(data.upnp ? '运行中' : '未启用', data.upnp ? 'ok' : 'muted'), ' ',
						kit.btn({
							label: data.upnp ? '关闭' : '启用', tone: 'action', busyText: '处理中…',
							run: function () {
								return act([ data.upnp ? 'upnp_disable' : 'upnp_enable' ],
								           data.upnp ? 'UPnP 已关闭' : 'UPnP 已启用');
							}
						})
					]) ]
				])
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
