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

	validateConfig: declare('validateConfig',
		[ 'action', 'name', 'ports', 'vlan_filtering', 'stp', 'igmp_snooping', 'device', 'members', 'enabled' ]),
	backupConfig: declare('backupConfig'),
	applyConfig: declare('applyConfig',
		[ 'action', 'name', 'ports', 'vlan_filtering', 'stp', 'igmp_snooping', 'device', 'members', 'timeout', 'enabled' ]),
	confirmConfig: declare('confirmConfig', [ 'token' ]),
	rollbackConfig: declare('rollbackConfig', [ 'token' ])
});
