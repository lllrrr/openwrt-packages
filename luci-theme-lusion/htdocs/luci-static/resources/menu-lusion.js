'use strict';
'require baseclass';
'require ui';
'require rpc';
'require uci';
'require fs';

/*
 * Lusion — LuCI glue (sidebar, mobile dock, mobile menu panel, tab bar, crumbs)
 *
 * The menu tree is always read from LuCI itself, so firmware-specific groups
 * (VPN, services, …) show up automatically and missing groups never leave
 * empty placeholders behind.
 */

var callUciGet = rpc.declare({ object: 'uci', method: 'get', params: [ 'config', 'section' ], expect: { values: {} } });
var callUciSet = rpc.declare({ object: 'uci', method: 'set', params: [ 'config', 'section', 'values' ] });
var callUciCommit = rpc.declare({ object: 'uci', method: 'commit', params: [ 'config' ] });

var COL_KEY = 'lusion-nav-collapsed';

function uiIsEn() {
	var l = String(document.documentElement.getAttribute('lang') || '').toLowerCase();
	return l.indexOf('en') === 0;
}
function uiText(zh, en) { return uiIsEn() ? en : zh; }
var HOME_SEG = 'lusion';

var SVG_OPEN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">';
var SVG_CLOSE = '</svg>';

var ICONS = {
	home: SVG_OPEN + '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/><path d="M10 21v-6h4v6"/>' + SVG_CLOSE,
	caret: SVG_OPEN + '<path d="m6 9 6 6 6-6"/>' + SVG_CLOSE,
	status: SVG_OPEN + '<path d="M3 12h4l2.2-6 4.2 12 2.2-6H21"/>' + SVG_CLOSE,
	system: SVG_OPEN + '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01"/>' + SVG_CLOSE,
	services: SVG_OPEN + '<path d="m12 3 2.6 5.6 6.1.7-4.5 4.2 1.2 6-5.4-3-5.4 3 1.2-6L3.3 9.3l6.1-.7z"/>' + SVG_CLOSE,
	vpn: SVG_OPEN + '<path d="M12 3 4.5 6v6c0 4.4 3.2 7.7 7.5 9 4.3-1.3 7.5-4.6 7.5-9V6z"/><path d="m9 12 2 2 4-4"/>' + SVG_CLOSE,
	network: SVG_OPEN + '<rect x="9" y="3" width="6" height="5" rx="1.5"/><rect x="3" y="16" width="6" height="5" rx="1.5"/><rect x="15" y="16" width="6" height="5" rx="1.5"/><path d="M12 8v4M6 16v-2h12v2"/>' + SVG_CLOSE,
	firewall: SVG_OPEN + '<path d="M12 3 4.5 6v6c0 4.4 3.2 7.7 7.5 9 4.3-1.3 7.5-4.6 7.5-9V6z"/><path d="M12 8v8M8 12h8"/>' + SVG_CLOSE,
	wireless: SVG_OPEN + '<path d="M2.5 9.5a14 14 0 0 1 19 0M5.5 13a9.5 9.5 0 0 1 13 0M8.6 16.4a5 5 0 0 1 6.8 0"/><circle cx="12" cy="19.4" r="1" fill="currentColor" stroke="none"/>' + SVG_CLOSE,
	dhcp: SVG_OPEN + '<circle cx="6" cy="6" r="2.2"/><circle cx="18" cy="6" r="2.2"/><circle cx="12" cy="18" r="2.2"/><path d="M7.6 7.6 11 15.8M16.4 7.6 13 15.8"/>' + SVG_CLOSE,
	logs: SVG_OPEN + '<path d="M5 4h14v16H5z"/><path d="M8 8h8M8 12h8M8 16h5"/>' + SVG_CLOSE,
	admin: SVG_OPEN + '<circle cx="12" cy="8" r="3.6"/><path d="M4.5 20a7.5 7.5 0 0 1 15 0"/>' + SVG_CLOSE,
	software: SVG_OPEN + '<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9z"/><path d="M12 12 4 7.5M12 12l8-4.5M12 12v9"/>' + SVG_CLOSE,
	mount: SVG_OPEN + '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 15h18"/><path d="M7 18h.01M10.5 18h.01"/>' + SVG_CLOSE,
	terminal: SVG_OPEN + '<path d="m5 7 5 5-5 5M12 17h7"/>' + SVG_CLOSE,
	overview: SVG_OPEN + '<path d="M4 18a8 8 0 1 1 16 0"/><path d="m12 18 4-6"/>' + SVG_CLOSE,
	processes: SVG_OPEN + '<rect x="7" y="7" width="10" height="10" rx="2"/><path d="M10 3v3M14 3v3M10 18v3M14 18v3M3 10h3M3 14h3M18 10h3M18 14h3"/>' + SVG_CLOSE,
	realtime: SVG_OPEN + '<path d="M4 19V5M4 19h16"/><path d="m7 15 3-4 3 3 4-6"/>' + SVG_CLOSE,
	wireguard: SVG_OPEN + '<rect x="3" y="7" width="18" height="10" rx="2"/><circle cx="8.5" cy="12" r="2"/><path d="M13 12h5"/>' + SVG_CLOSE,
	routes: SVG_OPEN + '<circle cx="6" cy="19" r="2"/><circle cx="18" cy="5" r="2"/><path d="M8 19h6a3 3 0 0 0 3-3V7"/>' + SVG_CLOSE,
	swap: SVG_OPEN + '<path d="M4 8h13m0 0-3-3m3 3-3 3M20 16H7m0 0 3-3m-3 3 3 3"/>' + SVG_CLOSE,
	wrench: SVG_OPEN + '<path d="M14.5 6.5a4 4 0 0 0 5 5L11 20a2.1 2.1 0 0 1-3-3L16.5 8.5"/><path d="M14.5 6.5 17 4"/>' + SVG_CLOSE,
	pon: SVG_OPEN + '<circle cx="6" cy="12" r="2.2"/><path d="M8.2 12H14a3 3 0 1 0-3-3"/><path d="M14 12h6"/>' + SVG_CLOSE,
	iptv: SVG_OPEN + '<rect x="3" y="5" width="18" height="13" rx="2"/><path d="m8 21 4-3 4 3"/>' + SVG_CLOSE,
	mesh: SVG_OPEN + '<circle cx="12" cy="5" r="2"/><circle cx="5" cy="18" r="2"/><circle cx="19" cy="18" r="2"/><path d="M10.7 6.6 6.3 16M13.3 6.6l4.4 9.4M7 18h10"/>' + SVG_CLOSE,
	cloud: SVG_OPEN + '<path d="M7 18h10a4 4 0 0 0 .8-7.9A6 6 0 0 0 6.2 9.6 4.2 4.2 0 0 0 7 18z"/>' + SVG_CLOSE,
	prism: SVG_OPEN + '<path d="M12 3 3 19h18z"/><path d="M12 3v16"/>' + SVG_CLOSE,
	palette: SVG_OPEN + '<path d="M12 3a9 9 0 1 0 0 18c1.4 0 2-.9 2-1.8 0-1.5-1.8-1.7-1.8-3 0-1 .8-1.7 2-1.7H17a4.5 4.5 0 0 0 4.5-4.5C21.5 6 17.2 3 12 3z"/><circle cx="7.5" cy="11" r="1" fill="currentColor" stroke="none"/><circle cx="10" cy="7" r="1" fill="currentColor" stroke="none"/><circle cx="15" cy="7" r="1" fill="currentColor" stroke="none"/>' + SVG_CLOSE,
	play: SVG_OPEN + '<path d="M7 5v14l11-7z"/>' + SVG_CLOSE,
	clock: SVG_OPEN + '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>' + SVG_CLOSE,
	leds: SVG_OPEN + '<path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-4 10.5c.8.8 1 1.5 1 2.5h6c0-1 .2-1.7 1-2.5A6 6 0 0 0 12 3z"/>' + SVG_CLOSE,
	chip: SVG_OPEN + '<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3"/>' + SVG_CLOSE,
	download: SVG_OPEN + '<path d="M12 3v12m0 0-4-4m4 4 4-4"/><path d="M4 19h16"/>' + SVG_CLOSE,
	timer: SVG_OPEN + '<circle cx="12" cy="13" r="7"/><path d="M12 10v3l2 2M9 2h6M12 2v3"/>' + SVG_CLOSE,
	nodes: SVG_OPEN + '<circle cx="6" cy="7" r="2"/><circle cx="18" cy="7" r="2"/><circle cx="12" cy="18" r="2"/><path d="M8 8l3 8M16 8l-3 8"/>' + SVG_CLOSE,
	reboot: SVG_OPEN + '<path d="M12 3v8"/><path d="M6.3 6.8a8 8 0 1 0 11.4 0"/>' + SVG_CLOSE,
	logout: SVG_OPEN + '<path d="M10 4H5v16h5"/><path d="M14 8l4 4-4 4M8 12h10"/>' + SVG_CLOSE,
	dot: SVG_OPEN + '<circle cx="12" cy="12" r="4"/>' + SVG_CLOSE
};

