'use strict';
'require view';
'require form';
'require uci';
'require rpc';
'require ui';
'require poll';

var callCrossdeskStatus = rpc.declare({
	object: 'luci.crossdesk',
	method: 'status',
	expect: {}
});

var callCrossdeskDiagnose = rpc.declare({
	object: 'luci.crossdesk',
	method: 'diagnose',
	expect: {}
});

var callCrossdeskGetRootCa = rpc.declare({
	object: 'luci.crossdesk',
	method: 'get_root_ca',
	expect: {}
});

var callCrossdeskSyncIp = rpc.declare({
	object: 'luci.crossdesk',
	method: 'sync_ip',
	expect: {}
});

var callCrossdeskReloadCerts = rpc.declare({
	object: 'luci.crossdesk',
	method: 'reload_certs',
	expect: {}
});

var callCrossdeskRestart = rpc.declare({
	object: 'luci.crossdesk',
	method: 'restart',
	expect: {}
});

var diagInFlight = false;

/* Wrap dynamic strings as DOM Text nodes so LuCI E() never parses them via innerHTML. */
function txt(s) {
	return document.createTextNode(s == null ? '' : String(s));
}

function renderBadge(running, pid, extra) {
	var text = running
		? ('运行中' + (pid ? ' (PID ' + pid + ')' : '') + (extra ? ' · ' + extra : ''))
		: ('未运行' + (extra ? ' · ' + extra : ''));
	return E('span', {
		'class': 'label',
		'style': running
			? 'background:#2ea44f;color:#fff;padding:2px 8px;border-radius:4px;font-weight:600;'
			: 'background:#6e7781;color:#fff;padding:2px 8px;border-radius:4px;font-weight:600;'
	}, [ txt(text) ]);
}

function renderDiagStatusBadge(status) {
	if (status === 'ok') {
		return E('span', {
			'class': 'label',
			'style': 'background:#2ea44f;color:#fff;padding:2px 8px;border-radius:4px;font-weight:600;'
		}, [ txt('正常') ]);
	}
	if (status === 'warn') {
		return E('span', {
			'class': 'label',
			'style': 'background:#bf8700;color:#fff;padding:2px 8px;border-radius:4px;font-weight:600;'
		}, [ txt('注意') ]);
	}
	return E('span', {
		'class': 'label',
		'style': 'background:#cf222e;color:#fff;padding:2px 8px;border-radius:4px;font-weight:600;'
	}, [ txt('异常') ]);
}

function renderCertBadge(st) {
	var modeLabel = (st.cert_mode === 'custom') ? '自定义 / ACME 证书' : '自签证书';
	if (!st.cert_exists) {
		return E('span', {
			'class': 'label',
			'style': 'background:#cf222e;color:#fff;padding:2px 8px;border-radius:4px;font-weight:600;'
		}, [ txt(modeLabel + ' · 证书文件缺失或不可读') ]);
	}
	if (st.cert_key_match === false) {
		return E('span', {
			'class': 'label',
			'style': 'background:#cf222e;color:#fff;padding:2px 8px;border-radius:4px;font-weight:600;'
		}, [ txt(modeLabel + ' · 证书与私钥不匹配或无法读取私钥') ]);
	}
	if (st.cert_not_yet_valid) {
		return E('span', {
			'class': 'label',
			'style': 'background:#cf222e;color:#fff;padding:2px 8px;border-radius:4px;font-weight:600;'
		}, [ txt(modeLabel + ' · 尚未生效') ]);
	}
	if (!st.cert_valid) {
		return E('span', {
			'class': 'label',
			'style': 'background:#cf222e;color:#fff;padding:2px 8px;border-radius:4px;font-weight:600;'
		}, [ txt(modeLabel + ' · 已过期' + (st.cert_not_after ? ' (' + st.cert_not_after + ')' : '')) ]);
	}
	if (st.cert_expiring_soon) {
		return E('span', {
			'class': 'label',
			'style': 'background:#bf8700;color:#fff;padding:2px 8px;border-radius:4px;font-weight:600;'
		}, [ txt(modeLabel + ' · 即将到期 (' + (st.cert_not_after || '30 天内') + ')') ]);
	}
	return E('span', {
		'class': 'label',
		'style': 'background:#2ea44f;color:#fff;padding:2px 8px;border-radius:4px;font-weight:600;'
	}, [ txt(modeLabel + ' · 有效' + (st.cert_not_after ? ' (至 ' + st.cert_not_after + ')' : '')) ]);
}

