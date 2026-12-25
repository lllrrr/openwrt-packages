	function switchSettingsTab(name) {
		var valid = ['svc', 'upstream'];
		if (valid.indexOf(name) < 0) name = 'svc';
		var tabs = document.querySelectorAll('#agh-settings-tabs .agh-subtab');
		for (var i = 0; i < tabs.length; i++) {
			tabs[i].classList.toggle('is-active', tabs[i].getAttribute('data-subtab') === name);
		}
		var cards = document.querySelectorAll('#agh-tab-settings .agh-card[data-subpanel]');
		for (var j = 0; j < cards.length; j++) {
			cards[j].classList.toggle('is-active', cards[j].getAttribute('data-subpanel') === name);
		}
		// 「安全与保留」两张卡在同一个双栏容器里，切到 DNS 解析时整组隐藏，避免留下空档
		var svcGroup = document.querySelector('#agh-tab-settings .agh-cols-2');
		if (svcGroup) svcGroup.style.display = name === 'svc' ? '' : 'none';
		state.settingsSubtab = name;
	}

	function switchLogTab(name) {
		if (state.logsEnabled === false) return;
		var valid = ['sys', 'query'];
		if (valid.indexOf(name) < 0) name = 'sys';
		var tabs = document.querySelectorAll('#agh-logs-tabs .agh-subtab');
		for (var i = 0; i < tabs.length; i++) {
			tabs[i].classList.toggle('is-active', tabs[i].getAttribute('data-logtab') === name);
		}
		var cards = document.querySelectorAll('#agh-tab-logs .agh-card[data-logpanel]');
		for (var j = 0; j < cards.length; j++) {
			cards[j].classList.toggle('is-active', cards[j].getAttribute('data-logpanel') === name);
		}
		state.logSubtab = name;
		if (name === 'query') resetQueryLog();
		else loadLogs();
	}

	// 顶部标签的选中指示条：由一条元素跟着当前按钮滑动，而不是每个按钮各画一条线
	function moveTabIndicator() {
		var bar = document.getElementById('agh-tab-indicator');
		if (!bar) return;
		var active = document.querySelector('.agh-tab.is-active');
		if (!active) return;
		var inset = 12;
		bar.style.width = Math.max(0, active.offsetWidth - inset * 2) + 'px';
		bar.style.transform = 'translateX(' + (active.offsetLeft + inset) + 'px)';
	}

	window.addEventListener('resize', moveTabIndicator);
	window.addEventListener('load', moveTabIndicator);

	// 日志总开关：同步导航栏日志项和日志面板显隐；关闭时若正在看日志页则切回概览
	function applyLogsEnabled(on) {
		on = on !== false;
		if (state.logsEnabled === on) return;
		state.logsEnabled = on;
		var app = document.querySelector('.agh-app');
		if (app) app.classList.toggle('agh-logs-off', !on);
		if (!on) {
			try {
				if (window.sessionStorage.getItem('agh-tab') === 'logs') window.sessionStorage.setItem('agh-tab', 'overview');
			} catch (e) {}
			var panel = $('agh-tab-logs');
			if (panel && panel.classList.contains('is-active')) switchTab('overview');
			else moveTabIndicator();
		} else {
			moveTabIndicator();
		}
	}

	function switchTab(name, updateHash) {
		var valid = ['overview', 'settings', 'filters', 'advanced', 'logs', 'guide'];
		if (valid.indexOf(name) < 0) name = 'overview';
		if (name === 'logs' && state.logsEnabled === false) name = 'overview';

		var tabs = document.querySelectorAll('.agh-tab');
		for (var i = 0; i < tabs.length; i++) {
			tabs[i].classList.toggle('is-active', tabs[i].getAttribute('data-tab') === name);
		}
		var panels = document.querySelectorAll('.agh-tab-panel');
		for (var j = 0; j < panels.length; j++) {
			panels[j].classList.toggle('is-active', panels[j].id === 'agh-tab-' + name);
		}
		moveTabIndicator();

		if (name === 'settings' && !state.settings) loadSettings();
		if (name === 'settings') switchSettingsTab(state.settingsSubtab || 'svc');
		if (name === 'filters') loadFilters(true);
		if (name === 'advanced' && !state.yamlLoaded) loadYaml();
		if (name === 'logs') switchLogTab(state.logSubtab || 'sys');

		if (updateHash !== false && window.history && window.history.replaceState) {
			window.history.replaceState(null, '', '#' + name);
		}
		// 面板在内层 iframe 中，#hash 会随外层刷新丢失，用 sessionStorage 兜底
		if (updateHash !== false) {
			try { window.sessionStorage.setItem('agh-tab', name); } catch (e) {}
		}
	}

