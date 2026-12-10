'use strict';

// Interface classification and DSA device discovery.
//
// A netdev is only a DSA port when the kernel exposes DSA-specific sysfs
// evidence. A board may have Ethernet ports and bridges but no DSA switch;
// that case must produce an empty device list, not invented ports.

import * as util from 'switch-manager.util';
import * as links from 'switch-manager.links';

// A single RPC call asks for devices more than once: getStatus builds the
// device list, ports.list groups ports by device, and capabilities.switching
// re-reads descriptors. Each scan walks every netdev and its sysfs attributes,
// so a short in-process cache collapses those repeats. rpcd starts a fresh
// script process per call, so this cannot serve stale data across requests.
const DEVICE_CACHE_MS = 500;

let device_cache = null;
let device_cache_at = 0;

export function invalidate() {
	device_cache = null;
	device_cache_at = 0;
};

export function kind(entry) {
	let name = entry.ifname;
	let info_kind = entry.linkinfo?.info_kind;

	if (name == 'lo')
		return 'loopback';

	if (info_kind == 'bridge')
		return 'bridge';

	if (util.sysfs(name, 'phys_switch_id') || util.sysfs(name, 'phys_port_name'))
		return 'dsa_port';

	if (util.is_wireless(name))
		return 'wireless';

	if (info_kind == 'dummy' || info_kind == 'veth' || info_kind == 'vlan' ||
	    info_kind == 'macvlan' || info_kind == 'vxlan' || info_kind == 'bond')
		return 'virtual';

	if (entry.master)
		return 'bridge_port';

	if (entry.link != null && entry.link != 0)
		return 'vlan';

	if (util.driver(name) != null)
		return 'ethernet';

	return 'virtual';
};

export function interfaces() {
	let out = [];

	for (let entry in links.all()) {
		push(out, {
			name: entry.ifname,
			ifindex: entry.ifindex ?? null,
			kind: kind(entry),
			master: entry.master ?? null,
			driver: util.driver(entry.ifname),
			hopcount: null
		});
	}

	return out;
};

// Identify the switch block behind a DSA port. The device tree is the most
// specific evidence: `model` is a human-readable product name when the DT
// provides one, and `compatible` identifies the switch controller. When no
// device tree node is exposed, the driver name is still useful and is
// reported as such, never presented as a chip model.
function switch_model(ifname) {
	let model = util.sysfs_sub(ifname, 'device/of_node/model');

	if (model != null && model != '')
		return { model: model, source: 'device-tree:model' };

	let compatible = util.sysfs_sub(ifname, 'device/of_node/compatible');

	if (compatible != null && compatible != '') {
		// `compatible` is an ordered list; the first entry is the most
		// specific one and the others are fallbacks.
		let first = split(compatible, ' ')[0];

		if (first != null && first != '')
			return { model: first, source: 'device-tree:compatible' };
	}

	let driver = util.driver(ifname);

	if (driver != null)
		return { model: driver, source: 'driver' };

	return { model: null, source: null };
};

export function devices() {
	let now = util.clock_ms();

	if (device_cache != null && now >= device_cache_at && now - device_cache_at < DEVICE_CACHE_MS)
		return device_cache;

	let groups = {};
	let order = [];

	for (let entry in links.all()) {
		let switch_id = util.sysfs(entry.ifname, 'phys_switch_id');
		let port_name = util.sysfs(entry.ifname, 'phys_port_name');

		if (!switch_id && !port_name)
			continue;

		let key = switch_id || `if:${entry.ifname}`;

		if (!groups[key]) {
			groups[key] = {
				id: `dsa:${key}`,
				provider: 'dsa',
				switchId: switch_id || null,
				driver: util.driver(entry.ifname),
				model: null,
				modelSource: null,
				portCount: 0,
				ports: [],
				portNames: [],
				conduit: [],
				confidence: switch_id ? 'high' : 'medium',
				evidence: switch_id
					? [ 'sysfs:phys_switch_id', 'sysfs:device/driver' ]
					: [ 'sysfs:phys_port_name', 'sysfs:device/driver' ]
			};

			push(order, key);
		}

		let dev = groups[key];

		if (port_name && !util.has(dev.ports, entry.ifname)) {
			push(dev.ports, entry.ifname);
			push(dev.portNames, port_name);
		}
	}

	let out = [];

	for (let key in order) {
		let dev = groups[key];

		dev.portCount = length(dev.ports);

		if (length(dev.ports)) {
			let identity = switch_model(dev.ports[0]);

			dev.model = identity.model;
			dev.modelSource = identity.source;

			if (identity.source != null)
				push(dev.evidence, `sysfs:${identity.source}`);
		}

		push(out, dev);
	}

	device_cache = out;
	device_cache_at = now;

	return out;
};

export function other_interfaces() {
	let out = [];

	for (let iface in interfaces()) {
		if (iface.kind == 'dsa_port')
			continue;

		let reason = iface.kind;

		if (iface.kind == 'ethernet')
			reason = 'no DSA attributes (phys_switch_id absent)';

		push(out, {
			name: iface.name,
			kind: iface.kind,
			reason: reason,
			master: iface.master,
			driver: iface.driver
		});
	}

	return out;
};
