'use strict';

// Bridge STP/RSTP editor test.
//
// Loads bridges.js with a minimal DOM so the editor can be opened without a
// browser, then checks:
//   * the card badge names the protocol in effect (STP or RSTP);
//   * the protocol selector offers off/stp/rstp and disables RSTP when the
//     backend reports that ustp is not available;
//   * a chosen protocol is sent to flow.apply, and bridge priority is omitted
//     under RSTP (the daemon does not use it).

const fs = require('fs');
const path = require('path');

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
		tag, attrs: attrs || {}, style: {}, parentNode: null, textContent: '',
		children: children == null ? [] : (Array.isArray(children) ? children : [ children ]),
		listeners: {},
		addEventListener(type, fn) { node.listeners[type] = fn; },
		appendChild(child) {
			node.children.push(child);
			if (child && typeof child === 'object')
				child.parentNode = node;
		},
		querySelector(selector) {
			if (selector === 'input')
				return node.children.find((child) => child && child.tag === 'input') || null;

			const wanted = selector.replace(/^\./, '');

			return node.children.find((child) =>
				child && child.attrs &&
				(' ' + (child.attrs['class'] || '') + ' ').includes(' ' + wanted + ' ')) || null;
		}
	};

	if (!Array.isArray(node.children))
		node.children = [ node.children ];

	// Reflect the input attributes submit() reads as DOM properties.
	if (tag === 'input' && attrs) {
		if ('checked' in attrs)
			node.checked = attrs.checked != null;

		if ('value' in attrs)
			node.value = attrs.value;
	}

	return node;
}

global._ = translate;
global.E = E;

const documentStub = {
	head: { appendChild() {} },
	querySelector: () => null
};

const capabilitiesStub = {
	known: () => true,
	hasSwitch: () => true
};

const flowCalls = [];

function loadView() {
	const source = fs.readFileSync(
		path.join(__dirname, '../../htdocs/luci-static/resources/view/switch-manager/bridges.js'),
		'utf8');

	const factory = new Function('view', 'E', '_', 'L', 'document', 'api', 'helpers', 'dialog',
		'pending', 'flow', 'window', 'capabilities', 'notices', 'ethernet', 'live',
		'capabilityPanel', 'frontPanel', source);

	return factory({ extend: (o) => o }, E, translate,
		{ resource: (p) => '/luci-static/resources/' + p }, documentStub,
		{}, {}, dialogStub,
		{ banner: () => E('div', {}, []) },
		{ apply: (payload, close) => { flowCalls.push(payload); if (close) close(); } },
		{}, capabilitiesStub, {}, {}, {}, {}, {});
}

const dialogCalls = [];

const dialogStub = {
	open: (opts) => {
		dialogCalls.push(opts);
		return { close: () => {} };
	}
};

function walk(node, out) {
	out = out || [];

	if (node == null)
		return out;

	if (Array.isArray(node)) {
		node.forEach((n) => walk(n, out));
		return out;
	}

	if (typeof node === 'object' && node.tag) {
		out.push(node);

		if (Array.isArray(node.children))
			node.children.forEach((n) => walk(n, out));
	}

	return out;
}

function textOf(node) {
	let out = '';

	if (node == null)
		return out;

	if (Array.isArray(node))
		return node.map(textOf).join(' ');

	if (typeof node === 'object' && node.tag) {
		if (node.textContent)
			out += ' ' + String(node.textContent);

		if (Array.isArray(node.children))
			out += ' ' + node.children.map(textOf).join(' ');

		return out;
	}

	return ' ' + String(node);
}

function findText(rendered, text) {
	return walk(rendered).find((node) => textOf(node).trim() === text) || null;
}

function hasClass(node, name) {
	return node && node.attrs && (' ' + (node.attrs['class'] || '') + ' ').includes(' ' + name + ' ');
}

const advanced = {
	priority: 32768,
	forward_delay: 8,
	hello_time: 1,
	max_age: 10,
	ageing_time: 300,
	robustness: 2,
	query_interval: 12500
};

function fixture(caps) {
	return {
		status: { status: 'ok', data: { warnings: [], pending: null } },
		bridges: {
			status: 'ok',
			data: {
				advancedDefaults: advanced,
				bridges: [ {
					name: 'br-iot', up: true, vlanFiltering: false, management: false,
					stp: { enabled: true, protocol: 'rstp' },
					advanced: advanced, ports: [ 'eth2' ]
				} ]
			}
		},
		ports: { status: 'ok', data: { ports: [ { name: 'eth2', label: 'lan2' } ] } },
		devices: { status: 'ok', data: { devices: [], otherInterfaces: [] } },
		capabilities: caps
	};
}

