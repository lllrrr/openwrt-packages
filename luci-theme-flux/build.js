#!/usr/bin/env node
/* luci-theme-flux — build script
 * Bundles modular sources into a single CSS + JS and emits a standard
 * OpenWrt LuCI theme package tree under dist/luci-theme-flux/.
 *
 * Usage: node build.js
 */
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const SRC = path.join(ROOT, 'src');
const OUT = path.join(ROOT, 'dist', 'luci-theme-flux');

/* Bumped whenever the bundled frontend changes, so preview.html and the
 * LuCI iframe both request a fresh URL (defeats browser/proxy caching). */
const ASSET_VER = '1.3.2';

function read(p) { return fs.readFileSync(p, 'utf8'); }
function write(p, s) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, s);
  console.log('  wrote', path.relative(ROOT, p));
}

function concat(dir, filter) {
  return fs.readdirSync(dir)
    .filter(f => filter(f))
    .sort()
    .map(f => `/* ---- ${f} ---- */\n` + read(path.join(dir, f)))
    .join('\n\n');
}

console.log('Building luci-theme-flux ...');

/* Start from a clean package tree.  Without this, assets deleted from the
 * source tree survive in dist/ from earlier builds and get shipped inside
 * the .ipk/.apk — a stale-file leak that is invisible on a fresh clone. */
if (fs.existsSync(OUT)) fs.rmSync(OUT, { recursive: true, force: true });

const css = concat(path.join(SRC, 'css'), f => f.endsWith('.css'));
const js = concat(path.join(SRC, 'js'), f => f.endsWith('.js'));

/* ---- package tree ---- */
/* The router serves everything FLAT from /luci-static/flux/ (media base is
 * /luci-static/flux; templates reference {{media}}/flux.css, flux-luci.css,
 * flux-menu.js, favicon.ico, ...).  The dist package MUST mirror that exact
 * flat layout or a clean .ipk install 404s on half the theme. */
const staticBase = path.join(OUT, 'htdocs', 'luci-static', 'flux');
write(path.join(staticBase, 'flux.css'), css);
write(path.join(staticBase, 'flux.js'), js);

/* Flatten the two bundled assets into the deploy staging tree too.
   deploy.sh installs theme/htdocs/luci-static/flux/* directly on the
   router; it does not consume the dist package.  Keeping them generated
   here means a single `node build.js` can never leave a stale bundle. */
const flatBase = path.join(ROOT, 'theme', 'htdocs', 'luci-static', 'flux');
write(path.join(flatBase, 'flux.css'), css);
write(path.join(flatBase, 'flux.js'), js);

/* Copy EVERY remaining live static asset into the dist package, byte-for-
   byte (binary-safe).  These are referenced by the full ucode/Lua templates:
   flux-widgets.css (stock LuCI widget rules), flux-luci.css (override layer),
   flux-menu.js (sidebar chrome), the brand SVGs/favicon and the login CSS/JS.
   Omitting any of them used to leave the shipped theme broken. */
const binaryExt = /\.(ico|png|jpg|jpeg|webp|gif|woff2?|svg)$/i;
for (const f of fs.readdirSync(flatBase)) {
  const src = path.join(flatBase, f);
  if (!fs.statSync(src).isFile()) continue;
  if (f === 'flux.css' || f === 'flux.js') continue; // already written above
  if (f === 'preview.html') continue;
  write(path.join(staticBase, f), binaryExt.test(f) ? fs.readFileSync(src) : read(src));
}

/* standalone preview (handy for debugging on the router too) */
write(path.join(staticBase, 'preview.html'),
  `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Flux Preview</title><link rel="stylesheet" href="flux.css?v=${ASSET_VER}"></head><body><div id="flux-app"></div>
<script src="flux.js?v=${ASSET_VER}"></script></body></html>`);

/* Flux login page assets — deployed into the active theme's static dir
 * (login.css, login.js) and ucode template (sysauth.ut).  LIVE sources are
 * the theme/ tree; the legacy login/ folder remains only as a fallback
 * for the two small helper snippets. */
