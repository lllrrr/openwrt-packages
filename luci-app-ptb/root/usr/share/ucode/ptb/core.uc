'use strict';

import * as fs from 'fs';
import { cursor } from 'uci';

const COMMENT_PREFIX = 'ptb-bypass-mac-';
const STATE_DIR = '/var/run/ptb';
const STATE_FILE = '/var/run/ptb/state.json';
const LOCK_FILE = '/var/run/ptb/ptb.lock';
const DEFAULT_VERSION = '1.1.0';
const VERSION_FILE = '/usr/share/ucode/ptb/version';
const LOG_FILE = '/var/run/ptb/ptb.log';
const LOG_LOCK_FILE = '/var/run/ptb/log.lock';
const LOG_MAX_LINES = 100;
const VALID_FAMILIES = {
	inet: true,
	ip: true,
	ip6: true,
	arp: true,
	bridge: true,
	netdev: true
};

function ensure_state_dir() {
	if (!fs.stat('/var/run'))
		fs.mkdir('/var/run', 0755);
	if (!fs.stat(STATE_DIR))
		fs.mkdir(STATE_DIR, 0755);
}

function read_state() {
	let raw = fs.readfile(STATE_FILE);
	if (!raw)
		return null;
	try {
		return json(raw);
	} catch (e) {
		return null;
	}
}

function write_state(state) {
	ensure_state_dir();
	fs.writefile(STATE_FILE, sprintf('%J\n', state));
}

function with_lock(fn) {
	ensure_state_dir();
	let lock_fh = fs.open(LOCK_FILE, 'w');
	if (lock_fh)
		lock_fh.lock('x');
	let err = null;
	let res;
	try {
		res = fn();
	} catch (e) {
		err = e;
	}
	if (lock_fh) {
		lock_fh.lock('u');
		lock_fh.close();
	}
	if (err != null)
		die(err);
	return res;
}

function sync_monitor_service() {
	if (fs.stat('/etc/init.d/ptb') !== null)
		run_cmd('PTB_SKIP_RECOVER=1 /etc/init.d/ptb reload');
}

function get_app_version() {
	let raw = fs.readfile(VERSION_FILE);
	if (type(raw) == 'string') {
		let v = trim(raw);
		if (length(v) > 0)
			return v;
	}
	return DEFAULT_VERSION;
}

function format_timestamp() {
	let t = localtime();
	if (type(t) != 'object')
		return '' + time();
	return sprintf('%04d-%02d-%02d %02d:%02d:%02d', t.year, t.mon, t.mday, t.hour, t.min, t.sec);
}

function with_log_lock(fn) {
	ensure_state_dir();
	let lock_fh = fs.open(LOG_LOCK_FILE, 'w');
	if (lock_fh)
		lock_fh.lock('x');
	let err = null;
	let res;
	try {
		res = fn();
	} catch (e) {
		err = e;
	}
	if (lock_fh) {
		lock_fh.lock('u');
		lock_fh.close();
	}
	if (err != null)
		die(err);
	return res;
}

function syslog_message(tag, msg, level) {
	let prio = (level == 'err') ? 'daemon.err' : ((level == 'warn') ? 'daemon.warn' : 'daemon.info');
	system([ 'logger', '-t', 'ptb', '-p', prio, sprintf('[%s] %s', tag, msg) ]);
}

export function append_log(tag, messages, level, skip_syslog) {
	let items = (type(messages) == 'string') ? [ messages ] : messages;
	if (type(items) != 'array')
		return;

	let clean = [];
	for (let m in items) {
		if (type(m) == 'string') {
			let s = trim(m);
			if (length(s) > 0)
				push(clean, s);
		}
	}
	if (length(clean) == 0)
		return;

	let ts = format_timestamp();
	with_log_lock(() => {
		let lines = [];
		let existing = fs.readfile(LOG_FILE);
		if (type(existing) == 'string' && length(existing) > 0) {
			for (let line in split(existing, '\n')) {
				if (length(line) > 0)
					push(lines, line);
			}
		}
		for (let m in clean)
			push(lines, sprintf('%s [%s] %s', ts, tag, m));

		if (length(lines) > LOG_MAX_LINES)
			lines = slice(lines, length(lines) - LOG_MAX_LINES);

		fs.writefile(LOG_FILE, join('\n', lines) + '\n');
	});

	if (!skip_syslog) {
		for (let m in clean)
			syslog_message(tag, m, level);
	}
};

