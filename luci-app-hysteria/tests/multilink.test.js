'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const harness = require('./harness.js');

const dom = harness.dom;
const NOW = Date.UTC(2026, 0, 1, 12, 0, 0);

/**
 * @typedef {Object} OpenPage
 * @property {Object} s The stage.
 * @property {Object} hy The shared module.
 * @property {Object<string, *>} answers What each call resolves to, by "object.method"; a case changes an entry between two polls.
 * @property {Object} root The element that render gave.
 * @property {Object} fault Holder of the text for a failure in the page's own code.
 * @property {Object} notice Holder of the text for a failed status call.
 * @property {Object} holder Holder of the cards.
 * @property {Object} conn The connectivity section.
 * @property {Object} connNotice Holder of the state text of the connectivity section.
 * @property {Object} connWrap Holder of the table of uplinks.
 * @property {Object} connResult Holder of the result of the last re-check.
 */

/**
 * @returns {Promise<void>} Resolves when the promise jobs that are ready now have run.
 */
function settle() {
	return new Promise(function(resolve) { setImmediate(resolve); }).then(function() {
		return new Promise(function(resolve) { setImmediate(resolve); });
	});
}

/**
 * @returns {Promise<*>} A promise that never settles: a call with no answer.
 */
function noAnswer() {
	return new Promise(function() {});
}

/**
 * @param {Object<string, *>} [over] Entries that replace the answers of a router with no interface and no uplink.
 * @returns {Object<string, *>} What each call resolves to, by "object.method". A function is called with the call; an Error is thrown.
 */
function answersFor(over) {
	return Object.assign({
		'hysteria.status': { interfaces: [] },
		'connectivity.status': { schema: 2, global: 'unknown', global_reason: 'no_uplink', uplinks: {} },
		'connectivity.recheck': { schema: 2, results: [] },
		'session.access': { access: true }
	}, over);
}

/**
 * Loads the status page on a fresh stage and renders it.
 *
 * @param {Object<string, *>} answers From answersFor.
 * @returns {OpenPage}
 */
function open(answers) {
	const s = harness.stage();
	const hy = harness.loadShared(s);
	let root, conn;

	s.answer = function(call) {
		const key = call.object + '.' + call.method;
		const a = answers[key];

		if (!Object.prototype.hasOwnProperty.call(answers, key))
			throw new Error('the case has no answer for ' + key);

		if (a instanceof Error)
			throw a;

		return (typeof a == 'function') ? a(call) : a;
	};

	root = harness.loadMultilink(s, hy).render(null);
	conn = root.childNodes[6];

	return {
		s: s,
		hy: hy,
		answers: answers,
		root: root,
		fault: root.childNodes[3],
		notice: root.childNodes[4],
		holder: root.childNodes[5],
		conn: conn,
		connNotice: conn.childNodes[2],
		connWrap: conn.childNodes[3],
		connResult: conn.childNodes[4]
	};
}

/**
 * @param {Object} node
 * @returns {string} The text a reader sees under the node.
 */
function text(node) {
	return dom.visibleText(node);
}

/**
 * @param {Object} table
 * @returns {string[][]} The text of each cell of each row under the heading row.
 */
function bodyRows(table) {
	return dom.byTag(table, 'tr').slice(1).map(function(tr) {
		return dom.byTag(tr, 'td').map(function(td) { return text(td).trim(); });
	});
}

/**
 * @param {OpenPage} p
 * @returns {Object[]} The re-check buttons, in the order of the rows.
 */
function buttons(p) {
	return dom.byTag(p.conn, 'button');
}

/**
 * @param {Object<string, *>} [over] Fields that replace those of the document.
 * @returns {Object} The status document of a bundle of three servers with two in the bundle.
 */