function capabilities(state) {
	return {
		status: 'ok',
		data: {
			global: { rstp: { state: state } },
			bridges: { 'br-iot': { rstp: { state: state } } }
		}
	};
}

function openEditor(view, caps) {
	dialogCalls.length = 0;
	flowCalls.length = 0;

	const rendered = view.render(fixture(caps));
	const edit = walk(rendered).find((node) =>
		node.tag === 'button' && textOf(node).trim() === 'Edit');

	if (!edit || !edit.attrs.click)
		return { rendered, body: null, actions: [] };

	edit.attrs.click();

	return {
		rendered,
		body: dialogCalls.length ? dialogCalls[0].body : null,
		actions: dialogCalls.length ? (dialogCalls[0].actions || []) : []
	};
}

function applyButton(body, actions) {
	return walk([].concat(body || [], actions || [])).find((node) =>
		node.tag === 'button' && textOf(node).trim() === 'Apply changes');
}

let failures = 0;

function fail(message) {
	console.error('FAIL ' + message);
	failures++;
}

// ---- card badge ----
{
	const view = loadView();
	const rendered = view.render(fixture(capabilities('supported')));
	const flat = walk(rendered).map((n) => textOf(n)).join(' ');

	if (!flat.includes('Spanning tree: RSTP (802.1w)'))
		fail('card badge does not name RSTP');
}

// ---- editor: RSTP available ----
{
	const view = loadView();
	const { body, actions } = openEditor(view, capabilities('supported'));

	if (!body) {
		fail('editor did not open');
	}
	else {
		const select = walk(body).find((node) => hasClass(node, 'sm-stp-proto'));

		if (!select) {
			fail('protocol selector missing');
		}
		else {
			const values = select.children
				.filter((node) => node.tag === 'option')
				.map((node) => node.attrs.value);

			if (values.join(',') !== 'off,stp,rstp')
				fail('protocol options: ' + values.join(','));

			const rstpOption = select.children.find((node) => node.attrs.value === 'rstp');

			if (!rstpOption || rstpOption.attrs.disabled != null)
				fail('RSTP option disabled while ustp is available');

			const selected = select.children.find((node) => node.attrs.selected != null);

			if (!selected || selected.attrs.value !== 'rstp')
				fail('current protocol not preselected');

			// A browser derives the select value from the selected option.
			select.value = 'rstp';
		}

		// Choosing RSTP must omit bridge priority and send stp_proto.
		const button = applyButton(body, actions);

		if (!button || !button.listeners.click) {
			fail('apply button missing');
		}
		else {
			button.listeners.click();

			const payload = flowCalls[0] || {};

			if (payload.stp !== true)
				fail('payload stp not set');

			if (payload.stp_proto !== 'rstp')
				fail('payload stp_proto: ' + payload.stp_proto);

			if ('priority' in (payload.advanced || {}))
				fail('priority sent under RSTP');

			if (!('forward_delay' in (payload.advanced || {})))
				fail('other advanced values missing');
		}
	}
}

// ---- editor: RSTP unavailable ----
{
	const view = loadView();
	const { body } = openEditor(view, capabilities('unsupported'));
	const flat = body ? textOf(body) : '';

	if (!flat.includes('RSTP'))
		fail('editor does not mention RSTP');

	if (!/ustp/.test(flat))
		fail('editor does not explain why RSTP is unavailable');

	const select = body ? walk(body).find((node) => hasClass(node, 'sm-stp-proto')) : null;
	const rstpOption = select ? select.children.find((node) => node.attrs.value === 'rstp') : null;

	if (!rstpOption || rstpOption.attrs.disabled == null)
		fail('RSTP option enabled without ustp');
}

// ---- editor: STP keeps priority ----
{
	const view = loadView();
	const { body, actions } = openEditor(view, capabilities('supported'));
	const select = body ? walk(body).find((node) => hasClass(node, 'sm-stp-proto')) : null;

	if (select) {
		select.value = 'stp';

		const button = applyButton(body, actions);

		if (button && button.listeners.click) {
			button.listeners.click();

			const payload = flowCalls[0] || {};

			if (payload.stp_proto !== 'stp')
				fail('stp_proto for STP: ' + payload.stp_proto);

			if (!('priority' in (payload.advanced || {})))
				fail('priority missing for STP');
		}
	}
}

if (failures) {
	console.error('bridge stp: %d failure(s)', failures);
	process.exit(1);
}

console.log('bridge stp: OK');
