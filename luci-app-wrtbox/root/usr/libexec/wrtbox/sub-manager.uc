#!/usr/bin/ucode
'use strict';

let fs = require('fs');
let uci = require('uci');

const PROFILES_DIR = '/etc/wrtbox/profiles';
const ACTIVE_CONF = '/etc/wrtbox/active.json';
const BACKUP_CONF = '/etc/wrtbox/active.json.bak';
const CORE_PATH = '/usr/libexec/wrtbox/sing-box';
const TASK_LOG = '/tmp/log/wrtbox-tasks.log';
const CORE_LOG = '/tmp/log/sing-box.log';
const WORK_DIR = '/etc/wrtbox';
const CACHE_FILE = '/etc/wrtbox/cache.db';
/* Written by prepareProfile after a successful core validation. start_service
 * uses it to skip validating the exact same active.json a second time. */
const VALIDATED_MARK = '/tmp/wrtbox_active.validated';
/* `sing-box check` parses the whole configuration; cache successful results
 * by config + core + provider signatures so switching back to a known-good
 * profile is fast without skipping validation of anything that changed. */
const CHECK_CACHE = '/tmp/wrtbox_check_cache.json';

function shellQuote(s) {
	return "'" + replace(s || '', "'", "'\\''") + "'";
}

function logTask(msg) {
	system(['mkdir', '-p', '/tmp/log']);
	let st = fs.stat(TASK_LOG);
	if (st && st.size > 524288) {
		system(['/bin/sh', '-c', 'tail -n 300 ' + shellQuote(TASK_LOG) + ' > ' + shellQuote(TASK_LOG + '.tmp') + ' && mv -f ' + shellQuote(TASK_LOG + '.tmp') + ' ' + shellQuote(TASK_LOG)]);
	}
	let p = fs.popen('date "+%Y-%m-%d %H:%M:%S"', 'r');
	let now = p ? trim(p.read('all')) : '';
	if (p) p.close();
	let fp = fs.open(TASK_LOG, 'a');
	if (fp) {
		fp.write(sprintf('[%s] [sub] %s\n', now, msg));
		fp.close();
	}
}

function validId(id) {
	return type(id) == 'string' && match(id, /^[a-zA-Z0-9_-]{1,64}$/) != null;
}

function getMainOption(cursor, key, def) {
	let v = cursor.get('wrtbox', 'main', key);
	return (v !== null && v !== '') ? v : def;
}

function stripJsonComments(str) {
	if (type(str) != 'string') return '';
	let out = [];
	let i = 0;
	let n = length(str);
	let inStr = false;
	let esc = false;

	while (i < n) {
		let ch = substr(str, i, 1);
		let next = (i + 1 < n) ? substr(str, i + 1, 1) : '';
		if (inStr) {
			push(out, ch);
			if (esc) {
				esc = false;
			} else if (ch == '\\') {
				esc = true;
			} else if (ch == '"') {
				inStr = false;
			}
			i++;
		} else {
			if (ch == '"') {
				inStr = true;
				push(out, ch);
				i++;
			} else if (ch == '/' && next == '/') {
				i += 2;
				while (i < n && substr(str, i, 1) != '\n') i++;
			} else if (ch == '/' && next == '*') {
				i += 2;
				while (i + 1 < n && !(substr(str, i, 1) == '*' && substr(str, i + 1, 1) == '/')) i++;
				i += 2;
			} else {
				push(out, ch);
				i++;
			}
		}
	}
	return join('', out);
}

function parseJsonFlexible(raw) {
	try {
		return json(raw);
	} catch (e) {
		return json(stripJsonComments(raw));
	}
}

/* Signature of the materialized config plus the core binary. If it matches
 * the marker, active.json is byte-for-byte the file that already passed
 * `sing-box check -c`, so start_service does not need to validate it again. */
function activeSignature() {
	let a = fs.stat(ACTIVE_CONF);
	let c = fs.stat(CORE_PATH);
	if (!a || !c) return null;
	return sprintf('%d %d %d %d', a.size, a.mtime, c.size, c.mtime);
}

function writeValidatedMarker() {
	let sig = activeSignature();
	if (sig == null) return false;
	try {
		fs.writefile(VALIDATED_MARK, sig);
		return true;
	} catch (e) {
		return false;
	}
}

function fileSig(path) {
	let st = fs.stat(path);
	return st ? sprintf('%s:%d:%d', path, st.size, st.mtime) : '';
}

function dirSig(dir) {
	let names = fs.lsdir(dir) || [];
	sort(names);
	let out = [];
	for (let n in names) {
		if (n == '.' || n == '..') continue;
		let s = fileSig(dir + '/' + n);
		if (s != '') push(out, s);
	}
	return join(',', out);
}