function bundle(over) {
	return Object.assign({
		interface: 'hy', up: true, state: 'up', device: 'hy-hy',
		multilink: true, bundle_state: 'formed', bundle: 'hysteria-hy', endpoint: 'local:0011',
		mtu: 1384, link_mru: 1390, device_mtu: 1384, ipv6: 'ok', route_pin: true,
		rx_bytes: 1234567, tx_bytes: 2000, rx_packets: 10, tx_packets: 20,
		links_configured: 3, links_up: 2, servers_ignored: 0,
		links: [
			{
				slot: 1, server: '192.0.2.1:443', role: 'holder', state: 'carrying', 'for': 125,
				rx_bytes: 1500, tx_bytes: 0, pin: { dst: '192.0.2.1', via: '198.51.100.1', dev: 'eth0' }
			},
			{ slot: 2, server: '192.0.2.2:443', role: 'member', state: 'carrying', 'for': 60 },
			{ slot: 3, server: '192.0.2.3:443', state: 'retrying', last_error: { code: 'LINK_DOWN', ago: 3 } }
		]
	}, over);
}

/**
 * @param {Object<string, *>} [over] Fields that replace those of the document.
 * @returns {Object} The status document of a single-server interface that is up.
 */
function single(over) {
	return Object.assign({
		interface: 'solo', up: true, state: 'up', device: 'hy-solo',
		multilink: false, bundle_state: 'off', mtu: 1390, link_mru: 1390, device_mtu: 1390, ipv6: 'ok',
		links_configured: 1, links_up: 1, servers_ignored: 0,
		links: [ { slot: 1, server: '192.0.2.9:443', state: 'connected', 'for': 5 } ]
	}, over);
}

/**
 * @returns {Object} A reply of connectivityd with the uplinks wan and wwan.
 */
function twoUplinks() {
	return {
		schema: 2, global: 'full', global_reason: 'ok',
		uplinks: {
			wwan: { name: 'wwan', device: 'wlan0', state: 'portal', reason: 'portal_redirect', portal_host: 'portal.example.net', age: 12, probing: false, families: { '4': 'portal' } },
			wan: { name: 'wan', device: 'eth0', state: 'full', reason: 'ok', age: 0, probing: true, families: { '4': 'full', '6': 'none' } }
		}
	};
}

const STATUS_FAULTS = [
	{ kind: 'absent', answer: 4, says: /has no "hysteria" status service/ },
	{ kind: 'denied', answer: 6, says: /no permission to call the "hysteria" service/ },
	{ kind: 'timeout', answer: 7, says: /did not answer the router in time/ },
	{ kind: 'offline', answer: new Error('XHR request aborted by browser'), says: /did not get through/ },
	{ kind: 'malformed', answer: {}, says: /without a list of interfaces/ },
	{ kind: 'failed', answer: 9, says: /ubus code 9/ }
];

test('first load shows that it loads, and a router with no answer ends in a time-out state', async function(t) {
	let p;

	t.mock.timers.enable({ apis: [ 'setTimeout' ] });

	p = open(answersFor({
		'hysteria.status': noAnswer,
		'connectivity.status': noAnswer,
		'session.access': noAnswer
	}));

	assert.match(text(p.holder), /Loading the link status/);
	assert.match(text(p.connNotice), /Loading the uplink states/);
	assert.equal(dom.shown(p.connWrap), false);
	assert.equal(text(p.fault), '');
	assert.equal(text(p.notice), '');
	assert.doesNotMatch(text(p.root), /No Hysteria 2 interface is set up|reports no uplink|could not be read/);
	assert.equal(p.s.polled.length, 1);

	t.mock.timers.tick(10000);
	await settle();

	assert.match(text(p.notice), /The link status could not be read/);
	assert.match(text(p.notice), /No answer from the "hysteria" service after 10 seconds/);
	assert.match(text(p.notice), /No answer has been received yet/);
	assert.match(text(p.holder), /There is no link status to show/);
	assert.doesNotMatch(text(p.root), /Loading the link status|Loading the uplink states/);
	assert.doesNotMatch(text(p.root), /No Hysteria 2 interface is set up|reports no uplink/);
	assert.match(text(p.connNotice), /The uplink states could not be read/);
	assert.match(text(p.connNotice), /No answer from the "connectivity" service after 10 seconds/);
	assert.equal(text(p.fault), '');

	assert.equal(p.s.calls.length, 3);
	await p.s.polled[0]();

	assert.equal(p.s.calls.length, 3);
	assert.match(text(p.notice), /earlier request to the "hysteria" service has no answer yet/);
	assert.match(text(p.connNotice), /earlier request to the "connectivity" service has no answer yet/);
});

