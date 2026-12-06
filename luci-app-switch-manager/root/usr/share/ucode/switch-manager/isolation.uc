'use strict';

// Linux bridge port isolation. The kernel exposes the flag per bridge port at
// /sys/class/net/<port>/brport/isolated and netifd persists it through a
// per-port `config device` section with option `isolate`. This is bridge
// isolation: it may be offloaded by some DSA drivers, but the application
// never claims hardware offload. Only a positive sysfs observation is
// reported as supported.

import * as uci from 'uci';
import * as util from 'switch-manager.util';
import * as bridges from 'switch-manager.bridges';

function port_device_sections() {
	let out = {};
	let cursor = uci.cursor();

	cursor.foreach('network', 'device', function(section) {
		if (section.type == 'bridge' || !section.name)
			return;

		out[section.name] = {
			section: section['.name'],
			isolate: section.isolate == '1'
		};
	});

	return out;
}

export function list(filter) {
	let configured = port_device_sections();
	let out = [];

	for (let bridge in bridges.list()) {
		if (filter != null && bridge.name != filter)
			continue;

		let ports = [];
		let supported = false;
		let any_conf = false;

		for (let name in bridge.ports) {
			let raw = util.sysfs_sub(name, 'brport/isolated');
			let attached = raw != null;
			let conf = configured[name] ?? null;

			if (attached)
				supported = true;

			if (conf != null)
				any_conf = true;

			push(ports, {
				name: name,
				isolated: attached ? raw == '1' : (conf != null && conf.isolate),
				attached: attached,
				supported: attached
			});
		}

		push(out, {
			device: bridge.name,
			management: bridge.management === true,
			supported: supported,
			source: supported ? 'runtime' : (any_conf ? 'uci' : 'runtime'),
			ports: ports
		});
	}

	return out;
};

export function find(name) {
	for (let device in list(name))
		return device;

	return null;
};
