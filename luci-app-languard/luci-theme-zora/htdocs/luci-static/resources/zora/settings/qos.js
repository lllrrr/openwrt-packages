'use strict';
'require baseclass';
'require zora.dom as dom';
'require zora.i18n as zi18n';
'require zora.rpc as zrpc';
'require zora.icons as zicons';
'require zora.ui_controls as zui';
'require zora.widgets as zwidgets';
'require zora.overview.format as F';
'require zora.settings.shared as S';

var esc = S.esc, asArr = S.asArr, safeCall = S.safeCall, toast = S.toast, CLOSE_SVG = S.CLOSE_SVG, L = S.L, gEl = S.gEl, gVal = S.gVal, gTrim = S.gTrim, onClick = S.onClick, emptyBox = S.emptyBox, actBtn = S.actBtn, switchBtn = S.switchBtn, fieldRow = S.fieldRow, numField = S.numField, secCard = S.secCard, segBtns = S.segBtns, runBtn = S.runBtn, zConfirm = S.zConfirm, setCollapseOpen = S.setCollapseOpen, dscpPillCls = F.dscpPillCls;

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
		return { id: d.id, key: d.key, name: L(d.zh, d.en), apps: buckets[d.key] };
	});
}

function buildAppGroupCatalog(catalog, apps) {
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
	}).forEach(function(a) { if (a && a.name) addItem(a.name, a.class); });
	asArr(catalog).forEach(function(it) {
		if (typeof it === 'string') addItem(it, '');
		else if (it && it.name) addItem(it.name, it.class);
	});
	return out;
}

function getDscpOptions() {
	return [
		{ v: 'ef',   l: L('EF (46) · 最高实时 / 1:11 语音游戏', 'EF (46) · Realtime Voice/Game (1:11)') },
		{ v: 'cs5',  l: L('CS5 (40) · 高优先交互 / 1:11', 'CS5 (40) · High Interactive (1:11)') },
		{ v: 'cs4',  l: L('CS4 (32) · 视频会议流媒体 / 1:12', 'CS4 (32) · Video Conferencing (1:12)') },
		{ v: 'af41', l: L('AF41 (34) · 优先多媒体 / 1:12', 'AF41 (34) · Priority Media (1:12)') },
		{ v: 'cs0',  l: L('CS0 (0) · 默认标准队列 / 1:13', 'CS0 (0) · Best Effort (1:13)') },
		{ v: 'cs2',  l: L('CS2 (16) · 常规业务 / 1:14', 'CS2 (16) · Standard Bulk (1:14)') },
		{ v: 'cs1',  l: L('CS1 (8) · 后台下载低优 / 1:15', 'CS1 (8) · Background / Low (1:15)') }
	];
}

function getCustomDscpTierOptions() {
	return [
		{ v: 'ef',   l: L('EF · 最高实时 (1:11)', 'EF · Realtime (1:11)') },
		{ v: 'cs4',  l: L('CS4 · 视频会议/串流 (1:12)', 'CS4 · Video/Stream (1:12)') },
		{ v: 'af41', l: L('AF41 · 优先多媒体 (1:12)', 'AF41 · Priority Media (1:12)') },
		{ v: 'cs0',  l: L('CS0 · 默认标准 (1:13)', 'CS0 · Best Effort (1:13)') },
		{ v: 'cs1',  l: L('CS1 · 后台下载低优 (1:15)', 'CS1 · Background/Low (1:15)') }
	];
}

function normCustomDscp(v) {
	var s = String(v || '').trim().toLowerCase();
	return (s === 'ef' || s === 'cs4' || s === 'af41' || s === 'cs0' || s === 'cs1') ? s : 'ef';
}

var normGameMode = S.normGameMode;

function gamePortPlaceholder(mode) {
	var m = normGameMode(mode);
	if (m === 'and') return L('!443, !53 或 3074, 27015-27030', '!443, !53 or 3074, 27015-27030');
	if (m === 'small') return L('仅小包模式无需端口', 'Not used in Small Pkts mode');
	return '3074, 27015-27030 | !443, !53 | tcp:7000-7100';
}
var parseGameExprPreview = S.parseGameExprPreview;

function renderGameGuideHtml() {
	var examples = [
		{ expr: '!443, !53', mode: 'and', note: L('排除 QUIC/DNS', 'Exclude QUIC/DNS') },
		{ expr: 'len<300 & !443, !53 | 3074, 27015-27030', mode: 'ports', note: L('小包排除443 或 指定端口', 'Small !443 OR Ports') },
		{ expr: '3074, 27015-27030 | tcp:7000-7100', mode: 'ports', note: L('UDP + TCP 混合', 'UDP + TCP Mix') }
	];
	var gr = function(k, d) { return '<div class="zora-game-guide-row">' + k + '<span class="zora-game-guide-d">' + esc(d) + '</span></div>'; };
	return '<div class="zora-game-guide-grid">' +
		gr('<code>&amp;</code><span>/</span><code>AND</code>', L('同条规则「且」同时满足', 'Same-rule AND (all must match)')) +
		gr('<code>|</code><span>/</span><code>OR</code>', L('拆成多条规则「或」任一命中', 'Split into separate OR rules')) +
		gr('<code>!</code><span>/</span><code>!=</code>', L('排除端口或端口段（如 !443, !53）', 'Exclude port/range (e.g. !443, !53)')) +
		gr('<code>tcp:</code><code>udp:</code><code>len&lt;300</code>', L('指定协议或包长上限（默认 udp:）', 'Protocol or length cap (default udp:)')) +
		'</div><div class="zora-game-ex-row"><span class="zora-game-ex-lbl">' + esc(L('示例（点击填入）', 'Examples (click to fill)')) + '</span>' +
		examples.map(function(ex) {
			return '<button type="button" class="zora-game-ex-chip" data-game-ex="' + esc(ex.expr) + '" data-game-ex-mode="' + esc(ex.mode) + '">' +
				'<code class="mono">' + esc(ex.expr) + '</code><span class="zora-game-ex-chip-note">' + esc(ex.note) + '</span></button>';
		}).join('') + '</div>';
}