function checkSignature(corePath, filePath) {
	let p = fs.popen('md5sum ' + shellQuote(filePath) + ' 2>/dev/null', 'r');
	let out = p ? trim(p.read('all')) : '';
	if (p) p.close();
	let m = match(out, /^([0-9a-f]{32})/);
	let hash = m ? m[1] : '';
	if (hash == '') return '';
	return join('|', [
		hash,
		fileSig(corePath),
		dirSig(WORK_DIR + '/providers'),
		dirSig(WORK_DIR + '/rules')
	]);
}

function readCheckCache() {
	let raw = fs.readfile(CHECK_CACHE);
	if (!raw) return {};
	try {
		let obj = json(raw);
		return (type(obj) == 'object') ? obj : {};
	} catch (e) {
		return {};
	}
}

function writeCheckCache(cache) {
	let keys = [];
	for (let k in cache) push(keys, k);
	while (length(keys) > 16) {
		let oldest = keys[0], ts = int(cache[oldest] || 0);
		for (let k in keys) {
			if (int(cache[k] || 0) < ts) {
				oldest = k;
				ts = int(cache[k] || 0);
			}
		}
		delete cache[oldest];
		let next = [];
		for (let k in keys) if (k != oldest) push(next, k);
		keys = next;
	}
	try {
		fs.writefile(CHECK_CACHE, sprintf('%J', cache));
	} catch (e) {}
}

function checkWithCore(corePath, filePath) {
	let st = fs.stat(corePath);
	if (!st) {
		return { ok: true, skipped_core_check: true, note: 'Core binary not installed yet; JSON syntax verified only.' };
	}
	let sig = checkSignature(corePath, filePath);
	let cache = readCheckCache();
	if (sig != '' && cache[sig] != null) {
		return { ok: true, cached: true };
	}
	let cmd = shellQuote(corePath) + ' check -c ' + shellQuote(filePath) + ' 2>&1';
	let p = fs.popen(cmd, 'r');
	let out = p ? trim(p.read('all')) : '';
	let rc = p ? p.close() : 1;
	if (rc == 0) {
		if (sig != '') {
			cache[sig] = int(time());
			writeCheckCache(cache);
		}
		return { ok: true, skipped_core_check: false };
	}
	if (sig != '' && cache[sig] != null) {
		delete cache[sig];
		writeCheckCache(cache);
	}
	return { ok: false, error: out != '' ? out : 'sing-box check failed' };
}

/*
 * sing-box opens cache_file on startup and does NOT create its parent
 * directory. Subscription/bundled configs commonly carry a path like
 * "/etc/sing-box/cache.db" which does not exist on OpenWrt, so the core dies
 * with "initialize cache-file: ... no such file or directory" and procd
 * respawns it until it gives up ("crash loop"). `sing-box check` never touches
 * the cache file, so config validation cannot catch it.
 *
 * Every activated config therefore has its cache file rewritten into the
 * directory this package owns and creates.
 */
function rewriteCachePath(holder, label, notes) {
	if (type(holder) != 'object') return;
	if (holder.path == CACHE_FILE) return;
	if (type(holder.path) == 'string' && holder.path != '') {
		push(notes, sprintf('%s: %s -> %s', label, holder.path, CACHE_FILE));
	} else {
		push(notes, sprintf('%s: (default) -> %s', label, CACHE_FILE));
	}
	holder.path = CACHE_FILE;
}

/*
 * sing-box logs to stderr by default and procd forwards that to syslog at
 * LOG_ERR priority. Subscription configs run at "level": "info", which means
 * one line per DNS exchange: a few hundred lines per ten minutes, all tagged
 * as errors, flushing the ring buffer before anything can be read. Point the
 * core at a file this package owns instead; the log page reads it directly.
 */
function normalizeLog(cfg, notes) {
	let lc = cfg.log;
	if (type(lc) != 'object') {
		cfg.log = { output: CORE_LOG };
		push(notes, sprintf('log.output: (stderr) -> %s', CORE_LOG));
		return;
	}
	if (lc.disabled == true) return;
	if (lc.output == CORE_LOG) return;
	if (type(lc.output) == 'string' && lc.output != '')
		push(notes, sprintf('log.output: %s -> %s', lc.output, CORE_LOG));
	else
		push(notes, sprintf('log.output: (stderr) -> %s', CORE_LOG));
	lc.output = CORE_LOG;
}

/*
 * Remote providers cache the downloaded subscription under "path". Like the
 * cache file, sing-box does not create its parent directory: templates and
 * imported configs point at /etc/sing-box/providers/, which does not exist on
 * OpenWrt. Move every provider cache into WORK_DIR so the directory this
 * package owns is always there before the core opens it.
 */
