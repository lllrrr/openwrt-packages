#!/usr/bin/ucode
'use strict';

let fs = require('fs');
let uci = require('uci');
let yaml = require('wrtmimi_yaml');

const PROFILES_DIR = '/etc/wrtmimi/profiles';
const ACTIVE_CONF = '/etc/wrtmimi/active.yaml';
const BACKUP_CONF = '/etc/wrtmimi/active.yaml.bak';
const CORE_PATH = '/usr/libexec/wrtmimi/mihomo';
const TASK_LOG = '/tmp/log/wrtmimi-tasks.log';
const WORK_DIR = '/etc/wrtmimi';
/* Written by prepareProfile after a successful core validation. start_service
 * uses it to skip validating the exact same active.yaml a second time. */
const VALIDATED_MARK = '/tmp/wrtmimi_active.validated';
/* `mihomo -t` spends ~1.5 s loading the 26 MB geodata even when the same
 * config was just validated. Cache successful results by config + core +
 * geodata + provider/rule signatures so switching back to a known-good
 * profile is fast without skipping validation of anything that changed. */
const CHECK_CACHE = '/tmp/wrtmimi_check_cache.json';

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
	let v = cursor.get('wrtmimi', 'main', key);
	return (v !== null && v !== '') ? v : def;
}

function dirnameOf(p) {
	let s = replace(p, /\/+$/, '');
	let i = rindex(s, '/');
	if (i < 0) return '.';
	if (i == 0) return '/';
	return substr(s, 0, i);
}

function indentOf(s) {
	let n = 0;
	while (n < length(s) && substr(s, n, 1) == ' ') n++;
	return n;
}

/*
 * mihomo cannot bind port 53 here: dnsmasq owns it on this router, and the
 * plugin routes DNS through dnsmasq, which forwards to mihomo on a private
 * port. Airport profiles very often ship `dns.listen: 0.0.0.0:53`; left as
 * is, the core fails to open its DNS inbound (or, worse, dnsmasq gets
 * pointed back at itself). The listen port is moved to 1053 in the active
 * copy only - the stored profile keeps the text the user pasted.
 */
const DNS_LOCAL_PORT = 1053;

