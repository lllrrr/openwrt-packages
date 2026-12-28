'use strict';
'require view';
'require poll';
'require dom';
'require ui';
'require hysteria as hy';

/* The detail behind the one line the interface list shows.
 *
 * Read-only for the links, deliberately. A per-link reconnect is trivial for a
 * member and rebuilds the entire interface for the holder, and which link is
 * which changes from minute to minute -- the pool hands servers out at dial time
 * and the process holding the device is whichever one claimed a slot first. A
 * button whose blast radius depends on unstated runtime state is not a button.
 *
 * The one action on the page belongs to the uplinks and not to the links: it
 * asks connectivityd to measure again, which changes nothing on any link. */

/**
 * @typedef {Object} ConnRow
 * @property {?string} name Name of the uplink, null for the rollup over every uplink.
 * @property {Element} node The table row.
 * @property {Element} device Cell for the device.
 * @property {Element} state Cell for the state.
 * @property {Element} reason Cell for the reason.
 * @property {Element} age Cell for the time in this state.
 * @property {Element} v4 Cell for the IPv4 state.
 * @property {Element} v6 Cell for the IPv6 state.
 * @property {Element} action Cell that holds the re-check control.
 * @property {?Element} button The re-check button, null when this login may not use it.
 * @property {?string} label The text the action cell shows now, null before the first draw.
 */

/**
 * @typedef {Object} ConnPanel
 * @property {Element} node The section.
 * @property {Element} notice Holder of the state text of the section.
 * @property {Element} wrap Holder of the table.
 * @property {Element} table The table of uplinks.
 * @property {Element} header The heading row of the table.
 * @property {Element} result Holder of the result of the last re-check.
 * @property {Object<string, ConnRow>} rows Rows by key.
 * @property {?string} keys The keys of the rows now in the table, joined; null when the table holds no row.
 * @property {?ConnReply} last The last good answer.
 * @property {?ConnReply} current The newest answer, good or failed; null before the first one.
 * @property {?boolean} may Whether this login may start a re-check; null when not known.
 * @property {boolean} busy True while a re-check request runs.
 * @property {?string} target The uplink of the running re-check request, null for every uplink.
 * @property {function(): Promise<void>} refresh Fetches and draws the page again.
 */

/**
 * @typedef {Object} Card
 * @property {Element} node The section of one interface.
 * @property {Element} device Holder of the device name.
 * @property {Element} banner Holder of the verdict.
 * @property {Element} meta Holder of the MTU and IPv6 lines.
 * @property {Element} totals Holder of the interface counters.
 * @property {Element} link Holder of the link to the graphs.
 * @property {Element} empty Holder of the text shown in place of the table.
 * @property {Element} wrap Holder of the table.
 * @property {Element} table The table of links.
 * @property {Element} header The heading row of the table.
 * @property {Element} notes Holder of the footnotes.
 */

/**
 * @typedef {Object} Page
 * @property {Element} fault Holder of the text for a failure in the page's own code.
 * @property {Element} notice Holder of the text for a failed status call.
 * @property {Element} holder Holder of the cards, or of the text shown in their place.
 * @property {Object<string, Card>} cards Cards by interface name.
 * @property {?string} names The names of the cards now on the page, joined; null before the first answer.
 * @property {?HyStatusReply} last The last good status answer.
 * @property {?string} url Address of the graphs tab, null when this login cannot open it.
 * @property {ConnPanel} conn The connectivity section.
 */

/**
 * A byte count, or the words for a figure that the link did not publish.
 *
 * The difference from a zero is the whole point: zero is the claim that this
 * server carried nothing, which is a fault. No figure at all is what a link that
 * never came up reports, and the state column beside it already says why.
 *
 * @param {*} n
 * @returns {string}
 */
function bytes(n) {
	return (typeof n == 'number' && isFinite(n)) ? hy.fmtBytes(n) : hy.NOT_KNOWN;
}

/**
 * @param {string} cls "info", "warning" or "danger".
 * @param {string} head Headline.
 * @param {string[]} lines Sentences under the headline.
 * @returns {Element}
 */
function alertBox(cls, head, lines) {
	var children = [ E('strong', {}, [ head ]) ];

	lines.forEach(function(line) {
		children.push(E('br'));
		children.push(line);
	});

	return E('div', { 'class': 'alert-message ' + cls }, children);
}

/**
 * What connectivityd says now about the uplink that a gated interface follows.
 *
 * @param {HyInterface} st An interface whose state is "waiting" or "held".
 * @param {?ConnReply} conn The newest answer of the daemon, good or failed, or null before the first one.
 * @returns {?string} One sentence, or null when the newest answer is not a good one to quote.
 */
function gateMeasured(st, conn) {
	var gate = L.isObject(st.gate) ? st.gate : null, u, advice, text;

	if (!gate || !conn || !conn.ok)
		return null;

	if (gate.follows == 'any') {
		advice = hy.connAdvice(conn.doc.global);
		text = _('connectivityd reports for all uplinks together: %s (%s).').format(hy.connStateText(conn.doc.global), hy.connReasonText(conn.doc.global_reason));
		return advice ? text + ' ' + advice : text;
	}

	if (gate.follows != 'uplink' || typeof gate.uplink != 'string')
		return null;

	u = conn.doc.uplinks.hasOwnProperty(gate.uplink) ? conn.doc.uplinks[gate.uplink] : null;

	if (!L.isObject(u))
		return _('connectivityd does not measure an uplink with the name %s now.').format(gate.uplink);

	advice = hy.connAdvice(u.state);
	text = _('connectivityd reports for %s: %s (%s).').format(gate.uplink, hy.connStateText(u.state), hy.connReasonText(u.reason));
	return advice ? text + ' ' + advice : text;
}

