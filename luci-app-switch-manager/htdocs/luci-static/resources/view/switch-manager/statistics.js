'use strict';

'require view';
'require switch-manager.js.api as api';
'require switch-manager.js.helpers as helpers';

var REFRESH_MS = 2000;
var HISTORY = 60;
var SVG_NS = 'http://www.w3.org/2000/svg';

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

function counterValue(value, formatter) {
	var text = value != null ? formatter(value) : null;

	return text != null ? text : _('Not detected');
}

function polyline(className) {
	var node = document.createElementNS(SVG_NS, 'polyline');

	node.setAttribute('fill', 'none');
	node.setAttribute('class', className);
	node.setAttribute('vector-effect', 'non-scaling-stroke');
	node.setAttribute('stroke-linejoin', 'round');
	node.setAttribute('stroke-linecap', 'round');
	node.setAttribute('points', '');

	return node;
}

function sparkPoints(history, key, scaleMax) {
	if (!history.length)
		return '';

	var max = scaleMax > 0 ? scaleMax : 1;
	var offset = HISTORY - history.length;

	return history.map(function(sample, index) {
		var x = (offset + index) / (HISTORY - 1) * 100;
		var y = 31 - Math.min(1, sample[key] / max) * 29;

		return x.toFixed(2) + ',' + y.toFixed(2);
	}).join(' ');
}

function historyMax(history) {
	var max = 0;

	history.forEach(function(sample) {
		if (sample.rx > max)
			max = sample.rx;
		if (sample.tx > max)
			max = sample.tx;
	});

	return max;
}

// Round the observed peak up to a 1/2/5 step with ~15% headroom so the
// curve does not run along the top of the plot.
function niceRateMax(value) {
	if (!(value > 0))
		return 1;

	var target = value * 1.15;
	var pow = Math.pow(10, Math.floor(Math.log(target) / Math.LN10));
	var n = target / pow;
	var step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;

	return step * pow;
}

function gridLine(y) {
	var node = document.createElementNS(SVG_NS, 'line');

	node.setAttribute('x1', '0');
	node.setAttribute('x2', '100');
	node.setAttribute('y1', String(y));
	node.setAttribute('y2', String(y));
	node.setAttribute('class', 'sm-spark-grid');
	node.setAttribute('vector-effect', 'non-scaling-stroke');

	return node;
}

