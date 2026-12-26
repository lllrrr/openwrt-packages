'require view';
'require rpc';
'require ui';
'require view.oxidns.shell as shell';
'require view.oxidns.styles as styles';

/*
 * OxiDNS Statistics page. Replaces the former Metrics view entirely:
 * five summary blocks, no in-page navigation, three time windows.
 * Data comes from rpcd stats_summary and recorder_stats('plugins').
 * Privacy-chain queries are excluded; their Quad9 upstream requests are
 * folded into quad9_dot_abroad so upstream totals stay complete.
 */

styles.inject();

/* Page-specific layout helpers (all colors inherit .oxidns-ui tokens). */
function injectStatsStyles() {
	if (document.getElementById('oxidns-stats-view-styles')) return;
	var s = document.createElement('style');
	s.id = 'oxidns-stats-view-styles';
	s.textContent =
		'.oxidns-ui .window-bar{display:flex;align-items:center;justify-content:space-between;gap:12px;' +
		'background:var(--ox-surface);border:1px solid var(--ox-line);border-radius:var(--ox-radius);' +
		'padding:10px 14px;margin:0 0 14px;flex-wrap:wrap}' +
		'.oxidns-ui .segmented{display:inline-flex;border:1px solid var(--ox-line);border-radius:var(--ox-radius);overflow:hidden}' +
		'.oxidns-ui .segmented button{border:0;border-right:1px solid var(--ox-line);background:var(--ox-surface);' +
		'color:var(--ox-mute);padding:5px 12px;font-size:12px;cursor:pointer}' +
		'.oxidns-ui .segmented button:last-child{border-right:0}' +
		'.oxidns-ui .segmented button.active{background:var(--ox-oxy);color:#fff}' +
		'.oxidns-ui .split{display:grid;grid-template-columns:300px 1fr;gap:20px;align-items:center}' +
		'.oxidns-ui .ox-routing-bars{display:flex;flex-direction:column;gap:7px}' +
		'.oxidns-ui .ox-routing-row{display:grid;grid-template-columns:170px 1fr 56px 62px;align-items:center;gap:10px;font-size:12px}' +
		'.oxidns-ui .ox-routing-name{color:var(--ox-mute);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
		'.oxidns-ui .ox-routing-pct{text-align:right;font-family:var(--ox-mono);font-weight:600}' +
		'.oxidns-ui .ox-routing-cnt{text-align:right;font-family:var(--ox-mono);color:var(--ox-faint);font-size:11px}' +
		'.oxidns-ui .group-line td{background:var(--ox-surface-2);font-weight:600;font-size:11.5px;color:var(--ox-mute);padding:5px 10px}' +
		'.oxidns-ui .total-line td{font-weight:600;border-top:1px solid var(--ox-line);background:var(--ox-surface-2)}' +
		'.oxidns-ui .muted{color:var(--ox-faint);font-size:11.5px}' +
		'@media(max-width:900px){.oxidns-ui .split{grid-template-columns:1fr}' +
		'.oxidns-ui .ox-routing-row{grid-template-columns:130px 1fr 48px 54px}}';
	document.head.appendChild(s);
}
injectStatsStyles();

var callSummary = rpc.declare({
	object: 'luci.oxidns', method: 'stats_summary',
	params: ['since_ms', 'until_ms'], expect: { '': {} }
});
var callStats = rpc.declare({
	object: 'luci.oxidns', method: 'recorder_stats',
	params: ['kind', 'since_ms', 'until_ms', 'bucket', 'buckets', 'limit'],
	expect: { '': {} }
});

var WINDOWS = [
	{ key: '30m', label: _('30 min'),  span: 1800000, slices: 3 },
	{ key: '1h',  label: _('1 hour'),  span: 3600000, slices: 3 },
	{ key: '4h',  label: _('4 hours'), span: 14400000, slices: 3 }
];

