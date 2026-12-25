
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

var callMode = rpc.declare({
	object: 'luci.terminal-manager',
	method: 'get_mode'
});

var callSetMode = rpc.declare({
	object: 'luci.terminal-manager',
	method: 'set_mode',
	params: [ 'mode' ]
});

var callProfiles = rpc.declare({ object: 'luci.terminal-manager', method: 'profiles' });
var callSaveProfile = rpc.declare({
	object: 'luci.terminal-manager', method: 'save_profile',
	params: [ 'id', 'name', 'type', 'notes', 'room', 'macs', 'ipv4' ]
});
var callDeleteProfile = rpc.declare({
	object: 'luci.terminal-manager', method: 'delete_profile', params: [ 'id' ]
});
var callMergeProfiles = rpc.declare({
	object: 'luci.terminal-manager', method: 'merge_profiles',
	params: [ 'source_id', 'target_id' ]
});
var callSetLimits = rpc.declare({ object: 'luci.terminal-manager', method: 'set_limits', params: [ 'id', 'download', 'upload', 'enabled' ] });
var callGetLimits = rpc.declare({ object: 'luci.terminal-manager', method: 'get_limits' });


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
	var compact = String(band || '').replace(/\s+/g, '').toLowerCase();

	if (compact === '5ghz' || compact === '5g') return '5G';
	if (compact === '2.4ghz' || compact === '2.4g') return '2.4G';
	if (compact === '6ghz' || compact === '6g') return '6G';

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

	/* Support both the legacy UI field names and the current ubus payload. */
	if (device.band)
		return String(device.band);

	var frequency = Number(device.wifi_frequency || device.frequency || device.freq || 0);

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

function wifiSignal(device) {
	if (device.wifi_signal !== undefined && device.wifi_signal !== null)
		return device.wifi_signal;
	return device.signal;
}

function formatBitRate(value) {
	var n = Number(value);
	if (!Number.isFinite(n) || n < 0)
		return '—';
	var units = [ 'bit/s', 'Kbit/s', 'Mbit/s', 'Gbit/s', 'Tbit/s' ];
	var i = 0;
	while (n >= 1000 && i < units.length - 1) {
		n /= 1000;
		i++;
	}
	return (n >= 100 ? n.toFixed(0) : (n >= 10 ? n.toFixed(1) : n.toFixed(2))) + ' ' + units[i];
}

function downloadRateText(device) {
	if (device.download_rate !== undefined && device.download_rate !== null)
		return formatRate(device.download_rate);
	/* hostapd tx is AP -> client (download); *_bps is bits per second. */
	if (device.tx_rate_bps !== undefined && device.tx_rate_bps !== null)
		return formatBitRate(device.tx_rate_bps);
	return '—';
}

function uploadRateText(device) {
	if (device.upload_rate !== undefined && device.upload_rate !== null)
		return formatRate(device.upload_rate);
	/* hostapd rx is client -> AP (upload); *_bps is bits per second. */
	if (device.rx_rate_bps !== undefined && device.rx_rate_bps !== null)
		return formatBitRate(device.rx_rate_bps);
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
	var ipv6Values = [];
	var rawIPv6 = device.ipv6 || device.ipv6_address || device.ip6 || [];
	if (Array.isArray(rawIPv6))
		ipv6Values = ipv6Values.concat(rawIPv6);
	else if (rawIPv6)
		ipv6Values.push(rawIPv6);
	var candidates = [];

	if (Array.isArray(device.ips))
		candidates = candidates.concat(device.ips);

	if (device.ip)
		candidates.push(device.ip);

	candidates.forEach(function(value) {
		value = String(value || '').trim();

		if (!value)
			return;

		if (value.indexOf(':') !== -1)
			ipv6Values.push(value);
		else if (isIPv4(value) && !ipv4)
			ipv4 = value;
	});

	ipv6Values = ipv6Values.map(function(value) {
		return String(value || '').trim();
	}).filter(function(value, index, values) {
		return value && !/^fe[89ab][0-9a-f]:/i.test(value) &&
			values.indexOf(value) === index;
	});
	return {
		ipv4: String(ipv4 || ''),
		ipv6: ipv6Values
	};
}

function ipText(device) {
	var ips = ipAddresses(device);

	return [ ips.ipv4 ].concat(ips.ipv6).filter(Boolean).join(' ');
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

	].concat(ips.ipv6.length ? ips.ipv6.map(function(ip) {
		return E('span', { 'title': ip, 'class': 'tm-ip-line tm-ipv6-line' }, ip);
	}) : [ E('span', { 'class': 'tm-ip-line tm-ipv6-line' }, '—') ]));
}

