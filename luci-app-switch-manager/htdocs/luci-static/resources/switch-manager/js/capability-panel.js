'use strict';

// Collapsible capability panel for the overview page. It renders only what the
// backend actually observed: a feature without positive evidence is shown as
// unknown, never as working.

'require baseclass';

function badge(text, tone) {
	return E('span', { 'class': 'sm-badge' + (tone ? ' sm-badge-' + tone : '') }, text);
}

function stateLabel(feature) {
	// LuCI merges every installed package's catalog into one global lookup and
	// the first loaded archive wins, so a bare "Supported" key can resolve to
	// another package's translation. The context makes these state labels
	// resolve against this application's own msgctxt entries instead.
	if (!feature)
		return _('Unknown', 'switch-manager');

	if (feature.state === 'supported')
		return _('Supported', 'switch-manager');

	if (feature.state === 'unsupported')
		return _('Unsupported', 'switch-manager');

	return _('Unknown', 'switch-manager');
}

function stateTone(feature) {
	return feature && feature.state === 'supported' ? 'ok' : 'muted';
}

function featureRow(label, feature, id) {
	var evidence = feature && feature.evidence ? feature.evidence : '';

	return E('div', { 'class': 'sm-caps-row', 'data-feature': id }, [
		E('span', { 'class': 'sm-caps-label' }, label),
		badge(stateLabel(feature), stateTone(feature)),
		evidence ? E('span', { 'class': 'sm-caps-evidence' }, evidence) : E('span')
	]);
}

// Labels are built at render time so translation happens after the LuCI
// locale is loaded (the same pattern as the shared error messages).
function globalFeatures() {
	return [
		[ 'dsa', _('DSA switch') ],
		[ 'vlanFiltering', _('VLAN filtering') ],
		[ 'stp', _('STP') ],
		[ 'rstp', _('RSTP') ],
		[ 'igmpSnooping', _('IGMP snooping') ],
		[ 'portIsolation', _('Port isolation') ]
	];
}

function bridgeFeatures() {
	return [
		[ 'vlanFiltering', _('VLAN filtering') ],
		[ 'stp', _('STP') ],
		[ 'rstp', _('RSTP') ],
		[ 'igmpSnooping', _('IGMP snooping') ],
		[ 'portIsolation', _('Port isolation') ]
	];
}

function bridgeTable(bridges) {
	var names = Object.keys(bridges).sort();
	var features = bridgeFeatures();
	var head = [ E('th', {}, _('Bridge')) ];

	features.forEach(function(entry) {
		head.push(E('th', {}, entry[1]));
	});

	var rows = names.map(function(name) {
		var caps = bridges[name] || {};
		var cells = [ E('td', { 'class': 'sm-caps-bridge' }, name) ];

		features.forEach(function(entry) {
			var feature = caps[entry[0]];

			// The label is reused by the stacked mobile layout, where the
			// table header is not shown.
			cells.push(E('td', { 'data-label': entry[1] },
				badge(stateLabel(feature), stateTone(feature))));
		});

		return E('tr', {}, cells);
	});

	return E('div', { 'class': 'sm-caps-scroll' }, [
		E('table', { 'class': 'sm-caps-table' }, [
			E('thead', {}, [ E('tr', {}, head) ]),
			E('tbody', {}, rows)
		])
	]);
}

function providerRow(provider) {
	var detected = provider && provider.switchDetected === true;
	var available = provider && provider.available === true;
	var label = detected ? _('Detected') : (available ? _('Available') : _('Unavailable'));
	var tone = (detected || available) ? 'ok' : 'muted';

	return E('div', { 'class': 'sm-caps-row' }, [
		E('span', { 'class': 'sm-caps-label' }, provider && provider.name ? provider.name : provider.id),
		badge(label, tone),
		provider && provider.readOnly ? badge(_('Read-only'), 'muted') : E('span'),
		provider && provider.reason
			? E('span', { 'class': 'sm-caps-evidence' }, provider.reason)
			: E('span')
	]);
}

