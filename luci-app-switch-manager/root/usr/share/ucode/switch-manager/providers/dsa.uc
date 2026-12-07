'use strict';

// Linux DSA read provider. These functions only read sysfs, ubus, ethtool and
// kernel counters; configuration still uses the modules under switch-manager
// directly. Another switching backend can implement the same read interface
// without changing the RPC layer.

import * as util from 'switch-manager.util';
import * as discovery from 'switch-manager.discovery';
import * as port_api from 'switch-manager.ports';

export const id = 'dsa';
export const name = 'Linux DSA';
export const confidence = 'high';
export const evidence = [ 'sysfs:phys_switch_id', 'sysfs:device/driver' ];
export const reason = 'no DSA attributes';

export function available() {
	return true;
};

export function owns(name) {
	if (!util.ifname_valid(name))
		return false;

	return util.sysfs(name, 'phys_switch_id') != null ||
		util.sysfs(name, 'phys_port_name') != null;
};

export function devices() {
	return discovery.devices();
};

export function listPorts() {
	return port_api.list();
};

export function live() {
	return port_api.live();
};

export function portDetails(name) {
	return port_api.details(name);
};
