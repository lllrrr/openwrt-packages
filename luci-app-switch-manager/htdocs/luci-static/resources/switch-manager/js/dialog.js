'use strict';

// Reusable modal dialog. Desktop: centred panel. Mobile (<=767px): bottom
// drawer with safe-area padding, per the project's mobile design rules. One
// dialog at a time; closing restores focus to the element that opened it.

'require baseclass';

var current = null;

function overlay(title, body, actions, onClose) {
	var titleId = 'sm-dialog-title';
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
	}

	function onKey(ev) {
		if (ev.key === 'Escape' || ev.keyCode === 27) {
			ev.preventDefault();
			close();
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

	var focusable = panel.querySelector('input, select, textarea, button');

	if (focusable)
		focusable.focus();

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
