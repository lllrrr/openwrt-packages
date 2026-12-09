'use strict';
'require view';
'require dom';
'require form';
'require rpc';
'require uci';
'require ui';
'require tools.widgets as widgets';

const callGetStatus = rpc.declare({
	object: 'luci.opengnb',
	method: 'get_status',
	expect: {}
});

const callServiceAction = rpc.declare({
	object: 'luci.opengnb',
	method: 'service_action',
	params: ['action'],
	expect: {}
});

const callGetInstanceFiles = rpc.declare({
	object: 'luci.opengnb',
	method: 'get_instance_files',
	params: ['instance'],
	expect: {}
});

const callSaveInstanceFiles = rpc.declare({
	object: 'luci.opengnb',
	method: 'save_instance_files',
	params: ['instance', 'node_conf', 'route_conf', 'address_conf', 'generate_key', 'nodeid'],
	expect: {}
});

function openFilesModal(sectionId) {
	return callGetInstanceFiles(sectionId).then(function(res) {
		if (!res || res.error) {
			ui.addNotification(null, E('p', res ? res.error : _('Failed to load configuration files.')), 'danger');
			return;
		}

		const nodeIdInput = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'style': 'max-width: 140px;',
			'placeholder': '1002',
			'value': res.nodeid || ''
		});

		const pubKeyBox = E('code', {
			'style': 'display: block; word-break: break-all; padding: 6px 8px; background: rgba(127,127,127,0.12); border-radius: 4px; font-size: 12px;'
		}, res.public_key || _('Not generated yet'));

		const genKeyCheck = E('input', {
			'type': 'checkbox',
			'id': 'opengnb_gen_key_' + sectionId
		});

		const nodeConfArea = E('textarea', {
			'class': 'cbi-input-textarea',
			'rows': 8,
			'style': 'width: 100%; font-family: monospace; font-size: 12px;',
			'placeholder': 'nodeid 1002\nlisten 9001\npasscode 0x1001\nmtu 1400\nmulti-socket on\ncrypto xor'
		}, res.node_conf || '');

		const routeConfArea = E('textarea', {
			'class': 'cbi-input-textarea',
			'rows': 5,
			'style': 'width: 100%; font-family: monospace; font-size: 12px;',
			'placeholder': '1001|10.0.8.1|255.255.255.0\n1002|10.0.8.2|255.255.255.0'
		}, res.route_conf || '');

		const addrConfArea = E('textarea', {
			'class': 'cbi-input-textarea',
			'rows': 5,
			'style': 'width: 100%; font-family: monospace; font-size: 12px;',
			'placeholder': 'i|1001|203.0.113.10|9001'
		}, res.address_conf || '');

		const peerItems = (res.peers && res.peers.length)
			? res.peers.map(function(p) {
				return E('div', { 'style': 'font-family: monospace; font-size: 12px; margin-bottom: 2px;' },
					p.nodeid + ': ' + p.public_key);
			})
			: [E('em', {}, _('No peer public keys installed in ed25519/'))];

		ui.showModal(_('Configuration Files — %s').format(sectionId), [
			E('p', { 'style': 'margin-top: 0;' },
				_('Directory: %s').format(res.conf_dir)),

			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Local Node ID')),
				E('div', { 'class': 'cbi-value-field' }, [
					nodeIdInput,
					E('label', { 'style': 'margin-left: 12px;' }, [
						genKeyCheck,
						' ',
						res.has_private_key
							? _('Regenerate Ed25519 keypair on save')
							: _('Generate new Ed25519 keypair on save')
					])
				])
			]),

			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Local Public Key')),
				E('div', { 'class': 'cbi-value-field' }, [pubKeyBox])
			]),

			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Peer Public Keys')),
				E('div', { 'class': 'cbi-value-field' }, peerItems)
			]),

			E('div', { 'style': 'margin-top: 10px;' }, [
				E('strong', {}, 'node.conf'),
				nodeConfArea
			]),

			E('div', { 'style': 'margin-top: 10px;' }, [
				E('strong', {}, 'route.conf'),
				routeConfArea
			]),

			E('div', { 'style': 'margin-top: 10px;' }, [
				E('strong', {}, 'address.conf'),
				addrConfArea
			]),

			E('div', { 'class': 'right', 'style': 'margin-top: 14px;' }, [
				E('button', {
					'class': 'btn',
					'click': ui.hideModal
				}, _('Cancel')),
				' ',
				E('button', {
					'class': 'btn cbi-button-save',
					'click': ui.createHandlerFn(this, function() {
						return callSaveInstanceFiles(
							sectionId,
							nodeConfArea.value,
							routeConfArea.value,
							addrConfArea.value,
							genKeyCheck.checked,
							nodeIdInput.value.trim()
						).then(function(saveRes) {
							if (!saveRes || saveRes.error) {
								ui.addNotification(null, E('p', saveRes ? saveRes.error : _('Save failed.')), 'danger');
								return;
							}
							ui.hideModal();
							ui.addNotification(null, E('p', _('Configuration files saved to %s.').format(saveRes.conf_dir)), 'info');
						});
					})
				}, _('Save Files'))
			])
		]);
	});
}

