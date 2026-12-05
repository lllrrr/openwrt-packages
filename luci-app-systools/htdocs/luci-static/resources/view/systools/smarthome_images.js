'use strict';
'require view';
'require systools.kit as kit';

var SH = '/usr/libexec/systools/smarthome_images.sh';

var PRESET = [
	[ '', '— 直接选一个常用的 —' ],
	[ 'homeassistant/home-assistant:stable', 'Home Assistant (stable)' ],
	[ 'eclipse-mosquitto:latest', 'Mosquitto MQTT' ],
	[ 'koenkk/zigbee2mqtt:latest', 'Zigbee2MQTT' ],
	[ 'nodered/node-red:latest', 'Node-RED' ],
	[ 'esphome/esphome:latest', 'ESPHome' ]
];

var MIRROR = [
	[ 'aliyun', '阿里云（国内推荐）' ],
	[ 'netease', '网易' ],
	[ 'ustc', '中科大' ],
	[ 'official', '官方源（可能连不上）' ],
	[ 'custom', '自定义' ]
];

return view.extend({
	load: function () {
		return Promise.all([
			kit.run(SH, [ 'list' ]),
			kit.run(SH, [ 'stats' ])
		]).then(function (r) {
			var images = (r[0].out || '').split(/\r?\n/).filter(function (l) { return l.indexOf('|') > 0; })
				.map(function (l) {
					var p = l.split('|');
					return { repo: p[0], tag: p[1], id: p[2], size: p[3], created: p[4] };
				});
			return { images: images, stats: kit.parseKV(r[1].out) };
		});
	},

	render: function (data) {
		var images = data.images || [];
		var stats = data.stats || {};

		var preset = kit.selectInput({}, PRESET);
		var custom = kit.textInput({ placeholder: '或自己填，例如 koenkk/zigbee2mqtt:latest' });
		var mirror = kit.selectInput({ value: 'aliyun' }, MIRROR);
		var customMirror = kit.textInput({ placeholder: 'https://你的加速地址' });

		var rows = images.map(function (img) {
			return E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td' }, [ E('strong', {}, [ img.repo ]) ]),
				E('td', { 'class': 'td' }, [ kit.badge(img.tag, 'muted') ]),
				E('td', { 'class': 'td', 'style': 'font-size:12px;opacity:.7' }, [ (img.id || '').slice(0, 12) ]),
				E('td', { 'class': 'td' }, [ img.size ]),
				E('td', { 'class': 'td', 'style': 'font-size:12px' }, [ img.created ]),
				E('td', { 'class': 'td' }, [
					kit.btn({
						label: '删除', tone: 'reset',
						confirm: '删除 ' + img.repo + ':' + img.tag + ' ？',
						busyText: '删除中…',
						run: function () {
							return kit.exec(SH, [ 'remove', img.id ]).then(function () {
								kit.notify('ok', '已删除');
								kit.reload(1500);
							});
						}
					})
				])
			]);
		});

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, [ '镜像' ]),

			kit.card({ title: '概览' }, [
				kit.kv([
					[ '镜像数量', stats.total_count || '0' ],
					[ '占用空间', stats.total_size || '—' ]
				])
			]),

			kit.card({
				title: '拉取镜像',
				desc: '国内直连 Docker Hub 基本会超时，默认走阿里云加速。大镜像要几分钟，拉完刷新本页看结果。'
			}, [
				kit.field('常用', preset),
				kit.field('自定义', custom),
				kit.field('加速源', mirror),
				kit.field('自定义地址', customMirror, '加速源选「自定义」时才用'),
				E('div', { 'style': 'display:flex;gap:8px;flex-wrap:wrap;margin-top:6px' }, [
					kit.btn({
						label: '开始拉取', tone: 'apply', busyText: '拉取中，大镜像要好几分钟…',
						run: function () {
							var name = custom.value.trim() || preset.value;
							if (!name) throw new Error('先选一个镜像，或者自己填');
							/* docker pull 是同步的，命令不返回就是还在下，按钮会一直转 */
							return kit.exec(SH, [ 'pull', name, mirror.value, customMirror.value.trim() ])
								.then(function (out) {
									kit.notify('ok', name + ' 拉取完成');
									kit.reload(1200);
									return out;
								});
						}
					}),
					kit.btn({
						label: '清理无用镜像', tone: 'reset',
						confirm: '清理没有被任何镜像/容器引用的悬空镜像（<none>:<none>）？已被容器使用的镜像不会动。',
						busyText: '清理中…',
						run: function () {
							return kit.exec(SH, [ 'prune' ]).then(function (out) {
								kit.showText('清理结果', out);
							});
						}
					})
				])
			]),

			kit.card({ title: '本机镜像' }, [
				rows.length ? E('table', { 'class': 'table', 'style': 'margin:0' }, [
					E('tr', { 'class': 'tr table-titles' }, [
						E('th', { 'class': 'th' }, [ '仓库' ]),
						E('th', { 'class': 'th' }, [ '标签' ]),
						E('th', { 'class': 'th' }, [ 'ID' ]),
						E('th', { 'class': 'th' }, [ '大小' ]),
						E('th', { 'class': 'th' }, [ '创建' ]),
						E('th', { 'class': 'th' }, [ '操作' ])
					])
				].concat(rows)) : kit.empty('还没有镜像')
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
