	function renderStatus() {
		var d = state.status;
		updatePluginVersion(d);
		if (!d) {
			renderHeroAlerts([]);
			return;
		}

		// 接管链路异常提示：原先挂在已移除的「运行详情」里，现在直接显示在 Hero 标题下方
		var alerts = [];

		if (d.dns_mode === 'takeover' && d.openclash_hijack && !d.dns_redirect) {
			alerts.push('检测到 Clash DNS 劫持，但把查询收回 53 的规则没有生效，查询可能绕过 AdGuard Home。请在「基础设置」重新保存一次「接管 53 端口」，或检查防火墙状态。');
		}
		// DNSMasq 内置劫持被固件或其它插件重新打开时，过滤会静默失效
		if ((d.dns_mode === 'takeover' || d.dns_mode === 'passwall') && String(d.dnsmasq_redirect || '') === '1') {
			alerts.push('DNSMasq 内置的 DNS 劫持（dns_redirect=1）被重新开启了，它会抢在插件规则之前把查询送到 1745，导致过滤失效。请在「基础设置」重新保存一次当前接管方式。');
		}
		// OpenBox 协同提示：接管 53 自动兼容其「DNSMasq 转发」，其它接管方式会与它抢 DNSMasq 上游字段
		if (d.openbox_installed && (d.openbox_core_running || d.openbox_state === 'conflict')) {
			var obPort = d.openbox_dns_port || 7853;
			var obState = d.openbox_state || '';
			if (d.dns_mode === 'takeover') {
				if (obState === 'upstream_broken') {
					alerts.push('OpenBox 正在运行（DNSMasq 转发 → 127.0.0.1:' + obPort + '），但 DNSMasq 的转发/上游配置没有生效（全量接管需上游指向它，按域名分流需转发规则与默认上游正常），FakeIP/分流会失效。请重新保存一次「接管 53 端口」自动修复。');
				} else if (obState === 'inactive') {
					alerts.push('OpenBox 为「DNSMasq 转发」模式，但内核未运行或 ' + obPort + ' 端口未监听；AdGuard Home 过滤仍生效，但外网解析会失败。请在 OpenBox 面板启动内核。');
				} else if (obState === 'conflict') {
					alerts.push('OpenBox 当前使用「' + (d.openbox_dns_mode || 'hijack') + '」接管 DNS，会与「接管 53 端口」抢占 53。请把 OpenBox 的 DNS 接管改为「DNSMasq 转发」。');
				} else if (obState === 'off') {
					alerts.push('OpenBox 已安装但 DNS 接管处于关闭状态；需要 OpenBox 分流时请在 OpenBox 面板开启「DNSMasq 转发」。');
				}
			} else if (d.dns_mode !== 'none' && (obState === 'ok' || obState === 'upstream_broken' || obState === 'inactive')) {
				alerts.push('检测到 OpenBox 使用「DNSMasq 转发」管理 DNSMasq 上游，与当前接管方式（' + shortModeLabel(d) + '）冲突，建议改用「接管 53 端口」。');
			}
		}
		if (d.dns_mode === 'passwall') {
			if (!d.passwall_enabled) {
				alerts.push('未检测到启用中的 PassWall / PassWall2，查询会经 AdGuard Home 转给本机 DNSMasq（1745），不走 PassWall 分流。');
			} else if (!d.dns_redirect) {
				alerts.push('把查询收回 53 的规则没有生效，查询可能被 PassWall 的劫持抢走。请在「基础设置」重新保存一次「PassWall 前置」。');
			} else {
				// PassWall 自带的 dnsmasq 只接受局域网来源，上游可能是 127.0.0.1 或局域网 IP，
				// 这里只比较端口，避免误报。
				var pswPort = String(d.passwall_dns_port || '');
				var ups = String(d.upstream_current || '');
				var upsPort = (ups.match(/:(\d+)\s*$/) || [])[1] || '';
				if (pswPort && d.upstream_source !== 'custom' && upsPort !== pswPort) {
					alerts.push('AdGuard Home 上游未指向当前 PassWall DNS 端口（' + pswPort +
						'），插件会在端口稳定约 25 秒后自动跟随（短暂重启一次 AdGuard Home）。');
				}
			}
		}
		if (d.dns_mode === 'openclash' && d.openclash_hijack_port &&
			d.openclash_hijack_port !== '53' && d.openclash_hijack_port !== String(d.dns_port)) {
			alerts.push('Clash 把 53 直接劫持到 ' + d.openclash_hijack_port +
				'，查询不经过 DNSMasq，AdGuard Home 被绕过。请改用「Clash 前置」。');
		}
		if (d.dns_mode === 'openclash' && !d.openclash_running) {
			alerts.push('Clash 内核未运行，AdGuard Home 的上游 ' + (d.clash_dns_port || '7874') + ' 不可用，DNS 会解析失败。');
		}
		if (d.dns_mode === 'clashfirst') {
			if (!d.openclash_running) {
				alerts.push('Clash 内核未运行，前置链路无法生效。');
			} else if (!d.openclash_redirect || d.openclash_redirect === '0') {
				alerts.push('Clash 的 DNS 劫持未开启，客户端查询会绕过 AdGuard Home。');
			} else if (!d.openclash_upstream_agh) {
				alerts.push('未检测到指向 127.0.0.1:' + String(d.dns_port) + ' 的 Clash 上游，可保存一次设置或重启 Clash 使其生效。');
			}
		}
		if (d.parental_auto_disabled) {
			alerts.push('连不上 AdGuard 家长控制服务（family.adguard-dns.com），家长控制已自动关闭，避免全屋断网；代理可用后再开启。');
			if (!state.parentalNotified) {
				state.parentalNotified = true;
				showToast('家长控制已自动关闭：连不上 AdGuard 服务端，继续开启会导致断网', 'bad');
			}
		} else {
			state.parentalNotified = false;
			if (d.parental_enabled && d.parental_service_ok === false) {
				alerts.push('家长控制已开启，但连不上 AdGuard 家长控制服务，正在尝试自动关闭；若网络异常请手动关闭家长控制。');
			}
		}

		renderHeroAlerts(alerts);

		updateSteps(d);
		updateOverview(d);

		if (d.update_running && !state.updateTimer) {
			showProgress();
			startProgressPoll();
		}
	}

	// 顶部健康胶囊 + 概览 Hero 的统一渲染
	function shortModeLabel(d) {
		switch (d && d.dns_mode) {
			case 'takeover': return '接管 53';
			case 'passwall': return 'PassWall 前置';
			case 'upstream': return 'DNSMasq 上游';
			case 'openclash': return 'Clash 已接管';
			case 'clashfirst': return 'Clash 前置';
			case 'none': return '仅面板模式';
			default: return modeLabel(d && d.dns_mode, d && d.passwall_flavor);
		}
	}

	function setDot(el, kind) {
		if (!el) return;
		el.className = 'agh-dot' + (kind ? ' is-' + kind : '');
	}

	// Hero 标题下方的接管异常提示：有内容才显示，没有就整块隐藏
	function renderHeroAlerts(list) {
		var box = $('agh-hero-alerts');
		if (!box) return;
		if (!list || !list.length) {
			box.hidden = true;
			box.innerHTML = '';
			return;
		}
		var html = '';
		for (var i = 0; i < list.length; i++) {
			html += '<p class="agh-hero-alert"><span class="agh-hero-alert-tag">配置建议</span><span>' + esc(list[i]) + '</span></p>';
		}
		box.innerHTML = html;
		box.hidden = false;
	}

	function updateOverview(d) {
		var busy = d.update_running || d.action_running;
		var actName = { restart: '重启中', apply: '应用设置中', set_password: '修改密码中' }[d.action_name] || '处理中';
		var mode = d.dns_mode || 'none';

		// 顶栏三枚状态胶囊
		var svcText = busy ? (d.update_running ? '内核安装中' : actName) : (d.running ? '服务运行中' : (d.enabled ? '已启用（未运行）' : '服务已停止'));
		var svcKind = busy ? 'warn' : (d.running ? 'ok' : (d.enabled ? 'warn' : 'bad'));
		var headSvc = $('agh-head-service');
		if (headSvc) headSvc.textContent = svcText;
		setDot($('agh-head-service-dot'), svcKind);

		var headDns = $('agh-head-dns');
		if (headDns) headDns.textContent = (mode === 'none' ? '仅面板模式' : (d.running ? 'DNS · ' + shortModeLabel(d) : 'DNS 未接管'));
		setDot($('agh-head-dns-dot'), d.running && mode !== 'none' ? 'ok' : (mode === 'none' ? '' : 'warn'));

		var headCore = $('agh-head-core');
		if (headCore) headCore.textContent = d.core ? '内核 ' + (d.version || '未知') : '内核未安装';
		setDot($('agh-head-core-dot'), d.core ? 'ok' : 'warn');

		// Hero 标题与链路
		var title = busy ? '正在应用配置…'
			: (d.running ? (mode === 'none' ? '面板模式运行中' : 'DNS 过滤已开启')
				: (d.enabled ? '服务已启用，尚未运行' : '服务已停止'));
		var heroTitle = $('agh-hero-title');
		if (heroTitle) heroTitle.textContent = title;

		var heroState = $('agh-hero-state');
		if (heroState) heroState.textContent = busy ? (d.update_running ? '内核安装中' : actName) : (d.running ? '运行中' : (d.enabled ? '已启用未运行' : '已停止'));
		setDot($('agh-hero-dot'), svcKind);
		var heroCore = $('agh-hero-core');
		if (heroCore) heroCore.textContent = d.core ? '内核 ' + (d.version || '未知') : '内核未安装';

		var lead = $('agh-hero-lead');
		if (lead && !(d.stats && d.stats.ok)) {
			lead.textContent = d.running
				? '服务运行正常，正在读取过滤统计…'
				: (d.core ? '内核已就绪，启用后即可开始拦截；也可以先到「基础设置」调整接管方式。' : '请先在下方完成第 1 步，安装 AdGuard Home 内核。');
		}

		var chain = $('agh-hero-chain');
		if (chain) {
			var parts = String(modeChain(d) || '').split('→').map(function (x) { return x.trim(); }).filter(Boolean);
			if (!parts.length) parts = [shortModeLabel(d)];
			var chainHtml = '';
			for (var i = 0; i < parts.length; i++) {
				var label = 'UPSTREAM';
				if (i === 0) label = 'LAN';
				else if (/AGH|AdGuard/i.test(parts[i])) label = 'AdGuard Home';
				else if (/DNSMasq/i.test(parts[i])) label = 'DNSMasq';
				else if (/Clash/i.test(parts[i])) label = 'Clash DNS';
				else if (/PassWall/i.test(parts[i])) label = 'PassWall DNS';
				else if (/OpenBox/i.test(parts[i])) label = 'OpenBox';
				if (i > 0) chainHtml += '<span class="agh-link"><span>→</span></span>';
				chainHtml += '<span class="agh-node' + (i === 1 ? ' is-brand' : '') + '"><small>' + esc(label) + '</small><b>' + esc(parts[i]) + '</b></span>';
			}
			chain.innerHTML = chainHtml;
		}

		// 服务控制卡
		var stateText = $('agh-service-state-text');
		if (stateText) stateText.textContent = busy ? (d.update_running ? '内核安装中' : actName) : (d.running ? '运行中' : (d.enabled ? '已启用，未运行' : '已停止'));
		var stateHint = $('agh-service-state-hint');
		if (stateHint) {
			stateHint.textContent = d.running
				? ('面板端口 ' + (d.web_port || '—') + ' · 开机自启' + (d.enabled ? '已开启' : '已关闭'))
				: '服务未运行，DNS 已恢复为接管前状态。';
		}
		setDot($('agh-service-state-dot'), svcKind);
		var statePill = $('agh-service-state-pill');
		if (statePill) {
			statePill.textContent = d.running ? '运行中' : (d.enabled ? '待启动' : '已停止');
			statePill.className = 'agh-pill ' + (d.running ? 'agh-pill-ok' : 'agh-pill-muted');
		}

		markStep($('agh-step-core'), d.core ? 'done' : 'active', '1');
		markStep($('agh-step-enable'), d.running ? 'done' : (d.core ? 'active' : ''), '2');
		markStep($('agh-step-open'), d.running ? 'active' : '', '3');
	}

	function markStep(el, status, no) {
		if (!el) return;
		el.classList.toggle('is-done', status === 'done');
		el.classList.toggle('is-active', status === 'active');
		var n = el.querySelector('.agh-step-no');
		if (n) n.textContent = status === 'done' ? '✓' : no;
	}


	function updateSteps(d) {
		if (!d) return;
		var busy = state.busy || d.action_running || d.update_running || state.pluginUpdating;

		var installBtn = $('agh-install-btn');
		var enableBtn = $('agh-enable-btn');
		var panelLink = $('agh-panel-link');
		var noLegacyTarget = d.channel === 'legacy' && !(d.core_update && d.core_update.latest);
		var legacyRisk = d.channel === 'legacy' && d.legacy_config_risk;

		if (installBtn) {
			installBtn.disabled = busy || noLegacyTarget;
			installBtn.textContent = d.core ? '重新安装/更新内核' : '安装内核';
		}
		var coreHint = $('agh-core-hint');
		if (coreHint) {
			var cu = d.core_update;
			var hintText = '';
			var hintWarn = false;
			if (d.core) {
				if (cu && cu.update && cu.latest) {
					hintText = '已安装 ' + (d.version || '未知') + '，发现新版本 v' + cu.latest +
						(cu.beta ? '（预发布版）' : '（正式版）') + '，点击「安装/更新内核」升级';
					hintWarn = true;
				} else {
					var installedChannel = d.core_channel || (isCoreBeta(d) ? 'beta' : 'stable');
					if (d.channel && d.channel !== installedChannel) {
						// 通道已切换但目标版本不高于当前版本时不会有更新提示，这里明确给出切换入口
						hintText = '已安装 ' + (d.version || '未知') + '（' + channelLabel(installedChannel) +
							'），当前为' + channelLabel(d.channel) + '通道' +
							(cu && cu.latest ? '（目标 v' + cu.latest + '）' : '') +
							'，点击「重新安装/更新内核」切换';
						hintWarn = true;
					} else {
						hintText = '已安装，当前版本：' + (d.version || '未知');
						if (isCoreBeta(d)) hintText += '（预发布版，升级大版本前会自动备份配置）';
					}
				}
			} else {
				hintText = d.update_running ? '正在安装...' : '尚未安装内核';
			}
			if (noLegacyTarget && !d.update_running) {
				hintText = '旧版本通道暂无可用目标版本（版本检查未完成或只有一条正式版本线），请稍后刷新';
				hintWarn = true;
			}
			if (legacyRisk && d.config_schema) {
				hintText += '；当前配置为 schema ' + d.config_schema + '，且没有更旧的备份，旧版本内核会拒绝安装';
				hintWarn = true;
			}
			coreHint.className = hintWarn ? 'agh-hint agh-warn' : 'agh-hint';
			coreHint.textContent = hintText;
		}

		if (enableBtn) {
			enableBtn.disabled = !d.core || busy;
			enableBtn.textContent = d.running ? '重新应用设置' : '一键启用';
		}
		var enableHint = $('agh-enable-hint');
		if (enableHint) {
			if (!d.core) enableHint.textContent = '请先完成第 1 步。';
			else if (d.running) enableHint.textContent = '服务正在运行。';
			else if (d.enabled) enableHint.textContent = '已启用但当前未运行，请点击启动或查看日志。';
			else enableHint.textContent = '内核已就绪，可以启用。';
		}

		if (panelLink) {
			if (d.running) {
				panelLink.href = panelUrl(d.web_port);
				panelLink.className = 'agh-btn agh-btn-secondary';
				panelLink.textContent = '打开 AGH 面板';
				panelLink.removeAttribute('aria-disabled');
			} else {
				panelLink.href = '#';
				panelLink.className = 'agh-btn agh-btn-secondary is-disabled';
				panelLink.textContent = '服务未运行';
				panelLink.setAttribute('aria-disabled', 'true');
			}
		}
		var consoleHint = $('agh-console-hint');
		if (consoleHint) {
			consoleHint.textContent = d.running
				? '面板地址：' + panelUrl(d.web_port)
				: '启用服务后即可打开面板。';
		}

		var headerConsole = $('agh-header-console');
		if (headerConsole) {
			if (d.running) {
				headerConsole.href = panelUrl(d.web_port);
				headerConsole.className = 'agh-badge agh-badge-link';
				headerConsole.removeAttribute('aria-disabled');
			} else {
				headerConsole.href = '#';
				headerConsole.className = 'agh-badge agh-badge-link is-disabled';
				headerConsole.setAttribute('aria-disabled', 'true');
			}
		}

		var startBtn = $('agh-start-btn');
		var stopBtn = $('agh-stop-btn');
		var restartBtn = $('agh-restart-btn');
		if (startBtn) startBtn.disabled = busy || d.running;
		if (stopBtn) stopBtn.disabled = busy || (!d.running && !d.enabled);
		if (restartBtn) restartBtn.disabled = busy || !d.core;
	}

