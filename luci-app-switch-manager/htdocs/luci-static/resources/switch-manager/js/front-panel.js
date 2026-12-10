'use strict';

// Graphical front-panel overview of the detected switch ports. It is a quick
// status read only: link, negotiated speed, bridge membership and VLAN
// membership. Details and controls stay on Port Management.
//
// The layout is a wrapping row of equal-width port tiles, so one port and
// twenty-four ports are both rendered without a fixed-width assumption.

'require baseclass';
'require switch-manager.js.helpers as helpers';

function speedText(port) {
	return port.speed != null && port.speed > 0
		? helpers.speedLabel(port.speed)
		: _('Not detected');
}

// Compact VLAN membership. `*` marks the untagged/PVID VLAN, matching the
// matrix's PVID indicator without repeating the full keyword on every tile.
function vlanText(port) {
	var list = Array.isArray(port.vlans) ? port.vlans : [];
	var parts = [];

	list.forEach(function(entry) {
		if (entry == null || entry.vlan == null)
			return;

		parts.push(entry.pvid ? entry.vlan + '*' : String(entry.vlan));
	});

	return parts.length ? parts.join(', ') : null;
}

function portTile(port) {
	var vlans = vlanText(port);
	var duplex = helpers.duplexLabel(port.duplex);

	return E('div', {
		'class': 'sm-fp-port ' + (port.link ? 'sm-fp-up' : 'sm-fp-down'),
		'title': [
			port.name,
			port.link ? _('Connected') : _('Disconnected'),
			duplex || ''
		].filter(function(part) { return part != null && part !== ''; }).join(' · ')
	}, [
		E('span', {
			'class': 'sm-fp-led ' + (port.link ? 'sm-fp-led-up' : 'sm-fp-led-down'),
			'aria-hidden': 'true'
		}),
		E('span', { 'class': 'sm-fp-label' }, port.label || port.name),
		E('span', { 'class': 'sm-fp-name' }, port.name),
		E('span', { 'class': 'sm-fp-speed' }, speedText(port)),
		E('span', { 'class': 'sm-fp-bridge' }, port.bridge || '—'),
		vlans ? E('span', { 'class': 'sm-fp-vlans' },
			_('VLANs') + ': ' + vlans) : E('span')
	]);
}

function build(ports) {
	if (!Array.isArray(ports) || !ports.length)
		return null;

	return E('div', { 'class': 'sm-card sm-frontpanel' }, [
		E('div', { 'class': 'sm-card-head' }, [
			E('strong', {}, _('Front panel')),
			E('span', { 'class': 'sm-muted' }, _('%s ports').format(ports.length))
		]),
		E('div', { 'class': 'sm-fp-row' }, ports.map(portTile))
	]);
}

return baseclass.extend({
	build: build
});
