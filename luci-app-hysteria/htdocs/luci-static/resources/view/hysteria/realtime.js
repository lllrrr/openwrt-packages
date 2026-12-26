'use strict';
'require view';
'require dom';
'require poll';
'require request';
'require ui';
'require hysteria as hy';

/* Throughput of each Hysteria 2 interface, split by the server carrying it, as a
 * tab beside LuCI's own realtime graphs.
 *
 * The Bandwidth tab next to this one already graphs a Multilink bundle, and it
 * can never graph what this one does. Its data comes from luci-bwc, whose
 * interface sampler is an opendir("/sys/class/net") loop with no plugin
 * interface and no configuration: it samples network devices and nothing else. A
 * member of a bundle is not a network device -- it is a channel inside one,
 * absent from /sys/class/net entirely -- so no amount of configuration makes
 * that feed per-link. The bundle is graphed correctly over there; the breakdown
 * has to come from somewhere else.
 *
 * Where it comes from is the same ubus document Status -> Hysteria 2 Links
 * reads. Each link's client publishes the rate series it measured against the
 * router's monotonic clock, which is why the picture is populated the moment the
 * page opens rather than a minute later, and why a reload does not clear it.
 * The rates do not depend on the gap between two timers of the browser.
 *
 * The bands are stacked, and that decides what the picture means: the top edge
 * is the bundle, and the picture answers whether the throughput comes from
 * every server or from one. The speed of one link is in the links table, in
 * words.
 */

/* The frame, and the wrapper it is dropped into, both from luci-mod-status.
 *
 * The white background is load-bearing rather than decorative: the labels inside
 * the frame are #eee with a black shadow, which is legible on white and on
 * nothing else. The Bandwidth tab forces the same background for the same
 * reason, and matching the section this tab sits in is the requirement -- a
 * theme-aware frame here would be the one graph on the page that looked foreign.
 *
 * The fixed height is what makes the percentage coordinates in the template
 * resolve to pixels at all, and the border eats one pixel on each side, which is
 * where the -2 in both dimensions comes from. */
var TEMPLATE = 'svg/hysteria-bandwidth.svg';
var FRAME_STYLE = 'width:100%;height:300px;border:1px solid #000;background:#fff';
var FRAME_HEIGHT = 300 - 2;

/* The style the template's own labels carry, so that the time marks this file
 * creates are not visibly a different kind of text from the scale labels beside
 * them. Duplicated from the SVG because an SVG file has no way to export a
 * value; the two are checked against each other by eye and by nothing else. */
var LABEL_STYLE = 'fill:#eee; font-size:9pt; font-family:sans-serif; text-shadow:1px 1px 1px #000';

var SVGNS = 'http://www.w3.org/2000/svg';

function SE(tag, attrs, children) {
	var el = document.createElementNS(SVGNS, tag), k;

	for (k in (attrs || {}))
		if (attrs[k] != null)
			el.setAttribute(k, attrs[k]);

	(Array.isArray(children) ? children : children != null ? [children] : [])
		.forEach(function(c) {
			el.appendChild(typeof c == 'object' ? c : document.createTextNode(String(c)));
		});

	return el;
}

/* One colour per slot, by position rather than by state.
 *
 * A slot keeps its colour for as long as the interface is up -- the server in
 * slot 2 is the same server from one poll to the next -- so a band that changes
 * height means throughput changed, and never that the legend was reshuffled
 * underneath it. Chosen to stay distinguishable on both LuCI themes; the first
 * three deliberately match the status LEDs on the links page. */
var LINK_COLOURS = [
	'#2e7d45', '#1f6fb2', '#96650c', '#7b4ea8',
	'#a6322d', '#0f7c86', '#8a7300', '#4a4a8a'
];

function colourOf(i) {
	return LINK_COLOURS[i % LINK_COLOURS.length];
}

