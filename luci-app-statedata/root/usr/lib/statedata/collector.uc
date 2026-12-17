#!/usr/bin/ucode
// SPDX-License-Identifier: MIT
'use strict';

import { readfile, writefile, rename, unlink, mkdir, chmod, stat, popen, lsdir } from 'fs';
import { cursor } from 'uci';
import { init, interval, signal, run, end } from 'uloop';

const VERSION = '0.0.2';
const LIVE_DIR = '/tmp/statedata';
const LIVE_FILE = LIVE_DIR + '/live.json';
const DB_DIR = '/etc/statedata';
const DB_FILE = DB_DIR + '/statedata.db';
const DB_LOCK = '/tmp/statedata-db.lock';
const SQLITE = '/usr/bin/sqlite3';
const FLOCK = '/usr/bin/flock';
const LIVE_PROC_MAX = 1024;
const STARTED_AT = time();

let uci = cursor();
let cfg = {};
let prev_cpu = null;
let prev_proc_cpu = null;
let prev_proc = {};
let last_procs = { list: [], live: [], truncated: false, count: 0 };
let last_disks = [];
let prev_diskstat = null;
let last_disk_io = { read_bps: 0, write_bps: 0 };
let sys_buf = [];
let disk_buf = [];
let proc_buf = [];
let last_system = 0;
let last_proc = 0;
let last_cleanup = 0;
let last_sample_ts = 0;
let last_error = '';
let realtime_timer = null;
let flush_timer = null;

function cfg_int(name, def, min, max) {
	let raw = uci.get('statedata', 'main', name);
	let value;

	if (raw == null)
		return def;

	value = int(raw);
	if (type(value) != 'int' && type(value) != 'double')
		return def;

	if (value < min || value > max)
		return def;

	return value;
}

function load_cfg() {
	let enabled = uci.get('statedata', 'main', 'enabled');
	let mounts = uci.get('statedata', 'main', 'mounts');

	cfg = {
		enabled: enabled == null || enabled == '1',
		realtime_interval: cfg_int('realtime_interval', 2, 1, 10),
		system_interval: cfg_int('system_interval', 10, 10, 300),
		process_interval: cfg_int('process_interval', 10, 10, 600),
		flush_interval: cfg_int('flush_interval', 60, 30, 600),
		retention_days: cfg_int('retention_days', 30, 1, 365),
		max_db_mb: cfg_int('max_db_mb', 200, 5, 2048),
		top_cpu: cfg_int('top_cpu', 10, 3, 50),
		top_mem: cfg_int('top_mem', 10, 3, 50),
		mounts: []
	};

	if (type(mounts) == 'array')
		cfg.mounts = mounts;
	else if (type(mounts) == 'string')
		cfg.mounts = split(mounts, /[ \t]+/);

	let clean = [];
	for (let i = 0; i < length(cfg.mounts); i++)
		if (cfg.mounts[i] != null && length(cfg.mounts[i]) > 0)
			push(clean, cfg.mounts[i]);
	cfg.mounts = clean;

	if (length(cfg.mounts) == 0)
		push(cfg.mounts, '/');
}

function num(value) {
	if (value == null || type(value) != 'int' && type(value) != 'double')
		return 0;
	if (value != value)
		return 0;
	return value;
}

function round1(value) {
	let v = num(value);
	if (v < 0)
		v = 0;
	return int(v * 10 + 0.5) / 10.0;
}

function round2(value) {
	let v = num(value);
	if (v < 0)
		v = 0;
	return int(v * 100 + 0.5) / 100.0;
}

function clamp(value, lo, hi) {
	let v = num(value);
	if (v < lo)
		return lo;
	if (v > hi)
		return hi;
	return v;
}

function sql_quote(value) {
	let s = value == null ? '' : '' + value;

	s = join(' ', split(s, chr(0)));
	return "'" + replace(s, "'", "''") + "'";
}

function shellquote(value) {
	return "'" + replace('' + value, "'", "'\\''") + "'";
}

