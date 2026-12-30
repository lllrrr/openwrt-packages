'use strict';

// Configuration engine for bridge operations.
//
// Safety rules:
//   * every operation is validated before anything is written;
//   * the active UCI network file is copied to a backup before the commit;
//   * a rollback timer runs as a detached ucode process, so it survives a
//     lost browser connection or an rpcd restart;
//   * a second apply is refused while an unconfirmed change is pending;
//   * the management bridge cannot be modified or deleted from this module.

import * as fs from 'fs';
import * as uci from 'uci';
import * as ubus from 'ubus';
import * as util from 'switch-manager.util';
import * as links from 'switch-manager.links';
import * as discovery from 'switch-manager.discovery';
import * as bridges from 'switch-manager.bridges';
import * as providers from 'switch-manager.providers';
import * as ports from 'switch-manager.ports';
import * as sqm from 'switch-manager.sqm';
import * as ustp from 'switch-manager.ustp';

const NETWORK_FILE = '/etc/config/network';
const STATE_DIR = '/tmp/switch-manager';
const STATE_FILE = STATE_DIR + '/state.json';
const BACKUP_DIR = '/etc/switch-manager';
const BACKUP_FILE = BACKUP_DIR + '/network.backup';
// A pending change is normally protected by the /tmp watchdog. `/tmp` does not
// survive a reboot, so a copy of the applied file and a small marker are kept
// on persistent storage; boot.uc restores the backup before netifd starts if
// the change was never confirmed and the file was not modified afterwards.
const PENDING_FILE = BACKUP_DIR + '/pending.json';
const PENDING_COPY = BACKUP_DIR + '/pending.network';
const ROLLBACK_SCRIPT = '/usr/share/ucode/switch-manager/rollback.uc';
const BRIDGE_RE = /^br-[A-Za-z0-9_.-]{1,12}$/;
const TOKEN_RE = /^[A-Fa-f0-9-]{16,64}$/;
const MAX_VLANS = 128;
const MAX_MEMBERS_LENGTH = 32768;
const MAX_ISOLATION_PORTS = 32;

// The watchdog normally restores an unconfirmed change at its deadline. A
// short grace period keeps a late watchdog and a new apply from racing at the
// exact second the deadline passes.
const EXPIRY_GRACE = 10;

// Bridge options handled by netifd for years, so they are available on every
// supported OpenWrt release. Values are stored in the unit netifd expects:
// seconds for the STP timers and the MAC ageing time, an integer count for the
// IGMP robustness, and 1/100 s for the IGMP query interval. The bounds match
// the kernel checks (bridge/br_stp.c and br_multicast.c).
const ADVANCED_OPTIONS = [
	{ key: 'priority', fallback: 32768, min: 0, max: 65535 },
	{ key: 'forward_delay', fallback: 8, min: 2, max: 30 },
	{ key: 'hello_time', fallback: 1, min: 1, max: 10 },
	{ key: 'max_age', fallback: 10, min: 6, max: 40 },
	{ key: 'ageing_time', fallback: 300, min: 0, max: 86400 },
	{ key: 'robustness', fallback: 2, min: 1, max: 10 },
	{ key: 'query_interval', fallback: 12500, min: 100, max: 8640000 }
];

// Backups live in one fixed directory and are named by this module only, so a
// request can never name a path. The automatic snapshot is the rollback
// source; manual snapshots are kept newest-first up to MAX_MANUAL_BACKUPS.
const BACKUP_RE = /^network\.(backup|manual-[0-9]+)$/;
const MANUAL_BACKUP_RE = /^network\.manual-[0-9]+$/;
const MAX_MANUAL_BACKUPS = 10;
const MAX_BACKUP_SIZE = 1048576;

function write_file(path, text, mode) {
	if (fs.writefile(path, text) == null)
		return false;

	if (mode != null)
		fs.chmod(path, mode);

	return true;
}

function mkdir(path) {
	// lstat(), not stat(): a pre-created symlink must not redirect the state
	// or backup directory to another location.
	let st = fs.lstat(path);

	if (st != null) {
		if (st.type != 'directory')
			return false;

		fs.chmod(path, 448);

		return true;
	}

	if (fs.mkdir(path) == null)
		return false;

	fs.chmod(path, 448);

	return true;
}

export function read_state() {
	try {
		let value = fs.readfile(STATE_FILE);

		if (value == null)
			return null;

		let state = json(value);

		return type(state) == 'object' ? state : null;
	}
	catch (e) {
		return null;
	}
};

function write_state(state) {
	if (!mkdir(STATE_DIR))
		return false;

	let tmp = STATE_FILE + '.tmp';

	if (!write_file(tmp, sprintf('%J', state), 384))
		return false;

	return fs.rename(tmp, STATE_FILE) != null;
}

// Persist the boot guard. The applied copy is written first, then the marker
// that references it. A crash between the two leaves only an unreferenced
// copy, which boot.uc ignores; the reverse order could leave a marker whose
// comparison file is missing and therefore cannot prove the file is unchanged.
function write_pending(state) {
	if (!mkdir(BACKUP_DIR))
		return false;

	let applied = fs.readfile(NETWORK_FILE);

	if (applied == null || !write_file(PENDING_COPY, applied, 384))
		return false;

	let marker = {
		token: state.token,
		created: state.created,
		expires: state.expires,
		backup: BACKUP_FILE,
		applied: PENDING_COPY,
		action: state.action,
		name: state.name
	};
	let tmp = PENDING_FILE + '.tmp';

	if (!write_file(tmp, sprintf('%J', marker), 384)) {
		fs.unlink(PENDING_COPY);
		return false;
	}

	if (fs.rename(tmp, PENDING_FILE) == null) {
		fs.unlink(tmp);
		fs.unlink(PENDING_COPY);
		return false;
	}

	return true;
}

// Remove the marker before the applied copy, so an interruption can never
// leave a marker that points at a missing file. Returns false only when the
// marker is still present after the attempt; the caller must then refuse to
// confirm, because a reboot would restore an already-confirmed change.
function clear_pending() {
	fs.unlink(PENDING_FILE);
	fs.unlink(PENDING_COPY);

	return fs.lstat(PENDING_FILE) == null;
}

export function pending() {
	let state = read_state();

	if (state == null || state.confirmed || state.rolled_back)
		return null;

	return state;
};

// True once the confirmation window plus the grace period has passed. The
// state remains readable so the UI can still offer Confirm and Rollback.
function expired(state) {
	if (state == null || type(state.expires) != 'int')
		return false;

	return int(clock()[0]) > state.expires + EXPIRY_GRACE;
};

function token_valid(token) {
	return type(token) == 'string' && match(token, TOKEN_RE) != null;
}

function new_token() {
	try {
		let value = trim(fs.readfile('/proc/sys/kernel/random/uuid') ?? '');

		if (match(value, TOKEN_RE))
			return value;
	}
	catch (e) {
	}

	return sprintf('%08x-%08x', int(clock()[0]), int(clock()[1]));
}

