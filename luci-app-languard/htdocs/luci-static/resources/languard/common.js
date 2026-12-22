'use strict';
'require baseclass';
'require rpc';

// 视图共用的底座:所有 RPC 声明、样式表、格式化函数。
// 它们原本散落在 3600 行的视图文件里,每个新页面都得重新找一遍。

var callList = rpc.declare({
	object: 'luci.languard',
	method: 'list',
	params: ['probe']
});

var callBlock = rpc.declare({
	object: 'luci.languard',
	method: 'block',
	params: ['mac', 'host', 'ip']
});

var callUnblock = rpc.declare({
	object: 'luci.languard',
	method: 'unblock',
	params: ['mac']
});

var callUnblockAll = rpc.declare({
	object: 'luci.languard',
	method: 'unblock_all',
	params: [ 'confirm' ]
});

var callIpList = rpc.declare({
	object: 'luci.languard',
	method: 'iplist',
	params: ['limit', 'cat']
});

var callSync = rpc.declare({ object: 'luci.languard', method: 'sync' });
var callAppList = rpc.declare({ object: 'luci.languard', method: 'applist' });
var callAppStats = rpc.declare({ object: 'luci.languard', method: 'appstats', params: [ 'range' ] });
var callBlockAudit = rpc.declare({ object: 'luci.languard', method: 'blockaudit', params: [ 'limit' ] });
var callFix = rpc.declare({ object: 'luci.languard', method: 'fix', params: [ 'id' ] });
var callAppImport = rpc.declare({ object: 'luci.languard', method: 'appimport', params: ['text'] });
var callAppDel = rpc.declare({ object: 'luci.languard', method: 'appdel', params: ['id'] });
var callSigList = rpc.declare({ object: 'luci.languard', method: 'siglist', params: ['name'] });
var callDomainHits = rpc.declare({ object: 'luci.languard', method: 'domainhits', params: ['limit'] });
var callDomainLog = rpc.declare({ object: 'luci.languard', method: 'domaintogglelog', params: ['on_'] });
var callSigAdd = rpc.declare({ object: 'luci.languard', method: 'sigadd', params: ['name', 'proto', 'dport', 'host'] });
var callSigDel = rpc.declare({ object: 'luci.languard', method: 'sigdel', params: ['name', 'idx'] });
var callAppReset = rpc.declare({ object: 'luci.languard', method: 'appreset', params: [ 'confirm' ] });
var callSampleStart = rpc.declare({ object: 'luci.languard', method: 'sample_start', params: ['duration'] });
var callSampleStop = rpc.declare({ object: 'luci.languard', method: 'sample_stop' });
var callSampleResult = rpc.declare({ object: 'luci.languard', method: 'sample_result' });
var callSampleSave = rpc.declare({ object: 'luci.languard', method: 'sample_save', params: ['name', 'proto', 'dport', 'prefix', 'cls'] });
var callQosList = rpc.declare({ object: 'luci.languard', method: 'qoslist' });
var callQosAdd = rpc.declare({ object: 'luci.languard', method: 'qosadd', params: ['ip', 'app', 'dscp'] });
var callQosDel = rpc.declare({ object: 'luci.languard', method: 'qosdel', params: ['id'] });
var callDevMerge = rpc.declare({ object: 'luci.languard', method: 'devmerge', params: ['mac', 'into'] });
var callDevUnmerge = rpc.declare({ object: 'luci.languard', method: 'devunmerge', params: ['mac'] });
var callDomainList = rpc.declare({ object: 'luci.languard', method: 'domainlist' });
var callDomainAdd = rpc.declare({ object: 'luci.languard', method: 'domainadd', params: ['name'] });
var callDomainDel = rpc.declare({ object: 'luci.languard', method: 'domaindel', params: ['name'] });
var callDomainToggle = rpc.declare({ object: 'luci.languard', method: 'domaintoggle', params: ['on_'] });

var callProxyList = rpc.declare({ object: 'luci.languard', method: 'proxylist' });
var callProxyAdd = rpc.declare({ object: 'luci.languard', method: 'proxyadd', params: ['ip'] });
var callProxyDel = rpc.declare({ object: 'luci.languard', method: 'proxydel', params: ['ip'] });

var callIpAdd = rpc.declare({
	object: 'luci.languard',
	method: 'ipadd',
	params: ['ip', 'note']
});

var callIpDel = rpc.declare({
	object: 'luci.languard',
	method: 'ipdel',
	params: ['ip']
});

var callDashboard = rpc.declare({ object: 'luci.languard', method: 'dashboard' });
var callTrend = rpc.declare({ object: 'luci.languard', method: 'trend' });
var callPanicState = rpc.declare({ object: 'luci.languard', method: 'panicstate' });
var callPanic = rpc.declare({ object: 'luci.languard', method: 'panic', params: ['on_'] });
var callIpv6Get = rpc.declare({ object: 'luci.languard', method: 'ipv6get' });
var callIpv6Set = rpc.declare({ object: 'luci.languard', method: 'ipv6set', params: ['on_'] });
var callTrafficLive = rpc.declare({ object: 'luci.languard', method: 'trafficlive', params: ['range', 'day', 'start_at', 'end_at'] });
var callTrafficReset = rpc.declare({ object: 'luci.languard', method: 'trafficreset' });
var callLimitList = rpc.declare({ object: 'luci.languard', method: 'limitlist' });
var callLimitSet = rpc.declare({ object: 'luci.languard', method: 'limitset',
	params: ['ip', 'mac', 'up_mbps', 'down_mbps', 'ct_limit', 'days', 'start', 'stop', 'enabled', 'note'] });
var callLimitDel = rpc.declare({ object: 'luci.languard', method: 'limitdel', params: ['ip'] });
var callSysHealth = rpc.declare({ object: 'luci.languard', method: 'syshealth' });
var callAlertCfgGet = rpc.declare({ object: 'luci.languard', method: 'alertcfgget' });
var callAlertCfgSet = rpc.declare({ object: 'luci.languard', method: 'alertcfgset',
	params: ['report_hour', 'report_top', 'ct_pct', 'mem_avail_mb', 'oom_enabled', 'sys_cooldown_min', 'qos_check_down', 'qos_rt_drop_min', 'qos_cooldown_min'] });
var callStunCheck = rpc.declare({ object: 'luci.languard', method: 'stuncheck' });
var callKnownAdd = rpc.declare({ object: 'luci.languard', method: 'knownadd', params: ['mac'] });
var callKnownList = rpc.declare({ object: 'luci.languard', method: 'knownlist' });
var callWlList = rpc.declare({ object: 'luci.languard', method: 'wllist' });
var callWlAdd = rpc.declare({ object: 'luci.languard', method: 'wladd', params: ['mac'] });
var callWlDel = rpc.declare({ object: 'luci.languard', method: 'wldel', params: ['mac'] });
var callFeedList = rpc.declare({ object: 'luci.languard', method: 'feedlist' });
var callFeedAdd = rpc.declare({ object: 'luci.languard', method: 'feedadd', params: ['name', 'url', 'interval', 'kind', 'cls'] });
var callFeedSet = rpc.declare({ object: 'luci.languard', method: 'feedset', params: ['id', 'interval'] });
var callFeedDel = rpc.declare({ object: 'luci.languard', method: 'feeddel', params: ['id'] });
var callFeedRefresh = rpc.declare({ object: 'luci.languard', method: 'feedrefresh', params: ['id'] });
var callPortPresets = rpc.declare({ object: 'luci.languard', method: 'portpresets' });
var callPortTemplate = rpc.declare({ object: 'luci.languard', method: 'porttemplate', params: ['macs', 'preset'] });
var callExport = rpc.declare({ object: 'luci.languard', method: 'exportconfig' });
var callExportFile = rpc.declare({ object: 'luci.languard', method: 'exportfile' });
var callImportFile = rpc.declare({ object: 'luci.languard', method: 'importfile', params: [ 'name' ] });
var callImport = rpc.declare({ object: 'luci.languard', method: 'importconfig', params: ['payload'] });

var callGroupList = rpc.declare({ object: 'luci.languard', method: 'grouplist' });
var callGroupAdd = rpc.declare({ object: 'luci.languard', method: 'groupadd', params: ['name', 'macs'] });
var callGroupDel = rpc.declare({ object: 'luci.languard', method: 'groupdel', params: ['id'] });
var callGroupSet = rpc.declare({ object: 'luci.languard', method: 'groupset', params: ['id', 'macs'] });
var callCurfew = rpc.declare({ object: 'luci.languard', method: 'curfew', params: ['id', 'minutes'] });
var callPortList = rpc.declare({ object: 'luci.languard', method: 'portlist' });
var callPortAdd = rpc.declare({ object: 'luci.languard', method: 'portadd', params: ['mac', 'proto', 'port', 'note'] });
var callPortDel = rpc.declare({ object: 'luci.languard', method: 'portdel', params: ['id'] });

var callGameQosGet = rpc.declare({ object: 'luci.languard', method: 'gameqosget' });
var callGameQosSet = rpc.declare({ object: 'luci.languard', method: 'gameqosset',
	params: ['enabled', 'devices', 'extra_ports', 'interval'] });
var callTagView = rpc.declare({ object: 'luci.languard', method: 'tagview' });
var callFlows = rpc.declare({ object: 'luci.languard', method: 'flows' });
var callGroupFinals = rpc.declare({ object: 'luci.languard', method: 'groupfinals' });
var callProbeUrl = rpc.declare({ object: 'luci.languard', method: 'probeurl', params: ['host'] });


var callNotifyGet = rpc.declare({ object: 'luci.languard', method: 'notifyget' });
var callNotifyAdd = rpc.declare({ object: 'luci.languard', method: 'notifyadd',
	params: ['type_', 'name', 'url', 'token', 'chat'] });
var callNotifyDel = rpc.declare({ object: 'luci.languard', method: 'notifydel', params: ['id'] });
var callNotifyToggle = rpc.declare({ object: 'luci.languard', method: 'notifytoggle', params: ['id', 'enabled'] });
var callNotifyEvents = rpc.declare({ object: 'luci.languard', method: 'notifyevents', params: ['events'] });
var callNotifyTest = rpc.declare({ object: 'luci.languard', method: 'notifytest', params: ['id'] });

var callSchedList = rpc.declare({
	object: 'luci.languard',
	method: 'schedlist'
});

var callSchedAdd = rpc.declare({
	object: 'luci.languard',
	method: 'schedadd',
	params: ['mac', 'days', 'start', 'stop', 'name']
});

var callSchedDel = rpc.declare({
	object: 'luci.languard',
	method: 'scheddel',
	params: ['id']
});

var callSchedToggle = rpc.declare({
	object: 'luci.languard',
	method: 'schedtoggle',
	params: ['id', 'enabled']
});

var callSelfCheck = rpc.declare({
	object: 'luci.languard',
	method: 'selfcheck'
});

var callLogList = rpc.declare({
	object: 'luci.languard',
	method: 'loglist',
	params: ['limit']
});

