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
//   LUCI_RES=/path/to/openwrt/feeds/luci/modules/luci-base/htdocs/luci-static/resources \
//     node scripts/luci-client-check.mjs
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
// P3-4: when set, stats_summary returns this server-side口径 document so the
// test can assert the browser renders the backend's numbers. When null, the
// mock returns {ok:true} and the frontend must fall back to local parsing.
let SUMMARY_FIXTURE = null;

let WARM_HEALTH_OVERRIDE = null;
let SETTINGS_RESTART_REQUIRED = false;
let HIJACK_GET_FIXTURE = null;
let HIJACK_SAVE_FIXTURE = null;
let HIJACK_SAVE_CALLS = [];
let CRED_GENERATE_CALLS = [];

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
	window.setTimeout = (fn) => { deferred.push(fn); return 1; };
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
		await sleep(20);
		check('prewarm: polling continues while health is not ready',
			!!pollFn && stopped === 0, `stopped=${stopped}`);
		WARM_HEALTH_OVERRIDE = Object.assign({}, bootStatus, {
			health: 'READY', health_udp: 1, health_upstream: 1, health_passes: 1, health_booting: 0,
			last_stage: 'warm', last_reason: ''
		});
		await pollFn();
		await sleep(20);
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
		await sleep(20);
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

// ------------------------------------------------------------------ metrics
// Three defects hid behind "every panel shows 0", none of them visible to a
// grep or to a hand-fed JSON body:
//   1. rpc.declare() with an array `params` binds arguments by position;
//      passing an object nested it under the first key, so rpcd saw
//      kind={...} and no time window and answered invalid_query.
//   2. expect: { body: '' } unwraps the field, the promise resolves to the
//      body string; reading res.body returned nothing.
//   3. status never carried uptime/CPU/RSS, so those cards were always zero.
// Drive the page through the real LuCI client and assert what the browser
// sends and what it renders.
calls.length = 0;
const metricsView = await L.require('view.oxidns.metrics');
check('metrics: view module loaded', !!metricsView && typeof metricsView.load === 'function');
const viewReady = await waitFor(() => document.querySelector('#view .metric-card'), 8000);
check('metrics: LuCI rendered the view', viewReady === true);

const statsCalls = calls.filter(c => c[0] === 'luci.oxidns' && c[1] === 'recorder_stats');
const wire = statsCalls.map(c => JSON.stringify(c[2])).join(' ');
const STATS_KINDS = [ 'plugins', 'latency', 'timeseries', 'top_clients', 'qtype', 'rcode', 'top_qnames' ];
const seenKinds = statsCalls.filter(c => STATS_KINDS.includes(c[2] && c[2].kind)).map(c => c[2].kind);
check('metrics: seven recorder stats channels issued', statsCalls.length === STATS_KINDS.length &&
	STATS_KINDS.every(k => seenKinds.includes(k)), seenKinds.join(','));
check('metrics: recorder kind is a flat string', statsCalls.length > 0 &&
	statsCalls.every(c => typeof c[2].kind === 'string'), wire);
check('metrics: recorder time window is sent as integers', statsCalls.length > 0 &&
	statsCalls.every(c => Number.isInteger(c[2].since_ms) && Number.isInteger(c[2].until_ms) && c[2].since_ms < c[2].until_ms), wire);
check('metrics: optional bucket/buckets/limit stay scalar', statsCalls.every(c =>
	[ 'bucket', 'buckets', 'limit' ].every(k => c[2][k] === undefined || [ 'string', 'number' ].includes(typeof c[2][k]))), wire);
const summaryCalls = calls.filter(c => c[0] === 'luci.oxidns' && c[1] === 'stats_summary');
check('metrics: stats_summary receives the selected window', summaryCalls.length > 0 &&
	summaryCalls.every(c => Number.isInteger(c[2].since_ms) && Number.isInteger(c[2].until_ms) &&
		c[2].since_ms < c[2].until_ms && c[2].until_ms - c[2].since_ms <= 86400000),
	JSON.stringify(summaryCalls.map(c => c[2])));
check('metrics: stats_summary and recorder stats use the same window', summaryCalls.length > 0 &&
	statsCalls.length > 0 && statsCalls[0][2].since_ms === summaryCalls[0][2].since_ms &&
	statsCalls[0][2].until_ms === summaryCalls[0][2].until_ms,
	JSON.stringify([statsCalls[0] && statsCalls[0][2], summaryCalls[0] && summaryCalls[0][2]]));

// Tabs other than the first render lazily on activation (view.oxidns.tabs).
async function openTab(label) {
	const link = Array.from(document.querySelectorAll('#view li[data-tab] a'))
		.find(a => a.textContent.trim() === label);
	if (link) link.click();
	await sleep(150);
	return !!link;
}

const parsed = await metricsView.load();
check('metrics: query total parsed from recorder', parsed.stats.query_total === 4321, String(parsed.stats.query_total));
check('metrics: latency parsed from recorder', parsed.latency.avg_ms === 12.5, String(parsed.latency.avg_ms));
check('metrics: clients parsed from recorder', (parsed.clients.rows || []).length === 1);
check('metrics: prometheus counters parsed', (parsed.metrics.server_request_total || []).length === 1 &&
	parsed.metrics.server_request_total[0].value === 4321, JSON.stringify(parsed.metrics.server_request_total));
check('metrics: upstream label parsed', (parsed.metrics.forward_upstream_query_total || [])[0]?.labels.upstream === '223.5.5.5',
	JSON.stringify(parsed.metrics.forward_upstream_query_total));
check('metrics: process uptime from status', parsed.system.process && parsed.system.process.uptime_ms === 3600000,
	JSON.stringify(parsed.system.process));
check('metrics: no channel failed', (parsed.errors || []).length === 0, JSON.stringify(parsed.errors));

const mNode = document.getElementById('view');
check('metrics: no failure banner', !mNode.querySelector('.alert-message'),
	mNode.querySelector('.alert-message') && mNode.querySelector('.alert-message').textContent);
