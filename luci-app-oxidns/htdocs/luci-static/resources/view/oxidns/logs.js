'use strict';
'require view';
'require rpc';
'require poll';
'require view.oxidns.shell as shell';
'require view.oxidns.styles as styles';
'require view.oxidns.lifecycle as lifecycle';

var callLogsRecent = rpc.declare({
	object: 'luci.oxidns',
	method: 'logs_recent',
	params: [ 'limit' ],
	expect: {}
});

/* The core keeps its own structured query log ring and exposes it through
 * /api/logs. On v1.7.x this is the only place a per-query INFO line is
 * guaranteed to exist; syslog/log.file may stay empty. Prefer it, fall back
 * to the logread/core-file reader on older cores. */
var callLogsCore = rpc.declare({
	object: 'luci.oxidns',
	method: 'logs_core',
	params: [ 'limit' ],
	expect: {}
});

var callUpstreamProbe = rpc.declare({
	object: 'luci.oxidns',
	method: 'upstream_probe',
	params: [ 'qname', 'qtype' ],
	expect: {}
});

var callCoreProbe = rpc.declare({
	object: 'luci.oxidns',
	method: 'core_probe',
	params: [ 'qname', 'qtype', 'addr', 'dial_addr', 'bootstrap', 'outbound', 'timeout', 'limit' ],
	expect: {}
});

var BACKEND_ERRORS = {
	log_read_failed: _('The system log could not be read.'),
	invalid_query: _('Enter a domain name and choose A or AAAA.'),
	temp_unavailable: _('The router could not create a temporary probe file.'),
	dependency_missing: _('A required probe command is missing.'),
	rpc_unavailable: _('The LuCI backend is unavailable.'),
	core_missing: _('The OxiDNS core is not installed.'),
	invalid_address: _('The upstream, dial, bootstrap or outbound value is invalid.'),
	config_unavailable: _('The configuration file could not be read.')
};

var PROBE_STATUS = {
	ok: _('Responded'),
	error: _('Failed'),
	unsupported: _('Not probeable')
};

var CORE_VERDICT = {
	reachable: _('Reachable'),
	unreachable: _('Unreachable'),
	supported: _('Supported'),
	unsupported: _('Unsupported'),
	unstable: _('Unstable'),
	inconclusive: _('Inconclusive'),
	not_applicable: _('Not applicable')
};

/* Display labels shared by the probe tables and their detail dialogs.
 * Every label is an explicit _() literal so both catalogues stay complete. */
var PROBE_LABEL = {
	status: _('Status'),
	forwarder: _('Forwarder'),
	address: _('Address'),
	upstream: _('Upstream'),
	protocol: _('Protocol'),
	serverName: _('Server name'),
	port: _('Port'),
	resolvedIp: _('Resolved IP'),
	resolutionSource: _('Resolution source'),
	serial: _('Serial'),
	serialVerdict: _('Serial verdict'),
	pipeline: _('Pipeline'),
	pipelineVerdict: _('Pipeline verdict'),
	pipelineLatency: _('Pipeline latency'),
	rcode: _('RCode'),
	answer: _('Answer'),
	answerCount: _('Answer count'),
	answerIp: _('Answer IP'),
	ttl: _('TTL'),
	latency: _('Latency'),
	detail: _('Detail'),
	recommendation: _('Recommendation'),
	state: _('State'),
	response: _('Response'),
	scheme: _('Scheme'),
	host: _('Host'),
	via: _('Via'),
	dialAddress: _('Dial address'),
	bootstrap: _('Bootstrap'),
	outbound: _('Outbound profile'),
	usesBootstrap: _('Uses bootstrap'),
	resolutionError: _('Resolution error'),
	domain: _('Domain'),
	type: _('Type'),
	timeoutMs: _('Timeout (ms)'),
	verdict: _('Verdict'),
	totalQueries: _('Total queries'),
	successCount: _('Success count'),
	failureCount: _('Failure count'),
	averageLatency: _('Average latency (ms)'),
	applicable: _('Applicable'),
	concurrency: _('Concurrency'),
	rounds: _('Rounds'),
	timeoutCount: _('Timeout count'),
	mismatchCount: _('Mismatch count'),
	errorCount: _('Error count'),
	errors: _('Errors'),
	summary: _('Summary'),
	connection: _('Connection'),
	probeTarget: _('Probe target'),
	query: _('Query'),
	serialBaseline: _('Serial baseline'),
	pipelineProbe: _('Pipeline probe'),
	coreRecommendation: _('Core recommendation'),
	rawReport: _('Raw report'),
	rawDigOutput: _('Raw dig output'),
	fallback: _('Fallback')
};;

var state = {
	lines: [],
	pending: [],
	rawLines: [],
	renderedLines: [],
	renderedSig: '',
	paused: false,
	followTail: true,
	limit: 300,
	clearBaseline: null,
	clearCursor: 0,
	inFlight: false,
	filters: {
		keyword: '',
		plugin: '',
		qtype: '',
		rcode: ''
	}
};

var FILTER_FIELDS = [ 'plugin', 'qtype', 'rcode' ];

var FIELD_RES = {
	plugin: /(?:^|\s)plugin=(\S+)/,
	qtype: /(?:^|\s)qtype=(\S+)/,
	rcode: /(?:^|\s)rcode=(\S+)/
};

var viewRoot = null;
var pollFn = null;
var pollGeneration = null;
var cleanupGeneration = 0;
var retryTimer = null;
var retryCount = 0;

function isAttached(node) {
	return lifecycle.isAttached(node);
}

function beginRender() {
	cleanupGeneration = lifecycle.beginRender();
	return cleanupGeneration;
}

function addCleanup(fn) {
	lifecycle.addCleanup(fn);
}


function watchView(root) {
	viewRoot = root || null;
	lifecycle.watchView(root);
}

function unregisterPoll() {
	if (pollFn && typeof poll.remove === 'function')
		poll.remove(pollFn);
	pollFn = null;
	pollGeneration = null;
}

function cancelRetry() {
	if (retryTimer !== null) {
		window.clearTimeout(retryTimer);
		retryTimer = null;
	}
	retryCount = 0;
}

function backendMessage(err, fallback) {
	var code = err && err.code;
	if (code && BACKEND_ERRORS[code])
		return BACKEND_ERRORS[code];
	return fallback || _('Operation failed');
}

