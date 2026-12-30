'use strict';

// Shared validate -> preview -> apply flow for configuration pages. Every
// write goes through validateConfig first, then applyConfig, which arms the
// server-side rollback timer. The first click shows the UCI options the change
// will touch; the second click applies them.
//
// A failed step re-enables the dialog buttons and shows a localized message
// for the backend error code in the supplied node.
//
// When the backend reports that an enabled SQM instance uses one of the
// affected devices, the primary button turns into "Apply anyway" and another
// click is required. SQM itself is only read, never configured here.

'require baseclass';
'require switch-manager.js.api as api';

var ERROR_MESSAGES = null;

// One sentence per backend error code, so the user is not shown a bare code.
// Unknown codes fall back to the generic message with the code appended.
function errorMessages() {
	if (ERROR_MESSAGES == null) {
		ERROR_MESSAGES = {
			'bridge.invalid': _('The bridge name is invalid.'),
			'bridge.invalid_name': _('The bridge name is invalid.'),
			'bridge.exists': _('A bridge with this name already exists.'),
			'bridge.not_found': _('The bridge was not found.'),
			'bridge.management_protected': _('The management bridge cannot be modified.'),
			'bridge.in_use': _('The bridge is still used by a network interface.'),
			'bridge.invalid_ports': _('The port list is invalid.'),
			'bridge.invalid_option': _('An advanced bridge value is invalid.'),
			'bridge.invalid_protocol': _('The selected spanning tree protocol is not valid.'),
			'bridge.rstp_unavailable': _('RSTP requires the ustp package, which is not installed.'),
			'bridge.no_ports': _('Select at least one port.'),
			'bridge.too_many_ports': _('Too many ports were selected.'),
			'bridge.duplicate_port': _('The same port was selected more than once.'),
			'bridge.port_in_use': _('A selected port is already a bridge member.'),
			'port.invalid': _('The interface name is invalid.'),
			'port.invalid_state': _('The port state must be either enabled or disabled.'),
			'port.not_found': _('The port was not found.'),
			'port.not_bridgeable': _('This interface cannot be used as a bridge port.'),
			'port.eee_unsupported': _('Energy-efficient Ethernet is not supported on this port.'),
			'port.invalid_mtu': _('The MTU must be a whole number.'),
			'port.mtu_range': _('The MTU is outside the range supported by this interface.'),
			'vlan.invalid_id': _('VLAN ID must be between 1 and 4094.'),
			'vlan.duplicate': _('This VLAN ID is already used on the bridge.'),
			'vlan.invalid_members': _('The VLAN membership data is invalid.'),
			'vlan.device_unmanaged': _('VLAN filtering is not managed by this application on this bridge.'),
			'vlan.port_not_member': _('A port is not a member of this bridge.'),
			'vlan.duplicate_port': _('A port appears more than once in the VLAN.'),
			'vlan.pvid_tagged': _('A PVID port cannot be tagged in the same VLAN.'),
			'vlan.multiple_pvid': _('A port can have only one untagged VLAN.'),
			'vlan.no_ports': _('A VLAN needs at least one port.'),
			'vlan.too_many': _('Too many VLANs were requested.'),
			'isolation.invalid_members': _('The isolation data is invalid.'),
			'isolation.duplicate_port': _('The same port was selected more than once.'),
			'stats.invalid': _('The statistics request is invalid.'),
			'config.busy': _('Another configuration change is already in progress.'),
			'config.backup_failed': _('The current configuration could not be backed up.'),
			'config.apply_failed': _('The configuration could not be applied.'),
			'config.restore_failed': _('The previous configuration could not be restored.'),
			'config.backup_missing': _('The selected backup no longer exists.'),
			'config.backup_invalid': _('The selected file is not a valid network configuration backup.'),
			'config.backup_in_use': _('The rollback snapshot is in use by a pending configuration change.', 'switch-manager'),
			'config.backup_delete_failed': _('The backup could not be deleted.', 'switch-manager'),
			'config.invalid_backup': _('The backup name is invalid.'),
			'config.state_failed': _('The rollback state could not be saved.'),
			'config.timer_failed': _('The rollback timer could not be started.'),
			'config.no_pending': _('There is no pending configuration change.'),
			'config.rolled_back': _('The configuration has already been rolled back.'),
			'config.invalid_action': _('The requested configuration action is not valid.'),
			'config.error': _('The configuration could not be completed.'),
			'internal.error': _('The backend returned an internal error.')
		};
	}

	return ERROR_MESSAGES;
}

