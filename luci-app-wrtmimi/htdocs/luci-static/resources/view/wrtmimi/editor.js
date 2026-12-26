'use strict';
'require view';
'require rpc';

var callListEditFiles = rpc.declare({ object: 'luci.wrtmimi', method: 'list_edit_files' });
var callReadEditFile = rpc.declare({ object: 'luci.wrtmimi', method: 'read_edit_file', params: ['key'] });
var callWriteEditFile = rpc.declare({ object: 'luci.wrtmimi', method: 'write_edit_file', params: ['key', 'content'] });

/* Keep in step with CSS_VERSION in overview.js, profiles.js and log.js. */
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

function formatSize(bytes) {
	var size = Number(bytes);
	if (!isFinite(size) || size <= 0) return '-';
	if (size >= 1024 * 1024) return (size / (1024 * 1024)).toFixed(2) + ' MB';
	if (size >= 1024) return (size / 1024).toFixed(1) + ' KB';
	return Math.round(size) + ' B';
}

/* The backend reports fixed English wording for the checks it runs before
 * writing a file, and mihomo itself appends the detail after the colon. Map
 * the known phrases so a save error reads in the page language instead of
 * switching to English mid-sentence; unknown text (core messages) is shown
 * as is. */
function localizeError(msg) {
	msg = String(msg || '');
	if (msg === 'Invalid file key') return _('Invalid file key');
	if (msg === 'File not found') return _('File not found');
	if (msg === 'Invalid content') return _('Invalid content');
	if (msg === 'YAML root must be a mapping') return _('YAML root must be a mapping');
	if (msg === 'mihomo config test failed') return _('mihomo config test failed');
	var m = /^Invalid YAML syntax: ([\s\S]*)$/.exec(msg);
	if (m) return _('Invalid YAML syntax: %s').format(m[1]);
	m = /^Saved, but active validation failed: ([\s\S]*)$/.exec(msg);
	if (m) return _('Saved, but active validation failed: %s').format(m[1]);
	return msg;
}

/* ---------- YAML syntax highlighting ---------- */