const mText = mNode.textContent;
function metricCard(label) {
	return Array.from(mNode.querySelectorAll('.metric-card'))
		.find(c => c.querySelector('.metric-label')?.textContent.trim() === label);
}
const blockedCard = metricCard('Total blocked');
check('metrics: blocked total survives a missing recorder row',
	!!blockedCard && /5/.test(blockedCard.textContent) && /Ads\s*2/.test(blockedCard.textContent) &&
	/Security\s*3/.test(blockedCard.textContent), blockedCard && blockedCard.textContent);
check('metrics: overview shows the cumulative query total', mText.includes('65,536'));
check('metrics: query total is labelled with its cumulative caliber', /Cumulative basis/.test(mText));
check('metrics: overview shows the average latency', mText.includes('12.5 ms'));
check('metrics: overview shows the cache hit rate', mText.includes('90.0%'));
check('metrics: overview shows the core version', mText.includes('v1.7.1'));
const cacheHitCard = metricCard('Cache hit');
check('metrics: cache hit card states cumulative caliber and fresh/stale detail',
	!!cacheHitCard && cacheHitCard.textContent.includes('Cumulative') &&
	/Fresh\s*[\d,]+/.test(cacheHitCard.textContent) && /Stale\s*[\d,]+/.test(cacheHitCard.textContent),
	cacheHitCard && cacheHitCard.textContent);
check('metrics: cumulative query total subtitle does not mix sample count',
	!/Cumulative basis\s*·\s*sample/.test(mText), mText.slice(0, 300));
check('metrics: health footnote marks cumulative counters',
	mText.includes('Counters are cumulative since core start'), mText.slice(-300));
check('metrics: overview shows process memory', mText.includes('42.5 MB'));
const coreLabels = Array.from(mNode.querySelectorAll('.metric-grid')[0].querySelectorAll('.metric-card .metric-label'))
	.map(n => n.textContent.trim());
check('metrics: curated KPI cards keep the task-first order',
	coreLabels[0] === 'Query total' && coreLabels[1] === 'Cache hit' &&
	coreLabels[3] === 'Total blocked' && coreLabels[4] === 'Failure rate',
	JSON.stringify(coreLabels));
// Overview cards used to mix several skins (9px/8px radii, drop shadows,
// coloured left edge bars on KPI cards only, a surface-2 background on region
// splits). All card-like elements must now resolve to one flat LuCI-native
// surface: theme background, 1px border, 4px radius, no custom shadow.
const CARD_SELS = [ '.metric-card', '.metric-panel', '.ox-statusbar',
	'.ox-details', '.region-split', '.oxidns-link-box' ];
const cardStyles = CARD_SELS.map(s => {
	const el = mNode.querySelector(s);
	return el ? window.getComputedStyle(el) : null;
});
const surfaceSig = s => [ s.borderTopWidth, s.borderTopStyle, s.borderRadius,
	s.boxShadow, s.backgroundColor ].join('|');
const cardSigs = cardStyles.filter(Boolean).map(surfaceSig);
const detailsHead = mNode.querySelector('.ox-details-head');
const detailsBody = mNode.querySelector('.ox-details-body');
check('metrics: overview cards share one LuCI-native card surface',
	cardStyles.every(Boolean) && cardSigs.every(v => v === cardSigs[0]) &&
	/^1px\|solid\|4px\|none\|/.test(cardSigs[0]) &&
	!!detailsHead && !!detailsBody &&
	detailsHead.style.padding === '' && detailsBody.style.padding === '' &&
	window.getComputedStyle(detailsHead).paddingTop === '14px' &&
	window.getComputedStyle(detailsBody).paddingTop === '14px',
	cardSigs.join(' ; '));
const oxStyles = document.getElementById('oxidns-view-styles')?.textContent || '';
check('metrics: card stylesheet drops custom shadows and coloured edge stripes',
	!!oxStyles && !/\.metric-card:before/.test(oxStyles) &&
	!/box-shadow:var\(--ox-shadow\)/.test(oxStyles));
// Upstream and cache were merged into the Overview tab. No separate tabs.
check('metrics: upstream/cache/health are not standalone tabs',
	!Array.from(document.querySelectorAll('#view li[data-tab] a'))
		.some(a => ['Upstream', 'Cache', 'Health'].includes(a.textContent.trim())));
// The standalone "Query" probe tab duplicated the diagnostics core probe and
// became a Plugins tab; navigation is single (no in-page duplicate workspace bar).
check('metrics: query tab replaced by plugins tab',
	!!Array.from(document.querySelectorAll('#view li[data-tab] a'))
		.find(a => a.textContent.trim() === 'Plugins') &&
	!Array.from(document.querySelectorAll('#view li[data-tab] a'))
		.some(a => a.textContent.trim() === 'Query'));
check('shell: no duplicate workspace navigation bar',
	!document.querySelector('#view .ox-shell-nav'));
check('metrics: overview lists the configured upstream', mNode.textContent.includes('223.5.5.5'));
// Three-tier refactor: the old single "1,000 / 600 / 300" line became a
// per-instance card with each counter on its own row. With the legacy
// single-cache mock config it must still show the real aggregate numbers
// (fallback path), and name the cache hit rate explicitly.
check('metrics: overview shows per-instance cache hit rate cards',
	mNode.textContent.includes('cache_main cache') &&
	mNode.textContent.includes('1,000') && mNode.textContent.includes('600 / 300') &&
	mNode.textContent.includes('Cache hit rate'),
	Array.from(mNode.querySelectorAll('.metric-grid .metric-panel-title')).map(n => n.textContent.trim()).join('|'));
check('metrics: blocked-queries card states query-count basis, not a filter link',
	mNode.textContent.includes('Blocked queries, not unique domains') &&
	!mNode.textContent.includes('Filter ads / security blocks in the domain list') &&
	!mNode.textContent.includes('See domains'));
