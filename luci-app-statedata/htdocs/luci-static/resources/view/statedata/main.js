'use strict';
'require view';
'require rpc';
'require uci';

var callStatus = rpc.declare({
	object: 'luci.statedata',
	method: 'status',
	expect: {
		running: false,
		last_sample: null,
		version: '',
		db_path: ''
	}
});

var activeRoot = null;

function pad2(n) {
	return n < 10 ? '0' + n : '' + n;
}

function fmt_ts(ts) {
	var d;

	if (!ts)
		return _('暂无');

	d = new Date(ts * 1000);
	if (isNaN(d.getTime()))
		return _('暂无');

	return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
		' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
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

function activate(root, name) {
	var buttons, panes, i;

	if (!root)
		return;

	buttons = root.querySelectorAll('.sd-tab');
	for (i = 0; i < buttons.length; i++) {
		if (buttons[i].getAttribute('data-tab') === name) {
			buttons[i].setAttribute('aria-selected', 'true');
			buttons[i].className = 'sd-tab sd-tab-active';
		}
		else {
			buttons[i].setAttribute('aria-selected', 'false');
			buttons[i].className = 'sd-tab';
		}
	}

	panes = root.querySelectorAll('.sd-pane');
	for (i = 0; i < panes.length; i++)
		panes[i].style.display = panes[i].id === 'sd-pane-' + name ? '' : 'none';
}

function on_hash_change() {
	activate(activeRoot, get_tab());
}

window.addEventListener('hashchange', on_hash_change);

function tab_button(name, label) {
	return E('button', {
		'type': 'button',
		'class': 'sd-tab',
		'role': 'tab',
		'data-tab': name,
		'aria-selected': 'false',
		'aria-controls': 'sd-pane-' + name,
		'click': function(ev) {
			var target = '#' + name;

			ev.preventDefault();
			if (window.location.hash === target)
				activate(activeRoot, name);
			else
				window.location.hash = target;
		}
	}, label);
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

function style_node() {
	return E('style', { 'type': 'text/css' }, [
		'.sd-app{max-width:1100px}',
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
		'.sd-note{font-size:13px;line-height:1.6;border-left:3px solid #2b7de9;padding:10px 12px;background:rgba(43,125,233,.08);border-radius:0 6px 6px 0;margin-top:14px}',
		'.sd-actions{display:flex;flex-wrap:wrap;gap:10px;margin-top:14px}',
		'.sd-btn{appearance:none;font:inherit;padding:6px 14px;border:1px solid rgba(127,127,127,.45);border-radius:5px;background:rgba(127,127,127,.08);color:inherit;cursor:pointer}',
		'.sd-btn:hover{background:rgba(127,127,127,.16)}',
		'.sd-btn:disabled{opacity:.45;cursor:not-allowed}',
		'.sd-btn-primary{border-color:#2b7de9;color:#2b7de9}',
		'@media(max-width:600px){.sd-kpi-value{font-size:24px}.sd-tab{padding:9px 14px}.sd-statusbar{align-items:flex-start}}'
	].join('\n'));
}

return view.extend({
	load: function() {
		return uci.load('statedata').catch(function() {
			return null;
		});
	},

	render: function() {
		var dot, statusText, lastText, versionText, dbText, dataDbText, refreshBtn;
		var realtime, settings, data;
		var root;

		var status = function() {
			statusText.textContent = _('正在检测…');
			dot.className = 'sd-dot warn';

			return callStatus().then(function(res) {
				var last = res.last_sample || null;
				var age = last ? (Math.floor(Date.now() / 1000) - last) : null;
				var fresh = age !== null && age >= 0 && age <= 15;

				dot.className = 'sd-dot ' + (fresh ? 'ok' : (last ? 'warn' : 'bad'));
				statusText.textContent = fresh
					? _('采集器运行中')
					: (last ? _('采集器心跳已过期') : _('采集器未运行'));
				lastText.textContent = last
					? fmt_ts(last) + (age !== null ? ' · ' + age + _(' 秒前') : '')
					: _('暂无数据');
				versionText.textContent = res.version || '—';
				dbText.textContent = res.db_path || get_opt('db_path', '/etc/statedata/statedata.db');
				dataDbText.textContent = dbText.textContent;
			}).catch(function() {
				dot.className = 'sd-dot bad';
				statusText.textContent = _('后端不可用');
				lastText.textContent = '—';
				versionText.textContent = '—';
				dbText.textContent = get_opt('db_path', '/etc/statedata/statedata.db');
				dataDbText.textContent = dbText.textContent;
			});
		};

		dot = E('span', { 'class': 'sd-dot warn', 'aria-hidden': 'true' });
		statusText = E('strong', {}, _('正在检测…'));
		lastText = E('span', {}, _('暂无数据'));
		versionText = E('span', {}, '—');
		dbText = E('span', {}, get_opt('db_path', '/etc/statedata/statedata.db'));
		dataDbText = E('span', {}, get_opt('db_path', '/etc/statedata/statedata.db'));
		refreshBtn = E('button', {
			'type': 'button',
			'class': 'sd-btn sd-btn-primary',
			'click': function(ev) {
				ev.preventDefault();
				status();
			}
		}, _('刷新'));

		realtime = E('div', {
			'id': 'sd-pane-realtime',
			'class': 'sd-pane',
			'role': 'tabpanel',
			'aria-labelledby': 'sd-tab-realtime'
		}, [
			E('div', { 'class': 'sd-grid' }, [
				kpi(_('CPU 使用率'), '—', _('等待采集器指标接入')),
				kpi(_('内存使用率'), '—', _('等待采集器指标接入')),
				kpi(_('磁盘使用率'), '—', _('等待采集器指标接入'))
			]),
			E('div', { 'class': 'sd-card' }, [
				E('h3', { 'class': 'sd-panel-title' }, _('采集器状态')),
				E('div', { 'class': 'sd-rows' }, [
					row(_('采集器版本'), versionText),
					row(_('数据库路径'), dbText)
				]),
				E('div', { 'class': 'sd-note' },
					_('当前为 M0 基础框架：已接通服务、rpcd 后端与三页签界面。CPU、内存、磁盘指标、进程列表与历史曲线将在 M1/M3 接入。'))
			])
		]);

		settings = E('div', {
			'id': 'sd-pane-settings',
			'class': 'sd-pane',
			'role': 'tabpanel',
			'aria-labelledby': 'sd-tab-settings'
		}, [
			E('div', { 'class': 'sd-card' }, [
				E('h3', { 'class': 'sd-panel-title' }, _('采样与保留（只读预览）')),
				E('div', { 'class': 'sd-rows' }, [
					row(_('实时刷新间隔'), get_opt('realtime_interval', '2') + _(' 秒')),
					row(_('系统采样间隔'), get_opt('system_interval', '30') + _(' 秒')),
					row(_('进程采样间隔'), get_opt('process_interval', '60') + _(' 秒')),
					row(_('落盘间隔'), get_opt('flush_interval', '60') + _(' 秒')),
					row(_('历史保留'), get_opt('retention_days', '30') + _(' 天')),
					row(_('数据库上限'), get_opt('max_db_mb', '200') + ' MB'),
					row(_('Top CPU 进程'), get_opt('top_cpu', '10')),
					row(_('Top 内存进程'), get_opt('top_mem', '10')),
					row(_('监控挂载点'), get_opt('mounts', '/'))
				]),
				E('div', { 'class': 'sd-note' },
					_('设置编辑与保存将在 M2 接入。当前值来自 /etc/config/statedata，修改后由采集服务在下次启动时读取。'))
			])
		]);

		data = E('div', {
			'id': 'sd-pane-data',
			'class': 'sd-pane',
			'role': 'tabpanel',
			'aria-labelledby': 'sd-tab-data'
		}, [
			E('div', { 'class': 'sd-card' }, [
				E('h3', { 'class': 'sd-panel-title' }, _('历史数据')),
				E('div', { 'class': 'sd-rows' }, [
					row(_('数据库路径'), dataDbText),
					row(_('保留策略'), get_opt('retention_days', '30') + _(' 天 / ') + get_opt('max_db_mb', '200') + ' MB'),
					row(_('采样粒度'), _('实时 2 秒 · 系统 30 秒 · 进程 60 秒')),
					row(_('历史范围'), _('最多 366 天'))
				]),
				E('div', { 'class': 'sd-actions' }, [
					E('button', { 'type': 'button', 'class': 'sd-btn', 'disabled': true }, _('导出 CSV')),
					E('button', { 'type': 'button', 'class': 'sd-btn', 'disabled': true }, _('清空历史'))
				]),
				E('div', { 'class': 'sd-note' },
					_('历史查询、分辨率聚合、CSV 导出与手动清空将在 M3 接入。当前不会写入数据库。'))
			])
		]);

		root = E('div', { 'class': 'cbi-map sd-app' }, [
			style_node(),
			E('h2', {}, _('StateData 运行监控')),
			E('p', { 'class': 'sd-lead' }, _('CPU、内存、磁盘与进程的实时与历史监控。')),
			E('div', { 'class': 'sd-statusbar' }, [
				E('div', { 'class': 'sd-status-main' }, [ dot, statusText ]),
				E('div', { 'class': 'sd-status-meta' }, [
					E('span', {}, [ _('最后心跳：'), lastText ])
				]),
				E('span', { 'class': 'sd-spacer' }),
				refreshBtn
			]),
			E('div', { 'class': 'sd-tabs', 'role': 'tablist', 'aria-label': _('StateData 页面') }, [
				tab_button('realtime', _('实时')),
				tab_button('settings', _('设置')),
				tab_button('data', _('数据'))
			]),
			realtime,
			settings,
			data
		]);

		activeRoot = root;
		window.setTimeout(function() {
			activate(root, get_tab());
			status();
		}, 0);

		return root;
	}
});
