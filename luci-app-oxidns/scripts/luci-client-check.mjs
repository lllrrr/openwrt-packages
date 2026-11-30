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
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RES = '/luci-static/resources';
const VIEWS = path.join(HERE, '..', 'htdocs', 'luci-static', 'resources', 'view', 'oxidns');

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

function ubusReply(obj, method) {
	switch (`${obj}.${method}`) {
	case 'session.access': return { access: true };
	case 'session.login': return { ubus_rpc_session: 'x', timeout: 300, expires: 9999999999 };
	case 'luci.getFeatures': return {};
	case 'luci.oxidns.settings_read': return settings;
	case 'luci.oxidns.credentials_status': return credentials;
	case 'luci.oxidns.credentials_generate': return GENERATED;
	case 'luci.oxidns.credentials_reveal': return GENERATED;
	case 'luci.oxidns.settings_save': return Object.assign({}, settings, { download_proxy_set: true, github_token_set: true });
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
			calls.push([p[1], p[2]]);
			return { jsonrpc: '2.0', id: r.id, result: [0, ubusReply(p[1], p[2])] };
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
	const m = await openDialog(genBtn, 'Save these credentials now');
	check('generate dialog opened', !!m);
	const genPw = m && m.querySelector('#oxidns-generated-password');
	check('generated password input rendered', !!genPw);
	if (genPw) {
		assertMaskedRow('generated password', genPw, GENERATED.password);
		const genUser = m.querySelector('#oxidns-generated-user');
		check('generated username stays plain text', !!genUser && genUser.type === 'text',
			genUser && genUser.type);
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
	const shownPw = m && m.querySelector('#oxidns-revealed-password');
	check('revealed password input rendered', !!shownPw);
	if (shownPw) {
		assertMaskedRow('revealed password', shownPw, GENERATED.password);
		check('revealed password stays readonly', !!shownPw.getAttribute('readonly'));
		const group = shownPw.closest('.control-group');
		const reveal = group && group.children[1];
		if (reveal) {
			reveal.click();
			check('unmasking a revealed password keeps it readonly',
				shownPw.type === 'text' && !!shownPw.getAttribute('readonly'),
				`${shownPw.type} / readonly=${shownPw.getAttribute('readonly')}`);
			reveal.click();
		}
	}
	ui.hideModal();
	await sleep(100);
}

const failed = results.filter(r => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length)
	for (const f of failed) console.log(' -', f.name, f.detail || '');

window.close();
process.exit(failed.length ? 1 : 0);