test('data shows the cards, with each value of the router as text and a value that is not known as not known', async function() {
	const hostile = '<img src=x onerror=alert(1)>';
	const doc = bundle({ device: '<b>dev</b>' });
	const conn = twoUplinks();
	let p, rows, connRows;

	doc.links[2].server = hostile;
	conn.uplinks.wan.detail = '<i>detail</i>';

	p = open(answersFor({ 'hysteria.status': { interfaces: [ doc ] }, 'connectivity.status': conn }));
	await settle();

	assert.equal(text(p.fault), '');
	assert.equal(text(p.notice), '');
	assert.match(text(p.holder), /Bundle formed — 2 of 3 servers carrying/);
	assert.match(text(p.holder), /1\.23 MB \(10 Pkts\.\)/);
	assert.doesNotMatch(text(p.root), /Loading/);

	rows = bodyRows(dom.byTag(p.holder, 'table')[0]);

	assert.equal(rows.length, 3);
	assert.deepEqual(rows[0], [
		'1', '192.0.2.1:443', 'holder', 'In bundle', '2m 5s', '1.50 KB', '0 B',
		'192.0.2.1 via 198.51.100.1 on eth0', 'none'
	]);
	assert.equal(rows[1][5], p.hy.NOT_KNOWN);
	assert.equal(rows[1][6], p.hy.NOT_KNOWN);
	assert.equal(rows[1][7], 'pin missing');
	assert.equal(rows[2][1], hostile);
	assert.equal(rows[2][2], p.hy.NOT_KNOWN);
	assert.equal(rows[2][4], p.hy.NOT_KNOWN);
	assert.equal(rows[2][7], 'no pin while not connected');
	assert.match(rows[2][8], /connection to the Hysteria 2 server was lost · 3s ago/);
	assert.match(text(p.holder), /Slot 2: Route pinning is on for this interface/);
	assert.ok(text(p.holder).indexOf('— <b>dev</b>') > -1);

	connRows = bodyRows(dom.byTag(p.conn, 'table')[0]);

	assert.equal(connRows.length, 3);
	assert.equal(connRows[0][0], 'All uplinks together');
	assert.equal(connRows[1][0], 'wan');
	assert.equal(connRows[1][2], 'Internet confirmed · checking now');
	assert.ok(connRows[1][3].indexOf('<i>detail</i>') > -1);
	assert.equal(connRows[1][4], '0s');
	assert.equal(connRows[1][6], 'No route to probe');
	assert.equal(connRows[2][0], 'wwan');
	assert.equal(connRows[2][2], 'Captive portal');
	assert.match(connRows[2][3], /portal host portal\.example\.net/);
	assert.equal(connRows[2][6], p.hy.NOT_KNOWN);
	assert.equal(dom.shown(p.connWrap), true);

	assert.deepEqual(dom.withMarkup(p.root).map(function(n) { return n.markup; }), [ 'Hysteria 2 Links' ]);
});

test('the role and the route pin of a link have a text for each case', async function() {
	const p = open(answersFor({ 'hysteria.status': { interfaces: [
		single({ interface: 'a', route_pin: false }),
		single({ interface: 'b', route_pin: true }),
		single({ interface: 'c' }),
		bundle({ interface: 'd' })
	] } }));
	let tables, rows;

	await settle();

	tables = dom.byTag(p.holder, 'table');
	rows = tables.map(function(table) { return bodyRows(table)[0]; });

	assert.equal(tables.length, 4);
	assert.equal(rows[0][2], 'does not apply');
	assert.equal(rows[0][7], 'pinning is off');
	assert.equal(rows[1][7], 'pin missing');
	assert.equal(rows[2][7], 'no pin on record');
	assert.equal(rows[3][2], 'holder');
	assert.equal(bodyRows(tables[3])[2][2], p.hy.NOT_KNOWN);
});

