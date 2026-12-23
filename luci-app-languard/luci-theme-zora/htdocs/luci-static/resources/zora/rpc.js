'use strict';
'require baseclass';
'require rpc';
'require ui';

function unwrapWrite(fn) {
	return function() {
		return fn.apply(null, arguments).then(function(res) {
			if (!res || res.success === false) {
				return Promise.reject(new Error((res && res.error) || '操作被拒绝或执行失败'));
			}
			return res;
		});
	};
}

var callList = rpc.declare({ object: 'zora.core', method: 'list', params: ['probe'] });
var callKnownList = rpc.declare({ object: 'zora.core', method: 'knownlist' });
var callKnownAdd = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'knownadd', params: ['mac'] }));
var callRename = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'rename', params: ['mac', 'name'] }));
var callBlock = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'block', params: ['mac', 'host', 'ip', 'source', 'minutes'] }));
var callUnblock = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'unblock', params: ['mac'] }));
var callUnblockAll = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'unblock_all', params: ['confirm'] }));

var callDashboard = rpc.declare({ object: 'zora.core', method: 'dashboard' });
var callTrafficLive = rpc.declare({ object: 'zora.core', method: 'trafficlive', params: ['range', 'day', 'start_at', 'end_at'] });
var callTrafficReset = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'trafficreset' }));
var callSysHealth = rpc.declare({ object: 'zora.core', method: 'syshealth' });
var callSelfCheck = rpc.declare({ object: 'zora.core', method: 'selfcheck' });
var callSync = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'sync' }));
var callFix = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'fix', params: ['id'] }));

var callLimitSet = unwrapWrite(rpc.declare({
	object: 'zora.core',
	method: 'limitset',
	params: ['ip', 'mac', 'up_mbps', 'down_mbps', 'ct_limit', 'days', 'start', 'stop', 'enabled', 'note']
}));
var callLimitDel = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'limitdel', params: ['ip'] }));

var callIpv6Get = rpc.declare({ object: 'zora.core', method: 'ipv6get' });
var callIpv6Set = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'ipv6set', params: ['on_'] }));
var callPanic = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'panic', params: ['on_'] }));

var callAppList = rpc.declare({ object: 'zora.core', method: 'applist' });
var callAppStats = rpc.declare({ object: 'zora.core', method: 'appstats', params: ['range'] });
var callQosList = rpc.declare({ object: 'zora.core', method: 'qoslist' });
var callQosAdd = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'qosadd', params: ['ip', 'app', 'dscp'] }));
var callQosDel = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'qosdel', params: ['id'] }));
var callGameQosGet = rpc.declare({ object: 'zora.core', method: 'gameqosget' });
var callGameQosSet = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'gameqosset', params: ['enabled', 'devices', 'extra_ports', 'interval'] }));
var callTagView = rpc.declare({ object: 'zora.core', method: 'tagview' });
var callFlows = rpc.declare({ object: 'zora.core', method: 'flows' });

var callLogList = rpc.declare({ object: 'zora.core', method: 'loglist', params: ['limit'] });
var callBlockAudit = rpc.declare({ object: 'zora.core', method: 'blockaudit', params: ['limit'] });
var callAutoGet = rpc.declare({ object: 'zora.core', method: 'autoget' });
var callAutoSet = unwrapWrite(rpc.declare({
	object: 'zora.core',
	method: 'autoset',
	params: ['enabled', 'threshold', 'window', 'ttl', 'ssh_password', 'ssh_user', 'web_auth']
}));
var callScan = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'scan' }));

var callProxyList = rpc.declare({ object: 'zora.core', method: 'proxylist' });
var callProxyAdd = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'proxyadd', params: ['ip'] }));
var callProxyDel = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'proxydel', params: ['ip'] }));

var callIpList = rpc.declare({ object: 'zora.core', method: 'iplist', params: ['limit', 'cat'] });
var callIpAdd = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'ipadd', params: ['ip', 'note', 'source', 'fast', 'evidence'] }));
var callIpDel = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'ipdel', params: ['ip'] }));
var callIpFlush = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'ipflush', params: ['confirm'] }));

var callDomainList = rpc.declare({ object: 'zora.core', method: 'domainlist' });
var callDomainAdd = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'domainadd', params: ['name'] }));
var callDomainDel = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'domaindel', params: ['name'] }));
var callDomainToggle = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'domaintoggle', params: ['on_'] }));

