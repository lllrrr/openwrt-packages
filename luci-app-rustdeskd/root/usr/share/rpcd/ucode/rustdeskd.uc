#!/usr/bin/env ucode
'use strict';

import { popen, access, readfile, writefile, stat, unlink, open } from 'fs';
import { init_enabled, init_action } from 'luci.sys';
import { connect } from 'ubus';
import { cursor } from 'uci';

const BIN_DIR = '/usr/bin';
const KEY_DIR = '/etc/rustdesk';
const UPDATE_PID_FILE = '/tmp/rustdeskd_update.pid';
const UPDATE_STATUS_FILE = '/tmp/rustdeskd_update.status';
const UPDATE_LOG_FILE = '/tmp/rustdeskd_update.log';
const UPDATE_TARGET_FILE = '/tmp/rustdeskd_update.target';

let cached_arch = null;
let cached_peer_stamp = null;
let cached_peer_info = null;

/*
 * Helper functions to reduce code duplication
 */

// Shell escape a string to prevent command injection
function shellquote(s) {
	return `'${replace(s, "'", "'\\''")}'`;
}

// Check whether a pidfile points to a live process matching bin_name
function readLivePidFromFile(pidfile, bin_name) {
	let raw = readfile(pidfile);
	let pid = raw ? trim(raw) : '';
	if (!pid || !match(pid, /^[0-9]+$/)) return null;
	let cmdline = readfile('/proc/' + pid + '/cmdline');
	if (!cmdline) return null;
	let cmd = replace(cmdline, /\x00/g, ' ');
	return match(cmd, bin_name == 'hbbs' ? /(^|\/)hbbs(\s|$)/ : /(^|\/)hbbr(\s|$)/) ? pid : null;
}

// Get PIDs of hbbs and hbbr via procd ubus (~1ms) with pidfile fallback, avoiding slow ps fork
function getServicePids() {
	let pids = { hbbs: null, hbbr: null };
	let u = connect();
	if (u) {
		let res = u.call('service', 'list', { name: 'rustdeskd' });
		u.disconnect();
		let insts = (res && res.rustdeskd && res.rustdeskd.instances) ? res.rustdeskd.instances : null;
		if (insts) {
			if (insts.hbbs && insts.hbbs.running && insts.hbbs.pid != null) {
				pids.hbbs = '' + insts.hbbs.pid;
			}
			if (insts.hbbr && insts.hbbr.running && insts.hbbr.pid != null) {
				pids.hbbr = '' + insts.hbbr.pid;
			}
		}
	}
	if (!pids.hbbs) pids.hbbs = readLivePidFromFile('/var/run/hbbs.pid', 'hbbs');
	if (!pids.hbbr) pids.hbbr = readLivePidFromFile('/var/run/hbbr.pid', 'hbbr');
	return pids;
}

// Execute a command and return trimmed output (for version queries only)
function execCommand(bin, args) {
	let result = null;
	let cmd = shellquote(bin) + ' ' + args;
	let pp = popen(cmd, 'r');
	if (pp) {
		let output = pp.read('all');
		pp.close();
		if (output) {
			result = trim(output);
		}
	}
	return result;
}

// Check if a file exists
function fileExists(path) {
	return !!access(path);
}

// Read file content and trim
function readFileContent(path) {
	let content = readfile(path);
	return content ? trim(content) : null;
}

// Get binary version with mtime/size cache in /tmp to avoid repeated exec
function getBinaryVersion(bin_name, bin_path) {
	let st = stat(bin_path);
	if (!st) return null;

	let cache_file = '/tmp/rustdesk_ver_' + bin_name;
	let stamp = st.mtime + ':' + st.size;
	let cached = readFileContent(cache_file);
	if (cached) {
		let sep = index(cached, '|');
		if (sep > 0 && substr(cached, 0, sep) == stamp) {
			let ver = substr(cached, sep + 1);
			return length(ver) > 0 ? ver : null;
		}
	}

	let ver = execCommand(bin_path, '--version 2>&1') || '';
	writefile(cache_file, stamp + '|' + ver);
	return length(ver) > 0 ? ver : null;
}

// Safe file deletion
function safeUnlink(path) {
	return unlink(path) || false;
}

// Check if background core update process is alive
function isUpdateRunning() {
	let pid_str = readFileContent(UPDATE_PID_FILE);
	if (pid_str && match(pid_str, /^[0-9]+$/)) {
		if (access('/proc/' + pid_str)) {
			return true;
		}
	}
	return false;
}

