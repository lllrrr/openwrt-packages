'use strict';
'require view';
'require rpc';
'require ui';

var callListProfiles = rpc.declare({ object: 'luci.wrtmimi', method: 'list_profiles' });
var callSaveProfile = rpc.declare({ object: 'luci.wrtmimi', method: 'save_profile', params: ['id', 'name', 'type', 'url', 'content'] });
var callDeleteProfile = rpc.declare({ object: 'luci.wrtmimi', method: 'delete_profile', params: ['id'] });
var callActivateProfile = rpc.declare({ object: 'luci.wrtmimi', method: 'activate_profile', params: ['id'] });
var callUpdateSubscription = rpc.declare({ object: 'luci.wrtmimi', method: 'update_subscription', params: ['id'] });
var callSaveSubSettings = rpc.declare({ object: 'luci.wrtmimi', method: 'save_sub_settings', params: ['auto_update', 'cron', 'user_agent'] });

/* Same value as CSS_VERSION in overview.js: the three views share one
 * stylesheet, and a stale cached copy is the usual cause of a half-styled page. */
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

function formatSize(bytes) {
	var size = Number(bytes);
	if (!isFinite(size) || size <= 0) return '-';
	if (size >= 1024 * 1024) return (size / (1024 * 1024)).toFixed(2) + ' MB';
	if (size >= 1024) return (size / 1024).toFixed(1) + ' KB';
	return Math.round(size) + ' B';
}