/* What these two columns are counting, as hover text on every cell.
 *
 * They are not the bundle's RX and TX divided up, and an operator who adds them
 * expecting the interface total will come up short by a few percent and go
 * looking for the missing traffic. The interface figure is the kernel counting IP
 * packets after multilink reassembly; these are PPP frames counted by the process
 * carrying each link, which includes the per-fragment multilink header and every
 * LCP echo, and excludes everything the QUIC leg adds underneath. */
var COUNTER_HELP = _('PPP frames this link carried, counted by the process carrying it. Includes multilink and LCP overhead, so the links do not sum exactly to the interface total above.');

/* The banner, which is the point of the page.
 *
 * Every way this goes wrong goes wrong quietly: a bundle that never formed
 * carries traffic and reports itself up, just at a fraction of the throughput
 * that was configured. So the first line of every card is the verdict, and the
 * table underneath is the follow-up.
 *
 * An unsettled join is one of those quiet ways, which is why it gets a warning
 * rather than the reassurance it used to get folded into. It is not a failure --
 * the link may well be carrying its full share -- but nobody can tell, and a
 * headline that cannot tell must not say "every configured server is in the
 * bundle". */
/**
 * The connectivity dial gate comes before each other verdict of this function.
 * An interface that the gate keeps down is a down interface for which netifd
 * has no reason: the reason is the uplink that the gate follows, and the
 * reader who comes here from the waiting error of the interface page looks for
 * that uplink. The two gate states stay apart because the way out differs: a
 * wait in the protocol handler ends when the interface is stopped, and a hold
 * by the gate does not react to a start of the interface. The notice of the
 * gate is a warning and not a danger notice, because nothing failed: the dial
 * is postponed on purpose until the WAN under the interface is known to work.
 *
 * @param {HyInterface} st
 * @param {?ConnReply} conn The newest answer of connectivityd, good or failed, or null before the first one.
 * @returns {Element}
 */
function banner(st, conn) {
	/* hy.tally rather than st.links_up: that field is the sum of "confirmed in
	 * the bundle" and "up, membership never settled", and printing the sum under
	 * the word "carrying" is what made this banner contradict its own table. */
	var cls = 'info', head, body, t = hy.tally(st), missing,
	    state = hy.ifaceState(st), notice, measured;

	if (state == 'waiting' || state == 'held') {
		notice = hy.gateNotice(st);
		measured = gateMeasured(st, conn);

		return alertBox(notice.cls, notice.head,
			measured ? notice.lines.concat([ measured ]) : notice.lines);
	}

	if (state == 'unknown')
		return alertBox('warning', _('State not known'), [
			_('The router reported this interface without a state that this page knows. Nothing is said here about its links.')
		]);

	if (state == 'down') {
		cls = 'danger';
		head = _('Interface is down');
		body = _('No PPP session is established and the dial gate is not the cause. The interface status page has the reason netifd reported.');
	}
	else if (typeof st.links_configured != 'number' || typeof st.servers_ignored != 'number') {
		cls = 'warning';
		head = _('Interface is up');
		body = _('The router did not report how many servers are configured, so this page cannot say if the bundle is complete. The table lists the links that were reported.');
	}
	else if (st.bundle_state == 'refused') {
		cls = 'warning';
		head = _('Single link — the server did not accept Multilink PPP');
		body = _('The link is up and working at one server\'s throughput. The other %d servers stay idle until a concentrator accepts MRRU.').format(Math.max(0, st.links_configured - 1));
	}
	else if (st.bundle_state == 'off') {
		cls = st.servers_ignored > 0 ? 'warning' : 'info';
		head = st.servers_ignored > 0
			? _('Multilink is disabled — %d configured servers are unused').format(st.servers_ignored)
			: _('Single server');
		body = st.servers_ignored > 0
			? _('Set Multilink PPP to Automatic on this interface to bundle them.')
			: _('This interface carries one Hysteria 2 server. Add another to bundle them with Multilink PPP.');
	}
	else if (st.bundle_state != 'formed' && st.bundle_state != 'down') {
		cls = 'warning';
		head = _('Interface is up');
		body = _('The router did not report a bundle state that this page knows, so nothing is said here about the bundle. The table lists the links that were reported.');
	}
	else {
		missing = Math.max(0, st.links_configured - t.up);

		if (missing > 0 && t.unconfirmed > 0) {
			cls = 'warning';
			head = _('Bundle formed — %d of %d servers confirmed in it').format(t.carrying, st.links_configured);
			body = missing == 1 && t.unconfirmed == 1
				? _('One server is not connected at all, and one more is connected without having reported a join. The table says which is which.')
				: _('%d servers are not connected at all, and %d more are connected without having reported a join. The table says which is which.').format(missing, t.unconfirmed);
		}
		else if (missing > 0) {
			cls = 'warning';
			head = _('Bundle formed — %d of %d servers carrying').format(t.carrying, st.links_configured);
			body = _('The connection is up at reduced capacity. The links below say which server is missing and why.');
		}
		else if (t.unconfirmed > 0) {
			cls = 'warning';
			head = _('Bundle formed — %d of %d servers confirmed in it').format(t.carrying, st.links_configured);
			body = t.unconfirmed == 1
				? _('The remaining server is connected, but never reported joining the bundle, so whether it carries any share of the traffic is unknown. See the note below the table.')
				: _('The remaining %d servers are connected, but never reported joining the bundle, so whether they carry any share of the traffic is unknown. See the note below the table.').format(t.unconfirmed);
		}
		else {
			cls = 'info';
			head = _('Bundle formed — %d of %d servers carrying').format(t.carrying, st.links_configured);
			body = _('Every configured server is confirmed in the bundle.');
		}
	}

	return alertBox(cls, head, [ body ]);
}

/* The device-owning pppd having no link of its own reads as a fault and is not
 * one. It is what the pool does on purpose: when the holder's transport dies it
 * parks holding the bundle while a supervisor redials that same server as an
 * ordinary member, so capacity comes back without the interface being rebuilt. */
