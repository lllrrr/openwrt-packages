'require view';
'require rpc';
'require ui';
'require view.oxidns.shell as shell';
'require view.oxidns.tabs as tabs';
'require view.oxidns.styles as styles';
'require view.oxidns.modal as modal';
'require view.oxidns.parts.plugins as pluginsPanel';
'require view.oxidns.parts.records as recordsPanel';

/*
 * OxiDNS metrics dashboard.
 *
 * All data comes from the LuCI rpcd proxy methods, which read the core API
 * with a 0600 credential file. Nothing here talks to the core directly and
 * no credentials reach the browser.
 *
 * Two data channels are used:
 *   - recorder JSON stats  : query totals, latency, routing shares, domains
 *   - Prometheus text      : upstream/cache/server counters the recorder
 *                            does not expose (also fetched by rpcd)
 *
 * Shared口径s are aggregated once in rpcd's `stats_summary` (5s cache) and
 * consumed here as one JSON document: cache instance folding, region shares,
 * cumulative counters, blocked ads/security split and per-upstream numbers.
 * The local parsing functions remain as a fallback when the summary RPC is
 * unavailable, so older backends still render correctly.
 */

var callSnapshot = rpc.declare({
	object: 'luci.oxidns', method: 'metrics_snapshot', params: [], expect: { '': {} }
});
/* P3-4: server-side口径 summary (cache folding + region shares). The browser
 * passes the selected window so the server aggregates /stats/plugins over the
 * exact same range as the other overview panels. When the backend provides a
 * valid document the browser renders those口径 from it instead of re-parsing
 * Prometheus on every client; otherwise load() leaves data.summary unset and
 * the local functions below are the fallback. */
var callSummary = rpc.declare({
	object: 'luci.oxidns', method: 'stats_summary', params: ['since_ms', 'until_ms'], expect: { '': {} }
});
var callStats = rpc.declare({
	object: 'luci.oxidns', method: 'recorder_stats',
	params: ['kind', 'since_ms', 'until_ms', 'bucket', 'buckets', 'limit'],
	expect: { '': {} }
});
var callRecords = rpc.declare({
	object: 'luci.oxidns', method: 'recorder_records',
	params: ['limit', 'cursor', 'qname', 'qtype', 'rcode', 'status', 'qname_exact', 'client_ip'],
	expect: { '': {} }
});
var callPluginGet = rpc.declare({
	object: 'luci.oxidns', method: 'plugin_api_get',
	params: ['action', 'tag', 'sub', 'cursor', 'limit', 'qname', 'answer_ip', 'record_type', 'status', 'include_expired'],
	expect: {}
});
var callPluginMutate = rpc.declare({
	object: 'luci.oxidns', method: 'plugin_api_mutate',
	params: ['action', 'tag', 'sub', 'mode', 'index', 'rules_text', 'qname', 'answer_ip', 'ids'],
	expect: {}
});
var callConfigRead = rpc.declare({
	object: 'luci.oxidns', method: 'config_read', params: [], expect: {}
});
var callDetail = rpc.declare({
	object: 'luci.oxidns', method: 'recorder_record_detail', params: ['id'], expect: { '': {} }
});
var callStatus = rpc.declare({
	object: 'luci.oxidns', method: 'status', params: [], expect: {}
});


/* All OxiDNS view CSS is injected once from view.oxidns.styles. */
styles.inject();

var DAY_MS = 86400000;

/* Window-level event bus. Register each window listener exactly once. Each
 * event holds a SINGLE replaceable handler, never a growing array: pushing a
 * handler on every render leaked old DOM/closures and let detached panels
 * react to later filter clicks. The current owner installs itself and clears
 * its handler on cleanup. */
var EVENTS = { 'range': null, 'recordFilter': null };
if (typeof window !== 'undefined') {
	window.addEventListener('oxidns-range-change', function(ev) {
		if (EVENTS.range)
			EVENTS.range(ev);
	});
	window.addEventListener('oxidns-record-filter', function(ev) {
		if (EVENTS.recordFilter)
			EVENTS.recordFilter(ev);
	});
}

var ROUTING = [
	{ tag: 'log_cn_geo_req',     name: _('CN request (geosite hit)'), color: 1 },
	{ tag: 'log_cache_cn',       name: _('CN cache'),            color: 2 },
	{ tag: 'log_cache_abroad',   name: _('Abroad cache'),            color: 3 },
	{ tag: 'log_abroad_req',     name: _('Abroad request'),            color: 4 },
	{ tag: 'log_cn_learned_req', name: _('CN request (learned)'),   color: 5 },
	{ tag: 'log_local',          name: _('Local answer'),            color: 6 },
	{ tag: 'log_internal',       name: _('Internal group'),              color: 7 },
	{ tag: 'log_cache_internal', name: _('Internal cache'),            color: 8 },
	{ tag: 'log_blocked',        name: _('Block'),                color: 9 },
	{ tag: 'log_security',       name: _('Security block'),            color: 9 }
];
var EXTRA_TAGS = { 'log_outbound2cn': _('Outbound-to-CN'), 'log_no_wanted': _('Missing wanted answer') };
/* The last primary log stage executed decides the displayed category. The
 * outbound-to-cn re-query logs after the abroad log, so it wins naturally;
 * log_no_wanted is an observation and is shown as a secondary badge. */
var PRIMARY_TAGS = ROUTING.concat([ { tag: 'log_outbound2cn', name: _('Outbound-to-CN'), color: 4 } ]);

/* Classification is driven by the recorder's query_summary tags. Keep every
 * known spelling in one place: a renamed/added log tag must never make a
 * whole class disappear from the dashboard. `query_total` is the per-query
 * hit count in v1.8; older cores only expose `executed`, so accept both. */
var CLASS_TAGS = {
	cnCache:    [ 'log_cache_cn', 'log_cache_cn_all', 'log_cache_cn_learned' ],
	cnRequest:  [ 'log_cn_geo_req', 'log_cn_learned_req', 'log_cn_apple_req' ],
	abroadCache:[ 'log_cache_abroad', 'log_cache_abroad_req' ],
	abroadRequest: [ 'log_abroad_req' ],
	other:      [ 'log_local', 'log_internal', 'log_cache_internal', 'log_blocked', 'log_security' ]
};

function routeBadgeClass(tag) {
	if (tag === 'log_outbound2cn' || tag === 'log_abroad_req' || tag === 'log_cache_abroad')
		return 'badge-warn';
	if (tag === 'log_blocked' || tag === 'log_security')
		return 'badge-bad';
	if (tag === 'log_cache_cn' || tag === 'log_cn_geo_req' || tag === 'log_cn_learned_req')
		return 'badge-good';
	return 'badge-neutral';
}

function routeBadges(rec) {
	var steps = (rec && rec.steps) || [];
	var primary = null;
	var extras = [];
	steps.forEach(function(s) {
		if (!s || s.kind !== 'executor' || !/entered|executed/i.test(String(s.outcome || '')))
			return;
		var tag = String(s.tag || '');
		PRIMARY_TAGS.forEach(function(p) {
			if (p.tag === tag)
				primary = p;
		});
		if (tag === 'log_no_wanted')
			extras.push(EXTRA_TAGS[tag]);
	});
	var badges = [ E('span', { 'class': 'route-badge ' +
		(primary ? routeBadgeClass(primary.tag) : 'badge-neutral') },
		primary ? primary.name : _('Unclassified')) ];
	extras.forEach(function(name) {
		badges.push(E('span', { 'class': 'route-badge badge-neutral' }, name));
	});
	return badges;
}

/* rpc.declare(..., expect: { body: '' }) already unwraps the field, so the
 * promise resolves to the body string itself, not to { body: ... }. Reading
 * res.body here returned nothing and every panel stayed at zero. Accept both
 * shapes so the helper keeps working if the declaration changes. */
function parseBody(res) {
	if (res == null || res === '')
		return null;
	if (typeof res == 'object')
		res = res.body;
	if (!res)
		return null;
	try { return JSON.parse(res); } catch (e) { return null; }
}

/* Parse a recorder body and surface an rpcd-side failure. The proxy answers
 * HTTP-level problems as { ok: false, code, message } inside the body; a
 * rejected call only covers transport errors, so this is where a core that is
 * unreachable, or a query the core rejects, becomes visible. */
function parseChannel(res, name, errors) {
	/* settled() has already reported a top-level { ok:false, code, message }
	 * (e.g. api_auth when the proxy cannot reach an authenticated core). Do
	 * not replace that precise cause with a generic "empty response". */
	if (res == null)
		return null;
	if (typeof res == 'object' && res.ok === false) {
		errors.push(name + ': ' + (res.code || res.message || _('request failed')));
		return null;
	}
	var d = parseBody(res);
	if (!d) {
		errors.push(name + ': ' + _('empty or unparseable response'));
		return null;
	}
	if (d.ok === false) {
		errors.push(name + ': ' + (d.code || d.message || _('request failed')));
		return null;
	}
	return d;
}

/* The metrics snapshot reply is an object with a `text` field. Accept the
 * earlier string shape as well so cached pages keep working after an upgrade. */
function parsePrometheusReply(res) {
	if (res == null) return {};
	if (typeof res == 'string') return parsePrometheus(res);
	if (typeof res == 'object') return parsePrometheus(res.text);
	return {};
}

/* Keep a failed channel visible instead of silently rendering zeros. A stats
 * call that returns ok:false (e.g. the rpcd proxy could not reach the core)
 * must not look like a core with no traffic. Each failure is collected and
 * shown as a banner above the tabs. */
function settled(promise, name, errors) {
	return Promise.resolve(promise).then(function(res) {
		if (res && res.ok === false) {
			errors.push(name + ': ' + (res.code || res.message || 'request failed'));
			return null;
		}
		return res;
	}).catch(function(err) {
		errors.push(name + ': ' + (err && (err.message || err.code) || 'request failed'));
		return null;
	});
}

function errorBanner(errors) {
	if (!errors.length)
		return null;
	return E('div', { 'class': 'alert-message error oxidns-status' }, [
		E('strong', {}, _('Metrics data could not be loaded')),
		E('div', {}, errors.join(' · ')),
		E('div', { 'class': 'metric-note' },
			_('The values below may be zero because of these failures, not because there is no traffic.'))
	]);
}

function parsePrometheus(text) {
	/* Prometheus text exposition format: metric{label="value",...} <number>
	 * Label values may contain escaped quotes/backslashes and commas; values
	 * may be NaN, +Inf or -Inf. Parse the label block character by character
	 * instead of splitting on commas and a strict numeric regex. */
	var out = {};
	if (!text) return out;

	function parseValue(raw) {
		if (/^[+]?Inf$/i.test(raw)) return Infinity;
		if (/^-Inf$/i.test(raw)) return -Infinity;
		if (/^NaN$/i.test(raw)) return NaN;
		if (/^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/.test(raw))
			return parseFloat(raw);
		return null;
	}

	String(text).split(/\r?\n/).forEach(function(rawLine) {
		var line = rawLine.trim();
		if (!line || line.charAt(0) === '#') return;
		var nameMatch = line.match(/^([a-zA-Z_:][a-zA-Z0-9_:]*)/);
		if (!nameMatch) return;
		var name = nameMatch[1];
		var pos = name.length;
		var labels = {};

		if (line.charAt(pos) === '{') {
			var key = '', val = '', inKey = true, inQuote = false, esc = false;
			var closed = false;
			for (var i = pos + 1; i < line.length; i++) {
				var ch = line.charAt(i);
				if (inQuote) {
					if (esc) { val += ch; esc = false; }
					else if (ch === '\\') esc = true;
					else if (ch === '"') {
						inQuote = false;
						if (key.trim()) labels[key.trim()] = val;
						key = ''; val = ''; inKey = true;
					} else val += ch;
				} else if (ch === '"') {
					inQuote = true;
				} else if (ch === '=' && inKey) {
					inKey = false;
				} else if (ch === ',') {
					key = ''; val = ''; inKey = true;
				} else if (ch === '}') {
					pos = i + 1;
					closed = true;
					break;
				} else if (inKey) {
					key += ch;
				}
			}
			if (!closed) return;
		}

		var rest = line.slice(pos).trim().split(/\s+/);
		if (!rest.length || !rest[0]) return;
		var value = parseValue(rest[0]);
		if (value === null) return;
		if (!out[name]) out[name] = [];
		out[name].push({ labels: labels, value: value });
	});
	return out;
}

function metricSum(metrics, name, labelKey, labelValue) {
	var rows = metrics[name] || [];
	var sum = 0;
	rows.forEach(function(r) {
		if (labelKey && r.labels[labelKey] !== labelValue) return;
		sum += r.value;
	});
	return sum;
}

/* Sum a metric family whose samples match all of the supplied labels.
 * labels is an object like { plugin_tag: 'cache_cn', kind: 'fresh' }. */
function metricSumLabels(metrics, name, labels) {
	var rows = metrics[name] || [];
	var sum = 0;
	rows.forEach(function(r) {
		for (var k in labels) {
			if (r.labels[k] !== labels[k]) return;
		}
		sum += r.value;
	});
	return sum;
}

/* Collect the distinct values of a label from a metric family. Upstream names
 * are configured by the user (an address such as 223.5.5.5, or a tag), so a
 * hard-coded list silently hides every real upstream. */
function metricLabelValues(metrics, name, labelKey) {
	var seen = {};
	(metrics[name] || []).forEach(function(r) {
		var v = r.labels[labelKey];
		if (v) seen[v] = true;
	});
	return Object.keys(seen);
}

/* O6: one JSON summary from rpcd carries every shared dashboard口径. The
 * browser consumes it when present and keeps the local functions below as a
 * fallback for an older backend or a failed summary call. */
function summaryCounters(summary) {
	if (!summary || summary.ok !== true || !summary.counters ||
	    typeof summary.counters !== 'object')
		return null;
	return summary.counters;
}
function counterValue(summary, key, fallback) {
	var totals = summaryCounters(summary);
	var v = totals && totals.totals && totals.totals[key];
	return (typeof v === 'number' && isFinite(v)) ? v : fallback;
}
function summaryFromReply(reply) {
	if (!reply || reply.ok === false)
		return null;
	var doc = (typeof reply === 'object' && reply.body) ? parseBody(reply) : reply;
	return (doc && doc.ok === true) ? doc : null;
}

/* v1.8 returns both `executed` (step events, may double-count a retry) and
 * `query_total` (distinct queries). Class buckets must be mutually exclusive,
 * so prefer the per-query count. Older cores only have `executed`. */
function statCount(row) {
	if (!row) return 0;
	var hits = Number(row.query_total);
	if (isFinite(hits) && hits > 0) return hits;
	return Number(row.executed) || 0;
}
function statTag(stats, tag) {
	for (var i = 0; i < stats.length; i++)
		if (stats[i].tag === tag) return statCount(stats[i]);
	return 0;
}
function statTags(stats, tags) {
	var sum = 0;
	(tags || []).forEach(function(t) { sum += statTag(stats, t); });
	return sum;
}

/* Blocking is a normal business decision, but it must still be counted. The
 * recorder's 24h sample can miss the log_security/log_blocked tags (for
 * example on a core whose audit DB was just rotated), while the core's own
 * blackhole counter keeps incrementing. Use the Prometheus counter to fill
 * only what the recorder does not report, and split ads vs. security by the
 * quick-setup tag, which embeds seq_blocked / seq_security_blocked. */
function blockedCounts(metrics, stats, summary) {
	var sc = summaryCounters(summary);
	if (sc && sc.blocked && typeof sc.blocked.ads === 'number')
		return sc.blocked;
	var promAds = 0, promSec = 0, promTotal = 0;
	(metrics.blackhole_block_total || []).forEach(function(r) {
		var v = Number(r.value) || 0;
		promTotal += v;
		var tag = String((r.labels && r.labels.plugin_tag) || '');
		if (/security/i.test(tag)) promSec += v;
		else if (/block/i.test(tag)) promAds += v;
	});
	var recAds = statTag(stats, 'log_blocked');
	var recSec = statTag(stats, 'log_security');
	var ads = recAds || promAds;
	var sec = recSec || promSec;
	if (!ads && !sec && promTotal > 0)
		ads = promTotal;
	return {
		ads: ads, sec: sec, total: ads + sec,
		recorded: recAds + recSec, prom: promTotal
	};
}

