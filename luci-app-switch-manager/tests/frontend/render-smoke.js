'use strict';

// Frontend render smoke test for the overview (including port details) and the
// remaining views.
//
// The views are authored as LuCI JS modules; this harness supplies the small
// set of globals a view uses at render time and exercises both the normal and
// the backend-unavailable paths. It catches type errors in the views without a
// browser.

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

	const node = {
		tag, attrs: attrs || {}, children: children == null ? [] : children, style: {},
		parentNode: null, textContent: '',
		addEventListener() {}, querySelector() { return null; },
		setAttribute(name, value) { node.attrs[name] = value; },
		appendChild(child) { child.parentNode = node; node.children.push(child); },
		removeChild(child) {
			const index = node.children.indexOf(child);
			if (index >= 0) node.children.splice(index, 1);
			child.parentNode = null;
		},
		get firstChild() { return Array.isArray(node.children) && node.children.length ? node.children[0] : null; }
	};

	if (!Array.isArray(node.children))
		node.children = [ node.children ];

	return node;
}

function nodeNS(tag) {
	return E(tag, {}, []);
}

const documentStub = {
	head: { appendChild() {} },
	body: { contains: () => true },
	hidden: false,
	addEventListener() {},
	removeEventListener() {},
	querySelector: () => null,
	createElementNS: (ns, tag) => nodeNS(tag),
	createElement: (tag) => E(tag, {}, [])
};

global._ = translate;
// The shared modules are loaded as plain functions below and reach for the
// same LuCI globals the views receive as factory parameters.
global.E = E;

function loadModule(name, params, args) {
	const source = fs.readFileSync(
		path.join(__dirname, '../../htdocs/luci-static/resources/switch-manager/js/', name),
		'utf8');

	return new Function(...params, source)(...args);
}

function loadView(name, deps) {
	const source = fs.readFileSync(
		path.join(__dirname, '../../htdocs/luci-static/resources/view/switch-manager/', name),
		'utf8');

	const factory = new Function('view', 'E', '_', 'L', 'document', 'api', 'helpers', 'dialog',
		'pending', 'flow', 'window', 'capabilities', 'notices', 'ethernet', 'live',
		'capabilityPanel', 'frontPanel', source);

	return factory({ extend: (o) => o }, E, translate,
		{ resource: (p) => '/luci-static/resources/' + p }, documentStub,
		deps.api, deps.helpers, deps.dialog, pendingStub, flowStub,
		deps.window || { setTimeout: () => 0, clearTimeout: () => {},
			setInterval: () => 0, clearInterval: () => {} },
		capabilitiesStub, noticesStub, ethernetStub, liveStub, capabilityPanelStub,
		frontPanelStub);
}

function texts(node, out) {
	out = out || [];

	if (node == null)
		return out;

	if (Array.isArray(node)) {
		node.forEach((n) => texts(n, out));
		return out;
	}

	if (typeof node === 'object' && node.tag) {
		if (node.textContent)
			out.push(String(node.textContent));

		if (node.children && !Array.isArray(node.children) && typeof node.children === 'object' && node.children.tag)
			texts(node.children, out);
		else
			texts(node.children, out);
		return out;
	}

	out.push(String(node));
	return out;
}

function check(label, rendered, expectations, absent) {
	const flat = texts(rendered).join(' ');
	let failed = 0;

	for (const expected of expectations) {
		if (!flat.includes(expected)) {
			console.error(`FAIL ${label} missing: ${expected}`);
			failed++;
		}
	}

	for (const unexpected of absent || []) {
		if (flat.includes(unexpected)) {
			console.error(`FAIL ${label} unexpected: ${unexpected}`);
			failed++;
		}
	}

	return failed;
}

function checkOrder(label, rendered, sequence) {
	const flat = texts(rendered).join(' ');
	let last = -1;

	for (const item of sequence) {
		const at = flat.indexOf(item);

		if (at < 0 || at < last) {
			console.error(`FAIL ${label} order: ${item}`);
			return 1;
		}

		last = at;
	}

	return 0;
}

const api = {
	status: () => Promise.resolve(null),
	devices: () => Promise.resolve(null),
	bridges: () => Promise.resolve(null),
	ports: () => Promise.resolve(null),
	portDetails: () => Promise.resolve(null)
};

