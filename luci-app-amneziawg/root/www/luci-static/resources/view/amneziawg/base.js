'use strict';
'require baseclass';
'require fs';
'require rpc';
'require ui';
'require uci';
'require view/amneziawg/theme as theme';

/*
 * Shared helpers for all AmneziaWG pages: process calls, formatting,
 * dialogs, translation of backend result codes and plain-config parsing.
 */

var pluginVersion = 'v1.6.6-1';
var repositoryURL = 'https://github.com/Arthur97172/luci-app-amneziawg';
var CONF_DIR = '/etc/amneziawg/configs';

var callWriteFile = rpc.declare({
	object: 'file',
	method: 'write',
	params: [ 'path', 'data', 'mode' ]
});

var callCommit = rpc.declare({
	object: 'uci',
	method: 'commit',
	params: [ 'config' ]
});

var callRevert = rpc.declare({
	object: 'uci',
	method: 'revert',
	params: [ 'config' ]
});

var callNetReload = rpc.declare({
	object: 'network',
	method: 'reload'
});

var callIfaceDump = rpc.declare({
	object: 'network.interface',
	method: 'dump',
	expect: { 'interface': [] }
});

function sleep(ms) {
	return new Promise(function(resolve) { setTimeout(resolve, ms); });
}

function execRaw(file, args) {
	return fs.exec(file, args || []).catch(function() {
		return { code: 1, stdout: '', stderr: '' };
	});
}

/* Run /usr/sbin/awg-manage and return its stdout. */
function manage(args) {
	return fs.exec('/usr/sbin/awg-manage', args || []).then(function(r) {
		return (r && r.stdout) || '';
	}).catch(function() {
		return 'err:exec';
	});
}

function kv(txt) {
	var o = {};
	(txt || '').split(/\r?\n/).forEach(function(l) {
		var m = l.match(/^([A-Za-z0-9_]+)=(.*)$/);
		if (m)
			o[m[1]] = m[2];
	});
	return o;
}

function bytes(n) {
	n = parseInt(n, 10) || 0;
	if (n < 1024) return n + ' B';
	if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
	if (n < 1073741824) return (n / 1048576).toFixed(1) + ' MB';
	return (n / 1073741824).toFixed(2) + ' GB';
}

var ICONS = {
	power: '<path d="M12 2.5v9"/><path d="M7 5.6a8 8 0 1 0 10 0" stroke-width="3.2"/>',
	refresh: '<path d="M20 11a8 8 0 0 0-14.9-3M4 4v4h4"/><path d="M4 13a8 8 0 0 0 14.9 3M20 20v-4h-4"/>',
	download: '<path d="M12 3v12"/><path d="M7 10l5 5 5-5"/><path d="M4 19h16"/>',
	upload: '<path d="M12 21V9"/><path d="M7 14l5-5 5 5"/><path d="M4 5h16"/>',
	activity: '<path d="M3 12h4l2.5-7 5 14L17 12h4"/>',
	logs: '<path d="M5 6h14M5 12h14M5 18h9"/>',
	dashboard: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
	link: '<path d="M10 14a5 5 0 0 0 7.07 0l2.12-2.12a5 5 0 0 0-7.07-7.07L11 5.93"/><path d="M14 10a5 5 0 0 0-7.07 0L4.81 12.12a5 5 0 0 0 7.07 7.07L13 18.07"/>',
	logo: '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M12 7.5l4.5 2.5v4L12 16.5 7.5 14v-4z"/>',
	package: '<path d="M21 8l-9-5-9 5 9 5 9-5z"/><path d="M3 8v8l9 5 9-5V8"/><path d="M12 13v8"/>',
	server: '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.5M7 16.5h.5"/>',
	check: '<path d="M20 6L9 17l-5-5"/>',
	x: '<path d="M6 6l12 12M18 6L6 18"/>',
	warn: '<path d="M12 3l10 18H2z"/><path d="M12 9v5"/><path d="M12 17.5v.5"/>',
	info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6"/><path d="M12 7.5v.5"/>',
	cpu: '<rect x="7" y="7" width="10" height="10" rx="2"/><path d="M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3"/>',
	memory: '<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M7 10v4M11 10v4M15 10v4M19 10v4M6 18v2M10 18v2M14 18v2M18 18v2"/>',
	external: '<path d="M14 4h6v6"/><path d="M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
	globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3a14 14 0 0 1 0 18a14 14 0 0 1 0-18z"/>'
};

