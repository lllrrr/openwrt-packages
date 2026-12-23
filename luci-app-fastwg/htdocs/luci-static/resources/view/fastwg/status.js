'use strict';
'require view';
'require ui';
'require poll';
'require fastwg.api as api';

// Copyright (C) 2026 COFFEELB
// SPDX-License-Identifier: GPL-3.0-only

return view.extend({
	_autoRefresh: true,
	_busy: false,
	_root: null,

	load: function() { return api.getOverview(); },
	handleSaveApply: null,
	handleSave: null,
	handleReset: null,

	render: function(data) {
		var self = this;
		api.ensureStylesheet();
		var root = E('div', { 'class': 'fastwg-wrap' });
		this._root = root;
		this._renderContent(root, data);
		poll.add(function() {
			if (!self._autoRefresh || self._busy) return;
			return api.getOverview().then(function(next) {
				if (self._root && self._autoRefresh && !self._busy)
					self._renderContent(self._root, next);
			}).catch(function() {});
		}, 5);
		return root;
	},

	_reload: function(root) {
		var self = this;
		return api.getOverview().then(function(data) {
			self._renderContent(root, data);
		}).catch(function(err) {
			ui.addNotification(null, E('p', err.message || String(err)), 'error');
		});
	},

	_checkItem: function(label, text, kind) {
		var cls = kind === 'ok' ? 'ok' : kind === 'warn' ? 'warn' : kind === 'info' ? 'info' : 'err';
		return E('div', { 'class': 'fastwg-check-item' }, [
			E('span', { 'style': 'font-size:12.5px;' }, label),
			E('span', { 'class': 'fastwg-badge fastwg-badge-' + cls }, text)
		]);
	},

	_setServiceState: function(root, enabled) {
		var self = this;
		self._busy = true;
		api.setServiceState(enabled).then(function(res) {
			self._busy = false;
			if (res && res.ok) {
				ui.addNotification(null, E('p', enabled
					? _('FastWG service started and firewall rule enabled')
					: _('FastWG service stopped (configuration preserved)')), 'info');
				self._reload(root);
			} else {
				ui.addNotification(null, E('p', (res && res.error) || _('Operation failed')), 'error');
			}
		}).catch(function(err) {
			self._busy = false;
			ui.addNotification(null, E('p', err.message || String(err)), 'error');
		});
	},

	_confirmStop: function(root, iface) {
		var self = this;
		api.confirmModal(
			_('Confirm Stop FastWG Service?'),
			_('This will run ifdown %s and set disabled=1 (stays stopped after reboot). For server mode, Allow-FastWG-%s will also be disabled. All keys, settings, and peers are preserved.').format(iface, iface),
			_('Confirm Stop'),
			function() { self._setServiceState(root, 0); },
			_('Note: If you are currently accessing this router through the WireGuard tunnel, stopping the service will disconnect your session immediately.')
		);
	},

	_renderOnboarding: function(root) {
		function roleCard(route, badgeText, badgeCls, title, desc, cta, btnCls) {
			return E('a', { 'class': 'fastwg-onboard-card', 'href': L.url('admin', 'vpn', 'fastwg', route) }, [
				E('div', {}, [
					E('div', { 'class': 'fastwg-onboard-card-top' }, [
						E('div', { 'class': 'fastwg-onboard-card-title', 'style': 'margin:0;' }, title),
						E('span', { 'class': badgeCls ? ('fastwg-badge ' + badgeCls) : 'fastwg-badge' }, badgeText)
					]),
					E('p', { 'class': 'fastwg-onboard-card-desc' }, desc)
				]),
				E('div', {}, E('span', { 'class': btnCls }, cta + ' →'))
			]);
		}

		root.appendChild(E('div', { 'class': 'fastwg-card fastwg-onboard-wrap' }, [
			E('h3', { 'class': 'fastwg-onboard-title' }, _('Welcome to FastWG')),
			E('p', { 'class': 'fastwg-onboard-desc' },
				_('No WireGuard tunnel is configured yet. Choose this router\'s role to automate keys, lan firewall zone binding, and port rules.')),
			E('div', { 'class': 'fastwg-onboard-grid' }, [
				roleCard('server', _('Recommended'), 'fastwg-badge-info',
					_('Main Router (Server)'),
					_('Best for a router with a public IP or DDNS. Opens the UDP port and exports one-click profiles for remote routers and phones.'),
					_('Configure Server'), 'fastwg-btn-primary'),
				roleCard('client', _('One-Click Import'), '',
					_('Remote Router (Client)'),
					_('Paste a fastwg1: pairing code or upload a .conf file to configure the tunnel and bind it to the lan zone automatically.'),
					_('Import Configuration'), 'fastwg-btn-secondary')
			]),
			E('div', { 'class': 'fastwg-feature-strip' }, [
				_('Auto-bind lan zone'), _('Auto WAN UDP rule'), _('Auto SNAT & routes'), _('Dropbear SSH check')
			].map(function(t) { return E('span', { 'class': 'fastwg-badge fastwg-badge-ok' }, t); }))
		]));
	},

	_renderContent: function(root, data) {
		var self = this;
		var h = data.health || {}, srv = data.server || {}, cli = data.client || {}, det = data.detected || {};
		var peers = data.peers || [], live = data.live_peers || [], liveMap = {};
		live.forEach(function(lp) { liveMap[lp.public_key] = lp; });

		root.innerHTML = '';
		root.appendChild(api.makePageHead(_('FastWG — Overview & Status'),
			h.role === 'none' ? _('Choose this router\'s role to automate WireGuard keys, lan firewall zone binding, and port rules.') : null));
		if (h.role === 'none') { this._renderOnboarding(root); return; }

		var isServer = h.role === 'server';
		var serviceRunning = h.service_enabled !== false;
		var iface = h.iface || (isServer ? srv.iface : cli.iface) || 'wg0';
		var pubKey = isServer ? (srv.public_key || '') : (cli.client_public_key || '');

		// Hero Status Bar
		var summary = [ E('span', {}, [ _('Interface: '), E('strong', { 'class': 'fastwg-mono' }, iface) ]) ];
		if (isServer) {
			summary.push(E('span', {}, [ _('Tunnel: '), E('strong', { 'class': 'fastwg-mono' }, srv.tunnel_cidr || '-') ]));
			summary.push(E('span', {}, [ _('Listen: '), E('strong', { 'class': 'fastwg-mono' }, 'UDP ' + String(srv.port || '-')) ]));
			summary.push(E('span', {}, [ _('MTU: '), E('strong', { 'class': 'fastwg-mono' }, String(srv.mtu || 1420)) ]));
		} else {
			summary.push(E('span', {}, [ _('Tunnel IP: '), E('strong', { 'class': 'fastwg-mono' }, cli.client_ip || '-') ]));
			summary.push(E('span', {}, [ _('Server: '), E('strong', { 'class': 'fastwg-mono' }, cli.server_endpoint || '-') ]));
		}

		root.appendChild(E('div', { 'class': 'fastwg-hero' }, [
			E('div', { 'class': 'fastwg-hero-meta' }, [
				E('div', { 'class': 'fastwg-hero-badges' }, [
					E('span', { 'class': 'fastwg-badge ' + (serviceRunning ? 'fastwg-badge-ok' : 'fastwg-badge-warn') },
						serviceRunning ? _('Running') : _('Stopped (Config Preserved)')),
					E('span', { 'class': 'fastwg-badge' }, isServer ? _('Main Router · Server') : _('Remote Router · Client')),
					E('span', { 'class': 'fastwg-badge' }, (det.fw_version || 'firewall').toUpperCase())
				]),
				E('div', { 'class': 'fastwg-hero-summary' }, summary)
			]),
			E('div', { 'class': 'fastwg-hero-actions' }, [
				serviceRunning
					? E('button', { 'type': 'button', 'class': 'fastwg-btn-danger', 'click': function() { self._confirmStop(root, iface); } }, _('Stop Service'))
					: E('button', { 'type': 'button', 'class': 'fastwg-btn-primary', 'click': function() { self._setServiceState(root, 1); } }, _('Start Service')),
				E('button', {
					'type': 'button',
					'class': 'fastwg-btn-secondary',
					'click': function() {
						var b = this; b.disabled = true;
						api.repairFirewall().then(function(r) {
							b.disabled = false;
							if (r && r.ok) { ui.addNotification(null, E('p', r.message || _('Firewall rules repaired')), 'info'); self._reload(root); }
							else ui.addNotification(null, E('p', (r && r.error) || _('Repair failed')), 'error');
						}).catch(function(err) { b.disabled = false; ui.addNotification(null, E('p', err.message || String(err)), 'error'); });
					}
				}, _('Repair Firewall')),
				E('button', {
					'type': 'button',
					'class': 'fastwg-btn-secondary',
					'click': function() { self._autoRefresh = !self._autoRefresh; self._renderContent(root, data); }
				}, self._autoRefresh ? _('Auto Refresh: 5s') : _('Auto Refresh Paused')),
				E('button', { 'type': 'button', 'class': 'fastwg-btn-secondary', 'click': function() { self._reload(root); } }, _('Refresh'))
			])
		]));

		// 4 KPI Cards
		var nowSec = Math.floor(Date.now() / 1000), totalRx = 0, totalTx = 0;
		live.forEach(function(lp) { totalRx += Number(lp.rx_bytes || 0); totalTx += Number(lp.tx_bytes || 0); });

		var kpi1Label, kpi1Val, kpi1Sub, kpi1Style = null;
		if (isServer) {
			var enPeers = peers.filter(function(p) { return p.enabled !== false; });
			var onlineCnt = serviceRunning ? enPeers.filter(function(p) {
				var lp = liveMap[p.public_key];
				return lp && lp.latest_handshake > 0 && (nowSec - lp.latest_handshake) < 180;
			}).length : 0;
			kpi1Label = _('Peers');
			kpi1Val = onlineCnt + ' / ' + enPeers.length + ' ' + _('Online');
			kpi1Style = onlineCnt > 0 ? 'color:var(--wg-good);' : null;
			kpi1Sub = _('%d blocked · %d offline').format(peers.length - enPeers.length, enPeers.length - onlineCnt);
		} else {
			var slp = liveMap[cli.server_public_key];
			var shs = slp ? Number(slp.latest_handshake || 0) : 0;
			var cliConnected = serviceRunning && shs > 0 && (nowSec - shs) < 180;
			kpi1Label = _('Server Connection');
			kpi1Val = !serviceRunning ? _('Stopped') : (cliConnected ? _('Connected') : _('Waiting'));
			kpi1Sub = serviceRunning ? api.formatHandshake(shs) : _('Service is stopped');
			if (cliConnected)
				kpi1Style = 'color:var(--wg-good);';
		}

		var snatRules = h.snat_rules || [];
		var wanOk = !isServer || (serviceRunning ? (!!h.wan_rule_exists && !!h.wan_rule_port_ok && h.wan_rule_enabled !== false) : !!h.wan_rule_exists);
		var tunnelOk = !serviceRunning || !!h.wg_up;
		var dbDirect = !!h.dropbear_direct_lan;
		var hList = [ !!h.iface_exists, !!h.in_lan_zone, tunnelOk, !dbDirect ];
		if (isServer) hList.push(wanOk, !h.snat_needed || !!h.snat_exists);
		var okCnt = hList.filter(Boolean).length;

		root.appendChild(E('div', { 'class': 'fastwg-kpi-grid' }, [
			api.makeKpi(kpi1Label, kpi1Val, kpi1Sub, kpi1Style),
			api.makeKpi(_('Total Transfer (Rx / Tx)'), api.formatBytes(totalRx) + ' / ' + api.formatBytes(totalTx),
				serviceRunning ? (self._autoRefresh ? _('Synced every 5 seconds') : _('Auto refresh paused')) : _('Service stopped')),
			api.makeKpi(isServer ? _('Public Endpoint / Port') : _('Server Endpoint'),
				isServer ? (srv.endpoint_host || det.wan_ip || _('Not set')) : (cli.server_endpoint || '-'),
				isServer ? (!serviceRunning ? _('UDP %d · Closed while stopped').format(srv.port || 51828)
					: (wanOk ? _('UDP %d · WAN allowed').format(srv.port || 51828) : _('UDP %d · Rule issue').format(srv.port || 51828)))
					: _('Keepalive: %ds').format(cli.keepalive || 25)),
			api.makeKpi(_('Firewall Health'), okCnt + ' / ' + hList.length + ' ' + (okCnt === hList.length ? _('OK') : _('Issue')),
				okCnt === hList.length ? _('lan zone · rules · tunnel') : (dbDirect ? _('Check SSH / firewall warnings') : _('Click "Repair Firewall"')))
		]));

		// Firewall & System Details
		var checks = [
			this._checkItem(_('WireGuard Interface (%s)').format(iface), h.iface_exists ? _('Configured') : _('Missing'), h.iface_exists ? 'ok' : 'err'),
			this._checkItem(_('Bound to lan Firewall Zone'), h.in_lan_zone ? _('OK') : _('Missing'), h.in_lan_zone ? 'ok' : 'err')
		];
		if (isServer) {
			var wt = !h.wan_rule_exists ? [_('Missing'), 'err']
				: !h.wan_rule_port_ok ? [_('Port Mismatch'), 'err']
				: h.wan_rule_enabled === false ? (serviceRunning ? [_('Disabled'), 'err'] : [_('Disabled (Stopped)'), 'warn'])
				: [_('Allow %d').format(srv.port || 51828), 'ok'];
			checks.push(this._checkItem(_('WAN Inbound UDP Rule'), wt[0], wt[1]));
			checks.push(this._checkItem(_('SNAT Rule (Tunnel → Spoke LAN)'),
				!h.snat_needed ? _('0 active') : (h.snat_exists ? _('%d active').format(snatRules.length) : _('Missing')),
				(!h.snat_needed || h.snat_exists) ? 'ok' : 'err'));
		}
		checks.push(this._checkItem(_('Tunnel Runtime State'), !serviceRunning ? _('Stopped (Down)') : (h.wg_up ? _('Up') : _('Down')), !serviceRunning ? 'warn' : (h.wg_up ? 'ok' : 'err')));
		checks.push(this._checkItem(_('SSH over WireGuard (Dropbear)'), dbDirect ? _('DirectInterface (%s)').format(h.dropbear_port || '22') : _('OK'), dbDirect ? 'warn' : 'ok'));
		var detLan = (isServer ? srv.lan_subnets : (cli.lan_subnets && cli.lan_subnets.length ? cli.lan_subnets : det.lan_subnets)) || [];
		checks.push(this._checkItem(_('Local LAN Subnet(s)'), detLan.length ? detLan.join(', ') : _('Unknown'), 'info'));

		var body = [ E('div', { 'class': 'fastwg-checks' }, checks) ];
		if (dbDirect) {
			body.push(E('div', { 'class': 'fastwg-warn-box', 'style': 'display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;' }, [
				E('div', { 'style': 'flex:1 1 280px;' }, [
					E('strong', _('Dropbear DirectInterface Warning:') + ' '),
					E('span', _('OpenWrt 25.12 Dropbear is bound directly to br-lan (DirectInterface=\'lan\', port %s), which rejects SSH connections arriving over WireGuard or 127.0.0.1. Switch to Interface=\'lan\' to keep WAN closed while allowing WireGuard SSH.').format(h.dropbear_port || '22'))
				]),
				E('button', {
					'type': 'button', 'class': 'fastwg-btn-primary',
					'click': function() {
						var b = this; b.disabled = true; self._busy = true;
						api.fixDropbearDirect().then(function(r) {
							self._busy = false; b.disabled = false;
							if (r && r.ok) { ui.addNotification(null, E('p', _('Dropbear switched to Interface=\'lan\' and restarted')), 'info'); self._reload(root); }
							else ui.addNotification(null, E('p', (r && r.error) || _('Operation failed')), 'error');
						}).catch(function(err) { self._busy = false; b.disabled = false; ui.addNotification(null, E('p', err.message || String(err)), 'error'); });
					}
				}, _('Fix SSH Binding'))
			]));
		}
		var otherIssues = (h.issues || []).filter(function(m) {
			return !(dbDirect && String(m).indexOf('DirectInterface') !== -1);
		});
		if (otherIssues.length) {
			body.push(E('div', { 'class': 'fastwg-warn-box' }, [
				E('strong', _('Detected Issues:')),
				E('ul', { 'style': 'margin:6px 0 0 18px;' }, otherIssues.map(function(m) { return E('li', _(m)); }))
			]));
		}
		body.push(E('details', { 'class': 'fastwg-details' }, [
			E('summary', {}, _('Show auto-managed routes & SNAT rule details')),
			E('div', { 'style': 'margin-top:8px;display:flex;flex-direction:column;gap:4px;', 'class': 'fastwg-mono fastwg-hint' },
				isServer
					? (snatRules.length
						? snatRules.map(function(r) { return E('div', '• ' + r.name + ': src=lan ' + r.src_ip + ' → ' + r.dest_ip + ' (SNAT ' + r.snat_ip + ')'); })
						: [E('div', _('No active SNAT rules (add/enable a remote router peer with LAN subnets to generate automatically).'))])
					: [E('div', _('AllowedIPs: %s').format((cli.allowed_ips || []).join(', ') || '-'))])
		]));

		root.appendChild(api.makeCard(_('Firewall & System Details'), body, {
			right: pubKey ? E('span', {
				'class': 'fastwg-chip fastwg-mono', 'title': pubKey,
				'click': function() { api.copyText(pubKey); }
			}, _('PubKey: ') + pubKey.slice(0, 10) + '...' + pubKey.slice(-4)) : null
		}));

		// Live Peers Table
		if (isServer) {
			var table = E('table', { 'class': 'table cbi-section-table' }, [
				E('tr', { 'class': 'tr table-titles' }, [
					_('Allow'), _('Peer'), _('Tunnel IP'), _('Remote LAN / Mode'),
					_('Endpoint'), _('Status / Handshake'), _('Transfer (Rx / Tx)'), _('Keepalive')
				].map(function(t) { return E('th', { 'class': 'th' }, t); }))
			]);
			if (!peers.length) {
				table.appendChild(E('tr', { 'class': 'tr' }, [
					E('td', { 'class': 'td', 'colspan': 8, 'style': 'opacity:0.75;' }, _('No peers yet. Go to "Server & Peers" to add a remote router or phone/PC profile.'))
				]));
			} else {
				peers.forEach(function(peer) {
					var enabled = peer.enabled !== false, lp = liveMap[peer.public_key];
					var modeNode = peer.type === 'router'
						? E('span', { 'class': 'fastwg-mono' }, (peer.lan_subnets && peer.lan_subnets.length) ? peer.lan_subnets.join(', ') : _('Not set'))
						: E('span', { 'class': 'fastwg-badge ' + (peer.full_tunnel ? 'fastwg-badge-warn' : 'fastwg-badge-info') }, peer.full_tunnel ? _('Full Tunnel') : _('Split Tunnel'));
					table.appendChild(E('tr', { 'class': 'tr' + (enabled ? '' : ' fastwg-row-disabled') }, [
						E('td', { 'class': 'td' }, api.makePeerToggle(peer, function(v) { self._busy = v; }, function() { self._reload(root); })),
						E('td', { 'class': 'td' }, [ E('div', E('strong', peer.name)), E('div', { 'class': 'fastwg-hint' }, peer.type === 'router' ? _('Router') : _('Phone / PC')) ]),
						E('td', { 'class': 'td fastwg-mono' }, peer.tunnel_ip),
						E('td', { 'class': 'td' }, modeNode),
						E('td', { 'class': 'td fastwg-mono' }, (enabled && serviceRunning && lp && lp.endpoint && lp.endpoint !== '(none)') ? lp.endpoint : '-'),
						E('td', { 'class': 'td' }, api.makePeerStatusBadge(enabled, serviceRunning, lp)),
						E('td', { 'class': 'td fastwg-mono' }, lp ? (api.formatBytes(lp.rx_bytes) + ' / ' + api.formatBytes(lp.tx_bytes)) : '0 B / 0 B'),
						E('td', { 'class': 'td fastwg-mono' }, String(peer.keepalive || 25) + 's')
					]));
				});
			}
			root.appendChild(api.makeCard(_('Peer Connections & Access Control'), [ E('div', { 'class': 'fastwg-table-wrap' }, table) ], {
				badge: E('span', { 'class': 'fastwg-hint' }, _('Toggling a peer takes effect immediately without dropping others')),
				right: E('a', { 'class': 'fastwg-btn-secondary', 'href': L.url('admin', 'vpn', 'fastwg', 'server') }, _('Manage Peers'))
			}));
		} else {
			var ctable = E('table', { 'class': 'table cbi-section-table' }, [
				E('tr', { 'class': 'tr table-titles' }, [ _('Peer'), _('Endpoint'), _('Allowed IPs'), _('Status / Handshake'), _('Transfer (Rx / Tx)') ]
					.map(function(t) { return E('th', { 'class': 'th' }, t); }))
			]);
			var cs = liveMap[cli.server_public_key] || live[0];
			ctable.appendChild(E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td' }, E('strong', _('Main Router (Server)'))),
				E('td', { 'class': 'td fastwg-mono' }, (cs && cs.endpoint && cs.endpoint !== '(none)') ? cs.endpoint : (cli.server_endpoint || '-')),
				E('td', { 'class': 'td fastwg-mono' }, (cli.allowed_ips || []).join(', ') || '-'),
				E('td', { 'class': 'td' }, api.makePeerStatusBadge(true, serviceRunning, cs)),
				E('td', { 'class': 'td fastwg-mono' }, cs ? (api.formatBytes(cs.rx_bytes) + ' / ' + api.formatBytes(cs.tx_bytes)) : '0 B / 0 B')
			]));
			root.appendChild(api.makeCard(_('Server Connection Status'), [ E('div', { 'class': 'fastwg-table-wrap' }, ctable) ]));
		}
	}
});
