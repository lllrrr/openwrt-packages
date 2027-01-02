'use strict';
'require baseclass';
'require zora.dom as dom';
'require zora.i18n as zi18n';
'require zora.rpc as zrpc';
'require zora.icons as zicons';
'require zora.ui_controls as zui';
'require zora.widgets as zwidgets';
'require zora.settings.shared as S';

var esc = S.esc, safeCall = S.safeCall, fmtBytes = S.fmtBytes, toast = S.toast, COPY_SVG = S.COPY_SVG, L = S.L, formatAgo = S.formatAgo, zConfirm = S.zConfirm, formatGeoHtml = S.formatGeoHtml;

function wgEngineLabel(d) {
	if (!d) return 'WireGuard';
	return d.version || (d.engine === 'kernel' ? 'WireGuard (kernel)' : d.engine === 'wireguard-go' ? 'WireGuard (wireguard-go)' : d.engine === 'sing-box' ? 'WireGuard (sing-box)' : 'WireGuard');
}
function wgEngineShort(d) {
	if (!d) return 'WireGuard';
	if (d.engine === 'kernel') return 'WireGuard (kernel)';
	if (d.engine === 'wireguard-go') return 'wireguard-go';
	if (d.engine === 'sing-box') return 'sing-box';
	return d.version ? String(d.version).replace(/\s+v0\.0\.\d+\S*$/i, '') : 'WireGuard';
}

