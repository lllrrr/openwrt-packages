'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const harness = require('./harness.js');

const NOW = Date.UTC(2026, 0, 1, 12, 0, 0);

/**
 * @typedef {Object} OpenForm
 * @property {Object} s The stage.
 * @property {Object} hy The shared module.
 * @property {Object} proto The members of the protocol class.
 * @property {Object<string, Object>} options The options of the interface form, by name.
 */

/**
 * @param {Object<string, *>} [over] Options that are added to the section of the interface "hy".
 * @returns {Object<string, Object<string, *>>} A network configuration with two WANs, a LAN and two Hysteria 2 interfaces.
 */
function network(over) {
	return {
		globals: { '.name': 'globals', '.type': 'globals' },
		loopback: { '.name': 'loopback', '.type': 'interface', proto: 'static' },
		lan: { '.name': 'lan', '.type': 'interface', proto: 'static' },
		wwan: { '.name': 'wwan', '.type': 'interface', proto: 'dhcp' },
		wan: { '.name': 'wan', '.type': 'interface', proto: 'dhcp' },
		hy: Object.assign({ '.name': 'hy', '.type': 'interface', proto: 'hysteria' }, over),
		hy2: { '.name': 'hy2', '.type': 'interface', proto: 'hysteria' }
	};
}

/**
 * Loads the protocol class on a fresh stage and builds its form.
 *
 * @param {Object<string, Object<string, *>>} sections The network configuration.
 * @param {function(Object): *} answer What an rpc call resolves to.
 * @returns {OpenForm}
 */
function openForm(sections, answer) {
	const s = harness.stage();
	const hy = harness.loadShared(s);
	const proto = harness.loadProtocol(s, hy);
	const section = harness.formSection();

	s.uciData = { network: sections };
	s.answer = answer;
	proto.renderFormOptions(section);

	return { s: s, hy: hy, proto: proto, options: section.options };
}

/**
 * @param {boolean} up
 * @param {?string[]} upstream The errors that netifd has for the interface.
 * @returns {Object} An object with the members of a protocol instance that getI18n and getErrors use.
 */
function instance(up, upstream) {
	return {
		sid: 'hy',
		isUp: function() { return up; },
		'super': function() { return upstream; }
	};
}

/**
 * @returns {function(Object): Object} An answer with the uplinks wwan, wan and hy, and one name that no uplink can have.
 */
function uplinkList() {
	return function() { return { schema: 2, uplinks: [ 'wwan', 'wan', 'bad name', 'hy' ] }; };
}

test('the protocol registers the sentence of each reason code', function() {
	const s = harness.stage();
	const hy = harness.loadShared(s);
	const proto = harness.loadProtocol(s, hy);

	assert.deepEqual(s.errorCodes, hy.REASONS);
	assert.equal(typeof s.errorCodes.OPTION_ERROR, 'string');
	assert.equal(typeof s.errorCodes.AUTH_TOPEER_FAILED, 'string');
	assert.equal(s.protocols.hysteria, proto);
});

test('the dial gate selector lists any uplink, off, the measured uplinks and the other interfaces', async function() {
	const f = openForm(network(), uplinkList());
	const o = f.options.connectivity_gate;
	const value = await harness.formValue(o, 'hy');

	assert.equal(value, undefined);
	assert.deepEqual(o.keylist, [ '', '0', 'wan', 'wwan', 'lan' ]);
	assert.deepEqual(o.vallist, [
		'any uplink',
		'off: dial without waiting',
		'wan (uplink that connectivityd measures)',
		'wwan (uplink that connectivityd measures)',
		'lan (interface that connectivityd does not measure now)'
	]);
	assert.match(o.description, /^This interface dials only after/);
	assert.doesNotMatch(o.description, /<strong>/);
	assert.equal(f.s.calls.length, 1);
	assert.equal(f.s.calls[0].object, 'connectivity');
	assert.equal(f.s.calls[0].method, 'list');
});

