'use strict';
'require baseclass';
'require ui';
'require rpc';
'require uci';

var callZoraPrefsSet = rpc.declare({ object: 'zora.core', method: 'prefsset', params: ['payload'] });

var ZORA_TABS = [
	{ id: 'dashboard',           label: 'Dashboard 仪表盘',       kbd: 'Dashboard', search: 'zora dashboard overview bento 总览 仪表盘' },
	{ id: 'edit',                label: '编排 Bento 布局',       kbd: 'Layout',    search: 'edit layout bento 编排 布局 模块' },
	{ id: 'settings:appearance', label: '设置 · 外观与画布',       kbd: 'Theme',     search: 'settings appearance theme poll 刷新 外观 主题 逃生舱' },
	{ id: 'settings:guard',      label: '设置 · 安全与访问规则',   kbd: 'Guard',     search: 'settings guard auto ban proxy ip domain whitelist schedule 防爆破 反代 黑名单 域名 白名单 定时' },
	{ id: 'settings:feeds',      label: '设置 · 黑名单订阅',       kbd: 'Feeds',     search: 'settings feeds upload 订阅 黑名单 上传' },
	{ id: 'settings:qos',        label: '设置 · 分流与 QoS 优先',  kbd: 'QoS',       search: 'settings qos dscp game udp qosmate 分流 优先级' },
	{ id: 'settings:wg',         label: '设置 · WireGuard 节点',   kbd: 'WG',        search: 'settings wireguard wg-home vpn 隧道 二维码' },
	{ id: 'settings:system',     label: '设置 · 通知、自检与备份', kbd: 'System',    search: 'settings notify bark telegram selfcheck stun backup 通知 自检 备份' }
];