function footnotes(st) {
	var notes = [], links = Array.isArray(st.links) ? st.links : [], i, holder = false, t = hy.tally(st), pin;

	for (i = 0; i < links.length; i++) {
		if (!L.isObject(links[i]))
			continue;

		if (links[i].role == 'holder')
			holder = true;

		if (typeof links[i].path_mru == 'number')
			notes.push(_('Slot %s: PPP frames above %d octets do not cross the path of this link in one datagram and are sent as fragments.').format(hy.figure(links[i].slot), links[i].path_mru));

		pin = hy.pinNotice(links[i], st);

		if (pin.missing)
			notes.push(_('Slot %s: %s').format(hy.figure(links[i].slot), pin.help));
	}

	if (st.bundle_state == 'formed' && !holder && t.up > 0)
		notes.push(_('The process holding the interface carries no link of its own right now. This is normal after a reconnect.'));

	/* What an unsettled join is, because the state name alone reads as either a
	 * failure or a success depending on which the reader expected, and it is
	 * neither. A member announces its join on its own pppd log and nothing else
	 * on the router reports the fact -- there is no ioctl that asks whether a
	 * channel is in a bundle -- so a pppd whose wording does not match, or a log
	 * that could not be opened, leaves the question open for as long as the link
	 * runs. The remedy is in the system log either way, so say where to look. */
	if (st.bundle_state == 'formed' && t.unconfirmed > 0)
		notes.push(_('"Join unconfirmed" is the absence of a verdict, not a refusal: the transport is up, but nothing has confirmed the link joined the bundle. A link that was actually turned away reads "Refused by bundle" instead, and one that failed to stay up would not hold this state for long — so a link that has been here for hours is most likely carrying its share, with only the confirmation missing. That confirmation is a line on the link\'s own pppd log, which stays unread if the log is empty or if this pppd words the line differently.'));

	/* supervisors_spare is not reported here at all, and that is the decision
	 * rather than an omission.
	 *
	 * There is one supervisor per configured server and the interface's own pppd
	 * occupies a slot without being one of them, so exactly one supervisor is
	 * idle whenever the bundle is whole. Stated on a page whose every other line
	 * is about servers, "standing by without a server" reads as a fourth server
	 * that has gone missing -- and the note was written for a reader counting
	 * dialling links against configured ones and coming up short, which a table
	 * listing every configured server with its own state does not leave anybody
	 * doing.
	 *
	 * Nor is a surplus worth reporting, which was the tempting half. A member in
	 * backoff has released its slot, so the count rises for as long as the sleep
	 * lasts -- meaning the line would appear exactly when the table already says
	 * "Retrying", and disappear on the next attempt. A footnote that flaps with
	 * the retry loop is worse than no footnote.
	 *
	 * The field stays in the ubus object and in hysteria-ppp-status, where the
	 * reader is debugging the pool rather than reading a server list. */

	if (st.bundle_state == 'formed')
		notes.push(_('Numbers are positions in the server pool, not priorities. Losing any link costs the same as losing any other.'));

	return notes.map(function(n) { return E('div', {}, [ n ]); });
}

/* Two words the page prints raw and nothing else on the router explains. Which
 * of them a server gets is decided at dial time and changes at every reconnect,
 * so an operator who reads "holder" as a rank has been told the opposite of the
 * truth. Hover text rather than another footnote: the page already carries
 * three, and this is a question about one cell. */
var ROLE_HELP = {
	holder: _('The link netifd itself runs. Its pppd owns the interface device and created the bundle. Which server holds it is decided at dial time, not configured.'),
	member: _('An extra link dialled into the same bundle. It contributes bandwidth and nothing else — no address, no routes of its own.')
};

/* The column headings, in one place: the heading row prints them, and every
 * cell carries its own as data-title, which is where a narrow screen takes its
 * label from once the theme has hidden the heading row. */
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
 * One row of the links table. Every value from the status document is given to
 * the DOM as a text node, never as markup.
 *
 * The State cell and the For cell do not wrap: a state label on two lines
 * reads as two states, and a duration that breaks after the hours does not
 * read as one figure. The table scrolls sideways in its wrapper
 * (overflow-x:auto).
 *
 * @param {HyInterface} st
 * @param {HyLink} l
 * @returns {Element}
 */
function linkRow(st, l) {
	var err = L.isObject(l.last_error) ? l.last_error : {},
	    bundled = (st.bundle_state == 'formed'),
	    pin = hy.pinNotice(l, st),
	    note = _('none'),
	    role, roleHelp;

	if (typeof l.role == 'string' && l.role != '') {
		role = l.role;
		roleHelp = ROLE_HELP.hasOwnProperty(l.role) ? ROLE_HELP[l.role] : '';
	}
	else if (st.multilink === false) {
		role = _('does not apply');
		roleHelp = _('This interface is a single link and not a bundle, so its link has no role.');
	}
	else {
		role = hy.NOT_KNOWN;
		roleHelp = _('The router did not report the role of this link.');
	}

	if (err.code)
		note = '%s · %s'.format(hy.reasonText(err.code),
			typeof err.ago == 'number' ? _('%s ago').format(hy.duration(err.ago)) : _('at a time that is not known'));
	else if (l.state == 'refused')
		note = hy.REASONS.MLPPP_JOIN_REFUSED;
	/* The same column the refusal above uses, for the same reason: it is where
	 * this table says why a link is not known to be carrying. */
	else if (bundled && l.state == 'connected')
		note = _('no join reported on this link\'s pppd log');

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
		E('td', {
			'class': 'td',
			'style': 'opacity:0.7',
			'title': roleHelp,
			'data-title': COLUMNS.role
		}, [ role ]),
		E('td', { 'class': 'td', 'style': 'white-space:nowrap', 'data-title': COLUMNS.state }, [
			E('span', { 'class': 'hy-led hy-' + hy.severity(l.state, bundled) }),
			' ', hy.stateText(l.state, bundled)
		]),
		E('td', { 'class': 'td hy-num', 'data-title': COLUMNS['for'] }, [ hy.duration(l['for']) ]),
		E('td', { 'class': 'td hy-num', 'title': COUNTER_HELP, 'data-title': COLUMNS.rx }, [ bytes(l.rx_bytes) ]),
		E('td', { 'class': 'td hy-num', 'title': COUNTER_HELP, 'data-title': COLUMNS.tx }, [ bytes(l.tx_bytes) ]),
		E('td', {
			'class': 'td',
			'style': (pin.pinned || pin.missing) ? 'white-space:nowrap' : 'opacity:0.7',
			'title': pin.help,
			'data-title': COLUMNS.route
		}, pin.missing ? [ E('span', { 'class': 'hy-led hy-busy' }), ' ', pin.text ] : [ pin.text ]),
		E('td', { 'class': 'td', 'data-title': COLUMNS.event }, [ note ])
	]);
}

