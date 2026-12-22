'use strict';
'require view';
'require ui';
'require ovpnfast.api as api';

// Copyright (C) 2026 COFFEELB
// SPDX-License-Identifier: GPL-3.0-only

return view.extend({
	load: function() { return api.getOverview(); },
	handleSaveApply: null,
	handleSave: null,
	handleReset: null,

	render: function(data) {
		api.ensureStylesheet();
		var root = E('div', { 'class': 'ovpnfast-wrap' });
		this._renderContent(root, data);
		return root;
	},

	_reload: function(root) {
		var self = this;
		return api.getOverview().then(function(data) {
			self._renderContent(root, data);
		}).catch(function(err) {
			self._showError(err.message || String(err));
		});
	},

	_showError: function(msg) { ui.addNotification(null, E('p', msg), 'error'); },

	_openExportModal: function(root, peer) {
		var self = this;
		api.exportPeer(peer.id).then(function(res) {
			if (!res || !res.ok) { self._showError((res && res.error) || _('Export failed')); return; }
			var filename = api.safeFilename('ovpnfast-' + res.name) + '.ovpn';
			var code = res.type === 'router' ? api.encodePairingCode(res.payload) : '';
			var body = [];

			if (res.type === 'router') {
				body.push(E('div', { 'class': 'ovpnfast-modal-section' }, [
					E('label', _('OpenWrt One-Click Pairing Code (Recommended for routers)')),
					E('textarea', { 'class': 'ovpnfast-codebox', 'rows': 4, 'readonly': 'readonly' }, code),
					E('div', { 'class': 'ovpnfast-actions', 'style': 'margin-top:6px;' }, [
						E('button', { 'type': 'button', 'class': 'ovpnfast-btn-primary', 'click': function() { api.copyText(code); } }, _('Copy Pairing Code'))
					])
				]));
			}

			body.push(
				E('div', { 'class': 'ovpnfast-modal-section' }, [
					E('label', res.type === 'mobile'
						? _('Single-File OpenVPN Profile (.ovpn) — Import into OpenVPN Connect')
						: _('Standard Single-File OpenVPN Profile (.ovpn)')),
					E('textarea', { 'class': 'ovpnfast-codebox', 'rows': 9, 'readonly': 'readonly' }, res.ovpn),
					E('div', { 'class': 'ovpnfast-actions', 'style': 'margin-top:6px;' }, [
						E('button', { 'type': 'button', 'class': 'ovpnfast-btn-secondary', 'click': function() { api.copyText(res.ovpn); } }, _('Copy .ovpn')),
						E('button', { 'type': 'button', 'class': 'ovpnfast-btn-primary', 'click': function() { api.downloadFile(filename, res.ovpn); } }, _('Download .ovpn'))
					])
				]),
				E('div', { 'class': 'ovpnfast-warn-box' }, _('After importing on the client, you may optionally clear the client private key from this server for extra security (the tunnel keeps working).')),
				E('div', { 'class': 'ovpnfast-actions', 'style': 'justify-content:flex-end;margin-top:12px;' }, [
					E('button', {
						'type': 'button', 'class': 'ovpnfast-btn-danger',
						'click': function() {
							api.wipePeerKey(peer.id).then(function(wr) {
								if (wr && wr.ok) { ui.hideModal(); ui.addNotification(null, E('p', _('Client private key cleared from server')), 'info'); self._reload(root); }
								else self._showError((wr && wr.error) || _('Failed to clear key'));
							});
						}
					}, _('Clear Private Key After Import')),
					E('button', { 'type': 'button', 'class': 'ovpnfast-btn-secondary', 'click': ui.hideModal }, _('Close'))
				])
			);
			ui.showModal(_('Export Peer: %s').format(res.name), body);
		}).catch(function(err) { self._showError(err.message || String(err)); });
	},

	_openPeerModal: function(root, existing) {
		var self = this, isEdit = !!existing;
		var nameIn = E('input', { 'class': 'ovpnfast-input', 'type': 'text', 'value': isEdit ? existing.name : '', 'placeholder': _('e.g. Office-Router or iPhone') });
		var typeSel = E('select', { 'class': 'ovpnfast-select', 'disabled': isEdit ? 'disabled' : null }, [
			E('option', { 'value': 'router', 'selected': (!isEdit || existing.type === 'router') ? 'selected' : null }, _('Remote OpenWrt Router (Site-to-Site)')),
			E('option', { 'value': 'mobile', 'selected': (isEdit && existing.type === 'mobile') ? 'selected' : null }, _('Phone / PC (OpenVPN Connect)'))
		]);
		var ipIn = E('input', { 'class': 'ovpnfast-input ovpnfast-mono', 'type': 'text', 'value': isEdit ? existing.tunnel_ip : '', 'disabled': isEdit ? 'disabled' : null, 'placeholder': _('Auto-assign next free IP') });
		var lanIn = E('input', { 'class': 'ovpnfast-input ovpnfast-mono', 'type': 'text', 'value': isEdit ? (existing.lan_subnets || []).join(', ') : '', 'placeholder': _('e.g. 192.168.2.0/24 (optional, can fill via return code)') });
		var curMode = isEdit ? String(+existing.full_tunnel || 0) : '0';
		var fullSel = E('select', { 'class': 'ovpnfast-select' }, [
			E('option', { 'value': '0', 'selected': curMode === '0' ? 'selected' : null }, _('Split tunnel — Server + all remote router LANs (Recommended)')),
			E('option', { 'value': '2', 'selected': curMode === '2' ? 'selected' : null }, _('Split tunnel — Server LAN only (avoid local subnet conflict)')),
			E('option', { 'value': '1', 'selected': curMode === '1' ? 'selected' : null }, _('Full tunnel — All traffic (redirect-gateway def1)'))
		]);
		var lanWrap = E('div', { 'class': 'ovpnfast-modal-section' }, [
			E('label', _('Remote Router LAN Subnet(s)')), lanIn,
			E('div', { 'class': 'ovpnfast-hint' }, _('Comma-separated CIDRs. Automatically written to both server.conf (route) and CCD (iroute). Leave blank if unknown and paste the return code later.'))
		]);
		var fullWrap = E('div', { 'class': 'ovpnfast-modal-section' }, [ E('label', _('Client Routing Mode')), fullSel ]);
		function sync() { var r = typeSel.value === 'router'; lanWrap.style.display = r ? '' : 'none'; fullWrap.style.display = r ? 'none' : ''; }
		typeSel.addEventListener('change', sync); sync();

		ui.showModal(isEdit ? _('Edit Peer') : _('Add Peer'), [
			E('div', { 'class': 'ovpnfast-modal-section' }, [ E('label', _('Peer Name')), nameIn ]),
			E('div', { 'class': 'ovpnfast-modal-section' }, [ E('label', _('Peer Type')), typeSel ]),
			E('div', { 'class': 'ovpnfast-modal-section' }, [ E('label', _('Fixed Tunnel IPv4')), ipIn ]),
			lanWrap, fullWrap,
			E('div', { 'class': 'ovpnfast-actions', 'style': 'justify-content:flex-end;margin-top:12px;' }, [
				E('button', { 'type': 'button', 'class': 'ovpnfast-btn-secondary', 'click': ui.hideModal }, _('Cancel')),
				E('button', {
					'type': 'button', 'class': 'ovpnfast-btn-primary',
					'click': function() {
						var name = nameIn.value.trim();
						if (!name) { self._showError(_('Peer name is required')); return; }
						var subnets = typeSel.value === 'router' ? api.splitList(lanIn.value) : [];
						var p = isEdit
							? api.updatePeer(existing.id, name, subnets, parseInt(fullSel.value, 10))
							: api.addPeer(name, typeSel.value, ipIn.value.trim(), subnets, parseInt(fullSel.value, 10));
						p.then(function(res) {
							if (!res || !res.ok) { self._showError((res && res.error) || _('Operation failed')); return; }
							ui.hideModal();
							ui.addNotification(null, E('p', isEdit ? _('Peer updated') : _('Peer created and certificate signed')), 'info');
							self._reload(root).then(function() { if (!isEdit && res.id) self._openExportModal(root, { id: res.id, name: name }); });
						}).catch(function(err) { self._showError(err.message || String(err)); });
					}
				}, isEdit ? _('Save') : _('Create & Export'))
			])
		]);
	},

	_renderContent: function(root, data) {
		var self = this, srv = data.server || {}, det = data.detected || {}, peers = data.peers || [], liveMap = {};
		(data.live_peers || []).forEach(function(lp) { liveMap[lp.peer_id] = lp; });

		root.innerHTML = '';
		root.appendChild(api.makePageHead(_('OVPNFast — OpenVPN Server & Peers'),
			_('Automates ECDSA (prime256v1) PKI, tls-crypt, native CRL revocation, CCD routing, LAN firewall zone binding, WAN TCP/UDP rule, and SNAT.')));

		if (!det.openvpn_installed)
			root.appendChild(E('div', { 'class': 'ovpnfast-warn-box' }, _('Warning: openvpn-openssl is not detected on this router. Please install openvpn-openssl first.')));
		if (!det.openssl_installed)
			root.appendChild(E('div', { 'class': 'ovpnfast-warn-box' }, _('Warning: openssl-util is not detected on this router. Please install openssl-util first.')));

		var ifaceIn = E('input', { 'class': 'ovpnfast-input ovpnfast-mono', 'type': 'text', 'value': srv.iface || 'ovpn0' });
		var protoSel = E('select', { 'class': 'ovpnfast-select ovpnfast-mono' }, [
			E('option', { 'value': 'tcp', 'selected': (srv.proto || 'tcp') === 'tcp' ? 'selected' : null }, _('TCP (tcp-server) — Better firewall traversal')),
			E('option', { 'value': 'udp', 'selected': srv.proto === 'udp' ? 'selected' : null }, _('UDP — Lower latency & higher throughput'))
		]);
		var portIn = E('input', { 'class': 'ovpnfast-input ovpnfast-mono', 'type': 'number', 'min': 1, 'max': 65535, 'value': String(srv.port || 1194) });
		var cidrIn = E('input', { 'class': 'ovpnfast-input ovpnfast-mono', 'type': 'text', 'value': srv.tunnel_cidr || '10.77.77.0/24' });
		var epIn = E('input', { 'class': 'ovpnfast-input ovpnfast-mono', 'type': 'text', 'value': srv.endpoint_host || (det.ddns_hosts && det.ddns_hosts[0]) || '', 'placeholder': _('DDNS domain or public IP') });
		var lanIn = E('input', { 'class': 'ovpnfast-input ovpnfast-mono', 'type': 'text', 'value': ((srv.lan_subnets && srv.lan_subnets.length) ? srv.lan_subnets : (det.lan_subnets || [])).join(', ') });
		var dnsIn = E('input', { 'class': 'ovpnfast-input ovpnfast-mono', 'type': 'text', 'value': (srv.dns_servers || []).join(', '), 'placeholder': _('Optional, e.g. 1.1.1.1, 8.8.8.8 (for full tunnel)') });
		var kaIntIn = E('input', { 'class': 'ovpnfast-input ovpnfast-mono', 'type': 'number', 'min': 1, 'max': 3600, 'value': String(srv.keepalive_interval || 10) });
		var kaToIn = E('input', { 'class': 'ovpnfast-input ovpnfast-mono', 'type': 'number', 'min': 2, 'max': 3600, 'value': String(srv.keepalive_timeout || 60) });

		var snatOn = srv.auto_snat !== false;
		var snatToggle = api.makeToggle(snatOn, _('Auto-manage SNAT rules'), function() {
			snatOn = !snatOn;
			this.setAttribute('aria-checked', snatOn ? 'true' : 'false');
		});
		var c2cOn = srv.client_to_client !== false;
		var c2cToggle = api.makeToggle(c2cOn, _('Allow client-to-client traffic'), function() {
			c2cOn = !c2cOn;
			this.setAttribute('aria-checked', c2cOn ? 'true' : 'false');
		});

		var cidrWarn = E('div', { 'class': 'ovpnfast-hint' });
		function checkCidr() {
			var ip = (cidrIn.value || '').trim().split('/')[0];
			if (ip && api.isValidIPv4(ip) && !api.isPrivateIPv4(ip)) {
				cidrWarn.style.color = 'var(--ov-warn)';
				cidrWarn.textContent = _('Notice: %s is not a private RFC1918 subnet.').format(ip);
			} else {
				cidrWarn.style.color = '';
				cidrWarn.textContent = _('Default 10.77.77.0/24 (avoids WGFast 10.66.66.0/24)');
			}
		}
		cidrIn.addEventListener('input', checkCidr); checkCidr();

		var epChips = E('div', { 'class': 'ovpnfast-chips' });
		(det.ddns_hosts || []).forEach(function(h) { epChips.appendChild(E('span', { 'class': 'ovpnfast-chip ovpnfast-mono', 'click': function() { epIn.value = h; } }, 'DDNS: ' + h)); });
		if (det.wan_ip) epChips.appendChild(E('span', { 'class': 'ovpnfast-chip ovpnfast-mono', 'click': function() { epIn.value = det.wan_ip; } }, 'WAN: ' + det.wan_ip));

		var srvRunning = srv.configured && srv.service_enabled !== false;
		function field(label, input, hint) { return E('div', { 'class': 'ovpnfast-field' }, [ E('label', label), input, hint ]); }

		root.appendChild(api.makeCard(_('Server Configuration'), [
			E('div', { 'class': 'ovpnfast-grid-3' }, [
				field(_('TUN Interface Name'), ifaceIn, E('div', { 'class': 'ovpnfast-hint' }, _('Automatically assigned to the lan firewall zone'))),
				field(_('Protocol'), protoSel, E('div', { 'class': 'ovpnfast-hint' }, _('TCP 443 can traverse restrictive networks'))),
				field(_('Listen Port'), portIn, E('div', { 'class': 'ovpnfast-hint' }, _('Default 1194 (try 443 if blocked by ISP/firewall)'))),
				field(_('Tunnel Subnet (CIDR)'), cidrIn, cidrWarn),
				field(_('DDNS / Public Endpoint'), epIn, epChips),
				field(_('Local LAN Subnet(s)'), lanIn, E('div', { 'class': 'ovpnfast-hint' }, _('Included in exported .ovpn route directives'))),
				field(_('Keepalive Interval (s)'), kaIntIn, E('div', { 'class': 'ovpnfast-hint' }, _('Ping interval (default 10s)'))),
				field(_('Keepalive Timeout (s)'), kaToIn, E('div', { 'class': 'ovpnfast-hint' }, _('Reconnect timeout (default 60s)'))),
				field(_('Full-Tunnel DNS (Optional)'), dnsIn, E('div', { 'class': 'ovpnfast-hint' }, _('Pushed only to full-tunnel mobile clients')))
			]),
			E('div', { 'class': 'ovpnfast-grid-2' }, [
				E('div', { 'class': 'ovpnfast-option-strip' }, [
					E('div', { 'style': 'min-width:0;' }, [
						E('div', { 'class': 'ovpnfast-option-strip-title' }, _('Auto-manage SNAT rules')),
						E('div', { 'class': 'ovpnfast-option-strip-desc' }, _('Ensures phones/PCs reach remote router LANs without asymmetric routing'))
					]),
					snatToggle
				]),
				E('div', { 'class': 'ovpnfast-option-strip' }, [
					E('div', { 'style': 'min-width:0;' }, [
						E('div', { 'class': 'ovpnfast-option-strip-title' }, _('Client-to-Client Routing')),
						E('div', { 'class': 'ovpnfast-option-strip-desc' }, _('Allow phones and remote routers to communicate directly through the hub'))
					]),
					c2cToggle
				])
			]),
			srv.configured ? E('div', { 'class': 'ovpnfast-hint' }, [
				_('CA SHA256: '), E('span', { 'class': 'ovpnfast-inline-code' }, srv.ca_fingerprint || '-'),
				srv.ca_expires ? E('span', { 'style': 'margin-left:10px;' }, _('Expires: %s').format(srv.ca_expires)) : ''
			]) : E('span')
		], {
			badge: E('span', { 'class': 'ovpnfast-badge ' + (!srv.configured ? 'ovpnfast-badge-info' : (srvRunning ? 'ovpnfast-badge-ok' : 'ovpnfast-badge-warn')) },
				!srv.configured ? _('Not Initialized') : (srvRunning ? _('Running') : _('Stopped (Config Preserved)'))),
			right: E('span', { 'class': 'ovpnfast-hint' }, [ _('Firewall zone: '), E('code', { 'class': 'ovpnfast-inline-code' }, 'lan') ]),
			foot: [
				E('div', { 'class': 'ovpnfast-hint' }, _('Generates ECDSA P-256 CA/Server cert + tls-crypt + CRL (no easy-rsa needed)')),
				E('div', { 'class': 'ovpnfast-actions' }, [
					srv.configured ? E('button', {
						'type': 'button', 'class': 'ovpnfast-btn-danger',
						'click': function() {
							api.confirmModal(
								_('Reset Server Configuration?'),
								_('This will remove the OVPNFast server config, all managed peers, CCD files, WAN inbound rule, SNAT rules, and the lan zone binding.'),
								_('Remove Server'),
								function() {
									api.removeConfig('server').then(function(res) {
										if (res && res.ok) { ui.addNotification(null, E('p', _('Server configuration removed')), 'info'); self._reload(root); }
										else self._showError((res && res.error) || _('Failed to remove configuration'));
									});
								}
							);
						}
					}, _('Remove Server')) : E('span'),
					E('button', {
						'type': 'button', 'class': 'ovpnfast-btn-primary',
						'click': function() {
							var b = this; b.disabled = true;
							api.initServer(
								ifaceIn.value.trim(), protoSel.value, parseInt(portIn.value, 10), cidrIn.value.trim(),
								epIn.value.trim(), api.splitList(lanIn.value), snatOn ? 1 : 0, c2cOn ? 1 : 0,
								parseInt(kaIntIn.value, 10) || 10, parseInt(kaToIn.value, 10) || 60,
								api.splitList(dnsIn.value), 0
							).then(function(res) {
								b.disabled = false;
								if (!res || !res.ok) { self._showError((res && res.error) || _('Failed to initialize server')); return; }
								ui.addNotification(null, E('p', _('Server saved and firewall rules updated automatically')), 'info');
								self._reload(root);
							}).catch(function(err) { b.disabled = false; self._showError(err.message || String(err)); });
						}
					}, srv.configured ? _('Save & Sync Firewall') : _('Initialize Server'))
				])
			]
		}));

		if (!srv.configured) return;

		var table = E('table', { 'class': 'table cbi-section-table' }, [
			E('tr', { 'class': 'tr table-titles' }, [
				_('Allow'), _('Name / CN'), _('Type'), _('Tunnel IP'), _('Remote LAN / Mode'), _('Status'), _('Actions')
			].map(function(t) { return E('th', { 'class': 'th' }, t); }))
		]);
		if (!peers.length) {
			table.appendChild(E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td', 'colspan': 7, 'style': 'opacity:0.75;' }, _('No peers yet. Click "Add Peer" to create a remote router or phone/PC profile.'))
			]));
		} else {
			peers.forEach(function(peer) {
				var enabled = peer.enabled !== false;
				var modeNode = peer.type === 'router'
					? E('span', { 'class': 'ovpnfast-mono' }, (peer.lan_subnets && peer.lan_subnets.length) ? peer.lan_subnets.join(', ') : _('Not set (paste return code)'))
					: E('span', { 'class': 'ovpnfast-badge ' + (+peer.full_tunnel === 1 ? 'ovpnfast-badge-warn' : 'ovpnfast-badge-info') }, +peer.full_tunnel === 1 ? _('Full Tunnel') : (+peer.full_tunnel === 2 ? _('Server LAN Only') : _('Split Tunnel')));
				table.appendChild(E('tr', { 'class': 'tr' + (enabled ? '' : ' ovpnfast-row-disabled') }, [
					E('td', { 'class': 'td' }, api.makePeerToggle(peer, null, function() { self._reload(root); })),
					E('td', { 'class': 'td' }, [ E('div', E('strong', peer.name)), E('div', { 'class': 'ovpnfast-hint ovpnfast-mono' }, peer.id) ]),
					E('td', { 'class': 'td' }, E('span', { 'class': 'ovpnfast-badge ovpnfast-badge-info' }, peer.type === 'router' ? _('Router') : _('Phone / PC'))),
					E('td', { 'class': 'td ovpnfast-mono' }, peer.tunnel_ip),
					E('td', { 'class': 'td' }, modeNode),
					E('td', { 'class': 'td' }, api.makePeerStatusBadge(enabled, srvRunning, liveMap[peer.id])),
					E('td', { 'class': 'td' }, E('div', { 'class': 'ovpnfast-peer-actions' }, [
						peer.has_private_key
							? E('button', { 'type': 'button', 'class': 'ovpnfast-btn-primary ovpnfast-btn-sm', 'click': function() { self._openExportModal(root, peer); } }, _('Export .ovpn'))
							: E('button', {
								'type': 'button', 'class': 'ovpnfast-btn-secondary ovpnfast-btn-sm',
								'click': function() {
									api.regenPeerKey(peer.id).then(function(r) {
										if (r && r.ok) { ui.addNotification(null, E('p', _('New certificate issued (old cert revoked)')), 'info'); self._reload(root).then(function() { self._openExportModal(root, peer); }); }
										else self._showError((r && r.error) || _('Failed to re-issue certificate'));
									});
								}
							}, _('Re-issue Cert')),
						E('button', { 'type': 'button', 'class': 'ovpnfast-btn-secondary ovpnfast-btn-sm', 'click': function() { self._openPeerModal(root, peer); } }, _('Edit')),
						E('button', {
							'type': 'button', 'class': 'ovpnfast-btn-danger ovpnfast-btn-sm',
							'click': function() {
								api.confirmModal(_('Delete Peer'), _('Delete peer "%s", remove its CCD entry, and revoke its certificate in CRL?').format(peer.name), _('Delete & Revoke'), function() {
									api.deletePeer(peer.id, 1).then(function(r) {
										if (r && r.ok) { ui.addNotification(null, E('p', _('Peer deleted and certificate revoked')), 'info'); self._reload(root); }
										else self._showError((r && r.error) || _('Delete failed'));
									});
								});
							}
						}, _('Delete'))
					]))
				]));
			});
		}

		var retIn = E('textarea', { 'class': 'ovpnfast-codebox', 'rows': 2, 'placeholder': _('Paste ovpnfast-ret1:... return code from a remote router to auto-fill its LAN subnet') });
		root.appendChild(api.makeCard(_('Peers (%d)').format(peers.length), [
			E('div', { 'class': 'ovpnfast-table-wrap' }, table),
			E('div', { 'style': 'padding-top:14px;border-top:1px solid var(--ov-border);display:flex;flex-direction:column;gap:8px;' }, [
				E('label', { 'style': 'font-weight:600;font-size:13px;color:var(--ov-text);' }, _('Apply Remote Router Return Code')),
				retIn,
				E('div', { 'class': 'ovpnfast-actions' }, [
					E('button', {
						'type': 'button', 'class': 'ovpnfast-btn-secondary',
						'click': function() {
							try {
								var dec = api.decodeReturnCode(retIn.value);
								api.applyReturnCode(dec.peer_id, dec.lan_subnets).then(function(r) {
									if (r && r.ok) { retIn.value = ''; ui.addNotification(null, E('p', _('Updated LAN subnet for %s: %s').format(r.name || r.id, (r.lan_subnets || []).join(', '))), 'info'); self._reload(root); }
									else self._showError((r && r.error) || _('Failed to apply return code'));
								});
							} catch (e) { self._showError(e.message || String(e)); }
						}
					}, _('Apply Return Code'))
				])
			])
		], {
			right: E('button', { 'type': 'button', 'class': 'ovpnfast-btn-primary', 'click': function() { self._openPeerModal(root, null); } }, '+ ' + _('Add Peer'))
		}));
	}
});