function normalizeDnsListen(raw) {
	let lines = split(raw, '\n');
	let out = [];
	let inDns = false, changed = false;

	for (let line in lines) {
		let cr = '';
		let text = line;
		if (length(text) > 0 && substr(text, length(text) - 1) == '\r') {
			text = substr(text, 0, length(text) - 1);
			cr = '\r';
		}
		let trimmed = trim(text);
		let ind = indentOf(text);

		if (ind == 0 && match(trimmed, /^dns:[ \t]*(#.*)?$/)) {
			inDns = true;
			push(out, line);
			continue;
		}
		if (inDns) {
			if (trimmed != '' && ind == 0) {
				inDns = false;
			} else {
				let m = match(text, /^([ \t]+)listen:[ \t]*["']?([^"'# \t]+)["']?[ \t]*(#.*)?$/);
				if (m) {
					let pm = match(m[2], /^(.*:)?([0-9]+)$/);
					if (pm && int(pm[2]) == 53) {
						let host = pm[1] || '';
						let tail = (m[3] != null && m[3] != '') ? (' ' + m[3]) : '';
						push(out, m[1] + 'listen: ' + host + DNS_LOCAL_PORT + tail + cr);
						changed = true;
						continue;
					}
				}
			}
		}
		push(out, line);
	}

	return { raw: join('\n', out), changed: changed };
}

/* Signature of the materialized config plus the core binary. If it matches
 * the marker, active.yaml is byte-for-byte the file that already passed
 * `mihomo -t`, so start_service does not need to validate it again. */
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
		fileSig(WORK_DIR + '/GeoIP.dat'),
		fileSig(WORK_DIR + '/GeoSite.dat'),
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

/* `mihomo -t -f file` loads the whole configuration (rules, providers, DNS)
 * and exits; it is the only reliable syntax check for a YAML profile. */
function checkWithCore(corePath, filePath) {
	let st = fs.stat(corePath);
	if (!st) {
		return { ok: true, skipped_core_check: true, note: 'Core binary not installed yet; YAML syntax verified only.' };
	}
	let sig = checkSignature(corePath, filePath);
	let cache = readCheckCache();
	if (sig != '' && cache[sig] != null) {
		return { ok: true, cached: true };
	}
	let cmd = shellQuote(corePath) + ' -t -f ' + shellQuote(filePath) + ' 2>&1';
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
	return { ok: false, error: out != '' ? out : 'mihomo config test failed' };
}

/* Does the parsed YAML look like a mihomo configuration at all? A base64 or
 * JSON payload from a mis-set User-Agent parses as a scalar or an object with
 * unrelated keys, so require at least one section mihomo understands. */
function looksLikeMihomoConfig(cfg) {
	if (type(cfg) != 'object') return false;
	for (let k in [ 'proxies', 'proxy-providers', 'proxy-groups', 'rules',
		'mixed-port', 'port', 'socks-port', 'tun', 'dns' ]) {
		if (cfg[k] != null) return true;
	}
	return false;
}

/*
 * mihomo does not create the directories its cache file or provider files
 * live in. The core is started with `-d /etc/wrtmimi`, so relative paths land
 * in a directory this package owns; absolute paths in a profile (commonly
 * /etc/mihomo/cache.db from a desktop config) still need their parent created
 * before the core opens them. Creating the directories is enough - no part of
 * the user's configuration has to be rewritten.
 */
function normalizeRuntimePaths(cfg) {
	let notes = [];
	let dirs = [ WORK_DIR, WORK_DIR + '/providers', WORK_DIR + '/rules', '/tmp/log' ];

	let addDir = function(label, p) {
		if (type(p) != 'string' || trim(p) == '') return;
		p = trim(p);
		if (substr(p, 0, 1) != '/') return;
		let d = dirnameOf(p);
		if (d != '' && index(dirs, d) < 0) {
			push(dirs, d);
			push(notes, sprintf('%s: created %s', label, d));
		}
	};

	addDir('cache-file', cfg['cache-file']);

	if (type(cfg['proxy-providers']) == 'object') {
		for (let k, v in cfg['proxy-providers']) {
			if (type(v) == 'object') addDir(sprintf('proxy-providers.%s.path', k), v.path);
		}
	}
	if (type(cfg['rule-providers']) == 'object') {
		for (let k, v in cfg['rule-providers']) {
			if (type(v) == 'object') addDir(sprintf('rule-providers.%s.path', k), v.path);
		}
	}

	for (let d in dirs) system(['mkdir', '-p', d]);
	return notes;
}

/* ---------- dashboard (external-ui) ---------- */

const DEFAULT_UI_URL = 'https://github.com/MetaCubeX/metacubexd/archive/refs/heads/gh-pages.zip';
const UI_ZIP = '/tmp/wrtmimi_ui.zip';
const UI_TMP = '/tmp/wrtmimi_ui_extract';
const UI_CDNS = [ 'https://gh-proxy.org/', 'https://v4.gh-proxy.org/', 'https://v6.gh-proxy.org/', 'https://cdn.gh-proxy.org/' ];

/*
 * mihomo serves the dashboard from `external-ui` (relative to the home dir,
 * /etc/wrtmimi, unless absolute) and only downloads it from `external-ui-url`
 * itself when the directory is missing. That download sits on the critical
 * path of the first start, and profile URLs are often plain GitHub links the
 * router cannot reach. Fetch and unpack the archive while the profile is
 * prepared instead, so the core finds a complete local copy and the panel
 * works as soon as the service is up. The stored profile is not modified:
 * only the dashboard directory on disk is populated.
 */
function uiTargetOf(cfg) {
	let ui = cfg['external-ui'];
	if (type(ui) != 'string') return null;
	ui = trim(ui);
	if (ui == '') return null;

	let base = ui;
	if (substr(base, 0, 1) != '/') base = WORK_DIR + '/' + replace(base, /^\.?\/+/, '');
	base = replace(base, /\/+$/, '');
	if (base == '') return null;

	let name = '';
	if (type(cfg['external-ui-name']) == 'string') name = trim(cfg['external-ui-name']);
	if (name != '' && (!match(name, /^[a-zA-Z0-9._-]+$/) || name == '.' || name == '..')) name = '';

	return { base: base, name: name, target: name != '' ? (base + '/' + name) : base };
}

function uiUrlCandidates(url) {
	let out = [ url ];
	let cursor = uci.cursor();
	if (getMainOption(cursor, 'cdn_mode', 'auto') == 'off') return out;

	/* The profile URL may already be wrapped in some third-party proxy
	 * (https://some-proxy/https://github.com/...). Unwrap it so the built-in
	 * mirrors can be tried when that proxy is down. */
	let gh = '';
	let gi = index(url, 'https://github.com/');
	if (gi >= 0) gh = substr(url, gi);
	if (gh == '') return out;

	let custom = trim(getMainOption(cursor, 'cdn_custom', ''));
	if (custom != '' && match(custom, /^https?:\/\//)) {
		if (substr(custom, length(custom) - 1) != '/') custom += '/';
		push(out, custom + gh);
	}
	for (let p in UI_CDNS) push(out, p + gh);
	return out;
}

function uiDownload(url, dest, maxTime) {
	fs.unlink(dest);
	let rc = system(['curl', '-fsSL', '--connect-timeout', '8', '--max-time', maxTime, '-o', dest, url]);
	if (rc != 0) {
		fs.unlink(dest);
		return false;
	}
	let st = fs.stat(dest);
	return !!(st && st.size > 0);
}

/* Archives are either flat (zashboard dist.zip) or wrap everything in one
 * top-level folder (metacubexd gh-pages.zip). Both must land as the target
 * directory's index.html, not one level below it. */
function uiRootOf(dir) {
	if (fs.stat(dir + '/index.html')) return dir;
	let names = fs.lsdir(dir) || [];
	let found = null;
	for (let n in names) {
		if (n == '.' || n == '..') continue;
		if (fs.stat(dir + '/' + n + '/index.html')) {
			if (found != null) return null;
			found = n;
		}
	}
	return found != null ? (dir + '/' + found) : null;
}

function ensureDashboard(cfg) {
	let t = uiTargetOf(cfg);
	if (!t) return { ok: true, skipped: true };
	if (fs.stat(t.target + '/index.html')) return { ok: true, skipped: true, path: t.target };

	let url = (type(cfg['external-ui-url']) == 'string') ? trim(cfg['external-ui-url']) : '';
	if (url == '') url = DEFAULT_UI_URL;
	if (!match(url, /^https?:\/\//)) {
		logTask(sprintf('ERROR: invalid external-ui-url "%s"; dashboard not downloaded', url));
		return { ok: false, error: 'invalid external-ui-url' };
	}

	if (!fs.access('/usr/bin/unzip', 'x') && !fs.access('/bin/unzip', 'x')) {
		logTask('ERROR: unzip is not installed; cannot unpack the dashboard into ' + t.target);
		return { ok: false, error: 'unzip not installed' };
	}

	let got = false;
	logTask(sprintf('Downloading dashboard from %s', url));
	for (let u in uiUrlCandidates(url)) {
		if (uiDownload(u, UI_ZIP, '60')) { got = true; break; }
	}
	if (!got) {
		logTask(sprintf('ERROR: dashboard download failed for %s; leaving it to the core', url));
		return { ok: false, error: 'download failed' };
	}

	system(['rm', '-rf', UI_TMP]);
	system(['mkdir', '-p', UI_TMP]);
	let rc = system(['unzip', '-q', '-o', UI_ZIP, '-d', UI_TMP]);
	fs.unlink(UI_ZIP);
	if (rc != 0) {
		system(['rm', '-rf', UI_TMP]);
		logTask('ERROR: dashboard archive could not be extracted');
		return { ok: false, error: 'unzip failed' };
	}

	let root = uiRootOf(UI_TMP);
	if (!root) {
		system(['rm', '-rf', UI_TMP]);
		logTask('ERROR: dashboard archive has no index.html');
		return { ok: false, error: 'archive has no index.html' };
	}

	system(['mkdir', '-p', t.base]);
	system(['rm', '-rf', t.target]);
	system(['mkdir', '-p', t.target]);
	system(['cp', '-a', root + '/.', t.target + '/']);
	system(['rm', '-rf', UI_TMP]);
	logTask(sprintf('Dashboard installed at %s', t.target));
	return { ok: true, path: t.target };
}

function prepareProfile(id) {
	if (!validId(id)) return { ok: false, error: 'Invalid profile ID' };
	let cursor = uci.cursor();
	let srcPath = sprintf('%s/%s.yaml', PROFILES_DIR, id);
	let raw = fs.readfile(srcPath);
	if (raw === null) {
		return { ok: false, error: 'Profile file not found: ' + srcPath };
	}

	let dnsFix = normalizeDnsListen(raw);
	if (dnsFix.changed) {
		raw = dnsFix.raw;
		logTask(sprintf('dns.listen moved to port %d (dnsmasq owns port 53)', DNS_LOCAL_PORT));
	}

	let cfg;
	try {
		cfg = yaml.parse(raw);
	} catch (e) {
		return { ok: false, error: 'Invalid YAML syntax: ' + e };
	}

	if (type(cfg) != 'object') {
		return { ok: false, error: 'Configuration root must be a YAML mapping' };
	}

	let pathNotes = normalizeRuntimePaths(cfg);
	for (let n in pathNotes) logTask('Config path normalized: ' + n);

	let candidate = '/tmp/wrtmimi_candidate.yaml';
	fs.writefile(candidate, raw);

	let chk = checkWithCore(CORE_PATH, candidate);
	if (!chk.ok) {
		fs.unlink(candidate);
		logTask(sprintf('Validation failed for profile "%s": %s', id, chk.error));
		return { ok: false, error: chk.error };
	}

	system(['mkdir', '-p', '/etc/wrtmimi']);
	if (fs.stat(ACTIVE_CONF)) {
		system(['cp', '-f', ACTIVE_CONF, BACKUP_CONF]);
	}
	system(['cp', '-f', candidate, ACTIVE_CONF]);
	fs.unlink(candidate);
	writeValidatedMarker();

	cursor.set('wrtmimi', 'main', 'active_profile', id);
	cursor.commit('wrtmimi');

	let uiRes = ensureDashboard(cfg);
	if (!uiRes.ok) logTask(sprintf('Dashboard not prepared for profile "%s": %s', id, uiRes.error || 'failed'));

	logTask(sprintf('Prepared active configuration from profile "%s"', id));
	return {
		ok: true,
		profile_id: id,
		skipped_core_check: chk.skipped_core_check
	};
}

/*
 * Make sure the runtime directories of an already materialized config exist
 * (for example /etc/wrtmimi/active.yaml written by hand or restored from a
 * backup), so a config that predates the normalization above cannot put the
 * service into a crash loop either.
 */
function sanitizeFile(filePath) {
	let raw = fs.readfile(filePath);
	if (raw === null) return { ok: false, error: 'File not found: ' + filePath };
	let cfg;
	try {
		cfg = yaml.parse(raw);
	} catch (e) {
		return { ok: false, error: 'Invalid YAML: ' + e };
	}
	if (type(cfg) != 'object') return { ok: false, error: 'Configuration root must be a YAML mapping' };
	let notes = normalizeRuntimePaths(cfg);
	for (let n in notes) logTask(sprintf('Sanitized %s: %s', filePath, n));
	/* A hand-written or restored active.yaml gets the same dashboard
	 * treatment as one prepared from a profile. */
	ensureDashboard(cfg);
	return { ok: true, changed: length(notes) > 0, notes: notes };
}

function fetchSubscription(id) {
	if (!validId(id)) return { ok: false, error: 'Invalid profile ID' };
	let cursor = uci.cursor();
	let url = cursor.get('wrtmimi', id, 'url');
	let name = cursor.get('wrtmimi', id, 'name') || id;
	if (!url || !match(url, /^https?:\/\//)) {
		return { ok: false, error: 'Invalid or missing subscription URL' };
	}

	let ua = getMainOption(cursor, 'sub_user_agent', 'mihomo');
	let tmpDl = sprintf('/tmp/wrtmimi_sub_%s.yaml', id);

	logTask(sprintf('Updating subscription "%s" (%s)...', name, url));

	let rc = system(['curl', '-fsSL', '--connect-timeout', '15', '--max-time', '60', '-A', ua, '-o', tmpDl, url]);
	if (rc != 0) {
		fs.unlink(tmpDl);
		let msg = sprintf('Failed to download subscription "%s" (curl exit %d)', name, rc);
		logTask('ERROR: ' + msg);
		return { ok: false, error: msg };
	}

	let raw = fs.read(tmpDl);
	fs.unlink(tmpDl);
	if (raw === null || trim(raw) == '') {
		return { ok: false, error: 'Downloaded subscription is empty' };
	}

	let parsed;
	try {
		parsed = yaml.parse(raw);
	} catch (e) {
		let msg = sprintf('Subscription "%s" is not valid YAML: %s', name, e);
		logTask('ERROR: ' + msg);
		return { ok: false, error: msg };
	}

	if (!looksLikeMihomoConfig(parsed)) {
		let msg = sprintf('Subscription "%s" does not look like a mihomo (Clash YAML) configuration', name);
		logTask('ERROR: ' + msg);
		return { ok: false, error: msg };
	}

	let tmpCheck = sprintf('/tmp/wrtmimi_sub_chk_%s.yaml', id);
	fs.writefile(tmpCheck, raw);
	let chk = checkWithCore(CORE_PATH, tmpCheck);
	fs.unlink(tmpCheck);

	if (!chk.ok) {
		let msg = sprintf('Subscription "%s" failed mihomo config test: %s', name, chk.error);
		logTask('ERROR: ' + msg);
		return { ok: false, error: msg };
	}

	system(['mkdir', '-p', PROFILES_DIR]);
	let destPath = sprintf('%s/%s.yaml', PROFILES_DIR, id);
	fs.writefile(destPath, raw);

	let p = fs.popen('date "+%Y-%m-%d %H:%M:%S"', 'r');
	let now = p ? trim(p.read('all')) : '';
	if (p) p.close();
	cursor.set('wrtmimi', id, 'updated_at', now);
	cursor.commit('wrtmimi');

	let activeId = cursor.get('wrtmimi', 'main', 'active_profile');
	let reloaded = false;
	if (activeId == id) {
		let prep = prepareProfile(id);
		if (!prep.ok) return prep;
		let pSvc = fs.popen('ubus -S call service list \'{"name":"wrtmimi"}\' 2>/dev/null', 'r');
		let outSvc = pSvc ? pSvc.read('all') : '';
		if (pSvc) pSvc.close();
		if (index(outSvc, '"running":true') >= 0) {
			system(['/etc/init.d/wrtmimi', 'reload']);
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
	cursor.foreach('wrtmimi', 'profile', (s) => {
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
	let mark = fs.readfile(VALIDATED_MARK);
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
	printf('%J\n', { ok: false, error: 'Usage: sub-manager.uc {prepare|sanitize|fetch|fetch_all} [arg]' });
	exit(1);
}
