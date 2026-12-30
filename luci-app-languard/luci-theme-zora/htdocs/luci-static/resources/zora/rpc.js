'use strict';
'require baseclass';
'require rpc';
'require uci';
'require ui';
'require zora.dom as dom';
'require zora.i18n as zi18n';
'require zora.palette as zpalette';

function unwrapWrite(fn) {
	return function() {
		return fn.apply(null, arguments).then(function(res) {
			if (!res || res.success === false || res.ok === false)
				return Promise.reject(new Error((res && res.error) || (zi18n.isEn() ? 'Operation rejected or failed' : '操作被拒绝或执行失败')));
			return res;
		});
	};
}

// [ubusMethod, csvParamsOrNull, isWrite] ('' => params:[], null/omitted => no params)
var RPC_DEFS = {
	callList: ['list', 'probe'], callKnownList: ['knownlist'], callKnownAdd: ['knownadd', 'mac', 1],
	callRename: ['rename', 'mac,name', 1], callDeviceIconSet: ['deviceiconset', 'mac,icon', 1],
	callCustomIconsGet: ['customiconsget'], callCustomIconSet: ['customiconset', 'key,label,bg,stroke,body,vb', 1],
	callIconSearch: ['iconsearch', 'q,limit'],
	callBlock: ['block', 'mac,host,ip,source,minutes', 1], callUnblock: ['unblock', 'mac', 1],
	callUnblockAll: ['unblock_all', 'confirm', 1], callDashboard: ['dashboard'],
	callTrafficSeries: ['trafficseries', 'span,start_ts,end_ts,max_points'], callTrafficReset: ['trafficreset', null, 1],
	callSysHealth: ['syshealth'], callSelfCheck: ['selfcheck'], callSync: ['sync', null, 1], callFix: ['fix', 'id', 1],
	callLimitSet: ['limitset', 'ip,mac,up_mbps,down_mbps,ct_limit,days,start,stop,enabled,note', 1],
	callLimitDel: ['limitdel', 'ip', 1], callIpv6Get: ['ipv6get'], callIpv6Set: ['ipv6set', 'on_', 1],
	callPanic: ['panic', 'on_', 1], callAppList: ['applist'], callAppStats: ['appstats', 'range,start,end'],
	callDevApps: ['devapps', 'ip,mac,range'], callAppEndpoints: ['appendpoints', 'app,ip,mac'],
	callQosList: ['qoslist'], callQosAdd: ['qosadd', 'ip,app,dscp,schedule', 1], callQosDel: ['qosdel', 'id', 1],
	callGameQosGet: ['gameqosget'], callGameQosSet: ['gameqosset', 'enabled,devices,extra_ports,interval,dry_run', 1],
	callTagView: ['tagview'], callFlows: ['flows'], callLogList: ['loglist', 'limit'], callBlockAudit: ['blockaudit', 'limit'],
	callSnapshotSlice: ['snapshotslice', 'ts,window_sec'],
	callAutoGet: ['autoget'], callAutoSet: ['autoset', 'enabled,threshold,window,ttl,ssh_password,ssh_user,web_auth', 1],
	callScan: ['scan', null, 1], callProxyList: ['proxylist'], callProxyAdd: ['proxyadd', 'ip', 1], callProxyDel: ['proxydel', 'ip', 1],
	callIpList: ['iplist', 'limit,cat'], callIpAdd: ['ipadd', 'ip,note,source,fast,evidence,minutes', 1],
	callIpDel: ['ipdel', 'ip', 1], callIpFlush: ['ipflush', 'confirm', 1], callDomainList: ['domainlist', 'q'],
	callDomainAdd: ['domainadd', 'name,note', 1], callDomainDel: ['domaindel', 'name', 1],
	callDomainAllow: ['domainallow', 'name,note', 1], callDomainAllowDel: ['domainallowdel', 'name', 1],
	callDomainToggle: ['domaintoggle', 'on_', 1], callWlList: ['wllist'], callWlAdd: ['wladd', 'mac', 1], callWlDel: ['wldel', 'mac', 1],
	callSchedList: ['schedlist'], callSchedAdd: ['schedadd', 'mac,days,start,stop,name,mode,month_days,start_at,end_at', 1], callSchedSet: ['schedset', 'id,days,start,stop,name,mode,month_days,start_at,end_at', 1],
	callSchedDel: ['scheddel', 'id', 1], callSchedToggle: ['schedtoggle', 'id,enabled', 1],
	callFeedList: ['feedlist'], callFeedAdd: ['feedadd', 'name,url,interval,kind,cls', 1],
	callFeedSet: ['feedset', 'id,interval', 1], callFeedDel: ['feeddel', 'id', 1], callFeedRefresh: ['feedrefresh', 'id', 1],
	callWgGet: ['wgget'], callWgAdd: ['wgadd', 'name', 1], callWgDel: ['wgdel', 'pubkey', 1],
	callWgService: ['wgservice', 'action', 1], callWgSet: ['wgset', 'listen_port,address,mtu', 1],
	callWgPeerIps: ['wgpeerips', 'pubkey,allowed_ips', 1], callWgRename: ['wgrename', 'pubkey,name', 1],
	callTunnelsGet: ['tunnelsget'],
	callNotifyGet: ['notifyget'], callNotifyAdd: ['notifyadd', 'type_,name,url,token,chat', 1],
	callNotifyDel: ['notifydel', 'id', 1], callNotifyToggle: ['notifytoggle', 'id,enabled', 1],
	callNotifyEvents: ['notifyevents', 'events', 1], callNotifyChannelSet: ['notifychannelset', 'id,events', 1], callNotifyTest: ['notifytest', 'id', 1], callAlertCfgGet: ['alertcfgget'],
	callAlertCfgSet: ['alertcfgset', 'report_hour,report_top,ct_pct,mem_avail_mb,oom_enabled,sys_cooldown_min,qos_check_down,qos_rt_drop_min,qos_cooldown_min,report_opts', 1],
	callDailyReportTest: ['dailyreporttest', '', 1], callDailyReportPreview: ['dailyreportpreview', 'report_opts'],
	callExportConfig: ['exportconfig'], callImportFile: ['importfile', 'name', 1], callImport: ['importconfig', 'payload', 1],
	callStunCheck: ['stuncheck'], callPrefsGet: ['prefsget'], callPrefsSet: ['prefsset', 'payload', 1],
	callAppSeed: ['appseed', '', 1], callCapabilities: ['capabilities'], callModulesSnapshot: ['modules_snapshot', 'wants'],
	callProxyLedger: ['proxyledger', 'range,show_stale'], callProxyLedgerPrune: ['proxyledgerprune', 'mode', 1],
	callProxyMap: ['proxymap'], callDeviceTimeline: ['devicetimeline'], callDeviceTraffic: ['devicetraffic', 'ip,day'],
	callAutoDirectView: ['autodirectview'], callAutoDirectStatus: ['autodirectstatus', '', 1], callLiveFlows: ['liveflows', 'limit,mode,ip'], callWanPulse: ['wanpulse'],
	callWanPulseSeries: ['wanpulseseries', 'span,start_ts,end_ts,max_points'],
	callIngressRadar: ['ingressradar'], callDnsRadar: ['dnsradar', 'range'], callGroupList: ['grouplist'],
	callPortList: ['portlist'], callPortPresets: ['portpresets'], callDomainHits: ['domainhits', 'limit,range'],
	callSigList: ['siglist', 'name'], callProxyBudgetSet: ['proxybudgetset', 'payload', 1],
	callProxySelect: ['proxyselect', 'group,node', 1], callAutoDirectAct: ['autodirectact', 'action,target,group', 1],
	callGroupAdd: ['groupadd', 'name,macs,schedules,policy', 1], callGroupDel: ['groupdel', 'id', 1],
	callGroupSet: ['groupset', 'id,name,macs,schedules,policy', 1], callCurfew: ['curfew', 'id,minutes', 1],
	callPortTemplate: ['porttemplate', 'macs,preset', 1], callPortAdd: ['portadd', 'mac,proto,port,note', 1],
	callPortDel: ['portdel', 'id', 1], callPortToggle: ['porttoggle', 'id,enabled', 1],
	callDomainToggleLog: ['domaintogglelog', 'on_', 1], callSigAdd: ['sigadd', 'name,proto,dport,host,ip', 1],
	callSigDel: ['sigdel', 'name,idx', 1], callSigRestore: ['sigrestore', 'name', 1],
	callUpdateCheck: ['updatecheck', 'force'], callUpdateStatus: ['updatestatus'], callUpdateApply: ['updateapply', 'version', 1],
	callWallpaperGet: ['wallpaperget'], callWallpaperRefresh: ['wallpaperrefresh', 'force', 1],
	callWallpaperUpload: ['wallpaperupload', 'action,data,seq', 1], callEvLogList: ['evloglist', 'level,source,q,limit'],
	callEvLogClear: ['evlogclear', '', 1], callEvLogDebug: ['evlogdebug', 'enabled', 1],
	callAppDel: ['appdel', 'id,confirm', 1], callStorageStatus: ['storagestatus'],
	callStorageClean: ['storageclean', 'target,confirm', 1], callStoragePolicySet: ['storagepolicyset', 'payload', 1],
	callDomainPause: ['domainpause', 'seconds', 1], callAdguardStatus: ['adguardstatus'], callFeedPresets: ['feedpresets'],
	callFeaturesGet: ['featuresget'], callFeaturesSet: ['featuresset', 'payload', 1],
	callGeoipStatus: ['geoipstatus'], callGeoipSet: ['geoipset', 'payload', 1],
	callGeoipDownload: ['geoipdownload', 'id,url', 1], callGeoipDel: ['geoipdel', 'target', 1]
};