function showError(message) {
	var node = byId('oxidns-log-error');
	if (!node)
		return;
	node.textContent = message || '';
	node.style.display = message ? 'block' : 'none';
}

function scheduleRetry() {
	cancelRetry();
	if (retryCount >= 4) {
		showError(_('Could not refresh logs. Use Refresh to try again.'));
		return;
	}

	retryCount++;
	showError(_('Could not refresh logs. Retrying...'));
	retryTimer = window.setTimeout(function() {
		retryTimer = null;
		if (isAttached(viewRoot))
			refreshLogs();
	}, Math.min(30000, 1000 * Math.pow(2, retryCount)));
}

function byId(id) {
	return document.getElementById(id);
}

function normalizeLines(result) {
	var lines = result && result.lines;
	return Array.isArray(lines) ? lines : [];
}

/* Convert the core /api/logs JSON body into the plain text lines the view
 * already parses. Each entry is {"timestamp":..,"message":"query_summary ..."};
 * the message is the full INFO line, so keep it verbatim and prefix the time
 * only when it is not already present. */
function coreLogsToResult(body) {
	var entries = body && body.entries;
	if (!Array.isArray(entries))
		return null;
	var lines = [];
	for (var i = 0; i < entries.length; i++) {
		var msg = entries[i] && entries[i].message;
		if (typeof msg != 'string' || !msg.length)
			continue;
		lines.push(msg);
	}
	return { ok: true, source: 'core', lines: lines };
}

function parseCoreLogBody(raw) {
	if (raw == null) return null;
	if (typeof raw == 'object') return coreLogsToResult(raw);
	if (typeof raw != 'string') return null;
	var body;
	try { body = JSON.parse(raw); } catch (e) { return null; }
	return coreLogsToResult(body);
}

/* Preferred log source: the core's own ring via /api/logs. If the core is
 * older, unauthenticated here, or returns no entries, fall back to the
 * existing logread / log.file reader so nothing regresses. */
function fetchLogs() {
	return Promise.resolve(callLogsCore(state.limit)).then(function(res) {
		if (res && res.ok !== false) {
			var converted = parseCoreLogBody(res.body);
			if (converted && converted.lines.length)
				return converted;
		}
		return callLogsRecent(state.limit);
	}, function() {
		return callLogsRecent(state.limit);
	});
}

function extractField(line, field) {
	var match = FIELD_RES[field].exec(line);
	return match ? match[1] : null;
}

function distinctValues(lines, field) {
	var seen = {};
	var values = [];

	for (var i = 0; i < lines.length; i++) {
		var value = extractField(lines[i], field);
		if (value && !seen[value]) {
			seen[value] = true;
			values.push(value);
		}
	}

	return values.sort();
}

function applyFilters(lines) {
	var f = state.filters;
	var keyword = f.keyword.toLowerCase();

	if (!keyword && !f.plugin && !f.qtype && !f.rcode)
		return lines;

	var filtered = [];

	for (var i = 0; i < lines.length; i++) {
		var line = lines[i];
		var keep = true;

		if (keyword && line.toLowerCase().indexOf(keyword) < 0)
			keep = false;

		for (var j = 0; keep && j < FILTER_FIELDS.length; j++) {
			var field = FILTER_FIELDS[j];
			var want = f[field];

			if (want && extractField(line, field) !== want)
				keep = false;
		}

		if (keep)
			filtered.push(line);
	}

	return filtered;
}

/*
 * 以前每次都用 baseline 的每个后缀去比对日志前缀，是 O(n^2)。
 * 现在只保留一个游标：logread 的旧行始终在窗口前部，新行追加在后面，
 * 所以从左到右推进游标即可，单轮 O(n)。
 */
function trimClearedLines(lines) {
	var baseline = state.clearBaseline;
	if (!baseline || !baseline.length)
		return lines;

	var cursor = state.clearCursor || 0;
	var i = 0;

	while (cursor < baseline.length && i < lines.length && baseline[cursor] === lines[i]) {
		cursor++;
		i++;
	}

	state.clearCursor = cursor;

	if (cursor >= baseline.length) {
		state.clearBaseline = null;
		state.clearCursor = 0;
	}
	else if (i === 0) {
		/* 日志轮转 / 清空后 baseline 不再出现在窗口里，直接丢弃 */
		state.clearBaseline = null;
		state.clearCursor = 0;
	}

	return i ? lines.slice(i) : lines;
}

/* 后端每次返回最新 N 行：找出与旧窗口重叠的部分，只追加真正新增的行 */
function mergeRecentLines(prev, next) {
	if (!prev.length || !next.length)
		return (next.length ? next : prev).slice(-state.limit);

	var first = next[0];
	var start = -1;

	for (var i = prev.length - 1; i >= 0 && i >= prev.length - state.limit; i--) {
		if (prev[i] === first) {
			start = i;
			break;
		}
	}

	if (start < 0)
		return next.slice(-state.limit);

	var k = 1;
	while (start + k < prev.length && k < next.length && prev[start + k] === next[k])
		k++;

	return prev.slice(0, start + k).concat(next.slice(k)).slice(-state.limit);
}

function isPrefix(prefix, values) {
	if (prefix.length > values.length)
		return false;

	for (var i = 0; i < prefix.length; i++)
		if (prefix[i] !== values[i])
			return false;

	return true;
}

function afterPaint(fn) {
	if (window.requestAnimationFrame)
		window.requestAnimationFrame(fn);
	else
		window.setTimeout(fn, 0);
}

function isNearBottom(node) {
	return node.scrollHeight - node.scrollTop - node.clientHeight < 24;
}

function scrollLogToBottom() {
	var log = byId('oxidns-log-lines');
	if (log)
		log.scrollTop = log.scrollHeight;
}

function updateFilterSummary(visible) {
	var node = byId('oxidns-log-filter-summary');
	if (!node)
		return;

	var total = state.lines.length;
	var shown = visible.length;

	if (shown === total)
		node.textContent = _('%d lines').format(total);
	else
		node.textContent = _('%d of %d lines').format(shown, total);
}