test('the dial gate selector keeps the value the interface has now and says what it means', async function() {
	const cases = [
		{ value: '1', label: 'any uplink (written as "1")' },
		{ value: 'yes', label: 'any uplink (written as "yes")' },
		{ value: 'on', label: 'any uplink (written as "on")' },
		{ value: 'true', label: 'any uplink (written as "true")' },
		{ value: 'auto', label: 'any uplink (written as "auto")' },
		{ value: 'no', label: 'off: dial without waiting (written as "no")' },
		{ value: 'off', label: 'off: dial without waiting (written as "off")' },
		{ value: 'false', label: 'off: dial without waiting (written as "false")' },
		{ value: 'disabled', label: 'off: dial without waiting (written as "disabled")' },
		{ value: 'ghost', label: 'ghost (set now; no uplink or interface of this name is known)' },
		{ value: 'bad name', label: 'bad name (set now; not a name an uplink can have, so the gate is off)' }
	];
	let i, f, o;

	for (i = 0; i < cases.length; i++) {
		f = openForm(network({ connectivity_gate: cases[i].value }), uplinkList());
		o = f.options.connectivity_gate;

		assert.equal(await harness.formValue(o, 'hy'), cases[i].value);
		assert.deepEqual(o.keylist, [ '', '0', 'wan', 'wwan', 'lan', cases[i].value ]);
		assert.equal(o.vallist[5], cases[i].label);
	}

	for (i = 0; i < 3; i++) {
		f = openForm(network({ connectivity_gate: [ '0', 'wan', 'lan' ][i] }), uplinkList());
		o = f.options.connectivity_gate;

		assert.equal(await harness.formValue(o, 'hy'), [ '0', 'wan', 'lan' ][i]);
		assert.deepEqual(o.keylist, [ '', '0', 'wan', 'wwan', 'lan' ]);
	}
});

test('the dial gate selector says why the uplinks are not known and still lists the interfaces', async function() {
	const cases = [
		{ answer: function() { return 4; }, says: /connectivityd does not answer on this router now/ },
		{ answer: function() { return 6; }, says: /This login may not read the uplinks of connectivityd/ },
		{ answer: function() { return 7; }, says: /connectivityd did not answer in time/ },
		{ answer: function() { return 9; }, says: /The uplinks of connectivityd could not be read/ },
		{ answer: function() { return { schema: 2 }; }, says: /The uplinks of connectivityd could not be read/ },
		{ answer: function() { throw new Error('XHR request aborted by browser'); }, says: /The uplinks of connectivityd could not be read/ }
	];
	let i, f, o;

	for (i = 0; i < cases.length; i++) {
		f = openForm(network({ connectivity_gate: 'wan' }), cases[i].answer);
		o = f.options.connectivity_gate;

		assert.equal(await harness.formValue(o, 'hy'), 'wan', 'case ' + i);
		assert.deepEqual(o.keylist, [ '', '0', 'lan', 'wan', 'wwan' ], 'case ' + i);
		assert.deepEqual(o.vallist.slice(2), [ 'lan (interface)', 'wan (interface)', 'wwan (interface)' ], 'case ' + i);
		assert.match(o.description, /^This interface dials only after/, 'case ' + i);
		assert.match(o.description, cases[i].says, 'case ' + i);
		assert.match(o.description, /so the list holds the interfaces of the network configuration only/, 'case ' + i);
	}
});

test('the route pin checkbox reads each word that the handler reads as pin off', async function() {
	const cases = [
		{ stored: '1', value: '1', checked: true },
		{ stored: 'yes', value: '1', checked: true },
		{ stored: 'on', value: '1', checked: true },
		{ stored: 'true', value: '1', checked: true },
		{ stored: '0', value: '0', checked: false },
		{ stored: 'no', value: 'no', checked: false }
	];
	let i, f, o, value;

	for (i = 0; i < cases.length; i++) {
		f = openForm(network({ nohostroute: cases[i].stored }), uplinkList());
		o = f.options.nohostroute;
		value = await harness.formValue(o, 'hy');

		assert.equal(value, cases[i].value, cases[i].stored);
		assert.equal(((value != null) ? value : o.default) == o.enabled, cases[i].checked, cases[i].stored);
	}

	f = openForm(network(), uplinkList());
	o = f.options.nohostroute;
	value = await harness.formValue(o, 'hy');

	assert.equal(value, null);
	assert.equal(o.default, '0');
	assert.equal(((value != null) ? value : o.default) == o.enabled, false);
	assert.equal(await harness.formValue(o, 'absent'), null);
});

test('the Protocol row counts the servers and passes a link entry that is not a document', async function() {
	const s = harness.stage();
	const hy = harness.loadShared(s);
	const proto = harness.loadProtocol(s, hy);
	const doc = {
		interface: 'hy', up: true, state: 'up', multilink: true, bundle_state: 'formed',
		links_configured: 3, servers_ignored: 0,
		links: [ null, { slot: 1, state: 'carrying' }, { slot: 2, state: 'carrying' }, { slot: 3, state: 'retrying' } ]
	};

	s.answer = function() { return { interfaces: [ doc ] }; };

	assert.equal(proto.getI18n.call(instance(true, null)), 'Hysteria2 PPP');
	assert.equal(proto.getI18n.call({ sid: '__dummy__' }), 'Hysteria2 PPP');
	assert.equal(s.polled.length, 1);

	await s.polled[0]();

	assert.equal(proto.getI18n.call(instance(true, null)), 'Hysteria2 PPP — 2 of 3 servers');
	assert.equal(proto.getI18n.call(instance(false, null)), 'Hysteria2 PPP');
	assert.deepEqual(proto.getErrors.call(instance(true, null)), [ 'server 3 is not connected' ]);
});