function dependencyRow(item) {
	var available = item && item.available === true;
	var extra = '';

	if (item && Array.isArray(item.providers) && item.providers.length)
		extra = ' (' + item.providers.join(', ') + ')';

	return E('div', { 'class': 'sm-caps-row' }, [
		E('span', { 'class': 'sm-caps-label' }, (item && item.name ? item.name : '') + extra),
		badge(available ? _('Available') : _('Missing'), available ? 'ok' : 'muted')
	]);
}

function section(title, build) {
	var body = build();

	return [
		E('h4', { 'class': 'sm-caps-sub' }, title),
		body
	];
}

// The overview stays clean on a healthy device: the panel is only built when
// something needs attention. Optional pieces (ethtool, ustp, the bridge tool,
// vendor providers), an unsupported RSTP without ustp and a board without a
// DSA switch are all normal configurations with their own notices or form
// hints, so they must not reveal the panel by themselves.
var REQUIRED_PROVIDERS = { 'ip': true, 'rtnl': true, 'ubus.network.device': true };
var BRIDGE_FEATURES = [ 'vlanFiltering', 'stp', 'igmpSnooping', 'portIsolation' ];

function needsAttention(caps) {
	var i;
	var providers = Array.isArray(caps.providers) ? caps.providers : [];

	for (i = 0; i < providers.length; i++) {
		var provider = providers[i];

		if (provider && REQUIRED_PROVIDERS[provider.name] === true && provider.available !== true)
			return true;
	}

	var switching = Array.isArray(caps.switching) ? caps.switching : [];

	for (i = 0; i < switching.length; i++) {
		var entry = switching[i];

		// The SSDK descriptor is always listed and marked read-only even when
		// SSDK is not installed; only a provider that actually detected a
		// switch is worth surfacing here.
		if (entry && entry.switchDetected === true && entry.readOnly === true)
			return true;
	}

	if (caps.bridges && typeof caps.bridges === 'object' && Object.keys(caps.bridges).length) {
		var global = caps.global || {};

		for (i = 0; i < BRIDGE_FEATURES.length; i++) {
			var feature = global[BRIDGE_FEATURES[i]];

			if (!feature || feature.state !== 'supported')
				return true;
		}
	}

	return false;
}

function build(caps) {
	if (!caps || typeof caps !== 'object' || !needsAttention(caps))
		return null;

	var children = [];

	if (caps.global) {
		var global = caps.global;

		globalFeatures().forEach(function(entry) {
			children.push(featureRow(entry[1], global[entry[0]], entry[0]));
		});
	}

	if (caps.bridges && Object.keys(caps.bridges).length) {
		children = children.concat(section(_('Per-bridge features'), function() {
			return bridgeTable(caps.bridges);
		}));
	}

	if (Array.isArray(caps.switching) && caps.switching.length) {
		children = children.concat(section(_('Switching providers'), function() {
			return E('div', {}, caps.switching.map(providerRow));
		}));
	}

	if (Array.isArray(caps.providers) && caps.providers.length) {
		var deps = caps.providers.filter(function(item) {
			// `dsa` here means "DSA sysfs evidence absent", which the DSA
			// feature row already reports; listing it as a runtime dependency
			// would suggest a missing tool.
			return item && item.name !== 'dsa';
		});

		if (deps.length)
			children = children.concat(section(_('Runtime dependencies'), function() {
				return E('div', {}, deps.map(dependencyRow));
			}));
	}

	if (!children.length)
		return null;

	return E('details', { 'class': 'sm-caps' }, [
		E('summary', {}, [
			_('Capabilities'),
			E('span', { 'class': 'sm-caps-hint' }, _('Detected features and runtime dependencies'))
		]),
		E('div', { 'class': 'sm-caps-body' }, children)
	]);
}

return baseclass.extend({
	build: build
});