/* Region aggregation over the same mutually-exclusive routing tags. Each
 * query lands in exactly one bucket. Three readings are produced:
 *   1. each total as a count and as a share of the exclusive bucket sum
 *      (abroad + cn + other), which is also the donut centre and the routing
 *      bar denominator;
 *   2. within abroad / domestic, the cache vs. request split (both as a
 *      percentage of that total, summing to 100%);
 *   3. "other" = everything not abroad/domestic (blocked, security, local,
 *      internal, cache-internal), derived by subtraction only when no explicit
 *      other tags were reported.
 * The recorder's query_total is sample-capped and can differ from the bucket
 * sum, so it must not be mixed into the share denominator. Domestic "request"
 * includes geosite-hit, dynamically-learned and Apple CN tags. */
function regionShares(stats, total) {
	var abroadCache = statTags(stats, CLASS_TAGS.abroadCache);
	var abroadReq   = statTags(stats, CLASS_TAGS.abroadRequest);
	var cnCache     = statTags(stats, CLASS_TAGS.cnCache);
	var cnReq       = statTags(stats, CLASS_TAGS.cnRequest);
	var otherTags   = statTags(stats, CLASS_TAGS.other);

	var abroadTotal = abroadCache + abroadReq;
	var cnTotal     = cnCache + cnReq;
	/* Do not derive `other` from a capped sample total when the individual
	 * buckets are available: a sample of 10k can be smaller than the sum of
	 * the observed tag hits. Sum the explicit buckets first and fall back to
	 * subtraction only when the recorder did not report any class tag. */
	var otherTotal  = otherTags || Math.max(0, total - abroadTotal - cnTotal);
	var regionTotal = abroadTotal + cnTotal + otherTotal;

	function split(cache, req, t) {
		return {
			cache: cache, req: req, total: t,
			share: regionTotal ? t / regionTotal * 100 : 0,
			cachePct: t ? cache / t * 100 : 0,
			reqPct: t ? req / t * 100 : 0
		};
	}
	var abroad = split(abroadCache, abroadReq, abroadTotal);
	var cn     = split(cnCache, cnReq, cnTotal);
	cn.geoReq = statTag(stats, 'log_cn_geo_req');
	cn.learnedReq = statTag(stats, 'log_cn_learned_req');
	return {
		total: regionTotal,
		abroad: abroad,
		cn: cn,
		other: { total: otherTotal, share: regionTotal ? otherTotal / regionTotal * 100 : 0 },
		found: {
			cnCache: cnCache, cnRequest: cnReq,
			abroadCache: abroadCache, abroadRequest: abroadReq, other: otherTags
		}
	};
}

function fmt(n) { return (n || 0).toLocaleString('en-US'); }
function pct(n) { return (n || 0).toFixed(1) + '%'; }
function dur(ms) {
	ms = ms || 0;
	var h = Math.floor(ms / 3600000), m = Math.floor(ms % 3600000 / 60000);
	return h ? h + 'h ' + m + 'm' : m + 'm';
}

function fmtTime(ms) {
	if (!ms) return '-';
	var d = new Date(ms);
	return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' +
		('0' + d.getDate()).slice(-2) + ' ' + ('0' + d.getHours()).slice(-2) + ':' +
		('0' + d.getMinutes()).slice(-2) + ':' + ('0' + d.getSeconds()).slice(-2);
}

function trimDot(s) {
	return s && s.length > 1 ? String(s).replace(/\.$/, '') : (s || '');
}

/* The recorder's exact-name filter requires a fully qualified name (trailing
 * dot). Normalise once here so every exact query agrees with warm-keeper. */
function fqdn(name) {
	var n = trimDot(name);
	return n ? n + '.' : '';
}

/* Recorder/core spell success as "NoError", "NOERROR" or "No Error".
 * Normalise whitespace and case once here so every view agrees; records.js
 * keeps an identical local copy (no shared util module in this LuCI tree). */
function rcodeOK(rcode) {
	return String(rcode || '').replace(/\s+/g, '').toUpperCase() === 'NOERROR';
}

/* recorder_records declares a fixed positional parameter list:
 * ['limit','cursor','qname','qtype','rcode','status','qname_exact','client_ip']:
 *   - qname       = case-insensitive substring match (LIKE %...%);
 *   - qname_exact = byte-exact FQDN match (WHERE name_lc = ?).
 * The core treats qname_exact as the NAME to match, NOT as a boolean flag.
 * Sending qname=<fqdn>&qname_exact=true made the core filter `name_lc = 'true'`
 * and silently return zero rows for every domain. For an exact lookup put the
 * FQDN in the qname_exact slot and leave qname empty; use qname only for partial
 * matches. Both forms carry the trailing dot convention used by the recorder. */
function recordQueryParams(opts) {
	opts = opts || {};
	var partial = opts.exact ? '' : (opts.qname || '');
	var exact = opts.exact ? fqdn(opts.qname) : '';
	return [ opts.limit || 1, undefined, partial, undefined, undefined, undefined,
		exact || undefined, opts.client || undefined ];
}

/* ── Query detail drawer (execution path) ───────────────────────────────────
 * One detail request per click, never per row. Opens from the domain views so
 * the routing category (including 出口转内销 / 动态学习) is visible on demand
 * with the exact sequence_tag / kind / tag / outcome path that produced it. */
function rrSection(title, list) {
	list = (list || []).filter(function(a) { return a && a.rr_type !== 'OPT'; });
	if (!list.length) return null;
	var table = E('table', { 'class': 'table oxidns-rr' });
	list.forEach(function(a) {
		table.appendChild(E('tr', {}, [
			E('td', { 'class': 'oxidns-rr-name' }, trimDot(a.name)),
			E('td', { 'class': 'oxidns-rr-type' }, a.rr_type || ''),
			E('td', { 'class': 'oxidns-rr-ttl' }, (a.ttl != null ? a.ttl + 's' : '')),
			E('td', { 'class': 'oxidns-rr-val' }, a.payload_text || '')
		]));
	});
	return E('div', { 'class': 'oxidns-detail-section' }, [
		E('div', { 'class': 'metric-panel-title' }, title + ' (' + list.length + ')'), table
	]);
}

/* Render the ordered routing path for one record. Shared by the detail
 * drawer and the inline "domain split marker" expander so the two stay in
 * sync. Each step is one plugin/route the query passed through. */
function routingSteps(rec) {
	var steps = (rec && rec.steps) || [];
	var path = E('ol', { 'class': 'oxidns-steps' });
	steps.forEach(function(s) {
		var outcome = String(s.outcome || '');
		var cls = /match|true|hit|executed|accept|pass/i.test(outcome) ? 'step-hit' :
			(/false|miss|skip|drop|reject|error/i.test(outcome) ? 'step-miss' : '');
		path.appendChild(E('li', { 'class': cls }, [
			E('span', { 'class': 'oxidns-step-seq' },
				String(s.sequence_tag || '') + (s.node_index != null ? '[' + s.node_index + ']' : '')),
			E('span', { 'class': 'badge-neutral' }, s.kind || ''),
			s.tag ? E('span', { 'class': 'oxidns-step-tag' }, s.tag) : null,
			E('span', { 'class': 'oxidns-step-outcome' }, outcome)
		]));
	});
	return steps.length ? path : null;
}

function showRecordDetail(opts) {
	opts = opts || {};
	var name = trimDot(opts.qname);
	var body = E('div', { 'class': 'oxidns-ui oxidns-detail' },
		E('div', { 'class': 'metric-note' }, _('Loading query details...')));
	modal.show(name ? _('Query details -') + " " + name : _('Query details'), [ body ], { dismissible: true });

	function fail(err) {
		DOM.content(body, E('div', { 'class': 'alert-message error' },
			_('Query details load failed:') + " " + (err && err.message ? err.message : _('unknown error'))));
	}
	function render(rec) {
		var q = rec.questions_json && rec.questions_json[0];
		var detailTags = E('div', { 'class': 'oxidns-detail-tags' }, [
			E('span', { 'class': 'badge-neutral' }, q ? q.qtype : '-'),
			E('span', { 'class': rcodeOK(rec.rcode) ? 'badge-good' : 'badge-warn' },
				rec.rcode || _('No response')),
			E('span', { 'class': 'metric-note' }, (rec.elapsed_ms || 0) + ' ms')
		]);
		routeBadges(rec).forEach(function(b) { detailTags.appendChild(b); });
		var title = E('div', { 'class': 'oxidns-detail-head' }, [
			E('div', { 'class': 'oxidns-detail-qname' }, trimDot(q && q.name)),
			detailTags
		]);
		var kv = E('div', { 'class': 'oxidns-kv' }, [
			E('div', {}, [ E('span', {}, _('Time')), E('b', {}, fmtTime(rec.created_at_ms)) ]),
			E('div', {}, [ E('span', {}, _('Client')), E('b', {}, rec.client_ip || '-') ]),
			E('div', {}, [ E('span', {}, _('Record ID')), E('b', {}, String(rec.id || '-')) ])
		]);
		if (rec.error)
			kv.appendChild(E('div', {}, [ E('span', {}, _('Error')), E('b', { 'class': 'oxidns-detail-err' }, rec.error) ]));

		var kids = [ title, kv ];
		[ _('Answer'), _('Authority'), _('Additional') ].forEach(function(t, i) {
			var list = i === 0 ? rec.answers_json : (i === 1 ? rec.authorities_json : rec.additionals_json);
			var sec = rrSection(t, list);
			if (sec) kids.push(sec);
		});

		var path = routingSteps(rec);
		if (path)
			kids.push(E('div', { 'class': 'oxidns-detail-section' }, [
				E('div', { 'class': 'metric-panel-title' }, _('Execution path (') + ((rec.steps || []).length) + ')'), path
			]));
		else
			kids.push(E('div', { 'class': 'metric-note' }, _('This record has no execution path')));

		DOM.content(body, kids);
	}
	function loadById(id) {
		return callDetail(id).then(function(res) {
			if (res && res.ok === false)
				throw new Error(res.code || res.message || 'request failed');
			var d = parseBody(res);
			var rec = d && d.record ? d.record : (d && d.id ? d : null);
			if (!rec) throw new Error('empty or unparseable response');
			render(rec);
		});
	}
	if (opts.id)
		return loadById(opts.id).catch(fail);

	var params = recordQueryParams({ 'limit': 1, 'qname': opts.qname, 'exact': !!opts.exact,
		'client': opts.client });
	return callRecords.apply(null, params).then(function(res) {
		if (res && res.ok === false) throw new Error(res.code || res.message || 'request failed');
		var d = parseBody(res);
		if (!d || d.ok === false || !d.records || !d.records.length)
			throw new Error(_('No query records found for this domain'));
		return loadById(d.records[0].id);
	}).catch(fail);
}

/* Card with the screenshot layout: label, big number, sub-line, badge. */
function card(label, value, sub, badge, badgeClass) {
	var kids = [
		E('div', { 'class': 'metric-label' }, label),
		E('div', { 'class': 'metric-value' }, value)
	];
	if (sub) kids.push(E('div', { 'class': 'metric-sub' }, sub));
	if (badge) kids.push(E('span', { 'class': 'metric-badge ' + (badgeClass || 'badge-info') }, badge));
	return E('div', { 'class': 'metric-card' }, kids);
}

function cardGrid(cards) {
	return E('div', { 'class': 'metric-grid' }, cards);
}

function svgLine(points, opts) {
	opts = opts || {};
	var w = 640, h = 180, pad = 30;
	var max = opts.max || Math.max.apply(null, points.map(function(p) { return p.v; })) || 1;
	var n = points.length;
	var ns = 'http://www.w3.org/2000/svg';
	var svg = document.createElementNS(ns, 'svg');
	svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
	svg.setAttribute('width', '100%');
	svg.setAttribute('class', 'metric-chart');
	function el(name, attrs, text) {
		var e = document.createElementNS(ns, name);
		Object.keys(attrs || {}).forEach(function(k) { e.setAttribute(k, attrs[k]); });
		if (text !== undefined) e.textContent = text;
		return e;
	}
	[0, 0.5, 1].forEach(function(f) {
		var y = pad + (h - 2 * pad) * (1 - f);
		svg.appendChild(el('line', { x1: pad, y1: y, x2: w - pad, y2: y, 'class': 'chart-grid' }));
		svg.appendChild(el('text', { x: 2, y: y + 4, 'class': 'chart-axis' },
			fmt(Math.round(max * f))));
	});
	var coords = points.map(function(p, i) {
		var x = n === 1 ? pad : pad + (w - 2 * pad) * i / (n - 1);
		var y = pad + (h - 2 * pad) * (1 - p.v / max);
		return [x, y, p];
	});
	svg.appendChild(el('polyline', {
		'points': coords.map(function(c) { return c[0] + ',' + c[1]; }).join(' '),
		'class': 'chart-line'
	}));
	coords.forEach(function(c) {
		svg.appendChild(el('circle', { cx: c[0], cy: c[1], r: 3, 'class': 'chart-dot' }));
		if (c[2].label)
			svg.appendChild(el('text', { x: c[0], y: h - 6, 'class': 'chart-axis', 'text-anchor': 'middle' }, c[2].label));
	});
	return svg;
}

/* Donut chart drawn with SVG stroke arcs. `slices` is [{ value, color, label }]
 * where color is a 1-9 series index; values are normalised to their sum, so
 * callers can pass counts or percentages. A centre label (count) and sub-label
 * (name) keep the total readable without hovering. Pure SVG + the existing
 * donut-seg-N / donut-track CSS classes — no external chart library. */
function svgDonut(slices, centerValue, centerSub, opts) {
	opts = opts || {};
	var size = opts.size || 132, stroke = opts.stroke || 20;
	var cx = size / 2, cy = size / 2;
	var r = (size - stroke) / 2;
	var circ = 2 * Math.PI * r;
	var ns = 'http://www.w3.org/2000/svg';
	var svg = document.createElementNS(ns, 'svg');
	svg.setAttribute('viewBox', '0 0 ' + size + ' ' + size);
	svg.setAttribute('width', size + 'px');
	svg.setAttribute('height', size + 'px');
	svg.setAttribute('class', 'metric-donut');
	function el(name, attrs, text) {
		var e = document.createElementNS(ns, name);
		Object.keys(attrs || {}).forEach(function(k) { e.setAttribute(k, attrs[k]); });
		if (text !== undefined) e.textContent = text;
		return e;
	}
	svg.appendChild(el('circle', {
		'cx': cx, 'cy': cy, 'r': r, 'fill': 'none',
		'stroke-width': stroke, 'class': 'donut-track'
	}));
	var sum = 0;
	slices.forEach(function(s) { sum += s.value || 0; });
	var offset = 0;
	slices.forEach(function(s) {
		var frac = sum ? (s.value || 0) / sum : 0;
		var len = frac * circ;
		if (len <= 0) return;
		svg.appendChild(el('circle', {
			'cx': cx, 'cy': cy, 'r': r, 'fill': 'none',
			'stroke-width': stroke,
			'stroke-dasharray': len.toFixed(3) + ' ' + (circ - len).toFixed(3),
			'stroke-dashoffset': (-offset).toFixed(3),
			'transform': 'rotate(-90 ' + cx + ' ' + cy + ')',
			'class': 'donut-seg donut-seg-' + s.color
		}, s.label));
		offset += len;
	});
	if (centerValue !== undefined)
		svg.appendChild(el('text', {
			'x': cx, 'y': cy + (centerSub ? -2 : 5), 'text-anchor': 'middle',
			'class': 'donut-center-value'
		}, centerValue));
	if (centerSub)
		svg.appendChild(el('text', {
			'x': cx, 'y': cy + 14, 'text-anchor': 'middle',
			'class': 'donut-center-sub'
		}, centerSub));
	return svg;
}

function chartPanel(title, chart, note) {
	var box = E('div', { 'class': 'metric-panel' }, [
		E('div', { 'class': 'metric-panel-title' }, title),
		chart
	]);
	if (note) box.appendChild(E('div', { 'class': 'metric-note' }, note));
	return box;
}

/* Core stats endpoints enforce a <= 24h window (api.rs validate_stats_range),
 * and the user config retains 2 days of records. The selector therefore offers
 * every useful window up to 24h, and stops there: 48h / 7d / custom cross-day
 * ranges would be rejected by core, so offering them would show fake numbers.
 * See buildDataSourceNote() for the exact per-panel time semantics. */
