'use strict';
'require baseclass';
'require zora.dom as dom';
'require zora.i18n as zi18n';
'require zora.rpc as zrpc';
'require zora.ui_controls as zui';
'require zora.settings.shared as S';

var esc = S.esc, asArr = S.asArr, safeCall = S.safeCall, fmtBytes = S.fmtBytes, fmtTime = S.fmtTime, toast = S.toast, UPLOAD_SVG = S.UPLOAD_SVG, L = S.L, gEl = S.gEl, gVal = S.gVal, gTrim = S.gTrim, onClick = S.onClick, emptyBox = S.emptyBox, actBtn = S.actBtn, fieldRow = S.fieldRow, secCard = S.secCard, runBtn = S.runBtn, zConfirm = S.zConfirm;

function getFeedIntervals() {
	return [
		{ v: 0, l: L('仅手动刷新', 'Manual Only') }, { v: 3600, l: L('每小时', 'Hourly') },
		{ v: 21600, l: L('每 6 小时', 'Every 6h') }, { v: 86400, l: L('每天', 'Daily') },
		{ v: 604800, l: L('每周', 'Weekly') }
	];
}

var FEED_GUIDE = {
	ip: {
		placeholder: 'https://www.spamhaus.org/drop/drop.txt', suffixes: '.txt / .list / .cidr / .ipset',
		linksZh: '<code>http://</code> / <code>https://</code>（≤32 MB，禁止私网/本地地址）或本地上传（≤16 MB）',
		linksEn: '<code>http://</code> / <code>https://</code> (≤32 MB, private/loopback blocked) or local upload (≤16 MB)',
		guideZh: '每行 IPv4/IPv6 或 CIDR（空格/逗号/分号分隔，自动跳过 <code>#</code> 与 <code>//</code> 注释）；单条上限 <code>20,000</code>（带防腰斩保护），增量对账进 <code>inet zora_block</code>。',
		guideEn: 'One IPv4/IPv6 or CIDR per line (space/comma/semicolon separated; <code>#</code> &amp; <code>//</code> comments skipped); up to <code>20,000</code> per feed with drop-protection, reconciled in-place into <code>inet zora_block</code>.'
	},
	domain: {
		placeholder: 'https://adaway.org/hosts.txt', suffixes: '.txt / .list / .hosts',
		linksZh: '<code>http://</code> / <code>https://</code>（≤32 MB）或本地上传（≤16 MB）',
		linksEn: '<code>http://</code> / <code>https://</code> (≤32 MB) or local upload (≤16 MB)',
		guideZh: '支持 <strong>AdBlock / AdGuard DNS 语法</strong>（<code>||domain^</code> 拦截、<code>@@||allow^</code> 放行、<code>!</code> 注释）、<strong>Hosts 格式</strong>（<code>0.0.0.0 ad.example.com</code>）及<strong>纯域名</strong>；自动跳过元素隐藏（<code>##</code>）、正则与复杂 <code>$</code> 修饰符；全局上限 <code>20,000</code> 条，写入 <code>servers-file</code> 后 <code>SIGHUP</code> 无重启热加载（泛子域拦截）。',
		guideEn: 'Supports <strong>AdBlock / AdGuard DNS syntax</strong> (<code>||domain^</code> block, <code>@@||allow^</code> allow, <code>!</code> comments), <strong>Hosts</strong> (<code>0.0.0.0 ad.example.com</code>), and <strong>plain domains</strong>; skips cosmetic (<code>##</code>), regex, and unsupported <code>$</code> modifiers; global cap <code>20,000</code>, reloaded via <code>SIGHUP</code> without restarting dnsmasq.'
	},
	app: {
		placeholder: 'https://raw.githubusercontent.com/v2fly/domain-list-community/master/data/bilibili', suffixes: '.txt / .list',
		linksZh: '<code>http://</code> / <code>https://</code>（≤32 MB）或本地上传（≤16 MB）',
		linksEn: '<code>http://</code> / <code>https://</code> (≤32 MB) or local upload (≤16 MB)',
		guideZh: '每行一条域名，支持 <code>domain:</code> / <code>full:</code> 前缀与 <code>@cn</code> 属性标签，自动忽略 <code>#</code> 注释与 <code>include:</code>/<code>regexp:</code>；以「订阅名称」作为归类应用名（不限条目数）。',
		guideEn: 'One domain per line; supports <code>domain:</code> / <code>full:</code> prefixes and <code>@cn</code> tags, skipping <code>#</code> comments and <code>include:</code>/<code>regexp:</code>; entries are grouped under the Feed Name (no entry cap).'
	},
	geosite: {
		placeholder: 'https://github.com/Loyalsoldier/v2ray-rules-dat/releases/latest/download/geosite.dat', suffixes: '.dat (V2Ray Protobuf)',
		linksZh: '<code>http://</code> / <code>https://</code>（≤32 MB，超时 120s）或本地上传（≤16 MB，超过请用远程 URL）',
		linksEn: '<code>http://</code> / <code>https://</code> (≤32 MB, 120s timeout) or local upload (≤16 MB; use remote URL if larger)',
		guideZh: '标准 V2Ray <code>GeoSiteList</code> 二进制 <code>.dat</code> 包；自动剔除路由/TLD 污染类与无点裸词，且保留全部内置应用预设库与手工归类规则。',
		guideEn: 'Standard V2Ray <code>GeoSiteList</code> binary <code>.dat</code> pack; filters routing/TLD noise and dotless bare words while preserving all built-in AppID presets and manual rules.'
	},
	urlpack: {
		placeholder: 'https://raw.githubusercontent.com/v2fly/domain-list-community/master/data/category-cn', suffixes: '.txt / .list (AppID Pack)',
		linksZh: '<code>http://</code> / <code>https://</code>（≤32 MB，超时 120s）或本地上传（≤16 MB）',
		linksEn: '<code>http://</code> / <code>https://</code> (≤32 MB, 120s timeout) or local upload (≤16 MB)',
		guideZh: '按应用分节的文本扩展特征包（如 <code>v2fly</code> 中文应用扩展库）；自动按节导入多个应用域名规则，保留全部内置预设与手工归类规则，删除订阅即同步清理。',
		guideEn: 'Multi-app text extension pack (e.g. <code>v2fly</code> Chinese app pack); imports per-app domain sections while preserving built-in presets and manual rules, and cleans up on removal.'
	}
};
function renderFeedGuideHtml(kind) {
	var g = FEED_GUIDE[kind] || FEED_GUIDE.ip, en = zi18n.isEn();
	var row = function(k, v) { return '<div class="zora-fd-guide-row"><span class="zora-fd-guide-k">' + esc(k) + '</span><span class="zora-fd-guide-v">' + v + '</span></div>'; };
	return row(en ? 'Links' : '支持链接', en ? g.linksEn : g.linksZh) +
		row(en ? 'Suffixes' : '常见后缀', '<code class="mono">' + esc(g.suffixes) + '</code>') +
		row(en ? 'Syntax & Limits' : '语法与限制', en ? g.guideEn : g.guideZh);
}
function getFeedEmptyChipText(kind) {
	var g = FEED_GUIDE[kind] || FEED_GUIDE.ip;
	return L('未选择文件 (' + g.suffixes + ')', 'No file selected (' + g.suffixes + ')');
}

