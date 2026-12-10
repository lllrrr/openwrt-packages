'use strict';

'require view';
'require switch-manager.js.api as api';
'require switch-manager.js.helpers as helpers';
'require switch-manager.js.capabilities as capabilities';
'require switch-manager.js.dialog as dialog';
'require switch-manager.js.pending as pending';
'require switch-manager.js.flow as flow';

function loadStyles() {
	[ 'common.css', 'responsive.css' ].forEach(function(name) {
		var href = L.resource('switch-manager/css/' + name);

		if (!document.querySelector('link[href="' + href + '"]')) {
			document.head.appendChild(E('link', {
				rel: 'stylesheet',
				type: 'text/css',
				href: href
			}));
		}
	});
}

function badge(text, tone) {
	return E('span', { 'class': 'sm-badge' + (tone ? ' sm-badge-' + tone : '') }, text);
}

function enabledLabel(value) {
	return value ? _('Enabled') : _('Disabled');
}

function stpProtocolLabel(stp) {
	if (!stp || !stp.enabled)
		return _('Disabled');

	return stp.protocol === 'rstp' ? _('RSTP (802.1w)') : _('STP (802.1D)');
}

// RSTP is only selectable when the backend positively reports the ustp
// helper. A missing capability response is treated as "not supported" so an
// unverified control is never presented as working.
function rstpSupported(capData, bridge) {
	if (!capData)
		return false;

	if (bridge && capData.bridges && capData.bridges[bridge.name] &&
	    capData.bridges[bridge.name].rstp)
		return capData.bridges[bridge.name].rstp.state === 'supported';

	return !!(capData.global && capData.global.rstp &&
		capData.global.rstp.state === 'supported');
}

function bridgeCandidates(devicesReply, portsReply, bridge) {
	var out = [];
	var seen = {};
	var owner = bridge ? bridge.name : null;

	function add(name, label) {
		if (name == null || seen[name])
			return;

		seen[name] = true;
		out.push({ name: name, label: label || name });
	}

	(portsReply && portsReply.status === 'ok' ? portsReply.data.ports : []).forEach(function(port) {
		add(port.name, port.label);
	});

	var interfaces = devicesReply && devicesReply.status === 'ok'
		? (devicesReply.data.otherInterfaces || []) : [];

	interfaces.forEach(function(entry) {
		if (entry.kind === 'loopback' || entry.kind === 'bridge')
			return;

		if (entry.master && entry.master !== owner)
			return;

		add(entry.name, null);
	});

	return out;
}

function bridgeCard(bridge, portList, reload, advancedDefaults, rstpAvailable) {
	var children = [
		E('div', { 'class': 'sm-card-head' }, [
			E('strong', {}, bridge.name),
			bridge.management
				? badge(_('Management bridge'), 'muted')
				: badge(bridge.up ? _('Connected') : _('Disconnected'), bridge.up ? 'ok' : 'muted')
		]),
		E('div', { 'class': 'sm-badges' }, [
			badge(_('VLAN filtering') + ': ' + enabledLabel(bridge.vlanFiltering),
				bridge.vlanFiltering ? 'ok' : 'muted'),
			badge(_('Spanning tree') + ': ' + stpProtocolLabel(bridge.stp),
				bridge.stp && bridge.stp.enabled ? 'ok' : 'muted'),
			badge(_('IGMP snooping') + ': ' + enabledLabel(bridge.igmpSnooping),
				bridge.igmpSnooping ? 'ok' : 'muted')
		])
	];

	if (bridge.ports && bridge.ports.length) {
		children.push(E('div', { 'class': 'sm-subhead' }, _('Bridge members')));
		children.push(E('div', { 'class': 'sm-chips' }, bridge.ports.map(function(name) {
			return E('span', { 'class': 'sm-chip' }, name);
		})));
	}
	else {
		children.push(E('div', { 'class': 'sm-muted' }, _('No bridge members')));
	}

	if (!bridge.management) {
		children.push(E('div', { 'class': 'sm-card-actions sm-bridge-actions' }, [
			E('button', {
				'class': 'btn cbi-button',
				'type': 'button',
				'click': function() { openEditor(bridge, portList, reload, advancedDefaults, rstpAvailable); }
			}, _('Edit')),
			E('button', {
				'class': 'btn cbi-button cbi-button-negative',
				'type': 'button',
				'click': function() { openDelete(bridge); }
			}, _('Delete'))
		]));
	}

	return E('div', { 'class': 'sm-card sm-bridge' }, children);
}