var RANGES = {
	'5m':  { label: _('5 min'),   span: 300000 },
	'15m': { label: _('15 min'),  span: 900000 },
	'30m': { label: _('30 min'),  span: 1800000 },
	'1h':  { label: _('1 hour'),  span: 3600000 },
	'3h':  { label: _('3 hours'), span: 10800000 },
	'6h':  { label: _('6 hours'), span: 21600000 },
	'12h': { label: _('12 hours'), span: 43200000 },
	'24h': { label: _('24 hours'), span: 86400000 },
	'live': { label: _('Live 30s'), span: 300000 }
};

function makeRangeState() {
	return {
		key: '24h', custom: null,
		get: function() {
			if (this.key === 'custom' && this.custom) return this.custom;
			var now = Date.now();
			return { since: now - RANGES[this.key].span, until: now };
		}
	};
}

function localDateTimeValue(ms) {
	var d = new Date(ms);
	return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' +
		('0' + d.getDate()).slice(-2) + 'T' + ('0' + d.getHours()).slice(-2) + ':' +
		('0' + d.getMinutes()).slice(-2);
}

/* ── Overview v2: task-oriented dashboard ───────────────────────────────────
 * The first screen answers "is DNS healthy?" in one glance: a status line,
 * six curated KPIs, a trend next to the traffic split, and shortcut boards.
 * Low-frequency internals (region aggregation, upstream, cache, health,
 * special observations) stay one click away inside a folded section instead
 * of competing for attention. The rendering still reuses the exact same
 * exclusive routing buckets so every derived number stays consistent. */
function buildStatusStrip(system) {
	var proc = system.process || null;
	var meta = [
		E('span', {}, 'v' + ((system.core && system.core.version) || '-')),
		proc ? E('span', {}, _('Running') + " " + dur(proc.uptime_ms)) : null,
		proc ? E('span', {}, 'PID ' + proc.pid) : null,
		proc ? E('span', {}, 'CPU ' + (proc.cpu_percent || 0).toFixed(1) + '%') : null,
		proc ? E('span', {}, 'RSS ' + fmt(proc.memory_mb) + ' MB') : null
	].filter(Boolean);
	return E('div', { 'class': 'ox-statusbar' }, [
		E('div', { 'class': 'ox-status' }, [
			E('span', { 'class': 'ox-status-dot' + (proc ? '' : ' off') }),
			E('b', {}, proc ? _('Running') : _('Not running'))
		]),
		E('div', { 'class': 'ox-status-meta' }, meta)
	]);
}

/* Standalone range selector. Used on Overview and on the Query-stats view.
 * Each instance owns its buttons and exposes syncRange() so the host panel can
 * refresh the highlight after a range change made elsewhere (no window-level
 * listener leak when panels are rebuilt). */
function buildRangeBar(rangeState, onRange) {
	var bar = E('div', { 'class': 'oxidns-range-bar ox-rangebar' }, [ E('span', {}, _('Range') + " ") ]);
	var buttons = {};
	Object.keys(RANGES).forEach(function(k) {
		var btn = E('button', {
			'type': 'button',
			'class': 'btn cbi-button',
			'click': function() {
				onRange(k);
				syncRange();
			}
		}, RANGES[k].label);
		buttons[k] = btn;
		bar.appendChild(btn);
	});
	function syncRange() {
		Object.keys(buttons).forEach(function(k) {
			buttons[k].classList.toggle('cbi-button-positive', rangeState.key === k);
			buttons[k].classList.toggle('cbi-button-neutral', rangeState.key !== k);
		});
	}
	/* Custom window stays inside the core's 24h ceiling and retention. Local
	 * datetime values are converted to epoch ms here; the browser's timezone
	 * is what the user sees in the recorder tables. */
	var sinceInput = E('input', { 'type': 'datetime-local', 'class': 'cbi-input-text' });
	var untilInput = E('input', { 'type': 'datetime-local', 'class': 'cbi-input-text' });
	var applyBtn = E('button', { 'type': 'button', 'class': 'btn cbi-button' }, _('Apply range'));
	var customNote = E('span', { 'class': 'metric-note' }, '');
	var initial = rangeState.get();
	sinceInput.value = localDateTimeValue(initial.since);
	untilInput.value = localDateTimeValue(initial.until);
	applyBtn.addEventListener('click', function() {
		var since = new Date(sinceInput.value).getTime();
		var until = new Date(untilInput.value).getTime();
		if (!isFinite(since) || !isFinite(until) || until <= since) {
			customNote.textContent = _('Enter a valid start and end time.');
			return;
		}
		if (until - since > DAY_MS) {
			customNote.textContent = _('Core accepts at most 24 hours; shorten the range.');
			return;
		}
		customNote.textContent = '';
		rangeState.custom = { since: since, until: until };
		rangeState.key = 'custom';
		onRange('custom');
		syncRange();
	});
	bar.appendChild(E('span', { 'class': 'oxidns-custom-range' }, [
		sinceInput, document.createTextNode(' — '), untilInput, applyBtn, customNote
	]));
	syncRange();
	bar.syncRange = syncRange;
	return bar;
}

/* Shortcut boards split out of the old combined range panel. */
function buildInsightPanel(extra) {
	function linkTable(title, rows, labelFn, valFn, onClick, emptyText, actionLabel) {
		var table = E('table', { 'class': 'table oxidns-link-table' });
		if (!rows.length)
			table.appendChild(E('tr', {}, [ E('td', { 'class': 'metric-note' }, emptyText || _('No data')) ]));
		rows.forEach(function(r) {
			table.appendChild(E('tr', { 'class': 'oxidns-clickable', 'click': function() { onClick(r); } }, [
				E('td', { 'class': 'domain-name' }, labelFn(r)),
				E('td', {}, valFn(r)),
				E('td', { 'class': 'oxidns-hint' }, actionLabel || _('View path'))
			]));
		});
		return E('div', { 'class': 'oxidns-link-box' }, [
			E('div', { 'class': 'metric-panel-title' }, title), table
		]);
	}
	var qRows = ((extra && extra.top_qnames && extra.top_qnames.rows) || []).slice(0, 8);
	/* fetchRange stores this channel as data.clients, not data.top_clients.
	 * Reading extra.top_clients here used to be always undefined, so the
	 * Active clients table silently rendered "No data" even when the recorder
	 * had plenty of client rows (the KPI card reads stats.top_clients and was
	 * correct, which masked the mismatch). */
	var cRows = ((extra && extra.clients && extra.clients.rows) || []).slice(0, 8);
	var distRows = [];
	[ 'qtype', 'rcode' ].forEach(function(kind) {
		var d = extra && extra[kind];
		(d && d.rows || []).slice(0, 6).forEach(function(r) {
			distRows.push(kind.toUpperCase() + ' · ' + r.key + ' ' + fmt(r.count) + ' (' + pct((r.share || 0) * 100) + ')');
		});
	});
	return E('div', { 'class': 'ox-insights' }, [
		E('div', { 'class': 'oxidns-link-grid' }, [
			linkTable(_('Top domains'), qRows,
				function(r) { return trimDot(r.key); },
				function(r) { return fmt(r.count) + ' · ' + pct((r.share || 0) * 100); },
				function(r) { showRecordDetail({ 'qname': r.key, 'exact': true }); }),
			linkTable(_('Active clients'), cRows,
				function(r) { return r.key; },
				function(r) { return fmt(r.count) + ' · ' + pct((r.share || 0) * 100); },
				function(r) {
					window.dispatchEvent(new CustomEvent('oxidns-record-filter', { 'detail': { 'client': r.key } }));
					window.location.hash = '#records';
				}, null, _('View records'))
		]),
		distRows.length ? E('div', { 'class': 'metric-note' }, _('Distribution:') + distRows.join(' · ')) : null
	]);
}

/* One glanceable donut for the traffic split, derived from the same exclusive
 * buckets as the detailed region box below (kept in the folded section). */
function buildTrafficPanel(region, total) {
	var donut = svgDonut([
		{ value: region.abroad.total, color: 3 },
		{ value: region.cn.total, color: 2 },
		{ value: region.other.total, color: 9 }
	], fmt(total), _('Total'));
	var legend = E('div', { 'class': 'stack-legend' }, [
		E('span', { 'class': 'legend-item' }, [E('i', { 'class': 'series-3' }), document.createTextNode(_('Abroad') + " " + pct(region.abroad.share))]),
		E('span', { 'class': 'legend-item' }, [E('i', { 'class': 'series-2' }), document.createTextNode(_('CN') + " " + pct(region.cn.share))]),
		E('span', { 'class': 'legend-item' }, [E('i', { 'class': 'series-9' }), document.createTextNode(_('Other') + " " + pct(region.other.share))])
	]);
	return chartPanel(_('Traffic destination'), E('div', { 'class': 'ox-traffic' }, [ donut, legend ]),
		_('Exclusive routing - each query falls into one class; Other = block / local / internal'));
}

/* Trend chart with a metric switch. The recorder timeseries has no class
 * dimension, so offering a fake CN/abroad split here would invent data; the
 * switch covers the real series only and the range bar covers time. */
function buildTrendPanel(timeseries) {
	var points = (timeseries && timeseries.points) || [];
	var series = [
		[ 'total', _('Query total') ],
		[ 'error_count', _('Query error / no response') ],
		[ 'no_response_count', _('No response') ],
		[ 'servfail_count', 'SERVFAIL' ]
	];
	var sel = E('select', { 'class': 'cbi-input-select' }, series.map(function(s) {
		return E('option', { 'value': s[0] }, s[1]);
	}));
	var host = E('div', {});
	function draw() {
		var key = sel.value;
		var pts = points.map(function(p) {
			var d = new Date(p.bucket_ms);
			return {
				v: p[key] || 0,
				label: ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2)
			};
		});
		DOM.content(host, svgLine(pts));
	}
	sel.addEventListener('change', draw);
	draw();
	return chartPanel(_('Query volume trend'), E('div', { 'class': 'ox-trend-pick' }, [ sel, host ]),
		_('Aggregated over the selected range; the last bucket may be incomplete. The recorder timeseries has no class dimension.'));
}

function buildOverview(stats, metrics, system, latency, timeseries, extra) {
	var cacheTags = (extra && extra.cacheTags) || [];
	var sizeById = (extra && extra.cacheSizes) || null;
	var summary = (extra && extra.summary) || null;
	var sampleTotal = stats.query_total || 0;
	/* recorder query_total is sample-capped; the core Prometheus counter is the
	 * real cumulative total. Keep the sample only as a fallback for the KPI. */
	var serverRequests = counterValue(summary, 'serverRequests', metricSum(metrics, 'server_request_total'));
	var promQueryTotal = counterValue(summary, 'queryTotal', metricSum(metrics, 'query_total'));
	var queryTotal = promQueryTotal || serverRequests || sampleTotal;
	var querySource = promQueryTotal ? _('Cumulative basis') : (serverRequests ? _('Service cumulative') : _('Sample'));
	var noWanted = statTag(stats.stats, 'log_no_wanted');
	var blocked = blockedCounts(metrics, stats.stats, summary);
	var blockAds = blocked.ads;
	var blockSec = blocked.sec;
	var outbound = statTag(stats.stats, 'log_outbound2cn');
	var lookup = counterValue(summary, 'lookup', metricSum(metrics, 'cache_lookup_total'));
	var hitFresh = counterValue(summary, 'hitFresh', metricSum(metrics, 'cache_hit_total', 'kind', 'fresh'));
	var hitStale = counterValue(summary, 'hitStale', metricSum(metrics, 'cache_hit_total', 'kind', 'stale'));
	var hitRate = lookup ? (hitFresh + hitStale) / lookup * 100 : 0;
	var avg = latency.avg_ms || 0;
	var tsPoints = timeseries && timeseries.points || [];
	var tsTotal = 0, tsFailed = 0;
	tsPoints.forEach(function(p) {
		tsTotal += p.total || 0;
		tsFailed += (p.error_count || 0) + (p.no_response_count || 0) + (p.servfail_count || 0);
	});
	var failureRate = tsTotal ? tsFailed / tsTotal * 100 : 0;

	/* Six curated KPIs — the questions users actually ask first. */
	var cumulativeQuery = !!(promQueryTotal || serverRequests);
	var heroes = cardGrid([
		card(_('Query total'), fmt(queryTotal),
			cumulativeQuery ? querySource : (querySource + ' · ' + fmt(sampleTotal)),
			cumulativeQuery ? _('Cumulative') : _('Sample'), 'badge-info'),
		card(_('Cache hit'), pct(hitRate),
			_('Fresh') + ' ' + fmt(hitFresh) + ' · ' + _('Stale') + ' ' + fmt(hitStale) + ' / ' + _('Lookup') + ' ' + fmt(lookup),
			_('Cumulative'), 'badge-good'),
		card(_('Avg response'), avg.toFixed(1) + ' ms', 'P95 ' + fmt(latency.p95_ms || 0) + ' · max ' + fmt(latency.max_ms || 0), _('Selected range'), 'badge-info'),
		card(_('Total blocked'), fmt(blockAds + blockSec), _('Ads') + " " + fmt(blockAds) + " " + _('· Security') + " " + fmt(blockSec), _('Normal traffic'), 'badge-neutral'),
		card(_('Failure rate'), pct(failureRate), fmt(tsFailed) + ' / ' + fmt(tsTotal) + "  " + _('time-bucket samples'), tsFailed ? _('Has failures') : _('Normal'), tsFailed ? 'badge-warn' : 'badge-good'),
		card(_('Clients'), fmt((stats.top_clients || []).length), _('Deduplicated in selected range (up to 100)'), _('Observe'), 'badge-info')
	]);

	/* P3-4: prefer the backend's folded口径 when available. The server owns
	 * the two error-prone computations (cache_warm -> Abroad folding and the
	 * region class-tag split) so every client shows identical numbers. The
	 * local functions remain as a fallback for older rpcd builds or a failed
	 * summary call, which keeps upgrades safe and is a per-口径 migration,
	 * not a one-shot rewrite. rawTiers stay local: the diagnostics panel
	 * needs the un-folded per-instance rows and that is not a shared口径. */
	var summaryOk = summary && summary.ok === true &&
		Array.isArray(summary.tiers) && summary.tiers.length > 0 &&
		summary.region && typeof summary.region === 'object';
	var rawTiers = tierMetrics(metrics, cacheTags, sizeById);
	var region = summaryOk ? summary.region : regionShares(stats.stats, sampleTotal);
	var tiers = summaryOk ? summary.tiers : logicalTiers(rawTiers);
	/* One denominator for the donut centre, the routing bar and all shares:
	 * the exclusive region bucket sum (server and local fallback agree). */
	var total = region.total;

	/* ── always-visible deep-dive: details below the first screen ── */
	var observation = E('div', { 'class': 'ox-observed' }, [
		card(_('Missing wanted answer'), fmt(noWanted), (total ? pct(noWanted / total * 100) : '0%') + ' · CNAME / NODATA', _('Non-failure'), 'badge-warn'),
		card(_('Outbound-to-CN'), fmt(outbound), _('Abroad IP in geoip:cn, re-queried'), _('Extra observations'), 'badge-neutral'),
		card(_('Blocked queries'), fmt(blockAds + blockSec), _('Blocked queries, not unique domains'), _('Normal traffic'), 'badge-neutral')
	]);

	/* The routing bar uses only the selected window's recorder tags. The
	 * Prometheus blackhole counter is cumulative and must never be subtracted
	 * from a windowed sample to fabricate an extra "Block" slice. */
	var routingRows = ROUTING.map(function(r) {
		return { name: r.name, count: statTag(stats.stats, r.tag), color: r.color };
	}).filter(function(r) { return r.count > 0; });
	routingRows.sort(function(a, b) { return b.count - a.count; });
	var bar = E('div', { 'class': 'stack-bar' });
	var legend = E('div', { 'class': 'stack-legend' });
	routingRows.forEach(function(r) {
		var share = total ? r.count / total * 100 : 0;
		bar.appendChild(E('div', {
			'class': 'stack-seg series-' + r.color,
			'style': 'width:' + share.toFixed(2) + '%',
			'title': r.name + ' ' + fmt(r.count) + ' (' + pct(share) + ')'
		}));
		legend.appendChild(E('span', { 'class': 'legend-item' }, [
			E('i', { 'class': 'series-' + r.color }),
			document.createTextNode(r.name + ' ' + pct(share))
		]));
	});

	var totalDonut = svgDonut([
		{ value: region.abroad.total, color: 3 },
		{ value: region.cn.total, color: 2 },
		{ value: region.other.total, color: 9 }
	], fmt(total), _('Total'));
	var totalLegend = E('div', { 'class': 'stack-legend' }, [
		E('span', { 'class': 'legend-item' }, [E('i', { 'class': 'series-3' }), document.createTextNode(_('Abroad') + " " + pct(region.abroad.share))]),
		E('span', { 'class': 'legend-item' }, [E('i', { 'class': 'series-2' }), document.createTextNode(_('CN') + " " + pct(region.cn.share))]),
		E('span', { 'class': 'legend-item' }, [E('i', { 'class': 'series-9' }), document.createTextNode(_('Other') + " " + pct(region.other.share))])
	]);
	function splitBlock(title, sup, r, cacheColor, reqColor) {
		return E('div', { 'class': 'region-split' }, [
			E('div', { 'class': 'region-split-title' }, [
				document.createTextNode(title),
				E('sup', { 'class': 'region-sup' }, sup)
			]),
			E('div', { 'class': 'region-split-body' }, [
				svgDonut([
					{ value: r.cache, color: cacheColor },
					{ value: r.req, color: reqColor }
				], fmt(r.total), 'total', { size: 108, stroke: 17 }),
				E('div', { 'class': 'region-split-legend' }, [
					E('div', {}, [
						E('i', { 'class': 'series-' + cacheColor }),
						document.createTextNode(_('Cache') + "  " + pct(r.cachePct) + ' (' + fmt(r.cache) + ')')
					]),
					E('div', {}, [
						E('i', { 'class': 'series-' + reqColor }),
						document.createTextNode(_('Request') + "  " + pct(r.reqPct) + ' (' + fmt(r.req) + ')')
					]),
					E('div', { 'class': 'region-share-of-total' },
						_('of total') + " " + pct(r.share))
				])
			])
		]);
	}
	var splits = E('div', { 'class': 'region-splits' }, [
		splitBlock(_('Abroad total'), '1', region.abroad, 3, 4),
		splitBlock(_('CN total'), '2', region.cn, 2, 1)
	]);
	var footnotes = E('div', { 'class': 'region-footnotes' }, [
		E('div', {}, [E('sup', { 'class': 'region-sup' }, '1'), document.createTextNode(" " + _('Abroad total = abroad cache + abroad request'))]),
		E('div', {}, [E('sup', { 'class': 'region-sup' }, '2'), document.createTextNode(" " + _('CN total = CN cache + CN request (geosite hit + learned + Apple CN)'))]),
		E('div', {}, [E('sup', { 'class': 'region-sup' }, '3'), document.createTextNode(" " + _('Other total = block + security block + local answer + internal group + internal cache (explicit tags; subtraction fallback)'))])
	]);
	var regionBox = E('div', { 'class': 'region-box' }, [
		E('div', { 'class': 'metric-panel-title' }, _('Total composition (exclusive detail aggregation)')),
		E('div', { 'class': 'region-total' }, [totalDonut, totalLegend]),
		E('div', { 'class': 'region-other-line' },
			_('Other total') + " " + fmt(region.other.total) + " " + _('· of total') + " " + pct(region.other.share) + ' '),
		splits, footnotes
	]);

	/* Deep observations are always visible: no collapsible <details> wrapper. */
	var deep = E('div', { 'class': 'ox-details' }, [
		E('div', { 'class': 'ox-details-head' }, [
			document.createTextNode(_('Deep observations')),
			E('span', { 'class': 'metric-note' }, _('Routing composition - upstream - cache - health - special observations'))
		]),
		E('div', { 'class': 'ox-details-body' }, [
			observation,
			chartPanel(_('Routing share (exclusive)'), E('div', {}, [bar, legend, regionBox]),
				_('Extra observations excluded from share: missing wanted answer') + " " + fmt(noWanted) + " " + _('/ outbound-to-CN') + " " + fmt(outbound) +
				(blocked.total > blocked.recorded ? ' · ' + _('Cumulative blocks (not in window share)') + ' ' + fmt(blocked.total) : '')),
			buildRatioCharts(region, tiers),
			buildRatioMatrix(region, tiers),
			/* Wide card grids get the full width so four cache instances and
			 * five health KPIs fill one row instead of being squeezed into a
			 * half-width column that leaves the opposite side empty. Only the
			 * two comparably tall table blocks share a fixed two-column row. */
			buildTieredCacheCards(metrics, cacheTags, sizeById, tiers) || buildCache(metrics, summary),
			E('div', { 'class': 'metric-panels ox-deep-grid' }, [
				buildUpstream(metrics, summary),
				buildFetchDiagnostics(region, rawTiers)
			]),
			buildHealth(metrics, summary),
			buildDataSourceNote()
		])
	]);

	return E('div', {}, [
		extra && extra.rangeBar ? extra.rangeBar : null,
		buildStatusStrip(system),
		E('h3', { 'class': 'metric-section' }, _('Core metrics')), heroes,
		E('div', { 'class': 'metric-panels' }, [
			buildTrendPanel(timeseries),
			buildTrafficPanel(region, total)
		]),
		extra && extra.insights ? extra.insights : null,
		deep
	]);
}