return baseclass.extend({
	/* ======================================================================
	   SECTION 3: BLOCKLIST FEEDS
	   ====================================================================== */
	renderFeeds: function(silent) {
		var self = this;
		if (!silent) this.bodyEl.innerHTML = zui.skeletonSettingsGridHtml();
		Promise.all([
			safeCall(zrpc.callFeedList()),
			safeCall(zrpc.callFeedPresets ? zrpc.callFeedPresets() : Promise.resolve({})),
			safeCall(zrpc.callGeoipStatus ? zrpc.callGeoipStatus() : Promise.resolve({}))
		]).then(function(res) {
			if (self.section !== 'feeds') return;
			self.feedsList = (res[0] && res[0].feeds) || [];
			self.feedPresets = (res[1] && res[1].presets) || [];
			self.geoipData = res[2] || {};
			self.paintPreservingScroll(silent, function() { self.paintFeeds(); });
		});
	},

	paintFeeds: function() {
		var self = this, feeds = this.feedsList || [], presets = this.feedPresets || [], existingByUrl = {};
		feeds.forEach(function(f) { if (f.url) existingByUrl[String(f.url)] = f; });
		var adPresets = presets.filter(function(p) { return p && p.group !== 'appid'; });
		var appidPresets = presets.filter(function(p) { return p && p.group === 'appid'; });
		var intervals = getFeedIntervals(), initKind = 'ip', initGuide = FEED_GUIDE[initKind];
		var initFileTip = L('支持格式：', 'Supported: ') + initGuide.suffixes;

		var singlePreset = (adPresets.length > 0) !== (appidPresets.length > 0);
		var adPresetsOpts = { id: 'zora-feeds-adpresets-card', noStack: true };
		if (!appidPresets.length) adPresetsOpts.style = 'grid-column:1 / -1;';
		var adPresetsHtml = adPresets.length ? secCard(
			L('广告拦截预设', 'AdBlock Presets'),
			L('一键添加主流 DNS 广告拦截订阅（自动启用 ||domain^ 与 @@ 放行解析）', 'One-click mainstream DNS filter lists (supports ||domain^ & @@ allow rules)'),
			'<div class="zora-list-stack">' + adPresets.map(function(p) {
				var inst = existingByUrl[p.url];
				return '<div class="zora-compact-row"><div class="zora-compact-main"><strong>' + esc(p.name) + '</strong><span class="zora-muted-note">' + esc(L(p.desc_zh || '', p.desc_en || '')) + '</span></div>' +
					'<div class="zora-compact-actions" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' + (inst
						? (dom.badge(L('已订阅', 'Added'), 'is-ok') + actBtn(L('删除', 'Delete'), 'btn-ghost is-xs is-danger-txt', { 'data-del-preset-feed': inst.id }))
						: actBtn(L('一键添加', 'Add'), 'btn-tactile is-primary is-sm', { 'data-add-preset': p.id })) + '</div></div>';
			}).join('') + '</div>', adPresetsOpts
		) : '';

		var appidPresetsOpts = { id: 'zora-feeds-appidpacks-card', noStack: true };
		if (!adPresets.length) appidPresetsOpts.style = 'grid-column:1 / -1;';
		var appidPresetsHtml = appidPresets.length ? secCard(
			L('应用识别扩展库（按需下载 / 随时可删）', 'AppID Extension Packs (Download / Remove)'),
			L('按需下载外部应用域名扩展库（v2fly / GeoSite），导入后增强应用识别覆盖面；随时可一键删除并清理条目', 'Download external AppID domain packs (v2fly / GeoSite) on demand and remove anytime with full cleanup'),
			'<div class="zora-list-stack">' + appidPresets.map(function(p) {
				var inst = existingByUrl[p.url];
				var metaTag = p.size_hint ? dom.badge(p.size_hint, 'tabular') : (p.kind ? dom.badge(p.kind === 'urlpack' ? L('扩展包', 'Pack') : (p.kind === 'geosite' ? 'GeoSite' : p.kind), 'is-accent') : '');
				return '<div class="zora-compact-row"><div class="zora-compact-main"><div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;"><strong>' + esc(p.name) + '</strong>' + metaTag + '</div><span class="zora-muted-note">' + esc(L(p.desc_zh || '', p.desc_en || '')) + '</span></div>' +
					'<div class="zora-compact-actions" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' + (inst
						? (dom.badge(L('已安装', 'Installed'), 'is-ok') + actBtn(L('删除', 'Delete'), 'btn-ghost is-xs is-danger-txt', { 'data-del-preset-feed': inst.id }))
						: actBtn(L('下载启用', 'Download & Enable'), 'btn-tactile is-primary is-sm', { 'data-add-preset': p.id })) + '</div></div>';
			}).join('') + '</div>', appidPresetsOpts
		) : '';

		var addBody =
			'<div class="zora-feed-form-grid">' +
				fieldRow(L('订阅名称', 'Name'), '<input type="text" class="zora-input" id="zora-fd-name" placeholder="' + esc(L('例如：Spamhaus DROP', 'e.g. Spamhaus DROP')) + '">') +
				fieldRow(L('规则类型', 'Type'), '<select class="zora-select" id="zora-fd-kind"><option value="ip">' + esc(L('IP 列表 (nftables)', 'IP List (nftables)')) + '</option><option value="domain">' + esc(L('DNS 广告拦截 (AdBlock / Hosts)', 'DNS AdBlock (AdBlock / Hosts)')) + '</option><option value="app">' + esc(L('应用特征列表', 'App Signatures')) + '</option><option value="geosite">' + esc(L('Geosite 域名包', 'Geosite Pack')) + '</option><option value="urlpack">' + esc(L('应用扩展包 (URL Pack)', 'App Extension Pack (URL Pack)')) + '</option></select>') +
				'<div class="zora-feed-url-row">' +
					fieldRow(L('订阅 URL', 'Feed URL'), '<input type="text" class="zora-input mono" id="zora-fd-url" placeholder="' + esc(initGuide.placeholder) + '">', 'zora-feed-url-col') +
					'<div class="zora-field zora-feed-act-col">' + actBtn(L('添加订阅', 'Add Feed'), 'btn-tactile is-primary', { id: 'zora-fd-add' }) + '</div>' +
				'</div>' +
			'</div>' +
			'<div class="zora-feed-dest-hint">' + esc(L('IP 黑名单 → 防火墙拦截 · DNS 广告拦截 → dnsmasq 前置屏蔽 · Geosite / 扩展包 → 应用识别特征库', 'IP Blacklist → Firewall Drop · DNS AdBlock → dnsmasq Pre-Block · Geosite / URL Pack → AppID Signature Library')) + '</div>' +
			'<div class="zora-divider" style="margin:12px 0;"></div>' +
			'<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">' +
				'<label class="btn-tactile zora-file-label" id="zora-fd-file-label" title="' + esc(initFileTip) + '">' + UPLOAD_SVG + '<span>' + esc(L('选择本地文件…', 'Choose local file…')) + '</span><input type="file" id="zora-fd-file" title="' + esc(initFileTip) + '" hidden></label>' +
				'<span class="zora-file-chip mono" id="zora-fd-file-chip">' + esc(getFeedEmptyChipText(initKind)) + '</span>' +
				actBtn(L('上传并导入', 'Upload & Import'), 'btn-tactile', { id: 'zora-fd-upload', disabled: true, style: 'flex-shrink:0;' }) +
			'</div><div class="zora-fd-guide" id="zora-fd-guide">' + renderFeedGuideHtml(initKind) + '</div>';

		var listBody = '<div class="zora-list-stack">' + (feeds.length ? feeds.map(function(f) {
			var kindLbl = f.kind === 'domain' ? L('DNS 广告拦截 (AdBlock / Hosts)', 'DNS AdBlock (AdBlock / Hosts)') : (f.kind === 'app' ? L('应用特征', 'AppID') : (f.kind === 'geosite' ? 'Geosite' : (f.kind === 'urlpack' ? L('应用扩展库', 'App Pack') : 'IP')));
			var feedCount = Number(f.imported || f.count || 0), countUnit = (f.kind === 'geosite' || f.kind === 'app' || f.kind === 'urlpack') ? L('个应用', 'apps') : L('条', 'items'), curIv = Number(f.interval) || 0;
			return '<div class="zora-feed-row"><div class="zora-feed-meta"><div class="zora-feed-title-line">' +
				'<strong>' + esc(zrpc.stripEmoji(f.name) || ('Feed #' + f.id)) + '</strong>' +
				dom.badge(kindLbl, 'is-accent') + dom.badge(feedCount + ' ' + countUnit, 'tabular') +
				((Number(f.skipped) || 0) > 0 ? dom.badge(L('跳过', 'Skipped') + ' ' + f.skipped, 'tabular', { title: L('已跳过不支持的修饰符或元素隐藏规则', 'Skipped unsupported modifiers/cosmetic rules') }) : '') +
				(f.last_error ? dom.badge(L('拉取失败', 'Fetch error'), 'is-danger', { title: f.last_error }) : '') +
				(f.truncated ? dom.badge(L('已截断', 'Truncated') + ' ' + (f.imported || 0) + '/' + (f.total || 0), 'is-warn') : '') +
				'</div><div class="zora-feed-sub mono" title="' + esc(f.url || '') + '">' + esc(f.url || '') + ' · ' + esc(L('上次刷新', 'Last refresh')) + ': ' + (f.last ? fmtTime(f.last) : esc(L('从未', 'Never'))) + '</div>' +
				(f.last_error ? '<div class="z-banner is-danger is-compact" role="alert" style="margin-top:4px;"><span class="z-banner-dot" aria-hidden="true"></span><div class="z-banner-body"><span class="mono" style="color:var(--danger);white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;">' + esc(String(f.last_error)) + '</span></div></div>' : '') + '</div>' +
				'<div class="zora-feed-controls"><select class="zora-select" data-feed-iv="' + esc(f.id) + '">' +
					intervals.map(function(o) { return '<option value="' + o.v + '" ' + (curIv === o.v ? 'selected' : '') + '>' + esc(o.l) + '</option>'; }).join('') +
				'</select>' + actBtn(L('立即刷新', 'Refresh'), 'btn-tactile', { 'data-feed-refresh': f.id }) + actBtn(L('删除', 'Delete'), 'btn-ghost is-danger-txt', { 'data-feed-del': f.id }) + '</div></div>';
		}).join('') : emptyBox(L('暂无黑名单订阅源', 'No blocklist feeds configured'))) + '</div>';

		var geoipCardHtml = '<article class="bento-card zora-set-card" id="zora-feeds-geoip-card">' +
			this.buildGeoipCardInner(this.geoipData || {}) +
		'</article>';

		var listCardHtml = secCard(L('订阅列表', 'Feeds'), L('定时刷新仅增量更新集合，不重载 fw4 防火墙', 'Scheduled updates reconcile sets in-place without reloading fw4'), listBody, { id: 'zora-feeds-list-card', badges: dom.badge(String(feeds.length), 'tabular'), noStack: true, style: 'grid-column:1 / -1;' });
		var addCardHtml = secCard(L('添加订阅', 'Add Feed'), L('支持 IP/CIDR、DNS 广告拦截、应用特征、Geosite 与应用扩展包；支持本地上传', 'Supports IP/CIDR, DNS AdBlock, AppID signatures, Geosite, or URL packs; local upload supported'), addBody, { id: 'zora-feeds-add-card', noStack: true });
		this.bodyEl.innerHTML = '<div class="zora-settings-grid">' +
			listCardHtml +
			(singlePreset ? (adPresetsHtml || appidPresetsHtml) : '') +
			'<div class="zora-masonry-2">' +
				'<div class="zora-masonry-col">' + (singlePreset ? '' : adPresetsHtml) + geoipCardHtml + '</div>' +
				'<div class="zora-masonry-col">' + (singlePreset ? '' : appidPresetsHtml) + addCardHtml + '</div>' +
			'</div>' +
		'</div>';
		this.bindGeoipHandlers();

		var kindSel = gEl('zora-fd-kind'), urlInp = gEl('zora-fd-url'), guideEl = gEl('zora-fd-guide');
		var fileLbl = gEl('zora-fd-file-label'), fileInp = gEl('zora-fd-file'), fileChip = gEl('zora-fd-file-chip'), uploadBtn = gEl('zora-fd-upload');
		if (kindSel) kindSel.addEventListener('change', function() {
			var kind = kindSel.value || 'ip', g = FEED_GUIDE[kind] || FEED_GUIDE.ip, tip = L('支持格式：', 'Supported: ') + g.suffixes;
			if (urlInp) urlInp.placeholder = g.placeholder;
			if (fileInp) fileInp.title = tip;
			if (fileLbl) fileLbl.title = tip;
			if (fileChip && !(fileInp && fileInp.files && fileInp.files[0])) fileChip.textContent = getFeedEmptyChipText(kind);
			if (guideEl) guideEl.innerHTML = renderFeedGuideHtml(kind);
		});
		if (fileInp && fileChip && uploadBtn) {
			var resetUpload = function() {
				fileInp.value = ''; fileChip.textContent = getFeedEmptyChipText(kindSel ? kindSel.value : 'ip');
				fileChip.classList.remove('has-file'); uploadBtn.disabled = true; uploadBtn.textContent = L('上传并导入', 'Upload & Import');
			};
			fileInp.addEventListener('change', function() {
				var f = fileInp.files && fileInp.files[0];
				if (f) { fileChip.textContent = f.name + ' (' + fmtBytes(f.size) + ')'; fileChip.classList.add('has-file'); uploadBtn.disabled = false; }
				else resetUpload();
			});
			uploadBtn.addEventListener('click', function() {
				var f = fileInp.files && fileInp.files[0]; if (!f) return;
				var kind = (kindSel && kindSel.value) || 'ip', name = gTrim('zora-fd-name') || f.name;
				var ext = (f.name.match(/\.[A-Za-z0-9]{1,8}$/) || ['.txt'])[0];
				var stem = f.name.replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9_-]/g, '_').replace(/^_+/, '').slice(0, 44) || ('feed_' + Date.now());
				uploadBtn.disabled = true; uploadBtn.textContent = L('上传中…', 'Uploading…');
				zrpc.uploadFile('feed', stem + ext, f)
					.then(function(res) { if (!res || !res.path) throw new Error((res && res.error) || L('文件上传失败', 'Upload failed')); return zrpc.callFeedAdd(name, 'file://' + res.path, '', kind, ''); })
					.then(function(res) { uploadBtn.textContent = L('导入中…', 'Importing…'); return zrpc.callFeedRefresh(String(res.id)); })
					.then(function(refRes) { fileInp.value = ''; toast(L('本地文件已导入 ' + (refRes.added || 0) + ' 条规则', 'Imported ' + (refRes.added || 0) + ' entries from file'), 'ok'); self.renderFeeds(true); })
					.catch(function(e) { resetUpload(); toast(e.message || L('上传失败', 'Upload failed'), 'danger'); });
			});
		}
		this.bodyEl.querySelectorAll('[data-add-preset]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var p = (self.feedPresets || []).find(function(x) { return x.id === btn.getAttribute('data-add-preset'); });
				if (!p) return;
				var origTxt = btn.textContent;
				btn.disabled = true; btn.textContent = L('下载中…', 'Adding…');
				var iv = p.interval != null ? String(p.interval) : '';
				zrpc.callFeedAdd(p.name, p.url, iv, p.kind || 'domain', '').then(function(res) {
					if (res && res.success === false) throw new Error(res.error || L('添加失败', 'Add failed'));
					toast(L('已添加「' + p.name + '」，正在后台拉取…', 'Added "' + p.name + '", refreshing…'), 'ok');
					return zrpc.callFeedRefresh(String(res.id)).catch(function() {});
				}).then(function() { self.renderFeeds(true); }).catch(function(e) { btn.disabled = false; btn.textContent = origTxt; toast((e && e.message) || L('添加失败', 'Add failed'), 'danger'); });
			});
		});
		this.bodyEl.querySelectorAll('[data-del-preset-feed]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var id = btn.getAttribute('data-del-preset-feed');
				runBtn(btn, function() { return zrpc.callFeedDel(id); }, function() { toast(L('已删除订阅并清理条目', 'Feed removed and entries cleaned'), 'ok'); self.renderFeeds(true); }, L('删除失败', 'Delete failed'), true);
			});
		});
		onClick('zora-fd-add', function(btn) {
			var name = gTrim('zora-fd-name'), url = gTrim('zora-fd-url'), kind = gVal('zora-fd-kind') || 'ip';
			if (!url) { toast(L('请输入订阅 URL', 'Enter feed URL'), 'warn'); return; }
			runBtn(btn, function() { return zrpc.callFeedAdd(name, url, '', kind, ''); }, function() { toast(L('已添加订阅源', 'Feed added'), 'ok'); self.renderFeeds(true); }, L('添加失败', 'Add failed'), true);
		});
		this.bodyEl.querySelectorAll('[data-feed-iv]').forEach(function(sel) {
			sel.addEventListener('change', function() {
				zrpc.callFeedSet(sel.getAttribute('data-feed-iv'), sel.value).then(function() { toast(L('已更新刷新周期', 'Refresh interval updated'), 'ok'); })
					.catch(function(e) { toast(e.message || L('更新失败', 'Update failed'), 'danger'); });
			});
		});
		this.bodyEl.querySelectorAll('[data-feed-refresh]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var id = btn.getAttribute('data-feed-refresh'); btn.disabled = true; btn.textContent = L('拉取中…', 'Syncing…');
				zrpc.callFeedRefresh(id).then(function(res) {
					if (res && res.success === false) throw new Error(res.error || L('刷新失败', 'Refresh failed'));
					toast(L('同步完成: 新增 ' + (res.added || 0) + '，移除 ' + (res.removed || 0), 'Sync done: +' + (res.added || 0) + ' / -' + (res.removed || 0)), 'ok');
					self.renderFeeds(true);
				}).catch(function(e) { btn.disabled = false; btn.textContent = L('立即刷新', 'Refresh'); toast(e.message || L('刷新失败', 'Refresh failed'), 'danger'); });
			});
		});
		this.bodyEl.querySelectorAll('[data-feed-del]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				runBtn(btn, function() { return zrpc.callFeedDel(btn.getAttribute('data-feed-del')); }, function() { toast(L('已删除订阅并清理条目', 'Feed deleted and entries cleaned'), 'ok'); self.renderFeeds(true); }, L('删除失败', 'Delete failed'), true);
			});
		});
	},

	buildGeoipCardInner: function(g) {
		g = (g && typeof g === 'object') ? g : {};
		var v4 = (g.v4 && typeof g.v4 === 'object') ? g.v4 : {};
		var v6 = (g.v6 && typeof g.v6 === 'object') ? g.v6 : {};
		var slotMeta = function(slot, defTarget) {
			var path = String((slot && slot.path) || '').trim();
			var rawSrc = String((slot && slot.source) || '').toLowerCase();
			var active = !!(slot && (slot.active === true || slot.ready === true || slot.installed === true || (slot.active !== false && path && rawSrc !== 'none' && rawSrc !== 'missing')));
			var managed = !!(slot && (slot.managed === true || slot.deletable === true || slot.managed_exists === true || rawSrc === 'managed' || rawSrc === 'downloaded' || (path && path.indexOf('/etc/zora/ipdb/') === 0)));
			var size = Number((slot && (slot.size != null ? slot.size : slot.bytes)) || 0) || 0;
			var delTarget = String((slot && (slot.managed_target || slot.del_target || slot.target)) || defTarget);
			var badge, tone, shortSum;
			if (!active) {
				badge = L('未安装', 'Not Installed'); tone = ''; shortSum = L('未安装', 'Not Installed');
			} else if (rawSrc === 'custom') {
				badge = L('自定义', 'Custom'); tone = 'is-accent'; shortSum = L('自定义', 'Custom');
			} else if (managed || rawSrc === 'downloaded' || rawSrc === 'managed' || rawSrc === 'zora') {
				badge = L('已下载', 'Downloaded'); tone = 'is-ok'; shortSum = L('已就绪', 'Ready'); managed = true;
			} else {
				badge = L('本机复用', 'Reused'); tone = 'is-ok'; shortSum = L('本机复用', 'Reused');
			}
			return { active: active, path: path, size: size, managed: managed, delTarget: delTarget, badge: badge, tone: tone, shortSum: shortSum };
		};
		var m4 = slotMeta(v4, 'v4'), m6 = slotMeta(v6, 'v6');
		var sumText = 'IPv4 ' + m4.shortSum + ' · IPv6 ' + m6.shortSum;
		var sumCls = (m4.active && m6.active) ? 'is-ok' : ((m4.active || m6.active) ? 'is-accent' : 'is-warn');

		var dl = (g.download && typeof g.download === 'object') ? g.download : {};
		var dlState = String(dl.state || 'idle').toLowerCase();
		var isDownloading = dlState === 'downloading';
		var dlBannerHtml = '';
		if (isDownloading) {
			var dlLabel = String(dl.name || dl.id || dl.target || dl.url || 'GeoIP').trim();
			var dlExtra = [];
			if (dl.progress != null && isFinite(Number(dl.progress))) dlExtra.push(Math.round(Number(dl.progress)) + '%');
			if (Number(dl.bytes) > 0) dlExtra.push(fmtBytes(Number(dl.bytes)));
			if (dl.message) dlExtra.push(String(dl.message));
			dlBannerHtml = '<div id="zora-geoip-dl-banner" class="z-banner is-info">' +
				'<span class="z-banner-dot" aria-hidden="true"></span>' +
				'<span class="spinning" aria-hidden="true"></span>' +
				'<span>' + esc(L('正在下载 ', 'Downloading ') + dlLabel + (dlExtra.length ? (' · ' + dlExtra.join(' · ')) : '…')) + '</span>' +
			'</div>';
		} else if (dlState === 'error' && (dl.error || dl.message)) {
			dlBannerHtml = '<div id="zora-geoip-dl-banner" class="z-banner is-danger" role="alert">' +
				'<span class="z-banner-dot" aria-hidden="true"></span>' +
				'<span>' + esc(L('上次下载失败：', 'Last download failed: ') + String(dl.error || dl.message)) + '</span>' +
			'</div>';
		}

		var renderSlotRow = function(lbl, m) {
			return '<div class="zora-storage-row">' +
				'<div class="zora-storage-info">' +
					'<div class="zora-storage-head">' +
						'<span class="zora-storage-name">' + esc(lbl) + '</span>' +
						dom.badge(m.badge, m.tone) +
					'</div>' +
					(m.path
						? '<span class="zora-storage-sub mono" style="overflow-wrap:anywhere;">' + esc(m.path) + '</span>'
						: '<span class="zora-storage-sub">' + esc(L('未检测到离线库，可从下方一键下载或指定自定义路径', 'No database detected — download a preset below or set a custom path')) + '</span>') +
				'</div>' +
				'<div class="zora-storage-right">' +
					'<span class="zora-storage-size">' + esc(m.size > 0 ? fmtBytes(m.size) : '-') + '</span>' +
					(m.managed ? '<button type="button" class="btn-ghost is-xs is-danger-txt" data-geoip-del="' + esc(m.delTarget) + '" data-geoip-del-lbl="' + esc(lbl) + '">' + esc(L('删除', 'Delete')) + '</button>' : '') +
				'</div>' +
			'</div>';
		};

		var freeTxt = '';
		if (g.overlay_free_bytes != null && isFinite(Number(g.overlay_free_bytes))) freeTxt = fmtBytes(Number(g.overlay_free_bytes));
		else if (g.free_bytes != null && isFinite(Number(g.free_bytes))) freeTxt = fmtBytes(Number(g.free_bytes));
		else if (g.overlay_free_kb != null && isFinite(Number(g.overlay_free_kb))) freeTxt = fmtBytes(Number(g.overlay_free_kb) * 1024);
		else if (g.overlay_free_mb != null && isFinite(Number(g.overlay_free_mb))) freeTxt = Number(g.overlay_free_mb).toFixed(1) + ' MB';
		else if (g.free_mb != null && isFinite(Number(g.free_mb))) freeTxt = Number(g.free_mb).toFixed(1) + ' MB';
		else if (typeof g.overlay_free === 'string' && g.overlay_free.trim()) freeTxt = g.overlay_free.trim();

		var presets = asArr(g.presets);
		var presetsHtml = '';
		if (presets.length) {
			presetsHtml =
				'<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">' +
					'<span class="zora-field-label" style="margin:0;">' + esc(L('按需一键下载预设库', 'Optional 1-Click Download Presets')) + '</span>' +
					(freeTxt ? '<span class="zora-muted-note mono tabular">' + esc(L('/overlay 可用 ', '/overlay free ') + freeTxt) + '</span>' : '') +
				'</div>' +
				'<div class="zora-list-stack">' +
					presets.map(function(p) {
						var pTarget = String(p.del_target || p.target || ((String(p.id || '').toLowerCase().indexOf('v6') !== -1 || p.version === 6 || p.version === 'v6') ? 'v6' : 'v4'));
						var slotM = pTarget === 'v6' ? m6 : m4;
						var pInst = (p.installed !== undefined) ? !!p.installed : ((p.downloaded !== undefined) ? !!p.downloaded : !!slotM.managed);
						var pName = L(p.name_zh || p.name || p.label || p.id || '', p.name_en || p.name || p.label || p.id || '');
						var pDescRaw = L(p.desc_zh || p.desc || '', p.desc_en || p.desc || '');
						var descSizeMatch = pDescRaw.match(/~?\d+(?:\.\d+)?\s*[KMGT]?B\b/i);
						var pSize = p.size_hint || (descSizeMatch ? descSizeMatch[0] : (p.size_mb != null ? ('~' + p.size_mb + ' MB') : (p.approx_mb != null ? ('~' + p.approx_mb + ' MB') : (Number(p.size_bytes || p.size) > 0 ? ('~' + fmtBytes(Number(p.size_bytes || p.size))) : ''))));
						var pDesc = descSizeMatch
							? pDescRaw.replace(/\s*[，,]\s*~?\d+(?:\.\d+)?\s*[KMGT]?B\b/i, '').replace(/\s*~?\d+(?:\.\d+)?\s*[KMGT]?B\s*(?:[·•]\s*)?/i, '').trim()
							: pDescRaw;
						return '<div class="zora-compact-row">' +
							'<div class="zora-compact-main">' +
								'<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;"><strong>' + esc(pName) + '</strong>' + (pSize ? dom.badge(pSize, 'tabular') : '') + '</div>' +
								(pDesc ? '<span class="zora-muted-note">' + esc(pDesc) + '</span>' : '') +
							'</div>' +
							'<div class="zora-compact-actions" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' +
								(pInst
									? (dom.badge(L('已下载', 'Downloaded'), 'is-ok') + actBtn(L('删除', 'Delete'), 'btn-ghost is-xs is-danger-txt', { 'data-geoip-del': pTarget, 'data-geoip-del-lbl': pName || pTarget }))
									: actBtn(L('下载', 'Download'), 'btn-tactile is-primary is-sm', { 'data-geoip-dl': p.id, disabled: isDownloading })) +
							'</div>' +
						'</div>';
					}).join('') +
				'</div>';
		}

		var cfg = (g.config && typeof g.config === 'object') ? g.config : ((g.custom && typeof g.custom === 'object') ? g.custom : {});
		var v4Override = String(cfg.v4_path != null ? cfg.v4_path : (g.custom_v4_path != null ? g.custom_v4_path : (v4.custom_path != null ? v4.custom_path : '')) || '');
		var v6Override = String(cfg.v6_path != null ? cfg.v6_path : (g.custom_v6_path != null ? g.custom_v6_path : (v6.custom_path != null ? v6.custom_path : '')) || '');

		var advHtml =
			'<details class="zora-ep-ref" id="zora-geoip-adv" style="margin-top:0;">' +
				'<summary class="zora-ep-ref-sum">' +
					'<span>' + esc(L('高级与自定义 (.xdb URL / 本地路径)', 'Advanced & Custom (.xdb URL / Local Paths)')) + '</span>' +
					'<span class="zora-ep-ref-chev"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg></span>' +
				'</summary>' +
				'<div class="zora-ep-ref-body" style="padding-top:10px;gap:12px;">' +
					'<div style="display:flex;flex-direction:column;gap:6px;">' +
						'<span class="zora-field-label" style="margin:0;">' + esc(L('自定义 .xdb URL 下载', 'Download from Custom .xdb URL')) + '</span>' +
						'<div class="zora-inline-form">' +
							'<input type="text" class="zora-input mono" id="zora-geoip-custom-url" placeholder="https://example.com/ip2region_v4.xdb">' +
							actBtn(L('下载', 'Download'), 'btn-tactile', { id: 'zora-geoip-custom-dl', disabled: isDownloading }) +
						'</div>' +
						'<span class="zora-muted-note">' + esc(L('支持 UTF-8 编码的 ip2region .xdb 离线库（如社区 CZ88 .xdb 或镜像），自动从文件头识别 IPv4/IPv6 版本。', 'Supports UTF-8 ip2region .xdb files (e.g. community CZ88 .xdb or mirrors); IPv4/IPv6 version is auto-detected from header.')) + '</span>' +
					'</div>' +
					'<div class="zora-divider"></div>' +
					'<div style="display:flex;flex-direction:column;gap:8px;">' +
						'<span class="zora-field-label" style="margin:0;">' + esc(L('自定义本地路径覆盖', 'Custom Local Path Overrides')) + '</span>' +
						'<div class="zora-form-grid-2">' +
							fieldRow(L('IPv4 .xdb 路径', 'IPv4 .xdb Path'), '<input type="text" class="zora-input mono" id="zora-geoip-v4-path" value="' + esc(v4Override) + '" placeholder="' + esc(L('留空 = 自动探测本机路径', 'Empty = auto-detect local path')) + '">') +
							fieldRow(L('IPv6 .xdb 路径', 'IPv6 .xdb Path'), '<input type="text" class="zora-input mono" id="zora-geoip-v6-path" value="' + esc(v6Override) + '" placeholder="' + esc(L('留空 = 自动探测本机路径', 'Empty = auto-detect local path')) + '">') +
						'</div>' +
						'<div class="zora-btn-row" style="justify-content:space-between;align-items:center;">' +
							'<span class="zora-muted-note">' + esc(L('留空将自动探测本机或已下载路径', 'Leave empty to auto-detect local or downloaded DBs')) + '</span>' +
							actBtn(L('保存', 'Save'), 'btn-tactile is-primary', { id: 'zora-geoip-save' }) +
						'</div>' +
					'</div>' +
				'</div>' +
			'</details>';

		return '<div class="card-head">' +
			'<div style="min-width:0;flex:1;">' +
				'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
					'<h2 class="card-title">' + esc(L('IP 归属地库 (GeoIP)', 'IP Geolocation DB (GeoIP)')) + '</h2>' +
					dom.badge(sumText, sumCls + ' tabular', { id: 'zora-geoip-summary' }) +
				'</div>' +
				'<p class="zora-card-desc">' + esc(L('自动复用本机 .xdb 归属地库，或按需下载/自定义 IPv4 & IPv6 离线库', 'Reuses local .xdb databases automatically, or download/configure IPv4 & IPv6 offline packs')) + '</p>' +
			'</div>' +
		'</div>' +
		'<div class="zora-set-stack">' +
			dlBannerHtml +
			'<div class="zora-storage-list">' +
				renderSlotRow('IPv4', m4) +
				renderSlotRow('IPv6', m6) +
			'</div>' +
			presetsHtml +
			advHtml +
		'</div>';
	},

	updateGeoipCardDom: function(st) {
		var card = document.getElementById('zora-feeds-geoip-card');
		if (!card) return;
		var prevAdv = document.getElementById('zora-geoip-adv');
		var advOpen = !!(prevAdv && prevAdv.open);
		var prevUrlEl = document.getElementById('zora-geoip-custom-url');
		var prevUrl = prevUrlEl ? prevUrlEl.value : '';
		var prevV4El = document.getElementById('zora-geoip-v4-path');
		var prevV6El = document.getElementById('zora-geoip-v6-path');
		var prevSave = document.getElementById('zora-geoip-save');
		var keepPaths = !!(prevSave && prevSave.classList.contains('is-dirty'));
		var prevV4 = prevV4El ? prevV4El.value : '';
		var prevV6 = prevV6El ? prevV6El.value : '';
		this.geoipData = st || {};
		card.innerHTML = this.buildGeoipCardInner(st || {});
		if (advOpen) {
			var nextAdv = document.getElementById('zora-geoip-adv');
			if (nextAdv) nextAdv.open = true;
		}
		if (prevUrl) {
			var nextUrlEl = document.getElementById('zora-geoip-custom-url');
			if (nextUrlEl) nextUrlEl.value = prevUrl;
		}
		if (keepPaths) {
			var nextV4El = document.getElementById('zora-geoip-v4-path');
			var nextV6El = document.getElementById('zora-geoip-v6-path');
			var nextSave = document.getElementById('zora-geoip-save');
			if (nextV4El) nextV4El.value = prevV4;
			if (nextV6El) nextV6El.value = prevV6;
			if (nextSave) nextSave.classList.add('is-dirty');
		}
		this.bindGeoipHandlers();
	},

	startGeoipPoll: function() {
		var self = this;
		if (this._geoipPollTimer) return;
		var inFlight = false;
		this._geoipPollTimer = setInterval(function() {
			if (self.section !== 'feeds' || !self.hostEl || self.hostEl.hidden) {
				self.stopGeoipPoll();
				return;
			}
			if (inFlight) return;
			inFlight = true;
			safeCall(zrpc.callGeoipStatus ? zrpc.callGeoipStatus() : Promise.resolve({})).then(function(st) {
				inFlight = false;
				if (self.section !== 'feeds') { self.stopGeoipPoll(); return; }
				var dl = (st && st.download && typeof st.download === 'object') ? st.download : {};
				var state = String(dl.state || 'idle').toLowerCase();
				if (state === 'downloading') {
					self.updateGeoipCardDom(st);
				} else {
					self.stopGeoipPoll();
					if (state === 'done') {
						toast(L('GeoIP 离线库下载完成并已生效', 'GeoIP database downloaded and active'), 'ok');
						self.renderFeeds(true);
					} else if (state === 'error') {
						toast(L('GeoIP 下载失败：', 'GeoIP download failed: ') + String(dl.error || dl.message || 'unknown'), 'danger');
						self.updateGeoipCardDom(st);
					} else {
						self.updateGeoipCardDom(st);
					}
				}
			});
		}, 2000);
	},

	bindGeoipHandlers: function() {
		var self = this;
		var card = document.getElementById('zora-feeds-geoip-card');
		if (!card) return;
		var curG = this.geoipData || {};
		if (curG.download && String(curG.download.state || '').toLowerCase() === 'downloading') {
			this.startGeoipPoll();
		}
		var triggerDownload = function(btn, id, url) {
			var origTxt = btn.textContent;
			btn.disabled = true;
			btn.textContent = L('启动中…', 'Starting…');
			zrpc.callGeoipDownload(id || '', url || '').then(function(res) {
				if (res && res.success === false) throw new Error(res.error || L('启动下载失败', 'Failed to start download'));
				return safeCall(zrpc.callGeoipStatus()).then(function(st) {
					var dl = (st && st.download && typeof st.download === 'object') ? st.download : {};
					var state = String(dl.state || (res && res.state) || '').toLowerCase();
					if (state === 'downloading') {
						toast(L('已开始后台下载 GeoIP 离线库…', 'Started GeoIP download…'), 'info');
						self.updateGeoipCardDom(st);
						self.startGeoipPoll();
					} else if (state === 'error') {
						toast(L('GeoIP 下载失败：', 'GeoIP download failed: ') + String(dl.error || dl.message || 'unknown'), 'danger');
						self.updateGeoipCardDom(st);
					} else {
						toast(L('GeoIP 离线库下载完成并已生效', 'GeoIP database downloaded and active'), 'ok');
						self.renderFeeds(true);
					}
				});
			}).catch(function(e) {
				btn.disabled = false;
				btn.textContent = origTxt;
				toast((e && e.message) || L('下载失败', 'Download failed'), 'danger');
			});
		};
		card.querySelectorAll('[data-geoip-dl]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var id = btn.getAttribute('data-geoip-dl') || '';
				if (!id) return;
				triggerDownload(btn, id, '');
			});
		});
		card.querySelectorAll('[data-geoip-del]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var target = btn.getAttribute('data-geoip-del') || '';
				var lbl = btn.getAttribute('data-geoip-del-lbl') || target;
				if (!target) return;
				zConfirm(L('确认删除已下载的「' + lbl + '」离线库？删除后将自动回退至本机复用库或未安装状态。', 'Delete managed "' + lbl + '" database? Zora will fall back to auto-detected local files if available.'), {
					title: L('删除 GeoIP 离线库', 'Delete GeoIP Database'),
					confirmText: L('确认删除', 'Delete'),
					danger: true
				}).then(function(ok) {
					if (!ok) return;
					runBtn(btn, function() { return zrpc.callGeoipDel(target); }, function() {
						toast(L('已删除「' + lbl + '」离线库', 'Deleted "' + lbl + '" database'), 'ok');
						self.renderFeeds(true);
					}, L('删除失败', 'Delete failed'), true);
				});
			});
		});
		var customDlBtn = document.getElementById('zora-geoip-custom-dl');
		if (customDlBtn) {
			customDlBtn.addEventListener('click', function() {
				var url = gTrim('zora-geoip-custom-url');
				if (!url || !/^https?:\/\//i.test(url)) {
					toast(L('请输入有效的 http(s):// .xdb 下载地址', 'Enter a valid http(s):// .xdb download URL'), 'warn');
					return;
				}
				triggerDownload(customDlBtn, 'custom', url);
			});
		}
		var saveBtn = document.getElementById('zora-geoip-save');
		if (saveBtn) {
			saveBtn.addEventListener('click', function() {
				var payload = {
					v4_path: gTrim('zora-geoip-v4-path'),
					v6_path: gTrim('zora-geoip-v6-path')
				};
				saveBtn.disabled = true;
				zrpc.callGeoipSet(JSON.stringify(payload)).then(function() {
					saveBtn.classList.remove('is-dirty');
					self.updateDirtyBar();
					toast(L('GeoIP 路径配置已保存并生效', 'GeoIP path settings saved'), 'ok');
					self.renderFeeds(true);
				}).catch(function(e) {
					saveBtn.disabled = false;
					toast((e && e.message) || L('保存失败', 'Save failed'), 'danger');
				});
			});
		}
	}
});
