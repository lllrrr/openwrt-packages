'use strict';

'require view';
'require switch-manager.js.api as api';
'require switch-manager.js.helpers as helpers';
'require switch-manager.js.capabilities as capabilities';
'require switch-manager.js.dialog as dialog';
'require switch-manager.js.flow as flow';
'require switch-manager.js.pending as pending';
'require switch-manager.js.live as live';
'require switch-manager.js.ethernet as ethernet';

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

function dot(up) {
	return E('span', {
		'class': 'sm-dot ' + (up ? 'sm-dot-up' : 'sm-dot-down'),
		'aria-hidden': 'true'
	});
}

function value(text) {
	return text != null && text !== '' ? String(text) : _('Not detected');
}

function modeList(list) {
	if (!Array.isArray(list))
		return null;

	return list.length ? list.join(', ') : null;
}

function kv(label, text, refs, key) {
	var node = E('span', {}, value(text));

	if (refs && key)
		refs[key] = node;

	return [
		E('span', {}, label),
		node
	];
}

function healthy(port) {
	return port.link ? 'ok' : 'muted';
}

function detailSection(title, rows) {
	return E('div', { 'class': 'sm-detail-section' }, [
		E('div', { 'class': 'sm-subhead' }, title),
		E('div', { 'class': 'sm-kv' }, rows)
	]);
}

function detailView(details) {
	var children = [];

	if (details.switchPort != null) {
		var sdk = details.ssdk || {};

		children.push(detailSection(_('Switch'), [
			].concat(kv(_('Switch port'), details.switchPort))
			 .concat(kv(_('Interface mode'), sdk.interfaceMode))));
	}

	children.push(detailSection(_('PHY'), [
		].concat(kv(_('PHY address'), details.phy && details.phy.address))
		 .concat(kv(_('PHY driver'), details.phy && details.phy.driver))
		 .concat(kv(_('PHY ID'), details.phy && details.phy.id))));

	children.push(detailSection(_('Link modes'), [
		].concat(kv(_('Supported link modes'), modeList(details.supportedModes)))
		 .concat(kv(_('Advertised link modes'), modeList(details.advertisedModes)))));

	// SFP and similar transceivers expose diagnostics through
	// `ethtool --module-info`. The section exists only when a module was
	// actually read; copper ports do not get an empty panel.
	var trx = details.transceiver || {};

	if (trx.present === true) {
		children.push(detailSection(_('Transceiver'), [
			].concat(kv(_('Identifier'), trx.identifier))
			 .concat(kv(_('Connector'), trx.connector))
			 .concat(kv(_('Vendor'), trx.vendor))
			 .concat(kv(_('Part number'), trx.partNumber))
			 .concat(kv(_('Serial number'), trx.serial))
			 .concat(kv(_('Date code'), trx.dateCode))
			 .concat(kv(_('Bit rate'), trx.bitRate))
			 .concat(kv(_('Distance'), trx.distance))
			 .concat(kv(_('Temperature'), trx.temperature))
			 .concat(kv(_('Voltage'), trx.voltage))
			 .concat(kv(_('Current'), trx.current))
			 .concat(kv(_('TX power'), trx.txPower))
			 .concat(kv(_('RX power'), trx.rxPower))));
	}

	var eee = details.eee || {};
	var eeeSection = detailSection(_('Energy-efficient Ethernet'), [
		].concat(kv(_('EEE'), eee.supported === true
			? (eee.enabled ? _('Enabled') : _('Disabled'))
			: (eee.supported === false ? _('Unsupported') : null))));

	// The control is offered only after ethtool reported actual support. The
	// write is a netifd `option eee` on the port's device section, protected by
	// the usual validate -> preview -> apply -> rollback flow.
	if (eee.supported === true && (eee.enabled === true || eee.enabled === false)) {
		var enabling = !eee.enabled;

		eeeSection.appendChild(E('div', { 'class': 'sm-card-actions' }, [
			E('button', {
				'class': 'btn cbi-button ' + (enabling ? 'cbi-button-action' : 'cbi-button-negative'),
				'type': 'button',
				'click': function() { openEeeDialog(details, enabling); }
			}, enabling ? _('Enable EEE') : _('Disable EEE'))
		]));
	}

	children.push(eeeSection);

	var counters = details.statistics || {};

	children.push(detailSection(_('Statistics'), [
		].concat(kv(_('RX bytes'), counters.rx_bytes))
		 .concat(kv(_('TX bytes'), counters.tx_bytes))
		 .concat(kv(_('RX packets'), counters.rx_packets))
		 .concat(kv(_('TX packets'), counters.tx_packets))
		 .concat(kv(_('RX errors'), counters.rx_errors))
		 .concat(kv(_('TX errors'), counters.tx_errors))
		 .concat(kv(_('RX dropped'), counters.rx_dropped))
		 .concat(kv(_('TX dropped'), counters.tx_dropped))));

	return E('div', {}, children);
}