function escapeHtml(s) {
	return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function span(cls, text) {
	return '<span class="syn-' + cls + '">' + escapeHtml(text) + '</span>';
}

/* Highlight one line the cheap way: the first `:` outside quotes and outside a
 * trailing comment separates a mapping key from its value. Plain strings stay
 * the base colour, so `- item` bullets and block scalars just tint the dash. */
function highlightValue(v) {
	var out = '';
	var i = 0, n = v.length;

	while (i < n) {
		var ch = v.charAt(i);

		if (ch === '#' && (i === 0 || v.charAt(i - 1) === ' ' || v.charAt(i - 1) === '\t')) {
			out += span('comment', v.slice(i));
			break;
		}

		if (ch === ' ' || ch === '\t') {
			out += ch;
			i++;
			continue;
		}

		if (ch === ':' || ch === ',' || ch === '[' || ch === ']' || ch === '{' || ch === '}') {
			out += span('punct', ch);
			i++;
			continue;
		}

		if (ch === '&' || ch === '*') {
			/* Anchor / alias token: &name, *name */
			var m = /^[&*][A-Za-z0-9_.-]+/.exec(v.slice(i));
			if (m) { out += span('anchor', m[0]); i += m[0].length; continue; }
		}

		if (ch === '!') {
			var tag = /^![A-Za-z0-9_!\/.-]*/.exec(v.slice(i));
			out += span('meta', tag[0]);
			i += tag[0].length;
			continue;
		}

		if (ch === '\'' || ch === '"') {
			var j = i + 1;
			while (j < n) {
				if (ch === '"' && v.charAt(j) === '\\') { j += 2; continue; }
				if (v.charAt(j) === ch) {
					if (ch === '\'' && v.charAt(j + 1) === '\'') { j += 2; continue; }
					j++;
					break;
				}
				j++;
			}
			out += span('str', v.slice(i, Math.min(j, n)));
			i = j;
			continue;
		}

		/* Words and numbers: consume until a space or structural character.
		 * `:` is a stop character too: a bare word starting with it (e.g. the
		 * second colon of a URL) would otherwise consume nothing and stall. */
		var k = i;
		while (k < n && !/[\s\[\]{},:]/.test(v.charAt(k))) k++;
		var word = v.slice(i, k);

		if (/^[-+]?(\d[\d_]*)(\.\d+)?([eE][-+]?\d+)?$/.test(word) || /^0x[0-9a-fA-F]+$/.test(word)) {
			out += span('num', word);
		} else if (/^(true|false|yes|no|on|off|null|~)$/i.test(word)) {
			out += span('bool', word);
		} else if (word === '-' || word === '?') {
			out += span('punct', word);
		} else {
			out += escapeHtml(word);
		}
		i = k;
	}

	return out;
}

function highlightLine(line) {
	var m = /^([ \t]*)(.*)$/.exec(line);
	var lead = m[1], body = m[2];

	if (!body) return escapeHtml(lead);
	if (/^#/.test(body)) return escapeHtml(lead) + span('comment', body);

	/* Document markers --- and ... */
	if (/^(---|\.\.\.)(\s|$)/.test(body)) {
		var dm = /^(---|\.\.\.)(.*)$/.exec(body);
		return escapeHtml(lead) + span('meta', dm[1]) + highlightValue(dm[2]);
	}

	/* Sequence entry: "- " or bare "-" */
	var dash = /^(-)([ \t]+)(.*)$/.exec(body);
	if (dash) {
		var head = escapeHtml(lead) + span('punct', '-') + dash[2];
		var rest = dash[3];
		if (!rest) return head;
		if (/^#/.test(rest)) return head + span('comment', rest);
		/* "- key: value" keeps the mapping shape after the dash. */
		return head + highlightMapping(rest);
	}
	if (body === '-') return escapeHtml(lead) + span('punct', '-');

	return escapeHtml(lead) + highlightMapping(body);
}

/* A mapping line "key: value", quoted key or plain key; anything that is not
 * a mapping (scalar, flow sequence, block scalar) falls back to value tint. */
function highlightMapping(body) {
	var key = '', i = 0, n = body.length;

	if (body.charAt(0) === '\'' || body.charAt(0) === '"') {
		var q = body.charAt(0);
		var j = 1;
		while (j < n) {
			if (q === '"' && body.charAt(j) === '\\') { j += 2; continue; }
			if (body.charAt(j) === q) {
				if (q === '\'' && body.charAt(j + 1) === '\'') { j += 2; continue; }
				break;
			}
			j++;
		}
		key = body.slice(0, Math.min(j + 1, n));
		i = j + 1;
		if (body.charAt(i) !== ':') return highlightValue(body);
	} else {
		/* Plain key stops at the first ": " or trailing ":" or " #". */
		var colon = -1;
		for (var c = 0; c < n; c++) {
			var ch = body.charAt(c);
			if (ch === ':' && (c + 1 === n || body.charAt(c + 1) === ' ' || body.charAt(c + 1) === '\t')) { colon = c; break; }
			if ((ch === ' ' || ch === '\t') && body.charAt(c + 1) === '#') break;
		}
		if (colon <= 0) return highlightValue(body);
		key = body.slice(0, colon);
		i = colon;
		/* A key must not start with a flow bracket: that is a sequence. */
		if (/^[\[{]/.test(key)) return highlightValue(body);
	}

	var out = span('key', key) + span('punct', ':');
	var sep = '';
	var restStart = i + 1;
	while (restStart < n && (body.charAt(restStart) === ' ' || body.charAt(restStart) === '\t')) {
		sep += body.charAt(restStart);
		restStart++;
	}
	out += sep;
	if (restStart >= n) return out;
	out += highlightValue(body.slice(restStart));
	return out;
}

function highlightYaml(text) {
	/* Split on \r\n, \n and keep line boundaries stable; trailing newline
	 * gets one extra blank line so the highlight layer is the same height
	 * as the textarea. */
	var src = String(text || '');
	var lines = src.split(/\r?\n/);
	var html = [];

	for (var i = 0; i < lines.length; i++)
		html.push(highlightLine(lines[i]));

	/* Block scalars (| and >) only need their header line tinted; the body is
	 * left as plain text, which is what YAML itself does too. */
	return html.join('\n');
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
		this.highlightEl.innerHTML = highlightYaml(this.textareaEl.value) + '\n';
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

		var kind;
		if (entry.kind === 'profile') kind = entry.type === 'subscription' ? _('Subscription') : _('Local');
		else if (entry.kind === 'rule') kind = _('Rule Provider');
		else kind = _('Proxy Provider');

		var parts = [kind, entry.kind === 'profile' ? entry.name + '.yaml' : entry.name];
		parts.push(formatSize(overrideSize != null ? overrideSize : entry.size));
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
			'id': 'wrtmimi-editor-file',
			'class': 'cbi-input-select wrtmimi-editor-select',
			'change': function(ev) { self.handleSelect(ev); }
		});

		if (!files.length) {
			select.appendChild(E('option', { 'value': '' }, _('No editable files')));
			select.disabled = true;
			return select;
		}

		var groups = [
			{ kind: 'profile', label: _('Profiles') },
			{ kind: 'rule', label: _('Rule Providers') },
			{ kind: 'provider', label: _('Proxy Providers') }
		];

		groups.forEach(function(g) {
			var items = files.filter(function(f) { return f.kind === g.kind; });
			if (!items.length) return;
			var group = E('optgroup', { 'label': g.label });
			items.forEach(function(f) {
				var text;
				if (f.kind === 'profile') {
					text = f.label || f.name;
					if (f.type === 'subscription') text += ' (' + _('Subscription') + ')';
					if (f.active) text += ' · ' + _('Active');
				} else {
					text = f.name;
				}
				group.appendChild(E('option', { 'value': f.key }, text));
			});
			select.appendChild(group);
		});

		return select;
	},

	render: function(data) {
		var self = this;
		loadStylesheet();
		this.files = (data && data.files) || [];

		this.statusEl = E('div', { 'class': 'alert-message', 'hidden': true });
		this.metaTextEl = E('span', { 'class': 'wrtmimi-editor-meta-text' });
		this.dirtyEl = E('span', { 'class': 'wrtmimi-editor-dirty', 'hidden': true }, _('Unsaved'));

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
			'id': 'wrtmimi-editor-text',
			'class': 'cbi-input-textarea wrtmimi-editor-text',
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
			'class': 'wrtmimi-editor-highlight',
			'aria-hidden': 'true'
		});

		var page = E('div', { 'class': 'cbi-map wrtmimi-editor-page', 'data-wrtmimi-scheme': themeScheme() }, [
			E('div', { 'class': 'wrtmimi-page-head' }, [
				E('div', { 'class': 'wrtmimi-toolbar' }, [
					this.selectEl,
					this.reloadBtn,
					this.saveBtn
				])
			]),
			this.statusEl,
			E('div', { 'class': 'cbi-section wrtmimi-editor-shell' }, [
				E('div', { 'class': 'wrtmimi-editor-meta' }, [ this.metaTextEl, this.dirtyEl ]),
				E('div', { 'class': 'wrtmimi-editor-box' }, [ this.highlightEl, this.textareaEl ])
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
