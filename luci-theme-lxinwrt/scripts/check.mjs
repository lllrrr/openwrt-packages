import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';

const EXPECTED_ASSETS = [
  'htdocs/luci-static/lxinwrt/admin.css',
  'htdocs/luci-static/lxinwrt/base.css',
  'htdocs/luci-static/lxinwrt/cascade.css',
  'htdocs/luci-static/lxinwrt/logo.svg',
  'htdocs/luci-static/resources/menu-lxinwrt.js',
  'htdocs/luci-static/resources/view/lxinwrt/dashboard.js',
];

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith('.') || ['node_modules', 'dist'].includes(entry.name)) return [];
    const file = dir === '.' ? entry.name : dir + '/' + entry.name;
    return entry.isDirectory() ? walk(file) : [file];
  });
}

const files = walk('.');
const assets = files.filter((file) => file.startsWith('htdocs/') && !file.endsWith('.gz'));
for (const expected of EXPECTED_ASSETS) {
  assert(
    assets.includes(expected),
    `Missing built asset ${expected}. Run "pnpm build" before "pnpm check".`
  );
}

let gzCount = 0;
let skippedGzCount = 0;
for (const file of assets) {
  const raw = readFileSync(file);
  const compressed = gzipSync(raw, { level: 9 });
  const gzPath = file + '.gz';
  if (compressed.length < raw.length) {
    assert(existsSync(gzPath), file + ' missing required .gz twin');
    const actualGz = readFileSync(gzPath);
    assert(actualGz.length < raw.length, gzPath + ' is not smaller than original asset');
    assert.deepEqual(gunzipSync(actualGz), raw, file + ' gzip mismatch');
    gzCount++;
  } else {
    assert(!existsSync(gzPath), gzPath + ' should not exist when gzip does not reduce size');
    skippedGzCount++;
  }
}

for (const file of files) {
  if (file.endsWith('.gz')) {
    assert(assets.includes(file.slice(0, -3)), file + ' missing uncompressed asset');
    continue;
  }
  const raw = readFileSync(file);
  if (/^(?:htdocs|root|ucode)\//.test(file)) assert(!raw.includes(13), file + ' contains CR');
  if (/\.[cm]?js$/.test(file)) execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' });
  const source = raw.toString('utf8');
  if (file.endsWith('.json')) JSON.parse(source);
  assert(!/-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----|https?:\/\/[^\s/@:]+:[^\s/@]+@|(?:ghp_|github_pat_)[A-Za-z0-9_]{30,}/.test(source), file + ' contains credential material');
  const localIps = source.match(/\b(?:192\.168|10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b/g) || [];
  assert(localIps.every((ip) => ip === '192.168.1.1'), file + ' contains a private deployment address');
}

console.log(
  `Checked JavaScript syntax, JSON, deployed LF, credential patterns, ${gzCount} gzip twins (${skippedGzCount} skipped).`
);
