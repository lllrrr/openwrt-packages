'use strict';

// Shared notices. A switching provider can identify switch hardware while
// leaving the switch ASIC untouched (for example a read-only vendor provider).
// That has to be stated wherever the user sees ports, VLANs or isolation, so
// the notice lives here instead of being re-created in every view.

'require baseclass';
'require switch-manager.js.capabilities as capabilities';

function readOnly(caps, status) {
	var providers = capabilities.switching(caps, status);
	var found = null;

	providers.forEach(function(provider) {
		if (!found && provider && provider.switchDetected === true && provider.readOnly === true)
			found = provider;
	});

	if (!found)
		return null;

	return E('div', { 'class': 'sm-notice sm-notice-info' }, [
		E('strong', {}, _('Read-only switch provider')),
		E('p', {}, _('%s reports switch hardware, but the switch ASIC is not configured by this application. VLAN, PVID and isolation changes use Linux bridges and UCI.').format(found.name))
	]);
}

return baseclass.extend({
	readOnly: readOnly
});