/* The interface's own counters, in the form Network -> Interfaces states them.
 *
 * The same source as that page: one netdev per bundle, read straight out of its
 * kernel statistics. Shown here so that an operator reading per-server figures
 * has the total they belong to on the same screen, rather than having to hold a
 * number in their head across two pages. */
/**
 * @param {HyInterface} st
 * @returns {Element[]} The counter lines; empty for an interface that is not up, which has no device to count on.
 */
function interfaceTotals(st) {
	if (hy.ifaceState(st) != 'up')
		return [];

	/* LuCI's own %.2mB rather than hy.fmtBytes, which is the one place on this
	 * page that delegates. These two figures are the ones a reader will hold up
	 * against Network -> Interfaces, so they are produced by the expression that
	 * page uses, character for character. The per-link columns below cannot do
	 * the same -- hysteria-ppp-status prints them too and has no LuCI -- so they
	 * go through the shared implementation instead, which reproduces this one. */
	function line(label, b, pkts) {
		return E('div', {}, [
			E('strong', {}, [ label ]), ': ',
			typeof b == 'number' ? '%.2mB'.format(b) : hy.NOT_KNOWN,
			' (',
			typeof pkts == 'number' ? '%d %s'.format(pkts, _('Pkts.')) : _('packets not known'),
			')'
		]);
	}

	return [
		line(_('RX'), st.rx_bytes, st.rx_packets),
		line(_('TX'), st.tx_bytes, st.tx_packets)
	];
}

/**
 * The MTU figures, the IPv6 state and the bundle names of one interface.
 *
 * @param {HyInterface} st
 * @returns {Element[]} Empty for a document that carries none of these fields.
 */
function interfaceMeta(st) {
	var lines = [], ipv6, stored = '', names = [];

	if (!Array.isArray(st.links))
		return lines;

	if (typeof st.mtu_slot == 'number')
		stored = ' ' + _('(the figure stored by slot %d, server %s)').format(st.mtu_slot,
			(typeof st.mtu_server == 'string' && st.mtu_server != '') ? st.mtu_server : hy.NOT_KNOWN);

	lines.push(E('div', {}, [
		_('Interface MTU asked for: %s').format(hy.figure(st.mtu)),
		' · ',
		_('link MRU: %s').format(hy.figure(st.link_mru)) + stored,
		hy.ifaceState(st) == 'up' ? ' · ' + _('device MTU now: %s').format(hy.figure(st.device_mtu)) : ''
	]));

	if (typeof st.mtu_pending == 'number')
		lines.push(E('div', {}, [
			E('span', { 'class': 'hy-led hy-busy' }), ' ',
			_('MTU %d is stored for the next bring-up (now %s). A restart of the interface applies it.').format(st.mtu_pending, hy.figure(st.mtu))
		]));

	ipv6 = hy.ipv6Notice(st);
	lines.push(E('div', {}, [
		E('span', { 'class': 'hy-led hy-' + (ipv6.cls == 'unknown' ? 'idle' : ipv6.cls) }), ' ',
		ipv6.text
	]));

	if (st.multilink === true) {
		names.push(_('bundle %s').format((typeof st.bundle == 'string' && st.bundle != '') ? st.bundle : hy.NOT_KNOWN));
		names.push(_('endpoint %s').format((typeof st.endpoint == 'string' && st.endpoint != '') ? st.endpoint : hy.NOT_KNOWN));
		lines.push(E('div', {}, [ names.join(' · ') ]));
	}

	return lines;
}

/* --- the link to the graphs ------------------------------------------------
 *
 * The stacked per-server graphs are at Status -> Realtime Graphs -> Hysteria,
 * beside the Bandwidth tab that graphs the same interface's bundle, which is
 * where somebody looking for a throughput picture looks first -- and where the
 * graph gets the full width of the page.
 *
 * This page has everything that is not a graph. The banner is the verdict, the
 * table is the follow-up and the footnotes explain the vocabulary; none of that
 * is better for having a picture next to it.
 */

var REALTIME_PATH = [ 'admin', 'status', 'realtime', 'hysteria' ];

/* The longest the page waits for the menu tree before it draws without the
 * link to the graphs. */
var MENU_LIMIT_MS = 5000;

/* The URL of that tab, or null when this session would be refused it.
 *
 * Not the same question as whether this page is reachable, which is what makes
 * the check necessary rather than defensive. This page depends on
 * luci-proto-hysteria-status alone; the tab sits under admin/status/realtime,
 * and the dispatcher accumulates the ACL groups of every node along a path
 * before it decides, so reaching the tab also needs luci-mod-status-realtime.
 * An operator granted the Hysteria group and not that one can read this page
 * perfectly well and would follow the link straight into a 403.
 *
 * Which is why every node on the path is tested and not just the leaf: the
 * "satisfied" flag on a node comes from that node's own depends.acl, so the leaf
 * reads satisfied while the parent that also gates it does not. This walk is the
 * same accumulation the dispatcher performs.
 */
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

