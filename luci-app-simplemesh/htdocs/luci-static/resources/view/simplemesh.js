'use strict';
'require view';
'require form';
'require uci';
'require fs';

function parseStatus(res) {
	if (!res || res.code !== 0 || !res.stdout)
		return { wpad_type: 'unknown', wpad_pkg: '', interfaces: [] };

	try {
		return JSON.parse(res.stdout);
	} catch (e) {
		return { wpad_type: 'unknown', wpad_pkg: '', interfaces: [] };
	}
}

function formatBand(band) {
	switch (band) {
	case '2g':
		return '2.4 GHz';
	case '5g':
		return '5 GHz';
	case '6g':
		return '6 GHz';
	default:
		return _('未知频段');
	}
}

function formatActiveState(iface) {
	var protocols = [];
	if (iface.active_11r)
		protocols.push('802.11r');
	if (iface.active_11k)
		protocols.push('802.11k');
	if (iface.active_11v)
		protocols.push('802.11v');

	if (protocols.length === 0)
		return E('span', { 'style': 'color:#888;' }, _('未启用'));

	var suffix = '';
	if (!iface.active_11r && iface.band === '2g' && (iface.active_11k || iface.active_11v))
		suffix = _('（2.4G 兼容模式）');
	else if (!iface.active_11r && !iface.supports_11r)
		suffix = _('（无密码/OWE 不适用 11r）');

	var text = _('已启用') + ' (' + protocols.join(' / ') + ')' + suffix;
	return E('span', { 'style': 'color:#2e7d32;font-weight:600;' }, text);
}

function renderStatusContent(status) {
	var children = [];

	if (status.wpad_type === 'basic') {
		children.push(E('div', { 'class': 'alert-message warning' }, [
			E('h4', {}, _('检测到精简版无线认证组件：') + (status.wpad_pkg || 'wpad-basic')),
			E('p', {}, _('精简版 wpad-basic 缺少完整的 802.11k/v 支持，部分漫游特性可能无法生效。建议通过 SSH 替换为完整版（如 wpad-mbedtls 或 wpad-openssl）：')),
			E('pre', { 'style': 'margin:6px 0 0 0;padding:8px;overflow-x:auto;' },
				'opkg update && opkg remove wpad-basic* && opkg install wpad-mbedtls')
		]));
	} else if (status.wpad_type === 'missing') {
		children.push(E('div', { 'class': 'alert-message warning' }, [
			E('h4', {}, _('未检测到完整版 wpad / hostapd')),
			E('p', {}, _('当前系统未检测到 wpad 完整包，请确认已安装 wpad-mbedtls、wpad-openssl 或 wpad-wolfssl 以支持 802.11k/v/r。'))
		]));
	} else if (status.wpad_type === 'full') {
		children.push(E('div', { 'class': 'alert-message notice' }, [
			E('strong', {}, _('无线组件就绪：')),
			E('span', {}, _('已安装完整版 ') + (status.wpad_pkg || 'wpad') + _('，完整支持 802.11k / 802.11v / 802.11r。'))
		]));
	}

	var rows = [];
	var ifaces = Array.isArray(status.interfaces) ? status.interfaces : [];

	if (ifaces.length === 0) {
		rows.push(E('tr', { 'class': 'tr' }, [
			E('td', { 'class': 'td center', 'colspan': '5' }, _('未检测到已启用的 AP 模式无线接口'))
		]));
	} else {
		ifaces.forEach(function(iface) {
			var ifaceLabel = (iface.device || iface.section || '-') + ' · ' + formatBand(iface.band);
			if (iface.device_disabled)
				ifaceLabel += ' ' + _('（射频已禁用）');

			var encLabel = iface.encryption || 'none';
			if (!iface.supports_11r)
				encLabel += ' ' + _('（不支持 11r）');

			var mdDisplay = iface.supports_11r
				? E('code', {}, iface.mobility_domain || '-')
				: E('span', { 'style': 'color:#888;' }, '-');

			rows.push(E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td' }, ifaceLabel),
				E('td', { 'class': 'td' }, E('strong', {}, iface.ssid || '-')),
				E('td', { 'class': 'td' }, encLabel),
				E('td', { 'class': 'td' }, mdDisplay),
				E('td', { 'class': 'td' }, formatActiveState(iface))
			]));
		});
	}

	children.push(E('div', { 'class': 'cbi-section' }, [
		E('h3', {}, _('受管无线接口与漫游域（Mobility Domain）')),
		E('div', { 'class': 'cbi-section-descr' },
			_('Mobility Domain 根据 SSID 自动生成，局域网内多台路由器保持相同 SSID、密码和加密方式即可自动协同漫游。')),
		E('table', { 'class': 'table cbi-section-table' }, [
			E('tr', { 'class': 'tr table-titles' }, [
				E('th', { 'class': 'th' }, _('无线接口 / 频段')),
				E('th', { 'class': 'th' }, _('Wi-Fi 名称 (SSID)')),
				E('th', { 'class': 'th' }, _('加密方式')),
				E('th', { 'class': 'th' }, _('Mobility Domain')),
				E('th', { 'class': 'th' }, _('当前生效状态'))
			])
		].concat(rows))
	]));

	return children;
}

