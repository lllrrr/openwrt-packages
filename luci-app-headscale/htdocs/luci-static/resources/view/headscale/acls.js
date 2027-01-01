/*
 * Copyright (C) 2026 permails <logo@permails.com>
 *
 * This is free software, licensed under the Apache License, Version 2.0.
 */

'use strict';
'require view';
'require rpc';
'require uci';
'require headscale_ui';

var callGetACL = rpc.declare({
	object: 'luci.headscale',
	method: 'get_acl'
});

var callSetACL = rpc.declare({
	object: 'luci.headscale',
	method: 'set_acl',
	params: [ 'content' ]
});

var callGetStatus = rpc.declare({
	object: 'luci.headscale',
	method: 'get_status',
	expect: { }
});

var DEFAULT_ACL_OBJ = {
	"acls": [
		{
			"action": "accept",
			"src": ["*"],
			"dst": ["*:*"]
		}
	]
};

var ACL_COLS = [
	_('ID'),
	_('Source Device (Who)'),
	_('Destination Device & Port (What)'),
	_('Policy'),
	_('Actions')
];

function stripHujson(src) {
	var out = '';
	var i = 0;
	var n = src.length;
	var inStr = false;
	var escaped = false;

	while (i < n) {
		var ch = src.charAt(i);
		var nxt = (i + 1 < n) ? src.charAt(i + 1) : '';
		if (inStr) {
			out += ch;
			if (escaped) escaped = false;
			else if (ch === '\\') escaped = true;
			else if (ch === '"') inStr = false;
			i++;
			continue;
		}
		if (ch === '"') {
			inStr = true;
			out += ch;
			i++;
			continue;
		}
		if (ch === '/' && nxt === '/') {
			i += 2;
			while (i < n && src.charAt(i) !== '\n') i++;
			continue;
		}
		if (ch === '/' && nxt === '*') {
			i += 2;
			while (i + 1 < n && !(src.charAt(i) === '*' && src.charAt(i + 1) === '/')) i++;
			i += 2;
			continue;
		}
		out += ch;
		i++;
	}

	var clean = '';
	i = 0;
	var m = out.length;
	inStr = false;
	escaped = false;
	while (i < m) {
		ch = out.charAt(i);
		if (inStr) {
			clean += ch;
			if (escaped) escaped = false;
			else if (ch === '\\') escaped = true;
			else if (ch === '"') inStr = false;
			i++;
			continue;
		}
		if (ch === '"') {
			inStr = true;
			clean += ch;
			i++;
			continue;
		}
		if (ch === ',') {
			var j = i + 1;
			while (j < m && /\s/.test(out.charAt(j))) j++;
			var nextCh = (j < m) ? out.charAt(j) : '';
			if (nextCh === '}' || nextCh === ']') {
				i++;
				continue;
			}
		}
		clean += ch;
		i++;
	}
	return clean;
}

function tryParseHujson(rawText) {
	if (!rawText || !rawText.trim())
		return { ok: true, obj: JSON.parse(JSON.stringify(DEFAULT_ACL_OBJ)), empty: true };
	try {
		var obj = JSON.parse(stripHujson(rawText));
		if (obj && typeof(obj) === 'object' && !Array.isArray(obj))
			return { ok: true, obj: obj, empty: false };
	} catch (e) {}
	return { ok: false, obj: null, empty: false };
}

function describeSrc(src) {
	if (src === '*') return _('All Connected Devices (*)');
	if (src === 'autogroup:member') return _('All Member Devices (autogroup:member)');
	if (src === 'autogroup:tagged') return _('All Tagged Devices (autogroup:tagged)');
	if (src.indexOf('tag:') === 0) return _('Tagged Devices (%s)').format(src);
	return src;
}

