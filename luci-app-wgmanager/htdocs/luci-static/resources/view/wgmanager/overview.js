'use strict';
'require view';
'require rpc';
'require ui';
'require poll';
'require uqr';

var callStatus = rpc.declare({ object: 'luci.wgmanager', method: 'status', params: [ 'iface' ] });
var callConfig = rpc.declare({ object: 'luci.wgmanager', method: 'get_config', params: [ 'iface' ] });
var callInstances = rpc.declare({ object: 'luci.wgmanager', method: 'list_instances' });
var callCreate = rpc.declare({ object: 'luci.wgmanager', method: 'create_instance', params: [ 'name' ] });
var callDeleteInstance = rpc.declare({ object: 'luci.wgmanager', method: 'delete_instance', params: [ 'iface' ] });
var callSave = rpc.declare({ object: 'luci.wgmanager', method: 'save_server', params: [ 'data' ] });
var callAdd = rpc.declare({ object: 'luci.wgmanager', method: 'add_client', params: [ 'iface', 'name', 'allowed_ips', 'dns', 'expires', 'remote_subnets', 'mtu' ] });
var callDel = rpc.declare({ object: 'luci.wgmanager', method: 'del_client', params: [ 'iface', 'pubkey' ] });
var callToggle = rpc.declare({ object: 'luci.wgmanager', method: 'toggle_client', params: [ 'iface', 'pubkey', 'disabled' ] });
var callUpdate = rpc.declare({ object: 'luci.wgmanager', method: 'update_client', params: [ 'iface', 'pubkey', 'name', 'allowed_ips', 'dns', 'expires', 'remote_subnets', 'mtu' ] });
var callImport = rpc.declare({ object: 'luci.wgmanager', method: 'import_client', params: [ 'iface', 'config', 'name' ] });
var callExport = rpc.declare({ object: 'luci.wgmanager', method: 'export_client', params: [ 'iface', 'pubkey' ] });
var callBackup = rpc.declare({ object: 'luci.wgmanager', method: 'export_backup', params: [ 'iface' ] });
var callRestore = rpc.declare({ object: 'luci.wgmanager', method: 'import_backup', params: [ 'iface', 'data' ] });
var callCheck = rpc.declare({ object: 'luci.wgmanager', method: 'check_config', params: [ 'iface' ] });
var callRepair = rpc.declare({ object: 'luci.wgmanager', method: 'repair_config', params: [ 'iface' ] });

// 界面语言：取 LuCI 的 L.env.lang，en 开头视为英文
var EN = (function() {
	var l = '';
	try { l = (L && L.env && L.env.lang) || ''; } catch (e) {}
	return String(l || '').toLowerCase().indexOf('en') === 0;
})();

// 简中 / 英文案：T('中文', 'English')
function T(zh, en) {
	return EN ? en : zh;
}

var currentIface = '';

function notify(msg, type) {
	ui.addNotification(null, E('p', {}, [ msg ]), type || 'info');
}

function fmtBytes(n) {
	n = +n || 0;
	var units = [ 'B', 'KB', 'MB', 'GB', 'TB' ], i = 0;
	while (n >= 1024 && i < units.length - 1) {
		n /= 1024;
		i++;
	}
	return (i ? n.toFixed(1) : String(n)) + ' ' + units[i];
}

function fmtTime(ts) {
	ts = +ts || 0;
	if (!ts)
		return T('从未', 'Never');
	return fmtDate(ts);
}

function p2(n) {
	return (n < 10 ? '0' : '') + n;
}

function fmtDate(ts) {
	ts = +ts || 0;
	if (!ts)
		return '';
	var d = new Date(ts * 1000);
	return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate());
}

function dateToTs(s) {
	var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || '');
	if (!m)
		return '';
	var d = new Date(+m[1], +m[2] - 1, +m[3], 23, 59, 59);
	return String(Math.floor(d.getTime() / 1000));
}

function isOnline(p) {
	return !p.disabled && p.handshake > 0 && (Date.now() / 1000 - p.handshake) < 180;
}

function addrText(p) {
	var t = [];
	if (p.address)
		t.push(p.address);
	if (p.address6)
		t.push(p.address6);
	return t.length ? t.join('\n') : '-';
}

function legacyCopy(text) {
	var ta = E('textarea', { 'style': 'position:fixed;top:-1000px;left:-1000px' }, [ text ]);
	document.body.appendChild(ta);
	ta.select();
	var ok = false;
	try {
		ok = document.execCommand('copy');
	} catch (e) {}
	document.body.removeChild(ta);
	return ok;
}

function copyText(text) {
	if (!text) {
		notify(T('没有可复制的内容', 'Nothing to copy'), 'warning');
		return;
	}
	function done(ok) {
		notify(ok ? T('已复制到剪贴板', 'Copied to clipboard') : T('复制失败，请手动选择文本', 'Copy failed, please select the text manually'), ok ? 'success' : 'warning');
	}
	if (navigator.clipboard && window.isSecureContext)
		navigator.clipboard.writeText(text).then(function() { done(true); }, function() { done(legacyCopy(text)); });
	else
		done(legacyCopy(text));
}