function rewriteProviderPaths(cfg, notes) {
	if (type(cfg.providers) != 'array') return;
	let idx = 0;
	for (let p in cfg.providers) {
		if (type(p) == 'object' && type(p.path) == 'string' && p.path != '') {
			let name = (type(p.tag) == 'string' && p.tag != '')
				? replace(p.tag, /[^a-zA-Z0-9_-]/g, '_') + '.json'
				: sprintf('provider-%d.json', idx);
			let target = sprintf('%s/providers/%s', WORK_DIR, name);
			if (p.path != target) {
				push(notes, sprintf('providers[%d].path: %s -> %s', idx, p.path, target));
				p.path = target;
			}
		}
		idx = idx + 1;
	}
}

function normalizeRuntimePaths(cfg) {
	let notes = [];
	rewriteCachePath(cfg.cache_file, 'cache_file.path', notes);
	if (type(cfg.experimental) == 'object') {
		rewriteCachePath(cfg.experimental.cache_file, 'experimental.cache_file.path', notes);
	}
	rewriteProviderPaths(cfg, notes);
	normalizeLog(cfg, notes);
	system(['mkdir', '-p', WORK_DIR, WORK_DIR + '/providers', '/tmp/log']);
	return notes;
}

function prepareProfile(id) {
	if (!validId(id)) return { ok: false, error: 'Invalid profile ID' };
	let cursor = uci.cursor();
	let srcPath = sprintf('%s/%s.json', PROFILES_DIR, id);
	let raw = fs.readfile(srcPath);
	if (raw === null) {
		return { ok: false, error: 'Profile file not found: ' + srcPath };
	}

	let cfg;
	try {
		cfg = parseJsonFlexible(raw);
	} catch (e) {
		return { ok: false, error: 'Invalid JSON syntax: ' + e };
	}

	if (type(cfg) != 'object') {
		return { ok: false, error: 'Configuration root must be a JSON object' };
	}

	// Keep sing-box from writing its cache outside a directory that exists.
	let pathNotes = normalizeRuntimePaths(cfg);
	for (let n in pathNotes) logTask('Config path normalized: ' + n);

	let candidate = '/tmp/wrtbox_candidate.json';

	// The panel is whatever the configuration declares. A profile without a
	// Clash API service or dashboard gets none - the app does not invent one.
	fs.writefile(candidate, sprintf('%.2J\n', cfg));
	let chk = checkWithCore(CORE_PATH, candidate);

	if (!chk.ok) {
		fs.unlink(candidate);
		logTask(sprintf('Validation failed for profile "%s": %s', id, chk.error));
		return { ok: false, error: chk.error };
	}

	system(['mkdir', '-p', '/etc/wrtbox']);
	if (fs.stat(ACTIVE_CONF)) {
		system(['cp', '-f', ACTIVE_CONF, BACKUP_CONF]);
	}
	fs.writefile(ACTIVE_CONF, sprintf('%.2J\n', cfg));
	fs.unlink(candidate);
	writeValidatedMarker();

	cursor.set('wrtbox', 'main', 'active_profile', id);
	cursor.commit('wrtbox');

	logTask(sprintf('Prepared active configuration from profile "%s"', id));
	return {
		ok: true,
		profile_id: id,
		skipped_core_check: chk.skipped_core_check
	};
}

/*
 * Rewrites runtime paths of an already materialized config (for example
 * /etc/wrtbox/active.json written by hand or restored from a backup), so a
 * config that predates the normalization above cannot put the service into a
 * crash loop either.
 */
function sanitizeFile(filePath) {
	let raw = fs.readfile(filePath);
	if (raw === null) return { ok: false, error: 'File not found: ' + filePath };
	let cfg;
	try {
		cfg = parseJsonFlexible(raw);
	} catch (e) {
		return { ok: false, error: 'Invalid JSON: ' + e };
	}
	if (type(cfg) != 'object') return { ok: false, error: 'Configuration root must be a JSON object' };
	let notes = normalizeRuntimePaths(cfg);
	if (length(notes) > 0) {
		fs.writefile(filePath, sprintf('%.2J\n', cfg));
		for (let n in notes) logTask(sprintf('Sanitized %s: %s', filePath, n));
	}
	return { ok: true, changed: length(notes) > 0, notes: notes };
}

