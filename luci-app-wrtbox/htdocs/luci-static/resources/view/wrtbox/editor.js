'use strict';
'require view';
'require rpc';

var callListEditFiles = rpc.declare({ object: 'luci.wrtbox', method: 'list_edit_files' });
var callReadEditFile = rpc.declare({ object: 'luci.wrtbox', method: 'read_edit_file', params: ['key'] });
var callWriteEditFile = rpc.declare({ object: 'luci.wrtbox', method: 'write_edit_file', params: ['key', 'content'] });

/* Keep in step with CSS_VERSION in overview.js, profiles.js, log.js and about.js. */
var CSS_VERSION = '27';

function loadStylesheet() {
	if (document.getElementById('wrtbox-theme-style')) return;
	var link = document.createElement('link');
	link.id = 'wrtbox-theme-style';
	link.rel = 'stylesheet';
	link.href = '/luci-static/resources/wrtbox.css?v=' + CSS_VERSION;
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

function formatSize(bytes) {
	var size = Number(bytes);
	if (!isFinite(size) || size <= 0) return '-';
	if (size >= 1024 * 1024) return (size / (1024 * 1024)).toFixed(2) + ' MB';
	if (size >= 1024) return (size / 1024).toFixed(1) + ' KB';
	return Math.round(size) + ' B';
}

/* The backend reports fixed English wording for the checks it runs before
 * writing a file, and sing-box itself appends the detail after the colon. Map
 * the known phrases so a save error reads in the page language instead of
 * switching to English mid-sentence; unknown text (core messages) is shown
 * as is. */
function localizeError(msg) {
	msg = String(msg || '');
	if (msg === 'Invalid file key') return _('Invalid file key');
	if (msg === 'File not found') return _('File not found');
	if (msg === 'Invalid content') return _('Invalid content');
	if (msg === 'JSON root must be an object') return _('JSON root must be an object');
	if (msg === 'sing-box config test failed') return _('sing-box config test failed');
	var m = /^Invalid JSON syntax: ([\s\S]*)$/.exec(msg);
	if (m) return _('Invalid JSON syntax: %s').format(m[1]);
	m = /^Saved, but active validation failed: ([\s\S]*)$/.exec(msg);
	if (m) return _('Saved, but active validation failed: %s').format(m[1]);
	return msg;
}

/* ---------- JSON syntax highlighting ---------- */

function escapeHtml(s) {
	return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function span(cls, text) {
	return '<span class="syn-' + cls + '">' + escapeHtml(text) + '</span>';
}

/* Walk the text once: strings become keys when a colon follows them, numbers
 * and true/false/null get their own tint, and // or /* comments (which
 * sing-box tolerates and subscriptions often carry) are dimmed. Everything
 * else (brackets, commas, whitespace) keeps the base colour. */
function highlightJson(src) {
	src = String(src || '');
	var out = [];
	var i = 0, n = src.length;

	while (i < n) {
		var ch = src.charAt(i);

		if (/\s/.test(ch)) {
			out.push(escapeHtml(ch));
			i++;
			continue;
		}

		if (ch === '/' && src.charAt(i + 1) === '/') {
			var lc = src.indexOf('\n', i);
			if (lc < 0) lc = n;
			out.push(span('comment', src.slice(i, lc)));
			i = lc;
			continue;
		}

		if (ch === '/' && src.charAt(i + 1) === '*') {
			var bc = src.indexOf('*/', i + 2);
			bc = bc < 0 ? n : bc + 2;
			out.push(span('comment', src.slice(i, bc)));
			i = bc;
			continue;
		}

		if (ch === '"') {
			var j = i + 1;
			while (j < n) {
				if (src.charAt(j) === '\\') { j += 2; continue; }
				if (src.charAt(j) === '"') { j++; break; }
				j++;
			}
			var end = Math.min(j, n);
			var raw = src.slice(i, end);
			var k = end;
			while (k < n && /\s/.test(src.charAt(k))) k++;
			out.push(span(k < n && src.charAt(k) === ':' ? 'key' : 'str', raw));
			i = end;
			continue;
		}

		if (ch === '-' || (ch >= '0' && ch <= '9')) {
			var num = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(src.slice(i));
			if (num) {
				out.push(span('num', num[0]));
				i += num[0].length;
				continue;
			}
		}

		if (ch === 't' || ch === 'f' || ch === 'n') {
			var lit = /^(?:true|false|null)/.exec(src.slice(i));
			if (lit) {
				out.push(span('bool', lit[0]));
				i += lit[0].length;
				continue;
			}
		}

		if ('{}[],:'.indexOf(ch) >= 0) {
			out.push(span('punct', ch));
			i++;
			continue;
		}

		out.push(escapeHtml(ch));
		i++;
	}

	return out.join('');
}

return view.extend({
	files: [],
	currentKey: '',
	original: '',
	loadSeq: 0,
	statusEl: null,
	metaTextEl: null,
	dirtyEl: null,
	textareaEl: null,
	highlightEl: null,
	selectEl: null,
	saveBtn: null,
	reloadBtn: null,

	load: function() { return callListEditFiles(); },

	updateHighlight: function() {
		if (!this.highlightEl || !this.textareaEl) return;
		this.highlightEl.innerHTML = highlightJson(this.textareaEl.value) + '\n';
		this.syncScroll();
	},

	syncScroll: function() {
		if (!this.highlightEl || !this.textareaEl) return;
		this.highlightEl.scrollTop = this.textareaEl.scrollTop;
		this.highlightEl.scrollLeft = this.textareaEl.scrollLeft;
	},

	findEntry: function(key) {
		for (var i = 0; i < this.files.length; i++)
			if (this.files[i].key === key) return this.files[i];
		return null;
	},

	isDirty: function() {
		return !!this.currentKey && !!this.textareaEl && this.textareaEl.value !== this.original;
	},

	setStatus: function(text, isError) {
		if (!this.statusEl) return;
		this.statusEl.hidden = !text;
		this.statusEl.classList.toggle('error', !!isError);
		this.statusEl.textContent = text || '';
	},

	updateDirty: function() {
		var dirty = this.isDirty();
		if (this.dirtyEl) this.dirtyEl.hidden = !dirty;
		if (this.saveBtn) this.saveBtn.disabled = !dirty;
	},

	updateMeta: function(overrideSize) {
		var entry = this.findEntry(this.currentKey);
		if (!entry) {
			this.metaTextEl.textContent = '';
			return;
		}

		var kind = entry.type === 'subscription' ? _('Subscription') : _('Local');
		var parts = [kind, entry.name + '.json', formatSize(overrideSize != null ? overrideSize : entry.size)];
		if (entry.updated_at) parts.push(String(entry.updated_at).replace('T', ' '));
		if (entry.active) parts.push(_('Active'));
		this.metaTextEl.textContent = parts.join(' · ');
	},

	openFile: function(key) {
		var self = this;
		this.setStatus('');
		this.currentKey = key;
		this.saveBtn.disabled = true;

		if (!key) {
			this.original = '';
			this.textareaEl.value = '';
			this.textareaEl.disabled = true;
			this.reloadBtn.disabled = true;
			this.metaTextEl.textContent = '';
			this.updateHighlight();
			this.updateDirty();
			return Promise.resolve();
		}

		var seq = ++this.loadSeq;
		return callReadEditFile(key).then(function(res) {
			/* A fast second click must not let the slower first reply win. */
			if (seq !== self.loadSeq) return;
			if (!res || !res.ok) {
				self.original = '';
				self.textareaEl.value = '';
				self.updateHighlight();
				self.updateDirty();
				self.setStatus(_('Failed to load: %s').format(localizeError((res && res.error) || _('unknown'))), true);
				return;
			}
			self.original = res.content || '';
			self.textareaEl.disabled = false;
			self.textareaEl.value = self.original;
			self.highlightEl.scrollTop = 0;
			self.highlightEl.scrollLeft = 0;
			self.updateHighlight();
			self.reloadBtn.disabled = false;
			self.updateMeta(res.size);
			self.updateDirty();
		}).catch(function(err) {
			if (seq !== self.loadSeq) return;
			self.setStatus(_('Failed to load: %s').format(err.message || String(err)), true);
		});
	},

	handleSelect: function(ev) {
		var self = this;
		var key = ev.target.value;
		if (key === this.currentKey) return;

		if (this.isDirty() && !window.confirm(_('Unsaved changes will be lost if you switch files. Continue?'))) {
			ev.target.value = this.currentKey;
			return;
		}
		this.openFile(key);
	},

	handleReload: function() {
		if (!this.currentKey) return;
		if (this.isDirty() && !window.confirm(_('Reload the file from disk and discard your changes?'))) return;
		this.openFile(this.currentKey);
	},

	saveCurrent: function() {
		var self = this;
		if (!this.currentKey || !this.isDirty()) return Promise.resolve();

		var content = this.textareaEl.value;
		this.saveBtn.disabled = true;
		this.setStatus(_('Saving...'), false);

		return callWriteEditFile(this.currentKey, content).then(function(res) {
			if (!res || !res.ok) {
				self.updateDirty();
				self.setStatus(_('Save failed: %s').format(localizeError((res && res.error) || _('unknown'))), true);
				return;
			}
			self.original = content;
			self.updateHighlight();
			self.updateDirty();
			self.setStatus(res.reloaded ? _('Saved, service reloaded.') : _('Saved.'), false);
			self.updateMeta(res.size);
			/* The updated_at stamp lives in UCI, so refresh the list entry. */
			return callListEditFiles().then(function(list) {
				if (list && list.files) {
					self.files = list.files;
					self.updateMeta(res.size);
				}
			}).catch(function() {});
		}).catch(function(err) {
			self.updateDirty();
			self.setStatus(_('Save failed: %s').format(err.message || String(err)), true);
		});
	},

	handleTextareaKeydown: function(ev) {
		if ((ev.ctrlKey || ev.metaKey) && (ev.key === 's' || ev.key === 'S')) {
			ev.preventDefault();
			this.saveCurrent();
			return;
		}
		/* Tab indents two spaces instead of leaving the editor. */
		if (ev.key === 'Tab' && !ev.shiftKey && !ev.ctrlKey && !ev.altKey && !ev.metaKey) {
			ev.preventDefault();
			var el = ev.target;
			var start = el.selectionStart || 0;
			var end = el.selectionEnd || 0;
			el.value = el.value.substring(0, start) + '  ' + el.value.substring(end);
			el.selectionStart = el.selectionEnd = start + 2;
			this.updateHighlight();
			this.updateDirty();
		}
	},

	buildSelect: function(files) {
		var self = this;
		var select = E('select', {
			'id': 'wrtbox-editor-file',
			'class': 'cbi-input-select wrtbox-editor-select',
			'change': function(ev) { self.handleSelect(ev); }
		});

		if (!files.length) {
			select.appendChild(E('option', { 'value': '' }, _('No editable files')));
			select.disabled = true;
			return select;
		}

		var group = E('optgroup', { 'label': _('Profiles') });
		files.forEach(function(f) {
			var text = f.label || f.name;
			if (f.type === 'subscription') text += ' (' + _('Subscription') + ')';
			if (f.active) text += ' · ' + _('Active');
			group.appendChild(E('option', { 'value': f.key }, text));
		});
		select.appendChild(group);

		return select;
	},

	render: function(data) {
		var self = this;
		loadStylesheet();
		this.files = (data && data.files) || [];

		this.statusEl = E('div', { 'class': 'alert-message', 'hidden': true });
		this.metaTextEl = E('span', { 'class': 'wrtbox-editor-meta-text' });
		this.dirtyEl = E('span', { 'class': 'wrtbox-editor-dirty', 'hidden': true }, _('Unsaved'));

		this.selectEl = this.buildSelect(this.files);

		this.reloadBtn = E('button', {
			'type': 'button', 'class': 'cbi-button', 'disabled': '',
			'click': function() { self.handleReload(); }
		}, _('Reload'));

		this.saveBtn = E('button', {
			'type': 'button', 'class': 'cbi-button cbi-button-positive', 'disabled': '',
			'click': function() { self.saveCurrent(); }
		}, _('Save'));

		this.textareaEl = E('textarea', {
			'id': 'wrtbox-editor-text',
			'class': 'cbi-input-textarea wrtbox-editor-text',
			'spellcheck': 'false',
			'autocapitalize': 'off',
			'autocomplete': 'off',
			'wrap': 'off',
			'rows': '28',
			'disabled': '',
			'placeholder': _('No editable files yet. Add a profile on the Subscriptions page first.'),
			'input': function() { self.updateHighlight(); self.updateDirty(); },
			'scroll': function() { self.syncScroll(); },
			'keydown': function(ev) { self.handleTextareaKeydown(ev); }
		});

		this.highlightEl = E('pre', {
			'class': 'wrtbox-editor-highlight',
			'aria-hidden': 'true'
		});

		var page = E('div', { 'class': 'cbi-map wrtbox-editor-page', 'data-wrtbox-scheme': themeScheme() }, [
			E('div', { 'class': 'wrtbox-page-head' }, [
				E('div', { 'class': 'wrtbox-toolbar' }, [
					this.selectEl,
					this.reloadBtn,
					this.saveBtn
				])
			]),
			this.statusEl,
			E('div', { 'class': 'cbi-section wrtbox-editor-shell' }, [
				E('div', { 'class': 'wrtbox-editor-meta' }, [ this.metaTextEl, this.dirtyEl ]),
				E('div', { 'class': 'wrtbox-editor-box' }, [ this.highlightEl, this.textareaEl ])
			])
		]);

		if (this.files.length) {
			this.selectEl.value = this.files[0].key;
			this.openFile(this.files[0].key);
		}

		return page;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
