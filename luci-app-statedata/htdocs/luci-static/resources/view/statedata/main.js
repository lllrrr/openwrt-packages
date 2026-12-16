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
	params: [ 'from', 'to', 'metrics', 'mounts', 'process', 'resolution', 'limit' ]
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
	ring: { ts: [], cpu: [], mem: [], disk: [] },
	charts: {},
	liveProcesses: [],
	lastLive: null,
	realtimeInterval: 2,
	pollTimer: null,
	inflight: false,
	failures: 0,
	paused: false,
	canWrite: true,
	topCpu: 10,
	topMem: 10,
	settingsLoaded: false,
	settingsLoading: false,
	mountOptions: [],
	dataMountSelected: {},
	dataInited: false,
	queryBusy: false,
	detailRows: [],
	detailShown: 0,
	detailPage: 100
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
		'.sd-app{max-width:1180px}',
		'.sd-lead{opacity:.72;margin:-8px 0 18px 0}',
		'.sd-statusbar{display:flex;flex-wrap:wrap;align-items:center;gap:10px 18px;padding:12px 14px;border:1px solid rgba(127,127,127,.32);border-radius:8px;background:rgba(127,127,127,.07);margin-bottom:18px}',
		'.sd-status-main{display:flex;align-items:center;gap:8px;min-width:220px}',
		'.sd-dot{width:9px;height:9px;border-radius:50%;display:inline-block;background:#8a8a8a;box-shadow:0 0 0 3px rgba(127,127,127,.15)}',
		'.sd-dot.ok{background:#2f9e44;box-shadow:0 0 0 3px rgba(47,158,68,.18)}',
		'.sd-dot.warn{background:#d68910;box-shadow:0 0 0 3px rgba(214,137,16,.18)}',
		'.sd-dot.bad{background:#c92a2a;box-shadow:0 0 0 3px rgba(201,42,42,.18)}',
		'.sd-status-meta{display:flex;flex-wrap:wrap;gap:4px 18px;font-size:13px;opacity:.8}',
		'.sd-statusbar .sd-spacer{flex:1 1 auto}',
		'.sd-tabs{display:flex;gap:2px;border-bottom:1px solid rgba(127,127,127,.32);margin-bottom:20px;overflow-x:auto}',
		'.sd-tab{appearance:none;border:0;background:transparent;color:inherit;font:inherit;padding:10px 20px;cursor:pointer;border-bottom:3px solid transparent;opacity:.7;white-space:nowrap}',
		'.sd-tab:hover{opacity:1;background:rgba(127,127,127,.07)}',
		'.sd-tab-active{opacity:1;border-bottom-color:#2b7de9;font-weight:600}',
		'.sd-tab:focus{outline:2px solid #2b7de9;outline-offset:-2px}',
		'.sd-pane{display:none}',
		'.sd-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:14px;margin-bottom:16px}',
		'.sd-card{border:1px solid rgba(127,127,127,.28);border-radius:8px;padding:16px;background:rgba(127,127,127,.05);min-width:0}',
		'.sd-kpi-title{font-size:13px;opacity:.7;margin-bottom:8px}',
		'.sd-kpi-value{font-size:30px;line-height:1.2;font-weight:600;font-variant-numeric:tabular-nums}',
		'.sd-kpi-hint{font-size:12px;margin-top:8px}',
		'.sd-muted{opacity:.62}',
		'.sd-panel-title{font-size:16px;font-weight:600;margin:0 0 10px 0}',
		'.sd-rows{display:grid;grid-template-columns:minmax(130px,1fr) minmax(120px,2fr);gap:0}',
		'.sd-row{display:contents}',
		'.sd-row-label,.sd-row-value{padding:7px 0;border-bottom:1px solid rgba(127,127,127,.18)}',
		'.sd-row-label{opacity:.72;padding-right:16px}',
		'.sd-row-value{font-variant-numeric:tabular-nums;overflow-wrap:anywhere}',
		'.sd-disks{display:flex;flex-direction:column;gap:10px}',
		'.sd-disk-row{display:grid;grid-template-columns:minmax(90px,1fr) minmax(120px,2fr) minmax(150px,auto);gap:12px;align-items:center;font-size:13px}',
		'.sd-disk-name{overflow-wrap:anywhere}',
		'.sd-disk-bar{height:10px;border-radius:999px;background:rgba(127,127,127,.2);overflow:hidden}',
		'.sd-disk-fill{display:block;height:100%;background:#2b7de9;border-radius:999px}',
		'.sd-disk-text{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}',
		'.sd-settings-meta{margin-top:18px}',
		'.sd-note{font-size:13px;line-height:1.6;border-left:3px solid #2b7de9;padding:10px 12px;background:rgba(43,125,233,.08);border-radius:0 6px 6px 0;margin-top:14px}',
		'.sd-actions{display:flex;flex-wrap:wrap;gap:10px;margin-top:14px;align-items:center}',
		'.sd-btn{appearance:none;font:inherit;padding:6px 14px;border:1px solid rgba(127,127,127,.45);border-radius:5px;background:rgba(127,127,127,.08);color:inherit;cursor:pointer}',
		'.sd-btn:hover{background:rgba(127,127,127,.16)}',
		'.sd-btn:disabled{opacity:.45;cursor:not-allowed}',
		'.sd-btn-primary{border-color:#2b7de9;color:#2b7de9}',
		'.sd-btn-danger{border-color:#c92a2a;color:#c92a2a}',
		'.sd-form{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:12px 18px}',
		'.sd-field{display:flex;flex-direction:column;gap:5px;min-width:0}',
		'.sd-field label{font-size:13px;opacity:.75}',
		'.sd-field input[type=number],.sd-field input[type=text],.sd-field input[type=datetime-local],.sd-field select{font:inherit;padding:6px 8px;border:1px solid rgba(127,127,127,.4);border-radius:5px;background:transparent;color:inherit;min-width:0}',
		'.sd-field input:focus,.sd-field select:focus{outline:2px solid #2b7de9;outline-offset:0}',
		'.sd-check{display:flex;align-items:center;gap:8px;font-size:14px;padding-top:22px}',
		'.sd-msg{font-size:13px;min-height:20px;margin-top:10px}',
		'.sd-msg.ok{color:#2f9e44}',
		'.sd-msg.bad{color:#c92a2a}',
		'.sd-msg.warn{color:#e8590c}',
		'.sd-chart-card{margin-bottom:16px;padding-bottom:8px}',
		'.sd-chart-head{display:flex;justify-content:space-between;align-items:baseline;gap:12px}',
		'.sd-chart{width:100%;min-height:220px;overflow:visible;position:relative}',
		'.sd-chart-tip{position:absolute;z-index:6;pointer-events:none;display:none;min-width:150px;max-width:300px;padding:8px 10px;border-radius:6px;background:rgba(20,24,30,.94);color:#fff;font-size:12px;line-height:1.5;box-shadow:0 4px 18px rgba(0,0,0,.32)}',
		'.sd-tip-time{font-weight:600;margin-bottom:4px;white-space:nowrap}',
		'.sd-tip-row{display:flex;gap:12px;justify-content:space-between;white-space:nowrap}',
		'.sd-tip-key{overflow:hidden;text-overflow:ellipsis;max-width:190px}',
		'.sd-tip-val{font-variant-numeric:tabular-nums}',
		'.sd-tip-more{opacity:.7}',
		'.sd-table-wrap{overflow:auto;max-height:440px;border:1px solid rgba(127,127,127,.2);border-radius:6px}',
		'.sd-table{width:100%;border-collapse:collapse;font-size:13px;min-width:680px}',
		'.sd-table th,.sd-table td{text-align:left;padding:7px 9px;border-bottom:1px solid rgba(127,127,127,.16);vertical-align:top}',
		'.sd-table th{position:sticky;top:0;background:rgba(127,127,127,.12);font-weight:600;z-index:1}',
		'.sd-table td.sd-num{font-variant-numeric:tabular-nums;text-align:right;white-space:nowrap}',
		'.sd-table td.sd-cmd{max-width:360px;overflow-wrap:anywhere;opacity:.78}',
		'.sd-badge{display:inline-block;border:1px solid rgba(127,127,127,.4);border-radius:999px;padding:1px 8px;font-size:12px}',
		'.sd-toolbar{display:flex;flex-wrap:wrap;gap:10px 14px;align-items:flex-end;margin-bottom:14px}',
		'.sd-toolbar .sd-field{min-width:150px}',
		'.sd-toolbar .sd-field.sd-wide{min-width:220px;flex:1 1 220px}',
		'.sd-chart-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:14px;margin-bottom:16px}',
		'.sd-chart-grid .sd-chart-card{margin-bottom:0}',
		'.sd-mount-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:6px 14px;margin-top:6px}',
		'.sd-mount-option{display:flex;align-items:flex-start;gap:6px;font-size:13px;line-height:1.4}',
		'.sd-mounts-field{border:1px solid rgba(127,127,127,.35);border-radius:8px;padding:10px 12px;margin:0;min-width:0}',
		'.sd-mounts-field legend{padding:0 6px;font-weight:600}',
		'.sd-danger{border-color:rgba(220,38,38,.45)}',
		'.sd-actions{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:10px}',
		'.sd-hidden{display:none !important}',
		'.sd-detail-wrap{overflow-x:auto}',
		'.sd-detail-table{min-width:620px}',
		'.sd-modal-overlay{position:fixed;inset:0;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;z-index:10000;padding:16px}',
		'.sd-modal{background:var(--background-color-high,#fff);color:inherit;border-radius:10px;padding:20px;max-width:440px;width:100%;box-shadow:0 10px 40px rgba(0,0,0,.35)}',
		'.sd-modal h3{margin:0 0 8px}',
		'@media(max-width:600px){.sd-kpi-value{font-size:24px}.sd-tab{padding:9px 14px}.sd-statusbar{align-items:flex-start}.sd-chart{min-height:180px}}'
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

	var shown = 0;
	for (i = 1; i < u.series.length; i++) {
		var s = u.series[i];
		var v = u.data[i] ? u.data[i][idx] : null;

		if (!s || s.show === false || v == null)
			continue;

		if (shown >= 12) {
			tip.appendChild(E('div', { 'class': 'sd-tip-more' }, '…'));
			break;
		}

		row = E('div', { 'class': 'sd-tip-row' }, [
			E('span', { 'class': 'sd-tip-key', 'style': 'color:' + (s.stroke || '#aaa') }, s.label || ''),
			E('span', { 'class': 'sd-tip-val' }, chart_tip_value(v, s))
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
	if (!state.refs.realtime_retry)
		return;
	if (show)
		state.refs.realtime_retry.classList.remove('sd-hidden');
	else
		state.refs.realtime_retry.classList.add('sd-hidden');
}

function schedule_poll(delay) {
	if (state.pollTimer) {
		window.clearTimeout(state.pollTimer);
		state.pollTimer = null;
	}

	if (state.paused)
		return;

	state.pollTimer = window.setTimeout(poll_realtime, delay);
}

function toggle_pause() {
	var btn = state.refs.pause_btn;

	state.paused = !state.paused;
	if (btn) {
		btn.textContent = state.paused ? _('Resume refresh') : _('Pause refresh');
		btn.setAttribute('aria-pressed', state.paused ? 'true' : 'false');
	}

	if (state.paused) {
		if (state.pollTimer) {
			window.clearTimeout(state.pollTimer);
			state.pollTimer = null;
		}
		set_live_message(_('Realtime refresh paused.'), false);
		show_realtime_retry(false);
	}
	else {
		set_live_message('', false);
		schedule_poll(0);
	}
}

function retry_live() {
	if (state.inflight)
		return;
	if (state.paused) {
		state.paused = false;
		if (state.refs.pause_btn) {
			state.refs.pause_btn.textContent = _('Pause refresh');
			state.refs.pause_btn.setAttribute('aria-pressed', 'false');
		}
	}
	state.failures = 0;
	schedule_poll(0);
}

function poll_realtime() {
	if (state.paused)
		return;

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
	var disks = res.disks || [];
	var memPct = mem.total > 0 ? (mem.used / mem.total) * 100 : 0;
	var rootDisk = null;
	var i;

	state.lastLive = res;

	for (i = 0; i < disks.length; i++)
		if (disks[i].mount === '/')
			rootDisk = disks[i];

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

	if (state.refs.kpi_disk)
		state.refs.kpi_disk.textContent = rootDisk ? fmt_pct(rootDisk.used_pct) : '—';
	if (state.refs.kpi_disk_hint)
		state.refs.kpi_disk_hint.textContent = rootDisk
			? fmt_kb(rootDisk.free_kb) + _(' free')
			: _('Root mount point not detected');

	if (state.refs.kpi_proc)
		state.refs.kpi_proc.textContent = res.proc_count != null ? '' + res.proc_count : '—';
	if (state.refs.kpi_proc_hint)
		state.refs.kpi_proc_hint.textContent = res.truncated
			? _('List truncated; showing top processes only')
			: _('Current process count');

	render_disks(disks);
	state.liveProcesses = res.processes || [];
	render_processes();

	push_ring(res.ts, cpu.usage, memPct, rootDisk ? rootDisk.used_pct : null);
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

function push_ring(ts, cpu, mem, disk) {
	var t = Number(ts);
	var d = disk == null ? null : Number(disk);

	if (!t || !isFinite(t))
		return;

	if (state.ring.ts.length && t <= state.ring.ts[state.ring.ts.length - 1])
		return;

	state.ring.ts.push(t);
	state.ring.cpu.push(Number(cpu) || 0);
	state.ring.mem.push(Number(mem) || 0);
	state.ring.disk.push(d != null && isFinite(d) ? d : null);

	while (state.ring.ts.length > 1 && t - state.ring.ts[0] > 300) {
		state.ring.ts.shift();
		state.ring.cpu.shift();
		state.ring.mem.shift();
		state.ring.disk.shift();
	}
}

function update_realtime_charts() {
	if (state.ring.ts.length < 2)
		return;

	[
		[ 'rt_cpu', 'chart_realtime_cpu', state.ring.cpu, _('CPU %'), COLORS[0] ],
		[ 'rt_mem', 'chart_realtime_mem', state.ring.mem, _('Memory %'), COLORS[1] ],
		[ 'rt_disk', 'chart_realtime_disk', state.ring.disk, _('Disk %'), COLORS[2] ]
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

function render_disks(disks) {
	var box = state.refs.disks;

	if (!box)
		return;

	while (box.firstChild)
		box.removeChild(box.firstChild);

	if (!disks.length) {
		box.appendChild(E('div', { 'class': 'sd-muted' }, _('No mount points detected.')));
		return;
	}

	disks.forEach(function(d) {
		box.appendChild(E('div', { 'class': 'sd-disk-row' }, [
			E('span', { 'class': 'sd-disk-name' }, d.mount),
			E('span', { 'class': 'sd-disk-bar', 'aria-hidden': 'true' }, [
				E('span', {
					'class': 'sd-disk-fill',
					'style': 'width:' + Math.max(0, Math.min(100, Number(d.used_pct) || 0)) + '%'
				})
			]),
			E('span', { 'class': 'sd-disk-text' }, fmt_pct(d.used_pct) + ' · ' +
				fmt_kb(d.free_kb) + _(' free'))
		]));
	});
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
		tbody.appendChild(E('tr', {}, [
			E('td', { 'class': 'sd-num' }, '' + p.pid),
			E('td', {}, p.name || '—'),
			E('td', { 'class': 'sd-cmd' }, p.cmd || '—'),
			E('td', { 'class': 'sd-num' }, fmt_pct(p.cpu_pct)),
			E('td', { 'class': 'sd-num' }, fmt_kb(p.rss_kb)),
			E('td', { 'class': 'sd-num' }, fmt_pct(p.mem_pct)),
			E('td', {}, p.state || '—')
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

function render_mount_choices(box, mounts, selected) {
	if (!box)
		return;

	while (box.firstChild)
		box.removeChild(box.firstChild);

	if (!mounts || !mounts.length) {
		box.appendChild(E('div', { 'class': 'sd-muted' }, _('No mount points detected.')));
		return;
	}

	mounts.forEach(function(m) {
		var input = E('input', {
			'type': 'checkbox',
			'value': m.mount
		});

		input.checked = selected.indexOf(m.mount) >= 0;
		input.disabled = !state.canWrite;

		box.appendChild(E('label', { 'class': 'sd-mount-option' }, [
			input,
			E('span', {}, m.mount),
			E('span', { 'class': 'sd-muted' }, (m.fstype || '') + ' · ' + fmt_kb(m.free_kb) + _(' free'))
		]));
	});
}

function selected_mounts(box) {
	var out = [];

	if (!box)
		return out;

	Array.prototype.forEach.call(box.querySelectorAll('input[type="checkbox"]'), function(el) {
		if (el.checked)
			out.push(el.value);
	});

	return out;
}

function update_top_estimate() {
	var el = state.refs.set_top_estimate;

	if (!el)
		return;

	var system = read_int('set_system', 30);
	var process = read_int('set_process', 60);
	var topCpu = read_int('set_topcpu', 10);
	var topMem = read_int('set_topmem', 10);
	var mounts = selected_mounts(state.refs.set_mount_box).length || 1;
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
	if (state.refs.settings_clear)
		state.refs.settings_clear.disabled = !state.canWrite;
	if (state.refs.data_clear_btn)
		state.refs.data_clear_btn.disabled = !state.canWrite;

	if (state.refs.set_mount_box)
		Array.prototype.forEach.call(state.refs.set_mount_box.querySelectorAll('input'), function(el) {
			el.disabled = !state.canWrite;
		});

	if (state.refs.settings_readonly) {
		if (state.canWrite)
			state.refs.settings_readonly.classList.add('sd-hidden');
		else
			state.refs.settings_readonly.classList.remove('sd-hidden');
	}
}

function fill_settings(res) {
	var cfg = res.config || {};
	var selected = Array.isArray(cfg.mounts) ? cfg.mounts.slice() : [ '/' ];

	if (!selected.length)
		selected = [ '/' ];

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
	state.mountOptions = res.mounts || [];

	render_mount_choices(state.refs.set_mount_box, state.mountOptions, selected);
	render_data_mounts();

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
		state.refs.set_defaults.textContent = _('Defaults: realtime 2s · system 30s · process 60s · retention 30 days · 200 MB');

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
	var mounts = selected_mounts(state.refs.set_mount_box);
	var config = {
		enabled: state.refs.set_enabled ? state.refs.set_enabled.checked : true,
		realtime_interval: read_int('set_realtime', 2),
		system_interval: read_int('set_system', 30),
		process_interval: read_int('set_process', 60),
		flush_interval: read_int('set_flush', 60),
		retention_days: read_int('set_retention', 30),
		max_db_mb: read_int('set_maxdb', 200),
		top_cpu: read_int('set_topcpu', 10),
		top_mem: read_int('set_topmem', 10),
		mounts: mounts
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

	if (!config.mounts.length) {
		if (msg) {
			msg.className = 'sd-msg bad';
			msg.textContent = _('At least one mount point is required.');
		}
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
		render_mount_choices(state.refs.set_mount_box, state.mountOptions, res.config.mounts || []);
		render_data_mounts();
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

function render_data_mounts() {
	var box = state.refs.data_mount_box;
	var mounts = state.mountOptions || [];

	if (!box)
		return;

	while (box.firstChild)
		box.removeChild(box.firstChild);

	if (!mounts.length) {
		box.appendChild(E('div', { 'class': 'sd-muted' }, _('No mount points detected.')));
		return;
	}

	mounts.forEach(function(m) {
		var input = E('input', {
			'type': 'checkbox',
			'value': m.mount,
			'change': function() {
				if (this.checked)
					state.dataMountSelected[m.mount] = true;
				else
					delete state.dataMountSelected[m.mount];
			}
		});

		input.checked = !!state.dataMountSelected[m.mount];

		box.appendChild(E('label', { 'class': 'sd-mount-option' }, [
			input,
			E('span', {}, m.mount),
			E('span', { 'class': 'sd-muted' }, (m.fstype || '') + ' · ' + fmt_kb(m.free_kb) + _(' free'))
		]));
	});
}

function selected_data_mounts() {
	var out = [];
	var mounts = state.mountOptions || [];

	for (var i = 0; i < mounts.length; i++)
		if (state.dataMountSelected && state.dataMountSelected[mounts[i].mount])
			out.push(mounts[i].mount);

	return out;
}

function tz_label() {
	var off = -new Date().getTimezoneOffset();
	var sign = off >= 0 ? '+' : '-';
	var abs = Math.abs(off);
	var h = Math.floor(abs / 60);
	var m = abs % 60;

	return 'UTC' + sign + h + (m ? ':' + pad2(m) : '');
}

function init_data_defaults() {
	var params = new URLSearchParams(window.location.search);
	var now = Math.floor(Date.now() / 1000);
	var from = parseInt(params.get('from'), 10);
	var to = parseInt(params.get('to'), 10);
	var selectedMounts = (params.get('mounts') || '').split(',');

	if (!from || !to || from >= to) {
		from = now - 6 * 3600;
		to = now;
	}

	state.dataMountSelected = {};
	selectedMounts.forEach(function(m) {
		var name = m.trim();
		if (name)
			state.dataMountSelected[name] = true;
	});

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
	if (state.refs.data_tz_note)
		state.refs.data_tz_note.textContent = _('Times use the browser time zone') + ' (' + tz_label() + ').';

	render_data_mounts();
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
		state.refs.data_msg.textContent = _('Run a query to view sample details.');
	}
}

function reset_data_filters() {
	state.dataMountSelected = {};
	render_data_mounts();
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
		state.refs.data_msg.textContent = _('Run a query to view sample details.');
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
	var mount_list = selected_data_mounts();
	var mounts = mount_list.join(',');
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
		mounts: mounts,
		process: process,
		resolution: resolution,
		limit: limit
	});

	callHistory(from, to, metrics, mount_list, process, resolution, limit).then(function(res) {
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
			render_detail();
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

	state.detailRows = [];
	state.detailShown = 0;
	if (state.refs.data_detail_body) {
		while (state.refs.data_detail_body.firstChild)
			state.refs.data_detail_body.removeChild(state.refs.data_detail_body.firstChild);
	}
	if (state.refs.data_detail_note)
		state.refs.data_detail_note.textContent = _('Run a query to view sample details.');
	if (state.refs.data_detail_more)
		state.refs.data_detail_more.classList.add('sd-hidden');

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
			cpuSeries.push({ label: s.label ? chart_series_label(s.label) : _('CPU %'), stroke: COLORS[idx % COLORS.length], width: 2, spanGaps: true });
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
	build_detail_rows(res);
	render_detail();
	window.setTimeout(resize_charts, 50);
}

function build_detail_rows(res) {
	var ts = res.timestamps || [];
	var series = res.series || {};
	var rows = [];
	var maxRows = 5000;
	var ti, i, j;

	for (ti = ts.length - 1; ti >= 0 && rows.length < maxRows; ti--) {
		var time = fmt_ts(ts[ti]);

		if (series.cpu && series.cpu[0] && series.cpu[0].data[ti] != null)
			rows.push([ time, _('CPU usage'), 'CPU', fmt_pct(series.cpu[0].data[ti]) ]);

		if (series.memory && series.memory.length) {
			if (series.memory[0] && series.memory[0].data[ti] != null)
				rows.push([ time, _('Memory'), _('Used'), fmt_kb(series.memory[0].data[ti]) ]);
			if (series.memory[1] && series.memory[1].data[ti] != null)
				rows.push([ time, _('Memory'), _('Available'), fmt_kb(series.memory[1].data[ti]) ]);
		}

		if (series.disk) {
			for (var mount in series.disk) {
				var arr = series.disk[mount];
				for (j = 0; j < arr.length; j++) {
					if (arr[j].data[ti] != null)
						rows.push([ time, _('Disk usage'), mount, fmt_pct(arr[j].data[ti]) ]);
				}
			}
		}

		if (series.process) {
			for (i = 0; i < series.process.length; i++) {
				var p = series.process[i];
				var label = (p.name || '—') + ' (' + p.pid + ')';

				if (p.cpu_pct && p.cpu_pct[ti] != null)
					rows.push([ time, _('Process CPU'), label, fmt_pct(p.cpu_pct[ti]) ]);
				if (p.rss_kb && p.rss_kb[ti] != null)
					rows.push([ time, _('Process RSS'), label, fmt_kb(p.rss_kb[ti]) ]);
			}
		}
	}

	state.detailRows = rows;
	state.detailShown = Math.min(100, rows.length);
}

function render_detail() {
	var tbody = state.refs.data_detail_body;
	var note = state.refs.data_detail_note;
	var more = state.refs.data_detail_more;
	var rows = state.detailRows || [];
	var shown = Math.min(state.detailShown || 0, rows.length);

	if (!tbody)
		return;

	while (tbody.firstChild)
		tbody.removeChild(tbody.firstChild);

	if (!rows.length) {
		if (note)
			note.textContent = _('No samples in the selected range.');
		if (more)
			more.classList.add('sd-hidden');
		return;
	}

	for (var i = 0; i < shown; i++) {
		tbody.appendChild(E('tr', {}, [
			E('td', { 'class': 'sd-num' }, rows[i][0]),
			E('td', {}, rows[i][1]),
			E('td', {}, rows[i][2]),
			E('td', { 'class': 'sd-num' }, rows[i][3])
		]));
	}

	if (note)
		note.textContent = _('Showing ') + shown + _(' of ') + rows.length +
			_(' detail rows, newest first.');
	if (more) {
		if (shown < rows.length)
			more.classList.remove('sd-hidden');
		else
			more.classList.add('sd-hidden');
	}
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
			E('td', { 'class': 'sd-num' }, '' + p.pid),
			E('td', {}, p.name || '—'),
			E('td', { 'class': 'sd-cmd' }, p.cmd || '—'),
			E('td', { 'class': 'sd-num' }, fmt_pct(last_value(p.cpu_pct))),
			E('td', { 'class': 'sd-num' }, fmt_kb(last_value(p.rss_kb)))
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

			var other = msg === state.refs.data_msg ? state.refs.settings_clear_msg : state.refs.data_msg;
			if (other)
				other.textContent = '';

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
		refs.kpi_disk = E('div', { 'class': 'sd-kpi-value' }, '—');
		refs.kpi_disk_hint = E('div', { 'class': 'sd-kpi-hint sd-muted' }, _('Waiting for data'));
		refs.kpi_proc = E('div', { 'class': 'sd-kpi-value' }, '—');
		refs.kpi_proc_hint = E('div', { 'class': 'sd-kpi-hint sd-muted' }, _('Waiting for data'));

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

		refs.chart_realtime_cpu = E('div', { 'id': 'sd-chart-rt-cpu', 'class': 'sd-chart' });
		refs.chart_realtime_mem = E('div', { 'id': 'sd-chart-rt-mem', 'class': 'sd-chart' });
		refs.chart_realtime_disk = E('div', { 'id': 'sd-chart-rt-disk', 'class': 'sd-chart' });
		refs.disks = E('div', { 'class': 'sd-disks' });
		refs.realtime_msg = E('div', { 'class': 'sd-msg', 'aria-live': 'polite' }, '');
		refs.realtime_retry = E('button', {
			'type': 'button',
			'class': 'sd-btn sd-hidden',
			'click': function(ev) {
				ev.preventDefault();
				retry_live();
			}
		}, _('Retry now'));
		refs.pause_btn = E('button', {
			'type': 'button',
			'class': 'sd-btn',
			'aria-pressed': 'false',
			'click': function(ev) {
				ev.preventDefault();
				toggle_pause();
			}
		}, _('Pause refresh'));
		refs.live_note = E('span', { 'class': 'sd-muted' }, _('Pausing only suspends browser refresh; history collection continues.'));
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
		refs.proc_count = E('div', { 'class': 'sd-muted' }, _('Showing 0 / 0 matching processes'));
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
				E('div', { 'class': 'sd-card sd-kpi' }, [
					E('div', { 'class': 'sd-kpi-title' }, _('CPU usage')),
					refs.kpi_cpu, refs.kpi_cpu_hint
				]),
				E('div', { 'class': 'sd-card sd-kpi' }, [
					E('div', { 'class': 'sd-kpi-title' }, _('Memory usage')),
					refs.kpi_mem, refs.kpi_mem_hint
				]),
				E('div', { 'class': 'sd-card sd-kpi' }, [
					E('div', { 'class': 'sd-kpi-title' }, _('Root partition usage')),
					refs.kpi_disk, refs.kpi_disk_hint
				]),
				E('div', { 'class': 'sd-card sd-kpi' }, [
					E('div', { 'class': 'sd-kpi-title' }, _('Process count')),
					refs.kpi_proc, refs.kpi_proc_hint
				])
			]),
			E('div', { 'class': 'sd-card' }, [
				E('div', { 'class': 'sd-actions' }, [ refs.pause_btn, refs.realtime_retry ]),
				refs.live_note,
				refs.realtime_msg
			]),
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
				]),
				E('div', { 'class': 'sd-card sd-chart-card' }, [
					E('div', { 'class': 'sd-chart-head' }, [
						E('h3', { 'class': 'sd-panel-title' }, _('Root disk usage, last 5 minutes')),
						E('span', { 'class': 'sd-chart-note sd-muted' }, _('Browser local time'))
					]),
					refs.chart_realtime_disk
				])
			]),
			E('div', { 'class': 'sd-card' }, [
				E('h3', { 'class': 'sd-panel-title' }, _('Mount point usage')),
				refs.disks
			]),
			E('div', { 'class': 'sd-card' }, [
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
								E('th', {}, 'PID'),
								E('th', {}, _('Name')),
								E('th', {}, _('Command line')),
								E('th', {}, _('CPU % (per core)')),
								E('th', {}, _('Memory RSS')),
								E('th', {}, _('Memory %')),
								E('th', {}, _('Status'))
							])
						]),
						refs.proc_body
					])
				]),
				refs.proc_trunc_note,
				refs.proc_count
			])
		]);

		refs.settings_msg = E('div', { 'class': 'sd-msg', 'aria-live': 'polite' }, '');
		refs.settings_readonly = E('div', { 'class': 'sd-note sd-hidden' }, _('Read-only access: saving settings and clearing history are disabled.'));
		refs.set_enabled = E('input', { 'id': 'sd-set-enabled', 'type': 'checkbox' });
		refs.set_realtime = E('input', { 'id': 'sd-set-realtime', 'type': 'number', 'min': '1', 'max': '10' });
		refs.set_system = E('input', { 'id': 'sd-set-system', 'type': 'number', 'min': '10', 'max': '300' });
		refs.set_process = E('input', { 'id': 'sd-set-process', 'type': 'number', 'min': '10', 'max': '600' });
		refs.set_flush = E('input', { 'id': 'sd-set-flush', 'type': 'number', 'min': '30', 'max': '600' });
		refs.set_retention = E('input', { 'id': 'sd-set-retention', 'type': 'number', 'min': '1', 'max': '365' });
		refs.set_maxdb = E('input', { 'id': 'sd-set-maxdb', 'type': 'number', 'min': '5', 'max': '2048' });
		refs.set_topcpu = E('input', { 'id': 'sd-set-topcpu', 'type': 'number', 'min': '3', 'max': '50' });
		refs.set_topmem = E('input', { 'id': 'sd-set-topmem', 'type': 'number', 'min': '3', 'max': '50' });
		refs.set_mount_box = E('div', { 'class': 'sd-mount-grid', 'role': 'group', 'aria-label': _('Monitored mount points') });
		refs.set_mount_list = refs.set_mount_box;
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
		refs.settings_clear_msg = E('div', { 'class': 'sd-msg', 'aria-live': 'polite' }, '');
		refs.settings_clear = E('button', {
			'type': 'button',
			'class': 'sd-btn sd-btn-danger',
			'click': function(ev) {
				ev.preventDefault();
				clear_history(refs.settings_clear_msg);
			}
		}, _('Clear all history'));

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
					]),
					E('fieldset', { 'class': 'sd-field sd-mounts-field' }, [
						E('legend', {}, _('Monitored mount points')),
						E('div', { 'class': 'sd-muted' }, _('Select one or more detected filesystems. Temporary and virtual filesystems are excluded.')),
						refs.set_mount_box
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
			]),
			E('div', { 'class': 'sd-card sd-danger' }, [
				E('h3', { 'class': 'sd-panel-title' }, _('Danger zone')),
				E('p', { 'class': 'sd-muted' }, _('Clear all historical samples. This cannot be undone.')),
				E('div', { 'class': 'sd-actions' }, [ refs.settings_clear ]),
				refs.settings_clear_msg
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
		refs.data_mount_box = E('div', { 'class': 'sd-mount-grid', 'role': 'group', 'aria-label': _('Mount point filter') });
		refs.data_mounts = refs.data_mount_box;
		refs.data_process = E('input', { 'id': 'sd-data-process', 'type': 'text', 'placeholder': _('PID / name / command line, comma separated, up to 8 items') });
		refs.data_msg = E('div', { 'class': 'sd-msg', 'aria-live': 'polite' }, '');
		refs.data_tz_note = E('div', { 'class': 'sd-note' }, '');
		refs.data_proc_note = E('div', { 'class': 'sd-muted' }, '');
		refs.data_proc_body = E('tbody', {});
		refs.data_detail_note = E('div', { 'class': 'sd-muted' }, '');
		refs.data_detail_body = E('tbody', {});
		refs.data_detail_more = E('button', {
			'type': 'button',
			'class': 'sd-btn sd-hidden',
			'click': function(ev) {
				ev.preventDefault();
				state.detailShown += state.detailPage;
				render_detail();
			}
		}, _('Load more'));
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
		refs.data_quick = E('div', { 'class': 'sd-actions' }, [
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
				E('fieldset', { 'class': 'sd-mounts-field' }, [
					E('legend', {}, _('Mount point filter')),
					E('div', { 'class': 'sd-muted' }, _('Leave all unchecked to include all mounts.')),
					refs.data_mount_box
				]),
				E('div', { 'class': 'sd-actions' }, [
					E('label', { 'class': 'sd-check', 'for': 'sd-data-cpu' }, [ refs.data_cpu, _('CPU') ]),
					E('label', { 'class': 'sd-check', 'for': 'sd-data-memory' }, [ refs.data_memory, _('Memory') ]),
					E('label', { 'class': 'sd-check', 'for': 'sd-data-disk' }, [ refs.data_disk, _('Disk') ]),
					E('label', { 'class': 'sd-check', 'for': 'sd-data-proc' }, [ refs.data_proc, _('Processes') ]),
					refs.data_query_btn,
					refs.data_reset_btn,
					refs.data_clear_btn
				]),
				refs.data_tz_note,
				refs.data_msg
			]),
			refs.data_cpu_chart_card,
			refs.data_mem_chart_card,
			refs.data_disk_chart_card,
			refs.data_proc_cpu_chart_card,
			refs.data_proc_mem_chart_card,
			E('div', { 'class': 'sd-card' }, [
				E('h3', { 'class': 'sd-panel-title' }, _('Sample details')),
				refs.data_detail_note,
				E('div', { 'class': 'sd-table-wrap sd-detail-wrap' }, [
					E('table', { 'class': 'sd-table sd-detail-table' }, [
						E('thead', {}, [
							E('tr', {}, [
								E('th', {}, _('Time (descending)')),
								E('th', {}, _('Metric')),
								E('th', {}, _('Object')),
								E('th', {}, _('Value'))
							])
						]),
						refs.data_detail_body
					])
				]),
				E('div', { 'class': 'sd-actions' }, [ refs.data_detail_more ])
			]),
			E('div', { 'class': 'sd-card' }, [
				E('h3', { 'class': 'sd-panel-title' }, _('Process history summary')),
				refs.data_proc_note,
				E('div', { 'class': 'sd-table-wrap' }, [
					E('table', { 'class': 'sd-table' }, [
						E('thead', {}, [
							E('tr', {}, [
								E('th', {}, 'PID'),
								E('th', {}, _('Name')),
								E('th', {}, _('Command line')),
								E('th', {}, _('Latest CPU % (per core)')),
								E('th', {}, _('Latest RSS'))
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
				E('span', { 'class': 'sd-spacer' }),
				E('button', {
					'type': 'button',
					'class': 'sd-btn sd-btn-primary',
					'click': function(ev) {
						ev.preventDefault();
						update_status();
						if (!state.inflight)
							poll_realtime();
					}
				}, _('Refresh'))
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
