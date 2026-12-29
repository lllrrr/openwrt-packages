'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const harness = require('./harness.js');

/**
 * @returns {{s: Object, hy: Object}} A fresh stage and the shared module loaded on it.
 */
function fresh() {
	const s = harness.stage();

	return { s: s, hy: harness.loadShared(s) };
}

test('fmtBytes follows the decimal units of the interface page', function() {
	const hy = fresh().hy;

	assert.equal(hy.fmtBytes(0), '0 B');
	assert.equal(hy.fmtBytes(1000), '1000 B');
	assert.equal(hy.fmtBytes(1001), '1.00 KB');
	assert.equal(hy.fmtBytes(1999), '2.00 KB');
	assert.equal(hy.fmtBytes(1000500), '1.00 MB');
	assert.equal(hy.fmtBytes(1005000000), '1.01 GB');
	assert.equal(hy.fmtBytes(-1), '-');
	assert.equal(hy.fmtBytes('12'), '-');
});

test('fmtRate divides by the interval', function() {
	const hy = fresh().hy;

	assert.equal(hy.fmtRate(1500, 1), '1.50 KB/s');
	assert.equal(hy.fmtRate(3000, 2), '1.50 KB/s');
	assert.equal(hy.fmtRate(1500, 0), '-');
	assert.equal(hy.fmtRate(null, 1), '-');
});

test('rates reads a published series and refuses a malformed one', function() {
	const hy = fresh().hy;
	const long = new Array(601).fill('1:1').join(',');

	assert.deepEqual(hy.rates({ hist: '1000:2000,0:500', hist_step_ms: 1000 }),
		[ { rx: 1000, tx: 2000 }, { rx: 0, tx: 500 } ]);
	assert.deepEqual(hy.rates({ hist: '1000:2000', hist_step_ms: 500 }), [ { rx: 2000, tx: 4000 } ]);
	assert.deepEqual(hy.rates({ hist: 'a:b', hist_step_ms: 1000 }), []);
	assert.deepEqual(hy.rates({ hist: '1:2:3', hist_step_ms: 1000 }), []);
	assert.deepEqual(hy.rates({ hist: '1:-2', hist_step_ms: 1000 }), []);
	assert.deepEqual(hy.rates({ hist: '1:2' }), []);
	assert.deepEqual(hy.rates({ hist: '', hist_step_ms: 1000 }), []);
	assert.deepEqual(hy.rates({ hist: long, hist_step_ms: 1000 }), []);
	assert.deepEqual(hy.rates(null), []);
});

test('tally keeps confirmed and unconfirmed links apart', function() {
	const hy = fresh().hy;

	assert.deepEqual(hy.tally({ links: [
		{ slot: 1, state: 'carrying' },
		{ slot: 2, state: 'connected' },
		{ slot: 3, state: 'retrying' }
	] }), { carrying: 1, unconfirmed: 1, up: 2 });
	assert.deepEqual(hy.tally({}), { carrying: 0, unconfirmed: 0, up: 0 });
});

test('tally counts the entries that are link documents and passes the others', function() {
	const hy = fresh().hy;

	assert.deepEqual(hy.tally({ links: [ null, { slot: 1, state: 'carrying' }, 'text', 7 ] }),
		{ carrying: 1, unconfirmed: 0, up: 1 });
	assert.deepEqual(hy.tally({ links: 'text' }), { carrying: 0, unconfirmed: 0, up: 0 });
	assert.deepEqual(hy.tally(null), { carrying: 0, unconfirmed: 0, up: 0 });
});

test('figure and duration show 0 as a number and a missing value as not known', function() {
	const hy = fresh().hy;

	assert.equal(hy.figure(0), '0');
	assert.equal(hy.figure(1390), '1390');
	assert.equal(hy.figure(null), hy.NOT_KNOWN);
	assert.equal(hy.figure(undefined), hy.NOT_KNOWN);
	assert.equal(hy.figure(''), hy.NOT_KNOWN);

	assert.equal(hy.duration(0), '0s');
	assert.equal(hy.duration(59), '59s');
	assert.equal(hy.duration(61), '1m 1s');
	assert.equal(hy.duration(3661), '1h 1m');
	assert.equal(hy.duration(90000), '1d 1h');
	assert.equal(hy.duration(null), hy.NOT_KNOWN);
	assert.equal(hy.duration(undefined), hy.NOT_KNOWN);
	assert.equal(hy.duration(-1), hy.NOT_KNOWN);
});

test('ifaceState accepts the four states and reports everything else as unknown', function() {
	const hy = fresh().hy;

	[ 'up', 'waiting', 'held', 'down' ].forEach(function(state) {
		assert.equal(hy.ifaceState({ interface: 'wan', state: state }), state);
	});

	assert.equal(hy.ifaceState({ interface: 'wan', state: 'unknown' }), 'unknown');
	assert.equal(hy.ifaceState({ interface: 'wan', state: 'other' }), 'unknown');
	assert.equal(hy.ifaceState({ interface: 'wan', up: true }), 'unknown');
	assert.equal(hy.ifaceState(null), 'unknown');
});