// Three-tier P1: the range selector must expose every core-legal window up to
// 24h, and the data-scope note must state the per-panel time basis and the
// 24h ceiling (so cumulative Prometheus counters are never read as windowed).
check('metrics: range selector offers 5m..24h core-legal windows',
	['5 min', '15 min', '30 min', '1 hour', '3 hours', '6 hours', '12 hours', '24 hours']
		.every(l => mNode.textContent.includes(l)));
check('metrics: data-scope note states cumulative vs windowed and 24h limit',
	mNode.textContent.includes('Statistics scope and limits') &&
	mNode.textContent.includes('Cumulative since core start') &&
	mNode.textContent.includes('Selected range') &&
	/24 hours/.test(mNode.textContent));
// The Active clients table reads the recorder top_clients channel. It used to
// read a non-existent data.top_clients key and render "No data" even though
// the recorder returned client rows (the KPI card used the right key, masking
// the mismatch). Assert the rendered table shows the recorded client.
const activeClientsBox = Array.from(mNode.querySelectorAll('.oxidns-link-box'))
	.find(b => /Active clients/.test(b.querySelector('.metric-panel-title')?.textContent || ''));
check('metrics: Active clients table lists recorder clients, not "No data"',
	!!activeClientsBox && /192\.168\.1\.20/.test(activeClientsBox.textContent) &&
	!/No data/.test(activeClientsBox.textContent),
	activeClientsBox && activeClientsBox.textContent);

// The Live range starts a 30s timer. Leaving the view must clear it: a
// 0.2.1 leftover kept polling detached DOM after navigating away.
{
	const realSetInterval = window.setInterval;
	const realClearInterval = window.clearInterval;
	let liveId = 0, liveFn = null, stopped = 0;
	window.setInterval = (fn, ms) => {
		if (ms === 30000) { liveFn = fn; return ++liveId; }
		return realSetInterval(fn, ms);
	};
	window.clearInterval = (id) => {
		if (id === liveId) { stopped++; liveFn = null; }
		return realClearInterval(id);
	};
	try {
		const liveBtn = Array.from(mNode.querySelectorAll('.oxidns-range-bar button'))
			.find(b => /Live 30s/.test(b.textContent));
		check('metrics: range bar offers Live 30s', !!liveBtn);
		if (liveBtn) liveBtn.click();
		check('metrics: Live range starts the 30s timer', !!liveFn && stopped === 0);
		const shellNode = mNode.querySelector('.ox-shell');
		check('metrics: view root exposes cleanup', !!(shellNode && typeof shellNode.cleanup === 'function'));
		if (shellNode && typeof shellNode.cleanup === 'function')
			shellNode.cleanup();
		check('metrics: host.cleanup clears the Live timer', stopped === 1 && liveFn === null,
			`stopped=${stopped} timer=${!!liveFn}`);
		liveFn = null;
		if (liveBtn) liveBtn.click();
		check('metrics: Live timer can be restarted after cleanup', !!liveFn);
		/* Switching Metrics sub-tabs pauses/resumes Live polling. */
		const tabPane = mNode.querySelector('.oxidns-tab-group');
		if (tabPane) tabPane.dispatchEvent(new window.CustomEvent('cbi-tab-inactive', { bubbles: true }));
		check('metrics: inactive tab pauses the Live timer', stopped === 2 && liveFn === null,
			`stopped=${stopped} timer=${!!liveFn}`);
		if (tabPane) tabPane.dispatchEvent(new window.CustomEvent('cbi-tab-active', { bubbles: true }));
		check('metrics: active tab resumes the Live timer', !!liveFn && stopped === 2,
			`stopped=${stopped} timer=${!!liveFn}`);
		const liveCallback = liveFn;
		const detached = mNode.querySelector('.ox-shell');
		if (detached && detached.parentNode) detached.parentNode.removeChild(detached);
		await sleep(20);
		check('metrics: detaching the view clears the Live timer', stopped === 3 && liveFn === null,
			`stopped=${stopped} timer=${!!liveFn}`);
		/* A queued timer callback firing after detach must not issue ~10 rpcd
		 * calls or resurrect the interval (isAttached guard at entry). */
		calls.length = 0;
		if (liveCallback) liveCallback();
		check('metrics: detached Live callback is a no-op',
			liveFn === null && !calls.some(c => c[0] === 'luci.oxidns'),
			`timer=${!!liveFn} calls=${calls.length}`);
		if (detached) mNode.appendChild(detached);
	}
	finally {
		window.setInterval = realSetInterval;
		window.clearInterval = realClearInterval;
	}
}

// Domains tab ("域名分析"): one analysis page with a segmented control —
// stats / cache / records. The former standalone Records tab is now the
// "records" segment and renders lazily on first activation. Every data, RPC
// and interaction contract below is preserved; only the entry point moved.
calls.length = 0;
check('metrics: domains tab opened', await openTab('Domains'));
const domainsPane = () => document.querySelector('#view [data-tab="domains"][data-tab-active="true"]');
const seg = id => domainsPane()?.querySelector('.ox-seg button[data-seg="' + id + '"]');
check('metrics: domains tab exposes the three analysis segments',
	!!seg('stats') && !!seg('cache') && !!seg('records'));
const analysisPanel = () => domainsPane()?.querySelector('.ox-analysis-body > .domain-panel, .ox-analysis-body > .domain-panel-host > .domain-panel');

// Default segment is "stats": a single top_qnames aggregation, no detail fan-out.
const statsReady = await waitFor(() => /domains/.test((analysisPanel()?.querySelector(':scope > .metric-note') || {}).textContent || ''), 60000);
check('metrics: query-statistics segment finished loading', statsReady === true);
const qnameCalls = calls.filter(c => c[0] === 'luci.oxidns' && c[1] === 'recorder_stats' && c[2].kind === 'top_qnames');
check('metrics: statistics view is one top_qnames request', qnameCalls.length === 1,
	JSON.stringify(qnameCalls.map(c => c[2])));
