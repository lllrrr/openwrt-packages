'use strict';
'require view';
'require rpc';
'require uci';

var callStatus = rpc.declare({
	object: 'luci.statedata',
	method: 'status'
});

var callRealtime = rpc.declare({
	object: 'luci.statedata',
	method: 'realtime'
});

var callHistory = rpc.declare({
	object: 'luci.statedata',
	method: 'history',
	params: [ 'from', 'to', 'metrics', 'process', 'resolution', 'limit' ]
});

var callSettingsGet = rpc.declare({
	object: 'luci.statedata',
	method: 'settings_get'
});

var callSettingsSet = rpc.declare({
	object: 'luci.statedata',
	method: 'settings_set',
	params: [ 'config' ]
});

var callStart = rpc.declare({
	object: 'luci.statedata',
	method: 'start'
});

var callStop = rpc.declare({
	object: 'luci.statedata',
	method: 'stop'
});

var callClear = rpc.declare({
	object: 'luci.statedata',
	method: 'clear'
});

var callSessionAccess = rpc.declare({
	object: 'session',
	method: 'access',
	params: [ 'scope', 'object', 'function' ],
	expect: { access: false }
});

var state = {
	root: null,
	activeTab: 'realtime',
	refs: {},
	ring: { ts: [], cpu: [], mem: [] },
	charts: {},
	liveProcesses: [],
	lastLive: null,
	realtimeInterval: 2,
	pollTimer: null,
	inflight: false,
	failures: 0,
	canWrite: true,
	serviceBusy: false,
	serviceAlive: null,
	topCpu: 10,
	topMem: 10,
	mountCount: 1,
	settingsLoaded: false,
	settingsLoading: false,
	dataInited: false,
	queryBusy: false,
};

var COLORS = [ '#2b7de9', '#e8590c', '#2f9e44', '#9c36b5', '#c92a2a', '#0c8599',
	'#f08c00', '#5f3dc4', '#495057', '#a61e4d' ];

function resource(path) {
	if (typeof L !== 'undefined' && L && typeof L.resource === 'function')
		return L.resource(path);
	return '/luci-static/resources/' + path;
}

function load_uplot() {
	if (typeof uPlot !== 'undefined')
		return Promise.resolve();

	return new Promise(function(resolve) {
		var script = document.createElement('script');
		script.src = resource('statedata/uplot.min.js');
		script.async = true;
		script.onload = function() { resolve(); };
		script.onerror = function() { resolve(); };
		document.head.appendChild(script);
	});
}

function pad2(n) {
	return n < 10 ? '0' + n : '' + n;
}

function fmt_ts(ts) {
	var d;

	if (!ts)
		return _('N/A');

	d = new Date(ts * 1000);
	if (isNaN(d.getTime()))
		return _('N/A');

	return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
		' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
}