test('followsText names any uplink, a named uplink and a record that does not say', function() {
	const hy = fresh().hy;

	assert.equal(hy.followsText({ held: false, follows: 'any' }), 'any uplink');
	assert.equal(hy.followsText({ held: true, follows: 'uplink', uplink: 'wan' }), 'uplink wan');
	assert.match(hy.followsText({ held: true }), /unknown/);
	assert.match(hy.followsText({ held: true, follows: 'uplink' }), /unknown/);
	assert.match(hy.followsText(null), /unknown/);
});

test('gateNotice keeps a wait and a hold apart', function() {
	const hy = fresh().hy;
	const waiting = hy.gateNotice({
		interface: 'hy', up: false, state: 'waiting',
		gate: { held: false, follows: 'any', verdict: 'portal', 'for': 0 }
	});
	const held = hy.gateNotice({
		interface: 'hy', up: false, state: 'held',
		gate: { held: true, follows: 'uplink', uplink: 'wan', 'for': 125 }
	});

	assert.match(waiting.head, /^Waiting — any uplink/);
	assert.ok(waiting.lines.some(function(l) { return /Portal/.test(l) && /0s/.test(l); }));

	assert.match(held.head, /^Held — uplink wan/);
	assert.ok(held.lines.some(function(l) { return l == 'Held for 2m 5s'; }));
});

test('gateNotice handles missing verdict, time and uplink', function() {
	const hy = fresh().hy;
	const waiting = hy.gateNotice({ interface: 'hy', up: false, state: 'waiting', gate: { held: false } });
	const held = hy.gateNotice({ interface: 'hy', up: false, state: 'held', gate: { held: true } });
	const bare = hy.gateNotice({ interface: 'hy', up: false, state: 'waiting' });

	assert.match(waiting.head, /unknown uplink/);
	assert.ok(waiting.lines.indexOf('Unknown') > -1);
	assert.deepEqual(held.lines, []);
	assert.ok(bare.lines.indexOf('Unknown') > -1);
});

test('ipv6Notice covers ok, off, each cause of a small MTU and unknown', function() {
	const hy = fresh().hy;

	assert.equal(hy.ipv6Notice({ ipv6: 'ok' }).cls, 'ok');
	assert.equal(hy.ipv6Notice({ ipv6: 'off' }).cls, 'idle');
	assert.equal(hy.ipv6Notice({}).cls, 'unknown');
	assert.match(hy.ipv6Notice({}).text, /Unknown/);
	assert.equal(hy.ipv6Notice({ ipv6: 'other' }).cls, 'unknown');

	const slot = hy.ipv6Notice({
		ipv6: 'mtu_too_small', ipv6_cause: 'slot', ipv6_need: 1286,
		link_mru: 1200, mtu_slot: 2, mtu_server: '192.0.2.7:443'
	});
	assert.equal(slot.cls, 'bad');
	assert.match(slot.text, /1200/);
	assert.match(slot.text, /slot 2/);
	assert.match(slot.text, /192\.0\.2\.7:443/);
	assert.match(slot.text, /1286/);

	const slotBare = hy.ipv6Notice({ ipv6: 'mtu_too_small', ipv6_cause: 'slot' });
	assert.doesNotMatch(slotBare.text, /undefined|NaN/);

	const configured = hy.ipv6Notice({
		ipv6: 'mtu_too_small', ipv6_cause: 'configured', ipv6_need: 1280, link_mru: 1000
	});
	assert.match(configured.text, /1000/);
	assert.match(configured.text, /1280/);

	const peer = hy.ipv6Notice({ ipv6: 'mtu_too_small', ipv6_cause: 'peer', device_mtu: 1100 });
	assert.match(peer.text, /peer/);
	assert.match(peer.text, /1100/);

	assert.match(hy.ipv6Notice({ ipv6: 'mtu_too_small' }).text, /MTU too small/);
});

test('pinNotice shows the route pin and distinguishes off, missing and unknown', function() {
	const hy = fresh().hy;
	const via = hy.pinNotice({ slot: 1, state: 'carrying', pin: { dst: '192.0.2.7', via: '198.51.100.1', dev: 'eth0' } });
	const onlink = hy.pinNotice({ slot: 1, state: 'carrying', pin: { dst: '2001:db8::7', dev: 'eth0' } });
	const link = { slot: 1, state: 'connected' };
	const off = hy.pinNotice(link, { interface: 'hy', route_pin: false });
	const on = hy.pinNotice(link, { interface: 'hy', route_pin: true });
	const unknown = hy.pinNotice(link, { interface: 'hy' });

	assert.equal(via.pinned, true);
	assert.equal(via.text, '192.0.2.7 via 198.51.100.1 on eth0');
	assert.equal(onlink.text, '2001:db8::7 on eth0');
	assert.equal(off.pinned, false);
	assert.equal(off.missing, false);
	assert.equal(off.text, 'Off');
	assert.equal(on.pinned, false);
	assert.equal(on.missing, true);
	assert.equal(on.text, 'Missing');
	assert.equal(unknown.pinned, false);
	assert.equal(unknown.missing, false);
	assert.equal(unknown.text, '-');

	assert.equal(hy.pinNotice({ slot: 1, state: 'retrying' }, { interface: 'hy', route_pin: true }).missing, false);
	assert.equal(hy.pinNotice({ slot: 1, state: 'carrying', pin: { dst: '192.0.2.7', dev: 'eth0' } },
		{ interface: 'hy', route_pin: false }).pinned, true);
});