var ICON_MATCH = [
	// child pages: text is "group/child title", so match with the leading slash to avoid
	// confusing a child with a group of the same keyword (e.g. network/network vs network group)
	[ /\/overview|概览/, 'overview' ],
	[ /\/processes|进程/, 'processes' ],
	[ /\/realtime|实时信息/, 'realtime' ],
	[ /wireguard/i, 'wireguard' ],
	[ /\/routes|路由/, 'routes' ],
	[ /\/switch|交换机/, 'swap' ],
	[ /\/diagnostics|诊断/, 'wrench' ],
	[ /\/wireless|无线/, 'wireless' ],
	[ /\/dhcp/i, 'dhcp' ],
	[ /\/dns|动态域名/i, 'cloud' ],
	[ /zte-pon|\/pon|pon|光模块/i, 'pon' ],
	[ /iptv/i, 'iptv' ],
	[ /mesh|组网/i, 'mesh' ],
	[ /sqm/i, 'overview' ],
	[ /prism|路由与地理库/i, 'prism' ],
	[ /lumen/i, 'cloud' ],
	[ /natmap|portfwd|端口转发|反向代理/i, 'nodes' ],
	[ /design|theme|主题|外观/i, 'palette' ],
	[ /cpufreq/i, 'chip' ],
	[ /crontab|scheduled|计划/i, 'timer' ],
	[ /leds|\/led/i, 'leds' ],
	[ /flash|backup|备份|固件/i, 'download' ],
	[ /startup|启动/i, 'play' ],
	[ /ttyd|terminal|终端/i, 'terminal' ],
	[ /reboot|restart|重启/i, 'reboot' ],
	[ /\/admin|password|管理权|密码/i, 'admin' ],
	[ /software|package|软件包/i, 'software' ],
	[ /\/mounts|mount|挂载/i, 'mount' ],
	[ /\/logs|log|日志/i, 'logs' ],
	[ /firewall|防火墙/i, 'firewall' ],
	[ /\/network|interface|接口/i, 'network' ],
	// groups / fallback by title
	[ /dashboard|home|overviewhome/i, 'home' ],
	[ /status|状态/i, 'status' ],
	[ /system|系统/i, 'system' ],
	[ /service|服务/i, 'services' ],
	[ /vpn/i, 'vpn' ],
	[ /network|网络/i, 'network' ],
	[ /logout/i, 'logout' ]
];

function esc(s) {
	return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
		return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
	});
}

function iconFor(node, parent) {
	var t = (parent ? String(parent) + '/' : '') + String(node.name || '') + ' ' + String(node.title || '');
	for (var i = 0; i < ICON_MATCH.length; i++)
		if (ICON_MATCH[i][0].test(t))
			return ICONS[ICON_MATCH[i][1]];
	return ICONS.dot;
}

function spanHtml(cls, html) {
	var s = document.createElement('span');
	s.className = cls;
	s.innerHTML = html;
	return s;
}

function readCollapsed() {
	try {
		var v = JSON.parse(localStorage.getItem(COL_KEY) || '[]');
		return Array.isArray(v) ? v : [];
	} catch (e) { return []; }
}

function writeCollapsed(list) {
	try { localStorage.setItem(COL_KEY, JSON.stringify(list)); } catch (e) {}
}

function currentPath() {
	var p = (L.env && L.env.requestpath && L.env.requestpath.length) ? L.env.requestpath
		: ((L.env && L.env.dispatchpath) ? L.env.dispatchpath : []);
	return Array.prototype.slice.call(p || []);
}

/* First navigable leaf URL of a menu node. */
function firstUrl(node, parts) {
	var children = ui.menu.getChildren(node).filter(function (c) { return !c.hidden; });
	if (!children.length)
		return node.action ? L.url.apply(L, parts) : null;
	for (var i = 0; i < children.length; i++) {
		var child = children[i];
		var sub = firstUrl(child, parts.concat([ child.name ]));
		if (sub)
			return sub;
	}
	return null;
}

