'use strict';
'require view';
'require systools.kit as kit';

var SH = '/usr/libexec/systools/homeassistant.sh';

return view.extend({
	load: function () {
		return kit.run(SH, [ 'status' ]).then(function (r) { return kit.parseKV(r.out); });
	},

	render: function (st) {
		var found = st.status && st.status !== 'not_found';
		var running = st.running === 'yes';

		function act(args, okText) {
			return kit.exec(SH, args).then(function () {
				kit.notify('ok', okText);
				kit.reload(1500);
			});
		}

		var statusCard = kit.card({ title: '容器' }, found ? [
			kit.kv([
				[ '状态', kit.badge(running ? '运行中' : (st.status || '已停止'), running ? 'ok' : 'muted') ],
				[ '容器 ID', E('code', {}, [ (st.container_id || '').slice(0, 12) ]) ],
				[ '镜像', st.image || '—' ],
				[ 'CPU', st.cpu_usage || '—' ],
				[ '内存', st.mem_usage || '—' ],
				[ '版本', st.version || '—' ]
			])
		] : [
			kit.empty('还没有 Home Assistant 容器'),
			kit.note('先去「镜像」页拉 homeassistant/home-assistant:stable，再回来启动。', 'muted')
		]);

		var actions = found ? kit.card({ title: '操作' }, [
			E('div', { 'style': 'display:flex;gap:8px;flex-wrap:wrap' }, [
				kit.btn({
					label: '启动', tone: 'apply', busyText: '启动中…',
					run: function () { return act([ 'start' ], '已启动'); }
				}),
				kit.btn({
					label: '停止', tone: 'reset', confirm: '确定停止 Home Assistant？',
					busyText: '停止中…',
					run: function () { return act([ 'stop' ], '已停止'); }
				}),
				kit.btn({
					label: '重启', tone: 'action', confirm: '确定重启？', busyText: '重启中…',
					run: function () { return act([ 'restart' ], '已重启'); }
				}),
				kit.btn({
					label: '备份配置', tone: 'action', busyText: '打包中…',
					run: function () { return act([ 'backup' ], '配置已打包'); }
				}),
				kit.btn({
					label: '看日志', tone: 'reset', busyText: '读取中…',
					done: function (out) { kit.showText('最近 200 行', out); },
					run: function () { return kit.exec(SH, [ 'logs', '200' ]); }
				})
			])
		]) : E('div', {});

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, [ 'Home Assistant' ]),
			statusCard,
			actions,
			kit.card({ title: '入口' }, [
				kit.note('启动后访问 http://' + (window.location.hostname || '路由器') + ':8123 ' +
				         '，首次打开需要几分钟初始化。', 'muted')
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
