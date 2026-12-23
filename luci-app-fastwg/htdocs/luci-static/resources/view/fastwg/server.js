'use strict';
'require view';
'require ui';
'require fastwg.api as api';
'require fastwg.qr as qr';

// Copyright (C) 2026 COFFEELB
// SPDX-License-Identifier: GPL-3.0-only

return view.extend({
	load: function() { return api.getOverview(); },
	handleSaveApply: null,
	handleSave: null,
	handleReset: null,

	render: function(data) {
		api.ensureStylesheet();
		var root = E('div', { 'class': 'fastwg-wrap' });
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
			var code = api.encodePairingCode(res.payload);
			var filename = api.safeFilename('fastwg-' + res.name) + '.conf';
			var qrNode;
			try {
				qrNode = E('div', { 'class': 'fastwg-qr-wrap' }, [
					qr.renderSvgElement(res.conf, 2),
					E('div', { 'class': 'fastwg-hint', 'style': 'margin-top:6px;color:#333;' }, _('Scan with WireGuard app'))
				]);
			} catch (e) {
				qrNode = E('div', { 'class': 'fastwg-warn-box' }, _('QR code unavailable: %s').format(e.message));
			}

			var body = [];
			if (res.type === 'device')
				body.push(E('div', { 'class': 'fastwg-modal-section' }, [ E('label', _('Mobile / Desktop QR Code')), qrNode ]));

			body.push(
				E('div', { 'class': 'fastwg-modal-section' }, [
					E('label', res.type === 'router' ? _('OpenWrt One-Click Pairing Code (Recommended for routers)') : _('OpenWrt Pairing Code (Optional)')),
					E('textarea', { 'class': 'fastwg-codebox', 'rows': 4, 'readonly': 'readonly' }, code),
					E('div', { 'class': 'fastwg-actions', 'style': 'margin-top:6px;' }, [
						E('button', { 'type': 'button', 'class': 'fastwg-btn-primary', 'click': function() { api.copyText(code); } }, _('Copy Pairing Code'))
					])
				]),
				E('div', { 'class': 'fastwg-modal-section' }, [
					E('label', _('Standard WireGuard Config (.conf)')),
					E('textarea', { 'class': 'fastwg-codebox', 'rows': 7, 'readonly': 'readonly' }, res.conf),
					E('div', { 'class': 'fastwg-actions', 'style': 'margin-top:6px;' }, [
						E('button', { 'type': 'button', 'class': 'fastwg-btn-secondary', 'click': function() { api.copyText(res.conf); } }, _('Copy .conf')),
						E('button', { 'type': 'button', 'class': 'fastwg-btn-primary', 'click': function() { api.downloadFile(filename, res.conf); } }, _('Download .conf'))
					])
				])
			);
			if (res.type === 'router')
				body.push(E('div', { 'class': 'fastwg-modal-section' }, [ E('details', {}, [ E('summary', { 'style': 'cursor:pointer;font-weight:600;' }, _('Show QR Code')), qrNode ]) ]));

			body.push(
				E('div', { 'class': 'fastwg-warn-box' }, _('After importing on the client, you may optionally clear the client private key from this server for extra security (the tunnel keeps working).')),
				E('div', { 'class': 'fastwg-actions', 'style': 'justify-content:flex-end;margin-top:12px;' }, [
					E('button', {
						'type': 'button',
						'class': 'fastwg-btn-danger',
						'click': function() {
							api.wipePeerKey(peer.id).then(function(wr) {
								if (wr && wr.ok) { ui.hideModal(); ui.addNotification(null, E('p', _('Client private key cleared from server')), 'info'); self._reload(root); }
								else self._showError((wr && wr.error) || _('Failed to clear key'));
							});
						}
					}, _('Clear Private Key After Import')),
					E('button', { 'type': 'button', 'class': 'fastwg-btn-secondary', 'click': ui.hideModal }, _('Close'))
				])
			);
			ui.showModal(_('Export Peer: %s').format(res.name), body);
		}).catch(function(err) { self._showError(err.message || String(err)); });
	},

	_openPeerModal: function(root, existing, srv) {
		var self = this, isEdit = !!existing;
		var nameIn = E('input', { 'class': 'fastwg-input', 'type': 'text', 'value': isEdit ? existing.name : '', 'placeholder': _('e.g. Parents-Router or iPhone') });
		var typeSel = E('select', { 'class': 'fastwg-select', 'disabled': isEdit ? 'disabled' : null }, [
			E('option', { 'value': 'router', 'selected': (!isEdit || existing.type === 'router') ? 'selected' : null }, _('Remote OpenWrt Router (Site-to-Site)')),
			E('option', { 'value': 'device', 'selected': (isEdit && existing.type === 'device') ? 'selected' : null }, _('Phone / PC (WireGuard App)'))
		]);
		var ipIn = E('input', { 'class': 'fastwg-input fastwg-mono', 'type': 'text', 'value': isEdit ? existing.tunnel_ip : '', 'disabled': isEdit ? 'disabled' : null, 'placeholder': _('Auto-assign next free IP') });
		var lanIn = E('input', { 'class': 'fastwg-input fastwg-mono', 'type': 'text', 'value': isEdit ? (existing.lan_subnets || []).join(', ') : '', 'placeholder': _('e.g. 192.168.2.0/24 (optional, can fill via return code)') });
		var curMode = isEdit ? String(+existing.full_tunnel || 0) : '0';
		var fullSel = E('select', { 'class': 'fastwg-select' }, [
			E('option', { 'value': '0', 'selected': curMode === '0' ? 'selected' : null }, _('Split tunnel — Server + all remote router LANs (Recommended)')),
			E('option', { 'value': '2', 'selected': curMode === '2' ? 'selected' : null }, _('Split tunnel — Server LAN only (avoid local subnet conflict)')),
			E('option', { 'value': '1', 'selected': curMode === '1' ? 'selected' : null }, _('Full tunnel — All traffic (0.0.0.0/0)'))
		]);
		var kaIn = E('input', { 'class': 'fastwg-input fastwg-mono', 'type': 'number', 'min': 0, 'max': 65535, 'value': String(isEdit ? (existing.keepalive || 25) : (srv.default_keepalive || 25)) });
		var lanWrap = E('div', { 'class': 'fastwg-modal-section' }, [
			E('label', _('Remote Router LAN Subnet(s)')), lanIn,
			E('div', { 'class': 'fastwg-hint' }, _('Comma-separated CIDRs. Leave blank if unknown — after importing on the remote router, paste its return code on this page.'))
		]);
		var fullWrap = E('div', { 'class': 'fastwg-modal-section' }, [ E('label', _('Client Routing Mode')), fullSel ]);
		function sync() { var r = typeSel.value === 'router'; lanWrap.style.display = r ? '' : 'none'; fullWrap.style.display = r ? 'none' : ''; }
		typeSel.addEventListener('change', sync); sync();

		ui.showModal(isEdit ? _('Edit Peer') : _('Add Peer'), [
			E('div', { 'class': 'fastwg-modal-section' }, [ E('label', _('Peer Name')), nameIn ]),
			E('div', { 'class': 'fastwg-modal-section' }, [ E('label', _('Peer Type')), typeSel ]),
			E('div', { 'class': 'fastwg-modal-section' }, [ E('label', _('Tunnel IPv4')), ipIn ]),
			lanWrap, fullWrap,
			E('div', { 'class': 'fastwg-modal-section' }, [ E('label', _('Persistent Keepalive (seconds)')), kaIn ]),
			E('div', { 'class': 'fastwg-actions', 'style': 'justify-content:flex-end;margin-top:12px;' }, [
				E('button', { 'type': 'button', 'class': 'fastwg-btn-secondary', 'click': ui.hideModal }, _('Cancel')),
				E('button', {
					'type': 'button',
					'class': 'fastwg-btn-primary',
					'click': function() {
						var name = nameIn.value.trim();
						if (!name) { self._showError(_('Peer name is required')); return; }
						var subnets = typeSel.value === 'router' ? api.splitCidrs(lanIn.value) : [];
						var ka = parseInt(kaIn.value, 10); if (isNaN(ka)) ka = 25;
						var p = isEdit
							? api.updatePeer(existing.id, name, subnets, parseInt(fullSel.value, 10), ka)
							: api.addPeer(name, typeSel.value, ipIn.value.trim(), subnets, parseInt(fullSel.value, 10), ka);
						p.then(function(res) {
							if (!res || !res.ok) { self._showError((res && res.error) || _('Operation failed')); return; }
							ui.hideModal();
							ui.addNotification(null, E('p', isEdit ? _('Peer updated') : _('Peer created')), 'info');
							self._reload(root).then(function() { if (!isEdit && res.id) self._openExportModal(root, { id: res.id, name: name }); });
						}).catch(function(err) { self._showError(err.message || String(err)); });
					}
				}, isEdit ? _('Save') : _('Create & Export'))
			])
		]);
	},

	_renderContent: function(root, data) {
		var self = this, srv = data.server || {}, det = data.detected || {}, peers = data.peers || [], liveMap = {};
		(data.live_peers || []).forEach(function(lp) { liveMap[lp.public_key] = lp; });

		root.innerHTML = '';
		root.appendChild(api.makePageHead(_('FastWG — WireGuard Server & Peers'),
			_('Automates WireGuard key generation, LAN firewall zone binding, WAN UDP inbound rule, route_allowed_ips, and SNAT rules for hub-and-spoke + mobile/PC access.')));
		if (!det.wireguard_installed)
			root.appendChild(E('div', { 'class': 'fastwg-warn-box' }, _('Warning: wireguard-tools (wg) is not detected on this router. Please install kmod-wireguard and wireguard-tools first.')));

		var ifaceIn = E('input', { 'class': 'fastwg-input fastwg-mono', 'type': 'text', 'value': srv.iface || 'wg0' });
		var portIn = E('input', { 'class': 'fastwg-input fastwg-mono', 'type': 'number', 'min': 1, 'max': 65535, 'value': String(srv.port || 51828) });
		var cidrIn = E('input', { 'class': 'fastwg-input fastwg-mono', 'type': 'text', 'value': srv.tunnel_cidr || '10.66.66.1/24' });
		var mtuIn = E('input', { 'class': 'fastwg-input fastwg-mono', 'type': 'number', 'min': 1280, 'max': 1500, 'value': String(srv.mtu || 1420) });
		var epIn = E('input', { 'class': 'fastwg-input fastwg-mono', 'type': 'text', 'value': srv.endpoint_host || (det.ddns_hosts && det.ddns_hosts[0]) || '', 'placeholder': _('DDNS domain or public IP') });
		var lanIn = E('input', { 'class': 'fastwg-input fastwg-mono', 'type': 'text', 'value': ((srv.lan_subnets && srv.lan_subnets.length) ? srv.lan_subnets : (det.lan_subnets || [])).join(', ') });

		var snatOn = srv.auto_snat !== false;
		var snatToggle = api.makeToggle(snatOn, _('Auto-manage SNAT rules'), function() {
			snatOn = !snatOn;
			this.setAttribute('aria-checked', snatOn ? 'true' : 'false');
		});

		var cidrWarn = E('div', { 'class': 'fastwg-hint' });
		function checkCidr() {
			var ip = (cidrIn.value || '').trim().split('/')[0];
			if (ip && api.isValidIPv4(ip) && !api.isPrivateIPv4(ip)) {
				cidrWarn.style.color = 'var(--wg-warn)';
				cidrWarn.textContent = _('Notice: %s is not a private RFC1918 subnet (prefer 10.x.x.x, 172.16-31.x.x, or 192.168.x.x).').format(ip);
			} else {
				cidrWarn.style.color = '';
				cidrWarn.textContent = _('Default RFC1918 private subnet to avoid public IP conflicts');
			}
		}
		cidrIn.addEventListener('input', checkCidr); checkCidr();

		var epChips = E('div', { 'class': 'fastwg-chips' });
		(det.ddns_hosts || []).forEach(function(h) { epChips.appendChild(E('span', { 'class': 'fastwg-chip fastwg-mono', 'click': function() { epIn.value = h; } }, 'DDNS: ' + h)); });
		if (det.wan_ip) epChips.appendChild(E('span', { 'class': 'fastwg-chip fastwg-mono', 'click': function() { epIn.value = det.wan_ip; } }, 'WAN: ' + det.wan_ip));

		var srvRunning = srv.configured && srv.service_enabled !== false;
		function field(label, input, hint) { return E('div', { 'class': 'fastwg-field' }, [ E('label', label), input, hint ]); }

		root.appendChild(api.makeCard(_('Server Configuration'), [
			E('div', { 'class': 'fastwg-grid-3' }, [
				field(_('Interface Name'), ifaceIn, E('div', { 'class': 'fastwg-hint' }, _('Automatically assigned to the lan firewall zone'))),
				field(_('UDP Listen Port'), portIn, E('div', { 'class': 'fastwg-hint' }, _('WAN inbound UDP rule is synced automatically'))),
				field(_('Tunnel Subnet (CIDR)'), cidrIn, cidrWarn),
				field(_('DDNS / Public Endpoint'), epIn, epChips),
				field(_('Local LAN Subnet(s)'), lanIn, E('div', { 'class': 'fastwg-hint' }, _('Included in exported client AllowedIPs'))),
				field(_('MTU'), mtuIn, E('div', { 'class': 'fastwg-hint' }, _('1420 recommended (try 1380 for PPPoE issues)')))
			]),
			E('div', { 'class': 'fastwg-option-strip' }, [
				E('div', { 'style': 'min-width:0;' }, [
					E('div', { 'class': 'fastwg-option-strip-title' }, _('Auto-manage SNAT rules')),
					E('div', { 'class': 'fastwg-option-strip-desc' }, _('Auto-manage SNAT for phone/PC access to remote LANs'))
				]),
				snatToggle
			]),
			srv.configured ? E('div', { 'class': 'fastwg-hint' }, [ _('Server Public Key: '), E('span', { 'class': 'fastwg-inline-code' }, srv.public_key) ]) : E('span')
		], {
			badge: E('span', { 'class': 'fastwg-badge ' + (!srv.configured ? 'fastwg-badge-info' : (srvRunning ? 'fastwg-badge-ok' : 'fastwg-badge-warn')) },
				!srv.configured ? _('Not Initialized') : (srvRunning ? _('Running') : _('Stopped (Config Preserved)'))),
			right: E('span', { 'class': 'fastwg-hint' }, [ _('Firewall zone: '), E('code', { 'class': 'fastwg-inline-code' }, 'lan') ]),
			foot: [
				E('div', { 'class': 'fastwg-hint' }, _('Automatically generates keys, binds lan zone, and creates WAN inbound UDP rule')),
				E('div', { 'class': 'fastwg-actions' }, [
					srv.configured ? E('button', {
						'type': 'button', 'class': 'fastwg-btn-danger',
						'click': function() {
							api.confirmModal(
								_('Reset Server Configuration?'),
								_('This will remove the FastWG server interface, all managed peers, the WAN UDP rule, SNAT rules, and the lan zone binding.'),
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
						'type': 'button', 'class': 'fastwg-btn-primary',
						'click': function() {
							var b = this; b.disabled = true;
							api.initServer(ifaceIn.value.trim(), parseInt(portIn.value, 10), cidrIn.value.trim(), epIn.value.trim(),
								parseInt(mtuIn.value, 10), api.splitCidrs(lanIn.value), snatOn ? 1 : 0, 25, 0)
								.then(function(res) {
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
				_('Allow'), _('Name'), _('Type'), _('Tunnel IP'), _('Remote LAN / Mode'), _('Status / Handshake'), _('Actions')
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
					? E('span', { 'class': 'fastwg-mono' }, (peer.lan_subnets && peer.lan_subnets.length) ? peer.lan_subnets.join(', ') : _('Not set (paste return code)'))
					: E('span', { 'class': 'fastwg-badge ' + (+peer.full_tunnel === 1 ? 'fastwg-badge-warn' : 'fastwg-badge-info') }, +peer.full_tunnel === 1 ? _('Full Tunnel') : (+peer.full_tunnel === 2 ? _('Server LAN Only') : _('Split Tunnel')));
				table.appendChild(E('tr', { 'class': 'tr' + (enabled ? '' : ' fastwg-row-disabled') }, [
					E('td', { 'class': 'td' }, api.makePeerToggle(peer, null, function() { self._reload(root); })),
					E('td', { 'class': 'td' }, E('strong', peer.name)),
					E('td', { 'class': 'td' }, E('span', { 'class': 'fastwg-badge fastwg-badge-info' }, peer.type === 'router' ? _('Router') : _('Phone / PC'))),
					E('td', { 'class': 'td fastwg-mono' }, peer.tunnel_ip),
					E('td', { 'class': 'td' }, modeNode),
					E('td', { 'class': 'td' }, api.makePeerStatusBadge(enabled, srvRunning, liveMap[peer.public_key])),
					E('td', { 'class': 'td' }, E('div', { 'class': 'fastwg-peer-actions' }, [
						peer.has_private_key
							? E('button', { 'type': 'button', 'class': 'fastwg-btn-primary fastwg-btn-sm', 'click': function() { self._openExportModal(root, peer); } }, _('Export'))
							: E('button', {
								'type': 'button', 'class': 'fastwg-btn-secondary fastwg-btn-sm',
								'click': function() {
									api.regenPeerKey(peer.id).then(function(r) {
										if (r && r.ok) { ui.addNotification(null, E('p', _('New keypair generated')), 'info'); self._reload(root).then(function() { self._openExportModal(root, peer); }); }
										else self._showError((r && r.error) || _('Failed to regenerate key'));
									});
								}
							}, _('Regen Key')),
						E('button', { 'type': 'button', 'class': 'fastwg-btn-secondary fastwg-btn-sm', 'click': function() { self._openPeerModal(root, peer, srv); } }, _('Edit')),
						E('button', {
							'type': 'button', 'class': 'fastwg-btn-danger fastwg-btn-sm',
							'click': function() {
								api.confirmModal(_('Delete'), _('Delete peer "%s"?').format(peer.name), _('Delete'), function() {
									api.deletePeer(peer.id).then(function(r) {
										if (r && r.ok) { ui.addNotification(null, E('p', _('Peer deleted')), 'info'); self._reload(root); }
										else self._showError((r && r.error) || _('Delete failed'));
									});
								});
							}
						}, _('Delete'))
					]))
				]));
			});
		}

		var retIn = E('textarea', { 'class': 'fastwg-codebox', 'rows': 2, 'placeholder': _('Paste fastwg-ret1:... return code from a remote router to auto-fill its LAN subnet') });
		root.appendChild(api.makeCard(_('Peers (%d)').format(peers.length), [
			E('div', { 'class': 'fastwg-table-wrap' }, table),
			E('div', { 'style': 'padding-top:14px;border-top:1px solid var(--wg-border);display:flex;flex-direction:column;gap:8px;' }, [
				E('label', { 'style': 'font-weight:600;font-size:13px;color:var(--wg-text);' }, _('Apply Remote Router Return Code')),
				retIn,
				E('div', { 'class': 'fastwg-actions' }, [
					E('button', {
						'type': 'button', 'class': 'fastwg-btn-secondary',
						'click': function() {
							try {
								var dec = api.decodeReturnCode(retIn.value);
								api.applyReturnCode(dec.pubkey, dec.lan_subnets).then(function(r) {
									if (r && r.ok) { retIn.value = ''; ui.addNotification(null, E('p', _('Updated LAN subnet for %s: %s').format(r.name || r.id, (r.lan_subnets || []).join(', '))), 'info'); self._reload(root); }
									else self._showError((r && r.error) || _('Failed to apply return code'));
								});
							} catch (e) { self._showError(e.message || String(e)); }
						}
					}, _('Apply Return Code'))
				])
			])
		], {
			right: E('button', { 'type': 'button', 'class': 'fastwg-btn-primary', 'click': function() { self._openPeerModal(root, null, srv); } }, '+ ' + _('Add Peer'))
		}));
	}
});