function read_log_lines() {
	return with_log_lock(() => {
		let raw = fs.readfile(LOG_FILE);
		if (type(raw) != 'string' || length(raw) == 0)
			return [];
		let lines = [];
		for (let line in split(raw, '\n')) {
			if (length(line) > 0)
				push(lines, line);
		}
		if (length(lines) > LOG_MAX_LINES)
			lines = slice(lines, length(lines) - LOG_MAX_LINES);
		return lines;
	});
}

export function op_get_logs() {
	return {
		ok: true,
		logs: read_log_lines()
	};
};

export function op_clear_logs() {
	with_log_lock(() => {
		ensure_state_dir();
		fs.writefile(LOG_FILE, '');
	});
	return {
		ok: true,
		logs: []
	};
};

function run_cmd(cmd) {
	let p = fs.popen(cmd + ' 2>&1', 'r');
	if (!p)
		return { ok: false, code: -1, output: 'Failed to spawn command' };
	let out = p.read('all') || '';
	let rc = p.close();
	return {
		ok: (rc === 0),
		code: (rc === null) ? -1 : rc,
		output: trim(out)
	};
}

function normalize_mac(mac) {
	if (type(mac) != 'string')
		return null;
	let s = lc(trim(mac));
	if (!match(s, /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/))
		return null;
	return s;
}

function shell_quote(s) {
	return "'" + replace('' + s, "'", "'\\''") + "'";
}

function is_valid_ident(s) {
	return (type(s) == 'string' && length(s) > 0 && length(s) <= 128 && match(s, /^[a-zA-Z0-9_.-]+$/));
}

function parse_chain_target(raw) {
	if (type(raw) != 'string')
		return null;
	let s = trim(raw);
	if (length(s) == 0 || length(s) > 300)
		return null;

	let parts = split(s, /\s+/);
	let family, table, chain;
	if (length(parts) == 1) {
		family = 'inet';
		table = 'fw4';
		chain = parts[0];
	} else if (length(parts) == 2) {
		family = 'inet';
		table = parts[0];
		chain = parts[1];
	} else if (length(parts) == 3) {
		family = lc(parts[0]);
		table = parts[1];
		chain = parts[2];
	} else {
		return null;
	}

	if (!exists(VALID_FAMILIES, family))
		return null;
	if (!is_valid_ident(table) || !is_valid_ident(chain))
		return null;

	return {
		family: family,
		table: table,
		chain: chain,
		key: sprintf('%s %s %s', family, table, chain)
	};
}

function normalize_chain_target(raw) {
	let parsed = parse_chain_target(raw);
	return parsed ? parsed.key : null;
}

function normalize_comment(comment) {
	if (type(comment) != 'string')
		return null;
	let s = trim(comment);
	if (length(s) == 0)
		return '';
	if (length(s) > 64 || !match(s, /^[a-zA-Z0-9_.-]+$/))
		return null;
	return s;
}

function dedup_array(arr) {
	let seen = {};
	let out = [];
	for (let item in arr) {
		if (!exists(seen, item)) {
			seen[item] = true;
			push(out, item);
		}
	}
	return out;
}

export function validate_config(input, require_nonempty) {
	if (type(input) != 'object')
		return { ok: false, error: 'Invalid input payload' };

	let mode = (input.mode == 'whitelist') ? 'whitelist' : ((input.mode == 'blacklist' || !input.mode) ? 'blacklist' : null);
	if (!mode)
		return { ok: false, error: 'Invalid mode' };

	let raw_macs = (type(input.macs) == 'array') ? input.macs : [];
	let macs = [];
	for (let m in raw_macs) {
		let nm = normalize_mac(m);
		if (!nm)
			return { ok: false, error: sprintf('Invalid MAC address: %s', '' + m) };
		push(macs, nm);
	}
	macs = dedup_array(macs);

	let raw_chains = (type(input.chains) == 'array') ? input.chains : [];
	let chains = [];
	for (let c in raw_chains) {
		let nc = normalize_chain_target(c);
		if (!nc)
			return { ok: false, error: sprintf('Invalid table/chain target: %s', '' + c) };
		push(chains, nc);
	}
	chains = dedup_array(chains);

	let comment = normalize_comment(input.comment ?? '');
	if (comment === null)
		return { ok: false, error: 'Invalid comment tag (allowed: letters, digits, _, ., -)' };

	if (require_nonempty) {
		if (length(macs) == 0)
			return { ok: false, error: 'At least one MAC address is required' };
		if (length(chains) == 0)
			return { ok: false, error: 'At least one nftables table/chain is required' };
		if (length(comment) == 0)
			comment = 'default';
	}

	return {
		ok: true,
		config: {
			mode: mode,
			macs: macs,
			chains: chains,
			comment: comment
		}
	};
};