/* Bytes per second in decimal units, not the "%1024.2mbit/s (%1024.2mB/s)" pair
 * the Bandwidth tab prints.
 *
 * These are the same per-link quantities Status -> Hysteria 2 Links prints, and
 * those are decimal because that page's interface totals have to agree with
 * Network -> Interfaces, which is decimal. One package that reports the same
 * link in two unit bases on two of its pages gives a contradiction that the
 * operator has to resolve by hand. The Bandwidth tab measures the bundle
 * netdev, which is a different quantity from the sum of the links, and two
 * different quantities are not expected to match.
 *
 * The interval hy.fmtRate divides by is always one, because hy.rates already
 * returns bytes per second. Named here so that a literal 1 does not appear at a
 * dozen call sites looking like something a reader could tune. */
function rate(v) {
	return hy.fmtRate(v, 1);
}

/* The links that published a usable series, and the window they share.
 *
 * Links are aligned by position from the *end* rather than by any timestamp,
 * because none of them publishes one. Every client writes on the same schedule
 * and the collector reads them all in a single pass, so the newest sample of one
 * link is within a write interval of the newest sample of the next -- a skew of
 * a few seconds on a window of a minute, which is invisible at this scale and is
 * the only alignment available without a shared clock.
 *
 * A link whose step differs is dropped rather than resampled. It cannot happen
 * between links of one bundle, which run the same binary; if it ever does, one
 * band drawn at the wrong time base would be worse than one band missing. */
function series(st) {
	var links = (st && st.links) || [], i, r, step = 0, len = 0, out = [];

	for (i = 0; i < links.length; i++) {
		r = hy.rates(links[i]);
		if (!r.length)
			continue;
		if (!step)
			step = links[i].hist_step_ms;
		else if (links[i].hist_step_ms != step)
			continue;

		out.push({ link: links[i], rates: r, colour: colourOf(i) });
		if (r.length > len)
			len = r.length;
	}

	return { step: step, len: len, links: out };
}

/* One link's rate at a position in the shared window, or zero before its series
 * begins. A link that connected thirty seconds ago carried nothing on this
 * bundle before that, so zero is the honest value rather than a gap. */
function valueAt(e, p, len, dir) {
	var off = len - e.rates.length;
	return p < off ? 0 : e.rates[p - off][dir];
}

/* A round number at or above the peak, so the axis labels are readable and the
 * scale does not jitter with every poll the way a bare maximum would.
 *
 * Decimal steps rather than the power-of-two rounding luci-mod-status uses,
 * because the labels are printed in decimal units; a 1024-based ceiling would
 * put the gridlines at 1.34 MB/s and 2.68 MB/s. It also survives a peak of zero,
 * which that one does not -- log2(0) is -Infinity, and every coordinate derived
 * from it reaches the SVG as the string "NaN", which renders as nothing at all
 * with no error anywhere. An idle interface hits that case on every poll. */
function ceiling(v) {
	var mag, n;

	if (!(v > 0))
		return 1;

	mag = Math.pow(10, Math.floor(Math.log(v) / Math.LN10));
	n = v / mag;
	n = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
	return n * mag;
}

/* How far apart the vertical time marks go, given the window actually on screen.
 *
 * The window grows. A link that dialled twenty seconds ago has published twenty
 * samples, and the client fills its history to sixty before it starts rolling,
 * so for the first minute after every dial the series is short and the axis
 * covers less than a minute. That is why the spacing is chosen from the series
 * in hand on every pass instead of from the sixty samples the client will
 * eventually publish: the Bandwidth tab's one-minute marks, drawn on a
 * twenty-second axis, would all land off the left edge, and the graph would have
 * no time axis at all for exactly the minute somebody is watching a link come
 * up.
 *
 * The smallest spacing that keeps the marks under seven, so a short window gets
 * marks close together and a full one does not get a picket fence. */
var RULE_STEPS = [5, 10, 15, 30, 60, 120, 300, 600];

function ruleStep(span) {
	var i;

	for (i = 0; i < RULE_STEPS.length; i++)
		if (span / RULE_STEPS[i] <= 6)
			return RULE_STEPS[i];

	return RULE_STEPS[RULE_STEPS.length - 1];
}

/* Minutes only where every mark on the axis is a whole number of them, which is
 * exactly when the spacing is. Mixing "45s" and "1m" down one axis makes the
 * reader do arithmetic to compare two marks. */
function ageText(a, gap) {
	return gap >= 60 ? '%dm'.format(a / 60) : '%ds'.format(a);
}