function db_exec(sql) {
	let proc = popen(FLOCK + ' -x ' + shellquote(DB_LOCK) + ' ' + SQLITE + ' -bail ' + shellquote(DB_FILE) + ' >/dev/null 2>&1', 'w');
	let rc;

	if (!proc)
		return false;

	proc.write(sql);
	rc = proc.close();

	return rc == 0;
}

function db_size() {
	let total = 0;
	let names = [ DB_FILE, DB_FILE + '-wal', DB_FILE + '-shm' ];

	for (let i = 0; i < length(names); i++) {
		let st = stat(names[i]);
		if (st != null && st.size != null)
			total += st.size;
	}

	return total;
}

function init_db() {
	mkdir(DB_DIR, 0755);
	mkdir(LIVE_DIR, 0755);

	db_exec(
		'PRAGMA page_size=4096;\n' +
		'PRAGMA auto_vacuum=INCREMENTAL;\n' +
		'PRAGMA journal_mode=WAL;\n' +
		'PRAGMA synchronous=NORMAL;\n' +
		'PRAGMA busy_timeout=5000;\n' +
		'PRAGMA journal_size_limit=8388608;\n' +
		'CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);\n' +
		'CREATE TABLE IF NOT EXISTS samples (' +
			'ts INTEGER PRIMARY KEY, cpu_usage REAL NOT NULL, cpu_user REAL NOT NULL, ' +
			'cpu_system REAL NOT NULL, cpu_iowait REAL NOT NULL, cpu_idle REAL NOT NULL, ' +
			'load1 REAL, load5 REAL, load15 REAL, mem_total INTEGER NOT NULL, ' +
			'mem_available INTEGER NOT NULL, mem_used INTEGER NOT NULL, mem_free INTEGER, ' +
			'mem_buffers INTEGER, mem_cached INTEGER, swap_total INTEGER, swap_used INTEGER, ' +
			'proc_count INTEGER);\n' +
		'CREATE TABLE IF NOT EXISTS disk_samples (' +
			'ts INTEGER NOT NULL, mount TEXT NOT NULL, total_kb INTEGER NOT NULL, ' +
			'used_kb INTEGER NOT NULL, free_kb INTEGER NOT NULL, used_pct REAL NOT NULL, ' +
			'PRIMARY KEY (ts, mount)) WITHOUT ROWID;\n' +
		'CREATE TABLE IF NOT EXISTS proc_samples (' +
			'ts INTEGER NOT NULL, pid INTEGER NOT NULL, starttime INTEGER NOT NULL, ' +
			'name TEXT NOT NULL, cmd TEXT, cpu_pct REAL, rss_kb INTEGER, mem_pct REAL, ' +
			'rank_cpu INTEGER, rank_mem INTEGER, PRIMARY KEY (ts, pid, starttime)) WITHOUT ROWID;\n' +
		'CREATE INDEX IF NOT EXISTS idx_disk_mount_ts ON disk_samples (mount, ts);\n' +
		'CREATE INDEX IF NOT EXISTS idx_proc_ts_name ON proc_samples (ts, name);\n' +
		'CREATE INDEX IF NOT EXISTS idx_proc_ts_cpu ON proc_samples (ts, rank_cpu);\n' +
		'INSERT OR IGNORE INTO meta(key, value) VALUES (\'schema_version\', \'1\');\n' +
		'INSERT OR IGNORE INTO meta(key, value) VALUES (\'created_at\', ' + time() + ');\n' +
		'INSERT OR IGNORE INTO meta(key, value) VALUES (\'collector_version\', ' + sql_quote(VERSION) + ');\n'
	);
}

