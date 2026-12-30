'use strict';

// RPC method table for the switch-manager ubus object. Read methods only
// inspect kernel and UCI state; the configuration methods go through
// switch-manager.config, which validates, backs up and applies changes and
// keeps a server-side rollback timer. No method executes arbitrary commands.

import * as uci from 'uci';
import * as util from 'switch-manager.util';
import * as discovery from 'switch-manager.discovery';
import * as providers from 'switch-manager.providers';
import * as ports from 'switch-manager.ports';
import * as bridges from 'switch-manager.bridges';
import * as vlans from 'switch-manager.vlans';
import * as isolation from 'switch-manager.isolation';
import * as capabilities from 'switch-manager.capabilities';
import * as config from 'switch-manager.config';

const API_VERSION = 1;
const BACKEND_VERSION = '1.9.0';

function ok(data) {
	return { status: 'ok', api: API_VERSION, data: data };
}

function fail(code, message, params) {
	let error = { code: code, message: message };

	if (params != null)
		error.params = params;

	return { status: 'error', api: API_VERSION, error: error };
}

function config_result(result) {
	if (result != null && result.ok === false)
		return fail(result.code ?? 'config.error', result.message ?? 'Configuration error', result.params);

	return result;
}

function call(fn) {
	try {
		let value = fn();

		// Handlers return either an already formed error envelope or raw data.
		// Wrap raw successes so every ubus response has the same shape.
		if (type(value) == 'object' && value != null && value.status != null)
			return value;

		return ok(value);
	}
	catch (e) {
		return fail('internal.error', 'Internal backend error');
	}
}

function release_info() {
	let text = util.read_text('/etc/openwrt_release') ?? '';
	let fields = {};

	for (let line in split(text, '\n')) {
		let m = match(line, /^([A-Z0-9_]+)='(.*)'$/);

		if (m)
			fields[m[1]] = m[2];
	}

	let board = null;

	try {
		board = json(util.read_text('/etc/board.json'));
	}
	catch (e) {
		board = null;
	}

	return {
		distro: fields.DISTRIB_ID ?? null,
		release: fields.DISTRIB_RELEASE ?? null,
		revision: fields.DISTRIB_REVISION ?? null,
		target: fields.DISTRIB_TARGET ?? null,
		arch: fields.DISTRIB_ARCH ?? null,
		description: fields.DISTRIB_DESCRIPTION ?? null,
		board: board?.model?.id ?? null,
		model: board?.model?.name ?? null
	};
}

function vlan_count() {
	let count = 0;
	let cursor = uci.cursor();

	cursor.foreach('network', 'bridge-vlan', function() {
		count++;
	});

	return count;
}

function get_status() {
	let devices = providers.devices();
	let port_list = providers.listPorts();
	let bridge_list = bridges.list();
	let up = 0;
	let names = [];

	for (let port in port_list) {
		if (port.link)
			up++;

		push(names, port.name);
	}

	let traffic = providers.summary(names);

	let warnings = [];

	if (length(devices) == 0)
		push(warnings, 'no_switch');

	let pending = config.pending();

	return {
		backend: { available: true, version: BACKEND_VERSION, api: API_VERSION },
		release: release_info(),
		switching: capabilities.switching(),
		devices: length(devices),
		ports: { total: length(port_list), up: up, down: length(port_list) - up },
		bridges: length(bridge_list),
		vlans: vlan_count(),
		rates: { rx: traffic.rx, tx: traffic.tx },
		traffic: {
			rx: traffic.rx,
			tx: traffic.tx,
			rx_bytes: traffic.rx_bytes,
			tx_bytes: traffic.tx_bytes,
			ports: traffic.ports,
			elapsed: traffic.elapsed
		},
		pending: pending != null ? {
			token: pending.token,
			action: pending.action,
			name: pending.name,
			expires: pending.expires,
			remaining: max(0, int(pending.expires) - int(clock()[0]))
		} : null,
		warnings: warnings
	};
}

// SoC Ethernet MACs that no switching provider owns. They are listed
// separately from switch ports and are never counted as part of a switch.
function other_ethernet() {
	let out = [];

	for (let iface in ports.ethernet())
		if (!providers.owns(iface.name))
			push(out, iface);

	return out;
}

function other_ethernet_live() {
	let out = [];

	for (let iface in ports.ethernet_live())
		if (!providers.owns(iface.name))
			push(out, iface);

	return out;
}

function get_ports() {
	return {
		ports: providers.listPorts(),
		ethernet: other_ethernet(),
		timestamp: util.clock_ms()
	};
}

