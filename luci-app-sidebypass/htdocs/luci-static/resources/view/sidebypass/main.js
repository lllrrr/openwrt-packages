'use strict';
'require view';
'require form';
'require fs';
'require poll';
'require ui';

function getStatus() {
	return fs.exec('/usr/bin/sidebypass-status').then(function (r) {
		return (r.stdout || '').trim();
	}).catch(function () { return 'unknown'; });
}

function getLog() {
	return L.resolveDefault(fs.read('/tmp/sidebypass.log'), '(暂无日志)');
}

function statusHTML(s) {
	if (s === 'running')
		return E('b', { 'style': 'color:green' }, _('运行中'));
	if (s === 'stopped')
		return E('b', { 'style': 'color:red' }, _('未运行'));
	return E('b', {}, _('未知'));
}

function svc(action) {
	return fs.exec('/etc/init.d/sidebypass', [ action ]).then(function () {
		ui.addNotification(null, E('p', _('已执行：') + action + _('（后台处理中，请稍后在日志中查看结果）')), 'info');
	}).catch(function (e) {
		ui.addNotification(null, E('p', _('执行失败：') + e.message), 'danger');
	});
}

return view.extend({
	load: function () {
		return Promise.all([ getStatus(), getLog() ]);
	},

	handleSaveApply: function (ev) {
		return this.handleSave(ev).then(function () {
			return fs.exec('/sbin/uci', [ 'commit', 'sidebypass' ]);
		}).then(function () {
			return fs.exec('/etc/init.d/sidebypass', [ 'restart' ]);
		}).then(function () {
			/* 已用 uci commit 提交，刷新 LuCI 顶部“未保存的更改”指示，避免残留二次确认 */
			try { if (ui.changes && ui.changes.init) return ui.changes.init(); } catch (e) {}
		}).then(function () {
			ui.addNotification(null, E('p', _('配置已保存并重新应用，请查看下方日志。')), 'info');
		});
	},

	render: function (data) {
		var m, s, o;

		m = new form.Map('sidebypass', _('旁路由分流'),
			_('国内地址表中的目标直接走主路由，其余流量转发到旁路由；白名单客户端始终不走旁路由。' +
			  '本功能运行在主路由上，使用 nftables + 策略路由实现，同时支持 IPv4 / IPv6。'));

		s = m.section(form.NamedSection, 'main', 'sidebypass', _('运行状态'));
		s.anonymous = true;

		o = s.option(form.DummyValue, '_status', _('当前状态'));
		o.rawhtml = true;
		o.cfgvalue = function () {
			return E('span', { 'id': 'sb_status' }, statusHTML(data[0]));
		};

		o = s.option(form.Button, '_restart', _('手动操作'));
		o.inputtitle = _('重新应用 / 更新地址表');
		o.inputstyle = 'apply';
		o.onclick = function () { return svc('restart'); };

		o = s.option(form.Button, '_stop', ' ');
		o.inputtitle = _('停止分流');
		o.inputstyle = 'reset';
		o.onclick = function () { return svc('stop'); };

		s = m.section(form.NamedSection, 'main', 'sidebypass', _('基本设置'));
		s.anonymous = true;
		s.tab('basic', _('常规'));
		s.tab('wl', _('白名单'));
		s.tab('adv', _('高级'));

		o = s.taboption('basic', form.Flag, 'enabled', _('启用'));
		o.rmempty = false;

		o = s.taboption('basic', form.Value, 'gateway_ip', _('旁路由 IP 地址'));
		o.datatype = 'ip4addr';
		o.placeholder = '192.168.5.209';
		o.rmempty = false;

		o = s.taboption('basic', form.Flag, 'auto_update', _('定时更新地址表'),
			_('每天定时重新下载国内 IP 地址表并重新应用规则。'));
		o.rmempty = false;

		o = s.taboption('basic', form.ListValue, 'update_hour', _('更新时间（整点）'));
		for (var i = 0; i < 24; i++)
			o.value(String(i), i + ':00');
		o.default = '4';
		o.depends('auto_update', '1');

		o = s.taboption('wl', form.DynamicList, 'whitelist_v4', _('IPv4 白名单'),
			_('这些客户端不走旁路由。支持单个 IP 或 CIDR，例如 192.168.5.13 或 192.168.5.0/28。' +
			  '建议包含旁路由自身与不需要分流的设备。'));
		o.datatype = 'ipmask4';
		o.placeholder = '192.168.5.13';

		o = s.taboption('wl', form.DynamicList, 'whitelist_v6', _('IPv6 白名单'),
			_('IPv6 客户端地址或前缀（可留空）。'));
		o.datatype = 'ipmask6';

		o = s.taboption('adv', form.Value, 'lan_iface', _('LAN 接口'),
			_('用于查找旁路由 IPv6 link-local 地址，默认 br-lan。'));
		o.placeholder = 'br-lan';
		o.rmempty = false;

		o = s.taboption('adv', form.Value, 'url_v4', _('IPv4 地址表源'),
			_('每行一个 CIDR 的文本文件 URL。'));
		o.rmempty = false;

		o = s.taboption('adv', form.Value, 'url_v6', _('IPv6 地址表源'));
		o.rmempty = false;

		return m.render().then(function (node) {
			/* 日志框放在表单之外，占满整行宽度 */
			node.appendChild(E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, _('运行日志')),
				E('textarea', {
					'id': 'sb_log', 'readonly': 'readonly', 'wrap': 'off',
					'style': 'display:block;box-sizing:border-box;width:100%;min-height:420px;' +
						'font-family:monospace;font-size:12px;resize:vertical'
				}, data[1])
			]));
			poll.add(function () {
				return Promise.all([ getStatus(), getLog() ]).then(function (r) {
					var st = document.getElementById('sb_status');
					var lg = document.getElementById('sb_log');
					if (st) st.replaceChildren(statusHTML(r[0]));
					if (lg) { lg.value = r[1]; lg.scrollTop = lg.scrollHeight; }
				});
			}, 5);
			return node;
		});
	}
});