function makeCard(target) {
	var rxRate = E('span', { 'class': 'sm-traffic-value' }, _('Not detected'));
	var txRate = E('span', { 'class': 'sm-traffic-value' }, _('Not detected'));
	var rxLine = polyline('sm-spark-rx');
	var txLine = polyline('sm-spark-tx');
	var svg = document.createElementNS(SVG_NS, 'svg');

	svg.setAttribute('viewBox', '0 0 100 32');
	svg.setAttribute('preserveAspectRatio', 'none');
	svg.setAttribute('aria-hidden', 'true');
	svg.appendChild(gridLine(2));
	svg.appendChild(gridLine(16.5));
	svg.appendChild(gridLine(31));
	svg.appendChild(rxLine);
	svg.appendChild(txLine);

	var yMax = E('span', { 'class': 'sm-chart-tick' }, helpers.rateLabel(0));
	var yMid = E('span', { 'class': 'sm-chart-tick' }, helpers.rateLabel(0));
	var yMin = E('span', { 'class': 'sm-chart-tick' }, helpers.rateLabel(0));
	var chart = E('div', { 'class': 'sm-chart' }, [
		E('div', { 'class': 'sm-chart-y' }, [ yMax, yMid, yMin ]),
		E('div', { 'class': 'sm-chart-plot' }, svg),
		E('div', { 'class': 'sm-chart-x' }, [
			E('span', {}, _('2 min ago')),
			E('span', {}, _('1 min ago')),
			E('span', {}, _('Now'))
		])
	]);

	function counter(label) {
		var value = E('span', { 'class': 'sm-counter-value' }, _('Not detected'));

		return {
			value: value,
			row: E('div', { 'class': 'sm-counter' }, [
				E('span', { 'class': 'sm-counter-label' }, label),
				value
			])
		};
	}

	var rxBytes = counter(_('RX bytes'));
	var txBytes = counter(_('TX bytes'));
	var rxPackets = counter(_('RX packets'));
	var txPackets = counter(_('TX packets'));
	var rxErrors = counter(_('RX errors'));
	var txErrors = counter(_('TX errors'));
	var rxDropped = counter(_('RX dropped'));
	var txDropped = counter(_('TX dropped'));

	var speed = helpers.speedLabel(target.speed);
	var hasSpeed = target.speed != null && target.speed > 0;
	var stateBadge;

	// Keep a badge in the top-right corner even when there is no negotiated
	// speed, so a disconnected port reads as disconnected instead of looking
	// like an interface whose speed failed to render.
	if (target.wireless)
		stateBadge = badge(_('Wireless'), 'muted');
	else if (hasSpeed)
		stateBadge = badge(speed, 'muted');
	else if (target.link === false)
		stateBadge = badge(_('Disconnected'), 'muted');
	else
		stateBadge = badge(_('Not detected'), 'muted');

	var head = E('div', { 'class': 'sm-card-head' }, [
		E('div', { 'class': 'sm-traffic-name' }, [
			target.link != null ? dot(target.link) : '',
			E('strong', {}, target.label),
			target.label !== target.name ? E('span', { 'class': 'sm-muted' }, target.name) : ''
		]),
		stateBadge
	]);

	var card = E('div', { 'class': 'sm-card sm-traffic-card' }, [
		head,
		E('div', { 'class': 'sm-traffic-rates' }, [
			E('div', { 'class': 'sm-traffic-rate' }, [
				E('span', { 'class': 'sm-traffic-label' }, [
					E('span', { 'class': 'sm-swatch sm-swatch-rx', 'aria-hidden': 'true' }),
					_('RX rate')
				]),
				rxRate
			]),
			E('div', { 'class': 'sm-traffic-rate' }, [
				E('span', { 'class': 'sm-traffic-label' }, [
					E('span', { 'class': 'sm-swatch sm-swatch-tx', 'aria-hidden': 'true' }),
					_('TX rate')
				]),
				txRate
			])
		]),
		E('div', { 'class': 'sm-sparkline' }, chart),
		E('div', { 'class': 'sm-counters' }, [
			rxBytes.row, txBytes.row, rxPackets.row, txPackets.row,
			rxErrors.row, txErrors.row, rxDropped.row, txDropped.row
		])
	]);

	return {
		card: card,
		rxRate: rxRate,
		txRate: txRate,
		rxLine: rxLine,
		txLine: txLine,
		yMax: yMax,
		yMid: yMid,
		yMin: yMin,
		fields: {
			rx_bytes: rxBytes.value,
			tx_bytes: txBytes.value,
			rx_packets: rxPackets.value,
			tx_packets: txPackets.value,
			rx_errors: rxErrors.value,
			tx_errors: txErrors.value,
			rx_dropped: rxDropped.value,
			tx_dropped: txDropped.value
		},
		history: [],
		gone: false
	};
}

function updateCard(row, entry) {
	var counters = entry.counters || {};
	var rates = entry.rates || {};

	row.rxRate.textContent = helpers.rateLabel(rates.rx != null ? rates.rx : 0);
	row.txRate.textContent = helpers.rateLabel(rates.tx != null ? rates.tx : 0);

	row.fields.rx_bytes.textContent = counterValue(counters.rx_bytes, helpers.formatBytes);
	row.fields.tx_bytes.textContent = counterValue(counters.tx_bytes, helpers.formatBytes);
	row.fields.rx_packets.textContent = counterValue(counters.rx_packets, helpers.formatCount);
	row.fields.tx_packets.textContent = counterValue(counters.tx_packets, helpers.formatCount);
	row.fields.rx_errors.textContent = counterValue(counters.rx_errors, helpers.formatCount);
	row.fields.tx_errors.textContent = counterValue(counters.tx_errors, helpers.formatCount);
	row.fields.rx_dropped.textContent = counterValue(counters.rx_dropped, helpers.formatCount);
	row.fields.tx_dropped.textContent = counterValue(counters.tx_dropped, helpers.formatCount);

	row.history.push({
		rx: rates.rx != null ? rates.rx : 0,
		tx: rates.tx != null ? rates.tx : 0
	});

	if (row.history.length > HISTORY)
		row.history.shift();

	var scaleMax = niceRateMax(historyMax(row.history));

	row.yMax.textContent = helpers.rateLabel(scaleMax);
	row.yMid.textContent = helpers.rateLabel(scaleMax / 2);
	row.yMin.textContent = helpers.rateLabel(0);
	row.rxLine.setAttribute('points', sparkPoints(row.history, 'rx', scaleMax));
	row.txLine.setAttribute('points', sparkPoints(row.history, 'tx', scaleMax));
}