test('a router with no interface and a daemon with no uplink each show their empty text', async function() {
	const p = open(answersFor());

	await settle();

	assert.match(text(p.holder), /No Hysteria 2 interface is set up, waiting to dial or held by the dial gate/);
	assert.equal(text(p.notice), '');
	assert.equal(text(p.fault), '');
	assert.match(text(p.connNotice), /connectivityd runs and reports no uplink/);
	assert.equal(bodyRows(dom.byTag(p.conn, 'table')[0]).length, 1);
	assert.doesNotMatch(text(p.root), /could not be read|Loading|not present/);
	assert.match(text(p.conn), /and also when connectivityd reports that it cannot measure that uplink/);
});

test('each fault kind of the status call shows its own text and never the empty text', async function() {
	let i;

	for (i = 0; i < STATUS_FAULTS.length; i++) {
		const fault = STATUS_FAULTS[i];
		const p = open(answersFor({ 'hysteria.status': fault.answer }));

		await settle();

		assert.match(text(p.notice), /The link status could not be read/, fault.kind);
		assert.match(text(p.notice), fault.says, fault.kind);
		assert.match(text(p.notice), /No answer has been received yet/, fault.kind);
		assert.match(text(p.holder), /There is no link status to show, because the router has not given one/, fault.kind);
		assert.doesNotMatch(text(p.root), /No Hysteria 2 interface is set up|Loading the link status/, fault.kind);
		assert.match(text(p.connNotice), /connectivityd runs and reports no uplink/, fault.kind);
		assert.equal(text(p.fault), '', fault.kind);
	}
});

test('each fault kind of the connectivity call shows its own text and never the empty text', async function() {
	const says = {
		denied: /no permission to call the "connectivity" service/,
		timeout: /did not answer the router in time/,
		offline: /did not get through/,
		malformed: /format this page does not know/,
		failed: /ubus code 9/
	};
	let i, p;

	for (i = 0; i < STATUS_FAULTS.length; i++) {
		const fault = STATUS_FAULTS[i];

		if (fault.kind == 'absent')
			continue;

		p = open(answersFor({ 'hysteria.status': { interfaces: [ single() ] }, 'connectivity.status': fault.answer }));
		await settle();

		assert.match(text(p.connNotice), /The uplink states could not be read/, fault.kind);
		assert.match(text(p.connNotice), says[fault.kind], fault.kind);
		assert.match(text(p.connNotice), /No answer has been received yet/, fault.kind);
		assert.equal(dom.shown(p.connWrap), false, fault.kind);
		assert.doesNotMatch(text(p.conn), /reports no uplink|Loading the uplink states|not present/, fault.kind);
		assert.match(text(p.holder), /Single server/, fault.kind);
		assert.equal(text(p.notice), '', fault.kind);
	}

	p = open(answersFor({ 'hysteria.status': { interfaces: [ single() ] }, 'connectivity.status': 4 }));
	await settle();

	assert.match(text(p.connNotice), /connectivityd is not present/);
	assert.match(text(p.connNotice), /does not depend on it/);
	assert.equal(dom.shown(p.connWrap), false);
	assert.doesNotMatch(text(p.conn), /reports no uplink|could not be read|Loading/);
	assert.match(text(p.holder), /Single server/);
});

test('a failed poll after a good one keeps the data, names the time of the last good answer and recovers by itself', async function(t) {
	let p, i;

	t.mock.timers.enable({ apis: [ 'Date' ], now: NOW });

	p = open(answersFor({ 'hysteria.status': { interfaces: [ bundle() ] }, 'connectivity.status': twoUplinks() }));
	await settle();

	for (i = 0; i < STATUS_FAULTS.length; i++) {
		p.answers['hysteria.status'] = STATUS_FAULTS[i].answer;
		p.answers['connectivity.status'] = (STATUS_FAULTS[i].kind == 'absent') ? 7 : STATUS_FAULTS[i].answer;
		await p.s.polled[0]();

		assert.match(text(p.notice), /The link status could not be read/, STATUS_FAULTS[i].kind);
		assert.match(text(p.notice), STATUS_FAULTS[i].says, STATUS_FAULTS[i].kind);
		assert.match(text(p.notice), /last good answer, received at/, STATUS_FAULTS[i].kind);
		assert.ok(text(p.notice).indexOf(p.hy.clock(NOW)) > -1, STATUS_FAULTS[i].kind);
		assert.match(text(p.holder), /192\.0\.2\.1:443/, STATUS_FAULTS[i].kind);
		assert.equal(bodyRows(dom.byTag(p.holder, 'table')[0]).length, 3, STATUS_FAULTS[i].kind);

		assert.match(text(p.connNotice), /The uplink states could not be read/, STATUS_FAULTS[i].kind);
		assert.match(text(p.connNotice), /last good answer, received at/, STATUS_FAULTS[i].kind);
		assert.ok(text(p.connNotice).indexOf(p.hy.clock(NOW)) > -1, STATUS_FAULTS[i].kind);
		assert.equal(bodyRows(dom.byTag(p.conn, 'table')[0]).length, 3, STATUS_FAULTS[i].kind);
		assert.equal(dom.shown(p.connWrap), true, STATUS_FAULTS[i].kind);
	}

	assert.equal(p.s.polled.length, 1);

	p.answers['hysteria.status'] = { interfaces: [ bundle() ] };
	p.answers['connectivity.status'] = twoUplinks();
	await p.s.polled[0]();

	assert.equal(text(p.notice), '');
	assert.equal(text(p.connNotice), '');
	assert.equal(text(p.fault), '');
});