const helpers = {
	speedLabel: (s) => s == null ? 'Not detected' : (s >= 1000 ? `${s / 1000} Gbit/s` : `${s} Mbit/s`),
	duplexLabel: (d) => d === 'full' ? 'Full duplex' : (d === 'half' ? 'Half duplex' : null),
	rateLabel: (b) => b == null ? 'Not detected'
		: (b >= 1000 ? `${(b / 1000).toFixed(1)} KB/s` : `${b} B/s`),
	formatBytes: (v) => {
		let n = typeof v === 'number' ? v : parseInt(v, 10);
		if (v == null || !isFinite(n) || n < 0) return null;
		const units = [ 'B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB' ];
		let i = 0;
		while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
		return (i === 0 ? String(n) : n.toFixed(n >= 100 ? 0 : n >= 10 ? 1 : 2)) + ' ' + units[i];
	},
	formatCount: (v) => {
		let n = typeof v === 'number' ? v : parseInt(v, 10);
		if (v == null || !isFinite(n) || n < 0) return null;
		return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
	}
};

const dialog = { open: () => ({ close: () => {} }), close: () => {} };
const pendingStub = { banner: (p) => E('div', { 'class': 'sm-pending' },
	[ 'pending confirmation', 'Confirm', 'Rollback' ]) };
const flowStub = { apply: () => Promise.resolve() };

const capabilitiesStub = loadModule('capabilities.js', [ 'baseclass' ], [ { extend: (o) => o } ]);
const noticesStub = loadModule('notices.js',
	[ 'baseclass', 'E', '_', 'capabilities' ],
	[ { extend: (o) => o }, E, translate, capabilitiesStub ]);
const ethernetStub = loadModule('ethernet.js',
	[ 'baseclass', 'helpers' ],
	[ { extend: (o) => o }, helpers ]);
const liveStub = loadModule('live.js',
	[ 'baseclass', 'api', 'window', 'document' ],
	[ { extend: (o) => o }, { live: () => Promise.resolve(null) },
	  { setTimeout: () => 0, clearTimeout: () => {} }, documentStub ]);
const capabilityPanelStub = loadModule('capability-panel.js', [ 'baseclass' ],
	[ { extend: (o) => o } ]);
const frontPanelStub = loadModule('front-panel.js', [ 'baseclass', 'helpers' ],
	[ { extend: (o) => o }, helpers ]);
const overview = loadView('overview.js', { api, helpers, dialog });
const portsView = loadView('ports.js', { api, helpers, dialog });
const bridges = loadView('bridges.js', { api, helpers, dialog });
const vlans = loadView('vlans.js', { api, helpers, dialog });
const statistics = loadView('statistics.js', { api, helpers, dialog });
const isolation = loadView('isolation.js', { api, helpers, dialog });

let failures = 0;

const dsaNone = { status: 'ok', data: { switching: [
	{ id: 'dsa', name: 'Linux DSA', switchDetected: false, status: 'not_detected', readOnly: false }
] } };

const ssdkReadOnly = { status: 'ok', data: { switching: [
	{ id: 'ssdk', name: 'Qualcomm SSDK', switchDetected: true, status: 'ok', readOnly: true }
] } };

const overviewFixture = {
	status: {
		status: 'ok',
		data: {
			release: { model: 'Spectrum SBE1V1K', description: 'OpenWrt SNAPSHOT' },
			devices: 0,
			ports: { total: 0, up: 0, down: 0 },
			bridges: 1,
			vlans: 0,
			traffic: { rx: 2048, tx: 1024, rx_bytes: 4096, tx_bytes: 2048, ports: 2, elapsed: 2000 },
			warnings: [ 'no_switch' ]
		}
	},
	devices: { status: 'ok', data: { devices: [] } },
	capabilities: dsaNone,
	bridges: {
		status: 'ok',
		data: {
			bridges: [ {
				name: 'br-lan', up: true, vlanFiltering: false,
				stp: { enabled: false }, ports: [ 'eth0', 'eth2', 'eth3' ]
			} ]
		}
	},
	ports: { status: 'ok', data: { ports: [] } }
};

failures += check('overview', overview.render(overviewFixture),
	[ 'Switch overview', 'No switch detected', 'br-lan', 'eth2',
	  'RX traffic', 'TX traffic', '4.00 KiB', '2.0 KB/s' ],
	[ 'No bridge detected', 'Switch Manager', 'Spectrum SBE1V1K', 'OpenWrt SNAPSHOT' ]);

const readOnlyOverview = overview.render({
	status: overviewFixture.status,
	devices: overviewFixture.devices,
	bridges: overviewFixture.bridges,
	ports: { status: 'ok', data: { ports: [ { name: 'eth0', label: 'wan', link: true } ] } },
	capabilities: ssdkReadOnly
});

