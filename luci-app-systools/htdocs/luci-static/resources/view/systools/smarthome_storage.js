'use strict';
'require view';
'require systools.kit as kit';

var SH = '/usr/libexec/systools/smarthome_storage.sh';

return view.extend({
	load: function () {
		return Promise.all([
			kit.run(SH, [ 'status' ]),
			kit.run(SH, [ 'mounts' ])
		]).then(function (r) {
			return {
				st: kit.parseKV(r[0].out),
				mounts: (r[1].out || '').split(/\r?\n/).filter(Boolean)
			};
		});
	},

	render: function (data) {
		var st = data.st || {};
		var mounts = data.mounts || [];
		var noDocker = st.docker === 'missing';
		var low = st.low_space_warning === 'yes';
		var pct = parseInt(st.use_pct || '0', 10) || 0;

		var target = kit.textInput({ placeholder: '/mnt/sda1/docker' });

		/* 后端按 src|挂载点|类型|容量 输出，这里直接排成表；
		 * 不能拿 df 的原始列去对齐，列宽随内容变，写死在表格里必然错位 */
		var mountRows = mounts.map(function (line) {
			var p = line.split('|');
			return E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td' }, [ E('code', {}, [ p[1] || '' ]) ]),
				E('td', { 'class': 'td' }, [ p[2] || '' ]),
				E('td', { 'class': 'td', 'style': 'font-size:12px' }, [ p[0] || '' ]),
				E('td', { 'class': 'td', 'style': 'font-size:12px' }, [ p[3] || '' ])
			]);
		});

		var mountBlock = mounts.length
			? E('table', { 'class': 'table', 'style': 'margin:0' }, [
				E('tr', { 'class': 'tr table-titles' }, [
					E('th', { 'class': 'th' }, [ '挂载点' ]),
					E('th', { 'class': 'th' }, [ '类型' ]),
					E('th', { 'class': 'th' }, [ '设备' ]),
					E('th', { 'class': 'th' }, [ '容量/已用/可用/使用率' ])
				])
			].concat(mountRows))
			: kit.empty('没有检测到外接存储，插上 U 盘后在「系统-挂载点」里挂载');

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, [ '存储' ]),

			noDocker ? kit.note('这台设备上还没装 Docker。存储迁移只对 Docker 数据目录有意义，装好 Docker 再回来。', 'warn') : '',
			low ? kit.note('磁盘剩余不到 10%，再拉镜像可能直接失败。', 'err') : '',

			kit.card({ title: '数据目录' }, [
				kit.kv([
					[ '位置', E('code', {}, [ st.data_root || '—' ]) ],
					[ '容量', (st.used || '—') + ' / ' + (st.total || '—') + '（' + (st.use_pct || '—') + '）' ],
					[ '剩余', st.avail || '—' ]
				]),
				E('div', { 'style': 'margin-top:10px' }, [ kit.bar(pct) ])
			]),

			noDocker ? '' : kit.card({
				title: '迁移到 U 盘',
				desc: '会先停 Docker，把现有数据整个复制过去，改 daemon.json 后再启动。数据多的时候慢，别断电。'
			}, [
				kit.field('目标目录', target, '必须是已挂载的路径，例如 /mnt/sda1/docker'),
				kit.btn({
					label: '开始迁移', tone: 'apply', busyText: '迁移中，别关页面…',
					confirm: '迁移期间 Docker 会停止，完成后自动切到新目录。继续？',
					run: function () {
						var p = target.value.trim();
						if (p.charAt(0) !== '/') throw new Error('请填绝对路径');
						return kit.exec(SH, [ 'migrate', p ]).then(function (out) {
							kit.showText('迁移结果', out);
						}, function (e) {
							/* 迁移失败时后端已经把 Docker 拉回来了，
							 * 这里要给原文，不然用户只看到顶部一条通知 */
							kit.showText('迁移失败', (e && e.message) || String(e));
						});
					}
				})
			]),

			kit.card({ title: '已挂载的存储' }, [ mountBlock ])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