function find_device(name) {
	let found = null;

	uci.cursor().foreach('network', 'device', function(section) {
		if (section['.type'] == 'device' && section.type == 'bridge' && section.name == name)
			found = section;
	});

	return found;
}

function bridge_vlan_sections(name) {
	let out = [];

	uci.cursor().foreach('network', 'bridge-vlan', function(section) {
		if (section.device == name)
			push(out, section['.name']);
	});

	return out;
}

function interfaces_using(name) {
	let out = [];

	uci.cursor().foreach('network', 'interface', function(section) {
		if (section.sm_managed == '1')
			return;

		if (section.device == name || section.ifname == name)
			push(out, section['.name']);
	});

	return out;
}

function managed_interfaces(name) {
	let out = [];

	uci.cursor().foreach('network', 'interface', function(section) {
		if (section.sm_managed != '1')
			return;

		if (section.device == name || section.ifname == name)
			push(out, section['.name']);
	});

	return out;
}

// netifd only instantiates a bridge that is referenced by an interface. Every
// bridge created here therefore gets a companion `proto none` interface
// carrying the sm_managed marker, which delete and update clean up again.
function ensure_managed_interface(cursor, name) {
	if (length(managed_interfaces(name)) > 0)
		return;

	cursor.foreach('network', 'interface', function() { });

	let sid = cursor.add('network', 'interface');

	cursor.set('network', sid, 'device', name);
	cursor.set('network', sid, 'proto', 'none');
	cursor.set('network', sid, 'sm_managed', '1');
}

function current_owner(port) {
	for (let bridge in bridges.list()) {
		if (util.has(bridge.ports, port) && !bridge.management)
			return bridge.name;

		if (util.has(bridge.ports, port) && bridge.management)
			return bridge.name;
	}

	return null;
}

function port_entry(port) {
	for (let entry in links.all())
		if (entry.ifname == port)
			return entry;

	return null;
}

function advanced_number(value) {
	if (type(value) == 'int')
		return value;

	if (type(value) == 'double') {
		let number = int(value);

		if (number == value)
			return number;
	}

	return null;
}

// Build the advanced option diff. A null entry means "leave the UCI option
// alone", so an untouched edit form does not rewrite the bridge section.
// Values equal to the effective current value are dropped for the same reason.
// The current values come from bridges.find(), which reads the running bridge
// and falls back to UCI for bridges that are not up. On create there is no
// current value: every supplied value is written explicitly so the resulting
// bridge matches the values the user saw in the form instead of a driver
// default that may differ.
function plan_advanced(request, current) {
	let raw = request?.advanced;

	if (raw == null)
		return { values: null };

	if (type(raw) != 'object')
		return { error: [ 'bridge.invalid_option', 'Advanced bridge options must be an object' ] };

	let values = {};

	for (let item in ADVANCED_OPTIONS) {
		let supplied = raw[item.key];

		if (supplied == null) {
			values[item.key] = null;
			continue;
		}

		let value = advanced_number(supplied);

		if (value == null || value < item.min || value > item.max)
			return { error: [ 'bridge.invalid_option', 'Advanced bridge option is out of range',
				{ option: item.key, min: item.min, max: item.max } ] };

		let now = current != null ? advanced_number(current[item.key]) : null;

		if (now == null)
			now = item.fallback;

		values[item.key] = (current != null && value == now) ? null : value;
	}

	return { values: values };
}

function stp_proto_value(value) {
	return value == 'stp' || value == 'rstp' ? value : null;
}

// The protocol to write when the user enables STP from the app. An explicit
// selection wins, then an existing explicit stp_proto, then an explicit 'stp'
// when ustp is installed so a plain STP toggle keeps its 802.1D meaning
// instead of silently becoming RSTP (ustp defaults to RSTP). Without ustp no
// protocol is written: the option would have no effect.
function desired_stp_proto(enabled, section, requested) {
	if (enabled !== true)
		return null;

	return stp_proto_value(requested) ?? stp_proto_value(section?.stp_proto) ??
		(ustp.available() ? 'stp' : null);
}

function plan_bridge(request) {
	let action = request?.action;
	let name = request?.name;

	if (action != 'bridge.create' && action != 'bridge.delete' && action != 'bridge.update')
		return { error: [ 'config.invalid_action', 'Unknown configuration action' ] };

	if (type(name) != 'string' || match(name, BRIDGE_RE) == null)
		return { error: [ 'bridge.invalid_name', 'Invalid bridge name', { bridge: name } ] };

	let bridge = find_device(name);
	let runtime = bridges.find(name);
	let existing = bridge != null || runtime != null;

	if (action == 'bridge.create' && existing)
		return { error: [ 'bridge.exists', 'Bridge already exists', { bridge: name } ] };

	if (action != 'bridge.create' && !existing)
		return { error: [ 'bridge.not_found', 'Bridge not found', { bridge: name } ] };

	if (runtime != null && runtime.management)
		return { error: [ 'bridge.management_protected',
			'The management bridge cannot be changed here', { bridge: name } ] };

	// "stp_proto" is the netifd option passed to the ustp daemon. Empty means
	// "not specified". An unknown value is rejected instead of silently
	// falling back, and RSTP is refused when the kernel has no helper to run
	// it, so the UI cannot claim a protocol the bridge would not use.
	let requested_proto = request?.stp_proto;

	if (requested_proto != null && requested_proto != '' &&
	    requested_proto != 'stp' && requested_proto != 'rstp')
		return { error: [ 'bridge.invalid_protocol', 'Unknown STP protocol',
			{ protocol: type(requested_proto) == 'string' ? requested_proto : null } ] };

	if (requested_proto == 'rstp' && !ustp.available())
		return { error: [ 'bridge.rstp_unavailable', 'RSTP requires the ustp package',
			{ protocol: 'rstp' } ] };

	if (action == 'bridge.delete') {
		let users = interfaces_using(name);

		if (length(users) > 0)
			return { error: [ 'bridge.in_use', 'Bridge is still used by a network interface',
				{ bridge: name, interfaces: users } ] };

		let members = runtime.ports ?? [];

		return { plan: { action: action, name: name, ports: [], members: members,
			remove_isolate: members, vlan_filtering: false,
			stp: false, stp_proto: null, igmp_snooping: false, advanced: null } };
	}

	let ports = request?.ports;

	if (type(ports) != 'array')
		return { error: [ 'bridge.invalid_ports', 'Ports must be an array' ] };

	if (length(ports) == 0)
		return { error: [ 'bridge.no_ports', 'At least one port is required' ] };

	if (length(ports) > 32)
		return { error: [ 'bridge.too_many_ports', 'Too many ports' ] };

	let clean = [];
	let seen = {};

	for (let port in ports) {
		if (!util.ifname_valid(port))
			return { error: [ 'port.invalid', 'Invalid interface name', { port: port } ] };

		if (seen[port])
			return { error: [ 'bridge.duplicate_port', 'Duplicate port', { port: port } ] };

		seen[port] = true;

		let entry = port_entry(port);

		if (entry == null)
			return { error: [ 'port.not_found', 'Port not found', { port: port } ] };

		let kind = discovery.kind(entry);

		if (kind == 'bridge' || kind == 'loopback')
			return { error: [ 'port.not_bridgeable', 'Interface cannot be a bridge port', { port: port } ] };

		let owner = current_owner(port);

		if (owner != null && owner != name && action != 'bridge.delete')
			return { error: [ 'bridge.port_in_use', 'Port is already a bridge member',
				{ port: port, bridge: owner } ] };

		push(clean, port);
	}

	let removed = [];

	if (action == 'bridge.update')
		for (let port in runtime.ports ?? [])
			if (seen[port] !== true)
				push(removed, port);

	let advanced = plan_advanced(request, action == 'bridge.update' ? runtime?.advanced : null);

	if (advanced.error != null)
		return { error: advanced.error };

	return {
		plan: {
			action: action,
			name: name,
			ports: clean,
			remove_isolate: removed,
			vlan_filtering: request?.vlan_filtering === true,
			stp: request?.stp === true,
			stp_proto: desired_stp_proto(request?.stp === true, bridge, requested_proto),
			igmp_snooping: request?.igmp_snooping === true,
			advanced: advanced.values
		}
	};
}