return baseclass.extend({
	__init__: function() {
		this.routes = [];
		this.categories = [];
		this.logoutNode = null;
		this.menuCatFilter = 'all';
		this.cmdFiltered = [];
		this.cmdSel = 0;
		this.tipTimer = 0;
		this.tipWarmTimer = 0;
		this.tipIsWarm = false;
		this.openCatEl = null;

		this.bindTopbar();
		this.mountOverlays();
		this.mountDock();
		this.bindGlobalShortcuts();

		var self = this;
		ui.menu.load().then(function(tree) {
			self.render(tree);
		}).catch(function() {});
	},

	currentPathKey: function() {
		var p = Array.isArray(L.env.requestpath) ? L.env.requestpath.join('/') : '';
		if (!p && Array.isArray(L.env.dispatchpath))
			p = L.env.dispatchpath.join('/');
		return p;
	},

	isZoraRoute: function(pathKey) {
		var k = pathKey || this.currentPathKey();
		return k === 'admin/zora' || k === 'admin';
	},

	currentZoraTab: function() {
		var h = (window.location.hash || '').replace(/^#/, '').toLowerCase();
		if (h === 'edit') return 'edit';
		if (h === 'settings' || h.indexOf('settings:') === 0) return 'settings';
		return 'dashboard';
	},

	isHiddenRoute: function(path) {
		return path === 'admin/dashboard' ||
			path.indexOf('admin/dashboard/') === 0;
	},

	render: function(tree) {
		var node = tree;
		var url = '';
		this.renderModeMenu(tree);

		if (L.env.dispatchpath && L.env.dispatchpath.length >= 3) {
			for (var i = 0; i < 3 && node; i++) {
				node = node.children ? node.children[L.env.dispatchpath[i]] : null;
				url = url + (url ? '/' : '') + L.env.dispatchpath[i];
			}
			if (node)
				this.renderTabMenu(node, url);
		}

		this.routes = [];
		this.collectRoutes(tree, '', []);
		this.extractAdminCategories(tree);
		this.renderTopNav();
		this.renderMenuDrawerBody();
		this.syncActiveNav();
	},

	extractAdminCategories: function(tree) {
		var self = this;
		this.categories = [];
		this.logoutNode = null;

		var adminNode = tree && tree.children ? tree.children.admin : null;
		if (!adminNode)
			return;

		var topChildren = ui.menu.getChildren(adminNode);
		topChildren.forEach(function(child) {
			var catPath = 'admin/' + child.name;
			if (child.name === 'zora' || child.name === 'dashboard' || self.isHiddenRoute(catPath))
				return;

			if (child.name === 'logout') {
				self.logoutNode = {
					name: 'logout',
					title: _(child.title || 'Logout'),
					path: catPath,
					url: L.url(catPath)
				};
				return;
			}

			var subItems = self.flattenCategoryItems(child, catPath);
			if (subItems.length > 0 || (child.action && child.action.type)) {
				self.categories.push({
					name: child.name,
					title: _(child.title || child.name),
					path: catPath,
					url: L.url(catPath),
					items: subItems
				});
			}
		});
	},

	flattenCategoryItems: function(catNode, catPath) {
		var self = this;
		var list = [];
		var direct = ui.menu.getChildren(catNode);

		direct.forEach(function(item) {
			var itemPath = catPath + '/' + item.name;
			if (self.isHiddenRoute(itemPath))
				return;

			var itemTitle = _(item.title || item.name);
			var grand = ui.menu.getChildren(item);

			if (item.action && item.action.type) {
				list.push({
					name: item.name,
					title: itemTitle,
					path: itemPath,
					url: L.url(itemPath),
					search: (itemTitle + ' ' + itemPath).toLowerCase()
				});
			} else if (grand.length > 0) {
				list.push({
					name: item.name,
					title: itemTitle,
					path: itemPath,
					url: L.url(itemPath),
					search: (itemTitle + ' ' + itemPath).toLowerCase()
				});
			}
		});

		return list;
	},

	renderTopNav: function() {
		var nav = document.getElementById('zora-top-nav');
		if (!nav)
			return;

		var self = this;
		var pathKey = this.currentPathKey();
		var isZora = this.isZoraRoute(pathKey);
		var canHover = window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches;

		nav.innerHTML = '';

		var curTab = this.currentZoraTab();
		var dashLink = E('a', {
			'class': 'tactile-pill' + (isZora && curTab !== 'settings' ? ' is-active' : ''),
			'href': L.url('admin/zora'),
			'data-zora-nav': 'dashboard',
			'click': function(ev) {
				if (self.isZoraRoute()) {
					ev.preventDefault();
					self.navigateZoraSubView('dashboard');
				}
			}
		}, 'Dashboard');
		nav.appendChild(dashLink);

		this.categories.forEach(function(cat) {
			var catActive = (pathKey === cat.path || pathKey.indexOf(cat.path + '/') === 0);

			if (!cat.items.length) {
				nav.appendChild(E('a', {
					'class': 'tactile-pill' + (catActive ? ' is-active' : ''),
					'href': cat.url
				}, cat.title));
				return;
			}

			var itemWrap = E('div', {
				'class': 'zora-nav-item',
				'data-nav-cat': cat.name
			});

			var caretEl = E('span', { 'class': 'zora-nav-caret', 'aria-hidden': 'true' });
			caretEl.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>';
			var btn = E('button', {
				'type': 'button',
				'class': 'tactile-pill zora-nav-cat-btn' + (catActive ? ' is-active' : ''),
				'aria-expanded': 'false',
				'aria-haspopup': 'true'
			}, [
				E('span', {}, cat.title),
				caretEl
			]);

			var menu = E('div', {
				'class': 'zora-cat-dropdown glass-overlay-panel',
				'hidden': 'hidden',
				'role': 'menu'
			});

			cat.items.forEach(function(sub) {
				var subActive = (pathKey === sub.path || pathKey.indexOf(sub.path + '/') === 0);
				menu.appendChild(E('a', {
					'class': 'zora-cat-link' + (subActive ? ' is-active' : ''),
					'href': sub.url,
					'role': 'menuitem'
				}, sub.title));
			});

			var closeTimer = 0;
			var openDropdown = function() {
				clearTimeout(closeTimer);
				if (self.openCatEl && self.openCatEl !== itemWrap)
					self.closeCatDropdown(self.openCatEl);
				menu.hidden = false;
				itemWrap.classList.add('is-open');
				btn.setAttribute('aria-expanded', 'true');
				self.openCatEl = itemWrap;
			};
			var scheduleClose = function() {
				clearTimeout(closeTimer);
				closeTimer = setTimeout(function() {
					self.closeCatDropdown(itemWrap);
				}, 130);
			};

			btn.addEventListener('click', function(ev) {
				ev.stopPropagation();
				if (itemWrap.classList.contains('is-open'))
					self.closeCatDropdown(itemWrap);
				else
					openDropdown();
			});

			if (canHover) {
				itemWrap.addEventListener('pointerenter', function(ev) {
					if (ev.pointerType && ev.pointerType !== 'mouse') return;
					openDropdown();
				});
				itemWrap.addEventListener('pointerleave', function(ev) {
					if (ev.pointerType && ev.pointerType !== 'mouse') return;
					scheduleClose();
				});
			}

			itemWrap.appendChild(btn);
			itemWrap.appendChild(menu);
			nav.appendChild(itemWrap);
		});

		if (this.logoutNode) {
			nav.appendChild(E('a', {
				'class': 'tactile-pill zora-nav-logout',
				'href': this.logoutNode.url
			}, this.logoutNode.title));
		}
	},

	closeCatDropdown: function(wrap) {
		var target = wrap || this.openCatEl;
		if (!target)
			return;
		var menu = target.querySelector('.zora-cat-dropdown');
		var btn = target.querySelector('.zora-nav-cat-btn');
		if (menu) menu.hidden = true;
		if (btn) btn.setAttribute('aria-expanded', 'false');
		target.classList.remove('is-open');
		if (this.openCatEl === target)
			this.openCatEl = null;
	},

	renderTabMenu: function(tree, url, level) {
		var container = document.querySelector('#tabmenu');
		if (!container)
			return E([]);

		var ul = E('ul', { 'class': 'tabs' });
		var children = ui.menu.getChildren(tree);
		var activeNode = null;
		var idx = 3 + (level || 0);
		var self = this;

		children.forEach(function(child) {
			var childPath = url + '/' + child.name;
			if (self.isHiddenRoute(childPath))
				return;
			var isActive = (L.env.dispatchpath && L.env.dispatchpath[idx] == child.name);
			var activeClass = isActive ? ' active' : '';
			var className = 'tabmenu-item-%s%s'.format(child.name, activeClass);
			ul.appendChild(E('li', { 'class': className }, [
				E('a', { 'href': L.url(url, child.name) }, [ _(child.title) ])
			]));
			if (isActive)
				activeNode = child;
		});

		if (ul.children.length == 0)
			return E([]);

		container.appendChild(ul);
		container.style.display = '';

		if (activeNode)
			this.renderTabMenu(activeNode, url + '/' + activeNode.name, (level || 0) + 1);

		return ul;
	},

	renderModeMenu: function(tree) {
		var ul = document.querySelector('#modemenu');
		if (!ul)
			return;

		var children = ui.menu.getChildren(tree);
		children.forEach(function(child, index) {
			var isActive = L.env.requestpath && L.env.requestpath.length
				? child.name === L.env.requestpath[0]
				: index === 0;
			ul.appendChild(E('li', { 'class': isActive ? 'active' : '' }, [
				E('a', { 'href': L.url(child.name) }, [ _(child.title) ])
			]));
		});

		if (ul.children.length > 1)
			ul.style.display = '';
	},

	collectRoutes: function(node, prefix, trail) {
		if (!node)
			return;
		var children = ui.menu.getChildren(node);
		var self = this;

		children.forEach(function(child) {
			var path = prefix ? (prefix + '/' + child.name) : child.name;
			if (self.isHiddenRoute(path))
				return;

			var title = _(child.title || child.name);
			var nextTrail = trail.concat([ title ]);
			var sub = ui.menu.getChildren(child);

			if (child.action && child.action.type) {
				self.routes.push({
					group: trail[1] || trail[0] || 'LuCI',
					title: nextTrail.slice(1).join(' / ') || title,
					path: path,
					url: L.url(path),
					search: (nextTrail.join(' ') + ' ' + path).toLowerCase()
				});
			}

			if (sub.length > 0)
				self.collectRoutes(child, path, nextTrail);
		});
	},

	bindTopbar: function() {
		var self = this;
		var btnEdit = document.getElementById('zora-btn-edit-bento');
		var btnAllMenu = document.getElementById('zora-btn-allmenu');
		var btnCmd = document.getElementById('zora-btn-cmd');
		var btnMode = document.getElementById('zora-btn-mode-toggle');

		if (btnEdit) {
			btnEdit.addEventListener('click', function() {
				if (self.isZoraRoute()) {
					window.dispatchEvent(new CustomEvent('zora:toggle-bento-edit'));
				} else {
					window.location.href = L.url('admin/zora') + '#edit';
				}
			});
		}
		if (btnAllMenu)
			btnAllMenu.addEventListener('click', function() { self.openMenuDrawer(); });
		if (btnCmd)
			btnCmd.addEventListener('click', function() { self.openCommandPalette(); });
		if (btnMode) {
			btnMode.addEventListener('click', function() {
				var cur = self.getThemePref();
				var next = (cur === 'auto') ? 'light' : (cur === 'light' ? 'dark' : 'auto');
				self.setThemePref(next);
				self.showToast(next === 'light' ? '已切换至 浅色模式 (Light)' : (next === 'dark' ? '已切换至 深色模式 (Dark)' : '已切换至 跟随系统 (Auto)'));
			});
		}
		this.syncThemeButton();

		if (window.matchMedia) {
			var mq = window.matchMedia('(prefers-color-scheme: dark)');
			var onOs = function() {
				if (self.getThemePref() === 'auto') {
					var resolved = mq.matches ? 'dark' : 'light';
					document.documentElement.setAttribute('data-zora-mode', resolved);
					document.documentElement.setAttribute('data-darkmode', resolved === 'dark' ? 'true' : 'false');
					self.syncStudioUI();
					window.dispatchEvent(new CustomEvent('zora:theme-changed', { detail: { pref: 'auto', mode: resolved } }));
				}
			};
			if (mq.addEventListener) mq.addEventListener('change', onOs);
			else if (mq.addListener) mq.addListener(onOs);
		}

		document.querySelectorAll('[data-zora-nav]').forEach(function(link) {
			link.addEventListener('click', function(ev) {
				var target = link.getAttribute('data-zora-nav');
				if (self.isZoraRoute()) {
					ev.preventDefault();
					self.navigateZoraSubView(target);
				}
			});
		});

		document.addEventListener('click', function(ev) {
			if (self.openCatEl && !self.openCatEl.contains(ev.target))
				self.closeCatDropdown(self.openCatEl);
		});

		window.addEventListener('hashchange', function() {
			self.syncActiveNav();
		});
		window.addEventListener('popstate', function() {
			self.syncActiveNav();
		});
		window.addEventListener('zora:subview-changed', function(ev) {
			var detail = ev && ev.detail ? ev.detail : {};
			self.syncActiveNav(detail.sub, detail.edit);
		});
		window.addEventListener('zora:bento-edit-state', function(ev) {
			var detail = ev && ev.detail ? ev.detail : {};
			self.syncActiveNav(detail.surface, detail.editing);
		});
	},

	navigateZoraSubView: function(sub) {
		var tab = sub || 'dashboard';
		if (tab === 'overview') tab = 'dashboard';
		var targetHash = (tab === 'dashboard') ? '' : ('#' + tab);
		var curIsSettings = this.currentZoraTab() === 'settings';
		var nextIsSettings = (tab === 'settings' || tab.indexOf('settings:') === 0);
		if (window.location.hash !== targetHash) {
			try {
				if (curIsSettings !== nextIsSettings)
					history.pushState(null, '', L.url('admin/zora') + targetHash);
				else
					history.replaceState(null, '', L.url('admin/zora') + targetHash);
			} catch (e) {
				window.location.hash = targetHash;
			}
		}
		window.dispatchEvent(new CustomEvent('zora:navigate', { detail: { sub: tab } }));
		this.syncActiveNav(nextIsSettings ? 'settings' : 'dashboard', tab === 'edit');
	},

	syncActiveNav: function(explicitSub, explicitEdit) {
		var pathKey = this.currentPathKey();
		var isZora = this.isZoraRoute(pathKey);
		var rawTab = explicitSub || this.currentZoraTab();
		var isSettings = (rawTab === 'settings' || String(rawTab).indexOf('settings:') === 0);
		var isEdit = (typeof explicitEdit === 'boolean') ? explicitEdit : (rawTab === 'edit');

		document.querySelectorAll('[data-zora-nav]').forEach(function(el) {
			el.classList.toggle('is-active', isZora && !isSettings);
		});

		var btnEdit = document.getElementById('zora-btn-edit-bento');
		if (btnEdit) {
			btnEdit.hidden = !(isZora && !isSettings);
			btnEdit.classList.toggle('is-active', isZora && !isSettings && isEdit);
		}

		document.querySelectorAll('#zora-dock-root [data-dock-route]').forEach(function(el) {
			var r = el.getAttribute('data-dock-route');
			var active = false;
			if (isZora) {
				if (r === 'settings') active = isSettings;
				else if (r === 'edit') active = (!isSettings && isEdit);
				else if (r === 'dashboard') active = (!isSettings && !isEdit);
			} else if (pathKey.indexOf('admin/network') === 0) {
				active = (r === 'network');
			} else if (pathKey.indexOf('admin/system') === 0) {
				active = (r === 'system');
			}
			el.classList.toggle('is-active', active);
		});
	},

	mountDock: function() {
		var root = document.getElementById('zora-dock-root');
		if (!root)
			return;

		var self = this;
		var zoraUrl = L.url('admin/zora');
		var netUrl = L.url('admin/network/network');
		var sysUrl = L.url('admin/system/system');

		var makeIcon = function(d) {
			return '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + d + '</svg>';
		};

		var dock = E('aside', { 'class': 'zora-bottom-dock', 'aria-label': 'Zora Floating Dock' });

		var mark = E('a', {
			'class': 'zora-mark',
			'href': zoraUrl,
			'data-tip': 'Zora v0.9.1 · OpenWrt 25.12',
			'data-dock-route': 'mark',
			'click': function(ev) {
				if (self.isZoraRoute()) {
					ev.preventDefault();
					self.navigateZoraSubView('dashboard');
				}
			}
		});
		mark.innerHTML =
			'<svg width="24" height="24" viewBox="0 0 28 28" fill="none" aria-hidden="true">' +
				'<defs><linearGradient id="zoraDockGrad" x1="0" y1="4" x2="0" y2="24" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#4B9BFF"/><stop offset="100%" stop-color="#2470F5"/></linearGradient></defs>' +
				'<rect x="4" y="8" width="4.5" height="14" rx="2.25" fill="url(#zoraDockGrad)"/>' +
				'<rect x="10.5" y="4" width="4.5" height="20" rx="2.25" fill="url(#zoraDockGrad)"/>' +
				'<rect x="17" y="10" width="4.5" height="12" rx="2.25" fill="url(#zoraDockGrad)"/>' +
				'<circle cx="24" cy="7.5" r="2.2" fill="#3B8BFF"/>' +
			'</svg>';
		dock.appendChild(mark);
		dock.appendChild(E('span', { 'class': 'dock-divider', 'aria-hidden': 'true' }));

		var stack = E('nav', { 'class': 'rail-stack', 'aria-label': 'Dock Navigation' });

		var btnDash = E('a', {
			'class': 'rail-btn',
			'href': zoraUrl,
			'data-tip': 'Dashboard 仪表盘',
			'data-dock-route': 'dashboard',
			'click': function(ev) {
				if (self.isZoraRoute()) {
					ev.preventDefault();
					self.navigateZoraSubView('dashboard');
				}
			}
		});
		btnDash.innerHTML = makeIcon('<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>');

		var btnEdit = E('a', {
			'class': 'rail-btn',
			'href': zoraUrl + '#edit',
			'data-tip': '编排布局',
			'data-dock-route': 'edit',
			'click': function(ev) {
				if (self.isZoraRoute()) {
					ev.preventDefault();
					window.dispatchEvent(new CustomEvent('zora:toggle-bento-edit'));
				}
			}
		});
		btnEdit.innerHTML = makeIcon('<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>');

		var btnAllMenu = E('button', {
			'type': 'button',
			'class': 'rail-btn is-launcher',
			'data-tip': '系统菜单 (状态/系统/服务/网络/VPN)',
			'aria-label': '系统菜单',
			'click': function() { self.openMenuDrawer(); }
		});
		btnAllMenu.innerHTML = makeIcon('<line x1="4" y1="7" x2="20" y2="7"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="17" x2="20" y2="17"/>');

		var btnNetwork = E('a', {
			'class': 'rail-btn',
			'href': netUrl,
			'data-tip': '网络接口',
			'data-dock-route': 'network'
		});
		btnNetwork.innerHTML = makeIcon('<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M2 14h4M10 8h4M18 16h4"/>');

		var btnSystem = E('a', {
			'class': 'rail-btn',
			'href': sysUrl,
			'data-tip': '系统管理',
			'data-dock-route': 'system'
		});
		btnSystem.innerHTML = makeIcon('<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M2 20h20"/>');

		var btnSettings = E('a', {
			'class': 'rail-btn',
			'href': zoraUrl + '#settings',
			'data-tip': 'Zora 设置',
			'data-dock-route': 'settings',
			'click': function(ev) {
				if (self.isZoraRoute()) {
					ev.preventDefault();
					self.navigateZoraSubView('settings');
				}
			}
		});
		btnSettings.innerHTML = makeIcon('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.78 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>');

		[btnDash, btnEdit, btnAllMenu, btnNetwork, btnSystem, btnSettings].forEach(function(b) {
			stack.appendChild(b);
		});
		dock.appendChild(stack);

		root.appendChild(dock);
		this.bindTooltips(dock);
		this.syncActiveNav();
	},

	bindTooltips: function(scope) {
		var self = this;
		var tipEl = document.getElementById('zora-tooltip');
		if (!tipEl)
			return;
		var canHover = window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches;
		if (!canHover)
			return;

		var hideTip = function() {
			clearTimeout(self.tipTimer);
			tipEl.classList.remove('is-visible');
		};

		var showFor = function(btn) {
			var text = btn.getAttribute('data-tip');
			if (!text)
				return;
			var r = btn.getBoundingClientRect();
			tipEl.textContent = text;
			var tipW = tipEl.offsetWidth || 120;
			var cx = Math.min(window.innerWidth - tipW / 2 - 12, Math.max(tipW / 2 + 12, r.left + r.width / 2));
			tipEl.style.left = cx + 'px';
			tipEl.style.top = Math.max(14, r.top - 10) + 'px';
			tipEl.classList.toggle('is-instant', self.tipIsWarm);
			tipEl.classList.add('is-visible');
			self.tipIsWarm = true;
			clearTimeout(self.tipWarmTimer);
		};

		scope.querySelectorAll('[data-tip]').forEach(function(btn) {
			btn.addEventListener('pointerenter', function(ev) {
				if (ev.pointerType && ev.pointerType !== 'mouse')
					return;
				clearTimeout(self.tipTimer);
				if (self.tipIsWarm) showFor(btn);
				else self.tipTimer = setTimeout(function() { showFor(btn); }, 280);
			});
			btn.addEventListener('pointerleave', function() {
				hideTip();
				self.tipWarmTimer = setTimeout(function() { self.tipIsWarm = false; }, 450);
			});
			btn.addEventListener('pointerdown', hideTip);
			btn.addEventListener('click', hideTip);
		});
	},

	mountOverlays: function() {
		var root = document.getElementById('zora-overlays-root');
		if (!root)
			return;

		var self = this;
		root.innerHTML =
			'<div class="zora-tooltip" id="zora-tooltip" role="tooltip"></div>' +
			'<div class="glass-scrim" id="zora-scrim"></div>' +
			'<div class="cmd-palette glass-overlay-panel" id="zora-cmd-palette" hidden role="dialog" aria-modal="true" aria-label="Command Palette">' +
				'<div class="cmd-input-row">' +
					'<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" style="color:var(--accent)"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>' +
					'<input type="text" class="cmd-input" id="zora-cmd-input" placeholder="搜索所有 LuCI 菜单 (Lucky / Honk / QoSmate / WireGuard / 防火墙) 或动作..." autocomplete="off">' +
					'<button type="button" class="kbd-chip cmd-close-btn" id="zora-cmd-close" aria-label="关闭命令面板">关闭</button>' +
				'</div>' +
				'<div class="cmd-results" id="zora-cmd-results"></div>' +
			'</div>' +
			'<div class="glass-modal zora-menu-drawer glass-overlay-panel" id="zora-menu-drawer" role="dialog" aria-modal="true" aria-label="系统全部菜单">' +
				'<div class="sheet-grabber" aria-hidden="true"></div>' +
				'<div class="zora-menu-drawer-head">' +
					'<div>' +
						'<div class="zora-menu-drawer-title">系统全部菜单</div>' +
						'<div class="zora-menu-drawer-sub">OpenWrt 原生分类与全部插件页面</div>' +
					'</div>' +
					'<button type="button" class="btn-ghost" id="zora-menu-close">关闭</button>' +
				'</div>' +
				'<div class="zora-menu-search-wrap">' +
					'<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" style="color:var(--ink-muted);flex-shrink:0;"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>' +
					'<input type="text" id="zora-menu-filter" class="zora-menu-filter-input" placeholder="即时过滤菜单 (如: 防火墙 / Lucky / QoSmate / 接口)..." autocomplete="off">' +
				'</div>' +
				'<div class="zora-menu-cat-pills" id="zora-menu-cats"></div>' +
				'<div class="zora-menu-grid" id="zora-menu-grid"></div>' +
				'<div class="zora-menu-drawer-foot" id="zora-menu-foot"></div>' +
			'</div>' +
			'<div class="glass-modal glass-overlay-panel" id="zora-studio-modal" role="dialog" aria-modal="true" aria-label="Zora Appearance and Theme Escape Hatch">' +
				'<div class="sheet-grabber" aria-hidden="true"></div>' +
				'<div style="display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:16px;">' +
					'<div>' +
						'<div style="font-size:16px;font-weight:700;letter-spacing:-0.02em;">Zora 外观与画布设置</div>' +
						'<div style="font-size:12px;color:var(--ink-muted);">Zora v0.9.1 · Light / Dark / System Auto · 一键切换回官方默认 Bootstrap</div>' +
					'</div>' +
					'<button type="button" class="btn-ghost" id="zora-studio-close">关闭</button>' +
				'</div>' +
				'<div style="display:flex;flex-direction:column;gap:14px;">' +
					'<div>' +
						'<div style="font-size:12px;font-weight:600;margin-bottom:6px;color:var(--ink-secondary);">主题外观</div>' +
						'<div class="seg-control">' +
							'<button type="button" class="seg-btn" data-zora-set-pref="light">浅色 Light</button>' +
							'<button type="button" class="seg-btn" data-zora-set-pref="dark">深色 Dark</button>' +
							'<button type="button" class="seg-btn" data-zora-set-pref="auto">跟随系统 Auto</button>' +
						'</div>' +
					'</div>' +
					'<div>' +
						'<div style="font-size:12px;font-weight:600;margin-bottom:6px;color:var(--ink-secondary);">实时刷新间隔</div>' +
						'<div class="seg-control">' +
							'<button type="button" class="seg-btn" data-zora-set-poll="1">1 秒</button>' +
							'<button type="button" class="seg-btn" data-zora-set-poll="2">2 秒</button>' +
							'<button type="button" class="seg-btn" data-zora-set-poll="5">5 秒</button>' +
						'</div>' +
					'</div>' +
					'<div class="switch-row">' +
						'<div class="switch-info"><span class="switch-title">Bento 画布管理</span><span class="switch-desc">重置所有卡片列宽、行高与显隐状态</span></div>' +
						'<button type="button" class="btn-tactile" id="zora-studio-reset-bento">恢复默认 Bento 布局</button>' +
					'</div>' +
					'<div class="switch-row" style="flex-direction:column;align-items:stretch;gap:10px;">' +
						'<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">' +
							'<div class="switch-info"><span class="switch-title">安全逃生舱 (Escape Hatch)</span><span class="switch-desc">通过 UCI 秒切回官方主题，不触碰 fw4 / dnsmasq</span></div>' +
							'<a class="btn-ghost" href="' + L.url('admin/system/system') + '">系统语言与主题设置 <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17 17 7M7 7h10v10"/></svg></a>' +
						'</div>' +
						'<div id="zora-escape-buttons" style="display:flex;gap:8px;flex-wrap:wrap;">' +
							'<button type="button" class="btn-tactile" data-escape-theme="/luci-static/bootstrap">切换回官方默认 Bootstrap</button>' +
						'</div>' +
					'</div>' +
				'</div>' +
			'</div>' +
			'<div class="toast-stack" id="zora-toast-stack" aria-live="polite"></div>';

		document.getElementById('zora-scrim').addEventListener('click', function() { self.closeOverlays(); });
		document.getElementById('zora-studio-close').addEventListener('click', function() { self.closeOverlays(); });
		var cmdClose = document.getElementById('zora-cmd-close');
		if (cmdClose) cmdClose.addEventListener('click', function() { self.closeOverlays(); });
		var menuClose = document.getElementById('zora-menu-close');
		if (menuClose) menuClose.addEventListener('click', function() { self.closeOverlays(); });

		var menuFilter = document.getElementById('zora-menu-filter');
		if (menuFilter) {
			menuFilter.addEventListener('input', function() {
				self.renderMenuGrid();
			});
		}

		root.querySelectorAll('[data-zora-set-pref]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				self.setThemePref(btn.getAttribute('data-zora-set-pref'));
			});
		});

		root.querySelectorAll('[data-zora-set-poll]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var sec = Number(btn.getAttribute('data-zora-set-poll'));
				if (sec !== 1 && sec !== 2 && sec !== 5) sec = 2;
				try { localStorage.setItem('zora_poll_sec', String(sec)); } catch (e) {}
				if (self.isZoraRoute()) {
					window.dispatchEvent(new CustomEvent('zora:poll-changed', { detail: { sec: sec } }));
				} else {
					try { callZoraPrefsSet(JSON.stringify({ poll_sec: sec })).catch(function() {}); } catch (e) {}
				}
				self.syncStudioUI();
				self.showToast('已将实时刷新频率设为 ' + sec + ' 秒', 'ok');
			});
		});

		var resetBentoBtn = document.getElementById('zora-studio-reset-bento');
		if (resetBentoBtn) {
			resetBentoBtn.addEventListener('click', function() {
				try { localStorage.removeItem('zora_bento_v4'); } catch (e) {}
				if (self.isZoraRoute()) {
					window.dispatchEvent(new CustomEvent('zora:reset-bento'));
				} else {
					try { callZoraPrefsSet(JSON.stringify({ bento: [] })).catch(function() {}); } catch (e) {}
				}
				self.showToast('已恢复默认 Bento 布局', 'ok');
			});
		}

		root.querySelectorAll('[data-escape-theme]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				self.switchLuciTheme(btn.getAttribute('data-escape-theme'), btn);
			});
		});

		var cmdInput = document.getElementById('zora-cmd-input');
		cmdInput.addEventListener('input', function(ev) {
			self.filterCommands(ev.target.value);
		});

		this.syncStudioUI();

		window.ZoraShell = {
			openCommandPalette: function() { self.openCommandPalette(); },
			openMenuDrawer: function() { self.openMenuDrawer(); },
			openStudio: function() { self.openStudio(); },
			closeOverlays: function() { self.closeOverlays(); },
			navigateZoraTab: function(tab) { self.navigateZoraSubView(tab); },
			showToast: function(msg, tone) { self.showToast(msg, tone); },
			getThemePref: function() { return self.getThemePref(); },
			setThemePref: function(p) { self.setThemePref(p); },
			setMode: function(m) { self.setThemePref(m); },
			syncStudioUI: function() { self.syncStudioUI(); },
			syncThemeButton: function() { self.syncThemeButton(); }
		};
	},

	renderMenuDrawerBody: function() {
		var catsEl = document.getElementById('zora-menu-cats');
		var footEl = document.getElementById('zora-menu-foot');
		if (!catsEl || !footEl)
			return;

		var self = this;
		catsEl.innerHTML = '';

		var makeCatBtn = function(key, label) {
			var b = E('button', {
				'type': 'button',
				'class': 'micro-pill' + (self.menuCatFilter === key ? ' is-active' : ''),
				'click': function() {
					self.menuCatFilter = key;
					catsEl.querySelectorAll('button').forEach(function(x) {
						x.classList.toggle('is-active', x === b);
					});
					self.renderMenuGrid();
				}
			}, label);
			return b;
		};

		catsEl.appendChild(makeCatBtn('all', '全部'));
		this.categories.forEach(function(cat) {
			catsEl.appendChild(makeCatBtn(cat.name, cat.title));
		});

		footEl.innerHTML = '';
		footEl.appendChild(E('a', {
			'class': 'btn-tactile',
			'href': L.url('admin/zora'),
			'click': function(ev) {
				if (self.isZoraRoute()) {
					ev.preventDefault();
					self.closeOverlays();
					self.navigateZoraSubView('overview');
				}
			}
		}, '返回 Zora 控制台'));

		if (this.logoutNode) {
			footEl.appendChild(E('a', {
				'class': 'btn-ghost zora-logout-pill',
				'href': this.logoutNode.url
			}, '退出登录'));
		}

		this.renderMenuGrid();
	},

	renderMenuGrid: function() {
		var grid = document.getElementById('zora-menu-grid');
		var inp = document.getElementById('zora-menu-filter');
		if (!grid)
			return;

		var q = inp ? (inp.value || '').trim().toLowerCase() : '';
		var pathKey = this.currentPathKey();
		var catFilter = this.menuCatFilter || 'all';
		grid.innerHTML = '';

		var shownGroups = 0;
		this.categories.forEach(function(cat) {
			if (catFilter !== 'all' && cat.name !== catFilter)
				return;

			var items = cat.items.filter(function(item) {
				if (!q) return true;
				return item.search.indexOf(q) !== -1 || cat.title.toLowerCase().indexOf(q) !== -1;
			});
			if (!items.length && cat.items.length > 0)
				return;

			shownGroups++;
			var sec = E('section', { 'class': 'zora-menu-group' }, [
				E('div', { 'class': 'zora-menu-group-head' }, [
					E('span', {}, cat.title),
					E('span', { 'class': 'zora-menu-group-count tabular' }, String(items.length || 1))
				])
			]);

			var list = E('div', { 'class': 'zora-menu-group-links' });
			var arrowSvg = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>';
			if (items.length) {
				items.forEach(function(sub) {
					var isAct = (pathKey === sub.path || pathKey.indexOf(sub.path + '/') === 0);
					var arrowEl = E('span', { 'class': 'zora-menu-link-arrow', 'aria-hidden': 'true' });
					arrowEl.innerHTML = arrowSvg;
					list.appendChild(E('a', {
						'class': 'zora-menu-link' + (isAct ? ' is-active' : ''),
						'href': sub.url
					}, [
						E('span', { 'class': 'zora-menu-link-title' }, sub.title),
						arrowEl
					]));
				});
			} else {
				var isCatAct = (pathKey === cat.path);
				var catArrowEl = E('span', { 'class': 'zora-menu-link-arrow', 'aria-hidden': 'true' });
				catArrowEl.innerHTML = arrowSvg;
				list.appendChild(E('a', {
					'class': 'zora-menu-link' + (isCatAct ? ' is-active' : ''),
					'href': cat.url
				}, [
					E('span', { 'class': 'zora-menu-link-title' }, cat.title),
					catArrowEl
				]));
			}
			sec.appendChild(list);
			grid.appendChild(sec);
		});

		if (!shownGroups) {
			grid.appendChild(E('div', { 'style': 'padding:24px;text-align:center;color:var(--ink-muted);font-size:13px;' }, '未找到匹配的 OpenWrt 系统菜单'));
		}
	},

	openMenuDrawer: function() {
		var drawer = document.getElementById('zora-menu-drawer');
		var wasOpen = drawer && drawer.classList.contains('is-open');
		this.closeOverlays();
		if (wasOpen)
			return;

		this.renderMenuDrawerBody();
		var scrim = document.getElementById('zora-scrim');
		var inp = document.getElementById('zora-menu-filter');
		if (scrim) scrim.classList.add('is-open');
		if (drawer) drawer.classList.add('is-open');
		document.body.classList.add('zora-overlay-lock');
		if (inp) {
			inp.value = '';
			this.renderMenuGrid();
		}
	},

	switchLuciTheme: function(mediaUrlBase, btn) {
		var self = this;
		if (btn) btn.disabled = true;
		self.showToast('正在通过 UCI 切换主题: ' + mediaUrlBase);

		uci.load('luci').then(function() {
			uci.set('luci', 'main', 'mediaurlbase', mediaUrlBase);
			return uci.save();
		}).then(function() {
			return uci.apply();
		}).then(function() {
			window.location.reload();
		}).catch(function(err) {
			if (btn) btn.disabled = false;
			self.showToast('切换失败，请前往 系统 / 系统设置 手动切换: ' + (err && err.message ? err.message : ''), 'danger');
		});
	},

	getThemePref: function() {
		var p = document.documentElement.getAttribute('data-zora-pref');
		if (p === 'light' || p === 'dark' || p === 'auto') return p;
		try {
			var ls = localStorage.getItem('zora_theme_pref') || localStorage.getItem('zora_mode') || 'auto';
			if (ls === 'light' || ls === 'dark' || ls === 'auto') return ls;
		} catch (e) {}
		return 'auto';
	},

	syncThemeButton: function() {
		var p = this.getThemePref();
		var ico = document.getElementById('zora-theme-ico');
		var lbl = document.getElementById('zora-theme-lbl');
		var icons = {
			light: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg>',
			dark: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>',
			auto: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8"/><path d="M12 4v16"/></svg>'
		};
		if (ico) ico.innerHTML = icons[p] || icons.auto;
		if (lbl) lbl.textContent = p === 'light' ? '浅色' : (p === 'dark' ? '深色' : '自动');
	},

	setThemePref: function(pref) {
		var p = (pref === 'light' || pref === 'dark' || pref === 'auto') ? pref : 'auto';
		var resolved = (p === 'auto')
			? (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
			: p;
		document.documentElement.setAttribute('data-zora-pref', p);
		document.documentElement.setAttribute('data-zora-mode', resolved);
		document.documentElement.setAttribute('data-darkmode', resolved === 'dark' ? 'true' : 'false');
		try {
			localStorage.setItem('zora_theme_pref', p);
			localStorage.setItem('zora_mode', p);
		} catch (e) {}
		this.syncThemeButton();
		this.syncStudioUI();
		window.dispatchEvent(new CustomEvent('zora:theme-changed', { detail: { pref: p, mode: resolved } }));
	},

	setMode: function(mode) {
		this.setThemePref(mode);
	},

	syncStudioUI: function() {
		var pref = this.getThemePref();
		var pollSec = 2;
		try {
			var pv = Number(localStorage.getItem('zora_poll_sec') || '2');
			if (pv === 1 || pv === 2 || pv === 5) pollSec = pv;
		} catch (e) {}

		document.querySelectorAll('[data-zora-set-pref]').forEach(function(btn) {
			btn.classList.toggle('is-active', btn.getAttribute('data-zora-set-pref') === pref);
		});
		document.querySelectorAll('[data-zora-set-poll]').forEach(function(btn) {
			btn.classList.toggle('is-active', Number(btn.getAttribute('data-zora-set-poll')) === pollSec);
		});
	},

	closeOverlays: function() {
		this.closeCatDropdown();
		var scrim = document.getElementById('zora-scrim');
		var cmd = document.getElementById('zora-cmd-palette');
		var menu = document.getElementById('zora-menu-drawer');
		var studio = document.getElementById('zora-studio-modal');
		var pop = document.getElementById('zora-svc-popover');
		var rangePop = document.getElementById('zora-range-popover');
		var wgModal = document.getElementById('zora-wg-modal');
		if (scrim) scrim.classList.remove('is-open');
		if (cmd) cmd.hidden = true;
		if (menu) menu.classList.remove('is-open');
		if (studio) studio.classList.remove('is-open');
		if (pop) pop.remove();
		if (rangePop) rangePop.remove();
		if (wgModal) wgModal.remove();
		document.body.classList.remove('zora-overlay-lock');
		window.dispatchEvent(new CustomEvent('zora:overlays-close'));
	},

	openStudio: function() {
		this.closeOverlays();
		this.syncStudioUI();
		var scrim = document.getElementById('zora-scrim');
		var studio = document.getElementById('zora-studio-modal');
		if (scrim) scrim.classList.add('is-open');
		if (studio) studio.classList.add('is-open');
		document.body.classList.add('zora-overlay-lock');
	},

	buildCommandList: function() {
		var self = this;
		var items = [
			{
				group: 'Zora 快捷动作',
				title: '打开系统全部菜单 (状态 / 系统 / 服务 / 网络 / VPN)',
				kbd: 'Menu',
				search: 'menu all categories status system services network vpn 全部菜单 分类',
				run: function() { self.openMenuDrawer(); }
			},
			{
				group: 'Zora 快捷动作',
				title: '切换主题外观 (跟随系统 / 浅色 / 深色)',
				kbd: 'Theme',
				search: 'theme dark light auto system mode 浅色 深色 自动 跟随系统 切换',
				run: function() {
					var cur = self.getThemePref();
					var next = (cur === 'auto') ? 'light' : (cur === 'light' ? 'dark' : 'auto');
					self.setThemePref(next);
					self.showToast(next === 'light' ? '已切换至 浅色模式 (Light)' : (next === 'dark' ? '已切换至 深色模式 (Dark)' : '已切换至 跟随系统 (Auto)'));
				}
			},
			{
				group: 'Zora 快捷动作',
				title: '打开 Zora 外观工坊 & 主题逃生舱 (Bootstrap)',
				kbd: 'Studio',
				search: 'studio theme escape hatch bootstrap 外观 逃生舱',
				run: function() { self.openStudio(); }
			}
		];

		ZORA_TABS.forEach(function(tab) {
			items.push({
				group: 'Zora 控制台功能',
				title: 'Zora · ' + tab.label,
				kbd: tab.kbd,
				search: tab.search,
				run: function() {
					if (self.isZoraRoute()) self.navigateZoraSubView(tab.id);
					else window.location.href = L.url('admin/zora') + (tab.id === 'dashboard' ? '' : '#' + tab.id);
				}
			});
		});

		this.routes.forEach(function(r) {
			if (r.path === 'admin/zora')
				return;
			items.push({
				group: r.group,
				title: r.title,
				kbd: r.path,
				search: r.search,
				run: function() { window.location.href = r.url; }
			});
		});

		return items;
	},

	openCommandPalette: function() {
		var cmd = document.getElementById('zora-cmd-palette');
		var wasOpen = cmd && !cmd.hidden;
		this.closeOverlays();
		if (wasOpen)
			return;

		var scrim = document.getElementById('zora-scrim');
		var inp = document.getElementById('zora-cmd-input');
		if (scrim) scrim.classList.add('is-open');
		if (cmd) cmd.hidden = false;
		document.body.classList.add('zora-overlay-lock');
		if (inp) {
			inp.value = '';
			this.filterCommands('');
			inp.focus();
		}
	},

	filterCommands: function(query) {
		var q = (query || '').trim().toLowerCase();
		var all = this.buildCommandList();
		if (!q) {
			this.cmdFiltered = all.slice(0, 45);
		} else {
			var tokens = q.split(/\s+/);
			this.cmdFiltered = all.filter(function(item) {
				return tokens.every(function(tok) {
					return item.search.indexOf(tok) !== -1 || item.title.toLowerCase().indexOf(tok) !== -1;
				});
			}).slice(0, 50);
		}
		this.cmdSel = 0;
		this.renderCommandResults();
	},

	renderCommandResults: function() {
		var box = document.getElementById('zora-cmd-results');
		if (!box)
			return;

		var self = this;
		box.innerHTML = '';

		if (!this.cmdFiltered.length) {
			box.appendChild(E('div', { 'style': 'padding:18px;text-align:center;color:var(--ink-muted);font-size:12.5px;' }, '未找到匹配的 LuCI 菜单或快捷动作'));
			return;
		}

		var lastGroup = '';
		this.cmdFiltered.forEach(function(item, idx) {
			if (item.group !== lastGroup) {
				lastGroup = item.group;
				box.appendChild(E('div', { 'class': 'cmd-group-label' }, item.group));
			}
			var btn = E('button', {
				'type': 'button',
				'class': 'cmd-item',
				'aria-selected': idx === self.cmdSel ? 'true' : 'false',
				'click': function() {
					self.closeOverlays();
					item.run();
				}
			}, [
				E('span', {}, item.title),
				E('span', { 'class': 'kbd-chip' }, item.kbd)
			]);
			box.appendChild(btn);
		});
	},

	bindGlobalShortcuts: function() {
		var self = this;
		document.addEventListener('keydown', function(e) {
			if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
				e.preventDefault();
				self.openCommandPalette();
				return;
			}
			if (e.key === 'Escape') {
				self.closeOverlays();
				return;
			}
			var cmd = document.getElementById('zora-cmd-palette');
			if (cmd && !cmd.hidden) {
				if (e.key === 'ArrowDown') {
					e.preventDefault();
					self.cmdSel = (self.cmdSel + 1) % Math.max(1, self.cmdFiltered.length);
					self.renderCommandResults();
					var selDown = cmd.querySelector('[aria-selected="true"]');
					if (selDown && selDown.scrollIntoView) selDown.scrollIntoView({ block: 'nearest' });
				} else if (e.key === 'ArrowUp') {
					e.preventDefault();
					self.cmdSel = (self.cmdSel - 1 + Math.max(1, self.cmdFiltered.length)) % Math.max(1, self.cmdFiltered.length);
					self.renderCommandResults();
					var selUp = cmd.querySelector('[aria-selected="true"]');
					if (selUp && selUp.scrollIntoView) selUp.scrollIntoView({ block: 'nearest' });
				} else if (e.key === 'Enter' && self.cmdFiltered[self.cmdSel]) {
					e.preventDefault();
					var item = self.cmdFiltered[self.cmdSel];
					self.closeOverlays();
					item.run();
				}
			}
		});
	},

	showToast: function(msg, tone) {
		var stack = document.getElementById('zora-toast-stack');
		if (!stack)
			return;
		while (stack.children.length >= 4) {
			stack.removeChild(stack.firstElementChild);
		}
		var color = tone === 'ok' ? 'var(--ok)' : tone === 'warn' ? 'var(--warn)' : tone === 'danger' ? 'var(--danger)' : 'var(--accent)';
		var el = E('div', { 'class': 'zora-toast' }, [
			E('span', { 'style': 'width:7px;height:7px;border-radius:50%;background:' + color + ';box-shadow:0 0 8px ' + color + ';flex-shrink:0;' }),
			E('span', {}, String(msg || ''))
		]);
		stack.appendChild(el);
		requestAnimationFrame(function() { el.classList.add('is-shown'); });
		setTimeout(function() {
			el.classList.remove('is-shown');
			setTimeout(function() { if (el.parentNode) el.parentNode.removeChild(el); }, 260);
		}, 2800);
	}
});
