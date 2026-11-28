'use strict';
'require view';
'require rpc';
'require poll';
'require ui';

var callGetStatus = rpc.declare({
	object: 'luci.wrtbox',
	method: 'get_status'
});

var callServiceAction = rpc.declare({
	object: 'luci.wrtbox',
	method: 'service_action',
	params: ['action']
});

function formatBytesKB(kb) {
	if (kb == null || isNaN(kb)) return '-';
	if (kb >= 1024 * 1024) return (kb / (1024 * 1024)).toFixed(2) + ' GB';
	if (kb >= 1024) return (kb / 1024).toFixed(1) + ' MB';
	return kb + ' KB';
}

function buildPanelUrl(st) {
	var sum = (st && st.active_summary) || {};
	if (sum.api_port) {
		var rawApiHost = (sum.api_host || '').trim();
		var apiHost = (!rawApiHost || rawApiHost === '0.0.0.0' || rawApiHost === '::' || rawApiHost === '[::]' || rawApiHost === '127.0.0.1')
			? window.location.hostname
			: rawApiHost.replace(/^\[|\]$/g, '');
		var apiPort = sum.api_port;
		var apiSecret = sum.api_secret || '';
		return 'http://' + apiHost + ':' + apiPort + '/dashboard/'
			+ (apiSecret ? ('?secret=' + encodeURIComponent(apiSecret)) : '')
			+ '#/groups';
	}

	if (sum.clash_port) {
		var rawHost = (sum.clash_host || '').trim();
		var host = (!rawHost || rawHost === '0.0.0.0' || rawHost === '::' || rawHost === '[::]' || rawHost === '127.0.0.1')
			? window.location.hostname
			: rawHost.replace(/^\[|\]$/g, '');
		var port = sum.clash_port;
		var secret = sum.clash_secret || '';
		var url = 'http://' + host + ':' + port + '/ui/';
		if (secret) {
			url += '?hostname=' + encodeURIComponent(host)
				+ '&port=' + encodeURIComponent(String(port))
				+ '&secret=' + encodeURIComponent(secret);
		}
		return url;
	}

	return 'http://' + window.location.hostname + ':9191/dashboard/#/groups';
}

