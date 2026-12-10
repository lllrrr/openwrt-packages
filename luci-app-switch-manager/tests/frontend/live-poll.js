'use strict';

// Behavioural test for the shared 2-second poll: hides/stops without leaving
// a timer behind, refreshes once when the tab becomes visible again, and
// stops when its view leaves the DOM.

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const source = fs.readFileSync(
	path.join(__dirname, '../../htdocs/luci-static/resources/switch-manager/js/live.js'),
	'utf8');

let handlers = {};
let timers = [];
let nextId = 1;

const windowStub = {
	setTimeout(fn, ms) {
		const id = nextId++;
		timers.push({ id, fn, ms });
		return id;
	},
	clearTimeout(id) {
		timers = timers.filter((t) => t.id !== id);
	}
};

const documentStub = {
	hidden: false,
	body: { contains: () => true },
	addEventListener(type, fn) { handlers[type] = fn; },
	removeEventListener(type, fn) {
		if (handlers[type] === fn)
			delete handlers[type];
	}
};

let calls = 0;
const api = {
	live() {
		calls++;
		return Promise.resolve({ status: 'ok', data: {} });
	}
};

const baseclass = { extend: (o) => o };
const live = new Function('baseclass', 'api', 'window', 'document', source)(
	baseclass, api, windowStub, documentStub);

const root = {};
const applied = [];
const poll = live.start(root, (data) => applied.push(data));

function takeTimer() {
	assert.ok(timers.length, 'expected a scheduled timer');
	return timers.shift();
}

function fireVisibility() {
	assert.ok(handlers.visibilitychange, 'visibilitychange listener missing');
	handlers.visibilitychange();
}

async function run() {
	assert.strictEqual(timers.length, 1, 'initial poll must be scheduled');
	assert.strictEqual(timers[0].ms, 2000, 'poll interval must be 2 s');

	takeTimer().fn();
	await Promise.resolve();
	await Promise.resolve();
	assert.strictEqual(calls, 1, 'tick must call getLive once');
	assert.strictEqual(applied.length, 1, 'tick must apply the reply');
	assert.strictEqual(timers.length, 1, 'tick must schedule the next poll');

	// Hidden: the pending timer is dropped and no request is made.
	documentStub.hidden = true;
	fireVisibility();
	assert.strictEqual(timers.length, 0, 'hidden tab must not keep a timer');
	assert.strictEqual(calls, 1, 'hidden tab must not poll');

	// Visible again: one immediate refresh, then the normal interval.
	documentStub.hidden = false;
	fireVisibility();
	await Promise.resolve();
	await Promise.resolve();
	assert.strictEqual(calls, 2, 'becoming visible must refresh once');
	assert.strictEqual(timers.length, 1, 'poll must restart after visibility');

	// A view removed from the DOM stops polling and removes its listener.
	documentStub.body.contains = () => false;
	takeTimer().fn();
	await Promise.resolve();
	assert.strictEqual(timers.length, 0, 'detached view must not reschedule');
	assert.ok(!handlers.visibilitychange, 'detached view must remove its listener');
	assert.strictEqual(calls, 2, 'detached view must not poll');

	// stop() is idempotent and also removes the listener.
	poll.stop();
	assert.strictEqual(timers.length, 0, 'stop must leave no timer');

	console.log('live poll: OK');
}

run().catch((error) => {
	console.error(error);
	process.exit(1);
});