test('an interface that the dial gate keeps down has a banner and no table', async function() {
	const p = open(answersFor({
		'hysteria.status': { interfaces: [
			{ interface: 'a', up: false, state: 'waiting', gate: { held: false, follows: 'uplink', uplink: 'wwan', verdict: 'portal', 'for': 30 } },
			{ interface: 'b', up: false, state: 'held', gate: { held: true, follows: 'any', 'for': 125 } },
			{ interface: 'c', up: false, state: 'down', links: [] },
			{ interface: 'd' }
		] },
		'connectivity.status': twoUplinks()
	}));
	let tables;

	await settle();

	tables = dom.byTag(p.holder, 'table');

	assert.equal(tables.length, 4);
	tables.forEach(function(table) { assert.equal(dom.shown(table), false); });

	assert.match(text(p.holder), /Waiting to dial — uplink wwan is not confirmed working/);
	assert.match(text(p.holder), /Last verdict read: Captive portal\./);
	assert.match(text(p.holder), /Waiting for 30s\./);
	assert.match(text(p.holder), /connectivityd reports for wwan: Captive portal \(the probe was redirected\)\./);
	assert.match(text(p.holder), /Held down by the dial gate — any uplink is not confirmed working/);
	assert.match(text(p.holder), /Held for 2m 5s\./);
	assert.match(text(p.holder), /connectivityd reports for all uplinks together: Internet confirmed/);
	assert.match(text(p.holder), /Interface is down/);
	assert.match(text(p.holder), /State not known/);
	assert.equal((text(p.holder).match(/The router reports no server link for this interface/g) || []).length, 1);
});

test('link entries that are not link documents are said to be unreadable and are not shown as no link', async function() {
	const p = open(answersFor({ 'hysteria.status': { interfaces: [
		single({ interface: 'a', links: [ null, 'text' ] }),
		single({ interface: 'b', links: [ null, { slot: 1, server: '192.0.2.9:443', state: 'connected' } ] })
	] } }));
	let tables;

	await settle();

	tables = dom.byTag(p.holder, 'table');

	assert.equal(text(p.fault), '');
	assert.equal(dom.shown(tables[0]), false);
	assert.match(text(p.holder), /2 of the 2 entries of the link list of this interface are not link documents/);
	assert.match(text(p.holder), /1 of the 2 entries of the link list of this interface are not link documents/);
	assert.doesNotMatch(text(p.holder), /reports no server link/);
	assert.equal(dom.shown(tables[1]), true);
	assert.equal(bodyRows(tables[1]).length, 1);
});

