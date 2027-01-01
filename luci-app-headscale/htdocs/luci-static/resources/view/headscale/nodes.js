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

var callListNodes = rpc.declare({
	object: 'luci.headscale',
	method: 'list_nodes',
	expect: { nodes: [] }
});

var callDeleteNode = rpc.declare({
	object: 'luci.headscale',
	method: 'delete_node',
	params: [ 'id' ]
});

var callExpireNode = rpc.declare({
	object: 'luci.headscale',
	method: 'expire_node',
	params: [ 'id' ]
});

var callRenameNode = rpc.declare({
	object: 'luci.headscale',
	method: 'rename_node',
	params: [ 'id', 'name' ]
});

var callApproveRoutes = rpc.declare({
	object: 'luci.headscale',
	method: 'approve_routes',
	params: [ 'id', 'routes' ]
});

var callGetStatus = rpc.declare({
	object: 'luci.headscale',
	method: 'get_status',
	expect: { }
});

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

function isNodeExpired(node) {
	var exp = node.expiry || node.expiration;
	if (!exp) return false;
	var d = parseTimestamp(exp);
	return !!(d && d.getTime() < Date.now());
}

var NODE_COLS = [
	_('ID'),
	_('Hostname'),
	_('User'),
	_('IP Addresses & Routes'),
	_('OS'),
	_('Status'),
	_('Action')
];

