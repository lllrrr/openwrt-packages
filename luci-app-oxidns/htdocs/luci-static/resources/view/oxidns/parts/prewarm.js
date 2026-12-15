'use strict';
'require baseclass';
'require rpc';
'require request';
'require ui';
'require view.oxidns.modal as modal';
'require view.oxidns.styles as styles';

var callPrewarmRead = rpc.declare({
	object: 'luci.oxidns',
	method: 'prewarm_read',
	expect: {}
});

var callPrewarmSave = rpc.declare({
	object: 'luci.oxidns',
	method: 'prewarm_save',
	params: [ 'enabled', 'protocol', 'server', 'port', 'interval', 'content' ],
	expect: {}
});

var PREWARM_RUN_RPC = { object: 'luci.oxidns', method: 'prewarm_run' };

var BACKEND_ERRORS = {
	invalid_prewarm_settings: _('The prewarm port or interval is invalid.'),
	invalid_prewarm_protocol: _('The prewarm protocol must be auto, UDP or TCP.'),
	invalid_prewarm_server: _('Select a loopback or LAN address of this device.'),
	invalid_prewarm_port: _('The prewarm port must be 0 (follow config) or between 1 and 65535.'),
	invalid_prewarm_interval: _('The prewarm interval must be 0 (once) or between 60 and 86400 seconds.'),
	prewarm_list_too_large: _('The prewarm list is too large.'),
	prewarm_list_too_long: _('The prewarm list has too many lines.'),
	prewarm_dir_unavailable: _('The prewarm working directory cannot be created.'),
	prewarm_write_failed: _('The prewarm list cannot be written.'),
	prewarm_save_failed: _('The prewarm settings cannot be committed.'),
	uci_unavailable: _('The UCI command is not available.'),
	prewarm_failed: _('The prewarm operation failed.'),
	rpc_unavailable: _('The LuCI backend is unavailable.')
};

function field(id) {
	var node = document.getElementById(id);
	return node ? node.value : '';
}

function checked(id) {
	var node = document.getElementById(id);
	return !!(node && node.checked);
}

function row(label, input) {
	return E('div', { 'class': 'tr' }, [
		E('div', { 'class': 'td left oxidns-field-label' }, label),
		E('div', { 'class': 'td left' }, input)
	]);
}

function option(value, label, selected) {
	return E('option', {
		'value': value,
		'selected': selected ? 'selected' : null
	}, label || value);
}

function select(id, options, value) {
	return E('select', { 'id': id, 'class': 'cbi-input-select' },
		options.map(function(item) {
			return option(item[0], item[1], value === item[0]);
		}));
}

function textInput(id, value, describedBy, attrs) {
	var a = {
		'id': id,
		'class': 'cbi-input-text',
		'type': 'text',
		'inputmode': 'numeric',
		'value': value || ''
	};
	if (describedBy)
		a['aria-describedby'] = describedBy;
	if (attrs)
		for (var k in attrs)
			a[k] = attrs[k];
	return E('input', a);
}

function listTextarea(content) {
	var value = content || '';
	var textarea = E('textarea', {
		'id': 'oxidns-prewarm-content',
		'class': 'cbi-input-textarea oxidns-mono-input',
		'rows': 20,
		'spellcheck': 'false'
	});
	textarea.defaultValue = value;
	textarea.value = value;
	return textarea;
}

function description(id, text) {
	return E('div', {
		'id': id,
		'class': 'cbi-value-description'
	}, text);
}

function setStatus(message, danger) {
	var node = document.getElementById('oxidns-prewarm-status');
	if (!node)
		return;
	node.textContent = message || '';
	node.className = danger ? 'alert-message error' : 'alert-message info';
}

function backendMessage(err, fallback) {
	var code = err && err.code;
	if (code && BACKEND_ERRORS[code])
		return BACKEND_ERRORS[code];
	return fallback || _('Operation failed');
}

/* 每次调用自带 HTTP 超时，不修改 L.env.rpctimeout */
function callLongRpc(desc, seconds) {
	return new Promise(function(resolve, reject) {
		var msg = {
			jsonrpc: '2.0',
			id: 'oxidns-' + Date.now() + '-' + Math.floor(Math.random() * 1000000),
			method: 'call',
			params: [ rpc.getSessionID(), desc.object, desc.method, {} ]
		};
		var req = {
			object: desc.object,
			method: desc.method,
			expect: {},
			resolve: resolve,
			reject: reject
		};

		request.post(rpc.getBaseURL(), msg, {
			timeout: seconds * 1000,
			credentials: true
		}).then(function(res) {
			rpc.parseCallReply(req, res);
		}, function(err) {
			reject(err);
		});
	});
}

