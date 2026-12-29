'use strict';
'require view';
'require poll';
'require dom';
'require ui';
'require hysteria as hy';

/**
 * @param {*} n
 * @returns {string}
 */
function bytes(n) {
	return (typeof n == 'number' && isFinite(n)) ? hy.fmtBytes(n) : hy.NOT_KNOWN;
}

/**
 * @param {string} cls "info", "warning" or "danger".
 * @param {string} head Headline.
 * @param {string[]} [lines] Optional short lines under the headline.
 * @returns {Element}
 */
function alertBox(cls, head, lines) {
	var children = [ E('strong', {}, [ head ]) ];

	(lines || []).forEach(function(line) {
		if (line) {
			children.push(E('br'));
			children.push(line);
		}
	});

	return E('div', { 'class': 'alert-message ' + cls }, children);
}

/**
 * Finds the best available failure reason when an interface is down:
 * interface-level last_error first, otherwise the most recent link last_error.
 *
 * @param {HyInterface} st
 * @returns {?string}
 */
function downReason(st) {
	var err = L.isObject(st.last_error) ? st.last_error : null,
	    links = Array.isArray(st.links) ? st.links : [],
	    i, le, bestAgo = Infinity, text;

	if (!err || !err.code) {
		for (i = 0; i < links.length; i++) {
			le = (L.isObject(links[i]) && L.isObject(links[i].last_event) && links[i].last_event.code)
				? links[i].last_event
				: ((L.isObject(links[i]) && L.isObject(links[i].last_error) && links[i].last_error.code)
					? links[i].last_error : null);
			if (!le)
				continue;
			if (typeof le.ago == 'number' && le.ago < bestAgo) {
				bestAgo = le.ago;
				err = le;
			}
			else if (!err) {
				err = le;
			}
		}
	}

	if (!err || !err.code)
		return null;

	text = hy.reasonText(err.code);
	if (typeof err.detail == 'string' && err.detail != '')
		text += ' (' + err.detail + ')';

	return text;
}

/**
 * @param {HyInterface} st
 * @returns {Element}
 */
function banner(st) {
	var cls = 'info', head, lines = [], t = hy.tally(st), missing,
	    state = hy.ifaceState(st), notice, why;

	if (state == 'waiting' || state == 'held') {
		notice = hy.gateNotice(st);
		return alertBox(notice.cls, notice.head, notice.lines);
	}

	if (state == 'unknown')
		return alertBox('warning', _('State unknown'));

	if (state == 'down') {
		why = downReason(st);
		return alertBox('danger', _('PPP session not established'),
			why ? [ _('Reason: %s').format(why) ] : []);
	}

	if (typeof st.links_configured != 'number' || typeof st.servers_ignored != 'number') {
		cls = 'warning';
		head = _('Interface up');
	}
	else if (st.bundle_state == 'refused') {
		cls = 'warning';
		head = _('Single link — multilink refused (%d idle)').format(Math.max(0, st.links_configured - 1));
	}
	else if (st.bundle_state == 'off') {
		cls = st.servers_ignored > 0 ? 'warning' : 'info';
		head = st.servers_ignored > 0
			? _('Multilink disabled — %d unused').format(st.servers_ignored)
			: _('Single server');
	}
	else if (st.bundle_state != 'formed' && st.bundle_state != 'down') {
		cls = 'warning';
		head = _('Interface up');
	}
	else {
		missing = Math.max(0, st.links_configured - t.up);

		if (missing > 0 || t.unconfirmed > 0)
			cls = 'warning';

		if (t.unconfirmed > 0)
			head = _('Bundle formed — %d/%d carrying, %d unconfirmed').format(t.carrying, st.links_configured, t.unconfirmed);
		else
			head = _('Bundle formed — %d/%d carrying').format(t.carrying, st.links_configured);
	}

	return alertBox(cls, head, lines);
}

function footnotes(st) {
	var notes = [], links = Array.isArray(st.links) ? st.links : [], i, pin;

	for (i = 0; i < links.length; i++) {
		if (!L.isObject(links[i]))
			continue;

		if (typeof links[i].path_mru == 'number')
			notes.push(_('Slot %s: path MRU %d').format(hy.figure(links[i].slot), links[i].path_mru));

		pin = hy.pinNotice(links[i], st);
		if (pin.missing)
			notes.push(_('Slot %s: route pin missing').format(hy.figure(links[i].slot)));
	}

	return notes.map(function(n) { return E('div', {}, [ n ]); });
}

var COLUMNS = {
	slot: '#',
	server: _('Server'),
	role: _('Role'),
	state: _('State'),
	'for': _('For'),
	rx: _('RX'),
	tx: _('TX'),
	route: _('Route pin'),
	event: _('Last event')
};

/**
 * @param {HyInterface} st
 * @param {HyLink} l
 * @returns {Element}
 */
