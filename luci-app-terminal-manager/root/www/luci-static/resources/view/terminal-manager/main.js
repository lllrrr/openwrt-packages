
'use strict';
'require view';
'require rpc';
'require ui';
'require poll';

var callDevices = rpc.declare({
	object: 'luci.terminal-manager',
	method: 'devices'
});

var callSummary = rpc.declare({
	object: 'luci.terminal-manager',
	method: 'summary'
});

var callHistory = rpc.declare({
	object: 'luci.terminal-manager',
	method: 'history',
	params: [ 'mac', 'limit' ]
});

var VIEW_MODE_KEY = 'terminal_manager_view_mode';

function obj(v) {
	return Array.isArray(v) ? (v[0] || {}) : (v || {});
}

function number(v) {
	var n = Number(v);
	return Number.isFinite(n) ? n : 0;
}

function time(v) {
	return v ? new Date(Number(v) * 1000).toLocaleString() : '—';
}

function compactTime(v) {
	if (!v) return '—';

	var d = new Date(Number(v) * 1000);
	if (!Number.isFinite(d.getTime())) return '—';

	var pad = function(n) {
		return String(n).padStart(2, '0');
	};

	return pad(d.getMonth() + 1) + '/' +
		pad(d.getDate()) + ' ' +
		pad(d.getHours()) + ':' +
		pad(d.getMinutes());
}

function bandShort(device) {
	var band = wifiBand(device);

	if (band === '5 GHz' || band === '5G') return '5G';
	if (band === '2.4 GHz' || band === '2.4G') return '2.4G';
	if (band === '6 GHz' || band === '6G') return '6G';

	return band;
}

function signalQuality(value) {
	var n = Number(value);

	if (!Number.isFinite(n) || n === 0) return '信号未知';
	if (n >= -45) return '极强 · 很近';
	if (n >= -55) return '很强 · 较近';
	if (n >= -65) return '良好 · 中等';
	if (n >= -72) return '一般 · 较远';
	if (n >= -80) return '较弱 · 较远';

	return '很弱 · 较远';
}

function formatBytes(value) {
	var n = Number(value);

	if (!Number.isFinite(n) || n < 0)
		return '—';

	if (n < 1024)
		return Math.round(n) + ' B';

	var units = [ 'KB', 'MB', 'GB', 'TB', 'PB' ];
	var i = -1;

	do {
		n /= 1024;
		i++;
	} while (n >= 1024 && i < units.length - 1);

	return n.toFixed(n >= 100 ? 0 : (n >= 10 ? 1 : 2)) + ' ' + units[i];
}

function formatRate(value) {
	if (value === undefined || value === null || value === '')
		return '—';

	return formatBytes(value) + '/s';
}

function trafficValue(device, key) {
	if (device.traffic_available !== true)
		return '—';

	return formatBytes(device[key]);
}

function formatDuration(start, online) {
	if (!online || !start)
		return '—';

	var seconds = Math.max(0, Math.floor(Date.now() / 1000 - number(start)));
	var days = Math.floor(seconds / 86400);
	var hours = Math.floor((seconds % 86400) / 3600);
	var minutes = Math.floor((seconds % 3600) / 60);

	if (days > 0)
		return days + '天 ' + hours + '小时';

	if (hours > 0)
		return hours + '小时 ' + minutes + '分钟';

	return minutes + '分钟';
}

function signalInfo(value) {
	if (value === undefined || value === null || value === '')
		return { text: '—', cls: 'tm-signal-na' };

	var n = Number(value);

	if (!Number.isFinite(n) || n === 0)
		return { text: '—', cls: 'tm-signal-na' };

	return {
		text: Math.round(n) + ' dBm',
		cls: n >= -60 ? 'tm-signal-good' :
			(n >= -75 ? 'tm-signal-mid' : 'tm-signal-weak')
	};
}

function wifiBand(device) {
	if (device.wifi_band)
		return String(device.wifi_band);

	var frequency = Number(device.wifi_frequency || device.frequency || 0);

	if (frequency >= 2400 && frequency < 2500)
		return '2.4 GHz';

	if (frequency >= 4900 && frequency < 5925)
		return '5 GHz';

	if (frequency >= 5925 && frequency <= 7125)
		return '6 GHz';

	return '—';
}