return view.extend({
	overviewContainerEl: null,
	panelBtnEl: null,
	currentPanelUrl: '',
	serviceBusy: false,
	serviceAction: null,
	serviceBtns: null,
	currentStatus: null,

	load: function() {
		return callGetStatus();
	},

	setButtonsLoading: function(activeAction) {
		var self = this;
		if (!this.serviceBtns) return;
		var labels = {
			start: { idle: _('Start'), busy: _('Starting...') },
			stop: { idle: _('Stop'), busy: _('Stopping...') },
			restart: { idle: _('Restart'), busy: _('Restarting...') }
		};
		['start', 'stop', 'restart'].forEach(function(act) {
			var btn = self.serviceBtns[act];
			if (!btn) return;
			btn.innerHTML = '';
			if (activeAction) {
				btn.disabled = true;
				if (act === activeAction) {
					btn.classList.add('is-loading');
					btn.appendChild(E('span', { 'class': 'wrtbox-spinner' }));
					btn.appendChild(document.createTextNode(labels[act].busy));
				} else {
					btn.classList.remove('is-loading');
					btn.style.opacity = '0.55';
					btn.textContent = labels[act].idle;
				}
			} else {
				btn.disabled = false;
				btn.style.opacity = '';
				btn.classList.remove('is-loading');
				btn.textContent = labels[act].idle;
			}
		});
	},

	handleServiceAction: function(action) {
		var self = this;
		if (this.serviceBusy) return;
		if (action === 'start' || action === 'restart') {
			var startError = this.getStartError();
			if (startError) {
				ui.addNotification(null, E('p', {}, startError), 'error');
				return;
			}
		}
		this.serviceBusy = true;
		this.serviceAction = action;
		this.setButtonsLoading(action);

		// Instantly update UI status to busy state
		var heroBar = document.getElementById('ov-hero-bar');
		var statusLine = document.getElementById('ov-service-status-line');
		if (heroBar && statusLine) {
			var busyLabels = { start: _('Starting...'), stop: _('Stopping...'), restart: _('Restarting...') };
			heroBar.classList.remove('is-stopped');
			heroBar.classList.add('is-busy');
			statusLine.innerHTML = '';
			statusLine.appendChild(E('span', { 'class': 'ov-dot' }));
			statusLine.appendChild(E('span', { 'class': 'ov-status-text', 'style': 'color:var(--warning,#fb6340);' }, busyLabels[action] || _('Processing...')));
		}

		var attempts = 0;
		function waitForServiceState() {
			return self.refreshStatus().then(function() {
				if (!self.serviceAction) return;
				if (++attempts >= 30) {
					self.serviceAction = null;
					ui.addNotification(null, E('p', {}, _('Service did not reach the requested state. Check the system log.')), 'error');
					return self.refreshStatus();
				}
				return new Promise(function(resolve) { setTimeout(resolve, 500); }).then(waitForServiceState);
			});
		}

		return callServiceAction(action).then(function(res) {
			if (!res || !res.ok) {
				var errors = {
					core_missing: _('Core binary is missing or not executable. Install it first.'),
					config_missing: _('No configuration is available. Select or add a profile first.'),
					service_start_failed: _('The service failed to start. Check the system log.'),
					service_action_failed: _('The service action failed. Check the system log.')
				};
				throw new Error((res && errors[res.error]) || (res && res.error) || _('Failed'));
			}
			return waitForServiceState();
		}).catch(function(err) {
			self.serviceAction = null;
			ui.addNotification(null, E('p', {}, _('Failed: %s').format(err.message || String(err))), 'error');
			return self.refreshStatus().then(function() {
				return null;
			}).catch(function(refreshErr) {
				console.error('Failed to refresh WRTBox service status:', refreshErr);
			});
		}).then(function() {
			self.serviceAction = null;
			self.serviceBusy = false;
			self.setButtonsLoading(null);
		});
	},

	renderOverviewContent: function(st, pendingAction) {
		var self = this;
		if (!this.overviewContainerEl) return;
		this.currentStatus = st;

		var panelUrl = buildPanelUrl(st);
		this.currentPanelUrl = panelUrl;
		if (this.panelBtnEl) {
			this.panelBtnEl.href = panelUrl || '#';
		}

		var isRunning = !!st.running;
		var pid = st.pid;
		var mem = formatBytesKB(st.memory_kb);
		var pendingLabels = { start: _('Starting...'), stop: _('Stopping...'), restart: _('Restarting...') };
		var isBusy = !!pendingAction;

		var statusDot = E('span', { 'class': 'ov-dot' });
		var statusText = isBusy ? pendingLabels[pendingAction] : (isRunning ? _('Running') : _('Stopped'));
		var statusTextColor = isRunning ? 'var(--success,#2dce89)' : 'var(--danger,#f5365c)';
		var statusChildren = [statusDot, E('span', { 'class': 'ov-status-text', 'style': 'color:' + (isBusy ? 'var(--warning,#fb6340)' : statusTextColor) + ';' }, statusText)];
		if (isRunning && pid) {
			statusChildren.push(E('span', { 'class': 'ov-meta-pill' }, 'PID ' + pid));
			statusChildren.push(E('span', { 'class': 'ov-meta-pill' }, _('RAM: %s').format(mem)));
		}

		var heroBar = E('div', {
			'id': 'ov-hero-bar',
			'class': 'ov-hero' + (isBusy ? ' is-busy' : (isRunning ? '' : ' is-stopped'))
		}, [
			E('div', { 'class': 'ov-hero-left' }, [
				E('div', { 'id': 'ov-service-status-line', 'class': 'ov-status-line' }, statusChildren)
			]),
			E('div', { 'class': 'ov-actions' }, [
				this.serviceBtns.start,
				this.serviceBtns.stop,
				this.serviceBtns.restart,
				this.panelBtnEl
			])
		]);

		var coreVersionHtml = st.core_exists
			? E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;' }, [
				E('span', { 'style': 'color:#2ecc71;' }, st.core_version || st.core_tag || _('Installed')),
				st.core_channel === 'prerelease'
					? E('span', { 'class': 'badge badge-orange', 'style': 'margin:0;' }, _('Testing'))
					: E('span', { 'class': 'badge badge-green', 'style': 'margin:0;' }, _('Stable'))
			])
			: E('span', { 'style': 'color:#e67e22;' }, _('Not Installed'));

		var modesEl = E('span', {}, '-');
		if (st.active_summary && st.active_summary.modes && st.active_summary.modes.length > 0) {
			modesEl = E('div', { 'class': 'ov-chip-row' }, st.active_summary.modes.map(function(m) {
				return E('span', { 'class': 'ov-chip' }, m);
			}));
		}

		var gridEl = E('div', { 'class': 'ov-grid' }, [
			E('div', { 'class': 'ov-cell' }, [
				E('div', { 'class': 'ov-cell-label' }, _('Core Version')),
				coreVersionHtml
			]),
			E('div', { 'class': 'ov-cell' }, [
				E('div', { 'class': 'ov-cell-label' }, _('System Architecture')),
				E('div', { 'class': 'ov-cell-value' }, st.arch || '-'),
				E('div', { 'class': 'ov-cell-sub' }, _('Free: %s').format(formatBytesKB(st.free_kb)))
			]),
			E('div', { 'class': 'ov-cell' }, [
				E('div', { 'class': 'ov-cell-label' }, _('Profile')),
				E('div', { 'class': 'ov-cell-value' }, st.active_profile_name ? st.active_profile_name : E('em', {}, _('None')))
			]),
			E('div', { 'class': 'ov-cell' }, [
				E('div', { 'class': 'ov-cell-label' }, _('Inbounds')),
				modesEl
			])
		]);

		this.overviewContainerEl.innerHTML = '';
		this.overviewContainerEl.appendChild(heroBar);
		this.overviewContainerEl.appendChild(gridEl);
	},

	getStartError: function() {
		var st = this.currentStatus || {};
		if (!st.core_exists && (st.core_path || '').indexOf('/tmp/') !== 0)
			return _('Core binary is missing or not executable. Install it first.');
		if (!st.config_available)
			return _('No configuration is available. Select or add a profile first.');
		return null;
	},

	refreshStatus: function() {
		var self = this;
		return callGetStatus().then(function(st) {
			st = st || {};
			var reachedState = self.serviceAction === 'stop' ? !st.running : !!st.running;
			if (self.serviceAction && reachedState) {
				self.serviceAction = null;
			}
			self.renderOverviewContent(st, self.serviceAction);
		});
	},

	render: function(st) {
		var self = this;
		st = st || {};

		var styleEl = E('style', {}, [
			'@keyframes wrtbox-spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }',
			'.wrtbox-btn { display:inline-flex; align-items:center; justify-content:center; gap:6px; transition: transform 0.12s ease, opacity 0.15s ease; }',
			'.wrtbox-btn:active:not(:disabled) { transform: scale(0.95); }',
			'.wrtbox-btn.is-loading { opacity:0.88; cursor:wait; }',
			'.wrtbox-spinner { width:12px; height:12px; border:2px solid currentColor; border-top-color:transparent; border-radius:50%; display:inline-block; animation:wrtbox-spin 0.7s linear infinite; }',
			'.wrtbox-overview { --wrtbox-card: var(--wb-surface); --wrtbox-muted: var(--wb-muted); --wrtbox-border: var(--wb-border); }',
			'.wrtbox-overview .page-title-bar { margin: 0; padding: 0; font-size: 20px; font-weight: 700; color: var(--wb-foreground); }',
			'.wrtbox-overview .cbi-section { margin: 0; overflow: hidden; border: 1px solid var(--wrtbox-border); border-radius: var(--wb-radius); background: var(--wrtbox-card); box-shadow: var(--wb-shadow); }',
			'.ov-hero { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 16px; min-height: 76px; padding: 18px 20px; border-bottom: 1px solid var(--wrtbox-border); background: var(--wb-surface-soft); }',
			'.ov-hero.is-stopped { background: color-mix(in srgb, var(--danger, #f5365c) 6%, var(--wrtbox-card)); }',
			'.ov-hero.is-busy { background: color-mix(in srgb, var(--warning, #fb6340) 8%, var(--wrtbox-card)); }',
			'.ov-hero-left { display: flex; flex-direction: column; gap: 6px; }',
			'.ov-status-line { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; }',
			'.ov-dot { width: 10px; height: 10px; border-radius: 50%; background: var(--success, #2dce89); box-shadow: 0 0 0 4px color-mix(in srgb, var(--success, #2dce89) 20%, transparent); flex-shrink: 0; }',
			'.ov-hero.is-stopped .ov-dot { background: var(--danger, #f5365c); box-shadow: 0 0 0 4px color-mix(in srgb, var(--danger, #f5365c) 20%, transparent); }',
			'.ov-hero.is-busy .ov-dot { background: var(--warning, #fb6340); box-shadow: 0 0 0 4px color-mix(in srgb, var(--warning, #fb6340) 20%, transparent); }',
			'.ov-status-text { font-size: 16px; font-weight: 700; color: var(--success, #2dce89); }',
			'.ov-hero.is-stopped .ov-status-text { color: var(--danger, #f5365c); }',
			'.ov-hero.is-busy .ov-status-text { color: var(--warning, #fb6340); }',
			'.ov-meta-pill { display: inline-flex; align-items: center; padding: 3px 9px; border-radius: var(--radius-pill, 999px); font-size: 12px; background: var(--wb-surface-inset); border: 1px solid var(--wrtbox-border); color: var(--wrtbox-muted); }',
			'.ov-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }',
			'.ov-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }',
			'.ov-cell { min-height: 92px; padding: 16px 20px; border-bottom: 1px solid var(--wrtbox-border); border-right: 1px solid var(--wrtbox-border); display: flex; flex-direction: column; gap: 8px; }',
			'.ov-cell:nth-child(2n) { border-right: none; }',
			'.ov-cell:nth-last-child(-n+2) { border-bottom: none; }',
			'.ov-cell-label { font-size: 12px; font-weight: 600; color: var(--wrtbox-muted); }',
			'.ov-cell-value { font-size: 15px; font-weight: 650; color: var(--wb-foreground); word-break: break-word; }',
			'.ov-cell-sub { font-size: 12px; color: var(--wrtbox-muted); line-height: 1.45; }',
			'.ov-chip-row { display: flex; flex-wrap: wrap; gap: 6px; }',
			'.ov-chip { display: inline-flex; align-items: center; padding: 4px 10px; border-radius: var(--radius-control, 6px); font-size: 12px; font-weight: 600; font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; background: color-mix(in srgb, var(--wb-primary) 16%, var(--wrtbox-card)); border: 1px solid color-mix(in srgb, var(--wb-primary) 36%, var(--wrtbox-border)); color: var(--wb-primary); }',
			'.badge { display: inline-block; padding: 2px 8px; border-radius: 3px; font-size: 11px; font-weight: 500; color: #fff; }',
			'.badge-green { background: var(--success-bg, var(--success, #2dce89)); }',
			'.badge-orange { background: var(--warning-bg, var(--warning, #fb6340)); }',
			'@media (max-width: 720px) { .wrtbox-overview .page-title-bar { margin-bottom: 0.25rem; } .ov-hero { align-items: flex-start; padding: 16px; } .ov-actions { width: 100%; } .ov-actions .wrtbox-btn { flex: 1 1 auto; } .ov-grid { grid-template-columns: 1fr; } .ov-cell { min-height: 0; border-right: none; border-bottom: 1px solid var(--wrtbox-border) !important; } .ov-cell:last-child { border-bottom: none !important; } }'
		].join('\n'));

		this.serviceBtns = {
			start: E('button', {
				'type': 'button',
				'class': 'cbi-button cbi-button-positive wrtbox-btn',
				'click': function() { self.handleServiceAction('start'); }
			}, _('Start')),
			stop: E('button', {
				'type': 'button',
				'class': 'cbi-button cbi-button-negative wrtbox-btn',
				'click': function() { self.handleServiceAction('stop'); }
			}, _('Stop')),
			restart: E('button', {
				'type': 'button',
				'class': 'cbi-button cbi-button-apply wrtbox-btn',
				'click': function() { self.handleServiceAction('restart'); }
			}, _('Restart'))
		};

		this.panelBtnEl = E('a', {
			'id': 'wrtbox-panel-btn',
			'class': 'cbi-button cbi-button-action wrtbox-btn',
			'href': '#',
			'target': '_blank',
			'rel': 'noopener noreferrer',
			'style': 'text-decoration:none;white-space:nowrap;',
			'mousedown': function() {
				if (self.currentPanelUrl) self.panelBtnEl.href = self.currentPanelUrl;
			},
			'click': function(ev) {
				if (!self.currentPanelUrl || !/^https?:\/\//i.test(self.currentPanelUrl)) {
					ev.preventDefault();
					return;
				}
				self.panelBtnEl.href = self.currentPanelUrl;
			}
		}, _('Open Panel'));

		this.overviewContainerEl = E('div', { 'class': 'cbi-section' }, []);

		this.renderOverviewContent(st);

		poll.add(function() {
			return self.refreshStatus();
		}, 5);

		return E('div', { 'class': 'cbi-map wrtbox-overview' }, [
			styleEl,
			E('link', { 'rel': 'stylesheet', 'href': L.resource('view/wrtbox/common.css') }),
			E('h2', { 'class': 'page-title-bar' }, _('Status')),
			this.overviewContainerEl
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