var callWlList = rpc.declare({ object: 'zora.core', method: 'wllist' });
var callWlAdd = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'wladd', params: ['mac'] }));
var callWlDel = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'wldel', params: ['mac'] }));

var callSchedList = rpc.declare({ object: 'zora.core', method: 'schedlist' });
var callSchedAdd = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'schedadd', params: ['mac', 'days', 'start', 'stop', 'name'] }));
var callSchedDel = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'scheddel', params: ['id'] }));
var callSchedToggle = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'schedtoggle', params: ['id', 'enabled'] }));

var callFeedList = rpc.declare({ object: 'zora.core', method: 'feedlist' });
var callFeedAdd = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'feedadd', params: ['name', 'url', 'interval', 'kind', 'cls'] }));
var callFeedSet = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'feedset', params: ['id', 'interval'] }));
var callFeedDel = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'feeddel', params: ['id'] }));
var callFeedRefresh = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'feedrefresh', params: ['id'] }));

var callWgGet = rpc.declare({ object: 'zora.core', method: 'wgget' });
var callWgAdd = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'wgadd', params: ['name'] }));
var callWgDel = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'wgdel', params: ['pubkey'] }));
var callWgService = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'wgservice', params: ['action'] }));
var callWgSet = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'wgset', params: ['listen_port', 'address', 'mtu'] }));
var callWgPeerIps = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'wgpeerips', params: ['pubkey', 'allowed_ips'] }));
var callWgRename = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'wgrename', params: ['pubkey', 'name'] }));

var callNotifyGet = rpc.declare({ object: 'zora.core', method: 'notifyget' });
var callNotifyAdd = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'notifyadd', params: ['type_', 'name', 'url', 'token', 'chat'] }));
var callNotifyDel = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'notifydel', params: ['id'] }));
var callNotifyToggle = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'notifytoggle', params: ['id', 'enabled'] }));
var callNotifyEvents = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'notifyevents', params: ['events'] }));
var callNotifyTest = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'notifytest', params: ['id'] }));

var callAlertCfgGet = rpc.declare({ object: 'zora.core', method: 'alertcfgget' });
var callAlertCfgSet = unwrapWrite(rpc.declare({
	object: 'zora.core',
	method: 'alertcfgset',
	params: ['report_hour', 'report_top', 'ct_pct', 'mem_avail_mb', 'oom_enabled', 'sys_cooldown_min', 'qos_check_down', 'qos_rt_drop_min', 'qos_cooldown_min']
}));

var callExportConfig = rpc.declare({ object: 'zora.core', method: 'exportconfig' });
var callImportFile = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'importfile', params: ['name'] }));
var callImport = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'importconfig', params: ['payload'] }));
var callStunCheck = rpc.declare({ object: 'zora.core', method: 'stuncheck' });

var callPrefsGet = rpc.declare({ object: 'zora.core', method: 'prefsget' });
var callPrefsSet = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'prefsset', params: ['payload'] }));
var callAppSeed = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'appseed', params: [] }));

var callCapabilities = rpc.declare({ object: 'zora.core', method: 'capabilities' });
var callModulesSnapshot = rpc.declare({ object: 'zora.core', method: 'modules_snapshot', params: ['wants'] });
var callProxyLedger = rpc.declare({ object: 'zora.core', method: 'proxyledger' });
var callProxyMap = rpc.declare({ object: 'zora.core', method: 'proxymap' });
var callDeviceTimeline = rpc.declare({ object: 'zora.core', method: 'devicetimeline' });
var callAutoDirectView = rpc.declare({ object: 'zora.core', method: 'autodirectview' });
var callLiveFlows = rpc.declare({ object: 'zora.core', method: 'liveflows', params: ['limit', 'mode', 'ip'] });
var callWanPulse = rpc.declare({ object: 'zora.core', method: 'wanpulse' });
var callIngressRadar = rpc.declare({ object: 'zora.core', method: 'ingressradar' });
var callDnsRadar = rpc.declare({ object: 'zora.core', method: 'dnsradar' });
var callGroupList = rpc.declare({ object: 'zora.core', method: 'grouplist' });
var callPortList = rpc.declare({ object: 'zora.core', method: 'portlist' });
var callPortPresets = rpc.declare({ object: 'zora.core', method: 'portpresets' });
var callDomainHits = rpc.declare({ object: 'zora.core', method: 'domainhits', params: ['limit'] });
var callSigList = rpc.declare({ object: 'zora.core', method: 'siglist', params: ['name'] });

