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
		this._renderContent(root, data, null);
		return root;
	},

	_reload: function(root, returnCode) {
		var self = this;
		return api.getOverview().then(function(data) { self._renderContent(root, data, returnCode); });
	},

	_renderContent: function(root, data, returnCode) {
		var self = this, cli = data.client || {}, det = data.detected || {}, srv = data.server || {};
		root.innerHTML = '';
		root.appendChild(api.makePageHead(_('OVPNFast — Client One-Click Import'),
			_('Upload/paste a single-file .ovpn profile or an ovpnfast1: pairing code. The TUN interface, sanitized client.conf, certificates, and lan firewall zone binding are all configured automatically.')));

		if (srv.configured)
			root.appendChild(E('div', { 'class': 'ovpnfast-warn-box' },
				_('Note: This router already has an active OVPNFast Server configuration (%s). Importing a client config is normally done on the remote (spoke) router.').format(srv.iface)));

		if (returnCode) {
			root.appendChild(api.makeCard(_('Import Successful — Return Code for Server'), [
				E('p', { 'class': 'ovpnfast-hint' }, _('If the main router did not know this router\'s LAN subnet yet, copy this short return code and paste it into "Apply Remote Router Return Code" on the main router.')),
				E('textarea', { 'class': 'ovpnfast-codebox', 'rows': 2, 'readonly': 'readonly' }, returnCode)
			], {
				style: 'border-color:var(--ov-good);',
				badge: E('span', { 'class': 'ovpnfast-badge ovpnfast-badge-ok' }, _('Ready')),
				footStyle: 'justify-content:flex-end;',
				foot: [ E('button', { 'type': 'button', 'class': 'ovpnfast-btn-primary', 'click': function() { api.copyText(returnCode); } }, _('Copy Return Code')) ]
			}));
		}

		var ifaceIn = E('input', { 'class': 'ovpnfast-input ovpnfast-mono', 'type': 'text', 'value': cli.iface || 'ovpn0', 'placeholder': 'ovpn0' });
		var textIn = E('textarea', { 'class': 'ovpnfast-codebox', 'rows': 7, 'placeholder': _('Paste ovpnfast1:... pairing code OR single-file .ovpn content here') });
		var previewBox = E('div', {});
		var fileIn = E('input', { 'type': 'file', 'accept': '.ovpn,.conf,.txt', 'style': 'display:none;' });

		function updatePreview() {
			previewBox.innerHTML = '';
			if (!textIn.value.trim()) return;
			try {
				var p = api.parseImportText(textIn.value, ifaceIn.value.trim());
				previewBox.appendChild(E('div', { 'class': 'ovpnfast-check-item', 'style': 'flex-direction:column;align-items:flex-start;gap:4px;' }, [
					E('div', { 'style': 'display:flex;align-items:center;gap:8px;' }, [
						E('span', { 'class': 'ovpnfast-badge ovpnfast-badge-ok' }, _('Valid .ovpn Profile')),
						E('strong', p.name || p.peer_id || _('Unnamed Peer'))
					]),
					E('div', { 'class': 'ovpnfast-hint ovpnfast-mono' }, _('Endpoint: %s %s:%d').format(p.proto.toUpperCase(), p.endpoint_host, p.endpoint_port)),
					E('div', { 'class': 'ovpnfast-hint ovpnfast-mono' }, _('Peer ID: %s | Tunnel IP: %s').format(p.peer_id || _('from cert CN'), p.tunnel_ip || _('assigned by server'))),
					E('div', { 'class': 'ovpnfast-hint ovpnfast-mono' }, _('Routes: %s').format(p.full_tunnel ? _('Full Tunnel (redirect-gateway def1)') : ((p.route_cidrs || []).join(', ') || _('None'))))
				]));
			} catch (e) {
				previewBox.appendChild(E('div', { 'class': 'ovpnfast-warn-box' }, e.message || String(e)));
			}
		}
		textIn.addEventListener('input', updatePreview);
		ifaceIn.addEventListener('input', updatePreview);
		fileIn.addEventListener('change', function() {
			var f = fileIn.files && fileIn.files[0]; if (!f) return;
			var reader = new FileReader();
			reader.onload = function() { textIn.value = String(reader.result || ''); updatePreview(); };
			reader.readAsText(f);
		});

		root.appendChild(api.makeCard(_('Import Pairing Code or .ovpn File'), [
			E('div', { 'class': 'ovpnfast-grid-2' }, [
				E('div', { 'class': 'ovpnfast-field' }, [ E('label', _('Local TUN Interface Name')), ifaceIn, E('div', { 'class': 'ovpnfast-hint' }, _('Will be added automatically to the lan firewall zone')) ]),
				E('div', { 'class': 'ovpnfast-field' }, [
					E('label', _('Detected Local LAN Subnet(s)')),
					E('div', { 'class': 'ovpnfast-input-static ovpnfast-mono' }, (det.lan_subnets && det.lan_subnets.length) ? det.lan_subnets.join(', ') : _('Unknown')),
					E('div', { 'class': 'ovpnfast-hint' }, _('Included in the generated return code after import'))
				])
			]),
			textIn, previewBox
		], {
			right: E('span', { 'class': 'ovpnfast-badge' }, _('Auto-bind lan zone')),
			foot: [
				fileIn,
				E('button', { 'type': 'button', 'class': 'ovpnfast-btn-secondary', 'click': function() { fileIn.click(); } }, _('Load .ovpn File')),
				E('button', {
					'type': 'button', 'class': 'ovpnfast-btn-primary',
					'click': function() {
						var b = this, p;
						try { p = api.parseImportText(textIn.value, ifaceIn.value.trim()); }
						catch (e) { ui.addNotification(null, E('p', e.message || String(e)), 'error'); return; }
						b.disabled = true;
						api.importClient(
							p.iface || 'ovpn0', p.name || '', p.peer_id || '', p.proto || 'tcp',
							p.endpoint_host, p.endpoint_port, p.tunnel_ip || '', p.route_cidrs || [],
							p.full_tunnel ? 1 : 0, p.dns_servers || [],
							p.ca_pem, p.cert_pem, p.key_pem, p.tlscrypt_pem
						).then(function(res) {
							b.disabled = false;
							if (!res || !res.ok) { ui.addNotification(null, E('p', (res && res.error) || _('Import failed')), 'error'); return; }
							var ret = (res.return_payload && res.return_payload.peer_id) ? api.encodeReturnCode(res.return_payload) : null;
							ui.addNotification(null, E('p', _('Imported successfully and added to lan firewall zone')), 'info');
							self._reload(root, ret);
						}).catch(function(err) { b.disabled = false; ui.addNotification(null, E('p', err.message || String(err)), 'error'); });
					}
				}, _('Import & Apply Automatically'))
			]
		}));

		if (!cli.configured) return;
		var savedRet = cli.peer_id ? api.encodeReturnCode({ v: 1, peer_id: cli.peer_id, name: cli.name || '', lan_subnets: cli.lan_subnets || [] }) : '';
		var cliRunning = cli.service_enabled !== false;

		root.appendChild(api.makeCard(_('Current Client Configuration'), [
			E('div', { 'class': 'ovpnfast-grid' }, [
				E('div', { 'class': 'ovpnfast-field' }, [ E('label', _('Interface')), E('span', { 'class': 'ovpnfast-mono' }, cli.iface) ]),
				E('div', { 'class': 'ovpnfast-field' }, [ E('label', _('Server Endpoint')), E('span', { 'class': 'ovpnfast-mono' }, String(cli.proto || 'tcp').toUpperCase() + ' ' + cli.endpoint_host + ':' + String(cli.endpoint_port || 1194)) ]),
				E('div', { 'class': 'ovpnfast-field' }, [ E('label', _('Peer ID (CN)')), E('span', { 'class': 'ovpnfast-mono' }, cli.peer_id || '-') ]),
				E('div', { 'class': 'ovpnfast-field' }, [ E('label', _('Routes')), E('span', { 'class': 'ovpnfast-mono' }, cli.full_tunnel ? _('Full Tunnel') : ((cli.route_cidrs || []).join(', ') || '-')) ])
			])
		], {
			badge: E('span', { 'class': 'ovpnfast-badge ' + (cliRunning ? 'ovpnfast-badge-ok' : 'ovpnfast-badge-warn') }, cliRunning ? _('Running') : _('Stopped (Config Preserved)')),
			footStyle: 'justify-content:flex-end;',
			foot: [
				savedRet ? E('button', {
					'type': 'button', 'class': 'ovpnfast-btn-secondary',
					'click': function() {
						ui.showModal(_('Return Code for Main Router'), [
							E('p', _('Paste this code into "Apply Remote Router Return Code" on the main router.')),
							E('textarea', { 'class': 'ovpnfast-codebox', 'rows': 2, 'readonly': 'readonly' }, savedRet),
							E('div', { 'class': 'ovpnfast-actions', 'style': 'justify-content:flex-end;margin-top:12px;' }, [
								E('button', { 'type': 'button', 'class': 'ovpnfast-btn-primary', 'click': function() { api.copyText(savedRet); } }, _('Copy Return Code')),
								E('button', { 'type': 'button', 'class': 'ovpnfast-btn-secondary', 'click': ui.hideModal }, _('Close'))
							])
						]);
					}
				}, _('Show Return Code')) : E('span'),
				E('button', {
					'type': 'button', 'class': 'ovpnfast-btn-danger',
					'click': function() {
						api.confirmModal(_('Remove Client'), _('Remove the OVPNFast client configuration, certificates, and lan zone binding?'), _('Remove Client'), function() {
							api.removeConfig('client').then(function(res) {
								if (res && res.ok) { ui.addNotification(null, E('p', _('Client configuration removed')), 'info'); self._reload(root, null); }
								else ui.addNotification(null, E('p', (res && res.error) || _('Remove failed')), 'error');
							});
						});
					}
				}, _('Remove Client'))
			]
		}));
	}
});