test('the Error row gets one line while the last poll failed, with the time of the last good answer', async function(t) {
	const s = harness.stage();
	const hy = harness.loadShared(s);
	const proto = harness.loadProtocol(s, hy);
	const healthy = {
		interface: 'hy', up: true, state: 'up', multilink: false, bundle_state: 'off',
		links_configured: 1, servers_ignored: 0, ipv6: 'ok', links: [ { slot: 1, state: 'connected' } ]
	};
	let errors;

	t.mock.timers.enable({ apis: [ 'Date' ], now: NOW });

	s.answer = function() { return { interfaces: [ healthy ] }; };

	assert.equal(proto.getErrors.call(instance(true, null)), null);
	assert.equal(s.polled.length, 1);

	await s.polled[0]();

	assert.equal(proto.getErrors.call(instance(true, null)), null);
	assert.deepEqual(proto.getErrors.call(instance(true, [ 'netifd error' ])), [ 'netifd error' ]);

	s.answer = function() { return 7; };
	await s.polled[0]();

	errors = proto.getErrors.call(instance(true, [ 'netifd error' ]));

	assert.equal(errors.length, 2);
	assert.equal(errors[0], 'netifd error');
	assert.match(errors[1], /did not answer the router in time/);
	assert.match(errors[1], /last good answer, received at/);
	assert.ok(errors[1].indexOf(hy.clock(NOW)) > -1);
	assert.equal(proto.getI18n.call(instance(true, null)), 'Hysteria2 PPP');
	assert.equal(proto.getErrors.call(instance(false, null)), null);
	assert.deepEqual(proto.getErrors.call(instance(false, [ 'netifd error' ])), [ 'netifd error' ]);

	s.answer = function() { return { interfaces: [ healthy ] }; };
	await s.polled[0]();

	assert.equal(proto.getErrors.call(instance(true, null)), null);
});

test('the Error row says that the status service is absent after the shared poll has ended', async function() {
	const s = harness.stage();
	const hy = harness.loadShared(s);
	const proto = harness.loadProtocol(s, hy);
	let tick, errors;

	s.answer = function() { return 4; };

	assert.equal(proto.getErrors.call(instance(true, null)), null);

	tick = s.polled[0];
	await tick();
	await tick();
	await tick();

	errors = proto.getErrors.call(instance(true, null));

	assert.deepEqual(s.polled, []);
	assert.equal(errors.length, 1);
	assert.match(errors[0], /has no "hysteria" status service/);
	assert.match(errors[0], /does not ask again until the page is loaded again/);
	assert.equal(proto.getI18n.call(instance(true, null)), 'Hysteria2 PPP');
	assert.deepEqual(s.polled, []);
});

test('DNS service discovery and DNS server override options validate syntax and dependencies', function() {
	const f = openForm(network({ dns_discovery: '1' }), uplinkList());
	const disc = f.options.dns_discovery;
	const srv = f.options.dns_server;

	assert.equal(disc.default, '0');
	assert.deepEqual(srv.dependencies, [ [ 'dns_discovery', '1' ] ]);

	[
		'',
		'8.8.8.8',
		'127.0.0.1:5335',
		'2001:4860:4860::8888',
		'[2606:4700:4700::1111]:53',
		'udp://1.1.1.1:53',
		'tcp://9.9.9.9',
		'tls://dns.quad9.net',
		'tls://1.1.1.1:853',
		'https://1.1.1.1/dns-query',
		'https://dns.google'
	].forEach(function(valid) {
		assert.equal(srv.validate.call(srv, 'hy', valid), true, 'expected valid: ' + valid);
	});

	[
		'dns.google',
		'http://1.1.1.1/dns-query',
		'8.8.8.8:0',
		'8.8.8.8:70000',
		'udp://dns.google',
		'tls://1.1.1.1/path',
		'https://1.1.1.1/dns-query?x=1',
		'0.0.0.0',
		'::'
	].forEach(function(bad) {
		assert.equal(srv.validate.call(srv, 'hy', bad), f.hy.REASONS.DNS_SERVER_INVALID, 'expected invalid: ' + bad);
	});

	assert.equal(f.options.camouflage_server_ip.validate.call(f.options.camouflage_server_ip, 'hy', '198.51.100.1'),
		f.hy.REASONS.CAMOUFLAGE_SERVER_IP_MULTILINK);
	assert.equal(f.options.config_file.validate.call(f.options.config_file, 'hy', '/etc/hysteria/custom.yaml'),
		f.hy.REASONS.MLPPP_CONFIG_FILE_CONFLICT);
});