function clear(node) {
	while (node.firstChild)
		node.removeChild(node.firstChild);
}

function detailPanel(port) {
	var body = E('div', { 'class': 'sm-detail-body' });
	var loaded = false;
	var open = false;

	var panel = E('div', { 'class': 'sm-detail', 'style': 'display: none' }, body);
	var button = E('button', {
		'class': 'btn cbi-button sm-detail-toggle',
		'aria-expanded': 'false',
		'click': function() {
			open = !open;
			panel.style.display = open ? '' : 'none';
			button.setAttribute('aria-expanded', open ? 'true' : 'false');
			button.textContent = open ? _('Close') : _('Details');

			if (!open || loaded)
				return;

			loaded = true;
			clear(body);
			body.appendChild(E('div', { 'class': 'sm-muted' }, _('Loading')));

			api.portDetails(port.name).then(function(reply) {
				clear(body);

				if (reply && reply.status === 'ok' && reply.data)
					body.appendChild(detailView(reply.data));
				else
					body.appendChild(E('div', { 'class': 'sm-muted' }, _('No details available')));
			}).catch(function() {
				clear(body);
				body.appendChild(E('div', { 'class': 'sm-muted' }, _('No details available')));
			});
		}
	}, _('Details'));

	return { panel: panel, button: button };
}

function adminStateLabel(port) {
	if (port.adminUp === false)
		return _('Disabled');

	if (port.adminUp === true)
		return _('Enabled');

	return null;
}

// Persisted administrative state of one port. The write goes through the same
// validate -> apply -> rollback flow as the bridge pages; netifd applies
// `option enabled '0'` on the port's device section.
function portStateButton(port) {
	if (!port.capabilities || port.capabilities.adminState !== 'supported')
		return null;

	if (port.adminUp !== true && port.adminUp !== false)
		return null;

	var disabling = port.adminUp !== false;

	return E('button', {
		'class': 'btn cbi-button ' + (disabling ? 'cbi-button-negative' : 'cbi-button-action'),
		'type': 'button',
		'click': function() { openStateDialog(port, disabling); }
	}, disabling ? _('Disable') : _('Enable'));
}

function openEeeDialog(port, enabling) {
	var errorNode = E('div', { 'class': 'sm-dialog-error', 'style': 'display: none' }, '');
	var actionButton = E('button', {
		'class': 'btn cbi-button ' + (enabling ? 'cbi-button-action' : 'cbi-button-negative'),
		'type': 'button'
	}, enabling ? _('Enable EEE') : _('Disable EEE'));
	var cancelButton = E('button', {
		'class': 'btn cbi-button cbi-button-reset',
		'type': 'button',
		'click': function() { handle.close(); }
	}, _('Cancel'));
	var handle;

	function submit() {
		flow.apply({
			action: 'port.eee',
			device: port.name,
			enabled: enabling
		}, function() { handle.close(); }, errorNode, [ actionButton, cancelButton ]);
	}

	actionButton.addEventListener('click', submit);

	handle = dialog.open({
		title: (enabling ? _('Enable EEE on %s?') : _('Disable EEE on %s?')).format(port.label || port.name),
		body: [
			E('p', { 'class': 'sm-muted' }, enabling
				? _('Energy-efficient Ethernet will be enabled on this port. The link may be renegotiated and briefly interrupt traffic.')
				: _('Energy-efficient Ethernet will be disabled on this port. The link may be renegotiated and briefly interrupt traffic.')),
			port.management === true
				? E('p', { 'class': 'sm-dialog-warning' },
					_('This port carries the management interface or another configured network interface. Changing its EEE state may disconnect this session or interrupt network access; the change will roll back automatically if it is not confirmed.'))
				: '',
			errorNode
		],
		actions: [ cancelButton, actionButton ]
	});
}

