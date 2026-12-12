	function $(id) {
		return document.getElementById(id);
	}

	// 旧版会把主题自动写进 agh-theme，导致外层主题变了面板也不再跟随，
	// 这里只把手动选择存到 agh-theme-pin，并清掉旧的自动值。
	// 取值：dark / light 为手动指定，auto 为跟随系统，空为跟随外层主题。
	var THEME_PIN = 'agh-theme-pin';

	// 外层 LuCI / Argon 主题（wrapper 通过 agh_theme 参数与 postMessage 下发），
	// 手动切换后切回与外层一致时，自动恢复跟随
	var parentTheme = '';
	try {
		var qm = /[?&]agh_theme=(dark|light)/.exec(window.location.search || '');
		if (qm) parentTheme = qm[1];
	} catch (e) { /* 忽略 */ }

	function systemTheme() {
		try {
			if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) return 'dark';
		} catch (e) { /* 忽略 */ }
		return 'light';
	}

	function themePref() {
		try {
			localStorage.removeItem('agh-theme');
			var saved = localStorage.getItem(THEME_PIN) || '';
			return (saved === 'dark' || saved === 'light' || saved === 'auto') ? saved : '';
		} catch (e) {
			return '';
		}
	}

	function savedTheme() {
		var pref = themePref();
		return (pref === 'dark' || pref === 'light') ? pref : '';
	}

	function setSavedTheme(theme) {
		try {
			if (theme === 'dark' || theme === 'light' || theme === 'auto') localStorage.setItem(THEME_PIN, theme);
			else localStorage.removeItem(THEME_PIN);
		} catch (e) { /* 隐私模式下忽略 */ }
	}

	// 实际生效的主题：手动选择优先，其次外层主题，最后跟随系统
	function resolveTheme() {
		var pref = themePref();
		if (pref === 'dark' || pref === 'light') return pref;
		if (pref === 'auto') return systemTheme();
		return parentTheme || systemTheme();
	}

	function applyTheme(theme) {
		var dark = theme === 'dark';
		// 类挂在 html 上，页面首屏前就能生效，避免刷新时闪一下浅色
		document.documentElement.classList.toggle('agh-dark', dark);
		var btn = $('agh-theme-toggle');
		if (btn) {
			// 图标按钮：不换文字，只同步提示语，避免把图标覆盖掉
			var label = dark ? '切换为浅色' : '切换为暗色';
			btn.title = label;
			btn.setAttribute('aria-label', label);
		}
		var sel = $('agh-set-theme');
		if (sel) {
			var want = themePref();
			if (sel.value !== want) sel.value = want;
		}
		reportSurface();
	}

	// 面板卡片有圆角，四角会露出 iframe 自身的画布（浏览器默认白色）。
	// 把卡片实际底色回传给外层，让 iframe 底色同色，四角就不会露白。
	function reportSurface() {
		var color = '';
		var app = document.querySelector('.agh-app');
		if (app) color = window.getComputedStyle(app).backgroundColor || '';
		if (!color || color === 'transparent' || color === 'rgba(0, 0, 0, 0)') color = '';
		try {
			if (window.parent && window.parent !== window) {
				window.parent.postMessage({ type: 'agh-surface', color: color }, window.location.origin);
			}
		} catch (e) { /* 忽略 */ }
	}

	function initTheme() {
		applyTheme(resolveTheme());
		// 系统明暗变化时，跟随系统 / 跟随外层的用户无需刷新即可生效
		try {
			var mq = window.matchMedia('(prefers-color-scheme: dark)');
			if (mq && mq.addEventListener) {
				mq.addEventListener('change', function () {
					if (!savedTheme()) applyTheme(resolveTheme());
				});
			}
		} catch (e) { /* 旧浏览器忽略 */ }
	}

	function toggleTheme() {
		var next = document.documentElement.classList.contains('agh-dark') ? 'light' : 'dark';
		// 切回与外层主题一致时取消手动覆盖，继续跟随外层主题
		setSavedTheme(parentTheme && next === parentTheme ? '' : next);
		applyTheme(next);
	}

	// 设置页主题下拉：跟随外层 / 跟随系统 / 强制浅色 / 强制暗色
	function setTheme(mode) {
		if (mode !== 'dark' && mode !== 'light' && mode !== 'auto') mode = '';
		setSavedTheme(mode);
		applyTheme(resolveTheme());
	}

	// 跟随外层 LuCI（明暗）与 Argon 主题
	function initThemeSync() {
		window.addEventListener('message', function (e) {
			if (e.origin !== window.location.origin) return;
			var data = e.data || {};
			if (data.type !== 'agh-theme') return;
			if (data.mode !== 'dark' && data.mode !== 'light') return;
			parentTheme = data.mode;
			// 用户手动选过主题就不再被外层覆盖
			if (!savedTheme()) applyTheme(resolveTheme());
		});
	}

	// 界面布局：fixed=固定 1200 居中（默认，与旧版一致），fluid=铺满可用宽度。
	// 外层 wrapper 里的 iframe 宽度也要跟着变，所以切换后通过 postMessage 下发。
	var LAYOUT_PIN = 'agh-layout-pin';

	function savedLayout() {
		try {
			var v = localStorage.getItem(LAYOUT_PIN) || '';
			return (v === 'fixed' || v === 'fluid') ? v : '';
		} catch (e) {
			return '';
		}
	}

	function applyLayout(mode) {
		var fluid = mode === 'fluid';
		document.documentElement.classList.toggle('agh-layout-fluid', fluid);
		var btn = $('agh-layout-toggle');
		if (btn) {
			var label = fluid ? '切换为固定宽度' : '切换为自动适应宽度';
			btn.title = label;
			btn.setAttribute('aria-label', label);
		}
		var sel = $('agh-set-layout');
		if (sel && sel.value !== mode) sel.value = mode;
		try {
			if (window.parent && window.parent !== window) {
				window.parent.postMessage({ type: 'agh-layout', mode: mode }, window.location.origin);
			}
		} catch (e) { /* 忽略 */ }
	}

	function initLayout() {
		// 首选本地记住的选择（点按钮立即生效、刷新不闪），
		// 其次是面板首屏注入的服务端 uci 值，最后回退固定宽度
		applyLayout(savedLayout() || CFG.layout || 'fixed');
	}

	function setLayout(mode, persist) {
		if (mode !== 'fixed' && mode !== 'fluid') mode = 'fixed';
		if (persist) {
			try { localStorage.setItem(LAYOUT_PIN, mode); } catch (e) { /* 忽略 */ }
		}
		applyLayout(mode);
	}

	// 设置表单保存后以 uci 为准，清掉本浏览器的临时选择，避免两边打架
	function clearLayoutPin() {
		try { localStorage.removeItem(LAYOUT_PIN); } catch (e) { /* 忽略 */ }
	}

	function toggleLayout() {
		var next = document.documentElement.classList.contains('agh-layout-fluid') ? 'fixed' : 'fluid';
		// 只记在本浏览器；设置页下拉会同步显示该值，点「保存并应用」后写入 uci
		setLayout(next, true);
	}

	// 开关旁边的状态文字，可按开关自定义开/关文案
	function updateSwitchStates() {
		var nodes = document.querySelectorAll('.agh-switch-state');
		for (var i = 0; i < nodes.length; i++) {
			var el = nodes[i];
			// 用 getElementById 而非本地 $()：避免 CodeQL 把 $ 当成 jQuery 的 HTML 解析入口（js/xss-through-dom）
			var target = el.getAttribute('data-for');
			var input = target ? document.getElementById(target) : null;
			var on = !!(input && input.checked);
			el.textContent = on
				? (el.getAttribute('data-on') || '已开启')
				: (el.getAttribute('data-off') || '已关闭');
			el.classList.toggle('is-on', on);
		}
	}

