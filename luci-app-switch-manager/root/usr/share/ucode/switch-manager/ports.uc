'use strict';

// Physical DSA port summaries and details. Only netdevs with DSA sysfs evidence
// are returned by list(). Plain Ethernet MACs that are not part of the DSA
// switch are reported separately by ethernet(), so the UI never presents an
// SoC MAC as a switch port.

import * as ubus from 'ubus';
import * as fs from 'fs';
import * as util from 'switch-manager.util';
import * as links from 'switch-manager.links';
import * as discovery from 'switch-manager.discovery';
import * as bridges from 'switch-manager.bridges';
import * as vlans from 'switch-manager.vlans';
import * as statistics from 'switch-manager.statistics';

let bus = null;
let ethtool_available = null;

function has_ethtool() {
	if (ethtool_available == null)
		ethtool_available = util.command_exists('ethtool');

	return ethtool_available;
}

// Read-only EEE probe. The interface name is validated before it reaches the
// fixed command line, and the command only reads driver state.
function eee_info(name) {
	if (!util.ifname_valid(name) || !has_ethtool())
		return { supported: null, enabled: null, evidence: 'ethtool unavailable' };

	let p = fs.popen(sprintf('ethtool --show-eee %s 2>/dev/null', name), 'r');

	if (p == null)
		return { supported: null, enabled: null, evidence: 'ethtool failed' };

	let out = p.read('all') ?? '';

	p.close();

	if (match(out, /EEE status: not supported/) != null)
		return { supported: false, enabled: null, evidence: 'ethtool:not supported' };

	let m = match(out, /EEE status: (enabled|disabled)/);

	if (m != null)
		return { supported: true, enabled: m[1] == 'enabled', evidence: 'ethtool:EEE status' };

	return { supported: null, enabled: null, evidence: 'ethtool:no EEE data' };
}

// Field value from `ethtool --module-info` output. Each line has the form
// `Label : value`; labels may contain spaces and parentheses, so the exact
// label is matched rather than a prefix.
function module_field(out, label) {
	for (let line in split(out, '\n')) {
		// ucode's regex engine treats the label capture greedily, so padding
		// around the colon stays in the group; trim both sides before
		// comparing and returning.
		let m = match(line, /^[ \t]*([^:]+)[ \t]*:[ \t]*(.*)$/);

		if (m != null && trim(m[1]) == label && trim(m[2]) != '')
			return trim(m[2]);
	}

	return null;
}

// Parse the text form of `ethtool --module-info`. Kept separate from the
// command so the field mapping can be tested against captured output without
// hardware. Returns { present: false, reason } when no module is reported.
export function parse_module_info(out) {
	if (type(out) != 'string' || out == '')
		return { present: false, reason: 'no module information' };

	if (match(out, /Cannot get module info|not supported|No module|EOPNOTSUPP/i) != null)
		return { present: false, reason: 'module information unavailable' };

	let identifier = module_field(out, 'Identifier');

	if (identifier == null)
		return { present: false, reason: 'no module information' };

	return {
		present: true,
		identifier: identifier,
		connector: module_field(out, 'Connector'),
		vendor: module_field(out, 'Vendor name'),
		partNumber: module_field(out, 'Vendor PN'),
		serial: module_field(out, 'Vendor SN'),
		dateCode: module_field(out, 'Date code'),
		bitRate: module_field(out, 'BR, Nominal'),
		distance: module_field(out, 'Length (SMF)') ??
			module_field(out, 'Length (SMF,km)') ??
			module_field(out, 'Length (50um)') ??
			module_field(out, 'Length (50um,OM3)'),
		temperature: module_field(out, 'Temperature'),
		voltage: module_field(out, 'Voltage'),
		current: module_field(out, 'Current'),
		txPower: module_field(out, 'TX power'),
		rxPower: module_field(out, 'RX power')
	};
};

// Read-only SFP/transceiver diagnostics. Only ethtool's module information is
// used; the interface name is validated and never interpolated from request
// input beyond the fixed command. Absence of a module is reported, not shown
// as an error.
function transceiver_info(name) {
	if (!util.ifname_valid(name))
		return { present: false, reason: 'invalid interface name' };

	if (!has_ethtool())
		return { present: false, reason: 'ethtool unavailable' };

	let p = fs.popen(sprintf('ethtool --module-info %s 2>/dev/null', name), 'r');

	if (p == null)
		return { present: false, reason: 'ethtool failed' };

	let out = p.read('all') ?? '';

	p.close();

	return parse_module_info(out);
}

function connect() {
	if (bus == null) {
		try {
			bus = ubus.connect();
		}
		catch (e) {
			bus = null;
		}
	}

	return bus;
}

function device_status(name) {
	let b = connect();

	if (!b)
		return null;

	try {
		return b.call('network.device', 'status', { name });
	}
	catch (e) {
		// A stale connection is possible after rpcd restarts; retry once.
		bus = null;
		b = connect();

		if (!b)
			return null;

		try {
			return b.call('network.device', 'status', { name });
		}
		catch (e2) {
			return null;
		}
	}
}