function admin_up(name) {
	let entry = port_entry(name);

	return entry != null ? util.has(entry.flags ?? [], 'UP') : null;
}

// Non-switch Ethernet MACs published by ports.ethernet(). They are real
// kernel netdevs owned by the SoC, not by a switching provider.
function ethernet_entry(name) {
	for (let iface in ports.ethernet())
		if (iface.name == name)
			return iface;

	return null;
}

// Interfaces this module may administratively enable or disable: switch ports
// from a provider plus non-switch Ethernet MACs. Bridges, VLANs, wireless and
// other virtual devices are deliberately excluded.
function controllable(name) {
	for (let port in providers.listPorts())
		if (port.name == name)
			return true;

	return ethernet_entry(name) != null;
}

function plan_port(request) {
	if (request?.action != 'port.state')
		return { error: [ 'config.invalid_action', 'Unknown configuration action' ] };

	let name = request?.device;

	if (!util.ifname_valid(name))
		return { error: [ 'port.invalid', 'Invalid interface name', { port: name } ] };

	if (type(request?.enabled) != 'bool')
		return { error: [ 'port.invalid_state', 'The port state must be a boolean' ] };

	if (!controllable(name))
		return { error: [ 'port.not_found', 'Port not found', { port: name } ] };

	return {
		plan: {
			action: 'port.state',
			device: name,
			enabled: request.enabled,
			current: admin_up(name),
			management: bridges.carries_management(name)
		}
	};
}

// MTU is a netifd device option too: `option mtu` on the interface's plain
// `config device` section. Only non-switch Ethernet MACs are handled here; the
// switch providers report their own port data and do not expose MTU writes.
function plan_mtu(request) {
	if (request?.action != 'port.mtu')
		return { error: [ 'config.invalid_action', 'Unknown configuration action' ] };

	let name = request?.device;

	if (!util.ifname_valid(name))
		return { error: [ 'port.invalid', 'Invalid interface name', { port: name } ] };

	if (type(request?.mtu) != 'int')
		return { error: [ 'port.invalid_mtu', 'The MTU must be an integer' ] };

	let entry = ethernet_entry(name);

	if (entry == null)
		return { error: [ 'port.not_found', 'Port not found', { port: name } ] };

	// The kernel exposes the usable range of each netdev. Fall back to the
	// generic IPv4 minimum and the Ethernet frame limit when it is absent.
	let min = type(entry.min_mtu) == 'int' ? entry.min_mtu : 68;
	let max = type(entry.max_mtu) == 'int' ? entry.max_mtu : 65535;

	if (request.mtu < min || request.mtu > max)
		return { error: [ 'port.mtu_range', 'The MTU is outside the range supported by this interface',
			{ min: min, max: max } ] };

	return {
		plan: {
			action: 'port.mtu',
			device: name,
			mtu: request.mtu,
			current: entry.mtu,
			min: min,
			max: max,
			management: entry.management === true
		}
	};
}

// EEE is a netifd device option rather than a PHY register write: netifd asks
// the driver to change the Energy-Efficient Ethernet state of the port. The
// control is only offered when ethtool observed actual EEE support, so a port
// whose driver has no EEE can never receive the option through the API.
function plan_eee(request) {
	if (request?.action != 'port.eee')
		return { error: [ 'config.invalid_action', 'Unknown configuration action' ] };

	let name = request?.device;

	if (!util.ifname_valid(name))
		return { error: [ 'port.invalid', 'Invalid interface name', { port: name } ] };

	if (type(request?.enabled) != 'bool')
		return { error: [ 'port.invalid_state', 'The port state must be a boolean' ] };

	let listed = false;

	for (let port in providers.listPorts())
		if (port.name == name)
			listed = true;

	if (!listed)
		return { error: [ 'port.not_found', 'Port not found', { port: name } ] };

	let eee = providers.portDetails(name)?.eee;

	if (eee?.supported !== true)
		return { error: [ 'port.eee_unsupported', 'Energy-efficient Ethernet is not supported on this port',
			{ port: name } ] };

	return {
		plan: {
			action: 'port.eee',
			device: name,
			enabled: request.enabled,
			current: eee.enabled,
			management: bridges.carries_management(name)
		}
	};
}

