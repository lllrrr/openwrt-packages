'use strict';
'require baseclass';
'require rpc';
'require ui';

// Copyright (C) 2026 COFFEELB
// SPDX-License-Identifier: GPL-3.0-only
// Shared RPC wrappers, validators, ovpnfast1:/ovpnfast-ret1: codec, and inline .ovpn parser

function decl(method, params) {
	return rpc.declare(params ? { object: 'ovpnfast', method: method, params: params } : { object: 'ovpnfast', method: method });
}

var callGetOverview = decl('get_overview');
var callInitServer = decl('init_server', ['iface', 'proto', 'port', 'tunnel_cidr', 'endpoint_host', 'lan_subnets', 'auto_snat', 'client_to_client', 'keepalive_interval', 'keepalive_timeout', 'dns_servers', 'regenerate_pki']);
var callSetServiceState = decl('set_service_state', ['enabled']);
var callAddPeer = decl('add_peer', ['name', 'type', 'tunnel_ip', 'lan_subnets', 'full_tunnel']);
var callUpdatePeer = decl('update_peer', ['id', 'name', 'lan_subnets', 'full_tunnel']);
var callSetPeerEnabled = decl('set_peer_enabled', ['id', 'enabled']);
var callDeletePeer = decl('delete_peer', ['id', 'revoke']);
var callExportPeer = decl('export_peer', ['id']);
var callWipePeerKey = decl('wipe_peer_key', ['id']);
var callRegenPeerKey = decl('regen_peer_key', ['id']);
var callImportClient = decl('import_client', ['iface', 'name', 'peer_id', 'proto', 'endpoint_host', 'endpoint_port', 'tunnel_ip', 'route_cidrs', 'full_tunnel', 'dns_servers', 'ca_pem', 'cert_pem', 'key_pem', 'tlscrypt_pem']);
var callApplyReturnCode = decl('apply_return_code', ['peer_id', 'lan_subnets']);
var callRepairFirewall = decl('repair_firewall');
var callFixDropbearDirect = decl('fix_dropbear_direct');
var callRemoveConfig = decl('remove_config', ['role']);
var callGetLogs = decl('get_logs');
var callSetLogSettings = decl('set_log_settings', ['max_lines', 'monitor_enabled']);
var callClearLogs = decl('clear_logs');

