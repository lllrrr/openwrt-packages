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

		var cdnResult = E('div', { 'class': 'wrtbox-result' });
		var updateInfo = E('div', { 'class': 'wrtbox-result' }, st.core_exists
			? _('Current: %s (%s)').format(st.core_version || st.core_tag || _('Installed'), st.arch || '-')
			: _('Core binary not installed yet (%s).').format(st.arch || '-'));
		var progressBox = E('div', { 'class': 'wrtbox-progress', 'style': 'display:none' });
		var pendingUninstall = false;
		var installBtn;
		var uninstallBtn = E('button', {
			'type': 'button', 'class': 'cbi-button cbi-button-negative',
			'style': st.core_exists ? '' : 'display:none',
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
						updateInfo.classList.add('is-error');
						updateInfo.textContent = _('Failed: %s').format((res && res.error) || 'unknown');
						return;
					}
					self.latestRelease = null;
					uninstallBtn.style.display = 'none';
					installBtn.textContent = _('Install Core');
					progressBox.style.display = 'none';
					updateInfo.classList.remove('is-error');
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
						updateInfo.classList.add('is-error');
						updateInfo.textContent = _('Failed: %s').format((res && res.error) || 'unknown');
						return;
					}
					startPolling();
				}).catch(function(err) {
					installBtn.disabled = false;
					updateInfo.classList.add('is-error');
					updateInfo.textContent = _('Failed: %s').format(err.message || String(err));
				});
			}
		}, st.core_exists ? _('Update Core') : _('Install Core'));

		function startPolling() {
			if (self.taskPollTimer) clearInterval(self.taskPollTimer);
			var tick = function() {
				callGetCoreTask().then(function(t) {
					if (!t || (t.status === 'idle' && !t.message)) {
						progressBox.style.display = 'none';
						return;
					}
					progressBox.style.display = '';
					progressBox.innerHTML = '';
					var color = t.status === 'error' ? '#dc5454' : (t.status === 'success' ? '#27ae60' : '#5575e8');
					progressBox.appendChild(E('div', { 'class': 'wrtbox-progress-track' }, [
						E('div', { 'class': 'wrtbox-progress-bar', 'style': 'width:' + (t.progress || 0) + '%;background:' + color })
					]));
					progressBox.appendChild(E('div', { 'class': 'wrtbox-progress-message' }, t.message || ''));
					if (t.status === 'success' || t.status === 'error') {
						clearInterval(self.taskPollTimer);
						self.taskPollTimer = null;
						if (t.status === 'success') callGetStatus().then(function(ns) {
							if (ns && ns.core_exists) {
								installBtn.textContent = _('Update Core');
								uninstallBtn.style.display = '';
								updateInfo.classList.remove('is-error');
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
					updateInfo.classList.remove('is-error');
					updateInfo.textContent = _('Checking...');
					self.syncCdnFromForm().then(function() { return callCheckCoreUpdate(self.getChannelFromForm()); }).then(function(res) {
						btn.disabled = false;
						if (!res || !res.ok) {
							updateInfo.classList.add('is-error');
							updateInfo.textContent = _('Check failed: %s').format((res && res.error) || 'unknown');
							return;
						}
						self.latestRelease = res;
						updateInfo.innerHTML = '';
						updateInfo.appendChild(E('strong', {}, _('Latest: ')));
						updateInfo.appendChild(E('code', {}, res.tag || '-'));
						updateInfo.appendChild(E('span', { 'class': 'wrtbox-release-badge' + (res.prerelease ? ' is-testing' : '') }, res.prerelease ? _('Testing') : _('Stable')));
						if (res.asset_name) updateInfo.appendChild(E('span', { 'class': 'wrtbox-asset-name' }, res.asset_name));
						installBtn.textContent = _('Install (%s)').format(res.tag);
					}).catch(function(err) {
						btn.disabled = false;
						updateInfo.classList.add('is-error');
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
					cdnResult.classList.remove('is-error');
					cdnResult.textContent = _('Testing all CDNs...');
					callTestCdn(url).then(function(res) {
						testBtn.disabled = false;
						cdnResult.innerHTML = '';
						if (!res || !res.ok || !res.best_url) {
							cdnResult.classList.add('is-error');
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
					cdnResult.appendChild(E('div', { 'class': 'wrtbox-cdn-best' }, _('Fastest: %s (%d ms, %d/%d available)').format(res.best_url, res.best_latency_ms || 0, res.available || 0, res.tested || 0)));
					if (res.results && res.results.length) cdnResult.appendChild(E('div', { 'class': 'wrtbox-cdn-list' }, res.results.map(function(item) {
						var label = item.url.replace(/^https?:\/\//, '').replace(/\/$/, '');
						return E('span', { 'class': 'wrtbox-cdn-pill' + (item.url === res.best_url ? ' is-best' : '') + (!item.ok ? ' is-failed' : '') }, item.ok ? label + ' (' + item.latency_ms + ' ms)' : label + ' (' + _('Failed') + ')');
					})));
					}).catch(function(err) {
						testBtn.disabled = false;
						cdnResult.classList.add('is-error');
						cdnResult.textContent = _('Failed: %s').format(err.message || String(err));
					});
				}
			}, _('Test CDN'));
			return E('div', { 'class': 'wrtbox-core-actions' }, [
				E('div', { 'class': 'wrtbox-button-row' }, [checkBtn, installBtn, uninstallBtn, testBtn]),
				cdnResult, updateInfo, progressBox
			]);
		};

		o = s.option(form.Flag, 'core_auto_update', _('Auto-Update Core'));
		o.default = '0';
		o = s.option(form.Value, 'core_update_cron', _('Cron Schedule'));
		o.default = '0 4 * * 1';
		o.depends('core_auto_update', '1');

		if (task && task.status === 'running') startPolling();

		var style = E('style', {}, [
			'.wrtbox-core-settings .cbi-input-text,.wrtbox-core-settings .cbi-input-select{max-width:520px;min-height:40px;padding:8px 12px;border:1px solid var(--wb-border);border-radius:var(--wb-radius-control);background:var(--wb-surface-inset);color:var(--wb-foreground)}',
			'.wrtbox-core-settings .cbi-button{transition:transform .15s ease,filter .15s ease}',
			'.wrtbox-core-settings .cbi-button:hover:not(:disabled){filter:brightness(1.12);transform:translateY(-1px)}',
			'.wrtbox-core-settings .cbi-button-apply,.wrtbox-core-settings .cbi-button-action{background:var(--wb-primary,#5e72e4);border-color:var(--wb-primary,#5e72e4)}',
			'.wrtbox-core-actions{display:grid;gap:12px;width:100%}.wrtbox-button-row{display:flex;flex-wrap:wrap;gap:9px;align-items:center}',
			'.wrtbox-result{font-size:13px;line-height:1.6;color:var(--wb-muted);overflow-wrap:anywhere}.wrtbox-result.is-error{color:var(--danger,#f5365c)}',
			'.wrtbox-release-badge{display:inline-flex;margin-left:9px;padding:3px 9px;border-radius:999px;background:#218652;color:#fff;font-size:11px;font-weight:700}.wrtbox-release-badge.is-testing{background:#bf741f}.wrtbox-asset-name{margin-left:10px;opacity:.75}',
			'.wrtbox-progress{padding:12px 14px;border:1px solid var(--wb-border);border-radius:var(--radius-panel,10px);background:var(--wb-surface-soft);color:var(--wb-foreground)}.wrtbox-progress-track{height:8px;overflow:hidden;border-radius:var(--radius-pill,99px);background:var(--wb-surface-inset)}.wrtbox-progress-bar{height:100%;transition:width .3s ease}.wrtbox-progress-message{margin-top:8px;font-size:12px;overflow-wrap:anywhere}',
			'.wrtbox-cdn-best{margin-bottom:8px;color:var(--success,#2dce89);font-weight:700}.wrtbox-cdn-list{display:flex;flex-wrap:wrap;gap:7px}.wrtbox-cdn-pill{padding:4px 9px;border-radius:999px;background:var(--wb-surface-inset);color:var(--wb-foreground);font-size:11px}.wrtbox-cdn-pill.is-best{background:var(--success-bg,var(--success,#2dce89));color:var(--text-on-accent,#fff)}.wrtbox-cdn-pill.is-failed{opacity:.55}',
			'@media(max-width:720px){.wrtbox-button-row .cbi-button{flex:1 1 auto}}'
		].join('\n'));

		/* form.Map.render() is asynchronous; wait for its DOM before building the view. */
		return m.render().then(function(formEl) {
			return E('div', { 'class': 'wrtbox-core-settings' }, [
				style,
				E('link', { 'rel': 'stylesheet', 'href': L.resource('view/wrtbox/common.css') }),
				E('h2', { 'class': 'page-title-bar' }, _('Core')),
				formEl
			]);
		});
	},

	handleSaveApply: function(ev, mode) {
		return this.super('handleSaveApply', [ev, mode]).then(function() { return callSyncCron(); });
	}
});