function declareMap(defs) {
	var out = {};
	Object.keys(defs).forEach(function(key) {
		var d = defs[key], spec = { object: 'zora.core', method: d[0] };
		if (typeof d[1] === 'string') spec.params = d[1] ? d[1].split(',') : [];
		var fn = rpc.declare(spec);
		out[key] = d[2] ? unwrapWrite(fn) : fn;
	});
	return out;
}

var rpcApi = declareMap(RPC_DEFS);
var _callTrafficLive = rpc.declare({ object: 'zora.core', method: 'trafficlive', params: ['range', 'day', 'start_at', 'end_at', 'start_ts', 'end_ts'] });
var _callTrafficLiveV4 = rpc.declare({ object: 'zora.core', method: 'trafficlive', params: ['range', 'day', 'start_at', 'end_at', 'start_ts', 'end_ts', 'want_1s'] });
function callTrafficLive() {
	var args = Array.prototype.slice.call(arguments), opts = null;
	if (args.length && args[args.length - 1] && typeof args[args.length - 1] === 'object') opts = args.pop();
	var base;
	if (args.length === 3 || (args.length === 2 && args[0] !== 'day'))
		base = [args[0], undefined, undefined, undefined, args[1], args[2]];
	else base = args.slice();
	while (base.length && base[base.length - 1] === undefined) base.pop();
	if (opts && opts.want_1s) {
		var full = base.slice();
		while (full.length < 6) full.push(undefined);
		return _callTrafficLiveV4.apply(null, full.concat(['1']));
	}
	return _callTrafficLive.apply(null, base);
}
var _callDnsLog = rpc.declare({ object: 'zora.core', method: 'dnslog', params: ['q', 'client', 'status', 'qtype', 'offset', 'limit'] });
function callDnsLog(opts) {
	var o = (opts && typeof opts === 'object') ? opts : {};
	return _callDnsLog(
		o.q != null ? String(o.q) : '',
		o.client != null ? String(o.client) : '',
		o.status != null ? String(o.status) : '',
		o.qtype != null ? String(o.qtype) : '',
		o.offset != null ? String(o.offset) : '0',
		o.limit != null ? String(o.limit) : '50'
	);
}
var _callFlowLog = rpc.declare({ object: 'zora.core', method: 'flowlog', params: ['q', 'client', 'mode', 'app', 'offset', 'limit'] });
function callFlowLog(opts) {
	var o = (opts && typeof opts === 'object') ? opts : {};
	return _callFlowLog(
		o.q != null ? String(o.q) : '',
		o.client != null ? String(o.client) : '',
		o.mode != null ? String(o.mode) : '',
		o.app != null ? String(o.app) : '',
		o.offset != null ? String(o.offset) : '0',
		o.limit != null ? String(o.limit) : '50'
	);
}

var BENTO_STORAGE_KEY = 'zora_bento_v5', BENTO_PREV_STORAGE_KEY = 'zora_bento_v4';
var RETIRED_WIDGET_IDS = { caps: true, ingress_radar: true, proxy_ledger: true, wg: true };
var POLL_STORAGE_KEY = 'zora_poll_sec', SLOW_POLL_STORAGE_KEY = 'zora_slow_poll_sec',
	DNS_POLL_STORAGE_KEY = 'zora_dns_poll_sec', HISTORY_POLL_STORAGE_KEY = 'zora_history_poll_sec',
	SITE_PROBE_STORAGE_KEY = 'zora_site_probe_sec', SITE_PROBES_STORAGE_KEY = 'zora_site_probes', EVLOG_POLL_STORAGE_KEY = 'zora_evlog_poll_sec',
	WALLPAPER_STORAGE_KEY = 'zora_wallpaper', WALLPAPER_URL_STORAGE_KEY = 'zora_wallpaper_url',
	STORAGE_SURFACE = 'zora_surface',
	PALETTE_STORAGE_KEY = 'zora_palette', PALETTE_CUSTOM_STORAGE_KEY = 'zora_palette_custom', IFACE_COLORS_STORAGE_KEY = 'zora_iface_colors';
var STUN_SERVERS_STORAGE_KEY = 'zora_stun_servers';
var VALID_WIDTHS = [4, 6, 8, 12], VALID_HEIGHTS = [1, 2, 3];
var AVATAR_PALETTE = ['#4B6B8A', '#3F7A77', '#5A6577', '#4D748E', '#7B6B5A', '#4A7562', '#645E78', '#475569'];

