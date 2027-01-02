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

// ---------------------------------------------------------------------------
// Real authenticated telemetry WebSocket stream (permanent /ubus RPC fallback)
// ---------------------------------------------------------------------------
// All RPC calls (reads AND writes) stay permanently on LuCI rpc.declare /ubus.
// WebSocket is used ONLY as the real zora-api telemetry push stream:
//   client:  ?ticket=<30s single-use ticket> OR first frame {"type":"auth","token":"zora_tok_..."}
//   server:  {"type":"auth_ok","scope":"readonly"|"admin"}
//            {"type":"telemetry","mode":"full","seq":N,"data":{...}}
//            {"type":"telemetry","mode":"delta","seq":N,"base_seq":M,"patch":{...}}
//   client:  {"type":"resync"} / {"type":"subscribe","delta":true,"want_1s":true}
// The socket is opened ONLY when explicitly configured:
//   window.__ZORA_WS_URL (same-origin wss:// on HTTPS; ws:// refused on HTTPS)
//   OR standalone page with window.__ZORA_WS_TOKEN (first-frame auth) or
//   window.__ZORA_WS_TICKET / __ZORA_WS_USE_TICKET=true / __ZORA_WS_TICKET_ENDPOINT.
// Stock LuCI uhttpd pages never probe any implicit WS endpoint.
var _wsTransportStatus = 'ubus';
var _wsInitAttempted = false;
var _wsPermanentlyFailed = false;
var _wsSocket = null;
var _wsUrl = null;
var _wsConfig = null;
var _wsOpened = false;
var _wsAuthenticated = false;
var _wsEverAuthenticated = false;
var _wsAuthTimer = null;
var _wsReconnectTimer = null;
var _wsReconnectDelay = 1000;
var _wsProbeTimeoutMs = 1500;
var _wsTelemetrySnapshot = null;
var _wsTelemetrySeq = null;
var _wsAuthScope = '';
var _wsPageHideBound = false;

