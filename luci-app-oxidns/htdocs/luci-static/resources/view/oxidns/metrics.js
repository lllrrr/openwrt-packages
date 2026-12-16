'require view';
'require rpc';
'require ui';
'require view.oxidns.tabs as tabs';
'require view.oxidns.styles as styles';

/*
 * OxiDNS metrics dashboard.
 *
 * All data comes from the LuCI rpcd proxy methods, which read the core API
 * with a 0600 credential file. Nothing here talks to the core directly and
 * no credentials reach the browser.
 *
 * Two data channels are used:
 *   - recorder JSON stats  : query totals, latency, routing shares, domains
 *   - Prometheus text      : only the upstream/cache/server counters that
 *                            the recorder does not expose
 */

var callSnapshot = rpc.declare({
	object: 'luci.oxidns', method: 'metrics_snapshot', params: [], expect: { '': {} }
});
var callStats = rpc.declare({
	object: 'luci.oxidns', method: 'recorder_stats',
	params: ['kind', 'since_ms', 'until_ms', 'bucket', 'buckets', 'limit'],
	expect: { '': {} }
});
var callRecords = rpc.declare({
	object: 'luci.oxidns', method: 'recorder_records',
	params: ['limit', 'cursor', 'qname', 'qtype', 'rcode', 'status'],
	expect: { '': {} }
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
var ROUTING = [
	{ tag: 'log_cn_geo_req',     name: '国内请求·geosite命中', color: 1 },
	{ tag: 'log_cache_cn',       name: '国内缓存',            color: 2 },
	{ tag: 'log_cache_abroad',   name: '国外缓存',            color: 3 },
	{ tag: 'log_abroad_req',     name: '国外请求',            color: 4 },
	{ tag: 'log_cn_learned_req', name: '国内请求·动态学习',   color: 5 },
	{ tag: 'log_local',          name: '本地应答',            color: 6 },
	{ tag: 'log_internal',       name: '内网组',              color: 7 },
	{ tag: 'log_cache_internal', name: '内网缓存',            color: 8 },
	{ tag: 'log_blocked',        name: '拦截',                color: 9 },
	{ tag: 'log_security',       name: '安全拦截',            color: 9 }
];
var EXTRA_TAGS = { 'log_outbound2cn': '出口转内销', 'log_no_wanted': '应答缺目标记录' };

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
	}, function(err) {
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
	var out = {};
	if (!text) return out;
	text.split('\n').forEach(function(line) {
		if (!line || line.charAt(0) === '#') return;
		var m = line.match(/^([a-z0-9_]+)(?:\{([^}]*)\})?\s+([0-9.eE+-]+)$/);
		if (!m) return;
		var labels = {};
		if (m[2]) {
			m[2].split(',').forEach(function(pair) {
				var kv = pair.match(/^\s*([a-z_]+)="([^"]*)"\s*$/);
				if (kv) labels[kv[1]] = kv[2];
			});
		}
		if (!out[m[1]]) out[m[1]] = [];
		out[m[1]].push({ labels: labels, value: parseFloat(m[3]) });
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

function statTag(stats, tag) {
	for (var i = 0; i < stats.length; i++)
		if (stats[i].tag === tag) return stats[i].executed || 0;
	return 0;
}

/* Blocking is a normal business decision, but it must still be counted. The
 * recorder's 24h sample can miss the log_security/log_blocked tags (for
 * example on a core whose audit DB was just rotated), while the core's own
 * blackhole counter keeps incrementing. Use the Prometheus counter to fill
 * only what the recorder does not report, and split ads vs. security by the
 * quick-setup tag, which embeds seq_blocked / seq_security_blocked. */
function blockedCounts(metrics, stats) {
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
 * query lands in exactly one bucket, so abroad total + domestic total + other
 * total === total. Three readings are produced:
 *   1. each total as a count and as a share of the overall total;
 *   2. within abroad / domestic, the cache vs. request split (both as a
 *      percentage of that total, summing to 100%);
 *   3. "other" = everything not abroad/domestic (blocked, security, local,
 *      internal, cache-internal), derived by subtraction so nothing is missed.
 * Domestic "request" includes both geosite-hit and dynamically-learned tags.
 * The superscript footnotes listing each total's contents are built in the
 * renderer, so callers only consume counts and percentages here. */
function regionShares(stats, total) {
	var abroadCache = statTag(stats, 'log_cache_abroad');
	var abroadReq   = statTag(stats, 'log_abroad_req');
	var cnCache     = statTag(stats, 'log_cache_cn');
	var cnGeoReq    = statTag(stats, 'log_cn_geo_req');
	var cnLearned   = statTag(stats, 'log_cn_learned_req');
	var cnReq       = cnGeoReq + cnLearned;

	var abroadTotal = abroadCache + abroadReq;
	var cnTotal     = cnCache + cnReq;
	var otherTotal  = total - abroadTotal - cnTotal;
	if (otherTotal < 0) otherTotal = 0;

	function split(cache, req, t) {
		return {
			cache: cache, req: req, total: t,
			share: total ? t / total * 100 : 0,
			cachePct: t ? cache / t * 100 : 0,
			reqPct: t ? req / t * 100 : 0
		};
	}
	var abroad = split(abroadCache, abroadReq, abroadTotal);
	var cn     = split(cnCache, cnReq, cnTotal);
	cn.geoReq = cnGeoReq;
	cn.learnedReq = cnLearned;
	return {
		total: total,
		abroad: abroad,
		cn: cn,
		other: { total: otherTotal, share: total ? otherTotal / total * 100 : 0 }
	};
}

function fmt(n) { return (n || 0).toLocaleString('en-US'); }
function pct(n) { return (n || 0).toFixed(1) + '%'; }
function dur(ms) {
	ms = ms || 0;
	var h = Math.floor(ms / 3600000), m = Math.floor(ms % 3600000 / 60000);
	return h ? h + 'h ' + m + 'm' : m + 'm';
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

function buildOverview(stats, metrics, system, latency, timeseries) {
	// Uptime / CPU / RSS are not in /api/metrics; rpcd's status reports them
	// from /proc of the running core. Absent when the core is not running.
	var proc = system.process || null;
	var total = stats.query_total || 0;
	/* recorder 的 query_total 受采样上限约束（PLUGIN_STATS_SAMPLE_LIMIT=10000，
	 * 24h 窗口到顶后数字卡死），不能代表真实累计量。核心 Prometheus 的
	 * query_total{name=main} 才是进程启动以来的真实累计；旧核心没有该指标时
	 * 退回 server_request_total，再退回采样值。采样 total 仍只用于占比计算。 */
	var serverRequests = metricSum(metrics, 'server_request_total');
	var promQueryTotal = metricSum(metrics, 'query_total');
	var queryTotal = promQueryTotal || serverRequests || total;
	var querySource = promQueryTotal ? '累计计数' :
		(serverRequests ? '服务请求累计' : '近24h采样');
	var noWanted = statTag(stats.stats, 'log_no_wanted');
	var blocked = blockedCounts(metrics, stats.stats);
	var blockAds = blocked.ads;
	var blockSec = blocked.sec;
	var outbound = statTag(stats.stats, 'log_outbound2cn');
	var lookup = metricSum(metrics, 'cache_lookup_total');
	var hitFresh = metricSum(metrics, 'cache_hit_total', 'kind', 'fresh');
	var hitStale = metricSum(metrics, 'cache_hit_total', 'kind', 'stale');
	var hitRate = lookup ? (hitFresh + hitStale) / lookup * 100 : 0;
	var avg = latency.avg_ms || 0;

	var cards = [
		card('查询数量', fmt(queryTotal), querySource + ' · 采样 ' + fmt(total), '累计口径', 'badge-info'),
		card('平均响应', avg.toFixed(1) + ' ms', 'P95 ' + fmt(latency.p95_ms || 0) + ' · max ' + fmt(latency.max_ms || 0), '实时', 'badge-info'),
		card('缓存命中', pct(hitRate), fmt(hitFresh + hitStale) + ' / ' + fmt(lookup), 'fresh ' + fmt(hitFresh), 'badge-good'),
		card('拦截总计', fmt(blockAds + blockSec), '广告 ' + fmt(blockAds) + ' · 安全 ' + fmt(blockSec), '正常业务', 'badge-neutral'),
		card('客户端数', fmt((stats.top_clients || []).length), '近 24h 去重', '观察', 'badge-info'),
		card('运行时间', proc ? dur(proc.uptime_ms) : '-', 'v' + ((system.core && system.core.version) || '-') + (proc ? ' · PID ' + proc.pid : ''), proc ? '在线' : '未运行', proc ? 'badge-good' : 'badge-warn'),
		card('CPU 占用', proc ? (proc.cpu_percent || 0).toFixed(2) + '%' : '-', '进程启动以来平均', '进程', proc ? 'badge-good' : 'badge-warn'),
		card('内存占用', proc ? fmt(proc.memory_mb) + ' MB' : '-', 'RSS', '进程', proc ? 'badge-good' : 'badge-warn')
	];
	var observation = [
		card('应答缺目标记录', fmt(noWanted), (total ? pct(noWanted / total * 100) : '0%') + ' · CNAME-only / NODATA', '非故障', 'badge-warn'),
		card('出口转内销', fmt(outbound), '国外响应 IP 落 geoip:cn 后重查', '附加观测', 'badge-neutral'),
		card('查询量趋势', fmt(timeseries.points.length), '30 分钟桶 · 最近 6 桶', '趋势图见下', 'badge-info'),
		card('拦截域名', fmt(blockAds + blockSec), '在域名列表中筛选「广告拦截 / 安全拦截」', '详见域名列表', 'badge-neutral')
	];

	var pts = (timeseries.points || []).map(function(p) {
		var d = new Date(p.bucket_ms);
		return { v: p.total || 0, label: ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2) };
	});
	var routingRows = ROUTING.map(function(r) {
		return { name: r.name, count: statTag(stats.stats, r.tag), color: r.color };
	}).filter(function(r) { return r.count > 0; });
	/* The counter may still see blocks the recorder sample missed. Show only
	 * the difference so the bar never double counts the same query. */
	if (blocked.total > blocked.recorded)
		routingRows.push({ name: '拦截', count: blocked.total - blocked.recorded, color: 9 });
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

	/* Same exclusive buckets, regrouped into three totals. Donut charts make
	 * the shares glanceable: the first shows abroad / domestic / other against
	 * the overall total; the next two split abroad and domestic totals into
	 * cache vs. request. Everything is derived from the same stats.stats. */
	var region = regionShares(stats.stats, total);
	var totalDonut = svgDonut([
		{ value: region.abroad.total, color: 3 },
		{ value: region.cn.total, color: 2 },
		{ value: region.other.total, color: 9 }
	], fmt(total), '总量');
	var totalLegend = E('div', { 'class': 'stack-legend' }, [
		E('span', { 'class': 'legend-item' }, [E('i', { 'class': 'series-3' }), document.createTextNode('国外 ' + pct(region.abroad.share))]),
		E('span', { 'class': 'legend-item' }, [E('i', { 'class': 'series-2' }), document.createTextNode('国内 ' + pct(region.cn.share))]),
		E('span', { 'class': 'legend-item' }, [E('i', { 'class': 'series-9' }), document.createTextNode('其他 ' + pct(region.other.share))])
	]);

	/* One split block per region: donut (cache vs. request) + label lines. */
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
						document.createTextNode('缓存 ' + pct(r.cachePct) + ' (' + fmt(r.cache) + ')')
					]),
					E('div', {}, [
						E('i', { 'class': 'series-' + reqColor }),
						document.createTextNode('请求 ' + pct(r.reqPct) + ' (' + fmt(r.req) + ')')
					]),
					E('div', { 'class': 'region-share-of-total' },
						'占总量 ' + pct(r.share))
				])
			])
		]);
	}
	var splits = E('div', { 'class': 'region-splits' }, [
		splitBlock('国外 total', '1', region.abroad, 3, 4),
		splitBlock('国内 total', '2', region.cn, 2, 1)
	]);
	var footnotes = E('div', { 'class': 'region-footnotes' }, [
		E('div', {}, [E('sup', { 'class': 'region-sup' }, '1'), document.createTextNode(' 国外 total = 国外缓存 + 国外请求')]),
		E('div', {}, [E('sup', { 'class': 'region-sup' }, '2'), document.createTextNode(' 国内 total = 国内缓存 + 国内请求（geosite 命中 + 动态学习）')]),
		E('div', {}, [E('sup', { 'class': 'region-sup' }, '3'), document.createTextNode(' 其他 total = 拦截 + 安全拦截 + 本地应答 + 内网组 + 内网缓存（总量 − 国外 − 国内）')])
	]);
	var regionBox = E('div', { 'class': 'region-box' }, [
		E('div', { 'class': 'metric-panel-title' }, '总量构成（互斥明细聚合）'),
		E('div', { 'class': 'region-total' }, [totalDonut, totalLegend]),
		E('div', { 'class': 'region-other-line' },
			'其他 total ' + fmt(region.other.total) + ' · 占总量 ' + pct(region.other.share) + ' '),
		splits, footnotes
	]);

	/* 查询量趋势与缓存合并为右半列：缓存面板紧跟趋势图下方，宽度与其一致。
	 * 上游与健康不再是独立标签，整合成概览页里的两个区块。 */
	var trendColumn = E('div', { 'class': 'metric-stack' }, [
		chartPanel('查询量趋势', svgLine(pts), '30 分钟聚合桶，末桶可能未完成'),
		buildCache(metrics)
	]);
	return E('div', {}, [
		E('h3', { 'class': 'metric-section' }, '核心指标'), cardGrid(cards),
		E('h3', { 'class': 'metric-section' }, '观测卡'), cardGrid(observation),
		E('div', { 'class': 'metric-panels' }, [
			chartPanel('分流占比（互斥）', E('div', {}, [bar, legend, regionBox]),
				'附加观测不进占比：应答缺目标记录 ' + fmt(noWanted) + ' / 出口转内销 ' + fmt(outbound)),
			trendColumn
		]),
		E('h3', { 'class': 'metric-section' }, _('Upstream') + ' · 转发'),
		buildUpstream(metrics),
		E('h3', { 'class': 'metric-section' }, _('Health')),
		buildHealth(metrics)
	]);
}