test('port hopping options validate ranges, intervals, and uniform port replacement duplicates', function() {
	const fOff = openForm(network({ server: 'example.com:443', extra_server: [ 'example.com:8443' ] }), uplinkList());
	assert.equal(fOff.options.server.validate.call(fOff.options.server, 'hy'), true);

	const fOn = openForm(network({
		port_hop_enabled: '1',
		port_hop_range: '20000-50000'
	}), uplinkList());

	assert.deepEqual(fOn.options.port_hop_range.dependencies, [ [ 'port_hop_enabled', '1' ] ]);
	assert.deepEqual(fOn.options.hop_interval.dependencies, [ [ 'port_hop_enabled', '1' ] ]);

	assert.equal(fOn.options.port_hop_range.validate.call(fOn.options.port_hop_range, 'hy', '20000-50000'), true);
	assert.equal(fOn.options.port_hop_range.validate.call(fOn.options.port_hop_range, 'hy', '443,8443'), true);
	assert.equal(fOn.options.port_hop_range.validate.call(fOn.options.port_hop_range, 'hy', ''), fOn.hy.REASONS.PORT_HOP_RANGE_MISSING);
	assert.equal(fOn.options.port_hop_range.validate.call(fOn.options.port_hop_range, 'hy', '443'), fOn.hy.REASONS.PORT_HOP_RANGE_INVALID);
	assert.equal(fOn.options.port_hop_range.validate.call(fOn.options.port_hop_range, 'hy', '5000-4000'), fOn.hy.REASONS.PORT_HOP_RANGE_INVALID);

	assert.equal(fOn.options.hop_interval.validate.call(fOn.options.hop_interval, 'hy', ''), true);
	assert.equal(fOn.options.hop_interval.validate.call(fOn.options.hop_interval, 'hy', '30s'), true);
	assert.equal(fOn.options.hop_interval.validate.call(fOn.options.hop_interval, 'hy', '10s-30s'), true);
	assert.equal(fOn.options.hop_interval.validate.call(fOn.options.hop_interval, 'hy', '4s'), fOn.hy.REASONS.HOP_INTERVAL_INVALID);
	assert.equal(fOn.options.hop_interval.validate.call(fOn.options.hop_interval, 'hy', '30s-10s'), fOn.hy.REASONS.HOP_INTERVAL_INVALID);

	// Simulate user typing example.com:443 and example.com:8443 in the form while port_hop_enabled=1:
	const fakeMap = {
		lookupOption: function(name) {
			const vals = {
				server: 'example.com:443',
				extra_server: [ 'example.com:8443' ],
				port_hop_enabled: '1',
				port_hop_range: '20000-50000'
			};
			return [ { formvalue: function() { return vals[name]; } } ];
		}
	};
	fOn.options.server.map = fakeMap;
	const verdict = fOn.options.server.validate.call(fOn.options.server, 'hy');
	assert.equal(typeof verdict, 'string');
	assert.match(verdict, /example\.com:20000-50000/);
});

test('per-link download and upload bandwidth fields validate Brutal rates and BBR opt-out', function() {
	const f = openForm(network(), uplinkList());
	const down = f.options.bandwidth_down;
	const up = f.options.bandwidth_up;

	assert.equal(down.placeholder, 'bbr');
	assert.equal(up.placeholder, 'bbr');

	[ '', '10 mbps', '25Mbps', '500 kbps', '100m', '1 gbps', '0', 'auto', 'bbr', 'BBR' ].forEach(function(valid) {
		assert.equal(down.validate.call(down, 'hy', valid), true, 'expected valid: ' + valid);
		assert.equal(up.validate.call(up, 'hy', valid), true, 'expected valid: ' + valid);
	});

	[ '10', '0 mbps', '-5 mbps', 'fast', '10.5 mbps' ].forEach(function(bad) {
		assert.equal(down.validate.call(down, 'hy', bad), f.hy.REASONS.BANDWIDTH_INVALID, 'expected invalid: ' + bad);
		assert.equal(up.validate.call(up, 'hy', bad), f.hy.REASONS.BANDWIDTH_INVALID, 'expected invalid: ' + bad);
	});
});

test('max_links validates auto, 0, and 1..16 with multilink dependencies', function() {
	const f = openForm(network(), uplinkList());
	const ml = f.options.max_links;

	assert.equal(ml.placeholder, 'auto');
	assert.deepEqual(ml.dependencies, [ [ 'multilink', 'auto' ], [ 'multilink', '1' ] ]);

	[ '', '0', 'auto', 'AUTO', '1', '8', '12', '16' ].forEach(function(valid) {
		assert.equal(ml.validate.call(ml, 'hy', valid), true, 'expected valid: ' + valid);
	});

	[ '-1', '17', '100', '01', '1.5', 'many' ].forEach(function(bad) {
		assert.equal(ml.validate.call(ml, 'hy', bad), f.hy.REASONS.MAX_LINKS_INVALID, 'expected invalid: ' + bad);
	});
});