const loginThemeStatic = path.join(ROOT, 'theme', 'htdocs', 'luci-static', 'flux');
const loginThemeTpl = path.join(ROOT, 'theme', 'template', 'themes', 'flux');
const loginLegacy = path.join(ROOT, 'login');
function loginAsset(f) {
  for (const p of [
    path.join(loginThemeStatic, f),
    path.join(loginThemeTpl, f),
    path.join(loginLegacy, f)
  ]) {
    if (!fs.existsSync(p)) continue;
    /* Binary assets (e.g. favicon.ico) must be copied byte-for-byte;
       reading them as UTF-8 text corrupts their bytes. */
    return /\.(ico|png|jpg|webp|gif)$/i.test(f)
      ? fs.readFileSync(p) : read(p);
  }
  return null;
}
for (const f of ['login.css', 'login.js', 'flux-logo.svg',
                 'favicon.ico', 'sysauth.ut',
                 'auth-gate.snippet', 'cookie-migrate.snippet.ucode']) {
  const content = loginAsset(f);
  if (content != null) write(path.join(OUT, 'login', f), content);
}

/* Offline brand fonts — copied byte-for-byte into the dist package so the
   @font-face URLs resolve in a clean install with no CDN dependency.
   Accept all common webfont formats; a future .ttf/.otf must not be silently
   dropped just because the original filter only knew about WOFF/WOFF2. */
const FONT_RE = /\.(woff2?|ttf|otf|eot)$/i;
const fontSrc = path.join(loginThemeStatic, 'fonts');
if (fs.existsSync(fontSrc)) {
  const fontFiles = fs.readdirSync(fontSrc).filter((f) => FONT_RE.test(f));
  for (const f of fontFiles) {
    write(path.join(staticBase, 'fonts', f), fs.readFileSync(path.join(fontSrc, f)));
  }
  const missing = fontFiles.filter((f) => !fs.existsSync(path.join(staticBase, 'fonts', f)));
  if (missing.length) {
    throw new Error('Fonts were not staged into dist: ' + missing.join(', '));
  }
  console.log('Staged ' + fontFiles.length + ' font file(s): ' + fontFiles.join(', '));
}

/* CGI bridges shipped by the theme.  TWO staging locations are required:
 *   - OUT/cgi-bin/            : flat copy for deploy.sh / manual installs and
 *                              for anyone assembling a package by hand.
 *   - OUT/root/www/cgi-bin/   : luci.mk's default install copies root/* into
 *                              the image with `cp -pR`, so anything under
 *                              root/ lands verbatim on the device.  A package
 *                              built from ONLY the flat cgi-bin/ directory
 *                              silently omits these bridges — that is exactly
 *                              why a clean apk/opkg install reported
 *                              "接口读取失败" (no data bridge at all).
 * CGI scripts must be executable (0755) after install; cp -pR preserves the
 * mode, so set it on the root/ copy here AND defensively in postinst. */
const CGI_FILES = ['flux-api', 'flux-wireless', 'flux-settings', 'flux-client', 'flux-snapshot-native.sh', 'flux-upgrade'];
const cgiSrc = path.join(ROOT, 'theme', 'cgi-bin');
const cgiFlat = path.join(OUT, 'cgi-bin');
const cgiPkg = path.join(OUT, 'root', 'www', 'cgi-bin');
for (const f of CGI_FILES) {
  const src = path.join(cgiSrc, f);
  if (!fs.existsSync(src)) throw new Error('Missing CGI bridge: ' + f);
  write(path.join(cgiFlat, f), read(src));                 // flat copy (legacy)
  const dst = path.join(cgiPkg, f);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);                               // byte-exact
  fs.chmodSync(dst, 0o755);                                // executable
}
const missingCgi = CGI_FILES.filter(f =>
  !fs.existsSync(path.join(cgiPkg, f)) ||
  !(fs.statSync(path.join(cgiPkg, f)).mode & 0o111));
