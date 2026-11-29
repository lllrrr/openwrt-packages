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

function loadStylesheet() {
	if (document.getElementById('wrtbox-theme-style')) return;
	var link = document.createElement('link');
	link.id = 'wrtbox-theme-style';
	link.rel = 'stylesheet';
	link.href = '/luci-static/resources/wrtbox.css';
	document.head.appendChild(link);
}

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
			if (activeAction) {
				btn.disabled = true;
				btn.textContent = act === activeAction ? labels[act].busy : labels[act].idle;
			} else {
				btn.disabled = false;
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
		var statusLine = document.getElementById('ov-service-status-line');
		if (statusLine) {
			var busyLabels = { start: _('Starting...'), stop: _('Stopping...'), restart: _('Restarting...') };
			statusLine.textContent = busyLabels[action] || _('Processing...');
			statusLine.className = 'wrtbox-status-badge wrtbox-status-busy';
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
		if (!this.overviewContainerEl) return;
		this.currentStatus = st;
		loadStylesheet();

		var panelUrl = buildPanelUrl(st);
		this.currentPanelUrl = panelUrl;
		if (this.panelBtnEl) {
			this.panelBtnEl.href = panelUrl || '#';
		}

		var sum = st.active_summary || {};
		var modes = (sum.modes && sum.modes.length) ? sum.modes : [];
		var isRunning = !!st.running;
		var isBusy = !!pendingAction;
		var pendingLabels = { start: _('Starting...'), stop: _('Stopping...'), restart: _('Restarting...') };
		var statusText = isBusy ? (pendingLabels[pendingAction] || _('Processing...')) : (isRunning ? _('Running') : _('Stopped'));
		var statusClass = isBusy ? 'wrtbox-status-busy'
			: (isRunning ? 'wrtbox-status-running' : 'wrtbox-status-stopped');
		var statusBadge = E('span', {
			'id': 'ov-service-status-line',
			'class': 'wrtbox-status-badge ' + statusClass
		}, statusText);

		var statusChips = E('div', { 'class': 'wrtbox-chips' });
		if (isRunning && st.pid) statusChips.appendChild(E('span', { 'class': 'wrtbox-chip' }, 'PID ' + st.pid));
		statusChips.appendChild(E('span', { 'class': 'wrtbox-chip' }, _('RAM: %s').format(isRunning ? formatBytesKB(st.memory_kb) : '-')));

		var coreVersionText = st.core_exists
			? (st.core_version || st.core_tag || _('Installed'))
			: _('Not Installed');
		var channelPill = E('span', {
			'class': 'wrtbox-pill ' + (st.core_channel === 'prerelease' ? 'is-warning' : 'is-active')
		}, st.core_channel === 'prerelease' ? _('Testing') : _('Stable'));

		var makeHead = function(title, extra) {
			var head = E('div', { 'class': 'wrtbox-card-head' }, [E('h3', {}, title)]);
			if (extra) head.appendChild(extra);
			return head;
		};
		var makeCard = function(head, body, extraClass) {
			return E('div', { 'class': 'wrtbox-card' + (extraClass ? ' ' + extraClass : '') }, [head].concat(body));
		};
		var makeRow = function(label, value) {
			return E('div', { 'class': 'wrtbox-kv' }, [
				E('span', { 'class': 'wrtbox-kv-label' }, label),
				E('div', { 'class': 'wrtbox-kv-value' }, value)
			]);
		};
		var makeTile = function(label, value, sub) {
			var tile = E('div', { 'class': 'wrtbox-tile' }, [
				E('div', { 'class': 'wrtbox-tile-label' }, label),
				E('div', { 'class': 'wrtbox-tile-value' }, value)
			]);
			if (sub) tile.appendChild(E('div', { 'class': 'wrtbox-tile-sub' }, sub));
			return tile;
		};

		var modeChips = E('div', { 'class': 'wrtbox-chips' });
		if (modes.length) {
			modes.forEach(function(mode) {
				modeChips.appendChild(E('span', { 'class': 'wrtbox-chip is-mono' }, mode));
			});
		} else {
			modeChips.appendChild(E('span', {}, _('None')));
		}

		var portParts = [];
		if (sum.api_port) portParts.push('API ' + sum.api_port);
		if (sum.clash_port) portParts.push('Clash ' + sum.clash_port);

		var serviceCard = makeCard(makeHead(_('Service Status'), statusBadge), [
			statusChips,
			E('div', { 'class': 'wrtbox-actions' }, [
				this.serviceBtns.start,
				this.serviceBtns.stop,
				this.serviceBtns.restart,
				this.panelBtnEl
			])
		]);

		var coreCard = makeCard(makeHead(_('Core')), [
			makeRow(_('Core Version'), coreVersionText),
			makeRow(_('Release Channel'), channelPill),
			makeRow(_('Core Binary Path'), E('span', { 'class': 'wrtbox-mono' }, st.core_path || '-'))
		]);

		var profileCard = makeCard(makeHead(_('Configuration')), [
			makeRow(_('Profile'), st.active_profile_name || _('None')),
			makeRow(_('Inbounds'), modeChips),
			makeRow(_('Panel Port'), portParts.length ? portParts.join(' · ') : '-')
		]);

		var systemCard = makeCard(makeHead(_('System')), [
			makeRow(_('System Architecture'), st.arch || '-'),
			makeRow(_('Free Space'), formatBytesKB(st.free_kb)),
			makeRow(_('Memory Usage'), formatBytesKB(st.memory_kb))
		]);

		var metricsCard = makeCard(makeHead(_('Runtime Metrics')), [
			E('div', { 'class': 'wrtbox-tiles' }, [
				makeTile(_('Outbounds'), String(sum.outbounds || 0), 'sing-box'),
				makeTile(_('Rule Sets'), String(sum.rule_sets || 0), 'route.rule_set'),
				makeTile(_('Inbounds'), String(modes.length), modes.length ? modes.join(' · ') : _('None'))
			])
		], 'wrtbox-card-wide');

		var grid = E('div', { 'class': 'wrtbox-dash' }, [
			serviceCard, coreCard, profileCard, systemCard, metricsCard
		]);

		this.overviewContainerEl.innerHTML = '';
		this.overviewContainerEl.appendChild(grid);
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

		this.serviceBtns = {
			start: E('button', {
				'type': 'button',
				'class': 'cbi-button cbi-button-positive',
				'click': function() { self.handleServiceAction('start'); }
			}, _('Start')),
			stop: E('button', {
				'type': 'button',
				'class': 'cbi-button cbi-button-negative',
				'click': function() { self.handleServiceAction('stop'); }
			}, _('Stop')),
			restart: E('button', {
				'type': 'button',
				'class': 'cbi-button cbi-button-apply',
				'click': function() { self.handleServiceAction('restart'); }
			}, _('Restart'))
		};

		this.panelBtnEl = E('a', {
			'id': 'wrtbox-panel-btn',
			'class': 'cbi-button cbi-button-action',
			'href': '#',
			'target': '_blank',
			'rel': 'noopener noreferrer',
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

		this.overviewContainerEl = E('div', {}, []);

		this.renderOverviewContent(st);

		poll.add(function() {
			return self.refreshStatus();
		}, 5);

		return E('div', { 'class': 'cbi-map wrtbox-overview-page' }, [
			E('h2', {}, _('Status')),
			this.overviewContainerEl
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