function to_array(val) {
	if (type(val) == 'array')
		return val;
	if (type(val) == 'string' && length(trim(val)) > 0)
		return [ val ];
	return [];
}

export function load_uci_config() {
	let ctx = cursor();
	ctx.load('ptb');
	let enabled = ctx.get('ptb', 'main', 'enabled') == '1';
	let mode = (ctx.get('ptb', 'main', 'mode') == 'whitelist') ? 'whitelist' : 'blacklist';
	let comment = ctx.get('ptb', 'main', 'comment') ?? 'default';
	let macs = [];
	for (let m in to_array(ctx.get('ptb', 'main', 'mac'))) {
		let nm = normalize_mac(m);
		if (nm)
			push(macs, nm);
	}
	let chains = [];
	for (let c in to_array(ctx.get('ptb', 'main', 'chain'))) {
		let nc = normalize_chain_target(c);
		if (nc)
			push(chains, nc);
	}
	return {
		enabled: enabled,
		config: {
			mode: mode,
			macs: dedup_array(macs),
			chains: dedup_array(chains),
			comment: (normalize_comment(comment) ?? 'default')
		}
	};
};

export function save_uci_config(cfg, enabled_flag) {
	let ctx = cursor();
	ctx.load('ptb');
	if (!ctx.get('ptb', 'main'))
		ctx.set('ptb', 'main', 'ptb');

	if (enabled_flag !== null)
		ctx.set('ptb', 'main', 'enabled', enabled_flag ? '1' : '0');

	ctx.set('ptb', 'main', 'mode', cfg.mode);
	ctx.set('ptb', 'main', 'comment', cfg.comment);

	if (length(cfg.macs) > 0)
		ctx.set('ptb', 'main', 'mac', cfg.macs);
	else
		ctx.delete('ptb', 'main', 'mac');

	if (length(cfg.chains) > 0)
		ctx.set('ptb', 'main', 'chain', cfg.chains);
	else
		ctx.delete('ptb', 'main', 'chain');

	ctx.commit('ptb');
};

function set_uci_enabled(enabled_flag) {
	let ctx = cursor();
	ctx.load('ptb');
	if (!ctx.get('ptb', 'main'))
		ctx.set('ptb', 'main', 'ptb');
	ctx.set('ptb', 'main', 'enabled', enabled_flag ? '1' : '0');
	ctx.commit('ptb');
}

export function inspect_nft() {
	let fw4_available = (fs.stat('/sbin/fw4') !== null);
	let nft_bin = (fs.stat('/usr/sbin/nft') !== null || fs.stat('/sbin/nft') !== null);

	let ver_res = run_cmd('nft --version');
	let nft_version = ver_res.ok ? ver_res.output : '';

	let list_res = run_cmd('nft -j -a -t list ruleset');
	if (!list_res.ok)
		list_res = run_cmd('nft -j -a list ruleset');

	let table_chains = {};
	let existing_chains = [];
	let active_rules = [];
	let ruleset_ok = list_res.ok;

	if (list_res.ok && length(list_res.output) > 0) {
		try {
			let parsed = json(list_res.output);
			let items = (parsed && type(parsed.nftables) == 'array') ? parsed.nftables : [];
			for (let item in items) {
				if (item.table && item.table.family && item.table.name) {
					let tkey = sprintf('%s %s', item.table.family, item.table.name);
					if (!exists(table_chains, tkey))
						table_chains[tkey] = [];
				} else if (item.chain && item.chain.family && item.chain.table && item.chain.name) {
					let tkey = sprintf('%s %s', item.chain.family, item.chain.table);
					if (!exists(table_chains, tkey))
						table_chains[tkey] = [];
					push(table_chains[tkey], item.chain.name);
					push(existing_chains, sprintf('%s %s %s', item.chain.family, item.chain.table, item.chain.name));
				} else if (item.rule && item.rule.family && item.rule.table && item.rule.chain) {
					let cmt = item.rule.comment;
					if (type(cmt) == 'string' && index(cmt, COMMENT_PREFIX) == 0) {
						push(active_rules, {
							family: item.rule.family,
							table: item.rule.table,
							chain: item.rule.chain,
							target: sprintf('%s %s %s', item.rule.family, item.rule.table, item.rule.chain),
							handle: item.rule.handle,
							comment: cmt,
							expr: item.rule.expr
						});
					}
				}
			}
		} catch (e) {
			ruleset_ok = false;
		}
	}

	let existing_tables = keys(table_chains);
	sort(existing_tables, (a, b) => {
		if (a == 'inet fw4' && b != 'inet fw4')
			return -1;
		if (b == 'inet fw4' && a != 'inet fw4')
			return 1;
		return (a < b) ? -1 : ((a > b) ? 1 : 0);
	});
	for (let tkey in existing_tables)
		table_chains[tkey] = dedup_array(table_chains[tkey]);

	return {
		fw4_available: fw4_available || exists(table_chains, 'inet fw4'),
		nft_available: nft_bin || ver_res.ok,
		ruleset_ok: ruleset_ok,
		nft_version: nft_version,
		table_exists: length(existing_tables) > 0,
		existing_tables: existing_tables,
		table_chains: table_chains,
		existing_chains: dedup_array(existing_chains),
		active_rules: active_rules
	};
};