/* The window the picture actually covers, stated rather than assumed.
 *
 * Same reason the mark spacing is computed: for the first minute after a dial
 * the series is shorter than the client's full history. A caption reading "last
 * 60 seconds" over twenty seconds of samples is the kind of wrong that never
 * gets caught, because it is only wrong during the minute nobody is checking. */
function windowText(s) {
	var seconds = Math.round(s.len * s.step / 1000);

	return s.step % 1000 == 0
		? _('(last %d seconds, %d second interval)').format(seconds, s.step / 1000)
		: _('(last %d seconds, %d ms interval)').format(seconds, s.step);
}

/* The template ships a space inside each label so that this text node exists to
 * be written to. An empty element has no firstChild, and the write would then do
 * nothing, silently, leaving three unlabelled grid lines and no clue why. */
function setLabel(el, v) {
	if (el && el.firstChild)
		el.firstChild.data = rate(v);
}

/* The drawing width, in the pixels the template's percentage coordinates resolve
 * against.
 *
 * The pane's own frame is measured when it has a width to give, and there are
 * two ordinary times when it has none: on the first pass, where nothing is
 * attached to the document yet, and for whichever panes are not the selected
 * tab, since an inactive pane is display:none. The fallback is the view
 * container, which is laid out from the moment a view renders and is the width
 * every pane will have once shown -- it is what the Bandwidth tab measures for
 * all of its graphs, and for the same reason.
 *
 * The constant at the end is not decoration. Without it a missing container
 * yields NaN coordinates, and an SVG with NaN in a points attribute draws
 * nothing and reports nothing. */
function frameWidth(wrap) {
	var view = document.querySelector('#view'),
	    w = wrap.offsetWidth || (view ? view.offsetWidth : 0);

	return w > 2 ? w - 2 : 600;
}

/* One direction's frame: the cloned template, the window caption under it, and
 * the current/average/peak row in the shape the Bandwidth tab uses. An operator
 * switching between the two tabs should not have to re-learn where the numbers
 * are.
 *
 * The nodes the drawing code writes to are resolved here, once, and held, with
 * querySelector on the clone, which is scoped and works on a detached subtree.
 * document.getElementById finds the copy of the first pane for every pane,
 * because each pane clones the same template and so carries the same ids, and
 * the getElementById of the SVG is not reliable on a subtree that is not in the
 * document, which is the state of every pane during the first plot pass. */
function frameBlock(template) {
	var f = {
		svg: template.cloneNode(true),
		title: E('h4', {}, ''),
		scale: E('small', {}, '-'),
		cur: E('td', { 'class': 'td hy-num' }, '-'),
		avg: E('td', { 'class': 'td hy-num' }, '-'),
		peak: E('td', { 'class': 'td hy-num' }, '-')
	};

	f.bands = f.svg.querySelector('#bands');
	f.rules = f.svg.querySelector('#rules');
	f.l25 = f.svg.querySelector('#label_25');
	f.l50 = f.svg.querySelector('#label_50');
	f.l75 = f.svg.querySelector('#label_75');

	f.wrap = E('div', { 'style': FRAME_STYLE }, f.svg);

	f.node = E('div', {}, [
		f.title,
		f.wrap,
		E('div', { 'class': 'right' }, f.scale),
		E('br'),
		E('table', { 'class': 'table', 'style': 'width:100%;table-layout:fixed' },
			E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td right top' }, E('strong', {}, [ _('Current:') ])),
				f.cur,
				E('td', { 'class': 'td right top' }, E('strong', {}, [ _('Average:') ])),
				f.avg,
				E('td', { 'class': 'td right top' }, E('strong', {}, [ _('Peak:') ])),
				f.peak
			])),
		E('div', { 'class': 'cbi-section-create' })
	]);

	return f;
}

