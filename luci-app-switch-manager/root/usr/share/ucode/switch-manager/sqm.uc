'use strict';

// Read-only view of SQM-managed interfaces. Switch Manager never writes
// /etc/config/sqm or touches traffic control; this module only lets a
// configuration change warn when it may affect an interface shaped by SQM.

import * as uci from 'uci';
import * as util from 'switch-manager.util';
import * as bridges from 'switch-manager.bridges';

const NAME_RE = /^[A-Za-z0-9_.-]{1,32}$/;

function add_device(list, name) {
	if (util.ifname_valid(name) && !util.has(list, name))
		push(list, name);
}

// A SQM queue usually names a logical network interface (wan) or a netdev
// (eth0.2, pppoe-wan). Resolve the logical name through /etc/config/network so
// both forms map to the devices netifd actually configures.
function resolve(name) {
	let devices = [];
	let matched = false;

	uci.cursor().foreach('network', 'interface', function(section) {
		let hit = section['.name'] == name || section.device == name ||
			section.ifname == name;

		if (!hit && type(section.ifname) == 'string')
			hit = util.has(split(section.ifname, ' '), name);

		if (!hit)
			return;

		matched = true;
		add_device(devices, section.device);

		for (let part in split(section.ifname ?? '', ' '))
			add_device(devices, part);
	});

	if (!matched)
		add_device(devices, name);

	return devices;
}

export function list() {
	let out = [];
	let seen = {};

	try {
		uci.cursor().foreach('sqm', 'queue', function(section) {
			if (section.enabled == '0' || section.enabled == 'false')
				return;

			let raw = section.interface ?? section.ifname;
			let names = type(raw) == 'array' ? raw : [ raw ];

			for (let name in names) {
				if (type(name) != 'string' || match(name, NAME_RE) == null ||
				    name == '.' || name == '..')
					continue;

				if (seen[name] === true)
					continue;

				seen[name] = true;
				push(out, { interface: name, devices: resolve(name) });
			}
		});
	}
	catch (e) {
		return [];
	}

	return out;
};

function changed_ports(plan) {
	let out = [];
	let ports = plan.ports ?? [];
	let removed = plan.remove_isolate ?? [];
	let vlans = plan.vlans ?? [];

	for (let name in ports)
		if (type(name) == 'string')
			push(out, name);

	for (let name in removed)
		if (type(name) == 'string')
			push(out, name);

	for (let entry in vlans)
		for (let member in entry.ports ?? [])
			if (type(member.name) == 'string')
				push(out, member.name);

	return util.unique(out);
}

function intersects(list, names) {
	for (let name in names)
		if (util.has(list, name))
			return true;

	return false;
}

// SQM interfaces affected by a validated plan. The target bridge counts, as do
// member ports of the target bridge (changing a member affects the bridge) and
// bridges that contain a port whose membership is being changed.
export function affected(plan) {
	let target = plan.name ?? plan.device ?? null;
	let ports = changed_ports(plan);
	let target_bridge = type(target) == 'string' ? bridges.find(target) : null;
	let out = [];

	for (let entry in list()) {
		let hit = false;

		for (let device in entry.devices) {
			if (device == target || util.has(ports, device)) {
				hit = true;
				break;
			}

			if (target_bridge != null && util.has(target_bridge.ports, device)) {
				hit = true;
				break;
			}

			let bridge = bridges.find(device);

			if (bridge != null && (util.has(bridge.ports, target) || intersects(bridge.ports, ports))) {
				hit = true;
				break;
			}
		}

		if (hit)
			push(out, entry.interface);
	}

	return util.unique(out);
};
