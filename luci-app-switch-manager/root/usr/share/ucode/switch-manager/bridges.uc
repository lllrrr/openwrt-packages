'use strict';

// Bridge discovery from the runtime link dump, merged with UCI configuration.
// Runtime membership (master) is authoritative for what is currently attached;
// UCI supplies configured ports that may be down or absent.

import * as uci from 'uci';
import * as util from 'switch-manager.util';
import * as links from 'switch-manager.links';

function list_value(value) {
	if (type(value) == 'array')
		return value;

	if (value == null || value == '')
		return [];

	return [ value ];
}

function runtime_members() {
	let members = {};

	for (let entry in links.all()) {
		if (!entry.master)
			continue;

		if (!members[entry.master])
			members[entry.master] = [];

		push(members[entry.master], entry.ifname);
	}

	return members;
}

export function list() {
	let byname = {};
	let order = [];

	for (let entry in links.all()) {
		if (entry.linkinfo?.info_kind != 'bridge')
			continue;

		let info = entry.linkinfo?.info_data ?? {};
		let stp_state = info.stp_state ?? null;

		byname[entry.ifname] = {
			name: entry.ifname,
			ifindex: entry.ifindex ?? null,
			present: true,
			up: util.has(entry.flags ?? [], 'UP'),
			vlanFiltering: info.vlan_filtering == 1,
			vlanDefaultPvid: info.vlan_default_pvid ?? null,
			stp: {
				enabled: stp_state != null ? stp_state != 0 : null,
				state: null,
				priority: info.priority ?? null
			},
			igmpSnooping: info.mcast_snooping == 1,
			ports: [],
			interfaces: [],
			management: false,
			source: 'ip+uci'
		};

		push(order, entry.ifname);
	}

	let members = runtime_members();

	for (let name in order)
		byname[name].ports = members[name] ?? [];

	let cursor = uci.cursor();

	cursor.foreach('network', 'device', function(section) {
		if (section.type != 'bridge' || !section.name)
			return;

		let b = byname[section.name];

		if (!b) {
			b = {
				name: section.name,
				ifindex: null,
				present: false,
				up: false,
				vlanFiltering: section.vlan_filtering == '1',
				vlanDefaultPvid: null,
				stp: { enabled: section.stp == '1', state: null, priority: null },
				igmpSnooping: section.igmp_snooping == null ? null : section.igmp_snooping == '1',
				ports: [],
				interfaces: [],
				management: false,
				source: 'uci'
			};

			byname[section.name] = b;
			push(order, section.name);
		}

		b.interfaces = list_value(section.ports);

		for (let port in b.interfaces)
			if (!util.has(b.ports, port))
				push(b.ports, port);
	});

	// A bridge carrying a configured L3 interface is the one the device is
	// reachable on (LAN, management VLAN, ...). It must not be deleted or
	// reconfigured from Switch Manager.
	let level3 = {};

	cursor.foreach('network', 'interface', function(section) {
		let device = section.device ?? section.ifname;

		if (device == null || section.proto == null || section.proto == 'none')
			return;

		level3[device] = true;
	});

	let out = [];

	for (let name in order) {
		let b = byname[name];

		b.ports = sort(util.unique(b.ports));

		if (level3[name] === true)
			b.management = true;

		push(out, b);
	}

	return out;
};

export function find(name) {
	for (let bridge in list())
		if (bridge.name == name)
			return bridge;

	return null;
};

export function is_bridge_member(name) {
	for (let bridge in list())
		if (util.has(bridge.ports, name))
			return bridge.name;

	return null;
};

// True when the netdev carries a management address, either as a member of the
// management bridge or as the device of an L3 interface.
export function carries_management(name) {
	for (let bridge in list())
		if (bridge.management && util.has(bridge.ports, name))
			return true;

	let found = false;

	uci.cursor().foreach('network', 'interface', function(section) {
		if (found || section.sm_managed == '1')
			return;

		if (section.proto == null || section.proto == 'none')
			return;

		if (section.device == name)
			found = true;

		for (let part in split(section.ifname ?? '', ' '))
			if (part == name)
				found = true;
	});

	return found;
};