function plan_vlan(request) {
	let device = request?.device;

	if (request?.action != 'vlan.sync')
		return { error: [ 'config.invalid_action', 'Unknown configuration action' ] };

	if (!util.ifname_valid(device))
		return { error: [ 'bridge.invalid_name', 'Invalid bridge name', { bridge: device } ] };

	let bridge = bridges.find(device);

	if (bridge == null)
		return { error: [ 'bridge.not_found', 'Bridge not found', { bridge: device } ] };

	// VLAN sections are persistent UCI objects; a bridge that only exists at
	// runtime has no device section that could carry vlan_filtering.
	if (find_device(device) == null)
		return { error: [ 'vlan.device_unmanaged',
			'Bridge has no persistent configuration', { bridge: device } ] };

	let raw = request?.members;

	if (type(raw) != 'string' || length(raw) > MAX_MEMBERS_LENGTH)
		return { error: [ 'vlan.invalid_members', 'Invalid VLAN membership data' ] };

	let doc;

	try {
		doc = json(raw);
	}
	catch (e) {
		return { error: [ 'vlan.invalid_members', 'Invalid VLAN membership data' ] };
	}

	if (type(doc) != 'array')
		return { error: [ 'vlan.invalid_members', 'Invalid VLAN membership data' ] };

	if (length(doc) > MAX_VLANS)
		return { error: [ 'vlan.too_many', 'Too many VLANs' ] };

	let allowed = {};

	for (let port in bridge.ports)
		allowed[port] = true;

	let seen_vlan = {};
	let pvid_port = {};
	let clean = [];

	for (let entry in doc) {
		let id = entry?.vlan;

		if (type(id) != 'int' || id < 1 || id > 4094)
			return { error: [ 'vlan.invalid_id', 'VLAN ID must be between 1 and 4094', { vlan: id } ] };

		if (seen_vlan[id])
			return { error: [ 'vlan.duplicate', 'Duplicate VLAN ID', { vlan: id } ] };

		seen_vlan[id] = true;

		let members = entry?.ports;

		if (type(members) != 'array')
			return { error: [ 'vlan.invalid_members', 'Invalid VLAN membership data', { vlan: id } ] };

		let ports = [];
		let seen_port = {};

		for (let member in members) {
			let name = member?.name;

			if (!util.ifname_valid(name))
				return { error: [ 'port.invalid', 'Invalid interface name', { port: name } ] };

			if (allowed[name] !== true)
				return { error: [ 'vlan.port_not_member', 'Port is not a member of this bridge',
					{ port: name, bridge: device } ] };

			if (seen_port[name])
				return { error: [ 'vlan.duplicate_port', 'Duplicate port in VLAN',
					{ port: name, vlan: id } ] };

			seen_port[name] = true;

			let tagged = member?.tagged === true;
			let pvid = member?.pvid === true;

			if (pvid && tagged)
				return { error: [ 'vlan.pvid_tagged', 'The PVID must be untagged',
					{ port: name, vlan: id } ] };

			// A port has at most one untagged (PVID) VLAN.
			if (pvid) {
				if (pvid_port[name] != null)
					return { error: [ 'vlan.multiple_pvid', 'A port can have only one untagged VLAN',
						{ port: name, vlan: id } ] };

				pvid_port[name] = id;
			}

			push(ports, { name: name, tagged: tagged, pvid: pvid });
		}

		// Empty VLANs are not persisted; removing a VLAN is done by deleting
		// its section, not by keeping a memberless one.
		if (length(ports) == 0)
			return { error: [ 'vlan.no_ports', 'A VLAN needs at least one port', { vlan: id } ] };

		push(clean, { vlan: id, ports: ports });
	}

	clean = sort(clean, function(a, b) { return a.vlan - b.vlan; });

	return {
		plan: {
			action: 'vlan.sync',
			device: device,
			vlans: clean,
			management: bridge.management === true
		}
	};
}

function plan_isolation(request) {
	let device = request?.device;

	if (request?.action != 'isolation.sync')
		return { error: [ 'config.invalid_action', 'Unknown configuration action' ] };

	if (!util.ifname_valid(device))
		return { error: [ 'bridge.invalid_name', 'Invalid bridge name', { bridge: device } ] };

	let bridge = bridges.find(device);

	if (bridge == null)
		return { error: [ 'bridge.not_found', 'Bridge not found', { bridge: device } ] };

	let raw = request?.members;

	if (type(raw) != 'string' || length(raw) > 4096)
		return { error: [ 'isolation.invalid_members', 'Invalid isolation data' ] };

	let doc;

	try {
		doc = json(raw);
	}
	catch (e) {
		return { error: [ 'isolation.invalid_members', 'Invalid isolation data' ] };
	}

	if (type(doc) != 'array' || length(doc) > MAX_ISOLATION_PORTS)
		return { error: [ 'isolation.invalid_members', 'Invalid isolation data' ] };

	let allowed = {};

	for (let port in bridge.ports)
		allowed[port] = true;

	let seen = {};
	let clean = [];

	for (let entry in doc) {
		let name = entry?.name;

		if (!util.ifname_valid(name))
			return { error: [ 'port.invalid', 'Invalid interface name', { port: name } ] };

		if (allowed[name] !== true)
			return { error: [ 'vlan.port_not_member', 'Port is not a member of this bridge',
				{ port: name, bridge: device } ] };

		if (seen[name])
			return { error: [ 'isolation.duplicate_port', 'Duplicate port', { port: name } ] };

		seen[name] = true;
		push(clean, { name: name, isolated: entry?.isolated === true });
	}

	return {
		plan: {
			action: 'isolation.sync',
			device: device,
			ports: clean,
			management: bridge.management === true
		}
	};
}

// `isolate` lives on the plain device section of a bridge member. When a port
// leaves a bridge, the leftover option would silently isolate it the next time
// it joins another bridge, so clear it unless another bridge still owns it.
function clear_isolate(cursor, names, except) {
	let sections = {};

	cursor.foreach('network', 'device', function(section) {
		if (section.name == null || (section.type != null && section.type != ''))
			return;

		sections[section.name] = section['.name'];
	});

	for (let name in names ?? []) {
		let sid = sections[name];

		if (sid == null)
			continue;

		let owned_elsewhere = false;

		for (let bridge in bridges.list())
			if (bridge.name != except && util.has(bridge.ports, name))
				owned_elsewhere = true;

		if (!owned_elsewhere)
			cursor.delete('network', sid, 'isolate');
	}
}

