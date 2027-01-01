/*
 * Shared UI design tokens, scoped CSS and interactive helpers for luci-app-headscale.
 * Copyright (C) 2026 permails <logo@permails.com>
 *
 * This is free software, licensed under the Apache License, Version 2.0.
 */

'use strict';
'require baseclass';

function ensureCssLink() {
	if (typeof document === 'undefined' || !document.head)
		return;
	if (document.querySelector('link[href*="headscale.css"]'))
		return;

	var href = (typeof L !== 'undefined' && typeof L.resource === 'function')
		? L.resource('headscale.css')
		: '/luci-static/resources/headscale.css';
	var link = document.createElement('link');
	link.rel = 'stylesheet';
	link.href = href;
	document.head.appendChild(link);
}

ensureCssLink();

return baseclass.extend({
	styleEl: function() {
		ensureCssLink();
		return document.createComment('headscale styles');
	},

	cleanError: function(err) {
		var msg = (err && err.message) ? err.message : (err != null ? String(err) : _('Unknown error'));
		msg = msg.replace(/\s*at\s+\S+@\S+/g, '').replace(/handleCallReply@[^\n]*/g, '').trim();
		return msg || _('Unknown error');
	},

	parsePort: function(addr, fallback) {
		if (!addr) return fallback || '';
		var m = /:([0-9]+)$/.exec(String(addr).trim());
		return m ? m[1] : (fallback || '');
	},

	serviceState: function(status) {
		var running = !!(status && (status.running === true || status.running === 1));
		var enabled = !!(status && (status.enabled === true || status.enabled === 1 || status.enabled === '1'));
		if (running)
			return { running: true, enabled: true, tone: 'ok', text: _('Running'), sub: status.pid ? (_('PID: ') + status.pid) : _('Process active') };
		if (enabled)
			return { running: false, enabled: true, tone: 'err', text: _('Stopped'), sub: _('Service is stopped') };
		return { running: false, enabled: false, tone: 'muted', text: _('Disabled'), sub: _('Service is disabled') };
	},

	dotClass: function(tone) {
		if (tone === 'ok') return 'hs-dot hs-dot-ok';
		if (tone === 'info') return 'hs-dot hs-dot-info';
		if (tone === 'warn') return 'hs-dot hs-dot-warn';
		if (tone === 'err') return 'hs-dot hs-dot-err';
		return 'hs-dot hs-dot-muted';
	},

	tagClass: function(tone) {
		if (tone === 'ok') return 'hs-tag hs-tag-ok';
		if (tone === 'info') return 'hs-tag hs-tag-info';
		if (tone === 'warn') return 'hs-tag hs-tag-warn';
		if (tone === 'err') return 'hs-tag hs-tag-err';
		return 'hs-tag hs-tag-muted';
	},

	panelHead: function(title, count, countId) {
		var children = [ E('span', {}, [ title ]) ];
		if (count !== undefined && count !== null) {
			var attrs = { 'class': 'hs-count-pill' };
			if (countId) attrs.id = countId;
			children.push(E('span', attrs, [ String(count) ]));
		}
		return E('div', { 'class': 'hs-panel-head' }, children);
	},

	/* Create an inline bottom semantic note controller bound to a panel.
	 * Replaces ui.addNotification() for page-level feedback. */
	createNote: function(defaultText, defaultTone) {
		var el = E('div', {
			'class': 'hs-note' + (defaultTone ? (' hs-note-' + defaultTone) : ''),
			'style': defaultText ? '' : 'display:none;'
		}, defaultText ? [ defaultText ] : []);
		var timer = null;

		var applyState = function(text, tone, shake) {
			if (!text) {
				el.style.display = 'none';
				el.textContent = '';
				return;
			}
			el.style.display = '';
			el.className = 'hs-note' + (tone && tone !== 'warn' ? (' hs-note-' + tone) : '');
			el.textContent = text;
			if (shake) {
				el.classList.remove('hs-note-shake');
				void el.offsetWidth;
				el.classList.add('hs-note-shake');
			}
		};

		return {
			el: el,
			show: function(text, tone, autoRevertMs, shake) {
				if (timer) {
					clearTimeout(timer);
					timer = null;
				}
				applyState(text, tone, shake);
				if (autoRevertMs && autoRevertMs > 0) {
					timer = setTimeout(function() {
						timer = null;
						applyState(defaultText, defaultTone, false);
					}, autoRevertMs);
				}
			},
			error: function(text, shake) {
				this.show(text, 'err', 0, shake !== false);
			},
			clear: function() {
				if (timer) {
					clearTimeout(timer);
					timer = null;
				}
				applyState(defaultText, defaultTone, false);
			},
			setDefault: function(text, tone) {
				defaultText = text;
				defaultTone = tone;
				if (!timer)
					applyState(defaultText, defaultTone, false);
			}
		};
	},

	copyText: function(text, noteCtrl, successMsg, btn) {
		if (!text) return;
		var finish = function() {
			if (noteCtrl)
				noteCtrl.show(successMsg || _('Copied to clipboard.'), 'info', 4500);
			if (btn) {
				var oldText = btn.textContent;
				btn.textContent = _('Copied!');
				btn.disabled = true;
				setTimeout(function() {
					btn.textContent = oldText;
					btn.disabled = false;
				}, 1800);
			}
		};
		var fallback = function() {
			var ta = document.createElement('textarea');
			ta.value = text;
			ta.style.position = 'fixed';
			ta.style.opacity = '0';
			document.body.appendChild(ta);
			ta.focus();
			ta.select();
			try {
				document.execCommand('copy');
				finish();
			} catch (e) {}
			document.body.removeChild(ta);
		};
		if (navigator.clipboard && navigator.clipboard.writeText) {
			navigator.clipboard.writeText(text).then(finish, fallback);
		} else {
			fallback();
		}
	},

	/* Replace table body rows while preserving the header row and using a
	 * colspan muted row for empty data (never wipes headers). */
	setTableRows: function(tableEl, rows, colTitles, emptyText) {
		var existing = tableEl.querySelectorAll('tr:not(.table-titles):not(.cbi-section-table-titles)');
		for (var i = 0; i < existing.length; i++)
			existing[i].parentNode.removeChild(existing[i]);

		if (!rows || rows.length === 0) {
			tableEl.appendChild(E('tr', { 'class': 'tr hs-empty-row' }, [
				E('td', { 'class': 'td hs-muted', 'colspan': colTitles.length }, [
					emptyText || _('No data available.')
				])
			]));
			return;
		}

		rows.forEach(function(cells, idx) {
			var tds = cells.map(function(cell, cIdx) {
				var isObj = cell && cell.node === undefined && cell.el !== undefined;
				var content = isObj ? cell.el : cell;
				var extraClass = (isObj && cell.cls) ? (' ' + cell.cls) : '';
				var tdAttrs = {
					'class': 'td' + extraClass,
					'data-title': colTitles[cIdx] || ''
				};
				if (isObj && cell.style)
					tdAttrs.style = cell.style;
				return E('td', tdAttrs, Array.isArray(content) ? content : [ content ]);
			});
			tableEl.appendChild(E('tr', {
				'class': 'tr cbi-rowstyle-' + ((idx % 2) + 1)
			}, tds));
		});
	},

	formatStorageSummary: function(st) {
		var info = st || {};
		var mediaMap = {
			'flash': _('Embedded Flash'),
			'sd': _('SD / TF Card'),
			'emmc': _('Built-in eMMC'),
			'usb': _('USB Storage'),
			'disk': _('Disk / SSD'),
			'ram': _('RAM (tmpfs)')
		};
		var mediaLabel = mediaMap[info.media] || _('Unknown Storage');
		if (info.fstype)
			mediaLabel += ' (' + String(info.fstype).toUpperCase() + ')';

		var isRam = (info.active_mode === 'ram' || info.effective_mode === 'ram');
		return {
			mediaLabel: mediaLabel,
			isRam: isRam,
			modeLabel: isRam ? _('RAM Protection') : _('Direct Disk I/O'),
			modeTone: isRam ? 'info' : 'ok',
			runtimePath: info.runtime_path || info.persist_path || '/etc/headscale/db.sqlite',
			persistPath: info.persist_path || '/etc/headscale/db.sqlite'
		};
	}
});
