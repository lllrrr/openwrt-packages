'use strict';
'require view';
'require rpc';

var callGetAbout = rpc.declare({ object: 'luci.wrtmimi', method: 'get_about' });
var callCheckUpdate = rpc.declare({ object: 'luci.wrtmimi', method: 'check_plugin_update', params: ['force'] });
var callGetCheck = rpc.declare({ object: 'luci.wrtmimi', method: 'get_plugin_check' });
var callGetTask = rpc.declare({ object: 'luci.wrtmimi', method: 'get_plugin_task' });
var callInstall = rpc.declare({ object: 'luci.wrtmimi', method: 'install_plugin', params: ['tag'] });

/* Keep this in sync with the CSS_VERSION used by the other views. */
var CSS_VERSION = '27';

function loadStylesheet() {
	if (document.getElementById('wrtmimi-theme-style')) return;
	var link = document.createElement('link');
	link.id = 'wrtmimi-theme-style';
	link.rel = 'stylesheet';
	link.href = '/luci-static/resources/wrtmimi.css?v=' + CSS_VERSION;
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

/* The manager script reports in English so its log stays greppable; the page
 * turns those strings into sentences the user can read. */
var ERROR_MAP = {
	'No release source reachable. Check the network.': 'No release source reachable. Check the network.',
	'No release package found for this repository yet.': 'No release package found for this repository yet.',
	'Service is busy': 'Service is busy',
	'Plugin task is already running': 'Plugin task is already running',
	'Invalid tag format': 'Invalid tag format'
};

function localizeError(msg) {
	msg = (msg == null ? '' : String(msg)).trim();
	if (!msg) return _('unknown');
	if (ERROR_MAP[msg]) return _(ERROR_MAP[msg]);
	if (msg.indexOf('Install failed: ') === 0)
		return _('Install failed: %s').format(localizeError(msg.slice('Install failed: '.length)));
	if (msg.indexOf('Check failed: ') === 0)
		return _('Check failed: %s').format(localizeError(msg.slice('Check failed: '.length)));
	return msg;
}

return view.extend({
	localValEl: null,
	remoteValEl: null,
	remoteSubEl: null,
	badgeEl: null,
	checkBtn: null,
	updateBtn: null,
	pollTimer: null,
	installed: '',
	checking: false,
	installing: false,

	setLocalVersion: function(v) {
		this.installed = (v || '').trim();
		if (this.localValEl) this.localValEl.textContent = this.installed || _('unknown');
	},

	setRemoteVersion: function(v, note) {
		if (this.remoteValEl) this.remoteValEl.textContent = (v || '').trim() || '—';
		if (this.remoteSubEl) {
			this.remoteSubEl.textContent = note || '';
			this.remoteSubEl.title = note || '';
		}
	},

	setBadge: function(state) {
		if (!this.badgeEl) return;
		var labels = { update: _('Update available'), latest: _('Up to date') };
		var classes = { update: 'is-warning', latest: 'is-active' };
		if (!state) {
			this.badgeEl.hidden = true;
			return;
		}
		this.badgeEl.hidden = false;
		this.badgeEl.className = 'wrtmimi-pill' + (classes[state] ? ' ' + classes[state] : '');
		this.badgeEl.textContent = labels[state] || '';
	},

	setStatus: function(kind, text) {
		if (!this.remoteSubEl) return;
		this.remoteSubEl.textContent = text || '';
		this.remoteSubEl.title = text || '';
		this.remoteSubEl.classList.toggle('is-error', kind === 'error');
		if (kind === 'error') {
			this.remoteValEl.textContent = '—';
			this.setBadge(null);
		}
	},

	stopPolling: function() {
		if (this.pollTimer) {
			clearTimeout(this.pollTimer);
			this.pollTimer = null;
		}
	},

	load: function() { return callGetAbout(); },

	render: function(data) {
		loadStylesheet();

		var self = this;
		var info = data || {};
		var version = (info.version || '').trim();
		var url = (info.project_url || '').trim() || 'https://github.com/OpenSourceVision/luci-app-wrtmimi';
		this.installed = version;

		var makeHead = function(title, extra) {
			var head = E('div', { 'class': 'wrtmimi-card-head' }, [E('h3', {}, title)]);
			if (extra) head.appendChild(extra);
			return head;
		};
		var makeRow = function(label, value) {
			return E('div', { 'class': 'wrtmimi-kv' }, [
				E('span', { 'class': 'wrtmimi-kv-label' }, label),
				E('div', { 'class': 'wrtmimi-kv-value' }, value)
			]);
		};

		var link = E('a', {
			'href': url,
			'target': '_blank',
			'rel': 'noopener noreferrer'
		}, url);

		this.localValEl = E('span', { 'class': 'wrtmimi-version' }, version || _('unknown'));
		this.remoteValEl = E('span', { 'class': 'wrtmimi-version' }, '—');
		this.remoteSubEl = E('div', { 'class': 'wrtmimi-kv-sub' }, _('Not checked yet'));
		this.badgeEl = E('span', { 'class': 'wrtmimi-pill', 'hidden': true });

		this.checkBtn = E('button', {
			'type': 'button',
			'class': 'cbi-button cbi-button-action wrtmimi-btn-check',
			'click': function() { self.handleCheck(); }
		}, _('Check for updates'));

		this.updateBtn = E('button', {
			'type': 'button',
			'class': 'cbi-button cbi-button-positive',
			'disabled': true,
			'click': function() { self.handleInstall(); }
		}, _('Update Now'));

		var card = E('div', { 'class': 'wrtmimi-card wrtmimi-about-card' }, [
			makeHead(_('WrtMiMi'), this.badgeEl),
			E('div', { 'class': 'wrtmimi-kv-list' }, [
				makeRow(_('Project Homepage'), link),
				makeRow(_('Local Version'), this.localValEl),
				makeRow(_('Remote Version'), [this.remoteValEl, this.remoteSubEl])
			]),
			E('div', { 'class': 'wrtmimi-card-foot is-actions-only' }, [
				E('div', { 'class': 'wrtmimi-actions' }, [ this.checkBtn, this.updateBtn ])
			])
		]);

		return E('div', { 'class': 'cbi-map wrtmimi-about-page', 'data-wrtmimi-scheme': themeScheme() }, [
			E('div', { 'class': 'wrtmimi-about-stack' }, [ card ])
		]);
	},

	handleCheck: function() {
		var self = this;

		this.stopPolling();
		this.checking = true;
		this.checkBtn.disabled = true;
		this.checkBtn.textContent = _('Checking...');
		this.checkBtn.classList.add('is-busy');
		this.updateBtn.disabled = true;
		this.updateBtn.removeAttribute('data-tag');
		this.setBadge(null);
		this.setRemoteVersion('—');
		this.setStatus('info', _('Checking for updates...'));

		callCheckUpdate('1').then(function() {
			self.pollCheck();
		}).catch(function(err) {
			self.resetCheck(_('Check failed: %s').format(localizeError(err.message || String(err))));
		});
	},

	resetCheck: function(errorText) {
		this.checking = false;
		this.checkBtn.disabled = false;
		this.checkBtn.textContent = _('Check for updates');
		this.checkBtn.classList.remove('is-busy');
		if (errorText) this.setStatus('error', errorText);
	},

	pollCheck: function() {
		var self = this;

		var tick = function() {
			Promise.all([ callGetCheck(), callGetTask() ]).then(function(res) {
				var check = res[0] || {};
				var task = res[1] || {};

				if (check.pending || task.status === 'running') {
					self.pollTimer = setTimeout(tick, 700);
					return;
				}

				self.checking = false;
				self.checkBtn.disabled = false;
				self.checkBtn.textContent = _('Check for updates');
				self.checkBtn.classList.remove('is-busy');

				if (check.ok === false || (check.error && !check.tag)) {
					self.setBadge(null);
					self.setStatus('error', _('Check failed: %s').format(localizeError(check.error || _('unknown'))));
					return;
				}

				if (check.installed) self.setLocalVersion(check.installed);

				/* Display the package version (e.g. 261226.1300) rather than the
				 * release tag (261226_1257) so it is comparable with Local Version. */
				var remoteVer = check.version || check.tag || '';

				if (!check.has_update) {
					self.updateBtn.disabled = true;
					self.setBadge('latest');
					self.setRemoteVersion(remoteVer);
					self.setStatus('ok', _('You are running the latest version.'));
					return;
				}

				self.updateBtn.disabled = false;
				self.updateBtn.setAttribute('data-tag', check.tag || '');
				self.setBadge('update');
				self.setRemoteVersion(remoteVer);
				self.setStatus('info', _('New version %s is available.').format(remoteVer));
			}).catch(function(err) {
				self.resetCheck(_('Check failed: %s').format(localizeError(err.message || String(err))));
			});
		};

		/* Give the detached worker a moment to publish its running state
		 * before the first poll reads the previous check result. */
		self.pollTimer = setTimeout(tick, 300);
	},

	handleInstall: function() {
		var self = this;
		var tag = this.updateBtn.getAttribute('data-tag') || '';

		this.installing = true;
		this.updateBtn.disabled = true;
		this.updateBtn.textContent = _('Updating...');
		this.updateBtn.classList.add('is-busy');
		this.checkBtn.disabled = true;
		this.setStatus('info', _('Downloading and installing the update...'));

		callInstall(tag).then(function(res) {
			if (!res || !res.ok) {
				self.resetInstall();
				self.setStatus('error', _('Update failed: %s').format(localizeError((res && res.error) || _('unknown'))));
				return;
			}
			self.pollInstall();
		}).catch(function(err) {
			self.resetInstall();
			self.setStatus('error', _('Update failed: %s').format(localizeError(err.message || String(err))));
		});
	},

	resetInstall: function() {
		this.installing = false;
		this.updateBtn.disabled = false;
		this.updateBtn.textContent = _('Update Now');
		this.updateBtn.classList.remove('is-busy');
		this.checkBtn.disabled = false;
	},

	pollInstall: function() {
		var self = this;

		var tick = function() {
			callGetTask().then(function(task) {
				task = task || {};

				if (task.status === 'running') {
					self.setStatus('info', _('Updating...'));
					self.pollTimer = setTimeout(tick, 900);
					return;
				}

				self.checkBtn.disabled = false;
				self.updateBtn.textContent = _('Update Now');
				self.updateBtn.classList.remove('is-busy');

				if (task.status === 'error') {
					self.installing = false;
					self.updateBtn.disabled = false;
					self.setStatus('error', _('Update failed: %s').format(localizeError(task.message || _('unknown'))));
					return;
				}

				var v = task.installed || task.version || '';
				self.setLocalVersion(v);
				self.setRemoteVersion(v);
				self.setStatus('ok', _('Updated successfully. Reloading...'));
				self.setBadge(null);
				self.updateBtn.disabled = true;
				self.installing = false;
				setTimeout(function() { window.location.reload(); }, 1200);
			}).catch(function(err) {
				self.resetInstall();
				self.setStatus('error', _('Update failed: %s').format(localizeError(err.message || String(err))));
			});
		};

		tick();
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
