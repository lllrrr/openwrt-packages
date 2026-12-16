'use strict';
'require view';
'require dom';
'require poll';
'require uci';
'require form';
'require lumen.api as api';

var MODE_LABELS = {
	'v6_to_v4': _('IPv6 -> 内网 IPv4 (splice 零拷贝)'),
	'dual_to_v4': _('双栈 -> 内网 IPv4 (splice 零拷贝)'),
	'nft_v4': _('纯 nftables IPv4 DNAT (硬件流表)'),
	'nft_v6': _('纯 nftables IPv6 直通 / 后缀掩码'),
	'v4_to_v6': _('IPv4 -> IPv6 (跨栈转发)')
};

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
		var topHost = E('div', {}, [ api.renderStatusBar(latestSt) ]);
		var pollBusy = false;
		var lastSig = api.statusSignature(latestSt);

		var renderPortCell = function(section_id) {
			var pr = (uci.get('lumen', section_id, 'proto') || 'tcp').toUpperCase();
			var lp = uci.get('lumen', section_id, 'listen_port') || '-';
			var mval = uci.get('lumen', section_id, 'mode') || 'v6_to_v4';
			var en = uci.get('lumen', section_id, 'enabled') !== '0';
			var nodes = [ E('var', { 'style': 'margin-right:4px;' }, pr + ' :' + lp) ];

			if (!en) {
				nodes.push(api.makeBadge('muted', _('已停用')));
			} else if (mval.indexOf('nft_') === 0) {
				nodes.push(api.makeBadge(latestSt.nft_active ? 'ok' : 'warn',
					latestSt.nft_active ? _('内核生效') : _('待应用')));
			} else if (String(lp).indexOf('-') === -1 && String(lp).indexOf(',') === -1) {
				var bi = api.findBindInfo(latestSt, 'relay', lp, null);
				if (bi && !bi.ok)
					nodes.push(api.makeBadge('bad', _('端口冲突')));
				else if (bi && bi.ok)
					nodes.push(api.makeBadge('ok', _('监听中')));
				else
					nodes.push(api.makeBadge('warn', _('待应用')));
			}
			return E('div', { 'style': 'display:flex;align-items:center;flex-wrap:wrap;gap:4px;' }, nodes);
		};

		var refreshLive = function() {
			return api.status().then(function(st) {
				if (!st) return;
				var sig = api.statusSignature(st);
				latestSt = st;
				if (sig === lastSig) return;
				lastSig = sig;
				dom.content(topHost, api.renderStatusBar(st));
				if (!document.querySelector('body.modal-overlay-active')) {
					document.querySelectorAll('td[data-name="_lport_col"]').forEach(function(td) {
						var tr = td.closest('tr[data-sid]');
						if (tr)
							dom.content(td, renderPortCell(tr.getAttribute('data-sid')));
					});
				}
			}).catch(function() {});
		};

		var onVisChange = function() {
			if (!document.body.contains(topHost)) {
				document.removeEventListener('visibilitychange', onVisChange);
				return;
			}
			if (!document.hidden && !pollBusy) {
				pollBusy = true;
				refreshLive().finally(function() { pollBusy = false; });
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
			return refreshLive().finally(function() { pollBusy = false; });
		}, 10);

		var m = new form.Map('lumen', _('端口转发'),
			_('支持公网 IPv6 至内网 IPv4 零拷贝桥接及纯 nftables 内核转发（保留 NPU 硬件流表加速）。'));

		var s = m.section(form.GridSection, 'portfwd', _('转发规则'));
		s.addremove = true;
		s.anonymous = true;
		s.sortable = true;
		s.cloneable = true;
		s.filterrow = true;
		s.nodescriptions = true;
		s.addbtntitle = _('添加规则');
		s.modaltitle = function(section_id) {
			var nm = uci.get('lumen', section_id, 'name');
			return _('端口转发规则') + (nm ? (' — ' + nm) : '');
		};

		s.tab('rule', _('基本设置'));
		s.tab('acl', _('访问控制'));

		var o;

		o = s.taboption('rule', form.Flag, 'enabled', _('启用'));
		o.default = '1';
		o.editable = true;

		o = s.taboption('rule', form.Value, 'name', _('名称'));
		o.placeholder = 'RDP-PC';
		o.rmempty = false;

		o = s.taboption('rule', form.ListValue, 'mode', _('转发模式'));
		Object.keys(MODE_LABELS).forEach(function(k) {
			o.value(k, MODE_LABELS[k]);
		});
		o.default = 'v6_to_v4';
		o.textvalue = function(section_id) {
			var mval = uci.get('lumen', section_id, 'mode') || 'v6_to_v4';
			return api.makeBadge(mval.indexOf('nft_') === 0 ? 'info' : 'ok', MODE_LABELS[mval] || mval);
		};

		o = s.taboption('rule', form.ListValue, 'proto', _('协议'));
		o.value('tcp', 'TCP');
		o.value('udp', 'UDP');
		o.value('tcp+udp', 'TCP + UDP');
		o.default = 'tcp';
		o.modalonly = true;

		o = s.taboption('rule', form.Value, 'listen_port', _('外部端口'),
			_('支持单端口 (13389)、多端口 (8081,8082) 或连续端口段 (5000-5010)。'));
		o.placeholder = '13389';
		o.rmempty = false;
		o.modalonly = true;

		o = s.option(form.DummyValue, '_lport_col', _('外部端口'));
		o.modalonly = false;
		o.textvalue = renderPortCell;

		o = s.taboption('rule', form.Value, 'target_ip', _('内部目标地址'),
			_('可直接从下拉列表选择局域网设备 IPv4，或手动输入目标地址（纯 nftables IPv6 模式支持 ::后缀掩码）。'));
		api.populateHostChoices(o, latestSt);
		o.placeholder = '192.168.1.20';
		o.rmempty = false;
		o.modalonly = true;

		o = s.taboption('rule', form.Value, 'target_port', _('内部目标端口'),
			_('留空则与外部端口保持 1:1 同端口映射；端口段模式下代表内部起始端口。'));
		o.datatype = 'port';
		o.optional = true;
		o.placeholder = _('同外部端口');
		o.modalonly = true;

		o = s.option(form.DummyValue, '_dst_col', _('内部目标'));
		o.modalonly = false;
		o.textvalue = function(section_id) {
			var tip = uci.get('lumen', section_id, 'target_ip') || '-';
			var tp = uci.get('lumen', section_id, 'target_port') || uci.get('lumen', section_id, 'listen_port') || '-';
			return E('var', {}, tip + (String(tip).indexOf('::') === 0 ? '' : (':' + tp)));
		};

		o = s.taboption('rule', form.Flag, 'open_fw', _('自动放行防火墙'));
		o.default = '1';
		o.modalonly = true;

		o = s.option(form.DummyValue, '_acl_col', _('访问控制'));
		o.modalonly = false;
		o.textvalue = function(section_id) {
			return api.renderAclSummaryBadge(section_id, null);
		};

		o = s.taboption('acl', form.ListValue, 'acl_mode', _('来源 IP 过滤'),
			_('同时在内核 nftables input_acl / forward_acl 链与用户态转发器精确生效，不影响局域网正常出站流量。'));
		o.value('none', _('不限制来源 IP'));
		o.value('allow', _('白名单模式（仅放行下方网段，其余内核级丢弃）'));
		o.value('deny', _('黑名单模式（内核级丢弃下方网段）'));
		o.default = 'none';
		o.modalonly = true;

		o = s.taboption('acl', form.DummyValue, '_acl_presets', _('快捷网段'));
		o.modalonly = true;
		o.depends('acl_mode', 'allow');
		o.depends('acl_mode', 'deny');
		o.renderWidget = function(section_id) {
			return api.renderAclPresetButtons(section_id, latestSt);
		};

		o = s.taboption('acl', form.DynamicList, 'acl_cidr', _('IP / CIDR 列表'));
		o.placeholder = '192.168.0.0/16';
		o.modalonly = true;
		o.depends('acl_mode', 'allow');
		o.depends('acl_mode', 'deny');

		return m.render().then(function(formEl) {
			api.normalizeAddButtons(formEl);
			return E('div', {}, [ topHost, formEl ]);
		});
	}
});