function apply_plan(plan) {
	let cursor = uci.cursor();

	// The ucode uci cursor only allocates new section names after the package
	// has been parsed; force a read before adding a section.
	cursor.foreach('network', 'device', function() { });

	if (plan.action == 'vlan.sync') {
		cursor.foreach('network', 'bridge-vlan', function() { });

		for (let sid in bridge_vlan_sections(plan.device))
			cursor.delete('network', sid);

		for (let entry in plan.vlans) {
			let sid = cursor.add('network', 'bridge-vlan');

			cursor.set('network', sid, 'device', plan.device);
			cursor.set('network', sid, 'vlan', sprintf('%d', entry.vlan));

			let ports = [];

			for (let member in entry.ports) {
				if (member.tagged)
					push(ports, `${member.name}:t`);
				else if (member.pvid)
					push(ports, `${member.name}:u*`);
				else
					push(ports, `${member.name}:u`);
			}

			cursor.set('network', sid, 'ports', ports);
		}

		let target = find_device(plan.device);

		if (target == null)
			return false;

		if (length(plan.vlans) > 0)
			cursor.set('network', target['.name'], 'vlan_filtering', '1');
		else
			cursor.delete('network', target['.name'], 'vlan_filtering');

		return cursor.commit('network');
	}

	if (plan.action == 'isolation.sync') {
		cursor.foreach('network', 'device', function() { });

		// Only plain port device sections are used. Sections with a type
		// (bridge, 8021q, ...) describe other netdevs and must not be touched.
		let sections = {};

		cursor.foreach('network', 'device', function(section) {
			if (section.name == null || (section.type != null && section.type != ''))
				return;

			sections[section.name] = section['.name'];
		});

		for (let member in plan.ports) {
			let sid = sections[member.name];

			if (sid == null) {
				sid = cursor.add('network', 'device');
				cursor.set('network', sid, 'name', member.name);
			}

			if (member.isolated)
				cursor.set('network', sid, 'isolate', '1');
			else
				cursor.delete('network', sid, 'isolate');
		}

		return cursor.commit('network');
	}

	if (plan.action == 'port.state') {
		let sid = null;
		let section = null;

		cursor.foreach('network', 'device', function(s) {
			if (s.name == plan.device && (s.type == null || s.type == '')) {
				sid = s['.name'];
				section = s;
			}
		});

		if (sid == null) {
			if (plan.enabled)
				return true;

			sid = cursor.add('network', 'device');
			cursor.set('network', sid, 'name', plan.device);
		}

		if (plan.enabled) {
			cursor.delete('network', sid, 'enabled');

			// A section created only to disable the port must not stay behind as
			// an empty `config device`. Keep it when it carries anything else.
			let other = false;

			for (let key in section ?? {})
				if (key != '.name' && key != '.type' && key != '.anonymous' &&
				    key != '.index' && key != 'name' && key != 'enabled')
					other = true;

			if (!other)
				cursor.delete('network', sid);
		}
		else {
			cursor.set('network', sid, 'enabled', '0');
		}

		return cursor.commit('network');
	}

	if (plan.action == 'port.mtu') {
		let sid = null;

		cursor.foreach('network', 'device', function(s) {
			if (s.name == plan.device && (s.type == null || s.type == ''))
				sid = s['.name'];
		});

		if (sid == null) {
			sid = cursor.add('network', 'device');
			cursor.set('network', sid, 'name', plan.device);
		}

		cursor.set('network', sid, 'mtu', sprintf('%d', plan.mtu));

		return cursor.commit('network');
	}

	if (plan.action == 'port.eee') {
		let sid = null;

		cursor.foreach('network', 'device', function(s) {
			if (s.name == plan.device && (s.type == null || s.type == ''))
				sid = s['.name'];
		});

		if (sid == null) {
			sid = cursor.add('network', 'device');
			cursor.set('network', sid, 'name', plan.device);
		}

		cursor.set('network', sid, 'eee', plan.enabled ? '1' : '0');

		return cursor.commit('network');
	}

	if (plan.action == 'bridge.delete') {
		for (let sid in bridge_vlan_sections(plan.name))
			cursor.delete('network', sid);

		for (let sid in managed_interfaces(plan.name))
			cursor.delete('network', sid);

		let section = find_device(plan.name);

		if (section == null)
			return false;

		cursor.delete('network', section['.name']);
		clear_isolate(cursor, plan.remove_isolate, plan.name);

		return cursor.commit('network');
	}

	let section = find_device(plan.name);
	let sid;

	if (section == null) {
		sid = cursor.add('network', 'device');
		cursor.set('network', sid, 'name', plan.name);
		cursor.set('network', sid, 'type', 'bridge');
	}
	else {
		sid = section['.name'];
	}

	cursor.set('network', sid, 'ports', plan.ports);

	if (plan.vlan_filtering)
		cursor.set('network', sid, 'vlan_filtering', '1');
	else
		cursor.delete('network', sid, 'vlan_filtering');

	if (plan.stp) {
		cursor.set('network', sid, 'stp', '1');

		// Never write stp_kernel: netifd parses it into the same field as
		// stp in the supported releases, so writing it would change STP
		// semantics behind the user's back.
		if (plan.stp_proto != null)
			cursor.set('network', sid, 'stp_proto', plan.stp_proto);
	}
	else {
		cursor.delete('network', sid, 'stp');
		cursor.delete('network', sid, 'stp_proto');
	}

	if (plan.igmp_snooping)
		cursor.set('network', sid, 'igmp_snooping', '1');
	else
		cursor.delete('network', sid, 'igmp_snooping');

	if (plan.advanced != null)
		for (let item in ADVANCED_OPTIONS) {
			let value = plan.advanced[item.key];

			if (value != null)
				cursor.set('network', sid, item.key, sprintf('%d', value));
		}

	ensure_managed_interface(cursor, plan.name);
	clear_isolate(cursor, plan.remove_isolate, plan.name);

	return cursor.commit('network');
}

function backup_network() {
	if (!mkdir(BACKUP_DIR))
		return false;

	let text = fs.readfile(NETWORK_FILE);

	if (text == null)
		return false;

	return write_file(BACKUP_FILE, text, 384);
}

function restore_network() {
	let text = fs.readfile(BACKUP_FILE);

	if (text == null)
		return false;

	return write_file(NETWORK_FILE, text, 384);
}

function reload_network() {
	try {
		let bus = ubus.connect();

		if (bus == null)
			return false;

		let ok = bus.call('network', 'reload');

		return ok != null;
	}
	catch (e) {
		return false;
	}
}

// Recover an unconfirmed change whose watchdog never restored it, for example
// because the watchdog process was killed or could not take the lock. Called
// under the configuration lock, so no confirm or apply can race with it.
// Returns null when there is nothing to recover, an error object when the
// restore failed, and an ok object after a successful recovery.
function recover_expired(state) {
	if (!expired(state))
		return null;

	if (!restore_network())
		return { ok: false, code: 'config.restore_failed',
			message: 'Unable to restore the expired configuration' };

	clear_pending();

	state.rolled_back = true;
	state.rolled_back_at = int(clock()[0]);
	state.error = 'expired_without_watchdog';
	write_state(state);
	reload_network();

	return { ok: true };
}

function backup_entry(name) {
	let st = fs.lstat(`${BACKUP_DIR}/${name}`);

	if (st == null || st.type != 'file')
		return null;

	return {
		name: name,
		size: st.size,
		timestamp: int(st.mtime),
		automatic: name == 'network.backup'
	};
}

export function list_backups() {
	let out = [];
	let names = fs.lsdir(BACKUP_DIR);

	if (type(names) != 'array')
		names = [];

	for (let name in names) {
		if (type(name) != 'string' || !match(name, BACKUP_RE))
			continue;

		let entry = backup_entry(name);

		if (entry != null)
			push(out, entry);
	}

	sort(out, function(a, b) { return b.timestamp - a.timestamp; });

	return { backups: out, retention: MAX_MANUAL_BACKUPS };
};

// Keep the newest manual snapshots. The automatic rollback snapshot is never
// pruned here: it is replaced only by the next configuration change.
function prune_manual() {
	let names = fs.lsdir(BACKUP_DIR);

	if (type(names) != 'array')
		return;

	let manual = [];

	for (let name in names)
		if (type(name) == 'string' && match(name, MANUAL_BACKUP_RE))
			push(manual, name);

	if (length(manual) <= MAX_MANUAL_BACKUPS)
		return;

	sort(manual);

	while (length(manual) > MAX_MANUAL_BACKUPS)
		fs.unlink(`${BACKUP_DIR}/${shift(manual)}`);
}

export function backup_manual() {
	if (!mkdir(BACKUP_DIR))
		return { ok: false, code: 'config.backup_failed', message: 'Unable to create the backup directory' };

	let text = fs.readfile(NETWORK_FILE);

	if (text == null)
		return { ok: false, code: 'config.backup_failed', message: 'Unable to read the network configuration' };

	let name = `network.manual-${int(clock()[0])}`;

	if (!write_file(`${BACKUP_DIR}/${name}`, text, 384))
		return { ok: false, code: 'config.backup_failed', message: 'Unable to write the backup' };

	prune_manual();

	return { ok: true, name: name, size: length(text), timestamp: int(clock()[0]) };
};

