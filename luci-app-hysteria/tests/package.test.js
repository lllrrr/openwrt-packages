'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const harness = require('./harness.js');

/**
 * @param {string} rel Path of a shipped file from the repository root.
 * @returns {string} The path the package installs it to, as the Makefile writes it.
 */
function target(rel) {
	if (rel.indexOf('htdocs/') == 0)
		return '$(1)/www/' + rel.substring('htdocs/'.length);

	return '$(1)/' + rel.substring('root/'.length);
}

test('every shipped file has an install line in the Makefile', function() {
	const makefile = harness.read('Makefile');
	const shipped = harness.filesUnder('htdocs').concat(harness.filesUnder('root'));

	assert.ok(shipped.length > 0);

	shipped.forEach(function(rel) {
		assert.ok(makefile.indexOf('./' + rel + ' ') > -1, 'no install source for ' + rel);
		assert.ok(makefile.indexOf(target(rel) + '\n') > -1, 'no install target for ' + rel);
	});
});

test('every member of the shared module that a page uses exists', function() {
	const hy = harness.loadShared(harness.stage());
	const users = [
		'htdocs/luci-static/resources/protocol/hysteria.js',
		'htdocs/luci-static/resources/view/hysteria/multilink.js',
		'htdocs/luci-static/resources/view/hysteria/realtime.js'
	];

	users.forEach(function(rel) {
		const src = harness.read(rel);
		const used = new Set();
		let m;
		const pattern = /\bhy\.([A-Za-z_][A-Za-z0-9_]*)/g;

		while ((m = pattern.exec(src)) !== null)
			used.add(m[1]);

		assert.ok(used.size > 0, rel + ' uses the shared module');

		used.forEach(function(name) {
			assert.ok(Object.prototype.hasOwnProperty.call(hy, name), rel + ' uses hy.' + name + ', which the shared module does not have');
		});
	});
});

test('the ACL grants reading in a read entry and the re-check in a write entry of its own', function() {
	const acl = JSON.parse(harness.read('root/usr/share/rpcd/acl.d/luci-proto-hysteria.json'));
	const status = acl['luci-proto-hysteria-status'];
	const recheck = acl['luci-proto-hysteria-recheck'];

	assert.deepEqual(status.read.ubus.hysteria, [ 'status', 'interfaces' ]);
	assert.deepEqual(status.read.ubus.connectivity, [ 'list', 'status' ]);
	assert.equal(status.write, undefined);
	assert.deepEqual(recheck.write.ubus.connectivity, [ 'recheck' ]);
	assert.equal(recheck.read, undefined);
});

test('the menu does not make the pages depend on the re-check grant', function() {
	const menu = JSON.parse(harness.read('root/usr/share/luci/menu.d/luci-proto-hysteria.json'));

	Object.keys(menu).forEach(function(node) {
		assert.deepEqual(menu[node].depends.acl, [ 'luci-proto-hysteria-status' ], node);
	});
});

test('every state of the dial gate selector that the handler reads has a choice or a label', function() {
	const src = harness.read('htdocs/luci-static/resources/protocol/hysteria.js');

	[ '1', 'yes', 'on', 'true', 'auto', 'no', 'off', 'false', 'disabled' ].forEach(function(word) {
		assert.ok(src.indexOf("'" + word + "'") > -1, 'no entry for the value ' + word);
	});

	assert.ok(src.indexOf("o.value('', ") > -1);
	assert.ok(src.indexOf("o.value('0', ") > -1);
});