function renderLines(force) {
	var log = byId('oxidns-log-lines');
	if (!log)
		return;

	var visible = applyFilters(state.lines);
	var sig = visible.join('\n') + '\u0000' + JSON.stringify(state.filters);

	if (!force && sig === state.renderedSig)
		return;

	var shouldFollow = state.followTail || isNearBottom(log);

	/* 大部分刷新只是末尾追加几行：只追加文本节点，不重建整块日志 */
	if (!force && state.renderedLines.length && visible.length > state.renderedLines.length &&
	    isPrefix(state.renderedLines, visible)) {
		for (var i = state.renderedLines.length; i < visible.length; i++)
			log.appendChild(document.createTextNode((i ? '\n' : '') + visible[i]));
	}
	else {
		while (log.firstChild)
			log.removeChild(log.firstChild);
		log.textContent = visible.join('\n');
	}

	state.renderedLines = visible.slice();
	state.renderedSig = sig;
	updateFilterSummary(visible);

	if (shouldFollow) {
		state.followTail = true;
		afterPaint(scrollLogToBottom);
	}
}

/* 只追加新出现的选项，不删已有项，避免过滤下拉框每秒抖动 */
function updateFilterOptions() {
	for (var i = 0; i < FILTER_FIELDS.length; i++) {
		var field = FILTER_FIELDS[i];
		var select = byId('oxidns-log-filter-' + field);
		if (!select)
			continue;

		var values = distinctValues(state.lines, field);
		var existing = {};

		for (var j = 0; j < select.options.length; j++)
			existing[select.options[j].value] = true;

		for (var k = 0; k < values.length; k++) {
			if (!existing[values[k]]) {
				select.appendChild(E('option', { 'value': values[k] }, values[k]));
				existing[values[k]] = true;
			}
		}

		if (state.filters[field] && !existing[state.filters[field]])
			state.filters[field] = '';

		select.value = state.filters[field];
	}
}

function refreshLogs() {
	/* LuCI 的 poll.start() 会在 add() 时立即跑一次 step：那时 render 还没
	 * 返回，map 尚未插入 DOM。若在这里 unregisterPoll() 会把自己从队列里
	 * 删掉，导致轮询永久失效（手动刷新仍可用）。卸载清理由 watchView 的
	 * MutationObserver → runCleanup → addCleanup(unregisterPoll) 负责。 */
	if (!isAttached(viewRoot))
		return Promise.resolve();

	if (state.inFlight)
		return Promise.resolve();

	state.inFlight = true;

	return fetchLogs().then(function(result) {
		state.inFlight = false;

		if (!result || result.ok === false)
			throw result || { code: 'rpc_unavailable' };

		/* 保留最后一次成功读取的内容，错误时不把日志清空 */
		state.rawLines = mergeRecentLines(state.rawLines, normalizeLines(result));
		var lines = trimClearedLines(state.rawLines);

		if (state.paused)
			state.pending = lines;
		else
			state.lines = lines;

		cancelRetry();
		showError('');
		updateFilterOptions();
		renderLines();
	}).catch(function(err) {
		state.inFlight = false;
		showError(backendMessage(err, _('Could not refresh logs.')));
		scheduleRetry();
		console.warn('oxidns logs refresh:', err);
	});
}

function setPaused(paused) {
	state.paused = paused;
	if (!paused && state.pending.length) {
		state.lines = state.pending;
		state.pending = [];
	}
	updatePauseButton();
	renderLines();
}

function togglePaused() {
	return setPaused(!state.paused);
}

function clearLogs() {
	var currentLines = state.paused && state.pending.length
		? state.pending.slice()
		: state.lines.slice();
	var baseline = state.rawLines.length
		? state.rawLines.slice()
		: currentLines;

	if (baseline.length) {
		state.clearBaseline = baseline;
		state.clearCursor = 0;
	}

	state.lines = [];
	state.pending = [];
	state.followTail = true;
	state.renderedLines = [];
	state.renderedSig = '';
	renderLines(true);
}

function resetFilters() {
	state.filters = { keyword: '', plugin: '', qtype: '', rcode: '' };

	var keyword = byId('oxidns-log-filter-keyword');
	if (keyword)
		keyword.value = '';

	for (var i = 0; i < FILTER_FIELDS.length; i++) {
		var select = byId('oxidns-log-filter-' + FILTER_FIELDS[i]);
		if (select)
			select.value = '';
	}

	renderLines(true);
}

function updatePauseButton() {
	var button = byId('oxidns-log-pause-toggle');
	if (!button)
		return;

	button.textContent = state.paused ? _('Resume') : _('Pause');
	button.className = 'btn cbi-button cbi-button-%s'.format(state.paused ? 'positive' : 'neutral');
}

function controlButton(label, handler, style) {
	return E('button', {
		'type': 'button',
		'class': 'btn cbi-button cbi-button-%s'.format(style || 'neutral'),
		'click': function(ev) {
			ev.preventDefault();
			return handler();
		}
	}, label);
}

function filterLabel(text) {
	return E('span', {
		'style': 'align-self: center; color: #888; font-size: 12px; white-space: nowrap;'
	}, text);
}

function filterBar() {
	var keywordInput = E('input', {
		'id': 'oxidns-log-filter-keyword',
		'class': 'cbi-input-text',
		'type': 'text',
		'placeholder': _('Keyword (qname, domain, text...)'),
		'style': 'flex: 1 1 220px; min-width: 180px;',
		'input': function(ev) {
			state.filters.keyword = ev.target.value;
			renderLines();
		}
	});

	var bar = E('div', {
		'style': 'display: flex; flex-wrap: wrap; gap: .5em; margin-bottom: .75em;'
	}, [ keywordInput ]);

	var fieldLabels = {
		plugin: _('Plugin'),
		qtype: _('QType'),
		rcode: _('RCode')
	};

	for (var i = 0; i < FILTER_FIELDS.length; i++) {
		(function(field) {
			bar.appendChild(filterLabel(fieldLabels[field]));
			bar.appendChild(E('select', {
				'id': 'oxidns-log-filter-' + field,
				'class': 'cbi-input-select',
				'style': 'max-width: 180px;',
				'change': function(ev) {
					state.filters[field] = ev.target.value;
					renderLines();
				}
			}, E('option', { 'value': '' }, _('All'))));
		})(FILTER_FIELDS[i]);
	}

	/* Keyword search only sees the loaded window. A busy resolver can push a
	 * blocked query out of 100 lines within seconds, so let the operator
	 * widen the window instead of concluding the query was not logged. */
	var limitSel = E('select', {
		'id': 'oxidns-log-limit',
		'class': 'cbi-input-select',
		'style': 'max-width: 110px;',
		'change': function(ev) {
			state.limit = parseInt(ev.target.value, 10) || 300;
			state.rawLines = state.rawLines.slice(-state.limit);
			renderLines();
			refreshLogs();
		}
	}, [
		E('option', { 'value': '100' }, '100'),
		E('option', { 'value': '300' }, '300'),
		E('option', { 'value': '1000' }, '1000')
	]);
	limitSel.value = String(state.limit);
	bar.appendChild(filterLabel(_('Rows')));
	bar.appendChild(limitSel);

	bar.appendChild(controlButton(_('Reset'), resetFilters, 'neutral'));

	return bar;
}

