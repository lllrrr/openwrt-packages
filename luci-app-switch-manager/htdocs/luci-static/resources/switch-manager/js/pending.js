'use strict';

// Shared "pending confirmation" banner. Both configuration pages show the same
// server-side rollback state and offer the same Confirm / Rollback actions, so
// the component lives here rather than being duplicated per view.

'require baseclass';
'require switch-manager.js.api as api';

return baseclass.extend({
	banner: function(pending) {
		var remaining = pending.remaining != null ? pending.remaining : 0;
		var text = E('div', { 'class': 'sm-pending-text' }, '');

		function update() {
			if (remaining > 0) {
				text.textContent = _('This configuration change is pending confirmation. It will be rolled back automatically in %s seconds.').format(remaining);
				remaining--;
			}
			else {
				text.textContent = _('The rollback timer has expired. Refresh to see the current state.');
				window.clearInterval(timer);
			}
		}

		update();

		var timer = window.setInterval(update, 1000);

		function call(button, method) {
			button.disabled = true;

			method(pending.token).then(function(reply) {
				if (reply && reply.status === 'ok')
					window.location.reload();
				else
					button.disabled = false;
			}).catch(function() {
				button.disabled = false;
			});
		}

		var confirmButton = E('button', {
			'class': 'btn cbi-button cbi-button-action',
			'type': 'button',
			'click': function() { call(confirmButton, api.confirmConfig); }
		}, _('Confirm'));
		var rollbackButton = E('button', {
			'class': 'btn cbi-button cbi-button-reset',
			'type': 'button',
			'click': function() { call(rollbackButton, api.rollbackConfig); }
		}, _('Rollback'));

		var node = E('div', { 'class': 'sm-pending' }, [
			text,
			E('div', { 'class': 'sm-pending-actions' }, [ confirmButton, rollbackButton ])
		]);

		node.addEventListener('sm-destroy', function() {
			window.clearInterval(timer);
		});

		return node;
	}
});
