'use strict';
'require baseclass';
'require zora.dom as dom';
'require zora.i18n as zi18n';
'require zora.rpc as zrpc';
'require zora.ui_controls as zui';
'require zora.widgets as zwidgets';
'require zora.settings.shared as S';

var esc = S.esc, pad2 = S.pad2, asArr = S.asArr, safeCall = S.safeCall, fmtTime = S.fmtTime, toast = S.toast, CLOSE_SVG = S.CLOSE_SVG, L = S.L, fmtNum = S.fmtNum, fmtRemaining = S.fmtRemaining, gEl = S.gEl, gVal = S.gVal, gTrim = S.gTrim, onClick = S.onClick, emptyBox = S.emptyBox, actBtn = S.actBtn, switchBtn = S.switchBtn, checkPill = S.checkPill, numField = S.numField, toggleRow = S.toggleRow, secCard = S.secCard, runBtn = S.runBtn, bindSwitch = S.bindSwitch, zConfirm = S.zConfirm, formatGeoHtml = S.formatGeoHtml;

var APP_CAT_LABELS = {
	game: ['游戏', 'Games'], social: ['社交', 'Social'], video: ['影音', 'Video'],
	music: ['音乐', 'Music'], live: ['直播', 'Live'], shop: ['购物', 'Shopping'],
	shopping: ['购物', 'Shopping'], ai: ['AI', 'AI'], dev: ['开发', 'Dev'],
	cloud: ['云服务', 'Cloud'], work: ['办公', 'Work'], news: ['资讯', 'News'],
	finance: ['金融', 'Finance'], download: ['下载', 'Downloads'], tool: ['工具', 'Tools'],
	system: ['系统', 'System'], proxy: ['代理', 'Proxy'], media: ['媒体', 'Media']
};
var PRESET_GROUP_DEFS = [
	{ key: 'game',     id: 'preset:game',     zh: '游戏',   en: 'Games' },
	{ key: 'video',    id: 'preset:video',    zh: '影音',   en: 'Video' },
	{ key: 'social',   id: 'preset:social',   zh: '社交',   en: 'Social' },
	{ key: 'music',    id: 'preset:music',    zh: '音乐',   en: 'Music' },
	{ key: 'shopping', id: 'preset:shopping', zh: '购物',   en: 'Shopping' },
	{ key: 'work',     id: 'preset:work',     zh: '办公',   en: 'Work' },
	{ key: 'ai',       id: 'preset:ai',       zh: 'AI',     en: 'AI' },
	{ key: 'cloud',    id: 'preset:cloud',    zh: '云服务', en: 'Cloud' },
	{ key: 'dev',      id: 'preset:dev',      zh: '开发',   en: 'Dev' }
];
var PRESET_DEF_BY_KEY = (function() {
	var m = Object.create(null);
	PRESET_GROUP_DEFS.forEach(function(d) { m[d.key] = d; });
	m.shop = m.shopping;
	return m;
})();
var COMBO_SEARCH_SVG = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>';
var COMBO_CHEVRON_SVG = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>';
var COMBO_CHECK_SVG = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>';
var CHIP_LAYERS_SVG = '<svg class="z-chip-ico" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 12 12 17 22 12"/><polyline points="2 17 12 22 22 17"/></svg>';
var COMBO_PLUS_SVG = '<svg class="z-chip-ico" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M8 3.5v9M3.5 8h9"/></svg>';

function fmtAppCat(cat) {
	var k = String(cat || '').trim().toLowerCase();
	var pair = APP_CAT_LABELS[k];
	return pair ? L(pair[0], pair[1]) : (k ? (k.charAt(0).toUpperCase() + k.slice(1)) : '');
}
function resolvePresetGroups(rawPresets, catalog, apps) {
	if (Array.isArray(rawPresets) && rawPresets.length) {
		return rawPresets.map(function(pg) {
			var rawId = String((pg && pg.id) || '').trim();
			var key = String((pg && (pg.key || pg.category || pg.class)) || rawId.replace(/^preset:/, '')).trim().toLowerCase();
			var def = PRESET_DEF_BY_KEY[key] || null;
			var id = rawId || ('preset:' + (def ? def.key : key));
			var zh = (pg && (pg.name_zh || pg.zh)) || (def ? def.zh : (pg && pg.name) || key);
			var en = (pg && (pg.name_en || pg.en)) || (def ? def.en : (pg && pg.name) || key);
			return {
				id: id,
				key: def ? def.key : key,
				zh: String(zh || ''),
				en: String(en || ''),
				name: L(zh, en),
				apps: asArr(pg && pg.apps).map(function(a) { return String(a || '').trim(); }).filter(Boolean)
			};
		}).filter(function(pg) { return !!pg.id; });
	}
	var buckets = Object.create(null);
	var seenByKey = Object.create(null);
	PRESET_GROUP_DEFS.forEach(function(d) { buckets[d.key] = []; seenByKey[d.key] = Object.create(null); });
	var pushApp = function(name, cls) {
		var nm = String(name || '').trim();
		if (!nm) return;
		var def = PRESET_DEF_BY_KEY[String(cls || '').trim().toLowerCase()];
		if (!def) return;
		var lk = nm.toLowerCase();
		if (seenByKey[def.key][lk]) return;
		seenByKey[def.key][lk] = true;
		buckets[def.key].push(nm);
	};
	asArr(catalog).forEach(function(it) { if (it && typeof it === 'object') pushApp(it.name, it.class); });
	asArr(apps).forEach(function(it) { if (it && typeof it === 'object') pushApp(it.name, it.class); });
	var nonEmpty = PRESET_GROUP_DEFS.filter(function(d) { return buckets[d.key].length > 0; });
	var src = nonEmpty.length ? nonEmpty : PRESET_GROUP_DEFS;
	return src.map(function(d) {
		return { id: d.id, key: d.key, zh: d.zh, en: d.en, name: L(d.zh, d.en), apps: buckets[d.key] };
	});
}
function buildAppCatalogItems(catalog, apps) {
	var seen = Object.create(null), out = [];
	var addItem = function(name, cls) {
		var nm = String(name || '').trim();
		if (!nm) return;
		var k = nm.toLowerCase();
		if (seen[k]) return;
		seen[k] = true;
		out.push({ name: nm, cls: String(cls || '').trim().toLowerCase() });
	};
	asArr(apps).slice().sort(function(x, y) {
		return ((y.curated ? 2 : (y.custom ? 1 : 0)) - (x.curated ? 2 : (x.custom ? 1 : 0))) || ((Number(y.bytes) || 0) - (Number(x.bytes) || 0));
	}).forEach(function(a) { if (a && (a.name || a.app)) addItem(a.name || a.app, a.class); });
	asArr(catalog).forEach(function(it) {
		if (typeof it === 'string') addItem(it, '');
		else if (it && it.name) addItem(it.name, it.class);
	});
	return out;
}

