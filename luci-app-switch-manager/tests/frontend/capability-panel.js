'use strict';

// Capability panel visibility test.
//
// The overview only shows the collapsible capability panel when something
// needs attention: a required runtime dependency is missing, a detected
// switching provider is read-only, or a bridge feature is not confirmed.
// Optional pieces (ustp, ethtool, the bridge tool, vendor providers) and the
// absence of a DSA switch are normal configurations and must not reveal the
// panel by themselves.

const fs = require('fs');
const path = require('path');

function translate(s) {
	return Object.assign(new String(s), {
		format: (...args) => {
			let i = 0;
			return String(s).replace(/%s/g, () => args[i++]);
		}
	});
}

function E(tag, attrs, children) {
	if (typeof attrs === 'function' || attrs == null || Array.isArray(attrs) || typeof attrs !== 'object')
		children = attrs, attrs = null;

	return {
		tag,
		attrs: attrs || {},
		children: children == null ? [] : (Array.isArray(children) ? children : [ children ])
	};
}

const source = fs.readFileSync(
	path.join(__dirname, '../../htdocs/luci-static/resources/switch-manager/js/capability-panel.js'),
	'utf8');

const factory = new Function('baseclass', 'E', '_', source);
const panel = factory({ extend: (o) => o }, E, translate);

function supported(evidence) {
	return { state: 'supported', confidence: 'high', evidence: evidence || 'ip:observed' };
}

function unknown(evidence) {
	return { state: 'unknown', confidence: 'low', evidence: evidence || 'not observed' };
}

function unsupported(evidence) {
	return { state: 'unsupported', confidence: 'high', evidence: evidence || 'absent' };
}

function healthy() {
	return {
		global: {
			dsa: supported('sysfs:phys_switch_id'),
			vlanFiltering: supported('ip:linkinfo.vlan_filtering'),
			stp: supported('ip:linkinfo.stp_state'),
			rstp: unsupported('kernel bridge: STP only'),
			igmpSnooping: supported('ip:linkinfo.mcast_snooping'),
			portIsolation: supported('sysfs:brport/isolated')
		},
		bridges: {
			'br-lan': {
				vlanFiltering: supported(),
				stp: supported(),
				rstp: unsupported('kernel bridge: STP only'),
				igmpSnooping: supported(),
				portIsolation: supported()
			}
		},
		providers: [
			{ name: 'dsa', available: true, reason: null },
			{ name: 'ip', available: true },
			{ name: 'rtnl', available: true },
			{ name: 'ubus.network.device', available: true },
			{ name: 'ethtool', available: true },
			{ name: 'bridge', available: false },
			{ name: 'ustp', available: false, daemon: false },
			{ name: 'vendor', available: false, providers: [] }
		],
		switching: [
			{ id: 'dsa', name: 'Linux DSA', available: true, switchDetected: true, readOnly: false },
			{ id: 'ssdk', name: 'Qualcomm SSDK', available: false, switchDetected: false, readOnly: true }
		]
	};
}

function clone(value) {
	return JSON.parse(JSON.stringify(value));
}

let failures = 0;

function fail(message) {
	console.error('FAIL ' + message);
	failures++;
}

function expectNull(caps, label) {
	if (panel.build(caps) !== null)
		fail(label + ': panel should be hidden');
}

function expectShown(caps, label) {
	const node = panel.build(caps);

	if (!node || node.tag !== 'details')
		fail(label + ': panel should be shown');
}

// Normal DSA device without the optional ustp daemon: plenty of optional
// pieces are absent (ustp, bridge, vendor, SSDK read-only descriptor), but
// nothing is wrong, so the panel stays out of the overview.
expectNull(healthy(), 'healthy device without ustp');

// With ustp running everything is supported; still hidden.
{
	const caps = healthy();

	caps.global.rstp = supported('ustp:/sbin/bridge-stp');
	caps.providers.find((p) => p.name === 'ustp').available = true;
	caps.providers.find((p) => p.name === 'ustp').daemon = true;
	caps.bridges['br-lan'].rstp = supported('ustp:/sbin/bridge-stp+running');
	expectNull(caps, 'fully supported device');
}

// A board without a DSA switch has its own "No switch detected" notice.
{
	const caps = healthy();

	caps.global.dsa = unsupported('sysfs:phys_switch_id absent');
	expectNull(caps, 'non-DSA board');
}

// No bridges configured: bridge features are unknown with evidence "no bridge"
// and that is normal rather than a failure.
{
	const caps = healthy();

	caps.bridges = {};
	caps.global.vlanFiltering = unknown('no bridge');
	caps.global.stp = unknown('no bridge');
	caps.global.igmpSnooping = unknown('no bridge');
	caps.global.portIsolation = unknown('no bridge');
	expectNull(caps, 'no bridges configured');
}

// Missing or malformed responses never render anything.
expectNull(null, 'null capabilities');
expectNull({}, 'empty capabilities');

// Missing required runtime dependency: show.
{
	const caps = healthy();

	caps.providers.find((p) => p.name === 'ip').available = false;
	expectShown(caps, 'ip missing');
}

// A detected read-only switching provider: show.
{
	const caps = healthy();

	caps.switching[1].available = true;
	caps.switching[1].switchDetected = true;
	expectShown(caps, 'read-only switch provider');
}

// An unconfirmed bridge feature while bridges exist: show.
for (const feature of [ 'vlanFiltering', 'stp', 'igmpSnooping', 'portIsolation' ]) {
	const caps = healthy();

	caps.global[feature] = unknown('ip:linkinfo field absent');
	expectShown(caps, feature + ' unknown with a bridge');
}

// The shown panel still contains its summary and the observed evidence.
{
	const caps = healthy();

	caps.providers.find((p) => p.name === 'ip').available = false;

	const node = panel.build(clone(caps));
	const text = JSON.stringify(node);

	if (!text.includes('Capabilities'))
		fail('shown panel has no Capabilities summary');

	if (!text.includes('ip:linkinfo.vlan_filtering'))
		fail('shown panel lost its evidence rows');
}

if (failures) {
	console.error('capability panel: %d failure(s)', failures);
	process.exit(1);
}

console.log('capability panel: OK');