export function inspect_fw4() {
	return inspect_nft();
};

function delete_all_rules(nft_info) {
	let nft = nft_info || inspect_nft();
	let commands = [];
	let errors = [];

	for (let r in nft.active_rules) {
		let disp = sprintf('nft delete rule %s %s %s handle %d', r.family, r.table, r.chain, r.handle);
		let exec_cmd = sprintf(
			'nft delete rule %s %s %s handle %d',
			shell_quote(r.family), shell_quote(r.table), shell_quote(r.chain), r.handle
		);
		push(commands, disp);
		let res = run_cmd(exec_cmd);
		if (!res.ok)
			push(errors, sprintf('%s -> %s', disp, res.output));
	}

	return {
		commands: commands,
		errors: errors,
		deleted_count: length(nft.active_rules)
	};
}

function insert_rules(cfg, chain_keys) {
	let commands = [];
	let errors = [];
	let macs_expr = '{ ' + join(', ', cfg.macs) + ' }';
	let bw_part = (cfg.mode == 'whitelist') ? '!= ' : '';
	let full_comment = COMMENT_PREFIX + cfg.comment;

	for (let key in chain_keys) {
		let target = parse_chain_target(key);
		if (!target) {
			push(errors, sprintf('Invalid table/chain target: %s', '' + key));
			continue;
		}
		let disp = sprintf(
			'nft insert rule %s %s %s ether saddr %s%s counter return comment "%s"',
			target.family, target.table, target.chain, bw_part, macs_expr, full_comment
		);
		let exec_cmd = sprintf(
			"nft insert rule %s %s %s ether saddr %s'%s' counter return comment '\"%s\"'",
			shell_quote(target.family), shell_quote(target.table), shell_quote(target.chain),
			bw_part, macs_expr, full_comment
		);
		push(commands, disp);
		let res = run_cmd(exec_cmd);
		if (!res.ok)
			push(errors, sprintf('%s -> %s', disp, res.output));
	}

	return {
		commands: commands,
		errors: errors
	};
}

function find_missing_chains(target_chains, existing_chains) {
	let exist_map = {};
	for (let c in existing_chains)
		exist_map[c] = true;
	let missing = [];
	let matched = [];
	for (let c in target_chains) {
		if (exists(exist_map, c))
			push(matched, c);
		else
			push(missing, c);
	}
	return { matched: matched, missing: missing };
}

export function op_save(input) {
	let v = validate_config(input, false);
	if (!v.ok)
		return { ok: false, error: v.error };

	save_uci_config(v.config, null);
	append_log('save', 'configuration saved without modifying nftables rules', 'info');
	return {
		ok: true,
		saved_config: v.config
	};
};