/* Mutually exclusive routing tags. log_cn_apple_req was missing from the old
 * ROUTING list, which left a 0.4% gap against the region donut. */
var ROUTING = [
	{ tag: 'log_cn_geo_req',      name: _('CN request (geosite hit)'), color: 1 },
	{ tag: 'log_cache_abroad',    name: _('Abroad cache'),             color: 3 },
	{ tag: 'log_abroad_req',      name: _('Abroad request'),           color: 4 },
	{ tag: 'log_cache_cn',        name: _('CN cache'),                 color: 2 },
	{ tag: 'log_blocked',         name: _('Blocked'),                  color: 8 },
	{ tag: 'log_security',        name: _('Security block'),           color: 8 },
	{ tag: 'log_cn_learned_req',  name: _('CN request (learned)'),     color: 5 },
	{ tag: 'log_cn_apple_req',    name: _('CN request (Apple direct)'),color: 5 },
	{ tag: 'log_internal',        name: _('Internal group'),           color: 9 },
	{ tag: 'log_local',           name: _('Local answer'),             color: 9 },
	{ tag: 'log_cache_internal',  name: _('Internal cache'),           color: 9 }
];

/* Privacy-chain upstreams share the same Quad9 backend; fold them into the
 * abroad upstream so the per-upstream table covers all upstream traffic. */
var UPSTREAM_ALIAS = {
	'quad9_dot_1': 'quad9_dot_abroad',
	'quad9_dot_2': 'quad9_dot_abroad'
};
var UPSTREAM_CN = [ 'alidns_doh', 'szptt_udp', 'alidns_doq' ];
var UPSTREAM_ABROAD = [ 'quad9_dot_abroad', 'google_dot' ];

/* Trend is computed by querying stats_summary over three consecutive slices. */

function fmt(v) {
	var n = Number(v) || 0;
	return n.toLocaleString('en-US');
}
function pct(v) {
	return (Number(v) || 0).toFixed(1) + '%';
}
function num(v) {
	return Number(v) || 0;
}
function settled(promise, key, errors) {
	return promise.then(function(res) {
		var inner = parseBody(res);
		var outerFail = res && res.ok === false;
		var innerFail = inner && inner.ok === false;
		if (outerFail || innerFail) {
			var detail = outerFail ? res : inner;
			errors.push(key + ': ' + (detail.code || detail.message || 'request failed'));
		}
		return res;
	}, function(err) {
		errors.push(key + ': ' + (err && err.message ? err.message : 'request failed'));
		return null;
	});
}
function parseBody(reply) {
	if (!reply) return null;
	if (typeof reply === 'object' && typeof reply.body === 'string') {
		try { return JSON.parse(reply.body); } catch (e) { return null; }
	}
	return (typeof reply === 'object' && reply.body) ? reply.body : reply;
}
function summaryOf(reply) {
	var doc = parseBody(reply);
	return (doc && doc.ok === true) ? doc : null;
}
function statsOf(reply) {
	var doc = parseBody(reply);
	if (!doc) return { stats: [], query_total: 0 };
	return doc;
}
function tagCounts(stats) {
	var out = {};
	var list = (stats && Array.isArray(stats.stats)) ? stats.stats : [];
	for (var i = 0; i < list.length; i++) {
		var t = list[i].tag;
		if (!t) continue;
		out[t] = num(list[i].query_total) || num(list[i].executed);
	}
	return out;
}
function windowFor(key) {
	var w = WINDOWS[0];
	for (var i = 0; i < WINDOWS.length; i++)
		if (WINDOWS[i].key === key) w = WINDOWS[i];
	return w;
}
function rangeFor(key, now) {
	var w = windowFor(key);
	return { since: now - w.span, until: now };
}
function chartPanel(title, content, help) {
	return E('div', { 'class': 'metric-panel' }, [
		E('div', { 'class': 'metric-panel-title' }, title),
		content,
		help ? E('div', { 'class': 'metric-panel-help' }, help) : null
	]);
}
function card(label, value, note) {
	return E('div', { 'class': 'metric-card' }, [
		E('div', { 'class': 'metric-label' }, label),
		E('div', { 'class': 'metric-value' }, value),
		E('div', { 'class': 'metric-note' }, note)
	]);
}
function legendDot(color, text) {
	return E('span', { 'class': 'legend-item' }, [
		E('i', { 'class': 'series-' + color }),
		document.createTextNode(text)
	]);
}
function svgDonut(slices, centerValue, centerSub) {
	var size = 132, stroke = 20, cx = size / 2, cy = size / 2;
	var r = (size - stroke) / 2, circ = 2 * Math.PI * r;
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
	var sum = 0, offset = 0;
	slices.forEach(function(s) { sum += s.value || 0; });
	slices.forEach(function(s) {
		var frac = sum ? (s.value || 0) / sum : 0;
		var len = frac * circ;
		if (len <= 0) return;
		svg.appendChild(el('circle', {
			'cx': cx, 'cy': cy, 'r': r, 'fill': 'none', 'stroke-width': stroke,
			'stroke-dasharray': len.toFixed(3) + ' ' + (circ - len).toFixed(3),
			'stroke-dashoffset': (-offset).toFixed(3),
			'transform': 'rotate(-90 ' + cx + ' ' + cy + ')',
			'class': 'donut-seg donut-seg-' + s.color
		}, s.label));
		offset += len;
	});
	if (centerValue !== undefined)
		svg.appendChild(el('text', { 'x': cx, 'y': cy + (centerSub ? -2 : 5),
			'text-anchor': 'middle', 'class': 'donut-center-value' }, centerValue));
	if (centerSub)
		svg.appendChild(el('text', { 'x': cx, 'y': cy + 14,
			'text-anchor': 'middle', 'class': 'donut-center-sub' }, centerSub));
	return svg;
}