failures += check('overview read-only provider', readOnlyOverview,
	[ 'Read-only switch provider', 'Qualcomm SSDK reports switch hardware',
	  'Linux bridges and UCI' ], [ 'No switch detected' ]);

// The read-only provider notice is shown on the overview page only; the other
// pages stay uncluttered and refer to it from there.
failures += checkOrder('overview read-only provider placement', readOnlyOverview,
	[ 'Switch overview', 'Read-only switch provider', 'Detected switches', 'Switch ports' ]);

failures += check('overview error', overview.render({ status: null, devices: null, bridges: null, ports: null }),
	[ 'Backend unavailable' ]);

failures += check('overview pending', overview.render({
	status: { status: 'ok', data: {
		devices: 1, ports: { total: 0, up: 0, down: 0 }, bridges: 0, vlans: 0,
		pending: { token: 'abc', action: 'port.state', name: 'eth3', remaining: 30 }
	} },
	devices: null, bridges: null, ports: null, capabilities: null
}), [ 'pending confirmation', 'Confirm', 'Rollback' ]);

const portsFixture = {
	status: { status: 'ok', data: { devices: 1, ports: { total: 2, up: 1, down: 1 }, warnings: [] } },
	ports: {
		status: 'ok',
		data: {
			ports: [ {
				name: 'lan1', label: 'lan1', link: true, speed: 1000, duplex: 'full',
				autoneg: true, mtu: 1500, bridge: 'br-lan',
				vlans: [ { vlan: 1, pvid: true }, { vlan: 10, tagged: true } ]
			}, {
				name: 'lan2', label: 'lan2', link: false, speed: null, duplex: null,
				autoneg: null, mtu: 1500, bridge: null, vlans: []
			} ]
		}
	},
	devices: { status: 'ok', data: { devices: [], otherInterfaces: [] } },
	capabilities: dsaNone
};

// The overview is a status page: it shows link, speed, duplex and bridge for
// each switch port and leaves details and controls to Port Management.
failures += check('overview port details', overview.render(portsFixture),
	[ 'Switch overview', 'Front panel', 'Switch ports', 'lan1', 'lan2', 'Connected',
	  'Disconnected', '1 Gbit/s', 'Full duplex', 'br-lan' ],
	[ 'Port Management', 'Read-only switch provider', 'Auto-negotiation' ]);

// Port Management carries the administrative state, link detail and the
// enable/disable control.
failures += check('ports port details', portsView.render(portsFixture),
	[ 'Port Management', 'Switch ports', 'lan1', 'lan2', 'Details',
	  'Connected', 'Disconnected', '1 Gbit/s', 'Full duplex',
	  'Auto-negotiation', 'MTU', '1, 10' ],
	[ 'Switch overview', 'Read-only switch provider' ]);

// Administrative state controls appear only when the backend reports sysfs
// flags for the port. A management port and a disabled port are rendered.
function adminPortFixture(adminUp, extra) {
	return {
		status: { status: 'ok', data: { devices: 1, ports: { total: 1, up: 1, down: 0 }, warnings: [] } },
		ports: {
			status: 'ok',
			data: {
				ports: [ Object.assign({
					name: 'eth0', label: 'lan1', link: adminUp, adminUp: adminUp,
					capabilities: { adminState: 'supported' }, vlans: []
				}, extra || {}) ]
			}
		},
		devices: { status: 'ok', data: { devices: [], otherInterfaces: [] } },
		capabilities: dsaNone
	};
}

failures += check('ports port admin enabled', portsView.render(adminPortFixture(true, { management: true })),
	[ 'Administrative state', 'Enabled', 'Disable' ], []);

failures += check('ports port admin disabled', portsView.render(adminPortFixture(false)),
	[ 'Administrative state', 'Disabled', 'Enable' ], []);

failures += check('ports port admin unsupported', portsView.render({
	status: { status: 'ok', data: { devices: 1, ports: { total: 1, up: 1, down: 0 }, warnings: [] } },
	ports: { status: 'ok', data: { ports: [ {
		name: 'eth0', label: 'lan1', link: true, adminUp: true,
		capabilities: { adminState: 'unknown' }, vlans: []
	} ] } },
	devices: { status: 'ok', data: { devices: [], otherInterfaces: [] } },
	capabilities: dsaNone
}), [ 'Administrative state' ], [ 'Disable' ]);

