/*
 * Copyright (C) 2026 permails <logo@permails.com>
 *
 * This is free software, licensed under the Apache License, Version 2.0.
 */

'use strict';
'require view';
'require rpc';
'require uci';
'require ui';
'require headscale_ui';

var callListUsers = rpc.declare({
	object: 'luci.headscale',
	method: 'list_users',
	expect: { users: [] }
});

var callCreateUser = rpc.declare({
	object: 'luci.headscale',
	method: 'create_user',
	params: [ 'name' ]
});

var callDeleteUser = rpc.declare({
	object: 'luci.headscale',
	method: 'delete_user',
	params: [ 'name' ]
});

var callGetStatus = rpc.declare({
	object: 'luci.headscale',
	method: 'get_status',
	expect: { }
});

var USER_COLS = [
	_('ID'),
	_('Username'),
	_('Created At'),
	_('Action')
];

function formatDateTime(t) {
	if (!t) return null;
	var d = null;
	if (typeof(t) === 'object' && t.seconds !== undefined)
		d = new Date(t.seconds * 1000);
	else if (typeof(t) === 'number')
		d = new Date(t > 1e11 ? t : t * 1000);
	else if (typeof(t) === 'string')
		d = new Date(t);

	if (d && !isNaN(d.getTime()) && d.getUTCFullYear() > 1970) {
		var pad = function(n) { return (n < 10 ? '0' : '') + n; };
		return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
	}
	return null;
}

