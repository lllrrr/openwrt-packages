'use strict';

// Rollback watchdog body. Started by config.uc behind `sh -c 'sleep N; ...'`
// after a configuration commit. Restores the saved network file unless the
// change was confirmed before the watchdog woke. Runs independently of rpcd
// and of the browser.

import * as fs from 'fs';
import * as ubus from 'ubus';
import * as util from 'switch-manager.util';

const STATE_FILE = '/tmp/switch-manager/state.json';
const NETWORK_FILE = '/etc/config/network';
// Persistent boot-guard files written by config.uc. They are removed only
// after the matching rollback, so a reboot cannot restore a newer change.
const PENDING_FILE = '/etc/switch-manager/pending.json';
const PENDING_COPY = '/etc/switch-manager/pending.network';

function read_state() {
	try {
		let value = fs.readfile(STATE_FILE);

		if (value == null)
			return null;

		let state = json(value);

		return type(state) == 'object' ? state : null;
	}
	catch (e) {
		return null;
	}
}

function write_state(state) {
	let tmp = STATE_FILE + '.tmp';

	if (fs.writefile(tmp, sprintf('%J', state)) == null)
		return false;

	fs.chmod(tmp, 384);

	return fs.rename(tmp, STATE_FILE) != null;
}

function reload() {
	try {
		let bus = ubus.connect();

		if (bus != null)
			bus.call('network', 'reload');
	}
	catch (e) {
	}
}

let expected = ARGV[0];

if (type(expected) == 'string' && match(expected, /\.uc$/) != null)
	expected = ARGV[1];

// Only the watchdog started for the current change may act. Watchdogs from an
// earlier apply wake up later and must not touch a newer pending change.
if (type(expected) != 'string' || !match(expected, /^[A-Fa-f0-9-]{16,64}$/))
	exit(1);

// Re-read the state under the same lock that guards confirm/apply, so a
// confirmation that lands while this watchdog is waking cannot be overwritten.
// A lock left behind by a killed process is only reclaimed by lock_acquire()
// after LOCK_STALE seconds, so a single failed attempt must not drop the
// rollback: wait for the lock or for the stale one to age out. The command is
// constant and contains no request-derived value.
const LOCK_WAIT_ATTEMPTS = 75;
const LOCK_WAIT_COMMAND = 'sleep 2';

function wait_lock() {
	for (let i = 0; i < LOCK_WAIT_ATTEMPTS; i++) {
		if (util.lock_acquire())
			return true;

		let p = fs.popen(LOCK_WAIT_COMMAND, 'r');

		if (p == null)
			return false;

		p.read('all');
		p.close();
	}

	return false;
}

if (!wait_lock())
	exit(0);

function finish(code) {
	util.lock_release();
	exit(code);
}

let state = read_state();

if (state == null || state.token != expected || state.confirmed || state.rolled_back)
	finish(0);

if (type(state.backup) != 'string' || !match(state.backup, /^\/etc\/switch-manager\/[A-Za-z0-9_.-]+$/)) {
	state.rolled_back = true;
	state.error = 'backup_invalid';
	write_state(state);
	finish(1);
}

let text = fs.readfile(state.backup);

if (text == null) {
	state.rolled_back = true;
	state.error = 'backup_missing';
	write_state(state);
	finish(1);
}

if (fs.writefile(NETWORK_FILE, text) == null) {
	state.rolled_back = true;
	state.error = 'restore_failed';
	write_state(state);
	finish(1);
}

fs.chmod(NETWORK_FILE, 384);

// Marker first, then the copy: an interrupted cleanup leaves no marker that
// points at a missing file.
fs.unlink(PENDING_FILE);
fs.unlink(PENDING_COPY);

reload();

state.rolled_back = true;
state.rolled_back_at = int(clock()[0]);
state.error = null;
write_state(state);

finish(0);