function openEditor(bridge, portList, reload, advancedDefaults, rstpAvailable) {
	var isCreate = !bridge;
	var selected = {};
	var defaults = advancedDefaults || {
		priority: 32768,
		forward_delay: 8,
		hello_time: 1,
		max_age: 10,
		ageing_time: 300,
		robustness: 2,
		query_interval: 12500
	};
	var currentAdvanced = (bridge && bridge.advanced) || defaults;

	(bridge && bridge.ports ? bridge.ports : []).forEach(function(name) {
		selected[name] = true;
	});

	var nameInput = E('input', {
		'type': 'text',
		'value': bridge ? bridge.name : '',
		'placeholder': 'br-',
		'maxlength': '16',
		'autocomplete': 'off',
		'spellcheck': 'false',
		'disabled': isCreate ? null : ''
	});

	var checks = portList.map(function(port) {
		var box = E('input', {
			'type': 'checkbox',
			'value': port.name,
			'checked': selected[port.name] ? '' : null
		});

		return E('label', { 'class': 'sm-check' }, [
			box,
			E('span', {}, port.label + ' · ' + port.name)
		]);
	});

	var vlanBox = E('input', {
		'type': 'checkbox',
		'checked': bridge && bridge.vlanFiltering ? '' : null
	});

	// One control for the whole spanning tree state: the kernel bridge runs
	// STP on its own, while RSTP requires the ustp daemon. Keeping "Off" in
	// the same selector avoids a checkbox plus a second protocol control.
	var stpMode = 'off';

	if (bridge && bridge.stp && bridge.stp.enabled)
		stpMode = bridge.stp.protocol === 'rstp' ? 'rstp' : 'stp';

	var stpSelect = E('select', { 'id': 'sm-stp-proto', 'class': 'sm-select sm-stp-proto' }, [
		E('option', { 'value': 'off', 'selected': stpMode === 'off' ? '' : null }, _('Off')),
		E('option', { 'value': 'stp', 'selected': stpMode === 'stp' ? '' : null }, _('STP (802.1D)')),
		E('option', {
			'value': 'rstp',
			'selected': stpMode === 'rstp' ? '' : null,
			// A bridge still running RSTP stays visible, but the option is
			// disabled (and submit refuses it) once the helper is gone, so
			// an unavailable protocol is never presented as selectable.
			'disabled': rstpAvailable ? null : ''
		}, _('RSTP (802.1w)'))
	]);

	var stpNote = E('div', { 'class': 'sm-muted' },
		rstpAvailable
			? _('RSTP runs in the ustp daemon and does not use the bridge priority.')
			: _('RSTP is unavailable because the ustp package is not installed.'));

	var igmpBox = E('input', {
		'type': 'checkbox',
		'checked': bridge && bridge.igmpSnooping ? '' : null,
		'disabled': bridge && bridge.igmpSnooping === null ? '' : null
	});

	var advancedFields = [
		{ key: 'priority', label: _('Bridge priority'), min: 0, max: 65535 },
		{ key: 'forward_delay', label: _('Forward delay (s)'), min: 2, max: 30 },
		{ key: 'hello_time', label: _('Hello time (s)'), min: 1, max: 10 },
		{ key: 'max_age', label: _('Max age (s)'), min: 6, max: 40 },
		{ key: 'ageing_time', label: _('MAC ageing time (s)'), min: 0, max: 86400 },
		{ key: 'robustness', label: _('IGMP robustness'), min: 1, max: 10 },
		{ key: 'query_interval', label: _('IGMP query interval (1/100 s)'), min: 100, max: 8640000 }
	].map(function(field) {
		var value = currentAdvanced[field.key];

		field.input = E('input', {
			'type': 'number',
			'min': String(field.min),
			'max': String(field.max),
			'step': '1',
			'inputmode': 'numeric',
			'value': String(value != null ? value : defaults[field.key])
		});

		return field;
	});

	var priorityField = null;

	advancedFields.forEach(function(field) {
		if (field.key === 'priority')
			priorityField = field;
	});

	// ustp ignores the bridge priority (its stp_init handler does not apply
	// it), so offering an editable value under RSTP would be misleading.
	function syncPriority() {
		if (priorityField)
			priorityField.input.disabled = String(stpSelect.value) === 'rstp';
	}

	stpSelect.addEventListener('change', syncPriority);
	syncPriority();

	var errorNode = E('div', { 'class': 'sm-dialog-error', 'style': 'display: none' }, '');
	var applyButton = E('button', {
		'class': 'btn cbi-button cbi-button-action',
		'type': 'button'
	}, _('Apply changes'));
	var cancelButton = E('button', {
		'class': 'btn cbi-button cbi-button-reset',
		'type': 'button'
	}, _('Cancel'));
	var handle;

	var body = [
		E('div', { 'class': 'sm-field' }, [
			E('label', {}, _('Bridge name')),
			nameInput
		]),
		E('div', { 'class': 'sm-field' }, [
			E('div', { 'class': 'sm-field-label' }, _('Ports')),
			checks.length ? E('div', { 'class': 'sm-checks' }, checks)
				: E('div', { 'class': 'sm-muted' }, _('No physical ports detected'))
		]),
		E('div', { 'class': 'sm-field' }, [
			E('label', { 'class': 'sm-check' }, [ vlanBox, E('span', {}, _('VLAN filtering')) ]),
			E('label', { 'class': 'sm-check' }, [ igmpBox, E('span', {}, _('IGMP snooping')) ])
		]),
		E('div', { 'class': 'sm-field' }, [
			E('label', { 'for': 'sm-stp-proto' }, _('Spanning tree')),
			stpSelect,
			stpNote
		]),
		E('div', { 'class': 'sm-field' }, [
			E('div', { 'class': 'sm-field-label' }, _('Advanced')),
			E('div', { 'class': 'sm-adv-grid' }, advancedFields.map(function(field) {
				return E('label', { 'class': 'sm-adv-field' }, [
					E('span', {}, field.label),
					field.input
				]);
			})),
			E('div', { 'class': 'sm-muted' }, _('STP timers and IGMP parameters are applied by netifd together with the other bridge options. When editing, a value left unchanged is not rewritten.'))
		]),
		errorNode
	];

	function submit() {
		var name = String(nameInput.value || '').trim();

		var ports = checks.filter(function(label) {
			return label.querySelector('input').checked;
		}).map(function(label) {
			return label.querySelector('input').value;
		});

		if (!name) {
			errorNode.textContent = _('Bridge name is required.');
			errorNode.style.display = '';
			return;
		}

		if (!ports.length) {
			errorNode.textContent = _('Select at least one port.');
			errorNode.style.display = '';
			return;
		}

		var advanced = {};
		var invalid = null;
		var mode = String(stpSelect.value || 'off');

		advancedFields.forEach(function(field) {
			// Priority has no effect under RSTP; leaving it out keeps the
			// existing value untouched in UCI.
			if (mode === 'rstp' && field.key === 'priority')
				return;

			var text = String(field.input.value || '').trim();

			if (!/^[0-9]+$/.test(text)) {
				invalid = field.label;
				return;
			}

			var value = parseInt(text, 10);

			if (value < field.min || value > field.max) {
				invalid = field.label;
				return;
			}

			advanced[field.key] = value;
		});

		if (invalid) {
			errorNode.textContent = _('Invalid value for %s.').format(invalid);
			errorNode.style.display = '';
			return;
		}

		if (mode === 'rstp' && !rstpAvailable) {
			errorNode.textContent = _('RSTP is unavailable because the ustp package is not installed.');
			errorNode.style.display = '';
			return;
		}

		flow.apply({
			action: isCreate ? 'bridge.create' : 'bridge.update',
			name: name,
			ports: ports,
			vlan_filtering: vlanBox.checked,
			stp: mode !== 'off',
			stp_proto: mode === 'off' ? '' : mode,
			igmp_snooping: igmpBox.checked,
			advanced: advanced
		}, function() { handle.close(); }, errorNode, [ applyButton, cancelButton ]);
	}

	applyButton.addEventListener('click', submit);
	cancelButton.addEventListener('click', function() { handle.close(); });

	handle = dialog.open({
		title: isCreate ? _('Add bridge') : _('Edit bridge'),
		body: body,
		actions: [ cancelButton, applyButton ]
	});
}

