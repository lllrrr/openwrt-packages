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
	params: [ 'enabled', 'warm_keeper', 'protocol', 'server', 'port', 'interval', 'content' ],
	expect: {}
});

var callWarmKeeperStatus = rpc.declare({
	object: 'luci.oxidns',
	method: 'warm_keeper_status',
	expect: {}
});

var PREWARM_RUN_RPC = { object: 'luci.oxidns', method: 'prewarm_run' };
/* A full --once pass is synchronous in rpcd: up to 200 list entries x 3
 * record types, 4 workers, 2s query timeout and a UDP->TCP retry can take
 * many minutes on a slow network. Keep the browser timeout well above the
 * backend worst case instead of aborting while the router is still working. */
var PREWARM_RUN_TIMEOUT_SECONDS = 600;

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
		}).catch(reject);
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
	var warmKeeper = checked('oxidns-prewarm-warm-keeper');
	var port = numericField('oxidns-prewarm-port', 0, 0, 65535);
	if (port === null)
		return Promise.resolve();

	var interval = numericField('oxidns-prewarm-interval', 300, 0, 86400);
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
		warmKeeper,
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
		/* 保存已完成（RPC 是同步提交 UCI + 清单）。原地重载面板以反映刚写入的值；
		 * 成功提示由 reloadView 经 flash_notice 传入，无需跨页面存储。 */
		reloadView(_('Prewarm settings saved.'));
	}).catch(function(err) {
		modal.hide();
		setStatus(backendMessage(err, _('Failed to save prewarm settings')), true);
	});
}

/* In-place refresh after save / Run now. Re-read the backend and swap the
 * rendered panel instead of reloading the whole page, preserving scroll
 * position and the Console shell. The success notice is passed through the
 * load result so it is shown by render() on the fresh panel. */
function reloadView(message) {
	function showFallback() {
		setStatus(message, false);
	}
	if (!viewHandle || !viewHandle.load) {
		showFallback();
		return;
	}
	viewHandle.load().then(function(data) {
		var settings = Object.assign({}, data || {}, { 'flash_notice': message });
		var next = viewHandle.render(settings);
		var old = viewHandle.root;
		if (old && old.parentNode && typeof old.parentNode.replaceChild === 'function') {
			old.parentNode.replaceChild(next, old);
		}
		viewHandle.root = next;
	}).catch(showFallback);
}

/* Set by render() so reloadView can re-render without a full page navigation. */
var viewHandle = { root: null, load: null, render: null };

