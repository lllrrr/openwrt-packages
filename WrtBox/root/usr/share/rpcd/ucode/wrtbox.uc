'use strict';

let fs = require('fs');
let uci = require('uci');
let ubus = require('ubus').connect();

const PROFILES_DIR = '/etc/wrtbox/profiles';
const ACTIVE_CONF = '/etc/wrtbox/active.json';
/* Shared with core-manager.sh: set when a running service is stopped by a
 * core uninstall, consumed after the next successful install. A plain file,
 * not UCI, because committing UCI fires procd's reload trigger. */
const RESUME_FLAG = '/etc/wrtbox/.resume-after-install';
const CORE_PATH = '/usr/libexec/wrtbox/sing-box';
const CORE_MANAGER = '/usr/libexec/wrtbox/core-manager.sh';
const TASK_STATE = '/tmp/wrtbox_core_task.json';
const TASK_LOCK = '/tmp/wrtbox_core_update.lock';
const TASK_LOG = '/tmp/log/wrtbox-tasks.log';
const CORE_LOG = '/tmp/log/sing-box.log';
const CORE_LOG_MAX = 1048576;
const CHECK_FILE = '/tmp/wrtbox_check.json';
const RELEASE_CACHE = '/tmp/wrtbox_release.json';
const RELEASE_TTL = 600;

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
 * The core writes to /tmp/log/sing-box.log (the activated config is redirected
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
	runCmd('/usr/libexec/wrtbox/rotate-log.sh');
}

function readCoreLog() {
	trimCoreLog();

	let raw = fs.readfile(CORE_LOG) || '';
	let lines = (raw == '') ? [] : split(raw, '\n');
	if (length(lines) > 250) lines = slice(lines, length(lines) - 250);

	let pattern = (length(lines) > 0) ? 'wrtbox' : 'wrtbox|sing-box';
	let svc = trim(runCmd("logread 2>/dev/null | grep -E '" + pattern + "' | tail -n 40").out || '');

	let out = [];
	if (svc != '') push(out, stripAnsi(svc));
	if (length(lines) > 0) push(out, join('\n', lines));
	return join('\n\n', out);
}

/*
 * The overview's runtime-mode row used to be a static reading of the config:
 * it said "eBPF" whenever the profile declared an ebpf inbound, even if the
 * core had failed to attach it. Report what the running core actually logged
 * so the label can show a failed or still-waiting mount. sing-box emits a
 * fresh "inbound/ebpf[..]: eBPF {...}" line on every start, so the last such
 * line belongs to the current process.
 *
 * The caller only reads this while the service is running; with no instance
 * there is nothing attached and the UI keeps the plain config label.
 */
function ebpfAttachState(inst) {
	if (!inst) return null;

	let raw = fs.readfile(CORE_LOG) || '';
	if (raw == '') return null;

	let lines = split(raw, '\n');
	let last = null;
	for (let ln in lines) {
		if (index(ln, 'inbound/ebpf[') >= 0 && index(ln, ' eBPF {') >= 0)
			last = ln;
	}
	if (last == null) return null;

	let start = index(last, ' eBPF {');
	let js = substr(last, start + 6);
	let ev;
	try {
		ev = json(js);
	} catch (e) {
		return null;
	}

	let waitingIf = (type(ev.waiting_interfaces) == 'array') ? length(ev.waiting_interfaces) : 0;
	let waitingPaths = (type(ev.waiting_paths) == 'array') ? length(ev.waiting_paths) : 0;
	let attachments = (type(ev.active_attachments) == 'array') ? length(ev.active_attachments) : 0;
	let state = ev.state || '';

	let result = 'unknown';
	if (state == 'normal' && waitingIf == 0 && waitingPaths == 0 && attachments > 0)
		result = 'active';
	else if (waitingIf > 0 || waitingPaths > 0)
		result = 'waiting';
	else if (state != '' && state != 'normal')
		result = 'failed';

	return {
		state: result,
		event: ev.event || '',
		attachments: attachments,
		waiting: waitingIf + waitingPaths
	};
}