function buildUpstream(metrics, summary) {
	var sc = summaryCounters(summary);
	var rows;
	if (sc && Array.isArray(sc.upstreams)) {
		rows = sc.upstreams.map(function(u) {
			var q = Number(u.query) || 0, s = Number(u.success) || 0;
			var lc = Number(u.latencyCount) || 0, ls = Number(u.latencySumMs) || 0;
			return { name: u.name, q: q, s: s, rate: q ? s / q * 100 : 0,
				e: Number(u.error) || 0, avg: lc ? ls / lc : 0 };
		}).filter(function(r) { return r.q > 0; });
	} else {
		var names = metricLabelValues(metrics, 'forward_upstream_query_total', 'upstream');
		rows = names.map(function(u) {
			var q = metricSum(metrics, 'forward_upstream_query_total', 'upstream', u);
			var s = metricSum(metrics, 'forward_upstream_success_total', 'upstream', u);
			var e = metricSum(metrics, 'forward_upstream_error_total', 'upstream', u);
			var lc = metricSum(metrics, 'forward_upstream_latency_count', 'upstream', u);
			var ls = metricSum(metrics, 'forward_upstream_latency_sum_ms', 'upstream', u);
			return { name: u, q: q, s: s, rate: q ? s / q * 100 : 0, e: e, avg: lc ? ls / lc : 0 };
		}).filter(function(r) { return r.q > 0; });
	}

	var table = E('table', { 'class': 'table metric-table' });
	table.appendChild(E('tr', {}, [
		E('th', {}, _('Upstream')), E('th', {}, _('Requests')), E('th', {}, _('Success rate')), E('th', {}, _('Avg latency')), E('th', {}, _('Errors'))
	]));
	rows.forEach(function(r) {
		var bar = E('div', { 'class': 'rate-bar' }, E('div', {
			'class': 'rate-fill ' + (r.rate >= 70 ? 'series-7' : (r.rate >= 40 ? 'series-6' : 'series-8')),
			'style': 'width:' + r.rate.toFixed(1) + '%'
		}));
		table.appendChild(E('tr', {}, [
			E('td', {}, r.name), E('td', {}, fmt(r.q)),
			E('td', {}, E('div', { 'class': 'rate-cell' }, [bar, document.createTextNode(pct(r.rate))])),
			E('td', {}, fmt(Math.round(r.avg)) + ' ms'), E('td', {}, fmt(r.e))
		]));
	});
	var totalQ = counterValue(summary, 'forwardQuery', metricSum(metrics, 'forward_query_total'));
	var incomplete = counterValue(summary, 'incompleteAlias',
		metricSum(metrics, 'forward_incomplete_alias_selected_total'));
	return E('div', {}, [
		cardGrid([
			card(_('Forwarded requests'), fmt(totalQ), _('Cumulative since core start'), _('Cumulative'), 'badge-info'),
			card(_('Incomplete CNAME selected'), fmt(incomplete), _('Still incomplete after consensus decision'), _('Observation'), 'badge-warn')
		]),
		E('div', {}, [
			chartPanel(_('Upstream stats (Prometheus-driven)'), table,
				_('Success rate = success / query per upstream (cumulative since core start)'))
		])
	]);
}

function buildCache(metrics, summary) {
	var lookup = counterValue(summary, 'lookup', metricSum(metrics, 'cache_lookup_total'));
	var fresh = counterValue(summary, 'hitFresh', metricSum(metrics, 'cache_hit_total', 'kind', 'fresh'));
	var stale = counterValue(summary, 'hitStale', metricSum(metrics, 'cache_hit_total', 'kind', 'stale'));
	var expired = counterValue(summary, 'expired', metricSum(metrics, 'cache_expired_total'));
	var insert = counterValue(summary, 'insert', metricSum(metrics, 'cache_insert_total'));
	var entries = counterValue(summary, 'entries', metricSum(metrics, 'cache_entry_count'));
	var lazyStarted = counterValue(summary, 'lazyStarted',
		metricSum(metrics, 'cache_lazy_refresh_total', 'result', 'started'));
	var lazySuccess = counterValue(summary, 'lazySuccess',
		metricSum(metrics, 'cache_lazy_refresh_total', 'result', 'success'));
	var hostsHit = counterValue(summary, 'hostsHit', metricSum(metrics, 'hosts_hit_total'));
	var hostsMiss = counterValue(summary, 'hostsMiss', metricSum(metrics, 'hosts_miss_total'));
	var reverseEntries = counterValue(summary, 'reverseEntries',
		metricSum(metrics, 'reverse_lookup_cache_entries'));
	var rows = [
		[_('Lookup / fresh / stale hits'), fmt(lookup) + ' / ' + fmt(fresh) + ' / ' + fmt(stale)],
		[_('Expiry / insert / entry count'), fmt(expired) + ' / ' + fmt(insert) + ' / ' + fmt(entries)],
		[_('Lazy refresh started / success'), fmt(lazyStarted) + ' / ' + fmt(lazySuccess)],
		[_('hosts hit / miss'), fmt(hostsHit) + ' / ' + fmt(hostsMiss)],
		[_('Reverse lookup cache_entries'), fmt(reverseEntries)]
	];
	var table = E('table', { 'class': 'table metric-table' });
	rows.forEach(function(r) {
		table.appendChild(E('tr', {}, [E('td', { 'class': 'metric-k' }, r[0]), E('td', {}, r[1])]));
	});
	/* 返回单个面板，供概览里“查询量趋势”下方的半宽堆叠列复用。 */
	return chartPanel(_('Cache and local resolution'), table, _('skip=1 (incomplete_answer): incomplete answers are not cached'));
}

/* Per-instance / per-logical-group cache cards. Each card reads its own
 * plugin_tag (or the summed tags of a logical group), so the hit rate is
 * per-instance while the Abroad card shows the pre-split combined total when
 * a warm pool exists. "Cache share" (recorder routing tags) is a different
 * metric with a different denominator and is shown in the routing panel; it is
 * never mixed into the hit-rate number here. */
function buildTieredCacheCards(metrics, cacheTags, sizeById, tiers) {
	var groupNames = { cn: _('CN'), abroad: _('Abroad'), other: _('Other'), warm: _('Prewarm') };
	/* Legacy single-cache config: fall back to aggregate counters so the card
	 * still shows real numbers. Otherwise consume the tiers supplied by the
	 * caller (already folded via logicalTiers when a warm pool exists). */
	var legacy = (cacheTags || []).length === 1 && cacheTags[0] === 'cache_main';
	var source = tiers || [];
	if (!source.length) {
		source = (cacheTags || []).map(function(tag) {
			return { tag: tag, role: cacheRole(tag),
				lookup: legacy ? metricSum(metrics, 'cache_lookup_total') : metricSumLabels(metrics, 'cache_lookup_total', { plugin_tag: tag }),
				fresh: legacy ? metricSum(metrics, 'cache_hit_total', 'kind', 'fresh') : metricSumLabels(metrics, 'cache_hit_total', { plugin_tag: tag, kind: 'fresh' }),
				stale: legacy ? metricSum(metrics, 'cache_hit_total', 'kind', 'stale') : metricSumLabels(metrics, 'cache_hit_total', { plugin_tag: tag, kind: 'stale' }),
				miss: legacy ? metricSum(metrics, 'cache_miss_total') : metricSumLabels(metrics, 'cache_miss_total', { plugin_tag: tag }),
				entries: legacy ? metricSum(metrics, 'cache_entry_count') : metricSumLabels(metrics, 'cache_entry_count', { plugin_tag: tag }),
				size: (sizeById && sizeById[tag]) || 0 };
		});
	}
	var cards = source.map(function(t) {
		var lookup = t.lookup, fresh = t.fresh, stale = t.stale, miss = t.miss, entries = t.entries;
		var hitRate = lookup ? (fresh + stale) / lookup * 100 : 0;
		var size = t.size;
		var used = size ? (entries / size * 100) : 0;
		var name = (t.role === 'warm') ? _('Prewarm') : (groupNames[t.role] || t.tag);
		if (t.role === 'abroad' && t !== source[source.length - 1] && String(t.tag).indexOf('+') >= 0)
			name = _('Abroad') + ' ' + _('(combined)');
		var rows = [
			[_('Lookup'), fmt(lookup)],
			[_('Fresh / stale hits'), fmt(fresh) + ' / ' + fmt(stale)],
			[_('Cache hit rate'), pct(hitRate)],
			[_('Miss'), fmt(miss)],
			[_('Entries / capacity'), fmt(entries) + ' / ' + (size ? fmt(size) : '—')],
			[_('Capacity used'), size ? pct(used) : '—'],
			[_('Evictions'), '— (' + _('not provided by core') + ')']
		];
		var tbl = E('table', { 'class': 'table metric-table' });
		rows.forEach(function(r) {
			tbl.appendChild(E('tr', {}, [E('td', { 'class': 'metric-k' }, r[0]), E('td', {}, r[1])]));
		});
		var donut = svgDonut([
			{ value: fresh, color: 2, label: _('Fresh hit') },
			{ value: stale, color: 6, label: _('Stale hit') },
			{ value: Math.max(0, lookup - fresh - stale), color: 8, label: _('Not hit') }
		], pct(hitRate), _('Hit rate'), { size: 112, stroke: 18 });
		var cardClass = t.role === 'warm' ? 'ox-cache-card ox-warm-card' : 'ox-cache-card';
		return chartPanel(name + " " + _('cache'), E('div', { 'class': cardClass }, [ donut, tbl ]),
			t.role === 'warm'
				? _('Foreign prewarm pool (cache_warm); counted inside the Abroad tier, long stale window, rebuilt daily')
				: _('Hit rate = (fresh+stale) / lookup, per instance'));
	});
	if (!cards.length) return null;
	return E('div', { 'class': 'metric-grid' }, cards);
}

/* One row per cache instance with both kinds of percentage kept apart. The
 * card layout follows the approved plan: capacity usage, hit rate and cache
 * share are separate columns with their own denominator note. */
function tierMetrics(metrics, cacheTags, sizeById) {
	var seenTags = cacheTags && cacheTags.length ? cacheTags : [ 'cache_main' ];
	return seenTags.map(function(tag) {
		var legacy = seenTags.length === 1 && tag === 'cache_main';
		var sum = function(name, labels) {
			/* Legacy single cache has no plugin_tag, but must still honour the
			 * kind filter (fresh vs stale) when splitting cache_hit_total. */
			if (legacy) {
				var kind = labels && labels.kind;
				return kind ? metricSum(metrics, name, 'kind', kind) : metricSum(metrics, name);
			}
			return metricSumLabels(metrics, name, labels);
		};
		var lookup = sum('cache_lookup_total', { plugin_tag: tag });
		var fresh = sum('cache_hit_total', { plugin_tag: tag, kind: 'fresh' });
		var stale = sum('cache_hit_total', { plugin_tag: tag, kind: 'stale' });
		var miss = sum('cache_miss_total', { plugin_tag: tag });
		var entries = sum('cache_entry_count', { plugin_tag: tag });
		var size = (sizeById && sizeById[tag]) || 0;
		return {
			tag: tag, role: cacheRole(tag), lookup: lookup, fresh: fresh, stale: stale, miss: miss,
			entries: entries, size: size, usedPct: size ? entries / size * 100 : 0,
			hitRate: lookup ? (fresh + stale) / lookup * 100 : 0
		};
	});
}