test('a draw that throws on the first answer replaces the loading text, and the other section is still drawn', async function() {
	const broken = { interface: 'hy', up: true, state: 'up', links: [] };
	const brokenConn = twoUplinks();
	let p;

	Object.defineProperty(broken, 'device', { enumerable: true, get: function() { throw new Error('boom in a card'); } });
	Object.defineProperty(brokenConn.uplinks.wan, 'device', { enumerable: true, get: function() { throw new Error('boom in a row'); } });

	p = open(answersFor({ 'hysteria.status': { interfaces: [ broken ] }, 'connectivity.status': twoUplinks() }));
	await settle();

	assert.match(text(p.fault), /This page has a fault/);
	assert.match(text(p.fault), /boom in a card/);
	assert.match(text(p.holder), /this page could not draw it: boom in a card/);
	assert.doesNotMatch(text(p.root), /Loading the link status|Loading the uplink states/);
	assert.equal(bodyRows(dom.byTag(p.conn, 'table')[0]).length, 3);

	p = open(answersFor({ 'hysteria.status': { interfaces: [ single() ] }, 'connectivity.status': brokenConn }));
	await settle();

	assert.match(text(p.fault), /This page has a fault/);
	assert.match(text(p.fault), /boom in a row/);
	assert.match(text(p.connNotice), /The uplink states could not be drawn/);
	assert.match(text(p.connNotice), /boom in a row/);
	assert.equal(dom.shown(p.connWrap), false);
	assert.doesNotMatch(text(p.root), /Loading the link status|Loading the uplink states/);
	assert.match(text(p.holder), /Single server/);
	assert.equal(bodyRows(dom.byTag(p.holder, 'table')[0]).length, 1);
});

test('the re-check control is disabled at once, shows progress, shows the result and is enabled again', async function() {
	const releases = [];
	const p = open(answersFor({
		'connectivity.status': twoUplinks(),
		'connectivity.recheck': function() {
			return new Promise(function(resolve) { releases.push(resolve); });
		}
	}));
	let b, polls, rechecks;

	await settle();

	b = buttons(p);

	assert.equal(b.length, 3);
	assert.deepEqual(b.map(function(n) { return text(n); }), [ 'Check all again', 'Check again', 'Check again' ]);
	b.forEach(function(n) { assert.equal(n.disabled, false); });
	assert.equal(text(p.connResult), '');

	polls = p.s.calls.filter(function(c) { return c.method == 'status'; }).length;

	assert.equal(b[1].click(), true);

	b.forEach(function(n) { assert.equal(n.disabled, true); });
	assert.deepEqual(buttons(p).map(function(n) { return text(n); }), [ 'Check all again', 'Checking…', 'Check again' ]);
	assert.match(text(p.connResult), /Asking connectivityd to check wan again/);
	assert.equal(dom.findAll(p.connResult, function(n) { return n.className == 'spinning'; }).length, 1);

	rechecks = p.s.calls.filter(function(c) { return c.method == 'recheck'; });

	assert.equal(rechecks.length, 1);
	assert.deepEqual(rechecks[0].params, { uplink: 'wan' });

	assert.equal(b[0].click(), false);
	assert.equal(b[1].click(), false);
	assert.equal(p.s.calls.filter(function(c) { return c.method == 'recheck'; }).length, 1);

	releases[0]({ schema: 2, results: [ { uplink: 'wan', ok: true, reason: 'started' } ] });
	await settle();

	buttons(p).forEach(function(n) { assert.equal(n.disabled, false); });
	assert.deepEqual(buttons(p).map(function(n) { return text(n); }), [ 'Check all again', 'Check again', 'Check again' ]);
	assert.match(text(p.connResult), /Re-check request answered at/);
	assert.match(text(p.connResult), /wan: a new check has started/);
	assert.match(text(p.connResult), /The table shows the new state when the check has finished/);
	assert.doesNotMatch(text(p.connResult), /Asking connectivityd/);
	assert.ok(p.s.calls.filter(function(c) { return c.method == 'status'; }).length > polls);

	assert.equal(buttons(p)[0].click(), true);
	assert.deepEqual(buttons(p).map(function(n) { return text(n); }), [ 'Checking…', 'Check again', 'Check again' ]);
	assert.match(text(p.connResult), /Asking connectivityd to check every uplink again/);
	assert.deepEqual(p.s.calls.filter(function(c) { return c.method == 'recheck'; })[1].params, {});

	releases[1]({ schema: 2, results: [] });
	await settle();

	buttons(p).forEach(function(n) { assert.equal(n.disabled, false); });
	assert.match(text(p.connResult), /connectivityd has no uplink to check/);
});