test('connectivity texts use concise labels', function() {
	const hy = fresh().hy;

	assert.equal(hy.connStateText('full'), 'Full');
	assert.equal(hy.connStateText('unknown'), 'Unknown');
	assert.equal(hy.connStateText('portal'), 'Portal');
	assert.equal(hy.connStateText('chinamainland'), 'China only');
	assert.equal(hy.connStateText(null), hy.NOT_KNOWN);
	assert.equal(hy.connStateText(undefined), hy.NOT_KNOWN);
	assert.equal(hy.connStateText(''), hy.NOT_KNOWN);
	assert.equal(hy.connStateText(7), hy.NOT_KNOWN);
	assert.equal(hy.connStateText('other'), 'state "other"');
	assert.notEqual(hy.connStateText('unknown'), hy.NOT_KNOWN);

	assert.equal(hy.connSeverity('full'), 'ok');
	assert.equal(hy.connSeverity('portal'), 'busy');
	assert.equal(hy.connSeverity(null), 'idle');

	assert.equal(hy.connReasonText('portal_redirect'), 'Portal redirect');
	assert.match(hy.connReasonText('some_new_token'), /some_new_token/);
	assert.match(hy.connReasonText(null), /not known/);
	assert.equal(hy.connAdvice('full'), null);
});

test('every reason token of the daemon has a sentence', function() {
	const hy = fresh().hy;
	const tokens = [
		'ok', 'startup', 'interface_up', 'device_changed', 'route_changed',
		'curl_missing', 'bind_failed', 'no_probe', 'no_status', 'probe_unsupported',
		'probe_broken', 'probe_url_malformed', 'probe_write_failed', 'probe_read_failed',
		'probe_no_memory', 'probe_stalled', 'interface_down', 'no_device',
		'no_default_route', 'no_uplink', 'portal_redirect', 'portal_auth', 'portal_body',
		'portal_address', 'portal_oversized', 'portal_redirect_loop', 'dns', 'connect',
		'timeout', 'tls', 'reset', 'empty_reply', 'http_error', 'probe_failed'
	];

	tokens.forEach(function(token) {
		assert.doesNotMatch(hy.connReasonText(token), new RegExp('"' + token + '"'), token);
	});
});

test('recheckText covers each answer of the daemon', function() {
	const hy = fresh().hy;

	assert.match(hy.recheckText({ uplink: 'wan', ok: true, reason: 'started' }), /^wan: a new check has started/);
	assert.match(hy.recheckText({ uplink: 'wan', ok: false, reason: 'running' }), /running/);
	assert.match(hy.recheckText({ uplink: 'wan', ok: false, reason: 'rate_limited', retry_after: 6 }), /6 seconds/);
	assert.match(hy.recheckText({ uplink: 'wan', ok: false, reason: 'rate_limited', retry_after: 0 }), /0 seconds/);
	assert.match(hy.recheckText({ uplink: 'wan', ok: false, reason: 'rate_limited' }), /not known/);
	assert.match(hy.recheckText({ uplink: 'wan', ok: false, reason: 'no_route' }), /no default route/);
	assert.match(hy.recheckText({ uplink: 'wan', ok: false, reason: 'not_started' }), /no usable probe is configured$/);
	assert.doesNotMatch(hy.recheckText({ uplink: 'wan', ok: false, reason: 'not_started' }), /for this uplink/);
	assert.equal(hy.connReasonText('no_probe'), 'No probe');
	assert.match(hy.recheckText({ uplink: 'wan', ok: false, reason: 'other' }), /"other"/);
	assert.match(hy.recheckText({ uplink: 'wan', ok: false }), /no reason/);
});

test('reason codes of the handler have sentences', function() {
	const hy = fresh().hy;

	assert.equal(typeof hy.REASONS.CONNECTIVITY_WAIT, 'string');
	assert.equal(typeof hy.REASONS.IPV6_MTU_TOO_SMALL, 'string');
	assert.match(hy.REASONS.IPV6_MTU_TOO_SMALL, /IPv6/);
	assert.equal(hy.reasonText('IPV6_MTU_TOO_SMALL'), hy.REASONS.IPV6_MTU_TOO_SMALL);
	assert.match(hy.reasonText('SOME_NEW_CODE'), /SOME_NEW_CODE/);
	assert.equal(hy.reasonText(''), null);
});