var callLogClear = rpc.declare({
	object: 'luci.languard',
	method: 'logclear'
});

var callAutoGet = rpc.declare({
	object: 'luci.languard',
	method: 'autoget'
});

var callAutoSet = rpc.declare({
	object: 'luci.languard',
	method: 'autoset',
	params: ['enabled', 'threshold', 'window', 'ttl', 'ssh_password', 'ssh_user', 'web_auth']
});

var callScan = rpc.declare({
	object: 'luci.languard',
	method: 'scan'
});

var callWgGet = rpc.declare({ object: 'luci.languard', method: 'wgget' });
var callWgAdd = rpc.declare({ object: 'luci.languard', method: 'wgadd', params: ['name'] });
var callWgDel = rpc.declare({ object: 'luci.languard', method: 'wgdel', params: ['pubkey'] });
var callWgService = rpc.declare({ object: 'luci.languard', method: 'wgservice', params: ['action'] });
var callWgSet = rpc.declare({ object: 'luci.languard', method: 'wgset', params: ['listen_port', 'address', 'mtu'] });
var callWgPeerIps = rpc.declare({ object: 'luci.languard', method: 'wgpeerips', params: ['pubkey', 'allowed_ips'] });
var callWgRename = rpc.declare({ object: 'luci.languard', method: 'wgrename', params: ['pubkey', 'name'] });
var callWgKeygen = rpc.declare({ object: 'luci.languard', method: 'wgkeygen' });

var callIpFlush = rpc.declare({
	object: 'luci.languard',
	method: 'ipflush',
	params: [ 'confirm' ]
});

var callRename = rpc.declare({
	object: 'luci.languard',
	method: 'rename',
	params: ['mac', 'name']
});

