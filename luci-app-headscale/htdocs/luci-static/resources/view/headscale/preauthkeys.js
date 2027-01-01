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
'require dom';
'require headscale_ui';

var callListUsers = rpc.declare({
	object: 'luci.headscale',
	method: 'list_users',
	expect: { users: [] }
});

var callListKeys = rpc.declare({
	object: 'luci.headscale',
	method: 'list_preauthkeys',
	expect: { keys: [] }
});

var callCreateKey = rpc.declare({
	object: 'luci.headscale',
	method: 'create_preauthkey',
	params: [ 'user', 'reusable', 'ephemeral', 'expiration' ]
});

var callExpireKey = rpc.declare({
	object: 'luci.headscale',
	method: 'expire_preauthkey',
	params: [ 'user', 'key', 'id' ]
});

var callGetStatus = rpc.declare({
	object: 'luci.headscale',
	method: 'get_status',
	expect: { }
});

var KEY_COLS = [
	_('ID'),
	_('User'),
	_('Key & Registration Command'),
	_('Reusable'),
	_('Ephemeral'),
	_('Used'),
	_('Expiration'),
	_('Status'),
	_('Action')
];

function parseTimestamp(t) {
	if (!t) return null;
	var d = null;
	if (typeof(t) === 'object' && t.seconds !== undefined)
		d = new Date(t.seconds * 1000);
	else if (typeof(t) === 'number')
		d = new Date(t > 1e11 ? t : t * 1000);
	else if (typeof(t) === 'string')
		d = new Date(t);

	if (d && !isNaN(d.getTime()) && d.getUTCFullYear() > 1970)
		return d;
	return null;
}

function getKeyTime(k) {
	if (!k) return 0;
	var t = k.created_at || k.createdAt;
	var d = parseTimestamp(t);
	if (d) return d.getTime();
	var idNum = parseInt(k.id, 10);
	if (!isNaN(idNum)) return idNum * 1000;
	return 0;
}

function formatDateTime(t) {
	var d = parseTimestamp(t);
	if (!d) return _('Never');
	var pad = function(n) { return (n < 10 ? '0' : '') + n; };
	return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}

function maskKey(key) {
	if (!key || typeof key !== 'string' || key === '-') return '-';
	if (key.length <= 14)
		return key.substring(0, 3) + '****' + key.substring(key.length - 3);
	var prefix = '';
	var rest = key;
	if (key.indexOf('hskey-auth-') === 0) {
		prefix = 'hskey-auth-';
		rest = key.substring(11);
	}
	if (rest.length <= 12)
		return prefix + rest.substring(0, 3) + '******' + rest.substring(rest.length - 3);
	return prefix + rest.substring(0, 6) + '****************' + rest.substring(rest.length - 5);
}

function isExpiredKey(t) {
	var d = parseTimestamp(t);
	if (!d) return false;
	return d.getTime() < Date.now();
}

function renderYesNoTag(val, activeTone) {
	if (val)
		return E('span', { 'class': headscale_ui.tagClass(activeTone || 'ok') }, [ _('Yes') ]);
	return E('span', { 'class': headscale_ui.tagClass('muted') }, [ _('No') ]);
}