var WIDGET_DEFS = [
	{ id: 'clients', defW: 8, defH: 2, defVisible: true }, { id: 'orb', defW: 4, defH: 2, defVisible: true },
	{ id: 'live_chart', defW: 6, defH: 2, defVisible: true }, { id: 'proxy_map', defW: 6, defH: 2, defVisible: true },
	{ id: 'device_timeline', defW: 6, defH: 2, defVisible: true }, { id: 'trend', defW: 6, defH: 2, defVisible: true },
	{ id: 'wan_pulse', defW: 6, defH: 2, defVisible: true }, { id: 'apps', defW: 6, defH: 2, defVisible: true },
	{ id: 'live_flows', defW: 6, defH: 2, defVisible: true },
	{ id: 'autodirect', defW: 6, defH: 2, defVisible: true, requiresCap: 'proxy' },
	{ id: 'events', defW: 4, defH: 2, defVisible: true }, { id: 'dns_radar', defW: 4, defH: 2, defVisible: true },
	{ id: 'groups_curfew', defW: 4, defH: 2, defVisible: true },
	{ id: 'qos', defW: 6, defH: 2, defVisible: false, requiresCap: 'qosmate' }
];

var WIDGET_CATALOG = WIDGET_DEFS.map(function(w) {
	var item = { id: w.id, defW: w.defW, defH: w.defH, defVisible: w.defVisible };
	if (w.requiresCap) item.requiresCap = w.requiresCap;
	Object.defineProperties(item, {
		title: { enumerable: true, get: function() { return zi18n.t('card.' + w.id + '.title'); } },
		badge: { enumerable: true, get: function() { return zi18n.t('card.' + w.id + '.badge'); } },
		desc:  { enumerable: true, get: function() { return zi18n.t('card.' + w.id + '.desc'); } }
	});
	return item;
});

function snapshotWidgetMeta(w) {
	var out = { id: w.id, title: zi18n.t('card.' + w.id + '.title'), badge: zi18n.t('card.' + w.id + '.badge'), desc: zi18n.t('card.' + w.id + '.desc'), defW: w.defW, defH: w.defH, defVisible: w.defVisible };
	if (w.requiresCap) out.requiresCap = w.requiresCap;
	return out;
}
function getWidgetMeta(id) {
	for (var i = 0; i < WIDGET_DEFS.length; i++) if (WIDGET_DEFS[i].id === id) return snapshotWidgetMeta(WIDGET_DEFS[i]);
	return null;
}
function getWidgetCatalog() { return WIDGET_DEFS.map(snapshotWidgetMeta); }
function safeCall(promise) { return promise.catch(function() { return {}; }); }

function fmtBytes(n) {
	n = Number(n) || 0;
	var u = ['B', 'KB', 'MB', 'GB', 'TB'], i = 0;
	while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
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
	var d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
	return d > 0 ? (d + 'd ' + h + 'h') : (h > 0 ? (h + 'h ' + m + 'm') : (m + 'm'));
}
function fmtTime(ts) {
	var n = Number(ts) || 0;
	if (!n) return '-';
	var d = new Date(n * 1000);
	return dom.pad2(d.getMonth() + 1) + '-' + dom.pad2(d.getDate()) + ' ' + dom.pad2(d.getHours()) + ':' + dom.pad2(d.getMinutes());
}
function stripEmoji(s) {
	return String(s == null ? '' : s).replace(/[\uD83C-\uDBFF][\uDC00-\uDFFF]/g, '').replace(/[\u2600-\u27BF\uFE0E\uFE0F]/g, '').replace(/\s{2,}/g, ' ').trim();
}
function toNetworkCidr(cidr) {
	var m = String(cidr || '').trim().match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/);
	if (!m) return cidr || '10.66.66.0/24';
	var prefix = Math.max(0, Math.min(32, Number(m[5])));
	var ipNum = (((Number(m[1]) & 255) << 24) | ((Number(m[2]) & 255) << 16) | ((Number(m[3]) & 255) << 8) | (Number(m[4]) & 255)) >>> 0;
	var net = (ipNum & (prefix === 0 ? 0 : ((0xFFFFFFFF << (32 - prefix)) >>> 0))) >>> 0;
	return ((net >>> 24) & 255) + '.' + ((net >>> 16) & 255) + '.' + ((net >>> 8) & 255) + '.' + (net & 255) + '/' + prefix;
}
function toast(msg, tone, opts) {
	if (window.ZoraShell && window.ZoraShell.showToast) window.ZoraShell.showToast(msg, tone, opts);
	else ui.addNotification(null, E('p', {}, msg), tone === 'danger' ? 'error' : 'info');
}
function guessDevKind(dev) {
	var n = String((dev && (dev.name || dev.host || dev.ip)) || '').toLowerCase();
	if (/iphone|android|pixel|xiaomi|redmi|oppo|vivo|phone|ipad/.test(n)) return 'mobile';
	if (/ps5|playstation|xbox|switch|steam/.test(n)) return 'console';
	if (/appletv|tv|shield|chromecast|roku/.test(n)) return 'media';
	if (/nas|server|pve|docker|lucky|ubuntu|debian|homelab|synology|qnap/.test(n)) return 'server';
	return 'desktop';
}
var DEV_SVG_BODY = {
	mobile: '<rect x="6" y="2" width="12" height="20" rx="2"/><path d="M12 18h.01"/>',
	console: '<rect x="2" y="6" width="20" height="12" rx="4"/><path d="M6 12h4M8 10v4M15 11h.01M18 13h.01"/>',
	media: '<rect x="2" y="4" width="20" height="14" rx="2"/><path d="M8 21h8"/>',
	server: '<rect x="3" y="4" width="18" height="6" rx="2"/><rect x="3" y="14" width="18" height="6" rx="2"/>',
	desktop: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M2 20h20"/>'
};
function devIconSVG(kind) {
	return '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">' + (DEV_SVG_BODY[kind] || DEV_SVG_BODY.desktop) + '</svg>';
}
function appHue(name) {
	var s = String(name || ''), h = 210;
	for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 360;
	return h;
}
function buildWgTemplate(d, peer, endpoint) {
	var addr0 = (d && Array.isArray(d.addresses) && d.addresses[0]) || '10.66.66.0/24';
	var host = (typeof window !== 'undefined' && window.location && window.location.hostname) || '';
	var lanDns = (d && d.lan_ip) || (/^\d+\.\d+\.\d+\.\d+$/.test(host) ? host : '');
	var epHost = (d && d.endpoint_host) || host || '';
	var ep = endpoint || (epHost ? (epHost + (d && d.listen_port ? (':' + d.listen_port) : '')) : '<YOUR_ROUTER_ENDPOINT>');
	var allowed = [];
	if (d && d.lan_cidr) allowed.push(d.lan_cidr);
	else if (lanDns && /^\d+\.\d+\.\d+\.\d+$/.test(lanDns)) allowed.push(toNetworkCidr(lanDns + '/24'));
	allowed.push(toNetworkCidr(addr0));
	var lines = ['[Interface]', '# 私钥仅在创建时生成一次，服务端不留存；请填入原设备私钥', 'PrivateKey = <YOUR_CLIENT_PRIVATE_KEY>',
		'Address = ' + ((peer && peer.tunnel_ip) || '10.66.66.x') + '/32'];
	if (lanDns) lines.push('DNS = ' + lanDns);
	var mtu = d && Number(d.mtu);
	if (mtu && isFinite(mtu) && mtu > 0) lines.push('MTU = ' + Math.floor(mtu));
	lines.push('', '[Peer]', 'PublicKey = ' + ((d && d.server_public_key) || ''), 'Endpoint = ' + ep,
		'AllowedIPs = ' + allowed.join(', '), 'PersistentKeepalive = 25');
	return lines.join('\n');
}