function probeValue(id) {
	var node = document.getElementById(id);
	return node && node.value ? node.value : '';
}

function probeText(id, value) {
	var node = document.getElementById(id);
	if (node)
		node.textContent = value || '';
}

function probeCell(text, style) {
	return E('div', { 'class': 'td left', 'style': style || null }, text || '');
}

/* Clickable probe row: opens the same detail dialog that the removed button
 * used to trigger. Keyboard activation keeps the row accessible. */
function probeRow(cells, onOpen, title) {
	var attrs = {
		'class': 'tr oxidns-cp__row-clickable',
		'tabindex': 0,
		'click': function(ev) {
			ev.preventDefault();
			onOpen(ev.currentTarget);
		},
		'keydown': function(ev) {
			if (ev.key === 'Enter' || ev.key === ' ' || ev.keyCode === 13 || ev.keyCode === 32) {
				ev.preventDefault();
				onOpen(ev.currentTarget);
			}
		}
	};
	if (title)
		attrs.title = title;
	return E('div', attrs, cells);
}

function renderProbeResults(result) {
	var host = document.getElementById('oxidns-upstream-results');
	if (!host)
		return;
	host.textContent = '';
	if (!result || result.ok === false) {
		probeText('oxidns-upstream-status', backendMessage(result, _('Upstream probe failed')));
		return;
	}
	if (!result.upstreams || !result.upstreams.length) {
		probeText('oxidns-upstream-status', _('No upstream servers were found in config.yaml.'));
		return;
	}
	var summary = _('Probed %s upstreams for %s %s').format(
		String(result.total || result.upstreams.length), result.qname, result.qtype);
	if (result.truncated)
		summary += ' ' + _('Only the first 12 are shown.');
	probeText('oxidns-upstream-status', summary);

	var rows = [E('div', { 'class': 'tr cbi-section-table-titles' }, [
		probeCell(PROBE_LABEL.forwarder),
		probeCell(PROBE_LABEL.upstream),
		probeCell(PROBE_LABEL.state),
		probeCell(PROBE_LABEL.response),
		probeCell(PROBE_LABEL.ttl),
		probeCell(PROBE_LABEL.latency),
		probeCell(PROBE_LABEL.detail)
	])];
	result.upstreams.forEach(function(item) {
		var color = item.status === 'ok' ? '#2f6b4f'
			: item.status === 'error' ? '#a32d2d' : '#9a5b00';
		var answer = item.answer || item.rcode || '';
		var latency = item.latency_ms ? '%s ms'.format(item.latency_ms) : '';
		rows.push(probeRow([
			probeCell(item.tag || ''),
			probeCell(item.addr || ''),
			probeCell(PROBE_STATUS[item.status] || item.status, 'color: ' + color),
			probeCell(answer),
			probeCell(item.ttl || ''),
			probeCell(latency),
			probeCell(item.detail || '')
		], function(row) {
			openProbeDetail(_('Upstream probe details'), item.tag || item.addr || '',
				digDetailContent(item), row);
		}, item.detail || ''));
	});
	host.appendChild(E('div', { 'class': 'table cbi-section-table' }, rows));
}

function runUpstreamProbe() {
	probeText('oxidns-upstream-status', _('Probing upstreams...'));
	var host = document.getElementById('oxidns-upstream-results');
	if (host)
		host.textContent = '';
	return Promise.resolve(callUpstreamProbe(
		probeValue('oxidns-upstream-qname') || 'example.com',
		probeValue('oxidns-upstream-qtype') || 'A'
	)).then(renderProbeResults).catch(function(err) {
		renderProbeResults({ ok: false, code: err && err.code });
	});
}

function coreVerdict(value) {
	return CORE_VERDICT[value] || value || '';
}

