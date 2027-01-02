'use strict';
'require baseclass';
'require zora.dom as dom';
'require zora.i18n as zi18n';
'require zora.rpc as zrpc';
'require zora.icons as zicons';
'require zora.ui_controls as zui';
'require zora.palette as zpalette';
'require zora.settings.shared as S';

var esc = S.esc, safeCall = S.safeCall, fmtBytes = S.fmtBytes, toast = S.toast, L = S.L, actBtn = S.actBtn, toggleRow = S.toggleRow, secCard = S.secCard, segBtns = S.segBtns, getSlowPollSec = S.getSlowPollSec, setSlowPollSec = S.setSlowPollSec, getDnsPollSec = S.getDnsPollSec, setDnsPollSec = S.setDnsPollSec, getHistoryPollSec = S.getHistoryPollSec, setHistoryPollSec = S.setHistoryPollSec, getSiteProbeSec = S.getSiteProbeSec, setSiteProbeSec = S.setSiteProbeSec, getEvlogPollSec = S.getEvlogPollSec, setEvlogPollSec = S.setEvlogPollSec;

/* wait until Overview/Gateway consumers render iface colors before exposing this UI;
   palette.js helpers and the backend iface_colors schema stay ready for that wiring. */
var ENABLE_IFACE_COLOR_UI = false;

var clampColorNum = S.clampColorNum, rgbToHex = S.rgbToHex, hexToRgb = S.hexToRgb, rgbToHsv = S.rgbToHsv, hsvToRgb = S.hsvToRgb, hsvToHex = S.hsvToHex, hexToHsv = S.hexToHsv;

