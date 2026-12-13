'use strict';
'require baseclass';

/*
 * Shared theme bridge for the AdGuard Home views.
 *
 * LuCI themes expose different CSS custom properties (Bootstrap uses
 * --background-color-*, --text-color-*; Argon uses --surface-* and
 * --text-*). They also signal dark mode differently. This module normalises
 * both, so the stylesheet only has to care about "light" and "dark" and a
 * few shared variables. It reacts to theme switches while a page is open.
 */

var root = document.documentElement;
var listeners = [];
var started = false;

function parseColor(value) {
	if (!value)
		return null;
	var match = value.match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+))?/i);
	if (match)
		return { r: +match[1], g: +match[2], b: +match[3], a: match[4] === undefined ? 1 : +match[4] };
	match = value.match(/^#([0-9a-f]{6})$/i);
	if (match) {
		var n = parseInt(match[1], 16);
		return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a: 1 };
	}
	match = value.match(/^#([0-9a-f]{3})$/i);
	if (match) {
		var hex = match[1];
		return {
			r: parseInt(hex[0] + hex[0], 16),
			g: parseInt(hex[1] + hex[1], 16),
			b: parseInt(hex[2] + hex[2], 16),
			a: 1
		};
	}
	return null;
}

function relativeLuminance(color) {
	function channel(value) {
		value /= 255;
		return value <= 0.03928 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4);
	}
	return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);
}

function detectTheme() {
	var element = document.documentElement;
	var body = document.body;
	var attributes = [
		'data-darkmode', 'data-argon-mode', 'data-theme', 'data-mode',
		'data-bs-theme', 'data-color-mode'
	];
	for (var i = 0; i < attributes.length; i++) {
		var value = (element.getAttribute(attributes[i]) ||
			(body && body.getAttribute(attributes[i])) || '').toLowerCase();
		if (value === 'dark' || value === 'true' || value === 'night')
			return 'dark';
		if (value === 'light' || value === 'false')
			return 'light';
	}

	var classes = ((element.className || '') + ' ' + (body ? body.className : '')).toLowerCase();
	if (/(^|\s)(dark|dark-mode|darkmode|theme-dark|dark-theme|night)(\s|$)/.test(classes))
		return 'dark';

	// Argon 2 has no marker. Fall back to the actual page background.
	var background = parseColor(body ? window.getComputedStyle(body).backgroundColor : '');
	if (!background || background.a < 0.5)
		background = parseColor(window.getComputedStyle(element).backgroundColor);
	if (background)
		return relativeLuminance(background) < 0.35 ? 'dark' : 'light';

	if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches)
		return 'dark';
	return 'light';
}

function isArgon() {
	var element = document.documentElement;
	return element.hasAttribute('data-argon-mode') ||
		element.classList.contains('argon') ||
		!!(document.body && document.body.classList.contains('argon')) ||
		!!document.querySelector('header.bg-primary, .main-header.bg-primary, header.argon');
}

function apply() {
	var mode = detectTheme();
	var argon = isArgon();

	if (root.getAttribute('data-agh-theme') !== mode)
		root.setAttribute('data-agh-theme', mode);
	root.classList.toggle('agh-theme-dark', mode === 'dark');
	root.classList.toggle('agh-on-argon', argon);

	for (var i = 0; i < listeners.length; i++) {
		try {
			listeners[i](mode, argon);
		} catch (e) {
			/* A broken listener must not stop the others. */
		}
	}
}

function start() {
	if (started)
		return;
	started = true;
	apply();

	if (window.MutationObserver) {
		var observer = new MutationObserver(apply);
		var filter = [
			'class', 'style', 'data-darkmode', 'data-argon-mode', 'data-theme',
			'data-mode', 'data-bs-theme', 'data-color-mode'
		];
		observer.observe(root, { attributes: true, attributeFilter: filter });
		if (document.body)
			observer.observe(document.body, { attributes: true, attributeFilter: filter });
	}

	var query = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
	if (query && query.addEventListener)
		query.addEventListener('change', apply);

	// Catch theme changes made through stylesheets or settings without an event.
	window.setInterval(apply, 4000);
}

function onChange(callback) {
	start();
	listeners.push(callback);
	callback(detectTheme(), isArgon());
	return function() {
		var index = listeners.indexOf(callback);
		if (index >= 0)
			listeners.splice(index, 1);
	};
}

return baseclass.extend({
	start: start,
	detect: detectTheme,
	isArgon: isArgon,
	onChange: onChange
});
