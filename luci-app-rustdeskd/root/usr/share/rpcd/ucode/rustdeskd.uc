#!/usr/bin/env ucode
'use strict';

import { popen, access, readfile, writefile, stat, unlink, open } from 'fs';
import { process_list, init_enabled, init_action } from 'luci.sys';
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

// Get PIDs of hbbs and hbbr in a single process_list() pass
function getServicePids() {
	let pids = { hbbs: null, hbbr: null };
	for (let proc in process_list()) {
		let cmd = proc.COMMAND || '';
		if (!pids.hbbs && match(cmd, /(^|\/)hbbs(\s|$)/)) {
			pids.hbbs = proc.PID;
		} else if (!pids.hbbr && match(cmd, /(^|\/)hbbr(\s|$)/)) {
			pids.hbbr = proc.PID;
		}
		if (pids.hbbs && pids.hbbr) break;
	}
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

function buildStatus() {
	let boot_enabled = init_enabled('rustdeskd');
	let pids = getServicePids();
	let peer_info = getPeerInfo();

	return {
		hbbs_pid: pids.hbbs,
		hbbr_pid: pids.hbbr,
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
			const valid_actions = ['start', 'stop', 'restart', 'reload', 'enable', 'disable'];
			if (index(valid_actions, action) < 0) {
				return {
					success: false,
					error: 'Invalid action. Allowed: ' + join(', ', valid_actions)
				};
			}

			// Use luci.sys.init_action() for service control
			let result = init_action('rustdeskd', action);

			return {
				success: (result === 0),
				action: action,
				exit_code: result
			};
		}
	},

	toggle_component: {
		args: { component: 'component', action: 'action' },
		call: function(req) {
			let component = (req && req.args && req.args.component) ? req.args.component : '';
			let action = (req && req.args && req.args.action) ? req.args.action : '';

			if (component != 'hbbs' && component != 'hbbr') {
				return { success: false, error: 'Invalid component' };
			}
			if (action != 'start' && action != 'stop') {
				return { success: false, error: 'Invalid action' };
			}
			if (action == 'start' && !fileExists(BIN_DIR + '/' + component)) {
				return { success: false, error: 'Binary not found: ' + component };
			}

			let ctx = cursor();
			let sec_name = null;
			let cur_enabled = '0';
			let cur_enabled_relay = '0';
			ctx.foreach('rustdeskd', 'rustdeskd', function(s) {
				if (!sec_name) {
					sec_name = s['.name'];
					cur_enabled = s.enabled || '0';
					cur_enabled_relay = s.enabled_relay || '0';
				}
			});

			if (!sec_name) {
				return { success: false, error: 'Configuration section not found' };
			}

			let val = (action == 'start') ? '1' : '0';
			let opt_name = (component == 'hbbs') ? 'enabled' : 'enabled_relay';
			ctx.set('rustdeskd', sec_name, opt_name, val);
			ctx.commit('rustdeskd');

			if (component == 'hbbs') {
				cur_enabled = val;
			} else {
				cur_enabled_relay = val;
			}

			let init_act = (cur_enabled == '1' || cur_enabled_relay == '1') ? 'restart' : 'stop';
			let result = init_action('rustdeskd', init_act);

			return {
				success: (result === 0),
				component: component,
				action: action,
				enabled: (val == '1'),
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

			// Step 1: Stop the service first so keys are not in use
			// init_action is synchronous - waits for service to fully stop
			init_action('rustdeskd', 'stop');

			// Step 2: Remove existing keys
			let priv_deleted = safeUnlink(key_priv);
			let pub_deleted = safeUnlink(key_pub);

			// Verify keys are deleted
			let keys_deleted = !fileExists(key_priv) && !fileExists(key_pub);

			// The UI will call restart to regenerate the keys
			// hbbs automatically generates new keys on startup if they don't exist

			return {
				success: keys_deleted,
				keys_deleted: keys_deleted,
				priv_deleted: priv_deleted,
				pub_deleted: pub_deleted,
				key_path: key_pub,
				message: keys_deleted ? 'Keys deleted. Restart service to generate new keys.' : 'Failed to delete keys'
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
			// Make sure /etc/rustdesk exists before tar so it doesn't fail
			execCommand('mkdir', '-p /etc/rustdesk');
			let tar_res = execCommand('tar', '-czf ' + tmp_tar + ' -C / etc/rustdesk/ etc/config/rustdeskd');
			
			// Encode to base64
			let b64 = execCommand('base64', tmp_tar);
			safeUnlink(tmp_tar);
			
			return {
				success: (b64 != null),
				data: b64
			};
		}
	},

	restore_backup: {
		args: { data: 'data' },
		call: function(req) {
			if (!req || !req.args || !req.args.data) {
				return { success: false, error: 'No data provided' };
			}
			if (length(req.args.data) > 16777216) {
				return { success: false, error: 'Backup payload too large' };
			}
			
			let tmp_b64 = '/tmp/rustdesk_restore.b64';
			let tmp_tar = '/tmp/rustdesk_restore.tar.gz';
			let extract_dir = '/tmp/rustdesk_extract';
			
			let fs = require('fs');
			let f = fs.open(tmp_b64, 'w');
			if (!f) return { success: false, error: 'Failed to create temp file' };
			f.write(req.args.data);
			f.close();
			
			// Decode base64
			execCommand('base64', '-d ' + tmp_b64 + ' > ' + tmp_tar);
			
			let exit_code = 1;
			if (fileExists(tmp_tar)) {
				// Validate archive member paths before extraction (prevent path traversal)
				let list_out = execCommand('tar', '-tzf ' + tmp_tar + ' 2>/dev/null');
				let safe_archive = false;
				if (list_out) {
					safe_archive = true;
					for (let entry in split(list_out, '\n')) {
						let p = trim(entry);
						if (length(p) == 0) continue;
						let norm = replace(p, /^\.\//, '');
						if (substr(p, 0, 1) == '/' || index(p, '..') >= 0) {
							safe_archive = false;
							break;
						}
						if (index(norm, 'etc/rustdesk') !== 0 && norm != 'etc/config/rustdeskd') {
							safe_archive = false;
							break;
						}
					}
				}

				if (!safe_archive) {
					exit_code = 2;
				} else {
					// Clean and create extract dir
					execCommand('rm', '-rf ' + extract_dir);
					execCommand('mkdir', '-p ' + extract_dir);
					
					// Extract to temp dir, check exit code
					let pp = popen('tar -xzf ' + tmp_tar + ' -C ' + extract_dir, 'r');
					if (pp) {
						pp.read('all');
						exit_code = pp.close();
					}
					
					if (exit_code === 0) {
						let dir_st = fs.lstat(extract_dir + '/etc/rustdesk');
						let cfg_st = fs.lstat(extract_dir + '/etc/config/rustdeskd');
						let has_dir = dir_st && dir_st.type == 'directory';
						let has_cfg = cfg_st && cfg_st.type == 'file';

						if (has_dir || has_cfg) {
							init_action('rustdeskd', 'stop');
							if (has_dir) {
								execCommand('rm', '-rf /etc/rustdesk');
								execCommand('mv', extract_dir + '/etc/rustdesk /etc/rustdesk');
							}
							if (has_cfg) {
								execCommand('mv', extract_dir + '/etc/config/rustdeskd /etc/config/rustdeskd');
							}
							init_action('rustdeskd', 'start');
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
