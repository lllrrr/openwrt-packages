#!/usr/bin/env node
'use strict';
/*
 * Kiri updater for OpenWrt (no dpkg/rpm here).
 *   --check : compare installed version with download.runkiri.com
 *   --apply : download kiri_<v>_arm64.deb, verify SHA-256, unpack, swap in, restart
 * Progress is written to /tmp/kiri-update/status.json for the LuCI page.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { spawnSync } = require('child_process');

const SITE = 'https://download.runkiri.com';
const WORK = '/tmp/kiri-update';
const STAGE = '/usr/libexec/kiri/.stage';
const STATUS = path.join(WORK, 'status.json');
const BACKUP = '/overlay/kiri-backup';
const KIRI = '/usr/bin/kiri';

const BINARIES = [
  'usr/bin/kiri', 'usr/bin/kiri-init', 'usr/bin/kfg', 'usr/bin/kiri-forge',
  'usr/libexec/kiri/bin/docker',
  'usr/libexec/kiri/cli-plugins/docker-compose',
  'usr/libexec/kiri/cli-plugins/docker-buildx',
];

function status(o) {
  o.ts = Math.floor(Date.now() / 1000);
  try {
    fs.mkdirSync(WORK, { recursive: true });
    fs.writeFileSync(STATUS, JSON.stringify(o));
  } catch (e) {}
}

function run(cmd, args, opts) {
  return spawnSync(cmd, args, Object.assign({ encoding: 'utf8', timeout: 300000 }, opts || {}));
}

function currentVersion() {
  const r = run(KIRI, ['--version'], { timeout: 20000 });
  const m = (r.stdout || '').match(/(\d+\.\d+\.\d+)/);
  return m ? m[1] : null;
}

function compare(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const x = pa[i] || 0, y = pb[i] || 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

function latest() {
  const r = run('/usr/bin/curl', ['-fsSL', '--max-time', '40', SITE + '/SHA256SUMS-linux'], { timeout: 60000 });
  if (r.status !== 0) throw new Error('无法连接 download.runkiri.com');
  const lines = (r.stdout || '').split('\n').map((s) => s.trim());
  for (const line of lines) {
    const m = line.match(/^([0-9a-f]{64})\s+kiri_(\d+\.\d+\.\d+)_arm64\.deb$/);
    if (m) {
      return {
        version: m[2],
        sha256: m[1],
        file: 'kiri_' + m[2] + '_arm64.deb',
        url: SITE + '/kiri_' + m[2] + '_arm64.deb',
      };
    }
  }
  throw new Error('版本清单中找不到 arm64 安装包');
}

function arMember(buf, wanted) {
  if (buf.slice(0, 8).toString('latin1') !== '!<arch>\n') throw new Error('不是 ar 归档');
  let off = 8;
  while (off + 60 <= buf.length) {
    const name = buf.slice(off, off + 16).toString('latin1').trim().replace(/\/+$/, '');
    const size = parseInt(buf.slice(off + 48, off + 58).toString('latin1').trim(), 10);
    if (!isFinite(size)) break;
    const start = off + 60;
    if (name === wanted) return buf.slice(start, start + size);
    off = start + size + (size % 2);
  }
  throw new Error('安装包中找不到 ' + wanted);
}

function sha256File(p) {
  const h = crypto.createHash('sha256');
  h.update(fs.readFileSync(p));
  return h.digest('hex');
}

function copyTree(src, dst) {
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, ent.name);
    const d = path.join(dst, ent.name);
    if (ent.isDirectory()) {
      fs.mkdirSync(d, { recursive: true });
      copyTree(s, d);
    } else if (ent.isSymbolicLink()) {
      try { fs.unlinkSync(d); } catch (e) {}
      fs.symlinkSync(fs.readlinkSync(s), d);
    } else {
      try { fs.unlinkSync(d); } catch (e) {}
      fs.copyFileSync(s, d);
      fs.chmodSync(d, fs.statSync(s).mode & 0o777);
    }
  }
}

function installTree(root) {
  let swapped = 0, copied = 0;
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const src = path.join(dir, ent.name);
      if (ent.isDirectory()) { walk(src); continue; }
      const rel = path.relative(root, src);
      const dst = '/' + rel;
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      const isBinary = BINARIES.indexOf(rel) >= 0;
      try {
        if (isBinary) {
          // rename within overlayfs: replaces a running binary without ETXTBSY
          fs.renameSync(src, dst);
          swapped++;
        } else {
          try { fs.unlinkSync(dst); } catch (e) {}
          fs.copyFileSync(src, dst);
          fs.chmodSync(dst, fs.statSync(src).mode & 0o777);
          copied++;
        }
      } catch (e) {
        if (isBinary) {
          try { fs.unlinkSync(dst); } catch (e2) {}
          fs.copyFileSync(src, dst);
          fs.chmodSync(dst, 0o755);
          swapped++;
        } else { copied++; }
      }
    }
  };
  walk(root);
  return { swapped, copied };
}

function main() {
  const unpackAt = process.argv.indexOf('--unpack');
  if (unpackAt >= 0) {
    const deb = process.argv[unpackAt + 1];
    const out = process.argv[unpackAt + 2];
    if (!deb || !out) throw new Error('用法: luci-update.js --unpack <deb> <输出目录>');
    const data = arMember(fs.readFileSync(deb), 'data.tar.zst');
    const tar = zlib.zstdDecompressSync(data);
    const tmp = path.join(WORK, 'unpack.tar');
    fs.mkdirSync(WORK, { recursive: true });
    fs.writeFileSync(tmp, tar);
    fs.mkdirSync(out, { recursive: true });
    const x = run('/bin/tar', ['-xf', tmp, '-C', out], { timeout: 300000 });
    fs.rmSync(tmp, { force: true });
    if (x.status !== 0) throw new Error('解包失败: ' + (x.stderr || '').slice(0, 300));
    console.log('已解包到 ' + out);
    return;
  }

  const mode = process.argv.indexOf('--apply') >= 0 ? 'apply' : 'check';
  const force = process.argv.indexOf('--force') >= 0;

  if (mode === 'check') {
    status({ state: 'checking', message: '正在检查新版本…', current: currentVersion() });
    const cur = currentVersion();
    const lat = latest();
    const newer = cur ? compare(cur, lat.version) < 0 : true;
    status({
      state: 'done',
      current: cur,
      latest: lat.version,
      newer: newer,
      message: newer ? ('发现新版本 ' + lat.version + '，可以更新') : '已是最新版本',
    });
    console.log(JSON.stringify({ current: cur, latest: lat.version, newer: newer }));
    return;
  }

  // ---- apply ----
  const cur = currentVersion();
  status({ state: 'checking', message: '检查版本…', current: cur });
  const lat = latest();

  if (!force && cur && compare(cur, lat.version) >= 0) {
    status({ state: 'done', current: cur, latest: lat.version, newer: false, message: '已是最新版本 ' + cur });
    return;
  }

  fs.mkdirSync(WORK, { recursive: true });
  const deb = path.join(WORK, lat.file);

  status({ state: 'downloading', current: cur, latest: lat.version, message: '正在下载 ' + lat.file + ' …' });
  const dl = run('/usr/bin/curl', ['-fSL', '--max-time', '600', '-o', deb, lat.url], { timeout: 660000 });
  if (dl.status !== 0) throw new Error('下载失败: ' + (dl.stderr || '').slice(0, 200));

  status({ state: 'downloading', current: cur, latest: lat.version, message: '校验 SHA-256 …' });
  const got = sha256File(deb);
  if (got !== lat.sha256) throw new Error('SHA-256 校验失败，安装包已丢弃');

  status({ state: 'installing', current: cur, latest: lat.version, message: '解包安装包…' });
  const member = arMember(fs.readFileSync(deb), 'data.tar.zst');
  const tar = zlib.zstdDecompressSync(member);
  const tarPath = path.join(WORK, 'data.tar');
  fs.writeFileSync(tarPath, tar);
  fs.rmSync(deb, { force: true });

  try { fs.rmSync(STAGE, { recursive: true, force: true }); } catch (e) {}
  fs.mkdirSync(STAGE, { recursive: true });
  const x = run('/bin/tar', ['-xf', tarPath, '-C', STAGE], { timeout: 180000 });
  if (x.status !== 0) throw new Error('解包失败: ' + (x.stderr || '').slice(0, 200));
  fs.rmSync(tarPath, { force: true });

  status({ state: 'installing', current: cur, latest: lat.version, message: '备份当前版本…' });
  const bak = path.join(BACKUP, 'kiri-' + (cur || 'unknown'));
  fs.mkdirSync(bak, { recursive: true });
  for (const b of BINARIES) {
    const p = '/' + b;
    if (fs.existsSync(p)) {
      const d = path.join(bak, path.basename(b));
      try { fs.copyFileSync(p, d); } catch (e) {}
    }
  }
  fs.writeFileSync(path.join(bak, 'VERSION'), (cur || '') + '\n');

  status({ state: 'installing', current: cur, latest: lat.version, message: '替换程序文件…' });
  const res = installTree(STAGE);

  const rootDirs = fs.readdirSync(STAGE);
  for (const d of rootDirs) {
    if (d === 'usr') continue;
    try { copyTree(path.join(STAGE, d), '/' + d); } catch (e) {}
  }
  try { fs.rmSync(STAGE, { recursive: true, force: true }); } catch (e) {}

  status({ state: 'installing', current: cur, latest: lat.version, message: '重启 Kiri 引擎…' });
  run('/etc/init.d/kiri', ['restart'], { timeout: 120000 });
  run('/bin/sleep', ['4'], { timeout: 10000 });

  const now = currentVersion();
  if (now === lat.version) {
    try { fs.writeFileSync('/overlay/kiri/VERSION', now + '\n'); } catch (e) {}
    status({ state: 'done', current: now, latest: lat.version, newer: false, message: '已更新到 ' + now });
  } else {
    status({ state: 'error', current: now, latest: lat.version, message: '更新后版本仍为 ' + now + '，请检查日志' });
    process.exitCode = 1;
  }
}

try {
  main();
} catch (e) {
  status({ state: 'error', message: String((e && e.message) || e) });
  console.error(String((e && e.stack) || e));
  process.exitCode = 1;
}
