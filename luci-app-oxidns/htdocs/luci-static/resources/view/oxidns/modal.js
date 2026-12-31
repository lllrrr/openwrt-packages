'require baseclass';
'require ui';

/*
 * Shared dialog handling for every OxiDNS panel.
 *
 * LuCI keeps ONE persistent #modal_overlay element: showModal() only replaces
 * the content of its .modal child, and hideModal() merely removes the body's
 * modal-overlay-active class. LuCI also binds its own Escape handler to the
 * overlay, which clicks the first button in a .right row. Without consuming
 * the key here, pressing Escape would close our dialog AND then click a stale
 * action button (for example "Reload from device" in the config conflict
 * dialog). This module keeps LuCI's markup but owns dismissal, focus trapping,
 * focus restoration and an explicit onDismiss hook so promise-based dialogs
 * always settle, however the user leaves them.
 */

var FOCUSABLE = [
	'a[href]',
	'button:not([disabled])',
	'input:not([disabled])',
	'select:not([disabled])',
	'textarea:not([disabled])',
	'[tabindex]:not([tabindex="-1"])'
].join(',');

var trapHandler = null;
var backdropHandler = null;
var previousFocus = null;
var dismissible = true;
var dismissCallback = null;
var STYLE_ID = 'oxidns-modal-styles';
var STYLE_CSS = [
	'.oxidns-modal-busy{display:flex;align-items:center;gap:.75rem;line-height:1.5;color:inherit}',
	'.oxidns-modal-busy::before{content:"";width:1rem;height:1rem;flex:none;border:2px solid rgba(127,127,127,.35);border-top-color:currentColor;border-radius:50%;animation:oxidns-spin .8s linear infinite}',
	'@keyframes oxidns-spin{to{transform:rotate(360deg)}}'
].join('\n');

function ensureStyles() {
	if (document.getElementById(STYLE_ID))
		return;
	var style = document.createElement('style');
	style.id = STYLE_ID;
	style.type = 'text/css';
	if (style.styleSheet)
		style.styleSheet.cssText = STYLE_CSS;
	else
		style.appendChild(document.createTextNode(STYLE_CSS));
	document.getElementsByTagName('head')[0].appendChild(style);
}

function currentModal() {
	return document.querySelector('#modal_overlay > .modal') ||
		document.getElementById('modal') ||
		document.querySelector('.modal');
}

/* The .modal node exists even while hidden, so its presence alone proves
 * nothing. LuCI 23.05/24.10/25.12/master all toggle this body class. */
function isOpen() {
	if (document.getElementById('modal_overlay'))
		return document.body.classList.contains('modal-overlay-active');
	return !!document.getElementById('modal');
}

function removeTrap() {
	if (trapHandler) {
		document.removeEventListener('keydown', trapHandler, true);
		trapHandler = null;
	}
	if (backdropHandler) {
		var overlay = document.getElementById('modal_overlay');
		if (overlay)
			overlay.removeEventListener('mousedown', backdropHandler, true);
		backdropHandler = null;
	}
}

function restoreFocus() {
	var node = previousFocus;
	previousFocus = null;
	if (node && typeof node.focus === 'function' && document.body.contains(node))
		node.focus();
}

function installTrap(canDismiss) {
	removeTrap();
	dismissible = canDismiss !== false;

	var modal = currentModal();
	if (!modal)
		return;

	if (!modal.hasAttribute('tabindex'))
		modal.setAttribute('tabindex', '-1');

	/* Clicking the backdrop (the persistent overlay outside .modal) dismisses
	 * the dialog. LuCI binds its own overlay handler that clicks the first
	 * action button, so consume the event in the capture phase to avoid that
	 * side effect — the same reason we consume Escape in trapHandler. */
	var overlay = document.getElementById('modal_overlay');
	if (overlay) {
		backdropHandler = function(ev) {
			if (!isOpen())
				return;
			var active = currentModal();
			if (!active || active.contains(ev.target))
				return;
			ev.preventDefault();
			ev.stopPropagation();
			if (dismissible)
				hide();
		};
		overlay.addEventListener('mousedown', backdropHandler, true);
	}

	trapHandler = function(ev) {
		var active = currentModal();
		if (!isOpen() || !active) {
			removeTrap();
			return;
		}

		if (ev.key === 'Escape' || ev.keyCode === 27) {
			/* Consume the key: LuCI's #modal_overlay handler would otherwise
			 * click the first .right button after we close the dialog. */
			ev.preventDefault();
			ev.stopPropagation();
			if (dismissible)
				hide();
			return;
		}

		if (ev.key !== 'Tab')
			return;

		var nodes = Array.prototype.slice.call(active.querySelectorAll(FOCUSABLE)).filter(function(node) {
			return node.offsetParent !== null || node === document.activeElement;
		});

		if (!nodes.length) {
			ev.preventDefault();
			active.focus();
			return;
		}

		var first = nodes[0];
		var last = nodes[nodes.length - 1];

		/* Clicking non-focusable content leaves activeElement outside the
		 * dialog; without this arm Tab walks straight into the page behind. */
		if (!active.contains(document.activeElement)) {
			ev.preventDefault();
			(ev.shiftKey ? last : first).focus();
		}
		else if (ev.shiftKey && document.activeElement === first) {
			ev.preventDefault();
			last.focus();
		}
		else if (!ev.shiftKey && document.activeElement === last) {
			ev.preventDefault();
			first.focus();
		}
	};

	document.addEventListener('keydown', trapHandler, true);
}