/* ── 01 Routing share (exclusive) ─────────────────────────────────────── */
function buildRouting(region, counts) {
	var total = num(region.total);
	var cn = num(region.cn && region.cn.share);
	var ab = num(region.abroad && region.abroad.share);
	var ot = num(region.other && region.other.share);
	var donut = E('div', { 'class': 'ox-traffic' }, [
		svgDonut([
			{ value: num(region.abroad && region.abroad.total), color: 3, label: _('Abroad') },
			{ value: num(region.cn && region.cn.total), color: 2, label: _('CN') },
			{ value: num(region.other && region.other.total), color: 9, label: _('Other') }
		], fmt(total), _('Requests')),
		E('div', { 'class': 'stack-legend' }, [
			legendDot(3, _('Abroad') + ' ' + pct(ab)),
			legendDot(2, _('CN') + ' ' + pct(cn)),
			legendDot(9, _('Other') + ' ' + pct(ot))
		])
	]);

	var bars = E('div', { 'class': 'ox-routing-bars' });
	var maxPct = 1;
	var rows = [];
	for (var i = 0; i < ROUTING.length; i++) {
		var c = num(counts[ROUTING[i].tag]);
		if (c > 0) rows.push({ name: ROUTING[i].name, color: ROUTING[i].color, count: c,
			share: total ? c / total * 100 : 0 });
	}
	for (var j = 0; j < rows.length; j++)
		if (rows[j].share > maxPct) maxPct = rows[j].share;
	for (var k = 0; k < rows.length; k++) {
		var r = rows[k];
		bars.appendChild(E('div', { 'class': 'ox-routing-row' }, [
			E('span', { 'class': 'ox-routing-name' }, r.name),
			E('div', { 'class': 'rate-bar' }, E('div', {
				'class': 'rate-fill series-' + r.color,
				'style': 'width:' + (r.share / maxPct * 100).toFixed(1) + '%'
			})),
			E('span', { 'class': 'ox-routing-pct' }, pct(r.share)),
			E('span', { 'class': 'ox-routing-cnt' }, fmt(r.count))
		]));
	}

	return E('div', {}, [
		E('div', { 'class': 'metric-section' }, _('01 Routing share (exclusive)')),
		E('div', { 'class': 'metric-grid' }, [
			card(_('Total requests'), fmt(total), _('Selected recorder window, max 10,000 / 24h'))
		]),
		chartPanel(_('Traffic destination'), E('div', { 'class': 'split' }, [ donut, bars ]),
			_('Mutually exclusive; Other = blocked / local / internal. Abroad includes all Quad9 traffic.'))
	]);
}