test('every word that ppp.sh gives netifd for an exit code of pppd has a sentence', function() {
	const hy = fresh().hy;
	const words = [
		'FATAL_ERROR', 'OPTION_ERROR', 'NOT_ROOT', 'NO_KERNEL_SUPPORT', 'USER_REQUEST',
		'LOCK_FAILED', 'OPEN_FAILED', 'CONNECT_FAILED', 'PTYCMD_FAILED', 'NEGOTIATION_FAILED',
		'PEER_AUTH_FAILED', 'IDLE_TIMEOUT', 'CONNECT_TIME', 'CALLBACK', 'PEER_DEAD', 'HANGUP',
		'LOOPBACK', 'INIT_FAILED', 'AUTH_TOPEER_FAILED', 'TRAFFIC_LIMIT', 'CNID_AUTH_FAILED',
		'UNKNOWN_ERROR'
	];

	words.forEach(function(word) {
		assert.equal(typeof hy.REASONS[word], 'string', word);
		assert.equal(hy.reasonText(word), hy.REASONS[word], word);
	});

	assert.equal(new Set(words.map(function(word) { return hy.REASONS[word]; })).size, words.length);
	assert.match(hy.REASONS.OPTION_ERROR, /rejected an option/);
	assert.match(hy.REASONS.AUTH_TOPEER_FAILED, /refused the PPP user name or password/);
});

test('faultOfReply tells an absent object, a denied call, a time-out and a malformed answer apart', function() {
	const hy = fresh().hy;

	assert.equal(hy.faultOfReply({ interfaces: [] }, 'hysteria', 'absent text'), null);
	assert.deepEqual(hy.faultOfReply(4, 'hysteria', 'absent text'), { kind: 'absent', text: 'absent text' });
	assert.equal(hy.faultOfReply(3, 'hysteria', 'absent text').kind, 'absent');
	assert.equal(hy.faultOfReply(6, 'hysteria', 'absent text').kind, 'denied');
	assert.equal(hy.faultOfReply(7, 'hysteria', 'absent text').kind, 'timeout');
	assert.equal(hy.faultOfReply(9, 'hysteria', 'absent text').kind, 'failed');
	assert.equal(hy.faultOfReply(0, 'hysteria', 'absent text').kind, 'malformed');
	assert.equal(hy.faultOfReply('text', 'hysteria', 'absent text').kind, 'malformed');
	assert.equal(hy.faultOfReply(null, 'hysteria', 'absent text').kind, 'malformed');
});

test('faultOfError reads the error of the transport', function() {
	const hy = fresh().hy;

	assert.equal(hy.faultOfError(new Error('RPC call to connectivity/status failed with error -32000: Object not found'), 'connectivity', 'absent text').kind, 'absent');
	assert.equal(hy.faultOfError(new Error('RPC call to connectivity/status failed with error -32002: Access denied'), 'connectivity', 'absent text').kind, 'denied');
	assert.equal(hy.faultOfError(new Error('RPC call to hysteria/status failed with error -32003: ubus request timed out'), 'hysteria', 'absent text').kind, 'timeout');
	assert.equal(hy.faultOfError(new Error('XHR request timed out'), 'hysteria', 'absent text').kind, 'timeout');
	assert.equal(hy.faultOfError(new Error('XHR request aborted by browser'), 'hysteria', 'absent text').kind, 'offline');

	const other = hy.faultOfError(new Error('RPC call to hysteria/status failed with HTTP error 502: Bad Gateway'), 'hysteria', 'absent text');
	assert.equal(other.kind, 'failed');
	assert.match(other.text, /502/);
});

test('fetch gives the interfaces by name and makes one call without a poll', async function() {
	const f = fresh();

	f.s.answer = function() {
		return { interfaces: [
			{ interface: 'hy', up: true, state: 'up', links: [] },
			{ interface: 'hy2', up: false, state: 'waiting', gate: { held: false, follows: 'any' } }
		] };
	};

	const reply = await f.hy.fetch();

	assert.equal(reply.ok, true);
	assert.equal(typeof reply.at, 'number');
	assert.deepEqual(Object.keys(reply.map).sort(), [ 'hy', 'hy2' ]);
	assert.equal(reply.map.hy2.links, undefined);
	assert.equal(f.s.calls.length, 1);
	assert.equal(f.s.calls[0].object, 'hysteria');
	assert.equal(f.s.calls[0].method, 'status');
	assert.deepEqual(f.s.calls[0].params, {});
	assert.equal(f.s.polled.length, 0);
});

test('fetch reports a list with an entry that is not an interface document as malformed', async function() {
	const f = fresh();
	let reply;

	f.s.answer = function() {
		return { interfaces: [ { interface: 'hy', up: true, state: 'up', links: [] }, null, { state: 'up' } ] };
	};
	reply = await f.hy.fetch();
	assert.equal(reply.ok, false);
	assert.equal(reply.fault.kind, 'malformed');
	assert.match(reply.fault.text, /2 of 3 entries/);
	assert.equal(reply.map, undefined);

	f.s.answer = function() { return { interfaces: [ 'hy' ] }; };
	reply = await f.hy.fetch();
	assert.equal(reply.ok, false);
	assert.equal(reply.fault.kind, 'malformed');
});

