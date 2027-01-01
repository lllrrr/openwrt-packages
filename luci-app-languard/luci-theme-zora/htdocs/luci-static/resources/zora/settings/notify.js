'use strict';
'require baseclass';
'require zora.dom as dom';
'require zora.i18n as zi18n';
'require zora.rpc as zrpc';
'require zora.ui_controls as zui';
'require zora.widgets as zwidgets';
'require zora.settings.shared as S';

var esc = S.esc, safeCall = S.safeCall, toast = S.toast, TOGGLE_CHECK_SVG = S.TOGGLE_CHECK_SVG, L = S.L, setCollapseOpen = S.setCollapseOpen;

function getNotifyEventLabels() {
	return {
		auto_block: L('自动封禁攻击源', 'Auto-Block Attacker'), new_device: L('新设备接入提示', 'New Device Joined'),
		expire: L('封禁到期解除', 'Block Expired'), final_fallback: L('节点组兜底回落', 'Final Fallback'),
		dep_down: L('依赖服务离线', 'Service Down'), dep_up: L('依赖服务恢复', 'Service Recovered'),
		daily_report: L('每日流量日报', 'Daily Traffic Report'), sys_alert: L('内存 / OOM / CT 告警', 'Memory / OOM / CT Alert'),
		qos_alert: L('QoSmate 丢包异常', 'QoSmate Drop Alert'),
		autodirect_change: L('自动直连变动/异常', 'Auto-Direct Changes / Errors'),
		autodirect_patrol: L('自动直连检查摘要', 'Auto-Direct Check Summary'),
		app_quota: L('应用时长预警 / 超额', 'App Duration Quota Alert')
	};
}

function cleanChannelName(raw) { return String(zrpc.stripEmoji(raw) || '').trim().replace(/[\s,:;，。：；\-–—·\/]+$/, ''); }