/* ── 02 Upstream stats (success rate) ─────────────────────────────────── */
function foldUpstreams(list) {
	var merged = {};
	var order = [];
	for (var i = 0; i < list.length; i++) {
		var u = list[i];
		if (!u || !u.name) continue;
		var name = UPSTREAM_ALIAS[u.name] || u.name;
		if (!merged[name]) {
			merged[name] = { name: name, query: 0, success: 0, error: 0,
				latencyCount: 0, latencySumMs: 0 };
			order.push(name);
		}
		var m = merged[name];
		m.query += num(u.query);
		m.success += num(u.success);
		m.error += num(u.error);
		m.latencyCount += num(u.latencyCount);
		m.latencySumMs += num(u.latencySumMs);
	}
	var out = [];
	for (var j = 0; j < order.length; j++)
		if (merged[order[j]].query > 0) out.push(merged[order[j]]);
	return out;
}
function upstreamGroup(name) {
	if (UPSTREAM_CN.indexOf(name) >= 0) return _('Domestic forwarder');
	if (UPSTREAM_ABROAD.indexOf(name) >= 0) return _('Abroad forwarder (incl. Quad9)');
	return _('Internal forwarder');
}
function buildUpstream(counters) {
	var totals = (counters && counters.totals) || {};
	var rows = foldUpstreams((counters && counters.upstreams) || []);
	var sumQ = 0, sumS = 0;
	for (var i = 0; i < rows.length; i++) { sumQ += rows[i].query; sumS += rows[i].success; }

	var table = E('table', { 'class': 'table metric-table' }, [
		E('tr', {}, [
			E('th', {}, _('Upstream')), E('th', {}, _('Requests')),
			E('th', {}, _('Success rate')), E('th', {}, _('Avg latency')),
			E('th', {}, _('Errors'))
		])
	]);
	var lastGroup = '';
	for (var j = 0; j < rows.length; j++) {
		var u = rows[j];
		var group = upstreamGroup(u.name);
		if (group !== lastGroup) {
			table.appendChild(E('tr', { 'class': 'group-line' },
				E('td', { colspan: '5' }, group)));
			lastGroup = group;
		}
		var rate = u.query ? u.success / u.query * 100 : 0;
		var avg = u.latencyCount ? u.latencySumMs / u.latencyCount : 0;
		table.appendChild(E('tr', {}, [
			E('td', { 'class': 'mono' }, u.name),
			E('td', { 'class': 'num' }, fmt(u.query)),
			E('td', { 'class': 'num' }, E('div', { 'class': 'rate-cell' }, [
				E('div', { 'class': 'rate-bar' }, E('div', {
					'class': 'rate-fill ' + (rate >= 95 ? 'series-2' : (rate >= 70 ? 'series-3' : 'series-8')),
					'style': 'width:' + rate.toFixed(1) + '%'
				})),
				document.createTextNode(pct(rate))
			])),
			E('td', { 'class': 'num' }, fmt(Math.round(avg)) + ' ms'),
			E('td', { 'class': 'num' }, fmt(u.error))
		]));
	}

	return E('div', {}, [
		E('div', { 'class': 'metric-section' }, _('02 Upstream stats (success rate)')),
		E('div', { 'class': 'metric-grid' }, [
			card(_('Forwarded requests'), fmt(totals.forwardQuery), _('Cumulative since core start')),
			card(_('Incomplete CNAME selected'), fmt(totals.incompleteAlias), _('Observation')),
			card(_('Weighted upstream success'), sumQ ? pct(sumS / sumQ * 100) : '—',
				_('Success / query per upstream'))
		]),
		chartPanel(_('Upstream stats'), table,
			_('Success rate = upstream success / upstream query. Quad9 chain folded into abroad.'))
	]);
}

