'use strict';

let fs = require('fs');
let uci = require('uci');
let ubus = require('ubus').connect();
let yaml = require('wrtmimi_yaml');

const PROFILES_DIR = '/etc/wrtmimi/profiles';
const PROVIDERS_DIR = '/etc/wrtmimi/providers';
const RULES_DIR = '/etc/wrtmimi/rules';
const ACTIVE_CONF = '/etc/wrtmimi/active.yaml';
/* Shared with core-manager.sh: set when a running service is stopped by a
 * core uninstall, consumed after the next successful install. A plain file,
 * not UCI, because committing UCI fires procd's reload trigger. */
const RESUME_FLAG = '/etc/wrtmimi/.resume-after-install';
const CORE_PATH = '/usr/libexec/wrtmimi/mihomo';
const CORE_MANAGER = '/usr/libexec/wrtmimi/core-manager.sh';
const TASK_STATE = '/tmp/wrtmimi_core_task.json';
const TASK_LOCK = '/tmp/wrtmimi_core_update.lock';
const TASK_LOG = '/tmp/log/wrtmimi-tasks.log';
const CORE_LOG = '/tmp/log/mihomo.log';
const CORE_LOG_MAX = 1048576;
const CHECK_FILE = '/tmp/wrtmimi_check.json';
const RELEASE_CACHE = '/tmp/wrtmimi_release.json';
const RELEASE_TTL = 600;
const PLUGIN_REPO = 'OpenSourceVision/luci-app-wrtmimi';
const PLUGIN_MANAGER = '/usr/libexec/wrtmimi/plugin-manager.sh';
const PLUGIN_MAIN_PKG = 'luci-app-wrtmimi';
const PLUGIN_I18N_PKG = 'luci-i18n-wrtmimi-zh-cn';
const PLUGIN_DIR = '/tmp/wrtmimi_plugin';
const PLUGIN_TASK_STATE = '/tmp/wrtmimi_plugin_task.json';
const PLUGIN_TASK_LOCK = '/tmp/wrtmimi_plugin_task.lock';
const PLUGIN_CHECK_FILE = '/tmp/wrtmimi_plugin_check.json';
const PLUGIN_CHECK_TTL = 300;
/* Clash API listens on a fixed local port for the panel link, taken from the
 * core's own defaults when the profile does not spell it out. */
const DEFAULT_CLASH_PORT = 9090;

function shellQuote(s) {
	return "'" + replace(s || '', "'", "'\\''") + "'";
}

function validId(id) {
	return type(id) == 'string' && match(id, /^[a-zA-Z0-9_-]{1,64}$/) != null;
}

function runCmd(cmd) {
	let p = fs.popen(cmd, 'r');
	let out = p ? p.read('all') : '';
	let rc = p ? p.close() : 1;
	return { rc: rc, out: out };
}

/*
 * The core writes to /tmp/log/mihomo.log (the activated config is redirected
 * there). Keep the file bounded, show its tail, then append the service
 * lifecycle lines that still go to syslog. Only when the file is empty - core
 * too old to be redirected, unwritable /tmp - fall back to syslog entirely.
 */