check('metrics: statistics view does not fan out details',
	!calls.some(c => c[0] === 'luci.oxidns' && c[1] === 'recorder_record_detail'));
check('metrics: statistics view does not preload cache entries',
	!calls.some(c => c[0] === 'luci.oxidns' && c[1] === 'plugin_api_get' && c[2].action === 'cache_entries'),
	JSON.stringify(calls.filter(c => c[1] === 'plugin_api_get')));
check('metrics: statistics view lists a queried name', (analysisPanel() || document).textContent.includes('baidu.com'));
const duplicateViewSelector = analysisPanel() && Array.from(analysisPanel().querySelectorAll('select'))
	.find(s => Array.from(s.options || []).some(o => o.value === 'stats'));
check('metrics: no duplicate in-page domain view selector', !duplicateViewSelector);
const statsAdv = analysisPanel() && analysisPanel().querySelector('details.ox-adv');
check('metrics: cache-only filters hidden in statistics view',
	!!statsAdv && statsAdv.style.display === 'none', statsAdv && statsAdv.style.display);

// Query stats now opens the same detail drawer as cache entries. Rows are
// not inline expanders; clicking one fetches a single representative record
// on demand and shows its recorded execution path.
check('metrics: stats column is labelled 分流标记',
	/Routing marker/.test((analysisPanel() || document).textContent));
check('metrics: no inline split-expander rows remain',
	!analysisPanel() || !analysisPanel().querySelector('tr.ox-split-row'));
check('metrics: query-stats view has a range selector',
	!!domainsPane()?.querySelector('.ox-analysis-range .ox-rangebar'));
const statsRow = analysisPanel() && Array.from(analysisPanel().querySelectorAll('tr.oxidns-clickable'))
	.find(tr => /baidu\.com/.test(tr.textContent));
check('metrics: stats domain rows are clickable', !!statsRow);
calls.length = 0;
if (statsRow) statsRow.click();
const statsDetailReady = await waitFor(() => {
	const m = modal();
	return !!m && /Query details|查询详情/.test(m.textContent) &&
		/log_abroad_req|load failed|加载失败/.test(m.textContent);
}, 10000);
check('metrics: clicking a stats domain opens the detail drawer', statsDetailReady === true);
const statsDetailCalls = calls.filter(c => c[0] === 'luci.oxidns' &&
	(c[1] === 'recorder_record_detail' || c[1] === 'recorder_records'));
check('metrics: stats detail fetches one historical record on demand',
	statsDetailCalls.length >= 1 && statsDetailCalls.length <= 2,
	JSON.stringify(statsDetailCalls.map(c => c[1])));
const statsDetail = statsDetailReady ? modal() : null;
const statsDetailText = statsDetail ? statsDetail.textContent : '';
const sAbroad = statsDetailText.indexOf('log_abroad_req');
const sOutbound = statsDetailText.indexOf('log_outbound2cn');
check('metrics: stats detail shows the recorded ordered routing path',
	sAbroad >= 0 && sOutbound > sAbroad, statsDetailText.slice(0, 300));
const statsBadge = statsDetail && statsDetail.querySelector('.route-badge');
check('metrics: stats detail shows the winning category badge',
	!!statsBadge && statsBadge.textContent.includes('Outbound-to-CN'),
	statsBadge && statsBadge.textContent);
ui.hideModal();
await sleep(100);

// Cache segment: a single cache_entries request, never a detail fan-out.
calls.length = 0;
const cacheSeg = seg('cache');
check('metrics: cache segment opened', !!cacheSeg);
if (cacheSeg) cacheSeg.click();
await sleep(150);
const cacheAdv = analysisPanel() && analysisPanel().querySelector('details.ox-adv');
check('metrics: cache filters visible in cache view',
	!!cacheAdv && cacheAdv.style.display !== 'none', cacheAdv && cacheAdv.style.display);
const cacheReady = await waitFor(() => /cache entries|Cache empty/.test((analysisPanel()?.querySelector(':scope > .metric-note') || {}).textContent || ''), 60000);
check('metrics: cache segment finished loading', cacheReady === true);
const cacheCalls = calls.filter(c => c[0] === 'luci.oxidns' && c[1] === 'plugin_api_get' && c[2].action === 'cache_entries');
check('metrics: cache view is a single cache_entries request',
	cacheCalls.length === 1 && cacheCalls[0][2].tag === 'cache_main' && cacheCalls[0][2].limit === 100,
	JSON.stringify(cacheCalls.map(c => c[2])));
check('metrics: cache view lists a cached name', (analysisPanel() || document).textContent.includes('baidu.com'));
check('metrics: cache table has a freshness column',
	/Freshness|新鲜度/.test((analysisPanel() || document).textContent));
check('metrics: cache rows show a fresh/stale badge',
	!!analysisPanel() && /Fresh|Stale|新鲜|陈旧/.test(analysisPanel().textContent));
check('metrics: cache view never fans out record details',
	!calls.some(c => c[0] === 'luci.oxidns' && c[1] === 'recorder_record_detail'));

// Records segment: server-side cursor paging and the on-demand detail drawer.
calls.length = 0;
const recordsSeg = seg('records');
check('metrics: records segment opened', !!recordsSeg);
if (recordsSeg) recordsSeg.click();
await sleep(150);
const recordsPane = () => domainsPane()?.querySelector('.ox-analysis-records .domain-panel');
const recordsReady = await waitFor(() =>
	!/Loading/.test((recordsPane()?.querySelector(':scope > .metric-note') || {}).textContent || ''), 60000);
check('metrics: records segment finished loading', recordsReady === true);
const recordsCall = calls.find(c => c[0] === 'luci.oxidns' && c[1] === 'recorder_records');
check('metrics: records are requested with a bounded page size',
	!!recordsCall && recordsCall[2].limit === 100 && recordsCall[2].qname === '' && recordsCall[2].client_ip === '',
	JSON.stringify(recordsCall && recordsCall[2]));
const moreBtn = recordsPane() && Array.from(recordsPane().querySelectorAll('button'))
	.find(b => b.textContent.trim() === 'Load more');