function buildUpstream(metrics) {
	var names = metricLabelValues(metrics, 'forward_upstream_query_total', 'upstream');
	var rows = names.map(function(u) {
		var q = metricSum(metrics, 'forward_upstream_query_total', 'upstream', u);
		var s = metricSum(metrics, 'forward_upstream_success_total', 'upstream', u);
		var e = metricSum(metrics, 'forward_upstream_error_total', 'upstream', u);
		var lc = metricSum(metrics, 'forward_upstream_latency_count', 'upstream', u);
		var ls = metricSum(metrics, 'forward_upstream_latency_sum_ms', 'upstream', u);
		return { name: u, q: q, s: s, rate: q ? s / q * 100 : 0, e: e, avg: lc ? ls / lc : 0 };
	}).filter(function(r) { return r.q > 0; });

	var table = E('table', { 'class': 'table metric-table' });
	table.appendChild(E('tr', {}, [
		E('th', {}, '上游'), E('th', {}, '请求数'), E('th', {}, '成功率'), E('th', {}, '平均延迟'), E('th', {}, '出错')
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
	var totalQ = metricSum(metrics, 'forward_query_total');
	var incomplete = metricSum(metrics, 'forward_incomplete_alias_selected_total');
	return E('div', {}, [
		cardGrid([
			card('转发请求', fmt(totalQ), '四实例合计', 'consensus', 'badge-info'),
			card('CNAME 不完整选中', fmt(incomplete), 'consensus 裁决后仍不完整', '观测', 'badge-warn')
		]),
		E('div', { 'class': 'metric-panels' }, [
			chartPanel('上游统计（Prometheus 驱动）', table,
				'采纳率无严格对应：consensus 不记录"谁被选中"')
		])
	]);
}

function buildCache(metrics) {
	var lookup = metricSum(metrics, 'cache_lookup_total');
	var fresh = metricSum(metrics, 'cache_hit_total', 'kind', 'fresh');
	var stale = metricSum(metrics, 'cache_hit_total', 'kind', 'stale');
	var rows = [
		['查找 / 命中 fresh / stale', fmt(lookup) + ' / ' + fmt(fresh) + ' / ' + fmt(stale)],
		['过期 / 插入 / 条目数', fmt(metricSum(metrics, 'cache_expired_total')) + ' / ' +
			fmt(metricSum(metrics, 'cache_insert_total')) + ' / ' + fmt(metricSum(metrics, 'cache_entry_count'))],
		['懒刷新 started / success', fmt(metricSum(metrics, 'cache_lazy_refresh_total', 'result', 'started')) +
			' / ' + fmt(metricSum(metrics, 'cache_lazy_refresh_total', 'result', 'success'))],
		['hosts 命中 / 未命中', fmt(metricSum(metrics, 'hosts_hit_total')) + ' / ' + fmt(metricSum(metrics, 'hosts_miss_total'))],
		['反向查找 cache_entries', fmt(metricSum(metrics, 'reverse_lookup_cache_entries'))]
	];
	var table = E('table', { 'class': 'table metric-table' });
	rows.forEach(function(r) {
		table.appendChild(E('tr', {}, [E('td', { 'class': 'metric-k' }, r[0]), E('td', {}, r[1])]));
	});
	/* 返回单个面板，供概览里“查询量趋势”下方的半宽堆叠列复用。 */
	return chartPanel('缓存与本地解析', table, 'skip=1（incomplete_answer）：不完整应答不写入缓存');
}

function buildHealth(metrics) {
	function cell(label, value, neutral) {
		return card(label, value, '', neutral ? '正常业务' : (parseFloat(value) === 0 ? '正常' : '非零'),
			neutral ? 'badge-neutral' : (parseFloat(value) === 0 ? 'badge-good' : 'badge-warn'));
	}
	return E('div', {}, [
		cardGrid([
			cell('查询错误 / 无响应', fmt(metricSum(metrics, 'query_error_total')) + ' / ' +
				fmt(metricSum(metrics, 'server_failed_total'))),
			cell('上游 error / timeout', fmt(metricSum(metrics, 'forward_error_total')) + ' / ' +
				fmt(metricSum(metrics, 'forward_timeout_total'))),
			cell('拦截（正常业务）', fmt(metricSum(metrics, 'blackhole_block_total')), true),
			cell('reload / cron 错误', fmt(metricSum(metrics, 'reload_provider_reload_error_total')) + ' / ' +
				fmt(metricSum(metrics, 'cron_executor_error_total'))),
			cell('在途请求', fmt(metricSum(metrics, 'query_inflight')))
		]),
		E('div', { 'class': 'metric-note' },
			'拦截属于正常业务，不高亮；此区仅上游 error/timeout 与查询错误非零时提示。')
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
	{ title: '核心 KPI', metrics: [
		[ '查询总量', 'query_total' ],
		[ '查询延迟累计 / 计数', 'query_latency_sum_ms', 'query_latency_count' ],
		[ '服务请求总数', 'server_request_total' ],
		[ '受控响应总数', 'server_controlled_total' ],
		[ '完成响应总数', 'server_completed_total' ],
		[ '服务延迟累计 / 计数', 'server_latency_sum_ms', 'server_latency_count' ],
		[ '在途请求', 'query_inflight' ],
		[ '服务在途', 'server_inflight' ]
	] },
	{ title: '转发与上游', metrics: [
		[ '转发请求 / 成功', 'forward_query_total', 'forward_success_total' ],
		[ '转发延迟累计 / 计数', 'forward_latency_sum_ms', 'forward_latency_count' ],
		[ '上游请求 / 成功', 'forward_upstream_query_total', 'forward_upstream_success_total' ],
		[ '上游延迟累计 / 计数', 'forward_upstream_latency_sum_ms', 'forward_upstream_latency_count' ],
		[ '上游错误 / 超时', 'forward_upstream_error_total', 'forward_upstream_timeout_total' ]
	] },
	{ title: '缓存与本地应答', metrics: [
		[ '缓存查找 / 命中 / 未命中', 'cache_lookup_total', 'cache_miss_total' ],
		[ '缓存命中明细', 'cache_hit_total' ],
		[ '缓存过期 / 插入 / 条目', 'cache_expired_total', 'cache_insert_total' ],
		[ '缓存条目数', 'cache_entry_count' ],
		[ '缓存跳过（reason）', 'cache_skip_total' ],
		[ '缓存懒刷新', 'cache_lazy_refresh_total' ],
		[ 'hosts 未命中 / 命中', 'hosts_miss_total', 'hosts_hit_total' ],
		[ '反向查找插入 / 条目', 'reverse_lookup_cache_insert_total', 'reverse_lookup_cache_entries' ],
		[ '反向查找 PTR 命中 / 未命中', 'reverse_lookup_ptr_hit_total', 'reverse_lookup_ptr_miss_total' ]
	] },
	{ title: '健康哨兵 · 非零即提示', metrics: [
		[ '查询错误', 'query_error_total' ],
		[ '服务失败', 'server_failed_total' ],
		[ '上游 error / timeout', 'forward_error_total', 'forward_timeout_total' ],
		[ 'CNAME 不完整选中', 'forward_incomplete_alias_selected_total' ],
		[ '拦截（正常业务）', 'blackhole_block_total' ],
		[ 'provider reload 错误', 'reload_provider_reload_error_total' ],
		[ 'cron 执行错误', 'cron_executor_error_total' ]
	] },
	{ title: '系统基础（恒 0 / 基础设施层）', collapsed: true, metrics: [
		[ 'provider reload 次数', 'reload_provider_reload_total' ],
		[ 'cron 任务运行 / 跳过', 'cron_job_run_total', 'cron_job_skipped_total' ],
		[ 'DNS 解析器缓存命中 / 未命中', 'network_resolver_cache_hit_total', 'network_resolver_cache_miss_total' ],
		[ 'DNS 解析器错误 / 刷新', 'network_resolver_error_total', 'network_resolver_refresh_total' ],
		[ 'DNS 解析器刷新延迟', 'network_resolver_refresh_latency_ms_total' ],
		[ '上游池刷新 / 刷新延迟', 'network_upstream_pool_refresh_total', 'network_upstream_pool_refresh_latency_ms_total' ]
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
	var sub = has ? seriesText(metrics, family) + (second ? ' | ' + seriesText(metrics, second) : '') : '指标未导出';
	var node = card(label, value, sub,
		shown ? _('Also on another tab') : null, 'badge-repeat');
	if (shown) node.classList.add('metric-card-repeat');
	if (!shown) {
		var badge = node.querySelector('.metric-badge');
		if (badge) badge.parentNode.removeChild(badge);
	}
	return node;
}

function buildAllMetrics(metrics, sectionState) {
	var search = E('input', {
		'type': 'text', 'class': 'all-metrics-search',
		'placeholder': _('Search metric name or Chinese label')
	});
	var hint = E('div', { 'class': 'all-metrics-hint' },
		_('Violet outline = already shown on another tab. Values are process counters since core start.'));
	var sections = [];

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

	return E('div', { 'class': 'all-metrics' }, [ search, hint ].concat(sections));
}

/* ── Domain list: aggregate query records by qname, classify each domain ── */

var DOMAIN_CATS = [
	{ id: 'all', name: '全部' },
	{ id: 'block', name: '广告拦截' },
	{ id: 'security', name: '安全拦截' },
	{ id: 'cn_geo', name: '国内 geosite' },
	{ id: 'cn_learned', name: '动态学习' },
	{ id: 'abroad', name: '国外请求' },
	{ id: 'cache_cn', name: '国内缓存' },
	{ id: 'cache_abroad', name: '国外缓存' },
	{ id: 'cache_internal', name: '内网缓存' },
	{ id: 'local', name: '本地应答' },
	{ id: 'internal', name: '内网组' },
	{ id: 'no_wanted', name: '应答缺目标记录' },
	{ id: 'outbound2cn', name: '出口转内销' },
	{ id: 'nxdomain', name: 'NXDOMAIN' }
];

/* Execution steps are the only source of routing truth: one query can visit
 * log_abroad_req first and then log_outbound2cn, so the more specific tag has
 * to win. Order matters here — keep it explicit instead of relying on object
 * key iteration. */
var CAT_TAGS = [
	[ 'security', 'log_security' ],
	[ 'block', 'log_blocked' ],
	[ 'outbound2cn', 'log_outbound2cn' ],
	[ 'cn_learned', 'log_cn_learned_req' ],
	[ 'cn_geo', 'log_cn_geo_req' ],
	[ 'cache_internal', 'log_cache_internal' ],
	[ 'cache_cn', 'log_cache_cn' ],
	[ 'cache_abroad', 'log_cache_abroad' ],
	[ 'internal', 'log_internal' ],
	[ 'local', 'log_local' ],
	[ 'abroad', 'log_abroad_req' ],
	[ 'no_wanted', 'log_no_wanted' ]
];

function domainCategory(record, steps) {
	steps = steps || [];
	var has = function(tag) {
		return steps.some(function(s) { return s.tag === tag; });
	};
	var i;
	for (i = 0; i < CAT_TAGS.length; i++)
		if (has(CAT_TAGS[i][1]))
			return CAT_TAGS[i][0];

	/* A list response has no steps; 0.0.0.0 still identifies a block, and
	 * a missing requested qtype is worth a detail lookup, not a verdict. */
	var q = record.questions_json && record.questions_json[0];
	var answers = record.answers_json || [];
	var addrs = answers.filter(function(a) { return a.rr_type === 'A' || a.rr_type === 'AAAA'; })
		.map(function(a) { return String(a.payload_text || ''); });
	if (addrs.length > 0 && addrs.every(function(a) {
		return a.indexOf('0.0.0.0') === 0 || a.indexOf('::') === 0;
	}))
		return 'block';
	if (record.rcode === 'Non-Existent Domain') return 'nxdomain';
	if (q && answers.length > 0 &&
		!answers.some(function(a) { return a.rr_type === q.qtype; }))
		return 'no_wanted';
	return 'other';
}

function catName(id) {
	for (var i = 0; i < DOMAIN_CATS.length; i++)
		if (DOMAIN_CATS[i].id === id) return DOMAIN_CATS[i].name;
	return '其他';
}


function buildDomainPanel() {
	var state = { rows: [], cat: 'all', q: '', qtype: '', loaded: false, busy: false };
	var wrap = E('div', { 'class': 'domain-panel' });
	var filterBar = E('div', { 'class': 'domain-filters' });
	var catSel = E('select', { 'class': 'cbi-input-select' });
	DOMAIN_CATS.forEach(function(c) {
		catSel.appendChild(E('option', { 'value': c.id }, c.name));
	});
	var qtypeSel = E('select', { 'class': 'cbi-input-select' });
	['', 'A', 'AAAA', 'HTTPS', 'SVCB', 'PTR'].forEach(function(t) {
		qtypeSel.appendChild(E('option', { 'value': t }, t || '全部类型'));
	});
	var qInput = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'placeholder': '域名关键字' });
	var limitSel = E('select', { 'class': 'cbi-input-select' });
	[200, 500, 1000, 2000].forEach(function(n) {
		limitSel.appendChild(E('option', { 'value': String(n) }, '最近 ' + fmt(n) + ' 条'));
	});
	limitSel.value = '500';
	var refreshBtn = E('button', {
		'type': 'button',
		'class': 'btn cbi-button cbi-button-neutral'
	}, '刷新');

	filterBar.appendChild(E('label', { 'class': 'domain-filter' }, [E('span', {}, '类别 '), catSel]));
	filterBar.appendChild(E('label', { 'class': 'domain-filter' }, [E('span', {}, '类型 '), qtypeSel]));
	filterBar.appendChild(E('label', { 'class': 'domain-filter' }, [E('span', {}, '域名 '), qInput]));
	filterBar.appendChild(E('label', { 'class': 'domain-filter' }, [E('span', {}, '范围 '), limitSel]));
	filterBar.appendChild(refreshBtn);

	var summary = E('div', { 'class': 'metric-note' }, '加载中…');
	var tableWrap = E('div', { 'class': 'domain-table-wrap' });

	function render() {
		var q = state.q.trim().toLowerCase();
		var filtered = state.rows.filter(function(r) {
			if (state.cat !== 'all' && r.cat !== state.cat) return false;
			if (state.qtype && r.qtype !== state.qtype) return false;
			if (q && r.name.toLowerCase().indexOf(q) < 0) return false;
			return true;
		});
		filtered.sort(function(a, b) { return b.count - a.count; });
		summary.textContent = '共 ' + fmt(filtered.length) + ' 个域名 · 合计 ' +
			fmt(filtered.reduce(function(s, r) { return s + r.count; }, 0)) + ' 次查询';

		var table = E('table', { 'class': 'table domain-table' });
		table.appendChild(E('tr', {}, [
			E('th', {}, '域名'), E('th', {}, '类别'), E('th', {}, '类型'),
			E('th', {}, '次数'), E('th', {}, '占比'), E('th', {}, '平均延迟')
		]));
		filtered.forEach(function(r) {
			table.appendChild(E('tr', {}, [
				E('td', { 'class': 'domain-name' }, r.name),
				E('td', {}, E('span', { 'class': 'domain-cat cat-' + r.cat }, catName(r.cat))),
				E('td', {}, r.qtype), E('td', {}, fmt(r.count)),
				E('td', {}, pct(state.total ? r.count / state.total * 100 : 0)),
				E('td', {}, r.avg ? fmt(Math.round(r.avg)) + ' ms' : '-')
			]));
		});
		DOM.content(tableWrap, table);
	}

	function classifyRecords(records, done) {
		/* Single pass: aggregate by (qname|qtype) and remember one sample
		 * record per key for category inference. */
		var map = {};
		records.forEach(function(r) {
			var q = r.questions_json && r.questions_json[0];
			if (!q) return;
			var key = q.name + '|' + q.qtype;
			if (!map[key]) map[key] = {
				name: q.name, qtype: q.qtype, count: 0, totalMs: 0,
				cat: null, sample: r
			};
			map[key].count++;
			map[key].totalMs += (r.elapsed_ms || 0);
		});
		var keys = Object.keys(map);
		keys.forEach(function(k) { map[k].cat = domainCategory(map[k].sample, null); });

		/* The list response has no execution steps. Every routing category —
		 * including 出口转内销 and 动态学习命中 — exists only in a detail
		 * record, so enrich every domain once, not just "other" records. */
		var idx = 0, completed = 0, active = 0, finished = false;
		var LIMIT = 400, CONCURRENCY = 6;
		function finishAll() {
			if (finished) return;
			finished = true;
			keys.forEach(function(k) { delete map[k].sample; });
			done(map);
		}
		if (!keys.length) { finishAll(); return; }
		function worker() {
			if (idx >= keys.length || completed >= LIMIT) {
				if (--active === 0) finishAll();
				return;
			}
			var k = keys[idx++];
			completed++;
			function next() { worker(); }
			callDetail(map[k].sample.id).then(function(res) {
				var d = parseBody(res);
				var rec = d && d.record ? d.record : (d && d.id ? d : null);
				if (rec && rec.steps && rec.steps.length)
					map[k].cat = domainCategory(rec, rec.steps);
				next();
			}, next);
		}
		for (var w = 0; w < Math.min(CONCURRENCY, keys.length); w++) {
			active++;
			worker();
		}
	}

	/* One ubus reply may not exceed 1 MiB. A full record is roughly 1-2 KB of
	 * JSON, so 500 records already approach that and 1,000 would be dropped
	 * before the browser ever saw them. Follow the recorder cursor in pages of
	 * 200 instead of asking for the whole range at once. */
	var PAGE_SIZE = 200;
	function fetchRecords(limit) {
		var out = [];
		function page(cursor) {
			return callRecords(Math.min(PAGE_SIZE, limit - out.length), cursor).then(function(res) {
				if (res && res.ok === false)
					throw new Error(res.code || res.message || 'request failed');
				var d = parseBody(res);
				if (!d || !d.records) throw new Error('no records');
				if (d.ok === false) throw new Error(d.code || d.message || 'request failed');
				out = out.concat(d.records);
				if (d.next_cursor && out.length < limit)
					return page(d.next_cursor);
				return out;
			});
		}
		return page(undefined);
	}

	function load() {
		if (state.busy) return;
		state.busy = true;
		summary.textContent = '加载中…';
		var limit = parseInt(limitSel.value, 10) || 500;
		fetchRecords(limit).then(function(records) {
			state.total = records.length;
			classifyRecords(records, function(map) {
				state.rows = Object.keys(map).map(function(k) {
					var r = map[k];
					r.avg = r.count ? r.totalMs / r.count : 0;
					return r;
				});
				state.loaded = true;
				state.busy = false;
				render();
			});
		}).catch(function(e) {
			state.busy = false;
			summary.textContent = '加载失败：' + (e && e.message ? e.message : '未知错误');
		});
	}

	catSel.addEventListener('change', function() { state.cat = catSel.value; render(); });
	qtypeSel.addEventListener('change', function() { state.qtype = qtypeSel.value; render(); });
	qInput.addEventListener('input', function() { state.q = qInput.value; render(); });
	refreshBtn.addEventListener('click', load);

	wrap.appendChild(filterBar);
	wrap.appendChild(summary);
	wrap.appendChild(tableWrap);
	load();
	return wrap;
}

return view.extend({
	load: function() {
		var now = Date.now();
		var since = now - DAY_MS;
		var errors = [];
		return Promise.all([
			// rpc.declare() with an array `params` binds arguments by position.
			// Passing an object here nests it under the first key, so rpcd sees
			// kind={...} and no time window and answers invalid_query.
			settled(callStats('plugins', since, now), 'plugins', errors),
			settled(callStats('latency', since, now), 'latency', errors),
			settled(callStats('timeseries', since, now, 'auto', 60), 'timeseries', errors),
			settled(callStats('top_clients', since, now, undefined, undefined, 100), 'top_clients', errors),
			settled(callSnapshot({}), 'metrics', errors),
			settled(callStatus(), 'status', errors)
		]).then(function(r) {
			return {
				stats: parseChannel(r[0], 'plugins', errors) || { stats: [], query_total: 0 },
				latency: parseChannel(r[1], 'latency', errors) || {},
				timeseries: parseChannel(r[2], 'timeseries', errors) || { points: [] },
				clients: parseChannel(r[3], 'top_clients', errors) || { rows: [] },
				metrics: parsePrometheusReply(r[4]),
				system: (r[5] && typeof r[5] == 'object' ? r[5] : {}),
				errors: errors
			};
		});
	},
	render: function(data) {
		data.stats.top_clients = data.clients.rows || [];
		var banner = errorBanner(data.errors || []);
		var catalogueState = { expanded: false };
		/* 上游、缓存、健康已并入概览页：标签只保留概览、域名、全部指标。 */
		var content = tabs.build([
			{ id: 'overview', title: _('Overview'), render: function() {
				return buildOverview(data.stats, data.metrics, data.system, data.latency, data.timeseries);
			} },
			{ id: 'domains', title: _('Domains'), render: function() { return buildDomainPanel(); } },
			{ id: 'all-metrics', title: _('All Metrics'), render: function() {
				return buildAllMetrics(data.metrics, catalogueState);
			} }
		]);
		return banner ? E('div', {}, [ banner, content ]) : content;
	},
	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
