/*
* AdGuard Home 管理中心 - 独立管理页面
* 不依赖 LuCI 主题、luci.js 或 XHR，全部使用原生 fetch。
*/
(function () {
'use strict';
var CFG = window.AGH || {};
var U = CFG.urls || {};
var TOKEN = CFG.token || '';
function parentToken() {
try {
var p = window.parent;
if (!p || p === window) return '';
if (p.L) {
if (typeof p.L.getToken === 'function') {
var live = p.L.getToken();
if (live) return String(live);
}
if (p.L.env && p.L.env.token) return String(p.L.env.token);
}
} catch (e) { /* 忽略跨域或父页面尚未初始化 */ }
return '';
}
var tokenPending = null;
function refreshToken() {
if (!U.session) {
var fallback = parentToken();
if (fallback) TOKEN = fallback;
return Promise.resolve(TOKEN);
}
if (tokenPending) return tokenPending;
tokenPending = fetchWithTimeout(U.session, {
credentials: 'same-origin',
cache: 'no-store',
headers: { 'Accept': 'application/json', 'X-Requested-With': 'XMLHttpRequest' }
}, 8000).then(function (r) {
return r.json();
}).then(function (d) {
tokenPending = null;
if (d && d.ok && d.token) {
TOKEN = String(d.token);
} else {
var live = parentToken();
if (live) TOKEN = live;
}
return TOKEN;
}, function () {
tokenPending = null;
var live = parentToken();
if (live) TOKEN = live;
return TOKEN;
});
return tokenPending;
}
var ADULT_FILTER_URL = 'https://cdn.jsdelivr.net/gh/Ozero-top/AdguardHome-Rrules@dist/manual/nsfw.txt';
var ADULT_FILTER_NAME = 'HaGeZi NSFW（成人内容）';
var ADULT_FILTER_URLS = [
ADULT_FILTER_URL,
'https://raw.githubusercontent.com/Ozero-top/AdguardHome-Rrules/refs/heads/dist/manual/nsfw.txt',
'https://raw.githubusercontent.com/Ozero-top/AdguardHome-Rrules/dist/manual/nsfw.txt',
'https://raw.githubusercontent.com/hagezi/dns-blocklists/main/adblock/nsfw.txt'
];
function findAdultFilter(list) {
list = list || [];
for (var i = 0; i < list.length; i++) {
if (!list[i].whitelist && ADULT_FILTER_URLS.indexOf(list[i].url) >= 0) return list[i];
}
return null;
}
var DOH_DOMAINS = [
'dns.google', 'cloudflare-dns.com', 'dns.quad9.net',
'doh.opendns.com', 'dns.mozilla.org', 'doh.cleanbrowsing.org',
'dns.nextdns.io', 'doh.pub', 'doh.360.cn'
];
var DOH_RULES = DOH_DOMAINS.map(function (d) { return '||' + d + '^'; });
var state = {
status: null,
logsEnabled: !(window.AGH && window.AGH.logsEnabled === false),
settings: null,
filters: [],
yamlLoaded: false,
yamlHash: '',
settingsSubtab: 'svc',
logSubtab: 'sys',
logLevel: '',
logText: '',
queryStatus: '',
querySearch: '',
queryAuto: 5,
queryPage: 0,
queryPages: [],
queryCursors: [''],
queryMore: [],
queryTimer: null,
rulesDirty: false,
filterBusy: false,
presetSource: 'jsdelivr',
rulesMode: 'preset',
adultMigrated: false,
parentalNotified: false,
pluginLatest: '',
pluginUrl: '',
pluginUpdating: false,
pluginChecking: false,
pluginTimer: null,
pluginMiss: 0,
busy: false,
openclash: false,
passwall: false,
passwallEnabled: false,
passwallDnsPort: '',
updateTimer: null,
actionTimer: null,
logTimer: null,
toastTimer: null
};
function $(id) {
return document.getElementById(id);
}
var THEME_PIN = 'agh-theme-pin';
var parentTheme = '';
try {
var qm = /[?&]agh_theme=(dark|light)/.exec(window.location.search || '');
if (qm) parentTheme = qm[1];
} catch (e) { /* 忽略 */ }
function systemTheme() {
try {
if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) return 'dark';
} catch (e) { /* 忽略 */ }
return 'light';
}
function themePref() {
try {
localStorage.removeItem('agh-theme');
var saved = localStorage.getItem(THEME_PIN) || '';
return (saved === 'dark' || saved === 'light' || saved === 'auto') ? saved : '';
} catch (e) {
return '';
}
}
function savedTheme() {
var pref = themePref();
return (pref === 'dark' || pref === 'light') ? pref : '';
}
function setSavedTheme(theme) {
try {
if (theme === 'dark' || theme === 'light' || theme === 'auto') localStorage.setItem(THEME_PIN, theme);
else localStorage.removeItem(THEME_PIN);
} catch (e) { /* 隐私模式下忽略 */ }
}
function resolveTheme() {
var pref = themePref();
if (pref === 'dark' || pref === 'light') return pref;
if (pref === 'auto') return systemTheme();
return parentTheme || systemTheme();
}
function applyTheme(theme) {
var dark = theme === 'dark';
document.documentElement.classList.toggle('agh-dark', dark);
var btn = $('agh-theme-toggle');
if (btn) {
var label = dark ? '切换为浅色' : '切换为暗色';
btn.title = label;
btn.setAttribute('aria-label', label);
}
reportSurface();
}
function reportSurface() {
var color = '';
var app = document.querySelector('.agh-app');
if (app) color = window.getComputedStyle(app).backgroundColor || '';
if (!color || color === 'transparent' || color === 'rgba(0, 0, 0, 0)') color = '';
try {
if (window.parent && window.parent !== window) {
window.parent.postMessage({ type: 'agh-surface', color: color }, window.location.origin);
}
} catch (e) { /* 忽略 */ }
}
function initTheme() {
applyTheme(resolveTheme());
try {
var mq = window.matchMedia('(prefers-color-scheme: dark)');
if (mq && mq.addEventListener) {
mq.addEventListener('change', function () {
if (!savedTheme()) applyTheme(resolveTheme());
});
}
} catch (e) { /* 旧浏览器忽略 */ }
}
function toggleTheme() {
var next = document.documentElement.classList.contains('agh-dark') ? 'light' : 'dark';
setSavedTheme(parentTheme && next === parentTheme ? '' : next);
applyTheme(next);
}
function initThemeSync() {
window.addEventListener('message', function (e) {
if (e.origin !== window.location.origin) return;
var data = e.data || {};
if (data.type !== 'agh-theme') return;
if (data.mode !== 'dark' && data.mode !== 'light') return;
parentTheme = data.mode;
if (!savedTheme()) applyTheme(resolveTheme());
});
}
var LAYOUT_PIN = 'agh-layout-pin';
function savedLayout() {
try {
var v = localStorage.getItem(LAYOUT_PIN) || '';
return (v === 'fixed' || v === 'fluid') ? v : '';
} catch (e) {
return '';
}
}
function applyLayout(mode) {
var fluid = mode === 'fluid';
document.documentElement.classList.toggle('agh-layout-fluid', fluid);
var btn = $('agh-layout-toggle');
if (btn) {
var label = fluid ? '切换为固定宽度' : '切换为自动适应宽度';
btn.title = label;
btn.setAttribute('aria-label', label);
}
var sel = $('agh-set-layout');
if (sel && sel.value !== mode) sel.value = mode;
try {
if (window.parent && window.parent !== window) {
window.parent.postMessage({ type: 'agh-layout', mode: mode }, window.location.origin);
}
} catch (e) { /* 忽略 */ }
}
function initLayout() {
applyLayout(savedLayout() || CFG.layout || 'fixed');
}
function setLayout(mode, persist) {
if (mode !== 'fixed' && mode !== 'fluid') mode = 'fixed';
if (persist) {
try { localStorage.setItem(LAYOUT_PIN, mode); } catch (e) { /* 忽略 */ }
}
applyLayout(mode);
}
function clearLayoutPin() {
try { localStorage.removeItem(LAYOUT_PIN); } catch (e) { /* 忽略 */ }
}
function toggleLayout() {
var next = document.documentElement.classList.contains('agh-layout-fluid') ? 'fixed' : 'fluid';
setLayout(next, true);
}
function updateSwitchStates() {
var nodes = document.querySelectorAll('.agh-switch-state');
for (var i = 0; i < nodes.length; i++) {
var el = nodes[i];
var target = el.getAttribute('data-for');
var input = target ? document.getElementById(target) : null;
var on = !!(input && input.checked);
el.textContent = on
? (el.getAttribute('data-on') || '已开启')
: (el.getAttribute('data-off') || '已关闭');
el.classList.toggle('is-on', on);
var tile = el.closest('.agh-switch-tile');
if (tile) tile.classList.toggle('is-on', on);
}
}
function esc(value) {
return String(value == null ? '' : value)
.replace(/&/g, '&amp;')
.replace(/</g, '&lt;')
.replace(/>/g, '&gt;')
.replace(/"/g, '&quot;')
.replace(/'/g, '&#39;');
}
function showToast(text, kind) {
var el = document.querySelector('.agh-toast');
if (!el) {
el = document.createElement('div');
el.className = 'agh-toast';
document.body.appendChild(el);
}
el.textContent = text;
el.className = 'agh-toast is-visible' + (kind ? ' is-' + kind : '');
if (state.toastTimer) clearTimeout(state.toastTimer);
state.toastTimer = setTimeout(function () {
el.className = 'agh-toast';
}, 4500);
}
function aghConfirm(text) {
var modal = $('agh-confirm-modal');
var textEl = $('agh-confirm-text');
var okBtn = $('agh-confirm-ok');
var cancelBtn = $('agh-confirm-cancel');
var mask = $('agh-confirm-mask');
if (!modal || !textEl || !okBtn || !cancelBtn) {
return Promise.resolve(window.confirm(text));
}
var resolveFn = null;
textEl.textContent = text;
modal.hidden = false;
okBtn.focus();
function onKey(e) {
if (e.key === 'Escape') finish(false);
}
function finish(result) {
modal.hidden = true;
okBtn.onclick = null;
cancelBtn.onclick = null;
if (mask) mask.onclick = null;
document.removeEventListener('keydown', onKey);
var done = resolveFn;
resolveFn = null;
if (done) done(result);
}
okBtn.onclick = function () { finish(true); };
cancelBtn.onclick = function () { finish(false); };
if (mask) mask.onclick = function () { finish(false); };
document.addEventListener('keydown', onKey);
return new Promise(function (resolve) { resolveFn = resolve; });
}
function enhanceSelects() {
Array.prototype.forEach.call(document.querySelectorAll('.agh-app select'), function (sel) {
if (sel.aghEnhanced) return;
sel.aghEnhanced = true;
sel.tabIndex = -1;
var wrap = document.createElement('div');
wrap.className = 'agh-select agh-select-auto';
sel.parentNode.insertBefore(wrap, sel);
wrap.appendChild(sel);
var hit = document.createElement('button');
hit.type = 'button';
hit.className = 'agh-select-hit';
hit.setAttribute('aria-haspopup', 'listbox');
hit.setAttribute('aria-expanded', 'false');
var menu = document.createElement('div');
menu.className = 'agh-select-menu';
menu.hidden = true;
wrap.appendChild(hit);
wrap.appendChild(menu);
function close() {
menu.hidden = true;
hit.setAttribute('aria-expanded', 'false');
}
function open() {
if (sel.disabled) return;
Array.prototype.forEach.call(
document.querySelectorAll('.agh-select-auto .agh-select-menu'),
function (m) { if (m !== menu) m.hidden = true; }
);
menu.innerHTML = '';
Array.prototype.forEach.call(sel.options, function (opt, index) {
var item = document.createElement('button');
item.type = 'button';
item.className = 'agh-option' + (index === sel.selectedIndex ? ' is-active' : '');
item.disabled = !!opt.disabled;
var text = document.createElement('span');
text.textContent = opt.textContent;
item.appendChild(text);
item.onclick = function () {
if (sel.value !== opt.value) {
sel.value = opt.value;
sel.dispatchEvent(new Event('change', { bubbles: true }));
}
close();
hit.focus();
};
menu.appendChild(item);
});
menu.hidden = false;
hit.setAttribute('aria-expanded', 'true');
}
hit.onclick = function (e) {
e.stopPropagation();
if (menu.hidden) open(); else close();
};
hit.onkeydown = function (e) {
if (e.key === 'Escape') close();
};
menu.onkeydown = function (e) {
if (e.key === 'Escape') { close(); hit.focus(); }
};
document.addEventListener('click', function (e) {
if (!menu.hidden && !wrap.contains(e.target)) close();
});
});
}
function setMsg(el, text, kind) {
if (!el) return;
el.textContent = text || '';
el.style.whiteSpace = 'pre-wrap';
el.style.color = kind === 'bad'
? 'var(--agh-danger)'
: kind === 'ok'
? 'var(--agh-success)'
: 'var(--agh-muted)';
}
function isLoginError(err) {
return err && err.login === true;
}
function handleApiError(err, target) {
if (isLoginError(err)) {
var text = '登录已过期，请重新登录 LuCI 后刷新本页面。';
if (target) setMsg(target, text, 'bad');
showToast(text, 'bad');
return;
}
var msg = err && err.message ? err.message : String(err);
if (target) setMsg(target, msg, 'bad');
showToast(msg, 'bad');
}
function htmlResponseError(r, text) {
var raw = String(text || '');
var snippet = raw
.replace(/<script[\s\S]*?<\/script[^>]*>/gi, ' ')
.replace(/<style[\s\S]*?<\/style[^>]*>/gi, ' ')
.replace(/<[^>]+>/g, ' ')
.replace(/\s+/g, ' ')
.trim();
if (snippet.length > 140) snippet = snippet.slice(0, 140) + '…';
var loginRequired = r.status === 401
|| (r.headers.get('x-luci-login-required') || '').toLowerCase() === 'yes';
if (!loginRequired && /invalid token|csrf|令牌|登录|login|session/i.test(snippet)) {
loginRequired = true;
}
if (loginRequired) {
throw Object.assign(new Error('登录已过期'), { login: true, status: r.status });
}
throw new Error(snippet || ('服务器返回了网页（HTTP ' + r.status + '），请刷新页面后重试。'));
}
async function parseJsonResponse(r) {
var ct = r.headers.get('content-type') || '';
var text = await r.text();
if (/^\s*[{[]/.test(text)) {
try {
return JSON.parse(text);
} catch (e) { /* 不是合法 JSON，继续按错误处理 */ }
}
if (ct.indexOf('text/html') >= 0) {
htmlResponseError(r, text);
}
if (!r.ok) {
if (text.trim().indexOf('<') === 0) htmlResponseError(r, text);
throw new Error(text || ('HTTP ' + r.status));
}
if (text.trim().indexOf('<') === 0) htmlResponseError(r, text);
throw new Error('接口返回格式错误');
}
function fetchWithTimeout(url, options, ms) {
var opts = options || {};
var controller = window.AbortController ? new AbortController() : null;
if (controller) opts.signal = controller.signal;
var timer = setTimeout(function () {
if (controller) controller.abort();
}, ms || 20000);
return fetch(url, opts).then(function (r) {
clearTimeout(timer);
return r;
}, function (err) {
clearTimeout(timer);
if (err && err.name === 'AbortError') throw new Error('请求超时，请稍后重试。');
throw err;
});
}
async function apiGet(url) {
var r = await fetchWithTimeout(url, {
credentials: 'same-origin',
cache: 'no-store',
headers: { 'Accept': 'application/json', 'X-Requested-With': 'XMLHttpRequest' }
}, 20000);
return parseJsonResponse(r);
}
async function postForm(url, data, timeout) {
var body = new URLSearchParams(data || {});
body.set('token', TOKEN);
var r = await fetchWithTimeout(url, {
method: 'POST',
credentials: 'same-origin',
cache: 'no-store',
headers: {
'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
'Accept': 'application/json',
'X-Requested-With': 'XMLHttpRequest'
},
body: body.toString()
}, timeout || 30000);
var json = await parseJsonResponse(r);
if (json && json.ok === false) {
var err = new Error(json.error || '操作失败');
if (json.reason === 'auth_required') err.login = true;
err.reason = json.reason || '';
throw err;
}
return json;
}
async function apiPost(url, data, timeout) {
if (!TOKEN) await refreshToken();
try {
return await postForm(url, data, timeout);
} catch (err) {
if (!isLoginError(err)) throw err;
await refreshToken();
return await postForm(url, data, timeout);
}
}
async function apiText(url) {
var r = await fetchWithTimeout(url, {
credentials: 'same-origin',
cache: 'no-store',
headers: { 'Accept': 'text/plain', 'X-Requested-With': 'XMLHttpRequest' }
}, 20000);
var ct = r.headers.get('content-type') || '';
var text = await r.text();
if (ct.indexOf('text/html') >= 0) {
htmlResponseError(r, text);
}
if (!r.ok) throw new Error(text || ('HTTP ' + r.status));
return text;
}
function panelUrl(port) {
var host = window.location.hostname;
if (host.indexOf(':') >= 0 && host.charAt(0) !== '[') host = '[' + host + ']';
return 'http://' + host + ':' + (port || 13800) + '/';
}
function modeLabel(mode, flavor) {
if (mode === 'takeover') return '接管 53 端口';
if (mode === 'passwall') return (flavor === '2' ? 'PassWall2' : 'PassWall') + ' 前置';
if (mode === 'clashfirst') return 'Clash 前置（Clash → AGH → 真实 DNS）';
if (mode === 'none') return '仅面板（不接管 DNS）';
return 'DNSMasq 上游';
}
function modeChain(d) {
var cdp = d.clash_dns_port || '7874';
if (d.dns_mode === 'takeover') {
var tail;
if (d.openbox_installed && d.openbox_core_running && (d.openbox_owns_dnsmasq || d.openbox_dns_mode === 'dnsmasq')) {
var obp = d.openbox_dns_port || 7853;
if (d.openbox_state === 'ok') tail = obp + ' OpenBox 内核（FakeIP、分流）';
else if (d.openbox_state === 'inactive') tail = obp + ' OpenBox（内核未运行）';
else tail = obp + ' OpenBox（DNSMasq 转发未生效）';
} else if (d.openbox_installed && d.openbox_state === 'conflict') {
tail = 'OpenBox ' + (d.openbox_dns_mode || 'hijack') + '（与接管 53 冲突）';
} else {
tail = d.clash_dns_forward
? (d.openclash_running ? cdp + ' Clash DNS（fake-IP、分流）' : cdp + ' Clash DNS（不可用）')
: 'WAN DNS';
}
return '客户端 → 53 AGH → 1745 DNSMasq → ' + tail;
}
if (d.dns_mode === 'passwall') {
return '客户端 → 53 AGH → ' + (d.passwall_dns_port || '11400') + ' PassWall DNS → 分流';
}
if (d.dns_mode === 'clashfirst') return '客户端 → Clash 劫持 → ' + cdp + ' Clash DNS → 5335 AGH → 真实 DNS';
if (d.dns_mode === 'none') return '不接管 DNS，仅保留管理面板';
return '客户端 → 53 DNSMasq → 5333 AGH → 自动选择上游';
}
function channelLabel(channel) {
if (channel === 'beta') return '预发布版';
if (channel === 'legacy') return '旧版本';
return '正式版';
}
function isBetaVersion(version) {
return /(^|-)b\.?\d/i.test(String(version || ''));
}
function isCoreBeta(d) {
var ch = d && d.core_channel;
if (ch === 'beta') return true;
if (ch === 'stable' || ch === 'legacy') return false;
return isBetaVersion(d && d.version);
}
function updatePluginVersion(d) {
var ver = $('agh-plugin-version');
var tip = $('agh-plugin-update');
var p = d && d.plugin;
if (ver && !state.pluginChecking) ver.textContent = (p && p.current) ? 'v' + p.current : '未知';
if (!tip) return;
if (state.pluginUpdating) {
tip.textContent = '更新中...';
tip.hidden = false;
tip.disabled = true;
return;
}
tip.disabled = false;
if (p && p.url) state.pluginUrl = p.url;
if (p && p.update && p.latest) {
state.pluginLatest = p.latest;
tip.textContent = '发现 v' + p.latest + '，立即更新';
tip.hidden = false;
} else {
tip.hidden = true;
}
}
async function checkPluginUpdate() {
if (state.pluginChecking || state.pluginUpdating) return;
state.pluginChecking = true;
var ver = $('agh-plugin-version');
var original = ver ? ver.textContent : '';
if (ver) {
ver.classList.add('is-checking');
ver.textContent = '检测中…';
}
try {
await apiPost(U.pluginCheck, {});
var found = null;
for (var i = 0; i < 24; i++) {
await new Promise(function (resolve) { setTimeout(resolve, 1500); });
var d = await apiGet(U.status);
if (d && d.plugin && d.plugin.latest) {
found = d.plugin;
break;
}
}
state.pluginChecking = false;
if (ver) {
ver.classList.remove('is-checking');
if (!found) ver.textContent = original;
}
if (!found) {
showToast('检测超时，请检查网络或 GitHub 反代设置', 'bad');
return;
}
await refreshStatus(true);
showToast(found.update ? ('发现新版本 v' + found.latest) : '已是最新版本', 'ok');
if (state.status) updatePluginVersion(state.status);
openPluginUpdateModal();
} catch (err) {
state.pluginChecking = false;
if (ver) {
ver.classList.remove('is-checking');
ver.textContent = original;
}
handleApiError(err);
}
}
function renderStatus() {
var d = state.status;
updatePluginVersion(d);
if (!d) {
renderHeroAlerts([]);
return;
}
var alerts = [];
if (d.dns_mode === 'takeover' && d.openclash_hijack && !d.dns_redirect) {
alerts.push('检测到 Clash DNS 劫持，但把查询收回 53 的规则没有生效，查询可能绕过 AdGuard Home。请在「基础设置」重新保存一次「接管 53 端口」，或检查防火墙状态。');
}
if ((d.dns_mode === 'takeover' || d.dns_mode === 'passwall') && String(d.dnsmasq_redirect || '') === '1') {
alerts.push('DNSMasq 内置的 DNS 劫持（dns_redirect=1）被重新开启了，它会抢在插件规则之前把查询送到 1745，导致过滤失效。请在「基础设置」重新保存一次当前接管方式。');
}
if (d.openbox_installed && (d.openbox_core_running || d.openbox_state === 'conflict')) {
var obPort = d.openbox_dns_port || 7853;
var obState = d.openbox_state || '';
if (d.dns_mode === 'takeover') {
if (obState === 'upstream_broken') {
alerts.push('OpenBox 正在运行（DNSMasq 转发 → 127.0.0.1:' + obPort + '），但 DNSMasq 的转发/上游配置没有生效（全量接管需上游指向它，按域名分流需转发规则与默认上游正常），FakeIP/分流会失效。请重新保存一次「接管 53 端口」自动修复。');
} else if (obState === 'inactive') {
alerts.push('OpenBox 为「DNSMasq 转发」模式，但内核未运行或 ' + obPort + ' 端口未监听；AdGuard Home 过滤仍生效，但外网解析会失败。请在 OpenBox 面板启动内核。');
} else if (obState === 'conflict') {
alerts.push('OpenBox 当前使用「' + (d.openbox_dns_mode || 'hijack') + '」接管 DNS，会与「接管 53 端口」抢占 53。请把 OpenBox 的 DNS 接管改为「DNSMasq 转发」。');
} else if (obState === 'off') {
alerts.push('OpenBox 已安装但 DNS 接管处于关闭状态；需要 OpenBox 分流时请在 OpenBox 面板开启「DNSMasq 转发」。');
}
} else if (d.dns_mode !== 'none' && (obState === 'ok' || obState === 'upstream_broken' || obState === 'inactive')) {
alerts.push('检测到 OpenBox 使用「DNSMasq 转发」管理 DNSMasq 上游，与当前接管方式（' + shortModeLabel(d) + '）冲突，建议改用「接管 53 端口」。');
}
}
if (d.dns_mode === 'passwall') {
if (!d.passwall_enabled) {
alerts.push('未检测到启用中的 PassWall / PassWall2，查询会经 AdGuard Home 转给本机 DNSMasq（1745），不走 PassWall 分流。');
} else if (!d.dns_redirect) {
alerts.push('把查询收回 53 的规则没有生效，查询可能被 PassWall 的劫持抢走。请在「基础设置」重新保存一次「PassWall 前置」。');
} else {
var pswPort = String(d.passwall_dns_port || '');
var ups = String(d.upstream_current || '');
var upsPort = (ups.match(/:(\d+)\s*$/) || [])[1] || '';
if (pswPort && d.upstream_source !== 'custom' && upsPort !== pswPort) {
alerts.push('AdGuard Home 上游未指向当前 PassWall DNS 端口（' + pswPort +
'），插件会在端口稳定约 25 秒后自动跟随（短暂重启一次 AdGuard Home）。');
}
}
}
if (d.dns_mode === 'clashfirst') {
if (!d.openclash_running) {
alerts.push('Clash 内核未运行，前置链路无法生效。');
} else if (!d.openclash_redirect || d.openclash_redirect === '0') {
alerts.push('Clash 的 DNS 劫持未开启，客户端查询会绕过 AdGuard Home。');
} else if (!d.openclash_upstream_agh) {
alerts.push('未检测到指向 127.0.0.1:' + String(d.dns_port) + ' 的 Clash 上游，可保存一次设置或重启 Clash 使其生效。');
}
}
if (d.parental_auto_disabled) {
alerts.push('连不上 AdGuard 家长控制服务（family.adguard-dns.com），家长控制已自动关闭，避免全屋断网；代理可用后再开启。');
if (!state.parentalNotified) {
state.parentalNotified = true;
showToast('家长控制已自动关闭：连不上 AdGuard 服务端，继续开启会导致断网', 'bad');
}
} else {
state.parentalNotified = false;
if (d.parental_enabled && d.parental_service_ok === false) {
alerts.push('家长控制已开启，但连不上 AdGuard 家长控制服务，正在尝试自动关闭；若网络异常请手动关闭家长控制。');
}
}
var statsAuthFailed = !!(d.running && d.stats && d.stats.auth_failed);
if (statsAuthFailed) {
alerts.push('AdGuard Home 面板密码与插件保存的密码不一致，统计读取被拒绝（401）。若刚在 AdGuard Home 面板改过密码，点下方「同步 AGH 新密码」输入该密码即可自动同步，不重启服务；也可到「基础设置 → 插件设置 → 修改面板密码」重设。');
}
renderHeroAlerts(alerts, statsAuthFailed);
updateSteps(d);
updateOverview(d);
if (d.update_running && !state.updateTimer) {
showProgress();
startProgressPoll();
}
}
function shortModeLabel(d) {
switch (d && d.dns_mode) {
case 'takeover': return '接管 53';
case 'passwall': return 'PassWall 前置';
case 'upstream': return 'DNSMasq 上游';
case 'clashfirst': return 'Clash 前置';
case 'none': return '仅面板模式';
default: return modeLabel(d && d.dns_mode, d && d.passwall_flavor);
}
}
function setDot(el, kind) {
if (!el) return;
el.className = 'agh-dot' + (kind ? ' is-' + kind : '');
}
function renderHeroAlerts(list, withPasswordSync) {
var box = $('agh-hero-alerts');
if (!box) return;
if (!list || !list.length) {
box.hidden = true;
box.innerHTML = '';
return;
}
var html = '';
for (var i = 0; i < list.length; i++) {
html += '<p class="agh-hero-alert"><span class="agh-hero-alert-tag">配置建议</span><span>' + esc(list[i]) + '</span></p>';
}
box.innerHTML = html;
if (withPasswordSync) {
var btn = document.createElement('button');
btn.type = 'button';
btn.id = 'agh-stats-auth-sync-btn';
btn.className = 'agh-btn agh-btn-secondary agh-small-btn agh-hero-sync-btn';
btn.textContent = '同步 AGH 新密码';
btn.onclick = openPasswordSyncModal;
box.appendChild(btn);
}
box.hidden = false;
}
function updateOverview(d) {
var busy = d.update_running || d.action_running;
var actName = { restart: '重启中', apply: '应用设置中', set_password: '修改密码中' }[d.action_name] || '处理中';
var mode = d.dns_mode || 'none';
var svcKind = busy ? 'warn' : (d.running ? 'ok' : (d.enabled ? 'warn' : 'bad'));
var title = busy ? '正在应用配置…'
: (d.running ? (mode === 'none' ? '面板模式运行中' : 'DNS 过滤已开启')
: (d.enabled ? '服务已启用，尚未运行' : '服务已停止'));
var heroTitle = $('agh-hero-title');
if (heroTitle) heroTitle.textContent = title;
var heroState = $('agh-hero-state');
if (heroState) heroState.textContent = busy ? (d.update_running ? '内核安装中' : actName) : (d.running ? '运行中' : (d.enabled ? '已启用未运行' : '已停止'));
setDot($('agh-hero-dot'), svcKind);
var heroCore = $('agh-hero-core');
if (heroCore) heroCore.textContent = d.core ? '内核 ' + (d.version || '未知') : '内核未安装';
var lead = $('agh-hero-lead');
if (lead && !(d.stats && d.stats.ok)) {
lead.textContent = d.stats && d.stats.auth_failed
? '面板密码不一致，统计读取被拒绝；请到「基础设置 → 插件设置」重设密码。'
: (d.running
? '服务运行正常，正在读取过滤统计…'
: (d.core ? '内核已就绪，启用后即可开始拦截；也可以先到「基础设置」调整接管方式。' : '请先在下方完成第 1 步，安装 AdGuard Home 内核。'));
}
var chain = $('agh-hero-chain');
if (chain) {
var parts = String(modeChain(d) || '').split('→').map(function (x) { return x.trim(); }).filter(Boolean);
if (!parts.length) parts = [shortModeLabel(d)];
var chainHtml = '';
for (var i = 0; i < parts.length; i++) {
var label = 'UPSTREAM';
if (i === 0) label = 'LAN';
else if (/AGH|AdGuard/i.test(parts[i])) label = 'AdGuard Home';
else if (/DNSMasq/i.test(parts[i])) label = 'DNSMasq';
else if (/Clash/i.test(parts[i])) label = 'Clash DNS';
else if (/PassWall/i.test(parts[i])) label = 'PassWall DNS';
else if (/OpenBox/i.test(parts[i])) label = 'OpenBox';
if (i > 0) chainHtml += '<span class="agh-link"><span>→</span></span>';
chainHtml += '<span class="agh-node' + (i === 1 ? ' is-brand' : '') + '"><small>' + esc(label) + '</small><b>' + esc(parts[i]) + '</b></span>';
}
chain.innerHTML = chainHtml;
}
var stateText = $('agh-service-state-text');
if (stateText) stateText.textContent = busy ? (d.update_running ? '内核安装中' : actName) : (d.running ? '运行中' : (d.enabled ? '已启用，未运行' : '已停止'));
var stateHint = $('agh-service-state-hint');
if (stateHint) {
stateHint.textContent = d.running
? ('面板端口 ' + (d.web_port || '—') + ' · 开机自启' + (d.enabled ? '已开启' : '已关闭'))
: '服务未运行，DNS 已恢复为接管前状态。';
}
setDot($('agh-service-state-dot'), svcKind);
var statePill = $('agh-service-state-pill');
if (statePill) {
statePill.textContent = d.running ? '运行中' : (d.enabled ? '待启动' : '已停止');
statePill.className = 'agh-pill ' + (d.running ? 'agh-pill-ok' : 'agh-pill-muted');
}
markStep($('agh-step-core'), d.core ? 'done' : 'active', '1');
markStep($('agh-step-enable'), d.running ? 'done' : (d.core ? 'active' : ''), '2');
markStep($('agh-step-open'), d.running ? 'active' : '', '3');
}
function markStep(el, status, no) {
if (!el) return;
el.classList.toggle('is-done', status === 'done');
el.classList.toggle('is-active', status === 'active');
var n = el.querySelector('.agh-step-no');
if (n) n.textContent = status === 'done' ? '✓' : no;
}
function updateSteps(d) {
if (!d) return;
var busy = state.busy || d.action_running || d.update_running || state.pluginUpdating;
var installBtn = $('agh-install-btn');
var enableBtn = $('agh-enable-btn');
var panelLink = $('agh-panel-link');
var noLegacyTarget = d.channel === 'legacy' && !(d.core_update && d.core_update.latest);
var legacyRisk = d.channel === 'legacy' && d.legacy_config_risk;
if (installBtn) {
installBtn.disabled = busy || noLegacyTarget;
installBtn.textContent = d.core ? '重新安装/更新内核' : '安装内核';
}
var coreHint = $('agh-core-hint');
if (coreHint) {
var cu = d.core_update;
var hintText = '';
var hintWarn = false;
if (d.core) {
if (cu && cu.update && cu.latest) {
hintText = '已安装 ' + (d.version || '未知') + '，发现新版本 v' + cu.latest +
(cu.beta ? '（预发布版）' : '（正式版）') + '，点击「安装/更新内核」升级';
hintWarn = true;
} else {
var installedChannel = d.core_channel || (isCoreBeta(d) ? 'beta' : 'stable');
if (d.channel && d.channel !== installedChannel) {
hintText = '已安装 ' + (d.version || '未知') + '（' + channelLabel(installedChannel) +
'），当前为' + channelLabel(d.channel) + '通道' +
(cu && cu.latest ? '（目标 v' + cu.latest + '）' : '') +
'，点击「重新安装/更新内核」切换';
hintWarn = true;
} else {
hintText = '已安装，当前版本：' + (d.version || '未知');
if (isCoreBeta(d)) hintText += '（预发布版，升级大版本前会自动备份配置）';
}
}
} else {
hintText = d.update_running ? '正在安装...' : '尚未安装内核';
}
if (noLegacyTarget && !d.update_running) {
hintText = '旧版本通道暂无可用目标版本（版本检查未完成或只有一条正式版本线），请稍后刷新';
hintWarn = true;
}
if (legacyRisk && d.config_schema) {
hintText += '；当前配置为 schema ' + d.config_schema + '，且没有更旧的备份，旧版本内核会拒绝安装';
hintWarn = true;
}
coreHint.className = hintWarn ? 'agh-hint agh-warn' : 'agh-hint';
coreHint.textContent = hintText;
}
if (enableBtn) {
enableBtn.disabled = !d.core || busy;
enableBtn.textContent = d.running ? '重新应用设置' : '一键启用';
}
var enableHint = $('agh-enable-hint');
if (enableHint) {
if (!d.core) enableHint.textContent = '请先完成第 1 步。';
else if (d.running) enableHint.textContent = '服务正在运行。';
else if (d.enabled) enableHint.textContent = '已启用但当前未运行，请点击启动或查看日志。';
else enableHint.textContent = '内核已就绪，可以启用。';
}
if (panelLink) {
if (d.running) {
panelLink.href = panelUrl(d.web_port);
panelLink.className = 'agh-btn agh-btn-secondary';
panelLink.textContent = '打开 AGH 面板';
panelLink.removeAttribute('aria-disabled');
} else {
panelLink.href = '#';
panelLink.className = 'agh-btn agh-btn-secondary is-disabled';
panelLink.textContent = '服务未运行';
panelLink.setAttribute('aria-disabled', 'true');
}
}
var consoleHint = $('agh-console-hint');
if (consoleHint) {
consoleHint.textContent = d.running
? '面板地址：' + panelUrl(d.web_port)
: '启用服务后即可打开面板。';
}
var headerConsole = $('agh-header-console');
if (headerConsole) {
if (d.running) {
headerConsole.href = panelUrl(d.web_port);
headerConsole.className = 'agh-badge agh-badge-link';
headerConsole.removeAttribute('aria-disabled');
} else {
headerConsole.href = '#';
headerConsole.className = 'agh-badge agh-badge-link is-disabled';
headerConsole.setAttribute('aria-disabled', 'true');
}
}
var startBtn = $('agh-start-btn');
var stopBtn = $('agh-stop-btn');
var restartBtn = $('agh-restart-btn');
if (startBtn) startBtn.disabled = busy || d.running;
if (stopBtn) stopBtn.disabled = busy || (!d.running && !d.enabled);
if (restartBtn) restartBtn.disabled = busy || !d.core;
}
function fmtCount(value) {
if (value === null || value === undefined || value === '' || isNaN(Number(value))) return '-';
return Number(value).toLocaleString('zh-CN');
}
function setStatsAlert(text) {
var el = $('agh-stats-alert');
if (!el) return;
if (text) {
el.textContent = text;
el.hidden = false;
} else {
el.textContent = '';
el.hidden = true;
}
}
function renderStats(d, status) {
var keys = {
queries: 'agh-stat-queries',
blocked: 'agh-stat-blocked',
malware: 'agh-stat-malware',
adult: 'agh-stat-adult'
};
if (!d || d.ok === false) {
Object.keys(keys).forEach(function (k) {
var el = $(keys[k]);
if (el) el.textContent = '-';
});
var pctEl = $('agh-stat-blocked-pct');
if (pctEl) pctEl.textContent = '';
resetHeroStats();
setStatsAlert(status && status.running === false
? '服务未运行，暂无统计数据。'
: ((d && d.error) || '统计读取失败。'));
return;
}
Object.keys(keys).forEach(function (k) {
if (k === 'adult' || k === 'blocked') return;
var el = $(keys[k]);
if (el) el.textContent = fmtCount(d[k]);
});
var blockedEl = $('agh-stat-blocked');
if (blockedEl) blockedEl.textContent = fmtCount(d.blocked);
var q = Number(d.queries) || 0;
var b = Number(d.blocked) || 0;
var pct = q > 0 ? Math.round(b * 100 / q) : 0;
var blockedPctEl = $('agh-stat-blocked-pct');
if (blockedPctEl) blockedPctEl.textContent = q > 0 ? pct + '%' : '';
var adultEl = $('agh-stat-adult');
if (adultEl) {
adultEl.textContent = (d.adult_filter && !Number(d.adult)) ? '已启用' : fmtCount(d.adult);
}
var updated = $('agh-stats-updated');
if (updated) {
updated.textContent = '更新于 ' + new Date().toLocaleTimeString('zh-CN', { hour12: false });
}
var dial = $('agh-hero-dial');
if (dial) dial.style.setProperty('--agh-pct', String(pct));
var rateEl = $('agh-hero-rate');
if (rateEl) rateEl.textContent = q > 0 ? String(pct) : '0';
var lead = $('agh-hero-lead');
if (lead) {
if (q > 0) {
lead.innerHTML = '最近 24 小时已拦截 <b>' + fmtCount(b) + '</b> 次广告与跟踪请求，拦截率 <b>' + pct + '%</b>。';
} else {
lead.textContent = '最近 24 小时暂无 DNS 查询，使用一段时间后这里会显示拦截情况。';
}
}
setStatsAlert(d.protection === false ? '防护已关闭，统计数据不会更新；开启防护后恢复。' : '');
}
function resetHeroStats() {
var dial = $('agh-hero-dial');
if (dial) dial.style.setProperty('--agh-pct', '0');
var rateEl = $('agh-hero-rate');
if (rateEl) rateEl.textContent = '0';
}
async function refreshStatus(silent) {
try {
var d = await apiGet(U.status);
state.status = d;
if (d) applyLogsEnabled(d.logs_enabled !== false);
var authFailed = !!(d && d.stats && d.stats.auth_failed);
if (authFailed && !state.statsAuthWarned) {
state.statsAuthWarned = true;
showToast('面板密码与插件保存的密码不一致，统计已暂停；可在概览点「同步 AGH 新密码」恢复', 'bad');
}
if (!authFailed) state.statsAuthWarned = false;
state.statsAuthFailed = authFailed;
state.statsRetryAt = authFailed ? Date.now() + 30000 : 0;
renderStatus();
if (d && d.stats) renderStats(d.stats, d);
if (d.action_running && !state.busy) {
state.busy = true;
pollAction(null);
}
return true;
} catch (err) {
if (!silent) handleApiError(err);
return false;
}
}
async function manualRefreshStatus() {
var btn = $('agh-refresh-status');
if (!btn || btn.disabled) return;
var label = btn.textContent;
btn.disabled = true;
btn.classList.add('is-loading');
btn.textContent = '刷新中…';
var ok = await refreshStatus();
btn.classList.remove('is-loading');
btn.textContent = ok ? '已刷新' : '刷新失败';
setTimeout(function () {
btn.textContent = label;
btn.disabled = false;
}, 1200);
}
async function clearStats() {
if (!(await aghConfirm('将清空 AdGuard Home 的 DNS 查询与拦截统计，确定继续？'))) return;
var btn = $('agh-stats-clear');
if (btn) btn.disabled = true;
try {
await apiPost(U.statsClear, {});
showToast('统计数据已清空', 'ok');
} catch (err) {
handleApiError(err);
} finally {
if (btn) btn.disabled = false;
refreshStatus(true);
}
}
function renderSelftest(d) {
var list = $('agh-selftest-list');
if (!list) return;
var checks = (d && d.checks) || [];
if (!checks.length) {
list.innerHTML = '<li class="agh-hint">未获取到检测结果。</li>';
return;
}
list.innerHTML = checks.map(function (c) {
var lv = c.level || (c.ok ? 'ok' : 'fail');
var mark = lv === 'ok' ? '正常' : (lv === 'warn' ? '提示' : '异常');
var color = lv === 'ok' ? '' : (lv === 'warn' ? 'var(--agh-warning)' : 'var(--agh-danger)');
var cls = color ? ' style="color:' + color + '"' : '';
return '<li><b' + cls + '>' + mark + ' · ' + esc(c.label) + '</b><br>'
+ '<span class="agh-hint">' + esc(c.detail || '') + '</span></li>';
}).join('');
}
function openSelftestModal() {
var modal = $('agh-selftest-modal');
if (modal) modal.hidden = false;
}
function closeSelftestModal() {
var modal = $('agh-selftest-modal');
if (modal) modal.hidden = true;
}
function selftestSummary(checks) {
var fail = 0;
var warn = 0;
checks.forEach(function (c) {
var lv = c.level || (c.ok ? 'ok' : 'fail');
if (lv === 'fail') fail++;
else if (lv === 'warn') warn++;
});
if (!fail && !warn) return '全部检查正常。';
var parts = [];
if (fail) parts.push(fail + ' 项异常');
if (warn) parts.push(warn + ' 项提示');
return '发现 ' + parts.join('、') + '。';
}
async function runSelftest() {
var btn = $('agh-selftest-btn');
var retry = $('agh-selftest-retry');
var summary = $('agh-selftest-summary');
var list = $('agh-selftest-list');
openSelftestModal();
if (list) list.innerHTML = '<li class="agh-hint">检测中...</li>';
if (summary) summary.textContent = '';
if (btn) {
btn.disabled = true;
btn.textContent = '检测中...';
}
if (retry) retry.disabled = true;
try {
var d = await apiGet(U.selftest);
renderSelftest(d);
if (summary) summary.textContent = selftestSummary((d && d.checks) || []);
} catch (err) {
if (summary) summary.textContent = '检测失败。';
handleApiError(err, list);
} finally {
if (btn) {
btn.disabled = false;
btn.textContent = '开始检测';
}
if (retry) retry.disabled = false;
}
}
function renderLegacy(d) {
var card = $('agh-legacy-card');
if (!card) return;
var items = (d && d.items) || [];
if (!items.length || d.ok === false) {
card.style.display = 'none';
return;
}
card.style.display = '';
$('agh-legacy-count').textContent = items.length + ' 项';
$('agh-legacy-list').innerHTML = items.map(function (it) {
return '<li><b>' + esc(it.name) + '</b>：<code>' + esc(it.path) + '</code><br><span class="agh-hint">' + esc(it.note) + '</span></li>';
}).join('');
}
async function loadLegacyScan() {
try {
var d = await apiPost(U.legacyScan, {});
renderLegacy(d);
} catch (err) {
/* 旧版扫描失败不打扰正常使用 */
}
}
async function cleanLegacy() {
if (!(await aghConfirm('将停止并禁用旧服务、删除旧版插件文件，删除前自动备份。确定继续？'))) return;
var btn = $('agh-legacy-clean');
if (btn) btn.disabled = true;
try {
var d = await apiPost(U.legacyClean, {});
showToast('已清理 ' + (d.removed || 0) + ' 项，备份：' + (d.backup || '-'), 'ok');
await loadLegacyScan();
} catch (err) {
handleApiError(err);
} finally {
if (btn) btn.disabled = false;
}
}
function filterSource(url) {
var u = String(url || '');
var m = u.match(/^[a-z][a-z0-9+.-]*:\/\/([^\/?#]*)/i);
var host = (m ? m[1] : '').toLowerCase();
host = host.replace(/^[^@]*@/, '').replace(/:\d+$/, '');
if (!host) return '';
var isHost = function (name) {
return host === name || host.slice(-(name.length + 1)) === '.' + name;
};
if (/(^|\.)jsdelivr\.net$/.test(host)) return 'jsDelivr';
if (/(^|\.)gh-?proxy(\.|$)/.test(host) || /(^|\.)ghfast(\.|$)/.test(host)) return 'GitHub 反代';
if (isHost('github.com') || isHost('githubusercontent.com')) return 'GitHub 直连';
return host;
}
function filterUpdatedAgo(f) {
var secs;
if (f && typeof f.updated_ago === 'number') {
secs = f.updated_ago;
} else {
var t = Date.parse(String((f && f.last_updated) || ''));
if (isNaN(t)) return null;
secs = (Date.now() - t) / 1000;
}
var hours = secs / 3600;
if (hours < 0) hours = 0;
var text;
if (secs < 60) {
text = '刚刚更新';
} else if (hours < 1) {
text = Math.floor(secs / 60) + ' 分钟前';
} else if (hours < 24) {
text = Math.floor(hours) + ' 小时前';
} else {
text = Math.floor(hours / 24) + ' 天前';
}
return { text: text, stale: hours >= 48 };
}
var PRESET_ORDER = {
security: 0, chinese: 1, tracking: 2, ads: 3, annoyances: 4, intl: 5, allowlist: 6
};
function filterSortKey(f) {
var url = String((f && f.url) || '');
var m = url.match(/\/(?:512|1024|2048)\/([a-z]+)\.txt(?:[?#]|$)/);
var name = m ? m[1] : (/\/allowlist\.txt(?:[?#]|$)/.test(url) ? 'allowlist' : '');
var idx = PRESET_ORDER[name];
return typeof idx === 'number' ? idx : 100;
}
function renderFilters(d) {
var list = $('agh-filter-list');
if (!list) return;
var filters = toList(d && d.filters).slice().sort(function (a, b) {
return filterSortKey(a) - filterSortKey(b);
});
if (!filters.length) {
list.innerHTML = '<div class="agh-empty">还没有订阅规则</div>';
return;
}
var html = '';
var rowHtml = '';
for (var i = 0; i < filters.length; i++) {
var f = filters[i];
var wl = f.whitelist ? '1' : '0';
var tag = f.whitelist ? ' <span class="agh-rule-tag">白名单</span>' : '';
var src = filterSource(f.url);
var ago = filterUpdatedAgo(f);
var updatedHtml = ago
? '<span class="agh-rule-meta agh-rule-updated' + (ago.stale ? ' is-stale' : '') + '">' +
esc(ago.text) + '</span>'
: '';
rowHtml += '<div class="agh-rule" data-url="' + esc(f.url) + '" data-name="' + esc(f.name || f.url) + '" data-whitelist="' + wl + '" title="' + esc(f.url) + '">' +
'<input type="checkbox" class="agh-filter-toggle" ' + (f.enabled ? 'checked' : '') + '>' +
'<span class="agh-rule-name">' + esc(f.name || f.url) + tag + '</span>' +
(src ? '<span class="agh-rule-source">' + esc(src) + '</span>' : '') +
updatedHtml +
'<span class="agh-rule-meta agh-rule-count">' + (f.rules_count || 0) + ' 条</span>' +
'<button type="button" class="agh-btn agh-btn-danger agh-small-btn agh-filter-remove">删除</button>' +
'</div>';
if (i % 2 === 1 || i === filters.length - 1) {
html += '<div class="agh-rule-row">' + rowHtml + '</div>';
rowHtml = '';
}
}
list.innerHTML = html;
Array.prototype.slice.call(list.querySelectorAll('.agh-filter-toggle')).forEach(function (el) {
el.onchange = function () {
var row = el.closest('.agh-rule');
filtersAction({
action: 'toggle',
url: row.getAttribute('data-url'),
name: row.getAttribute('data-name'),
whitelist: row.getAttribute('data-whitelist'),
enabled: el.checked ? '1' : '0'
});
};
});
Array.prototype.slice.call(list.querySelectorAll('.agh-filter-remove')).forEach(function (el) {
el.onclick = async function () {
var row = el.closest('.agh-rule');
if (!(await aghConfirm('删除规则列表「' + row.getAttribute('data-name') + '」？'))) return;
filtersAction({
action: 'remove',
url: row.getAttribute('data-url'),
whitelist: row.getAttribute('data-whitelist')
});
};
});
}
function toList(value) {
if (!value) return [];
if (Array.isArray(value)) return value;
var out = [];
if (typeof value === 'object') {
for (var k in value) {
if (Object.prototype.hasOwnProperty.call(value, k)) out.push(value[k]);
}
}
return out;
}
function applyFilterMasterLock() {
var master = $('agh-filter-enabled');
var on = !master || master.checked;
['agh-filter-adult', 'agh-filter-parental', 'agh-filter-safesearch', 'agh-filter-safebrowsing']
.forEach(function (id) {
var el = $(id);
if (!el) return;
el.disabled = !on;
var box = el.closest ? el.closest('.agh-field, .agh-switch-tile') : null;
if (box) box.classList.toggle('is-locked', !on);
});
}
function setFilterFlags(d) {
var map = {
filtering_enabled: 'agh-filter-enabled',
parental: 'agh-filter-parental',
safesearch: 'agh-filter-safesearch',
safebrowsing: 'agh-filter-safebrowsing'
};
for (var k in map) {
if (!Object.prototype.hasOwnProperty.call(map, k)) continue;
var el = $(map[k]);
if (el) el.checked = !!d[k];
}
var rules = $('agh-filter-rules');
if (rules && !state.rulesDirty) rules.value = toList(d.user_rules).join('\n');
var adultEl = $('agh-filter-adult');
if (adultEl) {
var nsfw = findAdultFilter(d.filters);
adultEl.checked = !!(nsfw && nsfw.enabled);
if (nsfw && nsfw.enabled && nsfw.url !== ADULT_FILTER_URL && !state.adultMigrated) {
state.adultMigrated = true;
toggleAdultFilter(true);
}
}
var dohEl = $('agh-filter-doh');
if (dohEl) {
var userRules = toList(d.user_rules).map(function (x) { return String(x).trim(); });
var hit = 0;
for (var j = 0; j < DOH_RULES.length; j++) {
if (userRules.indexOf(DOH_RULES[j]) >= 0) hit++;
}
dohEl.checked = hit === DOH_RULES.length;
}
applyFilterMasterLock();
updateSwitchStates();
}
async function toggleAdultFilter(on) {
var found = findAdultFilter(state.filters);
if (!on) {
if (!found) return true;
return filtersAction({ action: 'remove', url: found.url, whitelist: '0' });
}
if (found && found.url === ADULT_FILTER_URL) {
if (found.enabled) return;
return filtersAction({
action: 'toggle',
url: ADULT_FILTER_URL,
name: found.name || ADULT_FILTER_NAME,
whitelist: '0',
enabled: '1'
});
}
if (found) {
var ok = await filtersAction({ action: 'remove', url: found.url, whitelist: '0' });
if (!ok) return;
}
return filtersAction({
action: 'add',
name: ADULT_FILTER_NAME,
url: ADULT_FILTER_URL,
whitelist: '0'
});
}
function toggleDohBlock(on) {
var ta = $('agh-filter-rules');
var lines = ta ? ta.value.split('\n') : [];
var out = [];
var seen = {};
for (var i = 0; i < lines.length; i++) {
var s = lines[i].trim();
if (!s) continue;
if (DOH_RULES.indexOf(s) >= 0 || DOH_DOMAINS.indexOf(s) >= 0) continue;
if (!seen[s]) {
seen[s] = 1;
out.push(s);
}
}
if (on) {
for (var k = 0; k < DOH_RULES.length; k++) out.push(DOH_RULES[k]);
}
if (ta) ta.value = out.join('\n');
state.rulesDirty = false;
return filtersAction({ action: 'rules', rules: out.join('\n') });
}
function markMemoryTier(filters, data) {
var used = {};
toList(filters).forEach(function (f) {
if (!f || !f.enabled) return;
var m = String(f.url || '').match(/\/(512|1024|2048)\/[^/]+\.txt(?:\?|$)/);
if (m) used[m[1]] = (used[m[1]] || 0) + 1;
});
var best = '';
var total = 0;
for (var t in used) {
total += used[t];
if (used[t] > (used[best] || 0)) best = t;
}
var wrap = $('agh-memory-trim');
if (wrap) {
Array.prototype.slice.call(wrap.querySelectorAll('button')).forEach(function (b) {
b.classList.toggle('is-active', b.getAttribute('data-tier') === best);
});
renderMemoryDrift(best, data);
}
renderMemoryLow(total, data);
}
function renderMemoryDrift(best, data) {
var box = $('agh-memory-drift');
if (!box) return;
var tier = data && data.mem_tier;
if (state.rulesMode === 'custom' || !best || !tier || best === tier) {
box.hidden = true;
box.innerHTML = '';
return;
}
var label = function (v) {
return v === '512' ? '512MB' : (v === '1024' ? '1GB' : '2GB 及以上');
};
var mem = data.mem_total_mb ? ('约 ' + Math.round(data.mem_total_mb / 1024 * 10) / 10 + 'GB') : '';
box.hidden = false;
box.innerHTML = '';
var text = document.createElement('span');
text.textContent = '当前订阅为 ' + label(best) + ' 档，设备内存' + (mem ? ' ' + mem + ' ' : '') +
'建议用 ' + label(tier) + ' 档。';
var btn = document.createElement('button');
btn.type = 'button';
btn.className = 'agh-btn agh-btn-secondary agh-small-btn';
btn.textContent = '切换到 ' + label(tier);
btn.onclick = function () {
var target = $('agh-memory-trim');
var hit = null;
if (target) {
Array.prototype.slice.call(target.querySelectorAll('button')).forEach(function (b) {
if (b.getAttribute('data-tier') === tier) hit = b;
});
}
if (hit) hit.click();
};
box.appendChild(text);
box.appendChild(btn);
}
function renderMemoryLow(presetCount, data) {
var box = $('agh-memory-low');
if (!box) return;
if (!(data && data.mem_low) || presetCount > 2 || state.rulesMode === 'custom') {
box.hidden = true;
box.textContent = '';
return;
}
box.hidden = false;
box.textContent = '设备内存偏小，预置列表只写入安全防护与跟踪统计 2 个；' +
'需要更强拦截可手动切换到 512MB 档，但会明显占用可用内存。';
}
async function loadFilters(silent) {
var msg = $('agh-filters-msg');
var list = $('agh-filter-list');
if (!silent && list && !list.querySelector('.agh-rule')) list.innerHTML = '<div class="agh-empty">读取中...</div>';
try {
var d = await apiGet(U.filters);
if (!d.ok) throw new Error(d.error || '读取失败');
state.filters = toList(d.filters);
state.rulesMode = d.rules_mode === 'custom' ? 'custom' : 'preset';
setFilterFlags(d);
markMemoryTier(d.filters, d);
renderFilters(d);
state.presetSource = d.preset_source || 'auto';
if (state.presetSource !== 'auto' && state.presetSource !== 'jsdelivr' && state.presetSource !== 'github') state.presetSource = 'auto';
state.presetSourceActive = d.preset_source_active || '';
renderRulesMode(state.rulesMode);
var trimBox = document.querySelector('.agh-memory-trim');
if (trimBox) trimBox.classList.remove('is-loading');
var srcSel = $('agh-preset-source');
if (srcSel) {
srcSel.value = state.presetSource;
if (state.presetSource === 'auto' && state.presetSourceActive) {
srcSel.title = '自动选择，当前走 ' + state.presetSourceActive.replace(/^https?:\/\//, '');
} else {
srcSel.title = '预置订阅从哪个源下载；自动会先测速再挑可用源，切换后已有列表会自动改到新源';
}
}
var intervalSel = $('agh-filter-interval');
if (intervalSel && d.interval) intervalSel.value = String(d.interval);
if (!silent) setMsg(msg, '', '');
} catch (err) {
var trimBoxErr = document.querySelector('.agh-memory-trim');
if (trimBoxErr) trimBoxErr.classList.remove('is-loading');
if (silent) return;
handleApiError(err, msg);
if (list) list.innerHTML = '<div class="agh-empty">读取失败</div>';
}
}
function filterMsgEl(action) {
return $(action === 'feature' ? 'agh-switch-msg' : 'agh-filters-msg');
}
async function filtersAction(data) {
var msg = filterMsgEl(data && data.action);
try {
await apiPost(U.filtersSave, data);
showToast('已生效', 'ok');
await loadFilters();
return true;
} catch (err) {
handleApiError(err, msg);
await loadFilters(true);
return false;
}
}
function bindFilterSwitch(id, feature) {
var el = $(id);
if (!el) return;
el.onchange = function () {
if (id === 'agh-filter-enabled') applyFilterMasterLock();
filtersAction({ action: 'feature', feature: feature, value: el.checked ? '1' : '0' });
};
}
function bindParentalSwitch() {
var el = $('agh-filter-parental');
if (!el) return;
el.onchange = async function () {
var adult = $('agh-filter-adult');
var adultWasOn = !!(adult && adult.checked);
if (el.checked && adultWasOn) {
if (adult) adult.checked = false;
var ok = await toggleAdultFilter(false);
if (!ok) {
el.checked = false;
return;
}
}
filtersAction({ action: 'feature', feature: 'parental', value: el.checked ? '1' : '0' });
};
}
function setFilterBusy(value) {
state.filterBusy = value;
var trim = $('agh-memory-trim');
if (trim) {
Array.prototype.slice.call(trim.querySelectorAll('button')).forEach(function (b) {
b.disabled = value;
});
}
var srcSel = $('agh-preset-source');
if (srcSel) srcSel.disabled = value;
var refreshBtn = $('agh-filter-refresh');
if (refreshBtn) refreshBtn.disabled = value;
var intervalSel = $('agh-filter-interval');
if (intervalSel) intervalSel.disabled = value;
var modeBtn = $('agh-rules-mode-btn');
if (modeBtn) modeBtn.disabled = value;
}
function bindMemoryTrim() {
var wrap = $('agh-memory-trim');
if (!wrap) return;
var msg = $('agh-memory-trim-msg');
Array.prototype.slice.call(wrap.querySelectorAll('button')).forEach(function (btn) {
btn.onclick = async function () {
if (state.filterBusy) return;
var tier = btn.getAttribute('data-tier');
var label = tier === '512' ? '512MB' : (tier === '1024' ? '1GB' : '2GB 及以上');
if (!(await aghConfirm('切换到 ' + label + ' 规则档位？会移除其它档位的预置列表。'))) return;
Array.prototype.slice.call(wrap.querySelectorAll('button')).forEach(function (b) {
b.classList.toggle('is-active', b === btn);
});
setFilterBusy(true);
if (msg) msg.textContent = '正在切换...';
try {
var d = await apiPost(U.filtersSave, { action: 'trim', tier: tier });
var text = label + '：已订阅 ' + (d.kept || 0) + ' 个列表，变更 ' + (d.changed || 0) + ' 项';
var skipped = toList(d.skipped).length;
if (skipped) text += '，跳过 ' + skipped + ' 个不可用列表';
if (msg) msg.textContent = text;
showToast('已切换档位', 'ok');
await loadFilters();
} catch (err) {
if (msg) msg.textContent = '';
handleApiError(err, msg);
await loadFilters(true);
} finally {
setFilterBusy(false);
}
};
});
}
function renderRulesMode(mode) {
var custom = mode === 'custom';
var presetBox = $('agh-preset-only');
if (presetBox) presetBox.hidden = custom;
var btn = $('agh-rules-mode-btn');
if (btn) btn.textContent = custom ? '切回预置档位' : '使用自定义规则';
var note = $('agh-rules-mode-note');
if (!note) return;
note.hidden = !custom;
note.textContent = custom ? '自定义规则模式（自动更新仍生效）' : '';
}
function bindRulesMode() {
var btn = $('agh-rules-mode-btn');
if (!btn) return;
btn.onclick = async function () {
if (state.filterBusy) return;
var toCustom = state.rulesMode !== 'custom';
var msg = $('agh-filters-msg');
if (toCustom) {
var ok = await aghConfirm('切换到自定义规则会立即删除全部预置档位列表（含预置白名单），' +
'删除后不会自动恢复；你自己添加的订阅不受影响。确定切换？');
if (!ok) return;
}
setFilterBusy(true);
if (msg) msg.textContent = toCustom ? '正在删除预置规则...' : '正在切换...';
try {
var d = await apiPost(U.filtersSave, { action: toCustom ? 'custom_mode' : 'preset_mode' });
var text = toCustom
? ('已切换为自定义规则，移除 ' + (d.removed || 0) + ' 个预置列表')
: '已切回预置档位，请选择需要的档位';
if (msg) msg.textContent = text;
showToast(text, 'ok');
await loadFilters();
} catch (err) {
if (msg) msg.textContent = '';
handleApiError(err, msg);
await loadFilters(true);
} finally {
setFilterBusy(false);
}
};
}
function bindPresetSource() {
var sel = $('agh-preset-source');
if (!sel) return;
sel.onchange = async function () {
if (state.filterBusy) {
sel.value = state.presetSource || 'auto';
return;
}
var msg = $('agh-filters-msg');
var prev = state.presetSource || 'auto';
var val = sel.value;
setFilterBusy(true);
if (msg) msg.textContent = val === 'auto' ? '正在测速并切换下载源...' : '正在切换下载源...';
try {
var d = await apiPost(U.filtersSave, { action: 'preset_source', source: val });
state.presetSource = val;
var failedCount = Array.isArray(d.failed)
? d.failed.length
: (d.failed ? Object.keys(d.failed).length : 0);
var text = '下载源已切换，迁移 ' + (d.migrated || 0) + ' 个列表';
if (failedCount) text += '，失败 ' + failedCount + ' 个';
if (msg) msg.textContent = text;
showToast(text, 'ok');
await loadFilters(true);
} catch (err) {
sel.value = prev;
if (msg) msg.textContent = '';
handleApiError(err, msg);
await loadFilters(true);
} finally {
setFilterBusy(false);
}
};
}
function bindFilterInterval() {
var sel = $('agh-filter-interval');
if (!sel) return;
sel.onchange = async function () {
var msg = $('agh-filter-interval-msg');
var val = sel.value;
try {
await apiPost(U.filtersSave, { action: 'interval', interval: val });
if (msg) msg.textContent = '已改为每 ' + val + ' 小时更新';
showToast('自动更新间隔已生效', 'ok');
} catch (err) {
handleApiError(err, msg);
await loadFilters(true);
}
};
}
function bindFilterRefresh() {
var btn = $('agh-filter-refresh');
if (!btn) return;
btn.onclick = async function () {
if (state.filterBusy) return;
var msg = $('agh-filters-msg');
setFilterBusy(true);
btn.textContent = '更新中...';
if (msg) msg.textContent = '正在更新订阅规则...';
try {
var d = await apiPost(U.filtersSave, { action: 'refresh' });
var text = (typeof d.updated === 'number')
? ('规则已更新，刷新 ' + d.updated + ' 个列表')
: '规则已更新';
if (msg) msg.textContent = text;
showToast(text, 'ok');
await loadFilters(true);
} catch (err) {
if (msg) msg.textContent = '';
handleApiError(err, msg);
await loadFilters(true);
} finally {
btn.textContent = '更新规则';
setFilterBusy(false);
}
};
}
setInterval(function () {
if (document.hidden) return;
if (!state.filters || !state.filters.length) return;
var list = $('agh-filter-list');
if (list && list.querySelector('.agh-rule')) renderFilters({ filters: state.filters });
}, 60000);
function queryTimeParts(t) {
var raw = String(t || '').trim();
var d = new Date(raw);
if (!isNaN(d.getTime())) {
var pad = function (n) { return (n < 10 ? '0' : '') + n; };
return {
date: pad(d.getMonth() + 1) + '-' + pad(d.getDate()),
clock: pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds())
};
}
var s = raw.replace('T', ' ');
var parts = s.split(' ');
if (parts.length > 1) {
return { date: parts[0].slice(5), clock: parts[1].slice(0, 8) };
}
return { date: '', clock: (parts[0] || '').slice(0, 8) };
}
function queryClient(item) {
if (item.client_name) return item.client_name + ' (' + item.client + ')';
return item.client || '';
}
function renderQueryLog(items, append) {
var el = $('agh-querylog-list');
if (!el) return;
var list = items || [];
if (!list.length && !append) {
el.innerHTML = '<tr><td colspan="6"><div class="agh-empty">没有符合条件的查询记录</div></td></tr>';
return;
}
var html = list.map(function (it) {
var blocked = it.blocked !== undefined
? !!it.blocked
: (String(it.reason || '').indexOf('Filtered') >= 0);
var rule = it.rule || '';
if (it.filter_name) rule += (rule ? ' · ' : '') + it.filter_name;
var elapsed = it.elapsed_ms ? (Number(it.elapsed_ms).toFixed(0) + 'ms') : '';
var tp = queryTimeParts(it.time);
return '<tr>' +
'<td class="agh-query-time"><span class="agh-query-date">' + esc(tp.date) + '</span>' + esc(tp.clock) + '</td>' +
'<td class="agh-query-client" title="' + esc(queryClient(it)) + '">' + esc(queryClient(it)) + '</td>' +
'<td class="agh-query-domain" title="' + esc(it.domain) + '">' + esc(it.domain) + '</td>' +
'<td class="agh-query-rule" title="' + esc(rule) + '">' + esc(rule || '-') + '</td>' +
'<td class="agh-query-elapsed">' + esc(elapsed) + '</td>' +
'<td class="' + (blocked ? 'agh-log-block' : 'agh-log-ok') + '">' +
(blocked ? '已拦截' : '已放行') + '</td>' +
'</tr>';
}).join('');
if (append) el.insertAdjacentHTML('beforeend', html);
else el.innerHTML = html;
}
async function loadQueryPage(index) {
if (state.logsEnabled === false) return;
var list = $('agh-querylog-list');
var info = $('agh-querylog-pageinfo');
var prev = $('agh-querylog-prev');
var next = $('agh-querylog-next');
if (index < 0) index = 0;
state.queryPage = index;
if (info) info.textContent = '第 ' + (index + 1) + ' 页';
if (prev) prev.disabled = index === 0;
if (next) next.disabled = true;
if (!state.queryPages[index]) {
if (list && list.querySelectorAll('tr').length <= 1) {
list.innerHTML = '<tr><td colspan="6"><div class="agh-empty">读取中...</div></td></tr>';
}
var params = new URLSearchParams();
params.set('limit', '20');
if (state.queryStatus) params.set('status', state.queryStatus);
if (state.querySearch) params.set('search', state.querySearch);
var cursor = state.queryCursors[index] || '';
if (cursor) params.set('older_than', cursor);
try {
var d = await apiGet(U.querylog + '?' + params.toString());
if (!d.ok) throw new Error(d.error || '读取失败');
var items = Array.isArray(d.data) ? d.data : [];
state.queryPages[index] = items;
state.queryMore[index] = !!d.more;
if (items.length) {
state.queryCursors[index + 1] = d.cursor || items[items.length - 1].time;
}
} catch (err) {
if (list) list.innerHTML = '<tr><td colspan="6"><div class="agh-empty">' + esc(err.message || '读取失败') + '</div></td></tr>';
return;
}
}
renderQueryLog(state.queryPages[index] || [], false);
if (next) next.disabled = !state.queryMore[index];
}
function resetQueryLog() {
state.queryPages = [];
state.queryCursors = [''];
state.queryMore = [];
loadQueryPage(0);
}
function reloadQueryPage() {
delete state.queryPages[state.queryPage];
loadQueryPage(state.queryPage);
}
function setSelectDays(id, days, fallback) {
var sel = $(id);
if (!sel) return;
var value = String(days || fallback || 30);
var has = Array.prototype.slice.call(sel.options).some(function (opt) {
return opt.value === value;
});
if (!has) {
var extra = document.createElement('option');
extra.value = value;
extra.textContent = value + ' 天（当前）';
sel.appendChild(extra);
}
setSelectValue(id, value);
}
function pollAction(onDone) {
if (state.actionTimer) clearTimeout(state.actionTimer);
var ticks = 0;
state.busy = true;
updateSteps(state.status);
async function tick() {
ticks++;
try {
var d = await apiGet(U.status);
state.status = d;
renderStatus();
if (d && !d.action_running) {
state.busy = false;
updateSteps(d);
if (onDone) onDone(d);
showToast('操作完成', 'ok');
return;
}
} catch (err) {
handleApiError(err);
if (isLoginError(err)) {
state.busy = false;
updateSteps(state.status);
return;
}
}
if (ticks < 30) {
state.actionTimer = setTimeout(tick, 1500);
} else {
state.busy = false;
updateSteps(state.status);
showToast('操作仍在后台执行，请稍后刷新页面', 'warn');
}
}
tick();
}
async function postService(action, confirmText) {
if (confirmText && !(await aghConfirm(confirmText))) return;
state.busy = true;
updateSteps(state.status);
apiPost(U.service, { action: action }).then(function () {
showToast('正在执行，请稍候...', 'ok');
pollAction();
}).catch(function (err) {
state.busy = false;
updateSteps(state.status);
handleApiError(err);
});
}
function updateProgressBar(logText, running, done) {
var bar = $('agh-progress-bar');
if (!bar) return;
var fill = bar.querySelector('i');
var matches = String(logText || '').match(/下载进度：\d+%/g);
var pct = -1;
if (matches && matches.length) {
pct = parseInt(matches[matches.length - 1].replace(/[^0-9]/g, ''), 10);
}
if (done) {
bar.classList.remove('is-indeterminate');
if (fill) fill.style.width = '100%';
return;
}
if (!running) {
bar.classList.remove('is-indeterminate');
if (fill) fill.style.width = '0';
return;
}
if (pct < 0) {
bar.classList.add('is-indeterminate');
if (fill) fill.style.width = '';
return;
}
bar.classList.remove('is-indeterminate');
if (fill) fill.style.width = Math.max(2, Math.min(100, pct)) + '%';
}
function showProgress(text) {
var modal = $('agh-core-progress-modal');
if (modal) modal.hidden = false;
var closeBtn = $('agh-progress-close');
if (closeBtn) closeBtn.hidden = true;
var log = $('agh-progress-log');
if (log && text) log.textContent = text;
var stateEl = $('agh-progress-state');
if (stateEl) stateEl.textContent = '';
updateProgressBar('', true, false);
}
function hideProgress() {
var modal = $('agh-core-progress-modal');
if (modal) modal.hidden = true;
updateProgressBar('', true, false);
}
function closeProgress() {
if (state.updateTimer) return;
hideProgress();
}
function startProgressPoll() {
if (state.updateTimer) return;
var ticks = 0;
state.updateTimer = true;
state.busy = true;
state.updateStart = Date.now();
async function tick() {
ticks++;
var closeBtn = $('agh-progress-close');
try {
var d = await apiGet(U.coreProgress);
var log = $('agh-progress-log');
if (log && d && d.log) {
log.textContent = d.log;
log.scrollTop = log.scrollHeight;
}
var stateEl = $('agh-progress-state');
if (d && d.running) {
var elapsed = Math.max(0, Math.round((Date.now() - state.updateStart) / 1000));
if (stateEl) stateEl.textContent = '进行中 · ' + elapsed + ' 秒';
updateProgressBar(log ? log.textContent : '', true, false);
ticks = 0;
state.updateTimer = setTimeout(tick, 2000);
return;
}
if (d && typeof d.code === 'number') {
state.updateTimer = null;
state.busy = false;
if (stateEl) stateEl.textContent = d.code === 0 ? '完成' : ('失败（错误码 ' + d.code + '）');
updateProgressBar('', false, d.code === 0);
if (closeBtn) closeBtn.hidden = false;
refreshStatus(true);
showToast(d.code === 0 ? '内核安装/更新完成' : '安装失败，请查看日志', d.code === 0 ? 'ok' : 'bad');
return;
}
if (ticks < 8) {
if (stateEl) stateEl.textContent = '等待任务启动...';
state.updateTimer = setTimeout(tick, 1500);
} else {
state.updateTimer = null;
state.busy = false;
if (stateEl) stateEl.textContent = '未检测到任务';
if (closeBtn) closeBtn.hidden = false;
showToast('未能启动安装任务，请查看运行日志', 'bad');
}
} catch (err) {
state.updateTimer = null;
state.busy = false;
if (closeBtn) closeBtn.hidden = false;
handleApiError(err);
}
}
tick();
}
async function installCore() {
if (state.pluginUpdating) return;
var st = state.status || {};
var cu = st.core_update || {};
var target = cu.latest
? ('v' + cu.latest + (cu.beta ? '（预发布版）' : '（正式版）'))
: '当前通道的最新内核';
var risk = (st.channel === 'legacy' && st.legacy_config_risk)
? '当前配置可能不被旧版本内核支持，且没有更旧的配置备份，安装会被取消。'
: '';
if (!(await aghConfirm('将安装 ' + target + '，需要从下载源获取，可能需要几分钟。' + risk + '确定继续？'))) return;
showProgress('正在启动安装任务...');
state.busy = true;
updateSteps(state.status);
apiPost(U.coreInstall, {}).then(function () {
startProgressPoll();
}).catch(function (err) {
state.busy = false;
updateSteps(state.status);
handleApiError(err);
});
}
function renderPluginNotes(el, text) {
var lines = String(text || '').replace(/\r/g, '').split('\n');
var list = null;
var skipping = false;
var stopped = false;
el.innerHTML = '';
for (var i = 0; i < lines.length; i += 1) {
var line = lines[i].trim();
if (!line) { list = null; continue; }
var ver = line.match(/^【(v[^】]+)】$/);
if (ver) {
skipping = false;
list = null;
var head = document.createElement('div');
head.className = 'agh-notes-ver';
head.textContent = ver[1];
el.appendChild(head);
continue;
}
if (/^更新内容$/.test(line)) { skipping = false; list = null; continue; }
if (/^安装/.test(line)) { skipping = true; stopped = true; list = null; continue; }
if (skipping) continue;
var item = line.match(/^[•·]\s*(.*)$/);
if (item) {
if (!list) {
list = document.createElement('ul');
list.className = 'agh-notes-list';
el.appendChild(list);
}
var li = document.createElement('li');
li.textContent = item[1];
list.appendChild(li);
continue;
}
list = null;
var p = document.createElement('p');
p.textContent = line;
el.appendChild(p);
}
if (!el.childNodes.length) {
el.textContent = stopped ? '该版本未提供单独的更新要点，请查看完整更新日志。' : '该版本未在 Release 中提供更新说明。';
}
}
function syncPluginNotes() {
var p = (state.status && state.status.plugin) || {};
var latest = p.latest || state.pluginLatest || '';
var notes = String(p.notes || '').trim();
var select = $('agh-plugin-version-input');
var target = (select && select.value) || latest;
var otherVersion = !!(target && latest && target !== latest);
var start = $('agh-plugin-update-start');
if (start) start.textContent = (target && p.current && target === p.current) ? '强制更新' : '开始更新';
var link = $('agh-plugin-update-notes-link');
if (link) {
if (state.pluginUrl) link.href = state.pluginUrl;
link.hidden = !state.pluginUrl;
link.textContent = (latest && !otherVersion) ? ('查看 v' + latest + ' 完整更新日志') : '查看完整更新日志';
}
var notesBox = $('agh-plugin-update-notes');
var notesBody = $('agh-plugin-update-notes-body');
var notesTitle = $('agh-plugin-update-notes-title');
if (!notesBox || !notesBody) return;
if (otherVersion) {
notesBox.hidden = true;
return;
}
notesBox.hidden = false;
notesBox.classList.toggle('is-empty', !notes);
var multi = (notes.match(/【v/g) || []).length > 1;
if (notesTitle) {
notesTitle.textContent = multi
? ('升级到 v' + latest + ' 的更新内容')
: (latest ? ('v' + latest + ' 更新内容') : '新版更新内容');
}
renderPluginNotes(notesBody, notes);
}
function fillPluginVersions(p) {
var select = $('agh-plugin-version-input');
if (!select) return;
var list = String(p.versions || '').split(/\s+/).filter(Boolean);
if (!list.length && p.latest) list = [p.latest];
if (p.current && list.indexOf(p.current) < 0) list.push(p.current);
select.innerHTML = '';
list.forEach(function (v) {
var opt = document.createElement('option');
opt.value = v;
var tag = '';
if (v === p.latest) tag = '（最新）';
if (v === p.current) tag = (tag ? '（最新·当前）' : '（当前）');
opt.textContent = 'v' + v + tag;
select.appendChild(opt);
});
var def = p.latest || p.current || '';
if (def) select.value = def;
}
function openPluginUpdateModal() {
var p = (state.status && state.status.plugin) || {};
if (!p.current && !p.latest) return;
state.pluginLatest = p.latest || '';
if (p.url) state.pluginUrl = p.url;
var summary = $('agh-plugin-update-summary');
if (summary) {
summary.textContent = (p.update && p.latest)
? '当前 v' + (p.current || '未知') + ' → 最新 v' + p.latest + '；也可从下拉框选择其它版本回退'
: '当前 v' + (p.current || '未知') + '，已是最新版本；可强制更新当前版本，或从下拉框选择其它版本重装/回退';
}
fillPluginVersions(p);
syncPluginNotes();
var modal = $('agh-plugin-update-modal');
if (modal) modal.hidden = false;
}
function closePluginUpdateModal() {
var modal = $('agh-plugin-update-modal');
if (modal) modal.hidden = true;
}
function showPluginDismiss(on) {
var dismiss = $('agh-plugin-update-dismiss');
if (dismiss) dismiss.hidden = !on;
}
function showPluginProgress() {
var card = $('agh-plugin-progress-modal');
if (card) card.hidden = false;
showPluginDismiss(false);
}
function hidePluginProgress() {
var card = $('agh-plugin-progress-modal');
if (card) card.hidden = true;
}
function closePluginProgress() {
if (state.pluginTimer) return;
var dismiss = $('agh-plugin-update-dismiss');
if (dismiss && dismiss.hidden) return;
hidePluginProgress();
}
function setPluginProgress(log, running, done) {
var bar = $('agh-plugin-update-bar');
if (bar) {
var fill = bar.querySelector('i');
var matches = String(log || '').match(/下载进度：\d+%/g);
var pct = -1;
if (matches && matches.length) {
pct = parseInt(matches[matches.length - 1].replace(/[^0-9]/g, ''), 10);
}
if (done) {
bar.classList.remove('is-indeterminate');
if (fill) fill.style.width = '100%';
} else if (running && pct >= 0) {
bar.classList.remove('is-indeterminate');
if (fill) fill.style.width = Math.max(2, Math.min(100, pct)) + '%';
} else {
bar.classList.add('is-indeterminate');
if (fill) fill.style.width = '';
}
}
var logEl = $('agh-plugin-update-log');
if (logEl) {
logEl.textContent = log || '';
logEl.scrollTop = logEl.scrollHeight;
}
var phase = $('agh-plugin-update-phase');
if (phase) {
var lines = String(log || '').trim().split('\n');
phase.textContent = done ? '完成' : (lines[lines.length - 1] || '准备中...');
}
}
function pollPluginProgress() {
state.pluginTimer = null;
apiGet(U.pluginProgress).then(function (d) {
showPluginProgress();
setPluginProgress(d.log || '', !!d.running, typeof d.code === 'number' && d.code === 0);
if (d.running) {
state.pluginUpdating = true;
if (state.status) updatePluginVersion(state.status);
state.pluginTimer = setTimeout(pollPluginProgress, 1500);
return;
}
if (typeof d.code === 'number') {
state.pluginUpdating = false;
if (state.status) updatePluginVersion(state.status);
if (d.code === 0) {
showToast('插件更新完成，页面即将刷新', 'ok');
setTimeout(function () { window.location.reload(); }, 2500);
} else {
showPluginDismiss(true);
showToast('插件更新失败，请查看更新日志', 'bad');
}
} else if (state.pluginUpdating && state.pluginMiss < 4) {
state.pluginMiss += 1;
state.pluginTimer = setTimeout(pollPluginProgress, 800);
} else if (state.pluginUpdating) {
state.pluginUpdating = false;
if (state.status) updatePluginVersion(state.status);
showPluginDismiss(true);
showToast('未能启动更新任务，请查看运行日志', 'bad');
}
}).catch(function (err) {
state.pluginUpdating = false;
state.pluginMiss = 0;
if (state.status) updatePluginVersion(state.status);
showPluginDismiss(true);
handleApiError(err);
});
}
async function startPluginUpdate() {
var p = (state.status && state.status.plugin) || {};
var select = $('agh-plugin-version-input');
var target = ((select && select.value) || '').replace(/\s+/g, '');
if (!target) {
showToast('请选择目标版本', 'bad');
return;
}
if (!/^\d+\.\d+\.\d+[\w.-]*$/.test(target)) {
showToast('版本号格式不正确，例如 1.3.5', 'bad');
return;
}
var current = p.current || '';
var force = !state.pluginLatest || target !== state.pluginLatest || target === current;
if (force) {
var tip = target === current ? '将强制更新（重装）v' + target : '将回退到 v' + target + '（当前 v' + current + '）';
if (!(await aghConfirm(tip + '。\n\n会先备份配置，可能遇到配置结构变化。'))) {
return;
}
} else if (!(await aghConfirm('更新到 v' + target + '？\n\n更新过程中 AdGuard Home 会重启，DNS 可能短暂中断。'))) {
return;
}
var channelEl = document.querySelector('input[name="agh-plugin-channel"]:checked');
var methodEl = document.querySelector('input[name="agh-plugin-method"]:checked');
closePluginUpdateModal();
state.pluginUpdating = true;
state.pluginMiss = 0;
showPluginProgress();
setPluginProgress('正在启动更新任务...\n', true, false);
if (state.status) updatePluginVersion(state.status);
apiPost(U.pluginUpdate, {
version: target,
channel: channelEl ? channelEl.value : 'cn',
method: methodEl ? methodEl.value : 'source',
force: force ? 1 : 0
}).then(function () {
state.pluginTimer = setTimeout(pollPluginProgress, 800);
}).catch(function (err) {
state.pluginUpdating = false;
if (state.status) updatePluginVersion(state.status);
hidePluginProgress();
handleApiError(err);
});
}
function resumePluginUpdate() {
apiGet(U.pluginProgress).then(function (d) {
if (d && d.running) {
state.pluginUpdating = true;
showPluginProgress();
setPluginProgress(d.log || '', true, false);
if (state.status) updatePluginVersion(state.status);
pollPluginProgress();
} else if (d && typeof d.code === 'number' && d.code !== 0) {
showPluginProgress();
setPluginProgress(d.log || '', false, false);
showPluginDismiss(true);
}
}).catch(function () { /* 忽略 */ });
}
function setSelectValue(id, value) {
var el = $(id);
if (!el) return;
var found = false;
for (var i = 0; i < el.options.length; i++) {
if (el.options[i].value === value) {
el.value = value;
found = true;
break;
}
}
if (!found && value) {
var opt = document.createElement('option');
opt.value = value;
opt.textContent = value;
el.appendChild(opt);
el.value = value;
}
}
function pickedBypassIfaces() {
var menu = $('agh-bypass-iface-menu');
if (!menu) return '';
return Array.prototype.slice.call(menu.querySelectorAll('input:checked'))
.map(function (el) { return el.value; })
.join(' ');
}
function updateBypassIfaceLabel() {
var label = $('agh-bypass-iface-label');
if (!label) return;
var picked = pickedBypassIfaces().split(/\s+/).filter(Boolean);
label.textContent = picked.length ? ('已排除：' + picked.join('、')) : '全部接管';
label.title = picked.join(' ');
}
function renderBypassIfaces(devices, configured) {
var menu = $('agh-bypass-iface-menu');
if (!menu) return;
var picked = (configured || '').split(/\s+/);
var list = toList(devices).slice();
picked.forEach(function (name) {
if (name && list.indexOf(name) < 0) list.push(name);
});
menu.innerHTML = '';
if (!list.length) {
menu.textContent = '未检测到可用接口';
updateBypassIfaceLabel();
return;
}
list.sort();
list.forEach(function (name) {
var item = document.createElement('label');
item.className = 'agh-option';
var input = document.createElement('input');
input.type = 'checkbox';
input.value = name;
input.checked = picked.indexOf(name) >= 0;
input.addEventListener('change', updateBypassIfaceLabel);
var text = document.createElement('span');
text.textContent = name;
item.appendChild(input);
item.appendChild(text);
menu.appendChild(item);
});
updateBypassIfaceLabel();
}
function applyUpstreamLocks() {
var src = $('agh-set-upstream-source');
var custom = $('agh-set-upstream-custom');
var on = !!(src && src.value === 'custom');
if (custom) {
custom.disabled = !on;
}
var field = $('agh-upstream-custom-field');
if (field) {
field.hidden = !on;
}
var note = $('agh-upstream-lan-note');
if (note) {
var modeEl = $('agh-set-dns-mode');
var modeVal = modeEl ? modeEl.value : '';
var show = on && (modeVal === 'takeover' || modeVal === 'passwall');
note.hidden = !show;
if (!show) {
note.textContent = '';
} else if (modeVal === 'passwall') {
note.textContent = '当前是「PassWall 前置」：自定义上游会绕过 PassWall 的 DNS，国内外分流将失效；需要分流时请把来源保持为「自动」。';
} else {
note.textContent = '当前是「接管 53 端口」：自定义上游会绕过本机 DNSMasq(1745)，路由器与 DHCP 主机名（如 xxx.lan）将无法解析。需要保留本地解析时，请在列表末尾加上 127.0.0.1:1745。';
}
}
}
function applyCacheLocks() {
var enabled = $('agh-set-cache-enabled');
var on = !!(enabled && enabled.checked);
var fields = $('agh-cache-fields');
if (fields) {
fields.classList.toggle('is-locked', !on);
Array.prototype.slice.call(fields.querySelectorAll('input, select')).forEach(function (el) {
el.disabled = !on;
});
}
var optimistic = $('agh-set-cache-optimistic');
if (optimistic) optimistic.disabled = !on;
}
function applyCryptoLocks() {
var sel = $('agh-set-dns-crypto');
var value = sel ? sel.value : 'off';
var customWrap = $('agh-crypto-custom-wrap');
if (customWrap) customWrap.hidden = value !== 'custom';
var modeEl = $('agh-set-dns-mode');
var mode = modeEl ? modeEl.value : '';
var on = mode === 'clashfirst';
var fields = $('agh-crypto-fields');
if (fields) {
fields.classList.toggle('is-locked', !on);
Array.prototype.slice.call(fields.querySelectorAll('input, select, button')).forEach(function (el) {
el.disabled = !on;
});
}
var note = $('agh-crypto-mode-note');
if (!note) return;
var text = '';
if (value !== 'custom') {
if (!on) {
text = '需切换到「Clash 前置」后才能使用。';
} else if (value !== 'off' && state.cryptoBlocked) {
text = '检测到自定义上游 DNS，加密预设不会生效；请在「DNS 解析 → 上游 DNS」把来源改回「自动」。';
}
}
note.textContent = text;
note.style.display = text ? '' : 'none';
var saveBtn = $('agh-save-crypto-btn');
if (saveBtn) {
saveBtn.disabled = !on;
saveBtn.title = on ? '' : '当前接管方式不是「Clash 前置」，无法保存加密上游';
}
}
function applyModeLocks(mode) {
var takeover = mode === 'takeover';
var group = $('agh-bypass-group');
if (group) {
group.classList.toggle('is-locked', !takeover);
Array.prototype.slice.call(group.querySelectorAll('input, button, select')).forEach(function (el) {
el.disabled = !takeover;
});
if (!takeover) {
var menu = $('agh-bypass-iface-menu');
if (menu) menu.hidden = true;
}
}
var clients = $('agh-set-bypass-clients');
if (clients) clients.disabled = !takeover;
var clientsGroup = $('agh-bypass-clients-group');
if (clientsGroup) clientsGroup.classList.toggle('is-locked', !takeover);
var note = $('agh-bypass-note');
if (note) note.style.display = takeover ? 'none' : '';
var clashOption = document.querySelector('#agh-set-dns-mode option[value="clashfirst"]');
if (clashOption) {
clashOption.disabled = !state.openclash;
clashOption.textContent = state.openclash
? 'Clash 前置（Clash 7874 → AGH 5335 → 真实 DNS）'
: 'Clash 前置（未安装 Clash，不可用）';
}
var passwallOption = document.querySelector('#agh-set-dns-mode option[value="passwall"]');
if (passwallOption) {
passwallOption.disabled = !state.passwall;
passwallOption.textContent = state.passwall
? 'PassWall / PassWall2 前置（AGH 53 → PassWall DNS 分流，保留劫持）'
: 'PassWall / PassWall2 前置（未安装 PassWall，不可用）';
}
var modeNote = $('agh-dns-mode-note');
if (modeNote) {
var text = '';
if (state.openclash && mode === 'upstream') {
text = '检测到 Clash：该模式会改写 DNSMasq 上游，重启 Clash 后可能被覆盖，建议改用「接管 53 端口」。';
} else if (!state.openclash && mode === 'clashfirst') {
text = 'Clash 未安装，「Clash 前置」模式不会生效，请改用「接管 53 端口」。';
} else if (mode === 'passwall' && !state.passwallEnabled) {
text = 'PassWall / PassWall2 当前未启用：AdGuard Home 会把查询转给本机 DNSMasq（1745）。启用后会在 10 秒内自动切回 PassWall 分流。';
} else if (mode === 'passwall') {
text = 'PassWall DNS 端口：' + (state.passwallDnsPort || '11400') + '，保存后自动写入 AdGuard Home 上游，端口变化会自动跟随。';
}
modeNote.textContent = text;
modeNote.style.display = text ? '' : 'none';
}
applyUpstreamLocks();
applyCryptoLocks();
}
async function loadSettings() {
var msgEl = $('agh-settings-msg');
try {
var d = await apiGet(U.settingsGet);
if (d && d.ok === false) throw new Error(d.error || '读取设置失败');
state.settings = d;
var enabled = $('agh-set-enabled');
if (enabled) enabled.checked = !!d.enabled;
var logsEnabled = $('agh-set-logs-enabled');
if (logsEnabled) logsEnabled.checked = d.logs_enabled !== false;
setSelectValue('agh-set-dns-mode', d.dns_mode);
var port = $('agh-set-webport');
if (port) port.value = d.webport;
setSelectValue('agh-set-webaddr', d.webaddr || '0.0.0.0');
setSelectValue('agh-set-binpath', d.binpath);
setSelectValue('agh-set-workdir', d.workdir);
var effLayout = savedLayout() || (d.layout === 'fluid' ? 'fluid' : 'fixed');
setSelectValue('agh-set-layout', effLayout);
applyLayout(effLayout);
setSelectValue('agh-set-channel', d.channel);
setSelectValue('agh-set-github-proxy', d.github_proxy);
var cacheEnabled = $('agh-set-cache-enabled');
if (cacheEnabled) cacheEnabled.checked = !!d.cache_enabled;
var cacheSize = $('agh-set-cache-size');
if (cacheSize) {
var sizeValue = String(d.cache_size_mb || 16);
var hasSize = Array.prototype.slice.call(cacheSize.options).some(function (opt) {
return opt.value === sizeValue;
});
if (!hasSize) {
var extra = document.createElement('option');
extra.value = sizeValue;
extra.textContent = sizeValue + ' MB（当前）';
cacheSize.appendChild(extra);
}
setSelectValue('agh-set-cache-size', sizeValue);
}
var cacheTtlMin = $('agh-set-cache-ttl-min');
if (cacheTtlMin) cacheTtlMin.value = (d.cache_ttl_min != null ? d.cache_ttl_min : 0);
var cacheTtlMax = $('agh-set-cache-ttl-max');
if (cacheTtlMax) cacheTtlMax.value = (d.cache_ttl_max != null ? d.cache_ttl_max : 0);
var cacheOptimistic = $('agh-set-cache-optimistic');
if (cacheOptimistic) cacheOptimistic.checked = !!d.cache_optimistic;
applyCacheLocks();
var upSource = $('agh-set-upstream-source');
if (upSource) setSelectValue('agh-set-upstream-source', d.upstream_source || 'auto');
var upCustom = $('agh-set-upstream-custom');
if (upCustom) upCustom.value = (d.upstream_custom || '').split(' ').filter(Boolean).join('\n');
var upCurrent = $('agh-upstream-current');
if (upCurrent) upCurrent.textContent = d.upstream_current || '—';
applyUpstreamLocks();
setSelectDays('agh-set-stats-days', d.stats_retention_days, 30);
setSelectDays('agh-set-querylog-days', d.querylog_retention_days, 30);
var cryptoSelect = $('agh-set-dns-crypto');
if (cryptoSelect) setSelectValue('agh-set-dns-crypto', d.dns_crypto || 'off');
var cryptoCustom = $('agh-set-dns-crypto-custom');
if (cryptoCustom) cryptoCustom.value = d.dns_crypto_custom || '';
state.cryptoBlocked = !!d.crypto_blocked;
applyCryptoLocks();
renderBypassIfaces(d.devices, d.bypass_ifaces);
var bypassClients = $('agh-set-bypass-clients');
if (bypassClients) bypassClients.value = d.bypass_clients || '';
state.openclash = !!d.openclash_installed;
state.passwall = !!d.passwall_installed;
state.passwallEnabled = !!d.passwall_enabled;
state.passwallDnsPort = d.passwall_dns_port || '';
applyModeLocks(d.dns_mode);
var path = $('agh-yaml-path');
if (path && d.config_path) path.textContent = d.config_path;
setMsg(msgEl, '', '');
var cacheMsg = $('agh-cache-msg');
if (cacheMsg) setMsg(cacheMsg, '', '');
var cryptoMsg = $('agh-crypto-msg');
if (cryptoMsg) setMsg(cryptoMsg, '', '');
updateSwitchStates();
} catch (err) {
handleApiError(err, msgEl);
}
}
async function saveSettings(event) {
event.preventDefault();
var fromCacheForm = event.target && event.target.id === 'agh-cache-form';
var fromCryptoForm = event.target && event.target.id === 'agh-crypto-form';
var fromUpstreamForm = event.target && event.target.id === 'agh-upstream-form';
var msgEl = fromCacheForm ? $('agh-cache-msg')
: (fromCryptoForm ? $('agh-crypto-msg')
: (fromUpstreamForm ? $('agh-upstream-msg') : $('agh-settings-msg')));
var btn = fromCacheForm ? $('agh-save-cache-btn')
: (fromCryptoForm ? $('agh-save-crypto-btn')
: (fromUpstreamForm ? $('agh-save-upstream-btn') : $('agh-save-settings-btn')));
var port = $('agh-set-webport');
var portValue = port ? port.value.trim() : '';
var n = Number(portValue);
if (!portValue || !Number.isInteger(n) || n < 1 || n > 65535) {
setMsg(msgEl, '管理面板端口必须是 1-65535 之间的整数。', 'bad');
return;
}
if (n === 53 || n === 1745 || n === 5333 || n === 5335) {
setMsg(msgEl, '管理面板端口不能使用 53、1745、5333 或 5335。', 'bad');
return;
}
var cacheEnabled = !$('agh-set-cache-enabled') || $('agh-set-cache-enabled').checked;
var cacheSizeRaw = $('agh-set-cache-size') ? $('agh-set-cache-size').value : '16';
var cacheSize = Number(cacheSizeRaw);
if (!cacheSizeRaw || !Number.isInteger(cacheSize) || cacheSize < 1 || cacheSize > 256) {
setMsg(msgEl, '缓存大小必须是 1-256MB 之间的整数。', 'bad');
return;
}
var ttlMinRaw = $('agh-set-cache-ttl-min') ? $('agh-set-cache-ttl-min').value.trim() : '60';
var ttlMaxRaw = $('agh-set-cache-ttl-max') ? $('agh-set-cache-ttl-max').value.trim() : '0';
var ttlMin = Number(ttlMinRaw);
var ttlMax = Number(ttlMaxRaw);
if (ttlMinRaw === '' || !Number.isInteger(ttlMin) || ttlMin < 0 || ttlMin > 604800) {
setMsg(msgEl, '最小 TTL 必须是 0-604800 秒之间的整数。', 'bad');
return;
}
if (ttlMaxRaw === '' || !Number.isInteger(ttlMax) || ttlMax < 0 || ttlMax > 604800) {
setMsg(msgEl, '最大 TTL 必须是 0-604800 秒之间的整数。', 'bad');
return;
}
if (ttlMax > 0 && ttlMin > ttlMax) {
setMsg(msgEl, '最小 TTL 不能大于最大 TTL；最大 TTL 为 0 表示不限制。', 'bad');
return;
}
var dnsCrypto = $('agh-set-dns-crypto') ? $('agh-set-dns-crypto').value : 'off';
var dnsCryptoCustom = $('agh-set-dns-crypto-custom') ? $('agh-set-dns-crypto-custom').value.trim() : '';
if (['off', 'alidns', 'dnspod', 'cloudflare', 'custom'].indexOf(dnsCrypto) < 0) {
setMsg(msgEl, '加密上游参数不正确。', 'bad');
return;
}
if (dnsCrypto === 'custom') {
if (!dnsCryptoCustom) {
setMsg(msgEl, '请填写自定义加密上游地址。', 'bad');
return;
}
if (!/^(https:\/\/|tls:\/\/|quic:\/\/|sdns:\/\/)\S+$/.test(dnsCryptoCustom)) {
setMsg(msgEl, '自定义加密上游需以 https://、tls://、quic:// 或 sdns:// 开头，且不能包含空格。', 'bad');
return;
}
}
var upSource = $('agh-set-upstream-source') ? $('agh-set-upstream-source').value : 'auto';
var upRaw = $('agh-set-upstream-custom') ? $('agh-set-upstream-custom').value : '';
var upItems = upRaw.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
if (upSource === 'custom') {
if (!upItems.length) {
setMsg(msgEl, '请填写自定义上游 DNS，或把来源改回「自动」。', 'bad');
return;
}
for (var ui = 0; ui < upItems.length; ui++) {
var addr = upItems[ui].replace(/^\[[^\]]*\]/, '');
var valid = /^(https:\/\/|tls:\/\/|quic:\/\/|sdns:\/\/)\S+$/.test(addr) || /^[A-Za-z0-9._:-]+$/.test(addr);
if (!valid) {
setMsg(msgEl, '上游 DNS 格式不正确：' + upItems[ui], 'bad');
return;
}
}
}
var data = {
enabled: $('agh-set-enabled').checked ? '1' : '0',
dns_mode: $('agh-set-dns-mode').value,
webport: String(n),
webaddr: $('agh-set-webaddr') ? $('agh-set-webaddr').value : '0.0.0.0',
binpath: $('agh-set-binpath').value,
workdir: $('agh-set-workdir').value,
layout: $('agh-set-layout') ? $('agh-set-layout').value : 'fixed',
channel: $('agh-set-channel').value,
github_proxy: $('agh-set-github-proxy').value,
cache_enabled: cacheEnabled ? '1' : '0',
cache_size_mb: String(cacheSize),
cache_ttl_min: String(ttlMin),
cache_ttl_max: String(ttlMax),
cache_optimistic: (cacheEnabled && $('agh-set-cache-optimistic') && $('agh-set-cache-optimistic').checked) ? '1' : '0',
dns_crypto: dnsCrypto,
dns_crypto_custom: dnsCryptoCustom,
upstream_source: upSource,
upstream_custom: upItems.join(' '),
bypass_ifaces: pickedBypassIfaces(),
bypass_clients: $('agh-set-bypass-clients') ? $('agh-set-bypass-clients').value.trim() : ''
};
var logsEl = $('agh-set-logs-enabled');
if (logsEl) data.logs_enabled = logsEl.checked ? '1' : '0';
if (btn) btn.disabled = true;
setMsg(msgEl, '正在保存并应用设置...', '');
try {
await apiPost(U.settingsSave, data);
if (data.logs_enabled !== undefined) applyLogsEnabled(data.logs_enabled === '1');
clearLayoutPin();
setMsg(msgEl, '设置已保存，正在应用...', 'ok');
showToast('设置已保存，正在重启服务...', 'ok');
pollAction(function () {
if (btn) btn.disabled = false;
loadSettings();
refreshStatus(true);
});
} catch (err) {
if (btn) btn.disabled = false;
applyCryptoLocks();
handleApiError(err, msgEl);
}
}
async function loadYaml() {
var msgEl = $('agh-yaml-msg');
var editor = $('agh-yaml-editor');
if (!editor) return;
try {
var d = await apiGet(U.yamlGet + '?token=' + encodeURIComponent(TOKEN));
if (d && d.ok === false) throw new Error(d.error || '读取配置文件失败');
editor.value = d.yaml || '';
updateYamlCount();
var path = $('agh-yaml-path');
if (path && d.path) path.textContent = d.path;
state.yamlLoaded = true;
state.yamlHash = d.hash || '';
setMsg(msgEl, d.yaml ? '' : '配置文件尚未生成，请先启用服务。', d.yaml ? '' : 'bad');
} catch (err) {
handleApiError(err, msgEl);
}
}
function updateYamlCount() {
var editor = $('agh-yaml-editor');
var count = $('agh-yaml-count');
if (editor && count) count.textContent = editor.value.length + ' 字符';
}
async function saveYaml() {
var editor = $('agh-yaml-editor');
var msgEl = $('agh-yaml-msg');
var btn = $('agh-yaml-save');
if (!editor) return;
if (!(await aghConfirm('将校验并保存 AdGuardHome.yaml，随后重启服务。确定继续？'))) return;
if (btn) btn.disabled = true;
setMsg(msgEl, '正在校验配置...', '');
try {
await apiPost(U.yamlSave, { yaml: editor.value, base_hash: state.yamlHash });
setMsg(msgEl, '配置已保存，正在重启服务...', 'ok');
showToast('配置已保存，正在重启服务...', 'ok');
pollAction(function () {
if (btn) btn.disabled = false;
loadYaml();
refreshStatus(true);
});
} catch (err) {
if (btn) btn.disabled = false;
if (err && err.reason === 'yaml_conflict') {
handleApiError(err, msgEl);
if (await aghConfirm('配置文件已被其他操作修改，继续保存会覆盖对方的改动。\n是否重新加载最新配置？（当前未保存的修改将丢失）')) {
await loadYaml();
setMsg(msgEl, '已加载最新配置，请确认后重新保存。', 'ok');
}
return;
}
handleApiError(err, msgEl);
}
}
function exportBackup() {
var msgEl = $('agh-backup-msg');
if (!U.backupExport) return;
setMsg(msgEl, '正在打包配置...', '');
var url = U.backupExport + (U.backupExport.indexOf('?') >= 0 ? '&' : '?') +
'token=' + encodeURIComponent(TOKEN);
var a = document.createElement('a');
a.href = url;
a.download = '';
document.body.appendChild(a);
a.click();
document.body.removeChild(a);
setTimeout(function () { setMsg(msgEl, '已开始下载配置文件。', 'ok'); }, 600);
}
function importBackup() {
var fileEl = $('agh-backup-file');
var msgEl = $('agh-backup-msg');
if (!fileEl) return;
fileEl.value = '';
fileEl.onchange = async function () {
var file = fileEl.files && fileEl.files[0];
if (!file) return;
if (file.size > 1048576) {
setMsg(msgEl, '配置文件过大，最大支持 1MB。', 'bad');
return;
}
if (!(await aghConfirm('导入会覆盖当前 AdGuard Home 配置并重启服务，确定继续？'))) return;
setMsg(msgEl, '正在读取并校验配置...', '');
try {
var text = await file.text();
var d = await apiPost(U.backupImport, { payload: text }, 60000);
var parts = [];
if (d.filters) parts.push(d.filters + ' 个订阅');
if (d.rules) parts.push(d.rules + ' 条自定义规则');
setMsg(msgEl, '导入完成' + (parts.length ? '（已恢复 ' + parts.join('、') + '）' : '') +
'，正在重启服务...', 'ok');
showToast('配置已导入', 'ok');
if (d.warning) showToast(d.warning, 'bad');
pollAction(function () {
refreshStatus(true);
loadFilters(true);
loadYaml();
});
} catch (err) {
handleApiError(err, msgEl);
}
};
fileEl.click();
}
async function loadLogs() {
if (state.logsEnabled === false) return;
var box = $('agh-log-box');
if (!box) return;
try {
var url = U.logs + (state.logLevel ? ('?level=' + encodeURIComponent(state.logLevel)) : '');
var text = await apiText(url);
state.logText = text || '';
renderLogSections(text);
} catch (err) {
box.innerHTML = '<div class="agh-empty">读取日志失败：' + esc(err && err.message ? err.message : err) + '</div>';
handleApiError(err);
}
}
function renderLogSections(text) {
var box = $('agh-log-box');
if (!box) return;
var raw = String(text || '').replace(/\r\n/g, '\n');
var sections = [];
var title = '系统日志';
var lastIndex = 0;
var re = /^\s*[=*]{5}\s*(.+?)\s*[=*]{5}\s*$/gm;
var m;
while ((m = re.exec(raw)) !== null) {
var body = raw.slice(lastIndex, m.index).replace(/^\n+|\n+$/g, '');
if (body || sections.length) {
sections.push({ title: title, body: body });
}
title = m[1];
lastIndex = re.lastIndex;
}
var tail = raw.slice(lastIndex).replace(/^\n+|\n+$/g, '');
if (tail) sections.push({ title: title, body: tail });
if (!sections.length) {
box.innerHTML = '<div class="agh-empty">暂无相关日志。</div>';
return;
}
function rankOf(title) {
if (title.indexOf('持久化状态') === 0) return 0;
if (title.indexOf('服务操作') >= 0) return 1;
if (title.indexOf('订阅更新') === 0) return 2;
if (title.indexOf('系统日志') === 0) return 3;
if (title.indexOf('内核安装') === 0) return 4;
return 99;
}
sections.sort(function (a, b) { return rankOf(a.title) - rankOf(b.title); });
for (var si = 0; si < sections.length; si++) {
if (sections[si].title.indexOf('服务操作') >= 0) {
sections[si].title = '服务操作日志';
}
}
box.innerHTML = sections.map(function (s) {
var main = s.title.indexOf('系统日志') === 0 ? ' agh-log-section-main' : '';
var tall = (s.title.indexOf('服务操作') >= 0 || s.title.indexOf('订阅更新') === 0)
? ' agh-log-section-tall' : '';
var body = s.body || '';
if (main && body) {
body = body.replace(/\n+$/, '').split('\n').reverse().join('\n');
}
return '<section class="agh-log-section' + main + tall + '">' +
'<h4 class="agh-log-section-title">' + esc(s.title) + '</h4>' +
'<pre class="agh-log agh-log-tall">' + esc(body || '（暂无记录）') + '</pre>' +
'</section>';
}).join('');
}
function downloadLogs() {
var text = state.logText || '';
if (!text) {
showToast('没有可下载的日志', 'bad');
return;
}
var blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
var a = document.createElement('a');
var d = new Date();
var stamp = d.getFullYear() + ('0' + (d.getMonth() + 1)).slice(-2) + ('0' + d.getDate()).slice(-2)
+ '-' + ('0' + d.getHours()).slice(-2) + ('0' + d.getMinutes()).slice(-2);
a.href = URL.createObjectURL(blob);
a.download = 'adguardhome-lite-log-' + stamp + '.txt';
a.click();
URL.revokeObjectURL(a.href);
}
async function savePassword(event) {
event.preventDefault();
var msgEl = $('agh-pass-msg');
var btn = $('agh-savepass-btn');
var pwEl = $('agh-newpass');
var pw2El = $('agh-newpass2');
var pw = pwEl ? pwEl.value : '';
var pw2 = pw2El ? pw2El.value : '';
if (!pw) {
setMsg(msgEl, '新密码不能为空。', 'bad');
return;
}
if (pw !== pw2) {
setMsg(msgEl, '两次输入的密码不一致。', 'bad');
return;
}
if (typeof TwinBcrypt === 'undefined') {
setMsg(msgEl, '密码组件加载失败，请刷新页面后重试。', 'bad');
return;
}
var hash;
try {
hash = TwinBcrypt.hashSync(pw, 10);
} catch (e) {
setMsg(msgEl, '密码哈希计算失败：' + e, 'bad');
return;
}
if (btn) btn.disabled = true;
setMsg(msgEl, '正在保存新密码...', '');
try {
await apiPost(U.password, { hash: hash, password: pw });
setMsg(msgEl, '密码已保存，正在重启服务...', 'ok');
showToast('面板密码修改成功', 'ok');
state.statsAuthFailed = false;
state.statsRetryAt = 0;
state.statsAuthWarned = false;
if (pwEl) pwEl.value = '';
if (pw2El) pw2El.value = '';
pollAction(function () {
if (btn) btn.disabled = false;
refreshStatus(true);
});
} catch (err) {
if (btn) btn.disabled = false;
handleApiError(err, msgEl);
}
}
function openPasswordSyncModal() {
var modal = $('agh-password-sync-modal');
var input = $('agh-sync-pass');
var btn = $('agh-sync-save');
if (!modal) return;
if (input) input.value = '';
if (btn) btn.disabled = false;
setMsg($('agh-sync-msg'), '', '');
modal.hidden = false;
if (input) input.focus();
}
function closePasswordSyncModal() {
var modal = $('agh-password-sync-modal');
if (modal) modal.hidden = true;
}
async function syncPassword() {
var input = $('agh-sync-pass');
var msgEl = $('agh-sync-msg');
var btn = $('agh-sync-save');
var pw = input ? input.value : '';
if (!pw) {
setMsg(msgEl, '请输入你在 AdGuard Home 面板设置的新密码。', 'bad');
return;
}
if (btn) btn.disabled = true;
setMsg(msgEl, '正在向 AdGuard Home 验证新密码...', '');
try {
await apiPost(U.passwordSync, { password: pw });
closePasswordSyncModal();
if (input) input.value = '';
if (btn) btn.disabled = false;
state.statsAuthFailed = false;
state.statsRetryAt = 0;
state.statsAuthWarned = false;
showToast('新密码已同步，统计读取已恢复', 'ok');
refreshStatus(true);
} catch (err) {
if (btn) btn.disabled = false;
handleApiError(err, msgEl);
}
}
function switchSettingsTab(name) {
var valid = ['svc', 'upstream'];
if (valid.indexOf(name) < 0) name = 'svc';
var tabs = document.querySelectorAll('#agh-settings-tabs .agh-subtab');
for (var i = 0; i < tabs.length; i++) {
tabs[i].classList.toggle('is-active', tabs[i].getAttribute('data-subtab') === name);
}
var cards = document.querySelectorAll('#agh-tab-settings .agh-card[data-subpanel]');
for (var j = 0; j < cards.length; j++) {
cards[j].classList.toggle('is-active', cards[j].getAttribute('data-subpanel') === name);
}
var svcGroup = document.querySelector('#agh-tab-settings .agh-cols-2');
if (svcGroup) svcGroup.style.display = name === 'svc' ? '' : 'none';
state.settingsSubtab = name;
}
function switchLogTab(name) {
if (state.logsEnabled === false) return;
var valid = ['sys', 'query'];
if (valid.indexOf(name) < 0) name = 'sys';
var tabs = document.querySelectorAll('#agh-logs-tabs .agh-subtab');
for (var i = 0; i < tabs.length; i++) {
tabs[i].classList.toggle('is-active', tabs[i].getAttribute('data-logtab') === name);
}
var cards = document.querySelectorAll('#agh-tab-logs .agh-card[data-logpanel]');
for (var j = 0; j < cards.length; j++) {
cards[j].classList.toggle('is-active', cards[j].getAttribute('data-logpanel') === name);
}
state.logSubtab = name;
if (name === 'query') resetQueryLog();
else loadLogs();
}
function moveTabIndicator() {
var bar = document.getElementById('agh-tab-indicator');
if (!bar) return;
var active = document.querySelector('.agh-tab.is-active');
if (!active) return;
var inset = 12;
bar.style.width = Math.max(0, active.offsetWidth - inset * 2) + 'px';
bar.style.transform = 'translateX(' + (active.offsetLeft + inset) + 'px)';
}
window.addEventListener('resize', moveTabIndicator);
window.addEventListener('load', moveTabIndicator);
function applyLogsEnabled(on) {
on = on !== false;
if (state.logsEnabled === on) return;
state.logsEnabled = on;
var app = document.querySelector('.agh-app');
if (app) app.classList.toggle('agh-logs-off', !on);
if (!on) {
try {
if (window.sessionStorage.getItem('agh-tab') === 'logs') window.sessionStorage.setItem('agh-tab', 'overview');
} catch (e) {}
var panel = $('agh-tab-logs');
if (panel && panel.classList.contains('is-active')) switchTab('overview');
else moveTabIndicator();
} else {
moveTabIndicator();
}
}
function switchTab(name, updateHash) {
var valid = ['overview', 'settings', 'filters', 'advanced', 'logs', 'guide'];
if (valid.indexOf(name) < 0) name = 'overview';
if (name === 'logs' && state.logsEnabled === false) name = 'overview';
var tabs = document.querySelectorAll('.agh-tab');
for (var i = 0; i < tabs.length; i++) {
tabs[i].classList.toggle('is-active', tabs[i].getAttribute('data-tab') === name);
}
var panels = document.querySelectorAll('.agh-tab-panel');
for (var j = 0; j < panels.length; j++) {
panels[j].classList.toggle('is-active', panels[j].id === 'agh-tab-' + name);
}
moveTabIndicator();
if (name === 'settings' && !state.settings) loadSettings();
if (name === 'settings') switchSettingsTab(state.settingsSubtab || 'svc');
if (name === 'filters') loadFilters(true);
if (name === 'advanced' && !state.yamlLoaded) loadYaml();
if (name === 'logs') switchLogTab(state.logSubtab || 'sys');
if (updateHash !== false && window.history && window.history.replaceState) {
window.history.replaceState(null, '', '#' + name);
}
if (updateHash !== false) {
try { window.sessionStorage.setItem('agh-tab', name); } catch (e) {}
}
}
function initEvents() {
var tabs = document.querySelectorAll('.agh-tab');
for (var i = 0; i < tabs.length; i++) {
tabs[i].onclick = function () {
switchTab(this.getAttribute('data-tab'));
};
}
var gotoButtons = document.querySelectorAll('[data-goto]');
for (var j = 0; j < gotoButtons.length; j++) {
gotoButtons[j].onclick = function () {
switchTab(this.getAttribute('data-goto'));
};
}
var subTabs = document.querySelectorAll('#agh-settings-tabs .agh-subtab');
for (var k = 0; k < subTabs.length; k++) {
subTabs[k].onclick = function () {
switchSettingsTab(this.getAttribute('data-subtab'));
};
}
var logTabs = document.querySelectorAll('#agh-logs-tabs .agh-subtab');
for (var m = 0; m < logTabs.length; m++) {
logTabs[m].onclick = function () {
switchLogTab(this.getAttribute('data-logtab'));
};
}
var guide = $('agh-tab-guide');
if (guide) {
guide.addEventListener('click', function (e) {
var node = e.target;
while (node && node !== guide && node.tagName !== 'SUMMARY') node = node.parentNode;
if (!node || node === guide) return;
var all = guide.querySelectorAll('details.agh-acc');
for (var i = 0; i < all.length; i++) {
if (all[i] !== node.parentNode) all[i].open = false;
}
});
}
if ($('agh-refresh-status')) $('agh-refresh-status').onclick = manualRefreshStatus;
if ($('agh-stats-clear')) $('agh-stats-clear').onclick = clearStats;
if ($('agh-theme-toggle')) $('agh-theme-toggle').onclick = toggleTheme;
if ($('agh-layout-toggle')) $('agh-layout-toggle').onclick = toggleLayout;
if ($('agh-set-layout')) $('agh-set-layout').onchange = function () {
setLayout(this.value, true);
};
if ($('agh-legacy-clean')) $('agh-legacy-clean').onclick = cleanLegacy;
if ($('agh-selftest-btn')) $('agh-selftest-btn').onclick = runSelftest;
if ($('agh-selftest-close')) $('agh-selftest-close').onclick = closeSelftestModal;
if ($('agh-selftest-mask')) $('agh-selftest-mask').onclick = closeSelftestModal;
if ($('agh-selftest-retry')) $('agh-selftest-retry').onclick = runSelftest;
document.addEventListener('keydown', function (e) {
var selftest = $('agh-selftest-modal');
if (e.key === 'Escape' && selftest && !selftest.hidden) closeSelftestModal();
});
if ($('agh-install-btn')) $('agh-install-btn').onclick = installCore;
if ($('agh-progress-close')) $('agh-progress-close').onclick = closeProgress;
if ($('agh-core-progress-mask')) $('agh-core-progress-mask').onclick = closeProgress;
document.addEventListener('keydown', function (e) {
var coreModal = $('agh-core-progress-modal');
if (e.key === 'Escape' && coreModal && !coreModal.hidden) closeProgress();
});
if ($('agh-enable-btn')) $('agh-enable-btn').onclick = function () {
postService('bootstrap', '将启动 AdGuard Home 并接管路由器 DNS。确定继续？');
};
if ($('agh-start-btn')) $('agh-start-btn').onclick = function () { postService('start'); };
if ($('agh-stop-btn')) $('agh-stop-btn').onclick = function () {
postService('stop', '将停止 AdGuard Home 并关闭面板，同时恢复 DNSMasq 原始设置。确定继续？');
};
if ($('agh-restart-btn')) $('agh-restart-btn').onclick = function () {
postService('restart', '将重启 AdGuard Home 服务。确定继续？');
};
if ($('agh-settings-form')) $('agh-settings-form').onsubmit = saveSettings;
if ($('agh-cache-form')) $('agh-cache-form').onsubmit = saveSettings;
if ($('agh-upstream-form')) $('agh-upstream-form').onsubmit = saveSettings;
if ($('agh-crypto-form')) $('agh-crypto-form').onsubmit = saveSettings;
if ($('agh-plugin-update')) $('agh-plugin-update').onclick = openPluginUpdateModal;
if ($('agh-plugin-version')) {
$('agh-plugin-version').onclick = checkPluginUpdate;
$('agh-plugin-version').onkeydown = function (e) {
if (e.key === 'Enter' || e.key === ' ') {
e.preventDefault();
checkPluginUpdate();
}
};
}
if ($('agh-plugin-update-cancel')) $('agh-plugin-update-cancel').onclick = closePluginUpdateModal;
if ($('agh-plugin-update-mask')) $('agh-plugin-update-mask').onclick = closePluginUpdateModal;
if ($('agh-plugin-update-start')) $('agh-plugin-update-start').onclick = startPluginUpdate;
if ($('agh-plugin-version-input')) $('agh-plugin-version-input').onchange = syncPluginNotes;
if ($('agh-plugin-update-dismiss')) $('agh-plugin-update-dismiss').onclick = hidePluginProgress;
if ($('agh-plugin-progress-mask')) $('agh-plugin-progress-mask').onclick = closePluginProgress;
document.addEventListener('keydown', function (e) {
if (e.key !== 'Escape') return;
var modal = $('agh-plugin-update-modal');
if (modal && !modal.hidden) {
closePluginUpdateModal();
return;
}
var progress = $('agh-plugin-progress-modal');
if (progress && !progress.hidden) closePluginProgress();
});
bindFilterSwitch('agh-filter-enabled', 'filtering');
bindParentalSwitch();
bindFilterSwitch('agh-filter-safesearch', 'safesearch');
bindFilterSwitch('agh-filter-safebrowsing', 'safebrowsing');
bindMemoryTrim();
bindRulesMode();
bindPresetSource();
bindFilterInterval();
bindFilterRefresh();
if ($('agh-filter-adult')) {
$('agh-filter-adult').onchange = async function () {
var el = this;
var parental = $('agh-filter-parental');
var parentalWasOn = !!(parental && parental.checked);
if (el.checked && parentalWasOn) {
if (parental) parental.checked = false;
var ok = await filtersAction({ action: 'feature', feature: 'parental', value: '0' });
if (!ok) {
el.checked = false;
return;
}
}
toggleAdultFilter(el.checked);
};
}
if ($('agh-filter-add-form')) {
$('agh-filter-add-form').onsubmit = function (e) {
e.preventDefault();
var url = ($('agh-filter-url') ? $('agh-filter-url').value : '').trim();
if (!url) {
setMsg($('agh-filters-msg'), '请填写订阅地址。', 'bad');
return;
}
filtersAction({
action: 'add',
name: ($('agh-filter-name') ? $('agh-filter-name').value : '').trim(),
url: url,
whitelist: ($('agh-filter-whitelist') && $('agh-filter-whitelist').value === '1') ? '1' : '0'
});
};
}
if ($('agh-filter-rules-form')) {
$('agh-filter-rules-form').onsubmit = async function (e) {
e.preventDefault();
var ok = await filtersAction({ action: 'rules', rules: $('agh-filter-rules') ? $('agh-filter-rules').value : '' });
if (ok) state.rulesDirty = false;
};
}
if ($('agh-filter-rules')) {
$('agh-filter-rules').oninput = function () {
state.rulesDirty = true;
};
}
if ($('agh-filter-doh')) {
$('agh-filter-doh').onchange = function () {
toggleDohBlock(this.checked).then(function () {
updateSwitchStates();
});
};
}
if ($('agh-retention-form')) {
$('agh-retention-form').onsubmit = async function (e) {
e.preventDefault();
var msg = $('agh-retention-msg');
var btn = $('agh-save-retention-btn');
if (btn) btn.disabled = true;
try {
await apiPost(U.retention, {
days: $('agh-set-stats-days') ? $('agh-set-stats-days').value : '30',
query_days: $('agh-set-querylog-days') ? $('agh-set-querylog-days').value : '30'
});
showToast('保留周期已保存，正在应用...', 'ok');
pollAction(function () {
if (btn) btn.disabled = false;
});
} catch (err) {
if (btn) btn.disabled = false;
handleApiError(err, msg);
}
};
}
if ($('agh-querylog-refresh')) {
$('agh-querylog-refresh').onclick = function () { resetQueryLog(); };
}
if ($('agh-querylog-prev')) {
$('agh-querylog-prev').onclick = function () { loadQueryPage(state.queryPage - 1); };
}
if ($('agh-querylog-next')) {
$('agh-querylog-next').onclick = function () { loadQueryPage(state.queryPage + 1); };
}
var qfilter = document.querySelectorAll('#agh-querylog-filter button');
for (var qi = 0; qi < qfilter.length; qi++) {
qfilter[qi].onclick = function () {
state.queryStatus = this.getAttribute('data-qstatus') || '';
for (var k = 0; k < qfilter.length; k++) {
qfilter[k].classList.toggle('is-active', qfilter[k] === this);
}
resetQueryLog();
};
}
var qsearchTimer = null;
if ($('agh-querylog-search')) {
$('agh-querylog-search').oninput = function () {
var value = this.value;
if (qsearchTimer) clearTimeout(qsearchTimer);
qsearchTimer = setTimeout(function () {
state.querySearch = value.replace(/^\s+|\s+$/g, '');
resetQueryLog();
}, 400);
};
}
if ($('agh-querylog-auto')) {
var startQueryTimer = function () {
if (state.queryTimer) {
clearInterval(state.queryTimer);
state.queryTimer = null;
}
if (state.queryAuto > 0) {
state.queryTimer = setInterval(function () {
if (document.hidden || state.logSubtab !== 'query') return;
var panel = $('agh-tab-logs');
if (!panel || !panel.classList.contains('is-active')) return;
reloadQueryPage();
}, state.queryAuto * 1000);
}
};
$('agh-querylog-auto').onchange = function () {
state.queryAuto = Number(this.value) || 0;
startQueryTimer();
};
state.queryAuto = Number($('agh-querylog-auto').value) || 0;
startQueryTimer();
}
if ($('agh-set-cache-enabled')) $('agh-set-cache-enabled').onchange = applyCacheLocks;
if ($('agh-set-upstream-source')) $('agh-set-upstream-source').onchange = applyUpstreamLocks;
if ($('agh-set-dns-crypto')) $('agh-set-dns-crypto').onchange = applyCryptoLocks;
if ($('agh-set-dns-mode')) {
$('agh-set-dns-mode').onchange = function () {
applyModeLocks(this.value);
};
}
if ($('agh-bypass-iface-toggle')) {
$('agh-bypass-iface-toggle').onclick = function (e) {
e.stopPropagation();
var menu = $('agh-bypass-iface-menu');
if (menu) menu.hidden = !menu.hidden;
};
document.addEventListener('click', function (e) {
var menu = $('agh-bypass-iface-menu');
var dd = $('agh-bypass-iface-dd');
if (menu && !menu.hidden && dd && !dd.contains(e.target)) menu.hidden = true;
});
}
if ($('agh-password-form')) $('agh-password-form').onsubmit = savePassword;
if ($('agh-sync-save')) $('agh-sync-save').onclick = syncPassword;
if ($('agh-sync-cancel')) $('agh-sync-cancel').onclick = closePasswordSyncModal;
if ($('agh-password-sync-mask')) $('agh-password-sync-mask').onclick = closePasswordSyncModal;
if ($('agh-sync-pass')) $('agh-sync-pass').onkeydown = function (e) {
if (e.key === 'Enter') {
e.preventDefault();
syncPassword();
}
};
document.addEventListener('keydown', function (e) {
var syncModal = $('agh-password-sync-modal');
if (e.key === 'Escape' && syncModal && !syncModal.hidden) closePasswordSyncModal();
});
if ($('agh-yaml-load')) $('agh-yaml-load').onclick = async function () {
if (state.yamlLoaded && !(await aghConfirm('重新加载会丢弃当前未保存的修改。确定继续？'))) return;
loadYaml();
};
if ($('agh-yaml-save')) $('agh-yaml-save').onclick = saveYaml;
if ($('agh-yaml-editor')) $('agh-yaml-editor').oninput = updateYamlCount;
if ($('agh-backup-export')) $('agh-backup-export').onclick = exportBackup;
if ($('agh-backup-import')) $('agh-backup-import').onclick = importBackup;
if ($('agh-log-refresh')) {
$('agh-log-refresh').onclick = async function () {
var btn = this;
if (btn.disabled) return;
var label = btn.textContent;
btn.disabled = true;
btn.textContent = '刷新中...';
try {
await loadLogs();
} finally {
btn.disabled = false;
btn.textContent = label;
}
};
}
if ($('agh-log-level')) {
$('agh-log-level').onchange = function () {
state.logLevel = this.value || '';
loadLogs();
};
}
if ($('agh-log-download')) $('agh-log-download').onclick = downloadLogs;
if ($('agh-log-auto')) {
$('agh-log-auto').onchange = function () {
if (state.logTimer) {
clearInterval(state.logTimer);
state.logTimer = null;
}
if (this.checked) {
state.logTimer = setInterval(function () {
if (document.hidden || state.logSubtab !== 'sys') return;
var panel = $('agh-tab-logs');
if (!panel || !panel.classList.contains('is-active')) return;
loadLogs();
}, 5000);
}
};
if ($('agh-log-auto').checked) {
state.logTimer = setInterval(function () {
if (document.hidden || state.logSubtab !== 'sys') return;
var panel = $('agh-tab-logs');
if (!panel || !panel.classList.contains('is-active')) return;
loadLogs();
}, 5000);
}
}
window.addEventListener('hashchange', function () {
switchTab((window.location.hash || '#overview').replace('#', ''), false);
});
document.addEventListener('change', function (e) {
if (e.target && e.target.type === 'checkbox') updateSwitchStates();
});
}
function init() {
initTheme();
initThemeSync();
initLayout();
enhanceSelects();
initEvents();
updateSwitchStates();
var hash = (window.location.hash || '').replace('#', '');
if (!hash) {
try { hash = window.sessionStorage.getItem('agh-tab') || ''; } catch (e) {}
}
if (!hash) hash = 'overview';
switchTab(hash, false);
refreshStatus();
resumePluginUpdate();
loadLegacyScan();
setInterval(function () {
if (document.hidden) return;
if (state.statsAuthFailed && Date.now() < (state.statsRetryAt || 0)) return;
refreshStatus(true);
}, 2000);
document.addEventListener('visibilitychange', function () {
if (!document.hidden) refreshStatus(true);
});
}
if (document.readyState === 'loading') {
document.addEventListener('DOMContentLoaded', init);
} else {
init();
}
function syncFrameRadius() {
try {
var frame = window.frameElement;
if (!frame) return;
var radius = getComputedStyle(document.documentElement).getPropertyValue('--agh-radius');
frame.style.setProperty('border-radius', radius.trim() || '14px', 'important');
} catch (e) {
/* 跨域或被主题禁用时不处理 */
}
}
syncFrameRadius();
if (document.readyState === 'loading') {
document.addEventListener('DOMContentLoaded', syncFrameRadius);
}
})();