function read_cpu() {
	let raw = readfile('/proc/stat');
	let total = 0, idle = 0, user = 0, system = 0, iowait = 0;
	let cores = 0, valid = false, delta = 0;
	let usage = 0, user_pct = 0, system_pct = 0, iowait_pct = 0, idle_pct = 0;

	if (raw == null)
		return null;

	let lines = split(raw, '\n');

	for (let i = 0; i < length(lines); i++) {
		let line = lines[i];

		if (match(line, /^cpu[0-9]+\s/))
			cores++;

		if (!match(line, /^cpu\s/))
			continue;

		let m = match(line, /^cpu\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)/);
		if (m == null)
			continue;

		let u = int(m[1]), n = int(m[2]), s = int(m[3]), id = int(m[4]);
		let io = int(m[5]), irq = int(m[6]), sirq = int(m[7]), steal = int(m[8]);

		user = u + n;
		system = s + irq + sirq;
		iowait = io;
		idle = id + io;
		total = u + n + s + id + io + irq + sirq + steal;
	}

	if (cores < 1)
		cores = 1;

	if (prev_cpu != null && prev_cpu.cores == cores) {
		let dt = total - prev_cpu.total;
		let di = idle - prev_cpu.idle;
		let du = user - prev_cpu.user;
		let ds = system - prev_cpu.system;
		let dio = iowait - prev_cpu.iowait;

		if (dt > 0 && dt < 1000000 && di >= 0 && du >= 0 && ds >= 0 && dio >= 0) {
			delta = dt;
			usage = clamp(100.0 * (dt - di) / dt, 0, 100);
			user_pct = clamp(100.0 * du / dt, 0, 100);
			system_pct = clamp(100.0 * ds / dt, 0, 100);
			iowait_pct = clamp(100.0 * dio / dt, 0, 100);
			idle_pct = clamp(100.0 * di / dt, 0, 100);
			valid = true;
		}
	}

	prev_cpu = { total: total, idle: idle, user: user, system: system, iowait: iowait, cores: cores };

	return {
		usage: round1(usage),
		user: round1(user_pct),
		system: round1(system_pct),
		iowait: round1(iowait_pct),
		idle: round1(idle_pct),
		cores: cores,
		total: total,
		delta: delta,
		valid: valid
	};
}

function read_mem() {
	let raw = readfile('/proc/meminfo');
	let vals = {};
	let total, available, free, buffers, cached, swap_total, swap_free;

	if (raw == null)
		return null;

	let lines = split(raw, '\n');
	for (let i = 0; i < length(lines); i++) {
		let m = match(lines[i], /^([A-Za-z_]+):\s+(\d+)\s*kB/);
		if (m != null)
			vals[m[1]] = int(m[2]);
	}

	total = num(vals.MemTotal);
	free = num(vals.MemFree);
	buffers = num(vals.Buffers);
	cached = num(vals.Cached);
	swap_total = num(vals.SwapTotal);
	swap_free = num(vals.SwapFree);

	if (vals.MemAvailable != null)
		available = num(vals.MemAvailable);
	else
		available = free + buffers + cached;

	if (available > total)
		available = total;

	return {
		total: total,
		available: available,
		used: total > available ? total - available : 0,
		free: free,
		buffers: buffers,
		cached: cached,
		swap_total: swap_total,
		swap_used: swap_total > swap_free ? swap_total - swap_free : 0
	};
}

function read_load() {
	let raw = readfile('/proc/loadavg');
	let parts;

	if (raw == null)
		return { load1: 0, load5: 0, load15: 0 };

	parts = split(trim(raw), /[ \t]+/);

	return {
		load1: parts[0] != null ? +parts[0] : 0,
		load5: parts[1] != null ? +parts[1] : 0,
		load15: parts[2] != null ? +parts[2] : 0
	};
}

function mount_wanted(mount) {
	for (let i = 0; i < length(cfg.mounts); i++)
		if (cfg.mounts[i] == mount)
			return true;
	return false;
}

function read_disks() {
	let proc = popen('/bin/df -kP 2>/dev/null');
	let out, lines, rows = [];

	if (!proc)
		return rows;

	out = proc.read('all');
	proc.close();

	if (out == null)
		return rows;

	lines = split(out, '\n');
	for (let i = 1; i < length(lines); i++) {
		let m = match(lines[i], /^(\S+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)%\s+(.+)$/);
		if (m == null)
			continue;

		let mount = trim(m[6]);
		if (!mount_wanted(mount))
			continue;

		let total = int(m[2]), used = int(m[3]), free = int(m[4]);
		let pct = total > 0 ? round1(100.0 * used / total) : 0;

		push(rows, {
			mount: mount,
			total_kb: total,
			used_kb: used,
			free_kb: free,
			used_pct: pct
		});
	}

	return rows;
}