var _qrPromise = null;
function loadQrLib() {
	if (window.qrcode) return Promise.resolve();
	if (_qrPromise) return _qrPromise;
	var src = (window.L && typeof L.resource === 'function') ? L.resource('zora/qrcode.js') : '/luci-static/resources/zora/qrcode.js';
	_qrPromise = new Promise(function(resolve, reject) {
		var s = document.createElement('script');
		s.src = src; s.onload = function() { resolve(); }; s.onerror = function() { reject(new Error('QR 库加载失败')); };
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
			var qr = window.qrcode(0, 'M'); qr.addData(text); qr.make();
			el.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 6, scalable: true });
		} catch (e) { el.textContent = '二维码生成不可用'; }
	}).catch(function() { el.textContent = '二维码库加载失败'; });
}

function defaultBentoLayout() { return WIDGET_CATALOG.map(function(w) { return { id: w.id, w: w.defW, h: w.defH, visible: w.defVisible }; }); }
function normalizeWidth(w, fb) { w = Number(w); return VALID_WIDTHS.indexOf(w) !== -1 ? w : (fb || 6); }
function normalizeHeight(h, fb) { h = Number(h); return VALID_HEIGHTS.indexOf(h) !== -1 ? h : (fb || 2); }
function isRetiredId(id) { return typeof id === 'string' && Object.prototype.hasOwnProperty.call(RETIRED_WIDGET_IDS, id); }

function normalizeBentoLayout(parsed) {
	var defaults = defaultBentoLayout();
	if (!Array.isArray(parsed) || !parsed.length) return defaults;
	var byId = Object.create(null), seen = Object.create(null), out = [];
	WIDGET_CATALOG.forEach(function(w) { byId[w.id] = w; });
	parsed.forEach(function(item) {
		if (!item || typeof item.id !== 'string' || !byId[item.id] || seen[item.id]) return;
		seen[item.id] = true;
		var meta = byId[item.id];
		out.push({ id: item.id, w: normalizeWidth(item.w, meta.defW), h: normalizeHeight(item.h, meta.defH), visible: item.visible !== false });
	});
	var prominentIds = Object.create(null), prominentUnseen = [], tailUnseen = [];
	prominentIds.live_chart = prominentIds.proxy_map = prominentIds.device_timeline = true;
	WIDGET_CATALOG.forEach(function(meta) {
		if (!seen[meta.id]) (prominentIds[meta.id] ? prominentUnseen : tailUnseen).push({ id: meta.id, w: meta.defW, h: meta.defH, visible: meta.defVisible });
	});
	if (prominentUnseen.length) {
		var anchorIdx = -1;
		for (var p = 0; p < out.length; p++) if (out[p].id === 'proxy_map' || out[p].id === 'live_chart') anchorIdx = p;
		if (anchorIdx < 0) for (var i = 0; i < out.length; i++) if (out[i].id === 'orb') { anchorIdx = i; break; }
		if (anchorIdx < 0) for (var j = 0; j < out.length; j++) if (out[j].id === 'clients') { anchorIdx = j; break; }
		Array.prototype.splice.apply(out, [(anchorIdx >= 0 ? anchorIdx + 1 : 0), 0].concat(prominentUnseen));
	}
	tailUnseen.forEach(function(entry) { out.push(entry); });
	return out;
}

var _remotePrefsCache = {}, _remotePrefsUpdatedAt = 0, _prefsSyncTimer = null;
var _live1sSupported = false;
var REMOTE_CADENCE_SPEC = {
	poll_sec: { tiers: [1, 2, 5, 10], def: 2 },
	slow_poll_sec: { tiers: [5, 15, 30], def: 15 },
	dns_poll_sec: { tiers: [0, 1, 3, 10], def: 3 },
	history_poll_sec: { tiers: [5, 15, 30], def: 15 },
	site_probe_sec: { tiers: [0, 15, 30, 60], def: 30 },
	evlog_poll_sec: { tiers: [1, 3, 10], def: 3 }
};
function sanitizeRemoteCadence(key, value) {
	var spec = REMOTE_CADENCE_SPEC[key];
	if (!spec) return value;
	var n = Number(value);
	return spec.tiers.indexOf(n) !== -1 ? n : spec.def;
}

function hasZoraCore() {
	if (typeof window !== 'undefined' && window.__ZORA_CORE === false) return false;
	if (typeof document !== 'undefined' && document.documentElement && document.documentElement.getAttribute('data-zora-core') === '0') return false;
	return true;
}

function syncRemotePrefs(patch, immediate) {
	if (!hasZoraCore()) return;
	if (patch && typeof patch === 'object') {
		Object.keys(patch).forEach(function(k) {
			_remotePrefsCache[k] = REMOTE_CADENCE_SPEC[k] ? sanitizeRemoteCadence(k, patch[k]) : patch[k];
		});
		_remotePrefsUpdatedAt = Math.floor(Date.now() / 1000);
		_remotePrefsCache.updated_at = _remotePrefsUpdatedAt;
	}
	var flush = function() {
		_prefsSyncTimer = null;
		if (!hasZoraCore()) return;
		try {
			var payload = {};
			Object.keys(_remotePrefsCache).forEach(function(k) {
				if (k === 'updated_at') return;
				payload[k] = REMOTE_CADENCE_SPEC[k] ? sanitizeRemoteCadence(k, _remotePrefsCache[k]) : _remotePrefsCache[k];
			});
			rpcApi.callPrefsSet(JSON.stringify(payload)).then(function(res) {
				if (res && res.success === false) {
					console.warn('[zora] prefsset rejected:', res.error || res);
					return;
				}
				if (res && res.prefs && res.prefs.updated_at) _remotePrefsCache.updated_at = _remotePrefsUpdatedAt = Number(res.prefs.updated_at) || _remotePrefsUpdatedAt;
			}).catch(function(err) { console.warn('[zora] prefsset failed:', err && err.message ? err.message : err); });
		} catch (e) {}
	};
	if (_prefsSyncTimer) { clearTimeout(_prefsSyncTimer); _prefsSyncTimer = null; }
	if (immediate) flush();
	else _prefsSyncTimer = setTimeout(flush, 250);
}