export function op_enable(input) {
	let v = validate_config(input, true);
	if (!v.ok)
		return { ok: false, error: v.error };

	let cfg = v.config;
	let res = with_lock(() => {
		let nft = inspect_nft();
		if (!nft.nft_available || !nft.ruleset_ok) {
			append_log('enable', 'failed: nftables is not available or failed to list ruleset', 'err');
			return { ok: false, error: 'nftables is not available or failed to list ruleset.' };
		}

		let cmp = find_missing_chains(cfg.chains, nft.existing_chains);
		if (length(cmp.missing) > 0) {
			let msg = sprintf('Target table/chain(s) not found in nftables: %s', join(', ', cmp.missing));
			append_log('enable', 'failed: ' + msg, 'err');
			return {
				ok: false,
				error: msg,
				missing_chains: cmp.missing
			};
		}

		save_uci_config(cfg, true);

		let del_res = delete_all_rules(nft);
		let ins_res = insert_rules(cfg, cfg.chains);
		let all_cmds = [ ...del_res.commands, ...ins_res.commands ];
		let all_errs = [ ...del_res.errors, ...ins_res.errors ];

		if (length(all_cmds) > 0)
			append_log('enable', all_cmds, 'info');

		if (length(all_errs) > 0) {
			let err_str = join('; ', all_errs);
			append_log('enable', 'failed: ' + err_str, 'err');
			return {
				ok: false,
				error: err_str,
				commands: all_cmds
			};
		}

		let state = {
			active: true,
			applied_config: cfg,
			skipped_chains: [],
			commands: all_cmds,
			last_action: 'enable',
			timestamp: time()
		};
		write_state(state);
		append_log('enable', sprintf('enabled (%s mode), applied %d rule(s)', cfg.mode, length(cfg.chains)), 'info');

		return {
			ok: true,
			active: true,
			applied_config: cfg,
			commands: all_cmds
		};
	});

	if (res && res.ok)
		sync_monitor_service();

	return res;
};

export function op_update(input) {
	let v = validate_config(input, true);
	if (!v.ok)
		return { ok: false, error: v.error };

	let cfg = v.config;
	let res = with_lock(() => {
		let nft = inspect_nft();
		if (!nft.nft_available || !nft.ruleset_ok) {
			append_log('update', 'failed: nftables is not available or failed to list ruleset', 'err');
			return { ok: false, error: 'nftables is not available or failed to list ruleset.' };
		}

		let cmp = find_missing_chains(cfg.chains, nft.existing_chains);
		if (length(cmp.missing) > 0) {
			let msg = sprintf('Target table/chain(s) not found in nftables: %s', join(', ', cmp.missing));
			append_log('update', 'failed: ' + msg, 'err');
			return {
				ok: false,
				error: msg,
				missing_chains: cmp.missing
			};
		}

		save_uci_config(cfg, true);

		let del_res = delete_all_rules(nft);
		let ins_res = insert_rules(cfg, cfg.chains);
		let all_cmds = [ ...del_res.commands, ...ins_res.commands ];
		let all_errs = [ ...del_res.errors, ...ins_res.errors ];

		if (length(all_cmds) > 0)
			append_log('update', all_cmds, 'info');

		if (length(all_errs) > 0) {
			let err_str = join('; ', all_errs);
			append_log('update', 'failed: ' + err_str, 'err');
			return {
				ok: false,
				error: err_str,
				commands: all_cmds
			};
		}

		let state = {
			active: true,
			applied_config: cfg,
			skipped_chains: [],
			commands: all_cmds,
			last_action: 'update',
			timestamp: time()
		};
		write_state(state);
		append_log('update', sprintf('updated (%s mode), applied %d rule(s)', cfg.mode, length(cfg.chains)), 'info');

		return {
			ok: true,
			active: true,
			applied_config: cfg,
			commands: all_cmds
		};
	});

	if (res && res.ok)
		sync_monitor_service();

	return res;
};

export function op_disable(persist_uci) {
	let tag = persist_uci ? 'disable' : 'stop';
	let res = with_lock(() => {
		if (persist_uci)
			set_uci_enabled(false);

		let del_res = delete_all_rules();
		let state = {
			active: false,
			applied_config: null,
			skipped_chains: [],
			commands: del_res.commands,
			last_action: tag,
			timestamp: time()
		};
		write_state(state);

		if (length(del_res.commands) > 0)
			append_log(tag, del_res.commands, 'info');

		if (length(del_res.errors) > 0) {
			let err_str = join('; ', del_res.errors);
			append_log(tag, 'failed: ' + err_str, 'err');
			return {
				ok: false,
				error: err_str,
				commands: del_res.commands
			};
		}

		append_log(tag, sprintf('removed %d rule(s)', del_res.deleted_count), 'info');
		return {
			ok: true,
			active: false,
			commands: del_res.commands
		};
	});

	if (persist_uci)
		sync_monitor_service();

	return res;
};