return view.extend({
	load: function() {
		return Promise.all([
			uci.load('simplemesh'),
			fs.exec('/usr/bin/simplemesh-apply', ['status'])
		]);
	},

	render: function(data) {
		var status = parseStatus(data[1]);
		var m, s, o;

		if (!uci.get('simplemesh', 'global'))
			uci.add('simplemesh', 'simplemesh', 'global');

		m = new form.Map('simplemesh', _('简单Mesh'),
			_('自动为所有已启用的 AP 无线接口配置 802.11r / 802.11k / 802.11v 协议，实现多路由器无缝漫游。'));

		s = m.section(form.NamedSection, 'global', 'simplemesh');
		s.anonymous = true;
		s.addremove = false;

		s.tab('basic', _('基本设置'));
		s.tab('advanced', _('高级选项'));

		o = s.taboption('basic', form.Flag, 'enabled', _('启用简单Mesh'),
			_('开启并点击“保存并应用”后，将自动为所有已启用的 AP 接口写入漫游参数并重载无线；关闭后将自动清理漫游参数。'));
		o.default = '0';
		o.rmempty = false;

		o = s.taboption('advanced', form.Flag, 'ieee80211r', _('启用 802.11r（快速漫游 FT）'),
			_('大幅缩短客户端在多台路由器间切换时的认证握手时间（需要 WPA2/WPA3 加密）。'));
		o.default = '1';
		o.rmempty = false;

		o = s.taboption('advanced', form.Flag, 'r_5g_only', _('仅 5GHz/6GHz 开启 802.11r（老设备兼容）'),
			_('开启后仅对 5GHz / 6GHz 频段启用 802.11r，2.4GHz 频段仅启用 802.11k/v，可解决部分早期智能插座、摄像头连不上网的问题。'));
		o.default = '0';
		o.rmempty = false;
		o.depends('ieee80211r', '1');

		o = s.taboption('advanced', form.Flag, 'ft_over_ds', _('启用 FT over DS'),
			_('通过有线分布式系统转发漫游认证帧；默认关闭（Over-the-Air 无线空口方式）对大多数手机和电脑兼容性更好。'));
		o.default = '0';
		o.rmempty = false;
		o.depends('ieee80211r', '1');

		o = s.taboption('advanced', form.Flag, 'ieee80211k', _('启用 802.11k（邻居报告 RRM）'),
			_('向终端提供周边同 SSID 接入点列表与信标测量，协助终端提前发现更优信号源。'));
		o.default = '1';
		o.rmempty = false;

		o = s.taboption('advanced', form.Flag, 'ieee80211v', _('启用 802.11v（BSS 过渡管理 WNM）'),
			_('允许路由器在信号较弱时主动引导终端切换至更合适的 AP，改善粘滞终端问题。'));
		o.default = '1';
		o.rmempty = false;

		var statusBox = E('div', { 'id': 'simplemesh-status-box' }, renderStatusContent(status));

		return m.render().then(function(formEl) {
			return E('div', {}, [
				statusBox,
				formEl
			]);
		});
	},

	handleSaveApply: function(ev, mode) {
		return this.super('handleSaveApply', [ev, mode]).then(function() {
			window.setTimeout(function() {
				fs.exec('/usr/bin/simplemesh-apply', ['status']).then(function(res) {
					var box = document.getElementById('simplemesh-status-box');
					if (!box)
						return;
					var status = parseStatus(res);
					box.replaceChildren.apply(box, renderStatusContent(status));
				}).catch(function() {});
			}, 900);
		});
	}
});