/* Warm-pool deployment: the prewarm instance (cache_warm) is a SLICE of the
 * Abroad cache, not a fourth traffic class. To keep every "Abroad" number
 * identical to the pre-split view, the abroad tier must sum cache_abroad and
 * cache_warm. This returns a new tiers array where role=abroad is the combined
 * total, role=warm stays as its own row (for the dedicated prewarm card), and
 * every other tier is untouched. With no cache_warm the array is returned
 * unchanged, so a three-tier / legacy config renders exactly as before. */
function hasWarmTier(tiers) {
	return (tiers || []).some(function(t) { return t.role === 'warm'; });
}
function logicalTiers(tiers) {
	if (!hasWarmTier(tiers)) return tiers;
	var abroad = null, warm = null, rest = [];
	(tiers || []).forEach(function(t) {
		if (t.role === 'abroad') abroad = t;
		else if (t.role === 'warm') warm = t;
		else rest.push(t);
	});
	if (!abroad || !warm) return tiers;
	var merged = {
		role: 'abroad',
		tag: abroad.tag + ' + ' + warm.tag,
		lookup: abroad.lookup + warm.lookup,
		fresh: abroad.fresh + warm.fresh,
		stale: abroad.stale + warm.stale,
		miss: abroad.miss + warm.miss,
		entries: abroad.entries + warm.entries,
		size: abroad.size + warm.size,
		members: [ abroad.tag, warm.tag ]
	};
	merged.usedPct = merged.size ? merged.entries / merged.size * 100 : 0;
	merged.hitRate = merged.lookup ? (merged.fresh + merged.stale) / merged.lookup * 100 : 0;
	/* Insert the combined abroad tier where the original abroad tier was, and
	 * keep the warm tier at the end (rendered as the dedicated prewarm card). */
	var out = [], inserted = false;
	(tiers || []).forEach(function(t) {
		if (t.role === 'abroad') { out.push(merged); inserted = true; }
		else if (t.role !== 'warm') out.push(t);
	});
	if (!inserted) out.push(merged);
	out.push(warm);
	return out;
}

/* L1 / L2 / L3 charts. Each chart uses exactly one denominator, so a cache
 * share can never be mistaken for a cache hit rate. */
function buildRatioCharts(region, tiers) {
	function legendRow(color, label) {
		return E('span', { 'class': 'legend-item' }, [
			E('i', { 'class': 'series-' + color }), document.createTextNode(label)
		]);
	}
	var l1 = chartPanel(_('Class request share') + ' ' + _('(recorder sample)'),
		E('div', { 'class': 'ox-traffic' }, [
			svgDonut([
				{ value: region.cn.total, color: 2, label: _('CN') },
				{ value: region.abroad.total, color: 3, label: _('Abroad') },
				{ value: region.other.total, color: 9, label: _('Other') }
			], fmt(region.total), _('Requests')),
			E('div', { 'class': 'stack-legend' }, [
				legendRow(2, _('CN') + ' ' + pct(region.cn.share)),
				legendRow(3, _('Abroad') + ' ' + pct(region.abroad.share)),
				legendRow(9, _('Other') + ' ' + pct(region.other.share))
			])
		]), _('Denominator: all requests in the selected recorder window (max 10k samples)'));

	var byRole = {};
	tiers.forEach(function(t) { if (!byRole[t.role]) byRole[t.role] = t; });
	var cn = byRole.cn, abroad = byRole.abroad, other = byRole.other;
	var cacheSlices = [
		{ value: region.cn.cache, color: 2, label: _('CN cache') },
		{ value: region.abroad.cache, color: 3, label: _('Abroad cache') },
		{ value: region.cn.req + region.abroad.req, color: 4, label: _('Upstream request') }
	];
	var l2 = chartPanel(_('Cache share') + ' ' + _('(recorder sample)'),
		E('div', { 'class': 'ox-traffic' }, [
			svgDonut(cacheSlices, pct(region.total ?
				(region.cn.cache + region.abroad.cache) / region.total * 100 : 0), _('Cache share')),
			E('div', { 'class': 'stack-legend' }, [
				legendRow(2, _('CN cache') + ' ' + pct(region.total ? region.cn.cache / region.total * 100 : 0)),
				legendRow(3, _('Abroad cache') + ' ' + pct(region.total ? region.abroad.cache / region.total * 100 : 0)),
				legendRow(4, _('Upstream request') + ' ' + pct(region.total ?
					(region.cn.req + region.abroad.req) / region.total * 100 : 0))
			])
		]), _('Denominator: all requests in the selected recorder window; not a cache hit rate'));

	var l3Slices = [];
	var l3Legend = [];
	[ [ cn, _('CN'), 2 ], [ abroad, _('Abroad'), 3 ], [ other, _('Other'), 8 ] ].forEach(function(item) {
		if (!item[0]) return;
		l3Slices.push({ value: item[0].fresh + item[0].stale, color: item[2], label: item[1] });
		l3Legend.push(legendRow(item[2], item[1] + ' ' + pct(item[0].hitRate)));
	});
	var totalLookup = 0, totalHit = 0;
	/* The warm tier is already folded into abroad by logicalTiers(); counting
	 * it again here would double-count the prewarm slice. */
	tiers.forEach(function(t) {
		if (t.role === 'warm') return;
		totalLookup += t.lookup; totalHit += t.fresh + t.stale;
	});
	var l3 = chartPanel(_('Cache hit rate') + ' ' + _('(cumulative)'),
		E('div', { 'class': 'ox-traffic' }, [
			svgDonut(l3Slices, pct(totalLookup ? totalHit / totalLookup * 100 : 0), _('Hit rate')),
			E('div', { 'class': 'stack-legend' }, l3Legend)
		]), _('Denominator: cache_lookup_total per instance, cumulative since core start'));

	return E('div', { 'class': 'metric-panels ox-ratio-panels' }, [ l1, l2, l3 ]);
}

/* Approved card fields: every percentage carries its own denominator. */
function buildRatioMatrix(region, tiers) {
	var rowsByRole = {};
	tiers.forEach(function(t) { rowsByRole[t.role] = t; });
	var table = E('table', { 'class': 'table metric-table oxidns-ratio-table' });
	table.appendChild(E('tr', {}, [
		E('th', {}, _('Cache instance')), E('th', {}, _('Entries / capacity')),
		E('th', {}, _('Capacity used')), E('th', {}, _('Cache hit rate')),
		E('th', {}, _('Cache share')), E('th', {}, _('Upstream share')),
		E('th', {}, _('Class request share')), E('th', {}, _('Fresh / stale')),
		E('th', {}, _('Miss')), E('th', {}, _('Evictions'))
	]));
	[ [ 'cn', _('CN'), region.cn ], [ 'abroad', _('Abroad'), region.abroad ],
		[ 'other', _('Other'), region.other ] ].forEach(function(entry) {
		var t = rowsByRole[entry[0]];
		var r = entry[2];
		if (!t && !r) return;
		table.appendChild(E('tr', {}, [
			E('td', {}, entry[1] + (t ? ' (' + t.tag + ')' : '')),
			E('td', {}, t ? fmt(t.entries) + ' / ' + (t.size ? fmt(t.size) : '—') : '—'),
			E('td', {}, t && t.size ? pct(t.usedPct) : '—'),
			E('td', {}, t ? pct(t.hitRate) : '—'),
			E('td', {}, r && r.total ? pct(r.cachePct) : '—'),
			E('td', {}, r && r.total ? pct(r.reqPct) : '—'),
			E('td', {}, pct(r ? r.share : 0)),
			E('td', {}, t ? fmt(t.fresh) + ' / ' + fmt(t.stale) : '—'),
			E('td', {}, t ? fmt(t.miss) : '—'),
			E('td', {}, '— (' + _('not provided by core') + ')')
		]));
	});
	return chartPanel(_('Cache statistics by class'), table,
		_('Hit rate: hits / lookups (cumulative); cache share: cache hits / class requests (recorder sample); class share: class requests / all requests (recorder sample)'));
}

/* Surface the actual tag names and counts used by each dashboard number. When
 * a class is missing, this panel tells the user whether the recorder reported
 * no matching tag (config/router side) or the frontend ignored a renamed tag. */
function buildFetchDiagnostics(region, tiers) {
	var table = E('table', { 'class': 'table metric-table' }, [
		E('tr', {}, [ E('th', {}, _('Classification')), E('th', {}, _('Tag names used')),
			E('th', {}, _('Count')), E('th', {}, _('Source')) ])
	]);
	[
		[ _('CN cache'), CLASS_TAGS.cnCache, region.found.cnCache ],
		[ _('CN request'), CLASS_TAGS.cnRequest, region.found.cnRequest ],
		[ _('Abroad cache'), CLASS_TAGS.abroadCache, region.found.abroadCache ],
		[ _('Abroad request'), CLASS_TAGS.abroadRequest, region.found.abroadRequest ],
		[ _('Other'), CLASS_TAGS.other, region.found.other ]
	].forEach(function(r) {
		table.appendChild(E('tr', {}, [
			E('td', {}, r[0]), E('td', { 'class': 'oxidns-hint' }, r[1].join(', ')),
			E('td', {}, fmt(r[2])), E('td', {}, _('recorder sample'))
		]));
	});
	tiers.forEach(function(t) {
		table.appendChild(E('tr', {}, [
			E('td', {}, _('Lookup count') + ' ' + t.tag), E('td', { 'class': 'oxidns-hint' }, t.tag),
			E('td', {}, fmt(t.lookup)), E('td', {}, _('Prometheus cumulative'))
		]));
	});
	var empty = !region.found.cnCache && !region.found.cnRequest &&
		!region.found.abroadCache && !region.found.abroadRequest;
	return chartPanel(_('Data fetch diagnostics'), table,
		(empty ? _('No recorder class tags were found in this window; check the query_summary tags in the active config.') + ' ' : '') +
		_('Counts above are the exact values the charts use; no fallback or invented data is added.'));
}

/* The dashboard mixes two data sources with different time semantics. Spell
 * them out so a cumulative Prometheus counter is never read as a windowed
 * rate, and the 24h core ceiling is explicit instead of silently truncated. */
function buildDataSourceNote() {
	var rows = [
		[ _('Query total'), _('Cumulative since core start'), _('Prometheus counter; not affected by the range selector') ],
		[ _('Cache hit') + ' / ' + _('Cache hit rate'), _('Cumulative since core start'), _('Prometheus counter (fresh+stale / lookup), per cache instance') ],
		[ _('Query volume trend'), _('Selected range'), _('Core time buckets; last bucket may be incomplete') ],
		[ _('Top domains') + ' / ' + _('Active clients') + ' / ' + _('Traffic destination'), _('Selected range (<= 24h)'), _('Recorder 10k rolling sample; core rejects windows over 24h') ],
		[ _('Cache entries'), _('Live snapshot'), _('Current cache contents; not a time series') ]
	];
	var tbl = E('table', { 'class': 'table metric-table' }, [
		E('tr', {}, [
			E('th', {}, _('Panel')), E('th', {}, _('Time basis')), E('th', {}, _('Data source'))
		])
	]);
	rows.forEach(function(r) {
		tbl.appendChild(E('tr', {}, [
			E('td', {}, r[0]), E('td', {}, r[1]), E('td', { 'class': 'oxidns-hint' }, r[2])
		]));
	});
	return chartPanel(_('Statistics scope and limits'), tbl,
		_('Core stats accept at most 24 hours and records are retained 2 days; custom ranges are limited to 24 hours.'));
}

function buildHealth(metrics, summary) {
	/* Every card shows two counters as "A / B". Judge health on all of them:
	 * parseFloat("0 / 12") used to return 0 and wrongly show a green Normal
	 * badge while the second counter was non-zero. */
	function cell(label, counts, neutral) {
		var values = Array.isArray(counts) ? counts : [ counts ];
		var bad = values.some(function(v) { return Number(v) > 0; });
		return card(label, values.map(fmt).join(' / '), '',
			neutral ? _('Normal traffic') : (bad ? _('Non-zero') : _('Normal')),
			neutral ? 'badge-neutral' : (bad ? 'badge-warn' : 'badge-good'));
	}
	return E('div', {}, [
		E('div', { 'class': 'ox-observed' }, [
			cell(_('Query error / no response'), [
				counterValue(summary, 'queryError', metricSum(metrics, 'query_error_total')),
				counterValue(summary, 'serverFailed', metricSum(metrics, 'server_failed_total'))
			]),
			cell(_('Upstream error / timeout'), [
				counterValue(summary, 'forwardError', metricSum(metrics, 'forward_error_total')),
				counterValue(summary, 'forwardTimeout', metricSum(metrics, 'forward_timeout_total'))
			]),
			cell(_('Block (normal traffic)'),
				counterValue(summary, 'blackhole', metricSum(metrics, 'blackhole_block_total')), true),
			cell(_('reload / cron errors'), [
				counterValue(summary, 'reloadError', metricSum(metrics, 'reload_provider_reload_error_total')),
				counterValue(summary, 'cronError', metricSum(metrics, 'cron_executor_error_total'))
			]),
			cell(_('In-flight requests'), counterValue(summary, 'inflight', metricSum(metrics, 'query_inflight')))
		]),
		E('div', { 'class': 'metric-note' },
			_('Counters are cumulative since core start (in-flight is a live gauge); blocks are normal traffic and are not highlighted.'))
	]);
}

/* ── All metrics catalogue ────────────────────────────────────────────────
 * A flat view of every Prometheus family the core exports, grouped with the
 * Chinese labels used in the dashboard proposal. One family = one card; the
 * per-series breakdown is folded into small text so a family with eight
 * upstream series does not flood the grid. Data comes only from metrics_snapshot
 * (Prometheus), never from recorder stats, so it cannot show a false all-zero
 * when the recorder sample is empty.
 *
 * Cards whose metric is already shown on the Overview tab (which now also
 * carries upstream, cache and health) get a distinct violet outline plus an
 * "also on another tab" badge. Violet is used because warning amber is
 * reserved for health sentinels and red is avoided by request. */

/* Families rendered on the Overview tab (core / upstream / cache / health). */
var SHOWN_METRICS = {
	'server_request_total': true, 'query_total': true, 'cache_lookup_total': true,
	'cache_hit_total': true, 'cache_lazy_refresh_total': true,
	'blackhole_block_total': true, 'forward_query_total': true,
	'forward_upstream_query_total': true, 'forward_upstream_success_total': true,
	'forward_upstream_error_total': true,
	'forward_upstream_latency_count': true, 'forward_upstream_latency_sum_ms': true,
	'forward_incomplete_alias_selected_total': true,
	'cache_expired_total': true, 'cache_insert_total': true, 'cache_entry_count': true,
	'hosts_hit_total': true, 'hosts_miss_total': true,
	'reverse_lookup_cache_entries': true, 'reverse_lookup_ptr_hit_total': true,
	'query_error_total': true, 'server_failed_total': true,
	'forward_error_total': true, 'forward_timeout_total': true,
	'reload_provider_reload_error_total': true, 'cron_executor_error_total': true,
	'query_inflight': true
};

