'use strict';
'require baseclass';
'require zora.dom as dom';
'require zora.i18n as zi18n';
'require zora.rpc as zrpc';
'require zora.ui_controls as zui';
'require zora.widgets as zwidgets';
'require zora.settings.shared as S';

var esc = S.esc, safeCall = S.safeCall, fmtBytes = S.fmtBytes, fmtTime = S.fmtTime, toast = S.toast, AD_TRASH_SVG = S.AD_TRASH_SVG, L = S.L, zConfirm = S.zConfirm, gEl = S.gEl;
var BUILTIN_CONFIG_MODULES = { 'zora.autodirect': 1 };
function validUiModule(v) { var s = String(v || '').trim(); return /^zora\.modules\.[a-z0-9_]{1,48}$/.test(s) ? s : ''; }
var DEFAULT_CATALOG_URL = 'https://github.com/rheatin/zora-modules/releases/latest/download/index.json';

function loadLazyConfigModule(ctrl, modId, uiModule) {
	var reqPath = validUiModule(uiModule);
	if (!reqPath) return Promise.reject(new Error('No ui_module for ' + modId));
	if (!ctrl._lazyModCache) ctrl._lazyModCache = Object.create(null);
	if (!ctrl._lazyModPromises) ctrl._lazyModPromises = Object.create(null);
	if (ctrl._lazyModCache[reqPath]) return Promise.resolve(ctrl._lazyModCache[reqPath]);
	if (ctrl._lazyModPromises[reqPath]) return ctrl._lazyModPromises[reqPath];
	var Lref = (typeof window !== 'undefined' && window.L) || (typeof L !== 'undefined' ? L : null);
	if (!Lref || typeof Lref.require !== 'function') return Promise.reject(new Error('L.require unavailable'));
	var p = Promise.resolve(Lref.require(reqPath)).then(function(mod) {
		ctrl._lazyModCache[reqPath] = mod;
		delete ctrl._lazyModPromises[reqPath];
		return mod;
	}, function(err) {
		delete ctrl._lazyModPromises[reqPath];
		throw err;
	});
	ctrl._lazyModPromises[reqPath] = p;
	return p;
}
function loadSduiConfigModule(ctrl) {
	var reqPath = 'zora.module_sdui';
	if (!ctrl._lazyModCache) ctrl._lazyModCache = Object.create(null);
	if (!ctrl._lazyModPromises) ctrl._lazyModPromises = Object.create(null);
	if (ctrl._lazyModCache[reqPath]) return Promise.resolve(ctrl._lazyModCache[reqPath]);
	if (ctrl._lazyModPromises[reqPath]) return ctrl._lazyModPromises[reqPath];
	var Lref = (typeof window !== 'undefined' && window.L) || (typeof L !== 'undefined' ? L : null);
	if (!Lref || typeof Lref.require !== 'function') return Promise.reject(new Error('L.require unavailable'));
	var p = Promise.resolve(Lref.require(reqPath)).then(function(mod) {
		ctrl._lazyModCache[reqPath] = mod;
		delete ctrl._lazyModPromises[reqPath];
		return mod;
	}, function(err) {
		delete ctrl._lazyModPromises[reqPath];
		throw err;
	});
	ctrl._lazyModPromises[reqPath] = p;
	return p;
}
function moduleHasUiSchema(m) {
	return moduleActions(m, 'read_actions').indexOf('ui_schema') >= 0;
}
function renderModSkelHtml() {
	return '<div class="zora-mod-skel" aria-busy="true" aria-label="' + esc(L('正在加载配置…', 'Loading config…')) + '">' +
		'<div class="zora-mod-skel-bar is-w60"></div>' +
		'<div class="zora-mod-skel-bar is-w90"></div>' +
		'<div class="zora-mod-skel-bar is-w75"></div>' +
	'</div>';
}