test('fetch reports a failed call as a fault and never as an empty result', async function() {
	const f = fresh();
	let reply;

	f.s.answer = function() { return 4; };
	reply = await f.hy.fetch();
	assert.equal(reply.ok, false);
	assert.equal(reply.fault.kind, 'absent');
	assert.equal(reply.map, undefined);

	f.s.answer = function() { throw new Error('XHR request aborted by browser'); };
	reply = await f.hy.fetch();
	assert.equal(reply.ok, false);
	assert.equal(reply.fault.kind, 'offline');

	f.s.answer = function() { return {}; };
	reply = await f.hy.fetch();
	assert.equal(reply.ok, false);
	assert.equal(reply.fault.kind, 'malformed');

	f.s.answer = function() { return { interfaces: [] }; };
	reply = await f.hy.fetch();
	assert.equal(reply.ok, true);
	assert.deepEqual(reply.map, {});
});

test('a call with no answer ends in a time-out state', async function(t) {
	const f = fresh();

	t.mock.timers.enable({ apis: [ 'setTimeout' ] });
	f.s.answer = function() { return new Promise(function() {}); };

	const pending = f.hy.fetch();

	t.mock.timers.tick(10000);

	const reply = await pending;

	assert.equal(reply.ok, false);
	assert.equal(reply.fault.kind, 'timeout');
});

test('statusOf starts the shared poll and fetch does not', async function() {
	const f = fresh();

	f.s.answer = function() { return { interfaces: [] }; };

	await f.hy.fetch();
	assert.equal(f.s.polled.length, 0);

	assert.equal(f.hy.statusOf({ sid: '__dummy__' }), null);
	assert.equal(f.s.polled.length, 0);

	assert.equal(f.hy.statusOf({ sid: 'hy', isUp: function() { return true; } }), null);
	assert.equal(f.s.polled.length, 1);

	assert.equal(f.hy.statusOf({ sid: 'hy', isUp: function() { return true; } }), null);
	assert.equal(f.s.polled.length, 1);
});

const NOW = Date.UTC(2026, 0, 1, 12, 0, 0);

/**
 * @returns {{sid: string, isUp: function(): boolean}} A protocol instance of an interface that is up.
 */
function upProto() {
	return { sid: 'hy', isUp: function() { return true; } };
}

/**
 * @returns {Object} The status document of a single-server interface that is up.
 */
function upDocument() {
	return { interface: 'hy', up: true, state: 'up', multilink: false, bundle_state: 'off', links_configured: 1, servers_ignored: 0, links: [ { slot: 1, state: 'connected' } ] };
}

test('the shared poll fills the cache that statusOf reads', async function() {
	const f = fresh();
	const doc = upDocument();

	f.s.answer = function() { return { interfaces: [ doc ] }; };

	assert.equal(f.hy.statusOf(upProto()), null);
	assert.equal(f.hy.staleNotice(upProto()), null);
	assert.equal(f.s.polled.length, 1);

	await f.s.polled[0]();

	assert.equal(f.hy.statusOf(upProto()), doc);
	assert.equal(f.hy.staleNotice(upProto()), null);
	assert.equal(f.hy.statusOf({ sid: 'hy', isUp: function() { return false; } }), null);
	assert.equal(f.hy.statusOf({ sid: 'other', isUp: function() { return true; } }), null);
});

test('a fault that can end by itself never stops the shared poll and keeps the last good document', async function(t) {
	const f = fresh();
	const doc = upDocument();
	const faults = [
		function() { return 7; },
		function() { throw new Error('XHR request aborted by browser'); },
		function() { return {}; },
		function() { return 9; }
	];
	let tick, round, i, notice;

	t.mock.timers.enable({ apis: [ 'Date' ], now: NOW });

	f.s.answer = function() { return { interfaces: [ doc ] }; };
	f.hy.statusOf(upProto());
	tick = f.s.polled[0];
	await tick();

	for (round = 0; round < 2; round++) {
		for (i = 0; i < faults.length; i++) {
			f.s.answer = faults[i];
			await tick();

			notice = f.hy.staleNotice(upProto());

			assert.deepEqual(f.s.polled, [ tick ]);
			assert.equal(f.hy.statusOf(upProto()), doc);
			assert.equal(typeof notice, 'string');
			assert.match(notice, /last good answer/);
			assert.ok(notice.indexOf(f.hy.clock(NOW)) > -1);
			assert.match(notice, /tries again by itself/);
		}
	}

	assert.equal(f.hy.staleNotice({ sid: 'hy', isUp: function() { return false; } }), null);
	assert.equal(f.hy.staleNotice({ sid: '__dummy__' }), null);

	f.s.answer = function() { return { interfaces: [ doc ] }; };
	await tick();

	assert.equal(f.hy.staleNotice(upProto()), null);
	assert.equal(f.hy.statusOf(upProto()), doc);
});

