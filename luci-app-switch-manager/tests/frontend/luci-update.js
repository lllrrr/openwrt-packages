'use strict';

// Frontend test for the LuCI self-update card and its placement on the
// Backup & Upgrade page.

const fs = require('fs');
const path = require('path');
const assert = require('assert');

function translate(s) {
	return Object.assign(new String(s), {
		format: (...args) => {
			let i = 0;
			return String(s).replace(/%s/g, () => args[i++]);
		}
	});
}

function E(tag, attrs, children) {
	if (typeof attrs === 'function' || attrs == null || Array.isArray(attrs) || typeof attrs !== 'object')
		children = attrs, attrs = null;

	const node = {
		tag,
		attrs: attrs || {},
		children: [],
		style: {},
		listeners: {},
		textContent: '',
		disabled: !!(attrs && attrs.disabled),
		className: (attrs && attrs['class']) || '',
		addEventListener(type, fn) {
			(this.listeners[type] = this.listeners[type] || []).push(fn);
		},
		dispatch(type, ev) {
			const event = ev || { target: node, preventDefault() {}, stopPropagation() {} };
			(this.listeners[type] || []).forEach((fn) => fn(event));
		},
		click() {
			if (!node.disabled)
				node.dispatch('click');
		},
		appendChild(child) {
			node.children.push(child);
			return child;
		},
		removeChild(child) {
			const index = node.children.indexOf(child);
			if (index >= 0)
				node.children.splice(index, 1);
		},
		setAttribute(name, value) { node.attrs[name] = value; },
		getAttribute(name) { return node.attrs[name] == null ? null : node.attrs[name]; },
		focus() {},
		isConnected: true,
		getClientRects() { return []; },
		querySelectorAll() { return []; },
		contains() { return false; }
	};

	if (attrs && typeof attrs.click === 'function')
		node.addEventListener('click', attrs.click);

	if (Array.isArray(children))
		children.forEach((child) => node.appendChild(child));
	else if (children != null)
		node.appendChild(children);

	return node;
}

function flatten(node, out) {
	out = out || [];

	if (node == null)
		return out;

	if (Array.isArray(node)) {
		node.forEach((child) => flatten(child, out));
		return out;
	}

	if (typeof node === 'object' && node.tag) {
		if (node.textContent)
			out.push(String(node.textContent));
		if (node.children && node.children.length)
			flatten(node.children, out);
		return out;
	}

	out.push(String(node));
	return out;
}

function find(node, predicate, out) {
	out = out || [];

	if (node == null)
		return out;

	if (Array.isArray(node)) {
		node.forEach((child) => find(child, predicate, out));
		return out;
	}

	if (typeof node === 'object' && node.tag) {
		if (predicate(node))
			out.push(node);
		if (node.children)
			find(node.children, predicate, out);
	}

	return out;
}

function hasClass(node, name) {
	return String((node.attrs && node.attrs['class']) || '').split(/\s+/).includes(name);
}

function byClass(nodes, name) {
	return find(nodes, (node) => hasClass(node, name));
}

function waitTick() {
	return new Promise((resolve) => setTimeout(resolve, 0));
}

function loadUpdate(execImpl, dialogStub, windowStub) {
	const source = fs.readFileSync(
		path.join(__dirname, '../../htdocs/luci-static/resources/switch-manager/js/update.js'),
		'utf8').replace("'@@PKG_VERSION@@'", "'1.7.0-r1'");

	const calls = [];
	const fsStub = {
		exec(command, args) {
			calls.push({ command, args: args.slice() });
			return execImpl(command, args);
		}
	};
	const windowStubValue = windowStub || {
		timeouts: [],
		reloads: 0,
		setTimeout(fn, ms) { this.timeouts.push({ fn, ms }); },
		location: { reload() { windowStubValue.reloads++; } }
	};

	const mod = new Function('baseclass', 'fs', 'dialog', 'E', '_', 'window', source)(
		{ extend: (o) => o }, fsStub, dialogStub || { open: () => ({ close() {} }) },
		E, translate, windowStubValue);

	return { mod, calls, window: windowStubValue };
}

function okResponse(latest) {
	return { code: 0, stdout: `OK\nPM=apk\nLATEST=${latest}\nI18N=0\n` };
}

function errResponse(error, detail, latest) {
	let stdout = `ERROR=${error}\n`;
	if (detail)
		stdout += `DETAIL=${detail}\n`;
	if (latest)
		stdout += `LATEST=${latest}\n`;
	return { code: 1, stdout };
}

