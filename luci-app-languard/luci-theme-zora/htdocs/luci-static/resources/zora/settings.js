'use strict';
'require baseclass';
'require rpc';
'require uci';
'require ui';
'require zora.i18n as zi18n';
'require zora.rpc as zrpc';

var esc = zrpc.esc;
var safeCall = zrpc.safeCall;
var fmtBytes = zrpc.fmtBytes;
var fmtTime = zrpc.fmtTime;
var toast = zrpc.toast;
var TOGGLE_CHECK_SVG = '<svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="2.2 6.3 4.8 8.9 9.8 3.2"/></svg>';

function L(zh, en) {
	return zi18n.isEn() ? en : zh;
}

function fmtNum(n) {
	var v = Number(n) || 0;
	return v.toLocaleString ? v.toLocaleString('en-US') : String(v);
}

function fmtRemaining(expTs, nowSec) {
	var left = Math.max(0, Math.floor(Number(expTs) - nowSec));
	if (left <= 0) return '';
	if (left < 60) return L('剩余 <1m', '<1m left');
	if (left < 3600) {
		var m = Math.ceil(left / 60);
		return L('剩余 ' + m + 'm', m + 'm left');
	}
	if (left < 86400) {
		var h = Math.round(left / 3600);
		return L('剩余 ' + h + 'h', h + 'h left');
	}
	var d = Math.round(left / 86400);
	return L('剩余 ' + d + 'd', d + 'd left');
}

function clearTransientAnim(el, classes) {
	if (!el) return;
	if (el._zoraAnimStop) {
		el._zoraAnimStop();
		el._zoraAnimStop = null;
	}
	if (classes && classes.length) {
		for (var i = 0; i < classes.length; i++)
			el.classList.remove(classes[i]);
	}
}

function triggerTransientAnim(el, cls, allClasses, fallbackMs) {
	if (!el) return;
	var list = allClasses || (cls ? [cls] : []);
	clearTransientAnim(el, list);
	if (!cls) return;
	void el.offsetWidth;
	el.classList.add(cls);
	var done = false;
	var timer = 0;
	var onAnim = function(ev) {
		if (ev && ev.target !== el) return;
		finish();
	};
	var finish = function() {
		if (done) return;
		done = true;
		if (timer) {
			clearTimeout(timer);
			timer = 0;
		}
		el.removeEventListener('animationend', onAnim);
		el.removeEventListener('animationcancel', onAnim);
		if (el._zoraAnimStop === finish) el._zoraAnimStop = null;
		el.classList.remove(cls);
	};
	el._zoraAnimStop = finish;
	el.addEventListener('animationend', onAnim);
	el.addEventListener('animationcancel', onAnim);
	timer = setTimeout(finish, fallbackMs || 260);
}

var _fallbackUpdateCheck = rpc.declare({ object: 'zora.core', method: 'updatecheck', params: ['force'] });
var _fallbackUpdateApply = rpc.declare({ object: 'zora.core', method: 'updateapply', params: ['version'] });
var _fallbackUpdateStatus = rpc.declare({ object: 'zora.core', method: 'updatestatus' });
var _fallbackStorageStatus = rpc.declare({ object: 'zora.core', method: 'storagestatus' });
var _fallbackStorageClean = rpc.declare({ object: 'zora.core', method: 'storageclean', params: ['target', 'confirm'] });

function zConfirm(message, opts) {
	var o = Object.assign({ message: message }, opts || {});
	if (window.ZoraShell && typeof window.ZoraShell.confirm === 'function')
		return window.ZoraShell.confirm(o);
	return Promise.resolve(window.confirm(message));
}

function callUpdateCheck(force) {
	if (typeof zrpc.callUpdateCheck === 'function')
		return zrpc.callUpdateCheck(force);
	return _fallbackUpdateCheck(force);
}

function callUpdateApply(tag) {
	if (typeof zrpc.callUpdateApply === 'function')
		return zrpc.callUpdateApply(tag);
	return _fallbackUpdateApply(tag);
}

function callUpdateStatus() {
	if (typeof zrpc.callUpdateStatus === 'function')
		return zrpc.callUpdateStatus();
	return _fallbackUpdateStatus();
}

function callStorageStatus() {
	if (typeof zrpc.callStorageStatus === 'function')
		return zrpc.callStorageStatus();
	return _fallbackStorageStatus();
}

function callStorageClean(target) {
	if (typeof zrpc.callStorageClean === 'function')
		return zrpc.callStorageClean(target, 'yes');
	return _fallbackStorageClean(target, 'yes').then(function(res) {
		if (!res || res.success === false)
			return Promise.reject(new Error((res && res.error) || L('清理失败', 'Cleanup failed')));
		return res;
	});
}

function getStorageItemMeta(id) {
	var k = String(id || '').toLowerCase();
	var map = {
		traffic:          { name: L('流量历史', 'Traffic History'),         desc: L('小时/日流量趋势与实时采样数据', 'Hourly/daily trends and live traffic ring') },
		traffic_history:  { name: L('流量历史', 'Traffic History'),         desc: L('小时/日流量趋势与实时采样数据', 'Hourly/daily trends and live traffic ring') },
		proxy_ledger:     { name: L('代理账本', 'Proxy Ledger'),            desc: L('代理节点与分流组月度流量账本', 'Monthly proxy node and group traffic ledger') },
		proxyledger:      { name: L('代理账本', 'Proxy Ledger'),            desc: L('代理节点与分流组月度流量账本', 'Monthly proxy node and group traffic ledger') },
		ledger:           { name: L('代理账本', 'Proxy Ledger'),            desc: L('代理节点与分流组月度流量账本', 'Monthly proxy node and group traffic ledger') },
		app_stats:        { name: L('应用统计', 'App Statistics'),          desc: L('被动应用识别流量与命中统计', 'Passive AppID traffic and hit statistics') },
		appstats:         { name: L('应用统计', 'App Statistics'),          desc: L('被动应用识别流量与命中统计', 'Passive AppID traffic and hit statistics') },
		apps:             { name: L('应用统计', 'App Statistics'),          desc: L('被动应用识别流量与命中统计', 'Passive AppID traffic and hit statistics') },
		presence:         { name: L('上下线记录', 'Device Activity'),       desc: L('终端上下线状态切换时间轴与快照', 'Client online/offline timeline and checkpoints') },
		device_activity:  { name: L('上下线记录', 'Device Activity'),       desc: L('终端上下线状态切换时间轴与快照', 'Client online/offline timeline and checkpoints') },
		timeline:         { name: L('上下线记录', 'Device Activity'),       desc: L('终端上下线状态切换时间轴与快照', 'Client online/offline timeline and checkpoints') },
		devicetimeline:   { name: L('上下线记录', 'Device Activity'),       desc: L('终端上下线状态切换时间轴与快照', 'Client online/offline timeline and checkpoints') },
		dev_apps:         { name: L('设备应用时长', 'App Usage History'),   desc: L('单终端应用使用时长与明细历史', 'Per-device app usage duration history') },
		devapps:          { name: L('设备应用时长', 'App Usage History'),   desc: L('单终端应用使用时长与明细历史', 'Per-device app usage duration history') },
		app_usage:        { name: L('设备应用时长', 'App Usage History'),   desc: L('单终端应用使用时长与明细历史', 'Per-device app usage duration history') },
		dev_app_history:  { name: L('设备应用时长', 'App Usage History'),   desc: L('单终端应用使用时长与明细历史', 'Per-device app usage duration history') },
		security_logs:    { name: L('安全与登录日志', 'Security & Login Logs'), desc: L('登录审计、封禁记录与攻击来源统计', 'Login audit, ban history, and attack sources') },
		security:         { name: L('安全与登录日志', 'Security & Login Logs'), desc: L('登录审计、封禁记录与攻击来源统计', 'Login audit, ban history, and attack sources') },
		loginlog:         { name: L('安全与登录日志', 'Security & Login Logs'), desc: L('登录审计、封禁记录与攻击来源统计', 'Login audit, ban history, and attack sources') },
		login_logs:       { name: L('安全与登录日志', 'Security & Login Logs'), desc: L('登录审计、封禁记录与攻击来源统计', 'Login audit, ban history, and attack sources') },
		audit:            { name: L('安全与登录日志', 'Security & Login Logs'), desc: L('登录审计、封禁记录与攻击来源统计', 'Login audit, ban history, and attack sources') },
		block_audit:      { name: L('安全与登录日志', 'Security & Login Logs'), desc: L('登录审计、封禁记录与攻击来源统计', 'Login audit, ban history, and attack sources') },
		evlog:            { name: L('运行事件日志', 'Runtime Event Log'),   desc: L('守护进程调度与系统运行事件记录', 'Daemon scheduling and runtime event log') },
		dnshits:          { name: L('DNS 拦截历史', 'DNS Block History'),   desc: L('按小时聚合的持久化 DNS 拦截趋势与明细', 'Persistent hourly DNS block history and recent hits') },
		event_log:        { name: L('运行事件日志', 'Runtime Event Log'),   desc: L('守护进程调度与系统运行事件记录', 'Daemon scheduling and runtime event log') },
		events:           { name: L('运行事件日志', 'Runtime Event Log'),   desc: L('守护进程调度与系统运行事件记录', 'Daemon scheduling and runtime event log') },
		runtime_log:      { name: L('运行事件日志', 'Runtime Event Log'),   desc: L('守护进程调度与系统运行事件记录', 'Daemon scheduling and runtime event log') },
		legacy:           { name: L('历史遗留缓存', 'Obsolete Legacy Files'), desc: L('旧版本残留数据文件，可安全清理', 'Leftover files from earlier versions, safe to clear') },
		obsolete:         { name: L('历史遗留缓存', 'Obsolete Legacy Files'), desc: L('旧版本残留数据文件，可安全清理', 'Leftover files from earlier versions, safe to clear') },
		orphan:           { name: L('历史遗留缓存', 'Obsolete Legacy Files'), desc: L('旧版本残留数据文件，可安全清理', 'Leftover files from earlier versions, safe to clear') }
	};
	return map[k] || null;
}

var SECTION_IDS = ['appearance', 'guard', 'feeds', 'qos', 'wg', 'system', 'logs'];

function getSections() {
	return [
		{ id: 'appearance', label: L('外观', 'Appearance') },
		{ id: 'guard',      label: L('防护', 'Guard') },
		{ id: 'feeds',      label: L('订阅', 'Feeds') },
		{ id: 'qos',        label: L('流控', 'QoS') },
		{ id: 'wg',         label: L('WireGuard', 'WireGuard') },
		{ id: 'system',     label: L('系统', 'System') },
		{ id: 'logs',       label: L('日志', 'Logs') }
	];
}

function getCheckNames() {
	return {
		watcher:     L('后台守护进程 (zora-watch)', 'Watcher Daemon (zora-watch)'),
		logread:     L('系统日志流 (logread)', 'System Log Stream (logread)'),
		rulesfile:   L('持久化防火墙规则文件', 'Persistent Firewall Rule File'),
		nftset:      L('内核 nftables IP 集合同步', 'Kernel nftables IP Set Sync'),
		nfthook:     L('防火墙阻断链挂载状态', 'Firewall Block Chain Hook'),
		geodb:       L('离线 IP 归属地库 (ip2region)', 'Offline GeoIP Database (ip2region)'),
		state:       L('配置存储目录可写性 (/etc/zora)', 'State Directory Writable (/etc/zora)'),
		appstats:    L('应用统计调度周期 (tick)', 'App Stats Scheduler (tick)'),
		autoprot:    L('登录防爆破自动封禁', 'Login Brute-Force Auto-Ban'),
		luci_realip: L('LuCI 真实客户端 IP 透传', 'LuCI Real Client IP Forwarding'),
		proxyengine: L('代理分流引擎 (Honk / OpenClash)', 'Proxy Engine (Honk / OpenClash)'),
		honk:        L('Honk eBPF TPROXY 核心', 'Honk eBPF TPROXY Core'),
		qosmate:     L('QoSmate HFSC + CAKE 队列', 'QoSmate HFSC + CAKE Queue'),
		dnsmasq:     L('Dnsmasq DNS 与 DNSSEC 代理', 'Dnsmasq DNS & DNSSEC Proxy')
	};
}

var FIXABLE_CHECKS = {
	nftset: 1, rulesfile: 1, nfthook: 1,
	watcher: 1, appstats: 1, logread: 1, luci_realip: 1
};

function getNotifyEventLabels() {
	return {
		auto_block:     L('自动封禁攻击源', 'Auto-Block Attacker'),
		new_device:     L('新设备接入提示', 'New Device Joined'),
		expire:         L('封禁到期解除', 'Block Expired'),
		final_fallback: L('节点组兜底回落', 'Final Fallback'),
		dep_down:       L('依赖服务离线', 'Service Down'),
		dep_up:         L('依赖服务恢复', 'Service Recovered'),
		daily_report:   L('每日流量日报', 'Daily Traffic Report'),
		sys_alert:      L('内存 / OOM / CT 告警', 'Memory / OOM / CT Alert'),
		qos_alert:      L('QoSmate 丢包异常', 'QoSmate Drop Alert')
	};
}

function getFeedIntervals() {
	return [
		{ v: 0,      l: L('仅手动刷新', 'Manual Only') },
		{ v: 3600,   l: L('每小时', 'Hourly') },
		{ v: 21600,  l: L('每 6 小时', 'Every 6h') },
		{ v: 86400,  l: L('每天', 'Daily') },
		{ v: 604800, l: L('每周', 'Weekly') }
	];
}

var FEED_GUIDE = {
	ip: {
		placeholder: 'https://www.spamhaus.org/drop/drop.txt',
		suffixes: '.txt / .list / .cidr / .ipset',
		linksZh: '<code>http://</code> / <code>https://</code>（≤32 MB，禁止私网/本地地址）或本地上传（≤16 MB）',
		linksEn: '<code>http://</code> / <code>https://</code> (≤32 MB, private/loopback blocked) or local upload (≤16 MB)',
		guideZh: '每行 IPv4/IPv6 或 CIDR（空格/逗号/分号分隔，自动跳过 <code>#</code> 与 <code>//</code> 注释）；单条上限 <code>20,000</code>（带防腰斩保护），增量对账进 <code>inet zora_block</code>。',
		guideEn: 'One IPv4/IPv6 or CIDR per line (space/comma/semicolon separated; <code>#</code> &amp; <code>//</code> comments skipped); up to <code>20,000</code> per feed with drop-protection, reconciled in-place into <code>inet zora_block</code>.'
	},
	domain: {
		placeholder: 'https://adaway.org/hosts.txt',
		suffixes: '.txt / .list / .hosts',
		linksZh: '<code>http://</code> / <code>https://</code>（≤32 MB）或本地上传（≤16 MB）',
		linksEn: '<code>http://</code> / <code>https://</code> (≤32 MB) or local upload (≤16 MB)',
		guideZh: '支持 <strong>AdBlock / AdGuard DNS 语法</strong>（<code>||domain^</code> 拦截、<code>@@||allow^</code> 放行、<code>!</code> 注释）、<strong>Hosts 格式</strong>（<code>0.0.0.0 ad.example.com</code>）及<strong>纯域名</strong>；自动跳过元素隐藏（<code>##</code>）、正则与复杂 <code>$</code> 修饰符；全局上限 <code>20,000</code> 条，写入 <code>servers-file</code> 后 <code>SIGHUP</code> 无重启热加载（泛子域拦截）。',
		guideEn: 'Supports <strong>AdBlock / AdGuard DNS syntax</strong> (<code>||domain^</code> block, <code>@@||allow^</code> allow, <code>!</code> comments), <strong>Hosts</strong> (<code>0.0.0.0 ad.example.com</code>), and <strong>plain domains</strong>; skips cosmetic (<code>##</code>), regex, and unsupported <code>$</code> modifiers; global cap <code>20,000</code>, reloaded via <code>SIGHUP</code> without restarting dnsmasq.'
	},
	app: {
		placeholder: 'https://raw.githubusercontent.com/v2fly/domain-list-community/master/data/bilibili',
		suffixes: '.txt / .list',
		linksZh: '<code>http://</code> / <code>https://</code>（≤32 MB）或本地上传（≤16 MB）',
		linksEn: '<code>http://</code> / <code>https://</code> (≤32 MB) or local upload (≤16 MB)',
		guideZh: '每行一条域名，支持 <code>domain:</code> / <code>full:</code> 前缀与 <code>@cn</code> 属性标签，自动忽略 <code>#</code> 注释与 <code>include:</code>/<code>regexp:</code>；以「订阅名称」作为归类应用名（不限条目数）。',
		guideEn: 'One domain per line; supports <code>domain:</code> / <code>full:</code> prefixes and <code>@cn</code> tags, skipping <code>#</code> comments and <code>include:</code>/<code>regexp:</code>; entries are grouped under the Feed Name (no entry cap).'
	},
	geosite: {
		placeholder: 'https://github.com/Loyalsoldier/v2ray-rules-dat/releases/latest/download/geosite.dat',
		suffixes: '.dat (V2Ray Protobuf)',
		linksZh: '<code>http://</code> / <code>https://</code>（≤32 MB，超时 120s）或本地上传（≤16 MB，超过请用远程 URL）',
		linksEn: '<code>http://</code> / <code>https://</code> (≤32 MB, 120s timeout) or local upload (≤16 MB; use remote URL if larger)',
		guideZh: '标准 V2Ray <code>GeoSiteList</code> 二进制 <code>.dat</code> 包；自动剔除路由/TLD 污染类与无点裸词，且保留全部 101 项内置预设与手工归类规则。',
		guideEn: 'Standard V2Ray <code>GeoSiteList</code> binary <code>.dat</code> pack; filters routing/TLD noise and dotless bare words while preserving all 101 built-in presets and manual rules.'
	}
};

function renderFeedGuideHtml(kind) {
	var g = FEED_GUIDE[kind] || FEED_GUIDE.ip;
	var en = zi18n.isEn();
	return '<div class="zora-fd-guide-row">' +
			'<span class="zora-fd-guide-k">' + esc(en ? 'Links' : '支持链接') + '</span>' +
			'<span class="zora-fd-guide-v">' + (en ? g.linksEn : g.linksZh) + '</span>' +
		'</div>' +
		'<div class="zora-fd-guide-row">' +
			'<span class="zora-fd-guide-k">' + esc(en ? 'Suffixes' : '常见后缀') + '</span>' +
			'<span class="zora-fd-guide-v"><code class="mono">' + esc(g.suffixes) + '</code></span>' +
		'</div>' +
		'<div class="zora-fd-guide-row">' +
			'<span class="zora-fd-guide-k">' + esc(en ? 'Syntax & Limits' : '语法与限制') + '</span>' +
			'<span class="zora-fd-guide-v">' + (en ? g.guideEn : g.guideZh) + '</span>' +
		'</div>';
}

function getFeedEmptyChipText(kind) {
	var g = FEED_GUIDE[kind] || FEED_GUIDE.ip;
	return L('未选择文件 (' + g.suffixes + ')', 'No file selected (' + g.suffixes + ')');
}

function getDscpOptions() {
	return [
		{ v: 'ef',   l: L('EF (46) · 最高实时 / 1:11 语音游戏', 'EF (46) · Realtime Voice/Game (1:11)') },
		{ v: 'cs5',  l: L('CS5 (40) · 高优先交互 / 1:11', 'CS5 (40) · High Interactive (1:11)') },
		{ v: 'cs4',  l: L('CS4 (32) · 视频会议流媒体 / 1:12', 'CS4 (32) · Video Conferencing (1:12)') },
		{ v: 'af41', l: L('AF41 (34) · 优先多媒体 / 1:12', 'AF41 (34) · Priority Media (1:12)') },
		{ v: 'cs0',  l: L('CS0 (0) · 默认标准队列 / 1:13', 'CS0 (0) · Best Effort (1:13)') },
		{ v: 'cs2',  l: L('CS2 (16) · 常规业务 / 1:14', 'CS2 (16) · Standard Bulk (1:14)') },
		{ v: 'cs1',  l: L('CS1 (8) · 后台下载低优 / 1:15', 'CS1 (8) · Background / Low (1:15)') }
	];
}

function normGameMode(m) {
	if (m === 'both' || m === 'or') return 'or';
	if (m === 'and' || m === 'small' || m === 'ports') return m;
	return 'or';
}

function gamePortPlaceholder(mode) {
	var m = normGameMode(mode);
	if (m === 'and') return L('!443, !53 或 3074, 27015-27030', '!443, !53 or 3074, 27015-27030');
	if (m === 'small') return L('仅小包模式无需端口', 'Not used in Small Pkts mode');
	return '3074, 27015-27030 | !443, !53 | tcp:7000-7100';
}

function parseGameExprPreview(mode, maxLen, rawExpr) {
	var m = normGameMode(mode);
	var mlStr = String(maxLen == null ? '' : maxLen).trim();
	var ml = 0;
	if (m !== 'ports') {
		if (!/^\d+$/.test(mlStr) || Number(mlStr) > 1500) {
			return { ok: false, error: L('小包阈值需为 0-1500 的整数', 'Threshold must be an integer 0-1500') };
		}
		ml = Number(mlStr);
	}

	var fmtBranch = function(b) {
		var proto = (b.proto || 'udp').toUpperCase();
		var parts = [];
		if (b.lenVal != null) {
			parts.push(proto + ' ' + (b.lenOp || '<') + ' ' + b.lenVal + 'B');
		}
		if (b.posPorts.length) {
			parts.push((parts.length ? '' : (proto + ' ')) + L('端口 ', 'port ') + b.posPorts.join(', '));
		}
		if (b.negPorts.length) {
			parts.push((parts.length ? '' : (proto + ' ')) + L('端口 ≠ ', 'port ≠ ') + b.negPorts.join(', '));
		}
		return parts.length ? parts.join(L(' 且 ', ' AND ')) : proto;
	};

	if (m === 'small') {
		if (ml <= 0) {
			return { ok: true, rules: [], text: L('阈值为 0，不会生成游戏优先规则', 'Threshold is 0; no rules generated') };
		}
		var smRule = { proto: 'udp', lenOp: '<', lenVal: ml, posPorts: [], negPorts: [] };
		return {
			ok: true,
			rules: [smRule],
			text: L('1 条规则：', '1 rule: ') + fmtBranch(smRule)
		};
	}

	var expr = String(rawExpr == null ? '' : rawExpr).trim();
	var parsedBranches = [];
	if (expr) {
		var orNorm = expr.replace(/(^|\s)OR(?=\s|$)/gi, '$1|');
		var rawBranches = orNorm.split('|');
		for (var bi = 0; bi < rawBranches.length; bi++) {
			var brStr = rawBranches[bi].trim();
			if (!brStr) {
				return { ok: false, error: L('OR / | 两侧不能为空', 'Empty branch around | or OR') };
			}
			var andNorm = brStr.replace(/(^|\s)AND(?=\s|$)/gi, '$1&');
			var clauses = andNorm.split('&');
			var br = { proto: null, lenOp: null, lenVal: null, posPorts: [], negPorts: [] };
			for (var ci = 0; ci < clauses.length; ci++) {
				var clStr = clauses[ci].trim();
				if (!clStr) {
					return { ok: false, error: L('AND / & 两侧不能为空', 'Empty predicate around & or AND') };
				}
				var clNorm = clStr
					.replace(/\blen\s*(<=?)\s*(\d+)\b/gi, 'len$1$2')
					.replace(/\b(tcp|udp):\s+(?=!|\d)/gi, '$1:');
				var toks = clNorm.split(/[\s,]+/).filter(Boolean);
				if (!toks.length) {
					return { ok: false, error: L('AND / & 两侧不能为空', 'Empty predicate around & or AND') };
				}
				for (var ti = 0; ti < toks.length; ti++) {
					var tok = toks[ti];
					if (/^len/i.test(tok)) {
						var lm = tok.match(/^len(<=?)(\d+)$/i);
						if (!lm) {
							return { ok: false, error: L('包长语法无效，请使用 len<N 或 len<=N (64-1500): ', 'Invalid length predicate, use len<N or len<=N (64-1500): ') + tok };
						}
						var lv = Number(lm[2]);
						if (lv < 64 || lv > 1500) {
							return { ok: false, error: L('包长上限需在 64-1500 之间: ', 'Length limit must be 64-1500: ') + tok };
						}
						br.lenOp = lm[1];
						br.lenVal = lv;
						continue;
					}
					var neg = false;
					var body = tok;
					var tokProto = null;
					var leadNeg = body.match(/^(!=?)(.+)$/);
					if (leadNeg && /^(?:tcp|udp):/i.test(leadNeg[2])) {
						neg = true;
						body = leadNeg[2];
					}
					var colonIdx = body.indexOf(':');
					if (colonIdx !== -1) {
						var pfx = body.slice(0, colonIdx).toLowerCase();
						if (pfx !== 'tcp' && pfx !== 'udp') {
							return { ok: false, error: L('仅支持 udp: 或 tcp: 协议前缀: ', 'Only udp: or tcp: prefix supported: ') + tok };
						}
						tokProto = pfx;
						body = body.slice(colonIdx + 1);
					}
					if (!neg) {
						if (body.indexOf('!=') === 0) { neg = true; body = body.slice(2); }
						else if (body.indexOf('!') === 0) { neg = true; body = body.slice(1); }
					}
					var pm = body.match(/^(\d{1,5})(?:-(\d{1,5}))?$/);
					if (!pm) {
						return { ok: false, error: L('端口或表达式无效 (1-65535): ', 'Invalid port or expression (1-65535): ') + tok };
					}
					var lo = Number(pm[1]);
					var hi = pm[2] ? Number(pm[2]) : lo;
					if (lo < 1 || hi > 65535 || lo > hi) {
						return { ok: false, error: L('端口范围无效 (1-65535): ', 'Invalid port range (1-65535): ') + tok };
					}
					var effProto = tokProto || br.proto || 'udp';
					if (br.proto && br.proto !== effProto) {
						return { ok: false, error: L('同一 AND 分支不能混用 tcp: 和 udp:，请用 | 或 OR 拆开', 'Cannot mix tcp: and udp: in the same AND branch; split with | or OR') };
					}
					br.proto = effProto;
					var pText = pm[2] ? (lo + '-' + hi) : String(lo);
					if (neg) br.negPorts.push(pText);
					else br.posPorts.push(pText);
				}
			}
			if (!br.proto) br.proto = 'udp';
			parsedBranches.push(br);
		}
	}

	var rules = [];
	if (m === 'and') {
		if (parsedBranches.length) {
			for (var ai = 0; ai < parsedBranches.length; ai++) {
				var ab = parsedBranches[ai];
				if (ab.lenVal == null && ml > 0) {
					ab.lenOp = '<';
					ab.lenVal = ml;
				}
				rules.push(ab);
			}
		} else if (ml > 0) {
			rules.push({ proto: 'udp', lenOp: '<', lenVal: ml, posPorts: [], negPorts: [] });
		}
	} else if (m === 'or') {
		if (ml > 0) {
			rules.push({ proto: 'udp', lenOp: '<', lenVal: ml, posPorts: [], negPorts: [] });
		}
		for (var oi = 0; oi < parsedBranches.length; oi++) rules.push(parsedBranches[oi]);
	} else {
		rules = parsedBranches;
	}

	if (!rules.length) {
		return {
			ok: true,
			rules: [],
			text: m === 'ports'
				? L('尚未填写端口表达式（不会为该设备生成规则）', 'No port expression set (no rules for this device)')
				: L('当前条件为空，不会生成规则', 'Empty conditions; no rules generated')
		};
	}

	var sep = L(' ｜ ', ' | ');
	var desc = rules.map(fmtBranch).join(sep);
	var head = rules.length === 1
		? L('1 条规则：', '1 rule: ')
		: L(rules.length + ' 条规则 (OR)：', rules.length + ' rules (OR): ');
	return { ok: true, rules: rules, text: head + desc };
}

function renderGameGuideHtml() {
	var examples = [
		{ expr: '!443, !53', mode: 'and', note: L('排除 QUIC/DNS', 'Exclude QUIC/DNS') },
		{ expr: 'len<300 & !443, !53 | 3074, 27015-27030', mode: 'ports', note: L('小包排除443 或 指定端口', 'Small !443 OR Ports') },
		{ expr: '3074, 27015-27030 | tcp:7000-7100', mode: 'ports', note: L('UDP + TCP 混合', 'UDP + TCP Mix') }
	];
	return '<div class="zora-game-guide-grid">' +
			'<div class="zora-game-guide-row"><code>&amp;</code><span>/</span><code>AND</code><span class="zora-game-guide-d">' + esc(L('同条规则「且」同时满足', 'Same-rule AND (all must match)')) + '</span></div>' +
			'<div class="zora-game-guide-row"><code>|</code><span>/</span><code>OR</code><span class="zora-game-guide-d">' + esc(L('拆成多条规则「或」任一命中', 'Split into separate OR rules')) + '</span></div>' +
			'<div class="zora-game-guide-row"><code>!</code><span>/</span><code>!=</code><span class="zora-game-guide-d">' + esc(L('排除端口或端口段（如 !443, !53）', 'Exclude port/range (e.g. !443, !53)')) + '</span></div>' +
			'<div class="zora-game-guide-row"><code>tcp:</code><code>udp:</code><code>len&lt;300</code><span class="zora-game-guide-d">' + esc(L('指定协议或包长上限（默认 udp:）', 'Protocol or length cap (default udp:)')) + '</span></div>' +
		'</div>' +
		'<div class="zora-game-ex-row">' +
			'<span class="zora-game-ex-lbl">' + esc(L('示例（点击填入）', 'Examples (click to fill)')) + '</span>' +
			examples.map(function(ex) {
				return '<button type="button" class="zora-game-ex-chip" data-game-ex="' + esc(ex.expr) + '" data-game-ex-mode="' + esc(ex.mode) + '">' +
					'<code class="mono">' + esc(ex.expr) + '</code>' +
					'<span class="zora-game-ex-chip-note">' + esc(ex.note) + '</span>' +
				'</button>';
			}).join('') +
		'</div>';
}

function normalizeSection(raw) {
	var s = String(raw || '').toLowerCase();
	for (var i = 0; i < SECTION_IDS.length; i++) {
		if (SECTION_IDS[i] === s) return s;
	}
	return 'appearance';
}

function cleanGeo(raw) {
	if (!raw) return '';
	var s = String(raw).trim();
	var parts = s.indexOf('|') !== -1 ? s.split('|') : s.split(/\s+/);
	var out = [];
	for (var i = 0; i < parts.length; i++) {
		var t = parts[i].trim();
		if (!t || t === '0' || t === '0.0' || t.toLowerCase() === 'null') continue;
		if (out.length && out[out.length - 1] === t) continue;
		out.push(t);
	}
	return out.slice(0, 3).join(' ');
}

function cleanChannelName(raw) {
	var s = String(zrpc.stripEmoji(raw) || '').trim();
	return s.replace(/[\s,:;，。：；\-–—·\/]+$/, '');
}

function fmtLogTime(ts) {
	var n = Number(ts) || 0;
	if (!n) return '--/-- --:--:--';
	var d = new Date(n > 1e12 ? n : (n * 1000));
	var p = function(x) { return (x < 10 ? '0' : '') + x; };
	return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}

function fmtLogTimeFull(ts) {
	var n = Number(ts) || 0;
	if (!n) return '0000-00-00 00:00:00';
	var d = new Date(n > 1e12 ? n : (n * 1000));
	var p = function(x) { return (x < 10 ? '0' : '') + x; };
	return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}

function normalizeLogLevel(raw) {
	var s = String(raw || 'info').toLowerCase();
	if (s === 'err' || s === 'error' || s === 'crit' || s === 'fatal') return 'error';
	if (s === 'warn' || s === 'warning') return 'warn';
	if (s === 'debug' || s === 'trace') return 'debug';
	return 'info';
}

function hasLogMeta(meta) {
	if (meta == null) return false;
	if (typeof meta === 'string') return meta.trim().length > 0;
	if (Array.isArray(meta)) return meta.length > 0;
	if (typeof meta === 'object') return Object.keys(meta).length > 0;
	return true;
}

function formatLogMeta(meta) {
	if (!hasLogMeta(meta)) return '';
	if (typeof meta === 'string') return meta.trim();
	try { return JSON.stringify(meta, null, 2); } catch (e) { return String(meta); }
}

function formatLogMetaInline(meta) {
	if (!hasLogMeta(meta)) return '';
	if (typeof meta === 'string') return meta.replace(/\s+/g, ' ').trim();
	try { return JSON.stringify(meta); } catch (e) { return String(meta); }
}

function logSourceLabel(src) {
	var k = String(src || 'system').toLowerCase();
	if (k === 'auth') return zi18n.t('logs.src_auth');
	if (k === 'action') return zi18n.t('logs.src_action');
	if (k === 'daemon') return zi18n.t('logs.src_daemon');
	if (k === 'system') return zi18n.t('logs.src_system');
	return src || zi18n.t('logs.src_system');
}