// Delete a snapshot listed by list_backups(). The name is always a bare
// filename matching BACKUP_RE. The automatic rollback snapshot is the source
// used by the watchdog and boot guard, so it cannot be removed while a change
// is pending or a boot-guard marker still points at it.
function delete_backup_locked(name) {
	if (type(name) != 'string' || !match(name, BACKUP_RE))
		return { ok: false, code: 'config.invalid_backup', message: 'Invalid backup name' };

	if (name == 'network.backup' && (pending() != null || fs.lstat(PENDING_FILE) != null))
		return { ok: false, code: 'config.backup_in_use',
			message: 'The rollback snapshot is in use by a pending configuration change' };

	let path = `${BACKUP_DIR}/${name}`;
	let st = fs.lstat(path);

	if (st == null || st.type != 'file')
		return { ok: false, code: 'config.backup_missing', message: 'The backup was not found' };

	fs.unlink(path);

	if (fs.lstat(path) != null)
		return { ok: false, code: 'config.backup_delete_failed', message: 'Unable to delete the backup' };

	return { ok: true, name: name };
};

export function delete_backup(name) {
	if (!util.lock_acquire())
		return { ok: false, code: 'config.busy', message: 'Another configuration change is in progress' };

	let result;

	try {
		result = delete_backup_locked(name);
	}
	catch (e) {
		util.lock_release();
		die(e);
	}

	util.lock_release();

	return result;
};

// ---------------------------------------------------------------------
// Change preview. validate() returns a list of the UCI options the plan
// would add, change or remove, so the dialog can show the diff before the
// user applies anything. The list is descriptive only: apply_plan() remains
// the single writer.

function change(section, option, from, to) {
	return { section: section, option: option, from: from, to: to };
}

function join_list(list) {
	let out = '';

	for (let item in list)
		out += (out == '' ? '' : ' ') + item;

	return out;
}

function ports_list(value) {
	let out = [];

	if (type(value) == 'array') {
		for (let item in value)
			if (type(item) == 'string' && length(item) > 0)
				push(out, item);
	}
	else if (type(value) == 'string') {
		for (let item in split(trim(value), ' '))
			if (length(item) > 0)
				push(out, item);
	}

	sort(out);

	return out;
}

function ports_text(value) {
	return join_list(ports_list(value));
}

function option_text(section, option) {
	let value = section != null ? section[option] : null;

	if (value == null)
		return null;

	if (type(value) == 'array')
		return join_list(value);

	return sprintf('%s', value);
}

function plain_device(name) {
	let found = null;

	uci.cursor().foreach('network', 'device', function(section) {
		if (section['.type'] == 'device' && (section.type == null || section.type == '') &&
		    section.name == name)
			found = section;
	});

	return found;
}

function push_option(out, label, section, option, desired) {
	let from = option_text(section, option);

	if (from == desired)
		return;

	push(out, change(label, option, from, desired));
}

function flag_value(on) {
	return on ? '1' : null;
}

function has_other_options(section) {
	for (let key in section ?? {})
		if (key != '.name' && key != '.type' && key != '.anonymous' &&
		    key != '.index' && key != 'name' && key != 'enabled')
			return true;

	return false;
}

function changes_bridge(plan) {
	let out = [];
	let label = `config device '${plan.name}'`;
	let section = find_device(plan.name);

	if (plan.action == 'bridge.delete') {
		push(out, change(label, 'delete', 'present', null));

		for (let sid in bridge_vlan_sections(plan.name))
			push(out, change(`config bridge-vlan '${sid}'`, 'delete', 'present', null));

		for (let sid in managed_interfaces(plan.name))
			push(out, change(`config interface '${sid}'`, 'delete', 'present', null));

		for (let port in plan.members ?? []) {
			let device = plain_device(port);
			let owned_elsewhere = false;

			for (let bridge in bridges.list())
				if (bridge.name != plan.name && util.has(bridge.ports, port))
					owned_elsewhere = true;

			if (!owned_elsewhere && option_text(device, 'isolate') != null)
				push(out, change(`config device '${port}'`, 'isolate',
					option_text(device, 'isolate'), null));
		}

		return out;
	}

	if (plan.action == 'bridge.create') {
		push(out, change(label, 'create', null, 'bridge'));
		push(out, change(label, 'ports', null, join_list(plan.ports)));
	}
	else if (section != null) {
		let from_ports = ports_text(section.ports);
		let to_ports = ports_text(plan.ports);

		if (from_ports != to_ports)
			push(out, change(label, 'ports',
				option_text(section, 'ports'), join_list(plan.ports)));
	}

	push_option(out, label, section, 'vlan_filtering', flag_value(plan.vlan_filtering));
	push_option(out, label, section, 'stp', flag_value(plan.stp));

	if (plan.stp) {
		if (plan.stp_proto != null)
			push_option(out, label, section, 'stp_proto', plan.stp_proto);
	}
	else {
		// Both options belong to the STP toggle: leaving stp_proto behind
		// would apply a stale protocol the next time STP is enabled.
		push_option(out, label, section, 'stp_proto', null);
	}

	push_option(out, label, section, 'igmp_snooping', flag_value(plan.igmp_snooping));

	// The effective value can come from the running bridge when the UCI option
	// was never written, so show that value instead of "none" in the preview.
	let current = plan.advanced != null ? bridges.find(plan.name) : null;
	let effective = current?.advanced ?? {};

	if (plan.advanced != null)
		for (let item in ADVANCED_OPTIONS) {
			let value = plan.advanced[item.key];

			if (value == null)
				continue;

			let from = option_text(section, item.key);

			if (from == null && effective[item.key] != null)
				from = sprintf('%d', effective[item.key]);

			push(out, change(label, item.key, from, sprintf('%d', value)));
		}

	if (length(managed_interfaces(plan.name)) == 0)
		push(out, change(`config interface (auto for ${plan.name})`, 'create', null,
			'proto=none, sm_managed=1'));

	return out;
}

function current_vlans(device) {
	let out = {};

	uci.cursor().foreach('network', 'bridge-vlan', function(section) {
		if (section.device != device)
			return;

		out[sprintf('%d', int(section.vlan))] = section.ports;
	});

	return out;
}

function planned_vlans(plan) {
	let out = {};

	for (let entry in plan.vlans) {
		let ports = [];

		for (let member in entry.ports) {
			if (member.tagged)
				push(ports, `${member.name}:t`);
			else if (member.pvid)
				push(ports, `${member.name}:u*`);
			else
				push(ports, `${member.name}:u`);
		}

		out[sprintf('%d', entry.vlan)] = ports;
	}

	return out;
}

