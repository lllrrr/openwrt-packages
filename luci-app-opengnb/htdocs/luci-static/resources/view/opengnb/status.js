'use strict';
'require view';
'require dom';
'require poll';
'require rpc';

const callGetStatus = rpc.declare({
	object: 'luci.opengnb',
	method: 'get_status',
	expect: {}
});

function formatLatency(usec4, usec6) {
	const parts = [];
	if (usec4 > 0)
		parts.push('IPv4: ' + (usec4 / 1000).toFixed(2) + ' ms');
	if (usec6 > 0)
		parts.push('IPv6: ' + (usec6 / 1000).toFixed(2) + ' ms');
	return parts.length ? parts.join(' / ') : '—';
}

function renderConnBadge(node) {
	if (node.conn_state === 'local') {
		return E('span', {
			'style': 'display:inline-block;padding:2px 8px;border-radius:10px;background:#1565c0;color:#fff;font-size:12px;font-weight:bold;'
		}, _('Local Node'));
	}
	if (node.conn_state === 'direct') {
		return E('span', {
			'style': 'display:inline-block;padding:2px 8px;border-radius:10px;background:#2e7d32;color:#fff;font-size:12px;font-weight:bold;'
		}, _('Direct P2P'));
	}
	return E('span', {
		'style': 'display:inline-block;padding:2px 8px;border-radius:10px;background:#ef6c00;color:#fff;font-size:12px;font-weight:bold;'
	}, _('Indirect / Probing'));
}