function describeDst(dst) {
	if (dst === '*:*') return _('All Destination Devices & Ports (*:*)');
	if (dst === 'autogroup:self:*') return _('Own Devices (All Ports)');
	if (dst.endsWith(':*')) return dst.slice(0, -2) + ' (' + _('All Ports') + ')';
	var parts = splitDstPorts(dst);
	if (parts) {
		if (parts.ports === '80,443') return parts.entity + ' (' + _('Web HTTP/HTTPS: 80, 443') + ')';
		if (parts.ports === '22') return parts.entity + ' (' + _('SSH: 22') + ')';
		if (parts.ports === '3389,5900') return parts.entity + ' (' + _('RDP/VNC: 3389, 5900') + ')';
		if (parts.ports === '445') return parts.entity + ' (' + _('SMB: 445') + ')';
	}
	return dst;
}

function validateRule(src, dst, port) {
	if (!src || !dst || !port)
		return _('Please specify source, destination and port.');
	if (src === 'autogroup:self')
		return _('Source cannot be "autogroup:self". Please use * or autogroup:member.');
	if (src === 'autogroup:admin')
		return _('Headscale does not support "autogroup:admin". Please use autogroup:member or autogroup:tagged.');
	if ((src === 'autogroup:tagged' || src.indexOf('/') !== -1 || src.indexOf('.') !== -1) && dst.indexOf('autogroup:self') === 0)
		return _('Tagged devices (autogroup:tagged) and IP subnets have no user ownership. Destination cannot be "autogroup:self".');
	if (src.indexOf('tag:') === 0 || (dst.indexOf('tag:') === 0 && dst !== 'autogroup:tagged'))
		return _('Custom tag (%s) requires tagOwners defined on the server.').format(src.indexOf('tag:') === 0 ? src : dst);
	if (port !== '*' && !/^[0-9]+(-[0-9]+)?(,[0-9]+(-[0-9]+)?)*$/.test(port))
		return _('Invalid port format. Examples: 80, 80,443, 9000-9100, or *.');
	return null;
}

function splitDstPorts(dst) {
	// Bracketed IPv6 with port: [fd7a::1]:80
	var m6 = /^(\[[^\]]+\]):([0-9*][0-9*,-]*)$/.exec(dst);
	if (m6) return { entity: m6[1], ports: m6[2] };

	// Bare IPv6 (>=2 colons without brackets) has no port suffix
	var colons = dst.split(':').length - 1;
	if (colons >= 2) return null;

	var m = /^(.*?):([0-9*][0-9*,-]*)$/.exec(dst);
	return m ? { entity: m[1], ports: m[2] } : null;
}

function combineDst(dst, port) {
	var parts = splitDstPorts(dst);
	var entity = parts ? parts.entity : dst;
	var existingPorts = parts ? parts.ports : null;
	var ports = (port !== '*') ? port : (existingPorts || '*');
	return entity + ':' + ports;
}