function read_disk_io() {
	let raw = readfile('/proc/diskstats');
	let names = null;
	let wanted = {};
	let read_sectors = 0;
	let write_sectors = 0;
	let now = time();

	if (raw != null) {
		try {
			names = lsdir('/sys/block');
		}
		catch (e) {
			names = null;
		}

		if (names != null) {
			for (let i = 0; i < length(names); i++) {
				let name = names[i];
				let slaves = null;

				if (match(name, /^(loop|ram|zram)/))
					continue;

				try {
					slaves = lsdir('/sys/block/' + name + '/slaves');
				}
				catch (e) {
					slaves = null;
				}

				if (slaves != null && length(slaves) > 0)
					continue;

				wanted[name] = true;
			}

			let lines = split(raw, '\n');
			for (let i = 0; i < length(lines); i++) {
				let m = match(lines[i], /^\s*\d+\s+\d+\s+(\S+)\s+\d+\s+\d+\s+(\d+)\s+\d+\s+\d+\s+\d+\s+(\d+)\s+/);

				if (m == null || wanted[m[1]] != true)
					continue;

				read_sectors += int(m[2]);
				write_sectors += int(m[3]);
			}
		}
	}

	if (prev_diskstat != null && now > prev_diskstat.ts) {
		let dt = now - prev_diskstat.ts;
		let dr = read_sectors - prev_diskstat.read;
		let dw = write_sectors - prev_diskstat.write;

		if (dr > 0)
			last_disk_io.read_bps = round1(dr * 512.0 / dt);
		else
			last_disk_io.read_bps = 0;
		if (dw > 0)
			last_disk_io.write_bps = round1(dw * 512.0 / dt);
		else
			last_disk_io.write_bps = 0;
	}

	prev_diskstat = { ts: now, read: read_sectors, write: write_sectors };

	return last_disk_io;
}

