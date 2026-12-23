'use strict';
'require view';
'require ui';
'require poll';
'require fastovpn.api as api';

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
		var root = E('div', { 'class': 'fastovpn-wrap' });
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
		return E('div', { 'class': 'fastovpn-check-item' }, [
			E('span', { 'style': 'font-size:12.5px;' }, label),
			E('span', { 'class': 'fastovpn-badge fastovpn-badge-' + cls }, text)
		]);
	},

	_setServiceState: function(root, enabled) {
		var self = this;
		self._busy = true;
		api.setServiceState(enabled).then(function(res) {
			self._busy = false;
			if (res && res.ok) {
				ui.addNotification(null, E('p', enabled
					? _('FastOVPN service started and firewall rule enabled')
					: _('FastOVPN service stopped (configuration preserved)')), 'info');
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
			_('Confirm Stop FastOVPN Service?'),
			_('This will stop the OpenVPN process for %s and disable Allow-FastOVPN-%s (stays stopped after reboot). All certificates, settings, and peers are preserved.').format(iface, iface),
			_('Confirm Stop'),
			function() { self._setServiceState(root, 0); },
			_('Note: If you are currently accessing this router through the OpenVPN tunnel, stopping the service will disconnect your session immediately.')
		);
	},

	_renderOnboarding: function(root) {
		function roleCard(route, badgeText, badgeCls, title, desc, cta, btnCls) {
			return E('a', { 'class': 'fastovpn-onboard-card', 'href': L.url('admin', 'vpn', 'fastovpn', route) }, [
				E('div', {}, [
					E('div', { 'class': 'fastovpn-onboard-card-top' }, [
						E('div', { 'class': 'fastovpn-onboard-card-title', 'style': 'margin:0;' }, title),
						E('span', { 'class': badgeCls ? ('fastovpn-badge ' + badgeCls) : 'fastovpn-badge' }, badgeText)
					]),
					E('p', { 'class': 'fastovpn-onboard-card-desc' }, desc)
				]),
				E('div', {}, E('span', { 'class': btnCls }, cta + ' →'))
			]);
		}

		root.appendChild(E('div', { 'class': 'fastovpn-card fastovpn-onboard-wrap' }, [
			E('h3', { 'class': 'fastovpn-onboard-title' }, _('Welcome to FastOVPN')),
			E('p', { 'class': 'fastovpn-onboard-desc' },
				_('No OpenVPN tunnel is configured yet. Choose this router\'s role to automate ECDSA PKI, lan firewall zone binding, and TCP/UDP port rules.')),
			E('div', { 'class': 'fastovpn-onboard-grid' }, [
				roleCard('server', _('Recommended'), 'fastovpn-badge-info',
					_('Main Router (Server)'),
					_('Best for a router with a public IP or DDNS. Opens TCP/UDP port, generates ECDSA CA/certs with tls-crypt & CRL, and exports single-file .ovpn profiles.'),
					_('Configure Server'), 'fastovpn-btn-primary'),
				roleCard('client', _('One-Click Import'), '',
					_('Remote Router (Client)'),
					_('Upload/paste a single-file .ovpn profile or fastovpn1: pairing code to configure the tunnel and bind it to the lan zone automatically.'),
					_('Import Configuration'), 'fastovpn-btn-secondary')
			]),
			E('div', { 'class': 'fastovpn-feature-strip' }, [
				_('ECDSA P-256 + tls-crypt'), _('Native CRL + ccd-exclusive'), _('Auto WAN TCP/UDP rule'), _('Dropbear SSH check')
			].map(function(t) { return E('span', { 'class': 'fastovpn-badge fastovpn-badge-ok' }, t); }))
		]));
	},

	_renderContent: function(root, data) {
		var self = this;
		var h = data.health || {}, srv = data.server || {}, cli = data.client || {}, det = data.detected || {};
		var peers = data.peers || [], live = data.live_peers || [], liveMap = {};
		live.forEach(function(lp) { liveMap[lp.peer_id] = lp; });

		root.innerHTML = '';
		root.appendChild(api.makePageHead(_('FastOVPN — Overview & Status'),
			h.role === 'none' ? _('Choose this router\'s role to automate OpenVPN ECDSA PKI, lan firewall zone binding, and port rules.') : null));
		if (h.role === 'none') { this._renderOnboarding(root); return; }

		var isServer = h.role === 'server';
		var serviceRunning = h.service_enabled !== false;
		var iface = h.iface || (isServer ? srv.iface : cli.iface) || 'ovpn0';
		var protoUpper = String(isServer ? (srv.proto || 'tcp') : (cli.proto || 'tcp')).toUpperCase();
		var caFp = srv.ca_fingerprint || '';

		var summary = [ E('span', {}, [ _('Interface: '), E('strong', { 'class': 'fastovpn-mono' }, iface) ]) ];
		if (isServer) {
			summary.push(E('span', {}, [ _('Tunnel: '), E('strong', { 'class': 'fastovpn-mono' }, srv.tunnel_cidr || '-') ]));
			summary.push(E('span', {}, [ _('Listen: '), E('strong', { 'class': 'fastovpn-mono' }, protoUpper + ' ' + String(srv.port || 1194)) ]));
			summary.push(E('span', {}, [ _('Cipher: '), E('strong', { 'class': 'fastovpn-mono' }, 'AES-256-GCM / CHACHA20') ]));
		} else {
			summary.push(E('span', {}, [ _('Tunnel IP: '), E('strong', { 'class': 'fastovpn-mono' }, cli.tunnel_ip || '-') ]));
			summary.push(E('span', {}, [ _('Server: '), E('strong', { 'class': 'fastovpn-mono' }, protoUpper + ' ' + (cli.endpoint_host || '-') + ':' + String(cli.endpoint_port || 1194)) ]));
		}

		root.appendChild(E('div', { 'class': 'fastovpn-hero' }, [
			E('div', { 'class': 'fastovpn-hero-meta' }, [
				E('div', { 'class': 'fastovpn-hero-badges' }, [
					E('span', { 'class': 'fastovpn-badge ' + (serviceRunning ? 'fastovpn-badge-ok' : 'fastovpn-badge-warn') },
						serviceRunning ? _('Running') : _('Stopped (Config Preserved)')),
					E('span', { 'class': 'fastovpn-badge' }, isServer ? _('Main Router · Server') : _('Remote Router · Client')),
					E('span', { 'class': 'fastovpn-badge' }, (det.fw_version || 'firewall').toUpperCase())
				]),
				E('div', { 'class': 'fastovpn-hero-summary' }, summary)
			]),
			E('div', { 'class': 'fastovpn-hero-actions' }, [
				serviceRunning
					? E('button', { 'type': 'button', 'class': 'fastovpn-btn-danger', 'click': function() { self._confirmStop(root, iface); } }, _('Stop Service'))
					: E('button', { 'type': 'button', 'class': 'fastovpn-btn-primary', 'click': function() { self._setServiceState(root, 1); } }, _('Start Service')),
				E('button', {
					'type': 'button', 'class': 'fastovpn-btn-secondary',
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
					'type': 'button', 'class': 'fastovpn-btn-secondary',
					'click': function() { self._autoRefresh = !self._autoRefresh; self._renderContent(root, data); }
				}, self._autoRefresh ? _('Auto Refresh: 5s') : _('Auto Refresh Paused')),
				E('button', { 'type': 'button', 'class': 'fastovpn-btn-secondary', 'click': function() { self._reload(root); } }, _('Refresh'))
			])
		]));

		var totalRx = 0, totalTx = 0;
		live.forEach(function(lp) { totalRx += Number(lp.rx_bytes || 0); totalTx += Number(lp.tx_bytes || 0); });

		var kpi1Label, kpi1Val, kpi1Sub, kpi1Style = null;
		if (isServer) {
			var enPeers = peers.filter(function(p) { return p.enabled !== false; });
			var onlineCnt = serviceRunning ? enPeers.filter(function(p) {
				return !!liveMap[p.id];
			}).length : 0;
			kpi1Label = _('Peers');
			kpi1Val = onlineCnt + ' / ' + enPeers.length + ' ' + _('Online');
			kpi1Style = onlineCnt > 0 ? 'color:var(--ov-good);' : null;
			kpi1Sub = _('%d blocked · %d offline').format(peers.length - enPeers.length, enPeers.length - onlineCnt);
		} else {
			var cliUp = serviceRunning && !!h.ovpn_up;
			kpi1Label = _('Server Connection');
			kpi1Val = !serviceRunning ? _('Stopped') : (cliUp ? _('Running') : _('Down'));
			kpi1Sub = serviceRunning ? (protoUpper + ' ' + (cli.endpoint_host || '-') + ':' + String(cli.endpoint_port || 1194)) : _('Service is stopped');
			if (cliUp) kpi1Style = 'color:var(--ov-good);';
		}

		var snatRules = h.snat_rules || [];
		var wanOk = !isServer || (serviceRunning
			? (!!h.wan_rule_exists && !!h.wan_rule_port_ok && !!h.wan_rule_proto_ok && h.wan_rule_enabled !== false)
			: !!h.wan_rule_exists);
		var tunnelOk = !serviceRunning || !!h.ovpn_up;
		var dbDirect = !!h.dropbear_direct_lan;
		var portConflict = h.port_conflict || '';
		var hList = [ !!h.iface_exists, !!h.in_lan_zone, tunnelOk, !dbDirect ];
		if (isServer) hList.push(wanOk, !h.snat_needed || !!h.snat_exists, !portConflict);
		var okCnt = hList.filter(Boolean).length;

		root.appendChild(E('div', { 'class': 'fastovpn-kpi-grid' }, [
			api.makeKpi(kpi1Label, kpi1Val, kpi1Sub, kpi1Style),
			api.makeKpi(_('Total Transfer (Rx / Tx)'), api.formatBytes(totalRx) + ' / ' + api.formatBytes(totalTx),
				serviceRunning ? (self._autoRefresh ? _('Synced every 5 seconds') : _('Auto refresh paused')) : _('Service stopped')),
			api.makeKpi(isServer ? _('Public Endpoint / Port') : _('Server Endpoint'),
				isServer ? (srv.endpoint_host || det.wan_ip || _('Not set')) : ((cli.endpoint_host || '-') + ':' + String(cli.endpoint_port || 1194)),
				isServer ? (!serviceRunning ? _('%s %d · Closed while stopped').format(protoUpper, srv.port || 1194)
					: (wanOk ? _('%s %d · WAN allowed').format(protoUpper, srv.port || 1194) : _('%s %d · Rule issue').format(protoUpper, srv.port || 1194)))
					: _('Protocol: %s').format(protoUpper)),
			api.makeKpi(_('Firewall Health'), okCnt + ' / ' + hList.length + ' ' + (okCnt === hList.length ? _('OK') : _('Issue')),
				okCnt === hList.length ? _('lan zone · rules · tunnel') : (dbDirect ? _('Check SSH / firewall warnings') : _('Click "Repair Firewall"')))
		]));

		var checks = [
			this._checkItem(_('TUN Interface (%s)').format(iface), h.iface_exists ? _('Configured') : _('Missing'), h.iface_exists ? 'ok' : 'err'),
			this._checkItem(_('Bound to lan Firewall Zone'), h.in_lan_zone ? _('OK') : _('Missing'), h.in_lan_zone ? 'ok' : 'err')
		];
		if (isServer) {
			var wt = !h.wan_rule_exists ? [_('Missing'), 'err']
				: !h.wan_rule_proto_ok ? [_('Protocol Mismatch'), 'err']
				: !h.wan_rule_port_ok ? [_('Port Mismatch'), 'err']
				: h.wan_rule_enabled === false ? (serviceRunning ? [_('Disabled'), 'err'] : [_('Disabled (Stopped)'), 'warn'])
				: [_('Allow %s %d').format(protoUpper, srv.port || 1194), 'ok'];
			checks.push(this._checkItem(_('WAN Inbound Rule'), wt[0], wt[1]));
			checks.push(this._checkItem(_('SNAT Rule (Tunnel → Spoke LAN)'),
				!h.snat_needed ? _('0 active') : (h.snat_exists ? _('%d active').format(snatRules.length) : _('Missing')),
				(!h.snat_needed || h.snat_exists) ? 'ok' : 'err'));
			checks.push(this._checkItem(_('Listen Port Check'), portConflict ? _('In use: %s').format(portConflict) : _('OK'), portConflict ? 'warn' : 'ok'));
		}
		checks.push(this._checkItem(_('OpenVPN Process'), !serviceRunning ? _('Stopped') : (h.ovpn_up ? _('Running') : _('Down')), !serviceRunning ? 'warn' : (h.ovpn_up ? 'ok' : 'err')));
		checks.push(this._checkItem(_('SSH over OpenVPN (Dropbear)'), dbDirect ? _('DirectInterface (%s)').format(h.dropbear_port || '22') : _('OK'), dbDirect ? 'warn' : 'ok'));
		var detLan = (isServer ? srv.lan_subnets : (cli.lan_subnets && cli.lan_subnets.length ? cli.lan_subnets : det.lan_subnets)) || [];
		checks.push(this._checkItem(_('Local LAN Subnet(s)'), detLan.length ? detLan.join(', ') : _('Unknown'), 'info'));

		var body = [ E('div', { 'class': 'fastovpn-checks' }, checks) ];
		if (dbDirect) {
			body.push(E('div', { 'class': 'fastovpn-warn-box', 'style': 'display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;' }, [
				E('div', { 'style': 'flex:1 1 280px;' }, [
					E('strong', _('Dropbear DirectInterface Warning:') + ' '),
					E('span', _('OpenWrt 25.12 Dropbear is bound directly to br-lan (DirectInterface=\'lan\', port %s), which rejects SSH connections arriving over OpenVPN. Switch to Interface=\'lan\' to keep WAN closed while allowing OpenVPN SSH.').format(h.dropbear_port || '22'))
				]),
				E('button', {
					'type': 'button', 'class': 'fastovpn-btn-primary',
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
			if (dbDirect && String(m).indexOf('DirectInterface') !== -1) return false;
			if (portConflict && String(m).indexOf('Listen port appears to be in use:') === 0) return false;
			return true;
		}).map(function(m) { return _(m); });
		if (portConflict)
			otherIssues.push(_('Listen port appears to be in use: %s').format(portConflict));
		if (otherIssues.length) {
			body.push(E('div', { 'class': 'fastovpn-warn-box' }, [
				E('strong', _('Detected Issues:')),
				E('ul', { 'style': 'margin:6px 0 0 18px;' }, otherIssues.map(function(m) { return E('li', m); }))
			]));
		}
		body.push(E('details', { 'class': 'fastovpn-details' }, [
			E('summary', {}, _('Show auto-managed routes & SNAT rule details')),
			E('div', { 'style': 'margin-top:8px;display:flex;flex-direction:column;gap:4px;', 'class': 'fastovpn-mono fastovpn-hint' },
				isServer
					? (snatRules.length
						? snatRules.map(function(r) { return E('div', '• ' + r.name + ': src=lan ' + r.src_ip + ' → ' + r.dest_ip + ' (SNAT ' + r.snat_ip + ')'); })
						: [E('div', _('No active SNAT rules (add/enable a remote router peer with LAN subnets to generate automatically).'))])
					: [E('div', _('Routes: %s').format((cli.route_cidrs || []).join(', ') || (cli.full_tunnel ? '0.0.0.0/0 (Full Tunnel)' : '-')))])
		]));

		root.appendChild(api.makeCard(_('Firewall & System Details'), body, {
			right: caFp ? E('span', {
				'class': 'fastovpn-chip fastovpn-mono', 'title': caFp,
				'click': function() { api.copyText(caFp); }
			}, _('CA SHA256: ') + caFp.slice(0, 10) + '...' + caFp.slice(-4)) : null
		}));

		if (isServer) {
			var table = E('table', { 'class': 'table cbi-section-table' }, [
				E('tr', { 'class': 'tr table-titles' }, [
					_('Allow'), _('Peer'), _('Tunnel IP'), _('Remote LAN / Mode'),
					_('Real Endpoint'), _('Status / Uptime'), _('Transfer (Rx / Tx)'), _('Cipher')
				].map(function(t) { return E('th', { 'class': 'th' }, t); }))
			]);
			if (!peers.length) {
				table.appendChild(E('tr', { 'class': 'tr' }, [
					E('td', { 'class': 'td', 'colspan': 8, 'style': 'opacity:0.75;' }, _('No peers yet. Go to "Server & Peers" to add a remote router or phone/PC profile.'))
				]));
			} else {
				peers.forEach(function(peer) {
					var enabled = peer.enabled !== false, lp = liveMap[peer.id];
					var modeNode = peer.type === 'router'
						? E('span', { 'class': 'fastovpn-mono' }, (peer.lan_subnets && peer.lan_subnets.length) ? peer.lan_subnets.join(', ') : _('Not set'))
						: E('span', { 'class': 'fastovpn-badge ' + (+peer.full_tunnel === 1 ? 'fastovpn-badge-warn' : 'fastovpn-badge-info') }, +peer.full_tunnel === 1 ? _('Full Tunnel') : (+peer.full_tunnel === 2 ? _('Server LAN Only') : _('Split Tunnel')));
					table.appendChild(E('tr', { 'class': 'tr' + (enabled ? '' : ' fastovpn-row-disabled') }, [
						E('td', { 'class': 'td' }, api.makePeerToggle(peer, function(v) { self._busy = v; }, function() { self._reload(root); })),
						E('td', { 'class': 'td' }, [ E('div', E('strong', peer.name)), E('div', { 'class': 'fastovpn-hint fastovpn-mono' }, peer.id) ]),
						E('td', { 'class': 'td fastovpn-mono' }, peer.tunnel_ip),
						E('td', { 'class': 'td' }, modeNode),
						E('td', { 'class': 'td fastovpn-mono' }, (enabled && serviceRunning && lp && lp.endpoint) ? lp.endpoint : '-'),
						E('td', { 'class': 'td' }, api.makePeerStatusBadge(enabled, serviceRunning, lp)),
						E('td', { 'class': 'td fastovpn-mono' }, lp ? (api.formatBytes(lp.rx_bytes) + ' / ' + api.formatBytes(lp.tx_bytes)) : '0 B / 0 B'),
						E('td', { 'class': 'td fastovpn-mono' }, (lp && lp.cipher) ? lp.cipher : '-')
					]));
				});
			}
			root.appendChild(api.makeCard(_('Peer Connections & Access Control'), [ E('div', { 'class': 'fastovpn-table-wrap' }, table) ], {
				badge: E('span', { 'class': 'fastovpn-hint' }, _('Disabling updates CCD & kicks the session immediately')),
				right: E('a', { 'class': 'fastovpn-btn-secondary', 'href': L.url('admin', 'vpn', 'fastovpn', 'server') }, _('Manage Peers'))
			}));
		} else {
			var cs = live[0];
			var ctable = E('table', { 'class': 'table cbi-section-table' }, [
				E('tr', { 'class': 'tr table-titles' }, [ _('Peer'), _('Server Endpoint'), _('Routes'), _('Status'), _('Transfer (Rx / Tx)') ]
					.map(function(t) { return E('th', { 'class': 'th' }, t); }))
			]);
			ctable.appendChild(E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td' }, E('strong', _('Main Router (Server)'))),
				E('td', { 'class': 'td fastovpn-mono' }, protoUpper + ' ' + (cli.endpoint_host || '-') + ':' + String(cli.endpoint_port || 1194)),
				E('td', { 'class': 'td fastovpn-mono' }, cli.full_tunnel ? _('Full Tunnel (0.0.0.0/0)') : ((cli.route_cidrs || []).join(', ') || '-')),
				E('td', { 'class': 'td' }, E('span', { 'class': 'fastovpn-badge ' + (serviceRunning && h.ovpn_up ? 'fastovpn-badge-ok' : 'fastovpn-badge-warn') },
					!serviceRunning ? _('Stopped') : (h.ovpn_up ? _('Running') : _('Down')))),
				E('td', { 'class': 'td fastovpn-mono' }, cs ? (api.formatBytes(cs.rx_bytes) + ' / ' + api.formatBytes(cs.tx_bytes)) : '0 B / 0 B')
			]));
			root.appendChild(api.makeCard(_('Server Connection Status'), [ E('div', { 'class': 'fastovpn-table-wrap' }, ctable) ]));
		}
	}
});