function fmtStat(v) {
	return (typeof v === 'number' && v >= 0) ? String(v) : '-';
}

function copyText(text) {
	if (!text) return;
	if (navigator.clipboard && navigator.clipboard.writeText) {
		navigator.clipboard.writeText(text).then(function() {
			ui.addNotification(null, E('p', {}, [ txt('已复制：' + text) ]), 'info');
		}).catch(function() {
			ui.addNotification(null, E('p', {}, [ txt('自动复制失败，请手动复制：' + text) ]), 'warning');
		});
		return;
	}
	var ta = document.createElement('textarea');
	ta.value = text;
	ta.style.position = 'fixed';
	ta.style.opacity = '0';
	document.body.appendChild(ta);
	ta.select();
	var copied = false;
	try {
		copied = document.execCommand('copy') === true;
	} catch (e) {
		copied = false;
	}
	document.body.removeChild(ta);
	if (copied) {
		ui.addNotification(null, E('p', {}, [ txt('已复制：' + text) ]), 'info');
	} else {
		ui.addNotification(null, E('p', {}, [ txt('浏览器拒绝写入剪贴板，请手动复制：' + text) ]), 'warning');
	}
}

function downloadPemFile(filename, pem) {
	var blob = new Blob([pem], { type: 'application/x-x509-ca-cert' });
	var url = URL.createObjectURL(blob);
	var a = document.createElement('a');
	a.href = url;
	a.download = filename || 'crossdesk-root-ca.crt';
	a.style.display = 'none';
	document.body.appendChild(a);
	a.click();
	document.body.removeChild(a);
	setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
}

function showDiagnoseModal(triggerBtn) {
	if (diagInFlight) {
		ui.addNotification(null, E('p', {}, [ txt('正在执行配置自检，请稍候完成...') ]), 'info');
		return Promise.resolve();
	}
	diagInFlight = true;
	if (triggerBtn) triggerBtn.disabled = true;

	var modalBody = E('div', {}, [
		E('p', { 'class': 'spinning' }, [ txt('正在执行全链路只读自检（含本地端口与探测），可能需要数秒，请稍候...') ])
	]);
	var closeBtn = E('button', {
		'type': 'button',
		'class': 'btn cbi-button-neutral',
		'click': function() { ui.hideModal(); }
	}, [ txt(_('关闭')) ]);

	ui.showModal(_('CrossDesk 一键配置自检'), [
		modalBody,
		E('div', { 'class': 'right', 'style': 'margin-top:12px;' }, [ closeBtn ])
	]);

	return callCrossdeskDiagnose().then(function(res) {
		var checks = (res && Array.isArray(res.checks)) ? res.checks : [];
		if (checks.length === 0) {
			L.dom.content(modalBody, E('p', {}, [ txt(_('未返回自检结果，请检查 rpcd 状态。')) ]));
			return;
		}
		var trs = checks.map(function(item) {
			var detailNodes = [ E('div', {}, [ txt(item.detail || '') ]) ];
			if (item.hint) {
				detailNodes.push(E('div', { 'style': 'font-size:12px;opacity:0.8;margin-top:2px;' }, [
					txt('建议：' + item.hint)
				]));
			}
			return E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td left', 'style': 'width:26%;font-weight:600;' }, [ txt(item.name || item.id || '') ]),
				E('td', { 'class': 'td left', 'style': 'width:12%;' }, [ renderDiagStatusBadge(item.status) ]),
				E('td', { 'class': 'td left' }, detailNodes)
			]);
		});
		L.dom.content(modalBody, E('table', { 'class': 'table' }, trs));
	}).catch(function(err) {
		L.dom.content(modalBody, E('p', { 'style': 'color:#cf222e;' }, [
			txt(_('执行配置自检失败：') + (err && err.message ? err.message : String(err)))
		]));
	}).finally(function() {
		diagInFlight = false;
		if (triggerBtn) triggerBtn.disabled = false;
	});
}