function _wsSetTimeout(fn, ms) {
	if (typeof window !== 'undefined' && window && typeof window.setTimeout === 'function') return window.setTimeout(fn, ms);
	return setTimeout(fn, ms);
}
function _wsClearTimeout(id) {
	if (id === null || id === undefined) return;
	if (typeof window !== 'undefined' && window && typeof window.clearTimeout === 'function') window.clearTimeout(id);
	else clearTimeout(id);
}
function _wsLoc() {
	if (typeof window !== 'undefined' && window && window.location) return window.location;
	if (typeof location !== 'undefined') return location;
	return {};
}
function _wsIsStandalone(loc) {
	var path = String((loc && loc.pathname) || '');
	return !(path === '/luci' || path.indexOf('/luci/') === 0 || path.indexOf('/cgi-bin/luci') === 0);
}
function _wsHost(loc) {
	if (loc && loc.host) return String(loc.host);
	var hn = (loc && loc.hostname) ? String(loc.hostname) : '';
	if (!hn) return '';
	return (loc && loc.port) ? (hn + ':' + String(loc.port)) : hn;
}
function _wsUrlHost(url) {
	var m = /^wss?:\/\/([^\/?#]+)/i.exec(String(url || ''));
	return m ? m[1] : '';
}
function _wsBuildConfig() {
	if (typeof window === 'undefined' || !window || typeof window.WebSocket !== 'function') return null;
	var loc = _wsLoc();
	var pageProto = String((loc && loc.protocol) || 'http:').toLowerCase();
	if (pageProto === 'file:') return null;
	var host = _wsHost(loc);
	if (!host) return null;
	var standalone = _wsIsStandalone(loc);
	var urlOverride = (typeof window.__ZORA_WS_URL === 'string') ? window.__ZORA_WS_URL.trim() : '';
	var token = (typeof window.__ZORA_WS_TOKEN === 'string') ? window.__ZORA_WS_TOKEN.trim() : '';
	var ticket = (typeof window.__ZORA_WS_TICKET === 'string') ? window.__ZORA_WS_TICKET.trim() : '';
	if (!urlOverride && !(standalone && (token || ticket))) return null;
	var url;
	if (urlOverride) {
		if (!/^wss?:\/\//i.test(urlOverride)) return null;
		if (pageProto === 'https:' && /^ws:\/\//i.test(urlOverride)) return null;
		var allowCrossOrigin = !!(window.__ZORA_STANDALONE && window.__ZORA_STANDALONE.active === true);
		if (!allowCrossOrigin && _wsUrlHost(urlOverride).toLowerCase() !== host.toLowerCase()) return null;
		if (/[?&]token=/i.test(urlOverride)) return null; // zora-api rejects permanent token in query
		url = urlOverride;
	} else {
		var scheme = (pageProto === 'https:') ? 'wss://' : 'ws://';
		url = scheme + host + '/api/v1/ws';
	}
	if (ticket && !/[?&]ticket=/i.test(url)) url += (url.indexOf('?') >= 0 ? '&' : '?') + 'ticket=' + encodeURIComponent(ticket);
	var hasTicketQuery = /[?&]ticket=/i.test(url);
	var ticketEndpoint = (typeof window.__ZORA_WS_TICKET_ENDPOINT === 'string' && window.__ZORA_WS_TICKET_ENDPOINT.trim())
		? window.__ZORA_WS_TICKET_ENDPOINT.trim() : '/api/v1/ws-ticket';
	var useTicketFetch = !hasTicketQuery && !!token
		&& (window.__ZORA_WS_USE_TICKET === true || typeof window.__ZORA_WS_TICKET_ENDPOINT === 'string');
	return {
		url: url,
		token: token,
		hasTicketQuery: hasTicketQuery,
		useTicketFetch: useTicketFetch,
		ticketEndpoint: ticketEndpoint
	};
}
function _wsEmitStatus() {
	if (typeof window !== 'undefined' && window && typeof window.dispatchEvent === 'function' && typeof window.CustomEvent === 'function') {
		try {
			window.dispatchEvent(new window.CustomEvent('zora:transport-changed', { detail: { status: _wsTransportStatus, url: _wsUrl } }));
		} catch (e) {}
	}
}
function _wsSetStatus(status) {
	var next = (status === 'ws') ? 'ws' : 'ubus';
	if (_wsTransportStatus === next) return;
	_wsTransportStatus = next;
	_wsEmitStatus();
}
function getTransportStatus() { return _wsTransportStatus; }
function getTransport() { return _wsTransportStatus; }
function isWsTransportActive() { return _wsTransportStatus === 'ws'; }
function _wsDetachSocket(ws) {
	if (!ws) return;
	try {
		ws.onopen = null;
		ws.onmessage = null;
		ws.onerror = null;
		ws.onclose = null;
	} catch (e) {}
	try {
		if (typeof ws.close === 'function' && ws.readyState !== 3) ws.close();
	} catch (e) {}
}
function _wsClearTimers() {
	if (_wsAuthTimer !== null) { _wsClearTimeout(_wsAuthTimer); _wsAuthTimer = null; }
	if (_wsReconnectTimer !== null) { _wsClearTimeout(_wsReconnectTimer); _wsReconnectTimer = null; }
}
function _wsLatchPermanent() {
	_wsPermanentlyFailed = true;
	_wsClearTimers();
	if (_wsSocket) {
		var ws = _wsSocket;
		_wsSocket = null;
		_wsDetachSocket(ws);
	}
	_wsOpened = false;
	_wsAuthenticated = false;
	_wsSetStatus('ubus');
}
function _wsParseMessage(ev) {
	var raw = ev && (ev.data !== undefined ? ev.data : ev);
	if (typeof raw !== 'string') return null;
	try {
		var msg = JSON.parse(raw);
		return (msg && typeof msg === 'object') ? msg : null;
	} catch (e) { return null; }
}
function _wsClone(v) {
	if (Array.isArray(v)) return v.map(_wsClone);
	if (v && typeof v === 'object') {
		var out = {};
		Object.keys(v).forEach(function(k) { out[k] = _wsClone(v[k]); });
		return out;
	}
	return v;
}
function _wsApplyMergePatch(base, patch) {
	if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return _wsClone(patch);
	var out = (base && typeof base === 'object' && !Array.isArray(base)) ? _wsClone(base) : {};
	Object.keys(patch).forEach(function(k) {
		var v = patch[k];
		if (v === null) delete out[k];
		else if (v && typeof v === 'object' && !Array.isArray(v)) out[k] = _wsApplyMergePatch(out[k], v);
		else out[k] = _wsClone(v);
	});
	return out;
}
function _wsDispatchTelemetry(msg) {
	if (typeof window !== 'undefined' && window && typeof window.dispatchEvent === 'function' && typeof window.CustomEvent === 'function') {
		try {
			window.dispatchEvent(new window.CustomEvent('zora:telemetry', {
				detail: {
					seq: msg.seq,
					mode: msg.mode,
					snapshot: _wsTelemetrySnapshot
				}
			}));
		} catch (e) {}
	}
}
function _wsSendControl(payload) {
	if (!_wsSocket || !_wsOpened || !_wsAuthenticated || typeof _wsSocket.send !== 'function') return false;
	try {
		_wsSocket.send(JSON.stringify(payload));
		return true;
	} catch (e) { return false; }
}
function wsResync() { return _wsSendControl({ type: 'resync' }); }
function wsSubscribe(opts) {
	var o = (opts && typeof opts === 'object') ? opts : {};
	var msg = { type: 'subscribe' };
	if (typeof o.delta === 'boolean') msg.delta = o.delta;
	if (typeof o.want_1s === 'boolean') msg.want_1s = o.want_1s;
	if (o.interval !== undefined) msg.interval = o.interval;
	if (o.poll_sec !== undefined) msg.poll_sec = o.poll_sec;
	if (o.sample_sec !== undefined) msg.sample_sec = o.sample_sec;
	return _wsSendControl(msg);
}
function getTelemetrySnapshot() { return _wsTelemetrySnapshot === null ? null : _wsClone(_wsTelemetrySnapshot); }
function _wsHandleTelemetry(ev) {
	var msg = _wsParseMessage(ev);
	if (!msg) return;
	if (msg.type !== 'telemetry') return;
	if (msg.mode === 'full') {
		_wsTelemetrySnapshot = _wsClone(msg.data);
		_wsTelemetrySeq = msg.seq;
		_wsDispatchTelemetry(msg);
	} else if (msg.mode === 'delta') {
		var baseOk = _wsTelemetrySnapshot !== null && (msg.base_seq === undefined || msg.base_seq === _wsTelemetrySeq);
		if (baseOk) {
			_wsTelemetrySnapshot = _wsApplyMergePatch(_wsTelemetrySnapshot, msg.patch);
		} else {
			_wsTelemetrySnapshot = null;
			_wsSendControl({ type: 'resync' });
		}
		_wsTelemetrySeq = msg.seq;
		_wsDispatchTelemetry(msg);
	}
}
function _wsIsStaticTicketConfig(cfg) {
	return !!(cfg && cfg.hasTicketQuery && !cfg.useTicketFetch);
}
function _wsScheduleReconnect() {
	if (_wsPermanentlyFailed || !_wsEverAuthenticated || _wsReconnectTimer !== null) return;
	if (_wsIsStaticTicketConfig(_wsConfig)) { _wsLatchPermanent(); return; }
	var delay = _wsReconnectDelay;
	_wsReconnectDelay = Math.min(_wsReconnectDelay * 2, 30000);
	_wsReconnectTimer = _wsSetTimeout(function() {
		_wsReconnectTimer = null;
		if (_wsPermanentlyFailed) return;
		_wsConnect(true);
	}, delay);
}
function _wsHandleSocketClosed(ws, ev, isReconnect, wasAuthenticated, authFailure) {
	if (ws !== _wsSocket) return;
	var code = (ev && typeof ev.code === 'number') ? ev.code : 0;
	_wsSocket = null;
	_wsDetachSocket(ws);
	_wsOpened = false;
	_wsAuthenticated = false;
	if (_wsAuthTimer !== null) { _wsClearTimeout(_wsAuthTimer); _wsAuthTimer = null; }
	var staticTicket = _wsIsStaticTicketConfig(_wsConfig);
	if (!wasAuthenticated) {
		// Never retry auth failures (4001 / auth timeout / initial bad upgrade):
		// latch permanent /ubus fallback to avoid AuthRateLimiter 429 DoS.
		// Static single-use ?ticket= is burned after first use and must never reconnect.
		if (authFailure || code === 4001 || !isReconnect || staticTicket) { _wsLatchPermanent(); return; }
		_wsSetStatus('ubus');
		_wsScheduleReconnect();
		return;
	}
	if (code === 4001 || staticTicket) { _wsLatchPermanent(); return; }
	_wsSetStatus('ubus');
	_wsScheduleReconnect();
}
function _wsOpenSocket(url, cfg, sendTokenFrame, isReconnect) {
	_wsUrl = url;
	var ws;
	try {
		ws = new window.WebSocket(url);
	} catch (e) {
		if (isReconnect && _wsEverAuthenticated) _wsScheduleReconnect();
		else _wsLatchPermanent();
		return;
	}
	_wsSocket = ws;
	_wsOpened = false;
	_wsAuthenticated = false;
	var authSettled = false;
	_wsAuthTimer = _wsSetTimeout(function() {
		if (ws !== _wsSocket || authSettled) return;
		authSettled = true;
		_wsHandleSocketClosed(ws, { code: 0 }, isReconnect, false, true);
	}, _wsProbeTimeoutMs);
	ws.onopen = function() {
		if (ws !== _wsSocket || authSettled) return;
		_wsOpened = true;
		if (sendTokenFrame && cfg.token) {
			try {
				ws.send(JSON.stringify({ type: 'auth', token: cfg.token }));
			} catch (e) {
				authSettled = true;
				_wsHandleSocketClosed(ws, { code: 0 }, isReconnect, false, true);
			}
		}
	};
	ws.onmessage = function(ev) {
		if (ws !== _wsSocket) return;
		if (!authSettled) {
			var msg = _wsParseMessage(ev);
			if (!msg || msg.type !== 'auth_ok') return; // require real auth_ok before transportStatus=ws
			authSettled = true;
			if (_wsAuthTimer !== null) { _wsClearTimeout(_wsAuthTimer); _wsAuthTimer = null; }
			_wsAuthenticated = true;
			_wsEverAuthenticated = true;
			_wsReconnectDelay = 1000; // reset backoff only after authenticated
			_wsAuthScope = typeof msg.scope === 'string' ? msg.scope : '';
			_wsSetStatus('ws');
			return;
		}
		_wsHandleTelemetry(ev);
	};
	ws.onerror = function() {
		if (ws !== _wsSocket) return;
		if (_wsAuthenticated) _wsHandleSocketClosed(ws, { code: 0 }, isReconnect, true, false);
		// Before auth: wait for onclose (4001/1006) or the 1.5s auth timer.
	};
	ws.onclose = function(ev) {
		if (ws !== _wsSocket) return;
		var wasAuthenticated = _wsAuthenticated;
		var wasSettled = authSettled;
		if (!wasSettled) authSettled = true;
		var evt = ev || { code: 0 };
		_wsHandleSocketClosed(ws, evt, isReconnect, wasAuthenticated, evt && evt.code === 4001);
	};
}
function _wsFetchTicket(cfg) {
	if (typeof window === 'undefined' || !window || typeof window.fetch !== 'function')
		return Promise.reject(new Error('fetch unavailable'));
	var loc = _wsLoc();
	var endpoint = String(cfg.ticketEndpoint || '/api/v1/ws-ticket');
	if (!/^https?:\/\//i.test(endpoint)) {
		var proto = String((loc && loc.protocol) || 'http:');
		var host = _wsHost(loc);
		if (proto !== 'http:' && proto !== 'https:') return Promise.reject(new Error('invalid page scheme'));
		if (!host) return Promise.reject(new Error('missing host'));
		if (endpoint.charAt(0) !== '/') endpoint = '/' + endpoint;
		endpoint = proto + '//' + host + endpoint;
	}
	return window.fetch(endpoint, {
		method: 'POST',
		headers: { 'Authorization': 'Bearer ' + cfg.token },
		credentials: 'omit'
	}).then(function(resp) {
		if (!resp || !resp.ok) throw new Error('ticket request failed');
		return resp.json();
	}).then(function(doc) {
		if (!doc || typeof doc.ticket !== 'string' || !doc.ticket) throw new Error('missing ticket');
		return doc.ticket;
	});
}
function _wsConnect(isReconnect) {
	if (_wsPermanentlyFailed) return;
	var cfg = _wsConfig || _wsBuildConfig();
	if (!cfg) { _wsLatchPermanent(); return; }
	_wsConfig = cfg;
	if (isReconnect && _wsIsStaticTicketConfig(cfg)) { _wsLatchPermanent(); return; }
	if (cfg.useTicketFetch) {
		var ticketSettled = false;
		_wsAuthTimer = _wsSetTimeout(function() {
			if (ticketSettled) return;
			ticketSettled = true;
			_wsLatchPermanent();
		}, _wsProbeTimeoutMs);
		_wsFetchTicket(cfg).then(function(ticket) {
			if (ticketSettled || _wsPermanentlyFailed) return;
			ticketSettled = true;
			if (_wsAuthTimer !== null) { _wsClearTimeout(_wsAuthTimer); _wsAuthTimer = null; }
			var sep = (cfg.url.indexOf('?') >= 0) ? '&' : '?';
			_wsOpenSocket(cfg.url + sep + 'ticket=' + encodeURIComponent(ticket), cfg, false, isReconnect);
		}).catch(function() {
			if (ticketSettled) return;
			ticketSettled = true;
			_wsLatchPermanent();
		});
		return;
	}
	var sendTokenFrame = !cfg.hasTicketQuery && !!cfg.token;
	_wsOpenSocket(cfg.url, cfg, sendTokenFrame, isReconnect);
}
function _wsRegisterPageHide() {
	if (_wsPageHideBound || typeof window === 'undefined' || !window || typeof window.addEventListener !== 'function') return;
	_wsPageHideBound = true;
	var stop = function() {
		_wsPermanentlyFailed = true;
		_wsClearTimers();
		if (_wsSocket) {
			var ws = _wsSocket;
			_wsSocket = null;
			_wsDetachSocket(ws);
		}
		_wsOpened = false;
		_wsAuthenticated = false;
		_wsSetStatus('ubus');
	};
	try {
		window.addEventListener('pagehide', stop);
		window.addEventListener('beforeunload', stop);
	} catch (e) {}
}
function _initWsTransport() {
	if (_wsInitAttempted) return;
	_wsInitAttempted = true;
	_wsRegisterPageHide();
	var cfg = _wsBuildConfig();
	if (!cfg) {
		_wsSetStatus('ubus');
		return;
	}
	_wsConfig = cfg;
	_wsConnect(false);
}
function getWsAuthScope() { return _wsAuthScope; }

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
	callPolicyList: ['policylist'], callPolicyAdd: ['policyadd', 'policy,name', 1], callPolicySet: ['policyset', 'id,policy,name', 1], callPolicyDel: ['policydel', 'id', 1],
	callSchedList: ['schedlist'], callSchedAdd: ['schedadd', 'mac,days,start,stop,name,mode,month_days,start_at,end_at,actions,policy_ids', 1], callSchedSet: ['schedset', 'id,days,start,stop,name,mode,month_days,start_at,end_at,actions,policy_ids', 1],
	callSchedDel: ['scheddel', 'id', 1], callSchedToggle: ['schedtoggle', 'id,enabled', 1],
	callAppQuotaList: ['appquotalist'],
	callAppGroupSet: ['appgroupset', 'id,name,apps', 1],
	callAppGroupDel: ['appgroupdel', 'id', 1],
	callAppQuotaSet: ['appquotaset', 'id,name,enabled,target_type,target,app_groups,apps,daily_limit_min,warn_pct,action,limit_kbps,days', 1],
	callAppQuotaDel: ['appquotadel', 'id', 1],
	callAppQuotaBonus: ['appquotabonus', 'id,add_min,reset', 1],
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
	callAutoDirectView: ['autodirectview'], callAutoDirectStatus: ['autodirectstatus', '', 1], callLiveFlows: ['liveflows', 'limit,mode,ip,proto'], callWanPulse: ['wanpulse'],
	callWanPulseSeries: ['wanpulseseries', 'span,start_ts,end_ts,max_points'],
	callIngressRadar: ['ingressradar'], callDnsRadar: ['dnsradar', 'range'], callGroupList: ['grouplist'],
	callPortList: ['portlist'], callPortPresets: ['portpresets'], callDomainHits: ['domainhits', 'limit,range'],
	callSigList: ['siglist', 'name'], callProxyBudgetSet: ['proxybudgetset', 'payload', 1],
	callProxySelect: ['proxyselect', 'group,node', 1], callAutoDirectAct: ['autodirectact', 'action,target,group', 1],
	callGroupAdd: ['groupadd', 'name,macs,schedules,policy,extra', 1], callGroupDel: ['groupdel', 'id', 1],
	callGroupSet: ['groupset', 'id,name,macs,schedules,policy,extra', 1], callCurfew: ['curfew', 'id,minutes', 1],
	callGroupRuleAdd: ['groupruleadd', 'group_id,policy_id,when,schedule_id,minutes', 1], callGroupRuleDel: ['groupruledel', 'group_id,rule_id', 1],
	callCurfewSnooze: ['curfewsnooze', 'id,minutes', 1],
	callPortTemplate: ['porttemplate', 'macs,preset', 1], callPortAdd: ['portadd', 'mac,port,proto,note,direction', 1],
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
	callGeoipDownload: ['geoipdownload', 'id,url', 1], callGeoipDel: ['geoipdel', 'target', 1],
	callModuleList: ['module_list'], callModuleStatus: ['module_status', 'id'],
	callModuleRead: ['module_read', 'id,action,params'], callModuleWrite: ['module_write', 'id,action,params', 1],
	callModuleManage: ['module_manage', 'op,id,path', 1],
	callDevicePinMode: ['devicepinmode', 'id,mode', 1], callDeviceMerge: ['devicemerge', 'src_id,dst_id', 1],
	callDeviceMergeUndo: ['devicemergeundo', 'alias_key', 1], callDeviceForget: ['deviceforget', 'ip,mac,id,force', 1],
	callDoctor: ['doctor'], callBackupCreate: ['backupcreate', 'kind', 1], callBackupRestore: ['backuprestore', 'kind,source', 1],
	callBackupList: ['backuplist', '', 0], callBackupDelete: ['backupdelete', 'file', 1],
	callTokenList: ['tokenlist'], callTokenCreate: ['tokencreate', 'label,scope,ttl_days', 1], callTokenRevoke: ['tokenrevoke', 'id', 1]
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
var _callGroupAddBase = rpcApi.callGroupAdd;
var _callGroupSetBase = rpcApi.callGroupSet;
var _callGroupAddWithLanIso = unwrapWrite(rpc.declare({
	object: 'zora.core',
	method: 'groupadd',
	params: ['name', 'macs', 'schedules', 'policy', 'extra', 'lan_isolate_mode']
}));
var _callGroupSetWithLanIso = unwrapWrite(rpc.declare({
	object: 'zora.core',
	method: 'groupset',
	params: ['id', 'name', 'macs', 'schedules', 'policy', 'extra', 'lan_isolate_mode']
}));
function callGroupAdd(name, macs, schedules, policy, extra, lanIsolateMode) {
	if (lanIsolateMode !== undefined) return _callGroupAddWithLanIso(name, macs, schedules, policy, extra, lanIsolateMode);
	return _callGroupAddBase.apply(null, arguments);
}
function callGroupSet(id, name, macs, schedules, policy, extra, lanIsolateMode) {
	if (lanIsolateMode !== undefined) return _callGroupSetWithLanIso(id, name, macs, schedules, policy, extra, lanIsolateMode);
	return _callGroupSetBase.apply(null, arguments);
}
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
var _callFlowLog = rpc.declare({ object: 'zora.core', method: 'flowlog', params: ['q', 'client', 'mode', 'app', 'offset', 'limit', 'proto'] });
function callFlowLog(opts) {
	var o = (opts && typeof opts === 'object') ? opts : {};
	var proto = o.proto != null ? String(o.proto).trim() : '';
	if (proto.toLowerCase() === 'all') proto = '';
	return _callFlowLog(
		o.q != null ? String(o.q) : '',
		o.client != null ? String(o.client) : '',
		o.mode != null ? String(o.mode) : '',
		o.app != null ? String(o.app) : '',
		o.offset != null ? String(o.offset) : '0',
		o.limit != null ? String(o.limit) : '50',
		proto
	);
}

var BENTO_STORAGE_KEY = 'zora_bento_v5', BENTO_PREV_STORAGE_KEY = 'zora_bento_v4';
var RETIRED_WIDGET_IDS = { caps: true, ingress_radar: true, proxy_ledger: true, wg: true };
var POLL_STORAGE_KEY = 'zora_poll_sec', SLOW_POLL_STORAGE_KEY = 'zora_slow_poll_sec',
	DNS_POLL_STORAGE_KEY = 'zora_dns_poll_sec', HISTORY_POLL_STORAGE_KEY = 'zora_history_poll_sec',
	SITE_PROBE_STORAGE_KEY = 'zora_site_probe_sec', SITE_PROBES_STORAGE_KEY = 'zora_site_probes', EVLOG_POLL_STORAGE_KEY = 'zora_evlog_poll_sec',
	WALLPAPER_STORAGE_KEY = 'zora_wallpaper', WALLPAPER_URL_STORAGE_KEY = 'zora_wallpaper_url',
	STORAGE_SURFACE = 'zora_surface',
	BYTE_UNIT_STORAGE_KEY = 'zora_byte_unit',
	PALETTE_STORAGE_KEY = 'zora_palette', PALETTE_CUSTOM_STORAGE_KEY = 'zora_palette_custom', IFACE_COLORS_STORAGE_KEY = 'zora_iface_colors';
var STUN_SERVERS_STORAGE_KEY = 'zora_stun_servers';
var VALID_WIDTHS = [4, 6, 8, 12], VALID_HEIGHTS = [1, 2, 3];
var AVATAR_PALETTE = ['#4B6B8A', '#3F7A77', '#5A6577', '#4D748E', '#7B6B5A', '#4A7562', '#645E78', '#475569'];

var WIDGET_DEFS = [
	{ id: 'clients', defW: 8, defH: 3, defVisible: true },
	{ id: 'device_timeline', defW: 4, defH: 3, defVisible: true },
	{ id: 'orb', defW: 4, defH: 2, defVisible: true },
	{ id: 'apps', defW: 4, defH: 2, defVisible: true },
	{ id: 'autodirect', defW: 4, defH: 2, defVisible: true, requiresCap: 'proxy' },
	{ id: 'live_chart', defW: 6, defH: 2, defVisible: true },
	{ id: 'wan_pulse', defW: 6, defH: 2, defVisible: true },
	{ id: 'dns_radar', defW: 6, defH: 2, defVisible: true },
	{ id: 'live_flows', defW: 6, defH: 2, defVisible: true },
	{ id: 'proxy_map', defW: 6, defH: 3, defVisible: true },
	{ id: 'trend', defW: 6, defH: 3, defVisible: true },
	{ id: 'events', defW: 4, defH: 2, defVisible: true },
	{ id: 'groups_curfew', defW: 4, defH: 2, defVisible: true },
	{ id: 'qos', defW: 4, defH: 2, defVisible: false, requiresCap: 'qosmate' },
	{ id: 'aps', defW: 4, defH: 2, defVisible: false }
];

var _dynamicWidgets = Object.create(null);

function resolveWidgetText(val, fallback) {
	if (val && typeof val === 'object') {
		var lang = (typeof zi18n.getLang === 'function') ? zi18n.getLang() : (zi18n.isEn() ? 'en' : 'zh');
		if (val[lang] != null && val[lang] !== '') return String(val[lang]);
		if (val.en != null && val.en !== '') return String(val.en);
		if (val.zh != null && val.zh !== '') return String(val.zh);
		return fallback || '';
	}
	if (val != null && String(val) !== '') return String(val);
	return fallback || '';
}

function makeWidgetCatalogItem(w) {
	var item = { id: w.id, defW: w.defW, defH: w.defH, defVisible: w.defVisible };
	if (w.requiresCap) item.requiresCap = w.requiresCap;
	if (w.extModId) item.extModId = w.extModId;
	if (w.dynamic) item.dynamic = true;
	Object.defineProperties(item, {
		title: { enumerable: true, get: function() { return w.dynamic ? resolveWidgetText(w.title, w.id) : zi18n.t('card.' + w.id + '.title'); } },
		badge: { enumerable: true, get: function() { return w.dynamic ? resolveWidgetText(w.badge, 'L2') : zi18n.t('card.' + w.id + '.badge'); } },
		desc:  { enumerable: true, get: function() { return w.dynamic ? resolveWidgetText(w.desc, '') : zi18n.t('card.' + w.id + '.desc'); } }
	});
	return item;
}

var WIDGET_CATALOG = WIDGET_DEFS.map(makeWidgetCatalogItem);

function snapshotWidgetMeta(w) {
	var out = {
		id: w.id,
		title: w.dynamic ? resolveWidgetText(w.title, w.id) : zi18n.t('card.' + w.id + '.title'),
		badge: w.dynamic ? resolveWidgetText(w.badge, 'L2') : zi18n.t('card.' + w.id + '.badge'),
		desc: w.dynamic ? resolveWidgetText(w.desc, '') : zi18n.t('card.' + w.id + '.desc'),
		defW: w.defW,
		defH: w.defH,
		defVisible: w.defVisible
	};
	if (w.requiresCap) out.requiresCap = w.requiresCap;
	if (w.extModId) out.extModId = w.extModId;
	if (w.dynamic) out.dynamic = true;
	return out;
}
function registerDynamicWidget(def) {
	if (!def || typeof def !== 'object') return null;
	var id = String(def.id || '').trim();
	if (!/^[a-z0-9_]{1,40}$/.test(id) || isRetiredId(id)) return null;
	var defW = normalizeWidth(def.defW, 4);
	var defH = normalizeHeight(def.defH, 2);
	var defVisible = def.defVisible !== false;
	var extModId = String(def.extModId || '').trim();
	for (var i = 0; i < WIDGET_DEFS.length; i++) {
		if (WIDGET_DEFS[i].id === id) {
			if (!WIDGET_DEFS[i].dynamic) return snapshotWidgetMeta(WIDGET_DEFS[i]);
			var existing = WIDGET_DEFS[i];
			existing.title = def.title != null ? def.title : existing.title;
			existing.badge = def.badge != null ? def.badge : existing.badge;
			existing.desc = def.desc != null ? def.desc : existing.desc;
			existing.defW = defW;
			existing.defH = defH;
			existing.defVisible = defVisible;
			if (extModId) existing.extModId = extModId;
			_dynamicWidgets[id] = existing;
			for (var c = 0; c < WIDGET_CATALOG.length; c++) {
				if (WIDGET_CATALOG[c].id === id) {
					WIDGET_CATALOG[c].defW = defW;
					WIDGET_CATALOG[c].defH = defH;
					WIDGET_CATALOG[c].defVisible = defVisible;
					if (extModId) WIDGET_CATALOG[c].extModId = extModId;
					break;
				}
			}
			return snapshotWidgetMeta(existing);
		}
	}
	var entry = {
		id: id,
		title: def.title != null ? def.title : id,
		badge: def.badge != null ? def.badge : 'L2',
		desc: def.desc != null ? def.desc : '',
		defW: defW,
		defH: defH,
		defVisible: defVisible,
		extModId: extModId,
		dynamic: true
	};
	WIDGET_DEFS.push(entry);
	WIDGET_CATALOG.push(makeWidgetCatalogItem(entry));
	_dynamicWidgets[id] = entry;
	return snapshotWidgetMeta(entry);
}
function getWidgetMeta(id) {
	for (var i = 0; i < WIDGET_DEFS.length; i++) if (WIDGET_DEFS[i].id === id) return snapshotWidgetMeta(WIDGET_DEFS[i]);
	return null;
}
function getWidgetCatalog() { return WIDGET_DEFS.map(snapshotWidgetMeta); }
function safeCall(promise) { return promise.catch(function() { return {}; }); }

var _byteUnitMode = null;
function normalizeByteUnit(v) {
	return String(v || '').trim().toLowerCase() === 'iec' ? 'iec' : 'si';
}
function getByteUnitMode() {
	if (_byteUnitMode === 'si' || _byteUnitMode === 'iec') return _byteUnitMode;
	try {
		var saved = localStorage.getItem(BYTE_UNIT_STORAGE_KEY);
		if (saved === 'si' || saved === 'iec') { _byteUnitMode = saved; return saved; }
	} catch (e) {}
	_byteUnitMode = 'si';
	return 'si';
}
function applyByteUnitMode(mode) {
	var m = normalizeByteUnit(mode);
	var changed = (_byteUnitMode !== null && _byteUnitMode !== m);
	_byteUnitMode = m;
	try { localStorage.setItem(BYTE_UNIT_STORAGE_KEY, m); } catch (e) {}
	if (changed && typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
		try { window.dispatchEvent(new CustomEvent('zora:byte-unit-changed', { detail: { byte_unit: m } })); } catch (e) {}
	}
	return m;
}
function setByteUnitMode(mode, skipRemote) {
	var m = normalizeByteUnit(mode);
	var prev = getByteUnitMode();
	_byteUnitMode = m;
	try { localStorage.setItem(BYTE_UNIT_STORAGE_KEY, m); } catch (e) {}
	if (prev !== m && typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
		try { window.dispatchEvent(new CustomEvent('zora:byte-unit-changed', { detail: { byte_unit: m } })); } catch (e) {}
	}
	if (!skipRemote) syncRemotePrefs({ byte_unit: m }, true);
	return m;
}

function fmtBytes(n) {
	n = Number(n) || 0;
	var iec = getByteUnitMode() === 'iec';
	var base = iec ? 1024 : 1000;
	var u = iec ? ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB', 'EiB'] : ['B', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB'], i = 0;
	while (Math.abs(n) >= base && i < u.length - 1) { n /= base; i++; }
	return (i === 0 ? n.toFixed(0) : n.toFixed(1)) + ' ' + u[i];
}
function fmtRate(bytesPerSec) {
	var v = Number(bytesPerSec) || 0;
	var iec = getByteUnitMode() === 'iec';
	var base = iec ? 1024 : 1000;
	var u = iec ? ['B/s', 'KiB/s', 'MiB/s', 'GiB/s', 'TiB/s', 'PiB/s', 'EiB/s'] : ['B/s', 'KB/s', 'MB/s', 'GB/s', 'TB/s', 'PB/s', 'EB/s'], i = 0;
	while (Math.abs(v) >= base && i < u.length - 1) { v /= base; i++; }
	var dec = i === 0 ? 0 : (i === 1 ? 1 : 2);
	return v.toFixed(dec) + ' ' + u[i];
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
			if (p.byte_unit === 'si' || p.byte_unit === 'iec') {
				applyByteUnitMode(p.byte_unit);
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

function getSavedWidgetPref(id) {
	var target = String(id || '').trim();
	if (!target) return null;
	var meta = getWidgetMeta(target);
	var scan = function(arr) {
		if (!Array.isArray(arr)) return null;
		for (var i = 0; i < arr.length; i++) {
			var it = arr[i];
			if (it && it.id === target) {
				return {
					id: target,
					w: normalizeWidth(it.w, meta ? meta.defW : 4),
					h: normalizeHeight(it.h, meta ? meta.defH : 2),
					visible: it.visible !== false
				};
			}
		}
		return null;
	};
	try {
		var raw = localStorage.getItem(BENTO_STORAGE_KEY);
		if (raw) {
			var found = scan(JSON.parse(raw));
			if (found) return found;
		}
	} catch (e) {}
	if (_remotePrefsCache && Array.isArray(_remotePrefsCache.bento)) {
		var remFound = scan(_remotePrefsCache.bento);
		if (remFound) return remFound;
	}
	return null;
}

function isPreV5Bento(parsed) {
	if (!Array.isArray(parsed) || !parsed.length) return false;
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
function uploadFile(kind, name, file) {
	if (typeof window !== 'undefined' && window.__ZORA_STANDALONE && typeof window.__ZORA_STANDALONE.upload === 'function') {
		return window.__ZORA_STANDALONE.upload(kind, name, file);
	}
	var sid = (typeof window !== 'undefined' && window.L && window.L.env && window.L.env.sessionid) ? window.L.env.sessionid : '';
	var upUrl = '/cgi-bin/zora-upload?name=' + encodeURIComponent(name);
	return fetch(upUrl, {
		method: 'POST',
		body: file,
		headers: sid ? { 'X-Zora-Token': sid } : {},
		credentials: 'same-origin'
	}).then(function(r) {
		if (!r.ok) throw new Error(zi18n.isEn() ? ('Upload failed (HTTP ' + r.status + ')') : ('文件上传失败 (HTTP ' + r.status + ')'));
		return r.json().catch(function() { return { ok: true, path: '/etc/zora/uploads/' + name }; });
	});
}
function downloadBackup(file) {
	if (typeof window !== 'undefined' && window.__ZORA_STANDALONE && typeof window.__ZORA_STANDALONE.downloadBackup === 'function') {
		return window.__ZORA_STANDALONE.downloadBackup(file);
	}
	var fname = String(file || '').replace(/^.*[\\/]/, '').trim();
	if (!fname) return Promise.reject(new Error(zi18n.isEn() ? 'Missing backup filename' : '缺少备份文件名'));
	var sid = (typeof window !== 'undefined' && window.L && window.L.env && window.L.env.sessionid) ? window.L.env.sessionid : '';
	var dlUrl = '/cgi-bin/zora-download?file=' + encodeURIComponent(fname);
	return fetch(dlUrl, {
		method: 'GET',
		headers: sid ? { 'X-Zora-Token': sid } : {},
		credentials: 'same-origin'
	}).then(function(resp) {
		if (!resp.ok) {
			return resp.json().catch(function() { return null; }).then(function(doc) {
				throw new Error((doc && doc.error) || (zi18n.isEn() ? ('Backup download failed (HTTP ' + resp.status + ')') : ('快照下载失败 (HTTP ' + resp.status + ')')));
			});
		}
		return resp.blob();
	}).then(function(blob) {
		if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && typeof document !== 'undefined' && document.createElement) {
			var burl = URL.createObjectURL(blob);
			var a = document.createElement('a');
			a.href = burl;
			a.download = fname;
			if (document.body && typeof document.body.appendChild === 'function') {
				document.body.appendChild(a);
				a.click();
				if (typeof document.body.removeChild === 'function') document.body.removeChild(a);
			} else if (typeof a.click === 'function') {
				a.click();
			}
			setTimeout(function() { try { URL.revokeObjectURL(burl); } catch (e) {} }, 1500);
		}
		return { ok: true, file: fname, bytes: (blob && typeof blob.size === 'number') ? blob.size : 0 };
	});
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
var _callUciGet = rpc.declare({ object: 'uci', method: 'get', params: ['config', 'section', 'option'], expect: { value: '' }, reject: true });
var _callUciGetSection = rpc.declare({ object: 'uci', method: 'get', params: ['config', 'section'], expect: { values: {} }, reject: true });
var _callUciChanges = rpc.declare({ object: 'uci', method: 'changes', expect: { changes: {} }, reject: true });
var _callUciSet = rpc.declare({ object: 'uci', method: 'set', params: ['config', 'section', 'values'], reject: true });
var _callUciApply = rpc.declare({ object: 'uci', method: 'apply', params: ['timeout', 'rollback'], reject: true });
var _luciLangQueue = null, _luciLangPending = null;
function _readLuciOption(option) {
	// Bypass uci.load()'s page-lifetime memory cache so cross-tab/LuCI changes are always seen.
	return Promise.resolve().then(function() {
		return _callUciGet('luci', 'main', option);
	}).then(function(val) {
		return String(val == null ? '' : val).trim();
	}).catch(function() {
		if (!uci || typeof uci.load !== 'function') return '';
		return Promise.resolve(uci.load('luci')).then(function() {
			return String(uci.get('luci', 'main', option) || '').trim();
		}).catch(function() { return ''; });
	});
}
function _hasOtherPendingUciChanges() {
	return Promise.resolve().then(function() {
		return _callUciChanges();
	}).then(function(changes) {
		if (!changes || typeof changes !== 'object') return false;
		return Object.keys(changes).some(function(pkg) {
			return pkg !== 'luci' && Array.isArray(changes[pkg]) && changes[pkg].length > 0;
		});
	}).catch(function() { return false; });
}
function commitLuciOption(option, value) {
	var target = String(value == null ? '' : value);
	return _readLuciOption(option).then(function(cur) {
		if (cur === target) return false;
		return _hasOtherPendingUciChanges().then(function(hasOthers) {
			// Never auto-apply unrelated staged network/firewall edits; avoid leaving luci dirty too.
			if (hasOthers) return false;
			var vals = {};
			vals[option] = target;
			// luci-base ACL permits uci.apply (not uci.commit). Passing rollback=false commits
			// immediately with zero 10s rollback timer or confirm() race on page reload.
			return Promise.resolve(_callUciSet('luci', 'main', vals)).then(function() {
				return _callUciApply(0, false);
			}).then(function() {
				if (uci && uci.state && uci.state.values && uci.state.values.luci && uci.state.values.luci.main)
					uci.state.values.luci.main[option] = target;
				return true;
			});
		});
	});
}
function getInstalledLuciLangs() {
	return Promise.resolve().then(function() {
		return _callUciGetSection('luci', 'languages');
	}).then(function(vals) {
		var out = {};
		if (vals && typeof vals === 'object') {
			Object.keys(vals).forEach(function(k) {
				if (k && k.charAt(0) !== '.' && vals[k]) out[String(k).toLowerCase()] = String(vals[k]);
			});
		}
		return out;
	}).catch(function() { return null; });
}
function _resolveLuciTargetLang(p, cur, langs) {
	if (p === 'auto') return 'auto';
	if (p === 'en') return 'en';
	// If the router exposes luci.languages, only write zh_cn/zh_tw when a matching pack is installed.
	if (langs && typeof langs === 'object') {
		if (cur === 'zh_tw' && langs.zh_tw) return 'zh_tw';
		if (langs.zh_cn) return 'zh_cn';
		if (langs.zh_tw) return 'zh_tw';
		return null;
	}
	return (cur === 'zh_tw') ? 'zh_tw' : 'zh_cn';
}
function _runLuciLangSync(p) {
	var normPref = function(v) {
		var s = String(v || '').trim().toLowerCase();
		if (!s || s === 'auto') return 'auto';
		return /^zh/i.test(s) ? 'zh' : 'en';
	};
	var record = function(luciVal) {
		try {
			var map = { zh_cn: 'zh-cn', zh_tw: 'zh-tw', en: 'en' };
			if (map[luciVal]) localStorage.setItem('zora_last_luci_lang', map[luciVal]);
			else localStorage.removeItem('zora_last_luci_lang');
			localStorage.setItem('zora_last_luci_pref', normPref(luciVal));
			// Clear in-flight guard immediately so subsequent LuCI-side changes apply without delay.
			localStorage.removeItem('zora_lang_ts');
		} catch (e) {}
	};
	return Promise.all([_readLuciOption('lang'), getInstalledLuciLangs()]).then(function(pair) {
		var cur = pair[0], langs = pair[1];
		var target = _resolveLuciTargetLang(p, cur, langs);
		if (!target) { record(cur); return false; }
		if (cur === target) { record(target); return false; }
		return commitLuciOption('lang', target).then(function(changed) { record(changed ? target : cur); return changed; });
	}).catch(function() {
		try { localStorage.removeItem('zora_lang_ts'); } catch (e) {}
		return false;
	});
}
function hasPendingLuciLangSync() { return !!_luciLangQueue; }
function waitLuciLangSync(timeoutMs) {
	if (!_luciLangQueue) return Promise.resolve(false);
	var ms = Math.max(200, Number(timeoutMs) || 1500);
	return new Promise(function(resolve) {
		var done = false;
		var finish = function(v) { if (!done) { done = true; resolve(!!v); } };
		var t = setTimeout(function() { finish(false); }, ms);
		_luciLangQueue.then(function(v) { clearTimeout(t); finish(v); }, function() { clearTimeout(t); finish(false); });
	});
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
	getTransportStatus: getTransportStatus,
	getTransport: getTransport,
	isWsTransportActive: isWsTransportActive,
	wsResync: wsResync,
	wsSubscribe: wsSubscribe,
	getTelemetrySnapshot: getTelemetrySnapshot,
	getWsAuthScope: getWsAuthScope,
	callGroupAdd: callGroupAdd, callGroupSet: callGroupSet,
	callTrafficLive: callTrafficLive, callDnsLog: callDnsLog, callFlowLog: callFlowLog, uploadCustomWallpaper: uploadCustomWallpaper,
	uploadFile: uploadFile, downloadBackup: downloadBackup,
	i18n: zi18n, t: zi18n.t, isEn: zi18n.isEn, getLang: zi18n.getLang, getLangPref: zi18n.getLangPref, syncLuciLang: syncLuciLang, commitLuciOption: commitLuciOption, hasPendingLuciLangSync: hasPendingLuciLangSync, waitLuciLangSync: waitLuciLangSync, getInstalledLuciLangs: getInstalledLuciLangs,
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
	registerDynamicWidget: registerDynamicWidget, getSavedWidgetPref: getSavedWidgetPref,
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
	BYTE_UNIT_STORAGE_KEY: BYTE_UNIT_STORAGE_KEY, normalizeByteUnit: normalizeByteUnit,
	getByteUnitMode: getByteUnitMode, applyByteUnitMode: applyByteUnitMode, setByteUnitMode: setByteUnitMode,
	getCustomWallpaperUrl: getCustomWallpaperUrl, setCustomWallpaperUrl: setCustomWallpaperUrl,
	isSafeWallpaperUrl: isSafeWallpaperUrl,
	getPalette: getPalette, setPalette: setPalette, getPaletteCustom: getPaletteCustom, setPaletteCustom: setPaletteCustom,
	applyPalette: applyPalette, getIfaceColors: getIfaceColors, setIfaceColors: setIfaceColors,
	PALETTE_STORAGE_KEY: PALETTE_STORAGE_KEY, PALETTE_CUSTOM_STORAGE_KEY: PALETTE_CUSTOM_STORAGE_KEY, IFACE_COLORS_STORAGE_KEY: IFACE_COLORS_STORAGE_KEY
};
Object.keys(extras).forEach(function(k) { rpcApi[k] = extras[k]; });

_initWsTransport();

var rpcModule = baseclass.extend(rpcApi);
try {
	var transportStatusGetter = { enumerable: false, configurable: true, get: function() { return _wsTransportStatus; } };
	Object.defineProperty(rpcModule, 'transportStatus', transportStatusGetter);
	if (rpcModule && rpcModule.prototype) Object.defineProperty(rpcModule.prototype, 'transportStatus', transportStatusGetter);
} catch (e) {}
return rpcModule;
