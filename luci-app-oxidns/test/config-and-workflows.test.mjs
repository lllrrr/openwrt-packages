import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const cfg = fs.readFileSync('root/usr/share/oxidns/config.full.yaml', 'utf8');
const releaseYml = fs.readFileSync('.github/workflows/release.yml', 'utf8');
const standaloneYml = fs.readFileSync('.github/workflows/standalone-release.yml', 'utf8');

test('config.full.yaml wires Geo integrity gate and canonical cache tiers', () => {
	assert.ok(cfg.includes('startup_if_missing: false'));
	assert.ok(cfg.includes('oxidns-geo-verify'));
	assert.equal((cfg.match(/filename: "[a-z]+\.dat\.sha256sum"/g) || []).length, 2);
	for (const tag of [ 'cache_cn', 'cache_abroad', 'cache_other', 'cache_warm', 'prewarm_pool' ])
		assert.ok(cfg.includes(`tag: ${tag}`) || cfg.includes(`qname $${tag}`), `missing ${tag}`);
});

test('release workflows keep a single tag namespace and single lineage', () => {
	assert.ok(standaloneYml.includes("'v*.*.*'"));
	assert.ok(!/^[\t ]+tags:/m.test(releaseYml), 'release.yml must not trigger on tag pushes');
	assert.ok(releaseYml.includes("default: 'source'"));
	assert.ok(!/cp apks\/\*\.apk|cp "\$\{quick_files\[@\]\}"/.test(releaseYml));
});