/**
 * Draws one direction of one pane from scratch.
 *
 * The shapes are made again on each pass, because the number of bands is a
 * runtime fact: a link that joins the bundle while the page is open adds one,
 * and a link that goes away removes one. There are at most eight bands and two
 * frames for each pane, so a rebuild costs less than a record of which polygon
 * belongs to which slot.
 *
 * The scale and the peak are two figures. The axis is drawn against a round
 * figure at or above the peak (ceiling), so that the picture does not rescale
 * on every poll; the table shows the peak itself, because the peak is what the
 * reader is told.
 *
 * Each sample is a rate measured across one step, so it describes the slot of
 * the window that ends at its own position. Sample p is thus drawn at the
 * right edge of slot p, and the band goes flat back to x=0 across the first
 * slot. The axis then has the length that the caption reports, and the time
 * marks agree with their labels. One sample alone gives a flat band across the
 * frame, which is correct: it describes the whole of the window.
 *
 * A band is filled and has no stroke. The lower edge of a stacked band is the
 * band below it, so an outline draws each inner boundary two times in two
 * colours.
 *
 * The time marks are strictly inside the frame: a mark at zero seconds is the
 * right border and a mark at the full span is the left border.
 *
 * The average is across the samples that exist, not across the sixty of a full
 * history. A short window divided by sixty reports a fraction of the real
 * average during the first minute after a dial, which is the time at which an
 * operator looks to see if the link came up at full speed.
 *
 * @param {Object} f The frame of one direction, as frameBlock made it.
 * @param {{step: number, len: number, links: Array<Object>}} s The series, as series() gives it.
 * @param {string} dir "rx" or "tx".
 * @param {number} W Drawing width in pixels.
 */
function draw(f, s, dir, W) {
	var H = FRAME_HEIGHT, len = s.len, i, p, v, a, x,
	    total = [], below = [], peak = 0, sum = 0,
	    scale, span, gap, bands = [], rules = [], top, bottom;

	for (p = 0; p < len; p++) {
		total[p] = 0;
		below[p] = 0;

		for (i = 0; i < s.links.length; i++)
			total[p] += valueAt(s.links[i], p, len, dir);

		if (total[p] > peak)
			peak = total[p];

		sum += total[p];
	}

	scale = ceiling(peak);

	function X(n) {
		return ((n + 1) * W / len).toFixed(1);
	}

	function Y(val) {
		return (H - val * H / scale).toFixed(1);
	}

	for (i = 0; i < s.links.length; i++) {
		top = [];
		bottom = [];

		for (p = 0; p < len; p++) {
			v = valueAt(s.links[i], p, len, dir);

			if (p == 0) {
				top.push('0,' + Y(below[0] + v));
				bottom.unshift('0,' + Y(below[0]));
			}

			top.push(X(p) + ',' + Y(below[p] + v));
			bottom.unshift(X(p) + ',' + Y(below[p]));
			below[p] += v;
		}

		bands.push(SE('polygon', {
			points: top.concat(bottom).join(' '),
			fill: s.links[i].colour,
			'fill-opacity': '0.6'
		}));
	}

	dom.content(f.bands, bands);

	span = Math.round(len * s.step / 1000);
	gap = ruleStep(span);

	for (a = gap; a < span; a += gap) {
		x = W * (1 - a / span);

		rules.push(SE('line', {
			x1: x.toFixed(1), y1: 0, x2: x.toFixed(1), y2: '100%',
			style: 'stroke:black;stroke-width:0.1'
		}));
		rules.push(SE('text', {
			x: (x + 5).toFixed(1), y: 15, style: LABEL_STYLE
		}, ageText(a, gap)));
	}

	dom.content(f.rules, rules);

	setLabel(f.l25, 0.25 * scale);
	setLabel(f.l50, 0.50 * scale);
	setLabel(f.l75, 0.75 * scale);

	dom.content(f.cur, [ rate(total[len - 1]) ]);
	dom.content(f.avg, [ rate(sum / len) ]);
	dom.content(f.peak, [ rate(peak) ]);
	dom.content(f.scale, [ windowText(s) ]);
}

/**
 * Which band is which, and what each server is carrying right now.
 *
 * The current figure is the newest sample and not an average across the
 * window, so it answers the same question as the right-hand edge of the band.
 * A link that has just stopped reads zero here while its band still shows the
 * minute it carried, which is the correct pair of statements.
 *
 * The server address is given to E() in an array. dom.append of LuCI makes a
 * text node from each item of an array and assigns a lone string to innerHTML,
 * so the array keeps a value from being parsed as markup.
 *
 * @param {{links: Array<Object>}} s The series, as series() gives it.
 * @returns {Element[]} One entry for each band.
 */
