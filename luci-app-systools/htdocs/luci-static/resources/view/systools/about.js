'use strict';
'require view';
'require systools.kit as kit';
'require fs';

var SH = '/usr/libexec/systools/selfupdate.sh';

return view.extend({
	load: function () {
		return Promise.all([
			L.resolveDefault(fs.read('/etc/openwrt_release'), ''),
			kit.run(SH, [ 'status' ]).then(function (r) { return kit.parseKV(r.out); })
				.catch(function () { return {}; })
		]);
	},

	render: function (data) {
		var info = data[1] || {};
		var rel = {};
		(data[0] || '').split(/\r?\n/).forEach(function (line) {
			var m = line.match(/^([A-Z_]+)='?([^']*)'?$/);
			if (m) rel[m[1]] = m[2];
		});

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, [ '关于' ]),

			kit.card({ title: '版本' }, [
				kit.kv([
					[ '插件版本', info.installed || '未知' ],
					[ '界面', 'LuCI JS 视图' ],
					[ '后端', '纯 shell 脚本，命令行可直接调用' ],
					[ '发行版', ((rel.DISTRIB_ID || '') + ' ' + (rel.DISTRIB_RELEASE || '')).trim() || '—' ],
					[ '包管理器', info.pkgfmt === 'apk' ? 'apk（25.12 及之后）' :
					              info.pkgfmt === 'ipk' ? 'opkg / ipk（24.10 及之前）' : (info.pkgfmt || '—') ]
				])
			]),

			kit.card({
				title: '命令行',
				desc: '所有功能都有对应的脚本，SSH 上去可以直接用，界面只是包了一层。'
			}, [
				kit.kv([
					[ '目录', E('code', {}, [ '/usr/libexec/systools/' ]) ],
					[ '示例', E('code', {}, [ 'lan_ip.sh status' ]) ],
					[ '示例', E('code', {}, [ 'ipv6.sh status' ]) ],
					[ '示例', E('code', {}, [ 'port_manager.sh status' ]) ]
				])
			]),

			kit.card({ title: '项目' }, [
				E('a', {
					'href': 'https://github.com/luanmuc/luci-app-systools',
					'target': '_blank', 'rel': 'noopener'
				}, [ 'github.com/luanmuc/luci-app-systools' ])
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