function coreDetailContent(item) {
	var rep = item.report && typeof item.report === 'object' ? item.report : {};
	var out = [];
	var currentSection = null;
	function append(node) {
		if (currentSection)
			currentSection.appendChild(node);
		else
			out.push(node);
	}
	function section(title) {
		currentSection = E('section', { 'class': 'oxidns-cp-modal__section' }, [
			E('h5', { 'class': 'oxidns-cp-modal__section-title' }, title)
		]);
		out.push(currentSection);
	}
	function kv(label, value) {
		if (value === null || value === undefined || value === '')
			return;
		append(E('div', { 'class': 'oxidns-cp-modal__kv' }, [
			E('span', { 'class': 'oxidns-cp-modal__key' }, label),
			E('span', { 'class': 'oxidns-cp-modal__mono' }, String(value))
		]));
	}
	function str(v) {
		return (v === null || v === undefined) ? '' : String(v);
	}
	function flag(v) {
		return (v === null || v === undefined) ? '' : (v ? 'true' : 'false');
	}
	function joinList(value) {
		if (Array.isArray(value))
			return value.join(', ');
		return (value === null || value === undefined) ? '' : String(value);
	}
	function resultLines(stage) {
		var list = (stage && Array.isArray(stage.results)) ? stage.results : [];
		list.forEach(function(r, i) {
			var parts = [
				'index=' + str(r.index), 'qname=' + str(r.query_name),
				'qid=' + str(r.query_id), 'ok=' + str(r.ok),
				'latency=' + str(r.latency_ms) + 'ms',
				'response_id=' + str(r.response_id),
				'rcode=' + str(r.rcode), 'answers=' + str(r.answer_count),
				'AA=' + str(r.authoritative) + ' TC=' + str(r.truncated) +
					' RA=' + str(r.recursion_available),
				'error_kind=' + str(r.error_kind), 'error=' + str(r.error)
			];
			append(E('div', {
				'class': 'oxidns-cp-modal__mono oxidns-cp-modal__result'
			}, '#%s %s'.format(i + 1, parts.join(' · '))));
		});
		kv(PROBE_LABEL.errors, joinList(stage && stage.errors));
	}

	/* The core JSON report is optional (a failed probe may only have the
	 * summary). Show every top-level field even when the report is empty. */
	section(PROBE_LABEL.summary);
	kv(PROBE_LABEL.status, item.status);
	kv(PROBE_LABEL.forwarder, item.tag);
	kv(PROBE_LABEL.address, item.addr);
	kv(PROBE_LABEL.protocol, item.protocol);
	kv(PROBE_LABEL.serverName, item.server_name);
	kv(PROBE_LABEL.port, item.port);
	kv(PROBE_LABEL.resolvedIp, item.resolved_ip);
	kv(PROBE_LABEL.resolutionSource, item.resolution_source);
	kv(PROBE_LABEL.serialVerdict, item.serial_verdict);
	kv(PROBE_LABEL.pipelineVerdict, item.pipeline_verdict);
	kv(PROBE_LABEL.rcode, item.rcode);
	kv(PROBE_LABEL.answerCount, item.answer_count);
	kv(PROBE_LABEL.answerIp, joinList(item.answer_ips));
	kv(PROBE_LABEL.ttl, item.answer_ttl);
	kv(PROBE_LABEL.latency, item.latency_ms);
	kv(PROBE_LABEL.pipelineLatency, item.pipeline_latency_ms);
	kv(PROBE_LABEL.detail, item.detail);

	section(PROBE_LABEL.connection);
	kv(PROBE_LABEL.dialAddress, item.dial_addr);
	kv(PROBE_LABEL.bootstrap, item.bootstrap);
	kv(PROBE_LABEL.outbound, item.outbound);
	if (item.fallback_dial)
		kv(PROBE_LABEL.fallback, _('Timed out with dial_addr %s; retried without the pinned IP.')
			.format(item.fallback_dial));

	var target = rep.target || {};
	section(PROBE_LABEL.probeTarget);
	kv(PROBE_LABEL.address, target.address || item.addr);
	kv(PROBE_LABEL.protocol, target.protocol || item.protocol);
	kv(PROBE_LABEL.serverName, target.server_name || item.server_name);
	kv(PROBE_LABEL.port, target.port || item.port);
	kv(PROBE_LABEL.resolvedIp, target.resolved_ip || item.resolved_ip);
	kv(PROBE_LABEL.resolutionSource, target.resolution_source || item.resolution_source);
	kv(PROBE_LABEL.usesBootstrap, flag(target.uses_bootstrap));
	kv(PROBE_LABEL.resolutionError, target.resolution_error);

	var query = rep.query || {};
	section(PROBE_LABEL.query);
	kv(PROBE_LABEL.domain, query.qname);
	kv(PROBE_LABEL.type, query.qtype);
	kv(PROBE_LABEL.timeoutMs, rep.timeout_ms);

	var serial = rep.serial || {};
	section(PROBE_LABEL.serialBaseline);
	kv(PROBE_LABEL.verdict, serial.verdict || item.serial_verdict);
	kv(PROBE_LABEL.totalQueries, str(serial.total_queries));
	kv(PROBE_LABEL.successCount, str(serial.success_count));
	kv(PROBE_LABEL.failureCount, str(serial.failure_count));
	kv(PROBE_LABEL.averageLatency, str(serial.average_latency_ms));
	resultLines(serial);

	var pipe = rep.pipeline || {};
	section(PROBE_LABEL.pipelineProbe);
	kv(PROBE_LABEL.verdict, pipe.verdict || item.pipeline_verdict);
	kv(PROBE_LABEL.applicable, flag(pipe.applicable));
	kv(PROBE_LABEL.concurrency, str(pipe.concurrency));
	kv(PROBE_LABEL.rounds, str(pipe.rounds));
	kv(PROBE_LABEL.totalQueries, str(pipe.total_queries));
	kv(PROBE_LABEL.successCount, str(pipe.success_count));
	kv(PROBE_LABEL.timeoutCount, str(pipe.timeout_count));
	kv(PROBE_LABEL.mismatchCount, str(pipe.mismatch_count));
	kv(PROBE_LABEL.errorCount, str(pipe.error_count));
	kv(PROBE_LABEL.averageLatency, str(pipe.average_latency_ms));
	resultLines(pipe);

	section(PROBE_LABEL.coreRecommendation);
	kv(PROBE_LABEL.recommendation, rep.recommendation || item.recommendation);

	section(PROBE_LABEL.rawReport);
	append(E('pre', { 'class': 'oxidns-cp-modal__raw' }, JSON.stringify(rep, null, 2)));
	return out;
}

var activeCoreDetail = null;
var CORE_DETAIL_FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

function closeCoreDetail() {
	if (!activeCoreDetail)
		return;

	var modal = activeCoreDetail;
	activeCoreDetail = null;
	if (modal.keyHandler)
		document.removeEventListener('keydown', modal.keyHandler, true);
	/* An empty inline style is the normal case; treating it as "unset" would
	 * leave overflow:hidden behind and make the whole page unscrollable. */
	if (typeof modal.prevOverflow === 'string')
		document.body.style.overflow = modal.prevOverflow;
	if (modal.prevFocus && modal.prevFocus.focus && document.body.contains(modal.prevFocus))
		modal.prevFocus.focus();
	if (modal.root.parentNode)
		modal.root.parentNode.removeChild(modal.root);
}