function isWifiDevice(device) {
	return device.source === 'wifi' ||
		device.wifi_signal !== undefined ||
		device.wifi_band !== undefined ||
		device.wifi_frequency !== undefined ||
		device.signal !== undefined ||
		device.band !== undefined;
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

function deviceBrand(device) {
	/* Hostname matching is deliberate: randomized Android MAC addresses make
	 * OUI-based manufacturer guesses unreliable. */
	/* Match both the user-facing profile name and the actual DHCP/Wi-Fi hostname.
	 * A custom label such as "客厅手机" must not hide a HUAWEI/OnePlus hostname. */
	var name = [ device.display_name || '', device.hostname || '' ].join(' ').toLowerCase();
	if (name.indexOf('oppo') !== -1) return 'oppo';
	if (name.indexOf('realme') !== -1) return 'realme';
	if (name.indexOf('huawei') !== -1) return 'huawei';
	if (name.indexOf('honor') !== -1) return 'honor';
	if (name.indexOf('vivo') !== -1) return 'vivo';
	if (name.indexOf('xiaomi') !== -1 || name.indexOf('mi-') === 0) return 'xiaomi';
	if (name.indexOf('redmi') !== -1) return 'redmi';
	if (name.indexOf('samsung') !== -1 || name.indexOf('galaxy') !== -1) return 'samsung';
	if (name.indexOf('iphone') !== -1 || name.indexOf('ipad') !== -1 || name.indexOf('macbook') !== -1 || name.indexOf('imac') !== -1) return 'apple';
	if (name.indexOf('oneplus') !== -1 || name.indexOf('one-plus') !== -1) return 'oneplus';
	if (name.indexOf('pixel') !== -1 || name.indexOf('google') !== -1) return 'google';
	return null;
}

function deviceLogo(device) {
	var name = String(device.display_name || device.hostname || '').toLowerCase();
	if (/iphone|ipad|android|phone|手机|pixel|huawei|xiaomi|redmi|oppo|vivo|realme|samsung/.test(name))
		return 'phone';
	if (/windows|desktop|pc-|laptop|macbook|notebook|电脑/.test(name))
		return 'computer';
	if (/tv|电视|smart.?tv|android.?tv|小米盒子|盒子/.test(name))
		return 'tv';
	if (/tablet|平板/.test(name))
		return 'tablet';
	if (/printer|打印/.test(name))
		return 'printer';
	if (/camera|cam-|摄像|ipc|nvr/.test(name))
		return 'camera';
	if (/speaker|音箱|soundbar|airplay/.test(name))
		return 'speaker';
	if (/game|xbox|playstation|switch|ps[45]/.test(name))
		return 'game';
	if (/nas|synology|qnap|存储/.test(name))
		return 'nas';
	if (/router|ap-|access.?point|路由/.test(name))
		return 'router';
	return 'unknown';
}

function deviceAvatar(device, extraClass) {
	var brand = deviceBrand(device);
	var generic = deviceLogo(device);
	var logo = brand || generic;
	var name = String(device.display_name || device.hostname || '未知设备');
	var avatar = E('div', {
		'class': (extraClass || 'tm-avatar') + ' tm-avatar-logo tm-c' + colorIndex(device.mac),
		'title': name
	});
	if (logo) {
		var img = E('img', {
			'class': 'tm-brand-logo',
			'src': '/luci-static/resources/terminal-manager/logos/' + logo + '.png?v=18',
			'alt': logo.toUpperCase()
		});
		img.addEventListener('error', function() {
			img.style.display = 'none';
			avatar.textContent = '•';
		});
		avatar.appendChild(img);
	}
	else {
		avatar.textContent = generic;
	}
	return avatar;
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

	/* On phones always start with the compact card layout. Desktop keeps its saved preference. */
	if (mobile)
		return 'card';

	var mode = 'list';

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
	font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",Roboto,sans-serif;
}
.tm-wrap button,.tm-wrap input,.tm-wrap select,.tm-wrap textarea {
	font-family:inherit;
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
	min-width:1024px;
	table-layout:fixed;
	border-collapse:separate;
	border-spacing:0;
	margin:0;
}

.tm-table th:nth-child(1),
.tm-table td:nth-child(1) { width:14%; }
.tm-table th:nth-child(2),
.tm-table td:nth-child(2) { width:18%; }
.tm-table th:nth-child(3),
.tm-table td:nth-child(3) { width:10%; }
.tm-table th:nth-child(4),
.tm-table td:nth-child(4) { width:7%; }
.tm-table th:nth-child(5),
.tm-table td:nth-child(5) { width:9%; }
.tm-table th:nth-child(6),
.tm-table td:nth-child(6) { width:10%; }
.tm-table th:nth-child(7),
.tm-table td:nth-child(7) { width:14%; }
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
	gap:3px;
	width:100%;
	max-width:none;
	min-width:0;
	overflow:hidden;
}

.tm-ip-line {
	display:block;
	width:100%;
	max-width:15ch;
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

.tm-status-line {
	display:flex;
	flex-direction:column;
	align-items:flex-start;
	justify-content:center;
	gap:4px;
	min-width:0;
	white-space:nowrap;
}

.tm-status-line .tm-status {
	flex:0 0 auto;
	padding:3px 6px;
}

.tm-source {
	display:inline-block;
	max-width:100%;
	min-width:0;
	padding:2px 5px;
	border-radius:4px;
	background:var(--background-color-low);
	color:var(--color-text-secondary);
	font-size:10px;
	white-space:nowrap;
	overflow:hidden;
	text-overflow:ellipsis;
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
		flex:1 1 100%;
		min-width:0;
		max-width:none;
		padding:12px;
		border-radius:12px;
	}

	.tm-card-head { gap:7px; padding-bottom:10px; }
	.tm-card-head .tm-device-name { max-width:190px; }
	.tm-card-head .tm-avatar { width:34px; height:34px; flex-basis:34px; }
	.tm-card-ip { font-size:11px; line-height:1.45; overflow-wrap:anywhere; }
	.tm-card-primary { gap:10px 8px; padding:11px 0; }
	.tm-card-primary .tm-card-item { padding:8px; border-radius:8px; background:var(--background-color-low); }
	.tm-card-primary .tm-card-label { font-size:11px; }
	.tm-card-primary .tm-card-value { font-size:14px; }
	.tm-card-details { border-top:1px solid var(--border-color-medium); padding-top:9px; }
	.tm-card-details summary { cursor:pointer; color:var(--primary-color); font-size:12px; font-weight:600; min-height:30px; display:flex; align-items:center; }
	.tm-card-extra { padding:9px 0 3px; gap:10px 8px; }
	.tm-card-foot { padding-top:9px; }
	.tm-card-foot button { min-height:34px; padding:6px 12px; }
	.tm-filter,.tm-view-btn { min-height:36px; padding:7px 11px; }
	.tm-recent-panel { padding:11px; }
	.tm-recent-panel table { min-width:560px; }
}

@media(max-width:380px) {
	.tm-stats { grid-template-columns:repeat(3,minmax(0,1fr)); }
	.tm-stat-value { font-size:18px; }
	.tm-card-primary .tm-card-value { font-size:13px; }
}
`;

	css += `
