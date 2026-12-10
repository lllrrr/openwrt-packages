'use strict';
'require view';
'require dom';
'require ui';
'require mosdns.common as mc';

/*
 * Tab 2 - DNS overrides (hosts.txt)
 * Lossless line model: untouched lines are written back byte-for-byte,
 * comments / blank lines keep their place, "# [disabled] " toggles a rule.
 */

const TYPE_OPTS = [
	[ 'full', _('full · 精确匹配') ],
	[ 'domain', _('domain · 含子域') ],
	[ 'keyword', _('keyword · 关键字') ],
	[ 'regexp', _('regexp · 正则') ]
];

return view.extend({
	query: '',
	filter: 'all',
	removed: 0,

	load: function() {
		return mc.getFile('hosts');
	},

	render: function(file) {
		this.nodes = {
			alert: E('div'),
			stats: E('span', { 'class': 'mdns-card-note' }),
			tbody: E('tbody'),
			savebar: E('div', { 'class': 'mdns-savebar' })
		};

		const search = E('input', {
			'type': 'search', 'class': 'cbi-input-text mdns-search',
			'placeholder': _('搜索域名 / IP / 备注…')
		});
		search.addEventListener('input', L.bind(function() {
			this.query = search.value.trim().toLowerCase();
			this.drawRows();
		}, this));

		const card = E('div', { 'class': 'mdns-card' }, [
			E('div', { 'class': 'mdns-card-h' }, [
				E('h3', { 'class': 'mdns-card-title' }, 'hosts.txt'),
				this.nodes.stats
			]),
			E('div', { 'class': 'mdns-toolbar' }, [
				search,
				mc.segmented([
					{ value: 'all', label: _('全部') },
					{ value: 'on', label: _('已启用') },
					{ value: 'off', label: _('已停用') },
					{ value: 'err', label: _('有问题') }
				], this.filter, L.bind(function(v) { this.filter = v; this.drawRows(); }, this)),
				E('span', { 'class': 'mdns-spacer' }),
				E('button', { 'class': 'btn cbi-button cbi-button-add', 'click': ui.createHandlerFn(this, 'handleAdd') }, _('+ 新增覆写')),
				E('button', { 'class': 'btn cbi-button', 'click': ui.createHandlerFn(this, 'handleAddComment') }, _('+ 注释行'))
			]),
			E('div', { 'class': 'mdns-table-wrap' }, E('table', { 'class': 'mdns-table' }, [
				E('thead', {}, E('tr', {}, [
					E('th', { 'class': 'c-on' }, _('启用')),
					E('th', { 'class': 'c-type' }, _('匹配')),
					E('th', { 'class': 'c-domain' }, _('域名')),
					E('th', { 'class': 'c-ips' }, _('IP 地址（IPv4 / IPv6）')),
					E('th', {}, _('备注')),
					E('th', { 'class': 'c-act' }, '')
				])),
				this.nodes.tbody
			]))
		]);

		const root = mc.page(_('DNS 覆写 (Hosts)'),
			_('编辑 MosDNS 的 hosts.txt。支持单行多 IP 双栈（如 full:gateway.lan 192.168.1.1 fd00::1）；停用的条目以「# [disabled] 」注释保留；未改动的行与注释、空行原样回写。保存时后端会再次校验、备份 .bak、原子写入并重启探活，失败自动回滚。'),
			[ this.nodes.alert, card, this.nodes.savebar ]);

		this.applyFile(file);

		window.addEventListener('beforeunload', L.bind(function(ev) {
			if (this.isChanged()) { ev.preventDefault(); ev.returnValue = ''; }
		}, this));

		return root;
	},

	/* ------------------------------------------------------------ model */

	applyFile: function(file) {
		this.file = file || {};
		this.removed = 0;
		if (!file || !file.ok) {
			this.doc = mc.parseHosts('');
			this.origText = '';
			dom.content(this.nodes.alert, E('div', { 'class': 'mdns-callout is-err' },
				_('读取 hosts.txt 失败：') + ((file && file.error) || _('未知错误'))));
		}
		else {
			this.origText = file.content || '';
			this.doc = mc.parseHosts(this.origText);
			dom.content(this.nodes.alert, '');
		}
		this.drawRows();
	},

	isChanged: function() {
		return !!this.doc && mc.serializeHosts(this.doc) !== this.origText;
	},

	issues: function(e) {
		const errs = mc.checkHostsEntry(e);
		if (e.kind === 'rule' && e.enabled) {
			const key = (e.type || 'domain') + ':' + String(e.domain).toLowerCase();
			const dup = this.doc.entries.some(function(o) {
				return o !== e && o.kind === 'rule' && o.enabled && ((o.type || 'domain') + ':' + String(o.domain).toLowerCase()) === key;
			});
			if (dup) errs.push({ level: 'warn', msg: _('与其他启用条目的域名重复，MosDNS 以先匹配者为准') });
		}
		return errs;
	},

	matches: function(e, errs) {
		if (this.filter === 'on' && !(e.kind === 'rule' && e.enabled)) return false;
		if (this.filter === 'off' && !(e.kind === 'rule' && !e.enabled)) return false;
		if (this.filter === 'err' && !errs.length) return false;
		if (!this.query) return true;
		const hay = [ e.domain, (e.ips || []).join(' '), e.comment, e.text, e.raw ].join(' ').toLowerCase();
		return hay.indexOf(this.query) >= 0;
	},

	markDirty: function(e) {
		e.dirty = true;
		this.drawRows();
	},

	/* ------------------------------------------------------------- view */

	drawRows: function() {
		const entries = this.doc.entries;
		const plain = (this.filter === 'all' && !this.query);
		const rows = [];
		let nRule = 0, nOn = 0, nErr = 0, nWarn = 0, nDirty = 0;

		entries.forEach(L.bind(function(e, idx) {
			const errs = this.issues(e);
			const hasErr = errs.some(function(x) { return x.level === 'err'; });
			if (e.kind === 'rule') { nRule++; if (e.enabled) nOn++; }
			if (hasErr) nErr++;
			else if (errs.length) nWarn++;
			if (e.dirty || e.isNew) nDirty++;

			if (!plain && (e.kind === 'blank' || (e.kind === 'comment' && !this.query) || !this.matches(e, errs)))
				return;
			rows.push(this.renderEntry(e, idx, errs, hasErr));
		}, this));

		dom.content(this.nodes.tbody, rows.length ? rows : E('tr', {}, E('td', { 'colspan': 6, 'class': 'mdns-empty' },
			entries.length ? _('没有匹配的条目') : _('hosts.txt 为空，点击「+ 新增覆写」添加第一条'))));

		dom.content(this.nodes.stats, [
			_('规则 ') + nRule, ' · ', _('启用 ') + nOn, ' · ', _('停用 ') + (nRule - nOn)
		].concat(
			nErr ? [ ' · ', mc.badge(_('错误 ') + nErr, 'err') ] : [],
			nWarn ? [ ' ', mc.badge(_('提示 ') + nWarn, 'warn') ] : []
		));

		this.drawSavebar(nDirty, nErr);
	},

	renderEntry: function(e, idx, errs, hasErr) {
		const last = this.doc.entries.length - 1;
		const acts = E('td', { 'class': 'c-act' }, [
			E('button', { 'class': 'mdns-iconbtn', 'title': _('上移'), 'disabled': idx === 0 ? '' : null, 'click': ui.createHandlerFn(this, 'handleMove', idx, -1) }, '↑'),
			E('button', { 'class': 'mdns-iconbtn', 'title': _('下移'), 'disabled': idx === last ? '' : null, 'click': ui.createHandlerFn(this, 'handleMove', idx, 1) }, '↓'),
			E('button', { 'class': 'mdns-iconbtn', 'title': _('编辑'), 'click': ui.createHandlerFn(this, 'handleEdit', e) }, '✎'),
			E('button', { 'class': 'mdns-iconbtn is-danger', 'title': _('删除'), 'click': ui.createHandlerFn(this, 'handleDelete', e) }, '✕')
		]);
		const cls = [ 'is-' + e.kind ];
		if (e.isNew) cls.push('is-new');
		else if (e.dirty) cls.push('is-dirty');
		if (hasErr) cls.push('is-err');

		if (e.kind === 'blank')
			return E('tr', { 'class': cls.join(' '), 'title': _('空行（原样保留）') }, [ E('td', { 'colspan': 5 }), acts ]);

		if (e.kind === 'comment')
			return E('tr', { 'class': cls.join(' ') }, [
				E('td', { 'class': 'c-on' }, '#'),
				E('td', { 'class': 'c-text', 'colspan': 4 }, e.text),
				acts
			]);

		if (e.kind === 'invalid')
			return E('tr', { 'class': cls.join(' ') }, [
				E('td', { 'class': 'c-on' }, '!'),
				E('td', { 'colspan': 4 }, [ e.raw, E('span', { 'class': 'mdns-err-text' }, _('无法解析，保存前请修正或删除')) ]),
				acts
			]);

		if (!e.enabled) cls.push('is-disabled');

		const typeSel = E('select', { 'class': 'cbi-input-select' },
			TYPE_OPTS.concat(e.type === '' ? [ [ '', _('无前缀 (= domain)') ] ] : []).map(function(o) {
				return E('option', { 'value': o[0], 'selected': o[0] === e.type ? '' : null }, o[1].split(' · ')[0]);
			}));
		typeSel.addEventListener('change', L.bind(function() { e.type = typeSel.value; this.markDirty(e); }, this));

		return E('tr', { 'class': cls.join(' ') }, [
			E('td', { 'class': 'c-on' }, mc.switcher(e.enabled, L.bind(function(on) { e.enabled = on; this.markDirty(e); }, this),
				e.enabled ? _('点击停用（写为 # [disabled]）') : _('点击启用'))),
			E('td', { 'class': 'c-type' }, typeSel),
			E('td', { 'class': 'c-domain' }, [ e.domain ].concat(
				errs.map(function(x) { return E('span', { 'class': x.level === 'err' ? 'mdns-err-text' : 'mdns-warn-text' }, x.msg); })
			)),
			E('td', { 'class': 'c-ips' }, (e.ips || []).map(function(ip) {
				const v6 = mc.isIPv6(ip), ok = v6 || mc.isIPv4(ip);
				return E('span', { 'class': 'mdns-chip' + (v6 ? ' is-v6' : '') + (ok ? '' : ' is-bad') }, [ E('em', {}, ok ? (v6 ? 'v6' : 'v4') : '?'), ip ]);
			})),
			E('td', {}, e.comment ? E('span', { 'class': 'mdns-note' }, e.comment) : ''),
			acts
		]);
	},

	drawSavebar: function(nDirty, nErr) {
		const changed = this.isChanged();
		const bar = this.nodes.savebar;
		bar.className = 'mdns-savebar' + (changed ? ' is-dirty' : '') + (nErr ? ' is-invalid' : '');
		const msg = !changed
			? (this.file && this.file.mtime ? _('无未保存更改 · 文件修改于 ') + mc.fmtDateTime(this.file.mtime) : _('无未保存更改'))
			: (_('未保存：') + nDirty + _(' 条修改/新增') + (this.removed ? '，' + this.removed + _(' 条删除') : '') + (nErr ? _('，存在 ') + nErr + _(' 处错误需修正') : ''));

		dom.content(bar, [
			E('span', { 'class': 'mdns-savebar-msg' }, msg),
			E('span', { 'class': 'mdns-spacer' }),
			E('button', { 'class': 'btn cbi-button', 'click': ui.createHandlerFn(this, 'handlePreview') }, _('预览文件')),
			(this.file && this.file.has_backup)
				? E('button', { 'class': 'btn cbi-button cbi-button-reset', 'click': ui.createHandlerFn(this, 'handleRestore') }, _('恢复备份')) : '',
			E('button', { 'class': 'btn cbi-button cbi-button-reset', 'disabled': changed ? null : '', 'click': ui.createHandlerFn(this, 'handleReload') }, _('放弃更改')),
			E('button', { 'class': 'btn cbi-button cbi-button-apply', 'disabled': (changed && !nErr) ? null : '', 'click': ui.createHandlerFn(this, 'handleSaveRestart') }, _('保存并重启'))
		]);
	},

	/* ---------------------------------------------------------- editing */

	ruleModal: function(title, e, onok) {
		const isNew = !e;
		e = e || { kind: 'rule', enabled: true, type: 'full', domain: '', ips: [], comment: '', hasInline: false };

		const fEnabled = E('input', { 'type': 'checkbox', 'checked': e.enabled ? '' : null });
		const fType = E('select', { 'class': 'cbi-input-select' },
			TYPE_OPTS.concat(e.type === '' ? [ [ '', _('无前缀 (= domain)') ] ] : []).map(function(o) {
				return E('option', { 'value': o[0], 'selected': o[0] === e.type ? '' : null }, o[1]);
			}));
		const fDomain = E('input', { 'type': 'text', 'class': 'cbi-input-text mdns-mono', 'value': e.domain, 'placeholder': 'gateway.lan' });
		const fIps = E('input', { 'type': 'text', 'class': 'cbi-input-text mdns-mono', 'value': (e.ips || []).join(' '), 'placeholder': '192.168.1.1 fd00::1' });
		const ipPreview = E('div', { 'class': 'mdns-form-hint' });
		const canInline = e.hasInline || mc.INLINE_COMMENT_OK;
		const fNote = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'value': e.comment || '', 'placeholder': _('可选') });
		const errBox = E('ul', { 'class': 'mdns-form-errors' });

		const splitIps = function() {
			return fIps.value.split(/[\s,;，；]+/).filter(function(x) { return x !== ''; });
		};
		const preview = function() {
			const ips = splitIps();
			dom.content(ipPreview, ips.length ? ips.map(function(ip) {
				const v6 = mc.isIPv6(ip), ok = v6 || mc.isIPv4(ip);
				return E('span', { 'class': 'mdns-chip' + (v6 ? ' is-v6' : '') + (ok ? '' : ' is-bad') }, [ E('em', {}, ok ? (v6 ? 'IPv6' : 'IPv4') : _('无效')), ip ]);
			}) : _('多个 IP 用空格或逗号分隔，可同时填写 IPv4 与 IPv6'));
		};
		fIps.addEventListener('input', preview);
		preview();

		const submit = L.bind(function() {
			const draft = {
				kind: 'rule',
				enabled: fEnabled.checked,
				type: fType.value,
				domain: fDomain.value.trim().replace(/^(full|domain|keyword|regexp):/, function(m, p) { fType.value = p; return ''; }),
				ips: splitIps(),
				comment: fNote.value.trim(),
				hasInline: canInline && !!fNote.value.trim()
			};
			draft.type = fType.value;
			const errs = mc.checkHostsEntry(draft).filter(function(x) { return x.level === 'err'; });
			if (errs.length) {
				dom.content(errBox, errs.map(function(x) { return E('li', {}, x.msg); }));
				return;
			}
			ui.hideModal();
			onok(draft, isNew);
		}, this);

		ui.showModal(title, [
			E('div', { 'class': 'mdns-root' }, [
				errBox,
				E('div', { 'class': 'mdns-form' }, [
					E('label', {}, _('启用')), E('div', {}, fEnabled),
					E('label', {}, _('匹配类型')), fType,
					E('label', {}, _('域名')), fDomain,
					E('div', { 'class': 'mdns-form-hint' }, _('full = 只匹配该域名；domain = 匹配该域名及其所有子域')),
					E('label', {}, _('IP 地址')), fIps,
					ipPreview,
					E('label', {}, _('备注')), fNote,
					E('div', { 'class': 'mdns-form-hint' }, canInline
						? _('作为行尾注释（# …）保存在同一行')
						: _('将以独立注释行「# 备注」写在该条目上方，保证 MosDNS 解析兼容'))
				])
			]),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, _('取消')), ' ',
				E('button', { 'class': 'btn cbi-button-action', 'click': submit }, isNew ? _('添加') : _('确定'))
			])
		]);
		window.setTimeout(function() { (isNew ? fDomain : fIps).focus(); }, 50);
	},

	/* insert a standalone "# note" line before entry e (non-inline notes) */
	attachNote: function(e, draft) {
		const note = draft.comment;
		if (!note || draft.hasInline)
			return;
		const list = this.doc.entries;
		const i = list.indexOf(e);
		const prev = list[i - 1];
		if (prev && prev.kind === 'comment' && prev.text === note)
			return;
		list.splice(i, 0, { kind: 'comment', text: note, raw: null, dirty: true, isNew: true });
	},

	handleAdd: function() {
		this.ruleModal(_('新增 DNS 覆写'), null, L.bind(function(draft) {
			const note = { comment: draft.comment, hasInline: draft.hasInline };
			const e = Object.assign({}, draft, { raw: null, dirty: true, isNew: true });
			if (!draft.hasInline) e.comment = '';
			this.doc.entries.push(e);
			this.attachNote(e, note);
			this.drawRows();
		}, this));
	},

	handleAddComment: function() {
		this.commentModal(_('新增注释行'), '', L.bind(function(text) {
			this.doc.entries.push({ kind: 'comment', text: text, raw: null, dirty: true, isNew: true });
			this.drawRows();
		}, this));
	},

	commentModal: function(title, text, onok) {
		const f = E('input', { 'type': 'text', 'class': 'cbi-input-text mdns-mono', 'value': text, 'style': 'width:100%' });
		ui.showModal(title, [
			E('div', { 'class': 'mdns-root' }, [ E('p', { 'class': 'mdns-note' }, _('注释行会以「# 」开头写入文件，MosDNS 加载时忽略。')), f ]),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, _('取消')), ' ',
				E('button', { 'class': 'btn cbi-button-action', 'click': function() { ui.hideModal(); onok(f.value.replace(/^#\s?/, '').trim()); } }, _('确定'))
			])
		]);
		window.setTimeout(function() { f.focus(); }, 50);
	},

	rawModal: function(e) {
		const f = E('input', { 'type': 'text', 'class': 'cbi-input-text mdns-mono', 'value': e.raw || e.text || '', 'style': 'width:100%' });
		ui.showModal(_('修正无法解析的行'), [
			E('div', { 'class': 'mdns-root' }, [ E('p', { 'class': 'mdns-note' }, _('格式：[full:|domain:]域名 IP [IP…]，或以 # 开头的注释')), f ]),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, _('取消')), ' ',
				E('button', { 'class': 'btn cbi-button-action', 'click': L.bind(function() {
					ui.hideModal();
					const n = mc.parseHostsLine(f.value);
					const i = this.doc.entries.indexOf(e);
					n.uid = e.uid;
					n.raw = f.value;
					n.dirty = true;
					this.doc.entries[i] = n;
					this.drawRows();
				}, this) }, _('确定'))
			])
		]);
	},

	handleEdit: function(e) {
		if (e.kind === 'comment')
			return this.commentModal(_('编辑注释'), e.text, L.bind(function(text) { e.text = text; this.markDirty(e); }, this));
		if (e.kind === 'invalid' || e.kind === 'blank')
			return this.rawModal(e);
		this.ruleModal(_('编辑 DNS 覆写'), e, L.bind(function(draft) {
			const noteChanged = draft.comment !== (e.comment || '');
			e.enabled = draft.enabled;
			e.type = draft.type;
			e.domain = draft.domain;
			e.ips = draft.ips;
			if (draft.hasInline || e.hasInline) {
				e.comment = draft.comment;
				e.hasInline = !!draft.comment || e.hasInline;
			}
			else if (noteChanged) {
				this.attachNote(e, draft);
			}
			this.markDirty(e);
		}, this));
	},

	handleDelete: function(e) {
		const i = this.doc.entries.indexOf(e);
		if (i < 0) return;
		this.doc.entries.splice(i, 1);
		if (!e.isNew) this.removed++;
		this.drawRows();
	},

	handleMove: function(idx, dir) {
		const list = this.doc.entries, j = idx + dir;
		if (j < 0 || j >= list.length) return;
		const t = list[idx]; list[idx] = list[j]; list[j] = t;
		this.drawRows();
	},

	/* ------------------------------------------------------------- save */

	handlePreview: function() {
		const text = mc.serializeHosts(this.doc);
		ui.showModal(_('hosts.txt 预览（将写入的内容）'), [
			E('div', { 'class': 'mdns-root' }, E('pre', { 'class': 'mdns-log mdns-mono', 'style': 'height:auto;max-height:60vh;padding:8px 12px;white-space:pre' }, text || _('（空文件）'))),
			E('div', { 'class': 'right' }, E('button', { 'class': 'btn', 'click': ui.hideModal }, _('关闭')))
		]);
	},

	handleReload: function() {
		return mc.confirm(_('放弃更改'), _('将丢弃所有未保存的修改并从路由器重新读取 hosts.txt。'), _('放弃并重新加载'), 'cbi-button-reset')
			.then(L.bind(function(yes) {
				if (!yes) return;
				return mc.getFile('hosts').then(L.bind(this.applyFile, this));
			}, this));
	},

	handleRestore: function() {
		return mc.confirm(_('恢复备份'), _('用上一次保存前自动生成的 hosts.txt.bak 覆盖当前文件并重启 MosDNS。当前文件内容将被替换。'), _('恢复并重启'), 'cbi-button-negative')
			.then(L.bind(function(yes) {
				if (!yes) return;
				return mc.runApply(_('恢复 hosts.txt 备份'), mc.restoreFile('hosts')).then(L.bind(function() {
					return mc.getFile('hosts').then(L.bind(this.applyFile, this));
				}, this));
			}, this));
	},

	handleSaveRestart: function() {
		const bad = this.doc.entries.filter(L.bind(function(e) {
			return this.issues(e).some(function(x) { return x.level === 'err'; });
		}, this));
		if (bad.length) {
			mc.notify(false, _('存在 ') + bad.length + _(' 处错误，请先修正（可用「有问题」筛选）'));
			return;
		}
		const content = mc.serializeHosts(this.doc);
		return mc.runApply(_('保存 hosts.txt 并重启 MosDNS'), mc.saveFile('hosts', content, this.file.sha), {
			okText: _('hosts.txt 已保存，MosDNS 已重启生效')
		}).then(L.bind(function(res) {
			if (res && res.ok)
				return mc.getFile('hosts').then(L.bind(this.applyFile, this));
		}, this));
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