/* label, metric family, optional secondary metric for a "a / b" card. */
var METRIC_CATALOGUE = [
	{ title: _('Core KPIs'), metrics: [
		[ _('Query total'), 'query_total' ],
		[ _('Query latency total / count'), 'query_latency_sum_ms', 'query_latency_count' ],
		[ _('Total service requests'), 'server_request_total' ],
		[ _('Total controlled responses'), 'server_controlled_total' ],
		[ _('Total completed responses'), 'server_completed_total' ],
		[ _('Service latency total / count'), 'server_latency_sum_ms', 'server_latency_count' ],
		[ _('In-flight requests'), 'query_inflight' ],
		[ _('Service in-flight'), 'server_inflight' ]
	] },
	{ title: _('Forwarding and upstream'), metrics: [
		[ _('Forwarded requests / success'), 'forward_query_total', 'forward_success_total' ],
		[ _('Forward latency total / count'), 'forward_latency_sum_ms', 'forward_latency_count' ],
		[ _('Upstream requests / success'), 'forward_upstream_query_total', 'forward_upstream_success_total' ],
		[ _('Upstream latency total / count'), 'forward_upstream_latency_sum_ms', 'forward_upstream_latency_count' ],
		[ _('Upstream errors / timeouts'), 'forward_upstream_error_total', 'forward_upstream_timeout_total' ]
	] },
	{ title: _('Cache and local answers'), metrics: [
		[ _('Cache find / hit / miss'), 'cache_lookup_total', 'cache_miss_total' ],
		[ _('Cache hit details'), 'cache_hit_total' ],
		[ _('Cache expiry / insert / entries'), 'cache_expired_total', 'cache_insert_total' ],
		[ _('Cache entry count'), 'cache_entry_count' ],
		[ _('Cache skips (reason)'), 'cache_skip_total' ],
		[ _('Cache lazy refresh'), 'cache_lazy_refresh_total' ],
		[ _('hosts miss / hit'), 'hosts_miss_total', 'hosts_hit_total' ],
		[ _('Reverse lookup insert / entries'), 'reverse_lookup_cache_insert_total', 'reverse_lookup_cache_entries' ],
		[ _('Reverse lookup PTR hit / miss'), 'reverse_lookup_ptr_hit_total', 'reverse_lookup_ptr_miss_total' ]
	] },
	{ title: _('Health sentinel - non-zero means alert'), metrics: [
		[ _('Query error'), 'query_error_total' ],
		[ _('Service failures'), 'server_failed_total' ],
		[ _('Upstream error / timeout'), 'forward_error_total', 'forward_timeout_total' ],
		[ _('Incomplete CNAME selected'), 'forward_incomplete_alias_selected_total' ],
		[ _('Block (normal traffic)'), 'blackhole_block_total' ],
		[ _('provider reload errors'), 'reload_provider_reload_error_total' ],
		[ _('cron execution errors'), 'cron_executor_error_total' ]
	] },
	{ title: _('System basics (always 0 / infrastructure)'), collapsed: true, metrics: [
		[ _('provider reload count'), 'reload_provider_reload_total' ],
		[ _('cron jobs run / skipped'), 'cron_job_run_total', 'cron_job_skipped_total' ],
		[ _('DNS resolver cache hit / miss'), 'network_resolver_cache_hit_total', 'network_resolver_cache_miss_total' ],
		[ _('DNS resolver errors / refresh'), 'network_resolver_error_total', 'network_resolver_refresh_total' ],
		[ _('DNS resolver refresh latency'), 'network_resolver_refresh_latency_ms_total' ],
		[ _('Upstream pool refresh / latency'), 'network_upstream_pool_refresh_total', 'network_upstream_pool_refresh_latency_ms_total' ]
	] }
];

/* Human-readable series line: "upstream=cloudflare_doh 146, ..." (max 4). */
function seriesText(metrics, family) {
	var rows = metrics[family] || [];
	var parts = [];
	for (var i = 0; i < rows.length && i < 4; i++) {
		var labels = [];
		for (var k in rows[i].labels)
			labels.push(k + '=' + rows[i].labels[k]);
		parts.push((labels.join(',') || 'total') + ' ' + fmt(rows[i].value));
	}
	if (rows.length > 4) parts.push('+' + (rows.length - 4));
	return parts.join(' · ');
}

function catalogueCard(metrics, spec) {
	var label = spec[0], family = spec[1], second = spec[2];
	var a = metrics[family] || [];
	var b = second ? (metrics[second] || []) : [];
	var has = a.length > 0 || b.length > 0;
	var shown = SHOWN_METRICS[family] || (second && SHOWN_METRICS[second]);
	var value = has ? fmt(metricSum(metrics, family)) +
		(second ? ' / ' + fmt(metricSum(metrics, second)) : '') : '—';
	var sub = has ? seriesText(metrics, family) + (second ? ' | ' + seriesText(metrics, second) : '') : _('Metric not exported');
	var node = card(label, value, sub, null, null);
	if (shown) {
		/* No louder purple outline. A quiet, tappable hint replaces the
		 * old "also on another tab" patch: it navigates to the curated
		 * overview where this counter is presented with context. */
		node.classList.add('metric-card-repeat');
		var hint = E('span', { 'class': 'metric-origin' }, _('View on overview'));
		hint.addEventListener('click', function(ev) {
			ev.stopPropagation();
			window.location.hash = '#overview';
		});
		node.appendChild(hint);
	}
	return node;
}

function buildAllMetrics(metrics, sectionState) {
	var search = E('input', {
		'type': 'text', 'class': 'all-metrics-search',
		'placeholder': _('Search metric name or Chinese label')
	});
	var hint = E('div', { 'class': 'all-metrics-hint' },
		_('All raw counters exported by the core are shown here (cumulative since process start) for troubleshooting.') +
		_('Metrics marked "visible on overview" can be viewed with context on the overview page.'));
	var sections = [];
	var chips = E('div', { 'class': 'metric-catnav' });
	METRIC_CATALOGUE.forEach(function(group, gi) {
		chips.appendChild(E('button', {
			'type': 'button', 'class': 'btn cbi-button cbi-button-neutral',
			'click': function() {
				var target = document.getElementById('metric-cat-' + gi);
				if (target && typeof target.scrollIntoView === 'function')
					target.scrollIntoView({ 'block': 'start', 'behavior': 'smooth' });
			}
		}, group.title));
	});

	METRIC_CATALOGUE.forEach(function(group, gi) {
		var grid = E('div', { 'class': 'metric-grid' });
		group.metrics.forEach(function(spec) {
			grid.appendChild(catalogueCard(metrics, spec));
		});
		var box;
		if (group.collapsed) {
			var fold = E('details', { 'class': 'metric-fold' });
			fold.appendChild(E('summary', {}, group.title));
			fold.appendChild(grid);
			if (sectionState.expanded) fold.open = true;
			fold.addEventListener('toggle', function() {
				sectionState.expanded = fold.open;
			});
			box = fold;
		}
		else {
			box = E('div', {}, [
				E('h3', { 'class': 'metric-section' }, group.title),
				grid
			]);
		}
		box.id = 'metric-cat-' + gi;
		if (gi === 0) box.classList.add('all-metrics-first');
		sections.push(box);
	});

	search.addEventListener('input', function() {
		var q = (search.value || '').trim().toLowerCase();
		sections.forEach(function(box) {
			var cards = box.querySelectorAll('.metric-card');
			var visible = 0;
			for (var i = 0; i < cards.length; i++) {
				var hit = !q || cards[i].textContent.toLowerCase().indexOf(q) >= 0;
				cards[i].style.display = hit ? '' : 'none';
				if (hit) visible++;
			}
			box.style.display = (!q || visible > 0) ? '' : 'none';
			if (q && box.tagName === 'DETAILS') box.open = true;
		});
	});

	return E('div', { 'class': 'all-metrics' }, [ search, chips, hint ].concat(sections));
}

/* ── Domains tab: two server-driven views ───────────────────────────────────
 * "Cache entries" is the default: one /plugins/<tag>/entries request with
 * server-side limit + cursor + qname. "Query stats" uses the core's
 * /stats/top_qnames aggregation (one request, no N+1 detail loop). Routing
 * categories live only in record execution steps, so they are shown on demand
 * in the detail drawer when a row is clicked, never preloaded per domain. */