function changes_vlan(plan) {
	let out = [];
	let current = current_vlans(plan.device);
	let wanted = planned_vlans(plan);
	let seen = {};

	for (let id in current) {
		seen[id] = true;

		if (wanted[id] == null)
			push(out, change(`config bridge-vlan '${plan.device}/${id}'`, 'delete',
				ports_text(current[id]), null));
		else if (ports_text(current[id]) != ports_text(wanted[id]))
			push(out, change(`config bridge-vlan '${plan.device}/${id}'`, 'ports',
				option_text({ ports: current[id] }, 'ports'),
				join_list(wanted[id])));
	}

	for (let id in wanted)
		if (seen[id] !== true && current[id] == null)
			push(out, change(`config bridge-vlan '${plan.device}/${id}'`, 'create',
				null, join_list(wanted[id])));

	let section = find_device(plan.device);

	push_option(out, `config device '${plan.device}'`, section, 'vlan_filtering',
		flag_value(length(plan.vlans) > 0));

	return out;
}

function changes_isolation(plan) {
	let out = [];

	for (let member in plan.ports) {
		let section = plain_device(member.name);
		let label = `config device '${member.name}'`;

		if (section == null) {
			if (!member.isolated)
				continue;

			push(out, change(label, 'create', null, 'device'));
			push(out, change(label, 'isolate', null, '1'));
			continue;
		}

		push_option(out, label, section, 'isolate', flag_value(member.isolated));
	}

	return out;
}

function changes_port(plan) {
	let out = [];
	let section = plain_device(plan.device);
	let label = `config device '${plan.device}'`;

	if (!plan.enabled) {
		push_option(out, label, section, 'enabled', '0');
		return out;
	}

	if (section == null || option_text(section, 'enabled') == null)
		return out;

	if (!has_other_options(section))
		push(out, change(label, 'delete', 'present', null));
	else
		push(out, change(label, 'enabled', option_text(section, 'enabled'), null));

	return out;
}

function changes_eee(plan) {
	let out = [];
	let section = plain_device(plan.device);
	let label = `config device '${plan.device}'`;

	push_option(out, label, section, 'eee', plan.enabled ? '1' : '0');

	return out;
}

function changes_mtu(plan) {
	let out = [];
	let section = plain_device(plan.device);
	let label = `config device '${plan.device}'`;

	push_option(out, label, section, 'mtu', sprintf('%d', plan.mtu));

	return out;
}

function preview_plan(plan) {
	if (plan.action == 'vlan.sync')
		return changes_vlan(plan);

	if (plan.action == 'isolation.sync')
		return changes_isolation(plan);

	if (plan.action == 'port.state')
		return changes_port(plan);

	if (plan.action == 'port.eee')
		return changes_eee(plan);

	if (plan.action == 'port.mtu')
		return changes_mtu(plan);

	return changes_bridge(plan);
}

export function validate(request) {
	let action = request?.action;
	let is_vlan = type(action) == 'string' && match(action, /^vlan\./) != null;
	let is_isolation = action == 'isolation.sync';
	let is_port = action == 'port.state';
	let is_eee = action == 'port.eee';
	let is_mtu = action == 'port.mtu';
	let result = is_vlan ? plan_vlan(request)
		: is_isolation ? plan_isolation(request)
		: is_eee ? plan_eee(request)
		: is_mtu ? plan_mtu(request)
		: is_port ? plan_port(request)
		: plan_bridge(request);

	if (result.error != null)
		return { ok: false, code: result.error[0], message: result.error[1], params: result.error[2] };

	let warnings = [];
	let disruptive = false;

	// VLAN changes on the bridge that carries a management address can cut the
	// current session. They are allowed because the rollback timer protects
	// them, but the caller is told before applying. An EEE change renegotiates
	// the link and an MTU change can break the current path, so both are
	// treated the same way; re-enabling a port is not disruptive.
	if (result.plan.management === true) {
		if (is_port || is_eee || is_mtu) {
			if (is_eee || is_mtu || result.plan.enabled === false) {
				push(warnings, 'management_interface');
				disruptive = true;
			}
		}
		else {
			push(warnings, 'management_bridge');
			disruptive = true;
		}
	}

	// SQM is never modified, but changing a bridge or port it shapes can alter
	// its traffic handling. The caller decides how to surface this warning.
	let sqm_targets = sqm.affected(result.plan);

	if (length(sqm_targets) > 0)
		push(warnings, 'sqm_managed');

	return {
		ok: true,
		plan: result.plan,
		changes: preview_plan(result.plan),
		disruptive: disruptive,
		warnings: warnings,
		sqm: { affected: length(sqm_targets) > 0, interfaces: sqm_targets }
	};
};

// ucode's sleep() is not a blocking wait on this platform, so the delay is
// done by the shell: it sleeps for the full rollback window and only then
// runs the watchdog, which restores the file unless the change was confirmed
// in the meantime. The token ties the watchdog to this exact change so a
// stale watchdog cannot roll back a newer one.
function start_watchdog(token, seconds) {
	let command = sprintf("setsid sh -c 'sleep %d; exec /usr/bin/ucode %s %s' >/dev/null 2>&1 &",
		seconds, ROLLBACK_SCRIPT, token);

	try {
		let p = fs.popen(command, 'r');

		if (p)
			p.close();

		return true;
	}
	catch (e) {
		return false;
	}
}

function apply_locked(request, timeout) {
	// Recover before validating: an expired change still needs to be rolled
	// back, and the validation must read the configuration that will actually
	// be in effect when the new plan is applied.
	let active = pending();

	if (active != null) {
		let recovered = recover_expired(active);

		if (recovered != null && recovered.ok === false)
			return recovered;

		if (recovered == null)
			return { ok: false, code: 'config.busy', message: 'A configuration change is already pending' };
	}

	let check = validate(request);

	if (!check.ok)
		return { ok: false, code: check.code, message: check.message, params: check.params };

	let token = new_token();

	if (!backup_network())
		return { ok: false, code: 'config.backup_failed', message: 'Unable to create a configuration backup' };

	if (!apply_plan(check.plan)) {
		restore_network();
		return { ok: false, code: 'config.apply_failed', message: 'Unable to apply the configuration' };
	}

	let seconds = type(timeout) == 'int' ? timeout : 120;

	if (seconds < 30)
		seconds = 30;

	if (seconds > 300)
		seconds = 300;

	let state = {
		token: token,
		created: int(clock()[0]),
		expires: int(clock()[0]) + seconds,
		confirmed: false,
		rolled_back: false,
		backup: BACKUP_FILE,
		action: check.plan.action,
		name: check.plan.name ?? check.plan.device
	};

	if (!write_state(state)) {
		restore_network();
		reload_network();
		return { ok: false, code: 'config.state_failed', message: 'Unable to write the rollback state' };
	}

	// Unlike the watchdog, this survives a reboot. Failure is treated as a
	// failed apply rather than leaving a change that could not be recovered.
	if (!write_pending(state)) {
		clear_pending();
		restore_network();
		reload_network();

		state.rolled_back = true;
		state.rolled_back_at = int(clock()[0]);
		state.error = 'persist_failed';
		write_state(state);

		return { ok: false, code: 'config.state_failed', message: 'Unable to persist the rollback state' };
	}

	// ucode's sleep() is not a blocking wait on this platform, so the delay is
	// done by the shell: it sleeps for the full rollback window and only then
	// runs the watchdog, which restores the file unless the change was
	// confirmed in the meantime. The token ties the watchdog to this exact
	// change so a stale watchdog cannot roll back a newer one.
	if (!start_watchdog(token, seconds)) {
		clear_pending();
		restore_network();
		reload_network();

		// The change is already restored, so it must not keep the pending
		// slot occupied: without this a failed fork would block every later
		// apply until the user found the Rollback button.
		state.rolled_back = true;
		state.rolled_back_at = int(clock()[0]);
		state.error = 'timer_failed';
		write_state(state);

		return { ok: false, code: 'config.timer_failed', message: 'Unable to start the rollback timer' };
	}

	reload_network();

	return {
		ok: true,
		token: token,
		expires: seconds,
		backup: BACKUP_FILE,
		plan: check.plan
	};
};