function hydrateRemotePrefs() {
	if (!hasZoraCore()) return Promise.resolve({});
	return rpcApi.callPrefsGet().then(function(res) {
		var p = (res && res.prefs && typeof res.prefs === 'object') ? res.prefs : {};
		var remoteTs = Number(p.updated_at) || 0, merged = {};
		var newer = remoteTs >= _remotePrefsUpdatedAt;
		if (newer) _remotePrefsUpdatedAt = remoteTs;
		Object.keys(newer ? _remotePrefsCache : p).forEach(function(k) { merged[k] = (newer ? _remotePrefsCache : p)[k]; });
		Object.keys(newer ? p : _remotePrefsCache).forEach(function(k) { merged[k] = (newer ? p : _remotePrefsCache)[k]; });
		_remotePrefsCache = merged;
		if (newer) {
			if (p.poll_sec !== undefined && p.poll_sec !== null && p.poll_sec !== '') {
				var pp = Number(p.poll_sec);
				var ppNorm = (pp === 1 || pp === 2 || pp === 5 || pp === 10) ? pp : 2;
				_remotePrefsCache.poll_sec = ppNorm; p.poll_sec = ppNorm;
				if (ppNorm !== readCadenceSec(POLL_STORAGE_KEY, [1, 2, 5, 10], 2))
					writeCadenceSec(POLL_STORAGE_KEY, 'poll_sec', [1, 2, 5, 10], 2, ppNorm, true);
			}
			if (p.slow_poll_sec !== undefined && p.slow_poll_sec !== null && p.slow_poll_sec !== '') {
				var sp = Number(p.slow_poll_sec);
				var spNorm = (sp === 5 || sp === 15 || sp === 30) ? sp : 15;
				_remotePrefsCache.slow_poll_sec = spNorm; p.slow_poll_sec = spNorm;
				if (spNorm !== getSlowPollIntervalSec()) setSlowPollIntervalSec(spNorm, true);
			}
			if (p.dns_poll_sec !== undefined && p.dns_poll_sec !== null && p.dns_poll_sec !== '') {
				var dp = Number(p.dns_poll_sec);
				var dpNorm = (dp === 0 || dp === 1 || dp === 3 || dp === 10) ? dp : 3;
				_remotePrefsCache.dns_poll_sec = dpNorm; p.dns_poll_sec = dpNorm;
				if (dpNorm !== getDnsPollSec()) setDnsPollSec(dpNorm, true);
			}
			if (p.history_poll_sec !== undefined && p.history_poll_sec !== null && p.history_poll_sec !== '') {
				var hp = Number(p.history_poll_sec);
				var hpNorm = (hp === 5 || hp === 15 || hp === 30) ? hp : 15;
				_remotePrefsCache.history_poll_sec = hpNorm; p.history_poll_sec = hpNorm;
				if (hpNorm !== getHistoryPollSec()) setHistoryPollSec(hpNorm, true);
			}
			if (p.site_probe_sec !== undefined && p.site_probe_sec !== null && p.site_probe_sec !== '') {
				var wp = Number(p.site_probe_sec);
				var wpNorm = (wp === 0 || wp === 15 || wp === 30 || wp === 60) ? wp : 30;
				_remotePrefsCache.site_probe_sec = wpNorm; p.site_probe_sec = wpNorm;
				if (wpNorm !== getSiteProbeSec()) setSiteProbeSec(wpNorm, true);
			}
			if (p.evlog_poll_sec !== undefined && p.evlog_poll_sec !== null && p.evlog_poll_sec !== '') {
				var ep = Number(p.evlog_poll_sec);
				var epNorm = (ep === 1 || ep === 3 || ep === 10) ? ep : 3;
				_remotePrefsCache.evlog_poll_sec = epNorm; p.evlog_poll_sec = epNorm;
				if (epNorm !== getEvlogPollSec()) setEvlogPollSec(epNorm, true);
			}
			if (p.palette_custom !== undefined) {
				if (p.palette_custom === null) setPaletteCustom(null, true);
				else if (zpalette.normalizeCustomPalette(p.palette_custom)) setPaletteCustom(p.palette_custom, true);
			}
			if (p.palette !== undefined && p.palette !== null && p.palette !== '') {
				var palNorm = zpalette.normalizePalette(p.palette);
				if (palNorm !== 'custom' || getPaletteCustom()) setPalette(palNorm, true);
			}
			if (p.surface === 'flat' || p.surface === 'liquid') {
				applySurfaceMode(p.surface);
			}
			if (p.iface_colors !== undefined && p.iface_colors !== null) {
				var ic = zpalette.normalizeIfaceColors(p.iface_colors);
				if (ic !== null) setIfaceColors(ic, true);
			}
			if (Array.isArray(p.site_probes) && p.site_probes.length) {
				setSiteProbes(p.site_probes, true);
			} else if (p.site_probes === null && getSiteProbes() !== null) {
				setSiteProbes(null, true);
			}
			if (Array.isArray(p.stun_servers) && p.stun_servers.length) {
				setStunServers(p.stun_servers, true);
			} else if (p.stun_servers === null && getStunServers() !== null) {
				setStunServers(null, true);
			}
		}
		return p;
	});
}