// Check whether WAN firewall rules for RustDesk are open
function isRustdeskWanRule(s) {
	if (!s) return false;
	if (s['.name'] == 'rustdeskd_tcp' || s['.name'] == 'rustdeskd_udp') {
		return true;
	}
	let name = lc(s.name || '');
	return (index(name, 'rustdesk') >= 0 && s.src == 'wan' && (s.target || 'ACCEPT') == 'ACCEPT');
}

function getWanFirewallStatus() {
	let ctx = cursor();
	let open = false;
	ctx.foreach('firewall', 'rule', function(s) {
		if (isRustdeskWanRule(s) && s.src == 'wan' && (s.target || 'ACCEPT') == 'ACCEPT') {
			if (s.enabled !== '0') {
				open = true;
			}
		}
	});
	return open;
}

// Refresh latest version cache in the background without blocking rpcd
function refreshLatestVersionAsync() {
	let cache_file = '/tmp/rustdesk_latest_version';
	let stamp_file = '/tmp/rustdesk_latest_version.stamp';
	let now = time();

	let file_stat = stat(cache_file);
	if (file_stat && file_stat.mtime && (now - file_stat.mtime < 1800)) {
		return;
	}

	let stamp_stat = stat(stamp_file);
	if (stamp_stat && stamp_stat.mtime && (now - stamp_stat.mtime < 300)) {
		return;
	}

	writefile(stamp_file, '' + now);

	let cmd = "(ver=$(curl -fsSL --connect-timeout 4 --max-time 8 'https://api.github.com/repos/rustdesk/rustdesk-server/releases/latest' 2>/dev/null | jsonfilter -e '@.tag_name'); [ -n \"$ver\" ] && [ ${#ver} -lt 32 ] && printf '%s' \"$ver\" > /tmp/rustdesk_latest_version) </dev/null >/dev/null 2>&1 &";
	system(cmd);
}

// Get latest version from cache and trigger async refresh when stale
function getLatestVersion() {
	refreshLatestVersionAsync();
	return readFileContent('/tmp/rustdesk_latest_version');
}

function readU16BE(buf, off) {
	return (ord(buf, off) << 8) | ord(buf, off + 1);
}

function readU32BE(buf, off) {
	return (ord(buf, off) << 24) | (ord(buf, off + 1) << 16) | (ord(buf, off + 2) << 8) | ord(buf, off + 3);
}

function countSqliteBtreeRows(pages, pgno, isRoot, depth) {
	if (depth > 16 || pgno < 1 || !pages[pgno]) return 0;
	let p = pages[pgno];
	let hdrOff = (pgno == 1 && isRoot) ? 100 : 0;
	if (length(p) < hdrOff + 12) return 0;

	let ptype = ord(p, hdrOff);
	let cells = readU16BE(p, hdrOff + 3);

	if (ptype == 0x0d || ptype == 0x0a) {
		return cells;
	}

	if (ptype == 0x05 || ptype == 0x02) {
		let total = (ptype == 0x02) ? cells : 0;
		let ptrBase = hdrOff + 12;
		for (let i = 0; i < cells; i++) {
			let cellOff = readU16BE(p, ptrBase + i * 2);
			if (cellOff + 4 <= length(p)) {
				total += countSqliteBtreeRows(pages, readU32BE(p, cellOff), false, depth + 1);
			}
		}
		let rightChild = readU32BE(p, hdrOff + 8);
		total += countSqliteBtreeRows(pages, rightChild, false, depth + 1);
		return total;
	}

	return 0;
}