/**
 * The link to the graphs, for an interface that is up. An interface that is
 * not up has nothing to plot, and a link from its card would lead to a pane
 * that says so.
 *
 * @param {HyInterface} st
 * @param {?string} url Address of the graphs tab, null when this login cannot open it.
 * @returns {Element[]}
 */
function graphLink(st, url) {
	if (!url || hy.ifaceState(st) != 'up')
		return [];

	return [
		E('a', { 'href': url }, [ _('Per-server bandwidth graphs') ]),
		' ',
		E('span', { 'style': 'opacity:0.6' },
			[ _('(under Realtime Graphs, one stacked band per server)') ])
	];
}

/**
 * @param {string[]} labels Heading of each column.
 * @param {Object<string, boolean>} numeric Headings of the columns that hold figures.
 * @returns {Element} The heading row of a table.
 */
function headingRow(labels, numeric) {
	return E('tr', { 'class': 'tr table-titles' }, labels.map(function(label) {
		return E('th', { 'class': numeric.hasOwnProperty(label) ? 'th hy-num' : 'th' }, [ label ]);
	}));
}

/**
 * Replaces the rows under the heading row. The table node itself stays in the
 * document, so the sideways scroll position of its wrapper survives a refresh.
 *
 * @param {Element} table
 * @param {Element} header The heading row, which stays.
 * @param {Element[]} rows
 */
function setRows(table, header, rows) {
	while (table.lastChild && table.lastChild !== header)
		table.removeChild(table.lastChild);

	rows.forEach(function(row) { table.appendChild(row); });
}

/**
 * @param {*} e What was thrown.
 * @returns {string}
 */
function thrownText(e) {
	return (e != null && e.message != null) ? String(e.message) : String(e);
}

/**
 * @param {string} text
 * @returns {Element} A line that shows work in progress.
 */
function progress(text) {
	return E('p', {}, [ E('em', { 'class': 'spinning' }, [ text ]) ]);
}

/**
 * The frame of one interface card. The nodes are made one time and filled on
 * every refresh, so a refresh does not move the page under the reader.
 *
 * @param {string} name Name of the interface.
 * @returns {Card}
 */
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
		notes: E('div', { 'class': 'cbi-value-description' })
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
 * Fills one card from the newest document of its interface.
 *
 * The table is absent for a document with no links array: an interface that
 * the dial gate keeps down was never set up, so nothing is known about its
 * servers, and the banner has said the whole of what is known.
 *
 * @param {Card} c
 * @param {HyInterface} st
 * @param {?ConnReply} conn The newest answer of connectivityd, or null.
 * @param {?string} url Address of the graphs tab.
 */
function updateCard(c, st, conn, url) {
	var all = Array.isArray(st.links) ? st.links : null,
	    links = (all === null) ? null : all.filter(function(l) { return L.isObject(l); }),
	    unread = (all === null || links.length == all.length)
	    	? []
	    	: [ _('%d of the %d entries of the link list of this interface are not link documents, so they could not be read and are not shown.').format(all.length - links.length, all.length) ];

	dom.content(c.device, (typeof st.device == 'string' && st.device != '') ? [ '— ' + st.device ] : []);
	dom.content(c.banner, [ banner(st, conn) ]);
	dom.content(c.meta, interfaceMeta(st));
	dom.content(c.totals, interfaceTotals(st));
	dom.content(c.link, graphLink(st, url));

	if (links === null || !links.length) {
		setRows(c.table, c.header, []);
		c.wrap.style.display = 'none';

		if (links === null)
			dom.content(c.empty, []);
		else if (unread.length)
			dom.content(c.empty, unread);
		else
			dom.content(c.empty, [ _('The router reports no server link for this interface.') ]);

		dom.content(c.notes, []);
		return;
	}

	c.wrap.style.display = '';
	dom.content(c.empty, unread);
	setRows(c.table, c.header, links.map(function(l) { return linkRow(st, l); }));
	dom.content(c.notes, footnotes(st));
}

/**
 * Brings the cards up to date with the last good status answer.
 *
 * @param {Page} page
 */
function drawCards(page) {
	var map = page.last.map, names = Object.keys(map).sort(), key = names.join(' ');

	Object.keys(page.cards).forEach(function(n) {
		if (!map.hasOwnProperty(n))
			delete page.cards[n];
	});

	if (!names.length) {
		page.names = null;
		dom.content(page.holder, [ E('p', {}, [
			_('No Hysteria 2 interface is set up, waiting to dial or held by the dial gate. Bring one up from Network → Interfaces.')
		]) ]);
		return;
	}

	names.forEach(function(n) {
		if (!page.cards.hasOwnProperty(n))
			page.cards[n] = newCard(n);

		updateCard(page.cards[n], map[n], page.conn.current, page.url);
	});

	if (page.names !== key) {
		dom.content(page.holder, names.map(function(n) { return page.cards[n].node; }));
		page.names = key;
	}
}

/**
 * Draws the cards. When the draw throws while no card is on the page, the
 * holder gets a text that says so in place of the text it has. The throw goes
 * on to the caller in each case.
 *
 * @param {Page} page
 */
function drawCardsOrSay(page) {
	try {
		drawCards(page);
	}
	catch (e) {
		if (page.names === null)
			dom.content(page.holder, [ E('p', {}, [
				_('The router gave a link status and this page could not draw it: %s').format(thrownText(e))
			]) ]);

		throw e;
	}
}

/**
 * Shows one status answer: the cards for a good one, and for a failed one a
 * notice above the cards of the last good answer.
 *
 * @param {Page} page
 * @param {HyStatusReply} reply
 */
