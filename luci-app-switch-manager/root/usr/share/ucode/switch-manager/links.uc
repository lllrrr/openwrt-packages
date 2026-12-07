'use strict';

// One cached `ip -d -j link show` dump. The command is constant and contains no
// request-derived value. A short cache keeps a single page load from spawning
// the same process several times.

import * as fs from 'fs';
import * as util from 'switch-manager.util';

const CACHE_MS = 1000;

let cache = null;
let cache_at = 0;

export function invalidate() {
	cache = null;
	cache_at = 0;
};

function dump() {
	let p = fs.popen('ip -d -j link show', 'r');

	if (p == null)
		return null;

	let data = null;

	try {
		data = json(p.read('all'));
	}
	catch (e) {
		data = null;
	}

	p.close();

	return type(data) == 'array' ? data : null;
}

export function all() {
	let now = util.clock_ms();

	if (cache != null && now >= cache_at && now - cache_at < CACHE_MS)
		return cache;

	// A failed `ip` invocation is not the same as "no interfaces": retry once
	// so a transient fork or read failure does not blank the port list for a
	// whole second.
	let data = dump();

	if (data == null)
		data = dump();

	cache = data ?? [];
	cache_at = now;

	return cache;
};

export function by_name(name) {
	for (let entry in all())
		if (entry.ifname == name)
			return entry;

	return null;
};

export function bridge_names() {
	let names = [];

	for (let entry in all())
		if (entry.linkinfo?.info_kind == 'bridge')
			push(names, entry.ifname);

	return names;
};
