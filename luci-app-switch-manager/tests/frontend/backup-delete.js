'use strict';

// Frontend test for deleting configuration backups and rollback snapshots
// from the Backup & Upgrade page.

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

	// Setting textContent, including clearing it to '', replaces children like
	// a real DOM node.
	let textContent = '';
	Object.defineProperty(node, 'textContent', {
		get() { return textContent; },
		set(value) {
			textContent = value == null ? '' : String(value);
			node.children.length = 0;
		}
	});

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

function textOf(node) {
	return flatten(node).join('');
}

function findButton(nodes, label) {
	return find(nodes, (node) => node.tag === 'button' && textOf(node) === label)[0];
}

function waitTick() {
	return new Promise((resolve) => setTimeout(resolve, 0));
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

function loadBackups(deleteImpl, dialog) {
	const source = fs.readFileSync(
		path.join(__dirname, '../../htdocs/luci-static/resources/switch-manager/js/backups.js'),
		'utf8');

	const calls = [];
	const api = {
		deleteBackup(name) {
			calls.push({ method: 'deleteBackup', name });
			return deleteImpl(name);
		},
		restoreBackup(name, timeout) {
			calls.push({ method: 'restoreBackup', name, timeout });
			return Promise.resolve({ status: 'ok', data: { ok: true } });
		},
		backupConfig() {
			calls.push({ method: 'backupConfig' });
			return Promise.resolve({ status: 'ok', data: { ok: true } });
		},
		backups() {
			calls.push({ method: 'getBackups' });
			return Promise.resolve({ status: 'ok', data: { backups: [] } });
		}
	};
	const helpers = {
		formatBytes: (n) => String(n) + ' B'
	};
	const flow = {
		errorText: (reply) => {
			if (!reply)
				return 'Unable to reach the backend.';
			if (reply.code === 'config.backup_in_use')
				return 'The rollback snapshot is in use by a pending configuration change.';
			return 'The backup could not be deleted.';
		}
	};

	const mod = new Function('baseclass', 'api', 'helpers', 'flow', 'dialog', 'E', '_', source)(
		{ extend: (o) => o }, api, helpers, flow, dialog, E, translate);

	return { mod, calls };
}

const MANUAL = { name: 'network.manual-1000', size: 128, timestamp: 1000, automatic: false };
const AUTO = { name: 'network.backup', size: 64, timestamp: 2000, automatic: true };

function response(ok, code) {
	if (ok)
		return Promise.resolve({ status: 'ok', data: { ok: true, name: MANUAL.name } });
	return Promise.resolve({
		status: 'ubus-error',
		code: code || 'config.backup_delete_failed',
		message: 'failed'
	});
}

async function run() {
	// Both rows list Restore first and Delete after it.
	{
		const dialog = makeDialogStub();
		const { mod, calls } = loadBackups(() => response(true), dialog);
		const nodes = mod.build({ backups: [ MANUAL, AUTO ] }, () => {});
		const rows = byClass(nodes, 'sm-backup-row');

		assert.strictEqual(rows.length, 2);
		for (const row of rows) {
			const actions = byClass(row, 'sm-backup-actions')[0];
			assert.ok(actions, 'row should have an action group');
			assert.strictEqual(actions.children.length, 2);
			assert.strictEqual(textOf(actions.children[0]), 'Restore');
			assert.strictEqual(textOf(actions.children[1]), 'Delete');
			assert.ok(hasClass(actions.children[1], 'cbi-button-negative'),
				'delete action should be styled as destructive');
		}

		const text = flatten(nodes).join(' ');
		assert.ok(text.includes('Manual backup'));
		assert.ok(text.includes('Rollback snapshot'));
		assert.ok(text.includes('network.manual-1000'));
		assert.ok(text.includes('network.backup'));
		assert.strictEqual(calls.length, 0);
	}

	// Delete opens a confirmation dialog; Cancel leaves the backup untouched.
	{
		const dialog = makeDialogStub();
		const { mod, calls } = loadBackups(() => response(true), dialog);
		const nodes = mod.build({ backups: [ MANUAL, AUTO ] }, () => {});
		const firstRow = byClass(nodes, 'sm-backup-row')[0];

		findButton(firstRow, 'Delete').click();
		assert.ok(dialog.last, 'delete dialog should open');
		assert.strictEqual(String(dialog.last.options.title), 'Delete this backup?');
		assert.ok(flatten(dialog.last.options.body).join(' ').includes(
			'Deleting this backup permanently removes the saved configuration. This cannot be undone.'));
		assert.deepStrictEqual(dialog.last.options.actions.map(textOf), [ 'Cancel', 'Delete' ]);
		assert.strictEqual(calls.length, 0, 'opening the dialog must not delete anything');

		findButton(dialog.last.options.actions, 'Cancel').click();
		assert.strictEqual(dialog.last.closed, true);
		await waitTick();
		assert.strictEqual(calls.length, 0);
		assert.strictEqual(byClass(nodes, 'sm-backup-row').length, 2);
	}

	// Confirming calls deleteBackup with the row's name, removes only that row
	// and reports success.
	{
		const dialog = makeDialogStub();
		const { mod, calls } = loadBackups(() => response(true), dialog);
		const nodes = mod.build({ backups: [ MANUAL, AUTO ] }, () => {});
		const firstRow = byClass(nodes, 'sm-backup-row')[0];

		findButton(firstRow, 'Delete').click();
		const confirm = findButton(dialog.last.options.actions, 'Delete');
		confirm.click();
		assert.strictEqual(confirm.disabled, true, 'confirm should lock while the RPC runs');
		await waitTick();

		assert.deepStrictEqual(calls, [ { method: 'deleteBackup', name: MANUAL.name } ]);
		assert.strictEqual(dialog.last.closed, true);
		const rows = byClass(nodes, 'sm-backup-row');
		assert.strictEqual(rows.length, 1);
		assert.ok(flatten(rows[0]).join(' ').includes(AUTO.name));
		assert.ok(!flatten(nodes).join(' ').includes(MANUAL.name));
		assert.strictEqual(byClass(nodes, 'sm-backup-status')[0].textContent, 'Backup deleted.');
	}

	// Deleting the last remaining backup shows the empty state.
	{
		const dialog = makeDialogStub();
		const { mod } = loadBackups(() => response(true), dialog);
		const nodes = mod.build({ backups: [ MANUAL ] }, () => {});

		findButton(byClass(nodes, 'sm-backup-row')[0], 'Delete').click();
		findButton(dialog.last.options.actions, 'Delete').click();
		await waitTick();

		assert.strictEqual(byClass(nodes, 'sm-backup-row').length, 0);
		assert.ok(flatten(nodes).join(' ').includes('No backup yet.'));
		assert.strictEqual(byClass(nodes, 'sm-backup-status')[0].textContent, 'Backup deleted.');
	}

	// A backend error keeps the dialog open, re-enables its actions and shows
	// the translated error.
	{
		const dialog = makeDialogStub();
		const { mod, calls } = loadBackups(() => response(false, 'config.backup_in_use'), dialog);
		const nodes = mod.build({ backups: [ AUTO ] }, () => {});

		findButton(byClass(nodes, 'sm-backup-row')[0], 'Delete').click();
		const confirm = findButton(dialog.last.options.actions, 'Delete');
		confirm.click();
		await waitTick();

		assert.strictEqual(calls.length, 1);
		assert.strictEqual(dialog.last.closed, false);
		assert.strictEqual(byClass(nodes, 'sm-backup-row').length, 1);
		const errorNode = byClass(dialog.last.options.body, 'sm-dialog-error')[0];
		assert.strictEqual(errorNode.textContent,
			'The rollback snapshot is in use by a pending configuration change.');
		assert.strictEqual(errorNode.style.display, '');
		assert.strictEqual(confirm.disabled, false);
		assert.strictEqual(findButton(dialog.last.options.actions, 'Cancel').disabled, false);
		assert.strictEqual(byClass(nodes, 'sm-backup-status')[0].textContent, '');
	}

	// A rejected call is reported as a backend reachability error.
	{
		const dialog = makeDialogStub();
		const { mod } = loadBackups(() => Promise.reject(new Error('offline')), dialog);
		const nodes = mod.build({ backups: [ MANUAL ] }, () => {});

		findButton(byClass(nodes, 'sm-backup-row')[0], 'Delete').click();
		const confirm = findButton(dialog.last.options.actions, 'Delete');
		confirm.click();
		await waitTick();

		assert.strictEqual(dialog.last.closed, false);
		const errorNode = byClass(dialog.last.options.body, 'sm-dialog-error')[0];
		assert.strictEqual(errorNode.textContent, 'Unable to reach the backend.');
		assert.strictEqual(confirm.disabled, false);
		assert.strictEqual(byClass(nodes, 'sm-backup-row').length, 1);
	}

	// API, ACL and RPC wiring.
	{
		const apiSource = fs.readFileSync(
			path.join(__dirname, '../../htdocs/luci-static/resources/switch-manager/js/api.js'), 'utf8');
		assert.ok(apiSource.includes("deleteBackup: declare('deleteBackup', [ 'name' ])"));

		const acl = JSON.parse(fs.readFileSync(
			path.join(__dirname, '../../root/usr/share/rpcd/acl.d/luci-app-switch-manager.json'), 'utf8'));
		const entry = acl['luci-app-switch-manager'];
		assert.ok(entry.write.ubus['switch-manager'].includes('deleteBackup'));
		assert.ok(!entry.read.ubus['switch-manager'].includes('deleteBackup'),
			'deleteBackup must not be granted to read-only callers');

		const rpcSource = fs.readFileSync(
			path.join(__dirname, '../../root/usr/share/ucode/switch-manager/rpc.uc'), 'utf8');
		assert.ok(rpcSource.includes('deleteBackup:'));
		assert.ok(rpcSource.includes('config.delete_backup(request.args?.name)'));
	}

	console.log('backup delete: OK');
}

run().catch((err) => {
	console.error('FAIL backup delete:', err && err.stack ? err.stack : err);
	process.exitCode = 1;
});
