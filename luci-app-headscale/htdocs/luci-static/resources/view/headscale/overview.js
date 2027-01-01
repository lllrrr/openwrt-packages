/*
 * Copyright (C) 2026 permails <logo@permails.com>
 *
 * This is free software, licensed under the Apache License, Version 2.0.
 */

'use strict';
'require view';
'require rpc';
'require poll';
'require ui';
'require uci';
'require dom';
'require headscale_ui';

var callGetStatus = rpc.declare({
	object: 'luci.headscale',
	method: 'get_status',
	expect: { }
});

var callListNodes = rpc.declare({
	object: 'luci.headscale',
	method: 'list_nodes',
	expect: { nodes: [] }
});

var callListUsers = rpc.declare({
	object: 'luci.headscale',
	method: 'list_users',
	expect: { users: [] }
});

var callGetFirewallStatus = rpc.declare({
	object: 'luci.headscale',
	method: 'get_firewall_status',
	expect: { }
});

var callSetFirewall = rpc.declare({
	object: 'luci.headscale',
	method: 'set_firewall',
	params: [ 'enabled', 'port', 'stun_port' ]
});

var callSyncDb = rpc.declare({
	object: 'luci.headscale',
	method: 'sync_db',
	expect: { }
});

var callServiceAction = rpc.declare({
	object: 'luci.headscale',
	method: 'service_action',
	params: [ 'action' ]
});

function delay(ms) {
	return new Promise(function(resolve) {
		setTimeout(resolve, ms);
	});
}

function getFwState(fwStatus) {
	if (fwStatus && (fwStatus.opened === true || fwStatus.opened === 1)) {
		if (fwStatus.synced === false) {
			return {
				tone: 'warn',
				badge: (fwStatus.dest_port || '') + ' != ' + (fwStatus.port || ''),
				main: (fwStatus.port || '8188') + '/tcp',
				desc: _('Port mismatch, sync recommended')
			};
		}
		var portStr = (fwStatus.port || '8188') + '/tcp' + (fwStatus.stun_opened ? (' + ' + (fwStatus.stun_port || '3478') + '/udp') : '');
		return {
			tone: 'ok',
			badge: _('OPENED'),
			main: portStr,
			desc: fwStatus.live_active ? _('Live kernel firewall active') : (_('Port: ') + portStr)
		};
	}
	return {
		tone: 'muted',
		badge: _('BLOCKED'),
		main: _('Blocked'),
		desc: _('External access blocked')
	};
}

