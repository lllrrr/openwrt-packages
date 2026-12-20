'use strict';
'require view';
'require ui';
'require poll';
'require wgfast.api as api';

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
		var root = E('div', { 'class': 'wgfast-wrap' });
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
			return '[' + (it.ts || '') + '] [' + String(it.level || 'info').toUpperCase() + '] [' + (it.tag || 'WGFast') + '] ' + (it.msg || '');
		}).join('\n');
	},

	_chip: function(label, active, onClick) {
		return E('button', { 'type': 'button', 'class': 'wgfast-chip' + (active ? ' active' : ''), 'click': onClick }, label);
	},

	_renderContent: function(root, data) {
		var self = this;
		var path = data.path || '/tmp/wgfast.log', maxLines = Number(data.max_lines || 500);
		var monOn = data.monitor_enabled !== false, errCnt = Number(data.error_count || 0);
		var rawList = (this._source === 'file' ? data.entries : data.syslog) || [];
		function rerender() { self._renderContent(root, data); }

		function kpi(label, val, sub, valStyle, subStyle) {
			return E('div', { 'class': 'wgfast-kpi' }, [
				E('div', { 'class': 'wgfast-kpi-label' }, label),
				E('div', { 'class': 'wgfast-kpi-value', 'style': valStyle || null, 'title': val }, val),
				E('div', { 'class': 'wgfast-kpi-sub', 'style': subStyle || null }, sub)
			]);
		}

		root.innerHTML = '';
		root.appendChild(E('div', { 'style': 'display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:10px;' }, [
			api.makePageHead(_('WGFast — Runtime & Connection Logs'),
				_('Standalone RAM log file records operations, errors, and peer link changes without wearing Flash; switch to view OpenWrt interface logs (logread) anytime.')),
			E('div', { 'class': 'wgfast-actions' }, [
				E('span', { 'class': 'wgfast-badge' + (self._autoRefresh ? ' wgfast-badge-ok' : '') },
					self._autoRefresh ? _('Auto Refresh: 5s') : _('Auto Refresh Paused')),
				E('button', { 'type': 'button', 'class': 'wgfast-btn-secondary', 'click': function() { self._autoRefresh = !self._autoRefresh; rerender(); } },
					self._autoRefresh ? _('Pause Refresh') : _('Resume Refresh')),
				E('button', { 'type': 'button', 'class': 'wgfast-btn-secondary', 'click': function() { self._reload(root); } }, _('Refresh'))
			])
		]));

		root.appendChild(E('div', { 'class': 'wgfast-kpi-grid' }, [
			kpi(_('Current Log File'), path, _('RAM directory · Zero Flash wear'), null, 'color:var(--wg-good);font-weight:500;'),
			kpi(_('Entries / Max Lines'), Number(data.line_count || 0) + ' / ' + maxLines, _('%s (auto-trimmed)').format(api.formatBytes(data.size_bytes || 0))),
			kpi(_('Errors / Warnings'), errCnt + ' / ' + Number(data.warn_count || 0), _('WGFast standalone log only'), 'color:' + (errCnt > 0 ? 'var(--wg-err)' : 'var(--wg-text)') + ';'),
			kpi(_('Peer Link Monitor'), monOn ? _('Enabled') : _('Disabled'), monOn ? _('Checks handshake every 60s') : _('Operations & errors only'),
				'color:' + (monOn ? 'var(--wg-good)' : 'var(--wg-muted)') + ';')
		]));

		var maxOpts = [
			[300, _('300 lines (~40 KB)')],
			[500, _('500 lines (~70 KB, default)')],
			[1000, _('1000 lines (~140 KB)')]
		];
		if (!maxOpts.some(function(o) { return o[0] === maxLines; })) maxOpts.push([maxLines, _('%d lines').format(maxLines)]);
		var maxSel = E('select', { 'class': 'wgfast-select' }, maxOpts.map(function(o) {
			return E('option', { 'value': String(o[0]), 'selected': maxLines === o[0] ? 'selected' : null }, o[1]);
		}));
		var monState = monOn;
		var monToggle = api.makeToggle(monState, _('Record peer connect/disconnect'), function() {
			monState = !monState;
			this.setAttribute('aria-checked', monState ? 'true' : 'false');
		});

		root.appendChild(api.makeCard(_('Log Storage & Monitor Settings'), [
			E('div', { 'class': 'wgfast-grid-3', 'style': 'align-items:end;' }, [
				E('div', { 'class': 'wgfast-field' }, [
					E('label', _('Log Storage Location')),
					E('div', { 'class': 'wgfast-input-static wgfast-mono', 'style': 'cursor:not-allowed;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;',
						'title': _('Fixed RAM path to protect router Flash') }, _('RAM only — /tmp/wgfast.log (cleared on reboot)'))
				]),
				E('div', { 'class': 'wgfast-field' }, [ E('label', _('Max Retained Lines (Auto Rotation)')), maxSel ]),
				E('div', { 'class': 'wgfast-option-strip', 'style': 'padding:8px 12px;' }, [
					E('div', { 'style': 'min-width:0;' }, [
						E('div', { 'class': 'wgfast-option-strip-title', 'style': 'font-size:12.5px;' }, _('Monitor Peer Status')),
						E('div', { 'class': 'wgfast-option-strip-desc' }, _('Checks handshake every 60s'))
					]),
					monToggle
				])
			]),
			E('div', { 'style': 'display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;' }, [
				E('span', { 'class': 'wgfast-hint' }, _('Pure POSIX sh rotation — no extra logrotate package required; protects Flash lifespan.')),
				E('button', {
					'type': 'button', 'class': 'wgfast-btn-primary',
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
		], { badge: E('span', { 'class': 'wgfast-badge wgfast-badge-info' }, _('RAM Only · Fixed Path')) }));

		var listBox = E('pre', { 'class': 'wgfast-log' }, rawList.length ? self._plain(rawList) : _('No log entries yet'));

		var rightBtns = [
			E('button', { 'type': 'button', 'class': 'wgfast-btn-secondary wgfast-btn-sm', 'click': function() { api.copyText(self._plain(rawList)); } }, _('Copy')),
			E('button', { 'type': 'button', 'class': 'wgfast-btn-secondary wgfast-btn-sm', 'click': function() { api.downloadFile('wgfast-' + self._source + '.log', self._plain(rawList) + '\n'); } }, _('Download .log'))
		];
		if (self._source === 'file') {
			rightBtns.push(E('button', {
				'type': 'button', 'class': 'wgfast-btn-danger wgfast-btn-sm',
				'click': function() {
					api.confirmModal(_('Clear Log'), _('Clear WGFast standalone log (/tmp/wgfast.log)? System log is not affected.'), _('Clear Log'), function() {
						api.clearLogs().then(function(r) {
							if (r && r.ok) { ui.addNotification(null, E('p', _('WGFast log cleared')), 'info'); self._reload(root); }
							else ui.addNotification(null, E('p', (r && r.error) || _('Operation failed')), 'error');
						}).catch(function(err) { ui.addNotification(null, E('p', err.message || String(err)), 'error'); });
					});
				}
			}, _('Clear Log')));
		}

		root.appendChild(api.makeCard(_('Log Details'), [
			listBox,
			E('div', { 'style': 'display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;' }, [
				E('span', { 'class': 'wgfast-hint' }, _('%d entries (newest first)').format(rawList.length)),
				E('span', { 'class': 'wgfast-hint' }, [
					_('Source: '), E('code', { 'class': 'wgfast-inline-code' }, self._source === 'file' ? path : 'logread'), ' · ',
					self._source === 'file' ? _('WGFast events & state changes only') : _('Read-only system interface log')
				])
			])
		], {
			badge: E('div', { 'class': 'wgfast-chips' }, [
				self._chip(_('WGFast Log (wgfast.log)'), self._source === 'file', function() { self._source = 'file'; rerender(); }),
				self._chip(_('System Interface Log (logread)'), self._source === 'syslog', function() { self._source = 'syslog'; rerender(); })
			]),
			right: E('div', { 'class': 'wgfast-actions' }, rightBtns)
		}));
	}
});