return baseclass.extend({
	/* ======================================================================
	   SECTION 5: WIREGUARD (WG-HOME SING-BOX ENDPOINT)
	   ====================================================================== */
	renderWg: function(silent) {
		var self = this;
		if (!silent) this.bodyEl.innerHTML = zui.skeletonSettingsGridHtml();
		var tunnelsP = (typeof zrpc.callTunnelsGet === 'function')
			? zrpc.callTunnelsGet().catch(function() { return null; })
			: Promise.resolve(null);
		Promise.all([safeCall(zrpc.callWgGet()), tunnelsP, safeCall(zrpc.callCapabilities())]).then(function(pair) {
			if (self.section !== 'wg') return;
			if (pair[2] && typeof pair[2] === 'object') self.caps = pair[2];
			self.wgData = pair[0] || {};
			self.tunnelsData = pair[1] || null;
			self.paintPreservingScroll(silent, function() { self.paintWg(); });
		});
	},

	paintWg: function() {
		var self = this;
		var d = this.wgData || {};
		var tData = this.tunnelsData;
		var providers = (tData && Array.isArray(tData.providers)) ? tData.providers : [];
		var buildProvidersCard = function() {
			if (!providers.length) return '';
			var activeCnt = (tData && tData.summary && tData.summary.active != null)
				? (Number(tData.summary.active) || 0)
				: providers.filter(function(pr) { return !!(pr && pr.running); }).length;
			var providerLabel = function(pr) {
				if (pr.id === 'https_proxy') return L('HTTPS 反代', 'HTTPS Proxy');
				if (pr.id === 'socks_http') return 'SOCKS5 / HTTP';
				if (pr.id === 'wireguard') return 'WireGuard';
				if (pr.id === 'tailscale') return 'Tailscale';
				if (pr.id === 'zerotier') return 'ZeroTier';
				return pr.label || pr.id || 'Provider';
			};
			var kindLabel = function(k) {
				if (k === 'vpn') return 'VPN';
				if (k === 'mesh') return 'Mesh';
				if (k === 'proxy_inbound') return L('入站', 'Inbound');
				return k ? String(k) : 'Tunnel';
			};
			var installedProviders = providers.filter(function(pr) { return !!(pr && (pr.installed || pr.running)); });
			var standbyProviders = providers.filter(function(pr) { return !!(pr && !pr.installed && !pr.running); });
			var cardsHtml = installedProviders.map(function(pr) {
				var isRun = !!pr.running;
				var isFocused = (pr.id === 'wireguard' && d && d.success !== false);
				var stCls = isRun ? 'is-ok' : 'is-muted';
				var stTxt = isRun ? L('运行中', 'Active') : L('已停止', 'Stopped');
				var chips = [];
				if (pr.engine) chips.push(String(pr.engine));
				if (pr.interface && pr.interface !== pr.engine) chips.push(String(pr.interface));
				if (pr.listen) chips.push(String(pr.listen));
				if (Array.isArray(pr.ips) && pr.ips.length) {
					pr.ips.forEach(function(ip) { if (ip) chips.push(String(ip)); });
				}
				var pCnt = Number(pr.peer_count) || 0;
				if (pCnt > 0) {
					chips.push(pr.online_peers != null
						? (Number(pr.online_peers) + '/' + pCnt + ' ' + L('在线', 'peers'))
						: (pCnt + ' ' + L('节点', 'peers')));
				}
				var noteHtml = '';
				if (pr.id === 'wireguard' || pr.managed) {
					noteHtml = '<div class="zora-tunnel-note"' + (pr.detail ? (' title="' + esc(String(pr.detail)) + '"') : '') + '>' + esc(L('由 Zora 原生托管', 'Managed by Zora')) + '</div>';
				} else if (pr.detail) {
					var detailStr = String(pr.detail).trim();
					var lbl = providerLabel(pr);
					if (detailStr && detailStr !== pr.engine && detailStr !== pr.label && detailStr !== lbl &&
						!/^(reverse proxy|https\s*\/\s*reverse proxy|socks5?\s*\/\s*http|已安装，当前未运行|installed,\s*currently stopped)$/i.test(detailStr)) {
						noteHtml = '<div class="zora-tunnel-note">' + esc(detailStr) + '</div>';
					}
				}
				return '<div class="zora-tunnel-card' + (isRun ? ' is-active' : '') + (isFocused ? ' is-focused' : '') + '">' +
					'<div class="zora-tunnel-card-head">' +
						'<div class="zora-tunnel-card-title">' +
							'<strong>' + esc(providerLabel(pr)) + '</strong>' +
							'<span class="z-tag">' + esc(kindLabel(pr.kind)) + '</span>' +
						'</div>' +
						'<span class="z-status ' + stCls + '"><span class="z-status-dot" aria-hidden="true"></span><span>' + esc(stTxt) + '</span></span>' +
					'</div>' +
					(chips.length ? ('<div class="zora-tunnel-chips">' + chips.map(function(c) { return '<span class="z-tag is-mono mono tabular">' + esc(c) + '</span>'; }).join('') + '</div>') : '') +
					noteHtml +
				'</div>';
			}).join('');
			var standbyHtml = standbyProviders.length
				? ('<div class="zora-tunnel-standby">' +
					'<span class="zora-standby-lbl">' + esc(L('可扩展入口（安装后自动探测）', 'Ready to Auto-Detect')) + '</span>' +
					'<div class="zora-standby-list">' +
						standbyProviders.map(function(pr) {
							return '<span class="zora-standby-pill">' + esc(providerLabel(pr)) + '<span class="zora-standby-sep">·</span><span>' + esc(kindLabel(pr.kind)) + '</span></span>';
						}).join('') +
					'</div>' +
				'</div>')
				: '';
			var sumCls = activeCnt > 0 ? 'is-ok' : 'is-muted';
			return '<article class="bento-card zora-set-card" id="zora-wg-providers-card" style="grid-column:1 / -1;">' +
				'<div class="card-head">' +
					'<div style="min-width:0;"><h2 class="card-title">' + esc(L('隧道与入口提供方', 'Tunnel & Ingress Providers')) + '</h2>' +
					'<p class="zora-card-desc">' + esc(L('自动探测本机 VPN、Mesh 组网与入站代理组件', 'Auto-detected local VPN, mesh, and inbound proxy providers')) + '</p></div>' +
					'<span class="z-status tabular ' + sumCls + '"><span class="z-status-dot" aria-hidden="true"></span><span>' + activeCnt + ' / ' + providers.length + ' ' + esc(L('活跃', 'Active')) + '</span></span>' +
				'</div>' +
				(cardsHtml ? ('<div class="zora-tunnel-grid">' + cardsHtml + '</div>') : '') +
				standbyHtml +
			'</article>';
		};
		if (d.success === false) {
			var pCardOnly = buildProvidersCard();
			var wgProv = providers.find(function(pr) { return pr && pr.id === 'wireguard'; }) || null;
			var wgBaseCaps = this.getCaps();
			var wgEffCaps = (wgBaseCaps.deps && wgBaseCaps.deps.wg && zwidgets.getDepStatus('wg', wgBaseCaps).status !== 'running')
				? wgBaseCaps
				: Object.assign({}, wgBaseCaps, {
					deps: Object.assign({}, wgBaseCaps.deps || {}, {
						wg: { status: (wgProv && wgProv.installed) ? 'stopped' : 'missing', installed: !!(wgProv && wgProv.installed), running: false }
					})
				});
			var wgGuideHtml = (zwidgets && typeof zwidgets.renderDepGuideHtml === 'function')
				? zwidgets.renderDepGuideHtml('wg', wgEffCaps)
				: '<div class="alert-message warning"><h4>' + esc(L('WireGuard 端点未就绪', 'WireGuard Endpoint Not Ready')) + '</h4><p>' + esc(d.error || L('无法读取 WireGuard 配置', 'Unable to read WireGuard config')) + '</p></div>';
			var wgErrNote = d.error ? ('<div class="zora-muted-note mono" style="margin-top:8px;">' + esc(String(d.error)) + '</div>') : '';
			this.bodyEl.innerHTML = '<div class="zora-settings-grid">' + pCardOnly + '<article class="bento-card zora-set-card" id="zora-wg-server-card" style="grid-column:1 / -1;">' + wgGuideHtml + wgErrNote + '</article></div>';
			if (zwidgets && typeof zwidgets.bindDepGuideActions === 'function') zwidgets.bindDepGuideActions(this.bodyEl);
			return;
		}
		var running = !!d.service_running;
		var listening = !!d.listening;
		var peers = d.peers || [];
		var onlineCount = (d.online_peers != null)
			? (Number(d.online_peers) || 0)
			: peers.filter(function(p) { return !!(p && p.online); }).length;
		var engineLabel = wgEngineLabel(d);
		var engineShort = wgEngineShort(d);
		var addr0 = (d.addresses || [])[0] || '';
		var epHost = d.endpoint_host || window.location.hostname || '192.168.1.5';
		var endpoint = epHost + (d.listen_port ? ':' + d.listen_port : '');
		var svcStatus = !running ? L('已停止', 'Stopped') : (listening ? L('UDP 监听中', 'Listening') : L('未监听', 'Not Listening'));
		var svcCls = listening ? 'is-ok' : (running ? 'is-warn' : 'is-muted');
		var peersCls = onlineCount > 0 ? 'is-ok' : 'is-muted';

		this.bodyEl.innerHTML =
			'<div class="zora-settings-grid">' +
				buildProvidersCard() +
				'<article class="bento-card zora-set-card" id="zora-wg-server-card">' +
					'<div class="card-head">' +
						'<div style="min-width:0;">' +
							'<div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">' +
								'<h2 class="card-title">' + esc(L('服务端', 'Server')) + '</h2>' +
								(d.interface ? '<span class="z-tag is-mono mono">' + esc(d.interface) + '</span>' : '') +
							'</div>' +
							'<p class="zora-card-desc mono"' + (engineLabel ? (' title="' + esc(engineLabel) + '"') : '') + '>' + esc(endpoint) + ' · ' + esc(engineShort) + '</p>' +
						'</div>' +
						'<span class="z-status ' + svcCls + '"><span class="z-status-dot" aria-hidden="true"></span><span>' + esc(svcStatus) + '</span></span>' +
					'</div>' +
					'<div class="zora-set-stack">' +
						'<div class="zora-btn-row">' +
							'<button type="button" class="btn-tactile is-primary" data-wg-svc="start" ' + (running ? 'disabled' : '') + '>' + esc(L('启动', 'Start')) + '</button>' +
							'<button type="button" class="btn-tactile" data-wg-svc="restart">' + esc(L('重启', 'Restart')) + '</button>' +
							'<button type="button" class="btn-ghost is-danger-txt" data-wg-svc="stop" ' + (!running ? 'disabled' : '') + '>' + esc(L('停止', 'Stop')) + '</button>' +
							'<label class="zora-check-pill' + (d.enabled ? ' is-on' : '') + '" style="margin-left:auto;"><input type="checkbox" id="zora-wg-boot" ' + (d.enabled ? 'checked' : '') + '><span>' + esc(L('开机自启', 'Autostart')) + '</span></label>' +
						'</div>' +
						'<div class="zora-form-grid-3 zora-form-grid-wg">' +
							'<label class="zora-field"><span>' + esc(L('监听端口', 'Listen Port')) + '</span><input type="number" class="zora-input mono" id="zora-wg-port" value="' + esc(d.listen_port || '') + '"></label>' +
							'<label class="zora-field"><span>' + esc(L('隧道网段 (CIDR)', 'Tunnel CIDR')) + '</span><input type="text" class="zora-input mono" id="zora-wg-addr" value="' + esc(addr0) + '"></label>' +
							'<label class="zora-field"><span>MTU</span><input type="number" class="zora-input mono" id="zora-wg-mtu" value="' + esc(d.mtu != null ? d.mtu : '') + '" placeholder="' + esc(L('默认', 'Default')) + '"></label>' +
						'</div>' +
						'<div class="switch-row">' +
							'<div class="switch-info"><span class="switch-title">' + esc(L('服务端公钥', 'Server Public Key')) + '</span><span class="switch-desc mono"' + (d.server_public_key ? (' data-wg-copy-pk="' + esc(d.server_public_key) + '" title="' + esc(d.server_public_key + ' · ' + L('点击复制公钥', 'Click to copy public key')) + '" role="button" tabindex="0" style="word-break:break-all;cursor:pointer;"') : ' style="word-break:break-all;"') + '>' + esc(d.server_public_key || '-') + '</span></div>' +
							'<button type="button" class="btn-ghost" ' + (d.server_public_key ? ('data-wg-copy-pk="' + esc(d.server_public_key) + '"') : 'disabled') + ' style="flex-shrink:0;">' + esc(zi18n.t('common.copy')) + '</button>' +
						'</div>' +
						'<div class="zora-btn-row">' +
							'<button type="button" class="btn-tactile is-primary" id="zora-wg-save-cfg">' + esc(L('保存参数', 'Save Config')) + '</button>' +
						'</div>' +
					'</div>' +
				'</article>' +

				'<article class="bento-card zora-set-card" id="zora-wg-peers-card">' +
					'<div class="card-head">' +
						'<div style="min-width:0;"><h2 class="card-title">' + esc(L('节点管理', 'Peers')) + '</h2><p class="zora-card-desc">' + esc(L('新建节点自动分配隧道 IP 并生成配置文件与二维码', 'New peers receive an automatic tunnel IP, config, and QR code')) + '</p></div>' +
						(peers.length > 0
							? ('<span class="z-status tabular ' + peersCls + '"><span class="z-status-dot" aria-hidden="true"></span><span>' + onlineCount + ' / ' + peers.length + ' ' + esc(L('在线', 'online')) + '</span></span>')
							: '<span class="z-tag is-mono mono tabular">0</span>') +
					'</div>' +
					'<div class="zora-set-stack">' +
						'<div class="zora-inline-form">' +
							'<input type="text" class="zora-input" id="zora-wg-new-name" placeholder="' + esc(L('新设备名称 (如 iPhone-16, MacBook)', 'Peer name (e.g. iPhone-16, MacBook)')) + '">' +
							'<button type="button" class="btn-tactile is-primary" id="zora-wg-add">' + esc(L('新建节点', 'Add Peer')) + '</button>' +
						'</div>' +
						'<div class="zora-list-stack">' +
							(peers.length ? peers.map(function(p) {
								var pk = p.public_key || '';
								var shortPk = pk.length > 20 ? (pk.slice(0, 10) + '…' + pk.slice(-6)) : pk;
								var hasKey = !!(pk && self.cache.wgConfigs[pk]);
								var isOn = !!p.online;
								var rxB = Number(p.rx_bytes) || 0, txB = Number(p.tx_bytes) || 0;
								var hsTs = Number(p.last_handshake) || 0;
								var hsTxt = hsTs > 0 ? (L('握手 ', 'Handshake ') + formatAgo(hsTs)) : L('从未握手', 'Never connected');
								var liveItems = ['<span class="zora-wg-live-item">' + esc(hsTxt) + '</span>'];
								if (p.endpoint) {
									var epGeoHtml = formatGeoHtml(p.endpoint_geo, p.endpoint_cc || p.cc || p.country_code);
									liveItems.push('<span class="zora-wg-live-item" style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;"><span class="zora-mono-token mono">' + esc(p.endpoint) + '</span>' + (epGeoHtml ? ('<span class="zora-muted-note">' + epGeoHtml + '</span>') : '') + '</span>');
								}
								if (rxB > 0 || txB > 0) liveItems.push('<span class="zora-wg-live-item zora-mono-token mono tabular">' + zicons.ARROW_DN + ' ' + esc(fmtBytes(rxB)) + '  ' + zicons.ARROW_UP + ' ' + esc(fmtBytes(txB)) + '</span>');
								var ipsArr = Array.isArray(p.allowed_ips) ? p.allowed_ips.filter(Boolean) : [];
								var ipsHtml = ipsArr.length
									? ipsArr.map(function(ip) { return '<span class="zora-mono-token mono">' + esc(ip) + '</span>'; }).join(' ')
									: '<span class="zora-mono-token mono">-</span>';
								var keyChipHtml = pk
									? ('<button type="button" class="zora-wg-key-chip mono" data-wg-copy-pk="' + esc(pk) + '" title="' + esc(pk + ' · ' + L('点击复制公钥', 'Click to copy public key')) + '"><span class="zora-wg-meta-lbl">' + esc(L('公钥', 'Key')) + '</span><span>' + esc(shortPk) + '</span>' + COPY_SVG + '</button>')
									: ('<span class="zora-wg-meta-lbl">' + esc(L('公钥', 'Key')) + ' -</span>');
								var peerStCls = isOn ? 'is-ok' : 'is-muted';
								var peerStTxt = isOn ? L('在线', 'Online') : L('待机', 'Idle');
								return '<div class="zora-wg-peer-card">' +
									'<div class="zora-wg-peer-top">' +
										'<div style="min-width:0;flex:1 1 150px;display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' +
											'<strong style="min-width:0;overflow-wrap:anywhere;">' + esc(zrpc.stripEmoji(p.name) || L('未命名节点', 'Unnamed Peer')) + '</strong>' +
											'<span class="z-status ' + peerStCls + '"><span class="z-status-dot" aria-hidden="true"></span><span>' + esc(peerStTxt) + '</span></span>' +
											'<span class="z-tag is-mono mono">' + esc(p.tunnel_ip || '-') + '</span>' +
										'</div>' +
										'<div class="zora-btn-row zora-wg-peer-actions">' +
											'<button type="button" class="btn-tactile is-primary is-sm" data-wg-qr="' + esc(pk) + '">' + esc(hasKey ? L('QR / 配置', 'QR / Config') : L('配置', 'Config')) + '</button>' +
											'<button type="button" class="btn-ghost is-sm" data-wg-rename="' + esc(pk) + '">' + esc(L('改名', 'Rename')) + '</button>' +
											'<button type="button" class="btn-ghost is-sm" data-wg-ips="' + esc(pk) + '">' + esc(L('路由段', 'AllowedIPs')) + '</button>' +
											'<button type="button" class="btn-ghost is-sm is-danger-txt" data-wg-del="' + esc(pk) + '">' + esc(L('删除', 'Delete')) + '</button>' +
										'</div>' +
									'</div>' +
									'<div class="zora-wg-peer-live">' + liveItems.join('') + '</div>' +
									'<div class="zora-wg-peer-meta">' +
										keyChipHtml +
										'<span class="zora-wg-meta-ips"><span class="zora-wg-meta-lbl">' + esc(L('允许网段', 'AllowedIPs')) + '</span> ' + ipsHtml + '</span>' +
									'</div>' +
									'<div class="zora-wg-inline-edit" data-wg-edit-box="' + esc(pk) + '" hidden></div>' +
								'</div>';
							}).join('') : '<div class="zora-empty">' + esc(L('暂无客户端 Peer', 'No WireGuard peers configured')) + '</div>') +
						'</div>' +
					'</div>' +
				'</article>' +
			'</div>';

		var copyPkText = function(text) {
			if (!text) return;
			var fallback = function() {
				var ta = document.createElement('textarea');
				ta.value = text;
				ta.setAttribute('readonly', '');
				ta.style.position = 'fixed';
				ta.style.top = '-9999px';
				ta.style.left = '-9999px';
				document.body.appendChild(ta);
				ta.select();
				var ok = false;
				try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
				document.body.removeChild(ta);
				toast(ok ? L('已复制公钥', 'Public key copied') : L('复制失败，请手动复制', 'Copy failed, please copy manually'), ok ? 'ok' : 'warn');
			};
			if (navigator.clipboard && navigator.clipboard.writeText) {
				navigator.clipboard.writeText(text).then(function() {
					toast(L('已复制公钥', 'Public key copied'), 'ok');
				}).catch(fallback);
			} else {
				fallback();
			}
		};

		this.bodyEl.querySelectorAll('[data-wg-copy-pk]').forEach(function(el) {
			var trigger = function() {
				copyPkText(el.getAttribute('data-wg-copy-pk'));
			};
			el.addEventListener('click', trigger);
			if (el.tagName !== 'BUTTON') {
				el.addEventListener('keydown', function(ev) {
					if (ev.key === 'Enter' || ev.key === ' ') {
						ev.preventDefault();
						trigger();
					}
				});
			}
		});

		this.bodyEl.querySelectorAll('[data-wg-svc]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var act = btn.getAttribute('data-wg-svc');
				var gate = (act === 'stop')
					? zConfirm(L('确认停止 wg-home 服务？所有远程隧道将断开。', 'Stop wg-home service? All active tunnels will disconnect.'), {
						title: L('停止 WireGuard', 'Stop WireGuard'),
						confirmText: L('停止服务', 'Stop Service'),
						danger: true
					})
					: Promise.resolve(true);
				gate.then(function(ok) {
					if (!ok) return;
					btn.disabled = true;
					toast(L('正在执行 wg-home ' + act + '…', 'Running wg-home ' + act + '…'));
					return zrpc.callWgService(act).then(function(res) {
						if (res && res.success === false) throw new Error(res.error || L('操作失败', 'Operation failed'));
						toast('wg-home ' + act + ' ' + L('完成', 'done'), 'ok');
						self.renderWg(true);
					}).catch(function(e) {
						toast(e.message || L('操作失败', 'Operation failed'), 'danger');
						self.renderWg(true);
					});
				});
			});
		});

		var bootChk = document.getElementById('zora-wg-boot');
		if (bootChk) {
			bootChk.addEventListener('change', function() {
				var act = bootChk.checked ? 'enable' : 'disable';
				bootChk.disabled = true;
				zrpc.callWgService(act).then(function(res) {
					if (res && res.success === false) throw new Error(res.error || L('设置失败', 'Update failed'));
					toast(bootChk.checked ? L('已开启 wg-home 开机自启', 'wg-home autostart enabled') : L('已关闭开机自启', 'wg-home autostart disabled'), 'ok');
					self.renderWg(true);
				}).catch(function(e) {
					toast(e.message || L('操作失败', 'Operation failed'), 'danger');
					self.renderWg(true);
				});
			});
		}

		var saveCfg = document.getElementById('zora-wg-save-cfg');
		if (saveCfg) {
			saveCfg.addEventListener('click', function() {
				var pVal = document.getElementById('zora-wg-port').value.trim();
				var aVal = document.getElementById('zora-wg-addr').value.trim();
				var mVal = document.getElementById('zora-wg-mtu').value.trim();
				var argP = (pVal !== '' && Number(pVal) !== d.listen_port) ? String(Number(pVal)) : undefined;
				var argA = (aVal !== '' && aVal !== addr0) ? aVal : undefined;
				var argM = (mVal === '' && d.mtu != null) ? '' : ((mVal !== '' && Number(mVal) !== d.mtu) ? String(Number(mVal)) : undefined);
				if (argP === undefined && argA === undefined && argM === undefined) {
					saveCfg.classList.remove('is-dirty'); self.updateDirtyBar();
					toast(L('配置未发生变化', 'No changes to save'));
					return;
				}
				saveCfg.disabled = true;
				zrpc.callWgSet(argP, argA, argM).then(function(res) {
					if (res && res.success === false) throw new Error(res.error || L('保存失败', 'Save failed'));
					saveCfg.classList.remove('is-dirty'); self.updateDirtyBar();
					toast(L('WireGuard 服务端配置已更新', 'WireGuard server config updated'), 'ok');
					self.renderWg(true);
				}).catch(function(e) {
					saveCfg.disabled = false;
					toast(e.message || L('保存失败', 'Save failed'), 'danger');
				});
			});
		}

		var addBtn = document.getElementById('zora-wg-add');
		if (addBtn) {
			addBtn.addEventListener('click', function() {
				var name = (document.getElementById('zora-wg-new-name').value || '').trim();
				addBtn.disabled = true;
				zrpc.callWgAdd(name).then(function(res) {
					if (!res || res.success === false) throw new Error((res && res.error) || L('创建失败', 'Create failed'));
					if (res.public_key && res.config)
						self.cache.wgConfigs[res.public_key] = res.config;
					toast(L('已创建 WireGuard 节点 ', 'Created WireGuard peer ') + (zrpc.stripEmoji(res.name) || ''), 'ok');
					self.showWgModal(zrpc.stripEmoji(res.name) || L('新客户端节点', 'New Peer'), res.config || '', {
						public_key: res.public_key,
						tunnel_ip: (res.address || '').replace(/\/\d+$/, '')
					});
					self.renderWg(true);
				}).catch(function(e) {
					addBtn.disabled = false;
					toast(e.message || L('创建失败', 'Create failed'), 'danger');
				});
			});
		}

		var findEditBox = function(pk) {
			var boxes = self.bodyEl.querySelectorAll('[data-wg-edit-box]');
			for (var i = 0; i < boxes.length; i++) {
				if (boxes[i].getAttribute('data-wg-edit-box') === pk) return boxes[i];
			}
			return null;
		};

		this.bodyEl.querySelectorAll('[data-wg-qr]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var pk = btn.getAttribute('data-wg-qr');
				var peer = peers.find(function(x) { return x.public_key === pk; }) || {};
				var cached = self.cache.wgConfigs[pk] || '';
				var tmpl = cached || zrpc.buildWgTemplate(d, peer, endpoint);
				self.showWgModal(zrpc.stripEmoji(peer.name) || peer.tunnel_ip || L('WireGuard 节点', 'WireGuard Peer'), tmpl, peer, !cached);
			});
		});

		this.bodyEl.querySelectorAll('[data-wg-rename]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var pk = btn.getAttribute('data-wg-rename');
				var peer = peers.find(function(x) { return x.public_key === pk; }) || {};
				var box = findEditBox(pk);
				if (!box) return;
				box.hidden = false;
				box.innerHTML =
					'<div class="zora-inline-form" style="margin-top:8px;">' +
						'<input type="text" class="zora-input" value="' + esc(zrpc.stripEmoji(peer.name) || '') + '" placeholder="' + esc(L('节点名称', 'Peer name')) + '">' +
						'<button type="button" class="btn-tactile is-primary">' + esc(L('保存', 'Save')) + '</button>' +
						'<button type="button" class="btn-ghost">' + esc(L('取消', 'Cancel')) + '</button>' +
					'</div>';
				var inp = box.querySelector('input');
				box.querySelector('.btn-tactile').addEventListener('click', function() {
					zrpc.callWgRename(pk, inp.value.trim()).then(function() {
						toast(L('节点已重命名', 'Peer renamed'), 'ok');
						self.renderWg(true);
					}).catch(function(e) { toast(e.message || L('操作失败', 'Operation failed'), 'danger'); });
				});
				box.querySelector('.btn-ghost').addEventListener('click', function() { box.hidden = true; });
			});
		});

		this.bodyEl.querySelectorAll('[data-wg-ips]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var pk = btn.getAttribute('data-wg-ips');
				var peer = peers.find(function(x) { return x.public_key === pk; }) || {};
				var box = findEditBox(pk);
				if (!box) return;
				box.hidden = false;
				box.innerHTML =
					'<div class="zora-inline-form" style="margin-top:8px;">' +
						'<input type="text" class="zora-input mono" value="' + esc((peer.allowed_ips || []).join(', ')) + '" placeholder="' + esc(L('例如 10.66.66.2/32', 'e.g. 10.66.66.2/32')) + '">' +
						'<button type="button" class="btn-tactile is-primary">' + esc(L('更新 AllowedIPs', 'Update AllowedIPs')) + '</button>' +
						'<button type="button" class="btn-ghost">' + esc(L('取消', 'Cancel')) + '</button>' +
					'</div>';
				var inp = box.querySelector('input');
				box.querySelector('.btn-tactile').addEventListener('click', function() {
					zrpc.callWgPeerIps(pk, inp.value.trim()).then(function() {
						toast(L('已更新 AllowedIPs', 'AllowedIPs updated'), 'ok');
						self.renderWg(true);
					}).catch(function(e) { toast(e.message || L('更新失败', 'Update failed'), 'danger'); });
				});
				box.querySelector('.btn-ghost').addEventListener('click', function() { box.hidden = true; });
			});
		});

		this.bodyEl.querySelectorAll('[data-wg-del]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var pk = btn.getAttribute('data-wg-del');
				var peer = peers.find(function(x) { return x.public_key === pk; }) || {};
				zConfirm(L('确认删除 WireGuard 节点 ' + (zrpc.stripEmoji(peer.name) || peer.tunnel_ip || '') + '？', 'Delete WireGuard peer ' + (zrpc.stripEmoji(peer.name) || peer.tunnel_ip || '') + '?'), {
					title: L('删除 WireGuard 节点', 'Delete WireGuard Peer'),
					confirmText: L('删除', 'Delete'),
					danger: true
				}).then(function(ok) {
					if (!ok) return;
					btn.disabled = true;
					return zrpc.callWgDel(pk).then(function() {
						if (pk && self.cache && self.cache.wgConfigs)
							delete self.cache.wgConfigs[pk];
						toast(L('已删除 WireGuard 节点', 'WireGuard peer deleted'), 'ok');
						self.renderWg(true);
					}).catch(function(e) {
						btn.disabled = false;
						toast(e.message || L('删除失败', 'Delete failed'), 'danger');
					});
				});
			});
		});
	},

	showWgModal: function(title, confText, peer, isTemplate) {
		if (window.ZoraShell && window.ZoraShell.closeOverlays)
			window.ZoraShell.closeOverlays();

		var host = document.getElementById('zora-overlays-root') || document.body;
		host.querySelectorAll('#zora-wg-modal, .zora-wg-modal[data-zora-closing="1"]').forEach(function(el) {
			if (el.parentNode) el.parentNode.removeChild(el);
		});

		var modal = E('div', { 'class': 'glass-modal glass-overlay-panel zora-wg-modal', 'id': 'zora-wg-modal', 'role': 'dialog', 'aria-modal': 'true' }, [
			E('div', { 'class': 'sheet-grabber', 'aria-hidden': 'true' }),
			E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:12px;' }, [
				E('div', { 'style': 'min-width:0;flex:1;' }, [
					E('div', { 'class': 'zora-overlay-title' }, title),
					E('div', { 'class': 'zora-overlay-sub mono' },
						isTemplate
							? L('配置模板 (sing-box 不保存客户端私钥)', 'Config template (sing-box does not store client private keys)')
							: L('完整客户端配置 (.conf) · 可直接扫码导入', 'Full client config (.conf) · Ready for QR import'))
				]),
				E('button', { 'type': 'button', 'class': 'btn-ghost is-sm', 'id': 'zora-wg-modal-close' }, L('关闭', 'Close'))
			]),
			isTemplate ? E('div', { 'class': 'alert-message info', 'style': 'margin-bottom:12px;font-size:12px;' }, L('服务端不存储客户端私钥，已有节点仅展示配置模板；如需扫码导入请新建节点', 'Server does not retain client private keys. Existing peers show a template only; create a new peer to generate a scannable QR code.')) : null,
			E('div', { 'class': 'zora-wg-modal-grid', 'style': isTemplate ? 'grid-template-columns:minmax(0, 1fr);' : '' }, [
				isTemplate ? null : E('div', { 'class': 'zora-wg-qr-box', 'id': 'zora-wg-modal-qr' }),
				E('pre', { 'class': 'zora-wg-conf-pre mono', 'id': 'zora-wg-modal-conf' }, confText)
			].filter(Boolean)),
			E('div', { 'class': 'zora-btn-row', 'style': 'margin-top:14px;justify-content:flex-end;' }, [
				E('button', { 'type': 'button', 'class': 'btn-ghost', 'id': 'zora-wg-modal-copy' }, L('复制配置', 'Copy Config')),
				E('button', { 'type': 'button', 'class': 'btn-tactile is-primary', 'id': 'zora-wg-modal-dl' }, L('下载 .conf', 'Download .conf'))
			])
		].filter(Boolean));

		var scrim = document.getElementById('zora-scrim');
		if (scrim) scrim.classList.add('is-open');
		document.body.classList.add('zora-overlay-lock');
		host.appendChild(modal);
		void modal.offsetWidth;
		modal.classList.add('is-open');

		if (!isTemplate)
			zrpc.renderQrInto(document.getElementById('zora-wg-modal-qr'), confText);

		var closeFn = function() {
			if (window.ZoraShell && window.ZoraShell.dismissDynamicOverlay) {
				window.ZoraShell.dismissDynamicOverlay(modal);
			} else if (!window.ZoraShell || !window.ZoraShell.closeOverlays) {
				modal.remove();
			}
			if (window.ZoraShell && window.ZoraShell.closeOverlays) {
				window.ZoraShell.closeOverlays();
			} else {
				var sEl = document.getElementById('zora-scrim');
				if (sEl) sEl.classList.remove('is-open');
				document.body.classList.remove('zora-overlay-lock');
			}
		};
		document.getElementById('zora-wg-modal-close').addEventListener('click', closeFn);
		var fallbackCopy = function(text) {
			var ta = document.createElement('textarea');
			ta.value = text;
			ta.setAttribute('readonly', '');
			ta.style.position = 'fixed';
			ta.style.top = '-9999px';
			ta.style.left = '-9999px';
			document.body.appendChild(ta);
			ta.select();
			var ok = false;
			try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
			document.body.removeChild(ta);
			if (ok) toast(L('已复制到剪贴板', 'Copied to clipboard'), 'ok');
			else toast(L('复制失败，请手动复制', 'Copy failed, please copy manually'), 'warn');
		};
		document.getElementById('zora-wg-modal-copy').addEventListener('click', function() {
			if (navigator.clipboard && navigator.clipboard.writeText) {
				navigator.clipboard.writeText(confText).then(function() {
					toast(L('已复制到剪贴板', 'Copied to clipboard'), 'ok');
				}).catch(function() {
					fallbackCopy(confText);
				});
			} else {
				fallbackCopy(confText);
			}
		});
		document.getElementById('zora-wg-modal-dl').addEventListener('click', function() {
			var blob = new Blob([confText], { type: 'text/plain;charset=utf-8' });
			var url = URL.createObjectURL(blob);
			var a = document.createElement('a');
			a.href = url;
			a.download = (title || 'wg-home').replace(/[^A-Za-z0-9._-]/g, '_') + '.conf';
			document.body.appendChild(a);
			a.click();
			document.body.removeChild(a);
			setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
		});
	}
});