function paintStatus(page, reply) {
	if (reply.ok) {
		page.last = reply;
		dom.content(page.notice, []);
		drawCardsOrSay(page);
		return;
	}

	dom.content(page.notice, [ alertBox('warning', _('The link status could not be read'), [
		hy.staleText(reply.fault, page.last ? page.last.at : null)
	]) ]);

	if (page.last) {
		drawCardsOrSay(page);
		return;
	}

	page.names = null;
	dom.content(page.holder, [ E('p', {}, [ _('There is no link status to show, because the router has not given one.') ]) ]);
}

var CONN_COLUMNS = {
	uplink: _('Uplink'),
	device: _('Device'),
	state: _('State'),
	reason: _('Reason'),
	age: _('In this state for'),
	v4: _('IPv4'),
	v6: _('IPv6'),
	action: _('Re-check')
};

/**
 * The result of a re-check request, for the operator. Only a request that the
 * router refused ("absent" and "denied") is said not to have started: after
 * each other fault the daemon can have started the check.
 *
 * @param {ConnRecheckReply} reply
 * @param {?string} name Name of the uplink the request was for, null for every uplink.
 * @returns {Element}
 */
function recheckResult(reply, name) {
	var started = false;

	if (!reply.ok && (reply.fault.kind == 'absent' || reply.fault.kind == 'denied'))
		return alertBox('danger', _('The re-check did not start'), [ reply.fault.text ]);

	if (!reply.ok)
		return alertBox('danger', _('No usable answer to the re-check request'), [
			reply.fault.text,
			_('It is not known if a check started; the table shows "checking now" if it did.')
		]);

	if (!reply.results.length)
		return alertBox('warning', _('Re-check request answered at %s').format(hy.clock(reply.at)), [
			name == null
				? _('connectivityd has no uplink to check.')
				: _('connectivityd does not measure an uplink with the name %s now.').format(name)
		]);

	reply.results.forEach(function(r) {
		if (L.isObject(r) && r.ok === true)
			started = true;
	});

	return alertBox(started ? 'info' : 'warning',
		_('Re-check request answered at %s').format(hy.clock(reply.at)),
		reply.results.map(hy.recheckText).concat(started
			? [ _('The table shows the new state when the check has finished.') ]
			: [ _('No new check started.') ]));
}

/**
 * Starts a re-check. The controls are disabled and a progress line shows at
 * once; the result replaces the progress line.
 *
 * @param {ConnPanel} panel
 * @param {?string} name Name of one uplink, or null for every uplink.
 */
function startRecheck(panel, name) {
	function failed(e) {
		panel.busy = false;
		dom.content(panel.result, [ alertBox('danger', _('The re-check failed in the code of this page'), [ thrownText(e) ]) ]);

		try {
			drawConn(panel);
		}
		catch (e2) {
			panel.rows = {};
			panel.keys = null;
		}
	}

	if (panel.busy)
		return;

	try {
		panel.busy = true;
		panel.target = name;
		dom.content(panel.result, [ progress(name == null
			? _('Asking connectivityd to check every uplink again…')
			: _('Asking connectivityd to check %s again…').format(name)) ]);
		drawConn(panel);

		hy.recheck(name).then(function(reply) {
			panel.busy = false;
			dom.content(panel.result, [ recheckResult(reply, name) ]);
			drawConn(panel);
			return panel.refresh();
		}).catch(failed);
	}
	catch (e) {
		failed(e);
	}
}

/**
 * @param {ConnPanel} panel
 * @param {?string} name Name of the uplink, null for the rollup over every uplink.
 * @returns {ConnRow}
 */
function newConnRow(panel, name) {
	var r = {
		name: name,
		device: E('td', { 'class': 'td', 'data-title': CONN_COLUMNS.device }),
		state: E('td', { 'class': 'td', 'style': 'white-space:nowrap', 'data-title': CONN_COLUMNS.state }),
		reason: E('td', { 'class': 'td', 'data-title': CONN_COLUMNS.reason }),
		age: E('td', { 'class': 'td hy-num', 'data-title': CONN_COLUMNS.age }),
		v4: E('td', { 'class': 'td', 'data-title': CONN_COLUMNS.v4 }),
		v6: E('td', { 'class': 'td', 'data-title': CONN_COLUMNS.v6 }),
		action: E('td', { 'class': 'td', 'data-title': CONN_COLUMNS.action }),
		button: null,
		label: null
	};

	r.node = E('tr', { 'class': 'tr' }, [
		E('td', { 'class': 'td', 'data-title': CONN_COLUMNS.uplink },
			name == null ? [ E('strong', {}, [ _('All uplinks together') ]) ] : [ E('code', {}, [ name ]) ]),
		r.device, r.state, r.reason, r.age, r.v4, r.v6, r.action
	]);

	return r;
}

/**
 * Draws the re-check control of one row: a button, disabled while a request
 * runs, or a sentence for a login that may not start a re-check.
 *
 * @param {ConnPanel} panel
 * @param {ConnRow} r
 */
function drawAction(panel, r) {
	var label;

	if (panel.may === false) {
		if (r.button !== null || r.label === null) {
			r.button = null;
			r.label = _('not permitted for this login');
			dom.content(r.action, [ r.label ]);
		}
		return;
	}

	if (r.button === null) {
		r.button = E('button', {
			'class': 'btn cbi-button cbi-button-action',
			'click': function(ev) {
				ev.preventDefault();
				startRecheck(panel, r.name);
			}
		}, [ '' ]);
		r.label = null;
		dom.content(r.action, [ r.button ]);
	}

	label = (panel.busy && panel.target === r.name)
		? _('Checking…')
		: (r.name == null ? _('Check all again') : _('Check again'));

	r.button.disabled = panel.busy;

	if (r.label !== label) {
		r.label = label;
		dom.content(r.button, [ label ]);
	}
}

/**
 * @param {*} state State word from connectivityd.
 * @param {boolean} probing True while a check runs.
 * @returns {Array<Element|string>} Children for a state cell.
 */