function wifiChannel(device) {
	if (device.wifi_channel !== undefined &&
		device.wifi_channel !== null &&
		device.wifi_channel !== '')
		return String(device.wifi_channel);

	if (device.channel !== undefined &&
		device.channel !== null &&
		device.channel !== '')
		return String(device.channel);

	return '—';
}

/* IPv4 / IPv6 地址处理 */

function isIPv4(value) {
	return /^(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(
		String(value || '').trim()
	);
}

function ipAddresses(device) {
	var ipv4 = device.ipv4 || device.ipv4_address || device.ip4 || '';
	var ipv6 = device.ipv6 || device.ipv6_address || device.ip6 || '';
	var candidates = [];

	if (Array.isArray(device.ips))
		candidates = candidates.concat(device.ips);

	if (device.ip)
		candidates.push(device.ip);

	candidates.forEach(function(value) {
		value = String(value || '').trim();

		if (!value)
			return;

		if (value.indexOf(':') !== -1 && !ipv6)
			ipv6 = value;
		else if (isIPv4(value) && !ipv4)
			ipv4 = value;
	});

	return {
		ipv4: String(ipv4 || ''),
		ipv6: String(ipv6 || '')
	};
}

function ipText(device) {
	var ips = ipAddresses(device);

	return [ ips.ipv4, ips.ipv6 ].filter(Boolean).join(' ');
}

function ipCell(device) {
	var ips = ipAddresses(device);

	return E('div', {
		'class': 'tm-cell-stack tm-ip-stack'
	}, [
		E('span', {
			'title': ips.ipv4,
			'class': 'tm-ip-line'
		}, ips.ipv4 || '—'),

		E('span', {
			'title': ips.ipv6,
			'class': 'tm-ip-line'
		}, ips.ipv6 || '—')
	]);
}

function isWifiDevice(device) {
	return device.source === 'wifi' ||
		device.wifi_signal !== undefined ||
		device.wifi_band !== undefined ||
		device.wifi_frequency !== undefined;
}

function initial(name, mac) {
	var value = name || mac || '?';
	return String(value).substring(0, 1).toUpperCase();
}

function colorIndex(mac) {
	var value = 0;
	var str = mac || '';

	for (var i = 0; i < str.length; i++)
		value = (value * 31 + str.charCodeAt(i)) >>> 0;

	return value % 6;
}

function sourceName(source) {
	return ({
		wifi: 'Wi-Fi',
		neighbor: '邻居表',
		dhcp: 'DHCP'
	})[source] || source || '未知';
}

function readViewMode() {
	var mobile = false;

	try {
		mobile = window.matchMedia &&
			window.matchMedia('(max-width: 768px)').matches;
	} catch (e) {}

	var mode = mobile ? 'card' : 'list';

	try {
		var saved = window.localStorage.getItem(VIEW_MODE_KEY);

		if (saved === 'list' || saved === 'card')
			mode = saved;
	} catch (e) {}

	return mode;
}

function saveViewMode(mode) {
	try {
		window.localStorage.setItem(VIEW_MODE_KEY, mode);
	} catch (e) {}
}

function addStyle() {
	if (document.getElementById('terminal-manager-style'))
		return;

	var css = `
.tm-wrap {
	color:var(--color-text);
}

.tm-intro {
	color:var(--color-text-secondary);
	margin:7px 0 17px;
}

.tm-alert {
	padding:11px 14px;
	border:1px solid var(--border-color-medium);
	border-radius:8px;
	background:var(--background-color-low);
	color:var(--color-text-secondary);
	margin-bottom:17px;
	font-size:12px;
	line-height:1.65;
}

.tm-stats {
	display:grid;
	grid-template-columns:repeat(3,minmax(0,1fr));
	gap:12px;
	margin:16px 0 19px;
}

.tm-stat {
	min-width:0;
	padding:15px 18px;
	border:1px solid var(--border-color-medium);
	border-radius:9px;
	background:var(--background-color);
}

.tm-stat-label {
	color:var(--color-text-secondary);
	font-size:12px;
	margin-bottom:7px;
}

.tm-stat-value {
	color:var(--color-text);
	font-size:26px;
	font-weight:650;
	line-height:1.2;
	font-variant-numeric:tabular-nums;
}

.tm-stat-total { border-left:3px solid #4385df; }
.tm-stat-online { border-left:3px solid #20a56b; }
.tm-stat-offline { border-left:3px solid #aab2bd; }

.tm-toolbar {
	display:flex;
	align-items:center;
	justify-content:space-between;
	gap:12px;
	flex-wrap:wrap;
	margin-bottom:12px;
}

.tm-toolbar-left {
	display:flex;
	align-items:center;
	gap:9px;
	flex:1 1 300px;
	flex-wrap:wrap;
}

.tm-search {
	width:270px;
	max-width:100%;
}

.tm-filters {
	display:flex;
	gap:6px;
	flex-wrap:wrap;
}

.tm-filter,
.tm-view-btn {
	border:1px solid var(--border-color-medium);
	border-radius:6px;
	padding:7px 12px;
	cursor:pointer;
	background:var(--background-color);
	color:var(--color-text-secondary);
	font-size:13px;
}

.tm-filter:hover,
.tm-view-btn:hover {
	border-color:#8fb5e9;
	color:#3478c9;
}

.tm-filter.active,
.tm-view-btn.active {
	background:var(--primary-color);
	border-color:var(--primary-color);
	color:#fff;
}

.tm-view-switch {
	display:flex;
	gap:6px;
	flex-shrink:0;
}

.tm-result-count {
	color:var(--color-text-secondary);
	font-size:12px;
	margin:0 0 9px 2px;
}

/* 表格 */

.tm-table-wrap {
	width:100%;
	overflow-x:auto;
	border:1px solid var(--border-color-medium);
	border-radius:9px;
	background:var(--background-color);
}

.tm-table {
	width:100%;
	min-width:1120px;
	table-layout:fixed;
	border-collapse:separate;
	border-spacing:0;
	margin:0;
}

.tm-table th:nth-child(1),
.tm-table td:nth-child(1) { width:16%; }

.tm-table th:nth-child(2),
.tm-table td:nth-child(2) { width:16%; }

.tm-table th:nth-child(3),
.tm-table td:nth-child(3) { width:7%; }

.tm-table th:nth-child(4),
.tm-table td:nth-child(4) { width:8%; }

.tm-table th:nth-child(5),
.tm-table td:nth-child(5) { width:11%; }

.tm-table th:nth-child(6),
.tm-table td:nth-child(6) { width:12%; }

.tm-table th:nth-child(7),
.tm-table td:nth-child(7) { width:12%; }

.tm-table th:nth-child(8),
.tm-table td:nth-child(8) { width:12%; }

.tm-table th:nth-child(9),
.tm-table td:nth-child(9) { width:6%; }

.tm-table th {
	position:sticky;
	top:0;
	z-index:1;
	background:var(--background-color-low);
	color:var(--color-text-secondary);
	font-weight:600;
	font-size:12px;
	white-space:nowrap;
	padding:12px 7px;
	text-align:left;
	border-bottom:1px solid var(--border-color-medium);
}

.tm-table td {
	padding:11px 7px;
	border-bottom:1px solid var(--border-color-medium);
	vertical-align:middle;
	font-size:12px;
	color:var(--color-text);
	min-width:0;
}

.tm-table tbody tr:last-child td {
	border-bottom:0;
}

.tm-table tbody tr:hover {
	background:var(--background-color-hover);
}

.tm-cell-stack {
	display:flex;
	flex-direction:column;
	gap:4px;
	min-width:0;
	line-height:1.35;
}

/* 终端信息：主机名和 MAC 限制在相近宽度 */

.tm-device-compact {
	display:flex;
	align-items:center;
	gap:8px;
	min-width:0;
	width:100%;
}

.tm-device-compact .tm-avatar {
	width:30px;
	height:30px;
	flex:0 0 30px;
}

.tm-device-meta {
	min-width:0;
	max-width:145px;
	flex:1 1 auto;
	overflow:hidden;
}

.tm-device-name {
	display:block;
	width:100%;
	max-width:145px;
	overflow:hidden;
	text-overflow:ellipsis;
	white-space:nowrap;
	color:var(--color-text);
	font-weight:600;
}

.tm-mac {
	display:block;
	width:100%;
	max-width:145px;
	overflow:hidden;
	text-overflow:ellipsis;
	color:#98a2ae;
	font-size:11px;
	margin-top:4px;
	white-space:nowrap;
	font-variant-numeric:tabular-nums;
}

.tm-device-offline .tm-device-name {
	color:#a6adb7;
	font-weight:400;
}

.tm-device-offline .tm-mac {
	color:#c0c5cc;
}

/* IP 独立列：IPv4 / IPv6 自动省略 */

.tm-ip-stack {
	display:flex;
	flex-direction:column;
	gap:5px;
	width:100%;
	max-width:150px;
	min-width:0;
	overflow:hidden;
}

.tm-ip-line {
	display:block;
	width:100%;
	max-width:150px;
	min-width:0;
	overflow:hidden;
	text-overflow:ellipsis;
	white-space:nowrap;
	font-size:11px;
	font-variant-numeric:tabular-nums;
	color:var(--color-text);
}

/* 流量 */

.tm-pair {
	display:flex;
	flex-direction:column;
	gap:4px;
	white-space:nowrap;
	font-variant-numeric:tabular-nums;
}

.tm-pair-line {
	display:flex;
	align-items:center;
	gap:4px;
}

.tm-download {
	color:#4385df !important;
}

.tm-upload {
	color:#20a56b !important;
}

.tm-recent {
	display:flex;
	flex-direction:column;
	gap:5px;
	font-size:11px;
	line-height:1.35;
}

.tm-recent span {
	white-space:nowrap;
}

/* 设备头像 */

.tm-device {
	display:flex;
	align-items:center;
	gap:10px;
	min-width:0;
}

.tm-avatar {
	width:36px;
	height:36px;
	flex:0 0 36px;
	display:flex;
	align-items:center;
	justify-content:center;
	border-radius:9px;
	color:#fff;
	font-weight:700;
	font-size:14px;
}

.tm-c0 { background:#4385df; }
.tm-c1 { background:#ef982d; }
.tm-c2 { background:#20a56b; }
.tm-c3 { background:#8b69d5; }
.tm-c4 { background:#df669b; }
.tm-c5 { background:#18a6a0; }

/* 状态和 Wi-Fi */

.tm-status {
	display:inline-flex;
	align-items:center;
	gap:5px;
	border-radius:5px;
	padding:4px 8px;
	font-size:11px;
	white-space:nowrap;
}

.tm-online {
	background:rgba(32,165,107,.12);
	color:#15945d;
}

.tm-offline {
	background:var(--background-color-low);
	color:#929ba7;
}

.tm-signal-good {
	color:#20a56b !important;
	white-space:nowrap;
}

.tm-signal-mid {
	color:#d69a25 !important;
	white-space:nowrap;
}

.tm-signal-weak {
	color:#df6b45 !important;
	white-space:nowrap;
}

.tm-signal-na {
	color:var(--color-text-secondary) !important;
}

.tm-band {
	color:var(--color-text-secondary);
}

.tm-source {
	display:inline-block;
	padding:4px 7px;
	border-radius:4px;
	background:var(--background-color-low);
	color:var(--color-text-secondary);
	font-size:11px;
	white-space:nowrap;
}

.tm-action button {
	white-space:nowrap;
	font-size:12px;
}

.tm-empty {
	padding:36px 15px !important;
	text-align:center;
	color:var(--color-text-secondary) !important;
}

/* 卡片视图 */

.tm-cards {
	display:none;
	flex-wrap:wrap;
	gap:12px;
	align-items:stretch;
}

.tm-card {
	flex:1 1 360px;
	min-width:290px;
	max-width:520px;
	border:1px solid var(--border-color-medium);
	border-radius:9px;
	background:var(--background-color);
	padding:14px;
	box-shadow:0 1px 2px rgba(0,0,0,.035);
}

.tm-card-head {
	display:flex;
	align-items:flex-start;
	justify-content:space-between;
	gap:10px;
	padding-bottom:12px;
	border-bottom:1px solid var(--border-color-medium);
}

.tm-card-head .tm-device {
	min-width:0;
}

.tm-card-head .tm-device-name {
	max-width:145px;
}

.tm-card-ip {
	color:var(--color-text-secondary);
	font-size:11px;
	margin-top:5px;
	max-width:100%;
	line-height:1.6;
	overflow-wrap:anywhere;
	word-break:break-all;
}

.tm-card-grid {
	display:grid;
	grid-template-columns:repeat(2,minmax(0,1fr));
	gap:12px 10px;
	padding:13px 0;
}

.tm-card-item {
	min-width:0;
}

.tm-card-label {
	color:var(--color-text-secondary);
	font-size:11px;
	margin-bottom:4px;
}

.tm-card-value {
	color:var(--color-text);
	font-size:13px;
	font-weight:600;
	overflow-wrap:anywhere;
	font-variant-numeric:tabular-nums;
}

.tm-card-value.tm-download {
	color:#4385df !important;
}

.tm-card-value.tm-upload {
	color:#20a56b !important;
}

.tm-card-foot {
	display:flex;
	align-items:center;
	justify-content:space-between;
	gap:8px;
	padding-top:10px;
	border-top:1px solid var(--border-color-medium);
}

.tm-card-foot .tm-mac {
	overflow:hidden;
	text-overflow:ellipsis;
}

.tm-card-foot button {
	white-space:nowrap;
}

.tm-view-list .tm-table-wrap {
	display:block;
}

.tm-view-list .tm-cards {
	display:none;
}

.tm-view-card .tm-table-wrap {
	display:none;
}

.tm-view-card .tm-cards {
	display:flex;
}

.tm-empty-card {
	width:100%;
	padding:36px 15px;
	text-align:center;
	color:var(--color-text-secondary);
	border:1px dashed var(--border-color-medium);
	border-radius:9px;
}

@media(max-width:700px) {
	.tm-stats {
		gap:7px;
	}

	.tm-stat {
		padding:11px 9px;
	}

	.tm-stat-value {
		font-size:21px;
	}

	.tm-stat-label {
		font-size:11px;
	}

	.tm-toolbar {
		align-items:stretch;
	}

	.tm-toolbar-left {
		flex-basis:100%;
	}

	.tm-search {
		width:100%;
		flex:1 1 100%;
	}

	.tm-view-switch {
		margin-left:auto;
	}

	.tm-card {
		flex-basis:100%;
		min-width:0;
	}
}
`;

	document.head.appendChild(E('style', {
		id: 'terminal-manager-style'
	}, [ css ]));
}

return view.extend({
	load: function() {
		return Promise.all([
			callDevices(),
			callSummary()
		]);
	},

	render: function(data) {
		addStyle();

		var deviceResult = obj(data[0]);
		var summary = obj(data[1]);
		var devices = deviceResult.devices || [];
		var viewMode = readViewMode();
		var filterValue = 'all';

		var root = E('div', {
			'class': 'cbi-map tm-wrap tm-view-' + viewMode
		}, [
			E('h2', {}, _('终端管理')),

			E('p', {
				'class': 'tm-intro'
			}, '统一查看局域网终端状态、实时速率、Wi-Fi 信息和流量统计。'),

			E('div', {
				'class': 'tm-alert'
			}, '累计流量来自 nlbwmon，按 MAC 地址汇总；实时速率、信号和频段由后端采集数据提供。无线设备显示 Wi-Fi 信号及频段，有线设备的 Wi-Fi 信息显示“不适用”。')
		]);

		var statTotal = E('div', {
			'class': 'tm-stat-value'
		}, String(summary.total || 0));

		var statOnline = E('div', {
			'class': 'tm-stat-value'
		}, String(summary.online || 0));

		var statOffline = E('div', {
			'class': 'tm-stat-value'
		}, String(summary.offline || 0));

		root.appendChild(E('div', {
			'class': 'tm-stats'
		}, [
			E('div', {
				'class': 'tm-stat tm-stat-total'
			}, [
				E('div', { 'class': 'tm-stat-label' }, '设备总数'),
				statTotal
			]),

			E('div', {
				'class': 'tm-stat tm-stat-online'
			}, [
				E('div', { 'class': 'tm-stat-label' }, '在线设备'),
				statOnline
			]),

			E('div', {
				'class': 'tm-stat tm-stat-offline'
			}, [
				E('div', { 'class': 'tm-stat-label' }, '离线设备'),
				statOffline
			])
		]));

		var search = E('input', {
			'type': 'search',
			'class': 'tm-search',
			'placeholder': '搜索设备名称、IP 或 MAC 地址'
		});

		var filters = E('div', {
			'class': 'tm-filters'
		});

		var filterButtons = {};

		[
			[ 'all', '全部设备' ],
			[ 'online', '在线' ],
			[ 'offline', '离线' ]
		].forEach(function(item) {
			var button = E('button', {
				'type': 'button',
				'class': 'tm-filter' + (item[0] === 'all' ? ' active' : '')
			}, item[1]);

			button.addEventListener('click', function() {
				filterValue = item[0];

				Object.keys(filterButtons).forEach(function(key) {
					filterButtons[key].classList.toggle(
						'active',
						key === filterValue
					);
				});

				drawDevices();
			});

			filterButtons[item[0]] = button;
			filters.appendChild(button);
		});

		var listButton = E('button', {
			'type': 'button',
			'class': 'tm-view-btn' + (viewMode === 'list' ? ' active' : '')
		}, '☷ 列表');

		var cardButton = E('button', {
			'type': 'button',
			'class': 'tm-view-btn' + (viewMode === 'card' ? ' active' : '')
		}, '▦ 卡片');

		var viewSwitch = E('div', {
			'class': 'tm-view-switch'
		}, [
			listButton,
			cardButton
		]);

		function setViewMode(mode) {
			if (mode !== 'list' && mode !== 'card')
				return;

			viewMode = mode;

			root.classList.toggle('tm-view-list', mode === 'list');
			root.classList.toggle('tm-view-card', mode === 'card');

			listButton.classList.toggle('active', mode === 'list');
			cardButton.classList.toggle('active', mode === 'card');

			saveViewMode(mode);
		}

		listButton.addEventListener('click', function() {
			setViewMode('list');
		});

		cardButton.addEventListener('click', function() {
			setViewMode('card');
		});

		root.appendChild(E('div', {
			'class': 'tm-toolbar'
		}, [
			E('div', {
				'class': 'tm-toolbar-left'
			}, [
				search,
				filters
			]),
			viewSwitch
		]));

		var resultCount = E('div', {
			'class': 'tm-result-count'
		}, '显示 0 台设备');

		root.appendChild(resultCount);

		var table = E('table', {
			'class': 'tm-table'
		}, [
			E('thead', {}, [
				E('tr', {}, [
					E('th', {}, '终端信息'),
					E('th', {}, 'IP 地址'),
					E('th', {}, '状态'),
					E('th', {}, '在线时长'),
					E('th', {}, 'Wi-Fi 信息'),
					E('th', {}, '实时下载 / 上传'),
					E('th', {}, '累计下载 / 上传'),
					E('th', {}, '最近上线 / 离线'),
					E('th', {}, '操作')
				])
			])
		]);

		var tbody = E('tbody');
		table.appendChild(tbody);

		var tableWrap = E('div', {
			'class': 'tm-table-wrap'
		}, [ table ]);

		var cardsWrap = E('div', {
			'class': 'tm-cards'
		});

		root.appendChild(tableWrap);
		root.appendChild(cardsWrap);

		function makeHistoryButton(device) {
			var button = E('button', {
				'class': 'btn cbi-button cbi-button-action tm-action',
				'type': 'button'
			}, '上下线记录');

			button.addEventListener('click', function() {
				callHistory(device.mac, 100).then(function(result) {
					result = obj(result);

					var rows = (result.events || []).map(function(event) {
						var duration = event.type === 'offline' ?
							Math.floor(number(event.duration) / 60) + ' 分钟' :
							'—';

						return E('tr', {}, [
							E('td', {}, event.type === 'online' ? '上线' : '下线'),
							E('td', {}, event.time_str || time(event.timestamp)),
							E('td', {}, duration)
						]);
					});

					var historyTable = E('table', {
						'class': 'table'
					}, [
						E('tr', {}, [
							E('th', {}, '事件'),
							E('th', {}, '时间'),
							E('th', {}, '本次在线时长')
						])
					].concat(rows));

					ui.showModal('设备上下线记录', [
						E('h3', {}, (device.hostname || '未知设备') + ' (' + device.mac + ')'),
						historyTable,
						E('div', {
							'class': 'right'
						}, [
							E('button', {
								'class': 'btn',
								'click': ui.hideModal
							}, '关闭')
						])
					]);
				}).catch(function(err) {
					ui.addNotification(null, E('p', {}, '读取历史失败：' + err));
				});
			});

			return button;
		}

		function deviceIdentity(device) {
			var name = device.hostname || '未知设备';

			var avatar = E('div', {
				'class': 'tm-avatar tm-c' + colorIndex(device.mac)
			}, initial(name, device.mac));

			return E('div', {
				'class': 'tm-device' + (device.online ? '' : ' tm-device-offline')
			}, [
				avatar,
				E('div', {
					'class': 'tm-device-meta'
				}, [
					E('div', {
						'class': 'tm-device-name',
						'title': name
					}, name),

					E('div', {
						'class': 'tm-mac',
						'title': device.mac || ''
					}, device.mac || '—')
				])
			]);
		}

		function cardItem(label, value, extraClass) {
			return E('div', {
				'class': 'tm-card-item'
			}, [
				E('div', {
					'class': 'tm-card-label'
				}, label),

				E('div', {
					'class': 'tm-card-value' + (extraClass ? ' ' + extraClass : '')
				}, value)
			]);
		}

		function drawDevices() {
			while (tbody.firstChild)
				tbody.removeChild(tbody.firstChild);

			while (cardsWrap.firstChild)
				cardsWrap.removeChild(cardsWrap.firstChild);

			var keyword = String(search.value || '').toLowerCase().trim();

			var visible = devices.filter(function(device) {
				if (filterValue === 'online' && !device.online)
					return false;

				if (filterValue === 'offline' && device.online)
					return false;

				var haystack = [
					device.hostname,
					ipText(device),
					device.mac
				].join(' ').toLowerCase();

				return haystack.indexOf(keyword) !== -1;
			});

			resultCount.textContent =
				'显示 ' + visible.length + ' / ' + devices.length + ' 台设备';

			if (!visible.length) {
				var message = keyword || filterValue !== 'all' ?
					'没有找到符合条件的设备' :
					'暂未发现设备';

				tbody.appendChild(E('tr', {}, [
					E('td', {
						'class': 'tm-empty',
						'colspan': '9'
					}, message)
				]));

				cardsWrap.appendChild(E('div', {
					'class': 'tm-empty-card'
				}, message));

				return;
			}

			visible.forEach(function(device) {
				var wifi = isWifiDevice(device);
				var signal = signalInfo(device.wifi_signal);
				var band = wifi ? wifiBand(device) : '不适用';
				var channel = wifi ? wifiChannel(device) : '不适用';
				var signalText = wifi ? signal.text : '不适用';

				var status = E('span', {
					'class': 'tm-status ' +
						(device.online ? 'tm-online' : 'tm-offline')
				}, device.online ? '● 在线' : '○ 离线');

				var historyButton = makeHistoryButton(device);
				var name = device.hostname || '未知设备';

				/* 终端信息列 */

				var identityCompact = E('div', {
					'class': 'tm-device-compact' +
						(device.online ? '' : ' tm-device-offline')
				}, [
					E('div', {
						'class': 'tm-avatar tm-c' + colorIndex(device.mac)
					}, initial(name, device.mac)),

					E('div', {
						'class': 'tm-device-meta'
					}, [
						E('div', {
							'class': 'tm-device-name',
							'title': name
						}, name),

						E('div', {
							'class': 'tm-mac',
							'title': device.mac || ''
						}, device.mac || '—')
					])
				]);

				/* Wi-Fi 信息列 */

				var wifiCell = wifi ?
					E('div', {
						'class': 'tm-cell-stack'
					}, [
						E('strong', {}, bandShort(device) + ' / ' + channel),

						E('span', {
							'class': signal.cls
						}, signalQuality(device.wifi_signal))
					]) :
					E('div', {
						'class': 'tm-cell-stack'
					}, [
						E('span', {}, '有线连接'),

						E('span', {
							'class': 'tm-signal-na'
						}, '—')
					]);

				/* 实时速率 */

				var realtimeCell = E('div', {
					'class': 'tm-pair'
				}, [
					E('span', {
						'class': 'tm-pair-line tm-download'
					}, '↓ ' + formatRate(device.download_rate)),

					E('span', {
						'class': 'tm-pair-line tm-upload'
					}, '↑ ' + formatRate(device.upload_rate))
				]);

				/* 累计流量 */

				var trafficCell = E('div', {
					'class': 'tm-pair'
				}, [
					E('span', {
						'class': 'tm-pair-line tm-download'
					}, '↓ ' + trafficValue(device, 'download_bytes')),

					E('span', {
						'class': 'tm-pair-line tm-upload'
					}, '↑ ' + trafficValue(device, 'upload_bytes')),

					E('span', {
						'class': 'tm-pair-line'
					}, '合计 ' + trafficValue(device, 'total_bytes'))
				]);

				/* 最近活动 */

				var recentCell = E('div', {
					'class': 'tm-recent'
				}, [
					E('span', {}, '上 ' + compactTime(device.last_online)),
					E('span', {}, '下 ' + compactTime(device.last_offline))
				]);

				var row = E('tr', {}, [
					E('td', {}, [ identityCompact ]),

					E('td', {}, [
						ipCell(device)
					]),

					E('td', {}, [
						status,

						E('div', {
							'class': 'tm-source'
						}, sourceName(device.source))
					]),

					E('td', {
						'class': 'tm-duration'
					}, formatDuration(device.session_start, device.online)),

					E('td', {}, [
						wifiCell
					]),

					E('td', {}, [
						realtimeCell
					]),

					E('td', {}, [
						trafficCell
					]),

					E('td', {}, [
						recentCell
					]),

					E('td', {
						'class': 'tm-action'
					}, [
						historyButton
					])
				]);

				tbody.appendChild(row);

				/* 卡片视图 */

				var ips = ipAddresses(device);

				var cardIP = [ ips.ipv4, ips.ipv6 ]
					.filter(Boolean)
					.join(' / ');

				var card = E('div', {
					'class': 'tm-card'
				}, [
					E('div', {
						'class': 'tm-card-head'
					}, [
						E('div', {
							'style': 'min-width:0;flex:1'
						}, [
							deviceIdentity(device),

							E('div', {
								'class': 'tm-card-ip',
								'title': cardIP
							}, cardIP || '—')
						]),

						E('span', {
							'class': 'tm-status ' +
								(device.online ? 'tm-online' : 'tm-offline')
						}, device.online ? '● 在线' : '○ 离线')
					]),

					E('div', {
						'class': 'tm-card-grid'
					}, [
						cardItem('实时下载', formatRate(device.download_rate), 'tm-download'),
						cardItem('实时上传', formatRate(device.upload_rate), 'tm-upload'),
						cardItem('Wi-Fi 信号', signalText, wifi ? signal.cls : ''),
						cardItem('频段 / 信道', wifi ? (band + ' / ' + channel) : '不适用'),
						cardItem('本次在线时长', formatDuration(device.session_start, device.online)),
						cardItem('设备来源', sourceName(device.source)),
						cardItem('累计下载', trafficValue(device, 'download_bytes')),
						cardItem('累计上传', trafficValue(device, 'upload_bytes')),
						cardItem('累计流量', trafficValue(device, 'total_bytes')),
						cardItem('最近上线', time(device.last_online)),
						cardItem('最近离线', time(device.last_offline))
					]),

					E('div', {
						'class': 'tm-card-foot'
					}, [
						E('div', {
							'class': 'tm-mac',
							'title': device.mac || ''
						}, device.mac || '—'),

						makeHistoryButton(device)
					])
				]);

				cardsWrap.appendChild(card);
			});
		}

		search.addEventListener('input', drawDevices);
		drawDevices();

		poll.add(function() {
			return Promise.all([
				callDevices(),
				callSummary()
			]).then(function(next) {
				var nextDeviceResult = obj(next[0]);

				devices = nextDeviceResult.devices || [];
				summary = obj(next[1]);

				statTotal.textContent = String(summary.total || 0);
				statOnline.textContent = String(summary.online || 0);
				statOffline.textContent = String(summary.offline || 0);

				drawDevices();
			}).catch(function(err) {
				console.warn('terminal-manager refresh failed:', err);
			});
		}, 3);

		return root;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