function icon(name) {
	var el = E('span', { 'class': 'awg-ic', 'aria-hidden': 'true' });
	el.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">' +
		(ICONS[name] || ICONS.info) + '</svg>';
	return el;
}

function formatClock(sec) {
	sec = Math.max(0, parseInt(sec, 10) || 0);
	var d = Math.floor(sec / 86400),
	    h = Math.floor((sec % 86400) / 3600),
	    m = Math.floor((sec % 3600) / 60),
	    s = sec % 60;
	if (d > 0)
		return d + 'd ' + h + 'h ' + m + 'm';
	if (h > 0)
		return h + 'h ' + m + 'm ' + s + 's';
	return m + 'm ' + s + 's';
}

function formatRate(kb) {
	kb = Number(kb) || 0;
	if (!kb)
		return '0 B/s';
	if (kb >= 1048576)
		return (kb / 1048576).toFixed(1).replace(/\.0$/, '') + ' GB/s';
	if (kb >= 1024)
		return (kb / 1024).toFixed(2).replace(/\.?0+$/, '') + ' MB/s';
	if (kb >= 1)
		return (kb >= 100 ? kb.toFixed(0) : kb.toFixed(1).replace(/\.0$/, '')) + ' KB/s';
	return Math.round(kb * 1024) + ' B/s';
}

function ago(ts) {
	ts = parseInt(ts, 10) || 0;
	if (!ts)
		return _('Never');
	var d = Math.max(0, Math.floor(Date.now() / 1000) - ts);
	if (d < 60) return _('%d s ago').format(d);
	if (d < 3600) return _('%d min ago').format(Math.floor(d / 60));
	if (d < 86400) return _('%d h ago').format(Math.floor(d / 3600));
	return _('%d d ago').format(Math.floor(d / 86400));
}

var ERROR_MESSAGES = {
	no_tools: 'AmneziaWG tools are not installed.',
	no_runtime: 'amneziawg-go is not installed. Server mode requires it.',
	service_start: 'The service failed to start. Check the system log.',
	service_stop: 'The service failed to stop.',
	invalid_name: 'Name may only contain letters, digits, underscore and dash.',
	exists: 'A device with this name already exists.',
	pool_full: 'The address pool is full.',
	not_found: 'Device not found.',
	bad_mode: 'Invalid routing mode.',
	bad_address: 'Enter a valid IPv4 address.',
	bad_port: 'Listen port must be between 1 and 65535.',
	bad_mtu: 'MTU must be between 576 and 9000.',
	bad_endpoint: 'Enter the public domain, IPv4 or IPv6 address clients use to connect.',
	bad_dns: 'Enter one or more valid DNS addresses.',
	bad_lan_cidr: 'Enter a valid IPv4 CIDR, for example 192.168.10.0/24.',
	bad_obfuscation: 'Obfuscation parameters must be unsigned integers.',
	genkey: 'Failed to generate keys.',
	setconf: 'Failed to apply the server configuration.',
	no_pubkey: 'The server public key is not available yet.',
	qrencode: 'qrencode is not installed; the QR code cannot be generated.',
	exec: 'The management backend could not be executed.',
	network: 'Unable to reach GitHub',
	invalid_release: 'Invalid release information',
	asset_missing: 'No matching package found in latest release',
	unsupported_pm: 'Unsupported package manager',
	busy: 'Update already in progress',
	no_update: 'Already up to date',
	invalid_version: 'Invalid version',
	invalid_action: 'Invalid update action',
	tmp_failed: 'Unable to create temporary directory',
	download_failed: 'Download failed',
	checksum_failed: 'Checksum verification failed',
	install_failed: 'Package installation failed',
	downgrade_required: 'The installed version is newer than the latest release.',
	worker_lost: 'Update process ended unexpectedly',
	timeout: 'Update timed out',
	exec_failed: 'Update command failed',
	invalid_upload: 'Invalid upload',
	invalid_sha256: 'Invalid SHA-256 digest'
};

function messageForCode(code) {
	var key = ERROR_MESSAGES[code];
	return key ? _(key) : _('Operation failed: %s').format(code || '?');
}

/* Interpret one "ok:..." / "err:..." line from awg-manage. */
function parseResult(out) {
	var first = String(out || '').trim().split(/\r?\n/)[0] || '';
	if (first.indexOf('ok') === 0)
		return { ok: true, code: 'ok', detail: first.replace(/^ok:?/, '') };
	if (first.indexOf('err:') === 0) {
		var detail = first.substring(4);
		var code = detail.split(':')[0];
		return { ok: false, code: code, detail: detail, message: messageForCode(code) };
	}
	return { ok: true, code: 'ok', detail: first };
}

