#!/usr/bin/env node
// Drive the OxiDNS settings panel against the *real* LuCI client of the target
// release. Only the ubus transport is faked.
//
// scripts/check.sh can only grep for function names and class strings, which
// says nothing about the runtime result: an input may still be type=text, the
// reveal button may end up outside .control-group, or updateProxyInput() may
// silently drop the mask after a save. This script renders the panel, opens the
// credential dialogs and asserts the DOM that the browser actually gets.
//
// Usage:
// LUCI_RES=/path/to/openwrt/feeds/luci/modules/luci-base/htdocs/luci-static/resources \
// node scripts/luci-client-check.mjs
//
// Without jsdom or LUCI_RES the script exits 2 (skipped, not failed), so a
// machine without the harness cannot fake a pass.

import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RES = '/luci-static/resources';
const VIEWS = path.join(HERE, '..', 'htdocs', 'luci-static', 'resources', 'view', 'oxidns');
const ACE_DIR = path.join(HERE, '..', 'htdocs', 'luci-static', 'resources', 'oxidns-ace');

function skip(msg) {
	console.error(`SKIP ${msg}`);
	process.exit(2);
}

let JSDOM, VirtualConsole;
try {
	({ JSDOM, VirtualConsole } = await import('jsdom'));
}
catch (e) {
	skip('jsdom is not installed (npm install --prefix /tmp/luci-check jsdom)');
}

const LUCI_RES = process.env.LUCI_RES;
if (!LUCI_RES || !fs.existsSync(path.join(LUCI_RES, 'luci.js')))
	skip('set LUCI_RES to .../feeds/luci/modules/luci-base/htdocs/luci-static/resources');

// ------------------------------------------------------------- stage a webroot
const WEB = fs.mkdtempSync(path.join(os.tmpdir(), 'luci-oxidns-'));
const resDir = path.join(WEB, RES);
fs.mkdirSync(path.join(resDir, 'view'), { recursive: true });

for (const f of fs.readdirSync(LUCI_RES)) {
	if (f.endsWith('.js'))
		fs.copyFileSync(path.join(LUCI_RES, f), path.join(resDir, f));
	else if (f === 'tools')
		fs.cpSync(path.join(LUCI_RES, f), path.join(resDir, f), { recursive: true });
}
fs.cpSync(VIEWS, path.join(resDir, 'view', 'oxidns'), { recursive: true });
fs.mkdirSync(path.join(resDir, 'view', 'oxidns'), { recursive: true });
if (fs.existsSync(ACE_DIR))
	fs.cpSync(ACE_DIR, path.join(resDir, 'oxidns-ace'), { recursive: true });

// ------------------------------------------------------------- fake ubus
const calls = [];
const settings = {
	ok: true,
	core_repository: 'svenshi/oxidns',
	core_bundle: 'full',
	config_path: '/etc/oxidns/config.yaml',
	working_dir: '/var/lib/oxidns',
	download_proxy_set: true,
	github_token_set: false,
	persist_core: true,
	allow_core_upload: false,
	log_syslog: true
};
const credentials = {
	ok: true,
	configured: true,
	source: 'file',
	auth_file: '/etc/oxidns/auth.json',
	user_masked: 'oxi***',
	fingerprint: 'ab:cd:ef'
};
// Test fixture only: placeholder credential for rendering/validation checks, not a real credential.
const GENERATED = { ok: true, username: 'oxidns_abc12345', password: 'S3cret-Passw0rd!' };

// Recorder bodies are what rpcd returns as the `body` string; PROM is what the
// core's /api/metrics endpoint emits.
const PROM = [
	'# HELP cache_lookup_total Total cache lookups with a cacheable request key.',
	'cache_lookup_total{plugin_tag="cache"} 1000',
	'cache_hit_total{plugin_tag="cache",kind="fresh"} 600',
	'cache_hit_total{plugin_tag="cache",kind="stale"} 300',
	'forward_query_total{plugin_tag="forward"} 4321',
	// Core's real cumulative counter — recorder stats.query_total caps at 10k.
	'query_total{name="main"} 65536',
	'forward_upstream_query_total{plugin_tag="forward",upstream="223.5.5.5"} 3000',
	'forward_upstream_success_total{plugin_tag="forward",upstream="223.5.5.5"} 2990',
	'forward_upstream_latency_count{plugin_tag="forward",upstream="223.5.5.5"} 2990',
	'forward_upstream_latency_sum_ms{plugin_tag="forward",upstream="223.5.5.5"} 29900',
	'server_request_total{plugin_tag="udp_server",protocol="udp"} 4321',
	// Recorder stats below intentionally have no log_blocked/log_security
	// row: the core's own counter must still fill the blocked card.
	'blackhole_block_total{plugin_tag="qs.exec.seq_blocked.1.black_hole"} 2',
	'blackhole_block_total{plugin_tag="qs.exec.seq_security_blocked.1.black_hole"} 3'
].join('\n');
const RECORDER = {
	plugins: { ok: true, query_total: 4321, stats: [
		{ kind: 'log', tag: 'log_cn_geo_req', checked: 4321, matched: 1500, executed: 1500, query_total: 1500, query_share: 0.35 },
		{ kind: 'log', tag: 'log_no_wanted', checked: 4321, matched: 20, executed: 20, query_total: 20, query_share: 0 }
	] },
	latency: { ok: true, sample_size: 4321, avg_ms: 12.5, p50_ms: 9, p95_ms: 40, p99_ms: 80, max_ms: 90, histogram: [], slow_top: [] },
	timeseries: { ok: true, sample_size: 4321, bucket_ms: 1800000, points: [{ bucket_ms: 1760000000000, total: 4321, error_count: 0 }] },
	top_clients: { ok: true, sample_size: 4321, rows: [{ key: '192.168.1.20', count: 4000, share: 0.93 }] },
	qtype: { ok: true, sample_size: 4321, rows: [
		{ key: 'A', count: 3000, share: 0.69 }, { key: 'AAAA', count: 1000, share: 0.23 }
	] },
	rcode: { ok: true, sample_size: 4321, rows: [
		{ key: 'NOERROR', count: 4200, share: 0.97 }, { key: 'NXDOMAIN', count: 121, share: 0.03 }
	] },
	top_qnames: { ok: true, sample_size: 4321, rows: [
		{ key: 'baidu.com.', count: 4000, share: 0.93 }
	] },
	records: { ok: true, next_cursor: '', records: [
		{ id: 1, created_at_ms: 1760000000000, elapsed_ms: 8, client_ip: '192.168.1.20', rcode: 'No Error', answer_count: 1,
		  questions_json: [{ name: 'baidu.com.', qtype: 'A', qclass: 'IN' }],
		  answers_json: [{ name: 'baidu.com.', rr_type: 'A', payload_text: '1.2.3.4' }] }
	] }
};

let THREE_TIER = false;
let FOUR_TIER = false;  // prewarm pool: cache_warm is a slice of Abroad
let PROM_TEXT = PROM;
let RECORDER_FAIL = false;
// The rpcd proxy answers API failures at the TOP level (no `body` field at
// all): { ok:false, code:'api_auth', message:'core API rejected credentials' }.
// LuCI's expect handling would turn that into '' if the view asked for a
// `body` key, hiding the cause behind "empty or unparseable response".
let RECORDER_TOP_FAIL = false;
// when set, stats_summary returns this server-side口径 document so the
// test can assert the browser renders the backend's numbers. When null, the
// mock returns {ok:true} and the frontend must fall back to local parsing.
let SUMMARY_FIXTURE = null;

let WARM_HEALTH_OVERRIDE = null;
let SETTINGS_RESTART_REQUIRED = false;
let HIJACK_GET_FIXTURE = null;
let HIJACK_SAVE_FIXTURE = null;
let HIJACK_SAVE_CALLS = [];
let CRED_GENERATE_CALLS = [];
let CONFIG_SAVE_CALLS = [];