function read_processes(cpu, mem) {
	let names, list = [], next = {};
	let proc_delta = 0;

	if (prev_proc_cpu != null && cpu != null && cpu.total != null &&
	    prev_proc_cpu.total != null && prev_proc_cpu.cores == cpu.cores) {
		let dt = cpu.total - prev_proc_cpu.total;
		if (dt > 0)
			proc_delta = dt;
	}

	try {
		names = lsdir('/proc');
	}
	catch (e) {
		return { list: [], live: [], truncated: false, count: 0 };
	}

	if (names == null)
		return { list: [], live: [], truncated: false, count: 0 };

	for (let i = 0; i < length(names); i++) {
		let name = names[i];

		if (!match(name, /^[0-9]+$/))
			continue;

		let pid = int(name);
		let base = '/proc/' + name;
		let raw = readfile(base + '/stat');
		let m, rest;

		if (raw == null)
			continue;

		m = match(raw, /^(\d+)\s+\((.*)\)\s+(\S+)\s+(.*)$/);
		if (m == null)
			continue;

		rest = match(m[4], /^(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)/);
		if (rest == null)
			continue;

		let starttime = int(rest[19]);
		let ticks = int(rest[11]) + int(rest[12]);
		let key = pid + ':' + starttime;
		let prev = prev_proc[key];
		let cpu_pct = 0;

		if (prev != null && proc_delta > 0) {
			let d = ticks - prev;
			if (d > 0)
				cpu_pct = clamp(100.0 * d * cpu.cores / proc_delta, 0, 100 * cpu.cores);
		}

		let comm = readfile(base + '/comm');
		let pname = comm != null ? trim(comm) : m[2];
		let rawcmd = readfile(base + '/cmdline');
		let cmd = '';

		if (rawcmd != null)
			cmd = trim(join(' ', split(rawcmd, chr(0))));

		if (cmd == '')
			cmd = '[' + pname + ']';

		if (length(cmd) > 128)
			cmd = substr(cmd, 0, 128);

		let statm = readfile(base + '/statm');
		let sm = statm != null ? match(statm, /^(\d+)\s+(\d+)/) : null;
		let rss_kb = sm != null ? int(sm[2]) * 4 : 0;
		let mem_pct = mem != null && mem.total > 0 ? round2(100.0 * rss_kb / mem.total) : 0;

		next[key] = ticks;
		push(list, {
			pid: pid,
			starttime: starttime,
			name: pname,
			cmd: cmd,
			state: m[3],
			cpu_pct: round1(cpu_pct),
			rss_kb: rss_kb,
			mem_pct: mem_pct,
			rank_cpu: 0,
			rank_mem: 0,
			key: key
		});
	}

	prev_proc = next;
	prev_proc_cpu = cpu != null && cpu.total != null ? { total: cpu.total, cores: cpu.cores } : null;

	let by_cpu = slice(list);
	let by_mem = slice(list);

	sort(by_cpu, function(a, b) { return b.cpu_pct - a.cpu_pct; });
	sort(by_mem, function(a, b) { return b.rss_kb - a.rss_kb; });

	for (let i = 0; i < length(by_cpu); i++)
		by_cpu[i].rank_cpu = i + 1;
	for (let i = 0; i < length(by_mem); i++)
		by_mem[i].rank_mem = i + 1;

	let picked = {}, out = [];

	if (length(by_cpu) <= LIVE_PROC_MAX) {
		out = slice(by_cpu);
	}
	else {
		for (let i = 0; i < length(by_cpu) && i < LIVE_PROC_MAX / 2; i++) {
			let p = by_cpu[i];
			if (!picked[p.key]) {
				picked[p.key] = true;
				push(out, p);
			}
		}
		for (let i = 0; i < length(by_mem) && i < LIVE_PROC_MAX / 2; i++) {
			let p = by_mem[i];
			if (!picked[p.key]) {
				picked[p.key] = true;
				push(out, p);
			}
		}
	}

	return { list: list, live: out, truncated: length(list) > length(out), count: length(list) };
}

function add_system(ts, cpu, mem, load, proc_count) {
	push(sys_buf, {
		ts: ts, cpu: cpu, mem: mem, load: load, proc_count: proc_count
	});
}

function add_disks(ts, disks) {
	for (let i = 0; i < length(disks); i++) {
		let d = disks[i];
		push(disk_buf, {
			ts: ts, mount: d.mount, total: d.total_kb, used: d.used_kb,
			free: d.free_kb, pct: d.used_pct
		});
	}
}

function add_processes(ts, procs) {
	let list = procs.list;

	for (let i = 0; i < length(list); i++) {
		let p = list[i];
		if (p.rank_cpu > cfg.top_cpu && p.rank_mem > cfg.top_mem)
			continue;

		push(proc_buf, {
			ts: ts, pid: p.pid, starttime: p.starttime, name: p.name, cmd: p.cmd,
			cpu: p.cpu_pct, rss: p.rss_kb, mem: p.mem_pct,
			rank_cpu: p.rank_cpu, rank_mem: p.rank_mem
		});
	}
}

function self_pid() {
	let raw = readfile('/proc/self/stat');
	let m;

	if (raw == null)
		return null;

	m = match(raw, /^([0-9]+)/);
	return m != null ? int(m[1]) : null;
}