export function apply(request, timeout) {
	if (!util.lock_acquire())
		return { ok: false, code: 'config.busy', message: 'Another configuration change is in progress' };

	let result;

	try {
		result = apply_locked(request, timeout);
	}
	catch (e) {
		util.lock_release();
		die(e);
	}

	util.lock_release();

	return result;
};

function confirm_locked(token) {
	let state = read_state();

	if (state == null || !token_valid(token) || state.token != token)
		return { ok: false, code: 'config.no_pending', message: 'No pending configuration change' };

	if (state.rolled_back)
		return { ok: false, code: 'config.rolled_back', message: 'The configuration was already rolled back' };

	// Remove the boot marker before recording the confirmation. If it stays,
	// a reboot would restore a change the user has already accepted.
	if (!clear_pending())
		return { ok: false, code: 'config.state_failed', message: 'Unable to clear the rollback marker' };

	state.confirmed = true;
	state.confirmed_at = int(clock()[0]);

	if (!write_state(state))
		return { ok: false, code: 'config.state_failed', message: 'Unable to write the rollback state' };

	return { ok: true, token: token };
};

export function confirm(token) {
	if (!util.lock_acquire())
		return { ok: false, code: 'config.busy', message: 'Another configuration change is in progress' };

	let result;

	try {
		result = confirm_locked(token);
	}
	catch (e) {
		util.lock_release();
		die(e);
	}

	util.lock_release();

	return result;
};

function rollback_locked(token) {
	let state = read_state();

	if (state == null || !token_valid(token) || state.token != token)
		return { ok: false, code: 'config.no_pending', message: 'No pending configuration change' };

	if (!restore_network())
		return { ok: false, code: 'config.restore_failed', message: 'Unable to restore the backup' };

	// The file no longer matches the applied copy, so the boot guard would
	// also refuse to act; removing the marker keeps it from lingering.
	clear_pending();

	state.rolled_back = true;
	state.rolled_back_at = int(clock()[0]);
	write_state(state);
	reload_network();

	return { ok: true, token: token };
};

export function rollback(token) {
	if (!util.lock_acquire())
		return { ok: false, code: 'config.busy', message: 'Another configuration change is in progress' };

	let result;

	try {
		result = rollback_locked(token);
	}
	catch (e) {
		util.lock_release();
		die(e);
	}

	util.lock_release();

	return result;
};

// Restore a snapshot listed by list_backups(). The snapshot replaces the whole
// /etc/config/network file, so the pre-restore file is saved first and the
// same server-side rollback timer protects the restore. The name is always a
// bare filename that matched BACKUP_RE; no path is accepted.
function restore_backup_locked(name, timeout) {
	if (type(name) != 'string' || !match(name, BACKUP_RE))
		return { ok: false, code: 'config.invalid_backup', message: 'Invalid backup name' };

	let path = `${BACKUP_DIR}/${name}`;
	let st = fs.lstat(path);

	if (st == null || st.type != 'file' || st.size > MAX_BACKUP_SIZE)
		return { ok: false, code: 'config.backup_missing', message: 'The backup was not found' };

	let text = fs.readfile(path);

	if (text == null || length(text) > MAX_BACKUP_SIZE)
		return { ok: false, code: 'config.backup_invalid', message: 'The backup is not a UCI configuration' };

	// A backup must parse as UCI. Checking for at least one section header
	// rejects an empty or truncated file before it can replace the network
	// configuration; the rollback timer still protects a bad section set.
	let uci_like = false;

	for (let line in split(text, '\n')) {
		let clean = trim(line);

		if (match(clean, /^(config|package)[ \t]/)) {
			uci_like = true;
			break;
		}
	}

	if (!uci_like)
		return { ok: false, code: 'config.backup_invalid', message: 'The backup is not a UCI configuration' };

	let active = pending();

	if (active != null) {
		let recovered = recover_expired(active);

		if (recovered != null && recovered.ok === false)
			return recovered;

		if (recovered == null)
			return { ok: false, code: 'config.busy', message: 'A configuration change is already pending' };
	}

	let token = new_token();

	if (!backup_network())
		return { ok: false, code: 'config.backup_failed', message: 'Unable to create a configuration backup' };

	if (!write_file(NETWORK_FILE, text, 384)) {
		restore_network();
		return { ok: false, code: 'config.restore_failed', message: 'Unable to restore the backup' };
	}

	let seconds = type(timeout) == 'int' ? timeout : 120;

	if (seconds < 30)
		seconds = 30;

	if (seconds > 300)
		seconds = 300;

	let state = {
		token: token,
		created: int(clock()[0]),
		expires: int(clock()[0]) + seconds,
		confirmed: false,
		rolled_back: false,
		backup: BACKUP_FILE,
		action: 'config.restore',
		name: name
	};

	if (!write_state(state)) {
		restore_network();
		reload_network();
		return { ok: false, code: 'config.state_failed', message: 'Unable to write the rollback state' };
	}

	if (!write_pending(state)) {
		clear_pending();
		restore_network();
		reload_network();

		state.rolled_back = true;
		state.rolled_back_at = int(clock()[0]);
		state.error = 'persist_failed';
		write_state(state);

		return { ok: false, code: 'config.state_failed', message: 'Unable to persist the rollback state' };
	}

	if (!start_watchdog(token, seconds)) {
		clear_pending();
		restore_network();
		reload_network();

		// The change is already restored, so it must not keep the pending
		// slot occupied: without this a failed fork would block every later
		// apply until the user found the Rollback button.
		state.rolled_back = true;
		state.rolled_back_at = int(clock()[0]);
		state.error = 'timer_failed';
		write_state(state);

		return { ok: false, code: 'config.timer_failed', message: 'Unable to start the rollback timer' };
	}

	reload_network();

	return { ok: true, token: token, expires: seconds, backup: BACKUP_FILE, name: name };
};

export function restore_backup(name, timeout) {
	if (!util.lock_acquire())
		return { ok: false, code: 'config.busy', message: 'Another configuration change is in progress' };

	let result;

	try {
		result = restore_backup_locked(name, timeout);
	}
	catch (e) {
		util.lock_release();
		die(e);
	}

	util.lock_release();

	return result;
};