var STYLE = `
/* ============================================================================
   Lan Guard Design System — Obsidian Graphite + Warm Amber Instrument
   Owns its full palette on .cb-wrap so any LuCI theme renders identically.
   Single source of truth: no duplicate :root / darkmode overrides.
   ============================================================================ */
.cb-wrap {
	/* Surfaces */
	--bg: #0a0c0f;
	--surface: #111419;
	--surface-2: #171b22;
	--surface-3: #1d222b;
	--surface-sunken: #0c0e12;
	--surface-glass: rgba(17, 20, 25, .82);

	/* Borders */
	--hairline: rgba(255, 255, 255, .07);
	--border: rgba(255, 255, 255, .11);
	--border-strong: rgba(255, 255, 255, .18);

	/* Typography */
	--text: #f4f4f5;
	--text-muted: #a1a1aa;
	--text-subtle: #71717a;

	/* Brand & semantic tokens */
	--brand: #f59e0b;
	--brand-hover: #fbbf24;
	--brand-ink: #12100b;
	--brand-subtle: rgba(245, 158, 11, .14);
	--accent: #fbbf24;
	--accent-surface: rgba(245, 158, 11, .14);

	--success: #10b981;
	--success-surface: rgba(16, 185, 129, .14);
	--sky: #38bdf8;
	--sky-surface: rgba(56, 189, 248, .14);
	--rose: #f43f5e;
	--rose-surface: rgba(244, 63, 94, .14);
	--danger: #ef4444;
	--danger-surface: rgba(239, 68, 68, .14);
	--warning: #f59e0b;
	--warning-surface: rgba(245, 158, 11, .14);
	--info: #38bdf8;
	--info-surface: rgba(56, 189, 248, .14);

	--hover-faint: rgba(255, 255, 255, .04);
	--focus-ring: rgba(245, 158, 11, .65);

	/* Geometry, spacing & motion */
	--gap: .85rem;
	--cb-r-lg: .9rem;
	--cb-r-md: .6rem;
	--cb-r-sm: .4rem;
	--ease-out: cubic-bezier(.23, 1, .32, 1);
	--cb-shadow: 0 1px 0 rgba(255, 255, 255, .045) inset, 0 14px 34px -18px rgba(0, 0, 0, .78);
	--cb-shadow-sm: 0 1px 0 rgba(255, 255, 255, .04) inset, 0 4px 12px -6px rgba(0, 0, 0, .55);
	--cb-ring: 0 0 0 2px rgba(245, 158, 11, .28);

	/* Canvas */
	width: 100%;
	box-sizing: border-box;
	color-scheme: dark;
	color: var(--text);
	background:
		radial-gradient(64rem 24rem at 14% -6%, rgba(245, 158, 11, .085), transparent 62%),
		radial-gradient(50rem 22rem at 92% 0%, rgba(56, 189, 248, .05), transparent 58%),
		var(--bg);
	border: 1px solid var(--border);
	border-radius: 1.1rem;
	padding: clamp(.85rem, 2vw, 1.4rem);
	box-shadow: inset 0 1px 0 rgba(255, 255, 255, .05), 0 28px 70px -32px rgba(0, 0, 0, .86);
	font-feature-settings: "cv02", "cv03", "cv04", "cv11";
	-webkit-font-smoothing: antialiased;
}
.cb-wrap *, .cb-wrap *::before, .cb-wrap *::after { box-sizing: border-box; }
.cb-wrap ::selection { background: rgba(245, 158, 11, .34); color: #fff; }
.cb-wrap input, .cb-wrap select, .cb-wrap textarea { color-scheme: dark; }
.cb-wrap a { color: var(--accent); text-decoration: none; }
.cb-wrap a:hover { text-decoration: underline; }
.cb-wrap h2 { color: var(--text); font-size: 1.35rem; font-weight: 700;
	letter-spacing: -.025em; margin: 0; }
.cb-mono { font-family: var(--font-mono, ui-monospace, "SF Mono", Menlo, Consolas, monospace); }

/* Crisp dark scrollbars */
.cb-wrap ::-webkit-scrollbar { width: 8px; height: 8px; }
.cb-wrap ::-webkit-scrollbar-track { background: transparent; }
.cb-wrap ::-webkit-scrollbar-thumb { background: rgba(255, 255, 255, .14); border-radius: 999px;
	border: 2px solid transparent; background-clip: content-box; }
.cb-wrap ::-webkit-scrollbar-thumb:hover { background: rgba(255, 255, 255, .24);
	border: 2px solid transparent; background-clip: content-box; }

/* ---- App Header Bar ---- */
.lg-topbar {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: .85rem 1.25rem;
	flex-wrap: wrap;
	max-width: 84rem;
	margin: 0 auto 1.15rem;
	padding-bottom: .95rem;
	border-bottom: 1px solid var(--hairline);
}
.lg-brand {
	display: inline-flex;
	align-items: center;
	gap: .68rem;
	min-width: 0;
}
.lg-logo {
	width: 2.15rem;
	height: 2.15rem;
	border-radius: .62rem;
	display: inline-flex;
	align-items: center;
	justify-content: center;
	background: linear-gradient(145deg, rgba(245, 158, 11, .22), rgba(245, 158, 11, .06));
	border: 1px solid rgba(245, 158, 11, .35);
	box-shadow: 0 1px 0 rgba(255, 255, 255, .12) inset, 0 8px 20px -10px rgba(245, 158, 11, .45);
	color: var(--brand-hover);
	flex: 0 0 auto;
}
.lg-brand-text { display: flex; align-items: baseline; gap: .55rem; min-width: 0; }
.lg-brand-name { font-size: 1.18rem; font-weight: 700; letter-spacing: -.03em; color: var(--text); white-space: nowrap; }
.lg-live-pill {
	display: inline-flex;
	align-items: center;
	gap: .35rem;
	padding: .16rem .5rem;
	border-radius: 999px;
	font-size: .65rem;
	font-weight: 700;
	letter-spacing: .06em;
	text-transform: uppercase;
	color: var(--success);
	background: var(--success-surface);
	border: 1px solid rgba(16, 185, 129, .28);
	line-height: 1.2;
}
.lg-live-dot {
	width: .42rem;
	height: .42rem;
	border-radius: 50%;
	background: var(--success);
	box-shadow: 0 0 0 0 rgba(16, 185, 129, .6);
	animation: lg-live-pulse 2s var(--ease-out) infinite;
}
@keyframes lg-live-pulse {
	0% { box-shadow: 0 0 0 0 rgba(16, 185, 129, .55); }
	70% { box-shadow: 0 0 0 5px rgba(16, 185, 129, 0); }
	100% { box-shadow: 0 0 0 0 rgba(16, 185, 129, 0); }
}

/* ---- Navigation Tabs ---- */
.cb-tabs {
	display: inline-flex;
	align-items: center;
	gap: .16rem;
	padding: .24rem;
	margin: 0;
	background: var(--surface-sunken);
	border: 1px solid var(--hairline);
	border-radius: .72rem;
	max-width: 100%;
	box-shadow: inset 0 1px 0 rgba(255, 255, 255, .03);
	overflow-x: auto;
	scrollbar-width: none;
}
.cb-tabs::-webkit-scrollbar { display: none; }
.cb-tab {
	position: relative;
	padding: .38rem .78rem;
	cursor: pointer;
	border: 1px solid transparent;
	border-radius: .5rem;
	background: transparent;
	color: var(--text-muted);
	font-size: .8rem;
	font-weight: 500;
	letter-spacing: -.01em;
	white-space: nowrap;
	transition: background-color .16s var(--ease-out), color .16s var(--ease-out),
		border-color .16s var(--ease-out), transform .12s var(--ease-out);
}
.cb-tab:hover { color: var(--text); background: var(--hover-faint); }
.cb-tab:active { transform: scale(.97); }
.cb-tab.active {
	color: var(--brand-ink);
	background: linear-gradient(180deg, #fcd34d 0%, #f59e0b 100%);
	border-color: rgba(255, 255, 255, .28);
	font-weight: 650;
	box-shadow: 0 1px 0 rgba(255, 255, 255, .35) inset, 0 4px 12px -4px rgba(245, 158, 11, .5);
}
.cb-tab[data-alert]::after {
	content: '';
	position: absolute;
	top: .3rem;
	right: .32rem;
	width: .42rem;
	height: .42rem;
	border-radius: 50%;
	background: var(--danger);
	box-shadow: 0 0 0 2px var(--surface-sunken);
}

/* ---- Panes & Layout ---- */
.cb-pane { display: none; max-width: 84rem; margin-inline: auto; }
.cb-pane.active { display: block; animation: lg-pane-in .2s var(--ease-out); }
@keyframes lg-pane-in {
	from { opacity: 0; transform: translateY(4px); }
	to { opacity: 1; transform: translateY(0); }
}

.cb-toolbar { display: flex; flex-wrap: wrap; gap: .5rem; align-items: center; margin-bottom: .9rem; }
.cb-toolbar input[type=text] { flex: 1 1 14rem; min-width: 10rem; padding: .45rem .7rem;
	border-radius: var(--cb-r-md); border: 1px solid var(--border);
	background: var(--surface-sunken); color: var(--text); font-size: .84rem;
	transition: border-color .16s var(--ease-out), box-shadow .16s var(--ease-out); }
.cb-toolbar input[type=text]:focus { outline: none; border-color: var(--brand); box-shadow: var(--cb-ring); }
.cb-count { font-size: .8rem; color: var(--text-muted); margin-left: auto; font-variant-numeric: tabular-nums; }

/* ---- Cards ---- */
.cb-card {
	border: 1px solid var(--hairline);
	border-radius: var(--cb-r-lg);
	background: var(--surface);
	margin-bottom: var(--gap);
	overflow: hidden;
	box-shadow: var(--cb-shadow);
}
.cb-card + .cb-card { margin-top: var(--gap); }
.cb-card-head {
	display: flex;
	align-items: center;
	gap: .58rem;
	padding: .72rem 1.05rem;
	font-weight: 600;
	font-size: .88rem;
	letter-spacing: -.01em;
	color: var(--text);
	border-bottom: 1px solid var(--hairline);
	background: linear-gradient(180deg, rgba(255, 255, 255, .028), transparent);
}
.cb-card-head .cb-dot {
	width: .42rem;
	height: .42rem;
	border-radius: 50%;
	background: var(--brand);
	box-shadow: 0 0 8px rgba(245, 158, 11, .55);
	flex: 0 0 auto;
}
.cb-card-body { padding: .95rem 1.05rem; }
.cb-card-hint { font-size: .76rem; color: var(--text-muted); line-height: 1.55; }

/* Collapsible details card chevron */
details.cb-card { overflow: visible; }
details.cb-card > summary.cb-card-head {
	cursor: pointer;
	list-style: none;
	user-select: none;
	border-bottom-color: transparent;
	border-radius: var(--cb-r-lg);
	transition: background-color .15s var(--ease-out);
}
details.cb-card > summary.cb-card-head::-webkit-details-marker { display: none; }
details.cb-card > summary.cb-card-head:hover { background: var(--hover-faint); }
details.cb-card > summary.cb-card-head::after {
	content: '';
	margin-left: auto;
	width: .46rem;
	height: .46rem;
	border-right: 1.6px solid var(--text-subtle);
	border-bottom: 1.6px solid var(--text-subtle);
	transform: rotate(-45deg);
	transition: transform .18s var(--ease-out), border-color .15s var(--ease-out);
}
details.cb-card[open] > summary.cb-card-head {
	border-bottom-color: var(--hairline);
	border-radius: var(--cb-r-lg) var(--cb-r-lg) 0 0;
}
details.cb-card[open] > summary.cb-card-head::after {
	transform: rotate(45deg);
	border-color: var(--brand);
}

/* Overflow allowance for range popover inside traffic card */
.lg-card-pop { overflow: visible; }
.lg-card-pop > .cb-card-head { border-radius: var(--cb-r-lg) var(--cb-r-lg) 0 0; }

/* ---- Tables ---- */
.cb-tablewrap { width: 100%; overflow-x: auto; -webkit-overflow-scrolling: touch;
	border: 1px solid var(--hairline); border-radius: var(--cb-r-md); background: var(--surface-sunken); }
.cb-table { width: 100%; border-collapse: separate; border-spacing: 0; font-size: .82rem; background: transparent; }
.cb-table th, .cb-table td { padding: .54rem .72rem; text-align: left;
	border-bottom: 1px solid var(--hairline); vertical-align: middle; }
.cb-table tbody tr:last-child td { border-bottom: none; }
.cb-table thead { background: rgba(255, 255, 255, .025); }
.cb-table th {
	font-weight: 600;
	color: var(--text-subtle);
	white-space: nowrap;
	font-size: .69rem;
	letter-spacing: .04em;
	text-transform: uppercase;
	border-bottom: 1px solid var(--border);
}
.cb-table tbody tr { transition: background-color .12s var(--ease-out); }
.cb-table tbody tr:hover { background: var(--hover-faint); }
.cb-table tr.cb-blocked td { background: var(--danger-surface); }
.cb-table tr.cb-offline td { color: var(--text-muted); }
.cb-table td.cb-mono, .cb-table th.cb-mono { font-family: var(--font-mono, ui-monospace, monospace); }
.cb-table td[style*="text-align:right"], .cb-num { font-variant-numeric: tabular-nums; }
.cb-dense td { padding-block: .32rem; font-size: .8rem; }
.cb-empty { text-align: center; padding: 1.85rem 0; color: var(--text-subtle); font-size: .82rem; }
.cb-sub { color: var(--text-subtle); font-family: var(--font-mono, ui-monospace, monospace); }

/* ---- Badges ---- */
.cb-badge { display: inline-flex; align-items: center; padding: .12rem .5rem; border-radius: 999px;
	font-size: .7rem; font-weight: 600; line-height: 1.35; white-space: nowrap; }
.cb-badge-on, .cb-badge-ok { background: var(--success-surface); color: var(--success); border: 1px solid rgba(16, 185, 129, .24); }
.cb-badge-off { background: var(--hover-faint); color: var(--text-muted); border: 1px solid var(--hairline); }
.cb-badge-plain { background: var(--hover-faint); color: var(--text-muted); border: 1px solid var(--hairline);
	font-family: var(--font-mono, ui-monospace, monospace); font-size: .66rem; }
.cb-badge-group { background: var(--accent-surface); color: var(--accent); border: 1px solid rgba(245, 158, 11, .28); }
.cb-badge-bad, .cb-badge-blocked { background: var(--danger-surface); color: var(--danger); border: 1px solid rgba(239, 68, 68, .28); }
.cb-badge-dscp { font-family: var(--font-mono, ui-monospace, monospace); font-size: .66rem; }
.cb-dscp-none { background: var(--hover-faint); color: var(--text-muted); }
.cb-dscp-low { background: var(--warning-surface); color: var(--warning); }
.cb-dscp-mid { background: var(--sky-surface); color: var(--sky); }
.cb-dscp-high { background: var(--success-surface); color: var(--success); font-weight: 650; }
.cb-geo { display: inline-block; padding: .04rem .38rem; border-radius: .28rem; font-size: .68rem;
	font-weight: 700; letter-spacing: .03em; line-height: 1.4; white-space: nowrap;
	background: var(--accent-surface); color: var(--accent); border: 1px solid rgba(245, 158, 11, .26); }
.cb-tag { display: inline-block; padding: .02rem .36rem; margin-right: .25rem; border-radius: .28rem;
	border: 1px solid var(--hairline); font-size: .68rem; line-height: 1.4;
	font-family: var(--font-mono, ui-monospace, monospace);
	background: var(--hover-faint); color: var(--text-muted); white-space: nowrap; }
.cb-tag-node { border-color: rgba(245, 158, 11, .45); color: var(--accent); }
.cb-drop { font-size: .74rem; color: var(--text-muted); white-space: nowrap; font-variant-numeric: tabular-nums; }

/* ---- Inputs & Controls ---- */
.cb-input, .cb-sel {
	padding: .4rem .64rem;
	border-radius: var(--cb-r-md);
	border: 1px solid var(--border);
	background: var(--surface-sunken);
	color: var(--text);
	font-size: .8rem;
	transition: border-color .15s var(--ease-out), box-shadow .15s var(--ease-out), background-color .15s var(--ease-out);
}
.cb-input { width: 100%; box-sizing: border-box; }
.cb-sel { color-scheme: dark; cursor: pointer; }
.cb-sel option { background: var(--surface-2); color: var(--text); }
.cb-input:focus, .cb-sel:focus { outline: none; border-color: var(--brand); box-shadow: var(--cb-ring); }
.cb-input:hover, .cb-sel:hover { border-color: var(--border-strong); }

/* ---- Buttons ---- */
.cb-btn {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	gap: .3rem;
	padding: .38rem .78rem;
	border-radius: var(--cb-r-md);
	border: 1px solid var(--border);
	background: var(--surface-2);
	color: var(--text);
	cursor: pointer;
	font-size: .78rem;
	font-weight: 500;
	line-height: 1.25;
	white-space: nowrap;
	box-shadow: var(--cb-shadow-sm);
	transition: background-color .15s var(--ease-out), border-color .15s var(--ease-out),
		color .15s var(--ease-out), transform .1s var(--ease-out), filter .15s var(--ease-out);
}
.cb-btn:hover { background: var(--surface-3); border-color: var(--border-strong); }
.cb-btn:active { transform: scale(.97); }
.cb-btn:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
.cb-btn[disabled] { opacity: .45; cursor: not-allowed; transform: none; }
.cb-range { padding: .24rem .58rem; font-size: .73rem; border-radius: .46rem; }
.cb-range-on { background: var(--brand-subtle); border-color: rgba(245, 158, 11, .48); color: var(--accent); font-weight: 600; }
.cb-btn-danger { border-color: rgba(239, 68, 68, .38); color: #f87171; background: rgba(239, 68, 68, .08); }
.cb-btn-danger:hover { background: rgba(239, 68, 68, .16); border-color: rgba(239, 68, 68, .55); }
.cb-btn-ok { border-color: rgba(16, 185, 129, .38); color: #34d399; background: rgba(16, 185, 129, .08); }
.cb-btn-ok:hover { background: rgba(16, 185, 129, .16); border-color: rgba(16, 185, 129, .55); }
.cb-btn-primary {
	border-color: rgba(255, 255, 255, .25);
	color: var(--brand-ink);
	font-weight: 650;
	background: linear-gradient(180deg, #fcd34d 0%, #f59e0b 100%);
	box-shadow: 0 1px 0 rgba(255, 255, 255, .35) inset, 0 6px 16px -6px rgba(245, 158, 11, .55);
}
.cb-btn-primary:hover { filter: brightness(1.06); background: linear-gradient(180deg, #fcd34d 0%, #f59e0b 100%); }

/* ---- Segmented Control & Custom Range Popover ---- */
.lg-tr-head { flex-wrap: wrap; gap: .65rem; align-items: center; }
.lg-tr-title-wrap { display: inline-flex; align-items: center; gap: .55rem; min-width: 0; }
.lg-tr-scope-pill {
	display: inline-flex;
	align-items: center;
	padding: .14rem .5rem;
	border-radius: 999px;
	font-size: .69rem;
	font-weight: 500;
	color: var(--text-muted);
	background: var(--surface-sunken);
	border: 1px solid var(--hairline);
	font-variant-numeric: tabular-nums;
}
.lg-tr-controls {
	margin-left: auto;
	display: flex;
	align-items: center;
	gap: .5rem;
	flex-wrap: wrap;
}
.lg-seg-wrap { position: relative; display: inline-flex; }
.lg-seg {
	display: inline-flex;
	align-items: center;
	gap: 2px;
	padding: 3px;
	border-radius: .6rem;
	background: var(--surface-sunken);
	border: 1px solid var(--hairline);
}
.lg-seg-btn {
	border: 1px solid transparent;
	background: transparent;
	color: var(--text-muted);
	font-size: .73rem;
	font-weight: 500;
	padding: .26rem .58rem;
	border-radius: .42rem;
	cursor: pointer;
	white-space: nowrap;
	line-height: 1.2;
	transition: background-color .15s var(--ease-out), color .15s var(--ease-out),
		border-color .15s var(--ease-out), transform .1s var(--ease-out);
}
.lg-seg-btn:hover { color: var(--text); background: var(--hover-faint); }
.lg-seg-btn:active { transform: scale(.96); }
.lg-seg-btn.active {
	background: var(--surface-3);
	color: var(--text);
	border-color: var(--border-strong);
	font-weight: 600;
	box-shadow: 0 1px 2px rgba(0, 0, 0, .4);
}
.lg-seg-btn.is-custom.active {
	background: var(--brand-subtle);
	color: var(--accent);
	border-color: rgba(245, 158, 11, .42);
}
.lg-seg-btn.is-custom { display: inline-flex; align-items: center; gap: .3rem; }
.lg-seg-caret { font-size: .62rem; opacity: .75; transition: transform .16s var(--ease-out); display: inline-block; }
.lg-seg-btn.open .lg-seg-caret { transform: rotate(180deg); }

.lg-range-pop {
	position: absolute;
	top: calc(100% + .48rem);
	right: 0;
	z-index: 40;
	width: min(26.5rem, calc(100vw - 2.6rem));
	padding: .9rem;
	border-radius: .78rem;
	background: #14181f;
	border: 1px solid var(--border-strong);
	box-shadow: 0 1px 0 rgba(255, 255, 255, .07) inset, 0 22px 50px -12px rgba(0, 0, 0, .86);
	transform-origin: top right;
	animation: lg-pop-in .16s var(--ease-out);
}
.lg-range-pop[hidden] { display: none !important; }
@keyframes lg-pop-in {
	from { opacity: 0; transform: translateY(-4px) scale(.97); }
	to { opacity: 1; transform: translateY(0) scale(1); }
}
.lg-range-pop-head {
	display: flex;
	align-items: center;
	justify-content: space-between;
	margin-bottom: .65rem;
	font-size: .78rem;
	font-weight: 600;
	color: var(--text);
}
.lg-range-pop-grid {
	display: grid;
	grid-template-columns: 1fr 1fr;
	gap: .6rem;
}
.lg-range-field { display: flex; flex-direction: column; gap: .26rem; font-size: .7rem; color: var(--text-muted); }
.lg-range-field input[type="datetime-local"] {
	width: 100%;
	padding: .38rem .5rem;
	border-radius: var(--cb-r-sm);
	border: 1px solid var(--border);
	background: var(--surface-sunken);
	color: var(--text);
	font-size: .74rem;
	font-family: var(--font-mono, ui-monospace, monospace);
	color-scheme: dark;
}
.lg-range-field input[type="datetime-local"]:focus { outline: none; border-color: var(--brand); box-shadow: var(--cb-ring); }
.lg-quick-chips { display: flex; flex-wrap: wrap; gap: .32rem; margin-top: .65rem; }
.lg-chip-btn {
	border: 1px solid var(--hairline);
	background: var(--surface-2);
	color: var(--text-muted);
	font-size: .69rem;
	padding: .2rem .5rem;
	border-radius: 999px;
	cursor: pointer;
	transition: background-color .14s var(--ease-out), color .14s var(--ease-out), border-color .14s var(--ease-out);
}
.lg-chip-btn:hover { background: var(--surface-3); color: var(--text); border-color: var(--border-strong); }
.lg-range-pop-foot {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: .5rem;
	margin-top: .78rem;
	padding-top: .68rem;
	border-top: 1px solid var(--hairline);
}
.lg-range-hint { font-size: .68rem; color: var(--text-subtle); line-height: 1.35; }

/* ---- Refresh Control Pill ---- */
.lg-poll-pill {
	display: inline-flex;
	align-items: center;
	gap: .28rem;
	padding: 2px 4px 2px .55rem;
	border-radius: .6rem;
	background: var(--surface-sunken);
	border: 1px solid var(--hairline);
}
.lg-poll-dot {
	width: .42rem;
	height: .42rem;
	border-radius: 50%;
	background: var(--success);
	flex: 0 0 auto;
	box-shadow: 0 0 8px rgba(16, 185, 129, .65);
	transition: background-color .2s ease, box-shadow .2s ease;
}
.lg-poll-dot.paused { background: var(--text-subtle); box-shadow: none; }
.lg-poll-pill .cb-sel {
	border: none;
	background: transparent;
	padding: .24rem .26rem;
	font-size: .73rem;
	font-weight: 500;
	font-variant-numeric: tabular-nums;
	box-shadow: none;
}
.lg-poll-pill .cb-sel:focus { box-shadow: none; }
.lg-poll-sep { width: 1px; height: 14px; background: var(--hairline); flex: 0 0 auto; }
.lg-icon-btn {
	border: none;
	background: transparent;
	color: var(--text-muted);
	cursor: pointer;
	padding: .24rem .4rem;
	border-radius: .4rem;
	font-size: .76rem;
	line-height: 1;
	display: inline-flex;
	align-items: center;
	justify-content: center;
	transition: background-color .14s var(--ease-out), color .14s var(--ease-out), transform .14s var(--ease-out);
}
.lg-icon-btn:hover { background: var(--surface-2); color: var(--text); }
.lg-icon-btn:active { transform: scale(.93); }
.lg-icon-btn.paused { color: var(--accent); background: var(--brand-subtle); }

/* ---- KPI Cards ---- */
.lg-kpi-grid {
	display: grid;
	grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
	gap: .65rem;
	margin-bottom: .95rem;
}
.lg-kpi {
	position: relative;
	padding: .8rem .92rem .76rem;
	border-radius: var(--cb-r-md);
	border: 1px solid var(--hairline);
	background: linear-gradient(180deg, rgba(255, 255, 255, .03), rgba(255, 255, 255, .01));
	overflow: hidden;
	min-width: 0;
}
.lg-kpi::before {
	content: '';
	position: absolute;
	inset: 0 0 auto 0;
	height: 2px;
	background: var(--kpi-tone, var(--border-strong));
	opacity: .85;
}
.lg-kpi[data-tone="emerald"] { --kpi-tone: var(--success); }
.lg-kpi[data-tone="sky"] { --kpi-tone: var(--sky); }
.lg-kpi[data-tone="amber"] { --kpi-tone: var(--brand); }
.lg-kpi[data-tone="rose"] { --kpi-tone: var(--rose); }
.lg-kpi[data-tone="danger"] { --kpi-tone: var(--danger); }
.lg-kpi-label { font-size: .68rem; font-weight: 600; color: var(--text-subtle);
	text-transform: uppercase; letter-spacing: .04em; white-space: nowrap; }
.lg-kpi-val { font-size: 1.24rem; font-weight: 700; letter-spacing: -.02em; margin-top: .28rem;
	font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.lg-kpi-sub { font-size: .7rem; color: var(--text-muted); margin-top: .26rem;
	font-variant-numeric: tabular-nums; line-height: 1.4; }
.lg-rate-pair { display: flex; align-items: baseline; gap: .6rem; flex-wrap: wrap;
	font-size: 1.02rem; font-weight: 700; line-height: 1.25; }

/* ---- Traffic Chart ---- */
.lg-chart-bar-head {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: .6rem;
	flex-wrap: wrap;
	margin-bottom: .5rem;
}
.lg-chart-wrap {
	display: flex;
	align-items: flex-end;
	gap: 4px;
	height: 138px;
	padding: .85rem .65rem .45rem;
	border-radius: var(--cb-r-md);
	border: 1px solid var(--hairline);
	background:
		linear-gradient(to top, rgba(255, 255, 255, .045) 1px, transparent 1px) 0 100% / 100% 25%,
		var(--surface-sunken);
	overflow-x: auto;
	overflow-y: hidden;
}
.lg-bar-col {
	flex: 1 1 0;
	min-width: 15px;
	display: flex;
	flex-direction: column;
	align-items: center;
	height: 112px;
	justify-content: flex-end;
	border-radius: 4px;
	padding: 0 1px;
	transition: background-color .14s var(--ease-out);
}
.lg-bar-col:hover { background: rgba(255, 255, 255, .045); }
.lg-bar-col.clickable { cursor: pointer; }
.lg-bar-col.active { background: rgba(245, 158, 11, .09); }
.lg-bar-col.active .lg-bar-lbl { color: var(--accent); font-weight: 700; }
.lg-bar-stack {
	width: 100%;
	max-width: 24px;
	display: flex;
	flex-direction: column-reverse;
	border-radius: 4px 4px 1px 1px;
	overflow: hidden;
	transition: filter .14s var(--ease-out);
}
.lg-bar-col:hover .lg-bar-stack { filter: brightness(1.15); }
.lg-bar-direct { background: var(--success); }
.lg-bar-proxy { background: var(--brand); }
.lg-bar-dd { background: var(--success); }
.lg-bar-du { background: var(--sky); }
.lg-bar-pd { background: var(--brand); }
.lg-bar-pu { background: var(--rose); }
.lg-bar-lbl { font-size: .62rem; color: var(--text-subtle); margin-top: .32rem; line-height: 1;
	white-space: nowrap; font-variant-numeric: tabular-nums; }
.lg-legend { display: flex; flex-wrap: wrap; gap: .35rem .85rem; align-items: center;
	font-size: .71rem; color: var(--text-muted); }
.lg-sw { display: inline-block; width: 8px; height: 8px; border-radius: 2px;
	margin-right: .32rem; vertical-align: middle; }

/* ---- Share Bar & Top Rankings ---- */
.lg-share-bar {
	display: flex;
	gap: 2px;
	height: 12px;
	width: 100%;
	border-radius: 999px;
	overflow: hidden;
	background: var(--surface-sunken);
	border: 1px solid var(--hairline);
	margin-bottom: .65rem;
	padding: 1px;
}
.lg-share-seg { height: 100%; min-width: 3px; border-radius: 999px; transition: width .22s var(--ease-out); }
.lg-share-legend { display: flex; flex-wrap: wrap; gap: .4rem .9rem; align-items: center;
	font-size: .72rem; color: var(--text-muted); margin-bottom: .85rem; font-variant-numeric: tabular-nums; }
.lg-top-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: .75rem; }
.lg-top-col { padding: .75rem .85rem; border-radius: var(--cb-r-md);
	border: 1px solid var(--hairline); background: var(--surface-sunken); }
.lg-top-title { font-size: .73rem; font-weight: 600; color: var(--text-muted);
	margin-bottom: .6rem; display: flex; align-items: center; gap: .4rem; }
.lg-top-toggle { margin-left: auto; font-size: .68rem; padding: .14rem .46rem; }
.lg-top-item { display: flex; flex-direction: column; gap: .24rem; margin-bottom: .52rem; }
.lg-top-item:last-child { margin-bottom: 0; }
.lg-top-meta { display: flex; align-items: center; gap: .42rem; font-size: .74rem; font-variant-numeric: tabular-nums; }
.lg-rank {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	min-width: 1.25rem;
	height: 1.15rem;
	padding: 0 .25rem;
	border-radius: .3rem;
	font-size: .65rem;
	font-weight: 700;
	color: var(--text-subtle);
	background: rgba(255, 255, 255, .05);
	flex: 0 0 auto;
}
.lg-rank-1 { background: rgba(245, 158, 11, .22); color: #fbbf24; }
.lg-rank-2 { background: rgba(161, 161, 170, .2); color: #e4e4e7; }
.lg-rank-3 { background: rgba(217, 119, 6, .2); color: #fdba74; }
.lg-top-name { font-weight: 600; color: var(--text); overflow: hidden; text-overflow: ellipsis;
	white-space: nowrap; max-width: 155px; }
.lg-top-ip { color: var(--text-subtle); font-size: .68rem; font-family: var(--font-mono, ui-monospace, monospace); }
.lg-top-val { margin-left: auto; white-space: nowrap; color: var(--text-muted); font-size: .71rem; }
.lg-top-track { height: 4px; border-radius: 999px; background: rgba(255, 255, 255, .06); overflow: hidden; }
.lg-top-fill { height: 100%; border-radius: 999px; transition: width .22s var(--ease-out); }
.lg-pct-bar { height: 3px; width: 76px; border-radius: 999px; background: rgba(255, 255, 255, .07);
	overflow: hidden; margin-left: auto; margin-top: .22rem; }

/* ---- Traffic Table Helpers ---- */
.lg-th-sort { cursor: pointer; user-select: none; white-space: nowrap;
	transition: color .14s var(--ease-out); }
.lg-th-sort:hover { color: var(--text); }
.lg-th-sort.active { color: var(--accent); }
.lg-day-row { cursor: pointer; }
.lg-day-row.active { background: rgba(245, 158, 11, .09); }
.lg-sub-tbl { width: 100%; font-size: .74rem; border-collapse: collapse; margin-top: .3rem; }
.lg-sub-tbl th, .lg-sub-tbl td { padding: .3rem .5rem; border-bottom: 1px solid var(--hairline); }
.lg-sub-tbl th { color: var(--text-subtle); font-size: .68rem; font-weight: 600; }
.lg-dir-in { color: var(--success); }
.lg-dir-out { color: var(--sky); }
.lg-prx-in { color: var(--brand-hover); }
.lg-prx-out { color: var(--rose); }
.lg-split { display: flex; height: 5px; width: 100%; min-width: 80px; border-radius: 999px;
	overflow: hidden; background: rgba(255, 255, 255, .07); margin-top: .22rem; }
.lg-split-d { background: var(--success); }
.lg-split-p { background: var(--brand); }
.lg-spd { font-variant-numeric: tabular-nums; font-size: .76rem; white-space: nowrap; line-height: 1.4; }
.lg-spd-dn { color: var(--success); }
.lg-spd-up { color: var(--brand-hover); }
.lg-edit-box { padding: .85rem; background: var(--surface-sunken); border: 1px solid var(--border);
	border-radius: var(--cb-r-md); display: flex; flex-wrap: wrap; gap: .65rem; align-items: flex-end; }
.lg-edit-field { display: flex; flex-direction: column; gap: .24rem; font-size: .72rem; color: var(--text-muted); }
.lg-edit-field input { padding: .34rem .5rem; border-radius: var(--cb-r-sm); border: 1px solid var(--border);
	background: var(--surface); color: var(--text); font-size: .78rem; }
.lg-day-btn { padding: .2rem .42rem; font-size: .68rem; border-radius: 4px; border: 1px solid var(--border);
	background: transparent; color: var(--text-muted); cursor: pointer;
	transition: background-color .14s ease, color .14s ease, border-color .14s ease; }
.lg-day-btn.on { background: var(--brand-subtle); color: var(--accent); border-color: rgba(245, 158, 11, .45); }
.lg-svc-grid { display: flex; flex-wrap: wrap; gap: .45rem; margin-bottom: .75rem; }
.lg-svc-pill { display: inline-flex; align-items: center; gap: .38rem; padding: .26rem .62rem; border-radius: 999px;
	font-size: .73rem; border: 1px solid var(--hairline); background: var(--surface-sunken); color: var(--text-muted); }
.lg-svc-pill.ok { border-color: rgba(16, 185, 129, .36); color: var(--success); background: var(--success-surface); }
.lg-svc-pill.bad { border-color: rgba(239, 68, 68, .42); color: var(--danger); background: var(--danger-surface); }
.lg-footnote { margin-top: .65rem; font-size: .72rem; color: var(--text-subtle); line-height: 1.5; }

/* ---- Dashboard & Stat Cards ---- */
.cb-stats {
	display: grid;
	grid-template-columns: repeat(auto-fit, minmax(11rem, 1fr));
	gap: .7rem;
	margin-bottom: var(--gap);
}
.cb-stat {
	position: relative;
	padding: .85rem 1rem;
	border-radius: var(--cb-r-lg);
	border: 1px solid var(--hairline);
	background: var(--surface);
	overflow: hidden;
	box-shadow: var(--cb-shadow-sm);
}
.cb-stat::after {
	content: "";
	position: absolute;
	inset: 0 0 auto 0;
	height: 2px;
	background: var(--border-strong);
}
.cb-stat.cb-stat-ok::after, .cb-stat.ok::after { background: var(--success); }
.cb-stat.accent::after { background: var(--brand); }
.cb-stat.warn::after { background: var(--danger); }
.cb-stat-k, .cb-stat .cb-l { font-size: .7rem; font-weight: 500; color: var(--text-subtle);
	letter-spacing: .02em; margin-top: .22rem; }
.cb-stat-k { margin-top: 0; margin-bottom: .22rem; text-transform: uppercase; letter-spacing: .05em; }
.cb-stat-v, .cb-stat .cb-n { font-size: 1.55rem; font-weight: 700; line-height: 1.15; letter-spacing: -.03em;
	font-variant-numeric: tabular-nums; font-family: var(--font-mono, ui-monospace, monospace); }
.cb-stat-v small { font-size: .72rem; font-weight: 400; color: var(--text-muted); margin-left: .18rem; }
.cb-stat.accent .cb-n { color: var(--accent); }
.cb-stat.ok .cb-n { color: var(--success); }
.cb-stat.warn .cb-n { color: var(--danger); }
.cb-card-hero .cb-num { font-size: 1.9rem; line-height: 1.1; font-weight: 700; }

.cb-dash-rows { display: grid; gap: 0; }
.cb-dash-row { display: flex; gap: .75rem; align-items: baseline; font-size: .83rem;
	padding: .46rem 0; border-bottom: 1px solid var(--hairline); }
.cb-dash-row:last-child { border-bottom: none; }
.cb-dash-row .cb-k { min-width: 11rem; color: var(--text-muted); }
.cb-dash-row .cb-v { font-weight: 600; font-family: var(--font-mono, ui-monospace, monospace);
	font-size: .8rem; font-variant-numeric: tabular-nums; color: var(--text); }
.cb-fail-list { margin-top: .6rem; display: grid; gap: .3rem; }
.cb-fail-item { font-size: .8rem; color: var(--danger); display: flex; align-items: center;
	justify-content: space-between; gap: .5rem; }

/* ---- Trend Chart ---- */
.cb-trend { display: flex; gap: 3px; align-items: flex-end; height: 5rem;
	padding: .6rem .35rem 0; border-bottom: 1px solid var(--hairline);
	border-radius: var(--cb-r-md) var(--cb-r-md) 0 0; background: var(--surface-sunken); }
.cb-trend .cb-bar { flex: 1; min-height: 2px; border-radius: 3px 3px 0 0; background: rgba(255, 255, 255, .07); }
.cb-trend .cb-bar.has { background: linear-gradient(180deg, var(--danger), rgba(245, 158, 11, .75)); }
.cb-trend-legend { display: flex; justify-content: space-between; font-size: .7rem;
	color: var(--text-subtle); margin-top: .32rem; font-variant-numeric: tabular-nums; }
.cb-trusted { background: var(--info-surface); color: var(--info); }
.cb-vendor { max-width: 20rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin-top: .1rem; }

/* ---- Flow Inspector ---- */
.cb-dbar { display: grid; grid-template-columns: 8rem 1fr 6rem; align-items: center; gap: .6rem; margin-bottom: .5rem; }
.cb-dbar:last-child { margin-bottom: 0; }
.cb-dlab { display: flex; align-items: baseline; gap: .4rem; }
.cb-dval { font-family: var(--font-mono, monospace); font-weight: 650; font-size: .78rem; min-width: 1.1em; }
.cb-dname { font-size: .72rem; color: var(--text-muted); }
.cb-dtrack { height: .6rem; background: var(--surface-sunken); border-radius: 999px; overflow: hidden; }
.cb-dfill { height: 100%; border-radius: 999px; transition: width .22s var(--ease-out); }
.cb-dseg-none { background: var(--text-subtle); }
.cb-dseg-low { background: var(--warning); }
.cb-dseg-mid { background: var(--sky); }
.cb-dseg-high { background: var(--success); }
.cb-dnum { text-align: right; font-size: .75rem; font-variant-numeric: tabular-nums; }
.cb-dpct { color: var(--text-subtle); font-size: .68rem; margin-left: .35rem; }

.cb-dev { border-bottom: 1px solid var(--hairline); }
.cb-dev:last-child { border-bottom: none; }
.cb-devhead { display: flex; align-items: center; gap: .5rem; padding: .58rem .4rem;
	cursor: pointer; border-radius: var(--cb-r-sm); transition: background-color .12s var(--ease-out); }
.cb-devhead:hover { background: var(--hover-faint); }
.cb-caret { color: var(--text-subtle); font-size: .6rem; width: .7rem; flex: 0 0 auto; }
.cb-devname { font-family: var(--font-mono, monospace); font-size: .78rem; font-weight: 600;
	letter-spacing: -.01em; max-width: 20rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cb-devmeta { font-size: .66rem; color: var(--text-muted); background: var(--surface-sunken);
	border: 1px solid var(--hairline); padding: .04rem .42rem; border-radius: 999px; }
.cb-devbadges { margin-left: auto; display: flex; gap: .32rem; flex-wrap: wrap; justify-content: flex-end; }
.cb-badgewrap { display: inline-flex; align-items: center; gap: .2rem; }
.cb-badgecount { font-size: .66rem; color: var(--text-subtle); font-variant-numeric: tabular-nums; }
.cb-devbody { padding: 0 .25rem .55rem 1.55rem; }
.cb-frow { padding: .42rem 0; border-bottom: 1px solid var(--hairline); }
.cb-frow:last-child { border-bottom: none; }
.cb-fmain { display: flex; align-items: center; gap: .5rem; flex-wrap: wrap; }
.cb-fdom { font-size: .8rem; word-break: break-all; }
.cb-fip { font-family: var(--font-mono, monospace); font-size: .78rem; }
.cb-fcount { font-size: .66rem; color: var(--text-subtle); font-variant-numeric: tabular-nums; }
.cb-fbadges { display: inline-flex; gap: .25rem; flex-wrap: wrap; margin-left: auto; }
.cb-fdst { display: flex; gap: .25rem; flex-wrap: wrap; margin-top: .25rem; }
.cb-fmore { padding: .45rem 0; color: var(--text-subtle); font-size: .7rem; }

.cb-flow-table { width: 100%; border-collapse: collapse; font-size: .76rem; }
.cb-flow-table th { text-align: left; font-weight: 600; font-size: .68rem; letter-spacing: .04em;
	text-transform: uppercase; color: var(--text-subtle); padding: .36rem .5rem;
	border-bottom: 1px solid var(--border); white-space: nowrap; }
.cb-flow-table td { padding: .36rem .5rem; vertical-align: middle; border-bottom: 1px solid var(--hairline); }
.cb-flow-table tr:last-child td { border-bottom: none; }
.cb-flow-table tbody tr:hover { background: var(--hover-faint); }
.cb-ft-dom { word-break: break-all; max-width: 18rem; }
.cb-ft-lbl { width: 5.5rem; }
.cb-ft-dscp { width: 6.5rem; }
.cb-ft-ip { font-family: var(--font-mono, monospace); white-space: nowrap; }
.cb-ft-ports { white-space: nowrap; }
.cb-ft-rest td { color: var(--text-subtle); font-size: .7rem; padding-top: .5rem; border-bottom: none; }
.cb-loadmore { background: var(--surface-2); border: 1px solid var(--border); color: var(--accent);
	font-size: .72rem; padding: .3rem .78rem; border-radius: 999px; cursor: pointer;
	transition: background-color .14s var(--ease-out), border-color .14s var(--ease-out); }
.cb-loadmore:hover { background: var(--surface-3); border-color: var(--border-strong); }
.cb-port { display: inline-block; font-family: var(--font-mono, monospace); font-size: .66rem;
	color: var(--text-muted); background: var(--surface-sunken); border: 1px solid var(--hairline);
	padding: .02rem .34rem; border-radius: .26rem; margin-right: .2rem; }
.cb-port-more { opacity: .6; }

/* ---- Forms, Toggle, Chips ---- */
.cb-ipform { display: flex; flex-wrap: wrap; gap: .5rem; align-items: center; margin-bottom: .95rem; }
.cb-ipform input[type=text] { padding: .44rem .68rem; border-radius: var(--cb-r-md);
	border: 1px solid var(--border); background: var(--surface-sunken); color: var(--text); font-size: .82rem;
	transition: border-color .15s var(--ease-out), box-shadow .15s var(--ease-out); }
.cb-ipform input[type=text]:focus { outline: none; border-color: var(--brand); box-shadow: var(--cb-ring); }
.cb-ipform input.cb-ip { flex: 0 0 16rem; font-family: var(--font-mono, ui-monospace, monospace); }
.cb-ipform input.cb-note { flex: 1 1 12rem; min-width: 8rem; }
.cb-fam { font-size: .7rem; color: var(--text-subtle); font-family: var(--font-mono, ui-monospace, monospace); }
.cb-src { display: inline-flex; align-items: center; padding: .06rem .42rem; border-radius: 999px;
	font-size: .68rem; font-weight: 600; }
.cb-src-auto { background: var(--danger-surface); color: var(--danger); }
.cb-src-watchdog { background: var(--info-surface); color: var(--info); }

.cb-switch { position: relative; display: inline-flex; align-items: center; gap: .5rem;
	cursor: pointer; user-select: none; }
.cb-switch input { position: absolute; opacity: 0; width: 0; height: 0; }
.cb-switch .cb-track { width: 2.35rem; height: 1.28rem; border-radius: 999px;
	background: var(--surface-3); border: 1px solid var(--border);
	transition: background-color .18s var(--ease-out), border-color .18s var(--ease-out);
	flex: 0 0 auto; position: relative; }
.cb-switch .cb-track::after { content: ''; position: absolute; top: .14rem; left: .14rem;
	width: .92rem; height: .92rem; border-radius: 50%; background: var(--text-muted);
	transition: transform .18s var(--ease-out), background-color .18s var(--ease-out); }
.cb-switch input:checked + .cb-track { background: var(--success); border-color: rgba(255, 255, 255, .2); }
.cb-switch input:checked + .cb-track::after { transform: translateX(1.06rem); background: #fff; }
.cb-switch input:focus-visible + .cb-track { outline: 2px solid var(--focus-ring); outline-offset: 2px; }

.cb-triggers { display: flex; flex-wrap: wrap; gap: .45rem; margin-top: .25rem; }
.cb-chip { display: inline-flex; align-items: center; gap: .4rem; padding: .36rem .72rem;
	border: 1px solid var(--border); border-radius: 999px; cursor: pointer; font-size: .78rem;
	background: var(--surface-sunken); color: var(--text-muted); user-select: none;
	transition: background-color .14s var(--ease-out), border-color .14s var(--ease-out), color .14s var(--ease-out); }
.cb-chip:hover { background: var(--surface-2); color: var(--text); }
.cb-chip input { margin: 0; cursor: pointer; accent-color: var(--success); }
.cb-chip.on { border-color: rgba(16, 185, 129, .42); background: var(--success-surface); color: var(--text); font-weight: 600; }
.cb-chip .cb-chip-code { font-family: var(--font-mono, ui-monospace, monospace); font-size: .68rem; color: var(--text-subtle); }

.cb-fields { display: flex; flex-wrap: wrap; gap: 1rem; align-items: flex-end; margin-top: .85rem; }
.cb-field { display: flex; flex-direction: column; gap: .26rem; }
.cb-field > span { font-size: .72rem; color: var(--text-muted); }
.cb-field input { width: 6.4rem; padding: .4rem .55rem; border-radius: var(--cb-r-md);
	border: 1px solid var(--border); background: var(--surface-sunken); color: var(--text); font-size: .82rem;
	transition: border-color .15s var(--ease-out), box-shadow .15s var(--ease-out); }
.cb-field input:focus { outline: none; border-color: var(--brand); box-shadow: var(--cb-ring); }
.cb-actions { display: flex; gap: .45rem; margin-left: auto; align-items: center; }

/* ---- Log ---- */
.cb-log-filters { display: flex; flex-wrap: wrap; gap: .45rem; align-items: center; margin-bottom: .85rem; }
.cb-log-filters input[type=text] { flex: 1 1 14rem; min-width: 9rem; padding: .42rem .65rem;
	border-radius: var(--cb-r-md); border: 1px solid var(--border); background: var(--surface-sunken); color: var(--text);
	transition: border-color .15s var(--ease-out), box-shadow .15s var(--ease-out); }
.cb-log-filters input[type=text]:focus { outline: none; border-color: var(--brand); box-shadow: var(--cb-ring); }
.cb-log-filters select { padding: .42rem .55rem; border-radius: var(--cb-r-md); color: var(--text);
	border: 1px solid var(--border); background: var(--surface-sunken); }
.cb-log { font-size: .82rem; }
.cb-log thead th { position: sticky; top: 0; z-index: 2; background: var(--surface-2); }
.cb-log tbody td { vertical-align: top; }
.cb-log td.cb-t, .cb-log td.cb-ip { font-family: var(--font-mono, ui-monospace, monospace); white-space: nowrap; }
.cb-log td.cb-u { font-weight: 600; }
.cb-log td.cb-detail { color: var(--text-muted); }

.cb-res { display: inline-block; padding: .06rem .46rem; border-radius: 999px;
	font-size: .72rem; font-weight: 600; white-space: nowrap; }
.cb-res-ok { background: var(--success-surface); color: var(--success); }
.cb-res-fail { background: var(--danger-surface); color: var(--danger); }
.cb-res-end { background: var(--hover-faint); color: var(--text-muted); }
.cb-src-ssh { background: var(--info-surface); color: var(--info); }
.cb-src-all { background: var(--surface-2); color: var(--text); }
.cb-src-feed { background: var(--info-surface); color: var(--info); }
.cb-src-manual { background: var(--success-surface); color: var(--success); }
.cb-src-sched { background: var(--warning-surface); color: var(--warning); }
.cb-src-panic { background: var(--danger-surface); color: var(--danger); }
.cb-src-web { background: var(--brand-subtle); color: var(--brand-hover); }

.cb-ipcats { display: flex; flex-wrap: wrap; gap: .35rem; margin: .1rem 0 .75rem; }
.cb-catchip { display: inline-flex; align-items: center; padding: .24rem .58rem .24rem .38rem;
	border: 1px solid var(--border); border-radius: var(--cb-r-md);
	background: var(--surface-sunken); color: var(--text); cursor: pointer; font-size: .76rem;
	transition: border-color .14s var(--ease-out), background-color .14s var(--ease-out); }
.cb-catchip:hover { border-color: var(--border-strong); background: var(--surface-2); }
.cb-catchip-on { border-color: var(--brand); box-shadow: inset 0 0 0 1px rgba(245, 158, 11, .45); }
.cb-catchip-zero { opacity: .45; }
.cb-subhead { margin: 1rem 0 .4rem; font-weight: 600; font-size: .88rem; color: var(--text); }
.cb-note { font-size: .76rem; color: var(--text-muted); margin: .1rem 0 .55rem; line-height: 1.55; }
.cb-proxylist { display: flex; flex-wrap: wrap; gap: .4rem; margin-bottom: .5rem; min-height: 1.4rem; }
.cb-proxychip { display: inline-flex; align-items: center; gap: .3rem; padding: .14rem .22rem .14rem .52rem;
	border: 1px solid var(--border); border-radius: .42rem; background: var(--surface-sunken); font-size: .78rem; }
.cb-proxyx { background: none; border: none; color: var(--text-subtle); cursor: pointer;
	font-size: 1rem; line-height: 1; padding: 0 .3rem; }
.cb-proxyx:hover { color: var(--danger); }
.cb-auth { display: inline-block; padding: .02rem .42rem; border-radius: 999px;
	font-size: .7rem; font-family: var(--font-mono, ui-monospace, monospace); border: 1px solid currentColor; }
.cb-auth-pubkey { color: var(--success); }
.cb-auth-password { color: var(--warning); }
.cb-auth-na { color: var(--text-subtle); border-color: var(--hairline); }

.cb-log tbody tr td:first-child { border-left: 3px solid transparent; }
.cb-log tbody tr.r-ok td:first-child { border-left-color: var(--success); }
.cb-log tbody tr.r-fail td:first-child { border-left-color: var(--danger); }
.cb-log tbody tr.r-end td:first-child { border-left-color: var(--text-subtle); }
.cb-log tr.cb-day td { padding: .68rem .65rem .32rem; font-size: .73rem; font-weight: 600;
	color: var(--text-muted); border-bottom: 1px solid var(--hairline); border-left: none; background: rgba(255, 255, 255, .018); }
.cb-log tr.cb-day td em { font-style: normal; color: var(--brand-hover); }
.cb-grp-hdr td { cursor: pointer; background: var(--hover-faint); font-weight: 600; }
.cb-grp-hdr:hover td { background: var(--surface-2); }
.cb-grp-arrow { display: inline-block; width: 1em; color: var(--brand); font-weight: 400; }
.cb-grp-n { opacity: .6; font-weight: 400; font-size: .85em; }
.cb-fold-toggle { display: inline-flex; align-items: center; gap: .3rem; font-size: .82rem; cursor: pointer; }

/* ---- Schedule ---- */
.cb-sched-form { display: flex; flex-wrap: wrap; gap: .6rem; align-items: flex-end;
	padding: .9rem 1rem; border: 1px solid var(--hairline); border-radius: var(--cb-r-lg);
	background: var(--surface); margin-bottom: var(--gap); box-shadow: var(--cb-shadow-sm); }
.cb-sched-form label { display: flex; flex-direction: column; gap: .25rem; }
.cb-sched-form label > span { font-size: .72rem; color: var(--text-muted); }
.cb-sched-form select, .cb-sched-form input[type=time] {
	padding: .36rem .5rem; border-radius: var(--cb-r-sm); border: 1px solid var(--border);
	background: var(--surface-sunken); color: var(--text); font-size: .82rem; }
.cb-days { display: flex; gap: .25rem; }
.cb-dchip { width: 1.9rem; height: 1.9rem; display: flex; align-items: center; justify-content: center;
	border: 1px solid var(--border); border-radius: var(--cb-r-sm); cursor: pointer;
	font-size: .76rem; user-select: none; color: var(--text-muted);
	transition: background-color .14s ease, border-color .14s ease, color .14s ease; }
.cb-dchip:hover { border-color: var(--brand); color: var(--text); }
.cb-dchip.on { background: var(--brand-subtle); border-color: var(--brand); color: var(--accent); font-weight: 600; }
.cb-sched-on { background: var(--danger-surface); color: var(--danger); }
.cb-sched-idle { background: var(--hover-faint); color: var(--text-muted); }

/* ---- Health ---- */
.cb-health-head { display: flex; align-items: center; gap: .6rem; margin-bottom: .9rem; }
.cb-health-ok { background: var(--success-surface); color: var(--success); }
.cb-health-bad { background: var(--danger-surface); color: var(--danger); }
.cb-checks { display: grid; gap: .42rem; }
.cb-check { display: grid; grid-template-columns: 1.2rem 12rem 1fr; gap: .6rem;
	align-items: baseline; padding: .52rem .75rem; border-radius: var(--cb-r-md);
	background: var(--surface-sunken); border: 1px solid var(--hairline); font-size: .82rem; }
.cb-check.bad { background: var(--danger-surface); border-color: rgba(239, 68, 68, .3); }
.cb-check .cb-mark { font-weight: 700; text-align: center; }
.cb-check .cb-mark.ok { color: var(--success); }
.cb-check .cb-mark.bad { color: var(--danger); }
.cb-check .cb-name { font-weight: 600; }
.cb-check .cb-val { color: var(--text-muted); font-family: var(--font-mono, ui-monospace, monospace); font-size: .78rem; }
.cb-check .cb-hint { grid-column: 2 / 4; color: var(--danger); font-size: .76rem; }

/* ---- Status strip, skeleton, misc ---- */
.cb-strip { margin: 0 auto var(--gap); max-width: 84rem; padding: .55rem .85rem;
	border-radius: var(--cb-r-md); background: var(--danger-surface);
	border: 1px solid rgba(239, 68, 68, .32); color: #fca5a5; font-size: .8rem; }
.cb-import { width: 100%; box-sizing: border-box; font-family: var(--font-mono, ui-monospace, monospace);
	font-size: .78rem; padding: .65rem; border-radius: var(--cb-r-md); resize: vertical;
	border: 1px solid var(--border); background: var(--surface-sunken); color: var(--text); }
.cb-appchip { display: inline-block; padding: .04rem .46rem; border-radius: 999px;
	border: 1px solid; font-size: .72rem; margin: 0 .25rem .2rem 0; white-space: nowrap; }
@keyframes cb-flash { from { background: var(--info-surface); } to { background: transparent; } }
.cb-log tbody tr.cb-new td { animation: cb-flash 1.4s ease-out 1; }
.cb-skel { pointer-events: none; }
.cb-skel-line { display: block; height: .85rem; border-radius: .3rem;
	background: linear-gradient(90deg, rgba(255, 255, 255, .05) 25%, rgba(255, 255, 255, .1) 37%, rgba(255, 255, 255, .05) 63%);
	background-size: 400% 100%; animation: cb-shimmer 1.3s ease infinite; }
@keyframes cb-shimmer { 0% { background-position: 100% 50%; } 100% { background-position: 0 50%; } }

/* ---- WireGuard ---- */
.cb-wg-card { position: relative; }
.cb-wg-server-main { display: flex; align-items: center; justify-content: space-between; gap: .75rem; flex-wrap: wrap; }
.cb-wg-status { display: inline-flex; align-items: center; gap: .45rem; padding: .3rem .65rem;
	border: 1px solid var(--border); border-radius: 999px; font-size: .76rem; font-weight: 700; }
.cb-wg-status.on { background: var(--success-surface); border-color: rgba(16, 185, 129, .35); color: var(--success); }
.cb-wg-status.off { background: var(--danger-surface); border-color: rgba(239, 68, 68, .35); color: var(--danger); }
.cb-wg-dot { width: .5rem; height: .5rem; border-radius: 50%; background: currentColor; flex: 0 0 auto; }
.cb-wg-status.on .cb-wg-dot { box-shadow: 0 0 0 4px rgba(16, 185, 129, .14), 0 0 12px currentColor; }
.cb-wg-status.off .cb-wg-dot { box-shadow: 0 0 0 4px rgba(239, 68, 68, .12), 0 0 10px currentColor; }
.cb-wg-endpoint { color: var(--accent); font-size: .9rem; font-weight: 650; overflow-wrap: anywhere; }
.cb-wg-details { display: grid; grid-template-columns: repeat(auto-fit, minmax(13rem, 1fr)); gap: .65rem; margin-top: .85rem; }
.cb-wg-detail { padding: .7rem .82rem; border: 1px solid var(--hairline);
	border-radius: var(--cb-r-md); background: var(--surface-sunken); min-width: 0; }
.cb-wg-detail-label { display: block; font-size: .66rem; font-weight: 600; letter-spacing: .05em;
	text-transform: uppercase; color: var(--text-subtle); }
.cb-wg-detail-value { display: block; margin-top: .22rem; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
.cb-wg-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(16rem, 1fr)); gap: .75rem; }
.cb-wg-peer { padding: .9rem; border: 1px solid var(--hairline); border-radius: var(--cb-r-lg);
	background: var(--surface-sunken); box-shadow: var(--cb-shadow-sm); min-width: 0; }
.cb-wg-peer-head { display: flex; align-items: flex-start; justify-content: space-between; gap: .6rem; }
.cb-wg-peer-name { font-weight: 700; line-height: 1.35; overflow-wrap: anywhere; }
.cb-wg-peer-ip { margin: .6rem 0 .28rem; color: var(--accent); font-size: 1.2rem;
	font-weight: 700; line-height: 1.15; font-variant-numeric: tabular-nums; }
.cb-wg-peer-meta { color: var(--text-muted); font-size: .72rem; line-height: 1.55; overflow-wrap: anywhere; }
.cb-wg-form { display: flex; align-items: flex-end; gap: .75rem; flex-wrap: wrap; }
.cb-wg-name-label { display: flex; flex: 1 1 18rem; flex-direction: column; gap: .3rem; }
.cb-wg-name-label > span { color: var(--text-muted); font-size: .72rem; }
.cb-wg-name-label input { width: 100%; padding: .48rem .68rem; border: 1px solid var(--border);
	border-radius: var(--cb-r-md); background: var(--surface-sunken); color: var(--text); font-size: .86rem;
	transition: border-color .15s var(--ease-out), box-shadow .15s var(--ease-out); }
.cb-wg-name-label input:focus { outline: none; border-color: var(--brand); box-shadow: var(--cb-ring); }
.cb-wg-result { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: start;
	gap: 1rem; margin-top: 1rem; padding: 1rem; border: 1px solid var(--hairline);
	border-radius: var(--cb-r-lg); background: var(--surface-sunken); }
.cb-wg-qr { width: 11rem; height: 11rem; padding: .55rem; border-radius: .75rem; background: #fff; }
.cb-wg-qr svg { display: block; width: 100%; height: 100%; }
.cb-wg-conf { margin: 0; padding: .85rem; overflow: auto; max-height: 22rem;
	border: 1px solid var(--hairline); border-radius: var(--cb-r-md); background: #07080b;
	color: #fde68a; font-family: var(--font-mono, monospace); font-size: .76rem;
	line-height: 1.55; white-space: pre; }
.cb-wg-controls { display: flex; align-items: center; gap: .5rem; flex-wrap: wrap; margin-top: .9rem; }
.cb-wg-controls-spacer { flex: 1 1 auto; }
.cb-wg-note { margin-top: .9rem; padding: .6rem .75rem; font-size: .8rem; line-height: 1.5;
	border: 1px solid rgba(245, 158, 11, .32); border-radius: var(--cb-r-md);
	background: var(--accent-surface); color: #fde68a; }
.cb-wg-peer-actions { display: flex; gap: .45rem; flex-wrap: wrap; margin-top: .7rem; }
.cb-wg-cfg-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr)); gap: .75rem; }
.cb-wg-pubkey { margin-top: .9rem; padding: .7rem .8rem; border: 1px solid var(--hairline);
	border-radius: var(--cb-r-md); background: var(--surface-sunken); }
.cb-wg-cfg-actions { display: flex; align-items: center; gap: .5rem; flex-wrap: wrap; margin-top: .9rem; }

/* ---- Reduced motion ---- */
@media (prefers-reduced-motion: reduce) {
	.cb-wrap *, .cb-wrap *::before, .cb-wrap *::after {
		animation-duration: .01ms !important;
		animation-iteration-count: 1 !important;
		transition-duration: .01ms !important;
	}
}

/* ---- Responsive ---- */
@media (max-width: 768px) {
	.lg-topbar { flex-direction: column; align-items: stretch; gap: .7rem; }
	.cb-tabs { width: 100%; flex-wrap: nowrap; }
	.cb-tab { flex: 0 0 auto; padding: .42rem .68rem; font-size: .8rem; }
	.lg-tr-controls { margin-left: 0; width: 100%; }
	.lg-seg { max-width: 100%; overflow-x: auto; scrollbar-width: none; }
	.lg-seg::-webkit-scrollbar { display: none; }
	.lg-range-pop { left: 0; right: auto; transform-origin: top left; }
	.lg-range-pop-grid { grid-template-columns: 1fr; }
	.cb-stats { grid-template-columns: repeat(2, 1fr); gap: .5rem; }
	.cb-stat { padding: .65rem .75rem; }
	.cb-stat .cb-n { font-size: 1.3rem; }
	.cb-dash-row { flex-direction: column; gap: .08rem; padding: .42rem 0; }
	.cb-dash-row .cb-k { min-width: 0; font-size: .76rem; }
	.cb-card-body { padding: .7rem .75rem; overflow-x: auto; -webkit-overflow-scrolling: touch; }
	.cb-table { font-size: .78rem; width: max-content; min-width: 100%; }
	.cb-table th, .cb-table td { padding: .42rem .5rem; white-space: nowrap; }
	.cb-flow-table th, .cb-flow-table td { white-space: nowrap; }
	.cb-log .cb-date, .cb-hide-sm, .cb-vendor { display: none !important; }
	.cb-log td:last-child { white-space: normal; min-width: 11rem; }
	#cb-pane-ips .cb-table td:nth-child(3) { white-space: normal; min-width: 9rem; }
	.cb-ipform input.cb-ip { flex: 1 1 100%; }
	.cb-fields { gap: .7rem; }
	.cb-actions { flex-wrap: wrap; gap: .4rem; margin-left: 0; }
	.cb-actions input[type=text] { flex: 1 1 100%; max-width: none !important; }
	.cb-actions .cb-btn { flex: 1 1 auto; }
	.cb-check { grid-template-columns: 1.2rem 1fr; gap: .15rem .5rem; }
	.cb-check .cb-val, .cb-check .cb-hint { grid-column: 2; word-break: break-word; }
}
@media (max-width: 640px) {
	.cb-wg-server-main { align-items: flex-start; flex-direction: column; }
	.cb-wg-result { grid-template-columns: 1fr; }
	.cb-wg-qr { margin-inline: auto; }
	.cb-wg-peer-ip { font-size: 1.1rem; }
	.cb-wg-controls .cb-btn, .cb-wg-peer-actions .cb-btn, .cb-wg-cfg-actions .cb-btn { flex: 1 1 auto; }
	.cb-wg-controls-spacer { display: none; }
	.cb-wg-controls .cb-switch { flex: 1 1 100%; margin-top: .2rem; }
}
`;