function getPeerInfo() {
	let db_path = KEY_DIR + '/db_v2.sqlite3';
	let wal_path = db_path + '-wal';
	let db_st = stat(db_path);
	if (!db_st) {
		return { db_exists: false, peer_count: 0, db_size: 0 };
	}

	let wal_st = stat(wal_path);
	let total_size = db_st.size + (wal_st ? wal_st.size : 0);
	let stamp = db_st.mtime + ':' + db_st.size + ':' + (wal_st ? (wal_st.mtime + ':' + wal_st.size) : '0');

	if (cached_peer_stamp == stamp && cached_peer_info) {
		return cached_peer_info;
	}

	let count = null;
	if (access('/usr/bin/sqlite3')) {
		let out = execCommand('/usr/bin/sqlite3', '-readonly ' + shellquote(db_path) + " 'SELECT COUNT(*) FROM peer;' 2>/dev/null");
		if (out && match(out, /^[0-9]+$/)) {
			count = +out;
		}
	}

	if (count === null) {
		let f = open(db_path, 'r');
		if (f) {
			let hdr = f.read(100);
			if (hdr && length(hdr) == 100 && substr(hdr, 0, 15) == 'SQLite format 3') {
				let psize = readU16BE(hdr, 16);
				if (psize == 1) psize = 65536;
				if (psize >= 512) {
					f.seek(0, 0);
					let npages = int(db_st.size / psize);
					let pages = [];
					for (let i = 1; i <= npages; i++) {
						pages[i] = f.read(psize);
					}
					if (wal_st && wal_st.size > 32) {
						let wf = open(wal_path, 'r');
						if (wf) {
							let whdr = wf.read(32);
							if (whdr && length(whdr) == 32) {
								let salt1 = substr(whdr, 16, 4);
								let salt2 = substr(whdr, 20, 4);
								let nframes = int((wal_st.size - 32) / (24 + psize));
								for (let i = 0; i < nframes; i++) {
									let fhdr = wf.read(24);
									let pdata = wf.read(psize);
									if (!fhdr || length(fhdr) < 24 || !pdata || length(pdata) < psize) break;
									if (substr(fhdr, 8, 4) != salt1 || substr(fhdr, 12, 4) != salt2) break;
									let pgno = readU32BE(fhdr, 0);
									if (pgno >= 1) pages[pgno] = pdata;
								}
							}
							wf.close();
						}
					}
					count = countSqliteBtreeRows(pages, 2, true, 0);
				}
			}
			f.close();
		}
	}

	let info = {
		db_exists: true,
		peer_count: (count !== null) ? count : 0,
		db_size: total_size
	};
	cached_peer_stamp = stamp;
	cached_peer_info = info;
	return info;
}

// Read rustdeskd UCI section and enable flags
function getRustdeskdConfig() {
	let ctx = cursor();
	let sec_name = null;
	let enabled = '0';
	let enabled_relay = '0';
	ctx.foreach('rustdeskd', 'rustdeskd', function(s) {
		if (!sec_name) {
			sec_name = s['.name'];
			enabled = s.enabled || '0';
			enabled_relay = s.enabled_relay || '0';
		}
	});
	return { ctx, sec_name, enabled, enabled_relay };
}

function buildStatus() {
	let boot_enabled = init_enabled('rustdeskd');
	let pids = getServicePids();
	let peer_info = getPeerInfo();
	let cfg = getRustdeskdConfig();

	return {
		hbbs_pid: pids.hbbs,
		hbbr_pid: pids.hbbr,
		hbbs_enabled: (cfg.enabled == '1'),
		hbbr_enabled: (cfg.enabled_relay == '1'),
		hbbs_exists: fileExists(BIN_DIR + '/hbbs'),
		hbbr_exists: fileExists(BIN_DIR + '/hbbr'),
		boot_enabled: boot_enabled,
		wan_firewall_open: getWanFirewallStatus(),
		db_exists: peer_info.db_exists,
		peer_count: peer_info.peer_count,
		db_size: peer_info.db_size
	};
}

function buildPublicKey() {
	let key_path = KEY_DIR + '/id_ed25519.pub';
	let key_exists = fileExists(key_path);
	let public_key = null;

	if (key_exists) {
		public_key = readFileContent(key_path);
	}

	return {
		key_exists: key_exists,
		public_key: public_key,
		key_path: key_path
	};
}

function buildVersion() {
	if (!cached_arch) {
		cached_arch = execCommand('uname', '-m');
	}
	let arch = cached_arch;
	let target_arch = 'unknown';
	if (arch == 'x86_64') {
		target_arch = 'amd64';
	} else if (arch == 'aarch64') {
		target_arch = 'arm64v8';
	} else if (arch == 'armv7l' || arch == 'armv8l') {
		target_arch = 'armv7';
	} else if (arch == 'i386' || arch == 'i686') {
		target_arch = 'i386';
	}

	let hbbs_path = BIN_DIR + '/hbbs';
	let hbbr_path = BIN_DIR + '/hbbr';
	let hbbs_exists = fileExists(hbbs_path);
	let hbbr_exists = fileExists(hbbr_path);

	let hbbs_ver = hbbs_exists ? getBinaryVersion('hbbs', hbbs_path) : null;
	let hbbr_ver = hbbr_exists ? getBinaryVersion('hbbr', hbbr_path) : null;

	return {
		arch: arch,
		target_arch: target_arch,
		hbbs_exists: hbbs_exists,
		hbbr_exists: hbbr_exists,
		hbbs_version: hbbs_ver,
		hbbr_version: hbbr_ver,
		latest_version: getLatestVersion(),
		hbbs_path: hbbs_path,
		hbbr_path: hbbr_path
	};
}

