'use strict';
'require view';
'require form';
'require uci';
'require fs';
'require rpc';
'require ui';

var callApStatus = rpc.declare({
	object: 'simplemesh',
	method: 'status',
	expect: {}
});

var callApplyAp = rpc.declare({
	object: 'simplemesh',
	method: 'apply_ap',
	params: [ 'ipaddr', 'gateway', 'netmask', 'merge_wan' ],
	expect: {}
});

function parseStatus(res) {
	if (!res || res.code !== 0 || !res.stdout)
		return { wpad_type: 'unknown', wpad_pkg: '', interfaces: [] };

	try {
		return JSON.parse(res.stdout);
	} catch (e) {
		return { wpad_type: 'unknown', wpad_pkg: '', interfaces: [] };
	}
}

function isValidIPv4(ip) {
	if (typeof ip !== 'string' || !ip)
		return false;

	var parts = ip.split('.');
	if (parts.length !== 4)
		return false;

	for (var i = 0; i < 4; i++) {
		var p = parts[i];
		if (!/^(0|[1-9][0-9]*)$/.test(p))
			return false;
		var n = parseInt(p, 10);
		if (n < 0 || n > 255)
			return false;
	}
	return true;
}

function isValidNetmask(mask) {
	if (!isValidIPv4(mask))
		return false;
	if (mask === '0.0.0.0' || mask === '255.255.255.255')
		return false;

	var validOctets = {
		'255': true, '254': true, '252': true, '248': true,
		'240': true, '224': true, '192': true, '128': true, '0': true
	};
	var parts = mask.split('.');
	var seenNon255 = false;

	for (var i = 0; i < 4; i++) {
		var p = parts[i];
		if (!validOctets[p])
			return false;
		if (seenNon255 && p !== '0')
			return false;
		if (p !== '255')
			seenNon255 = true;
	}
	return true;
}

