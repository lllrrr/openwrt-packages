#!/usr/bin/ucode

'use strict';

import * as fs from 'fs';
import * as uloop from 'uloop';
import * as ptb from 'ptb.core';

const DEBOUNCE_MS = 1500;

function collect_added(obj, out) {
	if (type(obj) != 'object')
		return;

	if (type(obj.add) == 'object' && type(obj.add.chain) == 'object') {
		let c = obj.add.chain;
		if (type(c.family) == 'string' && type(c.table) == 'string' && type(c.name) == 'string')
			push(out, sprintf('%s %s %s', lc(c.family), c.table, c.name));
	}

	if (type(obj.nftables) == 'array') {
		for (let item in obj.nftables)
			collect_added(item, out);
	}
}

function extract_added_chains(line) {
	let s = trim(line);
	if (length(s) == 0 || substr(s, 0, 1) != '{')
		return [];

	let parsed;
	try {
		parsed = json(s);
	} catch (e) {
		return [];
	}

	let out = [];
	collect_added(parsed, out);
	return out;
}

function log_monitor(msg, level) {
	ptb.append_log('monitor', msg, level ?? 'info', true);
	warn(sprintf('[monitor] %s\n', msg));
}

function find_matched_chains(added_chains) {
	let uci_data = ptb.load_uci_config();
	if (!uci_data.enabled || length(uci_data.config.chains) == 0)
		return [];

	let wanted = {};
	for (let c in uci_data.config.chains)
		wanted[c] = true;

	let seen = {};
	let matched = [];
	for (let key in added_chains) {
		if (exists(wanted, key) && !exists(seen, key)) {
			seen[key] = true;
			push(matched, key);
		}
	}

	return matched;
}

let nft_pid = null;
let worker_exited = false;
let shutting_down = false;
let exit_code = 0;
let debounce_timer = null;
let recover_proc = null;
let recover_pending = false;
let monitor_task = null;

let schedule_recover;

function run_recover() {
	if (shutting_down || recover_proc)
		return;

	let uci_data = ptb.load_uci_config();
	if (!uci_data.enabled)
		return;

	recover_pending = false;
	recover_proc = uloop.process('/usr/libexec/ptb/ptb.uc', [ 'recover' ], null, (rc) => {
		recover_proc = null;
		if (recover_pending && !shutting_down) {
			recover_pending = false;
			schedule_recover();
		}
	});

	if (!recover_proc)
		log_monitor('failed to spawn ptb.uc recover', 'err');
}

schedule_recover = function() {
	if (shutting_down)
		return;

	if (recover_proc) {
		recover_pending = true;
		return;
	}

	if (debounce_timer) {
		debounce_timer.set(DEBOUNCE_MS);
	} else {
		debounce_timer = uloop.timer(DEBOUNCE_MS, () => {
			debounce_timer = null;
			run_recover();
		});
	}
};

function shutdown() {
	if (shutting_down)
		return;

	shutting_down = true;
	exit_code = 0;
	log_monitor('stopped nftables chain monitor');

	if (debounce_timer) {
		debounce_timer.cancel();
		debounce_timer = null;
	}

	uloop.end();
}

uloop.init();

let sig_term = uloop.signal('SIGTERM', shutdown);
let sig_int = uloop.signal('SIGINT', shutdown);

monitor_task = uloop.task((pipe) => {
	let p = fs.popen('echo $$; exec nft -j monitor chains', 'r');
	if (!p) {
		warn(sprintf('ptb-monitor: fs.popen failed: %s\n', fs.error() ?? 'unknown error'));
		return { type: 'exit', reason: 'spawn_failed', code: -1 };
	}

	let first = p.read('line');
	if (!first || length(first) == 0) {
		let rc = p.close();
		warn(sprintf('ptb-monitor: failed to read monitor pid (code=%s)\n', '' + (rc ?? -1)));
		return { type: 'exit', reason: 'eof', code: rc };
	}

	let pid = int(trim(first));
	if (pid != null && pid > 0)
		pipe.send({ type: 'pid', pid: pid });

	let line;
	while ((line = p.read('line')) != null && length(line) > 0) {
		let added = extract_added_chains(line);
		if (length(added) > 0)
			pipe.send({ type: 'chains_added', chains: added });
	}

	let rc = p.close();
	return { type: 'exit', reason: 'eof', code: rc };
}, (msg) => {
	if (type(msg) != 'object')
		return;

	if (msg.type == 'pid') {
		nft_pid = msg.pid;
	} else if (msg.type == 'chains_added') {
		if (!shutting_down) {
			let matched = find_matched_chains(msg.chains);
			if (length(matched) > 0) {
				log_monitor(sprintf('chain added (%s), scheduling recover in %dms', join(', ', matched), DEBOUNCE_MS));
				schedule_recover();
			}
		}
	} else if (msg.type == 'exit') {
		worker_exited = true;
		if (!shutting_down) {
			exit_code = 1;
			log_monitor(sprintf('worker exited unexpectedly (reason=%s, code=%s)',
				msg.reason ?? 'unknown', '' + (msg.code ?? -1)), 'err');
			if (debounce_timer) {
				debounce_timer.cancel();
				debounce_timer = null;
			}
			uloop.end();
		}
	}
});

if (!monitor_task) {
	log_monitor('failed to start monitor task', 'err');
	uloop.done();
	exit(1);
}

log_monitor('started nftables chain monitor');

uloop.run();

if (debounce_timer) {
	debounce_timer.cancel();
	debounce_timer = null;
}

if (monitor_task && !worker_exited)
	monitor_task.kill();

uloop.done();

if (!worker_exited && nft_pid != null && nft_pid > 0)
	system(sprintf('kill -TERM %d 2>/dev/null', nft_pid));

exit(exit_code);
