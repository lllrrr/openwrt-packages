'use strict';
'require view';
'require rpc';
'require poll';

var callGetLogs = rpc.declare({ object: 'luci.wrtbox', method: 'get_logs', params: ['type'] });
var callClearLogs = rpc.declare({ object: 'luci.wrtbox', method: 'clear_logs', params: ['type'] });

return view.extend({
	currentType: 'service',
	logBoxEl: null,

	load: function() { return callGetLogs(this.currentType); },

	refreshLogs: function() {
		var self = this;
		if (!this.logBoxEl) return Promise.resolve();
		return callGetLogs(this.currentType).then(function(res) {
			var txt = (res && res.content) ? res.content : _('No log entries available.');
			self.logBoxEl.textContent = txt;
			self.logBoxEl.scrollTop = self.logBoxEl.scrollHeight;
		});
	},

	render: function(initial) {
		var self = this;
		this.logBoxEl = E('pre', { 'id': 'wrtbox-log-viewer', 'class': 'wrtbox-log-viewer' },
			(initial && initial.content) ? initial.content : _('No log entries available.'));

		var clearBtn = E('button', {
			'type': 'button', 'class': 'cbi-button cbi-button-negative', 'style': 'display:none',
			'click': function() { callClearLogs('tasks').then(function() { self.refreshLogs(); }); }
		}, _('Clear'));

		var typeSelect = E('select', { 'class': 'cbi-input-select', 'change': function(ev) {
			self.currentType = ev.target.value;
			clearBtn.style.display = self.currentType === 'tasks' ? '' : 'none';
			self.refreshLogs();
		} }, [E('option', { 'value': 'service' }, _('Core Log')), E('option', { 'value': 'tasks' }, _('Plugin Log'))]);

		poll.add(function() { return self.refreshLogs(); }, 4);

		var style = E('style', {}, [
			'.wrtbox-log-page{margin:0}',
			'.wrtbox-log-page .wrtbox-log-card{margin:0;border-radius:var(--wb-radius);border:1px solid var(--wb-border);overflow:hidden;background:var(--wb-surface);box-shadow:var(--wb-shadow)}',
			'.wrtbox-log-page .wrtbox-log-toolbar{display:flex;align-items:center;gap:10px;min-height:72px;padding:16px 20px;border-bottom:1px solid var(--wb-border);background:var(--wb-surface-soft);color:var(--wb-foreground)}',
			'.wrtbox-log-page .cbi-input-select{min-width:180px;height:38px;margin:0}',
			'.wrtbox-log-page .cbi-button{margin:0}',
			'.wrtbox-log-page .wrtbox-log-viewer{display:block;width:100%;height:480px;box-sizing:border-box;margin:0;padding:18px 20px;overflow:auto;border:0;border-radius:0;background:var(--wb-surface-inset);color:var(--wb-foreground);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;line-height:1.65;white-space:pre-wrap;word-break:break-all}',
			'@media(max-width:680px){.wrtbox-log-page .wrtbox-log-toolbar{flex-wrap:wrap;padding:14px 16px}.wrtbox-log-page .cbi-input-select{width:100%}.wrtbox-log-page .wrtbox-log-viewer{height:420px;padding:14px 16px}}'
		].join('\n'));

		return E('div', { 'class': 'wrtbox-log-page' }, [style,
			E('link', { 'rel': 'stylesheet', 'href': L.resource('view/wrtbox/common.css') }),
			E('h2', { 'class': 'page-title-bar' }, _('Logs')),
			E('div', { 'class': 'wrtbox-log-card' }, [
				E('div', { 'class': 'wrtbox-log-toolbar' }, [typeSelect,
					E('button', { 'type': 'button', 'class': 'cbi-button cbi-button-action', 'click': function() { self.refreshLogs(); } }, _('Refresh')), clearBtn]),
				this.logBoxEl
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
