'use strict';

// Bridge discovery from the runtime link dump, merged with UCI configuration.
// Runtime membership (master) is authoritative for what is currently attached;
// UCI supplies configured ports that may be down or absent.

import * as uci from 'uci';
import * as util from 'switch-manager.util';
import * as links from 'switch-manager.links';
import * as ustp from 'switch-manager.ustp';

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

// Read-only companions to the bridge discovery. The defaults match what a
// bridge created by netifd looks like when no option is present. The runtime
// dump is authoritative; UCI is the fallback for bridges that are configured
// but currently down.
const ADVANCED_DEFAULTS = {
	priority: 32768,
	forward_delay: 8,
	hello_time: 1,
	max_age: 10,
	ageing_time: 300,
	robustness: 2,
	query_interval: 12500
};

function number(value) {
	if (type(value) == 'int')
		return value;

	if (type(value) == 'double') {
		let n = int(value);

		return n == value ? n : null;
	}

	if (type(value) == 'string' && match(value, /^[0-9]+$/) != null)
		return int(value);

	return null;
}

function timer_seconds(value) {
	let n = number(value);

	return n != null ? int(n / 100) : null;
}

// Linux bridge STP modes: 0 = off, 1 = kernel 802.1D STP, 2 = user-space
// helper (ustp), which runs RSTP unless told otherwise.
function stp_mode(state) {
	if (state == null)
		return null;

	if (state == 0)
		return 'off';

	return state == 2 ? 'user' : 'kernel';
}

function stp_proto_value(value) {
	return value == 'stp' || value == 'rstp' ? value : null;
}

// The protocol actually in effect. L2 `stp_proto` only has an effect when
// ustp is installed: without the helper netifd still writes the option, but
// the kernel keeps running 802.1D STP. A configured protocol is therefore
// reported only when the helper is present; otherwise the bridge is "stp".
function stp_protocol(enabled, state, configured, ustp_available) {
	if (enabled !== true)
		return null;

	if (state == 2)
		return configured ?? 'rstp';

	if (state == 1)
		return 'stp';

	if (!ustp_available)
		return 'stp';

	return configured ?? 'rstp';
}

function advanced_uci(section) {
	return {
		priority: number(section?.priority),
		forward_delay: number(section?.forward_delay),
		hello_time: number(section?.hello_time),
		max_age: number(section?.max_age),
		ageing_time: number(section?.ageing_time),
		robustness: number(section?.robustness),
		query_interval: number(section?.query_interval)
	};
}

function advanced_runtime(info) {
	return {
		priority: number(info?.priority),
		forward_delay: timer_seconds(info?.forward_delay),
		hello_time: timer_seconds(info?.hello_time),
		max_age: timer_seconds(info?.max_age),
		ageing_time: timer_seconds(info?.ageing_time),
		robustness: number(info?.mcast_startup_query_cnt),
		query_interval: number(info?.mcast_query_intvl)
	};
}

function effective_advanced(info, section) {
	let runtime = advanced_runtime(info);
	let configured = advanced_uci(section);
	let out = {};

	for (let key in ADVANCED_DEFAULTS) {
		let value = runtime[key] ?? configured[key];

		out[key] = value != null ? value : ADVANCED_DEFAULTS[key];
	}

	return out;
}

export function advanced_defaults() {
	let out = {};

	for (let key in ADVANCED_DEFAULTS)
		out[key] = ADVANCED_DEFAULTS[key];

	return out;
};

export function list() {
	let byname = {};
	let order = [];
	let infos = {};
	let proto_cfg = {};
	let ustp_available = ustp.available();

	for (let entry in links.all()) {
		if (entry.linkinfo?.info_kind != 'bridge')
			continue;

		let info = entry.linkinfo?.info_data ?? {};
		let stp_state = info.stp_state ?? null;

		infos[entry.ifname] = info;

		byname[entry.ifname] = {
			name: entry.ifname,
			ifindex: entry.ifindex ?? null,
			present: true,
			up: util.has(entry.flags ?? [], 'UP'),
			vlanFiltering: info.vlan_filtering == 1,
			vlanDefaultPvid: info.vlan_default_pvid ?? null,
			stp: {
				enabled: stp_state != null ? stp_state != 0 : null,
				state: stp_state,
				mode: stp_mode(stp_state),
				protocol: null,
				priority: info.priority ?? null
			},
			igmpSnooping: info.mcast_snooping == 1,
			advanced: effective_advanced(info, null),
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
				stp: {
					enabled: section.stp == '1',
					state: null,
					mode: null,
					protocol: null,
					priority: null
				},
				igmpSnooping: section.igmp_snooping == null ? null : section.igmp_snooping == '1',
				advanced: effective_advanced(null, section),
				ports: [],
				interfaces: [],
				management: false,
				source: 'uci'
			};

			byname[section.name] = b;
			push(order, section.name);
		}
		else {
			// A running bridge wins for values the kernel reports, while UCI
			// still supplies options whose runtime value is unavailable.
			b.advanced = effective_advanced(infos[section.name], section);
		}

		proto_cfg[section.name] = stp_proto_value(section.stp_proto);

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

		// The configured protocol is resolved once the UCI merge has run for
		// every bridge; the runtime state decides which value is in effect.
		b.stp.protocol = stp_protocol(b.stp.enabled, b.stp.state,
			proto_cfg[name] ?? null, ustp_available);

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

// Build the management set once for a page that inspects many ports. A netdev
// is management-bearing when it is a member of the management bridge or the
// device of a configured L3 interface.
export function management_map() {
	let out = {};

	for (let bridge in list()) {
		if (!bridge.management)
			continue;

		for (let port in bridge.ports)
			out[port] = true;
	}

	uci.cursor().foreach('network', 'interface', function(section) {
		if (section.sm_managed == '1')
			return;

		if (section.proto == null || section.proto == 'none')
			return;

		if (type(section.device) == 'string')
			out[section.device] = true;

		for (let part in split(section.ifname ?? '', ' '))
			if (part != '')
				out[part] = true;
	});

	return out;
};

// True when the netdev carries a management address, either as a member of the
// management bridge or as the device of an L3 interface.
export function carries_management(name) {
	return management_map()[name] === true;
};