test('each answer to a re-check request has its own result text, and the control is enabled again after each', async function() {
	const offline = new Error('XHR request aborted by browser');
	const cases = [
		{ answer: { schema: 2, results: [ { uplink: 'wan', ok: false, reason: 'running' } ] }, says: [ /wan: a check is running now/, /No new check started/ ] },
		{ answer: { schema: 2, results: [ { uplink: 'wan', ok: false, reason: 'rate_limited', retry_after: 6 } ] }, says: [ /try again in 6 seconds/, /No new check started/ ] },
		{ answer: { schema: 2, results: [ { uplink: 'wan', ok: false, reason: 'rate_limited' } ] }, says: [ /the time to wait is not known/ ] },
		{ answer: { schema: 2, results: [ { uplink: 'wan', ok: false, reason: 'no_route' } ] }, says: [ /the uplink is down or has no default route/ ] },
		{ answer: { schema: 2, results: [ { uplink: 'wan', ok: false, reason: 'not_started' } ] }, says: [ /no usable probe is configured/ ] },
		{ answer: { schema: 2, results: [] }, says: [ /connectivityd does not measure an uplink with the name wan now/ ], not: /has no uplink to check/ },
		{ answer: 4, says: [ /The re-check did not start/, /connectivityd\) does not answer on this router/ ], not: /It is not known if a check started/ },
		{ answer: 6, says: [ /The re-check did not start/, /no permission to call the "connectivity" service/ ], not: /It is not known if a check started/ },
		{ answer: 7, says: [ /No usable answer to the re-check request/, /did not answer the router in time/, /It is not known if a check started/ ], not: /did not start/ },
		{ answer: offline, says: [ /No usable answer to the re-check request/, /did not get through/, /It is not known if a check started/ ], not: /did not start/ },
		{ answer: { schema: 1 }, says: [ /No usable answer to the re-check request/, /without a list of results/, /It is not known if a check started/ ], not: /did not start/ },
		{ answer: 9, says: [ /No usable answer to the re-check request/, /ubus code 9/, /It is not known if a check started/ ], not: /did not start/ }
	];
	let i;

	for (i = 0; i < cases.length; i++) {
		const c = cases[i];
		const p = open(answersFor({ 'connectivity.status': twoUplinks(), 'connectivity.recheck': c.answer }));

		await settle();
		assert.equal(buttons(p)[1].click(), true, 'case ' + i);
		buttons(p).forEach(function(n) { assert.equal(n.disabled, true, 'case ' + i); });
		await settle();

		c.says.forEach(function(pattern) { assert.match(text(p.connResult), pattern, 'case ' + i); });

		if (c.not)
			assert.doesNotMatch(text(p.connResult), c.not, 'case ' + i);

		assert.doesNotMatch(text(p.connResult), /Asking connectivityd/, 'case ' + i);
		buttons(p).forEach(function(n) { assert.equal(n.disabled, false, 'case ' + i); });
		assert.equal(text(p.fault), '', 'case ' + i);
	}
});

test('a re-check request with no answer ends in a time-out result and an enabled control', async function(t) {
	let p;

	t.mock.timers.enable({ apis: [ 'setTimeout' ] });

	p = open(answersFor({ 'connectivity.status': twoUplinks(), 'connectivity.recheck': noAnswer }));
	await settle();

	assert.equal(buttons(p)[2].click(), true);
	buttons(p).forEach(function(n) { assert.equal(n.disabled, true); });
	assert.match(text(p.connResult), /Asking connectivityd to check wwan again/);

	t.mock.timers.tick(10000);
	await settle();

	assert.match(text(p.connResult), /No usable answer to the re-check request/);
	assert.match(text(p.connResult), /No answer from the "connectivity" service after 10 seconds/);
	assert.match(text(p.connResult), /It is not known if a check started/);
	buttons(p).forEach(function(n) { assert.equal(n.disabled, false); });
});

