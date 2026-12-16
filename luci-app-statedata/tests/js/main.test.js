'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const source = fs.readFileSync(
	path.join(__dirname, '..', '..', 'htdocs', 'luci-static', 'resources', 'view', 'statedata', 'main.js'),
	'utf8'
);

const wrapped = source.replace('return view.extend(', 'var __view = view.extend(') +
	'\n;return { api_error_text: api_error_text, warning_text: warning_text, ' +
	'fmt_uptime: fmt_uptime, fmt_kb: fmt_kb, fmt_bytes: fmt_bytes, fmt_pct: fmt_pct, ' +
	'parse_input: parse_input };\n';

const view = { extend: function(def) { return def; } };
const rpc = { declare: function() { return function() {}; } };
const uci = { load: function() {} };
const _ = function(text) { return text; };
const E = function() { return {}; };
const window_stub = {
	location: { search: '' },
	setTimeout: function() { return 0; },
	clearTimeout: function() {},
	addEventListener: function() {}
};
const document_stub = {
	hidden: false,
	addEventListener: function() {},
	createElement: function() { return {}; }
};

const factory = new Function(
	'view', 'rpc', 'uci', '_', 'E', 'window', 'document',
	wrapped
);

const api = factory(view, rpc, uci, _, E, window_stub, document_stub);

assert.strictEqual(api.api_error_text({ code: 'E_PARAM', message: 'invalid metrics' }), 'Invalid metrics');
assert.strictEqual(
	api.api_error_text({ code: 'E_PARAM', message: 'retention_days out of range', details: { min: 1, max: 365 } }),
	'Parameter out of range (1–365)'
);
assert.strictEqual(api.api_error_text({ code: 'E_DB', message: 'failed to query history' }), 'Failed to query history');
assert.strictEqual(api.api_error_text({ code: 'E_INTERNAL', message: 'failed to start collector' }), 'Failed to start collector');
assert.strictEqual(api.api_error_text({ code: 'E_INTERNAL', message: 'failed to stop collector' }), 'Failed to stop collector');
assert.strictEqual(api.api_error_text({ code: 'E_INTERNAL', message: 'unexpected failure' }), 'Request failed');
assert.strictEqual(api.api_error_text({ code: 'E_NO_DATA', message: 'collector has not produced a sample yet' }), 'Collector has not produced a sample yet');
assert.strictEqual(api.api_error_text({ code: 'E_OTHER', message: 'boom' }), 'boom');
assert.strictEqual(api.api_error_text(null), 'Request failed');
assert.strictEqual(api.warning_text('E_ROOT_FREE_SPACE'), 'Root free space is less than twice the database limit');
assert.strictEqual(api.warning_text('legacy warning'), 'legacy warning');
assert.strictEqual(api.fmt_uptime(90061), '1 d 1 h');
assert.strictEqual(api.fmt_uptime(-1), '—');
assert.strictEqual(api.fmt_kb(1024), '1.0 MB');
assert.strictEqual(api.fmt_bytes(1024), '1.0 KB');
assert.strictEqual(api.fmt_pct(12.345), '12.3%');
assert.strictEqual(api.fmt_pct(1.234), '1.23%');
assert.strictEqual(api.fmt_pct('bad'), '—');
assert.strictEqual(api.parse_input('not-a-date'), 0);

console.log('js checks passed');
