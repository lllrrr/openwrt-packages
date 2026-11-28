'use strict';
'require view';
'require rpc';
'require ui';

var callListProfiles = rpc.declare({ object: 'luci.wrtbox', method: 'list_profiles' });
var callGetProfileContent = rpc.declare({ object: 'luci.wrtbox', method: 'get_profile_content', params: ['id'] });
var callSaveProfile = rpc.declare({ object: 'luci.wrtbox', method: 'save_profile', params: ['id', 'name', 'type', 'url', 'content'] });
var callDeleteProfile = rpc.declare({ object: 'luci.wrtbox', method: 'delete_profile', params: ['id'] });
var callActivateProfile = rpc.declare({ object: 'luci.wrtbox', method: 'activate_profile', params: ['id'] });
var callUpdateSubscription = rpc.declare({ object: 'luci.wrtbox', method: 'update_subscription', params: ['id'] });
var callSaveSubSettings = rpc.declare({ object: 'luci.wrtbox', method: 'save_sub_settings', params: ['auto_update', 'cron', 'user_agent'] });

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

return view.extend({
	tbodyEl: null,
	statusMsgEl: null,
	pendingDeleteId: null,

	load: function() { return callListProfiles(); },

	setStatusMsg: function(text, isError) {
		if (!this.statusMsgEl) return;
		this.statusMsgEl.style.display = text ? 'block' : 'none';
		this.statusMsgEl.classList.toggle('is-error', !!isError);
		this.statusMsgEl.textContent = text || '';
	},

	reloadList: function() {
		var self = this;
		return callListProfiles().then(function(res) { self.renderTable((res && res.profiles) || []); });
	},

	openProfileModal: function(mode, existing) {
		var self = this, isSub = mode === 'subscription';
		var nameInput = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'placeholder': _('Profile Name'), 'value': existing ? existing.name : '' });
		var urlInput = E('input', { 'type': 'url', 'class': 'cbi-input-text', 'placeholder': 'https://example.com/sing-box.json', 'value': existing ? (existing.url || '') : '' });
		var textArea = E('textarea', { 'class': 'cbi-input-textarea', 'placeholder': '{\n  "inbounds": [...],\n  "outbounds": [...]\n}' });
		var fileInput = E('input', { 'type': 'file', 'accept': '.json,application/json', 'change': function(ev) {
			var file = ev.target.files && ev.target.files[0];
			if (!file) return;
			if (!nameInput.value) nameInput.value = file.name.replace(/\.json$/i, '');
			var reader = new FileReader();
			reader.onload = function(e) { textArea.value = e.target.result || ''; };
			reader.readAsText(file);
		} });
		var error = E('div', { 'class': 'wrtbox-form-error', 'style': 'display:none' });
		function showError(msg) { error.style.display = ''; error.textContent = msg; }
		var body = [E('label', { 'class': 'wrtbox-form-field' }, [E('span', {}, _('Name')), nameInput])];
		body.push(E('label', { 'class': 'wrtbox-form-field' }, [E('span', {}, isSub ? _('Subscription URL') : _('Upload JSON')), isSub ? urlInput : fileInput]));
		var hasJsonContent = !isSub || !!existing;
		if (hasJsonContent) {
			body.push(E('div', { 'class': 'wrtbox-form-field' }, [
				E('div', { 'class': 'wrtbox-form-heading' }, [E('strong', {}, _('JSON Content')), E('button', { 'type': 'button', 'class': 'cbi-button cbi-button-action', 'click': function() {
					try { textArea.value = JSON.stringify(JSON.parse(textArea.value), null, 2); error.style.display = 'none'; }
					catch (err) { showError(_('Invalid JSON: %s').format(err.message)); }
				} }, _('Format JSON'))]), textArea
			]));
		}
		body.push(error);
		if (existing && existing.exists) callGetProfileContent(existing.id).then(function(res) { if (res && res.ok) textArea.value = res.content || ''; });
		var saveBtn = E('button', { 'type': 'button', 'class': 'cbi-button cbi-button-positive', 'click': function() {
			error.style.display = 'none';
			var name = (nameInput.value || '').trim(), url = isSub ? (urlInput.value || '').trim() : '', content = textArea.value || '';
			if (!name) return showError(_('Please enter a profile name.'));
			if (isSub && !/^https?:\/\//.test(url)) return showError(_('Subscription URL must start with http:// or https://'));
			if (!isSub && !content.trim()) return showError(_('Please upload or enter sing-box JSON content.'));
			if (content.trim()) try { JSON.parse(content); } catch (err) { return showError(_('Invalid JSON syntax: %s').format(err.message)); }
			saveBtn.disabled = true;
			callSaveProfile(existing ? existing.id : '', name, mode, url, content).then(function(res) {
				if (!res || !res.ok) { saveBtn.disabled = false; showError(_('Save failed: %s').format((res && res.error) || 'unknown')); return; }
				ui.hideModal();
				if (isSub && !existing) {
					self.setStatusMsg(_('Fetching "%s"...').format(name), false);
					callUpdateSubscription(res.id).then(function(result) {
						self.setStatusMsg(result && result.ok ? '' : _('Fetch failed: %s').format((result && result.error) || 'unknown'), !(result && result.ok));
						self.reloadList();
					});
				} else { self.setStatusMsg(''); self.reloadList(); }
			}).catch(function(err) { saveBtn.disabled = false; showError(err.message || String(err)); });
		} }, isSub && !existing ? _('Save & Fetch') : _('Save'));
		body.push(E('div', { 'class': 'wrtbox-modal-actions' }, [E('button', { 'type': 'button', 'class': 'cbi-button', 'click': ui.hideModal }, _('Cancel')), saveBtn]));
		var modalClass = 'wrtbox-profile-modal' + (hasJsonContent ? ' is-wide' : '');
		var modalBody = E('div', { 'class': modalClass }, body);
		ui.showModal(existing ? _('Edit Profile: %s').format(existing.name) : (isSub ? _('Add Subscription') : _('Add Local JSON')), [modalBody]);
		var pageTheme = document.querySelector('.wrtbox-page');
		if (pageTheme) {
			var computedTheme = window.getComputedStyle(pageTheme);
			var modalDialog = modalBody.closest('.modal');
			[
				'--wb-primary', '--wb-foreground', '--wb-muted', '--wb-surface',
				'--wb-surface-soft', '--wb-surface-inset', '--wb-border',
				'--wb-radius', '--wb-radius-control', '--wb-shadow'
			].forEach(function(token) {
				var value = computedTheme.getPropertyValue(token).trim();
				if (!value) return;
				modalBody.style.setProperty(token, value);
				if (modalDialog) modalDialog.style.setProperty(token, value);
			});
		}
	},

	handleActivate: function(profile) {
		var self = this;
		this.setStatusMsg('');
		return callActivateProfile(profile.id).then(function(res) {
			if (!res || !res.ok) self.setStatusMsg(_('Activation failed: %s').format((res && res.error) || 'unknown'), true);
			else self.reloadList();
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
		this.tbodyEl.innerHTML = '';
		if (!profiles || !profiles.length) {
			this.tbodyEl.appendChild(E('tr', { 'class': 'tr' }, [E('td', { 'class': 'td center', 'colspan': '6' }, E('em', {}, _('No profiles yet.')))]));
			return;
		}
		profiles.forEach(function(p) {
			var status = p.active
				? E('span', { 'class': 'wrtbox-status-badge is-active' }, _('Active'))
				: E('span', { 'class': 'wrtbox-status-badge' }, _('Inactive'));
			var actions = [E('button', { 'type': 'button', 'class': 'cbi-button cbi-button-apply', 'disabled': p.active ? '' : null, 'click': function() { self.handleActivate(p); } }, _('Activate'))];
			if (p.type === 'subscription') actions.push(E('button', { 'type': 'button', 'class': 'cbi-button cbi-button-action', 'click': function() { self.handleUpdateSub(p.id, p.name); } }, _('Update')));
			var delBtn = E('button', { 'type': 'button', 'class': 'cbi-button cbi-button-negative', 'click': function() { self.handleDelete(p, delBtn); } }, _('Delete'));
			actions.push(E('button', { 'type': 'button', 'class': 'cbi-button', 'click': function() { self.openProfileModal(p.type, p); } }, _('Edit')), delBtn);
			self.tbodyEl.appendChild(E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td left wrtbox-profile-name' }, [E('strong', {}, p.name || '-'), p.url ? E('div', { 'class': 'wrtbox-profile-url' }, p.url) : '']),
				E('td', { 'class': 'td left' }, p.type === 'subscription' ? _('Subscription') : _('Local')),
				E('td', { 'class': 'td left wrtbox-size' }, formatSize(p.size)),
				E('td', { 'class': 'td left wrtbox-updated' }, formatUpdated(p.updated_at)),
				E('td', { 'class': 'td center' }, status),
				E('td', { 'class': 'td wrtbox-actions' }, [E('div', { 'class': 'wrtbox-action-buttons' }, actions)])
			]));
		});
	},

	render: function(data) {
		var self = this;
		var profiles = (data && data.profiles) || [];
		var settings = (data && data.sub_settings) || { auto_update: false, cron: '0 5 * * *', user_agent: 'sing-box' };
		this.tbodyEl = E('tbody', { 'id': 'wrtbox-profiles-tbody' });
		this.statusMsgEl = E('div', { 'class': 'wrtbox-status-message', 'style': 'display:none' });
		this.renderTable(profiles);

		var cronRow;
		var autoUpdate = E('input', { 'id': 'wrtbox-sub-auto-update', 'type': 'checkbox', 'checked': settings.auto_update ? 'checked' : null, 'change': function() { cronRow.style.display = autoUpdate.checked ? '' : 'none'; } });
		var cron = E('input', { 'id': 'wrtbox-sub-cron', 'type': 'text', 'class': 'cbi-input-text', 'value': settings.cron || '0 5 * * *', 'placeholder': '0 5 * * *' });
		var userAgent = E('input', { 'id': 'wrtbox-sub-ua', 'type': 'text', 'class': 'cbi-input-text', 'value': settings.user_agent || 'sing-box', 'placeholder': 'sing-box' });
		var saveStatus = E('span', { 'class': 'wrtbox-save-status', 'style': 'display:none' });
		var saveSettings = E('button', { 'type': 'button', 'class': 'cbi-button cbi-button-apply', 'click': function() {
			saveSettings.disabled = true; saveStatus.style.display = 'none';
			callSaveSubSettings(autoUpdate.checked ? '1' : '0', (cron.value || '').trim() || '0 5 * * *', (userAgent.value || '').trim() || 'sing-box').then(function(res) {
				saveSettings.disabled = false;
				if (!res || !res.ok) { saveStatus.className = 'wrtbox-save-status is-error'; saveStatus.textContent = (res && res.error) || _('Failed'); }
				else {
					if (res.sub_settings) { autoUpdate.checked = !!res.sub_settings.auto_update; cron.value = res.sub_settings.cron || '0 5 * * *'; userAgent.value = res.sub_settings.user_agent || 'sing-box'; }
					cronRow.style.display = autoUpdate.checked ? '' : 'none'; saveStatus.className = 'wrtbox-save-status is-success'; saveStatus.textContent = _('Settings saved.');
				}
				saveStatus.style.display = 'inline';
			}).catch(function(err) { saveSettings.disabled = false; saveStatus.className = 'wrtbox-save-status is-error'; saveStatus.textContent = _('RPC error: %s').format(err.message || String(err)); saveStatus.style.display = 'inline'; });
		} }, _('Save Settings'));
		cronRow = E('div', { 'class': 'cbi-value wrtbox-sub-setting', 'style': settings.auto_update ? '' : 'display:none' }, [E('label', { 'class': 'cbi-value-title', 'for': 'wrtbox-sub-cron' }, _('Cron Schedule')), E('div', { 'class': 'cbi-value-field' }, [cron])]);

		var style = E('style', {}, [
			'.wrtbox-page .wrtbox-status-message{margin:0 0 16px;padding:12px 16px;border:1px solid var(--wb-border);border-radius:var(--wb-radius-control);background:var(--wb-surface-soft);color:var(--wb-foreground);font-size:13px}.wrtbox-page .wrtbox-status-message.is-error{color:var(--danger,#f5365c)}',
			'.wrtbox-page .cbi-section{margin:0 0 20px;background:var(--wb-surface);border:1px solid var(--wb-border);border-radius:var(--wb-radius);overflow:hidden;box-shadow:var(--wb-shadow)}.wrtbox-page .cbi-section h3{margin:0;padding:19px 22px;background:color-mix(in srgb,var(--wb-primary) 8%,var(--wb-surface));border-bottom:1px solid var(--wb-border);color:var(--wb-foreground);font-size:16px}',
			'.wrtbox-page .wrtbox-sub-settings{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;padding:18px}.wrtbox-page .wrtbox-sub-settings>h3{grid-column:1/-1;margin:-18px -18px 6px}.wrtbox-page .wrtbox-sub-settings>.wrtbox-sub-setting{display:flex;flex-direction:column;align-items:stretch;gap:8px;box-sizing:border-box;min-height:100px;margin:0;padding:14px 16px;border:1px solid var(--wb-border);border-radius:15px;background:var(--wb-surface-soft);color:var(--wb-foreground)}.wrtbox-page .wrtbox-sub-settings .cbi-value-title{width:auto;padding:0;float:none;color:var(--wb-foreground);text-align:left}.wrtbox-page .wrtbox-sub-settings .cbi-value-field{width:100%;min-width:0;float:none}.wrtbox-page .wrtbox-sub-settings .wrtbox-sub-actions{grid-column:1/-1;flex-direction:row;align-items:center;min-height:0;padding:0;border:0;background:transparent}.wrtbox-page .wrtbox-sub-settings .wrtbox-sub-actions .cbi-value-field{display:flex;align-items:center;gap:12px}.wrtbox-page .wrtbox-sub-settings .cbi-input-text{width:100%;max-width:100%}',
			'.wrtbox-page .wrtbox-toolbar{display:flex;flex-wrap:wrap;gap:10px;margin-bottom:16px}.wrtbox-page .cbi-section-table{width:100%;border-collapse:collapse;table-layout:fixed}.wrtbox-page .cbi-section-table th,.wrtbox-page .cbi-section-table td{box-sizing:border-box;padding:15px 16px;vertical-align:middle;border-bottom:1px solid var(--wb-border);color:var(--wb-foreground);line-height:1.45}.wrtbox-page .cbi-section-table th{height:56px;background:var(--wb-surface-soft);font-weight:700}.wrtbox-page .cbi-section-table tbody tr{min-height:76px}.wrtbox-page .cbi-section-table tbody tr:last-child td{border-bottom:0}.wrtbox-page .cbi-section-table td{overflow-wrap:anywhere}.wrtbox-page .wrtbox-size,.wrtbox-page .wrtbox-updated{white-space:nowrap;font-variant-numeric:tabular-nums}.wrtbox-page .wrtbox-profile-name{word-break:break-word}.wrtbox-page .wrtbox-profile-url{margin-top:5px;color:var(--wb-muted);font-size:12px;overflow-wrap:anywhere}.wrtbox-page .wrtbox-actions{display:flex;flex-wrap:wrap;justify-content:flex-end;align-items:center;gap:7px;white-space:normal}.wrtbox-page .wrtbox-actions .cbi-button{border-radius:var(--wb-radius-control)}.wrtbox-page .wrtbox-status-badge{display:inline-flex;align-items:center;justify-content:center;min-height:28px;padding:0 11px;border-radius:var(--radius-pill,999px);background:var(--wb-surface-inset);color:var(--wb-foreground);font-size:12px;white-space:nowrap}.wrtbox-page .wrtbox-status-badge.is-active{background:var(--success-bg,var(--success,#2dce89));color:var(--text-on-accent,#fff)}',
			'.wrtbox-page .cbi-value{display:flex;align-items:center;gap:20px;padding:16px 22px;border-bottom:1px solid var(--wb-border)}.wrtbox-page .cbi-value:last-child{border-bottom:0}.wrtbox-page .cbi-value-title{width:230px;flex-shrink:0;color:var(--wb-foreground);font-weight:600}.wrtbox-page .cbi-value-field{flex:1;min-width:0}.wrtbox-page .cbi-input-text{box-sizing:border-box;max-width:520px;min-height:40px;padding:8px 12px;border-radius:var(--wb-radius-control)}.wrtbox-page .wrtbox-save-status{margin-left:12px;color:var(--wb-muted);font-size:13px}.wrtbox-page .wrtbox-save-status.is-error,.wrtbox-page .wrtbox-form-error{color:var(--danger,#f5365c)}.wrtbox-page .wrtbox-save-status.is-success{color:var(--success,#2dce89)}.wrtbox-page .wrtbox-form-field{display:grid;gap:8px;margin-bottom:16px}.wrtbox-page .wrtbox-form-field>span{color:var(--wb-foreground);font-weight:650}.wrtbox-page .wrtbox-form-field .cbi-input-text,.wrtbox-page textarea{width:100%;max-width:100%;box-sizing:border-box;padding:10px 12px;border-radius:var(--wb-radius-control)}.wrtbox-page textarea{height:300px;font-family:monospace;font-size:12px}.wrtbox-page .wrtbox-form-heading,.wrtbox-page .wrtbox-modal-actions{display:flex;align-items:center;justify-content:space-between;gap:10px}.wrtbox-page .wrtbox-modal-actions{justify-content:flex-end;margin-top:16px}.wrtbox-page .wrtbox-form-error{margin:8px 0;font-size:13px}',
			'@media(max-width:900px){.wrtbox-page .cbi-section-table{table-layout:auto}.wrtbox-page .cbi-section-table th,.wrtbox-page .cbi-section-table td{padding:12px 10px}.wrtbox-page .wrtbox-actions{justify-content:flex-start}}@media(max-width:680px){.wrtbox-page .cbi-section-table thead,.wrtbox-page .cbi-section-table .table-titles{display:none}.wrtbox-page .cbi-section-table,.wrtbox-page .cbi-section-table tbody,.wrtbox-page .cbi-section-table tr,.wrtbox-page .cbi-section-table td{display:block;width:100%}.wrtbox-page .cbi-section-table tbody tr{padding:10px 14px;border-bottom:1px solid var(--wb-border)}.wrtbox-page .cbi-section-table td{min-height:0;padding:7px 0;border:0}.wrtbox-page .cbi-section-table td:before{display:inline-block;min-width:100px;margin-right:8px;color:var(--wb-muted);font-size:12px;font-weight:650}.wrtbox-page .cbi-section-table td:nth-child(2):before{content:"' + _('Type') + '"}.wrtbox-page .cbi-section-table td:nth-child(3):before{content:"' + _('Size') + '"}.wrtbox-page .cbi-section-table td:nth-child(4):before{content:"' + _('Updated') + '"}.wrtbox-page .cbi-section-table td:nth-child(5):before{content:"' + _('Status') + '"}.wrtbox-page .wrtbox-actions{display:block}.wrtbox-page .wrtbox-action-buttons{justify-content:flex-start}.wrtbox-page .cbi-value{flex-direction:column;align-items:stretch;gap:8px;padding:15px}.wrtbox-page .wrtbox-sub-settings{grid-template-columns:minmax(0,1fr);padding:12px}.wrtbox-page .wrtbox-sub-settings>h3{margin:-12px -12px 4px}.wrtbox-page .wrtbox-sub-settings>.wrtbox-sub-actions{flex-direction:column;align-items:stretch}.wrtbox-page .wrtbox-sub-settings .wrtbox-sub-actions .cbi-value-field{flex-wrap:wrap}.wrtbox-page .wrtbox-save-status{display:block;margin:10px 0 0}.wrtbox-page .wrtbox-toolbar .cbi-button{flex:1 1 auto}}',
			'@media(min-width:901px){.wrtbox-page .wrtbox-profile-table th:nth-child(1),.wrtbox-page .wrtbox-profile-table td:nth-child(1){width:24%}.wrtbox-page .wrtbox-profile-table th:nth-child(2),.wrtbox-page .wrtbox-profile-table td:nth-child(2){width:12%}.wrtbox-page .wrtbox-profile-table th:nth-child(3),.wrtbox-page .wrtbox-profile-table td:nth-child(3){width:8%}.wrtbox-page .wrtbox-profile-table th:nth-child(4),.wrtbox-page .wrtbox-profile-table td:nth-child(4){width:13%}.wrtbox-page .wrtbox-profile-table th:nth-child(5),.wrtbox-page .wrtbox-profile-table td:nth-child(5){width:9%}.wrtbox-page .wrtbox-profile-table th:nth-child(6),.wrtbox-page .wrtbox-profile-table td:nth-child(6){width:34%}}.wrtbox-page .wrtbox-profile-table td.wrtbox-actions{display:table-cell;text-align:right}.wrtbox-page .wrtbox-action-buttons{display:flex;flex-wrap:wrap;justify-content:flex-end;align-items:center;gap:7px}.wrtbox-page .wrtbox-action-buttons .cbi-button{min-width:72px;padding-right:10px;padding-left:10px;font-size:13px}@media(max-width:680px){.wrtbox-page .wrtbox-profile-table td.wrtbox-actions{display:block;text-align:left}.wrtbox-page .wrtbox-action-buttons{justify-content:flex-start}}'
		].join('\n'));

		return E('div', { 'class': 'wrtbox-page' }, [style,
			E('link', { 'rel': 'stylesheet', 'href': L.resource('view/wrtbox/common.css') }),
			E('h2', { 'class': 'page-title-bar' }, _('Subscriptions')),
			E('div', { 'class': 'cbi-map' }, [
				E('div', { 'class': 'wrtbox-toolbar' }, [
					E('button', { 'type': 'button', 'class': 'cbi-button cbi-button-positive', 'click': function() { self.openProfileModal('local', null); } }, _('Upload JSON')),
					E('button', { 'type': 'button', 'class': 'cbi-button cbi-button-action', 'click': function() { self.openProfileModal('subscription', null); } }, _('Add Subscription')),
					E('button', { 'type': 'button', 'class': 'cbi-button cbi-button-apply', 'click': function() { self.handleUpdateSub('__all__', _('All')); } }, _('Update All'))
				]),
				this.statusMsgEl,
				E('div', { 'class': 'cbi-section' }, [E('table', { 'class': 'table cbi-section-table wrtbox-profile-table' }, [
					E('thead', {}, [E('tr', { 'class': 'tr table-titles' }, [
						E('th', { 'class': 'th left' }, _('Name')), E('th', { 'class': 'th left' }, _('Type')),
						E('th', { 'class': 'th left' }, _('Size')), E('th', { 'class': 'th left' }, _('Updated')),
						E('th', { 'class': 'th center' }, _('Status')), E('th', { 'class': 'th right' }, _('Actions'))
					])]), this.tbodyEl
				])]),
				E('div', { 'class': 'cbi-section wrtbox-sub-settings' }, [E('h3', {}, _('Subscription Settings')),
					E('div', { 'class': 'cbi-value wrtbox-sub-setting' }, [E('label', { 'class': 'cbi-value-title', 'for': 'wrtbox-sub-auto-update' }, _('Auto-Update Subscriptions')), E('div', { 'class': 'cbi-value-field' }, [autoUpdate])]),
					cronRow,
					E('div', { 'class': 'cbi-value wrtbox-sub-setting' }, [E('label', { 'class': 'cbi-value-title', 'for': 'wrtbox-sub-ua' }, _('User-Agent')), E('div', { 'class': 'cbi-value-field' }, [userAgent])]),
					E('div', { 'class': 'cbi-value wrtbox-sub-actions' }, [E('div', { 'class': 'cbi-value-field' }, [saveSettings, saveStatus])])
				])
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
