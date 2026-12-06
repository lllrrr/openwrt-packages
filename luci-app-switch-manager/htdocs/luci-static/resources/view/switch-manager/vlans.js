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

function cloneRows(vlans) {
	return (vlans || []).map(function(entry) {
		var ports = {};

		Object.keys(entry.ports || {}).forEach(function(name) {
			var member = entry.ports[name];

			ports[name] = {
				tagged: member.tagged === true,
				pvid: member.pvid === true
			};
		});

		return { vlan: entry.vlan, ports: ports };
	}).sort(function(a, b) { return a.vlan - b.vlan; });
}

function rowsKey(rows) {
	return JSON.stringify(rows.map(function(row) {
		return {
			vlan: row.vlan,
			ports: Object.keys(row.ports).sort().map(function(name) {
				return { name: name, tagged: row.ports[name].tagged, pvid: row.ports[name].pvid };
			})
		};
	}).sort(function(a, b) { return a.vlan - b.vlan; }));
}

function cellState(row, port) {
	var member = row.ports[port];

	if (!member)
		return 'excluded';

	return member.tagged ? 'tagged' : 'untagged';
}

function stateLabel(state) {
	if (state === 'tagged')
		return _('Tagged');

	if (state === 'untagged')
		return _('Untagged');

	return _('Excluded');
}