var callProxyBudgetSet = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'proxybudgetset', params: ['payload'] }));
var callAutoDirectAct = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'autodirectact', params: ['action', 'target'] }));
var callGroupAdd = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'groupadd', params: ['name', 'macs'] }));
var callGroupDel = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'groupdel', params: ['id'] }));
var callGroupSet = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'groupset', params: ['id', 'macs'] }));
var callCurfew = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'curfew', params: ['id', 'minutes'] }));
var callPortTemplate = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'porttemplate', params: ['macs', 'preset'] }));
var callPortAdd = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'portadd', params: ['mac', 'proto', 'port', 'note'] }));
var callPortDel = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'portdel', params: ['id'] }));
var callPortToggle = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'porttoggle', params: ['id', 'enabled'] }));
var callDomainToggleLog = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'domaintogglelog', params: ['on_'] }));
var callSigAdd = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'sigadd', params: ['name', 'proto', 'dport', 'host'] }));
var callSigDel = unwrapWrite(rpc.declare({ object: 'zora.core', method: 'sigdel', params: ['name', 'idx'] }));

var BENTO_STORAGE_KEY = 'zora_bento_v5';
var BENTO_PREV_STORAGE_KEY = 'zora_bento_v4';
var RETIRED_WIDGET_IDS = { caps: true, ingress_radar: true, proxy_ledger: true, wg: true };
var POLL_STORAGE_KEY = 'zora_poll_sec';

var WIDGET_CATALOG = [
	{ id: 'clients',         title: '实时流量与活跃终端',     badge: '4-Way · 终端管控',   desc: '全局直连/代理分流与 LAN 终端实时速率、限速和一键断网',                                   defW: 8, defH: 2, defVisible: true },
	{ id: 'orb',             title: 'Zora Gateway Health',    badge: '网关 · 服务中枢',    desc: '网关硬件规格、CPU/内存/连接数脉搏、WAN/LAN 与核心服务快捷矩阵、IPv6/隔离开关及命令栏',   defW: 4, defH: 2, defVisible: true },
	{ id: 'live_chart',      title: '实时吞吐波形',           badge: '对称轴',             desc: '以上传/下载为中心零轴上下对称波动的 UniFi 风格实时吞吐波形，支持四路分层、量纲切换与游标回看', defW: 6, defH: 2, defVisible: true },
	{ id: 'proxy_map',       title: '代理出入口地图',         badge: '拓扑 · 账本 · WG',   desc: '可视化路由器 WAN、反代/WG 节点与 QR 配置、全球代理/直连流向及节点倍率配额账本',           defW: 6, defH: 2, defVisible: true },
	{ id: 'device_timeline', title: '设备上线时光图',         badge: '24h 在线轨迹',       desc: '按 15 分钟粒度还原全网终端过去 24 小时的在线静默、活跃传输与上下线变动轨迹',               defW: 6, defH: 2, defVisible: true },
	{ id: 'trend',           title: '流量趋势',               badge: '4-Way · 时序分析',   desc: '今天 / 昨天 / 本周 / 本月 / 自定义直连与代理堆叠柱状图',                                 defW: 6, defH: 2, defVisible: true },
	{ id: 'wan_pulse',       title: 'WAN 延迟与链路质量',     badge: 'RTT · 抖动 · 丢包',  desc: '国内基准延迟、DNS 耗时、代理解析脉搏曲线、窗口抖动峰值与 QoS 1:11 丢包',                 defW: 6, defH: 2, defVisible: true },
	{ id: 'apps',            title: '应用流量排行',           badge: 'AppID · DSCP',       desc: '今日 / 7 天应用识别流量排行、占比条与 QoS 标记联动',                                     defW: 6, defH: 2, defVisible: true },
	{ id: 'live_flows',      title: '实时连接流透视镜',       badge: 'Conntrack · 逐流',   desc: '实时四元组连接透视，支持冻结快照、一键拦截域名/IP 或收录进应用特征库',                   defW: 6, defH: 2, defVisible: true },
	{ id: 'autodirect',      title: 'Final 兜底与直连巡检',   badge: 'AutoDirect · 纠偏',  desc: '捕获落入 Final 兜底组的疑似直连域名，一键加入优先探测或忽略',                           defW: 6, defH: 2, defVisible: true, requiresCap: 'proxy' },
	{ id: 'events',          title: '安全防线与准入中心',     badge: '准入 · 拦截 · 审计', desc: 'zora_block 内核同步、陌生新设备准入收件箱、24h 攻击来源画像与拦截审计日志',             defW: 4, defH: 2, defVisible: true },
	{ id: 'dns_radar',       title: 'DNS 拦截与学习雷达',     badge: 'Dnsmasq · 学习池',   desc: '拦截域名命中排行、被动 DNS 国内 CDN 映射样本流与 DNSSEC 透传健康灯',                     defW: 4, defH: 2, defVisible: true },
	{ id: 'groups_curfew',   title: '设备分组与一键宵禁',     badge: '场景组 · 倒计时',    desc: '按房间或场景编组终端，支持一键定时断网宵禁与端口管控模板下发',                           defW: 4, defH: 2, defVisible: true },
	{ id: 'qos',             title: 'QoSmate 队列与直连标记', badge: 'HFSC · CAKE',        desc: '5 级队列流量统计、活跃流 DSCP 分布与直连标记命中明细',                                   defW: 6, defH: 2, defVisible: false, requiresCap: 'qosmate' }
];