function speed_from(value) {
	if (value == null)
		return null;

	if (type(value) == 'int' || type(value) == 'double') {
		let n = int(value);

		return n > 0 ? n : null;
	}

	let m = match(`${value}`, /^([0-9]+)/);

	if (!m)
		return null;

	let n = int(m[1]);

	return n > 0 ? n : null;
}

// Dynamic link state taken from sysfs only. This is the part of a port that
// changes while the page is open, so the live RPC avoids the heavier ubus and
// bridge lookups used by the full summary. Some drivers (for example airoha_eth)
// do not expose the negotiated speed in sysfs; for an up interface the caller
// can ask for the netifd value instead of showing no speed at all.
function link_state(name, resolve_speed) {
	let operstate = lc(util.sysfs(name, 'operstate') ?? '');
	let carrier = util.sysfs(name, 'carrier');
	let speed = util.sysfs_int(name, 'speed');

	if (speed == null || speed <= 0 || speed == 4294967295)
		speed = null;

	let duplex = util.sysfs(name, 'duplex');

	if (duplex != null)
		duplex = lc(duplex);

	if (duplex != 'full' && duplex != 'half')
		duplex = null;

	let link = carrier == '1' || operstate == 'up';

	if (speed == null && link && resolve_speed) {
		let status = device_status(name);

		if (status != null)
			speed = speed_from(status.speed);
	}

	return {
		link: link,
		speed: speed,
		duplex: duplex,
		operstate: operstate != '' ? uc(operstate) : (link ? 'UP' : 'DOWN')
	};
}

const COUNTERS = [
	'rx_bytes', 'tx_bytes', 'rx_packets', 'tx_packets',
	'rx_errors', 'tx_errors', 'rx_dropped', 'tx_dropped'
];

function netdev_counters(name) {
	let out = {};

	for (let counter in COUNTERS) {
		let value = util.sysfs_sub(name, `statistics/${counter}`);

		out[counter] = value != null && match(value, /^[0-9]+$/) ? int(value) : null;
	}

	return out;
}

// DSA user ports name their CPU/conduit netdev in their linkinfo. That netdev
// carries the switch traffic but is not an access port, so it must not appear
// in the plain-Ethernet list either.
function conduits() {
	let out = {};

	for (let entry in links.all()) {
		let conduit = entry.linkinfo?.info_data?.conduit;

		if (type(conduit) == 'string' && conduit != '')
			out[conduit] = true;
	}

	return out;
}

// A physical Ethernet MAC owned by the SoC rather than by the DSA switch:
// kernel-backed netdev, real driver, not wireless, not a bridge/VLAN/bond/tun
// virtual device, not a DSA port and not the DSA conduit.
function is_other_ethernet(entry, skip) {
	let name = entry.ifname;
	let info_kind = entry.linkinfo?.info_kind;

	if (entry.link_type != null && entry.link_type != 'ether')
		return false;

	if (info_kind != null)
		return false;

	if (skip[name] === true)
		return false;

	if (util.sysfs(name, 'phys_switch_id') || util.sysfs(name, 'phys_port_name'))
		return false;

	// Conduit netdevs are detected two ways: the kernel `dsa` sysfs directory
	// (present on current kernels) and the conduit named by DSA linkinfo.
	if (util.is_dsa_conduit(name))
		return false;

	if (util.is_wireless(name))
		return false;

	return util.driver(name) != null;
}

function ethernet_summary(entry, context) {
	context = context ?? {};

	let name = entry.ifname;
	let state = link_state(name, true);

	return {
		id: `ethernet:${name}`,
		provider: 'ethernet',
		kind: 'ethernet',
		name: name,
		label: name,
		ifindex: entry.ifindex ?? null,
		driver: util.driver(name),
		link: state.link,
		adminUp: util.has(entry.flags ?? [], 'UP'),
		operstate: state.operstate,
		speed: state.speed,
		duplex: state.duplex,
		mtu: entry.mtu ?? util.sysfs_int(name, 'mtu'),
		// `ip -d -j link` reports the ranges on kernels where the sysfs
		// attributes are absent (for example airoha_eth), so prefer it.
		min_mtu: entry.min_mtu ?? util.sysfs_int(name, 'min_mtu'),
		max_mtu: entry.max_mtu ?? util.sysfs_int(name, 'max_mtu'),
		bridge: entry.master ?? null,
		management: context.management != null
			? context.management[name] === true
			: bridges.carries_management(name),
		// These are plain kernel netdevs, so the administrative state and MTU
		// can be persisted by netifd on a `config device` section exactly as
		// for a switch port.
		capabilities: {
			adminState: util.stat_is_file(`${util.SYS_NET}/${name}/flags`) ? 'supported' : 'unknown',
			mtu: 'supported'
		},
		counters: netdev_counters(name)
	};
}