return view.extend({
	rawKeys: [],
	recentlyGeneratedKeys: {},
	tableElement: null,
	countPill: null,
	h2Badge: null,
	pageNote: null,
	listNote: null,
	keyBannerBox: null,
	svcState: null,

	load: function() {
		return Promise.all([
			callListUsers(),
			callListKeys(),
			uci.load('headscale'),
			callGetStatus()
		]);
	},

	refreshKeys: function() {
		var self = this;
		return Promise.all([
			callListKeys(),
			callGetStatus()
		]).then(function(results) {
			var rawKeys = results[0];
			var status = results[1] || {};
			if (status.enabled === undefined)
				status.enabled = (uci.get('headscale', 'server', 'enabled') === '1');
			self.svcState = headscale_ui.serviceState(status);
			self.rawKeys = Array.isArray(rawKeys) ? rawKeys : ((rawKeys && rawKeys.keys) ? rawKeys.keys : []);
			if (self.h2Badge) {
				self.h2Badge.className = headscale_ui.dotClass(self.svcState.tone);
				self.h2Badge.textContent = self.svcState.text;
			}
			self.renderTableRows();
		});
	},

	showGeneratedKeyBanner: function(fullKey, serverUrl) {
		var self = this;
		if (!self.keyBannerBox || !fullKey) return;
		var joinCmd = 'tailscale up --login-server ' + serverUrl + ' --auth-key ' + fullKey;
		self.keyBannerBox.style.display = '';
		dom.content(self.keyBannerBox, [
			E('div', { 'style': 'display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;' }, [
				E('strong', {}, [ _('Pre-Auth Key Generated (copy now):') ]),
				E('div', { 'class': 'hs-actions-wrap' }, [
					E('button', {
						'class': 'btn cbi-button cbi-button-action',
						'click': function(ev) {
							headscale_ui.copyText(fullKey, self.pageNote, _('Pre-auth key copied to clipboard.'), ev.currentTarget);
						}
					}, [ _('Copy Key') ]),
					E('button', {
						'class': 'btn cbi-button cbi-button-neutral',
						'click': function(ev) {
							headscale_ui.copyText(joinCmd, self.pageNote, _('Join command copied to clipboard.'), ev.currentTarget);
						}
					}, [ _('Copy Join Command') ])
				])
			]),
			E('code', { 'class': 'hs-code' }, [ fullKey ]),
			E('code', { 'class': 'hs-code' }, [ joinCmd ])
		]);
	},

	confirmExpireKey: function(uName, keyStr, keyId) {
		var self = this;
		var errBox = E('div', { 'class': 'hs-modal-box-err', 'style': 'display:none;margin-top:10px;margin-bottom:0;' });
		ui.showModal(_('Expire Pre-Auth Key'), [
			E('p', { 'style': 'margin:0;' }, [
				_('Immediately expire key #%s for user "%s"? New devices will no longer be able to register with it.').format(keyId || keyStr, uName || '-')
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
						btn.textContent = _('Applying...');
						callExpireKey(uName, keyStr, keyId).then(function(res) {
							if (!res || res.code !== 0)
								throw new Error((res && res.message) ? res.message : _('Failed to expire pre-auth key.'));
							ui.hideModal();
							return self.refreshKeys().then(function() {
								self.listNote.show(_('Pre-auth key expired.'), 'ok', 4500);
							});
						}).catch(function(err) {
							btn.disabled = false;
							btn.textContent = _('Expire');
							errBox.style.display = '';
							errBox.textContent = headscale_ui.cleanError(err);
						});
					}
				}, [ _('Expire') ])
			])
		]);
	},

	renderTableRows: function() {
		var self = this;
		if (!self.tableElement) return;
		var rows = [];
		var serverUrl = uci.get('headscale', 'server', 'server_url') || 'http://192.168.1.1:8188';

		var copyKeyLabel = _('Copy Key');
		var copyCmdLabel = _('Copy Join Command');
		var fullKeyBadgeLabel = _('Full Key');

		if (self.rawKeys && self.rawKeys.length > 0) {
			var sortedKeys = self.rawKeys.slice().sort(function(a, b) {
				var aIsExpired = isExpiredKey(a.expiration) || (!a.reusable && a.used);
				var bIsExpired = isExpiredKey(b.expiration) || (!b.reusable && b.used);

				if (!aIsExpired && bIsExpired) return -1;
				if (aIsExpired && !bIsExpired) return 1;

				var timeA = getKeyTime(a);
				var timeB = getKeyTime(b);
				if (timeA !== timeB) return timeB - timeA;

				return parseInt(b.id || 0, 10) - parseInt(a.id || 0, 10);
			});

			sortedKeys.forEach(function(k) {
				var uName = (k.user && k.user.name) ? k.user.name : (k.user || '');
				var keyStr = k.key || (k.id ? k.id.toString() : '');
				var keyId = k.id != null ? k.id.toString() : keyStr;
				var isExpired = isExpiredKey(k.expiration) || (!k.reusable && k.used);
				var expText = formatDateTime(k.expiration);

				var fullGenKey = k.full_key || self.recentlyGeneratedKeys[keyId] || self.recentlyGeneratedKeys[keyStr];
				var copyTarget = fullGenKey || keyStr;
				var isValidKey = !!(copyTarget && copyTarget.length > 0);
				var joinCmd = isValidKey ? ('tailscale up --login-server ' + serverUrl + ' --auth-key ' + copyTarget) : '';

				var keyDisplayCell = E('div', { 'style': 'display:flex;flex-direction:column;gap:6px;' }, [
					E('div', { 'class': 'hs-tag-group' }, [
						fullGenKey ? E('span', { 'class': headscale_ui.tagClass('ok') }, [ fullKeyBadgeLabel ]) : '',
						E('code', { 'class': 'hs-code' }, [ maskKey(fullGenKey || keyStr) ])
					]),
					isValidKey ? E('div', { 'class': 'hs-actions-wrap', 'style': 'justify-content:flex-start;' }, [
						E('button', {
							'class': 'btn cbi-button cbi-button-action',
							'click': function(ev) {
								headscale_ui.copyText(copyTarget, self.listNote, _('Pre-auth key copied to clipboard.'), ev.currentTarget);
							}
						}, [ copyKeyLabel ]),
						E('button', {
							'class': 'btn cbi-button cbi-button-neutral',
							'click': function(ev) {
								headscale_ui.copyText(joinCmd, self.listNote, _('Join command copied to clipboard.'), ev.currentTarget);
							}
						}, [ copyCmdLabel ])
					]) : ''
				]);

				var statusBadge = isExpired ?
					E('span', { 'class': headscale_ui.tagClass('muted') }, [ k.used && !k.reusable ? _('Used') : _('Expired') ]) :
					E('span', { 'class': headscale_ui.tagClass('ok') }, [ _('Valid') ]);

				var actEl = isExpired ?
					E('span', { 'class': 'hs-muted' }, [ _('No action') ]) :
					E('div', { 'class': 'hs-actions-wrap' }, [
						E('button', {
							'class': 'btn cbi-button cbi-button-remove',
							'click': function(ev) {
								ev.preventDefault();
								self.confirmExpireKey(uName, keyStr, k.id != null ? k.id.toString() : '');
							}
						}, [ _('Expire') ])
					]);

				rows.push([
					{ cls: 'center', el: k.id != null ? String(k.id) : E('span', { 'class': 'hs-muted' }, [ _('N/A') ]) },
					uName ? E('strong', {}, [ uName ]) : E('span', { 'class': 'hs-muted' }, [ _('Unassigned') ]),
					keyDisplayCell,
					{ cls: 'center', el: renderYesNoTag(k.reusable, 'ok') },
					{ cls: 'center', el: renderYesNoTag(k.ephemeral, 'info') },
					{ cls: 'center', el: renderYesNoTag(k.used, 'warn') },
					{ cls: 'center', el: expText },
					{ cls: 'center', el: statusBadge },
					{ cls: 'cbi-section-actions right', el: actEl }
				]);
			});
		}

		if (self.countPill)
			self.countPill.textContent = String(rows.length);

		var emptyMsg = (self.svcState && self.svcState.running) ?
			_('No pre-auth keys found.') :
			_('Headscale service is not running, unable to fetch pre-auth keys.');
		headscale_ui.setTableRows(self.tableElement, rows, KEY_COLS, emptyMsg);
	},

	render: function(data) {
		var self = this;
		var rawUsers = data[0];
		var rawKeys = data[1];
		var status = data[3] || {};
		if (status.enabled === undefined)
			status.enabled = (uci.get('headscale', 'server', 'enabled') === '1');
		self.svcState = headscale_ui.serviceState(status);
		var isRunning = self.svcState.running;
		var users = Array.isArray(rawUsers) ? rawUsers : ((rawUsers && rawUsers.users) ? rawUsers.users : []);
		self.rawKeys = Array.isArray(rawKeys) ? rawKeys : ((rawKeys && rawKeys.keys) ? rawKeys.keys : []);

		self.pageNote = headscale_ui.createNote(
			isRunning ? '' : (self.svcState.enabled
				? _('Headscale service is stopped. Start the service on Overview to generate or expire keys.')
				: _('Headscale service is disabled. Enable and start the service on Overview to generate or expire keys.')),
			isRunning ? '' : 'warn'
		);
		self.listNote = headscale_ui.createNote('', '');
		self.keyBannerBox = E('div', { 'class': 'hs-key-banner', 'style': 'display:none;' });

		var userOptions = [];
		if (!isRunning) {
			userOptions.push(E('option', { 'value': '', 'disabled': 'disabled', 'selected': 'selected' }, [ _('-- Service not running, no users available --') ]));
		} else if (!users || users.length === 0) {
			userOptions.push(E('option', { 'value': '', 'disabled': 'disabled', 'selected': 'selected' }, [ _('-- No users found (create a user first) --') ]));
		} else {
			users.forEach(function(u) {
				var uName = (typeof u === 'string') ? u : (u.name || u.Name || u.user || u.username || u.id || '');
				if (uName)
					userOptions.push(E('option', { 'value': uName }, [ uName ]));
			});
		}

		var userSelect = E('select', {
			'id': 'hs_key_user',
			'class': 'cbi-input-select',
			'style': 'width:280px;max-width:100%;',
			'disabled': (!isRunning || users.length === 0) ? 'disabled' : null
		}, userOptions);

		var reusableInput = E('input', {
			'type': 'checkbox',
			'id': 'hs_key_reusable',
			'class': 'cbi-input-checkbox',
			'checked': 'checked',
			'disabled': !isRunning ? 'disabled' : null
		});

		var ephemeralInput = E('input', {
			'type': 'checkbox',
			'id': 'hs_key_ephemeral',
			'class': 'cbi-input-checkbox',
			'disabled': !isRunning ? 'disabled' : null
		});

		var expirationInput = E('input', {
			'type': 'text',
			'id': 'hs_key_expiration',
			'class': 'cbi-input-text',
			'value': '24h',
			'placeholder': isRunning ? '24h, 720h, 8760h' : _('Service not running'),
			'disabled': !isRunning ? 'disabled' : null,
			'style': 'width:180px;'
		});

		var addBtn = E('button', {
			'class': 'btn cbi-button cbi-button-action',
			'disabled': (!isRunning || users.length === 0) ? 'disabled' : null,
			'title': !isRunning ? _('Headscale service is not running') : (users.length === 0 ? _('Create a user first') : '')
		}, [ _('Create Pre-Auth Key') ]);

		addBtn.addEventListener('click', function() {
			if (!self.svcState.running) {
				self.pageNote.error(_('Headscale service is stopped. Please start the service first.'), true);
				return;
			}
			var uName = userSelect.value;
			if (!uName) {
				self.pageNote.error(_('Please create a user first before generating a pre-auth key.'), true);
				return;
			}
			var reusable = !!reusableInput.checked;
			var ephemeral = !!ephemeralInput.checked;
			var expiration = expirationInput.value.trim() || '24h';

			if (!/^([0-9]+(s|m|h|d))+$/i.test(expiration)) {
				self.pageNote.error(_('Invalid expiration format. Examples: 1h, 24h, 720h (30 days).'), true);
				return;
			}

			var oldLabel = addBtn.textContent;
			addBtn.disabled = true;
			addBtn.textContent = _('Generating...');

			callCreateKey(uName, reusable, ephemeral, expiration).then(function(res) {
				if (!res || res.code !== 0)
					throw new Error((res && res.message) ? res.message : _('Failed to generate pre-auth key.'));
				var fullKey = res.full_key || res.key || '';
				if (fullKey) {
					self.recentlyGeneratedKeys[fullKey] = fullKey;
					var serverUrl = uci.get('headscale', 'server', 'server_url') || 'http://192.168.1.1:8188';
					self.showGeneratedKeyBanner(fullKey, serverUrl);
				}
				return self.refreshKeys().then(function() {
					self.pageNote.show(_('Pre-auth key generated for user "%s".').format(uName), 'ok', 4500);
				});
			}).catch(function(err) {
				self.pageNote.error(headscale_ui.cleanError(err), true);
			}).finally(function() {
				addBtn.disabled = !self.svcState.running || users.length === 0;
				addBtn.textContent = oldLabel;
			});
		});

		var listHead = headscale_ui.panelHead(_('Pre-Auth Keys List'), 0, 'hs_keys_count');
		self.countPill = listHead.querySelector('.hs-count-pill');

		var refreshBtn = E('button', {
			'class': 'btn cbi-button cbi-button-neutral',
			'click': function(ev) {
				var btn = ev.currentTarget;
				var old = btn.textContent;
				btn.disabled = true;
				btn.textContent = _('Refreshing...');
				self.refreshKeys().then(function() {
					self.listNote.show(_('Pre-auth keys list refreshed.'), 'info', 3000);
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
				E('th', { 'class': 'th center', 'style': 'width:56px;' }, [ _('ID') ]),
				E('th', { 'class': 'th' }, [ _('User') ]),
				E('th', { 'class': 'th' }, [ _('Key & Registration Command') ]),
				E('th', { 'class': 'th center', 'style': 'width:76px;' }, [ _('Reusable') ]),
				E('th', { 'class': 'th center', 'style': 'width:84px;' }, [ _('Ephemeral') ]),
				E('th', { 'class': 'th center', 'style': 'width:66px;' }, [ _('Used') ]),
				E('th', { 'class': 'th center', 'style': 'width:140px;' }, [ _('Expiration') ]),
				E('th', { 'class': 'th center', 'style': 'width:100px;' }, [ _('Status') ]),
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
				_('Headscale - Pre-Auth Keys'),
				self.h2Badge
			]),
			E('div', { 'class': 'cbi-map-descr' }, [
				_('Create and manage pre-authentication keys for client registration without interactive login.')
			]),
			E('div', { 'class': 'hs-panel' }, [
				headscale_ui.panelHead(_('Create Pre-Auth Key')),
				E('div', { 'class': 'hs-form-card' }, [
					E('div', { 'class': 'hs-form-row' }, [
						E('label', { 'class': 'hs-form-label', 'for': 'hs_key_user' }, [ _('User') ]),
						E('div', { 'class': 'hs-form-field' }, [ userSelect ])
					]),
					E('div', { 'class': 'hs-form-row' }, [
						E('label', { 'class': 'hs-form-label', 'for': 'hs_key_reusable' }, [ _('Reusable') ]),
						E('div', { 'class': 'hs-form-field' }, [
							reusableInput,
							E('label', { 'for': 'hs_key_reusable', 'class': 'hs-form-desc' }, [ _('Allow this key to be used more than once.') ])
						])
					]),
					E('div', { 'class': 'hs-form-row' }, [
						E('label', { 'class': 'hs-form-label', 'for': 'hs_key_ephemeral' }, [ _('Ephemeral Node') ]),
						E('div', { 'class': 'hs-form-field' }, [
							ephemeralInput,
							E('label', { 'for': 'hs_key_ephemeral', 'class': 'hs-form-desc' }, [ _('Nodes created with this key are automatically removed when disconnected.') ])
						])
					]),
					E('div', { 'class': 'hs-form-row' }, [
						E('label', { 'class': 'hs-form-label', 'for': 'hs_key_expiration' }, [ _('Expiration') ]),
						E('div', { 'class': 'hs-form-field' }, [
							expirationInput,
							E('span', { 'class': 'hs-form-desc' }, [ _('Time duration string, e.g. 1h, 24h, 720h (30 days).') ])
						])
					]),
					E('div', { 'class': 'hs-form-row' }, [
						E('span', { 'class': 'hs-form-label' }, [ '' ]),
						E('div', { 'class': 'hs-form-field' }, [ addBtn ])
					])
				]),
				self.keyBannerBox,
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
