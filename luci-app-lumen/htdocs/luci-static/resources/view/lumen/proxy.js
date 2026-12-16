'use strict';
'require view';
'require dom';
'require poll';
'require uci';
'require form';
'require lumen.api as api';

function buildExternalUrl(domItem, pubV6, tls, port, pathPfx) {
	var hostPart = '';
	if (domItem && domItem !== '*' && domItem.indexOf('*') === -1)
		hostPart = domItem;
	else if (pubV6)
		hostPart = '[' + pubV6 + ']';
	else
		return null;

	var scheme = tls ? [ 'https', '://' ].join('') : [ 'http', '://' ].join('');
	var defPort = tls ? '443' : '80';
	var p = String(port || '');
	var pfx = (pathPfx && pathPfx.charAt(0) === '/') ? pathPfx : '/';
	return scheme + hostPart + (p && p !== defPort ? (':' + p) : '') + pfx;
}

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

		var renderListenCell = function(section_id) {
			var port = uci.get('lumen', section_id, 'listen_port') || '-';
			var tls = uci.get('lumen', section_id, 'tls') !== '0';
			var fam = uci.get('lumen', section_id, 'listen_family') || 'dual';
			var en = uci.get('lumen', section_id, 'enabled') !== '0';
			var famTxt = fam === 'ipv6' ? '[::]' : (fam === 'ipv4' ? '0.0.0.0' : '*');
			var protoBadge = api.makeBadge(tls ? 'ok' : 'info', (tls ? 'HTTPS ' : 'HTTP ') + famTxt + ':' + port);

			var stateBadge;
			if (!en) {
				stateBadge = api.makeBadge('muted', _('已停用'));
			} else {
				var bi = api.findBindInfo(latestSt, 'proxy', port, 'tcp');
				if (bi && bi.ok)
					stateBadge = api.makeBadge('ok', _('监听中'));
				else if (bi && !bi.ok)
					stateBadge = api.makeBadge('bad', _('冲突: ') + (bi.error || 'in use'));
				else
					stateBadge = api.makeBadge('warn', _('待应用'));
			}
			return E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:4px;align-items:center;' }, [ protoBadge, stateBadge ]);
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
					document.querySelectorAll('td[data-name="_listen_col"]').forEach(function(td) {
						var tr = td.closest('tr[data-sid]');
						if (tr)
							dom.content(td, renderListenCell(tr.getAttribute('data-sid')));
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

		var m = new form.Map('lumen', _('反向代理'),
			_('基于 SNI 分流将内网 IPv4 / IPv6 Web 服务发布至公网端口，支持 WebSocket、IP/网段黑白名单与路径改写。'));

		var s = m.section(form.GridSection, 'proxy', _('代理规则'));
		s.addremove = true;
		s.anonymous = true;
		s.sortable = true;
		s.cloneable = true;
		s.filterrow = true;
		s.nodescriptions = true;
		s.addbtntitle = _('添加规则');
		s.modaltitle = function(section_id) {
			var nm = uci.get('lumen', section_id, 'name');
			return _('反向代理规则') + (nm ? (' — ' + nm) : '');
		};

		s.tab('route', _('基本设置'));
		s.tab('acl', _('访问控制'));
		s.tab('advanced', _('高级设置'));

		var o;

		o = s.taboption('route', form.Flag, 'enabled', _('启用'));
		o.default = '1';
		o.editable = true;

		o = s.taboption('route', form.Value, 'name', _('名称'));
		o.placeholder = 'Home-NAS';
		o.rmempty = false;

		o = s.option(form.DummyValue, '_listen_col', _('监听端口'));
		o.modalonly = false;
		o.textvalue = renderListenCell;

		o = s.taboption('route', form.Value, 'listen_port', _('监听端口'),
			_('多条不同域名的规则可共用同一高位端口（如 8443），请避开路由器 Web 后台自身占用的 80 / 443。'));
		o.datatype = 'port';
		o.placeholder = '8443';
		o.rmempty = false;
		o.modalonly = true;

		o = s.taboption('route', form.ListValue, 'listen_family', _('监听地址族'));
		o.value('dual', _('IPv6 + IPv4 双栈'));
		o.value('ipv6', _('仅 IPv6 ([::])'));
		o.value('ipv4', _('仅 IPv4 (0.0.0.0)'));
		o.default = 'dual';
		o.modalonly = true;

		o = s.taboption('route', form.Flag, 'tls', _('启用 HTTPS (TLS)'),
			_('开启后自动按 SNI 域名匹配证书，且同一端口收到明文 HTTP 请求时自动 302 升级至 HTTPS。'));
		o.default = '1';
		o.modalonly = true;

		o = s.taboption('route', form.ListValue, 'cert_id', _('TLS 证书'));
		o.value('-', _('自动按访问域名 SNI 匹配 (推荐)'));
		uci.sections('lumen', 'cert', function(cs) {
			if (cs['.name'])
				o.value(cs['.name'], cs.name ? (cs.name + ' (' + cs['.name'] + ')') : cs['.name']);
		});
		o.default = '-';
		o.modalonly = true;
		o.depends('tls', '1');

		o = s.taboption('route', form.DynamicList, 'domain', _('前端域名'),
			_('留空代表通配符 *（匹配全部域名及公网 IPv6 地址直连）。'));
		o.placeholder = 'nas.example.com';
		o.optional = true;
		o.textvalue = function(section_id) {
			var list = api.toArrayClean(uci.get('lumen', section_id, 'domain'));
			var port = uci.get('lumen', section_id, 'listen_port');
			var tls = uci.get('lumen', section_id, 'tls') !== '0';
			var pfx = uci.get('lumen', section_id, 'path_prefix') || '/';

			if (!list.length || (list.length === 1 && list[0] === '*')) {
				var directUrl = buildExternalUrl('*', latestSt.public_ipv6, tls, port, pfx);
				if (directUrl) {
					return E('a', {
						'href': directUrl,
						'target': '_blank',
						'rel': 'noreferrer',
						'style': 'font-family:monospace;text-decoration:underline;'
					}, _('* (公网 IPv6 直连)'));
				}
				return api.makeBadge('info', _('* (通配全部)'));
			}

			var firstUrl = buildExternalUrl(list[0], latestSt.public_ipv6, tls, port, pfx);
			var labelTxt = list.join(', ') + (pfx !== '/' ? (' ' + pfx) : '');
			if (firstUrl) {
				return E('a', {
					'href': firstUrl,
					'target': '_blank',
					'rel': 'noreferrer',
					'style': 'font-family:monospace;text-decoration:underline;'
				}, labelTxt);
			}
			return E('var', {}, labelTxt);
		};

		o = s.taboption('route', form.ListValue, 'mode', _('转发模式'));
		o.value('proxy', _('反向代理至内网目标'));
		o.value('redirect', _('HTTP 301 / 302 重定向'));
		o.default = 'proxy';
		o.modalonly = true;

		o = s.taboption('route', form.Value, 'backend_url', _('后端目标地址'),
			_('格式：IP:端口（如 192.168.1.10:5000）；若内网目标启用了 HTTPS，请加 https 前缀。'));
		o.placeholder = '192.168.1.10:5000';
		o.modalonly = true;
		o.depends('mode', 'proxy');

		o = s.taboption('route', form.DummyValue, '_lan_hosts_pick', _('局域网设备快选'));
		o.modalonly = true;
		o.depends('mode', 'proxy');
		o.renderWidget = function(section_id) {
			return api.renderLanHostQuickFill(section_id, 'backend_url', latestSt, true);
		};

		o = s.taboption('route', form.Value, 'redirect_target', _('重定向目标 URL'),
			_('支持模板变量 {scheme}、{host}、{uri}。'));
		o.placeholder = '{scheme}://{host}:8443{uri}';
		o.modalonly = true;
		o.depends('mode', 'redirect');

		o = s.taboption('route', form.ListValue, 'redirect_code', _('状态码'));
		o.value('301', '301 Moved Permanently');
		o.value('302', '302 Found');
		o.default = '301';
		o.modalonly = true;
		o.depends('mode', 'redirect');

		o = s.taboption('route', form.Flag, 'open_fw', _('自动放行防火墙'));
		o.default = '1';
		o.modalonly = true;

		o = s.option(form.DummyValue, '_target_col', _('后端目标'));
		o.modalonly = false;
		o.textvalue = function(section_id) {
			var mode = uci.get('lumen', section_id, 'mode') || 'proxy';
			if (mode === 'redirect')
				return E('var', {}, (uci.get('lumen', section_id, 'redirect_code') || '301') + ' -> ' + (uci.get('lumen', section_id, 'redirect_target') || '-'));
			return E('var', {}, uci.get('lumen', section_id, 'backend_url') || '-');
		};

		o = s.option(form.DummyValue, '_acl_col', _('访问控制'));
		o.modalonly = false;
		o.textvalue = function(section_id) {
			return api.renderAclSummaryBadge(section_id, 'basic_auth');
		};

		/* Tab 2: Access Control (Whitelist / Blacklist + Basic Auth) */
		o = s.taboption('acl', form.ListValue, 'acl_mode', _('来源 IP 过滤'));
		o.value('none', _('不限制来源 IP'));
		o.value('allow', _('白名单模式（仅允许下方列表中的 IP / 网段）'));
		o.value('deny', _('黑名单模式（拒绝下方列表中的 IP / 网段）'));
		o.default = 'none';
		o.modalonly = true;

		o = s.taboption('acl', form.ListValue, 'acl_action', _('拦截动作'));
		o.value('403', _('返回 HTTP 403 Forbidden'));
		o.value('close', _('直接断开 TCP/TLS 连接'));
		o.default = '403';
		o.modalonly = true;
		o.depends('acl_mode', 'allow');
		o.depends('acl_mode', 'deny');

		o = s.taboption('acl', form.DummyValue, '_acl_presets', _('快捷网段'));
		o.modalonly = true;
		o.depends('acl_mode', 'allow');
		o.depends('acl_mode', 'deny');
		o.renderWidget = function(section_id) {
			return api.renderAclPresetButtons(section_id, latestSt);
		};

		o = s.taboption('acl', form.DynamicList, 'acl_cidr', _('IP / CIDR 列表'),
			_('支持单 IP 或 CIDR 网段（如 192.168.1.0/24、240e::/20）。'));
		o.placeholder = '192.168.0.0/16';
		o.modalonly = true;
		o.depends('acl_mode', 'allow');
		o.depends('acl_mode', 'deny');

		o = s.taboption('acl', form.Value, 'basic_auth', _('HTTP Basic 认证 (可选)'),
			_('格式为 用户名:口令（最长 160 字符），留空则不启用网页口令校验。'));
		o.optional = true;
		o.modalonly = true;
		o.maxlength = 160;
		o.validate = function(section_id, value) {
			if (!value)
				return true;
			var v = String(value).trim();
			if (v.length > 160)
				return _('用户名:口令 总长度不能超过 160 个字符');
			var idx = v.indexOf(':');
			if (idx <= 0)
				return _('格式必须为 用户名:口令（用户名不能为空）');
			return true;
		};

		/* Tab 3: Advanced Backend Settings */
		o = s.taboption('advanced', form.Value, 'host_override', _('回源 Host 策略'),
			_('默认留空透传前端 Host（适配群晖、飞牛、HomeAssistant、Alist）；反代路由器、光猫、qBittorrent 等校验 Host/Origin/Referer 的设备请选择 $backend。'));
		o.value('', _('透传前端 Host (默认)'));
		o.value('$backend', _('$backend — 改写 Host / Origin / Referer 为后端地址'));
		o.optional = true;
		o.modalonly = true;
		o.depends('mode', 'proxy');

		o = s.taboption('advanced', form.Flag, 'tls_insecure', _('跳过后端 TLS 证书验证'),
			_('后端使用自签 HTTPS 证书（如 PVE 8006、ESXi）时保持开启。'));
		o.default = '1';
		o.modalonly = true;
		o.depends('mode', 'proxy');

		o = s.taboption('advanced', form.Value, 'path_prefix', _('URL 路径前缀'),
			_('默认 / 匹配整站；填写如 /api 可实现同一域名按子路径分流。'));
		o.default = '/';
		o.placeholder = '/';
		o.modalonly = true;

		o = s.taboption('advanced', form.Flag, 'strip_prefix', _('回源时剥离路径前缀'),
			_('例如前缀设为 /qb 且开启剥离时，外网请求 /qb/login 将回源为 /login。'));
		o.default = '0';
		o.modalonly = true;
		o.depends('mode', 'proxy');

		o = s.taboption('advanced', form.DynamicList, 'custom_header', _('自定义回源请求头 (可选)'),
			_('按 Header-Name: Value 格式添加额外回源 HTTP 请求头。'));
		o.placeholder = 'X-Custom-Token: value';
		o.optional = true;
		o.modalonly = true;
		o.depends('mode', 'proxy');

		return m.render().then(function(formEl) {
			api.normalizeAddButtons(formEl);
			return E('div', {}, [ topHost, formEl ]);
		});
	}
});