function port_summary(entry, meta, context) {
	meta = meta ?? {};
	context = context ?? {};

	let name = entry.ifname;
	let status = device_status(name) ?? {};
	let state = link_state(name, true);

	return {
		id: meta.id ?? `dsa:port:${name}`,
		provider: meta.provider ?? 'dsa',
		name: name,
		label: meta.label ?? util.sysfs(name, 'phys_port_name') ?? name,
		ifindex: entry.ifindex ?? null,
		deviceId: meta.deviceId ?? null,
		kind: meta.kind ?? 'dsa_port',
		link: state.link,
		adminUp: util.has(entry.flags ?? [], 'UP'),
		management: context.management != null
			? context.management[name] === true
			: bridges.carries_management(name),
		operstate: state.operstate,
		speed: state.speed,
		duplex: state.duplex,
		autoneg: status.autoneg ?? null,
		mtu: entry.mtu ?? util.sysfs_int(name, 'mtu'),
		bridge: entry.master ?? null,
		vlans: context.vlans != null ? (context.vlans[name] ?? []) : vlans.membership(name),
		capabilities: {
			adminState: util.stat_is_file(`${util.SYS_NET}/${name}/flags`) ? 'supported' : 'unknown',
			eee: 'unknown'
		}
	};
}

export function list() {
	let out = [];
	let owners = {};
	// One management lookup and one RTNL VLAN dump for the whole list, rather
	// than two subprocess/UCI scans and a dump per port.
	let context = {
		management: bridges.management_map(),
		vlans: vlans.membership_map()
	};

	for (let dev in discovery.devices())
		for (let port in dev.ports)
			owners[port] = dev.id;

	for (let entry in links.all()) {
		if (discovery.kind(entry) != 'dsa_port')
			continue;

		let port = port_summary(entry, null, context);

		port.deviceId = owners[entry.ifname] ?? null;
		push(out, port);
	}

	return out;
};

// Plain Ethernet MACs that are not switch ports. Link data and kernel counters
// are read directly; administrative state and MTU are changed through the
// configuration engine, not here, and no VLAN or EEE controls apply.
export function ethernet() {
	let out = [];
	let entries = {};
	let names = [];
	let skip = conduits();
	let context = { management: bridges.management_map() };

	for (let entry in links.all()) {
		if (!is_other_ethernet(entry, skip))
			continue;

		entries[entry.ifname] = entry;
		push(names, entry.ifname);
	}

	// Stable order by interface name, independent of kernel link order.
	for (let name in sort(names))
		push(out, ethernet_summary(entries[name], context));

	return out;
};

// Dynamic subset of ethernet() for the 2-second poll.
export function ethernet_live() {
	let out = [];
	let skip = conduits();

	for (let entry in links.all()) {
		if (!is_other_ethernet(entry, skip))
			continue;

		let state = link_state(entry.ifname, true);

		push(out, {
			name: entry.ifname,
			link: state.link,
			speed: state.speed,
			duplex: state.duplex,
			adminUp: util.has(entry.flags ?? [], 'UP'),
			operstate: state.operstate,
			counters: netdev_counters(entry.ifname)
		});
	}

	return out;
};

export function find(name) {
	for (let port in list())
		if (port.name == name)
			return port;

	return null;
};

// Build one port summary for a netdev that another provider owns. The caller
// supplies the provider identity and label; the sysfs and ubus reads are the
// same as for DSA ports.
export function summary_for(name, meta) {
	let entry = links.by_name(name);

	if (entry == null)
		return null;

	return port_summary(entry, meta);
};

function live_summary(entry) {
	let state = link_state(entry.ifname, true);

	return {
		name: entry.ifname,
		link: state.link,
		speed: state.speed,
		duplex: state.duplex,
		adminUp: util.has(entry.flags ?? [], 'UP'),
		operstate: state.operstate
	};
}

// Minimal link state for every DSA port. Sysfs and the cached `ip link` dump
// are enough on normal drivers; an up port whose driver does not publish
// `speed` in sysfs additionally asks netifd once per poll.
export function live() {
	let out = [];

	for (let entry in links.all())
		if (discovery.kind(entry) == 'dsa_port')
			push(out, live_summary(entry));

	return out;
};

export function live_for(name, meta) {
	if (!util.ifname_valid(name))
		return null;

	let entry = links.by_name(name);

	if (entry == null)
		return null;

	let status = live_summary(entry);

	if (meta != null) {
		status.provider = meta.provider ?? null;
		status.deviceId = meta.deviceId ?? null;
	}

	return status;
};

export function details(name, meta) {
	let port = meta != null ? summary_for(name, meta) : find(name);

	if (port == null)
		return null;

	let status = device_status(name) ?? {};
	let phy_address = util.sysfs_sub_int(name, 'phydev/address');
	let phy_id = util.sysfs_sub(name, 'phydev/phy_id');
	let phy_driver = util.readlink_basename(`${util.SYS_NET}/${name}/phydev/driver`);

	let stats = statistics.snapshot([ name ]);
	let counters = length(stats.ports) > 0 ? stats.ports[0].counters : null;

	port.phy = {
		address: phy_address,
		driver: phy_driver,
		id: phy_id
	};
	port.supportedModes = status['link-supported'] ?? null;
	port.advertisedModes = status['link-advertising'] ?? null;
	port.eee = eee_info(name);
	port.transceiver = transceiver_info(name);
	port.features = null;
	port.statistics = counters;

	return port;
};
