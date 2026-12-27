'use strict';
'require baseclass';
'require rpc';
'require request';
'require ui';
'require view.oxidns.modal as modal';
'require view.oxidns.styles as styles';
'require view.oxidns.tabs as tabs';
'require view.oxidns.lifecycle as lifecycle';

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

var callPrewarmCoverage = rpc.declare({
	object: 'luci.oxidns',
	method: 'prewarm_coverage',
	expect: {}
});

var PREWARM_PRUNE_RPC = { object: 'luci.oxidns', method: 'prewarm_prune' };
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
	invalid_prewarm_interval: _('The prewarm interval must be 0 (startup only) or between 60 and 86400 seconds.'),
	prewarm_list_too_large: _('The prewarm list is too large.'),
	prewarm_list_too_long: _('The prewarm list has too many lines.'),
	prewarm_dir_unavailable: _('The prewarm working directory cannot be created.'),
	prewarm_write_failed: _('The prewarm list cannot be written.'),
	prewarm_save_failed: _('The prewarm settings cannot be committed.'),
	uci_unavailable: _('The UCI command is not available.'),
	invalid_prewarm_enabled: _('The prewarm enabled flag must be true or false.'),
	invalid_warm_keeper: _('The dynamic warm keeper flag must be true or false.'),
	prewarm_busy: _('Another prewarm pass is already running; try again after it finishes.'),
	prewarm_run_failed: _('The prewarm pass failed.'),
	prewarm_unavailable: _('The prewarm helper is not installed on this device.'),
	prewarm_failed: _('The prewarm operation failed.'),
	api_unavailable: _('The OxiDNS core API is unavailable; classification could not be verified.'),
	curl_missing: _('curl is not installed on this device.'),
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

