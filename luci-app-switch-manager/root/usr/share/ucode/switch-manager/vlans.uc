'use strict';

// VLAN projection.
//
// Persistent intent lives in UCI `config bridge-vlan` sections (`device`,
// `vlan`, `ports` with `ifname:t` / `ifname:u*` entries). Runtime membership is
// read from the kernel's rtnl bridge interface. When a bridge has configured
// VLAN sections those are authoritative; otherwise the runtime view is shown,
// so an unconfigured bridge still reports the kernel's default VLAN.

import * as uci from 'uci';
import * as rtnl from 'rtnl';
import * as util from 'switch-manager.util';
import * as links from 'switch-manager.links';
import * as bridges from 'switch-manager.bridges';

const FLAG_PVID     = 2;
const FLAG_UNTAGGED = 4;

function list_value(value) {
	if (type(value) == 'array')
		return value;

	if (value == null || value == '')
		return [];

	return [ value ];
}

function parse_ports(value) {
	let out = {};

	for (let item in list_value(value)) {
		if (type(item) != 'string')
			continue;

		let m = match(item, /^([A-Za-z0-9_.-]{1,15})(:([ut])(\*)?)?$/);

		if (m == null || !util.ifname_valid(m[1]))
			continue;

		out[m[1]] = {
			tagged: m[3] == 't',
			pvid: m[3] == 'u' && m[4] == '*'
		};
	}

	return out;
}

function configured(device) {
	let out = [];

	uci.cursor().foreach('network', 'bridge-vlan', function(section) {
		if (section.device != device)
			return;

		let id = int(section.vlan);

		if (type(id) != 'int' || id < 1 || id > 4094)
			return;

		push(out, {
			vlan: id,
			ports: parse_ports(section.ports),
			source: 'uci'
		});
	});

	return sort(out, function(a, b) { return a.vlan - b.vlan; });
}

function dump() {
	try {
		let result = rtnl.request(rtnl.const.RTM_GETLINK, rtnl.const.NLM_F_DUMP, {
			family: rtnl.const.AF_BRIDGE,
			ext_mask: 2
		});

		return type(result) == 'array' ? result : [];
	}
	catch (e) {
		return [];
	}
}

function expand(entry) {
	let out = [];
	let first = entry.vid;
	let last = entry.vid_end ?? entry.vid;

	if (type(first) != 'int' || type(last) != 'int')
		return out;

	for (let vid = first; vid <= last; vid++)
		push(out, {
			vlan: vid,
			tagged: (entry.flags & FLAG_UNTAGGED) == 0,
			pvid: (entry.flags & FLAG_PVID) != 0
		});

	return out;
}

function runtime_vlans() {
	let by_bridge = {};
	let existing = {};

	for (let entry in links.all()) {
		if (entry.linkinfo?.info_kind == 'bridge')
			existing[entry.ifname] = true;
	}

	let seen = {};

	for (let entry in dump()) {
		let info = entry.af_spec?.bridge?.bridge_vlan_info;

		if (type(info) != 'array' || length(info) == 0)
			continue;

		let bridge = entry.master ?? (existing[entry.dev] ? entry.dev : null);

		if (!bridge || !existing[bridge])
			continue;

		if (entry.dev == bridge)
			continue; // bridge's own VLAN membership is not a port membership

		if (!by_bridge[bridge])
			by_bridge[bridge] = [];

		for (let raw in info) {
			for (let vlan in expand(raw)) {
				let key = `${bridge}:${vlan.vlan}`;
				let group = seen[key];

				if (group == null) {
					group = { vlan: vlan.vlan, ports: {}, source: 'runtime' };
					seen[key] = group;
					push(by_bridge[bridge], group);
				}

				group.ports[entry.dev] = {
					tagged: vlan.tagged,
					pvid: vlan.pvid
				};
			}
		}
	}

	for (let name in by_bridge)
		by_bridge[name] = sort(by_bridge[name], function(a, b) { return a.vlan - b.vlan; });

	return by_bridge;
}

export function list(filter) {
	let runtime = runtime_vlans();
	let out = [];

	for (let bridge in bridges.list()) {
		if (filter != null && bridge.name != filter)
			continue;

		let conf = configured(bridge.name);
		let entries = length(conf) > 0 ? conf : (runtime[bridge.name] ?? []);

		push(out, {
			device: bridge.name,
			filtering: bridge.vlanFiltering,
			source: length(conf) > 0 ? 'uci' : 'runtime',
			ports: bridge.ports,
			vlans: entries
		});
	}

	return out;
};

// One RTNL dump for every interface, keyed by netdev name. Port listings use
// this so a page with N ports performs one dump instead of N.
export function membership_map() {
	let out = {};
	let seen = {};

	for (let entry in dump()) {
		let info = entry.af_spec?.bridge?.bridge_vlan_info;

		if (type(info) != 'array' || !util.ifname_valid(entry.dev))
			continue;

		for (let raw in info) {
			for (let vlan in expand(raw)) {
				let key = `${entry.dev}:${vlan.vlan}`;

				if (seen[key])
					continue;

				seen[key] = true;

				if (!out[entry.dev])
					out[entry.dev] = [];

				push(out[entry.dev], vlan);
			}
		}
	}

	for (let name in out)
		out[name] = sort(out[name], function(a, b) { return a.vlan - b.vlan; });

	return out;
};

export function membership(port) {
	if (!util.ifname_valid(port))
		return [];

	return membership_map()[port] ?? [];
};