return view.extend({
	load: function() {
		return Promise.all([
			uci.load('crossdesk'),
			callCrossdeskStatus().catch(function() { return {}; })
		]);
	},

	updateStatusPanel: function(container, st) {
		if (!container || !st) return;

		var clientHost = st.public_host || st.external_ip || '';
		var webHost = clientHost || window.location.hostname;
		var port = st.server_port || '9099';
		var urlHost = (webHost.indexOf(':') >= 0 && webHost.charAt(0) !== '[') ? ('[' + webHost + ']') : webHost;
		var adminUrl = 'https://' + urlHost + ':' + port + '/admin';

		var onlineNode;
		if (st.server_running && typeof st.online_device_count === 'number' && st.online_device_count >= 0) {
			onlineNode = E('span', {}, [
				E('strong', {}, [ txt(String(st.online_device_count) + ' 台在线') ]),
				txt('（桌面 ' + fmtStat(st.online_pc_client_count) +
					' / 移动 ' + fmtStat(st.online_mobile_client_count) +
					' · 活跃会话 ' + fmtStat(st.active_connection_count) + '）'),
				st.server_version ? E('span', { 'style': 'margin-left:8px;opacity:0.75;' }, [ txt(st.server_version) ]) : txt('')
			]);
		} else {
			onlineNode = E('span', { 'style': 'opacity:0.75;' }, [
				txt(st.server_running ? '暂未获取 /stats 统计' : '服务未运行')
			]);
		}

		var certChildren = [ renderCertBadge(st) ];
		if (st.cert_mode === 'selfsigned' && st.root_ca_available) {
			certChildren.push(E('button', {
				'type': 'button',
				'class': 'cbi-button cbi-button-neutral',
				'style': 'margin-left:10px;padding:2px 8px;font-size:12px;',
				'click': ui.createHandlerFn(this, function() {
					return callCrossdeskGetRootCa().then(function(res) {
						if (res && res.ok && res.pem) {
							downloadPemFile(res.filename || 'crossdesk-root-ca.crt', res.pem);
							ui.addNotification(null, E('p', {}, [ txt('已开始下载自签根证书（请导入到控制端和被控端受信任根证书）。') ]), 'info');
						} else {
							ui.addNotification(null, E('p', {}, [ txt((res && res.error) || '获取自签根证书失败') ]), 'warning');
						}
					});
				})
			}, [ txt(_('下载自签根证书 (.crt)')) ]));
		}

		var diagBtn = E('button', {
			'type': 'button',
			'class': 'cbi-button cbi-button-action',
			'style': 'margin-right:8px;',
			'disabled': diagInFlight ? true : null,
			'click': function() { return showDiagnoseModal(diagBtn); }
		}, [ txt(_('一键配置自检')) ]);

		var rows = [
			E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td left', 'width': '25%' }, [ txt(_('信令服务 (crossdesk_server)')) ]),
				E('td', { 'class': 'td left' }, [
					renderBadge(!!st.server_running, st.server_pid, '端口 ' + port + '/TCP')
				])
			]),
			E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td left' }, [ txt(_('TURN 中继 (coturn)')) ]),
				E('td', { 'class': 'td left' }, [
					renderBadge(
						!!st.coturn_running,
						st.coturn_pid,
						st.turnserver_installed
							? ('端口 ' + (st.coturn_port || '3478') + '/TCP+UDP')
							: '未安装 turnserver'
					)
				])
			]),
			E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td left' }, [ txt(_('当前同步公网 IP / 域名')) ]),
				E('td', { 'class': 'td left' }, [
					E('strong', {}, [ txt(st.external_ip || '（尚未同步）') ]),
					st.public_host ? E('span', { 'style': 'margin-left:10px;opacity:0.85;' }, [ txt('域名: ' + st.public_host) ]) : txt(''),
					E('span', { 'style': 'margin-left:10px;opacity:0.75;' }, [
						txt(st.cron_active ? '· 定时托管已生效' : '· 定时托管未启用')
					])
				])
			]),
			E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td left' }, [ txt(_('在线客户端统计')) ]),
				E('td', { 'class': 'td left' }, [ onlineNode ])
			]),
			E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td left' }, [ txt(_('TLS 证书状态')) ]),
				E('td', { 'class': 'td left' }, certChildren)
			]),
			E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td left' }, [ txt(_('客户端填写参数')) ]),
				E('td', { 'class': 'td left' }, [
					clientHost ? E('span', {}, [
						txt('服务器地址: '),
						E('code', {}, [ txt(clientHost) ]),
						txt('  端口: '),
						E('code', {}, [ txt(port) ]),
						txt(' '),
						E('button', {
							'type': 'button',
							'class': 'cbi-button cbi-button-neutral',
							'style': 'margin-left:8px;padding:2px 8px;font-size:12px;',
							'click': function() { copyText(clientHost); }
						}, [ txt(_('复制地址')) ]),
						E('div', { 'style': 'margin-top:4px;font-size:12px;opacity:0.78;' }, [
							txt('桌面端：设置 → 常规 → 自建服务配置；手机端：设置 → 服务器（只填纯域名或 IP，不加 https://）。')
						])
					]) : E('span', { 'style': 'opacity:0.75;' }, [ txt('请先配置“对外公网域名 (DDNS)”或同步公网 IP。') ])
				])
			]),
			E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td left' }, [ txt(_('快捷操作')) ]),
				E('td', { 'class': 'td left' }, [
					diagBtn,
					E('button', {
						'type': 'button',
						'class': 'cbi-button cbi-button-neutral',
						'style': 'margin-right:8px;',
						'click': ui.createHandlerFn(this, function() {
							return callCrossdeskSyncIp().then(function(res) {
								ui.addNotification(null, E('p', {}, [ txt(res && res.ok
									? ('公网 IP 同步完成：' + (res.external_ip || '无变化'))
									: '公网 IP 同步失败，请检查日志') ]), 'info');
							});
						})
					}, [ txt(_('立即同步公网 IP')) ]),
					E('button', {
						'type': 'button',
						'class': 'cbi-button cbi-button-neutral',
						'style': 'margin-right:8px;',
						'click': ui.createHandlerFn(this, function() {
							return callCrossdeskReloadCerts().then(function(res) {
								ui.addNotification(null, E('p', {}, [ txt(res && res.ok
									? '已刷新 coturn 证书副本并发送重载信号'
									: '刷新证书副本失败，请检查证书路径与配对（或确认 coturn 正在运行）') ]), 'info');
							});
						})
					}, [ txt(_('刷新证书副本')) ]),
					E('button', {
						'type': 'button',
						'class': 'cbi-button cbi-button-apply',
						'style': 'margin-right:8px;',
						'click': ui.createHandlerFn(this, function() {
							return callCrossdeskRestart().then(function() {
								ui.addNotification(null, E('p', {}, [ txt('已触发 CrossDesk 服务重启，请稍候查看状态') ]), 'info');
							});
						})
					}, [ txt(_('重启服务')) ]),
					st.admin_enabled ? E('a', {
						'class': 'cbi-button cbi-button-link',
						'href': adminUrl,
						'target': '_blank',
						'rel': 'noopener noreferrer'
					}, [ txt(_('打开 CrossDesk 管理后台')) ]) : E('span', { 'style': 'opacity:0.75;' }, [ txt('（配置下方管理员账号密码后可打开 /admin）') ])
				])
			])
		];

		L.dom.content(container, E('table', { 'class': 'table' }, rows));
	},

	render: function(data) {
		var self = this;
		var initialStatus = data[1] || {};
		var statusBox = E('div', { 'id': 'crossdesk-runtime-status' });
		this.updateStatusPanel(statusBox, initialStatus);

		poll.add(function() {
			return callCrossdeskStatus().then(function(st) {
				self.updateStatusPanel(statusBox, st);
			}).catch(function() {});
		}, 5);

		var m, statusSection, mainSection, coturnSection, o;

		m = new form.Map('crossdesk', _('CrossDesk 服务器'),
			_('OpenWrt 原生 CrossDesk 信令服务器与 Coturn STUN/TURN 联动管理界面。推荐配合 MiniGate 管理 DDNS 泛域名与通配符证书，修改后点击底部“保存并应用”即可自动生效。'));

		statusSection = m.section(form.NamedSection, 'status_panel', 'crossdesk', _('运行状态'));
		statusSection.render = function() {
			return E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, [ txt(_('运行状态')) ]),
				statusBox
			]);
		};

		/* 主服务配置 */
		mainSection = m.section(form.NamedSection, 'main', 'crossdesk', _('信令服务与网络配置'));
		mainSection.anonymous = true;
		mainSection.addremove = false;
		mainSection.tab('general', _('基本与网络'));
		mainSection.tab('tls_admin', _('证书与管理后台'));
		mainSection.tab('advanced', _('性能与高级选项'));

		o = mainSection.taboption('general', form.Flag, 'enabled', _('启用服务'),
			_('开启后由 procd 守护启动 crossdesk_server，并联动管理本地 coturn、定时同步任务与防火墙规则。'));
		o.rmempty = false;

		o = mainSection.taboption('general', form.Value, 'server_port', _('信令与后台端口'),
			_('WSS 信令、/stats 接口及 /admin 管理后台共用 TCP 端口，默认 9099。'));
		o.datatype = 'port';
		o.default = '9099';
		o.rmempty = false;

		o = mainSection.taboption('general', form.Value, 'public_host', _('对外公网域名 (DDNS)'),
			_('强烈建议配合 MiniGate 填写 DDNS 域名（如 desk.example.com）；填写后外网 IP 变化时仅平滑重载 coturn，信令不断连。'));
		o.datatype = 'host';
		o.placeholder = 'desk.example.com';

		o = mainSection.taboption('general', form.ListValue, 'external_ip_mode', _('公网 IP 获取模式'),
			_('主路由拨号推荐选择接口获取（iface）；旁路由且开启代理时推荐通过 DoH 解析 DDNS 域名（dns）。'));
		o.value('iface', _('主路由 WAN 接口 (iface)'));
		o.value('dns', _('DoH 解析 DDNS 域名 (dns，旁路由推荐)'));
		o.value('http', _('外部 HTTP 接口探测 (http)'));
		o.value('static', _('手动固定公网 IP (static)'));
		o.default = 'iface';

		o = mainSection.taboption('general', form.Value, 'wan_interface', _('监听逻辑接口名'));
		o.default = 'wan';
		o.depends('external_ip_mode', 'iface');

		o = mainSection.taboption('general', form.Value, 'dns_probe_url', _('DoH 查询地址'));
		o.default = 'https://223.5.5.5/resolve';
		o.depends('external_ip_mode', 'dns');

		o = mainSection.taboption('general', form.Value, 'ip_probe_url', _('HTTP IP 探测地址'),
			_('若软路由开启了代理，建议填写国内直连测 IP 接口（如 https://4.ipw.cn，亦兼容 https://ddns.oray.com/checkip），避免获取到代理节点出口 IP。'));
		o.default = 'https://api.ipify.org';
		o.depends('external_ip_mode', 'http');

		o = mainSection.taboption('general', form.Value, 'external_ip', _('固定 / 回退公网 IPv4'));
		o.datatype = 'ip4addr';
		o.placeholder = '203.0.113.10';

		o = mainSection.taboption('general', form.ListValue, 'cron_ip_sync_interval', _('定时同步公网 IP 间隔'),
			_('由服务自动写入 /etc/crontabs/root，旁路由使用动态公网 IP 时推荐保持每 5 分钟。'));
		o.value('0', _('关闭定时同步'));
		o.value('5', _('每 5 分钟（推荐）'));
		o.value('10', _('每 10 分钟'));
		o.value('15', _('每 15 分钟'));
		o.value('30', _('每 30 分钟'));
		o.value('60', _('每 1 小时'));
		o.value('360', _('每 6 小时'));
		o.value('720', _('每 12 小时'));
		o.value('1440', _('每天 00:00'));
		o.default = '5';

		o = mainSection.taboption('general', form.Flag, 'cron_cert_reload', _('每日自动重载证书 (03:20)'),
			_('每天凌晨 03:20 自动校验并通知 coturn 热加载续签后的 TLS 证书（配合 MiniGate/ACME 强烈建议开启）。'));
		o.default = '1';

		o = mainSection.taboption('general', form.Value, 'data_dir', _('持久化数据目录'),
			_('存放 SQLite 设备数据库与自签证书，避免落在 /var 内存盘导致重启丢失。'));
		o.default = '/opt/crossdesk';
		o.rmempty = false;

		o = mainSection.taboption('general', form.Value, 'log_dir', _('持久化日志目录'),
			_('存放信令与 coturn 日志文件，默认落在持久分区以便重启后排障。'));
		o.default = '/opt/crossdesk/log';
		o.rmempty = false;

		o = mainSection.taboption('general', form.Value, 'log_retention_days', _('日志保留天数'));
		o.datatype = 'range(1,3650)';
		o.default = '14';

		o = mainSection.taboption('general', form.Value, 'offline_retention_days', _('离线设备保留天数'));
		o.datatype = 'range(1,3650)';
		o.default = '90';

		o = mainSection.taboption('general', form.Flag, 'firewall_enable', _('自动注册防火墙放行规则'),
			_('通过 procd firewall data 自动放行信令端口与 TURN 端口，停用服务后自动撤回。'));
		o.default = '1';

		o = mainSection.taboption('general', form.Value, 'firewall_zone', _('防火墙入站区域'));
		o.default = 'wan';
		o.depends('firewall_enable', '1');

		/* 证书与管理后台 */
		var mgCerts = Array.isArray(initialStatus.minigate_certs) ? initialStatus.minigate_certs : [];
		if (mgCerts.length > 0) {
			o = mainSection.taboption('tls_admin', form.DummyValue, '_minigate_hint', _('检测到本机 MiniGate 证书'));
			o.rawhtml = true;
			o.renderWidget = function() {
				var items = mgCerts.map(function(item) {
					return E('div', { 'style': 'margin-bottom:6px;' }, [
						E('strong', {}, [ txt(item.name + '：') ]),
						E('code', { 'style': 'margin-right:8px;' }, [ txt(item.cert) ]),
						E('button', {
							'type': 'button',
							'class': 'cbi-button cbi-button-action',
							'style': 'padding:2px 8px;font-size:12px;',
							'click': function() {
								var modeOpt = mainSection.children.filter(function(c) { return c.option === 'cert_mode'; })[0];
								var certOpt = mainSection.children.filter(function(c) { return c.option === 'tls_cert'; })[0];
								var keyOpt = mainSection.children.filter(function(c) { return c.option === 'tls_key'; })[0];
								var modeEl = modeOpt && modeOpt.getUIElement('main');
								var certEl = certOpt && certOpt.getUIElement('main');
								var keyEl = keyOpt && keyOpt.getUIElement('main');
								if (!modeEl || !certEl || !keyEl) {
									ui.addNotification(null, E('p', {}, [ txt('未能定位证书配置表单控件，请手动填写下方路径。') ]), 'warning');
									return;
								}
								modeEl.setValue('custom');
								certEl.setValue(item.cert);
								keyEl.setValue(item.key);
								mainSection.checkDepends();
								ui.addNotification(null, E('p', {}, [ txt('已填入 MiniGate 证书路径（' + item.name + '），请点击底部“保存并应用”生效。') ]), 'info');
							}
						}, [ txt(_('一键填入下方配置')) ])
					]);
				});
				return E('div', {
					'style': 'padding:8px 10px;border-left:3px solid #2ea44f;background:rgba(46,164,79,0.08);border-radius:4px;'
				}, items);
			};
		}

		o = mainSection.taboption('tls_admin', form.ListValue, 'cert_mode', _('TLS 证书模式'));
		o.value('selfsigned', _('自动生成自签证书 (selfsigned，客户端需导入根证书)'));
		o.value('custom', _('自定义 / ACME 域名证书 (custom，免导入根证书)'));
		o.default = 'selfsigned';

		o = mainSection.taboption('tls_admin', form.Value, 'tls_cert', _('证书链路径 (fullchain.pem)'),
			_('推荐直接指向 MiniGate 申请的通配符证书（如 /etc/minigate/certs/_wildcard_.example.com/fullchain.pem）。'));
		o.placeholder = '/etc/minigate/certs/_wildcard_.example.com/fullchain.pem';
		o.depends('cert_mode', 'custom');

		o = mainSection.taboption('tls_admin', form.Value, 'tls_key', _('私钥路径 (key.pem)'));
		o.placeholder = '/etc/minigate/certs/_wildcard_.example.com/key.pem';
		o.depends('cert_mode', 'custom');

		o = mainSection.taboption('tls_admin', form.Value, 'cert_san_ips', _('自签证书附加 SAN IP（逗号分隔）'));
		o.placeholder = '192.168.2.2';
		o.depends('cert_mode', 'selfsigned');

		o = mainSection.taboption('tls_admin', form.Value, 'cert_san_domains', _('自签证书附加 SAN 域名（逗号分隔）'));
		o.placeholder = 'desk.local';
		o.depends('cert_mode', 'selfsigned');

		o = mainSection.taboption('tls_admin', form.Value, 'admin_username', _('管理后台用户名'),
			_('与密码同时留空表示关闭 https://<host>:<port>/admin 管理后台。'));

		o = mainSection.taboption('tls_admin', form.Value, 'admin_password', _('管理后台密码'));
		o.password = true;

		/* 高级选项 */
		o = mainSection.taboption('advanced', form.Value, 'nofile', _('信令最大文件描述符 (nofile)'));
		o.datatype = 'uinteger';
		o.default = '8192';

		o = mainSection.taboption('advanced', form.Value, 'max_connections', _('最大并发连接数'));
		o.datatype = 'range(1,65536)';
		o.default = '512';

		o = mainSection.taboption('advanced', form.Value, 'max_handshakes', _('最大并发握手数'));
		o.datatype = 'range(1,4096)';
		o.default = '32';

		o = mainSection.taboption('advanced', form.Value, 'auth_workers', _('鉴权工作线程数'));
		o.datatype = 'range(1,32)';
		o.default = '2';

		o = mainSection.taboption('advanced', form.Value, 'auth_queue_capacity', _('鉴权队列容量'));
		o.datatype = 'range(1,16384)';
		o.default = '512';

		o = mainSection.taboption('advanced', form.Value, 'ice_servers', _('自定义 ICE 服务器 JSON（可选）'),
			_('留空将自动下发本机 Coturn STUN/TURN 地址；填入合法 JSON 数组将覆盖默认列表。'));

		/* Coturn 配置 */
		coturnSection = m.section(form.NamedSection, 'coturn', 'coturn', _('Coturn STUN/TURN 中继配置'));
		coturnSection.anonymous = true;
		coturnSection.addremove = false;

		o = coturnSection.option(form.Flag, 'enabled', _('启用本地 Coturn 中继'));
		o.default = '1';
		o.rmempty = false;

		o = coturnSection.option(form.Value, 'port', _('STUN / TURN 端口 (TCP+UDP)'));
		o.datatype = 'port';
		o.default = '3478';

		o = coturnSection.option(form.Value, 'min_port', _('中继起始 UDP 端口'));
		o.datatype = 'port';
		o.default = '50000';

		o = coturnSection.option(form.Value, 'max_port', _('中继结束 UDP 端口'));
		o.datatype = 'port';
		o.default = '60000';

		o = coturnSection.option(form.Value, 'listening_ip', _('本地监听 IPv4'),
			_('留空将自动读取 lan 接口 IPv4。'));
		o.datatype = 'ip4addr';

		o = coturnSection.option(form.Value, 'relay_ip', _('本地中继 IPv4'),
			_('留空默认与监听 IP 一致。'));
		o.datatype = 'ip4addr';

		o = coturnSection.option(form.Value, 'realm', _('TURN Realm'));
		o.default = 'crossdesk';

		o = coturnSection.option(form.Value, 'auth_secret', _('共享签名密钥 (auth_secret)'),
			_('首次启动留空会自动生成 64 位随机十六进制密钥，与信令服务共用。'));
		o.password = true;

		o = coturnSection.option(form.Value, 'credential_ttl_seconds', _('临时凭据有效期（秒）'));
		o.datatype = 'range(60,86400)';
		o.default = '3600';

		o = coturnSection.option(form.Flag, 'dtls', _('启用 DTLS'));
		o.default = '1';

		o = coturnSection.option(form.Flag, 'deny_private_peers', _('禁止中继到私网/回环网段（防 SSRF）'));
		o.default = '1';

		o = coturnSection.option(form.Value, 'user_quota', _('单用户最大并发分配数'));
		o.datatype = 'uinteger';
		o.default = '32';

		o = coturnSection.option(form.Value, 'total_quota', _('全局最大并发分配数'));
		o.datatype = 'uinteger';
		o.default = '256';

		o = coturnSection.option(form.ListValue, 'log_level', _('Coturn 日志级别'));
		o.value('error', 'error');
		o.value('warning', 'warning');
		o.value('info', 'info');
		o.default = 'warning';

		o = coturnSection.option(form.Value, 'proc_user', _('降权运行用户'));
		o.default = 'turnserver';

		o = coturnSection.option(form.Value, 'proc_group', _('降权运行用户组'));
		o.default = 'turnserver';

		o = coturnSection.option(form.Value, 'nofile', _('Coturn 最大文件描述符 (nofile)'));
		o.datatype = 'uinteger';
		o.default = '32768';

		return m.render();
	}
});