function buildDomainPanel(rangeState, initialView, cacheTags) {
	var allTags = (cacheTags && cacheTags.length) ? cacheTags.slice() :
		((rangeState && rangeState.cacheTags) || [ (rangeState && rangeState.cacheTag) || 'cache_main' ]);
	var cacheTag = allTags[0];
	var view = (initialView === 'stats' || initialView === 'cache') ? initialView : 'cache';
	var state = {
		view: view, q: '', answerIp: '', type: '', status: '', includeExpired: false,
		entries: [], cursor: undefined, total: 0, cacheBusy: false,
		rows: [], sampleSize: 0, truncated: false, statsBusy: false,
		/* Monotonic request tokens guard against a slow older response
		 * overwriting a newer filter/range. pendingReload carries the latest
		 * intent so busy never silently drops a user action. */
		cacheSeq: 0, statsSeq: 0, cachePending: null, statsPending: false,
		deleting: false, loadedVersion: null
	};
	var wrap = E('div', { 'class': 'domain-panel' });
	var filterBar = E('div', { 'class': 'domain-filters' });
	var qInput = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'placeholder': _('Search by domain') });
	var ipInput = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'placeholder': _('Answer IP (exact)'), 'style': 'width:140px' });
	var typeSel = E('select', { 'class': 'cbi-input-select' }, [
		E('option', { 'value': '' }, _('All types')),
		E('option', { 'value': 'A' }, 'A'),
		E('option', { 'value': 'AAAA' }, 'AAAA'),
		E('option', { 'value': 'CNAME' }, 'CNAME'),
		E('option', { 'value': 'HTTPS' }, 'HTTPS'),
		E('option', { 'value': 'TXT' }, 'TXT')
	]);
	var statusSel = E('select', { 'class': 'cbi-input-select' }, [
		E('option', { 'value': '' }, _('All statuses')),
		E('option', { 'value': 'positive' }, _('Positive cache')),
		E('option', { 'value': 'negative' }, _('Negative cache'))
	]);
	var expiredCb = E('input', { 'type': 'checkbox' });
	/* When the prewarm pool exists it is a slice of Abroad: offer a combined
	 * "Abroad caches" view so the domain list looks identical to the pre-split
	 * deployment, while each instance stays individually selectable. */
	var abroadTags = allTags.filter(function(t) { return cacheRole(t) === 'abroad' || cacheRole(t) === 'warm'; });
	var hasWarm = allTags.some(function(t) { return cacheRole(t) === 'warm'; });
	/* One selector for every discovered instance plus aggregate views. The
	 * old code pinned the page to whichever tag parseCacheTag() returned, so
	 * CN / abroad / other entries were invisible unless you knew the name. */
	var cacheSel = E('select', { 'class': 'cbi-input-select' }, [
		E('option', { 'value': '__all__' }, _('All caches'))
	].concat(hasWarm && abroadTags.length > 1
		? [ E('option', { 'value': '__abroad__' }, _('Abroad caches (combined)')) ] : [])
	 .concat(allTags.map(function(t) {
		return E('option', { 'value': t }, t);
	})));
	function isMulti() {
		var v = cacheSel.value;
		return v === '__all__' || v === '__abroad__';
	}
	function selectedTags() {
		var v = cacheSel.value;
		if (v === '__all__') return allTags;
		if (v === '__abroad__') return abroadTags;
		return [ v ];
	}
	function selectedTagLabel() {
		var v = cacheSel.value;
		if (v === '__abroad__') return abroadTags.join(', ');
		if (v === '__all__') return allTags.join(', ');
		return v;
	}
	var refreshBtn = E('button', { 'type': 'button', 'class': 'btn cbi-button cbi-button-neutral' }, _('Refresh'));
	var deleteFilterBtn = E('button', { 'type': 'button', 'class': 'btn cbi-button cbi-button-negative' }, _('Delete by filter'));
	var flushBtn = E('button', { 'type': 'button', 'class': 'btn cbi-button cbi-button-negative' }, _('Flush cache'));

	/* Primary row: the two controls used most often. Everything else folds
	 * away behind "更多筛选" so the common path stays uncluttered. */
	filterBar.appendChild(E('label', { 'class': 'domain-filter' }, [E('span', {}, _('Domain') + " "), qInput]));
	filterBar.appendChild(refreshBtn);
	var more = E('details', { 'class': 'ox-adv' });
	more.appendChild(E('summary', {}, _('More filters and cache management')));
	var moreRow = E('div', { 'class': 'domain-filters' }, [
		E('label', { 'class': 'domain-filter' }, [E('span', {}, _('Cache instance') + " "), cacheSel]),
		E('label', { 'class': 'domain-filter' }, [E('span', {}, _('Answer IP') + " "), ipInput]),
		E('label', { 'class': 'domain-filter' }, [E('span', {}, _('Type') + " "), typeSel]),
		E('label', { 'class': 'domain-filter' }, [E('span', {}, _('Status') + " "), statusSel]),
		E('label', { 'class': 'domain-filter' }, [ expiredCb, E('span', {}, "  " + _('show expired')) ]),
		deleteFilterBtn, flushBtn
	]);
	more.appendChild(moreRow);
	filterBar.appendChild(more);

	var summary = E('div', { 'class': 'metric-note' }, _('Loading...'));
	var tableWrap = E('div', { 'class': 'domain-table-wrap' });
	var foot = E('div', { 'class': 'domain-foot' });

	function entryStatus(e) {
		if (e.status) return e.status;
		return /nxdomain|nodata|negative/i.test(String(e.rcode || '')) ? 'negative' : 'positive';
	}

	/* The server applies qname/answer_ip before pagination; loading a fresh
	 * filter therefore already narrows state.entries. Apply the qname fragment
	 * locally too, so the rows shown between a keystroke and its debounced
	 * reload never include stale domains. answer_ip has no reliable local
	 * field on a cache row, so correctness there comes from the filterVersion
	 * guard in deleteByFilter: deletion is refused until the newest filter has
	 * actually been loaded. This is the single source of truth for both the
	 * table and the delete-by-filter id list. */
	function visibleEntries() {
		var q = state.q.trim().toLowerCase();
		return state.entries.filter(function(e) {
			if (q && trimDot(e.domain || '').toLowerCase().indexOf(q) < 0) return false;
			if (state.type && e.record_type !== state.type) return false;
			if (state.status && entryStatus(e) !== state.status) return false;
			if (!state.includeExpired && e.stale) return false;
			return true;
		});
	}

	function renderCache() {
		var table = E('table', { 'class': 'table domain-table' });
		table.appendChild(E('tr', {}, [
			E('th', {}, _('Domain')),
			allTags.length > 1 ? E('th', {}, _('Cache instance')) : null,
			E('th', {}, _('Type')), E('th', {}, _('Status')), E('th', {}, 'RCODE'),
			E('th', {}, _('Answer count')), E('th', {}, _('Freshness')), E('th', {}, _('Remaining TTL')),
			E('th', {}, _('Last access')), E('th', {}, '')
		].filter(Boolean)));
		visibleEntries().forEach(function(e) {
			var ratio = e.ttl ? Math.min(1, (e.remaining_ttl || 0) / e.ttl) : 0;
			var ttlCell = E('div', { 'class': 'oxidns-ttl' }, [
				E('div', { 'class': 'oxidns-ttl-meter' + (e.stale ? ' stale' : '') },
					E('i', { 'style': 'width:' + (ratio * 100).toFixed(0) + '%' })),
				E('span', { 'class': 'oxidns-ttl-val' }, e.stale ? _('Expired') : ((e.remaining_ttl || 0) + 's'))
			]);
			table.appendChild(E('tr', {
				'class': 'oxidns-clickable',
				'click': function() { showRecordDetail({ 'qname': trimDot(e.domain), 'exact': true }); }
			}, [
				E('td', { 'class': 'domain-name' }, trimDot(e.domain)),
				allTags.length > 1 ? E('td', { 'class': 'oxidns-hint' }, e._tag || cacheTag) : null,
				E('td', {}, e.record_type || '-'),
				E('td', {}, E('span', { 'class': entryStatus(e) === 'positive' ? 'badge-good' : 'badge-warn' },
					entryStatus(e) === 'positive' ? _('Positive cache') : _('Negative cache'))),
				E('td', {}, E('span', { 'class': rcodeOK(e.rcode) ? 'badge-good' : 'badge-warn' }, e.rcode || '-')),
				E('td', {}, String(e.answer_count != null ? e.answer_count : '-')),
				/* The core exposes one TTL plus a stale flag — not separate fresh /
				 * stable TTL clocks. This column reports the only freshness signal
				 * the API provides: fresh (within TTL) vs stale (expired, served
				 * while a lazy refresh is pending). */
				E('td', {}, E('span', { 'class': e.stale ? 'badge-warn' : 'badge-good' },
					e.stale ? _('Stale') : _('Fresh'))),
				E('td', {}, ttlCell),
				E('td', {}, fmtTime(e.last_access_unix_ms)),
				E('td', {}, E('div', { 'class': 'oxidns-cluster' }, [
					E('button', {
						'type': 'button', 'class': 'btn cbi-button cbi-button-neutral oxidns-xs',
						'click': function(ev) {
							ev.stopPropagation();
							if (pluginsPanel.addRuleDialog) pluginsPanel.addRuleDialog(trimDot(e.domain));
						}
					}, _('Add rule')),
					E('button', {
					'type': 'button', 'class': 'btn cbi-button cbi-button-neutral oxidns-xs',
					'click': function(ev) {
						ev.stopPropagation();
						callPluginMutate('cache_delete', e._tag || activeTag(), e.id, undefined, undefined, undefined,
							undefined, undefined).then(function(res) {
							if (res && res.ok === false) throw new Error(res.code || res.message);
							var d = parseBody(res);
							if (!d || d.ok === false) throw new Error((d && (d.code || d.message)) || 'request failed');
							state.entries = state.entries.filter(function(x) {
								return x.id !== e.id || x._tag !== e._tag;
							});
							state.total = Math.max(0, state.total - 1);
							renderCache();
						}).catch(function(err) {
							summary.textContent = _('Delete failed:') + " " + (err && err.message ? err.message : _('unknown error'));
						});
					}
				}, _('Delete'))
				]))
			].filter(Boolean)));
		});
		DOM.content(tableWrap, table);
		var shown = visibleEntries().length;
		var loaded = state.entries.length;
		var hasLocalFilter = !!(state.type || state.status || state.includeExpired);
		var scopeNote = hasLocalFilter
			? " " + _('(Type/status/expired only filter the loaded') + " " + fmt(loaded) + " " + _('entries; total') + " " + fmt(state.total) + "  " + _('entries; use "Load more" then re-filter)')
			: '';
		if (isMulti())
			scopeNote += " " + _('(aggregated view: first 100 entries per cache instance)');
		summary.textContent = shown
			? _('Showing') + " " + fmt(shown) + " " + _('/ loaded') + " " + fmt(loaded) + " " + _('/ total') + " " + fmt(state.total) + " " + _('cache entries') + scopeNote + " " + _('(click any row to view its execution path)')
			: (state.q || state.type || state.status || state.answerIp ? _('No matching cache entries') : _('Cache empty'));
		var more = [];
		if (state.cursor)
			more.push(E('button', { 'type': 'button', 'class': 'btn cbi-button cbi-button-neutral',
				'click': function() { loadCache(true, state.cursor); } }, _('Load more')));
		DOM.content(foot, more);
	}

	function renderStats() {
		var q = state.q.trim().toLowerCase();
		var rows = state.rows.filter(function(r) {
			return !q || trimDot(r.key).toLowerCase().indexOf(q) >= 0;
		});
		var table = E('table', { 'class': 'table domain-table' });
		table.appendChild(E('tr', {}, [
			E('th', {}, _('Domain')), E('th', {}, _('Count')),
			E('th', {}, _('Share')), E('th', {}, _('Routing marker'))
		]));
		/* Stats aggregation has no per-row steps. The routing marker lives only
		 * in a record's execution steps; resolving it for every row would mean
		 * N extra detail requests. Clicking a domain now opens the exact same
		 * detail drawer as the cache-entries view, which fetches one
		 * representative record on demand and shows its route badge + path. */
		rows.forEach(function(r) {
			table.appendChild(E('tr', {
				'class': 'oxidns-clickable',
				'title': _('View query details'),
				'click': function() { showRecordDetail({ 'qname': r.key, 'exact': true }); }
			}, [
				E('td', { 'class': 'domain-name' }, trimDot(r.key)),
				E('td', {}, fmt(r.count)),
				E('td', {}, pct((r.share || 0) * 100)),
				E('td', { 'class': 'oxidns-hint' }, _('Click to view details'))
			]));
		});
		DOM.content(tableWrap, table);
		summary.textContent = _('Total') + " " + fmt(rows.length) + "  " + _('domains - sampled') + "  " + fmt(state.sampleSize) + " " + _('queries') +
			(state.truncated ? " " + _('(truncated)') : '') + " " + _('(click a domain to view its recorded execution path)');
		DOM.content(foot, []);
	}

	/* The refresh button follows the real in-flight state of BOTH views, so it
	 * can never stay disabled after a request finishes (success or failure). */
	function setBusy() {
		if (refreshBtn) refreshBtn.disabled = !!(state.cacheBusy || state.statsBusy || state.deleting);
	}
	function filterVersion() {
		return [ state.q, state.answerIp, state.type, state.status,
			state.includeExpired ? '1' : '0', cacheSel.value ].join('\u0001');
	}
	function activeTags() {
		return selectedTags();
	}
	function activeTag() {
		return isMulti() ? selectedTags()[0] : cacheSel.value;
	}

	function loadCache(append, cursor) {
		/* Capture the exact intent of this call. A newer call supersedes it via
		 * the token, and is replayed from cachePending when this one settles. */
		var token = ++state.cacheSeq;
		var intent = {
			append: !!append, cursor: cursor,
			all: isMulti(), tag: cacheSel.value,
			q: state.q.trim(), answerIp: state.answerIp.trim(),
			type: state.type || undefined, status: state.status || undefined,
			expired: state.includeExpired ? 'true' : undefined,
			version: filterVersion()
		};
		if (state.cacheBusy) {
			state.cachePending = intent;
			summary.textContent = _('Loading, please wait...');
			return;
		}
		runCache(intent, token);
	}

	function runCache(intent, token) {
		state.cacheBusy = true;
		setBusy();
		if (!intent.append) summary.textContent = _('Loading...');
		var tags = intent.tag === '__all__' ? allTags
			: intent.tag === '__abroad__' ? allTags.filter(function(t) {
				return cacheRole(t) === 'abroad' || cacheRole(t) === 'warm';
			}) : [ intent.tag ];
		var collected = [], errors = [], remaining = tags.length, total = 0;
		tags.forEach(function(tag) {
			callPluginGet('cache_entries', tag, '', intent.cursor, 100, intent.q,
				intent.answerIp, intent.type, intent.status, intent.expired).then(function(res) {
				if (res && res.ok === false) throw new Error(res.code || res.message || 'request failed');
				var d = parseBody(res);
				if (!d || d.ok === false || !d.entries) throw new Error((d && (d.code || d.message)) || 'no cache entries');
				d.entries.forEach(function(e) {
					/* Keep the owning tag on every row: delete/flush must target
					 * the same instance that supplied the entry. */
					e._tag = tag;
					collected.push(e);
				});
				total += d.total_entries != null ? d.total_entries : d.entries.length;
				if (!intent.all) state.cursor = d.next_cursor;
			}).catch(function(err) {
				errors.push(tag + ': ' + (err && err.message ? err.message : _('unknown error')));
			}).then(function() {
				if (--remaining > 0) return;
				var current = token === state.cacheSeq;
				state.cacheBusy = false;
				setBusy();
				if (!current) {
					var pending = state.cachePending;
					state.cachePending = null;
					if (pending) runCache(pending, ++state.cacheSeq);
					return;
				}
				if (errors.length) {
					summary.textContent = _('Cache entries load failed:') + " " + errors.join(' · ');
					renderCache();
					return;
				}
				if (intent.all) {
					collected.sort(function(a, b) {
						return (b.last_access_unix_ms || 0) - (a.last_access_unix_ms || 0);
					});
					state.entries = collected;
					state.cursor = undefined; /* aggregate view loads one page per instance */
				} else {
					state.entries = intent.append ? state.entries.concat(collected) : collected;
				}
				state.total = total;
				state.loadedVersion = intent.version;
				renderCache();
				var pending2 = state.cachePending;
				state.cachePending = null;
				if (pending2) runCache(pending2, ++state.cacheSeq);
			});
		});
	}

	function loadStats() {
		var token = ++state.statsSeq;
		if (state.statsBusy) {
			state.statsPending = true;
			return;
		}
		runStats(token);
	}

	function runStats(token) {
		state.statsBusy = true;
		setBusy();
		summary.textContent = _('Loading...');
		var range = rangeState ? rangeState.get() : { since: Date.now() - DAY_MS, until: Date.now() };
		callStats('top_qnames', range.since, range.until, undefined, undefined, 100).then(function(res) {
			if (token !== state.statsSeq) return;
			if (res && res.ok === false) throw new Error(res.code || res.message || 'request failed');
			var d = parseBody(res);
			if (!d) throw new Error('no top_qnames response');
			if (d.ok === false) throw new Error(d.code || d.message || 'request failed');
			state.rows = d.rows || [];
			state.sampleSize = d.sample_size || 0;
			state.truncated = !!d.sample_truncated;
		}).catch(function(err) {
			if (token !== state.statsSeq) return;
			summary.textContent = _('Query stats load failed:') + " " + (err && err.message ? err.message : _('unknown error'));
		}).then(function() {
			var current = token === state.statsSeq;
			state.statsBusy = false;
			setBusy();
			if (current) renderStats();
			if (state.statsPending) {
				state.statsPending = false;
				runStats(++state.statsSeq);
			}
		});
	}

	function load() {
		if (state.view === 'cache') loadCache(false, undefined);
		else loadStats();
	}

	/* Cache-only controls live in one details block. Hide the whole block in
	 * the statistics view instead of leaving an empty "more filters" entry. */
	function applyViewVisibility() {
		var cacheView = state.view === 'cache';
		more.style.display = cacheView ? '' : 'none';
		[ cacheSel, ipInput, typeSel, statusSel, expiredCb, deleteFilterBtn, flushBtn ].forEach(function(node) {
			node.style.display = cacheView ? '' : 'none';
		});
	}

	function setView(id) {
		if (id !== 'cache' && id !== 'stats')
			return;
		var changed = state.view !== id;
		state.view = id;
		applyViewVisibility();
		if (changed)
			load();
	}

	function deleteByFilter() {
		if (state.deleting) {
			summary.textContent = _('A delete is already in progress; please wait');
			return;
		}
		var q = state.q.trim(), ip = state.answerIp.trim();
		if (!q && !ip && !state.type && !state.status && !state.includeExpired) {
			summary.textContent = _('Enter a domain, answer IP or select a type/status filter before deleting');
			return;
		}
		/* Never delete against stale rows. A filter change may still be inside
		 * its debounce window, or a reload in flight; visibleEntries() would
		 * then describe the PREVIOUS filter while the confirmation text claims
		 * the new one. Refuse, and kick off the reload that makes it safe. */
		if (state.cacheBusy || state.loadedVersion !== filterVersion()) {
			summary.textContent = _('Filter changes are still loading; please wait before deleting');
			loadCache(false, undefined);
			return;
		}
		/* Type/status/expired are client-only filters (the core entries API
		 * has no server-side equivalent). When any is active, delete exactly
		 * the rows currently visible via their ids — what you see is what is
		 * deleted. Otherwise use the server-side qname/answer_ip filter, which
		 * also covers un-loaded rows. Both modes derive from this one filter. */
		var aggregate = isMulti();
		var clientFiltered = aggregate || !!(state.type || state.status || state.includeExpired);
		var visible = visibleEntries();
		var groups = {};
		visible.forEach(function(e) {
			if (e.id == null) return;
			var t = e._tag || cacheTag;
			if (!groups[t]) groups[t] = [];
			groups[t].push(e.id);
		});
		if (clientFiltered && !visible.length) {
			summary.textContent = _('The current filter matches nothing; no entries to delete');
			return;
		}
		if (clientFiltered && visible.length > 500) {
			/* rpcd rejects >500 ids; say so up front instead of letting the
			 * request fail after the user confirmed a larger promise. */
			summary.textContent = _('Too many entries selected (%s); narrow the filter to at most 500').format(visible.length);
			return;
		}
		var scope = _('Delete filtered cache from plugin "%s"?').format(
			aggregate ? selectedTagLabel() : cacheTag) + '\n';
		if (clientFiltered) {
			scope += _('Mode: delete only the %s currently visible, loaded entries.').format(visible.length) + '\n' +
				_('Applied filters: domain "%s", answer IP "%s", type "%s", status "%s", expired "%s".')
					.format(q || _('Any'), ip || _('Any'), state.type || _('All'),
						state.status || _('All'), state.includeExpired ? _('Include expired') : _('Exclude expired')) + '\n';
		} else {
			scope += _('Mode: delete all server-side matching entries, including not-yet-loaded ones.') + '\n' +
				_('Applied filters: domain contains "%s", answer IP "%s".').format(q || _('Any'), ip || _('Any')) + '\n';
		}
		scope += _('This cannot be undone.');
		modal.confirm(_('Delete filtered cache?'), scope, { destructive: true }).then(function(ok) {
			if (!ok) return;
			state.deleting = true;
			setBusy();
			summary.textContent = _('Deleting...');
			/* In the aggregate view each instance owns its ids; issue one
			 * request per instance instead of trusting a mixed id list. */
			var targets = aggregate ? Object.keys(groups) : [ cacheTag ];
			var chain = Promise.resolve();
			var deleted = 0;
			targets.forEach(function(t) {
				chain = chain.then(function() {
					return callPluginMutate('cache_delete_filter', t, undefined, undefined, undefined,
						undefined, clientFiltered ? undefined : q, clientFiltered ? undefined : ip,
						clientFiltered ? groups[t].join(',') : undefined).then(function(res) {
						if (res && res.ok === false) {
							if (res.code === 'too_many_ids')
								throw new Error(_('Too many entries; narrow the filter to at most 500'));
							throw new Error(res.code || res.message);
						}
						var d = parseBody(res);
						if (!d || d.ok === false) throw new Error((d && (d.code || d.message)) || 'request failed');
						deleted += d.deleted_entries || 0;
					});
				});
			});
			chain.then(function() {
				summary.textContent = _('Deleted') + "  " + deleted + " " + _('cache entries');
			}).catch(function(err) {
				summary.textContent = _('Delete by filter failed:') + " " + (err && err.message ? err.message : _('unknown error'));
			}).then(function() {
				state.deleting = false;
				setBusy();
				loadCache(false, undefined);
			});
		});
	}

	var debounceTimer = null;
	qInput.addEventListener('input', function() {
		state.q = qInput.value;
		if (debounceTimer) window.clearTimeout(debounceTimer);
		if (state.view === 'cache') {
			debounceTimer = window.setTimeout(function() { loadCache(false, undefined); }, 300);
		} else {
			debounceTimer = window.setTimeout(renderStats, 100);
		}
	});
	ipInput.addEventListener('input', function() {
		state.answerIp = ipInput.value;
		if (debounceTimer) window.clearTimeout(debounceTimer);
		debounceTimer = window.setTimeout(function() { loadCache(false, undefined); }, 300);
	});
	typeSel.addEventListener('change', function() { state.type = typeSel.value; renderCache(); });
	statusSel.addEventListener('change', function() { state.status = statusSel.value; renderCache(); });
	expiredCb.addEventListener('change', function() { state.includeExpired = !!expiredCb.checked; renderCache(); });
	deleteFilterBtn.addEventListener('click', deleteByFilter);
	refreshBtn.addEventListener('click', load);
	cacheSel.addEventListener('change', function() { loadCache(false, undefined); });
	flushBtn.addEventListener('click', function() {
		var targets = activeTags();
		modal.confirm(_('Flush all cache entries?'),
			_('This clears every cached entry in “%s”; later queries will reach the upstream again.').format(targets.join(', ')),
			{ destructive: true }).then(function(ok) {
			if (!ok) return;
			var chain = Promise.resolve();
			targets.forEach(function(t) {
				chain = chain.then(function() {
					return callPluginMutate('cache_flush', t, undefined, undefined, undefined,
						undefined, undefined, undefined).then(function(res) {
						if (res && res.ok === false) throw new Error(res.code || res.message);
						var d = parseBody(res);
						if (!d || d.ok === false) throw new Error((d && (d.code || d.message)) || 'request failed');
					});
				});
			});
			chain.then(function() { loadCache(false, undefined); }).catch(function(err) {
				summary.textContent = _('Flush failed:') + " " + (err && err.message ? err.message : _('unknown error'));
			});
		});
	});
	EVENTS.range = function() {
		if (state.view === 'stats') loadStats();
	};

	wrap.appendChild(filterBar);
	wrap.appendChild(summary);
	wrap.appendChild(tableWrap);
	wrap.appendChild(foot);
	applyViewVisibility();
	wrap.setView = setView;
	load();
	return wrap;
}

/* ── Unified analysis + diagnostics panels ──────────────────────────────────
 * "域名分析" folds the former Domains and Records tabs into one place: a
 * single segmented control moves between aggregated stats, cache entries and
 * the per-query record log. "诊断" folds active probing and plugin runtime
 * control together. Both reuse the existing server-driven panels so no data
 * contract or detail-drawer wiring changes. */
