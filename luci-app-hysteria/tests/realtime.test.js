'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const harness = require('./harness.js');

/**
 * @returns {Object} The arithmetic of the realtime view, loaded on a fresh stage.
 */
function arithmetic() {
	const s = harness.stage();

	return harness.loadRealtime(s, harness.loadShared(s)).arithmetic;
}

test('ceiling gives a round figure at or above the peak, and 1 for no traffic', function() {
	const a = arithmetic();

	assert.equal(a.ceiling(0), 1);
	assert.equal(a.ceiling(-5), 1);
	assert.equal(a.ceiling(NaN), 1);
	assert.equal(a.ceiling(1), 1);
	assert.equal(a.ceiling(1.5), 2);
	assert.equal(a.ceiling(3), 5);
	assert.equal(a.ceiling(7), 10);
	assert.equal(a.ceiling(12000), 20000);
	assert.equal(a.ceiling(450000), 500000);
});

test('ruleStep keeps the time marks under seven', function() {
	const a = arithmetic();

	assert.equal(a.ruleStep(20), 5);
	assert.equal(a.ruleStep(30), 5);
	assert.equal(a.ruleStep(31), 10);
	assert.equal(a.ruleStep(60), 10);
	assert.equal(a.ruleStep(600), 120);
	assert.equal(a.ruleStep(100000), 600);
});

test('ageText uses minutes only when the spacing is whole minutes', function() {
	const a = arithmetic();

	assert.equal(a.ageText(45, 15), '45s');
	assert.equal(a.ageText(120, 60), '2m');
});

test('series aligns the links that share a step and drops the others', function() {
	const a = arithmetic();
	const s = a.series({ links: [
		{ slot: 1, state: 'carrying', hist_step_ms: 1000, hist: '10:20,30:40,50:60' },
		{ slot: 2, state: 'carrying', hist_step_ms: 1000, hist: '1:2' },
		{ slot: 3, state: 'carrying', hist_step_ms: 500, hist: '1:2' },
		{ slot: 4, state: 'retrying' }
	] });

	assert.equal(s.step, 1000);
	assert.equal(s.len, 3);
	assert.equal(s.links.length, 2);
	assert.equal(s.links[0].link.slot, 1);
	assert.equal(s.links[1].link.slot, 2);
	assert.notEqual(s.links[0].colour, s.links[1].colour);

	assert.deepEqual(a.series(null), { step: 0, len: 0, links: [] });
	assert.deepEqual(a.series({ interface: 'hy', up: false, state: 'waiting' }), { step: 0, len: 0, links: [] });
});

test('valueAt is zero before the series of a link begins', function() {
	const a = arithmetic();
	const entry = { rates: [ { rx: 5, tx: 6 } ] };

	assert.equal(a.valueAt(entry, 0, 3, 'rx'), 0);
	assert.equal(a.valueAt(entry, 1, 3, 'tx'), 0);
	assert.equal(a.valueAt(entry, 2, 3, 'rx'), 5);
	assert.equal(a.valueAt(entry, 2, 3, 'tx'), 6);
});

test('emptyLines has a different text for each state of an interface', function() {
	const a = arithmetic();
	const gone = a.emptyLines(null);
	const waiting = a.emptyLines({ interface: 'hy', up: false, state: 'waiting', gate: { held: false, follows: 'any' } });
	const held = a.emptyLines({ interface: 'hy', up: false, state: 'held', gate: { held: true, follows: 'uplink', uplink: 'wan' } });
	const down = a.emptyLines({ interface: 'hy', up: false, state: 'down', links: [] });
	const unknown = a.emptyLines({ interface: 'hy', state: 'unknown' });
	const idle = a.emptyLines({ interface: 'hy', up: true, state: 'up', links: [ { slot: 1, state: 'retrying' } ] });
	const quiet = a.emptyLines({ interface: 'hy', up: true, state: 'up', links: [ { slot: 1, state: 'carrying' } ] });
	const first = [ gone, waiting, held, down, unknown, idle, quiet ].map(function(lines) { return lines[0]; });

	assert.match(gone[0], /no longer reports/);
	assert.match(waiting[0], /^Waiting to dial/);
	assert.match(held[0], /^Held down by the dial gate/);
	assert.match(down[0], /is down/);
	assert.match(unknown[0], /without a state/);
	assert.match(idle[0], /no server link is connected/);
	assert.match(quiet[0], /No per-server measurements/);
	assert.equal(new Set(first).size, first.length);
});