if (missingCgi.length) throw new Error('CGI bridges not staged executable: ' + missingCgi.join(', '));
console.log('Staged ' + CGI_FILES.length + ' CGI bridges into cgi-bin/ and root/www/cgi-bin/');

/* Pre-patched dispatcher.uc (cookie path=/ + FLUX_COOKIE_MIGRATE_V1).  The
 * install script replaces the stock dispatcher with this to migrate legacy
 * /cgi-bin/luci cookies and stop the dashboard 401 redirect loop. */
const patchedDispatcher = path.join(ROOT, 'scripts', 'dispatcher.uc.patched');
if (fs.existsSync(patchedDispatcher)) {
  write(path.join(OUT, 'root', 'usr', 'share', 'flux', 'dispatcher.uc.patched'), read(patchedDispatcher));
}

/* ---- LuCI view templates: dual-directory mapping -------------------------
 * Three firmware families need the theme shell at two different locations:
 *   - OpenWrt 24.10/25.x + ImmortalWrt snapshot (ucode engine):
 *       /usr/share/ucode/luci/template/themes/flux/{header,footer,sysauth}.ut
 *   - OpenWrt 23.05 + Lean's LEDE (classic Lua engine):
 *       /usr/lib/lua/luci/view/themes/flux/{header,footer,sysauth}.htm
 *
 * The LIVE, fully-featured sources live in theme/template/themes/flux/*.ut
 * (verified on real hardware).  Ship them verbatim in the ucode path so a
 * clean .ipk install gets the complete fl-shell, not a stub.  For Lua-only
 * firmware we emit an equivalent plain-Lua template that renders the same
 * shell skeleton; its dynamic bits use classic `<%= %>` syntax and defensive
 * fallbacks (no `?.`/`??`, no ucode imports) so LEDE's Lua 5.1 never errors.
 */
const tplLive = path.join(ROOT, 'theme', 'template', 'themes', 'flux');
const ucodeTplDir = path.join(OUT, 'root', 'usr', 'share', 'ucode', 'luci', 'template', 'themes', 'flux');
for (const f of ['header.ut', 'footer.ut', 'sysauth.ut']) {
  const src = path.join(tplLive, f);
  if (fs.existsSync(src)) write(path.join(ucodeTplDir, f), read(src));
}

/* Classic Lua templates for OpenWrt 23.05 / LEDE 18.06+/19.07.  The shell
 * markup is intentionally identical to the ucode build; only the template
 * expressions differ.  All theme JS/CSS assets are reused unchanged. */
