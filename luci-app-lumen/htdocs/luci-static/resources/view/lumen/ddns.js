'use strict';
'require view';
'require dom';
'require poll';
'require uci';
'require form';
'require ui';
'require lumen.api as api';

return view.extend({
	load: function() {
		return Promise.all([
			uci.load('lumen'),
			api.status().catch(function() { return {}; })
		]).then(function(res) {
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
					var cells = document.querySelectorAll('td[data-name="_ddns_live"]');
					cells.forEach(function(td) {
						var tr = td.closest('tr[data-sid]');
						if (tr)
							dom.content(td, renderDdnsLiveCell(tr.getAttribute('data-sid')));
					});
				}
			}).catch(function() {});
		};

		var runSync = function(sectionId, titleText) {
			ui.showModal(titleText, [
				E('p', { 'class': 'spinning' }, _('正在提交更改并向 DNS 服务商同步解析记录...'))
			], 'cbi-modal');
			return m.save(null, true).catch(function() {}).then(function() {
				return api.applyIfDirty();
			}).then(function() {
				return api.ddnsSync(sectionId || '', true);
			}).then(function(r) {
				ui.hideModal();
				if (r && r.ok) {
					ui.addTimeLimitedNotification(null,
						E('p', _('同步完成：更新 ') + (r.updated || 0) + _(' 条，未变化跳过 ') + (r.skipped || 0) + _(' 条。')),
						3000, 'info');
				} else {
					ui.addNotification(null,
						E('p', _('同步失败：') + ((r && r.error) || _('请检查服务商密钥或域名配置'))),
						'danger');
				}
				return refreshLiveState(true);
			}).catch(function(err) {
				ui.hideModal();
				ui.addNotification(null, E('p', _('请求异常：') + (err.message || err)), 'danger');
			});
		};

		var makeTopBar = function(st) {
			return api.renderStatusBar(st, [
				E('button', {
					'type': 'button',
					'class': 'btn cbi-button cbi-button-action',
					'click': function() { runSync('', _('同步全部动态域名')); }
				}, _('立即同步全部'))
			]);
		};

		var renderDdnsLiveCell = function(section_id) {
			var st = (latestSt.ddns && latestSt.ddns[section_id]) || null;
			var badge = st
				? api.makeBadge(st.ok ? 'ok' : 'bad', st.ok ? (st.ipv6 || st.ipv4 || _('已同步')) : (st.message || _('失败')))
				: api.makeBadge('muted', _('未同步'));
			var btn = E('button', {
				'type': 'button',
				'class': 'btn cbi-button cbi-button-neutral',
				'style': 'padding:1px 8px;font-size:12px;',
				'click': function(ev) {
					ev.preventDefault();
					runSync(section_id, _('同步域名 — ') + (uci.get('lumen', section_id, 'name') || section_id));
				}
			}, _('同步'));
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

		m = new form.Map('lumen', _('动态域名'),
			_('自动检测公网 IPv6 (AAAA) 与 IPv4 (A) 地址变更并实时更新至云解析服务商。'));

		var s = m.section(form.GridSection, 'ddns', _('解析规则'));
		s.addremove = true;
		s.anonymous = true;
		s.sortable = true;
		s.cloneable = true;
		s.filterrow = true;
		s.nodescriptions = true;
		s.addbtntitle = _('添加规则');
		s.modaltitle = function(section_id) {
			var nm = uci.get('lumen', section_id, 'name');
			return _('动态域名规则') + (nm ? (' — ' + nm) : '');
		};

		s.tab('basic', _('基本设置'));
		s.tab('ipv6', _('IPv6 设置'));
		s.tab('ipv4', _('IPv4 设置'));

		var o;

		o = s.taboption('basic', form.Flag, 'enabled', _('启用'));
		o.default = '1';
		o.editable = true;

		o = s.taboption('basic', form.Value, 'name', _('名称'));
		o.placeholder = 'Home-IPv6';
		o.rmempty = false;

		o = s.taboption('basic', form.ListValue, 'provider', _('DNS 服务商'));
		api.DNS_PROVIDERS.forEach(function(p) { o.value(p[0], p[1]); });
		o.default = 'cloudflare';
		o.textvalue = function(section_id) {
			return api.providerLabel(uci.get('lumen', section_id, 'provider'));
		};

		o = s.taboption('basic', form.DynamicList, 'domain', _('域名'),
			_('支持多个子域名或泛域名（如 nas.example.com、*.example.com）。'));
		o.placeholder = 'nas.example.com';
		o.rmempty = false;
		o.textvalue = function(section_id) {
			var list = api.toArrayClean(uci.get('lumen', section_id, 'domain'));
			return list.length ? E('var', {}, list.join(', ')) : E('em', _('未设置'));
		};

		o = s.option(form.DummyValue, '_stack_col', _('记录类型'));
		o.modalonly = false;
		o.textvalue = function(section_id) {
			var v6 = uci.get('lumen', section_id, 'ipv6_enable') !== '0';
			var v4 = uci.get('lumen', section_id, 'ipv4_enable') === '1';
			var out = [];
			if (v6) out.push(api.makeBadge('ok', 'AAAA'));
			if (v4) out.push(api.makeBadge('info', 'A'));
			if (!out.length) out.push(api.makeBadge('warn', _('未选')));
			return E('div', { 'style': 'display:flex;gap:4px;flex-wrap:wrap;' }, out);
		};

		o = s.taboption('basic', form.Value, 'api_id', _('API ID / 账户'),
			_('阿里云填 AccessKey ID；腾讯云填 SecretId；DNSPod 国内版填 ID；Cloudflare 使用 API Token 时留空。'));
		o.optional = true;
		o.modalonly = true;

		o = s.taboption('basic', form.Value, 'api_secret', _('API Token / 密钥'));
		o.password = true;
		o.optional = true;
		o.modalonly = true;

		o = s.taboption('basic', form.Value, 'ext_param', _('扩展参数 / Callback URL'),
			_('可选：Cloudflare 填 Zone ID；Vercel 填 teamId；EdgeOne 国际站填 intl；Callback 模式填回调 URL。'));
		o.optional = true;
		o.modalonly = true;

		o = s.taboption('basic', form.DummyValue, '_cb_tpl', _('Callback 模板'));
		o.modalonly = true;
		o.depends('provider', 'callback');
		o.renderWidget = function(section_id) {
			var btns = api.CALLBACK_TEMPLATES.map(function(tpl) {
				return E('button', {
					'type': 'button',
					'class': 'btn cbi-button cbi-button-neutral',
					'style': 'padding:1px 8px;font-size:12px;',
					'click': function(ev) {
						ev.preventDefault();
						var inputEl = document.getElementById('widget.cbid.lumen.' + section_id + '.ext_param');
						if (inputEl) {
							inputEl.value = tpl.url;
							inputEl.dispatchEvent(new Event('change', { bubbles: true }));
						}
					}
				}, tpl.label);
			});
			return E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px;' }, btns);
		};

		o = s.taboption('basic', form.Value, 'ttl', _('TTL (秒)'));
		o.datatype = 'uinteger';
		o.default = '120';
		o.modalonly = true;

		/* IPv6 Tab */
		o = s.taboption('ipv6', form.Flag, 'ipv6_enable', _('启用 IPv6 (AAAA 记录)'),
			_('自动过滤 PPPoE 重拨残留的 deprecated 旧前缀，仅选取有效 2000::/3 公网单播地址。'));
		o.default = '1';
		o.modalonly = true;

		o = s.taboption('ipv6', form.ListValue, 'ipv6_source', _('地址来源'));
		o.value('iface', _('网卡接口读取 (推荐)'));
		o.value('url', _('外部 URL 探测'));
		o.value('cmd', _('自定义脚本命令'));
		o.default = 'iface';
		o.modalonly = true;
		o.depends('ipv6_enable', '1');

		o = s.taboption('ipv6', form.Value, 'ipv6_iface', _('读取接口'));
		api.populateIfaceChoices(o, latestSt, true);
		o.default = 'auto';
		o.modalonly = true;
		o.depends({ ipv6_enable: '1', ipv6_source: 'iface' });

		o = s.taboption('ipv6', form.Value, 'ipv6_url', _('探测 URL'));
		o.optional = true;
		o.placeholder = '6.ipw.cn';
		o.modalonly = true;
		o.depends({ ipv6_enable: '1', ipv6_source: 'url' });

		o = s.taboption('ipv6', form.Value, 'ipv6_cmd', _('获取命令'),
			_('仅限管理员配置：以系统权限在隔离句柄与 8 秒超时约束下执行，提取首个公网 IPv6 地址（最长 256 字符）。'));
		o.optional = true;
		o.modalonly = true;
		o.maxlength = 256;
		o.depends({ ipv6_enable: '1', ipv6_source: 'cmd' });

		/* IPv4 Tab */
		o = s.taboption('ipv4', form.Flag, 'ipv4_enable', _('启用 IPv4 (A 记录)'),
			_('宽带无公网 IPv4（如 100.64.0.0/10 大内网）时请保持关闭，以免外部双栈客户端误连不可达地址。'));
		o.default = '0';
		o.modalonly = true;

		o = s.taboption('ipv4', form.ListValue, 'ipv4_source', _('地址来源'));
		o.value('iface', _('网卡接口读取'));
		o.value('url', _('外部 URL 探测'));
		o.value('cmd', _('自定义脚本命令'));
		o.default = 'iface';
		o.modalonly = true;
		o.depends('ipv4_enable', '1');

		o = s.taboption('ipv4', form.Value, 'ipv4_iface', _('读取接口'));
		api.populateIfaceChoices(o, latestSt, false);
		o.default = 'wan';
		o.modalonly = true;
		o.depends({ ipv4_enable: '1', ipv4_source: 'iface' });

		o = s.taboption('ipv4', form.Value, 'ipv4_url', _('探测 URL'));
		o.optional = true;
		o.placeholder = '4.ipw.cn';
		o.modalonly = true;
		o.depends({ ipv4_enable: '1', ipv4_source: 'url' });

		o = s.taboption('ipv4', form.Value, 'ipv4_cmd', _('获取命令'),
			_('仅限管理员配置：以系统权限在隔离句柄与 8 秒超时约束下执行，提取首个公网 IPv4 地址（最长 256 字符）。'));
		o.optional = true;
		o.modalonly = true;
		o.maxlength = 256;
		o.depends({ ipv4_enable: '1', ipv4_source: 'cmd' });

		o = s.option(form.DummyValue, '_ddns_live', _('状态'));
		o.modalonly = false;
		o.textvalue = renderDdnsLiveCell;

		return m.render().then(function(formEl) {
			api.normalizeAddButtons(formEl);
			return E('div', {}, [ topHost, formEl ]);
		});
	}
});
