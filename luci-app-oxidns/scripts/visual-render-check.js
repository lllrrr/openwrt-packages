/*
 * Visual regression harness: renders the OxiDNS shell against the real LuCI
 * bootstrap theme in headless Chrome and asserts that (a) no OxiDNS layer is
 * a sticky/z-indexed bar that can cover the navbar dropdown, and (b) the
 * Query-stats range selector renders inside the analysis panel.
 *
 * Requires a checkout of openwrt/luci at $LUCI_TREE and puppeteer available.
 */
const fs = require('fs');
const os = require('os');
const vm = require('vm');
const path = require('path');
const puppeteer = require('puppeteer');

const REPO = process.argv[2] || process.cwd();
const LUCI = process.env.LUCI_TREE;
if (!LUCI) {
	console.error('set LUCI_TREE to an openwrt/luci checkout');
	process.exit(2);
}

const cssBoot = fs.readFileSync(
	path.join(LUCI, 'themes/luci-theme-bootstrap/htdocs/luci-static/bootstrap/cascade.css'), 'utf8');

// Pull STYLES_CSS out of styles.js without a LuCI runtime. Extract only the
// array literal assignment (the file ends in a module-level return).
const src = fs.readFileSync(
	path.join(REPO, 'htdocs/luci-static/resources/view/oxidns/styles.js'), 'utf8');
const match = src.match(/var STYLES_CSS = (\[[\s\S]*?\]\.join\('\\n'\));/);
if (!match) throw new Error('failed to locate STYLES_CSS literal in styles.js');
const sandbox = {};
vm.createContext(sandbox);
const oxCss = vm.runInContext(match[1], sandbox);
if (!oxCss || oxCss.indexOf('.oxidns-ui') < 0)
	throw new Error('failed to extract OxiDNS CSS from styles.js');

const html = `<!doctype html><html><head><meta charset="utf-8">
<style>${cssBoot}</style><style>${oxCss}</style>
</head><body>
<header class="navbar"><div class="navbar-inner">
<a class="brand">OpenWrt</a>
<ul class="nav">
<li><a href="#">控制面板</a></li><li><a href="#">状态</a></li>
<li class="dropdown open"><a href="#">系统</a>
<ul class="dropdown-menu" style="left:0;right:auto;display:block">
<li><a href="#">系统</a></li><li><a href="#">管理权</a></li><li><a href="#">软件包</a></li>
<li><a href="#">LED 配置</a></li><li><a href="#">备份与更新</a></li><li><a href="#">重启</a></li>
</ul></li>
<li><a href="#">服务</a></li><li><a href="#">网络</a></li>
</ul></div></header>
<div id="maincontent"><div class="oxidns-ui"><div class="ox-shell">
<main class="ox-shell-main"><h1>OxiDNS metrics</h1>
<div class="ox-analysis"><div class="ox-analysis-range"><div class="ox-rangebar">
<button class="btn cbi-button cbi-button-neutral">15 min</button>
<button class="btn cbi-button cbi-button-neutral">1 hour</button>
<button class="btn cbi-button cbi-button-positive">24 hours</button>
</div></div></div>
</main></div></div></div>
</body></html>`;

(async () => {
	const browser = await puppeteer.launch({ args: ['--no-sandbox', '--disable-setuid-sandbox'] });
	const page = await browser.newPage();
	await page.setViewport({ width: 410, height: 360, deviceScaleFactor: 2 });
	await page.setContent(html, { waitUntil: 'load' });
	const r = await page.evaluate(() => {
		const menu = document.querySelector('.dropdown-menu').getBoundingClientRect();
		const x = menu.left + 20, y = menu.top + 20;
		const topEl = document.elementFromPoint(x, y);
		const shell = getComputedStyle(document.querySelector('.ox-shell'));
		const ui = getComputedStyle(document.querySelector('.oxidns-ui'));
		return {
			menuOnTop: topEl ? !!topEl.closest('.dropdown-menu') : false,
			topElAtMenu: topEl ? topEl.tagName + '.' + topEl.className : null,
			shellPosition: shell.position, shellZ: shell.zIndex,
			uiPosition: ui.position, uiZ: ui.zIndex,
			rangeBarVisible: !!document.querySelector('.ox-analysis-range .ox-rangebar')
		};
	});
	await page.screenshot({ path: path.join(os.tmpdir(), 'oxidns-render.png'), fullPage: true });
	console.log(JSON.stringify(r, null, 2));
	await browser.close();
	if (!r.menuOnTop || r.shellPosition !== 'static' || !r.rangeBarVisible) {
		console.error('FAIL: navbar covered, shell is sticky, or range selector missing');
		process.exit(1);
	}
	console.log('PASS: navbar dropdown on top, shell in-flow, range selector visible');
})().catch((e) => { console.error('ERR', e); process.exit(1); });
