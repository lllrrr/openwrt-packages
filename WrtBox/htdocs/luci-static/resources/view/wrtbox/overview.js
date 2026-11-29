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

var callCheckCoreUpdate = rpc.declare({
	object: 'luci.wrtbox',
	method: 'check_core_update',
	params: ['channel', 'force']
});

var callGetCoreCheck = rpc.declare({
	object: 'luci.wrtbox',
	method: 'get_core_check',
	params: ['channel']
});

var callInstallCore = rpc.declare({
	object: 'luci.wrtbox',
	method: 'install_core',
	params: ['channel', 'tag']
});

var callUninstallCore = rpc.declare({
	object: 'luci.wrtbox',
	method: 'uninstall_core'
});

var callGetCoreTask = rpc.declare({
	object: 'luci.wrtbox',
	method: 'get_core_task'
});

var callSetAutostart = rpc.declare({
	object: 'luci.wrtbox',
	method: 'set_autostart',
	params: ['enabled']
});

var callSaveCoreSettings = rpc.declare({
	object: 'luci.wrtbox',
	method: 'save_core_settings',
	params: ['channel', 'cdn_mode', 'cdn_custom']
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
	coreCardEl: null,
	coreEls: null,
	coreLatest: null,
	coreChecking: false,
	coreTimer: null,
	statusPollFn: null,
	coreSettingsPending: null,
	statusSeq: 0,
	coreTask: { status: 'idle', progress: 0, message: '' },
	coreChannel: 'stable',
	cdnMode: 'auto',
	cdnCustom: '',
	autostartPending: null,

	load: function() {
		return Promise.all([callGetStatus(), callGetCoreTask()]);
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

	setCoreNote: function(text, isError) {
		if (!this.coreEls) return;
		this.coreEls.note.hidden = !text;
		this.coreEls.note.classList.toggle('is-error', !!isError);
		this.coreEls.note.textContent = text || '';
	},

	coreTaskRunning: function() {
		return !!(this.coreTask && this.coreTask.status === 'running');
	},

	coreInstallLabel: function(st) {
		if (!st.core_exists) return _('Install Core');
		if (st.core_tag && this.coreLatest && this.coreLatest.tag && st.core_tag !== this.coreLatest.tag)
			return _('Update Core');
		return _('Reinstall');
	},

	setCoreBadge: function(state) {
		if (!this.coreEls) return;
		var labels = { update: _('Update available'), latest: _('Up to date') };
		var classes = { update: 'is-warning', latest: 'is-active' };
		var badge = this.coreEls.badge;
		if (!state) {
			badge.hidden = true;
			return;
		}
		badge.hidden = false;
		badge.className = 'wrtbox-pill' + (classes[state] ? ' ' + classes[state] : '');
		badge.textContent = labels[state];
	},

	renderLatestRelease: function(st) {
		var els = this.coreEls;
		var release = this.coreLatest;

		if (!release) {
			els.latestValue.textContent = '—';
			els.latestSub.textContent = this.coreChecking ? _('Checking...') : _('Not checked yet');
			this.setCoreBadge(null);
			return;
		}

		var displayTag = (release.tag || '').replace(/^v/, '');
		els.latestValue.textContent = displayTag || '-';
		var meta = [];
		if (release.asset_name) meta.push(release.asset_name);
		meta.push(release.prerelease ? _('Testing') : _('Stable'));
		els.latestSub.textContent = meta.join(' · ');

		if (!st.core_exists) {
			this.setCoreBadge(null);
			return;
		}
		this.setCoreBadge(st.core_tag && st.core_tag === release.tag ? 'latest' : 'update');
	},

	updateCoreCard: function(st) {
		var els = this.coreEls;
		if (!els) return;

		els.currentValue.textContent = st.core_exists
			? (st.core_version || st.core_tag || _('Installed'))
			: _('Not Installed');
		els.currentSub.textContent = st.core_exists
			? ((st.arch || '-') + ' · ' + (st.core_channel === 'prerelease' ? _('Testing') : _('Stable')))
			: _('Core binary not installed yet');

		var busy = this.coreTaskRunning();
		els.checkBtn.textContent = this.coreChecking ? _('Checking...') : _('Check for updates');
		els.checkBtn.disabled = busy || this.coreChecking;
		els.installBtn.textContent = busy ? _('Processing...') : this.coreInstallLabel(st);
		els.installBtn.disabled = busy;
		els.uninstallBtn.hidden = !st.core_exists;
		els.uninstallBtn.disabled = busy;

		if (!this.coreSettingsPending) {
			var useTesting = (st.core_channel || 'stable') === 'prerelease';
			if (els.channelToggle.checked !== useTesting) els.channelToggle.checked = useTesting;
			var useCdn = (st.cdn_mode || 'auto') !== 'off';
			if (els.cdnToggle.checked !== useCdn) els.cdnToggle.checked = useCdn;
			els.channelState.textContent = useTesting ? _('Testing') : _('Stable');
			els.cdnState.textContent = useCdn ? _('CDN Acceleration') : _('Direct');
		}

		this.renderLatestRelease(st);
	},

	refreshCoreCard: function() {
		this.updateCoreCard(this.currentStatus || {});
	},

	updateCoreProgress: function() {
		var els = this.coreEls;
		if (!els) return;
		var task = this.coreTask || {};
		var busy = this.coreTaskRunning();
		els.progressBox.hidden = !busy;
		if (busy) {
			els.progressBar.value = Math.max(0, Math.min(100, Number(task.progress) || 0));
			els.progressMessage.textContent = task.message || '';
		}
		this.refreshCoreCard();
	},

	buildCoreCard: function(st) {
		var self = this;
		var els = this.coreEls = {};

		els.currentValue = E('div', { 'class': 'wrtbox-version-value' });
		els.currentSub = E('div', { 'class': 'wrtbox-version-sub' });
		els.latestValue = E('div', { 'class': 'wrtbox-version-value' }, '—');
		els.latestSub = E('div', { 'class': 'wrtbox-version-sub' }, _('Not checked yet'));
		els.badge = E('span', { 'class': 'wrtbox-pill', 'hidden': true });
		els.channelState = E('span', { 'class': 'wrtbox-option-state' }, _('Stable'));
		els.cdnState = E('span', { 'class': 'wrtbox-option-state' }, _('CDN Acceleration'));
		els.note = E('div', { 'class': 'wrtbox-core-note', 'hidden': true });
		els.progressBar = E('progress', { 'max': '100', 'value': '0' });
		els.progressMessage = E('span', {});
		els.progressBox = E('div', { 'class': 'wrtbox-core-progress', 'hidden': true }, [els.progressBar, els.progressMessage]);

		els.checkBtn = E('button', {
			'type': 'button', 'class': 'cbi-button cbi-button-action',
			'click': function() { self.checkCoreUpdate(false, true); }
		}, _('Check for updates'));

		els.installBtn = E('button', {
			'type': 'button', 'class': 'cbi-button cbi-button-positive',
			'click': function() { self.installCore(); }
		}, _('Install Core'));

		var pendingUninstall = false;
		els.uninstallBtn = E('button', {
			'type': 'button', 'class': 'cbi-button cbi-button-negative',
			'hidden': !st.core_exists,
			'click': function() {
				if (!pendingUninstall) {
					pendingUninstall = true;
					els.uninstallBtn.textContent = _('Confirm Uninstall');
					setTimeout(function() {
						if (pendingUninstall) {
							pendingUninstall = false;
							els.uninstallBtn.textContent = _('Uninstall Core');
						}
					}, 4000);
					return;
				}
				pendingUninstall = false;
				els.uninstallBtn.textContent = _('Uninstall Core');
				els.uninstallBtn.disabled = true;
				callUninstallCore().then(function(res) {
					els.uninstallBtn.disabled = false;
					if (!res || !res.ok) {
						self.setCoreNote(_('Failed: %s').format((res && res.error) || 'unknown'), true);
						return;
					}
					self.coreLatest = null;
					self.coreTask = { status: 'idle', progress: 0, message: '' };
					self.updateCoreProgress();
					self.setCoreNote(_('Core uninstalled.'));
					self.refreshStatus();
				});
			}
		}, _('Uninstall Core'));

		els.channelToggle = E('input', {
			'id': 'wrtbox-channel-toggle',
			'type': 'checkbox',
			'checked': st.core_channel === 'prerelease' ? 'checked' : null,
			'change': function(ev) {
				var on = ev.target.checked;
				self.coreEls.channelState.textContent = on ? _('Testing') : _('Stable');
				self.saveCoreSettings({ channel: on ? 'prerelease' : 'stable' });
			}
		});

		els.cdnToggle = E('input', {
			'id': 'wrtbox-cdn-toggle',
			'type': 'checkbox',
			'checked': st.cdn_mode === 'off' ? null : 'checked',
			'change': function(ev) {
				var on = ev.target.checked;
				self.coreEls.cdnState.textContent = on ? _('CDN Acceleration') : _('Direct');
				self.saveCoreSettings({ cdn_mode: on ? 'auto' : 'off' });
			}
		});

		var card = E('div', { 'class': 'wrtbox-card wrtbox-core-card wrtbox-card-wide' }, [
			E('div', { 'class': 'wrtbox-card-head' }, [
				E('h3', {}, _('Core')),
				E('div', { 'class': 'wrtbox-core-head-tools' }, [els.badge])
			]),
			E('div', { 'class': 'wrtbox-core-panel' }, [
				E('div', { 'class': 'wrtbox-core-options' }, [
					E('label', { 'class': 'wrtbox-option', 'for': 'wrtbox-channel-toggle' }, [
						E('span', { 'class': 'wrtbox-option-text' }, [
							E('span', { 'class': 'wrtbox-option-title' }, _('Release Channel')),
							els.channelState
						]),
						els.channelToggle
					]),
					E('label', { 'class': 'wrtbox-option', 'for': 'wrtbox-cdn-toggle' }, [
						E('span', { 'class': 'wrtbox-option-text' }, [
							E('span', { 'class': 'wrtbox-option-title' }, _('Download Acceleration')),
							els.cdnState
						]),
						els.cdnToggle
					])
				]),
				E('div', { 'class': 'wrtbox-version-grid' }, [
					E('div', { 'class': 'wrtbox-version-card' }, [
						E('div', { 'class': 'wrtbox-version-label' }, _('Current Version')),
						els.currentValue,
						els.currentSub
					]),
					E('div', { 'class': 'wrtbox-version-card is-latest' }, [
						E('div', { 'class': 'wrtbox-version-label' }, _('Latest Version')),
						els.latestValue,
						els.latestSub
					])
				]),
				els.progressBox,
				els.note,
				E('div', { 'class': 'wrtbox-core-footer' }, [
					E('span', { 'class': 'wrtbox-core-path' }, [
						E('span', {}, _('Core Binary Path')),
						E('code', {}, '/usr/libexec/wrtbox/sing-box')
					]),
					E('div', { 'class': 'wrtbox-actions' }, [els.checkBtn, els.installBtn, els.uninstallBtn])
				])
			])
		]);

		return card;
	},

	checkCoreUpdate: function(silent, force) {
		var self = this;
		if (this.coreChecking) return;
		this.coreChecking = true;
		if (!silent) this.setCoreNote(_('Checking...'));
		this.refreshCoreCard();

		var channel = this.coreChannel || 'stable';
		var tries = 0;

		var apply = function(res, err) {
			self.coreChecking = false;
			if (err) {
				self.coreLatest = null;
				self.setCoreNote(_('Check failed: %s').format(err), true);
				self.refreshCoreCard();
				return;
			}
			if (res && res.ok && res.tag) {
				self.coreLatest = res;
				self.setCoreNote('');
				self.refreshCoreCard();
				return;
			}
			self.coreLatest = null;
			self.setCoreNote(_('Check failed: %s').format((res && res.error) || 'unknown'), true);
			self.refreshCoreCard();
		};

		var poll = function() {
			return callGetCoreCheck(channel).then(function(res) {
				if (res && res.pending) {
					if (++tries > 120) throw new Error(_('Timed out'));
					return new Promise(function(resolve) { setTimeout(resolve, 800); }).then(poll);
				}
				return res;
			});
		};

		callCheckCoreUpdate(channel, force ? '1' : '0').then(function(res) {
			/* A warm cache answers immediately; otherwise poll the background job. */
			if (res && res.ok && !res.pending && res.tag) return res;
			return new Promise(function(resolve) { setTimeout(resolve, 600); }).then(poll);
		}).then(function(res) {
			apply(res, null);
		}).catch(function(err) {
			apply(null, err.message || String(err));
		});
	},

	saveCoreSettings: function(patch) {
		var self = this;
		var channel = patch.channel || this.coreChannel;
		var mode = patch.cdn_mode || this.cdnMode;

		this.setCoreSettingsBusy(true);
		this.statusSeq++;

		callSaveCoreSettings(channel, mode, this.cdnCustom || '').then(function(res) {
			self.setCoreSettingsBusy(false);
			if (!res || !res.ok) {
				self.setCoreNote(_('Failed: %s').format((res && res.error) || 'unknown'), true);
				self.refreshCoreCard();
				return;
			}
			self.coreChannel = res.channel || channel;
			self.cdnMode = res.cdn_mode || mode;
			if (self.currentStatus) {
				self.currentStatus.core_channel = self.coreChannel;
				self.currentStatus.cdn_mode = self.cdnMode;
			}
			self.setCoreNote(_('Settings saved.'));
			setTimeout(function() { self.setCoreNote(''); }, 2500);
			self.refreshCoreCard();
			/* Channel switch invalidates the cached release; the user triggers
			 * the next check manually with the check button. */
			if (patch.channel) self.coreLatest = null;
		}).catch(function(err) {
			self.setCoreSettingsBusy(false);
			self.setCoreNote(_('Failed: %s').format(err.message || String(err)), true);
			self.refreshCoreCard();
		});
	},

	setCoreSettingsBusy: function(on) {
		this.coreSettingsPending = on ? true : null;
		if (!this.coreEls) return;
		this.coreEls.channelToggle.disabled = !!on;
		this.coreEls.cdnToggle.disabled = !!on;
	},

	installCore: function() {
		var self = this;
		if (this.coreTaskRunning()) return;
		this.setCoreNote(_('Starting...'));
		this.coreTask = { status: 'running', progress: 0, message: _('Starting...') };
		this.updateCoreProgress();

		var tag = (this.coreLatest && this.coreLatest.tag) ? this.coreLatest.tag : '';
		callInstallCore(this.coreChannel || 'stable', tag).then(function(res) {
			if (!res || !res.ok) {
				self.coreTask = { status: 'idle', progress: 0, message: '' };
				self.updateCoreProgress();
				self.setCoreNote(_('Failed: %s').format((res && res.error) || 'unknown'), true);
				return;
			}
			self.startCorePolling();
		}).catch(function(err) {
			self.coreTask = { status: 'idle', progress: 0, message: '' };
			self.updateCoreProgress();
			self.setCoreNote(_('Failed: %s').format(err.message || String(err)), true);
		});
	},

	startCorePolling: function() {
		var self = this;
		if (this.coreTimer) clearInterval(this.coreTimer);

		var seenRunning = !!this.coreTaskRunning();
		var idleTicks = 0;

		var tick = function() {
			if (!self.overviewContainerEl || !document.body.contains(self.overviewContainerEl)) {
				if (self.coreTimer) clearInterval(self.coreTimer);
				self.coreTimer = null;
				return;
			}
			callGetCoreTask().then(function(task) {
				if (task && task.status === 'running') seenRunning = true;

				if (!task || (task.status === 'idle' && !task.message)) {
					if (!seenRunning) {
						/* The helper writes its state a moment after the RPC returns. */
						if (++idleTicks < 20) return;
						clearInterval(self.coreTimer);
						self.coreTimer = null;
						self.coreTask = { status: 'idle', progress: 0, message: '' };
						self.setCoreNote('');
						self.updateCoreProgress();
						self.refreshStatus();
						return;
					}
					self.coreTask = { status: 'idle', progress: 0, message: '' };
					self.updateCoreProgress();
					return;
				}

				self.coreTask = task;
				self.updateCoreProgress();
				if (task.status === 'success' || task.status === 'error') {
					clearInterval(self.coreTimer);
					self.coreTimer = null;
					if (task.status === 'success') {
						self.setCoreNote(task.message || _('Done.'));
						self.coreLatest = null;
						self.refreshStatus();
					} else {
						self.setCoreNote(task.message || _('Failed'), true);
						self.refreshStatus();
					}
				}
			});
		};

		tick();
		this.coreTimer = setInterval(tick, 1500);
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

		var self = this;
		var autostartOn = this.autostartPending != null ? this.autostartPending : !!st.autostart;
		var autostartToggle = E('input', {
			'id': 'wrtbox-autostart-toggle',
			'type': 'checkbox',
			'checked': autostartOn ? 'checked' : null,
			'disabled': this.autostartPending != null ? '' : null,
			'change': function(ev) {
				var on = ev.target.checked;
				self.autostartPending = on;
				self.statusSeq++;
				callSetAutostart(on ? '1' : '0').then(function(res) {
					self.autostartPending = null;
					if (!res || !res.ok) {
						ui.addNotification(null, E('p', {}, _('Failed: %s').format((res && res.error) || 'unknown')), 'error');
					}
					return self.refreshStatus();
				}).catch(function(err) {
					self.autostartPending = null;
					ui.addNotification(null, E('p', {}, _('Failed: %s').format(err.message || String(err))), 'error');
					return self.refreshStatus();
				});
			}
		});
		var autostart = E('label', { 'class': 'wrtbox-checkbox', 'for': 'wrtbox-autostart-toggle' }, [
			autostartToggle,
			E('span', {}, _('Boot Start'))
		]);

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
			E('div', { 'class': 'wrtbox-service-meta' }, [statusChips, autostart]),
			E('div', { 'class': 'wrtbox-actions' }, [
				this.serviceBtns.start,
				this.serviceBtns.stop,
				this.serviceBtns.restart,
				this.panelBtnEl
			])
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
		]);

		this.updateCoreCard(st);

		var grid = E('div', { 'class': 'wrtbox-dash' }, [
			serviceCard, metricsCard, profileCard, systemCard, this.coreCardEl
		]);

		this.overviewContainerEl.innerHTML = '';
		this.overviewContainerEl.appendChild(grid);
	},

	getStartError: function() {
		var st = this.currentStatus || {};
		if (!st.core_exists)
			return _('Core binary is missing or not executable. Install it first.');
		if (!st.config_available)
			return _('No configuration is available. Select or add a profile first.');
		return null;
	},

	refreshStatus: function() {
		var self = this;
		var seq = this.statusSeq;
		return callGetStatus().then(function(st) {
			/* Drop responses that were already in flight when a setting was
			 * saved; they carry the pre-change channel and would flip the
			 * toggle back to its old state. */
			if (seq !== self.statusSeq) return;
			st = st || {};
			var reachedState = self.serviceAction === 'stop' ? !st.running : !!st.running;
			if (self.serviceAction && reachedState) {
				self.serviceAction = null;
			}
			self.renderOverviewContent(st, self.serviceAction);
		});
	},

	render: function(data) {
		var self = this;
		var st = (data && data[0]) || {};
		var task = (data && data[1]) || {};

		loadStylesheet();

		this.currentStatus = st;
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

		this.coreChannel = st.core_channel || 'stable';
		this.cdnMode = st.cdn_mode || 'auto';
		this.cdnCustom = st.cdn_custom || '';
		this.coreTask = (task && task.status && task.status !== 'idle')
			? task
			: { status: 'idle', progress: 0, message: '' };
		this.coreCardEl = this.buildCoreCard(st);
		this.overviewContainerEl = E('div', {}, []);

		this.renderOverviewContent(st);

		if (this.coreTaskRunning()) this.startCorePolling();

		this.statusPollFn = function() {
			if (!self.overviewContainerEl || !document.body.contains(self.overviewContainerEl)) {
				poll.remove(self.statusPollFn);
				return;
			}
			if (document.hidden) return;
			return self.refreshStatus();
		};
		poll.add(this.statusPollFn, 10);

		return E('div', { 'class': 'cbi-map wrtbox-overview-page' }, [
			this.overviewContainerEl
		]);
	},

	unload: function() {
		if (this.coreTimer) {
			clearInterval(this.coreTimer);
			this.coreTimer = null;
		}
		if (this.statusPollFn) {
			poll.remove(this.statusPollFn);
			this.statusPollFn = null;
		}
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