function fmt_axis_time(ts, span) {
	var d = new Date(ts * 1000);
	var hm;

	if (isNaN(d.getTime()))
		return '';
	hm = pad2(d.getHours()) + ':' + pad2(d.getMinutes());

	if (span > 86400 * 2)
		return (d.getMonth() + 1) + '-' + pad2(d.getDate());
	if (span > 86400)
		return (d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + hm;
	return hm;
}

function fmt_uptime(seconds) {
	var n = Number(seconds);

	if (!isFinite(n) || n < 0)
		return '—';

	var d = Math.floor(n / 86400);
	var h = Math.floor((n % 86400) / 3600);
	var m = Math.floor((n % 3600) / 60);

	if (d > 0)
		return d + ' ' + _('d') + ' ' + h + ' ' + _('h');
	if (h > 0)
		return h + ' ' + _('h') + ' ' + m + ' ' + _('min');
	return m + ' ' + _('min');
}

function api_error_text(err) {
	var code = err && err.code ? '' + err.code : '';
	var msg = err && err.message ? '' + err.message : '';
	var details = err && err.details;
	var db_errors = {
		'failed to query history': _('Failed to query history'),
		'failed to query CPU history': _('Failed to query CPU history'),
		'failed to query memory history': _('Failed to query memory history'),
		'failed to query disk history': _('Failed to query disk history'),
		'failed to query process history': _('Failed to query process history'),
		'failed to save UCI configuration': _('Failed to save configuration'),
		'failed to read database': _('Failed to read database'),
		'failed to clear history': _('Failed to clear history')
	};

	if (code === 'E_NO_DATA')
		return _('Collector has not produced a sample yet');

	if (code === 'E_DB')
		return db_errors[msg] || _('Database operation failed');

	if (code === 'E_INTERNAL') {
		if (msg === 'failed to start collector')
			return _('Failed to start collector');
		if (msg === 'failed to stop collector')
			return _('Failed to stop collector');
		return _('Request failed');
	}

	if (code === 'E_PARAM') {
		if (msg === 'invalid metrics')
			return _('Invalid metrics');
		if (msg === 'invalid mounts')
			return _('Invalid mount points');
		if (msg === 'invalid process filter')
			return _('Invalid process filter');
		if (msg === 'from/to must be valid epoch seconds and from < to')
			return _('Invalid time range: start time must be before end time');
		if (msg === 'time span exceeds 366 days')
			return _('Time range cannot exceed 366 days');
		if (msg === 'invalid resolution')
			return _('Invalid resolution');
		if (msg === 'raw resolution is limited to 6 hours')
			return _('Raw resolution is limited to 6 hours');
		if (msg === '5m resolution is limited to 2 days')
			return _('5-minute resolution is limited to 2 days');
		if (msg === 'config object required')
			return _('Configuration object is missing');
		if (msg === 'max_db_mb is smaller than the current database size')
			return _('Database limit cannot be smaller than the current database size');
		if (msg.indexOf(' out of range') >= 0) {
			if (details && details.min != null && details.max != null)
				return _('Parameter out of range') + ' (' + details.min + '–' + details.max + ')';
			return _('Parameter out of range');
		}
		return _('Invalid parameter');
	}

	return msg || code || _('Request failed');
}

function warning_text(warning) {
	if (warning === 'E_ROOT_FREE_SPACE')
		return _('Root free space is less than twice the database limit');
	return '' + warning;
}

function fmt_input(ts) {
	var d = new Date(ts * 1000);

	return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
		'T' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}

function parse_input(value) {
	var t = new Date(value).getTime();

	return isNaN(t) ? 0 : Math.floor(t / 1000);
}

function fmt_kb(kb) {
	var n = Number(kb) || 0;

	if (n >= 1024 * 1024)
		return (n / 1024 / 1024).toFixed(1) + ' GB';
	if (n >= 1024)
		return (n / 1024).toFixed(1) + ' MB';
	return Math.round(n) + ' KB';
}

function fmt_bytes(bytes) {
	var n = Number(bytes) || 0;

	if (n >= 1024 * 1024 * 1024)
		return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
	if (n >= 1024 * 1024)
		return (n / 1024 / 1024).toFixed(2) + ' MB';
	if (n >= 1024)
		return (n / 1024).toFixed(1) + ' KB';
	return n + ' B';
}

function fmt_pct(value) {
	var n = Number(value);

	if (!isFinite(n))
		return '—';
	return (n >= 10 ? n.toFixed(1) : n.toFixed(2)) + '%';
}

function get_opt(name, fallback) {
	var value = null;

	try {
		value = uci.get('statedata', 'main', name);
	}
	catch (e) {
		return fallback;
	}

	if (value === null || value === undefined || value === '')
		return fallback;

	if (Array.isArray(value))
		return value.join(', ');

	return '' + value;
}

function get_tab() {
	var name = (window.location.hash || '').replace(/^#/, '');

	if (name !== 'realtime' && name !== 'settings' && name !== 'data')
		name = 'realtime';

	return name;
}

function tab_button(name, label) {
	return E('button', {
		'type': 'button',
		'id': 'sd-tab-' + name,
		'class': 'sd-tab',
		'role': 'tab',
		'data-tab': name,
		'aria-selected': 'false',
		'aria-controls': 'sd-pane-' + name,
		'tabindex': '-1',
		'click': function(ev) {
			var target = '#' + name;

			ev.preventDefault();
			if (window.location.hash === target)
				activate(state.root, name);
			else
				window.location.hash = target;
		},
		'keydown': function(ev) {
			var tabs = state.root ? state.root.querySelectorAll('.sd-tab') : [];
			var idx = Array.prototype.indexOf.call(tabs, ev.currentTarget);
			var next = -1;

			if (ev.key === 'ArrowRight')
				next = (idx + 1) % tabs.length;
			else if (ev.key === 'ArrowLeft')
				next = (idx - 1 + tabs.length) % tabs.length;
			else if (ev.key === 'Home')
				next = 0;
			else if (ev.key === 'End')
				next = tabs.length - 1;
			else
				return;

			ev.preventDefault();
			if (tabs[next]) {
				tabs[next].focus();
				tabs[next].click();
			}
		}
	}, label);
}

function card(title, children, cls) {
	return E('div', { 'class': 'sd-card' + (cls ? ' ' + cls : '') }, [
		title ? E('h3', { 'class': 'sd-panel-title' }, title) : null
	].concat(children || []));
}

function row(label, value) {
	return E('div', { 'class': 'sd-row' }, [
		E('span', { 'class': 'sd-row-label' }, label),
		E('span', { 'class': 'sd-row-value' }, value)
	]);
}

function kpi(title, value, hint) {
	return E('div', { 'class': 'sd-card sd-kpi' }, [
		E('div', { 'class': 'sd-kpi-title' }, title),
		E('div', { 'class': 'sd-kpi-value' }, value),
		E('div', { 'class': 'sd-kpi-hint sd-muted' }, hint)
	]);
}

function chart_box(id, title) {
	return E('div', { 'class': 'sd-card sd-chart-card' }, [
		E('div', { 'class': 'sd-chart-head' }, [
			E('h3', { 'class': 'sd-panel-title' }, title),
			E('span', { 'class': 'sd-chart-note sd-muted' }, '')
		]),
		E('div', { 'id': id, 'class': 'sd-chart' })
	]);
}

function style_node() {
	return E('style', { 'type': 'text/css' }, [
		'.sd-app{max-width:1180px;--sd-accent:#2b7de9;--sd-ok:#2f9e44;--sd-warn:#d68910;--sd-bad:#c92a2a}',
		'.sd-app>h2{display:flex;align-items:center;gap:10px;margin:0 0 4px 0;padding:0;border:0;font-size:24px;font-weight:600;letter-spacing:-.02em;line-height:1.25}',
		'.sd-app>h2::before{content:"";width:5px;height:24px;border-radius:3px;background:linear-gradient(180deg,#2b7de9,#6aa8ff);flex:none}',
		'.sd-lead{opacity:.68;margin:0 0 18px 0;font-size:13px;line-height:1.6;max-width:780px}',
		'.sd-statusbar{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:10px 18px;align-items:center;padding:14px 16px;border:1px solid rgba(127,127,127,.22);border-radius:12px;background:linear-gradient(135deg,rgba(43,125,233,.06),rgba(127,127,127,.045) 55%,rgba(127,127,127,.02));margin-bottom:18px}',
		'.sd-status-main{grid-column:1;grid-row:1;display:flex;align-items:center;gap:9px;min-width:0;font-size:14px}',
		'.sd-dot{width:9px;height:9px;border-radius:50%;display:inline-block;background:#8a8a8a;box-shadow:0 0 0 3px rgba(127,127,127,.15);flex:none}',
		'.sd-dot.ok{background:var(--sd-ok);box-shadow:0 0 0 3px rgba(47,158,68,.18)}',
		'.sd-dot.warn{background:var(--sd-warn);box-shadow:0 0 0 3px rgba(214,137,16,.18)}',
		'.sd-dot.bad{background:var(--sd-bad);box-shadow:0 0 0 3px rgba(201,42,42,.18)}',
		'.sd-status-meta{grid-column:1/-1;grid-row:2;display:flex;flex-wrap:wrap;gap:6px;font-size:12px}',
		'.sd-status-meta>span{display:inline-flex;align-items:center;min-width:0;max-width:100%;padding:3px 9px;border:1px solid rgba(127,127,127,.16);border-radius:999px;background:rgba(127,127,127,.045);line-height:1.5;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
		'.sd-service-actions{grid-column:2;grid-row:1;display:flex;flex-wrap:wrap;align-items:center;gap:8px;justify-self:end}',
		'.sd-service-msg{grid-column:1/-1;grid-row:3;font-size:12px;max-width:none}',
		'.sd-service-msg:empty{display:none}',
		'.sd-service-msg.ok{color:var(--sd-ok)}',
		'.sd-service-msg.bad{color:var(--sd-bad)}',
		'.sd-tabs{display:flex;gap:4px;border-bottom:1px solid rgba(127,127,127,.2);margin-bottom:20px;overflow-x:auto;scrollbar-width:thin}',
		'.sd-tab{appearance:none;border:0;background:transparent;color:inherit;font:inherit;padding:9px 16px;cursor:pointer;border-bottom:2px solid transparent;border-radius:8px 8px 0 0;opacity:.62;white-space:nowrap;font-weight:500;transition:background .15s,opacity .15s}',
		'.sd-tab:hover{opacity:1;background:rgba(127,127,127,.06)}',
		'.sd-tab-active{opacity:1;border-bottom-color:var(--sd-accent);font-weight:600;background:linear-gradient(180deg,rgba(43,125,233,.08),rgba(43,125,233,0))}',
		'.sd-tab:focus{outline:2px solid var(--sd-accent);outline-offset:-2px}',
		'.sd-pane{display:none}',
		'.sd-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:14px;margin-bottom:16px}',
		'.sd-card{border:1px solid rgba(127,127,127,.2);border-radius:12px;padding:16px;background:linear-gradient(180deg,rgba(127,127,127,.055),rgba(127,127,127,.02));min-width:0;box-shadow:0 1px 2px rgba(0,0,0,.03)}',
		'.sd-kpi{position:relative;overflow:hidden;padding:16px 18px}',
		'.sd-kpi::before{content:"";position:absolute;left:0;top:0;bottom:0;width:3px;background:var(--sd-accent);opacity:.9}',
		'.sd-kpi-cpu{--sd-accent:#2b7de9}',
		'.sd-kpi-mem{--sd-accent:#2f9e44}',
		'.sd-kpi-disk{--sd-accent:#d68910}',
		'.sd-kpi-title{font-size:12px;font-weight:600;letter-spacing:.05em;text-transform:uppercase;opacity:.66;margin-bottom:6px}',
		'.sd-kpi-value{font-size:34px;line-height:1.12;font-weight:600;letter-spacing:-.02em;font-variant-numeric:tabular-nums}',
		'.sd-kpi-io{display:flex;flex-direction:column;gap:3px;margin:1px 0;font-size:21px;line-height:1.35;font-weight:600;font-variant-numeric:tabular-nums}',
		'.sd-kpi-io-row{display:flex;align-items:baseline;gap:8px;white-space:nowrap}',
		'.sd-kpi-io-label{font-size:11px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;opacity:.62;min-width:38px}',
		'.sd-kpi-hint{font-size:12px;margin-top:7px;line-height:1.45}',
		'.sd-muted{opacity:.62}',
		'.sd-panel-title{font-size:15px;font-weight:600;letter-spacing:.01em;line-height:1.35;margin:0 0 12px 0}',
		'.sd-rows{display:grid;grid-template-columns:minmax(130px,1fr) minmax(120px,2fr);gap:0}',
		'.sd-row{display:contents}',
		'.sd-row-label,.sd-row-value{padding:8px 0;border-bottom:1px solid rgba(127,127,127,.14)}',
		'.sd-row-label{opacity:.68;padding-right:16px;font-size:13px}',
		'.sd-row-value{font-variant-numeric:tabular-nums;overflow-wrap:anywhere;font-size:13px}',
		'.sd-settings-meta{margin-top:18px;padding:2px 14px;border:1px solid rgba(127,127,127,.16);border-radius:10px;background:rgba(127,127,127,.025)}',
		'.sd-settings-meta .sd-row:last-child .sd-row-label,.sd-settings-meta .sd-row:last-child .sd-row-value{border-bottom:0}',
		'.sd-note{font-size:12px;line-height:1.6;border-left:3px solid var(--sd-accent);padding:9px 12px;background:rgba(43,125,233,.07);border-radius:0 8px 8px 0;margin-top:14px}',
		'.sd-actions{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:12px}',
		'.sd-btn{appearance:none;font:inherit;padding:7px 14px;border:1px solid rgba(127,127,127,.3);border-radius:8px;background:rgba(127,127,127,.06);color:inherit;cursor:pointer;font-weight:500;line-height:1.4;transition:background .15s,border-color .15s}',
		'.sd-btn:hover{background:rgba(127,127,127,.12);border-color:rgba(127,127,127,.45)}',
		'.sd-btn:focus{outline:2px solid var(--sd-accent);outline-offset:2px}',
		'.sd-btn:disabled{opacity:.45;cursor:not-allowed}',
		'.sd-btn-primary{border-color:rgba(43,125,233,.5);color:inherit;background:rgba(43,125,233,.12);font-weight:600}',
		'.sd-btn-primary:hover{background:rgba(43,125,233,.18);border-color:rgba(43,125,233,.68)}',
		'.sd-btn-danger{border-color:rgba(201,42,42,.48);color:inherit;background:rgba(201,42,42,.08);font-weight:600}',
		'.sd-btn-danger:hover{background:rgba(201,42,42,.14);border-color:rgba(201,42,42,.62)}',
		'.sd-form{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:12px 18px}',
		'.sd-field{display:flex;flex-direction:column;gap:5px;min-width:0}',
		'.sd-field label{font-size:12px;font-weight:600;letter-spacing:.02em;opacity:.68}',
		'.sd-field input[type=number],.sd-field input[type=text],.sd-field input[type=datetime-local],.sd-field select{font:inherit;padding:7px 10px;border:1px solid rgba(127,127,127,.28);border-radius:8px;background:var(--background-color-high,rgba(255,255,255,.6));color:inherit;min-width:0}',
		'.sd-field input:hover,.sd-field select:hover{border-color:rgba(127,127,127,.44)}',
		'.sd-field input:focus,.sd-field select:focus{outline:none;border-color:var(--sd-accent);box-shadow:0 0 0 3px rgba(43,125,233,.15)}',
		'.sd-check{display:flex;align-items:center;gap:8px;font-size:13px;padding-top:22px}',
		'.sd-check input{accent-color:var(--sd-accent)}',
		'.sd-msg{font-size:13px;line-height:1.5;min-height:20px;margin-top:10px}',
		'.sd-msg.ok{color:var(--sd-ok)}',
		'.sd-msg.bad{color:var(--sd-bad)}',
		'.sd-msg.warn{color:#e8590c}',
		'.sd-chart-card{margin-bottom:16px;padding:16px 16px 12px}',
		'.sd-chart-head{display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:4px}',
		'.sd-chart-head .sd-panel-title{margin:0}',
		'.sd-chart-note{font-size:12px;opacity:.62}',
		'.sd-chart{width:100%;min-height:230px;overflow:visible;position:relative}',
		'#sd-chart-rt-cpu .u-legend .u-series:not(:first-child) .u-marker,#sd-chart-rt-mem .u-legend .u-series:not(:first-child) .u-marker{visibility:hidden}',
		'.uplot .u-legend,.uplot .u-legend tbody,.uplot .u-legend tr,.uplot .u-legend th,.uplot .u-legend td{background:transparent !important}',
		'.sd-chart-tip{position:absolute;z-index:6;pointer-events:none;display:none;min-width:150px;max-width:300px;padding:9px 11px;border-radius:8px;background:rgba(20,24,30,.95);color:#fff;font-size:12px;line-height:1.5;box-shadow:0 6px 22px rgba(0,0,0,.32)}',
		'.sd-tip-time{font-weight:600;margin-bottom:4px;white-space:nowrap}',
		'.sd-tip-row{display:flex;gap:12px;justify-content:space-between;white-space:nowrap}',
		'.sd-tip-key{overflow:hidden;text-overflow:ellipsis;max-width:190px}',
		'.sd-tip-val{font-variant-numeric:tabular-nums}',
		'.sd-tip-more{opacity:.7}',
		'.sd-panel-head{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:12px}',
		'.sd-panel-head .sd-panel-title{margin:0}',
		'.sd-count{font-size:12px;font-variant-numeric:tabular-nums;background:rgba(127,127,127,.08);border:1px solid rgba(127,127,127,.16);border-radius:999px;padding:5px 10px;white-space:nowrap;opacity:.78}',
		'.sd-table-wrap{overflow:auto;max-height:460px;border:1px solid rgba(127,127,127,.16);border-radius:10px;background:var(--background-color-high,rgba(255,255,255,.02))}',
		'.sd-table{width:100%;border-collapse:collapse;font-size:13px;min-width:780px}',
		'.sd-table th,.sd-table td{text-align:left;padding:9px 12px;border-bottom:1px solid rgba(127,127,127,.12);vertical-align:middle}',
		'.sd-table th{position:sticky;top:0;background:var(--background-color-high,#fff);font-size:11px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;z-index:1;box-shadow:inset 0 -1px 0 rgba(127,127,127,.18)}',
		'.sd-table th.sd-num,.sd-table td.sd-num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}',
		'.sd-table th.sd-center,.sd-table td.sd-center{text-align:center}',
		'.sd-table tbody tr:nth-child(odd){background:transparent}',
		'.sd-table tbody tr:nth-child(even){background:rgba(127,127,127,.035)}',
		'.sd-table tbody tr:hover{background:rgba(43,125,233,.075)}',
		'.sd-table tbody td{background:transparent}',
		'.sd-table tbody tr:last-child td{border-bottom:0}',
		'.sd-table td.sd-pid{font-size:12px;opacity:.6}',
		'.sd-table td.sd-name{font-weight:600;white-space:nowrap}',
		'.sd-table td.sd-cpu{font-weight:600;color:var(--sd-accent)}',
		'.sd-table td.sd-cmd{max-width:420px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;opacity:.62;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px}',
		'.sd-metric{display:inline-flex;align-items:center;justify-content:center;min-width:78px;padding:2px 10px;border:1px solid rgba(43,125,233,.2);border-radius:999px;background:rgba(43,125,233,.09);font-size:12px;font-weight:600;font-variant-numeric:tabular-nums;line-height:18px;white-space:nowrap}',
		'.sd-metric-mem{border-color:rgba(32,150,120,.22);background:rgba(32,150,120,.1)}',
		'.sd-state{display:inline-flex;align-items:center;gap:5px;padding:1px 7px;border-radius:999px;border:1px solid rgba(127,127,127,.24);font-size:11px;font-weight:600;line-height:18px;text-align:center;background:rgba(127,127,127,.08)}',
		'.sd-state::before{content:"";width:5px;height:5px;border-radius:50%;background:currentColor;opacity:.85}',
		'.sd-state-run{color:#2f9e44;background:rgba(47,158,68,.12);border-color:rgba(47,158,68,.3)}',
		'.sd-state-sleep{color:inherit;opacity:.72;background:rgba(127,127,127,.1);border-color:rgba(127,127,127,.24)}',
		'.sd-state-wait{color:#d68910;background:rgba(214,137,16,.12);border-color:rgba(214,137,16,.3)}',
		'.sd-state-dead{color:#c92a2a;background:rgba(201,42,42,.12);border-color:rgba(201,42,42,.3)}',
		'.sd-state-stop{color:#e8590c;background:rgba(232,89,12,.12);border-color:rgba(232,89,12,.3)}',
		'.sd-state-idle{color:inherit;opacity:.62;background:rgba(127,127,127,.1);border-color:rgba(127,127,127,.24)}',
		'.sd-badge{display:inline-block;border:1px solid rgba(127,127,127,.4);border-radius:999px;padding:1px 8px;font-size:12px}',
		'.sd-toolbar{display:flex;flex-wrap:wrap;gap:10px 12px;align-items:flex-end;margin-bottom:14px;padding:12px;border:1px solid rgba(127,127,127,.16);border-radius:10px;background:rgba(127,127,127,.03)}',
		'.sd-toolbar .sd-field{min-width:150px}',
		'.sd-toolbar .sd-field.sd-wide{min-width:220px;flex:1 1 220px}',
		'.sd-toolbar .sd-field label{font-size:12px;font-weight:600;letter-spacing:.02em;opacity:.68}',
		'.sd-toolbar .sd-field input[type=text],.sd-toolbar .sd-field select{padding:7px 10px;border-radius:8px;background:var(--background-color-high,rgba(255,255,255,.72))}',
		'.sd-chart-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:16px;margin-bottom:18px}',
		'.sd-chart-grid .sd-chart-card{margin-bottom:0}',
		'.sd-quick{gap:6px;margin:0 0 12px 0}',
		'.sd-quick .sd-muted{font-size:12px;font-weight:600;letter-spacing:.02em;margin-right:4px}',
		'.sd-quick .sd-btn{padding:4px 10px;font-size:12px;border-radius:999px;background:transparent;border-color:rgba(127,127,127,.24)}',
		'.sd-quick .sd-btn:hover{background:rgba(43,125,233,.08);border-color:rgba(43,125,233,.35)}',
		'.sd-actions .sd-check{padding:4px 10px;border:1px solid rgba(127,127,127,.2);border-radius:999px;background:rgba(127,127,127,.04);font-size:12px;gap:6px}',
		'.sd-actions .sd-check:hover{background:rgba(43,125,233,.07);border-color:rgba(43,125,233,.28)}',
		'.sd-actions .sd-check input{accent-color:var(--sd-accent);margin:0}',
		'.sd-query-actions .sd-btn-primary{margin-left:auto}',
		'.sd-hidden{display:none !important}',
		'.sd-modal-overlay{position:fixed;inset:0;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;z-index:10000;padding:16px}',
		'.sd-modal{background:var(--background-color-high,#fff);color:inherit;border:1px solid rgba(127,127,127,.2);border-radius:12px;padding:22px;max-width:460px;width:100%;box-shadow:0 18px 50px rgba(0,0,0,.35)}',
		'.sd-modal h3{margin:0 0 8px;font-size:17px}',
		'@media(max-width:600px){.sd-app>h2{font-size:21px}.sd-app>h2::before{height:21px}.sd-kpi{padding:14px 16px}.sd-kpi-value{font-size:26px}.sd-kpi-io{font-size:18px}.sd-tab{padding:8px 13px}.sd-card{padding:14px}.sd-chart-card{padding:14px 14px 10px}.sd-statusbar{grid-template-columns:1fr}.sd-status-main,.sd-status-meta,.sd-service-msg,.sd-service-actions{grid-column:1;grid-row:auto}.sd-service-actions{justify-self:start}.sd-query-actions .sd-btn-primary{margin-left:0}.sd-chart{min-height:190px}}',
		'@media(prefers-reduced-motion:reduce){.sd-btn,.sd-tab{transition:none}}'
	].join('\n'));
}

function activate(root, name) {
	var buttons, panes, i;

	if (!root)
		return;

	buttons = root.querySelectorAll('.sd-tab');
	for (i = 0; i < buttons.length; i++) {
		if (buttons[i].getAttribute('data-tab') === name) {
			buttons[i].setAttribute('aria-selected', 'true');
			buttons[i].setAttribute('tabindex', '0');
			buttons[i].className = 'sd-tab sd-tab-active';
		}
		else {
			buttons[i].setAttribute('aria-selected', 'false');
			buttons[i].setAttribute('tabindex', '-1');
			buttons[i].className = 'sd-tab';
		}
	}

	panes = root.querySelectorAll('.sd-pane');
	for (i = 0; i < panes.length; i++)
		panes[i].style.display = panes[i].id === 'sd-pane-' + name ? 'block' : 'none';

	state.activeTab = name;

	window.setTimeout(function() {
		resize_charts();
		if (name === 'settings' && !state.settingsLoaded && !state.settingsLoading)
			load_settings();
		if (name === 'data' && !state.dataInited) {
			state.dataInited = true;
			init_data_defaults();
			if (!state.settingsLoaded && !state.settingsLoading)
				load_settings();
			run_query();
		}
	}, 30);
}

function on_hash_change() {
	activate(state.root, get_tab());
}

window.addEventListener('hashchange', on_hash_change);

function destroy_chart(key) {
	if (state.charts[key]) {
		try {
			state.charts[key].destroy();
		}
		catch (e) {
		}
		state.charts[key] = null;
	}
}

function chart_tip_value(value, series) {
	var n = Number(value);
	var label = series && series.label ? series.label : '';

	if (!isFinite(n))
		return '—';

	if (series && series.unit === '%' || /%/.test(label))
		return fmt_pct(n);

	if (series && series.unit === 'kb' || /(KB|RSS)/.test(label))
		return fmt_kb(n);

	return String(n);
}

function chart_series_label(label) {
	switch (label) {
	case 'Used KB':
		return _('Used KB');
	case 'Available KB':
		return _('Available KB');
	case 'Used %':
		return _('Used %');
	case 'Usage':
		return _('Usage');
	}

	return label;
}

function update_chart_tip(u, tip) {
	var idx = u.cursor ? u.cursor.idx : null;
	var i, row;

	if (idx == null || !u.data || !u.data[0] || u.data[0][idx] == null) {
		tip.style.display = 'none';
		return;
	}

	while (tip.firstChild)
		tip.removeChild(tip.firstChild);

	tip.appendChild(E('div', { 'class': 'sd-tip-time' }, fmt_ts(u.data[0][idx])));

	var items = [];
	for (i = 1; i < u.series.length; i++) {
		var s = u.series[i];
		var v = u.data[i] ? u.data[i][idx] : null;

		if (!s || s.show === false || v == null)
			continue;

		items.push({ series: s, value: v });
	}

	items.sort(function(a, b) {
		var av = Number(a.value);
		var bv = Number(b.value);

		if (!isFinite(av))
			av = -Infinity;
		if (!isFinite(bv))
			bv = -Infinity;

		return bv - av;
	});

	var shown = 0;
	for (i = 0; i < items.length; i++) {
		if (shown >= 12) {
			tip.appendChild(E('div', { 'class': 'sd-tip-more' }, '…'));
			break;
		}

		s = items[i].series;
		row = E('div', { 'class': 'sd-tip-row' }, [
			E('span', { 'class': 'sd-tip-key', 'style': 'color:' + (s.stroke || '#aaa') }, s.label || ''),
			E('span', { 'class': 'sd-tip-val' }, chart_tip_value(items[i].value, s))
		]);
		tip.appendChild(row);
		shown++;
	}

	var width = tip.offsetWidth || 180;
	var left = (u.bbox ? u.bbox.left : 0) + (u.cursor.left || 0) + 14;
	if (left + width > u.width - 4)
		left = Math.max(4, left - width - 28);

	tip.style.display = shown ? 'block' : 'none';
	if (!shown)
		return;

	width = tip.offsetWidth || width;
	left = (u.bbox ? u.bbox.left : 0) + (u.cursor.left || 0) + 14;
	if (left + width > u.width - 4)
		left = Math.max(4, left - width - 28);

	tip.style.left = left + 'px';
	tip.style.top = '8px';
	tip.style.display = 'block';
}

function make_chart(key, el, series, data, height) {
	if (!el)
		return null;

	destroy_chart(key);

	if (typeof uPlot === 'undefined') {
		el.textContent = _('Chart component not loaded; refresh the page and try again.');
		return null;
	}

	var width = el.clientWidth || 640;

	if (width < 260)
		width = 640;

	var tip = el.querySelector('.sd-chart-tip');
	if (!tip) {
		tip = E('div', { 'class': 'sd-chart-tip' });
		el.appendChild(tip);
	}

	if (!el._sdTipLeave) {
		el._sdTipLeave = true;
		el.addEventListener('mouseleave', function() {
			var t = el.querySelector('.sd-chart-tip');
			if (t)
				t.style.display = 'none';
		});
	}

	var kb_axis = !!(series.length && /(KB|RSS)/.test(series[0].label || ''));
	var y_axis = {
		stroke: '#888',
		grid: { stroke: 'rgba(127,127,127,.16)' },
		ticks: { stroke: 'rgba(127,127,127,.28)' },
		size: kb_axis ? 72 : 54
	};

	if (kb_axis)
		y_axis.values = function(u, vals) { return vals.map(fmt_kb); };

	var opts = {
		width: width,
		height: height || 220,
		scales: { x: { time: true } },
		axes: [
			{
				stroke: '#888',
				grid: { stroke: 'rgba(127,127,127,.16)' },
				ticks: { stroke: 'rgba(127,127,127,.28)' },
				values: function(u, vals) {
					var span = Math.abs((u.scales.x.max || 0) - (u.scales.x.min || 0));

					return vals.map(function(v) { return fmt_axis_time(v, span); });
				}
			},
			y_axis
		],
		legend: { show: true, live: true },
		cursor: { drag: { x: true, y: false } },
		plugins: [ {
			hooks: {
				setCursor: function(u) {
					window.requestAnimationFrame(function() {
						update_chart_tip(u, tip);
					});
				}
			}
		} ],
		series: [ { label: _('Time'), value: function(u, v, sidx, idx) { var t = u.data[0] ? u.data[0][idx] : null; return t == null ? '—' : fmt_ts(t); } } ].concat(series)
	};

	try {
		state.charts[key] = new uPlot(opts, data, el);
	}
	catch (e) {
		el.textContent = _('Chart initialization failed.');
		return null;
	}

	return state.charts[key];
}

function resize_charts() {
	var name, chart, el;

	for (name in state.charts) {
		chart = state.charts[name];
		if (!chart || !chart.root)
			continue;
		el = chart.root;
		if (el.clientWidth > 0) {
			try {
				chart.setSize({ width: el.clientWidth, height: chart.height });
			}
			catch (e) {
			}
		}
	}
}

window.addEventListener('resize', function() {
	window.setTimeout(resize_charts, 80);
});

function set_live_message(text, isError) {
	if (!state.refs.realtime_msg)
		return;
	state.refs.realtime_msg.className = 'sd-msg' + (text && isError ? ' bad' : '');
	state.refs.realtime_msg.textContent = text || '';
}

function show_realtime_retry(show) {
	if (state.refs.realtime_retry) {
		if (show)
			state.refs.realtime_retry.classList.remove('sd-hidden');
		else
			state.refs.realtime_retry.classList.add('sd-hidden');
	}
	if (state.refs.realtime_notice)
		state.refs.realtime_notice.classList.toggle('sd-hidden', !show);
}

function schedule_poll(delay) {
	if (state.pollTimer) {
		window.clearTimeout(state.pollTimer);
		state.pollTimer = null;
	}

	state.pollTimer = window.setTimeout(poll_realtime, delay);
}

function retry_live() {
	if (state.inflight)
		return;
	state.failures = 0;
	schedule_poll(0);
}

function set_service_message(text, isError) {
	if (!state.refs.service_msg)
		return;
	state.refs.service_msg.className = 'sd-service-msg' + (text ? (isError ? ' bad' : ' ok') : '');
	state.refs.service_msg.textContent = text || '';
}

function update_service_buttons() {
	var known = state.serviceAlive !== null;
	var base = !state.canWrite || state.serviceBusy || !known;

	if (state.refs.start_btn)
		state.refs.start_btn.disabled = base || state.serviceAlive === true;
	if (state.refs.stop_btn)
		state.refs.stop_btn.disabled = base || state.serviceAlive !== true;
}

function service_action(action) {
	var start = action === 'start';

	if (!state.canWrite || state.serviceBusy)
		return;

	state.serviceBusy = true;
	set_service_message(start ? _('Starting collector…') : _('Stopping collector…'), false);
	update_service_buttons();

	(start ? callStart() : callStop()).then(function(res) {
		state.serviceBusy = false;

		if (!res || res.error) {
			set_service_message((start ? _('Start failed: ') : _('Stop failed: ')) +
				(res && res.error ? api_error_text(res.error) : 'E_INTERNAL'), true);
			update_service_buttons();
			return;
		}

		if (state.refs.set_enabled)
			state.refs.set_enabled.checked = start;

		state.serviceAlive = start;
		set_service_message(start ? _('Collector started.') : _('Collector stopped.'), false);
		update_service_buttons();

		window.setTimeout(function() {
			update_status();
			if (!state.inflight)
				poll_realtime();
		}, 800);
	}, function() {
		state.serviceBusy = false;
		set_service_message((start ? _('Start failed: ') : _('Stop failed: ')) + 'E_INTERNAL', true);
		update_service_buttons();
	});
}

function poll_realtime() {
	if (document.hidden) {
		schedule_poll(state.realtimeInterval * 1000);
		return;
	}

	if (state.inflight)
		return;

	state.inflight = true;
	callRealtime().then(function(res) {
		state.inflight = false;

		if (!res || res.error || res.ts == null) {
			var noData = res && res.error && res.error.code === 'E_NO_DATA';

			state.failures++;
			set_live_message(noData
				? _('No live sample yet; the collector may not be running.')
				: _('Unable to fetch realtime data, retrying…'), true);
			show_realtime_retry(true);
			update_status();
			schedule_poll(Math.min(30000, state.realtimeInterval * 1000 * Math.pow(2, Math.min(state.failures, 4))));
			return;
		}

		state.failures = 0;
		apply_live(res);
		schedule_poll(state.realtimeInterval * 1000);
	}, function() {
		state.inflight = false;
		state.failures++;
		set_live_message(_('Backend request failed, retrying…'), true);
		show_realtime_retry(true);
		update_status();
		schedule_poll(Math.min(30000, state.realtimeInterval * 1000 * Math.pow(2, Math.min(state.failures, 4))));
	});
}

function apply_live(res) {
	var cpu = res.cpu || {};
	var mem = res.memory || {};
	var io = res.disk_io || null;
	var memPct = mem.total > 0 ? (mem.used / mem.total) * 100 : 0;

	state.lastLive = res;

	if (state.refs.kpi_cpu)
		state.refs.kpi_cpu.textContent = fmt_pct(cpu.usage);
	if (state.refs.kpi_cpu_hint)
		state.refs.kpi_cpu_hint.textContent = (cpu.cores || 1) + _(' cores · Load ') +
			(Number(cpu.load1) || 0).toFixed(2);

	if (state.refs.kpi_mem)
		state.refs.kpi_mem.textContent = fmt_pct(memPct);
	if (state.refs.kpi_mem_hint)
		state.refs.kpi_mem_hint.textContent = fmt_kb(mem.used) + ' / ' + fmt_kb(mem.total) +
			(mem.swap_total > 0 ? ' · Swap ' + fmt_kb(mem.swap_used) : '');

	if (state.refs.kpi_io_read)
		state.refs.kpi_io_read.textContent = io ? fmt_bytes(io.read_bps) + '/s' : '—';
	if (state.refs.kpi_io_write)
		state.refs.kpi_io_write.textContent = io ? fmt_bytes(io.write_bps) + '/s' : '—';

	state.liveProcesses = res.processes || [];
	render_processes();

	push_ring(res.ts, cpu.usage, memPct);
	update_realtime_charts();

	if (state.refs.status_dot && state.refs.status_text) {
		if (res.collector_alive === false) {
			state.refs.status_dot.className = 'sd-dot bad';
			state.refs.status_text.textContent = _('Collector not running');
		}
		else if (res.stale || res.status === 'stale') {
			state.refs.status_dot.className = 'sd-dot warn';
			state.refs.status_text.textContent = _('Collector heartbeat expired');
		}
		else if (res.status === 'error' || res.error) {
			state.refs.status_dot.className = 'sd-dot warn';
			state.refs.status_text.textContent = _('Collector reported an error');
		}
		else {
			state.refs.status_dot.className = 'sd-dot ok';
			state.refs.status_text.textContent = _('Collector running');
		}
	}

	if (!state.serviceBusy) {
		state.serviceAlive = res.collector_alive === true;
		update_service_buttons();
	}

	if (res.collector_alive === false) {
		set_live_message(_('Collector is not running; showing the last live sample.'), true);
		show_realtime_retry(true);
	}
	else if (res.stale || res.status === 'stale') {
		set_live_message(_('Live data is stale; the collector may have stopped.'), true);
		show_realtime_retry(true);
	}
	else if (res.status === 'error' || res.error) {
		set_live_message(_('Collector reported an error: ') + ('' + res.error), true);
		show_realtime_retry(true);
	}
	else {
		set_live_message('', false);
		show_realtime_retry(false);
	}

	if (state.refs.status_last)
		state.refs.status_last.textContent = fmt_ts(res.ts);
}

function push_ring(ts, cpu, mem) {
	var t = Number(ts);

	if (!t || !isFinite(t))
		return;

	if (state.ring.ts.length && t <= state.ring.ts[state.ring.ts.length - 1])
		return;

	state.ring.ts.push(t);
	state.ring.cpu.push(Number(cpu) || 0);
	state.ring.mem.push(Number(mem) || 0);

	while (state.ring.ts.length > 1 && t - state.ring.ts[0] > 300) {
		state.ring.ts.shift();
		state.ring.cpu.shift();
		state.ring.mem.shift();
	}
}

function update_realtime_charts() {
	if (state.ring.ts.length < 2)
		return;

	[
		[ 'rt_cpu', 'chart_realtime_cpu', state.ring.cpu, _('CPU %'), COLORS[0] ],
		[ 'rt_mem', 'chart_realtime_mem', state.ring.mem, _('Memory %'), COLORS[1] ]
	].forEach(function(cfg) {
		var key = cfg[0];
		var el = state.refs[cfg[1]];
		var data = [ state.ring.ts, cfg[2] ];

		if (!el)
			return;

		if (state.charts[key]) {
			try {
				state.charts[key].setData(data);
				return;
			}
			catch (e) {
				destroy_chart(key);
			}
		}

		make_chart(key, el, [
			{ label: cfg[3], stroke: cfg[4], width: 2, spanGaps: false }
		], data, 220);
	});
}

function process_state_meta(state) {
	switch (('' + (state || '')).charAt(0).toUpperCase()) {
	case 'R':
		return { 'class': 'sd-state-run', 'label': _('Running') };
	case 'S':
		return { 'class': 'sd-state-sleep', 'label': _('Sleeping') };
	case 'D':
		return { 'class': 'sd-state-wait', 'label': _('Waiting') };
	case 'Z':
		return { 'class': 'sd-state-dead', 'label': _('Zombie') };
	case 'T':
		return { 'class': 'sd-state-stop', 'label': _('Stopped') };
	case 'I':
		return { 'class': 'sd-state-idle', 'label': _('Idle') };
	}

	return { 'class': '', 'label': state || '—' };
}

function render_processes() {
	var tbody = state.refs.proc_body;
	var count = state.refs.proc_count;
	var filterEl = state.refs.proc_filter;
	var sortEl = state.refs.proc_sort;
	var scopeEl = state.refs.proc_scope;
	var sort = sortEl ? sortEl.value : 'cpu';
	var scope = scopeEl ? scopeEl.value : 'all';
	var terms = (filterEl ? filterEl.value : '').split(/[,，]+/)
		.map(function(t) { return t.trim().toLowerCase(); })
		.filter(function(t) { return t !== ''; });
	var list = state.liveProcesses.slice();

	if (!tbody)
		return;

	if (scope === 'top') {
		list = list.filter(function(p) {
			return (Number(p.rank_cpu) || 999) <= state.topCpu ||
				(Number(p.rank_mem) || 999) <= state.topMem;
		});
	}

	if (terms.length) {
		list = list.filter(function(p) {
			var name = ('' + (p.name || '')).toLowerCase();
			var cmd = ('' + (p.cmd || '')).toLowerCase();
			var pid = '' + p.pid;

			return terms.some(function(term) {
				if (/^\d+$/.test(term))
					return pid === term;
				return name.indexOf(term) >= 0 || cmd.indexOf(term) >= 0;
			});
		});
	}

	list.sort(function(a, b) {
		var av, bv, diff;

		if (sort === 'mem') {
			av = Number(a.rss_kb) || 0;
			bv = Number(b.rss_kb) || 0;
		}
		else if (sort === 'pid') {
			return (Number(a.pid) || 0) - (Number(b.pid) || 0);
		}
		else {
			av = Number(a.cpu_pct) || 0;
			bv = Number(b.cpu_pct) || 0;
		}

		diff = bv - av;
		if (diff)
			return diff;
		if (sort === 'mem') {
			diff = (Number(b.cpu_pct) || 0) - (Number(a.cpu_pct) || 0);
			if (diff)
				return diff;
		}
		else {
			diff = (Number(b.rss_kb) || 0) - (Number(a.rss_kb) || 0);
			if (diff)
				return diff;
		}
		return (Number(a.pid) || 0) - (Number(b.pid) || 0);
	});

	while (tbody.firstChild)
		tbody.removeChild(tbody.firstChild);

	list.forEach(function(p) {
		var state = p.state || '';
		var stateMeta = process_state_meta(state);

		tbody.appendChild(E('tr', {}, [
			E('td', { 'class': 'sd-num sd-pid' }, '' + p.pid),
			E('td', { 'class': 'sd-name', 'title': p.name || '' }, p.name || '—'),
			E('td', { 'class': 'sd-cmd', 'title': p.cmd || '' }, p.cmd || '—'),
			E('td', { 'class': 'sd-num sd-cpu' }, fmt_pct(p.cpu_pct)),
			E('td', { 'class': 'sd-num' }, fmt_kb(p.rss_kb)),
			E('td', { 'class': 'sd-num' }, fmt_pct(p.mem_pct)),
			E('td', { 'class': 'sd-center' }, [
				E('span', {
					'class': ('sd-state ' + stateMeta['class']).trim(),
					'title': state || ''
				}, stateMeta.label)
			])
		]));
	});

	if (count)
		count.textContent = _('Showing ') + list.length + ' / ' + state.liveProcesses.length + _(' matching processes');
	if (state.refs.proc_trunc_note) {
		if (state.lastLive && state.lastLive.truncated)
			state.refs.proc_trunc_note.classList.remove('sd-hidden');
		else
			state.refs.proc_trunc_note.classList.add('sd-hidden');
	}
}

function update_status() {
	if (state.refs.status_text)
		state.refs.status_text.textContent = _('Detecting…');
	if (state.refs.status_dot)
		state.refs.status_dot.className = 'sd-dot warn';

	return callStatus().then(function(res) {
		var last = res.last_sample || null;
		var age = last ? (Math.floor(Date.now() / 1000) - last) : null;
		var fresh = res.running === true;

		state.serviceAlive = res.collector_alive === true;
		update_service_buttons();

		if (state.refs.status_dot)
			state.refs.status_dot.className = 'sd-dot ' + (fresh ? 'ok' : (res.collector_alive ? 'warn' : 'bad'));
		if (state.refs.status_text) {
			if (fresh)
				state.refs.status_text.textContent = _('Collector running');
			else if (res.collector_alive)
				state.refs.status_text.textContent = _('Collector heartbeat expired');
			else
				state.refs.status_text.textContent = _('Collector not running');
		}
		if (state.refs.status_last)
			state.refs.status_last.textContent = last
				? fmt_ts(last) + (age !== null ? ' · ' + age + _('s ago') : '')
				: _('No data');
		if (state.refs.status_version)
			state.refs.status_version.textContent = res.version || '—';
		if (state.refs.status_db)
			state.refs.status_db.textContent = res.db_path || '/etc/statedata/statedata.db';
		if (state.refs.status_size)
			state.refs.status_size.textContent = fmt_bytes(res.db_size || 0);
		if (state.refs.status_wal)
			state.refs.status_wal.textContent = fmt_bytes(res.wal_size || 0);
		if (state.refs.status_pid)
			state.refs.status_pid.textContent = res.pid != null ? '' + res.pid : '—';
		if (state.refs.status_uptime)
			state.refs.status_uptime.textContent = fmt_uptime(res.uptime);
		if (state.refs.status_error)
			state.refs.status_error.textContent = res.last_error || '—';
		if (state.refs.status_earliest)
			state.refs.status_earliest.textContent = fmt_ts(res.earliest);
		if (state.refs.status_latest)
			state.refs.status_latest.textContent = fmt_ts(res.latest);
		if (state.refs.status_counts) {
			var c = res.counts || {};
			state.refs.status_counts.textContent = _('System samples ') + (c.samples || 0) +
				_(' · disk samples ') + (c.disk || 0) + _(' · process samples ') + (c.process || 0);
		}
		if (state.refs.status_retention) {
			state.refs.status_retention.textContent = _('Retention: ') +
				(res.retention_days != null ? res.retention_days : 30) + _(' days · cap ') +
				(res.max_db_mb != null ? res.max_db_mb : 200) + ' MB';
		}
	}).catch(function() {
		if (state.refs.status_dot)
			state.refs.status_dot.className = 'sd-dot bad';
		if (state.refs.status_text)
			state.refs.status_text.textContent = _('Backend unavailable');
		if (state.refs.status_last)
			state.refs.status_last.textContent = '—';
		if (state.refs.status_version)
			state.refs.status_version.textContent = '—';
		[ 'status_wal', 'status_pid', 'status_uptime', 'status_error', 'status_earliest', 'status_latest' ]
			.forEach(function(key) {
				if (state.refs[key])
					state.refs[key].textContent = '—';
			});
		if (state.refs.status_retention)
			state.refs.status_retention.textContent = _('Retention: unavailable');
	});
}

function load_settings() {
	var msg = state.refs.settings_msg;

	if (state.settingsLoading)
		return Promise.resolve();

	state.settingsLoading = true;

	if (msg) {
		msg.className = 'sd-msg';
		msg.textContent = _('Loading settings…');
	}

	return callSettingsGet().then(function(res) {
		state.settingsLoading = false;

		if (!res || res.error) {
			if (msg) {
				msg.className = 'sd-msg bad';
				msg.textContent = _('Failed to load settings: ') + (res && res.error ? api_error_text(res.error) : 'E_DB');
			}
			return;
		}

		state.settingsLoaded = true;
		state.realtimeInterval = Number(res.config.realtime_interval) || 2;
		fill_settings(res);
		if (msg) {
			msg.className = 'sd-msg';
			msg.textContent = '';
		}
	}).catch(function() {
		state.settingsLoading = false;
		if (msg) {
			msg.className = 'sd-msg bad';
			msg.textContent = _('Failed to load settings.');
		}
	});
}

function set_input(name, value) {
	var el = state.refs[name];

	if (!el)
		return;

	if (el.type === 'checkbox')
		el.checked = !!value;
	else
		el.value = value == null ? '' : '' + value;
}

function update_top_estimate() {
	var el = state.refs.set_top_estimate;

	if (!el)
		return;

	var system = read_int('set_system', 10);
	var process = read_int('set_process', 10);
	var topCpu = read_int('set_topcpu', 10);
	var topMem = read_int('set_topmem', 10);
	var mounts = state.mountCount || 1;
	var top = Math.max(topCpu, topMem);
	var perDay = (86400 / system) * (250 + mounts * 180) + (86400 / process) * top * 2 * 140;
	var mb = perDay / 1048576;

	el.textContent = _('Estimated history volume: ') + '~' + mb.toFixed(2) +
		_(' MB per day at the current intervals and Top N (system and process rows only).');
}

function apply_write_permission() {
	var controls = [
		'set_enabled', 'set_realtime', 'set_system', 'set_process', 'set_flush',
		'set_retention', 'set_maxdb', 'set_topcpu', 'set_topmem'
	];
	var i;

	for (i = 0; i < controls.length; i++) {
		if (state.refs[controls[i]])
			state.refs[controls[i]].disabled = !state.canWrite;
	}

	if (state.refs.save_btn)
		state.refs.save_btn.disabled = !state.canWrite;
	if (state.refs.data_clear_btn)
		state.refs.data_clear_btn.disabled = !state.canWrite;

	update_service_buttons();

	if (state.refs.settings_readonly) {
		if (state.canWrite)
			state.refs.settings_readonly.classList.add('sd-hidden');
		else
			state.refs.settings_readonly.classList.remove('sd-hidden');
	}
}

function fill_settings(res) {
	var cfg = res.config || {};

	set_input('set_enabled', cfg.enabled);
	set_input('set_realtime', cfg.realtime_interval);
	set_input('set_system', cfg.system_interval);
	set_input('set_process', cfg.process_interval);
	set_input('set_flush', cfg.flush_interval);
	set_input('set_retention', cfg.retention_days);
	set_input('set_maxdb', cfg.max_db_mb);
	set_input('set_topcpu', cfg.top_cpu);
	set_input('set_topmem', cfg.top_mem);

	state.topCpu = Number(cfg.top_cpu) || 10;
	state.topMem = Number(cfg.top_mem) || 10;
	state.mountCount = Array.isArray(cfg.mounts) && cfg.mounts.length ? cfg.mounts.length : 1;

	if (state.refs.set_db_size)
		state.refs.set_db_size.textContent = fmt_bytes(res.db_size || 0);
	if (state.refs.set_db_path)
		state.refs.set_db_path.textContent = res.db_path || '/etc/statedata/statedata.db';
	if (state.refs.set_root_free)
		state.refs.set_root_free.textContent = fmt_kb(res.root_free_kb || 0);
	if (state.refs.set_wal)
		state.refs.set_wal.textContent = fmt_bytes(res.wal_size || 0);
	if (state.refs.set_earliest)
		state.refs.set_earliest.textContent = fmt_ts(res.earliest);
	if (state.refs.set_latest)
		state.refs.set_latest.textContent = fmt_ts(res.latest);
	if (state.refs.set_estimate)
		state.refs.set_estimate.textContent = res.estimated_days != null
			? _('~') + ' ' + res.estimated_days + ' ' + _('d') : '—';
	if (state.refs.set_pid)
		state.refs.set_pid.textContent = res.pid != null ? '' + res.pid : '—';
	if (state.refs.set_uptime)
		state.refs.set_uptime.textContent = fmt_uptime(res.uptime);
	if (state.refs.set_error)
		state.refs.set_error.textContent = res.last_error || '—';

	if (state.refs.set_defaults)
		state.refs.set_defaults.textContent = _('Defaults: realtime 2s · system 10s · process 10s · retention 30 days · 200 MB');

	update_top_estimate();
	apply_write_permission();
}

function read_int(name, fallback) {
	var el = state.refs[name];
	var n = el ? parseInt(el.value, 10) : NaN;

	return isNaN(n) ? fallback : n;
}

function save_settings() {
	var msg = state.refs.settings_msg;
	var form = state.refs.save_btn ? state.refs.save_btn.form : null;
	var invalid = null;
	var config = {
		enabled: state.refs.set_enabled ? state.refs.set_enabled.checked : true,
		realtime_interval: read_int('set_realtime', 2),
		system_interval: read_int('set_system', 10),
		process_interval: read_int('set_process', 10),
		flush_interval: read_int('set_flush', 60),
		retention_days: read_int('set_retention', 30),
		max_db_mb: read_int('set_maxdb', 200),
		top_cpu: read_int('set_topcpu', 10),
		top_mem: read_int('set_topmem', 10)
	};

	if (!state.canWrite)
		return;

	if (form && !form.checkValidity()) {
		invalid = form.querySelector(':invalid');
		if (msg) {
			msg.className = 'sd-msg bad';
			msg.textContent = invalid && invalid.validationMessage
				? invalid.validationMessage
				: _('Please correct the highlighted values.');
		}
		if (invalid && invalid.focus)
			invalid.focus();
		return;
	}

	if (msg) {
		msg.className = 'sd-msg';
		msg.textContent = _('Saving…');
	}

	callSettingsSet(config).then(function(res) {
		if (!res || res.error) {
			if (msg) {
				msg.className = 'sd-msg bad';
				msg.textContent = _('Save failed: ') + (res && res.error ? api_error_text(res.error) : 'E_DB');
			}
			return;
		}

		state.realtimeInterval = Number(res.config.realtime_interval) || 2;
		state.topCpu = Number(res.config.top_cpu) || 10;
		state.topMem = Number(res.config.top_mem) || 10;
		state.mountCount = Array.isArray(res.config.mounts) && res.config.mounts.length ? res.config.mounts.length : 1;
		update_top_estimate();
		if (msg) {
			msg.className = 'sd-msg ok';
			msg.textContent = _('Saved.') + (res.restart ? _('Collector service restarted with new settings.') : '');
			if (res.warnings && res.warnings.length) {
				msg.className = 'sd-msg bad';
				msg.textContent += ' ' + res.warnings.map(warning_text).join(' ');
			}
		}
		update_status();
	}).catch(function() {
		if (msg) {
			msg.className = 'sd-msg bad';
			msg.textContent = _('Save failed.');
		}
	});
}

function init_data_defaults() {
	var params = new URLSearchParams(window.location.search);
	var now = Math.floor(Date.now() / 1000);
	var from = parseInt(params.get('from'), 10);
	var to = parseInt(params.get('to'), 10);

	if (!from || !to || from >= to) {
		from = now - 6 * 3600;
		to = now;
	}

	set_input('data_from', fmt_input(from));
	set_input('data_to', fmt_input(to));
	set_input('data_process', params.get('process') || '');
	set_input('data_limit', params.get('limit') || '2000');

	var metrics = (params.get('metrics') || 'cpu,memory').split(',');
	set_input('data_cpu', metrics.indexOf('cpu') >= 0);
	set_input('data_memory', metrics.indexOf('memory') >= 0);
	set_input('data_disk', metrics.indexOf('disk') >= 0);
	set_input('data_proc', metrics.indexOf('process') >= 0);

	var resolution = params.get('resolution') || 'auto';
	if ([ 'auto', 'raw', '5m', '1h' ].indexOf(resolution) < 0)
		resolution = 'auto';
	if (state.refs.data_resolution)
		state.refs.data_resolution.value = resolution;

	clear_data_views();
}

function apply_quick_range(hours) {
	var to = Math.floor(Date.now() / 1000);
	var from = to - hours * 3600;

	set_input('data_from', fmt_input(from));
	set_input('data_to', fmt_input(to));
	clear_data_views();
	if (state.refs.data_msg) {
		state.refs.data_msg.className = 'sd-msg';
		state.refs.data_msg.textContent = _('Run a query to view history data.');
	}
}

function reset_data_filters() {
	set_input('data_process', '');
	set_input('data_limit', '2000');
	set_input('data_cpu', true);
	set_input('data_memory', true);
	set_input('data_disk', false);
	set_input('data_proc', false);
	if (state.refs.data_resolution)
		state.refs.data_resolution.value = 'auto';
	apply_quick_range(6);
	clear_data_views();
	if (state.refs.data_msg) {
		state.refs.data_msg.className = 'sd-msg';
		state.refs.data_msg.textContent = _('Run a query to view history data.');
	}
}

function selected_metrics() {
	var out = [];

	if (state.refs.data_cpu && state.refs.data_cpu.checked)
		out.push('cpu');
	if (state.refs.data_memory && state.refs.data_memory.checked)
		out.push('memory');
	if (state.refs.data_disk && state.refs.data_disk.checked)
		out.push('disk');
	if (state.refs.data_proc && state.refs.data_proc.checked)
		out.push('process');

	return out;
}

function update_url(params) {
	try {
		var url = new URL(window.location.href);

		for (var key in params) {
			if (params[key] == null || params[key] === '')
				url.searchParams.delete(key);
			else
				url.searchParams.set(key, params[key]);
		}
		window.history.replaceState(null, '', url.toString());
	}
	catch (e) {
	}
}

function run_query() {
	var msg = state.refs.data_msg;
	var from = parse_input(state.refs.data_from ? state.refs.data_from.value : '');
	var to = parse_input(state.refs.data_to ? state.refs.data_to.value : '');
	var metrics = selected_metrics();
	var process = state.refs.data_process ? state.refs.data_process.value.trim() : '';
	var resolution = state.refs.data_resolution ? state.refs.data_resolution.value : 'auto';
	var limit_raw = state.refs.data_limit ? state.refs.data_limit.value.trim() : '';
	var limit = read_int('data_limit', 2000);

	if (state.queryBusy)
		return;

	if (!from || !to || from >= to) {
		if (msg) {
			msg.className = 'sd-msg bad';
			msg.textContent = _('Select a valid start and end time.');
		}
		return;
	}

	if (!metrics.length) {
		if (msg) {
			msg.className = 'sd-msg bad';
			msg.textContent = _('Select at least one metric.');
		}
		return;
	}

	if (limit_raw !== '' && (!isFinite(limit) || limit < 1 || limit > 5000)) {
		if (msg) {
			msg.className = 'sd-msg bad';
			msg.textContent = _('Limit must be between 1 and 5000.');
		}
		return;
	}

	var process_parts = process ? process.split(',') : [];
	var process_count = 0;
	for (var pi = 0; pi < process_parts.length; pi++)
		if (process_parts[pi].trim() !== '')
			process_count++;

	if (process_count > 8) {
		if (msg) {
			msg.className = 'sd-msg bad';
			msg.textContent = _('Up to 8 process filters are allowed.');
		}
		return;
	}

	state.queryBusy = true;
	if (msg) {
		msg.className = 'sd-msg';
		msg.textContent = _('Querying…');
	}

	update_url({
		from: from,
		to: to,
		metrics: metrics.join(','),
		process: process,
		resolution: resolution,
		limit: limit
	});

	callHistory(from, to, metrics, process, resolution, limit).then(function(res) {
		state.queryBusy = false;

		if (!res || res.error) {
			clear_data_views();
			if (msg) {
				msg.className = 'sd-msg bad';
				msg.textContent = _('Query failed: ') + (res && res.error ? api_error_text(res.error) : 'E_DB');
			}
			return;
		}

		if (!res.timestamps || !res.timestamps.length) {
			clear_data_views();
			if (msg) {
				msg.className = 'sd-msg warn';
				msg.textContent = _('No data in the selected range.');
			}
		}
		else {
			if (msg) {
				msg.className = 'sd-msg ok';
				msg.textContent = _('Query complete: ') + res.timestamps.length + _(' data points, resolution ') + res.resolution +
					(res.truncated ? _(' (truncated)') : '');
			}
			render_data(res);
		}
	}).catch(function() {
		state.queryBusy = false;
		clear_data_views();
		if (msg) {
			msg.className = 'sd-msg bad';
			msg.textContent = _('Query failed.');
		}
	});
}

function clear_data_views() {
	[ 'data_cpu_chart', 'data_mem_chart', 'data_disk_chart', 'data_proc_cpu_chart', 'data_proc_mem_chart' ]
		.forEach(function(key) {
			var el = state.refs[key];
			if (el) {
				destroy_chart(key);
				while (el.firstChild)
					el.removeChild(el.firstChild);
			}
		});

	var tbody = state.refs.data_proc_body;
	if (tbody) {
		while (tbody.firstChild)
			tbody.removeChild(tbody.firstChild);
	}

	if (state.refs.data_proc_note)
		state.refs.data_proc_note.textContent = '';

	[ 'data_cpu_chart', 'data_mem_chart', 'data_disk_chart', 'data_proc_cpu_chart', 'data_proc_mem_chart' ]
		.forEach(function(key) {
			show_chart_card(key, false);
		});
}

function show_chart_card(key, visible) {
	var card = state.refs[key + '_card'];
	if (card)
		card.style.display = visible ? '' : 'none';
}

function render_data(res) {
	var ts = res.timestamps || [];
	var series = res.series || {};
	var i;

	clear_data_views();

	show_chart_card('data_cpu_chart', !!series.cpu);
	show_chart_card('data_mem_chart', !!series.memory);
	show_chart_card('data_disk_chart', !!series.disk);
	show_chart_card('data_proc_cpu_chart', !!series.process && series.process.length > 0);
	show_chart_card('data_proc_mem_chart', !!series.process && series.process.length > 0);

	if (series.cpu && ts.length) {
		var cpuSeries = [];
		var cpuData = [ ts ];
		series.cpu.forEach(function(s, idx) {
			var label = s.label ? chart_series_label(s.label) : _('CPU %');

			cpuSeries.push({
				label: label,
				stroke: COLORS[idx % COLORS.length],
				width: 2,
				spanGaps: true,
				value: function(u, v) { return v == null ? '—' : fmt_pct(v); }
			});
			cpuData.push(s.data || []);
		});
		make_chart('data_cpu_chart', state.refs.data_cpu_chart, cpuSeries, cpuData, 230);
	}

	if (series.memory && ts.length) {
		var memSeries = [];
		var memData = [ ts ];
		series.memory.forEach(function(s, idx) {
			memSeries.push({ label: s.label ? chart_series_label(s.label) : _('Memory'), stroke: COLORS[idx % COLORS.length], width: 2, spanGaps: true });
			memData.push(s.data || []);
		});
		make_chart('data_mem_chart', state.refs.data_mem_chart, memSeries, memData, 230);
	}

	if (series.disk && ts.length) {
		var diskSeries = [];
		var diskData = [ ts ];
		var di = 0;
		for (var mount in series.disk) {
			var arr = series.disk[mount];
			for (var j = 0; j < arr.length; j++) {
				diskSeries.push({ label: mount + ' · ' + (arr[j].label ? chart_series_label(arr[j].label) : _('Usage')), stroke: COLORS[di % COLORS.length], width: 2, spanGaps: true });
				diskData.push(arr[j].data || []);
				di++;
			}
		}
		make_chart('data_disk_chart', state.refs.data_disk_chart, diskSeries, diskData, 230);
	}

	if (series.process && series.process.length && ts.length) {
		var procCpuSeries = [];
		var procCpuData = [ ts ];
		var procMemSeries = [];
		var procMemData = [ ts ];

		series.process.forEach(function(p, idx) {
			var label = p.name + ' (' + p.pid + ')';
			procCpuSeries.push({ label: label + ' ' + _('CPU %'), stroke: COLORS[idx % COLORS.length], width: 1.5, spanGaps: true });
			procCpuData.push(p.cpu_pct || []);
			procMemSeries.push({ label: label + ' RSS', stroke: COLORS[idx % COLORS.length], width: 1.5, spanGaps: true });
			procMemData.push(p.rss_kb || []);
		});

		make_chart('data_proc_cpu_chart', state.refs.data_proc_cpu_chart, procCpuSeries, procCpuData, 260);
		make_chart('data_proc_mem_chart', state.refs.data_proc_mem_chart, procMemSeries, procMemData, 260);
	}

	render_data_processes(series.process || []);
	window.setTimeout(resize_charts, 50);
}

function last_value(arr) {
	if (!arr)
		return null;
	for (var i = arr.length - 1; i >= 0; i--)
		if (arr[i] != null)
			return arr[i];
	return null;
}

function render_data_processes(list) {
	var tbody = state.refs.data_proc_body;
	var note = state.refs.data_proc_note;

	if (!tbody)
		return;

	while (tbody.firstChild)
		tbody.removeChild(tbody.firstChild);

	if (!list.length) {
		if (note)
			note.textContent = _('No matching process history; only processes in the Top N are saved.');
		return;
	}

	if (note)
		note.textContent = _('Showing ') + list.length + _(' processes (Top N history; process CPU is per-core, 100% = one core)');

	list.forEach(function(p) {
		tbody.appendChild(E('tr', {}, [
			E('td', { 'class': 'sd-num sd-pid' }, '' + p.pid),
			E('td', { 'class': 'sd-name', 'title': p.name || '' }, p.name || '—'),
			E('td', { 'class': 'sd-cmd', 'title': p.cmd || '' }, p.cmd || '—'),
			E('td', { 'class': 'sd-center' }, E('span', { 'class': 'sd-metric' }, fmt_pct(last_value(p.cpu_pct)))),
			E('td', { 'class': 'sd-center' }, E('span', { 'class': 'sd-metric sd-metric-mem' }, fmt_kb(last_value(p.rss_kb))))
		]));
	});
}

function confirm_clear(trigger) {
	return new Promise(function(resolve) {
		var previous = trigger || document.activeElement;
		var title = _('Clear all history?');
		var cancel = E('button', { 'type': 'button', 'class': 'sd-btn' }, _('Cancel'));
		var confirm = E('button', { 'type': 'button', 'class': 'sd-btn sd-btn-danger' }, _('Clear all history'));
		var overlay = E('div', { 'class': 'sd-modal-overlay' }, [
			E('div', {
				'class': 'sd-modal',
				'role': 'dialog',
				'aria-modal': 'true',
				'aria-labelledby': 'sd-clear-title',
				'aria-describedby': 'sd-clear-desc'
			}, [
				E('h3', { 'id': 'sd-clear-title' }, title),
				E('p', { 'id': 'sd-clear-desc' }, _('This deletes all CPU, memory, disk and process history. It cannot be undone.')),
				E('div', { 'class': 'sd-actions' }, [ cancel, confirm ])
			])
		]);

		function close(value) {
			document.removeEventListener('keydown', on_key, true);
			if (overlay.parentNode)
				overlay.parentNode.removeChild(overlay);
			if (previous && previous.focus)
				previous.focus();
			resolve(value);
		}

		function on_key(ev) {
			if (ev.key === 'Escape') {
				ev.preventDefault();
				close(false);
				return;
			}
			if (ev.key === 'Tab') {
				ev.preventDefault();
				(document.activeElement === cancel ? confirm : cancel).focus();
			}
		}

		cancel.addEventListener('click', function(ev) {
			ev.preventDefault();
			close(false);
		});
		confirm.addEventListener('click', function(ev) {
			ev.preventDefault();
			close(true);
		});
		overlay.addEventListener('click', function(ev) {
			if (ev.target === overlay)
				close(false);
		});
		document.addEventListener('keydown', on_key, true);
		document.body.appendChild(overlay);
		cancel.focus();
	});
}

function clear_history(msgEl) {
	var msg = msgEl || state.refs.data_msg;

	if (!state.canWrite)
		return;

	confirm_clear(document.activeElement).then(function(ok) {
		if (!ok)
			return;

		if (msg) {
			msg.className = 'sd-msg';
			msg.textContent = _('Clearing…');
		}

		return callClear().then(function(res) {
			if (!res || res.error) {
				if (msg) {
					msg.className = 'sd-msg bad';
					msg.textContent = _('Clear failed: ') + (res && res.error ? api_error_text(res.error) : 'E_DB');
				}
				return;
			}

			if (msg) {
				msg.className = 'sd-msg ok';
				msg.textContent = _('History cleared: system ') + (res.deleted ? res.deleted.samples : 0) +
					_(' rows, disk ') + (res.deleted ? res.deleted.disk : 0) +
					_(' rows, process ') + (res.deleted ? res.deleted.process : 0) + _(' rows.');
			}

			update_status();
			load_settings();
			clear_data_views();
		}).catch(function() {
			if (msg) {
				msg.className = 'sd-msg bad';
				msg.textContent = _('Clear failed.');
			}
		});
	});
}

return view.extend({
	load: function() {
		return Promise.all([
			uci.load('statedata').catch(function() { return null; }),
			load_uplot()
		]);
	},

	render: function() {
		var root;
		var realtime, settings, data;

		state.refs = {};

		var refs = state.refs;

		refs.kpi_cpu = E('div', { 'class': 'sd-kpi-value' }, '—');
		refs.kpi_cpu_hint = E('div', { 'class': 'sd-kpi-hint sd-muted' }, _('Waiting for data'));
		refs.kpi_mem = E('div', { 'class': 'sd-kpi-value' }, '—');
		refs.kpi_mem_hint = E('div', { 'class': 'sd-kpi-hint sd-muted' }, _('Waiting for data'));
		refs.kpi_io_read = E('span', {}, '—');
		refs.kpi_io_write = E('span', {}, '—');

		refs.status_dot = E('span', { 'class': 'sd-dot warn', 'aria-hidden': 'true' });
		refs.status_text = E('strong', {}, _('Detecting…'));
		refs.status_last = E('span', {}, _('No data'));
		refs.status_version = E('span', {}, '—');
		refs.status_db = E('span', {}, '/etc/statedata/statedata.db');
		refs.status_size = E('span', {}, '0 B');
		refs.status_wal = E('span', {}, '0 B');
		refs.status_pid = E('span', {}, '—');
		refs.status_uptime = E('span', {}, '—');
		refs.status_error = E('span', {}, '—');
		refs.status_earliest = E('span', {}, '—');
		refs.status_latest = E('span', {}, '—');
		refs.status_counts = E('span', {}, '');
		refs.status_retention = E('span', {}, '');
		refs.start_btn = E('button', {
			'type': 'button',
			'class': 'sd-btn sd-btn-primary',
			'click': function(ev) {
				ev.preventDefault();
				service_action('start');
			}
		}, _('Start'));
		refs.stop_btn = E('button', {
			'type': 'button',
			'class': 'sd-btn sd-btn-danger',
			'click': function(ev) {
				ev.preventDefault();
				service_action('stop');
			}
		}, _('Stop'));
		refs.service_msg = E('span', { 'class': 'sd-service-msg', 'aria-live': 'polite' }, '');
		update_service_buttons();

		refs.chart_realtime_cpu = E('div', { 'id': 'sd-chart-rt-cpu', 'class': 'sd-chart' });
		refs.chart_realtime_mem = E('div', { 'id': 'sd-chart-rt-mem', 'class': 'sd-chart' });
		refs.realtime_msg = E('div', { 'class': 'sd-msg', 'aria-live': 'polite' }, '');
		refs.realtime_retry = E('button', {
			'type': 'button',
			'class': 'sd-btn sd-hidden',
			'click': function(ev) {
				ev.preventDefault();
				retry_live();
			}
		}, _('Retry now'));
		refs.realtime_notice = E('div', { 'class': 'sd-card sd-hidden' }, [
			E('div', { 'class': 'sd-actions' }, [ refs.realtime_retry ]),
			refs.realtime_msg
		]);
		refs.proc_filter = E('input', { 'id': 'sd-proc-filter', 'type': 'text', 'placeholder': _('Filter name / command line / PID') });
		refs.proc_scope = E('select', { 'id': 'sd-proc-scope' }, [
			E('option', { 'value': 'all' }, _('All processes')),
			E('option', { 'value': 'top' }, _('Top N only'))
		]);
		refs.proc_sort = E('select', { 'id': 'sd-proc-sort' }, [
			E('option', { 'value': 'cpu' }, _('Sort by CPU')),
			E('option', { 'value': 'mem' }, _('Sort by memory')),
			E('option', { 'value': 'pid' }, _('Sort by PID'))
		]);
		refs.proc_count = E('div', { 'class': 'sd-count', 'aria-live': 'polite' }, _('Showing 0 / 0 matching processes'));
		refs.proc_trunc_note = E('div', { 'class': 'sd-note sd-hidden' }, _('The server truncated the all-process snapshot; showing top processes only.'));
		refs.proc_body = E('tbody', {});

		refs.proc_filter.addEventListener('input', render_processes);
		refs.proc_scope.addEventListener('change', render_processes);
		refs.proc_sort.addEventListener('change', render_processes);

		realtime = E('div', {
			'id': 'sd-pane-realtime',
			'class': 'sd-pane',
			'role': 'tabpanel',
			'aria-labelledby': 'sd-tab-realtime'
		}, [
			E('div', { 'class': 'sd-grid' }, [
				E('div', { 'class': 'sd-card sd-kpi sd-kpi-cpu' }, [
					E('div', { 'class': 'sd-kpi-title' }, _('CPU usage')),
					refs.kpi_cpu, refs.kpi_cpu_hint
				]),
				E('div', { 'class': 'sd-card sd-kpi sd-kpi-mem' }, [
					E('div', { 'class': 'sd-kpi-title' }, _('Memory usage')),
					refs.kpi_mem, refs.kpi_mem_hint
				]),
				E('div', { 'class': 'sd-card sd-kpi sd-kpi-disk' }, [
					E('div', { 'class': 'sd-kpi-title' }, _('Disk read/write')),
					E('div', { 'class': 'sd-kpi-io' }, [
						E('div', { 'class': 'sd-kpi-io-row' }, [
							E('span', { 'class': 'sd-kpi-io-label' }, _('Read')),
							refs.kpi_io_read
						]),
						E('div', { 'class': 'sd-kpi-io-row' }, [
							E('span', { 'class': 'sd-kpi-io-label' }, _('Write')),
							refs.kpi_io_write
						])
					])
				])
			]),
			refs.realtime_notice,
			E('div', { 'class': 'sd-chart-grid' }, [
				E('div', { 'class': 'sd-card sd-chart-card' }, [
					E('div', { 'class': 'sd-chart-head' }, [
						E('h3', { 'class': 'sd-panel-title' }, _('CPU usage, last 5 minutes')),
						E('span', { 'class': 'sd-chart-note sd-muted' }, _('Browser local time'))
					]),
					refs.chart_realtime_cpu
				]),
				E('div', { 'class': 'sd-card sd-chart-card' }, [
					E('div', { 'class': 'sd-chart-head' }, [
						E('h3', { 'class': 'sd-panel-title' }, _('Memory usage, last 5 minutes')),
						E('span', { 'class': 'sd-chart-note sd-muted' }, _('Browser local time'))
					]),
					refs.chart_realtime_mem
				])
			]),
			E('div', { 'class': 'sd-card' }, [
				E('div', { 'class': 'sd-panel-head' }, [
					E('h3', { 'class': 'sd-panel-title' }, _('Processes')),
					refs.proc_count
				]),
				E('div', { 'class': 'sd-toolbar' }, [
					E('div', { 'class': 'sd-field sd-wide' }, [
						E('label', { 'for': 'sd-proc-filter' }, _('Process filter')),
						refs.proc_filter
					]),
					E('div', { 'class': 'sd-field' }, [
						E('label', { 'for': 'sd-proc-scope' }, _('Process scope')),
						refs.proc_scope
					]),
					E('div', { 'class': 'sd-field' }, [
						E('label', { 'for': 'sd-proc-sort' }, _('Sort')),
						refs.proc_sort
					])
				]),
				E('div', { 'class': 'sd-table-wrap' }, [
					E('table', { 'class': 'sd-table' }, [
						E('thead', {}, [
							E('tr', {}, [
								E('th', { 'class': 'sd-num' }, 'PID'),
								E('th', {}, _('Name')),
								E('th', {}, _('Command line')),
								E('th', { 'class': 'sd-num' }, _('CPU % (per core)')),
								E('th', { 'class': 'sd-num' }, _('Memory RSS')),
								E('th', { 'class': 'sd-num' }, _('Memory %')),
								E('th', { 'class': 'sd-center' }, _('Status'))
							])
						]),
						refs.proc_body
					])
				]),
				refs.proc_trunc_note
			])
		]);

		refs.settings_msg = E('div', { 'class': 'sd-msg', 'aria-live': 'polite' }, '');
		refs.settings_readonly = E('div', { 'class': 'sd-note sd-hidden' }, _('Read-only access: settings, service control, and history clearing are disabled.'));
		refs.set_enabled = E('input', { 'id': 'sd-set-enabled', 'type': 'checkbox' });
		refs.set_realtime = E('input', { 'id': 'sd-set-realtime', 'type': 'number', 'min': '1', 'max': '10' });
		refs.set_system = E('input', { 'id': 'sd-set-system', 'type': 'number', 'min': '10', 'max': '300' });
		refs.set_process = E('input', { 'id': 'sd-set-process', 'type': 'number', 'min': '10', 'max': '600' });
		refs.set_flush = E('input', { 'id': 'sd-set-flush', 'type': 'number', 'min': '30', 'max': '600' });
		refs.set_retention = E('input', { 'id': 'sd-set-retention', 'type': 'number', 'min': '1', 'max': '365' });
		refs.set_maxdb = E('input', { 'id': 'sd-set-maxdb', 'type': 'number', 'min': '5', 'max': '2048' });
		refs.set_topcpu = E('input', { 'id': 'sd-set-topcpu', 'type': 'number', 'min': '3', 'max': '50' });
		refs.set_topmem = E('input', { 'id': 'sd-set-topmem', 'type': 'number', 'min': '3', 'max': '50' });
		[ refs.set_realtime, refs.set_system, refs.set_process, refs.set_flush,
			refs.set_retention, refs.set_maxdb, refs.set_topcpu, refs.set_topmem
		].forEach(function(el) {
			el.required = true;
		});
		refs.set_top_estimate = E('div', { 'class': 'sd-note' }, '');
		refs.set_db_size = E('span', {}, '—');
		refs.set_db_path = E('span', {}, '/etc/statedata/statedata.db');
		refs.set_root_free = E('span', {}, '—');
		refs.set_wal = E('span', {}, '—');
		refs.set_earliest = E('span', {}, '—');
		refs.set_latest = E('span', {}, '—');
		refs.set_estimate = E('span', {}, '—');
		refs.set_pid = E('span', {}, '—');
		refs.set_uptime = E('span', {}, '—');
		refs.set_error = E('span', {}, '—');
		refs.set_defaults = E('div', { 'class': 'sd-note' }, '');
		refs.save_btn = E('button', { 'type': 'submit', 'class': 'sd-btn sd-btn-primary' }, _('Save settings'));

		refs.set_topcpu.addEventListener('input', update_top_estimate);
		refs.set_topmem.addEventListener('input', update_top_estimate);

		settings = E('div', {
			'id': 'sd-pane-settings',
			'class': 'sd-pane',
			'role': 'tabpanel',
			'aria-labelledby': 'sd-tab-settings'
		}, [
			E('form', {
				'class': 'sd-card',
				'novalidate': 'novalidate',
				'submit': function(ev) {
					ev.preventDefault();
					save_settings();
				}
			}, [
				E('h3', { 'class': 'sd-panel-title' }, _('Sampling and retention')),
				refs.settings_readonly,
				E('div', { 'class': 'sd-check' }, [ refs.set_enabled, E('label', { 'for': 'sd-set-enabled' }, _('Enable collector service')) ]),
				E('div', { 'class': 'sd-form' }, [
					E('div', { 'class': 'sd-field' }, [
						E('label', { 'for': 'sd-set-realtime' }, _('Realtime refresh interval (seconds, 1–10)')), refs.set_realtime
					]),
					E('div', { 'class': 'sd-field' }, [
						E('label', { 'for': 'sd-set-system' }, _('System sampling interval (seconds, 10–300)')), refs.set_system
					]),
					E('div', { 'class': 'sd-field' }, [
						E('label', { 'for': 'sd-set-process' }, _('Process sampling interval (seconds, 10–600)')), refs.set_process
					]),
					E('div', { 'class': 'sd-field' }, [
						E('label', { 'for': 'sd-set-flush' }, _('Flush interval (seconds, 30–600)')), refs.set_flush
					]),
					E('div', { 'class': 'sd-field' }, [
						E('label', { 'for': 'sd-set-retention' }, _('History retention (days, 1–365)')), refs.set_retention
					]),
					E('div', { 'class': 'sd-field' }, [
						E('label', { 'for': 'sd-set-maxdb' }, _('Database limit (MB, 5–2048)')), refs.set_maxdb
					]),
					E('div', { 'class': 'sd-field' }, [
						E('label', { 'for': 'sd-set-topcpu' }, _('Top CPU processes (3–50)')), refs.set_topcpu
					]),
					E('div', { 'class': 'sd-field' }, [
						E('label', { 'for': 'sd-set-topmem' }, _('Top memory processes (3–50)')), refs.set_topmem
					])
				]),
				refs.set_top_estimate,
				E('div', { 'class': 'sd-rows sd-settings-meta' }, [
					row(_('Database'), refs.set_db_path),
					row(_('Database size'), refs.set_db_size),
					row(_('WAL size'), refs.set_wal),
					row(_('Root partition free'), refs.set_root_free),
					row(_('Collector PID'), refs.set_pid),
					row(_('Collector uptime'), refs.set_uptime),
					row(_('Last error'), refs.set_error),
					row(_('Earliest sample'), refs.set_earliest),
					row(_('Latest sample'), refs.set_latest),
					row(_('Estimated retention'), refs.set_estimate)
				]),
				refs.set_defaults,
				E('div', { 'class': 'sd-actions' }, [
					refs.save_btn,
					E('button', {
						'type': 'button',
						'class': 'sd-btn',
						'click': function(ev) {
							ev.preventDefault();
							load_settings();
						}
					}, _('Reload'))
				]),
				refs.settings_msg
			])
		]);

		refs.data_from = E('input', { 'id': 'sd-data-from', 'type': 'datetime-local' });
		refs.data_to = E('input', { 'id': 'sd-data-to', 'type': 'datetime-local' });
		refs.data_cpu = E('input', { 'id': 'sd-data-cpu', 'type': 'checkbox' });
		refs.data_memory = E('input', { 'id': 'sd-data-memory', 'type': 'checkbox' });
		refs.data_disk = E('input', { 'id': 'sd-data-disk', 'type': 'checkbox' });
		refs.data_proc = E('input', { 'id': 'sd-data-proc', 'type': 'checkbox' });
		refs.data_resolution = E('select', { 'id': 'sd-data-resolution' }, [
			E('option', { 'value': 'auto' }, _('Auto')),
			E('option', { 'value': 'raw' }, _('Raw')),
			E('option', { 'value': '5m' }, _('5 minutes')),
			E('option', { 'value': '1h' }, _('1 hour'))
		]);
		refs.data_limit = E('input', { 'id': 'sd-data-limit', 'type': 'number', 'min': '1', 'max': '5000', 'value': '2000' });
		refs.data_process = E('input', { 'id': 'sd-data-process', 'type': 'text', 'placeholder': _('PID / name / command line, comma separated, up to 8 items') });
		refs.data_msg = E('div', { 'class': 'sd-msg', 'aria-live': 'polite' }, '');
		refs.data_proc_note = E('div', { 'class': 'sd-muted' }, '');
		refs.data_proc_body = E('tbody', {});
		refs.data_query_btn = E('button', { 'type': 'button', 'class': 'sd-btn sd-btn-primary', 'click': function(ev) { ev.preventDefault(); run_query(); } }, _('Query'));
		refs.data_reset_btn = E('button', {
			'type': 'button',
			'class': 'sd-btn',
			'click': function(ev) {
				ev.preventDefault();
				reset_data_filters();
			}
		}, _('Reset'));
		refs.data_clear_btn = E('button', {
			'type': 'button',
			'class': 'sd-btn sd-btn-danger',
			'click': function(ev) {
				ev.preventDefault();
				clear_history(refs.data_msg);
			}
		}, _('Clear history'));
		refs.data_quick = E('div', { 'class': 'sd-actions sd-quick' }, [
			E('span', { 'class': 'sd-muted' }, _('Quick range')),
			E('button', { 'type': 'button', 'class': 'sd-btn', 'click': function(ev) { ev.preventDefault(); apply_quick_range(1); } }, _('Last 1 hour')),
			E('button', { 'type': 'button', 'class': 'sd-btn', 'click': function(ev) { ev.preventDefault(); apply_quick_range(6); } }, _('Last 6 hours')),
			E('button', { 'type': 'button', 'class': 'sd-btn', 'click': function(ev) { ev.preventDefault(); apply_quick_range(24); } }, _('Last 24 hours')),
			E('button', { 'type': 'button', 'class': 'sd-btn', 'click': function(ev) { ev.preventDefault(); apply_quick_range(168); } }, _('Last 7 days')),
			E('button', { 'type': 'button', 'class': 'sd-btn', 'click': function(ev) { ev.preventDefault(); apply_quick_range(720); } }, _('Last 30 days'))
		]);

		refs.data_cpu_chart = E('div', { 'id': 'sd-data-cpu-chart', 'class': 'sd-chart' });
		refs.data_mem_chart = E('div', { 'id': 'sd-data-mem-chart', 'class': 'sd-chart' });
		refs.data_disk_chart = E('div', { 'id': 'sd-data-disk-chart', 'class': 'sd-chart' });
		refs.data_proc_cpu_chart = E('div', { 'id': 'sd-data-proc-cpu-chart', 'class': 'sd-chart' });
		refs.data_proc_mem_chart = E('div', { 'id': 'sd-data-proc-mem-chart', 'class': 'sd-chart' });
		refs.data_cpu_chart_card = chart_box('sd-data-cpu', _('CPU usage (%)'));
		refs.data_mem_chart_card = chart_box('sd-data-mem', _('Memory (KB)'));
		refs.data_disk_chart_card = chart_box('sd-data-disk', _('Disk usage (%)'));
		refs.data_proc_cpu_chart_card = chart_box('sd-data-proc-cpu', _('Process CPU (per-core, 100% = one core)'));
		refs.data_proc_mem_chart_card = chart_box('sd-data-proc-mem', _('Process RSS (KB)'));
		refs.data_cpu_chart_card.querySelector('.sd-chart').replaceWith(refs.data_cpu_chart);
		refs.data_mem_chart_card.querySelector('.sd-chart').replaceWith(refs.data_mem_chart);
		refs.data_disk_chart_card.querySelector('.sd-chart').replaceWith(refs.data_disk_chart);
		refs.data_proc_cpu_chart_card.querySelector('.sd-chart').replaceWith(refs.data_proc_cpu_chart);
		refs.data_proc_mem_chart_card.querySelector('.sd-chart').replaceWith(refs.data_proc_mem_chart);

		data = E('div', {
			'id': 'sd-pane-data',
			'class': 'sd-pane',
			'role': 'tabpanel',
			'aria-labelledby': 'sd-tab-data'
		}, [
			E('div', { 'class': 'sd-card' }, [
				E('h3', { 'class': 'sd-panel-title' }, _('History query')),
				refs.data_quick,
				E('div', { 'class': 'sd-toolbar' }, [
					E('div', { 'class': 'sd-field' }, [
						E('label', { 'for': 'sd-data-from' }, _('Start time')), refs.data_from
					]),
					E('div', { 'class': 'sd-field' }, [
						E('label', { 'for': 'sd-data-to' }, _('End time')), refs.data_to
					]),
					E('div', { 'class': 'sd-field' }, [
						E('label', { 'for': 'sd-data-resolution' }, _('Resolution')), refs.data_resolution
					]),
					E('div', { 'class': 'sd-field' }, [
						E('label', { 'for': 'sd-data-limit' }, _('Max points')), refs.data_limit
					]),
					E('div', { 'class': 'sd-field sd-wide' }, [
						E('label', { 'for': 'sd-data-process' }, _('Process filter')), refs.data_process
					])
				]),
				E('div', { 'class': 'sd-actions sd-query-actions' }, [
					E('label', { 'class': 'sd-check', 'for': 'sd-data-cpu' }, [ refs.data_cpu, _('CPU') ]),
					E('label', { 'class': 'sd-check', 'for': 'sd-data-memory' }, [ refs.data_memory, _('Memory') ]),
					E('label', { 'class': 'sd-check', 'for': 'sd-data-disk' }, [ refs.data_disk, _('Disk') ]),
					E('label', { 'class': 'sd-check', 'for': 'sd-data-proc' }, [ refs.data_proc, _('Processes') ]),
					refs.data_query_btn,
					refs.data_reset_btn,
					refs.data_clear_btn
				]),
				refs.data_msg
			]),
			refs.data_cpu_chart_card,
			refs.data_mem_chart_card,
			refs.data_disk_chart_card,
			refs.data_proc_cpu_chart_card,
			refs.data_proc_mem_chart_card,
			E('div', { 'class': 'sd-card' }, [
				E('h3', { 'class': 'sd-panel-title' }, _('Process history summary')),
				refs.data_proc_note,
				E('div', { 'class': 'sd-table-wrap' }, [
					E('table', { 'class': 'sd-table' }, [
						E('thead', {}, [
							E('tr', {}, [
								E('th', { 'class': 'sd-num' }, 'PID'),
								E('th', {}, _('Name')),
								E('th', {}, _('Command line')),
								E('th', { 'class': 'sd-center' }, _('Latest CPU % (per core)')),
								E('th', { 'class': 'sd-center' }, _('Latest RSS'))
							])
						]),
						refs.data_proc_body
					])
				])
			])
		]);

		root = E('div', { 'class': 'cbi-map sd-app' }, [
			E('link', { 'rel': 'stylesheet', 'href': resource('statedata/uplot.min.css') }),
			style_node(),
			E('h2', {}, _('Runtime Monitor')),
			E('p', { 'class': 'sd-lead' }, _('Real-time and historical monitoring of CPU, memory, disk and processes. Times use the browser local time zone.')),
			E('div', { 'class': 'sd-statusbar' }, [
				E('div', { 'class': 'sd-status-main' }, [ refs.status_dot, refs.status_text ]),
				E('div', { 'class': 'sd-status-meta' }, [
					E('span', {}, [ _('Last sample: '), refs.status_last ]),
					E('span', {}, [ _('Version: '), refs.status_version ]),
					E('span', {}, [ _('PID: '), refs.status_pid, ' · ', _('Uptime: '), refs.status_uptime ]),
					E('span', {}, [ _('Database: '), refs.status_db, ' · ', refs.status_size, ' · ', _('WAL: '), refs.status_wal ]),
					E('span', {}, [ _('Last error: '), refs.status_error ]),
					refs.status_counts,
					refs.status_retention
				]),
				refs.service_msg,
				E('div', { 'class': 'sd-service-actions' }, [
					refs.start_btn,
					refs.stop_btn,
					E('button', {
						'type': 'button',
						'class': 'sd-btn',
						'click': function(ev) {
							ev.preventDefault();
							update_status();
							if (!state.inflight)
								poll_realtime();
						}
					}, _('Refresh'))
				])
			]),
			E('div', { 'class': 'sd-tabs', 'role': 'tablist', 'aria-label': _('Runtime Monitor page') }, [
				tab_button('realtime', _('Realtime')),
				tab_button('settings', _('Settings')),
				tab_button('data', _('Data'))
			]),
			realtime,
			settings,
			data
		]);

		state.root = root;
		state.canWrite = false;
		apply_write_permission();
		callSessionAccess('uci', 'statedata', 'write').then(function(access) {
			state.canWrite = (access === true);
			apply_write_permission();
		}).catch(function() {
			state.canWrite = false;
			apply_write_permission();
		});
		window.setTimeout(function() {
			activate(root, get_tab());
			if (!state.settingsLoaded)
				load_settings();
			update_status();
			poll_realtime();
		}, 0);

		return root;
	}
});
