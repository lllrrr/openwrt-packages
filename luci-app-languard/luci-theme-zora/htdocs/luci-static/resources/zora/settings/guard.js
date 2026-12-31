'use strict';
'require baseclass';
'require zora.dom as dom';
'require zora.i18n as zi18n';
'require zora.rpc as zrpc';
'require zora.ui_controls as zui';
'require zora.widgets as zwidgets';
'require zora.settings.shared as S';

var esc = S.esc, pad2 = S.pad2, asArr = S.asArr, safeCall = S.safeCall, fmtTime = S.fmtTime, toast = S.toast, CLOSE_SVG = S.CLOSE_SVG, L = S.L, fmtNum = S.fmtNum, fmtRemaining = S.fmtRemaining, gEl = S.gEl, gVal = S.gVal, gTrim = S.gTrim, onClick = S.onClick, emptyBox = S.emptyBox, actBtn = S.actBtn, switchBtn = S.switchBtn, checkPill = S.checkPill, numField = S.numField, toggleRow = S.toggleRow, secCard = S.secCard, runBtn = S.runBtn, bindSwitch = S.bindSwitch, zConfirm = S.zConfirm, formatGeoHtml = S.formatGeoHtml;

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
			safeCall(zrpc.callKnownList()), safeCall(zrpc.callAdguardStatus ? zrpc.callAdguardStatus() : Promise.resolve({}))
		]).then(function(res) {
			if (self.section !== 'guard') return;
			self.guardData = {
				auto: res[0] || {}, proxies: (res[1] && res[1].proxies) || [], ipsRes: res[2] || {},
				domainsRes: res[3] || {}, scheds: (res[4] && res[4].rules) || [], devices: (res[5] && res[5].devices) || [],
				knownRes: res[6] || {}, adguard: res[7] || {}
			};
			self.cache.devices = self.guardData.devices;
			self.paintPreservingScroll(silent, function() { self.paintGuard(); });
		});
	},

	paintGuard: function() {
		var self = this, g = this.guardData || {}, a = g.auto || {}, proxies = g.proxies || [];
		var ips = (g.ipsRes && g.ipsRes.ips) || [], ipTotal = (g.ipsRes && g.ipsRes.count) || ips.length;
		var domRes = g.domainsRes || {}, domains = domRes.items || domRes.domains || [], domAllow = domRes.allow || [];
		var scheds = g.scheds || [], devs = g.devices || [], knownRes = g.knownRes || {};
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
					return '<span class="zora-chip mono">' + esc(p.ip) + '<button type="button" class="zora-chip-x" data-del-proxy="' + esc(p.ip) + '" title="' + esc(L('移除', 'Remove')) + '" aria-label="' + esc(L('移除', 'Remove')) + '">' + CLOSE_SVG + '</button></span>';
				}).join('') : '<span class="zora-muted-note">' + esc(L('尚未配置信任代理', 'No trusted proxies configured')) + '</span>') + '</div>' +
				'<div class="zora-inline-form" style="margin-top:8px;">' +
					'<input type="text" class="zora-input mono" id="zora-g-proxy-ip" placeholder="' + esc(L('反代 IP，如 192.168.1.5', 'Proxy IP, e.g. 192.168.1.5')) + '">' +
					actBtn('+ ' + L('添加代理', 'Add Proxy'), 'btn-tactile', { id: 'zora-g-proxy-add' }) +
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
				'<button type="button" class="btn-tactile is-primary" id="zora-g-dom-add"' + featOffAttr + '>+ ' + esc(L('添加域名', 'Add Domain')) + '</button></div>' +
			'<input type="text" class="zora-input" id="zora-g-dom-filter" value="' + esc(self.guardDomQuery || '') + '" placeholder="' + esc(L('搜索已屏蔽域名…', 'Search blocked domains...')) + '">' +
			'<div class="zora-muted-note" id="zora-g-dom-hint" style="margin:-2px 0 6px;">' + esc(self.formatDomainCountHint(domRes, domains, self.guardDomQuery || '')) + '</div>' +
			'<div class="zora-chip-list zora-chip-scroll" id="zora-g-dom-list">' + self.renderDomainChipsHtml(domains, self.guardDomQuery || '', featOff) + '</div>' +
			'<div class="zora-divider"></div><div><div class="zora-field-label">' + esc(zi18n.t('dom.allowlist_title')) + ' (' + (domRes.allow_count != null ? domRes.allow_count : domAllow.length) + ')</div>' +
				'<p class="zora-muted-note" style="margin:2px 0 8px;">' + esc(zi18n.t('dom.allowlist_hint')) + '</p>' +
				'<div class="zora-inline-form"><input type="text" class="zora-input mono" id="zora-g-dom-allow-val" placeholder="' + esc(zi18n.t('dom.allow_placeholder')) + '"' + featOffAttr + '>' +
					'<button type="button" class="btn-tactile" id="zora-g-dom-allow-add"' + featOffAttr + '>+ ' + esc(zi18n.t('dom.allow_add')) + '</button></div>' +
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
			'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;"><div class="zora-day-pills" id="zora-g-ip-cats" style="flex-shrink:0;">' +
				ipCats.map(function(c) {
					var on = (self.guardIpCat || '') === c.k;
					return '<button type="button" class="micro-pill' + (on ? ' is-on' : '') + '" data-ip-cat="' + c.k + '" aria-pressed="' + (on ? 'true' : 'false') + '">' + esc(c.l) + '</button>';
				}).join('') +
			'</div><input type="text" class="zora-input" id="zora-g-ip-filter" style="flex:1 1 160px;min-width:140px;" placeholder="' + esc(L('过滤 IP / 备注 / 来源…', 'Filter IP, note, or source...')) + '">' +
				actBtn(L('管理规则订阅 →', 'Feeds →'), 'btn-ghost is-xs', { id: 'zora-g-ip-goto-feeds' }) + '</div>' +
			'<div class="zora-scroll-table" id="zora-g-ip-list">' + self.renderIpRowsHtml(ips, '') + '</div>';

		/* Card 4: Reusable Block Schedules (Weekly / Monthly / One-time) */
		var schedBody =
			'<div class="zora-sch-form">' +
				'<input type="text" class="zora-input" id="zora-g-sch-name" placeholder="' + esc(L('策略名称，如：工作日夜间', 'Profile name, e.g. Weeknight')) + '">' +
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
						'<button type="button" class="btn-tactile is-primary" id="zora-g-sch-add">' + esc(L('+ 添加策略', '+ Add Schedule')) + '</button>' +
					'</div>' +
				'</div>' +
			'</div><div class="zora-divider"></div>' +
			'<div><div class="zora-field-label">' + esc(L('已创建策略', 'Saved Profiles')) + ' (' + scheds.length + ')</div><div class="zora-list-stack" style="margin-top:8px;">' +
				(scheds.length ? scheds.map(function(r) {
					var summaryTxt = (zwidgets && typeof zwidgets.formatSchedSummary === 'function') ? zwidgets.formatSchedSummary(r, zi18n.isEn()) : (r.start_at ? (r.start_at + ' → ' + r.end_at) : ((r.start || '') + '–' + (r.stop || '')));
					var titleTxt = zrpc.stripEmoji(r.name) || summaryTxt;
					var bg = asArr(r.bound_groups).filter(Boolean);
					var boundH = bg.length ? dom.badge(L('已绑定: ', 'Bound: ') + bg.join(', ')) : '<span class="zora-muted-note">' + esc(L('未绑定分组', 'Unbound')) + '</span>';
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
				}).join('') : '<div class="zora-muted-note">' + esc(L('暂无定时断网策略', 'No block schedules yet')) + '</div>') + '</div></div>';

		this.bodyEl.innerHTML = '<div class="zora-settings-grid">' +
			'<div class="zora-settings-stack">' +
				secCard(L('登录防护', 'Login Guard'), L('实时检测 SSH 与 LuCI 登录失败，自动写入 inet zora_block', 'Detect SSH and LuCI login failures and auto-ban into inet zora_block'), loginBody, { right: switchBtn('zora-g-auto-sw', !!a.enabled) }) +
				secCard(L('DNS 广告防护', 'DNS Protection'), pauseDesc, dnsBody, { badges: topoBadge + quotaBadge, descId: 'zora-g-dom-desc', right: switchBtn('zora-g-dom-sw', domRes.enabled !== false && !featOff, featOff ? { disabled: true, title: featOffTip } : null) }) +
				secCard(L('终端准入', 'Client Access'), L('管理已封禁终端与待审新设备 · 已信任 ' + (knownRes.trusted || 0) + ' 台', 'Manage blocked clients and pending devices · ' + (knownRes.trusted || 0) + ' trusted'), accessBody, { right: actBtn(L('全部解封', 'Unblock All') + ' (' + blockedDevs.length + ')', 'btn-ghost is-danger-txt', { id: 'zora-g-unblock-all', disabled: !blockedDevs.length }) }) +
			'</div><div class="zora-settings-stack">' +
				secCard(L('IP 封禁', 'IP Blocklist'), L('共 ' + ipTotal + ' 条内核封禁记录（当前显示 ' + ips.length + ' 条）', ipTotal + ' kernel entries total (' + ips.length + ' shown)'), ipBody, { id: 'zora-guard-ip-card', descId: 'zora-g-ip-desc', right: actBtn(L('清空列表', 'Flush All'), 'btn-ghost is-danger-txt', { id: 'zora-g-ip-flush' }) }) +
				secCard(L('定时断网策略', 'Block Schedules'), L('创建可复用的定时断网时间段，在仪表盘「宵禁」卡片中为各分组按需多选绑定', 'Create reusable cutoff time windows, then multi-select them per group in Dashboard → Curfew'), schedBody) +
			'</div></div>';

		this.bindGuardEvents(ips, domains, scheds);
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
			return '<span class="zora-chip mono">' + esc(d.domain) + '<button type="button" class="zora-chip-x" data-del-dom="' + esc(d.domain) + '"' + disAttr + ' aria-label="' + esc(L('移除', 'Remove')) + '">' + CLOSE_SVG + '</button></span>';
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
			return '<span class="zora-chip is-allow mono"' + (note ? (' title="' + esc(note) + '"') : '') + '>' + esc(name) +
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
				(noteTxt ? '<div class="zora-muted-note" style="font-size:11.5px;line-height:1.35;">' + esc(noteTxt) + '</div>' : '') +
				'</div><div class="zora-compact-actions">' + (r.drop_packets ? '<span class="mono zora-muted-note">' + r.drop_packets + ' pkts</span>' : '') +
				actBtn(L('解封', 'Unblock'), 'btn-ghost is-danger-txt', { 'data-del-ip': r.ip }) + '</div></div>';
		}).join('');
	},

	bindGuardEvents: function(ips, domains, scheds) {
		var self = this, curIps = ips || [], curDomains = domains || [], curScheds = scheds || (this.guardData && this.guardData.scheds) || [];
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
				if (schAdd) schAdd.textContent = L('+ 添加策略', '+ Add Schedule');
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
				runBtn(schAdd, function() { return zrpc.callSchedSet(editId, daysStr, st, sp, name, mode, monthStr, startAt, endAt); }, function() {
					editingSchedId = null;
					toast(L('策略已更新', 'Schedule updated'), 'ok');
					self.renderGuard(true);
				}, L('更新失败', 'Update failed'), true);
			} else {
				runBtn(schAdd, function() { return zrpc.callSchedAdd('', daysStr, st, sp, name, mode, monthStr, startAt, endAt); }, function() {
					toast(L('策略已添加', 'Schedule added'), 'ok');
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