return baseclass.extend({
	SECTIONS: getSections(),
	getSections: getSections,
	normalizeSection: normalizeSection,

	create: function(opts) {
		var self = Object.create(this);
		self.opts = opts || {};
		self.section = normalizeSection(opts && opts.section);
		self.currentVersion = '3.7.0';
		self.cache = {
			devices: [],
			apps: [],
			wgConfigs: {}
		};
		self._ipCatSeq = 0;
		self._updPollTimer = null;
		self._logsPollTimer = null;
		self._logsSearchTimer = null;
		self._logsReqSeq = 0;
		self._logsState = {
			level: 'all',
			source: 'all',
			q: '',
			auto: false,
			debug: false,
			items: [],
			counts: {},
			total: 0,
			limit: 200
		};
		self.wallpaperMeta = null;
		self._wpFetched = false;
		self.rootEl = null;
		self.bodyEl = null;
		self.pillsEl = null;
		return self;
	},

	mount: function(hostEl, initialSection) {
		var self = this;
		this.hostEl = hostEl;
		this.section = normalizeSection(initialSection || this.section);
		if (!this._boundGlobalSync) {
			this._boundGlobalSync = true;
			window.addEventListener('zora:theme-changed', function() {
				if (self.section === 'appearance' && self.bodyEl && self.hostEl && !self.hostEl.hidden)
					self.syncAppearanceSegments();
			});
			window.addEventListener('zora:poll-changed', function() {
				if (self.section === 'appearance' && self.bodyEl && self.hostEl && !self.hostEl.hidden)
					self.syncAppearanceSegments();
			});
			window.addEventListener('zora:wallpaper-changed', function() {
				if (self.section === 'appearance' && self.bodyEl && self.hostEl && !self.hostEl.hidden)
					self.syncAppearanceSegments();
			});
			window.addEventListener('zora:lang-changed', function() {
				if (self.hostEl && !self.hostEl.hidden) {
					self.buildShell();
					self.switchSection(self.section, true);
				}
			});
			window.addEventListener('zora:subview-changed', function(ev) {
				var detail = ev && ev.detail ? ev.detail : {};
				if (detail.sub !== 'settings') self.stopLogsPoll();
			});
		}
		if (!this._verFetched) {
			this._verFetched = true;
			safeCall(callUpdateCheck('0')).then(function(res) {
				if (res && res.current) {
					self.currentVersion = String(res.current);
					var sub = self.byId('zora-settings-sub');
					if (sub) sub.textContent = 'Zora v' + self.currentVersion + ' · OpenWrt';
				}
			});
		}
		this.buildShell();
		this.switchSection(this.section, true);
		return this.rootEl;
	},

	buildShell: function() {
		var self = this;
		this.hostEl.innerHTML = '';

		var backBtn = E('button', {
			'type': 'button',
			'class': 'btn-tactile',
			'id': 'zora-settings-back',
			'click': function() {
				self.stopLogsPoll();
				if (self.opts.onBack) self.opts.onBack();
			}
		});
		backBtn.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/></svg><span>' + esc(L('返回总览', 'Overview')) + '</span>';

		var header = E('header', { 'class': 'zora-settings-header bento-card' }, [
			E('div', { 'class': 'zora-settings-title-row' }, [
				backBtn,
				E('div', { 'class': 'zora-settings-heading' }, [
					E('h1', { 'class': 'zora-settings-title' }, L('Zora 设置', 'Zora Settings')),
					E('p', { 'class': 'zora-settings-sub', 'id': 'zora-settings-sub' }, 'Zora v' + (this.currentVersion || '3.7.0') + ' · OpenWrt')
				])
			]),
			this.pillsEl = E('nav', {
				'class': 'zora-settings-pills',
				'aria-label': L('设置分组', 'Settings sections')
			}, getSections().map(function(sec) {
				return E('button', {
					'type': 'button',
					'class': 'zora-ws-tab' + (sec.id === self.section ? ' is-active' : ''),
					'data-sec-id': sec.id,
					'click': function() { self.switchSection(sec.id); }
				}, sec.label);
			}))
		]);

		this.bodyEl = E('div', { 'class': 'zora-settings-body', 'id': 'zora-settings-body' });
		if (!this.bodyEl._zoraDirtyBound) {
			this.bodyEl._zoraDirtyBound = true;
			var markDirty = function(ev) {
				var t = ev.target;
				if (!t || !t.closest) return;
				var tag = (t.tagName || '').toLowerCase();
				if (tag !== 'input' && tag !== 'select' && tag !== 'textarea') return;
				if (t.type === 'search' || t.type === 'file' || t.id === 'zora-g-ip-filter' || t.id === 'zora-evlog-q' || t.id === 'zora-sig-search' || t.id === 'zora-wp-url-inp') return;
				var sigPanel = t.closest('#zora-sig-add-panel');
				if (sigPanel) {
					var sBtn = document.getElementById('zora-sig-save-btn');
					if (sBtn && !sBtn.disabled) sBtn.classList.add('is-dirty');
					return;
				}
				var card = t.closest('.zora-set-card');
				if (!card) return;
				var saveBtn = card.querySelector('.btn-tactile.is-primary:not([disabled])');
				if (saveBtn) saveBtn.classList.add('is-dirty');
			};
			this.bodyEl.addEventListener('input', markDirty);
			this.bodyEl.addEventListener('change', markDirty);
			this.bodyEl.addEventListener('click', function(ev) {
				var b = ev.target && ev.target.closest && ev.target.closest('.btn-tactile.is-primary.is-dirty');
				if (b) b.classList.remove('is-dirty');
			});
		}
		this.bodyEl.addEventListener('change', function(ev) {
			var inp = ev.target;
			if (!inp || inp.type !== 'checkbox' || !inp.closest) return;
			var pill = inp.closest('.zora-check-pill');
			if (pill) pill.classList.toggle('is-on', !!inp.checked);
		});
		this.rootEl = E('section', { 'class': 'zora-settings-shell' }, [header, this.bodyEl]);
		this.hostEl.appendChild(this.rootEl);
	},

	byId: function(id) {
		return (this.hostEl && this.hostEl.querySelector('[id="' + id + '"]')) || document.getElementById(id);
	},

	stopLogsPoll: function() {
		if (this._logsPollTimer) {
			clearInterval(this._logsPollTimer);
			this._logsPollTimer = null;
		}
		if (this._logsSearchTimer) {
			clearTimeout(this._logsSearchTimer);
			this._logsSearchTimer = null;
		}
	},

	syncLogsPollTimer: function() {
		var self = this;
		if (this._logsPollTimer) {
			clearInterval(this._logsPollTimer);
			this._logsPollTimer = null;
		}
		if (this.section === 'logs' && this._logsState && this._logsState.auto) {
			this._logsPollTimer = setInterval(function() {
				if (self.section !== 'logs' || !self.hostEl || self.hostEl.hidden) {
					self.stopLogsPoll();
					return;
				}
				self.loadLogs(false);
			}, 5000);
		}
	},

	switchSection: function(rawSec, silent) {
		var sec = normalizeSection(rawSec);
		if (this.section === 'system' && sec !== 'system' && this._updPollTimer) {
			clearInterval(this._updPollTimer);
			this._updPollTimer = null;
		}
		if (sec !== 'logs') {
			this.stopLogsPoll();
		}
		this.section = sec;

		if (this.pillsEl) {
			var activeBtn = null;
			this.pillsEl.querySelectorAll('[data-sec-id]').forEach(function(btn) {
				var on = btn.getAttribute('data-sec-id') === sec;
				btn.classList.toggle('is-active', on);
				if (on) activeBtn = btn;
			});
			if (activeBtn && activeBtn.scrollIntoView) {
				activeBtn.scrollIntoView({ block: 'nearest', inline: 'center' });
				if (window.requestAnimationFrame) {
					window.requestAnimationFrame(function() {
						if (activeBtn.scrollIntoView)
							activeBtn.scrollIntoView({ block: 'nearest', inline: 'center' });
					});
				}
			}
		}

		if (!silent && this.opts.onSectionChange)
			this.opts.onSectionChange(sec);

		if (sec === 'appearance') this.renderAppearance();
		else if (sec === 'guard') this.renderGuard();
		else if (sec === 'feeds') this.renderFeeds();
		else if (sec === 'qos') this.renderQos();
		else if (sec === 'wg') this.renderWg();
		else if (sec === 'system') this.renderSystem();
		else if (sec === 'logs') this.renderLogs();

		if (this.bodyEl) {
			triggerTransientAnim(this.bodyEl, 'zora-sec-enter', ['zora-sec-enter'], 260);
		}
	},

	formatWallpaperMeta: function(meta) {
		if (!meta || typeof meta !== 'object') return '';
		var title = String(meta.title || '').trim();
		var copy = String(meta.copyright || '').trim();
		if (title && copy) {
			return copy.indexOf(title) !== -1 ? copy : (title + ' · ' + copy);
		}
		return copy || title;
	},

	/* ======================================================================
	   SECTION 1: APPEARANCE & LAYOUT
	   ====================================================================== */
	syncAppearanceSegments: function() {
		if (!this.bodyEl || this.section !== 'appearance') return;
		var curPref = document.documentElement.getAttribute('data-zora-pref') || 'auto';
		if (curPref !== 'light' && curPref !== 'dark' && curPref !== 'auto') curPref = 'auto';
		var curPoll = zrpc.getPollIntervalSec();
		var curWp = (typeof zrpc.getWallpaperMode === 'function')
			? zrpc.getWallpaperMode()
			: (document.documentElement.getAttribute('data-zora-wallpaper') || 'solid');

		this.bodyEl.querySelectorAll('[data-set-pref]').forEach(function(b) {
			b.classList.toggle('is-active', b.getAttribute('data-set-pref') === curPref);
		});
		this.bodyEl.querySelectorAll('[data-set-wallpaper]').forEach(function(b) {
			b.classList.toggle('is-active', b.getAttribute('data-set-wallpaper') === curWp);
		});
		var bingRow = this.byId('zora-set-wp-bing-bar');
		if (bingRow) bingRow.hidden = (curWp !== 'bing');
		var customPanel = this.byId('zora-set-wp-custom-panel');
		if (customPanel) customPanel.hidden = (curWp !== 'custom');
		this.bodyEl.querySelectorAll('[data-set-poll]').forEach(function(b) {
			b.classList.toggle('is-active', Number(b.getAttribute('data-set-poll')) === curPoll);
		});
	},

	renderAppearance: function() {
		var self = this;
		var curPref = document.documentElement.getAttribute('data-zora-pref') || 'auto';
		if (curPref !== 'light' && curPref !== 'dark' && curPref !== 'auto') curPref = 'auto';
		var curPoll = zrpc.getPollIntervalSec();
		var curLangPref = (typeof zi18n.getLangPref === 'function') ? zi18n.getLangPref() : zi18n.getLang();
		var curWp = (typeof zrpc.getWallpaperMode === 'function')
			? zrpc.getWallpaperMode()
			: (document.documentElement.getAttribute('data-zora-wallpaper') || 'solid');
		var wpCaption = this.formatWallpaperMeta(this.wallpaperMeta);

		this.bodyEl.innerHTML =
			'<div class="zora-settings-grid">' +
				'<article class="bento-card zora-set-card">' +
					'<div class="card-head"><div><h2 class="card-title">' + esc(L('外观与语言', 'Appearance')) + '</h2><p class="zora-card-desc">' + esc(L('界面主题、全局背景壁纸、显示语言与数据轮询频率', 'Theme mode, background wallpaper, display language, and polling interval')) + '</p></div></div>' +
					'<div class="zora-set-stack">' +
						'<div>' +
							'<div class="zora-field-label">' + esc(L('主题模式', 'Theme Mode')) + '</div>' +
							'<div class="seg-control">' +
								'<button type="button" class="seg-btn ' + (curPref === 'light' ? 'is-active' : '') + '" data-set-pref="light">' + esc(L('浅色', 'Light')) + '</button>' +
								'<button type="button" class="seg-btn ' + (curPref === 'dark' ? 'is-active' : '') + '" data-set-pref="dark">' + esc(L('深色', 'Dark')) + '</button>' +
								'<button type="button" class="seg-btn ' + (curPref === 'auto' ? 'is-active' : '') + '" data-set-pref="auto">' + esc(L('自动', 'Auto')) + '</button>' +
							'</div>' +
						'</div>' +
						'<div>' +
							'<div class="zora-field-label">' + esc(zi18n.t('wallpaper.label')) + '</div>' +
							'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
								'<div class="seg-control">' +
									'<button type="button" class="seg-btn ' + (curWp === 'solid' ? 'is-active' : '') + '" data-set-wallpaper="solid">' + esc(zi18n.t('wallpaper.solid')) + '</button>' +
									'<button type="button" class="seg-btn ' + (curWp === 'bing' ? 'is-active' : '') + '" data-set-wallpaper="bing">' + esc(zi18n.t('wallpaper.bing')) + '</button>' +
									'<button type="button" class="seg-btn ' + (curWp === 'custom' ? 'is-active' : '') + '" data-set-wallpaper="custom">' + esc(zi18n.t('wallpaper.custom')) + '</button>' +
								'</div>' +
								'<span id="zora-set-wp-bing-bar"' + (curWp === 'bing' ? '' : ' hidden') + '>' +
									'<button type="button" class="btn-ghost is-sm" id="zora-set-wp-refresh">' + esc(zi18n.t('wallpaper.refresh')) + '</button>' +
								'</span>' +
							'</div>' +
							'<div class="zora-field-hint">' + esc(L('默认使用纯净柔和画布；切换必应每日或自定义图片将作为全局毛玻璃背景（含登录页与管理页）。', 'Defaults to a clean ambient canvas; Bing Daily or Custom applies globally behind Liquid Glass panels.')) + '</div>' +
							'<div class="zora-field-hint" id="zora-set-wp-meta"' + (curWp === 'bing' && wpCaption ? '' : ' hidden') + '>' + esc(wpCaption) + '</div>' +
							'<div class="zora-wp-custom-panel" id="zora-set-wp-custom-panel"' + (curWp === 'custom' ? '' : ' hidden') + '>' +
								'<div class="zora-wp-custom-row">' +
									'<div class="zora-wp-thumb" id="zora-wp-thumb" hidden></div>' +
									'<input type="file" id="zora-wp-file" accept="image/jpeg,image/png,image/webp" hidden>' +
									'<button type="button" class="btn-tactile is-sm" id="zora-wp-upload-btn">' + esc(zi18n.t('wallpaper.upload')) + '</button>' +
									'<button type="button" class="btn-ghost is-sm is-danger-txt" id="zora-wp-clear-btn">' + esc(zi18n.t('wallpaper.clear')) + '</button>' +
									'<span class="zora-muted-note" id="zora-wp-custom-status"></span>' +
								'</div>' +
								'<div class="zora-wp-url-row">' +
									'<input type="text" class="zora-input" id="zora-wp-url-inp" value="' + esc(typeof zrpc.getCustomWallpaperUrl === 'function' ? zrpc.getCustomWallpaperUrl() : '') + '" placeholder="' + esc(zi18n.t('wallpaper.url_placeholder')) + '" autocomplete="off" spellcheck="false">' +
									'<button type="button" class="btn-ghost is-sm" id="zora-wp-url-apply">' + esc(zi18n.t('wallpaper.url_apply')) + '</button>' +
								'</div>' +
							'</div>' +
						'</div>' +
						'<div>' +
							'<div class="zora-field-label">' + esc(L('界面语言', 'Language')) + '</div>' +
							'<div class="seg-control">' +
								'<button type="button" class="seg-btn ' + (curLangPref === 'auto' ? 'is-active' : '') + '" data-set-lang="auto">' + esc(L('跟随系统', 'Auto')) + '</button>' +
								'<button type="button" class="seg-btn ' + (curLangPref === 'zh' ? 'is-active' : '') + '" data-set-lang="zh">中文</button>' +
								'<button type="button" class="seg-btn ' + (curLangPref === 'en' ? 'is-active' : '') + '" data-set-lang="en">English</button>' +
							'</div>' +
						'</div>' +
						'<div>' +
							'<div class="zora-field-label">' + esc(L('轮询间隔', 'Poll Interval')) + '</div>' +
							'<div class="seg-control">' +
								[1, 2, 5].map(function(sec) {
									var lbl = L(sec + ' 秒' + (sec === 2 ? ' (默认)' : ''), sec + 's' + (sec === 2 ? ' (Default)' : ''));
									return '<button type="button" class="seg-btn ' + (curPoll === sec ? 'is-active' : '') + '" data-set-poll="' + sec + '">' + esc(lbl) + '</button>';
								}).join('') +
							'</div>' +
							'<div class="zora-field-hint">' + esc(L('进入设置时自动暂停仪表盘轮询，返回总览后按此频率恢复。', 'Dashboard polling pauses while editing settings and resumes on return.')) + '</div>' +
						'</div>' +
					'</div>' +
				'</article>' +
				'<article class="bento-card zora-set-card">' +
					'<div class="card-head"><div><h2 class="card-title">' + esc(L('布局与回退', 'Layout')) + '</h2></div></div>' +
					'<div class="zora-set-stack">' +
						'<div class="switch-row">' +
							'<div class="switch-info"><span class="switch-title">' + esc(L('编排仪表盘', 'Edit Dashboard')) + '</span><span class="switch-desc">' + esc(L('进入编辑模式，拖拽调整卡片位置、宽高与显隐', 'Enter edit mode to reorder, resize, or toggle cards')) + '</span></div>' +
							'<button type="button" class="btn-tactile" id="zora-set-edit-bento">' + esc(L('编排布局', 'Edit Layout')) + '</button>' +
						'</div>' +
						'<div class="switch-row">' +
							'<div class="switch-info"><span class="switch-title">' + esc(L('默认网格', 'Default Layout')) + '</span><span class="switch-desc">' + esc(L('重置所有卡片宽度、高度与显隐状态为默认 12 列排布', 'Reset all card sizes, order, and visibility to 12-column defaults')) + '</span></div>' +
							'<button type="button" class="btn-tactile" id="zora-set-reset-bento">' + esc(L('恢复默认', 'Reset Layout')) + '</button>' +
						'</div>' +
						'<div class="switch-row">' +
							'<div class="switch-info"><span class="switch-title">' + esc(L('主题回退', 'Theme Fallback')) + '</span><span class="switch-desc">' + esc(L('通过 UCI 切换至官方 Bootstrap 主题，不触碰 fw4 / dnsmasq', 'Switch to OpenWrt Bootstrap via UCI without touching fw4 / dnsmasq')) + '</span></div>' +
							'<button type="button" class="btn-tactile is-danger-soft" id="zora-set-escape-bootstrap">' + esc(L('切换至 Bootstrap', 'Bootstrap Fallback')) + '</button>' +
						'</div>' +
						'<div class="switch-row">' +
							'<div class="switch-info"><span class="switch-title">' + esc(L('系统语言与主题', 'System Theme Settings')) + '</span><span class="switch-desc">' + esc(L('前往 OpenWrt 原生系统语言与主题管理页面', 'Open native OpenWrt language and theme settings')) + '</span></div>' +
							'<a class="btn-tactile" href="' + window.L.url('admin/system/system') + '" style="display:inline-flex;align-items:center;gap:5px;text-decoration:none;flex-shrink:0;">' + esc(L('系统主题设置', 'System Theme Settings')) + ' <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17 17 7M7 7h10v10"/></svg></a>' +
						'</div>' +
					'</div>' +
				'</article>' +
			'</div>';

		var setSegActive = function(btn) {
			var ctrl = btn && btn.closest ? btn.closest('.seg-control') : null;
			if (!ctrl) return;
			ctrl.querySelectorAll(':scope > .seg-btn').forEach(function(b) {
				b.classList.toggle('is-active', b === btn);
			});
		};

		this.bodyEl.querySelectorAll('[data-set-pref]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var p = btn.getAttribute('data-set-pref');
				setSegActive(btn);
				if (window.ZoraShell && window.ZoraShell.setThemePref) {
					window.ZoraShell.setThemePref(p);
				} else {
					var resolved = (p === 'auto')
						? (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
						: p;
					document.documentElement.setAttribute('data-zora-pref', p);
					document.documentElement.setAttribute('data-zora-mode', resolved);
					document.documentElement.setAttribute('data-darkmode', resolved === 'dark' ? 'true' : 'false');
					try {
						localStorage.setItem('zora_theme_pref', p);
						localStorage.setItem('zora_mode', p);
					} catch (e) {}
				}
			});
		});

		var syncCustomWpPreview = function() {
			var thumb = self.byId('zora-wp-thumb');
			var stat = self.byId('zora-wp-custom-status');
			var extUrl = (typeof zrpc.getCustomWallpaperUrl === 'function') ? zrpc.getCustomWallpaperUrl() : '';
			var uploadedUrl = (self.wallpaperMeta && self.wallpaperMeta.custom_ready && self.wallpaperMeta.custom_url) ? self.wallpaperMeta.custom_url : '';
			var activeUrl = extUrl || uploadedUrl;
			if (thumb) {
				if (activeUrl) {
					thumb.style.backgroundImage = "url('" + activeUrl + "')";
					thumb.hidden = false;
				} else {
					thumb.style.backgroundImage = '';
					thumb.hidden = true;
				}
			}
			if (stat) {
				if (extUrl) {
					stat.textContent = L('使用自定义链接', 'Using custom URL');
				} else if (uploadedUrl) {
					var sz = self.wallpaperMeta && self.wallpaperMeta.custom_size ? (' (' + fmtBytes(self.wallpaperMeta.custom_size) + ')') : '';
					stat.textContent = L('已上传本地图片' + sz, 'Uploaded image' + sz);
				} else {
					stat.textContent = L('尚未设置图片，请上传或填写链接', 'No image set yet');
				}
			}
		};

		this.bodyEl.querySelectorAll('[data-set-wallpaper]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var mode = btn.getAttribute('data-set-wallpaper');
				setSegActive(btn);
				if (typeof zrpc.setWallpaperMode === 'function') {
					zrpc.setWallpaperMode(mode);
				} else {
					var m = (mode === 'bing' || mode === 'custom' || mode === 'solid') ? mode : 'solid';
					try { localStorage.setItem('zora_wallpaper', m); } catch (e) {}
					document.documentElement.setAttribute('data-zora-wallpaper', m);
					window.dispatchEvent(new CustomEvent('zora:wallpaper-changed', { detail: { wallpaper: m } }));
				}
				var bingRow = self.byId('zora-set-wp-bing-bar');
				if (bingRow) bingRow.hidden = (mode !== 'bing');
				var metaEl = self.byId('zora-set-wp-meta');
				if (metaEl) metaEl.hidden = (mode !== 'bing' || !metaEl.textContent);
				var customPanel = self.byId('zora-set-wp-custom-panel');
				if (customPanel) customPanel.hidden = (mode !== 'custom');
				if (mode === 'custom') syncCustomWpPreview();
				if (mode === 'bing' && (!self.wallpaperMeta || !self.wallpaperMeta.ready) && typeof zrpc.callWallpaperRefresh === 'function') {
					zrpc.callWallpaperRefresh('0').then(function(res) {
						if (res && res.ready && res.url) {
							self.wallpaperMeta = Object.assign({}, self.wallpaperMeta || {}, res);
							document.documentElement.style.setProperty('--zora-bing-url', "url('" + res.url + "')");
							document.documentElement.style.setProperty('--zora-wallpaper-url', "url('" + res.url + "')");
							if (metaEl) {
								var cap = self.formatWallpaperMeta(res);
								metaEl.textContent = cap;
								metaEl.hidden = !cap;
							}
						}
					}).catch(function() {});
				}
			});
		});

		var wpRefreshBtn = this.byId('zora-set-wp-refresh');
		if (wpRefreshBtn) {
			wpRefreshBtn.addEventListener('click', function() {
				if (typeof zrpc.callWallpaperRefresh !== 'function') return;
				wpRefreshBtn.disabled = true;
				wpRefreshBtn.textContent = zi18n.t('common.loading');
				zrpc.callWallpaperRefresh('1').then(function(res) {
					wpRefreshBtn.disabled = false;
					wpRefreshBtn.textContent = zi18n.t('wallpaper.refresh');
					if (res && res.ready && res.url) {
						self.wallpaperMeta = Object.assign({}, self.wallpaperMeta || {}, res);
						var sep = res.url.indexOf('?') !== -1 ? '&' : '?';
						var bustUrl = res.url + sep + 't=' + Date.now();
						document.documentElement.style.setProperty('--zora-bing-url', "url('" + bustUrl + "')");
						document.documentElement.style.setProperty('--zora-wallpaper-url', "url('" + bustUrl + "')");
						var metaEl = self.byId('zora-set-wp-meta');
						var cap = self.formatWallpaperMeta(res);
						if (metaEl) {
							metaEl.textContent = cap;
							metaEl.hidden = !cap;
						}
					}
					toast(zi18n.t('wallpaper.updated'), 'ok');
				}).catch(function(err) {
					wpRefreshBtn.disabled = false;
					wpRefreshBtn.textContent = zi18n.t('wallpaper.refresh');
					toast((err && err.message) ? (zi18n.t('wallpaper.failed') + ': ' + err.message) : zi18n.t('wallpaper.failed'), 'danger');
				});
			});
		}

		var wpFileInp = this.byId('zora-wp-file');
		var wpUploadBtn = this.byId('zora-wp-upload-btn');
		var wpClearBtn = this.byId('zora-wp-clear-btn');
		var wpUrlInp = this.byId('zora-wp-url-inp');
		var wpUrlApply = this.byId('zora-wp-url-apply');

		var resizeImageToJpegBase64 = function(file) {
			return new Promise(function(resolve, reject) {
				var reader = new FileReader();
				reader.onerror = function() { reject(new Error('read failed')); };
				reader.onload = function() {
					var img = new Image();
					img.onerror = function() { reject(new Error('invalid image')); };
					img.onload = function() {
						var maxDim = 2560;
						var w = img.naturalWidth || img.width || 1920;
						var h = img.naturalHeight || img.height || 1080;
						if (w > maxDim || h > maxDim) {
							var ratio = Math.min(maxDim / w, maxDim / h);
							w = Math.max(1, Math.round(w * ratio));
							h = Math.max(1, Math.round(h * ratio));
						}
						var canvas = document.createElement('canvas');
						canvas.width = w;
						canvas.height = h;
						var ctx = canvas.getContext('2d');
						ctx.drawImage(img, 0, 0, w, h);
						var q = 0.86;
						var dataUrl = canvas.toDataURL('image/jpeg', q);
						if (dataUrl.length > 2200000) dataUrl = canvas.toDataURL('image/jpeg', 0.72);
						var comma = dataUrl.indexOf(',');
						resolve(comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl);
					};
					img.src = reader.result;
				};
				reader.readAsDataURL(file);
			});
		};

		if (wpUploadBtn && wpFileInp) {
			wpUploadBtn.addEventListener('click', function() { wpFileInp.click(); });
			wpFileInp.addEventListener('change', function() {
				var file = wpFileInp.files && wpFileInp.files[0];
				wpFileInp.value = '';
				if (!file) return;
				if (!/^image\/(jpeg|png|webp)$/i.test(file.type || '') && !/\.(jpe?g|png|webp)$/i.test(file.name || '')) {
					toast(L('仅支持 JPG / PNG / WebP 图片', 'Only JPG / PNG / WebP images are supported'), 'warn');
					return;
				}
				wpUploadBtn.disabled = true;
				wpUploadBtn.textContent = zi18n.t('wallpaper.uploading');
				resizeImageToJpegBase64(file).then(function(b64) {
					return zrpc.uploadCustomWallpaper(b64);
				}).then(function(res) {
					if (res && res.custom_ready && res.custom_url) {
						self.wallpaperMeta = Object.assign({}, self.wallpaperMeta || {}, {
							custom_ready: true,
							custom_url: res.custom_url,
							custom_size: res.custom_size || 0
						});
						if (typeof zrpc.setCustomWallpaperUrl === 'function') zrpc.setCustomWallpaperUrl('');
						if (wpUrlInp) wpUrlInp.value = '';
						document.documentElement.style.setProperty('--zora-custom-wallpaper-url', "url('" + res.custom_url + "')");
						if (typeof zrpc.setWallpaperMode === 'function') zrpc.setWallpaperMode('custom');
						syncCustomWpPreview();
					}
					toast(zi18n.t('wallpaper.uploaded'), 'ok');
				}).catch(function(err) {
					toast((err && err.message) ? (zi18n.t('wallpaper.upload_failed') + ': ' + err.message) : zi18n.t('wallpaper.upload_failed'), 'danger');
				}).finally(function() {
					wpUploadBtn.disabled = false;
					wpUploadBtn.textContent = zi18n.t('wallpaper.upload');
				});
			});
		}

		if (wpUrlApply && wpUrlInp) {
			wpUrlApply.addEventListener('click', function() {
				var u = (wpUrlInp.value || '').trim();
				if (!u || (typeof zrpc.isSafeWallpaperUrl === 'function' && !zrpc.isSafeWallpaperUrl(u))) {
					toast(zi18n.t('wallpaper.url_invalid'), 'warn');
					return;
				}
				if (typeof zrpc.setCustomWallpaperUrl === 'function') zrpc.setCustomWallpaperUrl(u);
				if (typeof zrpc.setWallpaperMode === 'function') zrpc.setWallpaperMode('custom');
				syncCustomWpPreview();
				toast(zi18n.t('wallpaper.url_applied'), 'ok');
			});
		}

		if (wpClearBtn) {
			wpClearBtn.addEventListener('click', function() {
				wpClearBtn.disabled = true;
				if (typeof zrpc.setCustomWallpaperUrl === 'function') zrpc.setCustomWallpaperUrl('');
				if (wpUrlInp) wpUrlInp.value = '';
				var p = (typeof zrpc.callWallpaperUpload === 'function')
					? zrpc.callWallpaperUpload('clear', '', 0).catch(function() {})
					: Promise.resolve();
				p.then(function() {
					if (self.wallpaperMeta) {
						self.wallpaperMeta.custom_ready = false;
						self.wallpaperMeta.custom_url = '';
						self.wallpaperMeta.custom_size = 0;
					}
					document.documentElement.style.removeProperty('--zora-custom-wallpaper-url');
					syncCustomWpPreview();
					toast(zi18n.t('wallpaper.cleared'), 'ok');
				}).finally(function() {
					wpClearBtn.disabled = false;
				});
			});
		}

		syncCustomWpPreview();

		if (!this._wpFetched && typeof zrpc.callWallpaperGet === 'function') {
			this._wpFetched = true;
			safeCall(zrpc.callWallpaperGet()).then(function(res) {
				if (!res || typeof res !== 'object') return;
				self.wallpaperMeta = res;
				if (res.ready && res.url) {
					document.documentElement.style.setProperty('--zora-bing-url', "url('" + res.url + "')");
					document.documentElement.style.setProperty('--zora-wallpaper-url', "url('" + res.url + "')");
				}
				if (res.custom_ready && res.custom_url && !(typeof zrpc.getCustomWallpaperUrl === 'function' && zrpc.getCustomWallpaperUrl())) {
					document.documentElement.style.setProperty('--zora-custom-wallpaper-url', "url('" + res.custom_url + "')");
				}
				if (self.section === 'appearance' && self.bodyEl) {
					var metaEl = self.byId('zora-set-wp-meta');
					var cap = self.formatWallpaperMeta(res);
					if (metaEl) {
						metaEl.textContent = cap;
						metaEl.hidden = (!cap || (typeof zrpc.getWallpaperMode === 'function' && zrpc.getWallpaperMode() !== 'bing'));
					}
					syncCustomWpPreview();
				}
			});
		}

		this.bodyEl.querySelectorAll('[data-set-lang]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var pref = btn.getAttribute('data-set-lang');
				var cur = (typeof zi18n.getLangPref === 'function') ? zi18n.getLangPref() : zi18n.getLang();
				if (pref === cur) return;
				if (typeof zrpc.setLang === 'function') {
					Promise.resolve(zrpc.setLang(pref)).catch(function() {});
				} else {
					zi18n.setLang(pref);
					if (typeof zrpc.syncRemotePrefs === 'function')
						zrpc.syncRemotePrefs({ lang: pref });
				}
				if (pref === 'auto') {
					toast(L('界面语言已设为跟随系统', 'Language set to Auto (System)'), 'ok');
				} else {
					toast(pref === 'en' ? 'Language switched to English' : '已切换为中文', 'ok');
				}
			});
		});

		this.bodyEl.querySelectorAll('[data-set-poll]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var sec = zrpc.setPollIntervalSec(Number(btn.getAttribute('data-set-poll')));
				setSegActive(btn);
				if (self.opts.onPollChange) self.opts.onPollChange(sec);
				toast(L('已将实时刷新频率设为 ' + sec + ' 秒', 'Poll interval set to ' + sec + 's'), 'ok');
			});
		});

		var editBtn = this.byId('zora-set-edit-bento');
		if (editBtn) {
			editBtn.addEventListener('click', function() {
				window.dispatchEvent(new CustomEvent('zora:toggle-bento-edit'));
			});
		}

		var resetBtn = this.byId('zora-set-reset-bento');
		if (resetBtn) {
			resetBtn.addEventListener('click', function() {
				if (self.opts.onResetBento) self.opts.onResetBento();
				else zrpc.resetBentoLayout();
				toast(L('已恢复默认 12 列网格布局', 'Default 12-column layout restored'), 'ok');
			});
		}

		var escBtn = this.byId('zora-set-escape-bootstrap');
		if (escBtn) {
			escBtn.addEventListener('click', function() {
				escBtn.disabled = true;
				toast(L('正在通过 UCI 切换至 Bootstrap...', 'Switching theme to Bootstrap via UCI...'));
				uci.load('luci').then(function() {
					uci.set('luci', 'main', 'mediaurlbase', '/luci-static/bootstrap');
					return uci.save();
				}).then(function() {
					return uci.apply();
				}).then(function() {
					window.location.reload();
				}).catch(function(err) {
					escBtn.disabled = false;
					toast(L('切换失败: ', 'Switch failed: ') + (err && err.message ? err.message : ''), 'danger');
				});
			});
		}
	},

	/* ======================================================================
	   SECTION 2: GUARD (AUTO-BAN, TRUSTED PROXIES, IP BLACKLIST, DOMAINS, SCHED)
	   ====================================================================== */
	renderGuard: function() {
		var self = this;
		this.guardIpCat = this.guardIpCat || '';
		this.guardDomQuery = this.guardDomQuery || '';
		this.bodyEl.innerHTML = '<div class="bento-card" style="padding:28px;display:grid;place-items:center;"><div class="spinning">' + esc(L('正在加载安全策略与内核规则…', 'Loading security policy and kernel rules...')) + '</div></div>';

		Promise.all([
			safeCall(zrpc.callAutoGet()),
			safeCall(zrpc.callProxyList()),
			safeCall(zrpc.callIpList('500', this.guardIpCat)),
			safeCall(zrpc.callDomainList(this.guardDomQuery || '')),
			safeCall(zrpc.callSchedList()),
			safeCall(zrpc.callList('0')),
			safeCall(zrpc.callKnownList()),
			safeCall(zrpc.callAdguardStatus ? zrpc.callAdguardStatus() : Promise.resolve({}))
		]).then(function(res) {
			if (self.section !== 'guard') return;
			self.guardData = {
				auto: res[0] || {},
				proxies: (res[1] && res[1].proxies) || [],
				ipsRes: res[2] || {},
				domainsRes: res[3] || {},
				scheds: (res[4] && res[4].rules) || [],
				devices: (res[5] && res[5].devices) || [],
				knownRes: res[6] || {},
				adguard: res[7] || {}
			};
			self.cache.devices = self.guardData.devices;
			self.paintGuard();
		});
	},

	paintGuard: function() {
		var self = this;
		var g = this.guardData || {};
		var a = g.auto || {};
		var proxies = g.proxies || [];
		var ips = (g.ipsRes && g.ipsRes.ips) || [];
		var ipTotal = (g.ipsRes && g.ipsRes.count) || ips.length;
		var domRes = g.domainsRes || {};
		var domains = domRes.items || domRes.domains || [];
		var domAllow = domRes.allow || [];
		var scheds = g.scheds || [];
		var devs = g.devices || [];
		var knownRes = g.knownRes || {};

		var blockedDevs = devs.filter(function(d) { return !!d.blocked; }).sort(function(x, y) {
			return String(x.host || x.mac || '').localeCompare(String(y.host || y.mac || ''));
		});
		var pendingMap = {};
		var pendingDevs = [];
		(knownRes.pending || []).forEach(function(p) {
			if (!p || !p.mac) return;
			var k = String(p.mac).toLowerCase();
			if (!pendingMap[k]) {
				pendingMap[k] = true;
				pendingDevs.push(p);
			}
		});
		devs.forEach(function(d) {
			if (!d || !d.is_new || !d.mac) return;
			var k = String(d.mac).toLowerCase();
			if (!pendingMap[k]) {
				pendingMap[k] = true;
				pendingDevs.push(d);
			}
		});

		var ipCats = [
			{ k: '',       l: L('全部', 'All') },
			{ k: 'manual', l: L('手动', 'Manual') },
			{ k: 'auto',   l: L('自动', 'Auto') },
			{ k: 'feed',   l: L('订阅', 'Feed') }
		];

		var dayZh = ['日', '一', '二', '三', '四', '五', '六'];
		var dayEn = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

		var closeSvg = '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';

		this.bodyEl.innerHTML =
			'<div class="zora-settings-grid">' +
				/* Left Column Stack: Login Guard, Domain Block, Client Access */
				'<div class="zora-settings-stack">' +
					/* Card 1: Login Guard + Trusted Reverse Proxy */
					'<article class="bento-card zora-set-card">' +
						'<div class="card-head">' +
							'<div><h2 class="card-title">' + esc(L('登录防护', 'Login Guard')) + '</h2><p class="zora-card-desc">' + esc(L('实时检测 SSH 与 LuCI 登录失败，自动写入 inet zora_block', 'Detect SSH and LuCI login failures and auto-ban into inet zora_block')) + '</p></div>' +
							'<button type="button" class="zora-switch" id="zora-g-auto-sw" role="switch" aria-checked="' + String(!!a.enabled) + '"></button>' +
						'</div>' +
						'<div class="zora-set-stack">' +
							'<div class="zora-chip-toggles">' +
								'<label class="zora-check-pill' + (a.ssh_password !== false ? ' is-on' : '') + '"><input type="checkbox" id="zora-g-ssh-pw" ' + (a.ssh_password !== false ? 'checked' : '') + '><span>' + esc(L('SSH 密码错误', 'SSH Bad Password')) + '</span></label>' +
								'<label class="zora-check-pill' + (a.ssh_user !== false ? ' is-on' : '') + '"><input type="checkbox" id="zora-g-ssh-usr" ' + (a.ssh_user !== false ? 'checked' : '') + '><span>' + esc(L('SSH 无效用户', 'SSH Invalid User')) + '</span></label>' +
								'<label class="zora-check-pill' + (a.web_auth !== false ? ' is-on' : '') + '"><input type="checkbox" id="zora-g-web" ' + (a.web_auth !== false ? 'checked' : '') + '><span>' + esc(L('LuCI 登录失败', 'LuCI Auth Failure')) + '</span></label>' +
							'</div>' +
							'<div class="zora-form-grid-3">' +
								'<label class="zora-field"><span>' + esc(L('失败阈值 (次)', 'Threshold')) + '</span><input type="number" class="zora-input" id="zora-g-thr" min="1" max="100" value="' + esc(a.threshold || 5) + '"></label>' +
								'<label class="zora-field"><span>' + esc(L('时间窗口 (秒)', 'Window (s)')) + '</span><input type="number" class="zora-input" id="zora-g-win" min="60" max="86400" value="' + esc(a.window || 600) + '"></label>' +
								'<label class="zora-field"><span>' + esc(L('封禁时长 (秒, 0=不限)', 'Ban TTL (s, 0=Unlimited)')) + '</span><input type="number" class="zora-input" id="zora-g-ttl" min="0" max="2592000" value="' + esc(a.ttl === 0 ? 0 : (a.ttl || 86400)) + '"></label>' +
							'</div>' +
							'<div class="zora-btn-row">' +
								'<button type="button" class="btn-tactile is-primary" id="zora-g-auto-save">' + esc(L('保存策略', 'Save Policy')) + '</button>' +
								'<button type="button" class="btn-tactile" id="zora-g-scan">' + esc(L('立即扫描', 'Scan Logs')) + '</button>' +
							'</div>' +
							'<div class="zora-divider"></div>' +
							'<div>' +
								'<div class="zora-field-label">' + esc(L('信任反向代理 (永不封禁，并透传真实 IP)', 'Trusted Reverse Proxies (never banned, real IP forwarded)')) + '</div>' +
								'<div class="zora-chip-list" id="zora-g-proxies">' +
									(proxies.length ? proxies.map(function(p) {
										return '<span class="zora-chip mono">' + esc(p.ip) + '<button type="button" class="zora-chip-x" data-del-proxy="' + esc(p.ip) + '" title="' + esc(L('移除', 'Remove')) + '" aria-label="' + esc(L('移除', 'Remove')) + '">' + closeSvg + '</button></span>';
									}).join('') : '<span class="zora-muted-note">' + esc(L('尚未配置信任代理', 'No trusted proxies configured')) + '</span>') +
								'</div>' +
								'<div class="zora-inline-form" style="margin-top:8px;">' +
									'<input type="text" class="zora-input mono" id="zora-g-proxy-ip" placeholder="' + esc(L('反代 IP，如 192.168.1.5', 'Proxy IP, e.g. 192.168.1.5')) + '">' +
									'<button type="button" class="btn-tactile" id="zora-g-proxy-add">+ ' + esc(L('添加代理', 'Add Proxy')) + '</button>' +
								'</div>' +
							'</div>' +
						'</div>' +
					'</article>' +

					/* Card 3: AdGuard-style DNS Protection (dnsmasq servers-file + addnhosts) */
					'<article class="bento-card zora-set-card">' +
						(function() {
							var ag = g.adguard || {};
							var topo = ag.topology || {};
							var featOff = (ag.feature_enabled === false);
							var featOffAttr = featOff
								? ' disabled title="' + esc(L('请先在「系统 → 功能模块」中启用 DNS 广告防护', 'Enable DNS AdBlock in System → Modules first')) + '"'
								: '';
							var topoBadge = '';
							if (featOff) {
								topoBadge = '<span class="badge-pill">' + esc(L('模块已停用', 'Module off')) + '</span>';
							} else if (topo.hijacked) {
								topoBadge = '<span class="badge-pill is-danger" title="' + esc(topo.note || '') + '">' + esc(L('检测到外部 DNS 劫持', 'External DNS Hijack')) + '</span>';
							} else if (topo.mode === 'honk_behind_dnsmasq') {
								topoBadge = '<span class="badge-pill is-ok" title="' + esc(topo.note || '') + '">' + esc(L('dnsmasq 前置 → Honk', 'dnsmasq → Honk')) + '</span>';
							}
							var ruleModeLbl = topo.rule_mode === 'suffix'
								? L('泛子域拦截', 'Subdomain block')
								: L('精确匹配', 'Exact only');
							var activeCount = Number(ag.count != null ? ag.count : (domRes.count != null ? domRes.count : domains.length)) || 0;
							var maxDom = Number(ag.max_domains || domRes.max_domains || 0);
							var quotaText = maxDom > 0 ? (fmtNum(activeCount) + ' / ' + fmtNum(maxDom)) : fmtNum(activeCount);
							var quotaBadge = maxDom > 0
								? '<span class="badge-pill mono tabular" title="' + esc(L('规则容量配额（随设备内存自适应）', 'Adaptive domain rule quota')) + '">' + esc(quotaText) + '</span>'
								: '';
							var isPaused = !!ag.paused;
							var pauseDesc = featOff
								? L('模块已在「系统 → 功能模块」中停用（当前规则未生效，' + fmtNum(activeCount) + ' 条保留）', 'Module disabled in System → Modules (' + fmtNum(activeCount) + ' stored, inactive)')
								: (isPaused
									? L('临时暂停至 ' + fmtTime(ag.paused_until) + ' · 到期自动恢复', 'Paused until ' + fmtTime(ag.paused_until))
									: (domRes.enabled !== false
										? L(ruleModeLbl + ' · 已生效 ' + quotaText + ' 条（手动 ' + fmtNum(ag.manual_count || 0) + ' / 订阅 ' + fmtNum(ag.feed_count || 0) + '）', ruleModeLbl + ' · ' + quotaText + ' active (' + fmtNum(ag.manual_count || 0) + ' manual / ' + fmtNum(ag.feed_count || 0) + ' feeds)')
										: L('已关闭 (' + quotaText + ' 条保留)', 'Disabled (' + quotaText + ' stored)')));
							var snoozeBtns = [
								{ s: 300, l: L('5 分钟', '5m') },
								{ s: 900, l: L('15 分钟', '15m') },
								{ s: 1800, l: L('30 分钟', '30m') },
								{ s: 7200, l: L('2 小时', '2h') }
							].map(function(p) {
								return '<button type="button" class="micro-pill is-xs" data-dom-pause="' + p.s + '"' + featOffAttr + '>' + esc(p.l) + '</button>';
							}).join('') + (isPaused ? '<button type="button" class="micro-pill is-xs is-live" data-dom-pause="0"' + featOffAttr + '>' + esc(L('立即恢复', 'Resume')) + '</button>' : '');
							var warnNotes = '';
							if (topo.hijacked) {
								warnNotes += '<div class="zora-muted-note" style="color:var(--danger);">' + esc(L('检测到 OpenClash 已接管 :53 端口，DNS 拦截规则可能被绕过。请在 OpenClash 中关闭 DNS 劫持或改为 dnsmasq 转发。', 'OpenClash is hijacking :53. Disable redirect or forward via dnsmasq for DNS blocking to take effect.')) + '</div>';
							}
							if (topo.serversfile_conflict) {
								warnNotes += '<div class="zora-muted-note" style="color:var(--warn);">' + esc(L('检测到其他 servers-file 配置（' + topo.serversfile_conflict + '），未覆盖；当前仅精确 hosts 生效。', 'Existing servers-file detected (' + topo.serversfile_conflict + '); exact hosts mode only.')) + '</div>';
							}
							if ((Number(ag.skipped_parent) || 0) > 0) {
								warnNotes += '<div class="zora-muted-note" style="color:var(--warn);">' + esc(L('未检测到上游 DNS，已跳过 ' + ag.skipped_parent + ' 条包含放行子域的父级泛规则以避免误封。', 'No upstream DNS detected; skipped ' + ag.skipped_parent + ' parent suffix rule(s) containing allowlisted subdomains.')) + '</div>';
							}
							return '<div class="card-head">' +
								'<div style="min-width:0;flex:1;">' +
									'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
										'<h2 class="card-title">' + esc(L('DNS 广告防护', 'DNS Protection')) + '</h2>' +
										topoBadge +
										quotaBadge +
									'</div>' +
									'<p class="zora-card-desc" id="zora-g-dom-desc">' + esc(pauseDesc) + '</p>' +
								'</div>' +
								'<button type="button" class="zora-switch" id="zora-g-dom-sw" role="switch" aria-checked="' + String(domRes.enabled !== false && !featOff) + '"' + featOffAttr + '></button>' +
							'</div>' +
							'<div class="zora-set-stack">' +
								warnNotes +
								'<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' +
									'<span class="zora-muted-note" style="margin-right:2px;">' + esc(L('临时暂停：', 'Snooze:')) + '</span>' +
									snoozeBtns +
									'<button type="button" class="btn-ghost is-xs" id="zora-g-goto-feeds">' + esc(L('管理规则订阅 →', 'Filter Feeds →')) + '</button>' +
								'</div>' +
								'<div class="zora-inline-form">' +
									'<input type="text" class="zora-input mono" id="zora-g-dom-val" placeholder="' + esc(L('输入域名 (如 ads.example.com)', 'Domain to block (e.g. ads.example.com)')) + '"' + featOffAttr + '>' +
									'<button type="button" class="btn-tactile is-primary" id="zora-g-dom-add"' + featOffAttr + '>+ ' + esc(L('添加域名', 'Add Domain')) + '</button>' +
								'</div>' +
								'<input type="text" class="zora-input" id="zora-g-dom-filter" value="' + esc(self.guardDomQuery || '') + '" placeholder="' + esc(L('搜索已屏蔽域名…', 'Search blocked domains...')) + '">' +
								'<div class="zora-chip-list zora-chip-scroll" id="zora-g-dom-list">' +
									self.renderDomainChipsHtml(domains, self.guardDomQuery || '', featOff) +
								'</div>' +
								'<div class="zora-divider"></div>' +
								'<div>' +
									'<div class="zora-field-label">' + esc(zi18n.t('dom.allowlist_title')) + ' (' + (domRes.allow_count != null ? domRes.allow_count : domAllow.length) + ')</div>' +
									'<p class="zora-muted-note" style="margin:2px 0 8px;">' + esc(zi18n.t('dom.allowlist_hint')) + '</p>' +
									'<div class="zora-inline-form">' +
										'<input type="text" class="zora-input mono" id="zora-g-dom-allow-val" placeholder="' + esc(zi18n.t('dom.allow_placeholder')) + '"' + featOffAttr + '>' +
										'<button type="button" class="btn-tactile" id="zora-g-dom-allow-add"' + featOffAttr + '>+ ' + esc(zi18n.t('dom.allow_add')) + '</button>' +
									'</div>' +
									'<div class="zora-chip-list zora-chip-scroll" id="zora-g-dom-allow-list" style="margin-top:8px;">' +
										self.renderDomainAllowChipsHtml(domAllow, featOff) +
									'</div>' +
								'</div>' +
							'</div>';
						})() +
					'</article>' +

					/* Card 5: Client Access (Blocked MACs & Pending Unknown Devices) */
					'<article class="bento-card zora-set-card">' +
						'<div class="card-head">' +
							'<div><h2 class="card-title">' + esc(L('终端准入', 'Client Access')) + '</h2><p class="zora-card-desc">' + esc(L('管理已封禁终端与待审新设备 · 已信任 ' + (knownRes.trusted || 0) + ' 台', 'Manage blocked clients and pending devices · ' + (knownRes.trusted || 0) + ' trusted')) + '</p></div>' +
							'<button type="button" class="btn-ghost is-danger-txt" id="zora-g-unblock-all" ' + (blockedDevs.length ? '' : 'disabled') + '>' + esc(L('全部解封', 'Unblock All')) + ' (' + blockedDevs.length + ')</button>' +
						'</div>' +
						'<div class="zora-set-stack">' +
							'<div>' +
								'<div class="zora-field-label">' + esc(L('已封禁终端', 'Blocked Clients')) + ' (' + blockedDevs.length + ')</div>' +
								'<div class="zora-scroll-table">' +
									(blockedDevs.length ? blockedDevs.map(function(d) {
										var name = zrpc.stripEmoji(d.host) || d.vendor || d.ip || d.mac;
										return '<div class="zora-compact-row">' +
											'<div class="zora-compact-main">' +
												'<strong>' + esc(name) + '</strong>' +
												'<span class="mono zora-muted-note">' + esc(d.mac) + (d.ip ? (' · ' + esc(d.ip)) : '') + '</span>' +
												(d.block_source ? '<span class="badge-pill is-danger">' + esc(d.block_source) + '</span>' : '') +
											'</div>' +
											'<button type="button" class="btn-tactile" data-unblock-mac="' + esc(d.mac) + '">' + esc(L('解封', 'Unblock')) + '</button>' +
										'</div>';
									}).join('') : '<div class="zora-empty">' + esc(L('当前无被封禁终端', 'No blocked clients')) + '</div>') +
								'</div>' +
							'</div>' +
							'<div class="zora-divider"></div>' +
							'<div>' +
								'<div class="zora-field-label">' + esc(L('待准入新设备', 'Pending Devices')) + ' (' + pendingDevs.length + ')</div>' +
								'<div class="zora-scroll-table">' +
									(pendingDevs.length ? pendingDevs.map(function(p) {
										var name = zrpc.stripEmoji(p.host) || p.vendor || p.ip || p.mac;
										return '<div class="zora-compact-row">' +
											'<div class="zora-compact-main">' +
												'<strong>' + esc(name) + '</strong>' +
												'<span class="mono zora-muted-note">' + esc(p.mac) + (p.ip ? (' · ' + esc(p.ip)) : '') + '</span>' +
											'</div>' +
											'<button type="button" class="btn-tactile is-primary" data-known-add="' + esc(p.mac) + '">' + esc(L('准入信任', 'Trust')) + '</button>' +
										'</div>';
									}).join('') : '<div class="zora-empty">' + esc(L('当前无待审新设备', 'No pending devices')) + '</div>') +
								'</div>' +
							'</div>' +
						'</div>' +
					'</article>' +
				'</div>' +

				/* Right Column Stack: IP Blocklist, Block Schedules */
				'<div class="zora-settings-stack">' +
					/* Card 2: IP Blocklist */
					'<article class="bento-card zora-set-card">' +
						'<div class="card-head">' +
							'<div><h2 class="card-title">' + esc(L('IP 封禁', 'IP Blocklist')) + '</h2><p class="zora-card-desc" id="zora-g-ip-desc">' + esc(L('共 ' + ipTotal + ' 条内核封禁记录（当前显示 ' + ips.length + ' 条）', ipTotal + ' kernel entries total (' + ips.length + ' shown)')) + '</p></div>' +
							'<button type="button" class="btn-ghost is-danger-txt" id="zora-g-ip-flush">' + esc(L('清空列表', 'Flush All')) + '</button>' +
						'</div>' +
						'<div class="zora-set-stack">' +
							'<div class="zora-inline-form">' +
								'<input type="text" class="zora-input mono" id="zora-g-ip-val" placeholder="' + esc(L('IP 或 CIDR (如 1.2.3.0/24)', 'IP or CIDR (e.g. 1.2.3.0/24)')) + '">' +
								'<input type="text" class="zora-input" id="zora-g-ip-note" placeholder="' + esc(L('备注 (可选)', 'Note (optional)')) + '">' +
								'<select class="zora-select" id="zora-g-ip-ttl" style="flex:0 0 auto;width:auto;min-width:104px;" title="' + esc(L('封禁时长', 'Block duration')) + '" aria-label="' + esc(L('封禁时长', 'Block duration')) + '">' +
									'<option value="0" selected>' + esc(L('永久', 'Permanent')) + '</option>' +
									'<option value="60">' + esc(L('1 小时', '1 hour')) + '</option>' +
									'<option value="360">' + esc(L('6 小时', '6 hours')) + '</option>' +
									'<option value="1440">' + esc(L('24 小时', '24 hours')) + '</option>' +
									'<option value="10080">' + esc(L('7 天', '7 days')) + '</option>' +
									'<option value="43200">' + esc(L('30 天', '30 days')) + '</option>' +
								'</select>' +
								'<button type="button" class="btn-tactile is-primary" id="zora-g-ip-add">' + esc(L('封禁 IP', 'Block IP')) + '</button>' +
							'</div>' +
							'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
								'<div class="zora-day-pills" id="zora-g-ip-cats" style="flex-shrink:0;">' +
									ipCats.map(function(c) {
										var active = (self.guardIpCat || '') === c.k;
										return '<button type="button" class="micro-pill' + (active ? ' is-on' : '') + '" data-ip-cat="' + c.k + '" aria-pressed="' + (active ? 'true' : 'false') + '">' + esc(c.l) + '</button>';
									}).join('') +
								'</div>' +
								'<input type="text" class="zora-input" id="zora-g-ip-filter" style="flex:1 1 160px;min-width:140px;" placeholder="' + esc(L('过滤 IP / 备注 / 来源…', 'Filter IP, note, or source...')) + '">' +
							'</div>' +
							'<div class="zora-scroll-table" id="zora-g-ip-list">' +
								self.renderIpRowsHtml(ips, '') +
							'</div>' +
						'</div>' +
					'</article>' +

					/* Card 4: Reusable Block Schedules */
					'<article class="bento-card zora-set-card">' +
						'<div class="card-head"><div><h2 class="card-title">' + esc(L('定时断网策略', 'Block Schedules')) + '</h2><p class="zora-card-desc">' + esc(L('创建可复用的定时断网时间段，在仪表盘「分组」卡片中为各分组按需多选绑定', 'Create reusable cutoff time windows, then multi-select them per group in Dashboard → Groups')) + '</p></div></div>' +
						'<div class="zora-set-stack">' +
							'<div style="display:flex;flex-direction:column;gap:8px;">' +
								'<input type="text" class="zora-input" id="zora-g-sch-name" placeholder="' + esc(L('策略名称，如：工作日夜间', 'Profile name, e.g. Weeknight')) + '">' +
								'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
									'<input type="time" class="zora-input" id="zora-g-sch-start" value="23:00" style="flex:1 1 108px;min-width:104px;">' +
									'<span class="zora-muted-note" aria-hidden="true">–</span>' +
									'<input type="time" class="zora-input" id="zora-g-sch-stop" value="07:00" style="flex:1 1 108px;min-width:104px;">' +
									'<button type="button" class="btn-tactile is-primary" id="zora-g-sch-add" style="flex-shrink:0;">+ ' + esc(L('添加策略', 'Add Profile')) + '</button>' +
								'</div>' +
								'<div class="zora-day-pills zora-toggle-group" id="zora-g-sch-days">' +
									[1, 2, 3, 4, 5, 6, 0].map(function(d) {
										return '<button type="button" class="micro-pill zora-toggle-chip is-on" data-day="' + d + '" aria-pressed="true"><span class="zora-toggle-box" aria-hidden="true">' + TOGGLE_CHECK_SVG + '</span><span>' + esc(L('周' + dayZh[d], dayEn[d])) + '</span></button>';
									}).join('') +
								'</div>' +
							'</div>' +
							'<div class="zora-divider"></div>' +
							'<div>' +
								'<div class="zora-field-label">' + esc(L('已创建策略', 'Saved Profiles')) + ' (' + scheds.length + ')</div>' +
								'<div class="zora-list-stack" style="margin-top:8px;">' +
									(scheds.length ? scheds.map(function(r) {
										var dTxt = (r.days || []).map(function(d) {
											return L('周' + (dayZh[d] || d), dayEn[d] || String(d));
										}).join(' ');
										var titleTxt = zrpc.stripEmoji(r.name) || (r.start + '–' + r.stop);
										var badgeCls = r.active ? 'is-danger' : (r.enabled ? 'is-ok' : '');
										var badgeTxt = r.active ? L('生效中', 'Active') : (r.enabled ? L('已启用', 'Enabled') : L('已暂停', 'Paused'));
										var boundGroups = Array.isArray(r.bound_groups) ? r.bound_groups.filter(Boolean) : [];
										var boundHtml = boundGroups.length
											? '<span class="badge-pill">' + esc(L('已绑定: ', 'Bound: ') + boundGroups.join(', ')) + '</span>'
											: '<span class="zora-muted-note">' + esc(L('未绑定分组', 'Unbound')) + '</span>';
										return '<div class="switch-row">' +
											'<div class="switch-info">' +
												'<span class="switch-title">' +
													esc(titleTxt) +
													(r.mac ? ' <span class="badge-pill mono">' + esc(r.mac) + '</span>' : '') +
													' <span class="badge-pill ' + badgeCls + '">' + esc(badgeTxt) + '</span>' +
												'</span>' +
												'<span class="switch-desc">' +
													'<span class="mono">' + esc(dTxt) + ' · ' + esc(r.start) + '–' + esc(r.stop) + '</span> ' +
													boundHtml +
												'</span>' +
											'</div>' +
											'<div class="zora-btn-row">' +
												'<button type="button" class="btn-ghost" data-tog-sch="' + esc(r.id) + '" data-sch-en="' + (r.enabled ? '0' : '1') + '">' + esc(r.enabled ? L('暂停', 'Pause') : L('启用', 'Enable')) + '</button>' +
												'<button type="button" class="btn-ghost is-danger-txt" data-del-sch="' + esc(r.id) + '">' + esc(L('删除', 'Delete')) + '</button>' +
											'</div>' +
										'</div>';
									}).join('') : '<div class="zora-muted-note">' + esc(L('暂无定时断网策略', 'No block schedules yet')) + '</div>') +
								'</div>' +
							'</div>' +
						'</div>' +
					'</article>' +
				'</div>' +
			'</div>';

		this.bindGuardEvents(ips, domains);
	},

	renderDomainChipsHtml: function(domains, query, disabled) {
		var q = String(query || '').trim().toLowerCase();
		var filtered = (domains || []).filter(function(d) {
			if (!q) return true;
			return String(d.domain || '').toLowerCase().indexOf(q) !== -1;
		});
		if (!filtered.length)
			return '<span class="zora-muted-note">' + esc(q ? L('暂无匹配的屏蔽域名', 'No matching blocked domains') : L('暂无屏蔽域名', 'No blocked domains')) + '</span>';
		var closeSvg = '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';
		var disAttr = disabled
			? ' disabled title="' + esc(L('请先在「系统 → 功能模块」中启用 DNS 广告防护', 'Enable DNS AdBlock in System → Modules first')) + '"'
			: '';
		return filtered.slice(0, 180).map(function(d) {
			return '<span class="zora-chip mono">' + esc(d.domain) + '<button type="button" class="zora-chip-x" data-del-dom="' + esc(d.domain) + '"' + disAttr + ' aria-label="' + esc(L('移除', 'Remove')) + '">' + closeSvg + '</button></span>';
		}).join('');
	},

	renderDomainAllowChipsHtml: function(allowList, disabled) {
		var list = Array.isArray(allowList) ? allowList : [];
		if (!list.length)
			return '<span class="zora-muted-note">' + esc(zi18n.t('dom.allow_empty')) + '</span>';
		var closeSvg = '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';
		var disAttr = disabled
			? ' disabled title="' + esc(L('请先在「系统 → 功能模块」中启用 DNS 广告防护', 'Enable DNS AdBlock in System → Modules first')) + '"'
			: '';
		return list.map(function(item) {
			var name = (item && (item.name || item.domain)) || '';
			var note = (item && item.note) ? String(item.note) : '';
			return '<span class="zora-chip is-allow mono"' + (note ? (' title="' + esc(note) + '"') : '') + '>' +
				esc(name) +
				'<button type="button" class="zora-chip-x" data-del-dom-allow="' + esc(name) + '"' + disAttr + ' aria-label="' + esc(L('移除', 'Remove')) + '">' + closeSvg + '</button>' +
			'</span>';
		}).join('');
	},

	renderIpRowsHtml: function(ips, query) {
		var q = String(query || '').trim().toLowerCase();
		var list = (ips || []).filter(function(item) {
			if (!q) return true;
			return (item.ip || '').toLowerCase().indexOf(q) !== -1 ||
				(item.note || '').toLowerCase().indexOf(q) !== -1 ||
				(item.source || '').toLowerCase().indexOf(q) !== -1 ||
				(item.feed_name || '').toLowerCase().indexOf(q) !== -1;
		});
		if (!list.length)
			return '<div class="zora-empty">' + esc(L('暂无匹配的封禁 IP', 'No matching blocked IPs')) + '</div>';
		var nowSec = Math.floor(Date.now() / 1000);
		return list.map(function(r) {
			var srcTxt = zrpc.stripEmoji(r.feed_name || r.source || 'manual') || 'manual';
			var geoTxt = cleanGeo(r.geo);
			var noteTxt = String(zrpc.stripEmoji(r.note) || '').trim();
			if (noteTxt && (String(r.source || '').toLowerCase() === 'auto' || srcTxt.toLowerCase() === 'auto')) {
				noteTxt = noteTxt.replace(/^auto\s*:\s*/i, '').trim();
			}
			var expTs = Number(r.expires || 0);
			var expBadge = (expTs > nowSec)
				? '<span class="badge-pill mono tabular" title="' + esc(L('到期时间: ', 'Expires: ') + fmtTime(expTs)) + '">' + esc(fmtRemaining(expTs, nowSec)) + '</span>'
				: '';
			return '<div class="zora-compact-row">' +
				'<div class="zora-compact-main" style="flex-direction:column;align-items:flex-start;gap:3px;">' +
					'<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;max-width:100%;">' +
						'<span class="mono" style="font-weight:600;">' + esc(r.ip) + '</span>' +
						'<span class="badge-pill">' + esc(srcTxt) + '</span>' +
						expBadge +
						(geoTxt ? '<span class="zora-muted-note">' + esc(geoTxt) + '</span>' : '') +
					'</div>' +
					(noteTxt ? '<div class="zora-muted-note" style="font-size:11.5px;line-height:1.35;">' + esc(noteTxt) + '</div>' : '') +
				'</div>' +
				'<div class="zora-compact-actions">' +
					(r.drop_packets ? '<span class="mono zora-muted-note">' + r.drop_packets + ' pkts</span>' : '') +
					'<button type="button" class="btn-ghost is-danger-txt" data-del-ip="' + esc(r.ip) + '">' + esc(L('解封', 'Unblock')) + '</button>' +
				'</div>' +
			'</div>';
		}).join('');
	},

	bindGuardEvents: function(ips, domains) {
		var self = this;
		var curIps = ips || [];
		var curDomains = domains || [];

		var autoSw = document.getElementById('zora-g-auto-sw');
		if (autoSw) {
			var autoBusy = false;
			autoSw.addEventListener('click', function() {
				if (autoBusy) return;
				var prev = autoSw.getAttribute('aria-checked') === 'true';
				var next = !prev;
				autoBusy = true;
				autoSw.setAttribute('aria-checked', String(next));
				zrpc.callAutoSet(next ? '1' : '0').then(function(res) {
					if (res && res.success === false) throw new Error(res.error || L('操作失败', 'Operation failed'));
					if (self.guardData && self.guardData.auto) self.guardData.auto.enabled = next;
					toast(next ? L('已开启登录防爆破自动封禁', 'Login auto-ban enabled') : L('已关闭自动封禁', 'Login auto-ban disabled'), 'ok');
				}).catch(function(e) {
					autoSw.setAttribute('aria-checked', String(prev));
					toast((e && e.message) || L('操作失败', 'Operation failed'), 'danger');
				}).finally(function() {
					autoBusy = false;
				});
			});
		}

		var autoSave = document.getElementById('zora-g-auto-save');
		if (autoSave) {
			autoSave.addEventListener('click', function() {
				var en = document.getElementById('zora-g-auto-sw').getAttribute('aria-checked') === 'true' ? '1' : '0';
				var thr = document.getElementById('zora-g-thr').value;
				var win = document.getElementById('zora-g-win').value;
				var ttl = document.getElementById('zora-g-ttl').value;
				var sPw = document.getElementById('zora-g-ssh-pw').checked ? '1' : '0';
				var sUs = document.getElementById('zora-g-ssh-usr').checked ? '1' : '0';
				var wAu = document.getElementById('zora-g-web').checked ? '1' : '0';
				autoSave.disabled = true;
				zrpc.callAutoSet(en, thr, win, ttl, sPw, sUs, wAu).then(function(res) {
					if (res && res.success === false) throw new Error(res.error || L('保存失败', 'Save failed'));
					toast(L('登录防护配置已保存', 'Login guard policy saved'), 'ok');
					self.renderGuard();
				}).catch(function(e) {
					autoSave.disabled = false;
					toast(e.message || L('保存失败', 'Save failed'), 'danger');
				});
			});
		}

		var scanBtn = document.getElementById('zora-g-scan');
		if (scanBtn) {
			scanBtn.addEventListener('click', function() {
				scanBtn.disabled = true;
				zrpc.callScan().then(function(res) {
					var banned = (res && res.banned) || [];
					toast(banned.length
						? L('新封禁 ' + banned.length + ' 个地址: ' + banned.join(', '), 'Banned ' + banned.length + ' IP(s): ' + banned.join(', '))
						: L('日志扫描完成，未发现新攻击源', 'Log scan complete, no new attackers found'), 'ok');
					self.renderGuard();
				}).catch(function(e) {
					scanBtn.disabled = false;
					toast(e.message || L('扫描失败', 'Scan failed'), 'danger');
				});
			});
		}

		var proxyAdd = document.getElementById('zora-g-proxy-add');
		if (proxyAdd) {
			proxyAdd.addEventListener('click', function() {
				var ip = (document.getElementById('zora-g-proxy-ip').value || '').trim();
				if (!ip) return;
				proxyAdd.disabled = true;
				zrpc.callProxyAdd(ip).then(function(res) {
					if (res && res.success === false) throw new Error(res.error || L('添加失败', 'Add failed'));
					toast(L('已添加信任代理 ' + ip, 'Added trusted proxy ' + ip), 'ok');
					self.renderGuard();
				}).catch(function(e) {
					proxyAdd.disabled = false;
					toast(e.message || L('添加失败', 'Add failed'), 'danger');
				});
			});
		}

		this.bodyEl.querySelectorAll('[data-del-proxy]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var ip = btn.getAttribute('data-del-proxy');
				zrpc.callProxyDel(ip).then(function() {
					toast(L('已移除代理 ' + ip, 'Removed proxy ' + ip), 'ok');
					self.renderGuard();
				}).catch(function(e) { toast(e.message || L('移除失败', 'Remove failed'), 'danger'); });
			});
		});

		var ipAdd = document.getElementById('zora-g-ip-add');
		if (ipAdd) {
			ipAdd.addEventListener('click', function() {
				var ip = (document.getElementById('zora-g-ip-val').value || '').trim();
				var note = (document.getElementById('zora-g-ip-note').value || '').trim();
				var ttlEl = document.getElementById('zora-g-ip-ttl');
				var ttl = (ttlEl && ttlEl.value) || '0';
				if (!ip) return;
				ipAdd.disabled = true;
				zrpc.callIpAdd(ip, note, 'manual', '', '', ttl).then(function(res) {
					if (res && res.success === false) throw new Error(res.error || L('封禁失败', 'Block failed'));
					toast(L('已封禁 ' + ip, 'Blocked ' + ip), 'ok');
					self.renderGuard();
				}).catch(function(e) {
					ipAdd.disabled = false;
					toast(e.message || L('封禁失败', 'Block failed'), 'danger');
				});
			});
		}

		var ipFlush = document.getElementById('zora-g-ip-flush');
		if (ipFlush) {
			ipFlush.addEventListener('click', function() {
				zConfirm(L('确认清空全部已封禁 IP？', 'Flush all blocked IPs?'), {
					title: L('清空封禁列表', 'Flush Blocklist'),
					confirmText: L('确认清空', 'Flush All'),
					danger: true
				}).then(function(ok) {
					if (!ok) return;
					ipFlush.disabled = true;
					return zrpc.callIpFlush('yes').then(function() {
						toast(L('已清空 IP 封禁列表', 'IP blocklist flushed'), 'warn');
						self.renderGuard();
					}).catch(function(e) {
						ipFlush.disabled = false;
						toast(e.message || L('清空失败', 'Flush failed'), 'danger');
					});
				});
			});
		}

		var ipFilter = document.getElementById('zora-g-ip-filter');
		var ipListBox = document.getElementById('zora-g-ip-list');
		var ipDesc = document.getElementById('zora-g-ip-desc');
		var bindIpDel = function() {
			if (!ipListBox) return;
			ipListBox.querySelectorAll('[data-del-ip]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var ip = btn.getAttribute('data-del-ip');
					btn.disabled = true;
					zrpc.callIpDel(ip).then(function() {
						toast(L('已解封 ' + ip, 'Unblocked ' + ip), 'ok');
						self.renderGuard();
					}).catch(function(e) {
						btn.disabled = false;
						toast(e.message || L('解封失败', 'Unblock failed'), 'danger');
					});
				});
			});
		};
		bindIpDel();
		if (ipFilter && ipListBox) {
			ipFilter.addEventListener('input', function() {
				ipListBox.innerHTML = self.renderIpRowsHtml(curIps, ipFilter.value);
				bindIpDel();
			});
		}

		this.bodyEl.querySelectorAll('#zora-g-ip-cats [data-ip-cat]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var cat = btn.getAttribute('data-ip-cat') || '';
				self.guardIpCat = cat;
				var reqSeq = ++self._ipCatSeq;
				self.bodyEl.querySelectorAll('#zora-g-ip-cats [data-ip-cat]').forEach(function(b) {
					var on = (b === btn);
					b.classList.toggle('is-on', on);
					b.setAttribute('aria-pressed', on ? 'true' : 'false');
				});
				if (ipListBox) ipListBox.innerHTML = '<div class="zora-empty">' + esc(L('加载中…', 'Loading...')) + '</div>';
				safeCall(zrpc.callIpList('500', cat)).then(function(res) {
					if (self.section !== 'guard' || reqSeq !== self._ipCatSeq) return;
					curIps = (res && res.ips) || [];
					var tot = (res && res.count) || curIps.length;
					if (ipDesc) ipDesc.textContent = L('共 ' + tot + ' 条内核封禁记录（当前显示 ' + curIps.length + ' 条）', tot + ' kernel entries total (' + curIps.length + ' shown)');
					if (ipListBox) {
						ipListBox.innerHTML = self.renderIpRowsHtml(curIps, ipFilter ? ipFilter.value : '');
						bindIpDel();
					}
				});
			});
		});

		var domSw = document.getElementById('zora-g-dom-sw');
		if (domSw) {
			var domBusy = false;
			domSw.addEventListener('click', function() {
				if (domBusy || domSw.disabled) return;
				var prev = domSw.getAttribute('aria-checked') === 'true';
				var next = !prev;
				domBusy = true;
				domSw.setAttribute('aria-checked', String(next));
				zrpc.callDomainToggle(next ? '1' : '0').then(function(res) {
					if (res && res.success === false) throw new Error(res.error || L('切换失败', 'Toggle failed'));
					if (self.guardData && self.guardData.domainsRes) self.guardData.domainsRes.enabled = next;
					var domDesc = document.getElementById('zora-g-dom-desc');
					if (domDesc) {
						var dRes = (self.guardData && self.guardData.domainsRes) || {};
						var dCnt = dRes.count != null ? dRes.count : curDomains.length;
						domDesc.textContent = next
							? L('Dnsmasq 拦截 · 已生效 ' + dCnt + ' 个域名', 'Dnsmasq · ' + dCnt + ' domains active')
							: L('Dnsmasq 拦截 · 已暂停 (' + dCnt + ' 个域名)', 'Dnsmasq · Paused (' + dCnt + ' domains)');
					}
					toast(next ? L('已开启域名拦截', 'Domain blocking enabled') : L('已暂停域名拦截', 'Domain blocking paused'), 'ok');
				}).catch(function(e) {
					domSw.setAttribute('aria-checked', String(prev));
					toast((e && e.message) || L('切换失败', 'Toggle failed'), 'danger');
				}).finally(function() {
					domBusy = false;
				});
			});
		}

		this.bodyEl.querySelectorAll('[data-dom-pause]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				if (btn.disabled || typeof zrpc.callDomainPause !== 'function') return;
				var secs = btn.getAttribute('data-dom-pause') || '0';
				btn.disabled = true;
				zrpc.callDomainPause(secs).then(function() {
					toast(Number(secs) > 0
						? L('DNS 拦截已临时暂停，到期将自动恢复', 'DNS blocking snoozed; will auto-resume')
						: L('DNS 拦截已恢复', 'DNS blocking resumed'), 'ok');
					self.renderGuard();
				}).catch(function(e) {
					btn.disabled = false;
					toast((e && e.message) || L('操作失败', 'Action failed'), 'danger');
				});
			});
		});
		var gotoFeeds = document.getElementById('zora-g-goto-feeds');
		if (gotoFeeds) {
			gotoFeeds.addEventListener('click', function() { self.switchSection('feeds'); });
		}

		var domAdd = document.getElementById('zora-g-dom-add');
		if (domAdd) {
			domAdd.addEventListener('click', function() {
				if (domAdd.disabled) return;
				var d = (document.getElementById('zora-g-dom-val').value || '').trim();
				if (!d) return;
				domAdd.disabled = true;
				zrpc.callDomainAdd(d).then(function() {
					toast(L('已添加拦截域名 ' + d, 'Blocked domain ' + d), 'ok');
					self.renderGuard();
				}).catch(function(e) {
					domAdd.disabled = false;
					toast(e.message || L('添加失败', 'Add failed'), 'danger');
				});
			});
		}

		var domListBox = document.getElementById('zora-g-dom-list');
		var domFilter = document.getElementById('zora-g-dom-filter');
		if (domListBox) {
			domListBox.addEventListener('click', function(ev) {
				var btn = ev.target && ev.target.closest ? ev.target.closest('[data-del-dom]') : null;
				if (!btn || btn.disabled) return;
				var d = btn.getAttribute('data-del-dom');
				btn.disabled = true;
				zrpc.callDomainDel(d).then(function() {
					toast(L('已移除域名 ' + d, 'Removed domain ' + d), 'ok');
					self.renderGuard();
				}).catch(function(e) {
					btn.disabled = false;
					toast(e.message || L('删除失败', 'Delete failed'), 'danger');
				});
			});
		}
		if (domFilter && domListBox) {
			domFilter.addEventListener('input', function() {
				var q = domFilter.value || '';
				self.guardDomQuery = q;
				if (self._guardDomTimer) clearTimeout(self._guardDomTimer);
				var reqSeq = (self._guardDomSeq || 0) + 1;
				self._guardDomSeq = reqSeq;
				self._guardDomTimer = setTimeout(function() {
					self._guardDomTimer = null;
					safeCall(zrpc.callDomainList(q.trim())).then(function(res) {
						if (self.section !== 'guard' || self._guardDomSeq !== reqSeq) return;
						curDomains = (res && (res.items || res.domains)) || [];
						if (self.guardData) self.guardData.domainsRes = res || {};
						var isFeatOff = !!(self.guardData && self.guardData.adguard && self.guardData.adguard.feature_enabled === false);
						var box = document.getElementById('zora-g-dom-list');
						if (box) box.innerHTML = self.renderDomainChipsHtml(curDomains, q, isFeatOff);
					});
				}, 250);
			});
		}

		var domAllowVal = document.getElementById('zora-g-dom-allow-val');
		var domAllowAdd = document.getElementById('zora-g-dom-allow-add');
		var submitDomAllow = function() {
			if (!domAllowAdd || domAllowAdd.disabled || (domAllowVal && domAllowVal.disabled)) return;
			var d = (domAllowVal && domAllowVal.value || '').trim();
			if (!d) return;
			domAllowAdd.disabled = true;
			zrpc.callDomainAllow(d, '').then(function() {
				toast(zi18n.t('dom.toast_allowed', { domain: d }), 'ok');
				self.renderGuard();
			}).catch(function(e) {
				domAllowAdd.disabled = false;
				toast(zi18n.t('dom.toast_allow_failed', { msg: (e && e.message) || '' }), 'danger');
			});
		};
		if (domAllowAdd) domAllowAdd.addEventListener('click', submitDomAllow);
		if (domAllowVal) {
			domAllowVal.addEventListener('keydown', function(ev) {
				if (ev.key === 'Enter') { ev.preventDefault(); submitDomAllow(); }
			});
		}

		var domAllowListBox = document.getElementById('zora-g-dom-allow-list');
		if (domAllowListBox) {
			domAllowListBox.addEventListener('click', function(ev) {
				var btn = ev.target && ev.target.closest ? ev.target.closest('[data-del-dom-allow]') : null;
				if (!btn || btn.disabled) return;
				var d = btn.getAttribute('data-del-dom-allow');
				btn.disabled = true;
				zrpc.callDomainAllowDel(d).then(function() {
					toast(zi18n.t('dom.toast_allow_removed', { domain: d }), 'ok');
					self.renderGuard();
				}).catch(function(e) {
					btn.disabled = false;
					toast(zi18n.t('dom.toast_allow_del_failed', { msg: (e && e.message) || '' }), 'danger');
				});
			});
		}

		this.bodyEl.querySelectorAll('#zora-g-sch-days [data-day]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var next = !btn.classList.contains('is-on');
				btn.classList.toggle('is-on', next);
				btn.setAttribute('aria-pressed', next ? 'true' : 'false');
			});
		});

		var schAdd = document.getElementById('zora-g-sch-add');
		var schName = document.getElementById('zora-g-sch-name');
		var submitSched = function() {
			if (!schAdd) return;
			var name = (schName && schName.value || '').trim();
			var st = document.getElementById('zora-g-sch-start').value;
			var sp = document.getElementById('zora-g-sch-stop').value;
			var days = [];
			self.bodyEl.querySelectorAll('#zora-g-sch-days [data-day].is-on').forEach(function(b) {
				days.push(b.getAttribute('data-day'));
			});
			if (!days.length) { toast(L('请至少选择一天', 'Select at least one day'), 'warn'); return; }
			if (!st || !sp || st === sp) { toast(L('请设置不同的起止时间', 'Start and end time must differ'), 'warn'); return; }
			schAdd.disabled = true;
			zrpc.callSchedAdd('', days.join(','), st, sp, name).then(function(res) {
				if (res && res.success === false) throw new Error(res.error || L('添加失败', 'Add failed'));
				toast(L('已添加定时断网策略', 'Block schedule added'), 'ok');
				self.renderGuard();
			}).catch(function(e) {
				schAdd.disabled = false;
				toast(e.message || L('添加失败', 'Add failed'), 'danger');
			});
		};
		if (schAdd) schAdd.addEventListener('click', submitSched);
		if (schName) {
			schName.addEventListener('keydown', function(ev) {
				if (ev.key === 'Enter') { ev.preventDefault(); submitSched(); }
			});
		}

		this.bodyEl.querySelectorAll('[data-tog-sch]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var id = btn.getAttribute('data-tog-sch');
				var en = btn.getAttribute('data-sch-en');
				zrpc.callSchedToggle(id, en).then(function() {
					toast(en === '1' ? L('已启用定时策略', 'Schedule enabled') : L('已暂停定时策略', 'Schedule paused'), 'ok');
					self.renderGuard();
				}).catch(function(e) { toast(e.message || L('操作失败', 'Operation failed'), 'danger'); });
			});
		});

		this.bodyEl.querySelectorAll('[data-del-sch]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var id = btn.getAttribute('data-del-sch');
				zrpc.callSchedDel(id).then(function() {
					toast(L('已删除定时策略', 'Block schedule deleted'), 'ok');
					self.renderGuard();
				}).catch(function(e) { toast(e.message || L('删除失败', 'Delete failed'), 'danger'); });
			});
		});

		var unblockAllBtn = document.getElementById('zora-g-unblock-all');
		if (unblockAllBtn) {
			unblockAllBtn.addEventListener('click', function() {
				zConfirm(L('确认解封全部已封禁终端？', 'Unblock all blocked clients?'), {
					title: L('解封全部终端', 'Unblock All Clients'),
					confirmText: L('确认解封', 'Unblock All'),
					danger: true
				}).then(function(ok) {
					if (!ok) return;
					unblockAllBtn.disabled = true;
					return zrpc.callUnblockAll('yes').then(function() {
						toast(L('已解封全部终端', 'All clients unblocked'), 'ok');
						self.renderGuard();
					}).catch(function(e) {
						unblockAllBtn.disabled = false;
						toast(e.message || L('全部解封失败', 'Unblock all failed'), 'danger');
					});
				});
			});
		}

		this.bodyEl.querySelectorAll('[data-unblock-mac]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var mac = btn.getAttribute('data-unblock-mac');
				btn.disabled = true;
				zrpc.callUnblock(mac).then(function() {
					toast(L('已解封终端 ' + mac, 'Unblocked client ' + mac), 'ok');
					self.renderGuard();
				}).catch(function(e) {
					btn.disabled = false;
					toast(e.message || L('解封失败', 'Unblock failed'), 'danger');
				});
			});
		});

		this.bodyEl.querySelectorAll('[data-known-add]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var mac = btn.getAttribute('data-known-add');
				btn.disabled = true;
				zrpc.callKnownAdd(mac).then(function() {
					toast(L('已准入信任设备 ' + mac, 'Trusted device ' + mac), 'ok');
					self.renderGuard();
				}).catch(function(e) {
					btn.disabled = false;
					toast(e.message || L('准入失败', 'Trust failed'), 'danger');
				});
			});
		});
	},

	/* ======================================================================
	   SECTION 3: BLOCKLIST FEEDS
	   ====================================================================== */
	renderFeeds: function() {
		var self = this;
		this.bodyEl.innerHTML = '<div class="bento-card" style="padding:28px;display:grid;place-items:center;"><div class="spinning">' + esc(L('正在加载订阅列表…', 'Loading blocklist feeds...')) + '</div></div>';
		Promise.all([
			safeCall(zrpc.callFeedList()),
			safeCall(zrpc.callFeedPresets ? zrpc.callFeedPresets() : Promise.resolve({}))
		]).then(function(res) {
			if (self.section !== 'feeds') return;
			self.feedsList = (res[0] && res[0].feeds) || [];
			self.feedPresets = (res[1] && res[1].presets) || [];
			self.paintFeeds();
		});
	},

	paintFeeds: function() {
		var self = this;
		var feeds = this.feedsList || [];
		var presets = this.feedPresets || [];
		var existingUrls = {};
		feeds.forEach(function(f) { if (f.url) existingUrls[String(f.url)] = true; });
		var intervals = getFeedIntervals();
		var initKind = 'ip';
		var initGuide = FEED_GUIDE[initKind];
		var initFileTip = L('支持格式：', 'Supported: ') + initGuide.suffixes;

		var presetsHtml = presets.length ? (
			'<article class="bento-card zora-set-card">' +
				'<div class="card-head"><div><h2 class="card-title">' + esc(L('AdGuard 精选规则源', 'Curated AdGuard Filters')) + '</h2><p class="zora-card-desc">' + esc(L('一键添加主流 DNS 广告拦截订阅（自动启用 ||domain^ 与 @@ 放行解析）', 'One-click mainstream DNS filter lists (supports ||domain^ & @@ allow rules)')) + '</p></div></div>' +
				'<div class="zora-list-stack">' +
					presets.map(function(p) {
						var added = !!existingUrls[p.url];
						return '<div class="zora-compact-row">' +
							'<div class="zora-compact-main">' +
								'<strong>' + esc(p.name) + '</strong>' +
								'<span class="zora-muted-note">' + esc(L(p.desc_zh || '', p.desc_en || '')) + '</span>' +
							'</div>' +
							'<div class="zora-compact-actions">' +
								(added
									? '<span class="badge-pill is-ok">' + esc(L('已订阅', 'Added')) + '</span>'
									: '<button type="button" class="micro-pill is-live" data-add-preset="' + esc(p.id) + '">+ ' + esc(L('一键添加', 'Add')) + '</button>') +
							'</div>' +
						'</div>';
					}).join('') +
				'</div>' +
			'</article>'
		) : '';

		this.bodyEl.innerHTML =
			'<div class="zora-settings-stack">' +
				presetsHtml +
				'<article class="bento-card zora-set-card">' +
					'<div class="card-head"><div><h2 class="card-title">' + esc(L('添加订阅', 'Add Feed')) + '</h2><p class="zora-card-desc">' + esc(L('支持 IP/CIDR、DNS 广告拦截、应用特征与 Geosite 规则包；支持本地上传', 'Supports IP/CIDR, DNS AdBlock, AppID signatures, or Geosite packs; local upload supported')) + '</p></div></div>' +
					'<div class="zora-feed-form-grid">' +
						'<label class="zora-field"><span>' + esc(L('订阅名称', 'Name')) + '</span><input type="text" class="zora-input" id="zora-fd-name" placeholder="' + esc(L('例如：Spamhaus DROP', 'e.g. Spamhaus DROP')) + '"></label>' +
						'<label class="zora-field"><span>' + esc(L('规则类型', 'Type')) + '</span><select class="zora-select" id="zora-fd-kind"><option value="ip">' + esc(L('IP 列表 (nftables)', 'IP List (nftables)')) + '</option><option value="domain">' + esc(L('DNS 广告拦截 (AdBlock / Hosts)', 'DNS AdBlock (AdBlock / Hosts)')) + '</option><option value="app">' + esc(L('应用特征列表', 'App Signatures')) + '</option><option value="geosite">' + esc(L('Geosite 域名包', 'Geosite Pack')) + '</option></select></label>' +
						'<label class="zora-field zora-feed-url-col"><span>' + esc(L('订阅 URL', 'Feed URL')) + '</span><input type="text" class="zora-input mono" id="zora-fd-url" placeholder="' + esc(initGuide.placeholder) + '"></label>' +
						'<div class="zora-field zora-feed-act-col"><span>&nbsp;</span><button type="button" class="btn-tactile is-primary" id="zora-fd-add">+ ' + esc(L('添加订阅', 'Add Feed')) + '</button></div>' +
					'</div>' +
					'<div class="zora-feed-dest-hint">' + esc(L('IP 黑名单 → 防火墙拦截 · DNS 广告拦截 → dnsmasq 前置屏蔽 · Geosite → 应用识别特征库', 'IP Blacklist → Firewall Drop · DNS AdBlock → dnsmasq Pre-Block · Geosite → AppID Signature Library')) + '</div>' +
					'<div class="zora-divider" style="margin:12px 0;"></div>' +
					'<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">' +
						'<label class="btn-tactile zora-file-label" id="zora-fd-file-label" title="' + esc(initFileTip) + '">' +
							'<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>' +
							'<span>' + esc(L('选择本地文件…', 'Choose local file...')) + '</span>' +
							'<input type="file" id="zora-fd-file" title="' + esc(initFileTip) + '" hidden>' +
						'</label>' +
						'<span class="zora-file-chip mono" id="zora-fd-file-chip">' + esc(getFeedEmptyChipText(initKind)) + '</span>' +
						'<button type="button" class="btn-tactile" id="zora-fd-upload" disabled style="flex-shrink:0;">' + esc(L('上传并导入', 'Upload & Import')) + '</button>' +
					'</div>' +
					'<div class="zora-fd-guide" id="zora-fd-guide">' + renderFeedGuideHtml(initKind) + '</div>' +
				'</article>' +
				'<article class="bento-card zora-set-card">' +
					'<div class="card-head">' +
						'<div><div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;"><h2 class="card-title">' + esc(L('订阅列表', 'Feeds')) + '</h2><span class="badge-pill tabular">' + feeds.length + '</span></div><p class="zora-card-desc">' + esc(L('定时刷新仅增量更新集合，不重载 fw4 防火墙', 'Scheduled updates reconcile sets in-place without reloading fw4')) + '</p></div>' +
					'</div>' +
					'<div class="zora-list-stack">' +
						(feeds.length ? feeds.map(function(f) {
							var kindLbl = f.kind === 'domain'
								? L('DNS 广告拦截 (AdBlock / Hosts)', 'DNS AdBlock (AdBlock / Hosts)')
								: (f.kind === 'app' ? L('应用特征', 'AppID') : (f.kind === 'geosite' ? 'Geosite' : 'IP'));
							var feedCount = Number(f.imported || f.count || 0);
							var countUnit = (f.kind === 'geosite' || f.kind === 'app')
								? L('个应用', 'apps')
								: L('条', 'items');
							var curIv = Number(f.interval) || 0;
							return '<div class="zora-feed-row">' +
								'<div class="zora-feed-meta">' +
									'<div class="zora-feed-title-line">' +
										'<strong>' + esc(zrpc.stripEmoji(f.name) || ('Feed #' + f.id)) + '</strong>' +
										'<span class="badge-pill is-accent">' + esc(kindLbl) + '</span>' +
										'<span class="badge-pill tabular">' + feedCount + ' ' + esc(countUnit) + '</span>' +
										((Number(f.skipped) || 0) > 0 ? '<span class="badge-pill tabular" title="' + esc(L('已跳过不支持的修饰符或元素隐藏规则', 'Skipped unsupported modifiers/cosmetic rules')) + '">' + esc(L('跳过', 'Skipped')) + ' ' + f.skipped + '</span>' : '') +
										(f.last_error ? '<span class="badge-pill is-danger" title="' + esc(f.last_error) + '">' + esc(L('拉取失败', 'Fetch error')) + '</span>' : '') +
										(f.truncated ? '<span class="badge-pill is-warn">' + esc(L('已截断', 'Truncated')) + ' ' + (f.imported || 0) + '/' + (f.total || 0) + '</span>' : '') +
									'</div>' +
									'<div class="zora-feed-sub mono" title="' + esc(f.url || '') + '">' + esc(f.url || '') + ' · ' + esc(L('上次刷新', 'Last refresh')) + ': ' + (f.last ? fmtTime(f.last) : esc(L('从未', 'Never'))) + '</div>' +
								'</div>' +
								'<div class="zora-feed-controls">' +
									'<select class="zora-select" data-feed-iv="' + esc(f.id) + '">' +
										intervals.map(function(o) {
											return '<option value="' + o.v + '" ' + (curIv === o.v ? 'selected' : '') + '>' + esc(o.l) + '</option>';
										}).join('') +
									'</select>' +
									'<button type="button" class="btn-tactile" data-feed-refresh="' + esc(f.id) + '">' + esc(L('立即刷新', 'Refresh')) + '</button>' +
									'<button type="button" class="btn-ghost is-danger-txt" data-feed-del="' + esc(f.id) + '">' + esc(L('删除', 'Delete')) + '</button>' +
								'</div>' +
							'</div>';
						}).join('') : '<div class="zora-empty">' + esc(L('暂无黑名单订阅源', 'No blocklist feeds configured')) + '</div>') +
					'</div>' +
				'</article>' +
			'</div>';

		var kindSel = document.getElementById('zora-fd-kind');
		var urlInp = document.getElementById('zora-fd-url');
		var guideEl = document.getElementById('zora-fd-guide');
		var fileLbl = document.getElementById('zora-fd-file-label');
		var fileInp = document.getElementById('zora-fd-file');
		var fileChip = document.getElementById('zora-fd-file-chip');
		var uploadBtn = document.getElementById('zora-fd-upload');

		var syncFeedGuide = function() {
			var kind = (kindSel && kindSel.value) || 'ip';
			var g = FEED_GUIDE[kind] || FEED_GUIDE.ip;
			var tip = L('支持格式：', 'Supported: ') + g.suffixes;
			if (urlInp) urlInp.placeholder = g.placeholder;
			if (fileInp) fileInp.title = tip;
			if (fileLbl) fileLbl.title = tip;
			if (fileChip && !(fileInp && fileInp.files && fileInp.files[0])) {
				fileChip.textContent = getFeedEmptyChipText(kind);
			}
			if (guideEl) guideEl.innerHTML = renderFeedGuideHtml(kind);
		};
		if (kindSel) {
			kindSel.addEventListener('change', syncFeedGuide);
		}

		if (fileInp && fileChip && uploadBtn) {
			fileInp.addEventListener('change', function() {
				var f = fileInp.files && fileInp.files[0];
				if (f) {
					fileChip.textContent = f.name + ' (' + fmtBytes(f.size) + ')';
					fileChip.classList.add('has-file');
					uploadBtn.disabled = false;
				} else {
					fileChip.textContent = getFeedEmptyChipText(kindSel ? kindSel.value : 'ip');
					fileChip.classList.remove('has-file');
					uploadBtn.disabled = true;
				}
			});
			uploadBtn.addEventListener('click', function() {
				var f = fileInp.files && fileInp.files[0];
				if (!f) return;
				var kind = (kindSel && kindSel.value) || 'ip';
				var name = (document.getElementById('zora-fd-name').value || '').trim() || f.name;
				var ext = (f.name.match(/\.[A-Za-z0-9]{1,8}$/) || ['.txt'])[0];
				var stem = f.name.replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9_-]/g, '_').replace(/^_+/, '').slice(0, 44) || ('feed_' + Date.now());
				var safeName = stem + ext;
				uploadBtn.disabled = true;
				uploadBtn.textContent = L('上传中…', 'Uploading...');
				var sid = (window.L && window.L.env && window.L.env.sessionid) ? window.L.env.sessionid : '';
				var uploadUrl = '/cgi-bin/zora-upload?name=' + encodeURIComponent(safeName) + (sid ? ('&token=' + encodeURIComponent(sid)) : '');
				fetch(uploadUrl, {
					method: 'POST',
					body: f,
					headers: sid ? { 'X-Zora-Token': sid } : {},
					credentials: 'same-origin'
				}).then(function(r) {
					if (!r.ok) throw new Error(L('文件上传失败 (HTTP ' + r.status + ')', 'Upload failed (HTTP ' + r.status + ')'));
					return r.json();
				}).then(function(res) {
					if (!res || !res.path) throw new Error((res && res.error) || L('文件上传失败', 'Upload failed'));
					return zrpc.callFeedAdd(name, 'file://' + res.path, '', kind, '');
				}).then(function(res) {
					uploadBtn.textContent = L('导入中…', 'Importing...');
					return zrpc.callFeedRefresh(res.id);
				}).then(function(refRes) {
					fileInp.value = '';
					toast(L('本地文件已导入 ' + (refRes.added || 0) + ' 条规则', 'Imported ' + (refRes.added || 0) + ' entries from file'), 'ok');
					self.renderFeeds();
				}).catch(function(e) {
					fileInp.value = '';
					fileChip.textContent = getFeedEmptyChipText(kindSel ? kindSel.value : 'ip');
					fileChip.classList.remove('has-file');
					uploadBtn.disabled = true;
					uploadBtn.textContent = L('上传并导入', 'Upload & Import');
					toast(e.message || L('上传失败', 'Upload failed'), 'danger');
				});
			});
		}

		this.bodyEl.querySelectorAll('[data-add-preset]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var pid = btn.getAttribute('data-add-preset');
				var p = (self.feedPresets || []).find(function(x) { return x.id === pid; });
				if (!p) return;
				btn.disabled = true;
				btn.textContent = L('添加中…', 'Adding...');
				zrpc.callFeedAdd(p.name, p.url, '', p.kind || 'domain', '').then(function(res) {
					if (res && res.success === false) throw new Error(res.error || L('添加失败', 'Add failed'));
					toast(L('已添加「' + p.name + '」，正在后台拉取…', 'Added "' + p.name + '", refreshing...'), 'ok');
					return zrpc.callFeedRefresh(res.id).catch(function() {});
				}).then(function() {
					self.renderFeeds();
				}).catch(function(e) {
					btn.disabled = false;
					toast((e && e.message) || L('添加失败', 'Add failed'), 'danger');
				});
			});
		});

		var addBtn = document.getElementById('zora-fd-add');
		if (addBtn) {
			addBtn.addEventListener('click', function() {
				var name = (document.getElementById('zora-fd-name').value || '').trim();
				var url = (document.getElementById('zora-fd-url').value || '').trim();
				var kind = document.getElementById('zora-fd-kind').value || 'ip';
				if (!url) { toast(L('请输入订阅 URL', 'Enter feed URL'), 'warn'); return; }
				addBtn.disabled = true;
				zrpc.callFeedAdd(name, url, '', kind, '').then(function(res) {
					if (res && res.success === false) throw new Error(res.error || L('添加失败', 'Add failed'));
					toast(L('已添加订阅源', 'Feed added'), 'ok');
					self.renderFeeds();
				}).catch(function(e) {
					addBtn.disabled = false;
					toast(e.message || L('添加失败', 'Add failed'), 'danger');
				});
			});
		}

		this.bodyEl.querySelectorAll('[data-feed-iv]').forEach(function(sel) {
			sel.addEventListener('change', function() {
				var id = sel.getAttribute('data-feed-iv');
				zrpc.callFeedSet(id, sel.value).then(function() {
					toast(L('已更新刷新周期', 'Refresh interval updated'), 'ok');
				}).catch(function(e) { toast(e.message || L('更新失败', 'Update failed'), 'danger'); });
			});
		});

		this.bodyEl.querySelectorAll('[data-feed-refresh]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var id = btn.getAttribute('data-feed-refresh');
				btn.disabled = true;
				btn.textContent = L('拉取中…', 'Syncing...');
				zrpc.callFeedRefresh(id).then(function(res) {
					if (res && res.success === false) throw new Error(res.error || L('刷新失败', 'Refresh failed'));
					toast(L('同步完成: 新增 ' + (res.added || 0) + '，移除 ' + (res.removed || 0), 'Sync done: +' + (res.added || 0) + ' / -' + (res.removed || 0)), 'ok');
					self.renderFeeds();
				}).catch(function(e) {
					btn.disabled = false;
					btn.textContent = L('立即刷新', 'Refresh');
					toast(e.message || L('刷新失败', 'Refresh failed'), 'danger');
				});
			});
		});

		this.bodyEl.querySelectorAll('[data-feed-del]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var id = btn.getAttribute('data-feed-del');
				btn.disabled = true;
				zrpc.callFeedDel(id).then(function() {
					toast(L('已删除订阅并清理条目', 'Feed deleted and entries cleaned'), 'ok');
					self.renderFeeds();
				}).catch(function(e) {
					btn.disabled = false;
					toast(e.message || L('删除失败', 'Delete failed'), 'danger');
				});
			});
		});
	},

	/* ======================================================================
	   SECTION 4: QOS & DSCP TAGGING
	   ====================================================================== */
	renderQos: function() {
		var self = this;
		this.bodyEl.innerHTML = '<div class="bento-card" style="padding:28px;display:grid;place-items:center;"><div class="spinning">' + esc(L('正在加载 QoSmate 与 DSCP 策略…', 'Loading QoSmate and DSCP policy...')) + '</div></div>';
		Promise.all([
			safeCall(zrpc.callGameQosGet()),
			safeCall(zrpc.callQosList()),
			safeCall(zrpc.callAppList()),
			safeCall(zrpc.callList('0'))
		]).then(function(res) {
			if (self.section !== 'qos') return;
			self.qosData = {
				game: res[0] || {},
				rules: (res[1] && res[1].rules) || [],
				apps: (res[2] && res[2].apps) || [],
				devices: (res[3] && res[3].devices) || []
			};
			self.paintQos();
		});
	},

	paintQos: function() {
		var self = this;
		var q = this.qosData || {};
		var g = q.game || {};
		var rules = q.rules || [];
		var apps = q.apps || [];
		this.qosApps = apps;
		var devs = q.devices || [];

		var renderGamePreviewInner = function(pv) {
			if (!pv.ok) {
				return '<span class="zora-game-pv-mark">✗</span> ' + esc(pv.error);
			}
			if (!pv.rules || !pv.rules.length) {
				return esc(pv.text);
			}
			return '<span class="zora-game-pv-mark">✓</span> ' + esc(pv.text);
		};
		var gameDevRow = function(d) {
			d = d || {};
			var mode = normGameMode(d.mode || 'or');
			var sel = function(v) { return mode === v ? ' selected' : ''; };
			var mlVal = d.max_len == null ? 512 : d.max_len;
			var ptVal = Array.isArray(d.extra_ports) ? d.extra_ports.join(', ') : String(d.extra_ports || '');
			var mlDis = (mode === 'ports') ? ' disabled' : '';
			var ptDis = (mode === 'small') ? ' disabled' : '';
			var pv = parseGameExprPreview(mode, mlVal, ptVal);
			var pvCls = 'zora-game-dev-preview' + (!pv.ok ? ' is-err' : (pv.rules && pv.rules.length ? ' is-ok' : ''));
			return '<div class="zora-game-dev-item">' +
				'<div class="zora-game-dev-row">' +
					'<label class="zora-field"><span>' + esc(L('设备 IP', 'Device IP')) + '</span><input type="text" class="zora-input mono" data-f="ip" value="' + esc(d.ip || '') + '" placeholder="192.168.1.20"></label>' +
					'<label class="zora-field"><span>' + esc(L('识别方式', 'Matching Mode')) + '</span><select class="zora-select" data-f="mode">' +
						'<option value="and"' + sel('and') + '>' + esc(L('小包 AND 端口', 'Small AND Ports')) + '</option>' +
						'<option value="or"' + sel('or') + '>' + esc(L('小包 OR 端口', 'Small OR Ports')) + '</option>' +
						'<option value="small"' + sel('small') + '>' + esc(L('仅小包', 'Small Pkts')) + '</option>' +
						'<option value="ports"' + sel('ports') + '>' + esc(L('仅端口', 'Ports Only')) + '</option>' +
					'</select></label>' +
					'<label class="zora-field"><span>' + esc(L('小包阈值 (字节)', 'Threshold (bytes)')) + '</span><input type="number" class="zora-input" data-f="maxlen" min="0" max="1500" value="' + esc(mlVal) + '"' + mlDis + '></label>' +
					'<label class="zora-field"><span>' + esc(L('端口表达式', 'Port Expression')) + '</span><input type="text" class="zora-input mono" data-f="ports" value="' + esc(ptVal) + '" placeholder="' + esc(gamePortPlaceholder(mode)) + '"' + ptDis + '></label>' +
					'<button type="button" class="btn-ghost is-danger-txt" data-del-game-dev>' + esc(L('删除', 'Delete')) + '</button>' +
				'</div>' +
				'<div class="' + pvCls + '" data-game-preview>' + renderGamePreviewInner(pv) + '</div>' +
			'</div>';
		};
		self.gameDevRow = gameDevRow;
		var gDevRows = (g.devices && g.devices.length ? g.devices : [{}]).map(gameDevRow).join('');
		var gHits = g.hits || {};
		var hitTotal = 0;
		Object.keys(gHits).forEach(function(k) { hitTotal += Number(gHits[k] || 0); });

		var devOpts = devs.filter(function(d) { return !!d.ip; }).map(function(d) {
			var label = zrpc.stripEmoji(d.host) || d.mac;
			return '<option value="' + esc(d.ip) + '">' + esc(label + ' · ' + d.ip) + '</option>';
		}).join('');
		var buildAppOpts = function(list) {
			return (list || []).map(function(a) {
				var disp = zrpc.stripEmoji(a.name) || a.name;
				return '<option value="' + esc(a.name) + '">' + esc(disp) + '</option>';
			}).join('');
		};
		var appOpts = buildAppOpts(apps);
		var dscpOpts = getDscpOptions();

		this.bodyEl.innerHTML =
			'<div class="zora-settings-grid">' +
				'<article class="bento-card zora-set-card" id="zora-sig-mgr-card" style="grid-column:1 / -1;">' +
					'<div class="card-head">' +
						'<div style="min-width:0;flex:1;">' +
							'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
								'<h2 class="card-title">' + esc(L('应用特征库', 'App Signatures')) + '</h2>' +
								'<span class="badge-pill is-accent tabular" id="zora-app-seed-count">' + esc(L('已加载 ' + apps.length + ' 个应用', apps.length + ' apps')) + '</span>' +
								'<span class="badge-pill tabular" id="zora-app-custom-count"></span>' +
							'</div>' +
							'<p class="zora-card-desc">' + esc(L('管理内置与自定义应用识别特征（域名、IP/CIDR、端口），实时连接页「归类」的规则也会汇总在此', 'Manage built-in & custom AppID signatures (domain, IP/CIDR, port); rules classified from Live Flows appear here')) + '</p>' +
						'</div>' +
						'<div class="zora-btn-row">' +
							'<button type="button" class="btn-tactile" id="zora-sig-add-toggle">+ ' + esc(L('新增特征', 'Add Signature')) + '</button>' +
							'<button type="button" class="btn-tactile is-primary" id="zora-app-seed-btn">' + esc(L('同步特征库', 'Sync Presets')) + '</button>' +
						'</div>' +
					'</div>' +
					'<div class="zora-sig-add-panel" id="zora-sig-add-panel" hidden>' +
						'<div class="zora-form-grid-2">' +
							'<label class="zora-field"><span>' + esc(L('应用名称（可输入新名称或选已有应用）', 'App Name (new or existing)')) + '</span><input type="text" class="zora-input" id="zora-sig-name" list="zora-sig-apps-dl" placeholder="' + esc(L('如：我的 NAS / Steam / 企业微信', 'e.g. My NAS / Steam')) + '"><datalist id="zora-sig-apps-dl">' + apps.slice(0, 300).map(function(a) { return '<option value="' + esc(a.name) + '">'; }).join('') + '</datalist></label>' +
							'<label class="zora-field"><span>' + esc(L('域名 / 主机关键字', 'Domain / Host Keyword')) + '</span><input type="text" class="zora-input mono" id="zora-sig-host" placeholder="' + esc(L('如：example.com 或 bilivideo', 'e.g. example.com')) + '"></label>' +
						'</div>' +
						'<div class="zora-form-grid-3">' +
							'<label class="zora-field"><span>' + esc(L('IP / CIDR（可选）', 'IP / CIDR (optional)')) + '</span><input type="text" class="zora-input mono" id="zora-sig-ip" placeholder="1.2.3.4 / 10.0.0.0/24"></label>' +
							'<label class="zora-field"><span>' + esc(L('协议', 'Protocol')) + '</span><select class="zora-select" id="zora-sig-proto"><option value="">' + esc(L('全部 (TCP/UDP)', 'Any')) + '</option><option value="tcp">TCP</option><option value="udp">UDP</option></select></label>' +
							'<label class="zora-field"><span>' + esc(L('目标端口（可选）', 'Port / Range (optional)')) + '</span><input type="text" class="zora-input mono" id="zora-sig-dport" placeholder="443 / 27015-27030"></label>' +
						'</div>' +
						'<div class="zora-btn-row">' +
							'<button type="button" class="btn-tactile is-primary" id="zora-sig-save-btn">' + esc(L('保存特征', 'Save Signature')) + '</button>' +
							'<button type="button" class="btn-ghost" id="zora-sig-cancel-btn">' + esc(L('收起', 'Cancel')) + '</button>' +
						'</div>' +
					'</div>' +
					'<div class="zora-sig-toolbar">' +
						'<div class="seg-control" id="zora-sig-filter-seg" role="group">' +
							'<button type="button" class="seg-btn" data-sig-flt="custom">' + esc(L('自定义 / 手动', 'Custom')) + '</button>' +
							'<button type="button" class="seg-btn" data-sig-flt="all">' + esc(L('全部', 'All')) + '</button>' +
							'<button type="button" class="seg-btn" data-sig-flt="builtin">' + esc(L('内置', 'Built-in')) + '</button>' +
						'</div>' +
						'<input type="search" class="zora-input zora-sig-search" id="zora-sig-search" placeholder="' + esc(L('搜索应用名称…', 'Search app name...')) + '">' +
					'</div>' +
					'<div class="zora-sig-list" id="zora-sig-list"></div>' +
				'</article>' +

				'<article class="bento-card zora-set-card">' +
					'<div class="card-head">' +
						'<div style="min-width:0;flex:1;">' +
							'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
								'<h2 class="card-title">' + esc(L('游戏优先', 'Game UDP')) + '</h2>' +
								'<span class="badge-pill tabular' + (hitTotal > 0 ? ' is-ok' : '') + '" title="nft chain inet zora_tag post">' + hitTotal + ' packets</span>' +
								'<button type="button" class="btn-ghost is-xs" id="zora-q-game-help-btn" aria-expanded="false" aria-controls="zora-q-game-guide">' + esc(L('? 语法', '? Syntax')) + '</button>' +
							'</div>' +
							'<p class="zora-card-desc">' + esc(L('每台设备可独立选择 AND/OR 匹配与端口表达式（支持 | / & / !443 / tcp: / len<N）；命中后标记 EF 进入 QoSmate 1:11', 'Per-device AND/OR matching and port expressions (supports | / & / !443 / tcp: / len<N); hits are tagged EF for QoSmate 1:11')) + '</p>' +
						'</div>' +
						'<button type="button" class="zora-switch" id="zora-q-game-sw" role="switch" aria-checked="' + String(!!g.enabled) + '"></button>' +
					'</div>' +
					'<div class="zora-set-stack">' +
						'<div class="zora-game-guide" id="zora-q-game-guide" hidden>' + renderGameGuideHtml() + '</div>' +
						'<div class="zora-list-stack" id="zora-q-game-devs">' + gDevRows + '</div>' +
						'<div class="zora-inline-form">' +
							'<select class="zora-select" id="zora-q-game-pick"><option value="">' + esc(L('快速追加局域网设备…', 'Quick-add LAN device...')) + '</option>' + devOpts + '</select>' +
							'<button type="button" class="btn-tactile" id="zora-q-game-add">+ ' + esc(L('添加设备', 'Add Device')) + '</button>' +
						'</div>' +
						'<label class="zora-field"><span>' + esc(L('刷新周期 (3-300 秒)', 'Refresh Interval (3-300s)')) + '</span><input type="number" class="zora-input" id="zora-q-game-iv" min="3" max="300" value="' + esc(g.interval || 10) + '"></label>' +
						'<div class="zora-btn-row">' +
							'<button type="button" class="btn-tactile is-primary" id="zora-q-game-save">' + esc(L('保存游戏优先', 'Save Game QoS')) + '</button>' +
							'<button type="button" class="btn-ghost is-sm" id="zora-q-game-dry">' + esc(L('试运行', 'Dry Run')) + '</button>' +
						'</div>' +
						'<div class="zora-game-dry-box" id="zora-q-game-dry-box" hidden></div>' +
					'</div>' +
				'</article>' +

				'<article class="bento-card zora-set-card">' +
					'<div class="card-head"><div><h2 class="card-title">' + esc(L('DSCP 规则', 'DSCP Rules')) + '</h2><p class="zora-card-desc">' + esc(L('DSCP 仅对直连流量有效；Honk TPROXY 代理流量会以新 skb 重建', 'DSCP applies to direct traffic only; Honk TPROXY opens a fresh outbound skb')) + '</p></div></div>' +
					'<div class="zora-set-stack">' +
						'<div class="zora-form-grid-2">' +
							'<label class="zora-field"><span>' + esc(L('目标设备', 'Device')) + '</span><select class="zora-select" id="zora-q-dev"><option value="">' + esc(L('全部设备', 'All Devices')) + '</option>' + devOpts + '</select></label>' +
							'<label class="zora-field"><span>' + esc(L('识别应用', 'Application')) + '</span><select class="zora-select" id="zora-q-app"><option value="">' + esc(L('全部应用', 'All Apps')) + '</option>' + appOpts + '</select></label>' +
						'</div>' +
						'<div style="display:flex;align-items:flex-end;gap:8px;flex-wrap:wrap;">' +
							'<label class="zora-field" style="flex:1 1 200px;">' +
								'<span>' + esc(L('DSCP 优先级', 'DSCP Class')) + '</span>' +
								'<select class="zora-select" id="zora-q-dscp">' +
									dscpOpts.map(function(o) { return '<option value="' + o.v + '">' + esc(o.l) + '</option>'; }).join('') +
								'</select>' +
							'</label>' +
							'<button type="button" class="btn-tactile is-primary" id="zora-q-add" style="flex-shrink:0;">+ ' + esc(L('添加规则', 'Add Rule')) + '</button>' +
						'</div>' +
						'<div class="zora-list-stack">' +
							(rules.length ? rules.map(function(r) {
								var appDisp = r.app ? (zrpc.stripEmoji(r.app) || r.app) : L('全部应用', 'All Apps');
								return '<div class="zora-compact-row">' +
									'<div class="zora-compact-main">' +
										'<span class="mono" style="font-weight:600;">' + esc(r.ip || L('全部设备', 'All Devices')) + '</span>' +
										'<span>·</span>' +
										'<strong>' + esc(appDisp) + '</strong>' +
										'<span class="badge-pill is-accent mono">' + esc((r.action === 'block' ? 'BLOCK' : (r.dscp || 'cs0')).toUpperCase()) + '</span>' +
										'<span class="zora-muted-note tabular">' + (r.ips || 0) + ' IPs</span>' +
									'</div>' +
									'<button type="button" class="btn-ghost is-danger-txt" data-del-qos="' + esc(r.id) + '">' + esc(L('删除', 'Delete')) + '</button>' +
								'</div>';
							}).join('') : '<div class="zora-empty">' + esc(L('暂无 DSCP 规则', 'No DSCP rules')) + '</div>') +
						'</div>' +
					'</div>' +
				'</article>' +
			'</div>';

		/* ---- Custom Signature Library Manager ---- */
		var sigCustomCnt = function(list) {
			return (list || []).filter(function(a) { return a.custom || (Number(a.manual) || 0) > 0; }).length;
		};
		var sigState = self._sigMgrState || (self._sigMgrState = {
			filter: sigCustomCnt(apps) > 0 ? 'custom' : 'all',
			q: '',
			limit: 24,
			expanded: null,
			sigCache: Object.create(null)
		});
		var refreshSigDatalist = function(list) {
			var dl = document.getElementById('zora-sig-apps-dl');
			if (!dl) return;
			dl.innerHTML = (list || []).map(function(a) {
				return '<option value="' + esc(a.name) + '"></option>';
			}).join('');
		};
		var sigListEl = document.getElementById('zora-sig-list');
		var sigCustomBadge = document.getElementById('zora-app-custom-count');
		var sigAddPanel = document.getElementById('zora-sig-add-panel');
		var sigAddToggle = document.getElementById('zora-sig-add-toggle');
		var sigSearchEl = document.getElementById('zora-sig-search');
		var sigFilterSeg = document.getElementById('zora-sig-filter-seg');

		var updateSigCounts = function() {
			var list = self.qosApps || [];
			var cCnt = sigCustomCnt(list);
			var cntEl = document.getElementById('zora-app-seed-count');
			if (cntEl) cntEl.textContent = L('已加载 ' + list.length + ' 个应用', list.length + ' apps');
			if (sigCustomBadge) {
				sigCustomBadge.textContent = L(cCnt + ' 个自定义/手动', cCnt + ' custom');
				sigCustomBadge.classList.toggle('is-ok', cCnt > 0);
			}
		};

		var packSigCache = function(r) {
			return {
				sigs: (r && Array.isArray(r.sigs)) ? r.sigs : [],
				excluded: (r && Array.isArray(r.excluded)) ? r.excluded : []
			};
		};

		var renderSigDetailHtml = function(appObj, sigs, excluded) {
			excluded = Array.isArray(excluded) ? excluded : [];
			var rows = (sigs || []).map(function(sg) {
				var parts = [];
				if (sg.host) parts.push('<span class="mono">' + esc(sg.host) + '</span>');
				if (sg.ip) parts.push('<span class="badge-pill mono">' + esc(sg.ip) + '</span>');
				if (sg.proto || sg.dport) parts.push('<span class="badge-pill mono">' + esc(((sg.proto || 'any').toUpperCase()) + (sg.dport ? (':' + sg.dport) : '')) + '</span>');
				if (sg.dict) parts.push('<span class="zora-muted-note mono">fp:' + esc(String(sg.dict).slice(0, 20)) + '</span>');
				if (sg.manual) parts.push('<span class="badge-pill is-accent" title="' + esc(L('手动规则优先于内置/订阅规则', 'Manual rule takes priority over built-in/feed rules')) + '">' + esc(L('手动优先', 'Manual')) + '</span>');
				return '<div class="zora-sig-rule-row">' +
					'<div class="zora-sig-rule-main">' + (parts.length ? parts.join(' ') : '<span class="zora-muted-note">-</span>') + '</div>' +
					'<button type="button" class="btn-ghost is-xs is-danger-txt" data-sig-del-app="' + esc(appObj.name) + '" data-sig-del-idx="' + esc(sg.idx) + '">' + esc(L('删除', 'Delete')) + '</button>' +
				'</div>';
			}).join('');
			var exclHtml = excluded.length ? (
				'<div class="zora-sig-rule-row">' +
					'<div class="zora-sig-rule-main">' +
						'<span class="zora-muted-note">' + esc(L('已排除 ' + excluded.length + ' 条内置规则（同步不会复活）', excluded.length + ' built-in rule' + (excluded.length > 1 ? 's' : '') + ' excluded (won\'t return on sync)')) + '</span>' +
					'</div>' +
					'<button type="button" class="micro-pill is-xs" data-sig-restore="' + esc(appObj.name) + '">' + esc(L('恢复默认', 'Restore defaults')) + '</button>' +
				'</div>'
			) : '';
			return '<div class="zora-sig-detail">' +
				(rows || '<div class="zora-muted-note">' + esc(L('该应用当前暂无规则', 'No signatures for this app')) + '</div>') +
				exclHtml +
				'<div class="zora-sig-detail-foot">' +
					'<button type="button" class="micro-pill is-live" data-sig-quick-add="' + esc(appObj.name) + '">+ ' + esc(L('为此应用追加特征', 'Add rule to this app')) + '</button>' +
					(appObj.custom ? '<button type="button" class="btn-ghost is-xs is-danger-txt" data-sig-del-whole="' + esc(appObj.id) + '" data-sig-del-name="' + esc(appObj.name) + '">' + esc(L('删除自定义应用', 'Delete App')) + '</button>' : '') +
				'</div>' +
			'</div>';
		};

		var renderSigList = function() {
			if (!sigListEl) return;
			updateSigCounts();
			if (sigFilterSeg) {
				sigFilterSeg.querySelectorAll('[data-sig-flt]').forEach(function(b) {
					b.classList.toggle('is-active', b.getAttribute('data-sig-flt') === sigState.filter);
				});
			}
			var qStr = String(sigState.q || '').trim().toLowerCase();
			var list = (self.qosApps || []).filter(function(a) {
				var isCustom = !!(a.custom || (Number(a.manual) || 0) > 0);
				if (sigState.filter === 'custom' && !isCustom) return false;
				if (sigState.filter === 'builtin' && isCustom) return false;
				if (qStr) {
					var hay = (String(a.name || '') + ' ' + String(a.class || '')).toLowerCase();
					if (hay.indexOf(qStr) === -1) return false;
				}
				return true;
			});
			// Sort custom/manual first, then by traffic bytes
			list.sort(function(x, y) {
				var xc = (x.custom || (x.manual || 0) > 0) ? 1 : 0;
				var yc = (y.custom || (y.manual || 0) > 0) ? 1 : 0;
				if (xc !== yc) return yc - xc;
				return (Number(y.bytes) || 0) - (Number(x.bytes) || 0);
			});
			if (!list.length) {
				sigListEl.innerHTML = '<div class="zora-empty">' + esc(sigState.filter === 'custom'
					? L('尚未添加自定义特征，点击右上角「+ 新增特征」或在首页「实时连接」点击「归类」即可创建', 'No custom signatures yet — click "+ Add Signature" or classify a flow on Overview')
					: L('无匹配的应用特征', 'No matching applications')) + '</div>';
				return;
			}
			var shown = list.slice(0, sigState.limit);
			var html = shown.map(function(a) {
				var disp = zrpc.stripEmoji(a.name) || a.name;
				var isExp = (sigState.expanded === a.name);
				var mCnt = Number(a.manual) || 0;
				var detailHtml = '';
				if (isExp) {
					var cached = Object.prototype.hasOwnProperty.call(sigState.sigCache, a.name) ? sigState.sigCache[a.name] : null;
					var cachedSigs = Array.isArray(cached) ? cached : (cached && Array.isArray(cached.sigs) ? cached.sigs : null);
					var cachedExcl = (cached && !Array.isArray(cached) && Array.isArray(cached.excluded)) ? cached.excluded : [];
					detailHtml = cachedSigs
						? renderSigDetailHtml(a, cachedSigs, cachedExcl)
						: '<div class="zora-sig-detail"><span class="zora-muted-note">' + esc(L('正在读取特征规则…', 'Loading signatures...')) + '</span></div>';
				}
				return '<div class="zora-sig-item' + (isExp ? ' is-open' : '') + '">' +
					'<div class="zora-compact-row zora-sig-row" data-sig-toggle="' + esc(a.name) + '">' +
						'<div class="zora-compact-main">' +
							'<strong>' + esc(disp) + '</strong>' +
							(a.custom ? '<span class="badge-pill is-ok">' + esc(L('自定义', 'Custom')) + '</span>' : '') +
							(mCnt > 0 ? '<span class="badge-pill is-accent tabular">' + esc(L('手动 ' + mCnt, mCnt + ' manual')) + '</span>' : '') +
							'<span class="zora-muted-note tabular">' + esc(L((a.sigs || 0) + ' 条特征', (a.sigs || 0) + ' rules')) + '</span>' +
						'</div>' +
						'<button type="button" class="micro-pill is-xs' + (isExp ? ' is-active' : '') + '" data-sig-toggle="' + esc(a.name) + '">' + esc(isExp ? L('收起', 'Hide') : L('管理规则', 'Rules')) + '</button>' +
					'</div>' +
					detailHtml +
				'</div>';
			}).join('');
			if (list.length > shown.length) {
				html += '<div style="display:flex;justify-content:center;padding-top:6px;"><button type="button" class="micro-pill" id="zora-sig-more-btn">' + esc(L('加载更多（还有 ' + (list.length - shown.length) + ' 个）', 'Show more (' + (list.length - shown.length) + ' remaining)')) + '</button></div>';
			}
			var prevSigScroll = sigListEl.scrollTop;
			sigListEl.innerHTML = html;
			sigListEl.scrollTop = prevSigScroll;

			var moreBtn = document.getElementById('zora-sig-more-btn');
			if (moreBtn) {
				moreBtn.addEventListener('click', function() {
					sigState.limit += 36;
					renderSigList();
				});
			}
			sigListEl.querySelectorAll('[data-sig-toggle]').forEach(function(el) {
				el.addEventListener('click', function(ev) {
					if (ev.target && ev.target.closest && ev.target.closest('button') && ev.target.closest('button') !== el && el.tagName !== 'BUTTON') return;
					ev.stopPropagation();
					var nm = el.getAttribute('data-sig-toggle') || '';
					if (!nm) return;
					if (sigState.expanded === nm) {
						sigState.expanded = null;
						renderSigList();
						return;
					}
					sigState.expanded = nm;
					renderSigList();
					safeCall(zrpc.callSigList(nm)).then(function(r) {
						sigState.sigCache[nm] = packSigCache(r);
						if (sigState.expanded === nm) renderSigList();
					});
				});
			});
			sigListEl.querySelectorAll('[data-sig-quick-add]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var nm = btn.getAttribute('data-sig-quick-add') || '';
					if (sigAddPanel) sigAddPanel.hidden = false;
					var nInp = document.getElementById('zora-sig-name');
					if (nInp) nInp.value = nm;
					if (sigAddPanel && sigAddPanel.scrollIntoView) {
						try { sigAddPanel.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (e) {}
					}
					var hInp = document.getElementById('zora-sig-host');
					if (hInp) hInp.focus();
				});
			});
			sigListEl.querySelectorAll('[data-sig-del-idx]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var nm = btn.getAttribute('data-sig-del-app') || '';
					var idx = btn.getAttribute('data-sig-del-idx') || '';
					zConfirm(L('确认删除应用「' + nm + '」的这条特征规则？', 'Delete this signature rule from "' + nm + '"?'), {
						title: L('删除特征规则', 'Delete Signature'),
						confirmText: L('确认删除', 'Delete'),
						danger: true
					}).then(function(ok) {
						if (!ok) return;
						btn.disabled = true;
						return zrpc.callSigDel(nm, idx).then(function() {
							delete sigState.sigCache[nm];
							return Promise.all([safeCall(zrpc.callAppList()), safeCall(zrpc.callSigList(nm))]);
						}).then(function(res) {
							var newApps = (res[0] && Array.isArray(res[0].apps)) ? res[0].apps : (self.qosApps || []);
							self.qosApps = newApps;
							if (self.qosData) self.qosData.apps = newApps;
							refreshSigDatalist(newApps);
							sigState.sigCache[nm] = packSigCache(res[1]);
							toast(L('已删除该条特征规则', 'Signature deleted'), 'ok');
							renderSigList();
						}).catch(function(e) {
							btn.disabled = false;
							toast(e.message || L('删除失败', 'Delete failed'), 'danger');
						});
					});
				});
			});
			sigListEl.querySelectorAll('[data-sig-restore]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var nm = btn.getAttribute('data-sig-restore') || '';
					if (!nm) return;
					btn.disabled = true;
					zrpc.callSigRestore(nm).then(function() {
						delete sigState.sigCache[nm];
						return Promise.all([safeCall(zrpc.callAppList()), safeCall(zrpc.callSigList(nm))]);
					}).then(function(res) {
						var newApps = (res[0] && Array.isArray(res[0].apps)) ? res[0].apps : (self.qosApps || []);
						self.qosApps = newApps;
						if (self.qosData) self.qosData.apps = newApps;
						refreshSigDatalist(newApps);
						sigState.sigCache[nm] = packSigCache(res[1]);
						toast(L('已恢复「' + nm + '」的默认内置规则', 'Restored default rules for "' + nm + '"'), 'ok');
						renderSigList();
					}).catch(function(e) {
						btn.disabled = false;
						toast(e.message || L('恢复默认规则失败', 'Restore defaults failed'), 'danger');
					});
				});
			});
			sigListEl.querySelectorAll('[data-sig-del-whole]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var id = btn.getAttribute('data-sig-del-whole') || '';
					var nm = btn.getAttribute('data-sig-del-name') || id;
					zConfirm(L('确认删除自定义应用「' + nm + '」及其关联的 QoS 规则？', 'Delete custom app "' + nm + '" and its linked QoS rules?'), {
						title: L('删除自定义应用', 'Delete Custom App'),
						confirmText: L('确认删除', 'Delete'),
						danger: true
					}).then(function(ok) {
						if (!ok) return;
						btn.disabled = true;
						return zrpc.callAppDel(id, 'yes').then(function() {
							sigState.expanded = null;
							delete sigState.sigCache[nm];
							toast(L('已删除自定义应用「' + nm + '」', 'Deleted "' + nm + '"'), 'ok');
							self.renderQos();
						}).catch(function(e) {
							btn.disabled = false;
							toast(e.message || L('删除失败', 'Delete failed'), 'danger');
						});
					});
				});
			});
		};

		if (sigFilterSeg) {
			sigFilterSeg.querySelectorAll('[data-sig-flt]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					sigState.filter = btn.getAttribute('data-sig-flt') || 'all';
					sigState.limit = 24;
					renderSigList();
				});
			});
		}
		if (sigSearchEl) {
			sigSearchEl.value = sigState.q || '';
			sigSearchEl.addEventListener('input', function() {
				sigState.q = sigSearchEl.value || '';
				sigState.limit = 24;
				renderSigList();
			});
		}
		if (sigAddToggle && sigAddPanel) {
			sigAddToggle.addEventListener('click', function() {
				sigAddPanel.hidden = !sigAddPanel.hidden;
				if (!sigAddPanel.hidden) {
					var nInp = document.getElementById('zora-sig-name');
					if (nInp) nInp.focus();
				}
			});
		}
		var sigCancelBtn = document.getElementById('zora-sig-cancel-btn');
		if (sigCancelBtn && sigAddPanel) {
			sigCancelBtn.addEventListener('click', function() { sigAddPanel.hidden = true; });
		}
		var sigSaveBtn = document.getElementById('zora-sig-save-btn');
		if (sigSaveBtn) {
			sigSaveBtn.addEventListener('click', function() {
				var nm = (document.getElementById('zora-sig-name') && document.getElementById('zora-sig-name').value || '').trim();
				var host = (document.getElementById('zora-sig-host') && document.getElementById('zora-sig-host').value || '').trim();
				var ip = (document.getElementById('zora-sig-ip') && document.getElementById('zora-sig-ip').value || '').trim();
				var proto = (document.getElementById('zora-sig-proto') && document.getElementById('zora-sig-proto').value || '').trim();
				var dport = (document.getElementById('zora-sig-dport') && document.getElementById('zora-sig-dport').value || '').trim();
				if (!nm) { toast(L('请输入应用名称', 'App name required'), 'warn'); return; }
				if (!host && !ip && !dport) { toast(L('请至少填写域名、IP 或端口之一', 'Provide at least domain, IP, or port'), 'warn'); return; }
				sigSaveBtn.disabled = true;
				zrpc.callSigAdd(nm, proto, dport, host, ip).then(function(r) {
					var finalName = (r && r.name) || nm;
					delete sigState.sigCache[finalName];
					sigState.filter = 'custom';
					sigState.q = '';
					if (sigSearchEl) sigSearchEl.value = '';
					sigState.expanded = finalName;
					['zora-sig-host', 'zora-sig-ip', 'zora-sig-dport'].forEach(function(id) {
						var el = document.getElementById(id);
						if (el) el.value = '';
					});
					return Promise.all([safeCall(zrpc.callAppList()), safeCall(zrpc.callSigList(finalName))]).then(function(res) {
						var newApps = (res[0] && Array.isArray(res[0].apps)) ? res[0].apps : (self.qosApps || []);
						self.qosApps = newApps;
						if (self.qosData) self.qosData.apps = newApps;
						refreshSigDatalist(newApps);
						sigState.sigCache[finalName] = packSigCache(res[1]);
						var selEl = document.getElementById('zora-q-app');
						if (selEl) {
							var prev = selEl.value;
							selEl.innerHTML = '<option value="">' + esc(L('全部应用', 'All Apps')) + '</option>' + buildAppOpts(newApps);
							if (prev) selEl.value = prev;
						}
						toast(L('已保存特征到「' + finalName + '」', 'Saved signature to "' + finalName + '"'), 'ok');
						renderSigList();
					});
				}).catch(function(e) {
					toast(e.message || L('保存特征失败', 'Save signature failed'), 'danger');
				}).finally(function() {
					sigSaveBtn.disabled = false;
				});
			});
		}
		renderSigList();

		var seedBtn = document.getElementById('zora-app-seed-btn');
		if (seedBtn) {
			seedBtn.addEventListener('click', function() {
				seedBtn.disabled = true;
				seedBtn.textContent = L('同步中…', 'Syncing...');
				var seedRes = {};
				zrpc.callAppSeed().then(function(r) {
					seedRes = r || {};
					return safeCall(zrpc.callAppList());
				}).then(function(appRes) {
					var newApps = (appRes && Array.isArray(appRes.apps)) ? appRes.apps : (self.qosApps || []);
					if (self.qosData) self.qosData.apps = newApps;
					self.qosApps = newApps;
					var cntEl = document.getElementById('zora-app-seed-count');
					var totalApps = seedRes.total || newApps.length || 0;
					if (cntEl) cntEl.textContent = L('已加载 ' + totalApps + ' 个应用', totalApps + ' apps loaded');
					var selEl = document.getElementById('zora-q-app');
					if (selEl) {
						var prev = selEl.value;
						selEl.innerHTML = '<option value="">' + esc(L('全部应用', 'All Apps')) + '</option>' + buildAppOpts(newApps);
						if (prev) selEl.value = prev;
					}
					sigState.sigCache = Object.create(null);
					refreshSigDatalist(newApps);
					renderSigList();
					toast(L('已同步 ' + (seedRes.seeded || 98) + ' 项特征（共 ' + totalApps + ' 个应用）', 'Synced ' + (seedRes.seeded || 98) + ' signatures (' + totalApps + ' apps total)'), 'ok');
				}).catch(function(e) {
					toast(e.message || L('同步特征库失败', 'Signature sync failed'), 'danger');
				}).finally(function() {
					seedBtn.disabled = false;
					seedBtn.textContent = L('同步特征库', 'Sync Presets');
				});
			});
		}

		var gSw = document.getElementById('zora-q-game-sw');
		if (gSw) {
			gSw.addEventListener('click', function() {
				var next = gSw.getAttribute('aria-checked') !== 'true';
				gSw.setAttribute('aria-checked', String(next));
			});
		}

		var gDevList = document.getElementById('zora-q-game-devs');
		var gHelpBtn = document.getElementById('zora-q-game-help-btn');
		var gGuideEl = document.getElementById('zora-q-game-guide');
		var gDryBox = document.getElementById('zora-q-game-dry-box');
		var lastFocusedGameItem = null;

		var updateGameDevPreview = function(item) {
			if (!item) return null;
			var mEl = item.querySelector('[data-f="mode"]');
			var mlEl = item.querySelector('[data-f="maxlen"]');
			var ptEl = item.querySelector('[data-f="ports"]');
			var pvEl = item.querySelector('[data-game-preview]');
			var mode = normGameMode(mEl ? mEl.value : 'or');
			var pv = parseGameExprPreview(mode, mlEl ? mlEl.value : '512', ptEl ? ptEl.value : '');
			if (pvEl) {
				pvEl.classList.toggle('is-err', !pv.ok);
				pvEl.classList.toggle('is-ok', !!(pv.ok && pv.rules && pv.rules.length));
				pvEl.innerHTML = renderGamePreviewInner(pv);
			}
			return pv;
		};
		var syncGameDevMode = function(item) {
			if (!item) return;
			var mEl = item.querySelector('[data-f="mode"]');
			var mlEl = item.querySelector('[data-f="maxlen"]');
			var ptEl = item.querySelector('[data-f="ports"]');
			var mode = normGameMode(mEl ? mEl.value : 'or');
			if (mlEl) mlEl.disabled = (mode === 'ports');
			if (ptEl) {
				ptEl.disabled = (mode === 'small');
				ptEl.placeholder = gamePortPlaceholder(mode);
			}
			updateGameDevPreview(item);
		};
		var bindGameDevRow = function(scope) {
			var root = scope || document;
			var items = root.classList && root.classList.contains('zora-game-dev-item')
				? [root]
				: root.querySelectorAll('.zora-game-dev-item');
			items.forEach(function(item) {
				item.addEventListener('focusin', function() {
					lastFocusedGameItem = item;
				});
				var delBtn = item.querySelector('[data-del-game-dev]');
				if (delBtn) {
					delBtn.addEventListener('click', function() {
						if (lastFocusedGameItem === item) lastFocusedGameItem = null;
						item.remove();
					});
				}
				var mEl = item.querySelector('[data-f="mode"]');
				if (mEl) {
					mEl.addEventListener('change', function() { syncGameDevMode(item); });
				}
				var mlEl = item.querySelector('[data-f="maxlen"]');
				if (mlEl) {
					mlEl.addEventListener('input', function() { updateGameDevPreview(item); });
					mlEl.addEventListener('change', function() { updateGameDevPreview(item); });
				}
				var ptEl = item.querySelector('[data-f="ports"]');
				if (ptEl) {
					ptEl.addEventListener('input', function() { updateGameDevPreview(item); });
					ptEl.addEventListener('change', function() { updateGameDevPreview(item); });
				}
			});
		};
		bindGameDevRow(gDevList);

		var addGameDev = function(ip) {
			if (!gDevList || !self.gameDevRow) return null;
			if (ip) {
				var exists = Array.prototype.some.call(gDevList.querySelectorAll('[data-f="ip"]'), function(inp) {
					return inp.value.trim() === ip;
				});
				if (exists) {
					toast(L('该设备已在列表中: ', 'Device already listed: ') + ip, 'info');
					return null;
				}
			}
			var tmp = document.createElement('div');
			tmp.innerHTML = self.gameDevRow({ ip: ip || '' });
			var item = tmp.firstChild;
			gDevList.appendChild(item);
			bindGameDevRow(item);
			return item;
		};

		if (gHelpBtn && gGuideEl) {
			gHelpBtn.addEventListener('click', function() {
				var nextOpen = gGuideEl.hidden;
				gGuideEl.hidden = !nextOpen;
				gHelpBtn.setAttribute('aria-expanded', String(nextOpen));
				gHelpBtn.classList.toggle('is-active', nextOpen);
			});
			gGuideEl.querySelectorAll('.zora-game-ex-chip').forEach(function(chip) {
				chip.addEventListener('click', function() {
					var expr = chip.getAttribute('data-game-ex') || '';
					var sugMode = chip.getAttribute('data-game-ex-mode') || 'and';
					var target = (lastFocusedGameItem && gDevList && gDevList.contains(lastFocusedGameItem))
						? lastFocusedGameItem
						: null;
					if (!target && gDevList) {
						var allItems = gDevList.querySelectorAll('.zora-game-dev-item');
						for (var i = 0; i < allItems.length; i++) {
							var ms = allItems[i].querySelector('[data-f="mode"]');
							if (ms && normGameMode(ms.value) !== 'small') {
								target = allItems[i];
								break;
							}
						}
						if (!target && allItems.length) target = allItems[0];
					}
					if (!target) target = addGameDev('');
					if (!target) return;
					var mSel = target.querySelector('[data-f="mode"]');
					if (mSel && normGameMode(mSel.value) === 'small') {
						mSel.value = sugMode;
						mSel.dispatchEvent(new Event('change', { bubbles: true }));
					} else {
						syncGameDevMode(target);
					}
					var ptInp = target.querySelector('[data-f="ports"]');
					if (ptInp) {
						ptInp.value = expr;
						ptInp.focus();
					}
					lastFocusedGameItem = target;
					updateGameDevPreview(target);
				});
			});
		}

		var gPick = document.getElementById('zora-q-game-pick');
		if (gPick) {
			gPick.addEventListener('change', function() {
				if (!gPick.value) return;
				addGameDev(gPick.value);
				gPick.value = '';
			});
		}
		var gAdd = document.getElementById('zora-q-game-add');
		if (gAdd) gAdd.addEventListener('click', function() { addGameDev(''); });

		var collectGameQosPayload = function() {
			var en = gSw && gSw.getAttribute('aria-checked') === 'true' ? '1' : '0';
			var iv = (document.getElementById('zora-q-game-iv') || {}).value;
			iv = iv != null ? String(iv).trim() : '';
			if (iv && (!/^\d+$/.test(iv) || Number(iv) < 3 || Number(iv) > 300)) {
				toast(L('刷新周期需为 3-300 秒的整数', 'Refresh interval must be an integer between 3 and 300'), 'danger');
				return null;
			}
			var devsArr = [];
			var seenIp = Object.create(null);
			var items = gDevList ? gDevList.querySelectorAll('.zora-game-dev-item') : [];
			for (var i = 0; i < items.length; i++) {
				var item = items[i];
				var get = function(f) { var el = item.querySelector('[data-f="' + f + '"]'); return el ? el.value.trim() : ''; };
				var ip = get('ip');
				if (!ip) continue;
				if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(ip) || ip.split('.').some(function(o) { return Number(o) > 255; })) {
					toast(L('无效的 IPv4 地址: ', 'Invalid IPv4 address: ') + ip, 'danger');
					var ipEl = item.querySelector('[data-f="ip"]');
					if (ipEl) ipEl.focus();
					return null;
				}
				if (seenIp[ip]) {
					toast(L('重复的设备 IP: ', 'Duplicate device IP: ') + ip, 'danger');
					return null;
				}
				seenIp[ip] = true;
				var mode = normGameMode(get('mode'));
				var maxLenStr = get('maxlen');
				var maxLenNum = 512;
				if (mode !== 'ports') {
					if (!/^\d+$/.test(maxLenStr) || Number(maxLenStr) > 1500) {
						toast(L('小包阈值需为 0-1500 的整数: ', 'Threshold must be an integer 0-1500: ') + ip, 'danger');
						var mlEl = item.querySelector('[data-f="maxlen"]');
						if (mlEl) mlEl.focus();
						return null;
					}
					maxLenNum = Number(maxLenStr);
				} else if (/^\d+$/.test(maxLenStr) && Number(maxLenStr) <= 1500) {
					maxLenNum = Number(maxLenStr);
				}
				var rawPorts = mode === 'small' ? '' : get('ports');
				if (mode !== 'small') {
					var pv = updateGameDevPreview(item);
					if (pv && !pv.ok) {
						toast(ip + ': ' + pv.error, 'danger');
						var ptEl = item.querySelector('[data-f="ports"]');
						if (ptEl) ptEl.focus();
						return null;
					}
				}
				devsArr.push({ ip: ip, mode: mode, max_len: maxLenNum, extra_ports: rawPorts });
			}
			return { enabled: en, devices: devsArr, interval: iv };
		};

		var renderGameDryBox = function(valid, badgeText, preText) {
			if (!gDryBox) return;
			gDryBox.innerHTML =
				'<div class="zora-game-dry-head">' +
					'<span class="badge-pill tabular ' + (valid ? 'is-ok' : 'is-danger') + '">' + esc(badgeText) + '</span>' +
					'<button type="button" class="btn-ghost is-xs" data-game-dry-hide="1">' + esc(L('收起', 'Hide')) + '</button>' +
				'</div>' +
				'<pre class="zora-ad-dry-pre mono">' + esc(preText) + '</pre>';
			gDryBox.hidden = false;
			var hideBtn = gDryBox.querySelector('[data-game-dry-hide]');
			if (hideBtn) {
				hideBtn.addEventListener('click', function() { gDryBox.hidden = true; });
			}
		};

		var gSave = document.getElementById('zora-q-game-save');
		if (gSave) {
			gSave.addEventListener('click', function() {
				var p = collectGameQosPayload();
				if (!p) return;
				gSave.disabled = true;
				zrpc.callGameQosSet(p.enabled, p.devices, '', p.interval, '').then(function() {
					toast(L('已保存并更新 QoS 标签链', 'Game QoS saved and nft chain updated'), 'ok');
					self.renderQos();
				}).catch(function(e) {
					gSave.disabled = false;
					toast(e.message || L('保存失败', 'Save failed'), 'danger');
				});
			});
		}

		var gDry = document.getElementById('zora-q-game-dry');
		if (gDry) {
			gDry.addEventListener('click', function() {
				var p = collectGameQosPayload();
				if (!p) return;
				var origTxt = gDry.textContent;
				gDry.disabled = true;
				gDry.textContent = L('校验中…', 'Checking...');
				zrpc.callGameQosSet(p.enabled, p.devices, '', p.interval, '1').then(function(res) {
					res = res || {};
					var gRules = Array.isArray(res.game_rules) ? res.game_rules : [];
					var valid = res.nft_valid !== false;
					var errMsg = res.nft_error ? String(res.nft_error).trim() : '';
					var badgeText = valid
						? L('✓ nft -c 校验通过 (' + gRules.length + ' 条规则)', '✓ nft -c valid (' + gRules.length + ' rules)')
						: L('✗ nft -c 失败: ' + (errMsg.split('\n')[0] || 'syntax error'), '✗ nft -c failed: ' + (errMsg.split('\n')[0] || 'syntax error'));
					var preLines = [];
					if (!valid && errMsg) preLines.push(errMsg);
					if (gRules.length) {
						if (preLines.length) preLines.push('');
						preLines.push(gRules.join('\n'));
					} else if (valid) {
						preLines.push(p.enabled === '0'
							? L('（游戏优先开关未开启，不会生成 nft 规则）', '(Game QoS switch is off; 0 nft rules generated)')
							: L('（当前配置不会生成游戏优先 nft 规则）', '(No game QoS nft rules generated for current config)'));
					}
					renderGameDryBox(valid, badgeText, preLines.join('\n'));
				}).catch(function(e) {
					var msg = (e && e.message) ? String(e.message) : L('试运行失败', 'Dry run failed');
					renderGameDryBox(false, L('✗ nft -c 失败: ' + msg.split('\n')[0], '✗ nft -c failed: ' + msg.split('\n')[0]), msg);
					toast(msg, 'danger');
				}).finally(function() {
					gDry.disabled = false;
					gDry.textContent = origTxt;
				});
			});
		}

		var qAdd = document.getElementById('zora-q-add');
		if (qAdd) {
			qAdd.addEventListener('click', function() {
				var ip = document.getElementById('zora-q-dev').value;
				var app = document.getElementById('zora-q-app').value;
				var dscp = document.getElementById('zora-q-dscp').value;
				if (!ip && !app) { toast(L('请至少选择一个设备或应用', 'Select at least a device or an app'), 'warn'); return; }
				qAdd.disabled = true;
				zrpc.callQosAdd(ip, app, dscp).then(function(res) {
					if (res && res.success === false) throw new Error(res.error || L('添加失败', 'Add failed'));
					toast(L('已添加 DSCP 规则', 'DSCP rule added'), 'ok');
					self.renderQos();
				}).catch(function(e) {
					qAdd.disabled = false;
					toast(e.message || L('添加失败', 'Add failed'), 'danger');
				});
			});
		}

		this.bodyEl.querySelectorAll('[data-del-qos]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var id = btn.getAttribute('data-del-qos');
				btn.disabled = true;
				zrpc.callQosDel(id).then(function() {
					toast(L('已移除 DSCP 规则', 'DSCP rule deleted'), 'ok');
					self.renderQos();
				}).catch(function(e) {
					btn.disabled = false;
					toast(e.message || L('删除失败', 'Delete failed'), 'danger');
				});
			});
		});
	},

	/* ======================================================================
	   SECTION 5: WIREGUARD (WG-HOME SING-BOX ENDPOINT)
	   ====================================================================== */
	renderWg: function() {
		var self = this;
		this.bodyEl.innerHTML = '<div class="bento-card" style="padding:28px;display:grid;place-items:center;"><div class="spinning">' + esc(L('正在读取 wg-home 节点状态…', 'Loading wg-home status...')) + '</div></div>';
		safeCall(zrpc.callWgGet()).then(function(res) {
			if (self.section !== 'wg') return;
			self.wgData = res || {};
			self.paintWg();
		});
	},

	paintWg: function() {
		var self = this;
		var d = this.wgData || {};
		if (d.success === false) {
			this.bodyEl.innerHTML = '<div class="bento-card"><div class="alert-message warning"><h4>' + esc(L('WireGuard 端点未就绪', 'WireGuard Endpoint Not Ready')) + '</h4><p>' + esc(d.error || L('无法读取 wg-home 配置', 'Unable to read wg-home config')) + '</p></div></div>';
			return;
		}
		var running = !!d.service_running;
		var listening = !!d.listening;
		var peers = d.peers || [];
		var addr0 = (d.addresses || [])[0] || '';
		var epHost = d.endpoint_host || window.location.hostname || '192.168.1.5';
		var endpoint = epHost + (d.listen_port ? ':' + d.listen_port : '');
		var svcStatus = !running ? L('已停止', 'Stopped') : (listening ? L('UDP 监听中', 'Listening') : L('未监听', 'Not Listening'));

		this.bodyEl.innerHTML =
			'<div class="zora-settings-grid">' +
				'<article class="bento-card zora-set-card">' +
					'<div class="card-head">' +
						'<div><h2 class="card-title">' + esc(L('服务端', 'Server')) + '</h2><p class="zora-card-desc mono">' + esc(endpoint) + ' · ' + esc(d.version || 'sing-box') + '</p></div>' +
						'<span class="badge-pill ' + (listening ? 'is-ok' : (running ? 'is-warn' : 'is-danger')) + '">' + esc(svcStatus) + '</span>' +
					'</div>' +
					'<div class="zora-set-stack">' +
						'<div class="zora-btn-row">' +
							'<button type="button" class="btn-tactile is-primary" data-wg-svc="start" ' + (running ? 'disabled' : '') + '>' + esc(L('启动', 'Start')) + '</button>' +
							'<button type="button" class="btn-tactile" data-wg-svc="restart">' + esc(L('重启', 'Restart')) + '</button>' +
							'<button type="button" class="btn-ghost is-danger-txt" data-wg-svc="stop" ' + (!running ? 'disabled' : '') + '>' + esc(L('停止', 'Stop')) + '</button>' +
							'<label class="zora-check-pill' + (d.enabled ? ' is-on' : '') + '" style="margin-left:auto;"><input type="checkbox" id="zora-wg-boot" ' + (d.enabled ? 'checked' : '') + '><span>' + esc(L('开机自启', 'Autostart')) + '</span></label>' +
						'</div>' +
						'<div class="zora-form-grid-3 zora-form-grid-wg" style="grid-template-columns:minmax(0,1fr) minmax(0,1.6fr) minmax(0,1fr);">' +
							'<label class="zora-field"><span>' + esc(L('监听端口', 'Listen Port')) + '</span><input type="number" class="zora-input mono" id="zora-wg-port" value="' + esc(d.listen_port || '') + '"></label>' +
							'<label class="zora-field"><span>' + esc(L('隧道网段 (CIDR)', 'Tunnel CIDR')) + '</span><input type="text" class="zora-input mono" id="zora-wg-addr" value="' + esc(addr0) + '"></label>' +
							'<label class="zora-field"><span>MTU</span><input type="number" class="zora-input mono" id="zora-wg-mtu" value="' + esc(d.mtu != null ? d.mtu : '') + '" placeholder="' + esc(L('默认', 'Default')) + '"></label>' +
						'</div>' +
						'<div class="switch-row">' +
							'<div class="switch-info"><span class="switch-title">' + esc(L('服务端公钥', 'Server Public Key')) + '</span><span class="switch-desc mono"' + (d.server_public_key ? (' data-wg-copy-pk="' + esc(d.server_public_key) + '" title="' + esc(d.server_public_key + ' · ' + L('点击复制公钥', 'Click to copy public key')) + '" role="button" tabindex="0" style="word-break:break-all;cursor:pointer;"') : ' style="word-break:break-all;"') + '>' + esc(d.server_public_key || '-') + '</span></div>' +
							'<button type="button" class="btn-ghost" ' + (d.server_public_key ? ('data-wg-copy-pk="' + esc(d.server_public_key) + '"') : 'disabled') + ' style="flex-shrink:0;">' + esc(zi18n.t('common.copy')) + '</button>' +
						'</div>' +
						'<div class="zora-btn-row">' +
							'<button type="button" class="btn-tactile is-primary" id="zora-wg-save-cfg">' + esc(L('保存参数', 'Save Config')) + '</button>' +
						'</div>' +
					'</div>' +
				'</article>' +

				'<article class="bento-card zora-set-card">' +
					'<div class="card-head">' +
						'<div><div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;"><h2 class="card-title">' + esc(L('节点管理', 'Peers')) + '</h2><span class="badge-pill tabular">' + peers.length + '</span></div><p class="zora-card-desc">' + esc(L('新建节点自动分配隧道 IP 并生成配置文件与二维码', 'New peers receive an automatic tunnel IP, config, and QR code')) + '</p></div>' +
					'</div>' +
					'<div class="zora-set-stack">' +
						'<div class="zora-inline-form">' +
							'<input type="text" class="zora-input" id="zora-wg-new-name" placeholder="' + esc(L('新设备名称 (如 iPhone-16, MacBook)', 'Peer name (e.g. iPhone-16, MacBook)')) + '">' +
							'<button type="button" class="btn-tactile is-primary" id="zora-wg-add">+ ' + esc(L('新建节点', 'Add Peer')) + '</button>' +
						'</div>' +
						'<div class="zora-list-stack">' +
							(peers.length ? peers.map(function(p) {
								var pk = p.public_key || '';
								var shortPk = pk.length > 20 ? (pk.slice(0, 10) + '…' + pk.slice(-6)) : pk;
								var hasKey = !!(pk && self.cache.wgConfigs[pk]);
								return '<div class="zora-wg-peer-card">' +
									'<div class="zora-wg-peer-top">' +
										'<div style="min-width:0;flex:1 1 150px;display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' +
											'<strong style="min-width:0;overflow-wrap:anywhere;">' + esc(zrpc.stripEmoji(p.name) || L('未命名节点', 'Unnamed Peer')) + '</strong>' +
											'<span class="badge-pill is-accent mono">' + esc(p.tunnel_ip || '-') + '</span>' +
										'</div>' +
										'<div class="zora-btn-row" style="gap:4px;flex-shrink:0;">' +
											'<button type="button" class="btn-tactile is-primary is-sm" data-wg-qr="' + esc(pk) + '">' + esc(hasKey ? L('QR / 配置', 'QR / Config') : L('配置', 'Config')) + '</button>' +
											'<button type="button" class="btn-ghost is-sm" data-wg-rename="' + esc(pk) + '">' + esc(L('改名', 'Rename')) + '</button>' +
											'<button type="button" class="btn-ghost is-sm" data-wg-ips="' + esc(pk) + '">' + esc(L('路由段', 'AllowedIPs')) + '</button>' +
											'<button type="button" class="btn-ghost is-sm is-danger-txt" data-wg-del="' + esc(pk) + '">' + esc(L('删除', 'Delete')) + '</button>' +
										'</div>' +
									'</div>' +
									'<div class="zora-muted-note mono">' + esc(L('公钥', 'Key')) + ': ' +
										(pk
											? ('<span data-wg-copy-pk="' + esc(pk) + '" title="' + esc(pk + ' · ' + L('点击复制公钥', 'Click to copy public key')) + '" role="button" tabindex="0" style="cursor:pointer;text-decoration:underline;text-decoration-style:dotted;text-underline-offset:2px;">' + esc(shortPk) + '</span>')
											: '-') +
										' · AllowedIPs: ' + esc((p.allowed_ips || []).join(', ')) + '</div>' +
									'<div class="zora-wg-inline-edit" data-wg-edit-box="' + esc(pk) + '" hidden></div>' +
								'</div>';
							}).join('') : '<div class="zora-empty">' + esc(L('暂无客户端 Peer', 'No WireGuard peers configured')) + '</div>') +
						'</div>' +
					'</div>' +
				'</article>' +
			'</div>';

		var copyPkText = function(text) {
			if (!text) return;
			var fallback = function() {
				var ta = document.createElement('textarea');
				ta.value = text;
				ta.setAttribute('readonly', '');
				ta.style.position = 'fixed';
				ta.style.top = '-9999px';
				ta.style.left = '-9999px';
				document.body.appendChild(ta);
				ta.select();
				var ok = false;
				try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
				document.body.removeChild(ta);
				toast(ok ? L('已复制公钥', 'Public key copied') : L('复制失败，请手动复制', 'Copy failed, please copy manually'), ok ? 'ok' : 'warn');
			};
			if (navigator.clipboard && navigator.clipboard.writeText) {
				navigator.clipboard.writeText(text).then(function() {
					toast(L('已复制公钥', 'Public key copied'), 'ok');
				}).catch(fallback);
			} else {
				fallback();
			}
		};

		this.bodyEl.querySelectorAll('[data-wg-copy-pk]').forEach(function(el) {
			var trigger = function() {
				copyPkText(el.getAttribute('data-wg-copy-pk'));
			};
			el.addEventListener('click', trigger);
			if (el.tagName !== 'BUTTON') {
				el.addEventListener('keydown', function(ev) {
					if (ev.key === 'Enter' || ev.key === ' ') {
						ev.preventDefault();
						trigger();
					}
				});
			}
		});

		this.bodyEl.querySelectorAll('[data-wg-svc]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var act = btn.getAttribute('data-wg-svc');
				var gate = (act === 'stop')
					? zConfirm(L('确认停止 wg-home 服务？所有远程隧道将断开。', 'Stop wg-home service? All active tunnels will disconnect.'), {
						title: L('停止 WireGuard', 'Stop WireGuard'),
						confirmText: L('停止服务', 'Stop Service'),
						danger: true
					})
					: Promise.resolve(true);
				gate.then(function(ok) {
					if (!ok) return;
					btn.disabled = true;
					toast(L('正在执行 wg-home ' + act + '...', 'Running wg-home ' + act + '...'));
					return zrpc.callWgService(act).then(function(res) {
						if (res && res.success === false) throw new Error(res.error || L('操作失败', 'Operation failed'));
						toast('wg-home ' + act + ' ' + L('完成', 'done'), 'ok');
						self.renderWg();
					}).catch(function(e) {
						toast(e.message || L('操作失败', 'Operation failed'), 'danger');
						self.renderWg();
					});
				});
			});
		});

		var bootChk = document.getElementById('zora-wg-boot');
		if (bootChk) {
			bootChk.addEventListener('change', function() {
				var act = bootChk.checked ? 'enable' : 'disable';
				bootChk.disabled = true;
				zrpc.callWgService(act).then(function(res) {
					if (res && res.success === false) throw new Error(res.error || L('设置失败', 'Update failed'));
					toast(bootChk.checked ? L('已开启 wg-home 开机自启', 'wg-home autostart enabled') : L('已关闭开机自启', 'wg-home autostart disabled'), 'ok');
					self.renderWg();
				}).catch(function(e) {
					toast(e.message || L('操作失败', 'Operation failed'), 'danger');
					self.renderWg();
				});
			});
		}

		var saveCfg = document.getElementById('zora-wg-save-cfg');
		if (saveCfg) {
			saveCfg.addEventListener('click', function() {
				var pVal = document.getElementById('zora-wg-port').value.trim();
				var aVal = document.getElementById('zora-wg-addr').value.trim();
				var mVal = document.getElementById('zora-wg-mtu').value.trim();
				var argP = (pVal !== '' && Number(pVal) !== d.listen_port) ? Number(pVal) : undefined;
				var argA = (aVal !== '' && aVal !== addr0) ? aVal : undefined;
				var argM = (mVal === '' && d.mtu != null) ? '' : ((mVal !== '' && Number(mVal) !== d.mtu) ? Number(mVal) : undefined);
				if (argP === undefined && argA === undefined && argM === undefined) {
					toast(L('配置未发生变化', 'No changes to save'));
					return;
				}
				saveCfg.disabled = true;
				zrpc.callWgSet(argP, argA, argM).then(function(res) {
					if (res && res.success === false) throw new Error(res.error || L('保存失败', 'Save failed'));
					toast(L('WireGuard 服务端配置已更新', 'WireGuard server config updated'), 'ok');
					self.renderWg();
				}).catch(function(e) {
					saveCfg.disabled = false;
					toast(e.message || L('保存失败', 'Save failed'), 'danger');
				});
			});
		}

		var addBtn = document.getElementById('zora-wg-add');
		if (addBtn) {
			addBtn.addEventListener('click', function() {
				var name = (document.getElementById('zora-wg-new-name').value || '').trim();
				addBtn.disabled = true;
				zrpc.callWgAdd(name).then(function(res) {
					if (!res || res.success === false) throw new Error((res && res.error) || L('创建失败', 'Create failed'));
					if (res.public_key && res.config)
						self.cache.wgConfigs[res.public_key] = res.config;
					toast(L('已创建 WireGuard 节点 ', 'Created WireGuard peer ') + (zrpc.stripEmoji(res.name) || ''), 'ok');
					self.showWgModal(zrpc.stripEmoji(res.name) || L('新客户端节点', 'New Peer'), res.config || '', {
						public_key: res.public_key,
						tunnel_ip: (res.address || '').replace(/\/\d+$/, '')
					});
					self.renderWg();
				}).catch(function(e) {
					addBtn.disabled = false;
					toast(e.message || L('创建失败', 'Create failed'), 'danger');
				});
			});
		}

		var findEditBox = function(pk) {
			var boxes = self.bodyEl.querySelectorAll('[data-wg-edit-box]');
			for (var i = 0; i < boxes.length; i++) {
				if (boxes[i].getAttribute('data-wg-edit-box') === pk) return boxes[i];
			}
			return null;
		};

		this.bodyEl.querySelectorAll('[data-wg-qr]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var pk = btn.getAttribute('data-wg-qr');
				var peer = peers.find(function(x) { return x.public_key === pk; }) || {};
				var cached = self.cache.wgConfigs[pk] || '';
				var tmpl = cached || zrpc.buildWgTemplate(d, peer, endpoint);
				self.showWgModal(zrpc.stripEmoji(peer.name) || peer.tunnel_ip || L('WireGuard 节点', 'WireGuard Peer'), tmpl, peer, !cached);
			});
		});

		this.bodyEl.querySelectorAll('[data-wg-rename]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var pk = btn.getAttribute('data-wg-rename');
				var peer = peers.find(function(x) { return x.public_key === pk; }) || {};
				var box = findEditBox(pk);
				if (!box) return;
				box.hidden = false;
				box.innerHTML =
					'<div class="zora-inline-form" style="margin-top:8px;">' +
						'<input type="text" class="zora-input" value="' + esc(zrpc.stripEmoji(peer.name) || '') + '" placeholder="' + esc(L('节点名称', 'Peer name')) + '">' +
						'<button type="button" class="btn-tactile is-primary">' + esc(L('保存', 'Save')) + '</button>' +
						'<button type="button" class="btn-ghost">' + esc(L('取消', 'Cancel')) + '</button>' +
					'</div>';
				var inp = box.querySelector('input');
				box.querySelector('.btn-tactile').addEventListener('click', function() {
					zrpc.callWgRename(pk, inp.value.trim()).then(function() {
						toast(L('节点已重命名', 'Peer renamed'), 'ok');
						self.renderWg();
					}).catch(function(e) { toast(e.message || L('操作失败', 'Operation failed'), 'danger'); });
				});
				box.querySelector('.btn-ghost').addEventListener('click', function() { box.hidden = true; });
			});
		});

		this.bodyEl.querySelectorAll('[data-wg-ips]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var pk = btn.getAttribute('data-wg-ips');
				var peer = peers.find(function(x) { return x.public_key === pk; }) || {};
				var box = findEditBox(pk);
				if (!box) return;
				box.hidden = false;
				box.innerHTML =
					'<div class="zora-inline-form" style="margin-top:8px;">' +
						'<input type="text" class="zora-input mono" value="' + esc((peer.allowed_ips || []).join(', ')) + '" placeholder="' + esc(L('例如 10.66.66.2/32', 'e.g. 10.66.66.2/32')) + '">' +
						'<button type="button" class="btn-tactile is-primary">' + esc(L('更新 AllowedIPs', 'Update AllowedIPs')) + '</button>' +
						'<button type="button" class="btn-ghost">' + esc(L('取消', 'Cancel')) + '</button>' +
					'</div>';
				var inp = box.querySelector('input');
				box.querySelector('.btn-tactile').addEventListener('click', function() {
					zrpc.callWgPeerIps(pk, inp.value.trim()).then(function() {
						toast(L('已更新 AllowedIPs', 'AllowedIPs updated'), 'ok');
						self.renderWg();
					}).catch(function(e) { toast(e.message || L('更新失败', 'Update failed'), 'danger'); });
				});
				box.querySelector('.btn-ghost').addEventListener('click', function() { box.hidden = true; });
			});
		});

		this.bodyEl.querySelectorAll('[data-wg-del]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var pk = btn.getAttribute('data-wg-del');
				var peer = peers.find(function(x) { return x.public_key === pk; }) || {};
				zConfirm(L('确认删除 WireGuard 节点 ' + (zrpc.stripEmoji(peer.name) || peer.tunnel_ip || '') + '？', 'Delete WireGuard peer ' + (zrpc.stripEmoji(peer.name) || peer.tunnel_ip || '') + '?'), {
					title: L('删除 WireGuard 节点', 'Delete WireGuard Peer'),
					confirmText: L('删除', 'Delete'),
					danger: true
				}).then(function(ok) {
					if (!ok) return;
					btn.disabled = true;
					return zrpc.callWgDel(pk).then(function() {
						if (pk && self.cache && self.cache.wgConfigs)
							delete self.cache.wgConfigs[pk];
						toast(L('已删除 WireGuard 节点', 'WireGuard peer deleted'), 'ok');
						self.renderWg();
					}).catch(function(e) {
						btn.disabled = false;
						toast(e.message || L('删除失败', 'Delete failed'), 'danger');
					});
				});
			});
		});
	},

	showWgModal: function(title, confText, peer, isTemplate) {
		if (window.ZoraShell && window.ZoraShell.closeOverlays)
			window.ZoraShell.closeOverlays();

		var host = document.getElementById('zora-overlays-root') || document.body;
		host.querySelectorAll('#zora-wg-modal, .zora-wg-modal[data-zora-closing="1"]').forEach(function(el) {
			if (el.parentNode) el.parentNode.removeChild(el);
		});

		var modal = E('div', { 'class': 'glass-modal glass-overlay-panel zora-wg-modal', 'id': 'zora-wg-modal', 'role': 'dialog', 'aria-modal': 'true' }, [
			E('div', { 'class': 'sheet-grabber', 'aria-hidden': 'true' }),
			E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:12px;' }, [
				E('div', {}, [
					E('div', { 'class': 'zora-overlay-title' }, title),
					E('div', { 'class': 'zora-overlay-sub mono' },
						isTemplate
							? L('配置模板 (sing-box 不保存客户端私钥)', 'Config template (sing-box does not store client private keys)')
							: L('完整客户端配置 (.conf) · 可直接扫码导入', 'Full client config (.conf) · Ready for QR import'))
				]),
				E('button', { 'type': 'button', 'class': 'btn-ghost is-sm', 'id': 'zora-wg-modal-close' }, L('关闭', 'Close'))
			]),
			isTemplate ? E('div', { 'class': 'alert-message info', 'style': 'margin-bottom:12px;font-size:12px;' }, L('服务端不存储客户端私钥，已有节点仅展示配置模板；如需扫码导入请新建节点', 'Server does not retain client private keys. Existing peers show a template only; create a new peer to generate a scannable QR code.')) : null,
			E('div', { 'class': 'zora-wg-modal-grid', 'style': isTemplate ? 'grid-template-columns:1fr;' : '' }, [
				isTemplate ? null : E('div', { 'class': 'zora-wg-qr-box', 'id': 'zora-wg-modal-qr' }),
				E('pre', { 'class': 'zora-wg-conf-pre mono', 'id': 'zora-wg-modal-conf' }, confText)
			].filter(Boolean)),
			E('div', { 'class': 'zora-btn-row', 'style': 'margin-top:14px;justify-content:flex-end;' }, [
				E('button', { 'type': 'button', 'class': 'btn-tactile', 'id': 'zora-wg-modal-copy' }, L('复制配置', 'Copy Config')),
				E('button', { 'type': 'button', 'class': 'btn-tactile is-primary', 'id': 'zora-wg-modal-dl' }, L('下载 .conf', 'Download .conf'))
			])
		].filter(Boolean));

		var scrim = document.getElementById('zora-scrim');
		if (scrim) scrim.classList.add('is-open');
		document.body.classList.add('zora-overlay-lock');
		host.appendChild(modal);
		void modal.offsetWidth;
		modal.classList.add('is-open');

		if (!isTemplate)
			zrpc.renderQrInto(document.getElementById('zora-wg-modal-qr'), confText);

		var closeFn = function() {
			if (window.ZoraShell && window.ZoraShell.dismissDynamicOverlay) {
				window.ZoraShell.dismissDynamicOverlay(modal);
			} else if (!window.ZoraShell || !window.ZoraShell.closeOverlays) {
				modal.remove();
			}
			if (window.ZoraShell && window.ZoraShell.closeOverlays) {
				window.ZoraShell.closeOverlays();
			} else {
				var sEl = document.getElementById('zora-scrim');
				if (sEl) sEl.classList.remove('is-open');
				document.body.classList.remove('zora-overlay-lock');
			}
		};
		document.getElementById('zora-wg-modal-close').addEventListener('click', closeFn);
		var fallbackCopy = function(text) {
			var ta = document.createElement('textarea');
			ta.value = text;
			ta.setAttribute('readonly', '');
			ta.style.position = 'fixed';
			ta.style.top = '-9999px';
			ta.style.left = '-9999px';
			document.body.appendChild(ta);
			ta.select();
			var ok = false;
			try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
			document.body.removeChild(ta);
			if (ok) toast(L('已复制到剪贴板', 'Copied to clipboard'), 'ok');
			else toast(L('复制失败，请手动复制', 'Copy failed, please copy manually'), 'warn');
		};
		document.getElementById('zora-wg-modal-copy').addEventListener('click', function() {
			if (navigator.clipboard && navigator.clipboard.writeText) {
				navigator.clipboard.writeText(confText).then(function() {
					toast(L('已复制到剪贴板', 'Copied to clipboard'), 'ok');
				}).catch(function() {
					fallbackCopy(confText);
				});
			} else {
				fallbackCopy(confText);
			}
		});
		document.getElementById('zora-wg-modal-dl').addEventListener('click', function() {
			var blob = new Blob([confText], { type: 'text/plain;charset=utf-8' });
			var url = URL.createObjectURL(blob);
			var a = document.createElement('a');
			a.href = url;
			a.download = (title || 'wg-home').replace(/[^A-Za-z0-9._-]/g, '_') + '.conf';
			document.body.appendChild(a);
			a.click();
			document.body.removeChild(a);
			setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
		});
	},

	/* ======================================================================
	   SECTION 6: SYSTEM (UPDATES, NOTIFICATIONS, SELF-CHECK, BACKUP)
	   ====================================================================== */
	renderSystem: function() {
		var self = this;
		this.bodyEl.innerHTML = '<div class="bento-card" style="padding:28px;display:grid;place-items:center;"><div class="spinning">' + esc(L('正在加载系统状态与存储信息…', 'Loading system status and storage...')) + '</div></div>';
		var updPromise = safeCall(callUpdateCheck('0'));
		Promise.all([
			safeCall(zrpc.callNotifyGet()),
			safeCall(zrpc.callAlertCfgGet()),
			safeCall(zrpc.callSelfCheck()),
			safeCall(callStorageStatus()),
			zrpc.callAutoDirectView().catch(function() { return null; }),
			safeCall(zrpc.callFeaturesGet ? zrpc.callFeaturesGet() : Promise.resolve({}))
		]).then(function(res) {
			if (self.section !== 'system') return;
			self.sysData = {
				update: (self.sysData && self.sysData.update) || { current: self.currentVersion || '3.7.0' },
				notify: res[0] || {},
				alertCfg: (res[1] && res[1].config) || {},
				selfcheck: res[2] || {},
				storage: res[3] || null,
				autodirect: res[4] || null,
				featuresData: res[5] || {}
			};
			self.paintSystem();
			updPromise.then(function(upd) {
				if (!upd || typeof upd !== 'object') return;
				if (upd.current) {
					self.currentVersion = String(upd.current);
					var sub = self.byId('zora-settings-sub');
					if (sub) sub.textContent = 'Zora v' + self.currentVersion + ' · OpenWrt';
				}
				if (self.sysData) self.sysData.update = upd;
				if (self.section === 'system' && self.bodyEl) {
					self.updateSystemUpdateCard(upd);
				}
			});
		});
	},

	updateSystemUpdateCard: function(upd) {
		var verEl = document.getElementById('zora-sys-cur-ver');
		if (verEl && upd && upd.current) verEl.textContent = 'v' + upd.current;
		var stEl = document.getElementById('zora-sys-upd-status');
		if (stEl && upd) {
			if (upd.has_update && upd.latest) {
				stEl.textContent = L('发现新版本 v' + upd.latest, 'Update available: v' + upd.latest);
			} else if (upd.current) {
				stEl.textContent = L('当前已是最新版本', 'Up to date');
			}
		}
	},

	buildStorageParts: function(st) {
		var items = (st && Array.isArray(st.items)) ? st.items : null;
		if (!items) {
			return {
				summary: L('暂不可用', 'Unavailable'),
				listHtml: '<div class="zora-muted-note">' + esc(L('当前固件暂不支持存储占用统计查询', 'Storage usage breakdown is unavailable on this firmware')) + '</div>'
			};
		}
		var calcFlash = 0;
		var calcTmpfs = 0;
		var getLocKind = function(it) {
			if (!it) return 'flash';
			var loc = String(it.location || it.storage || it.medium || '').toLowerCase();
			if (loc === 'flash+tmpfs' || loc === 'hybrid') return 'hybrid';
			if (it.is_tmpfs === true || it.tmpfs === true || loc === 'tmpfs' || loc === 'ram' || loc === 'memory') return 'tmpfs';
			if (typeof it.path === 'string' && it.path.indexOf('/tmp/') === 0) return 'tmpfs';
			return 'flash';
		};
		items.forEach(function(it) {
			if (!it) return;
			if (it.flash_bytes != null || it.tmpfs_bytes != null) {
				calcFlash += Number(it.flash_bytes || 0) || 0;
				calcTmpfs += Number(it.tmpfs_bytes || 0) || 0;
				return;
			}
			var b = Number(it.bytes != null ? it.bytes : (it.size || 0)) || 0;
			if (getLocKind(it) === 'tmpfs') calcTmpfs += b;
			else calcFlash += b;
		});
		var flashTotal = (st.flash_total_bytes != null) ? (Number(st.flash_total_bytes) || 0)
			: ((st.flash_bytes != null) ? (Number(st.flash_bytes) || 0) : calcFlash);
		var tmpfsTotal = (st.tmpfs_total_bytes != null) ? (Number(st.tmpfs_total_bytes) || 0)
			: ((st.tmpfs_bytes != null) ? (Number(st.tmpfs_bytes) || 0) : ((st.ram_bytes != null) ? (Number(st.ram_bytes) || 0) : calcTmpfs));
		var summary = L('闪存 ', 'Flash ') + fmtBytes(flashTotal) + ' · ' + L('内存 ', 'RAM ') + fmtBytes(tmpfsTotal);

		if (!items.length) {
			return {
				summary: summary,
				listHtml: '<div class="zora-muted-note">' + esc(L('当前暂无可清理的存储项', 'No storage data items found')) + '</div>'
			};
		}

		var isEn = zi18n.isEn();
		var rowsHtml = items.map(function(it) {
			var target = String(it.id || it.target || it.key || '');
			var meta = getStorageItemMeta(target);
			var rawLabel = isEn
				? (it.label_en || it.name_en || it.label || it.name || '')
				: (it.label_zh || it.name_zh || it.label || it.name || '');
			var name = (meta && meta.name) || rawLabel || target || '-';
			var locKind = getLocKind(it);
			var isTmpfs = (locKind === 'tmpfs');
			var locLabel = locKind === 'tmpfs' ? L('内存', 'RAM') : (locKind === 'hybrid' ? L('闪存+内存', 'Flash+RAM') : L('闪存', 'Flash'));
			var retText = isEn
				? (it.retention_en || it.desc_en || it.retention || it.desc || '')
				: (it.retention_zh || it.desc_zh || it.retention || it.desc || '');
			var sub = retText || (meta && meta.desc) || '';
			var sz = Number(it.bytes != null ? it.bytes : (it.size || 0)) || 0;
			var pathTip = it.path ? String(it.path) : (Array.isArray(it.files) && it.files.length ? it.files.map(function(f) { return typeof f === 'string' ? f : (f && f.path ? f.path : ''); }).filter(Boolean).join(', ') : '');
			var canClean = it.cleanable !== false && !!target;
			return '<div class="zora-storage-row"' + (pathTip ? (' title="' + esc(pathTip) + '"') : '') + '>' +
				'<div class="zora-storage-info">' +
					'<div class="zora-storage-head">' +
						'<span class="zora-storage-name">' + esc(name) + '</span>' +
						'<span class="zora-storage-loc' + (isTmpfs ? ' is-tmpfs' : '') + '">' + esc(locLabel) + '</span>' +
					'</div>' +
					(sub ? '<span class="zora-storage-sub">' + esc(sub) + '</span>' : '') +
				'</div>' +
				'<div class="zora-storage-right">' +
					'<span class="zora-storage-size">' + esc(fmtBytes(sz)) + '</span>' +
					'<button type="button" class="btn-ghost is-xs is-danger-txt" data-st-clean="' + esc(target) + '" data-st-name="' + esc(name) + '"' + (canClean ? '' : ' disabled') + '>' + esc(L('清理', 'Clear')) + '</button>' +
				'</div>' +
			'</div>';
		}).join('');

		return {
			summary: summary,
			listHtml: '<div class="zora-storage-list">' + rowsHtml + '</div>'
		};
	},

	bindStorageHandlers: function() {
		var self = this;
		var wrap = document.getElementById('zora-storage-body');
		if (!wrap) return;
		wrap.querySelectorAll('[data-st-clean]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var target = btn.getAttribute('data-st-clean') || '';
				var label = btn.getAttribute('data-st-name') || target;
				if (!target) return;
				zConfirm(L('确认清理「' + label + '」存储数据？此操作不可撤销，不会影响任何配置与规则。', 'Clear stored data for "' + label + '"? This cannot be undone; configs and rules are preserved.'), {
					title: L('清理存储数据', 'Clear Stored Data'),
					confirmText: L('确认清理', 'Clear'),
					danger: true
				}).then(function(ok) {
					if (!ok) return;
					btn.disabled = true;
					return callStorageClean(target).then(function() {
						toast(L('已清理「' + label + '」', 'Cleared "' + label + '"'), 'ok');
						return self.refreshStorageCard();
					}).catch(function(e) {
						btn.disabled = false;
						toast(e.message || L('清理失败', 'Cleanup failed'), 'danger');
					});
				});
			});
		});
	},

	refreshStorageCard: function() {
		var self = this;
		return safeCall(callStorageStatus()).then(function(st) {
			if (self.section !== 'system') return;
			if (self.sysData) self.sysData.storage = st || null;
			var parts = self.buildStorageParts(st || null);
			var sumEl = document.getElementById('zora-storage-summary');
			var bodyEl = document.getElementById('zora-storage-body');
			if (sumEl) sumEl.textContent = parts.summary;
			if (bodyEl) {
				bodyEl.innerHTML = parts.listHtml;
				self.bindStorageHandlers();
			}
		});
	},

	renderUpdateStatusBadge: function(upd) {
		if (upd && upd.has_update) {
			return {
				cls: 'is-warn',
				text: L('发现新版本 v' + upd.latest, 'Update v' + upd.latest + ' available')
			};
		}
		if (upd && upd.status === 'up_to_date') {
			return { cls: 'is-ok', text: L('已是最新', 'Up to date') };
		}
		if (upd && upd.status === 'no_release') {
			return { cls: '', text: L('暂无发布版本', 'No release published') };
		}
		if (upd && upd.status === 'offline') {
			return {
				cls: 'is-danger',
				text: L('检查失败: ' + (upd.error || '离线'), 'Check failed: ' + (upd.error || 'offline'))
			};
		}
		return { cls: '', text: L('尚未检查', 'Not checked') };
	},

	paintSystem: function() {
		var self = this;
		var s = this.sysData || {};
		var upd = s.update || {};
		var updBadge = this.renderUpdateStatusBadge(upd);
		var curVer = upd.current || this.currentVersion || '3.7.0';
		var canUpdate = !!(upd.has_update && upd.latest);
		var updBody = (typeof upd.body === 'string') ? upd.body.trim() : '';
		var notesVer = String(upd.latest || curVer).replace(/^[vV]/, '');
		var updNotesHtml = '';
		if (updBody) {
			var mdHtml = (window.ZoraShell && typeof window.ZoraShell.renderMarkdown === 'function')
				? window.ZoraShell.renderMarkdown(updBody)
				: esc(updBody);
			updNotesHtml =
				'<div style="display:flex;flex-direction:column;gap:6px;">' +
					'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
						'<span class="zora-field-label" style="margin:0;">' + esc(L('更新日志', 'Release Notes')) + '</span>' +
						'<span class="badge-pill mono">v' + esc(notesVer) + '</span>' +
					'</div>' +
					'<div class="zora-upd-notes zora-md">' + mdHtml + '</div>' +
				'</div>';
		}

		var n = s.notify || {};
		var channels = n.channels || [];
		var evNames = n.event_names || [];
		var evMap = n.events || {};
		var ac = s.alertCfg || {};
		var sc = s.selfcheck || {};
		var checks = sc.checks || [];
		var checkNames = getCheckNames();
		var notifyEventLabels = getNotifyEventLabels();
		var storageParts = this.buildStorageParts(s.storage || null);
		var ad = s.autodirect || {};
		var adCfg = (ad && typeof ad.config === 'object' && ad.config) ? ad.config : ad;
		var adAvail = !!ad.available;
		var adWritable = !!(ad.available && ad.writable);
		var adEnabled = (typeof adCfg.enabled === 'boolean') ? adCfg.enabled : !!ad.enabled;
		var adHourRaw = (adCfg.run_hour != null) ? Number(adCfg.run_hour) : ((ad.run_hour != null) ? Number(ad.run_hour) : 2);
		var adHour = (isFinite(adHourRaw) && adHourRaw >= 0 && adHourRaw <= 23) ? Math.floor(adHourRaw) : 2;
		var adMaxNew = (adCfg.max_new != null && isFinite(Number(adCfg.max_new))) ? Number(adCfg.max_new) : 40;
		var adRetest = (adCfg.retest_max != null && isFinite(Number(adCfg.retest_max))) ? Number(adCfg.retest_max) : 10;
		var adRetry = (adCfg.retry_days != null && isFinite(Number(adCfg.retry_days))) ? Number(adCfg.retry_days) : 7;
		var adTls = (adCfg.tls_max != null && isFinite(Number(adCfg.tls_max))) ? Number(adCfg.tls_max) : 5;
		var adTimeout = (adCfg.probe_timeout != null && isFinite(Number(adCfg.probe_timeout))) ? Number(adCfg.probe_timeout) : 12;
		var adExclArr = Array.isArray(adCfg.exclude) ? adCfg.exclude : (Array.isArray(ad.exclude) ? ad.exclude : []);
		var adExclText = adExclArr.map(function(x) { return String(x || '').trim(); }).filter(Boolean).join(', ');
		var adModeCls = adWritable ? 'is-ok' : (adAvail ? 'is-warn' : '');
		var adModeTxt = adWritable ? L('Honk · 可写', 'Honk · Writable') : (adAvail ? L('只读', 'Read-only') : L('未安装', 'Not Installed'));
		var adHourOpts = '';
		for (var ah = 0; ah < 24; ah++) {
			var ahLabel = (ah < 10 ? '0' : '') + ah + ':00';
			adHourOpts += '<option value="' + ah + '"' + (ah === adHour ? ' selected' : '') + '>' + ahLabel + '</option>';
		}
		var adLastRun = (ad.last_run && typeof ad.last_run === 'object') ? ad.last_run : null;
		var adHasLastRun = !!(adLastRun && (adLastRun.updated || adLastRun.members_count != null || adLastRun.rejected_count != null));
		var adLastRunHtml = adHasLastRun
			? ('<div class="zora-muted-note mono zora-ad-set-summary" id="zora-ad-set-summary">' +
				esc(L('上次运行', 'Last run')) + ': ' +
				(adLastRun.updated ? esc(fmtTime(adLastRun.updated)) : esc(L('暂无记录', 'Never'))) +
				' · ' + esc(L('已提升 ' + (Number(adLastRun.members_count) || 0) + ' 条', (Number(adLastRun.members_count) || 0) + ' promoted')) +
				' · ' + esc(L('已排除 ' + (Number(adLastRun.rejected_count) || 0) + ' 条', (Number(adLastRun.rejected_count) || 0) + ' rejected')) +
			'</div>')
			: '<div class="zora-muted-note mono zora-ad-set-summary" id="zora-ad-set-summary" hidden></div>';

		this.bodyEl.innerHTML =
			'<div class="zora-settings-grid">' +
				/* Top Card: Software Update (clean card surface, zero nested box-in-box) */
				'<article class="bento-card zora-set-card" style="grid-column:1 / -1;">' +
					'<div class="card-head" style="margin-bottom:10px;">' +
						'<div style="min-width:0;flex:1;">' +
							'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
								'<h2 class="card-title">' + esc(L('版本更新', 'Updates')) + '</h2>' +
								'<span class="badge-pill ' + updBadge.cls + '" id="zora-upd-badge">' + esc(updBadge.text) + '</span>' +
							'</div>' +
							'<p class="zora-card-desc">' + esc(L('SHA-256 校验原地热更新，保留 /etc/zora 配置', 'SHA-256 verified hot update preserving /etc/zora config')) + '</p>' +
						'</div>' +
						'<div class="zora-btn-row">' +
							'<button type="button" class="btn-tactile" id="zora-upd-check">' + esc(L('检查更新', 'Check Updates')) + '</button>' +
							'<button type="button" class="btn-tactile is-primary" id="zora-upd-apply" ' + (canUpdate ? '' : 'disabled') + '>' + esc(L('立即更新', 'Update Now')) + '</button>' +
						'</div>' +
					'</div>' +
					'<div class="zora-set-stack">' +
						'<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;font-size:12.5px;">' +
							'<span style="color:var(--ink-secondary);font-weight:600;">' + esc(L('当前版本', 'Installed Version')) + ': <span class="mono" style="color:var(--ink-primary);">v' + esc(curVer) + '</span></span>' +
							'<span class="zora-muted-note mono" id="zora-upd-checked">' + esc(L('上次检查', 'Last checked')) + ': ' + (upd.checked_at ? fmtTime(upd.checked_at) : esc(L('从未', 'Never'))) + (upd.has_update && upd.latest ? (' · ' + esc(L('最新', 'Latest')) + ': v' + esc(upd.latest)) : '') + '</span>' +
						'</div>' +
						updNotesHtml +
						'<div id="zora-upd-progress" class="zora-muted-note mono" hidden></div>' +
					'</div>' +
				'</article>' +

				/* Full-width Card: Self-Check (all 13 checks visible in crisp 2-column grid, zero clipping) */
				'<article class="bento-card zora-set-card" style="grid-column:1 / -1;">' +
					'<div class="card-head">' +
						'<div><div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;"><h2 class="card-title">' + esc(L('健康自检', 'Self-Check')) + '</h2><span class="badge-pill tabular">' + checks.length + '</span></div><p class="zora-card-desc">' + esc(L('内核集合、规则链与关键依赖巡检', 'Kernel sets, nftables chains, and dependency checks')) + '</p></div>' +
						'<div class="zora-btn-row">' +
							'<span class="badge-pill ' + (sc.ok ? 'is-ok' : 'is-warn') + '">' + esc(sc.ok ? L('全部正常', 'Healthy') : L('存在异常', 'Attention')) + '</span>' +
							'<button type="button" class="btn-tactile" id="zora-sc-sync">' + esc(L('内核同步', 'Sync')) + '</button>' +
						'</div>' +
					'</div>' +
					'<div class="zora-check-grid zora-form-grid-2" style="display:grid;max-height:none;overflow:visible;gap:8px;">' +
						checks.map(function(c) {
							var ok = !!c.ok;
							var markSvg = ok
								? '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>'
								: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';
							return '<div class="zora-check-item ' + (ok ? 'is-ok' : 'is-bad') + '" style="padding:8px 11px;">' +
								'<div class="zora-check-left">' +
									'<span class="zora-check-mark">' + markSvg + '</span>' +
									'<div>' +
										'<div class="zora-check-name">' + esc(checkNames[c.id] || c.id) + '</div>' +
										'<div class="zora-check-detail mono">' + esc(zrpc.stripEmoji(c.detail) || '') + (c.hint && !ok ? (' · ' + esc(zrpc.stripEmoji(c.hint))) : '') + '</div>' +
									'</div>' +
								'</div>' +
								(!ok && FIXABLE_CHECKS[c.id] ? '<button type="button" class="btn-tactile is-primary" data-sc-fix="' + esc(c.id) + '">' + esc(L('修复', 'Fix')) + '</button>' : '') +
							'</div>';
						}).join('') +
					'</div>' +
				'</article>' +

				/* Left Column Stack: Auto-Direct + Notifications & Alert Thresholds */
				'<div class="zora-settings-stack">' +
					'<article class="bento-card zora-set-card" id="zora-ad-set-card">' +
						'<div class="card-head">' +
							'<div style="min-width:0;flex:1;">' +
								'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
									'<h2 class="card-title">' + esc(L('自动巡检', 'Auto-Direct')) + '</h2>' +
									'<span class="badge-pill ' + adModeCls + '" id="zora-ad-set-badge">' + esc(adModeTxt) + '</span>' +
								'</div>' +
								'<p class="zora-card-desc">' + esc(L('每日自动探测直连可达性并同步至 Honk 直连分组', 'Daily direct-reachability patrol & Honk AutoDirect sync')) + '</p>' +
							'</div>' +
							'<button type="button" class="zora-switch" id="zora-ad-set-en" role="switch" aria-checked="' + String(adEnabled) + '"></button>' +
						'</div>' +
						'<div class="zora-set-stack">' +
							'<div class="zora-form-grid-2 zora-ad-set-grid">' +
								'<label class="zora-field"><span>' + esc(L('每日运行时间', 'Daily Patrol Hour')) + '</span><select class="zora-select tabular" id="zora-ad-set-hour">' + adHourOpts + '</select></label>' +
								'<label class="zora-field"><span>' + esc(L('单次新探上限 (1–200)', 'Max New Probes (1–200)')) + '</span><input type="number" class="zora-input tabular" id="zora-ad-set-maxnew" min="1" max="200" step="1" value="' + esc(adMaxNew) + '"></label>' +
								'<label class="zora-field"><span>' + esc(L('疑似复测上限 (0–100)', 'Max Retests (0–100)')) + '</span><input type="number" class="zora-input tabular" id="zora-ad-set-retest" min="0" max="100" step="1" value="' + esc(adRetest) + '"></label>' +
								'<label class="zora-field"><span>' + esc(L('失败冷却 (天, 1–90)', 'Failure Cooldown (1–90d)')) + '</span><input type="number" class="zora-input tabular" id="zora-ad-set-retry" min="1" max="90" step="1" value="' + esc(adRetry) + '"></label>' +
								'<label class="zora-field"><span>' + esc(L('TLS 耗时阈值 (秒, 0.5–30)', 'TLS Threshold (0.5–30s)')) + '</span><input type="number" class="zora-input tabular" id="zora-ad-set-tls" min="0.5" max="30" step="0.5" value="' + esc(adTls) + '"></label>' +
								'<label class="zora-field"><span>' + esc(L('单次超时 (秒, 3–60)', 'Probe Timeout (3–60s)')) + '</span><input type="number" class="zora-input tabular" id="zora-ad-set-timeout" min="3" max="60" step="1" value="' + esc(adTimeout) + '"></label>' +
							'</div>' +
							'<label class="zora-field">' +
								'<span>' + esc(L('排除域名', 'Excluded Domains')) + '</span>' +
								'<textarea class="zora-textarea mono zora-ad-set-excl" id="zora-ad-set-excl" rows="2" placeholder="sffyn.com">' + esc(adExclText) + '</textarea>' +
								'<span class="zora-field-hint">' + esc(L('这些域名及其子域永远跳过自动直连探测（逗号或换行分隔）', 'These domains and subdomains always skip auto-direct probing (comma or newline separated)')) + '</span>' +
							'</label>' +
							'<div class="zora-btn-row">' +
								'<button type="button" class="btn-tactile is-primary" id="zora-ad-set-save">' + esc(L('保存配置', 'Save Config')) + '</button>' +
								'<button type="button" class="btn-ghost" id="zora-ad-set-dry"' + (adWritable ? '' : ' disabled') + '>' + esc(L('试跑预览 (Dry Run)', 'Dry Run')) + '</button>' +
								'<button type="button" class="btn-ghost" id="zora-ad-set-run"' + (adWritable ? '' : ' disabled') + '>' + esc(L('立即执行巡检', 'Run Now')) + '</button>' +
							'</div>' +
							adLastRunHtml +
						'</div>' +
					'</article>' +

					'<article class="bento-card zora-set-card">' +
						'<div class="card-head"><div><h2 class="card-title">' + esc(L('通知告警', 'Notifications')) + '</h2><p class="zora-card-desc">' + esc(L('Bark、Webhook 与 Telegram 推送，以及日报与系统阈值告警', 'Bark, Webhook, and Telegram alerts with daily reports and thresholds')) + '</p></div></div>' +
						'<div class="zora-set-stack">' +
							'<div class="zora-form-grid-2">' +
								'<label class="zora-field"><span>' + esc(L('渠道类型', 'Channel Type')) + '</span><select class="zora-select" id="zora-nt-type"><option value="bark">' + esc(L('Bark (iOS 推送)', 'Bark (iOS Push)')) + '</option><option value="webhook">Webhook (JSON POST)</option><option value="telegram">Telegram Bot</option></select></label>' +
								'<label class="zora-field"><span>' + esc(L('备注名称', 'Label')) + '</span><input type="text" class="zora-input" id="zora-nt-name" placeholder="' + esc(L('例如：iPhone Bark', 'e.g. iPhone Bark')) + '"></label>' +
							'</div>' +
							'<div id="zora-nt-url-wrap"><label class="zora-field"><span>' + esc(L('推送 URL', 'Push URL')) + '</span><input type="text" class="zora-input mono" id="zora-nt-url" placeholder="https://api.day.app/YOUR_KEY/"></label></div>' +
							'<div id="zora-nt-tg-wrap" hidden class="zora-form-grid-2">' +
								'<label class="zora-field"><span>Bot Token</span><input type="text" class="zora-input mono" id="zora-nt-token" placeholder="123456:ABC-DEF..."></label>' +
								'<label class="zora-field"><span>Chat ID</span><input type="text" class="zora-input mono" id="zora-nt-chat" placeholder="987654321"></label>' +
							'</div>' +
							'<div class="zora-btn-row"><button type="button" class="btn-tactile" id="zora-nt-add">+ ' + esc(L('添加渠道', 'Add Channel')) + '</button></div>' +
							'<div class="zora-list-stack">' +
								(channels.length ? channels.map(function(c) {
									var tgt = c.type === 'telegram' ? ('chat ' + (c.chat || '?')) : (c.url || '');
									var chName = cleanChannelName(c.name);
									return '<div class="zora-compact-row">' +
										'<div class="zora-compact-main">' +
											'<span class="badge-pill ' + (c.enabled ? 'is-ok' : '') + '">' + esc(c.type) + '</span>' +
											(chName ? '<strong>' + esc(chName) + '</strong>' : '') +
											'<span class="zora-muted-note mono" title="' + esc(String(tgt)) + '" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%;display:inline-block;vertical-align:bottom;">' + esc(String(tgt)) + '</span>' +
										'</div>' +
										'<div class="zora-compact-actions">' +
											'<button type="button" class="btn-ghost" data-nt-test="' + esc(c.id) + '">' + esc(L('测试', 'Test')) + '</button>' +
											'<button type="button" class="btn-ghost" data-nt-tog="' + esc(c.id) + '" data-nt-en="' + (c.enabled ? '0' : '1') + '">' + esc(c.enabled ? L('暂停', 'Pause') : L('启用', 'Enable')) + '</button>' +
											'<button type="button" class="btn-ghost is-danger-txt" data-nt-del="' + esc(c.id) + '">' + esc(L('删除', 'Delete')) + '</button>' +
										'</div>' +
									'</div>';
								}).join('') : '<div class="zora-muted-note">' + esc(L('暂无通知渠道', 'No notification channels')) + '</div>') +
							'</div>' +
							'<div class="zora-divider"></div>' +
							'<div>' +
								'<div class="zora-field-label">' + esc(L('推送事件与检测项', 'Alert Events & Checks')) + '</div>' +
								'<div class="zora-day-pills zora-toggle-group" id="zora-nt-events">' +
									evNames.map(function(ev) {
										var on = evMap[ev] !== false;
										return '<button type="button" class="micro-pill zora-toggle-chip' + (on ? ' is-on' : '') + '" data-nt-ev="' + esc(ev) + '" aria-pressed="' + (on ? 'true' : 'false') + '"><span class="zora-toggle-box" aria-hidden="true">' + TOGGLE_CHECK_SVG + '</span><span>' + esc(notifyEventLabels[ev] || ev) + '</span></button>';
									}).join('') +
								'</div>' +
								'<div class="zora-chip-toggles" style="margin-top:8px;">' +
									'<label class="zora-check-pill' + (ac.oom_enabled !== false ? ' is-on' : '') + '"><input type="checkbox" id="zora-ac-oom" ' + (ac.oom_enabled !== false ? 'checked' : '') + '><span>' + esc(L('OOM 杀进程告警', 'OOM Kill Alert')) + '</span></label>' +
									'<label class="zora-check-pill' + (ac.qos_check_down !== false ? ' is-on' : '') + '"><input type="checkbox" id="zora-ac-qosdn" ' + (ac.qos_check_down !== false ? 'checked' : '') + '><span>' + esc(L('QoSmate 掉线检测', 'QoSmate Down Check')) + '</span></label>' +
									'<input type="hidden" id="zora-ac-qoscd" value="' + esc(ac.qos_cooldown_min !== undefined ? ac.qos_cooldown_min : 30) + '">' +
								'</div>' +
							'</div>' +
							'<div class="zora-divider"></div>' +
							'<div>' +
								'<div class="zora-field-label">' + esc(L('日报与告警阈值', 'Report & Alert Thresholds')) + '</div>' +
								'<div class="zora-form-grid-3">' +
									'<label class="zora-field"><span>' + esc(L('日报小时 (0-23)', 'Report Hour (0-23)')) + '</span><input type="number" class="zora-input" id="zora-ac-hour" min="0" max="23" value="' + esc(ac.report_hour !== undefined ? ac.report_hour : 8) + '"></label>' +
									'<label class="zora-field"><span>' + esc(L('日报 Top 终端', 'Top Clients')) + '</span><input type="number" class="zora-input" id="zora-ac-top" min="1" max="10" value="' + esc(ac.report_top !== undefined ? ac.report_top : 3) + '"></label>' +
									'<label class="zora-field"><span>' + esc(L('CT 阈值 (%)', 'Conntrack (%)')) + '</span><input type="number" class="zora-input" id="zora-ac-ct" min="20" max="99" value="' + esc(ac.ct_pct !== undefined ? ac.ct_pct : 80) + '"></label>' +
									'<label class="zora-field"><span>' + esc(L('可用内存 (MB)', 'Min Free Mem (MB)')) + '</span><input type="number" class="zora-input" id="zora-ac-mem" min="32" max="1500" value="' + esc(ac.mem_avail_mb !== undefined ? ac.mem_avail_mb : 200) + '"></label>' +
									'<label class="zora-field"><span>' + esc(L('冷却时间 (分)', 'Cooldown (min)')) + '</span><input type="number" class="zora-input" id="zora-ac-syscd" min="5" max="1440" value="' + esc(ac.sys_cooldown_min !== undefined ? ac.sys_cooldown_min : 30) + '"></label>' +
									'<label class="zora-field"><span>' + esc(L('1:11 丢包阈值', '1:11 Drop Min')) + '</span><input type="number" class="zora-input" id="zora-ac-qosdrop" min="1" max="1000" value="' + esc(ac.qos_rt_drop_min !== undefined ? ac.qos_rt_drop_min : 1) + '"></label>' +
								'</div>' +
								'<div class="zora-btn-row" style="margin-top:12px;">' +
									'<button type="button" class="btn-tactile is-primary" id="zora-ac-save">' + esc(L('保存告警配置', 'Save Alerts & Thresholds')) + '</button>' +
								'</div>' +
							'</div>' +
						'</div>' +
					'</article>' +

					'<article class="bento-card zora-set-card" id="zora-sys-features-card">' +
						(function() {
							var fd = s.featuresData || {};
							var ft = fd.features || {};
							var prof = fd.profile || ft.profile || 'light';
							var memMb = Number(fd.mem_total_mb) || 0;
							var items = [
								{ k: 'adblock',   t: L('DNS 广告防护', 'DNS AdBlock'),   d: L('dnsmasq servers-file 泛子域拦截与暂停', 'Suffix blocking via dnsmasq servers-file') },
								{ k: 'feeds',     t: L('规则订阅刷新', 'Filter Feeds'),  d: L('定时拉取 IP / AdBlock / Geosite 规则', 'Scheduled IP / AdBlock / Geosite updates') },
								{ k: 'dns_learn', t: L('被动 DNS 学习', 'DNS Learner'),  d: L('tcpdump 抓包解析（低配路由建议关闭）', 'Passive UDP/53 tcpdump (disable on low-RAM)') },
								{ k: 'dns_radar', t: L('DNS 命中雷达', 'DNS Radar'),     d: L('汇总 DNS 拦截查询与客户端统计', 'Blocked DNS hits & client breakdown') },
								{ k: 'appid',     t: L('应用识别', 'AppID'),             d: L('按域名/IP 归类流量统计', 'Per-app traffic attribution') },
								{ k: 'game_qos',  t: L('游戏 UDP 优先', 'Game QoS'),     d: L('zora_tag DSCP 游戏包加速标记', 'DSCP tagging for game UDP flows') },
								{ k: 'presence',  t: L('上下线时间线', 'Presence'),      d: L('15 秒设备在线状态变化记录', '15s transition-only presence timeline') },
								{ k: 'wg',        t: L('WireGuard 管理', 'WireGuard'),   d: L('wg-home 端点与客户端配置', 'wg-home endpoint & peer manager') }
							];
							return '<div class="card-head">' +
								'<div style="min-width:0;flex:1;">' +
									'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
										'<h2 class="card-title">' + esc(L('功能模块（即插即用）', 'Plug-and-Play Modules')) + '</h2>' +
										'<span class="badge-pill mono">' + esc(prof === 'full' ? L('完整模式', 'Full') : (prof === 'light' ? L('轻量模式', 'Light') : L('自定义', 'Custom'))) + '</span>' +
									'</div>' +
									'<p class="zora-card-desc">' + esc(L('新装默认轻量模式节省内存与 CPU；关闭的模块将停止后台任务并释放规则内存', 'Fresh installs default to Light mode; disabled modules stop background work')) + '</p>' +
								'</div>' +
							'</div>' +
							(fd.recommend_full
								? '<div class="zora-muted-note" style="margin-bottom:10px;padding:8px 10px;border-radius:10px;background:var(--accent-soft);color:var(--accent-bright);">' +
									esc(L('检测到当前路由器内存充足（' + memMb + ' MB），可一键切换至「完整模式」体验全部功能。', 'Your router has ' + memMb + ' MB RAM — switch to Full mode to unlock all features.')) +
								'</div>'
								: '') +
							'<div class="seg-control" style="margin-bottom:12px;">' +
								'<button type="button" class="seg-btn' + (prof === 'light' ? ' is-active' : '') + '" data-feat-profile="light">' + esc(L('轻量模式（默认）', 'Light Mode')) + '</button>' +
								'<button type="button" class="seg-btn' + (prof === 'full' ? ' is-active' : '') + '" data-feat-profile="full">' + esc(L('完整模式', 'Full Mode')) + '</button>' +
							'</div>' +
							'<div class="zora-set-stack">' +
								items.map(function(it) {
									var on = ft[it.k] !== false;
									return '<div class="switch-row">' +
										'<div class="switch-info"><span class="switch-title">' + esc(it.t) + '</span><span class="switch-desc">' + esc(it.d) + '</span></div>' +
										'<button type="button" class="zora-switch" data-feat-key="' + it.k + '" role="switch" aria-checked="' + String(on) + '"></button>' +
									'</div>';
								}).join('') +
							'</div>';
						})() +
					'</article>' +

					'<article class="bento-card zora-set-card">' +
						'<div class="card-head">' +
							'<div><h2 class="card-title">' + esc(L('网络诊断', 'Diagnostics')) + '</h2><p class="zora-card-desc">' + esc(L('Fullcone STUN NAT 探测与流量统计计数器重置', 'Fullcone STUN NAT probe and traffic counter reset')) + '</p></div>' +
						'</div>' +
						'<div class="zora-set-stack">' +
							'<div class="zora-btn-row">' +
								'<button type="button" class="btn-tactile" id="zora-sys-stun">' + esc(L('STUN 探测', 'Run STUN Check')) + '</button>' +
								'<button type="button" class="btn-ghost is-danger-txt" id="zora-sys-tr-reset">' + esc(L('重置流量统计', 'Reset Traffic Stats')) + '</button>' +
							'</div>' +
							'<div id="zora-sys-stun-out" class="zora-muted-note mono"></div>' +
						'</div>' +
					'</article>' +
				'</div>' +

				/* Right Column Stack: Storage & Data + Backup & Restore (balanced with left column) */
				'<div class="zora-settings-stack">' +
					'<article class="bento-card zora-set-card" id="zora-sys-storage-card">' +
						'<div class="card-head">' +
							'<div style="min-width:0;flex:1;">' +
								'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
									'<h2 class="card-title">' + esc(L('数据与存储', 'Storage & Data')) + '</h2>' +
									'<span class="badge-pill mono tabular" id="zora-storage-summary">' + esc(storageParts.summary) + '</span>' +
								'</div>' +
								'<p class="zora-card-desc">' + esc(L('查看闪存与内存（tmpfs）各模块占用，自定义数据持久化天数与日志回滚上限', 'Inspect Flash & RAM usage, customize retention periods and log rollover caps')) + '</p>' +
							'</div>' +
						'</div>' +
						'<div id="zora-storage-body">' + storageParts.listHtml + '</div>' +
						(function() {
							var pol = (s.storage && s.storage.policy) || {};
							var p1m = pol.traffic_1m_days || 7;
							var p1h = pol.traffic_1h_days || 30;
							var p1d = pol.traffic_1d_days || 90;
							var pld = pol.ledger_days || 35;
							var pap = pol.app_days || 7;
							var ppr = pol.presence_days || 7;
							var pdh = pol.dnshits_days || 30;
							var pkb = pol.log_max_kb || 256;
							var pev = pol.evlog_max_lines || 800;
							return '<div class="zora-st-policy-box" id="zora-st-policy-box">' +
								'<div class="zora-st-policy-head">' +
									'<span class="zora-field-label" style="margin:0;">' + esc(L('保留策略与回滚上限', 'Retention & Rollover Policy')) + '</span>' +
									'<div class="zora-st-presets">' +
										'<button type="button" class="micro-pill is-xs" data-st-preset="lite">' + esc(L('省空间', 'Compact')) + '</button>' +
										'<button type="button" class="micro-pill is-xs" data-st-preset="balanced">' + esc(L('均衡 (默认)', 'Balanced')) + '</button>' +
										'<button type="button" class="micro-pill is-xs" data-st-preset="halfyear">' + esc(L('半年归档', '6 Months')) + '</button>' +
										'<button type="button" class="micro-pill is-xs" data-st-preset="year">' + esc(L('年度满配', '1 Year+')) + '</button>' +
									'</div>' +
								'</div>' +
								'<div class="zora-form-grid-2">' +
									'<label class="zora-field"><span>' + esc(L('1m 精细流量保留 (1–90 天)', '1m Traffic Retention (1–90d)')) + '</span><input type="number" class="zora-input tabular" id="zora-sp-1m" min="1" max="90" value="' + esc(p1m) + '"></label>' +
									'<label class="zora-field"><span>' + esc(L('1h 小时趋势保留 (7–365 天)', '1h Traffic Retention (7–365d)')) + '</span><input type="number" class="zora-input tabular" id="zora-sp-1h" min="7" max="365" value="' + esc(p1h) + '"></label>' +
									'<label class="zora-field"><span>' + esc(L('1d 日趋势保留 (30–730 天)', '1d Traffic Retention (30–730d)')) + '</span><input type="number" class="zora-input tabular" id="zora-sp-1d" min="30" max="730" value="' + esc(p1d) + '"></label>' +
									'<label class="zora-field"><span>' + esc(L('代理账本日明细 (7–365 天)', 'Proxy Ledger Daily (7–365d)')) + '</span><input type="number" class="zora-input tabular" id="zora-sp-ld" min="7" max="365" value="' + esc(pld) + '"></label>' +
									'<label class="zora-field"><span>' + esc(L('应用/设备统计 (3–365 天)', 'App & Device Stats (3–365d)')) + '</span><input type="number" class="zora-input tabular" id="zora-sp-app" min="3" max="365" value="' + esc(pap) + '"></label>' +
									'<label class="zora-field"><span>' + esc(L('离线终端记录 (1–365 天)', 'Offline Presence (1–365d)')) + '</span><input type="number" class="zora-input tabular" id="zora-sp-pr" min="1" max="365" value="' + esc(ppr) + '"></label>' +
									'<label class="zora-field"><span>' + esc(L('DNS 拦截历史 (1–365 天)', 'DNS Block History (1–365d)')) + '</span><input type="number" class="zora-input tabular" id="zora-sp-dh" min="1" max="365" value="' + esc(pdh) + '"></label>' +
									'<label class="zora-field"><span>' + esc(L('日志回滚上限 (64–16384 KB)', 'Log Rollover Cap (64–16384 KB)')) + '</span><input type="number" class="zora-input tabular" id="zora-sp-kb" min="64" max="16384" step="64" value="' + esc(pkb) + '"></label>' +
									'<label class="zora-field"><span>' + esc(L('事件日志条数上限 (200–20000)', 'Event Log Max Lines (200–20000)')) + '</span><input type="number" class="zora-input tabular" id="zora-sp-ev" min="200" max="20000" step="100" value="' + esc(pev) + '"></label>' +
								'</div>' +
								'<div class="zora-btn-row" style="justify-content:space-between;align-items:center;">' +
									'<span class="zora-muted-note">' + esc(L('调低上限后将立即裁剪超出部分，不影响网络转发', 'Lowering limits trims excess data immediately without interrupting LAN')) + '</span>' +
									'<button type="button" class="btn-tactile is-primary" id="zora-sp-save">' + esc(L('保存策略', 'Save Policy')) + '</button>' +
								'</div>' +
							'</div>';
						})() +
					'</article>' +

					'<article class="bento-card zora-set-card">' +
						'<div class="card-head">' +
							'<div><h2 class="card-title">' + esc(L('配置备份', 'Backup')) + '</h2><p class="zora-card-desc">' + esc(L('导出或恢复 /etc/zora JSON 配置与规则列表', 'Export or restore /etc/zora configuration and rule sets')) + '</p></div>' +
							'<button type="button" class="btn-tactile" id="zora-bk-export" style="flex-shrink:0;">' + esc(L('导出 JSON 备份', 'Export JSON Backup')) + '</button>' +
						'</div>' +
						'<div class="zora-set-stack">' +
							'<div class="zora-field-label" style="margin-bottom:0;">' + esc(L('从备份恢复', 'Import & Restore')) + '</div>' +
							'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
								'<label class="btn-tactile zora-file-label">' +
									'<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>' +
									'<span>' + esc(L('选择 .json 备份…', 'Choose .json backup...')) + '</span>' +
									'<input type="file" id="zora-bk-file" accept=".json,application/json" hidden>' +
								'</label>' +
								'<span class="zora-file-chip mono" id="zora-bk-file-chip">' + esc(L('未选择备份文件', 'No backup file selected')) + '</span>' +
							'</div>' +
							'<textarea class="zora-textarea mono" id="zora-bk-text" style="margin-top:0;" placeholder="' + esc(L('或在此粘贴备份 JSON 文本后点击「恢复配置」', 'Or paste backup JSON text here and click Restore')) + '"></textarea>' +
							'<div class="zora-btn-row"><button type="button" class="btn-tactile is-primary" id="zora-bk-import-txt">' + esc(L('恢复配置', 'Restore')) + '</button></div>' +
						'</div>' +
					'</article>' +
				'</div>' +
			'</div>';

		/* Update Check & Apply handlers */
		var updCheckBtn = document.getElementById('zora-upd-check');
		if (updCheckBtn) {
			updCheckBtn.addEventListener('click', function() {
				updCheckBtn.disabled = true;
				updCheckBtn.textContent = L('检查中…', 'Checking...');
				callUpdateCheck('1').then(function(res) {
					var r = res || {};
					if (self.sysData) self.sysData.update = r;
					if (r.current) {
						self.currentVersion = String(r.current);
						var sub = self.byId('zora-settings-sub');
						if (sub) sub.textContent = 'Zora v' + self.currentVersion + ' · OpenWrt';
					}
					if (r.has_update) {
						toast(L('发现新版本 v' + r.latest, 'Update v' + r.latest + ' available'), 'ok');
					} else if (r.status === 'offline') {
						toast(L('检查失败: ' + (r.error || '离线'), 'Check failed: ' + (r.error || 'offline')), 'warn');
					} else {
						toast(L('当前已是最新版本', 'Already up to date'), 'ok');
					}
					if (self.section === 'system') self.paintSystem();
				}).catch(function(e) {
					updCheckBtn.disabled = false;
					updCheckBtn.textContent = L('检查更新', 'Check Updates');
					toast(e.message || L('检查更新失败', 'Update check failed'), 'danger');
				});
			});
		}

		var updApplyBtn = document.getElementById('zora-upd-apply');
		if (updApplyBtn) {
			updApplyBtn.addEventListener('click', function() {
				var curUpd = (self.sysData && self.sysData.update) || {};
				if (window.ZoraShell && typeof window.ZoraShell.openUpdateModal === 'function') {
					window.ZoraShell.openUpdateModal(curUpd);
					return;
				}
				var target = curUpd.latest || '';
				if (!target) return;
				zConfirm(L('确认升级至 Zora v' + target + '？将保留 /etc/zora 配置并自动重载服务。', 'Update to Zora v' + target + '? /etc/zora config will be preserved.'), {
					title: L('确认在线热更新', 'Install Update'),
					confirmText: L('立即更新', 'Update Now'),
					danger: false
				}).then(function(ok) {
					if (!ok) return;
					updApplyBtn.disabled = true;
					var progEl = document.getElementById('zora-upd-progress');
					if (progEl) {
						progEl.hidden = false;
						progEl.textContent = L('正在启动更新…', 'Starting update...');
					}
					return callUpdateApply(target).then(function(res) {
						if (res && res.success === false) throw new Error(res.error || L('启动更新失败', 'Failed to start update'));
						if (self._updPollTimer) clearInterval(self._updPollTimer);
						self._updPollTimer = setInterval(function() {
							safeCall(callUpdateStatus()).then(function(st) {
								if (!st || self.section !== 'system') return;
								var stKey = st.state ? ('update.state.' + st.state) : '';
								var stLabel = stKey ? zi18n.t(stKey) : (st.state || '');
								if (progEl) {
									progEl.hidden = false;
									progEl.textContent = stLabel + ' (' + (st.progress || 0) + '%)' + (st.message ? (' · ' + st.message) : '');
								}
								if (st.state === 'done') {
									clearInterval(self._updPollTimer);
									self._updPollTimer = null;
									toast(zi18n.t('update.done'), 'ok');
									setTimeout(function() { window.location.reload(); }, 1500);
								} else if (st.state === 'error') {
									clearInterval(self._updPollTimer);
									self._updPollTimer = null;
									updApplyBtn.disabled = false;
									toast(zi18n.t('update.error', { msg: st.message || 'unknown' }), 'danger');
								}
							});
						}, 1200);
					}).catch(function(e) {
						updApplyBtn.disabled = false;
						toast(e.message || L('更新失败', 'Update failed'), 'danger');
					});
				});
			});
		}

		/* Auto-Direct Settings handlers */
		var adSw = document.getElementById('zora-ad-set-en');
		var syncAutoDirectUi = function(nextAd) {
			if (!nextAd || typeof nextAd !== 'object') return;
			if (self.sysData) self.sysData.autodirect = nextAd;
			if (self.ov && self.ov.zwidgets && self.ov.zwidgets.data) {
				self.ov.zwidgets.data.autodirect = nextAd;
			}
			var c = (nextAd.config && typeof nextAd.config === 'object') ? nextAd.config : nextAd;
			var enVal = (typeof c.enabled === 'boolean') ? c.enabled : !!nextAd.enabled;
			if (adSw) adSw.setAttribute('aria-checked', String(enVal));
			var setVal = function(id, v) {
				var el = document.getElementById(id);
				if (el && v != null) el.value = String(v);
			};
			if (c.run_hour != null) setVal('zora-ad-set-hour', Math.floor(Number(c.run_hour)));
			else if (nextAd.run_hour != null) setVal('zora-ad-set-hour', Math.floor(Number(nextAd.run_hour)));
			if (c.max_new != null) setVal('zora-ad-set-maxnew', c.max_new);
			if (c.retest_max != null) setVal('zora-ad-set-retest', c.retest_max);
			if (c.retry_days != null) setVal('zora-ad-set-retry', c.retry_days);
			if (c.tls_max != null) setVal('zora-ad-set-tls', c.tls_max);
			if (c.probe_timeout != null) setVal('zora-ad-set-timeout', c.probe_timeout);
			var exclEl = document.getElementById('zora-ad-set-excl');
			var exList = Array.isArray(c.exclude) ? c.exclude : (Array.isArray(nextAd.exclude) ? nextAd.exclude : null);
			if (exclEl && exList) {
				exclEl.value = exList.map(function(x) { return String(x || '').trim(); }).filter(Boolean).join(', ');
			}
			var sumEl = document.getElementById('zora-ad-set-summary');
			var lr = (nextAd.last_run && typeof nextAd.last_run === 'object') ? nextAd.last_run : null;
			if (sumEl && lr && (lr.updated || lr.members_count != null || lr.rejected_count != null)) {
				sumEl.hidden = false;
				sumEl.textContent =
					L('上次运行', 'Last run') + ': ' +
					(lr.updated ? fmtTime(lr.updated) : L('暂无记录', 'Never')) +
					' · ' + L('已提升 ' + (Number(lr.members_count) || 0) + ' 条', (Number(lr.members_count) || 0) + ' promoted') +
					' · ' + L('已排除 ' + (Number(lr.rejected_count) || 0) + ' 条', (Number(lr.rejected_count) || 0) + ' rejected');
			}
		};

		if (adSw) {
			var adSwBusy = false;
			adSw.addEventListener('click', function() {
				if (adSwBusy) return;
				var prev = adSw.getAttribute('aria-checked') === 'true';
				var next = !prev;
				adSwBusy = true;
				adSw.setAttribute('aria-checked', String(next));
				zrpc.callAutoDirectAct('set_enabled', next ? '1' : '0').then(function() {
					if (self.sysData && self.sysData.autodirect) {
						self.sysData.autodirect.enabled = next;
						if (self.sysData.autodirect.config) self.sysData.autodirect.config.enabled = next;
					}
					if (self.ov && self.ov.zwidgets && self.ov.zwidgets.data && self.ov.zwidgets.data.autodirect) {
						self.ov.zwidgets.data.autodirect.enabled = next;
					}
					toast(next ? L('已开启每日自动巡检', 'Auto-Direct daily patrol enabled') : L('已关闭每日自动巡检', 'Auto-Direct daily patrol disabled'), 'ok');
				}).catch(function(e) {
					adSw.setAttribute('aria-checked', String(prev));
					toast(e.message || L('切换失败', 'Toggle failed'), 'danger');
				}).finally(function() { adSwBusy = false; });
			});
		}

		var adSaveBtn = document.getElementById('zora-ad-set-save');
		if (adSaveBtn) {
			adSaveBtn.addEventListener('click', function() {
				var adSpecs = [
					{ id: 'zora-ad-set-hour',    key: 'run_hour',      min: 0,   max: 23,  intOnly: true,  label: L('每日运行时间', 'Daily Patrol Hour') },
					{ id: 'zora-ad-set-maxnew',  key: 'max_new',       min: 1,   max: 200, intOnly: true,  label: L('单次新探上限', 'Max New Probes') },
					{ id: 'zora-ad-set-retest',  key: 'retest_max',    min: 0,   max: 100, intOnly: true,  label: L('疑似复测上限', 'Max Retests') },
					{ id: 'zora-ad-set-retry',   key: 'retry_days',    min: 1,   max: 90,  intOnly: true,  label: L('失败冷却 (天)', 'Failure Cooldown') },
					{ id: 'zora-ad-set-tls',     key: 'tls_max',       min: 0.5, max: 30,  intOnly: false, label: L('TLS 耗时阈值', 'TLS Threshold') },
					{ id: 'zora-ad-set-timeout', key: 'probe_timeout', min: 3,   max: 60,  intOnly: true,  label: L('单次超时 (秒)', 'Probe Timeout') }
				];
				var payload = {
					enabled: adSw ? (adSw.getAttribute('aria-checked') === 'true') : adEnabled
				};
				for (var ai = 0; ai < adSpecs.length; ai++) {
					var sp = adSpecs[ai];
					var el = document.getElementById(sp.id);
					var raw = el ? String(el.value || '').trim() : '';
					var num = raw !== '' ? Number(raw) : NaN;
					if (!isFinite(num) || num < sp.min || num > sp.max) {
						toast(L(sp.label + ' 需在 ' + sp.min + '–' + sp.max + ' 范围内', sp.label + ' must be between ' + sp.min + ' and ' + sp.max), 'warn');
						if (el) { try { el.focus(); } catch (err) {} }
						return;
					}
					payload[sp.key] = sp.intOnly ? Math.round(num) : (Math.round(num * 10) / 10);
				}
				var exclEl = document.getElementById('zora-ad-set-excl');
				var exclRaw = exclEl ? String(exclEl.value || '') : '';
				var exclSeen = {};
				var exclList = [];
				exclRaw.split(/[\s,;]+/).forEach(function(tok) {
					var clean = tok.trim().toLowerCase().replace(/^\*?\./, '');
					if (clean && !exclSeen[clean]) {
						exclSeen[clean] = true;
						exclList.push(clean);
					}
				});
				payload.exclude = exclList;

				adSaveBtn.disabled = true;
				zrpc.callAutoDirectAct('set_config', JSON.stringify(payload)).then(function() {
					toast(L('自动巡检配置已保存', 'Auto-Direct settings saved'), 'ok');
					return zrpc.callAutoDirectView().catch(function() { return null; });
				}).then(function(nextAd) {
					if (nextAd && nextAd.success !== false) {
						syncAutoDirectUi(nextAd);
					} else if (self.sysData && self.sysData.autodirect) {
						self.sysData.autodirect.enabled = payload.enabled;
						self.sysData.autodirect.run_hour = payload.run_hour;
						self.sysData.autodirect.config = payload;
						syncAutoDirectUi(self.sysData.autodirect);
					}
				}).catch(function(e) {
					toast(e.message || L('保存自动巡检配置失败', 'Failed to save Auto-Direct settings'), 'danger');
				}).finally(function() {
					adSaveBtn.disabled = false;
				});
			});
		}

		var adDryBtn = document.getElementById('zora-ad-set-dry');
		if (adDryBtn) {
			adDryBtn.addEventListener('click', function() {
				adDryBtn.disabled = true;
				zrpc.callAutoDirectAct('dry_run', '').then(function() {
					toast(L('已触发试跑预览，可在首页「直连」卡片查看日志', 'Dry run triggered; check logs in the Direct card on Overview'), 'ok');
				}).catch(function(e) {
					toast(e.message || L('试跑预览失败', 'Dry run failed'), 'danger');
				}).finally(function() {
					adDryBtn.disabled = false;
				});
			});
		}

		var adRunBtn = document.getElementById('zora-ad-set-run');
		if (adRunBtn) {
			adRunBtn.addEventListener('click', function() {
				adRunBtn.disabled = true;
				zrpc.callAutoDirectAct('run', '').then(function() {
					toast(L('已触发自动直连巡检（后台运行）', 'Auto-Direct patrol started in background'), 'ok');
				}).catch(function(e) {
					toast(e.message || L('启动巡检失败', 'Failed to start patrol'), 'danger');
				}).finally(function() {
					adRunBtn.disabled = false;
				});
			});
		}

		var ntType = document.getElementById('zora-nt-type');
		var ntUrlWrap = document.getElementById('zora-nt-url-wrap');
		var ntTgWrap = document.getElementById('zora-nt-tg-wrap');
		if (ntType) {
			ntType.addEventListener('change', function() {
				var isTg = ntType.value === 'telegram';
				ntUrlWrap.hidden = isTg;
				ntTgWrap.hidden = !isTg;
			});
		}

		var ntAdd = document.getElementById('zora-nt-add');
		if (ntAdd) {
			ntAdd.addEventListener('click', function() {
				var type = ntType.value;
				var name = document.getElementById('zora-nt-name').value.trim();
				var url = document.getElementById('zora-nt-url').value.trim();
				var token = document.getElementById('zora-nt-token').value.trim();
				var chat = document.getElementById('zora-nt-chat').value.trim();
				ntAdd.disabled = true;
				zrpc.callNotifyAdd(type, name, url, token, chat).then(function(res) {
					if (res && res.success === false) throw new Error(res.error || L('添加失败', 'Add failed'));
					toast(L('已添加通知渠道', 'Notification channel added'), 'ok');
					self.renderSystem();
				}).catch(function(e) {
					ntAdd.disabled = false;
					toast(e.message || L('添加失败', 'Add failed'), 'danger');
				});
			});
		}

		this.bodyEl.querySelectorAll('[data-nt-test]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				btn.disabled = true;
				zrpc.callNotifyTest(btn.getAttribute('data-nt-test')).then(function(res) {
					if (res && res.success === false) throw new Error(res.error || L('测试发送失败', 'Test failed'));
					toast(L('测试消息已发送', 'Test alert sent'), 'ok');
				}).catch(function(e) {
					toast(e.message || L('发送失败', 'Send failed'), 'danger');
				}).finally(function() { btn.disabled = false; });
			});
		});

		this.bodyEl.querySelectorAll('[data-nt-tog]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				zrpc.callNotifyToggle(btn.getAttribute('data-nt-tog'), btn.getAttribute('data-nt-en')).then(function() {
					toast(L('已更新通知渠道状态', 'Channel status updated'), 'ok');
					self.renderSystem();
				}).catch(function(e) { toast(e.message || L('操作失败', 'Operation failed'), 'danger'); });
			});
		});

		this.bodyEl.querySelectorAll('[data-nt-del]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				zrpc.callNotifyDel(btn.getAttribute('data-nt-del')).then(function() {
					toast(L('已删除通知渠道', 'Channel deleted'), 'ok');
					self.renderSystem();
				}).catch(function(e) { toast(e.message || L('删除失败', 'Delete failed'), 'danger'); });
			});
		});

		this.bodyEl.querySelectorAll('#zora-nt-events [data-nt-ev]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var next = !btn.classList.contains('is-on');
				btn.classList.toggle('is-on', next);
				btn.setAttribute('aria-pressed', next ? 'true' : 'false');
			});
		});

		var acSave = document.getElementById('zora-ac-save');
		if (acSave) {
			acSave.addEventListener('click', function() {
				var gVal = function(id) { return (document.getElementById(id) || {}).value || ''; };
				var gChk = function(id) { var el = document.getElementById(id); return (el && el.checked) ? '1' : '0'; };
				var picked = [];
				self.bodyEl.querySelectorAll('#zora-nt-events [data-nt-ev].is-on').forEach(function(b) {
					picked.push(b.getAttribute('data-nt-ev'));
				});
				acSave.disabled = true;
				var tasks = [
					zrpc.callAlertCfgSet(
						gVal('zora-ac-hour'), gVal('zora-ac-top'), gVal('zora-ac-ct'), gVal('zora-ac-mem'),
						gChk('zora-ac-oom'), gVal('zora-ac-syscd'), gChk('zora-ac-qosdn'), gVal('zora-ac-qosdrop'), gVal('zora-ac-qoscd')
					)
				];
				if (evNames.length)
					tasks.push(zrpc.callNotifyEvents(picked.join(',')));
				Promise.all(tasks).then(function() {
					toast(L('已保存事件订阅与告警阈值', 'Alert events and thresholds saved'), 'ok');
					self.renderSystem();
				}).catch(function(e) {
					acSave.disabled = false;
					toast(e.message || L('保存失败', 'Save failed'), 'danger');
				});
			});
		}

		var scSync = document.getElementById('zora-sc-sync');
		if (scSync) {
			scSync.addEventListener('click', function() {
				scSync.disabled = true;
				zrpc.callSync().then(function() {
					toast(L('内核 nftables 状态同步完成', 'Kernel nftables synced'), 'ok');
					self.renderSystem();
				}).catch(function(e) {
					scSync.disabled = false;
					toast(e.message || L('同步失败', 'Sync failed'), 'danger');
				});
			});
		}

		this.bodyEl.querySelectorAll('[data-sc-fix]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var id = btn.getAttribute('data-sc-fix');
				btn.disabled = true;
				zrpc.callFix(id).then(function(res) {
					toast(L('已触发修复: ', 'Fix triggered: ') + ((res && res.action) || id), 'ok');
					setTimeout(function() { if (self.section === 'system') self.renderSystem(); }, 2500);
				}).catch(function(e) {
					btn.disabled = false;
					toast(e.message || L('修复失败', 'Fix failed'), 'danger');
				});
			});
		});

		var stunBtn = document.getElementById('zora-sys-stun');
		var stunOut = document.getElementById('zora-sys-stun-out');
		if (stunBtn && stunOut) {
			stunBtn.addEventListener('click', function() {
				stunBtn.disabled = true;
				stunOut.textContent = L('正在向 STUN 节点发起探测…', 'Probing STUN endpoints...');
				zrpc.callStunCheck().then(function(res) {
					if (!res || res.success === false) throw new Error((res && res.error) || L('STUN 探测失败', 'STUN probe failed'));
					stunOut.textContent = (res.verdict || '') + ' · ' + L('端口数', 'Ports') + ': ' + (res.unique_ports || 0) + ' · ' + L('IP 数', 'IPs') + ': ' + (res.unique_ips || 0);
					toast(res.fullcone ? L('Fullcone EIM NAT 检测通过', 'Fullcone EIM NAT verified') : (res.verdict || L('STUN 检测完成', 'STUN check done')), res.fullcone ? 'ok' : 'warn');
				}).catch(function(e) {
					stunOut.textContent = e.message || L('STUN 探测失败', 'STUN probe failed');
				}).finally(function() { stunBtn.disabled = false; });
			});
		}

		var trReset = document.getElementById('zora-sys-tr-reset');
		if (trReset) {
			trReset.addEventListener('click', function() {
				zConfirm(L('确认重置实时与历史流量统计？此操作将清空所有实时与历史流量记录。', 'Reset traffic statistics counters? All live and historical traffic buckets will be cleared.'), {
					title: L('重置流量统计', 'Reset Traffic Stats'),
					confirmText: L('确认重置', 'Reset'),
					danger: true
				}).then(function(ok) {
					if (!ok) return;
					trReset.disabled = true;
					return zrpc.callTrafficReset().then(function() {
						toast(L('流量统计已重置', 'Traffic statistics reset'), 'ok');
						self.refreshStorageCard();
					}).catch(function(e) {
						toast(e.message || L('重置失败', 'Reset failed'), 'danger');
					}).finally(function() { trReset.disabled = false; });
				});
			});
		}

		this.bindStorageHandlers();
		var featCard = document.getElementById('zora-sys-features-card');
		if (featCard && typeof zrpc.callFeaturesSet === 'function') {
			featCard.querySelectorAll('[data-feat-profile]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var prof = btn.getAttribute('data-feat-profile');
					btn.disabled = true;
					zrpc.callFeaturesSet(prof).then(function() {
						toast(prof === 'full'
							? L('已切换至完整模式，全部模块已启用', 'Switched to Full mode')
							: L('已切换至轻量模式，重负载模块已停止', 'Switched to Light mode'), 'ok');
						self.renderSystem();
					}).catch(function(e) {
						btn.disabled = false;
						toast((e && e.message) || L('切换失败', 'Failed to switch mode'), 'danger');
					});
				});
			});
			featCard.querySelectorAll('[data-feat-key]').forEach(function(sw) {
				sw.addEventListener('click', function() {
					var k = sw.getAttribute('data-feat-key');
					var prev = sw.getAttribute('aria-checked') === 'true';
					var next = !prev;
					sw.setAttribute('aria-checked', String(next));
					var body = {};
					body[k] = next;
					zrpc.callFeaturesSet(JSON.stringify(body)).then(function() {
						toast(next ? L('模块已启用', 'Module enabled') : L('模块已停用并释放资源', 'Module disabled'), 'ok');
						self.renderSystem();
					}).catch(function(e) {
						sw.setAttribute('aria-checked', String(prev));
						toast((e && e.message) || L('切换失败', 'Toggle failed'), 'danger');
					});
				});
			});
		}

		var stPolicyBox = document.getElementById('zora-st-policy-box');
		if (stPolicyBox) {
			var ST_PRESETS = {
				lite:     { label: L('省空间', 'Compact'),    '1m': 2,  '1h': 14,  '1d': 30,  ld: 14,  app: 3,   pr: 3,   dh: 7,   kb: 128,  ev: 400 },
				balanced: { label: L('均衡 (默认)', 'Balanced'), '1m': 7,  '1h': 30,  '1d': 90,  ld: 35,  app: 7,   pr: 7,   dh: 30,  kb: 256,  ev: 800 },
				halfyear: { label: L('半年归档', '6 Months'),   '1m': 30, '1h': 180, '1d': 365, ld: 180, app: 180, pr: 180, dh: 180, kb: 2048, ev: 3000 },
				year:     { label: L('年度满配', '1 Year+'),    '1m': 60, '1h': 365, '1d': 730, ld: 365, app: 365, pr: 365, dh: 365, kb: 8192, ev: 10000 }
			};
			var setSpVal = function(id, v) {
				var el = document.getElementById(id);
				if (el) el.value = String(v);
			};
			var syncPresetHighlight = function() {
				var cur = {
					'1m': Number((document.getElementById('zora-sp-1m') || {}).value),
					'1h': Number((document.getElementById('zora-sp-1h') || {}).value),
					'1d': Number((document.getElementById('zora-sp-1d') || {}).value),
					ld:   Number((document.getElementById('zora-sp-ld') || {}).value),
					app:  Number((document.getElementById('zora-sp-app') || {}).value),
					pr:   Number((document.getElementById('zora-sp-pr') || {}).value),
					dh:   Number((document.getElementById('zora-sp-dh') || {}).value),
					kb:   Number((document.getElementById('zora-sp-kb') || {}).value),
					ev:   Number((document.getElementById('zora-sp-ev') || {}).value)
				};
				stPolicyBox.querySelectorAll('[data-st-preset]').forEach(function(b) {
					var p = ST_PRESETS[b.getAttribute('data-st-preset')];
					var match = !!(p && cur['1m'] === p['1m'] && cur['1h'] === p['1h'] && cur['1d'] === p['1d'] && cur.ld === p.ld && cur.app === p.app && cur.pr === p.pr && cur.dh === p.dh && cur.kb === p.kb && cur.ev === p.ev);
					b.classList.toggle('is-active', match);
					b.setAttribute('aria-pressed', match ? 'true' : 'false');
				});
			};
			stPolicyBox.addEventListener('input', syncPresetHighlight);
			stPolicyBox.querySelectorAll('[data-st-preset]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var p = ST_PRESETS[btn.getAttribute('data-st-preset')];
					if (!p) return;
					setSpVal('zora-sp-1m', p['1m']);
					setSpVal('zora-sp-1h', p['1h']);
					setSpVal('zora-sp-1d', p['1d']);
					setSpVal('zora-sp-ld', p.ld);
					setSpVal('zora-sp-app', p.app);
					setSpVal('zora-sp-pr', p.pr);
					setSpVal('zora-sp-dh', p.dh);
					setSpVal('zora-sp-kb', p.kb);
					setSpVal('zora-sp-ev', p.ev);
					syncPresetHighlight();
					var sb = document.getElementById('zora-sp-save');
					if (sb) sb.classList.add('is-dirty');
					toast(L('已填入「' + p.label + '」预设，点击「保存策略」生效', 'Applied "' + p.label + '" preset — click Save Policy to apply'), 'info');
				});
			});
			syncPresetHighlight();
			var spSaveBtn = document.getElementById('zora-sp-save');
			if (spSaveBtn) {
				spSaveBtn.addEventListener('click', function() {
					var specs = [
						{ id: 'zora-sp-1m',  key: 'traffic_1m_days', min: 1,   max: 90,    label: L('1 分钟流量明细', '1m Traffic') },
						{ id: 'zora-sp-1h',  key: 'traffic_1h_days', min: 7,   max: 365,   label: L('小时流量历史', 'Hourly Traffic') },
						{ id: 'zora-sp-1d',  key: 'traffic_1d_days', min: 30,  max: 730,   label: L('每日流量汇总', 'Daily Traffic') },
						{ id: 'zora-sp-ld',  key: 'ledger_days',     min: 7,   max: 365,   label: L('代理节点账本', 'Proxy Ledger') },
						{ id: 'zora-sp-app', key: 'app_days',        min: 3,   max: 365,   label: L('应用识别历史', 'App History') },
						{ id: 'zora-sp-pr',  key: 'presence_days',   min: 1,   max: 365,   label: L('在线状态记录', 'Presence History') },
						{ id: 'zora-sp-dh',  key: 'dnshits_days',    min: 1,   max: 365,   label: L('DNS 拦截历史', 'DNS Block History') },
						{ id: 'zora-sp-kb',  key: 'log_max_kb',      min: 64,  max: 16384, label: L('单日志上限 (KB)', 'Log Cap (KB)') },
						{ id: 'zora-sp-ev',  key: 'evlog_max_lines', min: 200, max: 20000, label: L('运行日志条数', 'Event Log Lines') }
					];
					var payload = {};
					for (var si = 0; si < specs.length; si++) {
						var spc = specs[si];
						var el = document.getElementById(spc.id);
						var rawVal = el ? String(el.value || '').trim() : '';
						var n = rawVal !== '' ? Number(rawVal) : NaN;
						if (!isFinite(n) || n < spc.min || n > spc.max) {
							toast(L(spc.label + ' 需在 ' + spc.min + '–' + spc.max + ' 范围内', spc.label + ' must be between ' + spc.min + ' and ' + spc.max), 'warn');
							if (el) { try { el.focus(); } catch (err) {} }
							return;
						}
						payload[spc.key] = Math.round(n);
					}
					spSaveBtn.disabled = true;
					zrpc.callStoragePolicySet(JSON.stringify(payload)).then(function(r) {
						var pol = (r && r.policy) || payload;
						setSpVal('zora-sp-1m', pol.traffic_1m_days);
						setSpVal('zora-sp-1h', pol.traffic_1h_days);
						setSpVal('zora-sp-1d', pol.traffic_1d_days);
						setSpVal('zora-sp-ld', pol.ledger_days);
						setSpVal('zora-sp-app', pol.app_days);
						setSpVal('zora-sp-pr', pol.presence_days);
						setSpVal('zora-sp-dh', pol.dnshits_days);
						setSpVal('zora-sp-kb', pol.log_max_kb);
						setSpVal('zora-sp-ev', pol.evlog_max_lines);
						syncPresetHighlight();
						spSaveBtn.classList.remove('is-dirty');
						toast(L('存储保留策略已保存并生效', 'Storage retention policy saved'), 'ok');
						return self.refreshStorageCard();
					}).catch(function(e) {
						toast(e.message || L('保存策略失败', 'Failed to save storage policy'), 'danger');
					}).finally(function() {
						spSaveBtn.disabled = false;
					});
				});
			}
		}

		var bkExport = document.getElementById('zora-bk-export');
		if (bkExport) {
			bkExport.addEventListener('click', function() {
				bkExport.disabled = true;
				zrpc.callExportConfig().then(function(res) {
					if (!res || res.success === false || !res.data)
						throw new Error((res && res.error) || L('导出失败', 'Export failed'));
					var d = new Date();
					var p = function(x) { return (x < 10 ? '0' : '') + x; };
					var name = 'zora-backup-' + d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + '.json';
					var jsonStr = JSON.stringify({ version: res.version || 1, data: res.data }, null, 2);
					var blob = new Blob([jsonStr], { type: 'application/json;charset=utf-8' });
					var url = URL.createObjectURL(blob);
					var a = document.createElement('a');
					a.href = url;
					a.download = name;
					document.body.appendChild(a);
					a.click();
					document.body.removeChild(a);
					setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
					toast(L('已导出备份 ', 'Exported backup ') + name + ' (' + Math.max(1, Math.round(jsonStr.length / 1024)) + ' KB)', 'ok');
				}).catch(function(e) {
					toast(e.message || L('导出失败', 'Export failed'), 'danger');
				}).finally(function() { bkExport.disabled = false; });
			});
		}

		var bkFile = document.getElementById('zora-bk-file');
		var bkChip = document.getElementById('zora-bk-file-chip');
		if (bkFile && bkChip) {
			bkFile.addEventListener('change', function() {
				var f = bkFile.files && bkFile.files[0];
				if (!f) return;
				bkChip.textContent = f.name + ' (' + fmtBytes(f.size) + ')';
				bkChip.classList.add('has-file');
				zConfirm(L('确认使用备份文件 ' + f.name + ' 覆盖当前全部配置与列表？', 'Overwrite current configuration with ' + f.name + '?'), {
					title: L('导入备份配置', 'Import Backup'),
					confirmText: L('覆盖导入', 'Import'),
					danger: true
				}).then(function(ok) {
					if (!ok) {
						bkFile.value = '';
						bkChip.textContent = L('未选择备份文件', 'No backup file selected');
						bkChip.classList.remove('has-file');
						return;
					}
					var sid = (window.L && window.L.env && window.L.env.sessionid) ? window.L.env.sessionid : '';
					var bkUrl = '/cgi-bin/zora-upload?name=zora-backup.json' + (sid ? ('&token=' + encodeURIComponent(sid)) : '');
					return fetch(bkUrl, {
						method: 'POST',
						body: f,
						headers: sid ? { 'X-Zora-Token': sid } : {},
						credentials: 'same-origin'
					}).then(function(r) {
						if (!r.ok) throw new Error(L('文件上传失败', 'Upload failed'));
						return zrpc.callImportFile('zora-backup.json');
					}).then(function(res) {
						bkFile.value = '';
						toast(L('配置已恢复 (' + (res.imported || 0) + ' 个模块)', 'Configuration restored (' + (res.imported || 0) + ' modules)'), 'ok');
						self.renderSystem();
					}).catch(function(e) {
						bkFile.value = '';
						bkChip.textContent = L('未选择备份文件', 'No backup file selected');
						bkChip.classList.remove('has-file');
						toast(e.message || L('恢复失败', 'Restore failed'), 'danger');
					});
				});
			});
		}

		var bkTxtBtn = document.getElementById('zora-bk-import-txt');
		if (bkTxtBtn) {
			bkTxtBtn.addEventListener('click', function() {
				var ta = document.getElementById('zora-bk-text');
				var payload = ta ? ta.value.trim() : '';
				if (!payload) { toast(L('请先粘贴备份 JSON 文本', 'Paste backup JSON text first'), 'warn'); return; }
				zConfirm(L('确认导入此备份并覆盖当前配置？', 'Import this backup and overwrite current configuration?'), {
					title: L('导入备份配置', 'Import Backup'),
					confirmText: L('覆盖导入', 'Import'),
					danger: true
				}).then(function(ok) {
					if (!ok) return;
					bkTxtBtn.disabled = true;
					return zrpc.callImport(payload).then(function(res) {
						if (res && res.success === false) throw new Error(res.error || L('导入失败', 'Import failed'));
						toast(L('已恢复 ' + (res.imported || 0) + ' 个配置模块', 'Restored ' + (res.imported || 0) + ' modules'), 'ok');
						self.renderSystem();
					}).catch(function(e) {
						toast(e.message || L('导入失败', 'Import failed'), 'danger');
					}).finally(function() { bkTxtBtn.disabled = false; });
				});
			});
		}
	},

	/* ======================================================================
	   SECTION 7: EVENT & AUDIT LOGS
	   ====================================================================== */
	renderLogs: function() {
		var self = this;
		var st = this._logsState || (this._logsState = {
			level: 'all', source: 'all', q: '', auto: false, debug: false,
			items: [], counts: {}, total: 0, limit: 200
		});

		var levels = [
			{ id: 'all',   label: L('全部', 'All') },
			{ id: 'error', label: 'Error' },
			{ id: 'warn',  label: 'Warn' },
			{ id: 'info',  label: 'Info' },
			{ id: 'debug', label: 'Debug' }
		];
		var sources = [
			{ id: 'all',    label: zi18n.t('logs.src_all') },
			{ id: 'auth',   label: zi18n.t('logs.src_auth') },
			{ id: 'action', label: zi18n.t('logs.src_action') },
			{ id: 'daemon', label: zi18n.t('logs.src_daemon') },
			{ id: 'system', label: zi18n.t('logs.src_system') }
		];

		this.bodyEl.innerHTML =
			'<div class="zora-settings-grid">' +
				'<article class="bento-card zora-set-card" style="grid-column:1 / -1;">' +
					'<div class="card-head">' +
						'<div style="min-width:0;flex:1;">' +
							'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
								'<h2 class="card-title">' + esc(zi18n.t('logs.title')) + '</h2>' +
								'<span class="badge-pill tabular" id="zora-evlog-total">' + esc(String(st.total || 0)) + '</span>' +
							'</div>' +
							'<p class="zora-card-desc">' + esc(zi18n.t('logs.desc')) + '</p>' +
						'</div>' +
						'<div class="zora-btn-row">' +
							'<button type="button" class="btn-tactile' + (st.debug ? ' is-primary' : '') + '" id="zora-evlog-debug" data-evlog-debug="1" aria-pressed="' + (st.debug ? 'true' : 'false') + '">' + esc(st.debug ? zi18n.t('logs.debug_on') : zi18n.t('logs.debug_off')) + '</button>' +
							'<button type="button" class="btn-tactile' + (st.auto ? ' is-primary' : '') + '" id="zora-evlog-auto" data-evlog-auto="1" aria-pressed="' + (st.auto ? 'true' : 'false') + '">' + esc(st.auto ? zi18n.t('logs.auto_on') : zi18n.t('logs.auto_off')) + '</button>' +
							'<button type="button" class="btn-tactile" id="zora-evlog-refresh">' + esc(zi18n.t('common.refresh')) + '</button>' +
							'<button type="button" class="btn-tactile" id="zora-evlog-export">' + esc(zi18n.t('logs.export')) + '</button>' +
							'<button type="button" class="btn-ghost is-danger-txt" id="zora-evlog-clear">' + esc(zi18n.t('logs.clear')) + '</button>' +
						'</div>' +
					'</div>' +
					'<div class="zora-evlog-toolbar">' +
						'<div class="seg-control" role="group" aria-label="' + esc(L('日志级别', 'Log level')) + '">' +
							levels.map(function(lv) {
								var active = st.level === lv.id;
								return '<button type="button" class="seg-btn' + (active ? ' is-active' : '') + '" data-evlog-level="' + esc(lv.id) + '" aria-pressed="' + (active ? 'true' : 'false') + '">' +
									'<span>' + esc(lv.label) + '</span>' +
									' <span class="zora-evlog-cnt tabular" data-evlog-cnt="' + esc(lv.id) + '"></span>' +
								'</button>';
							}).join('') +
						'</div>' +
						'<div class="seg-control" role="group" aria-label="' + esc(L('日志来源', 'Log source')) + '">' +
							sources.map(function(src) {
								var active = st.source === src.id;
								return '<button type="button" class="seg-btn' + (active ? ' is-active' : '') + '" data-evlog-source="' + esc(src.id) + '" aria-pressed="' + (active ? 'true' : 'false') + '">' + esc(src.label) + '</button>';
							}).join('') +
						'</div>' +
						'<input type="text" class="zora-input zora-evlog-search" id="zora-evlog-q" value="' + esc(st.q || '') + '" placeholder="' + esc(zi18n.t('logs.search')) + '" autocomplete="off">' +
					'</div>' +
					'<div class="zora-evlog-list" id="zora-evlog-list"></div>' +
				'</article>' +
			'</div>';

		this.bodyEl.querySelectorAll('[data-evlog-level]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var lv = btn.getAttribute('data-evlog-level') || 'all';
				if (st.level === lv) return;
				st.level = lv;
				self.bodyEl.querySelectorAll('[data-evlog-level]').forEach(function(b) {
					var on = b === btn;
					b.classList.toggle('is-active', on);
					b.setAttribute('aria-pressed', on ? 'true' : 'false');
				});
				self.loadLogs(false);
			});
		});

		this.bodyEl.querySelectorAll('[data-evlog-source]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var src = btn.getAttribute('data-evlog-source') || 'all';
				if (st.source === src) return;
				st.source = src;
				self.bodyEl.querySelectorAll('[data-evlog-source]').forEach(function(b) {
					var on = b === btn;
					b.classList.toggle('is-active', on);
					b.setAttribute('aria-pressed', on ? 'true' : 'false');
				});
				self.loadLogs(false);
			});
		});

		var qInput = this.byId('zora-evlog-q');
		if (qInput) {
			qInput.addEventListener('input', function() {
				st.q = qInput.value.trim();
				if (self._logsSearchTimer) clearTimeout(self._logsSearchTimer);
				self._logsSearchTimer = setTimeout(function() {
					self._logsSearchTimer = null;
					if (self.section === 'logs') self.loadLogs(false);
				}, 250);
			});
		}

		var dbgBtn = this.byId('zora-evlog-debug');
		if (dbgBtn) {
			dbgBtn.addEventListener('click', function() {
				var next = !st.debug;
				dbgBtn.disabled = true;
				zrpc.callEvLogDebug(next ? '1' : '0').then(function(res) {
					if (res && res.success === false) throw new Error(res.error || L('切换 Debug 失败', 'Failed to toggle Debug'));
					st.debug = (res && res.debug !== undefined) ? !!res.debug : next;
					dbgBtn.classList.toggle('is-primary', st.debug);
					dbgBtn.setAttribute('aria-pressed', st.debug ? 'true' : 'false');
					dbgBtn.textContent = st.debug ? zi18n.t('logs.debug_on') : zi18n.t('logs.debug_off');
					toast(st.debug ? L('已开启 Debug 调试日志', 'Debug logging enabled') : L('已关闭 Debug 调试日志', 'Debug logging disabled'), 'ok');
					self.loadLogs(false);
				}).catch(function(e) {
					toast((e && e.message) || L('操作失败', 'Operation failed'), 'danger');
				}).finally(function() {
					dbgBtn.disabled = false;
				});
			});
		}

		var autoBtn = this.byId('zora-evlog-auto');
		if (autoBtn) {
			autoBtn.addEventListener('click', function() {
				st.auto = !st.auto;
				autoBtn.classList.toggle('is-primary', st.auto);
				autoBtn.setAttribute('aria-pressed', st.auto ? 'true' : 'false');
				autoBtn.textContent = st.auto ? zi18n.t('logs.auto_on') : zi18n.t('logs.auto_off');
				self.syncLogsPollTimer();
				if (st.auto) self.loadLogs(false);
			});
		}

		var refBtn = this.byId('zora-evlog-refresh');
		if (refBtn) {
			refBtn.addEventListener('click', function() {
				refBtn.disabled = true;
				self.loadLogs(false).finally(function() {
					refBtn.disabled = false;
				});
			});
		}

		var expBtn = this.byId('zora-evlog-export');
		if (expBtn) {
			expBtn.addEventListener('click', function() {
				self.exportLogs();
			});
		}

		var clrBtn = this.byId('zora-evlog-clear');
		if (clrBtn) {
			clrBtn.addEventListener('click', function() {
				zConfirm(zi18n.t('logs.confirm_clear'), {
					title: L('清空运行日志', 'Clear Event Log'),
					confirmText: L('确认清空', 'Clear'),
					danger: true
				}).then(function(ok) {
					if (!ok) return;
					clrBtn.disabled = true;
					return zrpc.callEvLogClear().then(function(res) {
						if (res && res.success === false) throw new Error(res.error || L('清空失败', 'Clear failed'));
						toast(zi18n.t('logs.cleared'), 'ok');
						self.loadLogs(false);
					}).catch(function(e) {
						toast((e && e.message) || L('清空失败', 'Clear failed'), 'danger');
					}).finally(function() {
						clrBtn.disabled = false;
					});
				});
			});
		}

		var listEl = this.byId('zora-evlog-list');
		if (listEl) {
			var toggleRow = function(row) {
				var metaEl = row && row.querySelector('.zora-evlog-meta');
				if (!metaEl) return;
				var next = !row.classList.contains('is-open');
				row.classList.toggle('is-open', next);
				row.setAttribute('aria-expanded', next ? 'true' : 'false');
				metaEl.hidden = !next;
				metaEl.style.display = next ? '' : 'none';
			};
			listEl.addEventListener('click', function(ev) {
				if (ev.target && ev.target.closest && ev.target.closest('.zora-evlog-meta')) return;
				var row = ev.target && ev.target.closest ? ev.target.closest('.zora-evlog-row.is-expandable') : null;
				if (row) toggleRow(row);
			});
			listEl.addEventListener('keydown', function(ev) {
				if (ev.key !== 'Enter' && ev.key !== ' ') return;
				var row = ev.target && ev.target.closest ? ev.target.closest('.zora-evlog-row.is-expandable') : null;
				if (!row) return;
				ev.preventDefault();
				toggleRow(row);
			});
		}

		this.syncLogsPollTimer();
		this.loadLogs(true);
	},

	loadLogs: function(showSpinner) {
		var self = this;
		var st = this._logsState;
		var reqSeq = ++this._logsReqSeq;
		var listEl = this.byId('zora-evlog-list');

		if (showSpinner && listEl) {
			listEl.innerHTML = '<div style="padding:24px 12px;display:grid;place-items:center;"><div class="spinning">' + esc(zi18n.t('logs.loading')) + '</div></div>';
		}

		var lvlParam = (st.level && st.level !== 'all') ? st.level : '';
		var srcParam = (st.source && st.source !== 'all') ? st.source : '';
		var qParam = st.q || '';
		var limParam = String(st.limit || 200);

		return safeCall(zrpc.callEvLogList(lvlParam, srcParam, qParam, limParam)).then(function(res) {
			if (reqSeq !== self._logsReqSeq || self.section !== 'logs') return;
			var data = (res && typeof res === 'object') ? res : {};
			var items = Array.isArray(data.entries)
				? data.entries
				: (Array.isArray(data.logs) ? data.logs : (Array.isArray(data.items) ? data.items : []));
			var counts = (data.counts && typeof data.counts === 'object') ? data.counts : {};
			var countSum = (Number(counts.error) || 0) + (Number(counts.warn) || 0) + (Number(counts.info) || 0) + (Number(counts.debug) || 0);
			var total = (data.total != null)
				? Number(data.total)
				: (counts.all != null ? Number(counts.all) : (countSum || items.length));

			st.items = items;
			st.counts = counts;
			st.total = total;
			if (data.debug !== undefined) st.debug = !!data.debug;
			else if (data.debug_enabled !== undefined) st.debug = !!data.debug_enabled;

			self.paintLogsState();
		});
	},

	paintLogsState: function() {
		var st = this._logsState;
		var counts = st.counts || {};
		var items = st.items || [];
		var total = Number(st.total) || 0;

		var totalEl = this.byId('zora-evlog-total');
		if (totalEl) {
			totalEl.textContent = (items.length !== total && total > 0)
				? (items.length + ' / ' + total)
				: String(total || items.length);
		}

		var dbgBtn = this.byId('zora-evlog-debug');
		if (dbgBtn) {
			dbgBtn.classList.toggle('is-primary', !!st.debug);
			dbgBtn.setAttribute('aria-pressed', st.debug ? 'true' : 'false');
			dbgBtn.textContent = st.debug ? zi18n.t('logs.debug_on') : zi18n.t('logs.debug_off');
		}

		var sumAll = (counts.all != null)
			? Number(counts.all)
			: ((Number(counts.error) || 0) + (Number(counts.warn) || 0) + (Number(counts.info) || 0) + (Number(counts.debug) || 0) || total);
		var cntMap = {
			all: sumAll,
			error: Number(counts.error) || 0,
			warn: Number(counts.warn) || 0,
			info: Number(counts.info) || 0,
			debug: Number(counts.debug) || 0
		};
		this.bodyEl.querySelectorAll('[data-evlog-cnt]').forEach(function(el) {
			var k = el.getAttribute('data-evlog-cnt');
			var v = cntMap[k];
			el.textContent = (v !== undefined) ? String(v) : '';
		});

		var listEl = this.byId('zora-evlog-list');
		if (listEl) {
			listEl.innerHTML = this.renderLogRowsHtml(items);
		}
	},

	renderLogRowsHtml: function(items) {
		if (!items || !items.length) {
			return '<div class="zora-empty">' + esc(zi18n.t('logs.empty')) + '</div>';
		}
		return items.map(function(e, idx) {
			var row = e || {};
			var ts = fmtLogTime(row.ts || row.time || row.timestamp);
			var lvl = normalizeLogLevel(row.level);
			var lvlTxt = lvl.toUpperCase();
			var srcTxt = logSourceLabel(row.source || row.src || 'system');
			var evtTxt = String(row.event || row.evt || row.type || '').trim();
			var msgTxt = String(row.msg || row.message || row.detail || '').trim();
			var hasMeta = hasLogMeta(row.meta);
			var metaStr = hasMeta ? formatLogMeta(row.meta) : '';

			return '<div class="zora-evlog-row' + (hasMeta ? ' is-expandable' : '') + '" data-evlog-idx="' + idx + '"' +
				(hasMeta ? ' role="button" tabindex="0" aria-expanded="false"' : '') + '>' +
				'<div class="zora-evlog-main">' +
					'<span class="zora-evlog-ts">' + esc(ts) + '</span>' +
					'<span class="zora-evlog-lvl is-' + esc(lvl) + '">' + esc(lvlTxt) + '</span>' +
					'<span class="zora-evlog-src">' + esc(srcTxt) + '</span>' +
					'<span class="zora-evlog-evt" title="' + esc(evtTxt || '-') + '">' + esc(evtTxt || '-') + '</span>' +
					'<span class="zora-evlog-msg">' + esc(msgTxt) + '</span>' +
				'</div>' +
				(hasMeta ? '<pre class="zora-evlog-meta" hidden style="display:none;">' + esc(metaStr) + '</pre>' : '') +
			'</div>';
		}).join('');
	},

	exportLogs: function() {
		var st = this._logsState || {};
		var items = st.items || [];
		if (!items.length) {
			toast(L('当前没有可导出的日志', 'No log entries to export'), 'warn');
			return;
		}
		var pad = function(s, n) {
			var str = String(s || '');
			while (str.length < n) str += ' ';
			return str;
		};
		var lines = items.map(function(e) {
			var row = e || {};
			var ts = fmtLogTimeFull(row.ts || row.time || row.timestamp);
			var lvl = normalizeLogLevel(row.level).toUpperCase();
			var src = String(row.source || row.src || 'system').toLowerCase();
			var evt = String(row.event || row.evt || row.type || '-').trim();
			var msg = String(row.msg || row.message || row.detail || '').replace(/\r?\n/g, ' ').trim();
			var meta = formatLogMetaInline(row.meta);
			return ts + ' [' + pad(lvl, 5) + '] [' + pad(src, 6) + '] ' + evt + (msg ? (' - ' + msg) : '') + (meta ? (' ' + meta) : '');
		});
		var now = new Date();
		var p = function(x) { return (x < 10 ? '0' : '') + x; };
		var stamp = now.getFullYear() + p(now.getMonth() + 1) + p(now.getDate()) + '-' + p(now.getHours()) + p(now.getMinutes()) + p(now.getSeconds());
		var filename = 'zora-logs-' + stamp + '.log';
		var blob = new Blob([lines.join('\n') + '\n'], { type: 'text/plain;charset=utf-8' });
		var url = URL.createObjectURL(blob);
		var a = document.createElement('a');
		a.href = url;
		a.download = filename;
		document.body.appendChild(a);
		a.click();
		document.body.removeChild(a);
		setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
		toast(zi18n.t('logs.exported', { count: items.length }), 'ok');
	}
});