return baseclass.extend({
	/* ======================================================================
	   SECTION 6: NOTIFICATIONS, DAILY DIGEST & ALERT THRESHOLDS
	   ====================================================================== */
	renderNotify: function(silent) {
		var self = this;
		if (!silent) this.bodyEl.innerHTML = zui.skeletonSettingsGridHtml();
		Promise.all([
			safeCall(zrpc.callNotifyGet()),
			safeCall(zrpc.callAlertCfgGet())
		]).then(function(res) {
			if (self.section !== 'notify') return;
			self.notifyData = {
				notify: res[0] || {},
				alertCfg: (res[1] && res[1].config) || {},
				lastReportDay: (res[1] && res[1].last_report_day) || ''
			};
			self.paintPreservingScroll(silent, function() { self.paintNotify(); });
		});
	},

	bindNotifyEvents: function() {
		zui.bindSteppers(this.bodyEl);
	},

	paintNotify: function() {
		var self = this;
		var s = this.notifyData || {};
		var n = s.notify || {};
		var channels = n.channels || [];
		var evNames = n.event_names || ['auto_block', 'new_device', 'expire', 'final_fallback', 'dep_down', 'dep_up', 'daily_report', 'sys_alert', 'qos_alert', 'autodirect_change', 'autodirect_patrol', 'app_quota'];
		var evMap = n.events || {};
		var ac = s.alertCfg || {};
		var lastReportDay = s.lastReportDay || '';
		var notifyEventLabels = getNotifyEventLabels();
		var dgHourRaw = ac.report_hour !== undefined ? Number(ac.report_hour) : 8;
		var dgHour = (isFinite(dgHourRaw) && dgHourRaw >= 0 && dgHourRaw <= 23) ? Math.floor(dgHourRaw) : 8;
		var dgHourOpts = '';
		for (var gh = 0; gh < 24; gh++) {
			var ghLabel = (gh < 10 ? '0' : '') + gh + ':00';
			dgHourOpts += '<option value="' + gh + '"' + (gh === dgHour ? ' selected' : '') + '>' + ghLabel + '</option>';
		}
		var dgSections = (ac.report_sections && typeof ac.report_sections === 'object') ? ac.report_sections : {};
		var dgSecOn = function(k, fb) { return dgSections[k] === undefined ? fb : !!dgSections[k]; };
		var dgDays = Array.isArray(ac.report_days) ? ac.report_days.map(Number) : [1, 2, 3, 4, 5, 6, 7];
		var dgMode = (ac.report_mode === 'anomaly_only') ? 'anomaly_only' : 'always';
		var dgFormat = (ac.report_format === 'detailed') ? 'detailed' : 'compact';
		var dayLabels = [L('周一', 'Mon'), L('周二', 'Tue'), L('周三', 'Wed'), L('周四', 'Thu'), L('周五', 'Fri'), L('周六', 'Sat'), L('周日', 'Sun')];
		var NT_ALERT_EVENTS = ['auto_block', 'final_fallback', 'dep_down', 'sys_alert', 'qos_alert', 'autodirect_change', 'app_quota'];
		var NT_DIGEST_EVENTS = ['daily_report', 'autodirect_patrol'];
		var ntPresetOf = function(evs) {
			if (!Array.isArray(evs) || !evs.length) return 'all';
			var norm = function(a) { return a.slice().sort().join(','); };
			if (norm(evs) === norm(NT_ALERT_EVENTS)) return 'alerts';
			if (norm(evs) === norm(NT_DIGEST_EVENTS)) return 'digest';
			return 'custom';
		};
		var ntPresetLabel = function(p) {
			return p === 'all' ? L('全部事件', 'All events') : p === 'alerts' ? L('仅告警', 'Alerts only')
				: p === 'digest' ? L('仅日报/摘要', 'Digest only') : L('自定义', 'Custom');
		};
		var dgSecDefs = [
			{ k: 'traffic', t: L('流量总览', 'Traffic Overview'), fb: true },
			{ k: 'top_clients', t: L('Top 终端', 'Top Clients'), fb: true },
			{ k: 'autodirect', t: L('自动直连摘要', 'Auto-Direct Summary'), fb: true },
			{ k: 'security', t: L('安全与新设备', 'Security & New Devices'), fb: true },
			{ k: 'dns_block', t: L('DNS 拦截', 'DNS Blocks'), fb: false },
			{ k: 'proxy_ledger', t: L('代理账本', 'Proxy Ledger'), fb: false },
			{ k: 'apps', t: L('应用统计', 'Apps'), fb: false },
			{ k: 'health', t: L('系统健康', 'System Health'), fb: false }
		];

		this.bodyEl.innerHTML =
			'<div class="zora-settings-grid">' +
				/* Left Column: Notification Hub */
				'<div class="zora-settings-stack">' +
					'<article class="bento-card zora-set-card" id="zora-nt-hub-card">' +
						'<div class="card-head">' +
							'<div style="min-width:0;flex:1;">' +
								'<h2 class="card-title">' + esc(L('通知中心', 'Notification Hub')) + '</h2>' +
								'<p class="zora-card-desc">' + esc(L('管理 Bark / Webhook / Telegram 渠道、全局事件开关与渠道级分流', 'Manage Bark / Webhook / Telegram channels, global events, and per-channel routing')) + '</p>' +
							'</div>' +
						'</div>' +
						'<div class="zora-set-stack">' +
							'<div class="zora-form-grid-2">' +
								'<label class="zora-field"><span>' + esc(L('渠道类型', 'Channel Type')) + '</span><select class="zora-select" id="zora-nt-type"><option value="bark">' + esc(L('Bark (iOS 推送)', 'Bark (iOS Push)')) + '</option><option value="webhook">Webhook (JSON POST)</option><option value="telegram">Telegram Bot</option></select></label>' +
								'<label class="zora-field"><span>' + esc(L('备注名称', 'Label')) + '</span><input type="text" class="zora-input" id="zora-nt-name" placeholder="' + esc(L('例如：iPhone Bark', 'e.g. iPhone Bark')) + '"></label>' +
							'</div>' +
							'<div id="zora-nt-url-wrap"><label class="zora-field"><span>' + esc(L('推送 URL', 'Push URL')) + '</span><input type="text" class="zora-input mono" id="zora-nt-url" placeholder="https://api.day.app/YOUR_KEY/"></label></div>' +
							'<div id="zora-nt-tg-wrap" hidden class="zora-form-grid-2">' +
								'<label class="zora-field"><span>Bot Token</span><input type="text" class="zora-input mono" id="zora-nt-token" placeholder="123456:ABC-DEF..."></label>' +
								'<label class="zora-field"><span>Chat ID</span><input type="text" class="zora-input mono" id="zora-nt-chat" placeholder="987654321"></label>' +
							'</div>' +
							'<div class="zora-btn-row"><button type="button" class="btn-tactile" id="zora-nt-add">+ ' + esc(L('添加渠道', 'Add Channel')) + '</button></div>' +
							'<div class="zora-list-stack">' +
								(channels.length ? channels.map(function(c) {
									var tgt = c.type === 'telegram' ? ('chat ' + (c.chat || '?')) : (c.url || '');
									var chName = cleanChannelName(c.name);
									var evs = Array.isArray(c.events) ? c.events : [];
									var preset = ntPresetOf(evs);
									var evChecks = evNames.map(function(ev) {
										var on = evs.length === 0 || evs.indexOf(ev) >= 0;
										return '<button type="button" class="micro-pill zora-toggle-chip' + (on ? ' is-on' : '') + '" data-nt-ch-ev="' + esc(ev) + '" data-nt-ch-id="' + esc(c.id) + '" aria-pressed="' + (on ? 'true' : 'false') + '"><span class="zora-toggle-box" aria-hidden="true">' + TOGGLE_CHECK_SVG + '</span><span>' + esc(notifyEventLabels[ev] || ev) + '</span></button>';
									}).join('');
									var presetBtn = function(key, label) {
										return '<button type="button" class="micro-pill is-xs' + (preset === key ? ' is-on' : '') + '" data-nt-preset="' + key + '" data-nt-ch-id="' + esc(c.id) + '" aria-pressed="' + (preset === key ? 'true' : 'false') + '">' + esc(label) + '</button>';
									};
									return '<div class="zora-nt-channel" data-nt-ch-wrap="' + esc(c.id) + '">' +
										'<div class="zora-compact-row">' +
											'<div class="zora-compact-main">' +
												'<span class="badge-pill ' + (c.enabled ? 'is-ok' : '') + '">' + esc(c.type) + '</span>' +
												(chName ? '<strong>' + esc(chName) + '</strong>' : '') +
												'<span class="zora-muted-note mono" title="' + esc(String(tgt)) + '" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:190px;display:inline-block;vertical-align:bottom;">' + esc(String(tgt)) + '</span>' +
												'<span class="badge-pill is-xs" data-nt-route-lbl="' + esc(c.id) + '" style="flex-shrink:0;">' + esc(ntPresetLabel(preset)) + '</span>' +
											'</div>' +
											'<div class="zora-compact-actions">' +
												'<button type="button" class="btn-ghost" data-nt-test="' + esc(c.id) + '">' + esc(L('测试', 'Test')) + '</button>' +
												'<button type="button" class="btn-ghost" data-nt-route="' + esc(c.id) + '" aria-expanded="false">' + esc(L('分流', 'Route')) + '</button>' +
												'<button type="button" class="btn-ghost" data-nt-tog="' + esc(c.id) + '" data-nt-en="' + (c.enabled ? '0' : '1') + '">' + esc(c.enabled ? L('暂停', 'Pause') : L('启用', 'Enable')) + '</button>' +
												'<button type="button" class="btn-ghost is-danger-txt" data-nt-del="' + esc(c.id) + '">' + esc(L('删除', 'Delete')) + '</button>' +
											'</div>' +
										'</div>' +
										'<div class="zora-collapse" data-nt-route-panel="' + esc(c.id) + '" aria-hidden="true" inert>' +
											'<div class="zora-collapse-inner">' +
												'<div class="zora-nt-route-panel">' +
													'<div class="zora-btn-row">' +
														presetBtn('all', L('全部', 'All')) +
														presetBtn('alerts', L('仅告警', 'Alerts only')) +
														presetBtn('digest', L('仅日报/摘要', 'Digest only')) +
													'</div>' +
													'<div class="zora-day-pills zora-toggle-group">' + evChecks + '</div>' +
													'<div class="zora-muted-note">' + esc(L('未选择则接收全部已开启事件；预设会立即保存到该渠道。', 'No selection receives all enabled events; presets save immediately for this channel.')) + '</div>' +
												'</div>' +
											'</div>' +
										'</div>' +
									'</div>';
								}).join('') : '<div class="zora-muted-note">' + esc(L('暂无通知渠道', 'No notification channels')) + '</div>') +
							'</div>' +
							'<div class="zora-divider"></div>' +
							'<div>' +
								'<div class="zora-field-label" style="margin:0;">' + esc(L('全局推送事件', 'Global Alert Events')) + '</div>' +
								'<p class="zora-muted-note" style="margin:2px 0 8px;">' + esc(L('全局开关决定哪些事件允许推送；每个渠道可再用「分流」缩小范围。', 'Global switches gate events; use Route on each channel to narrow further.')) + '</p>' +
								'<div class="zora-day-pills zora-toggle-group" id="zora-nt-events">' +
									evNames.map(function(ev) {
										var on = evMap[ev] !== false;
										return '<button type="button" class="micro-pill zora-toggle-chip' + (on ? ' is-on' : '') + '" data-nt-ev="' + esc(ev) + '" aria-pressed="' + (on ? 'true' : 'false') + '"><span class="zora-toggle-box" aria-hidden="true">' + TOGGLE_CHECK_SVG + '</span><span>' + esc(notifyEventLabels[ev] || ev) + '</span></button>';
									}).join('') +
								'</div>' +
								'<div class="zora-btn-row" style="margin-top:10px;">' +
									'<button type="button" class="btn-tactile is-primary" id="zora-nt-events-save">' + esc(L('保存事件开关', 'Save Events')) + '</button>' +
								'</div>' +
							'</div>' +
						'</div>' +
					'</article>' +
				'</div>' +

				/* Right Column: Daily Digest + Alert Thresholds */
				'<div class="zora-settings-stack">' +
					'<article class="bento-card zora-set-card" id="zora-dg-card">' +
						'<div class="card-head">' +
							'<div style="min-width:0;flex:1;">' +
								'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
									'<h2 class="card-title">' + esc(L('每日日报', 'Daily Digest')) + '</h2>' +
									'<button type="button" class="zora-switch" id="zora-dg-en" role="switch" aria-checked="' + (evMap.daily_report !== false ? 'true' : 'false') + '" title="' + esc(L('启用或停用每日日报事件', 'Enable or disable daily report event')) + '"></button>' +
								'</div>' +
								'<p class="zora-card-desc">' + esc(L('每天在设定整点推送昨日 24 小时汇总；零流量自动跳过', 'Sends yesterday\u2019s 24h digest at the configured hour; zero-traffic days are skipped')) + '</p>' +
							'</div>' +
							'<div class="zora-btn-row">' +
								'<button type="button" class="btn-tactile" id="zora-dg-preview">' + esc(L('预览', 'Preview')) + '</button>' +
								'<button type="button" class="btn-tactile" id="zora-ac-test-report">' + esc(L('试发', 'Send Test')) + '</button>' +
							'</div>' +
						'</div>' +
						'<div class="zora-set-stack">' +
							'<p class="zora-muted-note" style="margin:0;">' +
								esc(L('上次已发: ', 'Last sent: ')) + '<span class="mono">' + esc(lastReportDay || L('暂无', 'None')) + '</span>' +
							'</p>' +
							'<div class="zora-dg-inline-row">' +
								'<label class="zora-field zora-dg-compact-field" title="' + esc(L('次日 0–23 时', 'Next day 0–23h')) + '"><span>' + esc(L('发送时间', 'Hour')) + '</span><select class="zora-select tabular" id="zora-ac-hour" style="width:auto;min-width:86px;">' + dgHourOpts + '</select></label>' +
								'<div class="zora-field zora-dg-compact-field" title="' + esc(L('排行数量 1–10', 'Top N items (1–10)')) + '"><label for="zora-ac-top">' + esc(L('Top N 数量', 'Top N')) + '</label>' + zui.buildStepperHtml({ id: 'zora-ac-top', min: 1, max: 10, step: 1, value: ac.report_top !== undefined ? ac.report_top : 3 }) + '</div>' +
								'<div class="zora-field zora-dg-compact-field"><span>' + esc(L('消息格式', 'Format')) + '</span>' +
									'<div class="seg-control" id="zora-dg-format">' +
										'<button type="button" class="seg-btn' + (dgFormat === 'compact' ? ' is-active' : '') + '" data-dg-format="compact">' + esc(L('精简', 'Compact')) + '</button>' +
										'<button type="button" class="seg-btn' + (dgFormat === 'detailed' ? ' is-active' : '') + '" data-dg-format="detailed">' + esc(L('详细', 'Detailed')) + '</button>' +
									'</div>' +
								'</div>' +
								'<div class="zora-field zora-dg-compact-field"><span>' + esc(L('发送模式', 'Mode')) + '</span>' +
									'<div class="seg-control" id="zora-dg-mode">' +
										'<button type="button" class="seg-btn' + (dgMode === 'always' ? ' is-active' : '') + '" data-dg-mode="always">' + esc(L('每天发送', 'Always')) + '</button>' +
										'<button type="button" class="seg-btn' + (dgMode === 'anomaly_only' ? ' is-active' : '') + '" data-dg-mode="anomaly_only">' + esc(L('仅异常', 'Anomaly')) + '</button>' +
									'</div>' +
								'</div>' +
							'</div>' +
							'<div>' +
								'<div class="zora-field-label" style="margin-bottom:6px;">' + esc(L('发送星期', 'Send Days')) + '</div>' +
								'<div class="zora-day-pills zora-toggle-group" id="zora-dg-days">' +
									dayLabels.map(function(dl, idx) {
										var on = dgDays.indexOf(idx + 1) >= 0;
										return '<button type="button" class="micro-pill zora-toggle-chip' + (on ? ' is-on' : '') + '" data-dg-day="' + (idx + 1) + '" aria-pressed="' + (on ? 'true' : 'false') + '">' + esc(dl) + '</button>';
									}).join('') +
								'</div>' +
							'</div>' +
							'<div>' +
								'<div class="zora-field-label" style="margin-bottom:6px;">' + esc(L('包含内容模块', 'Content Sections')) + '</div>' +
								'<div class="zora-chip-toggles" id="zora-dg-sections">' +
									dgSecDefs.map(function(sec) {
										var on = dgSecOn(sec.k, sec.fb);
										return '<label class="zora-check-pill' + (on ? ' is-on' : '') + '"><input type="checkbox" data-dg-sec="' + esc(sec.k) + '" ' + (on ? 'checked' : '') + '><span>' + esc(sec.t) + '</span></label>';
									}).join('') +
								'</div>' +
							'</div>' +
							'<div class="zora-collapse" id="zora-dg-preview-box" aria-hidden="true" inert>' +
								'<div class="zora-collapse-inner">' +
									'<div class="zora-dg-preview-box">' +
										'<div class="zora-field-label" id="zora-dg-preview-title"></div>' +
										'<pre class="zora-dg-preview-body mono" id="zora-dg-preview-body"></pre>' +
										'<div class="zora-muted-note mono" id="zora-dg-preview-meta"></div>' +
									'</div>' +
								'</div>' +
							'</div>' +
							'<div class="zora-btn-row">' +
								'<button type="button" class="btn-tactile is-primary" id="zora-dg-save">' + esc(L('保存日报设置', 'Save Digest Settings')) + '</button>' +
							'</div>' +
						'</div>' +
					'</article>' +

					'<article class="bento-card zora-set-card" id="zora-ac-card">' +
						'<div class="card-head">' +
							'<div style="min-width:0;flex:1;">' +
								'<h2 class="card-title">' + esc(L('系统告警阈值', 'Alert Thresholds')) + '</h2>' +
								'<p class="zora-card-desc">' + esc(L('Conntrack、可用内存、OOM 与 QoSmate 1:11 丢包的故障阈值', 'Fault thresholds for conntrack, free memory, OOM, and QoSmate 1:11 drops')) + '</p>' +
							'</div>' +
						'</div>' +
						'<div class="zora-set-stack">' +
							'<div class="zora-form-grid-2">' +
								'<div class="zora-field"><label for="zora-ac-ct">' + esc(L('CT 阈值 (%)', 'Conntrack (%)')) + '</label>' + zui.buildStepperHtml({ id: 'zora-ac-ct', min: 20, max: 99, step: 1, value: ac.ct_pct !== undefined ? ac.ct_pct : 80 }) + '</div>' +
								'<div class="zora-field"><label for="zora-ac-mem">' + esc(L('可用内存 (MB)', 'Min Free Mem (MB)')) + '</label>' + zui.buildStepperHtml({ id: 'zora-ac-mem', min: 32, max: 1500, step: 10, value: ac.mem_avail_mb !== undefined ? ac.mem_avail_mb : 200 }) + '</div>' +
								'<div class="zora-field"><label for="zora-ac-syscd">' + esc(L('冷却时间 (分)', 'Cooldown (min)')) + '</label>' + zui.buildStepperHtml({ id: 'zora-ac-syscd', min: 5, max: 1440, step: 5, value: ac.sys_cooldown_min !== undefined ? ac.sys_cooldown_min : 30 }) + '</div>' +
								'<div class="zora-field"><label for="zora-ac-qosdrop">' + esc(L('1:11 丢包阈值', '1:11 Drop Min')) + '</label>' + zui.buildStepperHtml({ id: 'zora-ac-qosdrop', min: 1, max: 1000, step: 1, value: ac.qos_rt_drop_min !== undefined ? ac.qos_rt_drop_min : 1 }) + '</div>' +
							'</div>' +
							'<div class="zora-chip-toggles">' +
								'<label class="zora-check-pill' + (ac.oom_enabled !== false ? ' is-on' : '') + '"><input type="checkbox" id="zora-ac-oom" ' + (ac.oom_enabled !== false ? 'checked' : '') + '><span>' + esc(L('OOM 杀进程告警', 'OOM Kill Alert')) + '</span></label>' +
								'<label class="zora-check-pill' + (ac.qos_check_down !== false ? ' is-on' : '') + '"><input type="checkbox" id="zora-ac-qosdn" ' + (ac.qos_check_down !== false ? 'checked' : '') + '><span>' + esc(L('QoSmate 掉线检测', 'QoSmate Down Check')) + '</span></label>' +
								'<input type="hidden" id="zora-ac-qoscd" value="' + esc(ac.qos_cooldown_min !== undefined ? ac.qos_cooldown_min : 30) + '">' +
							'</div>' +
							'<div class="zora-btn-row">' +
								'<button type="button" class="btn-tactile is-primary" id="zora-ac-save">' + esc(L('保存告警阈值', 'Save Thresholds')) + '</button>' +
							'</div>' +
						'</div>' +
					'</article>' +
				'</div>' +
			'</div>';
		this.bindNotifyEvents();

		var ntType = document.getElementById('zora-nt-type');
		var ntUrlWrap = document.getElementById('zora-nt-url-wrap');
		var ntTgWrap = document.getElementById('zora-nt-tg-wrap');
		if (ntType) {
			ntType.addEventListener('change', function() {
				var isTg = ntType.value === 'telegram';
				ntUrlWrap.hidden = isTg;
				ntTgWrap.hidden = !isTg;
			});
		}

		var ntAdd = document.getElementById('zora-nt-add');
		if (ntAdd) {
			ntAdd.addEventListener('click', function() {
				var type = ntType.value;
				var name = document.getElementById('zora-nt-name').value.trim();
				var url = document.getElementById('zora-nt-url').value.trim();
				var token = document.getElementById('zora-nt-token').value.trim();
				var chat = document.getElementById('zora-nt-chat').value.trim();
				ntAdd.disabled = true;
				zrpc.callNotifyAdd(type, name, url, token, chat).then(function(res) {
					if (res && res.success === false) throw new Error(res.error || L('添加失败', 'Add failed'));
					toast(L('已添加通知渠道', 'Notification channel added'), 'ok');
					self.renderNotify(true);
				}).catch(function(e) {
					ntAdd.disabled = false;
					toast(e.message || L('添加失败', 'Add failed'), 'danger');
				});
			});
		}

		this.bodyEl.querySelectorAll('[data-nt-test]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				btn.disabled = true;
				zrpc.callNotifyTest(btn.getAttribute('data-nt-test')).then(function(res) {
					if (res && res.success === false) throw new Error(res.error || L('测试发送失败', 'Test failed'));
					toast(L('测试消息已发送', 'Test alert sent'), 'ok');
				}).catch(function(e) {
					toast(e.message || L('发送失败', 'Send failed'), 'danger');
				}).finally(function() { btn.disabled = false; });
			});
		});

		this.bodyEl.querySelectorAll('[data-nt-tog]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				zrpc.callNotifyToggle(btn.getAttribute('data-nt-tog'), btn.getAttribute('data-nt-en')).then(function() {
					toast(L('已更新通知渠道状态', 'Channel status updated'), 'ok');
					self.renderNotify(true);
				}).catch(function(e) { toast(e.message || L('操作失败', 'Operation failed'), 'danger'); });
			});
		});

		this.bodyEl.querySelectorAll('[data-nt-del]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				zrpc.callNotifyDel(btn.getAttribute('data-nt-del')).then(function() {
					toast(L('已删除通知渠道', 'Channel deleted'), 'ok');
					self.renderNotify(true);
				}).catch(function(e) { toast(e.message || L('删除失败', 'Delete failed'), 'danger'); });
			});
		});

		var dgEnSwitch = document.getElementById('zora-dg-en');
		var dailyEventBtn = self.bodyEl.querySelector('#zora-nt-events [data-nt-ev="daily_report"]');
		var syncDailyDigestToggle = function(on) {
			if (dgEnSwitch) dgEnSwitch.setAttribute('aria-checked', on ? 'true' : 'false');
			if (dailyEventBtn) {
				dailyEventBtn.classList.toggle('is-on', !!on);
				dailyEventBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
			}
		};
		var collectGlobalEvents = function() {
			var picked = [];
			self.bodyEl.querySelectorAll('#zora-nt-events [data-nt-ev].is-on').forEach(function(b) {
				picked.push(b.getAttribute('data-nt-ev'));
			});
			return picked;
		};
		var getPersistedEventMap = function() {
			var src = (self.notifyData && self.notifyData.notify && self.notifyData.notify.events) || evMap || {};
			var out = {};
			evNames.forEach(function(ev) { out[ev] = src[ev] !== false; });
			return out;
		};
		var areEventsDirty = function() {
			var persisted = getPersistedEventMap();
			var picked = collectGlobalEvents();
			for (var i = 0; i < evNames.length; i++) {
				var ev = evNames[i];
				if ((picked.indexOf(ev) >= 0) !== persisted[ev]) return true;
			}
			return false;
		};
		var syncEventsDirty = function() {
			var evBtn = document.getElementById('zora-nt-events-save');
			if (evBtn) {
				evBtn.classList.toggle('is-dirty', areEventsDirty());
				self.updateDirtyBar();
			}
		};
		var updateLocalEventMap = function(picked) {
			evNames.forEach(function(ev) { evMap[ev] = picked.indexOf(ev) >= 0; });
			if (self.notifyData && self.notifyData.notify) {
				var em = self.notifyData.notify.events || {};
				evNames.forEach(function(ev) { em[ev] = evMap[ev]; });
				self.notifyData.notify.events = em;
			}
		};
		this.bodyEl.querySelectorAll('#zora-nt-events [data-nt-ev]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var ev = btn.getAttribute('data-nt-ev');
				var next = !btn.classList.contains('is-on');
				btn.classList.toggle('is-on', next);
				btn.setAttribute('aria-pressed', next ? 'true' : 'false');
				if (ev === 'daily_report' && dgEnSwitch) {
					dgEnSwitch.setAttribute('aria-checked', next ? 'true' : 'false');
				}
				syncEventsDirty();
			});
		});
		if (dgEnSwitch) {
			var dgEnBusy = false;
			dgEnSwitch.addEventListener('click', function() {
				if (dgEnBusy) return;
				var prev = dgEnSwitch.getAttribute('aria-checked') === 'true';
				var next = !prev;
				var prevChipOn = dailyEventBtn ? dailyEventBtn.classList.contains('is-on') : prev;
				// Merge ONLY the daily_report bit against persisted events so unsaved chips in #zora-nt-events are never auto-saved.
				var persisted = getPersistedEventMap();
				persisted.daily_report = next;
				var nextPersisted = evNames.filter(function(ev) { return persisted[ev]; });
				dgEnBusy = true;
				dgEnSwitch.disabled = true;
				syncDailyDigestToggle(next);
				zrpc.callNotifyEvents(nextPersisted.join(',')).then(function() {
					updateLocalEventMap(nextPersisted);
					syncEventsDirty();
					toast(next ? L('每日日报事件已开启', 'Daily report event enabled') : L('每日日报事件已关闭', 'Daily report event disabled'), 'ok');
				}).catch(function(e) {
					if (dgEnSwitch) dgEnSwitch.setAttribute('aria-checked', prev ? 'true' : 'false');
					if (dailyEventBtn) {
						dailyEventBtn.classList.toggle('is-on', prevChipOn);
						dailyEventBtn.setAttribute('aria-pressed', prevChipOn ? 'true' : 'false');
					}
					syncEventsDirty();
					toast((e && e.message) || L('保存事件开关失败', 'Failed to save events'), 'danger');
				}).finally(function() {
					dgEnBusy = false;
					dgEnSwitch.disabled = false;
				});
			});
		}

		var refreshAdNotifySummary = function() {
			var box = document.getElementById('zora-ad-notify-summary');
			if (!box) return;
			var em = (self.notifyData && self.notifyData.notify && self.notifyData.notify.events) || evMap;
			var secMap = (self.notifyData && self.notifyData.alertCfg && self.notifyData.alertCfg.report_sections) || dgSections;
			var bits = [];
			if (em.autodirect_change !== false) bits.push(L('变动即时', 'Changes'));
			if (em.autodirect_patrol === true) bits.push(L('自动直连完整摘要', 'Auto-Direct summary'));
			if (secMap.autodirect !== false) bits.push(L('并入日报', 'In digest'));
			var badge = box.querySelector('.badge-pill');
			if (badge) badge.textContent = bits.length ? bits.join(' + ') : L('已关闭', 'Off');
		};
		var ntEvSave = document.getElementById('zora-nt-events-save');
		if (ntEvSave) {
			ntEvSave.addEventListener('click', function() {
				var picked = collectGlobalEvents();
				ntEvSave.disabled = true;
				zrpc.callNotifyEvents(picked.join(',')).then(function() {
					updateLocalEventMap(picked);
					syncDailyDigestToggle(picked.indexOf('daily_report') >= 0);
					refreshAdNotifySummary();
					ntEvSave.classList.remove('is-dirty');
					self.updateDirtyBar();
					toast(L('全局事件开关已保存', 'Global alert events saved'), 'ok');
				}).catch(function(e) {
					toast((e && e.message) || L('保存事件开关失败', 'Failed to save events'), 'danger');
				}).finally(function() {
					ntEvSave.disabled = false;
				});
			});
		}

		var updateChannelRouteUi = function(id, evs) {
			var sid = String(id);
			var wrap = self.bodyEl.querySelector('[data-nt-ch-wrap="' + sid + '"]');
			if (!wrap) return;
			var preset = ntPresetOf(evs);
			var lbl = wrap.querySelector('[data-nt-route-lbl]');
			if (lbl) lbl.textContent = ntPresetLabel(preset);
			wrap.querySelectorAll('[data-nt-preset]').forEach(function(b) {
				var on = b.getAttribute('data-nt-preset') === preset;
				b.classList.toggle('is-on', on);
				b.setAttribute('aria-pressed', on ? 'true' : 'false');
			});
			wrap.querySelectorAll('[data-nt-ch-ev]').forEach(function(b) {
				var ev = b.getAttribute('data-nt-ch-ev');
				var on = evs.length === 0 || evs.indexOf(ev) >= 0;
				b.classList.toggle('is-on', on);
				b.setAttribute('aria-pressed', on ? 'true' : 'false');
			});
			if (self.notifyData && self.notifyData.notify && self.notifyData.notify.channels) {
				self.notifyData.notify.channels.forEach(function(c) {
					if (String(c.id) === sid) c.events = evs.length ? evs.slice() : null;
				});
			}
		};

		this.bodyEl.querySelectorAll('[data-nt-route]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var id = btn.getAttribute('data-nt-route');
				var panel = self.bodyEl.querySelector('[data-nt-route-panel="' + String(id) + '"]');
				if (!panel) return;
				var show = !panel.classList.contains('is-open');
				setCollapseOpen(panel, show);
				btn.setAttribute('aria-expanded', show ? 'true' : 'false');
			});
		});

		this.bodyEl.querySelectorAll('[data-nt-preset]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var id = btn.getAttribute('data-nt-ch-id');
				var key = btn.getAttribute('data-nt-preset');
				var evs = key === 'all' ? [] : (key === 'alerts' ? NT_ALERT_EVENTS.slice() : NT_DIGEST_EVENTS.slice());
				btn.disabled = true;
				zrpc.callNotifyChannelSet(id, evs.length ? JSON.stringify(evs) : '').then(function() {
					updateChannelRouteUi(id, evs);
					toast(L('渠道分流已更新: ' + ntPresetLabel(key), 'Channel routing updated: ' + ntPresetLabel(key)), 'ok');
				}).catch(function(e) {
					toast((e && e.message) || L('更新渠道分流失败', 'Failed to update channel routing'), 'danger');
				}).finally(function() { btn.disabled = false; });
			});
		});

		this.bodyEl.querySelectorAll('[data-nt-ch-ev]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var id = btn.getAttribute('data-nt-ch-id');
				var wrap = self.bodyEl.querySelector('[data-nt-ch-wrap="' + String(id) + '"]');
				if (!wrap) return;
				var wasOn = btn.classList.contains('is-on');
				btn.classList.toggle('is-on', !wasOn);
				btn.setAttribute('aria-pressed', !wasOn ? 'true' : 'false');
				var picked = [];
				wrap.querySelectorAll('[data-nt-ch-ev].is-on').forEach(function(b) { picked.push(b.getAttribute('data-nt-ch-ev')); });
				var total = wrap.querySelectorAll('[data-nt-ch-ev]').length;
				if (picked.length === 0) {
					btn.classList.add('is-on');
					btn.setAttribute('aria-pressed', 'true');
					toast(L('至少保留一个事件；如需接收全部请选择「全部」预设', 'Keep at least one event; choose All preset to receive everything'), 'warn');
					return;
				}
				var allOn = picked.length === total;
				var payload = allOn ? '' : JSON.stringify(picked);
				zrpc.callNotifyChannelSet(id, payload).then(function() {
					updateChannelRouteUi(id, allOn ? [] : picked);
				}).catch(function(e) {
					btn.classList.toggle('is-on', wasOn);
					btn.setAttribute('aria-pressed', wasOn ? 'true' : 'false');
					toast((e && e.message) || L('更新渠道分流失败', 'Failed to update channel routing'), 'danger');
				});
			});
		});

		this.bodyEl.querySelectorAll('.zora-check-pill input[type="checkbox"]').forEach(function(cb) {
			cb.addEventListener('change', function() {
				var lbl = cb.closest ? cb.closest('label') : null;
				if (lbl) lbl.classList.toggle('is-on', !!cb.checked);
			});
		});

		var markDigestDirty = function() {
			var dgBtn = document.getElementById('zora-dg-save');
			if (dgBtn && !dgBtn.disabled) { dgBtn.classList.add('is-dirty'); self.updateDirtyBar(); }
		};
		this.bodyEl.querySelectorAll('#zora-dg-format [data-dg-format], #zora-dg-mode [data-dg-mode]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var parent = btn.parentNode;
				if (!parent) return;
				parent.querySelectorAll('.seg-btn').forEach(function(b) { b.classList.remove('is-active'); });
				btn.classList.add('is-active');
				markDigestDirty();
			});
		});

		this.bodyEl.querySelectorAll('#zora-dg-days [data-dg-day]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var next = !btn.classList.contains('is-on');
				btn.classList.toggle('is-on', next);
				btn.setAttribute('aria-pressed', next ? 'true' : 'false');
				markDigestDirty();
			});
		});

		var acVal = function(id, fb) {
			var el = document.getElementById(id);
			return (el && String(el.value || '') !== '') ? String(el.value) : String(fb);
		};
		var acChk = function(id) {
			var el = document.getElementById(id);
			return (el && el.checked) ? '1' : '0';
		};
		var collectThresholdFields = function() {
			return [
				acVal('zora-ac-ct', ac.ct_pct !== undefined ? ac.ct_pct : 80),
				acVal('zora-ac-mem', ac.mem_avail_mb !== undefined ? ac.mem_avail_mb : 200),
				acChk('zora-ac-oom'),
				acVal('zora-ac-syscd', ac.sys_cooldown_min !== undefined ? ac.sys_cooldown_min : 30),
				acChk('zora-ac-qosdn'),
				acVal('zora-ac-qosdrop', ac.qos_rt_drop_min !== undefined ? ac.qos_rt_drop_min : 1),
				acVal('zora-ac-qoscd', ac.qos_cooldown_min !== undefined ? ac.qos_cooldown_min : 30)
			];
		};
		var collectDigestHourTop = function() {
			return [
				acVal('zora-ac-hour', ac.report_hour !== undefined ? ac.report_hour : 8),
				acVal('zora-ac-top', ac.report_top !== undefined ? ac.report_top : 3)
			];
		};
		var collectReportOpts = function() {
			var days = [];
			self.bodyEl.querySelectorAll('#zora-dg-days [data-dg-day].is-on').forEach(function(b) {
				days.push(Number(b.getAttribute('data-dg-day')));
			});
			if (!days.length) days = [1, 2, 3, 4, 5, 6, 7];
			days.sort(function(a, b) { return a - b; });
			var modeBtn = self.bodyEl.querySelector('#zora-dg-mode .seg-btn.is-active');
			var formatBtn = self.bodyEl.querySelector('#zora-dg-format .seg-btn.is-active');
			var sections = {};
			self.bodyEl.querySelectorAll('#zora-dg-sections [data-dg-sec]').forEach(function(cb) {
				sections[cb.getAttribute('data-dg-sec')] = !!cb.checked;
			});
			var topN = Number(acVal('zora-ac-top', ac.report_top !== undefined ? ac.report_top : 3));
			if (!isFinite(topN)) topN = 3;
			topN = Math.max(1, Math.min(10, Math.round(topN)));
			return {
				report_days: days,
				report_mode: modeBtn ? modeBtn.getAttribute('data-dg-mode') : dgMode,
				report_format: formatBtn ? formatBtn.getAttribute('data-dg-format') : dgFormat,
				report_top: topN,
				report_sections: sections
			};
		};

		var acSave = document.getElementById('zora-ac-save');
		if (acSave) {
			acSave.addEventListener('click', function() {
				acSave.disabled = true;
				var fields = collectThresholdFields();
				var args = ['', ''].concat(fields);
				zrpc.callAlertCfgSet.apply(null, args).then(function() {
					if (self.notifyData) {
						var cur = self.notifyData.alertCfg || (self.notifyData.alertCfg = {});
						cur.ct_pct = Number(fields[0]);
						cur.mem_avail_mb = Number(fields[1]);
						cur.oom_enabled = fields[2] === '1';
						cur.sys_cooldown_min = Number(fields[3]);
						cur.qos_check_down = fields[4] === '1';
						cur.qos_rt_drop_min = Number(fields[5]);
						cur.qos_cooldown_min = Number(fields[6]);
					}
					acSave.classList.remove('is-dirty'); self.updateDirtyBar();
					toast(L('告警阈值已保存', 'Alert thresholds saved'), 'ok');
				}).catch(function(e) {
					toast((e && e.message) || L('保存失败', 'Save failed'), 'danger');
				}).finally(function() {
					acSave.disabled = false;
				});
			});
		}

		var dgSave = document.getElementById('zora-dg-save');
		if (dgSave) {
			dgSave.addEventListener('click', function() {
				dgSave.disabled = true;
				var ht = collectDigestHourTop();
				var ropts = collectReportOpts();
				var args = ht.concat(['', '', '', '', '', '', '']);
				args.push(JSON.stringify(ropts));
				zrpc.callAlertCfgSet.apply(null, args).then(function() {
					if (self.notifyData) {
						var cur = self.notifyData.alertCfg || (self.notifyData.alertCfg = {});
						cur.report_hour = Number(ht[0]);
						cur.report_top = ropts.report_top;
						cur.report_days = ropts.report_days;
						cur.report_mode = ropts.report_mode;
						cur.report_format = ropts.report_format;
						cur.report_sections = ropts.report_sections;
					}
					refreshAdNotifySummary();
					dgSave.classList.remove('is-dirty'); self.updateDirtyBar();
					toast(L('每日日报设置已保存', 'Daily Digest settings saved'), 'ok');
				}).catch(function(e) {
					toast((e && e.message) || L('保存失败', 'Save failed'), 'danger');
				}).finally(function() {
					dgSave.disabled = false;
				});
			});
		}

		var doPreview = function(btn) {
			var box = document.getElementById('zora-dg-preview-box');
			var titleEl = document.getElementById('zora-dg-preview-title');
			var bodyEl = document.getElementById('zora-dg-preview-body');
			var metaEl = document.getElementById('zora-dg-preview-meta');
			setCollapseOpen(box, true);
			if (titleEl) titleEl.textContent = L('正在生成预览…', 'Building preview...');
			if (bodyEl) bodyEl.textContent = '';
			if (metaEl) metaEl.textContent = '';
			if (btn) btn.disabled = true;
			zrpc.callDailyReportPreview(JSON.stringify(collectReportOpts())).then(function(res) {
				if (!res || res.success === false) throw new Error((res && res.error) || L('预览失败', 'Preview failed'));
				if (titleEl) titleEl.textContent = res.title || '';
				if (bodyEl) bodyEl.textContent = res.body || '';
				if (metaEl) {
					var m = res.meta || {};
					var parts = [];
					if (m.day || res.day) parts.push(L('日期: ', 'Day: ') + (m.day || res.day));
					if (m.format) parts.push(L('格式: ', 'Format: ') + m.format);
					parts.push(L('仅预览，未发送', 'Preview only, not sent'));
					metaEl.textContent = parts.join(' · ');
				}
			}).catch(function(e) {
				if (titleEl) titleEl.textContent = '';
				if (bodyEl) bodyEl.textContent = '';
				toast((e && e.message) || L('预览失败', 'Preview failed'), 'danger');
			}).finally(function() { if (btn) btn.disabled = false; });
		};
		var dgPreviewBtn = document.getElementById('zora-dg-preview');
		if (dgPreviewBtn) dgPreviewBtn.addEventListener('click', function() { doPreview(dgPreviewBtn); });

		var acTestReport = document.getElementById('zora-ac-test-report');
		if (acTestReport) {
			acTestReport.addEventListener('click', function() {
				acTestReport.disabled = true;
				zrpc.callDailyReportTest().then(function(res) {
					var sent = Number(res && res.sent) || 0;
					var label = (res && (res.title || res.day)) || '';
					if (sent > 0) {
						toast(L('已推送 ', 'Sent ') + label + L('（' + sent + ' 个渠道）', ' (' + sent + ' channel' + (sent === 1 ? '' : 's') + ')'), 'ok');
					} else {
						toast(L('已生成 ', 'Generated ') + label + L('，但未推送到任何渠道（请检查通知渠道或「每日流量日报」事件开关）', ', but 0 channels delivered (check enabled channels or Daily Report event toggle)'), 'warn');
					}
				}).catch(function(e) {
					toast((e && e.message) || L('试发日报失败', 'Test digest failed'), 'danger');
				}).then(function() {
					acTestReport.disabled = false;
				});
			});
		}
	}
});