test('a first answer that fails gives a notice that says no answer has come, and no document', async function() {
	const f = fresh();

	f.s.answer = function() { return 7; };
	f.hy.statusOf(upProto());
	await f.s.polled[0]();

	assert.equal(f.hy.statusOf(upProto()), null);
	assert.match(f.hy.staleNotice(upProto()), /No answer has been received yet/);
	assert.doesNotMatch(f.hy.staleNotice(upProto()), /last good answer/);
});

test('three answers in sequence that say absent or denied end the shared poll', async function() {
	const codes = [ 4, 6 ];
	let n;

	for (n = 0; n < codes.length; n++) {
		const f = fresh();
		const doc = upDocument();
		const code = codes[n];
		let tick;

		f.s.answer = function() { return { interfaces: [ doc ] }; };
		f.hy.statusOf(upProto());
		tick = f.s.polled[0];
		await tick();

		f.s.answer = function() { return code; };

		await tick();
		assert.deepEqual(f.s.polled, [ tick ]);
		assert.equal(f.hy.statusOf(upProto()), doc);

		await tick();
		assert.deepEqual(f.s.polled, [ tick ]);

		await tick();
		assert.deepEqual(f.s.polled, []);
		assert.equal(f.hy.statusOf(upProto()), null);
		assert.deepEqual(f.s.polled, []);
		assert.match(f.hy.staleNotice(upProto()), /does not ask again/);
		assert.doesNotMatch(f.hy.staleNotice(upProto()), /tries again by itself/);
	}
});

test('an answer of another kind sets the count of absent answers back to 0', async function() {
	const f = fresh();
	const order = [ 4, 4, 7, 4, 4 ];
	let tick, i;

	f.hy.statusOf(upProto());
	tick = f.s.polled[0];

	for (i = 0; i < order.length; i++) {
		const code = order[i];

		f.s.answer = function() { return code; };
		await tick();
		assert.deepEqual(f.s.polled, [ tick ], 'after answer ' + (i + 1));
	}

	f.s.answer = function() { return 4; };
	await tick();
	assert.deepEqual(f.s.polled, []);
});

test('a call that is still open is not sent a second time', async function(t) {
	const f = fresh();
	const releases = [];
	let reply;

	t.mock.timers.enable({ apis: [ 'setTimeout' ] });
	f.s.answer = function() {
		return new Promise(function(resolve) { releases.push(resolve); });
	};

	reply = f.hy.fetch();
	t.mock.timers.tick(10000);
	reply = await reply;

	assert.equal(reply.fault.kind, 'timeout');
	assert.match(reply.fault.text, /after 10 seconds/);
	assert.equal(f.s.calls.length, 1);

	reply = await f.hy.fetch();

	assert.equal(reply.ok, false);
	assert.equal(reply.fault.kind, 'timeout');
	assert.match(reply.fault.text, /earlier request/);
	assert.equal(f.s.calls.length, 1);

	f.hy.connectivity();
	assert.equal(f.s.calls.length, 2);
	assert.equal(f.s.calls[1].object, 'connectivity');

	releases[0]({ interfaces: [] });
	await new Promise(function(resolve) { setImmediate(resolve); });

	f.s.answer = function() { return { interfaces: [] }; };
	reply = await f.hy.fetch();

	assert.equal(reply.ok, true);
	assert.equal(f.s.calls.length, 3);
});

test('a call that failed is sent again at the next request', async function() {
	const f = fresh();

	f.s.answer = function() { throw new Error('XHR request aborted by browser'); };
	assert.equal((await f.hy.fetch()).fault.kind, 'offline');
	assert.equal((await f.hy.fetch()).fault.kind, 'offline');
	assert.equal(f.s.calls.length, 2);

	f.s.answer = function() { return 4; };
	assert.equal((await f.hy.uplinks()).fault.kind, 'absent');
	assert.equal((await f.hy.uplinks()).fault.kind, 'absent');
	assert.equal(f.s.calls.length, 4);
});

test('each call to connectivityd is a request of its own', async function() {
	const f = fresh();

	f.s.answer = function() { return 4; };

	await f.hy.connectivity();
	await f.hy.uplinks();
	await f.hy.recheck(null);

	assert.deepEqual(f.s.calls.map(function(c) { return [ c.object, c.method, c.nobatch ]; }), [
		[ 'connectivity', 'status', true ],
		[ 'connectivity', 'list', true ],
		[ 'connectivity', 'recheck', true ]
	]);
});

test('the rpc stand-in refuses a declaration that it has no model of', function() {
	const s = harness.stage();

	assert.throws(function() { s.rpc.declare({ object: 'hysteria', method: 'status', expect: { interfaces: [] } }); }, /expect/);
	assert.throws(function() { s.rpc.declare({ object: 'hysteria', method: 'status', reject: true }); }, /reject/);
	assert.throws(function() { s.rpc.declare({ object: 'hysteria', method: 'status', filter: function() {} }); }, /filter/);
});

