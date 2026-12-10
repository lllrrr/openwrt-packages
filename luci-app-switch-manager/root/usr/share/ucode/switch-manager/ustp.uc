'use strict';

// Detection of the user-space STP/RSTP daemon (OpenWrt `ustp`).
//
// The kernel bridge implements 802.1D STP only. When the ustp package is
// installed it provides /sbin/bridge-stp, the helper the kernel calls when a
// bridge is switched to user-space STP. ustp then runs the protocol (RSTP by
// default) inside that bridge. Without the helper the kernel's own STP runs
// and stp_state stays 1.
//
// This module only reads one fixed path and runs one fixed command; it never
// takes a path or command from a request.

import * as fs from 'fs';

export const HELPER = '/sbin/bridge-stp';

function executable(path) {
	let st = fs.stat(path);

	if (st == null || st.type == 'directory')
		return false;

	let perm = st.perm ?? {};

	return perm.user_exec === true || perm.group_exec === true || perm.other_exec === true;
};

export function helper_present() {
	return executable(HELPER);
};

// `ubus list ustp` prints the object name when ustpd is running. The CLI is
// used rather than the ucode ubus module so the probe also works outside an
// ubus context (tests, init scripts) and reports a stopped daemon instead of
// throwing.
//
// One RPC call can ask for the status several times (capabilities, bridge
// list); the result is cached for the lifetime of this short-lived process so
// the probe runs at most once per request.
let daemon_cache = null;

export function daemon_present() {
	if (daemon_cache != null)
		return daemon_cache;

	let p = fs.popen('ubus -S list ustp 2>/dev/null', 'r');
	let out = '';

	if (p) {
		out = p.read('all') ?? '';
		p.close();
	}

	daemon_cache = false;

	for (let line in split(out, '\n'))
		if (trim(line) == 'ustp') {
			daemon_cache = true;
			break;
		}

	return daemon_cache;
};

// The helper is what makes RSTP possible; the daemon is only its current
// state. A daemon that is not running must not be presented as RSTP support.
export function available() {
	return helper_present();
};

export function status() {
	let helper = helper_present();

	return {
		available: helper,
		helper: helper,
		// Without the helper the kernel never hands STP to a user-space
		// daemon, so a running ustpd has no effect and need not be probed.
		daemon: helper ? daemon_present() : false,
		provider: helper ? 'ustp' : null
	};
};
