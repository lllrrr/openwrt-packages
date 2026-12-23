'use strict';
'require view';
'require ui';
'require poll';
'require fastovpn.api as api';

// Copyright (C) 2026 COFFEELB
// SPDX-License-Identifier: GPL-3.0-only

return view.extend({
	_autoRefresh: true,
	_source: 'file',
	_root: null,

	load: function() { return api.getLogs(); },
	handleSaveApply: null,
	handleSave: null,
	handleReset: null,

	render: function(data) {
		var self = this;
		api.ensureStylesheet();
		var root = E('div', { 'class': 'fastovpn-wrap' });
		this._root = root;
		this._renderContent(root, data || {});
		poll.add(function() {
			if (!self._autoRefresh) return;
			return api.getLogs().then(function(next) {
				if (self._root && self._autoRefresh && next && next.ok)
					self._renderContent(self._root, next);
			}).catch(function() {});
		}, 5);
		return root;
	},

	_reload: function(root) {
		var self = this;
		return api.getLogs().then(function(next) {
			if (next && next.ok) self._renderContent(root, next);
		}).catch(function(err) {
			ui.addNotification(null, E('p', err.message || String(err)), 'error');
		});
	},

	_plain: function(items) {
		return items.map(function(it) {
			return '[' + (it.ts || '') + '] [' + String(it.level || 'info').toUpperCase() + '] [' + (it.tag || 'FastOVPN') + '] ' + (it.msg || '');
		}).join('\n');
	},

	_chip: function(label, active, onClick) {
		return E('button', { 'type': 'button', 'class': 'fastovpn-chip' + (active ? ' active' : ''), 'click': onClick }, label);
	},

	_renderContent: function(root, data) {
		var self = this;
		var path = data.path || '/tmp/fastovpn.log', maxLines = Number(data.max_lines || 500);
		var monOn = data.monitor_enabled !== false, errCnt = Number(data.error_count || 0);
		var rawList = (this._source === 'file' ? data.entries : data.syslog) || [];
		function rerender() { self._renderContent(root, data); }

		root.innerHTML = '';
		root.appendChild(E('div', { 'style': 'display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:10px;' }, [
			api.makePageHead(_('FastOVPN — Runtime & Connection Logs'),
				_('Standalone RAM log file records operations, errors, and peer link changes without wearing Flash; switch to view OpenWrt OpenVPN logs (logread) anytime.')),
			E('div', { 'class': 'fastovpn-actions' }, [
				E('span', { 'class': 'fastovpn-badge' + (self._autoRefresh ? ' fastovpn-badge-ok' : '') },
					self._autoRefresh ? _('Auto Refresh: 5s') : _('Auto Refresh Paused')),
				E('button', { 'type': 'button', 'class': 'fastovpn-btn-secondary', 'click': function() { self._autoRefresh = !self._autoRefresh; rerender(); } },
					self._autoRefresh ? _('Pause Refresh') : _('Resume Refresh')),
				E('button', { 'type': 'button', 'class': 'fastovpn-btn-secondary', 'click': function() { self._reload(root); } }, _('Refresh'))
			])
		]));

		root.appendChild(E('div', { 'class': 'fastovpn-kpi-grid' }, [
			api.makeKpi(_('Current Log File'), path, _('Stored in RAM, cleared on reboot'), null, 'color:var(--ov-good);font-weight:500;'),
			api.makeKpi(_('Entries / Max Lines'), Number(data.line_count || 0) + ' / ' + maxLines, _('%s (auto-trimmed)').format(api.formatBytes(data.size_bytes || 0))),
			api.makeKpi(_('Errors / Warnings'), errCnt + ' / ' + Number(data.warn_count || 0), _('FastOVPN standalone log only'), 'color:' + (errCnt > 0 ? 'var(--ov-err)' : 'var(--ov-text)') + ';'),
			api.makeKpi(_('Peer Link Monitor'), monOn ? _('Enabled') : _('Disabled'), monOn ? _('Checks status every 30s') : _('Operations & errors only'),
				'color:' + (monOn ? 'var(--ov-good)' : 'var(--ov-muted)') + ';')
		]));

		var maxOpts = [
			[300, _('300 lines (~40 KB)')],
			[500, _('500 lines (~70 KB, default)')],
			[1000, _('1000 lines (~140 KB)')]
		];
		if (!maxOpts.some(function(o) { return o[0] === maxLines; })) maxOpts.push([maxLines, _('%d lines').format(maxLines)]);
		var maxSel = E('select', { 'class': 'fastovpn-select' }, maxOpts.map(function(o) {
			return E('option', { 'value': String(o[0]), 'selected': maxLines === o[0] ? 'selected' : null }, o[1]);
		}));
		var monState = monOn;
		var monToggle = api.makeToggle(monState, _('Record peer connect/disconnect'), function() {
			monState = !monState;
			this.setAttribute('aria-checked', monState ? 'true' : 'false');
		});

		root.appendChild(api.makeCard(_('Log Storage & Monitor Settings'), [
			E('div', { 'class': 'fastovpn-grid-3', 'style': 'align-items:end;' }, [
				E('div', { 'class': 'fastovpn-field' }, [
					E('label', _('Log Storage Location')),
					E('div', { 'class': 'fastovpn-input-static fastovpn-mono', 'style': 'cursor:not-allowed;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;',
						'title': _('Fixed RAM path to protect router Flash') }, _('RAM only — /tmp/fastovpn.log (cleared on reboot)'))
				]),
				E('div', { 'class': 'fastovpn-field' }, [ E('label', _('Max Retained Lines (Auto Rotation)')), maxSel ]),
				E('div', { 'class': 'fastovpn-option-strip', 'style': 'padding:8px 12px;' }, [
					E('div', { 'style': 'min-width:0;' }, [
						E('div', { 'class': 'fastovpn-option-strip-title', 'style': 'font-size:12.5px;' }, _('Monitor Peer Status')),
						E('div', { 'class': 'fastovpn-option-strip-desc' }, _('Checks status every 30s'))
					]),
					monToggle
				])
			]),
			E('div', { 'style': 'display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;' }, [
				E('span', { 'class': 'fastovpn-hint' }, _('Pure POSIX sh rotation — no extra logrotate package required; protects Flash lifespan.')),
				E('button', {
					'type': 'button', 'class': 'fastovpn-btn-primary',
					'click': function() {
						var b = this; b.disabled = true;
						api.setLogSettings(parseInt(maxSel.value, 10), monState ? 1 : 0).then(function(r) {
							b.disabled = false;
							if (r && r.ok) { ui.addNotification(null, E('p', _('Log settings saved')), 'info'); self._reload(root); }
							else ui.addNotification(null, E('p', (r && r.error) || _('Operation failed')), 'error');
						}).catch(function(err) { b.disabled = false; ui.addNotification(null, E('p', err.message || String(err)), 'error'); });
					}
				}, _('Save Log Settings'))
			])
		], { badge: E('span', { 'class': 'fastovpn-badge fastovpn-badge-info' }, _('RAM Only · Fixed Path')) }));

		var listBox = E('pre', { 'class': 'fastovpn-log' }, rawList.length ? self._plain(rawList) : _('No log entries yet'));

		var rightBtns = [
			E('button', { 'type': 'button', 'class': 'fastovpn-btn-secondary fastovpn-btn-sm', 'click': function() { api.copyText(self._plain(rawList)); } }, _('Copy')),
			E('button', { 'type': 'button', 'class': 'fastovpn-btn-secondary fastovpn-btn-sm', 'click': function() { api.downloadFile('fastovpn-' + self._source + '.log', self._plain(rawList) + '\n'); } }, _('Download .log'))
		];
		if (self._source === 'file') {
			rightBtns.push(E('button', {
				'type': 'button', 'class': 'fastovpn-btn-danger fastovpn-btn-sm',
				'click': function() {
					api.confirmModal(_('Clear Log'), _('Clear FastOVPN standalone log (/tmp/fastovpn.log)? System log is not affected.'), _('Clear Log'), function() {
						api.clearLogs().then(function(r) {
							if (r && r.ok) { ui.addNotification(null, E('p', _('FastOVPN log cleared')), 'info'); self._reload(root); }
							else ui.addNotification(null, E('p', (r && r.error) || _('Operation failed')), 'error');
						}).catch(function(err) { ui.addNotification(null, E('p', err.message || String(err)), 'error'); });
					});
				}
			}, _('Clear Log')));
		}

		root.appendChild(api.makeCard(_('Log Details'), [
			listBox,
			E('div', { 'style': 'display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;' }, [
				E('span', { 'class': 'fastovpn-hint' }, _('%d entries (newest first)').format(rawList.length)),
				E('span', { 'class': 'fastovpn-hint' }, [
					_('Source: '), E('code', { 'class': 'fastovpn-inline-code' }, self._source === 'file' ? path : 'logread'), ' · ',
					self._source === 'file' ? _('FastOVPN events & state changes only') : _('Read-only OpenVPN/system log')
				])
			])
		], {
			badge: E('div', { 'class': 'fastovpn-chips' }, [
				self._chip(_('FastOVPN Log (fastovpn.log)'), self._source === 'file', function() { self._source = 'file'; rerender(); }),
				self._chip(_('System Interface Log (logread)'), self._source === 'syslog', function() { self._source = 'syslog'; rerender(); })
			]),
			right: E('div', { 'class': 'fastovpn-actions' }, rightBtns)
		}));
	}
});
