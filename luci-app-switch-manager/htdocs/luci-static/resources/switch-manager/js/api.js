'use strict';

'require baseclass';
'require rpc';

function declare(method, params) {
	return rpc.declare({
		object: 'switch-manager',
		method: method,
		params: params || []
	});
}

return baseclass.extend({
	status: declare('getStatus'),
	devices: declare('getDevices'),
	ports: declare('getPorts'),
	live: declare('getLive'),
	portDetails: declare('getPortDetails', [ 'port' ]),
	capabilities: declare('getCapabilities'),
	bridges: declare('getBridges'),
	vlans: declare('getVlans', [ 'device' ]),
	isolation: declare('getIsolation', [ 'device' ]),
	statistics: declare('getStatistics', [ 'ports' ]),
	backups: declare('getBackups'),

	validateConfig: declare('validateConfig',
		[ 'action', 'name', 'ports', 'vlan_filtering', 'stp', 'stp_proto', 'igmp_snooping', 'device', 'members', 'enabled', 'mtu', 'advanced' ]),
	backupConfig: declare('backupConfig'),
	restoreBackup: declare('restoreBackup', [ 'name', 'timeout' ]),
	deleteBackup: declare('deleteBackup', [ 'name' ]),
	applyConfig: declare('applyConfig',
		[ 'action', 'name', 'ports', 'vlan_filtering', 'stp', 'stp_proto', 'igmp_snooping', 'device', 'members', 'timeout', 'enabled', 'mtu', 'advanced' ]),
	confirmConfig: declare('confirmConfig', [ 'token' ]),
	rollbackConfig: declare('rollbackConfig', [ 'token' ])
});
