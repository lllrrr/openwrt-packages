'use strict';
'require view';
'require form';
'require rpc';

var callSyncCron = rpc.declare({ object: 'luci.wrtbox', method: 'sync_cron' });
var callGetStatus = rpc.declare({ object: 'luci.wrtbox', method: 'get_status' });
var callCheckCoreUpdate = rpc.declare({ object: 'luci.wrtbox', method: 'check_core_update', params: ['channel'] });
var callInstallCore = rpc.declare({ object: 'luci.wrtbox', method: 'install_core', params: ['channel', 'tag'] });
var callUninstallCore = rpc.declare({ object: 'luci.wrtbox', method: 'uninstall_core' });
var callGetCoreTask = rpc.declare({ object: 'luci.wrtbox', method: 'get_core_task' });
var callSaveCdn = rpc.declare({ object: 'luci.wrtbox', method: 'save_cdn', params: ['enabled', 'url'] });
var callTestCdn = rpc.declare({ object: 'luci.wrtbox', method: 'test_cdn', params: ['url'] });

function loadStylesheet() {
	if (document.getElementById('wrtbox-theme-style')) return;
	var link = document.createElement('link');
	link.id = 'wrtbox-theme-style';
	link.rel = 'stylesheet';
	link.href = '/luci-static/resources/wrtbox.css';
	document.head.appendChild(link);
}

function parseCronTime(value) {
	var fields = String(value || '').trim().split(/\s+/);
	if (fields.length !== 5 || !/^\d{1,2}$/.test(fields[0]) || !/^\d{1,2}$/.test(fields[1])) return null;
	var minute = Number(fields[0]), hour = Number(fields[1]);
	if (minute > 59 || hour > 23) return null;
	return {
		time: (hour < 10 ? '0' : '') + hour + ':' + (minute < 10 ? '0' : '') + minute,
		daily: fields[2] === '*' && fields[3] === '*' && fields[4] === '*'
	};
}

function dailyCronFromTime(value) {
	var match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value || '');
	return match ? Number(match[2]) + ' ' + Number(match[1]) + ' * * *' : null;
}

