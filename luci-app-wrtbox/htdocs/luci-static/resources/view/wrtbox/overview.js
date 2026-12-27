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
	params: ['force']
});

var callGetCoreCheck = rpc.declare({
	object: 'luci.wrtbox',
	method: 'get_core_check'
});

var callInstallCore = rpc.declare({
	object: 'luci.wrtbox',
	method: 'install_core',
	params: ['tag']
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
	params: ['cdn_mode', 'cdn_custom']
});

/* Bump when the stylesheet changes: browsers keep an unchanged stylesheet URL
 * in cache across plugin updates, and half-new markup with an old stylesheet
 * looks broken in ways that are hard to explain. */
var CSS_VERSION = '27';

/* Status poll period in seconds. Uptime and memory are two small /proc reads,
 * so this can afford to be short; five seconds makes a start or a restart show
 * up while the user is still looking at the card. */
var STATUS_POLL_INTERVAL = 5;

function loadStylesheet() {
	if (document.getElementById('wrtbox-theme-style')) return;
	var link = document.createElement('link');
	link.id = 'wrtbox-theme-style';
	link.rel = 'stylesheet';
	link.href = '/luci-static/resources/wrtbox.css?v=' + CSS_VERSION;
	document.head.appendChild(link);
}

/* Which mode the shell is actually in. Themes say "dark" in two different ways:
 * Argon in auto mode is a prefers-color-scheme media query, Argon in dark mode
 * swaps in dark.css outright and the media query never fires. The page behind
 * the plugin is the ground truth, so sample its background and decide by
 * luminance; only fall back to the media query when that colour is unusable
 * (transparent body, background image only). */