function ubusReply(obj, method, params) {
	switch (`${obj}.${method}`) {
	case 'session.access': return { access: true };
	case 'session.login': return { ubus_rpc_session: 'x', timeout: 300, expires: 9999999999 };
	case 'luci.getFeatures': return {};
	case 'luci.oxidns.settings_read': return settings;
	case 'luci.oxidns.credentials_status': return credentials;
	case 'luci.oxidns.credentials_generate':
		CRED_GENERATE_CALLS.push(params);
		return GENERATED;
	case 'luci.oxidns.credentials_reveal': return GENERATED;
	case 'luci.oxidns.settings_save': return Object.assign({}, settings, {
		download_proxy_set: true, github_token_set: true,
		restart_required: SETTINGS_RESTART_REQUIRED,
		restart_required_fields: SETTINGS_RESTART_REQUIRED ? ['log_syslog'] : []
	});
	case 'luci.oxidns.service_restart': return { ok: true, action: 'restart' };
	case 'luci.oxidns.config_save':
		CONFIG_SAVE_CALLS.push(params);
		return { ok: true, mtime: 'saved-mtime', restart: params && params.reload ? 'reloaded' : 'restarted' };
	case 'luci.oxidns.hijack_get': return HIJACK_GET_FIXTURE || { ok: true,
		enabled: true, port_mode: 'auto', udp_port: 5353, tcp_port: 5353,
		manual_port: null, sections: ['oxidns_hijack_both'], reloaded: null, warn: null,
		listening: { udp: true, tcp: true, state: 'listening' } };
	case 'luci.oxidns.hijack_save':
		HIJACK_SAVE_CALLS.push(params);
		return HIJACK_SAVE_FIXTURE || HIJACK_GET_FIXTURE || { ok: true,
		enabled: true, port_mode: 'auto', udp_port: 5353, tcp_port: 5353,
		manual_port: null, sections: ['oxidns_hijack_both'], reloaded: 1, warn: null,
		listening: { udp: true, tcp: true, state: 'listening' } };
	case 'luci.oxidns.recorder_stats':
		if (RECORDER_TOP_FAIL && params && params.kind === 'plugins')
			return { ok: false, code: 'api_auth', message: 'core API rejected credentials' };
		if (RECORDER_FAIL && params && params.kind === 'plugins')
			return { ok: true, body: JSON.stringify({ ok: false, code: 'invalid_query', message: 'kind must be one of plugins, timeseries, latency, qtype, rcode, top_clients, top_qnames' }) };
		return { ok: true, body: JSON.stringify(RECORDER[params && params.kind] || { ok: false }) };
	case 'luci.oxidns.recorder_records': {
		// Mirror the core's real contract: qname_exact is the exact FQDN to
		// match (SQL `name_lc = ?`), NOT a boolean. The old buggy caller sent
		// qname=<fqdn>&qname_exact=true, which the core reads as name_lc='true'
		// and returns zero rows. Model that so a regression is caught here.
		const exact = params && params.qname_exact;
		if (exact) {
			const q = String(exact).toLowerCase();
			if (q === 'true')  // boolean flag was never a valid exact value
				return { ok: true, body: JSON.stringify({ ok: true, records: [], next_cursor: '' }) };
			const match = RECORDER.records.records.filter(r =>
				(r.questions_json || []).some(qr => String(qr.name || '').toLowerCase() === q));
			return { ok: true, body: JSON.stringify({ ok: true, records: match, next_cursor: '' }) };
		}
		// Page 1 carries a cursor, page 2 ends the walk.
		const first = !params.cursor;
		const records = first ? RECORDER.records.records : RECORDER.records.records.concat([
			Object.assign({}, RECORDER.records.records[0], { id: 2, questions_json: [{ name: 'qq.com.', qtype: 'A', qclass: 'IN' }] })
		]);
		return { ok: true, body: JSON.stringify({ ok: true, next_cursor: first ? '1760000000000:1' : '', records }) };
	}
	case 'luci.oxidns.plugin_api_get': {
		const action = params && params.action;
		if (action === 'cache_entries')
			return { ok: true, body: JSON.stringify({ ok: true, total_entries: 1, next_cursor: '', entries: [
				{ id: 1, domain: 'baidu.com.', record_type: 'A', rcode: 'NOERROR', status: 'positive',
				  answer_count: 1, ttl: 900, remaining_ttl: 600, stale: false, last_access_unix_ms: 1760000000000 }
			] }) };
		if (action === 'top_qnames')
			return { ok: true, body: JSON.stringify(RECORDER.top_qnames) };
		if (action === 'cron_status')
			return { ok: true, body: JSON.stringify({ ok: true, jobs: {
				geo_data_update: { last_status: 'ok', last_run_ms: 1760000000000 }
			} }) };
		if (action === 'downloads')
			return { ok: true, body: JSON.stringify({ ok: true, running: false, downloads: [
				{ index: 0, url: 'https://example/geoip.dat', path: '/usr/share/v2ray/geoip.dat' }
			] }) };
		if (action === 'status')
			return { ok: true, body: JSON.stringify({ ok: true, mode: 'normal' }) };
		if (action === 'rules_get')
			return { ok: true, body: JSON.stringify({ ok: true, rules: ['example.com'], next_cursor: '' }) };
		return { ok: true, body: JSON.stringify({ ok: true }) };
	}
	case 'luci.oxidns.config_read':
		if (FOUR_TIER)
			return { ok: true, content: 'plugins:\n'
				+ '  - tag: cache_cn\n    type: cache\n    args:\n      size: 8192\n'
				+ '  - tag: cache_abroad\n    type: cache\n    args:\n      size: 4096\n'
				+ '  - tag: cache_warm\n    type: cache\n    args:\n      size: 2048\n'
				+ '  - tag: cache_other\n    type: cache\n    args:\n      size: 2048\n' };
		if (THREE_TIER)
			return { ok: true, content: 'plugins:\n'
				+ '  - tag: cache_cn\n    type: cache\n    args:\n      size: 8192\n'
				+ '  - tag: cache_abroad\n    type: cache\n    args:\n      size: 6144\n'
				+ '  - tag: cache_other\n    type: cache\n    args:\n      size: 2048\n' };
		return { ok: true, content: 'plugins:\n'
			+ '  - tag: maintenance_cron\n    type: cron\n'
			+ '  - tag: geo_download\n    type: download\n'
			+ '  - tag: cache_main\n    type: cache\n'
			+ '  - tag: has_wanted_answer\n    type: has_wanted_ans\n'
			+ '  - tag: geosite_cn\n    type: geosite\n'
			+ '  - tag: dynamic_domains\n    type: dynamic_domain_set\n' };
	case 'luci.oxidns.recorder_record_detail': {
		// One query can visit several log stages. The most specific routing
		// tag wins, so the outbound2cn domain must not show up as "abroad".
		const record = Object.assign({}, RECORDER.records.records[0]);
		record.steps = [
			{ kind: 'executor', tag: 'log_abroad_req', outcome: 'entered' },
			{ kind: 'executor', tag: 'log_outbound2cn', outcome: 'entered' }
		];
		return { ok: true, body: JSON.stringify({ ok: true, record }) };
	}
	case 'luci.oxidns.metrics_snapshot': return { ok: true, text: PROM_TEXT };
	case 'luci.oxidns.stats_summary': return SUMMARY_FIXTURE || { ok: true };
	case 'luci.oxidns.logs_core': return { ok: true, body: JSON.stringify({ ok: true, entries: [
		{ timestamp: '2026-01-01T00:00:00Z', message: 'query_summary plugin=log_security title=安全拦截 qname=api.miwifi.com qtype=A' }
	] }) };
	case 'luci.oxidns.logs_recent': return { ok: true, source: 'logread', lines: [] };
	case 'luci.oxidns.core_probe': return { ok: true,
		qname: Array.isArray(params) ? params[0] : params.qname,
		qtype: Array.isArray(params) ? params[1] : params.qtype,
		upstreams: [{ tag: 'tls.quad9', addr: 'dns.quad9.net', protocol: 'dot',
			serial_verdict: 'reachable', pipeline_verdict: 'reachable', rcode: 'NOERROR',
			answer_count: 1, answer_ips: ['9.9.9.9'], latency_ms: 12 }] };
	case 'luci.oxidns.upstream_probe': return { ok: true,
		qname: Array.isArray(params) ? params[0] : params.qname,
		qtype: Array.isArray(params) ? params[1] : params.qtype,
		upstreams: [{ tag: 'tls.quad9', addr: 'dns.quad9.net', status: 'ok',
			rcode: 'NOERROR', answer: '9.9.9.9', ttl: 300, latency_ms: 12 }] };
	case 'luci.oxidns.status': return { ok: true, core: { installed: true, version: '1.7.1' },
		process: { pid: 42, uptime_ms: 3600000, cpu_percent: 1.5, memory_mb: 42.5 } };
	case 'luci.oxidns.prewarm_read': return { ok: true, enabled: true, warm_keeper: true,
		protocol: 'auto', server: '127.0.0.1', port: '5335', interval: '300',
		listener_port: '5335', listener_server: '127.0.0.1', lazy_cache_ttl: '900',
		content: 'github.com\n' };
	case 'luci.oxidns.warm_keeper_status': return WARM_HEALTH_OVERRIDE || { ok: true, enabled: true, running: true,
		health: 'READY', health_local: 1, health_tcp: 1, health_udp: 1, health_upstream: 1,
		health_passes: 2, health_booting: 0,
		active: 3, promoted: 2, heat_candidates: 5, last_warm_ok: 8, last_warm_total: 9,
		last_preflush: 1, last_preflush_planned: 2, last_run: 1760000000,
		last_stage: 'warm', last_reason: '',
		last_expiry_date: '2026-12-17', last_expiry_dropped: 2, last_expiry_ok: 1,
		last_expiry_state: 'COMPLETE',
		promoted_domains: [ 'chatgpt.com', 'cloudflare.com' ],
		top_heat: [ { name: 'chatgpt.com', heat: 6.1 } ] };
	case 'luci.oxidns.prewarm_coverage': return { ok: true,
		total: 5, covered: 3, stale_only: 1, missing: 1, partial: false,
		by_instance: { cache_abroad: 0, cache_cn: 1, cache_other: 1, cache_warm: 2 },
		domains: [
			{ name: 'github.com', instances: 'cache_warm', types: 'A', entries: 1, stale_only: false },
			{ name: 'npmjs.com', instances: 'cache_warm', types: 'A', entries: 1, stale_only: true }
		] };
	default: return { ok: true };
	}
}

