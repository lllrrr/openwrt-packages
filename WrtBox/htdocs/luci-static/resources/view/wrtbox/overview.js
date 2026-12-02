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

/* Bump when the stylesheet changes: browsers keep an unchanged stylesheet URL
 * in cache across plugin updates, and half-new markup with an old stylesheet
 * looks broken in ways that are hard to explain. */
var CSS_VERSION = '7';

function loadStylesheet() {
	if (document.getElementById('wrtbox-theme-style')) return;
	var link = document.createElement('link');
	link.id = 'wrtbox-theme-style';
	link.rel = 'stylesheet';
	link.href = '/luci-static/resources/wrtbox.css?v=' + CSS_VERSION;
	document.head.appendChild(link);
}

function isWildcardHost(host) {
	return !host || host === '0.0.0.0' || host === '::' || host === '[::]' || host === '127.0.0.1';
}

/*
 * The panel link mirrors the active configuration and nothing else: if the
 * profile does not enable a dashboard, there is no link to offer.
 */
function buildPanelUrl(st) {
	var sum = (st && st.active_summary) || {};

	if (sum.api_port && sum.api_dashboard) {
		var rawApiHost = (sum.api_host || '').trim();
		var apiHost = isWildcardHost(rawApiHost) ? window.location.hostname : rawApiHost.replace(/^\[|\]$/g, '');
		var apiPath = String(sum.api_path || 'dashboard').replace(/^\/+|\/+$/g, '');
		var apiSecret = sum.api_secret || '';
		return 'http://' + apiHost + ':' + sum.api_port + '/' + (apiPath ? apiPath + '/' : '')
			+ (apiSecret ? ('?secret=' + encodeURIComponent(apiSecret)) : '')
			+ '#/groups';
	}

	if (sum.clash_port && sum.clash_ui) {
		var rawHost = (sum.clash_host || '').trim();
		var host = isWildcardHost(rawHost) ? window.location.hostname : rawHost.replace(/^\[|\]$/g, '');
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

	return '';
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
	coreCheckFailed: false,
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

	/* Labels stay put while an action runs: swapping "Start" for "Starting..."
	 * changed the button width and shoved the whole action row sideways. The
	 * state is already announced by the badge, and the spinner marks which
	 * button is busy. */
	setButtonsLoading: function(activeAction) {
		var self = this;
		if (!this.serviceBtns) return;
		['start', 'stop', 'restart'].forEach(function(act) {
			var btn = self.serviceBtns[act];
			if (!btn) return;
			btn.disabled = !!activeAction;
			btn.classList.toggle('is-busy', activeAction === act);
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

	/* Progress and failures belong to the row they describe: the download runs
	 * against the version that is installed, so it is drawn under "Current
	 * Version" instead of in a separate strip that has to come and go. */
	showCoreActivity: function(text, isError, withBar) {
		var els = this.coreEls;
		if (!els) return;
		els.activity.hidden = !text;
		els.currentSub.hidden = !!text;
		els.activity.classList.toggle('is-error', !!isError);
		els.progressBar.hidden = !withBar;
		els.progressText.textContent = text || '';
		els.progressText.title = text || '';
	},

	notify: function(text, isError) {
		if (!text) return;
		ui.addNotification(null, E('p', {}, text), isError ? 'error' : 'info');
	},

	coreTaskRunning: function() {
		return !!(this.coreTask && this.coreTask.status === 'running');
	},

	/* What the button does depends on what is already on disk: nothing installed
	 * means a plain download, a newer tag means an update, the same tag means
	 * the binary is downloaded again and swapped for itself. */
	coreInstallAction: function(st) {
		if (!st.core_exists) return 'install';
		if (st.core_tag && this.coreLatest && this.coreLatest.tag && st.core_tag !== this.coreLatest.tag)
			return 'update';
		return 'reinstall';
	},

	coreInstallLabel: function(st) {
		var labels = {
			install: _('Install Core'),
			update: _('Update Core'),
			reinstall: _('Reinstall')
		};
		return labels[this.coreInstallAction(st)] || _('Install Core');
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
			/* The check happens against this very row, so its sub line is where
			 * "checking" and "check failed" belong. */
			els.latestValue.textContent = '—';
			if (this.coreChecking) {
				els.latestSub.textContent = _('Checking...');
			} else {
				els.latestSub.textContent = this.coreCheckFailed ? _('Check failed') : _('Not checked yet');
			}
			els.latestSub.title = '';
			this.setCoreBadge(null);
			return;
		}

		var displayTag = (release.tag || '').replace(/^v/, '');
		els.latestValue.textContent = displayTag || '-';
		var meta = [];
		if (release.asset_name) meta.push(release.asset_name);
		meta.push(release.prerelease ? _('Testing') : _('Stable'));
		els.latestSub.textContent = meta.join(' · ');
		els.latestSub.title = els.latestSub.textContent;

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
		els.currentSub.title = els.currentSub.textContent;

		var busy = this.coreTaskRunning();
		els.checkBtn.textContent = _('Check for updates');
		els.checkBtn.disabled = busy || this.coreChecking;
		els.checkBtn.classList.toggle('is-busy', this.coreChecking);
		els.installBtn.textContent = this.coreInstallLabel(st);
		els.installBtn.disabled = busy;
		els.installBtn.classList.toggle('is-busy', busy);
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
		if (busy) {
			els.activity.classList.remove('is-error');
			els.activity.hidden = false;
			els.currentSub.hidden = true;
			els.progressBar.hidden = false;
			els.progressBar.value = Math.max(0, Math.min(100, Number(task.progress) || 0));
			els.progressText.textContent = task.message || '';
			els.progressText.title = task.message || '';
		} else {
			els.activity.hidden = true;
			els.currentSub.hidden = false;
		}
		this.refreshCoreCard();
	},

	/* Same skeleton as the service card: header, key/value rows, footer bar.
	 * Versions are rows rather than boxes so both cards read as one grid, and
	 * the footer sits on the card's bottom edge like the service one does. */
	buildCoreCard: function(st) {
		var self = this;
		var els = this.coreEls = {};

		els.currentValue = E('div', { 'class': 'wrtbox-version' });
		els.currentSub = E('div', { 'class': 'wrtbox-kv-sub' });
		els.latestValue = E('div', { 'class': 'wrtbox-version' }, '—');
		els.latestSub = E('div', { 'class': 'wrtbox-kv-sub' }, _('Not checked yet'));
		els.badge = E('span', { 'class': 'wrtbox-pill', 'hidden': true });
		els.channelState = E('span', { 'class': 'wrtbox-kv-note' }, _('Stable'));
		els.cdnState = E('span', { 'class': 'wrtbox-kv-note' }, _('CDN Acceleration'));

		/* Drawn under the version it acts on, in place of the build line, so the
		 * card keeps exactly the same height while a download runs. */
		els.progressBar = E('progress', { 'max': '100', 'value': '0', 'hidden': true });
		els.progressText = E('span', { 'class': 'wrtbox-row-activity-text' });
		els.activity = E('div', { 'class': 'wrtbox-row-activity', 'hidden': true }, [els.progressBar, els.progressText]);

		els.checkBtn = E('button', {
			'type': 'button', 'class': 'cbi-button cbi-button-action wrtbox-btn-check',
			'click': function() { self.checkCoreUpdate(false, true); }
		}, _('Check for updates'));

		els.installBtn = E('button', {
			'type': 'button', 'class': 'cbi-button cbi-button-positive',
			'click': function() { self.confirmInstallCore(); }
		}, _('Install Core'));

		/* Deleting the binary also stops the service, so it always goes through
		 * a dialog: an inline "click the same button twice" guard is too easy to
		 * trigger by accident, and its timer made the outcome hard to predict. */
		els.uninstallBtn = E('button', {
			'type': 'button', 'class': 'cbi-button wrtbox-btn-caution',
			'hidden': !st.core_exists,
			'click': function() { self.confirmUninstallCore(); }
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

		var makeRow = function(label, value) {
			return E('div', { 'class': 'wrtbox-kv' }, [
				E('span', { 'class': 'wrtbox-kv-label' }, label),
				E('div', { 'class': 'wrtbox-kv-value' }, value)
			]);
		};
		/* The switch sits at the right edge of the value column, so its label
		 * still lines up with every other value in the column. */
		var makeToggleRow = function(label, stateEl, input, id) {
			return E('label', { 'class': 'wrtbox-kv wrtbox-kv-toggle', 'for': id }, [
				E('span', { 'class': 'wrtbox-kv-label' }, label),
				E('div', { 'class': 'wrtbox-kv-value wrtbox-kv-inline' }, [stateEl, input])
			]);
		};

		return E('div', { 'class': 'wrtbox-card wrtbox-core-card' }, [
			E('div', { 'class': 'wrtbox-card-head' }, [
				E('h3', {}, _('Core')),
				E('div', { 'class': 'wrtbox-core-head-tools' }, [els.badge])
			]),
			/* Switches first, versions last: the footer buttons act on the
			 * versions, so the two rows they belong to sit right above them. */
			E('div', { 'class': 'wrtbox-kv-list' }, [
				makeToggleRow(_('Release Channel'), els.channelState, els.channelToggle, 'wrtbox-channel-toggle'),
				makeToggleRow(_('Download Acceleration'), els.cdnState, els.cdnToggle, 'wrtbox-cdn-toggle'),
				makeRow(_('Current Version'), [els.currentValue, els.currentSub, els.activity]),
				makeRow(_('Latest Version'), [els.latestValue, els.latestSub])
			]),
			E('div', { 'class': 'wrtbox-card-foot is-actions-only' }, [
				E('div', { 'class': 'wrtbox-actions' }, [els.checkBtn, els.installBtn, els.uninstallBtn])
			])
		]);
	},

	checkCoreUpdate: function(silent, force) {
		var self = this;
		if (this.coreChecking) return;
		this.coreChecking = true;
		this.coreCheckFailed = false;
		this.refreshCoreCard();

		var channel = this.coreChannel || 'stable';
		var tries = 0;

		var apply = function(res, err) {
			self.coreChecking = false;
			if (err) {
				self.coreLatest = null;
				self.coreCheckFailed = true;
				self.notify(_('Check failed: %s').format(err), true);
				self.refreshCoreCard();
				return;
			}
			if (res && res.ok && res.tag) {
				self.coreLatest = res;
				self.refreshCoreCard();
				return;
			}
			self.coreLatest = null;
			self.coreCheckFailed = true;
			self.notify(_('Check failed: %s').format((res && res.error) || 'unknown'), true);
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
				self.notify(_('Failed: %s').format((res && res.error) || 'unknown'), true);
				self.refreshCoreCard();
				return;
			}
			self.coreChannel = res.channel || channel;
			self.cdnMode = res.cdn_mode || mode;
			if (self.currentStatus) {
				self.currentStatus.core_channel = self.coreChannel;
				self.currentStatus.cdn_mode = self.cdnMode;
			}
			self.notify(_('Settings saved.'));
			self.refreshCoreCard();
			/* Channel switch invalidates the cached release; the user triggers
			 * the next check manually with the check button. */
			if (patch.channel) {
				self.coreLatest = null;
				self.coreCheckFailed = false;
			}
		}).catch(function(err) {
			self.setCoreSettingsBusy(false);
			self.notify(_('Failed: %s').format(err.message || String(err)), true);
			self.refreshCoreCard();
		});
	},

	setCoreSettingsBusy: function(on) {
		this.coreSettingsPending = on ? true : null;
		if (!this.coreEls) return;
		this.coreEls.channelToggle.disabled = !!on;
		this.coreEls.cdnToggle.disabled = !!on;
	},

	/* A reinstall throws away a working binary to download the same version
	 * again, so it asks first — same guard as uninstall, except the cost is a
	 * short outage rather than a missing core. A plain first install has
	 * nothing to overwrite and stays a single click. */
	confirmInstallCore: function() {
		var self = this;
		var st = this.currentStatus || {};

		if (this.coreTaskRunning()) {
			this.notify(_('Another core operation is in progress.'), true);
			return;
		}

		if (this.coreInstallAction(st) !== 'reinstall') {
			this.installCore();
			return;
		}

		var confirmBtn = E('button', {
			'type': 'button', 'class': 'cbi-button wrtbox-btn-caution',
			'click': function() {
				confirmBtn.disabled = true;
				confirmBtn.textContent = _('Reinstalling...');
				ui.hideModal();
				self.installCore();
			}
		}, _('Reinstall'));

		ui.showModal(_('Reinstall Core?'), [
			E('div', { 'class': 'cbi-map wrtbox-modal' }, [
				E('p', { 'class': 'wrtbox-confirm-lead' },
					_('The same core version is downloaded again and swapped in place. The service stops while the binary is replaced and starts again afterwards.')),
				E('ul', { 'class': 'wrtbox-confirm-list' }, [
					E('li', {}, _('Version to reinstall: %s').format(st.core_tag || st.core_version || '-')),
					E('li', {}, _('Proxied traffic drops for a few seconds while the service restarts')),
					E('li', {}, _('Kept: profiles, subscriptions, cache and settings')),
					E('li', {}, _('The previous core is restored automatically if the new one fails to start'))
				]),
				E('div', { 'class': 'wrtbox-modal-actions' }, [
					E('button', { 'type': 'button', 'class': 'cbi-button', 'click': ui.hideModal }, _('Cancel')),
					confirmBtn
				])
			])
		]);
	},

	installCore: function() {
		var self = this;
		if (this.coreTaskRunning()) return;
		this.coreTask = { status: 'running', progress: 0, message: _('Starting...') };
		this.updateCoreProgress();

		var tag = (this.coreLatest && this.coreLatest.tag) ? this.coreLatest.tag : '';
		callInstallCore(this.coreChannel || 'stable', tag).then(function(res) {
			if (!res || !res.ok) {
				self.coreTask = { status: 'idle', progress: 0, message: '' };
				self.updateCoreProgress();
				self.notify(_('Failed: %s').format((res && res.error) || 'unknown'), true);
				return;
			}
			self.startCorePolling();
		}).catch(function(err) {
			self.coreTask = { status: 'idle', progress: 0, message: '' };
			self.updateCoreProgress();
			self.notify(_('Failed: %s').format(err.message || String(err)), true);
		});
	},

	/* Deleting the binary stops the service, so it always asks first. The dialog
	 * spells out what is removed and what survives, which an inline "click
	 * twice" guard never made clear. */
	confirmUninstallCore: function() {
		var self = this;

		if (this.coreTaskRunning()) {
			this.notify(_('Another core operation is in progress.'), true);
			return;
		}

		var confirmBtn = E('button', {
			'type': 'button', 'class': 'cbi-button wrtbox-btn-stop',
			'click': function() {
				confirmBtn.disabled = true;
				confirmBtn.textContent = _('Uninstalling...');
				ui.hideModal();
				self.uninstallCore();
			}
		}, _('Uninstall'));

		ui.showModal(_('Uninstall Core?'), [
			E('div', { 'class': 'cbi-map wrtbox-modal' }, [
				E('p', { 'class': 'wrtbox-confirm-lead' },
					_('The core binary will be deleted and the service stopped immediately. Proxied traffic drops until the core is installed again.')),
				E('ul', { 'class': 'wrtbox-confirm-list' }, [
					E('li', {}, _('Deleted: %s').format('/usr/libexec/wrtbox/sing-box')),
					E('li', {}, _('Kept: profiles, subscriptions, cache and settings')),
					E('li', {}, _('The service cannot start until the core is reinstalled'))
				]),
				E('div', { 'class': 'wrtbox-modal-actions' }, [
					E('button', { 'type': 'button', 'class': 'cbi-button', 'click': ui.hideModal }, _('Cancel')),
					confirmBtn
				])
			])
		]);
	},

	uninstallCore: function() {
		var self = this;
		var btn = this.coreEls && this.coreEls.uninstallBtn;

		if (btn) btn.disabled = true;
		callUninstallCore().then(function(res) {
			if (btn) btn.disabled = false;
			if (!res || !res.ok) {
				self.notify(_('Failed: %s').format((res && res.error) || 'unknown'), true);
				return;
			}
			self.coreLatest = null;
			self.coreTask = { status: 'idle', progress: 0, message: '' };
			self.updateCoreProgress();
			self.notify(_('Core uninstalled.'));
			self.refreshStatus();
		}).catch(function(err) {
			if (btn) btn.disabled = false;
			self.notify(_('Failed: %s').format(err.message || String(err)), true);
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
						self.showCoreActivity('');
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
					self.coreTask = { status: 'idle', progress: 0, message: '' };
					self.updateCoreProgress();
					if (task.status === 'success') {
						self.notify(task.message || _('Done.'));
						self.coreLatest = null;
						self.refreshStatus();
					} else {
						self.showCoreActivity(_('Install failed'), true);
						self.notify(task.message || _('Failed'), true);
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
			if (panelUrl) {
				this.panelBtnEl.removeAttribute('disabled');
				this.panelBtnEl.title = '';
			} else {
				this.panelBtnEl.setAttribute('disabled', 'disabled');
				this.panelBtnEl.title = _('The active configuration does not enable a dashboard');
			}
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

		var self = this;
		var autostartOn = this.autostartPending != null ? this.autostartPending : !!st.autostart;
		var autostartState = E('span', { 'class': 'wrtbox-kv-note' }, autostartOn ? _('Enabled') : _('Disabled'));
		var autostartToggle = E('input', {
			'id': 'wrtbox-autostart-toggle',
			'type': 'checkbox',
			'checked': autostartOn ? 'checked' : null,
			'disabled': this.autostartPending != null ? '' : null,
			'change': function(ev) {
				var on = ev.target.checked;
				autostartState.textContent = on ? _('Enabled') : _('Disabled');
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
		/* Same row as the core card's switches: label on the left, current
		 * state and the control at the right edge of the value column. */
		var makeToggleRow = function(label, stateEl, input) {
			return E('label', { 'class': 'wrtbox-kv wrtbox-kv-toggle', 'for': input.id }, [
				E('span', { 'class': 'wrtbox-kv-label' }, label),
				E('div', { 'class': 'wrtbox-kv-value wrtbox-kv-inline' }, [stateEl, input])
			]);
		};
		/* Two short pairs share one row, so the service card keeps as many rows
		 * as the core card and both footers stay on one line. */
		var makeSplitRow = function(labelA, valueA, labelB, valueB) {
			return E('div', { 'class': 'wrtbox-kv is-split' }, [
				E('span', { 'class': 'wrtbox-kv-label' }, labelA),
				E('div', { 'class': 'wrtbox-kv-value' }, valueA),
				E('span', { 'class': 'wrtbox-kv-label is-second' }, labelB),
				E('div', { 'class': 'wrtbox-kv-value' }, valueB)
			]);
		};
		var modeChips = E('div', { 'class': 'wrtbox-chips' });
		if (modes.length) {
			modes.forEach(function(mode) {
				modeChips.appendChild(E('span', { 'class': 'wrtbox-chip is-mono' }, mode));
			});
		} else {
			modeChips.appendChild(E('span', {}, _('None')));
		}

		/* sum.mode comes from the backend; the fallback keeps working with a
		 * summary cached by an older build, where only the raw inbound list
		 * exists. */
		var modeKey = sum.mode || '';
		if (!modeKey) {
			var hasTun = false, hasEbpf = false;
			modes.forEach(function(mode) {
				if (/^tun\b/.test(mode)) hasTun = true;
				else if (/^ebpf\b/.test(mode)) hasEbpf = true;
			});
			modeKey = (hasTun && hasEbpf) ? 'both' : (hasTun ? 'tun' : (hasEbpf ? 'ebpf' : ''));
		}
		var modeLabels = { tun: 'TUN', ebpf: 'eBPF', both: 'TUN + eBPF' };
		var modeEl = modeLabels[modeKey]
			? E('span', { 'class': 'wrtbox-mode' }, modeLabels[modeKey])
			: '-';

		var portParts = [];
		if (sum.api_port) portParts.push('API ' + sum.api_port);
		if (sum.clash_port) portParts.push('Clash ' + sum.clash_port);

		/* The configuration rows and the service controls belong together: the
		 * rows are what the buttons act on, so they share one card instead of
		 * two half-empty ones. */
		var serviceState = isBusy ? 'is-busy' : (isRunning ? 'is-running' : 'is-stopped');
		var serviceCard = makeCard(makeHead(_('Overview'), statusBadge), [
			E('div', { 'class': 'wrtbox-kv-list' }, [
				makeToggleRow(_('Boot Start'), autostartState, autostartToggle),
				makeRow(_('Profile'), st.active_profile_name || _('None')),
				makeSplitRow(_('Runtime Mode'), modeEl,
					_('Panel Port'), portParts.length ? portParts.join(' · ') : '-'),
				makeRow(_('Inbounds'), modeChips)
			]),
			E('div', { 'class': 'wrtbox-card-foot is-actions-only' }, [
				E('div', { 'class': 'wrtbox-actions' }, [
					this.serviceBtns.start,
					this.serviceBtns.stop,
					this.serviceBtns.restart,
					this.panelBtnEl
				])
			])
		], 'wrtbox-card-service ' + serviceState);

		this.updateCoreCard(st);

		var grid = E('div', { 'class': 'wrtbox-dash' }, [
			serviceCard, this.coreCardEl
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
				'class': 'cbi-button cbi-button-positive wrtbox-btn-start',
				'click': function() { self.handleServiceAction('start'); }
			}, _('Start')),
			stop: E('button', {
				'type': 'button',
				'class': 'cbi-button cbi-button-negative wrtbox-btn-stop',
				'click': function() { self.handleServiceAction('stop'); }
			}, _('Stop')),
			restart: E('button', {
				'type': 'button',
				'class': 'cbi-button cbi-button-apply wrtbox-btn-restart',
				'click': function() { self.handleServiceAction('restart'); }
			}, _('Restart'))
		};

		this.panelBtnEl = E('a', {
			'id': 'wrtbox-panel-btn',
			'class': 'cbi-button cbi-button-action wrtbox-btn-panel',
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