// Lightweight polling response: link state for every switch port plus the
// aggregate traffic totals. No bridge, VLAN or UCI reads happen here.
function get_live() {
	let port_list = providers.live();
	let up = 0;
	let names = [];

	for (let port in port_list) {
		if (port.link)
			up++;

		push(names, port.name);
	}

	let traffic = providers.summary(names);

	return {
		ports: port_list,
		ethernet: other_ethernet_live(),
		counts: { total: length(port_list), up: up, down: length(port_list) - up },
		traffic: {
			rx: traffic.rx,
			tx: traffic.tx,
			rx_bytes: traffic.rx_bytes,
			tx_bytes: traffic.tx_bytes,
			ports: traffic.ports,
			elapsed: traffic.elapsed
		},
		timestamp: util.clock_ms()
	};
}

function get_statistics(names) {
	if (names != null) {
		if (type(names) != 'array')
			return fail('stats.invalid', 'ports must be an array');

		if (length(names) > 256)
			return fail('stats.invalid', 'Too many ports');

		for (let name in names)
			if (!util.ifname_valid(name))
				return fail('port.invalid', 'Invalid interface name', { port: name });
	}
	else {
		names = [];

		for (let port in providers.listPorts())
			push(names, port.name);
	}

	let result = providers.statistics(names);

	return { ports: result.ports, elapsed: result.elapsed };
}

const methods = {
	getStatus: {
		call: function() {
			return call(get_status);
		}
	},

	getDevices: {
		call: function() {
			return call(function() {
				let others = [];

				for (let iface in discovery.other_interfaces())
					if (!providers.owns(iface.name))
						push(others, iface);

				return {
					devices: providers.devices(),
					otherInterfaces: others
				};
			});
		}
	},

	getPorts: {
		call: function() {
			return call(get_ports);
		}
	},

	getLive: {
		call: function() {
			return call(get_live);
		}
	},

	getPortDetails: {
		args: { port: '' },
		call: function(request) {
			return call(function() {
				let name = request.args?.port;

				if (!util.ifname_valid(name))
					return fail('port.invalid', 'Invalid interface name', { port: name });

				let detail = providers.portDetails(name);

				if (detail == null)
					return fail('port.not_found', 'Port not found', { port: name });

				return detail;
			});
		}
	},

	getCapabilities: {
		call: function() {
			return call(capabilities.all);
		}
	},

	getBridges: {
		call: function() {
			return call(function() {
				return {
					bridges: bridges.list(),
					advancedDefaults: bridges.advanced_defaults()
				};
			});
		}
	},

	getVlans: {
		args: { device: '' },
		call: function(request) {
			return call(function() {
				let device = request.args?.device;

				if (device != null && device != '' && !util.ifname_valid(device))
					return fail('bridge.invalid', 'Invalid bridge name', { device: device });

				let filter = (device != null && device != '') ? device : null;

				return { devices: vlans.list(filter) };
			});
		}
	},

	getIsolation: {
		args: { device: '' },
		call: function(request) {
			return call(function() {
				let device = request.args?.device;

				if (device != null && device != '' && !util.ifname_valid(device))
					return fail('bridge.invalid', 'Invalid bridge name', { device: device });

				let filter = (device != null && device != '') ? device : null;

				return { devices: isolation.list(filter) };
			});
		}
	},

	getStatistics: {
		args: { ports: [] },
		call: function(request) {
			return call(function() {
				return get_statistics(request.args?.ports);
			});
		}
	},

	validateConfig: {
		args: { action: '', name: '', ports: [], vlan_filtering: false, stp: false, stp_proto: '',
			igmp_snooping: false, device: '', members: '', enabled: false, mtu: 0, advanced: {} },
		call: function(request) {
			return call(function() {
				return config_result(config.validate(request.args ?? {}));
			});
		}
	},

	backupConfig: {
		call: function() {
			return call(function() {
				return config_result(config.backup_manual());
			});
		}
	},

	getBackups: {
		call: function() {
			return call(config.list_backups);
		}
	},

	restoreBackup: {
		args: { name: '', timeout: 120 },
		call: function(request) {
			return call(function() {
				return config_result(config.restore_backup(request.args?.name, request.args?.timeout));
			});
		}
	},

	deleteBackup: {
		args: { name: '' },
		call: function(request) {
			return call(function() {
				return config_result(config.delete_backup(request.args?.name));
			});
		}
	},

	applyConfig: {
		args: { action: '', name: '', ports: [], vlan_filtering: false, stp: false, stp_proto: '',
			igmp_snooping: false, device: '', members: '', timeout: 120, enabled: false,
			mtu: 0, advanced: {} },
		call: function(request) {
			return call(function() {
				return config_result(config.apply(request.args ?? {}, request.args?.timeout));
			});
		}
	},

	confirmConfig: {
		args: { token: '' },
		call: function(request) {
			return call(function() {
				return config_result(config.confirm(request.args?.token));
			});
		}
	},

	rollbackConfig: {
		args: { token: '' },
		call: function(request) {
			return call(function() {
				return config_result(config.rollback(request.args?.token));
			});
		}
	}
};

export function table() {
	return methods;
};