function errorView() {
	return E('div', { 'class': 'sm-app' }, [
		E('div', { 'class': 'sm-header' }, [
			E('div', {}, [
				E('h2', { 'class': 'sm-title' }, _('VLAN Management'))
			])
		]),
		E('div', { 'class': 'sm-error' }, [
			E('strong', {}, _('Backend unavailable')),
			E('p', {}, _('Unable to load VLAN information.')),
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
			api.vlans('').catch(function() { return null; }),
			api.ports().catch(function() { return null; }),
			api.capabilities().catch(function() { return null; })
		]).then(function(results) {
			return {
				status: results[0],
				bridges: results[1],
				vlans: results[2],
				ports: results[3],
				capabilities: results[4]
			};
		});
	},

	render: function(data) {
		var status = data.status && data.status.status === 'ok' ? data.status.data : null;

		if (!status)
			return errorView();

		var bridgeList = data.bridges && data.bridges.status === 'ok' ? data.bridges.data.bridges : [];
		var devices = data.vlans && data.vlans.status === 'ok' ? data.vlans.data.devices : [];

		var management = {};

		bridgeList.forEach(function(bridge) {
			management[bridge.name] = bridge.management === true;
		});

		var portLabels = {};

		(data.ports && data.ports.status === 'ok' ? data.ports.data.ports : []).forEach(function(port) {
			portLabels[port.name] = port.label && port.label !== port.name ? port.label : port.name;
		});

		var children = [
			E('div', { 'class': 'sm-header' }, [
				E('div', {}, [
					E('h2', { 'class': 'sm-title' }, _('VLAN Management'))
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

		if (!devices.length || !bridgeList.length) {
			children.push(E('div', { 'class': 'sm-empty' }, [
				E('div', { 'class': 'sm-empty-title' }, _('No bridges configured')),
				E('div', { 'class': 'sm-muted' }, _('Create a bridge to group ports and manage VLANs.'))
			]));

			return E('div', { 'class': 'sm-app' }, children);
		}

		// Prefer a bridge that does not carry the management address, but every
		// configured bridge can be edited.
		var initial = devices[0];

		for (var i = 0; i < devices.length; i++) {
			if (management[devices[i].device] !== true) {
				initial = devices[i];
				break;
			}
		}

		function editingRows(device) {
			if (!device)
				return [];

			// The kernel reports an implicit VLAN 1 even when filtering is off.
			// That is runtime state, not configuration, so it must not become
			// the starting point for an edit.
			if (device.source === 'runtime' && device.filtering !== true)
				return [];

			return cloneRows(device.vlans);
		}

		var state = {
			device: initial.device,
			rows: editingRows(initial),
			originalKey: rowsKey(editingRows(initial))
		};

		function current() {
			for (var i = 0; i < devices.length; i++)
				if (devices[i].device === state.device)
					return devices[i];

			return null;
		}

		var noticeNode = E('div', { 'class': 'sm-notice sm-notice-warning' }, [
			E('strong', {}, _('Management bridge')),
			E('p', {}, _('This bridge carries the management interface. VLAN changes may disconnect this session; the change will roll back automatically if it is not confirmed.'))
		]);

		function updateNotice() {
			noticeNode.style.display = management[state.device] === true ? '' : 'none';
		}

		var bridgeSelect = E('select', {
			'id': 'sm-vlan-bridge',
			'class': 'sm-select',
			'change': function() {
				state.device = bridgeSelect.value;

				var device = current();

				state.rows = editingRows(device);
				state.originalKey = rowsKey(editingRows(device));
				updateNotice();
				paint();
			}
		}, devices.map(function(device) {
			return E('option', {
				'value': device.device,
				'selected': device.device === state.device ? '' : null
			}, device.device);
		}));

		var tableWrap = E('div', { 'class': 'sm-matrix-wrap' }, '');
		var dirtyNode = E('span', { 'class': 'sm-muted sm-dirty' }, '');

		var discardButton = E('button', {
			'class': 'btn cbi-button cbi-button-reset',
			'type': 'button',
			'click': function() {
				var device = current();

				state.rows = editingRows(device);
				paint();
			}
		}, _('Discard changes'));

		var applyButton = E('button', {
			'class': 'btn cbi-button cbi-button-action',
			'type': 'button',
			'click': function() { applyChanges(); }
		}, _('Apply changes'));

		function isDirty() {
			return rowsKey(state.rows) !== state.originalKey;
		}

		function paint() {
			while (tableWrap.firstChild)
				tableWrap.removeChild(tableWrap.firstChild);

			var device = current();
			var ports = device ? (device.ports || []) : [];

			if (!ports.length) {
				tableWrap.appendChild(E('div', { 'class': 'sm-muted' }, _('No bridge ports detected.')));
			}
			else if (!state.rows.length) {
				tableWrap.appendChild(E('div', { 'class': 'sm-empty' }, [
					E('div', { 'class': 'sm-empty-title' }, _('No VLANs configured')),
					E('div', { 'class': 'sm-muted' }, _('Add a VLAN to define port membership.'))
				]));
			}
			else {
				var head = E('tr', {}, [
					E('th', { 'class': 'sm-matrix-corner' }, _('VLAN'))
				].concat(ports.map(function(name) {
					return E('th', {}, portLabels[name] || name);
				})));

				var body = state.rows.map(function(row) {
					var headCell = E('th', { 'class': 'sm-matrix-vlan' }, [
						E('span', { 'class': 'sm-vlan-id' }, String(row.vlan)),
						E('button', {
							'class': 'sm-vlan-delete',
							'type': 'button',
							'aria-label': _('Delete VLAN %s').format(row.vlan),
							'click': function() { confirmDelete(row); }
						}, '×')
					]);

					var cells = ports.map(function(port) {
						var st = cellState(row, port);
						var member = row.ports[port];

						return E('td', {}, [
							E('button', {
								'class': 'sm-cell sm-cell-' + st,
								'type': 'button',
								'aria-label': _('VLAN %s on port %s: %s').format(row.vlan, port, stateLabel(st)),
								'click': function() { cycle(row, port); }
							}, [
								E('span', { 'class': 'sm-cell-label' }, stateLabel(st)),
								(st === 'untagged' && member && member.pvid)
									? E('span', { 'class': 'sm-cell-pvid' }, _('PVID')) : ''
							])
						]);
					});

					return E('tr', {}, [ headCell ].concat(cells));
				});

				tableWrap.appendChild(E('table', { 'class': 'sm-matrix' }, [
					E('thead', {}, [ head ]),
					E('tbody', {}, body)
				]));
			}

			var dirty = isDirty();

			dirtyNode.textContent = dirty ? _('Unsaved changes') : '';
			discardButton.disabled = !dirty;
			applyButton.disabled = !dirty;
		}

		function cycle(row, port) {
			var st = cellState(row, port);

			if (st === 'excluded') {
				row.ports[port] = { tagged: true, pvid: false };
			}
			else if (st === 'tagged') {
				// Moving the untagged PVID to this port clears it elsewhere.
				state.rows.forEach(function(other) {
					if (other !== row)
						delete other.ports[port];
				});

				row.ports[port] = { tagged: false, pvid: true };
			}
			else {
				delete row.ports[port];
			}

			paint();
		}

		function confirmDelete(row) {
			var cancelButton = E('button', {
				'class': 'btn cbi-button cbi-button-reset',
				'type': 'button',
				'click': function() { handle.close(); }
			}, _('Cancel'));
			var deleteButton = E('button', {
				'class': 'btn cbi-button cbi-button-negative',
				'type': 'button',
				'click': function() {
					state.rows = state.rows.filter(function(item) { return item !== row; });
					handle.close();
					paint();
				}
			}, _('Delete'));
			var handle = dialog.open({
				title: _('Delete VLAN %s?').format(row.vlan),
				body: [ E('p', { 'class': 'sm-muted' }, _('The VLAN will be removed from this bridge.')) ],
				actions: [ cancelButton, deleteButton ]
			});
		}

		function openAdd() {
			var input = E('input', {
				'type': 'number',
				'min': '1',
				'max': '4094',
				'step': '1',
				'inputmode': 'numeric',
				'autocomplete': 'off'
			});
			var errorNode = E('div', { 'class': 'sm-dialog-error', 'style': 'display: none' }, '');
			var cancelButton = E('button', {
				'class': 'btn cbi-button cbi-button-reset',
				'type': 'button',
				'click': function() { handle.close(); }
			}, _('Cancel'));
			var addButton = E('button', {
				'class': 'btn cbi-button cbi-button-action',
				'type': 'button',
				'click': function() {
					var id = parseInt(String(input.value || ''), 10);

					if (!isFinite(id) || id < 1 || id > 4094) {
						errorNode.textContent = _('VLAN ID must be between 1 and 4094.');
						errorNode.style.display = '';
						return;
					}

					var exists = state.rows.some(function(row) { return row.vlan === id; });

					if (exists) {
						errorNode.textContent = _('VLAN %s already exists.').format(id);
						errorNode.style.display = '';
						return;
					}

					state.rows.push({ vlan: id, ports: {} });
					state.rows.sort(function(a, b) { return a.vlan - b.vlan; });
					handle.close();
					paint();
				}
			}, _('Add VLAN'));
			var handle = dialog.open({
				title: _('Add VLAN'),
				body: [
					E('div', { 'class': 'sm-field' }, [
						E('label', {}, _('VLAN ID')),
						input
					]),
					errorNode
				],
				actions: [ cancelButton, addButton ]
			});
		}

		function applyChanges() {
			// A VLAN whose ports were all moved elsewhere has no membership and
			// is not persisted.
			var members = state.rows.filter(function(row) {
				return Object.keys(row.ports).length > 0;
			}).map(function(row) {
				return {
					vlan: row.vlan,
					ports: Object.keys(row.ports).sort().map(function(name) {
						return {
							name: name,
							tagged: row.ports[name].tagged === true,
							pvid: row.ports[name].pvid === true
						};
					})
				};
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
						action: 'vlan.sync',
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
				title: _('Apply VLAN changes?'),
				body: [
					E('p', {}, _('The VLAN configuration of %s will be replaced.').format(state.device)),
					management[state.device] === true ? E('p', { 'class': 'sm-dialog-warning' },
						_('This bridge carries the management interface. The change may disconnect this session and will roll back automatically if it is not confirmed.')) : '',
					errorNode
				],
				actions: [ cancelButton, confirmButton ]
			});
		}

		var panelHead = E('div', { 'class': 'sm-card-head sm-matrix-head' }, [
			E('strong', {}, _('VLAN matrix')),
			E('div', { 'class': 'sm-field-inline' }, [
				E('label', { 'for': 'sm-vlan-bridge' }, _('Bridge')),
				bridgeSelect
			]),
			E('button', {
				'class': 'btn cbi-button cbi-button-action',
				'type': 'button',
				'click': openAdd
			}, _('Add VLAN'))
		]);

		var legend = E('div', { 'class': 'sm-badges sm-legend' }, [
			badge(_('Tagged'), 'ok'),
			badge(_('Untagged'), 'warn'),
			badge(_('Excluded'), 'muted'),
			badge(_('PVID'), 'info')
		]);

		children.push(noticeNode);
		children.push(E('div', { 'class': 'sm-card sm-vlan-panel' }, [
			panelHead,
			legend,
			tableWrap,
			E('div', { 'class': 'sm-matrix-actions' }, [
				dirtyNode,
				discardButton,
				applyButton
			])
		]));

		updateNotice();
		paint();

		return E('div', { 'class': 'sm-app' }, children);
	}
});