return view.extend({
	rawUsers: [],
	tableElement: null,
	countPill: null,
	h2Badge: null,
	pageNote: null,
	listNote: null,
	svcState: null,

	load: function() {
		return Promise.all([
			callListUsers(),
			uci.load('headscale'),
			callGetStatus()
		]);
	},

	refreshUsers: function() {
		var self = this;
		return Promise.all([
			callListUsers(),
			callGetStatus()
		]).then(function(results) {
			var rawUsers = results[0];
			var status = results[1] || {};
			if (status.enabled === undefined)
				status.enabled = (uci.get('headscale', 'server', 'enabled') === '1');
			self.svcState = headscale_ui.serviceState(status);
			self.rawUsers = Array.isArray(rawUsers) ? rawUsers : ((rawUsers && rawUsers.users) ? rawUsers.users : []);
			if (self.h2Badge) {
				self.h2Badge.className = headscale_ui.dotClass(self.svcState.tone);
				self.h2Badge.textContent = self.svcState.text;
			}
			self.renderTableRows();
		});
	},

	confirmDeleteUser: function(uName) {
		var self = this;
		var errBox = E('div', { 'class': 'hs-modal-box-err', 'style': 'display:none;margin-top:10px;margin-bottom:0;' });
		ui.showModal(_('Delete User'), [
			E('div', { 'class': 'hs-modal-box-err', 'style': 'margin:0;' }, [
				_('Delete user "%s"? All nodes and pre-auth keys belonging to this user may be affected.').format(uName)
			]),
			errBox,
			E('div', { 'class': 'button-row right' }, [
				E('button', {
					'class': 'btn cbi-button cbi-button-neutral',
					'click': ui.hideModal
				}, [ _('Cancel') ]),
				E('button', {
					'class': 'btn cbi-button cbi-button-negative',
					'click': function(ev) {
						var btn = ev.currentTarget;
						btn.disabled = true;
						btn.textContent = _('Deleting...');
						callDeleteUser(uName).then(function(res) {
							if (!res || res.code !== 0)
								throw new Error((res && res.message) ? res.message : _('Failed to delete user.'));
							ui.hideModal();
							return self.refreshUsers().then(function() {
								self.listNote.show(_('User "%s" deleted.').format(uName), 'ok', 4500);
							});
						}).catch(function(err) {
							btn.disabled = false;
							btn.textContent = _('Delete');
							errBox.style.display = '';
							errBox.textContent = headscale_ui.cleanError(err);
						});
					}
				}, [ _('Delete') ])
			])
		]);
	},

	renderTableRows: function() {
		var self = this;
		if (!self.tableElement) return;
		var rows = [];

		if (self.rawUsers && self.rawUsers.length > 0) {
			self.rawUsers.forEach(function(u) {
				var uName = (typeof u === 'string') ? u : (u.name || u.Name || u.user || u.username || u.id || '');
				var uId = (typeof u === 'object' && u.id != null) ? String(u.id) : '';
				var uCreatedAt = (typeof u === 'object') ? (u.created_at || u.createdAt) : null;
				var createdStr = formatDateTime(uCreatedAt);

				var delBtn = E('button', {
					'class': 'btn cbi-button cbi-button-remove',
					'click': function(ev) {
						ev.preventDefault();
						self.confirmDeleteUser(uName);
					}
				}, [ _('Delete') ]);

				rows.push([
					{ cls: 'center', el: uId ? uId : E('span', { 'class': 'hs-muted' }, [ _('N/A') ]) },
					E('strong', {}, [ uName || E('span', { 'class': 'hs-muted' }, [ _('Unnamed') ]) ]),
					{ cls: 'center' + (createdStr ? '' : ' hs-muted'), el: createdStr || _('Not recorded') },
					{ cls: 'cbi-section-actions right', el: E('div', { 'class': 'hs-actions-wrap' }, [ delBtn ]) }
				]);
			});
		}

		if (self.countPill)
			self.countPill.textContent = String(rows.length);

		var emptyMsg = (self.svcState && self.svcState.running) ?
			_('No users found. Create a user above to get started.') :
			_('Headscale service is not running, unable to fetch user list.');
		headscale_ui.setTableRows(self.tableElement, rows, USER_COLS, emptyMsg);
	},

	render: function(data) {
		var self = this;
		var rawUsers = data[0];
		var status = data[2] || {};
		if (status.enabled === undefined)
			status.enabled = (uci.get('headscale', 'server', 'enabled') === '1');
		self.svcState = headscale_ui.serviceState(status);
		self.rawUsers = Array.isArray(rawUsers) ? rawUsers : ((rawUsers && rawUsers.users) ? rawUsers.users : []);
		var isRunning = self.svcState.running;

		self.pageNote = headscale_ui.createNote(
			isRunning ? '' : (self.svcState.enabled
				? _('Headscale service is stopped. Start the service on Overview before creating or removing users.')
				: _('Headscale service is disabled. Enable and start the service on Overview before managing users.')),
			isRunning ? '' : 'warn'
		);
		self.listNote = headscale_ui.createNote('', '');

		var nameInput = E('input', {
			'type': 'text',
			'id': 'hs_new_username',
			'class': 'cbi-input-text',
			'placeholder': isRunning ? 'alice, bob, family, work' : _('Service not running, unable to create user'),
			'disabled': !isRunning ? 'disabled' : null,
			'style': 'width:280px;max-width:100%;'
		});

		var createBtn = E('button', {
			'class': 'btn cbi-button cbi-button-action',
			'disabled': !isRunning ? 'disabled' : null,
			'title': !isRunning ? _('Headscale service is not running') : ''
		}, [ _('Create User') ]);

		var handleAddUser = function() {
			if (!self.svcState.running) {
				self.pageNote.error(_('Headscale service is stopped. Please start the service first.'), true);
				return;
			}
			var name = nameInput.value.trim();
			if (!name) {
				self.pageNote.error(_('Please enter a username.'), true);
				return;
			}
			if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(name)) {
				self.pageNote.error(_('Username may only contain letters, digits, ".", "-" and "_", and must start with a letter or digit.'), true);
				return;
			}
			var exists = (self.rawUsers || []).some(function(u) {
				return u === name || (u && typeof u === 'object' && (u.name === name || u.username === name));
			});
			if (exists) {
				self.pageNote.error(_('A user with this name already exists.'), true);
				return;
			}

			var oldLabel = createBtn.textContent;
			createBtn.disabled = true;
			createBtn.textContent = _('Creating...');
			callCreateUser(name).then(function(res) {
				if (!res || res.code !== 0)
					throw new Error((res && res.message) ? res.message : _('Failed to create user.'));
				nameInput.value = '';
				return self.refreshUsers().then(function() {
					self.pageNote.show(_('User "%s" created.').format(name), 'ok', 4500);
				});
			}).catch(function(err) {
				self.pageNote.error(headscale_ui.cleanError(err), true);
			}).finally(function() {
				createBtn.disabled = !self.svcState.running;
				createBtn.textContent = oldLabel;
			});
		};

		createBtn.addEventListener('click', handleAddUser);
		nameInput.addEventListener('keydown', function(ev) {
			if (ev.key === 'Enter') {
				ev.preventDefault();
				handleAddUser();
			}
		});

		var listHead = headscale_ui.panelHead(_('Existing Users'), 0, 'hs_users_count');
		self.countPill = listHead.querySelector('.hs-count-pill');

		var refreshBtn = E('button', {
			'class': 'btn cbi-button cbi-button-neutral',
			'click': function(ev) {
				var btn = ev.currentTarget;
				var old = btn.textContent;
				btn.disabled = true;
				btn.textContent = _('Refreshing...');
				self.refreshUsers().then(function() {
					self.listNote.show(_('User list refreshed.'), 'info', 3000);
				}).catch(function(err) {
					self.listNote.error(headscale_ui.cleanError(err), true);
				}).finally(function() {
					btn.disabled = false;
					btn.textContent = old;
				});
			}
		}, [ _('Refresh') ]);

		self.tableElement = E('table', { 'class': 'table' }, [
			E('tr', { 'class': 'tr table-titles' }, [
				E('th', { 'class': 'th center', 'style': 'width:80px;' }, [ _('ID') ]),
				E('th', { 'class': 'th' }, [ _('Username') ]),
				E('th', { 'class': 'th center', 'style': 'width:200px;' }, [ _('Created At') ]),
				E('th', { 'class': 'th right nowrap cbi-section-actions' }, [ _('Action') ])
			])
		]);

		self.h2Badge = E('span', {
			'id': 'hs_service_badge',
			'class': headscale_ui.dotClass(self.svcState.tone)
		}, [ self.svcState.text ]);

		self.renderTableRows();

		return E('div', { 'id': 'cbi-headscale', 'class': 'cbi-map hs-view hs-view-dashboard' }, [
			headscale_ui.styleEl(),
			E('h2', { 'class': 'hs-page-title' }, [
				_('Headscale - Users'),
				self.h2Badge
			]),
			E('div', { 'class': 'cbi-map-descr' }, [
				_('Manage Headscale users (namespaces) to isolate nodes and generate credentials.')
			]),
			E('div', { 'class': 'hs-panel' }, [
				headscale_ui.panelHead(_('Create New User')),
				E('div', { 'class': 'hs-form-card' }, [
					E('div', { 'class': 'hs-form-row' }, [
						E('label', { 'class': 'hs-form-label', 'for': 'hs_new_username' }, [ _('Username') ]),
						E('div', { 'class': 'hs-form-field' }, [
							nameInput,
							createBtn
						])
					])
				]),
				self.pageNote.el
			]),
			E('div', { 'class': 'hs-tables-box' }, [
				E('div', { 'class': 'hs-header-bar', 'style': 'margin-bottom:8px;' }, [
					listHead,
					E('div', { 'class': 'hs-toolbar' }, [ refreshBtn ])
				]),
				E('div', { 'class': 'hs-panel-body' }, [ self.tableElement ]),
				self.listNote.el
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
