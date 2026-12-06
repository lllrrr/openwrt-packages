'use strict';

// Read-only 64-bit interface counters and byte-rate calculation. Counter state
// lives in this module; if rpcd restarts, the first sample reports rate 0
// rather than a spike.
//
// Two independent baselines exist: `snapshot()` serves getStatistics and
// `summary()` serves getStatus. Keeping them apart means an overview refresh
// cannot disturb the elapsed interval of a statistics page and vice versa.

import * as util from 'switch-manager.util';

const COUNTERS = [
	'rx_bytes', 'tx_bytes', 'rx_packets', 'tx_packets',
	'rx_errors', 'tx_errors', 'rx_dropped', 'tx_dropped'
];

let previous = {};
let summary_previous = {};

function read_counter(ifname, counter) {
	let value = util.sysfs_sub(ifname, `statistics/${counter}`);

	return value != null && match(value, /^[0-9]+$/) ? value : null;
}

// Drop baselines of interfaces that no longer produced counters, so a removed
// and later re-created interface starts from a clean sample.
function prune(store, seen) {
	let stale = [];

	for (let name in store)
		if (seen[name] !== true)
			push(stale, name);

	for (let name in stale)
		delete store[name];
}

export function snapshot(names) {
	let now = util.clock_ms();
	let elapsed = null;
	let ports = [];
	let seen = {};

	for (let name in names) {
		if (!util.ifname_valid(name))
			continue;

		let counters = {};
		let raw = {};
		let valid = false;

		for (let counter in COUNTERS) {
			let value = read_counter(name, counter);

			counters[counter] = value;

			if (value != null) {
				raw[counter] = int(value);
				valid = true;
			}
		}

		if (!valid)
			continue;

		seen[name] = true;

		let last = previous[name];
		let rates = { rx: 0, tx: 0 };
		let reset = false;

		if (last != null && now > last.at) {
			elapsed = now - last.at;

			for (let dir in [ 'rx', 'tx' ]) {
				let key = `${dir}_bytes`;
				let now_bytes = raw[key];
				let prev_bytes = last.counters[key];

				if (now_bytes == null || prev_bytes == null)
					continue;

				if (now_bytes < prev_bytes) {
					// The counter was reset or the interface re-created.
					reset = true;
					continue;
				}

				rates[dir] = int((now_bytes - prev_bytes) * 1000 / elapsed);
			}
		}

		previous[name] = { at: now, counters: raw };

		push(ports, {
			// Neutral identity: the caller annotates the owning switch
			// provider and its final id.
			id: `port:${name}`,
			provider: null,
			name: name,
			counters: counters,
			rates: rates,
			reset: reset
		});
	}

	prune(previous, seen);

	return { ports: ports, elapsed: elapsed };
};

// Aggregate byte totals and rates for a set of interfaces. Used by getStatus
// for the overview; it never throws when an interface disappears.
export function summary(names) {
	let now = util.clock_ms();
	let seen = {};
	let result = {
		rx: 0, tx: 0,
		rx_bytes: 0, tx_bytes: 0,
		ports: 0, elapsed: null
	};

	for (let name in names) {
		if (!util.ifname_valid(name))
			continue;

		let rx = read_counter(name, 'rx_bytes');
		let tx = read_counter(name, 'tx_bytes');

		if (rx == null && tx == null)
			continue;

		seen[name] = true;
		result.ports++;

		let last = summary_previous[name];
		let counters = {
			rx_bytes: rx != null ? int(rx) : null,
			tx_bytes: tx != null ? int(tx) : null
		};

		if (counters.rx_bytes != null)
			result.rx_bytes += counters.rx_bytes;

		if (counters.tx_bytes != null)
			result.tx_bytes += counters.tx_bytes;

		if (last != null && now > last.at) {
			result.elapsed = now - last.at;

			for (let dir in [ 'rx', 'tx' ]) {
				let key = `${dir}_bytes`;
				let value = counters[key];
				let prev = last.counters[key];

				if (value != null && prev != null && value >= prev)
					result[dir] += int((value - prev) * 1000 / result.elapsed);
			}
		}

		summary_previous[name] = { at: now, counters: counters };
	}

	prune(summary_previous, seen);

	return result;
};

export function reset() {
	previous = {};
	summary_previous = {};
};