.tm-mode-panel{display:flex;align-items:center;gap:12px;flex-wrap:nowrap;margin:10px 0 14px;padding:9px 12px;border:1px solid var(--border-color-medium);border-radius:10px;background:var(--background-color);min-width:0;box-sizing:border-box}
.tm-mode-head{display:flex;align-items:center;gap:9px;flex:0 0 auto;min-width:0}
.tm-mode-title{font-size:13px;font-weight:700;display:flex;align-items:center;gap:7px;white-space:nowrap}
.tm-mode-state{font-size:11px;color:var(--color-text-secondary);padding:3px 7px;border-radius:20px;background:var(--background-color-low);border:1px solid var(--border-color-medium);white-space:nowrap}
.tm-mode-options{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));align-items:center;gap:7px;flex:1 1 auto;min-width:0}
.tm-mode-option,.tm-mode-option:visited{appearance:none;-webkit-appearance:none;display:flex;align-items:center;justify-content:center;gap:6px;text-align:center;white-space:nowrap;width:100%;min-width:0;min-height:36px;box-sizing:border-box;padding:7px 7px!important;border:1px solid #2563eb!important;border-radius:7px!important;background:#eff6ff!important;color:#1d4ed8!important;cursor:pointer;font-size:11px;font-weight:650;line-height:1.25;text-decoration:none!important;box-shadow:none!important;transition:background .15s,color .15s,border-color .15s}
.tm-mode-option:hover{background:#dbeafe!important;border-color:#1d4ed8!important;color:#1e40af!important}
.tm-mode-option.active,.tm-mode-option.active:hover,.tm-mode-option[aria-pressed="true"]{background:#2563eb!important;border-color:#2563eb!important;color:#fff!important;box-shadow:0 1px 3px rgba(0,0,0,.16)!important}
.tm-mode-option:disabled{opacity:.65;cursor:wait}
.tm-mode-radio{display:none}
.tm-mode-option strong{display:inline;font-size:11px;margin:0;font-weight:700;color:inherit!important}
.tm-mode-option small{display:none}
.tm-mode-hint{display:none}
.tm-recent-desc{color:var(--color-text-secondary);font-size:12px}

.tm-profile-panel{margin:18px 0;padding:15px 16px;border:1px solid var(--border-color-medium);border-radius:12px;background:var(--background-color)}
.tm-profile-heading{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}.tm-profile-heading h3{margin:0 0 5px;font-size:15px}.tm-profile-heading p{margin:0 0 12px;color:var(--color-text-secondary);font-size:12px}
.tm-profile-form{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin-bottom:12px}
.tm-profile-input{width:100%;min-width:0;box-sizing:border-box}.tm-profile-form button{justify-self:start}
.tm-profile-list{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
.tm-profile-item{display:block;padding:11px;border:1px solid var(--border-color-medium);border-radius:9px;min-width:0;background:var(--background-color)}
.tm-profile-summary{display:flex;align-items:center;justify-content:space-between;gap:10px;min-width:0}.tm-profile-summary-main{display:flex;align-items:center;gap:9px;min-width:0;flex:1}.tm-profile-summary-text{display:flex;flex-direction:column;gap:3px;min-width:0}.tm-profile-avatar{width:38px;height:38px;min-width:38px;border-radius:10px;overflow:hidden;flex-shrink:0}.tm-profile-list-toggle{white-space:nowrap;font-size:12px}.tm-profile-summary-name{font-size:13px;font-weight:650;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.tm-profile-summary-meta{font-size:11px;color:var(--color-text-secondary);white-space:nowrap}.tm-profile-toggle{flex-shrink:0;font-size:11px;padding:4px 9px!important}.tm-profile-details{display:flex;flex-direction:column;gap:5px;margin-top:10px;padding-top:10px;border-top:1px solid var(--border-color-medium)}.tm-profile-details small{font-size:11px;color:var(--color-text-secondary);overflow-wrap:anywhere;line-height:1.5}.tm-profile-actions{display:flex;flex-direction:row;gap:6px;flex-shrink:0;margin-top:8px}.tm-profile-actions button{font-size:11px;padding:4px 8px}.tm-profile-empty{grid-column:1/-1;padding:15px;text-align:center;color:var(--color-text-secondary);font-size:12px;border:1px dashed var(--border-color-medium);border-radius:8px}
@media(max-width:800px){.tm-profile-form{grid-template-columns:repeat(2,minmax(0,1fr))}.tm-profile-list{grid-template-columns:1fr}}
@media(max-width:520px){.tm-profile-form{grid-template-columns:1fr}}
@media(max-width:650px){.tm-mode-panel{gap:7px;flex-wrap:wrap}.tm-mode-head{width:100%;justify-content:space-between}.tm-mode-options{flex:1 1 100%;grid-template-columns:repeat(3,minmax(0,1fr));gap:5px}.tm-mode-option{padding:7px 5px!important;font-size:11px;min-height:34px}.tm-mode-option strong{font-size:11px}}
.tm-avatar-logo{display:flex;align-items:center;justify-content:center;font-size:25px;line-height:1;overflow:hidden;isolation:isolate;clip-path:inset(0 round 9px)}
.tm-brand-logo{display:block;width:100%;height:100%;min-width:100%;min-height:100%;object-fit:contain;padding:4px;box-sizing:border-box;background:#fff;border-radius:inherit;clip-path:inset(0 round 9px);-webkit-mask-image:-webkit-radial-gradient(white,black)}
.tm-limit-runtime{font-size:11px;color:var(--color-text-secondary);margin:4px 0 0}.tm-limit-editor{display:flex;align-items:center;gap:6px;flex-wrap:wrap;width:100%;padding:8px 0;border-bottom:1px solid var(--border-color-medium);margin-bottom:4px}.tm-limit-editor input[type=number]{width:105px;max-width:30%;min-width:75px}.tm-limit-editor label{display:flex;align-items:center;gap:5px;font-size:12px}.tm-profile-body-toggle{white-space:nowrap;font-size:12px}.tm-profile-panel>.tm-profile-heading{align-items:center}.tm-profile-body{margin-top:12px}

.tm-recent-panel{margin-top:24px;padding:16px;border:1px solid var(--border-color-medium);border-radius:8px;background:var(--background-color);overflow:auto}
.tm-recent-panel h3{margin:0 0 4px;font-size:16px}
.tm-recent-table{width:100%;margin-top:10px}
.tm-recent-table td,.tm-recent-table th{padding:8px 10px;white-space:nowrap}
`;

	document.head.appendChild(E('style', {
		id: 'terminal-manager-style'
	}, [ css ]));
}

return view.extend({
	load: function() {
		return Promise.all([
			callDevices(),
			callSummary(),
			callMode(),
			callProfiles(),
                        callGetLimits()
		]);
	},

	render: function(data) {
		addStyle();

		var deviceResult = obj(data[0]);
		var summary = obj(data[1]);
		var modeInfo = obj(data[2]);
		var currentMode = modeInfo.mode || 'full';
		var devices = deviceResult.devices || [];
		var profiles = obj(data[3]).profiles || [];
                var limitRuntime = obj(data[4]).runtime || {};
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

		var modeHint = E('span', { 'class': 'tm-mode-hint' }, '');
		var modeState = E('span', { 'class': 'tm-mode-state' }, '当前：' + (currentMode === 'off' ? '关闭' : currentMode === 'basic' ? '基础模式' : '完整模式'));
		var modeOptions = E('div', { 'class': 'tm-mode-options' });
		var modeButtons = {};
		var modeDescriptions = {
			off: '停止后台采集，保留已有设备资料和历史记录',
			basic: '每 20 秒采集设备状态和上下线记录，资源占用较低',
			full: '每 5 秒采集设备状态，并采集 Wi-Fi 信号和实时速率'
		};
		function updateModePresentation() {
			Object.keys(modeButtons).forEach(function(mode) {
				modeButtons[mode].classList.toggle('active', mode === currentMode);
				modeButtons[mode].setAttribute('aria-pressed', mode === currentMode ? 'true' : 'false');
			});
			modeState.textContent = '当前：' + (currentMode === 'off' ? '关闭模式' : currentMode === 'basic' ? '基础模式' : '完整模式');
			modeHint.textContent = modeDescriptions[currentMode];
		}
		function chooseMode(mode) {
			if (mode === currentMode) return;
			Object.keys(modeButtons).forEach(function(key) { modeButtons[key].disabled = true; });
			callSetMode(mode).then(function(result) {
				result = obj(result);
				if (!result.ok) throw new Error(result.error || '模式切换失败');
				currentMode = result.mode;
				configurePolling();
				updateModePresentation();
				ui.addNotification(null, E('p', {}, '后台采集模式已切换'));
				return Promise.all([ callDevices(), callSummary(), callHistory('', 50), callProfiles() ]);
			}).then(function(result) {
				if (!result) return;
				devices = obj(result[0]).devices || [];
				summary = obj(result[1]);
				updateStats();
				drawDevices();
				drawRecentEvents(obj(result[2]).events || []);
				profiles = obj(result[3]).profiles || profiles;
				renderProfiles();
			}).catch(function(err) {
				ui.addNotification(null, E('p', {}, '切换采集模式失败：' + err));
			}).finally(function() {
				Object.keys(modeButtons).forEach(function(key) { modeButtons[key].disabled = false; });
			});
		}
		[
			[ 'off', '关闭 · 停止采集', '停止后台采集，保留已有设备资料和历史记录' ],
			[ 'basic', '基础 · 20秒/次', '每 20 秒采集设备状态和上下线记录，资源占用较低' ],
			[ 'full', '完整 · 5秒/次', '每 5 秒采集设备状态，并采集 Wi-Fi 信号和实时速率' ]
		].forEach(function(item) {
			var button = E('button', { 'type': 'button', 'class': 'tm-mode-option', 'aria-pressed': 'false', 'title': item[2] }, [
				E('span', { 'class': 'tm-mode-radio' }),
				E('strong', {}, item[1])
			]);
			button.addEventListener('click', function() { chooseMode(item[0]); });
			modeButtons[item[0]] = button;
			modeOptions.appendChild(button);
		});
		updateModePresentation();
		root.appendChild(E('section', { 'class': 'tm-mode-panel' }, [
			E('div', { 'class': 'tm-mode-head' }, [
				E('div', { 'class': 'tm-mode-title' }, [ E('span', {}, '⚙'), E('span', {}, '后台采集模式') ]),
				modeState
			]),
			modeOptions,
			modeHint
		]));

		/* Persistent device identity and manual registration */
		var profilePanel = E('section', { 'class': 'tm-profile-panel' });
                var limitRuntimeText = E('p', { 'class': 'tm-limit-runtime' }, '限速状态：' + (limitRuntime.message || '正在检查'));
		var profileBodyExpanded = false;
		var profileBody = E('div', { 'class': 'tm-profile-body', 'style': 'display:none' });
		var profileBodyToggle = E('button', { 'type': 'button', 'class': 'btn cbi-button-action tm-profile-body-toggle', 'aria-expanded': 'false' }, '设备限速设置 ▾');
		var profileList = E('div', { 'class': 'tm-profile-list' });
		var profileListExpanded = false;
		var profileListToggle = E('button', { 'type': 'button', 'class': 'btn tm-profile-list-toggle', 'aria-expanded': 'false' }, '展开设备资料');
		var profileListWrap = E('div', { 'class': 'tm-profile-list-wrap', 'style': 'display:none' }, [ profileList ]);
		var candidateList = E('div', { 'class': 'tm-profile-list', 'style': 'margin-top:12px' });
		var profileForm = E('div', { 'class': 'tm-profile-form' });
		var profileEditingId = '';
		/* Keep each profile's fold state across automatic refreshes. */
		var profileExpanded = Object.create(null);
		var profileName = E('input', { 'type': 'text', 'placeholder': '设备名称，例如：客厅电视', 'class': 'tm-profile-input' });
		var profileType = E('select', { 'class': 'tm-profile-input' }, [
			[ 'other', '未分类' ], [ 'phone', '手机' ], [ 'computer', '电脑' ], [ 'tablet', '平板' ],
			[ 'tv', '电视' ], [ 'game', '游戏机' ], [ 'monitor', '监控' ], [ 'camera', '摄像头' ],
			[ 'aircon', '空调' ], [ 'plug', '插座' ], [ 'modem', '上级光猫' ], [ 'router', '主路由' ],
			[ 'ap', '下级路由 / AP' ], [ 'switch', '交换机' ]
		].map(function(item) { return E('option', { value: item[0] }, item[1]); }));
		var profileRoom = E('input', { 'type': 'text', 'placeholder': '位置 / 房间（可选）', 'class': 'tm-profile-input' });
		var profileMacs = E('input', { 'type': 'text', 'placeholder': '关联 MAC，多个用逗号分隔（可留空）', 'class': 'tm-profile-input' });
		var profileIPv4 = E('input', { 'type': 'text', 'placeholder': '手动登记 IPv4（可选）', 'class': 'tm-profile-input' });
		var profileNotes = E('input', { 'type': 'text', 'placeholder': '备注（可选）', 'class': 'tm-profile-input' });
		var profileSave = E('button', { 'type': 'button', 'class': 'btn cbi-button cbi-button-positive' }, '保存设备');
		var profileCancel = E('button', { 'type': 'button', 'class': 'btn' }, '取消编辑');
		function resetProfileForm() {
			profileEditingId = ''; profileName.value = ''; profileType.value = 'other';
			profileRoom.value = ''; profileMacs.value = ''; profileIPv4.value = ''; profileNotes.value = '';
			profileCancel.style.display = 'none'; profileSave.textContent = '保存设备';
		}
		function renderCandidates() {
			while (candidateList.firstChild) candidateList.removeChild(candidateList.firstChild);
			var pairs = [];
			var byProfile = profiles.map(function(profile) {
				var macs = profile.macs || [];
				var member = devices.find(function(device) {
					return macs.indexOf(String(device.mac || '').toLowerCase()) !== -1 &&
						String(device.hostname || '').trim() !== '';
				});
				return { profile: profile, hostname: member ? String(member.hostname).trim().toLowerCase() : '' };
			});
			for (var i = 0; i < byProfile.length; i++) {
				for (var j = i + 1; j < byProfile.length; j++) {
					if (byProfile[i].hostname && byProfile[i].hostname === byProfile[j].hostname) {
						var left = byProfile[i].profile;
						var right = byProfile[j].profile;
						/* Prefer retaining a manually curated profile over an auto-created one. */
						if (left.auto_created && !right.auto_created) {
							var swap = left; left = right; right = swap;
						}
					var key = [ left.id, right.id ].sort().join('|');
					if (!pairs.some(function(pair) { return pair.key === key; }))
							pairs.push({ key: key, target: left, source: right, hostname: byProfile[i].hostname });
					}
				}
			}
			if (!pairs.length) {
				candidateList.appendChild(E('div', { 'class': 'tm-profile-empty' },
					'暂时没有明显的同设备候选。新 MAC 出现后，系统会根据相同主机名提供人工确认建议。'));
				return;
			}
			pairs.slice(0, 8).forEach(function(pair) {
				var sourceMacs = pair.source.macs || [];
				var row = E('div', { 'class': 'tm-profile-item' }, [
					E('div', { 'class': 'tm-profile-item-main' }, [
						E('strong', {}, (pair.target.name || '设备') + '  +  ' + (pair.source.name || '新设备')),
						E('span', { 'class': 'tm-profile-type' }, '疑似同一设备 · 主机名相同'),
						E('small', {}, '待关联 MAC：' + sourceMacs.join('、')),
						E('small', {}, '合并后保留 ID：' + pair.target.id + '，原 ID ' + pair.source.id + ' 将不再使用')
					]),
					E('div', { 'class': 'tm-profile-actions' }, [])
				]);
				var merge = E('button', { 'type': 'button', 'class': 'btn cbi-button-action' }, '确认是同一设备');
				merge.addEventListener('click', function() {
					if (!confirm('确认将 ' + sourceMacs.join('、') + ' 关联到“' + pair.target.name + '”？这会合并设备资料，不会删除原始 MAC 上下线历史。')) return;
					merge.disabled = true;
					callMergeProfiles(pair.source.id, pair.target.id).then(function(result) {
						result = obj(result);
						if (!result.ok) throw new Error(result.error || '合并失败');
						profiles = result.profiles || [];
						return Promise.all([ callDevices(), callProfiles() ]);
					}).then(function(result) {
						devices = obj(result[0]).devices || [];
						profiles = obj(result[1]).profiles || profiles;
						renderProfiles();
						drawDevices();
						ui.addNotification(null, E('p', {}, '设备 MAC 已合并到 ' + pair.target.id));
					}).catch(function(err) {
						ui.addNotification(null, E('p', {}, '合并设备失败：' + err));
						merge.disabled = false;
					});
				});
				row.lastChild.appendChild(merge);
				candidateList.appendChild(row);
			});
		}

		function renderProfiles() {
			while (profileList.firstChild) profileList.removeChild(profileList.firstChild);
			if (!profiles.length) {
				profileList.appendChild(E('div', { 'class': 'tm-profile-empty' }, '还没有登记设备。可以先添加设备资料，再关联一个或多个 MAC。'));
				profileListToggle.textContent = '展开设备资料（0）';
				profileListWrap.style.display = profileListExpanded ? '' : 'none';
				return;
			}
			profiles.forEach(function(profile) {
				var linked = profile.macs || [];
				var typeNames = { phone:'手机', computer:'电脑', tablet:'平板', tv:'电视', game:'游戏机', camera:'摄像头', monitor:'监控', aircon:'空调', plug:'插座', modem:'上级光猫', router:'主路由', ap:'下级路由 / AP', switch:'交换机', other:'未分类' };
				var members = devices.filter(function(d) { return linked.indexOf(String(d.mac || '').toLowerCase()) !== -1; });
				var online = members.filter(function(d) { return d.online; }).length;
				var down = members.reduce(function(sum, d) { return sum + number(d.download_bytes); }, 0);
				var up = members.reduce(function(sum, d) { return sum + number(d.upload_bytes); }, 0);
				var expanded = !!profileExpanded[profile.id];
				var profileAvatar = deviceAvatar({ hostname: (members[0] && members[0].hostname) || '', display_name: profile.name || '', mac: linked[0] || '' }, 'tm-profile-avatar');
				var details = E('div', { 'class': 'tm-profile-details', 'style': expanded ? '' : 'display:none' }, [
					E('small', { 'class': 'tm-profile-id', 'style': 'font-family:monospace' }, '设备 ID：' + (profile.id || '—')),
					E('small', {}, linked.length ? ('关联 MAC：' + linked.join('、')) : '手动登记 · 未关联 MAC'),
					E('small', {}, (members.length ? ('在线 ' + online + '/' + members.length + ' · ') : '状态未知 · ') + '下载 ' + formatBytes(down) + ' / 上传 ' + formatBytes(up) + (profile.ipv4 ? ' · IPv4 ' + profile.ipv4 : '')),
					E('small', {}, (profile.limits && profile.limits.enabled && (number(profile.limits.download) > 0 || number(profile.limits.upload) > 0)) ? ('限速：下载 ' + (number(profile.limits.download) || '不限速') + ' Mbps · 上传 ' + (number(profile.limits.upload) || '不限速') + ' Mbps') : '限速：未启用'),
					profile.notes ? E('small', {}, '备注：' + profile.notes) : E('span', {})
				]);
				var toggle = E('button', { 'type': 'button', 'class': 'btn tm-profile-toggle', 'aria-expanded': expanded ? 'true' : 'false' }, expanded ? '收起详情 ▴' : '展开详情 ▾');
				var card = E('div', { 'class': 'tm-profile-item' }, [
					E('div', { 'class': 'tm-profile-summary' }, [
						E('div', { 'class': 'tm-profile-summary-main' }, [
							profileAvatar,
							E('div', { 'class': 'tm-profile-summary-text' }, [
							E('strong', { 'class': 'tm-profile-summary-name', 'title': profile.name || '未命名设备' }, profile.name || '未命名设备'),
							E('span', { 'class': 'tm-profile-summary-meta' }, (typeNames[profile.type] || '未分类') + (profile.room ? ' · ' + profile.room : ''))
						])
						]),
						toggle
					]),
					details,
					E('div', { 'class': 'tm-profile-actions', 'style': expanded ? '' : 'display:none' }, [])
				]);
				toggle.addEventListener('click', function() {
					profileExpanded[profile.id] = !profileExpanded[profile.id];
					var open = !!profileExpanded[profile.id];
					details.style.display = open ? '' : 'none';
					card.lastChild.style.display = open ? '' : 'none';
					toggle.textContent = open ? '收起详情 ▴' : '展开详情 ▾';
					toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
				});
				var actions = card.lastChild;
                                var limitBox = E('span', { 'class': 'tm-limit-editor' });
                                var limitEnabled = E('input', { type: 'checkbox' });
                                var limitDown = E('input', { type: 'number', min: '0', max: '10000', step: '1', placeholder: '下载 Mbps' });
                                var limitUp = E('input', { type: 'number', min: '0', max: '10000', step: '1', placeholder: '上传 Mbps' });
                                var savedLimit = profile.limits || {};
                                limitEnabled.checked = savedLimit.enabled === true;
                                limitDown.value = number(savedLimit.download) || '';
                                limitUp.value = number(savedLimit.upload) || '';
                                limitBox.appendChild(E('label', {}, [ limitEnabled, '启用限速' ]));
                                limitBox.appendChild(limitDown); limitBox.appendChild(limitUp);
                                limitBox.appendChild(E('small', {}, '0 = 不限速'));
                                var saveLimit = E('button', { type: 'button', 'class': 'btn cbi-button-action' }, '应用限速');
                                saveLimit.addEventListener('click', function() {
                                        var d = Number(limitDown.value || 0), u = Number(limitUp.value || 0);
                                        if (!Number.isFinite(d) || !Number.isFinite(u) || d < 0 || u < 0 || d > 10000 || u > 10000) {
                                                ui.addNotification(null, E('p', {}, '限速值需为 0–10000 Mbps')); return;
                                        }
                                        saveLimit.disabled = true;
                                        callSetLimits(profile.id, Math.round(d), Math.round(u), limitEnabled.checked).then(function(result) {
                                                result = obj(result); if (!result.ok) throw new Error(result.error || '保存限速失败');
                                                profiles = result.profiles || profiles;
                                                renderProfiles();
                                                var rt = result.runtime || {};
                                                limitRuntime = rt; limitRuntimeText.textContent = '限速状态：' + (rt.message || '状态未知');
                                                ui.addNotification(null, E('p', {}, rt.message || '限速配置已保存'));
                                        }).catch(function(err) { ui.addNotification(null, E('p', {}, '限速设置失败：' + err)); })
                                        .finally(function() { saveLimit.disabled = false; });
                                });
                                limitBox.appendChild(saveLimit);
                                card.insertBefore(limitBox, actions);
				var edit = E('button', { 'type': 'button', 'class': 'btn' }, '编辑');
				edit.addEventListener('click', function() {
					profileBodyExpanded = true; profileBody.style.display = ''; profileBodyToggle.textContent = '收起设备资料管理'; profileBodyToggle.setAttribute('aria-expanded', 'true');
					profileListExpanded = true; profileListWrap.style.display = ''; profileListToggle.textContent = '收起设备资料（' + profiles.length + '）'; profileListToggle.setAttribute('aria-expanded', 'true');
					profileExpanded[profile.id] = true;
					profileEditingId = profile.id; profileName.value = profile.name || ''; profileType.value = profile.type || 'other';
					profileRoom.value = profile.room || ''; profileMacs.value = linked.join(', '); profileIPv4.value = profile.ipv4 || ''; profileNotes.value = profile.notes || '';
					profileCancel.style.display = ''; profileSave.textContent = '更新设备'; profileName.focus();
				});
				var remove = E('button', { 'type': 'button', 'class': 'btn cbi-button-negative' }, '删除');
				remove.addEventListener('click', function() {
					if (!confirm('确定删除设备资料“' + (profile.name || '') + '”？不会删除原有 MAC 采集记录和历史。')) return;
					callDeleteProfile(profile.id).then(function(result) {
						result = obj(result); if (!result.ok) throw new Error('删除失败');
						profiles = result.profiles || []; renderProfiles();
						return callDevices();
					}).then(function(result) { devices = obj(result).devices || []; drawDevices(); })
					.catch(function(err) { ui.addNotification(null, E('p', {}, '删除设备失败：' + err)); });
				});
				actions.appendChild(edit); actions.appendChild(remove); profileList.appendChild(card);
			});
			profileListToggle.textContent = (profileListExpanded ? '收起设备资料' : '展开设备资料') + '（' + profiles.length + '）';
			profileListWrap.style.display = profileListExpanded ? '' : 'none';
			profileListToggle.setAttribute('aria-expanded', profileListExpanded ? 'true' : 'false');
			renderCandidates();
		}
		profileSave.addEventListener('click', function() {
			if (!profileName.value.trim()) { ui.addNotification(null, E('p', {}, '请填写设备名称')); return; }
			profileSave.disabled = true;
			callSaveProfile(profileEditingId, profileName.value.trim(), profileType.value, profileNotes.value,
				profileRoom.value, profileMacs.value, profileIPv4.value).then(function(result) {
				result = obj(result); if (!result.ok) throw new Error(result.error || '保存失败');
				profiles = result.profiles || []; resetProfileForm(); renderProfiles();
				return callDevices();
			}).then(function(result) { devices = obj(result).devices || []; drawDevices(); ui.addNotification(null, E('p', {}, '设备资料已保存')); })
			.catch(function(err) { ui.addNotification(null, E('p', {}, '保存设备资料失败：' + err)); })
			.finally(function() { profileSave.disabled = false; });
		});
		profileCancel.addEventListener('click', resetProfileForm);
		profileCancel.style.display = 'none';
		profilePanel.appendChild(E('div', { 'class': 'tm-profile-heading' }, [
			E('div', {}, [ E('h3', {}, '设备资料管理'), E('p', {}, '设备资料主要供系统识别和关联；限速入口可直接从右侧按钮进入。'), limitRuntimeText ]),
			E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:flex-end' }, [ profileBodyToggle ])
		]));
		profileBodyToggle.addEventListener('click', function() {
			profileBodyExpanded = !profileBodyExpanded;
			profileBody.style.display = profileBodyExpanded ? '' : 'none';
			if (profileBodyExpanded) {
				profileListExpanded = true;
				profileListWrap.style.display = '';
				profileListToggle.textContent = '收起设备资料（' + profiles.length + '）';
				profileListToggle.setAttribute('aria-expanded', 'true');
			}
			profileBodyToggle.textContent = profileBodyExpanded ? '收起设备限速设置 ▴' : '设备限速设置 ▾';
			profileBodyToggle.setAttribute('aria-expanded', profileBodyExpanded ? 'true' : 'false');
		});
		profileListToggle.addEventListener('click', function() {
			profileListExpanded = !profileListExpanded;
			profileListWrap.style.display = profileListExpanded ? '' : 'none';
			profileListToggle.textContent = (profileListExpanded ? '收起设备资料' : '展开设备资料') + '（' + profiles.length + '）';
			profileListToggle.setAttribute('aria-expanded', profileListExpanded ? 'true' : 'false');
		});
		profileForm.appendChild(profileName); profileForm.appendChild(profileType); profileForm.appendChild(profileRoom);
		profileForm.appendChild(profileMacs); profileForm.appendChild(profileIPv4); profileForm.appendChild(profileNotes);
		profileForm.appendChild(profileSave); profileForm.appendChild(profileCancel);
		profileBody.appendChild(profileForm);
		profileBody.appendChild(profileListWrap);
		profileBody.appendChild(E('div', { 'class': 'tm-profile-heading', 'style': 'margin-top:18px' }, [
			E('div', {}, [ E('h3', {}, '疑似同一设备'), E('p', {}, '仅按相同主机名提出候选，不会自动合并；请确认后再关联 MAC。') ])
		]));
		profileBody.appendChild(candidateList);
		profilePanel.appendChild(profileBody);
		root.appendChild(profilePanel);
		renderProfiles();

		var statTotal = E('div', {
			'class': 'tm-stat-value'
		}, String(summary.total || 0));

		var statOnline = E('div', {
			'class': 'tm-stat-value'
		}, String(summary.online || 0));

		var statOffline = E('div', {
			'class': 'tm-stat-value'
		}, String(summary.offline || 0));

		function updateStats() {
			statTotal.textContent = String(summary.total || 0);
			statOnline.textContent = String(summary.online || 0);
			statOffline.textContent = String(summary.offline || 0);
		}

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
					E('th', {}, 'IP 地址（IPv4 / IPv6）'),
					E('th', {}, '状态 / 来源'),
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

		var recentWrap = E('section', { 'class': 'tm-recent-panel' }, [
			E('h3', {}, '最近 50 条设备上下线记录'),
			E('p', { 'class': 'tm-recent-desc' }, '按时间倒序显示全网设备的最近上下线事件。')
		]);
		var recentTable = E('table', { 'class': 'table tm-recent-table' });
		recentWrap.appendChild(recentTable);
		root.appendChild(recentWrap);

		function drawRecentEvents(events) {
			while (recentTable.firstChild) recentTable.removeChild(recentTable.firstChild);
			recentTable.appendChild(E('tr', {}, [
				E('th', {}, '设备'), E('th', {}, 'IP 地址'), E('th', {}, '事件'),
				E('th', {}, '时间'), E('th', {}, '在线时长')
			]));
			if (!events || !events.length) {
				recentTable.appendChild(E('tr', {}, [
					E('td', { colspan: '5', 'class': 'tm-empty' }, '暂无上下线记录')
				]));
				return;
			}
			events.slice(0, 50).forEach(function(event) {
				var duration = event.type === 'offline' ?
					Math.floor(number(event.duration) / 60) + ' 分钟' : '—';
				recentTable.appendChild(E('tr', {}, [
					E('td', {}, event.hostname || event.mac || '未知设备'),
					E('td', {}, event.ip || '—'),
					E('td', { 'class': event.type === 'online' ? 'tm-online' : 'tm-offline' },
						event.type === 'online' ? '上线' : '下线'),
					E('td', {}, event.time_str || time(event.timestamp)),
					E('td', {}, duration)
				]));
			});
		}
		function refreshRecentEvents() {
			return callHistory('', 50).then(function(result) {
				drawRecentEvents(obj(result).events || []);
			}).catch(function(err) {
				console.warn('terminal-manager recent history failed:', err);
			});
		}
		refreshRecentEvents();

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
			var name = device.display_name || device.hostname || '未知设备';

			var avatar = deviceAvatar(device, 'tm-avatar');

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

					(device.device_id ? E('div', {
						'class': 'tm-device-id',
						'style': 'font-size:10px;color:var(--color-text-secondary);font-family:monospace'
					}, device.device_id) : E('span', {})),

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
					device.display_name,
					device.device_type,
					device.device_id,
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
				var wifiMetricsEnabled = currentMode === 'full';
				var signal = signalInfo(wifiSignal(device));
				var band = !wifiMetricsEnabled ? '未采集' : (wifi ? wifiBand(device) : '不适用');
				var channel = !wifiMetricsEnabled ? '未采集' : (wifi ? wifiChannel(device) : '不适用');
				var signalText = !wifiMetricsEnabled ? '未采集' : (wifi ? signal.text : '不适用');

				var status = E('span', {
					'class': 'tm-status ' +
						(device.online ? 'tm-online' : 'tm-offline')
				}, device.online ? '● 在线' : '○ 离线');

				var historyButton = makeHistoryButton(device);
				var name = device.display_name || device.hostname || '未知设备';

				/* 终端信息列 */

				var identityCompact = E('div', {
					'class': 'tm-device-compact' +
						(device.online ? '' : ' tm-device-offline')
				}, [
					deviceAvatar(device, 'tm-avatar'),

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

				var wifiCell = !wifiMetricsEnabled ?
					E('div', { 'class': 'tm-cell-stack' }, [
						E('span', {}, 'Wi-Fi 指标未采集'),
						E('span', { 'class': 'tm-signal-na' }, '—')
					]) : (wifi ?
					E('div', {
						'class': 'tm-cell-stack'
					}, [
						E('strong', {}, bandShort(device) + ' / ' + channel),

						E('span', {
							'class': signal.cls
						}, signalQuality(wifiSignal(device)))
					]) :
					E('div', {
						'class': 'tm-cell-stack'
					}, [
						E('span', {}, '有线连接'),

						E('span', {
							'class': 'tm-signal-na'
						}, '—')
					]));

				/* 实时速率 */

				var realtimeCell = E('div', {
					'class': 'tm-pair'
				}, wifiMetricsEnabled ? [
					E('span', {
						'class': 'tm-pair-line tm-download'
					}, '↓ ' + downloadRateText(device)),
					E('span', {
						'class': 'tm-pair-line tm-upload'
					}, '↑ ' + uploadRateText(device))
				] : [ E('span', {}, '— 未采集') ]);

				/* 累计流量 */

				var trafficCell = E('div', {
					'class': 'tm-pair'
				}, [
					E('span', { 'class': 'tm-pair-line tm-download' }, '↓ ' + trafficValue(device, 'download_bytes')),
					E('span', { 'class': 'tm-pair-line tm-upload' }, '↑ ' + trafficValue(device, 'upload_bytes')),
					E('span', { 'class': 'tm-pair-line' }, '合计 ' + trafficValue(device, 'total_bytes')),
					E('span', { 'class': 'tm-pair-line' }, '今日 ↓ ' + formatBytes(device.today_download_bytes) + ' / ↑ ' + formatBytes(device.today_upload_bytes)),
					E('span', { 'class': 'tm-pair-line' }, '昨日 ↓ ' + formatBytes(device.yesterday_download_bytes) + ' / ↑ ' + formatBytes(device.yesterday_upload_bytes)),
					E('span', { 'class': 'tm-pair-line' }, '本月 ↓ ' + formatBytes(device.month_download_bytes) + ' / ↑ ' + formatBytes(device.month_upload_bytes))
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
						E('div', { 'class': 'tm-status-line' }, [
							status,
							E('span', { 'class': 'tm-source' }, sourceName(device.source))
						])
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

				var cardIP = [ ips.ipv4 ].concat(ips.ipv6)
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
						'class': 'tm-card-grid tm-card-primary'
					}, [
						cardItem('实时下载', wifiMetricsEnabled ? downloadRateText(device) : '未采集', 'tm-download'),
						cardItem('实时上传', wifiMetricsEnabled ? uploadRateText(device) : '未采集', 'tm-upload'),
						cardItem('今日下载', formatBytes(device.today_download_bytes), 'tm-download'),
						cardItem('今日上传', formatBytes(device.today_upload_bytes), 'tm-upload')
					]),

					E('details', { 'class': 'tm-card-details' }, [
						E('summary', {}, '设备详细信息'),
						E('div', { 'class': 'tm-card-grid tm-card-extra' }, [
							cardItem('Wi-Fi 信号', signalText, wifi ? signal.cls : ''),
							cardItem('频段 / 信道', !wifiMetricsEnabled ? '未采集' : (wifi ? (band + ' / ' + channel) : '不适用')),
							cardItem('本次在线时长', formatDuration(device.session_start, device.online)),
							cardItem('设备来源', sourceName(device.source)),
							cardItem('累计下载', trafficValue(device, 'download_bytes')),
							cardItem('累计上传', trafficValue(device, 'upload_bytes')),
							cardItem('累计流量', trafficValue(device, 'total_bytes')),
							cardItem('昨日下载', formatBytes(device.yesterday_download_bytes)),
							cardItem('昨日上传', formatBytes(device.yesterday_upload_bytes)),
							cardItem('本月下载', formatBytes(device.month_download_bytes)),
							cardItem('本月上传', formatBytes(device.month_upload_bytes)),
							cardItem('最近上线', time(device.last_online)),
							cardItem('最近离线', time(device.last_offline))
						])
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

		function pollRefresh() {
			if (currentMode === 'off')
				return Promise.resolve();

			return Promise.all([ callDevices(), callSummary(), callProfiles() ]).then(function(next) {
				devices = obj(next[0]).devices || [];
				profiles = obj(next[2]).profiles || profiles;
				renderProfiles();
				summary = obj(next[1]);
				updateStats();
				drawDevices();
				return refreshRecentEvents();
			}).catch(function(err) {
				console.warn('terminal-manager refresh failed:', err);
			});
		}

		function configurePolling() {
			if (typeof poll.remove === 'function')
				poll.remove(pollRefresh);
			if (currentMode === 'basic')
				poll.add(pollRefresh, 20);
			else if (currentMode === 'full')
				poll.add(pollRefresh, 5);
		}

		configurePolling();

		return root;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