function notify(message, type) {
	ui.addNotification(null, E('p', {}, message), type || 'info');
}

function notifyResult(out, okMessage) {
	var res = parseResult(out);
	if (res.ok) {
		if (okMessage)
			notify(okMessage, 'info');
	}
	else {
		notify(res.message || messageForCode(res.code), 'danger');
	}
	return res;
}

function confirmDialog(title, message, okLabel, danger) {
	return new Promise(function(resolve) {
		var settled = false;
		function finish(value) {
			if (settled)
				return;
			settled = true;
			ui.hideModal();
			resolve(value);
		}
		ui.showModal(title, [
			E('p', { 'class': 'awg-dialog-text' }, message),
			E('div', { 'class': 'right awg-modal-actions' }, [
				E('button', {
					'class': 'btn cbi-button-neutral', 'type': 'button',
					'click': function() { finish(false); }
				}, _('Cancel')),
				E('button', {
					'class': 'btn important ' + (danger ? 'cbi-button-negative' : 'cbi-button-positive'),
					'type': 'button',
					'click': function() { finish(true); }
				}, okLabel || _('Confirm'))
			])
		], 'cbi-modal', 'awg-modal');
	});
}

function showBusy(message) {
	ui.showModal(null, E('p', { 'class': 'spinning' }, message), 'cbi-modal', 'awg-modal');
}

function fromError(err) {
	return err && err.message ? err.message : String(err);
}

function ensureCss() {
	if (document.querySelector('link[data-awg-css], link[href*="view/amneziawg/compact.css"]'))
		return;
	var link = E('link', {
		'rel': 'stylesheet',
		'href': L.resource('view/amneziawg/compact.css')
	});
	link.setAttribute('data-awg-css', '1');
	(document.head || document.documentElement).appendChild(link);
}

function pageRoot(children) {
	theme.start();
	ensureCss();
	return E('div', { 'class': 'awg-page' }, children);
}

function versionFooter() {
	theme.start();
	return E('div', { 'class': 'awg-plugin-version' }, E('a', {
		'href': repositoryURL,
		'target': '_blank',
		'rel': 'noopener noreferrer',
		'aria-label': 'GitHub · AmneziaWG ' + pluginVersion
	}, E('span', {}, 'AmneziaWG ' + pluginVersion)));
}

/* ---------------- plain AmneziaWG .conf handling ---------------- */

var IFACE_MAP = {
	privatekey: 'private_key',
	listenport: 'listen_port',
	mtu: 'mtu',
	jc: 'awg_jc', jmin: 'awg_jmin', jmax: 'awg_jmax',
	s1: 'awg_s1', s2: 'awg_s2', s3: 'awg_s3', s4: 'awg_s4',
	h1: 'awg_h1', h2: 'awg_h2', h3: 'awg_h3', h4: 'awg_h4',
	i1: 'awg_i1', i2: 'awg_i2', i3: 'awg_i3', i4: 'awg_i4', i5: 'awg_i5',
	headerprotectionkey: 'awg_header_protection_key',
	contentpaddingaddition: 'awg_content_padding_addition',
	rekeyaftertime: 'awg_rekey_after_time',
	rekeytimeout: 'awg_rekey_timeout',
	rejectaftertime: 'awg_reject_after_time',
	keepalivetimeout: 'awg_keepalive_timeout',
	maxhandshakeattempts: 'awg_max_handshake_attempts'
};

var IFACE_FLAGS = {
	randomtrailers: 'awg_random_trailers',
	disablecookies: 'awg_disable_cookies'
};

var MANAGED_OPTS = [ 'addresses', 'dns' ]
	.concat(Object.keys(IFACE_MAP).map(function(k) { return IFACE_MAP[k]; }))
	.concat(Object.keys(IFACE_FLAGS).map(function(k) { return IFACE_FLAGS[k]; }));

function parseConf(text) {
	var res = { iface: {}, peers: [] }, cur = null;

	String(text || '').split(/\r?\n/).forEach(function(line) {
		line = line.trim();
		if (!line || line[0] == '#' || line[0] == ';')
			return;

		var m = line.match(/^\[(.+)\]$/);
		if (m) {
			var sec = m[1].trim().toLowerCase();
			if (sec == 'interface')
				cur = res.iface;
			else if (sec == 'peer')
				res.peers.push(cur = {});
			else
				cur = null;
			return;
		}

		var i = line.indexOf('=');
		if (i < 0 || !cur)
			return;

		var k = line.substring(0, i).trim().toLowerCase(),
		    v = line.substring(i + 1).trim();

		cur[k] = (k in cur) ? cur[k] + ',' + v : v;
	});

	return res;
}