return baseclass.extend({
	parseGameExprPreview: parseGameExprPreview,
	normGameMode: normGameMode,

	/* ======================================================================
	   SECTION 4: QOS & DSCP TAGGING
	   ====================================================================== */
	renderQos: function(silent) {
		var self = this;
		if (!silent) this.bodyEl.innerHTML = zui.skeletonSettingsGridHtml();
		Promise.all([
			safeCall(zrpc.callGameQosGet()),
			safeCall(zrpc.callQosList()),
			safeCall(zrpc.callAppList()),
			safeCall(zrpc.callList('0')),
			safeCall(zrpc.callCapabilities()),
			safeCall(zrpc.callTagView()),
			safeCall(zrpc.callAppQuotaList ? zrpc.callAppQuotaList() : Promise.resolve({}))
		]).then(function(res) {
			if (self.section !== 'qos') return;
			if (res[4] && typeof res[4] === 'object') self.caps = res[4];
			var tvRaw = res[5] || {};
			self.qosData = {
				game: res[0] || {},
				rules: (res[1] && res[1].rules) || [],
				apps: (res[2] && res[2].apps) || [],
				devices: (res[3] && res[3].devices) || [],
				tagRules: Array.isArray(tvRaw.rules) ? tvRaw.rules : [],
				qdisc: String(tvRaw.qdisc || ''),
				diffserv: String(tvRaw.diffserv || ''),
				dscpAware: tvRaw.dscp_aware === true,
				quotasRes: (res[6] && typeof res[6] === 'object') ? res[6] : {}
			};
			self.paintPreservingScroll(silent, function() { self.paintQos(); });
		});
	},

	paintQos: function() {
		var self = this, q = this.qosData || {}, g = q.game || {}, rules = q.rules || [], apps = q.apps || [], devs = q.devices || [], tagRules = q.tagRules || [];
		var hitByKey = {};
		tagRules.forEach(function(tr) {
			if (!tr || !tr.tag) return;
			var k = String(tr.tag);
			hitByKey[k] = (hitByKey[k] || 0) + (Number(tr.packets) || 0);
		});
		var normTagPart = function(s) {
			return String(s || '').replace(/[\x00-\x1f\x7f\\";{}$`#]/g, '').trim();
		};
		var ruleHitPackets = function(r) {
			if (!tagRules.length) return null;
			var prefix = (r.action === 'block') ? 'block:' : 'qos:';
			var appPart = normTagPart(r.app) || 'device';
			var ipPart = r.ip ? ('@' + normTagPart(r.ip)) : '';
			var key = prefix + appPart + ipPart;
			if (hitByKey[key] != null) return hitByKey[key];
			// Only prefix-match when a comment may have been truncated near the 128-byte UTF-8 cap.
			if (key.length >= 100) {
				for (var k in hitByKey) {
					if (k.length >= 100 && (k.indexOf(key) === 0 || key.indexOf(k) === 0)) return hitByKey[k];
				}
			}
			return 0;
		};
		this.qosApps = apps;

		var customTierOpts = getCustomDscpTierOptions();
		var renderGamePreviewInner = function(pv, dscpVal) {
			var tier = normCustomDscp(dscpVal);
			var pill = dom.badge(tier.toUpperCase(), dscpPillCls(tier) + ' mono');
			if (!pv.ok) return pill + ' <span class="zora-game-pv-mark">✗</span> ' + esc(pv.error);
			return pill + ' ' + ((pv.rules && pv.rules.length) ? ('<span class="zora-game-pv-mark">✓</span> ' + esc(pv.text)) : esc(pv.text));
		};
		var gameDevRow = function(d) {
			d = d || {};
			var mode = normGameMode(d.mode || 'or'), sel = function(v) { return mode === v ? ' selected' : ''; };
			var dscpVal = normCustomDscp(d.dscp || 'ef');
			var mlVal = d.max_len == null ? 512 : d.max_len;
			var ptVal = Array.isArray(d.extra_ports) ? d.extra_ports.join(', ') : String(d.extra_ports || '');
			var noteVal = String(d.note || '');
			var pv = parseGameExprPreview(mode, mlVal, ptVal);
			var pvCls = 'zora-game-dev-preview' + (!pv.ok ? ' is-err' : (pv.rules && pv.rules.length ? ' is-ok' : ''));
			return '<div class="zora-game-dev-item"><div class="zora-game-dev-row">' +
				fieldRow(L('设备 IP', 'Device IP'), '<input type="text" class="zora-input mono" data-f="ip" value="' + esc(d.ip || '') + '" placeholder="192.168.1.20">') +
				fieldRow(L('DSCP 优先级', 'DSCP Class'), '<select class="zora-select" data-f="dscp">' +
					customTierOpts.map(function(o) { return '<option value="' + o.v + '"' + (dscpVal === o.v ? ' selected' : '') + '>' + esc(o.l) + '</option>'; }).join('') +
					'</select>') +
				fieldRow(L('识别方式', 'Matching Mode'), '<select class="zora-select" data-f="mode">' +
					'<option value="and"' + sel('and') + '>' + esc(L('小包 AND 端口', 'Small AND Ports')) + '</option>' +
					'<option value="or"' + sel('or') + '>' + esc(L('小包 OR 端口', 'Small OR Ports')) + '</option>' +
					'<option value="small"' + sel('small') + '>' + esc(L('仅小包', 'Small Pkts')) + '</option>' +
					'<option value="ports"' + sel('ports') + '>' + esc(L('仅端口', 'Ports Only')) + '</option></select>') +
				numField(L('小包阈值 (字节)', 'Threshold (bytes)'), null, mlVal, 0, 1500, { dataF: 'maxlen', disabled: mode === 'ports' }) +
				fieldRow(L('端口表达式', 'Port Expression'), '<input type="text" class="zora-input mono" data-f="ports" value="' + esc(ptVal) + '" placeholder="' + esc(gamePortPlaceholder(mode)) + '"' + (mode === 'small' ? ' disabled' : '') + '>') +
				fieldRow(L('备注（可选）', 'Note (optional)'), '<input type="text" class="zora-input" data-f="note" maxlength="64" value="' + esc(noteVal) + '" placeholder="' + esc(L('如 Moonlight / PT / PS5', 'e.g. Moonlight / PT / PS5')) + '">') +
				actBtn(L('删除', 'Delete'), 'btn-ghost is-danger-txt', { 'data-del-game-dev': true }) +
			'</div><div class="' + pvCls + '" data-game-preview>' + renderGamePreviewInner(pv, dscpVal) + '</div></div>';
		};
		self.gameDevRow = gameDevRow;
		var gDevRows = (g.devices && g.devices.length ? g.devices : [{}]).map(gameDevRow).join('');
		var gHits = g.hits || {}, hitTotal = 0;
		Object.keys(gHits).forEach(function(k) { hitTotal += Number(gHits[k] || 0); });

		var devOpts = devs.filter(function(d) { return !!d.ip; }).map(function(d) {
			return '<option value="' + esc(d.ip) + '">' + esc((zrpc.stripEmoji(d.host) || d.mac) + ' · ' + d.ip) + '</option>';
		}).join('');
		var buildAppOpts = function(list) {
			return (list || []).map(function(a) { return '<option value="' + esc(a.name) + '">' + esc(zrpc.stripEmoji(a.name) || a.name) + '</option>'; }).join('');
		};
		var dscpOpts = getDscpOptions();

		var sigBody =
			'<div class="zora-collapse" id="zora-sig-add-panel" aria-hidden="true" inert>' +
				'<div class="zora-collapse-inner">' +
					'<div class="zora-sig-add-panel">' +
				'<div class="zora-form-grid-2">' +
					fieldRow(L('应用名称（可输入新名称或选已有应用）', 'App Name (new or existing)'), '<input type="text" class="zora-input" id="zora-sig-name" list="zora-sig-apps-dl" placeholder="' + esc(L('如：我的 NAS / Steam / 企业微信', 'e.g. My NAS / Steam')) + '"><datalist id="zora-sig-apps-dl">' + apps.slice(0, 300).map(function(a) { return '<option value="' + esc(a.name) + '">'; }).join('') + '</datalist>') +
					fieldRow(L('域名 / 主机关键字', 'Domain / Host Keyword'), '<input type="text" class="zora-input mono" id="zora-sig-host" placeholder="' + esc(L('如：example.com 或 bilivideo', 'e.g. example.com')) + '">') +
				'</div><div class="zora-form-grid-3">' +
					fieldRow(L('IP / CIDR（可选）', 'IP / CIDR (optional)'), '<input type="text" class="zora-input mono" id="zora-sig-ip" placeholder="1.2.3.4 / 10.0.0.0/24">') +
					fieldRow(L('协议', 'Protocol'), '<select class="zora-select" id="zora-sig-proto"><option value="">' + esc(L('全部 (TCP/UDP)', 'Any')) + '</option><option value="tcp">TCP</option><option value="udp">UDP</option></select>') +
					fieldRow(L('目标端口（可选）', 'Port / Range (optional)'), '<input type="text" class="zora-input mono" id="zora-sig-dport" placeholder="443 / 27015-27030">') +
				'</div><div class="zora-btn-row">' +
					actBtn(L('保存特征', 'Save Signature'), 'btn-tactile is-primary', { id: 'zora-sig-save-btn' }) +
					actBtn(L('收起', 'Cancel'), 'btn-ghost', { id: 'zora-sig-cancel-btn' }) +
				'</div></div></div></div>' +
			'<div class="zora-sig-split">' +
				'<div class="zora-sig-master">' +
					'<div class="zora-sig-toolbar"><div class="seg-control" id="zora-sig-filter-seg" role="group">' +
						segBtns([{ v: 'custom', l: L('自定义 / 手动', 'Custom') }, { v: 'all', l: L('全部', 'All') }, { v: 'builtin', l: L('内置', 'Built-in') }], 'data-sig-flt', '') +
					'</div><input type="search" class="zora-input zora-sig-search" id="zora-sig-search" placeholder="' + esc(L('搜索应用名称…', 'Search app name…')) + '"></div>' +
					'<div class="zora-sig-list" id="zora-sig-list"></div>' +
				'</div>' +
				'<div class="zora-sig-detail-pane" id="zora-sig-detail-pane" aria-live="polite"></div>' +
			'</div>';

		var gameBody =
			'<div class="zora-dscp-subsec" id="zora-q-l4-sec">' +
				'<div class="zora-dscp-subhead">' +
					'<strong class="zora-dscp-subtitle">' + esc(L('按设备端口 / 包长规则', 'Per-Device L4 / Port / Packet-Length Rules')) + '</strong>' +
					'<span class="zora-muted-note">' + esc(L('同设备可按不同 DSCP 档位配置多条规则；仅 EF 档自动附加已识别游戏端口', 'Multiple DSCP tiers per device supported; only EF auto-includes AppID game ports')) + '</span>' +
				'</div>' +
				'<div class="zora-collapse" id="zora-q-game-guide" aria-hidden="true" inert><div class="zora-collapse-inner"><div class="zora-game-guide">' + renderGameGuideHtml() + '</div></div></div>' +
				'<div class="zora-list-stack" id="zora-q-game-devs">' + gDevRows + '</div>' +
				'<div class="zora-inline-form"><select class="zora-select" id="zora-q-game-pick"><option value="">' + esc(L('快速追加局域网设备…', 'Quick-add LAN device…')) + '</option>' + devOpts + '</select>' +
					actBtn(L('添加规则行', 'Add Device Rule'), 'btn-tactile', { id: 'zora-q-game-add' }) + '</div>' +
				'<div class="zora-dscp-foot-row">' +
					numField(L('刷新周期 (3-300 秒)', 'Refresh Interval (3-300s)'), 'zora-q-game-iv', g.interval || 10, 3, 300) +
					'<div class="zora-btn-row">' + actBtn(L('保存自定义规则', 'Save Custom Rules'), 'btn-tactile is-primary', { id: 'zora-q-game-save' }) + actBtn(L('试运行', 'Dry Run'), 'btn-ghost', { id: 'zora-q-game-dry' }) + '</div>' +
				'</div>' +
				'<div class="zora-collapse" id="zora-q-game-dry-box" aria-hidden="true" inert><div class="zora-collapse-inner"><div class="zora-game-dry-box" data-game-dry-inner="1"></div></div></div>' +
			'</div>';

		var dscpBody =
			'<div class="zora-dscp-subsec" id="zora-q-app-sec">' +
				'<div class="zora-dscp-subhead">' +
					'<strong class="zora-dscp-subtitle">' + esc(L('按应用 / 设备 IP 规则', 'Per-App / Per-Device IP Rules')) + '</strong>' +
					dom.badge(String(rules.length), 'is-xs tabular') +
				'</div>' +
				'<div class="zora-form-grid-2">' +
					fieldRow(L('目标设备', 'Device'), '<select class="zora-select" id="zora-q-dev"><option value="">' + esc(L('全部设备', 'All Devices')) + '</option>' + devOpts + '</select>') +
					fieldRow(L('识别应用', 'Application'), '<select class="zora-select" id="zora-q-app"><option value="">' + esc(L('全部应用', 'All Apps')) + '</option>' + buildAppOpts(apps) + '</select>') +
				'</div><div style="display:flex;align-items:flex-end;gap:8px;flex-wrap:wrap;">' +
					fieldRow(L('DSCP 优先级', 'DSCP Class'), '<select class="zora-select" id="zora-q-dscp">' + dscpOpts.map(function(o) { return '<option value="' + o.v + '">' + esc(o.l) + '</option>'; }).join('') + '</select>', { style: 'flex:1 1 200px;' }) +
					actBtn(L('添加规则', 'Add Rule'), 'btn-tactile is-primary', { id: 'zora-q-add', style: 'flex-shrink:0;' }) +
				'</div><div class="zora-list-stack">' + (rules.length ? rules.map(function(r) {
					var pkts = ruleHitPackets(r);
					var hitBadge = (pkts === null) ? '' : dom.badge(pkts + ' pkts', 'is-xs mono tabular' + (pkts > 0 ? ' is-ok' : ''), { title: 'nft table inet zora_tag' });
					return '<div class="zora-compact-row"><div class="zora-compact-main"><span class="mono" style="font-weight:600;">' + esc(r.ip || L('全部设备', 'All Devices')) + '</span><span>·</span>' +
						'<strong>' + esc(r.app ? (zrpc.stripEmoji(r.app) || r.app) : L('全部应用', 'All Apps')) + '</strong>' +
						dom.badge((r.action === 'block' ? 'BLOCK' : (r.dscp || 'cs0')).toUpperCase(), dscpPillCls(r.action === 'block' ? 'BLOCK' : (r.dscp || 'cs0')) + ' mono') +
						'<span class="zora-muted-note tabular">' + (r.ips || 0) + ' IPs</span>' + hitBadge + '</div>' +
						actBtn(L('删除', 'Delete'), 'btn-ghost is-danger-txt', { 'data-del-qos': r.id }) + '</div>';
				}).join('') : emptyBox(L('暂无按应用 DSCP 规则', 'No per-app DSCP rules'))) + '</div>' +
			'</div>';

		var customDscpBody = gameBody + '<div class="zora-divider" style="margin:6px 0;"></div>' + dscpBody;

		var capsNow = this.getCaps() || {};
		var sqmActive = (q.qdisc === 'cake') || !!capsNow.sqm;
		var sqmMode = q.diffserv || '';
		var qosDepHtml = '';
		if (q.qdisc === 'cake' && q.dscpAware) {
			qosDepHtml = '<div class="z-banner is-ok is-inline">' +
				'<span class="z-banner-dot" aria-hidden="true"></span>' +
				'<div class="z-banner-body" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0;flex:1;">' +
					'<span class="z-tag mono">SQM · CAKE ' + esc(sqmMode || 'diffserv') + '</span>' +
					'<span class="zora-muted-note">' + esc(L('已检测到 SQM CAKE（' + (sqmMode || 'diffserv') + '），正在消费 inet zora_tag 的 DSCP 标签执行出口优先级排队', 'SQM CAKE (' + (sqmMode || 'diffserv') + ') detected and consuming inet zora_tag DSCP marks for egress shaping')) + '</span>' +
				'</div></div>';
		} else if (q.qdisc === 'cake' && !q.dscpAware) {
			qosDepHtml = '<div class="z-banner is-warn is-inline">' +
				'<span class="z-banner-dot" aria-hidden="true"></span>' +
				'<div class="z-banner-body" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0;flex:1;">' +
					'<span class="z-tag mono">SQM · ' + esc(sqmMode || 'besteffort') + '</span>' +
					'<span class="zora-muted-note">' + esc(L('检测到 SQM CAKE 但当前为 ' + (sqmMode || 'besteffort') + ' 模式，会忽略 DSCP 标签；请将 SQM 脚本切换为 layer_cake.qos（diffserv）', 'SQM CAKE is running in ' + (sqmMode || 'besteffort') + ' mode and ignores DSCP tags; switch SQM script to layer_cake.qos (diffserv)')) + '</span>' +
				'</div></div>';
		} else if (!sqmActive && zwidgets && typeof zwidgets.renderDepGuideHtml === 'function') {
			qosDepHtml = zwidgets.renderDepGuideHtml('qosmate', capsNow, { hideWhenRunning: true, reprobeId: 'zora-q-reprobe-qos' });
		}
		var quotasRes = q.quotasRes || {};
		var presetGroups = resolvePresetGroups(quotasRes.preset_groups, quotasRes.app_catalog, apps);
		var customGroups = asArr(quotasRes.app_groups);
		var agCatalog = buildAppGroupCatalog(quotasRes.app_catalog, apps);
		var renderPresetRowsHtml = function(list) {
			if (!list.length) return emptyBox(L('暂无预设应用组', 'No preset groups available'));
			return list.map(function(pg) {
				var members = asArr(pg.apps);
				var chipsHtml = members.length
					? members.map(function(nm) { return '<span class="z-tag">' + esc(nm) + '</span>'; }).join('')
					: '<span class="zora-muted-note">' + esc(L('暂未匹配到应用，可在上方同步特征库', 'No apps mapped yet — sync presets above')) + '</span>';
				return '<div class="zora-ag-preset-item" data-qag-preset-item="' + esc(pg.id) + '">' +
					'<button type="button" class="zora-ag-preset-row" data-qag-preset="' + esc(pg.id) + '" aria-expanded="false">' +
						'<span class="zora-ag-preset-name">' + esc(pg.name) + '</span>' +
						'<span class="zora-ag-preset-meta">' +
							'<span class="z-tag tabular">' + esc(L(members.length + ' 个应用', members.length + ' apps')) + '</span>' +
							'<span class="zora-ag-chevron" aria-hidden="true">' + zicons.CHEV_RIGHT + '</span>' +
						'</span>' +
					'</button>' +
					'<div class="zora-collapse" data-qag-preset-collapse="1" aria-hidden="true" inert><div class="zora-collapse-inner"><div class="zora-ag-preset-body"><div class="zora-ag-chip-wrap">' + chipsHtml + '</div></div></div></div>' +
				'</div>';
			}).join('');
		};
		var renderCustomGroupsHtml = function(list) {
			if (!list.length) {
				return '<div class="zora-ag-empty">' + esc(L('暂无自定义应用组，点击右上角「新建应用组」创建', 'No custom app groups yet — click "New Group" to create one')) + '</div>';
			}
			return list.map(function(ag) {
				var members = asArr(ag.apps).filter(Boolean);
				var preview = members.slice(0, 6).map(function(nm) {
					return '<span class="z-tag">' + esc(nm) + '</span>';
				}).join('') + (members.length > 6 ? ('<span class="z-tag is-more tabular">+' + (members.length - 6) + '</span>') : '');
				var bpCount = Array.isArray(ag.bound_policies) ? ag.bound_policies.length : (Number(ag.bound_policies) || 0);
				var bpTitle = Array.isArray(ag.bound_policies) ? ag.bound_policies.map(function(x) { return (x && typeof x === 'object') ? (x.name || x.id || '') : String(x || ''); }).filter(Boolean).join(', ') : '';
				var bpBadge = bpCount > 0 ? dom.badge(L('已用于 ' + bpCount + ' 条策略', 'Used by ' + bpCount), 'is-xs is-ok', bpTitle ? { title: bpTitle } : null) : '';
				return '<div class="zora-ag-custom-row" data-qag-row="' + esc(ag.id) + '">' +
					'<div class="zora-ag-custom-top">' +
						'<div class="zora-ag-custom-title">' +
							'<strong class="zora-ag-custom-name">' + esc(zrpc.stripEmoji(ag.name) || ag.name) + '</strong>' +
							'<span class="z-tag tabular">' + esc(L(members.length + ' 个应用', members.length + ' apps')) + '</span>' +
							bpBadge +
						'</div>' +
						'<div class="zora-btn-row">' +
							actBtn(L('编辑', 'Edit'), 'btn-ghost is-xs', { 'data-qag-edit': ag.id }) +
							actBtn(L('删除', 'Delete'), 'btn-ghost is-xs is-danger-txt', { 'data-qag-del': ag.id }) +
						'</div>' +
					'</div>' +
					(preview ? '<div class="zora-ag-chip-wrap">' + preview + '</div>' : '') +
				'</div>';
			}).join('');
		};
		var appGroupsBody =
			'<div class="zora-ag-split">' +
				'<section class="zora-ag-panel is-preset" aria-label="' + esc(L('预设应用组', 'Preset Groups')) + '">' +
					'<div class="zora-ag-panel-head">' +
						'<div class="zora-ag-panel-title">' +
							'<strong>' + esc(L('预设应用组', 'Preset Groups')) + '</strong>' +
							'<span class="z-tag tabular">' + esc(String(presetGroups.length)) + '</span>' +
						'</div>' +
						'<span class="zora-muted-note">' + esc(L('点击展开查看成员', 'Click to inspect')) + '</span>' +
					'</div>' +
					'<div class="zora-ag-preset-list" id="zora-q-ag-presets">' + renderPresetRowsHtml(presetGroups) + '</div>' +
				'</section>' +
				'<section class="zora-ag-panel is-custom" aria-label="' + esc(L('自定义应用组', 'Custom Groups')) + '">' +
					'<div class="zora-ag-panel-head">' +
						'<div class="zora-ag-panel-title">' +
							'<strong>' + esc(L('自定义应用组', 'Custom Groups')) + '</strong>' +
							'<span class="z-tag tabular" id="zora-q-ag-count">' + esc(String(customGroups.length)) + '</span>' +
						'</div>' +
						actBtn(L('新建应用组', 'New Group'), 'btn-tactile is-sm', { id: 'zora-q-ag-new-btn' }) +
					'</div>' +
					'<div class="zora-collapse" id="zora-q-ag-editor" aria-hidden="true" inert>' +
						'<div class="zora-collapse-inner">' +
							'<div class="zora-ag-editor">' +
								'<input type="text" class="zora-input" id="zora-q-ag-name" maxlength="64" placeholder="' + esc(L('应用组名称，如：晚间游戏 / 学习专注', 'Group name, e.g. Evening Games / Study Focus')) + '" aria-label="' + esc(L('应用组名称', 'App group name')) + '">' +
								'<div class="zora-chip-list zora-ag-sel-chips" id="zora-q-ag-chips"></div>' +
								'<input type="text" class="zora-input" id="zora-q-ag-search" placeholder="' + esc(L('搜索应用点选，或输入应用名回车添加…', 'Search apps to toggle, or type name + Enter…')) + '" aria-label="' + esc(L('搜索应用', 'Search apps')) + '" autocomplete="off">' +
								'<div class="zora-ag-pool" id="zora-q-ag-pool"></div>' +
								'<div class="zora-btn-row">' +
									actBtn(L('保存应用组', 'Save Group'), 'btn-tactile is-primary is-sm', { id: 'zora-q-ag-save' }) +
									actBtn(L('取消', 'Cancel'), 'btn-ghost is-sm', { id: 'zora-q-ag-cancel' }) +
								'</div>' +
							'</div>' +
						'</div>' +
					'</div>' +
					'<div class="zora-ag-custom-list" id="zora-q-ag-list">' + renderCustomGroupsHtml(customGroups) + '</div>' +
				'</section>' +
			'</div>';

		this.bodyEl.innerHTML = '<div class="zora-settings-grid">' +
			secCard(L('应用特征库', 'App Signatures'), L('管理内置与自定义应用识别特征（域名、IP/CIDR、端口），实时连接页「归类」的规则也会汇总在此', 'Manage built-in & custom AppID signatures (domain, IP/CIDR, port); rules classified from Live Flows appear here'), sigBody, {
				id: 'zora-sig-mgr-card', style: 'grid-column:1 / -1;', noStack: true,
				badges: dom.badge(L('已加载 ' + apps.length + ' 个应用', apps.length + ' apps'), 'is-accent tabular', { id: 'zora-app-seed-count' }) + dom.badge('', 'tabular', { id: 'zora-app-custom-count' }),
				right: '<div class="zora-btn-row">' + actBtn(L('规则订阅 →', 'Feeds →'), 'btn-ghost', { id: 'zora-sig-goto-feeds' }) + actBtn(L('新增特征', 'Add Signature'), 'btn-tactile', { id: 'zora-sig-add-toggle' }) + actBtn(L('同步特征库', 'Sync Presets'), 'btn-tactile is-primary', { id: 'zora-app-seed-btn' }) + '</div>'
			}) +
			secCard(L('应用组', 'App Groups'), L('预设分类与自定义应用组，可在宵禁规则「应用封禁」中直接选用并自动联动', 'Preset categories and custom app groups — selectable directly in Curfew App Blocking with live sync'), appGroupsBody, {
				id: 'zora-qos-appgroups-card', style: 'grid-column:1 / -1;', noStack: true
			}) +
			(qosDepHtml ? ('<div id="zora-q-dep-banner" style="grid-column:1 / -1;">' + qosDepHtml + '</div>') : '') +
			secCard(L('自定义 DSCP 规则', 'Custom DSCP Rules'), L('inet zora_tag 独立 5 档打标（EF / CS4 / AF41 / CS0 / CS1），DSCP 仅对直连流量有效；代理流量（Honk / OpenClash / Mihomo / sing-box）会在出站侧以新 skb 重建；需 QoSmate 或 SQM（CAKE diffserv）消费后生效排队整形', 'Standalone inet zora_tag 5-tier marking (EF / CS4 / AF41 / CS0 / CS1) — DSCP applies to direct traffic only; proxied traffic (Honk / OpenClash / Mihomo / sing-box) opens a fresh outbound skb; requires QoSmate or SQM (CAKE diffserv) to shape queues'), customDscpBody, {
				id: 'zora-q-custom-dscp-card',
				style: 'grid-column:1 / -1;',
				badges: dom.badge(hitTotal + ' packets', 'tabular' + (hitTotal > 0 ? ' is-ok' : ''), { title: 'nft chain inet zora_tag post' }) +
					actBtn(L('? 语法', '? Syntax'), 'btn-ghost is-xs', { id: 'zora-q-game-help-btn', 'aria-expanded': 'false', 'aria-controls': 'zora-q-game-guide' }),
				right: switchBtn('zora-q-game-sw', !!g.enabled)
			}) +
		'</div>';
		if (zwidgets && typeof zwidgets.bindDepGuideActions === 'function') zwidgets.bindDepGuideActions(this.bodyEl);
		var qosReprobeBtn = gEl('zora-q-reprobe-qos');
		if (qosReprobeBtn) {
			qosReprobeBtn.addEventListener('click', function(ev) {
				ev.stopPropagation();
				if (qosReprobeBtn.disabled) return;
				var origTxt = qosReprobeBtn.textContent;
				qosReprobeBtn.disabled = true;
				qosReprobeBtn.textContent = L('检测中…', 'Detecting…');
				safeCall(zrpc.callCapabilities()).then(function(cap) {
					if (!cap || typeof cap !== 'object' || !Object.keys(cap).length) {
						toast(L('重新检测失败，请稍后重试', 'Re-detection failed'), 'warn');
						return;
					}
					self.caps = cap;
					var ov = self.ov || (self.opts && self.opts.ov);
					if (ov) {
						ov.capabilities = cap;
						if (typeof ov._applyLiveCapabilities === 'function') ov._applyLiveCapabilities(cap);
					}
					var nowQos = !!(cap.qosmate === true || (cap.deps && cap.deps.qosmate && cap.deps.qosmate.status === 'running'));
					var dirty = !!(typeof self.hasDirtyChanges === 'function' && self.hasDirtyChanges());
					if (self.section === 'qos') {
						if (!dirty) self.renderQos(true);
						else if (nowQos) {
							var banner = gEl('zora-q-dep-banner');
							if (banner && banner.parentNode) banner.parentNode.removeChild(banner);
						}
					}
					toast(nowQos
						? L('已检测到 QoSmate 队列服务', 'QoSmate detected')
						: L('仍未检测到 QoSmate 运行', 'QoSmate still not detected'),
						nowQos ? 'ok' : 'info');
				}).finally(function() {
					if (qosReprobeBtn && qosReprobeBtn.isConnected) {
						qosReprobeBtn.disabled = false;
						qosReprobeBtn.textContent = origTxt;
					}
				});
			});
		}
		/* ---- App Groups (Preset + Custom) Manager ---- */
		var agPresetsBox = gEl('zora-q-ag-presets');
		if (agPresetsBox) {
			agPresetsBox.querySelectorAll('[data-qag-preset]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var item = btn.closest ? btn.closest('.zora-ag-preset-item') : null;
					var col = item ? item.querySelector('[data-qag-preset-collapse]') : null;
					if (!item || !col) return;
					var nextOpen = !col.classList.contains('is-open');
					setCollapseOpen(col, nextOpen);
					item.classList.toggle('is-open', nextOpen);
					btn.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
				});
			});
		}
		var agCustomMap = Object.create(null);
		customGroups.forEach(function(ag) { if (ag && ag.id) agCustomMap[String(ag.id)] = ag; });
		var agEditId = null, agPicked = [];
		var agEditor = gEl('zora-q-ag-editor'), agNameEl = gEl('zora-q-ag-name'), agChipsEl = gEl('zora-q-ag-chips');
		var agSearchEl = gEl('zora-q-ag-search'), agPoolEl = gEl('zora-q-ag-pool'), agSaveBtn = gEl('zora-q-ag-save');
		var agHasPicked = function(nm) {
			var k = String(nm || '').toLowerCase();
			return agPicked.some(function(x) { return x.toLowerCase() === k; });
		};
		var paintAgChips, paintAgPool;
		paintAgChips = function() {
			if (!agChipsEl) return;
			if (!agPicked.length) {
				agChipsEl.innerHTML = '<span class="zora-muted-note">' + esc(L('点击下方候选应用或输入名称回车加入组', 'Click candidate apps below or type a name + Enter')) + '</span>';
				return;
			}
			agChipsEl.innerHTML = agPicked.map(function(nm) {
				return '<span class="z-chip">' + esc(nm) + '<button type="button" class="zora-chip-x" data-qag-rm="' + esc(nm) + '" aria-label="' + esc(L('移除', 'Remove')) + '">' + CLOSE_SVG + '</button></span>';
			}).join('');
			agChipsEl.querySelectorAll('[data-qag-rm]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var target = String(btn.getAttribute('data-qag-rm') || '').toLowerCase();
					agPicked = agPicked.filter(function(x) { return x.toLowerCase() !== target; });
					paintAgChips();
					paintAgPool();
				});
			});
		};
		paintAgPool = function() {
			if (!agPoolEl) return;
			var rawQ = String((agSearchEl && agSearchEl.value) || '').trim();
			var qLow = rawQ.toLowerCase();
			var matches = agCatalog.filter(function(it) {
				return !qLow || it.name.toLowerCase().indexOf(qLow) !== -1 || it.cls.indexOf(qLow) !== -1;
			}).slice(0, 48);
			if (!matches.length) {
				agPoolEl.innerHTML = '<span class="zora-muted-note">' + esc(rawQ
					? L('无匹配内置应用，按回车直接添加「' + rawQ + '」', 'No matching catalog app — press Enter to add "' + rawQ + '"')
					: L('暂无候选应用，输入应用名回车直接添加', 'No catalog apps loaded — type an app name + Enter')) + '</span>';
				return;
			}
			agPoolEl.innerHTML = matches.map(function(it) {
				var on = agHasPicked(it.name);
				return '<button type="button" class="micro-pill is-xs' + (on ? ' is-on' : '') + '" data-qag-pick="' + esc(it.name) + '" aria-pressed="' + (on ? 'true' : 'false') + '">' + esc(it.name) + '</button>';
			}).join('');
			agPoolEl.querySelectorAll('[data-qag-pick]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var nm = btn.getAttribute('data-qag-pick') || '';
					if (!nm) return;
					if (agHasPicked(nm)) {
						var k = nm.toLowerCase();
						agPicked = agPicked.filter(function(x) { return x.toLowerCase() !== k; });
					} else if (agPicked.length < 128) {
						agPicked.push(nm);
					}
					paintAgChips();
					paintAgPool();
				});
			});
		};
		var openAgEditor = function(grp) {
			if (!agEditor) return;
			setCollapseOpen(agEditor, true);
			if (grp) {
				agEditId = String(grp.id);
				if (agNameEl) agNameEl.value = zrpc.stripEmoji(grp.name) || grp.name || '';
				agPicked = asArr(grp.apps).filter(Boolean).slice();
				if (agSaveBtn) agSaveBtn.textContent = L('更新应用组', 'Update Group');
			} else {
				agEditId = null;
				if (agNameEl) agNameEl.value = '';
				agPicked = [];
				if (agSaveBtn) agSaveBtn.textContent = L('保存应用组', 'Save Group');
			}
			if (agSearchEl) agSearchEl.value = '';
			self.bodyEl.querySelectorAll('[data-qag-row]').forEach(function(row) {
				row.classList.toggle('is-editing', !!(agEditId && row.getAttribute('data-qag-row') === agEditId));
			});
			paintAgChips();
			paintAgPool();
			if (agNameEl) { try { agNameEl.focus(); } catch (e) {} }
		};
		var closeAgEditor = function() {
			agEditId = null;
			agPicked = [];
			if (agEditor) setCollapseOpen(agEditor, false);
			if (agNameEl) agNameEl.value = '';
			if (agSearchEl) agSearchEl.value = '';
			self.bodyEl.querySelectorAll('[data-qag-row]').forEach(function(row) { row.classList.remove('is-editing'); });
		};
		onClick('zora-q-ag-new-btn', function() { openAgEditor(null); });
		onClick('zora-q-ag-cancel', closeAgEditor);
		if (agSearchEl) {
			agSearchEl.addEventListener('input', paintAgPool);
			agSearchEl.addEventListener('keydown', function(ev) {
				if (ev.key === 'Enter') {
					ev.preventDefault();
					var raw = String(agSearchEl.value || '').trim();
					if (!raw) return;
					raw.split(/[,，;\n]+/).forEach(function(part) {
						var nm = part.trim();
						if (nm && !agHasPicked(nm) && agPicked.length < 128) agPicked.push(nm);
					});
					agSearchEl.value = '';
					paintAgChips();
					paintAgPool();
				}
			});
		}
		onClick('zora-q-ag-save', function(btn) {
			var nm = String((agNameEl && agNameEl.value) || '').trim();
			if (!nm) { toast(L('请填写应用组名称', 'Enter an app group name'), 'warn'); if (agNameEl) try { agNameEl.focus(); } catch (e) {} return; }
			if (agSearchEl && String(agSearchEl.value || '').trim()) {
				String(agSearchEl.value).trim().split(/[,，;\n]+/).forEach(function(part) {
					var p = part.trim();
					if (p && !agHasPicked(p) && agPicked.length < 128) agPicked.push(p);
				});
				agSearchEl.value = '';
			}
			if (!agPicked.length) { toast(L('请至少选择一个应用加入该组', 'Select at least one app for this group'), 'warn'); return; }
			var wasEdit = !!agEditId, editId = agEditId || '';
			runBtn(btn, function() {
				return zrpc.callAppGroupSet(editId, nm, JSON.stringify(agPicked));
			}, function() {
				closeAgEditor();
				toast(wasEdit ? L('应用组已更新', 'App group updated') : L('应用组已创建', 'App group created'), 'ok');
				self.renderQos(true);
			}, L('保存应用组失败', 'Failed to save app group'), true);
		});
		var agListEl = gEl('zora-q-ag-list');
		if (agListEl) {
			agListEl.querySelectorAll('[data-qag-edit]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var grp = agCustomMap[String(btn.getAttribute('data-qag-edit'))];
					if (grp) openAgEditor(grp);
				});
			});
			agListEl.querySelectorAll('[data-qag-del]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var id = btn.getAttribute('data-qag-del');
					var grp = agCustomMap[String(id)];
					var disp = grp ? (zrpc.stripEmoji(grp.name) || grp.name || id) : id;
					zConfirm(
						L('确认删除自定义应用组「' + disp + '」？', 'Delete custom app group "' + disp + '"?'),
						{ title: L('删除应用组', 'Delete App Group'), confirmText: L('确认删除', 'Delete'), danger: true }
					).then(function(ok) {
						if (!ok) return;
						runBtn(btn, function() { return zrpc.callAppGroupDel(id); }, function() {
							if (agEditId && agEditId === String(id)) closeAgEditor();
							toast(L('自定义应用组已删除', 'Custom app group deleted'), 'ok');
							self.renderQos(true);
						}, L('删除应用组失败', 'Failed to delete app group'), true);
					});
				});
			});
		}

		onClick('zora-sig-goto-feeds', function() { self.switchSection('feeds'); });

		/* ---- Custom Signature Library Manager ---- */
		var sigCustomCnt = function(list) { return (list || []).filter(function(a) { return a.custom || (Number(a.manual) || 0) > 0; }).length; };
		var sigState = self._sigMgrState || (self._sigMgrState = { filter: sigCustomCnt(apps) > 0 ? 'custom' : 'all', q: '', limit: 24, expanded: null, ruleQ: '', ruleLimit: 100, ruleApp: null, sigCache: Object.create(null) });
		if (typeof sigState.ruleQ !== 'string') sigState.ruleQ = '';
		if (!sigState.ruleLimit) sigState.ruleLimit = 100;
		var setSigExpanded = function(nm) {
			var next = nm || null;
			if (sigState.ruleApp !== next) {
				sigState.ruleApp = next;
				sigState.ruleQ = '';
				sigState.ruleLimit = 100;
			}
			sigState.expanded = next;
		};
		var findSigApp = function(nm, list) {
			if (!nm) return null;
			return (list || []).find(function(a) { return a.name === nm; }) || (self.qosApps || []).find(function(a) { return a.name === nm; }) || null;
		};
		var refreshSigDatalist = function(list) { var dl = gEl('zora-sig-apps-dl'); if (dl) dl.innerHTML = (list || []).map(function(a) { return '<option value="' + esc(a.name) + '"></option>'; }).join(''); };
		var sigListEl = gEl('zora-sig-list'), sigDetailPaneEl = gEl('zora-sig-detail-pane'), sigCustomBadge = gEl('zora-app-custom-count'), sigAddPanel = gEl('zora-sig-add-panel');
		var sigAddToggle = gEl('zora-sig-add-toggle'), sigSearchEl = gEl('zora-sig-search'), sigFilterSeg = gEl('zora-sig-filter-seg');
		var sigInFlight = Object.create(null);
		var sigLoadTimer = null;
		var clearSigLoadTimer = function() { if (sigLoadTimer) { clearTimeout(sigLoadTimer); sigLoadTimer = null; } };
		var isSigDesktop = function() { return !!(window.matchMedia && window.matchMedia('(min-width: 1024px)').matches); };
		var packSigCache = function(r) { return { sigs: asArr(r && r.sigs), excluded: asArr(r && r.excluded) }; };
		var getCachedSig = function(nm) {
			if (!nm || !Object.prototype.hasOwnProperty.call(sigState.sigCache, nm)) return { hit: false, sigs: null, excluded: [] };
			var cached = sigState.sigCache[nm];
			var cSigs = Array.isArray(cached) ? cached : (cached && Array.isArray(cached.sigs) ? cached.sigs : []);
			var cExcl = (cached && !Array.isArray(cached) && Array.isArray(cached.excluded)) ? cached.excluded : [];
			return { hit: true, sigs: cSigs, excluded: cExcl };
		};
		var updateSigCounts = function() {
			var list = self.qosApps || [], cCnt = sigCustomCnt(list), cntEl = gEl('zora-app-seed-count');
			if (cntEl) cntEl.textContent = L('已加载 ' + list.length + ' 个应用', list.length + ' apps');
			if (sigCustomBadge) { sigCustomBadge.textContent = L(cCnt + ' 个自定义/手动', cCnt + ' custom'); sigCustomBadge.classList.toggle('is-ok', cCnt > 0); }
		};
		var reloadSigApp = function(nm, syncAppSel) {
			delete sigState.sigCache[nm];
			return Promise.all([safeCall(zrpc.callAppList()), safeCall(zrpc.callSigList(nm))]).then(function(res) {
				var newApps = (res[0] && Array.isArray(res[0].apps)) ? res[0].apps : (self.qosApps || []);
				self.qosApps = newApps; if (self.qosData) self.qosData.apps = newApps;
				refreshSigDatalist(newApps); sigState.sigCache[nm] = packSigCache(res[1]);
				if (syncAppSel) {
					var selEl = gEl('zora-q-app');
					if (selEl) { var prev = selEl.value; selEl.innerHTML = '<option value="">' + esc(L('全部应用', 'All Apps')) + '</option>' + buildAppOpts(newApps); if (prev) selEl.value = prev; }
				}
			});
		};
		var matchSigRule = function(sg, rq) {
			if (!rq) return true;
			if (typeof sg === 'string') return sg.toLowerCase().indexOf(rq) !== -1;
			if (!sg || typeof sg !== 'object') return false;
			var hay = (
				String(sg.host || '') + ' ' +
				String(sg.ip || '') + ' ' +
				String(sg.proto || '') + ' ' +
				String(sg.dport || '') + ' ' +
				(sg.proto && sg.dport ? (String(sg.proto) + ':' + String(sg.dport) + ' ') : '') +
				String(sg.dict || '')
			).toLowerCase();
			return hay.indexOf(rq) !== -1;
		};
		var buildSigRulesView = function(appObj, sigs, excluded) {
			if (sigState.ruleApp !== appObj.name) {
				sigState.ruleApp = appObj.name;
				sigState.ruleQ = '';
				sigState.ruleLimit = 100;
			}
			var allSigs = asArr(sigs), allExcl = asArr(excluded);
			var rawQ = String(sigState.ruleQ || ''), rq = rawQ.trim().toLowerCase();
			var matchedSigs = rq ? allSigs.filter(function(sg) { return matchSigRule(sg, rq); }) : allSigs;
			var matchedExcl = rq ? allExcl.filter(function(ex) { return matchSigRule(ex, rq); }) : allExcl;
			var baseLim = rq ? 200 : 100;
			var effLim = Math.max(Number(sigState.ruleLimit) || baseLim, baseLim);
			var shownSigs = matchedSigs.slice(0, effLim);
			var rem = matchedSigs.length - shownSigs.length;
			var rows = shownSigs.map(function(sg) {
				var parts = [];
				if (sg.host) parts.push('<span class="mono">' + esc(sg.host) + '</span>');
				if (sg.ip) parts.push(dom.badge(sg.ip, 'mono'));
				if (sg.proto || sg.dport) parts.push(dom.badge(((sg.proto || 'any').toUpperCase()) + (sg.dport ? (':' + sg.dport) : ''), 'mono'));
				if (sg.dict) parts.push('<span class="zora-muted-note mono">fp:' + esc(String(sg.dict).slice(0, 20)) + '</span>');
				if (sg.manual) parts.push(dom.badge(L('手动优先', 'Manual'), 'is-accent', { title: L('手动规则优先于内置/订阅规则', 'Manual rule takes priority over built-in/feed rules') }));
				return '<div class="zora-sig-rule-row"><div class="zora-sig-rule-main">' + (parts.length ? parts.join(' ') : '<span class="zora-muted-note">-</span>') + '</div>' +
					actBtn(L('删除', 'Delete'), 'btn-ghost is-xs is-danger-txt', { 'data-sig-del-app': appObj.name, 'data-sig-del-idx': sg.idx }) + '</div>';
			}).join('');
			var moreHtml = rem > 0 ? ('<div class="zora-sig-rule-more">' +
				actBtn(L('显示更多（剩余 ' + rem + ' 条）', 'Show more (' + rem + ' remaining)'), 'micro-pill', { 'data-sig-rule-more': '1', 'data-sig-rule-app': appObj.name }) +
				'</div>') : '';
			var exclHtml = '';
			if (matchedExcl.length) {
				var exclTxt = rq
					? L('已排除内置规则中匹配 ' + matchedExcl.length + ' / ' + allExcl.length + ' 条（同步不会复活）', matchedExcl.length + ' / ' + allExcl.length + ' excluded built-in rule' + (allExcl.length > 1 ? 's' : '') + ' matched')
					: L('已排除 ' + allExcl.length + ' 条内置规则（同步不会复活）', allExcl.length + ' built-in rule' + (allExcl.length > 1 ? 's' : '') + ' excluded (won\'t return on sync)');
				exclHtml = '<div class="zora-sig-rule-row"><div class="zora-sig-rule-main"><span class="zora-muted-note">' + esc(exclTxt) +
					'</span></div>' + actBtn(L('恢复默认', 'Restore defaults'), 'btn-ghost is-xs', { 'data-sig-restore': appObj.name }) + '</div>';
			}
			var emptyMsg = rq
				? L('未找到匹配「' + rawQ.trim() + '」的规则', 'No rules matching "' + rawQ.trim() + '"')
				: L('该应用当前暂无规则', 'No signatures for this app');
			var rowsHtml = (rows || (exclHtml ? '' : '<div class="zora-muted-note">' + esc(emptyMsg) + '</div>')) + moreHtml + exclHtml;
			var totalAll = allSigs.length + allExcl.length, matchedAll = matchedSigs.length + matchedExcl.length;
			var countText = rq
				? L('匹配 ' + matchedAll + ' / ' + totalAll, matchedAll + ' / ' + totalAll + ' matched')
				: (rem > 0
					? L('显示前 ' + shownSigs.length + ' / ' + allSigs.length + ' 条', 'Showing ' + shownSigs.length + ' / ' + allSigs.length)
					: L('共 ' + allSigs.length + ' 条', allSigs.length + ' rules'));
			return { rowsHtml: rowsHtml, countText: countText, totalAll: totalAll, activeCount: allSigs.length };
		};
		var renderSigRuleToolbarHtml = function(appObj, countText) {
			return '<div class="zora-sig-rule-toolbar">' +
				'<input type="search" class="zora-input zora-sig-rule-search" data-sig-rule-search="1" data-sig-rule-app="' + esc(appObj.name) + '" value="' + esc(sigState.ruleQ || '') + '" placeholder="' + esc(L('搜索域名 / IP / 端口…', 'Filter domain / IP / port…')) + '" aria-label="' + esc(L('搜索应用规则', 'Filter app rules')) + '">' +
				'<span class="zora-sig-rule-count mono tabular" data-sig-rule-count="1">' + esc(countText || '') + '</span>' +
			'</div>';
		};
		var renderSigRulesHtml = function(appObj, sigs, excluded) {
			var view = buildSigRulesView(appObj, sigs, excluded);
			var showBar = view.activeCount >= 8 || !!String(sigState.ruleQ || '').trim();
			return (showBar ? renderSigRuleToolbarHtml(appObj, view.countText) : '') +
				'<div class="zora-sig-rule-rows" data-sig-rule-rows="1" data-sig-rule-app="' + esc(appObj.name) + '">' + view.rowsHtml + '</div>';
		};
		var renderSigDetailHtml = function(appObj, sigs, excluded, startClosed) {
			return '<div class="zora-collapse zora-sig-inline-collapse' + (startClosed ? '' : ' is-open') + '" data-sig-collapse="1"><div class="zora-collapse-inner"><div class="zora-sig-detail">' +
				renderSigRulesHtml(appObj, sigs, excluded) +
				'<div class="zora-sig-detail-foot">' + actBtn(L('追加特征', 'Add Rule'), 'btn-tactile is-sm', { 'data-sig-quick-add': appObj.name }) +
				(appObj.custom ? actBtn(L('删除自定义应用', 'Delete App'), 'btn-ghost is-sm is-danger-txt', { 'data-sig-del-whole': appObj.id, 'data-sig-del-name': appObj.name }) : '') + '</div></div></div></div>';
		};
		var renderSigList, bindSigDetailActions;
		var updateSigRuleRows = function(wrapEl, appObj) {
			if (!wrapEl || !appObj) return;
			var rowsEl = wrapEl.querySelector('[data-sig-rule-rows]');
			if (!rowsEl) return;
			var c = getCachedSig(appObj.name);
			if (!c.hit) return;
			var view = buildSigRulesView(appObj, c.sigs, c.excluded);
			rowsEl.innerHTML = view.rowsHtml;
			var cntEl = wrapEl.querySelector('[data-sig-rule-count]');
			if (cntEl) cntEl.textContent = view.countText;
			bindSigDetailActions(rowsEl);
		};
		bindSigDetailActions = function(scopeEl) {
			if (!scopeEl) return;
			scopeEl.querySelectorAll('[data-sig-rule-search]').forEach(function(inp) {
				inp.addEventListener('input', function() {
					var nm = inp.getAttribute('data-sig-rule-app') || sigState.expanded || '';
					sigState.ruleApp = nm;
					sigState.ruleQ = inp.value || '';
					sigState.ruleLimit = sigState.ruleQ.trim() ? 200 : 100;
					var wrap = inp.closest ? (inp.closest('.zora-sig-detail-pane') || inp.closest('.zora-sig-detail')) : null;
					var appObj = findSigApp(nm);
					if (wrap && appObj) updateSigRuleRows(wrap, appObj);
				});
			});
			scopeEl.querySelectorAll('[data-sig-rule-more]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var nm = btn.getAttribute('data-sig-rule-app') || sigState.expanded || '';
					var rq = String(sigState.ruleQ || '').trim();
					var baseLim = rq ? 200 : 100;
					var curLim = Math.max(Number(sigState.ruleLimit) || baseLim, baseLim);
					sigState.ruleLimit = curLim + 150;
					var wrap = btn.closest ? (btn.closest('.zora-sig-detail-pane') || btn.closest('.zora-sig-detail')) : null;
					var appObj = findSigApp(nm);
					if (wrap && appObj) updateSigRuleRows(wrap, appObj);
					else renderSigList();
				});
			});
			scopeEl.querySelectorAll('[data-sig-quick-add]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var nm = btn.getAttribute('data-sig-quick-add') || '';
					if (sigAddPanel) { setCollapseOpen(sigAddPanel, true); if (sigAddPanel.scrollIntoView) try { sigAddPanel.scrollIntoView({ block: 'nearest', behavior: dom.prefersReducedMotion() ? 'auto' : 'smooth' }); } catch (e) {} }
					var nInp = gEl('zora-sig-name'), hInp = gEl('zora-sig-host');
					if (nInp) nInp.value = nm; if (hInp) hInp.focus();
				});
			});
			scopeEl.querySelectorAll('[data-sig-del-idx]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var nm = btn.getAttribute('data-sig-del-app') || '', idx = btn.getAttribute('data-sig-del-idx') || '';
					zConfirm(L('确认删除应用「' + nm + '」的这条特征规则？', 'Delete this signature rule from "' + nm + '"?'), { title: L('删除特征规则', 'Delete Signature'), confirmText: L('确认删除', 'Delete'), danger: true }).then(function(ok) {
						if (!ok) return;
						runBtn(btn, function() { return zrpc.callSigDel(nm, idx).then(function() { return reloadSigApp(nm, false); }); },
							function() { toast(L('已删除该条特征规则', 'Signature deleted'), 'ok'); renderSigList(); }, L('删除失败', 'Delete failed'), true);
					});
				});
			});
			scopeEl.querySelectorAll('[data-sig-restore]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var nm = btn.getAttribute('data-sig-restore') || ''; if (!nm) return;
					runBtn(btn, function() { return zrpc.callSigRestore(nm).then(function() { return reloadSigApp(nm, false); }); },
						function() { toast(L('已恢复「' + nm + '」的默认内置规则', 'Restored default rules for "' + nm + '"'), 'ok'); renderSigList(); }, L('恢复默认规则失败', 'Restore defaults failed'), true);
				});
			});
			scopeEl.querySelectorAll('[data-sig-del-whole]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var id = btn.getAttribute('data-sig-del-whole') || '', nm = btn.getAttribute('data-sig-del-name') || id;
					zConfirm(L('确认删除自定义应用「' + nm + '」及其关联的 QoS 规则？', 'Delete custom app "' + nm + '" and its linked QoS rules?'), { title: L('删除自定义应用', 'Delete Custom App'), confirmText: L('确认删除', 'Delete'), danger: true }).then(function(ok) {
						if (!ok) return;
						runBtn(btn, function() { return zrpc.callAppDel(id, 'yes'); }, function() {
							setSigExpanded(null); delete sigState.sigCache[nm]; toast(L('已删除自定义应用「' + nm + '」', 'Deleted "' + nm + '"'), 'ok'); self.renderQos(true);
						}, L('删除失败', 'Delete failed'), true);
					});
				});
			});
		};
		var syncSigActiveRow = function(nm) {
			if (!sigListEl) return;
			sigListEl.querySelectorAll('.zora-sig-item').forEach(function(item) {
				var row = item.querySelector('.zora-sig-row[data-sig-toggle]');
				var isTarget = !!(row && row.getAttribute('data-sig-toggle') === nm);
				item.classList.toggle('is-selected', isTarget);
				item.classList.remove('is-open');
				if (row) row.setAttribute('aria-expanded', isTarget ? 'true' : 'false');
				var mobBtn = item.querySelector('button[data-sig-toggle]');
				if (mobBtn) {
					mobBtn.classList.toggle('is-active', isTarget);
					mobBtn.textContent = isTarget ? L('收起', 'Hide') : L('管理规则', 'Rules');
				}
			});
		};
		var syncSigItemCount = function(nm, cnt) {
			if (!sigListEl || !nm) return;
			var items = sigListEl.querySelectorAll('.zora-sig-item');
			for (var i = 0; i < items.length; i++) {
				var row = items[i].querySelector('.zora-sig-row[data-sig-toggle]');
				if (row && row.getAttribute('data-sig-toggle') === nm) {
					var cntEl = items[i].querySelector('[data-sig-item-cnt]');
					if (cntEl) cntEl.textContent = L(cnt + ' 条特征', cnt + ' rules');
					break;
				}
			}
		};
		var buildSigPaneBodyHtml = function(appObj, c) {
			if (c && c.hit) {
				var view = buildSigRulesView(appObj, c.sigs, c.excluded);
				var toolbarHtml = view.totalAll > 0 ? renderSigRuleToolbarHtml(appObj, view.countText) : '';
				return toolbarHtml +
					'<div class="zora-sig-pane-rules"><div class="zora-sig-rule-rows" data-sig-rule-rows="1" data-sig-rule-app="' + esc(appObj.name) + '">' + view.rowsHtml + '</div></div>';
			}
			return '<div class="zora-sig-pane-rules" style="min-height:120px;"><div class="zora-muted-note" data-sig-pane-loading="1" style="opacity:0;transition:opacity 140ms ease;">' + esc(L('正在读取特征规则…', 'Loading signatures…')) + '</div></div>';
		};
		var scheduleSigPaneLoading = function(nm) {
			clearSigLoadTimer();
			sigLoadTimer = setTimeout(function() {
				sigLoadTimer = null;
				if (!sigDetailPaneEl || !sigDetailPaneEl.isConnected || sigDetailPaneEl.getAttribute('data-sig-pane-app') !== nm) return;
				var el = sigDetailPaneEl.querySelector('[data-sig-pane-loading]');
				if (el) el.style.opacity = '1';
			}, 120);
		};
		var patchSigDetailPaneBody = function(appObj) {
			if (!sigDetailPaneEl || !appObj) return false;
			if (sigDetailPaneEl.getAttribute('data-sig-pane-app') !== appObj.name) return false;
			var bodyEl = sigDetailPaneEl.querySelector('[data-sig-pane-body]');
			if (!bodyEl) return false;
			var c = getCachedSig(appObj.name);
			if (!c.hit) return false;
			clearSigLoadTimer();
			var ruleCnt = c.sigs.length;
			var paneCntEl = sigDetailPaneEl.querySelector('[data-sig-pane-cnt]');
			if (paneCntEl) paneCntEl.textContent = L(ruleCnt + ' 条特征', ruleCnt + ' rules');
			syncSigItemCount(appObj.name, ruleCnt);
			bodyEl._sigCacheRef = sigState.sigCache[appObj.name];
			var activeInp = bodyEl.querySelector('[data-sig-rule-search]');
			if (activeInp && document.activeElement === activeInp && activeInp.getAttribute('data-sig-rule-app') === appObj.name && bodyEl.querySelector('[data-sig-rule-rows]')) {
				updateSigRuleRows(sigDetailPaneEl, appObj);
				return true;
			}
			bodyEl.innerHTML = buildSigPaneBodyHtml(appObj, c);
			bindSigDetailActions(bodyEl);
			return true;
		};
		var renderSigDetailPane = function(list) {
			if (!sigDetailPaneEl) return;
			var selName = sigState.expanded;
			var appObj = findSigApp(selName, list);
			if (!appObj) {
				clearSigLoadTimer();
				sigDetailPaneEl.removeAttribute('data-sig-pane-app');
				sigDetailPaneEl.removeAttribute('data-sig-pane-meta');
				var totalAppsCount = (self.qosApps || []).length;
				sigDetailPaneEl.innerHTML = '<div class="zora-sig-pane-empty">' + emptyBox(
					(list && list.length)
						? L('在左侧选择一个应用以查看和管理其识别规则', 'Select an app on the left to inspect and manage its rules')
						: (totalAppsCount === 0
							? L('订阅应用特征源或新增自定义特征后，可在此查看与管理每个应用的域名 / IP / 端口规则', 'Subscribe to an AppID feed or add a custom signature to inspect and manage per-app rules here')
							: (sigState.filter === 'custom' ? L('暂无自定义应用特征', 'No custom app signatures yet') : L('无匹配的应用特征', 'No matching applications')))
				) + '</div>';
				return;
			}
			var disp = zrpc.stripEmoji(appObj.name) || appObj.name, mCnt = Number(appObj.manual) || 0, c = getCachedSig(appObj.name);
			var ruleCnt = c.hit ? c.sigs.length : (Number(appObj.sigs) || 0);
			var metaKey = (appObj.custom ? '1' : '0') + ':' + mCnt;
			var existingBody = sigDetailPaneEl.querySelector('[data-sig-pane-body]');
			if (existingBody && sigDetailPaneEl.getAttribute('data-sig-pane-app') === appObj.name && sigDetailPaneEl.getAttribute('data-sig-pane-meta') === metaKey) {
				if (c.hit) {
					if (existingBody._sigCacheRef !== sigState.sigCache[appObj.name]) patchSigDetailPaneBody(appObj);
				} else {
					var paneCntEl = sigDetailPaneEl.querySelector('[data-sig-pane-cnt]');
					if (paneCntEl) paneCntEl.textContent = L(ruleCnt + ' 条特征', ruleCnt + ' rules');
				}
				return;
			}
			clearSigLoadTimer();
			sigDetailPaneEl.setAttribute('data-sig-pane-app', appObj.name);
			sigDetailPaneEl.setAttribute('data-sig-pane-meta', metaKey);
			sigDetailPaneEl.innerHTML =
				'<div class="zora-sig-pane-head">' +
					'<div class="zora-sig-pane-title">' +
						'<strong class="zora-sig-pane-name">' + esc(disp) + '</strong>' +
						'<div class="zora-sig-pane-badges">' +
							(appObj.custom ? dom.badge(L('自定义', 'Custom'), 'is-ok') : dom.badge(L('内置', 'Built-in'), '')) +
							(mCnt > 0 ? dom.badge(L('手动 ' + mCnt, mCnt + ' manual'), 'is-accent tabular') : '') +
							'<span class="zora-muted-note tabular" data-sig-pane-cnt="1">' + esc(L(ruleCnt + ' 条特征', ruleCnt + ' rules')) + '</span>' +
						'</div>' +
					'</div>' +
					'<div class="zora-sig-pane-acts">' +
						actBtn(L('追加特征', 'Add Rule'), 'btn-tactile is-sm', { 'data-sig-quick-add': appObj.name }) +
						(appObj.custom ? actBtn(L('删除自定义应用', 'Delete App'), 'btn-ghost is-sm is-danger-txt', { 'data-sig-del-whole': appObj.id, 'data-sig-del-name': appObj.name }) : '') +
					'</div>' +
				'</div>' +
				'<div class="zora-sig-pane-body" data-sig-pane-body="1" style="display:flex;flex-direction:column;gap:10px;min-width:0;">' +
					buildSigPaneBodyHtml(appObj, c) +
				'</div>';
			var bodyEl = sigDetailPaneEl.querySelector('[data-sig-pane-body]');
			if (bodyEl) bodyEl._sigCacheRef = c.hit ? sigState.sigCache[appObj.name] : null;
			bindSigDetailActions(sigDetailPaneEl);
			if (!c.hit) scheduleSigPaneLoading(appObj.name);
		};
		var ensureSigLoaded = function(nm, seq) {
			if (!nm || sigInFlight[nm]) return;
			sigInFlight[nm] = true;
			safeCall(zrpc.callSigList(nm)).then(function(r) {
				delete sigInFlight[nm];
				sigState.sigCache[nm] = packSigCache(r);
				if (!sigListEl || !sigListEl.isConnected || sigState.expanded !== nm) return;
				if (isSigDesktop() && sigDetailPaneEl && sigDetailPaneEl.getAttribute('data-sig-pane-app') === nm) {
					var appObj = findSigApp(nm);
					if (appObj && patchSigDetailPaneBody(appObj)) return;
				}
				if (seq != null && sigState.expandSeq !== seq) return;
				renderSigList();
			}).catch(function() { delete sigInFlight[nm]; });
		};
		renderSigList = function(animateName) {
			if (!sigListEl) return;
			updateSigCounts();
			if (sigFilterSeg) sigFilterSeg.querySelectorAll('[data-sig-flt]').forEach(function(b) { b.classList.toggle('is-active', b.getAttribute('data-sig-flt') === sigState.filter); });
			var qStr = String(sigState.q || '').trim().toLowerCase();
			var list = (self.qosApps || []).filter(function(a) {
				var isCustom = !!(a.custom || (Number(a.manual) || 0) > 0);
				if ((sigState.filter === 'custom' && !isCustom) || (sigState.filter === 'builtin' && isCustom)) return false;
				return !qStr || (String(a.name || '') + ' ' + String(a.class || '')).toLowerCase().indexOf(qStr) !== -1;
			}).sort(function(x, y) {
				var xc = (x.custom || (x.manual || 0) > 0) ? 1 : 0, yc = (y.custom || (y.manual || 0) > 0) ? 1 : 0;
				return xc !== yc ? (yc - xc) : ((Number(y.bytes) || 0) - (Number(x.bytes) || 0));
			});
			if (!list.length) {
				var allEmpty = !(self.qosApps && self.qosApps.length);
				if (allEmpty && !qStr && sigState.filter !== 'custom') {
					sigListEl.innerHTML = '<div class="zora-empty" style="display:flex;flex-direction:column;align-items:center;gap:8px;">' +
						'<span>' + esc(L('尚未加载应用特征库，可前往「订阅」启用应用特征源，或点击右上角「同步特征库」', 'No app signatures loaded yet — enable an AppID source in Feeds or click "Sync Presets"')) + '</span>' +
						actBtn(L('前往订阅 →', 'Open Feeds →'), 'btn-tactile is-xs', { 'data-sig-goto-feeds': '1' }) +
					'</div>';
					sigListEl.querySelectorAll('[data-sig-goto-feeds]').forEach(function(b) {
						b.addEventListener('click', function() { self.switchSection('feeds'); });
					});
				} else {
					sigListEl.innerHTML = emptyBox(sigState.filter === 'custom'
						? L('尚未添加自定义特征，点击右上角「新增特征」或在首页「实时连接」点击「归类」即可创建', 'No custom signatures yet — click "Add Signature" or classify a flow on Overview')
						: L('无匹配的应用特征', 'No matching applications'));
				}
				renderSigDetailPane([]);
				return;
			}
			var isDesktop = isSigDesktop();
			var expInList = !!(sigState.expanded && list.some(function(a) { return a.name === sigState.expanded; }));
			if (isDesktop && !expInList) setSigExpanded(list[0].name);

			var shown = list.slice(0, sigState.limit), html = shown.map(function(a) {
				var disp = zrpc.stripEmoji(a.name) || a.name, isExp = (sigState.expanded === a.name), mCnt = Number(a.manual) || 0, detailHtml = '';
				var startClosed = !!(animateName && animateName === a.name);
				if (isExp && !isDesktop) {
					var c = getCachedSig(a.name);
					detailHtml = c.hit ? renderSigDetailHtml(a, c.sigs, c.excluded, startClosed) : ('<div class="zora-collapse zora-sig-inline-collapse' + (startClosed ? '' : ' is-open') + '" data-sig-collapse="1"><div class="zora-collapse-inner"><div class="zora-sig-detail"><span class="zora-muted-note">' + esc(L('正在读取特征规则…', 'Loading signatures…')) + '</span></div></div></div>');
				}
				return '<div class="zora-sig-item' + (isExp ? (isDesktop ? ' is-selected' : ' is-open is-selected') : '') + '"><div class="zora-compact-row zora-sig-row" data-sig-toggle="' + esc(a.name) + '" aria-expanded="' + (isExp ? 'true' : 'false') + '"><div class="zora-compact-main">' +
					'<strong>' + esc(disp) + '</strong>' + (a.custom ? dom.badge(L('自定义', 'Custom'), 'is-ok') : '') +
					(mCnt > 0 ? dom.badge(L('手动 ' + mCnt, mCnt + ' manual'), 'is-accent tabular') : '') +
					'<span class="zora-muted-note tabular" data-sig-item-cnt="1">' + esc(L((a.sigs || 0) + ' 条特征', (a.sigs || 0) + ' rules')) + '</span></div>' +
					actBtn(isExp ? L('收起', 'Hide') : L('管理规则', 'Rules'), 'micro-pill is-xs zora-sig-mob-btn' + (isExp ? ' is-active' : ''), { 'data-sig-toggle': a.name }) +
					'<span class="zora-sig-chevron" aria-hidden="true">' + zicons.CHEV_RIGHT + '</span></div>' + detailHtml + '</div>';
			}).join('');
			if (list.length > shown.length) html += '<div style="display:flex;justify-content:center;padding-top:6px;">' + actBtn(L('加载更多（还有 ' + (list.length - shown.length) + ' 个）', 'Show more (' + (list.length - shown.length) + ' remaining)'), 'micro-pill', { id: 'zora-sig-more-btn' }) + '</div>';
			var prevScroll = sigListEl.scrollTop; sigListEl.innerHTML = html; sigListEl.scrollTop = prevScroll;
			renderSigDetailPane(list);
			if (sigState.expanded && !Object.prototype.hasOwnProperty.call(sigState.sigCache, sigState.expanded)) {
				ensureSigLoaded(sigState.expanded, sigState.expandSeq);
			}
			if (animateName && !isDesktop) {
				var colEl = sigListEl.querySelector('[data-sig-collapse="1"]');
				if (colEl) {
					if (dom.prefersReducedMotion()) {
						colEl.classList.add('is-open');
					} else {
						void colEl.offsetHeight;
						requestAnimationFrame(function() {
							requestAnimationFrame(function() { colEl.classList.add('is-open'); });
						});
					}
				}
			}

			onClick('zora-sig-more-btn', function() { sigState.limit += 36; renderSigList(); });
			sigListEl.querySelectorAll('[data-sig-toggle]').forEach(function(el) {
				el.addEventListener('click', function(ev) {
					if (ev.target && ev.target.closest && ev.target.closest('button') && ev.target.closest('button') !== el && el.tagName !== 'BUTTON') return;
					ev.stopPropagation();
					var nm = el.getAttribute('data-sig-toggle') || ''; if (!nm) return;
					var seq = (sigState.expandSeq = (sigState.expandSeq || 0) + 1);
					if (isSigDesktop()) {
						var hasCachedDesk = Object.prototype.hasOwnProperty.call(sigState.sigCache, nm);
						if (sigState.expanded === nm) {
							if (!hasCachedDesk) ensureSigLoaded(nm, seq);
							return;
						}
						setSigExpanded(nm);
						syncSigActiveRow(nm);
						renderSigDetailPane();
						if (!hasCachedDesk) {
							ensureSigLoaded(nm, seq);
						} else {
							var prevDesk = sigState.sigCache[nm];
							safeCall(zrpc.callSigList(nm)).then(function(r) {
								var nextDesk = packSigCache(r);
								sigState.sigCache[nm] = nextDesk;
								if (sigState.expandSeq !== seq || sigState.expanded !== nm || !sigListEl || !sigListEl.isConnected) return;
								if (JSON.stringify(nextDesk) === JSON.stringify(prevDesk)) return;
								if (sigDetailPaneEl && sigDetailPaneEl.getAttribute('data-sig-pane-app') === nm) {
									var appObj = findSigApp(nm);
									if (appObj) patchSigDetailPaneBody(appObj);
								}
							});
						}
						return;
					}
					if (sigState.expanded === nm) {
						setSigExpanded(null);
						var itemEl = el.closest ? el.closest('.zora-sig-item') : null;
						var colEl = itemEl ? itemEl.querySelector('[data-sig-collapse="1"]') : null;
						if (colEl && !dom.prefersReducedMotion()) {
							itemEl.classList.remove('is-open', 'is-selected');
							var rowEl = itemEl.querySelector('.zora-sig-row');
							if (rowEl) rowEl.setAttribute('aria-expanded', 'false');
							var toggleBtn = itemEl.querySelector('button[data-sig-toggle]');
							if (toggleBtn) { toggleBtn.classList.remove('is-active'); toggleBtn.textContent = L('管理规则', 'Rules'); }
							setCollapseOpen(colEl, false);
							var done = false;
							var finishSigClose = function() {
								if (done) return;
								done = true;
								if (sigState.expanded === null && colEl.parentNode) colEl.parentNode.removeChild(colEl);
							};
							colEl.addEventListener('transitionend', function onEnd(te) {
								if (te.target !== colEl || te.propertyName !== 'grid-template-rows') return;
								colEl.removeEventListener('transitionend', onEnd);
								finishSigClose();
							});
							setTimeout(finishSigClose, 330);
						} else {
							renderSigList();
						}
						return;
					}
					var hasCached = Object.prototype.hasOwnProperty.call(sigState.sigCache, nm);
					if (hasCached) {
						var prevPacked = sigState.sigCache[nm], openedAt = Date.now();
						setSigExpanded(nm); renderSigList(nm);
						safeCall(zrpc.callSigList(nm)).then(function(r) {
							var nextPacked = packSigCache(r);
							sigState.sigCache[nm] = nextPacked;
							if (sigState.expandSeq !== seq || sigState.expanded !== nm || !sigListEl.isConnected) return;
							if (JSON.stringify(nextPacked) === JSON.stringify(prevPacked)) return;
							var wait = Math.max(0, 340 - (Date.now() - openedAt));
							if (wait > 0) setTimeout(function() { if (sigState.expandSeq === seq && sigState.expanded === nm && sigListEl.isConnected) renderSigList(); }, wait);
							else renderSigList();
						});
					} else {
						safeCall(zrpc.callSigList(nm)).then(function(r) {
							sigState.sigCache[nm] = packSigCache(r);
							if (sigState.expandSeq !== seq || !sigListEl.isConnected) return;
							setSigExpanded(nm); renderSigList(nm);
						});
					}
				});
			});
			if (!isDesktop) bindSigDetailActions(sigListEl);
		};
		if (window.matchMedia) {
			var sigDesktopMq = window.matchMedia('(min-width: 1024px)');
			var onSigDesktopChange = function() {
				if (!sigListEl || !sigListEl.isConnected) {
					if (sigDesktopMq.removeEventListener) sigDesktopMq.removeEventListener('change', onSigDesktopChange);
					return;
				}
				renderSigList();
			};
			if (sigDesktopMq.addEventListener) sigDesktopMq.addEventListener('change', onSigDesktopChange);
		}

		if (sigFilterSeg) sigFilterSeg.querySelectorAll('[data-sig-flt]').forEach(function(btn) {
			btn.addEventListener('click', function() { sigState.filter = btn.getAttribute('data-sig-flt') || 'all'; sigState.limit = 24; renderSigList(); });
		});
		if (sigSearchEl) { sigSearchEl.value = sigState.q || ''; sigSearchEl.addEventListener('input', function() { sigState.q = sigSearchEl.value || ''; sigState.limit = 24; renderSigList(); }); }
		if (sigAddToggle && sigAddPanel) sigAddToggle.addEventListener('click', function() {
			var nextOpen = !sigAddPanel.classList.contains('is-open');
			setCollapseOpen(sigAddPanel, nextOpen);
			if (nextOpen) { var nInp = gEl('zora-sig-name'); if (nInp) nInp.focus(); }
		});
		onClick('zora-sig-cancel-btn', function() { setCollapseOpen(sigAddPanel, false); });
		onClick('zora-sig-save-btn', function(btn) {
			var nm = gTrim('zora-sig-name'), host = gTrim('zora-sig-host'), ip = gTrim('zora-sig-ip'), proto = gTrim('zora-sig-proto'), dport = gTrim('zora-sig-dport');
			if (!nm) { toast(L('请输入应用名称', 'App name required'), 'warn'); return; }
			if (!host && !ip && !dport) { toast(L('请至少填写域名、IP 或端口之一', 'Provide at least domain, IP, or port'), 'warn'); return; }
			runBtn(btn, function() {
				return zrpc.callSigAdd(nm, proto, dport, host, ip).then(function(r) {
					var finalName = (r && r.name) || nm;
					sigState.filter = 'custom'; sigState.q = ''; if (sigSearchEl) sigSearchEl.value = ''; setSigExpanded(finalName);
					['zora-sig-host', 'zora-sig-ip', 'zora-sig-dport'].forEach(function(id) { var el = gEl(id); if (el) el.value = ''; });
					return reloadSigApp(finalName, true).then(function() { return finalName; });
				});
			}, function(finalName) { toast(L('已保存特征到「' + finalName + '」', 'Saved signature to "' + finalName + '"'), 'ok'); renderSigList(); }, L('保存特征失败', 'Save signature failed'));
		});
		renderSigList();

		onClick('zora-app-seed-btn', function(btn) {
			btn.disabled = true; btn.textContent = L('同步中…', 'Syncing…');
			var seedRes = {};
			zrpc.callAppSeed().then(function(r) { seedRes = r || {}; return safeCall(zrpc.callAppList()); }).then(function(appRes) {
				var newApps = (appRes && Array.isArray(appRes.apps)) ? appRes.apps : (self.qosApps || []);
				if (self.qosData) self.qosData.apps = newApps; self.qosApps = newApps;
				var cntEl = gEl('zora-app-seed-count'), totalApps = seedRes.total || newApps.length || 0;
				if (cntEl) cntEl.textContent = L('已加载 ' + totalApps + ' 个应用', totalApps + ' apps loaded');
				var selEl = gEl('zora-q-app');
				if (selEl) { var prev = selEl.value; selEl.innerHTML = '<option value="">' + esc(L('全部应用', 'All Apps')) + '</option>' + buildAppOpts(newApps); if (prev) selEl.value = prev; }
				sigState.sigCache = Object.create(null); refreshSigDatalist(newApps); renderSigList();
				var seededCnt = Number(seedRes.seeded);
				toast(isFinite(seededCnt) && seededCnt > 0
					? L('已同步内置应用预设库 ' + seededCnt + ' 项（共 ' + totalApps + ' 个应用）', 'Synced ' + seededCnt + ' built-in AppID presets (' + totalApps + ' apps total)')
					: L('已同步内置应用预设库（共 ' + totalApps + ' 个应用）', 'Synced built-in AppID presets (' + totalApps + ' apps total)'), 'ok');
			}).catch(function(e) { toast(e.message || L('同步特征库失败', 'Signature sync failed'), 'danger'); })
				.finally(function() { btn.disabled = false; btn.textContent = L('同步特征库', 'Sync Presets'); });
		});

		var gSw = gEl('zora-q-game-sw');
		if (gSw) gSw.addEventListener('click', function() { gSw.setAttribute('aria-checked', String(gSw.getAttribute('aria-checked') !== 'true')); });

		var gDevList = gEl('zora-q-game-devs'), gHelpBtn = gEl('zora-q-game-help-btn'), gGuideEl = gEl('zora-q-game-guide'), gDryBox = gEl('zora-q-game-dry-box');
		var lastFocusedGameItem = null;
		var updateGameDevPreview = function(item) {
			if (!item) return null;
			var dEl = item.querySelector('[data-f="dscp"]'), mEl = item.querySelector('[data-f="mode"]'), mlEl = item.querySelector('[data-f="maxlen"]'), ptEl = item.querySelector('[data-f="ports"]'), pvEl = item.querySelector('[data-game-preview]');
			var dscpVal = normCustomDscp(dEl ? dEl.value : 'ef');
			var pv = parseGameExprPreview(normGameMode(mEl ? mEl.value : 'or'), mlEl ? mlEl.value : '512', ptEl ? ptEl.value : '');
			if (pvEl) { pvEl.classList.toggle('is-err', !pv.ok); pvEl.classList.toggle('is-ok', !!(pv.ok && pv.rules && pv.rules.length)); pvEl.innerHTML = renderGamePreviewInner(pv, dscpVal); }
			return pv;
		};
		var syncGameDevMode = function(item) {
			if (!item) return;
			var mEl = item.querySelector('[data-f="mode"]'), mlEl = item.querySelector('[data-f="maxlen"]'), ptEl = item.querySelector('[data-f="ports"]');
			var mode = normGameMode(mEl ? mEl.value : 'or');
			if (mlEl) mlEl.disabled = (mode === 'ports');
			if (ptEl) { ptEl.disabled = (mode === 'small'); ptEl.placeholder = gamePortPlaceholder(mode); }
			updateGameDevPreview(item);
		};
		var bindGameDevRow = function(scope) {
			var root = scope || document;
			var items = (root.classList && root.classList.contains('zora-game-dev-item')) ? [root] : root.querySelectorAll('.zora-game-dev-item');
			items.forEach(function(item) {
				item.addEventListener('focusin', function() { lastFocusedGameItem = item; });
				var delBtn = item.querySelector('[data-del-game-dev]'), dEl = item.querySelector('[data-f="dscp"]'), mEl = item.querySelector('[data-f="mode"]'), mlEl = item.querySelector('[data-f="maxlen"]'), ptEl = item.querySelector('[data-f="ports"]');
				if (delBtn) delBtn.addEventListener('click', function() { if (lastFocusedGameItem === item) lastFocusedGameItem = null; item.remove(); });
				if (dEl) dEl.addEventListener('change', function() { updateGameDevPreview(item); });
				if (mEl) mEl.addEventListener('change', function() { syncGameDevMode(item); });
				[mlEl, ptEl].forEach(function(el) { if (!el) return; el.addEventListener('input', function() { updateGameDevPreview(item); }); el.addEventListener('change', function() { updateGameDevPreview(item); }); });
			});
		};
		bindGameDevRow(gDevList);

		var addGameDev = function(ip) {
			if (!gDevList || !self.gameDevRow) return null;
			var nextDscp = 'ef';
			if (ip) {
				var used = Object.create(null);
				gDevList.querySelectorAll('.zora-game-dev-item').forEach(function(row) {
					var ipEl = row.querySelector('[data-f="ip"]'), dEl = row.querySelector('[data-f="dscp"]');
					if (ipEl && ipEl.value.trim() === ip) used[normCustomDscp(dEl ? dEl.value : 'ef')] = true;
				});
				var order = ['ef', 'cs4', 'af41', 'cs1', 'cs0'];
				var freeTier = '';
				for (var ti = 0; ti < order.length; ti++) {
					if (!used[order[ti]]) { freeTier = order[ti]; break; }
				}
				if (!freeTier) {
					toast(L('该设备 5 个 DSCP 档位已全部配置: ', 'All 5 DSCP tiers already configured for: ') + ip, 'info');
					return null;
				}
				nextDscp = freeTier;
			}
			var tmp = document.createElement('div'); tmp.innerHTML = self.gameDevRow({ ip: ip || '', dscp: nextDscp });
			var item = tmp.firstChild; gDevList.appendChild(item); bindGameDevRow(item); return item;
		};
		if (gHelpBtn && gGuideEl) {
			gHelpBtn.addEventListener('click', function() {
				var nextOpen = !gGuideEl.classList.contains('is-open');
				setCollapseOpen(gGuideEl, nextOpen);
				gHelpBtn.setAttribute('aria-expanded', String(nextOpen)); gHelpBtn.classList.toggle('is-active', nextOpen);
			});
			gGuideEl.querySelectorAll('.zora-game-ex-chip').forEach(function(chip) {
				chip.addEventListener('click', function() {
					var expr = chip.getAttribute('data-game-ex') || '', sugMode = chip.getAttribute('data-game-ex-mode') || 'and';
					var target = (lastFocusedGameItem && gDevList && gDevList.contains(lastFocusedGameItem)) ? lastFocusedGameItem : null;
					if (!target && gDevList) {
						var allItems = gDevList.querySelectorAll('.zora-game-dev-item');
						for (var i = 0; i < allItems.length; i++) { var ms = allItems[i].querySelector('[data-f="mode"]'); if (ms && normGameMode(ms.value) !== 'small') { target = allItems[i]; break; } }
						if (!target && allItems.length) target = allItems[0];
					}
					if (!target) target = addGameDev('');
					if (!target) return;
					var mSel = target.querySelector('[data-f="mode"]');
					if (mSel && normGameMode(mSel.value) === 'small') { mSel.value = sugMode; mSel.dispatchEvent(new Event('change', { bubbles: true })); }
					else syncGameDevMode(target);
					var ptInp = target.querySelector('[data-f="ports"]');
					if (ptInp) { ptInp.value = expr; ptInp.focus(); }
					lastFocusedGameItem = target; updateGameDevPreview(target);
				});
			});
		}
		var gPick = gEl('zora-q-game-pick');
		if (gPick) gPick.addEventListener('change', function() { if (!gPick.value) return; addGameDev(gPick.value); gPick.value = ''; });
		onClick('zora-q-game-add', function() { addGameDev(''); });

		var collectGameQosPayload = function() {
			var en = gSw && gSw.getAttribute('aria-checked') === 'true' ? '1' : '0', iv = gTrim('zora-q-game-iv');
			if (iv && (!/^\d+$/.test(iv) || Number(iv) < 3 || Number(iv) > 300)) { toast(L('刷新周期需为 3-300 秒的整数', 'Refresh interval must be an integer between 3 and 300'), 'danger'); return null; }
			var devsArr = [], seenKey = Object.create(null), items = gDevList ? gDevList.querySelectorAll('.zora-game-dev-item') : [];
			for (var i = 0; i < items.length; i++) {
				var item = items[i], getF = function(f) { var el = item.querySelector('[data-f="' + f + '"]'); return el ? el.value.trim() : ''; }, ip = getF('ip');
				if (!ip) continue;
				if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(ip) || ip.split('.').some(function(o) { return Number(o) > 255; })) {
					toast(L('无效的 IPv4 地址: ', 'Invalid IPv4 address: ') + ip, 'danger'); var ipEl = item.querySelector('[data-f="ip"]'); if (ipEl) ipEl.focus(); return null;
				}
				var dscp = normCustomDscp(getF('dscp'));
				var dedupKey = ip + '|' + dscp;
				if (seenKey[dedupKey]) { toast(L('重复的设备与 DSCP 档位组合: ', 'Duplicate device + DSCP tier: ') + ip + ' (' + dscp.toUpperCase() + ')', 'danger'); return null; }
				seenKey[dedupKey] = true;
				var mode = normGameMode(getF('mode')), maxLenStr = getF('maxlen'), maxLenNum = 512;
				if (mode !== 'ports') {
					if (!/^\d+$/.test(maxLenStr) || Number(maxLenStr) > 1500) {
						toast(L('小包阈值需为 0-1500 的整数: ', 'Threshold must be an integer 0-1500: ') + ip, 'danger'); var mlEl = item.querySelector('[data-f="maxlen"]'); if (mlEl) mlEl.focus(); return null;
					}
					maxLenNum = Number(maxLenStr);
				} else if (/^\d+$/.test(maxLenStr) && Number(maxLenStr) <= 1500) maxLenNum = Number(maxLenStr);
				var rawPorts = mode === 'small' ? '' : getF('ports');
				if (mode !== 'small') {
					var pv = updateGameDevPreview(item);
					if (pv && !pv.ok) { toast(ip + ': ' + pv.error, 'danger'); var ptEl = item.querySelector('[data-f="ports"]'); if (ptEl) ptEl.focus(); return null; }
				}
				var note = getF('note').replace(/[\x00-\x1f\x7f]/g, '').slice(0, 64);
				var rowObj = { ip: ip, dscp: dscp, mode: mode, max_len: maxLenNum, extra_ports: rawPorts };
				if (note) rowObj.note = note;
				devsArr.push(rowObj);
			}
			return { enabled: en, devices: devsArr, interval: iv };
		};
		var renderGameDryBox = function(valid, badgeText, preText) {
			if (!gDryBox) return;
			var inner = gDryBox.querySelector('[data-game-dry-inner]') || gDryBox;
			inner.innerHTML = '<div class="zora-game-dry-head">' + dom.badge(badgeText, 'tabular ' + (valid ? 'is-ok' : 'is-danger')) +
				actBtn(L('收起', 'Hide'), 'btn-ghost is-xs', { 'data-game-dry-hide': '1' }) + '</div><pre class="zora-ad-dry-pre mono">' + esc(preText) + '</pre>';
			setCollapseOpen(gDryBox, true);
			var hideBtn = gDryBox.querySelector('[data-game-dry-hide]');
			if (hideBtn) hideBtn.addEventListener('click', function() { setCollapseOpen(gDryBox, false); });
		};
		onClick('zora-q-game-save', function(btn) {
			var p = collectGameQosPayload(); if (!p) return;
			runBtn(btn, function() { return zrpc.callGameQosSet(p.enabled, JSON.stringify(p.devices), '', p.interval, ''); }, function() { btn.classList.remove('is-dirty'); self.updateDirtyBar(); toast(L('已保存并更新 QoS 标签链', 'Game QoS saved and nft chain updated'), 'ok'); self.renderQos(true); }, L('保存失败', 'Save failed'), true);
		});
		onClick('zora-q-game-dry', function(btn) {
			var p = collectGameQosPayload(); if (!p) return;
			var origTxt = btn.textContent; btn.disabled = true; btn.textContent = L('校验中…', 'Checking…');
			zrpc.callGameQosSet(p.enabled, JSON.stringify(p.devices), '', p.interval, '1').then(function(res) {
				res = res || {};
				var gRules = asArr(res.game_rules), valid = res.nft_valid !== false, errMsg = res.nft_error ? String(res.nft_error).trim() : '';
				var badgeText = valid ? L('✓ nft -c 校验通过 (' + gRules.length + ' 条规则)', '✓ nft -c valid (' + gRules.length + ' rules)') : L('✗ nft -c 失败: ' + (errMsg.split('\n')[0] || 'syntax error'), '✗ nft -c failed: ' + (errMsg.split('\n')[0] || 'syntax error'));
				var preLines = [];
				if (!valid && errMsg) preLines.push(errMsg);
				if (gRules.length) { if (preLines.length) preLines.push(''); preLines.push(gRules.join('\n')); }
				else if (valid) preLines.push(p.enabled === '0' ? L('（游戏优先开关未开启，不会生成 nft 规则）', '(Game QoS switch is off; 0 nft rules generated)') : L('（当前配置不会生成游戏优先 nft 规则）', '(No game QoS nft rules generated for current config)'));
				renderGameDryBox(valid, badgeText, preLines.join('\n'));
			}).catch(function(e) {
				var msg = (e && e.message) ? String(e.message) : L('试运行失败', 'Dry run failed');
				renderGameDryBox(false, L('✗ nft -c 失败: ' + msg.split('\n')[0], '✗ nft -c failed: ' + msg.split('\n')[0]), msg);
				toast(msg, 'danger');
			}).finally(function() { btn.disabled = false; btn.textContent = origTxt; });
		});
		onClick('zora-q-add', function(btn) {
			var ip = gVal('zora-q-dev'), app = gVal('zora-q-app'), dscp = gVal('zora-q-dscp');
			if (!ip && !app) { toast(L('请至少选择一个设备或应用', 'Select at least a device or an app'), 'warn'); return; }
			runBtn(btn, function() { return zrpc.callQosAdd(ip, app, dscp); }, function() { toast(L('已添加 DSCP 规则', 'DSCP rule added'), 'ok'); self.renderQos(true); }, L('添加失败', 'Add failed'), true);
		});
		this.bodyEl.querySelectorAll('[data-del-qos]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				runBtn(btn, function() { return zrpc.callQosDel(btn.getAttribute('data-del-qos')); }, function() { toast(L('已移除 DSCP 规则', 'DSCP rule deleted'), 'ok'); self.renderQos(true); }, L('删除失败', 'Delete failed'), true);
			});
		});
	}
});
