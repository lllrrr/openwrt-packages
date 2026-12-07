'use strict';

// Reusable modal dialog. Desktop: centred panel. Mobile (<=767px): bottom
// drawer with safe-area padding, per the project's mobile design rules. One
// dialog at a time; closing restores focus to the element that opened it.

'require baseclass';

var current = null;

function overlay(title, body, actions, onClose) {
	var titleId = 'sm-dialog-title';
	var opener = document.activeElement;
	var titleNode = E('h3', { 'class': 'sm-dialog-title', id: titleId }, title);
	var bodyNode = E('div', { 'class': 'sm-dialog-body' }, body);
	var footer = E('div', { 'class': 'sm-dialog-actions' });
	var panel = E('div', {
		'class': 'sm-dialog',
		'role': 'dialog',
		'aria-modal': 'true',
		'aria-labelledby': titleId
	}, [ titleNode, bodyNode, footer ]);
	var root = E('div', { 'class': 'sm-overlay' }, panel);

	function close() {
		if (current == null)
			return;

		current = null;

		if (root.parentNode)
			root.parentNode.removeChild(root);

		document.removeEventListener('keydown', onKey, true);

		if (onClose)
			onClose();

		// Return focus to the control that opened this dialog, unless the view
		// has been replaced in the meantime.
		if (opener != null && opener.isConnected && typeof opener.focus === 'function') {
			try {
				opener.focus();
			}
			catch (e) {
				// The opener may no longer be focusable; nothing else to do.
			}
		}
	}

	function focusable() {
		var selector = 'a[href], button, input, select, textarea, [tabindex]';
		var nodes = panel.querySelectorAll(selector);
		var out = [];

		for (var i = 0; i < nodes.length; i++) {
			var node = nodes[i];

			if (node.disabled || node.getAttribute('tabindex') === '-1')
				continue;

			if (node.getClientRects().length === 0)
				continue;

			out.push(node);
		}

		return out;
	}

	function onKey(ev) {
		if (ev.key === 'Escape' || ev.keyCode === 27) {
			ev.preventDefault();
			close();
			return;
		}

		if (ev.key !== 'Tab' && ev.keyCode !== 9)
			return;

		var nodes = focusable();

		if (nodes.length === 0) {
			ev.preventDefault();
			return;
		}

		var first = nodes[0];
		var last = nodes[nodes.length - 1];
		var active = document.activeElement;

		if (ev.shiftKey) {
			if (active === first || !panel.contains(active)) {
				ev.preventDefault();
				last.focus();
			}
		}
		else if (active === last || !panel.contains(active)) {
			ev.preventDefault();
			first.focus();
		}
	}

	(actions || []).forEach(function(action) {
		if (!action)
			return;

		if (action.nodeType === 1) {
			footer.appendChild(action);
			return;
		}

		footer.appendChild(E('button', {
			'class': 'btn cbi-button ' + (action.class || ''),
			'type': 'button',
			'click': function(ev) {
				if (action.onClick)
					action.onClick(ev, close);
				else
					close();
			}
		}, action.label));
	});

	root.addEventListener('click', function(ev) {
		if (ev.target === root)
			close();
	});

	document.addEventListener('keydown', onKey, true);
	document.body.appendChild(root);

	var focusables = focusable();

	if (focusables.length)
		focusables[0].focus();

	return { root: root, panel: panel, body: bodyNode, close: close };
}

function open(options) {
	if (current != null)
		current.close();

	var handle = overlay(options.title, options.body, options.actions, options.onClose);

	current = handle;

	return handle;
}

return baseclass.extend({
	open: open,
	close: function() { if (current != null) current.close(); }
});