function errorView() {
	return E('div', { 'class': 'sm-app' }, [
		E('div', { 'class': 'sm-header' }, [
			E('div', {}, [
				E('h2', { 'class': 'sm-title' }, _('Traffic Statistics'))
			])
		]),
		E('div', { 'class': 'sm-error' }, [
			E('strong', {}, _('Backend unavailable')),
			E('p', {}, _('Unable to load traffic statistics.')),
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
			api.bridges().catch(function() { return null; }),
			api.devices().catch(function() { return null; })
		]).then(function(results) {
			return {
				status: results[0],
				ports: results[1],
				bridges: results[2],
				devices: results[3]
			};
		});
	},

	render: function(data) {
		var status = data.status && data.status.status === 'ok' ? data.status.data : null;

		if (!status)
			return errorView();

		var portList = data.ports && data.ports.status === 'ok' ? data.ports.data.ports : [];
		var ethernetList = data.ports && data.ports.status === 'ok' ? (data.ports.data.ethernet || []) : [];
		var bridgeList = data.bridges && data.bridges.status === 'ok' ? data.bridges.data.bridges : [];
		var deviceData = data.devices && data.devices.status === 'ok' ? data.devices.data : null;
		var targets = [];
		var wirelessTargets = [];
		var targetNames = {};
		var fallback = false;

		// Wireless interfaces are bridge members, not switch ports. They get
		// their own section so they are never counted in the switch port total.
		((deviceData && deviceData.otherInterfaces) || []).forEach(function(iface) {
			if (iface.kind !== 'wireless')
				return;

			wirelessTargets.push({
				name: iface.name,
				label: iface.name,
				link: null,
				speed: null,
				wireless: true
			});
		});

		var wirelessNames = {};

		wirelessTargets.forEach(function(target) {
			wirelessNames[target.name] = true;
		});

		portList.forEach(function(port) {
			targetNames[port.name] = true;
			targets.push({
				name: port.name,
				label: port.label || port.name,
				link: port.link === true,
				speed: port.speed
			});
		});

		// Non-switch Ethernet MACs are real interfaces too, so the statistics
		// page monitors them alongside the switch ports. They keep their own
		// kernel counters and are never merged into a switch port total.
		ethernetList.forEach(function(iface) {
			if (targetNames[iface.name])
				return;

			targetNames[iface.name] = true;
			targets.push({
				name: iface.name,
				label: iface.name,
				link: iface.link === true,
				speed: iface.speed
			});
		});

		// On a board without switch ports the statistics page still has
		// something honest to show: the interfaces that make up existing
		// bridges. They are labelled as bridge members, never as switch ports.
		if (!targets.length) {
			fallback = true;

			var seen = {};

			bridgeList.forEach(function(bridge) {
				(bridge.ports || []).forEach(function(name) {
					if (seen[name] || wirelessNames[name])
						return;

					seen[name] = true;
					targets.push({ name: name, label: name, link: null, speed: null });
				});
			});
		}

		var children = [
			E('div', { 'class': 'sm-header' }, [
				E('div', {}, [
					E('h2', { 'class': 'sm-title' }, _('Traffic Statistics'))
				]),
				E('button', {
					'class': 'btn cbi-button',
					'type': 'button',
					'click': function() { window.location.reload(); }
				}, _('Refresh'))
			])
		];

		if (fallback) {
			children.push(E('div', { 'class': 'sm-notice' }, [
				E('strong', {}, _('No physical ports detected')),
				E('p', {}, _('Showing bridge member interfaces instead. Rates and counters come from the kernel.'))
			]));
		}

		if (!targets.length && !wirelessTargets.length) {
			children.push(E('div', { 'class': 'sm-empty' }, [
				E('div', { 'class': 'sm-empty-title' }, _('No interfaces to monitor')),
				E('div', { 'class': 'sm-muted' }, _('Create a bridge or connect a switch port.'))
			]));

			return E('div', { 'class': 'sm-app' }, children);
		}

		var liveNote = E('div', { 'class': 'sm-muted sm-live-note' }, _('Rates update every 2 seconds. Statistics are read-only.'));
		var switchGrid = E('div', { 'class': 'sm-grid sm-traffic-grid' }, '');
		var wirelessGrid = E('div', { 'class': 'sm-grid sm-traffic-grid' }, '');
		var rows = {};
		var names = [];

		targets.forEach(function(target) {
			var row = makeCard(target);

			rows[target.name] = row;
			row.grid = switchGrid;
			names.push(target.name);
			switchGrid.appendChild(row.card);
		});

		children.push(liveNote);

		if (targets.length) {
			children.push(E('h3', { 'class': 'sm-section-title' }, _('Ethernet interfaces')));
			children.push(switchGrid);
		}

		if (wirelessTargets.length) {
			children.push(E('h3', { 'class': 'sm-section-title' }, _('Wireless interfaces')));
			children.push(E('div', { 'class': 'sm-notice' }, [
				E('strong', {}, _('Read-only')),
				E('p', {}, _('Wireless interfaces are bridge members, not switch ports. Their counters come from the kernel and are not included in the switch port totals.'))
			]));

			wirelessTargets.forEach(function(target) {
				var row = makeCard(target);

				rows[target.name] = row;
				row.grid = wirelessGrid;
				names.push(target.name);
				wirelessGrid.appendChild(row.card);
			});

			children.push(wirelessGrid);
		}

		var root = E('div', { 'class': 'sm-app' }, children);
		var stopped = false;
		var timer = null;

		function schedule(delay) {
			if (!stopped && timer == null)
				timer = window.setTimeout(tick, delay);
		}

		function tick() {
			timer = null;

			if (stopped)
				return;

			if (!document.body.contains(root)) {
				stopped = true;
				return;
			}

			if (document.hidden) {
				schedule(REFRESH_MS);
				return;
			}

			api.statistics(names).then(function(reply) {
				if (stopped || !reply || reply.status !== 'ok') {
					liveNote.textContent = _('Unable to refresh statistics.');
					return;
				}

				liveNote.textContent = _('Rates update every 2 seconds. Statistics are read-only.');

				var present = {};

				(reply.data.ports || []).forEach(function(entry) {
					var row = rows[entry.name];

					if (!row)
						return;

					present[entry.name] = true;

					if (row.gone) {
						row.gone = false;
						row.grid.appendChild(row.card);
					}

					updateCard(row, entry);
				});

				Object.keys(rows).forEach(function(name) {
					var row = rows[name];

					if (present[name] || row.gone)
						return;

					// The interface disappeared (removed, renamed or gone down).
					// Drop its history so a later re-appearance starts clean.
					row.gone = true;
					row.history = [];
					row.rxLine.setAttribute('points', '');
					row.txLine.setAttribute('points', '');
					row.rxRate.textContent = '—';
					row.txRate.textContent = '—';

					if (row.card.parentNode)
						row.card.parentNode.removeChild(row.card);
				});
			}).catch(function() {
				liveNote.textContent = _('Unable to refresh statistics.');
			}).then(function() {
				schedule(REFRESH_MS);
			});
		}

		// Populate counters immediately; the first sample only establishes the
		// rate baseline, so the first measured rate appears one interval later.
		schedule(0);

		return root;
	}
});