function fmtBytes(n) {
	if (!n) return '0';
	var u = [ 'B', 'KB', 'MB', 'GB', 'TB' ], i = 0;
	while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
	return (i === 0 ? n : n.toFixed(1)) + ' ' + u[i];
}

function fmtGeo(geo) {
	if (!geo) return '';
	var p = String(geo).split('|');
	var parts = [];
	var seen = {};
	for (var i = 0; i < 4; i++) {
		var v = (p[i] || '').trim();
		if (!v || v === '0' || v === 'Reserved' || v === 'reserved') continue;
		if (seen[v]) continue;
		seen[v] = 1;
		parts.push(v);
	}
	var cc = (p[4] || '').trim();
	if (cc && cc !== '0') parts.push(cc);
	return parts.join(' · ');
}

var IP_CATS = [
	{ key: '',         label: _('All'),           cls: 'cb-src-all' },
	{ key: 'feed',     label: _('Subscription'),  cls: 'cb-src-feed' },
	{ key: 'ssh',      label: _('SSH brute force'), cls: 'cb-src-auto' },
	{ key: 'web',      label: _('Web brute force'), cls: 'cb-src-web' },
	{ key: 'auto',     label: _('Automatic'),     cls: 'cb-src-auto' },
	{ key: 'manual',   label: _('Manual'),        cls: 'cb-src-manual' },
	{ key: 'schedule', label: _('Scheduled'),     cls: 'cb-src-sched' },
	{ key: 'panic',    label: _('Panic'),         cls: 'cb-src-panic' },
	{ key: 'import',   label: _('Imported'),      cls: 'cb-src-watchdog' },
	{ key: 'other',    label: _('Other'),         cls: 'cb-src-manual' }
];

