'use strict';

// Cards for Ethernet MACs that are not part of the DSA switch. Shared by the
// overview and port management pages so the two views describe these
// interfaces in exactly the same way. The overview renders them without
// controls; port management passes the administrative-state and MTU buttons.

'require baseclass';
'require switch-manager.js.helpers as helpers';

function dot(up) {
	return E('span', {
		'class': 'sm-dot ' + (up ? 'sm-dot-up' : 'sm-dot-down'),
		'aria-hidden': 'true'
	});
}

function adminLabel(eth) {
	if (eth.adminUp === false)
		return _('Disabled');

	if (eth.adminUp === true)
		return _('Enabled');

	return null;
}

function badge(text, tone) {
	return E('span', { 'class': 'sm-badge' + (tone ? ' sm-badge-' + tone : '') }, text);
}

function bytes(value) {
	return helpers.formatBytes(value) || _('Not detected');
}

function card(eth, cards, actions, compact) {
	var counters = eth.counters || {};
	var dotNode = dot(eth.link);
	var badgeNode = badge(eth.link ? _('Connected') : _('Disconnected'),
		eth.link ? 'ok' : 'muted');
	var linkNode = E('span', { 'class': eth.link ? 'sm-ok' : 'sm-muted' },
		eth.link ? _('Connected') : _('Disconnected'));
	var adminNode = E('span', {}, adminLabel(eth) || _('Not detected'));
	var speedNode = E('span', {}, helpers.speedLabel(eth.speed));
	var duplexNode = E('span', {}, helpers.duplexLabel(eth.duplex) || _('Not detected'));
	var rxNode = E('span', {}, bytes(counters.rx_bytes));
	var txNode = E('span', {}, bytes(counters.tx_bytes));

	if (cards) {
		cards[eth.name] = {
			dot: dotNode,
			badge: badgeNode,
			link: linkNode,
			speed: speedNode,
			duplex: duplexNode,
			rx: rxNode,
			tx: txNode
		};
	}

	// The overview uses the compact form so these cards carry exactly the
	// same fields as the switch-port cards beside them: link, speed, duplex
	// and bridge. Port management keeps administrative state, MTU and the
	// byte counters because it offers the controls.
	var values = [];

	if (!compact)
		values.push(E('span', {}, _('Administrative state')), adminNode);

	values.push(
		E('span', {}, _('Link status')), linkNode,
		E('span', {}, _('Speed')), speedNode,
		E('span', {}, _('Duplex')), duplexNode);

	if (!compact)
		values.push(
			E('span', {}, _('MTU')),
			E('span', {}, eth.mtu != null ? String(eth.mtu) : _('Not detected')));

	values.push(
		E('span', {}, _('Bridge')),
		E('span', {}, eth.bridge || _('Not detected')));

	if (!compact)
		values.push(
			E('span', {}, _('RX bytes')), rxNode,
			E('span', {}, _('TX bytes')), txNode);

	// The compact overview card shows link state once, in the key/value grid,
	// matching the switch-port cards. The status badge stays on Port
	// Management, where the card carries the controls.
	var head = [
		dotNode,
		E('strong', {}, eth.name),
		E('span', { 'class': 'sm-muted' }, eth.driver || '')
	];

	if (!compact)
		head.push(badgeNode);

	var rows = [
		E('div', { 'class': 'sm-port-head' }, head),
		E('div', { 'class': 'sm-kv' }, values)
	];

	if (actions && actions.length)
		rows.push(E('div', { 'class': 'sm-card-actions' }, actions));

	return E('div', { 'class': 'sm-card sm-port sm-ethernet' }, rows);
}

// Update only the dynamic cells; MTU, bridge and driver stay as loaded.
function applyLive(cards, list) {
	for (var i = 0; i < (list || []).length; i++) {
		var state = list[i];
		var refs = cards[state.name];

		if (!refs)
			continue;

		refs.dot.className = 'sm-dot ' + (state.link ? 'sm-dot-up' : 'sm-dot-down');
		refs.badge.textContent = state.link ? _('Connected') : _('Disconnected');
		refs.badge.className = 'sm-badge' + (state.link ? ' sm-badge-ok' : ' sm-badge-muted');
		refs.link.textContent = state.link ? _('Connected') : _('Disconnected');
		refs.link.className = state.link ? 'sm-ok' : 'sm-muted';
		refs.speed.textContent = helpers.speedLabel(state.speed);
		refs.duplex.textContent = helpers.duplexLabel(state.duplex) || _('Not detected');

		var counters = state.counters || {};

		refs.rx.textContent = bytes(counters.rx_bytes);
		refs.tx.textContent = bytes(counters.tx_bytes);
	}
}

return baseclass.extend({
	card: card,
	applyLive: applyLive
});
