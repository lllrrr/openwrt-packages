/*
 * LuCI view 薄壳：settings
 * 渲染逻辑在 netmonitor.nm-app（dist/nm-app.js），7 视图共享。
 * 数据契约沿用 netmonitor.api，未改动任何 RPC 字段。
 */
'use strict';
'require view';
'require netmonitor.common as common';
'require netmonitor.nm-app as app';

var VIEW_NAME = 'settings';   // ← overview/realtime/charts/regions/history/targets/settings

return view.extend({
	load: function() {
		common.css();
		app.registerApi(common.api);                     // 注入现有 api 契约，一字未改
		return Promise.all([ common.loadI18n(), common.api.getConfig() ]);
	},
	render: function(res) {
		var cfg = (res && res[1]) || {};
		var el = document.createElement('div');
		/* 跨视图跳转参数：从 URL query 回填（L.url / hash query） */
		var q = new URLSearchParams(window.location.hash.split('?')[1] || '');
		app.renderView(VIEW_NAME, {
			api: common.api,
			refreshSec: Math.max(1, parseInt(cfg.ui_refresh, 10) || 2),
			interval: parseFloat(cfg.interval) || 0,
			initial: { focus: q.get('focus'), metric: q.get('metric'),
				range: q.get('range'), region: q.get('region'), target: q.get('target') },
			onFocus: function(id) { location.hash = '#realtime?focus=' + encodeURIComponent(id); },
			onFocusChart: function(id) { location.hash = '#charts?focus=' + encodeURIComponent(id); },
			onViewHistory: function() { location.hash = '#history?range=15m'; },
			onAddTarget: function() { location.hash = '#targets?add=1'; },
			onManageTargets: function() { location.hash = '#targets'; },
			onSettings: function() { location.hash = '#settings'; },
			onExport: function() { app.toast('Copied current filter', 'info'); },
			onCompare: function(id, range) { location.hash = '#charts?focus=' + encodeURIComponent(id) + '&range=' + range; },
			onDrill: function(id, region) { location.hash = '#history?target=' + encodeURIComponent(id) + '&region=' + region; }
		}, el);
		return el;
	},
	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