var LusionUpdater = (function () {
	'use strict';

	var API = '/usr/libexec/lusion-update';
	var CACHE_KEY = 'lusion-update-check-v1';
	var CACHE_TTL = 20 * 60 * 1000;
	var FAIL_KEY = 'lusion-update-fail-v1';
	var FAIL_BACKOFF_MS = 5 * 60 * 1000;
	var POLL_MS = 900;
	var RING_LEN = 43.98;

	var fs = null;
	var triggers = [];
	var pageVersion = '';
	var els = null;
	var overlayTimer = null;
	var toastTimer = null;
	var lastFocus = null;
	var backoffTimer = null;

	var state = {
		check: null,
		checkPending: null,
		failInfo: null,
		status: null,
		modalOpen: false,
		modalView: '',
		minimized: true,
		pollTimer: null,
		pollBusy: false,
		pollFails: 0,
		lastBytes: 0,
		lastBytesAt: 0,
		speed: 0,
		actionsKey: ''
	};

	var ICONS = {
		upload: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 16V4m0 0-4 4m4-4 4 4"/><path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/></svg>',
		refresh: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11a8 8 0 1 0-2.3 6.3"/><path d="M20 4v7h-7"/></svg>',
		error: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.5 2.8 19.5h18.4z"/><path d="M12 9v4.5M12 17h.01"/></svg>',
		done: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="m8 12.3 2.8 2.8L16.2 9"/></svg>',
		download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v12m0 0-4-4m4 4 4-4"/><path d="M4 20h16"/></svg>'
	};

	function clamp(n, a, b) {
		n = Number(n);
		if (isNaN(n)) n = 0;
		return Math.max(a, Math.min(b, n));
	}

	function fmtBytes(n) {
		n = Number(n) || 0;
		if (n >= 1048576) return (n / 1048576).toFixed(n >= 10485760 ? 0 : 1) + ' MB';
		if (n >= 1024) return (n / 1024).toFixed(0) + ' KB';
		return n + ' B';
	}

	function fmtSpeed(bps) {
		bps = Number(bps) || 0;
		if (bps >= 1048576) return (bps / 1048576).toFixed(1) + ' MB/s';
		if (bps >= 1024) return (bps / 1024).toFixed(0) + ' KB/s';
		return bps.toFixed(0) + ' B/s';
	}

	function fmtEta(sec) {
		sec = Math.max(0, Math.round(sec));
		if (sec >= 60) return Math.floor(sec / 60) + ' 分 ' + (sec % 60) + ' 秒';
		return sec + ' 秒';
	}

	function fmtDate(iso) {
		if (!iso) return '';
		var d = new Date(iso);
		if (isNaN(d.getTime())) return '';
		var m = String(d.getMonth() + 1);
		var day = String(d.getDate());
		if (m.length < 2) m = '0' + m;
		if (day.length < 2) day = '0' + day;
		return d.getFullYear() + '-' + m + '-' + day + ' 发布';
	}

	function isRunning(st) {
		return !!st && (st.state === 'running' || st.state === 'queued');
	}

	function isFresh(st, sec) {
		if (!st.updated_at) return true;
		return (Date.now() / 1000 - Number(st.updated_at)) < sec;
	}

	function verParts(v) {
		var m = String(v || '').replace(/^v/i, '').trim().match(/^(\d+)\.(\d+)\.(\d+)(?:-r(\d+))?/);
		if (!m) return null;
		return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] ? Number(m[4]) : 1];
	}

	function cmpVersion(a, b) {
		var pa = verParts(a);
		var pb = verParts(b);
		if (!pa || !pb) return 0;
		for (var i = 0; i < 4; i++) {
			if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
		}
		return 0;
	}

	/* Classify a finished-update record against the version rendered on this page. */
	function doneState(st) {
		if (!st || st.state !== 'done' || !st.version) return '';
		var c = cmpVersion(st.version, pageVersion);
		return c > 0 ? 'newer' : (c < 0 ? 'stale' : 'current');
	}

	function errorText(code) {
		switch (code) {
		case 'network': return '无法连接 GitHub，请检查路由器网络后重试';
		case 'parse':
		case 'bad_response': return '仓库返回的数据异常，请稍后重试';
		case 'checksum': return '更新包完整性校验失败，已停止安装';
		case 'download': return '更新包下载失败，请检查网络后重试';
		case 'install': return '安装更新包失败，当前版本保持不变';
		case 'version': return '版本号格式无效';
		case 'pkgmgr': return '未检测到可用的主题包管理器（apk / opkg）';
		case 'worker': return '更新进程意外中断，请重新尝试';
		default: return '更新过程中出现异常，请稍后重试';
		}
	}

	function stageLabel(st) {
		if (st.state === 'queued' || st.stage === 'queued') return '正在准备更新';
		if (st.stage === 'download') return '正在下载更新包';
		if (st.stage === 'verify') return '正在校验更新包完整性';
		if (st.stage === 'install') return '正在安装更新';
		if (st.stage === 'cleanup') return '正在应用并清理缓存';
		if (st.state === 'done') return '更新完成';
		return '正在处理';
	}

	function parseNotes(body) {
		var lines = String(body || '').replace(/\r/g, '').split('\n');
		var items = [];
		var count = 0;
		function clean(s) {
			return s
				.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
				.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
				.replace(/\*\*([^*]+)\*\*/g, '$1')
				.replace(/`([^`]+)`/g, '$1')
				.replace(/^\s*[-*+•]\s+/, '')
				.trim();
		}
		for (var i = 0; i < lines.length; i++) {
			var line = lines[i].trim();
			if (!line) continue;
			if (/^[-*_]{3,}$/.test(line)) continue;
			var hm = line.match(/^#{1,6}\s+(.*)$/);
			if (hm) {
				var ht = clean(hm[1]);
				if (ht) items.push({ text: ht, head: true });
				continue;
			}
			var bm = line.match(/^(?:[-*+•]|\d+[.)])\s+(.*)$/);
			var text = clean(bm ? bm[1] : line);
			if (!text) continue;
			items.push({ text: text, head: false });
			count++;
		}
		if (!items.length)
			items.push({ text: '稳定性与体验优化', head: false });
		return { items: items, count: count || items.length };
	}

	function readCache() {
		try {
			var raw = localStorage.getItem(CACHE_KEY);
			if (!raw) return null;
			var obj = JSON.parse(raw);
			if (!obj || !obj.data || (Date.now() - obj.t) > CACHE_TTL) return null;
			if (obj.data.current !== pageVersion) return null;
			return obj.data;
		} catch (e) {
			return null;
		}
	}

	function writeCache(data) {
		try {
			localStorage.setItem(CACHE_KEY, JSON.stringify({ t: Date.now(), data: data }));
		} catch (e) {}
	}

	function fmtClock(ts) {
		var d = new Date(Number(ts) || Date.now());
		function pad(n) { return n < 10 ? '0' + n : String(n); }
		return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
	}

	function fmtCountdown(ms) {
		var sec = Math.max(0, Math.ceil(ms / 1000));
		var m = Math.floor(sec / 60), s = sec % 60;
		return (m < 10 ? '0' + m : String(m)) + ':' + (s < 10 ? '0' + s : String(s));
	}

	function checkErrorShort(code) {
		switch (code) {
		case 'network': return '网络不可达';
		case 'parse':
		case 'bad_response': return '仓库返回数据异常';
		case 'helper': return '仓库解析组件缺失';
		case 'checksum': return '完整性校验失败';
		case 'download': return '更新包下载失败';
		case 'install': return '安装更新包失败';
		case 'pkgmgr': return '未检测到主题包管理器';
		case 'worker': return '更新进程意外中断';
		default: return '更新检查异常';
		}
	}

	function readFailObj() {
		try {
			var raw = localStorage.getItem(FAIL_KEY);
			if (!raw) return null;
			var obj = JSON.parse(raw);
			if (!obj || !obj.data || obj.data.current !== pageVersion) return null;
			return obj;
		} catch (e) {
			return null;
		}
	}

	function writeFailObj(obj) {
		try { localStorage.setItem(FAIL_KEY, JSON.stringify(obj)); } catch (e) {}
	}

	function clearFailCache() {
		state.failInfo = null;
		try { localStorage.removeItem(FAIL_KEY); } catch (e) {}
	}

	function failInfoFromObj(obj) {
		if (!obj) return null;
		return {
			at: Number(obj.t) || Date.now(),
			until: (Number(obj.t) || Date.now()) + FAIL_BACKOFF_MS,
			skipped: Number(obj.skipped) || 0,
			error: (obj.data && obj.data.error) || 'network',
			log: Array.isArray(obj.log) ? obj.log.slice() : []
		};
	}

	function recordFail(data) {
		data = data || { ok: false, error: 'network', current: pageVersion, latest: '', has_update: false, notes: '', published_at: '' };
		var now = Date.now();
		var prev = readFailObj();
		var log = prev && Array.isArray(prev.log) ? prev.log.slice() : [];
		var code = data.error || 'network';
		log.push('[' + fmtClock(now) + '] 检查更新失败：' + checkErrorShort(code) + '（' + code + '）');
		if (log.length > 10) log = log.slice(-10);
		var obj = { t: now, current: pageVersion, data: data, skipped: 0, log: log };
		writeFailObj(obj);
		state.failInfo = failInfoFromObj(obj);
	}

	function useCachedFailure(obj, countSkip) {
		if (!obj) return null;
		if (countSkip) {
			obj.skipped = (Number(obj.skipped) || 0) + 1;
			var log = Array.isArray(obj.log) ? obj.log.slice() : [];
			log.push('[' + fmtClock(Date.now()) + '] 已跳过第 ' + obj.skipped + ' 次重复检查（5 分钟退避中）');
			if (log.length > 10) log = log.slice(-10);
			obj.log = log;
			writeFailObj(obj);
		}
		var info = failInfoFromObj(obj);
		state.failInfo = info;
		return Object.assign({}, obj.data, { current: pageVersion });
	}

	function stopBackoffCountdown() {
		if (backoffTimer) {
			clearInterval(backoffTimer);
			backoffTimer = null;
		}
	}

	function startBackoffCountdown(until) {
		stopBackoffCountdown();
		function tick() {
			var el = document.getElementById('ls-upd-countdown');
			if (!el) return;
			var left = Number(until) - Date.now();
			if (left <= 0) {
				el.textContent = '可重新检查';
				stopBackoffCountdown();
				return;
			}
			el.textContent = fmtCountdown(left) + ' 后重试';
		}
		tick();
		backoffTimer = setInterval(tick, 1000);
	}

	function exec(args) {
		if (!fs || !fs.exec)
			return Promise.reject(new Error('fs-unavailable'));
		return fs.exec(API, args).then(function (res) {
			var txt = res && res.stdout ? String(res.stdout).trim() : '';
			if (!txt) throw new Error('empty-response');
			return JSON.parse(txt);
		});
	}

	function setText(el, txt) {
		if (el && el.textContent !== txt) el.textContent = txt;
	}

	function hideAll() {
		if (!els) return;
		stopBackoffCountdown();
		els.vers.hidden = true;
		els.notesWrap.hidden = true;
		els.progressWrap.hidden = true;
		els.msg.hidden = true;
		if (els.log) els.log.hidden = true;
		els.actions.hidden = false;
		els.panel.classList.remove('is-done');
	}

	function showMsg(html, type, spinner) {
		els.msg.hidden = false;
		els.msg.className = 'ls-upd-msg' + (type ? ' is-' + type : '');
		els.msg.innerHTML = '';
		if (spinner) {
			var sp = document.createElement('span');
			sp.className = 'ls-upd-spinner';
			els.msg.appendChild(sp);
		}
		var tx = document.createElement('span');
		tx.textContent = html;
		els.msg.appendChild(tx);
	}

	function setIcon(name) {
		els.icon.innerHTML = ICONS[name] || ICONS.upload;
	}

	function setActions(opts) {
		opts = opts || {};
		var key = JSON.stringify(opts);
		if (state.actionsKey === key) return;
		state.actionsKey = key;
		els.actions.innerHTML = '';
		var secItems = opts.sec || [];
		var primary = opts.primary || null;

		function buildButton(it) {
			var b = document.createElement('button');
			b.type = 'button';
			b.className = 'ls-upd-btn' + (it.cls ? ' ' + it.cls : '');
			b.setAttribute('data-upd-act', it.act || 'close');
			if (it.disabled) b.disabled = true;
			if (it.title) b.title = it.title;
			if (it.mobileLabel) {
				var d = document.createElement('span');
				d.className = 'ls-upd-label-desktop';
				d.textContent = it.label;
				var m = document.createElement('span');
				m.className = 'ls-upd-label-mobile';
				m.textContent = it.mobileLabel;
				b.appendChild(d);
				b.appendChild(m);
			} else {
				b.textContent = it.label;
			}
			return b;
		}

		if (secItems.length) {
			var sec = document.createElement('div');
			sec.className = 'ls-upd-sec';
			for (var i = 0; i < secItems.length; i++)
				sec.appendChild(buildButton(secItems[i]));
			els.actions.appendChild(sec);
		}
		if (primary)
			els.actions.appendChild(buildButton(primary));
		els.actions.hidden = !(secItems.length || primary);
	}

	function renderNotes(body) {
		var parsed = parseNotes(body);
		els.notes.innerHTML = '';
		for (var i = 0; i < parsed.items.length; i++) {
			var it = parsed.items[i];
			var div = document.createElement('div');
			div.className = 'ls-upd-note' + (it.head ? ' is-head' : '');
			div.textContent = it.text;
			els.notes.appendChild(div);
		}
		setText(els.count, parsed.count + ' 项更新');
		els.notesWrap.hidden = false;
		els.notes.scrollTop = 0;
		requestAnimationFrame(updateNotesScroll);
	}

	function updateNotesScroll() {
		if (!els || !els.notes || !els.notesBar || !els.notesThumb) return;
		var el = els.notes;
		var sh = el.scrollHeight;
		var ch = el.clientHeight;
		if (sh <= ch + 1) {
			els.notesBar.classList.remove('is-on');
			return;
		}
		els.notesBar.classList.add('is-on');
		var trackH = ch;
		var thumbH = Math.max(26, Math.round(trackH * ch / sh));
		var maxTop = trackH - thumbH;
		var maxScroll = sh - ch;
		var top = maxScroll > 0 ? Math.round(el.scrollTop / maxScroll * maxTop) : 0;
		els.notesThumb.style.height = thumbH + 'px';
		els.notesThumb.style.transform = 'translateY(' + top + 'px)';
	}

	function setVersions(cur, latest, curMeta, latestMeta, isNew) {
		els.vers.hidden = false;
		setText(els.cur, 'v' + cur);
		setText(els.curMeta, curMeta || '当前已安装');
		setText(els.latest, 'v' + latest);
		setText(els.latestMeta, latestMeta || '');
		els.newBadge.hidden = !isNew;
	}

	function updateProgressDom(st) {
		var info = progressInfo(st);
		els.progressWrap.hidden = false;
		setText(els.stageLabel, info.label);
		setText(els.pct, Math.round(info.pct) + '%');
		els.barFill.style.width = clamp(info.pct, 0, 100) + '%';
		els.bar.classList.toggle('is-done', st.state === 'done');
		els.panel.classList.toggle('is-done', st.state === 'done');

		// Speed calculation for the download phase
		if (st.stage === 'download' && st.state === 'running') {
			var now = Date.now();
			var bytes = Number(st.bytes) || 0;
			if (bytes < state.lastBytes) {
				state.lastBytes = 0;
				state.lastBytesAt = 0;
				state.speed = 0;
			}
			if (state.lastBytesAt && now > state.lastBytesAt) {
				var inst = (bytes - state.lastBytes) * 1000 / (now - state.lastBytesAt);
				if (inst >= 0)
					state.speed = state.speed ? (state.speed * 0.55 + inst * 0.45) : inst;
			}
			state.lastBytes = bytes;
			state.lastBytesAt = now;
		} else {
			state.speed = 0;
		}

		var left = '', right = '';
		var bytes = Number(st.bytes) || 0;
		var total = Number(st.total) || 0;
		var speed = state.speed || 0;
		if (st.state === 'queued' || st.stage === 'queued') {
			left = '正在启动后台更新进程…';
			right = '';
		} else if (st.stage === 'download') {
			left = total > 0 ? (fmtBytes(bytes) + ' / ' + fmtBytes(total)) : (bytes > 0 ? ('已下载 ' + fmtBytes(bytes)) : '正在连接下载服务器…');
			if (speed > 0) {
				right = fmtSpeed(speed);
				if (total > bytes) right += ' · 剩余 ' + fmtEta((total - bytes) / speed);
			} else {
				right = '下载中…';
			}
		} else if (st.stage === 'verify') {
			left = '正在校验 SHA256 完整性';
			right = '校验通过后才会安装';
		} else if (st.stage === 'install') {
			left = '正在写入主题文件';
			right = '请勿断开设备电源';
		} else if (st.stage === 'cleanup') {
			left = '正在刷新 LuCI 缓存';
			right = '即将完成';
		} else if (st.state === 'done') {
			left = '已更新至 v' + (st.version || pageVersion);
			right = '刷新页面后生效';
		} else if (st.state === 'error') {
			left = errorText(st.error);
			right = '';
		}
		setText(els.progLeft, left);
		setText(els.progRight, right);

		var step = info.step;
		for (var i = 0; i < els.steps.length; i++) {
			var el = els.steps[i];
			var dot = el.querySelector('.ls-upd-step-dot');
			el.classList.remove('is-active', 'is-done', 'is-error');
			if (st.state === 'done') {
				el.classList.add('is-done');
				dot.textContent = '✓';
			} else if (st.state === 'error') {
				if (i < step) {
					el.classList.add('is-done');
					dot.textContent = '✓';
				} else if (i === step) {
					el.classList.add('is-error');
					dot.textContent = '!';
				} else {
					dot.textContent = String(i + 1);
				}
			} else {
				if (i < step) {
					el.classList.add('is-done');
					dot.textContent = '✓';
				} else if (i === step) {
					el.classList.add('is-active');
					dot.textContent = String(i + 1);
				} else {
					dot.textContent = String(i + 1);
				}
			}
		}
		updateRing(info.pct);
	}

	function progressInfo(st) {
		var p = clamp(st.progress, 0, 100);
		var step = -1;
		if (st.state === 'done') {
			step = 3;
			p = 100;
		} else if (st.state === 'error') {
			if (p >= 86) step = 2;
			else if (p >= 78) step = 1;
			else step = 0;
			p = clamp(p, 0, 100);
		} else if (st.stage === 'queued' || st.state === 'queued') {
			step = -1;
			p = clamp(p, 0, 2);
		} else if (st.stage === 'download') {
			step = 0;
			p = clamp(p, 2, 74);
		} else if (st.stage === 'verify') {
			step = 1;
			p = clamp(p, 76, 82);
		} else if (st.stage === 'install') {
			step = 2;
			p = clamp(p, 84, 94);
		} else if (st.stage === 'cleanup') {
			step = 2;
			p = clamp(p, 95, 99);
		}
		return { pct: p, step: step, label: stageLabel(st) };
	}

	function updateRing(pct) {
		var off = RING_LEN * (1 - clamp(pct, 0, 100) / 100);
		var nodes = document.querySelectorAll('.ls-ver-ring-fg, .ls-upd-toast-ring .fg');
		for (var i = 0; i < nodes.length; i++) {
			nodes[i].style.strokeDashoffset = String(off);
		}
	}

	function updateProgressActions(st) {
		var installing = st.stage === 'install' || st.stage === 'cleanup';
		var cancelIt = installing
			? { label: '正在安装', act: 'cancel', disabled: true, title: '安装阶段无法取消，请等待完成' }
			: { label: '取消更新', act: 'cancel' };
		setActions({
			sec: [
				{ label: '后台更新', act: 'background' },
				cancelIt
			]
		});
	}

	function renderProgressModal(st) {
		state.modalView = 'progress';
		hideAll();
		setIcon('download');
		setText(els.title, '正在更新主题');
		setText(els.sub, '更新在后台进行，关闭弹窗不会中断');
		setVersions(pageVersion, st.version || pageVersion, '当前已安装', '正在更新…', false);
		els.progressWrap.hidden = false;
		updateProgressActions(st);
		updateProgressDom(st);
	}

	function renderDone(st) {
		state.modalView = 'done';
		hideAll();
		setIcon('done');
		setText(els.title, '更新完成');
		setText(els.sub, 'Lusion 已更新至 v' + st.version + '，刷新页面后生效');
		setVersions(pageVersion, st.version, '当前已安装', '更新完成', false);
		showMsg('更新包已校验并安装完成，点击「立即刷新」加载新版本界面。', 'ok', false);
		state.actionsKey = '';
		setActions({
			sec: [{ label: '稍后', act: 'close' }],
			primary: { label: '立即刷新', act: 'reload', cls: 'is-primary' }
		});
	}

	function renderUpdateError(st) {
		state.modalView = 'update-error';
		hideAll();
		setIcon('error');
		setText(els.title, '更新失败');
		setText(els.sub, '更新未完成，当前版本保持不变');
		setVersions(pageVersion, st.version || pageVersion, '当前已安装', '更新未完成', false);
		showMsg('原因：' + errorText(st.error) + '。', 'error', false);
		state.actionsKey = '';
		setActions({
			sec: [{ label: '关闭', act: 'close' }],
			primary: { label: '重试更新', act: 'start', cls: 'is-primary' }
		});
	}

	function renderAvailable(data) {
		state.modalView = 'available';
		hideAll();
		setIcon('upload');
		setText(els.title, '发现新版本');
		setText(els.sub, 'Lusion 主题更新已就绪，可立即升级');
		setVersions(data.current || pageVersion, data.latest, '当前已安装', fmtDate(data.published_at) || '最新稳定版', true);
		renderNotes(data.notes);
		state.actionsKey = '';
		setActions({
			sec: [
				{ label: '后台更新', act: 'background' },
				{ label: '取消', mobileLabel: '暂不更新', act: 'close' }
			],
			primary: { label: '立即更新', act: 'start', cls: 'is-primary' }
		});
	}

	function renderLatest(data) {
		state.modalView = 'latest';
		hideAll();
		setIcon('done');
		setText(els.title, '已是最新版本');
		setText(els.sub, 'Lusion 主题已是最新稳定版');
		setVersions(data.current || pageVersion, data.latest || pageVersion, '当前已安装', fmtDate(data.published_at) || '最新稳定版', false);
		showMsg((data.latest && data.latest === (data.current || pageVersion))
			? '当前版本已是最新，无需更新。'
			: '当前已安装版本不低于仓库最新版本。', 'ok', false);
		state.actionsKey = '';
		setActions({
			sec: [{ label: '重新检查', act: 'recheck' }],
			primary: { label: '关闭', act: 'close', cls: 'is-primary' }
		});
	}

	function renderChecking() {
		state.modalView = 'checking';
		hideAll();
		setIcon('refresh');
		setText(els.title, '检查更新');
		setText(els.sub, '正在获取 GitHub 仓库最新版本信息…');
		showMsg('正在连接 GitHub 仓库（api.github.com）…', '', true);
		state.actionsKey = '';
		setActions({
			sec: [{ label: '取消', act: 'close' }]
		});
	}

	function renderCheckError(data) {
		data = data || state.check || { ok: false, error: 'network' };
		state.modalView = 'check-error';
		hideAll();
		setIcon('error');
		setText(els.title, '检查更新失败');
		var fi = state.failInfo;
		if (!fi) fi = { at: Date.now(), until: 0, skipped: 0, error: data.error || 'network', log: [] };
		if (data.error) fi.error = data.error;
		var fresh = fi.until > Date.now();
		setText(els.sub, fresh ? '失败结果已缓存，5 分钟内不再自动检查' : '暂时无法获取仓库最新版本');
		var cd = fresh ? fmtCountdown(fi.until - Date.now()) + ' 后重试' : '可重新检查';
		els.msg.hidden = false;
		els.msg.className = 'ls-upd-msg is-error';
		els.msg.innerHTML =
			'<div class="ls-upd-fail">' +
				'<div class="ls-upd-fail-lead"><b>无法连接到更新服务器</b><span>' +
					(fresh ? '已缓存本次失败，避免在短时间内重复请求 GitHub。' : '请确认路由器已连接互联网并可访问 GitHub（api.github.com）。') +
				'</span></div>' +
				'<div class="ls-upd-fail-grid">' +
					'<div class="ls-upd-fail-cell"><small>上次检查</small><b>' + esc(fmtClock(fi.at)) + ' · ' + esc(checkErrorShort(fi.error || data.error)) + '</b></div>' +
					'<div class="ls-upd-fail-cell"><small>自动重试倒计时</small><b class="num" id="ls-upd-countdown">' + esc(cd) + '</b></div>' +
				'</div>' +
				'<div class="ls-upd-fail-backoff' + (fresh ? '' : ' is-ready') + '"><i>' + (fresh ? '!' : 'i') + '</i>' +
					(fresh ? '退避中 · 已跳过 ' + (fi.skipped || 0) + ' 次重复检查' : '退避已结束，可立即重新检查') +
				'</div>' +
			'</div>';
		if (fresh) startBackoffCountdown(fi.until);
		else stopBackoffCountdown();
		state.actionsKey = '';
		setActions({
			sec: [{ label: '查看日志', act: 'log' }],
			primary: { label: '立即重试', act: 'recheck', cls: 'is-primary' }
		});
	}

	function renderByCheck(data) {
		if (!data || !data.ok)
			renderCheckError(data);
		else if (data.has_update)
			renderAvailable(data);
		else
			renderLatest(data);
	}

	function updateTriggersUpdating(st) {
		var pct = clamp(st.progress, 0, 100);
		for (var i = 0; i < triggers.length; i++) {
			var t = triggers[i];
			if (t.classList.contains('ls-ver-update')) {
				t.hidden = true;
				continue;
			}
			t.setAttribute('data-state', 'updating');
			t.title = uiText('正在更新主题 ' + Math.round(pct) + '%', 'Updating theme ' + Math.round(pct) + '%');
			t.setAttribute('aria-label', t.title);
			var pctEl = t.querySelector('.ls-ver-pct');
			if (pctEl) pctEl.textContent = Math.round(pct) + '%';
		}
		updateRing(pct);
	}

	function updateTriggersDone(ver) {
		if (cmpVersion(ver, pageVersion) <= 0) return;
		for (var i = 0; i < triggers.length; i++) {
			var t = triggers[i];
			if (t.classList.contains('ls-ver-update')) {
				t.hidden = true;
				continue;
			}
			t.setAttribute('data-state', 'done');
			t.title = uiText('已更新至 v' + ver + '，刷新页面生效', 'Updated to v' + ver + ', refresh the page');
			t.setAttribute('aria-label', uiText('已更新至 v' + ver, 'Updated to v' + ver));
			var num = t.querySelector('.ls-ver-num');
			if (num) num.textContent = 'v' + ver;
		}
	}

	function updateTriggersForCheck() {
		var data = state.check;
		var has = !!(data && data.ok && data.has_update);
		var failedFresh = !!(data && !data.ok && state.failInfo && state.failInfo.until > Date.now());
		for (var i = 0; i < triggers.length; i++) {
			var t = triggers[i];
			if (t.classList.contains('ls-ver-update')) {
				t.hidden = !has;
				if (has) {
					var lt = t.querySelector('.ls-ver-latest');
					if (lt) lt.textContent = 'v' + data.latest;
					t.setAttribute('aria-label', uiText('发现新版本 v' + data.latest + '，点击查看', 'New version v' + data.latest + ' available, click to view'));
					t.title = uiText('发现新版本 v' + data.latest, 'New version v' + data.latest + ' available');
				}
				continue;
			}
			t.setAttribute('data-state', has ? 'available' : 'idle');
			t.title = has
				? uiText('发现新版本 v' + data.latest + '，点击查看', 'New version v' + data.latest + ' available, click to view')
				: (failedFresh ? uiText('检查更新失败，点击查看重试', 'Update check failed, click to retry') : uiText('检查主题更新', 'Check for theme updates'));
			t.setAttribute('aria-label', t.title);
			var num = t.querySelector('.ls-ver-num');
			if (num) num.textContent = 'v' + pageVersion;
		}
	}

	function ensureToast() {
		if (els && els.toast) return;
		ensureDom();
	}

	function syncToast() {
		if (!els || !els.toast) return;
		var st = state.status;
		var visible = false;
		var cls = '';
		var title = '', sub = '', btn = '查看';
		var pct = 0;
		if (!state.modalOpen && state.minimized && st) {
			if (isRunning(st)) {
				visible = true;
				pct = clamp(st.progress, 0, 100);
				title = uiText('主题更新中 ' + Math.round(pct) + '%', 'Updating theme ' + Math.round(pct) + '%');
				sub = stageLabel(st);
			} else if (doneState(st) === 'newer') {
				visible = true;
				cls = 'is-done';
				title = uiText('主题已更新至 v' + st.version, 'Theme updated to v' + st.version);
				sub = uiText('点击刷新页面后生效', 'Refresh the page to apply');
				btn = uiText('刷新', 'Refresh');
			} else if (st.state === 'error' && isFresh(st, 600)) {
				visible = true;
				cls = 'is-error';
				title = uiText('主题更新失败', 'Theme update failed');
				sub = errorText(st.error);
				btn = uiText('查看', 'View');
			}
		}
		if (!visible) {
			els.toast.classList.remove('is-on');
			if (toastTimer) clearTimeout(toastTimer);
			toastTimer = setTimeout(function () {
				if (!els.toast.classList.contains('is-on')) els.toast.hidden = true;
			}, 220);
			return;
		}
		if (toastTimer) clearTimeout(toastTimer);
		els.toast.hidden = false;
		els.toast.className = 'ls-upd-toast' + (cls ? ' ' + cls : '');
		setText(els.toastTitle, title);
		setText(els.toastSub, sub);
		setText(els.toastBtn, btn);
		updateRing(pct);
		requestAnimationFrame(function () { els.toast.classList.add('is-on'); });
	}

	function ensureDom() {
		if (els) return;
		var overlay = document.createElement('div');
		overlay.className = 'ls-upd-overlay';
		overlay.id = 'ls-upd-overlay';
		overlay.hidden = true;
		overlay.innerHTML =
			'<div class="ls-upd-panel" role="dialog" aria-modal="true" aria-labelledby="ls-upd-title">' +
				'<div class="ls-upd-grab" aria-hidden="true"></div>' +
				'<div class="ls-upd-head">' +
					'<div class="ls-upd-icon" id="ls-upd-icon"></div>' +
					'<div class="ls-upd-head-text">' +
						'<h3 class="ls-upd-title" id="ls-upd-title"></h3>' +
						'<p class="ls-upd-sub" id="ls-upd-sub"></p>' +
					'</div>' +
					'<button type="button" class="ls-upd-close" id="ls-upd-close" aria-label="关闭">✕</button>' +
				'</div>' +
				'<div class="ls-upd-body">' +
					'<div class="ls-upd-vers" id="ls-upd-vers" hidden>' +
						'<div class="ls-upd-ver-card">' +
							'<div class="ls-upd-ver-label">当前版本</div>' +
							'<div class="ls-upd-ver-num" id="ls-upd-cur"></div>' +
							'<div class="ls-upd-ver-meta" id="ls-upd-cur-meta"></div>' +
						'</div>' +
						'<div class="ls-upd-ver-arrow" aria-hidden="true">→</div>' +
						'<div class="ls-upd-ver-card is-latest">' +
							'<span class="ls-upd-ver-new" id="ls-upd-new-badge">NEW</span>' +
							'<div class="ls-upd-ver-label">仓库最新版本</div>' +
							'<div class="ls-upd-ver-num" id="ls-upd-latest"></div>' +
							'<div class="ls-upd-ver-meta" id="ls-upd-latest-meta"></div>' +
						'</div>' +
					'</div>' +
					'<div class="ls-upd-notes-wrap" id="ls-upd-notes-wrap" hidden>' +
						'<div class="ls-upd-notes-head"><span>更新内容</span><em class="ls-upd-notes-count" id="ls-upd-count"></em></div>' +
						'<div class="ls-upd-notes-body">' +
							'<div class="ls-upd-notes" id="ls-upd-notes" tabindex="0"></div>' +
							'<div class="ls-upd-scrollbar" id="ls-upd-scrollbar" aria-hidden="true"><span class="ls-upd-scrollthumb" id="ls-upd-scrollthumb"></span></div>' +
						'</div>' +
					'</div>' +
					'<div class="ls-upd-progress-wrap" id="ls-upd-progress-wrap" hidden>' +
						'<div class="ls-upd-prog-head"><span class="ls-upd-stage-label" id="ls-upd-stage-label"></span><strong class="ls-upd-pct" id="ls-upd-pct">0%</strong></div>' +
						'<div class="ls-upd-bar" id="ls-upd-bar"><div class="ls-upd-bar-fill" id="ls-upd-bar-fill"></div></div>' +
						'<div class="ls-upd-prog-meta"><span id="ls-upd-prog-left"></span><span id="ls-upd-prog-right"></span></div>' +
						'<div class="ls-upd-steps">' +
							'<div class="ls-upd-step" data-step="download"><span class="ls-upd-step-dot">1</span><span>下载更新包</span></div>' +
							'<div class="ls-upd-step" data-step="verify"><span class="ls-upd-step-dot">2</span><span>校验文件完整性</span></div>' +
							'<div class="ls-upd-step" data-step="install"><span class="ls-upd-step-dot">3</span><span>安装并生效</span></div>' +
						'</div>' +
					'</div>' +
					'<div class="ls-upd-msg" id="ls-upd-msg" hidden></div>' +
					'<pre class="ls-upd-log" id="ls-upd-log" hidden></pre>' +
				'</div>' +
				'<div class="ls-upd-actions" id="ls-upd-actions"></div>' +
			'</div>';

		var toast = document.createElement('div');
		toast.className = 'ls-upd-toast';
		toast.hidden = true;
		toast.innerHTML =
			'<svg class="ls-upd-toast-ring" viewBox="0 0 20 20" aria-hidden="true">' +
				'<circle class="bg" cx="10" cy="10" r="7"></circle>' +
				'<circle class="fg" cx="10" cy="10" r="7"></circle>' +
			'</svg>' +
			'<div class="ls-upd-toast-text"><strong id="ls-upd-toast-title"></strong><small id="ls-upd-toast-sub"></small></div>' +
			'<button type="button" class="ls-upd-toast-btn" id="ls-upd-toast-btn">查看</button>';

		document.body.appendChild(overlay);
		document.body.appendChild(toast);

		els = {
			overlay: overlay,
			panel: overlay.querySelector('.ls-upd-panel'),
			icon: overlay.querySelector('#ls-upd-icon'),
			title: overlay.querySelector('#ls-upd-title'),
			sub: overlay.querySelector('#ls-upd-sub'),
			close: overlay.querySelector('#ls-upd-close'),
			vers: overlay.querySelector('#ls-upd-vers'),
			cur: overlay.querySelector('#ls-upd-cur'),
			curMeta: overlay.querySelector('#ls-upd-cur-meta'),
			latest: overlay.querySelector('#ls-upd-latest'),
			latestMeta: overlay.querySelector('#ls-upd-latest-meta'),
			newBadge: overlay.querySelector('#ls-upd-new-badge'),
			notesWrap: overlay.querySelector('#ls-upd-notes-wrap'),
			notes: overlay.querySelector('#ls-upd-notes'),
			notesBar: overlay.querySelector('#ls-upd-scrollbar'),
			notesThumb: overlay.querySelector('#ls-upd-scrollthumb'),
			count: overlay.querySelector('#ls-upd-count'),
			progressWrap: overlay.querySelector('#ls-upd-progress-wrap'),
			stageLabel: overlay.querySelector('#ls-upd-stage-label'),
			pct: overlay.querySelector('#ls-upd-pct'),
			bar: overlay.querySelector('#ls-upd-bar'),
			barFill: overlay.querySelector('#ls-upd-bar-fill'),
			progLeft: overlay.querySelector('#ls-upd-prog-left'),
			progRight: overlay.querySelector('#ls-upd-prog-right'),
			steps: Array.prototype.slice.call(overlay.querySelectorAll('.ls-upd-step')),
			msg: overlay.querySelector('#ls-upd-msg'),
			log: overlay.querySelector('#ls-upd-log'),
			actions: overlay.querySelector('#ls-upd-actions'),
			toast: toast,
			toastTitle: toast.querySelector('#ls-upd-toast-title'),
			toastSub: toast.querySelector('#ls-upd-toast-sub'),
			toastBtn: toast.querySelector('#ls-upd-toast-btn')
		};

		els.notes.addEventListener('scroll', updateNotesScroll, { passive: true });
		window.addEventListener('resize', updateNotesScroll);
		els.close.addEventListener('click', function () { handleCloseRequest(); });
		overlay.addEventListener('click', function (ev) {
			if (ev.target === overlay) handleCloseRequest();
		});
		els.actions.addEventListener('click', function (ev) {
			var btn = ev.target.closest ? ev.target.closest('[data-upd-act]') : null;
			if (!btn || btn.disabled) return;
			handleAction(btn.getAttribute('data-upd-act'));
		});
		els.toastBtn.addEventListener('click', function () {
			var st = state.status;
			if (doneState(st) === 'newer') {
				window.location.reload();
				return;
			}
			openModal();
		});
		document.addEventListener('keydown', function (ev) {
			if (ev.key === 'Escape' && state.modalOpen) handleCloseRequest();
		});
	}

	function handleCloseRequest() {
		if (!state.modalOpen) return;
		if (isRunning(state.status)) {
			minimizeModal();
			return;
		}
		closeModal();
	}

	function showOverlay() {
		if (!els) return;
		if (overlayTimer) clearTimeout(overlayTimer);
		els.overlay.hidden = false;
		document.body.classList.add('ls-upd-open');
		requestAnimationFrame(function () {
			if (state.modalOpen) els.overlay.classList.add('is-open');
		});
		setTimeout(function () {
			if (state.modalOpen && els.close) els.close.focus();
		}, 60);
	}

	function hideOverlay() {
		if (!els) return;
		els.overlay.classList.remove('is-open');
		document.body.classList.remove('ls-upd-open');
		if (overlayTimer) clearTimeout(overlayTimer);
		overlayTimer = setTimeout(function () {
			if (!state.modalOpen) els.overlay.hidden = true;
		}, 220);
		if (lastFocus && lastFocus.focus) {
			try { lastFocus.focus(); } catch (e) {}
		}
		lastFocus = null;
	}

	function openModal() {
		ensureDom();
		if (!state.modalOpen) {
			lastFocus = document.activeElement;
			state.modalOpen = true;
			showOverlay();
		} else {
			showOverlay();
		}
		if (isRunning(state.status)) {
			state.minimized = false;
			renderProgressModal(state.status);
		} else if (doneState(state.status) === 'newer') {
			state.minimized = false;
			renderDone(state.status);
		} else if (state.status && state.status.state === 'error' && isFresh(state.status, 600)) {
			state.minimized = false;
			renderUpdateError(state.status);
		} else if (state.check) {
			state.minimized = false;
			if (!state.check.ok && (!state.failInfo || state.failInfo.until <= Date.now())) {
				renderChecking();
				runCheck(false).then(function () {
					if (state.modalOpen && state.modalView === 'checking')
						renderByCheck(state.check);
				});
			} else {
				renderByCheck(state.check);
			}
		} else {
			state.minimized = false;
			renderChecking();
			runCheck(false).then(function () {
				if (state.modalOpen && state.modalView === 'checking')
					renderByCheck(state.check);
			});
		}
		syncToast();
	}

	function closeModal() {
		if (!state.modalOpen) return;
		state.modalOpen = false;
		state.modalView = '';
		state.minimized = true;
		hideOverlay();
		syncToast();
	}

	function minimizeModal() {
		if (!state.modalOpen) return;
		state.modalOpen = false;
		state.modalView = '';
		hideOverlay();
		state.minimized = true;
		syncToast();
	}

	function handleAction(act) {
		if (act === 'close') {
			if (isRunning(state.status)) minimizeModal();
			else closeModal();
			return;
		}
		if (act === 'background') {
			if (isRunning(state.status)) {
				minimizeModal();
			} else if (state.check && state.check.latest) {
				startUpdate(true);
			}
			return;
		}
		if (act === 'start') {
			startUpdate(false);
			return;
		}
		if (act === 'reload') {
			window.location.reload();
			return;
		}
		if (act === 'cancel') {
			cancelUpdate();
			return;
		}
		if (act === 'log') {
			toggleFailLog();
			return;
		}
		if (act === 'recheck') {
			stopBackoffCountdown();
			renderChecking();
			runCheck(true).then(function () {
				if (state.modalOpen && state.modalView === 'checking')
					renderByCheck(state.check);
			});
		}
	}

	function toggleFailLog() {
		if (!els || !els.log) return;
		var btn = els.actions ? els.actions.querySelector('[data-upd-act="log"]') : null;
		if (!els.log.hidden) {
			els.log.hidden = true;
			if (btn) btn.textContent = '查看日志';
			return;
		}
		var lines = state.failInfo && Array.isArray(state.failInfo.log) ? state.failInfo.log.slice() : [];
		function render(devText) {
			var parts = [];
			if (lines.length) parts.push(lines.join('\n'));
			var dev = String(devText || '').trim();
			if (dev) {
				var tail = dev.split(/\r?\n/).slice(-12).join('\n');
				parts.push('--- /tmp/lusion-update.log ---\n' + tail);
			}
			if (!parts.length) parts.push('暂无更新检查日志');
			els.log.textContent = parts.join('\n\n');
			els.log.hidden = false;
			if (btn) btn.textContent = '收起日志';
		}
		if (fs && fs.read) {
			fs.read('/tmp/lusion-update.log').then(function (txt) {
				var val = typeof txt === 'string' ? txt : (txt && txt.data ? txt.data : '');
				render(val);
			}).catch(function () { render(''); });
		} else {
			render('');
		}
	}

	function startUpdate(minimize) {
		var target = state.check && state.check.ok && state.check.has_update
			? state.check.latest
			: (state.check && state.check.latest ? state.check.latest : '');
		if (!state.check || !state.check.latest) {
			openModal();
			return;
		}
		if (!target) return;
		state.speed = 0;
		state.lastBytes = 0;
		state.lastBytesAt = 0;
		state.pollBusy = false;
		if (!minimize) {
			openModal();
			state.modalView = 'progress';
			renderProgressModal({
				state: 'queued', stage: 'queued', progress: 0, version: target,
				bytes: 0, total: 0, error: '', updated_at: Math.floor(Date.now() / 1000)
			});
		} else {
			// Minimize immediately: don't wait for the helper RPC to round-trip.
			state.minimized = true;
			state.status = {
				state: 'queued', stage: 'queued', progress: 0, version: target,
				bytes: 0, total: 0, error: '', updated_at: Math.floor(Date.now() / 1000)
			};
			if (state.modalOpen) {
				state.modalOpen = false;
				state.modalView = '';
				hideOverlay();
			}
			ensureDom();
			updateTriggersUpdating(state.status);
			syncToast();
			startPoll();
		}
		exec(['start', target]).then(function (st) {
			st = st || { state: 'queued', stage: 'queued', progress: 0, version: target };
			if (minimize) {
				state.minimized = true;
				if (state.modalOpen) {
					state.modalOpen = false;
					state.modalView = '';
					hideOverlay();
				}
			}
			handleStatus(st, true);
			startPoll();
		}).catch(function () {
			var err = {
				state: 'error', stage: 'error', progress: 0, version: target,
				bytes: 0, total: 0, error: 'worker', updated_at: Math.floor(Date.now() / 1000)
			};
			handleStatus(err, true);
		});
		if (minimize && state.modalOpen) {
			state.modalOpen = false;
			state.modalView = '';
			hideOverlay();
		}
		state.minimized = minimize ? true : false;
		syncToast();
	}

	function cancelUpdate() {
		exec(['cancel']).then(function (st) {
			if (st && (st.state === 'cancelled')) {
				stopPoll();
				state.status = null;
				state.minimized = true;
				updateTriggersForCheck();
				syncToast();
				if (state.modalOpen) {
					if (state.check) renderByCheck(state.check);
					state.modalView = 'available';
				}
			} else if (st) {
				handleStatus(st, true);
			}
		}).catch(function () {});
	}

	function updateSpeedReset(st) {
		if (!st || st.stage !== 'download') {
			state.speed = 0;
			state.lastBytes = 0;
			state.lastBytesAt = 0;
		}
	}

	function handleStatus(st, fromPoll) {
		if (!st) return;
		st.state = st.state || 'idle';
		if (st.state === 'idle') {
			state.status = null;
			stopPoll();
			syncToast();
			return;
		}
		if (st.state === 'running' || st.state === 'queued') {
			state.status = st;
			if (state.modalOpen && state.modalView === 'progress') {
				renderProgressModal(st);
			} else if (state.modalOpen && state.modalView !== 'progress') {
				renderProgressModal(st);
			}
			updateTriggersUpdating(st);
			syncToast();
			if (fromPoll || state.modalOpen || state.minimized)
				startPoll();
			return;
		}
		state.status = st;
		stopPoll();
		if (st.state === 'done') {
			var ds = doneState(st);
			if (ds === 'newer') {
				updateTriggersDone(st.version);
				if (state.modalOpen) {
					state.modalView = 'done';
					renderDone(st);
				}
				syncToast();
			} else {
				// Equal means this page is already on the installed version; older
				// means a stale completion record from before an out-of-band upgrade.
				state.status = null;
				state.minimized = true;
				if (ds === 'stale') state.check = null;
				updateTriggersForCheck();
				syncToast();
				if (ds === 'stale') runCheck(false);
			}
			return;
		}
		if (st.state === 'error') {
			if (st.version && pageVersion && cmpVersion(st.version, pageVersion) < 0) {
				state.status = null;
				state.minimized = true;
				updateTriggersForCheck();
				syncToast();
				return;
			}
			updateTriggersForCheck();
			if (state.modalOpen) {
				state.modalView = 'update-error';
				renderUpdateError(st);
			} else if (fromPoll || isFresh(st, 600)) {
				state.minimized = true;
			} else {
				state.status = null;
			}
			syncToast();
			return;
		}
		if (st.state === 'cancelled') {
			state.status = null;
			updateTriggersForCheck();
			if (state.modalOpen) {
				if (state.check) renderByCheck(state.check);
			}
			syncToast();
			return;
		}
		state.status = null;
		updateTriggersForCheck();
		syncToast();
	}

	function stopPoll() {
		state.pollFails = 0;
		if (state.pollTimer) {
			clearTimeout(state.pollTimer);
			state.pollTimer = null;
		}
		state.pollBusy = false;
	}

	function startPoll() {
		if (state.pollTimer) return;
		state.pollTimer = setTimeout(pollOnce, POLL_MS);
	}

	function pollOnce() {
		state.pollTimer = null;
		if (state.pollBusy) return;
		state.pollBusy = true;
		exec(['status']).then(function (st) {
			state.pollBusy = false;
			state.pollFails = 0;
			handleStatus(st, true);
		}).catch(function () {
			state.pollBusy = false;
			state.pollFails++;
			// Keep polling a few times if a transient rpc hiccup occurs during install.
			if (state.status && isRunning(state.status) && state.pollFails < 30) {
				startPoll();
			} else if (state.status && isRunning(state.status)) {
				handleStatus({ state: 'error', stage: 'error', progress: 0, version: state.status.version, bytes: 0, total: 0, error: 'worker', updated_at: Math.floor(Date.now() / 1000) }, true);
			}
		});
	}

	function runCheck(force) {
		if (state.checkPending) return state.checkPending;
		if (!force) {
			var cachedFail = readFailObj();
			if (cachedFail && (Date.now() - Number(cachedFail.t)) < FAIL_BACKOFF_MS) {
				var failData = useCachedFailure(cachedFail, true);
				state.check = failData;
				updateTriggersForCheck();
				return Promise.resolve(failData);
			}
		}
		state.checkPending = exec(force ? ['check', 'force'] : ['check']).then(function (data) {
			state.checkPending = null;
			if (!data || !data.current) {
				data = { ok: false, error: 'network', current: pageVersion, latest: '', has_update: false, notes: '', published_at: '' };
			}
			state.check = data;
			if (data.ok) {
				writeCache(data);
				clearFailCache();
			} else {
				recordFail(data);
			}
			updateTriggersForCheck();
			return data;
		}).catch(function () {
			state.checkPending = null;
			var data = { ok: false, error: 'network', current: pageVersion, latest: '', has_update: false, notes: '', published_at: '' };
			state.check = data;
			recordFail(data);
			updateTriggersForCheck();
			return data;
		});
		return state.checkPending;
	}

	function restoreStatus() {
		exec(['status']).then(function (st) {
			if (st && (isRunning(st))) {
				state.minimized = true;
				handleStatus(st, true);
				return;
			}
			if (st && doneState(st) === 'newer') {
				state.minimized = true;
				handleStatus(st, false);
				return;
			}
			if (st && st.state === 'error' && isFresh(st, 600) && st.version && cmpVersion(st.version, pageVersion) > 0) {
				state.minimized = true;
				handleStatus(st, false);
				return;
			}
			// No active update: restore auto-check state.
			var cached = readCache();
			if (cached) {
				state.check = cached;
				updateTriggersForCheck();
				return;
			}
			var cachedFail = readFailObj();
			if (cachedFail && (Date.now() - Number(cachedFail.t)) < FAIL_BACKOFF_MS) {
				state.check = useCachedFailure(cachedFail, true);
				updateTriggersForCheck();
				return;
			}
			runCheck(false);
		}).catch(function () {
			// Older helper without status command: fall back to checking.
			var cached = readCache();
			if (cached) {
				state.check = cached;
				updateTriggersForCheck();
			} else {
				var cachedFail = readFailObj();
				if (cachedFail && (Date.now() - Number(cachedFail.t)) < FAIL_BACKOFF_MS) {
					state.check = useCachedFailure(cachedFail, true);
					updateTriggersForCheck();
				} else {
					runCheck(false);
				}
			}
		});
	}

	function init(fsModule) {
		fs = fsModule;
		triggers = Array.prototype.slice.call(document.querySelectorAll('[data-lusion-update-trigger]'));
		if (!triggers.length) return;
		var numEl = document.querySelector('.ls-ver-btn .ls-ver-num');
		pageVersion = numEl ? String(numEl.textContent || '').replace(/^v/i, '').trim() : '';
		if (!pageVersion) return;
		ensureDom();

		for (var i = 0; i < triggers.length; i++) {
			(function (t) {
				t.addEventListener('click', function (ev) {
					ev.preventDefault();
					ev.stopPropagation();
					openModal();
				});
			})(triggers[i]);
		}

		// Defer initial network check slightly so it never competes with dashboard first paint.
		setTimeout(restoreStatus, 700);
	}

	return { init: init };
})();

return baseclass.extend({
	__init__: function () {
		ui.menu.load().then(L.bind(this.render, this));
	},

	render: function (tree) {
		this.tree = tree || { children: {} };
		var modes = this.tree.children || {};
		this.admin = modes.admin || modes[Object.keys(modes)[0]] || { children: {} };
		this.groups = ui.menu.getChildren(this.admin).filter(function (g) {
			if (g.hidden)
				return false;
			if (g.name === HOME_SEG || g.name === 'logout' || g.name === 'dashboard')
				return false;
			return true;
		});

		this.path = currentPath();
		this.isHome = this.path[1] === HOME_SEG || this.path[1] === 'dashboard' || this.path.length <= 1;

		this.buildSidebar();
		this.bindMobile();
		this.maybeBuildDock();
		this.buildCrumbs();
		this.initLang();
		LusionUpdater.init(fs);
		this.renderTabs();
	},

	/* Build the mobile drawer only when opened; desktop pages never need its DOM. */
	bindMobile: function () {
		var self = this;
		var build = function () {
			if (self._mobileBuilt)
				return;
			self._mobileBuilt = true;
			self.buildMobilePanel();
		};
		var btn = document.querySelector('#ls-menu-btn');
		if (btn && !btn._lsLusionBound) {
			btn._lsLusionBound = true;
			btn.addEventListener('click', build);
		}
		if (document.body.classList.contains('ls-menu-open'))
			build();
	},

	/* The bottom dock is mobile-only; defer its DOM on desktop until the viewport narrows. */
	maybeBuildDock: function () {
		var self = this;
		var build = function () {
			if (self._dockBuilt)
				return;
			self._dockBuilt = true;
			self.buildDock();
		};
		var mq = window.matchMedia ? window.matchMedia('(max-width: 900px)') : null;
		if (!mq || mq.matches) {
			build();
			return;
		}
		if (mq.addEventListener)
			mq.addEventListener('change', function () { if (mq.matches) build(); });
		else if (mq.addListener)
			mq.addListener(function () { if (mq.matches) build(); });
	},

	/* ---------- shared group builder ---------- */

	buildGroup: function (group, ctx) {
		var self = this;
		var children = ui.menu.getChildren(group).filter(function (child) { return !child.hidden; });
		var baseParts = [ 'admin', group.name ];
		var isLeaf = !children.length;
		var collapsed = readCollapsed();
		var gEl = E('div', { 'class': 'ls-group' + (!isLeaf && collapsed.indexOf(group.name) >= 0 ? ' collapsed' : ''), 'data-group': group.name });

		var head = E('button', { type: 'button', 'class': 'ls-group-head', 'aria-expanded': collapsed.indexOf(group.name) >= 0 ? 'false' : 'true' }, [
			spanHtml('ls-ico', iconFor(group)),
			E('span', { 'class': 'ls-gtitle' }, [ _(group.title) ]),
			spanHtml('ls-ico ls-caret', ICONS.caret)
		]);
		if (isLeaf) {
			var caret = head.querySelector('.ls-caret');
			if (caret)
				caret.style.display = 'none';
			head.removeAttribute('aria-expanded');
			head.addEventListener('click', function () {
				var href = firstUrl(group, baseParts);
				if (href)
					window.location.href = href;
			});
		} else {
			head.addEventListener('click', function () {
				var isClosed = gEl.classList.toggle('collapsed');
				head.setAttribute('aria-expanded', isClosed ? 'false' : 'true');
				var list = readCollapsed().filter(function (n) { return n !== group.name; });
				if (isClosed)
					list.push(group.name);
				writeCollapsed(list);
			});
		}
		gEl.appendChild(head);

		var ul = E('ul', { 'class': 'ls-sub' });
		children.forEach(function (child) {
			var active = (self.path[1] === group.name && self.path[2] === child.name);
			var a = E('a', {
				'class': 'ls-item' + (active ? ' active' : ''),
				'href': firstUrl(child, baseParts.concat([ child.name ]))
			}, [
				spanHtml('ls-ico', iconFor(child, group.name)),
				E('span', { 'class': 'ls-gtitle' }, [ _(child.title) ])
			]);
			ul.appendChild(E('li', {}, [ a ]));
		});
		if (!isLeaf)
			gEl.appendChild(ul);
		return gEl;
	},

	/* ---------- desktop sidebar ---------- */

	buildSidebar: function () {
		var container = document.querySelector('#topmenu');
		if (!container)
			return;

		container.appendChild(E('a', {
			'class': 'ls-home' + (this.isHome ? ' active' : ''),
			'href': L.url('admin', HOME_SEG, 'overview')
		}, [
			spanHtml('ls-ico', ICONS.home),
			E('span', {}, [ uiText('主页', 'Home') ])
		]));

		var self = this;
		this.groups.forEach(function (g) {
			container.appendChild(self.buildGroup(g));
		});
		container.style.display = '';
	},

	/* ---------- mobile slide-down panel ---------- */

	buildMobilePanel: function () {
		var container = document.querySelector('#ls-mobile-nav');
		var self = this;
		if (!container)
			return;

		container.appendChild(E('a', {
			'class': 'ls-home' + (this.isHome ? ' active' : ''),
			'href': L.url('admin', HOME_SEG, 'overview')
		}, [
			spanHtml('ls-ico', ICONS.home),
			E('span', {}, [ uiText('主页', 'Home') ])
		]));

		this.groups.forEach(function (g) {
			container.appendChild(self.buildGroup(g));
		});

		// sidebar foot clone for the mobile panel
		var foot = document.querySelector('#ls-mobile-foot');
		if (foot) {
			var lang = document.querySelector('#ls-lang');
			if (lang) {
				var langClone = E('button', { type: 'button', 'class': 'ls-lang-btn', id: 'ls-lang-mobile' }, [ lang.textContent || '中文' ]);
				langClone.addEventListener('click', function () { lang.click(); });
				foot.appendChild(langClone);
			}
			var logout = document.querySelector('.ls-logout');
			if (logout)
				foot.appendChild(E('a', { 'class': 'ls-logout', 'href': logout.getAttribute('href') }, [ uiText('退出', 'Log out') ]));
		}
	},

	/* ---------- bottom dock (mobile) ---------- */

	buildDock: function () {
		var dock = document.querySelector('#ls-dock');
		if (!dock)
			return;

		var self = this;

		dock.appendChild(E('a', {
			'class': 'ls-dock-item' + (this.isHome ? ' active' : ''),
			'href': L.url('admin', HOME_SEG, 'overview')
		}, [
			spanHtml('ls-ico', ICONS.home),
			E('span', {}, [ uiText('主页', 'Home') ])
		]));

		/* popup listing the second-level menu of the tapped dock module */
		var pop = document.querySelector('#ls-dock-pop');
		if (!pop) {
			pop = E('div', { 'class': 'ls-dock-pop', id: 'ls-dock-pop', role: 'menu', hidden: true });
			document.body.appendChild(pop);
		}
		var caret = document.querySelector('#ls-dock-pop-caret');
		if (!caret) {
			caret = E('span', { 'class': 'ls-dock-pop-caret', id: 'ls-dock-pop-caret', 'aria-hidden': 'true' });
			document.body.appendChild(caret);
		}

		var openItem = null;

		function closePop() {
			if (openItem)
				openItem.classList.remove('open');
			openItem = null;
			pop.hidden = true;
			pop.style.left = '';
			pop.style.bottom = '';
			caret.hidden = true;
		}

		function positionPop(item) {
			var r = item.getBoundingClientRect();
			var vw = window.innerWidth, vh = window.innerHeight;
			pop.hidden = false;
			caret.hidden = false;
			var pw = pop.offsetWidth, ph = pop.offsetHeight;
			var cx = r.left + r.width / 2;
			var left = Math.max(12, Math.min(vw - pw - 12, cx - pw / 2));
			var bottom = vh - r.top + 12;
			/* keep the popup fully on screen vertically */
			if (vh - bottom - ph < 10)
				bottom = Math.max(10, vh - ph - 10);
			pop.style.left = left + 'px';
			pop.style.bottom = bottom + 'px';
			caret.style.left = Math.round(left + Math.max(20, Math.min(pw - 20, cx - left))) + 'px';
			caret.style.bottom = (bottom - 7) + 'px';
		}

		function openPop(item, group) {
			/* Only one dock item may be highlighted at a time. */
			if (openItem && openItem !== item) {
				openItem.classList.remove('open');
				openItem.setAttribute('aria-expanded', 'false');
			}
			var children = ui.menu.getChildren(group).filter(function (c) { return !c.hidden; });

			while (pop.firstChild)
				pop.removeChild(pop.firstChild);

			pop.appendChild(E('div', { 'class': 'ls-dock-pop-title' }, [ _(group.title) ]));

			children.forEach(function (child) {
				var parts = [ 'admin', group.name, child.name ];
				var href = firstUrl(child, parts) || L.url.apply(L, parts);
				var active = (self.path[1] === group.name && self.path[2] === child.name);
				pop.appendChild(E('a', {
					'class': 'ls-dock-pop-item' + (active ? ' active' : ''),
					'href': href,
					'role': 'menuitem',
					'data-dock-child': child.name
				}, [
					spanHtml('ls-ico', iconFor(child, group.name)),
					E('span', { 'class': 'ls-dock-pop-label' }, [ _(child.title) ])
				]));
			});

			openItem = item;
			item.classList.add('open');
			positionPop(item);
		}

		this.groups.forEach(function (g) {
			var active = (self.path[1] === g.name && !self.isHome);
			var children = ui.menu.getChildren(g).filter(function (c) { return !c.hidden; });
			dock.appendChild(E('button', {
				'type': 'button',
				'class': 'ls-dock-item' + (active ? ' active' : ''),
				'data-dock-group': g.name,
				'aria-haspopup': children.length ? 'menu' : 'false',
				'aria-expanded': 'false'
			}, [
				spanHtml('ls-ico', iconFor(g)),
				E('span', {}, [ _(g.title) ])
			]));
		});

		dock.addEventListener('click', function (ev) {
			var item = ev.target.closest ? ev.target.closest('[data-dock-group]') : null;
			if (!item)
				return;
			ev.preventDefault();
			if (openItem === item) {
				item.setAttribute('aria-expanded', 'false');
				closePop();
				return;
			}
			if (openItem) {
				openItem.classList.remove('open');
				openItem.setAttribute('aria-expanded', 'false');
			}
			var gname = item.getAttribute('data-dock-group');
			var group = self.groups.filter(function (g) { return g.name === gname; })[0];
			if (!group)
				return;
			var children = ui.menu.getChildren(group).filter(function (c) { return !c.hidden; });
			if (!children.length) {
				var href = firstUrl(group, [ 'admin', group.name ]);
				if (href)
					window.location.href = href;
				return;
			}
			item.setAttribute('aria-expanded', 'true');
			openPop(item, group);
		});

		document.addEventListener('click', function (ev) {
			if (!openItem)
				return;
			if (pop.contains(ev.target) || dock.contains(ev.target))
				return;
			if (openItem)
				openItem.setAttribute('aria-expanded', 'false');
			closePop();
		});
		document.addEventListener('keydown', function (ev) {
			if (ev.key === 'Escape' && openItem) {
				openItem.setAttribute('aria-expanded', 'false');
				closePop();
			}
		});
		window.addEventListener('resize', function () { if (openItem) positionPop(openItem); });
		window.addEventListener('scroll', function (ev) {
			if (!openItem || pop.contains(ev.target))
				return;
			positionPop(openItem);
		}, true);
	},

	/* ---------- breadcrumb ---------- */

	buildCrumbs: function () {
		var el = document.querySelector('#ls-crumb');
		if (!el)
			return;

		if (this.isHome) {
			el.innerHTML = '<span class="ls-crumb-title">' + uiText('主页', 'Home') + '</span>';
			return;
		}

		var parts = [];
		var node = this.admin;
		for (var i = 1; i < this.path.length && i <= 3; i++) {
			var child = node && node.children ? node.children[this.path[i]] : null;
			if (!child)
				break;
			parts.push(_(child.title));
			node = child;
		}
		if (!parts.length)
			return;

		el.innerHTML = parts.map(function (p, idx) {
			return idx === parts.length - 1
				? '<span class="ls-crumb-title">' + esc(p) + '</span>'
				: '<span>' + esc(p) + '</span><span class="ls-crumb-sep">›</span>';
		}).join('');
	},

	/* ---------- tab bar (third menu level) ---------- */

	renderTabs: function () {
		var node = this.tree;
		var url = '';
		var dp = (L.env && L.env.dispatchpath) ? L.env.dispatchpath : [];

		if (dp.length >= 3) {
			for (var i = 0; i < 3 && node && node.children; i++) {
				node = node.children[dp[i]];
				url = url + (url ? '/' : '') + dp[i];
			}
			if (node)
				this.renderTabMenu(node, url);
		}
	},

	renderTabMenu: function (tree, url, level) {
		var container = document.querySelector('#tabmenu');
		if (!container)
			return E([]);

		var ul = E('ul', { 'class': 'tabs' });
		var children = ui.menu.getChildren(tree);
		var activeNode = null;
		var dp = (L.env && L.env.dispatchpath) ? L.env.dispatchpath : [];

		children.forEach(function (child) {
			var isActive = (dp[3 + (level || 0)] == child.name);
			ul.appendChild(E('li', { 'class': 'tabmenu-item-%s %s'.format(child.name, isActive ? ' active' : '') }, [
				E('a', { 'href': L.url(url, child.name) }, [ _(child.title) ])
			]));
			if (isActive)
				activeNode = child;
		});

		if (ul.children.length == 0)
			return E([]);

		container.appendChild(ul);
		container.style.display = '';

		if (activeNode)
			this.renderTabMenu(activeNode, url + '/' + activeNode.name, (level || 0) + 1);

		return ul;
	},

	/* ---------- interface language switcher ---------- */

	initLang: function () {
		var btn = document.querySelector('#ls-lang');
		if (!btn)
			return;

		var code = String(document.documentElement.getAttribute('lang') || 'en').toLowerCase();
		btn.textContent = /^zh/.test(code) ? '中文' : code.slice(0, 2).toUpperCase();
		btn.title = uiText('切换 LuCI 界面语言', 'Switch LuCI language');

		btn.addEventListener('click', function () {
			Promise.all([
				callUciGet('luci', 'languages').catch(function () { return {}; }),
				callUciGet('luci', 'main').catch(function () { return {}; })
			]).then(function (res) {
				var langs = res[0] || {};
				var main = res[1] || {};
				var codes = Object.keys(langs).filter(function (k) {
					return k.charAt(0) !== '.' && /^[A-Za-z]{2,3}([_-][A-Za-z0-9]{2,8})?$/.test(k);
				}).sort();
				if (codes.indexOf('en') < 0)
					codes.unshift('en');
				var cur = main.lang || code;
				var idx = codes.indexOf(cur);
				var next = codes[(idx + 1) % codes.length];
				return callUciSet('luci', 'main', { lang: next })
					.then(function () { return callUciCommit('luci'); })
					.then(function () { window.location.reload(); });
			}).catch(function () {});
		});
	}
});