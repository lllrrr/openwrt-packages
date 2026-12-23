'use strict';
'require baseclass';
'require rpc';
'require ui';

// Copyright (C) 2026 COFFEELB
// SPDX-License-Identifier: GPL-3.0-only
// Shared RPC wrappers, validators, fastwg1:/fastwg-ret1: codec, and .conf parser

function decl(method, params) {
	return rpc.declare(params ? { object: 'fastwg', method: method, params: params } : { object: 'fastwg', method: method });
}

var callGetOverview = decl('get_overview');
var callInitServer = decl('init_server', ['iface', 'port', 'tunnel_cidr', 'endpoint_host', 'mtu', 'lan_subnets', 'auto_snat', 'default_keepalive', 'regenerate_keys']);
var callSetServiceState = decl('set_service_state', ['enabled']);
var callAddPeer = decl('add_peer', ['name', 'type', 'tunnel_ip', 'lan_subnets', 'full_tunnel', 'keepalive']);
var callUpdatePeer = decl('update_peer', ['id', 'name', 'lan_subnets', 'full_tunnel', 'keepalive']);
var callSetPeerEnabled = decl('set_peer_enabled', ['id', 'enabled']);
var callDeletePeer = decl('delete_peer', ['id']);
var callExportPeer = decl('export_peer', ['id']);
var callWipePeerKey = decl('wipe_peer_key', ['id']);
var callRegenPeerKey = decl('regen_peer_key', ['id']);
var callImportClient = decl('import_client', ['iface', 'name', 'client_privkey', 'server_pubkey', 'psk', 'address', 'endpoint_host', 'endpoint_port', 'allowed_ips', 'keepalive', 'mtu']);
var callApplyReturnCode = decl('apply_return_code', ['pubkey', 'lan_subnets']);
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