function connStateCell(state, probing) {
	return [
		E('span', { 'class': 'hy-led hy-' + hy.connSeverity(state) }),
		' ', hy.connStateText(state),
		probing ? ' · ' + _('checking now') : ''
	];
}

function matrixLine(label, targetRow) {
	var methods = (L.isObject(targetRow) && L.isObject(targetRow.methods)) ? targetRow.methods : {},
	    kinds = [ [ 'http', 'HTTP' ], [ 'https', 'HTTPS' ], [ 'dns', 'DNS' ], [ 'ping', 'Ping' ], [ 'tcp', 'TCP' ] ],
	    nodes = [ E('strong', {}, [ label + ': ' ]) ],
	    i, cell, st, shown = 0;

	for (i = 0; i < kinds.length; i++) {
		cell = methods[kinds[i][0]];
		if (!L.isObject(cell))
			continue;
		st = cell.state;
		if (shown > 0)
			nodes.push(' · ');
		nodes.push(E('span', { 'class': 'hy-led hy-' + hy.connSeverity(st) }));
		nodes.push(' ' + kinds[i][1] + ' ' + hy.connStateText(st));
		shown++;
	}

	if (!shown)
		return null;

	return E('div', { 'style': 'font-size:0.9em;margin-top:2px' }, nodes);
}

/**
 * Fills the row of one uplink.
 *
 * @param {ConnPanel} panel
 * @param {ConnRow} r
 * @param {ConnUplink} u
 */
function updateUplinkRow(panel, r, u) {
	var families = L.isObject(u.families) ? u.families : {},
	    reason = [ hy.connReasonText(u.reason) ],
	    advice = hy.connAdvice(u.state);

	if (typeof u.detail == 'string' && u.detail != '')
		reason.push(' — ' + u.detail);

	if (typeof u.portal_host == 'string' && u.portal_host != '')
		reason.push(' · ' + _('portal host %s').format(u.portal_host));

	if (L.isObject(u.matrix)) {
		[ [ 'global', _('Global') ], [ 'chinamainland', _('China mainland') ] ].forEach(function(pair) {
			var line;
			if (L.isObject(u.matrix[pair[0]])) {
				line = matrixLine(pair[1], u.matrix[pair[0]]);
				if (line)
					reason.push(line);
			}
		});
	}

	if (advice) {
		reason.push(E('br'));
		reason.push(advice);
	}

	dom.content(r.device, [ (typeof u.device == 'string' && u.device != '') ? u.device : hy.NOT_KNOWN ]);
	dom.content(r.state, connStateCell(u.state, u.probing === true));
	dom.content(r.reason, reason);
	dom.content(r.age, [ hy.duration(u.age) ]);
	dom.content(r.v4, [ hy.connStateText(families['4']) ]);
	dom.content(r.v6, [ hy.connStateText(families['6']) ]);
	drawAction(panel, r);
}

/**
 * Fills the row of the rollup over every uplink.
 *
 * @param {ConnPanel} panel
 * @param {ConnRow} r
 * @param {ConnDocument} doc
 */
function updateRollupRow(panel, r, doc) {
	var advice = hy.connAdvice(doc.global),
	    reason = [ hy.connReasonText(doc.global_reason) ],
	    none = _('does not apply');

	if (advice) {
		reason.push(E('br'));
		reason.push(advice);
	}

	dom.content(r.device, [ none ]);
	dom.content(r.state, connStateCell(doc.global, false));
	dom.content(r.reason, reason);
	dom.content(r.age, [ none ]);
	dom.content(r.v4, [ none ]);
	dom.content(r.v6, [ none ]);
	drawAction(panel, r);
}

/**
 * Draws the connectivity section from the newest answer of the daemon.
 *
 * Five states with five texts: no answer yet, the daemon is not present, the
 * call failed with nothing to show, the call failed over the last good table,
 * and the table. A daemon that runs and has no uplink is said in words above
 * a table that then holds the rollup alone.
 *
 * @param {ConnPanel} panel
 */
function drawConn(panel) {
	var cur = panel.current, doc, names, keys, rows = [];

	if (cur === null)
		return;

	if (!cur.ok && cur.fault.kind == 'absent') {
		panel.last = null;
		panel.rows = {};
		panel.keys = null;
		setRows(panel.table, panel.header, []);
		panel.wrap.style.display = 'none';
		dom.content(panel.notice, [ alertBox('info', _('connectivityd is not present'), [
			cur.fault.text,
			_('The Hysteria 2 status on this page does not depend on it.')
		]) ]);
		return;
	}

	if (cur.ok) {
		panel.last = cur;
		dom.content(panel.notice, []);
	}
	else {
		dom.content(panel.notice, [ alertBox('warning', _('The uplink states could not be read'), [
			hy.staleText(cur.fault, panel.last ? panel.last.at : null)
		]) ]);
	}

	if (!panel.last) {
		panel.wrap.style.display = 'none';
		return;
	}

	doc = panel.last.doc;
	names = Object.keys(doc.uplinks).filter(function(n) { return L.isObject(doc.uplinks[n]); }).sort();
	keys = [ 'rollup' ].concat(names.map(function(n) { return 'uplink ' + n; }));

	Object.keys(panel.rows).forEach(function(k) {
		if (keys.indexOf(k) < 0)
			delete panel.rows[k];
	});

	if (!panel.rows.hasOwnProperty('rollup'))
		panel.rows.rollup = newConnRow(panel, null);

	updateRollupRow(panel, panel.rows.rollup, doc);
	rows.push(panel.rows.rollup.node);

	names.forEach(function(n) {
		var k = 'uplink ' + n;

		if (!panel.rows.hasOwnProperty(k))
			panel.rows[k] = newConnRow(panel, n);

		updateUplinkRow(panel, panel.rows[k], doc.uplinks[n]);
		rows.push(panel.rows[k].node);
	});

	if (cur.ok && !names.length)
		dom.content(panel.notice, [ E('p', {}, [ _('connectivityd runs and reports no uplink.') ]) ]);

	if (panel.keys !== keys.join('\n')) {
		setRows(panel.table, panel.header, rows);
		panel.keys = keys.join('\n');
	}

	panel.wrap.style.display = '';
}

