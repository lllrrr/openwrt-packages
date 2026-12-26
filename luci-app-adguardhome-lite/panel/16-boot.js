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
			// 认证失败后退避 30 秒，避免每 2 秒 401 触发 AdGuard Home 登录封禁
			if (state.statsAuthFailed && Date.now() < (state.statsRetryAt || 0)) return;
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

	// 主题给承载本页的 iframe 固定了 8px 圆角，卡片的圆角再大也会被它裁掉。
	// 这里把直接父级 iframe 的圆角放大到与卡片一致，四角才能显示成卡片自己的大圆角。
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
