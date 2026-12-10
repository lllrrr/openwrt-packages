'use strict';

// Shared helpers for the Switch Manager backend. This module only reads fixed
// kernel and system paths; it never accepts a path from a client.

import * as fs from 'fs';

export const SYS_NET = '/sys/class/net';

const IFNAME_RE = /^[A-Za-z0-9_.-]{1,15}$/;
const ATTR_RE = /^[A-Za-z0-9_.-]+$/;
const COMMAND_RE = /^[A-Za-z0-9_.-]{1,32}$/;

export function ifname_valid(name) {
	return type(name) == 'string' &&
		match(name, IFNAME_RE) != null &&
		name != '.' && name != '..';
};

export function read_text(path) {
	let value = fs.readfile(path);

	return value != null ? trim(value) : null;
};

export function read_int(path) {
	let value = read_text(path);

	if (value == null || !match(value, /^-?[0-9]+$/))
		return null;

	return int(value);
};

// Read one sysfs attribute of a validated interface name.
export function sysfs(ifname, attr) {
	if (!ifname_valid(ifname) || !match(attr, ATTR_RE))
		return null;

	return read_text(`${SYS_NET}/${ifname}/${attr}`);
};

export function sysfs_int(ifname, attr) {
	let value = sysfs(ifname, attr);

	if (value == null || !match(value, /^-?[0-9]+$/))
		return null;

	return int(value);
};

// Read a sysfs attribute below the interface directory, e.g.
// `statistics/rx_bytes`. Every path segment is validated; the subpath is
// always constructed by backend code, never taken from a request.
export function sysfs_sub(ifname, subpath) {
	if (!ifname_valid(ifname) || type(subpath) != 'string')
		return null;

	for (let part in split(subpath, '/'))
		if (!match(part, ATTR_RE))
			return null;

	return read_text(`${SYS_NET}/${ifname}/${subpath}`);
};

export function sysfs_sub_int(ifname, subpath) {
	let value = sysfs_sub(ifname, subpath);

	if (value == null || !match(value, /^-?[0-9]+$/))
		return null;

	return int(value);
};

export function stat_is_dir(path) {
	let st = fs.stat(path);

	return st != null && st.type == 'directory';
};

export function stat_is_file(path) {
	let st = fs.stat(path);

	return st != null && (st.type == 'file' || st.type == 'link');
};

export function basename(path) {
	let m = match(path ?? '', /\/([^\/]+)$/);

	return m ? m[1] : null;
};

export function readlink_basename(path) {
	let target = fs.readlink(path);

	return target != null ? basename(target) : null;
};

export function driver(ifname) {
	if (!ifname_valid(ifname))
		return null;

	return readlink_basename(`${SYS_NET}/${ifname}/device/driver`);
};

// The netdev that carries a DSA switch's traffic exposes a `dsa` directory.
// It is a master interface, never an access port.
export function is_dsa_conduit(ifname) {
	if (!ifname_valid(ifname))
		return false;

	return stat_is_dir(`${SYS_NET}/${ifname}/dsa`);
};

export function is_wireless(ifname) {
	if (!ifname_valid(ifname))
		return false;

	// Standard cfg80211 netdevs expose a `wireless` directory. Some vendor
	// drivers (ath12k on QSDK) do not create it and only provide a `phy80211`
	// link, so check both before classifying an interface as wired.
	return stat_is_dir(`${SYS_NET}/${ifname}/wireless`) ||
		stat_is_dir(`${SYS_NET}/${ifname}/phy80211`);
};

export function netdevs() {
	let list = fs.lsdir(SYS_NET);

	return type(list) == 'array' ? sort(list) : [];
};

// Monotonic milliseconds, used for traffic rates.
export function clock_ms() {
	let c = clock();

	return c[0] * 1000 + int(c[1] / 1000000);
};

// Check for a binary from a fixed internal list, never from request input.
export function command_exists(name) {
	if (type(name) != 'string' || !match(name, COMMAND_RE))
		return false;

	let p = fs.popen(`command -v ${name}`, 'r');
	let found = false;

	if (p) {
		let out = p.read('all');

		found = type(out) == 'string' && length(trim(out)) > 0;
		p.close();
	}

	return found;
};

// Serialize configuration changes. mkdir() is atomic on the filesystem, so
// two concurrent RPC calls cannot both enter apply/confirm/rollback. A lock
// left behind by a killed process is ignored after LOCK_STALE seconds; the
// stale directory is renamed first so only one process can reclaim it.
const LOCK_DIR = '/tmp/switch-manager/lock';
const LOCK_STALE = 120;

function ensure_state_dir() {
	let st = fs.lstat('/tmp/switch-manager');

	if (st != null) {
		if (st.type != 'directory')
			return false;

		fs.chmod('/tmp/switch-manager', 448);

		return true;
	}

	if (fs.mkdir('/tmp/switch-manager') == null)
		return false;

	fs.chmod('/tmp/switch-manager', 448);

	return true;
}

export function lock_acquire() {
	if (!ensure_state_dir())
		return false;

	if (fs.mkdir(LOCK_DIR) != null)
		return true;

	let st = fs.lstat(LOCK_DIR);

	if (st == null)
		return fs.mkdir(LOCK_DIR) != null;

	if (st.type != 'directory')
		return false;

	if (int(clock()[0]) - int(st.mtime) < LOCK_STALE)
		return false;

	let stale = `${LOCK_DIR}.stale-${int(clock()[0])}-${int(clock()[1])}`;

	if (fs.rename(LOCK_DIR, stale) == null)
		return false;

	fs.rmdir(stale);

	return fs.mkdir(LOCK_DIR) != null;
};

export function lock_release() {
	fs.rmdir(LOCK_DIR);
};

export function has(list, value) {
	for (let item in list)
		if (item == value)
			return true;

	return false;
};

export function unique(list) {
	let out = [];

	for (let item in list)
		if (!has(out, item))
			push(out, item);

	return out;
};