var VALID_WIDTHS = [4, 6, 8, 12];
var VALID_HEIGHTS = [1, 2, 3];

function safeCall(promise) {
	return promise.catch(function() { return {}; });
}

function fmtBytes(n) {
	n = Number(n) || 0;
	var u = ['B', 'KB', 'MB', 'GB', 'TB'];
	var i = 0;
	while (n >= 1024 && i < u.length - 1) {
		n /= 1024;
		i++;
	}
	return (i === 0 ? n.toFixed(0) : n.toFixed(1)) + ' ' + u[i];
}

function fmtRate(bytesPerSec) {
	var v = Number(bytesPerSec) || 0;
	if (v < 1024) return v.toFixed(0) + ' B/s';
	if (v < 1024 * 1024) return (v / 1024).toFixed(1) + ' KB/s';
	return (v / (1024 * 1024)).toFixed(2) + ' MB/s';
}

function fmtMbps(bytesPerSec) {
	var mbps = ((Number(bytesPerSec) || 0) * 8) / 1000000;
	return mbps >= 100 ? mbps.toFixed(0) : mbps.toFixed(1);
}

function fmtUptime(sec) {
	sec = Number(sec) || 0;
	var d = Math.floor(sec / 86400);
	var h = Math.floor((sec % 86400) / 3600);
	var m = Math.floor((sec % 3600) / 60);
	if (d > 0) return d + 'd ' + h + 'h';
	if (h > 0) return h + 'h ' + m + 'm';
	return m + 'm';
}

function fmtTime(ts) {
	var n = Number(ts) || 0;
	if (!n) return '-';
	var d = new Date(n * 1000);
	var p = function(x) { return (x < 10 ? '0' : '') + x; };
	return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

function esc(s) {
	return String(s == null ? '' : s)
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
}

function stripEmoji(s) {
	return String(s == null ? '' : s)
		.replace(/[\uD83C-\uDBFF][\uDC00-\uDFFF]/g, '')
		.replace(/[\u2600-\u27BF\uFE0E\uFE0F]/g, '')
		.replace(/\s{2,}/g, ' ')
		.trim();
}

function toNetworkCidr(cidr) {
	var m = String(cidr || '').trim().match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/);
	if (!m) return cidr || '10.66.66.0/24';
	var prefix = Math.max(0, Math.min(32, Number(m[5])));
	var ipNum = (((Number(m[1]) & 255) << 24) | ((Number(m[2]) & 255) << 16) | ((Number(m[3]) & 255) << 8) | (Number(m[4]) & 255)) >>> 0;
	var mask = prefix === 0 ? 0 : ((0xFFFFFFFF << (32 - prefix)) >>> 0);
	var net = (ipNum & mask) >>> 0;
	return ((net >>> 24) & 255) + '.' + ((net >>> 16) & 255) + '.' + ((net >>> 8) & 255) + '.' + (net & 255) + '/' + prefix;
}

function toast(msg, tone) {
	if (window.ZoraShell && window.ZoraShell.showToast) {
		window.ZoraShell.showToast(msg, tone);
	} else {
		ui.addNotification(null, E('p', {}, msg), tone === 'danger' ? 'error' : 'info');
	}
}

