'use strict';

'require view';
'require switch-manager.js.api as api';
'require switch-manager.js.helpers as helpers';
'require switch-manager.js.capabilities as capabilities';
'require switch-manager.js.notices as notices';
'require switch-manager.js.ethernet as ethernet';
'require switch-manager.js.pending as pending';
'require switch-manager.js.live as live';
'require switch-manager.js.capability-panel as capabilityPanel';
'require switch-manager.js.front-panel as frontPanel';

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

function stpProtocolLabel(stp) {
	if (!stp || !stp.enabled)
		return _('Disabled');

	return stp.protocol === 'rstp' ? _('RSTP (802.1w)') : _('STP (802.1D)');
}

function dot(up) {
	return E('span', {
		'class': 'sm-dot ' + (up ? 'sm-dot-up' : 'sm-dot-down'),
		'aria-hidden': 'true'
	});
}

function statCard(label, value, hint) {
	var valueNode = E('div', { 'class': 'sm-stat-value' }, String(value));
	var hintNode = hint ? E('div', { 'class': 'sm-stat-hint' }, hint) : E('span');
	var node = E('div', { 'class': 'sm-stat' }, [
		E('div', { 'class': 'sm-stat-label' }, label),
		valueNode,
		hintNode
	]);

	node.smValue = valueNode;
	node.smHint = hintNode;

	return node;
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
			badge(_('Spanning tree') + ': ' + stpProtocolLabel(bridge.stp),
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

function portCard(port, cards) {
	var dotNode = dot(port.link);
	var linkNode = E('span', { 'class': port.link ? 'sm-ok' : 'sm-muted' },
		port.link ? _('Connected') : _('Disconnected'));
	var speedNode = E('span', {}, helpers.speedLabel(port.speed));
	var duplexNode = E('span', {}, helpers.duplexLabel(port.duplex) || _('Not detected'));
	var rows = [];

	rows.push(E('div', { 'class': 'sm-port-head' }, [
		dotNode,
		E('strong', {}, port.label),
		E('span', { 'class': 'sm-muted' }, port.name)
	]));

	rows.push(E('div', { 'class': 'sm-kv' }, [
		E('span', {}, _('Link status')),
		linkNode,
		E('span', {}, _('Speed')),
		speedNode,
		E('span', {}, _('Duplex')),
		duplexNode,
		E('span', {}, _('Bridge')),
		E('span', {}, port.bridge || _('Not detected'))
	]));

	if (cards) {
		cards[port.name] = {
			dot: dotNode,
			link: linkNode,
			speed: speedNode,
			duplex: duplexNode
		};
	}

	return E('div', { 'class': 'sm-card sm-port' }, rows);
}

function applyLive(cards, ethCards, portsStat, rxStat, txStat, data) {
	var ports = data.ports || [];
	var counts = data.counts;
	var traffic = data.traffic;

	for (var i = 0; i < ports.length; i++) {
		var state = ports[i];
		var card = cards[state.name];

		if (!card)
			continue;

		card.dot.className = 'sm-dot ' + (state.link ? 'sm-dot-up' : 'sm-dot-down');
		card.link.textContent = state.link ? _('Connected') : _('Disconnected');
		card.link.className = state.link ? 'sm-ok' : 'sm-muted';
		card.speed.textContent = helpers.speedLabel(state.speed);
		card.duplex.textContent = helpers.duplexLabel(state.duplex) || _('Not detected');
	}

	ethernet.applyLive(ethCards, data.ethernet);

	if (counts && counts.total != null)
		portsStat.smValue.textContent = counts.up + ' / ' + counts.total;

	if (traffic) {
		if (rxStat) {
			rxStat.smValue.textContent = helpers.formatBytes(traffic.rx_bytes) || '—';
			rxStat.smHint.textContent = traffic.ports
				? helpers.rateLabel(traffic.rx) + ' · ' + _('%s ports').format(traffic.ports)
				: _('Not detected');
		}

		if (txStat) {
			txStat.smValue.textContent = helpers.formatBytes(traffic.tx_bytes) || '—';
			txStat.smHint.textContent = traffic.ports
				? helpers.rateLabel(traffic.tx) + ' · ' + _('%s ports').format(traffic.ports)
				: _('Not detected');
		}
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
		var ethernetList = data.ports && data.ports.status === 'ok' ? (data.ports.data.ethernet || []) : [];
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

		var portCards = {};
		var ethernetCards = {};
		var portsStat = statCard(_('Switch ports'), status.ports.up + ' / ' + status.ports.total, _('Connected'));
		var rxStat = statCard(_('RX traffic'),
			status.traffic ? (helpers.formatBytes(status.traffic.rx_bytes) || '—') : '—',
			status.traffic && status.traffic.ports
				? helpers.rateLabel(status.traffic.rx) + ' · ' + _('%s ports').format(status.traffic.ports)
				: _('Not detected'));
		var txStat = statCard(_('TX traffic'),
			status.traffic ? (helpers.formatBytes(status.traffic.tx_bytes) || '—') : '—',
			status.traffic && status.traffic.ports
				? helpers.rateLabel(status.traffic.tx) + ' · ' + _('%s ports').format(status.traffic.ports)
				: _('Not detected'));

		children.push(E('div', { 'class': 'sm-stats' }, [
			statCard(_('Detected switches'), status.devices),
			portsStat,
			statCard(_('Bridges'), status.bridges),
			statCard(_('VLANs'), status.vlans),
			rxStat,
			txStat
		]));

		var capsPanel = capabilityPanel.build(capData);

		if (capsPanel)
			children.push(capsPanel);

		if (deviceList.length) {
			children.push(E('h3', { 'class': 'sm-section-title' }, _('Switch devices')));
			children.push(E('div', { 'class': 'sm-grid' }, deviceList.map(deviceCard)));
		}

		var panel = frontPanel.build(portList);

		if (panel)
			children.push(panel);

		if (portList.length) {
			children.push(E('h3', { 'class': 'sm-section-title' }, _('Switch ports')));
			children.push(E('div', { 'class': 'sm-grid' }, portList.map(function(port) {
				return portCard(port, portCards);
			})));
		}

		// Some boards have SoC Ethernet MACs beside the DSA switch. They are
		// real physical ports but not switch ports, so they get their own
		// summary section instead of being counted with the DSA ports. The
		// overview stays a status page; their controls live on Port Management.
		if (ethernetList.length) {
			children.push(E('h3', { 'class': 'sm-section-title' }, _('Other Ethernet interfaces')));
			children.push(E('div', { 'class': 'sm-notice sm-notice-info' }, [
				E('strong', {}, _('Not switch ports')),
				E('p', {}, _('These interfaces are provided by the SoC Ethernet MAC, not by the DSA switch. They are not counted in switch port totals. Enable, disable and MTU changes are available on Port Management.'))
			]));
			children.push(E('div', { 'class': 'sm-grid' }, ethernetList.map(function(iface) {
				return ethernet.card(iface, ethernetCards, null, true);
			})));
		}

		children.push(E('h3', { 'class': 'sm-section-title' }, _('Bridges')));

		if (bridgeList.length)
			children.push(E('div', { 'class': 'sm-grid' }, bridgeList.map(bridgeCard)));
		else
			children.push(emptyState(_('No bridge detected'), null));

		var root = E('div', { 'class': 'sm-app' }, children);

		if (portList.length || ethernetList.length)
			live.start(root, function(data) {
				applyLive(portCards, ethernetCards, portsStat, rxStat, txStat, data);
			});

		return root;
	}
});