function legend(s) {
	return s.links.map(function(e) {
		var last = e.rates[e.rates.length - 1];

		return E('span', { 'class': 'hy-num', 'style': 'display:inline-flex;align-items:center;gap:0.4em' }, [
			E('span', {
				'style': 'width:10px;height:10px;border-radius:2px;background:' +
					e.colour + ';opacity:0.75'
			}),
			E('code', {}, [ (typeof e.link.server == 'string' && e.link.server != '') ? e.link.server : _('server %s').format(hy.figure(e.link.slot)) ]),
			E('span', { 'style': 'opacity:0.7' }, [ '↓ ' + rate(last.rx) ]),
			E('span', { 'style': 'opacity:0.7' }, [ '↑ ' + rate(last.tx) ])
		]);
	});
}

/* What to say instead of a frame, when there is nothing to put in one.
 *
 * An axis-labelled empty box reads as "this interface is carrying nothing",
 * which is a different statement from "nothing has been measured", and on a page
 * that exists to answer where the throughput went it is the more alarming of the
 * two. So a pane with no usable series says which of them it means, in one
 * sentence, and draws no axes at all.
 *
 * hy.tally rather than links_up for the middle case: that field is the sum of
 * "confirmed in the bundle" and "up, membership never settled", and only its
 * being zero is being asked about here, which the tally answers without the page
 * having to know how the collector composes the field. */
/**
 * @param {?HyInterface} st The newest document of the interface, null when the router no longer reports it.
 * @returns {string[]} The sentences shown in place of the graphs.
 */
function emptyLines(st) {
	var notice;

	if (!st)
		return [ _('The router no longer reports this interface, so there is nothing to plot. Status → Hysteria 2 Links shows what is reported now.') ];

	switch (hy.ifaceState(st)) {
	case 'waiting':
	case 'held':
		notice = hy.gateNotice(st);
		return [ notice.head + '.' ].concat(notice.lines, [
			_('There is nothing to plot until it dials. Status → Hysteria 2 Links shows what connectivityd measured.')
		]);

	case 'down':
		return [ _('This interface is down and the dial gate is not the cause, so there is nothing to plot. Status → Hysteria 2 Links and the interface status page have the reason.') ];

	case 'unknown':
		return [ _('The router reported this interface without a state that this page knows, so nothing is plotted.') ];
	}

	if (hy.tally(st).up == 0)
		return [ _('The interface is up but no server link is connected, so no server is carrying anything to plot. Status → Hysteria 2 Links says why each one is missing.') ];

	return [ _('No per-server measurements have been published yet. A link starts publishing a few seconds after it connects, and the graph appears at the next refresh.') ];
}

/* One interface. The tab strip carries the interface name alone, because it is
 * the thing an operator picks a tab by; the device goes in the heading inside,
 * where there is room for it and where it matters -- it changes on a redial, so
 * a device name in the tab strip would move under the cursor. */
function paneFor(name, template) {
	var p = {
		name: name,
		dev: E('small', { 'style': 'opacity:0.6' }, ''),
		empty: E('div', { 'class': 'cbi-value-description' }, ''),
		legend: E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:0.25em 1.5em;margin:0.5em 0' })
	};

	p.rx = frameBlock(template);
	p.tx = frameBlock(template);

	p.body = E('div', {}, [ p.rx.node, p.tx.node, p.legend ]);

	p.node = E('div', {
		'class': 'cbi-section',
		'data-tab': name,
		'data-tab-title': name
	}, [
		E('h3', {}, [ name, ' ', p.dev ]),
		p.empty,
		p.body
	]);

	return p;
}