function asArray(v) { return Array.isArray(v) ? v : []; }
function asObject(v) { return (v && typeof v === 'object' && !Array.isArray(v)) ? v : {}; }
function moduleIdOf(m) { return String((m && (m.id || m.module || m.module_id)) || '').trim(); }
function manifestOf(m) { return asObject((m && (m.manifest || m.manifest_summary || m.meta)) || m); }
function moduleUiModule(m) { return validUiModule((m && m.ui_module) || manifestOf(m).ui_module); }
function moduleDisplayName(m, fallbackId) {
	var mf = manifestOf(m);
	return String((m && (m.name || m.display_name || m.title)) || mf.name || mf.display_name || mf.title || fallbackId || '');
}
function triggerOverviewModuleSync(ctrl) {
	var zw = (ctrl && ctrl.ov && ctrl.ov.zwidgets)
		|| (typeof window !== 'undefined' && window.ZoraOverview && window.ZoraOverview.zwidgets)
		|| null;
	if (zw && typeof zw.discoverExternalModules === 'function') {
		try { return Promise.resolve(zw.discoverExternalModules(true)).catch(function() {}); } catch (e) {}
	}
	return Promise.resolve();
}
function promptModuleUiRefresh(msg, opts) {
	if (typeof window === 'undefined' || !window.ZoraShell) return false;
	if (typeof window.ZoraShell.promptUiRefresh === 'function') {
		return window.ZoraShell.promptUiRefresh(msg, opts || {});
	}
	if (typeof window.ZoraShell.promptUiReload === 'function') {
		window.ZoraShell.promptUiReload('', (opts && opts.key) || 'mod');
		return true;
	}
	return false;
}
function moduleKind(m) {
	var mf = manifestOf(m), k = String((m && (m.kind || m.type)) || mf.kind || '').trim().toLowerCase();
	return k === 'l2' ? 'L2' : (k === 'l1' ? 'L1' : '');
}
function moduleScope(m) {
	var mf = manifestOf(m), s = String((m && m.scope) || mf.scope || 'local').trim().toLowerCase();
	return s === 'remote' ? 'remote' : 'local';
}
function moduleScopeBadge(m) {
	var sc = moduleScope(m);
	return sc === 'remote'
		? '<span class="z-tag">' + esc(L('远程', 'Remote')) + '</span>'
		: '<span class="z-tag">' + esc(L('本地', 'Local')) + '</span>';
}
function renderStatusPill(cls, text, extraAttrs) {
	var tone = cls || 'is-muted';
	return '<span class="z-status ' + tone + '"' + (extraAttrs || '') + '><span class="z-status-dot" aria-hidden="true"></span><span>' + esc(text) + '</span></span>';
}
function moduleSource(m) {
	var src = String((m && m.source) || '').trim().toLowerCase();
	if (src === 'builtin' || src === 'installed') return src;
	return moduleKind(m) === 'L1' ? 'builtin' : 'installed';
}
function moduleStatusMeta(m, enabled) {
	var raw = String((m && (m.state || m.status)) || '').trim().toLowerCase();
	if (raw === 'circuit_open') return { text: L('熔断', 'Circuit Open'), cls: 'is-danger' };
	if (raw === 'failed' || raw === 'error') return { text: L('异常', 'Failed'), cls: 'is-danger' };
	if (raw === 'stopped') return { text: L('已停止', 'Stopped'), cls: 'is-muted' };
	if (raw === 'disabled' || enabled === false) return { text: L('已禁用', 'Disabled'), cls: 'is-muted' };
	if (raw === 'running' || raw === 'active' || raw === 'ready' || enabled === true) return { text: L('运行中', 'Running'), cls: 'is-ok' };
	return { text: raw || L('未知', 'Unknown'), cls: 'is-muted' };
}
function moduleActions(m, key) {
	var mf = manifestOf(m);
	var src = (m && Array.isArray(m[key])) ? m[key] : (Array.isArray(mf[key]) ? mf[key] : []);
	return asArray(src).map(function(x) { return String(x || '').trim(); }).filter(Boolean);
}
function moduleLimits(m) {
	var mf = manifestOf(m);
	return asObject((m && m.limits) || mf.limits || {});
}
function moduleIsUnsigned(m) {
	if (!m) return true;
	if (m.unsigned === true || m.signed === false || m.verified === false) return true;
	return !(m.verified === true || m.signed === true);
}
function moduleEnabledState(m) {
	if (!m) return null;
	if (typeof m.enabled === 'boolean') return m.enabled;
	if (typeof m.active === 'boolean') return m.active;
	var st = String(m.status || m.state || '').trim().toLowerCase();
	if (!st) return null;
	if (st === 'disabled' || st === 'stopped' || st === 'inactive') return false;
	if (st === 'enabled' || st === 'running' || st === 'active' || st === 'ready') return true;
	return null;
}
function responseError(res, fallback) {
	var e = (res && typeof res === 'object') ? (res.error || res.message || res.status || res.state || res.detail) : '';
	e = String(e == null ? '' : e).trim();
	return e || fallback;
}
function normalizeModuleList(res) {
	var fallback = L('模块列表不可用', 'Module list unavailable');
	if (Array.isArray(res)) return { ok: true, modules: res };
	if (!res || typeof res !== 'object') return { ok: false, modules: [], error: fallback };
	if (res.success === false || res.ok === false) return { ok: false, modules: [], error: responseError(res, fallback) };
	var list = Array.isArray(res.modules) ? res.modules : (Array.isArray(res.items) ? res.items : null);
	if (!list) return { ok: false, modules: [], error: responseError(res, fallback) };
	return { ok: true, modules: list };
}
function findModule(ctrl, id) {
	var list = asArray(ctrl && ctrl.modulesData && ctrl.modulesData.modules);
	for (var i = 0; i < list.length; i++) {
		if (moduleIdOf(list[i]) === id) return list[i];
	}
	return null;
}
function indexCatalogById(catalogState) {
	var map = Object.create(null);
	asArray(catalogState && catalogState.modules).forEach(function(item) {
		var id = moduleIdOf(item);
		if (id) map[id] = item;
	});
	return map;
}
function normalizeCatalogSources(catState) {
	var c = catState || {};
	if (Array.isArray(c.sources) && c.sources.length) {
		return c.sources.map(function(s) {
			var obj = asObject(s);
			var id = String(obj.id || '').trim();
			var isOff = obj.official === true || id === 'official';
			return {
				id: id || (isOff ? 'official' : 'custom'),
				name: String(obj.name || (isOff ? L('官方源', 'Official') : (id || L('自定义源', 'Custom')))),
				url: String(obj.url || ''),
				enabled: obj.enabled !== false,
				official: isOff,
				pubkey_hex: String(obj.pubkey_hex || '').trim()
			};
		});
	}
	return [{
		id: 'official',
		name: L('官方源', 'Official'),
		url: String(c.url || DEFAULT_CATALOG_URL),
		enabled: true,
		official: true,
		pubkey_hex: ''
	}];
}
function indexSourceResults(raw) {
	var map = Object.create(null);
	var pushOne = function(id, obj) {
		var key = String(id || '').trim();
		if (!key) return;
		var ok = (obj.ok === true || obj.success === true) || (!obj.error && obj.ok !== false && obj.success !== false);
		map[key] = {
			ok: ok,
			error: String(obj.error || obj.message || ''),
			count: (obj.count != null && isFinite(Number(obj.count))) ? Number(obj.count) : null,
			verified: obj.verified === true
		};
	};
	if (Array.isArray(raw)) {
		raw.forEach(function(item) {
			var obj = asObject(item);
			pushOne(obj.source_id || obj.id, obj);
		});
	} else if (raw && typeof raw === 'object') {
		Object.keys(raw).forEach(function(id) { pushOne(id, asObject(raw[id])); });
	}
	return map;
}
function renderActionPills(list, emptyText) {
	if (!list.length) return '<span class="zora-muted-note">' + esc(emptyText) + '</span>';
	return list.map(function(a) { return '<span class="z-tag is-mono mono">' + esc(a) + '</span>'; }).join('');
}
function buildModuleCard(m, idx, catalogById) {
	var id = moduleIdOf(m);
	if (!id) return '';
	var mf = manifestOf(m), kind = moduleKind(m), source = moduleSource(m);
	var name = String(m.name || m.display_name || m.title || mf.name || mf.display_name || mf.title || id);
	var desc = String(m.description || m.desc || mf.description || mf.desc || '');
	var version = String(m.version || mf.version || '');
	var enabled = moduleEnabledState(m);
	var stMeta = moduleStatusMeta(m, enabled);
	var unsigned = moduleIsUnsigned(m);
	var readActs = moduleActions(m, 'read_actions');
	var writeActs = moduleActions(m, 'write_actions');
	var permCount = readActs.length + writeActs.length;
	var limits = moduleLimits(m);
	var limitBits = [];
	if (limits.mem_mb != null) limitBits.push(L('内存 ≤ ' + limits.mem_mb + ' MB', 'Memory ≤ ' + limits.mem_mb + ' MB'));
	if (limits.rpc_timeout_ms != null) limitBits.push('RPC ' + limits.rpc_timeout_ms + ' ms');
	if (limits.job_timeout_ms != null) limitBits.push(L('任务 ' + limits.job_timeout_ms + ' ms', 'Job ' + limits.job_timeout_ms + ' ms'));
	var hasCfg = !!BUILTIN_CONFIG_MODULES[id] || !!moduleUiModule(m) || moduleHasUiSchema(m);
	var catItem = (catalogById && catalogById[id]) ? catalogById[id] : null;
	var canUpgrade = !!(catItem && catItem.update_available === true && catItem.arch_supported !== false && catItem.compatible !== false);
	var catSrcAttr = (catItem && catItem.source_id) ? (' data-cat-source-id="' + esc(String(catItem.source_id)) + '"') : '';
	var primaryBtns = '';
	if (hasCfg) primaryBtns += '<button type="button" class="btn-tactile is-sm is-primary" data-mod-config="' + esc(id) + '">' + esc(L('配置', 'Configure')) + '</button>';
	if (canUpgrade) primaryBtns += '<button type="button" class="btn-tactile is-sm is-primary" data-cat-install="upgrade" data-cat-id="' + esc(id) + '"' + catSrcAttr + '>' + esc(L('升级', 'Upgrade')) + (catItem.version ? (' v' + esc(catItem.version)) : '') + '</button>';
	var secBtns = '';
	if (enabled !== true) secBtns += '<button type="button" class="btn-tactile is-sm" data-mod-action="enable" data-mod-id="' + esc(id) + '">' + esc(L('启用', 'Enable')) + '</button>';
	if (enabled !== false) secBtns += '<button type="button" class="btn-tactile is-sm" data-mod-action="disable" data-mod-id="' + esc(id) + '">' + esc(L('禁用', 'Disable')) + '</button>';
	secBtns += '<button type="button" class="btn-tactile is-sm" data-mod-action="reload" data-mod-id="' + esc(id) + '">' + esc(L('重载', 'Reload')) + '</button>';
	if (source !== 'builtin') {
		secBtns += '<button type="button" class="btn-ghost is-sm" data-mod-versions="' + esc(id) + '">' + esc(L('版本历史', 'Versions')) + '</button>';
		secBtns += '<button type="button" class="btn-ghost is-sm is-danger-txt" data-mod-action="uninstall" data-mod-id="' + esc(id) + '">' + esc(L('卸载', 'Uninstall')) + '</button>';
	}
	var statusDetail = String(m.status_detail || m.error || m.last_error || '');
	return '<article class="bento-card zora-set-card zora-mod-card" data-module-card="' + esc(id) + '" data-mod-card="' + esc(id) + '">' +
		'<div class="zora-mod-card-head">' +
			'<div class="zora-mod-title-group">' +
				'<h2 class="card-title zora-mod-name">' + esc(name) + '</h2>' +
				renderStatusPill(stMeta.cls, stMeta.text) +
			'</div>' +
			(version ? '<span class="z-tag is-mono mono zora-mod-ver">v' + esc(version) + '</span>' : '') +
		'</div>' +
		'<div class="zora-mod-meta-tags">' +
			(kind ? '<span class="z-tag is-mono mono">' + esc(kind) + '</span>' : '') +
			moduleScopeBadge(m) +
			'<span class="z-tag">' + esc(source === 'builtin' ? L('内置', 'Built-in') : L('已安装', 'Installed')) + '</span>' +
			(unsigned ? '<span class="z-tag">' + esc(L('未签名', 'Unsigned')) + '</span>' : '<span class="z-tag">' + esc(L('已签名', 'Signed')) + '</span>') +
		'</div>' +
		'<div class="zora-mod-card-body">' +
			'<p class="zora-mod-desc"><span class="mono zora-mod-id">' + esc(id) + '</span>' + (desc ? (' · ' + esc(desc)) : '') + '</p>' +
			'<div class="zora-mod-limits mono">' + esc(limitBits.length ? limitBits.join(' · ') : L('未声明资源限制', 'No resource limits declared')) + '</div>' +
			(statusDetail ? '<div class="zora-mod-err mono">' + esc(statusDetail) + '</div>' : '') +
		'</div>' +
		'<details class="zora-mod-perms-fold">' +
			'<summary class="zora-mod-perms-sum">' + esc(L('权限明细 (' + permCount + ')', 'Permissions (' + permCount + ')')) + '</summary>' +
			'<div class="zora-mod-perms-body">' +
				'<div class="zora-mod-perm-row"><span class="zora-mod-perm-lbl">' + esc(L('读取权限', 'Read')) + '</span><div class="zora-mod-perm-pills">' + renderActionPills(readActs, L('无', 'None')) + '</div></div>' +
				'<div class="zora-mod-perm-row"><span class="zora-mod-perm-lbl">' + esc(L('写入权限', 'Write')) + '</span><div class="zora-mod-perm-pills">' + renderActionPills(writeActs, L('无', 'None')) + '</div></div>' +
			'</div>' +
		'</details>' +
		'<div class="zora-mod-card-foot">' +
			(primaryBtns ? '<div class="zora-mod-foot-primary">' + primaryBtns + '</div>' : '') +
			'<div class="zora-mod-foot-sec">' + secBtns + '</div>' +
		'</div>' +
	'</article>';
}
function buildCatalogCard(m, catalogVerified, busyId) {
	var id = moduleIdOf(m);
	if (!id) return '';
	var name = String(m.name || m.display_name || id);
	var desc = String(m.description || '');
	var version = String(m.version || '');
	var changelog = String(m.changelog || '').trim();
	var isVerified = (m.verified === false || m.signed === false)
		? false
		: ((m.verified === true || m.signed === true) ? true : (catalogVerified === true));
	var archOk = m.arch_supported !== false;
	var compatOk = m.compatible !== false;
	var isInstalled = !!m.installed_version;
	var hasUpdate = m.update_available === true;
	var sizeTxt = (m.size_bytes != null && isFinite(Number(m.size_bytes)) && Number(m.size_bytes) > 0) ? fmtBytes(Number(m.size_bytes)) : '';
	var srcId = String(m.source_id || '').trim();
	var srcName = String(m.source_name || '').trim();
	var srcOfficial = m.source_official === true || srcId === 'official';
	var srcAttr = srcId ? (' data-cat-source-id="' + esc(srcId) + '"') : '';
	var isBusy = busyId && busyId === id;
	var btnHtml = '';
	if (!archOk || !compatOk) {
		var reason = !archOk ? L('架构不支持', 'Unsupported arch') : (m.min_zorad_version ? L('需 zorad ≥ ' + m.min_zorad_version, 'Requires zorad ≥ ' + m.min_zorad_version) : L('版本不兼容', 'Incompatible'));
		btnHtml = '<button type="button" class="btn-ghost is-sm" disabled title="' + esc(reason) + '">' + esc(L('不兼容', 'Incompatible')) + '</button>';
	} else if (hasUpdate) {
		btnHtml = '<button type="button" class="btn-tactile is-sm is-primary" data-cat-install="upgrade" data-cat-id="' + esc(id) + '"' + srcAttr + (isBusy ? ' disabled' : '') + '>' + esc(isBusy ? L('升级中…', 'Upgrading…') : L('升级到 v' + version, 'Upgrade to v' + version)) + '</button>';
	} else if (isInstalled) {
		btnHtml = '<button type="button" class="btn-ghost is-sm" disabled>' + esc(L('已安装最新', 'Up to date')) + '</button>';
	} else {
		btnHtml = '<button type="button" class="btn-tactile is-sm is-primary" data-cat-install="install" data-cat-id="' + esc(id) + '"' + srcAttr + (isBusy ? ' disabled' : '') + '>' + esc(isBusy ? L('安装中…', 'Installing…') : L('下载安装', 'Install')) + '</button>';
	}
	var metaBits = [];
	if (sizeTxt) metaBits.push(sizeTxt);
	if (m.installed_version) metaBits.push(L('已装 v' + m.installed_version, 'Installed v' + m.installed_version));
	if (m.arch) metaBits.push(String(m.arch));
	if (m.min_zorad_version) metaBits.push(L('要求 zorad ≥ ' + m.min_zorad_version, 'Min zorad ' + m.min_zorad_version));
	if (!archOk) metaBits.push(L('当前架构无构建产物', 'No build for current arch'));
	if (!compatOk) metaBits.push(L('与当前 zorad 版本不兼容', 'Incompatible with current zorad'));
	var srcTagHtml = (srcName || srcId)
		? '<span class="z-tag">' + esc(srcName || (srcOfficial ? L('官方源', 'Official') : srcId)) + '</span>'
		: '';
	return '<article class="zora-cat-card" data-catalog-card="' + esc(id) + '"' + (srcId ? (' data-catalog-source="' + esc(srcId) + '"') : '') + '>' +
		'<div class="zora-cat-card-head">' +
			'<strong class="zora-cat-card-name">' + esc(name) + '</strong>' +
			(version ? '<span class="z-tag is-mono mono zora-mod-ver">v' + esc(version) + '</span>' : '') +
		'</div>' +
		'<div class="zora-mod-meta-tags">' +
			'<span class="z-tag is-mono mono">' + esc(id) + '</span>' +
			moduleScopeBadge(m) +
			(isVerified ? '<span class="z-tag">' + esc(L('已签名', 'Signed')) + '</span>' : '<span class="z-tag">' + esc(L('未签名', 'Unsigned')) + '</span>') +
			srcTagHtml +
			(!archOk || !compatOk ? renderStatusPill('is-danger', L('不兼容', 'Incompatible')) : '') +
		'</div>' +
		'<div class="zora-cat-card-body">' +
			(desc ? '<div class="zora-cat-card-desc">' + esc(desc) + '</div>' : '') +
			(metaBits.length ? '<div class="zora-mod-limits mono">' + esc(metaBits.join(' · ')) + '</div>' : '') +
			(changelog ? '<div class="zora-cat-card-log">' + esc(L('更新日志：', 'Changelog: ') + changelog) + '</div>' : '') +
		'</div>' +
		'<div class="zora-cat-card-foot">' + btnHtml + '</div>' +
	'</article>';
}
function renderCatalogFilterPillsHtml(catState) {
	var c = catState || {};
	var status = c.status || 'idle';
	var sources = normalizeCatalogSources(c);
	var enabledSources = sources.filter(function(s) { return s.enabled; });
	if (status !== 'loaded' || !enabledSources.length) return '';
	var srcResults = indexSourceResults(c.source_results);
	var activeSrc = String(c.activeSource || 'all');
	if (activeSrc !== 'all' && !enabledSources.some(function(s) { return s.id === activeSrc; })) {
		activeSrc = 'all';
	}
	var allMods = asArray(c.modules);
	var pills = '<button type="button" class="zora-toggle-chip zora-cat-filter-pill' + (activeSrc === 'all' ? ' is-active' : '') + '" data-cat-filter-src="all" aria-pressed="' + (activeSrc === 'all' ? 'true' : 'false') + '">' +
		esc(L('全部', 'All')) + ' (' + allMods.length + ')' +
	'</button>';
	enabledSources.forEach(function(s) {
		var sr = srcResults[s.id];
		var dotCls = sr ? (sr.ok ? ' is-ok' : ' is-err') : '';
		var titleAttr = (sr && !sr.ok && sr.error) ? (' title="' + esc(sr.error) + '"') : '';
		var cnt = (sr && sr.count != null) ? sr.count : allMods.filter(function(m) { return String(m.source_id || '') === s.id; }).length;
		var isOn = activeSrc === s.id;
		pills += '<button type="button" class="zora-toggle-chip zora-cat-filter-pill' + (isOn ? ' is-active' : '') + '" data-cat-filter-src="' + esc(s.id) + '" aria-pressed="' + (isOn ? 'true' : 'false') + '"' + titleAttr + '>' +
			'<span class="zora-cat-dot' + dotCls + '"></span>' +
			'<span>' + esc(s.name) + (cnt != null ? (' (' + cnt + ')') : '') + '</span>' +
		'</button>';
	});
	return pills;
}
function renderCatalogSourcesInnerHtml(catState) {
	var c = catState || {};
	var urlVal = String(c.url || DEFAULT_CATALOG_URL);
	var sources = normalizeCatalogSources(c);
	var srcResults = indexSourceResults(c.source_results);
	var srcRowsHtml = sources.map(function(s) {
		var sr = srcResults[s.id];
		var dotCls = sr ? (sr.ok ? ' is-ok' : ' is-err') : '';
		var pkShort = s.pubkey_hex ? (s.pubkey_hex.slice(0, 8) + '…') : '';
		return '<div class="zora-cat-src-row' + (s.enabled ? '' : ' is-disabled') + '" data-cat-src-id="' + esc(s.id) + '">' +
			'<div class="zora-cat-src-info">' +
				'<div class="zora-cat-src-top">' +
					'<span class="zora-cat-dot' + dotCls + '"></span>' +
					'<strong class="zora-cat-src-name">' + esc(s.name) + '</strong>' +
					(s.official ? '<span class="z-tag">' + esc(L('内置', 'Built-in')) + '</span>' : '') +
					(s.pubkey_hex ? '<span class="z-tag is-mono mono" title="' + esc(s.pubkey_hex) + '">Ed25519 ' + esc(pkShort) + '</span>' : '') +
					(!s.enabled ? '<span class="z-tag">' + esc(L('已停用', 'Disabled')) + '</span>' : '') +
				'</div>' +
				'<div class="zora-cat-src-url mono" title="' + esc(s.url) + '">' + esc(s.url) + '</div>' +
				((sr && !sr.ok && sr.error) ? '<div class="zora-mod-err mono">' + esc(sr.error) + '</div>' : '') +
			'</div>' +
			'<div class="zora-cat-src-acts">' +
				'<button type="button" role="switch" aria-checked="' + (s.enabled ? 'true' : 'false') + '" class="zora-cat-switch' + (s.enabled ? ' is-on' : '') + '" data-cat-toggle-src="' + esc(s.id) + '" data-cat-src-enabled="' + (s.enabled ? '1' : '0') + '" title="' + esc(s.enabled ? L('停用此源', 'Disable source') : L('启用此源', 'Enable source')) + '" aria-label="' + esc(s.enabled ? L('停用此源', 'Disable source') : L('启用此源', 'Enable source')) + '"><span class="zora-cat-switch-knob"></span></button>' +
				(!s.official ? '<button type="button" class="btn-ghost is-xs is-danger-txt" data-cat-remove-src="' + esc(s.id) + '">' + esc(L('删除', 'Remove')) + '</button>' : '') +
			'</div>' +
		'</div>';
	}).join('');
	return '<div class="zora-cat-src-head">' +
		'<span class="zora-field-label" style="margin:0;">' + esc(L('软件源管理', 'Manage Sources')) + '</span>' +
		(c.sourcesLoading ? '<span class="zora-muted-note">' + esc(L('正在同步源列表…', 'Syncing sources…')) + '</span>' : '') +
	'</div>' +
	'<div class="zora-cat-src-list">' + srcRowsHtml + '</div>' +
	'<div class="zora-cat-src-add">' +
		'<div class="zora-cat-src-add-grid">' +
			'<input type="text" class="zora-input" id="zora-cat-src-name" placeholder="' + esc(L('源名称（如：社区源）', 'Source name (e.g. Community)')) + '" aria-label="' + esc(L('源名称', 'Source name')) + '">' +
			'<input type="url" class="zora-input mono" id="zora-cat-src-url" placeholder="https://example.com/index.json" aria-label="' + esc(L('源 HTTPS 地址', 'Source HTTPS URL')) + '">' +
		'</div>' +
		'<div class="zora-cat-src-add-row">' +
			'<input type="text" class="zora-input mono" id="zora-cat-src-pubkey" maxlength="64" placeholder="' + esc(L('可选：64 位 Ed25519 公钥（hex）', 'Optional: 64-char Ed25519 pubkey (hex)')) + '" aria-label="' + esc(L('可选 Ed25519 公钥', 'Optional Ed25519 pubkey')) + '">' +
			'<button type="button" class="btn-tactile is-primary" data-cat-add-src="1">' + esc(L('添加源', 'Add Source')) + '</button>' +
		'</div>' +
	'</div>' +
	'<details class="zora-cat-legacy-details">' +
		'<summary class="zora-cat-legacy-summary">' + esc(L('高级：单源快捷地址', 'Advanced: Primary URL')) + '</summary>' +
		'<div class="zora-cat-legacy-row">' +
			'<input type="url" class="zora-input mono" id="zora-cat-url" value="' + esc(urlVal) + '" placeholder="' + esc(DEFAULT_CATALOG_URL) + '" aria-label="' + esc(L('软件源 HTTPS 地址', 'Store source HTTPS URL')) + '">' +
			'<button type="button" class="btn-tactile is-primary" data-cat-save-url="1">' + esc(L('保存源', 'Save Source')) + '</button>' +
		'</div>' +
	'</details>' +
	'<div class="zora-cat-sec-note">' + esc(L('安全提示：仅官方 Ed25519 签名源可下发原生 LuCI 卡片；自定义源需配置受信任公钥，或安装时手动确认未签名风险', 'Security note: only Official Ed25519-signed sources deliver native LuCI cards; custom sources require a trusted pubkey or explicit unsigned confirmation')) + '</div>';
}
function queryInCatBody(ctrl, selector) {
	if (ctrl && ctrl.bodyEl && typeof ctrl.bodyEl.querySelector === 'function') {
		var found = ctrl.bodyEl.querySelector(selector);
		if (found) return found;
	}
	if (typeof document !== 'undefined' && document && typeof document.querySelector === 'function') {
		return document.querySelector(selector);
	}
	return null;
}
function findCatEl(ctrl, id) {
	return gEl(id) || queryInCatBody(ctrl, '#' + id);
}
function syncCatalogSourcesUi(ctrl) {
	var cat = ctrl._ensureCatalogState();
	var open = cat.sourcesOpen === true;
	var status = cat.status || 'idle';
	var isCompact = (status === 'idle' && !open);
	var sources = normalizeCatalogSources(cat);
	var btn = queryInCatBody(ctrl, '[data-cat-toggle-sources]');
	if (btn) {
		if (btn.classList) btn.classList.toggle('is-active', open);
		if (btn.setAttribute) btn.setAttribute('aria-expanded', open ? 'true' : 'false');
		btn.textContent = L('软件源', 'Sources') + ' (' + sources.length + ')';
	}
	var cardEl = findCatEl(ctrl, 'zora-mod-catalog-card');
	if (cardEl && cardEl.classList) cardEl.classList.toggle('is-compact', isCompact);
	var expandEl = queryInCatBody(ctrl, '#zora-mod-catalog-card > .zora-cat-expand') || queryInCatBody(ctrl, '.zora-cat-expand');
	if (expandEl && expandEl.classList) expandEl.classList.toggle('is-compact-empty', isCompact);
}
function patchCatalogSourcesPanel(ctrl, opts) {
	var panelEl = findCatEl(ctrl, 'zora-cat-src-panel');
	if (!panelEl) return false;
	var cat = ctrl._ensureCatalogState();
	var preserveDraft = !!(opts && opts.preserveDraft);
	var draftName = '', draftUrl = '', draftPk = '', legacyOpen = false, hasLegacyUrl = false, draftLegacyUrl = '';
	if (preserveDraft) {
		var nEl = findCatEl(ctrl, 'zora-cat-src-name');
		var uEl = findCatEl(ctrl, 'zora-cat-src-url');
		var pEl = findCatEl(ctrl, 'zora-cat-src-pubkey');
		var legDet = (typeof panelEl.querySelector === 'function' && panelEl.querySelector('details.zora-cat-legacy-details')) || queryInCatBody(ctrl, 'details.zora-cat-legacy-details');
		var legUrlEl = findCatEl(ctrl, 'zora-cat-url');
		if (nEl) draftName = String(nEl.value || '');
		if (uEl) draftUrl = String(uEl.value || '');
		if (pEl) draftPk = String(pEl.value || '');
		if (legDet) legacyOpen = !!legDet.open;
		if (legUrlEl) {
			var curLegUrl = String(legUrlEl.value || '');
			var isDirtyLegUrl = (legUrlEl.defaultValue !== undefined) ? (curLegUrl !== String(legUrlEl.defaultValue || '')) : !!curLegUrl;
			if (isDirtyLegUrl) { hasLegacyUrl = true; draftLegacyUrl = curLegUrl; }
		}
	}
	panelEl.innerHTML = renderCatalogSourcesInnerHtml(cat);
	if (preserveDraft) {
		var nEl2 = findCatEl(ctrl, 'zora-cat-src-name');
		var uEl2 = findCatEl(ctrl, 'zora-cat-src-url');
		var pEl2 = findCatEl(ctrl, 'zora-cat-src-pubkey');
		var legDet2 = (typeof panelEl.querySelector === 'function' && panelEl.querySelector('details.zora-cat-legacy-details')) || queryInCatBody(ctrl, 'details.zora-cat-legacy-details');
		var legUrlEl2 = findCatEl(ctrl, 'zora-cat-url');
		if (nEl2 && draftName) nEl2.value = draftName;
		if (uEl2 && draftUrl) uEl2.value = draftUrl;
		if (pEl2 && draftPk) pEl2.value = draftPk;
		if (legDet2 && legacyOpen) legDet2.open = true;
		if (legUrlEl2 && hasLegacyUrl) legUrlEl2.value = draftLegacyUrl;
	}
	syncCatalogSourcesUi(ctrl);
	var filterEl = findCatEl(ctrl, 'zora-cat-filter-row');
	if (filterEl) {
		var pillsHtml = renderCatalogFilterPillsHtml(cat);
		if (pillsHtml) {
			filterEl.innerHTML = pillsHtml;
		} else if (filterEl.parentNode && typeof filterEl.parentNode.removeChild === 'function') {
			filterEl.parentNode.removeChild(filterEl);
		} else {
			filterEl.innerHTML = '';
		}
	}
	return true;
}
function renderCatalogZoneHtml(catState) {
	var c = catState || {};
	var status = c.status || 'idle';
	var sources = normalizeCatalogSources(c);
	var enabledSources = sources.filter(function(s) { return s.enabled; });
	var activeSrc = String(c.activeSource || 'all');
	if (activeSrc !== 'all' && !enabledSources.some(function(s) { return s.id === activeSrc; })) {
		activeSrc = 'all';
	}
	var sourcesOpen = c.sourcesOpen === true;
	var isCompact = (status === 'idle' && !sourcesOpen);
	var headBadges = '';
	if (status === 'loaded') {
		headBadges += (c.verified === true)
			? renderStatusPill('is-ok', L('已签名', 'Signed'))
			: renderStatusPill('is-warn', L('未签名', 'Unsigned'));
		if (c.arch) headBadges += '<span class="z-tag is-mono mono">' + esc(c.arch) + '</span>';
		if (c.zorad_version) headBadges += '<span class="z-tag is-mono mono">zorad v' + esc(c.zorad_version) + '</span>';
	} else {
		headBadges += '<span class="z-tag">' + esc(L('按需加载', 'On-demand')) + '</span>';
		if (c.arch) headBadges += '<span class="z-tag is-mono mono">' + esc(c.arch) + '</span>';
	}
	var allMods = asArray(c.modules);
	var filterPillsHtml = renderCatalogFilterPillsHtml(c);
	var filterRowHtml = filterPillsHtml
		? ('<div class="zora-cat-filter-row" id="zora-cat-filter-row" role="group" aria-label="' + esc(L('按软件源筛选', 'Filter by source')) + '">' + filterPillsHtml + '</div>')
		: '';
	var srcDrawerHtml = '<div class="zora-collapse zora-cat-src-collapse' + (sourcesOpen ? ' is-open' : '') + '" id="zora-cat-src-collapse" aria-hidden="' + (sourcesOpen ? 'false' : 'true') + '"' + (sourcesOpen ? '' : ' inert') + '>' +
		'<div class="zora-collapse-inner">' +
			'<div class="zora-cat-src-panel" id="zora-cat-src-panel">' + renderCatalogSourcesInnerHtml(c) + '</div>' +
		'</div>' +
	'</div>';
	var body = '';
	if (status === 'loading') {
		body = renderModSkelHtml();
	} else if (status === 'error') {
		body = '<div class="zora-compact-row" style="justify-content:space-between;gap:12px;">' +
			'<div class="zora-muted-note mono" style="font-size:12px;color:var(--danger);">' + esc(c.error || L('商店暂不可用（离线或校验失败）', 'Store unavailable (offline or verification failed)')) + '</div>' +
			'<button type="button" class="btn-tactile is-sm" data-cat-load="1">' + esc(L('重试', 'Retry')) + '</button>' +
		'</div>';
	} else if (status === 'loaded') {
		var list = activeSrc === 'all'
			? allMods
			: allMods.filter(function(m) { return String(m.source_id || '') === activeSrc; });
		if (!list.length) {
			body = '<div class="zora-muted-note">' + esc(activeSrc === 'all' ? L('商店暂无可用模块', 'No modules available in store') : L('该软件源暂无可用模块', 'No modules available from this source')) + '</div>';
		} else {
			body = '<div class="zora-mod-cat-grid">' + list.map(function(m) { return buildCatalogCard(m, c.verified, c.busyId); }).join('') + '</div>';
		}
	}
	var loadLabel = status === 'loaded' ? L('刷新商店', 'Refresh Store') : (status === 'loading' ? L('加载中…', 'Loading…') : L('获取商店', 'Load Store'));
	var loadCls = status === 'idle' ? 'btn-tactile is-sm is-primary' : 'btn-tactile is-sm';
	return '<article class="bento-card zora-set-card zora-cat-bar' + (isCompact ? ' is-compact' : '') + '" id="zora-mod-catalog-card" style="grid-column:1 / -1;">' +
		'<div class="card-head zora-cat-head">' +
			'<div class="zora-cat-head-main">' +
				'<div class="zora-cat-title-row">' +
					'<h2 class="card-title">' + esc(L('模块商店', 'Module Store')) + '</h2>' +
					headBadges +
				'</div>' +
				(status !== 'idle' ? '<p class="zora-card-desc">' + esc(L('手动从 HTTPS 源拉取 index.json，安装前校验 SHA-256 与 Ed25519 签名', 'Manually fetch index.json over HTTPS; packages are verified by SHA-256 and Ed25519 before install')) + '</p>' : '') +
			'</div>' +
			'<div class="zora-btn-row">' +
				'<button type="button" class="btn-ghost is-sm zora-cat-src-btn' + (sourcesOpen ? ' is-active' : '') + '" data-cat-toggle-sources="1" aria-expanded="' + (sourcesOpen ? 'true' : 'false') + '">' + esc(L('软件源', 'Sources')) + ' (' + sources.length + ')</button>' +
				'<button type="button" class="' + loadCls + '" data-cat-load="1"' + (status === 'loading' ? ' disabled' : '') + '>' + esc(loadLabel) + '</button>' +
			'</div>' +
		'</div>' +
		'<div class="zora-set-stack zora-cat-expand' + (isCompact ? ' is-compact-empty' : '') + '">' +
			filterRowHtml +
			srcDrawerHtml +
			body +
		'</div>' +
	'</article>';
}
function buildVersionModalHtml(mod, catItem, catState) {
	var id = moduleIdOf(mod);
	var mf = manifestOf(mod);
	var name = String((mod && (mod.name || mod.display_name || mod.title)) || mf.name || id);
	var curVer = String((mod && mod.version) || mf.version || '').trim();
	var unsigned = moduleIsUnsigned(mod);
	var hasPrev = !!(mod && mod.has_prev === true);
	var prevVer = String((mod && mod.prev_version) || '').trim();
	var c = catState || {};
	var catStatus = c.status || 'idle';
	var isBusy = !!(c.busyId && c.busyId === id);

	var changelogByVer = Object.create(null);
	if (catItem) {
		var topNoteVer = String(catItem.version || '').trim().replace(/^[vV]/, '');
		var topNote = String(catItem.changelog || '').trim();
		if (topNoteVer && topNote) changelogByVer[topNoteVer] = topNote;
		asArray(catItem.versions).forEach(function(item) {
			var obj = asObject(item);
			var vKey = String(obj.version || '').trim().replace(/^[vV]/, '');
			var note = String(obj.changelog || '').trim();
			if (vKey && note && !changelogByVer[vKey]) changelogByVer[vKey] = note;
		});
	}
	var normCurVer = curVer.replace(/^[vV]/, '');
	var normPrevVer = prevVer.replace(/^[vV]/, '');
	var curChangelog = (normCurVer && changelogByVer[normCurVer]) ? changelogByVer[normCurVer] : '';
	var prevChangelog = (normPrevVer && changelogByVer[normPrevVer]) ? changelogByVer[normPrevVer] : '';
	var emptyNotesHtml = '<div class="zora-mod-ver-sub" style="opacity:0.68;">' + esc(L('暂无更新说明', 'No release notes')) + '</div>';
	var curSubHtml = curChangelog
		? ('<div class="zora-mod-ver-sub">' + esc(curChangelog) + '</div>')
		: (catStatus === 'loaded' ? emptyNotesHtml : ('<div class="zora-mod-ver-sub">' + esc(L('切换或升级版本时默认保留 data/ 持久化数据', 'Persistent data under data/ is preserved across version switches')) + '</div>'));
	var prevSubHtml = prevChangelog
		? ('<div class="zora-mod-ver-sub">' + esc(prevChangelog) + '</div>')
		: (catStatus === 'loaded' ? emptyNotesHtml : ('<div class="zora-mod-ver-sub">' + esc(L('切换回本地 .prev 快照，保留 data/ 目录中的配置与密钥', 'Switch back to local .prev snapshot; config and keys in data/ are preserved')) + '</div>'));

	var prevHtml = '';
	if (hasPrev) {
		prevHtml = '<div class="zora-mod-ver-sec">' +
			'<div class="zora-mod-ver-sec-lbl">' + esc(L('本地备份快照', 'Local Backup Snapshot')) + '</div>' +
			'<div class="zora-mod-ver-row">' +
				'<div class="zora-mod-ver-info">' +
					'<div class="zora-mod-ver-top">' +
						'<strong class="mono">' + esc(prevVer ? ('v' + prevVer) : L('上一版本', 'Previous')) + '</strong>' +
						'<span class="z-tag">' + esc(L('本地备份', 'Local Backup')) + '</span>' +
					'</div>' +
					prevSubHtml +
				'</div>' +
				'<button type="button" class="btn-tactile is-sm" data-mod-action="rollback" data-mod-id="' + esc(id) + '"' + (isBusy ? ' disabled' : '') + '>' + esc(L('切换此版本', 'Switch to Version')) + '</button>' +
			'</div>' +
		'</div>';
	}

	var catBodyHtml = '';
	if (catStatus === 'loading') {
		catBodyHtml = renderModSkelHtml();
	} else if (catStatus === 'error') {
		catBodyHtml = '<div class="zora-mod-ver-empty">' +
			'<span class="mono" style="color:var(--danger);">' + esc(c.error || L('商店加载失败', 'Store load failed')) + '</span>' +
			'<button type="button" class="btn-tactile is-sm" data-mod-ver-load-cat="1">' + esc(L('重试加载', 'Retry')) + '</button>' +
		'</div>';
	} else if (catStatus !== 'loaded') {
		catBodyHtml = '<div class="zora-mod-ver-empty">' +
			'<span>' + esc(L('尚未加载模块商店，点击获取查看可安装的历史或最新版本', 'Store not loaded yet — load store to browse available or historical releases')) + '</span>' +
			'<button type="button" class="btn-tactile is-sm is-primary" data-mod-ver-load-cat="1">' + esc(L('获取商店历史版本', 'Load Store Versions')) + '</button>' +
		'</div>';
	} else if (!catItem) {
		catBodyHtml = '<div class="zora-mod-ver-empty"><span>' + esc(L('当前已启用的软件源中未找到该模块', 'Module not found in enabled store sources')) + '</span></div>';
	} else {
		var entries = [];
		var seen = Object.create(null);
		var topVer = String(catItem.version || '').trim();
		var defSrcId = String(catItem.source_id || '').trim();
		var rawList = asArray(catItem.versions);
		if (topVer && topVer !== curVer) {
			var topInList = rawList.some(function(v) { return String((v && v.version) || '').trim() === topVer; });
			if (!topInList) {
				seen[topVer] = true;
				entries.push({
					version: topVer,
					changelog: String(catItem.changelog || '').trim(),
					size_bytes: catItem.size_bytes,
					source_id: defSrcId,
					verified: catItem.verified,
					signed: catItem.signed,
					arch_supported: catItem.arch_supported,
					compatible: catItem.compatible,
					isLatest: true
				});
			}
		}
		rawList.forEach(function(item) {
			var obj = asObject(item);
			var v = String(obj.version || '').trim();
			if (!v || seen[v]) return;
			seen[v] = true;
			entries.push({
				version: v,
				changelog: String(obj.changelog || '').trim(),
				size_bytes: obj.size_bytes != null ? obj.size_bytes : catItem.size_bytes,
				source_id: String(obj.source_id || defSrcId).trim(),
				verified: obj.verified !== undefined ? obj.verified : catItem.verified,
				signed: obj.signed !== undefined ? obj.signed : catItem.signed,
				arch_supported: obj.arch_supported !== undefined ? obj.arch_supported : catItem.arch_supported,
				compatible: obj.compatible !== undefined ? obj.compatible : catItem.compatible,
				isLatest: v === topVer
			});
		});
		if (!entries.length) {
			catBodyHtml = '<div class="zora-mod-ver-empty"><span>' + esc(curVer ? L('当前已安装商店最新版本 v' + curVer + '，暂无其他历史版本', 'Installed version v' + curVer + ' is the latest in store; no other historical versions listed') : L('商店暂无可安装版本', 'No installable versions in store')) + '</span></div>';
		} else {
			catBodyHtml = '<div class="zora-mod-ver-list">' + entries.map(function(ent) {
				var isCur = !!(curVer && ent.version === curVer);
				var entArchOk = ent.arch_supported !== false;
				var entCompatOk = ent.compatible !== false;
				var entVerified = (ent.verified === false || ent.signed === false)
					? false
					: ((ent.verified === true || ent.signed === true) ? true : (c.verified === true));
				var sz = (ent.size_bytes != null && isFinite(Number(ent.size_bytes)) && Number(ent.size_bytes) > 0) ? fmtBytes(Number(ent.size_bytes)) : '';
				var srcAttr = ent.source_id ? (' data-cat-source-id="' + esc(ent.source_id) + '"') : '';
				var actHtml = '';
				if (isCur) {
					actHtml = renderStatusPill('is-ok', L('当前版本', 'Current'));
				} else if (!entArchOk || !entCompatOk) {
					actHtml = '<button type="button" class="btn-ghost is-sm" disabled>' + esc(L('不兼容', 'Incompatible')) + '</button>';
				} else {
					actHtml = '<button type="button" class="btn-tactile is-sm is-primary" data-mod-ver-install="upgrade" data-cat-id="' + esc(id) + '" data-cat-version="' + esc(ent.version) + '"' + srcAttr + (isBusy ? ' disabled' : '') + '>' + esc(isBusy ? L('安装中…', 'Installing…') : L('安装此版本', 'Install Version')) + '</button>';
				}
				return '<div class="zora-mod-ver-row' + (isCur ? ' is-current' : '') + '" data-mod-ver-item="' + esc(ent.version) + '">' +
					'<div class="zora-mod-ver-info">' +
						'<div class="zora-mod-ver-top">' +
							'<strong class="mono">v' + esc(ent.version) + '</strong>' +
							(ent.isLatest ? '<span class="z-tag">' + esc(L('最新', 'Latest')) + '</span>' : '') +
							(entVerified ? '<span class="z-tag">' + esc(L('已签名', 'Signed')) + '</span>' : '<span class="z-tag">' + esc(L('未签名', 'Unsigned')) + '</span>') +
							(sz ? '<span class="z-tag is-mono mono">' + esc(sz) + '</span>' : '') +
						'</div>' +
						(ent.changelog ? '<div class="zora-mod-ver-sub">' + esc(ent.changelog) + '</div>' : '') +
					'</div>' +
					actHtml +
				'</div>';
			}).join('') + '</div>';
		}
	}

	return '<div class="zora-mod-ver-head">' +
		'<div class="zora-mod-ver-heading">' +
			'<h3 class="zora-overlay-title">' + esc(L('版本历史', 'Version History')) + '</h3>' +
			'<span class="zora-mod-drawer-sub mono">' + esc(name + ' · ' + id) + '</span>' +
		'</div>' +
		'<button type="button" class="btn-ghost is-sm" data-mod-ver-close="1" aria-label="' + esc(L('关闭', 'Close')) + '">' + esc(L('关闭', 'Close')) + '</button>' +
	'</div>' +
	'<div class="zora-mod-ver-body">' +
		'<div class="zora-mod-ver-sec">' +
			'<div class="zora-mod-ver-sec-lbl">' + esc(L('当前已安装版本', 'Current Installed Version')) + '</div>' +
			'<div class="zora-mod-ver-row is-current">' +
				'<div class="zora-mod-ver-info">' +
					'<div class="zora-mod-ver-top">' +
						'<strong class="mono">' + esc(curVer ? ('v' + curVer) : L('未知版本', 'Unknown')) + '</strong>' +
						renderStatusPill('is-ok', L('当前版本', 'Current')) +
						(unsigned ? '<span class="z-tag">' + esc(L('未签名', 'Unsigned')) + '</span>' : '<span class="z-tag">' + esc(L('已签名', 'Signed')) + '</span>') +
					'</div>' +
					curSubHtml +
				'</div>' +
			'</div>' +
		'</div>' +
		prevHtml +
		'<div class="zora-mod-ver-sec">' +
			'<div class="zora-mod-ver-sec-lbl">' + esc(L('商店可用 / 历史版本', 'Store Available & Historical Versions')) + '</div>' +
			catBodyHtml +
		'</div>' +
	'</div>';
}