const luaHeader = `<%
local sys = require "luci.sys"
local disp = require "luci.dispatcher"
local hostname = tostring(sys.hostname() or "OpenWrt"):gsub("<[^>]*>", "")
local ver = ""
local vf = io.open("/usr/share/flux/version")
if vf then ver = vf:read("*l") or ""; vf:close() end
if not ver:match("^[0-9A-Za-z._-]+$") then ver = "1.3.2" end
local icon_rev = ver
local rf = io.open("/www" .. tostring(media or "/luci-static/flux") .. "/icon-rev", "r")
if rf then
	local r = rf:read("*l") or ""
	rf:close()
	if r:match("^[0-9A-Za-z._-]+$") then icon_rev = r end
end
local lang = disp.lang or "en"
local ctx = disp.context or {}
local rp = ctx.requestpath or {}
local pageid = (#rp > 0) and table.concat(rp, "-") or (ctx.path or "")
-- UCI is the single source of truth: expose /etc/config/flux before flux.js
-- so a stale localStorage cache cannot override router-wide settings.
local uci = require "luci.model.uci".cursor()
local FLUX_UCI_OPTIONS = {
	"mode", "preset", "primary_color", "secondary_color",
	"custom_primary", "custom_secondary", "custom_saved",
	"hostname_font", "card_style", "login_effect",
	"kpi_cards", "kpi_cards_on", "density",
	"fontscale", "refreshms", "loginpulse",
	"cardsorder", "cardson"
}
local flux_parts = {}
for _, k in ipairs(FLUX_UCI_OPTIONS) do
	local v = uci:get("flux", "global", k)
	if v and v ~= "" then
		local safe = tostring(v):gsub("[^A-Za-z0-9._#:,-]", "")
		if safe ~= "" then
			flux_parts[#flux_parts + 1] = string.format('"%s":"%s"', k, safe)
		end
	end
end
local flux_uci_json = "{" .. table.concat(flux_parts, ",") .. "}"
http:prepare_content("text/html; charset=UTF-8")
-%>
<!DOCTYPE html>
<html lang="<%=lang%>" data-flux-luci="1" data-mode="dark">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="darkreader-lock">
<meta name="theme-color" content="#090a0f">
<title><%=hostname%> · Flux</title>
<link rel="stylesheet" href="/luci-static/bootstrap/cascade.css">
<link rel="stylesheet" href="<%=media%>/flux-widgets.css?v=<%=ver%>">
<link rel="stylesheet" href="<%=media%>/flux.css?v=<%=ver%>">
<link rel="stylesheet" href="<%=media%>/flux-luci.css?v=<%=ver%>">
<link rel="icon" href="<%=media%>/favicon.ico?v=<%=icon_rev%>" sizes="any">
<link rel="icon" type="image/png" sizes="16x16" href="<%=media%>/favicon-16x16.png?v=<%=icon_rev%>">
<link rel="icon" type="image/png" sizes="32x32" href="<%=media%>/favicon-32x32.png?v=<%=icon_rev%>">
<link id="flux-favicon" rel="icon" type="image/svg+xml" href="<%=media%>/flux-logo.svg?v=<%=icon_rev%>">
<link rel="apple-touch-icon" sizes="180x180" href="<%=media%>/apple-touch-icon.png?v=<%=icon_rev%>">
<script>window.FLUX_UCI_SETTINGS = <%=flux_uci_json%>;</script>
<script src="<%=media%>/flux.js?v=<%=ver%>"></script>
<script defer src="<%=media%>/flux-menu.js?v=<%=ver%>"></script>
</head>
<body class="lang_<%=lang%> flux-theme flux-luci" data-page="<%=pageid%>">
<% if not blank_page then %>
<div class="fl-shell">
  <header class="fl-header fl-topbar" id="fl-header">
    <a class="fl-topbar-brand" href="<%=disp.build_url('admin/dashboard')%>" title="Dashboard" aria-label="Dashboard">
      <span class="fl-brand-logo" id="fl-brand-logo"></span>
      <strong class="fl-brand-name"><%=hostname%></strong>
      <span class="fl-brand-ver" id="fl-brand-ver"></span>
    </a>
    <div id="indicators" class="fl-indicators"></div>
    <div class="fl-header-tools" id="fl-header-tools"></div>
  </header>
  <div class="fl-body" data-flux-layout="sidebar+main">
    <aside class="fl-sidebar" id="fl-sidebar">
      <nav class="fl-nav" id="fl-nav"></nav>
      <div class="fl-sidebar-foot" id="fl-sidebar-foot"></div>
    </aside>
    <div class="fl-main">
      <main class="fl-content main-content" id="maincontent">
        <div class="fl-page-head"><div class="fl-crumbs" id="fl-crumbs"></div></div>
        <div id="flux-dashboard" style="display:none"></div>
        <div id="tabmenu" style="display:none"></div>
`;
const luaFooter = `      </main>
    </div>
  </div>
</div>
<nav id="topmenu" style="display:none"></nav>
<% end %>
</body>
</html>
`;
write(path.join(OUT, 'luasrc', 'view', 'themes', 'flux', 'header.htm'), luaHeader);
write(path.join(OUT, 'luasrc', 'view', 'themes', 'flux', 'footer.htm'), luaFooter);