function inferGateway(ip) {
	if (!isValidIPv4(ip))
		return '';
	var parts = ip.split('.');
	return parts[0] + '.' + parts[1] + '.' + parts[2] + '.1';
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

function showStickyApSuccessModal(result) {
	var ip = result.ipaddr || '';
	var gw = result.gateway || '';
	var mask = result.netmask || '255.255.255.0';
	var newUrl = 'http://' + ip;
	var merged = result.merged_ports ? String(result.merged_ports).trim() : '';
	var backupDir = result.backup_dir || '/etc/simplemesh-ap-backup';
	var secondsLeft = 10;

	var countdownEl = E('strong', { 'style': 'color:#1d4ed8;' }, String(secondsLeft) + ' 秒');
	var statusHintEl = E('div', { 'style': 'margin-top:6px;font-size:0.92em;color:#555;' }, [
		_('请等待约 '),
		countdownEl,
		_(' 后点击上方新地址访问路由器管理后台。')
	]);

	var detailRows = [
		E('li', {}, [ _('新管理地址：'), E('a', { 'href': newUrl, 'style': 'font-weight:700;font-size:1.08em;' }, newUrl) ]),
		E('li', {}, [ _('主路由网关 / DNS：'), E('code', {}, gw) ]),
		E('li', {}, [ _('子网掩码：'), E('code', {}, mask) ])
	];

	if (result.merge_wan) {
		detailRows.push(E('li', {}, [
			_('网口合并：'),
			merged
				? E('span', {}, _('已删除 WAN 口，并将物理口 ') + merged + _(' 并入 br-lan（所有网口均可盲插）'))
				: E('span', {}, _('已执行 WAN 清理（当前所有网口均可作为 LAN 盲插）'))
		]));
	} else {
		detailRows.push(E('li', {}, _('网口合并：已禁用 WAN 口（未改动物理网口桥接）')));
	}

	detailRows.push(E('li', {}, [ _('原始配置备份：'), E('code', {}, backupDir) ]));

	ui.showModal(_('AP 模式切换指令已下发'), [
		E('div', { 'class': 'alert-message notice', 'style': 'margin-bottom:12px;' }, [
			E('strong', {}, _('正在切换为 AP 模式，当前连接即将断开，请勿关闭此窗口或刷新页面。'))
		]),
		E('ul', { 'style': 'line-height:1.8;margin:8px 0 12px 18px;' }, detailRows),
		E('p', { 'style': 'margin:8px 0;line-height:1.6;' },
			result.merge_wan
				? _('网线接法提示：切换完成后，本设备所有网口均为 LAN 口，您可将来自主路由 LAN 口的网线任意插入本设备任一网口（全口盲插）。')
				: _('网线接法提示：切换完成后，请将来自主路由 LAN 口的网线插入本设备的 LAN 口（切勿再插入 WAN 口）。')),
		statusHintEl,
		E('div', { 'class': 'right', 'style': 'margin-top:16px;' }, [
			E('a', {
				'class': 'btn cbi-button cbi-button-action',
				'href': newUrl
			}, _('前往新管理地址 ') + newUrl)
		])
	], 'cbi-modal');

	// 阻止按 Escape 误关此提示弹窗
	document.addEventListener('keydown', function(ev) {
		if (ev.key === 'Escape') {
			ev.preventDefault();
			ev.stopPropagation();
		}
	}, true);

	var timer = window.setInterval(function() {
		secondsLeft -= 1;
		if (secondsLeft <= 0) {
			window.clearInterval(timer);
			countdownEl.textContent = '0 秒';
			statusHintEl.replaceChildren(
				E('span', { 'style': 'color:#2e7d32;font-weight:600;' },
					_('配置应已生效，现在可以点击下方按钮访问新管理地址。'))
			);
		} else {
			countdownEl.textContent = String(secondsLeft) + ' 秒';
		}
	}, 1000);
}

function renderApModePanel(apStatus) {
	var children = [];
	var rpcReady = (apStatus !== null && typeof apStatus === 'object');
	var curIp = (rpcReady && apStatus.ipaddr) ? apStatus.ipaddr : '';
	var curGw = (rpcReady && apStatus.gateway) ? apStatus.gateway : '';
	var curMask = (rpcReady && apStatus.netmask) ? apStatus.netmask : '255.255.255.0';
	var isApMode = !!(rpcReady && apStatus.is_ap_mode);

	if (!rpcReady) {
		children.push(E('div', { 'class': 'alert-message warning' }, [
			E('h4', {}, _('未检测到 AP 模式后台服务（rpcd: simplemesh）')),
			E('p', {}, _('请确认 /usr/libexec/rpcd/simplemesh 已安装且具有执行权限，并在 SSH 中执行以下命令重启 rpcd：')),
			E('pre', { 'style': 'margin:6px 0 0 0;padding:8px;overflow-x:auto;' }, '/etc/init.d/rpcd restart')
		]));
	} else if (isApMode) {
		children.push(E('div', { 'class': 'alert-message notice' }, [
			E('strong', {}, _('当前已处于 AP 模式：')),
			E('span', {}, _('LAN IP ') + (curIp || '-') + _('，网关 ') + (curGw || '-') + _('，DHCP 服务已关闭，WAN 口已关闭/删除。')),
			apStatus.has_backup
				? E('div', { 'style': 'margin-top:4px;font-size:0.92em;' }, [
					_('原始路由配置备份路径：'),
					E('code', {}, '/etc/simplemesh-ap-backup/')
				])
				: ''
		]));
	}

	var wanStateText = '-';
	if (rpcReady) {
		if (!apStatus.wan_exists)
			wanStateText = _('已删除（全口盲插）');
		else if (apStatus.wan_disabled)
			wanStateText = _('已禁用') + (apStatus.wan_device ? ' (' + apStatus.wan_device + ')' : '');
		else
			wanStateText = _('运行中') + (apStatus.wan_device ? ' (' + apStatus.wan_device + ')' : '');
	}

	children.push(E('div', { 'class': 'cbi-section' }, [
		E('h3', {}, _('当前网络状态')),
		E('table', { 'class': 'table cbi-section-table' }, [
			E('tr', { 'class': 'tr' }, [
				E('th', { 'class': 'th', 'style': 'width:26%;' }, _('当前 LAN IP')),
				E('td', { 'class': 'td' }, curIp ? E('code', {}, curIp) : '-'),
				E('th', { 'class': 'th', 'style': 'width:24%;' }, _('子网掩码')),
				E('td', { 'class': 'td' }, rpcReady && apStatus.netmask ? E('code', {}, apStatus.netmask) : '-')
			]),
			E('tr', { 'class': 'tr' }, [
				E('th', { 'class': 'th' }, _('当前网关')),
				E('td', { 'class': 'td' }, curGw ? E('code', {}, curGw) : _('未设置')),
				E('th', { 'class': 'th' }, _('LAN DHCP 服务')),
				E('td', { 'class': 'td' }, rpcReady
					? (apStatus.dhcp_ignore
						? E('span', { 'style': 'color:#2e7d32;font-weight:600;' }, _('已关闭'))
						: _('运行中'))
					: '-')
			]),
			E('tr', { 'class': 'tr' }, [
				E('th', { 'class': 'th' }, _('WAN 口状态')),
				E('td', { 'class': 'td' }, wanStateText),
				E('th', { 'class': 'th' }, _('br-lan 网口')),
				E('td', { 'class': 'td' }, (rpcReady && apStatus.br_lan_ports)
					? E('code', {}, apStatus.br_lan_ports)
					: '-')
			])
		])
	]));

	children.push(E('div', { 'class': 'alert-message warning' }, [
		E('strong', {}, _('一键切换 AP 模式说明（防误触隔离）：')),
		E('p', { 'style': 'margin:4px 0 0 0;line-height:1.6;' },
			_('切换后将关闭本机 DHCP、IPv6 分配与防火墙（fw4/odhcpd），默认删除 WAN 口并将原 WAN 物理口合并入 br-lan，切换后所有网口均为 LAN 口，可任意盲插。此操作独立于无线漫游配置，请仅通过本页按钮提交。'))
	]));

	var ipInput = E('input', {
		'type': 'text',
		'id': 'ap-ipaddr',
		'class': 'cbi-input-text',
		'placeholder': _('例如 192.168.1.2'),
		'value': isApMode ? curIp : '',
		'autocomplete': 'off'
	});

	var gwHint = E('div', { 'class': 'cbi-value-description' },
		_('留空时自动推断为所填 IP 同网段的 .1（例如填 192.168.1.2 则自动设为 192.168.1.1）。'));

	var gwInput = E('input', {
		'type': 'text',
		'id': 'ap-gateway',
		'class': 'cbi-input-text',
		'placeholder': _('留空自动推断为同网段 .1'),
		'value': isApMode ? curGw : '',
		'autocomplete': 'off'
	});

	var maskInput = E('input', {
		'type': 'text',
		'id': 'ap-netmask',
		'class': 'cbi-input-text',
		'placeholder': '255.255.255.0',
		'value': curMask || '255.255.255.0',
		'autocomplete': 'off'
	});

	var mergeWanInput = E('input', {
		'type': 'checkbox',
		'id': 'ap-merge-wan',
		'class': 'cbi-input-checkbox',
		'checked': true
	});

	var errorBox = E('div', {
		'id': 'ap-error-box',
		'class': 'alert-message error',
		'style': 'display:none;margin-bottom:12px;'
	});

	var applyBtn = E('button', {
		'type': 'button',
		'id': 'ap-apply-btn',
		'class': 'btn cbi-button cbi-button-apply',
		'disabled': rpcReady ? null : 'disabled'
	}, _('保存并一键切换 AP 模式'));

	ipInput.addEventListener('input', function() {
		var val = ipInput.value.trim();
		var inferred = inferGateway(val);
		if (inferred) {
			gwHint.textContent = _('留空时将自动使用 ') + inferred + _(' 作为主路由网关和 DNS。');
			gwInput.placeholder = inferred;
		} else {
			gwHint.textContent = _('留空时自动推断为所填 IP 同网段的 .1（例如填 192.168.1.2 则自动设为 192.168.1.1）。');
			gwInput.placeholder = _('留空自动推断为同网段 .1');
		}
	});

	function showError(msg) {
		errorBox.textContent = msg;
		errorBox.style.display = '';
	}

	function clearError() {
		errorBox.textContent = '';
		errorBox.style.display = 'none';
	}

	applyBtn.addEventListener('click', function() {
		clearError();

		var ipaddr = ipInput.value.trim();
		var rawGw = gwInput.value.trim();
		var netmask = maskInput.value.trim() || '255.255.255.0';
		var mergeWan = mergeWanInput.checked;

		if (!isValidIPv4(ipaddr)) {
			showError(_('请输入合法的 AP 内网 IPv4 地址（例如 192.168.1.2）。'));
			ipInput.focus();
			return;
		}

		if (ipaddr === '0.0.0.0' || ipaddr === '255.255.255.255') {
			showError(_('AP 内网 IP 地址不能为 0.0.0.0 或 255.255.255.255。'));
			ipInput.focus();
			return;
		}

		var effectiveGw = rawGw || inferGateway(ipaddr);
		if (!isValidIPv4(effectiveGw) || effectiveGw === '0.0.0.0' || effectiveGw === '255.255.255.255') {
			showError(_('主路由网关 / DNS 地址格式非法，请检查输入。'));
			gwInput.focus();
			return;
		}

		if (ipaddr === effectiveGw) {
			showError(_('AP 内网 IP 地址不能与主路由网关相同，否则会导致 IP 冲突。'));
			ipInput.focus();
			return;
		}

		if (!isValidNetmask(netmask)) {
			showError(_('子网掩码格式非法（例如 255.255.255.0）。'));
			maskInput.focus();
			return;
		}

		var confirmBtn = E('button', {
			'class': 'btn cbi-button cbi-button-apply',
			'click': function() {
				confirmBtn.disabled = true;
				confirmBtn.textContent = _('正在提交...');

				callApplyAp(ipaddr, effectiveGw, netmask, mergeWan ? 1 : 0).then(function(res) {
					ui.hideModal();
					if (res && res.ok) {
						showStickyApSuccessModal(res);
					} else {
						showError((res && res.error) ? res.error : _('切换 AP 模式失败，请检查系统日志。'));
					}
				}).catch(function(err) {
					ui.hideModal();
					showError(_('调用 AP 模式接口失败：') + (err && err.message ? err.message : String(err)));
				});
			}
		}, _('确认执行切换'));

		ui.showModal(_('确认切换为 AP 模式（Dumb AP）？'), [
			E('p', { 'style': 'margin-bottom:10px;line-height:1.6;' },
				_('即将应用以下网络配置并重启网络服务，当前管理页面将立即切换地址：')),
			E('ul', { 'style': 'line-height:1.8;margin:6px 0 12px 18px;' }, [
				E('li', {}, [ _('AP 内网 IP 地址：'), E('code', {}, ipaddr) ]),
				E('li', {}, [ _('主路由网关 / DNS：'), E('code', {}, effectiveGw) ]),
				E('li', {}, [ _('子网掩码：'), E('code', {}, netmask) ]),
				E('li', {}, [
					_('WAN 口处理：'),
					mergeWan
						? E('strong', { 'style': 'color:#1d4ed8;' }, _('删除 WAN 口并将物理口合并入 br-lan（全口盲插）'))
						: _('仅禁用 WAN 口，保留原网口桥接')
				]),
				E('li', {}, _('关闭并禁用：LAN DHCP / IPv6 分配、防火墙（fw4）、odhcpd'))
			]),
			E('div', { 'class': 'alert-message warning', 'style': 'margin-bottom:12px;' },
				_('首次执行前会自动将原始 network / dhcp 配置备份至 /etc/simplemesh-ap-backup/，如需回滚可通过 SSH 恢复。')),
			E('div', { 'class': 'right' }, [
				E('button', {
					'class': 'btn cbi-button',
					'click': ui.hideModal
				}, _('取消')),
				' ',
				confirmBtn
			])
		]);
	});

	var formSection = E('div', { 'class': 'cbi-section' }, [
		E('h3', {}, _('AP 模式参数配置')),
		errorBox,
		E('div', { 'class': 'cbi-value' }, [
			E('label', { 'class': 'cbi-value-title', 'for': 'ap-ipaddr' }, _('AP 内网 IP 地址')),
			E('div', { 'class': 'cbi-value-field' }, [
				ipInput,
				E('div', { 'class': 'cbi-value-description' },
					_('必填。请设置为与主路由同一网段且未被占用的静态 IP（当前 LAN IP：') + (curIp || _('未知')) + _('）。'))
			])
		]),
		E('div', { 'class': 'cbi-value' }, [
			E('label', { 'class': 'cbi-value-title', 'for': 'ap-gateway' }, _('主路由网关 / DNS')),
			E('div', { 'class': 'cbi-value-field' }, [
				gwInput,
				gwHint
			])
		]),
		E('div', { 'class': 'cbi-value' }, [
			E('label', { 'class': 'cbi-value-title', 'for': 'ap-netmask' }, _('子网掩码')),
			E('div', { 'class': 'cbi-value-field' }, [
				maskInput,
				E('div', { 'class': 'cbi-value-description' }, _('默认 255.255.255.0，通常无需修改。'))
			])
		]),
		E('div', { 'class': 'cbi-value' }, [
			E('label', { 'class': 'cbi-value-title', 'for': 'ap-merge-wan' }, _('删除 WAN 口并将所有网口合并为 LAN（全口盲插）')),
			E('div', { 'class': 'cbi-value-field' }, [
				mergeWanInput,
				E('div', { 'class': 'cbi-value-description' },
					_('默认开启。适用于 OpenWrt 23.05+ DSA 多口路由：自动提取 WAN 物理口并入 br-lan 并删除 wan/wan6 及独立 br-wan；切换后所有网口均为 LAN 口，可任意盲插。'))
			])
		]),
		E('div', { 'class': 'cbi-value', 'style': 'margin-top:16px;' }, [
			E('div', { 'class': 'cbi-value-title' }, ''),
			E('div', { 'class': 'cbi-value-field' }, [
				applyBtn
			])
		])
	]);

	children.push(formSection);
	return children;
}

return view.extend({
	load: function() {
		return Promise.all([
			uci.load('simplemesh'),
			fs.exec('/usr/bin/simplemesh-apply', ['status']),
			callApStatus().catch(function() { return null; })
		]);
	},

	render: function(data) {
		var status = parseStatus(data[1]);
		var apStatus = data[2];
		var m, s, o;

		if (!uci.get('simplemesh', 'global'))
			uci.add('simplemesh', 'simplemesh', 'global');

		m = new form.Map('simplemesh', _('无线漫游设置'),
			_('自动为所有已启用的 AP 无线接口配置 802.11r / 802.11k / 802.11v 协议，实现多路由器无缝漫游。'));

		s = m.section(form.NamedSection, 'global', 'simplemesh');
		s.anonymous = true;
		s.addremove = false;

		s.tab('basic', _('基本设置'));
		s.tab('advanced', _('高级选项'));

		o = s.taboption('basic', form.Flag, 'enabled', _('启用无线漫游（802.11r/k/v）'),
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
			var meshPanel = E('div', { 'id': 'simplemesh-tab-mesh' }, [
				statusBox,
				formEl
			]);

			var apPanel = E('div', {
				'id': 'simplemesh-tab-ap',
				'style': 'display:none;'
			}, renderApModePanel(apStatus));

			var apTabTitle = (apStatus && apStatus.is_ap_mode)
				? _('一键 AP 模式（当前已是 AP）')
				: _('一键 AP 模式');

			var tabMeshLink = E('a', { 'href': '#' }, _('无线漫游设置'));
			var tabApLink = E('a', { 'href': '#' }, apTabTitle);
			var tabMeshItem = E('li', { 'class': 'cbi-tab' }, [ tabMeshLink ]);
			var tabApItem = E('li', { 'class': 'cbi-tab-disabled' }, [ tabApLink ]);

			function switchTab(target) {
				var actionsBar = document.querySelector('.cbi-page-actions');
				if (target === 'ap') {
					tabMeshItem.className = 'cbi-tab-disabled';
					tabApItem.className = 'cbi-tab';
					meshPanel.style.display = 'none';
					apPanel.style.display = '';
					// 隐藏底部全局“保存并应用”按钮，彻底防止误触
					if (actionsBar)
						actionsBar.style.display = 'none';
				} else {
					tabMeshItem.className = 'cbi-tab';
					tabApItem.className = 'cbi-tab-disabled';
					meshPanel.style.display = '';
					apPanel.style.display = 'none';
					if (actionsBar)
						actionsBar.style.display = '';
				}
			}

			tabMeshLink.addEventListener('click', function(ev) {
				ev.preventDefault();
				switchTab('mesh');
			});

			tabApLink.addEventListener('click', function(ev) {
				ev.preventDefault();
				switchTab('ap');
			});

			return E('div', { 'class': 'cbi-map' }, [
				E('h2', { 'name': 'content' }, _('简单AP')),
				E('div', { 'class': 'cbi-map-descr' },
					_('集「一键 AP 模式（全口盲插）」与「802.11r/k/v 无线漫游」于一体的极简 Mesh 工具，适用于 OpenWrt 23.05 / 24.10 / ImmortalWrt 25.12+。')),
				E('ul', { 'class': 'cbi-tabmenu' }, [
					tabMeshItem,
					tabApItem
				]),
				meshPanel,
				apPanel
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
