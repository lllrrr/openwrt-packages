'use strict';

'require view';
'require switch-manager.js.api as api';
'require switch-manager.js.helpers as helpers';
'require switch-manager.js.capabilities as capabilities';
'require switch-manager.js.notices as notices';
'require switch-manager.js.dialog as dialog';
'require switch-manager.js.flow as flow';
'require switch-manager.js.pending as pending';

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

function statCard(label, value, hint) {
	return E('div', { 'class': 'sm-stat' }, [
		E('div', { 'class': 'sm-stat-label' }, label),
		E('div', { 'class': 'sm-stat-value' }, String(value)),
		hint ? E('div', { 'class': 'sm-stat-hint' }, hint) : E('span')
	]);
}

function deviceCard(device) {
	return E('div', { 'class': 'sm-card sm-device' }, [
		E('div', { 'class': 'sm-card-head' }, [
			E('strong', {}, device.driver || device.id),
			badge(_('Detected'))
		]),
		E('div', { 'class': 'sm-muted' }, device.model || device.switchId || device.id),
		E('div', { 'class': 'sm-muted' },
			_('%s ports').format(device.portCount != null ? device.portCount : device.ports.length))
	]);
}

function bridgeCard(bridge) {
	var members = bridge.ports || [];
	var children = [
		E('div', { 'class': 'sm-card-head' }, [
			E('strong', {}, bridge.name),
			badge(bridge.up ? _('Connected') : _('Disconnected'), bridge.up ? 'ok' : 'muted')
		]),
		E('div', { 'class': 'sm-badges' }, [
			badge(_('VLAN filtering') + ': ' + (bridge.vlanFiltering ? _('Enabled') : _('Disabled')),
				bridge.vlanFiltering ? 'ok' : 'muted'),
			badge(_('STP') + ': ' + (bridge.stp && bridge.stp.enabled ? _('Enabled') : _('Disabled')),
				bridge.stp && bridge.stp.enabled ? 'ok' : 'muted')
		])
	];

	if (members.length) {
		children.push(E('div', { 'class': 'sm-subhead' }, _('Bridge members')));
		children.push(E('div', { 'class': 'sm-chips' }, members.map(function(name) {
			return E('span', { 'class': 'sm-chip' }, name);
		})));
	}
	else {
		children.push(E('div', { 'class': 'sm-muted' }, _('No bridge members')));
	}

	return E('div', { 'class': 'sm-card sm-bridge' }, children);
}

function value(text) {
	return text != null && text !== '' ? String(text) : _('Not detected');
}

function modeList(list) {
	if (!Array.isArray(list))
		return null;

	return list.length ? list.join(', ') : null;
}