/* dashboard view JS (mounts Flux into the standard LuCI #maincontent) */
write(path.join(OUT, 'htdocs', 'luci-static', 'resources', 'view', 'flux', 'dashboard.js'),
`/* luci-theme-flux dashboard view */\n` +
`'use strict';\n'require view';\n\n` +
`return view.extend({\n` +
`  render: function () { return E('div', { id: 'flux-view-root' }); },\n` +
`  handleSaveApply: null,\n` +
`  handleSave: null,\n` +
`  handleReset: null\n` +
`});\n`);

/* Dedicated dashboard menu entry (v3.9.74).
 * Registered as admin/dashboard with the ucode-era menu.d action schema so
 * it works on OpenWrt 24.10+.  Keeping the route name "dashboard" makes the
 * body data-page = "admin-dashboard", which every flux-luci.css dashboard
 * rule already keys off — no CSS changes needed.  Crucially this means
 * Status › Overview (admin/status/overview) is NO LONGER hijacked: it keeps
 * LuCI's native overview content while this separate entry mounts Flux. */
write(path.join(OUT, 'root', 'usr', 'share', 'luci', 'menu.d', 'luci-theme-flux.json'),
JSON.stringify({
  "admin/dashboard": {
    "title": "仪表盘",
    "order": 1,
    "action": { "type": "view", "path": "flux/dashboard" }
  }
}, null, 2) + '\n');

/* Default UCI config — declared as a conffile below so `sysupgrade` keeps
   user settings across a firmware upgrade.  Also installed as a plain root
   file for devices deployed directly with deploy.sh. */
const uciDefault = path.join(ROOT, 'theme', 'root', 'etc', 'config', 'flux');
if (fs.existsSync(uciDefault)) {
  write(path.join(OUT, 'root', 'etc', 'config', 'flux'), read(uciDefault));
}

/* rpcd ACL — declares read access to every ubus object / file the telemetry
 * CGI and the LuCI pages rely on.  On firmwares where rpcd enforces ACLs this
 * prevents a silent "permission denied" from dropping interface/WAN data.
 * luci.mk's install rule copies PKG_BUILD_DIR/root/* recursively, so anything
 * staged here lands at /usr/share/rpcd/acl.d/ in the shipped package. */
const aclSrc = path.join(ROOT, 'theme', 'root', 'usr', 'share', 'rpcd', 'acl.d');
if (fs.existsSync(aclSrc)) {
  for (const f of fs.readdirSync(aclSrc).filter(f => f.endsWith('.json'))) {
    /* Validate JSON at build time: a malformed ACL is ignored by rpcd, which
       would silently reintroduce the permission-denied fallback we are fixing. */
    JSON.parse(read(path.join(aclSrc, f)));
    write(path.join(OUT, 'root', 'usr', 'share', 'rpcd', 'acl.d', f), read(path.join(aclSrc, f)));
  }
}

/* uci-defaults: register + activate theme, seed missing config options only,
 * register for sysupgrade.  The standalone deploy tree is the single source
 * of truth so a rebuild can never overwrite the hardening done there. */
const uciSrc = path.join(ROOT, 'theme', 'root', 'etc', 'uci-defaults', '30-luci-theme-flux');
const uciDist = path.join(OUT, 'root', 'etc', 'uci-defaults', '30_luci-theme-flux');
if (!fs.existsSync(uciSrc)) {
  throw new Error('Missing uci-defaults source: ' + uciSrc);
}
write(uciDist, read(uciSrc));
fs.chmodSync(uciDist, 0o755);
fs.chmodSync(uciSrc, 0o755);

/* Theme version — the authoritative value lives in
 * theme/root/usr/share/flux/version and is what the deployed Lua/ucode
 * templates read for cache-busting asset URLs (flux.css.js?v=<ver>) and the
 * login page.  Copy it verbatim into the dist package on every build so a
 * rebuild can never ship a stale version number (previously dist kept an old
 * value until someone fixed it by hand — which silently broke deployments). */