/* ── 03 Cache statistics by instance (detail + total) ─────────────────── */
function tierRoleLabel(role) {
	if (role === 'cn') return _('CN');
	if (role === 'abroad') return _('Abroad');
	if (role === 'warm') return _('Abroad / prewarm');
	if (role === 'other') return _('Internal');
	return _('Other');
}
function buildCache(summary) {
	var tiers = (summary.tiers && Array.isArray(summary.tiers)) ? summary.tiers : [];
	var region = summary.region || {};
	var totalRegion = num(region.total);
	var cnCachePct = totalRegion ? num(region.cn && region.cn.cache) / totalRegion * 100 : 0;
	var abCachePct = totalRegion ? num(region.abroad && region.abroad.cache) / totalRegion * 100 : 0;
	/* Split the abroad cache share between cache_abroad and cache_warm by
	 * lookup volume so the prewarm row never double-counts its parent. */
	var abLookup = 0;
	for (var i = 0; i < tiers.length; i++)
		if (tiers[i].role === 'abroad' || tiers[i].role === 'warm')
			abLookup += num(tiers[i].lookup);

	var table = E('table', { 'class': 'table metric-table' }, [
		E('tr', {}, [
			E('th', {}, _('Cache instance')), E('th', {}, _('Role')),
			E('th', {}, _('Entries / capacity')), E('th', {}, _('Capacity used')),
			E('th', {}, _('Hit rate (incl. stale)')), E('th', {}, _('Fresh hit rate')),
			E('th', {}, _('Stale share of hits')), E('th', {}, _('Cache share')),
			E('th', {}, _('Miss')), E('th', {}, _('Evictions'))
		])
	]);
	var agg = { entries: 0, size: 0, lookup: 0, fresh: 0, stale: 0, miss: 0 };
	for (var j = 0; j < tiers.length; j++) {
		var t = tiers[j];
		var lk = num(t.lookup), fr = num(t.fresh), st = num(t.stale);
		var hit = fr + st;
		var share = 0;
		if (t.role === 'cn') share = cnCachePct;
		else if (t.role === 'abroad' || t.role === 'warm')
			share = abLookup ? abCachePct * num(t.lookup) / abLookup : 0;

		agg.entries += num(t.entries);
		agg.size += num(t.size);
		agg.lookup += lk;
		agg.fresh += fr;
		agg.stale += st;
		agg.miss += num(t.miss);

		table.appendChild(E('tr', {}, [
			E('td', { 'class': 'mono' }, t.tag),
			E('td', {}, tierRoleLabel(t.role)),
			E('td', { 'class': 'num' }, fmt(t.entries) + ' / ' + (t.size ? fmt(t.size) : '—')),
			E('td', { 'class': 'num' }, t.size ? pct(num(t.usedPct)) : '—'),
			E('td', { 'class': 'num' }, pct(num(t.hitRate))),
			E('td', { 'class': 'num' }, pct(lk ? fr / lk * 100 : 0)),
			E('td', { 'class': 'num' }, pct(hit ? st / hit * 100 : 0)),
			E('td', { 'class': 'num' }, share ? pct(share) : '—'),
			E('td', { 'class': 'num' }, fmt(t.miss)),
			E('td', { 'class': 'num muted' }, '—')
		]));
	}
	var totHit = agg.fresh + agg.stale;
	table.appendChild(E('tr', { 'class': 'total-line' }, [
		E('td', {}, _('Total')), E('td', {}, '—'),
		E('td', { 'class': 'num' }, fmt(agg.entries) + ' / ' + fmt(agg.size)),
		E('td', { 'class': 'num' }, agg.size ? pct(agg.entries / agg.size * 100) : '—'),
		E('td', { 'class': 'num' }, pct(agg.lookup ? totHit / agg.lookup * 100 : 0)),
		E('td', { 'class': 'num' }, pct(agg.lookup ? agg.fresh / agg.lookup * 100 : 0)),
		E('td', { 'class': 'num' }, pct(totHit ? agg.stale / totHit * 100 : 0)),
		E('td', { 'class': 'num' }, pct(cnCachePct + abCachePct)),
		E('td', { 'class': 'num' }, fmt(agg.miss)),
		E('td', { 'class': 'num muted' }, '—')
	]));

	return E('div', {}, [
		E('div', { 'class': 'metric-section' }, _('03 Cache statistics by instance')),
		chartPanel(_('Cache statistics (detail + total)'), table,
			_('Hit rate / fresh hit rate / stale share use cache_lookup_total (cumulative); cache share uses the recorder sample.'))
	]);
}

