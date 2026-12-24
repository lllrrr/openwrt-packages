import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const makefile = fs.readFileSync('Makefile', 'utf8');
const changelog = fs.readFileSync('CHANGELOG.md', 'utf8');
const version = makefile.match(/^PKG_VERSION:=([0-9]+\.[0-9]+\.[0-9]+)$/m)?.[1];

test('PKG_VERSION is the single semver source of truth (C9)', () => {
	assert.ok(version, 'Makefile must define PKG_VERSION');
	const newest = changelog.match(/^## \[([0-9]+\.[0-9]+\.[0-9]+)\]/m)?.[1];
	assert.equal(newest, version, 'newest CHANGELOG entry must match PKG_VERSION');
	for (const readme of [ 'README.md', 'README.en.md' ]) {
		const text = fs.readFileSync(readme, 'utf8');
		assert.ok(text.includes(`build-luci-package.sh ${version}`),
			`${readme} quick-packaging example must use ${version}`);
	}
});

function msgids(text) {
	const ids = [];
	for (const m of text.matchAll(/^msgid "((?:[^"\\]|\\.)*)"$/gm))
		ids.push(m[1]);
	return ids;
}

test('POT and zh_Hans PO have unique msgids and matching entries', () => {
	const pot = msgids(fs.readFileSync('po/templates/oxidns.pot', 'utf8'));
	const po = msgids(fs.readFileSync('po/zh_Hans/oxidns.po', 'utf8'));
	assert.equal(new Set(pot).size, pot.length, 'duplicate msgid in oxidns.pot');
	assert.equal(new Set(po).size, po.length, 'duplicate msgid in oxidns.po');
	const poSet = new Set(po);
	for (const id of pot.filter(s => s !== ''))
		assert.ok(poSet.has(id), `zh_Hans PO missing msgid ${id}`);
});