function openStateDialog(port, disabling) {
	var errorNode = E('div', { 'class': 'sm-dialog-error', 'style': 'display: none' }, '');
	var actionButton = E('button', {
		'class': 'btn cbi-button ' + (disabling ? 'cbi-button-negative' : 'cbi-button-action'),
		'type': 'button'
	}, disabling ? _('Disable') : _('Enable'));
	var cancelButton = E('button', {
		'class': 'btn cbi-button cbi-button-reset',
		'type': 'button',
		'click': function() { handle.close(); }
	}, _('Cancel'));
	var handle;

	function submit() {
		flow.apply({
			action: 'port.state',
			device: port.name,
			enabled: !disabling
		}, function() { handle.close(); }, errorNode, [ actionButton, cancelButton ]);
	}

	actionButton.addEventListener('click', submit);

	handle = dialog.open({
		title: (disabling ? _('Disable port %s?') : _('Enable port %s?')).format(port.label),
		body: [
			disabling
				? E('p', { 'class': 'sm-muted' }, _('The port will be administratively disabled and devices connected to it will lose network access.'))
				: E('p', { 'class': 'sm-muted' }, _('The port will be administratively enabled again.')),
			disabling && port.management === true
				? E('p', { 'class': 'sm-dialog-warning' },
					_('This port carries the management interface or another configured network interface. Disabling it may disconnect this session or interrupt network access; the change will roll back automatically if it is not confirmed.'))
				: '',
			errorNode
		],
		actions: [ cancelButton, actionButton ]
	});
}

// MTU is applied by netifd from the `mtu` option of the interface's plain
// `config device` section. The range is the one the kernel reports for this
// netdev, so an unsupported jumbo value is refused before it is written.
function openMtuDialog(iface) {
	var min = iface.min_mtu != null ? iface.min_mtu : 68;
	var max = iface.max_mtu != null ? iface.max_mtu : 65535;
	var input = E('input', {
		'class': 'cbi-input-text',
		'type': 'number',
		'inputmode': 'numeric',
		'min': String(min),
		'max': String(max),
		'step': '1',
		'value': String(iface.mtu != null ? iface.mtu : 1500)
	});
	var errorNode = E('div', { 'class': 'sm-dialog-error', 'style': 'display: none' }, '');
	var actionButton = E('button', {
		'class': 'btn cbi-button cbi-button-action',
		'type': 'button'
	}, _('Apply changes'));
	var cancelButton = E('button', {
		'class': 'btn cbi-button cbi-button-reset',
		'type': 'button',
		'click': function() { handle.close(); }
	}, _('Cancel'));
	var handle;

	function submit() {
		var value = parseInt(input.value, 10);

		if (!isFinite(value) || value < min || value > max) {
			errorNode.textContent = _('The MTU is outside the range supported by this interface.');
			errorNode.style.display = '';
			return;
		}

		flow.apply({
			action: 'port.mtu',
			device: iface.name,
			mtu: value
		}, function() { handle.close(); }, errorNode, [ actionButton, cancelButton ]);
	}

	actionButton.addEventListener('click', submit);

	handle = dialog.open({
		title: _('Change MTU on %s?').format(iface.label || iface.name),
		body: [
			E('div', { 'class': 'sm-field' }, [
				E('label', {}, _('MTU (allowed range: %s–%s)').format(min, max)),
				input
			]),
			E('p', { 'class': 'sm-muted' },
				_('The value is written to the network configuration and applied by netifd. Interfaces in the same bridge or on the same link should use a compatible MTU.')),
			iface.management === true
				? E('p', { 'class': 'sm-dialog-warning' },
					_('This interface carries the management interface or another configured network interface. Changing its MTU may disconnect this session or interrupt network access; the change will roll back automatically if it is not confirmed.'))
				: '',
			errorNode
		],
		actions: [ cancelButton, actionButton ]
	});
}