return baseclass.extend({
	/* ======================================================================
	   SECTION 2: GUARD (AUTO-BAN, TRUSTED PROXIES, IP BLACKLIST, DOMAINS, SCHED)
	   ====================================================================== */
	renderGuard: function(silent) {
		var self = this;
		this.guardIpCat = this.guardIpCat || '';
		this.guardDomQuery = this.guardDomQuery || '';
		if (!silent) this.bodyEl.innerHTML = zui.skeletonSettingsGridHtml();
		Promise.all([
			safeCall(zrpc.callAutoGet()), safeCall(zrpc.callProxyList()), safeCall(zrpc.callIpList('500', this.guardIpCat)),
			safeCall(zrpc.callDomainList(this.guardDomQuery || '')), safeCall(zrpc.callSchedList()), safeCall(zrpc.callList('0')),
			safeCall(zrpc.callKnownList()), safeCall(zrpc.callAdguardStatus ? zrpc.callAdguardStatus() : Promise.resolve({})),
			safeCall(zrpc.callAppQuotaList ? zrpc.callAppQuotaList() : Promise.resolve({})),
			safeCall(zrpc.callGroupList ? zrpc.callGroupList() : Promise.resolve({})),
			safeCall(zrpc.callPolicyList ? zrpc.callPolicyList() : Promise.resolve({})),
			safeCall(zrpc.callAppList ? zrpc.callAppList() : Promise.resolve({}))
		]).then(function(res) {
			if (self.section !== 'guard') return;
			self.guardData = {
				auto: res[0] || {}, proxies: (res[1] && res[1].proxies) || [], ipsRes: res[2] || {},
				domainsRes: res[3] || {}, scheds: (res[4] && res[4].rules) || [], devices: (res[5] && res[5].devices) || [],
				knownRes: res[6] || {}, adguard: res[7] || {},
				quotasRes: res[8] || {}, groups: (res[9] && res[9].groups) || [],
				policies: (res[10] && res[10].policies) || [],
				apps: (res[11] && Array.isArray(res[11].apps)) ? res[11].apps : [],
				appGroups: (res[8] && Array.isArray(res[8].app_groups)) ? res[8].app_groups : []
			};
			self.cache.devices = self.guardData.devices;
			self.paintPreservingScroll(silent, function() { self.paintGuard(); });
		});
	},

	paintGuard: function() {
		var self = this, g = this.guardData || {}, a = g.auto || {}, proxies = g.proxies || [];
		var ips = (g.ipsRes && g.ipsRes.ips) || [], ipTotal = (g.ipsRes && g.ipsRes.count) || ips.length;
		var domRes = g.domainsRes || {}, domains = domRes.items || domRes.domains || [], domAllow = domRes.allow || [];
		var scheds = g.scheds || [], policies = g.policies || [], devs = g.devices || [], knownRes = g.knownRes || {};
		var crTab = this.guardCrTab || 'policies';
		var quotasRes = g.quotasRes || {}, groups = asArr(g.groups);
		var presetGroups = resolvePresetGroups(quotasRes.preset_groups, quotasRes.app_catalog, g.apps);
		var customAppGroups = asArr(quotasRes.app_groups);
		var groupMetaById = Object.create(null);
		presetGroups.forEach(function(pg) { groupMetaById[pg.id] = { id: pg.id, isPreset: true, name: pg.name, count: pg.apps.length, apps: pg.apps }; });
		customAppGroups.forEach(function(ag) {
			if (!ag || !ag.id) return;
			var nm = zrpc.stripEmoji(ag.name) || ag.name || ag.id;
			var members = asArr(ag.apps).filter(Boolean);
			groupMetaById[String(ag.id)] = { id: String(ag.id), isPreset: false, name: nm, count: members.length, apps: members };
		});
		var blockedDevs = devs.filter(function(d) { return !!d.blocked; }).sort(function(x, y) { return String(x.host || x.mac || '').localeCompare(String(y.host || y.mac || '')); });
		var pendingMap = {}, pendingDevs = [];
		asArr(knownRes.pending).concat(devs.filter(function(d) { return d && d.is_new; })).forEach(function(p) {
			if (!p || !p.mac) return;
			var k = String(p.mac).toLowerCase();
			if (!pendingMap[k]) { pendingMap[k] = true; pendingDevs.push(p); }
		});
		var ipCats = [{ k: '', l: L('全部', 'All') }, { k: 'manual', l: L('手动', 'Manual') }, { k: 'auto', l: L('自动', 'Auto') }, { k: 'feed', l: L('订阅', 'Feed') }];
		var dayZh = ['日', '一', '二', '三', '四', '五', '六'], dayEn = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

		/* Card 1: Login Guard + Trusted Proxies */
		var loginBody =
			'<div class="zora-chip-toggles">' +
				checkPill('zora-g-ssh-pw', a.ssh_password !== false, L('SSH 密码错误', 'SSH Bad Password')) +
				checkPill('zora-g-ssh-usr', a.ssh_user !== false, L('SSH 无效用户', 'SSH Invalid User')) +
				checkPill('zora-g-web', a.web_auth !== false, L('LuCI 登录失败', 'LuCI Auth Failure')) +
			'</div>' +
			'<div class="zora-form-grid-3">' +
				numField(L('失败阈值 (次)', 'Threshold'), 'zora-g-thr', a.threshold || 5, 1, 100) +
				numField(L('时间窗口 (秒)', 'Window (s)'), 'zora-g-win', a.window || 600, 60, 86400) +
				numField(L('封禁时长 (秒, 0=不限)', 'Ban TTL (s, 0=Unlimited)'), 'zora-g-ttl', a.ttl === 0 ? 0 : (a.ttl || 86400), 0, 2592000) +
			'</div>' +
			'<div class="zora-btn-row">' +
				actBtn(L('保存策略', 'Save Policy'), 'btn-tactile is-primary', { id: 'zora-g-auto-save' }) +
				actBtn(L('立即扫描', 'Scan Logs'), 'btn-tactile', { id: 'zora-g-scan' }) +
			'</div><div class="zora-divider"></div>' +
			'<div><div class="zora-field-label">' + esc(L('信任反向代理 (永不封禁，并透传真实 IP)', 'Trusted Reverse Proxies (never banned, real IP forwarded)')) + '</div>' +
				'<div class="zora-chip-list" id="zora-g-proxies">' + (proxies.length ? proxies.map(function(p) {
					return '<span class="z-chip mono">' + esc(p.ip) + '<button type="button" class="zora-chip-x" data-del-proxy="' + esc(p.ip) + '" title="' + esc(L('移除', 'Remove')) + '" aria-label="' + esc(L('移除', 'Remove')) + '">' + CLOSE_SVG + '</button></span>';
				}).join('') : '<span class="zora-muted-note">' + esc(L('尚未配置信任代理', 'No trusted proxies configured')) + '</span>') + '</div>' +
				'<div class="zora-inline-form" style="margin-top:8px;">' +
					'<input type="text" class="zora-input mono" id="zora-g-proxy-ip" placeholder="' + esc(L('反代 IP，如 192.168.1.5', 'Proxy IP, e.g. 192.168.1.5')) + '">' +
					actBtn(L('添加代理', 'Add Proxy'), 'btn-tactile is-primary', { id: 'zora-g-proxy-add' }) +
				'</div></div>';

		/* Card 3: AdGuard-style DNS Protection */
		var ag = g.adguard || {}, topo = ag.topology || {}, featOff = (ag.feature_enabled === false);
		var featOffTip = L('请先在「系统 → 功能模块」中启用 DNS 广告防护', 'Enable DNS AdBlock in System → Modules first');
		var featOffAttr = featOff ? (' disabled title="' + esc(featOffTip) + '"') : '';
		var topoBadge = featOff ? dom.badge(L('模块已停用', 'Module off'))
			: (topo.hijacked ? dom.badge(L('检测到外部 DNS 劫持', 'External DNS Hijack'), 'is-danger', { title: topo.note || '' })
			: (topo.mode === 'honk_behind_dnsmasq' ? dom.badge(L('dnsmasq 前置 → Honk', 'dnsmasq → Honk'), 'is-ok', { title: topo.note || '' }) : ''));
		var ruleModeLbl = topo.rule_mode === 'suffix' ? L('泛子域拦截', 'Subdomain block') : L('精确匹配', 'Exact only');
		var activeCount = Number(ag.count != null ? ag.count : (domRes.count != null ? domRes.count : domains.length)) || 0;
		var maxDom = Number(ag.max_domains || domRes.max_domains || 0);
		var quotaText = maxDom > 0 ? (fmtNum(activeCount) + ' / ' + fmtNum(maxDom)) : fmtNum(activeCount);
		var quotaBadge = maxDom > 0 ? dom.badge(quotaText, 'mono tabular', { title: L('规则容量配额（随设备内存自适应）', 'Adaptive domain rule quota') }) : '';
		var isPaused = !!ag.paused;
		var pauseDesc = featOff ? L('模块已在「系统 → 功能模块」中停用（当前规则未生效，' + fmtNum(activeCount) + ' 条保留）', 'Module disabled in System → Modules (' + fmtNum(activeCount) + ' stored, inactive)')
			: (isPaused ? L('临时暂停至 ' + fmtTime(ag.paused_until) + ' · 到期自动恢复', 'Paused until ' + fmtTime(ag.paused_until))
			: (domRes.enabled !== false
				? L(ruleModeLbl + ' · 已生效 ' + quotaText + ' 条（手动 ' + fmtNum(ag.manual_count || 0) + ' / 订阅 ' + fmtNum(ag.feed_count || 0) + '）', ruleModeLbl + ' · ' + quotaText + ' active (' + fmtNum(ag.manual_count || 0) + ' manual / ' + fmtNum(ag.feed_count || 0) + ' feeds)')
				: L('已关闭 (' + quotaText + ' 条保留)', 'Disabled (' + quotaText + ' stored)')));
		var snoozeBtns = [{ s: 300, l: L('5 分钟', '5m') }, { s: 900, l: L('15 分钟', '15m') }, { s: 1800, l: L('30 分钟', '30m') }, { s: 7200, l: L('2 小时', '2h') }].map(function(p) {
			return '<button type="button" class="micro-pill is-xs" data-dom-pause="' + p.s + '"' + featOffAttr + '>' + esc(p.l) + '</button>';
		}).join('') + (isPaused ? '<button type="button" class="micro-pill is-xs is-live" data-dom-pause="0"' + featOffAttr + '>' + esc(L('立即恢复', 'Resume')) + '</button>' : '');
		var warnNotes =
			(topo.hijacked ? '<div class="zora-muted-note" style="color:var(--danger);">' + esc(L('检测到 OpenClash 已接管 :53 端口，DNS 拦截规则可能被绕过。请在 OpenClash 中关闭 DNS 劫持或改为 dnsmasq 转发。', 'OpenClash is hijacking :53. Disable redirect or forward via dnsmasq for DNS blocking to take effect.')) + '</div>' : '') +
			(topo.serversfile_conflict ? '<div class="zora-muted-note" style="color:var(--warn);">' + esc(L('检测到其他 servers-file 配置（' + topo.serversfile_conflict + '），未覆盖；当前仅精确 hosts 生效。', 'Existing servers-file detected (' + topo.serversfile_conflict + '); exact hosts mode only.')) + '</div>' : '') +
			((Number(ag.skipped_parent) || 0) > 0 ? '<div class="zora-muted-note" style="color:var(--warn);">' + esc(L('未检测到上游 DNS，已跳过 ' + ag.skipped_parent + ' 条包含放行子域的父级泛规则以避免误封。', 'No upstream DNS detected; skipped ' + ag.skipped_parent + ' parent suffix rule(s) containing allowlisted subdomains.')) + '</div>' : '');
		var dnsBody = warnNotes +
			'<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;"><span class="zora-muted-note" style="margin-right:2px;">' + esc(L('临时暂停：', 'Snooze:')) + '</span>' + snoozeBtns +
				actBtn(L('管理规则订阅 →', 'Filter Feeds →'), 'btn-ghost is-xs', { id: 'zora-g-goto-feeds' }) + '</div>' +
			'<div class="zora-inline-form"><input type="text" class="zora-input mono" id="zora-g-dom-val" placeholder="' + esc(L('输入域名 (如 ads.example.com)', 'Domain to block (e.g. ads.example.com)')) + '"' + featOffAttr + '>' +
				'<button type="button" class="btn-tactile is-primary" id="zora-g-dom-add"' + featOffAttr + '>' + esc(L('添加域名', 'Add Domain')) + '</button></div>' +
			'<input type="text" class="zora-input" id="zora-g-dom-filter" value="' + esc(self.guardDomQuery || '') + '" placeholder="' + esc(L('搜索已屏蔽域名…', 'Search blocked domains…')) + '">' +
			'<div class="zora-muted-note" id="zora-g-dom-hint" style="margin:-2px 0 6px;">' + esc(self.formatDomainCountHint(domRes, domains, self.guardDomQuery || '')) + '</div>' +
			'<div class="zora-chip-list zora-chip-scroll" id="zora-g-dom-list">' + self.renderDomainChipsHtml(domains, self.guardDomQuery || '', featOff) + '</div>' +
			'<div class="zora-divider"></div><div><div class="zora-field-label">' + esc(zi18n.t('dom.allowlist_title')) + ' (' + (domRes.allow_count != null ? domRes.allow_count : domAllow.length) + ')</div>' +
				'<p class="zora-muted-note" style="margin:2px 0 8px;">' + esc(zi18n.t('dom.allowlist_hint')) + '</p>' +
				'<div class="zora-inline-form"><input type="text" class="zora-input mono" id="zora-g-dom-allow-val" placeholder="' + esc(zi18n.t('dom.allow_placeholder')) + '"' + featOffAttr + '>' +
					'<button type="button" class="btn-tactile" id="zora-g-dom-allow-add"' + featOffAttr + '>' + esc(zi18n.t('dom.allow_add')) + '</button></div>' +
				'<div class="zora-chip-list zora-chip-scroll" id="zora-g-dom-allow-list" style="margin-top:8px;">' + self.renderDomainAllowChipsHtml(domAllow, featOff) + '</div></div>';

		/* Card 5: Client Access */
		var renderDevRow = function(d, btnHtml, badgeHtml) {
			var name = zrpc.stripEmoji(d.host) || d.vendor || d.ip || d.mac;
			return '<div class="zora-compact-row"><div class="zora-compact-main"><strong>' + esc(name) + '</strong>' +
				'<span class="mono zora-muted-note">' + esc(d.mac) + (d.ip ? (' · ' + esc(d.ip)) : '') + '</span>' + (badgeHtml || '') + '</div>' + btnHtml + '</div>';
		};
		var accessBody =
			'<div><div class="zora-field-label">' + esc(L('已封禁终端', 'Blocked Clients')) + ' (' + blockedDevs.length + ')</div><div class="zora-scroll-table">' +
				(blockedDevs.length ? blockedDevs.map(function(d) {
					return renderDevRow(d, actBtn(L('解封', 'Unblock'), 'btn-tactile', { 'data-unblock-mac': d.mac }), d.block_source ? dom.badge(d.block_source, 'is-danger') : '');
				}).join('') : emptyBox(L('当前无被封禁终端', 'No blocked clients'))) + '</div></div><div class="zora-divider"></div>' +
			'<div><div class="zora-field-label">' + esc(L('待准入新设备', 'Pending Devices')) + ' (' + pendingDevs.length + ')</div><div class="zora-scroll-table">' +
				(pendingDevs.length ? pendingDevs.map(function(p) {
					return renderDevRow(p, actBtn(L('准入信任', 'Trust'), 'btn-tactile is-primary', { 'data-known-add': p.mac }));
				}).join('') : emptyBox(L('当前无待审新设备', 'No pending devices'))) + '</div></div>';

		/* Card 2: IP Blocklist */
		var ttlOpts = [[0, L('永久', 'Permanent')], [60, L('1 小时', '1 hour')], [360, L('6 小时', '6 hours')], [1440, L('24 小时', '24 hours')], [10080, L('7 天', '7 days')], [43200, L('30 天', '30 days')]].map(function(o, idx) {
			return '<option value="' + o[0] + '"' + (idx === 0 ? ' selected' : '') + '>' + esc(o[1]) + '</option>';
		}).join('');
		var ipBody =
			'<div class="zora-inline-form">' +
				'<input type="text" class="zora-input mono" id="zora-g-ip-val" placeholder="' + esc(L('IP 或 CIDR (如 1.2.3.0/24)', 'IP or CIDR (e.g. 1.2.3.0/24)')) + '">' +
				'<input type="text" class="zora-input" id="zora-g-ip-note" placeholder="' + esc(L('备注 (可选)', 'Note (optional)')) + '">' +
				'<select class="zora-select" id="zora-g-ip-ttl" style="flex:0 0 auto;width:auto;min-width:104px;" title="' + esc(L('封禁时长', 'Block duration')) + '" aria-label="' + esc(L('封禁时长', 'Block duration')) + '">' + ttlOpts + '</select>' +
				actBtn(L('封禁 IP', 'Block IP'), 'btn-tactile is-primary', { id: 'zora-g-ip-add' }) +
			'</div>' +
			'<div class="zora-ip-filter-bar"><div class="zora-day-pills" id="zora-g-ip-cats" style="flex-shrink:0;">' +
				ipCats.map(function(c) {
					var on = (self.guardIpCat || '') === c.k;
					return '<button type="button" class="micro-pill' + (on ? ' is-on' : '') + '" data-ip-cat="' + c.k + '" aria-pressed="' + (on ? 'true' : 'false') + '">' + esc(c.l) + '</button>';
				}).join('') +
			'</div><input type="text" class="zora-input" id="zora-g-ip-filter" style="flex:1 1 160px;min-width:140px;" placeholder="' + esc(L('过滤 IP / 备注 / 来源…', 'Filter IP, note, or source…')) + '">' +
				actBtn(L('管理规则订阅 →', 'Feeds →'), 'btn-ghost', { id: 'zora-g-ip-goto-feeds' }) + '</div>' +
			'<div class="zora-scroll-table" id="zora-g-ip-list">' + self.renderIpRowsHtml(ips, '') + '</div>';

		/* Card 4: Curfew Rules = Reusable Policies (Pool A) + Scheduled Windows (Pool B) */
		var renderPolicyTags = function(p) {
			var tags = [];
			if (p.block) {
				var bLbl = p.block_scope === 'full_isolate' ? zi18n.t('gc.scope_short_full') : (p.block_scope === 'infra_only' ? zi18n.t('gc.scope_short_infra') : zi18n.t('gc.scope_short_wan'));
				var bCls = p.block_scope === 'full_isolate' ? 'is-danger' : (p.block_scope === 'infra_only' ? 'is-warn' : 'is-accent');
				tags.push('<span class="z-status ' + bCls + '"><span class="z-status-dot" aria-hidden="true"></span><span>' + esc(bLbl) + '</span></span>');
			}
			if (p.lan_isolate) tags.push('<span class="z-status is-warn"><span class="z-status-dot" aria-hidden="true"></span><span>' + esc(zi18n.t('gc.lan_iso_badge')) + '</span></span>');
			if (p.soft_limit && (Number(p.soft_limit.down_mbps) > 0 || Number(p.soft_limit.up_mbps) > 0 || Number(p.soft_limit.ct_limit) > 0)) {
				var dm = Number(p.soft_limit.down_mbps) || 0;
				tags.push('<span class="z-status is-accent"><span class="z-status-dot" aria-hidden="true"></span><span>' + esc(dm > 0 ? zi18n.t('gc.cap_badge', { down: dm }) : L('限速', 'Cap')) + '</span></span>');
			}
			var gArr = asArr(p.blocked_app_groups).filter(Boolean), aArr = asArr(p.blocked_apps).filter(Boolean);
			if (gArr.length || aArr.length) {
				var gNames = gArr.map(function(gid) { return (groupMetaById[gid] && groupMetaById[gid].name) || gid; });
				var tipParts = [];
				if (gNames.length) tipParts.push(L('应用组: ', 'Groups: ') + gNames.join(', '));
				if (aArr.length) tipParts.push(L('应用: ', 'Apps: ') + aArr.join(', '));
				var badgeTxt = (gArr.length && aArr.length)
					? L('封禁 ' + gArr.length + ' 组 · ' + aArr.length + ' 应用', 'Block ' + gArr.length + ' grp · ' + aArr.length + ' app' + (aArr.length > 1 ? 's' : ''))
					: (gArr.length
						? L('封禁 ' + gArr.length + ' 组', 'Block ' + gArr.length + ' grp' + (gArr.length > 1 ? 's' : ''))
						: L('封禁 ' + aArr.length + ' 应用', 'Block ' + aArr.length + ' app' + (aArr.length > 1 ? 's' : '')));
				tags.push('<span class="z-tag" title="' + esc(tipParts.join(' · ')) + '">' + esc(badgeTxt) + '</span>');
			}
			if (Array.isArray(p.ports) && p.ports.length) {
				tags.push('<span class="z-tag tabular">' + esc(L('封 ' + p.ports.length + ' 端口', p.ports.length + ' Ports')) + '</span>');
			}
			return tags.join('');
		};
		var policiesPanelHtml =
			'<div class="zora-pol-form">' +
				'<input type="text" class="zora-input" id="zora-g-pol-name" placeholder="' + esc(zi18n.t('gc.pol_name_ph')) + '">' +
				'<div class="zora-gd-presets" id="zora-g-pol-presets">' +
					'<button type="button" class="micro-pill zora-gd-preset-pill" data-pol-preset="kids">' + esc(zi18n.t('gc.preset_kids')) + '</button>' +
					'<button type="button" class="micro-pill zora-gd-preset-pill" data-pol-preset="iot">' + esc(zi18n.t('gc.preset_iot')) + '</button>' +
					'<button type="button" class="micro-pill zora-gd-preset-pill" data-pol-preset="guest">' + esc(zi18n.t('gc.preset_guest')) + '</button>' +
					'<button type="button" class="micro-pill zora-gd-preset-pill" data-pol-preset="isolate">' + esc(zi18n.t('gc.preset_isolate')) + '</button>' +
				'</div>' +
				'<div class="zora-sch-act-box">' +
					'<div class="zora-sch-act-row">' +
						'<label class="zora-sch-act-chk"><input type="checkbox" id="zora-g-pol-block" checked><span>' + esc(zi18n.t('gc.act_block')) + '</span></label>' +
						'<div class="zora-sch-act-sub" id="zora-g-pol-block-wrap">' +
							'<select class="zora-select zora-sch-act-sel" id="zora-g-pol-scope">' +
								'<option value="wan_only">' + esc(zi18n.t('gc.scope_short_wan')) + '</option>' +
								'<option value="infra_only">' + esc(zi18n.t('gc.scope_short_infra')) + '</option>' +
								'<option value="full_isolate">' + esc(zi18n.t('gc.scope_short_full')) + '</option>' +
							'</select>' +
							'<select class="zora-select zora-sch-act-sel" id="zora-g-pol-action" style="min-width:108px;">' +
								'<option value="reject">Reject</option>' +
								'<option value="drop">Drop</option>' +
							'</select>' +
						'</div>' +
					'</div>' +
					'<details class="zora-ep-ref" id="zora-g-pol-adv">' +
						'<summary class="zora-ep-ref-sum"><span>' + esc(L('高级阻断选项（放行目标 / 基础协议 / 本机端口）', 'Advanced Block Options (allowlist / DHCP / DNS / local ports)')) + '</span><span class="zora-ep-ref-chev" aria-hidden="true">▸</span></summary>' +
						'<div class="zora-ep-ref-body" style="display:flex;flex-direction:column;gap:8px;padding-top:8px;">' +
							'<input type="text" class="zora-input mono" id="zora-g-pol-dests" placeholder="' + esc(zi18n.t('gc.allow_dests_ph')) + '">' +
							'<div class="zora-chip-toggles">' +
								'<label class="zora-check-pill is-on"><input type="checkbox" id="zora-g-pol-dhcp" checked><span>DHCP/NDP</span></label>' +
								'<label class="zora-check-pill is-on"><input type="checkbox" id="zora-g-pol-dns" checked><span>DNS (53)</span></label>' +
								'<label class="zora-check-pill is-on"><input type="checkbox" id="zora-g-pol-ping" checked><span>Ping</span></label>' +
								'<label class="zora-check-pill is-on"><input type="checkbox" id="zora-g-pol-lanfwd" checked><span>' + esc(L('LAN 转发', 'LAN Fwd')) + '</span></label>' +
							'</div>' +
							'<input type="text" class="zora-input mono" id="zora-g-pol-lports" placeholder="' + esc(L('仅留基础时放行的本机端口，如 8123, 1883', 'Allowed local ports for Infra Only, e.g. 8123, 1883')) + '">' +
						'</div>' +
					'</details>' +
					'<div class="zora-sch-act-row">' +
						'<label class="zora-sch-act-chk"><input type="checkbox" id="zora-g-pol-laniso"><span>' + esc(zi18n.t('gc.act_lan_iso')) + '</span></label>' +
					'</div>' +
					'<div class="zora-sch-act-row">' +
						'<label class="zora-sch-act-chk"><input type="checkbox" id="zora-g-pol-limit"><span>' + esc(zi18n.t('gc.act_limit')) + '</span></label>' +
						'<div class="zora-sch-act-sub" id="zora-g-pol-limit-wrap" hidden>' +
							'<div class="zora-pol-lim-grid">' +
								'<input type="number" class="zora-input zora-sch-num" id="zora-g-pol-down" min="0" step="0.5" placeholder="' + esc(zi18n.t('gc.down_mbps')) + '">' +
								'<input type="number" class="zora-input zora-sch-num" id="zora-g-pol-up" min="0" step="0.5" placeholder="' + esc(zi18n.t('gc.up_mbps')) + '">' +
								'<input type="number" class="zora-input zora-sch-num" id="zora-g-pol-ct" min="0" step="10" placeholder="' + esc(L('连接上限', 'Conn Cap')) + '">' +
							'</div>' +
						'</div>' +
					'</div>' +
					'<div class="zora-sch-act-row is-top">' +
						'<label class="zora-sch-act-chk"><input type="checkbox" id="zora-g-pol-apps"><span>' + esc(zi18n.t('gc.act_apps')) + '</span></label>' +
						'<div class="zora-sch-act-sub" id="zora-g-pol-apps-wrap" hidden>' +
							'<div class="zora-pol-app-picker">' +
								'<div class="zora-pol-port-chips" id="zora-g-pol-app-selected"></div>' +
								'<div class="zora-app-combo" id="zora-g-pol-app-combo">' +
									'<div class="zora-app-combo-trigger">' +
										'<span class="zora-app-combo-ico" aria-hidden="true">' + COMBO_SEARCH_SVG + '</span>' +
										'<input type="text" class="zora-bare-input zora-app-combo-input" id="zora-g-pol-app-search" role="combobox" aria-expanded="false" aria-autocomplete="list" aria-controls="zora-g-pol-app-menu" placeholder="' + esc(L('选择应用组或搜索应用…', 'Select app groups or search apps…')) + '" autocomplete="off">' +
										'<button type="button" class="zora-app-combo-toggle" id="zora-g-pol-app-toggle" aria-label="' + esc(L('展开应用列表', 'Toggle app list')) + '" tabindex="-1">' + COMBO_CHEVRON_SVG + '</button>' +
									'</div>' +
									'<div class="zora-app-combo-menu" id="zora-g-pol-app-menu" role="listbox" aria-multiselectable="true" hidden></div>' +
								'</div>' +
							'</div>' +
						'</div>' +
					'</div>' +
					'<div class="zora-sch-act-row is-top">' +
						'<label class="zora-sch-act-chk"><input type="checkbox" id="zora-g-pol-ports"><span>' + esc(zi18n.t('gc.pol_ports_sec')) + '</span></label>' +
						'<div class="zora-sch-act-sub" id="zora-g-pol-ports-wrap" hidden style="flex-direction:column;align-items:stretch;">' +
							'<div class="zora-pol-port-add">' +
								'<input type="text" class="zora-input mono" id="zora-g-pol-p-port" placeholder="8080 / 8000-8080">' +
								'<select class="zora-select" id="zora-g-pol-p-proto"><option value="tcp">TCP</option><option value="udp">UDP</option><option value="both">' + esc(L('全部', 'Both')) + '</option></select>' +
								'<select class="zora-select" id="zora-g-pol-p-dir"><option value="forward">' + esc(zi18n.t('gc.port_dir_badge_fwd')) + '</option><option value="input">' + esc(zi18n.t('gc.port_dir_badge_in')) + '</option><option value="both">' + esc(zi18n.t('gc.port_dir_badge_both')) + '</option></select>' +
								'<button type="button" class="btn-ghost zora-pol-padd-btn" id="zora-g-pol-p-add" aria-label="' + esc(L('添加端口', 'Add port')) + '" title="' + esc(L('添加端口', 'Add port')) + '"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M8 3.5v9M3.5 8h9"/></svg></button>' +
							'</div>' +
							'<div class="zora-pol-port-chips" id="zora-g-pol-p-chips"></div>' +
						'</div>' +
					'</div>' +
				'</div>' +
				'<div class="zora-sch-footer">' +
					'<div class="zora-sch-actions">' +
						'<button type="button" class="btn-ghost" id="zora-g-pol-cancel" hidden>' + esc(L('取消', 'Cancel')) + '</button>' +
						'<button type="button" class="btn-tactile is-primary" id="zora-g-pol-save">' + esc(zi18n.t('gc.pol_add_btn')) + '</button>' +
					'</div>' +
				'</div>' +
			'</div><div class="zora-divider"></div>' +
			'<div><div class="zora-field-label">' + esc(L('已创建管控策略', 'Saved Policies')) + ' (' + policies.length + ')</div><div class="zora-list-stack" style="margin-top:8px;">' +
				(policies.length ? policies.map(function(p) {
					var bg = asArr(p.bound_groups).filter(Boolean), bs = asArr(p.bound_schedules).filter(Boolean);
					var bindTxt = [];
					if (bg.length) bindTxt.push(L('分组: ', 'Groups: ') + bg.join(', '));
					if (bs.length) bindTxt.push(L('定时: ', 'Sched: ') + bs.join(', '));
					var bindH = bindTxt.length ? dom.badge(bindTxt.join(' · ')) : '<span class="zora-muted-note">' + esc(L('未绑定', 'Unbound')) + '</span>';
					return toggleRow(
						esc(p.name || ('#' + p.id)),
						'<span class="zora-sch-act-tags">' + renderPolicyTags(p) + '</span> ' + bindH,
						'<div class="zora-btn-row">' +
							actBtn(L('编辑', 'Edit'), 'btn-ghost', { 'data-edit-pol': p.id }) +
							actBtn(L('删除', 'Delete'), 'btn-ghost is-danger-txt', { 'data-del-pol': p.id }) + '</div>',
						{ rawTitle: true, rawDesc: true, rowAttrs: 'data-pol-row="' + esc(p.id) + '"' }
					);
				}).join('') : '<div class="zora-muted-note">' + esc(zi18n.t('gc.pol_empty')) + '</div>') +
			'</div></div>';

		var schedPanelHtml =
			'<div class="zora-sch-form">' +
				'<input type="text" class="zora-input" id="zora-g-sch-name" placeholder="' + esc(L('定时名称，如：工作日夜间', 'Schedule name, e.g. Weeknight')) + '">' +
				'<div class="seg-control zora-sch-mode-seg" id="zora-g-sch-mode" role="group" aria-label="' + esc(L('定时模式', 'Schedule mode')) + '">' +
					'<button type="button" class="seg-btn is-active" data-sch-mode="weekly" aria-pressed="true">' + esc(L('每周循环', 'Weekly')) + '</button>' +
					'<button type="button" class="seg-btn" data-sch-mode="monthly" aria-pressed="false">' + esc(L('每月固定日', 'Monthly')) + '</button>' +
					'<button type="button" class="seg-btn" data-sch-mode="once" aria-pressed="false">' + esc(L('指定时间段', 'One-time')) + '</button>' +
				'</div>' +
				'<div class="zora-sch-panel" data-sch-panel="weekly">' +
					'<div class="zora-field-label">' + esc(L('生效星期', 'Active days')) + '</div>' +
					'<div class="zora-day-seg" id="zora-g-sch-days" role="group" aria-label="' + esc(L('生效星期', 'Active days')) + '">' + [1, 2, 3, 4, 5, 6, 0].map(function(d) {
						return '<button type="button" class="zora-day-btn is-on" data-day="' + d + '" aria-pressed="true">' + esc(L('周' + dayZh[d], dayEn[d])) + '</button>';
					}).join('') + '</div>' +
				'</div>' +
				'<div class="zora-sch-panel" data-sch-panel="monthly" hidden>' +
					'<div class="zora-field-label">' + esc(L('每月生效日期', 'Days of month')) + '</div>' +
					'<div class="zora-sch-month-presets" id="zora-g-sch-month-presets">' +
						[{ k: '1', zh: '月初 1', en: 'Start 1' }, { k: '15', zh: '月中 15', en: 'Mid 15' }, { k: '28-31', zh: '月末 28–31', en: 'End 28–31' }].map(function(pr) {
							return '<button type="button" class="micro-pill zora-sch-month-preset" data-sch-month-preset="' + pr.k + '" aria-pressed="false">' + esc(L(pr.zh, pr.en)) + '</button>';
						}).join('') +
					'</div>' +
					'<div class="zora-sch-month-grid" id="zora-g-sch-month-days" role="group" aria-label="' + esc(L('每月生效日期', 'Days of month')) + '">' +
						(function() { var out = []; for (var d = 1; d <= 31; d++) out.push('<button type="button" class="zora-day-btn zora-sch-mday-btn" data-mday="' + d + '" aria-pressed="false">' + d + '</button>'); return out.join(''); })() +
					'</div>' +
				'</div>' +
				'<div class="zora-sch-time" id="zora-g-sch-time-wrap">' +
					zui.buildTimeTrackHtml({ start: '23:00', stop: '07:00', startId: 'zora-g-sch-start', stopId: 'zora-g-sch-stop' }) +
				'</div>' +
				'<div class="zora-sch-panel" data-sch-panel="once" hidden>' +
					'<div class="zora-sch-dt-wrap">' +
						'<label class="zora-sch-dt-field"><span>' + esc(L('开始时间', 'Start')) + '</span><input type="datetime-local" class="zora-dt-input zora-sch-dt" id="zora-g-sch-start-at" name="start_at" step="60"></label>' +
						'<label class="zora-sch-dt-field"><span>' + esc(L('结束时间', 'End')) + '</span><input type="datetime-local" class="zora-dt-input zora-sch-dt" id="zora-g-sch-end-at" name="end_at" step="60"></label>' +
					'</div>' +
				'</div>' +
				'<div class="zora-sch-footer">' +
					'<div class="zora-sch-actions">' +
						'<button type="button" class="btn-ghost" id="zora-g-sch-cancel" hidden>' + esc(L('取消', 'Cancel')) + '</button>' +
						'<button type="button" class="btn-tactile is-primary" id="zora-g-sch-add">' + esc(L('添加定时', 'Add Schedule')) + '</button>' +
					'</div>' +
				'</div>' +
			'</div><div class="zora-divider"></div>' +
			'<div><div class="zora-field-label">' + esc(L('已创建定时', 'Saved Schedules')) + ' (' + scheds.length + ')</div><div class="zora-list-stack" style="margin-top:8px;">' +
				(scheds.length ? scheds.map(function(r) {
					var summaryTxt = (zwidgets && typeof zwidgets.formatSchedSummary === 'function') ? zwidgets.formatSchedSummary(r, zi18n.isEn()) : (r.start_at ? (r.start_at + ' → ' + r.end_at) : ((r.start || '') + '–' + (r.stop || '')));
					var titleTxt = zrpc.stripEmoji(r.name) || summaryTxt;
					var bg = asArr(r.bound_groups).filter(Boolean);
					var boundH = bg.length ? dom.badge(L('已用于: ', 'Used by: ') + bg.join(', ')) : '<span class="zora-muted-note">' + esc(L('未被使用', 'Unused')) + '</span>';
					var stateBadge = r.expired === true
						? (' ' + dom.badge(L('已结束', 'Expired'), 'zora-sched-expired'))
						: (r.active ? (' ' + dom.badge(L('生效中', 'Active'), 'is-danger')) : '');
					return toggleRow(
						esc(titleTxt) + (r.mac ? ' ' + dom.badge(r.mac, 'mono') : '') + stateBadge,
						'<span class="mono zora-sch-summary">' + esc(summaryTxt) + '</span> ' + boundH,
						'<div class="zora-btn-row">' +
							actBtn(L('编辑', 'Edit'), 'btn-ghost', { 'data-edit-sch': r.id }) +
							actBtn(L('删除', 'Delete'), 'btn-ghost is-danger-txt', { 'data-del-sch': r.id }) + '</div>',
						{ rawTitle: true, rawDesc: true, rowAttrs: 'data-sch-row="' + esc(r.id) + '"' }
					);
				}).join('') : '<div class="zora-muted-note">' + esc(L('暂无定时规则', 'No scheduled rules yet')) + '</div>') + '</div></div>';

		var schedBody =
			'<div class="seg-control zora-cr-tabs" id="zora-g-cr-tabs">' +
				'<button type="button" class="seg-btn' + (crTab === 'policies' ? ' is-active' : '') + '" data-cr-tab="policies">' + esc(zi18n.t('gc.tab_policies')) + ' (' + policies.length + ')</button>' +
				'<button type="button" class="seg-btn' + (crTab === 'schedules' ? ' is-active' : '') + '" data-cr-tab="schedules">' + esc(zi18n.t('gc.tab_schedules')) + ' (' + scheds.length + ')</button>' +
			'</div>' +
			'<div id="zora-g-cr-policies"' + (crTab !== 'policies' ? ' hidden' : '') + '>' + policiesPanelHtml + '</div>' +
			'<div id="zora-g-cr-schedules"' + (crTab !== 'schedules' ? ' hidden' : '') + '>' + schedPanelHtml + '</div>';

		this.bodyEl.innerHTML = '<div class="zora-settings-grid">' +
			'<div class="zora-settings-stack">' +
				secCard(L('登录防护', 'Login Guard'), L('实时检测 SSH 与 LuCI 登录失败，自动写入 inet zora_block', 'Detect SSH and LuCI login failures and auto-ban into inet zora_block'), loginBody, { id: 'zora-guard-login-card', right: switchBtn('zora-g-auto-sw', !!a.enabled) }) +
				secCard(L('DNS 广告防护', 'DNS Protection'), pauseDesc, dnsBody, { id: 'zora-guard-dns-card', badges: topoBadge + quotaBadge, descId: 'zora-g-dom-desc', right: switchBtn('zora-g-dom-sw', domRes.enabled !== false && !featOff, featOff ? { disabled: true, title: featOffTip } : null) }) +
				secCard(L('终端准入', 'Client Access'), L('管理已封禁终端与待审新设备 · 已信任 ' + (knownRes.trusted || 0) + ' 台', 'Manage blocked clients and pending devices · ' + (knownRes.trusted || 0) + ' trusted'), accessBody, { id: 'zora-guard-access-card', right: actBtn(L('全部解封', 'Unblock All') + ' (' + blockedDevs.length + ')', 'btn-ghost is-danger-txt', { id: 'zora-g-unblock-all', disabled: !blockedDevs.length }) }) +
			'</div><div class="zora-settings-stack">' +
				secCard(L('IP 封禁', 'IP Blocklist'), L('共 ' + ipTotal + ' 条内核封禁记录（当前显示 ' + ips.length + ' 条）', ipTotal + ' kernel entries total (' + ips.length + ' shown)'), ipBody, { id: 'zora-guard-ip-card', descId: 'zora-g-ip-desc', right: actBtn(L('清空列表', 'Flush All'), 'btn-ghost is-danger-txt', { id: 'zora-g-ip-flush' }) }) +
				secCard(zi18n.t('gc.curfew_rules'), L('分别定义「管控策略（做什么）」与「定时时段（什么时候）」，在首页宵禁卡片「管控 ▾」里按「策略 × 时间」自由组合', 'Define Policies (what) and Schedules (when), then pair them as Policy × Time rules in Dashboard → Curfew → Control ▾'), schedBody, { id: 'zora-guard-curfew-card' }) +
			'</div></div>';

		this.bindGuardEvents(ips, domains, scheds, devs, groups);
		this._consumePendingAnchor();
	},

	formatDomainCountHint: function(domRes, domains, query) {
		var q = String(query || '').trim().toLowerCase();
		var res = domRes || {};
		var filtered = (domains || []).filter(function(d) { return !q || String(d.domain || '').toLowerCase().indexOf(q) !== -1; });
		var shown = Math.min(filtered.length, 180);
		var matched = (res.matched != null) ? (Number(res.matched) || 0) : filtered.length;
		var total = (res.total != null) ? (Number(res.total) || 0) : ((res.count != null) ? (Number(res.count) || 0) : matched);
		if (!total && !matched) return '';
		if (q) {
			if (matched > shown) return L('匹配 ' + fmtNum(matched) + ' 条，仅显示前 ' + fmtNum(shown) + ' 条（可输入更精确关键词）', 'Matched ' + fmtNum(matched) + ', showing first ' + fmtNum(shown) + ' (narrow search to see more)');
			return L('匹配 ' + fmtNum(matched) + ' / 共 ' + fmtNum(total) + ' 条', fmtNum(matched) + ' matched / ' + fmtNum(total) + ' total');
		}
		if (matched > shown || res.truncated) return L('仅显示前 ' + fmtNum(shown) + ' / 共 ' + fmtNum(total) + ' 条（按字母排序，输入关键词可检索全部）', 'Showing first ' + fmtNum(shown) + ' of ' + fmtNum(total) + ' (sorted alphabetically; search to filter all)');
		return L('共 ' + fmtNum(total) + ' 条', fmtNum(total) + ' total');
	},

	renderDomainChipsHtml: function(domains, query, disabled) {
		var q = String(query || '').trim().toLowerCase();
		var filtered = (domains || []).filter(function(d) { return !q || String(d.domain || '').toLowerCase().indexOf(q) !== -1; });
		if (!filtered.length) return '<span class="zora-muted-note">' + esc(q ? L('暂无匹配的屏蔽域名', 'No matching blocked domains') : L('暂无屏蔽域名', 'No blocked domains')) + '</span>';
		var disAttr = disabled ? (' disabled title="' + esc(L('请先在「系统 → 功能模块」中启用 DNS 广告防护', 'Enable DNS AdBlock in System → Modules first')) + '"') : '';
		var cap = (q || this._guardDomExpanded) ? 180 : 30;
		var chips = filtered.slice(0, cap).map(function(d) {
			return '<span class="z-chip mono">' + esc(d.domain) + '<button type="button" class="zora-chip-x" data-del-dom="' + esc(d.domain) + '"' + disAttr + ' aria-label="' + esc(L('移除', 'Remove')) + '">' + CLOSE_SVG + '</button></span>';
		}).join('');
		if (filtered.length > cap) {
			var remain = Math.min(filtered.length, 180) - cap;
			if (remain > 0) chips += '<button type="button" class="btn-ghost is-xs" id="zora-g-dom-more" data-dom-show-more="1">' + esc(L('展开更多 (' + remain + ')', 'Show ' + remain + ' more')) + '</button>';
		}
		return chips;
	},

	renderDomainAllowChipsHtml: function(allowList, disabled) {
		var list = asArr(allowList);
		if (!list.length) return '<span class="zora-muted-note">' + esc(zi18n.t('dom.allow_empty')) + '</span>';
		var disAttr = disabled ? (' disabled title="' + esc(L('请先在「系统 → 功能模块」中启用 DNS 广告防护', 'Enable DNS AdBlock in System → Modules first')) + '"') : '';
		return list.map(function(item) {
			var name = (item && (item.name || item.domain)) || '', note = (item && item.note) ? String(item.note) : '';
			return '<span class="z-chip is-allow mono"' + (note ? (' title="' + esc(note) + '"') : '') + '>' + esc(name) +
				'<button type="button" class="zora-chip-x" data-del-dom-allow="' + esc(name) + '"' + disAttr + ' aria-label="' + esc(L('移除', 'Remove')) + '">' + CLOSE_SVG + '</button></span>';
		}).join('');
	},

	renderIpRowsHtml: function(ips, query) {
		var q = String(query || '').trim().toLowerCase();
		var list = (ips || []).filter(function(it) {
			return !q || (it.ip || '').toLowerCase().indexOf(q) !== -1 || (it.note || '').toLowerCase().indexOf(q) !== -1 ||
				(it.source || '').toLowerCase().indexOf(q) !== -1 || (it.feed_name || '').toLowerCase().indexOf(q) !== -1;
		});
		if (!list.length) return emptyBox(q
			? L('暂无匹配的封禁 IP', 'No matching blocked IPs')
			: L('暂无封禁 IP，可手动添加或前往「订阅」启用威胁情报源', 'No blocked IPs yet — add one above or enable IP feeds in Feeds'));
		var nowSec = Math.floor(Date.now() / 1000);
		return list.map(function(r) {
			var srcTxt = zrpc.stripEmoji(r.feed_name || r.source || 'manual') || 'manual', geoHtml = formatGeoHtml(r.geo, r.cc || r.country_code);
			var noteTxt = String(zrpc.stripEmoji(r.note) || '').trim();
			if (noteTxt && (String(r.source || '').toLowerCase() === 'auto' || srcTxt.toLowerCase() === 'auto')) noteTxt = noteTxt.replace(/^auto\s*:\s*/i, '').trim();
			var expTs = Number(r.expires || 0);
			var expBadge = (expTs > nowSec) ? dom.badge(fmtRemaining(expTs, nowSec), 'mono tabular', { title: L('到期时间: ', 'Expires: ') + fmtTime(expTs) }) : '';
			return '<div class="zora-compact-row"><div class="zora-compact-main" style="flex-direction:column;align-items:flex-start;gap:3px;">' +
				'<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;max-width:100%;"><span class="mono" style="font-weight:600;">' + esc(r.ip) + '</span>' +
				dom.badge(srcTxt) + expBadge + (geoHtml ? '<span class="zora-muted-note">' + geoHtml + '</span>' : '') + '</div>' +
				(noteTxt ? '<div class="zora-muted-note" style="font-size:var(--fs-xs);line-height:1.35;">' + esc(noteTxt) + '</div>' : '') +
				'</div><div class="zora-compact-actions">' + (r.drop_packets ? '<span class="mono zora-muted-note">' + r.drop_packets + ' pkts</span>' : '') +
				actBtn(L('解封', 'Unblock'), 'btn-ghost is-danger-txt', { 'data-del-ip': r.ip }) + '</div></div>';
		}).join('');
	},

	bindGuardEvents: function(ips, domains, scheds, devs, groups) {
		var self = this, curIps = ips || [], curDomains = domains || [], curScheds = scheds || (this.guardData && this.guardData.scheds) || [];
		if (self._onGuardComboDocDown) {
			try { document.removeEventListener('pointerdown', self._onGuardComboDocDown, true); } catch (e) {}
			self._onGuardComboDocDown = null;
		}
		zui.bindTimeTrack(this.bodyEl);
		bindSwitch(gEl('zora-g-auto-sw'), function(next) { return zrpc.callAutoSet(next ? '1' : '0'); }, function(next) {
			if (self.guardData && self.guardData.auto) self.guardData.auto.enabled = next;
			toast(next ? L('已开启登录防爆破自动封禁', 'Login auto-ban enabled') : L('已关闭自动封禁', 'Login auto-ban disabled'), 'ok');
		}, L('操作失败', 'Operation failed'));

		onClick('zora-g-auto-save', function(btn) {
			runBtn(btn, function() {
				return zrpc.callAutoSet(gEl('zora-g-auto-sw').getAttribute('aria-checked') === 'true' ? '1' : '0', gVal('zora-g-thr'), gVal('zora-g-win'), gVal('zora-g-ttl'),
					gEl('zora-g-ssh-pw').checked ? '1' : '0', gEl('zora-g-ssh-usr').checked ? '1' : '0', gEl('zora-g-web').checked ? '1' : '0');
			}, function() { btn.classList.remove('is-dirty'); self.updateDirtyBar(); toast(L('登录防护配置已保存', 'Login guard policy saved'), 'ok'); self.renderGuard(true); }, L('保存失败', 'Save failed'), true);
		});
		onClick('zora-g-scan', function(btn) {
			runBtn(btn, function() { return zrpc.callScan(); }, function(res) {
				var banned = (res && res.banned) || [];
				toast(banned.length ? L('新封禁 ' + banned.length + ' 个地址: ' + banned.join(', '), 'Banned ' + banned.length + ' IP(s): ' + banned.join(', ')) : L('日志扫描完成，未发现新攻击源', 'Log scan complete, no new attackers found'), 'ok');
				self.renderGuard(true);
			}, L('扫描失败', 'Scan failed'), true);
		});
		onClick('zora-g-proxy-add', function(btn) {
			var ip = gTrim('zora-g-proxy-ip'); if (!ip) return;
			runBtn(btn, function() { return zrpc.callProxyAdd(ip); }, function() { toast(L('已添加信任代理 ' + ip, 'Added trusted proxy ' + ip), 'ok'); self.renderGuard(true); }, L('添加失败', 'Add failed'), true);
		});
		this.bodyEl.querySelectorAll('[data-del-proxy]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var ip = btn.getAttribute('data-del-proxy');
				zrpc.callProxyDel(ip).then(function() { toast(L('已移除代理 ' + ip, 'Removed proxy ' + ip), 'ok'); self.renderGuard(true); })
					.catch(function(e) { toast(e.message || L('移除失败', 'Remove failed'), 'danger'); });
			});
		});

		onClick('zora-g-ip-add', function(btn) {
			var ip = gTrim('zora-g-ip-val'), note = gTrim('zora-g-ip-note'), ttl = gVal('zora-g-ip-ttl') || '0';
			if (!ip) return;
			runBtn(btn, function() { return zrpc.callIpAdd(ip, note, 'manual', '', '', ttl); }, function() { toast(L('已封禁 ' + ip, 'Blocked ' + ip), 'ok'); self.renderGuard(true); }, L('封禁失败', 'Block failed'), true);
		});
		onClick('zora-g-ip-flush', function(btn) {
			zConfirm(L('确认清空全部已封禁 IP？', 'Flush all blocked IPs?'), { title: L('清空封禁列表', 'Flush Blocklist'), confirmText: L('确认清空', 'Flush All'), danger: true }).then(function(ok) {
				if (!ok) return;
				runBtn(btn, function() { return zrpc.callIpFlush('yes'); }, function() { toast(L('已清空 IP 封禁列表', 'IP blocklist flushed'), 'warn'); self.renderGuard(true); }, L('清空失败', 'Flush failed'), true);
			});
		});

		var ipFilter = gEl('zora-g-ip-filter'), ipListBox = gEl('zora-g-ip-list'), ipDesc = gEl('zora-g-ip-desc');
		var bindIpDel = function() {
			if (!ipListBox) return;
			ipListBox.querySelectorAll('[data-del-ip]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var ip = btn.getAttribute('data-del-ip');
					runBtn(btn, function() { return zrpc.callIpDel(ip); }, function() { toast(L('已解封 ' + ip, 'Unblocked ' + ip), 'ok'); self.renderGuard(true); }, L('解封失败', 'Unblock failed'), true);
				});
			});
		};
		bindIpDel();
		if (ipFilter && ipListBox) ipFilter.addEventListener('input', function() { ipListBox.innerHTML = self.renderIpRowsHtml(curIps, ipFilter.value); bindIpDel(); });
		this.bodyEl.querySelectorAll('#zora-g-ip-cats [data-ip-cat]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var cat = btn.getAttribute('data-ip-cat') || ''; self.guardIpCat = cat;
				var ipCatSeq = (self._ipCatSeq = (self._ipCatSeq || 0) + 1);
				self.bodyEl.querySelectorAll('#zora-g-ip-cats [data-ip-cat]').forEach(function(b) { var on = b === btn; b.classList.toggle('is-on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false'); });
				if (ipListBox) {
					ipListBox.style.transition = 'opacity 140ms ease';
					ipListBox.style.opacity = '0.55';
					ipListBox.setAttribute('aria-busy', 'true');
				}
				safeCall(zrpc.callIpList('500', cat)).then(function(res) {
					if (self.section !== 'guard' || ipCatSeq !== self._ipCatSeq || (ipListBox && !ipListBox.isConnected)) return;
					curIps = (res && res.ips) || [];
					var tot = (res && res.count) || curIps.length;
					if (ipDesc) ipDesc.textContent = L('共 ' + tot + ' 条内核封禁记录（当前显示 ' + curIps.length + ' 条）', tot + ' kernel entries total (' + curIps.length + ' shown)');
					if (ipListBox) {
						ipListBox.innerHTML = self.renderIpRowsHtml(curIps, ipFilter ? ipFilter.value : '');
						ipListBox.style.opacity = '';
						ipListBox.removeAttribute('aria-busy');
						bindIpDel();
					}
				});
			});
		});

		bindSwitch(gEl('zora-g-dom-sw'), function(next) { return zrpc.callDomainToggle(next ? '1' : '0'); }, function(next) {
			if (self.guardData && self.guardData.domainsRes) self.guardData.domainsRes.enabled = next;
			var domDesc = gEl('zora-g-dom-desc');
			if (domDesc) {
				var dRes = (self.guardData && self.guardData.domainsRes) || {}, dCnt = dRes.count != null ? dRes.count : curDomains.length;
				domDesc.textContent = next ? L('Dnsmasq 拦截 · 已生效 ' + dCnt + ' 个域名', 'Dnsmasq · ' + dCnt + ' domains active') : L('Dnsmasq 拦截 · 已暂停 (' + dCnt + ' 个域名)', 'Dnsmasq · Paused (' + dCnt + ' domains)');
			}
			toast(next ? L('已开启域名拦截', 'Domain blocking enabled') : L('已暂停域名拦截', 'Domain blocking paused'), 'ok');
		}, L('切换失败', 'Toggle failed'));

		this.bodyEl.querySelectorAll('[data-dom-pause]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				if (btn.disabled || typeof zrpc.callDomainPause !== 'function') return;
				var secs = btn.getAttribute('data-dom-pause') || '0';
				runBtn(btn, function() { return zrpc.callDomainPause(secs); }, function() {
					toast(Number(secs) > 0 ? L('DNS 拦截已临时暂停，到期将自动恢复', 'DNS blocking snoozed; will auto-resume') : L('DNS 拦截已恢复', 'DNS blocking resumed'), 'ok');
					self.renderGuard(true);
				}, L('操作失败', 'Action failed'), true);
			});
		});
		onClick('zora-g-goto-feeds', function() { self.switchSection('feeds'); });
		onClick('zora-g-ip-goto-feeds', function() { self.switchSection('feeds'); });
		onClick('zora-g-dom-add', function(btn) {
			if (btn.disabled) return;
			var d = gTrim('zora-g-dom-val'); if (!d) return;
			runBtn(btn, function() { return zrpc.callDomainAdd(d); }, function() { toast(L('已添加拦截域名 ' + d, 'Blocked domain ' + d), 'ok'); self.renderGuard(true); }, L('添加失败', 'Add failed'), true);
		});

		var domListBox = gEl('zora-g-dom-list'), domFilter = gEl('zora-g-dom-filter');
		if (domListBox) domListBox.addEventListener('click', function(ev) {
			var moreBtn = ev.target && ev.target.closest ? ev.target.closest('[data-dom-show-more]') : null;
			if (moreBtn) {
				self._guardDomExpanded = true;
				var isFeatOff = !!(self.guardData && self.guardData.adguard && self.guardData.adguard.feature_enabled === false);
				domListBox.innerHTML = self.renderDomainChipsHtml(curDomains, domFilter ? domFilter.value : '', isFeatOff);
				return;
			}
			var btn = ev.target && ev.target.closest ? ev.target.closest('[data-del-dom]') : null;
			if (!btn || btn.disabled) return;
			var d = btn.getAttribute('data-del-dom');
			runBtn(btn, function() { return zrpc.callDomainDel(d); }, function() { toast(L('已移除域名 ' + d, 'Removed domain ' + d), 'ok'); self.renderGuard(true); }, L('删除失败', 'Delete failed'), true);
		});
		if (domFilter && domListBox) domFilter.addEventListener('input', function() {
			var q = domFilter.value || ''; self.guardDomQuery = q;
			if (self._guardDomTimer) clearTimeout(self._guardDomTimer);
			var reqSeq = (self._guardDomSeq || 0) + 1; self._guardDomSeq = reqSeq;
			self._guardDomTimer = setTimeout(function() {
				self._guardDomTimer = null;
				safeCall(zrpc.callDomainList(q.trim())).then(function(res) {
					if (self.section !== 'guard' || self._guardDomSeq !== reqSeq) return;
					curDomains = (res && (res.items || res.domains)) || [];
					if (self.guardData) self.guardData.domainsRes = res || {};
					var isFeatOff = !!(self.guardData && self.guardData.adguard && self.guardData.adguard.feature_enabled === false);
					var box = gEl('zora-g-dom-list'), hint = gEl('zora-g-dom-hint');
					if (box) box.innerHTML = self.renderDomainChipsHtml(curDomains, q, isFeatOff);
					if (hint) hint.textContent = self.formatDomainCountHint(res || {}, curDomains, q);
				});
			}, 250);
		});

		var domAllowVal = gEl('zora-g-dom-allow-val'), domAllowAdd = gEl('zora-g-dom-allow-add');
		var submitDomAllow = function() {
			if (!domAllowAdd || domAllowAdd.disabled || (domAllowVal && domAllowVal.disabled)) return;
			var d = (domAllowVal && domAllowVal.value || '').trim(); if (!d) return;
			domAllowAdd.disabled = true;
			zrpc.callDomainAllow(d, '').then(function() { toast(zi18n.t('dom.toast_allowed', { domain: d }), 'ok'); self.renderGuard(true); })
				.catch(function(e) { domAllowAdd.disabled = false; toast(zi18n.t('dom.toast_allow_failed', { msg: (e && e.message) || '' }), 'danger'); });
		};
		if (domAllowAdd) domAllowAdd.addEventListener('click', submitDomAllow);
		if (domAllowVal) domAllowVal.addEventListener('keydown', function(ev) { if (ev.key === 'Enter') { ev.preventDefault(); submitDomAllow(); } });
		var domAllowListBox = gEl('zora-g-dom-allow-list');
		if (domAllowListBox) domAllowListBox.addEventListener('click', function(ev) {
			var btn = ev.target && ev.target.closest ? ev.target.closest('[data-del-dom-allow]') : null;
			if (!btn || btn.disabled) return;
			var d = btn.getAttribute('data-del-dom-allow'); btn.disabled = true;
			zrpc.callDomainAllowDel(d).then(function() { toast(zi18n.t('dom.toast_allow_removed', { domain: d }), 'ok'); self.renderGuard(true); })
				.catch(function(e) { btn.disabled = false; toast(zi18n.t('dom.toast_allow_del_failed', { msg: (e && e.message) || '' }), 'danger'); });
		});

		/* Sub-tabs + Policy CRUD inside Curfew Rules card */
		var curPolicies = (self.guardData && self.guardData.policies) || [];
		var polMap = {}; curPolicies.forEach(function(p) { if (p && p.id != null) polMap[String(p.id)] = p; });
		self.bodyEl.querySelectorAll('#zora-g-cr-tabs [data-cr-tab]').forEach(function(tb) {
			tb.addEventListener('click', function() {
				var t = tb.getAttribute('data-cr-tab') || 'policies';
				self.guardCrTab = t;
				self.bodyEl.querySelectorAll('#zora-g-cr-tabs [data-cr-tab]').forEach(function(b) { b.classList.toggle('is-active', b.getAttribute('data-cr-tab') === t); });
				var pp = gEl('zora-g-cr-policies'), sp = gEl('zora-g-cr-schedules');
				if (pp) pp.hidden = (t !== 'policies');
				if (sp) sp.hidden = (t !== 'schedules');
			});
		});

		var editingPolId = null, polPorts = [], polPreset = '', polSelectedGroups = [], polSelectedApps = [];
		var polQuotasRes = (self.guardData && self.guardData.quotasRes) || {};
		var polPresetGroups = resolvePresetGroups(polQuotasRes.preset_groups, polQuotasRes.app_catalog, self.guardData && self.guardData.apps);
		var polCustomGroups = asArr(polQuotasRes.app_groups).map(function(ag) {
			return {
				id: String((ag && ag.id) || '').trim(),
				name: String(zrpc.stripEmoji(ag && ag.name) || (ag && ag.name) || (ag && ag.id) || '').trim(),
				apps: asArr(ag && ag.apps).filter(Boolean)
			};
		}).filter(function(ag) { return !!ag.id; });
		var polGroupById = Object.create(null);
		polPresetGroups.forEach(function(pg) { polGroupById[pg.id] = { id: pg.id, isPreset: true, name: pg.name, apps: pg.apps }; });
		polCustomGroups.forEach(function(ag) { polGroupById[ag.id] = { id: ag.id, isPreset: false, name: ag.name, apps: ag.apps }; });
		var polAppCatalog = buildAppCatalogItems(polQuotasRes.app_catalog, self.guardData && self.guardData.apps);

		var polNameEl = gEl('zora-g-pol-name'), polBlkEl = gEl('zora-g-pol-block'), polBlkWrap = gEl('zora-g-pol-block-wrap'), polScopeEl = gEl('zora-g-pol-scope'), polActEl = gEl('zora-g-pol-action');
		var polDestsEl = gEl('zora-g-pol-dests'), polDhcpEl = gEl('zora-g-pol-dhcp'), polDnsEl = gEl('zora-g-pol-dns'), polPingEl = gEl('zora-g-pol-ping'), polLanFwdEl = gEl('zora-g-pol-lanfwd'), polLportsEl = gEl('zora-g-pol-lports');
		var polLanIsoEl = gEl('zora-g-pol-laniso'), polLimEl = gEl('zora-g-pol-limit'), polLimWrap = gEl('zora-g-pol-limit-wrap');
		var polDownEl = gEl('zora-g-pol-down'), polUpEl = gEl('zora-g-pol-up'), polCtEl = gEl('zora-g-pol-ct');
		var polAppsEl = gEl('zora-g-pol-apps'), polAppsWrap = gEl('zora-g-pol-apps-wrap');
		var polAppComboEl = gEl('zora-g-pol-app-combo'), polAppSearchEl = gEl('zora-g-pol-app-search'), polAppToggleBtn = gEl('zora-g-pol-app-toggle');
		var polAppSelEl = gEl('zora-g-pol-app-selected'), polAppMenuEl = gEl('zora-g-pol-app-menu');
		var comboOpen = false, comboActiveIdx = -1, comboHideTimer = null, comboOpenRaf = 0;

		var hasPolGroup = function(gid) { return polSelectedGroups.indexOf(String(gid || '')) !== -1; };
		var hasPolApp = function(nm) { var k = String(nm || '').toLowerCase(); return polSelectedApps.some(function(a) { return a.toLowerCase() === k; }); };
		var renderPolSelectedChips, renderPolComboMenu, setComboOpen;
		var togglePolGroup = function(gid) {
			var id = String(gid || '').trim(); if (!id) return;
			if (hasPolGroup(id)) polSelectedGroups = polSelectedGroups.filter(function(x) { return x !== id; });
			else polSelectedGroups.push(id);
			renderPolSelectedChips();
			if (comboOpen) renderPolComboMenu();
		};
		var togglePolApp = function(nm) {
			var t = String(nm || '').trim(); if (!t) return;
			var k = t.toLowerCase();
			if (hasPolApp(t)) polSelectedApps = polSelectedApps.filter(function(a) { return a.toLowerCase() !== k; });
			else polSelectedApps.push(t);
			renderPolSelectedChips();
			if (comboOpen) renderPolComboMenu();
		};
		var syncComboActiveOption = function(scrollInto) {
			if (!polAppMenuEl) return;
			var opts = polAppMenuEl.querySelectorAll('[role="option"]');
			if (!opts.length) { comboActiveIdx = -1; return; }
			if (comboActiveIdx >= opts.length) comboActiveIdx = opts.length - 1;
			opts.forEach(function(el, i) {
				var on = i === comboActiveIdx;
				el.classList.toggle('is-active', on);
				if (on && scrollInto && typeof el.scrollIntoView === 'function') {
					try { el.scrollIntoView({ block: 'nearest' }); } catch (e) {}
				}
			});
		};
		renderPolSelectedChips = function() {
			if (!polAppSelEl) return;
			var grpChips = polSelectedGroups.map(function(gid) {
				var meta = polGroupById[gid];
				var gName = meta ? meta.name : gid;
				var cnt = meta ? meta.apps.length : 0;
				var tip = (meta && meta.apps.length) ? meta.apps.slice(0, 12).join(', ') : gName;
				return '<span class="z-chip is-grp" title="' + esc(tip) + '">' +
					CHIP_LAYERS_SVG +
					'<span>' + esc(gName) + '</span>' +
					(cnt > 0 ? '<span class="z-chip-cnt tabular">' + cnt + '</span>' : '') +
					'<button type="button" class="zora-chip-x" data-pol-gdel="' + esc(gid) + '" aria-label="' + esc(L('移除', 'Remove')) + '">×</button></span>';
			}).join('');
			var appChips = polSelectedApps.map(function(nm, idx) {
				return '<span class="z-chip"><span>' + esc(nm) + '</span><button type="button" class="zora-chip-x" data-pol-adel="' + idx + '" aria-label="' + esc(L('移除', 'Remove')) + '">×</button></span>';
			}).join('');
			polAppSelEl.innerHTML = grpChips + appChips;
			polAppSelEl.querySelectorAll('[data-pol-gdel]').forEach(function(b) {
				b.addEventListener('click', function() {
					var gid = b.getAttribute('data-pol-gdel');
					polSelectedGroups = polSelectedGroups.filter(function(x) { return x !== gid; });
					renderPolSelectedChips();
					if (comboOpen) renderPolComboMenu();
				});
			});
			polAppSelEl.querySelectorAll('[data-pol-adel]').forEach(function(b) {
				b.addEventListener('click', function() {
					polSelectedApps.splice(Number(b.getAttribute('data-pol-adel')), 1);
					renderPolSelectedChips();
					if (comboOpen) renderPolComboMenu();
				});
			});
		};
		renderPolComboMenu = function() {
			if (!polAppMenuEl) return;
			var rawQ = String((polAppSearchEl && polAppSearchEl.value) || '').trim();
			var q = rawQ.toLowerCase();
			var matchGroup = function(grp) {
				if (!q) return true;
				var hay = (String(grp.name || '') + ' ' + String(grp.zh || '') + ' ' + String(grp.en || '') + ' ' + String(grp.key || '') + ' ' + String(grp.id || '')).toLowerCase();
				if (hay.indexOf(q) !== -1) return true;
				return asArr(grp.apps).some(function(a) { return String(a || '').toLowerCase().indexOf(q) !== -1; });
			};
			var presetMatches = polPresetGroups.filter(matchGroup);
			var customMatches = polCustomGroups.filter(matchGroup);
			var appMatches = polAppCatalog.filter(function(it) {
				if (!q) return true;
				var catLbl = fmtAppCat(it.cls).toLowerCase();
				return it.name.toLowerCase().indexOf(q) !== -1 || it.cls.indexOf(q) !== -1 || (catLbl && catLbl.indexOf(q) !== -1);
			});
			if (q) {
				appMatches.sort(function(x, y) {
					var xl = x.name.toLowerCase(), yl = y.name.toLowerCase();
					var xs = (xl === q ? 0 : (xl.indexOf(q) === 0 ? 1 : 2));
					var ys = (yl === q ? 0 : (yl.indexOf(q) === 0 ? 1 : 2));
					return xs - ys;
				});
			}
			appMatches = appMatches.slice(0, 40);

			var html = '';
			if (presetMatches.length) {
				html += '<div class="zora-app-combo-sec">' + esc(L('预设应用组', 'Preset Groups')) + '</div>';
				html += presetMatches.map(function(pg) {
					var sel = hasPolGroup(pg.id);
					var sample = pg.apps.slice(0, 3).join(', ') + (pg.apps.length > 3 ? '…' : '');
					return '<button type="button" class="zora-app-combo-opt is-grp' + (sel ? ' is-selected' : '') + '" role="option" aria-selected="' + (sel ? 'true' : 'false') + '" data-pol-grp="' + esc(pg.id) + '">' +
						'<span class="zora-app-combo-main">' +
							'<span class="zora-app-combo-name">' + esc(pg.name) + '</span>' +
							'<span class="zora-app-combo-pill tabular">' + pg.apps.length + '</span>' +
							(sample ? '<span class="zora-app-combo-sample">' + esc(sample) + '</span>' : '') +
						'</span>' +
						'<span class="zora-app-combo-chk" aria-hidden="true">' + (sel ? COMBO_CHECK_SVG : '') + '</span>' +
					'</button>';
				}).join('');
			}
			if (customMatches.length || !polCustomGroups.length) {
				html += '<div class="zora-app-combo-sec">' + esc(L('自定义应用组', 'Custom Groups')) + '</div>';
				if (customMatches.length) {
					html += customMatches.map(function(ag) {
						var sel = hasPolGroup(ag.id);
						var sample = ag.apps.slice(0, 3).join(', ') + (ag.apps.length > 3 ? '…' : '');
						return '<button type="button" class="zora-app-combo-opt is-grp' + (sel ? ' is-selected' : '') + '" role="option" aria-selected="' + (sel ? 'true' : 'false') + '" data-pol-grp="' + esc(ag.id) + '">' +
							'<span class="zora-app-combo-main">' +
								'<span class="zora-app-combo-name">' + esc(ag.name) + '</span>' +
								'<span class="zora-app-combo-pill tabular">' + ag.apps.length + '</span>' +
								(sample ? '<span class="zora-app-combo-sample">' + esc(sample) + '</span>' : '') +
							'</span>' +
							'<span class="zora-app-combo-chk" aria-hidden="true">' + (sel ? COMBO_CHECK_SVG : '') + '</span>' +
						'</button>';
					}).join('');
				} else {
					html += '<div class="zora-app-combo-empty-row">' +
						'<span class="zora-muted-note">' + esc(L('尚未创建自定义应用组', 'No custom app groups yet')) + '</span>' +
						'<button type="button" class="zora-app-combo-link" data-pol-goto-ag="1">' + esc(L('去流控新建应用组 →', 'Create in QoS →')) + '</button>' +
					'</div>';
				}
			}
			if (appMatches.length) {
				html += '<div class="zora-app-combo-sec">' + esc(L('单个应用', 'Individual Apps')) + '</div>';
				html += appMatches.map(function(it) {
					var sel = hasPolApp(it.name);
					var catLbl = fmtAppCat(it.cls);
					return '<button type="button" class="zora-app-combo-opt' + (sel ? ' is-selected' : '') + '" role="option" aria-selected="' + (sel ? 'true' : 'false') + '" data-pol-app="' + esc(it.name) + '">' +
						'<span class="zora-app-combo-main">' +
							'<span class="zora-app-combo-name">' + esc(it.name) + '</span>' +
							(catLbl ? '<span class="zora-app-combo-pill">' + esc(catLbl) + '</span>' : '') +
						'</span>' +
						'<span class="zora-app-combo-chk" aria-hidden="true">' + (sel ? COMBO_CHECK_SVG : '') + '</span>' +
					'</button>';
				}).join('');
			}
			var exactMatch = rawQ && (polAppCatalog.some(function(it) { return it.name.toLowerCase() === q; }) || hasPolApp(rawQ));
			if (rawQ && !exactMatch) {
				html += '<button type="button" class="zora-app-combo-opt is-custom" role="option" aria-selected="false" data-pol-custom="' + esc(rawQ) + '">' +
					'<span class="zora-app-combo-main">' + COMBO_PLUS_SVG + '<span class="zora-app-combo-name">' + esc(L('直接添加应用「' + rawQ + '」', 'Add custom app "' + rawQ + '"')) + '</span></span>' +
				'</button>';
			}
			if (!html) {
				html = '<div class="zora-app-combo-empty-row"><span class="zora-muted-note">' + esc(L('无匹配应用', 'No matching apps')) + '</span></div>';
			}
			polAppMenuEl.innerHTML = html;
			syncComboActiveOption(false);
		};
		setComboOpen = function(next) {
			var open = !!next;
			var wasOpen = comboOpen;
			comboOpen = open;
			if (comboHideTimer) { clearTimeout(comboHideTimer); comboHideTimer = null; }
			if (comboOpenRaf) { try { cancelAnimationFrame(comboOpenRaf); } catch (e) {} comboOpenRaf = 0; }
			if (polAppComboEl) polAppComboEl.classList.toggle('is-open', open);
			if (polAppSearchEl) polAppSearchEl.setAttribute('aria-expanded', open ? 'true' : 'false');
			if (!polAppMenuEl) return;
			if (open) {
				renderPolComboMenu();
				if (wasOpen && !polAppMenuEl.hidden && polAppMenuEl.classList.contains('is-open')) return;
				polAppMenuEl.hidden = false;
				if (dom.prefersReducedMotion()) {
					polAppMenuEl.classList.add('is-open');
				} else {
					polAppMenuEl.classList.remove('is-open');
					void polAppMenuEl.offsetHeight;
					comboOpenRaf = requestAnimationFrame(function() {
						comboOpenRaf = 0;
						if (comboOpen && polAppMenuEl) polAppMenuEl.classList.add('is-open');
					});
				}
			} else {
				comboActiveIdx = -1;
				polAppMenuEl.classList.remove('is-open');
				if (dom.prefersReducedMotion() || polAppMenuEl.hidden) {
					polAppMenuEl.hidden = true;
				} else {
					var done = false;
					var finishHide = function() {
						if (done) return;
						done = true;
						if (comboHideTimer) { clearTimeout(comboHideTimer); comboHideTimer = null; }
						if (!comboOpen && polAppMenuEl) polAppMenuEl.hidden = true;
					};
					polAppMenuEl.addEventListener('transitionend', function onEnd(te) {
						if (te.target !== polAppMenuEl) return;
						polAppMenuEl.removeEventListener('transitionend', onEnd);
						finishHide();
					});
					comboHideTimer = setTimeout(finishHide, 190);
				}
			}
		};
		if (polAppMenuEl) {
			polAppMenuEl.addEventListener('mousedown', function(ev) { ev.preventDefault(); });
			polAppMenuEl.addEventListener('click', function(ev) {
				var t = ev.target;
				if (!t || !t.closest) return;
				var gotoBtn = t.closest('[data-pol-goto-ag]');
				if (gotoBtn) {
					ev.preventDefault();
					setComboOpen(false);
					window._zoraSettingsAnchor = { id: 'zora-qos-appgroups-card' };
					self.switchSection('qos');
					return;
				}
				var grpOpt = t.closest('[data-pol-grp]');
				if (grpOpt) {
					ev.preventDefault();
					togglePolGroup(grpOpt.getAttribute('data-pol-grp'));
					return;
				}
				var appOpt = t.closest('[data-pol-app]');
				if (appOpt) {
					ev.preventDefault();
					togglePolApp(appOpt.getAttribute('data-pol-app'));
					return;
				}
				var custOpt = t.closest('[data-pol-custom]');
				if (custOpt) {
					ev.preventDefault();
					var val = String(custOpt.getAttribute('data-pol-custom') || '').trim();
					if (val && !hasPolApp(val)) polSelectedApps.push(val);
					if (polAppSearchEl) polAppSearchEl.value = '';
					comboActiveIdx = -1;
					renderPolSelectedChips();
					renderPolComboMenu();
				}
			});
		}
		if (polAppToggleBtn) {
			polAppToggleBtn.addEventListener('mousedown', function(ev) { ev.preventDefault(); });
			polAppToggleBtn.addEventListener('click', function(ev) {
				ev.preventDefault();
				var next = !comboOpen;
				setComboOpen(next);
				if (next && polAppSearchEl) { try { polAppSearchEl.focus(); } catch (e) {} }
			});
		}
		if (polAppSearchEl) {
			polAppSearchEl.addEventListener('focus', function() { setComboOpen(true); });
			polAppSearchEl.addEventListener('click', function() { if (!comboOpen) setComboOpen(true); });
			polAppSearchEl.addEventListener('input', function() {
				comboActiveIdx = -1;
				setComboOpen(true);
			});
			polAppSearchEl.addEventListener('keydown', function(ev) {
				if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
					ev.preventDefault();
					if (!comboOpen) setComboOpen(true);
					var opts = polAppMenuEl ? polAppMenuEl.querySelectorAll('[role="option"]') : [];
					if (!opts.length) return;
					if (ev.key === 'ArrowDown') comboActiveIdx = (comboActiveIdx + 1) % opts.length;
					else comboActiveIdx = (comboActiveIdx <= 0) ? (opts.length - 1) : (comboActiveIdx - 1);
					syncComboActiveOption(true);
					return;
				}
				if (ev.key === 'Enter') {
					ev.preventDefault();
					if (comboOpen && polAppMenuEl && comboActiveIdx >= 0) {
						var opts2 = polAppMenuEl.querySelectorAll('[role="option"]');
						if (opts2[comboActiveIdx]) { opts2[comboActiveIdx].click(); return; }
					}
					var raw = String(polAppSearchEl.value || '').trim();
					if (raw) {
						raw.split(/[,，;\n]+/).forEach(function(t) { var s = t.trim(); if (s && !hasPolApp(s)) polSelectedApps.push(s); });
						polAppSearchEl.value = '';
						comboActiveIdx = -1;
						renderPolSelectedChips();
						if (comboOpen) renderPolComboMenu();
					}
					return;
				}
				if (ev.key === 'Escape') {
					if (document.querySelector && document.querySelector('.zora-cselect-menu.is-open')) return;
					if (comboOpen) {
						ev.preventDefault();
						ev.stopPropagation();
						setComboOpen(false);
					}
				}
			});
		}
		self._onGuardComboDocDown = function(ev) {
			if (!polAppComboEl || !polAppComboEl.isConnected) {
				try { document.removeEventListener('pointerdown', self._onGuardComboDocDown, true); } catch (e) {}
				self._onGuardComboDocDown = null;
				return;
			}
			if (!comboOpen) return;
			var t = ev && ev.target;
			if (t && t.closest && (t.closest('#zora-g-pol-app-combo') || t.closest('.zora-cselect-menu'))) return;
			setComboOpen(false);
		};
		try { document.addEventListener('pointerdown', self._onGuardComboDocDown, true); } catch (e) {}

		var polPortsEl = gEl('zora-g-pol-ports'), polPortsWrap = gEl('zora-g-pol-ports-wrap'), polPChips = gEl('zora-g-pol-p-chips');
		var polSaveBtn = gEl('zora-g-pol-save'), polCancelBtn = gEl('zora-g-pol-cancel'), polAdvEl = gEl('zora-g-pol-adv');
		var syncPolVis = function() {
			var bOn = !!(polBlkEl && polBlkEl.checked);
			if (polBlkWrap) polBlkWrap.hidden = !bOn;
			if (polScopeEl) polScopeEl.hidden = !bOn;
			if (polActEl) polActEl.hidden = !bOn;
			if (polAdvEl) polAdvEl.hidden = !bOn;
			if (polLimWrap) polLimWrap.hidden = !(polLimEl && polLimEl.checked);
			if (polAppsWrap) {
				var appsOn = !!(polAppsEl && polAppsEl.checked);
				polAppsWrap.hidden = !appsOn;
				if (!appsOn && comboOpen) setComboOpen(false);
			}
			if (polPortsWrap) polPortsWrap.hidden = !(polPortsEl && polPortsEl.checked);
		};
		var renderPolPortChips = function() {
			if (!polPChips) return;
			polPChips.innerHTML = polPorts.map(function(pt, idx) {
				return '<span class="z-chip mono"><span>' + esc(String(pt.proto || 'tcp').toUpperCase() + '/' + pt.port + ' · ' + pt.direction) + '</span>' +
					'<button type="button" class="zora-chip-x" data-pol-pdel="' + idx + '" aria-label="' + esc(L('移除', 'Remove')) + '">×</button></span>';
			}).join('');
			polPChips.querySelectorAll('[data-pol-pdel]').forEach(function(b) {
				b.addEventListener('click', function() { polPorts.splice(Number(b.getAttribute('data-pol-pdel')), 1); renderPolPortChips(); });
			});
		};
		var syncChipPill = function(cb) { var lb = cb && cb.closest ? cb.closest('label') : null; if (lb) lb.classList.toggle('is-on', !!cb.checked); };
		[polBlkEl, polLimEl, polAppsEl, polPortsEl].forEach(function(el) { if (el) el.addEventListener('change', syncPolVis); });
		[polDhcpEl, polDnsEl, polPingEl, polLanFwdEl].forEach(function(el) { if (el) el.addEventListener('change', function() { syncChipPill(el); }); });
		var polPAdd = gEl('zora-g-pol-p-add');
		if (polPAdd) polPAdd.addEventListener('click', function() {
			var pr = String(gVal('zora-g-pol-p-port') || '').trim();
			if (!/^\d{1,5}(\s*-\s*\d{1,5})?$/.test(pr)) { toast(zi18n.t('gc.port_invalid'), 'warn'); return; }
			polPorts.push({ port: pr.replace(/\s+/g, ''), proto: gVal('zora-g-pol-p-proto') || 'tcp', direction: gVal('zora-g-pol-p-dir') || 'forward', note: '' });
			var pInp = gEl('zora-g-pol-p-port'); if (pInp) pInp.value = '';
			renderPolPortChips();
		});
		var setPolEdit = function(p) {
			setComboOpen(false);
			if (p) {
				editingPolId = String(p.id);
				polPreset = p.preset || '';
				if (polNameEl) polNameEl.value = p.name || '';
				if (polBlkEl) polBlkEl.checked = !!p.block;
				if (polScopeEl) polScopeEl.value = p.block_scope || 'wan_only';
				if (polActEl) polActEl.value = p.block_action || 'reject';
				if (polDestsEl) polDestsEl.value = asArr(p.allow_dests).join(', ');
				if (polDhcpEl) { polDhcpEl.checked = p.allow_dhcp !== false; syncChipPill(polDhcpEl); }
				if (polDnsEl) { polDnsEl.checked = p.allow_dns !== false; syncChipPill(polDnsEl); }
				if (polPingEl) { polPingEl.checked = p.allow_ping !== false; syncChipPill(polPingEl); }
				if (polLanFwdEl) { polLanFwdEl.checked = p.allow_lan_fwd !== false; syncChipPill(polLanFwdEl); }
				if (polLportsEl) polLportsEl.value = p.allow_local_ports || '';
				if (polLanIsoEl) polLanIsoEl.checked = !!p.lan_isolate;
				var sl = p.soft_limit || {};
				var hasSl = !!(Number(sl.down_mbps) > 0 || Number(sl.up_mbps) > 0 || Number(sl.ct_limit) > 0);
				if (polLimEl) polLimEl.checked = hasSl;
				if (polDownEl) polDownEl.value = Number(sl.down_mbps) > 0 ? String(sl.down_mbps) : '';
				if (polUpEl) polUpEl.value = Number(sl.up_mbps) > 0 ? String(sl.up_mbps) : '';
				if (polCtEl) polCtEl.value = Number(sl.ct_limit) > 0 ? String(sl.ct_limit) : '';
				var bGrps = asArr(p.blocked_app_groups).filter(Boolean);
				var apps = asArr(p.blocked_apps).filter(Boolean);
				polSelectedGroups = bGrps.slice();
				polSelectedApps = apps.slice();
				if (polAppsEl) polAppsEl.checked = (bGrps.length > 0 || apps.length > 0);
				if (polAppSearchEl) polAppSearchEl.value = '';
				polPorts = asArr(p.ports).map(function(x) { return { port: String(x.port || ''), proto: x.proto || 'tcp', direction: x.direction || 'forward', note: x.note || '' }; });
				if (polPortsEl) polPortsEl.checked = polPorts.length > 0;
				if (polSaveBtn) polSaveBtn.textContent = L('保存修改', 'Save Changes');
				if (polCancelBtn) polCancelBtn.hidden = false;
			} else {
				editingPolId = null; polPreset = ''; polPorts = []; polSelectedGroups = []; polSelectedApps = [];
				if (polNameEl) polNameEl.value = '';
				if (polBlkEl) polBlkEl.checked = true;
				if (polScopeEl) polScopeEl.value = 'wan_only';
				if (polActEl) polActEl.value = 'reject';
				if (polDestsEl) polDestsEl.value = '';
				[polDhcpEl, polDnsEl, polPingEl, polLanFwdEl].forEach(function(cb) { if (cb) { cb.checked = true; syncChipPill(cb); } });
				if (polLportsEl) polLportsEl.value = '';
				if (polLanIsoEl) polLanIsoEl.checked = false;
				if (polLimEl) polLimEl.checked = false;
				if (polDownEl) polDownEl.value = ''; if (polUpEl) polUpEl.value = ''; if (polCtEl) polCtEl.value = '';
				if (polAppsEl) polAppsEl.checked = false; if (polAppSearchEl) polAppSearchEl.value = '';
				if (polPortsEl) polPortsEl.checked = false;
				if (polSaveBtn) polSaveBtn.textContent = zi18n.t('gc.pol_add_btn');
				if (polCancelBtn) polCancelBtn.hidden = true;
			}
			renderPolPortChips();
			renderPolSelectedChips();
			syncPolVis();
		};
		renderPolSelectedChips();
		syncPolVis();
		self.bodyEl.querySelectorAll('#zora-g-pol-presets [data-pol-preset]').forEach(function(pb) {
			pb.addEventListener('click', function() {
				var k = pb.getAttribute('data-pol-preset');
				setPolEdit(null); polPreset = k;
				if (k === 'kids') {
					if (polNameEl) polNameEl.value = zi18n.t('gc.preset_kids');
					if (polBlkEl) polBlkEl.checked = true; if (polScopeEl) polScopeEl.value = 'wan_only'; if (polActEl) polActEl.value = 'reject';
					if (polLimEl) polLimEl.checked = true; if (polDownEl) polDownEl.value = '5'; if (polUpEl) polUpEl.value = '2';
				} else if (k === 'iot') {
					if (polNameEl) polNameEl.value = zi18n.t('gc.preset_iot');
					if (polBlkEl) polBlkEl.checked = true; if (polScopeEl) polScopeEl.value = 'infra_only'; if (polActEl) polActEl.value = 'drop';
					if (polLportsEl) polLportsEl.value = '8123, 1883'; if (polAdvEl) polAdvEl.open = true;
				} else if (k === 'guest') {
					if (polNameEl) polNameEl.value = L('访客隔离', 'Guest Isolation');
					if (polBlkEl) polBlkEl.checked = false; if (polLanIsoEl) polLanIsoEl.checked = true;
					if (polLimEl) polLimEl.checked = true; if (polDownEl) polDownEl.value = '20'; if (polUpEl) polUpEl.value = '10';
				} else if (k === 'isolate') {
					if (polNameEl) polNameEl.value = zi18n.t('gc.preset_isolate');
					if (polBlkEl) polBlkEl.checked = true; if (polScopeEl) polScopeEl.value = 'full_isolate'; if (polActEl) polActEl.value = 'drop';
					[polDhcpEl, polDnsEl, polPingEl, polLanFwdEl].forEach(function(cb) { if (cb) { cb.checked = false; syncChipPill(cb); } });
				}
				syncPolVis();
			});
		});
		if (polCancelBtn) polCancelBtn.addEventListener('click', function() { setPolEdit(null); });
		if (polSaveBtn) polSaveBtn.addEventListener('click', function() {
			var nm = String(polNameEl && polNameEl.value || '').trim();
			if (!nm) { toast(L('请填写策略名称', 'Enter a policy name'), 'warn'); return; }
			var bOn = !!(polBlkEl && polBlkEl.checked), isoOn = !!(polLanIsoEl && polLanIsoEl.checked);
			var limOn = !!(polLimEl && polLimEl.checked), appOn = !!(polAppsEl && polAppsEl.checked), ptOn = !!(polPortsEl && polPortsEl.checked);
			var dv = limOn ? (parseFloat(polDownEl && polDownEl.value || '') || 0) : 0;
			var uv = limOn ? (parseFloat(polUpEl && polUpEl.value || '') || 0) : 0;
			var cv = limOn ? (parseInt(polCtEl && polCtEl.value || '', 10) || 0) : 0;
			var appGroups = appOn ? polSelectedGroups.slice() : [];
			var apps = appOn ? polSelectedApps.slice() : [];
			var pts = ptOn ? polPorts.slice() : [];
			var hasLim = dv > 0 || uv > 0 || cv > 0;
			if (!bOn && !isoOn && !hasLim && !appGroups.length && !apps.length && !pts.length) { toast(zi18n.t('gc.pol_none_err'), 'warn'); return; }
			var payload = {
				name: nm, preset: polPreset || '', block: bOn,
				block_scope: polScopeEl ? polScopeEl.value : 'wan_only',
				block_action: polActEl ? polActEl.value : 'reject',
				allow_dhcp: !!(polDhcpEl && polDhcpEl.checked), allow_dns: !!(polDnsEl && polDnsEl.checked),
				allow_ping: !!(polPingEl && polPingEl.checked), allow_lan_fwd: !!(polLanFwdEl && polLanFwdEl.checked),
				allow_local_ports: String(polLportsEl && polLportsEl.value || '').trim(),
				allow_dests: String(polDestsEl && polDestsEl.value || '').split(/[,，;\s]+/).map(function(s) { return s.trim(); }).filter(Boolean),
				lan_isolate: isoOn,
				soft_limit: hasLim ? { down_mbps: Math.max(0, dv), up_mbps: Math.max(0, uv), ct_limit: Math.max(0, cv) } : null,
				blocked_app_groups: appGroups, blocked_apps: apps, ports: pts
			};
			var pJson = JSON.stringify(payload), eid = editingPolId;
			runBtn(polSaveBtn, function() {
				return eid ? zrpc.callPolicySet(eid, pJson, nm) : zrpc.callPolicyAdd(pJson, nm);
			}, function() {
				editingPolId = null; toast(zi18n.t('gc.pol_saved'), 'ok'); self.renderGuard(true);
			}, L('保存失败', 'Save failed'), true);
		});
		self.bodyEl.querySelectorAll('[data-edit-pol]').forEach(function(b) {
			b.addEventListener('click', function() {
				var p = polMap[String(b.getAttribute('data-edit-pol'))]; if (p) setPolEdit(p);
			});
		});
		self.bodyEl.querySelectorAll('[data-del-pol]').forEach(function(b) {
			b.addEventListener('click', function() {
				var pid = b.getAttribute('data-del-pol');
				runBtn(b, function() { return zrpc.callPolicyDel(pid); }, function() {
					toast(zi18n.t('gc.pol_deleted'), 'ok'); self.renderGuard(true);
				}, L('删除失败', 'Delete failed'), true);
			});
		});

		var editingSchedId = null, schedMap = {}, schedMode = 'weekly';
		curScheds.forEach(function(r) { if (r && r.id != null) schedMap[String(r.id)] = r; });
		var schAdd = gEl('zora-g-sch-add'), schCancel = gEl('zora-g-sch-cancel'), schName = gEl('zora-g-sch-name');
		var schStart = gEl('zora-g-sch-start'), schStop = gEl('zora-g-sch-stop');
		var schStartAt = gEl('zora-g-sch-start-at'), schEndAt = gEl('zora-g-sch-end-at');
		var readMonthDays = function() {
			var out = [];
			self.bodyEl.querySelectorAll('#zora-g-sch-month-days [data-mday].is-on').forEach(function(b) { out.push(Number(b.getAttribute('data-mday'))); });
			return out.filter(function(n) { return isFinite(n) && n >= 1 && n <= 31; }).sort(function(a, b) { return a - b; });
		};
		var syncMonthPresetState = function() {
			var md = readMonthDays().join(',');
			self.bodyEl.querySelectorAll('[data-sch-month-preset]').forEach(function(b) {
				var k = b.getAttribute('data-sch-month-preset') || '';
				var target = k === '28-31' ? '28,29,30,31' : String(Number(k));
				var on = md === target;
				b.classList.toggle('is-active', on);
				b.setAttribute('aria-pressed', on ? 'true' : 'false');
			});
		};
		var writeMonthDays = function(raw) {
			var set = {};
			var src = Array.isArray(raw) ? raw : String(raw == null ? '' : raw).split(/[^0-9]+/);
			src.forEach(function(v) { var n = Number(v); if (isFinite(n) && Math.floor(n) === n && n >= 1 && n <= 31) set[n] = true; });
			self.bodyEl.querySelectorAll('#zora-g-sch-month-days [data-mday]').forEach(function(b) {
				var on = !!set[Number(b.getAttribute('data-mday'))];
				b.classList.toggle('is-on', on);
				b.setAttribute('aria-pressed', on ? 'true' : 'false');
			});
			syncMonthPresetState();
		};
		var writeDays = function(raw) {
			var set = {};
			var src = Array.isArray(raw) ? raw : String(raw == null ? '' : raw).split(/[^0-9]+/);
			src.forEach(function(v) { var n = Number(v); if (isFinite(n) && Math.floor(n) === n && n >= 0 && n <= 6) set[n] = true; });
			self.bodyEl.querySelectorAll('#zora-g-sch-days [data-day]').forEach(function(b) {
				var on = !!set[Number(b.getAttribute('data-day'))];
				b.classList.toggle('is-on', on);
				b.setAttribute('aria-pressed', on ? 'true' : 'false');
			});
		};
		var pad2n = function(n) { return (n < 10 ? '0' : '') + n; };
		var dateToDtInput = function(d) { return d.getFullYear() + '-' + pad2n(d.getMonth() + 1) + '-' + pad2n(d.getDate()) + 'T' + pad2n(d.getHours()) + ':' + pad2n(d.getMinutes()); };
		var tsToDtInput = function(ts) { var n = Number(ts); if (!n) return ''; return dateToDtInput(new Date(n * 1000)); };
		var setDefaultOnceRange = function() {
			var nowMs = Date.now();
			if (schStartAt && !schStartAt.value) schStartAt.value = dateToDtInput(new Date(nowMs + 10 * 60 * 1000));
			if (schEndAt && !schEndAt.value) schEndAt.value = dateToDtInput(new Date(nowMs + 2 * 60 * 60 * 1000));
		};
		var syncTimeTrackValues = function() {
			if (schStart) { schStart.dispatchEvent(new Event('blur')); schStart.dispatchEvent(new Event('change', { bubbles: true })); }
			if (schStop) { schStop.dispatchEvent(new Event('blur')); schStop.dispatchEvent(new Event('change', { bubbles: true })); }
		};
		var applySchedMode = function(mode) {
			schedMode = (mode === 'monthly' || mode === 'once') ? mode : 'weekly';
			self.bodyEl.querySelectorAll('#zora-g-sch-mode [data-sch-mode]').forEach(function(b) {
				var on = b.getAttribute('data-sch-mode') === schedMode;
				b.classList.toggle('is-active', on);
				b.setAttribute('aria-pressed', on ? 'true' : 'false');
			});
			self.bodyEl.querySelectorAll('[data-sch-panel]').forEach(function(p) {
				p.hidden = p.getAttribute('data-sch-panel') !== schedMode;
			});
			var timeWrap = gEl('zora-g-sch-time-wrap');
			if (timeWrap) timeWrap.hidden = (schedMode === 'once');
			if (schedMode === 'monthly' && !readMonthDays().length) writeMonthDays([1]);
			if (schedMode === 'once') setDefaultOnceRange();
		};
		this.bodyEl.querySelectorAll('#zora-g-sch-mode [data-sch-mode]').forEach(function(btn) {
			btn.addEventListener('click', function() { applySchedMode(btn.getAttribute('data-sch-mode')); });
		});
		this.bodyEl.querySelectorAll('#zora-g-sch-days [data-day]').forEach(function(btn) {
			btn.addEventListener('click', function() { var next = !btn.classList.contains('is-on'); btn.classList.toggle('is-on', next); btn.setAttribute('aria-pressed', next ? 'true' : 'false'); });
		});
		this.bodyEl.querySelectorAll('#zora-g-sch-month-days [data-mday]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var next = !btn.classList.contains('is-on');
				btn.classList.toggle('is-on', next);
				btn.setAttribute('aria-pressed', next ? 'true' : 'false');
				syncMonthPresetState();
			});
		});
		this.bodyEl.querySelectorAll('[data-sch-month-preset]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var raw = btn.getAttribute('data-sch-month-preset') || '';
				var days = raw === '28-31' ? [28, 29, 30, 31] : [Number(raw)].filter(function(n) { return isFinite(n) && n >= 1 && n <= 31; });
				writeMonthDays(days);
			});
		});
		var setSchedEditMode = function(rule) {
			if (rule) {
				editingSchedId = String(rule.id);
				var mode = (rule.mode === 'monthly' || rule.mode === 'once') ? rule.mode : 'weekly';
				if (schName) schName.value = zrpc.stripEmoji(rule.name) || rule.name || '';
				if (schStart) schStart.value = rule.start || '23:00';
				if (schStop) schStop.value = rule.stop || '07:00';
				syncTimeTrackValues();
				writeDays(rule.days);
				writeMonthDays(rule.month_days);
				if (schStartAt) schStartAt.value = rule.start_at ? String(rule.start_at).trim().replace(' ', 'T').slice(0, 16) : tsToDtInput(rule.start_ts);
				if (schEndAt) schEndAt.value = rule.end_at ? String(rule.end_at).trim().replace(' ', 'T').slice(0, 16) : tsToDtInput(rule.end_ts);
				applySchedMode(mode);
				if (schAdd) schAdd.textContent = L('保存修改', 'Save Changes');
				if (schCancel) schCancel.hidden = false;
				self.bodyEl.querySelectorAll('[data-sch-row]').forEach(function(row) {
					row.classList.toggle('is-editing', row.getAttribute('data-sch-row') === editingSchedId);
				});
				if (schName) {
					try { schName.focus({ preventScroll: true }); } catch (e) { try { schName.focus(); } catch (e2) {} }
				}
			} else {
				editingSchedId = null;
				if (schName) schName.value = '';
				if (schStart) schStart.value = '23:00';
				if (schStop) schStop.value = '07:00';
				syncTimeTrackValues();
				writeDays([0, 1, 2, 3, 4, 5, 6]);
				writeMonthDays([]);
				if (schStartAt) schStartAt.value = '';
				if (schEndAt) schEndAt.value = '';
				applySchedMode('weekly');
				if (schAdd) schAdd.textContent = L('添加定时', 'Add Schedule');
				if (schCancel) schCancel.hidden = true;
				self.bodyEl.querySelectorAll('[data-sch-row]').forEach(function(row) {
					row.classList.remove('is-editing');
				});
			}
		};
		var submitSched = function() {
			if (!schAdd) return;
			var name = (schName && schName.value || '').trim(), mode = schedMode || 'weekly';
			var st = '', sp = '', daysStr = '', monthStr = '', startAt = '', endAt = '';
			if (mode === 'once') {
				startAt = (schStartAt && schStartAt.value || '').trim();
				endAt = (schEndAt && schEndAt.value || '').trim();
				if (!startAt || !endAt) { toast(L('请填写开始和结束时间', 'Enter both start and end times'), 'warn'); return; }
				if (endAt <= startAt) { toast(L('结束时间必须晚于开始时间', 'End time must be after start time'), 'warn'); return; }
			} else {
				st = gVal('zora-g-sch-start'); sp = gVal('zora-g-sch-stop');
				if (!st || !sp || st === sp) { toast(L('请设置不同的起止时间', 'Start and end time must differ'), 'warn'); return; }
				if (mode === 'monthly') {
					var md = readMonthDays();
					if (!md.length) { toast(L('请至少选择一个每月日期', 'Select at least one day of month'), 'warn'); return; }
					monthStr = md.join(',');
				} else {
					var days = [];
					self.bodyEl.querySelectorAll('#zora-g-sch-days [data-day].is-on').forEach(function(b) { days.push(b.getAttribute('data-day')); });
					if (!days.length) { toast(L('请至少选择一天', 'Select at least one day'), 'warn'); return; }
					daysStr = days.join(',');
				}
			}
			var editId = editingSchedId;
			if (editId) {
				runBtn(schAdd, function() { return zrpc.callSchedSet(editId, daysStr, st, sp, name, mode, monthStr, startAt, endAt, '', ''); }, function() {
					editingSchedId = null;
					toast(L('定时规则已更新', 'Schedule updated'), 'ok');
					self.renderGuard(true);
				}, L('更新失败', 'Update failed'), true);
			} else {
				runBtn(schAdd, function() { return zrpc.callSchedAdd('', daysStr, st, sp, name, mode, monthStr, startAt, endAt, '', ''); }, function() {
					toast(L('定时规则已添加', 'Schedule added'), 'ok');
					self.renderGuard(true);
				}, L('添加失败', 'Add failed'), true);
			}
		};
		if (schAdd) schAdd.addEventListener('click', submitSched);
		if (schCancel) schCancel.addEventListener('click', function() { setSchedEditMode(null); });
		if (schName) schName.addEventListener('keydown', function(ev) {
			if (ev.key === 'Enter') { ev.preventDefault(); submitSched(); }
			else if (ev.key === 'Escape' && editingSchedId) { ev.preventDefault(); setSchedEditMode(null); }
		});
		this.bodyEl.querySelectorAll('[data-edit-sch]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var rule = schedMap[String(btn.getAttribute('data-edit-sch'))];
				if (rule) setSchedEditMode(rule);
			});
		});
		this.bodyEl.querySelectorAll('[data-del-sch]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var id = btn.getAttribute('data-del-sch');
				runBtn(btn, function() { return zrpc.callSchedDel(id); }, function() {
					if (editingSchedId && String(editingSchedId) === String(id)) editingSchedId = null;
					toast(L('策略已删除', 'Schedule deleted'), 'ok');
					self.renderGuard(true);
				}, L('删除失败', 'Delete failed'), true);
			});
		});
		onClick('zora-g-unblock-all', function(btn) {
			zConfirm(L('确认解封全部已封禁终端？', 'Unblock all blocked clients?'), { title: L('解封全部终端', 'Unblock All Clients'), confirmText: L('确认解封', 'Unblock All'), danger: true }).then(function(ok) {
				if (!ok) return;
				runBtn(btn, function() { return zrpc.callUnblockAll('yes'); }, function() { toast(L('已解封全部终端', 'All clients unblocked'), 'ok'); self.renderGuard(true); }, L('全部解封失败', 'Unblock all failed'), true);
			});
		});
		this.bodyEl.querySelectorAll('[data-unblock-mac]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var mac = btn.getAttribute('data-unblock-mac');
				runBtn(btn, function() { return zrpc.callUnblock(mac); }, function() { toast(L('已解封终端 ' + mac, 'Unblocked client ' + mac), 'ok'); self.renderGuard(true); }, L('解封失败', 'Unblock failed'), true);
			});
		});
		this.bodyEl.querySelectorAll('[data-known-add]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var mac = btn.getAttribute('data-known-add');
				runBtn(btn, function() { return zrpc.callKnownAdd(mac); }, function() { toast(L('已准入信任设备 ' + mac, 'Trusted device ' + mac), 'ok'); self.renderGuard(true); }, L('准入失败', 'Trust failed'), true);
			});
		});
	}
});