function write_live(ts, cpu, mem, load, disks, procs, disk_io) {
	let tmp = LIVE_FILE + '.tmp.' + ts;
	let obj = {
		ts: ts,
		source: 'statedata-collector',
		version: VERSION,
		pid: self_pid(),
		uptime: time() - STARTED_AT,
		status: last_error == '' ? 'ok' : 'error',
		error: last_error == '' ? null : last_error,
		cpu: {
			usage: cpu != null ? cpu.usage : 0,
			user: cpu != null ? cpu.user : 0,
			system: cpu != null ? cpu.system : 0,
			iowait: cpu != null ? cpu.iowait : 0,
			idle: cpu != null ? cpu.idle : 0,
			cores: cpu != null ? cpu.cores : 1,
			load1: load.load1,
			load5: load.load5,
			load15: load.load15
		},
		memory: mem != null ? mem : {},
		disk_io: disk_io != null ? disk_io : { read_bps: 0, write_bps: 0 },
		disks: disks,
		processes: procs.live,
		proc_count: procs.count,
		truncated: procs.truncated
	};

	if (!writefile(tmp, sprintf('%J', obj) + '\n')) {
		last_error = 'live_write_failed';
		return false;
	}

	chmod(tmp, 0644);

	if (!rename(tmp, LIVE_FILE)) {
		unlink(tmp);
		last_error = 'live_rename_failed';
		return false;
	}

	return true;
}

function cleanup(now) {
	let cutoff = now - cfg.retention_days * 86400;

	let ok = db_exec(
		'PRAGMA busy_timeout=5000;\nBEGIN IMMEDIATE;\n' +
		'DELETE FROM samples WHERE ts < ' + cutoff + ';\n' +
		'DELETE FROM disk_samples WHERE ts < ' + cutoff + ';\n' +
		'DELETE FROM proc_samples WHERE ts < ' + cutoff + ';\n' +
		'COMMIT;\nPRAGMA incremental_vacuum(64);\n'
	);
	if (!ok) {
		last_error = 'cleanup_failed';
		return;
	}

	let limit = cfg.max_db_mb * 1024 * 1024;
	let target = int(limit * 0.9);
	let rounds = 0;

	while (db_size() > target && rounds < 50) {
		let ok = db_exec(
			'PRAGMA busy_timeout=5000;\nBEGIN IMMEDIATE;\n' +
			'DELETE FROM samples WHERE ts < (SELECT ts FROM samples ORDER BY ts LIMIT 1 OFFSET (SELECT MAX(1,COUNT(*)/10) FROM samples));\n' +
			'DELETE FROM disk_samples WHERE ts < (SELECT ts FROM disk_samples ORDER BY ts LIMIT 1 OFFSET (SELECT MAX(1,COUNT(*)/10) FROM disk_samples));\n' +
			'DELETE FROM proc_samples WHERE ts < (SELECT ts FROM proc_samples ORDER BY ts LIMIT 1 OFFSET (SELECT MAX(1,COUNT(*)/10) FROM proc_samples));\n' +
			'COMMIT;\nPRAGMA wal_checkpoint(TRUNCATE);\nPRAGMA incremental_vacuum;\n'
		);

		if (!ok)
			break;

		rounds++;
	}
}