if (moreBtn) moreBtn.click();
await sleep(200);
const pageCalls = calls.filter(c => c[0] === 'luci.oxidns' && c[1] === 'recorder_records');
check('metrics: cursor walk stops when the recorder has no next page',
	pageCalls.length === 2 && !pageCalls[0][2].cursor && !!pageCalls[1][2].cursor &&
	pageCalls.every(c => c[2].limit === 100), JSON.stringify(pageCalls.map(c => c[2])));
check('metrics: records segment lists a queried name', (recordsPane() || document.body).textContent.includes('baidu.com'));
check('metrics: detail is lazy, not one request per row',
	!calls.some(c => c[0] === 'luci.oxidns' && c[1] === 'recorder_record_detail'));
const recordRow = Array.from((recordsPane() || document.body).querySelectorAll('.domain-table tr'))
	.find(tr => /baidu\.com/.test(tr.textContent));
if (recordRow) recordRow.click();
const detailReady = await waitFor(() => {
	const m = modal();
	return !!m && (m.querySelector('h4') || {}).textContent?.trim() === 'Query details' &&
		/baidu\.com|load failed/.test(m.textContent);
}, 10000);
const detailModal = detailReady ? modal() : null;
check('metrics: record row opens the execution-path drawer', !!detailModal,
	detailModal && (detailModal.querySelector('h4') || {}).textContent);
if (detailModal) {
	const detailText = detailModal.textContent;
	const abroadAt = detailText.indexOf('log_abroad_req');
	const outboundAt = detailText.indexOf('log_outbound2cn');
	check('metrics: detail loads the clicked record', detailText.includes('baidu.com'),
		detailText.slice(0, 300));
	check('metrics: detail keeps the full ordered routing path',
		abroadAt >= 0 && outboundAt > abroadAt, detailText.slice(0, 300));
	const detailBadge = detailModal.querySelector('.route-badge');
	check('metrics: detail header shows the same category badge',
		!!detailBadge && detailBadge.textContent.includes('Outbound-to-CN'),
		detailBadge && detailBadge.textContent);

	// Clicking the backdrop (outside .modal) must dismiss the dialog, not just
	// Esc — the shared modal module owns this so every dialog benefits.
	const overlayForClick = document.getElementById('modal_overlay');
	check('modal: overlay is present for backdrop dismissal', !!overlayForClick);
	if (overlayForClick) {
		const md = new window.MouseEvent('mousedown', { bubbles: true, cancelable: true });
		overlayForClick.dispatchEvent(md);
		await sleep(100);
	}
	check('modal: backdrop click dismisses the dialog',
		!document.body.classList.contains('modal-overlay-active'));
	ui.hideModal();
	await sleep(100);
}

// Last tab: flat metric catalogue. Tabs render lazily on activation, so
// inspect the live view after activating rather than a fresh render() (which
// starts again at the first tab and would leave the catalogue unmounted).
check('metrics: all-metrics tab opened', await openTab('All Metrics'));
const catReady = await waitFor(() => !!document.querySelector('#view .all-metrics .metric-card'), 5000);
check('metrics: all-metrics tab rendered its cards', catReady === true);
const catNode = mNode;
const catText = catNode.textContent;
check('metrics: catalogue lists the grouped metric families',
	/Core KPIs/.test(catText) && /Forwarding and upstream/.test(catText) && /Cache and local answers/.test(catText) &&
	/Health sentinel/.test(catText) && /System basics/.test(catText), catText.slice(0, 200));
check('metrics: catalogue shows a search box',
	!!catNode.querySelector('.all-metrics-search'));
const catalogueCards = Array.from(catNode.querySelectorAll('.all-metrics .metric-card'));
check('metrics: catalogue renders one card per family', catalogueCards.length >= 30,
	String(catalogueCards.length));
const repeatCards = catalogueCards.filter(c => c.classList.contains('metric-card-repeat'));
// The test host has no translation catalogues, so _() yields the msgid itself.
check('metrics: catalogue highlights metrics already on other tabs', repeatCards.length > 0 &&
	repeatCards.every(c => /View on overview/.test(c.textContent)),
	repeatCards.slice(0, 2).map(c => c.textContent));
const serverCard = catalogueCards.find(c => /Total service requests/.test(c.textContent));
check('metrics: server_request_total is flagged as shown elsewhere',
	!!serverCard && serverCard.classList.contains('metric-card-repeat'),
	serverCard && serverCard.textContent);
const fold = catNode.querySelector('.metric-fold');
check('metrics: system basics are collapsed by default', !!fold && !fold.open);

// An rpcd-side failure travels as { ok: false, code, message } inside the body.
// It must become a banner, never a page of zeros that looks like "no traffic".
RECORDER_FAIL = true;
const failedData = await metricsView.load();
RECORDER_FAIL = false;
const failedNode = metricsView.render(failedData);
const banner = failedNode.querySelector('.alert-message');
check('metrics: rpcd ok:false raises the failure banner', !!banner && /invalid_query/.test(banner.textContent),
	banner && banner.textContent);
check('metrics: failed channel names its cause', (failedData.errors || []).some(e => /^plugins: /.test(e)),
	JSON.stringify(failedData.errors));

// The exact case reported after flashing firmware: authenticated core, proxy
// returns top-level api_auth, page must say api_auth — not "empty response".
RECORDER_TOP_FAIL = true;
const authFailData = await metricsView.load();
RECORDER_TOP_FAIL = false;
const authFailNode = metricsView.render(authFailData);
const authBanner = authFailNode.querySelector('.alert-message');
check('metrics: top-level api_auth is shown verbatim', !!authBanner && /api_auth/.test(authBanner.textContent),
	authBanner && authBanner.textContent);
check('metrics: top-level failure is not mislabelled as empty',
	!authBanner || !/empty or unparseable/.test(authBanner.textContent),
	authBanner && authBanner.textContent);
