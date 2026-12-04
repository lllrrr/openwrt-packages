'use strict';
'require view';
'require systools.kit as kit';

var SH = '/usr/libexec/systools/config.sh';

return view.extend({
	load: function () { return Promise.resolve({}); },

	render: function () {
		var exportPath = kit.textInput({ placeholder: '/tmp/systools-export.txt（留空自动命名）' });
		var importPath = kit.textInput({ placeholder: '/tmp/systools-export.txt' });

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, [ '配置管理' ]),

			kit.card({
				title: '导出',
				desc: '把本插件的 UCI 配置导成文本，存在路由器的 /tmp 下，重启会丢。'
			}, [
				kit.field('保存路径（可选）', exportPath),
				kit.btn({
					label: '导出到 /tmp', tone: 'action', busyText: '导出中…',
					done: function (out) {
						var f = (out || '').split(/\r?\n/).pop();
						kit.notify('ok', '已导出到 ' + f + '，可用 scp 取走');
					},
					run: function () { return kit.exec(SH, [ 'export', exportPath.value.trim() ]); }
				})
			]),

			kit.card({
				title: '导入',
				desc: '填一个已经放到路由器上的配置文件路径。导入前会自动备份到 /etc/systools/last-import.bak。'
			}, [
				kit.field('文件路径', importPath),
				kit.btn({
					label: '导入', tone: 'apply', busyText: '导入中…',
					confirm: '导入会覆盖当前配置，原配置自动备份。继续？',
					run: function () {
						var p = importPath.value.trim();
						if (!p) throw new Error('请填配置文件路径');
						if (p.charAt(0) !== '/') throw new Error('要写绝对路径');
						return kit.exec(SH, [ 'import', p ]).then(function () {
							kit.notify('ok', '导入成功');
						});
					}
				})
			]),

			kit.card({ title: '备份位置' }, [
				kit.kv([
					[ '最近一次导入前的配置', E('code', {}, [ '/etc/systools/last-import.bak' ]) ],
					[ '本插件配置文件', E('code', {}, [ '/etc/config/systools' ]) ]
				])
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