function openDelete(bridge) {
	var errorNode = E('div', { 'class': 'sm-dialog-error', 'style': 'display: none' }, '');
	var deleteButton = E('button', {
		'class': 'btn cbi-button cbi-button-negative',
		'type': 'button'
	}, _('Delete'));
	var cancelButton = E('button', {
		'class': 'btn cbi-button cbi-button-reset',
		'type': 'button'
	}, _('Cancel'));
	var handle;

	function submit() {
		flow.apply({
			action: 'bridge.delete',
			name: bridge.name,
			ports: [],
			vlan_filtering: false,
			stp: false
		}, function() { handle.close(); }, errorNode, [ deleteButton, cancelButton ]);
	}

	deleteButton.addEventListener('click', submit);
	cancelButton.addEventListener('click', function() { handle.close(); });

	handle = dialog.open({
		title: _('Delete bridge %s?').format(bridge.name),
		body: [
			E('p', { 'class': 'sm-muted' }, _('The bridge will be removed and its ports released.')),
			errorNode
		],
		actions: [ cancelButton, deleteButton ]
	});
}

function errorView() {
	return E('div', { 'class': 'sm-app' }, [
		E('div', { 'class': 'sm-header' }, [
			E('div', {}, [
				E('h2', { 'class': 'sm-title' }, _('Bridge Management'))
			])
		]),
		E('div', { 'class': 'sm-error' }, [
			E('strong', {}, _('Backend unavailable')),
			E('p', {}, _('Unable to load bridge information.')),
			E('button', {
				'class': 'btn cbi-button cbi-button-action',
				'click': function() { window.location.reload(); }
			}, _('Retry'))
		])
	]);
}