const bridgesFixture = {
	status: { status: 'ok', data: { warnings: [ 'no_switch' ], pending: null } },
	bridges: {
		status: 'ok',
		data: {
			bridges: [ {
				name: 'br-lan', up: true, vlanFiltering: false, management: true,
				stp: { enabled: false }, ports: [ 'eth0' ]
			}, {
				name: 'br-iot', up: false, vlanFiltering: true, management: false,
				stp: { enabled: true }, ports: [ 'eth2', 'eth3' ]
			} ]
		}
	},
	ports: { status: 'ok', data: { ports: [ { name: 'eth2', label: 'lan2' } ] } }
};

failures += check('bridges', bridges.render(bridgesFixture),
	[ 'Bridge Management', 'br-lan', 'Management bridge', 'br-iot', 'Edit', 'Delete',
	  'Add bridge', 'VLAN filtering', 'STP' ],
	[ 'No bridges configured', 'Switch Manager' ]);

failures += check('bridges pending', bridges.render({
	status: { status: 'ok', data: {
		warnings: [], pending: { token: 'abc', action: 'bridge.create', name: 'br-test', remaining: 30 }
	} },
	bridges: { status: 'ok', data: { bridges: [] } },
	ports: { status: 'ok', data: { ports: [] } }
}), [ 'pending confirmation', 'Confirm', 'Rollback', 'No bridges configured' ]);

failures += check('bridges error', bridges.render({ status: null, bridges: null, ports: null }),
	[ 'Backend unavailable', 'Unable to load bridge information.' ]);

const vlansFixture = {
	status: { status: 'ok', data: { warnings: [], pending: null } },
	bridges: {
		status: 'ok',
		data: {
			bridges: [ {
				name: 'br-iot', up: true, vlanFiltering: true, management: false,
				stp: { enabled: false }, ports: [ 'eth2', 'eth3' ]
			} ]
		}
	},
	vlans: {
		status: 'ok',
		data: {
			devices: [ {
				device: 'br-iot', filtering: true, source: 'uci',
				ports: [ 'eth2', 'eth3' ],
				vlans: [ {
					vlan: 10,
					ports: { eth2: { tagged: true, pvid: false }, eth3: { tagged: false, pvid: true } }
				} ]
			} ]
		}
	},
	ports: { status: 'ok', data: { ports: [ { name: 'eth2', label: 'lan2' } ] } }
};

failures += check('vlans', vlans.render(vlansFixture),
	[ 'VLAN Management', 'VLAN matrix', 'br-iot', '10', 'Tagged', 'Untagged', 'PVID',
	  'Add VLAN', 'Apply changes' ],
	[ 'Switch Manager' ]);

failures += check('vlans runtime off', vlans.render({
	status: { status: 'ok', data: { pending: null } },
	bridges: { status: 'ok', data: { bridges: [ { name: 'br-lan', management: true, ports: [ 'eth0' ] } ] } },
	vlans: { status: 'ok', data: { devices: [ {
		device: 'br-lan', filtering: false, source: 'runtime', ports: [ 'eth0' ],
		vlans: [ { vlan: 1, ports: { eth0: { tagged: false, pvid: true } } } ]
	} ] } },
	ports: { status: 'ok', data: { ports: [] } }
}), [ 'No VLANs configured' ], [ '1×' ]);

failures += check('vlans pending', vlans.render({
	status: { status: 'ok', data: {
		pending: { token: 'abc', action: 'vlan.sync', name: 'br-iot', remaining: 30 }
	} },
	bridges: vlansFixture.bridges,
	vlans: vlansFixture.vlans,
	ports: vlansFixture.ports
}), [ 'pending confirmation', 'Confirm', 'Rollback' ]);

failures += check('vlans error', vlans.render({ status: null, bridges: null, vlans: null, ports: null }),
	[ 'Backend unavailable', 'Unable to load VLAN information.' ]);

const statisticsFixture = {
	status: { status: 'ok', data: { warnings: [], pending: null } },
	ports: {
		status: 'ok',
		data: {
			ports: [
				{ name: 'lan1', label: 'lan1', link: true, speed: 1000 },
				{ name: 'lan2', label: 'lan2', link: false, speed: null }
			]
		}
	},
	bridges: { status: 'ok', data: { bridges: [] } }
};

failures += check('statistics', statistics.render(statisticsFixture),
	[ 'Traffic Statistics', 'lan1', 'lan2', 'RX rate', 'TX rate', 'RX bytes', 'TX bytes',
	  'RX packets', 'TX packets', 'RX errors', 'TX errors', 'RX dropped', 'TX dropped',
	  'Rates update every 2 seconds. Statistics are read-only.' ],
	[ 'Switch Manager' ]);

