'use strict';
'require view';
'require dom';
'require poll';
'require uci';
'require form';
'require ui';
'require lumen.api as api';

function openManualCertModal(certId, onSaved) {
	var certTa = E('textarea', {
		'class': 'cbi-input-textarea',
		'style': 'width:100%;min-height:130px;font-family:monospace;font-size:12px;',
		'placeholder': _('粘贴完整证书链 PEM (fullchain)...')
	});
	var keyTa = E('textarea', {
		'class': 'cbi-input-textarea',
		'style': 'width:100%;min-height:130px;font-family:monospace;font-size:12px;',
		'placeholder': _('粘贴对应私钥 PEM...')
	});

	var errEl = E('div', { 'class': 'alert-message warning', 'style': 'display:none;margin-bottom:10px;' });
	var cancelBtn = E('button', {
		'type': 'button',
		'class': 'btn cbi-button cbi-button-neutral',
		'click': ui.hideModal
	}, _('取消'));
	var saveBtn = E('button', {
		'type': 'button',
		'class': 'btn cbi-button cbi-button-positive important',
		'click': function() {
			var cval = (certTa.value || '').trim();
			var kval = (keyTa.value || '').trim();
			if (!cval || !kval) {
				errEl.textContent = _('证书链与私钥均不能为空。');
				errEl.style.display = '';
				return;
			}
			errEl.style.display = 'none';
			cancelBtn.disabled = true;
			saveBtn.disabled = true;
			saveBtn.classList.add('spinning');
			api.applyIfDirty().then(function() {
				return api.saveManualCert(certId, cval, kval);
			}).then(function(res) {
				if (res && res.ok) {
					ui.hideModal();
					ui.addTimeLimitedNotification(null, E('p', _('证书导入成功：') + (res.cn || certId)), 3000, 'info');
					if (typeof onSaved === 'function')
						onSaved();
				} else {
					cancelBtn.disabled = false;
					saveBtn.disabled = false;
					saveBtn.classList.remove('spinning');
					errEl.textContent = _('证书校验失败：') + ((res && res.error) || 'invalid PEM');
					errEl.style.display = '';
				}
			}).catch(function(err) {
				cancelBtn.disabled = false;
				saveBtn.disabled = false;
				saveBtn.classList.remove('spinning');
				errEl.textContent = _('导入异常：') + ((err && err.message) || err);
				errEl.style.display = '';
			});
		}
	}, _('保存并启用'));

	ui.showModal(_('导入 PEM 证书 — ') + certId, [
		errEl,
		E('div', { 'style': 'margin-bottom:8px;' }, [ E('label', { 'style': 'font-weight:600;' }, _('证书链 (Fullchain PEM)')), certTa ]),
		E('div', { 'style': 'margin-bottom:12px;' }, [ E('label', { 'style': 'font-weight:600;' }, _('私钥 (Private Key PEM)')), keyTa ]),
		E('div', { 'class': 'button-row' }, [
			cancelBtn,
			saveBtn
		])
	], 'cbi-modal');
}

function allocCertSectionId() {
	var idx = 1;
	while (uci.get('lumen', 'cert_' + idx))
		idx++;
	return 'cert_' + idx;
}