return view.extend({
	load: function() {
		loadStyles();

		return Promise.all([
			api.status().catch(function() { return null; }),
			api.bridges().catch(function() { return null; }),
			api.ports().catch(function() { return null; }),
			api.devices().catch(function() { return null; }),
			api.capabilities().catch(function() { return null; })
		]).then(function(results) {
			return {
				status: results[0],
				bridges: results[1],
				ports: results[2],
				devices: results[3],
				capabilities: results[4]
			};
		});
	},

	render: function(data) {
		var status = data.status && data.status.status === 'ok' ? data.status.data : null;

		if (!status)
			return errorView();

		var bridgeData = data.bridges && data.bridges.status === 'ok' ? data.bridges.data : null;
		var bridgeList = bridgeData ? bridgeData.bridges : [];
		var advancedDefaults = bridgeData ? bridgeData.advancedDefaults : null;
		var capData = data.capabilities && data.capabilities.status === 'ok' ? data.capabilities.data : null;
		var children = [];
		var reload = function() { window.location.reload(); };
		var createPorts = bridgeCandidates(data.devices, data.ports, null);

		children.push(E('div', { 'class': 'sm-header' }, [
			E('div', {}, [
				E('h2', { 'class': 'sm-title' }, _('Bridge Management'))
			]),
			E('div', { 'class': 'sm-header-actions' }, [
				E('button', {
					'class': 'btn cbi-button',
					'type': 'button',
					'click': reload
				}, _('Refresh')),
				E('button', {
					'class': 'btn cbi-button cbi-button-action',
					'type': 'button',
					'click': function() { openEditor(null, createPorts, reload, advancedDefaults, rstpSupported(capData, null)); }
				}, _('Add bridge'))
			])
		]));

		if (status.pending)
			children.push(pending.banner(status.pending));

		if (capabilities.known(capData, status) && !capabilities.hasSwitch(capData, status)) {
			children.push(E('div', { 'class': 'sm-notice' }, [
				E('strong', {}, _('No switch detected')),
				E('p', {}, _('No switch management provider was detected. Ethernet interfaces and bridges can still be inspected, but switch-specific features are unavailable.'))
			]));
		}

		if (bridgeList.length)
			children.push(E('div', { 'class': 'sm-grid' }, bridgeList.map(function(bridge) {
				return bridgeCard(bridge, bridgeCandidates(data.devices, data.ports, bridge), reload, advancedDefaults, rstpSupported(capData, bridge));
			})));
		else
			children.push(E('div', { 'class': 'sm-empty' }, [
				E('div', { 'class': 'sm-empty-title' }, _('No bridges configured')),
				E('div', { 'class': 'sm-muted' }, _('Create a bridge to group ports and manage VLANs.'))
			]));

		return E('div', { 'class': 'sm-app' }, children);
	}
});