return view.extend({
	load: function() {
		return Promise.all([
			callGetStatus(),
			uci.load('headscale'),
			callGetFirewallStatus(),
			callListNodes(),
			callListUsers()
		]);
	},

	render: function(data) {
		var status = data[0] || {};
		var fwStatus = data[2] || {};
		var rawNodes = data[3];
		var rawUsers = data[4];
		var nodes = Array.isArray(rawNodes) ? rawNodes : ((rawNodes && rawNodes.nodes) ? rawNodes.nodes : []);
		var users = Array.isArray(rawUsers) ? rawUsers : ((rawUsers && rawUsers.users) ? rawUsers.users : []);

		if (status.enabled === undefined)
			status.enabled = (uci.get('headscale', 'server', 'enabled') === '1');

		var listenAddr = uci.get('headscale', 'server', 'listen_addr') || '0.0.0.0:8188';
		var baseDomain = uci.get('headscale', 'dns', 'base_domain') || 'example.com';
		var derpEnabled = uci.get('headscale', 'derp', 'embedded_enabled') === '1';
		var stunAddr = uci.get('headscale', 'derp', 'stun_listen_addr') || '0.0.0.0:3478';
		var stunPort = headscale_ui.parsePort(stunAddr, '3478');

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

		var onlineNodesCount = 0;
		nodes.forEach(function(n) {
			if (n.online === true) onlineNodesCount++;
		});

		var actionInProgress = false;
		var defaultHint = _('Control the Headscale service, inspect cluster metrics, or manage WAN firewall access.');
		var statusNote = headscale_ui.createNote(defaultHint, 'info');

		var h2Badge = E('span', { 'id': 'hs_service_badge' }, []);
		var toolbarEl = E('div', { 'class': 'hs-toolbar' }, []);
		var cardsGridEl = E('div', { 'class': 'hs-summary-grid' }, []);

		function refreshSummaryUI() {
			var svc = headscale_ui.serviceState(status);
			var fw = getFwState(fwStatus);

			h2Badge.className = headscale_ui.dotClass(svc.tone);
			h2Badge.textContent = svc.text;

			var toolbarBtns = [];

			if (svc.running) {
				toolbarBtns.push(E('button', {
					'class': 'btn cbi-button cbi-button-action',
					'disabled': actionInProgress ? 'disabled' : null,
					'click': function(ev) { runServiceAction('restart', ev.currentTarget, _('Restarting...')); }
				}, [ _('Restart Service') ]));

				toolbarBtns.push(E('button', {
					'class': 'btn cbi-button cbi-button-negative',
					'disabled': actionInProgress ? 'disabled' : null,
					'click': function(ev) { runServiceAction('stop', ev.currentTarget, _('Stopping...')); }
				}, [ _('Stop Service') ]));
			} else {
				toolbarBtns.push(E('button', {
					'class': 'btn cbi-button cbi-button-positive',
					'disabled': actionInProgress ? 'disabled' : null,
					'click': function(ev) { runServiceAction('start', ev.currentTarget, _('Starting...')); }
				}, [ _('Start Service') ]));
			}

			toolbarBtns.push(E('button', {
				'class': 'btn cbi-button ' + (fwStatus.opened ? 'cbi-button-reset' : 'cbi-button-neutral'),
				'disabled': actionInProgress ? 'disabled' : null,
				'click': function() { triggerFirewallToggle(!fwStatus.opened); }
			}, [ fwStatus.opened ? _('Close Firewall Port') : _('Open Firewall Port') ]));

			if (fwStatus.opened && (fwStatus.synced === false || !fwStatus.live_active)) {
				toolbarBtns.push(E('button', {
					'class': 'btn cbi-button cbi-button-action',
					'disabled': actionInProgress ? 'disabled' : null,
					'title': _('Re-apply and synchronize firewall rules with current settings'),
					'click': function() { triggerFirewallToggle(true); }
				}, [ _('Sync & Reload') ]));
			}

			dom.content(toolbarEl, toolbarBtns);

			dom.content(cardsGridEl, [
				E('div', { 'class': 'hs-card hs-card-' + svc.tone }, [
					E('div', { 'class': 'hs-card-head' }, [
						E('span', { 'class': 'hs-card-title' }, [ _('Service Status') ]),
						E('span', { 'class': headscale_ui.dotClass(svc.tone) }, [ svc.text ])
					]),
					E('div', { 'class': 'hs-card-body' }, [
						E('div', { 'class': 'hs-card-main' }, [ svc.text ]),
						E('div', { 'class': 'hs-card-sub' }, [ svc.sub ])
					])
				]),
				E('div', {
					'class': 'hs-card hs-card-info hs-card-clickable',
					'click': function() { location.href = L.url('admin/vpn/headscale/nodes'); }
				}, [
					E('div', { 'class': 'hs-card-head' }, [
						E('span', { 'class': 'hs-card-title' }, [ _('Registered Nodes') ]),
						E('span', { 'class': headscale_ui.dotClass(onlineNodesCount > 0 ? 'ok' : 'muted') }, [
							_('Online: ') + onlineNodesCount
						])
					]),
					E('div', { 'class': 'hs-card-body' }, [
						E('div', { 'class': 'hs-card-main' }, [ String(nodes.length) ]),
						E('div', { 'class': 'hs-card-sub' }, [
							_('Online: ') + onlineNodesCount + ' / ' + nodes.length + ' ' + _('nodes')
						])
					])
				]),
				E('div', {
					'class': 'hs-card hs-card-info hs-card-clickable',
					'click': function() { location.href = L.url('admin/vpn/headscale/users'); }
				}, [
					E('div', { 'class': 'hs-card-head' }, [
						E('span', { 'class': 'hs-card-title' }, [ _('Users (Namespaces)') ]),
						E('span', { 'class': headscale_ui.dotClass('info') }, [ _('Manage') ])
					]),
					E('div', { 'class': 'hs-card-body' }, [
						E('div', { 'class': 'hs-card-main' }, [ String(users.length) ]),
						E('div', { 'class': 'hs-card-sub' }, [ _('Click to manage users') ])
					])
				]),
				E('div', {
					'class': 'hs-card hs-card-' + fw.tone + ' hs-card-clickable',
					'title': _('Click to toggle WAN firewall rules'),
					'click': function() { triggerFirewallToggle(!fwStatus.opened); }
				}, [
					E('div', { 'class': 'hs-card-head' }, [
						E('span', { 'class': 'hs-card-title' }, [ _('WAN Firewall') ]),
						E('span', { 'class': headscale_ui.dotClass(fw.tone) }, [ fw.badge ])
					]),
					E('div', { 'class': 'hs-card-body' }, [
						E('div', { 'class': 'hs-card-main' }, [ fw.main ]),
						E('div', { 'class': 'hs-card-sub' }, [ fw.desc ])
					])
				])
			]);
		}

		function runServiceAction(act, btn, pendingLabel) {
			if (actionInProgress) return;
			actionInProgress = true;
			if (btn) {
				btn.disabled = true;
				btn.textContent = pendingLabel;
			}
			refreshSummaryUI();

			callServiceAction(act).then(function(res) {
				if (res && res.code != null && res.code !== 0)
					throw new Error(res.message || _('Service action failed.'));
				return delay(900);
			}).then(function() {
				return callGetStatus();
			}).then(function(st) {
				if (act !== 'stop' && !(st && st.running))
					return delay(700).then(function() { return callGetStatus(); });
				return st;
			}).then(function(st) {
				if (st) status = st;
				return Promise.all([ callListNodes(), callListUsers() ]);
			}).then(function(lists) {
				var rn = lists[0], ru = lists[1];
				nodes = Array.isArray(rn) ? rn : ((rn && rn.nodes) ? rn.nodes : []);
				users = Array.isArray(ru) ? ru : ((ru && ru.users) ? ru.users : []);
				onlineNodesCount = 0;
				nodes.forEach(function(n) { if (n.online === true) onlineNodesCount++; });

				actionInProgress = false;
				refreshSummaryUI();
				renderDetailRows();

				if (act === 'stop') {
					statusNote.show(_('Headscale service stopped.'), 'info', 4500);
				} else if (status.running) {
					statusNote.show(act === 'restart' ? _('Headscale service restarted.') : _('Headscale service is running.'), 'ok', 4500);
				} else {
					statusNote.error(_('Headscale failed to stay running. Check Settings or Log tab for details.'), true);
				}
			}).catch(function(err) {
				actionInProgress = false;
				refreshSummaryUI();
				renderDetailRows();
				statusNote.error(headscale_ui.cleanError(err), true);
			});
		}

		function triggerFirewallToggle(targetState) {
			var port = listenPort || fwStatus.port || '8188';
			var sPort = stunPort || fwStatus.stun_port || '3478';
			var isDerp = derpEnabled || fwStatus.derp_enabled;

			var modalBody = [];
			if (targetState) {
				modalBody = [
					E('p', { 'style': 'margin:0 0 12px 0;line-height:1.5;' }, [
						_('You are about to deploy the following WAN firewall rules to allow external connections:')
					]),
					E('div', { 'class': 'hs-modal-box' }, [
						E('div', { 'style': 'margin-bottom:8px;font-family:var(--font-mono,monospace);font-size:12.5px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;' }, [
							E('span', { 'class': headscale_ui.tagClass('ok') }, [ 'TCP' ]),
							E('strong', {}, [ 'Allow-Headscale:' ]),
							E('span', {}, [ _('WAN Zone -> Router Local (Port %s) -> ACCEPT').format(port) ])
						]),
						isDerp ? E('div', { 'style': 'font-family:var(--font-mono,monospace);font-size:12.5px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;' }, [
							E('span', { 'class': headscale_ui.tagClass('info') }, [ 'UDP' ]),
							E('strong', {}, [ 'Allow-Headscale-STUN:' ]),
							E('span', {}, [ _('WAN Zone -> STUN Relay (Port %s) -> ACCEPT').format(sPort) ])
						]) : ''
					]),
					E('p', { 'class': 'hs-muted', 'style': 'margin:0;' }, [
						_('Once deployed and reloaded, external Tailscale clients can connect directly using your WAN IP or DDNS domain.')
					])
				];
			} else {
				modalBody = [
					E('p', { 'style': 'margin:0 0 12px 0;line-height:1.5;' }, [
						_('You are about to remove Headscale WAN firewall rules:')
					]),
					E('div', { 'class': 'hs-modal-box-err' }, [
						_('WAN port rules (%s/tcp%s) will be deleted and the firewall reloaded. Only local LAN devices will be able to connect.').format(port, isDerp ? (' + ' + sPort + '/udp') : '')
					]),
					E('p', { 'class': 'hs-muted', 'style': 'margin:0;' }, [
						_('External access will be immediately blocked.')
					])
				];
			}

			ui.showModal(targetState ? _('Open WAN Firewall Port') : _('Close WAN Firewall Port'), [
				E('div', {}, modalBody),
				E('div', { 'class': 'button-row right' }, [
					E('button', {
						'class': 'btn cbi-button cbi-button-neutral',
						'click': ui.hideModal
					}, [ _('Cancel') ]),
					E('button', {
						'class': targetState ? 'btn cbi-button cbi-button-positive' : 'btn cbi-button cbi-button-negative',
						'click': function(ev) {
							var confirmBtn = ev.currentTarget;
							confirmBtn.disabled = true;
							confirmBtn.textContent = _('Applying...');
							callSetFirewall(targetState, port, sPort).then(function(res) {
								ui.hideModal();
								var msg = (res && res.message) ? res.message : (targetState ?
									_('Firewall rules applied! Port %s/tcp is now accessible from WAN.').format(port) :
									_('Firewall rules removed. External access is completely blocked.'));
								statusNote.show(msg, 'ok', 4500);
								return callGetFirewallStatus();
							}).then(function(fwRes) {
								if (fwRes) {
									fwStatus = fwRes;
									refreshSummaryUI();
								}
							}).catch(function(err) {
								ui.hideModal();
								statusNote.error(_('Failed to update firewall: ') + headscale_ui.cleanError(err), true);
							});
						}
					}, [ targetState ? _('Deploy & Reload Firewall') : _('Remove & Close Port') ])
				])
			]);
		}

		refreshSummaryUI();

		var statusPanel = E('div', { 'id': 'hs_status_panel', 'class': 'hs-panel' }, [
			E('div', { 'class': 'hs-header-bar' }, [
				E('h3', {}, [ _('System Overview & Metrics') ]),
				toolbarEl
			]),
			cardsGridEl,
			statusNote.el
		]);

		var detailCols = [ _('Item'), _('Value'), _('Details'), _('Action') ];
		var detailTable = E('table', { 'class': 'table' }, [
			E('tr', { 'class': 'tr table-titles' }, [
				E('th', { 'class': 'th', 'style': 'width:210px;' }, [ _('Item') ]),
				E('th', { 'class': 'th' }, [ _('Value') ]),
				E('th', { 'class': 'th' }, [ _('Details') ]),
				E('th', { 'class': 'th right cbi-section-actions' }, [ _('Action') ])
			])
		]);

		function renderDetailRows() {
			var stStorage = status.storage || {};
			var stFmt = headscale_ui.formatStorageSummary(stStorage);
			var syncActionEl = '';
			if (stFmt.isRam && stStorage.runtime_exists) {
				syncActionEl = {
					cls: 'cbi-section-actions right',
					el: E('div', { 'class': 'hs-actions-wrap' }, [
						E('button', {
							'class': 'btn cbi-button cbi-button-neutral',
							'click': function(ev) {
								var btn = ev.currentTarget;
								btn.disabled = true;
								btn.textContent = _('Syncing...');
								callSyncDb().then(function(res) {
									if (res && res.code != null && res.code !== 0)
										throw new Error(res.message || _('Failed to sync database.'));
									if (res && res.storage)
										status.storage = res.storage;
									renderDetailRows();
									statusNote.show(_('RAM database synced safely to persistent storage.'), 'ok', 4500);
								}).catch(function(err) {
									btn.disabled = false;
									btn.textContent = _('Sync DB');
									statusNote.error(headscale_ui.cleanError(err), true);
								});
							}
						}, [ _('Sync DB') ])
					])
				};
			} else {
				syncActionEl = { cls: 'cbi-section-actions hs-muted', el: '' };
			}

			headscale_ui.setTableRows(detailTable, [
				[
					E('strong', {}, [ _('LAN Server URL') ]),
					E('code', { 'class': 'hs-code' }, [ lanUrl ]),
					E('span', { 'class': 'hs-muted' }, [ _('For devices connecting within home/office local LAN.') ]),
					{
						cls: 'cbi-section-actions right',
						el: E('div', { 'class': 'hs-actions-wrap' }, [
							E('button', {
								'class': 'btn cbi-button cbi-button-neutral',
								'click': function(ev) {
									headscale_ui.copyText(lanUrl, statusNote, _('LAN Server URL copied to clipboard.'), ev.currentTarget);
								}
							}, [ _('Copy URL') ])
						])
					}
				],
				[
					E('strong', {}, [ _('WAN / Public Server URL') ]),
					E('code', { 'class': 'hs-code' }, [ wanUrl ]),
					E('span', { 'class': 'hs-muted' }, [ _('For remote mobile devices via DDNS or Public IP (configure in Settings tab).') ]),
					{
						cls: 'cbi-section-actions right',
						el: E('div', { 'class': 'hs-actions-wrap' }, [
							E('button', {
								'class': 'btn cbi-button cbi-button-neutral',
								'click': function(ev) {
									headscale_ui.copyText(wanUrl, statusNote, _('WAN Server URL copied to clipboard.'), ev.currentTarget);
								}
							}, [ _('Copy URL') ])
						])
					}
				],
				[
					E('strong', {}, [ _('Listen Address') ]),
					E('code', { 'class': 'hs-code' }, [ listenAddr ]),
					E('span', { 'class': 'hs-muted' }, [ _('HTTP coordination bind address') ]),
					{ cls: 'cbi-section-actions hs-muted', el: '' }
				],
				[
					E('strong', {}, [ _('MagicDNS Base Domain') ]),
					E('code', { 'class': 'hs-code' }, [ baseDomain ]),
					E('span', { 'class': 'hs-muted' }, [ _('Internal mesh DNS suffix') ]),
					{ cls: 'cbi-section-actions hs-muted', el: '' }
				],
				[
					E('strong', {}, [ _('Embedded DERP Relay') ]),
					E('span', { 'class': headscale_ui.tagClass(derpEnabled ? 'ok' : 'muted') }, [
						derpEnabled ? _('Enabled') : _('Disabled')
					]),
					E('span', { 'class': 'hs-muted' }, [ derpEnabled ? (_('STUN port: ') + stunPort + '/udp') : _('Using public DERP relays') ]),
					{ cls: 'cbi-section-actions hs-muted', el: '' }
				],
				[
					E('strong', {}, [ _('Database Storage') ]),
					E('div', { 'style': 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;' }, [
						E('span', { 'class': headscale_ui.tagClass(stFmt.modeTone) }, [ stFmt.modeLabel ]),
						E('span', { 'class': headscale_ui.tagClass('muted') }, [ stFmt.mediaLabel ])
					]),
					E('span', { 'class': 'hs-muted' }, [
						stFmt.isRam
							? (stFmt.runtimePath + ' → ' + stFmt.persistPath + (stStorage.dirty ? (' (' + _('Pending RAM Changes') + ')') : ''))
							: stFmt.persistPath
					]),
					syncActionEl
				],
				[
					E('strong', {}, [ _('Program Version') ]),
					status.version ? E('code', { 'class': 'hs-code' }, [ status.version ]) : E('span', { 'class': 'hs-muted' }, [ _('Not detected') ]),
					E('span', { 'class': 'hs-muted' }, [ _('Installed Headscale binary') ]),
					{ cls: 'cbi-section-actions hs-muted', el: '' }
				]
			], detailCols, _('No service details available.'));
		}
		renderDetailRows();

		var tablesBox = E('div', { 'class': 'hs-tables-box' }, [
			headscale_ui.panelHead(_('Service Details & Endpoints')),
			E('div', { 'class': 'hs-panel-body' }, [ detailTable ])
		]);

		var viewRoot = E('div', { 'id': 'cbi-headscale', 'class': 'cbi-map hs-view hs-view-dashboard' }, [
			headscale_ui.styleEl(),
			E('h2', { 'class': 'hs-page-title' }, [
				_('Headscale - Control Server'),
				h2Badge
			]),
			E('div', { 'class': 'cbi-map-descr' }, [
				_('Headscale is an open-source, self-hosted implementation of the Tailscale coordination server.')
			]),
			statusPanel,
			tablesBox
		]);

		poll.add(function() {
			if (actionInProgress)
				return Promise.resolve();

			return Promise.all([
				callGetStatus(),
				callGetFirewallStatus()
			]).then(function(results) {
				if (actionInProgress) return;
				if (results[0]) status = results[0];
				if (results[1]) fwStatus = results[1];
				refreshSummaryUI();
				renderDetailRows();
			});
		}, 5);

		return viewRoot;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