function validateConf(text) {
	var c = parseConf(text);
	if (!c.iface.privatekey)
		return _('Missing [Interface] PrivateKey.');
	if (!c.peers.length)
		return _('Missing [Peer] section.');
	if (!c.peers[0].publickey)
		return _('Missing [Peer] PublicKey.');
	return null;
}

function splitList(v) {
	return String(v || '').split(/[,\s]+/).filter(function(s) { return s.length; });
}

function parseEndpoint(ep) {
	var m = String(ep || '').match(/^\[(.+)\]:(\d+)$/) || String(ep || '').match(/^(.+):(\d+)$/);
	return m ? { host: m[1], port: m[2] } : null;
}

function formatEndpoint(host, port) {
	host = String(host || '').replace(/^\[|\]$/g, '');
	if (!host)
		return '';
	var h = host.indexOf(':') >= 0 ? '[' + host + ']' : host;
	return h + (port ? ':' + port : '');
}

function truthy(v) {
	return /^(1|true|yes|on)$/i.test(String(v));
}

function validName(n) {
	return /^[A-Za-z0-9_.-]{1,40}$/.test(n);
}

function validIfname(n) {
	return /^[A-Za-z][A-Za-z0-9_]{0,14}$/.test(n);
}

function asArray(v) {
	return Array.isArray(v) ? v : (v == null ? [] : [ v ]);
}

function getTunnels() {
	return uci.sections('network', 'interface').filter(function(s) {
		return s.proto == 'amneziawg';
	});
}

function getPeers(tunnel) {
	return uci.sections('network', 'amneziawg_' + tunnel);
}

function matchConfig(tunnel, configs) {
	var priv = tunnel.private_key,
	    peers = getPeers(tunnel['.name']),
	    pub = peers.length ? peers[0].public_key : null;

	for (var i = 0; i < configs.length; i++) {
		var c = configs[i].parsed;
		if (c.iface.privatekey == priv && c.peers.length && c.peers[0].publickey == pub)
			return configs[i];
	}
	return null;
}

function loadConfigs() {
	return L.resolveDefault(fs.list(CONF_DIR), null).then(function(list) {
		if (list == null)
			return fs.exec('/bin/mkdir', [ '-p', CONF_DIR ]).then(function() { return []; });
		return list;
	}).then(function(list) {
		var files = list.filter(function(f) { return f.type == 'file' && /\.conf$/.test(f.name); });
		return Promise.all(files.map(function(f) {
			return fs.read(CONF_DIR + '/' + f.name).then(function(text) {
				return { name: f.name.replace(/\.conf$/, ''), text: text, parsed: parseConf(text) };
			});
		}));
	}).then(function(arr) {
		return arr.sort(function(a, b) { return a.name < b.name ? -1 : 1; });
	});
}

function readStatus() {
	function table(what) {
		return L.resolveDefault(fs.exec('/usr/bin/awg', [ 'show', 'all', what ]), null).then(function(r) {
			var out = {};
			((r && r.stdout) || '').split('\n').forEach(function(l) {
				var f = l.split('\t');
				if (f.length >= 3 && !(f[0] in out))
					out[f[0]] = f.slice(2);
			});
			return out;
		});
	}

	return Promise.all([
		L.resolveDefault(callIfaceDump(), []),
		table('latest-handshakes'),
		table('transfer'),
		table('endpoints')
	]).then(function(r) {
		var st = {};
		r[0].forEach(function(i) { st[i.interface] = { up: !!i.up, device: i.l3_device || i.device }; });
		Object.keys(st).forEach(function(n) {
			var dev = st[n].device;
			if (!dev)
				return;
			if (r[1][dev]) st[n].handshake = +r[1][dev][0];
			if (r[2][dev]) { st[n].rx = +r[2][dev][0]; st[n].tx = +r[2][dev][1]; }
			if (r[3][dev]) st[n].endpoint = r[3][dev][0];
		});
		return st;
	});
}

