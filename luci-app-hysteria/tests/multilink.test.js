'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const harness = require('./harness.js');

const dom = harness.dom;
const NOW = Date.UTC(2026, 0, 1, 12, 0, 0);

function settle() {
	return new Promise(function(resolve) { setImmediate(resolve); }).then(function() {
		return new Promise(function(resolve) { setImmediate(resolve); });
	});
}

function noAnswer() {
	return new Promise(function() {});
}

function answersFor(over) {
	return Object.assign({
		'hysteria.status': { interfaces: [] }
	}, over);
}

function open(answers) {
	const s = harness.stage();
	const hy = harness.loadShared(s);
	let root;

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

	return {
		s: s,
		hy: hy,
		answers: answers,
		root: root,
		fault: root.childNodes[2],
		notice: root.childNodes[3],
		holder: root.childNodes[4]
	};
}

function text(node) {
	return dom.visibleText(node);
}

function bodyRows(table) {
	return dom.byTag(table, 'tr').slice(1).map(function(tr) {
		return dom.byTag(tr, 'td').map(function(td) { return text(td).trim(); });
	});
}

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

function single(over) {
	return Object.assign({
		interface: 'solo', up: true, state: 'up', device: 'hy-solo',
		multilink: false, bundle_state: 'off', mtu: 1390, link_mru: 1390, device_mtu: 1390, ipv6: 'ok',
		links_configured: 1, links_up: 1, servers_ignored: 0,
		links: [ { slot: 1, server: '192.0.2.9:443', state: 'connected', 'for': 5 } ]
	}, over);
}

const STATUS_FAULTS = [
	{ kind: 'absent', answer: 4, says: /has no "hysteria" status service/ },
	{ kind: 'denied', answer: 6, says: /no permission to call the "hysteria" service/ },
	{ kind: 'timeout', answer: 7, says: /did not answer the router in time/ },
	{ kind: 'offline', answer: new Error('XHR request aborted by browser'), says: /did not get through/ },
	{ kind: 'malformed', answer: {}, says: /without a list of interfaces/ },
	{ kind: 'failed', answer: 9, says: /ubus code 9/ }
];

test('first load shows loading, times out cleanly, and does not query connectivityd', async function(t) {
	let p;

	t.mock.timers.enable({ apis: [ 'setTimeout' ] });

	p = open(answersFor({ 'hysteria.status': noAnswer }));

	assert.match(text(p.holder), /Loading/);
	assert.doesNotMatch(text(p.root), /Uplink connectivity|Numbers are positions|Asks the router again/);
	assert.equal(p.s.polled.length, 1);

	t.mock.timers.tick(10000);
	await settle();

	assert.match(text(p.notice), /Link status unavailable/);
	assert.match(text(p.notice), /No answer from the "hysteria" service after 10 seconds/);
	assert.match(text(p.holder), /No link status/);
	assert.equal(text(p.fault), '');

	assert.equal(p.s.calls.length, 1);
	assert.equal(p.s.calls[0].object, 'hysteria');
	await p.s.polled[0]();

	assert.equal(p.s.calls.length, 1);
	assert.match(text(p.notice), /earlier request to the "hysteria" service has no answer yet/);
});

