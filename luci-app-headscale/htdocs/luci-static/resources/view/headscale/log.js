/*
 * Copyright (C) 2026 permails <logo@permails.com>
 *
 * This is free software, licensed under the Apache License, Version 2.0.
 */

'use strict';
'require view';
'require rpc';
'require poll';
'require ui';
'require headscale_ui';

var callGetLog = rpc.declare({
	object: 'luci.headscale',
	method: 'get_log',
	params: [ 'lines' ],
	expect: { log: '' }
});

var callCleanLog = rpc.declare({
	object: 'luci.headscale',
	method: 'clean_log',
	expect: { code: 0 }
});

function extractLogString(res) {
	if (typeof(res) === 'string')
		return res;
	if (res && typeof(res.log) === 'string')
		return res.log;
	return '';
}

return view.extend({
	load: function() {
		return callGetLog(200);
	},

	render: function(initialData) {
		var rawLogText = extractLogString(initialData);
		var logNote = headscale_ui.createNote('', '');
		var countPill = E('span', { 'class': 'hs-count-pill', 'id': 'hs_log_count' }, [ '0' ]);

		var filterInput = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'placeholder': _('Filter log entries...'),
			'style': 'width:200px;'
		});

		var lineSelect = E('select', { 'class': 'cbi-input-select' }, [
			E('option', { 'value': '50' }, [ _('50 lines') ]),
			E('option', { 'value': '100' }, [ _('100 lines') ]),
			E('option', { 'value': '200', 'selected': 'selected' }, [ _('200 lines') ]),
			E('option', { 'value': '500' }, [ _('500 lines') ]),
			E('option', { 'value': '1000' }, [ _('1000 lines') ])
		]);

		var logTextarea = E('textarea', {
			'id': 'headscale_log_view',
			'class': 'hs-log-textarea',
			'readonly': 'readonly',
			'wrap': 'off',
			'rows': 25
		}, [ rawLogText || _('No log entries found.') ]);

		function updateLogDisplay() {
			var filter = filterInput.value.trim().toLowerCase();
			var lines = rawLogText ? rawLogText.split('\n').filter(function(l) { return l.length > 0; }) : [];
			if (!filter) {
				countPill.textContent = String(lines.length);
				logTextarea.value = rawLogText || _('No log entries found.');
			} else {
				var filtered = lines.filter(function(line) {
					return line.toLowerCase().indexOf(filter) !== -1;
				});
				countPill.textContent = String(filtered.length);
				logTextarea.value = filtered.length > 0 ? filtered.join('\n') : _('No matching log entries found.');
			}
		}

		filterInput.addEventListener('input', updateLogDisplay);

		function fetchLogs() {
			var count = parseInt(lineSelect.value, 10) || 200;
			return callGetLog(count).then(function(res) {
				var newLog = extractLogString(res);
				if (newLog !== undefined) {
					var isAtBottom = (logTextarea.scrollHeight - logTextarea.clientHeight - logTextarea.scrollTop) < 24;
					rawLogText = newLog;
					updateLogDisplay();
					if (isAtBottom)
						logTextarea.scrollTop = logTextarea.scrollHeight;
				}
			}).catch(function(err) {
				logNote.error(headscale_ui.cleanError(err), true);
			});
		}

		lineSelect.addEventListener('change', fetchLogs);

		var scrollUpButton = E('button', {
			'class': 'btn cbi-button cbi-button-neutral',
			'click': function() { logTextarea.scrollTop = 0; }
		}, [ _('Scroll to head') ]);

		var scrollDownButton = E('button', {
			'class': 'btn cbi-button cbi-button-neutral',
			'click': function() { logTextarea.scrollTop = logTextarea.scrollHeight; }
		}, [ _('Scroll to tail') ]);

		var refreshBtn = E('button', {
			'class': 'btn cbi-button cbi-button-action',
			'click': function(ev) {
				var btn = ev.currentTarget;
				var oldLabel = btn.textContent;
				btn.disabled = true;
				btn.textContent = _('Refreshing...');
				return fetchLogs().then(function() {
					logTextarea.scrollTop = logTextarea.scrollHeight;
				}).finally(function() {
					btn.disabled = false;
					btn.textContent = oldLabel;
				});
			}
		}, [ _('Refresh') ]);

		var copyBtn = E('button', {
			'class': 'btn cbi-button cbi-button-neutral',
			'click': function(ev) {
				headscale_ui.copyText(logTextarea.value, logNote, _('Log copied to clipboard.'), ev.currentTarget);
			}
		}, [ _('Copy') ]);

		var clearBtn = E('button', {
			'class': 'btn cbi-button cbi-button-negative',
			'click': function() {
				ui.showModal(_('Clear Logs'), [
					E('p', { 'style': 'margin:0;' }, [ _('Are you sure you want to clear the Headscale log entries?') ]),
					E('div', { 'class': 'button-row right' }, [
						E('button', {
							'class': 'btn cbi-button cbi-button-neutral',
							'click': ui.hideModal
						}, [ _('Cancel') ]),
						E('button', {
							'class': 'btn cbi-button cbi-button-negative',
							'click': function(ev) {
								var btn = ev.currentTarget;
								btn.disabled = true;
								btn.textContent = _('Clearing...');
								callCleanLog().then(function() {
									ui.hideModal();
									rawLogText = '';
									updateLogDisplay();
									logNote.show(_('Log cleared successfully.'), 'ok', 4500);
								}).catch(function(err) {
									ui.hideModal();
									logNote.error(headscale_ui.cleanError(err), true);
								});
							}
						}, [ _('Clear') ])
					])
				]);
			}
		}, [ _('Clear Logs') ]);

		var logCard = E('div', { 'class': 'hs-log-card' }, [
			E('div', { 'class': 'hs-log-head' }, [
				E('div', { 'class': 'hs-log-title' }, [
					E('span', {}, [ _('Daemon Output') ]),
					countPill
				]),
				E('div', { 'class': 'hs-toolbar' }, [
					filterInput,
					lineSelect,
					scrollUpButton,
					scrollDownButton,
					refreshBtn,
					copyBtn,
					clearBtn
				])
			]),
			E('div', { 'class': 'hs-log-body' }, [
				logTextarea,
				logNote.el
			])
		]);

		var viewRoot = E('div', { 'id': 'cbi-headscale', 'class': 'cbi-map hs-view hs-view-dashboard' }, [
			headscale_ui.styleEl(),
			E('h2', { 'class': 'hs-page-title' }, [ _('Headscale - System Logs') ]),
			E('div', { 'class': 'cbi-map-descr' }, [
				_('Live output and connection logs from the Headscale daemon.')
			]),
			E('div', { 'class': 'hs-panel' }, [ logCard ])
		]);

		updateLogDisplay();
		setTimeout(function() {
			logTextarea.scrollTop = logTextarea.scrollHeight;
		}, 100);

		poll.add(function() {
			var count = parseInt(lineSelect.value, 10) || 200;
			return callGetLog(count).then(function(res) {
				var polledLog = extractLogString(res);
				if (polledLog !== undefined && polledLog !== rawLogText) {
					var isAtBottom = (logTextarea.scrollHeight - logTextarea.clientHeight - logTextarea.scrollTop) < 24;
					rawLogText = polledLog;
					updateLogDisplay();
					if (isAtBottom)
						logTextarea.scrollTop = logTextarea.scrollHeight;
				}
			});
		}, 5);

		return viewRoot;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
