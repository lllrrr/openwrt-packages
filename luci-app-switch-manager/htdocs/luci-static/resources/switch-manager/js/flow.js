'use strict';

// Shared validate -> apply flow for configuration pages. Every write goes
// through validateConfig first, then applyConfig, which arms the server-side
// rollback timer. A failed step re-enables the dialog buttons and shows the
// error code in the supplied node.
//
// When the backend reports that an enabled SQM instance uses one of the
// affected devices, the primary button turns into "Apply anyway" and a second
// click is required. SQM itself is only read, never configured here.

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
		var enabled = payload.enabled === true;
		var primary = null;

		// Callers pass [primary, cancel]; pick the action button rather than
		// relying on position so a changed order cannot turn "Cancel" into the
		// double-confirm target.
		for (var i = 0; i < buttons.length; i++) {
			if (String(buttons[i].className || '').indexOf('cbi-button-reset') < 0) {
				primary = buttons[i];
				break;
			}
		}

		var acknowledged = primary != null && primary.getAttribute('data-sqm-ack') === '1';
		var self = this;

		function resetButtons() {
			buttons.forEach(function(button) { button.disabled = false; });

			if (primary != null && primary.getAttribute('data-sqm-ack') === '1') {
				var label = primary.getAttribute('data-sqm-label');

				if (label)
					primary.textContent = label;

				primary.removeAttribute('data-sqm-ack');
			}
		}

		function fail(reply) {
			resetButtons();
			errorNode.textContent = self.errorText(reply);
			errorNode.style.display = '';
		}

		buttons.forEach(function(button) { button.disabled = true; });
		errorNode.style.display = 'none';

		return api.validateConfig(action, name, ports, vlanFiltering, stp, igmpSnooping, device, members, enabled)
			.then(function(reply) {
				if (!reply || reply.status !== 'ok' || !reply.data || reply.data.ok !== true) {
					fail(reply);
					return;
				}

				var sqm = reply.data.sqm;

				if (sqm && sqm.affected === true && !acknowledged) {
					if (primary != null) {
						primary.setAttribute('data-sqm-label', primary.textContent);
						primary.setAttribute('data-sqm-ack', '1');
						primary.textContent = _('Apply anyway');
					}

					buttons.forEach(function(button) { button.disabled = false; });

					errorNode.textContent = _(
						'This change affects a device managed by SQM: %s. The SQM configuration is not modified, but its traffic handling may be interrupted. Apply the change only if you accept that.'
					).format((sqm.interfaces || []).join(', '));
					errorNode.style.display = '';

					return;
				}

				return api.applyConfig(action, name, ports, vlanFiltering, stp, igmpSnooping, device, members, 120, enabled)
					.then(function(applied) {
						if (!applied || applied.status !== 'ok' || !applied.data || applied.data.ok !== true) {
							fail(applied);
							return;
						}

						close();
						window.location.reload();
					});
			})
			.catch(function() { fail(null); });
	}
});
