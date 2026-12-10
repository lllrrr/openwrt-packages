'use strict';

// Boot-time rollback guard. config.uc writes `/etc/switch-manager/pending.json`
// plus a copy of the applied network file while a change waits for user
// confirmation. The /tmp watchdog is lost on reboot; this script runs from
// /etc/init.d/switch-manager (START=19, before network at 20) and restores the
// backup when the change was never confirmed.
//
// The applied copy is the safety interlock: if /etc/config/network no longer
// matches it, something else edited the configuration after the apply, and
// restoring an old backup could destroy that work. In that case the marker is
// discarded and the current file is left alone. Nothing here is driven by
// request input; every path is fixed and the backup must be a regular file in
// the app's own directory.

import * as fs from 'fs';

const NETWORK_FILE = '/etc/config/network';
const PENDING_FILE = '/etc/switch-manager/pending.json';
const PENDING_COPY = '/etc/switch-manager/pending.network';
const BACKUP_RE = /^\/etc\/switch-manager\/network\.(backup|manual-[0-9]+)$/;
const TOKEN_RE = /^[A-Fa-f0-9-]{16,64}$/;
const MAX_BACKUP_SIZE = 1048576;

function is_file(path) {
	let st = fs.lstat(path);

	return st != null && st.type == 'file';
}

function cleanup() {
	fs.unlink(PENDING_FILE);
	fs.unlink(PENDING_COPY);
}

// The same minimal check restore_backup() uses before replacing the whole
// network configuration: a truncated or empty file must never be written.
function uci_like(text) {
	for (let line in split(text, '\n')) {
		let clean = trim(line);

		if (match(clean, /^(config|package)[ \t]/) != null)
			return true;
	}

	return false;
}

function main() {
	if (!is_file(PENDING_FILE)) {
		// A non-file marker cannot be trusted; remove it without following it.
		if (fs.lstat(PENDING_FILE) != null)
			fs.unlink(PENDING_FILE);

		return;
	}

	let raw = fs.readfile(PENDING_FILE);

	if (raw == null) {
		fs.unlink(PENDING_FILE);
		return;
	}

	let marker = null;

	try {
		marker = json(raw);
	}
	catch (e) {
		marker = null;
	}

	if (type(marker) != 'object' ||
	    type(marker.token) != 'string' || !match(marker.token, TOKEN_RE) ||
	    type(marker.backup) != 'string' || !match(marker.backup, BACKUP_RE) ||
	    marker.applied != PENDING_COPY) {
		cleanup();
		return;
	}

	if (!is_file(NETWORK_FILE) || !is_file(PENDING_COPY)) {
		cleanup();
		return;
	}

	let applied = fs.readfile(PENDING_COPY);
	let current = fs.readfile(NETWORK_FILE);

	// Any difference means the configuration was edited after the apply. Do
	// not clobber that edit with an older copy.
	if (applied == null || current == null || applied != current) {
		cleanup();
		return;
	}

	if (!is_file(marker.backup)) {
		cleanup();
		return;
	}

	let backup = fs.readfile(marker.backup);

	if (backup == null || length(backup) > MAX_BACKUP_SIZE || !uci_like(backup)) {
		cleanup();
		return;
	}

	if (fs.writefile(NETWORK_FILE, backup) == null)
		return;

	fs.chmod(NETWORK_FILE, 384);
	cleanup();
}

main();