function route(url, body) {
	const u = new URL(url, 'http://127.0.0.1');

	if (u.pathname.startsWith(RES)) {
		const rel = u.pathname.slice(RES.length).replace(/^\//, '');
		const file = path.join(resDir, rel);
		return fs.existsSync(file)
			? { status: 200, text: fs.readFileSync(file, 'utf8') }
			: { status: 404, text: '' };
	}

	if (u.pathname.indexOf('/ubus') !== -1) {
		const req = JSON.parse(body);
		const one = r => {
			const p = r.params || [];
			calls.push([p[1], p[2], p[3] || {}]);
			// OXIDNS_UBUS_HELPER=<path> bridges the metrics-related luci.oxidns
			// calls to a real rpcd script: `helper <object> <method> <params-json>`
			// prints the reply. Development aid for end-to-end runs against a
			// running core; CI keeps the built-in fakes.
			const bridged = new RegExp(process.env.OXIDNS_UBUS_METHODS || '^(metrics_|recorder_|status$)');
			const reply = (process.env.OXIDNS_UBUS_HELPER && p[1] === 'luci.oxidns' && bridged.test(p[2] || ''))
				? JSON.parse(execFileSync(process.env.OXIDNS_UBUS_HELPER, [p[1], p[2], JSON.stringify(p[3] || {})],
					{ encoding: 'utf8', maxBuffer: 64 << 20 }))
				: ubusReply(p[1], p[2], p[3] || {});
			return { jsonrpc: '2.0', id: r.id, result: [0, reply] };
		};
		return { status: 200, text: JSON.stringify(Array.isArray(req) ? req.map(one) : one(req)) };
	}

	return { status: 404, text: '' };
}

class FakeXHR {
	constructor() {
		this.readyState = 0; this.status = 0; this.statusText = '';
		this.responseText = ''; this.response = null; this.responseType = '';
		this.timeout = 0; this._listeners = {};
	}
	addEventListener(t, fn) { (this._listeners[t] ||= []).push(fn); }
	removeEventListener(t, fn) { this._listeners[t] = (this._listeners[t] || []).filter(f => f !== fn); }
	open(m, url) { this._method = m; this._url = url; this.readyState = 1; }
	setRequestHeader() {}
	getAllResponseHeaders() { return 'content-type: application/json\r\n'; }
	getResponseHeader() { return null; }
	overrideMimeType() {}
	abort() {}
	send(body) {
		let r;
		try { r = route(this._url, body || ''); }
		catch (e) { r = { status: 500, text: String(e) }; }
		setTimeout(() => {
			this.readyState = 4;
			this.status = r.status;
			this.statusText = r.status === 200 ? 'OK' : 'Error';
			this.responseText = r.text;
			this.response = (this.responseType === 'json') ? JSON.parse(r.text || 'null') : r.text;
			const ev = { target: this, type: 'readystatechange' };
			if (typeof this.onreadystatechange === 'function') this.onreadystatechange(ev);
			for (const fn of (this._listeners.readystatechange || [])) fn(ev);
			if (typeof this.onload === 'function') this.onload({ target: this, type: 'load' });
			for (const fn of (this._listeners.load || [])) fn({ target: this, type: 'load' });
		}, 0);
	}
}

// --------------------------------------------------------------- harness
const results = [];
const check = (name, ok, detail) => {
	results.push({ name, ok, detail });
	console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(pred, timeout = 5000) {
	const end = Date.now() + timeout;
	while (Date.now() < end) {
		if (pred()) return true;
		await sleep(50);
	}
	return false;
}

const virtualConsole = new VirtualConsole();
virtualConsole.on('jsdomError', e => {
	if (!/Not implemented/.test(e.message))
		console.error('jsdomError:', e.message);
});

const dom = new JSDOM(`<!DOCTYPE html><html><head>
<script src="${RES}/luci.js?v=test"></script>
</head><body><div id="maincontent"><div id="view"></div></div>
<div id="mainmenu"></div><div id="tabmenu"></div></body></html>`, {
	url: 'http://127.0.0.1/cgi-bin/luci/admin/services/oxidns/settings',
	runScripts: 'dangerously',
	pretendToBeVisual: true,
	virtualConsole,
	beforeParse(window) {
		window.XMLHttpRequest = FakeXHR;
		window.matchMedia = window.matchMedia || (() => ({
			matches: false, addListener() {}, removeListener() {},
			addEventListener() {}, removeEventListener() {}
		}));
		window.confirm = () => true;
	}
});

const { window } = dom;
const { document } = window;

// jsdom does not fetch external <script src> by itself; evaluate the vendored
// Ace scripts from the staged webroot so cmeditor.load() is exercised for real.
const headAppend = document.head.appendChild.bind(document.head);
document.head.appendChild = function(node) {
	const r = headAppend(node);
	if (node && node.tagName === 'SCRIPT' && node.src && node.src.includes(RES + '/oxidns-ace/')) {
		Promise.resolve().then(() => {
			const reply = route(node.src, '');
			if (reply.status === 200) {
				try {
					window.eval(reply.text);
					node.onload?.({ type: 'load', target: node });
				}
				catch (e) { node.onerror?.({ type: 'error', target: node }); }
			}
			else node.onerror?.({ type: 'error', target: node });
		});
	}
	return r;
};
window.eval(fs.readFileSync(path.join(resDir, 'luci.js'), 'utf8'));
window.eval(fs.readFileSync(path.join(resDir, 'cbi.js'), 'utf8'));

const L = new window.LuCI({
	resource: RES, scriptname: '/cgi-bin/luci',
	pathinfo: '/admin/services/oxidns/settings', documentroot: '/www',
	requestpath: 'admin/services/oxidns/settings',
	dispatchpath: 'admin/services/oxidns/settings',
	pollinterval: 5, sessionid: '0123456789abcdef0123456789abcdef', token: 'tok',
	ubuspath: '/ubus/', nodespec: { path: 'admin/services/oxidns/settings', module: 'oxidns', type: 'view' },
	apply_rollback: 90, apply_holdoff: 4, apply_timeout: 5, apply_display: 1.5
});
window.L = L;
if (typeof window.E !== 'function') window.E = (...a) => L.dom.create(...a);
if (typeof window._ !== 'function') window._ = s => s;

for (let i = 0; i < 400 && !L.loaded; i++) await sleep(25);
check('LuCI client booted', L.loaded === true);

const ui = await L.require('ui');
check('ui module available', typeof ui.showModal === 'function');

// L.require() instantiates the class, so the panel arrives as a ready object.
const panel = await L.require('view.oxidns.parts.settings');
check('settings panel module loaded', !!panel && typeof panel.render === 'function',
	panel && typeof panel.render);

// Render the panel the way the view layer does: load() then render(data).
const data = await panel.load();
check('panel load returned settings', !!(data && data.settings && data.credentials),
	JSON.stringify(data && Object.keys(data)));
const node = panel.render(data);
document.getElementById('view').appendChild(node);
await sleep(50);
check('panel rendered', !!document.getElementById('oxidns-setting-download-proxy'));

// ------------------------------------------------------------ prewarm panel
// Phase 2 adds an independent warm-keeper toggle and a read-only status panel
// fed by the warm_keeper_status RPC. Both must render from real load() data.
calls.length = 0;
const pwPanel = await L.require('view.oxidns.parts.prewarm');
const pwData = await pwPanel.load();
check('prewarm: load carries warm status', pwData && pwData.warm_status && pwData.warm_status.health === 'READY',
	JSON.stringify(pwData && pwData.warm_status));
const pwNode = pwPanel.render(pwData);
document.getElementById('view').appendChild(pwNode);
await sleep(50);
check('prewarm: independent warm keeper toggle rendered',
	!!document.getElementById('oxidns-prewarm-warm-keeper'));
check('prewarm: warm keeper toggle reflects saved value',
	document.getElementById('oxidns-prewarm-warm-keeper')?.checked === true);
const pwText = document.getElementById('view').textContent;
check('prewarm: dynamic pool status rendered', /Dynamic warm keeper status/.test(pwText));
check('prewarm: switch and process state rendered', /Enabled \/ Running/.test(pwText), pwText);
check('prewarm: health sub-checks rendered as pass/fail chips',
	/local \u2713[\s\S]*TCP \u2713[\s\S]*UDP \u2713[\s\S]*Upstream \u2713/.test(pwText), pwText);
check('prewarm: passed health chips use green class',
	document.querySelectorAll('#oxidns-warm-status-panel .health-chip-ok').length === 4,
	String(document.querySelectorAll('#oxidns-warm-status-panel .health-chip-ok').length));
{
	const okChip = document.querySelector('#oxidns-warm-status-panel .health-chip-ok');
	const chipCss = okChip ? window.getComputedStyle(okChip) : null;
	const chipColor = chipCss ? chipCss.color : '';
	const chipBorder = chipCss ? chipCss.borderTopColor : '';
	const css = document.getElementById('oxidns-view-styles')?.textContent || '';
	const baseIdx = css.indexOf('.oxidns-ui .health-chip{');
	const okIdx = css.indexOf('.oxidns-ui .health-chip.health-chip-ok{');
	const failIdx = css.indexOf('.oxidns-ui .health-chip.health-chip-fail{');
	check('prewarm: health chip pass/fail rules beat the neutral base rule',
		baseIdx >= 0 && okIdx > baseIdx && failIdx > baseIdx &&
		/var\(--ox-good\)/.test(css.slice(okIdx, okIdx + 160)) &&
		/var\(--ox-alert\)/.test(css.slice(failIdx, failIdx + 160)) &&
		!!chipColor && !/ox-mute/.test(chipColor) && !/ox-line/.test(chipBorder),
		`color=${chipColor} border=${chipBorder} base=${baseIdx} ok=${okIdx} fail=${failIdx}`);
}
check('prewarm: healthy reason explains boot-ready state',
	/All four checks passed; warm pool published and first warm pass started/.test(pwText), pwText);
check('prewarm: last cycle completed normally', /Completed normally/.test(pwText), pwText);
check('prewarm: last cold-domain check rendered', /2026-12-17 \/ 2/.test(pwText), pwText);
check('prewarm: promoted domains shown in status', /chatgpt\.com/.test(pwText));
const pwStatusCalls = calls.filter(c => c[0] === 'luci.oxidns' && c[1] === 'warm_keeper_status');
check('prewarm: warm_keeper_status RPC issued once', pwStatusCalls.length === 1, String(pwStatusCalls.length));
check('prewarm: load carries coverage', pwData && pwData.coverage && pwData.coverage.total === 5,
	JSON.stringify(pwData && pwData.coverage));
check('prewarm: coverage panel renders actual cache state',
	/Prewarm coverage \(actual cache state\)/.test(pwText) &&
	/Fresh in cache[\s\S]*3/.test(pwText) && /cache_warm[\s\S]*2/.test(pwText), pwText);
check('prewarm: CN/local pruning action rendered',
	/Check & remove CN\/local domains/.test(pwText) &&
	/CN \/ local domains are excluded automatically/.test(pwText), pwText);
const pwCovCalls = calls.filter(c => c[0] === 'luci.oxidns' && c[1] === 'prewarm_coverage');
check('prewarm: prewarm_coverage RPC issued once', pwCovCalls.length === 1, String(pwCovCalls.length));
// The old sessionStorage notice path was dead code (nothing ever wrote the
// key) and was removed. In-place reload now passes flash_notice directly into
// render via reloadView(); verify that path still surfaces the notice.
const pwFlashed = await pwPanel.load();
pwFlashed.flash_notice = 'Prewarm settings saved.';
const pwFlashNode = pwPanel.render(pwFlashed);
check('prewarm: no stale sessionStorage notice key is read',
	window.sessionStorage.getItem('oxidns-prewarm-notice') === null);
check('prewarm: flash notice rendered from load result',
	/Prewarm settings saved\./.test(pwFlashNode.textContent), pwFlashNode.textContent);
pwFlashNode.remove();
// Remove only this panel; leave the settings panel DOM for the helpers below.
pwNode.remove();

// A single-flight busy heartbeat is a transient wait, not a completed cycle.
{
	WARM_HEALTH_OVERRIDE = { ok: true, enabled: true, running: true,
		health: 'READY', health_local: 1, health_tcp: 1, health_udp: 1, health_upstream: 1,
		health_passes: 1, health_booting: 0, active: 0, promoted: 0,
		heat_candidates: 0, last_warm_ok: 0, last_warm_total: 0,
		last_preflush: 0, last_preflush_planned: 0, last_run: 1798023866,
		last_stage: 'lock', last_reason: 'busy',
		last_expiry_date: '', last_expiry_dropped: 0,
		promoted_domains: [], top_heat: [] };
	const busyNode = pwPanel.render(await pwPanel.load());
	const busyText = busyNode.textContent;
	check('prewarm: busy heartbeat reads as waiting, not completed',
		/Waiting for another prewarm pass to finish/.test(busyText) &&
		!/Completed normally/.test(busyText), busyText);
	busyNode.remove();
	WARM_HEALTH_OVERRIDE = null;
}

// End-to-end upstream probe failure must be called out explicitly, with only
// the Upstream chip red while local/TCP/UDP stay green.
{
	WARM_HEALTH_OVERRIDE = { ok: true, enabled: true, running: true,
		health: 'DEGRADED', health_local: 1, health_tcp: 1, health_udp: 1, health_upstream: 0,
		health_passes: 0, health_booting: 0, active: 0, promoted: 0,
		heat_candidates: 0, last_warm_ok: 0, last_warm_total: 0,
		last_preflush: 0, last_preflush_planned: 0, last_run: 0,
		last_stage: 'health', last_reason: 'gate_down',
		last_expiry_date: '', last_expiry_dropped: 0,
		promoted_domains: [], top_heat: [] };
	const upNode = pwPanel.render(await pwPanel.load());
	const upText = upNode.textContent;
	check('prewarm: upstream probe failure is explained and only its chip is red',
		/Upstream probe failed; retrying until foreign domains resolve through forward_abroad/.test(upText) &&
		upNode.querySelectorAll('.health-chip-fail').length === 1 &&
		upNode.querySelectorAll('.health-chip-ok').length === 3, upText);
	upNode.remove();
	WARM_HEALTH_OVERRIDE = null;
}

// Boot health polling: render with CHECKING, drive the poll callback until
// READY, and assert polling stops permanently once all four probes pass.
{
	const bootStatus = { ok: true, enabled: true, running: true,
		health: 'CHECKING', health_local: 1, health_tcp: 1, health_udp: 0, health_upstream: 0,
		health_passes: 0, health_booting: 1, active: 0, promoted: 0,
		heat_candidates: 0, last_warm_ok: 0, last_warm_total: 0,
		last_preflush: 0, last_preflush_planned: 0, last_run: 0,
		last_stage: 'health', last_reason: 'gate_down',
		last_expiry_date: '', last_expiry_dropped: 0,
		promoted_domains: [], top_heat: [] };
	WARM_HEALTH_OVERRIDE = bootStatus;
	const realSetInterval = window.setInterval;
	const realClearInterval = window.clearInterval;
	const realSetTimeout = window.setTimeout;
	let pollFn = null, pollId = 0, stopped = 0, deferred = [];
	window.setInterval = (fn) => { pollFn = fn; return ++pollId; };
	window.clearInterval = (id) => { if (id === pollId) { stopped++; pollFn = null; } };
	// Only capture the 8s coverage refresh; pass through all other timers so
	// LuCI's RPC Promise chain settles on the real event loop.
	window.setTimeout = (fn, ms) => {
		if (ms === 8000 || ms === 0) { deferred.push(fn); return 1; }
		return realSetTimeout(fn, ms);
	};
	try {
		const beforePoll = calls.length;
		const bootData = await pwPanel.load();
		const bootNode = pwPanel.render(bootData);
		document.getElementById('view').appendChild(bootNode);
		/* render() defers watch/start until the node is in the DOM. */
		for (const fn of deferred.splice(0)) fn();
		check('prewarm: checking state starts health polling',
			!!pollFn && /Checking/.test(bootNode.textContent), bootNode.textContent);
		check('prewarm: failed health chips use red class',
			bootNode.querySelectorAll('.health-chip-fail').length === 2 &&
			bootNode.querySelectorAll('.health-chip-ok').length === 2,
			String(bootNode.querySelectorAll('.health-chip-fail').length));
		await pollFn();
		await sleep(120);
		check('prewarm: polling continues while health is not ready',
			!!pollFn && stopped === 0, `stopped=${stopped}`);
		WARM_HEALTH_OVERRIDE = Object.assign({}, bootStatus, {
			health: 'READY', health_udp: 1, health_upstream: 1, health_passes: 1, health_booting: 0,
			last_stage: 'warm', last_reason: ''
		});
		await pollFn();
		await sleep(120);
		check('prewarm: READY stops health polling', stopped === 1 && pollFn === null,
			`stopped=${stopped} timer=${!!pollFn}`);
		const panel = document.getElementById('oxidns-warm-status-panel');
		check('prewarm: status panel updated in place to READY',
			!!panel && /Ready/.test(panel.textContent) &&
			/All four checks passed/.test(panel.textContent),
			panel && panel.textContent);
		const pollCalls = calls.slice(beforePoll).filter(c => c[1] === 'warm_keeper_status');
		check('prewarm: warm_keeper_status polled exactly once per tick',
			pollCalls.length === 3, String(pollCalls.length));
		for (const fn of deferred) fn();
		await sleep(20);
		const covCalls = calls.slice(beforePoll).filter(c => c[1] === 'prewarm_coverage');
		check('prewarm: coverage refreshed once after readiness',
			covCalls.length === 2, String(covCalls.length));
		bootNode.remove();
	}
	finally {
		window.setInterval = realSetInterval;
		window.clearInterval = realClearInterval;
		window.setTimeout = realSetTimeout;
		WARM_HEALTH_OVERRIDE = null;
	}
}

// Hidden LuCI panes stay in the DOM, so the 3s health poll and the 8s
// coverage refresh must stop on cbi-tab-inactive / actual detachment.
{
	const checking = { ok: true, enabled: true, running: true,
		health: 'CHECKING', health_local: 1, health_tcp: 1, health_udp: 0, health_upstream: 0,
		health_passes: 0, health_booting: 1, active: 0, promoted: 0,
		heat_candidates: 0, last_warm_ok: 0, last_warm_total: 0,
		last_preflush: 0, last_preflush_planned: 0, last_run: 0,
		last_stage: 'health', last_reason: 'gate_down',
		last_expiry_date: '', last_expiry_dropped: 0,
		promoted_domains: [], top_heat: [] };
	const realSetInterval = window.setInterval;
	const realClearInterval = window.clearInterval;
	const realSetTimeout = window.setTimeout;
	const realClearTimeout = window.clearTimeout;
	let pollFn = null, pollId = 0, pollStopped = 0;
	let covFn = null, covId = 0, covStopped = 0;
	window.setInterval = (fn) => { pollFn = fn; return ++pollId; };
	window.clearInterval = (id) => {
		if (id === pollId) { pollStopped++; pollFn = null; }
		return realClearInterval(id);
	};
	window.setTimeout = (fn, ms) => {
		if (ms === 8000) { covFn = fn; return ++covId; }
		return realSetTimeout(fn, ms);
	};
	window.clearTimeout = (id) => {
		if (id === covId) { covStopped++; covFn = null; }
		return realClearTimeout(id);
	};
	try {
		WARM_HEALTH_OVERRIDE = checking;
		const pane = document.createElement('div');
		pane.setAttribute('data-tab', 'prewarm');
		pane.setAttribute('data-tab-active', 'true');
		document.getElementById('view').appendChild(pane);
		const node = pwPanel.render(await pwPanel.load());
		pane.appendChild(node);
		await sleep(25);
		check('prewarm: active pane starts the 3s health poll', !!pollFn, `timer=${!!pollFn}`);
		pane.dispatchEvent(new window.CustomEvent('cbi-tab-inactive', { bubbles: true }));
		check('prewarm: inactive pane stops the 3s health poll', pollStopped === 1 && !pollFn,
			`stopped=${pollStopped} timer=${!!pollFn}`);
		pane.dispatchEvent(new window.CustomEvent('cbi-tab-active', { bubbles: true }));
		check('prewarm: active pane resumes the 3s health poll', !!pollFn && pollStopped === 1,
			`stopped=${pollStopped} timer=${!!pollFn}`);
		pane.remove();
		await sleep(25);
		check('prewarm: detaching the pane stops health polling', pollStopped === 2 && !pollFn,
			`stopped=${pollStopped} timer=${!!pollFn}`);
		const pane2 = document.createElement('div');
		pane2.setAttribute('data-tab', 'prewarm');
		pane2.setAttribute('data-tab-active', 'true');
		document.getElementById('view').appendChild(pane2);
		pane2.appendChild(pwPanel.render(await pwPanel.load()));
		await sleep(25);
		check('prewarm: fresh render restarts health polling', !!pollFn,
			`timer=${!!pollFn}`);
		WARM_HEALTH_OVERRIDE = Object.assign({}, checking, {
			health: 'READY', health_udp: 1, health_upstream: 1, health_passes: 1, health_booting: 0,
			last_stage: 'warm', last_reason: ''
		});
		await pollFn();
		await sleep(120);
		check('prewarm: READY stops polling and schedules the 8s coverage refresh',
			pollStopped === 3 && !pollFn && !!covFn,
			`stopped=${pollStopped} coverage=${!!covFn}`);
		pane2.dispatchEvent(new window.CustomEvent('cbi-tab-inactive', { bubbles: true }));
		check('prewarm: inactive pane cancels the pending 8s coverage timer',
			covStopped === 1 && !covFn, `coverageStopped=${covStopped}`);
		pane2.remove();
		await sleep(25);
	} finally {
		window.setInterval = realSetInterval;
		window.clearInterval = realClearInterval;
		window.setTimeout = realSetTimeout;
		window.clearTimeout = realClearTimeout;
		WARM_HEALTH_OVERRIDE = null;
	}
}

// ------------------------------------------------------------ helpers
function revealOf(input) {
	const group = input.closest('.control-group');
	return group ? group.children[1] : null;
}
function classesOf(el) { return Array.from(el.classList); }

function assertMaskedRow(label, input, expectedValue) {
	check(`${label}: input is masked`, input.type === 'password', input.type);
	check(`${label}: carries cbi-input-password only`,
		input.classList.contains('cbi-input-password') && !input.classList.contains('cbi-input-text'),
		classesOf(input).join(' '));
	const group = input.closest('.control-group');
	check(`${label}: wrapped in a control-group`, !!group);
	const reveal = revealOf(input);
	check(`${label}: reveal button is the second child of the group`,
		!!reveal && reveal.tagName === 'BUTTON' && group.children[0] === input,
		group && Array.from(group.children).map(n => n.tagName + '.' + n.className).join(' | '));
	check(`${label}: reveal uses the stock button classes`,
		!!reveal && /\bcbi-button\b/.test(reveal.className) && /\bcbi-button-neutral\b/.test(reveal.className),
		reveal && reveal.className);
	check(`${label}: reveal is labelled for assistive tech`,
		!!reveal && reveal.getAttribute('aria-label') === 'Reveal/hide password',
		reveal && reveal.getAttribute('aria-label'));
	if (expectedValue != null)
		check(`${label}: value present`, input.value === expectedValue, input.value);

	if (reveal) {
		reveal.click();
		check(`${label}: reveal unmasks`, input.type === 'text' && reveal.getAttribute('aria-pressed') === 'true',
			`${input.type} / ${reveal.getAttribute('aria-pressed')}`);
		reveal.click();
		check(`${label}: reveal masks again`, input.type === 'password' && reveal.getAttribute('aria-pressed') === 'false',
			`${input.type} / ${reveal.getAttribute('aria-pressed')}`);
	}
}

// ------------------------------------------------- download proxy + token
const proxy = document.getElementById('oxidns-setting-download-proxy');
const token = document.getElementById('oxidns-setting-github-token');
check('download proxy input rendered', !!proxy);
check('GitHub token input rendered', !!token);

if (proxy) {
	assertMaskedRow('download proxy', proxy);
	check('download proxy starts empty (never echoes a stored proxy)', proxy.value === '', proxy.value);
}
if (token) {
	assertMaskedRow('GitHub token', token);
	check('GitHub token starts empty', token.value === '', token.value);
}

// Saving must not unmask the proxy: updateProxyInput() only refreshes the
// placeholder, and a mask that silently drops after a save is a real leak.
if (proxy) {
	const saveBtn = Array.from(document.querySelectorAll('button'))
		.find(b => b.textContent.trim() === 'Save Settings');
	check('save button rendered', !!saveBtn);
	if (saveBtn) {
		saveBtn.click();
		await waitFor(() => calls.some(c => c[1] === 'settings_save'));
		await sleep(300);
		check('save reaches the backend', calls.some(c => c[1] === 'settings_save'),
			calls.map(c => c[1]).join(' | '));
		check('proxy stays masked after a save', proxy.type === 'password', proxy.type);
		check('proxy is cleared after a save', proxy.value === '', proxy.value);
		check('proxy placeholder refreshed after a save',
			/A proxy is currently configured/.test(proxy.placeholder), proxy.placeholder);
	}
}

// UCI-only settings_save must warn when runtime-sensitive values changed and
// offer a one-click service restart rather than claiming the change is live.
{
	const saveBtn = Array.from(document.querySelectorAll('button'))
		.find(b => b.textContent.trim() === 'Save Settings');
	const applyBtn = document.getElementById('oxidns-settings-restart');
	const statusNode = document.getElementById('oxidns-settings-status');
	check('restart-to-apply button rendered', !!applyBtn);
	check('restart action hidden when no runtime field changed',
		!!applyBtn && applyBtn.style.display === 'none', applyBtn && applyBtn.style.display);
	if (saveBtn && applyBtn) {
		const before = calls.filter(c => c[1] === 'settings_save').length;
		SETTINGS_RESTART_REQUIRED = true;
		saveBtn.click();
		await waitFor(() => calls.filter(c => c[1] === 'settings_save').length > before);
		await sleep(300);
		check('settings_save warns that a restart is required',
			/Restart OxiDNS to apply/.test(statusNode.textContent), statusNode.textContent);
		check('restart-to-apply button revealed', applyBtn.style.display !== 'none', applyBtn.style.display);
		const restartBefore = calls.filter(c => c[1] === 'service_restart').length;
		applyBtn.click();
		await waitFor(() => calls.filter(c => c[1] === 'service_restart').length > restartBefore);
		await sleep(300);
		check('restart-to-apply calls service_restart',
			calls.some(c => c[1] === 'service_restart'));
		check('restart action hidden after success', applyBtn.style.display === 'none', applyBtn.style.display);
		check('restart success status shown',
			/new settings are now active/.test(statusNode.textContent), statusNode.textContent);
		SETTINGS_RESTART_REQUIRED = false;
	}
}

// --------------------------------------------------- generated credentials
function buttonByText(label) {
	return Array.from(document.querySelectorAll('#view button'))
		.find(b => b.textContent.trim() === label);
}
function modal() {
	const ms = Array.from(document.querySelectorAll('#modal_overlay .modal'))
		.filter(m => m.textContent.trim());
	return ms.length ? ms[ms.length - 1] : null;
}

/* ui.showModal() reuses one dialog element and replaces its content, and
 * hideModal() only clears the overlay class. So "a modal exists" proves nothing
 * about what is inside it - wait for the title instead. */
async function openDialog(btn, title) {
	ui.hideModal();
	btn.click();
	const ok = await waitFor(() => {
		const m = modal();
		const h4 = m && m.querySelector('h4');
		return !!h4 && h4.textContent.trim() === title;
	});
	return ok ? modal() : null;
}

const genBtn = buttonByText('Generate credentials');
check('generate credentials button rendered', !!genBtn);
if (genBtn) {
	const m = await openDialog(genBtn, 'New credentials');
	check('generate dialog opened with active credentials', !!m);
	const lastGen = CRED_GENERATE_CALLS[CRED_GENERATE_CALLS.length - 1];
	check('generate issues credentials atomically with apply=true',
		!!lastGen && lastGen.apply === true, lastGen && JSON.stringify(lastGen));
	const genButtons = m ? Array.from(m.querySelectorAll('button')).map(b => b.textContent.trim()) : [];
	check('generate dialog offers Close and Copy credentials without two-step save',
		genButtons.indexOf('Close') >= 0 && genButtons.indexOf('Copy credentials') >= 0 &&
		genButtons.indexOf('Save credentials') === -1,
		genButtons.join(' | '));
	const genValues = m ? Array.from(m.querySelectorAll('.oxidns-readonly-value')).map(n => n.textContent.trim()) : [];
	check('generated credentials are read-only selectable text',
		genValues.includes(GENERATED.username) && genValues.includes(GENERATED.password),
		genValues.join(' | '));
	check('generated credentials dialog contains no input controls',
		!!m && m.querySelectorAll('input').length === 0,
		m && m.querySelectorAll('input').length);
	// Plain-HTTP router pages have no navigator.clipboard; the shared copy
	// helper must fall back to execCommand and report success honestly.
	const origClipboard = navigator.clipboard;
	const origExec = document.execCommand;
	try {
		Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
		document.execCommand = () => true;
		const copyBtn = Array.from(m.querySelectorAll('button'))
			.find(b => b.textContent.trim() === 'Copy credentials');
		if (copyBtn) copyBtn.click();
		await sleep(30);
		const status = m && m.querySelector('#oxidns-credentials-copy-status');
		check('copy credentials falls back to execCommand on HTTP pages',
			!!status && status.textContent.trim() === 'Copied to clipboard.',
			status && status.textContent);
	} finally {
		Object.defineProperty(navigator, 'clipboard', { value: origClipboard, configurable: true });
		document.execCommand = origExec;
	}
	ui.hideModal();
	await sleep(100);
}

// ------------------------------------------------------ revealed credentials
const revealBtn = buttonByText('View credentials');
check('view credentials button rendered', !!revealBtn);
if (revealBtn) {
	const m = await openDialog(revealBtn, 'Current credentials');
	check('view credentials dialog opened', !!m);
	const values = m ? Array.from(m.querySelectorAll('.oxidns-readonly-value')).map(n => n.textContent.trim()) : [];
	check('revealed username is read-only text', values.includes(GENERATED.username), values.join(' | '));
	check('revealed password is read-only text', values.includes(GENERATED.password), values.join(' | '));
	const inputs = m ? m.querySelectorAll('input').length : -1;
	check('read-only dialog contains no input controls', inputs === 0, inputs);
	const copyButtons = m ? m.querySelectorAll('.oxidns-copy-button').length : 0;
	check('copy buttons rendered for both values', copyButtons >= 2, copyButtons);
	check('view credentials button uses a theme class',
		!!revealBtn && /cbi-button/.test(revealBtn.className), revealBtn && revealBtn.className);
	ui.hideModal();
	await sleep(100);
}

// ------------------------------------------------------------------ statistics
// The consolidated statistics view replaces the former metrics tabs:
// four summary blocks, three windows (30m/1h/4h), no in-page navigation.
calls.length = 0;
const metricsView = await L.require('view.oxidns.metrics');
check('statistics: view module loaded', !!metricsView && typeof metricsView.load === 'function');
const viewReady = await waitFor(() => document.querySelector('#view .metric-section'), 8000);
check('statistics: LuCI rendered the view', viewReady === true);
const mNode = document.getElementById('view');
const mText = mNode.textContent;
for (const title of [
	'01 Routing share (exclusive)',
	'02 Upstream stats (success rate)',
	'03 Cache statistics by instance',
	'04 Abroad-to-CN & dynamic learning'
])
	check('statistics: block present: ' + title, mText.includes(title));
check('statistics: trend block removed', !mText.includes('05 Routing share over time'));
const winBtns = Array.from(mNode.querySelectorAll('.window-bar .segmented button'));
check('statistics: exactly three time windows', winBtns.length === 3 &&
	winBtns.map(b => b.textContent.trim()).join('|') === '30 min|1 hour|4 hours',
	winBtns.map(b => b.textContent.trim()).join('|'));
check('statistics: no in-page navigation', !mNode.querySelector('li[data-tab], .ox-viewsel'));
const summaryCalls = calls.filter(c => c[1] === 'stats_summary');
const statsCalls = calls.filter(c => c[1] === 'recorder_stats');
check('statistics: one main summary, no trend slices', summaryCalls.length === 1 &&
	Number.isInteger(summaryCalls[0][2].since_ms) && Number.isInteger(summaryCalls[0][2].until_ms) &&
	summaryCalls[0][2].since_ms < summaryCalls[0][2].until_ms &&
	summaryCalls[0][2].until_ms - summaryCalls[0][2].since_ms <= 14400000,
	JSON.stringify(summaryCalls.map(c => c[2])));
check('statistics: recorder_stats only requests plugins in the same window',
	statsCalls.length === 1 && statsCalls[0][2].kind === 'plugins' &&
	statsCalls[0][2].since_ms === summaryCalls[0][2].since_ms &&
	statsCalls[0][2].until_ms === summaryCalls[0][2].until_ms,
	JSON.stringify(statsCalls.map(c => c[2])));
winBtns[2].click();
await sleep(150);
const wideSummary = calls.filter(c => c[1] === 'stats_summary')
	.find(c => c[2].until_ms - c[2].since_ms === 14400000);
check('statistics: selecting 4 hours sends a 4h window', !!wideSummary,
	JSON.stringify(calls.filter(c => c[1] === 'stats_summary').slice(-2).map(c => c[2])));
// Privacy-chain Quad9 upstreams are folded into the abroad upstream so totals
// stay complete without ever displaying privacy-chain queries themselves.
SUMMARY_FIXTURE = { ok: true, body: JSON.stringify({ ok: true,
	tiers: [], region: { total: 100, abroad: { total: 60, share: 60, cache: 30 },
		cn: { total: 30, share: 30, cache: 20 }, other: { total: 10, share: 10, cache: 0 } },
	counters: { totals: { forwardQuery: 100 }, upstreams: [
		{ name: 'quad9_dot_1', query: 40, success: 40, error: 0, latencyCount: 40, latencySumMs: 400 },
		{ name: 'quad9_dot_abroad', query: 60, success: 59, error: 1, latencyCount: 60, latencySumMs: 600 },
		{ name: 'google_dot', query: 30, success: 30, error: 0, latencyCount: 30, latencySumMs: 900 }
	] } }) };
const foldedData = await metricsView.load();
const foldedNode = metricsView.render(foldedData);
const foldedText = foldedNode.textContent;
check('statistics: privacy Quad9 chain folded into abroad upstream',
	foldedText.includes('quad9_dot_abroad') && !foldedText.includes('quad9_dot_1') &&
	foldedText.includes('100'), foldedText.slice(0, 400));
check('statistics: no trend SVG is rendered',
	!foldedNode.querySelector('svg[aria-label="Routing share trend"]'));
SUMMARY_FIXTURE = null;
// An rpcd-side failure must be reported, never shown as a page of zeros.
RECORDER_FAIL = true;
const failedData = await metricsView.load();
RECORDER_FAIL = false;
check('statistics: rpcd failure is reported to the caller',
	(failedData.errors || []).some(e => /^stats_plugins: invalid_query/.test(e)),
	JSON.stringify(failedData.errors));


// ---- Review fixes: rcode badge, status options, cursor end, cache exact ----
const recordsPanel = await L.require('view.oxidns.parts.records');
const recNode = recordsPanel.render({ 'filter': {} });
document.body.appendChild(recNode);
await waitFor(() => !!recNode.querySelector('.domain-table'), 5000);
// "No Error" must be a good badge (rcodeOK normalises whitespace/case).
const noErrorBadge = Array.from(recNode.querySelectorAll('.badge-good, .badge-warn'))
	.find(b => b.textContent === 'No Error');
check('records: "No Error" is a good badge', !!noErrorBadge && noErrorBadge.classList.contains('badge-good'),
	noErrorBadge && noErrorBadge.className);
// Status select: no duplicate "all", all labels go through _().
const statusSel = Array.from(recNode.querySelectorAll('select')).pop();
const statusVals = Array.from(statusSel.querySelectorAll('option')).map(o => o.getAttribute('value'));
check('records: no duplicate all status option',
	statusVals.filter(v => v === 'all' || v === '').length === 1, statusVals.join(','));
const statusLabels = Array.from(statusSel.querySelectorAll('option')).map(o => o.textContent);
check('records: status labels are localisable msgids',
	statusLabels.includes('Error') && statusLabels.includes('Has response') &&
	statusLabels.includes('No response') && !statusLabels.includes('all'), statusLabels.join('|'));
recNode.remove();

// ------------------------------------------------------------- Ace YAML editor
const cfgPanel = await L.require('view.oxidns.parts.config');
const cfgData = await cfgPanel.load();
const cfgNode = cfgPanel.render(cfgData);
document.getElementById('view').appendChild(cfgNode);
await sleep(400);
const cfgTa = document.getElementById('oxidns-config-content');
const aceHost = cfgTa?.nextElementSibling;
const aceEd = cfgTa?._cmeditor;
const aceScripts = Array.from(document.head.querySelectorAll('script[crossorigin="anonymous"]'))
	.map(s => s.src.split('/').pop().split('?')[0]);
check('config: vendored Ace mounts in YAML mode with crossorigin scripts',
	!!aceHost && aceHost.classList.contains('oxidns-ace-host') &&
	cfgTa.style.display === 'none' &&
	aceEd?.session?.getMode()?.$id === 'ace/mode/yaml' &&
	[ 'ace.js', 'mode-yaml.js', 'theme-clouds.js', 'theme-clouds_midnight.js', 'ext-searchbox.js' ]
		.every(f => aceScripts.includes(f)),
	`host=${aceHost?.className} mode=${aceEd?.session?.getMode()?.$id} scripts=${aceScripts.join(',')}`);
check('config: Ace YAML worker URL is versioned',
	!!window.ace?.config?.moduleUrl('ace/mode/yaml_worker', 'worker')?.includes('worker-yaml.js?v='),
	window.ace?.config?.moduleUrl('ace/mode/yaml_worker', 'worker'));
check('config: Ace full-document search box is mounted for Ctrl+F / Ctrl+H',
	!!aceEd?._oxidnsSearchBox && typeof window.ace?.require === 'function' &&
	!!window.ace.require('ace/ext/searchbox'),
	`searchBox=${!!aceEd?._oxidnsSearchBox} ext=${typeof window.ace?.require === 'function' ? !!window.ace.require('ace/ext/searchbox') : false}`);
if (aceEd) {
	const lines = aceEd.getValue().split('\n');
	const tailNeedle = (lines[lines.length - 3] || '').trim();
	aceEd.moveCursorTo(0, 0);
	aceEd.clearSelection();
	aceEd.renderer.scrollToRow(0);
	const found = tailNeedle ? aceEd.find(tailNeedle, { wrap: true, skipCurrent: false }) : null;
	check('config: Ace finds text outside the visible viewport',
		!!found && found.start.row >= Math.floor(lines.length / 2),
		`rows=${lines.length} needle=${JSON.stringify(tailNeedle)} found=${JSON.stringify(found)}`);
	aceEd.clearSelection();
	aceEd.moveCursorTo(0, 0);

	aceEd.session.insert({ row: 0, column: 0 }, '# edited\n');
	check('config: Ace edits sync back to textarea', cfgTa.value.startsWith('# edited\n'),
		JSON.stringify(cfgTa.value.slice(0, 30)));
	document.documentElement.setAttribute('data-darkmode', 'true');
	await sleep(60);
	check('config: Ace theme follows LuCI dark mode',
		aceEd.getTheme() === 'ace/theme/clouds_midnight' &&
		aceEd.container.classList.contains('oxidns-ace-dark'), aceEd.getTheme());
	document.documentElement.removeAttribute('data-darkmode');
}

const cfgButtons = Array.from(cfgNode.querySelectorAll('button'));
const reloadBtn = cfgButtons.find(b => b.textContent.trim() === 'Save & Reload');
const restartBtn = cfgButtons.find(b => b.textContent.trim() === 'Save & Restart');
check('config: Save & Reload and Save & Restart buttons rendered in order',
	!!reloadBtn && !!restartBtn && cfgButtons.indexOf(reloadBtn) < cfgButtons.indexOf(restartBtn));
if (reloadBtn && restartBtn) {
	CONFIG_SAVE_CALLS.length = 0;
	reloadBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
	await sleep(60);
	const reloadCall = CONFIG_SAVE_CALLS[CONFIG_SAVE_CALLS.length - 1];
	check('config: Save & Reload sends reload=true, restart=false',
		!!reloadCall && reloadCall.reload === true && reloadCall.restart === false,
		JSON.stringify(reloadCall));
	check('config: Save & Reload reports in-place reload',
		(reloadBtn.closest('.cbi-section')?.querySelector('#oxidns-config-status')?.textContent || '').includes('reloaded in place'),
		reloadBtn.closest('.cbi-section')?.querySelector('#oxidns-config-status')?.textContent);
	CONFIG_SAVE_CALLS.length = 0;
	restartBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
	await sleep(60);
	const restartCall = CONFIG_SAVE_CALLS[CONFIG_SAVE_CALLS.length - 1];
	check('config: Save & Restart sends restart=true, reload=false',
		!!restartCall && restartCall.restart === true && restartCall.reload === false,
		JSON.stringify(restartCall));
}

// -------------------------------------------------------- diagnostics probes
const logsView = await L.require('view.oxidns.logs');
const logsData = await logsView.load();
const logsNode = logsView.render(logsData);
const logsHost = document.createElement('div'); logsHost.appendChild(logsNode); document.body.appendChild(logsHost);
await sleep(50);

check('probes: flat two-column form + action bar replaces double-card split',
	!!document.getElementById('core-probe')?.classList.contains('oxidns-cp__heading') &&
	!!document.getElementById('upstream-probe')?.classList.contains('oxidns-cp__heading') &&
	logsHost.querySelectorAll('.oxidns-cp__grid, .oxidns-cp__panel--side').length === 0 &&
	logsHost.querySelectorAll('.oxidns-cp__form > .oxidns-cp__group > .oxidns-cp__fields').length === 5 &&
	logsHost.querySelectorAll('.oxidns-cp__actions .oxidns-cp__meta').length === 2 &&
	logsHost.querySelectorAll('.oxidns-cp__results').length === 2,
	`groups=${logsHost.querySelectorAll('.oxidns-cp__form > .oxidns-cp__group > .oxidns-cp__fields').length}`);

calls.length = 0;
const coreQname = document.getElementById('oxidns-core-qname');
coreQname.value = 'core-enter.test';
coreQname.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
await sleep(80);
check('probes: Enter in core probe fields runs core probe',
	calls.some(c => c[0] === 'luci.oxidns' && c[1] === 'core_probe' && c[2].qname === 'core-enter.test'),
	JSON.stringify(calls.filter(c => c[1] === 'core_probe')));

calls.length = 0;
const upQname = document.getElementById('oxidns-upstream-qname');
upQname.value = 'up-enter.test';
upQname.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
await sleep(80);
check('probes: Enter in upstream probe fields runs upstream probe',
	calls.some(c => c[0] === 'luci.oxidns' && c[1] === 'upstream_probe' && c[2].qname === 'up-enter.test'),
	JSON.stringify(calls.filter(c => c[1] === 'upstream_probe')));

calls.length = 0;
const composing = new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
Object.defineProperty(composing, 'isComposing', { value: true });
upQname.dispatchEvent(composing);
await sleep(30);
check('probes: composing Enter does not trigger probe', !calls.some(c => c[1] === 'upstream_probe'));

// ------------------------------------------------------------ DNS hijack
// fw4 reload failure must be an unmistakable alert with a retry action, not a
// green "Enabled" badge and a quiet ok:true success note.
const hijackPending = {
	ok: false, code: 'firewall_reload_failed', saved: true,
	message: 'DNS hijack settings were saved, but the firewall reload failed; the redirect rules are not active yet.',
	enabled: true, port_mode: 'auto', udp_port: 5353, tcp_port: 5353,
	manual_port: null, sections: ['oxidns_hijack_both'], reloaded: 0,
	warn: 'firewall_reload_failed',
	listening: { udp: true, tcp: true, state: 'listening' }
};
HIJACK_GET_FIXTURE = hijackPending;
HIJACK_SAVE_FIXTURE = hijackPending;
const hijackPanel = await L.require('view.oxidns.parts.hijack');
const hijackData = await hijackPanel.load();
const hijackNode = hijackPanel.render(hijackData);
const hijackHost = document.createElement('div');
hijackHost.appendChild(hijackNode);
document.body.appendChild(hijackHost);
await sleep(50);
const reloadBanner = document.getElementById('oxidns-hijack-reload-warning');
check('hijack: reload failure shows top-level alert banner and retry button',
	!!reloadBanner && reloadBanner.style.display === 'block' &&
	reloadBanner.getAttribute('role') === 'alert' &&
	!!document.getElementById('oxidns-hijack-reload-retry'),
	reloadBanner && `display=${reloadBanner.style.display} role=${reloadBanner.getAttribute('role')}`);
check('hijack: status badge warns rules are not applied instead of Enabled',
	!/^Enabled$/.test((document.getElementById('oxidns-hijack-status-badge')?.textContent || '').trim()) &&
	/not applied/i.test(document.getElementById('oxidns-hijack-status-badge')?.textContent || ''),
	document.getElementById('oxidns-hijack-status-badge')?.textContent);

const applyBtn = document.getElementById('oxidns-hijack-apply');
applyBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
await sleep(50);
const hijackStatus = document.getElementById('oxidns-hijack-status');
check('hijack: ok:false reload failure renders prominent error status',
	!!hijackStatus && hijackStatus.className.indexOf('error') !== -1 &&
	hijackStatus.getAttribute('role') === 'alert' &&
	/not active yet/i.test(hijackStatus.textContent || ''),
	hijackStatus && `${hijackStatus.className} role=${hijackStatus.getAttribute('role')} text=${hijackStatus.textContent}`);

HIJACK_GET_FIXTURE = Object.assign({}, hijackPending, {
	ok: true, reloaded: 1, warn: null, code: undefined
});
HIJACK_SAVE_FIXTURE = HIJACK_GET_FIXTURE;
document.getElementById('oxidns-hijack-reload-retry')
	.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
await sleep(50);
check('hijack: retry clears the reload warning once fw4 succeeds',
	document.getElementById('oxidns-hijack-reload-warning')?.style.display === 'none' &&
	/Enabled/.test(document.getElementById('oxidns-hijack-status-badge')?.textContent || ''),
	`banner=${document.getElementById('oxidns-hijack-reload-warning')?.style.display} badge=${document.getElementById('oxidns-hijack-status-badge')?.textContent}`);

// A saved-but-stopped listener must not present a green "Enabled" headline
// badge after a page refresh, and retrying a reload must replay the saved UCI
// state rather than silently applying unsaved form edits.
hijackHost.remove();
HIJACK_GET_FIXTURE = Object.assign({}, hijackPending, {
	ok: true, reloaded: 1, warn: null, code: undefined, enabled: true,
	listening: { udp: false, tcp: false, state: 'not_listening' }
});
HIJACK_SAVE_FIXTURE = HIJACK_GET_FIXTURE;
const notListenData = await hijackPanel.load();
const notListenHost = document.createElement('div');
notListenHost.appendChild(hijackPanel.render(notListenData));
document.body.appendChild(notListenHost);
await sleep(50);
const notListenBadge = document.getElementById('oxidns-hijack-status-badge');
check('hijack: headline badge reflects not_listening instead of green Enabled',
	!!notListenBadge && !notListenBadge.classList.contains('label-success') &&
	/Not listening/i.test(notListenBadge.textContent || ''),
	notListenBadge && `${notListenBadge.className} ${notListenBadge.textContent}`);
const enabledBox = document.getElementById('oxidns-hijack-enabled');
enabledBox.checked = false;
enabledBox.dispatchEvent(new window.Event('change', { bubbles: true }));
HIJACK_SAVE_CALLS.length = 0;
document.getElementById('oxidns-hijack-reload-retry')
	.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
await sleep(50);
const lastSave = HIJACK_SAVE_CALLS[HIJACK_SAVE_CALLS.length - 1];
check('hijack: retry replays saved state instead of unsaved form edits',
	!!lastSave && lastSave.enabled === true && enabledBox.checked === true,
	lastSave && JSON.stringify(lastSave));
enabledBox.checked = false;
enabledBox.dispatchEvent(new window.Event('change', { bubbles: true }));
document.getElementById('oxidns-hijack-cancel')
	.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
await sleep(20);
check('hijack: cancel restores saved checkbox state', enabledBox.checked === true,
	`checked=${enabledBox.checked}`);
notListenHost.remove();
HIJACK_GET_FIXTURE = null;
HIJACK_SAVE_FIXTURE = null;

const failed = results.filter(r => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length)
	for (const f of failed) console.log(' -', f.name, f.detail || '');

window.close();
process.exit(failed.length ? 1 : 0);