function isPreV5Bento(parsed) {
	if (!Array.isArray(parsed) || !parsed.length) return false;
	if (parsed.length > WIDGET_CATALOG.length) return true;
	for (var i = 0; i < parsed.length; i++) if (parsed[i] && isRetiredId(parsed[i].id)) return true;
	return false;
}
function migratePreV5Bento(parsed) {
	var defaults = defaultBentoLayout();
	if (!Array.isArray(parsed) || !parsed.length) return defaults;
	var visById = Object.create(null);
	parsed.forEach(function(item) {
		if (!item || typeof item.id !== 'string' || isRetiredId(item.id) || item.id === 'qos') return;
		if (typeof item.visible === 'boolean') visById[item.id] = item.visible;
	});
	return defaults.map(function(entry) { if (entry.id in visById) entry.visible = visById[entry.id]; return entry; });
}
function loadBentoLayout() {
	var defaults = defaultBentoLayout();
	try {
		var raw = localStorage.getItem(BENTO_STORAGE_KEY);
		if (raw) { var parsed = JSON.parse(raw); return isPreV5Bento(parsed) ? migratePreV5Bento(parsed) : normalizeBentoLayout(parsed); }
		var prevRaw = localStorage.getItem(BENTO_PREV_STORAGE_KEY);
		if (prevRaw) { var mig = migratePreV5Bento(JSON.parse(prevRaw)); saveBentoLayout(mig, true); return mig; }
		return defaults;
	} catch (e) { return defaults; }
}
function saveBentoLayout(layout, skipRemote, immediate) {
	try { localStorage.setItem(BENTO_STORAGE_KEY, JSON.stringify(layout)); } catch (e) {}
	if (!skipRemote) syncRemotePrefs({ bento: layout }, immediate);
}
function resetBentoLayout() { var def = defaultBentoLayout(); saveBentoLayout(def, true); syncRemotePrefs({ bento: def }); return def; }
function readCadenceSec(storageKey, allowed, fallback) {
	try {
		var raw = localStorage.getItem(storageKey);
		if (raw !== null && raw !== '') {
			var v = Number(raw);
			if (allowed.indexOf(v) !== -1) return v;
			try { localStorage.setItem(storageKey, String(fallback)); } catch (e2) {}
		}
	} catch (e) {}
	return fallback;
}
function writeCadenceSec(storageKey, prefKey, allowed, fallback, sec, skipRemote) {
	var n = Number(sec), v = (allowed.indexOf(n) !== -1) ? n : fallback;
	try { localStorage.setItem(storageKey, String(v)); } catch (e) {}
	if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
		try { window.dispatchEvent(new CustomEvent('zora:poll-changed', { detail: { key: prefKey, sec: v, skipRemote: !!skipRemote, fromSetter: true } })); } catch (e) {}
		if (prefKey === 'slow_poll_sec') {
			try { window.dispatchEvent(new CustomEvent('zora:slow-poll-changed', { detail: { sec: v } })); } catch (e) {}
		}
	}
	if (!skipRemote) {
		var patch = {};
		patch[prefKey] = v;
		syncRemotePrefs(patch);
	}
	return v;
}
function setLive1sSupport(flag) {
	_live1sSupported = !!flag;
	if (!_live1sSupported) {
		try {
			if (Number(localStorage.getItem(POLL_STORAGE_KEY)) === 1) localStorage.setItem(POLL_STORAGE_KEY, '2');
		} catch (e) {}
	}
}
function supports1sSampling() { return _live1sSupported; }
function getPollIntervalSec() {
	var raw = readCadenceSec(POLL_STORAGE_KEY, [1, 2, 5, 10], 2);
	return (raw === 1 && !_live1sSupported) ? 2 : raw;
}
function setPollIntervalSec(sec, skipRemote) {
	var n = Number(sec);
	if (n === 1 && !_live1sSupported) n = 2;
	return writeCadenceSec(POLL_STORAGE_KEY, 'poll_sec', [1, 2, 5, 10], 2, n, skipRemote);
}
function getSlowPollIntervalSec() { return readCadenceSec(SLOW_POLL_STORAGE_KEY, [5, 15, 30], 15); }
function setSlowPollIntervalSec(sec, skipRemote) { return writeCadenceSec(SLOW_POLL_STORAGE_KEY, 'slow_poll_sec', [5, 15, 30], 15, sec, skipRemote); }
function getDnsPollSec() { return readCadenceSec(DNS_POLL_STORAGE_KEY, [0, 1, 3, 10], 3); }
function setDnsPollSec(sec, skipRemote) { return writeCadenceSec(DNS_POLL_STORAGE_KEY, 'dns_poll_sec', [0, 1, 3, 10], 3, sec, skipRemote); }
function getHistoryPollSec() { return readCadenceSec(HISTORY_POLL_STORAGE_KEY, [5, 15, 30], 15); }
function setHistoryPollSec(sec, skipRemote) { return writeCadenceSec(HISTORY_POLL_STORAGE_KEY, 'history_poll_sec', [5, 15, 30], 15, sec, skipRemote); }
function getSiteProbeSec() { return readCadenceSec(SITE_PROBE_STORAGE_KEY, [0, 15, 30, 60], 30); }
function setSiteProbeSec(sec, skipRemote) { return writeCadenceSec(SITE_PROBE_STORAGE_KEY, 'site_probe_sec', [0, 15, 30, 60], 30, sec, skipRemote); }
function _dispatchSiteProbesChanged(list) {
	if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
		try { window.dispatchEvent(new CustomEvent('zora:site-probes-changed', { detail: { site_probes: list || null } })); } catch (e) {}
	}
}
function getSiteProbes() {
	try {
		var raw = localStorage.getItem(SITE_PROBES_STORAGE_KEY);
		if (!raw) return null;
		var parsed = JSON.parse(raw);
		return Array.isArray(parsed) ? parsed : null;
	} catch (e) { return null; }
}
function setSiteProbes(list, skipRemote) {
	if (list == null) {
		try { localStorage.removeItem(SITE_PROBES_STORAGE_KEY); } catch (e) {}
		_dispatchSiteProbesChanged(null);
		if (!skipRemote) syncRemotePrefs({ site_probes: null });
		return null;
	}
	if (!Array.isArray(list)) return null;
	try { localStorage.setItem(SITE_PROBES_STORAGE_KEY, JSON.stringify(list)); } catch (e) {}
	_dispatchSiteProbesChanged(list);
	if (!skipRemote) syncRemotePrefs({ site_probes: list });
	return list;
}
function _dispatchStunServersChanged(list) {
	if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
		try { window.dispatchEvent(new CustomEvent('zora:stun-servers-changed', { detail: { stun_servers: list || null } })); } catch (e) {}
	}
}
function getStunServers() {
	try {
		var raw = localStorage.getItem(STUN_SERVERS_STORAGE_KEY);
		if (!raw) return null;
		var parsed = JSON.parse(raw);
		return Array.isArray(parsed) ? parsed : null;
	} catch (e) { return null; }
}
function setStunServers(list, skipRemote, immediate) {
	if (list == null) {
		try { localStorage.removeItem(STUN_SERVERS_STORAGE_KEY); } catch (e) {}
		_dispatchStunServersChanged(null);
		if (!skipRemote) syncRemotePrefs({ stun_servers: null }, !!immediate);
		return null;
	}
	if (!Array.isArray(list)) return null;
	try { localStorage.setItem(STUN_SERVERS_STORAGE_KEY, JSON.stringify(list)); } catch (e) {}
	_dispatchStunServersChanged(list);
	if (!skipRemote) syncRemotePrefs({ stun_servers: list }, !!immediate);
	return list;
}
function getEvlogPollSec() { return readCadenceSec(EVLOG_POLL_STORAGE_KEY, [1, 3, 10], 3); }
function setEvlogPollSec(sec, skipRemote) { return writeCadenceSec(EVLOG_POLL_STORAGE_KEY, 'evlog_poll_sec', [1, 3, 10], 3, sec, skipRemote); }
function isSafeWallpaperUrl(u) {
	return typeof u === 'string' && u.length <= 512 && /^(https?:\/\/|\/luci-static\/)[^\s"'()\\<>]+$/.test(u);
}
function getWallpaperMode() {
	try { var m = localStorage.getItem(WALLPAPER_STORAGE_KEY); if (m === 'solid' || m === 'bing' || m === 'custom') return m; } catch (e) {}
	if (typeof document !== 'undefined' && document.documentElement) {
		var attr = document.documentElement.getAttribute('data-zora-wallpaper');
		if (attr === 'solid' || attr === 'bing' || attr === 'custom') return attr;
	}
	return 'solid';
}
function setWallpaperMode(mode, skipRemote) {
	var m = (mode === 'bing' || mode === 'custom' || mode === 'solid') ? mode : 'solid';
	try { localStorage.setItem(WALLPAPER_STORAGE_KEY, m); } catch (e) {}
	if (typeof document !== 'undefined' && document.documentElement) document.documentElement.setAttribute('data-zora-wallpaper', m);
	if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
		try { window.dispatchEvent(new CustomEvent('zora:wallpaper-changed', { detail: { wallpaper: m } })); } catch (e) {}
	}
	if (!skipRemote) syncRemotePrefs({ wallpaper: m });
	return m;
}
function normalizeSurfaceMode(v) {
	return String(v || '').trim().toLowerCase() === 'liquid' ? 'liquid' : 'flat';
}
function getSurfaceMode() {
	if (typeof document !== 'undefined' && document.documentElement) {
		var attr = document.documentElement.getAttribute('data-zora-surface');
		if (attr === 'flat' || attr === 'liquid') return attr;
	}
	try {
		var m = localStorage.getItem(STORAGE_SURFACE);
		if (m === 'flat' || m === 'liquid') return m;
	} catch (e) {}
	return 'flat';
}
function applySurfaceMode(mode) {
	var m = normalizeSurfaceMode(mode);
	if (typeof document !== 'undefined' && document.documentElement) document.documentElement.setAttribute('data-zora-surface', m);
	try { localStorage.setItem(STORAGE_SURFACE, m); } catch (e) {}
	if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
		try { window.dispatchEvent(new CustomEvent('zora:surface-changed', { detail: { surface: m } })); } catch (e) {}
	}
	return m;
}
function setSurfaceMode(mode, skipRemote) {
	var m = applySurfaceMode(mode);
	if (!skipRemote) syncRemotePrefs({ surface: m });
	return m;
}
function getCustomWallpaperUrl() {
	try { var u = localStorage.getItem(WALLPAPER_URL_STORAGE_KEY) || ''; if (isSafeWallpaperUrl(u)) return u; } catch (e) {}
	return '';
}
function setCustomWallpaperUrl(url, skipRemote) {
	var u = String(url || '').trim();
	if (u !== '' && !isSafeWallpaperUrl(u)) return '';
	try { if (u) localStorage.setItem(WALLPAPER_URL_STORAGE_KEY, u); else localStorage.removeItem(WALLPAPER_URL_STORAGE_KEY); } catch (e) {}
	if (typeof document !== 'undefined' && document.documentElement) {
		if (u) document.documentElement.style.setProperty('--zora-custom-wallpaper-url', "url('" + u + "')");
		else document.documentElement.style.removeProperty('--zora-custom-wallpaper-url');
	}
	if (!skipRemote) syncRemotePrefs({ wallpaper_url: u });
	return u;
}
function uploadCustomWallpaper(base64Str) {
	var clean = String(base64Str || '').replace(/[\s\r\n]+/g, '');
	if (!clean) return Promise.reject(new Error('empty image'));
	var CHUNK = 28000, parts = []; // safely below ubus 64KB blobmsg limit
	for (var i = 0; i < clean.length; i += CHUNK) parts.push(clean.slice(i, i + CHUNK));
	var p = rpcApi.callWallpaperUpload('start', parts[0], 0);
	for (var j = 1; j < parts.length; j++) (function(idx, data) { p = p.then(function() { return rpcApi.callWallpaperUpload('chunk', data, idx); }); })(j, parts[j]);
	return p.then(function() { return rpcApi.callWallpaperUpload('commit', '', parts.length); });
}
function _paletteCssProps(keys) {
	var el = (typeof document !== 'undefined') ? document.documentElement : null;
	if (!el || !el.style) return;
	keys.forEach(function(k) {
		var prop = '--' + k.replace(/_/g, '-');
		if (typeof el.style.removeProperty === 'function') el.style.removeProperty(prop);
	});
}
function _dispatchPaletteChanged(palette, custom) {
	if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
		try { window.dispatchEvent(new CustomEvent('zora:palette-changed', { detail: { palette: palette, custom: custom || null } })); } catch (e) {}
	}
}
function _paletteIsDarkMode() {
	try {
		if (typeof document === 'undefined' || !document.documentElement || typeof document.documentElement.getAttribute !== 'function') return false;
		return document.documentElement.getAttribute('data-zora-mode') === 'dark' || document.documentElement.getAttribute('data-darkmode') === 'true';
	} catch (e) { return false; }
}
function applyPalette(palette, custom, skipEvent) {
	var p = zpalette.normalizePalette(palette);
	var c = zpalette.normalizeCustomPalette(custom || null);
	var el = (typeof document !== 'undefined') ? document.documentElement : null;
	var applied = null;
	if (p === 'custom' && c) {
		var isDark = _paletteIsDarkMode();
		applied = {};
		zpalette.CUSTOM_KEYS.forEach(function(k) { applied[k] = zpalette.adaptHexForMode(c[k], isDark); });
	}
	if (el) {
		if (typeof el.setAttribute === 'function') {
			el.setAttribute('data-zora-palette', p);
			el.setAttribute('data-zora-accent', p);
		}
		_paletteCssProps(zpalette.CUSTOM_KEYS);
		if (p === 'custom' && applied && el.style && typeof el.style.setProperty === 'function') {
			zpalette.CUSTOM_KEYS.forEach(function(k) { el.style.setProperty('--' + k.replace(/_/g, '-'), applied[k]); });
		}
	}
	if (!skipEvent) _dispatchPaletteChanged(p, p === 'custom' ? c : null);
	return { palette: p, custom: p === 'custom' ? c : null, applied: applied };
}
function getPaletteCustom() {
	var raw = null;
	try { raw = localStorage.getItem(PALETTE_CUSTOM_STORAGE_KEY); } catch (e) {}
	if (!raw) return null;
	return zpalette.normalizeCustomPalette(raw);
}
function getPalette() {
	var p = 'default';
	try {
		var raw = localStorage.getItem(PALETTE_STORAGE_KEY);
		if (raw) p = zpalette.normalizePalette(raw);
		else if (typeof document !== 'undefined' && document.documentElement && typeof document.documentElement.getAttribute === 'function') {
			p = zpalette.normalizePalette(document.documentElement.getAttribute('data-zora-palette') || 'default');
		}
	} catch (e) {}
	if (p === 'custom' && !getPaletteCustom()) p = 'default';
	return p;
}
function setPalette(palette, skipRemote) {
	var p = zpalette.normalizePalette(palette);
	var c = getPaletteCustom();
	if (p === 'custom' && !c) p = 'default';
	try { localStorage.setItem(PALETTE_STORAGE_KEY, p); } catch (e) {}
	applyPalette(p, c, false);
	if (!skipRemote) syncRemotePrefs({ palette: p });
	return p;
}
function setPaletteCustom(custom, skipRemote) {
	var isClear = custom === null || custom === undefined;
	var c = isClear ? null : zpalette.normalizeCustomPalette(custom);
	if (!isClear && !c) return null;
	try {
		if (c) localStorage.setItem(PALETTE_CUSTOM_STORAGE_KEY, JSON.stringify(c));
		else localStorage.removeItem(PALETTE_CUSTOM_STORAGE_KEY);
	} catch (e) {}
	var cur = getPalette();
	if (cur === 'custom') applyPalette(cur, c, false);
	else _dispatchPaletteChanged(cur, c);
	if (!skipRemote) syncRemotePrefs({ palette_custom: c });
	return c;
}
function getIfaceColors() {
	var raw = null;
	try { raw = localStorage.getItem(IFACE_COLORS_STORAGE_KEY); } catch (e) {}
	if (!raw) return {};
	var parsed = zpalette.normalizeIfaceColors(raw);
	return parsed || {};
}
function setIfaceColors(colors, skipRemote) {
	var c = (colors === null || colors === undefined) ? {} : zpalette.normalizeIfaceColors(colors);
	if (c === null) return null;
	try {
		if (Object.keys(c).length) localStorage.setItem(IFACE_COLORS_STORAGE_KEY, JSON.stringify(c));
		else localStorage.removeItem(IFACE_COLORS_STORAGE_KEY);
	} catch (e) {}
	_dispatchPaletteChanged(getPalette(), getPaletteCustom());
	if (!skipRemote) syncRemotePrefs({ iface_colors: c });
	return c;
}
function _refreshCustomPaletteForTheme() {
	if (getPalette() !== 'custom') return;
	var c = getPaletteCustom();
	if (c) applyPalette('custom', c, false);
}
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function' && !window._zoraPaletteThemeBound) {
	window._zoraPaletteThemeBound = true;
	window.addEventListener('zora:theme-changed', function() { _refreshCustomPaletteForTheme(); });
}
if (typeof document !== 'undefined' && getPalette() === 'custom') {
	var _initPalCustom = getPaletteCustom();
	if (_initPalCustom) applyPalette('custom', _initPalCustom, true);
}
var _luciLangQueue = null, _luciLangPending = null;
function _runLuciLangSync(p) {
	var record = function(target) {
		try {
			var map = { zh_cn: 'zh-cn', zh_tw: 'zh-tw', en: 'en' };
			if (map[target]) localStorage.setItem('zora_last_luci_lang', map[target]);
			else localStorage.removeItem('zora_last_luci_lang');
		} catch (e) {}
	};
	if (!uci || typeof uci.load !== 'function') return Promise.resolve(false);
	return Promise.resolve().then(function() {
		return uci.load('luci');
	}).then(function() {
		var cur = String(uci.get('luci', 'main', 'lang') || '').trim();
		var target = (p === 'auto') ? 'auto' : (p === 'en' ? 'en' : (cur === 'zh_tw' ? 'zh_tw' : 'zh_cn'));
		if (cur === target) { record(target); return false; }
		uci.set('luci', 'main', 'lang', target);
		return Promise.resolve(uci.save()).then(function() { return uci.apply(); }).then(function() { record(target); return true; });
	}).catch(function() { return false; });
}
function syncLuciLang(pref) {
	var p = (pref === 'zh' || pref === 'en' || pref === 'auto') ? pref : 'auto';
	if (_luciLangQueue) {
		_luciLangPending = p;
		return _luciLangQueue;
	}
	var run = function(nextPref) {
		return _runLuciLangSync(nextPref).then(function(changed) {
			if (_luciLangPending !== null) {
				var latest = _luciLangPending;
				_luciLangPending = null;
				if (latest !== nextPref) return run(latest);
			}
			_luciLangQueue = null;
			return changed;
		}).catch(function() {
			_luciLangPending = null;
			_luciLangQueue = null;
			return false;
		});
	};
	_luciLangQueue = run(p);
	return _luciLangQueue;
}