function renderStatusContent(status) {
	if (!status || !status.installed) {
		return E('div', { 'class': 'alert-message warning' },
			_('OpenGNB binary (/usr/sbin/gnb) was not found on this system.'));
	}

	const instances = status.instances || [];
	if (!instances.length) {
		return E('div', { 'class': 'cbi-section', 'style': 'padding: 16px;' }, [
			E('p', {}, _('No OpenGNB instances are configured yet.')),
			E('a', {
				'class': 'btn cbi-button-positive',
				'href': L.url('admin/vpn/opengnb/wizard')
			}, _('Launch Mesh Wizard'))
		]);
	}

	return E('div', {}, instances.map(function(inst) {
		const runBadge = inst.running
			? E('span', {
				'style': 'display:inline-block;padding:2px 10px;border-radius:10px;background:#2e7d32;color:#fff;font-size:12px;font-weight:bold;'
			}, inst.pid ? _('Running (PID %d)').format(inst.pid) : _('Running'))
			: E('span', {
				'style': 'display:inline-block;padding:2px 10px;border-radius:10px;background:#757575;color:#fff;font-size:12px;font-weight:bold;'
			}, inst.enabled ? _('Stopped') : _('Disabled'));

		const ctl = inst.ctl;
		const nodes = (ctl && ctl.nodes) ? ctl.nodes : [];

		let peerTable;
		if (nodes.length > 0) {
			peerTable = E('table', { 'class': 'table cbi-section-table' }, [
				E('tr', { 'class': 'tr table-titles' }, [
					E('th', { 'class': 'th' }, _('Node ID')),
					E('th', { 'class': 'th' }, _('Link State')),
					E('th', { 'class': 'th' }, _('Virtual IP')),
					E('th', { 'class': 'th' }, _('WAN Endpoint')),
					E('th', { 'class': 'th' }, _('Ping Latency')),
					E('th', { 'class': 'th' }, _('Traffic (RX / TX)')),
					E('th', { 'class': 'th' }, _('Last Probe')),
					E('th', { 'class': 'th' }, _('Public Key'))
				])
			].concat(nodes.map(function(n) {
				const wanList = [];
				if (n.wan_ipv4 && n.wan_ipv4 !== '0.0.0.0:0')
					wanList.push(n.wan_ipv4);
				if (n.wan_ipv6 && n.wan_ipv6 !== '[::]:0')
					wanList.push(n.wan_ipv6);

				const pubShort = n.public_key
					? (n.public_key.slice(0, 12) + '…' + n.public_key.slice(-8))
					: '—';

				return E('tr', { 'class': 'tr' }, [
					E('td', { 'class': 'td' }, E('strong', {}, n.nodeid)),
					E('td', { 'class': 'td' }, renderConnBadge(n)),
					E('td', { 'class': 'td', 'style': 'font-family: monospace;' }, n.tun_ipv4 || '—'),
					E('td', { 'class': 'td', 'style': 'font-family: monospace; font-size: 12px;' },
						wanList.length ? wanList.join(' | ') : '—'),
					E('td', { 'class': 'td' }, formatLatency(n.latency4_usec, n.latency6_usec)),
					E('td', { 'class': 'td', 'style': 'font-size: 12px;' },
						(n.in_human || '0 B') + ' / ' + (n.out_human || '0 B')),
					E('td', { 'class': 'td', 'style': 'font-size: 12px;' }, n.ping_ts || '—'),
					E('td', {
						'class': 'td',
						'style': 'font-family: monospace; font-size: 12px;',
						'title': n.public_key || ''
					}, pubShort)
				]);
			})));
		}
		else if (inst.ctl_error) {
			peerTable = E('div', { 'class': 'alert-message warning', 'style': 'margin: 12px;' },
				_('gnb_ctl error: %s').format(inst.ctl_error));
		}
		else {
			peerTable = E('p', { 'style': 'padding: 8px 16px; color: #777;' },
				inst.running
					? _('Control block (%s) is not yet available or instance is running in pure Index mode.').format(inst.map_file || '')
					: _('Start this instance to inspect real-time peer status and NAT traversal metrics.'));
		}

		const rawDetails = (ctl && ctl.raw_sanitized)
			? E('details', { 'style': 'padding: 8px 16px 14px;' }, [
				E('summary', { 'style': 'cursor: pointer; font-weight: bold;' },
					_('Raw gnb_ctl Diagnostic Output (Session Keys Redacted)')),
				E('pre', {
					'style': 'margin-top: 8px; max-height: 320px; overflow: auto; font-size: 12px; padding: 10px; background: rgba(127,127,127,0.1); border-radius: 4px;'
				}, ctl.raw_sanitized)
			])
			: '';

		return E('div', { 'class': 'cbi-section' }, [
			E('h3', { 'style': 'display:flex;align-items:center;justify-content:space-between;padding-right:16px;' }, [
				E('span', {}, _('Instance: %s (%s mode)').format(inst.name, inst.mode)),
				runBadge
			]),
			E('div', {
				'style': 'padding: 4px 16px 12px; display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 8px; font-size: 13px;'
			}, [
				E('div', {}, [E('strong', {}, _('Local Node ID: ')), inst.nodeid || (ctl && ctl.local_nodeid) || '—']),
				E('div', {}, [
					E('strong', {}, _('TUN Device: ')),
					inst.ifname
						? (inst.ifname + (inst.if_up ? ' (UP)' : ' (DOWN)'))
						: '—'
				]),
				E('div', {}, [
					E('strong', {}, _('Observed WAN Ports: ')),
					ctl ? ('IPv4:' + ctl.wan4_port + ' / IPv6:' + ctl.wan6_port) : '—'
				]),
				E('div', {}, [
					E('strong', {}, _('Control Map: ')),
					E('code', { 'style': 'font-size: 12px;' }, inst.map_file || '—')
				])
			]),
			peerTable,
			rawDetails
		]);
	}));
}

return view.extend({
	load: function() {
		return callGetStatus();
	},

	render: function(initialStatus) {
		const container = E('div', {}, [renderStatusContent(initialStatus)]);

		poll.add(function() {
			return callGetStatus().then(function(fresh) {
				dom.content(container, renderStatusContent(fresh));
			});
		}, 5);

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, _('OpenGNB Runtime Status')),
			E('div', { 'class': 'cbi-map-descr' },
				_('Live peer connectivity, NAT hole-punching state, and tunnel traffic inspected via gnb_ctl shared memory (refreshes every 5 seconds).')),
			container
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