function linkRow(st, l) {
	var err = L.isObject(l.last_event) ? l.last_event : (L.isObject(l.last_error) ? l.last_error : {}),
	    bundled = (st.bundle_state == 'formed'),
	    pin = hy.pinNotice(l, st),
	    note = hy.NOT_KNOWN,
	    role;

	if (typeof l.role == 'string' && l.role != '')
		role = l.role;
	else
		role = hy.NOT_KNOWN;

	if (err.code)
		note = hy.shortReasonText(err.code);
	else if (l.state == 'refused')
		note = hy.shortReasonText('MLPPP_JOIN_REFUSED');
	else if (bundled && l.state == 'connected')
		note = _('Join unconfirmed');

	var serverCell = [];
	if (l.transport == 'faketcp' || l.transport == 'udp') {
		serverCell.push(E('span', {
			'style': 'display:inline-block;margin-right:0.4em;padding:0 0.35em;border-radius:3px;font-size:0.8em;opacity:0.8;border:1px solid currentColor'
		}, [ l.transport == 'faketcp' ? 'TCP' : 'UDP' ]));
	}
	serverCell.push(E('code', {}, [ (typeof l.server == 'string' && l.server != '') ? l.server : hy.NOT_KNOWN ]));
	if (typeof l.origin == 'string' && l.origin != '') {
		serverCell.push(' ');
		serverCell.push(E('span', { 'style': 'opacity:0.65' }, [ '(%s)'.format(l.origin) ]));
	}

	return E('tr', { 'class': 'tr' }, [
		E('td', { 'class': 'td', 'style': 'width:2em;opacity:0.6', 'data-title': COLUMNS.slot },
			[ hy.figure(l.slot) ]),
		E('td', { 'class': 'td', 'style': 'white-space:nowrap', 'data-title': COLUMNS.server },
			serverCell),
		E('td', { 'class': 'td', 'style': 'opacity:0.7', 'data-title': COLUMNS.role }, [ role ]),
		E('td', { 'class': 'td', 'style': 'white-space:nowrap', 'data-title': COLUMNS.state }, [
			E('span', { 'class': 'hy-led hy-' + hy.severity(l.state, bundled) }),
			' ', hy.stateText(l.state, bundled)
		]),
		E('td', { 'class': 'td hy-num', 'data-title': COLUMNS['for'] }, [ hy.duration(l['for']) ]),
		E('td', { 'class': 'td hy-num', 'data-title': COLUMNS.rx }, [ bytes(l.rx_bytes) ]),
		E('td', { 'class': 'td hy-num', 'data-title': COLUMNS.tx }, [ bytes(l.tx_bytes) ]),
		E('td', {
			'class': 'td',
			'style': (pin.pinned || pin.missing) ? 'white-space:nowrap' : 'opacity:0.7',
			'data-title': COLUMNS.route
		}, pin.missing ? [ E('span', { 'class': 'hy-led hy-busy' }), ' ', pin.text ] : [ pin.text ]),
		E('td', { 'class': 'td', 'data-title': COLUMNS.event }, [ note ])
	]);
}

/**
 * @param {HyInterface} st
 * @returns {Element[]}
 */
function interfaceTotals(st) {
	if (hy.ifaceState(st) != 'up')
		return [];

	function line(label, b, pkts) {
		return E('div', {}, [
			E('strong', {}, [ label ]), ': ',
			typeof b == 'number' ? '%.2mB'.format(b) : hy.NOT_KNOWN,
			' (',
			typeof pkts == 'number' ? '%d %s'.format(pkts, _('Pkts.')) : hy.NOT_KNOWN,
			')'
		]);
	}

	return [
		line(_('RX'), st.rx_bytes, st.rx_packets),
		line(_('TX'), st.tx_bytes, st.tx_packets)
	];
}

/**
 * @param {HyInterface} st
 * @returns {Element[]}
 */