function flush() {
	if (length(sys_buf) == 0 && length(disk_buf) == 0 && length(proc_buf) == 0)
		return true;

	let sql = 'PRAGMA busy_timeout=5000;\nBEGIN IMMEDIATE;\n';
	let max_ts = last_sample_ts;

	for (let i = 0; i < length(sys_buf); i++) {
		let s = sys_buf[i];
		if (s.ts > max_ts)
			max_ts = s.ts;
		sql += 'INSERT OR REPLACE INTO samples (ts,cpu_usage,cpu_user,cpu_system,cpu_iowait,cpu_idle,' +
			'load1,load5,load15,mem_total,mem_available,mem_used,mem_free,mem_buffers,mem_cached,' +
			'swap_total,swap_used,proc_count) VALUES (' +
			s.ts + ',' + num(s.cpu.usage) + ',' + num(s.cpu.user) + ',' + num(s.cpu.system) + ',' +
			num(s.cpu.iowait) + ',' + num(s.cpu.idle) + ',' + num(s.load.load1) + ',' +
			num(s.load.load5) + ',' + num(s.load.load15) + ',' + num(s.mem.total) + ',' +
			num(s.mem.available) + ',' + num(s.mem.used) + ',' + num(s.mem.free) + ',' +
			num(s.mem.buffers) + ',' + num(s.mem.cached) + ',' + num(s.mem.swap_total) + ',' +
			num(s.mem.swap_used) + ',' + num(s.proc_count) + ');\n';
	}

	for (let i = 0; i < length(disk_buf); i++) {
		let d = disk_buf[i];
		if (d.ts > max_ts)
			max_ts = d.ts;
		sql += 'INSERT OR REPLACE INTO disk_samples (ts,mount,total_kb,used_kb,free_kb,used_pct) VALUES (' +
			d.ts + ',' + sql_quote(d.mount) + ',' + num(d.total) + ',' + num(d.used) + ',' +
			num(d.free) + ',' + num(d.pct) + ');\n';
	}

	for (let i = 0; i < length(proc_buf); i++) {
		let p = proc_buf[i];
		if (p.ts > max_ts)
			max_ts = p.ts;
		sql += 'INSERT OR REPLACE INTO proc_samples (ts,pid,starttime,name,cmd,cpu_pct,rss_kb,mem_pct,rank_cpu,rank_mem) VALUES (' +
			p.ts + ',' + p.pid + ',' + p.starttime + ',' + sql_quote(p.name) + ',' +
			sql_quote(p.cmd) + ',' + num(p.cpu) + ',' + num(p.rss) + ',' + num(p.mem) + ',' +
			p.rank_cpu + ',' + p.rank_mem + ');\n';
	}

	sql += 'INSERT OR REPLACE INTO meta(key,value) VALUES (\'last_sample_ts\',' + max_ts + ');\nCOMMIT;\n';

	if (!db_exec(sql)) {
		last_error = 'db_write_failed';
		if (length(sys_buf) > 240)
			sys_buf = [];
		if (length(disk_buf) > 600)
			disk_buf = [];
		if (length(proc_buf) > 2400)
			proc_buf = [];
		return false;
	}

	sys_buf = [];
	disk_buf = [];
	proc_buf = [];
	last_sample_ts = max_ts;
	last_error = '';

	let now = time();
	if (now - last_cleanup >= 3600) {
		last_cleanup = now;
		cleanup(now);
	}

	return true;
}

function tick(baseline) {
	let now = time();
	let cpu = read_cpu();
	let mem = read_mem();
	let load = read_load();
	let disk_io = read_disk_io();
	let procs = last_procs;
	let disks = last_disks;
	let due_system = !baseline && now - last_system >= cfg.system_interval;
	let due_proc = !baseline && now - last_proc >= cfg.process_interval;

	if (baseline || due_proc) {
		procs = read_processes(cpu, mem);
		last_procs = procs;
	}

	if (baseline || due_system) {
		disks = read_disks();
		last_disks = disks;
	}

	write_live(now, cpu, mem, load, disks, procs, disk_io);

	if (baseline) {
		last_system = now;
		last_proc = now;
		return;
	}

	if (due_system && cpu != null && cpu.valid && mem != null) {
		add_system(now, cpu, mem, load, procs.count);
		add_disks(now, disks);
		last_system = now;
	}

	if (due_proc && cpu != null && cpu.valid) {
		add_processes(now, procs);
		last_proc = now;
	}

	if (now - last_cleanup >= 3600) {
		last_cleanup = now;
		cleanup(now);
	}
}

function shutdown() {
	try {
		flush();
	}
	catch (e) {
	}

	end();
}

function main() {
	load_cfg();

	if (!cfg.enabled) {
		print('statedata collector disabled\n');
		return;
	}

	init_db();

	if (!init()) {
		print('statedata: unable to initialize uloop\n');
		exit(1);
	}

	write_live(time(), read_cpu(), read_mem(), read_load(), read_disks(), { list: [], live: [], truncated: false, count: 0 }, read_disk_io());
	tick(true);

	realtime_timer = interval(cfg.realtime_interval * 1000, function() {
		try {
			tick(false);
		}
		catch (e) {
			last_error = 'collect_failed: ' + e;
		}
	});

	flush_timer = interval(cfg.flush_interval * 1000, function() {
		try {
			flush();
		}
		catch (e) {
			last_error = 'flush_failed: ' + e;
		}
	});

	signal('TERM', shutdown);
	signal('INT', shutdown);

	run();
}

main();