// Controls offered for a non-switch Ethernet MAC: the same administrative
// state write as a switch port plus the MTU option. No EEE or VLAN control is
// offered because the switching provider does not own the interface.
function ethernetActions(iface) {
	var actions = [];
	var caps = iface.capabilities || {};

	if (iface.mtu != null && caps.mtu === 'supported')
		actions.push(E('button', {
			'class': 'btn cbi-button',
			'type': 'button',
			'click': function() { openMtuDialog(iface); }
		}, _('Modify')));

	if ((iface.adminUp === true || iface.adminUp === false) && caps.adminState === 'supported') {
		var disabling = iface.adminUp !== false;

		actions.push(E('button', {
			'class': 'btn cbi-button ' + (disabling ? 'cbi-button-negative' : 'cbi-button-action'),
			'type': 'button',
			'click': function() { openStateDialog(iface, disabling); }
		}, disabling ? _('Disable') : _('Enable')));
	}

	return actions;
}

function portCard(port, cards) {
	var vlans = port.vlans || [];
	var detail = detailPanel(port);
	var stateButton = portStateButton(port);
	var refs = {};
	var dotNode = dot(port.link);
	var badgeNode = badge(port.link ? _('Connected') : _('Disconnected'), healthy(port));
	var rows = [
		E('div', { 'class': 'sm-port-head' }, [
			dotNode,
			E('strong', {}, port.label),
			E('span', { 'class': 'sm-muted' }, port.name),
			badgeNode
		])
	];

	refs.dot = dotNode;
	refs.badge = badgeNode;

	rows.push(E('div', { 'class': 'sm-kv' }, [
		].concat(kv(_('Administrative state'), adminStateLabel(port)))
		 .concat(kv(_('Link status'), port.link ? _('Connected') : _('Disconnected'), refs, 'link'))
		 .concat(kv(_('Speed'), helpers.speedLabel(port.speed), refs, 'speed'))
		 .concat(kv(_('Duplex'), helpers.duplexLabel(port.duplex), refs, 'duplex'))
		 .concat(kv(_('Auto-negotiation'),
			port.autoneg === true ? _('Enabled') : (port.autoneg === false ? _('Disabled') : null)))
		 .concat(kv(_('MTU'), port.mtu))
		 .concat(kv(_('Bridge'), port.bridge))
		 .concat(kv(_('VLANs'), vlans.length ? vlans.map(function(v) { return v.vlan; }).join(', ') : null))));

	rows.push(E('div', { 'class': 'sm-card-actions' },
		stateButton ? [ detail.button, stateButton ] : [ detail.button ]));
	rows.push(detail.panel);

	if (cards)
		cards[port.name] = refs;

	return E('div', { 'class': 'sm-card sm-port' }, rows);
}

// Update only the dynamic cells. Administrative state stays as last loaded so
// it cannot disagree with the Disable/Enable button rendered beside it.
function applyLive(cards, ethCards, data) {
	var ports = data.ports || [];

	ethernet.applyLive(ethCards, data.ethernet);

	for (var i = 0; i < ports.length; i++) {
		var state = ports[i];
		var refs = cards[state.name];

		if (!refs)
			continue;

		refs.dot.className = 'sm-dot ' + (state.link ? 'sm-dot-up' : 'sm-dot-down');
		refs.badge.textContent = state.link ? _('Connected') : _('Disconnected');
		refs.badge.className = 'sm-badge' + (state.link ? ' sm-badge-ok' : ' sm-badge-muted');
		refs.link.textContent = state.link ? _('Connected') : _('Disconnected');
		refs.speed.textContent = helpers.speedLabel(state.speed);
		refs.duplex.textContent = helpers.duplexLabel(state.duplex) || _('Not detected');
	}
}