return baseclass.extend({
	rgbToHex: rgbToHex,
	hexToRgb: hexToRgb,
	rgbToHsv: rgbToHsv,
	hsvToRgb: hsvToRgb,
	hsvToHex: hsvToHex,
	hexToHsv: hexToHsv,

	formatWallpaperMeta: function(meta) {
		if (!meta || typeof meta !== 'object') return '';
		var title = String(meta.title || '').trim(), copy = String(meta.copyright || '').trim();
		if (title && copy) return copy.indexOf(title) !== -1 ? copy : (title + ' · ' + copy);
		return copy || title;
	},

	/* ======================================================================
	   SECTION 1: APPEARANCE & LAYOUT
	   ====================================================================== */
	syncAppearanceSegments: function() {
		if (!this.bodyEl || this.section !== 'appearance') return;
		var curPref = document.documentElement.getAttribute('data-zora-pref') || 'auto';
		if (curPref !== 'light' && curPref !== 'dark' && curPref !== 'auto') curPref = 'auto';
		var curPoll = zrpc.getPollIntervalSec();
		var curSlowPoll = getSlowPollSec();
		var curDnsPoll = getDnsPollSec();
		var curHistPoll = getHistoryPollSec();
		var curSiteProbe = getSiteProbeSec();
		var curEvlogPoll = getEvlogPollSec();
		var curWp = (typeof zrpc.getWallpaperMode === 'function') ? zrpc.getWallpaperMode() : (document.documentElement.getAttribute('data-zora-wallpaper') || 'solid');
		var curSurface = (typeof zrpc.getSurfaceMode === 'function') ? zrpc.getSurfaceMode() : (document.documentElement.getAttribute('data-zora-surface') || 'flat');
		if (curSurface !== 'flat' && curSurface !== 'liquid') curSurface = 'flat';
		var curByteUnit = (typeof zrpc.getByteUnitMode === 'function') ? zrpc.getByteUnitMode() : 'si';
		this.bodyEl.querySelectorAll('[data-set-pref]').forEach(function(b) { b.classList.toggle('is-active', b.getAttribute('data-set-pref') === curPref); });
		this.bodyEl.querySelectorAll('[data-set-surface]').forEach(function(b) { b.classList.toggle('is-active', b.getAttribute('data-set-surface') === curSurface); });
		this.bodyEl.querySelectorAll('[data-set-byte-unit]').forEach(function(b) { b.classList.toggle('is-active', b.getAttribute('data-set-byte-unit') === curByteUnit); });
		this.bodyEl.querySelectorAll('[data-set-wallpaper]').forEach(function(b) { b.classList.toggle('is-active', b.getAttribute('data-set-wallpaper') === curWp); });
		var bingRow = this.byId('zora-set-wp-bing-bar'), customPanel = this.byId('zora-set-wp-custom-panel');
		if (bingRow) bingRow.hidden = (curWp !== 'bing');
		if (customPanel) customPanel.hidden = (curWp !== 'custom');
		this.bodyEl.querySelectorAll('[data-set-poll]').forEach(function(b) { b.classList.toggle('is-active', Number(b.getAttribute('data-set-poll')) === curPoll); });
		this.bodyEl.querySelectorAll('[data-set-slow-poll]').forEach(function(b) { b.classList.toggle('is-active', Number(b.getAttribute('data-set-slow-poll')) === curSlowPoll); });
		this.bodyEl.querySelectorAll('[data-set-dns-poll]').forEach(function(b) { b.classList.toggle('is-active', Number(b.getAttribute('data-set-dns-poll')) === curDnsPoll); });
		this.bodyEl.querySelectorAll('[data-set-history-poll]').forEach(function(b) { b.classList.toggle('is-active', Number(b.getAttribute('data-set-history-poll')) === curHistPoll); });
		this.bodyEl.querySelectorAll('[data-set-site-probe]').forEach(function(b) { b.classList.toggle('is-active', Number(b.getAttribute('data-set-site-probe')) === curSiteProbe); });
		this.bodyEl.querySelectorAll('[data-set-evlog-poll]').forEach(function(b) { b.classList.toggle('is-active', Number(b.getAttribute('data-set-evlog-poll')) === curEvlogPoll); });
		var rootEl = document.documentElement;
		var isDark = !!(rootEl && (rootEl.getAttribute('data-zora-mode') === 'dark' || rootEl.getAttribute('data-darkmode') === 'true'));
		var curPal = (typeof zrpc.getPalette === 'function') ? zrpc.getPalette() : 'default';
		this.bodyEl.querySelectorAll('[data-set-palette]').forEach(function(btn) {
			var id = btn.getAttribute('data-set-palette');
			var on = id === curPal;
			btn.classList.toggle('is-active', on);
			btn.setAttribute('aria-pressed', on ? 'true' : 'false');
			var sw = zpalette.presetSwatches(id, isDark);
			btn.querySelectorAll('.zora-pal-dot').forEach(function(dot, i) { if (sw[i]) dot.style.background = sw[i]; });
		});
		var palPanel = this.byId('zora-pal-custom-panel');
		if (palPanel) palPanel.classList.toggle('is-active', curPal === 'custom');
	},

	renderAppearance: function() {
		var self = this;
		if (self._colorPicker) { try { self._colorPicker.close(); } catch (e) {} self._colorPicker = null; }
		var curPref = document.documentElement.getAttribute('data-zora-pref') || 'auto';
		if (curPref !== 'light' && curPref !== 'dark' && curPref !== 'auto') curPref = 'auto';
		var curPoll = zrpc.getPollIntervalSec();
		var curSlowPoll = getSlowPollSec();
		var curDnsPoll = getDnsPollSec();
		var curHistPoll = getHistoryPollSec();
		var curSiteProbe = getSiteProbeSec();
		var curEvlogPoll = getEvlogPollSec();
		var caps = this.getCaps ? this.getCaps() : {};
		var supports1s = !!(caps && caps.supports_1s_sampling === true)
			|| (typeof zrpc.supports1sSampling === 'function' && zrpc.supports1sSampling());
		var pollTiers = supports1s ? [1, 2, 5, 10] : [2, 5, 10];
		var fmtSecOpt = function(sec, defVal) {
			if (sec === 0) return { v: 0, l: zi18n.t('studio.poll_off') };
			return { v: sec, l: L(sec + ' 秒' + (sec === defVal ? ' (默认)' : ''), sec + 's' + (sec === defVal ? ' (Default)' : '')) };
		};
		var curLangPref = (typeof zi18n.getLangPref === 'function') ? zi18n.getLangPref() : zi18n.getLang();
		var curByteUnit = (typeof zrpc.getByteUnitMode === 'function') ? zrpc.getByteUnitMode() : 'si';
		var curWp = (typeof zrpc.getWallpaperMode === 'function') ? zrpc.getWallpaperMode() : (document.documentElement.getAttribute('data-zora-wallpaper') || 'solid');
		var curSurface = (typeof zrpc.getSurfaceMode === 'function') ? zrpc.getSurfaceMode() : (document.documentElement.getAttribute('data-zora-surface') || 'flat');
		if (curSurface !== 'flat' && curSurface !== 'liquid') curSurface = 'flat';
		var wpCaption = this.formatWallpaperMeta(this.wallpaperMeta);
		var customWpUrl = typeof zrpc.getCustomWallpaperUrl === 'function' ? zrpc.getCustomWallpaperUrl() : '';
		var isDarkTheme = (function() {
			var rootEl = document.documentElement;
			return !!(rootEl && (rootEl.getAttribute('data-zora-mode') === 'dark' || rootEl.getAttribute('data-darkmode') === 'true'));
		})();
		var curPalette = (typeof zrpc.getPalette === 'function') ? zrpc.getPalette() : 'default';
		var curPaletteCustom = (typeof zrpc.getPaletteCustom === 'function') ? zrpc.getPaletteCustom() : null;
		var palDefaultSw = zpalette.presetSwatches('default', isDarkTheme);
		var customPalVals = curPaletteCustom || {
			direct_down: zpalette.presetSwatches(curPalette === 'custom' ? 'default' : curPalette, isDarkTheme)[0] || palDefaultSw[0],
			proxy_down: zpalette.presetSwatches(curPalette === 'custom' ? 'default' : curPalette, isDarkTheme)[1] || palDefaultSw[1],
			direct_up: zpalette.presetSwatches(curPalette === 'custom' ? 'default' : curPalette, isDarkTheme)[2] || palDefaultSw[2],
			proxy_up: zpalette.presetSwatches(curPalette === 'custom' ? 'default' : curPalette, isDarkTheme)[3] || palDefaultSw[3]
		};
		var palCustomDefs = [
			{ k: 'direct_down', l: L('直连↓', 'Direct↓'), lbl: L('直连', 'Direct'), dir: 'dn' },
			{ k: 'proxy_down', l: L('代理↓', 'Proxy↓'), lbl: L('代理', 'Proxy'), dir: 'dn' },
			{ k: 'direct_up', l: L('直连↑', 'Direct↑'), lbl: L('直连', 'Direct'), dir: 'up' },
			{ k: 'proxy_up', l: L('代理↑', 'Proxy↑'), lbl: L('代理', 'Proxy'), dir: 'up' }
		];
		var paletteCardsHtml = zpalette.PRESETS.map(function(p) {
			var sw = zpalette.presetSwatches(p.id, isDarkTheme);
			var active = curPalette === p.id;
			return '<button type="button" class="zora-pal-card' + (active ? ' is-active' : '') + '" data-set-palette="' + esc(p.id) + '" aria-pressed="' + (active ? 'true' : 'false') + '">' +
				'<span class="zora-pal-swatches" aria-hidden="true">' + sw.map(function(c) { return '<span class="zora-pal-dot" style="background:' + esc(c) + '"></span>'; }).join('') + '</span>' +
				'<span class="zora-pal-name">' + esc(L(p.zh, p.en)) + '</span></button>';
		}).join('');
		var palQuickColors = [
			{ hex: '#2563D8', zh: '蓝', en: 'Blue' },
			{ hex: '#4F46E5', zh: '靛蓝', en: 'Indigo' },
			{ hex: '#7C3AED', zh: '紫罗兰', en: 'Violet' },
			{ hex: '#E11D48', zh: '玫红', en: 'Rose' },
			{ hex: '#F97316', zh: '珊瑚橙', en: 'Coral' },
			{ hex: '#D97706', zh: '琥珀', en: 'Amber' },
			{ hex: '#EAB308', zh: '金黄', en: 'Gold' },
			{ hex: '#10B981', zh: '翡翠绿', en: 'Emerald' },
			{ hex: '#0D9488', zh: '青绿', en: 'Teal' },
			{ hex: '#06B6D4', zh: '青色', en: 'Cyan' },
			{ hex: '#64748B', zh: '石板灰', en: 'Slate' }
		];
		var paletteLiveBarHtml = '<div class="zora-pal-live-bar" id="zora-pal-live-bar" role="img" aria-label="' + esc(L('4 通道实时预览', 'Live 4-channel preview')) + '">' +
			zpalette.CUSTOM_KEYS.map(function(k) {
				var hex = String(customPalVals[k] || '#000000');
				if (!zpalette.isHexColor(hex)) hex = '#000000';
				return '<span class="zora-pal-live-seg" data-pal-live="' + esc(k) + '" style="background:' + esc(hex.toUpperCase()) + ';"></span>';
			}).join('') + '</div>';
		var paletteBody =
			'<div class="zora-pal-grid" id="zora-pal-grid">' + paletteCardsHtml + '</div>' +
			'<div class="zora-field-hint">' + esc(L('语义配色同步作用于实时曲线、客户端与应用的 4 通道分向、延迟与域名卡片。', 'Semantic colors apply to the Real-Time chart, 4-way client/app splits, latency and domain cards.')) + '</div>' +
			'<details class="zora-pal-custom-panel' + (curPalette === 'custom' ? ' is-active' : '') + '" id="zora-pal-custom-panel"' + (curPalette === 'custom' ? ' open' : '') + '>' +
				'<summary class="zora-pal-custom-sum">' + esc(L('自定义 4 通道', 'Custom 4 Channels')) + '</summary>' +
				paletteLiveBarHtml +
				'<div class="zora-pal-custom-grid">' +
					palCustomDefs.map(function(d) {
						var hexVal = String(customPalVals[d.k] || '#000000');
						if (!zpalette.isHexColor(hexVal)) hexVal = '#000000';
						var hexLow = hexVal.toLowerCase(), hexUp = hexVal.toUpperCase();
						return '<button type="button" class="zora-pal-custom-field' + (d.k === 'direct_down' ? ' is-active' : '') + '" data-pal-custom="' + esc(d.k) + '" data-pal-field="' + esc(d.k) + '" data-pal-swatch="' + esc(d.k) + '" data-pal-value="' + esc(hexLow) + '" style="--zora-pal-swatch:' + esc(hexUp) + ';" title="' + esc(L('选择颜色 ', 'Pick color ') + d.l) + '" aria-label="' + esc(L('选择颜色 ', 'Pick color ') + d.l) + '" aria-haspopup="dialog" aria-expanded="false">' +
							'<span class="zora-pal-swatch-ring" aria-hidden="true"></span>' +
							'<span class="zora-pal-custom-meta"><span class="zora-pal-custom-lbl">' + esc(d.lbl) + (d.dir === 'dn' ? zicons.ARROW_DN : zicons.ARROW_UP) + '</span>' +
								'<span class="zora-pal-hex-lbl mono" data-pal-hex="' + esc(d.k) + '">' + esc(hexUp) + '</span>' +
							'</span></button>';
					}).join('') +
				'</div>' +
				'<div class="zora-pal-custom-foot">' +
					'<button type="button" class="btn-ghost is-sm" id="zora-pal-reset">' + esc(L('恢复默认', 'Reset')) + '</button>' +
				'</div>' +
			'</details>' +
			'<div class="zora-pal-iface-sec" id="zora-pal-iface-sec" hidden>' +
				'<div class="zora-field-label">' + esc(L('多 WAN / 多 LAN / VLAN 区分色', 'Multi-WAN / Multi-LAN / VLAN Colors')) + '</div>' +
				'<div class="zora-field-hint">' + esc(L('仅检测到多个 WAN 或 LAN/VLAN 接口时显示；点击色块可自定义各接口的区分颜色。', 'Shown only when multiple WAN or LAN/VLAN interfaces are detected. Click a swatch to customize each interface color.')) + '</div>' +
				'<div class="zora-pal-iface-list" id="zora-pal-iface-list"></div>' +
			'</div>';

		var appBody =
			'<div><div class="zora-field-label">' + esc(L('主题模式', 'Theme Mode')) + '</div><div class="seg-control">' +
				segBtns([{ v: 'light', l: L('浅色', 'Light') }, { v: 'dark', l: L('深色', 'Dark') }, { v: 'auto', l: L('自动', 'Auto') }], 'data-set-pref', curPref) +
			'</div></div>' +
			'<div><div class="zora-field-label">' + esc(zi18n.t('surface.label')) + '</div><div class="seg-control">' +
				segBtns([{ v: 'flat', l: zi18n.t('surface.flat') }, { v: 'liquid', l: zi18n.t('surface.liquid') }], 'data-set-surface', curSurface) +
			'</div><div class="zora-field-hint">' + esc(zi18n.t('surface.hint')) + '</div></div>' +
			'<div><div class="zora-field-label">' + esc(zi18n.t('wallpaper.label')) + '</div>' +
				'<div class="zora-wp-mode-row"><div class="seg-control">' +
					segBtns([{ v: 'solid', l: zi18n.t('wallpaper.solid') }, { v: 'bing', l: zi18n.t('wallpaper.bing') }, { v: 'custom', l: zi18n.t('wallpaper.custom') }], 'data-set-wallpaper', curWp) +
				'</div><span id="zora-set-wp-bing-bar"' + (curWp === 'bing' ? '' : ' hidden') + '>' + actBtn(zi18n.t('wallpaper.refresh'), 'btn-ghost', { id: 'zora-set-wp-refresh' }) + '</span></div>' +
				'<div class="zora-field-hint">' + esc(L('默认使用纯净柔和画布；切换必应每日或自定义图片将作为全局毛玻璃背景（含登录页与管理页）。', 'Defaults to a clean ambient canvas; Bing Daily or Custom applies globally behind Liquid Glass panels.')) + '</div>' +
				'<div class="zora-field-hint" id="zora-set-wp-meta"' + (curWp === 'bing' && wpCaption ? '' : ' hidden') + '>' + esc(wpCaption) + '</div>' +
				'<div class="zora-wp-custom-panel" id="zora-set-wp-custom-panel"' + (curWp === 'custom' ? '' : ' hidden') + '>' +
					'<div class="zora-wp-custom-row"><div class="zora-wp-thumb" id="zora-wp-thumb" hidden></div>' +
						'<input type="file" id="zora-wp-file" accept="image/jpeg,image/png,image/webp" hidden>' +
						actBtn(zi18n.t('wallpaper.upload'), 'btn-tactile is-sm', { id: 'zora-wp-upload-btn' }) +
						actBtn(zi18n.t('wallpaper.clear'), 'btn-ghost is-sm is-danger-txt', { id: 'zora-wp-clear-btn' }) +
						'<span class="zora-muted-note" id="zora-wp-custom-status"></span>' +
					'</div>' +
					'<div class="zora-wp-url-row">' +
						'<input type="text" class="zora-input" id="zora-wp-url-inp" value="' + esc(customWpUrl) + '" placeholder="' + esc(zi18n.t('wallpaper.url_placeholder')) + '" autocomplete="off" spellcheck="false">' +
						actBtn(zi18n.t('wallpaper.url_apply'), 'btn-ghost', { id: 'zora-wp-url-apply' }) +
					'</div>' +
				'</div></div>' +
			'<div><div class="zora-field-label">' + esc(L('界面语言', 'Language')) + '</div><div class="seg-control">' +
				segBtns([{ v: 'auto', l: L('跟随系统', 'Auto') }, { v: 'zh', l: '中文' }, { v: 'en', l: 'English' }], 'data-set-lang', curLangPref) +
			'</div><div class="zora-field-hint">' + esc(L('即时切换，无需「保存并应用」，后台自动同步至 OpenWrt。', 'Switches instantly with no Save & Apply needed; syncs to OpenWrt in the background.')) + '</div></div>' +
			'<div><div class="zora-field-label">' + esc(zi18n.t('unit.label')) + '</div><div class="seg-control">' +
				segBtns([{ v: 'si', l: zi18n.t('unit.si') }, { v: 'iec', l: zi18n.t('unit.iec') }], 'data-set-byte-unit', curByteUnit) +
			'</div><div class="zora-field-hint">' + esc(zi18n.t('unit.hint')) + '</div></div>' +
			'<div><div class="zora-field-label">' + esc(zi18n.t('studio.poll_interval')) + '</div><div class="seg-control">' +
				segBtns(pollTiers.map(function(sec) { return fmtSecOpt(sec, 2); }), 'data-set-poll', curPoll) +
			'</div><div class="zora-field-hint">' + esc(zi18n.t('studio.poll_hint')) + '</div></div>' +
			'<div><div class="zora-field-label">' + esc(zi18n.t('studio.slow_poll_interval')) + '</div><div class="seg-control">' +
				segBtns([5, 15, 30].map(function(sec) { return fmtSecOpt(sec, 15); }), 'data-set-slow-poll', curSlowPoll) +
			'</div><div class="zora-field-hint">' + esc(L('控制网关状态、代理拓扑、终端活动、应用排行、分流与安全概览卡片的轮询周期。', 'Controls Gateway, Topology, Activity, Apps, Auto-Direct & Security overview cards.')) + '</div></div>' +
			'<div><div class="zora-field-label">' + esc(zi18n.t('studio.dns_poll_interval')) + '</div><div class="seg-control">' +
				segBtns([0, 1, 3, 10].map(function(sec) { return fmtSecOpt(sec, 3); }), 'data-set-dns-poll', curDnsPoll) +
			'</div><div class="zora-field-hint">' + esc(L('控制域名与 DNS 雷达卡片（学习样本与拦截排行）自动刷新间隔，关闭后仅手动刷新。', 'Controls Domains & DNS Radar card (samples & blocked hits) auto-refresh; set Off for manual only.')) + '</div></div>' +
			'<div><div class="zora-field-label">' + esc(zi18n.t('studio.history_poll_interval')) + '</div><div class="seg-control">' +
				segBtns([5, 15, 30].map(function(sec) { return fmtSecOpt(sec, 15); }), 'data-set-history-poll', curHistPoll) +
			'</div><div class="zora-field-hint">' + esc(L('控制实时流量卡片切换至 1h / 24h / 7d 等历史视图时的静默刷新周期。', 'Controls background refresh cadence when Real-Time chart views 1h / 24h / 7d historical spans.')) + '</div></div>' +
			'<div><div class="zora-field-label">' + esc(zi18n.t('studio.site_probe_interval')) + '</div><div class="seg-control">' +
				segBtns([0, 15, 30, 60].map(function(sec) { return fmtSecOpt(sec, 30); }), 'data-set-site-probe', curSiteProbe) +
			'</div><div class="zora-field-hint">' + esc(L('控制延迟卡片内各站点的浏览器定时测速间隔，关闭后仅手动点击测速。', 'Controls periodic browser RTT probes for sites in the Latency card; set Off for manual only.')) + '</div></div>' +
			'<div><div class="zora-field-label">' + esc(zi18n.t('studio.evlog_poll_interval')) + '</div><div class="seg-control">' +
				segBtns([1, 3, 10].map(function(sec) { return fmtSecOpt(sec, 3); }), 'data-set-evlog-poll', curEvlogPoll) +
			'</div><div class="zora-field-hint">' + esc(L('控制「日志」页开启自动刷新时的拉取间隔；切后台或暂停时全部自动休眠。', 'Controls polling interval when Auto-Refresh is enabled in Logs; all timers pause in background tabs.')) + '</div></div>';

		var extLink = '<a class="btn-ghost" href="' + window.L.url('admin/system/system') + '" style="display:inline-flex;align-items:center;gap:5px;text-decoration:none;flex-shrink:0;">' +
			esc(L('系统主机名与时区', 'System Hostname & Timezone')) + ' <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17 17 7M7 7h10v10"/></svg></a>';
		var layoutBody =
			toggleRow(L('编排仪表盘', 'Edit Dashboard'), L('进入编辑模式，拖拽调整卡片位置、宽高与显隐', 'Enter edit mode to reorder, resize, or toggle cards'), actBtn(L('编排布局', 'Edit Layout'), 'btn-tactile', { id: 'zora-set-edit-bento' })) +
			toggleRow(L('默认网格', 'Default Layout'), L('重置所有卡片宽度、高度与显隐状态为默认 12 列排布', 'Reset all card sizes, order, and visibility to 12-column defaults'), actBtn(L('恢复默认', 'Reset Layout'), 'btn-ghost is-danger-txt', { id: 'zora-set-reset-bento' })) +
			toggleRow(L('主题回退', 'Theme Fallback'), L('通过 UCI 切换至官方 Bootstrap 主题，不触碰 fw4 / dnsmasq', 'Switch to OpenWrt Bootstrap via UCI without touching fw4 / dnsmasq'), actBtn(L('切换至 Bootstrap', 'Bootstrap Fallback'), 'btn-tactile is-danger-soft', { id: 'zora-set-escape-bootstrap' })) +
			toggleRow(L('系统主机名与时区', 'System Hostname & Timezone'), L('前往 OpenWrt 原生系统页面调整主机名、时区与 NTP 时间同步', 'Open native OpenWrt System page for hostname, timezone, and NTP'), extLink);

		this.bodyEl.innerHTML = '<div class="zora-settings-grid">' +
			'<div class="zora-settings-stack">' +
				secCard(L('外观与语言', 'Appearance'), L('界面主题、全局背景壁纸、显示语言与数据轮询频率', 'Theme mode, background wallpaper, display language, and polling interval'), appBody, { id: 'zora-appearance-main-card' }) +
			'</div>' +
			'<div class="zora-settings-stack">' +
				secCard(L('流量语义配色', 'Traffic Colors'), L('自定义 4 通道语义色与多 WAN / 多 LAN / VLAN 接口区分色', 'Customize 4-way semantic colors and multi-WAN / multi-LAN / VLAN interface colors'), paletteBody, { id: 'zora-pal-card' }) +
				secCard(L('布局与回退', 'Layout'), '', layoutBody, { id: 'zora-appearance-layout-card' }) +
			'</div>' +
		'</div>';

		var setSegActive = function(btn) {
			var ctrl = btn && btn.closest ? btn.closest('.seg-control') : null;
			if (ctrl) ctrl.querySelectorAll(':scope > .seg-btn').forEach(function(b) { b.classList.toggle('is-active', b === btn); });
		};
		this.bodyEl.querySelectorAll('[data-set-pref]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var p = btn.getAttribute('data-set-pref');
				setSegActive(btn);
				if (window.ZoraShell && window.ZoraShell.setThemePref) { window.ZoraShell.setThemePref(p); return; }
				var resolved = (p === 'auto') ? (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : p;
				document.documentElement.setAttribute('data-zora-pref', p);
				document.documentElement.setAttribute('data-zora-mode', resolved);
				document.documentElement.setAttribute('data-darkmode', resolved === 'dark' ? 'true' : 'false');
				try { localStorage.setItem('zora_theme_pref', p); localStorage.setItem('zora_mode', p); } catch (e) {}
			});
		});

		this.bodyEl.querySelectorAll('[data-set-surface]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var mode = btn.getAttribute('data-set-surface') === 'liquid' ? 'liquid' : 'flat';
				setSegActive(btn);
				if (typeof zrpc.setSurfaceMode === 'function') zrpc.setSurfaceMode(mode);
				else if (window.ZoraShell && typeof window.ZoraShell.setSurfacePref === 'function') window.ZoraShell.setSurfacePref(mode);
				else {
					try { localStorage.setItem('zora_surface', mode); } catch (e) {}
					document.documentElement.setAttribute('data-zora-surface', mode);
					window.dispatchEvent(new CustomEvent('zora:surface-changed', { detail: { surface: mode } }));
				}
				toast(zi18n.t(mode === 'liquid' ? 'surface.switched_liquid' : 'surface.switched_flat'), 'ok');
			});
		});

		var syncCustomWpPreview = function() {
			var thumb = self.byId('zora-wp-thumb'), stat = self.byId('zora-wp-custom-status');
			var extUrl = (typeof zrpc.getCustomWallpaperUrl === 'function') ? zrpc.getCustomWallpaperUrl() : '';
			var uploadedUrl = (self.wallpaperMeta && self.wallpaperMeta.custom_ready && self.wallpaperMeta.custom_url) ? self.wallpaperMeta.custom_url : '';
			var activeUrl = extUrl || uploadedUrl;
			if (thumb) { thumb.style.backgroundImage = activeUrl ? ("url('" + activeUrl + "')") : ''; thumb.hidden = !activeUrl; }
			if (stat) {
				if (extUrl) stat.textContent = L('使用自定义链接', 'Using custom URL');
				else if (uploadedUrl) {
					var sz = self.wallpaperMeta && self.wallpaperMeta.custom_size ? (' (' + fmtBytes(self.wallpaperMeta.custom_size) + ')') : '';
					stat.textContent = L('已上传本地图片' + sz, 'Uploaded image' + sz);
				} else stat.textContent = L('尚未设置图片，请上传或填写链接', 'No image set yet');
			}
		};
		var applyBingCss = function(url, res, metaEl) {
			document.documentElement.style.setProperty('--zora-bing-url', "url('" + url + "')");
			document.documentElement.style.setProperty('--zora-wallpaper-url', "url('" + url + "')");
			if (metaEl) { var cap = self.formatWallpaperMeta(res); metaEl.textContent = cap; metaEl.hidden = !cap; }
		};

		this.bodyEl.querySelectorAll('[data-set-wallpaper]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var mode = btn.getAttribute('data-set-wallpaper');
				setSegActive(btn);
				if (typeof zrpc.setWallpaperMode === 'function') zrpc.setWallpaperMode(mode);
				else {
					var m = (mode === 'bing' || mode === 'custom' || mode === 'solid') ? mode : 'solid';
					try { localStorage.setItem('zora_wallpaper', m); } catch (e) {}
					document.documentElement.setAttribute('data-zora-wallpaper', m);
					window.dispatchEvent(new CustomEvent('zora:wallpaper-changed', { detail: { wallpaper: m } }));
				}
				var bingRow = self.byId('zora-set-wp-bing-bar'), metaEl = self.byId('zora-set-wp-meta'), customPanel = self.byId('zora-set-wp-custom-panel');
				if (bingRow) bingRow.hidden = (mode !== 'bing');
				if (metaEl) metaEl.hidden = (mode !== 'bing' || !metaEl.textContent);
				if (customPanel) customPanel.hidden = (mode !== 'custom');
				if (mode === 'custom') syncCustomWpPreview();
				if (mode === 'bing' && (!self.wallpaperMeta || !self.wallpaperMeta.ready) && typeof zrpc.callWallpaperRefresh === 'function') {
					zrpc.callWallpaperRefresh('0').then(function(res) {
						if (res && res.ready && res.url) {
							self.wallpaperMeta = Object.assign({}, self.wallpaperMeta || {}, res);
							applyBingCss(res.url, res, metaEl);
						}
					}).catch(function() {});
				}
			});
		});

		var wpRefreshBtn = this.byId('zora-set-wp-refresh');
		if (wpRefreshBtn) wpRefreshBtn.addEventListener('click', function() {
			if (typeof zrpc.callWallpaperRefresh !== 'function') return;
			wpRefreshBtn.disabled = true; wpRefreshBtn.textContent = zi18n.t('common.loading');
			zrpc.callWallpaperRefresh('1').then(function(res) {
				if (res && res.ready && res.url) {
					self.wallpaperMeta = Object.assign({}, self.wallpaperMeta || {}, res);
					applyBingCss(res.url + (res.url.indexOf('?') !== -1 ? '&' : '?') + 't=' + Date.now(), res, self.byId('zora-set-wp-meta'));
				}
				toast(zi18n.t('wallpaper.updated'), 'ok');
			}).catch(function(err) {
				toast((err && err.message) ? (zi18n.t('wallpaper.failed') + ': ' + err.message) : zi18n.t('wallpaper.failed'), 'danger');
			}).finally(function() { wpRefreshBtn.disabled = false; wpRefreshBtn.textContent = zi18n.t('wallpaper.refresh'); });
		});

		var wpFileInp = this.byId('zora-wp-file'), wpUploadBtn = this.byId('zora-wp-upload-btn');
		var wpClearBtn = this.byId('zora-wp-clear-btn'), wpUrlInp = this.byId('zora-wp-url-inp'), wpUrlApply = this.byId('zora-wp-url-apply');
		var resizeImageToJpegBase64 = function(file) {
			return new Promise(function(resolve, reject) {
				var reader = new FileReader();
				reader.onerror = function() { reject(new Error('read failed')); };
				reader.onload = function() {
					var img = new Image();
					img.onerror = function() { reject(new Error('invalid image')); };
					img.onload = function() {
						var maxDim = 2560, w = img.naturalWidth || img.width || 1920, h = img.naturalHeight || img.height || 1080;
						if (w > maxDim || h > maxDim) { var r = Math.min(maxDim / w, maxDim / h); w = Math.max(1, Math.round(w * r)); h = Math.max(1, Math.round(h * r)); }
						var c = document.createElement('canvas'); c.width = w; c.height = h;
						c.getContext('2d').drawImage(img, 0, 0, w, h);
						var du = c.toDataURL('image/jpeg', 0.86);
						if (du.length > 2200000) du = c.toDataURL('image/jpeg', 0.72);
						var comma = du.indexOf(',');
						resolve(comma >= 0 ? du.slice(comma + 1) : du);
					};
					img.src = reader.result;
				};
				reader.readAsDataURL(file);
			});
		};
		if (wpUploadBtn && wpFileInp) {
			wpUploadBtn.addEventListener('click', function() { wpFileInp.click(); });
			wpFileInp.addEventListener('change', function() {
				var file = wpFileInp.files && wpFileInp.files[0]; wpFileInp.value = '';
				if (!file) return;
				if (!/^image\/(jpeg|png|webp)$/i.test(file.type || '') && !/\.(jpe?g|png|webp)$/i.test(file.name || '')) {
					toast(L('仅支持 JPG / PNG / WebP 图片', 'Only JPG / PNG / WebP images are supported'), 'warn'); return;
				}
				wpUploadBtn.disabled = true; wpUploadBtn.textContent = zi18n.t('wallpaper.uploading');
				resizeImageToJpegBase64(file).then(function(b64) { return zrpc.uploadCustomWallpaper(b64); }).then(function(res) {
					if (res && res.custom_ready && res.custom_url) {
						self.wallpaperMeta = Object.assign({}, self.wallpaperMeta || {}, { custom_ready: true, custom_url: res.custom_url, custom_size: res.custom_size || 0 });
						if (typeof zrpc.setCustomWallpaperUrl === 'function') zrpc.setCustomWallpaperUrl('');
						if (wpUrlInp) wpUrlInp.value = '';
						document.documentElement.style.setProperty('--zora-custom-wallpaper-url', "url('" + res.custom_url + "')");
						if (typeof zrpc.setWallpaperMode === 'function') zrpc.setWallpaperMode('custom');
						syncCustomWpPreview();
					}
					toast(zi18n.t('wallpaper.uploaded'), 'ok');
				}).catch(function(err) {
					toast((err && err.message) ? (zi18n.t('wallpaper.upload_failed') + ': ' + err.message) : zi18n.t('wallpaper.upload_failed'), 'danger');
				}).finally(function() { wpUploadBtn.disabled = false; wpUploadBtn.textContent = zi18n.t('wallpaper.upload'); });
			});
		}
		if (wpUrlApply && wpUrlInp) wpUrlApply.addEventListener('click', function() {
			var u = (wpUrlInp.value || '').trim();
			if (!u || (typeof zrpc.isSafeWallpaperUrl === 'function' && !zrpc.isSafeWallpaperUrl(u))) { toast(zi18n.t('wallpaper.url_invalid'), 'warn'); return; }
			if (typeof zrpc.setCustomWallpaperUrl === 'function') zrpc.setCustomWallpaperUrl(u);
			if (typeof zrpc.setWallpaperMode === 'function') zrpc.setWallpaperMode('custom');
			syncCustomWpPreview(); toast(zi18n.t('wallpaper.url_applied'), 'ok');
		});
		if (wpClearBtn) wpClearBtn.addEventListener('click', function() {
			wpClearBtn.disabled = true;
			if (typeof zrpc.setCustomWallpaperUrl === 'function') zrpc.setCustomWallpaperUrl('');
			if (wpUrlInp) wpUrlInp.value = '';
			(typeof zrpc.callWallpaperUpload === 'function' ? zrpc.callWallpaperUpload('clear', '', 0).catch(function() {}) : Promise.resolve()).then(function() {
				if (self.wallpaperMeta) { self.wallpaperMeta.custom_ready = false; self.wallpaperMeta.custom_url = ''; self.wallpaperMeta.custom_size = 0; }
				document.documentElement.style.removeProperty('--zora-custom-wallpaper-url');
				syncCustomWpPreview(); toast(zi18n.t('wallpaper.cleared'), 'ok');
			}).finally(function() { wpClearBtn.disabled = false; });
		});

		syncCustomWpPreview();
		if (!this._wpFetched && typeof zrpc.callWallpaperGet === 'function') {
			this._wpFetched = true;
			safeCall(zrpc.callWallpaperGet()).then(function(res) {
				if (!res || typeof res !== 'object') return;
				self.wallpaperMeta = res;
				if (res.ready && res.url) {
					document.documentElement.style.setProperty('--zora-bing-url', "url('" + res.url + "')");
					document.documentElement.style.setProperty('--zora-wallpaper-url', "url('" + res.url + "')");
				}
				if (res.custom_ready && res.custom_url && !(typeof zrpc.getCustomWallpaperUrl === 'function' && zrpc.getCustomWallpaperUrl()))
					document.documentElement.style.setProperty('--zora-custom-wallpaper-url', "url('" + res.custom_url + "')");
				if (self.section === 'appearance' && self.bodyEl) {
					var metaEl = self.byId('zora-set-wp-meta'), cap = self.formatWallpaperMeta(res);
					if (metaEl) { metaEl.textContent = cap; metaEl.hidden = (!cap || (typeof zrpc.getWallpaperMode === 'function' && zrpc.getWallpaperMode() !== 'bing')); }
					syncCustomWpPreview();
				}
			});
		}

		this.bodyEl.querySelectorAll('[data-set-lang]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var pref = btn.getAttribute('data-set-lang');
				var cur = (typeof zi18n.getLangPref === 'function') ? zi18n.getLangPref() : zi18n.getLang();
				if (pref === cur) return;
				setSegActive(btn);
				if (typeof zrpc.setLang === 'function') zrpc.setLang(pref);
				else { zi18n.setLang(pref); if (typeof zrpc.syncRemotePrefs === 'function') zrpc.syncRemotePrefs({ lang: pref }, true); }
				toast(pref === 'auto' ? L('界面语言已设为跟随系统', 'Language set to Auto (System)') : (pref === 'en' ? 'Language switched to English' : '界面语言已切换为中文'), 'ok');
			});
		});

		this.bodyEl.querySelectorAll('[data-set-byte-unit]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var mode = btn.getAttribute('data-set-byte-unit') === 'iec' ? 'iec' : 'si';
				var cur = (typeof zrpc.getByteUnitMode === 'function') ? zrpc.getByteUnitMode() : 'si';
				if (mode === cur) return;
				setSegActive(btn);
				if (typeof zrpc.setByteUnitMode === 'function') zrpc.setByteUnitMode(mode);
				else {
					try { localStorage.setItem('zora_byte_unit', mode); } catch (e) {}
					window.dispatchEvent(new CustomEvent('zora:byte-unit-changed', { detail: { byte_unit: mode } }));
				}
				toast(zi18n.t(mode === 'iec' ? 'unit.switched_iec' : 'unit.switched_si'), 'ok');
			});
		});
		this.bodyEl.querySelectorAll('[data-set-poll]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var sec = zrpc.setPollIntervalSec(Number(btn.getAttribute('data-set-poll')));
				setSegActive(btn);
				if (self.opts.onPollChange) self.opts.onPollChange(sec);
				toast(L('已将实时刷新频率设为 ' + sec + ' 秒', 'Poll interval set to ' + sec + 's'), 'ok');
			});
		});
		this.bodyEl.querySelectorAll('[data-set-slow-poll]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var sec = setSlowPollSec(Number(btn.getAttribute('data-set-slow-poll')));
				setSegActive(btn);
				if (self.opts.onSlowPollChange) self.opts.onSlowPollChange(sec);
				toast(L('已将概览卡片刷新设为 ' + sec + ' 秒', 'Dashboard slow refresh set to ' + sec + 's'), 'ok');
			});
		});
		this.bodyEl.querySelectorAll('[data-set-dns-poll]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var sec = setDnsPollSec(Number(btn.getAttribute('data-set-dns-poll')));
				setSegActive(btn);
				toast(sec === 0 ? L('已关闭 DNS 雷达自动刷新', 'DNS Radar auto-refresh turned off') : L('已将 DNS 雷达刷新设为 ' + sec + ' 秒', 'DNS Radar refresh set to ' + sec + 's'), 'ok');
			});
		});
		this.bodyEl.querySelectorAll('[data-set-history-poll]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var sec = setHistoryPollSec(Number(btn.getAttribute('data-set-history-poll')));
				setSegActive(btn);
				toast(L('已将历史流量曲线刷新设为 ' + sec + ' 秒', 'History chart refresh set to ' + sec + 's'), 'ok');
			});
		});
		this.bodyEl.querySelectorAll('[data-set-site-probe]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var sec = setSiteProbeSec(Number(btn.getAttribute('data-set-site-probe')));
				setSegActive(btn);
				toast(sec === 0 ? L('已关闭站点定时延迟探测', 'Site latency auto-probe turned off') : L('已将站点延迟探测设为 ' + sec + ' 秒', 'Site latency probe set to ' + sec + 's'), 'ok');
			});
		});
		this.bodyEl.querySelectorAll('[data-set-evlog-poll]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var sec = setEvlogPollSec(Number(btn.getAttribute('data-set-evlog-poll')));
				setSegActive(btn);
				toast(L('已将事件日志自动刷新设为 ' + sec + ' 秒', 'Event log auto-refresh set to ' + sec + 's'), 'ok');
			});
		});
		var editBtn = this.byId('zora-set-edit-bento'), resetBtn = this.byId('zora-set-reset-bento'), escBtn = this.byId('zora-set-escape-bootstrap');
		if (editBtn) editBtn.addEventListener('click', function() { window.dispatchEvent(new CustomEvent('zora:toggle-bento-edit')); });
		if (resetBtn) resetBtn.addEventListener('click', function() {
			if (self.opts.onResetBento) self.opts.onResetBento(); else zrpc.resetBentoLayout();
			toast(L('已恢复默认 12 列网格布局', 'Default 12-column layout restored'), 'ok');
		});
		if (escBtn) escBtn.addEventListener('click', function() {
			escBtn.disabled = true; toast(L('正在通过 UCI 切换至 Bootstrap…', 'Switching theme to Bootstrap via UCI…'));
			zrpc.commitLuciOption('mediaurlbase', '/luci-static/bootstrap').then(function() { window.location.reload(); })
				.catch(function(err) { escBtn.disabled = false; toast(L('切换失败: ', 'Switch failed: ') + (err && err.message ? err.message : ''), 'danger'); });
		});

		/* Traffic semantic palette card + conditional multi-WAN / LAN / VLAN colors */
		var palCard = this.bodyEl.querySelector('#zora-pal-card');
		var syncPalActive = function(palId) {
			if (!self.bodyEl) return;
			self.bodyEl.querySelectorAll('[data-set-palette]').forEach(function(btn) {
				var on = btn.getAttribute('data-set-palette') === palId;
				btn.classList.toggle('is-active', on);
				btn.setAttribute('aria-pressed', on ? 'true' : 'false');
			});
			var det = self.bodyEl.querySelector('#zora-pal-custom-panel');
			if (det) {
				det.classList.toggle('is-active', palId === 'custom');
				if (palId === 'custom') det.setAttribute('open', '');
			}
		};
		var palCustomState = {};
		zpalette.CUSTOM_KEYS.forEach(function(k) {
			var h0 = String(customPalVals[k] || '#000000');
			palCustomState[k] = zpalette.isHexColor(h0) ? h0.toLowerCase() : '#000000';
		});
		var readPaletteInputs = function() {
			var out = {};
			zpalette.CUSTOM_KEYS.forEach(function(k) {
				var btn = self.bodyEl.querySelector('[data-pal-custom="' + k + '"]');
				var v = btn ? (btn.getAttribute('data-pal-value') || '') : '';
				out[k] = zpalette.isHexColor(v) ? v : (palCustomState[k] || '#000000');
			});
			return out;
		};
		var syncPaletteVisuals = function(vals) {
			if (!vals) return;
			zpalette.CUSTOM_KEYS.forEach(function(k) {
				var hex = String(vals[k] || '');
				if (!zpalette.isHexColor(hex)) return;
				var up = hex.toUpperCase(), low = hex.toLowerCase();
				palCustomState[k] = low;
				var pill = self.bodyEl.querySelector('[data-pal-custom="' + k + '"]');
				if (pill) {
					pill.setAttribute('data-pal-value', low);
					if (pill.style) pill.style.setProperty('--zora-pal-swatch', up);
					var innerRing = pill.querySelector ? pill.querySelector('.zora-pal-swatch-ring') : null;
					if (innerRing && innerRing.style) innerRing.style.setProperty('--zora-pal-swatch', up);
				}
				var seg = self.bodyEl.querySelector('[data-pal-live="' + k + '"]');
				if (seg && seg.style) seg.style.background = up;
				var hexLbl = self.bodyEl.querySelector('[data-pal-hex="' + k + '"]');
				if (hexLbl) hexLbl.textContent = up;
			});
		};
		var writePaletteInputs = function(vals) {
			if (!vals) return;
			syncPaletteVisuals(vals);
		};
		var activePalField = 'direct_down';
		var palFields = this.bodyEl.querySelectorAll('[data-pal-field]');
		var setActivePalField = function(k) {
			if (!k) return;
			activePalField = k;
			palFields.forEach(function(f) { f.classList.toggle('is-active', f.getAttribute('data-pal-field') === k); });
		};
		palFields.forEach(function(field) {
			var k = field.getAttribute('data-pal-field');
			field.addEventListener('click', function() { setActivePalField(k); });
			field.addEventListener('focusin', function() { setActivePalField(k); });
		});
		var onPaletteInput = function(persist) {
			var vals = readPaletteInputs();
			var norm = zpalette.normalizeCustomPalette(vals);
			if (!norm) return;
			syncPaletteVisuals(norm);
			if (persist) {
				if (typeof zrpc.setPaletteCustom === 'function') zrpc.setPaletteCustom(norm, false);
				if (typeof zrpc.setPalette === 'function') zrpc.setPalette('custom', false);
			} else if (typeof zrpc.applyPalette === 'function') {
				zrpc.applyPalette('custom', norm, false);
			}
			syncPalActive('custom');
		};
		var closeColorPicker = function() {
			if (self._colorPicker && typeof self._colorPicker.close === 'function') {
				try { self._colorPicker.close(); } catch (e) {}
			}
			self._colorPicker = null;
		};
		var openColorPicker = function(anchor, initialHex, opts) {
			if (!anchor) return;
			closeColorPicker();
			var hex0 = zpalette.isHexColor(initialHex) ? initialHex.toLowerCase() : '#000000';
			var hsv = hexToHsv(hex0);
			var old = document.getElementById('zora-cp-pop'); if (old && old.parentNode) old.parentNode.removeChild(old);
			var pop = document.createElement('div');
			pop.className = 'zora-cp-pop'; pop.id = 'zora-cp-pop';
			pop.setAttribute('role', 'dialog'); pop.setAttribute('aria-label', L('选择颜色', 'Pick a color'));
			pop.setAttribute('tabindex', '-1');
			var presets = palQuickColors.slice(0, 8);
			pop.innerHTML = '<div class="zora-cp-sv" data-cp-sv role="slider" tabindex="0" aria-label="' + esc(L('饱和度与明度', 'Saturation and brightness')) + '"><div class="zora-cp-sv-thumb" data-cp-thumb></div></div>' +
				'<div class="zora-cp-hue" data-cp-hue role="slider" tabindex="0" aria-label="' + esc(L('色相', 'Hue')) + '"><div class="zora-cp-hue-thumb" data-cp-hue-thumb></div></div>' +
				'<div class="zora-cp-bottom"><span class="zora-cp-preview" data-cp-preview aria-hidden="true"></span>' +
					'<input type="text" class="zora-cp-hex mono" data-cp-hex maxlength="7" value="' + esc(hex0.toUpperCase()) + '" aria-label="' + esc(L('十六进制颜色', 'Hex color')) + '" spellcheck="false" autocomplete="off">' +
					'<button type="button" class="btn-tactile is-primary is-sm zora-cp-done" data-cp-done>' + esc(L('完成', 'Done')) + '</button></div>' +
				'<div class="zora-cp-presets">' + presets.map(function(q) { var lbl = L(q.zh, q.en); return '<button type="button" class="zora-cp-preset" data-cp-preset="' + esc(q.hex) + '" style="background:' + esc(q.hex) + ';" title="' + esc(lbl) + '" aria-label="' + esc(lbl) + '"></button>'; }).join('') + '</div>';
			(document.getElementById('zora-overlays-root') || document.body).appendChild(pop);
			var svEl = pop.querySelector('[data-cp-sv]'), hueEl = pop.querySelector('[data-cp-hue]'), thumbEl = pop.querySelector('[data-cp-thumb]'), hueThumbEl = pop.querySelector('[data-cp-hue-thumb]'), previewEl = pop.querySelector('[data-cp-preview]'), hexInp = pop.querySelector('[data-cp-hex]'), doneBtn = pop.querySelector('[data-cp-done]');
			var pointerCleanup = null, closed = false, currentHex = hex0;
			var paint = function(updateHexInput) {
				var hex = hsvToHex(hsv.h, hsv.s, hsv.v);
				currentHex = hex.toLowerCase();
				if (svEl && svEl.style) svEl.style.setProperty('--zora-cp-hue', 'hsl(' + hsv.h.toFixed(1) + ' 100% 50%)');
				if (thumbEl && thumbEl.style) { thumbEl.style.left = (hsv.s * 100).toFixed(2) + '%'; thumbEl.style.top = ((1 - hsv.v) * 100).toFixed(2) + '%'; }
				if (hueThumbEl && hueThumbEl.style) hueThumbEl.style.left = ((hsv.h / 360) * 100).toFixed(2) + '%';
				if (previewEl && previewEl.style) previewEl.style.background = hex;
				if (pop.style) pop.style.setProperty('--zora-cp-current', hex);
				if (updateHexInput !== false && hexInp && document.activeElement !== hexInp) { hexInp.value = hex.toUpperCase(); if (hexInp.removeAttribute) hexInp.removeAttribute('aria-invalid'); }
				return hex;
			};
			var preview = function() {
				var hex = paint(true);
				if (typeof opts.onPreview === 'function') opts.onPreview(hex);
			};
			var commit = function() {
				var hex = paint(true);
				if (typeof opts.onCommit === 'function') opts.onCommit(hex);
				return hex;
			};
			var finishPointer = function() {
				if (pointerCleanup) { var c = pointerCleanup; pointerCleanup = null; c(); }
			};
			var bindDrag = function(el, onPos) {
				if (!el) return;
				el.addEventListener('pointerdown', function(ev) {
					if (ev.pointerType === 'mouse' && ev.button != null && ev.button !== 0) return;
					if (ev.preventDefault) ev.preventDefault();
					finishPointer();
					var pid = ev.pointerId;
					try { if (el.setPointerCapture) el.setPointerCapture(pid); } catch (e) {}
					onPos(ev); preview();
					var onMove = function(e) { onPos(e); preview(); };
					var onUp = function(e) {
						onPos(e); finishPointer();
						try { if (el.releasePointerCapture) el.releasePointerCapture(pid); } catch (e2) {}
						commit();
					};
					var onCancel = function() { finishPointer(); };
					pointerCleanup = function() {
						window.removeEventListener('pointermove', onMove);
						window.removeEventListener('pointerup', onUp);
						window.removeEventListener('pointercancel', onCancel);
					};
					window.addEventListener('pointermove', onMove);
					window.addEventListener('pointerup', onUp);
					window.addEventListener('pointercancel', onCancel);
				});
			};
			bindDrag(svEl, function(ev) {
				var r = svEl.getBoundingClientRect ? svEl.getBoundingClientRect() : { left: 0, top: 0, width: 200, height: 140 };
				var w = Math.max(1, Number(r.width) || 200), h = Math.max(1, Number(r.height) || 140);
				hsv.s = clampColorNum((ev.clientX - r.left) / w, 0, 1);
				hsv.v = clampColorNum(1 - ((ev.clientY - r.top) / h), 0, 1);
			});
			bindDrag(hueEl, function(ev) {
				var r = hueEl.getBoundingClientRect ? hueEl.getBoundingClientRect() : { left: 0, width: 200 };
				var w = Math.max(1, Number(r.width) || 200);
				hsv.h = clampColorNum((ev.clientX - r.left) / w, 0, 1) * 360;
			});
			if (hexInp) {
				hexInp.addEventListener('input', function() {
					var raw = String(hexInp.value || '').trim();
					if (!zpalette.isHexColor(raw)) { if (hexInp.setAttribute) hexInp.setAttribute('aria-invalid', 'true'); return; }
					if (hexInp.removeAttribute) hexInp.removeAttribute('aria-invalid');
					hsv = hexToHsv(raw);
					paint(false);
					if (typeof opts.onPreview === 'function') opts.onPreview(raw.toLowerCase());
				});
				hexInp.addEventListener('change', function() {
					var raw = String(hexInp.value || '').trim();
					if (!zpalette.isHexColor(raw)) { if (hexInp.setAttribute) hexInp.setAttribute('aria-invalid', 'true'); return; }
					hsv = hexToHsv(raw);
					commit();
				});
				hexInp.addEventListener('blur', function() {
					var raw = String(hexInp.value || '').trim();
					if (!zpalette.isHexColor(raw)) {
						hexInp.value = currentHex.toUpperCase();
						if (hexInp.removeAttribute) hexInp.removeAttribute('aria-invalid');
						hsv = hexToHsv(currentHex);
						paint(true);
						return;
					}
					if (raw.toLowerCase() !== currentHex.toLowerCase()) { hsv = hexToHsv(raw); commit(); }
					else if (hexInp.value !== raw.toUpperCase()) hexInp.value = raw.toUpperCase();
				});
			}
			pop.querySelectorAll('[data-cp-preset]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var hex = btn.getAttribute('data-cp-preset');
					if (!zpalette.isHexColor(hex)) return;
					hsv = hexToHsv(hex);
					paint(true);
					if (typeof opts.onPreview === 'function') opts.onPreview(hex.toLowerCase());
					commit();
				});
			});
			var close = function() {
				if (closed) return;
				closed = true;
				finishPointer();
				document.removeEventListener('click', onDocClick, true);
				document.removeEventListener('keydown', onKey, true);
				window.removeEventListener('scroll', onScroll, true);
				window.removeEventListener('resize', onScroll);
				window.removeEventListener('zora:overlays-close', close);
				if (anchor && anchor.setAttribute) anchor.setAttribute('aria-expanded', 'false');
				if (pop && pop.parentNode) pop.parentNode.removeChild(pop);
				if (self._colorPicker && self._colorPicker.close === close) self._colorPicker = null;
			};
			var onDocClick = function(ev) {
				var t = ev.target;
				if (pop.contains(t) || (anchor && anchor.contains && anchor.contains(t))) return;
				close();
			};
			var onKey = function(ev) { if (ev.key === 'Escape') { if (ev.preventDefault) ev.preventDefault(); if (ev.stopPropagation) ev.stopPropagation(); close(); } };
			var onScroll = function() { close(); };
			if (doneBtn) doneBtn.addEventListener('click', function() { commit(); close(); });
			document.addEventListener('click', onDocClick, true);
			document.addEventListener('keydown', onKey, true);
			window.addEventListener('scroll', onScroll, true);
			window.addEventListener('resize', onScroll);
			window.addEventListener('zora:overlays-close', close);
			paint(true);
			var vw = (typeof window !== 'undefined' && window.innerWidth) || 1024;
			var vh = (typeof window !== 'undefined' && window.innerHeight) || 768;
			var rect = anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : { left: 0, right: 0, top: 0, bottom: 0, width: 24, height: 24 };
			var pw = pop.offsetWidth || 260, ph = pop.offsetHeight || 280;
			var left = Math.min(Math.max(12, vw - pw - 12), Math.max(12, rect.left + (rect.width || 0) / 2 - pw / 2));
			var below = (rect.bottom || 0) + 8;
			var placeBelow = (below + ph <= vh - 12);
			var top = placeBelow ? below : Math.max(12, (rect.top || 0) - ph - 8);
			if (top + ph > vh - 12) top = Math.max(12, vh - ph - 12);
			if (top < 12) top = 12;
			pop.style.left = Math.round(left) + 'px';
			pop.style.top = Math.round(top) + 'px';
			pop.setAttribute('data-cp-placement', placeBelow ? 'bottom' : 'top');
			if (anchor && anchor.setAttribute) anchor.setAttribute('aria-expanded', 'true');
			if (pop.offsetWidth !== undefined) void pop.offsetWidth;
			if (pop.classList) pop.classList.add('is-open');
			self._colorPicker = { close: close };
			if (pop.focus) { try { pop.focus({ preventScroll: true }); } catch (e) {} }
		};
		this.bodyEl.querySelectorAll('[data-set-palette]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var id = btn.getAttribute('data-set-palette');
				if (typeof zrpc.setPalette === 'function') zrpc.setPalette(id, false);
				syncPalActive(id);
				toast(L('已切换流量语义配色', 'Traffic color palette applied'), 'ok');
			});
		});
		this.bodyEl.querySelectorAll('[data-pal-custom]').forEach(function(btn) {
			btn.addEventListener('click', function(ev) {
				if (ev && ev.stopPropagation) ev.stopPropagation();
				var k = btn.getAttribute('data-pal-custom');
				setActivePalField(k);
				var cur = palCustomState[k] || btn.getAttribute('data-pal-value') || '#000000';
				openColorPicker(btn, cur, {
					onPreview: function(hex) {
						palCustomState[k] = hex.toLowerCase();
						var b = self.bodyEl.querySelector('[data-pal-custom="' + k + '"]');
						if (b) b.setAttribute('data-pal-value', hex.toLowerCase());
						onPaletteInput(false);
					},
					onCommit: function(hex) {
						palCustomState[k] = hex.toLowerCase();
						var b = self.bodyEl.querySelector('[data-pal-custom="' + k + '"]');
						if (b) b.setAttribute('data-pal-value', hex.toLowerCase());
						onPaletteInput(true);
					}
				});
			});
		});
		var palResetBtn = this.bodyEl.querySelector('#zora-pal-reset');
		if (palResetBtn) palResetBtn.addEventListener('click', function() {
			if (typeof zrpc.setPaletteCustom === 'function') zrpc.setPaletteCustom(null, false);
			if (typeof zrpc.setPalette === 'function') zrpc.setPalette('default', false);
			var defSw = zpalette.presetSwatches('default', isDarkTheme);
			writePaletteInputs({ direct_down: defSw[0], proxy_down: defSw[1], direct_up: defSw[2], proxy_up: defSw[3] });
			syncPalActive('default');
			toast(L('已恢复默认流量配色', 'Default traffic colors restored'), 'ok');
		});
		var paintIfaceColors = function(groups) {
			if (self.section !== 'appearance' || !self.bodyEl) return;
			var sec = self.bodyEl.querySelector('#zora-pal-iface-sec');
			var list = self.bodyEl.querySelector('#zora-pal-iface-list');
			if (!sec || !list) return;
			if (!ENABLE_IFACE_COLOR_UI) { sec.hidden = true; list.innerHTML = ''; return; }
			var show = zpalette.shouldShowIfaceColors(groups && groups.wans, groups && groups.lans);
			sec.hidden = !show;
			if (!show) { list.innerHTML = ''; return; }
			var all = (groups && groups.all) || [];
			var overrides = (typeof zrpc.getIfaceColors === 'function') ? zrpc.getIfaceColors() : {};
			list.innerHTML = all.map(function(name) {
				var color = zpalette.ifaceColor(name, all, overrides);
				var role = (groups.wans || []).indexOf(name) !== -1 ? 'WAN' : ((groups.vlans || []).indexOf(name) !== -1 ? 'VLAN' : 'LAN');
				return '<div class="zora-pal-iface-row">' +
					'<span class="zora-pal-iface-name mono">' + esc(name) + '</span>' +
					'<span class="zora-pal-iface-role">' + esc(role) + '</span>' +
					'<button type="button" class="zora-pal-swatch-ring zora-pal-iface-swatch-ring" data-iface-color="' + esc(name) + '" data-iface-value="' + esc(color.toLowerCase()) + '" style="--zora-pal-swatch:' + esc(color.toUpperCase()) + ';" title="' + esc(L('接口区分色 ', 'Interface color ') + name) + '" aria-label="' + esc(L('接口区分色 ', 'Interface color ') + name) + '" aria-haspopup="dialog" aria-expanded="false"></button>' +
				'</div>';
			}).join('');
			list.querySelectorAll('[data-iface-color]').forEach(function(btn) {
				btn.addEventListener('click', function(ev) {
					if (ev && ev.stopPropagation) ev.stopPropagation();
					var name = btn.getAttribute('data-iface-color');
					var cur = btn.getAttribute('data-iface-value') || '#2563EB';
					openColorPicker(btn, cur, {
						onPreview: function(hex) {
							btn.setAttribute('data-iface-value', hex.toLowerCase());
							if (btn.style) btn.style.setProperty('--zora-pal-swatch', hex.toUpperCase());
						},
						onCommit: function(hex) {
							btn.setAttribute('data-iface-value', hex.toLowerCase());
							if (btn.style) btn.style.setProperty('--zora-pal-swatch', hex.toUpperCase());
							var map = {};
							list.querySelectorAll('[data-iface-color]').forEach(function(x) {
								map[x.getAttribute('data-iface-color')] = x.getAttribute('data-iface-value') || '#000000';
							});
							if (typeof zrpc.setIfaceColors === 'function') zrpc.setIfaceColors(map, false);
						}
					});
				});
			});
		};
		if (palCard) {
			if (!ENABLE_IFACE_COLOR_UI) {
				paintIfaceColors(null);
			} else if (typeof zrpc.callSysHealth === 'function') {
				safeCall(zrpc.callSysHealth()).then(function(health) {
					if (self.section !== 'appearance' || !self.bodyEl) return;
					paintIfaceColors(zpalette.classifyInterfaces(health || {}));
				}).catch(function() {});
			} else {
				paintIfaceColors(zpalette.classifyInterfaces({}));
			}
		}
		this._consumePendingAnchor();
	}
});
