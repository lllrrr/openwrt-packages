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
import * as sqm from 'switch-manager.sqm';

const NETWORK_FILE = '/etc/config/network';
const STATE_DIR = '/tmp/switch-manager';
const STATE_FILE = STATE_DIR + '/state.json';
const BACKUP_DIR = '/etc/switch-manager';
const BACKUP_FILE = BACKUP_DIR + '/network.backup';
const ROLLBACK_SCRIPT = '/usr/share/ucode/switch-manager/rollback.uc';
const BRIDGE_RE = /^br-[A-Za-z0-9_.-]{1,12}$/;
const TOKEN_RE = /^[A-Fa-f0-9-]{16,64}$/;
const MAX_VLANS = 128;
const MAX_MEMBERS_LENGTH = 32768;
const MAX_ISOLATION_PORTS = 32;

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

	if (st != null)
		return st.type == 'directory';

	return fs.mkdir(path) != null;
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

export function pending() {
	let state = read_state();

	if (state == null || state.confirmed || state.rolled_back)
		return null;

	return state;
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

	if (action == 'bridge.delete') {
		let users = interfaces_using(name);

		if (length(users) > 0)
			return { error: [ 'bridge.in_use', 'Bridge is still used by a network interface',
				{ bridge: name, interfaces: users } ] };

		let members = runtime.ports ?? [];

		return { plan: { action: action, name: name, ports: [], members: members,
			remove_isolate: members, vlan_filtering: false,
			stp: false, igmp_snooping: false } };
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

	return {
		plan: {
			action: action,
			name: name,
			ports: clean,
			remove_isolate: removed,
			vlan_filtering: request?.vlan_filtering === true,
			stp: request?.stp === true,
			igmp_snooping: request?.igmp_snooping === true
		}
	};
}

function admin_up(name) {
	let entry = port_entry(name);

	return entry != null ? util.has(entry.flags ?? [], 'UP') : null;
}

function plan_port(request) {
	if (request?.action != 'port.state')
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

	if (plan.stp)
		cursor.set('network', sid, 'stp', '1');
	else
		cursor.delete('network', sid, 'stp');

	if (plan.igmp_snooping)
		cursor.set('network', sid, 'igmp_snooping', '1');
	else
		cursor.delete('network', sid, 'igmp_snooping');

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

export function backup_manual() {
	if (!mkdir(BACKUP_DIR))
		return { ok: false, code: 'config.backup_failed', message: 'Unable to create the backup directory' };

	let text = fs.readfile(NETWORK_FILE);

	if (text == null)
		return { ok: false, code: 'config.backup_failed', message: 'Unable to read the network configuration' };

	let path = `${BACKUP_DIR}/network.manual-${int(clock()[0])}`;

	if (!write_file(path, text, 384))
		return { ok: false, code: 'config.backup_failed', message: 'Unable to write the backup' };

	return { ok: true, path: path, size: length(text), timestamp: int(clock()[0]) };
};

export function validate(request) {
	let action = request?.action;
	let is_vlan = type(action) == 'string' && match(action, /^vlan\./) != null;
	let is_isolation = action == 'isolation.sync';
	let is_port = action == 'port.state';
	let result = is_vlan ? plan_vlan(request)
		: is_isolation ? plan_isolation(request)
		: is_port ? plan_port(request)
		: plan_bridge(request);

	if (result.error != null)
		return { ok: false, code: result.error[0], message: result.error[1], params: result.error[2] };

	let warnings = [];
	let disruptive = false;

	// VLAN changes on the bridge that carries a management address can cut the
	// current session. They are allowed because the rollback timer protects
	// them, but the caller is told before applying.
	if (result.plan.management === true) {
		if (is_port) {
			if (result.plan.enabled === false) {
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
		disruptive: disruptive,
		warnings: warnings,
		sqm: { affected: length(sqm_targets) > 0, interfaces: sqm_targets }
	};
};

function apply_locked(request, timeout) {
	let check = validate(request);

	if (!check.ok)
		return { ok: false, code: check.code, message: check.message, params: check.params };

	let active = pending();

	if (active != null)
		return { ok: false, code: 'config.busy', message: 'A configuration change is already pending' };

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

	// ucode's sleep() is not a blocking wait on this platform, so the delay is
	// done by the shell: it sleeps for the full rollback window and only then
	// runs the watchdog, which restores the file unless the change was
	// confirmed in the meantime. The token ties the watchdog to this exact
	// change so a stale watchdog cannot roll back a newer one.
	let command = sprintf("setsid sh -c 'sleep %d; exec /usr/bin/ucode %s %s' >/dev/null 2>&1 &",
		seconds, ROLLBACK_SCRIPT, token);

	try {
		let p = fs.popen(command, 'r');

		if (p)
			p.close();
	}
	catch (e) {
		restore_network();
		reload_network();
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
