'use strict';
'require view';
'require systools.kit as kit';

var SH = '/usr/libexec/systools/homeassistant.sh';

return view.extend({
	load: function () {
		return kit.run(SH, [ 'status' ]).then(function (r) { return kit.parseKV(r.out); });
	},

	render: function (st) {
		var dockerMissing = st.status === 'docker_missing';
		var dockerOff = st.status === 'docker_stopped' || dockerMissing;
		var found = !!st.status && st.status !== 'not_found' && !dockerOff;
		var running = st.running === 'yes';

		function act(args, okText) {
			return kit.exec(SH, args).then(function () {
				kit.notify('ok', okText);
				kit.reload(2000);
			});
		}

		var statusCard = kit.card({ title: '容器' }, dockerOff ? [
			dockerMissing
				? kit.note('没有检测到 Docker。先安装 docker（系统 → 软件包），装好再回来。', 'warn')
				: kit.note('Docker 已安装但没有运行。先到 系统 → 启动项 启动 dockerd，再回来。', 'warn')
		] : (found ? [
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
			kit.note('可以直接点下面的「部署容器」自动创建，也可以先到「镜像」页手动拉取镜像。', 'muted'),
			kit.btn({
				label: '部署容器', tone: 'apply', busyText: '创建中（首次会拉镜像）…',
				confirm: '将创建 homeassistant 容器，配置目录 /root/homeassistant/config，使用 host 网络。继续？',
				done: function () { kit.notify('ok', '部署已开始'); kit.reload(4000); },
				run: function () { return kit.exec(SH, [ 'deploy' ]); }
			})
		]));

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
					label: '备份列表', tone: 'reset', busyText: '读取中…',
					done: function (out) { kit.showText('已有备份（最多保留 3 份）', out); },
					run: function () { return kit.exec(SH, [ 'list_backups' ]); }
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