function getMainOpt(cursor, key, def) {
	let v = cursor.get('wrtbox', 'main', key);
	return (v !== null && v !== '') ? v : def;
}

function hasConfigSource(cursor) {
	let activeConf = fs.stat(ACTIVE_CONF);
	if (activeConf && activeConf.size > 0) return true;

	let activeId = getMainOpt(cursor, 'active_profile', '');
	if (!validId(activeId)) return false;

	let profile = fs.stat(sprintf('%s/%s.json', PROFILES_DIR, activeId));
	return !!(profile && profile.size > 0);
}

/*
 * Parse a profile JSON in-process. The previous implementation spawned
 * sub-manager.uc once per profile, so opening the profiles page forked one
 * process (and stalled rpcd) for every subscription.
 */
function inspectJsonFile(path) {
	let raw = fs.readfile(path);
	if (raw == null) return null;

	let cfg;
	try {
		cfg = json(raw);
	} catch (e) {
		return null;
	}
	if (type(cfg) != 'object') return null;

	let modes = [];
	/* Four inbound types can act as a global transparent interception: tun,
	 * ebpf, redirect and tproxy. Report every one present instead of picking
	 * a single one; keep the historical "both" key for tun+ebpf so existing
	 * labels stay stable, and use a fixed order for any other combination. */
	let coreMode = '';
	let intercept = {};
	let interceptOrder = [ 'tun', 'ebpf', 'redirect', 'tproxy' ];
	let clashHost = '';
	let clashPort = null;
	let clashSecret = '';
	let clashUi = '';
	let apiHost = '';
	let apiPort = null;
	let apiSecret = '';
	let apiDashboard = false;
	let apiPath = '';
	/* Inbounds that listen on a port, as structured data: the UI labels them by
	 * what they serve (proxy, DNS) instead of echoing "mixed (:7890)". The
	 * interception inbounds (tun/ebpf/redirect/tproxy) are not listeners of
	 * that kind - they are already reported by the runtime mode - and are
	 * left out. */
	let listeners = [];

	if (type(cfg.inbounds) == 'array') {
		for (let ib in cfg.inbounds) {
			if (type(ib) != 'object') continue;
			let t = ib.type || 'unknown';
			let desc = t;
			if (t == 'tun') {
				let iface = ib.interface_name || 'tun0';
				desc = sprintf('tun (%s)', iface);
				intercept[t] = true;
			} else if (t == 'ebpf') {
				let iface = '';
				if (type(ib.shared) == 'object' && type(ib.shared.interface) == 'array'
					&& length(ib.shared.interface) > 0)
					iface = ib.shared.interface[0];
				if (iface != '') desc = sprintf('ebpf (%s)', iface);
				intercept[t] = true;
			} else if (t == 'redirect' || t == 'tproxy') {
				if (ib.listen_port)
					desc = sprintf('%s (:%d)', t, int(ib.listen_port));
				intercept[t] = true;
			} else if (ib.listen_port) {
				desc = sprintf('%s (:%d)', t, int(ib.listen_port));
				let network = '';
				if (type(ib.network) == 'string') network = trim(ib.network);
				else if (type(ib.network) == 'array') network = join('+', ib.network);
				push(listeners, {
					type: t,
					listen: trim(ib.listen || ''),
					port: int(ib.listen_port),
					network: network
				});
			}
			if (index(modes, desc) < 0) push(modes, desc);
		}
	}

	let modeKeys = [];
	for (let k in interceptOrder)
		if (intercept[k]) push(modeKeys, k);
	if (length(modeKeys) == 2 && modeKeys[0] == 'tun' && modeKeys[1] == 'ebpf')
		coreMode = 'both';
	else
		coreMode = join('+', modeKeys);

	if (type(cfg.services) == 'array') {
		for (let srv in cfg.services) {
			if (type(srv) != 'object') continue;
			if (srv.type == 'api') {
				if (type(srv.listen) == 'string') apiHost = trim(srv.listen);
				apiPort = srv.listen_port ? int(srv.listen_port) : 9191;
				if (type(srv.secret) == 'string') apiSecret = srv.secret;
				if (type(srv.dashboard) == 'object') {
					// sing-box keeps the dashboard disabled unless it is asked
					// for explicitly; a bare "dashboard" object serves nothing.
					apiDashboard = srv.dashboard.enabled === true;
					if (apiDashboard) {
						apiPath = (type(srv.dashboard.path) == 'string' && trim(srv.dashboard.path) != '')
							? trim(srv.dashboard.path) : 'dashboard';
					}
				}
				break;
			}
		}
	}

	if (type(cfg.experimental) == 'object' && type(cfg.experimental.clash_api) == 'object') {
		let ca = cfg.experimental.clash_api;
		if (type(ca.external_controller) == 'string' && ca.external_controller != '') {
			let ec = trim(ca.external_controller);
			ec = replace(ec, /^https?:\/\//, '');
			ec = replace(ec, /\/.*$/, '');
			let m = match(ec, /^(.*):([0-9]+)$/);
			if (m) {
				clashHost = trim(m[1]);
				clashPort = int(m[2]);
			} else if (match(ec, /^[0-9]+$/)) {
				clashPort = int(ec);
			}
		}
		if (type(ca.secret) == 'string') clashSecret = ca.secret;
		if (type(ca.external_ui) == 'string') clashUi = ca.external_ui;
	}

	return {
		modes: modes,
		mode: coreMode,
		listeners: listeners,
		clash_host: clashHost,
		clash_port: clashPort,
		clash_secret: clashSecret,
		clash_ui: clashUi,
		api_host: apiHost,
		api_port: apiPort,
		api_secret: apiSecret,
		api_dashboard: apiDashboard,
		api_path: apiPath
	};
}

/*
 * get_status runs on every poll, so the expensive lookups are memoized on
 * flash-cheap /tmp files. Without this every refresh forked four processes
 * (sing-box, core-manager, ucode, df) and stalled rpcd for other requests.
 */

const ARCH_CACHE = '/tmp/wrtbox_arch.cache';
const COREVER_CACHE = '/tmp/wrtbox_corever.cache';
/* Bumped when the shape of a summary changes: the entry is keyed by the config
 * file only, so an old entry would be served to the new UI without the fields
 * it now reads. */
const SUMMARY_CACHE = '/tmp/wrtbox_summary_v2.cache';

function cachedArch() {
	let raw = fs.readfile(ARCH_CACHE);
	if (raw != null) {
		raw = trim(raw);
		if (raw != '') return raw;
	}
	let res = runCmd('/usr/libexec/wrtbox/core-manager.sh arch 2>/dev/null');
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

	let res = runCmd(shellQuote(CORE_PATH) + ' version 2>/dev/null');
	let m = match(res.out, /sing-box version[ \t]+([^ \t\r\n]+)/);
	let ver = m ? m[1] : '';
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
	let svc = ubus.call('service', 'list', { name: 'wrtbox' });
	let inst = svc && svc.wrtbox && svc.wrtbox.instances && svc.wrtbox.instances.wrtbox;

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
		let pf = sprintf('%s/%s.json', PROFILES_DIR, activeId);
		if (fs.stat(pf)) return cachedSummary(pf, 'active');
	}

	return null;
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

return {
	'luci.wrtbox': {
		get_status: {
			call: function() {
				let cursor = uci.cursor();
				let coreExists = fs.access(CORE_PATH, 'x');
				let coreVersion = coreExists ? cachedCoreVersion() : '';

				let arch = cachedArch();

				let inst = serviceInstance();
				let running = inst != null;

				let activeId = getMainOpt(cursor, 'active_profile', '');
				let activeName = activeId != '' ? (cursor.get('wrtbox', activeId, 'name') || activeId) : '';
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
					/* Runtime-mode label uses the real eBPF mount state when
					 * the active config declares an eBPF inbound. */
						ebpf_attach: (activeSummary && (activeSummary.mode == 'both' || index(activeSummary.mode, 'ebpf') >= 0))
							? ebpfAttachState(inst) : null,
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
				let rc = system(['/etc/init.d/wrtbox', act]);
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

				let cmd = '/usr/libexec/wrtbox/core-manager.sh install ' + shellQuote(tag) + ' >/dev/null 2>&1 &';
				system(['/bin/sh', '-c', cmd]);
				return { ok: true, started: true };
			}
		},

		uninstall_core: {
			call: function() {
				let res = runCmd('/usr/libexec/wrtbox/core-manager.sh uninstall 2>/dev/null');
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
				let rc = system(['/etc/init.d/wrtbox', on == '1' ? 'enable' : 'disable']);
				if (rc != 0) {
					/* Do not commit a value the boot link disagrees with. */
					return { ok: false, error: 'Failed to update the boot link' };
				}
				if (on == '0') {
					system(['/etc/init.d/wrtbox', 'stop']);
					if (fs.stat(RESUME_FLAG)) fs.unlink(RESUME_FLAG);
				}
				cursor.set('wrtbox', 'main', 'autostart', on);
				cursor.commit('wrtbox');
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
				if (mode != '') cursor.set('wrtbox', 'main', 'cdn_mode', mode);
				cursor.set('wrtbox', 'main', 'cdn_custom', custom);
				cursor.commit('wrtbox');
				return { ok: true, cdn_mode: mode, cdn_custom: custom };
			}
		},

		list_profiles: {
			call: function() {
				let cursor = uci.cursor();
				let activeId = getMainOpt(cursor, 'active_profile', '');
				let list = [];
				cursor.foreach('wrtbox', 'profile', (s) => {
					let id = s['.name'];
					let filePath = sprintf('%s/%s.json', PROFILES_DIR, id);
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
						user_agent: getMainOpt(cursor, 'sub_user_agent', 'sing-box')
					}
				};
			}
		},

		get_profile_content: {
			args: { id: '' },
			call: function(req) {
				let id = req.args.id;
				if (!validId(id)) return { ok: false, error: 'Invalid profile ID' };
				let filePath = sprintf('%s/%s.json', PROFILES_DIR, id);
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
						let obj = json(content);
						if (type(obj) != 'object') return { ok: false, error: 'JSON root must be an object' };
					} catch (e) {
						return { ok: false, error: 'Invalid JSON syntax: ' + e };
					}
				} else if (pType == 'local') {
					let existing = fs.stat(sprintf('%s/%s.json', PROFILES_DIR, id));
					if (!existing) return { ok: false, error: 'JSON content cannot be empty for local profile' };
				}

				let cursor = uci.cursor();
				cursor.set('wrtbox', id, 'profile');
				cursor.set('wrtbox', id, 'name', name);
				cursor.set('wrtbox', id, 'type', pType);
				if (pType == 'subscription') {
					cursor.set('wrtbox', id, 'url', url);
				} else {
					cursor.delete('wrtbox', id, 'url');
				}

				if (content != '') {
					system(['mkdir', '-p', PROFILES_DIR]);
					let dest = sprintf('%s/%s.json', PROFILES_DIR, id);
					fs.writefile(dest, content);
					let dr = runCmd('date "+%Y-%m-%d %H:%M:%S"');
					cursor.set('wrtbox', id, 'updated_at', trim(dr.out || ''));
				}
				cursor.commit('wrtbox');

				// If active profile content was updated, re-prepare and reload safely
				let activeId = getMainOpt(cursor, 'active_profile', '');
				let reloaded = false;
				if (content != '' && activeId == id) {
					let prep = runCmd('/usr/libexec/wrtbox/sub-manager.uc prepare ' + shellQuote(id));
					if (prep.rc != 0) {
						let err = prep.out;
						try { err = json(prep.out).error; } catch (e) {}
						return { ok: false, id: id, error: 'Saved, but active validation failed: ' + err };
					}
					let svc = ubus.call('service', 'list', { name: 'wrtbox' });
					if (svc && svc.wrtbox && svc.wrtbox.instances && svc.wrtbox.instances.wrtbox && svc.wrtbox.instances.wrtbox.running) {
						system(['/etc/init.d/wrtbox', 'reload']);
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
				 * service keeps using the already-prepared active.json, while the
				 * UI claims no profile is active. Refuse instead of leaving that
				 * invisible mismatch behind. */
				if (activeId == id) {
					return { ok: false, error: 'Cannot delete the active profile. Activate another profile first.' };
				}
				cursor.delete('wrtbox', id);
				cursor.commit('wrtbox');
				fs.unlink(sprintf('%s/%s.json', PROFILES_DIR, id));
				return { ok: true };
			}
		},

		activate_profile: {
			args: { id: '' },
			call: function(req) {
				let id = req.args.id;
				if (!validId(id)) return { ok: false, error: 'Invalid profile ID' };
				let res = runCmd('/usr/libexec/wrtbox/sub-manager.uc prepare ' + shellQuote(id));
				let parsed;
				try {
					parsed = json(res.out);
				} catch (e) {
					return { ok: false, error: res.out || 'Failed to prepare profile' };
				}
				if (!parsed.ok) return parsed;

				let svc = ubus.call('service', 'list', { name: 'wrtbox' });
				let running = !!(svc && svc.wrtbox && svc.wrtbox.instances && svc.wrtbox.instances.wrtbox && svc.wrtbox.instances.wrtbox.running);

				if (running) {
					system(['/etc/init.d/wrtbox', 'reload']);
					parsed.reloaded = true;
				}
				return parsed;
			}
		},

		update_subscription: {
			args: { id: '' },
			call: function(req) {
				let id = req.args.id;
				if (id == '__all__') {
					let res = runCmd('/usr/libexec/wrtbox/sub-manager.uc fetch_all');
					try { return json(res.out); } catch (e) { return { ok: false, error: res.out || 'Fetch all failed' }; }
				}
				if (!validId(id)) return { ok: false, error: 'Invalid profile ID' };
				let res = runCmd('/usr/libexec/wrtbox/sub-manager.uc fetch ' + shellQuote(id));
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
				let ua = trim(req.args.user_agent || 'sing-box');
				if (cron == '') cron = '0 5 * * *';
				if (!match(cron, /^[0-5]?[0-9] ([01]?[0-9]|2[0-3]) \* \* \*$/)) {
					return { ok: false, error: 'Invalid cron expression (expected "M H * * *")' };
				}
				if (ua == '') ua = 'sing-box';
				ua = replace(ua, /[\r\n\t]/g, '');
				ua = replace(ua, '"', '');
				ua = replace(ua, "'", '');
				ua = replace(ua, '\\', '');

				let cursor = uci.cursor();
				cursor.set('wrtbox', 'main', 'sub_auto_update', autoUpdate);
				cursor.set('wrtbox', 'main', 'sub_update_cron', cron);
				cursor.set('wrtbox', 'main', 'sub_user_agent', ua);
				cursor.commit('wrtbox');
				system(['/usr/libexec/wrtbox/cron-task.sh', 'sync']);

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
				// sing-box keeps the file open in append mode, so truncating in
				// place is safe: the next line lands at the new end.
				fs.writefile(CORE_LOG, '');
				return { ok: true };
			}
		}
	}
};
