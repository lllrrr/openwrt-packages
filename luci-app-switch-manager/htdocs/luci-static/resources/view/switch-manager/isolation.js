'use strict';

'require view';
'require switch-manager.js.api as api';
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

function cloneState(device) {
	var out = {};

	(device && device.ports ? device.ports : []).forEach(function(port) {
		out[port.name] = {
			isolated: port.isolated === true,
			supported: port.supported === true,
			attached: port.attached === true
		};
	});

	return out;
}

function stateKey(ports) {
	return JSON.stringify(Object.keys(ports).sort().map(function(name) {
		return { name: name, isolated: ports[name].isolated === true };
	}));
}

function errorView() {
	return E('div', { 'class': 'sm-app' }, [
		E('div', { 'class': 'sm-header' }, [
			E('div', {}, [
				E('h2', { 'class': 'sm-title' }, _('Port Isolation'))
			])
		]),
		E('div', { 'class': 'sm-error' }, [
			E('strong', {}, _('Backend unavailable')),
			E('p', {}, _('Unable to load isolation information.')),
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
			api.isolation('').catch(function() { return null; }),
			api.ports().catch(function() { return null; }),
			api.capabilities().catch(function() { return null; })
		]).then(function(results) {
			return {
				status: results[0],
				isolation: results[1],
				ports: results[2],
				capabilities: results[3]
			};
		});
	},

	render: function(data) {
		var status = data.status && data.status.status === 'ok' ? data.status.data : null;

		if (!status)
			return errorView();

		var devices = data.isolation && data.isolation.status === 'ok'
			? (data.isolation.data.devices || []) : [];

		var portLabels = {};

		(data.ports && data.ports.status === 'ok' ? data.ports.data.ports : []).forEach(function(port) {
			portLabels[port.name] = port.label && port.label !== port.name ? port.label : port.name;
		});

		var children = [
			E('div', { 'class': 'sm-header' }, [
				E('div', {}, [
					E('h2', { 'class': 'sm-title' }, _('Port Isolation'))
				]),
				E('div', { 'class': 'sm-header-actions' }, [
					E('button', {
						'class': 'btn cbi-button',
						'type': 'button',
						'click': function() { window.location.reload(); }
					}, _('Refresh'))
				])
			])
		];

		if (status.pending)
			children.push(pending.banner(status.pending));

		children.push(E('div', { 'class': 'sm-notice' }, [
			E('strong', {}, _('Linux bridge isolation')),
			E('p', {}, _('Isolated ports can reach the bridge uplink but cannot exchange traffic with each other. Isolation is applied by the Linux bridge; the switch driver may accelerate it, but this application does not claim a hardware offload.'))
		]));

		if (!devices.length) {
			children.push(E('div', { 'class': 'sm-empty' }, [
				E('div', { 'class': 'sm-empty-title' }, _('No bridges configured')),
				E('div', { 'class': 'sm-muted' }, _('Create a bridge to manage port isolation.'))
			]));

			return E('div', { 'class': 'sm-app' }, children);
		}

		var initial = devices[0];

		for (var i = 0; i < devices.length; i++) {
			if (devices[i].management !== true) {
				initial = devices[i];
				break;
			}
		}

		var state = {
			device: initial.device,
			ports: cloneState(initial),
			originalKey: stateKey(cloneState(initial))
		};

		function current() {
			for (var j = 0; j < devices.length; j++)
				if (devices[j].device === state.device)
					return devices[j];

			return null;
		}

		var managementNotice = E('div', { 'class': 'sm-notice sm-notice-warning' }, [
			E('strong', {}, _('Management bridge')),
			E('p', {}, _('This bridge carries the management interface. Isolation changes may interrupt this session and will roll back automatically if they are not confirmed.'))
		]);

		var unsupportedNotice = E('div', { 'class': 'sm-notice sm-notice-warning' }, [
			E('strong', {}, _('Port isolation is not available')),
			E('p', {}, _('The Linux bridge did not report an isolation attribute for the ports of this bridge. No controls are offered.'))
		]);

		function updateNotices() {
			var device = current();

			managementNotice.style.display = device && device.management === true ? '' : 'none';
			unsupportedNotice.style.display = device && device.supported !== true ? '' : 'none';
		}

		var bridgeSelect = E('select', {
			'id': 'sm-isolation-bridge',
			'class': 'sm-select',
			'change': function() {
				state.device = bridgeSelect.value;
				state.ports = cloneState(current());
				state.originalKey = stateKey(cloneState(current()));
				updateNotices();
				paint();
			}
		}, devices.map(function(device) {
			return E('option', {
				'value': device.device,
				'selected': device.device === state.device ? '' : null
			}, device.device);
		}));

		var rowsWrap = E('div', { 'class': 'sm-isolation-list' }, '');
		var dirtyNode = E('span', { 'class': 'sm-muted sm-dirty' }, '');

		var discardButton = E('button', {
			'class': 'btn cbi-button cbi-button-reset',
			'type': 'button',
			'click': function() {
				state.ports = cloneState(current());
				paint();
			}
		}, _('Discard changes'));

		var applyButton = E('button', {
			'class': 'btn cbi-button cbi-button-action',
			'type': 'button',
			'click': function() { applyChanges(); }
		}, _('Apply changes'));

		function isDirty() {
			return stateKey(state.ports) !== state.originalKey;
		}

		function paint() {
			while (rowsWrap.firstChild)
				rowsWrap.removeChild(rowsWrap.firstChild);

			var device = current();
			var ports = device ? (device.ports || []) : [];

			if (!ports.length) {
				rowsWrap.appendChild(E('div', { 'class': 'sm-muted' }, _('No bridge ports detected.')));
			}
			else {
				ports.forEach(function(port) {
					var entry = state.ports[port.name] || { isolated: false, supported: false };

					var box = E('input', {
						'type': 'checkbox',
						'checked': entry.isolated ? '' : null,
						'disabled': device.supported === true && entry.supported ? null : '',
						'change': function() {
							state.ports[port.name].isolated = box.checked;
							paint();
						}
					});

					rowsWrap.appendChild(E('label', { 'class': 'sm-isolation-row' }, [
						box,
						E('span', { 'class': 'sm-isolation-name' }, [
							E('strong', {}, portLabels[port.name] || port.name),
							E('span', { 'class': 'sm-muted' }, ' · ' + port.name)
						]),
						badge(entry.isolated ? _('Isolated') : _('Not isolated'),
							entry.isolated ? 'ok' : 'muted'),
						entry.supported ? '' : badge(_('Unavailable'), 'warn')
					]));
				});
			}

			var dirty = isDirty();

			dirtyNode.textContent = dirty ? _('Unsaved changes') : '';
			discardButton.disabled = !dirty;
			applyButton.disabled = !dirty || !device || device.supported !== true;
		}

		function applyChanges() {
			var device = current();

			if (!device)
				return;

			var members = Object.keys(state.ports).sort().map(function(name) {
				return { name: name, isolated: state.ports[name].isolated === true };
			});

			var errorNode = E('div', { 'class': 'sm-dialog-error', 'style': 'display: none' }, '');
			var cancelButton = E('button', {
				'class': 'btn cbi-button cbi-button-reset',
				'type': 'button',
				'click': function() { handle.close(); }
			}, _('Cancel'));
			var confirmButton = E('button', {
				'class': 'btn cbi-button cbi-button-action',
				'type': 'button',
				'click': function() {
					flow.apply({
						action: 'isolation.sync',
						name: state.device,
						ports: [],
						vlan_filtering: false,
						stp: false,
						device: state.device,
						members: JSON.stringify(members)
					}, function() { handle.close(); }, errorNode, [ confirmButton, cancelButton ]);
				}
			}, _('Apply changes'));

			var handle = dialog.open({
				title: _('Apply isolation changes?'),
				body: [
					E('p', {}, _('The port isolation settings of %s will be replaced.').format(state.device)),
					device.management === true ? E('p', { 'class': 'sm-dialog-warning' },
						_('This bridge carries the management interface. The change may disconnect this session and will roll back automatically if it is not confirmed.')) : '',
					errorNode
				],
				actions: [ cancelButton, confirmButton ]
			});
		}

		children.push(managementNotice);
		children.push(unsupportedNotice);
		children.push(E('div', { 'class': 'sm-card sm-isolation-panel' }, [
			E('div', { 'class': 'sm-card-head sm-matrix-head' }, [
				E('strong', {}, _('Port isolation')),
				E('div', { 'class': 'sm-field-inline' }, [
					E('label', { 'for': 'sm-isolation-bridge' }, _('Bridge')),
					bridgeSelect
				])
			]),
			rowsWrap,
			E('div', { 'class': 'sm-matrix-actions' }, [
				dirtyNode,
				discardButton,
				applyButton
			])
		]));

		updateNotices();
		paint();

		return E('div', { 'class': 'sm-app' }, children);
	}
});