return view.extend({
	load: function() {
		return callInstances().then(function(res) {
			var list = (res && res.instances) || [];
			var saved = '';
			try { saved = localStorage.getItem('wgmanager.iface') || ''; } catch (e) {}
			var pick = '';
			for (var i = 0; i < list.length; i++) {
				if (list[i].name === saved) {
					pick = saved;
					break;
				}
			}
			if (!pick)
				pick = (res && res.current) || (list.length ? list[0].name : '');
			currentIface = pick;
			return Promise.all([ Promise.resolve(list), callStatus(pick), callConfig(pick) ]);
		});
	},

	render: function(data) {
		var instances = data[0] || [], st = data[1] || {}, cfg = data[2] || {};
		var self = this;
		if (!currentIface)
			currentIface = cfg.interface || '';

		var inEnabled = E('input', { type: 'checkbox' });
		inEnabled.checked = !!cfg.enabled;

		var inPort = E('input', { 'class': 'cbi-input-text', type: 'text', value: cfg.listen_port || '51820' });
		var inAddr = E('input', { 'class': 'cbi-input-text', type: 'text', value: cfg.address || '10.8.0.1/24' });
		var inAddr6 = E('input', { 'class': 'cbi-input-text', type: 'text', value: cfg.address6 || '', placeholder: T('留空则不启用，例如 fd00:8::1/64', 'Leave empty to disable, e.g. fd00:8::1/64') });
		var inDns = E('input', { 'class': 'cbi-input-text', type: 'text', value: cfg.dns || '' });
		var inEndpoint = E('input', { 'class': 'cbi-input-text', type: 'text', value: cfg.endpoint || '', placeholder: T('公网 IPv4 / IPv6 或 DDNS 域名', 'Public IPv4 / IPv6 or DDNS host') });
		var inMtu = E('input', { 'class': 'cbi-input-text', type: 'text', value: cfg.mtu || '', placeholder: T('默认 1420', 'Default 1420') });
		var inNat = E('input', { type: 'checkbox' });
		inNat.checked = !!cfg.nat;
		var inRouter = E('input', { type: 'checkbox' });
		inRouter.checked = !!cfg.allow_router;
		var inIsolate = E('input', { type: 'checkbox' });
		inIsolate.checked = !!cfg.isolate_clients;

		function applyConfig(c) {
			c = c || {};
			inEnabled.checked = !!c.enabled;
			inPort.value = c.listen_port || '51820';
			inAddr.value = c.address || '10.8.0.1/24';
			inAddr6.value = c.address6 || '';
			inDns.value = c.dns || '';
			inEndpoint.value = c.endpoint || '';
			inMtu.value = c.mtu || '';
			inNat.checked = !!c.nat;
			inRouter.checked = !!c.allow_router;
			inIsolate.checked = !!c.isolate_clients;
		}

		var inIface = E('select', { 'class': 'cbi-input-select' });

		function buildOptions(list) {
			while (inIface.firstChild)
				inIface.removeChild(inIface.firstChild);
			(list || []).forEach(function(it) {
				var label = EN
					? it.name + ' (' + (it.address || 'not set') + ')'
					: it.name + '（' + (it.address || '未设置') + '）';
				inIface.appendChild(E('option', { 'value': it.name }, [ label ]));
			});
			if (currentIface)
				inIface.value = currentIface;
		}

		buildOptions(instances);

		self.reloadInstances = function() {
			return callInstances().then(function(res) {
				buildOptions((res && res.instances) || []);
			}).catch(function() {});
		};

		function switchIface(name) {
			currentIface = name;
			try { localStorage.setItem('wgmanager.iface', name); } catch (e) {}
			return callConfig(name).then(function(c) {
				cfg = c || {};
				applyConfig(cfg);
				return self.refresh().then(function() { runCheck(); });
			}).catch(function(e) {
				notify(T('切换实例失败: ', 'Switch instance failed: ') + e, 'danger');
			});
		}

		inIface.addEventListener('change', function() { switchIface(inIface.value); });

		function row(label, node, desc) {
			return E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, [ label ]),
				E('div', { 'class': 'cbi-value-field' }, [
					node,
					desc ? E('div', { 'class': 'cbi-value-description' }, [ desc ]) : ''
				])
			]);
		}

		function save() {
			var payload = {
				iface: currentIface,
				enabled: inEnabled.checked,
				listen_port: inPort.value,
				address: inAddr.value,
				address6: inAddr6.value,
				dns: inDns.value,
				endpoint: inEndpoint.value,
				mtu: inMtu.value,
				nat: inNat.checked,
				allow_router: inRouter.checked,
				isolate_clients: inIsolate.checked
			};
			return callSave(payload).then(function(res) {
				if (!res || res.ok === false) {
					notify((res && res.error) || T('保存失败', 'Save failed'), 'danger');
					return;
				}
				notify(T('配置已保存并应用', 'Configuration saved and applied'), 'success');
				self.refresh();
				runCheck();
				callConfig(currentIface).then(function(c) {
					cfg = c || {};
					self.reloadInstances();
				}).catch(function() {});
			}).catch(function(e) {
				notify(T('保存失败: ', 'Save failed: ') + e, 'danger');
			});
		}

		function doBackup() {
			return callBackup(currentIface).then(function(res) {
				if (!res || res.ok === false) {
					notify((res && res.error) || T('备份失败', 'Backup failed'), 'danger');
					return;
				}
				var d = new Date();
				var fname = 'wgmanager-backup-' + d.getFullYear() + p2(d.getMonth() + 1) + p2(d.getDate()) + '-' + p2(d.getHours()) + p2(d.getMinutes()) + '.json';
				var a = E('a', {
					'href': 'data:application/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(res.backup, null, 2)),
					'download': fname
				});
				document.body.appendChild(a);
				a.click();
				document.body.removeChild(a);
				notify(T('已导出备份，文件包含私钥，请妥善保管', 'Backup exported. It contains private keys, keep it safe.'), 'success');
			}).catch(function(e) {
				notify(T('备份失败: ', 'Backup failed: ') + e, 'danger');
			});
		}

		function showRestore() {
			var ta = E('textarea', {
				'class': 'cbi-input-textarea',
				'rows': 10,
				'style': 'width:100%;font-family:monospace;font-size:12px',
				'placeholder': T('粘贴备份 JSON，或使用下方「选择文件」', 'Paste the backup JSON, or choose a file below')
			});
			var file = E('input', {
				'type': 'file',
				'accept': '.json,application/json',
				'style': 'margin-bottom:8px'
			});
			file.addEventListener('change', function() {
				var f = file.files && file.files[0];
				if (!f)
					return;
				var fr = new FileReader();
				fr.onload = function() { ta.value = fr.result; };
				fr.readAsText(f);
			});
			ui.showModal(T('恢复配置', 'Restore config'), [
				E('p', { 'style': 'color:#b26a00' }, [ T('恢复会覆盖当前服务器设置与全部客户端（含私钥），建议先导出备份。', 'Restoring overwrites the current server settings and all clients (private keys included). Export a backup first.') ]),
				file,
				ta,
				E('div', { 'class': 'right' }, [
					E('button', { 'class': 'btn', 'style': 'margin-right:8px', 'click': function() { ui.hideModal(); } }, [ T('取消', 'Cancel') ]),
					E('button', { 'class': 'btn cbi-button cbi-button-apply', 'click': function() {
						if (!confirm(T('确定用该备份覆盖当前配置？', 'Overwrite the current configuration with this backup?')))
							return;
						callRestore(currentIface, ta.value).then(function(res) {
							if (!res || res.ok === false) {
								notify((res && res.error) || T('恢复失败', 'Restore failed'), 'danger');
								return;
							}
							ui.hideModal();
							notify(T('已恢复 ' + (res.clients || 0) + ' 个客户端', 'Restored ' + (res.clients || 0) + ' client(s)'), 'success');
							window.location.reload();
						}).catch(function(e) {
							notify(T('恢复失败: ', 'Restore failed: ') + e, 'danger');
						});
					} }, [ T('恢复', 'Restore') ])
				])
			]);
		}

		function showConfig(title, conf, addr) {
			var qr = E('div', { 'style': 'display:inline-block;background:#fff;padding:8px' });
			qr.innerHTML = uqr.renderSVG(conf, { pixelSize: 4 });
			var pre = E('pre', {
				'style': 'white-space:pre-wrap;word-break:break-all;font-size:12px;max-height:240px;overflow:auto;background:#f5f5f5;padding:8px'
			}, [ conf ]);
			var dl = E('button', {
				'class': 'btn cbi-button', 'style': 'margin-right:8px',
				'click': function() {
					var a = E('a', {
						'href': 'data:text/plain;charset=utf-8,' + encodeURIComponent(conf),
						'download': (title || 'wg') + '.conf'
					});
					document.body.appendChild(a);
					a.click();
					document.body.removeChild(a);
				}
			}, [ T('下载 .conf', 'Download .conf') ]);
			ui.showModal(T('客户端配置 - ', 'Client config - ') + title + (addr ? ' (' + addr + ')' : ''), [
				E('div', { 'style': 'text-align:center;margin-bottom:12px' }, [ qr ]),
				pre,
				E('div', { 'class': 'right' }, [
					E('button', { 'class': 'btn', 'style': 'margin-right:8px', 'click': function() { ui.hideModal(); } }, [ T('关闭', 'Close') ]),
					E('button', { 'class': 'btn cbi-button', 'style': 'margin-right:8px', 'click': function() { copyText(conf); } }, [ T('复制配置', 'Copy config') ]),
					dl
				])
			]);
		}

		function showClientForm(p) {
			var isNew = !p;
			var nameIn = E('input', { 'class': 'cbi-input-text', 'value': p ? (p.name || '') : '' });
			var allowedIn = E('input', {
				'class': 'cbi-input-text',
				'value': p ? (p.client_allowed_ips || '0.0.0.0/0') : '0.0.0.0/0'
			});
			var dnsIn = E('input', {
				'class': 'cbi-input-text',
				'value': p ? (p.client_dns || '') : '',
				'placeholder': T('留空则使用服务器全局 DNS', 'Empty uses the server-wide DNS')
			});
			var expIn = E('input', {
				'class': 'cbi-input-text',
				'type': 'date',
				'value': p && p.expires ? fmtDate(p.expires) : ''
			});
			var remoteIn = E('input', {
				'class': 'cbi-input-text',
				'value': p ? (p.remote_subnets || '') : '',
				'placeholder': T('可留空，例如 192.168.10.0/24', 'Leave empty to disable, e.g. 192.168.10.0/24')
			});
			var mtuIn = E('input', {
				'class': 'cbi-input-text',
				'value': p ? (p.client_mtu || '') : '',
				'placeholder': T('默认 1420，留空即默认', 'Default 1420; empty uses the default')
			});
			function preset(val) {
				allowedIn.value = val;
			}
			var tunnel4 = cfg.subnet || '10.8.0.0/24';
			// 本机 LAN 网段由后端返回，取第一个 IPv4 网段并归一成网络地址
			var lan4 = '';
			(function() {
				var list = cfg.lan_cidrs || [];
				for (var i = 0; i < list.length; i++) {
					var m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}\/(\d{1,2})$/.exec(String(list[i] || ''));
					if (!m)
						continue;
					var bits = +m[4];
					if (bits < 8 || bits > 30)
						continue;
					var v = (+m[1]) * 16777216 + (+m[2]) * 65536 + (+m[3]) * 256;
					var block = Math.pow(2, 32 - bits);
					var net = Math.floor(v / block) * block;
					lan4 = Math.floor(net / 16777216) + '.' + (Math.floor(net / 65536) % 256) + '.' +
						(Math.floor(net / 256) % 256) + '.0/' + bits;
					break;
				}
			})();
			var presetBtns = [
				E('button', { 'class': 'btn cbi-button', 'style': 'margin-right:6px', 'click': function() { preset('0.0.0.0/0'); } }, [ T('全局代理', 'All traffic') ]),
				E('button', { 'class': 'btn cbi-button', 'style': 'margin-right:6px', 'click': function() { preset(tunnel4); } }, [ T('仅隧道网段', 'Tunnel only') ])
			];
			if (lan4)
				presetBtns.push(E('button', { 'class': 'btn cbi-button', 'click': function() { preset(lan4 + ',' + tunnel4); } }, [ T('内网+隧道', 'LAN + tunnel') ]));
			ui.showModal(isNew
				? T('添加客户端', 'Add client')
				: T('编辑客户端 - ', 'Edit client - ') + (p.name || ''), [
				E('div', { 'class': 'cbi-value' }, [
					E('label', { 'class': 'cbi-value-title' }, [ T('名称', 'Name') ]),
					E('div', { 'class': 'cbi-value-field' }, [ nameIn ])
				]),
				E('div', { 'class': 'cbi-value' }, [
					E('label', { 'class': 'cbi-value-title' }, [ T('客户端 AllowedIPs', 'Client AllowedIPs') ]),
					E('div', { 'class': 'cbi-value-field' }, [
						allowedIn,
						E('div', { 'style': 'margin-top:6px' }, presetBtns),
						E('div', { 'class': 'cbi-value-description' }, [ T('多个网段用逗号分隔；全局代理为 0.0.0.0/0（暂只处理 IPv4 分流）', 'Separate subnets with commas; all traffic is 0.0.0.0/0 (only IPv4 split is handled for now)') ])
					])
				]),
				E('div', { 'class': 'cbi-value' }, [
					E('label', { 'class': 'cbi-value-title' }, [ T('客户端 DNS', 'Client DNS') ]),
					E('div', { 'class': 'cbi-value-field' }, [ dnsIn ])
				]),
				E('div', { 'class': 'cbi-value' }, [
					E('label', { 'class': 'cbi-value-title' }, [ T('客户端侧子网', 'Client-side subnets') ]),
					E('div', { 'class': 'cbi-value-field' }, [
						remoteIn,
						E('div', { 'class': 'cbi-value-description' }, [ T('填写对端路由器后面的网段，逗号分隔，v4/v6 均可；本机 LAN 可直接访问这些网段。对端路由器需自行开启转发并放行该网段', 'Subnets behind the remote router, comma separated, IPv4 or IPv6. Your LAN can then reach them; the remote router must enable forwarding and allow this subnet itself') ])
					])
				]),
				E('div', { 'class': 'cbi-value' }, [
					E('label', { 'class': 'cbi-value-title' }, [ T('客户端 MTU', 'Client MTU') ]),
					E('div', { 'class': 'cbi-value-field' }, [
						mtuIn,
						E('div', { 'class': 'cbi-value-description' }, [ T('可选，写入生成的客户端配置（576-1500）；默认 1420，留空即默认', 'Optional, written into the generated client config (576-1500); default 1420 when empty') ])
					])
				]),
				E('div', { 'class': 'cbi-value' }, [
					E('label', { 'class': 'cbi-value-title' }, [ T('到期时间', 'Expires') ]),
					E('div', { 'class': 'cbi-value-field' }, [
						expIn,
						E('div', { 'class': 'cbi-value-description' }, [ T('留空表示永久有效；到期后自动禁用（每 60 秒检查）', 'Empty means no expiry; expired clients are disabled automatically (checked every 60 seconds)') ])
					])
				]),
				E('div', { 'class': 'right' }, [
					E('button', { 'class': 'btn', 'style': 'margin-right:8px', 'click': function() { ui.hideModal(); } }, [ T('取消', 'Cancel') ]),
					E('button', { 'class': 'btn cbi-button cbi-button-apply', 'click': function() {
						var req = isNew
							? callAdd(currentIface, nameIn.value, allowedIn.value, dnsIn.value, dateToTs(expIn.value), remoteIn.value, mtuIn.value)
							: callUpdate(currentIface, p.pubkey, nameIn.value, allowedIn.value, dnsIn.value, dateToTs(expIn.value), remoteIn.value, mtuIn.value);
						req.then(function(res) {
							if (!res || res.ok === false) {
								notify((res && res.error) || T('保存失败', 'Save failed'), 'danger');
								return;
							}
							ui.hideModal();
							if (isNew) {
								notify(T('已添加客户端 ', 'Client added: ') + res.name, 'success');
								showConfig(res.name, res.config, res.address);
							}
							else {
								notify(T('已更新客户端配置', 'Client configuration updated'), 'success');
							}
							self.refresh();
						}).catch(function(e) {
							notify(T('保存失败: ', 'Save failed: ') + e, 'danger');
						});
					} }, [ T('保存', 'Save') ])
				])
			]);
		}

		function showEdit(p) {
			showClientForm(p);
		}

		function showAdd() {
			showClientForm(null);
		}

		function showImport() {
			var ta = E('textarea', {
				'class': 'cbi-input-textarea',
				'rows': 8,
				'style': 'width:100%;font-family:monospace;font-size:12px',
				'placeholder': T('粘贴客户端 .conf 内容（PrivateKey、Address、Peer 段）', 'Paste the client .conf content (PrivateKey, Address, Peer sections)')
			});
			ui.showModal(T('导入客户端配置', 'Import client config'), [
				ta,
				E('div', { 'class': 'right' }, [
					E('button', { 'class': 'btn', 'style': 'margin-right:8px', 'click': function() { ui.hideModal(); } }, [ T('取消', 'Cancel') ]),
					E('button', { 'class': 'btn cbi-button cbi-button-add', 'click': function() {
						callImport(currentIface, ta.value, '').then(function(res) {
							if (!res || res.ok === false) {
								notify((res && res.error) || T('导入失败', 'Import failed'), 'danger');
								return;
							}
							ui.hideModal();
							notify(T('已导入客户端 ', 'Client imported: ') + res.name, 'success');
							showConfig(res.name, res.config, res.address);
							self.refresh();
						}).catch(function(e) {
							notify(T('导入失败: ', 'Import failed: ') + e, 'danger');
						});
					} }, [ T('导入', 'Import') ])
				])
			]);
		}

		var tbody = E('tbody', {});

		function showCreate() {
			var nameIn = E('input', { 'class': 'cbi-input-text', 'placeholder': T('例如 wg1', 'e.g. wg1') });
			ui.showModal(T('新建 WireGuard 实例', 'New WireGuard instance'), [
				E('div', { 'class': 'cbi-value' }, [
					E('label', { 'class': 'cbi-value-title' }, [ T('实例名', 'Instance name') ]),
					E('div', { 'class': 'cbi-value-field' }, [
						nameIn,
						E('div', { 'class': 'cbi-value-description' }, [
							T('只允许字母、数字与下划线，例如 wg1；隧道网段与监听端口会自动分配，创建后可在服务器设置中修改', 'Letters, digits and underscores only, e.g. wg1; the tunnel subnet and listen port are assigned automatically and can be changed in the server settings')
						])
					])
				]),
				E('div', { 'class': 'right' }, [
					E('button', { 'class': 'btn', 'style': 'margin-right:8px', 'click': function() { ui.hideModal(); } }, [ T('取消', 'Cancel') ]),
					E('button', { 'class': 'btn cbi-button cbi-button-add', 'click': function() {
						var nm = (nameIn.value || '').trim();
						if (!nm) {
							notify(T('请输入实例名', 'Please enter an instance name'), 'warning');
							return;
						}
						callCreate(nm).then(function(res) {
							if (!res || res.ok === false) {
								notify((res && res.error) || T('创建失败', 'Create failed'), 'danger');
								return;
							}
							return callSave({
								iface: nm,
								enabled: true,
								listen_port: res.listen_port,
								address: res.address,
								dns: '',
								endpoint: '',
								mtu: '',
								nat: false,
								allow_router: false,
								isolate_clients: false
							}).then(function(sv) {
								if (!sv || sv.ok === false)
									notify((sv && sv.error) || T('实例已创建，但应用防火墙失败', 'Instance created, but applying firewall rules failed'), 'warning');
								ui.hideModal();
								try { localStorage.setItem('wgmanager.iface', nm); } catch (e) {}
								notify(T('已创建实例 ' + nm + '，请填写公网地址后保存', 'Instance ' + nm + ' created. Fill in the public endpoint and save.'), 'success');
								window.location.reload();
							});
						}).catch(function(e) {
							notify(T('创建失败: ', 'Create failed: ') + e, 'danger');
						});
					} }, [ T('创建', 'Create') ])
				])
			]);
		}

		function showDelete() {
			if (!currentIface) {
				notify(T('请先选择一个实例', 'Please select an instance first'), 'warning');
				return;
			}
			var target = currentIface;
			ui.showModal(T('删除实例 - ', 'Delete instance - ') + target, [
				E('p', { 'style': 'color:#c62828' }, [
					T('将删除接口 ' + target + '、其全部客户端（含私钥记录）、对应防火墙规则与 NAT 规则，且不可恢复。',
					  'This deletes interface ' + target + ', all of its clients (including private key records), the firewall and NAT rules. It cannot be undone.')
				]),
				E('p', {}, [ T('如需保留客户端配置，请先在「服务器设置」里点「备份配置」。', 'To keep the client configurations, use "Backup config" in the server settings first.') ]),
				E('div', { 'class': 'right' }, [
					E('button', { 'class': 'btn', 'style': 'margin-right:8px', 'click': function() { ui.hideModal(); } }, [ T('取消', 'Cancel') ]),
					E('button', { 'class': 'btn cbi-button cbi-button-remove', 'click': function() {
						callDeleteInstance(target).then(function(res) {
							if (!res || res.ok === false) {
								notify((res && res.error) || T('删除失败', 'Delete failed'), 'danger');
								return;
							}
							try {
								if (localStorage.getItem('wgmanager.iface') === target)
									localStorage.removeItem('wgmanager.iface');
							} catch (e) {}
							ui.hideModal();
							notify(T('已删除实例 ', 'Instance deleted: ') + target, 'success');
							window.location.reload();
						}).catch(function(e) {
							notify(T('删除失败: ', 'Delete failed: ') + e, 'danger');
						});
					} }, [ T('删除', 'Delete') ])
				])
			]);
		}

		function peerRow(p) {
			var online = isOnline(p);
			var addr = addrText(p);
			return E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td' }, [
					E('div', {}, [ p.name || '-' ]),
					addr != '-'
						? E('div', { 'style': 'margin-top:2px;font-size:12px;color:#666;white-space:pre-line;word-break:break-all' }, [ addr ])
						: ''
				]),
				E('td', { 'class': 'td', 'style': 'font-size:12px;word-break:break-all;white-space:pre-line' }, [
					(p.client_allowed_ips || '0.0.0.0/0').split(',').map(function(s) { return s.trim(); }).join('\n'),
					p.remote_subnets
						? E('div', { 'style': 'margin-top:4px;color:#666' }, [
							T('对端网段：', 'Remote subnets: ') + p.remote_subnets.split(',').map(function(s) { return s.trim(); }).join(', ')
						])
						: ''
				]),
				E('td', { 'class': 'td' }, [
					E('span', {
						'style': 'color:' + (p.disabled ? '#999' : (online ? '#2e7d32' : '#b26a00'))
					}, [ p.disabled ? T('已禁用', 'Disabled') : (online ? T('在线', 'Online') : T('离线', 'Offline')) ])
				]),
				E('td', { 'class': 'td' }, [
					E('div', {}, [ fmtTime(p.handshake) ]),
					p.expires
						? E('div', { 'style': p.expired ? 'color:#c62828' : '' }, [ T('到期：', 'Expires: ') + fmtDate(p.expires) ])
						: ''
				]),
				E('td', { 'class': 'td' }, [ fmtBytes(p.rx) + ' / ' + fmtBytes(p.tx) ]),
				E('td', { 'class': 'td' }, [
					E('button', {
						'class': 'btn cbi-button', 'style': 'margin-right:4px',
						'click': function() {
							callToggle(currentIface, p.pubkey, !p.disabled).then(function(res) {
								if (!res || res.ok === false) {
									notify((res && res.error) || T('操作失败', 'Operation failed'), 'danger');
									return;
								}
								self.refresh();
							});
						}
					}, [ p.disabled ? T('启用', 'Enable') : T('禁用', 'Disable') ]),
					E('button', {
						'class': 'btn cbi-button', 'style': 'margin-right:4px',
						'click': function() {
							callExport(currentIface, p.pubkey).then(function(res) {
								if (!res || res.ok === false) {
									notify((res && res.error) || T('导出失败', 'Export failed'), 'danger');
									return;
								}
								showConfig(p.name, res.config, p.address);
							});
						}
					}, [ T('二维码', 'QR code') ]),
					E('button', {
						'class': 'btn cbi-button', 'style': 'margin-right:4px',
						'click': function() { showEdit(p); }
					}, [ T('编辑', 'Edit') ]),
					E('button', {
						'class': 'btn cbi-button cbi-button-remove',
						'click': function() {
							if (!confirm(T('确定删除客户端 ' + (p.name || '') + ' ？', 'Delete client ' + (p.name || '') + '?')))
								return;
							callDel(currentIface, p.pubkey).then(function(res) {
								if (!res || res.ok === false) {
									notify((res && res.error) || T('删除失败', 'Delete failed'), 'danger');
									return;
								}
								self.refresh();
							});
						}
					}, [ T('删除', 'Delete') ])
				])
			]);
		}

		var lastPeers = [];
		var pageSize = 10;
		var page = 1;
		var inFilter = E('input', {
			'class': 'cbi-input-text', 'type': 'text', 'style': 'width:200px;max-width:200px',
			'placeholder': T('按名称、地址或网段过滤', 'Filter by name, address or subnet')
		});
		inFilter.addEventListener('input', function() {
			page = 1;
			renderPeers(lastPeers, true);
		});

		var selPageSize = E('select', {
			'class': 'cbi-input-select', 'style': 'width:72px;min-width:0',
			'change': function() {
				pageSize = parseInt(this.value, 10) || 10;
				page = 1;
				renderPeers(lastPeers, true);
			}
		}, [ '10', '20', '50', '100' ].map(function(n) {
			return E('option', { 'value': n }, [ n ]);
		}));
		selPageSize.value = String(pageSize);
		var btnPrev = E('button', {
			'class': 'btn cbi-button', 'style': 'margin-left:6px',
			'click': function() { if (page > 1) { page--; renderPeers(lastPeers, true); } }
		}, [ T('上一页', 'Prev') ]);
		var btnNext = E('button', {
			'class': 'btn cbi-button', 'style': 'margin-left:4px',
			'click': function() { page++; renderPeers(lastPeers, true); }
		}, [ T('下一页', 'Next') ]);
		var pageInfo = E('span', { 'style': 'margin-left:8px;color:#666;font-size:12px' }, [ '' ]);

		function updatePager(total) {
			var pages = Math.max(1, Math.ceil(total / pageSize));
			btnPrev.disabled = page <= 1;
			btnNext.disabled = page >= pages;
			pageInfo.textContent = T('第 ' + page + ' / ' + pages + ' 页 · 共 ' + total + ' 个',
				'Page ' + page + ' of ' + pages + ' · ' + total);
		}

		function peerMatches(p, q) {
			var hay = [ p.name, p.address, p.address6, p.client_allowed_ips, p.remote_subnets ].join(' ').toLowerCase();
			return hay.indexOf(q) >= 0;
		}

		// 每次刷新只重建当前页，行数受 pageSize 限制
		function renderPeers(peers, keep) {
			if (!keep)
				lastPeers = peers || [];
			var q = (inFilter.value || '').trim().toLowerCase();
			var list = q ? lastPeers.filter(function(p) { return peerMatches(p, q); }) : lastPeers;
			var pages = Math.max(1, Math.ceil(list.length / pageSize));
			if (page > pages)
				page = pages;
			if (page < 1)
				page = 1;
			var start = (page - 1) * pageSize;
			var slice = list.slice(start, start + pageSize);
			updatePager(list.length);
			while (tbody.firstChild)
				tbody.removeChild(tbody.firstChild);
			if (!slice.length) {
				var msg = (lastPeers.length && q)
					? T('没有匹配的客户端', 'No matching clients')
					: T('暂无客户端，点击上方"添加客户端"创建', 'No clients yet. Use the "Add client" field above.');
				tbody.appendChild(E('tr', { 'class': 'tr' }, [
					E('td', { 'class': 'td', 'colspan': 6, 'style': 'text-align:center;color:#888' }, [ msg ])
				]));
				return;
			}
			for (var i = 0; i < slice.length; i++)
				tbody.appendChild(peerRow(slice[i]));
		}

		var table = E('table', { 'class': 'table' }, [
			E('thead', {}, [
				E('tr', { 'class': 'tr table-titles' }, [
					E('th', { 'class': 'th' }, [ T('名称', 'Name') ]),
					E('th', { 'class': 'th' }, [ T('分流', 'Split tunnel') ]),
					E('th', { 'class': 'th' }, [ T('状态', 'Status') ]),
					E('th', { 'class': 'th' }, [ T('最近握手', 'Last handshake') ]),
					E('th', { 'class': 'th' }, [ T('接收 / 发送', 'Received / Sent') ]),
					E('th', { 'class': 'th' }, [ T('操作', 'Actions') ])
				])
			]),
			tbody
		]);

		var statusNode = E('span', {});
		var serverPub = '';

		function shortKey(k) {
			if (!k || k == '-')
				return '-';
			return k.length > 10 ? k.substr(0, 10) + '...' : k;
		}

		var pubNode = E('code', { 'style': 'font-size:12px;word-break:break-all' }, [ '-' ]);
		var pubCopy = E('button', {
			'class': 'btn cbi-button', 'style': 'margin-left:8px',
			'click': function() {
				if (!serverPub)
					notify(T('尚未生成服务端密钥', 'Server key not generated yet'), 'warning');
				else
					copyText(serverPub);
			}
		}, [ T('复制', 'Copy') ]);

		var checkBar = E('div', {
			'style': 'display:none;margin:8px 0;padding:8px 12px;border-radius:4px;border:1px solid #ffd54f;background:#fff8e1;color:#8d6e00;font-size:13px'
		}, []);
		var lastIssues = [];

		function issueLabel(level) {
			return level == 'error' ? T('错误', 'Error') : (level == 'warn' ? T('警告', 'Warning') : T('提示', 'Info'));
		}

		function fixable(issues) {
			for (var i = 0; i < issues.length; i++) {
				if (issues[i].fix)
					return true;
			}
			return false;
		}

		function renderCheck(issues) {
			lastIssues = issues || [];
			while (checkBar.firstChild)
				checkBar.removeChild(checkBar.firstChild);
			if (!lastIssues.length) {
				checkBar.style.display = 'none';
				return;
			}
			checkBar.style.display = 'block';
			checkBar.appendChild(E('strong', {}, [ T('检测到 ' + lastIssues.length + ' 项配置不一致', lastIssues.length + ' configuration issue(s) detected') ]));
			checkBar.appendChild(E('span', { 'style': 'margin-left:8px' }, [
				E('button', { 'class': 'btn cbi-button', 'style': 'margin-right:6px', 'click': function() { showIssues(); } }, [ T('查看', 'Details') ]),
				fixable(lastIssues) ? E('button', { 'class': 'btn cbi-button cbi-button-apply', 'click': function() { doRepair(); } }, [ T('一键修复', 'Repair all') ]) : ''
			]));
		}

		function showIssues() {
			var body = [];
			if (!lastIssues.length) {
				body.push(E('p', {}, [ T('未发现配置不一致，插件配置与系统状态一致。', 'No inconsistencies found. The plugin state matches the system.') ]));
			}
			else {
				lastIssues.forEach(function(it) {
					body.push(E('div', { 'style': 'margin-bottom:8px;font-size:13px;line-height:1.5' }, [
						E('span', {
							'style': 'display:inline-block;min-width:44px;margin-right:6px;color:' + (it.level == 'error' ? '#c62828' : (it.level == 'warn' ? '#b26a00' : '#666'))
						}, [ issueLabel(it.level) ]),
						E('span', {}, [ (it.client ? '[' + it.client + '] ' : '') + (it.detail || it.code) ]),
						it.fix ? '' : E('span', { 'style': 'color:#888' }, [ ' ' + T('（需手动处理）', '(manual)') ])
					]));
				});
			}
			ui.showModal(T('配置自检', 'Configuration check'), body.concat([
				E('div', { 'class': 'right' }, [
					E('button', { 'class': 'btn', 'style': 'margin-right:8px', 'click': function() { ui.hideModal(); } }, [ T('关闭', 'Close') ]),
					fixable(lastIssues) ? E('button', { 'class': 'btn cbi-button cbi-button-apply', 'click': function() { doRepair(); } }, [ T('一键修复', 'Repair all') ]) : ''
				])
			]));
		}

		function doRepair() {
			return callRepair(currentIface).then(function(res) {
				if (!res || res.ok === false) {
					notify((res && res.error) || T('修复失败', 'Repair failed'), 'danger');
					return;
				}
				ui.hideModal();
				var n = (res.fixed || []).length;
				notify(T('已修复 ' + n + ' 项', 'Repaired ' + n + ' item(s)'), n ? 'success' : 'info');
				renderCheck(res.issues || []);
				callConfig(currentIface).then(function(c) {
					cfg = c || {};
					applyConfig(cfg);
				}).catch(function() {});
				self.refresh();
				self.reloadInstances();
			}).catch(function(e) {
				notify(T('修复失败: ', 'Repair failed: ') + e, 'danger');
			});
		}

		function runCheck() {
			return callCheck(currentIface).then(function(res) {
				renderCheck((res && res.issues) || []);
				return lastIssues;
			}).catch(function() { return lastIssues; });
		}

		function renderStatus(s) {
			var text = T('未配置', 'Not configured');
			if (s && s.exists)
				text = s.running ? T('运行中', 'Running') : (s.enabled ? T('已启用但未运行', 'Enabled but not running') : T('未启用', 'Disabled'));
			statusNode.textContent = '';
			statusNode.appendChild(E('span', {}, [ T('当前状态：', 'Status: ') ]));
			statusNode.appendChild(E('span', {
				'style': (s && s.exists && s.running) ? 'color:#2e7d32;font-weight:600' : ''
			}, [ text ]));
			serverPub = s && s.server_pubkey ? s.server_pubkey : '';
			pubNode.textContent = shortKey(serverPub);
			pubNode.title = serverPub;
		}

		// 轮询失败时只在第一次弹通知，避免每分钟刷屏；成功后复位
		var refreshFailed = false;
		self.refresh = function() {
			return callStatus(currentIface).then(function(s) {
				refreshFailed = false;
				renderStatus(s);
				renderPeers(s && s.peers || []);
			}).catch(function(e) {
				if (refreshFailed)
					return;
				refreshFailed = true;
				notify(T('获取状态失败: ', 'Failed to get status: ') + e, 'danger');
			});
		};

		renderStatus(st);
		renderPeers(st.peers || []);
		poll.add(function() {
			if (document.hidden)
				return Promise.resolve();
			return self.refresh();
		}, 15);
		runCheck();

		return E('div', {}, [
			E('h2', {}, [
				T('WireGuard 管理', 'WireGuard Manager'),
				cfg.version ? E('span', { 'style': 'margin-left:8px;font-size:12px;color:#888;font-weight:400' }, [ 'v' + cfg.version ]) : ''
			]),
			E('p', { 'style': 'color:#666;margin-bottom:4px' }, [ statusNode ]),
			E('p', { 'style': 'color:#666' }, [ T('服务端公钥：', 'Server public key: '), pubNode, pubCopy ]),
			checkBar,

			E('h3', {}, [ T('管理实例', 'Instances') ]),
			E('div', { 'class': 'cbi-map' }, [
				E('div', { 'class': 'cbi-value' }, [
					E('label', { 'class': 'cbi-value-title' }, [ T('实例', 'Instance') ]),
					E('div', { 'class': 'cbi-value-field' }, [
						inIface,
						E('button', { 'class': 'btn cbi-button cbi-button-add', 'style': 'margin-left:8px', 'click': showCreate }, [ T('新建实例', 'New instance') ]),
						E('button', { 'class': 'btn cbi-button cbi-button-remove', 'style': 'margin-left:8px', 'click': showDelete }, [ T('删除实例', 'Delete instance') ]),
						E('div', { 'class': 'cbi-value-description' }, [
							T('切换实例会刷新下方服务器设置与客户端列表；每个实例独立分配隧道网段、监听端口与防火墙规则', 'Switching refreshes the server settings and client list below; each instance has its own tunnel subnet, listen port and firewall rules')
						])
					])
				])
			]),

			E('h3', {}, [ T('服务器设置', 'Server settings') ]),
			E('div', { 'class': 'cbi-map' }, [
				row(T('启用服务', 'Enable service'), inEnabled),
				row(T('监听端口', 'Listen port'), inPort, T('UDP 端口，默认 51820', 'UDP port, default 51820')),
				row(T('隧道地址', 'Tunnel address'), inAddr, T('服务器在隧道内的地址，例如 10.8.0.1/24', 'Server address inside the tunnel, e.g. 10.8.0.1/24')),
				row(T('IPv6 隧道地址', 'IPv6 tunnel address'), inAddr6, T('可选，/64 前缀，例如 fd00:8::1/64；填写后客户端同时分配 IPv6 地址', 'Optional, /64 prefix, e.g. fd00:8::1/64; clients then also get IPv6 addresses')),
				row(T('客户端 DNS', 'Client DNS'), inDns, T('下发给客户端的 DNS，留空则不下发', 'DNS pushed to clients; leave empty to skip')),
				row(T('公网地址', 'Public endpoint'), inEndpoint, T('客户端连接使用的 IPv4/IPv6 或 DDNS 域名；IPv6 会自动加方括号；留空则自动取 WAN 地址', 'IPv4/IPv6 or DDNS host used by clients; IPv6 is bracketed automatically; leave empty to use the WAN address')),
				row('MTU', inMtu, T('默认 1420，留空即默认', 'Default 1420; empty uses the default')),
				row(T('开启 NAT', 'Enable NAT'), inNat, T('允许客户端通过本机访问互联网（masquerade）', 'Let clients reach the Internet through this router (masquerade)')),
				row(T('允许访问路由器', 'Allow router access'), inRouter, T('默认关闭。开启后客户端可访问路由器自身的服务（LuCI、SSH 等）；若把路由器隧道地址当作客户端 DNS，也需要开启', 'Off by default. When on, clients can reach services on this router (LuCI, SSH, etc.); also required if clients use the tunnel address as DNS')),
				row(T('客户端隔离', 'Client isolation'), inIsolate, T('默认关闭。开启后客户端之间（含彼此声明的对端网段）不能互访；已建立的连接仍会放行', 'Off by default. When on, clients cannot reach each other (including subnets declared by other clients); established connections are kept')),
				E('div', { 'class': 'cbi-page-actions' }, [
					E('button', { 'class': 'btn cbi-button cbi-button-apply', 'click': save }, [ T('保存并应用', 'Save & Apply') ]),
					E('button', { 'class': 'btn cbi-button', 'style': 'margin-left:8px', 'click': doBackup }, [ T('备份配置', 'Backup config') ]),
					E('button', { 'class': 'btn cbi-button', 'style': 'margin-left:8px', 'click': showRestore }, [ T('恢复配置', 'Restore config') ]),
					E('button', { 'class': 'btn cbi-button', 'style': 'margin-left:8px', 'click': function() { runCheck().then(function() { showIssues(); }); } }, [ T('配置自检', 'Check config') ])
				])
			]),

			E('h3', {}, [ T('客户端', 'Clients') ]),
			E('div', { 'class': 'cbi-map' }, [
				E('div', { 'style': 'display:flex;align-items:center;flex-wrap:wrap;margin-bottom:8px' }, [
					E('span', { 'style': 'margin-right:8px;font-size:13px;color:#666;white-space:nowrap' }, [ T('筛选', 'Filter') ]),
					inFilter,
					E('button', { 'class': 'btn cbi-button cbi-button-add', 'style': 'margin-left:8px', 'click': showAdd }, [ T('添加客户端', 'Add client') ]),
					E('button', { 'class': 'btn cbi-button', 'style': 'margin-left:8px', 'click': showImport }, [ T('导入配置', 'Import config') ])
				]),
				table,
				E('div', { 'style': 'display:flex;align-items:center;flex-wrap:wrap;margin-top:8px' }, [
					E('span', { 'style': 'font-size:12px;color:#666;margin-right:6px' }, [ T('每页', 'Per page') ]),
					selPageSize, btnPrev, btnNext, pageInfo
				]),
				E('div', { 'class': 'cbi-page-actions' }, [
					E('button', { 'class': 'btn cbi-button', 'click': function() { self.refresh(); } }, [ T('刷新状态', 'Refresh status') ])
				])
			])
		]);
	}
});