test('connectivity accepts schema 2 and refuses another format', async function() {
	const f = fresh();
	let reply;

	f.s.answer = function() {
		return { schema: 2, global: 'portal', global_reason: 'portal_redirect', uplinks: { wan: { name: 'wan', state: 'portal' } } };
	};
	reply = await f.hy.connectivity();
	assert.equal(reply.ok, true);
	assert.equal(reply.doc.uplinks.wan.state, 'portal');
	assert.equal(f.s.calls[0].object, 'connectivity');
	assert.equal(f.s.calls[0].method, 'status');

	f.s.answer = function() { return { schema: 1, uplinks: {} }; };
	reply = await f.hy.connectivity();
	assert.equal(reply.ok, false);
	assert.equal(reply.fault.kind, 'malformed');

	f.s.answer = function() { return { schema: 2 }; };
	reply = await f.hy.connectivity();
	assert.equal(reply.fault.kind, 'malformed');

	f.s.answer = function() { return { schema: 2, uplinks: { wan: { state: 'full' }, wwan: null, lte: 'full' } }; };
	reply = await f.hy.connectivity();
	assert.equal(reply.ok, false);
	assert.equal(reply.fault.kind, 'malformed');
	assert.match(reply.fault.text, /2 of 3 entries/);

	f.s.answer = function() { return { schema: 2, uplinks: {} }; };
	reply = await f.hy.connectivity();
	assert.equal(reply.ok, true);
	assert.deepEqual(reply.doc.uplinks, {});

	f.s.answer = function() {
		throw new Error('RPC call to connectivity/status failed with error -32000: Object not found');
	};
	reply = await f.hy.connectivity();
	assert.equal(reply.ok, false);
	assert.equal(reply.fault.kind, 'absent');
});

test('uplinks gives the names of the daemon', async function() {
	const f = fresh();
	let reply;

	f.s.answer = function() { return { schema: 2, uplinks: [ 'wan', 'wwan', '', 7 ] }; };
	reply = await f.hy.uplinks();
	assert.equal(reply.ok, true);
	assert.deepEqual(reply.names, [ 'wan', 'wwan' ]);
	assert.equal(f.s.calls[0].method, 'list');

	f.s.answer = function() { return 4; };
	reply = await f.hy.uplinks();
	assert.equal(reply.ok, false);
	assert.equal(reply.fault.kind, 'absent');
});

test('recheck names one uplink or none', async function() {
	const f = fresh();
	let reply;

	f.s.answer = function() {
		return { schema: 1, results: [ { uplink: 'wan', ok: false, reason: 'rate_limited', retry_after: 6 } ] };
	};

	reply = await f.hy.recheck('wan');
	assert.equal(reply.ok, true);
	assert.equal(reply.results[0].retry_after, 6);
	assert.equal(f.s.calls[0].object, 'connectivity');
	assert.equal(f.s.calls[0].method, 'recheck');
	assert.deepEqual(f.s.calls[0].args, [ 'wan' ]);
	assert.deepEqual(f.s.calls[0].params, { uplink: 'wan' });

	await f.hy.recheck(null);
	assert.deepEqual(f.s.calls[1].args, [ undefined ]);
	assert.deepEqual(f.s.calls[1].params, {});

	await f.hy.recheck('wan');
	assert.equal(f.s.calls.length, 3);

	f.s.answer = function() {
		throw new Error('RPC call to connectivity/recheck failed with error -32002: Access denied');
	};
	reply = await f.hy.recheck('wan');
	assert.equal(reply.ok, false);
	assert.equal(reply.fault.kind, 'denied');

	f.s.answer = function() { return { schema: 1 }; };
	reply = await f.hy.recheck('wan');
	assert.equal(reply.fault.kind, 'malformed');
});

test('mayRecheck gives true, false, or null when the answer is not known', async function() {
	const f = fresh();

	f.s.answer = function() { return { access: true }; };
	assert.equal(await f.hy.mayRecheck(), true);
	assert.equal(f.s.calls[0].object, 'session');
	assert.equal(f.s.calls[0].method, 'access');
	assert.deepEqual(f.s.calls[0].args, [ 'ubus', 'connectivity', 'recheck' ]);
	assert.deepEqual(f.s.calls[0].params, { scope: 'ubus', object: 'connectivity', 'function': 'recheck' });

	f.s.answer = function() { return { access: false }; };
	assert.equal(await f.hy.mayRecheck(), false);

	f.s.answer = function() { return {}; };
	assert.equal(await f.hy.mayRecheck(), null);

	f.s.answer = function() { return 6; };
	assert.equal(await f.hy.mayRecheck(), null);
});