/**
 * Brings one pane up to date in place.
 *
 * The pane is filled in place, as the links page fills its cards, and with one
 * reason more than that page has: this page has a tab strip as well as a
 * scroll position, and new panes under ui.tabs.initTabGroup would discard the
 * tab choice of the operator every three seconds.
 *
 * The headings say "by server" only while more than one link has a series, and
 * this is decided on each pass, because the link count is not fixed: a bundle
 * whose second server still dials has one band now and two in a minute. With
 * one link the words promise a breakdown that the picture does not have.
 *
 * The width is measured from the download frame and used for the two frames:
 * they have the same width by construction, and a second read costs one more
 * forced layout.
 *
 * One band has no legend. The heading names the interface and the links page
 * names the server, so a legend of one entry tells nothing.
 *
 * @param {Object} p The pane, as paneFor made it.
 * @param {?HyInterface} st The newest document of the interface, null when the router no longer reports it.
 */
function update(p, st) {
	var s = series(st), split, W;

	dom.content(p.dev, (st && typeof st.device == 'string' && st.device != '') ? [ ' — ' + st.device ] : []);

	if (!st || hy.ifaceState(st) != 'up' || !s.len || !s.links.length) {
		dom.content(p.empty, emptyLines(st).map(function(line) { return E('div', {}, [ line ]); }));
		p.empty.style.display = '';
		p.body.style.display = 'none';
		return;
	}

	p.empty.style.display = 'none';
	p.body.style.display = '';

	split = s.links.length > 1;

	dom.content(p.rx.title, [ split ? _('Download, by server') : _('Download') ]);
	dom.content(p.tx.title, [ split ? _('Upload, by server') : _('Upload') ]);

	W = frameWidth(p.rx.wrap);

	draw(p.rx, s, 'rx', W);
	draw(p.tx, s, 'tx', W);

	dom.content(p.legend, split ? legend(s) : []);
}

function plotAll(panes, map) {
	var i;

	for (i = 0; i < panes.length; i++)
		update(panes[i], (map || {})[panes[i].name] || null);
}

/**
 * @param {Array<Element>} content What goes under the heading.
 * @returns {Element}
 */
function page(content) {
	return E('div', {}, [
		E('style', {}, [
			'.hy-num{font-variant-numeric:tabular-nums;white-space:nowrap}'
		]),
		E('h2', {}, [ _('Hysteria 2') ]),
		E('div', { 'class': 'cbi-map-descr' },
			[ _('Throughput of each Hysteria 2 interface, split by the server carrying it. The top edge of a graph is the interface total and each band is one server\'s share of it, so a bundle that is running on one server looks different from one that is running on all of them. Asks the router again every 3 seconds.') ])
	].concat(content));
}

/**
 * @param {string} cls "info", "warning" or "danger".
 * @param {string} head Headline.
 * @param {string} text Sentence under the headline.
 * @returns {Element}
 */
function alertBox(cls, head, text) {
	return E('div', { 'class': 'alert-message ' + cls }, [
		E('strong', {}, [ head ]), E('br'), text
	]);
}

/* The longest the page waits for the graph frame before it says that the frame
 * could not be loaded. */
var TEMPLATE_LIMIT_MS = 10000;

/* The form of an interface name, as the collector checks it. The tab strip is
 * built by LuCI from the name, so a name of another form gets no tab. */
var NAME_PATTERN = /^[A-Za-z0-9_]+$/;

