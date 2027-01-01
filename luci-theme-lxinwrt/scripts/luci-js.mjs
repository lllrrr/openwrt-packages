import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as viteBuild, transformWithEsbuild } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

export async function buildLuciJs(srcRelPath, outFileName, { minify = true } = {}) {
  const srcPath = path.join(rootDir, srcRelPath);
  const raw = fs.readFileSync(srcPath, 'utf8').replace(/\r\n/g, '\n');

  // Preserve LuCI's top-level 'use strict' & 'require ...' directives verbatim!
  const headerLines = [];
  const bodyLines = [];
  let inHeader = true;
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (inHeader && (trimmed === '' || /^'(use strict|require [^']+)'\s*;?$/.test(trimmed))) {
      if (trimmed) headerLines.push(trimmed.endsWith(';') ? trimmed : `${trimmed};`);
    } else {
      inHeader = false;
      bodyLines.push(line);
    }
  }

  const normalizedEntry = path.resolve(srcPath).replace(/\\/g, '/');
  const entryBody = bodyLines.join('\n');

  const out = await viteBuild({
    root: rootDir,
    configFile: false,
    logLevel: 'silent',
    plugins: [{
      name: 'luci-entry-directives',
      load(id) {
        if (path.resolve(id).replace(/\\/g, '/') === normalizedEntry) {
          return entryBody;
        }
      },
    }],
    build: {
      write: false,
      minify: false,
      target: 'es2020',
      lib: {
        entry: srcPath,
        formats: ['es'],
        fileName: () => outFileName,
      },
      rollupOptions: {
        treeshake: true,
      },
    },
  });

  const bundle = Array.isArray(out) ? out[0] : out;
  const chunk = bundle.output.find((item) => item.type === 'chunk');
  if (!chunk) {
    throw new Error(`No JS chunk produced for ${srcRelPath}`);
  }

  let bundled = chunk.code.replace(/\r\n/g, '\n').trim();
  if (/^export\s+default\s+/m.test(bundled)) {
    bundled = bundled.replace(/^export\s+default\s+/m, 'return ');
  } else if (/export\s*\{\s*([\w$]+)\s+as\s+default\s*\}\s*;?\s*$/.test(bundled)) {
    bundled = bundled.replace(/export\s*\{\s*([\w$]+)\s+as\s+default\s*\}\s*;?\s*$/, 'return $1;');
  } else {
    throw new Error(`Missing default export in bundled LuCI module ${srcRelPath}`);
  }

  const wrapped = `return(()=>{${bundled}})();`;
  if (!minify) {
    return `${headerLines.join('\n')}\n${wrapped}\n`;
  }

  const res = await transformWithEsbuild(wrapped, outFileName, {
    minify: true,
    charset: 'utf8',
    target: 'es2020',
    legalComments: 'none',
  });

  return `${headerLines.join('')}${res.code.replace(/\r\n/g, '\n').trim()}\n`;
}
