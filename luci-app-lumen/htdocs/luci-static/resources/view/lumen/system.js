'use strict';
'require view';
'require dom';
'require poll';
'require uci';
'require form';
'require ui';
'require lumen.api as api';

function renderOverviewSection(st, refreshFn) {
	st = st || {};
	var stats = st.stats || {};
	var cardStyle = 'flex:1 1 260px;padding:12px 14px;border:1px solid var(--border-color-medium,#d1d5db);border-radius:6px;background:var(--background-color-high,#fff);';
	var titleStyle = 'font-size:12px;color:var(--text-color-medium,#6b7280);margin-bottom:6px;font-weight:600;';
	var rowStyle = 'font-size:13px;line-height:1.65;color:var(--text-color-high,#1f2937);';

	var totalBytes = Number(stats.relay_bytes || 0) + Number(stats.proxy_bytes || 0);
	var activeConns = Number(stats.relay_tcp_active || 0) + Number(stats.relay_udp_active || 0) + Number(stats.proxy_active || 0);

	var runBadge;
	if (!st.enabled)
		runBadge = api.makeBadge('bad', _('已停用'));
	else if (st.running)
		runBadge = api.makeBadge('ok', _('运行中 (PID ') + (st.pid || '-') + ')');
	else if (st.on_demand_idle)
		runBadge = api.makeBadge('info', _('按需待命 (0 KiB RAM)'));
	else
		runBadge = api.makeBadge('warn', _('待重载'));

	var privKb = Number(st.rss_anon_kb || 0) || Number(st.rss_kb || 0);
	var totalKb = Number(st.rss_kb || 0);
	var sharedKb = Math.max(0, totalKb - privKb);
	var rssNode = st.running
		? E('div', {
			'title': _('RssAnon 为 lumend 实际独占物理内存；共享库为系统 OpenSSL / libc 只读共享页，多进程共用不重复占用 RAM')
		}, _('独占内存：') + privKb + _(' KiB（共享库 ') + sharedKb + _(' KiB）'))
		: E('div', {}, _('独占内存：0 KiB'));

	var runServiceAction = function(act, modalTitle) {
		ui.showModal(modalTitle, [ E('p', { 'class': 'spinning' }, _('正在执行服务控制操作...')) ], 'cbi-modal');
		return api.action(act, '').then(function() {
			ui.hideModal();
			return uci.unload('lumen');
		}).then(function() {
			return uci.load('lumen');
		}).then(function() {
			if (typeof refreshFn === 'function')
				return refreshFn();
		}).catch(function(err) {
			ui.hideModal();
			ui.addNotification(null, E('p', _('操作失败：') + (err.message || err)), 'danger');
		});
	};

	return E('div', { 'class': 'cbi-section', 'style': 'padding:12px 14px;margin-bottom:12px;' }, [
		E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:12px;margin-bottom:10px;' }, [
			E('div', { 'style': cardStyle }, [
				E('div', { 'style': titleStyle }, _('运行状态与资源占用')),
				E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px;margin-bottom:6px;' }, [
					runBadge,
					api.makeBadge(st.nft_active ? 'ok' : 'muted', st.nft_active ? _('nftables 已挂载') : _('无数据面规则'))
				]),
				E('div', { 'style': rowStyle }, [
					rssNode,
					E('div', {}, _('并发连接：') + activeConns + _('（反代 ') + (stats.proxy_active || 0) +
						' / TCP ' + (stats.relay_tcp_active || 0) + ' / UDP ' + (stats.relay_udp_active || 0) + '）'),
					E('div', {}, _('累计流量：') + api.formatBytes(totalBytes) + _(' · ACL 拦截：') + (stats.acl_drops || 0))
				])
			]),
			E('div', { 'style': cardStyle }, [
				E('div', { 'style': titleStyle }, _('网络地址与启用统计')),
				E('div', { 'style': rowStyle }, [
					E('div', { 'style': 'word-break:break-all;' }, [
						'IPv6: ',
						st.public_ipv6
							? E('var', {
								'style': 'cursor:pointer;text-decoration:underline;',
								'title': _('点击复制'),
								'click': function() { api.copyTextWithToast(st.public_ipv6, 'IPv6'); }
							}, st.public_ipv6)
							: _('未检测到公网 IPv6')
					]),
					E('div', {}, 'WAN IPv4: ' + (st.wan_ipv4 || '-') + ' · LAN: ' + (st.lan_cidr || '-')),
					E('div', {}, _('动态域名 ') + (st.ddns_total || 0) + _(' · 证书 ') + (st.cert_total || 0) +
						_(' · 反向代理 ') + (st.proxy_total || 0) + _(' · 端口转发 ') + (st.portfwd_total || 0))
				])
			])
		]),
		E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:8px;' }, [
			E('button', {
				'type': 'button',
				'class': 'btn cbi-button cbi-button-apply',
				'click': function() { runServiceAction('reload', _('重载 Lumen 服务')); }
			}, _('启动 / 重载')),
			E('button', {
				'type': 'button',
				'class': 'btn cbi-button cbi-button-reset',
				'click': function() { runServiceAction('stop', _('停止 Lumen 服务')); }
			}, _('停止服务')),
			E('button', {
				'type': 'button',
				'class': 'btn cbi-button cbi-button-neutral',
				'click': function() { api.triggerBackupDownload(); }
			}, _('导出备份 (.tar.gz)')),
			E('button', {
				'type': 'button',
				'class': 'btn cbi-button cbi-button-neutral',
				'click': function() { api.triggerBackupRestore(); }
			}, _('恢复备份 (.tar.gz)'))
		])
	]);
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
		var statusHost = E('div', {});
		var logPreEl = null;
		var autoLogRefresh = false;
		var pollBusy = false;
		var lastSig = api.statusSignature(latestSt);
		var logsLoaded = false;
		var logsLoading = false;

		var loadLogsOnce = function(force) {
			if (logsLoading || (!force && logsLoaded) || !logPreEl) return;
			logsLoading = true;
			api.logs(150).then(function(r) {
				logsLoaded = true;
				if (logPreEl) logPreEl.textContent = (r && r.logs) || _('暂无日志');
			}).catch(function() {}).finally(function() {
				logsLoading = false;
			});
		};

		var refreshStatus = function(force) {
			return api.status().then(function(st) {
				if (st) {
					var sig = api.statusSignature(st);
					latestSt = st;
					if (force || sig !== lastSig) {
						lastSig = sig;
						dom.content(statusHost, renderOverviewSection(st, function() { return refreshStatus(true); }));
					}
				}
			}).catch(function() {});
		};

		dom.content(statusHost, renderOverviewSection(latestSt, function() { return refreshStatus(true); }));

		var onVisChange = function() {
			if (!document.body.contains(statusHost)) {
				document.removeEventListener('visibilitychange', onVisChange);
				return;
			}
			if (!document.hidden && !pollBusy) {
				pollBusy = true;
				refreshStatus(false).finally(function() { pollBusy = false; });
			}
		};
		document.addEventListener('visibilitychange', onVisChange);

		poll.add(function() {
			if (!document.body.contains(statusHost)) {
				document.removeEventListener('visibilitychange', onVisChange);
				return false;
			}
			if (document.hidden || pollBusy) return;
			pollBusy = true;
			var jobs = [ refreshStatus(false) ];
			if (autoLogRefresh && logPreEl && logPreEl.offsetParent !== null) {
				jobs.push(api.logs(180).then(function(r) {
					if (r && r.logs != null)
						logPreEl.textContent = r.logs || _('暂无日志');
				}).catch(function() {}));
			}
			return Promise.all(jobs).finally(function() { pollBusy = false; });
		}, 10);

		var m = new form.Map('lumen', _('服务与维护'),
			_('管理 Lumen 全局运行参数、配置与证书归档备份及底层数据面诊断。'));

		var sg = m.section(form.NamedSection, 'config', 'main');
		sg.addremove = false;
		sg.anonymous = true;

		sg.tab('general', _('全局参数'));
		sg.tab('backup', _('配置备份'));
		sg.tab('logs', _('日志与诊断'));

		var o;
		o = sg.taboption('general', form.Flag, 'enabled', _('启用服务'),
			_('仅启用动态域名或纯 nftables 转发时守护进程保持 0 KiB 按需待命；启用反向代理或跨栈转发时自动常驻。'));
		o.rmempty = false;

		o = sg.taboption('general', form.Value, 'ddns_interval', _('DDNS 定时检测间隔 (分钟)'));
		o.datatype = 'range(1,59)';
		o.default = '5';

		api.addAcmeRenewalOptions(sg, form, 'general');

		o = sg.taboption('general', form.Value, 'acme_email', _('默认 ACME 邮箱 (可选)'));
		o.optional = true;
		o.placeholder = 'admin@example.com';

		o = sg.taboption('general', form.Value, 'tcp_idle', _('TCP 连接空闲超时 (秒)'));
		o.datatype = 'range(30,7200)';
		o.default = '300';

		o = sg.taboption('general', form.Value, 'udp_idle', _('UDP 会话空闲超时 (秒)'));
		o.datatype = 'range(15,1800)';
		o.default = '120';

		o = sg.taboption('general', form.DynamicList, 'custom_suffix', _('多级公共后缀识别表'),
			_('用于准确拆分多级根域名后缀（如 com.cn、eu.org、dpdns.org）。'));
		o.placeholder = 'com.cn';

		var codeBoxStyle = 'max-height:320px;overflow:auto;padding:10px 12px;border-radius:6px;border:1px solid var(--border-color-medium,#d1d5db);background:var(--background-color-low,#f3f4f6);color:var(--text-color-highest,#111827);font-family:monospace;font-size:12px;line-height:1.5;white-space:pre-wrap;word-break:break-all;';

		o = sg.taboption('backup', form.DummyValue, '_backup_panel', _('归档导出与恢复'));
		o.renderWidget = function() {
			return E('div', { 'style': 'line-height:1.6;' }, [
				E('div', { 'style': 'margin-bottom:10px;font-size:13px;color:var(--text-color-medium,#6b7280);' },
					_('完整打包 /etc/config/lumen 与 /etc/lumen（含全部 SSL 证书与私钥）为标准 .tar.gz 归档；支持刷机或更换设备后一键恢复。')),
				E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:8px;' }, [
					E('button', {
						'type': 'button',
						'class': 'btn cbi-button cbi-button-action',
						'click': function(ev) { ev.preventDefault(); api.triggerBackupDownload(); }
					}, _('下载 .tar.gz 备份包')),
					E('button', {
						'type': 'button',
						'class': 'btn cbi-button cbi-button-neutral',
						'click': function(ev) { ev.preventDefault(); api.triggerBackupRestore(); }
					}, _('上传恢复 .tar.gz 备份包'))
				])
			]);
		};

		o = sg.taboption('logs', form.DummyValue, '_log_box', _('运行日志'));
		o.renderWidget = function() {
			var pre = E('pre', { 'style': codeBoxStyle }, _('正在读取日志...'));
			logPreEl = pre;

			var autoCb = E('input', {
				'type': 'checkbox',
				'style': 'margin-right:4px;vertical-align:middle;',
				'change': function() { autoLogRefresh = !!autoCb.checked; }
			});

			return E('div', {}, [
				E('div', { 'style': 'margin-bottom:8px;display:flex;gap:8px;align-items:center;flex-wrap:wrap;' }, [
					E('button', {
						'type': 'button',
						'class': 'btn cbi-button cbi-button-neutral',
						'click': function(ev) {
							ev.preventDefault();
							api.logs(200).then(function(r) { pre.textContent = (r && r.logs) || _('暂无日志'); });
						}
					}, _('刷新')),
					E('button', {
						'type': 'button',
						'class': 'btn cbi-button cbi-button-reset',
						'click': function(ev) {
							ev.preventDefault();
							api.action('clear_logs', '').then(function() { pre.textContent = _('日志已清空'); });
						}
					}, _('清空')),
					E('label', { 'style': 'font-size:12px;cursor:pointer;' }, [ autoCb, _('自动刷新') ])
				]),
				pre
			]);
		};

		o = sg.taboption('logs', form.DummyValue, '_diag_box', _('数据面与防火墙自检'));
		o.renderWidget = function() {
			var dpre = E('pre', { 'style': codeBoxStyle },
				_('点击“执行自检”查看 lumend 套接字监听、fw4 放行规则及 table inet lumen 状态...'));
			return E('div', {}, [
				E('button', {
					'type': 'button',
					'class': 'btn cbi-button cbi-button-neutral',
					'style': 'margin-bottom:8px;',
					'click': function(ev) {
						ev.preventDefault();
						dpre.textContent = _('正在采集进程、监听套接字与 nftables 规则...');
						api.diag().then(function(r) { dpre.textContent = (r && r.diag) || _('无输出'); });
					}
				}, _('执行自检')),
				dpre
			]);
		};

		return m.render().then(function(formEl) {
			var logsPane = formEl.querySelector('div[data-tab="logs"]');
			if (logsPane) {
				logsPane.addEventListener('cbi-tab-active', function() { loadLogsOnce(false); });
				if (logsPane.getAttribute('data-tab-active') === 'true')
					loadLogsOnce(false);
			}
			return E('div', {}, [ statusHost, formEl ]);
		});
	}
});