function numericField(id, fallback, min, max) {
	var raw = String(field(id) || '').trim();
	if (!/^[0-9]+$/.test(raw)) {
		setStatus(_('Enter a number between %d and %d.').format(min, max), true);
		return null;
	}

	var value = parseInt(raw, 10);
	if (isNaN(value) || value < min || value > max) {
		setStatus(_('Enter a number between %d and %d.').format(min, max), true);
		return null;
	}

	return value;
}

function savePrewarm() {
	/* RPC 声明 enabled 为 boolean、port / interval 为 number，必须传对应类型。
	 * port=0 表示跟随 config.yaml；protocol=auto、server='' 同理。 */
	var enabled = checked('oxidns-prewarm-enabled');
	var port = numericField('oxidns-prewarm-port', 0, 0, 65535);
	if (port === null)
		return Promise.resolve();

	var interval = numericField('oxidns-prewarm-interval', 1200, 0, 86400);
	if (interval === null)
		return Promise.resolve();
	/* The backend accepts 0 (once) or 60..86400. Reject 1..59 here so the
	 * user gets the real reason instead of a generic save failure. */
	if (interval !== 0 && interval < 60) {
		setStatus(_('The prewarm interval must be 0 (once) or between 60 and 86400 seconds.'), true);
		return Promise.resolve();
	}

	modal.busy(_('OxiDNS'), _('Saving prewarm settings...'));

	return Promise.resolve(callPrewarmSave(
		enabled,
		field('oxidns-prewarm-protocol') || 'auto',
		field('oxidns-prewarm-server') || '',
		port,
		interval,
		field('oxidns-prewarm-content')
	)).then(function(result) {
		modal.hide();
		if (!result || result.ok === false) {
			setStatus(backendMessage(result, _('Failed to save prewarm settings')), true);
			return;
		}
		setStatus(_('Prewarm settings saved.'), false);
	}).catch(function(err) {
		modal.hide();
		setStatus(backendMessage(err, _('Failed to save prewarm settings')), true);
	});
}

function runPrewarm() {
	modal.busy(_('OxiDNS'), _('Warming up...'));

	return callLongRpc(PREWARM_RUN_RPC, 180).then(function(result) {
		modal.hide();
		if (!result || result.ok === false) {
			setStatus(backendMessage(result, _('Prewarm failed')), true);
			return;
		}
		setStatus(_('Prewarm completed.'), false);
	}).catch(function(err) {
		modal.hide();
		setStatus(backendMessage(err, _('Prewarm failed')), true);
	});
}

function protocolLabel(protocol) {
	switch (protocol) {
		case 'udp': return 'UDP';
		case 'tcp': return 'TCP';
		default: return _('Auto (UDP first, TCP if no answer)');
	}
}

function intervalWarning(interval, lazyTtl) {
	var ttl = parseInt(lazyTtl, 10);
	if (isNaN(ttl) || ttl <= 0)
		return _('No cache stale window was detected in config.yaml; keep the interval short.');
	if (interval === 0)
		return _('0 = run once at service start; the cache will then decay with no further warming.');
	if (interval >= ttl)
		return _('The interval (%s s) is at least the cache stale window (%s s). Entries expire before the next pass, leaving a cold gap.').format(interval, ttl);
	return _('The interval (%s s) is below the cache stale window (%s s), so each pass refreshes inside the window.').format(interval, ttl);
}