function numericField(id, min, max) {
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
	var port = numericField('oxidns-prewarm-port', 0, 65535);
	if (port === null)
		return Promise.resolve();

	var interval = numericField('oxidns-prewarm-interval', 0, 86400);
	if (interval === null)
		return Promise.resolve();
	/* The backend accepts 0 (startup only) or 60..86400. Reject 1..59 here so
	 * the user gets the real reason instead of a generic save failure. */
	if (interval !== 0 && interval < 60) {
		setStatus(_('The prewarm interval must be 0 (startup only) or between 60 and 86400 seconds.'), true);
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
		var notice = _('Prewarm settings saved.');
		var pruned = (result && typeof result.pruned === 'number') ? result.pruned : 0;
		var prunedDomains = (result && Array.isArray(result.pruned_domains)) ? result.pruned_domains : [];
		if (pruned > 0) {
			notice += ' ' + _('Removed %s CN/local domain(s) that do not need prewarming: %s.')
				.format(pruned, prunedDomains.join(', '));
		}
		/* 保存已完成（RPC 是同步提交 UCI + 清单）。原地重载面板以反映刚写入的值；
		 * 成功提示由 reloadView 经 flash_notice 传入，无需跨页面存储。 */
		reloadView(notice);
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

/* One-off classification: cn_all / local_domains are evaluated ahead of
 * prewarm_pool in seq_resolve and resolve instantaneously, so they never need
 * warming. `prewarm_prune` already performs the core-verdict classification
 * with one dig per unknown name and commits the survivors; doing a separate
 * `prewarm_audit` pass first doubled the dig work and could exceed the default
 * RPC timeout. Use the long-timeout RPC for the single prune pass. */
function auditAndPrune() {
	modal.busy(_('OxiDNS'), _('Checking prewarm list against CN/local routing...'));
	return callLongRpc(PREWARM_PRUNE_RPC, PREWARM_RUN_TIMEOUT_SECONDS).then(function(result) {
		modal.hide();
		if (!result || result.ok === false) {
			setStatus(backendMessage(result, _('Failed to prune the prewarm list')), true);
			return;
		}
		if (!result.removed || result.removed <= 0) {
			setStatus(_('Prewarm list is clean: no CN/local domains found.'), false);
			return;
		}
		var names = (result.removed_domains || []).join(', ');
		reloadView(_('Removed %s CN/local domain(s) from the prewarm list: %s.')
			.format(result.removed, names));
	}).catch(function(err) {
		modal.hide();
		setStatus(backendMessage(err, _('Failed to check the prewarm list')), true);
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
		return _('0 = startup-only: one initial pass plus up to two short catch-up passes if the network is late; no periodic warming afterwards.');
	if (interval >= ttl)
		return _('The interval (%s s) is at least the cache stale window (%s s). Entries expire before the next pass, leaving a cold gap.').format(interval, ttl);
	return _('The interval (%s s) is below the cache stale window (%s s), so each pass refreshes inside the window.').format(interval, ttl);
}

var WARM_HEALTH_LABELS = {
	READY: _('Ready'),
	CHECKING: _('Checking'),
	DEGRADED: _('Degraded'),
	DOWN: _('Not ready')
};

function warmHealthClass(health) {
	if (health === 'READY')
		return 'metric-badge badge-good';
	if (health === 'CHECKING' || health === 'DEGRADED')
		return 'metric-badge badge-warn';
	return 'metric-badge badge-bad';
}

/* Turn the four raw probe flags into a readable health chip per check. Each
 * chip states pass/fail explicitly so a degraded badge always shows which
 * probe is holding it back. */
function healthChip(name, ok) {
	return E('span', {
		'class': 'health-chip ' + (ok ? 'health-chip-ok' : 'health-chip-fail'),
		'title': name + ': ' + (ok ? _('pass') : _('fail'))
	}, name + ' ' + (ok ? '\u2713' : '\u2717'));
}

/* Explain the health badge in words. After a restart the keeper polls
 * local/TCP/UDP/upstream every 5s and does NOT run a warm cycle until all four
 * pass; the first full pass publishes prewarm_pool and starts the first warm
 * pass.
 *   - CHECKING  boot polling in progress; the UI polls until READY
 *   - DOWN      local resolver probe failed (core not answering yet)
 *   - DEGRADED  only part of local/TCP/UDP/upstream is up
 *   - READY     all four checks passed, warming active */
function warmHealthReason(status) {
	function flag(v) { return v === true || v === 1; }
	var health = (status && status.health) || 'DOWN';
	var local = flag(status && status.health_local);
	var tcp = flag(status && status.health_tcp);
	var udp = flag(status && status.health_udp);
	var upstream = flag(status && status.health_upstream);
	var booting = flag(status && status.health_booting) || health === 'CHECKING';

	if (health === 'READY')
		return _('All four checks passed; warm pool published and first warm pass started');
	if (!local)
		return booting
			? _('Local resolver not answering yet; retrying every 5s, warming starts once all checks pass')
			: _('Local resolver probe failed; warming is paused');
	if (local && !tcp && !udp && !upstream)
		return _('Neither external probe passed; retrying until TCP or UDP answers');
	if (local && tcp && udp && !upstream)
		return _('Upstream probe failed; retrying until foreign domains resolve through forward_abroad');
	return booting
		? _('Some checks passed; retrying every 5s until all four pass, then the first warm pass starts automatically')
		: _('One or more checks failed; all four must pass to start warming');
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
		case 'lock': return _('Single-flight lock');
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
		case 'busy': return _('Waiting for another prewarm pass');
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
	/* A busy single-flight heartbeat is a transient wait, not a failure. */
	if (stage === 'lock' && reason === 'busy')
		return _('Waiting for another prewarm pass to finish');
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
	var upstreamOk = !!(status && isOn(status.health_upstream));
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

	return E('div', { 'id': 'oxidns-warm-status-panel', 'class': 'oxidns-warm-status cbi-section' }, [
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
				healthChip('UDP', udpOk), ' ',
				healthChip('Upstream', upstreamOk)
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
			_('This pool is discovered automatically from query history every 5 minutes; only foreign domains are warmed. After a restart the keeper polls local/TCP/UDP/upstream every 5s until all four pass, publishes prewarm_pool and starts the first warm pass automatically; this page polls the result until ready. Run now prewarms the fixed list only and does not update this pool. Cold-domain cleanup runs once a day automatically and needs no manual action.'))
	]);
}

/* Coverage of the prewarm domain set across ALL cache instances. Unlike the
 * "Prewarm" metrics card (cache_warm only), this reflects actual cached state
 * even for domains that a custom config routes elsewhere; cache_warm is a
 * foreign slice and still counts inside the Abroad tier totals. */
function prewarmCoveragePanel(coverage) {
	if (!coverage || coverage.ok === false)
		return null;
	var total = parseInt(coverage.total, 10) || 0;
	var covered = parseInt(coverage.covered, 10) || 0;
	var staleOnly = parseInt(coverage.stale_only, 10) || 0;
	var missing = parseInt(coverage.missing, 10) || 0;
	var byInstance = coverage.by_instance || {};
	var domains = Array.isArray(coverage.domains) ? coverage.domains : [];
	var instanceRows = Object.keys(byInstance).sort().map(function(tag) {
		return row(tag, E('span', { 'class': 'oxidns-mono-input' }, String(byInstance[tag])));
	});
	var samples = domains.slice(0, 10).map(function(d) {
		return row(d.name, E('span', { 'class': 'oxidns-mono-input' },
			(d.instances || _('not cached')) + (d.stale_only ? ' · ' + _('stale only') : '') +
			(d.entries ? ' · ' + d.entries + ' ' + _('entries') : '')));
	});
	var children = [
		E('h3', {}, _('Prewarm coverage (actual cache state)')),
		E('div', { 'class': 'table cbi-section-table' }, [
			row(_('Prewarm domains'), String(total)),
			row(_('Fresh in cache'), String(covered)),
			row(_('Stale only'), String(staleOnly)),
			row(_('Not cached'), String(missing))
		].concat(instanceRows))
	];
	if (samples.length)
		children.push(E('div', { 'class': 'table cbi-section-table' }, samples));
	if (coverage.partial)
		children.push(E('div', { 'class': 'alert-message info' },
			_('Some cache instances could not be read; counts are partial.')));
	children.push(description('oxidns-coverage-description',
		_('Counts domains from the fixed list and active warm pool across all cache instances, not only cache_warm. cache_warm is the foreign prewarm slice and is included in the Abroad cache totals.')));
	return E('div', { 'id': 'oxidns-prewarm-coverage-panel', 'class': 'oxidns-warm-status cbi-section' }, children);
}

/* After a restart, poll warm_keeper_status until all four health probes pass
 * (READY), then stop permanently. Only the status panel is swapped in place so
 * the user's edits in the prewarm list are never overwritten. */
var HEALTH_POLL_MS = 3000;
var healthPollTimer = null;
var healthPollBusy = false;
var coverageTimer = null;
var pollViewRoot = null;
var pollActive = true;
var lastWarmStatus = null;
var unwatchActivation = null;
var detachObserver = null;

function isAttached(node) {
	return lifecycle.isAttached(node);
}

function stopHealthPolling() {
	if (healthPollTimer !== null) {
		clearInterval(healthPollTimer);
		healthPollTimer = null;
	}
	if (coverageTimer !== null) {
		clearTimeout(coverageTimer);
		coverageTimer = null;
	}
}

function disposeHealthPolling() {
	stopHealthPolling();
	pollActive = false;
	lastWarmStatus = null;
	if (unwatchActivation) {
		unwatchActivation();
		unwatchActivation = null;
	}
	if (detachObserver) {
		detachObserver.disconnect();
		detachObserver = null;
	}
	pollViewRoot = null;
}

function replacePanel(id, node) {
	var old = document.getElementById(id);
	if (old && old.parentNode && node)
		old.parentNode.replaceChild(node, old);
}

function refreshCoverageOnce() {
	coverageTimer = null;
	if (!pollActive || !isAttached(pollViewRoot))
		return Promise.resolve(null);
	return Promise.resolve(callPrewarmCoverage()).then(function(coverage) {
		if (!pollActive || !isAttached(pollViewRoot))
			return null;
		replacePanel('oxidns-prewarm-coverage-panel', prewarmCoveragePanel(coverage));
		return coverage;
	}).catch(function() {
		return null;
	});
}

function pollHealthUntilReady() {
	if (healthPollBusy || !pollActive || !isAttached(pollViewRoot)) {
		stopHealthPolling();
		return;
	}
	healthPollBusy = true;
	Promise.resolve(callWarmKeeperStatus()).then(function(status) {
		if (!pollActive || !isAttached(pollViewRoot)) {
			stopHealthPolling();
			return;
		}
		if (!status)
			return;
		lastWarmStatus = status;
		replacePanel('oxidns-warm-status-panel', warmKeeperStatusPanel(status));
		if (status.health === 'READY') {
			stopHealthPolling();
			setStatus(_('Health checks all passed; the first warm pass has started.'), false);
			/* The first warm pass is still filling cache_warm; refresh the
			 * coverage table once shortly after readiness (not a poll). */
			coverageTimer = setTimeout(refreshCoverageOnce, 8000);
		}
		else if (status.enabled === 0 || status.running === 0)
			stopHealthPolling();
	}, function() {
		/* Transient ubus/RPC failure: keep polling until READY. */
	}).then(function() {
		healthPollBusy = false;
	});
}

function maybeStartHealthPolling(status) {
	stopHealthPolling();
	lastWarmStatus = status || null;
	if (!status || !pollActive || !isAttached(pollViewRoot))
		return;
	var on = status.enabled === true || status.enabled === 1;
	var running = status.running === true || status.running === 1;
	if (on && running && status.health !== 'READY') {
		healthPollTimer = setInterval(pollHealthUntilReady, HEALTH_POLL_MS);
	}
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
			}),
			Promise.resolve(callPrewarmCoverage()).catch(function() {
				return null;
			})
		]).then(function(results) {
			var settings = results[0] || {};
			settings.warm_status = results[1];
			settings.coverage = results[2];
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
							_('Tracks frequently queried foreign domains from query history, promotes them into the dynamic warm pool, refreshes them by TTL and retires cold ones. Runs independently of the fixed list above; turning it off stops dynamic promotion and warming, while the fixed list and already promoted entries remain on the routing side.'))
					])),
					row(_('Prewarm list'), E('div', {}, [
						listTextarea(settings.content),
						description('oxidns-prewarm-content-description',
							_('One domain per line. Blank lines and lines starting with # are ignored. CN / local domains are excluded automatically (they resolve instantly and need no warming), so this list stays foreign-only. Changes apply on the next pass; use Run now to apply immediately.'))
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
				prewarmCoveragePanel(settings.coverage),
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
					}, _('Run now')),
					' ',
					E('button', {
						'type': 'button',
						'class': 'btn cbi-button cbi-button-neutral',
						'click': function(ev) {
							ev.preventDefault();
							return auditAndPrune();
						}
					}, _('Check & remove CN/local domains'))
				]),
				E('div', {
					'id': 'oxidns-prewarm-status',
					'aria-live': 'polite',
					'class': 'oxidns-status'
				}, settings.flash_notice || '')
			])
		]));
		/* Dispose the previous render's timers/observers before reusing the
		 * module-level poll state (reloadView re-renders in place). */
		disposeHealthPolling();
		viewHandle.root = viewRoot;
		pollViewRoot = viewRoot;
		pollActive = true;
		/* LuCI inserts the returned root only after render() completes. */
		window.setTimeout(function() {
			if (pollViewRoot !== viewRoot || !isAttached(viewRoot))
				return;
			unwatchActivation = tabs.watchActivation(viewRoot, function onActivate() {
				if (pollViewRoot !== viewRoot)
					return;
				pollActive = true;
				maybeStartHealthPolling(lastWarmStatus);
			}, function onInactive() {
				if (pollViewRoot !== viewRoot)
					return;
				pollActive = false;
				stopHealthPolling();
			});
			/* LuCI does not call a dispose hook on navigation; the pane can
			 * stay hidden in the DOM, so watch for actual detachment too. */
			var viewHost = document.getElementById('view');
			if (viewHost && typeof MutationObserver === 'function') {
				detachObserver = new MutationObserver(function() {
					if (!isAttached(viewRoot))
						disposeHealthPolling();
				});
				detachObserver.observe(viewHost, { 'childList': true });
			}
			maybeStartHealthPolling(settings.warm_status);
		}, 0);
		return viewRoot;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