function guessDevKind(dev) {
	var n = String((dev && (dev.name || dev.host || dev.ip)) || '').toLowerCase();
	if (/iphone|android|pixel|xiaomi|redmi|oppo|vivo|phone|ipad/.test(n)) return 'mobile';
	if (/ps5|playstation|xbox|switch|steam/.test(n)) return 'console';
	if (/appletv|tv|shield|chromecast|roku/.test(n)) return 'media';
	if (/nas|server|pve|docker|lucky|ubuntu|debian|homelab|synology|qnap/.test(n)) return 'server';
	return 'desktop';
}

function devIconSVG(kind) {
	if (kind === 'mobile')
		return '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="6" y="2" width="12" height="20" rx="2"/><path d="M12 18h.01"/></svg>';
	if (kind === 'console')
		return '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="6" width="20" height="12" rx="4"/><path d="M6 12h4M8 10v4M15 11h.01M18 13h.01"/></svg>';
	if (kind === 'media')
		return '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="4" width="20" height="14" rx="2"/><path d="M8 21h8"/></svg>';
	if (kind === 'server')
		return '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="6" rx="2"/><rect x="3" y="14" width="18" height="6" rx="2"/></svg>';
	return '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M2 20h20"/></svg>';
}

function appHue(name) {
	var s = String(name || '');
	var h = 210;
	for (var i = 0; i < s.length; i++)
		h = (h * 31 + s.charCodeAt(i)) % 360;
	return h;
}

var AVATAR_PALETTE = [
	'linear-gradient(135deg,#3B8BFF,#2470F5)',
	'linear-gradient(135deg,#8B6CFF,#6A44FF)',
	'linear-gradient(135deg,#24D68E,#0EA668)',
	'linear-gradient(135deg,#F59E0B,#D97706)',
	'linear-gradient(135deg,#0EA5E9,#0284C7)',
	'linear-gradient(135deg,#EC4899,#DB2777)'
];

function buildWgTemplate(d, peer, endpoint) {
	var addr0 = (d && Array.isArray(d.addresses) && d.addresses[0]) || '10.66.66.0/24';
	var netCidr = toNetworkCidr(addr0);
	var lanDns = /^\d+\.\d+\.\d+\.\d+$/.test(window.location.hostname || '') ? window.location.hostname : '192.168.1.5';
	var ep = endpoint || ((d && (d.endpoint_host || window.location.hostname || '192.168.1.5')) + (d && d.listen_port ? (':' + d.listen_port) : ''));
	return [
		'[Interface]',
		'# 私钥仅在创建时生成一次，服务端不留存；请填入原设备私钥',
		'PrivateKey = <YOUR_CLIENT_PRIVATE_KEY>',
		'Address = ' + ((peer && peer.tunnel_ip) || '10.66.66.x') + '/32',
		'DNS = ' + lanDns,
		'',
		'[Peer]',
		'PublicKey = ' + ((d && d.server_public_key) || ''),
		'Endpoint = ' + ep,
		'AllowedIPs = 192.168.1.0/24, ' + netCidr,
		'PersistentKeepalive = 25'
	].join('\n');
}

var _qrPromise = null;
function loadQrLib() {
	if (window.qrcode) return Promise.resolve();
	if (_qrPromise) return _qrPromise;
	var src = (window.L && typeof L.resource === 'function')
		? L.resource('zora/qrcode.js')
		: '/luci-static/resources/zora/qrcode.js';
	_qrPromise = new Promise(function(resolve, reject) {
		var s = document.createElement('script');
		s.src = src;
		s.onload = function() { resolve(); };
		s.onerror = function() { reject(new Error('QR 库加载失败')); };
		document.head.appendChild(s);
	});
	return _qrPromise;
}

function renderQrInto(el, text) {
	if (!el) return;
	el.innerHTML = '';
	if (!text) return;
	loadQrLib().then(function() {
		try {
			if (window.qrcode.stringToBytesFuncs && window.qrcode.stringToBytesFuncs['UTF-8'])
				window.qrcode.stringToBytes = window.qrcode.stringToBytesFuncs['UTF-8'];
			var qr = window.qrcode(0, 'M');
			qr.addData(text);
			qr.make();
			el.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 6, scalable: true });
		} catch (e) {
			el.textContent = '二维码生成不可用';
		}
	}).catch(function() {
		el.textContent = '二维码库加载失败';
	});
}