return baseclass.extend({
	errorText: function(reply) {
		var code = reply && reply.error && reply.error.code ? reply.error.code : null;
		var messages = errorMessages();

		if (code != null && messages[code])
			return messages[code];

		return _('Configuration error') + (code ? ' (' + code + ')' : '');
	},

	apply: function(payload, close, errorNode, buttons) {
		var action = payload.action;
		var name = payload.name || '';
		var ports = payload.ports || [];
		var vlanFiltering = payload.vlan_filtering === true;
		var stp = payload.stp === true;
		var stpProto = typeof payload.stp_proto === 'string' ? payload.stp_proto : '';
		var igmpSnooping = payload.igmp_snooping === true;
		var device = payload.device || '';
		var members = payload.members || '';
		var enabled = payload.enabled === true;
		// rpcd types the MTU as an integer. Zero is the "not used by this
		// action" sentinel; port.mtu always supplies the real value.
		var mtu = typeof payload.mtu === 'number' ? payload.mtu : 0;
		// rpcd validates the parameter types, so the advanced options are always
		// sent as an object; an empty object means "leave them unchanged".
		var advanced = payload.advanced || {};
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
		var previewed = primary != null && primary.getAttribute('data-sm-preview') === '1';
		var self = this;

		// The preview sits immediately above the error node, inside the dialog
		// body, so it shares the dialog's scrolling instead of adding a new
		// overlay layer.
		function previewNode() {
			var parent = errorNode.parentNode;
			var node = parent ? parent.querySelector('.sm-change-preview') : null;

			if (node == null) {
				node = E('div', { 'class': 'sm-change-preview', 'style': 'display: none' }, '');

				if (parent)
					parent.insertBefore(node, errorNode);
			}

			return node;
		}

		function hidePreview() {
			var parent = errorNode.parentNode;
			var node = parent ? parent.querySelector('.sm-change-preview') : null;

			if (node != null) {
				node.textContent = '';
				node.style.display = 'none';
			}
		}

		function showPreview(changes) {
			var node = previewNode();
			var list = E('div', { 'class': 'sm-preview-list' });

			changes.forEach(function(change) {
				var from = change.from == null ? _('none') : change.from;
				var to = change.to == null ? _('none') : change.to;

				list.appendChild(E('div', { 'class': 'sm-preview-row' }, [
					E('span', { 'class': 'sm-preview-section' }, change.section),
					E('span', { 'class': 'sm-preview-option' }, change.option),
					E('span', { 'class': 'sm-preview-value' }, from + ' → ' + to)
				]));
			});

			node.textContent = '';
			node.appendChild(E('div', { 'class': 'sm-preview-title' }, _('Changes to apply')));
			node.appendChild(list);
			node.style.display = '';
		}

		function resetButtons() {
			buttons.forEach(function(button) { button.disabled = false; });

			if (primary != null && primary.getAttribute('data-sqm-ack') === '1') {
				var label = primary.getAttribute('data-sqm-label');

				if (label)
					primary.textContent = label;

				primary.removeAttribute('data-sqm-ack');
			}

			if (primary != null && primary.getAttribute('data-sm-preview') === '1') {
				var previewLabel = primary.getAttribute('data-sm-preview-label');

				if (previewLabel)
					primary.textContent = previewLabel;

				primary.removeAttribute('data-sm-preview');
			}
		}

		function fail(reply) {
			hidePreview();
			resetButtons();
			errorNode.textContent = self.errorText(reply);
			errorNode.style.display = '';
		}

		buttons.forEach(function(button) { button.disabled = true; });
		errorNode.style.display = 'none';

		return api.validateConfig(action, name, ports, vlanFiltering, stp, stpProto, igmpSnooping, device, members, enabled, mtu, advanced)
			.then(function(reply) {
				if (!reply || reply.status !== 'ok' || !reply.data || reply.data.ok !== true) {
					fail(reply);
					return;
				}

				var changes = reply.data.changes || [];

				// First click: show what will change and wait. Nothing is written
				// until the user presses the same button again.
				if (!previewed) {
					if (changes.length === 0) {
						buttons.forEach(function(button) { button.disabled = false; });
						errorNode.textContent = _('No configuration changes.');
						errorNode.style.display = '';
						return;
					}

					showPreview(changes);

					if (primary != null) {
						primary.setAttribute('data-sm-preview-label', primary.textContent);
						primary.setAttribute('data-sm-preview', '1');
						primary.textContent = _('Confirm and apply');
					}

					buttons.forEach(function(button) { button.disabled = false; });
					errorNode.style.display = 'none';
					return;
				}

				// The configuration changed between the preview and this click
				// (for example a section was removed elsewhere). Do not arm the
				// rollback timer for a change that is now empty.
				if (changes.length === 0) {
					hidePreview();
					resetButtons();
					errorNode.textContent = _('No configuration changes.');
					errorNode.style.display = '';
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

				return api.applyConfig(action, name, ports, vlanFiltering, stp, stpProto, igmpSnooping, device, members, 120, enabled, mtu, advanced)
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
