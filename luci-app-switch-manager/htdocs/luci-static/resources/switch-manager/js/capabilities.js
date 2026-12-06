'use strict';

// Capability helpers shared by the Switch Manager views. The backend reports
// what it actually observed; these helpers turn that evidence into page state.
// A provider may be available without a detected switch: its Linux-side
// features (bridges, isolation) keep working on boards without switch hardware.

'require baseclass';

function switching(caps, status) {
	if (caps && Array.isArray(caps.switching))
		return caps.switching;

	if (status && Array.isArray(status.switching))
		return status.switching;

	return [];
}

function known(caps, status) {
	return switching(caps, status).length > 0;
}

function hasSwitch(caps, status) {
	return switching(caps, status).some(function(provider) {
		return provider && provider.switchDetected === true;
	});
}

function state(caps, status) {
	var providers = switching(caps, status);
	var detected = providers.filter(function(provider) {
		return provider && provider.switchDetected === true;
	});

	if (detected.length)
		return 'detected';

	if (providers.some(function(provider) {
		return provider && provider.status === 'failed';
	}))
		return 'failed';

	return 'not_detected';
}

function feature(caps, deviceId, name) {
	if (!caps || !caps.devices || !deviceId)
		return null;

	var device = caps.devices[deviceId];

	return device && device.capabilities ? (device.capabilities[name] || null) : null;
}

return baseclass.extend({
	switching: switching,
	known: known,
	hasSwitch: hasSwitch,
	state: state,
	feature: feature
});
