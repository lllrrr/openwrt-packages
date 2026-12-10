'use strict';

// Flow confirmation test. On a board without SQM the backend cannot report an
// affected interface, so the frontend branch is covered here with a stubbed
// API.
//
// The apply flow has three steps and each one must be exercised in order:
//   1. validate returns the planned changes -> preview, nothing written
//   2. SQM reports an affected interface -> warning, nothing written
//   3. the acknowledged click -> applyConfig, close, reload
//
// The test also covers the affected-change-without-SQM path, which needs the
// preview and the apply click but no SQM acknowledgement.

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

// Minimal DOM: enough for flow.js to insert and find the preview panel above
// the error node. LuCI's E() global is supplied by this harness.
function E(tag, attrs, children) {
	if (typeof attrs === 'function' || attrs == null || Array.isArray(attrs) || typeof attrs !== 'object')
		children = attrs, attrs = null;

	const node = {
		tag, attrs: attrs || {}, style: {}, parentNode: null, textContent: '',
		children: children == null ? [] : (Array.isArray(children) ? children : [ children ]),
		appendChild(child) {
			node.children.push(child);
			if (child && typeof child === 'object')
				child.parentNode = node;
		}
	};

	return node;
}

function container() {
	const node = {
		children: [],
		querySelector(selector) {
			const wanted = selector.replace(/^\./, '');

			return node.children.find((child) =>
				child && child.attrs &&
				(' ' + (child.attrs['class'] || '') + ' ').includes(' ' + wanted + ' ')) || null;
		},
		insertBefore(child, reference) {
			const at = node.children.indexOf(reference);

			if (at < 0)
				node.children.push(child);
			else
				node.children.splice(at, 0, child);

			child.parentNode = node;
			return child;
		},
		appendChild(child) {
			node.children.push(child);
			child.parentNode = node;
			return child;
		}
	};

	return node;
}

function render(node) {
	if (node == null)
		return '';

	if (Array.isArray(node))
		return node.map(render).join(' ');

	if (typeof node === 'object' && node.tag) {
		let out = node.textContent ? String(node.textContent) : '';

		if (Array.isArray(node.children))
			out += ' ' + node.children.map(render).join(' ');

		return out;
	}

	return String(node);
}

global._ = translate;
global.E = E;

function button(label, className) {
	const attrs = { 'class': className };
	const node = {
		className,
		textContent: label,
		disabled: false,
		getAttribute: (name) => (name in attrs ? attrs[name] : null),
		setAttribute: (name, value) => { attrs[name] = String(value); },
		removeAttribute: (name) => { delete attrs[name]; }
	};
	return node;
}

const calls = { validate: 0, apply: 0, closed: 0, reloaded: 0 };
let replyData = {
	ok: true,
	changes: [ { section: 'network', option: 'proto', from: 'dhcp', to: 'static' } ],
	sqm: { affected: true, interfaces: [ 'wan' ] }
};

const api = {
	validateConfig: () => {
		calls.validate++;
		return Promise.resolve({ status: 'ok', api: 1, data: replyData });
	},
	applyConfig: () => {
		calls.apply++;
		return Promise.resolve({ status: 'ok', api: 1, data: { ok: true } });
	}
};

global.window = { location: { reload: () => { calls.reloaded++; } } };

const source = fs.readFileSync(
	path.join(__dirname, '../../htdocs/luci-static/resources/switch-manager/js/flow.js'), 'utf8');
const flow = new Function('baseclass', 'api', '_', 'window', source)(
	{ extend: (o) => Object.assign({}, o) }, api, translate, global.window);

function payload() {
	return { action: 'vlan.sync', device: 'br-lan', members: '[]' };
}

function fixture() {
	const body = container();
	const errorNode = { style: {}, textContent: '', parentNode: body };

	body.appendChild(errorNode);

	return { body, errorNode };
}

