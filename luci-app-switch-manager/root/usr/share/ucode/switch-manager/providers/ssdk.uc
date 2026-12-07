'use strict';

// Qualcomm SSDK read-only provider. QSDK boards expose their physical ports as
// nss-dp netdevs whose device-tree node carries `qcom,id`, the SSDK port
// number. That gives a dynamic port-to-netdev mapping without hardcoding board
// names or port numbers. Link, speed, duplex, MTU, bridge and VLAN membership
// still come from sysfs and ubus; ssdk_sh is only consulted for static switch
// port details, never for polled statistics.
//
// The QSDK switch ASIC is not configured here. VLAN, PVID and isolation
// changes continue to use Linux bridges and UCI. This provider is therefore
// marked read-only so the interface can say exactly that.

import * as fs from 'fs';
import * as util from 'switch-manager.util';
import * as port_api from 'switch-manager.ports';

export const id = 'ssdk';
export const name = 'Qualcomm SSDK';
export const confidence = 'high';
export const evidence = [ 'ssdk_sh', 'of:qcom,id', 'sysfs:device/driver' ];
export const readOnly = true;
export const reason = 'no SSDK switch ports';
export const unavailableReason = 'ssdk_sh not found';

const SSDK_PORT_MAX = 255;

let available_cache = null;
let info_cache = {};

// Read `device/of_node/qcom,id`, a big-endian 32-bit property. Only the
// property is read; the path is constructed from a validated interface name.
function qcom_id(name) {
	if (!util.ifname_valid(name))
		return null;

	let raw = fs.readfile(`${util.SYS_NET}/${name}/device/of_node/qcom,id`);

	if (type(raw) != 'string' || length(raw) != 4)
		return null;

	let port = (ord(raw, 0) << 24) | (ord(raw, 1) << 16) |
		(ord(raw, 2) << 8) | ord(raw, 3);

	if (port < 0 || port > SSDK_PORT_MAX)
		return null;

	return port;
}

export function available() {
	if (available_cache == null)
		available_cache = util.command_exists('ssdk_sh');

	return available_cache;
};

export function owns(name) {
	return available() && qcom_id(name) != null;
};

function switch_ports() {
	let out = [];

	if (!available())
		return out;

	for (let name in util.netdevs()) {
		let port = qcom_id(name);

		if (port == null)
			continue;

		push(out, { name: name, port: port, driver: util.driver(name) });
	}

	return out;
};

function port_meta(name) {
	return {
		id: `ssdk:port:${name}`,
		provider: 'ssdk',
		label: name,
		deviceId: 'ssdk:0',
		kind: 'switch_port'
	};
}

function board_model() {
	let raw = util.read_text('/etc/board.json');

	if (raw == null)
		return null;

	try {
		let board = json(raw);

		return board?.model?.name ?? null;
	}
	catch (e) {
		return null;
	}
}

// Static SSDK metadata for one user port. The command contains only a bounded
// integer taken from qcom,id, never request input. Results are cached because
// interface mode and PHY identity do not change at runtime.
function port_info(port) {
	if (type(port) != 'int' || port < 0 || port > SSDK_PORT_MAX)
		return null;

	if (info_cache[port] != null)
		return info_cache[port];

	let command = sprintf(
		"printf 'port interfaceMode get %d\\nport phyId get %d\\nquit\\n' | timeout 5 ssdk_sh 2>/dev/null",
		port, port);
	let p = fs.popen(command, 'r');

	if (p == null)
		return null;

	let output = p.read('all') ?? '';

	p.close();

	let mode = match(output, /\[Interface Mode\]:\s*([^\r\n]+)/);
	let org = match(output, /\[Org ID\]:\s*(0x[0-9a-fA-F]+)/);
	let rev = match(output, /\[Rev ID\]:\s*(0x[0-9a-fA-F]+)/);

	if (mode == null && org == null)
		return null;

	let info = {
		interfaceMode: mode != null ? trim(mode[1]) : null,
		phyOrg: org != null ? org[1] : null,
		phyRev: rev != null ? rev[1] : null
	};

	info_cache[port] = info;

	return info;
}

export function devices() {
	let ports = switch_ports();

	if (length(ports) == 0)
		return [];

	let names = [];
	let portNames = [];

	for (let port in ports) {
		push(names, port.name);
		push(portNames, `${port.port}`);
	}

	return [ {
		id: 'ssdk:0',
		provider: 'ssdk',
		switchId: null,
		driver: ports[0].driver,
		model: board_model(),
		modelSource: 'board.json',
		portCount: length(names),
		ports: names,
		portNames: portNames,
		conduit: [],
		confidence: 'high',
		evidence: evidence
	} ];
};

export function listPorts() {
	let out = [];

	if (!available())
		return out;

	for (let port in switch_ports()) {
		let summary = port_api.summary_for(port.name, port_meta(port.name));

		if (summary == null)
			continue;

		summary.switchPort = port.port;
		push(out, summary);
	}

	return out;
};

export function live() {
	let out = [];

	if (!available())
		return out;

	for (let port in switch_ports()) {
		let status = port_api.live_for(port.name, port_meta(port.name));

		if (status == null)
			continue;

		status.switchPort = port.port;
		push(out, status);
	}

	return out;
};

export function portDetails(name) {
	let port = qcom_id(name);

	if (port == null || !available())
		return null;

	let detail = port_api.details(name, port_meta(name));

	if (detail == null)
		return null;

	let info = port_info(port);

	detail.switchPort = port;
	detail.ssdk = {
		interfaceMode: info != null ? info.interfaceMode : null,
		phyOrg: info != null ? info.phyOrg : null,
		phyRev: info != null ? info.phyRev : null
	};

	return detail;
};