const versionSrc = path.join(ROOT, 'theme', 'root', 'usr', 'share', 'flux', 'version');
if (!fs.existsSync(versionSrc)) {
  throw new Error('Missing theme version file: ' + versionSrc);
}
const themeVersion = read(versionSrc).trim();
/* Defensive: the version is interpolated into asset URLs and shown in the UI,
 * so reject anything outside a safe charset rather than emitting a bad pkg. */
if (!/^[0-9A-Za-z._-]+$/.test(themeVersion)) {
  throw new Error('Invalid theme version string: ' + JSON.stringify(themeVersion));
}
write(path.join(OUT, 'root', 'usr', 'share', 'flux', 'version'), themeVersion + '\n');

/* On-device icon generator — regenerates SVG/ICO/PNG/apple-touch-icon
   from the live UCI accent colours on install and on every settings save. */
const genIconsSrc = path.join(ROOT, 'theme', 'root', 'usr', 'share', 'flux', 'gen-icons');
if (!fs.existsSync(genIconsSrc)) throw new Error('Missing gen-icons script');
const genIconsDst = path.join(OUT, 'root', 'usr', 'share', 'flux', 'gen-icons');
write(genIconsDst, read(genIconsSrc));
fs.chmodSync(genIconsDst, 0o755);
fs.chmodSync(genIconsSrc, 0o755);

/* ---- i18n: ship sources (.po/.pot) AND compiled catalogs (.lmo) ----------
 * OpenWrt Buildroot recompiles the .po files itself (see `PO = flux` in the
 * Makefile below) into /usr/lib/lua/luci/i18n/flux.<lang>.lmo.  We ALSO emit
 * prebuilt .lmo from the very same sources with the dependency-free compiler
 * in tools/po2lmo.js, so `deploy.sh` installs a working bilingual theme on a
 * live router without needing an SDK.  Both paths use identical msgids. */
const PO_SRC = path.join(ROOT, 'po');
if (fs.existsSync(PO_SRC)) {
  /* Source catalogs in the package (for translators / SDK rebuild). */
  for (const lang of ['templates', 'zh_Hans', 'en']) {
    const dir = path.join(PO_SRC, lang);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir).filter(f => /\.(po|pot)$/.test(f))) {
      write(path.join(OUT, 'po', lang, f), read(path.join(dir, f)));
    }
  }
  /* Prebuilt catalogs: dist package + live deploy tree.
   * v3.9.173: tools/po2lmo.js now emits the OpenWrt 24.10+/LuCI 25.12
   * `window.TR` hash-catalog format (byte-identical to the official C
   * po2lmo).  The old 0xfeedcafe format is silently ignored by the new
   * parser, which is why switching LuCI to English kept showing Chinese.
   * Pass the PO Plural-Forms header through so the key_id=0 entry is emitted. */
  const { compile: poCompile, parsePo, pluralForms: poPluralForms } = require('./tools/po2lmo.js');
  const lmoTargets = [
    path.join(OUT, 'root', 'usr', 'lib', 'lua', 'luci', 'i18n'),
    path.join(ROOT, 'theme', 'root', 'usr', 'lib', 'lua', 'luci', 'i18n')
  ];
  for (const lang of ['zh_Hans', 'en']) {
    const poFile = path.join(PO_SRC, lang, 'flux.po');
    if (!fs.existsSync(poFile)) continue;
    const src = read(poFile);
    const buf = poCompile(parsePo(src), poPluralForms(src));
    /* LuCI's live /cgi-bin/luci/admin/translations/<lang> endpoint resolves
       catalog files with the UCI language string verbatim (`zh-cn`), while
       the gettext PO directory is `zh_Hans`.  Ship aliases so both names
       resolve; otherwise short English msgids like "GW Lat." fall back to
       English in a Chinese (zh-cn) UI. */
    const names = lang === 'zh_Hans' ? ['zh_Hans', 'zh-cn', 'zh_cn'] : [lang];
    for (const dir of lmoTargets) {
      fs.mkdirSync(dir, { recursive: true });
      for (const name of names) {
        const out = path.join(dir, 'flux.' + name + '.lmo');
        /* Official po2lmo deletes the output when there are no usable entries. */
        if (buf.length <= 20) {
          try { fs.unlinkSync(out); } catch (e) {}
          console.log('  skipped', path.relative(ROOT, out), '(no translations)');
        } else {
          fs.writeFileSync(out, buf);
          console.log('  wrote', path.relative(ROOT, out), '(' + buf.length + ' bytes)');
        }
      }
    }
  }
}