function reloadNetwork(fwChanged, ifnames) {
	return uci.save().then(function() {
		return Promise.resolve()
			.then(function() { return callCommit('network'); })
			.then(function() { return fwChanged ? callCommit('firewall') : null; })
			.then(function() { return callNetReload(); })
			.then(function() { return fwChanged ? L.resolveDefault(fs.exec('/etc/init.d/firewall', [ 'reload' ])) : null; })
			.then(function() { return sleep(2000); })
			.then(function() {
				return Promise.all((ifnames || []).map(function(n) {
					return L.resolveDefault(fs.exec('/sbin/ifup', [ n ]));
				}));
			}, function(err) {
				return Promise.all([ L.resolveDefault(callRevert('network')), L.resolveDefault(callRevert('firewall')) ])
					.then(function() { throw err; });
			});
	});
}

function mutateTunnel(name, conf, opts) {
	var existed = uci.get('network', name) != null,
	    route = opts.route ? '1' : '0';

	if (!existed) {
		uci.add('network', 'interface', name);
		uci.set('network', name, 'delegate', '0');
	}

	uci.set('network', name, 'proto', 'amneziawg');

	MANAGED_OPTS.forEach(function(o) { uci.unset('network', name, o); });

	var i = conf.iface;
	Object.keys(IFACE_MAP).forEach(function(k) {
		if (i[k] != null && i[k] !== '')
			uci.set('network', name, IFACE_MAP[k], i[k]);
	});
	Object.keys(IFACE_FLAGS).forEach(function(k) {
		if (i[k] != null)
			uci.set('network', name, IFACE_FLAGS[k], truthy(i[k]) ? '1' : '0');
	});
	if (i.address)
		uci.set('network', name, 'addresses', splitList(i.address));
	if (i.dns)
		uci.set('network', name, 'dns', splitList(i.dns).filter(function(s) { return /^[0-9a-fA-F:.]+$/.test(s); }));

	getPeers(name).forEach(function(p) { uci.remove('network', p['.name']); });

	conf.peers.forEach(function(p) {
		var sid = uci.add('network', 'amneziawg_' + name);
		uci.set('network', sid, 'description', opts.description || name);
		uci.set('network', sid, 'public_key', p.publickey);
		if (p.presharedkey)
			uci.set('network', sid, 'preshared_key', p.presharedkey);
		uci.set('network', sid, 'allowed_ips', splitList(p.allowedips || '0.0.0.0/0, ::/0'));
		uci.set('network', sid, 'route_allowed_ips', route);
		var ep = parseEndpoint(p.endpoint);
		if (ep) {
			uci.set('network', sid, 'endpoint_host', ep.host);
			uci.set('network', sid, 'endpoint_port', ep.port);
		}
		if (p.persistentkeepalive && !/^(off|0)$/i.test(p.persistentkeepalive))
			uci.set('network', sid, 'persistent_keepalive', p.persistentkeepalive);
	});

	if (opts.zone && !existed) {
		uci.sections('firewall', 'zone').forEach(function(z) {
			if (z.name != opts.zone)
				return;
			var nets = asArray(z.network);
			if (nets.indexOf(name) < 0)
				uci.set('firewall', z['.name'], 'network', nets.concat([ name ]));
			opts.fwChanged = true;
		});
	}
}

return baseclass.extend({
	pluginVersion: pluginVersion,
	repositoryURL: repositoryURL,
	CONF_DIR: CONF_DIR,
	sleep: sleep,
	execRaw: execRaw,
	manage: manage,
	kv: kv,
	bytes: bytes,
	ago: ago,
	icon: icon,
	formatClock: formatClock,
	formatRate: formatRate,
	parseResult: parseResult,
	messageForCode: messageForCode,
	notify: notify,
	notifyResult: notifyResult,
	confirmDialog: confirmDialog,
	showBusy: showBusy,
	fromError: fromError,
	pageRoot: pageRoot,
	versionFooter: versionFooter,
	parseConf: parseConf,
	validateConf: validateConf,
	splitList: splitList,
	parseEndpoint: parseEndpoint,
	formatEndpoint: formatEndpoint,
	truthy: truthy,
	validName: validName,
	validIfname: validIfname,
	asArray: asArray,
	getTunnels: getTunnels,
	getPeers: getPeers,
	matchConfig: matchConfig,
	loadConfigs: loadConfigs,
	readStatus: readStatus,
	reloadNetwork: reloadNetwork,
	mutateTunnel: mutateTunnel,
	callWriteFile: callWriteFile,
	callCommit: callCommit,
	callRevert: callRevert,
	callNetReload: callNetReload,
	callIfaceDump: callIfaceDump
});