function buildAnalysis(opts) {
	opts = opts || {};
	var host = E('div', { 'class': 'ox-analysis' });
	var seg = E('div', { 'class': 'ox-seg' });
	var segments = [
		{ id: 'stats', label: _('Query stats') },
		{ id: 'cache', label: _('Cache entries') },
		{ id: 'records', label: _('Records') }
	];
	var current = (opts.filter && opts.filter.view) || 'stats';
	/* Lazily build the domain panel. When the Records view is the entry point,
	 * constructing it would fire a top_qnames request for a hidden panel. */
	var domainHost = E('div', { 'class': 'domain-panel-host' });
	var domain = null;
	var recordsHost = E('div', { 'class': 'ox-analysis-records' });
	var recordsView = null;
	var body = E('div', { 'class': 'ox-analysis-body' }, [ domainHost, recordsHost ]);
	var buttons = [];

	/* Query stats is aggregated over a time window, so the same range selector
	 * used on Overview belongs here too. It is only relevant to the stats view
	 * (cache entries are a live snapshot), so hide it for cache/records. Range
	 * changes already reach the domain panel via EVENTS.range -> loadStats(). */
	var rangeBarHost = E('div', { 'class': 'ox-analysis-range' });
	var statsRangeBar = null;
	if (opts.rangeState && opts.onRange) {
		statsRangeBar = buildRangeBar(opts.rangeState, opts.onRange);
		rangeBarHost.appendChild(statsRangeBar);
	}

	function ensureDomain(id) {
		if (!domain) {
			domain = buildDomainPanel(opts.rangeState, id, opts.cacheTags);
			DOM.content(domainHost, domain);
			return;
		}
		if (domain.setView)
			domain.setView(id);
	}

	function show(id) {
		current = id;
		buttons.forEach(function(b) { b.classList.toggle('on', b.getAttribute('data-seg') === id); });
		rangeBarHost.style.display = id === 'stats' ? '' : 'none';
		if (statsRangeBar && statsRangeBar.syncRange)
			statsRangeBar.syncRange();
		if (id === 'records') {
			domainHost.style.display = 'none';
			/* CSS hides .ox-analysis-records by default; an empty inline
			 * value falls back to that rule, so set an explicit value. */
			recordsHost.style.display = 'block';
			if (!recordsHost.firstChild) {
				recordsView = recordsPanel.render({
					'filter': opts.filter,
					'openDetail': opts.openDetail,
					'addRule': opts.addRule
				});
				DOM.content(recordsHost, recordsView);
			}
		} else {
			recordsHost.style.display = 'none';
			domainHost.style.display = '';
			ensureDomain(id);
		}
	}
	segments.forEach(function(s) {
		var b = E('button', { 'type': 'button', 'class': 'btn cbi-button cbi-button-neutral',
			'data-seg': s.id }, s.label);
		b.addEventListener('click', function() { show(s.id); });
		buttons.push(b);
		seg.appendChild(b);
	});
	/* Chain onto the view-level state handler: it updates the shared filter
	 * object, this one opens Records. Installing a second analysis panel
	 * displaces the first, so a stale panel can never re-open itself. */
	var previousFilterHandler = EVENTS.recordFilter;
	var onRecordFilter = function(ev) {
		/* Forward only to a panel that is still mounted in the document. */
		if (previousFilterHandler &&
			(!previousFilterHandler._host || previousFilterHandler._host.isConnected !== false))
			previousFilterHandler(ev);
		show('records');
	};
	onRecordFilter._host = host;
	EVENTS.recordFilter = onRecordFilter;
	host.appendChild(seg);
	host.appendChild(rangeBarHost);
	host.appendChild(body);
	show(current);
	return host;
}

/* 运行时插件控制单独成页。原来的「查询」主动探测与「诊断」里的
 * 内核完整探测是同一个 core_probe 后端功能，已合并到诊断页一处，
 * 这里不再重复提供第二套探测 UI。 */
function buildPlugins() {
	return E('div', { 'class': 'ox-diagnostics' }, [
		E('div', { 'class': 'metric-panel' }, [
			E('div', { 'class': 'metric-panel-title' }, _('Plugins')),
			pluginsPanel.render()
		])
	]);
}

function parseCacheTags(content) {
	/* Collect every plugins[] cache item tag. Supports the three-tier layout
	 * (cache_cn / cache_abroad / cache_other) and falls back to the legacy
	 * single cache_main for old configs. */
	var inPlugins = false, itemTag = '', itemType = '';
	var tags = [];
	var lines = String(content || '').split('\n');
	function finishItem() {
		if (itemTag && /^cache$/i.test(itemType)) tags.push(itemTag);
		itemTag = ''; itemType = '';
	}
	for (var i = 0; i < lines.length; i++) {
		var line = lines[i].replace(/(^|\s)#.*$/, '$1');
		var top = line.match(/^([A-Za-z_][A-Za-z0-9_]*):/);
		if (top) {
			if (inPlugins) finishItem();
			inPlugins = top[1] === 'plugins';
			continue;
		}
		if (!inPlugins) continue;
		if (/^\s*-\s/.test(line)) { finishItem(); }
		var t = line.match(/^\s*-?\s*tag:\s*(?:"([A-Za-z0-9_-]+)"|'([A-Za-z0-9_-]+)'|([A-Za-z0-9_-]+))/);
		if (t && !itemTag) itemTag = t[1] || t[2] || t[3] || '';
		var y = line.match(/^\s*-?\s*type:\s*(?:"([A-Za-z0-9_]+)"|'([A-Za-z0-9_]+)'|([A-Za-z0-9_]+))/i);
		if (y && !itemType) itemType = y[1] || y[2] || y[3] || '';
	}
	finishItem();
	if (!tags.length) tags.push('cache_main');
	return tags;
}
/* Parse the size of each cache instance from the YAML config text. */
function parseCacheSizes(content) {
	var sizes = {};
	var lines = String(content || '').split('\n');
	var current = '';
	for (var i = 0; i < lines.length; i++) {
		var line = lines[i].replace(/(^|\s)#.*$/, '$1');
		var t = line.match(/^\s*-?\s*tag:\s*(?:"([A-Za-z0-9_-]+)"|'([A-Za-z0-9_-]+)'|([A-Za-z0-9_-]+))/);
		if (t) current = t[1] || t[2] || t[3] || '';
		var sz = line.match(/^\s*size:\s*(\d+)/);
		if (sz && /^cache/.test(current)) sizes[current] = parseInt(sz[1], 10);
	}
	return sizes;
}

/* The config file is the primary source, but a config that failed to load (or
 * an older rpcd that cannot read it) must not hide live cache instances: the
 * Prometheus families carry the same plugin_tag as a label. Merge both and
 * keep the canonical three-tier order. */
function cacheTagsFromMetrics(metrics) {
	var seen = {};
	[ 'cache_lookup_total', 'cache_hit_total', 'cache_entry_count', 'cache_miss_total' ].forEach(function(name) {
		metricLabelValues(metrics, name, 'plugin_tag').forEach(function(tag) {
			if (/^cache/i.test(tag)) seen[tag] = true;
		});
	});
	return Object.keys(seen);
}
function resolveCacheTags(configTags, metrics) {
	var order = { cache_cn: 0, cache_abroad: 1, cache_other: 2, cache_warm: 3, cache_main: 9 };
	var seen = {};
	var metricTags = cacheTagsFromMetrics(metrics || {});
	/* A bare "cache" metrics family is a generic label in older fixtures and
	 * not a configured instance. Only use it when the config offered no tags. */
	if (configTags && configTags.length)
		metricTags = metricTags.filter(function(t) { return t !== 'cache'; });
	(configTags || []).concat(metricTags).forEach(function(tag) {
		if (tag && /^cache/i.test(tag)) seen[tag] = true;
	});
	var tags = Object.keys(seen).sort(function(a, b) {
		var ai = order[a] != null ? order[a] : 9;
		var bi = order[b] != null ? order[b] : 9;
		return ai - bi || a.localeCompare(b);
	});
	return tags.length ? tags : [ 'cache_main' ];
}
function cacheRole(tag) {
	if (/warm/i.test(tag)) return 'warm';
	if (/cn$/i.test(tag)) return 'cn';
	if (/abroad/i.test(tag)) return 'abroad';
	if (/other|local/i.test(tag)) return 'other';
	return 'main';
}

function fetchRange(data, range, errors) {
	// rpc.declare() with an array `params` binds arguments by position.
	// Passing an object here nests it under the first key, so rpcd sees
	// kind={...} and no time window and answers invalid_query.
	return Promise.all([
		settled(callStats('plugins', range.since, range.until), 'plugins', errors),
		settled(callStats('latency', range.since, range.until), 'latency', errors),
		settled(callStats('timeseries', range.since, range.until, 'auto', 60), 'timeseries', errors),
		settled(callStats('top_clients', range.since, range.until, undefined, undefined, 100), 'top_clients', errors),
		settled(callStats('qtype', range.since, range.until), 'qtype', errors),
		settled(callStats('rcode', range.since, range.until), 'rcode', errors),
		settled(callStats('top_qnames', range.since, range.until, undefined, undefined, 100), 'top_qnames', errors)
	]).then(function(r) {
		data.stats = parseChannel(r[0], 'plugins', errors) || { stats: [], query_total: 0 };
		data.latency = parseChannel(r[1], 'latency', errors) || {};
		data.timeseries = parseChannel(r[2], 'timeseries', errors) || { points: [] };
		data.clients = parseChannel(r[3], 'top_clients', errors) || { rows: [] };
		data.qtype = parseChannel(r[4], 'qtype', errors) || { rows: [] };
		data.rcode = parseChannel(r[5], 'rcode', errors) || { rows: [] };
		data.top_qnames = parseChannel(r[6], 'top_qnames', errors) || { rows: [] };
		data.stats.top_clients = data.clients.rows || [];
		return data;
	});
}

return view.extend({
	load: function() {
		var errors = [];
		var data = { errors: errors, rangeState: makeRangeState(), cacheTag: 'cache_main', cacheTags: ['cache_main'] };
		var range = data.rangeState.get();
		return Promise.all([
			fetchRange(data, range, errors),
			settled(callSnapshot(), 'metrics', errors),
			settled(callStatus(), 'status', errors),
			settled(callConfigRead(), 'config', errors),
			settled(callSummary(range.since, range.until), 'stats_summary', errors)
		]).then(function(r) {
			data.metrics = parsePrometheusReply(r[1]);
			/* P3-4/O6: stats_summary is one JSON document, not an encoded
			 * body. A failed call leaves summary unset so every migrated
			 * panel falls back to the local口径 functions. */
			data.summary = summaryFromReply(r[4]);
			data.system = (r[2] && typeof r[2] == 'object' ? r[2] : {});
			var cfg = r[3] && r[3].ok !== false ? r[3] : null;
			var configTags = [];
			if (cfg && cfg.content) {
				configTags = parseCacheTags(cfg.content);
				data.cacheSizes = parseCacheSizes(cfg.content);
			}
			/* Merge config and live Prometheus tags: if config_read failed or
			 * the deployed file uses a new tag name, instances still show up.
			 * Keep the config-derived tags so Live refreshes drop instances
			 * removed from config.yaml instead of accumulating stale ones. */
			data.configTags = configTags;
			data.cacheTags = resolveCacheTags(configTags, data.metrics);
			data.cacheTag = data.cacheTags[0];
			data.rangeState.cacheTag = data.cacheTag;
			data.rangeState.cacheTags = data.cacheTags;
			return data;
		});
	},
	render: function(data) {
		var catalogueState = { expanded: false };
		var overviewHost = E('div', {});
		function renderOverview() {
			DOM.content(overviewHost, buildOverview(data.stats, data.metrics, data.system,
				data.latency, data.timeseries, {
					rangeBar: buildRangeBar(data.rangeState, onRange),
					insights: buildInsightPanel(data),
					cacheTags: data.cacheTags,
					cacheSizes: data.cacheSizes,
					summary: data.summary
				}));
		}
		var bannerHost = E('div', {});
		var rangeSeq = 0;
		var liveTimer = null;
		var detachObserver = null;
		function isAttached(node) {
			return !!(node && document.body && typeof document.body.contains === 'function' &&
				document.body.contains(node));
		}
		function clearLive() {
			if (liveTimer) {
				window.clearInterval(liveTimer);
				liveTimer = null;
			}
		}
		function refreshRange() {
			if (!isAttached(host)) {
				stopLive();
				return;
			}
			var token = ++rangeSeq;
			var errors = [];
			var range = data.rangeState.get();
			Promise.all([
				fetchRange(data, range, errors),
				settled(callSnapshot(), 'metrics', errors),
				settled(callSummary(range.since, range.until), 'stats_summary', errors)
			]).then(function(r) {
				if (token !== rangeSeq) return; /* a newer range superseded this one */
				if (r[1]) data.metrics = parsePrometheusReply(r[1]);
				data.summary = summaryFromReply(r[2]);
				data.cacheTags = resolveCacheTags(data.configTags || [], data.metrics);
				data.rangeState.cacheTags = data.cacheTags;
				data.errors = errors;
				DOM.content(bannerHost, errorBanner(data.errors || []) || '');
				renderOverview();
				window.dispatchEvent(new CustomEvent('oxidns-range-change'));
			});
		}
		function onRange(key) {
			if (!isAttached(host))
				return;
			data.rangeState.key = key;
			clearLive();
			if (key === 'live')
				liveTimer = window.setInterval(refreshRange, 30000);
			refreshRange();
		}
		renderOverview();
		DOM.content(bannerHost, errorBanner(data.errors || []) || '');

		/* A filter may be requested before the lazily rendered Records tab
		 * exists. Keep it in shared state. The analysis panel installs the
		 * active "open Records" handler via EVENTS.recordFilter; this handler
		 * only records the filter values, so repeated renders cannot stack up
		 * competing listeners or reopen detached panels. */
		var recordFilter = { qname: '', client: '', view: null };
		var onRecordFilterState = function(ev) {
			var f = (ev && ev.detail) || {};
			if (f.qname != null) recordFilter.qname = f.qname;
			if (f.client != null) recordFilter.client = f.client;
			recordFilter.view = 'records';
		};
		EVENTS.recordFilter = onRecordFilterState;

		var analysisOpts = {
			'rangeState': data.rangeState,
			'cacheTags': data.cacheTags,
			'onRange': onRange,
			'filter': recordFilter,
			'onFilterState': onRecordFilterState,
			'openDetail': function(id) { showRecordDetail({ 'id': id }); },
			'addRule': function(name) { pluginsPanel.addRuleDialog(name); }
		};
		var content = tabs.build([
			{ id: 'overview', title: _('Overview'), render: function() { return overviewHost; } },
			{ id: 'domains', title: _('Domains'), hashes: [ 'records' ], render: function() {
				return buildAnalysis(analysisOpts);
			} },
			{ id: 'plugins', title: _('Plugins'), hashes: [ 'query', 'plugins' ], render: function() {
				return buildPlugins();
			} },
			{ id: 'all-metrics', title: _('All Metrics'), render: function() {
				return buildAllMetrics(data.metrics, catalogueState);
			} }
		]);
		var host = shell.wrap('metrics', [ bannerHost, content ]);
		/* tabs.build() dispatches cbi-tab-inactive/active on its panes; those
		 * events bubble to host. Pause Live polling while a Metrics sub-tab is
		 * inactive and resume it when returning, instead of firing ~10 rpcd
		 * calls every 30s into a hidden panel. */
		function onTabInactive() {
			clearLive();
			rangeSeq++;
		}
		function onTabActive() {
			if (isAttached(host) && data.rangeState.key === 'live' && !liveTimer)
				liveTimer = window.setInterval(refreshRange, 30000);
		}
		function stopLive() {
			clearLive();
			/* Invalidate in-flight range refreshes from this render. */
			rangeSeq++;
			if (EVENTS.recordFilter === onRecordFilterState)
				EVENTS.recordFilter = null;
		}
		function dispose() {
			stopLive();
			host.removeEventListener('cbi-tab-inactive', onTabInactive);
			host.removeEventListener('cbi-tab-active', onTabActive);
			if (detachObserver) {
				detachObserver.disconnect();
				detachObserver = null;
			}
		}
		host.addEventListener('cbi-tab-inactive', onTabInactive);
		host.addEventListener('cbi-tab-active', onTabActive);
		host.cleanup = stopLive;
		/* LuCI does not call host.cleanup on navigation by itself. Watch the
		 * view container so leaving Metrics stops the 30s Live timer instead
		 * of polling detached DOM forever (0.2.1 leftover). host.cleanup()
		 * stays reusable; only an actual detach disposes the observers. */
		var viewHost = document.getElementById('view');
		if (viewHost && typeof MutationObserver === 'function') {
			detachObserver = new MutationObserver(function() {
				if (!isAttached(host))
					dispose();
			});
			detachObserver.observe(viewHost, { 'childList': true });
		}
		return host;
	},
	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