function parseWireGuardConf(text) {
	var section = '';
	var iface = {};
	var peer = {};
	var peerCount = 0;
	var lines = (text || '').split(/\r?\n/);

	for (var i = 0; i < lines.length; i++) {
		var line = lines[i].replace(/#.*/, '').trim();
		if (!line)
			continue;
		if (line.charAt(0) === '[' && line.charAt(line.length - 1) === ']') {
			section = line.slice(1, -1).trim().toLowerCase();
			if (section === 'peer') {
				if (peerCount > 0)
					peer._done = true;
				peerCount++;
			}
			continue;
		}
		var eq = line.indexOf('=');
		if (eq === -1)
			continue;
		var key = line.slice(0, eq).trim().toLowerCase();
		var val = line.slice(eq + 1).trim();
		if (section === 'interface')
			iface[key] = val;
		else if (section === 'peer' && !peer._done)
			peer[key] = val;
	}

	if (!iface.privatekey || !peer.publickey || !peer.endpoint)
		throw new Error(_('Could not parse WireGuard config: missing PrivateKey, PublicKey, or Endpoint'));

	// Parse Endpoint host:port (supports IPv6 [addr]:port too)
	var ep = peer.endpoint;
	var epHost = '';
	var epPort = 51820;
	if (ep.charAt(0) === '[') {
		var rb = ep.indexOf(']');
		if (rb === -1 || ep.charAt(rb + 1) !== ':')
			throw new Error(_('Invalid Endpoint format'));
		epHost = ep.slice(1, rb);
		epPort = parseInt(ep.slice(rb + 2), 10);
	} else {
		var colon = ep.lastIndexOf(':');
		if (colon === -1)
			throw new Error(_('Invalid Endpoint format (expected host:port)'));
		epHost = ep.slice(0, colon);
		epPort = parseInt(ep.slice(colon + 1), 10);
	}

	var addr = (iface.address || '').split(',').map(function(s) { return s.trim(); }).filter(function(s) {
		return s && s.indexOf(':') === -1;
	})[0] || '';

	var allowed = (peer.allowedips || '').split(',').map(function(s) { return s.trim(); }).filter(function(s) {
		return s && s.indexOf(':') === -1;
	});

	if (!addr)
		throw new Error(_('No IPv4 Address found in [Interface]'));
	if (addr.indexOf('/') === -1)
		addr += '/32';
	if (!allowed.length)
		throw new Error(_('No IPv4 AllowedIPs found in [Peer]'));

	return {
		v: 1,
		iface: 'wg0',
		name: '',
		type: 'router',
		address: addr,
		mtu: iface.mtu ? parseInt(iface.mtu, 10) : 1420,
		client_privkey: iface.privatekey,
		server_pubkey: peer.publickey,
		psk: peer.presharedkey || '',
		endpoint_host: epHost,
		endpoint_port: epPort,
		keepalive: peer.persistentkeepalive ? parseInt(peer.persistentkeepalive, 10) : 25,
		allowed_ips: allowed
	};
}

function parseImportText(text, fallbackIface) {
	var trimmed = (text || '').trim();
	if (!trimmed)
		throw new Error(_('Please paste a fastwg1: pairing code or WireGuard .conf content'));

	var parsed = decodeCode('fastwg1', trimmed);
	if (!parsed)
		parsed = parseWireGuardConf(trimmed);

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

function splitCidrs(raw) {
	return (raw || '').split(/[\s,;]+/).map(function(s) { return s.trim(); }).filter(Boolean);
}

function formatBytes(bytes) {
	var n = Number(bytes || 0);
	if (n < 1024) return n + ' B';
	if (n < 1048576) return (n / 1024).toFixed(1) + ' KiB';
	if (n < 1073741824) return (n / 1048576).toFixed(2) + ' MiB';
	return (n / 1073741824).toFixed(2) + ' GiB';
}

function formatHandshake(epoch) {
	var ts = Number(epoch || 0);
	if (!ts)
		return _('Never');
	var diff = Math.max(0, Math.floor(Date.now() / 1000) - ts);
	if (diff < 60) return _('%ds ago').format(diff);
	if (diff < 3600) return _('%dm %ds ago').format(Math.floor(diff / 60), diff % 60);
	if (diff < 86400) return _('%dh %dm ago').format(Math.floor(diff / 3600), Math.floor((diff % 3600) / 60));
	return _('%dd ago').format(Math.floor(diff / 86400));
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
	var s = (name || 'fastwg').replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
	return s || 'fastwg';
}

function ensureStylesheet() {
	var href = L.resource('fastwg/style.css') + '?v=1.0.1-r10';
	var existing = document.getElementById('fastwg-style');
	if (existing) {
		if (existing.getAttribute('href') !== href)
			existing.setAttribute('href', href);
		return;
	}
	var link = document.createElement('link');
	link.id = 'fastwg-style';
	link.rel = 'stylesheet';
	link.href = href;
	document.head.appendChild(link);
}

function makePageHead(title, descr) {
	return E('div', { 'class': 'fastwg-page-head' }, [
		E('h2', { 'class': 'fastwg-page-title' }, title),
		descr ? E('p', { 'class': 'fastwg-page-descr' }, descr) : ''
	]);
}

function makeCard(title, bodyNodes, opts) {
	opts = opts || {};
	var headLeft = E('div', { 'class': 'fastwg-card-head-left' }, [
		E('h3', { 'class': 'fastwg-card-title' }, title),
		opts.badge || ''
	]);
	var cardAttrs = { 'class': 'fastwg-card' };
	if (opts.style) cardAttrs.style = opts.style;
	var children = [ E('div', { 'class': 'fastwg-card-head' }, [ headLeft, opts.right || '' ]) ].concat(bodyNodes);
	if (opts.foot)
		children.push(E('div', { 'class': 'fastwg-card-foot', 'style': opts.footStyle || null }, opts.foot));
	return E('div', cardAttrs, children);
}

function makeToggle(checked, ariaLabel, onClick) {
	return E('button', {
		'type': 'button',
		'class': 'fastwg-toggle',
		'role': 'switch',
		'aria-checked': checked ? 'true' : 'false',
		'aria-label': ariaLabel,
		'click': onClick
	}, E('span', { 'class': 'fastwg-toggle-thumb' }));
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
					? _('Allowed peer "%s" (routes & SNAT restored)').format(peer.name)
					: _('Blocked peer "%s" (session dropped, keys preserved)').format(peer.name)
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
		return E('span', { 'class': 'fastwg-badge fastwg-badge-err' }, _('Blocked'));
	if (!serviceRunning)
		return E('span', { 'class': 'fastwg-badge fastwg-badge-warn' }, _('Service Stopped'));
	var hs = lp ? Number(lp.latest_handshake || 0) : 0;
	var online = hs > 0 && (Math.floor(Date.now() / 1000) - hs) < 180;
	return E('span', { 'class': 'fastwg-badge ' + (online ? 'fastwg-badge-ok' : 'fastwg-badge-warn') }, formatHandshake(hs));
}

function confirmModal(title, message, confirmLabel, onConfirm, warnText) {
	var body = [ E('p', message) ];
	if (warnText)
		body.push(E('div', { 'class': 'fastwg-warn-box' }, warnText));
	body.push(E('div', { 'class': 'fastwg-actions', 'style': 'justify-content:flex-end;margin-top:12px;' }, [
		E('button', { 'type': 'button', 'class': 'fastwg-btn-secondary', 'click': ui.hideModal }, _('Cancel')),
		E('button', {
			'type': 'button',
			'class': 'fastwg-btn-danger',
			'click': function() { ui.hideModal(); onConfirm(); }
		}, confirmLabel)
	]));
	ui.showModal(title, body);
}

function makeKpi(label, val, sub, valStyle, subStyle) {
	return E('div', { 'class': 'fastwg-kpi' }, [
		E('div', { 'class': 'fastwg-kpi-label' }, label),
		E('div', { 'class': 'fastwg-kpi-value', 'style': valStyle || null, 'title': val }, val),
		E('div', { 'class': 'fastwg-kpi-sub', 'style': subStyle || null }, sub)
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

	encodePairingCode: function(payload) { return encodeCode('fastwg1', payload); },
	encodeReturnCode: function(payload) { return encodeCode('fastwg-ret1', payload); },
	decodeReturnCode: function(text) {
		var d = decodeCode('fastwg-ret1', text);
		if (!d || !d.pubkey || !Array.isArray(d.lan_subnets))
			throw new Error(_('Invalid return code (expected fastwg-ret1:...)'));
		return d;
	},
	parseImportText: parseImportText,
	isValidIPv4: isValidIPv4,
	isPrivateIPv4: isPrivateIPv4,
	splitCidrs: splitCidrs,
	formatBytes: formatBytes,
	formatHandshake: formatHandshake,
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