/* ── 04 Abroad-to-CN and dynamic learning ─────────────────────────────── */
function buildOutbound2Cn(counts) {
	var o2c = num(counts['log_outbound2cn']);
	var learnedHit = num(counts['log_cn_learned_req']);
	return E('div', {}, [
		E('div', { 'class': 'metric-section' }, _('04 Abroad-to-CN & dynamic learning')),
		E('div', { 'class': 'metric-grid' }, [
			card(_('Outbound-to-CN triggered'), fmt(o2c), _('Foreign replies rechecked domestically in this window')),
			card(_('Learned-domain hits'), fmt(learnedHit), _('Requests served directly via learned CN domains'))
		])
	]);
}

/* ── 05 Routing share over time (optional) ────────────────────────────── */
function buildTrendSvg(slices) {
	var W = 1000, H = 150, padL = 36, padR = 8, padT = 8, padB = 24;
	var bw = (W - padL - padR) / (slices.length || 1);
	var ns = 'http://www.w3.org/2000/svg';
	function el(name, attrs, text) {
		var e = document.createElementNS(ns, name);
		Object.keys(attrs || {}).forEach(function(k) { e.setAttribute(k, attrs[k]); });
		if (text !== undefined) e.textContent = text;
		return e;
	}
	var svg = el('svg', { viewBox: '0 0 ' + W + ' ' + H,
		'style': 'width:100%;height:165px', 'aria-label': _('Routing share trend') });
	[ 0, 25, 50, 75, 100 ].forEach(function(v) {
		var y = padT + (100 - v) / 100 * (H - padT - padB);
		svg.appendChild(el('line', { x1: padL, y1: y, x2: W - padR, y2: y,
			stroke: 'var(--ox-line-soft)', 'stroke-width': 1 }));
		svg.appendChild(el('text', { x: padL - 6, y: y + 3, 'text-anchor': 'end',
			'font-size': 9, fill: 'var(--ox-faint)' }, v + '%'));
	});
	for (var i = 0; i < slices.length; i++) {
		var r = slices[i].region || {};
		var t = num(r.total);
		var ab = t ? num(r.abroad && r.abroad.total) / t * 100 : 0;
		var cn = t ? num(r.cn && r.cn.total) / t * 100 : 0;
		var ot = t ? num(r.other && r.other.total) / t * 100 : 0;
		var x = padL + i * bw + 3, w = bw - 6, hh = H - padT - padB;
		var y = padT;
		[ [ ab, 'var(--ox-warm)' ], [ cn, 'var(--ox-oxy)' ], [ ot, 'var(--ox-quiet)' ] ].forEach(function(pair) {
			var h = pair[0] / 100 * hh;
			svg.appendChild(el('rect', { x: x.toFixed(1), y: y.toFixed(1),
				width: w.toFixed(1), height: h.toFixed(1), fill: pair[1], opacity: '.9' }));
			y += h;
		});
		var d = new Date(slices[i].until);
		var hhmm = ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
		svg.appendChild(el('text', { x: (x + w / 2).toFixed(1), y: H - 7,
			'text-anchor': 'middle', 'font-size': 9, fill: 'var(--ox-faint)' }, hhmm));
	}
	return E('div', {}, [
		svg,
		E('div', { 'class': 'stack-legend', 'style': 'flex-direction:row;gap:16px;margin-top:4px' }, [
			legendDot(3, _('Abroad')), legendDot(2, _('CN')), legendDot(9, _('Other'))
		])
	]);
}
function buildTrend(slices) {
	return E('div', {}, [
		E('div', { 'class': 'metric-section' }, _('05 Routing share over time')),
		chartPanel(_('Abroad / CN / Other by time bucket'),
			slices.length > 1 ? buildTrendSvg(slices) : E('div', { 'class': 'muted' }, _('No data')),
			_('Computed by segmented stats_summary queries; no core changes required.'))
	]);
}