/**
 * Draws the connectivity section. When the draw throws while the table holds
 * no row, the section gets a text that says so in place of the text it has.
 * The throw goes on to the caller in each case.
 *
 * @param {ConnPanel} panel
 */
function drawConnOrSay(panel) {
	try {
		drawConn(panel);
	}
	catch (e) {
		if (panel.keys === null) {
			panel.rows = {};
			panel.wrap.style.display = 'none';
			dom.content(panel.notice, [ alertBox('danger', _('The uplink states could not be drawn'), [
				_('connectivityd gave an answer and this page could not draw it: %s').format(thrownText(e))
			]) ]);
		}

		throw e;
	}
}

/**
 * The frame of the connectivity section, in the state "no answer yet".
 *
 * @returns {ConnPanel}
 */
function newConnPanel() {
	var numeric = {}, p;

	numeric[CONN_COLUMNS.age] = true;

	p = {
		notice: E('div', {}, [ progress(_('Loading the uplink states…')) ]),
		result: E('div'),
		header: headingRow([
			CONN_COLUMNS.uplink, CONN_COLUMNS.device, CONN_COLUMNS.state, CONN_COLUMNS.reason,
			CONN_COLUMNS.age, CONN_COLUMNS.v4, CONN_COLUMNS.v6, CONN_COLUMNS.action
		], numeric),
		rows: {},
		keys: null,
		last: null,
		current: null,
		may: null,
		busy: false,
		target: null,
		refresh: function() { return Promise.resolve(); }
	};

	p.table = E('table', { 'class': 'table' }, [ p.header ]);
	p.wrap = E('div', { 'style': 'overflow-x:auto;display:none' }, [ p.table ]);
	p.node = E('div', { 'class': 'cbi-section' }, [
		E('h3', {}, [ _('Uplink connectivity') ]),
		E('div', { 'class': 'cbi-section-descr' }, [
			_('What connectivityd measured for each WAN of this router. A Hysteria 2 interface with the dial gate on dials when the uplink it follows reads "Internet confirmed", and also when connectivityd reports that it cannot measure that uplink. "Check again" asks the daemon for a new measurement now.')
		]),
		p.notice, p.wrap, p.result
	]);

	return p;
}

return view.extend({
	/**
	 * Loads the menu tree, which is the one thing this page waits for before it
	 * draws; LuCI has it already from the draw of its own navigation. The tree
	 * tells if this session can open the graphs tab (realtimeUrl), so that the
	 * page prints no link that the router refuses. A menu that cannot be read
	 * (resolveDefault) or that does not come in MENU_LIMIT_MS costs the link and
	 * nothing else: the content of this page does not depend on the menu, and a
	 * status page must not fail as a whole because one hyperlink is absent.
	 *
	 * @returns {Promise<?Object>} The menu tree, or null when it could not be read in time.
	 */
	load: function() {
		return Promise.race([
			L.resolveDefault(ui.menu.load(), null),
			new Promise(function(resolve) {
				setTimeout(function() { resolve(null); }, MENU_LIMIT_MS);
			})
		]);
	},

	/**
	 * Builds the frame of the page in the state "loading", starts the first
	 * status call at once and registers the poll. The status is not part of
	 * load(): a router that does not answer must give a page that says so, and
	 * not a view that never appears.
	 *
	 * The address of the graphs tab is resolved one time, because it cannot
	 * change without a new session.
	 *
	 * The page has a poll of its own and does not use the shared poll of the
	 * module: the page draws the answer, so the call and the redraw are in the
	 * same tick, and each tick makes one status call. The interval is three
	 * seconds, which is the interval at which the clients write their counter
	 * files and the interval of the realtime graphs of LuCI. A shorter interval
	 * draws the same samples again; the history window belongs to the router
	 * and does not depend on this interval.
	 *
	 * @param {?Object} menu The menu tree, null when it could not be read.
	 * @returns {Element}
	 */
	render: function(menu) {
		var page = {
			fault: E('div'),
			notice: E('div'),
			holder: E('div', {}, [ progress(_('Loading the link status…')) ]),
			cards: {},
			names: null,
			last: null,
			url: realtimeUrl(menu),
			conn: newConnPanel()
		}, running = null, tick;

		function report(text) {
			dom.content(page.fault, text ? [ alertBox('danger', _('This page has a fault'), [ text ]) ] : []);
		}

		tick = hy.guarded(function() {
			return Promise.all([ hy.fetch(), hy.connectivity() ]).then(function(answers) {
				var thrown = [];

				page.conn.current = answers[1];

				try {
					drawConnOrSay(page.conn);
				}
				catch (e) {
					thrown.push(e);
				}

				paintStatus(page, answers[0]);

				if (thrown.length)
					throw thrown[0];
			});
		}, report);

		function refresh() {
			if (running === null)
				running = tick().then(function() { running = null; });

			return running;
		}

		page.conn.refresh = refresh;

		hy.guarded(function() {
			return hy.mayRecheck().then(function(may) {
				page.conn.may = may;
				drawConnOrSay(page.conn);
			});
		}, function(text) {
			if (text)
				report(text);
		})();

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
			E('h2', {}, _('Hysteria 2 Links')),
			E('div', { 'class': 'cbi-map-descr' },
				[ _('Which servers each Hysteria 2 interface is connected to, how much of the interface\'s traffic each one is carrying, and what an interface that is not up waits for. Asks the router again every 3 seconds.') ]),
			page.fault,
			page.notice,
			page.holder,
			page.conn.node
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