export function op_recover() {
	return with_lock(() => {
		let uci_data = load_uci_config();
		if (!uci_data.enabled) {
			return { ok: true, active: false, skipped: true, reason: 'disabled' };
		}

		let cfg = uci_data.config;
		if (length(cfg.macs) == 0 || length(cfg.chains) == 0) {
			write_state({
				active: false,
				applied_config: null,
				skipped_chains: cfg.chains,
				commands: [],
				last_action: 'recover_empty',
				timestamp: time()
			});
			append_log('recover', 'skipped: empty MAC or chain configuration', 'warn');
			return { ok: true, active: false, skipped: true, reason: 'empty_config' };
		}

		if (length(cfg.comment) == 0)
			cfg.comment = 'default';

		let nft = inspect_nft();
		if (!nft.nft_available || !nft.ruleset_ok) {
			write_state({
				active: false,
				applied_config: null,
				skipped_chains: cfg.chains,
				commands: [],
				last_action: 'recover_no_nft',
				timestamp: time()
			});
			append_log('recover', 'failed: nftables ruleset not available', 'err');
			return { ok: false, active: false, error: 'nftables ruleset not available' };
		}

		let cmp = find_missing_chains(cfg.chains, nft.existing_chains);
		if (length(cmp.matched) == 0) {
			write_state({
				active: false,
				applied_config: null,
				skipped_chains: cmp.missing,
				commands: [],
				last_action: 'recover_no_match',
				timestamp: time()
			});
			append_log('recover', sprintf('skipped: no matching table/chains found (%s)', join(', ', cmp.missing)), 'warn');
			return {
				ok: true,
				active: false,
				matched_chains: [],
				skipped_chains: cmp.missing
			};
		}

		let del_res = delete_all_rules(nft);
		let ins_res = insert_rules(cfg, cmp.matched);
		let all_cmds = [ ...del_res.commands, ...ins_res.commands ];

		let applied_cfg = {
			mode: cfg.mode,
			macs: cfg.macs,
			chains: cmp.matched,
			comment: cfg.comment
		};

		let ok = (length(del_res.errors) == 0 && length(ins_res.errors) == 0);
		write_state({
			active: ok,
			applied_config: ok ? applied_cfg : null,
			skipped_chains: cmp.missing,
			commands: all_cmds,
			last_action: 'recover',
			timestamp: time()
		});

		if (length(all_cmds) > 0)
			append_log('recover', all_cmds, 'info');

		let all_errs = [ ...del_res.errors, ...ins_res.errors ];
		if (!ok) {
			let err_str = join('; ', all_errs);
			append_log('recover', 'failed: ' + err_str, 'err');
			return {
				ok: false,
				active: false,
				matched_chains: cmp.matched,
				skipped_chains: cmp.missing,
				commands: all_cmds,
				error: err_str
			};
		}

		let summary = sprintf('applied %d rule(s)', length(cmp.matched));
		if (length(cmp.missing) > 0)
			summary += sprintf(', skipped: %s', join(', ', cmp.missing));
		append_log('recover', summary, 'info');

		return {
			ok: true,
			active: true,
			matched_chains: cmp.matched,
			skipped_chains: cmp.missing,
			commands: all_cmds,
			error: null
		};
	});
};