function formatUpdated(value) {
	if (value == null || value === '') return '-';
	return String(value).replace('T', ' ').replace(/\.\d+(Z)?$/, '').replace(/Z$/, '');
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
	tbodyEl: null,
	statusMsgEl: null,
	pendingDeleteId: null,

	load: function() { return callListProfiles(); },

	setStatusMsg: function(text, isError) {
		if (!this.statusMsgEl) return;
		this.statusMsgEl.hidden = !text;
		this.statusMsgEl.classList.toggle('error', !!isError);
		this.statusMsgEl.textContent = text || '';
	},

	reloadList: function() {
		var self = this;
		return callListProfiles().then(function(res) {
			var list = (res && res.profiles) || [];
			self.profileList = list;
			self.renderTable(list);
		});
	},

	/* LuCI reuses one dialog element and wipes its class list on every open, so
	 * the marker has to be re-applied each time; it switches the dialog frame,
	 * title and backdrop over to wrtmimi.css instead of the active theme. */
	showDialog: function(title, children) {
		var dlg = ui.showModal(title, children);
		if (dlg && dlg.classList) {
			dlg.classList.add('wrtmimi-dialog');
			dlg.setAttribute('data-wrtmimi-scheme', themeScheme());
		}
		return dlg;
	},

	openProfileModal: function(mode) {
		var self = this, isSub = mode === 'subscription';
		var nameInput = E('input', { 'id': 'wrtmimi-profile-name', 'type': 'text', 'class': 'cbi-input-text', 'placeholder': _('Profile Name') });
		var urlInput = E('input', { 'id': 'wrtmimi-profile-url', 'type': 'url', 'class': 'cbi-input-text', 'placeholder': 'https://example.com/clash.yaml' });
		/* The uploaded file is the only source of YAML content: reading it into
		 * a variable keeps the dialog to name + file picker. */
		var fileContent = '';
		/* Uploads are matched by profile name - the file picker takes it from the
		 * uploaded file name - so re-uploading the same file must not quietly
		 * create a second copy. */
		var findConflict = function(name) {
			var key = (name || '').trim().toLowerCase();
			if (!key) return null;
			var list = self.profileList || [];
			for (var i = 0; i < list.length; i++) {
				var p = list[i];
				if ((p.name || '').trim().toLowerCase() === key) return p;
			}
			return null;
		};

		var dupNote = E('div', { 'class': 'cbi-value-description', 'hidden': true });
		var updateDupNote = function() {
			var dup = findConflict(nameInput.value);
			dupNote.hidden = !dup;
			dupNote.textContent = dup
				? _('A profile named "%s" already exists. Saving will ask whether to overwrite it.').format(dup.name)
				: '';
		};

		var fileInput = E('input', { 'type': 'file', 'accept': '.yaml,.yml,application/yaml,text/yaml', 'change': function(ev) {
			var file = ev.target.files && ev.target.files[0];
			if (!file) return;
			nameInput.value = file.name.replace(/\.(yaml|yml)$/i, '');
			updateDupNote();
			var reader = new FileReader();
			reader.onload = function(e) { fileContent = e.target.result || ''; };
			reader.readAsText(file);
		} });
		fileInput.id = 'wrtmimi-profile-file';
		nameInput.addEventListener('input', updateDupNote);
		var error = E('div', { 'class': 'alert-message', 'hidden': true });
		function showError(msg) { error.hidden = false; error.textContent = msg; }
		var conflict = E('div', { 'class': 'wrtmimi-conflict', 'hidden': true });
		function makeField(label, control, labelFor) {
			return E('div', { 'class': 'wrtmimi-field' }, [
				E('label', { 'class': 'wrtmimi-field-label', 'for': labelFor || null }, label),
				E('div', { 'class': 'wrtmimi-field-control' }, control)
			]);
		}
		var body = [
			makeField(_('Name'), [nameInput, dupNote], nameInput.id),
			isSub
				? makeField(_('Subscription URL'), urlInput, urlInput.id)
				: makeField(_('Upload YAML'), fileInput, fileInput.id)
		];
		body.push(error, conflict);

		var collect = function() {
			error.hidden = true;
			var name = (nameInput.value || '').trim(), url = isSub ? (urlInput.value || '').trim() : '', content = isSub ? '' : fileContent;
			if (!name) { showError(_('Please enter a profile name.')); return null; }
			if (isSub && !/^https?:\/\//.test(url)) { showError(_('Subscription URL must start with http:// or https://')); return null; }
			if (!isSub && !content.trim()) { showError(_('Please choose a mihomo YAML file.')); return null; }
			return { name: name, url: url, content: content };
		};

		var doSave = function(targetId, overwriting) {
			conflict.hidden = true;
			var data = collect();
			if (!data) return;
			saveBtn.disabled = true;
			callSaveProfile(targetId || '', data.name, mode, data.url, data.content).then(function(res) {
				if (!res || !res.ok) { saveBtn.disabled = false; showError(_('Save failed: %s').format((res && res.error) || 'unknown')); return; }
				ui.hideModal();
				/* A subscription is always (re)fetched: on overwrite the URL may
				 * have changed, leaving stale content behind otherwise. */
				if (isSub) {
					self.setStatusMsg(_('Fetching "%s"...').format(data.name), false);
					callUpdateSubscription(res.id).then(function(result) {
						self.setStatusMsg(result && result.ok ? '' : _('Fetch failed: %s').format((result && result.error) || 'unknown'), !(result && result.ok));
						self.reloadList();
					});
				} else {
					self.setStatusMsg(overwriting ? _('Profile "%s" overwritten.').format(data.name) : '', false);
					self.reloadList();
				}
			}).catch(function(err) { saveBtn.disabled = false; showError(err.message || String(err)); });
		};

		var askOverwrite = function(dup) {
			conflict.innerHTML = '';
			conflict.appendChild(E('div', { 'class': 'wrtmimi-conflict-text' },
				_('Profile "%s" already exists. Overwrite it?').format(dup.name)));
			conflict.appendChild(E('div', { 'class': 'wrtmimi-conflict-actions' }, [
				E('button', { 'type': 'button', 'class': 'cbi-button wrtmimi-btn-stop', 'click': function() { doSave(dup.id, true); } }, _('Overwrite')),
				E('button', { 'type': 'button', 'class': 'cbi-button', 'click': function() { conflict.hidden = true; } }, _('Cancel'))
			]));
			conflict.hidden = false;
		};

		var saveBtn = E('button', { 'type': 'button', 'class': 'cbi-button cbi-button-positive', 'click': function() {
			var data = collect();
			if (!data) return;
			var dup = findConflict(data.name);
			if (dup) {
				if (dup.type !== mode) {
					showError(_('A profile named "%s" already exists with a different type. Please choose another name.').format(dup.name));
					return;
				}
				askOverwrite(dup);
				return;
			}
			doSave('', false);
		} }, isSub ? _('Save & Fetch') : _('Save'));
		body.push(E('div', { 'class': 'wrtmimi-modal-actions' }, [
			E('button', { 'type': 'button', 'class': 'cbi-button', 'click': ui.hideModal }, _('Cancel')),
			saveBtn
		]));
		self.showDialog(isSub ? _('Add Subscription') : _('Add Local YAML'), [
			E('div', { 'class': 'cbi-map wrtmimi-modal' }, body)
		]);
	},

	handleActivate: function(profile, button) {
		var self = this;
		this.setStatusMsg(_('Activating "%s"...').format(profile.name), false);
		if (button) button.disabled = true;
		return callActivateProfile(profile.id).then(function(res) {
			if (button) button.disabled = false;
			if (!res || !res.ok) self.setStatusMsg(_('Activation failed: %s').format((res && res.error) || 'unknown'), true);
			else { self.setStatusMsg(''); self.reloadList(); }
		}, function(err) {
			if (button) button.disabled = false;
			self.setStatusMsg(_('Activation failed: %s').format(err.message || String(err)), true);
		});
	},

	handleUpdateSub: function(id, label) {
		var self = this;
		this.setStatusMsg(_('Updating "%s"...').format(label), false);
		return callUpdateSubscription(id).then(function(res) {
			self.setStatusMsg(res && res.ok ? '' : _('Update failed: %s').format((res && res.error) || 'unknown'), !(res && res.ok));
			self.reloadList();
		}).catch(function(err) { self.setStatusMsg(_('Update failed: %s').format(err.message || String(err)), true); });
	},

	handleDelete: function(profile, button) {
		var self = this;
		if (profile.active) {
			this.setStatusMsg(_('Activate another profile before deleting the active one.'), true);
			return;
		}
		if (this.pendingDeleteId !== profile.id) {
			this.pendingDeleteId = profile.id;
			button.textContent = _('Confirm Delete');
			setTimeout(function() { if (self.pendingDeleteId === profile.id) { self.pendingDeleteId = null; button.textContent = _('Delete'); } }, 4000);
			return;
		}
		this.pendingDeleteId = null;
		return callDeleteProfile(profile.id).then(function(res) {
			if (!res || !res.ok) self.setStatusMsg(_('Delete failed: %s').format((res && res.error) || 'unknown'), true);
			else { self.setStatusMsg(''); self.reloadList(); }
		});
	},

	renderTable: function(profiles) {
		var self = this;
		if (!this.tbodyEl) return;
		loadStylesheet();
		this.tbodyEl.innerHTML = '';
		if (!profiles || !profiles.length) {
			this.tbodyEl.appendChild(E('tr', {}, [E('td', { 'colspan': '6' }, E('em', {}, _('No profiles yet.')))]));
			return;
		}
		profiles.forEach(function(p) {
			var status = p.active ? _('Active') : _('Inactive');
			var actBtn = E('button', { 'type': 'button', 'class': 'cbi-button cbi-button-apply', 'disabled': p.active ? '' : null, 'click': function() { self.handleActivate(p, actBtn); } }, _('Activate'));
			var actions = [actBtn];
			if (p.type === 'subscription') actions.push(E('button', { 'type': 'button', 'class': 'cbi-button cbi-button-action', 'click': function() { self.handleUpdateSub(p.id, p.name); } }, _('Update')));
			var delBtn = E('button', {
				'type': 'button',
				'class': 'cbi-button cbi-button-negative',
				'disabled': p.active ? '' : null,
				'title': p.active ? _('Activate another profile before deleting the active one.') : null,
				'click': function() { self.handleDelete(p, delBtn); }
			}, _('Delete'));
			actions.push(delBtn);
			self.tbodyEl.appendChild(E('tr', {}, [
				E('td', {}, [E('strong', {}, p.name || '-'), p.url ? E('div', { 'class': 'wrtmimi-sub-url' }, p.url) : '']),
				E('td', {}, p.type === 'subscription' ? _('Subscription') : _('Local')),
				E('td', {}, formatSize(p.size)),
				E('td', {}, formatUpdated(p.updated_at)),
				E('td', {}, E('span', {
					'class': 'wrtmimi-profile-status' + (p.active ? ' wrtmimi-profile-status-active' : '')
				}, status)),
				E('td', {}, E('div', { 'class': 'wrtmimi-profile-actions' }, actions))
			]));
		});
	},

	render: function(data) {
		var self = this;
		loadStylesheet();
		var profiles = (data && data.profiles) || [];
		var settings = (data && data.sub_settings) || { auto_update: false, cron: '0 5 * * *', user_agent: 'mihomo' };
		this.profileList = profiles;
		this.tbodyEl = E('tbody', { 'id': 'wrtmimi-profiles-tbody' });
		this.statusMsgEl = E('div', { 'class': 'alert-message', 'hidden': true });
		this.renderTable(profiles);

		var cronRow, cronHint;
		var updateSettingsLayout = function() {
			if (cronRow) cronRow.hidden = !autoUpdate.checked;
		};
		var cronInfo = parseCronTime(settings.cron);
		var timeChanged = false;
		var autoUpdate = E('input', { 'id': 'wrtmimi-sub-auto-update', 'type': 'checkbox', 'checked': settings.auto_update ? 'checked' : null, 'change': updateSettingsLayout });
		var updateTime = E('input', { 'id': 'wrtmimi-sub-time', 'type': 'time', 'step': '60', 'class': 'cbi-input-text', 'value': cronInfo ? cronInfo.time : '', 'required': 'required', 'change': function() { timeChanged = true; } });
		cronHint = E('div', { 'class': 'cbi-value-description' },
			cronInfo ? (cronInfo.daily ? _('Runs every day at the router local time.') : _('This schedule is not daily; saving will change it to daily.')) : _('This schedule cannot be shown as a time. Choose a daily time before enabling auto-update.'));
		var userAgent = E('input', { 'id': 'wrtmimi-sub-ua', 'type': 'text', 'class': 'cbi-input-text', 'value': settings.user_agent || 'mihomo', 'placeholder': 'mihomo' });
		var saveStatus = E('span', { 'hidden': true });
		var saveSettings = E('button', { 'type': 'button', 'class': 'cbi-button cbi-button-apply', 'click': function() {
			saveSettings.disabled = true; saveStatus.hidden = true;
			var cronExpression = settings.cron || '0 5 * * *';
			if (autoUpdate.checked || timeChanged) {
				cronExpression = dailyCronFromTime(updateTime.value);
				if (!cronExpression) {
					saveSettings.disabled = false;
					saveStatus.textContent = _('Please choose a valid daily update time.');
					saveStatus.hidden = false;
					return;
				}
			}
			callSaveSubSettings(autoUpdate.checked ? '1' : '0', cronExpression, (userAgent.value || '').trim() || 'mihomo').then(function(res) {
				saveSettings.disabled = false;
				if (!res || !res.ok) { saveStatus.textContent = (res && res.error) || _('Failed'); }
				else {
					settings.cron = cronExpression;
					if (res.sub_settings) { autoUpdate.checked = !!res.sub_settings.auto_update; settings.cron = res.sub_settings.cron || cronExpression; userAgent.value = res.sub_settings.user_agent || 'mihomo'; }
					timeChanged = false;
					var savedCronInfo = parseCronTime(settings.cron);
					cronHint.textContent = savedCronInfo ? (savedCronInfo.daily ? _('Runs every day at the router local time.') : _('This schedule is not daily; saving will change it to daily.')) : _('This schedule cannot be shown as a time. Choose a daily time before enabling auto-update.');
					updateSettingsLayout(); saveStatus.textContent = _('Settings saved.');
				}
				saveStatus.hidden = false;
			}).catch(function(err) { saveSettings.disabled = false; saveStatus.textContent = _('RPC error: %s').format(err.message || String(err)); saveStatus.hidden = false; });
		} }, _('Save Settings'));
		cronRow = E('div', { 'class': 'cbi-value', 'hidden': !settings.auto_update }, [E('label', { 'class': 'cbi-value-title', 'for': 'wrtmimi-sub-time' }, _('Daily Update Time')), E('div', { 'class': 'cbi-value-field' }, [updateTime, cronHint])]);
		var userAgentRow = E('div', { 'class': 'cbi-value' }, [E('label', { 'class': 'cbi-value-title', 'for': 'wrtmimi-sub-ua' }, _('User-Agent')), E('div', { 'class': 'cbi-value-field' }, [userAgent])]);

		return E('div', { 'class': 'cbi-map wrtmimi-profiles-page', 'data-wrtmimi-scheme': themeScheme() }, [
			E('div', { 'class': 'wrtmimi-page-head' }, [
				E('div', { 'class': 'wrtmimi-toolbar' }, [
					E('button', { 'type': 'button', 'class': 'cbi-button cbi-button-positive', 'click': function() { self.openProfileModal('local'); } }, _('Upload YAML')),
					E('button', { 'type': 'button', 'class': 'cbi-button cbi-button-action', 'click': function() { self.openProfileModal('subscription'); } }, _('Add Subscription')),
					E('button', { 'type': 'button', 'class': 'cbi-button cbi-button-apply', 'click': function() { self.handleUpdateSub('__all__', _('All')); } }, _('Update All'))
				])
			]),
			this.statusMsgEl,
			E('div', { 'class': 'cbi-section' }, [
				E('div', { 'class': 'wrtmimi-table-scroll' }, [
					E('table', { 'class': 'table cbi-section-table' }, [
						E('thead', {}, [E('tr', {}, [
							E('th', {}, _('Name')), E('th', {}, _('Type')),
							E('th', {}, _('Size')), E('th', {}, _('Updated')),
							E('th', {}, _('Status')), E('th', {}, _('Actions'))
						])]), this.tbodyEl
					])
				])
			]),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, _('Subscription Settings')),
				E('div', { 'class': 'cbi-section-node' }, [
					E('div', { 'class': 'cbi-value' }, [E('label', { 'class': 'cbi-value-title', 'for': 'wrtmimi-sub-auto-update' }, _('Auto-Update Subscriptions')), E('div', { 'class': 'cbi-value-field' }, [autoUpdate])]),
					cronRow,
					userAgentRow,
					E('div', { 'class': 'cbi-value' }, [E('div', { 'class': 'cbi-value-field' }, [saveSettings, ' ', saveStatus])])
				])
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