failures += check('statistics wireless', statistics.render({
	status: { status: 'ok', data: { warnings: [] } },
	ports: statisticsFixture.ports,
	bridges: { status: 'ok', data: { bridges: [] } },
	devices: {
		status: 'ok',
		data: {
			devices: [],
			otherInterfaces: [ { name: 'wl0.0-ap0', kind: 'wireless', master: 'br-lan' } ]
		}
	}
}), [ 'lan1', 'Wireless interfaces', 'wl0.0-ap0', 'Wireless', 'Read-only',
	  'Wireless interfaces are bridge members, not switch ports.' ],
	[ 'No physical ports detected' ]);

const fallbackWirelessView = statistics.render({
	status: { status: 'ok', data: { warnings: [ 'no_switch' ] } },
	ports: { status: 'ok', data: { ports: [] } },
	bridges: {
		status: 'ok',
		data: { bridges: [ { name: 'br-lan', ports: [ 'eth0', 'wl0.0-ap0' ] } ] }
	},
	devices: {
		status: 'ok',
		data: { devices: [], otherInterfaces: [ { name: 'wl0.0-ap0', kind: 'wireless' } ] }
	}
});

failures += check('statistics fallback skips wireless', fallbackWirelessView,
	[ 'eth0', 'Wireless interfaces', 'wl0.0-ap0' ]);

if (((texts(fallbackWirelessView).join(' ')).match(/wl0\.0-ap0/g) || []).length !== 1) {
	console.error('FAIL statistics fallback skips wireless: duplicate card');
	failures++;
}

failures += check('statistics fallback', statistics.render({
	status: { status: 'ok', data: { warnings: [ 'no_switch' ] } },
	ports: { status: 'ok', data: { ports: [] } },
	bridges: {
		status: 'ok',
		data: { bridges: [ { name: 'br-lan', ports: [ 'eth0', 'eth2' ] } ] }
	}
}), [ 'No physical ports detected', 'Showing bridge member interfaces instead.',
	  'eth0', 'eth2' ]);

failures += check('statistics empty', statistics.render({
	status: { status: 'ok', data: { warnings: [] } },
	ports: { status: 'ok', data: { ports: [] } },
	bridges: { status: 'ok', data: { bridges: [] } }
}), [ 'No interfaces to monitor', 'Create a bridge or connect a switch port.' ]);

failures += check('statistics error', statistics.render({ status: null, ports: null, bridges: null }),
	[ 'Backend unavailable', 'Unable to load traffic statistics.' ]);

const isolationFixture = {
	status: { status: 'ok', data: { warnings: [], pending: null } },
	isolation: {
		status: 'ok',
		data: {
			devices: [ {
				device: 'br-iot', management: false, supported: true, source: 'runtime',
				ports: [
					{ name: 'eth2', isolated: true, attached: true, supported: true },
					{ name: 'eth3', isolated: false, attached: true, supported: true }
				]
			} ]
		}
	},
	ports: { status: 'ok', data: { ports: [ { name: 'eth2', label: 'lan2' } ] } }
};

failures += check('isolation', isolation.render(isolationFixture),
	[ 'Port Isolation', 'Linux bridge isolation', 'br-iot', 'Isolated', 'Not isolated',
	  'Apply changes', 'Discard changes' ],
	[ 'Switch Manager' ]);

failures += check('isolation unsupported', isolation.render({
	status: { status: 'ok', data: { pending: null } },
	isolation: { status: 'ok', data: { devices: [ {
		device: 'br-iot', management: true, supported: false, source: 'uci',
		ports: [ { name: 'eth2', isolated: false, attached: false, supported: false } ]
	} ] } },
	ports: { status: 'ok', data: { ports: [] } }
}), [ 'Port isolation is not available', 'Management bridge', 'Unavailable' ]);

failures += check('isolation empty', isolation.render({
	status: { status: 'ok', data: { pending: null } },
	isolation: { status: 'ok', data: { devices: [] } },
	ports: { status: 'ok', data: { ports: [] } }
}), [ 'No bridges configured', 'Create a bridge to manage port isolation.' ]);

failures += check('isolation error', isolation.render({ status: null, isolation: null, ports: null }),
	[ 'Backend unavailable', 'Unable to load isolation information.' ]);

if (failures) {
	process.exitCode = 1;
	console.log(`render smoke: ${failures} failure(s)`);
}
else {
	console.log('render smoke: OK');
}
