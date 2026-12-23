'use strict';
'require view';
'require ui';
'require fastwg.api as api';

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
		root.appendChild(api.makePageHead(_('FastWG — Client One-Click Import'),
			_('Paste a fastwg1: pairing code or upload/paste a standard WireGuard .conf file. The interface, peer, route_allowed_ips, keepalive, and lan firewall zone binding are all configured automatically.')));

		if (srv.configured)
			root.appendChild(E('div', { 'class': 'fastwg-warn-box' },
				_('Note: This router already has an active FastWG Server configuration (%s). Importing a client config is normally done on the remote (spoke) router.').format(srv.iface)));

		if (returnCode) {
			root.appendChild(api.makeCard(_('Import Successful — Return Code for Server'), [
				E('p', { 'class': 'fastwg-hint' }, _('If the main router did not know this router\'s LAN subnet yet, copy this short return code and paste it into "Apply Remote Router Return Code" on the main router.')),
				E('textarea', { 'class': 'fastwg-codebox', 'rows': 2, 'readonly': 'readonly' }, returnCode)
			], {
				style: 'border-color:var(--wg-good);',
				badge: E('span', { 'class': 'fastwg-badge fastwg-badge-ok' }, _('Ready')),
				footStyle: 'justify-content:flex-end;',
				foot: [ E('button', { 'type': 'button', 'class': 'fastwg-btn-primary', 'click': function() { api.copyText(returnCode); } }, _('Copy Return Code')) ]
			}));
		}

		var ifaceIn = E('input', { 'class': 'fastwg-input fastwg-mono', 'type': 'text', 'value': cli.iface || 'wg0', 'placeholder': 'wg0' });
		var textIn = E('textarea', { 'class': 'fastwg-codebox', 'rows': 6, 'placeholder': _('Paste fastwg1:... pairing code OR WireGuard .conf text here') });
		var previewBox = E('div', {});
		var fileIn = E('input', { 'type': 'file', 'accept': '.conf,.txt', 'style': 'display:none;' });

		function updatePreview() {
			previewBox.innerHTML = '';
			if (!textIn.value.trim()) return;
			try {
				var p = api.parseImportText(textIn.value, ifaceIn.value.trim());
				previewBox.appendChild(E('div', { 'class': 'fastwg-check-item', 'style': 'flex-direction:column;align-items:flex-start;gap:4px;' }, [
					E('div', { 'style': 'display:flex;align-items:center;gap:8px;' }, [ E('span', { 'class': 'fastwg-badge fastwg-badge-ok' }, _('Valid Config')), E('strong', p.name || _('Unnamed Peer')) ]),
					E('div', { 'class': 'fastwg-hint fastwg-mono' }, _('Endpoint: %s:%d').format(p.endpoint_host, p.endpoint_port)),
					E('div', { 'class': 'fastwg-hint fastwg-mono' }, _('Tunnel IP: %s | MTU: %d | Keepalive: %ds').format(p.address, p.mtu || 1420, p.keepalive || 25)),
					E('div', { 'class': 'fastwg-hint fastwg-mono' }, _('AllowedIPs: %s').format((p.allowed_ips || []).join(', ')))
				]));
			} catch (e) {
				previewBox.appendChild(E('div', { 'class': 'fastwg-warn-box' }, e.message || String(e)));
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

		root.appendChild(api.makeCard(_('Import Pairing Code or .conf File'), [
			E('div', { 'class': 'fastwg-grid-2' }, [
				E('div', { 'class': 'fastwg-field' }, [ E('label', _('Local WireGuard Interface Name')), ifaceIn, E('div', { 'class': 'fastwg-hint' }, _('Will be added automatically to the lan firewall zone')) ]),
				E('div', { 'class': 'fastwg-field' }, [
					E('label', _('Detected Local LAN Subnet(s)')),
					E('div', { 'class': 'fastwg-input-static fastwg-mono' }, (det.lan_subnets && det.lan_subnets.length) ? det.lan_subnets.join(', ') : _('Unknown')),
					E('div', { 'class': 'fastwg-hint' }, _('Included in the generated return code after import'))
				])
			]),
			textIn, previewBox
		], {
			right: E('span', { 'class': 'fastwg-badge' }, _('Auto-bind lan zone')),
			foot: [
				fileIn,
				E('button', { 'type': 'button', 'class': 'fastwg-btn-secondary', 'click': function() { fileIn.click(); } }, _('Load .conf File')),
				E('button', {
					'type': 'button', 'class': 'fastwg-btn-primary',
					'click': function() {
						var b = this, p;
						try { p = api.parseImportText(textIn.value, ifaceIn.value.trim()); }
						catch (e) { ui.addNotification(null, E('p', e.message || String(e)), 'error'); return; }
						b.disabled = true;
						api.importClient(p.iface || 'wg0', p.name || '', p.client_privkey, p.server_pubkey, p.psk || '',
							p.address, p.endpoint_host, p.endpoint_port, p.allowed_ips, p.keepalive != null ? p.keepalive : 25, p.mtu || 1420)
							.then(function(res) {
								b.disabled = false;
								if (!res || !res.ok) { ui.addNotification(null, E('p', (res && res.error) || _('Import failed')), 'error'); return; }
								var ret = (res.return_payload && res.return_payload.pubkey) ? api.encodeReturnCode(res.return_payload) : null;
								ui.addNotification(null, E('p', _('Imported successfully and added to lan firewall zone')), 'info');
								self._reload(root, ret);
							}).catch(function(err) { b.disabled = false; ui.addNotification(null, E('p', err.message || String(err)), 'error'); });
					}
				}, _('Import & Apply Automatically'))
			]
		}));

		if (!cli.configured) return;
		var savedRet = cli.client_public_key ? api.encodeReturnCode({ v: 1, pubkey: cli.client_public_key, name: cli.peer_name || '', lan_subnets: cli.lan_subnets || [] }) : '';
		var cliRunning = cli.service_enabled !== false;

		root.appendChild(api.makeCard(_('Current Client Configuration'), [
			E('div', { 'class': 'fastwg-grid' }, [
				E('div', { 'class': 'fastwg-field' }, [ E('label', _('Interface')), E('span', { 'class': 'fastwg-mono' }, cli.iface) ]),
				E('div', { 'class': 'fastwg-field' }, [ E('label', _('Server Endpoint')), E('span', { 'class': 'fastwg-mono' }, cli.server_endpoint) ]),
				E('div', { 'class': 'fastwg-field' }, [ E('label', _('Client Tunnel IP')), E('span', { 'class': 'fastwg-mono' }, cli.client_ip) ]),
				E('div', { 'class': 'fastwg-field' }, [ E('label', _('AllowedIPs')), E('span', { 'class': 'fastwg-mono' }, (cli.allowed_ips || []).join(', ')) ])
			])
		], {
			badge: E('span', { 'class': 'fastwg-badge ' + (cliRunning ? 'fastwg-badge-ok' : 'fastwg-badge-warn') }, cliRunning ? _('Running') : _('Stopped (Config Preserved)')),
			footStyle: 'justify-content:flex-end;',
			foot: [
				savedRet ? E('button', {
					'type': 'button', 'class': 'fastwg-btn-secondary',
					'click': function() {
						ui.showModal(_('Return Code for Main Router'), [
							E('p', _('Paste this code into "Apply Remote Router Return Code" on the main router.')),
							E('textarea', { 'class': 'fastwg-codebox', 'rows': 2, 'readonly': 'readonly' }, savedRet),
							E('div', { 'class': 'fastwg-actions', 'style': 'justify-content:flex-end;margin-top:12px;' }, [
								E('button', { 'type': 'button', 'class': 'fastwg-btn-primary', 'click': function() { api.copyText(savedRet); } }, _('Copy Return Code')),
								E('button', { 'type': 'button', 'class': 'fastwg-btn-secondary', 'click': ui.hideModal }, _('Close'))
							])
						]);
					}
				}, _('Show Return Code')) : E('span'),
				E('button', {
					'type': 'button', 'class': 'fastwg-btn-danger',
					'click': function() {
						api.confirmModal(_('Remove Client'), _('Remove the FastWG client interface and lan zone binding?'), _('Remove Client'), function() {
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