return baseclass.extend({
	load: function() {
		return Promise.resolve(callPrewarmRead()).catch(function(err) {
			console.warn('oxidns prewarm load:', err);
			return { ok: false, code: 'rpc_unavailable' };
		});
	},

	render: function(settings) {
		styles.inject();
		settings = settings || {};

		var protocol = settings.protocol || 'auto';
		var protocolManual = settings.protocol_manual === true;
		var serverManual = settings.server_manual === true;
		var portManual = settings.port_manual === true;
		var resolvedServer = settings.server || settings.listener_server || '127.0.0.1';
		var resolvedPort = settings.port || settings.listener_port || '5333';
		var lanAddress = settings.lan_address || '';
		var lazyTtl = settings.lazy_cache_ttl || '';
		var interval = parseInt(settings.interval, 10);
		if (isNaN(interval))
			interval = 1200;

		// Advanced target fields: empty / auto means "follow config.yaml".
		// Show the resolved value in the label so the operator knows what auto
		// currently resolves to, without writing it into UCI.
		var serverValue = serverManual ? resolvedServer : '';
		var serverOptions = [ [ '', _('Follow config (%s)').format(resolvedServer) ] ];
		serverOptions.push([ '127.0.0.1', _('127.0.0.1 (local listener)') ]);
		if (lanAddress && lanAddress !== '127.0.0.1')
			serverOptions.push([ lanAddress, '%s (%s)'.format(lanAddress, _('LAN address')) ]);
		if (serverManual && resolvedServer !== '127.0.0.1' && resolvedServer !== lanAddress)
			serverOptions.push([ resolvedServer, resolvedServer ]);

		var portValue = portManual ? resolvedPort : 0;
		var portDescription = settings.port_mismatch
			? _('This port differs from the OxiDNS listener (%s). Queries here reach nothing, so prewarming has no effect.').format(settings.listener_port)
			: _('0 = follow the OxiDNS listener in config.yaml (currently %s).').format(settings.listener_port);

		return styles.scope(E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, _('Prewarm')),
			E('div', { 'class': 'cbi-map-descr' },
				_('Keep popular domains resolved so the first visit is fast. A, AAAA and HTTPS records are sent through the OxiDNS listener; UDP/TCP and the target are derived from config.yaml.')),
			E('div', { 'class': 'cbi-section' }, [
				E('div', { 'class': 'table cbi-section-table' }, [
					row(_('Enable prewarming'), E('div', {}, [
						E('input', {
							'id': 'oxidns-prewarm-enabled',
							'type': 'checkbox',
							'checked': settings.enabled !== false ? 'checked' : null
						})
					])),
					row(_('Prewarm list'), E('div', {}, [
						listTextarea(settings.content),
						description('oxidns-prewarm-content-description',
							_('One domain per line. Blank lines and lines starting with # are ignored. Changes apply on the next pass; use Run now to apply immediately.'))
					])),
					row(_('Current target'), E('div', {}, [
						E('strong', {}, _('Target: %s → %s:%s').format(
							protocolLabel(protocol), resolvedServer, resolvedPort)),
						description('oxidns-prewarm-target-description',
							(protocolManual || serverManual || portManual)
								? _('Some fields are pinned manually below; the rest follow config.yaml.')
								: _('Derived from config.yaml automatically. Override only in Advanced below.'))
					])),
					row(_('Interval (seconds)'), E('div', {}, [
						textInput('oxidns-prewarm-interval', String(interval), 'oxidns-prewarm-interval-description', {
							'data-lazy-ttl': lazyTtl
						}),
						description('oxidns-prewarm-interval-description',
							intervalWarning(interval, lazyTtl))
					])),
					E('div', { 'class': 'tr' }, [
						E('div', { 'class': 'td left' }, ''),
						E('div', { 'class': 'td left' }, [
							E('details', {}, [
								E('summary', {}, _('Advanced: manual target')),
								E('div', { 'class': 'oxidns-field-gap' }, [
									row(_('Protocol'), E('div', {}, [
										select('oxidns-prewarm-protocol', [
											[ 'auto', _('Auto (UDP first, TCP if no answer)') ],
											[ 'udp', _('UDP') ],
											[ 'tcp', _('TCP') ]
										], protocol),
										description('oxidns-prewarm-protocol-description',
											_('Auto tries UDP first and repeats the batch over TCP only if UDP answered nothing.'))
									])),
									row(_('Server IP'), E('div', {}, [
										select('oxidns-prewarm-server', serverOptions, serverValue),
										description('oxidns-prewarm-server-description',
											_('Loopback or a private address of this device. Leave on Follow config unless the listener is bound to a specific address.'))
									])),
									row(_('Port'), E('div', {}, [
										textInput('oxidns-prewarm-port', String(portValue), 'oxidns-prewarm-port-description'),
										description('oxidns-prewarm-port-description', portDescription)
									]))
								])
							])
						])
					])
				]),
				E('div', { 'class': 'cbi-button-row' }, [
					E('button', {
						'type': 'button',
						'class': 'btn cbi-button cbi-button-positive',
						'click': function(ev) {
							ev.preventDefault();
							return savePrewarm();
						}
					}, _('Save prewarm settings')),
					' ',
					E('button', {
						'type': 'button',
						'class': 'btn cbi-button cbi-button-neutral',
						'click': function(ev) {
							ev.preventDefault();
							return runPrewarm();
						}
					}, _('Run now'))
				]),
				E('div', {
					'id': 'oxidns-prewarm-status',
					'aria-live': 'polite',
					'class': 'oxidns-status'
				})
			])
		]));
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