function focus() {
	window.setTimeout(function() {
		var modal = currentModal();
		if (!isOpen() || !modal)
			return;

		var target = modal.querySelector('[data-oxidns-focus]') ||
			modal.querySelector('[autofocus]') ||
			modal.querySelector(FOCUSABLE);

		if (!target) {
			if (!modal.hasAttribute('tabindex'))
				modal.setAttribute('tabindex', '-1');
			target = modal;
		}

		if (typeof target.focus === 'function')
			target.focus();
	}, 0);
}

function show(title, content, options) {
	options = options || {};
	ensureStyles();

	var wasOpen = isOpen();
	/* showModal() replaces the previous content in place. Settle its dismissal
	 * hook first, or a promise-based dialog replaced by a progress dialog
	 * would never resolve. */
	if (wasOpen && dismissCallback) {
		var stale = dismissCallback;
		dismissCallback = null;
		stale();
	}
	if (!wasOpen)
		previousFocus = document.activeElement;

	dismissCallback = typeof options.onDismiss === 'function' ? options.onDismiss : null;
	ui.showModal(title, content);
	focus();
	installTrap(options.dismissible !== false);
}

function hide() {
	ui.hideModal();
	// LuCI keeps one persistent modal node; clear its content on dismissal so
	// plaintext credentials are not left in the hidden DOM for other scripts.
	var overlay = document.getElementById('modal_overlay');
	var content = overlay && overlay.querySelector('.modal');
	if (content)
		content.textContent = '';
	removeTrap();
	restoreFocus();
	var cb = dismissCallback;
	dismissCallback = null;
	if (cb)
		cb();
}

function busy(title, label) {
	var status = E('div', {
		'class': 'oxidns-modal-busy',
		'role': 'status',
		'aria-live': 'polite',
		'data-oxidns-focus': 'true',
		'tabindex': '-1',
		'style': 'padding:.5em 0;'
	}, label);

	show(title, [ status ], { 'dismissible': false });
	return { 'node': status, 'close': hide };
}

function confirm(title, message, options) {
	options = options || {};
	return new Promise(function(resolve) {
		var decided = false;
		function finish(value) {
			if (decided)
				return;
			decided = true;
			resolve(value);
		}

		var cancel = E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-neutral',
			'data-oxidns-focus': options.destructive ? 'true' : null,
			'click': function(ev) {
				ev.preventDefault();
				hide();
			}
		}, _('Cancel'));

		var accept = E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-%s'.format(options.destructive ? 'negative' : 'positive'),
			'data-oxidns-focus': options.destructive ? null : 'true',
			'click': function(ev) {
				ev.preventDefault();
				finish(true);
				hide();
			}
		}, _('Confirm'));

		show(title, [
			E('p', {}, message),
			E('div', { 'class': 'right', 'style': 'margin-top: 1em;' }, [ cancel, ' ', accept ])
		], {
			'destructive': !!options.destructive,
			'dismissible': options.dismissible !== false,
			'onDismiss': function() { finish(false); }
		});
	});
}

/* Confirm/Cancel dialog whose body may contain arbitrary nodes (checkbox
 * lists, details, ...). Same focus trap, Escape handling and dismissal
 * semantics as confirm(), so panels with richer choices do not hand-roll
 * their own modal layout. Resolves true on Confirm, false on Cancel/dismiss. */
function choose(title, content, options) {
	options = options || {};
	return new Promise(function(resolve) {
		var decided = false;
		function finish(value) {
			if (decided)
				return;
			decided = true;
			resolve(value);
		}

		var body = Array.isArray(content) ? content.slice() : [ content ];
		var cancel = E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-neutral',
			'data-oxidns-focus': options.destructive ? 'true' : null,
			'click': function(ev) {
				ev.preventDefault();
				finish(false);
				hide();
			}
		}, _('Cancel'));

		var accept = E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-%s'.format(options.destructive ? 'negative' : 'positive'),
			'data-oxidns-focus': options.destructive ? null : 'true',
			'click': function(ev) {
				ev.preventDefault();
				finish(true);
				hide();
			}
		}, options.confirmLabel || _('Confirm'));

		body.push(E('div', { 'class': 'right', 'style': 'margin-top: 1em;' }, [ cancel, ' ', accept ]));
		show(title, body, {
			'destructive': !!options.destructive,
			'dismissible': options.dismissible !== false,
			'onDismiss': function() { finish(false); }
		});
	});
}

return baseclass.extend({
	focus: focus,
	show: show,
	hide: hide,
	busy: busy,
	confirm: confirm,
	choose: choose
});