// an app rendered as a coloured chip; the same name always gets the same hue.
// Clicking one filters the view: the others fade so the selection reads at a
// glance even in a dense list.
var APP_FILTER = null;
var APP_CHIP_CLICK = null;

// 统一的失败上报。空 catch 曾让两个 bug 潜伏数周:一次 RPC 失败被吞掉,
// 界面只是显示成"没有数据",看起来像后端坏了。
var _failCount = 0;
function fail(e) {
	_failCount++;
	try { console.warn('languard: request failed', e); } catch (_) {}
	var bar = document.getElementById('cb-status-strip');
	if (bar) {
		bar.hidden = false;
		bar.textContent = _failCount + ' ' + 'request(s) failed — see console';
	}
	return null;
}

// 视图持有自己的筛选状态,通过这里同步给 appChip;
// 直接跨模块给变量赋值在严格模式下会抛 ReferenceError。
function setAppFilter(name, onClick) {
	APP_FILTER = name || null;
	APP_CHIP_CLICK = onClick || null;
}

function appChip(name, text) {
	var h = appHue(name);
	var dim = APP_FILTER && APP_FILTER !== name;
	return E('span', {
		'class': 'cb-appchip',
		'title': name,
		'style': 'color:hsl(' + h + ',75%,72%);border-color:hsl(' + h + ',55%,45%);' +
			'background:hsl(' + h + ',50%,22%);cursor:pointer' +
			(dim ? ';opacity:.22;filter:grayscale(1)' : '')
		+ (APP_FILTER === name ? ';box-shadow:0 0 0 2px hsl(' + h + ',70%,55%)' : ''),
		'click': function (ev) {
			ev.stopPropagation();
			if (APP_CHIP_CLICK) APP_CHIP_CLICK(name);
		}
	}, text || name);
}