function utf8ToBase64Url(str) {
	var bytes = new TextEncoder().encode(str);
	var bin = '';
	for (var i = 0; i < bytes.length; i++)
		bin += String.fromCharCode(bytes[i]);
	return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToUtf8(b64u) {
	var b64 = b64u.replace(/-/g, '+').replace(/_/g, '/');
	while (b64.length % 4 !== 0)
		b64 += '=';
	var bin = atob(b64);
	var bytes = new Uint8Array(bin.length);
	for (var i = 0; i < bin.length; i++)
		bytes[i] = bin.charCodeAt(i);
	return new TextDecoder().decode(bytes);
}

function encodeCode(prefix, obj) {
	return prefix + ':' + utf8ToBase64Url(JSON.stringify(obj));
}

function decodeCode(prefix, text) {
	var clean = (text || '').trim().replace(/\s+/g, '');
	if (clean.indexOf(prefix + ':') !== 0)
		return null;
	try {
		return JSON.parse(base64UrlToUtf8(clean.slice(prefix.length + 1)));
	} catch (e) {
		throw new Error(_('Invalid or corrupted pairing code'));
	}
}

function maskToPrefix(mask) {
	var parts = (mask || '').split('.');
	if (parts.length !== 4)
		return -1;
	var bits = 0;
	var seenZero = false;
	for (var i = 0; i < 4; i++) {
		if (!/^\d+$/.test(parts[i]))
			return -1;
		var n = parseInt(parts[i], 10);
		if (n < 0 || n > 255)
			return -1;
		for (var b = 7; b >= 0; b--) {
			if ((n >> b) & 1) {
				if (seenZero) return -1;
				bits++;
			} else {
				seenZero = true;
			}
		}
	}
	return bits;
}

function extractInlineBlock(text, tag) {
	var re = new RegExp('<' + tag + '>\\s*([\\s\\S]*?)\\s*</' + tag + '>', 'i');
	var m = (text || '').match(re);
	return m ? m[1].trim() : '';
}

function parseOvpnConfig(text) {
	var caPem = extractInlineBlock(text, 'ca');
	var certPem = extractInlineBlock(text, 'cert');
	var keyPem = extractInlineBlock(text, 'key');
	var tlscryptPem = extractInlineBlock(text, 'tls-crypt');

	if (!caPem || !certPem || !keyPem || !tlscryptPem)
		throw new Error(_('Missing inline PEM blocks (<ca>, <cert>, <key>, or <tls-crypt>) in .ovpn file'));

	var proto = 'tcp';
	var epHost = '';
	var epPort = 1194;
	var fullTunnel = 0;
	var routes = [];
	var dnsServers = [];
	var peerId = '';
	var name = '';
	var tunnelIp = '';
	var iface = 'ovpn0';

	var lines = (text || '').replace(/<[^>]+>[\s\S]*?<\/[^>]+>/g, '').split(/\r?\n/);
	for (var i = 0; i < lines.length; i++) {
		var raw = lines[i].trim();
		if (!raw) continue;
		if (raw.indexOf('# ovpnfast-meta ') === 0) {
			var meta = raw.slice(16);
			var mp = meta.match(/\bpeer_id=([^\s]+)/);
			if (mp) peerId = mp[1];
			var mt = meta.match(/\btunnel_ip=([^\s]+)/);
			if (mt) tunnelIp = mt[1];
			var mi = meta.match(/\biface=([^\s]+)/);
			if (mi) iface = mi[1];
			var mn = meta.match(/\bname=(.+)$/);
			if (mn) name = mn[1].trim();
			continue;
		}
		if (raw.charAt(0) === '#' || raw.charAt(0) === ';')
			continue;

		var parts = raw.split(/\s+/);
		var cmd = parts[0].toLowerCase();
		if (cmd === 'proto' && parts[1]) {
			var pv = parts[1].toLowerCase();
			proto = pv.indexOf('udp') === 0 ? 'udp' : 'tcp';
		} else if (cmd === 'remote' && parts[1]) {
			epHost = parts[1];
			epPort = parts[2] ? parseInt(parts[2], 10) : 1194;
			if (parts[3])
				proto = parts[3].toLowerCase().indexOf('udp') === 0 ? 'udp' : 'tcp';
		} else if (cmd === 'route' && parts[1]) {
			var pfx = parts[2] ? maskToPrefix(parts[2]) : 32;
			if (pfx >= 0 && isValidIPv4(parts[1]))
				routes.push(parts[1] + '/' + pfx);
		} else if (cmd === 'redirect-gateway') {
			fullTunnel = 1;
		} else if (cmd === 'dhcp-option' && parts[1] && parts[1].toUpperCase() === 'DNS' && parts[2] && isValidIPv4(parts[2])) {
			dnsServers.push(parts[2]);
		}
	}

	if (!epHost || !epPort || epPort < 1 || epPort > 65535)
		throw new Error(_('Could not parse valid remote host/port from .ovpn config'));

	return {
		v: 1,
		iface: iface,
		name: name,
		peer_id: peerId,
		proto: proto,
		endpoint_host: epHost,
		endpoint_port: epPort,
		tunnel_ip: tunnelIp,
		route_cidrs: routes,
		full_tunnel: fullTunnel,
		dns_servers: dnsServers,
		ca_pem: caPem,
		cert_pem: certPem,
		key_pem: keyPem,
		tlscrypt_pem: tlscryptPem
	};
}

function parseImportText(text, fallbackIface) {
	var trimmed = (text || '').trim();
	if (!trimmed)
		throw new Error(_('Please paste an ovpnfast1: pairing code or OpenVPN .ovpn profile'));

	var decoded = decodeCode('ovpnfast1', trimmed);
	var parsed;
	if (decoded) {
		if (decoded.ovpn) {
			parsed = parseOvpnConfig(decoded.ovpn);
			parsed.name = decoded.name || parsed.name;
			parsed.peer_id = decoded.peer_id || parsed.peer_id;
			parsed.tunnel_ip = decoded.tunnel_ip || parsed.tunnel_ip;
			parsed.iface = decoded.iface || parsed.iface;
		} else {
			throw new Error(_('Pairing code does not contain an inline .ovpn profile'));
		}
	} else {
		parsed = parseOvpnConfig(trimmed);
	}

	if (fallbackIface)
		parsed.iface = fallbackIface;
	return parsed;
}

function isValidIPv4(ip) {
	var parts = (ip || '').split('.');
	if (parts.length !== 4)
		return false;
	for (var i = 0; i < 4; i++) {
		if (!/^\d+$/.test(parts[i]))
			return false;
		var n = parseInt(parts[i], 10);
		if (n < 0 || n > 255)
			return false;
	}
	return true;
}

function isPrivateIPv4(ip) {
	if (!isValidIPv4(ip))
		return false;
	var p = ip.split('.').map(Number);
	if (p[0] === 10) return true;
	if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return true;
	if (p[0] === 192 && p[1] === 168) return true;
	if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return true;
	return false;
}

function splitList(raw) {
	return (raw || '').split(/[\s,;]+/).map(function(s) { return s.trim(); }).filter(Boolean);
}

function formatBytes(bytes) {
	var n = Number(bytes || 0);
	if (n < 1024) return n + ' B';
	if (n < 1048576) return (n / 1024).toFixed(1) + ' KiB';
	if (n < 1073741824) return (n / 1048576).toFixed(2) + ' MiB';
	return (n / 1073741824).toFixed(2) + ' GiB';
}

function formatConnected(epoch) {
	var ts = Number(epoch || 0);
	if (!ts)
		return _('Offline');
	var diff = Math.max(0, Math.floor(Date.now() / 1000) - ts);
	if (diff < 60) return _('Up %ds').format(diff);
	if (diff < 3600) return _('Up %dm %ds').format(Math.floor(diff / 60), diff % 60);
	if (diff < 86400) return _('Up %dh %dm').format(Math.floor(diff / 3600), Math.floor((diff % 3600) / 60));
	return _('Up %dd').format(Math.floor(diff / 86400));
}

function copyText(text) {
	if (navigator.clipboard && navigator.clipboard.writeText) {
		return navigator.clipboard.writeText(text).then(function() {
			ui.addNotification(null, E('p', _('Copied to clipboard')), 'info');
		}).catch(function() {
			fallbackCopy(text);
		});
	}
	fallbackCopy(text);
	return Promise.resolve();
}

function fallbackCopy(text) {
	var ta = document.createElement('textarea');
	ta.value = text;
	ta.style.position = 'fixed';
	ta.style.left = '-9999px';
	document.body.appendChild(ta);
	ta.select();
	try {
		document.execCommand('copy');
		ui.addNotification(null, E('p', _('Copied to clipboard')), 'info');
	} catch (e) {
		ui.addNotification(null, E('p', _('Copy failed, please select and copy manually')), 'warning');
	}
	document.body.removeChild(ta);
}

function downloadFile(filename, content) {
	var blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
	var url = URL.createObjectURL(blob);
	var a = document.createElement('a');
	a.href = url;
	a.download = filename;
	document.body.appendChild(a);
	a.click();
	document.body.removeChild(a);
	setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
}

function safeFilename(name) {
	var s = (name || 'ovpnfast').replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
	return s || 'ovpnfast';
}

function ensureStylesheet() {
	var href = L.resource('ovpnfast/style.css') + '?v=1.0.1-r3';
	var existing = document.getElementById('ovpnfast-style');
	if (existing) {
		if (existing.getAttribute('href') !== href)
			existing.setAttribute('href', href);
		return;
	}
	var link = document.createElement('link');
	link.id = 'ovpnfast-style';
	link.rel = 'stylesheet';
	link.href = href;
	document.head.appendChild(link);
}

function makePageHead(title, descr) {
	return E('div', { 'class': 'ovpnfast-page-head' }, [
		E('h2', { 'class': 'ovpnfast-page-title' }, title),
		descr ? E('p', { 'class': 'ovpnfast-page-descr' }, descr) : ''
	]);
}

function makeCard(title, bodyNodes, opts) {
	opts = opts || {};
	var headLeft = E('div', { 'class': 'ovpnfast-card-head-left' }, [
		E('h3', { 'class': 'ovpnfast-card-title' }, title),
		opts.badge || ''
	]);
	var cardAttrs = { 'class': 'ovpnfast-card' };
	if (opts.style) cardAttrs.style = opts.style;
	var children = [ E('div', { 'class': 'ovpnfast-card-head' }, [ headLeft, opts.right || '' ]) ].concat(bodyNodes);
	if (opts.foot)
		children.push(E('div', { 'class': 'ovpnfast-card-foot', 'style': opts.footStyle || null }, opts.foot));
	return E('div', cardAttrs, children);
}

function makeToggle(checked, ariaLabel, onClick) {
	return E('button', {
		'type': 'button',
		'class': 'ovpnfast-toggle',
		'role': 'switch',
		'aria-checked': checked ? 'true' : 'false',
		'aria-label': ariaLabel,
		'click': onClick
	}, E('span', { 'class': 'ovpnfast-toggle-thumb' }));
}

function makePeerToggle(peer, onBusy, onReload) {
	var enabled = peer.enabled !== false;
	return makeToggle(enabled, _('Allow access for %s').format(peer.name), function() {
		var btn = this;
		var next = enabled ? 0 : 1;
		btn.disabled = true;
		if (onBusy) onBusy(true);
		callSetPeerEnabled(peer.id, next).then(function(res) {
			if (onBusy) onBusy(false);
			btn.disabled = false;
			if (res && res.ok) {
				ui.addNotification(null, E('p', next
					? _('Allowed peer "%s" (CCD & routes restored)').format(peer.name)
					: _('Blocked peer "%s" (session dropped, certificate preserved)').format(peer.name)
				), 'info');
				onReload();
			} else {
				ui.addNotification(null, E('p', (res && res.error) || _('Operation failed')), 'error');
			}
		}).catch(function(err) {
			if (onBusy) onBusy(false);
			btn.disabled = false;
			ui.addNotification(null, E('p', err.message || String(err)), 'error');
		});
	});
}

function makePeerStatusBadge(enabled, serviceRunning, lp) {
	if (!enabled)
		return E('span', { 'class': 'ovpnfast-badge ovpnfast-badge-err' }, _('Blocked'));
	if (!serviceRunning)
		return E('span', { 'class': 'ovpnfast-badge ovpnfast-badge-warn' }, _('Service Stopped'));
	if (lp && (Number(lp.connected_since || 0) > 0 || lp.endpoint))
		return E('span', { 'class': 'ovpnfast-badge ovpnfast-badge-ok' }, formatConnected(lp.connected_since));
	return E('span', { 'class': 'ovpnfast-badge ovpnfast-badge-warn' }, _('Offline'));
}

function confirmModal(title, message, confirmLabel, onConfirm, warnText) {
	var body = [ E('p', message) ];
	if (warnText)
		body.push(E('div', { 'class': 'ovpnfast-warn-box' }, warnText));
	body.push(E('div', { 'class': 'ovpnfast-actions', 'style': 'justify-content:flex-end;margin-top:12px;' }, [
		E('button', { 'type': 'button', 'class': 'ovpnfast-btn-secondary', 'click': ui.hideModal }, _('Cancel')),
		E('button', {
			'type': 'button',
			'class': 'ovpnfast-btn-danger',
			'click': function() { ui.hideModal(); onConfirm(); }
		}, confirmLabel)
	]));
	ui.showModal(title, body);
}

function makeKpi(label, val, sub, valStyle, subStyle) {
	return E('div', { 'class': 'ovpnfast-kpi' }, [
		E('div', { 'class': 'ovpnfast-kpi-label' }, label),
		E('div', { 'class': 'ovpnfast-kpi-value', 'style': valStyle || null, 'title': val }, val),
		E('div', { 'class': 'ovpnfast-kpi-sub', 'style': subStyle || null }, sub)
	]);
}

return baseclass.extend({
	getOverview: callGetOverview,
	initServer: callInitServer,
	setServiceState: callSetServiceState,
	addPeer: callAddPeer,
	updatePeer: callUpdatePeer,
	deletePeer: callDeletePeer,
	exportPeer: callExportPeer,
	wipePeerKey: callWipePeerKey,
	regenPeerKey: callRegenPeerKey,
	importClient: callImportClient,
	applyReturnCode: callApplyReturnCode,
	repairFirewall: callRepairFirewall,
	fixDropbearDirect: callFixDropbearDirect,
	removeConfig: callRemoveConfig,
	getLogs: callGetLogs,
	setLogSettings: callSetLogSettings,
	clearLogs: callClearLogs,

	encodePairingCode: function(payload) { return encodeCode('ovpnfast1', payload); },
	encodeReturnCode: function(payload) { return encodeCode('ovpnfast-ret1', payload); },
	decodeReturnCode: function(text) {
		var d = decodeCode('ovpnfast-ret1', text);
		if (!d || !d.peer_id || !Array.isArray(d.lan_subnets))
			throw new Error(_('Invalid return code (expected ovpnfast-ret1:...)'));
		return d;
	},
	parseImportText: parseImportText,
	isValidIPv4: isValidIPv4,
	isPrivateIPv4: isPrivateIPv4,
	splitList: splitList,
	formatBytes: formatBytes,
	copyText: copyText,
	downloadFile: downloadFile,
	safeFilename: safeFilename,
	ensureStylesheet: ensureStylesheet,

	makePageHead: makePageHead,
	makeCard: makeCard,
	makeKpi: makeKpi,
	makeToggle: makeToggle,
	makePeerToggle: makePeerToggle,
	makePeerStatusBadge: makePeerStatusBadge,
	confirmModal: confirmModal
});