function openProbeDetail(title, subtitle, content, trigger) {
	closeCoreDetail();

	var titleId = 'oxidns-probe-detail-title';
	var closeButton = E('button', {
		'type': 'button',
		'class': 'btn cbi-button cbi-button-neutral',
		'click': function(ev) { ev.preventDefault(); closeCoreDetail(); }
	}, _('Close'));

	var dialog = E('div', {
		'class': 'oxidns-cp-modal',
		'role': 'dialog',
		'aria-modal': 'true',
		'aria-labelledby': titleId,
		'tabindex': '-1'
	}, [
		E('div', { 'class': 'oxidns-cp-modal__head' }, [
			E('div', { 'class': 'oxidns-cp-modal__title' }, [
				E('span', { 'id': titleId }, title),
				E('span', { 'class': 'oxidns-cp-modal__sub' }, subtitle || '')
			]),
			closeButton
		]),
		E('div', { 'class': 'oxidns-cp-modal__body' }, content)
	]);

	/* The backdrop is appended to document.body, outside the view root that
	 * carries .oxidns-ui. Both classes live on this same element, so the
	 * backdrop rule in styles.js must be the compound selector
	 * `.oxidns-ui.oxidns-cp-modal-backdrop` for position:fixed/centering to
	 * apply, while its .oxidns-ui class scopes the descendant
	 * `.oxidns-cp-modal__*` rules and design tokens inside the dialog. */
	var backdrop = E('div', {
		'class': 'oxidns-ui oxidns-cp-modal-backdrop',
		'click': function(ev) {
			if (ev.target === backdrop)
				closeCoreDetail();
		}
	}, dialog);

	var keyHandler = function(ev) {
		if (!activeCoreDetail)
			return;

		if (ev.key === 'Escape' || ev.keyCode === 27) {
			ev.preventDefault();
			ev.stopPropagation();
			closeCoreDetail();
			return;
		}

		if (ev.key !== 'Tab')
			return;

		var nodes = Array.prototype.slice.call(dialog.querySelectorAll(CORE_DETAIL_FOCUSABLE)).filter(function(node) {
			return node.offsetParent !== null || node === document.activeElement;
		});

		if (!nodes.length) {
			ev.preventDefault();
			dialog.focus();
			return;
		}

		var first = nodes[0];
		var last = nodes[nodes.length - 1];
		if (!dialog.contains(document.activeElement)) {
			ev.preventDefault();
			(ev.shiftKey ? last : first).focus();
		}
		else if (ev.shiftKey && document.activeElement === first) {
			ev.preventDefault();
			last.focus();
		}
		else if (!ev.shiftKey && document.activeElement === last) {
			ev.preventDefault();
			first.focus();
		}
	};

	activeCoreDetail = {
		root: backdrop,
		keyHandler: keyHandler,
		prevFocus: trigger,
		prevOverflow: document.body.style.overflow
	};
	document.body.style.overflow = 'hidden';
	document.addEventListener('keydown', keyHandler, true);
	document.body.appendChild(backdrop);
	closeButton.focus();
}

function openCoreDetail(item, trigger) {
	openProbeDetail(_('Core probe details'), item.tag || item.addr || '',
		coreDetailContent(item), trigger);
}

function digDetailContent(item) {
	var out = [];
	var currentSection = null;
	function append(node) {
		if (currentSection)
			currentSection.appendChild(node);
		else
			out.push(node);
	}
	function section(title) {
		currentSection = E('section', { 'class': 'oxidns-cp-modal__section' }, [
			E('h5', { 'class': 'oxidns-cp-modal__section-title' }, title)
		]);
		out.push(currentSection);
	}
	function kv(label, value) {
		if (value === null || value === undefined || value === '')
			return;
		append(E('div', { 'class': 'oxidns-cp-modal__kv' }, [
			E('span', { 'class': 'oxidns-cp-modal__key' }, label),
			E('span', { 'class': 'oxidns-cp-modal__mono' }, String(value))
		]));
	}

	section(PROBE_LABEL.upstream);
	kv(PROBE_LABEL.forwarder, item.tag);
	kv(PROBE_LABEL.address, item.addr);
	kv(PROBE_LABEL.scheme, item.scheme);
	kv(PROBE_LABEL.host, item.host);
	kv(PROBE_LABEL.port, item.port);
	kv(PROBE_LABEL.bootstrap, item.bootstrap);
	kv(PROBE_LABEL.dialAddress, item.dial_addr);
	kv(PROBE_LABEL.via, item.via);

	section(PROBE_LABEL.response);
	kv(PROBE_LABEL.state, PROBE_STATUS[item.status] || item.status);
	kv(PROBE_LABEL.rcode, item.rcode);
	kv(PROBE_LABEL.answer, item.answer);
	kv(PROBE_LABEL.ttl, item.ttl);
	kv(PROBE_LABEL.latency, item.latency_ms);
	kv(PROBE_LABEL.detail, item.detail);

	section(PROBE_LABEL.rawDigOutput);
	append(E('pre', { 'class': 'oxidns-cp-modal__raw' }, item.raw || '—'));
	return out;
}

function renderCoreProbeResults(result) {
	var host = document.getElementById('oxidns-core-probe-results');
	if (!host)
		return;
	host.textContent = '';
	if (!result || result.ok === false) {
		probeText('oxidns-core-probe-status', backendMessage(result, _('Core probe failed')));
		return;
	}
	if (!result.upstreams || !result.upstreams.length) {
		probeText('oxidns-core-probe-status', _('No upstream servers were found in config.yaml.'));
		return;
	}
	var summary = _('Probed %s upstreams with the core (%s / %s).').format(
		String(result.total || result.upstreams.length), result.qname, result.qtype);
	if (result.truncated)
		summary += ' ' + _('Only the first %s are shown.').format(String(result.limit || 12));
	probeText('oxidns-core-probe-status', summary);

	var rows = [E('div', { 'class': 'tr cbi-section-table-titles' }, [
		probeCell(PROBE_LABEL.forwarder),
		probeCell(PROBE_LABEL.upstream),
		probeCell(PROBE_LABEL.protocol),
		probeCell(PROBE_LABEL.serial),
		probeCell(PROBE_LABEL.pipeline),
		probeCell(_('Rcode/Answers')),
		probeCell(PROBE_LABEL.resolvedIp),
		probeCell(PROBE_LABEL.answerIp),
		probeCell(PROBE_LABEL.ttl),
		probeCell(PROBE_LABEL.latency)
	])];
	result.upstreams.forEach(function(item) {
		var color = item.status === 'ok' ? '#2f6b4f'
			: item.status === 'error' ? '#a32d2d' : '#9a5b00';
		var pipeline = coreVerdict(item.pipeline_verdict);
		if (item.pipeline_success && item.pipeline_total)
			pipeline += ' (%s/%s)'.format(item.pipeline_success, item.pipeline_total);
		var rcode = item.rcode || '';
		if (item.answer_count)
			rcode = (rcode ? rcode + ' / ' : '') + item.answer_count;
		var resolved = item.resolved_ip || '';
		if (item.resolution_source)
			resolved = (resolved ? resolved + ' ' : '') + '(' + item.resolution_source + ')';
		var ips = item.answer_ips || [];
		var answer = ips.length ? ips.slice(0, 2).join(', ') +
			(ips.length > 2 ? ' (+%s)'.format(ips.length - 2) : '') : '—';
		var latency = item.latency_ms ? '%s ms'.format(item.latency_ms) : '';
		if (item.pipeline_latency_ms)
			latency = (latency ? latency + ' / ' : '') + '%s ms'.format(item.pipeline_latency_ms);
		var detail = item.detail || item.recommendation || '';
		if (item.pipeline_timeouts && item.pipeline_timeouts !== '0')
			detail = (detail ? detail + '; ' : '') +
				_('%s pipeline timeouts').format(item.pipeline_timeouts);
		if (item.pipeline_mismatches && item.pipeline_mismatches !== '0')
			detail = (detail ? detail + '; ' : '') +
				_('%s pipeline mismatches').format(item.pipeline_mismatches);
		rows.push(probeRow([
			probeCell(item.tag || ''),
			probeCell(item.addr || ''),
			probeCell(item.protocol || ''),
			probeCell(coreVerdict(item.serial_verdict), 'color: ' + color),
			probeCell(pipeline),
			probeCell(rcode),
			probeCell(resolved),
			probeCell(answer),
			probeCell(item.answer_ttl || '—'),
			probeCell(latency)
		], function(row) {
			openCoreDetail(item, row);
		}, detail));
	});
	host.appendChild(E('div', { 'class': 'table cbi-section-table' }, rows));
}