function fetchSubscription(id) {
	if (!validId(id)) return { ok: false, error: 'Invalid profile ID' };
	let cursor = uci.cursor();
	let url = cursor.get('wrtbox', id, 'url');
	let name = cursor.get('wrtbox', id, 'name') || id;
	if (!url || !match(url, /^https?:\/\//)) {
		return { ok: false, error: 'Invalid or missing subscription URL' };
	}

	let ua = getMainOption(cursor, 'sub_user_agent', 'sing-box');
	let tmpDl = sprintf('/tmp/wrtbox_sub_%s.json', id);

	logTask(sprintf('Updating subscription "%s" (%s)...', name, url));

	let rc = system(['curl', '-fsSL', '--connect-timeout', '15', '--max-time', '60', '-A', ua, '-o', tmpDl, url]);
	if (rc != 0) {
		fs.unlink(tmpDl);
		let msg = sprintf('Failed to download subscription "%s" (curl exit %d)', name, rc);
		logTask('ERROR: ' + msg);
		return { ok: false, error: msg };
	}

	let raw = fs.readfile(tmpDl);
	fs.unlink(tmpDl);
	if (raw === null || trim(raw) == '') {
		return { ok: false, error: 'Downloaded subscription is empty' };
	}

	let parsed;
	try {
		parsed = parseJsonFlexible(raw);
	} catch (e) {
		let msg = sprintf('Subscription "%s" is not valid sing-box JSON: %s', name, e);
		logTask('ERROR: ' + msg);
		return { ok: false, error: msg };
	}

	if (type(parsed) != 'object' || (type(parsed.outbounds) != 'array' && type(parsed.inbounds) != 'array')) {
		let msg = sprintf('Subscription "%s" JSON does not look like a sing-box configuration (missing inbounds/outbounds)', name);
		logTask('ERROR: ' + msg);
		return { ok: false, error: msg };
	}

	let corePath = CORE_PATH;
	let tmpCheck = sprintf('/tmp/wrtbox_sub_chk_%s.json', id);
	fs.writefile(tmpCheck, raw);
	let chk = checkWithCore(corePath, tmpCheck);
	fs.unlink(tmpCheck);

	if (!chk.ok) {
		let msg = sprintf('Subscription "%s" failed sing-box check: %s', name, chk.error);
		logTask('ERROR: ' + msg);
		return { ok: false, error: msg };
	}

	system(['mkdir', '-p', PROFILES_DIR]);
	let destPath = sprintf('%s/%s.json', PROFILES_DIR, id);
	fs.writefile(destPath, raw);

	let p = fs.popen('date "+%Y-%m-%d %H:%M:%S"', 'r');
	let now = p ? trim(p.read('all')) : '';
	if (p) p.close();
	cursor.set('wrtbox', id, 'updated_at', now);
	cursor.commit('wrtbox');

	let activeId = cursor.get('wrtbox', 'main', 'active_profile');
	let reloaded = false;
	if (activeId == id) {
		let prep = prepareProfile(id);
		if (!prep.ok) return prep;
		let pSvc = fs.popen('ubus -S call service list \'{"name":"wrtbox"}\' 2>/dev/null', 'r');
		let outSvc = pSvc ? pSvc.read('all') : '';
		if (pSvc) pSvc.close();
		if (index(outSvc, '"running":true') >= 0) {
			system(['/etc/init.d/wrtbox', 'reload']);
			reloaded = true;
			logTask(sprintf('Hot-reloaded service with updated subscription "%s"', name));
		}
	}

	logTask(sprintf('Subscription "%s" updated successfully', name));
	return { ok: true, profile_id: id, updated_at: now, reloaded: reloaded };
}

function fetchAllSubscriptions() {
	let cursor = uci.cursor();
	let ids = [];
	cursor.foreach('wrtbox', 'profile', (s) => {
		if (s.type == 'subscription' && s.url) {
			push(ids, s['.name']);
		}
	});

	let results = [];
	let okCount = 0;
	let failCount = 0;
	for (let id in ids) {
		let res = fetchSubscription(id);
		push(results, res);
		if (res.ok) okCount++;
		else failCount++;
	}

	return { ok: failCount == 0, total: length(ids), succeeded: okCount, failed: failCount, results: results };
}

let action = ARGV[0];

if (action == 'prepare') {
	let res = prepareProfile(ARGV[1]);
	printf('%J\n', res);
	exit(res.ok ? 0 : 1);
} else if (action == 'sanitize') {
	let res = sanitizeFile(ARGV[1] || ACTIVE_CONF);
	printf('%J\n', res);
	exit(res.ok ? 0 : 1);
} else if (action == 'mark-check') {
	let sig = activeSignature();
	let mark = fs.read(VALIDATED_MARK);
	exit(sig != null && mark != null && trim(mark) == sig ? 0 : 1);
} else if (action == 'mark-write') {
	writeValidatedMarker();
	exit(0);
} else if (action == 'fetch') {
	let res = fetchSubscription(ARGV[1]);
	printf('%J\n', res);
	exit(res.ok ? 0 : 1);
} else if (action == 'fetch_all') {
	let res = fetchAllSubscriptions();
	printf('%J\n', res);
	exit(res.ok ? 0 : 1);
} else {
	printf('%J\n', { ok: false, error: 'Usage: sub-manager.uc {prepare|sanitize|mark-check|mark-write|fetch|fetch_all} [arg]' });
	exit(1);
}