function interfaceMeta(st) {
	var lines = [], parts = [], ipv6, names = [];

	if (typeof st.mtu == 'number' || typeof st.link_mru == 'number' || typeof st.device_mtu == 'number') {
		if (typeof st.mtu == 'number')
			parts.push(_('MTU %d').format(st.mtu));
		if (typeof st.link_mru == 'number')
			parts.push(_('Link MRU %d').format(st.link_mru) +
				(typeof st.mtu_slot == 'number' ? ' (slot %d)'.format(st.mtu_slot) : ''));
		if (hy.ifaceState(st) == 'up' && typeof st.device_mtu == 'number')
			parts.push(_('Device MTU %d').format(st.device_mtu));
		if (parts.length)
			lines.push(E('div', {}, [ parts.join(' · ') ]));
	}

	if (typeof st.mtu_pending == 'number')
		lines.push(E('div', {}, [
			E('span', { 'class': 'hy-led hy-busy' }), ' ',
			_('Pending MTU %d').format(st.mtu_pending)
		]));

	if (st.ipv6 != null) {
		ipv6 = hy.ipv6Notice(st);
		lines.push(E('div', {}, [
			E('span', { 'class': 'hy-led hy-' + (ipv6.cls == 'unknown' ? 'idle' : ipv6.cls) }), ' ',
			ipv6.text
		]));
	}

	if (st.multilink === true) {
		names.push(_('Bundle %s').format((typeof st.bundle == 'string' && st.bundle != '') ? st.bundle : hy.NOT_KNOWN));
		names.push(_('Endpoint %s').format((typeof st.endpoint == 'string' && st.endpoint != '') ? st.endpoint : hy.NOT_KNOWN));
		lines.push(E('div', {}, [ names.join(' · ') ]));
	}

	return lines;
}

var REALTIME_PATH = [ 'admin', 'status', 'realtime', 'hysteria' ];
var MENU_LIMIT_MS = 5000;

function realtimeUrl(menu) {
	var node = menu, i;

	for (i = 0; i < REALTIME_PATH.length; i++) {
		node = (L.isObject(node) && L.isObject(node.children))
			? node.children[REALTIME_PATH[i]] : null;

		if (!L.isObject(node) || !node.satisfied)
			return null;
	}

	return L.url.apply(L, REALTIME_PATH);
}

function graphLink(st, url) {
	if (!url || hy.ifaceState(st) != 'up')
		return [];

	return [ E('a', { 'href': url }, [ _('Bandwidth graphs') ]) ];
}

function headingRow(labels, numeric) {
	return E('tr', { 'class': 'tr table-titles' }, labels.map(function(label) {
		return E('th', { 'class': numeric.hasOwnProperty(label) ? 'th hy-num' : 'th' }, [ label ]);
	}));
}

function setRows(table, header, rows) {
	while (table.lastChild && table.lastChild !== header)
		table.removeChild(table.lastChild);

	rows.forEach(function(row) { table.appendChild(row); });
}

function thrownText(e) {
	return (e != null && e.message != null) ? String(e.message) : String(e);
}

function progress(text) {
	return E('p', {}, [ E('em', { 'class': 'spinning' }, [ text ]) ]);
}

function placeholderRow(text) {
	return E('tr', { 'class': 'tr' }, [
		E('td', { 'class': 'td', 'colspan': '9', 'style': 'opacity:0.65' }, [ text ])
	]);
}

function newCard(name) {
	var numeric = {}, c;

	numeric[COLUMNS['for']] = true;
	numeric[COLUMNS.rx] = true;
	numeric[COLUMNS.tx] = true;

	c = {
		device: E('small', { 'style': 'opacity:0.6' }),
		banner: E('div'),
		meta: E('div', { 'class': 'cbi-value-description', 'style': 'opacity:0.85' }),
		totals: E('div', { 'class': 'cbi-value-description hy-num', 'style': 'opacity:0.9' }),
		link: E('div', { 'class': 'cbi-value-description' }),
		empty: E('div', { 'class': 'cbi-value-description' }),
		header: headingRow([
			COLUMNS.slot, COLUMNS.server, COLUMNS.role, COLUMNS.state, COLUMNS['for'],
			COLUMNS.rx, COLUMNS.tx, COLUMNS.route, COLUMNS.event
		], numeric),
		notes: E('div', { 'class': 'cbi-value-description' }),
		lastLinks: []
	};

	c.table = E('table', { 'class': 'table' }, [ c.header ]);
	c.wrap = E('div', { 'style': 'overflow-x:auto' }, [ c.table ]);
	c.node = E('div', { 'class': 'cbi-section' }, [
		E('h3', {}, [ name, ' ', c.device ]),
		c.banner, c.meta, c.totals, c.link, c.empty, c.wrap, c.notes
	]);

	return c;
}

/**
 * Produces fallback rows from the last known server list when a redial or
 * teardown momentarily leaves links absent/empty, so the table stays stable
 * with contents until the new server list arrives.
 *
 * @param {HyLink[]} prev
 * @param {string} ifState
 * @returns {HyLink[]}
 */
function carriedLinks(prev, ifState) {
	var fallbackState = (ifState == 'waiting' || ifState == 'held') ? 'idle' : 'retrying';

	return prev.map(function(l) {
		return {
			slot: l.slot,
			server: l.server,
			origin: l.origin,
			transport: l.transport,
			role: l.role,
			state: fallbackState,
			'for': l['for'],
			rx_bytes: l.rx_bytes,
			tx_bytes: l.tx_bytes,
			last_event: l.last_event,
			last_error: l.last_error
		};
	});
}

