'use strict';
'require view';
'require dom';
'require rpc';
'require ui';

const callWizardState = rpc.declare({
	object: 'luci.opengnb',
	method: 'wizard_state',
	expect: {}
});

const callWizardKeys = rpc.declare({
	object: 'luci.opengnb',
	method: 'wizard_keys',
	params: ['action', 'node_num'],
	expect: {}
});

const callWizardGenerate = rpc.declare({
	object: 'luci.opengnb',
	method: 'wizard_generate',
	params: [
		'node_num', 'subnet', 'netmask',
		'idx1', 'idx2', 'idx3',
		'passcode', 'listen_base', 'mtu',
		'multi_socket', 'unified_fwd', 'crypto', 'zip',
		'custom_route_conf', 'custom_address_conf', 'custom_node_conf',
		'lang'
	],
	expect: {}
});

const callWizardApply = rpc.declare({
	object: 'luci.opengnb',
	method: 'wizard_apply',
	params: ['nodeid', 'instance', 'enable'],
	expect: {}
});

const callWizardExport = rpc.declare({
	object: 'luci.opengnb',
	method: 'wizard_export',
	params: ['target'],
	expect: {}
});

const VALID_NETMASKS = [
	'255.255.255.0', '255.255.0.0', '255.0.0.0',
	'255.255.255.128', '255.255.255.192', '255.255.255.224',
	'255.255.255.240', '255.255.255.248', '255.255.255.252',
	'255.255.128.0', '255.255.192.0', '255.255.224.0',
	'255.255.240.0', '255.255.248.0', '255.255.252.0', '255.255.254.0',
	'255.128.0.0', '255.192.0.0', '255.224.0.0',
	'255.240.0.0', '255.248.0.0', '255.252.0.0', '255.254.0.0'
];

function triggerBase64Download(filename, b64Data, mimeType) {
	const binStr = atob(b64Data);
	const bytes = new Uint8Array(binStr.length);
	for (let i = 0; i < binStr.length; i++)
		bytes[i] = binStr.charCodeAt(i);

	const blob = new Blob([bytes], { type: mimeType || 'application/gzip' });
	const url = URL.createObjectURL(blob);
	const link = E('a', { 'href': url, 'download': filename, 'style': 'display:none' });
	document.body.appendChild(link);
	link.click();
	document.body.removeChild(link);
	window.setTimeout(function() {
		URL.revokeObjectURL(url);
	}, 2000);
}

function triggerTextDownload(filename, textContent) {
	const blob = new Blob([textContent], { type: 'text/markdown;charset=utf-8' });
	const url = URL.createObjectURL(blob);
	const link = E('a', { 'href': url, 'download': filename, 'style': 'display:none' });
	document.body.appendChild(link);
	link.click();
	document.body.removeChild(link);
	window.setTimeout(function() {
		URL.revokeObjectURL(url);
	}, 2000);
}

function validateSubnet(subnet) {
	const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec((subnet || '').trim());
	if (!m)
		return false;
	for (let i = 1; i <= 3; i++) {
		const n = Number(m[i]);
		if (n < 0 || n > 255)
			return false;
	}
	return true;
}

function validateIndexAddr(val) {
	const s = (val || '').trim();
	if (!s)
		return true;
	const m = /^([^|/\s]+)[|/]([0-9]{1,5})$/.exec(s);
	if (!m)
		return false;
	const host = m[1].replace(/^\[/, '').replace(/\]$/, '');
	const port = Number(m[2]);
	return (host.length > 0 && /^[A-Za-z0-9.:-]+$/.test(host) && port >= 1 && port <= 65535);
}

function detectUiLang() {
	const raw = (typeof L !== 'undefined' && L.env && L.env.lang)
		? L.env.lang
		: (navigator.language || 'en');
	const s = String(raw).toLowerCase();
	if (s.indexOf('zh') === 0 || s.indexOf('cn') === 0)
		return 'zh_CN';
	if (s.indexOf('ja') === 0)
		return 'ja';
	return 'en';
}

