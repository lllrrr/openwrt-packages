import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const pins = JSON.parse(fs.readFileSync('root/usr/share/oxidns/runtime-pins.json', 'utf8'));
const targets = JSON.parse(fs.readFileSync('root/usr/share/oxidns/targets.json', 'utf8'));
const SHA256 = /^[0-9a-f]{64}$/;

test('runtime-pins format 2 pins every published architecture separately', () => {
	assert.equal(pins.format, 2);
	assert.equal(typeof pins.core.tag, 'string');
	assert.ok(!('sha256' in pins.core) && !('binary_sha256' in pins.core));
	const keys = Object.keys(pins.core.targets);
	assert.equal(keys.length, 5);
	for (const key of keys) {
		const pin = pins.core.targets[key];
		assert.match(pin.sha256, SHA256, `${key}.sha256`);
		assert.match(pin.rust_target, /^.+-unknown-linux-musl(eabihf)?$/, `${key}.rust_target`);
		if ('binary_sha256' in pin)
			assert.match(pin.binary_sha256, SHA256, `${key}.binary_sha256`);
	}
	assert.match(pins.core.targets.x86_64.binary_sha256, SHA256);
});

test('runtime-pins targets agree with targets.json', () => {
	const rustTargets = new Set(Object.values(pins.core.targets).map(p => p.rust_target));
	const listed = JSON.stringify(targets);
	for (const rt of rustTargets)
		assert.ok(listed.includes(rt), `targets.json missing ${rt}`);
});