function updateCard(c, st, url) {
	var all = Array.isArray(st.links) ? st.links : null,
	    links = (all === null) ? null : all.filter(function(l) { return L.isObject(l); }),
	    unread = (all === null || links.length == all.length)
	    	? []
	    	: [ _('%d/%d link entries unreadable').format(all.length - links.length, all.length) ],
	    state = hy.ifaceState(st),
	    displayLinks;

	dom.content(c.device, (typeof st.device == 'string' && st.device != '') ? [ '— ' + st.device ] : []);
	dom.content(c.banner, [ banner(st) ]);
	dom.content(c.meta, interfaceMeta(st));
	dom.content(c.totals, interfaceTotals(st));
	dom.content(c.link, graphLink(st, url));
	dom.content(c.empty, unread);

	if (links && links.length) {
		c.lastLinks = links;
		displayLinks = links;
	}
	else if (c.lastLinks.length) {
		displayLinks = carriedLinks(c.lastLinks, state);
	}
	else {
		displayLinks = [];
	}

	c.wrap.style.display = '';

	if (displayLinks.length) {
		setRows(c.table, c.header, displayLinks.map(function(l) { return linkRow(st, l); }));
		dom.content(c.notes, (links && links.length) ? footnotes(st) : []);
	}
	else {
		setRows(c.table, c.header, [ placeholderRow(_('No servers')) ]);
		dom.content(c.notes, []);
	}
}

function drawCards(page) {
	var map = page.last.map,
	    known = {},
	    names, key;

	Object.keys(map).forEach(function(n) { known[n] = true; });
	Object.keys(page.cards).forEach(function(n) {
		if (page.cards[n].lastLinks.length)
			known[n] = true;
		else if (!map.hasOwnProperty(n))
			delete page.cards[n];
	});

	names = Object.keys(known).sort();
	key = names.join(' ');

	if (!names.length) {
		page.names = null;
		dom.content(page.holder, [ E('p', {}, [ _('No Hysteria 2 interface') ]) ]);
		return;
	}

	names.forEach(function(n) {
		var st = map.hasOwnProperty(n) ? map[n] : { 'interface': n, up: false, state: 'down' };

		if (!page.cards.hasOwnProperty(n))
			page.cards[n] = newCard(n);

		updateCard(page.cards[n], st, page.url);
	});

	if (page.names !== key) {
		dom.content(page.holder, names.map(function(n) { return page.cards[n].node; }));
		page.names = key;
	}
}

function drawCardsOrSay(page) {
	try {
		drawCards(page);
	}
	catch (e) {
		if (page.names === null)
			dom.content(page.holder, [ E('p', {}, [
				_('Failed to render link status: %s').format(thrownText(e))
			]) ]);

		throw e;
	}
}

function paintStatus(page, reply) {
	if (reply.ok) {
		page.last = reply;
		dom.content(page.notice, []);
		drawCardsOrSay(page);
		return;
	}

	dom.content(page.notice, [ alertBox('warning', _('Link status unavailable'), [
		hy.staleText(reply.fault, page.last ? page.last.at : null)
	]) ]);

	if (page.last) {
		drawCardsOrSay(page);
		return;
	}

	page.names = null;
	dom.content(page.holder, [ E('p', {}, [ _('No link status') ]) ]);
}

return view.extend({
	load: function() {
		return Promise.race([
			L.resolveDefault(ui.menu.load(), null),
			new Promise(function(resolve) {
				setTimeout(function() { resolve(null); }, MENU_LIMIT_MS);
			})
		]);
	},

	render: function(menu) {
		var page = {
			fault: E('div'),
			notice: E('div'),
			holder: E('div', {}, [ progress(_('Loading…')) ]),
			cards: {},
			names: null,
			last: null,
			url: realtimeUrl(menu)
		}, running = null, tick;

		function report(text) {
			dom.content(page.fault, text ? [ alertBox('danger', _('Error'), [ text ]) ] : []);
		}

		tick = hy.guarded(function() {
			return hy.fetch().then(function(reply) {
				paintStatus(page, reply);
			});
		}, report);

		function refresh() {
			if (running === null)
				running = tick().then(function() { running = null; });

			return running;
		}

		refresh();
		poll.add(refresh, 3);

		return E('div', {}, [
			E('style', {}, [
				'.hy-num{font-variant-numeric:tabular-nums;white-space:nowrap}' +
				'.hy-led{display:inline-block;width:9px;height:9px;border-radius:2px;vertical-align:baseline}' +
				'.hy-ok{background:#2e7d45}' +
				'.hy-busy{background:#96650c}' +
				'.hy-bad{background:#a6322d}' +
				'.hy-idle{background:transparent;border:1px solid currentColor;opacity:0.5}'
			]),
			E('h2', {}, [ _('Hysteria 2 Links') ]),
			page.fault,
			page.notice,
			page.holder
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