function runCoreProbe() {
	probeText('oxidns-core-probe-status', _('Probing with the core...'));
	var host = document.getElementById('oxidns-core-probe-results');
	if (host)
		host.textContent = '';
	return Promise.resolve(callCoreProbe(
		probeValue('oxidns-core-qname') || 'example.com',
		probeValue('oxidns-core-qtype') || 'A',
		probeValue('oxidns-core-addr'),
		probeValue('oxidns-core-dial'),
		probeValue('oxidns-core-bootstrap'),
		probeValue('oxidns-core-outbound'),
		probeValue('oxidns-core-timeout') || '5s',
		Number(probeValue('oxidns-core-limit')) || 12
	)).then(renderCoreProbeResults).catch(function(err) {
		renderCoreProbeResults({ ok: false, code: err && err.code });
	});
}

/* Styles for the probe live in view.oxidns.styles with the rest of the UI. */

/* Enter in any probe field runs the probe for that block, matching its button. */
function probeEnter(runner) {
	return function(ev) {
		if (!runner || ev.isComposing || ev.keyCode === 229 || ev.key !== 'Enter')
			return;
		ev.preventDefault();
		return runner();
	};
}

function coreProbeInput(id, value, placeholder, onEnter) {
	var attrs = { 'id': id, 'class': 'cbi-input-text oxidns-cp__input', 'type': 'text' };
	if (value)
		attrs.value = value;
	if (placeholder)
		attrs.placeholder = placeholder;
	if (onEnter)
		attrs.keydown = probeEnter(onEnter);

	return E('input', attrs);
}

function coreProbeSelect(id, options, selected, onEnter) {
	var nodes = options.map(function(opt) {
		var attrs = { 'value': opt[0] };
		if (opt[0] === selected)
			attrs.selected = 'selected';

		return E('option', attrs, opt[1]);
	});
	var attrs = { 'id': id, 'class': 'cbi-input-select oxidns-cp__input' };
	if (onEnter)
		attrs.keydown = probeEnter(onEnter);

	return E('select', attrs, nodes);
}

function coreProbeField(id, label, control, hint, full) {
	var kids = [
		E('label', { 'class': 'oxidns-cp__label', 'for': id }, label),
		control
	];
	if (hint)
		kids.push(E('small', { 'class': 'oxidns-cp__hint' }, hint));

	return E('div', {
		'class': 'oxidns-cp__field' + (full ? ' oxidns-cp__field--full' : '')
	}, kids);
}

function coreProbeGroup(title, fields) {
	return E('section', { 'class': 'oxidns-cp__group' }, [
		E('h4', { 'class': 'oxidns-cp__group-title' }, title),
		E('div', { 'class': 'oxidns-cp__fields' }, fields)
	]);
}

function coreProbeActions(meta, id, label, click) {
	return E('div', { 'class': 'oxidns-cp__actions' }, [
		E('p', { 'class': 'oxidns-cp__meta' },
			meta + ' ' + _('Press Enter in any field to run.')),
		E('button', {
			'id': id,
			'type': 'button',
			'class': 'btn cbi-button cbi-button-action',
			'click': click
		}, label)
	]);
}