function defaultBentoLayout() {
	return WIDGET_CATALOG.map(function(w) {
		return { id: w.id, w: w.defW, h: w.defH, visible: w.defVisible };
	});
}

function normalizeWidth(w, fallback) {
	w = Number(w);
	return VALID_WIDTHS.indexOf(w) !== -1 ? w : (fallback || 6);
}

function normalizeHeight(h, fallback) {
	h = Number(h);
	return VALID_HEIGHTS.indexOf(h) !== -1 ? h : (fallback || 2);
}

function normalizeBentoLayout(parsed) {
	var defaults = defaultBentoLayout();
	if (!Array.isArray(parsed) || !parsed.length) return defaults;
	var byId = {};
	WIDGET_CATALOG.forEach(function(w) { byId[w.id] = w; });
	var seen = {};
	var out = [];
	parsed.forEach(function(item) {
		if (!item || !item.id || !byId[item.id] || seen[item.id]) return;
		seen[item.id] = true;
		var meta = byId[item.id];
		out.push({
			id: item.id,
			w: normalizeWidth(item.w, meta.defW),
			h: normalizeHeight(item.h, meta.defH),
			visible: item.visible !== false
		});
	});
	var prominentIds = { live_chart: true, proxy_map: true, device_timeline: true };
	var prominentUnseen = [];
	var tailUnseen = [];
	WIDGET_CATALOG.forEach(function(meta) {
		if (!seen[meta.id]) {
			var entry = { id: meta.id, w: meta.defW, h: meta.defH, visible: meta.defVisible };
			if (prominentIds[meta.id]) prominentUnseen.push(entry);
			else tailUnseen.push(entry);
		}
	});
	if (prominentUnseen.length) {
		var anchorIdx = -1;
		for (var p = 0; p < out.length; p++) {
			if (out[p].id === 'proxy_map' || out[p].id === 'live_chart') anchorIdx = p;
		}
		if (anchorIdx < 0) {
			for (var i = 0; i < out.length; i++) {
				if (out[i].id === 'orb') { anchorIdx = i; break; }
			}
		}
		if (anchorIdx < 0) {
			for (var j = 0; j < out.length; j++) {
				if (out[j].id === 'clients') { anchorIdx = j; break; }
			}
		}
		var insertAt = (anchorIdx >= 0) ? (anchorIdx + 1) : 0;
		Array.prototype.splice.apply(out, [insertAt, 0].concat(prominentUnseen));
	}
	tailUnseen.forEach(function(entry) { out.push(entry); });
	return out;
}

var _remotePrefsCache = {};
var _remotePrefsUpdatedAt = 0;
var _prefsSyncTimer = null;

function syncRemotePrefs(patch) {
	if (patch && typeof patch === 'object') {
		Object.keys(patch).forEach(function(k) {
			_remotePrefsCache[k] = patch[k];
		});
		_remotePrefsUpdatedAt = Math.floor(Date.now() / 1000);
		_remotePrefsCache.updated_at = _remotePrefsUpdatedAt;
	}
	if (_prefsSyncTimer) clearTimeout(_prefsSyncTimer);
	_prefsSyncTimer = setTimeout(function() {
		_prefsSyncTimer = null;
		try {
			var payloadObj = {};
			Object.keys(_remotePrefsCache).forEach(function(k) {
				if (k !== 'updated_at') payloadObj[k] = _remotePrefsCache[k];
			});
			callPrefsSet(JSON.stringify(payloadObj)).then(function(res) {
				if (res && res.prefs && res.prefs.updated_at) {
					_remotePrefsUpdatedAt = Number(res.prefs.updated_at) || _remotePrefsUpdatedAt;
					_remotePrefsCache.updated_at = _remotePrefsUpdatedAt;
				}
			}).catch(function() {});
		} catch (e) {}
	}, 250);
}

function hydrateRemotePrefs() {
	return callPrefsGet().then(function(res) {
		var p = (res && res.prefs && typeof res.prefs === 'object') ? res.prefs : {};
		var remoteTs = Number(p.updated_at) || 0;
		var merged = {};
		if (remoteTs >= _remotePrefsUpdatedAt) {
			Object.keys(_remotePrefsCache).forEach(function(k) { merged[k] = _remotePrefsCache[k]; });
			Object.keys(p).forEach(function(k) { merged[k] = p[k]; });
			_remotePrefsUpdatedAt = remoteTs;
		} else {
			Object.keys(p).forEach(function(k) { merged[k] = p[k]; });
			Object.keys(_remotePrefsCache).forEach(function(k) { merged[k] = _remotePrefsCache[k]; });
		}
		_remotePrefsCache = merged;
		return p;
	});
}