return view.extend({
	load: function() {
		return Promise.all([
			uci.load('opengnb'),
			callGetStatus()
		]);
	},

	render: function(data) {
		const statusData = data[1] || {};
		const instances = statusData.instances || [];
		const runningCount = instances.filter(function(i) { return i.running; }).length;

		let m, s, o;

		m = new form.Map('opengnb', _('OpenGNB Virtual Network'),
			_('OpenGNB is a P2P decentralized virtual network with NAT hole-punching capability. Manage UCI instances below or use the Mesh Wizard to plan and deploy multi-node configurations.'));

		const toolbarSection = m.section(form.NamedSection, '__toolbar');
		toolbarSection.render = function() {
			const badgeStyle = runningCount > 0
				? 'display:inline-block;padding:3px 10px;border-radius:12px;background:#2e7d32;color:#fff;font-weight:bold;font-size:12px;'
				: 'display:inline-block;padding:3px 10px;border-radius:12px;background:#757575;color:#fff;font-weight:bold;font-size:12px;';

			const runAction = function(act) {
				return callServiceAction(act).then(function(res) {
					if (res && res.error)
						ui.addNotification(null, E('p', res.error), 'danger');
					window.location.reload();
				});
			};

			return E('div', {
				'class': 'cbi-section',
				'style': 'padding: 12px 16px; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px;'
			}, [
				E('div', { 'style': 'display: flex; align-items: center; gap: 10px;' }, [
					E('strong', {}, _('Service Status:')),
					E('span', { 'style': badgeStyle },
						runningCount > 0
							? _('Running (%d active)').format(runningCount)
							: _('Stopped'))
				]),
				E('div', { 'style': 'display: flex; flex-wrap: wrap; gap: 6px;' }, [
					E('button', {
						'type': 'button',
						'class': 'btn cbi-button-apply',
						'click': ui.createHandlerFn(this, runAction, 'start')
					}, _('Start')),
					E('button', {
						'type': 'button',
						'class': 'btn cbi-button-action',
						'click': ui.createHandlerFn(this, runAction, 'restart')
					}, _('Restart')),
					E('button', {
						'type': 'button',
						'class': 'btn',
						'click': ui.createHandlerFn(this, runAction, 'stop')
					}, _('Stop')),
					E('a', {
						'class': 'btn cbi-button-positive',
						'href': L.url('admin/vpn/opengnb/wizard')
					}, _('Open Mesh Wizard'))
				])
			]);
		};

		s = m.section(form.TypedSection, 'instance', _('OpenGNB Instances'));
		s.addremove = true;
		s.anonymous = false;
		s.addbtntitle = _('Add Instance');

		s.tab('general', _('General Settings'));
		s.tab('network', _('Network & Tunnel'));
		s.tab('logging', _('Logging & Advanced'));

		o = s.taboption('general', form.Flag, 'enabled', _('Enable'));
		o.rmempty = false;
		o.default = '0';

		o = s.taboption('general', form.ListValue, 'mode', _('Operation Mode'));
		o.value('full', _('Full (Configuration Directory + Ed25519 Keys)'));
		o.value('lite', _('Lite (Quick PSK Mode via UCI)'));
		o.value('index', _('Public Index Service (-P)'));
		o.default = 'full';

		o = s.taboption('general', form.Value, 'conf_dir', _('Configuration Directory'),
			_('Directory containing node.conf, route.conf, address.conf, security/, and ed25519/.'));
		o.depends('mode', 'full');
		o.placeholder = '/etc/opengnb/main';
		o.validate = function(sectionId, value) {
			if (!value)
				return true;
			if (!/^\/etc\/opengnb\/[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(value) || value.indexOf('..') !== -1)
				return _('Path must reside inside /etc/opengnb/ without ".." segments.');
			return true;
		};

		o = s.taboption('general', form.Button, '_edit_files', _('Directory Files & Keys'),
			_('Inspect or edit node.conf, route.conf, address.conf, and Ed25519 keys for this instance.'));
		o.depends('mode', 'full');
		o.inputtitle = _('Edit Config Files...');
		o.inputstyle = 'action';
		o.onclick = function(ev, sectionId) {
			return openFilesModal(sectionId);
		};

		o = s.taboption('general', form.Value, 'nodeid', _('Local Node ID'));
		o.depends('mode', 'lite');
		o.datatype = 'uinteger';
		o.placeholder = '1001';

		o = s.taboption('general', form.Value, 'passcode', _('Passcode'),
			_('Shared passcode for Lite mode peers (e.g. 00000000 or 0x1001).'));
		o.depends('mode', 'lite');
		o.password = true;
		o.placeholder = '00000000';

		o = s.taboption('general', form.DynamicList, 'index_address', _('Index Server Addresses'),
			_('Format: IP/port (e.g. 203.0.113.10/9001).'));
		o.depends('mode', 'lite');
		o.placeholder = '203.0.113.10/9001';

		o = s.taboption('general', form.DynamicList, 'node_address', _('Static Peer Addresses'),
			_('Format: attrib/nodeid/IP/port (e.g. i/0/203.0.113.10/9001).'));
		o.depends('mode', 'lite');
		o.placeholder = 'i/0/203.0.113.10/9001';

		o = s.taboption('general', form.DynamicList, 'node_route', _('Virtual Subnet Routes'),
			_('Format: nodeid/virtual_ip/netmask (e.g. 1001/10.1.0.1/255.255.255.0).'));
		o.depends('mode', 'lite');
		o.placeholder = '1001/10.1.0.1/255.255.255.0';

		o = s.taboption('network', form.Value, 'ifname', _('TUN Interface Name'));
		o.depends('mode', 'full');
		o.depends('mode', 'lite');
		o.placeholder = 'gnb_tun';

		o = s.taboption('network', form.Value, 'listen', _('UDP Listen Port / Address'),
			_('UDP port (e.g. 9001) or address:port override.'));
		o.placeholder = '9001';

		o = s.taboption('network', form.Value, 'mtu', _('TUN MTU'),
			_('Recommended 1280..1450 for UDP tunnel encapsulation.'));
		o.depends('mode', 'full');
		o.depends('mode', 'lite');
		o.datatype = 'range(576,1500)';
		o.placeholder = '1400';

		o = s.taboption('network', form.ListValue, 'crypto', _('Payload Encryption'));
		o.depends('mode', 'full');
		o.depends('mode', 'lite');
		o.value('', _('Default (from node.conf or xor)'));
		o.value('xor', _('XOR (Fast Lightweight)'));
		o.value('arc4', _('ARC4'));
		o.value('none', _('None (Plaintext)'));

		o = s.taboption('network', form.Flag, 'multi_socket', _('Multi-Socket Hole Punching'),
			_('Use multiple concurrent UDP sockets to improve NAT traversal success rate.'));
		o.default = '0';

		o = s.taboption('network', form.Flag, 'ipv4_only', _('IPv4 Only (-4)'));
		o.default = '0';

		o = s.taboption('network', form.Flag, 'ipv6_only', _('IPv6 Only (-6)'));
		o.default = '0';

		o = s.taboption('logging', form.Value, 'ctl_block', _('Control Block Map File (-b)'),
			_('Shared-memory map path inspected by gnb_ctl (recommended under /tmp to avoid flash writes).'));
		o.placeholder = '/tmp/gnb.main.map';

		o = s.taboption('logging', form.Flag, 'quiet', _('Quiet Mode (-q)'),
			_('Keep quiet by default to avoid flooding syslog on resource-constrained routers.'));
		o.default = '1';

		o = s.taboption('logging', form.ListValue, 'console_log_level', _('Console Log Level'));
		o.value('0', _('0 — Off'));
		o.value('1', _('1 — Basic'));
		o.value('2', _('2 — Verbose'));
		o.value('3', _('3 — Debug'));
		o.default = '0';

		o = s.taboption('logging', form.Flag, 'log_stdout', _('Forward stdout to logd'));
		o.default = '0';

		o = s.taboption('logging', form.Flag, 'log_stderr', _('Forward stderr to logd'));
		o.default = '1';

		o = s.taboption('logging', form.DynamicList, 'extra_args', _('Extra CLI Arguments'),
			_('Additional raw command-line arguments appended to gnb.'));
		o.placeholder = '--set-tun';

		return m.render().then(function(node) {
			dom.append(node, E('div', { 'style': 'display:none' }, [widgets ? '' : '']));
			return node;
		});
	}
});