return view.extend({
	taskPollTimer: null,
	latestRelease: null,
	mapObj: null,

	load: function() {
		return Promise.all([callGetStatus(), callGetCoreTask()]);
	},

	syncCdnFromForm: function() {
		if (!this.mapObj) return Promise.resolve();
		var enabledOpt = this.mapObj.lookupOption('cdn_enabled', 'main');
		var urlOpt = this.mapObj.lookupOption('cdn_url', 'main');
		var enabled = enabledOpt && enabledOpt[0] ? enabledOpt[0].formvalue('main') : '1';
		var url = urlOpt && urlOpt[0] ? (urlOpt[0].formvalue('main') || '').trim() : '';
		return callSaveCdn(enabled || '0', url);
	},

	getChannelFromForm: function() {
		if (!this.mapObj) return 'stable';
		var opt = this.mapObj.lookupOption('core_channel', 'main');
		return (opt && opt[0] && opt[0].formvalue('main')) || 'stable';
	},

	render: function(data) {
		var self = this;
		loadStylesheet();
		var st = (data && data[0]) || {};
		var task = (data && data[1]) || {};
		var m = new form.Map('wrtbox');
		this.mapObj = m;
		var s = m.section(form.NamedSection, 'main', 'main');
		s.anonymous = true;
		s.addremove = false;

		var o = s.option(form.Value, 'core_path', _('Core Binary Path'),
			_('Independent installation path for sing-box. Does not overwrite /usr/bin/sing-box.'));
		o.value('/usr/libexec/wrtbox/sing-box', '/usr/libexec/wrtbox/sing-box (' + _('Flash') + ')');
		o.value('/tmp/wrtbox/sing-box', '/tmp/wrtbox/sing-box (' + _('RAM') + ')');
		o.value('/opt/wrtbox/sing-box', '/opt/wrtbox/sing-box (' + _('External') + ')');
		o.default = '/usr/libexec/wrtbox/sing-box';
		o.rmempty = false;

		o = s.option(form.ListValue, 'core_channel', _('Release Channel'));
		o.value('stable', _('Stable'));
		o.value('prerelease', _('Testing'));
		o.default = 'stable';

		o = s.option(form.Flag, 'cdn_enabled', _('CDN Acceleration'),
			_('Accelerate GitHub downloads for core binary installation and updates.'));
		o.default = '1';
		o.rmempty = false;

		o = s.option(form.Value, 'cdn_url', _('CDN URL'));
		[
			'https://ghfast.top/', 'https://gh-proxy.com/', 'https://gh-proxy.org/',
			'https://ghproxy.net/', 'https://gh.llkk.cc/', 'https://ghproxy.cc/',
			'https://mirror.ghproxy.com/', 'https://gh.ddlc.top/', 'https://v6.gh-proxy.com/',
			'https://edgeone.gh-proxy.com/'
		].forEach(function(url) { o.value(url, url); });
		o.default = 'https://ghfast.top/';
		o.depends('cdn_enabled', '1');

		var cdnResult = E('div', {});
		var updateInfo = E('div', {}, st.core_exists
			? _('Current: %s (%s)').format(st.core_version || st.core_tag || _('Installed'), st.arch || '-')
			: _('Core binary not installed yet (%s).').format(st.arch || '-'));
		var progressBar = E('progress', { 'max': '100', 'value': '0' });
		var progressMessage = E('span', {});
		var progressBox = E('div', { 'hidden': true }, [progressBar, progressMessage]);
		var pendingUninstall = false;
		var installBtn;
		var uninstallBtn = E('button', {
			'type': 'button', 'class': 'cbi-button cbi-button-negative',
			'hidden': !st.core_exists,
			'click': function() {
				if (!pendingUninstall) {
					pendingUninstall = true;
					uninstallBtn.textContent = _('Confirm Uninstall');
					setTimeout(function() {
						if (pendingUninstall) {
							pendingUninstall = false;
							uninstallBtn.textContent = _('Uninstall Core');
						}
					}, 4000);
					return;
				}
				pendingUninstall = false;
				uninstallBtn.disabled = true;
				uninstallBtn.textContent = _('Uninstall Core');
				callUninstallCore().then(function(res) {
					uninstallBtn.disabled = false;
					if (!res || !res.ok) {
						updateInfo.textContent = _('Failed: %s').format((res && res.error) || 'unknown');
						return;
					}
					self.latestRelease = null;
					uninstallBtn.hidden = true;
					installBtn.textContent = _('Install Core');
					progressBox.hidden = true;
					updateInfo.textContent = _('Core uninstalled.');
				});
			}
		}, _('Uninstall Core'));

		installBtn = E('button', {
			'type': 'button', 'class': 'cbi-button cbi-button-apply',
			'click': function() {
				var channel = self.getChannelFromForm();
				var tag = self.latestRelease && self.latestRelease.tag ? self.latestRelease.tag : '';
				installBtn.disabled = true;
				self.syncCdnFromForm().then(function() { return callInstallCore(channel, tag); }).then(function(res) {
					installBtn.disabled = false;
					if (!res || !res.ok) {
						updateInfo.textContent = _('Failed: %s').format((res && res.error) || 'unknown');
						return;
					}
					startPolling();
				}).catch(function(err) {
					installBtn.disabled = false;
					updateInfo.textContent = _('Failed: %s').format(err.message || String(err));
				});
			}
		}, st.core_exists ? _('Update Core') : _('Install Core'));

		function startPolling() {
			if (self.taskPollTimer) clearInterval(self.taskPollTimer);
			var tick = function() {
				callGetCoreTask().then(function(t) {
					if (!t || (t.status === 'idle' && !t.message)) {
						progressBox.hidden = true;
						return;
					}
					progressBox.hidden = false;
					progressBar.value = Math.max(0, Math.min(100, Number(t.progress) || 0));
					progressMessage.textContent = t.message || '';
					if (t.status === 'success' || t.status === 'error') {
						clearInterval(self.taskPollTimer);
						self.taskPollTimer = null;
						if (t.status === 'success') callGetStatus().then(function(ns) {
							if (ns && ns.core_exists) {
								installBtn.textContent = _('Update Core');
								uninstallBtn.hidden = false;
								updateInfo.textContent = _('Current: %s (%s)').format(ns.core_version || ns.core_tag || _('Installed'), ns.arch || '-');
							}
						});
					}
				});
			};
			tick();
			self.taskPollTimer = setInterval(tick, 1500);
		}

		o = s.option(form.DummyValue, '_core_actions', _('Core Management'));
		o.renderWidget = function() {
			var checkBtn = E('button', {
				'type': 'button', 'class': 'cbi-button cbi-button-action',
				'click': function() {
					var btn = checkBtn;
					btn.disabled = true;
					updateInfo.textContent = _('Checking...');
					self.syncCdnFromForm().then(function() { return callCheckCoreUpdate(self.getChannelFromForm()); }).then(function(res) {
						btn.disabled = false;
						if (!res || !res.ok) {
							updateInfo.textContent = _('Check failed: %s').format((res && res.error) || 'unknown');
							return;
						}
						self.latestRelease = res;
						updateInfo.innerHTML = '';
						updateInfo.appendChild(E('strong', {}, _('Latest: ')));
						updateInfo.appendChild(E('code', {}, res.tag || '-'));
						updateInfo.appendChild(document.createTextNode(' (' + (res.prerelease ? _('Testing') : _('Stable')) + ')'));
						if (res.asset_name) updateInfo.appendChild(document.createTextNode(' ' + res.asset_name));
						installBtn.textContent = _('Install (%s)').format(res.tag);
					}).catch(function(err) {
						btn.disabled = false;
						updateInfo.textContent = _('Check failed: %s').format(err.message || String(err));
					});
				}
			}, _('Check'));
			var testBtn = E('button', {
				'type': 'button', 'class': 'cbi-button',
				'click': function() {
					var urlOpt = self.mapObj.lookupOption('cdn_url', 'main');
					var url = urlOpt && urlOpt[0] ? (urlOpt[0].formvalue('main') || '').trim() : '';
					testBtn.disabled = true;
					cdnResult.textContent = _('Testing all CDNs...');
					callTestCdn(url).then(function(res) {
						testBtn.disabled = false;
						cdnResult.innerHTML = '';
						if (!res || !res.ok || !res.best_url) {
							cdnResult.textContent = (res && res.error) || _('All CDN nodes failed or timed out');
							return;
						}
						var enabledOpt = self.mapObj.lookupOption('cdn_enabled', 'main');
					if (enabledOpt && enabledOpt[0] && enabledOpt[0].getUIElement) {
						var enabledEl = enabledOpt[0].getUIElement('main');
						if (enabledEl && enabledEl.setValue) enabledEl.setValue('1');
					}
					if (urlOpt && urlOpt[0] && urlOpt[0].getUIElement) {
						var urlEl = urlOpt[0].getUIElement('main');
						if (urlEl && urlEl.setValue) urlEl.setValue(res.best_url);
					}
					cdnResult.appendChild(E('p', {}, _('Fastest: %s (%d ms, %d/%d available)').format(res.best_url, res.best_latency_ms || 0, res.available || 0, res.tested || 0)));
					if (res.results && res.results.length) cdnResult.appendChild(E('div', {}, res.results.map(function(item) {
						var label = item.url.replace(/^https?:\/\//, '').replace(/\/$/, '');
						return E('p', {}, item.ok ? label + ' (' + item.latency_ms + ' ms)' : label + ' (' + _('Failed') + ')');
					})));
					}).catch(function(err) {
						testBtn.disabled = false;
						cdnResult.textContent = _('Failed: %s').format(err.message || String(err));
					});
				}
			}, _('Test CDN'));
			return E('div', {}, [
				E('div', {}, [testBtn, ' ', checkBtn, ' ', installBtn, ' ', uninstallBtn]),
				cdnResult, updateInfo, progressBox
			]);
		};

		o = s.option(form.Flag, 'core_auto_update', _('Auto-Update Core'));
		o.default = '0';
		o = s.option(form.Value, 'core_update_cron', _('Daily Update Time'));
		o.default = '0 4 * * 1';
		o.rmempty = false;
		o.depends('core_auto_update', '1');
		var renderCronWidget = o.renderWidget;
		o.renderWidget = function(section_id, option_index, cfgvalue) {
			var cronInfo = parseCronTime(cfgvalue || this.default);
			var widget = renderCronWidget.call(this, section_id, option_index, cfgvalue);
			widget.type = 'time';
			widget.step = '60';
			widget.required = true;
			widget.value = cronInfo ? cronInfo.time : '';
			return E('div', {}, [
				widget,
				E('div', {
					'class': 'cbi-value-description' + (!cronInfo || !cronInfo.daily ? ' is-warning' : '')
				}, cronInfo
					? (cronInfo.daily ? _('Runs every day at the router local time.') : _('This schedule is not daily; saving will change it to daily.'))
					: _('This schedule cannot be shown as a time. Choose a daily time before enabling auto-update.'))
			]);
		};
		o.validate = function(section_id, value) {
			return dailyCronFromTime(value) ? true : _('Please choose a valid daily update time.');
		};
		var writeCronValue = o.write;
		o.write = function(section_id, value) {
			var cron = dailyCronFromTime(value);
			return cron ? writeCronValue.call(this, section_id, cron) : false;
		};

		if (task && task.status === 'running') startPolling();

		/* form.Map.render() is asynchronous; wait for its DOM before building the view. */
		return m.render().then(function(formEl) {
			return E('div', { 'class': 'cbi-map wrtbox-settings-page' }, [
				E('h2', {}, _('Core')),
				formEl
			]);
		});
	},

	handleSaveApply: function(ev, mode) {
		return this.super('handleSaveApply', [ev, mode]).then(function() { return callSyncCron(); });
	}
});