function emptyState(title, text) {
	return E('div', { 'class': 'sm-empty' }, [
		E('div', { 'class': 'sm-empty-title' }, title),
		text ? E('div', { 'class': 'sm-muted' }, text) : E('span')
	]);
}

function errorView() {
	return E('div', { 'class': 'sm-app' }, [
		E('div', { 'class': 'sm-header' }, [
			E('div', {}, [
				E('h2', { 'class': 'sm-title' }, _('Port Management'))
			])
		]),
		E('div', { 'class': 'sm-error' }, [
			E('strong', {}, _('Backend unavailable')),
			E('p', {}, _('Unable to load port information.')),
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
			api.ports().catch(function() { return null; }),
			api.capabilities().catch(function() { return null; })
		]).then(function(results) {
			return { status: results[0], ports: results[1], capabilities: results[2] };
		});
	},

	render: function(data) {
		var status = data.status && data.status.status === 'ok' ? data.status.data : null;

		if (!status)
			return errorView();

		var ports = data.ports && data.ports.status === 'ok' ? data.ports.data.ports : [];
		var ethernetList = data.ports && data.ports.status === 'ok' ? (data.ports.data.ethernet || []) : [];
		var capData = data.capabilities && data.capabilities.status === 'ok' ? data.capabilities.data : null;
		var portCards = {};
		var ethernetCards = {};
		var children = [];

		children.push(E('div', { 'class': 'sm-header' }, [
			E('div', {}, [
				E('h2', { 'class': 'sm-title' }, _('Port Management'))
			]),
			E('button', {
				'class': 'btn cbi-button',
				'click': function() { window.location.reload(); }
			}, _('Refresh'))
		]));

		if (status.pending)
			children.push(pending.banner(status.pending));

		if (capabilities.known(capData, status) && !capabilities.hasSwitch(capData, status)) {
			children.push(E('div', { 'class': 'sm-notice' }, [
				E('strong', {}, _('No switch detected')),
				E('p', {}, _('No switch management provider was detected. Ethernet interfaces and bridges can still be inspected, but switch-specific features are unavailable.'))
			]));
		}

		children.push(E('h3', { 'class': 'sm-section-title' }, _('Switch ports')));

		if (ports.length)
			children.push(E('div', { 'class': 'sm-grid' }, ports.map(function(port) {
				return portCard(port, portCards);
			})));
		else
			children.push(emptyState(_('No physical ports detected'),
				_('No switch ports were found on this device.')));

		// Non-switch Ethernet MACs offer the same administrative-state write as
		// a switch port and an MTU change, both through the shared validate ->
		// preview -> apply -> rollback flow. VLAN and EEE controls do not apply.
		if (ethernetList.length) {
			children.push(E('h3', { 'class': 'sm-section-title' }, _('Other Ethernet interfaces')));
			children.push(E('div', { 'class': 'sm-notice sm-notice-info' }, [
				E('strong', {}, _('Not switch ports')),
				E('p', {}, _('These interfaces are provided by the SoC Ethernet MAC, not by the DSA switch. Their administrative state and MTU can be changed here; VLAN and EEE controls are not offered.'))
			]));
			children.push(E('div', { 'class': 'sm-grid' }, ethernetList.map(function(iface) {
				return ethernet.card(iface, ethernetCards, ethernetActions(iface));
			})));
		}

		var root = E('div', { 'class': 'sm-app' }, children);

		if (ports.length || ethernetList.length)
			live.start(root, function(data) {
				applyLive(portCards, ethernetCards, data);
			});

		return root;
	}
});
