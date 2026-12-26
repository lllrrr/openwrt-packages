'use strict';
'require view';
'require rpc';
'require poll';

var callGetLogs = rpc.declare({ object: 'luci.wrtmimi', method: 'get_logs', params: ['type'] });
var callClearLogs = rpc.declare({ object: 'luci.wrtmimi', method: 'clear_logs', params: ['type'] });

/* Keep in step with CSS_VERSION in overview.js and profiles.js. */
var CSS_VERSION = '27';

function loadStylesheet() {
	if (document.getElementById('wrtmimi-theme-style')) return;
	var link = document.createElement('link');
	link.id = 'wrtmimi-theme-style';
	link.rel = 'stylesheet';
	link.href = '/luci-static/resources/wrtmimi.css?v=' + CSS_VERSION;
	document.head.appendChild(link);
}

/* Which mode the shell is actually in. Themes say "dark" in two different ways:
 * Argon in auto mode is a prefers-color-scheme media query, Argon in dark mode
 * swaps in dark.css outright and the media query never fires. The page behind
 * the plugin is the ground truth, so sample its background and decide by
 * luminance; only fall back to the media query when that colour is unusable
 * (transparent body, background image only). */
function themeScheme() {
	var bg = '';

	try {
		bg = window.getComputedStyle(document.body || document.documentElement).backgroundColor || '';
	} catch (e) {
		bg = '';
	}

	var match = /rgba?\(([^)]+)\)/.exec(bg);

	if (match) {
		var parts = match[1].split(',').map(function(v) { return parseFloat(v); });

		if (parts.length >= 3 && (parts.length < 4 || parts[3] > 0.5)) {
			var linear = function(c) {
				c = c / 255;
				return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
			};
			var lum = 0.2126 * linear(parts[0]) + 0.7152 * linear(parts[1]) + 0.0722 * linear(parts[2]);

			return lum < 0.42 ? 'dark' : 'light';
		}
	}

	return (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';
}

return view.extend({
	currentType: 'service',
	logBoxEl: null,
	logPollFn: null,
	logPollTimer: null,

	load: function() { return callGetLogs(this.currentType); },

	refreshLogs: function() {
		var self = this;
		if (!this.logBoxEl) return Promise.resolve();
		return callGetLogs(this.currentType).then(function(res) {
			var txt = (res && res.content) ? res.content : _('No log entries available.');
			self.logBoxEl.value = txt;
			self.logBoxEl.scrollTop = self.logBoxEl.scrollHeight;
		});
	},

	/* poll.add() fires the callback synchronously, before render()'s node has
	 * been inserted into the page. Register one task later and stop the timer
	 * in unload(), otherwise a page left behind keeps writing to a detached
	 * textarea every four seconds. */
	startLogPolling: function() {
		var self = this;

		if (this.logPollFn) return;

		this.logPollFn = function() {
			if (!self.logBoxEl || !document.body.contains(self.logBoxEl)) return;
			return self.refreshLogs();
		};

		this.logPollTimer = window.setTimeout(function() {
			self.logPollTimer = null;
			if (self.logPollFn) poll.add(self.logPollFn, 4);
		}, 0);
	},

	render: function(initial) {
		var self = this;
		loadStylesheet();
		this.logBoxEl = E('textarea', { 'id': 'wrtmimi-log-viewer', 'class': 'cbi-input-textarea', 'readonly': 'readonly', 'rows': '24', 'wrap': 'off' },
			(initial && initial.content) ? initial.content : _('No log entries available.'));

		var clearBtn = E('button', {
			'type': 'button', 'class': 'cbi-button cbi-button-negative',
			'click': function() { callClearLogs(self.currentType).then(function() { self.refreshLogs(); }); }
		}, _('Clear'));

		var typeSelect = E('select', { 'class': 'cbi-input-select', 'change': function(ev) {
			self.currentType = ev.target.value;
			self.refreshLogs();
		} }, [E('option', { 'value': 'service' }, _('Core Log')), E('option', { 'value': 'tasks' }, _('Plugin Log'))]);

		self.startLogPolling();

		return E('div', { 'class': 'cbi-map wrtmimi-log-page', 'data-wrtmimi-scheme': themeScheme() }, [
			E('div', { 'class': 'cbi-section' }, [
				E('div', { 'class': 'wrtmimi-card-head' }, [
					E('h3', {}, _('Log Viewer')),
					E('div', { 'class': 'wrtmimi-log-toolbar' }, [
						typeSelect,
						E('button', { 'type': 'button', 'class': 'cbi-button cbi-button-action', 'click': function() { self.refreshLogs(); } }, _('Refresh')),
						clearBtn
					])
				]),
				this.logBoxEl
			])
		]);
	},

	unload: function() {
		if (this.logPollTimer) {
			clearTimeout(this.logPollTimer);
			this.logPollTimer = null;
		}
		if (this.logPollFn) {
			poll.remove(this.logPollFn);
			this.logPollFn = null;
		}
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