check('metrics: top-level failure names its channel',
	(authFailData.errors || []).some(e => /^plugins: api_auth/.test(e)),
	JSON.stringify(authFailData.errors));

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

// plugins: rules "Load more" must disappear when next_cursor is "" (the
// recorder mock returns "" for page 2). Open the dynamic rules block.
await openTab('Plugins');
const plugReady = await waitFor(() => !!document.querySelector('#view .oxidns-plugins'), 5000);
check('plugins: control panel rendered', plugReady === true);
const loadMoreBtns = Array.from(document.querySelectorAll('#view .oxidns-plugins button'))
	.filter(b => b.textContent.trim() === 'Load more');
check('plugins: no Load more after empty cursor', loadMoreBtns.length === 0,
	String(loadMoreBtns.length));

// Plugins page must read in Chinese: action names match what the button does,
// and the matcher explains itself. No stale "Run now / 立即预热" wording.
const pluginText = document.querySelector('#view .oxidns-plugins').textContent;
const pluginBtns = Array.from(document.querySelectorAll('#view .oxidns-plugins button'))
	.map(b => b.textContent.trim());
check('plugins: cron button says Run once, not Run now',
	pluginBtns.includes('Run once') && !pluginBtns.includes('Run now'),
	JSON.stringify(pluginBtns));
check('plugins: download button names replace, not bare Download',
	pluginBtns.includes('Download and replace')
	&& !pluginBtns.some(t => t === 'Download'), JSON.stringify(pluginBtns));
check('plugins: matcher explains what it does',
	pluginText.includes('What this matcher does')
	&& pluginText.includes('no wanted answer'),
	String(pluginText.includes('What this matcher does')));
check('plugins: matcher explains always-true / always-false',
	pluginText.includes('Always true: every reference is forced to true')
	&& pluginText.includes('Always false: every reference is forced to false'),
	String(pluginText.includes('Always true: every reference is forced to true')));
check('plugins: panel titles are Chinese (scheduled jobs / matcher)',
	pluginText.includes('Scheduled jobs') && pluginText.includes('Answer completeness matcher'),
	String(pluginText.includes('Answer completeness matcher')));

// Cache/domain row click must put the FQDN in qname_exact (the core treats it
// as the exact name, SQL `name_lc = ?`), NOT qname=<fqdn>&qname_exact=true.
// The latter made every exact lookup return zero records.
const cacheCallsBefore = calls.filter(c => c[1] === 'recorder_records').length;
await openTab('Domains');
const cacheRowReady = await waitFor(() => {
	const t = document.querySelector('#view .ox-analysis .domain-table');
	return !!t && Array.from(t.querySelectorAll('td.domain-name')).length > 0;
}, 5000);
check('metrics: cache entries row rendered', cacheRowReady === true);
const cacheRow = document.querySelector('#view .ox-analysis tr.oxidns-clickable');
if (cacheRow) cacheRow.click();
await sleep(200);
const exactCalls = calls.filter(c => c[1] === 'recorder_records').slice(cacheCallsBefore);
const exactWire = JSON.stringify(exactCalls.map(c => c[2]));
const exactArg = exactCalls.length ? exactCalls[exactCalls.length - 1][2] : null;
check('metrics: exact detail uses qname_exact=<FQDN>, not qname+flag',
	!!exactArg && exactArg.qname_exact === 'baidu.com.' && !exactArg.qname && exactArg.qname_exact !== 'true',
	exactWire.slice(0, 300));

// Three-tier deployment: both the config and the live Prometheus labels must
// drive the UI. The regression this guards against is a class disappearing
// from every panel because one tag spelling was hard-coded.
THREE_TIER = true;
RECORDER.plugins = { ok: true, query_total: 1300, stats: [
	{ kind: 'executor', tag: 'log_cache_cn', executed: 400, query_total: 400 },
	{ kind: 'executor', tag: 'log_cn_geo_req', executed: 200, query_total: 200 },
	{ kind: 'executor', tag: 'log_cache_abroad', executed: 300, query_total: 300 },
	{ kind: 'executor', tag: 'log_abroad_req', executed: 300, query_total: 300 },
	{ kind: 'executor', tag: 'log_internal', executed: 100, query_total: 100 }
] };
PROM_TEXT = PROM + '\n' + [
	'cache_lookup_total{plugin_tag="cache_cn"} 1000',
	'cache_hit_total{plugin_tag="cache_cn",kind="fresh"} 800',
	'cache_hit_total{plugin_tag="cache_cn",kind="stale"} 100',
	'cache_miss_total{plugin_tag="cache_cn"} 100',
	'cache_entry_count{plugin_tag="cache_cn"} 4096',
	'cache_lookup_total{plugin_tag="cache_abroad"} 600',
	'cache_hit_total{plugin_tag="cache_abroad",kind="fresh"} 300',
	'cache_entry_count{plugin_tag="cache_abroad"} 2048',
	'cache_lookup_total{plugin_tag="cache_other"} 200',
	'cache_hit_total{plugin_tag="cache_other",kind="fresh"} 100',
	'cache_entry_count{plugin_tag="cache_other"} 512'
].join('\n');
const tierData = await metricsView.load();
check('metrics: three cache instances discovered from config and metrics',
	(tierData.cacheTags || []).join(',') === 'cache_cn,cache_abroad,cache_other',
	JSON.stringify(tierData.cacheTags));
const tierNode = metricsView.render(tierData);
const tierHost = document.createElement('div');
tierHost.id = 'tiered-view';
tierHost.appendChild(tierNode);
document.body.appendChild(tierHost);
const tierOverview = Array.from(tierHost.querySelectorAll('li[data-tab] a'))
	.find(a => a.textContent.trim() === 'Overview');
if (tierOverview) tierOverview.click();
await sleep(250);
const tierText = tierHost.textContent;
check('metrics: CN requests are counted in the traffic split',
	/CN 46\.2%/.test(tierText) && /Abroad 46\.2%/.test(tierText), tierText.slice(0, 240));