function themeScheme() {
	var bg = '';

	try {
		bg = window.getComputedStyle(document.body || document.documentElement).backgroundColor || '';
	} catch (e) {
		bg = '';
	}

	var match = /rgba?\(([^)]+)\)/.exec(bg);

	if (match) {
		var parts = match[1].split(',').map(function(v) { return parseFloat(v); });

		if (parts.length >= 3 && (parts.length < 4 || parts[3] > 0.5)) {
			var linear = function(c) {
				c = c / 255;
				return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
			};
			var lum = 0.2126 * linear(parts[0]) + 0.7152 * linear(parts[1]) + 0.0722 * linear(parts[2]);

			return lum < 0.42 ? 'dark' : 'light';
		}
	}

	return (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';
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
	statusPollTimer: null,
	coreSettingsPending: null,
	statusSeq: 0,
	coreTask: { status: 'idle', progress: 0, message: '' },
	cdnMode: 'auto',
	cdnCustom: '',
	autostartPending: null,
	noticeEl: null,
	noticeTimer: null,

	load: function() {
		var self = this;

		/* The cached release is read here as well as after a manual check: it is
		 * the result of the last check, so a page opened later can still show the
		 * latest stable version without hitting the network. Reading the cache is
		 * local and silent; only the button starts a real check. */
		return Promise.all([callGetStatus(), callGetCoreTask(), callGetCoreCheck()]).then(function(res) {
			var cached = res[2];

			if (cached && cached.tag && !cached.pending && !cached.error)
				self.coreLatest = cached;

			return res;
		});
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
				self.notify(startError, true);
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
					self.notify(_('Service did not reach the requested state. Check the system log.'), true);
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
			self.notify(_('Failed: %s').format(err.message || String(err)), true);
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

	/* Inline feedback in the card column, like the other pages: the LuCI
	 * notification overlay covered the page and had to be dismissed by hand. */
	notify: function(text, isError) {
		if (!text || !this.noticeEl) return;
		var self = this;
		if (this.noticeTimer) {
			clearTimeout(this.noticeTimer);
			this.noticeTimer = null;
		}
		this.noticeEl.textContent = text;
		this.noticeEl.classList.toggle('error', !!isError);
		this.noticeEl.hidden = false;
		this.noticeTimer = setTimeout(function() {
			self.noticeTimer = null;
			if (self.noticeEl) self.noticeEl.hidden = true;
		}, isError ? 8000 : 4000);
	},

	coreTaskRunning: function() {
		return !!(this.coreTask && this.coreTask.status === 'running');
	},

	/* Release tags look like "v1.14.7-reF1nd" or "v1.15.0-alpha.16-reF1nd". Only
	 * the dotted numbers order them; a pre-release suffix only breaks ties, so a
	 * beta never outranks the stable build with the same number. */
	parseCoreVersion: function(tag) {
		if (!tag) return null;
		var s = String(tag).replace(/^v/i, '').replace(/-re[Ff]1nd$/i, '');
		var pre = null;
		var dash = s.indexOf('-');
		if (dash >= 0) {
			pre = s.slice(dash + 1).toLowerCase();
			s = s.slice(0, dash);
		}
		var parts = s.split('.');
		var nums = [];
		for (var i = 0; i < parts.length; i++) {
			if (!/^\d+$/.test(parts[i])) return null;
			nums.push(parseInt(parts[i], 10));
		}
		if (!nums.length) return null;
		return { nums: nums, pre: pre };
	},

	/* -1 when a is older than b, 0 when they are the same build, 1 when newer,
	 * null when either tag is not numeric (a custom build, for instance). */
	compareCoreTags: function(a, b) {
		var va = this.parseCoreVersion(a);
		var vb = this.parseCoreVersion(b);
		if (!va || !vb) return null;
		var len = Math.max(va.nums.length, vb.nums.length);
		for (var i = 0; i < len; i++) {
			var na = va.nums[i] || 0;
			var nb = vb.nums[i] || 0;
			if (na !== nb) return na < nb ? -1 : 1;
		}
		if (va.pre === vb.pre) return 0;
		if (!va.pre) return 1;
		if (!vb.pre) return -1;
		return va.pre < vb.pre ? -1 : 1;
	},

	/* The feed only carries stable releases, so the installed build can already
	 * be ahead of it: an older build installed from the pre-release era is newer
	 * than the current stable tag. Comparing numbers keeps that from being
	 * advertised as an update, which would silently move the user backwards. */
	coreRelation: function(st) {
		if (!st || !st.core_exists || !this.coreLatest || !this.coreLatest.tag) return 'unknown';
		var installed = st.core_tag || st.core_version || '';
		var cmp = this.compareCoreTags(installed, this.coreLatest.tag);
		if (cmp === null) return installed === this.coreLatest.tag ? 'same' : 'upgrade';
		if (cmp < 0) return 'upgrade';
		return cmp > 0 ? 'downgrade' : 'same';
	},

	/* What the button does depends on what is already on disk: nothing installed
	 * means a plain download, a newer release means an update, the same tag means
	 * the binary is downloaded again and swapped for itself. */
	coreInstallAction: function(st) {
		if (!st.core_exists) return 'install';
		var rel = this.coreRelation(st);
		if (rel === 'upgrade') return 'update';
		if (rel === 'downgrade') return 'replace';
		return 'reinstall';
	},

	coreInstallLabel: function(st) {
		var action = this.coreInstallAction(st);
		if (action === 'replace')
			return _('Install %s').format(this.coreTargetTag(st) || '');
		var labels = {
			install: _('Install Core'),
			update: _('Update Core'),
			reinstall: _('Reinstall')
		};
		return labels[action] || _('Install Core');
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
		els.latestSub.textContent = release.asset_name || '';
		els.latestSub.title = els.latestSub.textContent;

		if (!st.core_exists) {
			this.setCoreBadge(null);
			return;
		}
		/* The stable feed is the only source, so an installed build that is already
		 * ahead of it is neither "update available" nor "up to date": no badge. */
		var rel = this.coreRelation(st);
		this.setCoreBadge(rel === 'upgrade' ? 'update' : (rel === 'downgrade' ? null : 'latest'));
	},

	updateCoreCard: function(st) {
		var els = this.coreEls;
		if (!els) return;

		els.currentValue.textContent = st.core_exists
			? (st.core_version || st.core_tag || _('Installed'))
			: _('Not Installed');
		els.currentSub.textContent = st.core_exists
			? (st.arch || '-')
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
			var useCdn = (st.cdn_mode || 'auto') !== 'off';
			if (els.cdnToggle.checked !== useCdn) els.cdnToggle.checked = useCdn;
			els.cdnState.textContent = useCdn ? _('CDN Acceleration') : _('Direct');
		}

		/* Boot start lives on this card now. autostartPending holds the value
		 * while the RPC is in flight so the switch does not flick back. */
		var autostartOn = this.autostartPending != null ? this.autostartPending : !!st.autostart;
		if (els.autostartToggle.checked !== autostartOn) els.autostartToggle.checked = autostartOn;
		els.autostartToggle.disabled = this.autostartPending != null;
		els.autostartState.textContent = autostartOn ? _('Enabled') : _('Disabled');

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
		els.autostartState = E('span', { 'class': 'wrtbox-kv-note' }, _('Disabled'));
		els.cdnState = E('span', { 'class': 'wrtbox-kv-note' }, _('CDN Acceleration'));

		/* Drawn under the version it acts on, in place of the build line, so the
		 * card keeps exactly the same height while a download runs. */
		els.progressBar = E('progress', { 'max': '100', 'value': '0', 'hidden': true });
		els.progressText = E('span', { 'class': 'wrtbox-row-activity-text' });
		els.activity = E('div', { 'class': 'wrtbox-row-activity', 'hidden': true }, [els.progressBar, els.progressText]);

		els.checkBtn = E('button', {
			'type': 'button', 'class': 'cbi-button cbi-button-action wrtbox-btn-check',
			'click': function() { self.checkCoreUpdate(true); }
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

		els.autostartToggle = E('input', {
			'id': 'wrtbox-autostart-toggle',
			'type': 'checkbox',
			'checked': st.autostart ? 'checked' : null,
			'change': function(ev) {
				var on = ev.target.checked;
				self.coreEls.autostartState.textContent = on ? _('Enabled') : _('Disabled');
				self.autostartPending = on;
				self.statusSeq++;
				callSetAutostart(on ? '1' : '0').then(function(res) {
					self.autostartPending = null;
					if (!res || !res.ok) {
						self.notify(_('Failed: %s').format((res && res.error) || 'unknown'), true);
					}
					self.refreshCoreCard();
					self.refreshStatus();
				}).catch(function(err) {
					self.autostartPending = null;
					self.notify(_('Failed: %s').format(err.message || String(err)), true);
					self.refreshCoreCard();
					self.refreshStatus();
				});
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
				makeToggleRow(_('Boot Start'), els.autostartState, els.autostartToggle, 'wrtbox-autostart-toggle'),
				makeToggleRow(_('Download Acceleration'), els.cdnState, els.cdnToggle, 'wrtbox-cdn-toggle'),
				makeRow(_('Current Version'), [els.currentValue, els.currentSub, els.activity]),
				makeRow(_('Latest Version'), [els.latestValue, els.latestSub])
			]),
			E('div', { 'class': 'wrtbox-card-foot is-actions-only' }, [
				E('div', { 'class': 'wrtbox-actions' }, [els.checkBtn, els.installBtn, els.uninstallBtn])
			])
		]);
	},

	checkCoreUpdate: function(force) {
		var self = this;
		if (this.coreChecking) return;
		this.coreChecking = true;
		this.coreCheckFailed = false;
		this.refreshCoreCard();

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
			return callGetCoreCheck().then(function(res) {
				if (res && res.pending) {
					if (++tries > 120) throw new Error(_('Timed out'));
					return new Promise(function(resolve) { setTimeout(resolve, 800); }).then(poll);
				}
				return res;
			});
		};

		callCheckCoreUpdate(force ? '1' : '0').then(function(res) {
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
		var mode = patch.cdn_mode || this.cdnMode;

		this.setCoreSettingsBusy(true);
		this.statusSeq++;

		callSaveCoreSettings(mode, this.cdnCustom || '').then(function(res) {
			self.setCoreSettingsBusy(false);
			if (!res || !res.ok) {
				self.notify(_('Failed: %s').format((res && res.error) || 'unknown'), true);
				self.refreshCoreCard();
				return;
			}
			self.cdnMode = res.cdn_mode || mode;
			if (self.currentStatus) {
				self.currentStatus.cdn_mode = self.cdnMode;
			}
			self.notify(_('Settings saved.'));
			self.refreshCoreCard();
		}).catch(function(err) {
			self.setCoreSettingsBusy(false);
			self.notify(_('Failed: %s').format(err.message || String(err)), true);
			self.refreshCoreCard();
		});
	},

	setCoreSettingsBusy: function(on) {
		this.coreSettingsPending = on ? true : null;
		if (!this.coreEls) return;
		this.coreEls.cdnToggle.disabled = !!on;
	},

	/* ui.showModal() owns one shared dialog element and resets its class list on
	 * every open, so the marker has to be re-applied each time. It is what keeps
	 * the frame, the title and the dim backdrop painted by wrtbox.css instead of
	 * inheriting whatever theme is active. */
	showDialog: function(title, children) {
		var dlg = ui.showModal(title, children);
		if (dlg && dlg.classList) {
			dlg.classList.add('wrtbox-dialog');
			dlg.setAttribute('data-wrtbox-scheme', themeScheme());
		}
		return dlg;
	},

	/* A reinstall throws away a working binary to download the same version
	 * again, so it asks first — same guard as uninstall, except the cost is a
	 * short outage rather than a missing core. A plain first install has
	 * nothing to overwrite and stays a single click. Going backwards is never
	 * a one-click action either. */
	confirmInstallCore: function() {
		var self = this;
		var st = this.currentStatus || {};

		if (this.coreTaskRunning()) {
			this.notify(_('Another core operation is in progress.'), true);
			return;
		}

		var action = this.coreInstallAction(st);
		if (action === 'replace') {
			this.confirmReplaceCore(st);
			return;
		}
		if (action !== 'reinstall') {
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

		this.showDialog(_('Reinstall Core?'), [
			E('div', { 'class': 'cbi-map wrtbox-modal' }, [
				E('p', { 'class': 'wrtbox-confirm-lead' },
					_('The same core version is downloaded again and swapped in place. The service stops while the binary is replaced and starts again afterwards.')),
				E('ul', { 'class': 'wrtbox-confirm-list' }, [
					E('li', {}, _('Version to reinstall: %s').format(this.coreTargetTag(st) || '-')),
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

	coreTargetTag: function(st) {
		return ((this.coreLatest && this.coreLatest.tag) || (st && (st.core_tag || st.core_version)) || '').replace(/^v/, '');
	},

	/* The feed is stable-only, so a binary installed back when the pre-release
	 * channel existed can sit ahead of it. Clicking "update" there would move the
	 * user backwards, so that path spells out the direction first. */
	confirmReplaceCore: function(st) {
		var self = this;
		var target = this.coreTargetTag(st);

		var confirmBtn = E('button', {
			'type': 'button', 'class': 'cbi-button wrtbox-btn-caution',
			'click': function() {
				confirmBtn.disabled = true;
				confirmBtn.textContent = _('Replacing...');
				ui.hideModal();
				self.installCore();
			}
		}, _('Replace'));

		this.showDialog(_('Replace Core?'), [
			E('div', { 'class': 'cbi-map wrtbox-modal' }, [
				E('p', { 'class': 'wrtbox-confirm-lead' },
					_('The installed %s is newer than the latest stable release %s. Continuing replaces it with the stable build.')
						.format(st.core_tag || st.core_version || '-', target || '-')),
				E('ul', { 'class': 'wrtbox-confirm-list' }, [
					E('li', {}, _('Version to install: %s').format(target || '-')),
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
		callInstallCore(tag).then(function(res) {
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

		this.showDialog(_('Uninstall Core?'), [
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
		/* sum.mode is a canonical key from the backend: "tun", "ebpf",
		 * "both", "redirect", "tproxy", or a "+"-joined combination. The
		 * fallback keeps working with a summary cached by an older build,
		 * where only the raw inbound list exists. */
		var modeKey = sum.mode || '';
		if (!modeKey) {
			var foundModes = [];
			modes.forEach(function(mode) {
				if (/^tun\b/.test(mode)) foundModes.push('tun');
				else if (/^ebpf\b/.test(mode)) foundModes.push('ebpf');
				else if (/^redirect\b/.test(mode)) foundModes.push('redirect');
				else if (/^tproxy\b/.test(mode)) foundModes.push('tproxy');
			});
			var modeOrder = [ 'tun', 'ebpf', 'redirect', 'tproxy' ];
			var modeKeys = [];
			modeOrder.forEach(function(k) {
				if (foundModes.indexOf(k) >= 0) modeKeys.push(k);
			});
			modeKey = (modeKeys.length === 2 && modeKeys[0] === 'tun' && modeKeys[1] === 'ebpf')
				? 'both' : modeKeys.join('+');
		}
		var modeTokenLabels = { tun: 'TUN', ebpf: 'eBPF', redirect: 'REDIRECT', tproxy: 'TPROXY' };
		var modeLabel = modeKey === 'both'
			? modeTokenLabels.tun + ' + ' + modeTokenLabels.ebpf
			: modeKey.split('+').map(function(k) {
				return modeTokenLabels[k] || k.toUpperCase();
			}).join(' + ');
		var modeEl = '-';
		if (modeLabel) {
			/* The label names the configured interception; the mark beside an
			 * eBPF label reports what the running core actually attached. A
			 * stopped service has no mount to report, so no mark is shown. */
			var mountMark = null;
			if (isRunning && (modeKey === 'both' || modeKey.indexOf('ebpf') >= 0)) {
				var attach = st.ebpf_attach;
				var markText = '', markClass = '', markTitle = '';
				if (attach && attach.state === 'active') {
					markText = '\u25CF';
					markClass = 'is-ok';
					markTitle = _('eBPF attached (%s paths)').format(String(attach.attachments));
				} else if (attach && attach.state === 'waiting') {
					markText = '\u25CB';
					markClass = 'is-warning';
					markTitle = _('eBPF waiting for interfaces/paths (%s)').format(String(attach.waiting));
				} else if (attach && attach.state === 'failed') {
					markText = '\u2715';
					markClass = 'is-error';
					markTitle = _('eBPF failed to attach (state: %s)').format(String(attach.event || attach.state));
				} else {
					markText = '?';
					markClass = 'is-warning';
					markTitle = _('eBPF attach status unknown');
				}
				mountMark = E('span', { 'class': 'wrtbox-mode-mark ' + markClass, 'title': markTitle }, markText);
			}
			/* Only append children that actually exist: LuCI's E() turns a
			 * null child into the literal text "null", which showed up as
			 * "TUNnull" on configurations without an eBPF mount mark. */
			var modeChildren = [ modeLabel ];
			if (mountMark)
				modeChildren.push(' ', mountMark);
			modeEl = E('span', { 'class': 'wrtbox-mode' }, modeChildren);
		}

		var portParts = [];
		if (sum.api_port) portParts.push('API ' + sum.api_port);
		if (sum.clash_port) portParts.push('Clash ' + sum.clash_port);
		var panelLabel = _('Panel Port');
		var panelValue = portParts.length ? portParts.join(' · ') : '-';

		/* The inbounds that listen on a port are what a client connects to, so
		 * each is its own entry, labelled by what it serves rather than by how
		 * sing-box spells it: the mixed inbound is the proxy port, the direct
		 * one is the DNS listener dnsmasq forwards to. The interception
		 * inbounds stay out - the runtime mode row already names them. */
		var listeners = (sum.listeners && sum.listeners.length) ? sum.listeners : [];
		var listenerLabels = {
			mixed: _('Proxy Port'),
			direct: _('DNS Port'),
			socks: _('SOCKS Port'),
			http: _('HTTP Port')
		};
		/* The proxy port is the one people copy into a client, so it leads; the
		 * DNS listener is plumbing and comes last. Config order is otherwise
		 * kept. */
		var listenerRank = { mixed: 0, socks: 1, http: 2 };
		listeners = listeners.slice().sort(function(a, b) {
			var ra = listenerRank[a.type] != null ? listenerRank[a.type] : (a.type === 'direct' ? 3 : 2.5);
			var rb = listenerRank[b.type] != null ? listenerRank[b.type] : (b.type === 'direct' ? 3 : 2.5);
			return ra - rb;
		});
		var listenerLabel = function(ib) {
			return listenerLabels[ib.type] || _('%s Port').format(String(ib.type || '').toUpperCase());
		};
		/* What the port speaks, and the sing-box name for it, live in the tooltip:
		 * printing them beside the number needs a second line on this narrow
		 * column, which would make that row taller than every other row. */
		var listenerTools = {
			mixed: 'HTTP / SOCKS',
			socks: 'SOCKS5',
			http: 'HTTP',
			direct: ''
		};
		var listenerValue = function(ib) {
			var note = listenerTools[ib.type] || '';
			if (ib.network) note += (note ? ' · ' : '') + String(ib.network).toUpperCase();
			var hint = (ib.type || '') + (note ? ' (' + note + ')' : '');
			return E('span', { 'title': hint }, String(ib.port));
		};

		var listenerRows = [];
		/* The Panel Port follows the proxy listener it belongs with: it shares
		 * the mixed listener's row, and when there is no mixed listener it gets
		 * its own row after the listener rows. */
		var otherListeners = [];
		var panelPlaced = false;
		for (var li = 0; li < listeners.length; li++) {
			var lb = listeners[li];
			if (!panelPlaced && lb.type === 'mixed') {
				panelPlaced = true;
				listenerRows.push(makeSplitRow(listenerLabel(lb), listenerValue(lb),
					panelLabel, panelValue));
			} else {
				otherListeners.push(lb);
			}
		}
		for (var oi = 0; oi < otherListeners.length; oi += 2) {
			var leftIb = otherListeners[oi], rightIb = otherListeners[oi + 1];
			if (rightIb)
				listenerRows.push(makeSplitRow(listenerLabel(leftIb), listenerValue(leftIb),
					listenerLabel(rightIb), listenerValue(rightIb)));
			else
				listenerRows.push(makeRow(listenerLabel(leftIb), listenerValue(leftIb)));
		}
		if (!panelPlaced)
			listenerRows.push(makeRow(panelLabel, panelValue));

		/* Uptime and memory describe the same process, so they share one row.
		 * Both come from /proc on every poll, which is what makes a restart show
		 * up as the uptime dropping back to seconds. A clock reads faster than
		 * prose and always keeps the seconds: "3 h 12 min" leaves out the part
		 * that proves the row is alive. Hours keep counting past 24 rather than
		 * adding a day unit - this value cell is 80 px wide on the split row,
		 * and "12 天 23:59:59" wraps to a second line, which would break the row
		 * height the whole list is aligned to. */
		var formatUptime = function(secs) {
			secs = Math.max(0, Math.round(secs || 0));
			var pad = function(n) { return (n < 10 ? '0' : '') + n; };
			return pad(Math.floor(secs / 3600)) + ':' + pad(Math.floor(secs % 3600 / 60)) + ':' + pad(secs % 60);
		};
		var formatMemory = function(kb) {
			kb = Math.max(0, Math.round(kb || 0));
			return kb < 1024 ? kb + ' KB' : Math.round(kb / 1024) + ' MB';
		};

		var runtime = st.runtime || null;
		var runtimeRow = (isRunning && runtime && runtime.uptime != null)
			? makeSplitRow(_('Running Time'), formatUptime(runtime.uptime),
				_('Memory Usage'), formatMemory(runtime.rss))
			: makeSplitRow(_('Running Time'), '-', _('Memory Usage'), '-');

		/* The configuration rows and the service controls belong together: the
		 * rows are what the buttons act on, so they share one card instead of
		 * two half-empty ones. */
		var serviceState = isBusy ? 'is-busy' : (isRunning ? 'is-running' : 'is-stopped');
		var serviceCard = makeCard(makeHead(_('Overview'), statusBadge), [
			E('div', { 'class': 'wrtbox-kv-list' }, [
				makeRow(_('Profile'), st.active_profile_name || _('None')),
				makeRow(_('Runtime Mode'), modeEl)
			].concat(listenerRows, [runtimeRow])),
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

	/* poll.add() runs the callback synchronously, while the node render()
	 * returns is only inserted into the document after render() has returned.
	 * Registering from inside render() therefore handed the first callback a
	 * detached card, which removed itself from the poll queue - the page then
	 * kept showing "Stopped" and "-" until a reload fetched a fresh status in
	 * load(). Registering one task later means every poll starts on a card
	 * that is already in the page; a card that is momentarily detached now
	 * only skips a round, and unload() is what stops the timer. */
	startStatusPolling: function() {
		var self = this;

		if (this.statusPollFn) return;

		this.statusPollFn = function() {
			if (!self.overviewContainerEl || !document.body.contains(self.overviewContainerEl))
				return;
			if (document.hidden) return;
			return self.refreshStatus().catch(function(err) {
				console.error('Failed to poll WRTBox status:', err);
			});
		};

		this.statusPollTimer = window.setTimeout(function() {
			self.statusPollTimer = null;
			if (self.statusPollFn) poll.add(self.statusPollFn, STATUS_POLL_INTERVAL);
		}, 0);
	},

	refreshStatus: function() {
		var self = this;
		var seq = this.statusSeq;
		return callGetStatus().then(function(st) {
			/* Drop responses that were already in flight when a setting was
			 * saved; they carry the pre-change value and would flip the
			 * switch back to its old state. */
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
				'class': 'cbi-button wrtbox-btn-start',
				'click': function() { self.handleServiceAction('start'); }
			}, _('Start')),
			stop: E('button', {
				'type': 'button',
				'class': 'cbi-button wrtbox-btn-stop',
				'click': function() { self.handleServiceAction('stop'); }
			}, _('Stop')),
			restart: E('button', {
				'type': 'button',
				'class': 'cbi-button wrtbox-btn-restart',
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

		this.cdnMode = st.cdn_mode || 'auto';
		this.cdnCustom = st.cdn_custom || '';
		this.coreTask = (task && task.status && task.status !== 'idle')
			? task
			: { status: 'idle', progress: 0, message: '' };
		this.coreCardEl = this.buildCoreCard(st);
		this.noticeEl = E('div', { 'class': 'alert-message', 'hidden': true });
		this.overviewContainerEl = E('div', {}, []);

		this.renderOverviewContent(st);

		if (this.coreTaskRunning()) this.startCorePolling();

		this.startStatusPolling();

		return E('div', { 'class': 'cbi-map wrtbox-overview-page', 'data-wrtbox-scheme': themeScheme() }, [
			this.noticeEl,
			this.overviewContainerEl
		]);
	},

	unload: function() {
		if (this.noticeTimer) {
			clearTimeout(this.noticeTimer);
			this.noticeTimer = null;
		}
		if (this.statusPollTimer) {
			clearTimeout(this.statusPollTimer);
			this.statusPollTimer = null;
		}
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
