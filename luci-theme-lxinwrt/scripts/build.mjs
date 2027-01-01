import { CSS_TARGETS } from './css-targets.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { Features, bundle as lightningBundle } from 'lightningcss';
import { buildLuciJs } from './luci-js.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const staticThemeDir = path.join(rootDir, 'htdocs/luci-static/lxinwrt');
const staticResDir = path.join(rootDir, 'htdocs/luci-static/resources');
const staticViewDir = path.join(staticResDir, 'view/lxinwrt');

function writeWithOptionalGzip(filePath, content) {
  const buf = Buffer.from(content.toString().replace(/\r\n?/g, '\n'), 'utf8');
  const gz = zlib.gzipSync(buf, { level: 9 });
  fs.writeFileSync(filePath, buf);
  const gzPath = `${filePath}.gz`;
  if (gz.length < buf.length) {
    fs.writeFileSync(gzPath, gz);
    return { raw: buf.length, gz: gz.length, buf };
  }
  fs.rmSync(gzPath, { force: true });
  return { raw: buf.length, gz: null, buf };
}

function compileCssEntry(inputRelPath) {
  const { code } = lightningBundle({
    filename: path.join(rootDir, inputRelPath),
    minify: true,
    exclude: Features.LightDark,
    targets: CSS_TARGETS,
  });
  return Buffer.from(code);
}

async function main() {
  fs.mkdirSync(staticThemeDir, { recursive: true });
  fs.mkdirSync(staticResDir, { recursive: true });
  fs.mkdirSync(staticViewDir, { recursive: true });

  const report = [];
  const hasher = crypto.createHash('sha256');

  const baseCss = compileCssEntry('src/styles/base.css');
  const baseOut = writeWithOptionalGzip(path.join(staticThemeDir, 'base.css'), baseCss);
  hasher.update(baseOut.buf);
  report.push({ file: 'htdocs/luci-static/lxinwrt/base.css', raw: baseOut.raw, gz: baseOut.gz });

  const adminCss = compileCssEntry('src/styles/admin.css');
  const adminOut = writeWithOptionalGzip(path.join(staticThemeDir, 'admin.css'), adminCss);
  hasher.update(adminOut.buf);
  report.push({ file: 'htdocs/luci-static/lxinwrt/admin.css', raw: adminOut.raw, gz: adminOut.gz });

  const cascadeCss = fs.readFileSync(path.join(rootDir, 'src/styles/cascade.css'));
  const cascadeOut = writeWithOptionalGzip(path.join(staticThemeDir, 'cascade.css'), cascadeCss);
  hasher.update(cascadeOut.buf);
  report.push({ file: 'htdocs/luci-static/lxinwrt/cascade.css', raw: cascadeOut.raw, gz: cascadeOut.gz });

  const menuJs = await buildLuciJs('src/menu-lxinwrt.js', 'menu-lxinwrt.js');
  const menuOut = writeWithOptionalGzip(path.join(staticResDir, 'menu-lxinwrt.js'), menuJs);
  hasher.update(menuOut.buf);
  report.push({ file: 'htdocs/luci-static/resources/menu-lxinwrt.js', raw: menuOut.raw, gz: menuOut.gz });

  const dashJs = await buildLuciJs('src/view/lxinwrt/dashboard.js', 'dashboard.js');
  const dashOut = writeWithOptionalGzip(path.join(staticViewDir, 'dashboard.js'), dashJs);
  hasher.update(dashOut.buf);
  report.push({ file: 'htdocs/luci-static/resources/view/lxinwrt/dashboard.js', raw: dashOut.raw, gz: dashOut.gz });

  const logoSrc = fs.readFileSync(path.join(rootDir, 'src/assets/logo.svg'));
  const logoOut = writeWithOptionalGzip(path.join(staticThemeDir, 'logo.svg'), logoSrc);
  hasher.update(logoOut.buf);
  report.push({ file: 'htdocs/luci-static/lxinwrt/logo.svg', raw: logoOut.raw, gz: logoOut.gz });

  const versionHash = hasher.digest('hex').slice(0, 8);

  let totalRaw = 0;
  let totalGz = 0;
  let gzCount = 0;
  console.log(`\nLxinWrt Theme Build Report (hash=${versionHash}):`);
  console.log('--------------------------------------------------------------------');
  for (const item of report) {
    totalRaw += item.raw;
    if (item.gz !== null) {
      totalGz += item.gz;
      gzCount++;
    }
    const gzLabel = item.gz !== null
      ? `gz: ${(item.gz / 1024).toFixed(2).padStart(5)} KB`
      : 'gz: skipped';
    console.log(
      `${item.file.padEnd(50)} ${(item.raw / 1024).toFixed(2).padStart(6)} KB  (${gzLabel})`
    );
  }
  console.log('--------------------------------------------------------------------');
  console.log(
    `${'TOTAL STATIC ASSETS'.padEnd(50)} ${(totalRaw / 1024).toFixed(2).padStart(6)} KB  (gz: ${(totalGz / 1024).toFixed(2).padStart(5)} KB, ${gzCount}/${report.length} files)\n`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
