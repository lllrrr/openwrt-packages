'use strict';
'require view';
'require systools.kit as kit';

var SH = '/usr/libexec/systools/config.sh';

return view.extend({
	load: function () { return Promise.resolve({}); },

	render: function () {
		var exportPath = kit.textInput({ placeholder: '/etc/systools/export/systools-export.txt（留空自动命名）' });
		var importPath = kit.textInput({ placeholder: '/etc/systools/export/systools-export.txt' });
		var lastExport = '';

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, [ '配置管理' ]),

			kit.card({
				title: '导出',
				desc: '把本插件的 UCI 配置导出成文本，默认存在 /etc/systools/export（重启不丢），也可以导出到 /tmp。'
			}, [
				kit.field('保存路径（可选）', exportPath),
				kit.btn({
					label: '导出', tone: 'action', busyText: '导出中…',
					done: function (out) {
						lastExport = (out || '').split(/\r?\n/).filter(function (l) { return l.charAt(0) === '/'; }).pop() || '';
						kit.notify('ok', '已导出到 ' + (lastExport || '目标路径'));
						if (lastExport) {
							return kit.exec(SH, [ 'show', lastExport ]).then(function (text) {
								kit.showText('导出内容（可复制保存）', text);
							}).catch(function () { /* 读不出来就只提示路径 */ });
						}
					},
					run: function () { return kit.exec(SH, [ 'export', exportPath.value.trim() ]); }
				})
			]),

			kit.card({
				title: '导入',
				desc: '填一个已经放到路由器上的配置文件路径（/etc/systools/export 或 /tmp 下）。导入前会自动备份到 /etc/systools/last-import.bak。'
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
					[ '导出目录', E('code', {}, [ '/etc/systools/export' ]) ],
					[ '本插件配置文件', E('code', {}, [ '/etc/config/systools' ]) ]
				])
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