function isPreV5Bento(parsed) {
	if (!Array.isArray(parsed) || !parsed.length) return false;
	if (parsed.length > WIDGET_CATALOG.length) return true;
	for (var i = 0; i < parsed.length; i++) {
		if (parsed[i] && RETIRED_WIDGET_IDS[parsed[i].id]) return true;
	}
	return false;
}

function migratePreV5Bento(parsed) {
	var defaults = defaultBentoLayout();
	if (!Array.isArray(parsed) || !parsed.length) return defaults;
	var visById = {};
	parsed.forEach(function(item) {
		if (!item || !item.id || RETIRED_WIDGET_IDS[item.id]) return;
		if (item.id === 'qos') return;
		if (typeof item.visible === 'boolean') {
			visById[item.id] = item.visible;
		}
	});
	return defaults.map(function(entry) {
		if (Object.prototype.hasOwnProperty.call(visById, entry.id)) {
			entry.visible = visById[entry.id];
		}
		return entry;
	});
}

function loadBentoLayout() {
	var defaults = defaultBentoLayout();
	try {
		var raw = localStorage.getItem(BENTO_STORAGE_KEY);
		if (raw) {
			var parsed = JSON.parse(raw);
			return isPreV5Bento(parsed) ? migratePreV5Bento(parsed) : normalizeBentoLayout(parsed);
		}
		var prevRaw = localStorage.getItem(BENTO_PREV_STORAGE_KEY);
		if (prevRaw) {
			var migrated = migratePreV5Bento(JSON.parse(prevRaw));
			saveBentoLayout(migrated, true);
			return migrated;
		}
		return defaults;
	} catch (e) {
		return defaults;
	}
}

function saveBentoLayout(layout, skipRemote) {
	try {
		localStorage.setItem(BENTO_STORAGE_KEY, JSON.stringify(layout));
	} catch (e) {}
	if (!skipRemote) syncRemotePrefs({ bento: layout });
}

function resetBentoLayout() {
	var def = defaultBentoLayout();
	saveBentoLayout(def, true);
	syncRemotePrefs({ bento: def });
	return def;
}

function getPollIntervalSec() {
	try {
		var v = Number(localStorage.getItem(POLL_STORAGE_KEY) || '2');
		if (v === 1 || v === 2 || v === 5) return v;
	} catch (e) {}
	return 2;
}

function setPollIntervalSec(sec, skipRemote) {
	var v = (sec === 1 || sec === 2 || sec === 5) ? sec : 2;
	try { localStorage.setItem(POLL_STORAGE_KEY, String(v)); } catch (e) {}
	if (!skipRemote) syncRemotePrefs({ poll_sec: v });
	return v;
}