test('an exception in the re-check code shows the failure and enables the control again', async function() {
	const poisoned = { uplink: 'wan', reason: 'started' };
	let p;

	Object.defineProperty(poisoned, 'ok', { enumerable: true, get: function() { throw new Error('boom in the result'); } });

	p = open(answersFor({ 'connectivity.status': twoUplinks(), 'connectivity.recheck': { schema: 2, results: [ poisoned ] } }));
	await settle();

	assert.equal(buttons(p)[1].click(), true);
	await settle();

	assert.match(text(p.connResult), /The re-check failed in the code of this page/);
	assert.match(text(p.connResult), /boom in the result/);
	assert.doesNotMatch(text(p.connResult), /Asking connectivityd/);
	buttons(p).forEach(function(n) { assert.equal(n.disabled, false); });

	p = open(answersFor({ 'connectivity.status': twoUplinks() }));
	await settle();

	p.hy.recheck = function() { throw new Error('boom at the start'); };

	assert.equal(buttons(p)[1].click(), true);

	assert.match(text(p.connResult), /The re-check failed in the code of this page/);
	assert.match(text(p.connResult), /boom at the start/);
	assert.doesNotMatch(text(p.connResult), /Asking connectivityd/);
	buttons(p).forEach(function(n) { assert.equal(n.disabled, false); });
	assert.deepEqual(buttons(p).map(function(n) { return text(n); }), [ 'Check all again', 'Check again', 'Check again' ]);
});

test('a login that may not start a re-check gets a sentence in place of the control', async function() {
	let p = open(answersFor({ 'connectivity.status': twoUplinks(), 'session.access': { access: false } }));

	await settle();

	assert.equal(buttons(p).length, 0);
	assert.equal((text(p.conn).match(/not permitted for this login/g) || []).length, 3);

	p = open(answersFor({ 'connectivity.status': twoUplinks(), 'session.access': 6 }));
	await settle();

	assert.equal(buttons(p).length, 3);
	assert.doesNotMatch(text(p.conn), /not permitted for this login/);
});

test('DNS-discovered links display their origin domain and LINK_DEGRADED quarantined status', async function() {
	const p = open(answersFor({
		'hysteria.status': {
			interfaces: [
				bundle({
					links: [
						{
							slot: 1,
							server: '198.51.100.10:20000-50000',
							origin: 'pool.example.net',
							role: 'holder',
							state: 'carrying',
							'for': 45
						},
						{
							slot: 2,
							server: '198.51.100.11:20000-50000',
							origin: 'pool.example.net',
							state: 'retrying',
							last_error: { code: 'LINK_DEGRADED', ago: 12 }
						}
					],
					links_configured: 2,
					links_up: 1
				})
			]
		}
	}));

	await settle();

	const rows = bodyRows(dom.byTag(p.holder, 'table')[0]);
	assert.equal(rows[0][1], '198.51.100.10:20000-50000 (pool.example.net)');
	assert.equal(rows[1][1], '198.51.100.11:20000-50000 (pool.example.net)');
	assert.match(rows[1][8], /temporarily quarantined/);
});

test('connectivity panel renders chinamainland state and schema-2 reachability matrix', async function() {
	const conn = {
		schema: 2,
		global: 'chinamainland',
		global_reason: 'timeout',
		uplinks: {
			wwan: {
				name: 'wwan',
				device: 'phy0-sta0',
				state: 'chinamainland',
				reason: 'timeout',
				age: 42,
				probing: false,
				families: { '4': 'chinamainland', '6': 'none' },
				matrix: {
					global: {
						group: 'builtin', label: 'Global', builtin: true, state: 'limited',
						methods: {
							http: { state: 'limited' },
							https: { state: 'limited' },
							dns: { state: 'poisoned' },
							ping: { state: 'limited' }
						}
					},
					chinamainland: {
						group: 'builtin', label: 'China Mainland', builtin: true, state: 'full',
						methods: {
							http: { state: 'full' },
							https: { state: 'full' },
							ping: { state: 'full' }
						}
					}
				}
			}
		}
	};
	const p = open(answersFor({ 'connectivity.status': conn }));

	await settle();

	const connText = text(p.conn);
	assert.match(connText, /China mainland only/);
	assert.match(connText, /Domestic sites in mainland China are reachable/);
	assert.match(connText, /Global:.*HTTP.*HTTPS.*DNS DNS poisoned.*Ping/);
	assert.match(connText, /China mainland:.*HTTP.*HTTPS.*Ping/);
});
