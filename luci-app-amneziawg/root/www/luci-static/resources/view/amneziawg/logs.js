'use strict';
'require view';
'require rpc';
'require ui';
'require view/amneziawg/base as base';

/*
 * Runtime log: system log entries related to AmneziaWG, plugin update logs
 * and the current service status.
 */

var callGetLogs = rpc.declare({
	object: 'luci.amneziawg_tools',
	method: 'getLogs',
	params: [ 'lines', 'scope' ],
	expect: { '': {} },
	reject: true
});

var callClearLogs = rpc.declare({
	object: 'luci.amneziawg_tools',
	method: 'clearLogs',
	expect: { '': {} },
	reject: true
});

var callDiag = rpc.declare({
	object: 'luci.amneziawg_tools',
	method: 'diag',
	expect: { '': {} },
	reject: true
});

return view.extend({
	handleSave: null,
	handleSaveApply: null,
	handleReset: null,

	load: function() {
		return callGetLogs(200, 'all').then(function(o) {
			return o || {};
		}).catch(function() {
			return { error: true };
		});
	},

	render: function(data) {
		data = data || {};
		var loadFailed = !!data.error;

		var topbar = E('div', { 'class': 'awg-topbar awg-glass' }, [
			E('div', { 'class': 'awg-logo' }, base.icon('logo')),
			E('div', { 'class': 'awg-topbar-title-wrap' }, [
				E('div', { 'class': 'awg-topbar-title' }, _('Runtime log')),
				E('div', { 'class': 'awg-topbar-sub' }, _('System log, update logs and service status'))
			]),
			E('span', { 'class': 'awg-spacer' }),
			E('span', { 'class': 'awg-badge awg-badge--info' }, base.pluginVersion)
		]);

		var preRun = E('pre', { 'class': 'awg-log', 'id': 'awg-log-run' },
			loadFailed ? _('Unable to load logs.') : (data.logread || _('No AmneziaWG entries in the system log yet.')));
		var preUpdate = E('pre', { 'class': 'awg-log', 'id': 'awg-log-update', 'style': 'display:none' },
			loadFailed ? _('Unable to load logs.') : (data.update_log || _('No update logs yet.')));
		var preStatus = E('pre', { 'class': 'awg-log', 'id': 'awg-log-status', 'style': 'display:none' },
			loadFailed ? _('Unable to load logs.') : (data.status || _('No status available.')));

		var currentTab = 'run';
		var segButtons = [];
		var seg = E('div', { 'class': 'awg-seg awg-log-seg', 'role': 'tablist' }, [
			{ key: 'run', label: _('Runtime log') },
			{ key: 'update', label: _('Update logs') },
			{ key: 'status', label: _('Service status') }
		].map(function(t) {
			var btn = E('button', {
				'type': 'button', 'role': 'tab', 'data-tab': t.key,
				'aria-selected': t.key === 'run' ? 'true' : 'false',
				'class': t.key === 'run' ? 'on' : ''
			}, t.label);
			btn.addEventListener('click', function() { showTab(t.key); });
			segButtons.push(btn);
			return btn;
		}));

		function showTab(key) {
			currentTab = key;
			segButtons.forEach(function(btn) {
				var active = btn.getAttribute('data-tab') === key;
				btn.classList.toggle('on', active);
				btn.setAttribute('aria-selected', active ? 'true' : 'false');
			});
			preRun.style.display = key === 'run' ? '' : 'none';
			preUpdate.style.display = key === 'update' ? '' : 'none';
			preStatus.style.display = key === 'status' ? '' : 'none';
		}

		var refreshBtn = E('button', {
			'class': 'btn cbi-button cbi-button-neutral', 'type': 'button'
		}, [ base.icon('refresh'), ' ', _('Refresh') ]);
		var clearBtn = E('button', {
			'class': 'btn cbi-button cbi-button-neutral', 'type': 'button'
		}, [ base.icon('x'), ' ', _('Clear update logs') ]);
		var exportBtn = E('button', {
			'class': 'btn cbi-button cbi-button-neutral', 'type': 'button'
		}, [ base.icon('download'), ' ', _('Export diag') ]);

		var busy = false;

		function fetchLogs(notify) {
			if (busy)
				return Promise.resolve();
			busy = true;
			refreshBtn.disabled = true;
			return callGetLogs(200, 'all').then(function(o) {
				o = o || {};
				preRun.textContent = o.logread || _('No AmneziaWG entries in the system log yet.');
				preUpdate.textContent = o.update_log || _('No update logs yet.');
				preStatus.textContent = o.status || _('No status available.');
				if (notify)
					base.notify(_('Refreshed'), 'info');
			}).catch(function() {
				if (notify)
					base.notify(_('Refresh failed'), 'danger');
			}).then(function() {
				busy = false;
				refreshBtn.disabled = false;
			});
		}

		refreshBtn.addEventListener('click', function() { return fetchLogs(true); });

		clearBtn.addEventListener('click', function() {
			if (busy)
				return Promise.resolve();
			busy = true;
			clearBtn.disabled = true;
			return callClearLogs().then(function(res) {
				if (!res || !res.ok)
					throw new Error('clear');
				base.notify(_('Update logs cleared.'), 'info');
				return callGetLogs(200, 'logs').then(function(o) {
					o = o || {};
					preRun.textContent = o.logread || _('No AmneziaWG entries in the system log yet.');
					preUpdate.textContent = o.update_log || _('No update logs yet.');
				});
			}).catch(function() {
				base.notify(_('Clear logs failed.'), 'danger');
			}).then(function() {
				busy = false;
				clearBtn.disabled = false;
			});
		});

		var exporting = false;
		exportBtn.addEventListener('click', function() {
			if (exporting)
				return Promise.resolve();
			exporting = true;
			exportBtn.disabled = true;
			return callDiag().then(function(res) {
				var text = (res && res.text) || '';
				if (!text) {
					base.notify(_('Empty diagnostic output.'), 'warning');
					return;
				}
				var blob = new Blob([ text ], { 'type': 'text/plain' });
				var a = document.createElement('a');
				a.href = URL.createObjectURL(blob);
				a.download = 'amneziawg-diag.txt';
				document.body.appendChild(a);
				a.click();
				setTimeout(function() {
					URL.revokeObjectURL(a.href);
					if (a.parentNode)
						a.parentNode.removeChild(a);
				}, 500);
				base.notify(_('Diagnostics exported.'), 'info');
			}).catch(function() {
				base.notify(_('Export failed.'), 'danger');
			}).then(function() {
				exporting = false;
				exportBtn.disabled = false;
			});
		});

		var card = E('section', { 'class': 'awg-card awg-glass awg-log-card' }, [
			E('div', { 'class': 'awg-install-head' }, [
				E('h3', {}, [ base.icon('logs'), ' ', _('Log center') ])
			]),
			E('p', { 'class': 'awg-card-desc' }, _('Runtime and update logs, plus service status.')),
			seg,
			E('div', { 'class': 'awg-toolbar awg-log-actions' }, [ refreshBtn, clearBtn, exportBtn ]),
			preRun,
			preUpdate,
			preStatus
		]);

		return base.pageRoot([
			E('div', { 'class': 'awg-shell' }, [
				E('div', { 'class': 'awg-wrap' }, [
					topbar,
					E('main', { 'class': 'awg-main' }, [ card ]),
					base.versionFooter()
				])
			])
		]);
	}
});