return view.extend({
	load: function() {
		return Promise.all([
			uci.load('lumen'),
			api.status().catch(function() { return {}; })
		]).then(function(res) {
			if (!uci.get('lumen', 'config'))
				uci.add('lumen', 'main', 'config');
			return res[1];
		});
	},

	render: function(latestSt) {
		latestSt = latestSt || {};
		var m, topHost;
		var pollBusy = false;
		var lastSig = api.statusSignature(latestSt);

		var refreshLiveState = function(force) {
			return api.status().then(function(st) {
				if (!st) return;
				var sig = api.statusSignature(st);
				latestSt = st;
				if (!force && sig === lastSig)
					return;
				lastSig = sig;
				if (topHost)
					dom.content(topHost, makeTopBar(st));
				if (m && !document.querySelector('body.modal-overlay-active')) {
					var cells = document.querySelectorAll('td[data-name="_cert_live"]');
					cells.forEach(function(td) {
						var tr = td.closest('tr[data-sid]');
						if (tr)
							dom.content(td, renderCertLiveCell(tr.getAttribute('data-sid')));
					});
				}
			}).catch(function() {});
		};

		var makeTopBar = function(st) {
			return api.renderStatusBar(st, [
				E('button', {
					'type': 'button',
					'class': 'btn cbi-button cbi-button-action',
					'click': function() {
						ui.showModal(_('证书续签巡检'), [
							E('p', { 'class': 'spinning' }, _('正在按续签周期策略检查 ACME 证书有效期...'))
						], 'cbi-modal');
						api.action('acme_renew_all', '').then(function(r) {
							ui.hideModal();
							var checked = (r && r.checked) || 0;
							var renewed = (r && r.renewed) || 0;
							var skipped = (r && r.skipped != null) ? r.skipped : Math.max(0, checked - renewed);
							ui.addTimeLimitedNotification(null,
								E('p', _('已检查 ') + checked + _(' 张证书：续签 ') + renewed + _(' 张，未到续签期跳过 ') + skipped + _(' 张。')),
								3500, (r && r.ok === false) ? 'warning' : 'info');
							return refreshLiveState();
						}).catch(function(err) {
							ui.hideModal();
							ui.addNotification(null, E('p', _('巡检失败：') + (err.message || err)), 'danger');
						});
					}
				}, _('巡检续签'))
			]);
		};

		var renderCertLiveCell = function(section_id) {
			var mode = uci.get('lumen', section_id, 'mode') || 'acme';
			var info = (latestSt.certs && latestSt.certs[section_id]) || null;
			var badge;
			if (info && info.ok && info.days_left != null) {
				var dl = Number(info.days_left);
				var de = (info.days_elapsed != null) ? Number(info.days_elapsed) : null;
				var autoOn = (uci.get('lumen', 'config', 'acme_auto_renew') !== '0');
				var cyc = parseInt(uci.get('lumen', 'config', 'acme_renew_cycle') || '60', 10) || 60;
				var rdays = Math.max(7, Math.min(83, 90 - cyc));
				var tipParts = [];
				if (de != null)
					tipParts.push(_('已签发 ') + de + _(' 天'));
				if (mode === 'acme') {
					tipParts.push(autoOn
						? (_('满 ') + cyc + _(' 天（到期前 ') + rdays + _(' 天）自动续签'))
						: _('自动续签已关闭'));
				}
				badge = api.makeBadge(dl > 14 ? 'ok' : (dl > 0 ? 'warn' : 'bad'),
					dl > 0 ? (_('有效 · 剩 ') + dl + _(' 天')) : _('已过期'),
					tipParts.length ? { 'title': tipParts.join(' · ') } : {});
			} else if (info && info.last_error) {
				badge = api.makeBadge('bad', info.last_error);
			} else {
				badge = api.makeBadge('muted', mode === 'manual' ? _('待导入') : _('待签发'));
			}

			var btn;
			if (mode === 'manual') {
				btn = E('button', {
					'type': 'button',
					'class': 'btn cbi-button cbi-button-neutral',
					'style': 'padding:1px 8px;font-size:12px;',
					'click': function(ev) {
						ev.preventDefault();
						openManualCertModal(section_id, refreshLiveState);
					}
				}, _('导入 PEM'));
			} else {
				btn = E('button', {
					'type': 'button',
					'class': 'btn cbi-button cbi-button-action',
					'style': 'padding:1px 8px;font-size:12px;',
					'click': function(ev) {
						ev.preventDefault();
						m.save(null, true).catch(function() {}).then(function() {
							api.openAcmeIssueModal(section_id, refreshLiveState);
						});
					}
				}, _('签发 / 续签'));
			}
			return E('div', { 'style': 'display:flex;align-items:center;flex-wrap:wrap;gap:6px;' }, [ badge, btn ]);
		};

		topHost = E('div', {}, [ makeTopBar(latestSt) ]);
		var onVisChange = function() {
			if (!document.body.contains(topHost)) {
				document.removeEventListener('visibilitychange', onVisChange);
				return;
			}
			if (!document.hidden && !pollBusy) {
				pollBusy = true;
				refreshLiveState(false).finally(function() { pollBusy = false; });
			}
		};
		document.addEventListener('visibilitychange', onVisChange);
		poll.add(function() {
			if (!document.body.contains(topHost)) {
				document.removeEventListener('visibilitychange', onVisChange);
				return false;
			}
			if (document.hidden || pollBusy) return;
			pollBusy = true;
			return refreshLiveState(false).finally(function() { pollBusy = false; });
		}, 10);

		m = new form.Map('lumen', _('SSL 证书'),
			_('支持 ACME v2 DNS-01 泛域名自动签发、按周期自动续签与手动 PEM 证书管理，反向代理自动按 SNI 域名匹配。'));

		var s = m.section(form.GridSection, 'cert', _('证书列表'));
		s.addremove = true;
		s.anonymous = true;
		s.cloneable = true;
		s.nodescriptions = true;
		s.addbtntitle = _('添加证书');
		s.handleAdd = function(ev) {
			return form.GridSection.prototype.handleAdd.call(this, ev, allocCertSectionId());
		};
		s.handleClone = function(section_id, put_next, ev) {
			return form.GridSection.prototype.handleClone.call(this, section_id, put_next, ev, allocCertSectionId());
		};
		s.modaltitle = function(section_id) {
			var nm = uci.get('lumen', section_id, 'name');
			return _('SSL 证书') + (nm ? (' — ' + nm) : (' (' + section_id + ')'));
		};

		s.tab('basic', _('基本设置'));
		s.tab('dns', _('验证设置'));

		var o;

		o = s.taboption('basic', form.Flag, 'enabled', _('启用'));
		o.default = '1';
		o.editable = true;

		o = s.taboption('basic', form.Value, 'name', _('名称'));
		o.placeholder = '主泛域名证书';
		o.textvalue = function(section_id) {
			return uci.get('lumen', section_id, 'name') || section_id;
		};

		o = s.taboption('basic', form.ListValue, 'mode', _('签发方式'));
		o.value('acme', _('ACME 自动签发'));
		o.value('manual', _('手动导入 PEM'));
		o.default = 'acme';

		o = s.taboption('basic', form.DynamicList, 'domain', _('包含域名 (SAN)'),
			_('支持同时添加 *.example.com 与 example.com（后端串行完成 DNS-01 验证，兼容全部单记录云解析接口）。'));
		o.placeholder = '*.example.com';
		o.depends('mode', 'acme');
		o.textvalue = function(section_id) {
			var mode = uci.get('lumen', section_id, 'mode') || 'acme';
			if (mode === 'manual') {
				var info = latestSt.certs && latestSt.certs[section_id];
				var doms = (info && Array.isArray(info.domains)) ? info.domains : [];
				return doms.length ? E('var', {}, doms.join(', ')) : E('em', _('手动 PEM'));
			}
			var list = api.toArrayClean(uci.get('lumen', section_id, 'domain'));
			return list.length ? E('var', {}, list.join(', ')) : E('em', _('未设置'));
		};

		o = s.taboption('basic', form.ListValue, 'ca', _('证书颁发机构'));
		o.value('letsencrypt', 'Let\'s Encrypt');
		o.value('letsencrypt_staging', 'Let\'s Encrypt (Staging 测试)');
		o.default = 'letsencrypt';
		o.modalonly = true;
		o.depends('mode', 'acme');

		o = s.taboption('basic', form.Value, 'email', _('账户邮箱 (可选)'));
		o.optional = true;
		o.modalonly = true;
		o.depends('mode', 'acme');

		o = s.taboption('dns', form.ListValue, 'challenge', _('验证类型'));
		o.value('dns01', _('DNS-01 云解析 API 验证 (免 80 端口 / 支持泛域名)'));
		o.value('http01', _('HTTP-01 文件验证 (需公网 TCP 80 端口可达)'));
		o.default = 'dns01';
		o.modalonly = true;
		o.depends('mode', 'acme');

		o = s.taboption('dns', form.DummyValue, '_copy_from_ddns', _('复用已有凭据'));
		o.modalonly = true;
		o.depends({ mode: 'acme', challenge: 'dns01' });
		o.renderWidget = function(section_id) {
			var ddnsSecs = (uci.sections('lumen', 'ddns') || []).filter(function(ds) {
				return ds.provider && ds.provider !== 'callback';
			});
			if (!ddnsSecs.length)
				return E('span', { 'style': 'font-size:12px;color:var(--text-color-medium,#6b7280);' },
					_('暂无可复用的动态域名 API 凭据'));

			var btns = ddnsSecs.map(function(ds) {
				var label = (ds.name || ds['.name']) + ' · ' + api.providerLabel(ds.provider);
				return E('button', {
					'type': 'button',
					'class': 'btn cbi-button cbi-button-neutral',
					'style': 'padding:1px 8px;font-size:12px;',
					'click': function(ev) {
						ev.preventDefault();
						var setField = function(opt, val) {
							var node = document.getElementById('cbid.lumen.' + section_id + '.' + opt);
							var inst = node ? dom.findClassInstance(node) : null;
							if (inst && typeof inst.setValue === 'function') {
								inst.setValue(val || '');
								node.dispatchEvent(new CustomEvent('widget-change', { bubbles: true }));
							}
						};
						setField('dns_provider', ds.provider || 'cloudflare');
						setField('api_id', ds.api_id || '');
						setField('api_secret', ds.api_secret || '');
						setField('ext_param', ds.ext_param || '');
						var btn = ev.currentTarget;
						if (btn) {
							btn.textContent = _('✓ 已填入 ') + (ds.name || ds['.name']);
							window.setTimeout(function() { btn.textContent = label; }, 1400);
						}
					}
				}, label);
			});
			return E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px;' }, btns);
		};

		o = s.taboption('dns', form.ListValue, 'dns_provider', _('DNS 服务商'));
		api.DNS_PROVIDERS.forEach(function(p) {
			if (p[0] !== 'callback')
				o.value(p[0], p[1]);
		});
		o.default = 'cloudflare';
		o.modalonly = true;
		o.depends({ mode: 'acme', challenge: 'dns01' });

		o = s.taboption('dns', form.Value, 'api_id', _('API ID / 账户'));
		o.optional = true;
		o.modalonly = true;
		o.depends({ mode: 'acme', challenge: 'dns01' });

		o = s.taboption('dns', form.Value, 'api_secret', _('API Token / 密钥'));
		o.password = true;
		o.optional = true;
		o.modalonly = true;
		o.depends({ mode: 'acme', challenge: 'dns01' });

		o = s.taboption('dns', form.Value, 'ext_param', _('扩展参数 (可选)'));
		o.optional = true;
		o.modalonly = true;
		o.depends({ mode: 'acme', challenge: 'dns01' });

		o = s.taboption('dns', form.Value, 'dns_wait', _('TXT 传播等待 (秒)'));
		o.datatype = 'range(5,120)';
		o.default = '20';
		o.modalonly = true;
		o.depends({ mode: 'acme', challenge: 'dns01' });

		o = s.option(form.DummyValue, '_cert_live', _('状态'));
		o.modalonly = false;
		o.textvalue = renderCertLiveCell;

		var sr = m.section(form.NamedSection, 'config', 'main', _('自动续签策略'));
		sr.addremove = false;
		sr.anonymous = true;
		api.addAcmeRenewalOptions(sr, form, null);

		return m.render().then(function(formEl) {
			api.normalizeAddButtons(formEl);
			return E('div', {}, [ topHost, formEl ]);
		});
	}
});
