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
	portDetails: declare('getPortDetails', [ 'port' ]),
	capabilities: declare('getCapabilities'),
	bridges: declare('getBridges'),
	vlans: declare('getVlans', [ 'device' ]),
	isolation: declare('getIsolation', [ 'device' ]),
	statistics: declare('getStatistics', [ 'ports' ]),
	live: declare('getLive'),

	validateConfig: declare('validateConfig',
		[ 'action', 'name', 'ports', 'vlan_filtering', 'stp', 'igmp_snooping', 'device', 'members' ]),
	backupConfig: declare('backupConfig'),
	applyConfig: declare('applyConfig',
		[ 'action', 'name', 'ports', 'vlan_filtering', 'stp', 'igmp_snooping', 'device', 'members', 'timeout' ]),
	confirmConfig: declare('confirmConfig', [ 'token' ]),
	rollbackConfig: declare('rollbackConfig', [ 'token' ])
});
