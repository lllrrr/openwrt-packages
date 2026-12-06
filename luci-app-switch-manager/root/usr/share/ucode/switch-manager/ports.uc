'use strict';

// Physical DSA port summaries and details. Only netdevs with DSA sysfs evidence
// are returned; plain Ethernet interfaces are reported separately by discovery
// and by their bridge.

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

function port_summary(entry, meta) {
	meta = meta ?? {};

	let name = entry.ifname;
	let status = device_status(name) ?? {};
	let operstate = lc(util.sysfs(name, 'operstate') ?? '');
	let carrier = util.sysfs(name, 'carrier');
	let speed = util.sysfs_int(name, 'speed');

	if (speed == null || speed <= 0 || speed == 4294967295)
		speed = speed_from(status.speed);

	let duplex = util.sysfs(name, 'duplex');

	if (duplex != null)
		duplex = lc(duplex);

	if (duplex != 'full' && duplex != 'half')
		duplex = null;

	let link = carrier == '1' || operstate == 'up';

	return {
		id: meta.id ?? `dsa:port:${name}`,
		provider: meta.provider ?? 'dsa',
		name: name,
		label: meta.label ?? util.sysfs(name, 'phys_port_name') ?? name,
		ifindex: entry.ifindex ?? null,
		deviceId: meta.deviceId ?? null,
		kind: meta.kind ?? 'dsa_port',
		link: link,
		adminUp: util.has(entry.flags ?? [], 'UP'),
		management: bridges.carries_management(name),
		operstate: operstate != '' ? uc(operstate) : (link ? 'UP' : 'DOWN'),
		speed: speed,
		duplex: duplex,
		autoneg: status.autoneg ?? null,
		mtu: entry.mtu ?? util.sysfs_int(name, 'mtu'),
		bridge: entry.master ?? null,
		vlans: vlans.membership(name),
		capabilities: {
			adminState: util.stat_is_file(`${util.SYS_NET}/${name}/flags`) ? 'supported' : 'unknown',
			eee: 'unknown'
		}
	};
}

export function list() {
	let out = [];
	let owners = {};

	for (let dev in discovery.devices())
		for (let port in dev.ports)
			owners[port] = dev.id;

	for (let entry in links.all()) {
		if (discovery.kind(entry) != 'dsa_port')
			continue;

		let port = port_summary(entry);

		port.deviceId = owners[entry.ifname] ?? null;
		push(out, port);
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
	port.features = null;
	port.statistics = counters;

	return port;
};