function makeDialogStub() {
	const dialog = {
		last: null,
		open(options) {
			const opened = {
				options,
				closed: false,
				close() {
					if (opened.closed)
						return;
					opened.closed = true;
					if (options.onClose)
						options.onClose();
				}
			};
			dialog.last = opened;
			return opened;
		}
	};
	return dialog;
}

async function run() {
	// Version helpers.
	{
		const { mod } = loadUpdate(() => Promise.resolve(okResponse('1.7.0-r1')));
		assert.deepStrictEqual(mod.parseVersion('1.7.0-r1'), [ 1, 7, 0, 1 ]);
		assert.deepStrictEqual(mod.parseVersion('v2.0.1'), [ 2, 0, 1, 0 ]);
		assert.strictEqual(mod.parseVersion('bad'), null);
		assert.strictEqual(mod.compareVersion('1.8.0', '1.7.0-r1') > 0, true);
		assert.strictEqual(mod.compareVersion('1.7.0-r1', '1.7.0') > 0, true);
		assert.strictEqual(mod.compareVersion('1.7.0-r1', '1.7.0-r1'), 0);
		assert.strictEqual(mod.compareVersion('1.6.9', '1.7.0') < 0, true);
	}

	// Line protocol parsing.
	{
		const { mod } = loadUpdate(() => Promise.resolve(okResponse('1.7.0-r1')));
		const ok = mod.parseResponse('OK\nPM=apk\nLATEST=1.8.0-r1\nI18N=1\n', 0);
		assert.strictEqual(ok.ok, true);
		assert.strictEqual(ok.data.pm, 'apk');
		assert.strictEqual(ok.data.latest, '1.8.0-r1');
		assert.strictEqual(ok.data.i18nInstalled, true);

		const failed = mod.parseResponse('ERROR=network\nDETAIL=timeout\n', 1);
		assert.strictEqual(failed.ok, false);
		assert.strictEqual(failed.error, 'network');
		assert.strictEqual(failed.detail, 'timeout');

		const downgrade = mod.parseResponse('ERROR=downgrade_required\nLATEST=1.6.0-r1\n', 1);
		assert.strictEqual(downgrade.error, 'downgrade_required');
		assert.strictEqual(downgrade.latest, '1.6.0-r1');
	}

	// Invalid versions are rejected before running the helper.
	{
		const { mod, calls } = loadUpdate(() => Promise.resolve(okResponse('1.8.0')));
		const result = await mod.install('not-a-version');
		assert.strictEqual(result.ok, false);
		assert.strictEqual(result.error, 'invalid_version');
		assert.strictEqual(calls.length, 0);
		const downgrade = await mod.reinstall('1.0.0; rm -rf /', true);
		assert.strictEqual(downgrade.error, 'invalid_version');
		assert.strictEqual(calls.length, 0);
	}

	// Check invokes the helper directly without a shell wrapper.
	{
		const { mod, calls } = loadUpdate(() => Promise.resolve(okResponse('1.8.0-r1')));
		const result = await mod.check();
		assert.strictEqual(result.ok, true);
		assert.deepStrictEqual(calls, [ {
			command: '/usr/libexec/switch-manager-update',
			args: [ 'check' ]
		} ]);
	}

	// Initial render.
	{
		const { mod } = loadUpdate(() => Promise.resolve(okResponse('1.7.0-r1')));
		const nodes = mod.build();
		const text = flatten(nodes).join(' ');
		for (const expected of [
			'LuCI Update', 'Installed version', '1.7.0-r1', 'Latest version',
			'Project URL', 'https://github.com/Arthur97172/luci-app-switch-manager',
			'Check update', 'Install update'
		]) {
			assert.ok(text.includes(expected), `initial render missing ${expected}`);
		}
		const installBtn = byClass(nodes, 'sm-update-btn-install')[0];
		const checkBtn = byClass(nodes, 'sm-update-btn-check')[0];
		assert.strictEqual(installBtn.disabled, true);
		assert.strictEqual(checkBtn.disabled, false);
	}

	// Check finds a newer release, then install runs and schedules a reload.
	{
		const dialog = makeDialogStub();
		const { mod, calls, window: win } = loadUpdate(() => Promise.resolve(okResponse('1.8.0-r1')), dialog);
		const nodes = mod.build();
		const checkBtn = byClass(nodes, 'sm-update-btn-check')[0];
		const installBtn = byClass(nodes, 'sm-update-btn-install')[0];
		const latest = byClass(nodes, 'sm-update-latest')[0];
		const status = byClass(nodes, 'sm-update-status')[0];

		checkBtn.click();
		assert.strictEqual(status.textContent, 'Checking for update…');
		assert.strictEqual(checkBtn.disabled, true);
		await waitTick();
		assert.strictEqual(latest.textContent, '1.8.0-r1');
		assert.strictEqual(status.textContent, 'Update available');
		assert.strictEqual(checkBtn.disabled, false);
		assert.strictEqual(installBtn.disabled, false);

		installBtn.click();
		assert.strictEqual(status.textContent, 'Updating…');
		await waitTick();
		assert.strictEqual(status.textContent, 'Update installed — reloading…');
		assert.deepStrictEqual(calls[1], {
			command: '/usr/libexec/switch-manager-update',
			args: [ 'install', '1.7.0-r1' ]
		});
		assert.strictEqual(win.timeouts.length, 1);
		assert.strictEqual(win.timeouts[0].ms, 1200);
		win.timeouts[0].fn();
		assert.strictEqual(win.reloads, 1);
	}

	// Already up to date: install still allows a reinstall.
	{
		const { mod, calls } = loadUpdate(() => Promise.resolve(okResponse('1.7.0-r1')));
		const nodes = mod.build();
		const checkBtn = byClass(nodes, 'sm-update-btn-check')[0];
		const installBtn = byClass(nodes, 'sm-update-btn-install')[0];
		const status = byClass(nodes, 'sm-update-status')[0];

		checkBtn.click();
		await waitTick();
		assert.strictEqual(status.textContent, 'Already up to date');
		assert.strictEqual(installBtn.disabled, false);

		installBtn.click();
		await waitTick();
		assert.deepStrictEqual(calls[1].args, [ 'reinstall', '1.7.0-r1', '0' ]);
	}

	// Network error is shown and keeps install disabled.
	{
		const { mod } = loadUpdate(() => Promise.resolve(errResponse('network', 'timeout')));
		const nodes = mod.build();
		const checkBtn = byClass(nodes, 'sm-update-btn-check')[0];
		const installBtn = byClass(nodes, 'sm-update-btn-install')[0];
		const status = byClass(nodes, 'sm-update-status')[0];

		checkBtn.click();
		await waitTick();
		assert.strictEqual(status.textContent, 'Error: Unable to reach GitHub — timeout');
		assert.strictEqual(checkBtn.disabled, false);
		assert.strictEqual(installBtn.disabled, true);
	}

	// A newer installed version asks before downgrading; continuing calls
	// reinstall with allow-downgrade.
	{
		const dialog = makeDialogStub();
		let execCount = 0;
		const { mod, calls } = loadUpdate(() => {
			execCount++;
			if (execCount === 1)
				return Promise.resolve(okResponse('1.6.0-r1'));
			if (execCount === 2)
				return Promise.resolve(errResponse('downgrade_required', '', '1.6.0-r1'));
			return Promise.resolve(okResponse('1.6.0-r1'));
		}, dialog);
		const nodes = mod.build();
		const checkBtn = byClass(nodes, 'sm-update-btn-check')[0];
		const installBtn = byClass(nodes, 'sm-update-btn-install')[0];

		checkBtn.click();
		await waitTick();
		installBtn.click();
		await waitTick();
		assert.ok(dialog.last, 'downgrade dialog should open');
		assert.ok(String(dialog.last.options.title).includes('Downgrade and reinstall'));
		assert.strictEqual(calls[1].args[2], '0');

		const continueBtn = find(dialog.last.options.actions,
			(node) => flatten(node).join('').includes('Continue'))[0];
		continueBtn.click();
		await waitTick();
		assert.strictEqual(calls[2].args[2], '1');
		assert.strictEqual(flatten(nodes).join(' ').includes('Update installed — reloading…'), true);
	}

	// Cancelling the downgrade clears the status and does not reinstall.
	{
		const dialog = makeDialogStub();
		let execCount = 0;
		const { mod, calls } = loadUpdate(() => {
			execCount++;
			if (execCount === 1)
				return Promise.resolve(okResponse('1.6.0-r1'));
			return Promise.resolve(errResponse('downgrade_required', '', '1.6.0-r1'));
		}, dialog);
		const nodes = mod.build();
		const checkBtn = byClass(nodes, 'sm-update-btn-check')[0];
		const installBtn = byClass(nodes, 'sm-update-btn-install')[0];
		const status = byClass(nodes, 'sm-update-status')[0];

		checkBtn.click();
		await waitTick();
		installBtn.click();
		await waitTick();
		const cancelBtn = find(dialog.last.options.actions,
			(node) => flatten(node).join('').includes('Cancel'))[0];
		cancelBtn.click();
		await waitTick();
		assert.strictEqual(calls.length, 2);
		assert.strictEqual(status.textContent, '');
	}

	// Install failure re-enables the controls.
	{
		let execCount = 0;
		const { mod } = loadUpdate(() => {
			execCount++;
			if (execCount === 1)
				return Promise.resolve(okResponse('1.8.0-r1'));
			return Promise.resolve(errResponse('checksum_failed', 'package.apk'));
		});
		const nodes = mod.build();
		const checkBtn = byClass(nodes, 'sm-update-btn-check')[0];
		const installBtn = byClass(nodes, 'sm-update-btn-install')[0];
		const status = byClass(nodes, 'sm-update-status')[0];

		checkBtn.click();
		await waitTick();
		installBtn.click();
		await waitTick();
		assert.strictEqual(status.textContent, 'Error: Checksum verification failed — package.apk');
		assert.strictEqual(checkBtn.disabled, false);
		assert.strictEqual(installBtn.disabled, false);
	}

	// The Backup & Upgrade view puts the update card above the configuration
	// backup list and uses the renamed title.
	{
		const viewSource = fs.readFileSync(
			path.join(__dirname, '../../htdocs/luci-static/resources/view/switch-manager/backups.js'), 'utf8');
		const viewFactory = new Function('view', 'E', '_', 'L', 'document', 'api',
			'backups', 'pending', 'update', 'window', viewSource);
		const updateStub = {
			build: () => [
				E('h3', { 'class': 'sm-section-title' }, 'LuCI Update'),
				E('div', { 'class': 'sm-card sm-update-card' }, 'update card')
			]
		};
		const backupsStub = {
			build: () => [
				E('h3', { 'class': 'sm-section-title' }, 'Configuration backups'),
				E('div', { 'class': 'sm-card sm-backup-card' }, 'backup card')
			]
		};
		const view = viewFactory({ extend: (o) => o }, E, translate,
			{ resource: (p) => '/luci-static/resources/' + p },
			{ head: { appendChild() {} }, querySelector: () => null },
			{ status: () => Promise.resolve(null) },
			backupsStub, { banner: () => E('div') }, updateStub,
			{ location: { reload() {} } });
		const rendered = view.render({
			status: { status: 'ok', data: { pending: null } },
			backups: { status: 'ok', data: { backups: [] } }
		});
		const text = flatten(rendered).join(' ');
		assert.ok(text.includes('Backup & Upgrade'), 'page title should be renamed');
		assert.ok(!text.includes('Backup Management'), 'old title should be gone');
		const updateAt = text.indexOf('LuCI Update');
		const backupsAt = text.indexOf('Configuration backups');
		assert.ok(updateAt >= 0 && backupsAt >= 0 && updateAt < backupsAt,
			'LuCI Update should appear above Configuration backups');
	}

	// Menu and ACL metadata.
	{
		const menu = JSON.parse(fs.readFileSync(
			path.join(__dirname, '../../root/usr/share/luci/menu.d/luci-app-switch-manager.json'), 'utf8'));
		assert.strictEqual(menu['admin/network/switch-manager/backups'].title, 'Backup & Upgrade');
		const acl = JSON.parse(fs.readFileSync(
			path.join(__dirname, '../../root/usr/share/rpcd/acl.d/luci-app-switch-manager.json'), 'utf8'));
		const entry = acl['luci-app-switch-manager'];
		assert.deepStrictEqual(entry.read.file['/usr/libexec/switch-manager-update'], [ 'exec' ]);
		assert.deepStrictEqual(entry.write.file['/usr/libexec/switch-manager-update'], [ 'exec' ]);
		assert.ok(entry.read.ubus.file.includes('exec'));
		assert.ok(entry.write.ubus.file.includes('exec'));
	}

	console.log('luci update: OK');
}

run().catch((err) => {
	console.error('FAIL luci update:', err && err.stack ? err.stack : err);
	process.exitCode = 1;
});