return baseclass.extend({
	renderModules: function(silent) {
		var self = this;
		if (this._destroyed) return Promise.resolve();
		if (!silent && this.bodyEl) this.bodyEl.innerHTML = zui.skeletonSettingsGridHtml();
		if (typeof zrpc.callModuleList !== 'function') {
			this.modulesData = { available: false, modules: [], error: L('模块列表 RPC 不可用', 'Module list RPC unavailable') };
			this.paintModules();
			return Promise.resolve();
		}
		return safeCall(zrpc.callModuleList()).then(function(res) {
			if (self._destroyed || self.section !== 'modules') return;
			var parsed = normalizeModuleList(res);
			if (!parsed.ok) {
				self.modulesData = { available: false, modules: [], error: parsed.error || L('模块列表不可用', 'Module list unavailable') };
				self.paintModules();
				return;
			}
			var mods = parsed.modules;
			var statusJobs = mods.map(function(m) {
				var id = moduleIdOf(m);
				if (!id || typeof zrpc.callModuleStatus !== 'function') return Promise.resolve(null);
				return safeCall(zrpc.callModuleStatus(id)).then(function(st) {
					if (self._destroyed || self.section !== 'modules') return null;
					if (!st || typeof st !== 'object' || st.success === false || st.ok === false) return null;
					return { id: id, status: st };
				});
			});
			return Promise.all(statusJobs).then(function(statuses) {
				if (self._destroyed || self.section !== 'modules') return;
				var byId = {};
				statuses.forEach(function(item) { if (item && item.id) byId[item.id] = item.status; });
				var merged = mods.map(function(m) {
					var id = moduleIdOf(m), st = byId[id] || {};
					var statusObj = asObject(st.status && typeof st.status === 'object' ? st.status : (st.module && typeof st.module === 'object' ? st.module : st));
					var out = Object.assign({}, m);
					Object.keys(statusObj).forEach(function(k) {
						if (k === 'success' || k === 'ok') return;
						if (out[k] == null || k === 'enabled' || k === 'status' || k === 'state') out[k] = statusObj[k];
					});
					if (out.status == null && statusObj.state != null) out.status = statusObj.state;
					return out;
				});
				self.modulesData = { available: true, modules: merged, error: '' };
				if (typeof window !== 'undefined') window.__zoraModuleListCache = merged;
				var nextKnown = Object.create(null);
				var hadSnapshot = !!self._knownModuleIds;
				var localSkip = self._localMutatedModIds || Object.create(null);
				var newlyAdded = [];
				merged.forEach(function(m) {
					var mid = moduleIdOf(m);
					if (!mid) return;
					nextKnown[mid] = true;
					if (hadSnapshot && !self._knownModuleIds[mid] && !localSkip[mid]) {
						newlyAdded.push(m);
					}
				});
				self._knownModuleIds = nextKnown;
				self._localMutatedModIds = Object.create(null);
				self.paintModules();
				if (newlyAdded.length) {
					triggerOverviewModuleSync(self);
					var newWithUi = [], newPureSdui = [];
					newlyAdded.forEach(function(m) {
						if (moduleUiModule(m)) newWithUi.push(m);
						else if (moduleHasUiSchema(m)) newPureSdui.push(m);
					});
					if (newWithUi.length) {
						var uiMods = newWithUi.map(function(m) { return moduleUiModule(m); });
						var uiMsg = newWithUi.length === 1
							? (function(m) {
								var nm = moduleDisplayName(m, moduleIdOf(m));
								return L('检测到新模块 ' + nm + '，刷新页面以加载新版界面', 'New module ' + nm + ' detected — refresh to load its UI');
							})(newWithUi[0])
							: L('检测到 ' + newWithUi.length + ' 个新模块，刷新页面以加载新版界面', newWithUi.length + ' new modules detected — refresh to load their UI');
						promptModuleUiRefresh(uiMsg, { key: 'newmod:' + newWithUi.map(moduleIdOf).sort().join(','), uiModules: uiMods });
					} else if (newPureSdui.length) {
						var sdMsg = newPureSdui.length === 1
							? (function(m) {
								var nm = moduleDisplayName(m, moduleIdOf(m));
								return L('新模块 ' + nm + ' 卡片已自动同步到概览', 'New module ' + nm + ' card hot-mounted on Overview');
							})(newPureSdui[0])
							: L('已自动同步 ' + newPureSdui.length + ' 个新模块卡片到概览', newPureSdui.length + ' new module cards hot-mounted on Overview');
						toast(sdMsg, 'ok');
					}
				}
			});
		});
	},

	paintModules: function() {
		if (this._destroyed || !this.bodyEl) return;
		var self = this;
		this._cancelPendingDrawer();
		if (this._modFocusTimer) { clearTimeout(this._modFocusTimer); this._modFocusTimer = null; }
		var d = this.modulesData || { available: false, modules: [], error: '' };
		var catState = this.catalogData || { status: 'idle', url: DEFAULT_CATALOG_URL, modules: [], sources: [], source_results: null, activeSource: 'all', sourcesOpen: false, sourcesLoaded: false, verified: false, error: '' };
		var catalogById = indexCatalogById(catState);
		var installedHeadHtml = '<div id="zora-mod-installed-head" style="grid-column:1 / -1;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:2px 2px 0;">' +
			'<h3 class="zora-field-label">' + esc(L('已安装', 'Installed')) + '</h3>' +
			'<button type="button" class="btn-ghost is-sm" data-mod-retry="1">' + esc(L('刷新列表', 'Refresh')) + '</button>' +
		'</div>';
		var bodyHtml = '';
		if (!d.available) {
			bodyHtml = '<article class="bento-card zora-set-card" id="zora-modules-unavailable" style="grid-column:1 / -1;">' +
				'<div class="card-head"><div><h2 class="card-title">' + esc(L('模块', 'Modules')) + '</h2>' +
				'<p class="zora-card-desc">' + esc(L('模块 broker 暂不可用，请检查后端状态或重试', 'Module broker unavailable — check backend status or retry')) + '</p></div>' +
				'<button type="button" class="btn-tactile" data-mod-retry="1">' + esc(L('重试', 'Retry')) + '</button></div>' +
				(d.error ? '<div class="zora-muted-note mono" style="font-size:var(--fs-xs);color:var(--danger);">' + esc(d.error) + '</div>' : '') +
				'</article>';
		} else if (!d.modules.length) {
			bodyHtml = '<article class="bento-card zora-set-card" id="zora-modules-empty" style="grid-column:1 / -1;">' +
				'<div class="card-head"><div><h2 class="card-title">' + esc(L('模块', 'Modules')) + '</h2>' +
				'<p class="zora-card-desc">' + esc(L('尚未安装任何 L1 / L2 模块', 'No L1 / L2 modules are installed yet')) + '</p></div>' +
				'<button type="button" class="btn-tactile" data-mod-retry="1">' + esc(L('刷新', 'Refresh')) + '</button></div>' +
				'</article>';
		} else {
			bodyHtml = d.modules.map(function(m, i) { return buildModuleCard(m, i, catalogById); }).join('');
		}
		var drawerHtml =
			'<div class="zora-mod-drawer-backdrop" id="zora-mod-cfg-backdrop" aria-hidden="true"></div>' +
			'<aside class="glass-overlay-panel zora-mod-drawer" id="zora-mod-cfg-drawer" role="dialog" aria-modal="true" aria-hidden="true" aria-labelledby="zora-mod-cfg-title">' +
				'<div class="zora-mod-drawer-head">' +
					'<div class="zora-mod-drawer-heading">' +
						'<h2 class="zora-overlay-title" id="zora-mod-cfg-title">' + esc(L('模块配置', 'Module Config')) + '</h2>' +
						'<span class="zora-mod-drawer-sub mono" id="zora-mod-cfg-sub"></span>' +
					'</div>' +
					'<button type="button" class="btn-ghost is-sm" id="zora-mod-cfg-close" aria-label="' + esc(L('关闭', 'Close')) + '">' + esc(L('关闭', 'Close')) + '</button>' +
				'</div>' +
				'<div class="zora-mod-drawer-body">' +
					'<article class="zora-set-card zora-mod-drawer-card" id="zora-ad-set-card" hidden></article>' +
					'<article class="zora-set-card zora-mod-drawer-card" id="zora-ext-mod-set-card" hidden></article>' +
				'</div>' +
			'</aside>';
		var verModalHtml =
			'<div class="zora-mod-ver-backdrop" id="zora-mod-ver-backdrop" aria-hidden="true"></div>' +
			'<div class="glass-overlay-panel zora-mod-ver-modal" id="zora-mod-ver-modal" role="dialog" aria-modal="true" aria-hidden="true" aria-label="' + esc(L('版本历史', 'Version History')) + '"></div>';
		var catalogHtml = renderCatalogZoneHtml(catState);
		this.bodyEl.innerHTML = '<div class="zora-settings-grid">' + catalogHtml + installedHeadHtml + bodyHtml + '</div>' + drawerHtml + verModalHtml;
		this.bindModulesEvents();
		var pendingCfg = (typeof window !== 'undefined' && window.__zoraPendingModuleConfig) ? String(window.__zoraPendingModuleConfig) : '';
		if (pendingCfg) {
			window.__zoraPendingModuleConfig = null;
			var pMod = d.available ? findModule(this, pendingCfg) : null;
			var pUiMod = pMod ? moduleUiModule(pMod) : '';
			var pIsAd = (pendingCfg === 'zora.autodirect' && !!pMod);
			var pIsSdui = (!pIsAd && !pUiMod && !!(pMod && moduleHasUiSchema(pMod)));
			var reduced = (dom && typeof dom.prefersReducedMotion === 'function')
				? dom.prefersReducedMotion()
				: !!(typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
			if (pMod) {
				var escId = pendingCfg.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
				var cardEl = this.bodyEl && this.bodyEl.querySelector ? this.bodyEl.querySelector('[data-mod-card="' + escId + '"]') : null;
				if (cardEl) {
					if (typeof cardEl.scrollIntoView === 'function') {
						try { cardEl.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'nearest' }); } catch (e) { try { cardEl.scrollIntoView(); } catch (e2) {} }
					}
					if (!reduced && cardEl.classList) {
						cardEl.classList.remove('is-mod-focus');
						void cardEl.offsetWidth;
						cardEl.classList.add('is-mod-focus');
						if (this._modFocusTimer) { clearTimeout(this._modFocusTimer); this._modFocusTimer = null; }
						this._modFocusTimer = setTimeout(function() {
							self._modFocusTimer = null;
							if (cardEl && cardEl.classList) cardEl.classList.remove('is-mod-focus');
						}, 900);
					}
				}
			}
			if (pIsAd || pUiMod || pIsSdui) {
				if (pUiMod) loadLazyConfigModule(this, pendingCfg, pUiMod).catch(function() {});
				else if (pIsSdui) {
					loadSduiConfigModule(this).catch(function() {});
					if (typeof zrpc.callModuleRead === 'function') {
						Promise.resolve(zrpc.callModuleRead(pendingCfg, 'ui_schema', '{}')).catch(function() {});
					}
				}
				this._cancelPendingDrawer();
				var runOpen = function() {
					if (self._destroyed || self.section !== 'modules') return;
					if (pIsAd) self._openAutoDirectConfig();
					else if (pUiMod) self._openApConfig(pendingCfg, pUiMod, pMod);
					else if (pIsSdui) self._openApConfig(pendingCfg, '', pMod);
				};
				this._pendingDrawerTimer = setTimeout(function() {
					self._pendingDrawerTimer = null;
					if (self._destroyed || self.section !== 'modules') return;
					if (typeof requestAnimationFrame === 'function') {
						self._pendingDrawerRaf = requestAnimationFrame(function() {
							self._pendingDrawerRaf = null;
							if (self._destroyed || self.section !== 'modules') return;
							self._pendingDrawerRaf = requestAnimationFrame(function() {
								self._pendingDrawerRaf = null;
								runOpen();
							});
						});
					} else {
						runOpen();
					}
				}, reduced ? 0 : 210);
			}
		} else if (this._activeModuleConfig === 'zora.autodirect' && d.available && findModule(this, 'zora.autodirect')) {
			this._openAutoDirectConfig();
		} else if (this._activeModuleConfig && d.available) {
			var aMod = findModule(this, this._activeModuleConfig);
			var aUiMod = aMod ? moduleUiModule(aMod) : '';
			if (aUiMod) this._openApConfig(this._activeModuleConfig, aUiMod, aMod);
			else if (aMod && moduleHasUiSchema(aMod)) this._openApConfig(this._activeModuleConfig, '', aMod);
		}
		if (this._activeVersionModId && d.available) {
			if (findModule(this, this._activeVersionModId)) this._paintModuleVersionsModal(this._activeVersionModId);
			else this.closeModuleVersions();
		}
		if (!pendingCfg && typeof this._consumePendingAnchor === 'function') this._consumePendingAnchor();
	},

	bindModulesEvents: function() {
		var self = this;
		if (!this.bodyEl || this.bodyEl._zoraModulesBound) return;
		this.bodyEl._zoraModulesBound = true;
		this.bodyEl.addEventListener('pointerenter', function(ev) {
			if (self.section !== 'modules') return;
			var t = ev.target;
			if (!t || !t.closest) return;
			var cfgBtn = t.closest('[data-mod-config]');
			if (!cfgBtn) return;
			var cfgId = cfgBtn.getAttribute('data-mod-config');
			if (!cfgId || cfgId === 'zora.autodirect') return;
			var targetMod = findModule(self, cfgId);
			var uiMod = targetMod && moduleUiModule(targetMod);
			if (uiMod) loadLazyConfigModule(self, cfgId, uiMod).catch(function() {});
			else if (targetMod && moduleHasUiSchema(targetMod)) loadSduiConfigModule(self).catch(function() {});
		}, true);
		this.bodyEl.addEventListener('click', function(ev) {
			if (self.section !== 'modules') return;
			var t = ev.target;
			if (!t || !t.closest) return;
			var retry = t.closest('[data-mod-retry]');
			if (retry) { ev.preventDefault(); self.renderModules(false); return; }
			var catLoad = t.closest('[data-cat-load]');
			if (catLoad) { ev.preventDefault(); self.loadCatalog(true); return; }
			var catToggleSources = t.closest('[data-cat-toggle-sources]');
			if (catToggleSources) { ev.preventDefault(); self.toggleCatalogSources(); return; }
			var catFilter = t.closest('[data-cat-filter-src]');
			if (catFilter) { ev.preventDefault(); self.setCatalogSourceFilter(catFilter.getAttribute('data-cat-filter-src')); return; }
			var catAddSrc = t.closest('[data-cat-add-src]');
			if (catAddSrc) { ev.preventDefault(); self.addCatalogSource(); return; }
			var catRmSrc = t.closest('[data-cat-remove-src]');
			if (catRmSrc) { ev.preventDefault(); self.removeCatalogSource(catRmSrc.getAttribute('data-cat-remove-src')); return; }
			var catTogSrc = t.closest('[data-cat-toggle-src]');
			if (catTogSrc) {
				ev.preventDefault();
				var curOn = catTogSrc.getAttribute('data-cat-src-enabled') === '1';
				self.toggleCatalogSource(catTogSrc.getAttribute('data-cat-toggle-src'), !curOn);
				return;
			}
			var catSave = t.closest('[data-cat-save-url]');
			if (catSave) { ev.preventDefault(); self.saveCatalogUrl(); return; }
			var catInst = t.closest('[data-cat-install]');
			if (catInst) {
				ev.preventDefault();
				self.handleCatalogInstall(
					catInst.getAttribute('data-cat-install'),
					catInst.getAttribute('data-cat-id'),
					catInst.getAttribute('data-cat-source-id')
				);
				return;
			}
			var verBtn = t.closest('[data-mod-versions]');
			if (verBtn) {
				ev.preventDefault();
				self.openModuleVersions(verBtn.getAttribute('data-mod-versions'));
				return;
			}
			var verClose = t.closest('[data-mod-ver-close]') || (t.id === 'zora-mod-ver-backdrop' ? t : null);
			if (verClose) {
				ev.preventDefault();
				self.closeModuleVersions();
				return;
			}
			var verLoadCat = t.closest('[data-mod-ver-load-cat]');
			if (verLoadCat) {
				ev.preventDefault();
				self.loadCatalog(true);
				return;
			}
			var verInst = t.closest('[data-mod-ver-install]');
			if (verInst) {
				ev.preventDefault();
				self.handleCatalogInstall(
					verInst.getAttribute('data-mod-ver-install'),
					verInst.getAttribute('data-cat-id'),
					verInst.getAttribute('data-cat-source-id'),
					verInst.getAttribute('data-cat-version')
				);
				return;
			}
			var cfgBtn = t.closest('[data-mod-config]');
			if (cfgBtn) {
				ev.preventDefault();
				var cfgId = cfgBtn.getAttribute('data-mod-config');
				if (cfgId === 'zora.autodirect') {
					if (self._activeModuleConfig === 'zora.autodirect') self._closeAutoDirectConfig();
					else self._openAutoDirectConfig();
				} else {
					var targetMod = findModule(self, cfgId);
					var uiMod = targetMod && moduleUiModule(targetMod);
					if (self._activeModuleConfig === cfgId) self._closeApConfig();
					else if (uiMod) self._openApConfig(cfgId, uiMod, targetMod);
					else if (targetMod && moduleHasUiSchema(targetMod)) self._openApConfig(cfgId, '', targetMod);
				}
				return;
			}
			var drawerClose = t.closest('#zora-mod-cfg-close') || (t.id === 'zora-mod-cfg-backdrop' ? t : null);
			if (drawerClose) {
				ev.preventDefault();
				if (self._activeModuleConfig === 'zora.autodirect') self._closeAutoDirectConfig();
				else self._closeApConfig();
				self._closeConfigDrawer();
				return;
			}
			var adClose = t.closest('#zora-ad-set-close');
			if (adClose) { ev.preventDefault(); self._closeAutoDirectConfig(); return; }
			var apClose = t.closest('#zora-ap-set-close, #zora-ext-mod-set-close');
			if (apClose) { ev.preventDefault(); self._closeApConfig(); return; }
			var actBtn = t.closest('[data-mod-action]');
			if (actBtn) {
				ev.preventDefault();
				self.handleModuleAction(actBtn.getAttribute('data-mod-action'), actBtn.getAttribute('data-mod-id'));
			}
		});
	},

	_ensureCatalogState: function() {
		if (!this.catalogData || typeof this.catalogData !== 'object') {
			this.catalogData = { status: 'idle', url: DEFAULT_CATALOG_URL, modules: [], sources: [], source_results: null, activeSource: 'all', sourcesOpen: false, sourcesLoaded: false, verified: false, error: '' };
		}
		return this.catalogData;
	},

	toggleCatalogSources: function() {
		var cat = this._ensureCatalogState();
		cat.sourcesOpen = !cat.sourcesOpen;
		var colEl = findCatEl(this, 'zora-cat-src-collapse');
		if (colEl) {
			S.setCollapseOpen(colEl, cat.sourcesOpen);
			syncCatalogSourcesUi(this);
		} else {
			this.paintModules();
		}
		if (cat.sourcesOpen && !cat.sourcesLoaded) {
			return this.loadCatalogSources();
		}
		return Promise.resolve();
	},

	setCatalogSourceFilter: function(srcId) {
		var cat = this._ensureCatalogState();
		cat.activeSource = String(srcId || 'all').trim() || 'all';
		this.paintModules();
	},

	loadCatalogSources: function() {
		var self = this;
		if (this._destroyed || this.section !== 'modules') return Promise.resolve();
		if (typeof zrpc.callModuleManage !== 'function') return Promise.resolve();
		var cat = this._ensureCatalogState();
		cat.sourcesLoading = true;
		patchCatalogSourcesPanel(this, { preserveDraft: true });
		return Promise.resolve(zrpc.callModuleManage('catalog_sources', '', '')).then(function(res) {
			if (self._destroyed || self.section !== 'modules') return;
			var cur = self._ensureCatalogState();
			cur.sourcesLoading = false;
			if (res && res.success !== false && Array.isArray(res.sources)) {
				cur.sources = res.sources;
				cur.sourcesLoaded = true;
				if (res.catalog_url) cur.url = String(res.catalog_url);
			}
			if (!patchCatalogSourcesPanel(self, { preserveDraft: true })) self.paintModules();
		}).catch(function() {
			if (self._destroyed || self.section !== 'modules') return;
			var cur = self._ensureCatalogState();
			cur.sourcesLoading = false;
			patchCatalogSourcesPanel(self, { preserveDraft: true });
		});
	},

	addCatalogSource: function() {
		var self = this;
		var nameEl = gEl('zora-cat-src-name');
		var urlEl = gEl('zora-cat-src-url');
		var pkEl = gEl('zora-cat-src-pubkey');
		var name = nameEl ? String(nameEl.value || '').trim() : '';
		var url = urlEl ? String(urlEl.value || '').trim() : '';
		var pubkey = pkEl ? String(pkEl.value || '').trim().toLowerCase() : '';
		if (!url || !/^https:\/\//i.test(url)) {
			toast(L('软件源必须是有效的 https:// 地址', 'Source URL must be a valid https:// URL'), 'warn');
			return Promise.resolve();
		}
		if (pubkey && !/^[0-9a-f]{64}$/.test(pubkey)) {
			toast(L('Ed25519 公钥必须是 64 位十六进制字符', 'Ed25519 pubkey must be 64 hex characters'), 'warn');
			return Promise.resolve();
		}
		if (typeof zrpc.callModuleManage !== 'function') {
			toast(L('模块管理 RPC 不可用', 'Module manage RPC unavailable'), 'warn');
			return Promise.resolve();
		}
		var payload = { name: name, url: url };
		if (pubkey) payload.pubkey_hex = pubkey;
		return Promise.resolve(zrpc.callModuleManage('catalog_add_source', '', JSON.stringify(payload))).then(function(res) {
			if (res && res.success === false) throw new Error(res.error || res.message || L('添加软件源失败', 'Failed to add source'));
			if (self._destroyed || self.section !== 'modules') return;
			var cur = self._ensureCatalogState();
			if (res && Array.isArray(res.sources)) cur.sources = res.sources;
			else if (res && res.source) cur.sources = normalizeCatalogSources(cur).concat([res.source]);
			cur.sourcesLoaded = true;
			cur.sourcesOpen = true;
			toast(L('已添加软件源', 'Source added'), 'ok');
			var colEl = findCatEl(self, 'zora-cat-src-collapse');
			if (colEl) S.setCollapseOpen(colEl, true);
			var needsFilterMount = cur.status === 'loaded' && !findCatEl(self, 'zora-cat-filter-row') && normalizeCatalogSources(cur).some(function(s) { return s.enabled; });
			if (needsFilterMount || !patchCatalogSourcesPanel(self)) self.paintModules();
		}).catch(function(err) {
			if (self._destroyed || self.section !== 'modules') return;
			toast(L('添加软件源失败: ', 'Failed to add source: ') + ((err && err.message) || ''), 'danger');
		});
	},

	removeCatalogSource: function(srcId) {
		var self = this;
		var id = String(srcId || '').trim();
		if (!id || id === 'official') return Promise.resolve();
		if (typeof zrpc.callModuleManage !== 'function') {
			toast(L('模块管理 RPC 不可用', 'Module manage RPC unavailable'), 'warn');
			return Promise.resolve();
		}
		return zConfirm(
			L('确认删除软件源「' + id + '」？已安装的模块不会被卸载。', 'Remove source "' + id + '"? Installed modules will not be uninstalled.'),
			{ title: L('删除软件源', 'Remove Source'), confirmText: L('确认删除', 'Remove'), danger: true }
		).then(function(ok) {
			if (!ok || self._destroyed || self.section !== 'modules') return;
			return Promise.resolve(zrpc.callModuleManage('catalog_remove_source', id, '')).then(function(res) {
				if (res && res.success === false) throw new Error(res.error || res.message || L('删除软件源失败', 'Failed to remove source'));
				if (self._destroyed || self.section !== 'modules') return;
				var cur = self._ensureCatalogState();
				var prevActive = cur.activeSource;
				if (res && Array.isArray(res.sources)) cur.sources = res.sources;
				else cur.sources = normalizeCatalogSources(cur).filter(function(s) { return s.id !== id; });
				if (cur.activeSource === id) cur.activeSource = 'all';
				cur.sourcesLoaded = true;
				toast(L('软件源已删除', 'Source removed'), 'ok');
				var activeChanged = (cur.status === 'loaded' && prevActive !== cur.activeSource);
				if (activeChanged || !patchCatalogSourcesPanel(self, { preserveDraft: true })) self.paintModules();
			}).catch(function(err) {
				if (self._destroyed || self.section !== 'modules') return;
				toast(L('删除软件源失败: ', 'Failed to remove source: ') + ((err && err.message) || ''), 'danger');
			});
		});
	},

	toggleCatalogSource: function(srcId, nextEnabled) {
		var self = this;
		var id = String(srcId || '').trim();
		if (!id) return Promise.resolve();
		if (typeof zrpc.callModuleManage !== 'function') {
			toast(L('模块管理 RPC 不可用', 'Module manage RPC unavailable'), 'warn');
			return Promise.resolve();
		}
		return Promise.resolve(zrpc.callModuleManage('catalog_toggle_source', id, JSON.stringify({ enabled: !!nextEnabled }))).then(function(res) {
			if (res && res.success === false) throw new Error(res.error || res.message || L('切换软件源状态失败', 'Failed to toggle source'));
			if (self._destroyed || self.section !== 'modules') return;
			var cur = self._ensureCatalogState();
			var prevActive = cur.activeSource;
			if (res && Array.isArray(res.sources)) cur.sources = res.sources;
			else cur.sources = normalizeCatalogSources(cur).map(function(s) { return s.id === id ? Object.assign({}, s, { enabled: !!nextEnabled }) : s; });
			if (!nextEnabled && cur.activeSource === id) cur.activeSource = 'all';
			cur.sourcesLoaded = true;
			var activeChanged = (cur.status === 'loaded' && prevActive !== cur.activeSource);
			var needsFilterMount = (cur.status === 'loaded' && !findCatEl(self, 'zora-cat-filter-row') && normalizeCatalogSources(cur).some(function(s) { return s.enabled; }));
			if (activeChanged || needsFilterMount || !patchCatalogSourcesPanel(self, { preserveDraft: true })) self.paintModules();
		}).catch(function(err) {
			if (self._destroyed || self.section !== 'modules') return;
			toast(L('切换软件源状态失败: ', 'Failed to toggle source: ') + ((err && err.message) || ''), 'danger');
		});
	},

	saveCatalogUrl: function() {
		var self = this;
		var el = gEl('zora-cat-url') || gEl('zora-mod-catalog-url');
		var url = el ? String(el.value || '').trim() : '';
		if (url && !/^https:\/\//i.test(url)) {
			toast(L('软件源必须是有效的 https:// 地址', 'Source URL must be a valid https:// URL'), 'warn');
			return Promise.resolve();
		}
		if (typeof zrpc.callModuleManage !== 'function') {
			toast(L('模块管理 RPC 不可用', 'Module manage RPC unavailable'), 'warn');
			return Promise.resolve();
		}
		return Promise.resolve(zrpc.callModuleManage('set_catalog_url', '', JSON.stringify({ url: url }))).then(function(res) {
			if (res && res.success === false) throw new Error(res.error || res.message || L('保存软件源失败', 'Failed to save source URL'));
			if (self._destroyed || self.section !== 'modules') return;
			var saved = (res && res.catalog_url) ? String(res.catalog_url) : (url || DEFAULT_CATALOG_URL);
			var prev = self._ensureCatalogState();
			self.catalogData = Object.assign({}, prev, {
				url: saved,
				status: 'idle',
				modules: [],
				sources: (res && Array.isArray(res.sources)) ? res.sources : prev.sources,
				error: ''
			});
			toast(L('软件源已保存', 'Source saved'), 'ok');
			self.paintModules();
		}).catch(function(err) {
			if (self._destroyed || self.section !== 'modules') return;
			toast(L('保存软件源失败: ', 'Failed to save source URL: ') + ((err && err.message) || ''), 'danger');
		});
	},

	loadCatalog: function(forceRefresh) {
		var self = this;
		if (this._destroyed || self.section !== 'modules') return Promise.resolve();
		if (typeof zrpc.callModuleManage !== 'function') {
			this.catalogData = Object.assign({}, this._ensureCatalogState(), { status: 'error', error: L('模块管理 RPC 不可用', 'Module manage RPC unavailable') });
			this.paintModules();
			return Promise.resolve();
		}
		var urlEl = gEl('zora-cat-url') || gEl('zora-mod-catalog-url');
		var prev = this._ensureCatalogState();
		var curUrl = (urlEl && String(urlEl.value || '').trim()) || prev.url || DEFAULT_CATALOG_URL;
		this.catalogData = Object.assign({}, prev, { status: 'loading', url: curUrl, error: '' });
		this.paintModules();
		var reqSeq = (this._catalogSeq || 0) + 1;
		this._catalogSeq = reqSeq;
		var payload = JSON.stringify({ refresh: forceRefresh !== false });
		return Promise.resolve(zrpc.callModuleManage('catalog', '', payload)).then(function(res) {
			if (self._destroyed || self.section !== 'modules' || self._catalogSeq !== reqSeq) return;
			if (!res || res.success === false || !Array.isArray(res.modules)) {
				throw new Error(responseError(res, L('商店加载失败', 'Store load failed')));
			}
			var cur = self._ensureCatalogState();
			var hasSources = Array.isArray(res.sources) && res.sources.length > 0;
			self.catalogData = Object.assign({}, cur, {
				status: 'loaded',
				url: String(res.catalog_url || curUrl),
				modules: res.modules,
				sources: hasSources ? res.sources : cur.sources,
				sourcesLoaded: hasSources ? true : cur.sourcesLoaded,
				source_results: res.source_results || null,
				verified: res.verified === true,
				arch: String(res.arch || ''),
				zorad_version: String(res.zorad_version || ''),
				generated_at: res.generated_at || 0,
				busyId: '',
				error: ''
			});
			self.paintModules();
		}).catch(function(err) {
			if (self._destroyed || self.section !== 'modules' || self._catalogSeq !== reqSeq) return;
			self.catalogData = Object.assign({}, self._ensureCatalogState(), {
				status: 'error',
				url: curUrl,
				busyId: '',
				error: (err && err.message) || L('无法连接模块商店（离线或签名校验失败）', 'Unable to reach module store (offline or signature verification failed)')
			});
			self.paintModules();
		});
	},

	handleCatalogInstall: function(op, id, sourceId, targetVersion) {
		var self = this;
		var act = (op === 'upgrade') ? 'upgrade' : 'install';
		var modId = String(id || '').trim();
		if (!modId) return Promise.resolve();
		var reqSrcId = String(sourceId || '').trim();
		var reqVer = String(targetVersion || '').trim();
		var cat = this.catalogData || {};
		var entry = null;
		asArray(cat.modules).forEach(function(item) {
			if (moduleIdOf(item) !== modId) return;
			if (!entry || (reqSrcId && String(item.source_id || '') === reqSrcId)) entry = item;
		});
		var verEntry = null;
		if (reqVer && entry && Array.isArray(entry.versions)) {
			for (var vi = 0; vi < entry.versions.length; vi++) {
				if (entry.versions[vi] && String(entry.versions[vi].version || '').trim() === reqVer) {
					verEntry = entry.versions[vi];
					break;
				}
			}
		}
		var effectiveSrcId = reqSrcId || String((verEntry && verEntry.source_id) || (entry && entry.source_id) || '').trim();
		var vSrc = verEntry || entry;
		var entryVerified = vSrc
			? ((vSrc.verified === false || vSrc.signed === false) ? false : ((vSrc.verified === true || vSrc.signed === true) ? true : (entry && (entry.verified === true || entry.signed === true) ? true : (cat.verified === true))))
			: (cat.verified === true);
		var isUnsigned = !entryVerified;
		var execute = function(allowUnsigned) {
			if (typeof zrpc.callModuleManage !== 'function') {
				toast(L('模块管理 RPC 不可用', 'Module manage RPC unavailable'), 'warn');
				return Promise.resolve();
			}
			self.catalogData = Object.assign({}, self._ensureCatalogState(), { busyId: modId });
			self.paintModules();
			var opts = { allow_unsigned: !!allowUnsigned };
			if (effectiveSrcId) opts.source_id = effectiveSrcId;
			if (reqVer) opts.version = reqVer;
			var optsJson = JSON.stringify(opts);
			return Promise.resolve(zrpc.callModuleManage(act, modId, optsJson)).then(function(res) {
				if (res && res.success === false) throw new Error(res.error || res.message || L('操作失败', 'Operation failed'));
				if (self._destroyed) return;
				toast(L('模块 ' + modId + (reqVer ? (' v' + reqVer) : '') + (act === 'upgrade' ? ' 已升级' : ' 已安装'), 'Module ' + modId + (reqVer ? (' v' + reqVer) : '') + (act === 'upgrade' ? ' upgraded' : ' installed')), 'ok');
				self.catalogData = Object.assign({}, self.catalogData || {}, { busyId: '' });
				if (!self._localMutatedModIds) self._localMutatedModIds = Object.create(null);
				self._localMutatedModIds[modId] = true;
				var prevMod = findModule(self, modId);
				var refreshP = (self.section === 'modules') ? self.renderModules(true) : Promise.resolve();
				return refreshP.then(function() {
					if (self._destroyed) return;
					var curMod = findModule(self, modId) || prevMod;
					var resMod = (res && res.module && typeof res.module === 'object') ? res.module : null;
					var uiMod = moduleUiModule(curMod) || moduleUiModule(entry) || moduleUiModule(resMod);
					if (uiMod) {
						var dispName = moduleDisplayName(curMod || entry || resMod, modId);
						promptModuleUiRefresh(
							L('模块 ' + dispName + ' 已更新，刷新页面以加载新版界面', 'Module ' + dispName + ' updated — refresh to load the new UI'),
							{ key: act + ':' + modId + ':' + String((curMod && curMod.version) || reqVer || Date.now()), uiModule: uiMod }
						);
					}
					triggerOverviewModuleSync(self);
					if (self.section === 'modules' && self.catalogData && self.catalogData.status === 'loaded') return self.loadCatalog(false);
				});
			}).catch(function(err) {
				if (self._destroyed || self.section !== 'modules') return;
				self.catalogData = Object.assign({}, self.catalogData || {}, { busyId: '' });
				toast(L('模块' + (act === 'upgrade' ? '升级' : '安装') + '失败: ', 'Module ' + act + ' failed: ') + ((err && err.message) || ''), 'danger');
				self.paintModules();
			});
		};
		if (isUnsigned) {
			return zConfirm(
				L('警告：模块商店或模块 ' + modId + ' 未通过 Ed25519 签名校验。安装未签名模块可能存在安全风险，请确认来源可信。', 'Warning: store or module ' + modId + ' has no valid Ed25519 signature. Installing unsigned code carries security risks. Only proceed if you trust the source.'),
				{ title: L('安装未签名模块？', 'Install Unsigned Module?'), confirmText: L('我已了解风险，仍然继续', 'Proceed Anyway'), danger: true }
			).then(function(ok) { if (!ok || self._destroyed || self.section !== 'modules') return; return execute(true); });
		}
		return execute(false);
	},

	confirmUninstallModule: function(id) {
		var self = this;
		var canModal = (typeof document !== 'undefined' && document && document.body && typeof document.createElement === 'function' && typeof document.body.appendChild === 'function');
		if (!canModal) {
			return zConfirm(
				L('确认卸载模块 ' + id + '？（默认保留 data/ 配置数据）', 'Uninstall module ' + id + '? (data/ is preserved by default)'),
				{ title: L('卸载模块', 'Uninstall Module'), confirmText: L('确认卸载', 'Uninstall'), danger: true }
			).then(function(ok) { return { ok: !!ok, purgeData: false }; });
		}
		return new Promise(function(resolve) {
			var settled = false, bd = document.createElement('div');
			bd.className = 'zora-confirm-backdrop';
			bd.setAttribute('role', 'dialog');
			bd.setAttribute('aria-modal', 'true');
			bd.innerHTML = '<div class="zora-confirm-dialog glass-overlay-panel">' +
				'<h3 class="zora-confirm-title">' + esc(L('卸载模块', 'Uninstall Module')) + '</h3>' +
				'<p class="zora-confirm-msg">' + esc(L('确认卸载模块「' + id + '」？默认保留 data/ 目录中的配置与私钥，便于重装后恢复。', 'Uninstall module "' + id + '"? Config and keys under data/ are preserved by default so reinstalling restores them.')) + '</p>' +
				'<label style="display:flex;align-items:center;gap:8px;margin:10px 0 4px;font-size:var(--fs-sm);cursor:pointer;">' +
					'<input type="checkbox" id="zora-mod-purge-data">' +
					'<span>' + esc(L('同时清除模块数据（data/，不可恢复）', 'Also purge module data (data/, irreversible)')) + '</span>' +
				'</label>' +
				'<div class="zora-confirm-actions">' +
					'<button type="button" class="btn-ghost" data-uninst-cancel="1">' + esc(L('取消', 'Cancel')) + '</button>' +
					'<button type="button" class="btn-tactile is-danger" data-uninst-ok="1">' + esc(L('确认卸载', 'Uninstall')) + '</button>' +
				'</div>' +
			'</div>';
			var done = function(ok) {
				if (settled) return;
				settled = true;
				var cb = bd.querySelector ? bd.querySelector('#zora-mod-purge-data') : null;
				var purge = !!(ok && cb && cb.checked);
				try { document.removeEventListener('keydown', onKey); } catch (e) {}
				try { if (bd.parentNode) bd.parentNode.removeChild(bd); } catch (e) {}
				resolve({ ok: !!ok, purgeData: purge });
			};
			var onKey = function(ev) { if (ev.key === 'Escape') done(false); };
			bd.addEventListener('click', function(ev) {
				var t = ev.target;
				if (t === bd || (t && t.closest && t.closest('[data-uninst-cancel]'))) { done(false); return; }
				if (t && t.closest && t.closest('[data-uninst-ok]')) done(true);
			});
			try { document.addEventListener('keydown', onKey); } catch (e) {}
			document.body.appendChild(bd);
		});
	},

	handleModuleAction: function(action, id, path) {
		var self = this;
		var mod = findModule(this, String(id || ''));
		if (!mod || !action) return Promise.resolve();
		var run = function(extraPath) {
			if (typeof zrpc.callModuleManage !== 'function') {
				toast(L('模块管理 RPC 不可用', 'Module manage RPC unavailable'), 'warn');
				return Promise.resolve();
			}
			var arg = extraPath !== undefined ? String(extraPath) : (path ? String(path) : '');
			return Promise.resolve(zrpc.callModuleManage(action, id, arg)).then(function(res) {
				if (res && res.success === false) throw new Error(res.error || res.message || L('模块操作失败', 'Module action failed'));
				if (self._destroyed) return;
				toast(L('模块 ' + id + ' 已执行 ' + action, 'Module ' + id + ' ' + action + ' completed'), 'ok');
				var prevMod = mod;
				var refreshP = (self.section === 'modules') ? self.renderModules(true) : Promise.resolve();
				return refreshP.then(function() {
					if (self._destroyed) return;
					if (action === 'rollback') {
						var curMod = findModule(self, id) || prevMod;
						var uiMod = moduleUiModule(curMod) || moduleUiModule(prevMod);
						if (uiMod) {
							var dispName = moduleDisplayName(curMod || prevMod, id);
							promptModuleUiRefresh(
								L('模块 ' + dispName + ' 已更新，刷新页面以加载新版界面', 'Module ' + dispName + ' updated — refresh to load the new UI'),
								{ key: 'rollback:' + id + ':' + String((curMod && curMod.version) || Date.now()), uiModule: uiMod }
							);
						}
					}
					if (action === 'rollback' || action === 'enable' || action === 'disable' || action === 'uninstall' || action === 'reload') {
						triggerOverviewModuleSync(self);
					}
				});
			}).catch(function(err) {
				if (self._destroyed) return;
				toast(L('模块操作失败: ', 'Module action failed: ') + ((err && err.message) || ''), 'danger');
			});
		};
		if (action === 'uninstall') {
			return this.confirmUninstallModule(id).then(function(ans) {
				if (!ans || !ans.ok || self._destroyed || self.section !== 'modules') return;
				return run(JSON.stringify({ purge_data: !!ans.purgeData }));
			});
		}
		if (action === 'rollback') {
			return zConfirm(
				L('确认将模块 ' + id + ' 回滚到上一版本（data/ 会保留）？', 'Roll back module ' + id + ' to its previous version? (data/ is preserved)'),
				{ title: L('回滚模块', 'Rollback Module'), confirmText: L('确认回滚', 'Rollback'), danger: true }
			).then(function(ok) { if (!ok || self._destroyed || self.section !== 'modules') return; return run(''); });
		}
		if (action === 'enable' && moduleIsUnsigned(mod)) {
			return zConfirm(
				L('警告：模块 ' + id + ' 未包含有效 Ed25519 签名。启用未签名模块将允许未经审核的代码在本机运行，请确认来源可信。', 'Warning: module ' + id + ' has no valid Ed25519 signature. Enabling an unsigned module allows unreviewed code to run on this router. Only continue if you trust the source.'),
				{ title: L('启用未签名模块？', 'Enable Unsigned Module?'), confirmText: L('我已了解风险，仍然启用', 'Enable Anyway'), danger: true }
			).then(function(ok) { if (!ok || self._destroyed || self.section !== 'modules') return; return run(); });
		}
		return run();
	},

	_syncModOverlayKey: function() {
		var self = this;
		var need = !!(this._activeModuleConfig || this._activeVersionModId);
		if (typeof document === 'undefined' || !document || typeof document.addEventListener !== 'function') return;
		if (need && !this._onModOverlayKey) {
			this._onModOverlayKey = function(ev) {
				if (!ev || ev.key !== 'Escape') return;
				if (document.querySelector && document.querySelector('.zora-confirm-backdrop')) return;
				if (self._activeVersionModId) {
					ev.preventDefault();
					self.closeModuleVersions();
				} else if (self._activeModuleConfig) {
					ev.preventDefault();
					if (self._activeModuleConfig === 'zora.autodirect') self._closeAutoDirectConfig();
					else self._closeApConfig();
					self._closeConfigDrawer();
				}
			};
			document.addEventListener('keydown', this._onModOverlayKey);
		} else if (!need && this._onModOverlayKey) {
			try { document.removeEventListener('keydown', this._onModOverlayKey); } catch (e) {}
			this._onModOverlayKey = null;
		}
	},

	_syncModOverlayLock: function() {
		if (typeof document === 'undefined' || !document || !document.body || !document.body.classList) return;
		var drawerOpen = !!this._modDrawerOpen;
		var modalOpen = !!this._modVerModalOpen;
		document.body.classList.toggle('zora-mod-drawer-open', drawerOpen);
		if (drawerOpen || modalOpen) document.body.classList.add('zora-overlay-lock');
		else document.body.classList.remove('zora-overlay-lock');
	},

	_cancelPendingDrawer: function() {
		if (this._pendingDrawerTimer) {
			clearTimeout(this._pendingDrawerTimer);
			this._pendingDrawerTimer = null;
		}
		if (this._pendingDrawerRaf && typeof cancelAnimationFrame === 'function') {
			try { cancelAnimationFrame(this._pendingDrawerRaf); } catch (e) {}
			this._pendingDrawerRaf = null;
		}
	},

	_openConfigDrawer: function(modId, title, subtitle) {
		var drawer = gEl('zora-mod-cfg-drawer');
		var bd = gEl('zora-mod-cfg-backdrop');
		var titleEl = gEl('zora-mod-cfg-title');
		var subEl = gEl('zora-mod-cfg-sub');
		if (titleEl && title) titleEl.textContent = String(title);
		if (subEl) subEl.textContent = subtitle ? String(subtitle) : (modId ? String(modId) : '');
		if (drawer && (!drawer.classList || !drawer.classList.contains('is-open'))) {
			void drawer.offsetWidth;
		}
		if (bd) {
			bd.classList.add('is-open');
			bd.setAttribute('aria-hidden', 'false');
		}
		if (drawer) {
			drawer.classList.add('is-open');
			drawer.setAttribute('aria-hidden', 'false');
		}
		this._modDrawerOpen = true;
		this._syncModOverlayLock();
		this._syncModOverlayKey();
	},

	_closeConfigDrawer: function() {
		this._cancelPendingDrawer();
		var drawer = gEl('zora-mod-cfg-drawer');
		var bd = gEl('zora-mod-cfg-backdrop');
		if (drawer) {
			drawer.classList.remove('is-open');
			drawer.setAttribute('aria-hidden', 'true');
		}
		if (bd) {
			bd.classList.remove('is-open');
			bd.setAttribute('aria-hidden', 'true');
		}
		this._modDrawerOpen = false;
		this._syncModOverlayLock();
		this._syncModOverlayKey();
	},

	_paintModuleVersionsModal: function(modId) {
		var id = String(modId || this._activeVersionModId || '').trim();
		var mod = findModule(this, id);
		var modal = gEl('zora-mod-ver-modal');
		var bd = gEl('zora-mod-ver-backdrop');
		if (!mod) { this.closeModuleVersions(); return; }
		var catState = this._ensureCatalogState();
		var catById = indexCatalogById(catState);
		var html = buildVersionModalHtml(mod, catById[id] || null, catState);
		if (modal) {
			modal.innerHTML = html;
			modal.classList.add('is-open');
			modal.setAttribute('aria-hidden', 'false');
		}
		if (bd) {
			bd.classList.add('is-open');
			bd.setAttribute('aria-hidden', 'false');
		}
		this._modVerModalOpen = true;
		this._syncModOverlayLock();
		this._syncModOverlayKey();
	},

	openModuleVersions: function(modId) {
		var id = String(modId || '').trim();
		if (!id || !findModule(this, id)) return;
		this._activeVersionModId = id;
		var catState = this._ensureCatalogState();
		this._paintModuleVersionsModal(id);
		if (catState.status === 'idle') {
			var self = this;
			Promise.resolve(this.loadCatalog(false)).then(function() {
				if (!self._destroyed && self._modVerModalOpen && self._activeVersionModId === id) {
					self._paintModuleVersionsModal(id);
				}
			}).catch(function() {});
		}
	},

	closeModuleVersions: function() {
		this._activeVersionModId = null;
		var modal = gEl('zora-mod-ver-modal');
		var bd = gEl('zora-mod-ver-backdrop');
		if (modal) {
			modal.classList.remove('is-open');
			modal.setAttribute('aria-hidden', 'true');
			modal.innerHTML = '';
		}
		if (bd) {
			bd.classList.remove('is-open');
			bd.setAttribute('aria-hidden', 'true');
		}
		this._modVerModalOpen = false;
		this._syncModOverlayLock();
		this._syncModOverlayKey();
	},

	_closeApConfig: function(opts) {
		var card = gEl('zora-ext-mod-set-card');
		var uiMod = this._activeUiModule;
		var mod = uiMod && this._lazyModCache && this._lazyModCache[uiMod];
		if (mod && typeof mod.closeConfig === 'function') { mod.closeConfig(this, card); }
		this._activeUiModule = null;
		if (this._activeModuleConfig && this._activeModuleConfig !== 'zora.autodirect') this._activeModuleConfig = null;
		if (card) { card.hidden = true; card.innerHTML = ''; }
		if (!(opts && opts.keepDrawer) && !this._activeModuleConfig) this._closeConfigDrawer();
	},

	_openApConfig: function(modId, uiModule, modMeta) {
		this._cancelPendingDrawer();
		var self = this, card = gEl('zora-ext-mod-set-card');
		var targetId = String(modId || '');
		var targetMod = modMeta || findModule(this, targetId);
		var validPath = validUiModule(uiModule);
		var useSdui = !validPath && !!(targetMod && moduleHasUiSchema(targetMod));
		var reqPath = validPath || (useSdui ? 'zora.module_sdui' : '');
		if (!card || !targetId || !reqPath) return Promise.resolve();
		this._closeAutoDirectConfig({ keepDrawer: true });
		this._activeModuleConfig = targetId;
		this._activeUiModule = reqPath;
		var targetName = String((targetMod && (targetMod.name || targetMod.display_name || targetMod.title)) || targetId);
		card.hidden = false;
		card.innerHTML = renderModSkelHtml();
		this._openConfigDrawer(targetId, targetName, targetId);
		var loader = useSdui ? loadSduiConfigModule(self) : loadLazyConfigModule(self, targetId, reqPath);
		return loader.then(function(mod) {
			if (self._destroyed || self.section !== 'modules' || self._activeModuleConfig !== targetId) return;
			if (!mod || typeof mod.openConfig !== 'function')
				throw new Error('Module UI missing openConfig: ' + reqPath);
			return useSdui ? mod.openConfig(self, card, targetMod) : mod.openConfig(self, card);
		}).catch(function(err) {
			if (self._destroyed || self.section !== 'modules') return;
			card.innerHTML = '<div class="zora-empty">' + esc(L('加载模块配置失败: ', 'Failed to load module config: ') + ((err && err.message) || '')) + '</div>';
		});
	},

	_paintApConfigCard: function(dataInput) {
		var self = this, card = gEl('zora-ext-mod-set-card'), reqPath = this._activeUiModule;
		if (!card || !reqPath) return;
		var cached = this._lazyModCache && this._lazyModCache[reqPath];
		if (cached && typeof cached.paintConfigCard === 'function') { cached.paintConfigCard(this, card, dataInput); return; }
		loadLazyConfigModule(self, this._activeModuleConfig || '', reqPath).then(function(mod) {
			if (mod && typeof mod.paintConfigCard === 'function') mod.paintConfigCard(self, card, dataInput);
		}).catch(function() {});
	},

	_closeAutoDirectConfig: function(opts) {
		if (this._activeModuleConfig === 'zora.autodirect') this._activeModuleConfig = null;
		var card = gEl('zora-ad-set-card');
		if (card) { card.hidden = true; card.innerHTML = ''; }
		if (typeof this.clearDirtyState === 'function') this.clearDirtyState();
		if (!(opts && opts.keepDrawer) && !this._activeModuleConfig) this._closeConfigDrawer();
	},

	_openAutoDirectConfig: function() {
		this._cancelPendingDrawer();
		var self = this;
		var card = gEl('zora-ad-set-card');
		if (!card) return Promise.resolve();
		this._closeApConfig({ keepDrawer: true });
		this._activeModuleConfig = 'zora.autodirect';
		card.hidden = false;
		card.innerHTML = renderModSkelHtml();
		this._openConfigDrawer('zora.autodirect', L('自动直连', 'Auto-Direct'), 'zora.autodirect');
		var reqSeq = (this._adCfgSeq || 0) + 1;
		this._adCfgSeq = reqSeq;
		return Promise.resolve().then(function() {
			return Promise.all([
				Promise.resolve(zrpc.callAutoDirectView()).catch(function() { return null; }),
				safeCall(zrpc.callCapabilities())
			]);
		}).then(function(pair) {
			if (self._destroyed || self.section !== 'modules' || self._adCfgSeq !== reqSeq || self._activeModuleConfig !== 'zora.autodirect') return;
			if (pair[1] && typeof pair[1] === 'object') self.caps = pair[1];
			self._adConfigData = pair[0] || {};
			self._paintAutoDirectConfigCard(self._adConfigData);
		}).catch(function(err) {
			if (self._destroyed || self.section !== 'modules' || self._adCfgSeq !== reqSeq || self._activeModuleConfig !== 'zora.autodirect') return;
			card.innerHTML = '<div class="zora-empty">' + esc(L('加载模块配置失败: ', 'Failed to load module config: ') + ((err && err.message) || '')) + '</div>';
		});
	},

	_paintAutoDirectConfigCard: function(adInput) {
		var self = this, card = gEl('zora-ad-set-card');
		if (!card || this._destroyed || this.section !== 'modules') return;
		var ad = adInput || {};
		var adCfg = (ad && typeof ad.config === 'object' && ad.config) ? ad.config : ad;
		var adAvail = !!ad.available;
		var adWritable = !!(ad.available && ad.writable);
		var adEnabled = (typeof adCfg.enabled === 'boolean') ? adCfg.enabled : !!ad.enabled;
		var adHourRaw = (adCfg.run_hour != null) ? Number(adCfg.run_hour) : ((ad.run_hour != null) ? Number(ad.run_hour) : 2);
		var adHour = (isFinite(adHourRaw) && adHourRaw >= 0 && adHourRaw <= 23) ? Math.floor(adHourRaw) : 2;
		var adMaxNew = (adCfg.max_new != null && isFinite(Number(adCfg.max_new))) ? Number(adCfg.max_new) : 40;
		var adRetest = (adCfg.retest_max != null && isFinite(Number(adCfg.retest_max))) ? Number(adCfg.retest_max) : 10;
		var adRetry = (adCfg.retry_days != null && isFinite(Number(adCfg.retry_days))) ? Number(adCfg.retry_days) : 7;
		var adTls = (adCfg.tls_max != null && isFinite(Number(adCfg.tls_max))) ? Number(adCfg.tls_max) : 5;
		var adTimeout = (adCfg.probe_timeout != null && isFinite(Number(adCfg.probe_timeout))) ? Number(adCfg.probe_timeout) : 12;
		var adExclArr = Array.isArray(adCfg.exclude) ? adCfg.exclude : (Array.isArray(ad.exclude) ? ad.exclude : []);
		var adExclState = [], adExclSeen = {};
		adExclArr.forEach(function(x) {
			var clean = String(x || '').trim().toLowerCase();
			if (clean && !adExclSeen[clean]) { adExclSeen[clean] = true; adExclState.push(clean); }
		});
		var adExclSearch = '';
		var normalizeAdExclDomain = function(raw) {
			var s = String(raw == null ? '' : raw).trim().toLowerCase();
			if (!s) return '';
			s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
			s = s.replace(/^\/+/, '');
			s = s.split(/[\/?#]/)[0] || '';
			s = s.replace(/:\d+$/, '');
			s = s.replace(/\s+/g, '');
			s = s.replace(/^\*?\.+/, '').replace(/\.+$/, '');
			return s;
		};
		var isValidAdExclDomain = function(s) {
			if (!s || s.length > 128 || s.indexOf('.') < 0 || s.indexOf('..') >= 0) return false;
			if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(s)) return false;
			return s.charAt(s.length - 1) !== '-';
		};
		var adExclCountText = function() {
			return L('已排除 ' + adExclState.length + ' 条', adExclState.length + ' excluded');
		};
		var adExclTableHtml = function() {
			var q = String(adExclSearch || '').trim().toLowerCase();
			if (!adExclState.length) return '<div class="zora-ad-excl-empty">' + esc(L('暂无排除域名', 'No excluded domains yet')) + '</div>';
			var filtered = adExclState.filter(function(d) { return !q || d.indexOf(q) >= 0; });
			if (!filtered.length) return '<div class="zora-ad-excl-empty">' + esc(L('没有匹配的域名', 'No matching domains')) + '</div>';
			return filtered.map(function(d) {
				var rm = L('移除 ', 'Remove ') + d;
				return '<div class="zora-ad-excl-row" role="listitem">' +
					'<span class="mono zora-ad-excl-dom" title="' + esc(d) + '">' + esc(d) + '</span>' +
					'<button type="button" class="btn-ghost is-xs is-bare is-ico zora-act-ico is-danger-txt" data-ad-excl-remove="' + esc(d) + '" title="' + esc(rm) + '" aria-label="' + esc(rm) + '">' + AD_TRASH_SVG + '</button>' +
				'</div>';
			}).join('');
		};
		var adGroups = Array.isArray(ad.groups) ? ad.groups : [];
		var adSrcGrp = (adCfg.source_group && String(adCfg.source_group).trim()) || 'Final';
		var adTgtGrp = (adCfg.target_group && String(adCfg.target_group).trim()) || 'AutoDirect';
		var adGroupOptsHtml = function(groups, cur) {
			var list = Array.isArray(groups) ? groups : [], curStr = String(cur || '').trim(), seen = {}, opts = [];
			for (var gi = 0; gi < list.length; gi++) {
				var g = String(list[gi] || '').trim();
				if (!g || seen[g]) continue;
				seen[g] = true; opts.push(g);
			}
			if (curStr && !seen[curStr]) opts.unshift(curStr);
			return opts.map(function(g) { return '<option value="' + esc(g) + '"' + (g === curStr ? ' selected' : '') + '>' + esc(g) + '</option>'; }).join('');
		};
		var pickAdStatusFields = function(st) {
			var out = {};
			if (!st || typeof st !== 'object') return out;
			['engine', 'engine_label', 'adapter', 'writable', 'mounted', 'provider_name', 'provider_path', 'provider_format', 'mount_hint', 'reason', 'singbox_version', 'script_installed', 'jq_installed'].forEach(function(k) {
				if (st[k] !== undefined) out[k] = st[k];
			});
			return out;
		};
		var computeAdStatus = function(src) {
			var cur = (src && typeof src === 'object') ? src : {};
			var avail = cur.available !== undefined ? !!cur.available : !!(cur.writable || (cur.engine && cur.engine !== 'none') || adAvail);
			var writable = !!(avail && cur.writable);
			var baseCaps = (typeof self.getCaps === 'function') ? self.getCaps() : (self.caps || {});
			var baseDeps = (baseCaps.deps && typeof baseCaps.deps === 'object') ? baseCaps.deps : {};
			var baseDep = (baseDeps.autodirect && typeof baseDeps.autodirect === 'object') ? baseDeps.autodirect : {};
			var mergedDep = Object.assign({}, baseDep, {
				status: writable ? 'running' : (avail ? 'readonly' : (baseDep.status || 'missing')),
				writable: writable,
				mounted: typeof cur.mounted === 'boolean' ? cur.mounted : baseDep.mounted,
				adapter: cur.adapter != null ? cur.adapter : (baseDep.adapter || ''),
				provider_name: cur.provider_name != null ? cur.provider_name : (baseDep.provider_name || ''),
				provider_path: cur.provider_path != null ? cur.provider_path : (baseDep.provider_path || ''),
				mount_hint: cur.mount_hint != null ? cur.mount_hint : (baseDep.mount_hint || ''),
				reason: cur.reason != null ? cur.reason : (baseDep.reason || baseCaps.autodirect_reason || ''),
				singbox_version: cur.singbox_version != null ? cur.singbox_version : (baseDep.singbox_version || ''),
				proxy_engine: cur.engine || baseDep.proxy_engine || baseCaps.proxy_engine || '',
				engine_label: cur.engine_label || baseDep.engine_label || baseCaps.proxy_label || ''
			});
			mergedDep.engine = mergedDep.engine_label || mergedDep.proxy_engine || baseDep.engine || '';
			var engLabel = (zwidgets && typeof zwidgets.normalizeProxyEngineLabel === 'function')
				? zwidgets.normalizeProxyEngineLabel(mergedDep.engine_label || mergedDep.engine, mergedDep.proxy_engine)
				: (mergedDep.engine_label || mergedDep.proxy_engine || 'Proxy');
			var effCaps = Object.assign({}, baseCaps, {
				autodirect: writable,
				proxy_active: avail || !!baseCaps.proxy_active,
				proxy_engine: mergedDep.proxy_engine || (avail ? '' : 'none'),
				proxy_label: mergedDep.engine_label || baseCaps.proxy_label || '',
				autodirect_reason: mergedDep.reason || '',
				deps: Object.assign({}, baseDeps, { autodirect: mergedDep })
			});
			var depSt = (zwidgets && typeof zwidgets.getDepStatus === 'function')
				? zwidgets.getDepStatus('autodirect', effCaps)
				: { status: writable ? 'running' : (avail ? 'readonly' : 'missing'), info: mergedDep };
			var modeCls = writable ? 'is-ok' : (avail ? 'is-warn' : '');
			var modeTxt = !avail
				? L('未安装', 'Not Installed')
				: ((zwidgets && typeof zwidgets.resolveAutoDirectModeText === 'function')
					? zwidgets.resolveAutoDirectModeText(mergedDep, engLabel)
					: (writable ? zi18n.t('dep.autodirect.mode_writable', { engine: engLabel }) : zi18n.t('dep.autodirect.mode_readonly', { engine: engLabel })));
			var depHtml = (!writable && depSt.status !== 'running' && zwidgets && typeof zwidgets.renderDepGuideHtml === 'function')
				? zwidgets.renderDepGuideHtml('autodirect', effCaps)
				: '';
			var adapter = String(mergedDep.adapter || ''), adapterTxt = '';
			if (adapter === 'mihomo_rule_provider' || adapter === 'singbox_rule_set') {
				var adapterLabel = adapter === 'mihomo_rule_provider' ? 'mihomo rule-provider' : 'sing-box rule_set';
				var provName = String(mergedDep.provider_name || '').trim(), provPath = String(mergedDep.provider_path || '').trim();
				var adapterBits = [adapterLabel];
				if (provName) adapterBits.push(provName);
				if (provPath) adapterBits.push(provPath);
				adapterTxt = L('规则适配器', 'Adapter') + ': ' + adapterBits.join(' · ');
			}
			return { avail: avail, writable: writable, engLabel: engLabel, mergedDep: mergedDep, effCaps: effCaps, modeCls: modeCls, modeTxt: modeTxt, depHtml: depHtml, adapterTxt: adapterTxt };
		};
		var adStatusInit = computeAdStatus(ad);
		var adHourOpts = '';
		for (var ah = 0; ah < 24; ah++) {
			var ahLabel = (ah < 10 ? '0' : '') + ah + ':00';
			adHourOpts += '<option value="' + ah + '"' + (ah === adHour ? ' selected' : '') + '>' + ahLabel + '</option>';
		}
		var adLastRun = (ad && ad.last_run && typeof ad.last_run === 'object') ? ad.last_run : {};
		var buildAdFailInner = function(lr) {
			if (!lr || lr.status !== 'failed') return '';
			var consec = Number(lr.consecutive_failures || 0), errTxt = String(lr.error || '');
			var head = L('检测失败', 'Check failed') + (consec > 1 ? L('（连续 ' + consec + ' 次）', ' (' + consec + ' runs in a row)') : '');
			return '<span class="z-banner-dot" aria-hidden="true"></span><div class="z-banner-body"><strong class="z-banner-title">' + esc(head) + '</strong>' + (errTxt ? '<span class="mono" style="font-size:var(--fs-xs);color:var(--ink-primary);white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;">' + esc(errTxt) + '</span>' : '') + '</div>';
		};
		var adFailing = adLastRun.status === 'failed';
		var adFailHtml = '<div class="z-banner is-danger is-compact" id="zora-ad-set-fail" role="alert"' + (adFailing ? '' : ' hidden') + '>' + (adFailing ? buildAdFailInner(adLastRun) : '') + '</div>';
		var adHasLastRun = !!(adLastRun.updated || adLastRun.members_count != null || adLastRun.rejected_count != null);
		var adLastRunHtml = adHasLastRun
			? ('<div class="zora-muted-note mono zora-ad-set-summary" id="zora-ad-set-summary">' +
				esc(L('上次检查', 'Checked')) + ': ' + (adLastRun.updated ? esc(fmtTime(adLastRun.updated)) : esc(L('暂无记录', 'Never'))) +
				' · ' + esc(L('已直连 ' + (Number(adLastRun.members_count) || 0) + ' 条', (Number(adLastRun.members_count) || 0) + ' direct')) +
				' · ' + esc(L('已排除 ' + (Number(adLastRun.rejected_count) || 0) + ' 条', (Number(adLastRun.rejected_count) || 0) + ' rejected')) + '</div>')
			: '<div class="zora-muted-note mono zora-ad-set-summary" id="zora-ad-set-summary" hidden></div>';
		var adDepHtml = '<div id="zora-ad-set-dep-wrap"' + (adStatusInit.depHtml ? '' : ' hidden') + '>' + adStatusInit.depHtml + '</div>';
		var adAdapterHtml = '<div class="zora-muted-note mono zora-ad-set-summary" id="zora-ad-set-adapter"' + (adStatusInit.adapterTxt ? '' : ' hidden') + '>' + esc(adStatusInit.adapterTxt) + '</div>';
		var adDisAttr = adAvail ? '' : ' disabled';

		card.innerHTML =
			'<div class="card-head">' +
				'<div style="min-width:0;flex:1;">' +
					'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
						'<h2 class="card-title">' + esc(L('自动直连', 'Auto-Direct')) + '</h2>' +
						renderStatusPill(adStatusInit.modeCls || 'is-muted', adStatusInit.modeTxt, ' id="zora-ad-set-badge"') +
					'</div>' +
					'<p class="zora-card-desc">' + esc(L('自动检测掉入兜底代理的域名，可直连的切到直连', 'Patrols fallback-proxied domains and routes reachable ones direct')) + '</p>' +
				'</div>' +
				'<div class="zora-btn-row">' +
					'<button type="button" class="zora-switch" id="zora-ad-set-en" role="switch" aria-checked="' + String(adEnabled) + '"' + adDisAttr + '></button>' +
					'<button type="button" class="btn-ghost is-sm" id="zora-ad-set-close">' + esc(L('收起', 'Close')) + '</button>' +
				'</div>' +
			'</div>' +
			'<div class="zora-set-stack">' +
				adDepHtml + adAdapterHtml + adFailHtml +
				'<div class="zora-form-grid-2 zora-ad-set-grid">' +
					'<label class="zora-field"><span>' + esc(L('来源分组 (兜底代理)', 'Source Group (Fallback Proxy)')) + '</span><select class="zora-select" id="zora-ad-set-src"' + adDisAttr + '>' + adGroupOptsHtml(adGroups, adSrcGrp) + '</select></label>' +
					'<label class="zora-field"><span>' + esc(L('目标分组 (自动直连)', 'Target Group (Auto-Direct)')) + '</span><select class="zora-select" id="zora-ad-set-tgt"' + adDisAttr + '>' + adGroupOptsHtml(adGroups, adTgtGrp) + '</select></label>' +
					'<label class="zora-field"><span>' + esc(L('每日检查时间', 'Daily Check Hour')) + '</span><select class="zora-select tabular" id="zora-ad-set-hour"' + adDisAttr + '>' + adHourOpts + '</select></label>' +
					'<div class="zora-field"><label for="zora-ad-set-maxnew">' + esc(L('单次新探上限 (1–200)', 'Max New Probes (1–200)')) + '</label>' + zui.buildStepperHtml({ id: 'zora-ad-set-maxnew', min: 1, max: 200, step: 1, value: adMaxNew }) + '</div>' +
					'<div class="zora-field"><label for="zora-ad-set-retest">' + esc(L('疑似复测上限 (0–100)', 'Max Retests (0–100)')) + '</label>' + zui.buildStepperHtml({ id: 'zora-ad-set-retest', min: 0, max: 100, step: 1, value: adRetest }) + '</div>' +
					'<div class="zora-field"><label for="zora-ad-set-retry">' + esc(L('失败冷却 (天, 1–90)', 'Failure Cooldown (1–90d)')) + '</label>' + zui.buildStepperHtml({ id: 'zora-ad-set-retry', min: 1, max: 90, step: 1, value: adRetry }) + '</div>' +
					'<div class="zora-field"><label for="zora-ad-set-tls">' + esc(L('TLS 耗时阈值 (秒, 0.5–30)', 'TLS Threshold (0.5–30s)')) + '</label>' + zui.buildStepperHtml({ id: 'zora-ad-set-tls', min: 0.5, max: 30, step: 0.5, value: adTls }) + '</div>' +
					'<div class="zora-field"><label for="zora-ad-set-timeout">' + esc(L('单次超时 (秒, 3–60)', 'Probe Timeout (3–60s)')) + '</label>' + zui.buildStepperHtml({ id: 'zora-ad-set-timeout', min: 3, max: 60, step: 1, value: adTimeout }) + '</div>' +
				'</div>' +
				'<div class="zora-ad-excl" id="zora-ad-excl-wrap">' +
					'<div class="zora-ad-excl-head">' +
						'<div class="zora-ad-excl-title"><span class="zora-field-label">' + esc(L('排除域名', 'Excluded Domains')) + '</span><span class="badge-pill is-xs" id="zora-ad-excl-count">' + esc(adExclCountText()) + '</span></div>' +
						'<input type="search" class="zora-input zora-ad-excl-search" id="zora-ad-excl-search" placeholder="' + esc(L('搜索排除域名…', 'Search excluded domains…')) + '" aria-label="' + esc(L('搜索排除域名…', 'Search excluded domains…')) + '">' +
					'</div>' +
					'<div class="zora-ad-excl-add">' +
						'<input type="text" class="zora-input mono" id="zora-ad-excl-input" placeholder="example.com" aria-label="' + esc(L('要排除的域名', 'Domain to exclude')) + '"' + adDisAttr + '>' +
						'<button type="button" class="btn-tactile is-primary" id="zora-ad-excl-add-btn"' + adDisAttr + '>' + esc(L('添加', 'Add')) + '</button>' +
					'</div>' +
					'<div class="zora-ad-excl-list" id="zora-ad-excl-list" role="list">' + adExclTableHtml() + '</div>' +
					'<span class="zora-field-hint">' + esc(L('这些域名及其子域永远跳过自动直连探测', 'These domains and subdomains always skip auto-direct probing')) + '</span>' +
				'</div>' +
				'<div class="zora-btn-row">' +
					'<button type="button" class="btn-tactile is-primary" id="zora-ad-set-save"' + adDisAttr + '>' + esc(L('保存配置', 'Save Config')) + '</button>' +
					'<button type="button" class="btn-ghost" id="zora-ad-set-dry"' + (adWritable ? '' : ' disabled') + ' title="' + esc(L('仅预览检测结果，不修改规则', 'Preview results only; no rule changes')) + '">' + esc(L('模拟检测', 'Preview')) + '</button>' +
					'<button type="button" class="btn-ghost" id="zora-ad-set-run"' + (adWritable ? '' : ' disabled') + '>' + esc(L('立即检查', 'Run Check')) + '</button>' +
					'<button type="button" class="btn-ghost" id="zora-ad-set-status" title="' + esc(L('重新检测代理内核与规则适配器挂载状态', 'Re-check proxy engine and rule adapter mount status')) + '">' + esc(L('刷新状态', 'Check Status')) + '</button>' +
				'</div>' +
				adLastRunHtml +
			'</div>';

		zui.bindSteppers(card);
		if (zwidgets && typeof zwidgets.bindDepGuideActions === 'function') zwidgets.bindDepGuideActions(card);
		if (!adAvail) {
			card.querySelectorAll('.zora-ad-set-grid input, .zora-ad-set-grid select, .zora-ad-set-grid button').forEach(function(el) { el.disabled = true; });
		}
		var adExclListEl = gEl('zora-ad-excl-list'), adExclCountEl = gEl('zora-ad-excl-count'), adExclSearchEl = gEl('zora-ad-excl-search'), adExclInputEl = gEl('zora-ad-excl-input'), adExclAddBtn = gEl('zora-ad-excl-add-btn');
		var renderAdExclTable = function() {
			if (adExclListEl) adExclListEl.innerHTML = adExclTableHtml();
			if (adExclCountEl) adExclCountEl.textContent = adExclCountText();
		};
		var markAdExclDirty = function() {
			var sb = gEl('zora-ad-set-save');
			if (sb) { sb.classList.add('is-dirty'); self.updateDirtyBar(); }
		};
		var addAdExclDomain = function(raw) {
			var clean = normalizeAdExclDomain(raw);
			if (!clean) { toast(L('请输入要排除的域名', 'Enter a domain to exclude'), 'warn'); return false; }
			if (!isValidAdExclDomain(clean)) { toast(L('域名格式无效（需包含点号，仅允许字母、数字、连字符）', 'Invalid domain (must contain a dot; letters, digits, hyphens only)'), 'warn'); return false; }
			if (adExclState.indexOf(clean) >= 0) { toast(L('该域名已在排除列表中: ' + clean, 'Domain already excluded: ' + clean), 'warn'); return false; }
			adExclState.push(clean);
			markAdExclDirty(); renderAdExclTable();
			if (adExclInputEl) { adExclInputEl.value = ''; try { adExclInputEl.focus(); } catch (err) {} }
			toast(L('已添加排除域名: ' + clean, 'Excluded domain added: ' + clean), 'ok');
			return true;
		};
		if (adExclAddBtn) adExclAddBtn.addEventListener('click', function() { addAdExclDomain(adExclInputEl ? adExclInputEl.value : ''); });
		if (adExclInputEl) adExclInputEl.addEventListener('keydown', function(ev) { if (ev.key === 'Enter') { ev.preventDefault(); addAdExclDomain(adExclInputEl.value); } });
		if (adExclSearchEl) adExclSearchEl.addEventListener('input', function() { adExclSearch = String(adExclSearchEl.value || '').trim().toLowerCase(); renderAdExclTable(); });
		if (adExclListEl) adExclListEl.addEventListener('click', function(ev) {
			var btn = ev.target && ev.target.closest ? ev.target.closest('[data-ad-excl-remove]') : null;
			if (!btn) return;
			var domName = btn.getAttribute('data-ad-excl-remove') || '', idx = adExclState.indexOf(domName);
			if (idx < 0) return;
			adExclState.splice(idx, 1); markAdExclDirty(); renderAdExclTable();
			toast(L('已移除排除域名: ' + domName, 'Excluded domain removed: ' + domName), 'ok');
		});
		var adSw = gEl('zora-ad-set-en');
		var syncAutoDirectUi = function(nextAd) {
			if (!nextAd || typeof nextAd !== 'object') return;
			self._adConfigData = nextAd;
			if (self.ov && self.ov.zwidgets && self.ov.zwidgets.data) self.ov.zwidgets.data.autodirect = nextAd;
			var c = (nextAd.config && typeof nextAd.config === 'object') ? nextAd.config : nextAd;
			var enVal = (typeof c.enabled === 'boolean') ? c.enabled : !!nextAd.enabled;
			if (adSw) adSw.setAttribute('aria-checked', String(enVal));
			var setVal = function(id, v) { var el = gEl(id); if (el && v != null) el.value = String(v); };
			var nextGroups = Array.isArray(nextAd.groups) ? nextAd.groups : adGroups;
			if (Array.isArray(nextAd.groups)) adGroups = nextAd.groups;
			var srcEl = gEl('zora-ad-set-src'), tgtEl = gEl('zora-ad-set-tgt');
			var nextSrc = (c.source_group != null && String(c.source_group).trim()) ? String(c.source_group).trim() : (srcEl && srcEl.value ? srcEl.value : adSrcGrp);
			var nextTgt = (c.target_group != null && String(c.target_group).trim()) ? String(c.target_group).trim() : (tgtEl && tgtEl.value ? tgtEl.value : adTgtGrp);
			if (srcEl) { srcEl.innerHTML = adGroupOptsHtml(nextGroups, nextSrc); srcEl.value = nextSrc; }
			if (tgtEl) { tgtEl.innerHTML = adGroupOptsHtml(nextGroups, nextTgt); tgtEl.value = nextTgt; }
			if (c.run_hour != null) setVal('zora-ad-set-hour', Math.floor(Number(c.run_hour)));
			else if (nextAd.run_hour != null) setVal('zora-ad-set-hour', Math.floor(Number(nextAd.run_hour)));
			if (c.max_new != null) setVal('zora-ad-set-maxnew', c.max_new);
			if (c.retest_max != null) setVal('zora-ad-set-retest', c.retest_max);
			if (c.retry_days != null) setVal('zora-ad-set-retry', c.retry_days);
			if (c.tls_max != null) setVal('zora-ad-set-tls', c.tls_max);
			if (c.probe_timeout != null) setVal('zora-ad-set-timeout', c.probe_timeout);
			var exList = Array.isArray(c.exclude) ? c.exclude : (Array.isArray(nextAd.exclude) ? nextAd.exclude : null);
			if (exList) {
				adExclState.length = 0; var exSeen = {};
				exList.forEach(function(x) { var clean = String(x || '').trim().toLowerCase(); if (clean && !exSeen[clean]) { exSeen[clean] = true; adExclState.push(clean); } });
				renderAdExclTable();
			}
			var lr = (nextAd.last_run && typeof nextAd.last_run === 'object') ? nextAd.last_run : {};
			var failEl = gEl('zora-ad-set-fail');
			if (failEl) { if (lr.status === 'failed') { failEl.hidden = false; failEl.innerHTML = buildAdFailInner(lr); } else { failEl.hidden = true; failEl.innerHTML = ''; } }
			var sumEl = gEl('zora-ad-set-summary');
			if (sumEl && (lr.updated || lr.members_count != null || lr.rejected_count != null)) {
				sumEl.hidden = false;
				sumEl.textContent = L('上次检查', 'Checked') + ': ' + (lr.updated ? fmtTime(lr.updated) : L('暂无记录', 'Never')) +
					' · ' + L('已直连 ' + (Number(lr.members_count) || 0) + ' 条', (Number(lr.members_count) || 0) + ' direct') +
					' · ' + L('已排除 ' + (Number(lr.rejected_count) || 0) + ' 条', (Number(lr.rejected_count) || 0) + ' rejected');
			}
		};
		var applyAutoDirectStatusUi = function(st) {
			if (!st || typeof st !== 'object') return null;
			var fields = pickAdStatusFields(st);
			var baseAd = (self._adConfigData && typeof self._adConfigData === 'object') ? self._adConfigData : ad;
			var merged = Object.assign({}, baseAd, fields);
			if (st.available !== undefined) merged.available = !!st.available;
			else merged.available = !!(fields.writable || (fields.engine && fields.engine !== 'none') || baseAd.available);
			self._adConfigData = merged;
			if (self.ov && self.ov.zwidgets && self.ov.zwidgets.data) self.ov.zwidgets.data.autodirect = Object.assign({}, self.ov.zwidgets.data.autodirect || {}, merged);
			var info = computeAdStatus(merged);
			adAvail = info.avail; adWritable = info.writable;
			var badgeEl = gEl('zora-ad-set-badge');
			if (badgeEl) {
				var adTone = info.modeCls || 'is-muted';
				badgeEl.className = 'z-status ' + adTone;
				badgeEl.innerHTML = '<span class="z-status-dot" aria-hidden="true"></span><span>' + esc(info.modeTxt) + '</span>';
			}
			var depWrap = gEl('zora-ad-set-dep-wrap');
			if (depWrap) { depWrap.innerHTML = info.depHtml; depWrap.hidden = !info.depHtml; if (info.depHtml && zwidgets && typeof zwidgets.bindDepGuideActions === 'function') zwidgets.bindDepGuideActions(depWrap); }
			var adapterEl = gEl('zora-ad-set-adapter');
			if (adapterEl) { adapterEl.textContent = info.adapterTxt; adapterEl.hidden = !info.adapterTxt; }
			if (adSw) adSw.disabled = !info.avail;
			var saveEl = gEl('zora-ad-set-save'); if (saveEl) saveEl.disabled = !info.avail;
			var dryEl = gEl('zora-ad-set-dry'); if (dryEl) dryEl.disabled = !info.writable;
			var runEl = gEl('zora-ad-set-run'); if (runEl) runEl.disabled = !info.writable;
			if (self.ov && self.ov.zwidgets && typeof self.ov.zwidgets.updateAutoDirect === 'function') self.ov.zwidgets.updateAutoDirect();
			return info;
		};
		if (adSw) {
			var adSwBusy = false;
			adSw.addEventListener('click', function() {
				if (adSwBusy || !adAvail || adSw.disabled) return;
				var prev = adSw.getAttribute('aria-checked') === 'true', next = !prev;
				adSwBusy = true; adSw.setAttribute('aria-checked', String(next));
				zrpc.callAutoDirectAct('set_enabled', next ? '1' : '0').then(function() {
					if (self._adConfigData) { self._adConfigData.enabled = next; if (self._adConfigData.config) self._adConfigData.config.enabled = next; }
					if (self.ov && self.ov.zwidgets && self.ov.zwidgets.data && self.ov.zwidgets.data.autodirect) self.ov.zwidgets.data.autodirect.enabled = next;
					toast(next ? L('已开启每日自动直连检查', 'Auto-Direct daily check enabled') : L('已关闭每日自动直连检查', 'Auto-Direct daily check disabled'), 'ok');
				}).catch(function(e) { adSw.setAttribute('aria-checked', String(prev)); toast(e.message || L('切换失败', 'Toggle failed'), 'danger'); }).finally(function() { adSwBusy = false; });
			});
		}
		var adSaveBtn = gEl('zora-ad-set-save');
		if (adSaveBtn) {
			adSaveBtn.addEventListener('click', function() {
				if (!adAvail || adSaveBtn.disabled) return;
				var adSpecs = [
					{ id: 'zora-ad-set-hour', key: 'run_hour', min: 0, max: 23, intOnly: true, label: L('每日检查时间', 'Daily Check Hour') },
					{ id: 'zora-ad-set-maxnew', key: 'max_new', min: 1, max: 200, intOnly: true, label: L('单次新探上限', 'Max New Probes') },
					{ id: 'zora-ad-set-retest', key: 'retest_max', min: 0, max: 100, intOnly: true, label: L('疑似复测上限', 'Max Retests') },
					{ id: 'zora-ad-set-retry', key: 'retry_days', min: 1, max: 90, intOnly: true, label: L('失败冷却 (天)', 'Failure Cooldown') },
					{ id: 'zora-ad-set-tls', key: 'tls_max', min: 0.5, max: 30, intOnly: false, label: L('TLS 耗时阈值', 'TLS Threshold') },
					{ id: 'zora-ad-set-timeout', key: 'probe_timeout', min: 3, max: 60, intOnly: true, label: L('单次超时 (秒)', 'Probe Timeout') }
				];
				var srcEl = gEl('zora-ad-set-src'), tgtEl = gEl('zora-ad-set-tgt');
				var srcGrp = srcEl ? String(srcEl.value || '').trim() : adSrcGrp, tgtGrp = tgtEl ? String(tgtEl.value || '').trim() : adTgtGrp;
				if (!srcGrp || srcGrp.length > 64 || /\s/.test(srcGrp)) { toast(L('来源分组名称无效', 'Invalid source group'), 'warn'); if (srcEl) try { srcEl.focus(); } catch (err) {} return; }
				if (!tgtGrp || tgtGrp.length > 64 || /\s/.test(tgtGrp)) { toast(L('目标分组名称无效', 'Invalid target group'), 'warn'); if (tgtEl) try { tgtEl.focus(); } catch (err) {} return; }
				var payload = { enabled: adSw ? (adSw.getAttribute('aria-checked') === 'true') : adEnabled, source_group: srcGrp, target_group: tgtGrp };
				for (var ai = 0; ai < adSpecs.length; ai++) {
					var sp = adSpecs[ai], el = gEl(sp.id), raw = el ? String(el.value || '').trim() : '', num = raw !== '' ? Number(raw) : NaN;
					if (!isFinite(num) || num < sp.min || num > sp.max) { toast(L(sp.label + ' 需在 ' + sp.min + '–' + sp.max + ' 范围内', sp.label + ' must be between ' + sp.min + ' and ' + sp.max), 'warn'); if (el) try { el.focus(); } catch (err) {} return; }
					payload[sp.key] = sp.intOnly ? Math.round(num) : (Math.round(num * 10) / 10);
				}
				payload.exclude = adExclState.slice();
				adSaveBtn.disabled = true;
				zrpc.callAutoDirectAct('set_config', JSON.stringify(payload)).then(function() {
					adSaveBtn.classList.remove('is-dirty'); if (typeof self.updateDirtyBar === 'function') self.updateDirtyBar();
					toast(L('自动直连配置已保存', 'Auto-Direct settings saved'), 'ok');
					return Promise.all([zrpc.callAutoDirectView().catch(function() { return null; }), zrpc.callAutoDirectStatus().catch(function() { return null; })]);
				}).then(function(pair) {
					var nextAd = pair && pair[0], nextSt = pair && pair[1];
					if (nextAd && nextAd.success !== false) {
						if (nextSt && nextSt.success !== false) nextAd = Object.assign({}, nextAd, pickAdStatusFields(nextSt));
						syncAutoDirectUi(nextAd); applyAutoDirectStatusUi(nextAd);
					} else if (self._adConfigData) {
						self._adConfigData.enabled = payload.enabled; self._adConfigData.run_hour = payload.run_hour; self._adConfigData.config = payload;
						if (nextSt && nextSt.success !== false) Object.assign(self._adConfigData, pickAdStatusFields(nextSt));
						syncAutoDirectUi(self._adConfigData); applyAutoDirectStatusUi(self._adConfigData);
					} else if (nextSt && nextSt.success !== false) {
						applyAutoDirectStatusUi(nextSt);
					}
				}).catch(function(e) { toast(e.message || L('保存自动直连配置失败', 'Failed to save Auto-Direct settings'), 'danger'); }).finally(function() { adSaveBtn.disabled = !adAvail; });
			});
		}
		var adDryBtn = gEl('zora-ad-set-dry');
		if (adDryBtn) adDryBtn.addEventListener('click', function() { adDryBtn.disabled = true; zrpc.callAutoDirectAct('dry_run', '').then(function() { toast(L('已开始模拟检测，可在首页「自动直连」卡片查看结果', 'Preview started; check results in the Auto-Direct card on Overview'), 'ok'); }).catch(function(e) { toast(e.message || L('模拟检测失败', 'Preview failed'), 'danger'); }).finally(function() { adDryBtn.disabled = false; }); });
		var adRunBtn = gEl('zora-ad-set-run');
		if (adRunBtn) adRunBtn.addEventListener('click', function() { adRunBtn.disabled = true; zrpc.callAutoDirectAct('run', '').then(function() { toast(L('已开始自动直连检查（后台运行）', 'Auto-Direct check started in background'), 'ok'); }).catch(function(e) { toast(e.message || L('启动检查失败', 'Failed to start check'), 'danger'); }).finally(function() { adRunBtn.disabled = !adWritable; }); });
		var adStatusBtn = gEl('zora-ad-set-status');
		if (adStatusBtn) adStatusBtn.addEventListener('click', function() { adStatusBtn.disabled = true; zrpc.callAutoDirectStatus().then(function(st) { var info = applyAutoDirectStatusUi(st); toast(info ? info.modeTxt : L('已刷新规则适配器状态', 'Adapter status refreshed'), info && info.writable ? 'ok' : 'info'); }).catch(function(e) { toast(e.message || L('刷新状态失败', 'Failed to refresh status'), 'danger'); }).finally(function() { adStatusBtn.disabled = false; }); });
	},

	stopModulesViewer: function() {
		this._cancelPendingDrawer();
		if (this._modFocusTimer) { clearTimeout(this._modFocusTimer); this._modFocusTimer = null; }
		this._closeAutoDirectConfig();
		this._closeApConfig();
		this._closeConfigDrawer();
		this.closeModuleVersions();
		this._syncModOverlayKey();
	}
});