test('guarded turns a throw and a rejection into a report and never rejects', async function() {
	const hy = fresh().hy;
	let reports = [];

	function report(text) { reports.push(text); }

	await hy.guarded(function() { throw new Error('first'); }, report)();
	assert.equal(reports.length, 1);
	assert.match(reports[0], /first/);

	reports = [];
	await hy.guarded(function() { return Promise.reject(new Error('second')); }, report)();
	assert.equal(reports.length, 1);
	assert.match(reports[0], /second/);

	reports = [];
	await hy.guarded(function() { return Promise.resolve(); }, report)();
	assert.deepEqual(reports, [ null ]);
});

test('staleText names the time of the last good answer, or says that there was none', function() {
	const hy = fresh().hy;
	const at = Date.UTC(2026, 0, 1, 12, 0, 0);

	assert.match(hy.staleText({ kind: 'timeout', text: 'No answer.' }, at), /last good:/);
	assert.ok(hy.staleText({ kind: 'timeout', text: 'No answer.' }, at).indexOf(hy.clock(at)) > -1);
	assert.equal(hy.staleText({ kind: 'timeout', text: 'No answer.' }, null), 'No answer.');
});

test('problems names the servers that do not carry', function() {
	const hy = fresh().hy;
	const list = hy.problems({
		bundle_state: 'formed', links_configured: 2,
		links: [
			{ slot: 1, server: '192.0.2.1:443', state: 'carrying' },
			{ slot: 2, server: '192.0.2.2:443', state: 'retrying', last_error: { code: 'LINK_DOWN', ago: 3 } }
		]
	});

	assert.equal(list.length, 1);
	assert.match(list[0], /192\.0\.2\.2:443/);
});

test('problems gives no count and no slot number that the router did not report', function() {
	const hy = fresh().hy;
	const refused = hy.problems({ bundle_state: 'refused', links: [] });
	const counted = hy.problems({ bundle_state: 'refused', links_configured: 3, links: [] });
	const nameless = hy.problems({
		bundle_state: 'formed', links_configured: 2,
		links: [ null, { state: 'retrying' }, { slot: 2, state: 'retrying' } ]
	});

	assert.equal(refused.length, 1);
	assert.match(refused[0], /did not accept Multilink PPP/);
	assert.doesNotMatch(refused[0], /\d|NaN|undefined/);

	assert.equal(counted.length, 1);
	assert.match(counted[0], /the other 2 servers stay idle/);

	assert.deepEqual(nameless, [ 'server - is not connected', 'server 2 is not connected' ]);
});

test('problems takes the IPv6 sentence from the status document alone', function() {
	const hy = fresh().hy;
	const small = hy.problems({
		interface: 'hy', up: true, state: 'up', bundle_state: 'off',
		ipv6: 'mtu_too_small', ipv6_cause: 'configured', link_mru: 1000, ipv6_need: 1280,
		links: [ { slot: 1, state: 'connected' } ]
	});
	const fine = hy.problems({
		interface: 'hy', up: true, state: 'up', bundle_state: 'off', ipv6: 'ok',
		links: [ { slot: 1, state: 'connected' } ]
	});

	assert.equal(small.length, 1);
	assert.equal(small[0], hy.ipv6Notice({ ipv6: 'mtu_too_small', ipv6_cause: 'configured', link_mru: 1000, ipv6_need: 1280 }).text);
	assert.match(small[0], /^IPv6: MTU too small/);
	assert.deepEqual(fine, []);
});

test('shortReasonText covers every reason code concisely', function() {
	const hy = fresh().hy;

	Object.keys(hy.REASONS).forEach(function(code) {
		const short = hy.shortReasonText(code);
		assert.equal(typeof short, 'string', code);
		assert.ok(short.length > 0 && short.length <= 40, code + ': ' + short);
	});
	assert.equal(hy.shortReasonText('CUSTOM_CODE'), 'CUSTOM_CODE');
	assert.equal(hy.shortReasonText(null), null);
});

test('problems reports no errors for idle standby pool slots or a full-capacity bundle', function() {
	const hy = fresh().hy;
	const full = hy.problems({
		bundle_state: 'formed', links_configured: 2, links_pool: 4,
		links: [
			{ slot: 1, server: '192.0.2.1:443', state: 'carrying' },
			{ slot: 2, server: '192.0.2.2:443', state: 'carrying' },
			{ slot: 3, server: '192.0.2.3:443', state: 'idle' },
			{ slot: 4, server: '192.0.2.4:443', state: 'failed', last_event: { code: 'DIAL_TIMEOUT' } }
		]
	});
	const degradedWithStandby = hy.problems({
		bundle_state: 'formed', links_configured: 2, links_pool: 4,
		links: [
			{ slot: 1, server: '192.0.2.1:443', state: 'carrying' },
			{ slot: 2, server: '192.0.2.2:443', state: 'failed', last_event: { code: 'DIAL_TIMEOUT' } },
			{ slot: 3, server: '192.0.2.3:443', state: 'idle' },
			{ slot: 4, server: '192.0.2.4:443', state: 'idle' }
		]
	});

	assert.deepEqual(full, []);
	assert.equal(degradedWithStandby.length, 1);
	assert.match(degradedWithStandby[0], /192\.0\.2\.2:443/);
});