return view.extend({
	load: function() {
		return Promise.resolve({
			ok: true,
			source: _('logread'),
			lines: []
		});
	},

	render: function(initial) {
		styles.inject();
		state.lines = normalizeLines(initial);
		state.pending = [];
		state.rawLines = state.lines.slice();
		state.renderedLines = [];
		state.renderedSig = '';
		state.paused = false;
		state.followTail = true;
		state.clearBaseline = null;
		state.clearCursor = 0;
		state.inFlight = false;
		state.filters = { keyword: '', plugin: '', qtype: '', rcode: '' };

		beginRender();
		var renderGeneration = cleanupGeneration;
		addCleanup(function() {
			if (pollGeneration === renderGeneration)
				unregisterPoll();
		});
		addCleanup(cancelRetry);
		addCleanup(closeCoreDetail);

		var map = E('div', { 'class': 'cbi-map' }, [
			E('h3', { 'id': 'core-probe', 'class': 'oxidns-cp__heading' }, _('Core probe (full)')),
			E('div', { 'class': 'cbi-map-descr' },
				_('Probe upstreams with the OxiDNS core. Serial and pipeline verdicts, resolved and answer IPs, RCODE, latency and the core recommendation are reported together.')),
			E('div', { 'class': 'cbi-section' }, [
				E('div', { 'class': 'oxidns-cp' }, [
					E('div', { 'class': 'oxidns-cp__form' }, [
						coreProbeGroup(_('Query'), [
							coreProbeField('oxidns-core-qname', _('Domain'),
								coreProbeInput('oxidns-core-qname', 'example.com', null, runCoreProbe)),
							coreProbeField('oxidns-core-qtype', _('Type'),
								coreProbeSelect('oxidns-core-qtype', [['A', 'A'], ['AAAA', 'AAAA']], 'A', runCoreProbe))
						]),
						coreProbeGroup(_('Probe target'), [
							coreProbeField('oxidns-core-addr', _('Upstream address'),
								coreProbeInput('oxidns-core-addr', null,
									_('Empty: probe every upstream in config.yaml'), runCoreProbe),
								_('Leave empty to probe every upstream in config.yaml.'), true)
						]),
						coreProbeGroup(_('Connection'), [
							coreProbeField('oxidns-core-dial', _('Dial address (optional)'),
								coreProbeInput('oxidns-core-dial', null, null, runCoreProbe)),
							coreProbeField('oxidns-core-bootstrap', _('Bootstrap (optional)'),
								coreProbeInput('oxidns-core-bootstrap', null, null, runCoreProbe)),
							coreProbeField('oxidns-core-outbound', _('Outbound profile (optional)'),
								coreProbeInput('oxidns-core-outbound', null, null, runCoreProbe),
								_('Overrides config.yaml for this run.'), true)
						]),
						coreProbeGroup(_('Run settings'), [
							coreProbeField('oxidns-core-timeout', _('Query timeout'),
								coreProbeSelect('oxidns-core-timeout', [
									['2s', '2 s'], ['5s', '5 s'], ['10s', '10 s'], ['20s', '20 s']
								], '5s', runCoreProbe)),
							coreProbeField('oxidns-core-limit', _('Max upstreams'),
								coreProbeSelect('oxidns-core-limit', [['8', '8'], ['12', '12'], ['24', '24']],
									'12', runCoreProbe),
								_('Applies when probing config.yaml upstreams.'))
						])
					]),
					coreProbeActions(
						_('Reports serial and pipeline verdicts, answer IPs, RCODE, latency and the core recommendation.'),
						'oxidns-core-run', _('Run core probe'),
						function(ev) { ev.preventDefault(); return runCoreProbe(); }),
					E('div', {
						'id': 'oxidns-core-probe-status',
						'class': 'oxidns-cp__status',
						'aria-live': 'polite'
					}),
					E('div', { 'id': 'oxidns-core-probe-results', 'class': 'oxidns-cp__results' })
				])
			]),
			E('h3', { 'id': 'upstream-probe', 'class': 'oxidns-cp__heading' }, _('Upstream probe')),
			E('div', { 'class': 'cbi-map-descr' },
				_('Read every forward upstream from config.yaml and query it directly. UDP, TCP, DoT and DoH show answers, TTL and latency; DoQ and DoH3 are probed by the OxiDNS core itself, which reports the verdict, answer count and latency.')),
			E('div', { 'class': 'cbi-section' }, [
				E('div', { 'class': 'oxidns-cp' }, [
					E('div', { 'class': 'oxidns-cp__form' }, [
						coreProbeGroup(_('Query'), [
							coreProbeField('oxidns-upstream-qname', _('Domain'),
								coreProbeInput('oxidns-upstream-qname', 'example.com', null, runUpstreamProbe)),
							coreProbeField('oxidns-upstream-qtype', _('Type'),
								coreProbeSelect('oxidns-upstream-qtype', [['A', 'A'], ['AAAA', 'AAAA']],
									'A', runUpstreamProbe))
						])
					]),
					coreProbeActions(
						_('Reads the forward upstreams from config.yaml and queries each one directly.'),
						'oxidns-upstream-run', _('Probe upstreams'),
						function(ev) { ev.preventDefault(); return runUpstreamProbe(); }),
					E('div', {
						'id': 'oxidns-upstream-status',
						'class': 'oxidns-cp__status',
						'aria-live': 'polite'
					}),
					E('div', { 'id': 'oxidns-upstream-results', 'class': 'oxidns-cp__results' })
				])
			]),
			E('h3', { 'id': 'live-log' }, _('Live log')),
			E('div', { 'class': 'cbi-section' }, [
				E('div', {
					'class': 'cbi-button-row',
					'style': 'display: flex; flex-wrap: wrap; gap: .5em; margin-bottom: 1em;'
				}, [
					E('button', {
						'id': 'oxidns-log-pause-toggle',
						'type': 'button',
						'class': 'btn cbi-button cbi-button-neutral',
						'click': function(ev) {
							ev.preventDefault();
							return togglePaused();
						}
					}, _('Pause')),
					controlButton(_('Refresh'), refreshLogs, 'action'),
					controlButton(_('Clear'), clearLogs, 'negative'),
					E('span', {
						'id': 'oxidns-log-filter-summary',
						'aria-live': 'polite',
						'style': 'align-self: center; margin-left: auto; color: #888; font-size: 12px;'
					}, '')
				]),
				E('div', {
					'id': 'oxidns-log-error',
					'class': 'alert-message error',
					'aria-live': 'polite',
					'style': 'margin-bottom: .75em; display: none;'
				}),
				filterBar(),
				E('pre', {
					'id': 'oxidns-log-lines',
					'aria-label': _('OxiDNS log output'),
					'role': 'log',
					'scroll': function(ev) {
						state.followTail = isNearBottom(ev.target);
					},
					'style': 'min-height: 560px; max-height: 72vh; overflow: auto; margin-top: .25em; padding: 1em; background: #111; color: #ddd; white-space: pre-wrap; overflow-wrap: anywhere;'
				}, state.lines.join('\n'))
			])
		]);

		watchView(map);

		/* LuCI 在 render 返回后才把 map 插入 DOM，而 poll.add() 会立即
		 * step 一次；所以注册与首帧都推迟到挂载之后。 */
		window.setTimeout(function() {
			if (renderGeneration !== cleanupGeneration || !isAttached(viewRoot))
				return;
			unregisterPoll();
			pollFn = refreshLogs;
			pollGeneration = renderGeneration;
			/* 3s cadence: 1s hammered rpcd + the core /api/logs once per second
			 * for a diagnostics page that is rarely watched. Manual Refresh
			 * still polls immediately. */
			poll.add(pollFn, 3);
			refreshLogs();
		}, 0);

		return shell.wrap('logs', styles.scope(map));
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