function fetchWindow(key, errors) {
	var now = Date.now();
	var range = rangeFor(key, now);
	var slices = windowFor(key).slices;
	var summaryP = settled(callSummary(range.since, range.until), 'stats_summary', errors);
	var statsP = settled(callStats('plugins', range.since, range.until), 'stats_plugins', errors);
	var trendP = (function() {
		var span = range.until - range.since;
		var tasks = [];
		for (var i = 0; i < slices; i++) {
			var s = range.since + Math.floor(span * i / slices);
			var u = range.since + Math.floor(span * (i + 1) / slices);
			tasks.push(settled(callSummary(s, u), 'stats_summary_slice', errors));
		}
		return Promise.all(tasks);
	})();
	return Promise.all([ summaryP, statsP, trendP ]).then(function(r) {
		var summary = summaryOf(r[0]) || { tiers: [], region: {}, counters: {} };
		var trend = [];
		if (Array.isArray(r[2])) {
			for (var i = 0; i < r[2].length; i++) {
				var s = summaryOf(r[2][i]);
				if (s && s.region) trend.push({ region: s.region, until: range.since +
					Math.floor((range.until - range.since) * (i + 1) / slices) });
			}
		}
		return { summary: summary, counts: tagCounts(statsOf(r[1])), trend: trend, errors: errors };
	});
}

function renderAll(host, data, key, onWindow) {
	DOM.content(host, E('div', { 'class': 'oxidns-ui' }, [
		E('div', { 'class': 'window-bar' }, [
			E('div', { 'class': 'segmented' }, WINDOWS.map(function(w) {
				return E('button', {
					'class': w.key === key ? 'active' : '',
					'data-window': w.key,
					'click': function() { onWindow(w.key); }
				}, w.label);
			})),
			E('div', { 'class': 'muted' }, _('Privacy-chain queries are excluded; Quad9 upstream requests are folded into Abroad.'))
		]),
		buildRouting(data.summary.region || {}, data.counts),
		buildUpstream(data.summary.counters || {}),
		buildCache(data.summary),
		buildOutbound2Cn(data.counts),
		buildTrend(data.trend || []),
		E('div', { 'class': 'metric-panel' }, _('All percentages state their own denominator. Cumulative metrics and window samples are never mixed.'))
	]));
}

return view.extend({
	load: function() {
		return fetchWindow('1h', []);
	},
	render: function(data) {
		var host = E('div', {});
		function onWindow(key) {
			var errors = [];
			fetchWindow(key, errors).then(function(next) {
				if (errors.length)
					ui.addNotification(null, E('p', errors.join(' | ')), 'error');
				renderAll(host, next, key, onWindow);
			});
		}
		if (data.errors && data.errors.length)
			ui.addNotification(null, E('p', data.errors.join(' | ')), 'error');
		renderAll(host, data, '1h', onWindow);
		return shell.wrap('metrics', host);
	},
	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