check('metrics: deep observations are always visible (no collapsible details)',
	!!tierHost.querySelector('.ox-details-head') && !tierHost.querySelector('details.ox-details') &&
	!!tierHost.querySelector('.ox-details-body'), tierHost.querySelectorAll('details').length + ' details');
const trafficPanel = Array.from(tierHost.querySelectorAll('.metric-panel'))
	.find(p => /Traffic destination/.test(p.querySelector('.metric-panel-title')?.textContent || ''));
const donutCentre = trafficPanel && trafficPanel.querySelector('.donut-center-value');
check('metrics: traffic donut centre uses the exclusive region denominator',
	!!donutCentre && donutCentre.textContent.trim() === '1,300',
	donutCentre && donutCentre.textContent);
const routingPanel = Array.from(tierHost.querySelectorAll('.metric-panel'))
	.find(p => /Routing share \(exclusive\)/.test(p.querySelector('.metric-panel-title')?.textContent || ''));
const routingLegend = routingPanel && routingPanel.querySelector('.stack-legend');
check('metrics: routing share excludes cumulative Prometheus block subtraction',
	!!routingPanel && !!routingLegend && !/Block\s*5\b/.test(routingLegend.textContent) &&
	/Cumulative blocks \(not in window share\)/.test(routingPanel.textContent),
	routingPanel && routingPanel.textContent.slice(0, 400));
check('metrics: three ratio charts and the diagnostics panel render',
	tierText.includes('Class request share') && tierText.includes('Cache share') &&
	tierText.includes('Cache hit rate') && tierText.includes('Data fetch diagnostics'),
	tierText.slice(0, 400));
check('metrics: ratio matrix separates hit rate from cache share',
	tierText.includes('Cache statistics by class') && tierText.includes('Upstream share') &&
	tierText.includes('Class request share'), tierText.slice(0, 400));
check('metrics: range bar offers live mode and a custom window',
	tierText.includes('Live 30s') && !!tierHost.querySelector('input[type="datetime-local"]'));
const tierDonuts = tierHost.querySelectorAll('.metric-donut');
check('metrics: donut charts are actually drawn', tierDonuts.length >= 6,
	String(tierDonuts.length));

// Domain panel: the aggregate cache view must query every instance so a CN
// entry is never hidden by the legacy pin to cache_main/cache_cn.
calls.length = 0;
const segCache = Array.from(tierHost.querySelectorAll('.ox-seg button'))
	.find(b => b.textContent.trim() === 'Cache entries');
if (segCache) segCache.click();
await sleep(250);
const cacheSelect = tierHost.querySelector('.domain-filters select');
check('metrics: cache instance selector includes All caches',
	!!cacheSelect && Array.from(cacheSelect.options || []).some(o => o.value === '__all__'),
	cacheSelect && cacheSelect.innerHTML);
if (cacheSelect) {
	cacheSelect.value = '__all__';
	cacheSelect.dispatchEvent(new window.Event('change'));
	await sleep(300);
}
const entryCalls = calls.filter(c => c[1] === 'plugin_api_get' && c[2].action === 'cache_entries');
const entryTags = entryCalls.map(c => c[2].tag);
check('metrics: aggregate cache view queries all three instances',
	[ 'cache_cn', 'cache_abroad', 'cache_other' ].every(t => entryTags.includes(t)),
	JSON.stringify(entryTags.slice(-6)));

// ----------------------------------------------------------------------------
// Prewarm pool (fourth cache instance) — 2026-12-21. cache_warm is a SLICE of
// Abroad: the abroad card/matrix must show the combined total (abroad + warm)
// so it matches the pre-split numbers, while a dedicated prewarm card shows
// cache_warm alone. Recorder tags are unchanged (no log_cache_warm), so L1/L2
// traffic figures must stay identical to the three-tier case.
FOUR_TIER = true;
PROM_TEXT = PROM + '\n' + [
	'cache_lookup_total{plugin_tag="cache_cn"} 1000',
	'cache_hit_total{plugin_tag="cache_cn",kind="fresh"} 800',
	'cache_hit_total{plugin_tag="cache_cn",kind="stale"} 100',
	'cache_miss_total{plugin_tag="cache_cn"} 100',
	'cache_entry_count{plugin_tag="cache_cn"} 4096',
	'cache_lookup_total{plugin_tag="cache_abroad"} 600',
	'cache_hit_total{plugin_tag="cache_abroad",kind="fresh"} 300',
	'cache_entry_count{plugin_tag="cache_abroad"} 2048',
	'cache_lookup_total{plugin_tag="cache_warm"} 400',
	'cache_hit_total{plugin_tag="cache_warm",kind="fresh"} 380',
	'cache_hit_total{plugin_tag="cache_warm",kind="stale"} 10',
	'cache_miss_total{plugin_tag="cache_warm"} 10',
	'cache_entry_count{plugin_tag="cache_warm"} 1024',
	'cache_lookup_total{plugin_tag="cache_other"} 200',
	'cache_hit_total{plugin_tag="cache_other",kind="fresh"} 100',
	'cache_entry_count{plugin_tag="cache_other"} 512'
].join('\n');
const fourData = await metricsView.load();
check('prewarm: four cache instances discovered',
	(fourData.cacheTags || []).join(',') === 'cache_cn,cache_abroad,cache_other,cache_warm',
	JSON.stringify(fourData.cacheTags));
const fourNode = metricsView.render(fourData);
const fourHost = document.createElement('div');
fourHost.id = 'four-tier-view';
fourHost.appendChild(fourNode);
document.body.appendChild(fourHost);
const fourOverview = Array.from(fourHost.querySelectorAll('li[data-tab] a'))
	.find(a => a.textContent.trim() === 'Overview');
if (fourOverview) fourOverview.click();
await sleep(250);
const fourText = fourHost.textContent;
// Abroad combined lookup = 600 + 400 = 1,000; hits fresh 300+380=680, stale 10.
// The dedicated prewarm card shows cache_warm alone: 400 lookups, 390 hits.
check('prewarm: dedicated prewarm cache card renders with its own numbers',
	/Prewarm cache/.test(fourText) && fourText.includes('400') && /97\.5%/.test(fourText),
	fourText.slice(fourText.indexOf('Prewarm'), fourText.indexOf('Prewarm') + 220));
