'use strict';
'require view';
'require dom';
'require ui';
'require mosdns.common as mc';

/*
 * Tab 3 - Upstream candidates
 * forward_local / forward_native / forward_remote, each a list of
 * candidates that can be enabled (written into config.yaml's managed block)
 * or kept on standby; concurrent, ordering, probing, save & restart.
 */

const GROUP_INFO = {
	forward_local: { title: _('国内上游'), desc: _('国内域名与 fallback 主路使用。建议优先选用低延迟的国内 DoH / DoT / DoQ / UDP 上游。') },
	forward_native: { title: _('原生上游'), desc: _('原生直连客户端分组使用，不经过分流与广告过滤。') },
	forward_remote: { title: _('海外上游'), desc: _('海外域名与 fallback 备路使用；部分运营商网络直连海外 UDP/853 DoQ 可能超时，建议先测速验证。') }
};

function clone(o) {
	return JSON.parse(JSON.stringify(o));
}

function latClass(ms) {
	return ms < 80 ? 'is-fast' : ms < 250 ? 'is-mid' : 'is-slow';
}

return view.extend({
	probes: {},
	seq: 0,

	load: function() {
		return mc.getUpstreams();
	},

	render: function(data) {
		this.nodes = {
			alert: E('div'),
			groups: E('div', { 'class': 'mdns-groups' }),
			savebar: E('div', { 'class': 'mdns-savebar' })
		};

		const root = mc.page(_('上游候选管理'),
			_('为三组 forward 上游维护候选列表：已启用的条目写入 config.yaml 中「# BEGIN/END MANAGED UPSTREAMS」托管区块，候选待命的条目仅保存在 upstreams.json 以便随时切换。保存时自动备份、重启并探活，失败自动回滚。'),
			[ this.nodes.alert, this.nodes.groups, this.nodes.savebar ]);

		this.applyData(data);

		window.addEventListener('beforeunload', L.bind(function(ev) {
			if (this.isChanged()) { ev.preventDefault(); ev.returnValue = ''; }
		}, this));

		return root;
	},

	/* ------------------------------------------------------------ model */

	applyData: function(data) {
		this.data = data || {};
		if (!data || !data.ok) {
			this.groups = [];
			dom.content(this.nodes.alert, E('div', { 'class': 'mdns-callout is-err' },
				_('读取上游配置失败：') + ((data && data.error) || _('未知错误'))));
		}
		else {
			this.groups = clone(data.groups || []);
			this.groups.forEach(L.bind(function(g) {
				(g.candidates || []).forEach(L.bind(function(c) { if (!c.id) c.id = 'c' + (++this.seq); }, this));
			}, this));
			dom.content(this.nodes.alert, '');
		}
		this.orig = JSON.stringify(this.payload());
		this.draw();
	},

	payload: function() {
		return this.groups.map(function(g) {
			return {
				tag: g.tag,
				concurrent: Math.max(1, Math.min(5, +g.concurrent || 1)),
				candidates: (g.candidates || []).map(function(c) {
					const o = {
						id: String(c.id),
						name: String(c.name || '').trim(),
						enabled: !!c.enabled,
						addr: String(c.addr || '').trim(),
						dial_addr: String(c.dial_addr || '').trim(),
						enable_pipeline: !!c.enable_pipeline,
						socks5: String(c.socks5 || '').trim(),
						note: String(c.note || '').trim()
					};
					if (c.idle_timeout != null && c.idle_timeout !== '')
						o.idle_timeout = +c.idle_timeout;
					return o;
				})
			};
		});
	},

	isChanged: function() {
		return !!this.groups && JSON.stringify(this.payload()) !== this.orig;
	},

	origCand: function(id) {
		const o = JSON.parse(this.orig || '[]');
		for (let i = 0; i < o.length; i++)
			for (let j = 0; j < o[i].candidates.length; j++)
				if (o[i].candidates[j].id === String(id)) return JSON.stringify(o[i].candidates[j]);
		return null;
	},

	groupErrors: function(g) {
		const errs = [];
		const on = (g.candidates || []).filter(function(c) { return c.enabled; });
		if (!on.length)
			errs.push(_('至少需要保留 1 条已启用的上游，否则该组无法解析'));
		const seen = {};
		on.forEach(function(c) {
			const addr = String(c.addr || '').trim();
			const dial = String(c.dial_addr || '').trim();
			const socks5 = String(c.socks5 || '').trim();
			const k = [ addr.toLowerCase(), dial.toLowerCase(), socks5.toLowerCase() ].join('|');
			if (seen[k]) {
				let label = addr;
				if (dial) label += ' (' + dial + ')';
				if (socks5) label += ' [socks5: ' + socks5 + ']';
				errs.push(_('已启用的上游地址重复：') + label);
			}
			seen[k] = true;
		});
		return errs;
	},

	/* ------------------------------------------------------------- view */

	draw: function() {
		let nErr = 0;
		const cards = this.groups.map(L.bind(function(g) {
			const gErr = this.groupErrors(g);
			nErr += gErr.length;
			(g.candidates || []).forEach(function(c) { if (mc.checkUpstream(c).length) nErr++; });
			return this.renderGroup(g, gErr);
		}, this));
		dom.content(this.nodes.groups, cards.length ? cards : E('div', { 'class': 'mdns-card mdns-empty' }, _('没有可管理的上游分组')));
		this.drawSavebar(nErr);
	},

	renderGroup: function(g, gErr) {
		const info = GROUP_INFO[g.tag] || {};
		const cands = g.candidates || [];
		const active = cands.filter(function(c) { return c.enabled; }).length;

		const conc = E('select', { 'class': 'cbi-input-select' }, [ 1, 2, 3, 4, 5 ].map(function(n) {
			return E('option', { 'value': n, 'selected': n === (+g.concurrent || 1) ? '' : null }, String(n));
		}));
		conc.addEventListener('change', L.bind(function() { g.concurrent = +conc.value; this.draw(); }, this));

		return E('div', { 'class': 'mdns-card mdns-group' }, [
			E('div', { 'class': 'mdns-group-h' }, [
				E('h3', {}, g.tag),
				E('span', { 'class': 'mdns-card-title' }, g.title || info.title || ''),
				mc.badge(_('启用 ') + active + ' / ' + cands.length, active ? 'accent' : 'err'),
				E('span', { 'class': 'mdns-spacer' }),
				E('label', { 'class': 'mdns-group-ctl', 'title': _('同时向多少个已启用上游并发查询，取最快应答（MosDNS 上限 3，超过按 3 处理）') }, [ _('并发 concurrent'), conc ]),
				E('button', { 'class': 'btn cbi-button', 'click': ui.createHandlerFn(this, 'handleProbeGroup', g) }, _('测速本组')),
				E('button', { 'class': 'btn cbi-button cbi-button-add', 'click': ui.createHandlerFn(this, 'handleAdd', g) }, _('+ 新增候选'))
			]),
			E('p', { 'class': 'mdns-group-desc' }, [
				g.desc || info.desc || '',
				(+g.concurrent || 1) > active && active > 0 ? E('span', { 'class': 'mdns-warn-text' }, _('并发数大于已启用数，实际并发 = ') + active) : ''
			]),
			gErr.length ? E('div', { 'class': 'mdns-callout is-err' }, gErr.join('；')) : '',
			E('div', { 'class': 'mdns-cands' }, cands.length
				? cands.map(L.bind(function(c, i) { return this.renderCand(g, c, i); }, this))
				: E('div', { 'class': 'mdns-empty' }, _('暂无候选，点击「+ 新增候选」')))
		]);
	},

	renderCand: function(g, c, idx) {
		const proto = mc.protoOf(c.addr);
		const errs = mc.checkUpstream(c);
		const orig = this.origCand(c.id);
		const dirty = orig == null || orig !== JSON.stringify(this.payload().find(function(x) { return x.tag === g.tag; })
			.candidates.find(function(x) { return x.id === String(c.id); }));
		const n = (g.candidates || []).length;

		const cls = [ 'mdns-cand', c.enabled ? 'is-on' : 'is-standby' ];
		if (dirty) cls.push('is-dirty');
		if (errs.length) cls.push('is-err');

		const meta = [];
		if (c.dial_addr) meta.push(E('span', {}, [ 'dial_addr ', E('code', {}, c.dial_addr) ]));
		if (c.idle_timeout != null && c.idle_timeout !== '') meta.push(E('span', {}, [ 'idle_timeout ', E('code', {}, c.idle_timeout + 's') ]));
		if (c.enable_pipeline) meta.push(E('span', {}, 'pipeline'));
		if (c.socks5) meta.push(E('span', {}, [ 'socks5 ', E('code', {}, c.socks5) ]));
		if (c.note) meta.push(E('span', {}, c.note));

		return E('div', { 'class': cls.join(' ') }, [
			mc.switcher(c.enabled, L.bind(function(on) { c.enabled = on; this.draw(); }, this), c.enabled ? _('切换为候选待命') : _('启用')),
			E('div', { 'class': 'mdns-cand-main' }, [
				E('div', { 'class': 'mdns-cand-title' }, [
					mc.badge(proto, proto.toLowerCase()),
					E('span', {}, c.name || c.addr),
					c.enabled ? mc.badge(_('已启用'), 'ok') : mc.badge(_('候选待命'), 'muted')
				]),
				E('div', { 'class': 'mdns-cand-addr' }, c.addr || '—'),
				meta.length ? E('div', { 'class': 'mdns-cand-meta' }, meta) : '',
				errs.length ? E('span', { 'class': 'mdns-err-text' }, errs.join('；')) : ''
			]),
			E('div', { 'class': 'mdns-cand-probe' }, this.renderProbe(c)),
			E('div', { 'class': 'mdns-cand-acts' }, [
				E('button', { 'class': 'mdns-iconbtn', 'title': _('上移'), 'disabled': idx === 0 ? '' : null, 'click': ui.createHandlerFn(this, 'handleMove', g, idx, -1) }, '↑'),
				E('button', { 'class': 'mdns-iconbtn', 'title': _('下移'), 'disabled': idx === n - 1 ? '' : null, 'click': ui.createHandlerFn(this, 'handleMove', g, idx, 1) }, '↓'),
				E('button', { 'class': 'mdns-iconbtn', 'title': _('编辑'), 'click': ui.createHandlerFn(this, 'handleEdit', g, c) }, '✎'),
				E('button', { 'class': 'mdns-iconbtn is-danger', 'title': _('删除'), 'click': ui.createHandlerFn(this, 'handleDelete', g, c) }, '✕')
			])
		]);
	},

	renderProbe: function(c) {
		const p = this.probes[c.id];
		const btn = E('button', { 'class': 'btn cbi-button', 'style': 'height:28px;padding:0 10px',
			'disabled': (p && p.state === 'run') || mc.checkUpstream(c).length ? '' : null,
			'click': ui.createHandlerFn(this, 'handleProbe', c) }, _('测速'));
		if (!p)
			return btn;
		if (p.state === 'run')
			return E('span', { 'class': 'mdns-lat is-run spinning' }, _('测速中…'));
		const res = p.state === 'ok'
			? E('span', { 'class': 'mdns-lat ' + latClass(p.ms), 'title': p.detail || '' }, p.ms + ' ms')
			: E('span', { 'class': 'mdns-lat is-fail', 'title': p.detail || '' }, p.timeout ? _('超时') : _('失败'));
		return E('div', {}, [ res, ' ', btn ]);
	},

	drawSavebar: function(nErr) {
		const changed = this.isChanged();
		const bar = this.nodes.savebar;
		bar.className = 'mdns-savebar' + (changed ? ' is-dirty' : '') + (nErr ? ' is-invalid' : '');
		dom.content(bar, [
			E('span', { 'class': 'mdns-savebar-msg' }, changed
				? _('上游配置有未保存的更改') + (nErr ? _('，存在 ') + nErr + _(' 处问题需修正') : '')
				: _('无未保存更改')),
			E('span', { 'class': 'mdns-spacer' }),
			(this.data && this.data.has_backup)
				? E('button', { 'class': 'btn cbi-button cbi-button-reset', 'click': ui.createHandlerFn(this, 'handleRestore') }, _('恢复备份')) : '',
			E('button', { 'class': 'btn cbi-button cbi-button-reset', 'disabled': changed ? null : '', 'click': ui.createHandlerFn(this, 'handleReload') }, _('放弃更改')),
			E('button', { 'class': 'btn cbi-button cbi-button-apply', 'disabled': (changed && !nErr) ? null : '', 'click': ui.createHandlerFn(this, 'handleSaveRestart') }, _('保存并重启生效'))
		]);
	},

	/* ---------------------------------------------------------- editing */

	candModal: function(title, c, onok) {
		const isNew = !c;
		c = c || { name: '', enabled: false, addr: '', dial_addr: '', idle_timeout: '', enable_pipeline: false, socks5: '', note: '' };

		const fName = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'value': c.name || '', 'placeholder': _('如：腾讯 DoH') });
		const fAddr = E('input', { 'type': 'text', 'class': 'cbi-input-text mdns-mono', 'value': c.addr || '', 'placeholder': 'https://1.12.12.12/dns-query' });
		const fDial = E('input', { 'type': 'text', 'class': 'cbi-input-text mdns-mono', 'value': c.dial_addr || '', 'placeholder': _('可选，如 1.12.12.12') });
		const fIdle = E('input', { 'type': 'number', 'min': 0, 'max': 3600, 'class': 'cbi-input-text', 'value': c.idle_timeout != null ? c.idle_timeout : '', 'placeholder': _('可选，秒') });
		const fPipe = E('input', { 'type': 'checkbox', 'checked': c.enable_pipeline ? '' : null });
		const fSocks = E('input', { 'type': 'text', 'class': 'cbi-input-text mdns-mono', 'value': c.socks5 || '', 'placeholder': _('可选，如 127.0.0.1:1080') });
		const fNote = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'value': c.note || '', 'placeholder': _('可选') });
		const fOn = E('input', { 'type': 'checkbox', 'checked': c.enabled ? '' : null });
		const protoHint = E('div', { 'class': 'mdns-form-hint' });
		const errBox = E('ul', { 'class': 'mdns-form-errors' });
		const probeOut = E('span', { 'class': 'mdns-note' });

		const draft = function() {
			return {
				id: c.id, name: fName.value.trim(), enabled: fOn.checked, addr: fAddr.value.trim(),
				dial_addr: fDial.value.trim(), idle_timeout: fIdle.value === '' ? '' : fIdle.value,
				enable_pipeline: fPipe.checked, socks5: fSocks.value.trim(), note: fNote.value.trim()
			};
		};
		const hint = function() {
			const p = mc.protoOf(fAddr.value.trim());
			dom.content(protoHint, [ mc.badge(p, p.toLowerCase()), ' ',
				_('支持 udp://、tcp://、tls://（DoT）、https://（DoH）、h3://、quic://（DoQ），无前缀按 UDP 处理') ]);
		};
		fAddr.addEventListener('input', hint);
		hint();

		const probe = L.bind(function() {
			const d = draft();
			const errs = mc.checkUpstream(d);
			if (errs.length) { dom.content(errBox, errs.map(function(x) { return E('li', {}, x); })); return; }
			dom.content(errBox, '');
			dom.content(probeOut, E('span', { 'class': 'spinning' }, _('测速中…')));
			return mc.probeUpstream(d).then(function(r) {
				dom.content(probeOut, (r.ok && r.reachable)
					? E('span', { 'class': 'mdns-lat ' + latClass(r.latency_ms) }, r.latency_ms + ' ms' + (r.detail ? ' · ' + r.detail : ''))
					: E('span', { 'class': 'mdns-lat is-fail' }, _('不可达：') + (r.error || r.detail || _('超时'))));
			});
		}, this);

		const submit = function() {
			const d = draft();
			const errs = mc.checkUpstream(d);
			if (errs.length) { dom.content(errBox, errs.map(function(x) { return E('li', {}, x); })); return; }
			ui.hideModal();
			onok(d, isNew);
		};

		ui.showModal(title, [
			E('div', { 'class': 'mdns-root' }, [
				errBox,
				E('div', { 'class': 'mdns-form' }, [
					E('label', {}, _('启用')), E('div', {}, [ fOn, ' ', E('span', { 'class': 'mdns-note' }, _('不勾选则作为候选待命，不写入 config.yaml')) ]),
					E('label', {}, _('名称')), fName,
					E('label', {}, 'addr'), fAddr,
					protoHint,
					E('label', {}, 'dial_addr'), fDial,
					E('div', { 'class': 'mdns-form-hint' }, _('addr 为域名时可指定实际连接的 IP，免去 bootstrap 解析')),
					E('label', {}, 'idle_timeout'), fIdle,
					E('label', {}, 'enable_pipeline'), E('div', {}, [ fPipe, ' ', E('span', { 'class': 'mdns-note' }, _('仅 TCP / DoT 有效（RFC 7766 管线化）')) ]),
					E('label', {}, 'socks5'), fSocks,
					E('label', {}, _('备注')), fNote
				]),
				E('div', { 'class': 'mdns-row' }, [
					E('button', { 'class': 'btn cbi-button', 'click': ui.createHandlerFn(this, probe) }, _('测试连通性')), probeOut
				])
			]),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, _('取消')), ' ',
				E('button', { 'class': 'btn cbi-button-action', 'click': submit }, isNew ? _('添加') : _('确定'))
			])
		]);
		window.setTimeout(function() { (isNew ? fName : fAddr).focus(); }, 50);
	},

	handleAdd: function(g) {
		this.candModal(_('新增候选上游 · ') + g.tag, null, L.bind(function(d) {
			d.id = 'new-' + Date.now().toString(36) + '-' + (++this.seq);
			g.candidates = g.candidates || [];
			g.candidates.push(d);
			this.draw();
		}, this));
	},

	handleEdit: function(g, c) {
		this.candModal(_('编辑上游 · ') + g.tag, c, L.bind(function(d) {
			const keepId = c.id;
			Object.assign(c, d, { id: keepId });
			delete this.probes[c.id];
			this.draw();
		}, this));
	},

	handleDelete: function(g, c) {
		const doDel = L.bind(function() {
			const i = g.candidates.indexOf(c);
			if (i >= 0) g.candidates.splice(i, 1);
			this.draw();
		}, this);
		if (c.enabled && g.candidates.filter(function(x) { return x.enabled; }).length <= 1) {
			mc.notify(false, _('这是本组唯一已启用的上游，请先启用其他候选再删除'));
			return;
		}
		return mc.confirm(_('删除候选'), [ E('p', {}, _('删除该上游候选？（保存后生效）')), E('code', {}, c.addr) ], _('删除'), 'cbi-button-negative')
			.then(function(yes) { if (yes) doDel(); });
	},

	handleMove: function(g, idx, dir) {
		const list = g.candidates, j = idx + dir;
		if (j < 0 || j >= list.length) return;
		const t = list[idx]; list[idx] = list[j]; list[j] = t;
		this.draw();
	},

	/* ------------------------------------------------------------ probe */

	handleProbe: function(c) {
		this.probes[c.id] = { state: 'run' };
		this.draw();
		return mc.probeUpstream(c).then(L.bind(function(r) {
			this.probes[c.id] = (r.ok && r.reachable)
				? { state: 'ok', ms: Math.round(+r.latency_ms || 0), detail: r.detail || r.protocol || '' }
				: { state: 'fail', timeout: /timeout|timed out|超时|deadline/i.test(String(r.error || r.detail || '')),
					detail: r.error || r.detail || '' };
			this.draw();
		}, this));
	},

	/* sequential: the backend serialises probes with flock -n */
	handleProbeGroup: function(g) {
		const list = (g.candidates || []).filter(function(c) { return !mc.checkUpstream(c).length; });
		return list.reduce(L.bind(function(p, c) {
			return p.then(L.bind(function() { return this.handleProbe(c); }, this));
		}, this), Promise.resolve());
	},

	/* ------------------------------------------------------------- save */

	handleReload: function() {
		return mc.confirm(_('放弃更改'), _('将丢弃所有未保存的上游修改并重新读取。'), _('放弃并重新加载'), 'cbi-button-reset')
			.then(L.bind(function(yes) {
				if (!yes) return;
				return mc.getUpstreams().then(L.bind(this.applyData, this));
			}, this));
	},

	handleRestore: function() {
		return mc.confirm(_('恢复备份'), _('用上一次保存前的 upstreams.json.bak 与 config.yaml.bak 双文件恢复并重启 MosDNS。'), _('恢复并重启'), 'cbi-button-negative')
			.then(L.bind(function(yes) {
				if (!yes) return;
				return mc.runApply(_('恢复上游配置备份'), mc.restoreUpstreams()).then(L.bind(function() {
					return mc.getUpstreams().then(L.bind(this.applyData, this));
				}, this));
			}, this));
	},

	handleSaveRestart: function() {
		let bad = 0;
		this.groups.forEach(function(g) {
			bad += this.groupErrors(g).length;
			(g.candidates || []).forEach(function(c) { if (mc.checkUpstream(c).length) bad++; });
		}, this);
		if (bad) {
			mc.notify(false, _('存在 ') + bad + _(' 处问题，请先修正'));
			return;
		}
		const summary = this.groups.map(function(g) {
			const on = (g.candidates || []).filter(function(c) { return c.enabled; });
			return E('li', {}, [ E('code', {}, g.tag), ' ×' + Math.min(+g.concurrent || 1, on.length) + '：', on.map(function(c) { return c.name || c.addr; }).join('、') ]);
		});
		return mc.confirm(_('保存并重启生效'), [
			E('p', {}, _('将改写 config.yaml 托管区块中的以下已启用上游，并重启 MosDNS（DNS 中断约 1–3 秒）：')),
			E('ul', {}, summary)
		], _('保存并重启'), 'cbi-button-apply').then(L.bind(function(yes) {
			if (!yes) return;
			return mc.runApply(_('保存上游配置并重启 MosDNS'), mc.saveUpstreams(this.payload(), this.data.sha), {
				okText: _('上游配置已生效')
			}).then(L.bind(function(res) {
				if (res && res.ok)
					return mc.getUpstreams().then(L.bind(this.applyData, this));
			}, this));
		}, this));
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