export function op_status() {
	let uci_data = load_uci_config();
	let state = read_state();
	let nft = inspect_nft();

	let is_enabled = uci_data.enabled;
	let live_active = (length(nft.active_rules) > 0);
	let applied_config = null;

	if (is_enabled || live_active) {
		if (state && state.applied_config) {
			let norm_chains = [];
			if (type(state.applied_config.chains) == 'array') {
				for (let c in state.applied_config.chains) {
					let nc = normalize_chain_target(c);
					if (nc)
						push(norm_chains, nc);
				}
			}
			applied_config = {
				mode: state.applied_config.mode,
				macs: state.applied_config.macs,
				chains: dedup_array(norm_chains),
				comment: state.applied_config.comment
			};
		} else if (live_active) {
			let chains = [];
			let comment = 'default';
			for (let r in nft.active_rules) {
				push(chains, r.target);
				if (type(r.comment) == 'string' && index(r.comment, COMMENT_PREFIX) == 0)
					comment = substr(r.comment, length(COMMENT_PREFIX));
			}
			applied_config = {
				mode: uci_data.config.mode,
				macs: uci_data.config.macs,
				chains: dedup_array(chains),
				comment: comment
			};
		} else {
			applied_config = uci_data.config;
		}
	}

	let skipped_chains = [];
	if (state && type(state.skipped_chains) == 'array') {
		for (let c in state.skipped_chains) {
			let nc = normalize_chain_target(c);
			if (nc)
				push(skipped_chains, nc);
		}
	}

	return {
		version: get_app_version(),
		active: is_enabled,
		enabled: is_enabled,
		uci_enabled: is_enabled,
		live_active: live_active,
		saved_config: uci_data.config,
		applied_config: applied_config,
		active_rules_count: length(nft.active_rules),
		active_rules: nft.active_rules,
		existing_tables: nft.existing_tables,
		table_chains: nft.table_chains,
		existing_chains: nft.existing_chains,
		fw4_available: nft.fw4_available,
		nft_available: nft.nft_available,
		ruleset_ok: nft.ruleset_ok,
		nft_version: nft.nft_version,
		logs: read_log_lines(),
		commands: (state && type(state.commands) == 'array') ? state.commands : [],
		last_action: state ? (state.last_action ?? '') : '',
		last_timestamp: state ? (state.timestamp ?? 0) : 0,
		skipped_chains: dedup_array(skipped_chains)
	};
};

export function op_get_devices() {
	let map = {};

	let upsert = function(mac, label, ip, source, priority) {
		let nm = normalize_mac(mac);
		if (!nm)
			return;
		let clean_label = (type(label) == 'string') ? trim(label) : '';
		if (clean_label == '*')
			clean_label = '';
		let clean_ip = (type(ip) == 'string') ? trim(ip) : '';

		if (!exists(map, nm)) {
			map[nm] = {
				mac: nm,
				label: clean_label,
				ip: clean_ip,
				source: source,
				priority: priority
			};
			return;
		}

		let cur = map[nm];
		if (priority > cur.priority) {
			if (length(clean_label) > 0)
				cur.label = clean_label;
			if (length(clean_ip) > 0)
				cur.ip = clean_ip;
			cur.source = source;
			cur.priority = priority;
		} else {
			if (length(cur.label) == 0 && length(clean_label) > 0)
				cur.label = clean_label;
			if (length(cur.ip) == 0 && length(clean_ip) > 0)
				cur.ip = clean_ip;
		}
	};

	// 1. Static DHCP hosts from /etc/config/dhcp (highest priority: 30)
	let ctx = cursor();
	ctx.load('dhcp');
	ctx.foreach('dhcp', 'host', (s) => {
		let name = s.name || '';
		let ip = s.ip || '';
		if (type(s.mac) == 'array') {
			for (let m in s.mac)
				upsert(m, name, ip, 'static', 30);
		} else if (type(s.mac) == 'string') {
			for (let m in split(trim(s.mac), /\s+/))
				upsert(m, name, ip, 'static', 30);
		}
	});

	// 2. Active DHCP leases from /tmp/dhcp.leases (priority: 20)
	let leases = fs.readfile('/tmp/dhcp.leases');
	if (leases) {
		for (let line in split(leases, '\n')) {
			let cols = split(trim(line), /\s+/);
			if (length(cols) >= 4)
				upsert(cols[1], cols[3], cols[2], 'lease', 20);
		}
	}

	// 3. ARP table from /proc/net/arp (priority: 10)
	let arp = fs.readfile('/proc/net/arp');
	if (arp) {
		let lines = split(arp, '\n');
		for (let i = 1; i < length(lines); i++) {
			let cols = split(trim(lines[i]), /\s+/);
			if (length(cols) >= 4 && cols[3] != '00:00:00:00:00:00')
				upsert(cols[3], '', cols[0], 'arp', 10);
		}
	}

	let devices = [];
	for (let k in map) {
		let item = map[k];
		push(devices, {
			mac: item.mac,
			label: item.label || item.ip || '',
			ip: item.ip,
			source: item.source
		});
	}

	sort(devices, (a, b) => {
		let a_has = (length(a.label) > 0) ? 0 : 1;
		let b_has = (length(b.label) > 0) ? 0 : 1;
		if (a_has != b_has)
			return a_has - b_has;
		let la = lc(a.label || a.mac);
		let lb = lc(b.label || b.mac);
		return (la < lb) ? -1 : ((la > lb) ? 1 : 0);
	});

	return { devices: devices };
};