function kv(label, text) {
	return [
		E('span', {}, label),
		E('span', {}, value(text))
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

	var eee = details.eee || {};

	children.push(detailSection(_('Energy-efficient Ethernet'), [
		].concat(kv(_('EEE'), eee.supported === true
			? (eee.enabled ? _('Enabled') : _('Disabled'))
			: (eee.supported === false ? _('Unsupported') : null)))));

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

function portCard(port) {
	var vlans = port.vlans || [];
	var detail = detailPanel(port);
	var stateButton = portStateButton(port);
	var rows = [
		E('div', { 'class': 'sm-port-head' }, [
			dot(port.link),
			E('strong', {}, port.label),
			E('span', { 'class': 'sm-muted' }, port.name),
			badge(port.link ? _('Connected') : _('Disconnected'), healthy(port))
		])
	];

	rows.push(E('div', { 'class': 'sm-kv' }, [
		].concat(kv(_('Administrative state'), adminStateLabel(port)))
		 .concat(kv(_('Link status'), port.link ? _('Connected') : _('Disconnected')))
		 .concat(kv(_('Speed'), helpers.speedLabel(port.speed)))
		 .concat(kv(_('Duplex'), helpers.duplexLabel(port.duplex)))
		 .concat(kv(_('Auto-negotiation'),
			port.autoneg === true ? _('Enabled') : (port.autoneg === false ? _('Disabled') : null)))
		 .concat(kv(_('MTU'), port.mtu))
		 .concat(kv(_('Bridge'), port.bridge))
		 .concat(kv(_('VLANs'), vlans.length ? vlans.map(function(v) { return v.vlan; }).join(', ') : null))));

	rows.push(E('div', { 'class': 'sm-card-actions' },
		stateButton ? [ detail.button, stateButton ] : [ detail.button ]));
	rows.push(detail.panel);

	return E('div', { 'class': 'sm-card sm-port' }, rows);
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
				E('h2', { 'class': 'sm-title' }, _('Switch overview'))
			])
		]),
		E('div', { 'class': 'sm-error' }, [
			E('strong', {}, _('Backend unavailable')),
			E('p', {}, _('Unable to load switch information.')),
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
			api.devices().catch(function() { return null; }),
			api.bridges().catch(function() { return null; }),
			api.ports().catch(function() { return null; }),
			api.capabilities().catch(function() { return null; })
		]).then(function(results) {
			return {
				status: results[0],
				devices: results[1],
				bridges: results[2],
				ports: results[3],
				capabilities: results[4]
			};
		});
	},

	render: function(data) {
		var status = data.status && data.status.status === 'ok' ? data.status.data : null;

		if (!status)
			return errorView();

		var deviceList = data.devices && data.devices.status === 'ok' ? data.devices.data.devices : [];
		var bridgeList = data.bridges && data.bridges.status === 'ok' ? data.bridges.data.bridges : [];
		var portList = data.ports && data.ports.status === 'ok' ? data.ports.data.ports : [];
		var capData = data.capabilities && data.capabilities.status === 'ok' ? data.capabilities.data : null;
		var children = [];

		children.push(E('div', { 'class': 'sm-header' }, [
			E('div', {}, [
				E('h2', { 'class': 'sm-title' }, _('Switch overview'))
			]),
			E('button', {
				'class': 'btn cbi-button',
				'click': function() { window.location.reload(); }
			}, _('Refresh'))
		]));

		// Provider notices sit directly below the title bar, at the top of the
		// page content, matching the ports, bridges, VLAN and isolation pages.
		if (status.pending)
			children.push(pending.banner(status.pending));

		if (capabilities.known(capData, status) && !capabilities.hasSwitch(capData, status)) {
			children.push(E('div', { 'class': 'sm-notice' }, [
				E('strong', {}, _('No switch detected')),
				E('p', {}, _('No switch management provider was detected. Ethernet interfaces and bridges can still be inspected, but switch-specific features are unavailable.'))
			]));
		}

		var readOnlyNotice = notices.readOnly(capData, status);

		if (readOnlyNotice)
			children.push(readOnlyNotice);

		children.push(E('div', { 'class': 'sm-stats' }, [
			statCard(_('Detected switches'), status.devices),
			statCard(_('Ports'), status.ports.up + ' / ' + status.ports.total, _('Connected')),
			statCard(_('Bridges'), status.bridges),
			statCard(_('VLANs'), status.vlans),
			statCard(_('RX traffic'),
				status.traffic ? (helpers.formatBytes(status.traffic.rx_bytes) || '—') : '—',
				status.traffic && status.traffic.ports
					? helpers.rateLabel(status.traffic.rx) + ' · ' + _('%s ports').format(status.traffic.ports)
					: _('Not detected')),
			statCard(_('TX traffic'),
				status.traffic ? (helpers.formatBytes(status.traffic.tx_bytes) || '—') : '—',
				status.traffic && status.traffic.ports
					? helpers.rateLabel(status.traffic.tx) + ' · ' + _('%s ports').format(status.traffic.ports)
					: _('Not detected'))
		]));

		if (deviceList.length) {
			children.push(E('h3', { 'class': 'sm-section-title' }, _('Switch devices')));
			children.push(E('div', { 'class': 'sm-grid' }, deviceList.map(deviceCard)));
		}

		if (portList.length) {
			children.push(E('h3', { 'class': 'sm-section-title' }, _('Physical ports')));
			children.push(E('div', { 'class': 'sm-grid' }, portList.map(portCard)));
		}

		children.push(E('h3', { 'class': 'sm-section-title' }, _('Bridges')));

		if (bridgeList.length)
			children.push(E('div', { 'class': 'sm-grid' }, bridgeList.map(bridgeCard)));
		else
			children.push(emptyState(_('No bridge detected'), null));

		return E('div', { 'class': 'sm-app' }, children);
	}
});
