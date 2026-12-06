'use strict';

// Shared validate -> apply flow for configuration pages. Every write goes
// through validateConfig first, then applyConfig, which arms the server-side
// rollback timer. A failed step re-enables the dialog buttons and shows the
// error code in the supplied node.

'require baseclass';
'require switch-manager.js.api as api';

return baseclass.extend({
	errorText: function(reply) {
		var code = reply && reply.error && reply.error.code ? reply.error.code : null;

		return _('Configuration error') + (code ? ' (' + code + ')' : '');
	},

	apply: function(payload, close, errorNode, buttons) {
		var action = payload.action;
		var name = payload.name || '';
		var ports = payload.ports || [];
		var vlanFiltering = payload.vlan_filtering === true;
		var stp = payload.stp === true;
		var igmpSnooping = payload.igmp_snooping === true;
		var device = payload.device || '';
		var members = payload.members || '';

		buttons.forEach(function(button) { button.disabled = true; });
		errorNode.style.display = 'none';

		function fail(reply) {
			buttons.forEach(function(button) { button.disabled = false; });
			errorNode.textContent = this.errorText(reply);
			errorNode.style.display = '';
		}

		var self = this;

		return api.validateConfig(action, name, ports, vlanFiltering, stp, igmpSnooping, device, members)
			.then(function(reply) {
				if (!reply || reply.status !== 'ok' || !reply.data || reply.data.ok !== true) {
					fail.call(self, reply);
					return;
				}

				return api.applyConfig(action, name, ports, vlanFiltering, stp, igmpSnooping, device, members, 120)
					.then(function(applied) {
						if (!applied || applied.status !== 'ok' || !applied.data || applied.data.ok !== true) {
							fail.call(self, applied);
							return;
						}

						close();
						window.location.reload();
					});
			})
			.catch(function() { fail.call(self, null); });
	}
});