function stripAnsi(s) {
	return replace(s, /\x1b\[[0-9;]*[A-Za-z]/g, '');
}

/*
 * Rewrite in place: the core holds the file open in append mode, so renaming a
 * trimmed copy over it would leave the core writing into an unlinked inode.
 */
function trimCoreLog() {
	let st = fs.stat(CORE_LOG);
	if (!st || st.size <= CORE_LOG_MAX) return;
	/* rotate-log.sh owns the tail+cat rewrite (cron and start_service call it
	 * too), so reuse it instead of keeping a second copy here. */
	runCmd('/usr/libexec/wrtmimi/rotate-log.sh');
}

function readCoreLog() {
	trimCoreLog();

	let raw = fs.readfile(CORE_LOG) || '';
	let lines = (raw == '') ? [] : split(raw, '\n');
	if (length(lines) > 250) lines = slice(lines, length(lines) - 250);

	let pattern = (length(lines) > 0) ? 'wrtmimi' : 'wrtmimi|mihomo';
	let svc = trim(runCmd("logread 2>/dev/null | grep -E '" + pattern + "' | tail -n 40").out || '');

	let out = [];
	if (svc != '') push(out, stripAnsi(svc));
	if (length(lines) > 0) push(out, join('\n', lines));
	return join('\n\n', out);
}

function getMainOpt(cursor, key, def) {
	let v = cursor.get('wrtmimi', 'main', key);
	return (v !== null && v !== '') ? v : def;
}

function hasConfigSource(cursor) {
	let activeConf = fs.stat(ACTIVE_CONF);
	if (activeConf && activeConf.size > 0) return true;

	let activeId = getMainOpt(cursor, 'active_profile', '');
	if (!validId(activeId)) return false;

	let profile = fs.stat(sprintf('%s/%s.yaml', PROFILES_DIR, activeId));
	return !!(profile && profile.size > 0);
}

/* ---------- mihomo YAML summary ---------- */

function asArray(v) {
	return (type(v) == 'array') ? v : [];
}

function asObject(v) {
	return (type(v) == 'object') ? v : {};
}

function clashApiOf(cfg) {
	let ec = cfg['external-controller'];
	let host = '', port = null;
	if (type(ec) == 'string' && trim(ec) != '') {
		let s = trim(replace(ec, /^https?:\/\//, ''));
		s = replace(s, /\/.*$/, '');
		let m = match(s, /^(.*):([0-9]+)$/);
		if (m) {
			host = trim(m[1]);
			port = int(m[2]);
		} else if (match(s, /^[0-9]+$/)) {
			port = int(s);
		}
	}
	return {
		host: host,
		port: port,
		secret: (type(cfg.secret) == 'string') ? cfg.secret : '',
		ui: (type(cfg['external-ui']) == 'string') ? trim(cfg['external-ui']) : '',
		/* With external-ui-name mihomo serves the dashboard under
		 * /ui/<name>/ and /ui/ only lists the directory. */
		uiName: (type(cfg['external-ui-name']) == 'string') ? trim(cfg['external-ui-name']) : ''
	};
}

function listenersOf(cfg) {
	let out = [];
	let add = function(type, port, network) {
		port = int(port || 0);
		if (port <= 0) return;
		push(out, { type: type, listen: '', port: port, network: network || '' });
	};
	add('mixed', cfg['mixed-port'], '');
	add('http', cfg['port'], '');
	add('socks', cfg['socks-port'], '');

	for (let l in asArray(cfg.listeners)) {
		if (type(l) != 'object') continue;
		let t = l.type || 'unknown';
		add(t, l.port, (type(l.network) == 'string') ? trim(l.network) : '');
	}
	return out;
}

/*
 * Parse a profile YAML in-process. mihomo's runtime facts are flat keys:
 * tun.enable, tproxy-port, redir-port, listeners[] and external-controller.
 * The summary shape matches what the overview page already renders.
 */
function inspectJsonFile(path) {
	let raw = fs.readfile(path);
	if (raw == null) return null;

	let cfg;
	try {
		cfg = yaml.parse(raw);
	} catch (e) {
		return null;
	}
	if (type(cfg) != 'object') return null;

	let modes = [];
	let intercept = {};

	if (type(cfg.tun) == 'object' && cfg.tun.enable === true) {
		let iface = (type(cfg.tun.device) == 'string' && trim(cfg.tun.device) != '')
			? trim(cfg.tun.device) : 'tun0';
		push(modes, sprintf('tun (%s)', iface));
		intercept.tun = true;
	}

	let tproxyPort = int(cfg['tproxy-port'] || 0);
	if (tproxyPort > 0) {
		push(modes, sprintf('tproxy (:%d)', tproxyPort));
		intercept.tproxy = true;
	}
	let redirPort = int(cfg['redir-port'] || 0);
	if (redirPort > 0) {
		push(modes, sprintf('redirect (:%d)', redirPort));
		intercept.redirect = true;
	}

	let listeners = listenersOf(cfg);
	for (let l in listeners) {
		if (l.type == 'tproxy' && !intercept.tproxy) {
			push(modes, sprintf('tproxy (:%d)', l.port));
			intercept.tproxy = true;
		} else if ((l.type == 'redirect' || l.type == 'redir') && !intercept.redirect) {
			push(modes, sprintf('redirect (:%d)', l.port));
			intercept.redirect = true;
		}
	}

	let modeKeys = [];
	for (let k in [ 'tun', 'tproxy', 'redirect' ])
		if (intercept[k]) push(modeKeys, k);
	let coreMode = join('+', modeKeys);

	let api = clashApiOf(cfg);
	/* No external-ui directory means mihomo has no dashboard to serve, even
	 * though the Clash API itself is up. */
	let panelEnabled = (api.port != null && api.port > 0 && api.ui != '');

	return {
		modes: modes,
		mode: coreMode,
		listeners: listeners,
		clash_host: api.host,
		clash_port: api.port,
		clash_secret: api.secret,
		clash_ui: api.ui,
		clash_ui_name: api.uiName,
		api_host: api.host,
		api_port: api.port,
		api_secret: api.secret,
		api_dashboard: panelEnabled,
		api_path: ''
	};
}

/*
 * get_status runs on every poll, so the expensive lookups are memoized on
 * flash-cheap /tmp files. Without this every refresh forked four processes
 * (mihomo, core-manager, ucode, df) and stalled rpcd for other requests.
 */

const ARCH_CACHE = '/tmp/wrtmimi_arch.cache';
const COREVER_CACHE = '/tmp/wrtmimi_corever.cache';
/* Bumped when the shape of a summary changes: the entry is keyed by the config
 * file only, so an old entry would be served to the new UI without the fields
 * it now reads. */
const SUMMARY_CACHE = '/tmp/wrtmimi_summary_v3.cache';

function cachedArch() {
	let raw = fs.readfile(ARCH_CACHE);
	if (raw != null) {
		raw = trim(raw);
		if (raw != '') return raw;
	}
	let res = runCmd('/usr/libexec/wrtmimi/core-manager.sh arch 2>/dev/null');
	let arch = trim(res.out || '');
	if (arch != '') {
		try { fs.writefile(ARCH_CACHE, arch); } catch (e) {}
	}
	return arch;
}

/* Keyed by the binary mtime so a fresh install invalidates the entry. */
function cachedCoreVersion() {
	let st = fs.stat(CORE_PATH);
	if (!st) return '';

	let raw = fs.readfile(COREVER_CACHE);
	if (raw) {
		let nl = index(raw, '\n');
		let head = (nl >= 0) ? substr(raw, 0, nl) : raw;
		let fields = split(trim(head), ' ');
		if (length(fields) >= 2 && int(fields[0]) == int(st.mtime))
			return fields[1];
	}

	/* mihomo -v prints "Mihomo Meta v1.19.36 linux amd64 with go1.24 ...". */
	let res = runCmd(shellQuote(CORE_PATH) + ' -v 2>/dev/null');
	let m = match(res.out, /v[0-9]+\.[0-9][^ \t\r\n]*/);
	let ver = m ? m[0] : '';
	if (ver != '') {
		try { fs.writefile(COREVER_CACHE, sprintf('%d %s', st.mtime, ver)); } catch (e) {}
	}
	return ver;
}

/* Keyed by path + mtime + size; the summary only changes with the file. */
function cachedSummary(path, tag) {
	let st = fs.stat(path);
	if (!st) return null;

	let cacheFile = sprintf('%s_%s', SUMMARY_CACHE, tag || 'active');
	let key = sprintf('%s|%d|%d', path, st.mtime, st.size);
	let raw = fs.readfile(cacheFile);
	if (raw) {
		let nl = index(raw, '\n');
		if (nl >= 0 && substr(raw, 0, nl) == key) {
			try {
				return json(substr(raw, nl + 1));
			} catch (e) {}
		}
	}

	let summary = inspectJsonFile(path);
	try { fs.writefile(cacheFile, key + '\n' + sprintf('%J', summary)); } catch (e) {}
	return summary;
}

/* ---------- shared helpers ---------- */

function serviceInstance() {
	let svc = ubus.call('service', 'list', { name: 'wrtmimi' });
	let inst = svc && svc.wrtmimi && svc.wrtmimi.instances && svc.wrtmimi.instances.wrtmimi;

	return (inst && inst.running && inst.pid) ? inst : null;
}

/* Clock ticks are reported in USER_HZ, which is 100 on every OpenWrt target. */
const PROC_HZ = 100;

/* How long the core has been up and how much memory it holds. procd knows the
 * pid but not the start time, so uptime is the process start ticks against the
 * boot clock. Both numbers come from /proc and cost two small reads, which is
 * all this can afford on a 10s status poll. */
function runtimeOf(pid) {
	pid = int(pid || 0);
	if (pid <= 0) return null;

	let stat = fs.readfile(sprintf('/proc/%d/stat', pid));
	if (!stat) return null;

	/* The command name sits in parentheses and may contain spaces, so the
	 * field list is counted from the last ')': the next field is #3 (state),
	 * which puts starttime (#22) at index 19. */
	let cutoff = rindex(stat, ')');
	if (cutoff <= 0) return null;

	let fields = split(trim(substr(stat, cutoff + 1)), ' ');
	let startTicks = int(fields[19] || 0);

	let bootSecs = 0;
	let boot = fs.readfile('/proc/uptime');
	if (boot) {
		let m = match(boot, /^([0-9]+)/);
		if (m) bootSecs = int(m[1]);
	}

	let uptime = 0;
	if (bootSecs > 0 && startTicks > 0) uptime = bootSecs - int(startTicks / PROC_HZ);
	if (uptime < 0) uptime = 0;

	let rss = 0;
	let status = fs.readfile(sprintf('/proc/%d/status', pid));
	if (status) {
		let m = match(status, /VmRSS:[ \t]*([0-9]+)/);
		if (m) rss = int(m[1]);
	}

	return { uptime: uptime, rss: rss };
}

function activeSummaryOf(cursor) {
	let activeId = getMainOpt(cursor, 'active_profile', '');

	if (fs.stat(ACTIVE_CONF)) return cachedSummary(ACTIVE_CONF, 'active');

	if (activeId != '' && validId(activeId)) {
		let pf = sprintf('%s/%s.yaml', PROFILES_DIR, activeId);
		if (fs.stat(pf)) return cachedSummary(pf, 'active');
	}

	return null;
}

/* ---------- file editor ---------- */

/*
 * mihomo -t prints structured log lines ("time=... level=error msg=...")
 * followed by a generic failure line; the UI only wants the actual reason.
 */
function coreErrorText(out) {
	let msgs = [];
	for (let line in split(out || '', '\n')) {
		line = trim(line);
		if (line == '' || index(line, 'test failed') >= 0) continue;
		let m = match(line, /msg="(.*)"/);
		if (m && index(line, 'level=error') >= 0) push(msgs, m[1]);
		else if (index(line, 'level=info') < 0 && index(line, 'level=warning') < 0) push(msgs, line);
	}
	if (length(msgs) == 0) return trim(out || '');
	return join('\n', msgs);
}

/*
 * The editor page works on opaque keys ("profile:<id>", "rule:<file>",
 * "provider:<file>") instead of paths: rpcd runs as root, so the browser never
 * gets to name a file, only to pick one that was listed for it.
 */
const EDITABLE_EXT = [ '.yaml', '.yml', '.txt', '.list' ];
const EDIT_TMP = '/tmp/wrtmimi_edit_check.yaml';

function validFileName(name) {
	return type(name) == 'string' && match(name, /^[a-zA-Z0-9_.-]{1,128}$/) != null
		&& substr(name, 0, 1) != '.' && index(name, '..') < 0;
}

function isEditableName(name) {
	for (let ext in EDITABLE_EXT) {
		if (length(name) > length(ext) && substr(name, length(name) - length(ext)) == ext) return true;
	}
	return false;
}

function editDirOf(kind) {
	if (kind == 'profile') return PROFILES_DIR;
	if (kind == 'rule') return RULES_DIR;
	if (kind == 'provider') return PROVIDERS_DIR;
	return null;
}

function resolveEditTarget(key) {
	if (type(key) != 'string') return null;
	let i = index(key, ':');
	if (i <= 0) return null;
	let kind = substr(key, 0, i);
	let name = substr(key, i + 1);

	if (kind == 'profile') {
		if (!validId(name)) return null;
		let cursor = uci.cursor();
		if (cursor.get('wrtmimi', name) == null) return null;
		return { kind: kind, name: name, path: sprintf('%s/%s.yaml', PROFILES_DIR, name) };
	}
	if (kind == 'rule' || kind == 'provider') {
		if (!validFileName(name) || !isEditableName(name)) return null;
		return { kind: kind, name: name, path: sprintf('%s/%s', editDirOf(kind), name) };
	}
	return null;
}

function editDirEntries(dir, kind) {
	let out = [];
	if (!fs.stat(dir)) return out;
	let names = fs.lsdir(dir) || [];
	sort(names);
	for (let n in names) {
		if (!validFileName(n) || !isEditableName(n)) continue;
		let p = sprintf('%s/%s', dir, n);
		let st = fs.stat(p);
		if (!st) continue;
		push(out, {
			key: kind + ':' + n,
			kind: kind,
			name: n,
			label: n,
			size: st.size,
			exists: true,
			active: false,
			type: '',
			updated_at: ''
		});
	}
	return out;
}

function editFileList() {
	let cursor = uci.cursor();
	let activeId = getMainOpt(cursor, 'active_profile', '');
	let all = [];

	cursor.foreach('wrtmimi', 'profile', (s) => {
		let id = s['.name'];
		let st = fs.stat(sprintf('%s/%s.yaml', PROFILES_DIR, id));
		push(all, {
			key: 'profile:' + id,
			kind: 'profile',
			name: id,
			label: s.name || id,
			type: s.type || 'local',
			active: id == activeId,
			size: st ? st.size : 0,
			exists: st != null,
			updated_at: s.updated_at || ''
		});
	});

	let out = [];
	/* The active profile is what people open the editor for, so it leads. */
	for (let f in all) if (f.active) push(out, f);
	for (let f in all) if (!f.active) push(out, f);
	for (let f in editDirEntries(RULES_DIR, 'rule')) push(out, f);
	for (let f in editDirEntries(PROVIDERS_DIR, 'provider')) push(out, f);
	return { active_profile: activeId, files: out };
}

/* ---------- background release checks ---------- */

function readReleaseCache() {
	let raw = fs.readfile(RELEASE_CACHE);
	if (!raw) return null;

	let nl = index(raw, '\n');
	if (nl <= 0) return null;

	let ts = int(substr(raw, 0, nl));
	if (ts <= 0 || time() - ts > RELEASE_TTL) return null;

	try {
		return json(substr(raw, nl + 1));
	} catch (e) {
		return null;
	}
}

function checkRunning() {
	let lock = CHECK_FILE + '.lock';
	if (!fs.stat(lock)) return false;

	let pid = trim(fs.readfile(lock) || '');
	return pid != '' && fs.stat('/proc/' + pid) != null;
}

/*
 * A release check hits the network for up to a minute. Running it inline used
 * to block the whole rpcd handler queue, which froze every other page of the
 * UI (and made the browser XHR time out). It now runs detached and the front
 * end polls get_core_check for the result.
 */
function startCheck(force) {
	let out = CHECK_FILE;
	let tmp = out + '.tmp';
	let lock = CHECK_FILE + '.lock';
	let runner = CHECK_FILE + '.run';
	/* The lock must carry the pid of the shell that runs the check, so
	 * checkRunning() keeps reporting true for as long as the job lives.
	 * The runner is a written-out script rather than a nested `sh -c "..."`:
	 * the quoting in that form is fragile and silently stopped launching the
	 * job once the release-channel argument was dropped. The result is renamed
	 * into place so pollers never read a partial file. */
	let script = '#!/bin/sh\n'
		+ 'echo $$ > ' + shellQuote(lock) + '\n'
		+ shellQuote(CORE_MANAGER) + ' check "" ' + shellQuote(force) + ' > ' + shellQuote(tmp) + ' 2>/dev/null\n'
		+ 'mv -f ' + shellQuote(tmp) + ' ' + shellQuote(out) + '\n'
		+ 'rm -f ' + shellQuote(lock) + ' ' + shellQuote(runner) + '\n';

	fs.writefile(runner, script);
	system(['/bin/sh', '-c', '/bin/sh ' + shellQuote(runner) + ' >/dev/null 2>&1 &']);
}

/* ---------- plugin self-update helpers ---------- */

function readJsonFile(path) {
	let raw = fs.readfile(path);
	if (!raw) return null;
	try {
		return json(raw);
	} catch (e) {
		return null;
	}
}

function pluginTaskRunning() {
	let pid = trim(fs.readfile(PLUGIN_TASK_LOCK) || '');
	return pid != '' && fs.stat('/proc/' + pid) != null;
}

/* The installed package version: apk keeps P:/V: pairs in installed, opkg
 * keeps Package:/Version: pairs in status, source builds carry a single-line
 * /usr/libexec/wrtmimi/version. Same precedence as get_about(). */
function pluginInstalledVersion() {
	let version = '';
	let db = fs.readfile('/lib/apk/db/installed') || fs.readfile('/usr/lib/opkg/status') || '';
	let pkg = '', ver = '';
	let lines = split(db, '\n');
	for (let i = 0; i < length(lines); i++) {
		let line = lines[i];
		if (substr(line, 0, 2) == 'P:') {
			pkg = trim(substr(line, 2));
			ver = '';
		} else if (substr(line, 0, 2) == 'V:') {
			ver = trim(substr(line, 2));
		} else if (line == '' && (pkg == 'luci-app-wrtmimi' || pkg == 'luci-i18n-wrtmimi-zh-cn')) {
			if (pkg == 'luci-app-wrtmimi' && ver != '') { version = ver; break; }
		}
	}
	if (version == '') {
		let v = fs.readfile('/usr/libexec/wrtmimi/version');
		if (v) version = trim(v);
	}
	return version;
}

function startPluginTask(action, tag) {
	let runner = PLUGIN_DIR + '.run';
	let script = '#!/bin/sh\n'
		+ 'echo $$ > ' + shellQuote(PLUGIN_TASK_LOCK) + '\n'
		+ shellQuote(PLUGIN_MANAGER) + ' ' + shellQuote(action) + ' ' + shellQuote(tag || '') + ' >/dev/null 2>&1\n'
		+ 'rm -f ' + shellQuote(PLUGIN_TASK_LOCK) + ' ' + shellQuote(runner) + '\n';
	fs.writefile(runner, script);
	/* Publish "running" synchronously before spawning the worker. Otherwise
	 * the UI's first poll sees the previous "done" state and an unchanged
	 * CHECK_FILE, and reports the old release instead of waiting for this
	 * check to finish. */
	fs.writefile(PLUGIN_TASK_STATE, sprintf('%J\n', {
		status: 'running',
		message: 'Starting...',
		tag: '',
		version: '',
		started_at: int(time()),
		updated_at: int(time())
	}));
	system(['/bin/sh', '-c', '/bin/sh ' + shellQuote(runner) + ' >/dev/null 2>&1 &']);
}

return {
	'luci.wrtmimi': {
		get_status: {
			call: function() {
				let cursor = uci.cursor();
				let coreExists = fs.access(CORE_PATH, 'x');
				let coreVersion = coreExists ? cachedCoreVersion() : '';

				let arch = cachedArch();

				let inst = serviceInstance();
				let running = inst != null;

				let activeId = getMainOpt(cursor, 'active_profile', '');
				let activeName = activeId != '' ? (cursor.get('wrtmimi', activeId, 'name') || activeId) : '';
				let activeSummary = activeSummaryOf(cursor);

				return {
					/* UCI is the source of truth: the package manager can
					 * leave an rc.d link behind on a fresh install, and
					 * init.d's boot() guard removes it at the next boot. */
					autostart: getMainOpt(cursor, 'autostart', '0') == '1',
					running: running,
					core_exists: coreExists,
					core_version: coreVersion,
					core_tag: getMainOpt(cursor, 'core_tag', ''),
					cdn_mode: getMainOpt(cursor, 'cdn_mode', 'auto'),
					cdn_custom: getMainOpt(cursor, 'cdn_custom', ''),
					arch: arch,
					active_profile_name: activeName,
					active_summary: activeSummary,
					/* Nothing runs, nothing to measure: the UI shows a dash
					 * rather than the last numbers the process left behind. */
					runtime: inst ? runtimeOf(inst.pid) : null,
					config_available: hasConfigSource(cursor)
				};
			}
		},

		service_action: {
			args: { action: '' },
			call: function(req) {
				let act = req.args.action;
				if (index(['start', 'stop', 'restart', 'reload'], act) < 0) {
					return { ok: false, error: 'Invalid service action' };
				}
				if (act == 'start' || act == 'restart') {
					let cursor = uci.cursor();
					if (!fs.access(CORE_PATH, 'x')) {
						return { ok: false, error: 'core_missing' };
					}
					if (!hasConfigSource(cursor)) {
						return { ok: false, error: 'config_missing' };
					}
				}
				/* A deliberate stop cancels a pending "resume after core
				 * reinstall" intent: the user no longer wants it running. */
				if (act == 'stop' && fs.stat(RESUME_FLAG)) fs.unlink(RESUME_FLAG);
				let rc = system(['/etc/init.d/wrtmimi', act]);
				let error = rc == 0 ? null : ((act == 'start' || act == 'restart') ? 'service_start_failed' : 'service_action_failed');
				return { ok: rc == 0, rc: rc, error: error };
			}
		},

		check_core_update: {
			args: { force: '' },
			call: function(req) {
				let force = (req.args.force == '1' || req.args.force === true) ? '1' : '0';

				if (!checkRunning()) {
					if (force != '1') {
						let cached = readReleaseCache();
						if (cached) {
							cached.pending = false;
							return cached;
						}
					}
					startCheck(force);
				}

				return { ok: true, pending: true };
			}
		},

		get_core_check: {
			call: function() {
				let running = checkRunning();
				let raw = fs.readfile(CHECK_FILE);
				if (raw) {
					try {
						let res = json(raw);
						res.pending = running;
						return res;
					} catch (e) {}
				}

				return { ok: true, pending: running };
			}
		},

		install_core: {
			args: { tag: '' },
			call: function(req) {
				let tag = req.args.tag || '';
				if (tag != '' && !match(tag, /^[a-zA-Z0-9._-]+$/)) {
					return { ok: false, error: 'Invalid tag format' };
				}

				if (fs.stat(TASK_LOCK)) {
					let oldPid = trim(fs.readfile(TASK_LOCK) || '');
					if (oldPid != '' && fs.stat('/proc/' + oldPid)) {
						return { ok: false, error: 'Core update task is already running' };
					}
				}

				let cmd = '/usr/libexec/wrtmimi/core-manager.sh install ' + shellQuote(tag) + ' >/dev/null 2>&1 &';
				system(['/bin/sh', '-c', cmd]);
				return { ok: true, started: true };
			}
		},

		uninstall_core: {
			call: function() {
				let res = runCmd('/usr/libexec/wrtmimi/core-manager.sh uninstall 2>/dev/null');
				try {
					return json(res.out);
				} catch (e) {
					return { ok: false, error: res.out || 'Uninstall failed' };
				}
			}
		},

		get_core_task: {
			call: function() {
				let raw = fs.readfile(TASK_STATE);
				let state = { status: 'idle', progress: 0, message: '' };
				if (raw) {
					try { state = json(raw); } catch (e) {}
				}
				let running = false;
				if (fs.stat(TASK_LOCK)) {
					let pid = trim(fs.readfile(TASK_LOCK) || '');
					if (pid != '' && fs.stat('/proc/' + pid)) running = true;
				}
				if (state.status == 'running' && !running) {
					state.status = 'idle';
				}
				return state;
			}
		},

		set_autostart: {
			args: { enabled: '' },
			call: function(req) {
				let on = (req.args.enabled == '1' || req.args.enabled == 'true') ? '1' : '0';
				let cursor = uci.cursor();
				// Settle the boot link and stop a running instance before the
				// commit, because the commit fires procd's reload trigger: the
				// service must already be down when it runs, otherwise the
				// trigger would cycle it back up. Turning the switch on only
				// arms the boot link, it does not start anything now.
				let rc = system(['/etc/init.d/wrtmimi', on == '1' ? 'enable' : 'disable']);
				if (rc != 0) {
					/* Do not commit a value the boot link disagrees with. */
					return { ok: false, error: 'Failed to update the boot link' };
				}
				if (on == '0') {
					system(['/etc/init.d/wrtmimi', 'stop']);
					if (fs.stat(RESUME_FLAG)) fs.unlink(RESUME_FLAG);
				}
				cursor.set('wrtmimi', 'main', 'autostart', on);
				cursor.commit('wrtmimi');
				return { ok: true, autostart: on == '1' };
			}
		},

		save_core_settings: {
			args: { cdn_mode: '', cdn_custom: '' },
			call: function(req) {
				let mode = req.args.cdn_mode || '';
				let custom = trim(req.args.cdn_custom || '');
				if (mode != '' && index(['auto', 'off'], mode) < 0) {
					return { ok: false, error: 'Invalid download mode' };
				}
				if (custom != '' && !match(custom, /^https?:\/\/[^ \t\n'"]+$/)) {
					return { ok: false, error: 'Invalid CDN prefix' };
				}
				let cursor = uci.cursor();
				if (mode != '') cursor.set('wrtmimi', 'main', 'cdn_mode', mode);
				cursor.set('wrtmimi', 'main', 'cdn_custom', custom);
				cursor.commit('wrtmimi');
				return { ok: true, cdn_mode: mode, cdn_custom: custom };
			}
		},

		list_profiles: {
			call: function() {
				let cursor = uci.cursor();
				let activeId = getMainOpt(cursor, 'active_profile', '');
				let list = [];
				cursor.foreach('wrtmimi', 'profile', (s) => {
					let id = s['.name'];
					let filePath = sprintf('%s/%s.yaml', PROFILES_DIR, id);
					let st = fs.stat(filePath);
					push(list, {
						id: id,
						name: s.name || id,
						type: s.type || 'local',
						url: s.url || '',
						updated_at: s.updated_at || '',
						size: st ? st.size : 0,
						exists: st != null,
						active: id == activeId
					});
				});
				return {
					ok: true,
					active_profile: activeId,
					profiles: list,
					sub_settings: {
						auto_update: getMainOpt(cursor, 'sub_auto_update', '0') == '1',
						cron: getMainOpt(cursor, 'sub_update_cron', '0 5 * * *'),
						user_agent: getMainOpt(cursor, 'sub_user_agent', 'mihomo')
					}
				};
			}
		},

		get_profile_content: {
			args: { id: '' },
			call: function(req) {
				let id = req.args.id;
				if (!validId(id)) return { ok: false, error: 'Invalid profile ID' };
				let filePath = sprintf('%s/%s.yaml', PROFILES_DIR, id);
				let content = fs.readfile(filePath);
				if (content === null) return { ok: false, error: 'Profile file not found' };
				return { ok: true, id: id, content: content };
			}
		},

		save_profile: {
			args: { id: '', name: '', type: '', url: '', content: '' },
			call: function(req) {
				let id = req.args.id;
				if (!id || id == '') {
					id = sprintf('p_%x', time());
				}
				if (!validId(id)) return { ok: false, error: 'Profile ID must be alphanumeric/underscore/hyphen' };

				let pType = req.args.type || 'local';
				if (index(['local', 'subscription'], pType) < 0) {
					return { ok: false, error: 'Invalid profile type' };
				}

				let name = trim(req.args.name || id);
				let url = trim(req.args.url || '');
				let content = req.args.content || '';

				if (pType == 'subscription') {
					if (!match(url, /^https?:\/\//)) {
						return { ok: false, error: 'Subscription URL must start with http:// or https://' };
					}
				}

				if (content != '') {
					try {
						let obj = yaml.parse(content);
						if (type(obj) != 'object') return { ok: false, error: 'YAML root must be a mapping' };
					} catch (e) {
						return { ok: false, error: 'Invalid YAML syntax: ' + e };
					}
				} else if (pType == 'local') {
					let existing = fs.stat(sprintf('%s/%s.yaml', PROFILES_DIR, id));
					if (!existing) return { ok: false, error: 'YAML content cannot be empty for local profile' };
				}

				let cursor = uci.cursor();
				cursor.set('wrtmimi', id, 'profile');
				cursor.set('wrtmimi', id, 'name', name);
				cursor.set('wrtmimi', id, 'type', pType);
				if (pType == 'subscription') {
					cursor.set('wrtmimi', id, 'url', url);
				} else {
					cursor.delete('wrtmimi', id, 'url');
				}

				if (content != '') {
					system(['mkdir', '-p', PROFILES_DIR]);
					let dest = sprintf('%s/%s.yaml', PROFILES_DIR, id);
					fs.writefile(dest, content);
					let dr = runCmd('date "+%Y-%m-%d %H:%M:%S"');
					cursor.set('wrtmimi', id, 'updated_at', trim(dr.out || ''));
				}
				cursor.commit('wrtmimi');

				// If active profile content was updated, re-prepare and reload safely
				let activeId = getMainOpt(cursor, 'active_profile', '');
				let reloaded = false;
				if (content != '' && activeId == id) {
					let prep = runCmd('/usr/libexec/wrtmimi/sub-manager.uc prepare ' + shellQuote(id));
					if (prep.rc != 0) {
						let err = prep.out;
						try { err = json(prep.out).error; } catch (e) {}
						return { ok: false, id: id, error: 'Saved, but active validation failed: ' + err };
					}
					let svc = ubus.call('service', 'list', { name: 'wrtmimi' });
					if (svc && svc.wrtmimi && svc.wrtmimi.instances && svc.wrtmimi.instances.wrtmimi && svc.wrtmimi.instances.wrtmimi.running) {
						system(['/etc/init.d/wrtmimi', 'reload']);
						reloaded = true;
					}
				}

				return { ok: true, id: id, reloaded: reloaded };
			}
		},

		delete_profile: {
			args: { id: '' },
			call: function(req) {
				let id = req.args.id;
				if (!validId(id)) return { ok: false, error: 'Invalid profile ID' };
				let cursor = uci.cursor();
				let activeId = getMainOpt(cursor, 'active_profile', '');
				/* Deleting the running profile would only clear the pointer: the
				 * service keeps using the already-prepared active.yaml, while the
				 * UI claims no profile is active. Refuse instead of leaving that
				 * invisible mismatch behind. */
				if (activeId == id) {
					return { ok: false, error: 'Cannot delete the active profile. Activate another profile first.' };
				}
				cursor.delete('wrtmimi', id);
				cursor.commit('wrtmimi');
				fs.unlink(sprintf('%s/%s.yaml', PROFILES_DIR, id));
				return { ok: true };
			}
		},

		activate_profile: {
			args: { id: '' },
			call: function(req) {
				let id = req.args.id;
				if (!validId(id)) return { ok: false, error: 'Invalid profile ID' };

				let svc = ubus.call('service', 'list', { name: 'wrtmimi' });
				let running = !!(svc && svc.wrtmimi && svc.wrtmimi.instances && svc.wrtmimi.instances.wrtmimi && svc.wrtmimi.instances.wrtmimi.running);

				/* Stop before swapping active.yaml: the uci commit inside
				 * prepare and the file change itself would otherwise fire
				 * procd's reload trigger / file watch on top of our restart.
				 * Stopping first also lets us bring the old config back if
				 * validation of the new profile fails. */
				if (running) system(['/etc/init.d/wrtmimi', 'stop']);

				let res = runCmd('/usr/libexec/wrtmimi/sub-manager.uc prepare ' + shellQuote(id));
				let parsed;
				try {
					parsed = json(res.out);
				} catch (e) {
					parsed = { ok: false, error: res.out || 'Failed to prepare profile' };
				}
				if (!parsed.ok) {
					if (running) system(['/etc/init.d/wrtmimi', 'start']);
					return parsed;
				}

				if (running) {
					system(['/etc/init.d/wrtmimi', 'start']);
					parsed.reloaded = true;
				}
				return parsed;
			}
		},

		list_edit_files: {
			call: function() {
				let list = editFileList();
				return {
					ok: true,
					active_profile: list.active_profile,
					files: list.files
				};
			}
		},

		read_edit_file: {
			args: { key: '' },
			call: function(req) {
				let target = resolveEditTarget(req.args.key);
				if (!target) return { ok: false, error: 'Invalid file key' };
				let content = fs.readfile(target.path);
				if (content === null) return { ok: false, error: 'File not found' };
				let st = fs.stat(target.path);
				return {
					ok: true,
					key: req.args.key,
					kind: target.kind,
					name: target.name,
					content: content,
					size: st ? st.size : 0
				};
			}
		},

		write_edit_file: {
			args: { key: '', content: '' },
			call: function(req) {
				let target = resolveEditTarget(req.args.key);
				if (!target) return { ok: false, error: 'Invalid file key' };
				if (type(req.args.content) != 'string') return { ok: false, error: 'Invalid content' };

				let content = req.args.content;

				if (target.kind == 'profile') {
					let parsed;
					try {
						parsed = yaml.parse(content);
					} catch (e) {
						return { ok: false, error: 'Invalid YAML syntax: ' + e };
					}
					if (type(parsed) != 'object') {
						return { ok: false, error: 'YAML root must be a mapping' };
					}
					/* The same gate as activating the profile: mihomo -t
					 * rejects rules or providers the core cannot load, which a
					 * bare YAML parse would happily accept. */
					if (fs.access(CORE_PATH, 'x')) {
						fs.writefile(EDIT_TMP, content);
						let chk = runCmd(shellQuote(CORE_PATH) + ' -t -f ' + shellQuote(EDIT_TMP) + ' 2>&1');
						fs.unlink(EDIT_TMP);
						if (chk.rc != 0) {
							let msg = coreErrorText(chk.out);
							return { ok: false, error: msg != '' ? msg : 'mihomo config test failed' };
						}
					}
				} else if (match(target.name, /\.(yaml|yml)$/)) {
					/* Rule/proxy providers are either YAML or a plain list;
					 * only the YAML flavours can be syntax-checked here. */
					try {
						yaml.parse(content);
					} catch (e) {
						return { ok: false, error: 'Invalid YAML syntax: ' + e };
					}
				}

				system(['mkdir', '-p', editDirOf(target.kind)]);
				fs.writefile(target.path, content);

				let prepared = false, reloaded = false;

				if (target.kind == 'profile') {
					let cursor = uci.cursor();
					let dr = runCmd('date "+%Y-%m-%d %H:%M:%S"');
					cursor.set('wrtmimi', target.name, 'updated_at', trim(dr.out || ''));
					cursor.commit('wrtmimi');

					if (getMainOpt(cursor, 'active_profile', '') == target.name) {
						let prep = runCmd('/usr/libexec/wrtmimi/sub-manager.uc prepare ' + shellQuote(target.name));
						if (prep.rc != 0) {
							let err = prep.out;
							try { err = json(prep.out).error; } catch (e) {}
							return { ok: false, error: 'Saved, but active validation failed: ' + err };
						}
						prepared = true;
						if (serviceInstance()) {
							system(['/etc/init.d/wrtmimi', 'reload']);
							reloaded = true;
						}
					}
				} else if (serviceInstance()) {
					/* Providers are read at startup/reload only. */
					system(['/etc/init.d/wrtmimi', 'reload']);
					reloaded = true;
				}

				let st = fs.stat(target.path);
				return {
					ok: true,
					key: req.args.key,
					prepared: prepared,
					reloaded: reloaded,
					size: st ? st.size : 0
				};
			}
		},

		update_subscription: {
			args: { id: '' },
			call: function(req) {
				let id = req.args.id;
				if (id == '__all__') {
					let res = runCmd('/usr/libexec/wrtmimi/sub-manager.uc fetch_all');
					try { return json(res.out); } catch (e) { return { ok: false, error: res.out || 'Fetch all failed' }; }
				}
				if (!validId(id)) return { ok: false, error: 'Invalid profile ID' };
				let res = runCmd('/usr/libexec/wrtmimi/sub-manager.uc fetch ' + shellQuote(id));
				try { return json(res.out); } catch (e) { return { ok: false, error: res.out || 'Fetch failed' }; }
			}
		},

		save_sub_settings: {
			args: { auto_update: '', cron: '', user_agent: '' },
			call: function(req) {
				let autoUpdate = (req.args.auto_update == '1' || req.args.auto_update == 'true') ? '1' : '0';
				/* The UI only offers a daily time, so "M H * * *" is the sole
				 * accepted shape. A five-field free-form check used to let
				 * things like "99 99 * * *" through: busybox cron drops the
				 * line and auto-update silently never runs. */
				let cron = trim(replace(req.args.cron || '0 5 * * *', /[ \t]+/g, ' '));
				let ua = trim(req.args.user_agent || 'mihomo');
				if (cron == '') cron = '0 5 * * *';
				if (!match(cron, /^[0-5]?[0-9] ([01]?[0-9]|2[0-3]) \* \* \*$/)) {
					return { ok: false, error: 'Invalid cron expression (expected "M H * * *")' };
				}
				if (ua == '') ua = 'mihomo';
				ua = replace(ua, /[\r\n\t]/g, '');
				ua = replace(ua, '"', '');
				ua = replace(ua, "'", '');
				ua = replace(ua, '\\', '');

				let cursor = uci.cursor();
				cursor.set('wrtmimi', 'main', 'sub_auto_update', autoUpdate);
				cursor.set('wrtmimi', 'main', 'sub_update_cron', cron);
				cursor.set('wrtmimi', 'main', 'sub_user_agent', ua);
				cursor.commit('wrtmimi');
				system(['/usr/libexec/wrtmimi/cron-task.sh', 'sync']);

				return {
					ok: true,
					sub_settings: {
						auto_update: autoUpdate == '1',
						cron: cron,
						user_agent: ua
					}
				};
			}
		},

		get_logs: {
			args: { type: '' },
			call: function(req) {
				let t = req.args.type || 'service';
				if (t == 'tasks') {
					let txt = fs.readfile(TASK_LOG) || '';
					let lines = split(txt, '\n');
					if (length(lines) > 300) {
						lines = slice(lines, length(lines) - 300);
					}
					return { ok: true, content: join('\n', lines) };
				}
				return { ok: true, content: readCoreLog() };
			}
		},

		clear_logs: {
			args: { type: '' },
			call: function(req) {
				let t = req.args.type || 'tasks';
				if (t == 'tasks') {
					fs.writefile(TASK_LOG, '');
					return { ok: true };
				}
				// mihomo keeps the file open in append mode, so truncating in
				// place is safe: the next line lands at the new end.
				fs.writefile(CORE_LOG, '');
				return { ok: true };
			}
		},

		/* ---------- plugin self-update (GitHub Releases) ---------- */

		check_plugin_update: {
			args: { force: '' },
			call: function(req) {
				let force = (req.args.force == '1' || req.args.force === true);
				if (!pluginTaskRunning()) {
					if (!force) {
						let cached = readJsonFile(PLUGIN_CHECK_FILE);
						if (cached && cached.ok) {
							cached.pending = false;
							return cached;
						}
					}
					startPluginTask('check', '');
				}
				return { ok: true, pending: true };
			}
		},

		get_plugin_check: {
			call: function() {
				let res = readJsonFile(PLUGIN_CHECK_FILE) || { ok: true, pending: false };
				let state = readJsonFile(PLUGIN_TASK_STATE) || {};
				res.pending = pluginTaskRunning() || state.status == 'running';
				res.installed = pluginInstalledVersion();
				return res;
			}
		},

		get_plugin_task: {
			call: function() {
				let state = readJsonFile(PLUGIN_TASK_STATE) || { status: 'idle', message: '' };
				/* Only treat a running state as stale once the worker has
				 * clearly died; during startup the lock file may not exist
				 * yet even though the task state was just published. */
				if (state.status == 'running' && !pluginTaskRunning() && int(time()) - int(state.started_at || 0) > 60) {
					state.status = 'idle';
					state.message = '';
				}
				state.installed = pluginInstalledVersion();
				return state;
			}
		},

		install_plugin: {
			args: { tag: '' },
			call: function(req) {
				let tag = req.args.tag || '';
				if (tag != '' && !match(tag, /^[a-zA-Z0-9._-]+$/)) {
					return { ok: false, error: 'Invalid tag format' };
				}
				if (pluginTaskRunning()) {
					return { ok: false, error: 'Plugin task is already running' };
				}
				startPluginTask('install', tag);
				return { ok: true, started: true };
			}
		},

		get_about: {
			call: function() {
				/* The package version is whatever the package manager installed:
				 * apk keeps it in /lib/apk/db/installed (P:/V: pairs), opkg in
				 * /usr/lib/opkg/status (Package:/Version: pairs). Read the file
				 * directly instead of shelling out so a busy package manager
				 * cannot block this RPC. */
				let version = '';
				let db = fs.readfile('/lib/apk/db/installed') || fs.readfile('/usr/lib/opkg/status') || '';
				let pkg = '', ver = '';
				let lines = split(db, '\n');
				for (let i = 0; i < length(lines); i++) {
					let line = lines[i];
					if (substr(line, 0, 2) == 'P:') {
						pkg = trim(substr(line, 2));
						ver = '';
					} else if (substr(line, 0, 2) == 'V:') {
						ver = trim(substr(line, 2));
					} else if (line == '' && (pkg == 'luci-app-wrtmimi' || pkg == 'luci-i18n-wrtmimi-zh-cn')) {
						if (pkg == 'luci-app-wrtmimi' && ver != '') { version = ver; break; }
					}
				}
				/* Builds that are not installed through a package manager still
				 * carry the build timestamp in this file. */
				if (version == '') {
					let v = fs.readfile('/usr/libexec/wrtmimi/version');
					if (v) version = trim(v);
				}

				let rel = fs.readfile('/etc/openwrt_release') || '';
				let desc = '';
				let relLines = split(rel, '\n');
				for (let i = 0; i < length(relLines); i++) {
					if (substr(relLines[i], 0, 20) == "DISTRIB_DESCRIPTION=") {
						desc = trim(replace(substr(relLines[i], 20), /^['"]|['"]$/g, ''));
						break;
					}
				}

				return {
					ok: true,
					version: version,
					project_url: 'https://github.com/OpenSourceVision/luci-app-wrtmimi',
					system: desc
				};
			}
		}
	}
};
