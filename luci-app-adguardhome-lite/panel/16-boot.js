	function init() {
		initTheme();
		initThemeSync();
		initLayout();
		enhanceSelects();
		initEvents();
		updateSwitchStates();
		var hash = (window.location.hash || '').replace('#', '');
		// 外层 LuCI 刷新会用固定地址重建 iframe，#hash 丢失时沿用上次页签
		if (!hash) {
			try { hash = window.sessionStorage.getItem('agh-tab') || ''; } catch (e) {}
		}
		if (!hash) hash = 'overview';
		switchTab(hash, false);
		refreshStatus();
		resumePluginUpdate();
		loadLegacyScan();
		// 2 秒刷新，接近 AGH 面板的实时效果；动作执行中也继续刷新统计，避免数字停住
		setInterval(function () {
			if (document.hidden) return;
			refreshStatus(true);
		}, 2000);
		// 切回页面时立刻补一次，不用等下一个周期
		document.addEventListener('visibilitychange', function () {
			if (!document.hidden) refreshStatus(true);
		});
	}

	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', init);
	} else {
		init();
	}
})();