test('renders interface cards without Uplink connectivity or descriptive prose', async function() {
	const hostile = '<img src=x onerror=alert(1)>';
	const doc = bundle({ device: '<b>dev</b>' });
	let p, rows;

	doc.links[2].server = hostile;

	p = open(answersFor({ 'hysteria.status': { interfaces: [ doc ] } }));
	await settle();

	assert.equal(text(p.fault), '');
	assert.equal(text(p.notice), '');
	assert.match(text(p.holder), /Bundle formed — 2\/3 carrying/);
	assert.match(text(p.holder), /1\.23 MB \(10 Pkts\.\)/);
	assert.doesNotMatch(text(p.root), /Uplink connectivity|Numbers are positions|Asks the router again/);

	rows = bodyRows(dom.byTag(p.holder, 'table')[0]);

	assert.equal(rows.length, 3);
	assert.deepEqual(rows[0], [
		'1', '192.0.2.1:443', 'holder', 'In bundle', '2m 5s', '1.50 KB', '0 B',
		'192.0.2.1 via 198.51.100.1 on eth0', '-'
	]);
	assert.equal(rows[1][5], '-');
	assert.equal(rows[1][6], '-');
	assert.equal(rows[1][7], 'Missing');
	assert.equal(rows[2][1], hostile);
	assert.equal(rows[2][2], '-');
	assert.equal(rows[2][4], '-');
	assert.equal(rows[2][7], '-');
	assert.equal(rows[2][8], 'Connection lost');
	assert.match(text(p.holder), /Slot 2: route pin missing/);
	assert.ok(text(p.holder).indexOf('— <b>dev</b>') > -1);
	assert.equal(dom.withMarkup(p.root).length, 0);
});

test('server list table stays stable across redial failures and updates when new servers arrive', async function() {
	const p = open(answersFor({ 'hysteria.status': { interfaces: [ bundle() ] } }));
	let table, rows;

	await settle();

	table = dom.byTag(p.holder, 'table')[0];
	assert.equal(dom.shown(table), true);
	assert.equal(bodyRows(table).length, 3);

	// Redialing: interface goes down with no links array reported yet
	p.answers['hysteria.status'] = {
		interfaces: [ { interface: 'hy', up: false, state: 'down', last_error: { code: 'DNS_RESOLVE_FAILED', detail: 'timeout' } } ]
	};
	await p.s.polled[0]();

	assert.equal(dom.shown(table), true);
	rows = bodyRows(table);
	assert.equal(rows.length, 3);
	assert.equal(rows[0][1], '192.0.2.1:443');
	assert.equal(rows[0][3], 'Retrying');
	assert.match(text(p.holder), /PPP session not established/);
	assert.match(text(p.holder), /Reason:.*DNS service discovery.*\(timeout\)/);

	// Momentary teardown gap: interface absent from ubus reply
	p.answers['hysteria.status'] = { interfaces: [] };
	await p.s.polled[0]();

	assert.equal(dom.shown(table), true);
	rows = bodyRows(table);
	assert.equal(rows.length, 3);
	assert.equal(rows[0][1], '192.0.2.1:443');

	// Redial succeeds with updated server list
	p.answers['hysteria.status'] = {
		interfaces: [ bundle({
			links_configured: 2,
			links_up: 2,
			links: [
				{ slot: 1, server: '198.51.100.10:443', role: 'holder', state: 'carrying', 'for': 5 },
				{ slot: 2, server: '198.51.100.11:443', role: 'member', state: 'carrying', 'for': 4 }
			]
		}) ]
	};
	await p.s.polled[0]();

	rows = bodyRows(table);
	assert.equal(rows.length, 2);
	assert.equal(rows[0][1], '198.51.100.10:443');
	assert.equal(rows[1][1], '198.51.100.11:443');
});

test('down interface banner shows concise PPP not established status and detailed reason', async function() {
	const p = open(answersFor({
		'hysteria.status': { interfaces: [
			{ interface: 'a', up: false, state: 'waiting', gate: { held: false, follows: 'uplink', uplink: 'wwan', verdict: 'portal', 'for': 30 } },
			{ interface: 'b', up: false, state: 'held', gate: { held: true, follows: 'any', 'for': 125 } },
			{ interface: 'c', up: false, state: 'down', last_error: { code: 'AUTH_FAILED' }, links: [] },
			{ interface: 'd' }
		] }
	}));
	let tables;

	await settle();

	tables = dom.byTag(p.holder, 'table');
	assert.equal(tables.length, 4);
	tables.forEach(function(table) { assert.equal(dom.shown(table), true); });

	assert.match(text(p.holder), /Waiting — uplink wwan/);
	assert.match(text(p.holder), /Portal · 30s/);
	assert.match(text(p.holder), /Held — any uplink/);
	assert.match(text(p.holder), /Held for 2m 5s/);
	assert.match(text(p.holder), /PPP session not established/);
	assert.match(text(p.holder), /Reason: Server rejected the authentication password/);
	assert.doesNotMatch(text(p.holder), /dial gate is not the cause/);
	assert.match(text(p.holder), /State unknown/);
});