// a stable colour per app name, so the eye can follow one app down the list
function appHue(name) {
	var h = 0;
	for (var i = 0; i < name.length; i++)
		h = (h * 31 + name.charCodeAt(i)) % 360;
	return h;
}

function catMeta(key) {
	for (var i = 0; i < IP_CATS.length; i++)
		if (IP_CATS[i].key === key) return IP_CATS[i];
	return IP_CATS[IP_CATS.length - 1];
}

function typeLabel(t) {
	var m = {
		phone: _('phone'), tablet: _('tablet'), computer: _('computer'),
		tv: _('TV'), camera: _('camera'), speaker: _('speaker'),
		printer: _('printer'), console: _('console'), network: _('network gear'),
		server: _('server'), iot: _('smart device'), wearable: _('wearable'),
		apple: _('Apple device'), unknown: _('unknown')
	};
	return m[t] || _('unknown');
}

function fmtTime(ts) {
	if (!ts) return '';
	var d = new Date(ts * 1000);
	function p(x) { return (x < 10 ? '0' : '') + x; }
	return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) +
		' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

// LuCI 的模块必须是构造函数:裸对象会触发
// "factory yields invalid constructor"。
return baseclass.extend({
	STYLE: STYLE,
	callList: callList,
	callBlock: callBlock,
	callUnblock: callUnblock,
	callUnblockAll: callUnblockAll,
	callIpList: callIpList,
	callSync: callSync,
	callAppList: callAppList,
	callAppStats: callAppStats,
	callBlockAudit: callBlockAudit,
	callFix: callFix,
	callAppImport: callAppImport,
	callAppDel: callAppDel,
	callSigList: callSigList,
	callDomainHits: callDomainHits,
	callDomainLog: callDomainLog,
	callSigAdd: callSigAdd,
	callSigDel: callSigDel,
	callAppReset: callAppReset,
	callSampleStart: callSampleStart,
	callSampleStop: callSampleStop,
	callSampleResult: callSampleResult,
	callSampleSave: callSampleSave,
	callQosList: callQosList,
	callQosAdd: callQosAdd,
	callQosDel: callQosDel,
	callDevMerge: callDevMerge,
	callDevUnmerge: callDevUnmerge,
	callDomainList: callDomainList,
	callDomainAdd: callDomainAdd,
	callDomainDel: callDomainDel,
	callDomainToggle: callDomainToggle,
	callProxyList: callProxyList,
	callProxyAdd: callProxyAdd,
	callProxyDel: callProxyDel,
	callIpAdd: callIpAdd,
	callIpDel: callIpDel,
	callDashboard: callDashboard,
	callTrend: callTrend,
	callPanicState: callPanicState,
	callPanic: callPanic,
	callIpv6Get: callIpv6Get,
	callIpv6Set: callIpv6Set,
	callTrafficLive: callTrafficLive,
	callTrafficReset: callTrafficReset,
	callLimitList: callLimitList,
	callLimitSet: callLimitSet,
	callLimitDel: callLimitDel,
	callSysHealth: callSysHealth,
	callAlertCfgGet: callAlertCfgGet,
	callAlertCfgSet: callAlertCfgSet,
	callStunCheck: callStunCheck,
	callKnownAdd: callKnownAdd,
	callKnownList: callKnownList,
	callWlList: callWlList,
	callWlAdd: callWlAdd,
	callWlDel: callWlDel,
	callFeedList: callFeedList,
	callFeedAdd: callFeedAdd,
	callFeedSet: callFeedSet,
	callFeedDel: callFeedDel,
	callFeedRefresh: callFeedRefresh,
	callPortPresets: callPortPresets,
	callPortTemplate: callPortTemplate,
	callExport: callExport,
	callExportFile: callExportFile,
	callImportFile: callImportFile,
	callImport: callImport,
	callGroupList: callGroupList,
	callGroupAdd: callGroupAdd,
	callGroupDel: callGroupDel,
	callGroupSet: callGroupSet,
	callCurfew: callCurfew,
	callPortList: callPortList,
	callPortAdd: callPortAdd,
	callPortDel: callPortDel,
	callGameQosGet: callGameQosGet,
	callGameQosSet: callGameQosSet,
	callTagView: callTagView,
	callFlows: callFlows,
	callGroupFinals: callGroupFinals,
	callProbeUrl: callProbeUrl,
	callNotifyGet: callNotifyGet,
	callNotifyAdd: callNotifyAdd,
	callNotifyDel: callNotifyDel,
	callNotifyToggle: callNotifyToggle,
	callNotifyEvents: callNotifyEvents,
	callNotifyTest: callNotifyTest,
	callSchedList: callSchedList,
	callSchedAdd: callSchedAdd,
	callSchedDel: callSchedDel,
	callSchedToggle: callSchedToggle,
	callSelfCheck: callSelfCheck,
	callLogList: callLogList,
	callLogClear: callLogClear,
	callAutoGet: callAutoGet,
	callAutoSet: callAutoSet,
	callScan: callScan,
	callWgGet: callWgGet,
	callWgAdd: callWgAdd,
	callWgDel: callWgDel,
	callWgService: callWgService,
	callWgSet: callWgSet,
	callWgPeerIps: callWgPeerIps,
	callWgRename: callWgRename,
	callWgKeygen: callWgKeygen,
	callIpFlush: callIpFlush,
	callRename: callRename,
	fmtBytes: fmtBytes,
	fmtGeo: fmtGeo,
	setAppFilter: setAppFilter,
	fail: fail,
	appChip: appChip,
	appHue: appHue,
	catMeta: catMeta,
	typeLabel: typeLabel,
	fmtTime: fmtTime
});