function runPrewarm() {
	modal.busy(_('OxiDNS'), _('Warming up... This may take several minutes on a slow network.'));

	return callLongRpc(PREWARM_RUN_RPC, PREWARM_RUN_TIMEOUT_SECONDS).then(function(result) {
		modal.hide();
		if (!result || result.ok === false) {
			setStatus(backendMessage(result, _('Prewarm failed')), true);
			return;
		}
		/* 阶段一固定列表预热完成。刷新页面以重新读取阶段二状态（注意 Run now
		 * 只跑固定列表，不触发动态发现；动态池由 keeper 每 5 分钟自行更新）。 */
		var message = _('Prewarm completed.');
		if (typeof result.total === 'number' && result.total >= 0 &&
				typeof result.answered === 'number' && result.answered >= 0) {
			/* P3-6: `answered` counts DNS replies from the helper, it does NOT
			 * confirm that the cache was refilled (a cold hole can remain).
			 * Say so explicitly so the number is not read as warmed domains. */
			message = _('Prewarm completed: answered %s/%s queries via %s (DNS replies counted; cache refill is not guaranteed).')
				.format(result.answered, result.total, result.protocol || 'auto');
		}
		reloadView(message);
	}).catch(function(err) {
		modal.hide();
		/* A client-side timeout does not stop the synchronous backend pass:
		 * say so instead of implying the pass never ran. */
		var text = backendMessage(err, _('Prewarm failed'));
		if (err && /time(d)? ?out/i.test(String(err.message || text))) {
			text += ' ' + _('The request timed out in the browser; the pass may still be running on the router. Check the system log before retrying.');
		}
		setStatus(text, true);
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

var WARM_HEALTH_LABELS = {
	READY: _('Ready'),
	DEGRADED: _('Degraded'),
	DOWN: _('Not ready')
};

function warmHealthClass(health) {
	if (health === 'READY')
		return 'metric-badge badge-good';
	if (health === 'DEGRADED')
		return 'metric-badge badge-warn';
	return 'metric-badge badge-bad';
}

/* Turn the three raw probe flags into a readable health chip per check. Each
 * chip states pass/fail explicitly so a degraded badge always shows which
 * probe is holding it back. */
function healthChip(name, ok) {
	return E('span', {
		'class': 'health-chip ' + (ok ? 'health-chip-ok' : 'health-chip-fail'),
		'title': name + ': ' + (ok ? _('pass') : _('fail'))
	}, name + ' ' + (ok ? '\u2713' : '\u2717'));
}

/* Explain the health badge in words. The state machine is:
 *   - DOWN      local resolver probe failed (core not answering)
 *   - DEGRADED  first full pass, or only part of local/TCP/UDP is up
 *   - READY     two consecutive full passes
 * `passes` is the consecutive full-pass count from the keeper. */
function warmHealthReason(status) {
	function flag(v) { return v === true || v === 1; }
	var health = (status && status.health) || 'DOWN';
	var local = flag(status && status.health_local);
	var tcp = flag(status && status.health_tcp);
	var udp = flag(status && status.health_udp);
	var passes = parseInt(status && status.health_passes, 10) || 0;

	if (health === 'READY')
		return _('Three checks passed in two consecutive rounds; current status is healthy');
	if (!local)
		return _('Local resolver probe failed; warming is paused');
	if (local && !tcp && !udp)
		return _('Neither external probe passed; waiting for TCP or UDP');
	if (passes >= 1 && tcp && udp)
		return _('First round fully passed (%s of 2); waiting for the second round').format(passes);
	return _('One or more checks failed; two consecutive full rounds are required for healthy');
}

function lastRunText(ts) {
	var epoch = parseInt(ts, 10);
	if (!epoch || isNaN(epoch) || epoch <= 0)
		return _('Never');
	var date = new Date(epoch * 1000);
	return isNaN(date.getTime()) ? _('Never') : date.toLocaleString();
}

/* The keeper now writes a heartbeat on every cycle outcome. Show whether the
 * last cycle completed or which stage it stopped at, so a stuck keeper reads
 * "stopped at discovery" instead of the misleading "Never". */
function warmStageLabel(stage) {
	switch (stage) {
		case 'health': return _('Health check');
		case 'discover': return _('Discovery');
		case 'build': return _('Pool build');
		case 'warm': return _('Warming');
		default: return _('Unknown');
	}
}

function warmReasonLabel(reason) {
	switch (reason) {
		case 'gate_down': return _('Health gate not ready');
		case 'api_auth': return _('API authentication failed');
		case 'recorder_partial': return _('Query recorder incomplete (API unreachable)');
		case 'discover_failed': return _('Discovery failed');
		case 'build_failed': return _('Pool build failed');
		case 'warm_failed': return _('Warming failed');
		default: return _('Unknown error');
	}
}

function warmCycleText(status) {
	var ts = parseInt(status && status.last_run, 10);
	if (!ts || isNaN(ts) || ts <= 0)
		return _('Never ran');
	var stage = (status && status.last_stage) || 'warm';
	var reason = (status && status.last_reason) || '';
	if (stage === 'warm' && !reason)
		return _('Completed normally');
	return _('Stopped at %s: %s').format(warmStageLabel(stage), warmReasonLabel(reason));
}

function warmKeeperStatusPanel(status) {
	var health = (status && status.health) || 'DOWN';
	var healthLabel = WARM_HEALTH_LABELS[health] || health;
	var active = parseInt(status && status.active, 10) || 0;
	var promoted = parseInt(status && status.promoted, 10) || 0;
	var heat = parseInt(status && status.heat_candidates, 10) || 0;
	var lastOk = parseInt(status && status.last_warm_ok, 10) || 0;
	var lastTotal = parseInt(status && status.last_warm_total, 10) || 0;
	var lastPreflush = parseInt(status && status.last_preflush, 10) || 0;
	var plannedPreflush = parseInt(status && status.last_preflush_planned, 10) || 0;
	var lastRun = lastRunText(status && status.last_run);
	var expiryState = (status && status.last_expiry_state) || '';
	var promotedDomains = (status && Array.isArray(status.promoted_domains)) ? status.promoted_domains : [];
	var topHeat = (status && Array.isArray(status.top_heat)) ? status.top_heat : [];
	/* rpcd emits these as 0/1 numbers; accept booleans too for older fixtures. */
	function isOn(value) {
		return value === true || value === 1;
	}
	var enabled = !!(status && isOn(status.enabled));
	var running = !!(status && isOn(status.running));
	var localOk = !!(status && isOn(status.health_local));
	var tcpOk = !!(status && isOn(status.health_tcp));
	var udpOk = !!(status && isOn(status.health_udp));
	var expiryDate = (status && status.last_expiry_date) || '';
	var expiryDropped = parseInt(status && status.last_expiry_dropped, 10) || 0;

	var promotedText = promotedDomains.length
		? promotedDomains.join(', ')
		: _('none yet');
	var heatText = topHeat.length
		? topHeat.map(function(item) {
			return '%s (%s)'.format(item.name, item.heat);
		}).join(', ')
		: _('none yet');

	return E('div', { 'class': 'oxidns-warm-status cbi-section' }, [
		E('h3', {}, _('Dynamic warm keeper status')),
		E('div', { 'class': 'table cbi-section-table' }, [
			row(_('Switch / process'),
				E('span', {}, '%s / %s'.format(
					enabled ? _('Enabled') : _('Disabled'),
					running ? _('Running') : _('Stopped')))),
			row(_('Health'), E('span', {}, [
				E('span', { 'class': warmHealthClass(health) }, healthLabel),
				E('span', { 'class': 'health-reason' }, warmHealthReason(status))
			])),
			row(_('Health checks'), E('span', {}, [
				healthChip('local', localOk), ' ',
				healthChip('TCP', tcpOk), ' ',
				healthChip('UDP', udpOk)
			])),
			row(_('Last cold-domain check'),
				E('span', {}, expiryDate ? '%s / %s / %s'.format(expiryDate,
					expiryDropped, expiryState || 'COMPLETE') : _('Never'))),
			row(_('Active / promoted / candidates'),
				E('span', {}, '%s / %s / %s'.format(active, promoted, heat))),
			/* P3-6: keep the DNS-reply count and the cache-refill count in
			 * separate columns. `lastOk` is how many queries got an answer;
			 * `lastPreflush` is how many entries were actually refilled before
			 * expiry. They are different口径 and must not read as one number. */
			row(_('DNS replies (answered)'),
				E('span', {}, _('%s of %s queries').format(lastOk, lastTotal))),
			row(_('Cache entries refilled before expiry'),
				E('span', {}, _('%s of %s planned').format(lastPreflush, plannedPreflush))),
			row(_('Last warm pass time'), E('span', {}, lastRun)),
			row(_('Last cycle'),
				E('span', { 'class': 'health-reason' }, warmCycleText(status))),
			row(_('Promoted domains'), E('span', { 'class': 'oxidns-mono-input' }, promotedText)),
			row(_('Hottest candidates'), E('span', { 'class': 'oxidns-mono-input' }, heatText))
		]),
		description('oxidns-warm-status-description',
			_('This pool is discovered automatically from query history every 5 minutes; only foreign domains are warmed. Run now prewarms the fixed list only and does not update this pool. Cold-domain cleanup runs once a day automatically and needs no manual action. Health: a failed local probe is not ready; a partial pass is degraded; two consecutive full passes are healthy.'))
	]);
}

return baseclass.extend({
	load: function() {
		/* Status is informational: a failure must not blank the config form. */
		return Promise.all([
			Promise.resolve(callPrewarmRead()).catch(function(err) {
				console.warn('oxidns prewarm load:', err);
				return { ok: false, code: 'rpc_unavailable' };
			}),
			Promise.resolve(callWarmKeeperStatus()).catch(function() {
				return null;
			})
		]).then(function(results) {
			var settings = results[0] || {};
			settings.warm_status = results[1];
			return settings;
		});
	},

	render: function(settings) {
		styles.inject();
		/* Keep a handle for in-place refresh (save / Run now). */
		viewHandle.load = this.load;
		viewHandle.render = this.render;
		settings = settings || {};

		var protocol = settings.protocol || 'auto';
		var protocolManual = settings.protocol_manual === true;
		var serverManual = settings.server_manual === true;
		var portManual = settings.port_manual === true;
		var resolvedServer = settings.server || settings.listener_server || '127.0.0.1';
		var resolvedPort = settings.port || settings.listener_port || '5335';
		var lanAddress = settings.lan_address || '';
		var lazyTtl = settings.lazy_cache_ttl || '';
		var interval = parseInt(settings.interval, 10);
		if (isNaN(interval))
			interval = 300;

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

		var viewRoot = styles.scope(E('div', { 'class': 'cbi-map' }, [
			E('div', { 'class': 'cbi-section' }, [
				E('div', { 'class': 'table cbi-section-table' }, [
					row(_('Enable prewarming'), E('div', {}, [
						E('input', {
							'id': 'oxidns-prewarm-enabled',
							'type': 'checkbox',
							'checked': settings.enabled !== false ? 'checked' : null
						})
					])),
					row(_('Enable dynamic warm keeper'), E('div', {}, [
						E('input', {
							'id': 'oxidns-prewarm-warm-keeper',
							'type': 'checkbox',
							'checked': settings.warm_keeper === true ? 'checked' : null
						}),
						description('oxidns-prewarm-warm-keeper-description',
							_('Phase 2: discovers frequently queried foreign domains and warms them automatically. Independent of the fixed list above; turn it off to keep only fixed-domain prewarming.'))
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
				warmKeeperStatusPanel(settings.warm_status),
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
				}, settings.flash_notice || '')
			])
		]));
		viewHandle.root = viewRoot;
		return viewRoot;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