test('each fault kind shows its own notice and preserves last good data', async function(t) {
	let p, i;

	t.mock.timers.enable({ apis: [ 'Date' ], now: NOW });

	p = open(answersFor({ 'hysteria.status': { interfaces: [ bundle() ] } }));
	await settle();

	for (i = 0; i < STATUS_FAULTS.length; i++) {
		p.answers['hysteria.status'] = STATUS_FAULTS[i].answer;
		await p.s.polled[0]();

		assert.match(text(p.notice), /Link status unavailable/, STATUS_FAULTS[i].kind);
		assert.match(text(p.notice), STATUS_FAULTS[i].says, STATUS_FAULTS[i].kind);
		assert.ok(text(p.notice).indexOf(p.hy.clock(NOW)) > -1, STATUS_FAULTS[i].kind);
		assert.equal(bodyRows(dom.byTag(p.holder, 'table')[0]).length, 3, STATUS_FAULTS[i].kind);
	}

	p.answers['hysteria.status'] = { interfaces: [ bundle() ] };
	await p.s.polled[0]();
	assert.equal(text(p.notice), '');
	assert.equal(text(p.fault), '');
});

test('DNS-discovered links display origin domain, transport badge, and LINK_DEGRADED status', async function() {
	const p = open(answersFor({
		'hysteria.status': {
			interfaces: [
				bundle({
					links: [
						{
							slot: 1,
							server: '198.51.100.10:20000-50000',
							origin: 'pool.example.net',
							transport: 'udp',
							role: 'holder',
							state: 'carrying',
							'for': 45
						},
						{
							slot: 2,
							server: '198.51.100.11:20000-50000',
							origin: 'pool.example.net',
							transport: 'faketcp',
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
	assert.equal(rows[0][1], 'UDP198.51.100.10:20000-50000 (pool.example.net)');
	assert.equal(rows[1][1], 'TCP198.51.100.11:20000-50000 (pool.example.net)');
	assert.equal(rows[1][8], 'Link degraded');
});

test('schema 2 failed, refused, and connecting rows show concise Last event without duplicate timer', async function() {
	const p = open(answersFor({
		'hysteria.status': {
			schema: 2,
			interfaces: [
				bundle({
					links: [
						{
							slot: 1,
							server: '198.51.100.10:443',
							transport: 'udp',
							role: 'holder',
							state: 'failed',
							'for': 42,
							rx_bytes: 500000,
							tx_bytes: 120000,
							last_event: { layer: 'transport', code: 'DIAL_TIMEOUT', permanent: false, ago: 42 }
						},
						{
							slot: 2,
							server: '198.51.100.10:443',
							transport: 'faketcp',
							role: 'member',
							state: 'refused',
							'for': 15,
							last_event: { layer: 'ppp', code: 'MLPPP_JOIN_REFUSED', permanent: false, ago: 15 }
						},
						{
							slot: 3,
							server: '198.51.100.11:443',
							transport: 'udp',
							role: 'member',
							state: 'connecting',
							'for': 7
						}
					],
					links_configured: 3,
					links_up: 0
				})
			]
		}
	}));

	await settle();

	const rows = bodyRows(dom.byTag(p.holder, 'table')[0]);
	assert.deepEqual(rows[0], [
		'1', 'UDP198.51.100.10:443', 'holder', 'Failed', '42s', '500.00 KB', '120.00 KB', '-',
		'Dial timeout'
	]);
	assert.deepEqual(rows[1], [
		'2', 'TCP198.51.100.10:443', 'member', 'Refused', '15s', '-', '-', '-',
		'Bundle join refused'
	]);
	assert.deepEqual(rows[2], [
		'3', 'UDP198.51.100.11:443', 'member', 'Connecting', '7s', '-', '-', '-', '-'
	]);
});
