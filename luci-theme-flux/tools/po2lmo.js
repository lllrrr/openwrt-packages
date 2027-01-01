#!/usr/bin/env node
/* Dependency-free Luci .po -> .lmo compiler, byte-compatible with the
 * official `po2lmo` C tool shipped by luci-base (modules/luci-base/src/po2lmo.c
 * + lib/lmo.c) for OpenWrt 24.10+ / LuCI 25.12, which powers the `window.TR`
 * hash->translation endpoint consumed by cbi.js `_(s)`.
 *
 * LMO layout (all integers big-endian via htonl):
 *   data    : concatenated msgstr UTF-8 bytes, each 4-byte aligned (NUL pad)
 *   index   : N*(key_id, val_id, offset, length) uint32, sorted by key_id
 *   trailer : uint32 offset = total data length
 * Entries with sfh(key) == sfh(msgstr) (i.e. msgid == msgstr) are skipped.
 * The PO header's Plural-Forms line is emitted as a key_id=0 entry.
 */
'use strict';
const fs = require('fs');

function parsePo(src) {
  const entries = [];
  let msgid = null, msgstr = null, mode = null;
  function unescape(s) {
    return s.replace(/\\n/g, '\n').replace(/\\t/g, '\t')
            .replace(/\\r/g, '\r').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  }
  for (const rawLine of src.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line[0] === '#') continue;
    if (line.startsWith('msgid ')) {
      if (msgid !== null && msgstr !== null && msgid !== '') entries.push([msgid, msgstr]);
      msgid = unescape(line.slice(6).trim().slice(1, -1));
      msgstr = null; mode = 'id';
    } else if (line.startsWith('msgstr ')) {
      msgstr = unescape(line.slice(7).trim().slice(1, -1));
      mode = 'str';
    } else if (line[0] === '"') {
      const chunk = unescape(line.slice(1, -1));
      if (mode === 'id') msgid += chunk;
      else if (mode === 'str') msgstr += chunk;
    }
  }
  if (msgid !== null && msgstr !== null && msgid !== '') entries.push([msgid, msgstr]);
  return entries;
}

/* Paul Hsieh's SuperFastHash — the exact function used by luci-base lib/lmo.c.
 * NOTE: sfh_get16 is LITTLE-endian (d[1]<<8 | d[0]); init seed = byte length. */
/* sfhHash: canonical LuCI 25.12 hash from cbi.js `sfh()`, kept in a
 * dedicated module (tools/cbi-sfh.js) that is a verbatim copy of the
 * browser function.  This is the ONLY hash window.TR lookups understand;
 * verified against the shipped base.zh-cn.lmo (Edit=000e380f etc.). */
const { sfh: _cbiSfh } = require('./cbi-sfh.js');
function sfhHash(str) {
  return parseInt(_cbiSfh(str), 16) >>> 0;
}

/* Extract the plural formula expression from the PO header msgstr. */
function pluralForms(rawPo) {
  const m = rawPo.match(/Plural-Forms:\\?n?\s*nplurals=([^;]+);\s*plural=([^\\"\n]+)/) ||
            rawPo.match(/Plural-Forms: nplurals=([^;]+); plural=([^\\"\n]+)/);
  if (m) return 'nplurals=' + m[1].trim() + '; plural=' + m[2].trim().replace(/\\n$/, '');
  return null;
}

function compileWithHeader(entries, headerStr) {
  const index = [];
  const dataParts = [];
  let offset = 0;
  const pad4 = (n) => (4 - (n % 4)) % 4;
  function emit(str) {
    const buf = Buffer.from(str, 'utf8');
    const entryOff = offset;
    const aligned = buf.length + pad4(buf.length);
    const slot = Buffer.alloc(aligned);
    buf.copy(slot);
    dataParts.push(slot);
    offset += aligned;
    return { off: entryOff, len: buf.length };
  }
  /* plural header entry (key_id = 0, val_id = 0) */
  if (headerStr) {
    const r = emit(headerStr);
    index.push({ key: 0, val: 0, off: r.off, len: r.len });
  }
  for (const [id, str] of entries) {
    if (!id) continue;
    const val = str !== '' ? str : id; // gettext fallback
    const keyHash = sfhHash(id);
    const valHash = sfhHash(val);
    if (keyHash === valHash) continue; // msgid == msgstr -> no translation needed
    const r = emit(val);
    index.push({ key: keyHash, val: 1, off: r.off, len: r.len }); // val_id = plural_num+1 = 1
  }
  index.sort((a, b) => a.key - b.key);
  const dataBuf = Buffer.concat(dataParts);
  const out = Buffer.alloc(dataBuf.length + index.length * 16 + 4);
  dataBuf.copy(out, 0);
  index.forEach((e, i) => {
    const base = dataBuf.length + i * 16;
    out.writeUInt32BE(e.key >>> 0, base);
    out.writeUInt32BE(e.val >>> 0, base + 4);
    out.writeUInt32BE(e.off >>> 0, base + 8);
    out.writeUInt32BE(e.len >>> 0, base + 12);
  });
  out.writeUInt32BE(dataBuf.length >>> 0, out.length - 4);
  return out;
}

/* Backward-compatible API: compile(entries[, headerStr]) */
function compile(entries, headerStr) {
  return compileWithHeader(entries, headerStr || null);
}

function main() {
  const [input, output] = process.argv.slice(2);
  if (!input || !output) {
    console.error('Usage: node po2lmo.js <input.po> <output.lmo>');
    process.exit(1);
  }
  const src = fs.readFileSync(input, 'utf8');
  const buf = compile(parsePo(src), pluralForms(src));
  if (buf.length <= 4 + 16) { // no usable entries -> official tool deletes output
    try { fs.unlinkSync(output); } catch (e) {}
    console.log(`  lmo: ${output} (empty, skipped)`);
    return;
  }
  fs.mkdirSync(require('path').dirname(output), { recursive: true });
  fs.writeFileSync(output, buf);
  console.log(`  lmo: ${output} (${buf.length} bytes)`);
}
if (require.main === module) main();
module.exports = { parsePo, compile, sfhHash, pluralForms };