return view.extend({
	rawAclText: '',
	policyObj: null,
	parseError: false,
	visualModified: false,
	mode: 'visual',
	tableElement: null,
	countPill: null,
	pageNote: null,
	rawTextarea: null,
	visualContainer: null,
	rawContainer: null,
	visualBtn: null,
	rawBtn: null,
	applyBtn: null,

	load: function() {
		return Promise.all([
			callGetACL(),
			uci.load('headscale'),
			callGetStatus()
		]);
	},

	renderRulesTable: function() {
		var self = this;
		if (!self.tableElement) return;

		if (self.parseError) {
			if (self.countPill) self.countPill.textContent = '!';
			headscale_ui.setTableRows(self.tableElement, [], ACL_COLS,
				_('Policy file contains syntax errors or unsupported formatting. Switch to Raw HuJSON mode to inspect and edit safely.'));
			return;
		}

		var aclsList = (self.policyObj && Array.isArray(self.policyObj.acls)) ? self.policyObj.acls : [];
		if (self.countPill)
			self.countPill.textContent = String(aclsList.length);

		var rows = aclsList.map(function(rule, idx) {
			var srcText = (rule.src || []).join(', ');
			var dstText = (rule.dst || []).join(', ');

			var delBtn = E('button', {
				'class': 'btn cbi-button cbi-button-remove',
				'click': function() {
					self.policyObj.acls.splice(idx, 1);
					self.visualModified = true;
					self.renderRulesTable();
					self.pageNote.show(_('Rule removed locally. Click "Validate & Apply Policy" to take effect.'), 'info', 4500);
				}
			}, [ _('Delete') ]);

			return [
				{ cls: 'center', el: String(idx + 1) },
				E('div', {}, [
					E('div', { 'style': 'font-weight:600;' }, [ describeSrc(srcText) ]),
					E('div', { 'class': 'hs-sub-meta', 'style': 'font-family:var(--font-mono,monospace);' }, [ srcText ])
				]),
				E('div', {}, [
					E('div', { 'style': 'font-weight:600;' }, [ describeDst(dstText) ]),
					E('div', { 'class': 'hs-sub-meta', 'style': 'font-family:var(--font-mono,monospace);' }, [ dstText ])
				]),
				{ cls: 'center', el: E('span', { 'class': headscale_ui.tagClass('ok') }, [ (rule.action || 'accept').toUpperCase() ]) },
				{ cls: 'cbi-section-actions right', el: E('div', { 'class': 'hs-actions-wrap' }, [ delBtn ]) }
			];
		});

		headscale_ui.setTableRows(self.tableElement, rows, ACL_COLS, _('No ACL rules defined. Default is Deny All.'));
	},

	switchMode: function(nextMode) {
		var self = this;
		if (nextMode === self.mode) return;

		if (nextMode === 'raw') {
			if (self.visualModified && self.policyObj) {
				self.rawTextarea.value = JSON.stringify(self.policyObj, null, 2);
			} else {
				self.rawTextarea.value = self.rawAclText || JSON.stringify(DEFAULT_ACL_OBJ, null, 2);
			}
			self.mode = 'raw';
		} else {
			var res = tryParseHujson(self.rawTextarea.value);
			if (!res.ok) {
				self.pageNote.error(_('Cannot switch to Visual mode: invalid HuJSON syntax in editor.'), true);
				return;
			}
			self.rawAclText = self.rawTextarea.value;
			self.policyObj = res.obj;
			if (!Array.isArray(self.policyObj.acls))
				self.policyObj.acls = [];
			self.parseError = false;
			self.visualModified = false;
			self.mode = 'visual';
			self.renderRulesTable();
		}

		self.visualContainer.style.display = (self.mode === 'visual') ? '' : 'none';
		self.rawContainer.style.display = (self.mode === 'raw') ? '' : 'none';
		self.visualBtn.classList.toggle('active', self.mode === 'visual');
		self.rawBtn.classList.toggle('active', self.mode === 'raw');
	},

	applyPolicy: function() {
		var self = this;
		var content = '';
		if (self.mode === 'raw') {
			content = self.rawTextarea.value;
		} else if (self.parseError) {
			self.pageNote.error(_('Policy file could not be parsed visually. Switch to Raw HuJSON mode to edit and apply.'), true);
			return;
		} else if (!self.visualModified && self.rawAclText && self.rawAclText.trim()) {
			content = self.rawAclText;
		} else {
			content = JSON.stringify(self.policyObj || DEFAULT_ACL_OBJ, null, 2);
		}

		var check = tryParseHujson(content);
		if (!check.ok) {
			self.pageNote.error(_('Invalid HuJSON policy syntax. Please fix formatting errors before applying.'), true);
			return;
		}

		var oldLabel = self.applyBtn.textContent;
		self.applyBtn.disabled = true;
		self.applyBtn.textContent = _('Applying...');

		callSetACL(content).then(function(res) {
			if (!res || res.code !== 0)
				throw new Error((res && res.message) ? res.message : _('Policy validation failed.'));
			self.rawAclText = content;
			self.policyObj = check.obj;
			if (!Array.isArray(self.policyObj.acls))
				self.policyObj.acls = [];
			self.parseError = false;
			self.visualModified = false;
			self.renderRulesTable();
			self.pageNote.show(_('ACL policy validated and applied without restarting Headscale.'), 'ok', 4500);
		}).catch(function(err) {
			self.pageNote.error(headscale_ui.cleanError(err), true);
		}).finally(function() {
			self.applyBtn.disabled = false;
			self.applyBtn.textContent = oldLabel;
		});
	},

	render: function(data) {
		var self = this;
		var rawAcl = data[0] || {};
		var status = data[2] || {};
		if (status.enabled === undefined)
			status.enabled = (uci.get('headscale', 'server', 'enabled') === '1');
		var svc = headscale_ui.serviceState(status);

		self.rawAclText = (rawAcl && typeof(rawAcl.content) === 'string') ? rawAcl.content : '';
		var parsed = tryParseHujson(self.rawAclText);
		self.parseError = !parsed.ok;
		self.policyObj = parsed.ok ? parsed.obj : null;
		if (self.policyObj && !Array.isArray(self.policyObj.acls))
			self.policyObj.acls = [];
		self.visualModified = false;
		self.mode = self.parseError ? 'raw' : 'visual';

		self.pageNote = headscale_ui.createNote(
			self.parseError ? _('Existing ACL file could not be parsed cleanly; opened in Raw HuJSON mode to preserve your rules.') : '',
			self.parseError ? 'warn' : ''
		);

		var tableHead = headscale_ui.panelHead(_('Access Control Rules'), 0, 'hs_acl_count');
		self.countPill = tableHead.querySelector('.hs-count-pill');

		self.tableElement = E('table', { 'class': 'table' }, [
			E('tr', { 'class': 'tr cbi-section-table-titles' }, [
				E('th', { 'class': 'th center', 'style': 'width:60px;' }, [ _('ID') ]),
				E('th', { 'class': 'th', 'style': 'width:28%;' }, [ _('Source Device (Who)') ]),
				E('th', { 'class': 'th', 'style': 'width:36%;' }, [ _('Destination Device & Port (What)') ]),
				E('th', { 'class': 'th center', 'style': 'width:110px;' }, [ _('Policy') ]),
				E('th', { 'class': 'th right nowrap cbi-section-actions' }, [ _('Actions') ])
			])
		]);

		self.renderRulesTable();

		var srcSelect = E('select', { 'class': 'cbi-input-select', 'style': 'width:320px;max-width:100%;' }, [
			E('option', { 'value': 'autogroup:member' }, [ _('All Member Devices (autogroup:member)') ]),
			E('option', { 'value': '*' }, [ _('All Connected Devices (*)') ]),
			E('option', { 'value': 'autogroup:tagged' }, [ _('All Tagged Devices (autogroup:tagged)') ]),
			E('option', { 'value': 'custom' }, [ _('-- Custom IP / CIDR Subnet --') ])
		]);
		var srcCustomInput = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'placeholder': '192.168.1.0/24, 10.0.0.1',
			'style': 'width:240px;max-width:100%;display:none;'
		});

		var dstSelect = E('select', { 'class': 'cbi-input-select', 'style': 'width:320px;max-width:100%;' }, [
			E('option', { 'value': 'autogroup:self' }, [ _('Own Devices (autogroup:self)') ]),
			E('option', { 'value': '*' }, [ _('All Destination Devices (*)') ]),
			E('option', { 'value': '192.168.1.0/24' }, [ '192.168.1.0/24' ]),
			E('option', { 'value': 'custom' }, [ _('-- Custom IP / CIDR Subnet --') ])
		]);
		var dstCustomInput = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'placeholder': '10.0.0.0/8, 192.168.2.1',
			'style': 'width:240px;max-width:100%;display:none;'
		});

		var portSelect = E('select', { 'class': 'cbi-input-select', 'style': 'width:320px;max-width:100%;' }, [
			E('option', { 'value': '*' }, [ _('All Ports (*)') ]),
			E('option', { 'value': '80,443' }, [ _('Web Services (HTTP/HTTPS: 80, 443)') ]),
			E('option', { 'value': '22' }, [ _('SSH Terminal (22)') ]),
			E('option', { 'value': '3389,5900' }, [ _('Remote Desktop (RDP/VNC: 3389, 5900)') ]),
			E('option', { 'value': '445' }, [ _('Windows File Sharing (SMB: 445)') ]),
			E('option', { 'value': 'custom' }, [ _('-- Custom Port Number --') ])
		]);
		var portCustomInput = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'placeholder': '8188, 9000-9100',
			'style': 'width:200px;max-width:100%;display:none;'
		});

		var clearHint = function() { self.pageNote.clear(); };

		var updateSelectCompat = function() {
			var srcVal = (srcSelect.value === 'custom') ? srcCustomInput.value.trim() : srcSelect.value;
			var dstOptSelf = dstSelect.querySelector('option[value="autogroup:self"]');
			var isTaggedOrIp = (srcVal === 'autogroup:tagged' || srcVal.indexOf('/') !== -1 || srcVal.indexOf('.') !== -1);
			if (isTaggedOrIp) {
				if (dstOptSelf) {
					dstOptSelf.disabled = true;
					dstOptSelf.text = _('Own Devices (autogroup:self) - [Tagged devices have no user, unavailable]');
				}
				if (dstSelect.value === 'autogroup:self')
					dstSelect.value = '*';
			} else {
				if (dstOptSelf) {
					dstOptSelf.disabled = false;
					dstOptSelf.text = _('Own Devices (autogroup:self)');
				}
			}
		};

		srcSelect.addEventListener('change', function() {
			srcCustomInput.style.display = (srcSelect.value === 'custom') ? 'inline-block' : 'none';
			updateSelectCompat();
			clearHint();
		});
		srcCustomInput.addEventListener('input', function() {
			updateSelectCompat();
			clearHint();
		});
		dstSelect.addEventListener('change', function() {
			dstCustomInput.style.display = (dstSelect.value === 'custom') ? 'inline-block' : 'none';
			clearHint();
		});
		dstCustomInput.addEventListener('input', clearHint);
		portSelect.addEventListener('change', function() {
			portCustomInput.style.display = (portSelect.value === 'custom') ? 'inline-block' : 'none';
			clearHint();
		});
		portCustomInput.addEventListener('input', clearHint);

		var addRuleBtn = E('button', {
			'class': 'btn cbi-button cbi-button-action',
			'click': function() {
				if (self.parseError || !self.policyObj) {
					self.pageNote.error(_('Switch to Raw HuJSON mode to fix syntax before adding visual rules.'), true);
					return;
				}
				var srcFinal = (srcSelect.value === 'custom') ? srcCustomInput.value.trim() : srcSelect.value;
				var dstFinal = (dstSelect.value === 'custom') ? dstCustomInput.value.trim() : dstSelect.value;
				var portFinal = (portSelect.value === 'custom') ? portCustomInput.value.trim() : portSelect.value;

				var err = validateRule(srcFinal, dstFinal, portFinal);
				if (err) {
					self.pageNote.error(err, true);
					return;
				}

				var combinedDst = combineDst(dstFinal, portFinal);
				var dstCheck = splitDstPorts(combinedDst);
				if (!dstCheck || !dstCheck.entity || !/^(\*|[0-9]+(-[0-9]+)?(,[0-9]+(-[0-9]+)?)*)$/.test(dstCheck.ports)) {
					self.pageNote.error(_('Destination must end with a port section, e.g. "%s".').format(dstFinal + ':*'), true);
					return;
				}

				var existingRules = self.policyObj.acls || [];
				for (var i = 0; i < existingRules.length; i++) {
					var r = existingRules[i];
					if ((r.src || []).join(',') === srcFinal && (r.dst || []).join(',') === combinedDst) {
						self.pageNote.error(_('This rule already exists (Rule #%d). Cannot add duplicate.').format(i + 1), true);
						return;
					}
				}

				clearHint();
				self.policyObj.acls.push({
					"action": "accept",
					"src": [ srcFinal ],
					"dst": [ combinedDst ]
				});
				self.visualModified = true;
				self.renderRulesTable();
				self.pageNote.show(_('Rule added locally. Click "Validate & Apply Policy" to activate.'), 'info', 4500);
			}
		}, [ _('Add Rule') ]);

		self.visualBtn = E('button', {
			'type': 'button',
			'class': 'hs-seg-btn' + (self.mode === 'visual' ? ' active' : ''),
			'click': function() { self.switchMode('visual'); }
		}, [ _('Visual Rules') ]);

		self.rawBtn = E('button', {
			'type': 'button',
			'class': 'hs-seg-btn' + (self.mode === 'raw' ? ' active' : ''),
			'click': function() { self.switchMode('raw'); }
		}, [ _('Raw HuJSON') ]);

		self.applyBtn = E('button', {
			'class': 'btn cbi-button cbi-button-apply',
			'click': function() { self.applyPolicy(); }
		}, [ _('Validate & Apply Policy') ]);

		self.visualContainer = E('div', { 'style': self.mode === 'visual' ? '' : 'display:none;' }, [
			E('div', { 'class': 'hs-sub-block' }, [
				tableHead,
				E('div', { 'class': 'hs-panel-body' }, [ self.tableElement ])
			]),
			E('div', { 'class': 'hs-sub-block' }, [
				headscale_ui.panelHead(_('Add New Access Rule')),
				E('div', { 'class': 'hs-form-card' }, [
					E('div', { 'class': 'hs-form-row' }, [
						E('span', { 'class': 'hs-form-label' }, [ _('1. Source Device (Initiator)') ]),
						E('div', { 'class': 'hs-form-field' }, [ srcSelect, srcCustomInput ])
					]),
					E('div', { 'class': 'hs-form-row' }, [
						E('span', { 'class': 'hs-form-label' }, [ _('2. Destination Device / Subnet') ]),
						E('div', { 'class': 'hs-form-field' }, [ dstSelect, dstCustomInput ])
					]),
					E('div', { 'class': 'hs-form-row' }, [
						E('span', { 'class': 'hs-form-label' }, [ _('3. Allowed Services & Ports') ]),
						E('div', { 'class': 'hs-form-field' }, [ portSelect, portCustomInput ])
					]),
					E('div', { 'class': 'hs-form-row' }, [
						E('span', { 'class': 'hs-form-label' }, [ '' ]),
						E('div', { 'class': 'hs-form-field' }, [ addRuleBtn ])
					])
				])
			])
		]);

		self.rawTextarea = E('textarea', {
			'class': 'hs-raw-textarea',
			'spellcheck': 'false'
		}, [ self.rawAclText || JSON.stringify(DEFAULT_ACL_OBJ, null, 2) ]);

		self.rawContainer = E('div', { 'style': self.mode === 'raw' ? '' : 'display:none;' }, [
			headscale_ui.panelHead(_('Raw HuJSON Policy Editor')),
			self.rawTextarea
		]);

		return E('div', { 'id': 'cbi-headscale', 'class': 'cbi-map hs-view hs-view-dashboard' }, [
			headscale_ui.styleEl(),
			E('h2', { 'class': 'hs-page-title' }, [
				_('Headscale - Access Control Policy (ACL)'),
				E('span', { 'class': headscale_ui.dotClass(svc.tone) }, [ svc.text ])
			]),
			E('div', { 'class': 'cbi-map-descr' }, [
				_('Manage inter-device connectivity permissions and network access control policies.')
			]),
			E('div', { 'class': 'hs-panel' }, [
				E('div', { 'class': 'hs-header-bar' }, [
					E('div', { 'class': 'hs-seg-switch' }, [ self.visualBtn, self.rawBtn ]),
					E('div', { 'class': 'hs-toolbar' }, [ self.applyBtn ])
				]),
				self.visualContainer,
				self.rawContainer,
				self.pageNote.el
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