var extras = {
	hasZoraCore: hasZoraCore,
	callTrafficLive: callTrafficLive, callDnsLog: callDnsLog, callFlowLog: callFlowLog, uploadCustomWallpaper: uploadCustomWallpaper,
	i18n: zi18n, t: zi18n.t, isEn: zi18n.isEn, getLang: zi18n.getLang, getLangPref: zi18n.getLangPref, syncLuciLang: syncLuciLang,
	setLang: function(v, skipRemote) {
		var pref = (typeof zi18n.normalizeLangPref === 'function') ? zi18n.normalizeLangPref(v) : ((v === 'zh' || v === 'en' || v === 'auto') ? v : 'auto');
		if (!skipRemote) {
			try { localStorage.setItem('zora_lang_ts', String(Date.now())); } catch (e) {}
		}
		var resolved = zi18n.setLang(pref);
		if (!skipRemote) {
			if (hasZoraCore()) syncRemotePrefs({ lang: pref }, true);
			try { syncLuciLang(pref).catch(function() {}); } catch (e) {}
		}
		return Promise.resolve(resolved);
	},
	BENTO_STORAGE_KEY: BENTO_STORAGE_KEY, RETIRED_WIDGET_IDS: RETIRED_WIDGET_IDS,
	WIDGET_CATALOG: WIDGET_CATALOG, getWidgetMeta: getWidgetMeta, getWidgetCatalog: getWidgetCatalog,
	VALID_WIDTHS: VALID_WIDTHS, VALID_HEIGHTS: VALID_HEIGHTS, AVATAR_PALETTE: AVATAR_PALETTE,
	buildWgTemplate: buildWgTemplate, safeCall: safeCall,
	fmtBytes: fmtBytes, fmtRate: fmtRate, fmtMbps: fmtMbps, fmtUptime: fmtUptime, fmtTime: fmtTime,
	esc: dom.esc, stripEmoji: stripEmoji, toNetworkCidr: toNetworkCidr, toast: toast,
	guessDevKind: guessDevKind, devIconSVG: devIconSVG, appHue: appHue, renderQrInto: renderQrInto,
	defaultBentoLayout: defaultBentoLayout, normalizeBentoLayout: normalizeBentoLayout,
	isPreV5Bento: isPreV5Bento, migratePreV5Bento: migratePreV5Bento,
	hydrateRemotePrefs: hydrateRemotePrefs, syncRemotePrefs: syncRemotePrefs,
	loadBentoLayout: loadBentoLayout, saveBentoLayout: saveBentoLayout, resetBentoLayout: resetBentoLayout,
	getPollIntervalSec: getPollIntervalSec, setPollIntervalSec: setPollIntervalSec,
	setLive1sSupport: setLive1sSupport, supports1sSampling: supports1sSampling,
	getSlowPollIntervalSec: getSlowPollIntervalSec, setSlowPollIntervalSec: setSlowPollIntervalSec,
	getDnsPollSec: getDnsPollSec, setDnsPollSec: setDnsPollSec,
	getHistoryPollSec: getHistoryPollSec, setHistoryPollSec: setHistoryPollSec,
	getSiteProbeSec: getSiteProbeSec, setSiteProbeSec: setSiteProbeSec,
	SITE_PROBES_STORAGE_KEY: SITE_PROBES_STORAGE_KEY, getSiteProbes: getSiteProbes, setSiteProbes: setSiteProbes,
	STUN_SERVERS_STORAGE_KEY: STUN_SERVERS_STORAGE_KEY, getStunServers: getStunServers, setStunServers: setStunServers,
	getEvlogPollSec: getEvlogPollSec, setEvlogPollSec: setEvlogPollSec,
	getWallpaperMode: getWallpaperMode, setWallpaperMode: setWallpaperMode,
	STORAGE_SURFACE: STORAGE_SURFACE, normalizeSurfaceMode: normalizeSurfaceMode,
	getSurfaceMode: getSurfaceMode, applySurfaceMode: applySurfaceMode, setSurfaceMode: setSurfaceMode,
	getCustomWallpaperUrl: getCustomWallpaperUrl, setCustomWallpaperUrl: setCustomWallpaperUrl,
	isSafeWallpaperUrl: isSafeWallpaperUrl,
	getPalette: getPalette, setPalette: setPalette, getPaletteCustom: getPaletteCustom, setPaletteCustom: setPaletteCustom,
	applyPalette: applyPalette, getIfaceColors: getIfaceColors, setIfaceColors: setIfaceColors,
	PALETTE_STORAGE_KEY: PALETTE_STORAGE_KEY, PALETTE_CUSTOM_STORAGE_KEY: PALETTE_CUSTOM_STORAGE_KEY, IFACE_COLORS_STORAGE_KEY: IFACE_COLORS_STORAGE_KEY
};
Object.keys(extras).forEach(function(k) { rpcApi[k] = extras[k]; });

return baseclass.extend(rpcApi);