return baseclass.extend({
	callList: callList,
	callKnownList: callKnownList,
	callKnownAdd: callKnownAdd,
	callRename: callRename,
	callBlock: callBlock,
	callUnblock: callUnblock,
	callUnblockAll: callUnblockAll,
	callDashboard: callDashboard,
	callTrafficLive: callTrafficLive,
	callTrafficReset: callTrafficReset,
	callSysHealth: callSysHealth,
	callSelfCheck: callSelfCheck,
	callSync: callSync,
	callFix: callFix,
	callLimitSet: callLimitSet,
	callLimitDel: callLimitDel,
	callIpv6Get: callIpv6Get,
	callIpv6Set: callIpv6Set,
	callPanic: callPanic,
	callAppList: callAppList,
	callAppStats: callAppStats,
	callQosList: callQosList,
	callQosAdd: callQosAdd,
	callQosDel: callQosDel,
	callGameQosGet: callGameQosGet,
	callGameQosSet: callGameQosSet,
	callTagView: callTagView,
	callFlows: callFlows,
	callLogList: callLogList,
	callBlockAudit: callBlockAudit,
	callAutoGet: callAutoGet,
	callAutoSet: callAutoSet,
	callScan: callScan,
	callProxyList: callProxyList,
	callProxyAdd: callProxyAdd,
	callProxyDel: callProxyDel,
	callIpList: callIpList,
	callIpAdd: callIpAdd,
	callIpDel: callIpDel,
	callIpFlush: callIpFlush,
	callDomainList: callDomainList,
	callDomainAdd: callDomainAdd,
	callDomainDel: callDomainDel,
	callDomainToggle: callDomainToggle,
	callWlList: callWlList,
	callWlAdd: callWlAdd,
	callWlDel: callWlDel,
	callSchedList: callSchedList,
	callSchedAdd: callSchedAdd,
	callSchedDel: callSchedDel,
	callSchedToggle: callSchedToggle,
	callFeedList: callFeedList,
	callFeedAdd: callFeedAdd,
	callFeedSet: callFeedSet,
	callFeedDel: callFeedDel,
	callFeedRefresh: callFeedRefresh,
	callWgGet: callWgGet,
	callWgAdd: callWgAdd,
	callWgDel: callWgDel,
	callWgService: callWgService,
	callWgSet: callWgSet,
	callWgPeerIps: callWgPeerIps,
	callWgRename: callWgRename,
	callNotifyGet: callNotifyGet,
	callNotifyAdd: callNotifyAdd,
	callNotifyDel: callNotifyDel,
	callNotifyToggle: callNotifyToggle,
	callNotifyEvents: callNotifyEvents,
	callNotifyTest: callNotifyTest,
	callAlertCfgGet: callAlertCfgGet,
	callAlertCfgSet: callAlertCfgSet,
	callExportConfig: callExportConfig,
	callImportFile: callImportFile,
	callImport: callImport,
	callStunCheck: callStunCheck,
	callPrefsGet: callPrefsGet,
	callPrefsSet: callPrefsSet,
	callAppSeed: callAppSeed,
	callCapabilities: callCapabilities,
	callModulesSnapshot: callModulesSnapshot,
	callProxyLedger: callProxyLedger,
	callProxyMap: callProxyMap,
	callDeviceTimeline: callDeviceTimeline,
	callAutoDirectView: callAutoDirectView,
	callLiveFlows: callLiveFlows,
	callWanPulse: callWanPulse,
	callIngressRadar: callIngressRadar,
	callDnsRadar: callDnsRadar,
	callGroupList: callGroupList,
	callPortList: callPortList,
	callPortPresets: callPortPresets,
	callDomainHits: callDomainHits,
	callSigList: callSigList,
	callProxyBudgetSet: callProxyBudgetSet,
	callAutoDirectAct: callAutoDirectAct,
	callGroupAdd: callGroupAdd,
	callGroupDel: callGroupDel,
	callGroupSet: callGroupSet,
	callCurfew: callCurfew,
	callPortTemplate: callPortTemplate,
	callPortAdd: callPortAdd,
	callPortDel: callPortDel,
	callPortToggle: callPortToggle,
	callDomainToggleLog: callDomainToggleLog,
	callSigAdd: callSigAdd,
	callSigDel: callSigDel,

	BENTO_STORAGE_KEY: BENTO_STORAGE_KEY,
	WIDGET_CATALOG: WIDGET_CATALOG,
	VALID_WIDTHS: VALID_WIDTHS,
	VALID_HEIGHTS: VALID_HEIGHTS,
	AVATAR_PALETTE: AVATAR_PALETTE,
	buildWgTemplate: buildWgTemplate,
	safeCall: safeCall,
	fmtBytes: fmtBytes,
	fmtRate: fmtRate,
	fmtMbps: fmtMbps,
	fmtUptime: fmtUptime,
	fmtTime: fmtTime,
	esc: esc,
	stripEmoji: stripEmoji,
	toNetworkCidr: toNetworkCidr,
	toast: toast,
	guessDevKind: guessDevKind,
	devIconSVG: devIconSVG,
	appHue: appHue,
	renderQrInto: renderQrInto,
	defaultBentoLayout: defaultBentoLayout,
	normalizeBentoLayout: normalizeBentoLayout,
	isPreV5Bento: isPreV5Bento,
	migratePreV5Bento: migratePreV5Bento,
	hydrateRemotePrefs: hydrateRemotePrefs,
	syncRemotePrefs: syncRemotePrefs,
	loadBentoLayout: loadBentoLayout,
	saveBentoLayout: saveBentoLayout,
	resetBentoLayout: resetBentoLayout,
	getPollIntervalSec: getPollIntervalSec,
	setPollIntervalSec: setPollIntervalSec
});
