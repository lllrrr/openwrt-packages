'use strict';
'require view';
'require dom';
'require poll';
'require ui';
'require mosdns.common as mc';

/*
 * Tab 4 - custom rule lists + logs
 *   custom-allow / custom-block / custom-direct / custom-remote editor
 *   with per-line validation, save & restart, backup restore;
 *   /tmp/mosdns.log and /tmp/mosdns_update.log viewer with level / keyword filter.
 */

const LEVELS = [ 'debug', 'info', 'warn', 'error', 'fatal', 'panic', 'dpanic' ];

return view.extend({
	cur: 'custom-allow',
	files: {},
	logSrc: 'mosdns',
	logLines: 500,
	logLevel: 'ALL',
	logQuery: '',
	autoRefresh: false,

	load: function() {
		return Promise.all([ mc.getFile(this.cur), mc.getLog(this.logSrc, this.logLines, this.logLevel, '') ]);
	},

	render: function(data) {
		this.nodes = {
			alert: E('div'),
			fileDesc: E('p', { 'class': 'mdns-group-desc' }),
			gutter: E('div', { 'class': 'mdns-gutter', 'aria-hidden': 'true' }),
			textarea: E('textarea', { 'class': 'mdns-textarea', 'spellcheck': 'false', 'autocomplete': 'off', 'wrap': 'off' }),
			foot: E('div', { 'class': 'mdns-editor-foot' }),
			issues: E('ul', { 'class': 'mdns-issues' }),
			fileBar: E('div', { 'class': 'mdns-row', 'style': 'margin-top:12px' }),
			logMeta: E('span', { 'class': 'mdns-card-note' }),
			log: E('div', { 'class': 'mdns-log', 'tabindex': '0' })
		};

		const ta = this.nodes.textarea;
		let timer = null;
		ta.addEventListener('input', L.bind(function() {
			window.clearTimeout(timer);
			timer = window.setTimeout(L.bind(this.validate, this), 120);
		}, this));
		ta.addEventListener('scroll', L.bind(function() { this.nodes.gutter.scrollTop = ta.scrollTop; }, this));
		ta.addEventListener('keydown', function(ev) {
			if ((ev.ctrlKey || ev.metaKey) && ev.key === 's') ev.preventDefault();
		});

		this.fileSeg = mc.segmented(mc.RULE_FILES.map(function(f) {
			return { value: f.name, label: f.title, title: f.name + '.txt' };
		}), this.cur, L.bind(this.switchFile, this));

		const ruleCard = E('div', { 'class': 'mdns-card' }, [
			E('div', { 'class': 'mdns-card-h' }, [
				E('h3', { 'class': 'mdns-card-title' }, _('自定义规则')),
				E('span', { 'class': 'mdns-card-note' }, 'rules/'),
				E('span', { 'class': 'mdns-spacer' }),
				this.fileSeg
			]),
			this.nodes.fileDesc,
			E('div', { 'class': 'mdns-editor' }, [ this.nodes.gutter, ta ]),
			this.nodes.foot,
			this.nodes.issues,
			this.nodes.fileBar
		]);

		/* ---- log card */
		const q = E('input', { 'type': 'search', 'class': 'cbi-input-text mdns-search', 'placeholder': _('关键字过滤（如域名、upstream）…') });
		let qt = null;
		q.addEventListener('input', L.bind(function() {
			window.clearTimeout(qt);
			qt = window.setTimeout(L.bind(function() { this.logQuery = q.value.trim(); this.refreshLog(); }, this), 350);
		}, this));

		const lines = E('select', { 'class': 'cbi-input-select', 'style': 'width:auto' }, [ 200, 500, 1000, 2000 ].map(L.bind(function(n) {
			return E('option', { 'value': n, 'selected': n === this.logLines ? '' : null }, n + _(' 行'));
		}, this)));
		lines.addEventListener('change', L.bind(function() { this.logLines = +lines.value; this.refreshLog(); }, this));

		const auto = E('input', { 'type': 'checkbox' });
		this.pollFn = L.bind(function() { return mc.hidden() ? Promise.resolve() : this.refreshLog(true); }, this);
		auto.addEventListener('change', L.bind(function() {
			this.autoRefresh = auto.checked;
			if (auto.checked) poll.add(this.pollFn, mc.lowPower() ? 15 : 5);
			else poll.remove(this.pollFn);
		}, this));

		const logCard = E('div', { 'class': 'mdns-card' }, [
			E('div', { 'class': 'mdns-card-h' }, [
				E('h3', { 'class': 'mdns-card-title' }, _('运行日志')),
				this.nodes.logMeta,
				E('span', { 'class': 'mdns-spacer' }),
				mc.segmented([
					{ value: 'mosdns', label: 'mosdns.log', title: '/tmp/mosdns.log' },
					{ value: 'update', label: 'mosdns_update.log', title: '/tmp/mosdns_update.log' }
				], this.logSrc, L.bind(function(v) { this.logSrc = v; this.refreshLog(); }, this))
			]),
			E('div', { 'class': 'mdns-toolbar' }, [
				q,
				mc.segmented([
					{ value: 'ALL', label: _('全部') },
					{ value: 'DEBUG', label: 'DEBUG' },
					{ value: 'INFO', label: 'INFO' },
					{ value: 'WARN', label: 'WARN' },
					{ value: 'ERROR', label: 'ERROR' }
				], this.logLevel, L.bind(function(v) { this.logLevel = v; this.refreshLog(); }, this)),
				lines,
				E('span', { 'class': 'mdns-spacer' }),
				E('label', { 'class': 'mdns-inline-check' }, [ auto, _('自动刷新') ]),
				E('button', { 'class': 'btn cbi-button', 'click': ui.createHandlerFn(this, function() { return this.refreshLog(); }) }, _('刷新')),
				E('button', { 'class': 'btn cbi-button', 'click': L.bind(function() { this.nodes.log.scrollTop = this.nodes.log.scrollHeight; }, this) }, _('到底部'))
			]),
			this.nodes.log
		]);

		const root = mc.page(_('自定义规则与日志'),
			_('编辑 4 个自定义域名列表（每行一条：full:精确 / domain:含子域 / keyword:关键字 / regexp:正则，无前缀等同 domain:，# 开头为注释），保存后自动校验、备份、重启并探活。下方查看内存盘中的 MosDNS 运行日志与规则更新日志。'),
			[ this.nodes.alert, ruleCard, logCard ]);

		this.applyFile(this.cur, data[0]);
		this.applyLog(data[1]);

		window.addEventListener('beforeunload', L.bind(function(ev) {
			if (this.isChanged()) { ev.preventDefault(); ev.returnValue = ''; }
		}, this));

		return root;
	},

	/* ------------------------------------------------------- rule files */

	info: function(name) {
		return mc.RULE_FILES.find(function(f) { return f.name === name; }) || {};
	},

	isChanged: function() {
		const f = this.files[this.cur];
		return !!f && f.ok && this.nodes.textarea.value !== (f.content || '');
	},

	applyFile: function(name, file) {
		this.cur = name;
		this.files[name] = file || { ok: false };
		const ta = this.nodes.textarea;
		if (!file || !file.ok) {
			ta.value = '';
			ta.disabled = true;
			dom.content(this.nodes.alert, E('div', { 'class': 'mdns-callout is-err' },
				_('读取 ') + name + '.txt ' + _('失败：') + ((file && file.error) || _('未知错误'))));
		}
		else {
			ta.disabled = false;
			ta.value = file.content || '';
			dom.content(this.nodes.alert, '');
		}
		ta.scrollTop = 0;
		this.fileSeg.querySelectorAll('.mdns-seg-btn').forEach(function(b) {
			b.classList.toggle('is-on', b.getAttribute('data-value') === name);
		});
		dom.content(this.nodes.fileDesc, [ E('code', {}, name + '.txt'), ' — ', this.info(name).desc || '' ]);
		this.validate();
	},

	switchFile: function(name) {
		if (name === this.cur)
			return;
		const go = L.bind(function() {
			const cached = this.files[name];
			if (cached && cached.ok && !cached.stale)
				return this.applyFile(name, cached);
			return mc.getFile(name).then(L.bind(function(f) { this.applyFile(name, f); }, this));
		}, this);
		if (!this.isChanged())
			return go();
		const prev = this.cur;
		mc.confirm(_('未保存的更改'), _('当前文件 ') + prev + '.txt ' + _('有未保存的修改，切换将丢弃这些修改。'), _('丢弃并切换'), 'cbi-button-reset')
			.then(L.bind(function(yes) {
				if (yes) return go();
				this.fileSeg.querySelectorAll('.mdns-seg-btn').forEach(function(b) {
					b.classList.toggle('is-on', b.getAttribute('data-value') === prev);
				});
			}, this));
	},

	validate: function() {
		const text = this.nodes.textarea.value;
		const lines = text.replace(/\r\n?/g, '\n').split('\n');
		if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
		const issues = [];
		let rules = 0, comments = 0;
		const seen = {};
		const marks = lines.map(function(l, i) {
			const t = l.trim();
			if (t === '') return '';
			if (t.charAt(0) === '#') { comments++; return ''; }
			rules++;
			let r = mc.checkRuleLine(l);
			if (!r) {
				const k = t.toLowerCase();
				if (seen[k]) r = { level: 'warn', msg: _('与第 ') + seen[k] + _(' 行重复') };
				else seen[k] = i + 1;
			}
			if (r) issues.push({ line: i + 1, text: t, level: r.level, msg: r.msg });
			return r ? r.level : '';
		});

		const frag = document.createDocumentFragment();
		marks.forEach(function(m, i) {
			frag.appendChild(E('div', { 'class': m ? 'is-' + m : null }, String(i + 1)));
		});
		if (!marks.length) frag.appendChild(E('div', {}, '1'));
		dom.content(this.nodes.gutter, frag);
		this.nodes.gutter.scrollTop = this.nodes.textarea.scrollTop;

		const nErr = issues.filter(function(x) { return x.level === 'err'; }).length;
		const f = this.files[this.cur] || {};
		dom.content(this.nodes.foot, [
			E('span', {}, _('规则 ') + rules),
			E('span', {}, _('注释 ') + comments),
			E('span', {}, _('总行数 ') + lines.length),
			nErr ? mc.badge(_('错误 ') + nErr, 'err') : (issues.length ? mc.badge(_('提示 ') + issues.length, 'warn') : mc.badge(_('校验通过'), 'ok')),
			f.mtime ? E('span', {}, _('修改于 ') + mc.fmtDateTime(f.mtime)) : '',
			f.size != null ? E('span', {}, mc.fmtBytes(f.size)) : ''
		]);

		dom.content(this.nodes.issues, issues.slice(0, 100).map(L.bind(function(x) {
			return E('li', { 'class': 'is-' + x.level }, [
				E('a', { 'click': L.bind(function() { this.gotoLine(x.line); }, this) }, 'L' + x.line),
				E('code', {}, x.text.length > 80 ? x.text.substring(0, 80) + '…' : x.text), ' — ', x.msg
			]);
		}, this)));

		this.issueErr = nErr;
		this.drawFileBar();
	},

	gotoLine: function(n) {
		const ta = this.nodes.textarea;
		const lines = ta.value.split('\n');
		let pos = 0;
		for (let i = 0; i < n - 1 && i < lines.length; i++) pos += lines[i].length + 1;
		ta.focus();
		ta.setSelectionRange(pos, pos + (lines[n - 1] || '').length);
		ta.scrollTop = Math.max(0, (n - 4) * 20);
	},

	drawFileBar: function() {
		const f = this.files[this.cur] || {};
		const changed = this.isChanged();
		dom.content(this.nodes.fileBar, [
			E('span', { 'class': 'mdns-note' }, changed ? _('有未保存的修改') : _('无未保存更改')),
			E('span', { 'class': 'mdns-spacer' }),
			f.has_backup ? E('button', { 'class': 'btn cbi-button cbi-button-reset', 'click': ui.createHandlerFn(this, 'handleRestore') }, _('恢复备份')) : '',
			E('button', { 'class': 'btn cbi-button cbi-button-reset', 'disabled': changed ? null : '', 'click': ui.createHandlerFn(this, 'handleRevert') }, _('放弃更改')),
			E('button', { 'class': 'btn cbi-button cbi-button-apply', 'disabled': (changed && !this.issueErr) ? null : '', 'click': ui.createHandlerFn(this, 'handleSaveRestart') }, _('保存并重启'))
		]);
	},

	reloadCurrent: function() {
		const name = this.cur;
		return mc.getFile(name).then(L.bind(function(f) { this.applyFile(name, f); }, this));
	},

	handleRevert: function() {
		const f = this.files[this.cur] || {};
		this.nodes.textarea.value = f.content || '';
		this.validate();
	},

	handleRestore: function() {
		const name = this.cur;
		return mc.confirm(_('恢复备份'), _('用 ') + name + '.txt.bak ' + _('覆盖当前文件并重启 MosDNS？'), _('恢复并重启'), 'cbi-button-negative')
			.then(L.bind(function(yes) {
				if (!yes) return;
				return mc.runApply(_('恢复 ') + name + '.txt', mc.restoreFile(name)).then(L.bind(this.reloadCurrent, this));
			}, this));
	},

	handleSaveRestart: function() {
		if (this.issueErr) {
			mc.notify(false, _('存在 ') + this.issueErr + _(' 处错误，请先修正'));
			return;
		}
		const name = this.cur;
		let content = this.nodes.textarea.value.replace(/\r\n?/g, '\n');
		if (content !== '' && !/\n$/.test(content)) content += '\n';
		return mc.runApply(_('保存 ') + name + '.txt ' + _('并重启 MosDNS'), mc.saveFile(name, content, (this.files[name] || {}).sha), {
			okText: name + '.txt ' + _('已保存，MosDNS 已重启生效')
		}).then(L.bind(function(res) {
			if (res && res.ok) return this.reloadCurrent();
		}, this));
	},

	/* -------------------------------------------------------------- log */

	refreshLog: function(silent) {
		return mc.getLog(this.logSrc, this.logLines, this.logLevel, this.logQuery).then(L.bind(function(r) {
			this.applyLog(r, silent);
		}, this));
	},

	parseLine: function(line) {
		const p = line.split('\t');
		let m;
		/* zap TSV: 2026-12-09T15:18:47.201Z \t WARN \t logger \t msg \t {json} */
		if (p.length >= 3 && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/.test(p[0]) && LEVELS.indexOf(p[1].toLowerCase()) >= 0) {
			const rest = p.slice(2);
			let json = '';
			if (rest.length > 1 && /^\s*[{\[]/.test(rest[rest.length - 1])) json = rest.pop();
			const src = rest.length > 1 ? rest.shift() : '';
			return { time: this.fmtIso(p[0]), lv: p[1].toLowerCase(), src: src, msg: rest.join('  '), json: json };
		}
		/* update script: "YYYY-MM-DD HH:MM:SS message" */
		if ((m = /^(\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d)\s+(.*)$/.exec(line)) != null) {
			const lv = /失败|错误|error|fail|fatal/i.test(m[2]) ? 'error' : /警告|warn|skip|跳过/i.test(m[2]) ? 'warn' : 'info';
			return { time: m[1].substring(5), lv: lv, src: '', msg: m[2], json: '' };
		}
		return { time: '', lv: 'none', src: '', msg: line, json: '' };
	},

	fmtIso: function(s) {
		const d = new Date(s);
		if (isNaN(d.getTime())) return s;
		const p = mc.pad2;
		return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
	},

	hl: function(text) {
		const q = this.logQuery;
		if (!q || !text) return text;
		const out = [];
		const lo = text.toLowerCase(), ql = q.toLowerCase();
		let i = 0, j;
		while ((j = lo.indexOf(ql, i)) >= 0 && out.length < 40) {
			if (j > i) out.push(text.substring(i, j));
			out.push(E('mark', {}, text.substring(j, j + q.length)));
			i = j + q.length;
		}
		out.push(text.substring(i));
		return out;
	},

	applyLog: function(r, silent) {
		const box = this.nodes.log;
		const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
		r = r || {};

		dom.content(this.nodes.logMeta, r.ok
			? (r.exists === false ? _('文件不存在') : [ mc.fmtBytes(r.size), ' · ', _('更新于 '), mc.fmtDateTime(r.mtime), ' · ', (r.lines || []).length + _(' 行') ])
			: '');

		if (!r.ok) {
			if (!silent)
				dom.content(box, E('div', { 'class': 'mdns-empty' }, _('读取日志失败：') + (r.error || '')));
			return;
		}
		const lines = r.lines || [];
		if (!lines.length) {
			dom.content(box, E('div', { 'class': 'mdns-empty' }, r.exists === false
				? (this.logSrc === 'update' ? _('尚无更新日志（等待定时任务触发，或在概览页点击「立即更新规则」）') : _('日志文件不存在'))
				: _('没有匹配的日志行')));
			return;
		}

		const want = this.logLevel.toLowerCase();
		const frag = document.createDocumentFragment();
		lines.forEach(L.bind(function(line) {
			const e = this.parseLine(line);
			if (want !== 'all' && e.lv !== 'none' && e.lv !== want && !(want === 'error' && /fatal|panic/.test(e.lv)))
				return;
			frag.appendChild(E('div', { 'class': 'mdns-log-line lv-' + e.lv }, e.lv === 'none'
				? [ E('span', { 'class': 'mdns-log-time' }, ''), E('span', { 'class': 'mdns-log-msg' }, this.hl(e.msg)) ]
				: [
					E('span', { 'class': 'mdns-log-time' }, e.time),
					E('span', { 'class': 'mdns-log-lv' }, e.lv.toUpperCase()),
					E('span', { 'class': 'mdns-log-msg' }, [
						e.src ? E('span', { 'class': 'mdns-log-src' }, e.src) : ''
					].concat(
						this.hl(e.msg),
						e.json ? [ ' ', E('span', { 'class': 'mdns-log-json' }, this.hl(e.json)) ] : []
					))
				]));
		}, this));
		dom.content(box, frag.childNodes.length ? frag : E('div', { 'class': 'mdns-empty' }, _('没有匹配的日志行')));

		if (!silent || atBottom)
			box.scrollTop = box.scrollHeight;
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