return view.extend({
	/**
	 * Fetches the graph frame, and nothing else: the status is asked for after
	 * the page is on screen, so a router that does not answer gives a page that
	 * says so.
	 *
	 * A failed request resolves to null (resolveDefault). A frame that cannot be
	 * fetched gives a page with no graphs and one sentence that says so, which
	 * tells more than the generic view-load failure of LuCI: that failure names
	 * no file.
	 *
	 * @returns {Promise<?Object>} The response, or null when the frame could not be fetched or did not arrive in time.
	 */
	load: function() {
		return Promise.race([
			L.resolveDefault(request.get(L.resource(TEMPLATE)), null),
			new Promise(function(resolve) {
				setTimeout(function() { resolve(null); }, TEMPLATE_LIMIT_MS);
			})
		]);
	},

	/* The pure arithmetic of the graphs, reachable without a browser. */
	arithmetic: {
		series: series,
		valueAt: valueAt,
		ceiling: ceiling,
		ruleStep: ruleStep,
		ageText: ageText,
		emptyLines: emptyLines
	},

	/**
	 * Builds the page, starts the first status call and registers the poll.
	 *
	 * Every node that the drawing code addresses is checked here, one time. A
	 * response that is not the template (the login page of a captive portal, an
	 * error page served with status 200) parses without an error and has none
	 * of these nodes. The check turns it into a notice; a draw on it gives a
	 * white box with no explanation on the page or in the console.
	 *
	 * build(names) makes one pane for each interface and the tab strip above
	 * the panes. The pane set is fixed from the first answer that has an
	 * interface, as the device list of the Bandwidth tab is: a pane that is
	 * added later needs a new tab strip, which moves the tabs under the pointer
	 * of the operator. An interface that appears later is named in a notice
	 * that asks for a reload.
	 *
	 * paint(reply) shows one status answer.
	 *
	 * The poll interval is three seconds, which is the interval at which the
	 * clients write their counter files and the interval of the graphs in the
	 * tabs beside this one. A shorter interval draws the same samples again;
	 * the history window belongs to the router and does not depend on this
	 * interval. One pass runs before the poll is registered, so that the first
	 * draw does not depend on the state of the poll queue of LuCI.
	 *
	 * @param {?Object} res The response that carries the graph frame.
	 * @returns {Element}
	 */
	render: function(res) {
		var template = null, text, panes = [], last = null, running = null, tick,
		    fault = E('div'), notice = E('div'), hint = E('div'),
		    holder = E('div', { 'class': 'cbi-section' }, [
		    	E('p', {}, [ E('em', { 'class': 'spinning' }, [ _('Loading the link status…') ]) ])
		    ]);

		try {
			text = (res && res.ok) ? String(res.text()).replace(/^\s+/, '') : '';
			if (text.charAt(0) == '<')
				template = E(text);
		}
		catch (e) {
			template = null;
		}

		if (!template || String(template.nodeName).toLowerCase() != 'svg' ||
		    !template.querySelector('#bands') || !template.querySelector('#rules') ||
		    !template.querySelector('#label_25') ||
		    !template.querySelector('#label_50') ||
		    !template.querySelector('#label_75'))
			return page([ alertBox('warning', _('The graph frame could not be loaded'),
				_('There is nothing to draw on. Reload the page; if it keeps happening, this package is installed incompletely — Status → Hysteria 2 Links still works and reports the same figures as text.')) ]);

		function build(names) {
			var v = E('div', { 'class': 'cbi-map' }, [ E('div') ]);

			names.forEach(function(n) {
				var p = paneFor(n, template);

				panes.push(p);
				v.firstElementChild.appendChild(p.node);
			});

			dom.content(holder, [ v ]);
			holder.className = '';
			ui.tabs.initTabGroup(v.firstElementChild.childNodes);
		}

		function paint(reply) {
			var names, added;

			if (!reply.ok) {
				dom.content(notice, [ alertBox('warning', _('The link status could not be read'),
					hy.staleText(reply.fault, last ? last.at : null)) ]);

				if (!panes.length && !last)
					dom.content(holder, [ E('p', {}, [ _('There is nothing to plot, because the router has not given a link status.') ]) ]);

				return;
			}

			last = reply;
			dom.content(notice, []);

			names = Object.keys(reply.map).filter(function(n) { return NAME_PATTERN.test(n); }).sort();

			if (!panes.length) {
				if (!names.length) {
					dom.content(holder, [ E('p', {}, [
						_('No Hysteria 2 interface is set up, waiting to dial or held by the dial gate. Bring one up from Network → Interfaces; its tab appears here by itself.')
					]) ]);
					return;
				}

				build(names);
			}

			added = names.filter(function(n) {
				return !panes.some(function(p) { return p.name == n; });
			});

			dom.content(hint, added.length ? [ alertBox('info', _('A new interface is reported'),
				_('%s has no tab on this page yet. Reload the page to see it.').format(added.join(', '))) ] : []);

			plotAll(panes, reply.map);
		}

		tick = hy.guarded(function() {
			return hy.fetch().then(paint);
		}, function(text) {
			dom.content(fault, text ? [ alertBox('danger', _('This page has a fault'), text) ] : []);
		});

		function refresh() {
			if (running === null)
				running = tick().then(function() { running = null; });

			return running;
		}

		refresh();
		poll.add(refresh, 3);

		return page([ fault, notice, hint, holder ]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