/* Makefile — compatible with OpenWrt official SDK, ImmortalWrt and Lean's
 * LEDE source trees.  All three ship feeds/luci/luci.mk, which derives the
 * package name from the directory, but we declare PKG_NAME explicitly so the
 * package resolves even when the directory is renamed during vendoring.
 *
 * PRE-RELEASE AUDIT v1.0.0:
 *   - PKG_VERSION is a plain dotted semver ("1.0.0"); no letter suffixes that
 *     break apk's strict version parser on 25.12.  PKG_RELEASE is numeric.
 *   - conffiles / postinst / prerm are declared BEFORE `include luci.mk`.
 *     luci.mk evaluates BuildPackage at include time, so defines placed after
 *     the include are silently ignored — that used to drop our hooks.
 *   - postinst/prerm guard on IPKG_INSTROOT: skip only during offline image
 *     assembly (where /tmp and uci have no live router), but DO run on real
 *     `opkg install` and `apk add --allow-untrusted` (IPKG_INSTROOT empty).
 *   - prerm restores mediaurlbase to bootstrap when uninstalling, so removing
 *     the theme never leaves LuCI with a dangling media base (white screen). */
const makefile = `include $(TOPDIR)/rules.mk

PKG_NAME:=luci-theme-flux
PKG_VERSION:=1.3.2
PKG_RELEASE:=1
LUCI_TITLE:=Modern geek telemetry dashboard theme
LUCI_DEPENDS:=+luci-base
# Architecture-independent package. PKGARCH is the OpenWrt-standard variable;
# LUCI_PKGARCH is what luci.mk reads and maps onto PKGARCH at BuildPackage
# time. Keep both explicit and identical so every SDK/fork emits an "all" package.
PKGARCH:=all
LUCI_PKGARCH:=all

# luci.mk minifies every shipped .css with csstidy --template=highest at
# package time.  That pass collapses consecutive @font-face blocks and keeps
# only the last one, silently dropping four of our five offline brand faces
# (only Silkscreen, the final block, survived).  Result: Silkscreen/dot-matrix
# "worked" while Oxanium / Chakra Petch / Orbitron fell back to the system
# font, and the hostname/brand name looked broken on the dashboard.  Disable
# CSS minification so all @font-face declarations survive intact.  Both
# openwrt-24.10 and master luci.mk honour LUCI_MINIFY_CSS?=1.
LUCI_MINIFY_CSS:=0

# i18n: compile po/<lang>/flux.po -> flux.<lang>.lmo and install into
# /usr/lib/lua/luci/i18n/ (handled by luci.mk's po2lmo rules when PO is set).
# Catalogs shipped prebuilt in root/usr/lib/lua/luci/i18n/ are installed too.
PO = flux

# Static resources / fonts: luci.mk's default Package/$(PKG_NAME)/install
# copies PKG_BUILD_DIR/htdocs/* recursively into $(1)$(HTDOCS) with \`cp -pR\`,
# so htdocs/luci-static/flux/fonts/* lands in $(1)/www/luci-static/flux/fonts/
# with its directory structure and 0644 permissions intact. Do NOT redefine
# Package/luci-theme-flux/install here: luci.mk evaluates BuildPackage at
# include time, and an override would replace its UCI-defaults, luasrc/ucode,
# template and root-file installation. build.js verifies that every font in
# theme/htdocs/luci-static/flux/fonts/ is staged into dist before packaging.
define Package/luci-theme-flux/conffiles
/etc/config/flux
endef

# After install, purge LuCI's compiled view/module caches.  Without this a
# freshly installed .ipk/.apk can white-screen or fail to find the theme because
# stale cached templates from the previous theme are still served.
# IPKG_INSTROOT is non-empty only while assembling an offline image, where the
# caches do not exist; on a live install it is empty and the cleanup runs.
define Package/luci-theme-flux/postinst
#!/bin/sh
[ -n "\u0024\u0024{IPKG_INSTROOT}" ] && exit 0
# Ensure the telemetry CGI bridges are executable.  The bridges ship under
# root/www/cgi-bin/ (so luci.mk's cp -pR root/* installs them), but a few
# fork luci.mk variants drop mode bits; chmod defensively on every install.
chmod 755 /www/cgi-bin/flux-* 2>/dev/null
# Regenerate static favicon / touch icons from the saved UCI accent colours
# so WebKit / iOS Chrome & Safari match the desktop SVG favicon.
[ -x /usr/share/flux/gen-icons ] && /usr/share/flux/gen-icons >/dev/null 2>&1 || true
# Apply the bundled cookie-path dispatcher patch (idempotent).  Stock LuCI
# issues the sysauth cookie with path=/cgi-bin/luci, so the browser never
# sends it to the sibling /cgi-bin/flux-api bridge -> every telemetry poll
# returns 401 and the dashboard loops on the login redirect (page keeps
# refreshing forever).  Replace the live dispatcher once, keeping a stock
# backup, only when our migration marker is absent.
if [ -f /usr/share/flux/dispatcher.uc.patched ] && \
   [ -f /usr/share/ucode/luci/dispatcher.uc ] && \
   ! grep -q FLUX_COOKIE_MIGRATE_V1 /usr/share/ucode/luci/dispatcher.uc 2>/dev/null; then
	cp -f /usr/share/ucode/luci/dispatcher.uc /usr/share/ucode/luci/dispatcher.uc.flux-stock-bak 2>/dev/null
	cp -f /usr/share/flux/dispatcher.uc.patched /usr/share/ucode/luci/dispatcher.uc 2>/dev/null
fi
rm -f /tmp/luci-indexcache* 2>/dev/null
rm -rf /tmp/luci-modulecache/ 2>/dev/null
exit 0
endef

# Safe uninstall: if the active theme still points at flux, fall back to a
# theme that will actually exist after removal (bootstrap) so LuCI keeps its
# styling instead of white-screening.  Same IPKG_INSTROOT guard as postinst;
# apk on 25.12 runs prerm with the same script contract as opkg.
define Package/luci-theme-flux/prerm
#!/bin/sh
[ -n "\u0024\u0024{IPKG_INSTROOT}" ] && exit 0
if [ "$$(uci -q get luci.main.mediaurlbase 2>/dev/null)" = "/luci-static/flux" ]; then
	uci -q set luci.main.mediaurlbase=/luci-static/bootstrap
	uci -q commit luci
fi
# Restore the stock dispatcher if we had replaced it with the cookie-path patch.
if [ -f /usr/share/ucode/luci/dispatcher.uc.flux-stock-bak ]; then
	mv -f /usr/share/ucode/luci/dispatcher.uc.flux-stock-bak /usr/share/ucode/luci/dispatcher.uc 2>/dev/null
fi
rm -f /tmp/luci-indexcache* 2>/dev/null
rm -rf /tmp/luci-modulecache/ 2>/dev/null
exit 0
endef

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
`;
write(path.join(OUT, 'Makefile'), makefile);

console.log(`\nDone. CSS ${css.length} bytes, JS ${js.length} bytes.`);
console.log('Package tree:', path.relative(ROOT, OUT));