check('prewarm: prewarm card states its Abroad-tier inclusion',
	/counted inside the Abroad tier/.test(fourText),
	fourText.slice(fourText.indexOf('Foreign prewarm pool'), fourText.indexOf('Foreign prewarm pool') + 180));
check('prewarm: abroad numbers stay identical to the pre-split total (600+400=1000)',
	fourText.includes('1,000') && /68\.0%|69\.0%/.test(fourText),
	fourText.slice(fourText.indexOf('Abroad'), fourText.indexOf('Abroad') + 260));
check('prewarm: diagnostics lists cache_warm lookup separately',
	fourText.includes('Lookup count cache_warm'), fourText.slice(-400));
// Domain panel: a combined Abroad view and the standalone cache_warm option.
calls.length = 0;
const fourDomainsTab = Array.from(fourHost.querySelectorAll('li[data-tab] a'))
	.find(a => a.textContent.trim() === 'Domains');
if (fourDomainsTab) fourDomainsTab.click();
await sleep(250);
const fourSel = fourHost.querySelector('.domain-filters select');
check('prewarm: domain selector offers combined Abroad view and cache_warm',
	!!fourSel && Array.from(fourSel.options || []).some(o => o.value === '__abroad__') &&
	Array.from(fourSel.options || []).some(o => o.value === 'cache_warm'),
	fourSel && fourSel.innerHTML);
if (fourSel) {
	fourSel.value = '__abroad__';
	fourSel.dispatchEvent(new window.Event('change'));
	await sleep(300);
}
const abroadCallTags = calls.filter(c => c[1] === 'plugin_api_get' && c[2].action === 'cache_entries')
	.map(c => c[2].tag);
check('prewarm: combined Abroad domain view queries abroad + warm only',
	abroadCallTags.includes('cache_abroad') && abroadCallTags.includes('cache_warm') &&
	!abroadCallTags.includes('cache_cn') && !abroadCallTags.includes('cache_other'),
	JSON.stringify(abroadCallTags));

// P3-4 migration: when stats_summary returns a valid口径 document the browser
// must render the SERVER numbers, not re-parse PROM_TEXT. Deliberately distinct
// values (CN lookup 4242, Abroad 9999) cannot come from the local fixture, so
// seeing them proves the backend口径 is authoritative.
SUMMARY_FIXTURE = { ok: true, ts: 1,
	tiers: [
		{ tag: 'cache_cn', role: 'cn', lookup: 4242, fresh: 4000, stale: 0, miss: 242, entries: 4096, size: 8192, usedPct: 50, hitRate: 94.3 },
		{ tag: 'cache_abroad', role: 'abroad', lookup: 9999, fresh: 8000, stale: 100, miss: 99, entries: 3072, size: 6144, usedPct: 50, hitRate: 81, members: [] }
	],
	region: { total: 4242,
		abroad: { cache: 2000, req: 1000, total: 3000, share: 70.7, cachePct: 66.7, reqPct: 33.3 },
		cn: { cache: 1000, req: 242, total: 1242, share: 29.3, cachePct: 80.5, reqPct: 19.5, geoReq: 242, learnedReq: 0 },
		other: { total: 0, share: 0 },
		found: { cnCache: 1000, cnRequest: 242, abroadCache: 2000, abroadRequest: 1000, other: 0 } },
	counters: {
		totals: { serverRequests: 0, queryTotal: 777777, lookup: 4242, hitFresh: 4000, hitStale: 0,
			forwardQuery: 5555, incompleteAlias: 0, expired: 0, insert: 0, entries: 4096,
			lazyStarted: 0, lazySuccess: 0, hostsHit: 0, hostsMiss: 0, reverseEntries: 0,
			queryError: 0, serverFailed: 0, forwardError: 0, forwardTimeout: 0,
			blackhole: 8895, reloadError: 0, cronError: 0, inflight: 0 },
		blocked: { ads: 8888, sec: 7, total: 8895, recorded: 8895, prom: 0 },
		upstreams: [ { name: 'mock-upstream', query: 5555, success: 5000,
			error: 5, latencyCount: 5000, latencySumMs: 10000 } ] } };
FOUR_TIER = false; THREE_TIER = false;   // single legacy cache locally; summary overrides it
const sData = await metricsView.load();
const sNode = metricsView.render(sData);
const sHost = document.createElement('div'); sHost.appendChild(sNode); document.body.appendChild(sHost);
const sOverview = Array.from(sHost.querySelectorAll('li[data-tab] a')).find(a => a.textContent.trim() === 'Overview');
if (sOverview) sOverview.click();
await sleep(250);
const sText = sHost.textContent;
check('stats_summary: browser renders backend cache口径 (CN lookup 4242, Abroad 9999)',
	sText.includes('4,242') && sText.includes('9,999'),
	sText.slice(sText.indexOf('Cache statistics'), sText.indexOf('Cache statistics') + 400));
// O6: the Counter / blocking / upstream panels must consume the same document
// instead of recomputing口径 from PROM_TEXT.
check('stats_summary: browser renders backend counters (777777 queries, 8895 blocked, mock upstream 5555)',
	sText.includes('777,777') && sText.includes('8,895') && sText.includes('mock-upstream') && sText.includes('5,555'),
	sText.slice(0, 500));
const sDonut = Array.from(sHost.querySelectorAll('.metric-panel'))
	.find(p => /Traffic destination/.test(p.querySelector('.metric-panel-title')?.textContent || ''))
	?.querySelector('.donut-center-value');
check('stats_summary: donut centre uses the backend region denominator',
	!!sDonut && sDonut.textContent.trim() === '4,242', sDonut && sDonut.textContent);
SUMMARY_FIXTURE = null;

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