return view.extend({
	rawNodes: [],
	tableElement: null,
	countPill: null,
	h2Badge: null,
	pageNote: null,
	svcState: null,

	load: function() {
		return Promise.all([
			callListNodes(),
			uci.load('headscale'),
			callGetStatus()
		]);
	},

	refreshAll: function() {
		var self = this;
		return Promise.all([
			callListNodes(),
			callGetStatus()
		]).then(function(results) {
			var rawNodes = results[0];
			var status = results[1] || {};
			if (status.enabled === undefined)
				status.enabled = (uci.get('headscale', 'server', 'enabled') === '1');
			self.svcState = headscale_ui.serviceState(status);
			self.rawNodes = Array.isArray(rawNodes) ? rawNodes : ((rawNodes && rawNodes.nodes) ? rawNodes.nodes : []);
			self.updateHeaderState();
			self.renderTableRows();
		});
	},

	updateHeaderState: function() {
		var self = this;
		if (self.h2Badge && self.svcState) {
			self.h2Badge.className = headscale_ui.dotClass(self.svcState.tone);
			self.h2Badge.textContent = self.svcState.text;
		}
		if (self.pageNote && self.svcState) {
			if (!self.svcState.running) {
				self.pageNote.setDefault(
					self.svcState.enabled
						? _('Headscale service is currently stopped. Start the service on Overview to manage live nodes.')
						: _('Headscale service is disabled. Enable and start the service on Overview to manage live nodes.'),
					'warn'
				);
			} else {
				self.pageNote.setDefault('', '');
			}
		}
	},

	openRenameModal: function(node) {
		var self = this;
		var nid = parseInt(node.id, 10);
		var currentName = node.given_name || node.givenName || node.name || '';
		var nameInput = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'value': currentName,
			'style': 'width:100%;'
		});
		var errBox = E('div', { 'class': 'hs-modal-box-err', 'style': 'display:none;margin-top:10px;margin-bottom:0;' });

		ui.showModal(_('Rename Node'), [
			E('p', { 'style': 'margin:0 0 10px 0;' }, [
				_('Enter a new hostname for node #%s:').format(String(nid))
			]),
			nameInput,
			errBox,
			E('div', { 'class': 'button-row right' }, [
				E('button', {
					'class': 'btn cbi-button cbi-button-neutral',
					'click': ui.hideModal
				}, [ _('Cancel') ]),
				E('button', {
					'class': 'btn cbi-button cbi-button-action',
					'click': function(ev) {
						var newName = nameInput.value.trim();
						if (!newName) {
							errBox.style.display = '';
							errBox.textContent = _('Please enter a valid hostname.');
							return;
						}
						var btn = ev.currentTarget;
						btn.disabled = true;
						btn.textContent = _('Applying...');
						callRenameNode(nid, newName).then(function(res) {
							if (!res || res.code !== 0)
								throw new Error((res && res.message) ? res.message : _('Failed to rename node.'));
							ui.hideModal();
							return self.refreshAll().then(function() {
								self.pageNote.show(_('Node renamed to "%s".').format(newName), 'ok', 4500);
							});
						}).catch(function(err) {
							btn.disabled = false;
							btn.textContent = _('Save');
							errBox.style.display = '';
							errBox.textContent = headscale_ui.cleanError(err);
						});
					}
				}, [ _('Save') ])
			])
		]);
		setTimeout(function() { nameInput.focus(); nameInput.select(); }, 50);
	},

	openRoutesModal: function(node) {
		var self = this;
		var nid = parseInt(node.id, 10);
		var displayName = node.given_name || node.givenName || node.name || String(nid);
		var avail = node.available_routes || node.availableRoutes || [];
		var approved = node.approved_routes || node.approvedRoutes || [];

		var routeSet = {};
		avail.forEach(function(r) { routeSet[r] = true; });
		approved.forEach(function(r) { routeSet[r] = true; });
		var knownRoutes = Object.keys(routeSet);

		var checkboxes = [];
		var routeListEl;
		if (knownRoutes.length > 0) {
			routeListEl = E('div', { 'class': 'hs-route-list' }, knownRoutes.map(function(r) {
				var isApproved = approved.indexOf(r) !== -1;
				var isExit = (r === '0.0.0.0/0' || r === '::/0');
				var cb = E('input', {
					'type': 'checkbox',
					'checked': isApproved ? 'checked' : null,
					'data-route': r
				});
				checkboxes.push(cb);
				return E('label', { 'class': 'hs-route-item' }, [
					E('span', { 'style': 'display:inline-flex;align-items:center;gap:8px;' }, [
						cb,
						E('code', { 'class': 'hs-code' }, [ r ]),
						isExit ? E('span', { 'class': headscale_ui.tagClass('info') }, [ _('Exit Node') ]) : ''
					]),
					E('span', { 'class': headscale_ui.tagClass(isApproved ? 'ok' : 'warn') }, [
						isApproved ? _('Approved') : _('Pending')
					])
				]);
			}));
		} else {
			routeListEl = E('div', { 'class': 'hs-modal-box hs-muted' }, [
				_('This node has not advertised any subnet or exit routes yet.')
			]);
		}

		var customInput = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'placeholder': '192.168.10.0/24, 10.0.0.0/8',
			'style': 'width:100%;margin-top:6px;'
		});
		var errBox = E('div', { 'class': 'hs-modal-box-err', 'style': 'display:none;margin-top:10px;margin-bottom:0;' });

		ui.showModal(_('Approve Subnet Routes') + ' - ' + displayName, [
			E('p', { 'style': 'margin:0 0 10px 0;' }, [
				_('Select advertised routes to approve for this node:')
			]),
			routeListEl,
			E('div', { 'style': 'margin-top:12px;' }, [
				E('label', { 'style': 'font-size:12.5px;font-weight:600;' }, [ _('Additional Custom Routes (comma-separated, optional)') ]),
				customInput
			]),
			errBox,
			E('div', { 'class': 'button-row right' }, [
				E('button', {
					'class': 'btn cbi-button cbi-button-neutral',
					'click': ui.hideModal
				}, [ _('Cancel') ]),
				E('button', {
					'class': 'btn cbi-button cbi-button-action',
					'click': function(ev) {
						var selected = [];
						checkboxes.forEach(function(cb) {
							if (cb.checked)
								selected.push(cb.getAttribute('data-route'));
						});
						if (customInput.value.trim()) {
							customInput.value.split(',').forEach(function(part) {
								var c = part.trim();
								if (c && selected.indexOf(c) === -1)
									selected.push(c);
							});
						}
						var btn = ev.currentTarget;
						btn.disabled = true;
						btn.textContent = _('Applying...');
						callApproveRoutes(nid, selected.join(',')).then(function(res) {
							if (!res || res.code !== 0)
								throw new Error((res && res.message) ? res.message : _('Failed to update routes.'));
							ui.hideModal();
							return self.refreshAll().then(function() {
								self.pageNote.show(_('Approved routes updated for "%s".').format(displayName), 'ok', 4500);
							});
						}).catch(function(err) {
							btn.disabled = false;
							btn.textContent = _('Save');
							errBox.style.display = '';
							errBox.textContent = headscale_ui.cleanError(err);
						});
					}
				}, [ _('Save') ])
			])
		]);
	},

	confirmNodeAction: function(title, bodyEl, confirmLabel, btnClass, rpcFn, successMsg) {
		var self = this;
		var errBox = E('div', { 'class': 'hs-modal-box-err', 'style': 'display:none;margin-top:10px;margin-bottom:0;' });
		ui.showModal(title, [
			bodyEl,
			errBox,
			E('div', { 'class': 'button-row right' }, [
				E('button', {
					'class': 'btn cbi-button cbi-button-neutral',
					'click': ui.hideModal
				}, [ _('Cancel') ]),
				E('button', {
					'class': 'btn cbi-button ' + btnClass,
					'click': function(ev) {
						var btn = ev.currentTarget;
						btn.disabled = true;
						btn.textContent = _('Applying...');
						rpcFn().then(function(res) {
							if (!res || res.code !== 0)
								throw new Error((res && res.message) ? res.message : _('Operation failed.'));
							ui.hideModal();
							return self.refreshAll().then(function() {
								self.pageNote.show(successMsg, 'ok', 4500);
							});
						}).catch(function(err) {
							btn.disabled = false;
							btn.textContent = confirmLabel;
							errBox.style.display = '';
							errBox.textContent = headscale_ui.cleanError(err);
						});
					}
				}, [ confirmLabel ])
			])
		]);
	},

	renderTableRows: function() {
		var self = this;
		if (!self.tableElement) return;
		var rows = [];

		if (self.countPill)
			self.countPill.textContent = String((self.rawNodes || []).length);

		if (self.rawNodes && self.rawNodes.length > 0) {
			self.rawNodes.forEach(function(node) {
				var nid = parseInt(node.id, 10);
				var ips = node.ip_addresses || node.ipAddresses || [];
				var availRoutes = node.available_routes || node.availableRoutes || [];
				var approvedRoutes = node.approved_routes || node.approvedRoutes || [];
				var hostinfo = node.hostinfo || {};
				var rawName = node.name || '';
				var displayName = node.given_name || node.givenName || rawName || _('Unnamed');
				var uName = (node.user && node.user.name) ? node.user.name : (node.user || '');
				var isOnline = (node.online === true);
				var expired = isNodeExpired(node);

				var hostCell = E('div', {}, [
					E('strong', {}, [ displayName ]),
					(rawName && displayName !== rawName) ?
						E('div', { 'class': 'hs-sub-meta', 'style': 'font-family:var(--font-mono,monospace);' }, [ rawName ]) : ''
				]);

				var routeEls = [];
				var shownRoute = {};
				approvedRoutes.forEach(function(r) {
					shownRoute[r] = true;
					routeEls.push(E('span', { 'class': headscale_ui.tagClass('ok'), 'title': _('Approved route') }, [ r ]));
				});
				availRoutes.forEach(function(r) {
					if (!shownRoute[r])
						routeEls.push(E('span', { 'class': headscale_ui.tagClass('warn'), 'title': _('Pending approval') }, [ r + ' (' + _('Pending') + ')' ]));
				});

				var ipCell = E('div', { 'style': 'display:flex;flex-direction:column;gap:4px;' }, [
					ips.length > 0
						? E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:4px;' }, ips.map(function(ip) {
							return E('code', { 'class': 'hs-code' }, [ ip ]);
						}))
						: E('span', { 'class': 'hs-muted' }, [ _('Unassigned') ]),
					routeEls.length > 0 ? E('div', { 'class': 'hs-tag-group' }, routeEls) : ''
				]);

				var osName = hostinfo.os || hostinfo.OS || '';
				var osCell = osName ? E('div', {}, [
					E('div', {}, [ osName ]),
					hostinfo.distro ? E('div', { 'class': 'hs-sub-meta' }, [ hostinfo.distro ]) : ''
				]) : E('span', { 'class': 'hs-muted' }, [ _('Unknown') ]);

				var statusEl = E('div', { 'class': 'hs-tag-group', 'style': 'justify-content:center;' }, [
					isOnline
						? E('span', { 'class': headscale_ui.tagClass('ok') }, [ _('Online') ])
						: E('span', { 'class': headscale_ui.tagClass('muted') }, [ _('Offline') ]),
					expired ? E('span', { 'class': headscale_ui.tagClass('err') }, [ _('Expired') ]) : ''
				]);

				var actionBtns = E('div', { 'class': 'hs-actions-wrap' }, [
					E('button', {
						'class': 'btn cbi-button cbi-button-action',
						'click': function() { self.openRenameModal(node); }
					}, [ _('Rename') ]),
					E('button', {
						'class': 'btn cbi-button cbi-button-neutral',
						'click': function() { self.openRoutesModal(node); }
					}, [ _('Routes') ]),
					E('button', {
						'class': 'btn cbi-button cbi-button-reset',
						'disabled': expired ? 'disabled' : null,
						'click': function() {
							self.confirmNodeAction(
								_('Expire Node'),
								E('p', { 'style': 'margin:0;' }, [ _('Force node "%s" to log out and re-authenticate?').format(displayName) ]),
								_('Expire'),
								'cbi-button-reset',
								function() { return callExpireNode(nid); },
								_('Node "%s" expired.').format(displayName)
							);
						}
					}, [ expired ? _('Expired') : _('Expire') ]),
					E('button', {
						'class': 'btn cbi-button cbi-button-remove',
						'click': function() {
							self.confirmNodeAction(
								_('Delete Node'),
								E('div', { 'class': 'hs-modal-box-err', 'style': 'margin:0;' }, [
									_('Permanently delete node "%s" (#%s) from Headscale?').format(displayName, String(nid))
								]),
								_('Delete'),
								'cbi-button-negative',
								function() { return callDeleteNode(nid); },
								_('Node "%s" deleted.').format(displayName)
							);
						}
					}, [ _('Delete') ])
				]);

				rows.push([
					{ cls: 'center', el: !isNaN(nid) ? String(nid) : E('span', { 'class': 'hs-muted' }, [ _('N/A') ]) },
					hostCell,
					uName ? E('span', { 'class': headscale_ui.tagClass('info') }, [ uName ]) : E('span', { 'class': 'hs-muted' }, [ _('Unassigned') ]),
					ipCell,
					osCell,
					{ cls: 'center', el: statusEl },
					{ cls: 'cbi-section-actions right', el: actionBtns }
				]);
			});
		}

		var emptyMsg = (self.svcState && self.svcState.running) ?
			_('No registered nodes found in this Headscale server.') :
			_('Headscale service is not running, unable to fetch nodes list.');
		headscale_ui.setTableRows(self.tableElement, rows, NODE_COLS, emptyMsg);
	},

	render: function(data) {
		var self = this;
		var rawNodes = data[0];
		var status = data[2] || {};
		if (status.enabled === undefined)
			status.enabled = (uci.get('headscale', 'server', 'enabled') === '1');
		self.svcState = headscale_ui.serviceState(status);
		self.rawNodes = Array.isArray(rawNodes) ? rawNodes : ((rawNodes && rawNodes.nodes) ? rawNodes.nodes : []);

		var pillHead = headscale_ui.panelHead(_('Registered Nodes'), self.rawNodes.length, 'hs_nodes_count');
		self.countPill = pillHead.querySelector('.hs-count-pill');

		self.h2Badge = E('span', { 'id': 'hs_service_badge' }, []);
		self.pageNote = headscale_ui.createNote('', '');
		self.updateHeaderState();

		var refreshBtn = E('button', {
			'class': 'btn cbi-button cbi-button-neutral',
			'click': function(ev) {
				var btn = ev.currentTarget;
				var old = btn.textContent;
				btn.disabled = true;
				btn.textContent = _('Refreshing...');
				self.refreshAll().then(function() {
					self.pageNote.show(_('Nodes list refreshed.'), 'info', 3000);
				}).catch(function(err) {
					self.pageNote.error(headscale_ui.cleanError(err), true);
				}).finally(function() {
					btn.disabled = false;
					btn.textContent = old;
				});
			}
		}, [ _('Refresh') ]);

		self.tableElement = E('table', { 'class': 'table' }, [
			E('tr', { 'class': 'tr table-titles' }, [
				E('th', { 'class': 'th center', 'style': 'width:56px;' }, [ _('ID') ]),
				E('th', { 'class': 'th' }, [ _('Hostname') ]),
				E('th', { 'class': 'th' }, [ _('User') ]),
				E('th', { 'class': 'th' }, [ _('IP Addresses & Routes') ]),
				E('th', { 'class': 'th' }, [ _('OS') ]),
				E('th', { 'class': 'th center', 'style': 'width:110px;' }, [ _('Status') ]),
				E('th', { 'class': 'th right nowrap cbi-section-actions' }, [ _('Action') ])
			])
		]);

		self.renderTableRows();

		return E('div', { 'id': 'cbi-headscale', 'class': 'cbi-map hs-view hs-view-dashboard' }, [
			headscale_ui.styleEl(),
			E('h2', { 'class': 'hs-page-title' }, [
				_('Headscale - Registered Nodes'),
				self.h2Badge
			]),
			E('div', { 'class': 'cbi-map-descr' }, [
				_('Manage all Tailscale client devices and nodes registered to this Headscale server.')
			]),
			E('div', { 'class': 'hs-tables-box' }, [
				E('div', { 'class': 'hs-header-bar', 'style': 'margin-bottom:8px;' }, [
					pillHead,
					E('div', { 'class': 'hs-toolbar' }, [ refreshBtn ])
				]),
				E('div', { 'class': 'hs-panel-body' }, [ self.tableElement ]),
				self.pageNote.el
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
