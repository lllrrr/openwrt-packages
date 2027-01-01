/*
 * Copyright (C) 2026 permails <logo@permails.com>
 *
 * This is free software, licensed under the Apache License, Version 2.0.
 */

'use strict';
'require view';
'require rpc';
'require uci';
'require headscale_ui';

var callGetStatus = rpc.declare({
	object: 'luci.headscale',
	method: 'get_status',
	expect: { }
});

return view.extend({
	load: function() {
		return Promise.all([
			uci.load('headscale'),
			callGetStatus()
		]);
	},

	render: function(data) {
		var status = data[1] || {};
		var listenAddr = uci.get('headscale', 'server', 'listen_addr') || '0.0.0.0:8188';
		var rawLanIp = status.lan_ip || window.location.hostname || '192.168.1.1';
		var lanIp = rawLanIp.split('/')[0];
		var listenPort = headscale_ui.parsePort(listenAddr, '8188');
		var lanUrl = 'http://' + lanIp + ':' + listenPort;

		var configuredServerUrl = uci.get('headscale', 'server', 'server_url');
		var wanIp = status.wan_ip ? status.wan_ip.split('/')[0] : '';
		var wanUrl = '';

		if (configuredServerUrl && configuredServerUrl !== 'http://192.168.1.1:8188' && configuredServerUrl !== 'http://127.0.0.1:8188' && configuredServerUrl.indexOf(lanIp) === -1) {
			wanUrl = configuredServerUrl;
		} else if (status.cert_domain) {
			wanUrl = 'https://' + status.cert_domain + ':' + listenPort;
		} else if (wanIp) {
			wanUrl = 'http://' + wanIp + ':' + listenPort;
		} else {
			wanUrl = configuredServerUrl || lanUrl;
		}

		// Use explicit custom server_url if customized; otherwise align commands with actual router LAN URL
		var serverUrl = (configuredServerUrl && configuredServerUrl !== 'http://192.168.1.1:8188' && configuredServerUrl !== 'http://127.0.0.1:8188')
			? configuredServerUrl
			: lanUrl;

		var guideNote = headscale_ui.createNote('', '');

		var urlSection = E('div', { 'class': 'hs-panel' }, [
			headscale_ui.panelHead(_('Server URL Quick Reference')),
			E('div', { 'class': 'hs-form-card' }, [
				E('div', { 'class': 'hs-form-row' }, [
					E('span', { 'class': 'hs-form-label' }, [ _('LAN Server URL:') ]),
					E('div', { 'class': 'hs-form-field' }, [
						E('code', { 'class': 'hs-code' }, [ lanUrl ]),
						E('button', {
							'class': 'btn cbi-button cbi-button-neutral',
							'click': function(ev) {
								headscale_ui.copyText(lanUrl, guideNote, _('LAN Server URL copied to clipboard.'), ev.currentTarget);
							}
						}, [ _('Copy') ])
					])
				]),
				E('div', { 'class': 'hs-form-row' }, [
					E('span', { 'class': 'hs-form-label' }, [ _('WAN / Public URL:') ]),
					E('div', { 'class': 'hs-form-field' }, [
						E('code', { 'class': 'hs-code' }, [ wanUrl ]),
						E('button', {
							'class': 'btn cbi-button cbi-button-neutral',
							'click': function(ev) {
								headscale_ui.copyText(wanUrl, guideNote, _('WAN Server URL copied to clipboard.'), ev.currentTarget);
							}
						}, [ _('Copy') ])
					])
				])
			]),
			guideNote.el
		]);

		var wizardSection = E('div', { 'class': 'hs-panel' }, [
			E('div', { 'class': 'hs-header-bar' }, [
				E('h3', {}, [ _('Novice 4-Step Zero-Barrier Setup Guide') ])
			]),
			E('div', { 'class': 'hs-step-grid' }, [
				E('div', { 'class': 'hs-step-card' }, [
					E('div', { 'class': 'hs-step-head' }, [
						E('div', { 'class': 'hs-step-title' }, [ _('Step 1: Check Server Settings & Firewall') ]),
						E('a', { 'href': L.url('admin/vpn/headscale/settings'), 'class': 'btn cbi-button cbi-button-action' }, [ _('Go to Settings Tab') ])
					]),
					E('div', { 'class': 'hs-step-desc' }, [
						_('Make sure "Enable Headscale Service" is checked. If you need remote access outside your home, enter your DDNS domain in "Server URL" (e.g. http://myrouter.ddns.net:8188) and check "Open Firewall Port". Default port is 8188.')
					])
				]),
				E('div', { 'class': 'hs-step-card' }, [
					E('div', { 'class': 'hs-step-head' }, [
						E('div', { 'class': 'hs-step-title' }, [ _('Step 2: Create a User (Namespace)') ]),
						E('a', { 'href': L.url('admin/vpn/headscale/users'), 'class': 'btn cbi-button cbi-button-action' }, [ _('Go to User Management') ])
					]),
					E('div', { 'class': 'hs-step-desc' }, [
						_('Headscale requires devices to belong to a user. Enter a simple username (e.g. "admin" or "family") and click "Create User".')
					])
				]),
				E('div', { 'class': 'hs-step-card' }, [
					E('div', { 'class': 'hs-step-head' }, [
						E('div', { 'class': 'hs-step-title' }, [ _('Step 3: Generate a Pre-Auth Key (Passwordless Login)') ]),
						E('a', { 'href': L.url('admin/vpn/headscale/preauthkeys'), 'class': 'btn cbi-button cbi-button-action' }, [ _('Go to Pre-Auth Keys') ])
					]),
					E('div', { 'class': 'hs-step-desc' }, [
						_('Click "Create Pre-Auth Key", select your user, check "Reusable" so all your family devices can use the same key, and click Create. Copy the generated key.')
					])
				]),
				E('div', { 'class': 'hs-step-card' }, [
					E('div', { 'class': 'hs-step-head' }, [
						E('div', { 'class': 'hs-step-title' }, [ _('Step 4: Connect Client Devices & Enjoy') ]),
						E('a', { 'href': L.url('admin/vpn/headscale/nodes'), 'class': 'btn cbi-button cbi-button-action' }, [ _('Go to Nodes Management') ])
					]),
					E('div', { 'class': 'hs-step-desc' }, [
						_('Install official Tailscale App on your phone/PC, enter your Server URL and Auth Key to connect. Once connected, your device will appear in the "Nodes" tab!')
					])
				])
			])
		]);

		var scenarioCols = [ _('Usage Scenario'), _('Server URL Setting'), _('Network Setup & Port Forwarding Required') ];
		var scenarioTable = E('table', { 'class': 'table' }, [
			E('tr', { 'class': 'tr cbi-section-table-titles' }, [
				E('th', { 'class': 'th', 'style': 'width:20%;' }, [ _('Usage Scenario') ]),
				E('th', { 'class': 'th', 'style': 'width:25%;' }, [ _('Server URL Setting') ]),
				E('th', { 'class': 'th', 'style': 'width:55%;' }, [ _('Network Setup & Port Forwarding Required') ])
			])
		]);
		headscale_ui.setTableRows(scenarioTable, [
			[
				E('strong', {}, [ _('Home / Local LAN Only') ]),
				E('code', { 'class': 'hs-code' }, [ lanUrl ]),
				_('No extra network configuration required. All phones and computers connected to this router Wi-Fi/LAN can register and interconnect directly.')
			],
			[
				E('strong', {}, [ _('Router Dial-up (PPPoE / Public IP)') ]),
				E('code', { 'class': 'hs-code' }, [ 'http://<DDNS_Domain>:' + listenPort ]),
				_('Simply check "Open Firewall Port" in the Settings tab. Remote mobile devices can connect anytime using your DDNS domain name.')
			],
			[
				E('strong', {}, [ _('Behind ISP Modem (Secondary Router)') ]),
				E('code', { 'class': 'hs-code' }, [ 'http://<DDNS_Domain>:' + listenPort ]),
				_('Log in to your optical ISP modem admin page -> find "Port Forwarding / Virtual Server" -> forward external TCP 8188 to this OpenWrt router WAN IP.')
			]
		], scenarioCols, '');

		var clientCols = [ _('Platform / OS'), _('Configuration Steps'), _('Command / Server URL'), _('Action') ];
		var clientTable = E('table', { 'class': 'table' }, [
			E('tr', { 'class': 'tr cbi-section-table-titles' }, [
				E('th', { 'class': 'th', 'style': 'width:20%;' }, [ _('Platform / OS') ]),
				E('th', { 'class': 'th', 'style': 'width:34%;' }, [ _('Configuration Steps') ]),
				E('th', { 'class': 'th', 'style': 'width:34%;' }, [ _('Command / Server URL') ]),
				E('th', { 'class': 'th right cbi-section-actions' }, [ _('Action') ])
			])
		]);
		var copyBtnCell = function(text, msg, label) {
			return {
				cls: 'cbi-section-actions right',
				el: E('div', { 'class': 'hs-actions-wrap' }, [
					E('button', {
						'class': 'btn cbi-button cbi-button-neutral',
						'click': function(ev) {
							headscale_ui.copyText(text, guideNote, msg, ev.currentTarget);
						}
					}, [ label ])
				])
			};
		};
		headscale_ui.setTableRows(clientTable, [
			[
				E('strong', {}, [ _('Linux (Debian/Ubuntu/CentOS/Arch)') ]),
				_('Install official Tailscale package, then execute login command in root terminal.'),
				E('code', { 'class': 'hs-code' }, [ 'tailscale up --login-server ' + serverUrl + ' --accept-routes' ]),
				copyBtnCell('tailscale up --login-server ' + serverUrl + ' --accept-routes', _('Command copied to clipboard.'), _('Copy'))
			],
			[
				E('strong', {}, [ _('Windows (10 / 11)') ]),
				_('Hold Shift and right-click Tailscale tray icon -> "Custom Login Server" -> enter URL; or run in CMD/PowerShell.'),
				E('code', { 'class': 'hs-code' }, [ 'tailscale up --login-server ' + serverUrl ]),
				copyBtnCell('tailscale up --login-server ' + serverUrl, _('Command copied to clipboard.'), _('Copy'))
			],
			[
				E('strong', {}, [ _('macOS (Standalone / App Store)') ]),
				_('Hold Option key and click top menu bar Tailscale icon -> "Custom Login Server" -> enter URL.'),
				E('code', { 'class': 'hs-code' }, [ 'tailscale up --login-server ' + serverUrl ]),
				copyBtnCell('tailscale up --login-server ' + serverUrl, _('Command copied to clipboard.'), _('Copy'))
			],
			[
				E('strong', {}, [ _('Android / HarmonyOS') ]),
				_('Open Tailscale App -> tap top-right 3-dots menu 3 times to unlock Developer Mode -> tap Change Server.'),
				E('code', { 'class': 'hs-code' }, [ serverUrl ]),
				copyBtnCell(serverUrl, _('Server URL copied to clipboard.'), _('Copy URL'))
			],
			[
				E('strong', {}, [ _('iOS (iPhone / iPad)') ]),
				_('Open iOS system Settings -> scroll down to Tailscale -> enable "Custom Server" -> paste server URL.'),
				E('code', { 'class': 'hs-code' }, [ serverUrl ]),
				copyBtnCell(serverUrl, _('Server URL copied to clipboard.'), _('Copy URL'))
			],
			[
				E('strong', {}, [ _('Synology / QNAP NAS') ]),
				_('SSH into NAS as root, execute Tailscale login command with login-server parameter.'),
				E('code', { 'class': 'hs-code' }, [ 'sudo tailscale up --login-server ' + serverUrl + ' --accept-routes' ]),
				copyBtnCell('sudo tailscale up --login-server ' + serverUrl + ' --accept-routes', _('Command copied to clipboard.'), _('Copy'))
			]
		], clientCols, '');

		var advCols = [ _('Advanced Feature'), _('Description & Purpose'), _('Example Command'), _('Action') ];
		var advancedTable = E('table', { 'class': 'table' }, [
			E('tr', { 'class': 'tr cbi-section-table-titles' }, [
				E('th', { 'class': 'th', 'style': 'width:20%;' }, [ _('Advanced Feature') ]),
				E('th', { 'class': 'th', 'style': 'width:32%;' }, [ _('Description & Purpose') ]),
				E('th', { 'class': 'th', 'style': 'width:36%;' }, [ _('Example Command') ]),
				E('th', { 'class': 'th right cbi-section-actions' }, [ _('Action') ])
			])
		]);
		headscale_ui.setTableRows(advancedTable, [
			[
				E('strong', {}, [ _('Subnet Router (LAN Access)') ]),
				_('Advertise local home/office subnet so remote devices can access printers, NAS and servers without installing Tailscale on each device.'),
				E('code', { 'class': 'hs-code' }, [ 'tailscale up --login-server ' + serverUrl + ' --advertise-routes=192.168.1.0/24 --accept-routes' ]),
				copyBtnCell('tailscale up --login-server ' + serverUrl + ' --advertise-routes=192.168.1.0/24 --accept-routes', _('Command copied to clipboard.'), _('Copy'))
			],
			[
				E('strong', {}, [ _('Exit Node (Default Gateway)') ]),
				_('Route all remote client internet traffic through this router (Full tunneling for public Wi-Fi security).'),
				E('code', { 'class': 'hs-code' }, [ 'tailscale up --login-server ' + serverUrl + ' --advertise-exit-node' ]),
				copyBtnCell('tailscale up --login-server ' + serverUrl + ' --advertise-exit-node', _('Command copied to clipboard.'), _('Copy'))
			],
			[
				E('strong', {}, [ _('Automated Script Login') ]),
				_('Pass an auth key directly for headless server or Docker container auto-enrollment.'),
				E('code', { 'class': 'hs-code' }, [ 'tailscale up --login-server ' + serverUrl + ' --auth-key <YOUR_PREAUTH_KEY>' ]),
				copyBtnCell('tailscale up --login-server ' + serverUrl + ' --auth-key <YOUR_PREAUTH_KEY>', _('Command copied to clipboard.'), _('Copy'))
			]
		], advCols, '');

		return E('div', { 'id': 'cbi-headscale', 'class': 'cbi-map hs-view hs-view-dashboard' }, [
			headscale_ui.styleEl(),
			E('h2', { 'class': 'hs-page-title' }, [ _('Headscale - Setup & Configuration Guide') ]),
			E('div', { 'class': 'cbi-map-descr' }, [
				_('Zero-barrier novice onboarding tutorial and complete step-by-step connection guide for Headscale.')
			]),
			urlSection,
			wizardSection,
			E('div', { 'class': 'hs-tables-box' }, [
				E('div', { 'class': 'hs-sub-block' }, [
					headscale_ui.panelHead(_('Common Network Scenarios & Port Forwarding')),
					E('div', { 'class': 'hs-panel-body' }, [ scenarioTable ])
				]),
				E('div', { 'class': 'hs-sub-block' }, [
					headscale_ui.panelHead(_('Client Platform Connection Guide')),
					E('div', { 'class': 'hs-panel-body' }, [ clientTable ])
				]),
				E('div', { 'class': 'hs-sub-block' }, [
					headscale_ui.panelHead(_('Advanced Networking Scenarios')),
					E('div', { 'class': 'hs-panel-body' }, [ advancedTable ])
				])
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