return view.extend({
	load: function() {
		return callWizardState();
	},

	render: function(initial) {
		const meta = (initial && initial.meta) ? initial.meta : {};
		const initKeys = (initial && initial.keys) ? initial.keys : {
			keys_dir: '/etc/opengnb/wizard/staging/keys',
			total: 0,
			matched: 0,
			missing: 3,
			has_any_file: false,
			key_ids: [],
			last_backup: ''
		};

		const state = {
			step: 0,
			animFrame: 0,
			node_num: meta.node_num || 3,
			subnet: meta.subnet || '10.1.0',
			netmask: meta.netmask || '255.255.255.0',
			idx1: meta.idx1 || '',
			idx2: meta.idx2 || '',
			idx3: meta.idx3 || '',
			passcode: meta.passcode || '0x1001',
			listen_base: meta.listen_base || 9001,
			mtu: meta.mtu || 1400,
			multi_socket: meta.multi_socket || 'on',
			unified_fwd: meta.unified_fwd || 'auto',
			crypto: meta.crypto || 'xor',
			zip: meta.zip || 'off',
			custom_route_conf: meta.custom_route_active ? (initial.staging_route_conf || '') : '',
			custom_address_conf: meta.custom_address_active ? (initial.staging_address_conf || '') : '',
			custom_node_conf: meta.custom_node_active ? (initial.staging_node_conf || '') : '',
			keys_dir: initKeys.keys_dir || '/etc/opengnb/wizard/staging/keys',
			key_ids: Array.isArray(initKeys.key_ids) ? initKeys.key_ids : [],
			has_any_key_file: !!initKeys.has_any_file,
			last_backup: initKeys.last_backup || '',
			deploy_doc: (initial && initial.deploy_doc) ? initial.deploy_doc : '',
			nodes: (initial && initial.nodes) ? initial.nodes : [],
			uci_instances: (initial && initial.uci_instances) ? initial.uci_instances : [],
			error_msg: '',
			success_msg: ''
		};

		const rootEl = E('div', { 'class': 'cbi-map' });
		let animTimer = null;

		const syncKeyScan = function(kObj) {
			if (!kObj)
				return;
			state.keys_dir = kObj.keys_dir || state.keys_dir;
			state.key_ids = Array.isArray(kObj.key_ids) ? kObj.key_ids : [];
			state.has_any_key_file = !!kObj.has_any_file;
			if (kObj.last_backup)
				state.last_backup = kObj.last_backup;
		};

		const computeKeyStatus = function() {
			const planned = Math.min(254, Math.max(2, Number(state.node_num) || 3));
			const idSet = {};
			state.key_ids.forEach(function(id) { idSet[String(id)] = true; });
			let matched = 0;
			for (let i = 1; i <= planned; i++) {
				if (idSet[String(1000 + i)])
					matched++;
			}
			const total = state.key_ids.length;
			const missing = Math.max(0, planned - matched);
			return {
				planned: planned,
				total: total,
				matched: matched,
				missing: missing,
				has_any: state.has_any_key_file || total > 0
			};
		};

		const buildDefaultRouteConf = function() {
			const n = Math.min(254, Math.max(2, Number(state.node_num) || 3));
			const sub = validateSubnet(state.subnet) ? state.subnet.trim() : '10.1.0';
			const lines = [];
			for (let i = 1; i <= n; i++)
				lines.push((1000 + i) + '|' + sub + '.' + i + '|' + state.netmask);
			return lines.join('\n') + '\n';
		};

		const buildDefaultAddrConf = function() {
			const lines = [
				'# OpenGNB address.conf',
				'# Format: <attrib>|<nodeid>|<host>|<port>'
			];
			[state.idx1, state.idx2, state.idx3].forEach(function(v) {
				const s = (v || '').trim();
				if (s && validateIndexAddr(s))
					lines.push('i|1001|' + s.replace('/', '|').replace(/^\[/, '').replace(/\]\|/, '|'));
			});
			return lines.join('\n') + '\n';
		};

		const buildDefaultNodeConf = function() {
			return [
				'# OpenGNB Master node.conf Template',
				'passcode ' + state.passcode,
				'mtu ' + state.mtu,
				'multi-socket ' + state.multi_socket,
				'unified-forwarding ' + state.unified_fwd,
				'crypto ' + state.crypto,
				'zip ' + state.zip,
				''
			].join('\n');
		};

		const validateStep = function(stepNum) {
			state.error_msg = '';
			if (stepNum === 1) {
				const n = Number(state.node_num);
				if (!Number.isInteger(n) || n < 2 || n > 254) {
					state.error_msg = _('Node count must be an integer between 2 and 254.');
					return false;
				}
				if (!validateSubnet(state.subnet)) {
					state.error_msg = _('Virtual subnet must be 3 octets (e.g. 10.1.0, each 0..255).');
					return false;
				}
				if (VALID_NETMASKS.indexOf((state.netmask || '').trim()) === -1) {
					state.error_msg = _('Invalid subnet mask (e.g. 255.255.255.0 or 255.255.0.0).');
					return false;
				}
			}
			else if (stepNum === 2) {
				const list = [state.idx1, state.idx2, state.idx3];
				for (let i = 0; i < list.length; i++) {
					if (!validateIndexAddr(list[i])) {
						state.error_msg = _('Index %d must use IP|port or IP/port format (e.g. 203.0.113.10|9001).').format(i + 1);
						return false;
					}
				}
			}
			else if (stepNum === 3) {
				const p = Number(state.listen_base);
				const n = Number(state.node_num);
				if (!Number.isInteger(p) || p < 1024 || (p + n - 1) > 65535) {
					state.error_msg = _('Base listen port must keep all nodes within 1024..65535.');
					return false;
				}
				const mtu = Number(state.mtu);
				if (!Number.isInteger(mtu) || mtu < 576 || mtu > 1500) {
					state.error_msg = _('MTU must be an integer between 576 and 1500.');
					return false;
				}
				if (!/^[A-Za-z0-9x_-]{1,32}$/.test((state.passcode || '').trim())) {
					state.error_msg = _('Passcode must be 1..32 alphanumeric/hex characters (e.g. 0x1001).');
					return false;
				}
			}
			return true;
		};

		const openRawEditorModal = function(kind) {
			let title, desc, currentText, stateKey;
			if (kind === 'route') {
				if (!validateStep(1)) {
					redraw();
					return;
				}
				title = _('Advanced Editor — staging/route.conf');
				desc = _('Customize raw route.conf lines (supports LAN net-to-net subnet routing and explicit relay forwarding). Modifying Step 1 form fields afterward resets this override.');
				currentText = state.custom_route_conf || buildDefaultRouteConf();
				stateKey = 'custom_route_conf';
			}
			else if (kind === 'address') {
				title = _('Advanced Editor — staging/address.conf');
				desc = _('Customize raw address.conf entries (supports multiple Index nodes, static peers, and IPv6 endpoints). Modifying Step 2 form fields afterward resets this override.');
				currentText = state.custom_address_conf || buildDefaultAddrConf();
				stateKey = 'custom_address_conf';
			}
			else {
				title = _('Advanced Editor — staging/node.conf Template');
				desc = _('Customize master node.conf directives. Extra lines added here are preserved across all generated nodes.');
				currentText = state.custom_node_conf || buildDefaultNodeConf();
				stateKey = 'custom_node_conf';
			}

			const ta = E('textarea', {
				'class': 'cbi-input-textarea',
				'rows': 13,
				'style': 'width: 100%; font-family: monospace; font-size: 13px;'
			}, currentText);

			ui.showModal(title, [
				E('p', { 'style': 'margin-top:0;' }, desc),
				ta,
				E('div', { 'class': 'right', 'style': 'margin-top: 12px;' }, [
					E('button', {
						'type': 'button',
						'class': 'btn',
						'click': function() {
							state[stateKey] = '';
							ui.hideModal();
							redraw();
						}
					}, _('Reset to Form Values')),
					' ',
					E('button', {
						'type': 'button',
						'class': 'btn',
						'click': ui.hideModal
					}, _('Cancel')),
					' ',
					E('button', {
						'type': 'button',
						'class': 'btn cbi-button-save',
						'click': function() {
							state[stateKey] = ta.value;
							ui.hideModal();
							redraw();
						}
					}, _('Keep Custom Text'))
				])
			]);
		};

		const openDeployDocModal = function() {
			if (!state.deploy_doc)
				return;

			ui.showModal(_('Deployment Guide — OpenGNB_DEPLOY.md'), [
				E('pre', {
					'style': 'max-height: 440px; overflow: auto; padding: 14px; border-radius: 6px; background: #1e222a; color: #e6edf3; font-family: monospace; font-size: 12.5px; line-height: 1.45; white-space: pre-wrap;'
				}, state.deploy_doc),
				E('div', { 'class': 'right', 'style': 'margin-top: 12px;' }, [
					E('button', {
						'type': 'button',
						'class': 'btn cbi-button-action',
						'click': function() {
							triggerTextDownload('OpenGNB_DEPLOY.md', state.deploy_doc);
						}
					}, _('Download OpenGNB_DEPLOY.md')),
					' ',
					E('button', {
						'type': 'button',
						'class': 'btn',
						'click': ui.hideModal
					}, _('Close'))
				])
			]);
		};

		const openApplyModal = function(nodeObj) {
			const instInput = E('input', {
				'type': 'text',
				'class': 'cbi-input-text',
				'value': 'main',
				'placeholder': 'main'
			});

			const quickSelect = state.uci_instances.length
				? E('div', { 'style': 'margin-top: 6px; font-size: 12px;' }, [
					E('span', {}, _('Existing instances: ')),
					E('span', {}, state.uci_instances.map(function(u) {
						return E('a', {
							'href': '#',
							'style': 'margin-right: 8px; text-decoration: underline;',
							'click': function(ev) {
								ev.preventDefault();
								instInput.value = u.name;
							}
						}, u.name);
					}))
				])
				: '';

			const enableCheck = E('input', {
				'type': 'checkbox',
				'checked': 'checked'
			});

			ui.showModal(_('Deploy Node %s to This Router').format(nodeObj.nodeid), [
				E('p', { 'style': 'margin-top:0;' },
					_('This copies node_%s (node.conf, route.conf, address.conf, Ed25519 keys, and peer public keys) into /etc/opengnb/<instance> and configures UCI Full mode.').format(nodeObj.nodeid)),
				E('div', { 'class': 'cbi-value' }, [
					E('label', { 'class': 'cbi-value-title' }, _('Target UCI Instance')),
					E('div', { 'class': 'cbi-value-field' }, [instInput, quickSelect])
				]),
				E('div', { 'class': 'cbi-value' }, [
					E('label', { 'class': 'cbi-value-title' }, _('Start Immediately')),
					E('div', { 'class': 'cbi-value-field' }, [
						E('label', {}, [enableCheck, ' ', _('Enable instance and reload OpenGNB service')])
					])
				]),
				E('div', { 'class': 'right', 'style': 'margin-top: 14px;' }, [
					E('button', { 'type': 'button', 'class': 'btn', 'click': ui.hideModal }, _('Cancel')),
					' ',
					E('button', {
						'type': 'button',
						'class': 'btn cbi-button-apply',
						'click': ui.createHandlerFn(this, function() {
							const targetInst = instInput.value.trim();
							return callWizardApply(nodeObj.nodeid, targetInst, enableCheck.checked).then(function(res) {
								if (!res || res.error) {
									ui.addNotification(null, E('p', res ? res.error : _('Apply failed.')), 'danger');
									return;
								}
								ui.hideModal();
								state.success_msg = _('Node %s deployed to UCI instance "%s" (%s).').format(
									res.nodeid, res.instance, res.conf_dir);
								redraw();
							});
						})
					}, _('Deploy & Reload'))
				])
			]);
		};

		const renderTopologyStage = function() {
			const sub = validateSubnet(state.subnet) ? state.subnet.trim() : '10.1.0';
			const stages = [
				{
					badge: _('Stage 1 / 3 — Signaling & NAT Discovery'),
					caption: _('Peer nodes send lightweight UDP signaling probes to Public Index (1001) to discover external NAT mappings.'),
					diagram: [
						'          +------------------------------------------+',
						'          |      [Index Node 1001] (Public IP)       |',
						'          |        Signaling & Address Probe         |',
						'          +--------------------+---------------------+',
						'                               |',
						'               ^               |               ^',
						'               |  UDP Probing  |  UDP Probing  |',
						'  +------------+-----+         |        +------+-----------+',
						'  | Node 1002        |                  | Node 1003        |',
						'  | (NAT Router A)   |                  | (NAT Router B)   |',
						'  | ' + (sub + '.2').padEnd(16, ' ') + ' |                  | ' + (sub + '.3').padEnd(16, ' ') + ' |',
						'  +------------------+                  +------------------+'
					].join('\n'),
					accent: '#fbc02d'
				},
				{
					badge: _('Stage 2 / 3 — Endpoint Exchange & Multi-Socket Hole Punching'),
					caption: _('Index exchanges external endpoints; routers punch through symmetric/cone NATs using concurrent UDP sockets.'),
					diagram: [
						'          +------------------------------------------+',
						'          |      [Index Node 1001] (Public IP)       |',
						'          |         Exchanging NAT Endpoints         |',
						'          +-------+--------------------------+-------+',
						'                  |                          |',
						'                  v                          v',
						'  +------------------+   ==== Punch ====>  +------------------+',
						'  | Node 1002        |  <==== Punch ====   | Node 1003        |',
						'  | Multi-Socket UDP |   ==== Punch ====>  | Multi-Socket UDP |',
						'  | ' + (sub + '.2').padEnd(16, ' ') + ' |                     | ' + (sub + '.3').padEnd(16, ' ') + ' |',
						'  +------------------+                     +------------------+'
					].join('\n'),
					accent: '#ffa726'
				},
				{
					badge: _('Stage 3 / 3 — Direct P2P Encrypted Tunnel Established'),
					caption: _('Zero-relay direct P2P communication established at full wire speed with Ed25519 mutual authentication.'),
					diagram: [
						'          +------------------------------------------+',
						'          |      [Index Node 1001] (Idle Standby)    |',
						'          |       Zero Traffic Relay Overhead        |',
						'          +------------------------------------------+',
						'',
						'  +------------------+                     +------------------+',
						'  | Node 1002        | <=================> | Node 1003        |',
						'  | (NAT Router A)   |   Direct P2P Mesh   | (NAT Router B)   |',
						'  | ' + (sub + '.2').padEnd(16, ' ') + ' |   Ed25519 + ' + state.crypto.padEnd(7, ' ') + ' | ' + (sub + '.3').padEnd(16, ' ') + ' |',
						'  +------------------+                     +------------------+'
					].join('\n'),
					accent: '#66bb6a'
				}
			];

			const cur = stages[state.animFrame % 3];

			return E('div', {}, [
				E('div', {
					'style': 'background:#1e222a;color:#e6edf3;border-radius:8px;padding:18px 20px;margin:10px 0 14px;box-shadow:inset 0 0 0 1px rgba(255,255,255,0.08);'
				}, [
					E('div', {
						'style': 'display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;margin-bottom:10px;gap:8px;'
					}, [
						E('span', { 'style': 'font-weight:bold;color:' + cur.accent + ';' }, cur.badge),
						E('div', { 'style': 'display:flex;gap:6px;' }, [0, 1, 2].map(function(idx) {
							const active = (state.animFrame === idx);
							return E('button', {
								'type': 'button',
								'class': 'btn',
								'style': active
									? 'padding:2px 10px;font-size:12px;background:#1976d2;color:#fff;border-color:#1976d2;'
									: 'padding:2px 10px;font-size:12px;',
								'click': function() {
									state.animFrame = idx;
									redraw();
								}
							}, _('Stage %d').format(idx + 1));
						}))
					]),
					E('pre', {
						'style': 'margin:0;overflow-x:auto;font-family:monospace;font-size:13px;line-height:1.4;color:#d8dee9;background:transparent;border:none;'
					}, cur.diagram),
					E('div', {
						'style': 'margin-top:12px;padding-top:10px;border-top:1px solid rgba(255,255,255,0.1);font-size:13px;color:' + cur.accent + ';'
					}, cur.caption)
				]),
				E('p', { 'style': 'margin: 8px 0;' },
					_('This 5-step wizard plans your virtual subnet, Index servers, node parameters, Ed25519 keys, and OpenGNB_DEPLOY.md guide for 2..254 nodes—ready to deploy locally or download as per-node .tar.gz bundles.'))
			]);
		};

		const renderStep1 = function() {
			const count = Math.min(254, Math.max(2, Number(state.node_num) || 3));
			const sub = validateSubnet(state.subnet) ? state.subnet.trim() : '10.1.0';
			const previewCount = Math.min(count, 6);
			const previewRows = [];
			for (let i = 1; i <= previewCount; i++) {
				const nid = 1000 + i;
				previewRows.push(E('tr', { 'class': 'tr' }, [
					E('td', { 'class': 'td' }, E('strong', {}, '' + nid)),
					E('td', { 'class': 'td' }, i === 1 ? _('Index / Beacon Node') : _('Peer Router Node')),
					E('td', { 'class': 'td', 'style': 'font-family:monospace;' }, sub + '.' + i),
					E('td', { 'class': 'td', 'style': 'font-family:monospace;' }, state.netmask)
				]));
			}
			if (count > previewCount) {
				previewRows.push(E('tr', { 'class': 'tr' }, [
					E('td', { 'class': 'td', 'colspan': 4, 'style': 'color:#777;' },
						_('… through Node %d (%s.%d)').format(1000 + count, sub, count))
				]));
			}

			return E('div', {}, [
				E('div', { 'class': 'cbi-value' }, [
					E('label', { 'class': 'cbi-value-title' }, _('Total Nodes (2–254)')),
					E('div', { 'class': 'cbi-value-field' }, [
						E('input', {
							'type': 'number',
							'class': 'cbi-input-text',
							'min': 2,
							'max': 254,
							'value': state.node_num,
							'change': function(ev) {
								state.node_num = Number(ev.target.value);
								state.custom_route_conf = '';
								redraw();
							}
						}),
						E('div', { 'class': 'cbi-value-description' },
							_('Recommended 2–5 nodes for small networks. Node IDs are assigned sequentially as 1001 (Index), 1002, 1003, …'))
					])
				]),
				E('div', { 'class': 'cbi-value' }, [
					E('label', { 'class': 'cbi-value-title' }, _('Virtual Subnet Prefix')),
					E('div', { 'class': 'cbi-value-field' }, [
						E('input', {
							'type': 'text',
							'class': 'cbi-input-text',
							'placeholder': '10.1.0',
							'value': state.subnet,
							'change': function(ev) {
								state.subnet = ev.target.value.trim();
								state.custom_route_conf = '';
								redraw();
							}
						}),
						E('div', { 'class': 'cbi-value-description' },
							_('Three-octet private IPv4 prefix (e.g. 10.1.0 assigns .1, .2, .3 to each node).'))
					])
				]),
				E('div', { 'class': 'cbi-value' }, [
					E('label', { 'class': 'cbi-value-title' }, _('Subnet Mask')),
					E('div', { 'class': 'cbi-value-field' }, [
						E('select', {
							'class': 'cbi-input-select',
							'change': function(ev) {
								state.netmask = ev.target.value;
								state.custom_route_conf = '';
								redraw();
							}
						}, [
							'255.255.255.0', '255.255.0.0', '255.0.0.0',
							'255.255.255.128', '255.255.255.192', '255.255.255.224',
							'255.255.255.240', '255.255.255.248', '255.255.255.252'
						].map(function(m) {
							return E('option', {
								'value': m,
								'selected': (state.netmask === m) ? 'selected' : null
							}, m);
						})),
						E('div', { 'class': 'cbi-value-description' },
							_('Standard netmask written into route.conf for all nodes (Class A/B/C or CIDR /25–/30).'))
					])
				]),
				E('div', { 'class': 'cbi-value' }, [
					E('label', { 'class': 'cbi-value-title' }, _('Raw route.conf Override')),
					E('div', { 'class': 'cbi-value-field' }, [
						E('button', {
							'type': 'button',
							'class': 'btn cbi-button-action',
							'click': function() { openRawEditorModal('route'); }
						}, _('Advanced: Edit raw route.conf…')),
						state.custom_route_conf
							? E('span', { 'style': 'margin-left:10px;color:#1565c0;font-weight:bold;' },
								_('[Custom route.conf active]'))
							: '',
						E('div', { 'class': 'cbi-value-description' },
							_('Directly edit route.conf to add LAN net-to-net subnets or custom relay paths.'))
					])
				]),
				E('h4', { 'style': 'margin-top: 14px;' }, _('Planned Topology Preview (route.conf)')),
				E('table', { 'class': 'table cbi-section-table' }, [
					E('tr', { 'class': 'tr table-titles' }, [
						E('th', { 'class': 'th' }, _('Node ID')),
						E('th', { 'class': 'th' }, _('Role')),
						E('th', { 'class': 'th' }, _('Virtual IPv4')),
						E('th', { 'class': 'th' }, _('Netmask'))
					])
				].concat(previewRows))
			]);
		};

		const renderStep2 = function() {
			const makeIdxField = function(label, key, desc) {
				return E('div', { 'class': 'cbi-value' }, [
					E('label', { 'class': 'cbi-value-title' }, label),
					E('div', { 'class': 'cbi-value-field' }, [
						E('input', {
							'type': 'text',
							'class': 'cbi-input-text',
							'placeholder': '203.0.113.10|9001',
							'value': state[key],
							'change': function(ev) {
								state[key] = ev.target.value.trim();
								state.custom_address_conf = '';
							}
						}),
						E('div', { 'class': 'cbi-value-description' }, desc)
					])
				]);
			};

			return E('div', {}, [
				makeIdxField(
					_('Index Node 1 (Primary)'),
					'idx1',
					_('Public IP|port or host/port of Index node 1001 (e.g. 203.0.113.10|9001, IPv4/IPv6 supported).')
				),
				makeIdxField(
					_('Index Node 2 (Backup)'),
					'idx2',
					_('Optional secondary Index endpoint (IPv4 / IPv6 supported).')
				),
				makeIdxField(
					_('Index Node 3 (Backup)'),
					'idx3',
					_('Optional tertiary Index endpoint (IPv4 / IPv6 supported).')
				),
				E('div', { 'class': 'cbi-value' }, [
					E('label', { 'class': 'cbi-value-title' }, _('Raw address.conf Override')),
					E('div', { 'class': 'cbi-value-field' }, [
						E('button', {
							'type': 'button',
							'class': 'btn cbi-button-action',
							'click': function() { openRawEditorModal('address'); }
						}, _('Advanced: Edit raw address.conf…')),
						state.custom_address_conf
							? E('span', { 'style': 'margin-left:10px;color:#1565c0;font-weight:bold;' },
								_('[Custom address.conf active]'))
							: ''
					])
				])
			]);
		};

		const renderStep3 = function() {
			const makeSelect = function(label, key, options, desc) {
				return E('div', { 'class': 'cbi-value' }, [
					E('label', { 'class': 'cbi-value-title' }, label),
					E('div', { 'class': 'cbi-value-field' }, [
						E('select', {
							'class': 'cbi-input-select',
							'change': function(ev) { state[key] = ev.target.value; }
						}, options.map(function(opt) {
							return E('option', {
								'value': opt[0],
								'selected': (state[key] === opt[0]) ? 'selected' : null
							}, opt[1]);
						})),
						E('div', { 'class': 'cbi-value-description' }, desc)
					])
				]);
			};

			return E('div', {}, [
				E('div', { 'class': 'cbi-value' }, [
					E('label', { 'class': 'cbi-value-title' }, _('Base Listen Port')),
					E('div', { 'class': 'cbi-value-field' }, [
						E('input', {
							'type': 'number',
							'class': 'cbi-input-text',
							'min': 1024,
							'max': 65535,
							'value': state.listen_base,
							'change': function(ev) { state.listen_base = Number(ev.target.value); }
						}),
						E('div', { 'class': 'cbi-value-description' },
							_('Starting UDP port for Node 1001; subsequent nodes increment sequentially (9001, 9002, …).'))
					])
				]),
				E('div', { 'class': 'cbi-value' }, [
					E('label', { 'class': 'cbi-value-title' }, _('TUN MTU')),
					E('div', { 'class': 'cbi-value-field' }, [
						E('input', {
							'type': 'number',
							'class': 'cbi-input-text',
							'min': 576,
							'max': 1500,
							'value': state.mtu,
							'change': function(ev) { state.mtu = Number(ev.target.value); }
						}),
						E('div', { 'class': 'cbi-value-description' },
							_('Virtual interface MTU (default 1400; recommended 1280..1500).'))
					])
				]),
				makeSelect(
					_('Multi-Socket Probing'),
					'multi_socket',
					[['on', _('on — Concurrent UDP sockets (Recommended)')], ['off', _('off — Single UDP socket')]],
					_('Significantly improves hole-punching success rate across complex NATs.')
				),
				makeSelect(
					_('Unified Forwarding'),
					'unified_fwd',
					[['auto', _('auto — Automatic fallback relay')], ['off', _('off — Disabled')], ['force', _('force — Forced relay')]],
					_('Peer-assisted forwarding behavior before direct P2P completes.')
				),
				makeSelect(
					_('Crypto Algorithm'),
					'crypto',
					[['xor', _('xor — Fast lightweight stream XOR')], ['arc4', _('arc4 — ARC4 cipher')], ['none', _('none — Plaintext')]],
					_('Payload encryption cipher across peer tunnels.')
				),
				makeSelect(
					_('Zip Compression'),
					'zip',
					[['off', _('off — Disabled (saves router CPU)')], ['auto', _('auto — Compress compressible frames')], ['force', _('force — Always compress')]],
					_('zlib packet compression mode.')
				),
				E('div', { 'class': 'cbi-value' }, [
					E('label', { 'class': 'cbi-value-title' }, _('Passcode')),
					E('div', { 'class': 'cbi-value-field' }, [
						E('input', {
							'type': 'text',
							'class': 'cbi-input-text',
							'value': state.passcode,
							'placeholder': '0x1001',
							'change': function(ev) { state.passcode = ev.target.value.trim(); }
						}),
						E('div', { 'class': 'cbi-value-description' },
							_('Network passcode written to node.conf (default 0x1001).'))
					])
				]),
				E('div', { 'class': 'cbi-value' }, [
					E('label', { 'class': 'cbi-value-title' }, _('Master node.conf Template')),
					E('div', { 'class': 'cbi-value-field' }, [
						E('button', {
							'type': 'button',
							'class': 'btn cbi-button-action',
							'click': function() { openRawEditorModal('node'); }
						}, _('Advanced: Edit node.conf Template…')),
						state.custom_node_conf
							? E('span', { 'style': 'margin-left:10px;color:#1565c0;font-weight:bold;' },
								_('[Custom node.conf template active]'))
							: ''
					])
				])
			]);
		};

		const runKeysAction = function(act) {
			state.error_msg = '';
			state.success_msg = '';
			const n = Math.min(254, Math.max(2, Number(state.node_num) || 3));
			return callWizardKeys(act, n).then(function(res) {
				if (!res || res.error) {
					state.error_msg = res ? res.error : _('Key generation failed.');
					redraw();
					return;
				}
				syncKeyScan(res.keys);
				if (res.action === 'fill') {
					state.success_msg = _('Kept existing keys intact and generated %d missing keypair(s).').format(res.created_count);
				}
				else if (res.action === 'rebuild' && res.backup_dir) {
					state.success_msg = _('Backed up previous keys to %s and rebuilt %d new keypair(s).').format(
						res.backup_dir, res.created_count);
				}
				else {
					state.success_msg = _('Created %d new Ed25519 keypair(s) in %s.').format(
						res.created_count, state.keys_dir);
				}
				redraw();
			});
		};

		const runGenerateConfigs = function() {
			state.error_msg = '';
			state.success_msg = '';
			return callWizardGenerate(
				Number(state.node_num),
				state.subnet,
				state.netmask,
				state.idx1,
				state.idx2,
				state.idx3,
				state.passcode,
				Number(state.listen_base),
				Number(state.mtu),
				state.multi_socket,
				state.unified_fwd,
				state.crypto,
				state.zip,
				state.custom_route_conf,
				state.custom_address_conf,
				state.custom_node_conf,
				detectUiLang()
			).then(function(res) {
				if (!res || res.error) {
					if (res && res.keys)
						syncKeyScan(res.keys);
					state.error_msg = res ? res.error : _('Generation failed.');
					redraw();
					return;
				}
				syncKeyScan(res.keys);
				state.nodes = res.nodes || [];
				state.deploy_doc = res.deploy_doc || '';
				state.success_msg = _('Generated node_1001..node_%d and OpenGNB_DEPLOY.md in %s.').format(
					1000 + state.nodes.length, res.wizard_root);
				redraw();
			});
		};

		const renderStep4 = function() {
			const idxSummary = [state.idx1, state.idx2, state.idx3].filter(Boolean).join(', ') || _('(None configured)');
			const ks = computeKeyStatus();

			let keyStatusBadge, keyHintText;
			if (ks.total === 0) {
				keyStatusBadge = E('span', { 'style': 'color:#e65100;font-weight:bold;' },
					_('No keys found (0 / %d nodes)').format(ks.planned));
				keyHintText = _('Import existing keys into /etc/opengnb/wizard/staging/keys/, or click [Create Keys] below to generate fresh Ed25519 keys.');
			}
			else if (ks.missing > 0) {
				keyStatusBadge = E('span', { 'style': 'color:#e65100;font-weight:bold;' },
					_('Found %d keypair(s) (matched %d/%d, missing %d)').format(
						ks.total, ks.matched, ks.planned, ks.missing));
				keyHintText = _('Scaling up: click [Add Missing Keys] to keep existing keys intact, or [Backup & Rebuild Keys] to archive old keys and recreate all.');
			}
			else if (ks.total === ks.planned) {
				keyStatusBadge = E('span', { 'style': 'color:#2e7d32;font-weight:bold;' },
					_('Ready (%d / %d nodes matched)').format(ks.matched, ks.planned));
				keyHintText = _('Ready! Click [Generate Configurations] to output node packages & OpenGNB_DEPLOY.md, or [Backup & Rebuild Keys] to archive and recreate keys.');
			}
			else {
				keyStatusBadge = E('span', { 'style': 'color:#1565c0;font-weight:bold;' },
					_('Found %d keypair(s) (planned %d nodes, using first %d)').format(
						ks.total, ks.planned, ks.planned));
				keyHintText = _('Ready! Click [Generate Configurations] to output node packages using 1001..%d, or [Backup & Rebuild Keys] to archive and recreate keys.').format(1000 + ks.planned);
			}

			const actionButtons = [];
			if (ks.total > 0 && ks.missing > 0) {
				actionButtons.push(E('button', {
					'type': 'button',
					'class': 'btn cbi-button-positive',
					'click': ui.createHandlerFn(this, function() { return runKeysAction('fill'); })
				}, _('Add Missing Keys (+%d)').format(ks.missing)));
			}

			if (!ks.has_any) {
				actionButtons.push(E('button', {
					'type': 'button',
					'class': 'btn cbi-button-positive',
					'click': ui.createHandlerFn(this, function() { return runKeysAction('create'); })
				}, _('Create Keys (%d)').format(ks.planned)));
			}
			else {
				actionButtons.push(E('button', {
					'type': 'button',
					'class': 'btn cbi-button-action',
					'click': ui.createHandlerFn(this, function() { return runKeysAction('rebuild'); })
				}, _('Backup & Rebuild Keys')));
			}

			actionButtons.push(E('button', {
				'type': 'button',
				'class': (ks.missing === 0) ? 'btn cbi-button-positive' : 'btn',
				'click': ui.createHandlerFn(this, runGenerateConfigs)
			}, _('Generate Configurations')));

			const securityBanner = ks.has_any
				? E('div', {
					'class': 'alert-message warning',
					'style': 'margin: 12px 0; padding: 10px 14px; font-size: 13px;'
				}, [
					E('strong', {}, _('[Security Notice] ')),
					_('/etc/opengnb/wizard/staging/ holds ALL node private keys (including timestamped backups). After distributing node packages, move it to safe offline storage or clean it up; never commit it to Git.')
				])
				: '';

			const summaryRows = [
				E('tr', { 'class': 'tr' }, [
					E('td', { 'class': 'td', 'style': 'font-weight:bold;width:220px;' }, _('Topology (route.conf)')),
					E('td', { 'class': 'td' }, [
						_('%d nodes | %s.1 .. %s.%d / %s').format(
							state.node_num, state.subnet, state.subnet, state.node_num, state.netmask),
						state.custom_route_conf
							? E('span', { 'style': 'margin-left:8px;color:#1565c0;font-weight:bold;' }, _('[Custom]'))
							: ''
					])
				]),
				E('tr', { 'class': 'tr' }, [
					E('td', { 'class': 'td', 'style': 'font-weight:bold;' }, _('Index Servers (address.conf)')),
					E('td', { 'class': 'td' }, [
						idxSummary,
						state.custom_address_conf
							? E('span', { 'style': 'margin-left:8px;color:#1565c0;font-weight:bold;' }, _('[Custom]'))
							: ''
					])
				]),
				E('tr', { 'class': 'tr' }, [
					E('td', { 'class': 'td', 'style': 'font-weight:bold;' }, _('Node Parameters (node.conf)')),
					E('td', { 'class': 'td' }, [
						_('Base Port: %d | MTU: %d | Multi-Socket: %s | Forward: %s | Crypto: %s | Zip: %s').format(
							state.listen_base, state.mtu, state.multi_socket, state.unified_fwd, state.crypto, state.zip),
						state.custom_node_conf
							? E('span', { 'style': 'margin-left:8px;color:#1565c0;font-weight:bold;' }, _('[Custom]'))
							: ''
					])
				]),
				E('tr', { 'class': 'tr' }, [
					E('td', { 'class': 'td', 'style': 'font-weight:bold;' }, _('Keys Directory')),
					E('td', { 'class': 'td', 'style': 'font-family:monospace;' }, state.keys_dir + '/')
				]),
				E('tr', { 'class': 'tr' }, [
					E('td', { 'class': 'td', 'style': 'font-weight:bold;' }, _('Keys Status')),
					E('td', { 'class': 'td' }, [
						keyStatusBadge,
						E('div', { 'style': 'margin-top:4px;font-size:12.5px;color:#666;' }, '>> ' + keyHintText)
					])
				])
			];

			if (state.last_backup) {
				summaryRows.push(E('tr', { 'class': 'tr' }, [
					E('td', { 'class': 'td', 'style': 'font-weight:bold;' }, _('Last Keys Backup')),
					E('td', { 'class': 'td', 'style': 'font-family:monospace;color:#1565c0;' }, state.last_backup + '/')
				]));
			}

			const generatedSection = state.nodes.length
				? E('div', { 'style': 'margin-top: 18px;' }, [
					E('div', {
						'style': 'display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;margin-bottom:8px;gap:8px;'
					}, [
						E('h4', { 'style': 'margin:0;' },
							_('Generated Node Packages (/etc/opengnb/wizard/node_1001 .. node_%d)').format(
								1000 + state.nodes.length)),
						E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:8px;' }, [
							state.deploy_doc
								? E('button', {
									'type': 'button',
									'class': 'btn',
									'click': openDeployDocModal
								}, _('View OpenGNB_DEPLOY.md'))
								: '',
							state.deploy_doc
								? E('button', {
									'type': 'button',
									'class': 'btn',
									'click': function() {
										triggerTextDownload('OpenGNB_DEPLOY.md', state.deploy_doc);
									}
								}, _('Download OpenGNB_DEPLOY.md'))
								: '',
							E('button', {
								'type': 'button',
								'class': 'btn cbi-button-action',
								'click': ui.createHandlerFn(this, function() {
									return callWizardExport('all').then(function(res) {
										if (!res || res.error) {
											ui.addNotification(null, E('p', res ? res.error : _('Export failed.')), 'danger');
											return;
										}
										triggerBase64Download(res.filename, res.base64, res.mime);
									});
								})
							}, _('Download All Nodes (.tar.gz)'))
						])
					]),
					E('table', { 'class': 'table cbi-section-table' }, [
						E('tr', { 'class': 'tr table-titles' }, [
							E('th', { 'class': 'th' }, _('Node ID')),
							E('th', { 'class': 'th' }, _('Role')),
							E('th', { 'class': 'th' }, _('Virtual IP')),
							E('th', { 'class': 'th' }, _('UDP Port')),
							E('th', { 'class': 'th' }, _('Ed25519 Public Key')),
							E('th', { 'class': 'th cbi-section-actions' }, _('Actions'))
						])
					].concat(state.nodes.map(function(n) {
						const pubShort = n.public_key
							? (n.public_key.slice(0, 14) + '…' + n.public_key.slice(-10))
							: '—';

						return E('tr', { 'class': 'tr' }, [
							E('td', { 'class': 'td' }, E('strong', {}, 'node_' + n.nodeid)),
							E('td', { 'class': 'td' }, n.role === 'index' ? _('Index (1001)') : _('Peer')),
							E('td', { 'class': 'td', 'style': 'font-family:monospace;' }, n.virtual_ip || '—'),
							E('td', { 'class': 'td', 'style': 'font-family:monospace;' }, n.listen_port || '—'),
							E('td', {
								'class': 'td',
								'style': 'font-family:monospace;font-size:12px;',
								'title': n.public_key || ''
							}, pubShort),
							E('td', { 'class': 'td cbi-section-actions' }, [
								E('button', {
									'type': 'button',
									'class': 'btn cbi-button-apply',
									'click': function() { openApplyModal(n); }
								}, _('Apply to This Router')),
								' ',
								E('button', {
									'type': 'button',
									'class': 'btn',
									'click': ui.createHandlerFn(this, function() {
										return callWizardExport(n.nodeid).then(function(res) {
											if (!res || res.error) {
												ui.addNotification(null, E('p', res ? res.error : _('Export failed.')), 'danger');
												return;
											}
											triggerBase64Download(res.filename, res.base64, res.mime);
										});
									})
								}, _('Download .tar.gz'))
							])
						]);
					})))
				])
				: '';

			return E('div', {}, [
				E('table', { 'class': 'table' }, summaryRows),
				securityBanner,
				E('div', { 'style': 'margin: 14px 0; display: flex; flex-wrap: wrap; gap: 10px;' }, actionButtons),
				generatedSection
			]);
		};

		function syncAnimTimer() {
			if (state.step === 0 && !animTimer) {
				animTimer = window.setInterval(function() {
					if (state.step !== 0 || !document.body.contains(rootEl)) {
						window.clearInterval(animTimer);
						animTimer = null;
						return;
					}
					state.animFrame = (state.animFrame + 1) % 3;
					redraw();
				}, 3200);
			}
			else if (state.step !== 0 && animTimer) {
				window.clearInterval(animTimer);
				animTimer = null;
			}
		}

		function redraw() {
			syncAnimTimer();

			const stepTitles = [
				_('0. Welcome & Topology'),
				_('1. Subnet (route.conf)'),
				_('2. Index (address.conf)'),
				_('3. Tuning (node.conf)'),
				_('4. Commit & Generate')
			];

			const stepBar = E('div', {
				'style': 'display:flex;flex-wrap:wrap;gap:6px;margin-bottom:14px;'
			}, stepTitles.map(function(title, idx) {
				const isCur = (state.step === idx);
				return E('button', {
					'type': 'button',
					'class': 'btn',
					'style': isCur
						? 'font-weight:bold;background:#1976d2;color:#fff;border-color:#1976d2;'
						: '',
					'click': function() {
						if (idx > state.step) {
							for (let s = Math.max(1, state.step); s < idx; s++) {
								if (!validateStep(s)) {
									state.step = s;
									redraw();
									return;
								}
							}
						}
						state.error_msg = '';
						state.step = idx;
						redraw();
					}
				}, title);
			}));

			let body;
			if (state.step === 0)
				body = renderTopologyStage();
			else if (state.step === 1)
				body = renderStep1();
			else if (state.step === 2)
				body = renderStep2();
			else if (state.step === 3)
				body = renderStep3();
			else
				body = renderStep4();

			const navButtons = E('div', {
				'style': 'display:flex;justify-content:space-between;align-items:center;margin-top:16px;padding-top:12px;border-top:1px solid rgba(127,127,127,0.2);'
			}, [
				E('div', {}, [
					state.step > 0
						? E('button', {
							'type': 'button',
							'class': 'btn',
							'click': function() {
								state.error_msg = '';
								state.step -= 1;
								redraw();
							}
						}, _('← Back'))
						: ''
				]),
				E('div', {}, [
					state.step < 4
						? E('button', {
							'type': 'button',
							'class': 'btn cbi-button-action',
							'click': function() {
								if (!validateStep(state.step)) {
									redraw();
									return;
								}
								state.step += 1;
								redraw();
							}
						}, state.step === 0 ? _('Start Wizard →') : _('Next →'))
						: E('a', {
							'class': 'btn',
							'href': L.url('admin/vpn/opengnb/status')
						}, _('View Runtime Status →'))
				])
			]);

			dom.content(rootEl, [
				E('h2', {}, _('OpenGNB Mesh Configuration Wizard')),
				E('div', { 'class': 'cbi-map-descr' },
					_('Interactive multi-node keypair, route, NAT traversal, and deployment guide generator.')),
				E('div', { 'class': 'cbi-section', 'style': 'padding: 16px 20px;' }, [
					stepBar,
					state.error_msg
						? E('div', { 'class': 'alert-message danger' }, state.error_msg)
						: '',
					state.success_msg
						? E('div', { 'class': 'alert-message info' }, state.success_msg)
						: '',
					body,
					navButtons
				])
			]);
		}

		redraw();
		return rootEl;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