function buildUpdateStatus() {
	let state = readFileContent(UPDATE_STATUS_FILE) || 'idle';
	let target = readFileContent(UPDATE_TARGET_FILE) || 'all';
	let running = isUpdateRunning();

	if (state == 'running' && !running) {
		let st = stat(UPDATE_STATUS_FILE);
		if (!st || !st.mtime || (time() - st.mtime > 5)) {
			state = 'error';
			writefile(UPDATE_STATUS_FILE, 'error');
		}
	} else if (running) {
		state = 'running';
	}

	let log_content = readFileContent(UPDATE_LOG_FILE) || '';
	let lines = length(log_content) > 0 ? split(log_content, '\n') : [];
	let last_line = '';
	for (let i = length(lines) - 1; i >= 0; i--) {
		let l = trim(lines[i]);
		if (length(l) > 0) {
			last_line = l;
			break;
		}
	}

	return {
		state: state,
		target: target,
		running: (state == 'running'),
		last_line: last_line,
		output: log_content
	};
}

// Keep init.d boot symlink aligned with component enable flags
function syncBootFromConfig() {
	let cfg = getRustdeskdConfig();
	let any_enabled = (cfg.enabled == '1' || cfg.enabled_relay == '1');
	init_action('rustdeskd', any_enabled ? 'enable' : 'disable');
	return any_enabled;
}