async function run() {
	let failed = 0;
	const fail = (message) => { console.error('FAIL ' + message); failed++; };

	// Step 1: the first click only previews.
	let { body, errorNode } = fixture();
	const primary = button('Apply changes', 'btn cbi-button cbi-button-action');
	const cancel = button('Cancel', 'btn cbi-button cbi-button-reset');

	await flow.apply(payload(), () => { calls.closed++; }, errorNode, [ primary, cancel ]);

	if (calls.validate !== 1) fail('validate not called once');
	if (calls.apply !== 0) fail('applied before preview acknowledgement');
	if (String(primary.textContent) !== 'Confirm and apply') fail('primary label after preview: ' + primary.textContent);
	if (primary.disabled) fail('primary stayed disabled after preview');
	if (String(primary.getAttribute('data-sm-preview')) !== '1') fail('preview marker missing');

	const preview = body.querySelector('.sm-change-preview');
	if (!preview) fail('preview panel missing');
	else if (!render(preview).includes('Changes to apply')) fail('preview title missing');

	// Step 2: the configuration is previewed; SQM now needs an acknowledgement.
	await flow.apply(payload(), () => { calls.closed++; }, errorNode, [ primary, cancel ]);

	if (calls.apply !== 0) fail('applied before SQM acknowledgement');
	if (String(primary.textContent) !== 'Apply anyway') fail('primary label after SQM warning: ' + primary.textContent);
	if (String(primary.getAttribute('data-sqm-ack')) !== '1') fail('SQM acknowledgement marker missing');
	if (!String(errorNode.textContent).includes('wan')) fail('warning does not name the interface');
	if (String(errorNode.style.display) === 'none') fail('SQM warning hidden');
	if (primary.disabled) fail('primary stayed disabled after SQM warning');

	// Step 3: the acknowledged click applies.
	await flow.apply(payload(), () => { calls.closed++; }, errorNode, [ primary, cancel ]);

	if (calls.apply !== 1) fail('did not apply after acknowledgement: ' + calls.apply);
	if (!primary.disabled) fail('buttons not disabled while applying');
	if (calls.closed !== 1) fail('did not close after apply');
	if (calls.reloaded !== 1) fail('did not reload after apply');

	// Unaffected change: preview then apply, with no SQM acknowledgement.
	replyData = {
		ok: true,
		changes: [ { section: 'network', option: 'proto', from: 'dhcp', to: 'static' } ],
		sqm: { affected: false, interfaces: [] }
	};
	({ body, errorNode } = fixture());
	const clean = button('Apply changes', 'btn cbi-button cbi-button-action');

	await flow.apply(payload(), () => { calls.closed++; }, errorNode, [ clean, cancel ]);

	if (calls.apply !== 1) fail('unaffected change applied on first click');
	if (String(clean.textContent) !== 'Confirm and apply') fail('unaffected preview label: ' + clean.textContent);
	if (clean.getAttribute('data-sqm-ack') !== null) fail('SQM marker on unaffected change');

	await flow.apply(payload(), () => { calls.closed++; }, errorNode, [ clean, cancel ]);

	if (calls.apply !== 2) fail('unaffected change did not apply on second click');
	if (calls.closed !== 2) fail('unaffected change did not close');
	if (clean.getAttribute('data-sqm-ack') !== null) fail('SQM marker after unaffected apply');

	// No planned changes: report it and do not arm the apply path.
	replyData = { ok: true, changes: [], sqm: null };
	({ body, errorNode } = fixture());
	const none = button('Apply changes', 'btn cbi-button cbi-button-action');

	await flow.apply(payload(), () => { calls.closed++; }, errorNode, [ none, cancel ]);

	if (calls.apply !== 2) fail('applied with no changes');
	if (String(none.textContent) !== 'Apply changes') fail('label changed with no changes');
	if (!String(errorNode.textContent).includes('No configuration changes')) fail('no-change notice missing');

	// Backend error: the localized message replaces the preview and the
	// buttons come back.
	replyData = { ok: false };
	const failing = {
		validateConfig: () => Promise.resolve({ status: 'ok', api: 1,
			data: { ok: false }, error: { code: 'vlan.duplicate' } }),
		applyConfig: api.applyConfig
	};
	const flow2 = new Function('baseclass', 'api', '_', 'window', source)(
		{ extend: (o) => Object.assign({}, o) }, failing, translate, global.window);
	({ body, errorNode } = fixture());
	const errored = button('Apply changes', 'btn cbi-button cbi-button-action');

	await flow2.apply(payload(), () => { calls.closed++; }, errorNode, [ errored, cancel ]);

	if (!String(errorNode.textContent).includes('already used')) fail('error message not localized');
	if (errored.disabled) fail('buttons stayed disabled after error');

	// The STP protocol travels with the payload: validate and apply must
	// receive it in the position rpc.declare maps to the stp_proto argument.
	{
		const seen = [];
		const capturing = {
			validateConfig: (...args) => {
				seen.push(args);
				return Promise.resolve({ status: 'ok', api: 1,
					data: { ok: true, changes: [ { section: 'network', option: 'stp_proto',
						from: null, to: 'rstp' } ], sqm: null } });
			},
			applyConfig: (...args) => {
				seen.push(args);
				return Promise.resolve({ status: 'ok', api: 1, data: { ok: true } });
			}
		};
		const flow3 = new Function('baseclass', 'api', '_', 'window', source)(
			{ extend: (o) => Object.assign({}, o) }, capturing, translate, global.window);
		({ body, errorNode } = fixture());
		const stpButton = button('Apply changes', 'btn cbi-button cbi-button-action');

		await flow3.apply({
			action: 'bridge.update', name: 'br-lan', ports: [ 'lan1' ],
			stp: true, stp_proto: 'rstp'
		}, () => { calls.closed++; }, errorNode, [ stpButton, cancel ]);
		await flow3.apply({
			action: 'bridge.update', name: 'br-lan', ports: [ 'lan1' ],
			stp: true, stp_proto: 'rstp'
		}, () => { calls.closed++; }, errorNode, [ stpButton, cancel ]);

		// validate runs on both clicks: preview, then apply.
		if (seen.length !== 3) fail('STP payload did not reach validate and apply');
		else {
			if (seen[0][4] !== true) fail('validate did not receive stp');
			if (seen[0][5] !== 'rstp') fail('validate did not receive stp_proto: ' + seen[0][5]);
			if (seen[2][4] !== true) fail('apply did not receive stp');
			if (seen[2][5] !== 'rstp') fail('apply did not receive stp_proto: ' + seen[2][5]);
		}
	}

	if (failed) {
		console.error('flow sqm: %d failure(s)', failed);
		process.exit(1);
	}

	console.log('flow sqm: OK');
}

run().catch((error) => {
	console.error('flow sqm: unexpected error:', error);
	process.exit(1);
});