const methods = {
	get_overview: {
		call: function() {
			return {
				status: buildStatus(),
				key_info: buildPublicKey(),
				ver_info: buildVersion(),
				update_status: buildUpdateStatus()
			};
		}
	},

	get_status: {
		call: function() {
			return buildStatus();
		}
	},

	get_public_key: {
		call: function() {
			return buildPublicKey();
		}
	},

	service_action: {
		args: { action: 'action' },
		call: function(req) {
			let action = '';

			if (req && req.args && req.args.action) {
				action = req.args.action;
			}

			// Validate action - whitelist approach
			const valid_actions = ['start', 'stop', 'restart', 'reload'];
			if (index(valid_actions, action) < 0) {
				return {
					success: false,
					error: 'Invalid action. Allowed: ' + join(', ', valid_actions)
				};
			}

			let result = 0;
			if (action == 'start') {
				let cfg = getRustdeskdConfig();
				if (!cfg.sec_name) {
					return { success: false, error: 'Configuration section not found' };
				}
				let has_hbbs = fileExists(BIN_DIR + '/hbbs');
				let has_hbbr = fileExists(BIN_DIR + '/hbbr');
				if (!has_hbbs && !has_hbbr) {
					return { success: false, error: 'Core binaries not found' };
				}
				if (cfg.enabled != '1' && cfg.enabled_relay != '1') {
					if (has_hbbs) cfg.ctx.set('rustdeskd', cfg.sec_name, 'enabled', '1');
					if (has_hbbr) cfg.ctx.set('rustdeskd', cfg.sec_name, 'enabled_relay', '1');
					cfg.ctx.commit('rustdeskd');
				}
				init_action('rustdeskd', 'enable');
				result = init_action('rustdeskd', 'restart');
			} else if (action == 'stop') {
				let cfg = getRustdeskdConfig();
				if (cfg.sec_name) {
					cfg.ctx.set('rustdeskd', cfg.sec_name, 'enabled', '0');
					cfg.ctx.set('rustdeskd', cfg.sec_name, 'enabled_relay', '0');
					cfg.ctx.commit('rustdeskd');
				}
				init_action('rustdeskd', 'disable');
				result = init_action('rustdeskd', 'stop');
			} else if (action == 'restart' || action == 'reload') {
				syncBootFromConfig();
				result = init_action('rustdeskd', action);
			} else {
				result = init_action('rustdeskd', action);
			}

			return {
				success: (result === 0),
				action: action,
				exit_code: result
			};
		}
	},

	toggle_firewall: {
		args: { enabled: 'enabled' },
		call: function(req) {
			let raw = (req && req.args && req.args.enabled != null) ? ('' + req.args.enabled) : '0';
			let want_open = (raw == '1' || raw == 'true');
			let val = want_open ? '1' : '0';

			let ctx = cursor();
			let has_tcp = false;
			let has_udp = false;

			ctx.foreach('firewall', 'rule', function(s) {
				if (s['.name'] == 'rustdeskd_tcp') has_tcp = true;
				if (s['.name'] == 'rustdeskd_udp') has_udp = true;
				if (isRustdeskWanRule(s)) {
					ctx.set('firewall', s['.name'], 'enabled', val);
				}
			});

			if (want_open) {
				if (!has_tcp) {
					ctx.set('firewall', 'rustdeskd_tcp', 'rule');
					ctx.set('firewall', 'rustdeskd_tcp', 'name', 'Allow-RustDesk-TCP');
					ctx.set('firewall', 'rustdeskd_tcp', 'src', 'wan');
					ctx.set('firewall', 'rustdeskd_tcp', 'proto', 'tcp');
					ctx.set('firewall', 'rustdeskd_tcp', 'dest_port', '21115-21119');
					ctx.set('firewall', 'rustdeskd_tcp', 'target', 'ACCEPT');
					ctx.set('firewall', 'rustdeskd_tcp', 'enabled', '1');
				}
				if (!has_udp) {
					ctx.set('firewall', 'rustdeskd_udp', 'rule');
					ctx.set('firewall', 'rustdeskd_udp', 'name', 'Allow-RustDesk-UDP');
					ctx.set('firewall', 'rustdeskd_udp', 'src', 'wan');
					ctx.set('firewall', 'rustdeskd_udp', 'proto', 'udp');
					ctx.set('firewall', 'rustdeskd_udp', 'dest_port', '21116');
					ctx.set('firewall', 'rustdeskd_udp', 'target', 'ACCEPT');
					ctx.set('firewall', 'rustdeskd_udp', 'enabled', '1');
				}
			}

			ctx.commit('firewall');
			let result = init_action('firewall', 'reload');

			return {
				success: (result === 0),
				wan_firewall_open: getWanFirewallStatus(),
				exit_code: result
			};
		}
	},

	get_version: {
		call: function() {
			return buildVersion();
		}
	},

	regenerate_key: {
		call: function() {
			let key_priv = KEY_DIR + '/id_ed25519';
			let key_pub = KEY_DIR + '/id_ed25519.pub';
			let pids = getServicePids();
			let cfg = getRustdeskdConfig();

			if (!pids.hbbs) {
				return {
					success: false,
					error: 'ID Server must be running to regenerate keys.'
				};
			}

			// Step 1: Stop running processes without modifying UCI or boot autostart
			init_action('rustdeskd', 'stop');

			// Step 2: Remove existing key pair
			safeUnlink(key_priv);
			safeUnlink(key_pub);

			if (fileExists(key_priv) || fileExists(key_pub)) {
				if (cfg.enabled == '1' || cfg.enabled_relay == '1') {
					init_action('rustdeskd', 'start');
				}
				return {
					success: false,
					error: 'Failed to delete existing keys'
				};
			}

			// Step 3: Start service so hbbs generates a fresh key pair
			let start_rc = init_action('rustdeskd', 'start');
			let new_pub = null;
			for (let i = 0; i < 20; i++) {
				if (fileExists(key_pub)) {
					new_pub = readFileContent(key_pub);
					if (new_pub && length(new_pub) > 0) break;
				}
				sleep(100);
			}

			return {
				success: (start_rc === 0 && new_pub != null && length(new_pub) > 0),
				public_key: new_pub,
				key_path: key_pub,
				restarted: (start_rc === 0)
			};
		}
	},

	update_core: {
		args: { target: 'target' },
		call: function(req) {
			let target = (req && req.args && req.args.target) ? req.args.target : 'all';
			if (target != 'all' && target != 'hbbs' && target != 'hbbr') {
				return {
					success: false,
					state: 'error',
					output: 'Invalid target component'
				};
			}

			if (isUpdateRunning()) {
				return {
					success: true,
					started: false,
					already_running: true,
					target: readFileContent(UPDATE_TARGET_FILE) || target,
					state: 'running'
				};
			}

			let st = stat(UPDATE_STATUS_FILE);
			let cur_state = readFileContent(UPDATE_STATUS_FILE);
			if (cur_state == 'running' && st && st.mtime && (time() - st.mtime <= 5)) {
				return {
					success: true,
					started: false,
					already_running: true,
					target: readFileContent(UPDATE_TARGET_FILE) || target,
					state: 'running'
				};
			}

			safeUnlink(UPDATE_PID_FILE);
			safeUnlink(UPDATE_LOG_FILE);
			writefile(UPDATE_TARGET_FILE, target);
			writefile(UPDATE_STATUS_FILE, 'running');

			let rc = system('/usr/libexec/rustdeskd-update.sh ' + shellquote(target) + ' </dev/null >' + UPDATE_LOG_FILE + ' 2>&1 &');
			if (rc !== 0) {
				writefile(UPDATE_STATUS_FILE, 'error');
				return {
					success: false,
					state: 'error',
					target: target,
					output: 'Failed to start update script',
					exit_code: rc
				};
			}

			return {
				success: true,
				started: true,
				already_running: false,
				target: target,
				state: 'running'
			};
		}
	},

	get_update_status: {
		call: function() {
			return buildUpdateStatus();
		}
	},

	create_backup: {
		call: function() {
			let tmp_tar = '/tmp/rustdesk_backup.tar.gz';
			safeUnlink(tmp_tar);

			// Package /etc/rustdesk and /etc/config/rustdeskd
			execCommand('mkdir', '-p /etc/rustdesk');
			let tar_rc = 1;
			let pp = popen('tar -czf ' + tmp_tar + ' -C / etc/rustdesk/ etc/config/rustdeskd 2>/dev/null', 'r');
			if (pp) {
				pp.read('all');
				tar_rc = pp.close();
			}

			let b64 = (tar_rc === 0) ? execCommand('base64', tmp_tar) : null;
			safeUnlink(tmp_tar);

			return {
				success: (tar_rc === 0 && b64 != null),
				data: b64
			};
		}
	},

	restore_backup: {
		args: { data: 'data' },
		call: function(req) {
			if (!req || !req.args || type(req.args.data) != 'string' || length(req.args.data) == 0) {
				return { success: false, error: 'No data provided' };
			}
			if (length(req.args.data) > 16777216) {
				return { success: false, error: 'Backup payload too large' };
			}
			if (!match(req.args.data, /^[A-Za-z0-9+\/=\r\n]+$/)) {
				return { success: false, error: 'Invalid backup format' };
			}

			let tmp_b64 = '/tmp/rustdesk_restore.b64';
			let tmp_tar = '/tmp/rustdesk_restore.tar.gz';
			let extract_dir = '/tmp/rustdesk_extract';

			let fs = require('fs');
			safeUnlink(tmp_b64);
			safeUnlink(tmp_tar);
			execCommand('rm', '-rf ' + extract_dir);

			let f = fs.open(tmp_b64, 'w');
			if (!f) return { success: false, error: 'Failed to create temp file' };
			f.write(req.args.data);
			f.close();

			// Decode base64 and verify exit status
			let b64_rc = 1;
			let b64_pp = popen('base64 -d ' + tmp_b64 + ' > ' + tmp_tar + ' 2>/dev/null', 'r');
			if (b64_pp) {
				b64_pp.read('all');
				b64_rc = b64_pp.close();
			}

			let exit_code = 1;
			let tar_st = stat(tmp_tar);
			if (b64_rc !== 0 || !tar_st || tar_st.size < 4) {
				exit_code = 2;
			} else {
				// Verify gzip magic header (0x1f 0x8b)
				let tf = fs.open(tmp_tar, 'r');
				let hdr = tf ? tf.read(2) : null;
				if (tf) tf.close();
				if (!hdr || length(hdr) < 2 || ord(hdr, 0) !== 0x1f || ord(hdr, 1) !== 0x8b) {
					exit_code = 2;
				}
			}

			if (exit_code === 1) {
				// Validate archive member types, sizes, and paths before extraction
				let list_out = execCommand('tar', '-tvzf ' + tmp_tar + ' 2>/dev/null');
				let safe_archive = false;
				if (list_out) {
					safe_archive = true;
					let entry_count = 0;
					let total_bytes = 0;
					let has_valid_member = false;

					for (let entry in split(list_out, '\n')) {
						let line = trim(entry);
						if (length(line) == 0) continue;

						entry_count++;
						if (entry_count > 200) {
							safe_archive = false;
							break;
						}

						let m = match(line, /^([a-z-])\S+\s+\S+\s+([0-9]+)\s+\S+\s+\S+\s+(.+)$/);
						if (!m) {
							safe_archive = false;
							break;
						}

						let ftype = m[1];
						let fsize = +m[2];
						let p = trim(m[3]);

						// Allow only regular files and directories (block symlinks, hardlinks, devices, fifos)
						if (ftype != '-' && ftype != 'd') {
							safe_archive = false;
							break;
						}

						total_bytes += fsize;
						if (total_bytes > 33554432) {
							safe_archive = false;
							break;
						}

						let norm = replace(p, /^\.\//, '');
						if (substr(p, 0, 1) == '/' || index(p, '..') >= 0 || index(p, '\\') >= 0) {
							safe_archive = false;
							break;
						}
						if (norm != 'etc/rustdesk' && index(norm, 'etc/rustdesk/') !== 0 && norm != 'etc/config/rustdeskd') {
							safe_archive = false;
							break;
						}
						has_valid_member = true;
					}

					if (!has_valid_member) {
						safe_archive = false;
					}
				}

				if (!safe_archive) {
					exit_code = 2;
				} else {
					execCommand('mkdir', '-p ' + extract_dir);

					// Extract to temp dir, check exit code
					let pp = popen('tar -xzf ' + tmp_tar + ' -C ' + extract_dir + ' 2>/dev/null', 'r');
					if (pp) {
						pp.read('all');
						exit_code = pp.close();
					}

					if (exit_code === 0) {
						let dir_st = fs.lstat(extract_dir + '/etc/rustdesk');
						let cfg_st = fs.lstat(extract_dir + '/etc/config/rustdeskd');
						let has_dir = dir_st && dir_st.type == 'directory';
						let has_cfg = cfg_st && cfg_st.type == 'file';

						// Double-check no symlinks exist inside extracted directory
						if (has_dir) {
							let entries = fs.lsdir(extract_dir + '/etc/rustdesk') || [];
							for (let name in entries) {
								let est = fs.lstat(extract_dir + '/etc/rustdesk/' + name);
								if (!est || (est.type != 'file' && est.type != 'directory')) {
									has_dir = false;
									exit_code = 2;
									break;
								}
							}
						}

						// Validate extracted UCI config file before replacing live config
						if (has_cfg) {
							let cfg_raw = readfile(extract_dir + '/etc/config/rustdeskd');
							if (!cfg_raw || cfg_st.size > 65536 || index(cfg_raw, '\x00') >= 0 || !match(cfg_raw, /config\s+rustdeskd/)) {
								has_cfg = false;
								exit_code = 2;
							}
						}

						if (exit_code === 0 && (has_dir || has_cfg)) {
							init_action('rustdeskd', 'stop');
							if (has_dir) {
								execCommand('rm', '-rf /etc/rustdesk');
								execCommand('mv', extract_dir + '/etc/rustdesk /etc/rustdesk');
								execCommand('chmod', '700 /etc/rustdesk');
								if (fileExists('/etc/rustdesk/id_ed25519')) {
									execCommand('chmod', '600 /etc/rustdesk/id_ed25519');
								}
								if (fileExists('/etc/rustdesk/id_ed25519.pub')) {
									execCommand('chmod', '644 /etc/rustdesk/id_ed25519.pub');
								}
							}
							if (has_cfg) {
								execCommand('mv', extract_dir + '/etc/config/rustdeskd /etc/config/rustdeskd');
								execCommand('chmod', '644 /etc/config/rustdeskd');
							}
							let any_enabled = syncBootFromConfig();
							init_action('rustdeskd', any_enabled ? 'start' : 'stop');
						} else {
							exit_code = 2; // Invalid structure
						}
					}
				}
			}

			// Cleanup
			safeUnlink(tmp_b64);
			safeUnlink(tmp_tar);
			execCommand('rm', '-rf ' + extract_dir);

			if (exit_code === 0) {
				return { success: true };
			} else if (exit_code === 2) {
				return { success: false, error: 'Invalid backup format' };
			}

			return { success: false, error: 'Extraction failed or corrupted file' };
		}
	}
};

return { 'luci.rustdeskd': methods };
