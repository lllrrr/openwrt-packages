'use strict';
'require baseclass';
'require uci';
'require ui';
'require zora.rpc as zrpc';

var esc = zrpc.esc;
var safeCall = zrpc.safeCall;
var fmtBytes = zrpc.fmtBytes;
var fmtTime = zrpc.fmtTime;
var toast = zrpc.toast;

var SECTIONS = [
	{ id: 'appearance', label: '外观与画布' },
	{ id: 'guard',      label: '安全与访问规则' },
	{ id: 'feeds',      label: '黑名单订阅' },
	{ id: 'qos',        label: '分流与 QoS 优先' },
	{ id: 'wg',         label: 'WireGuard 节点' },
	{ id: 'system',     label: '通知、自检与备份' }
];

var CHECK_NAMES = {
	watcher: '后台守护进程 (zora-watch)',
	logread: '系统日志流 (logread)',
	rulesfile: '持久化防火墙规则文件',
	nftset: '内核 nftables IP 集合同步',
	nfthook: '防火墙阻断链挂载状态',
	geodb: '离线 IP 归属地数据库 (ip2region)',
	state: '配置存储目录可写性 (/etc/zora)',
	appstats: '应用统计调度周期 (tick)',
	autoprot: '登录防爆破自动封禁',
	luci_realip: 'LuCI 真实客户端 IP 透传',
	proxyengine: '代理分流引擎 (Honk / OpenClash)',
	honk: 'Honk eBPF TPROXY 核心',
	qosmate: 'QoSmate HFSC + CAKE 队列',
	dnsmasq: 'Dnsmasq DNS 与 DNSSEC 代理'
};

var FIXABLE_CHECKS = {
	nftset: 1, rulesfile: 1, nfthook: 1,
	watcher: 1, appstats: 1, logread: 1, luci_realip: 1
};

var NOTIFY_EVENT_LABELS = {
	auto_block: '自动封禁攻击源',
	new_device: '新设备接入提示',
	expire: '封禁到期解除',
	final_fallback: '节点组兜底回落',
	dep_down: '依赖服务离线',
	dep_up: '依赖服务恢复',
	daily_report: '每日流量日报',
	sys_alert: '内存 / OOM / CT 告警',
	qos_alert: 'QoSmate 丢包异常'
};

var FEED_INTERVALS = [
	{ v: 0,      l: '仅手动刷新' },
	{ v: 3600,   l: '每小时' },
	{ v: 21600,  l: '每 6 小时' },
	{ v: 86400,  l: '每天' },
	{ v: 604800, l: '每周' }
];

var DSCP_OPTIONS = [
	{ v: 'ef',   l: 'EF (46) · 最高实时 / 1:11 语音游戏' },
	{ v: 'cs5',  l: 'CS5 (40) · 高优先交互 / 1:11' },
	{ v: 'cs4',  l: 'CS4 (32) · 视频会议流媒体 / 1:12' },
	{ v: 'af41', l: 'AF41 (34) · 优先多媒体 / 1:12' },
	{ v: 'cs0',  l: 'CS0 (0) · 默认标准队列 / 1:13' },
	{ v: 'cs2',  l: 'CS2 (16) · 常规业务 / 1:14' },
	{ v: 'cs1',  l: 'CS1 (8) · 后台下载低优 / 1:15' }
];

function normalizeSection(raw) {
	var s = String(raw || '').toLowerCase();
	for (var i = 0; i < SECTIONS.length; i++) {
		if (SECTIONS[i].id === s) return s;
	}
	return 'appearance';
}

return baseclass.extend({
	SECTIONS: SECTIONS,
	normalizeSection: normalizeSection,

	create: function(opts) {
		var self = Object.create(this);
		self.opts = opts || {};
		self.section = normalizeSection(opts && opts.section);
		self.cache = {
			devices: [],
			apps: [],
			wgConfigs: {}
		};
		self._ipCatSeq = 0;
		self.rootEl = null;
		self.bodyEl = null;
		self.pillsEl = null;
		return self;
	},

	mount: function(hostEl, initialSection) {
		this.hostEl = hostEl;
		this.section = normalizeSection(initialSection || this.section);
		if (!this._boundGlobalSync) {
			var self = this;
			this._boundGlobalSync = true;
			window.addEventListener('zora:theme-changed', function() {
				if (self.section === 'appearance' && self.bodyEl && self.hostEl && !self.hostEl.hidden)
					self.renderAppearance();
			});
			window.addEventListener('zora:poll-changed', function() {
				if (self.section === 'appearance' && self.bodyEl && self.hostEl && !self.hostEl.hidden)
					self.renderAppearance();
			});
		}
		this.buildShell();
		this.switchSection(this.section, true);
		return this.rootEl;
	},

	buildShell: function() {
		var self = this;
		this.hostEl.innerHTML = '';

		var backBtn = E('button', {
			'type': 'button',
			'class': 'btn-tactile',
			'id': 'zora-settings-back',
			'click': function() {
				if (self.opts.onBack) self.opts.onBack();
			}
		});
		backBtn.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/></svg><span>返回 Dashboard</span>';

		var header = E('header', { 'class': 'zora-settings-header bento-card' }, [
			E('div', { 'class': 'zora-settings-title-row' }, [
				backBtn,
				E('div', { 'class': 'zora-settings-heading' }, [
					E('h1', { 'class': 'zora-settings-title' }, 'Zora 设置中心'),
					E('p', { 'class': 'zora-settings-sub' }, '原生 Porcelain Glass 控制台 · Zora v0.9.1 · 进入设置时已自动暂停 Dashboard 实时轮询')
				])
			]),
			this.pillsEl = E('nav', {
				'class': 'zora-settings-pills',
				'aria-label': '设置分组导航'
			}, SECTIONS.map(function(sec) {
				return E('button', {
					'type': 'button',
					'class': 'zora-ws-tab' + (sec.id === self.section ? ' is-active' : ''),
					'data-sec-id': sec.id,
					'click': function() { self.switchSection(sec.id); }
				}, sec.label);
			}))
		]);

		this.bodyEl = E('div', { 'class': 'zora-settings-body', 'id': 'zora-settings-body' });
		this.rootEl = E('section', { 'class': 'zora-settings-shell' }, [header, this.bodyEl]);
		this.hostEl.appendChild(this.rootEl);
	},

	byId: function(id) {
		return (this.hostEl && this.hostEl.querySelector('[id="' + id + '"]')) || document.getElementById(id);
	},

	switchSection: function(rawSec, silent) {
		var sec = normalizeSection(rawSec);
		this.section = sec;

		if (this.pillsEl) {
			var activeBtn = null;
			this.pillsEl.querySelectorAll('[data-sec-id]').forEach(function(btn) {
				var on = btn.getAttribute('data-sec-id') === sec;
				btn.classList.toggle('is-active', on);
				if (on) activeBtn = btn;
			});
			if (activeBtn && activeBtn.scrollIntoView) {
				activeBtn.scrollIntoView({ block: 'nearest', inline: 'center' });
				if (window.requestAnimationFrame) {
					window.requestAnimationFrame(function() {
						if (activeBtn.scrollIntoView)
							activeBtn.scrollIntoView({ block: 'nearest', inline: 'center' });
					});
				}
			}
		}

		if (!silent && this.opts.onSectionChange)
			this.opts.onSectionChange(sec);

		if (sec === 'appearance') this.renderAppearance();
		else if (sec === 'guard') this.renderGuard();
		else if (sec === 'feeds') this.renderFeeds();
		else if (sec === 'qos') this.renderQos();
		else if (sec === 'wg') this.renderWg();
		else if (sec === 'system') this.renderSystem();
	},

	/* ======================================================================
	   SECTION 1: APPEARANCE & CANVAS
	   ====================================================================== */
	renderAppearance: function() {
		var self = this;
		var curPref = document.documentElement.getAttribute('data-zora-pref') || 'auto';
		if (curPref !== 'light' && curPref !== 'dark' && curPref !== 'auto') curPref = 'auto';
		var curPoll = zrpc.getPollIntervalSec();

		this.bodyEl.innerHTML =
			'<div class="zora-settings-grid">' +
				'<article class="bento-card zora-set-card">' +
					'<div class="card-head"><div><h2 class="card-title">主题外观与实时刷新</h2><p class="zora-card-desc">支持浅色、深色与跟随系统自动切换，搭配纯净零眩光玻璃表面</p></div></div>' +
					'<div class="zora-set-stack">' +
						'<div>' +
							'<div class="zora-field-label">主题外观</div>' +
							'<div class="seg-control">' +
								'<button type="button" class="seg-btn ' + (curPref === 'light' ? 'is-active' : '') + '" data-set-pref="light">浅色 Light</button>' +
								'<button type="button" class="seg-btn ' + (curPref === 'dark' ? 'is-active' : '') + '" data-set-pref="dark">深色 Dark</button>' +
								'<button type="button" class="seg-btn ' + (curPref === 'auto' ? 'is-active' : '') + '" data-set-pref="auto">跟随系统 Auto</button>' +
							'</div>' +
						'</div>' +
						'<div>' +
							'<div class="zora-field-label">实时刷新间隔</div>' +
							'<div class="seg-control">' +
								[1, 2, 5].map(function(sec) {
									return '<button type="button" class="seg-btn ' + (curPoll === sec ? 'is-active' : '') + '" data-set-poll="' + sec + '">' + sec + ' 秒' + (sec === 2 ? ' (默认)' : '') + '</button>';
								}).join('') +
							'</div>' +
							'<div class="zora-field-hint">切换至「设置中心」时会自动暂停后台轮询，返回 Dashboard 后立即按此频率恢复。</div>' +
						'</div>' +
					'</div>' +
				'</article>' +
				'<article class="bento-card zora-set-card">' +
					'<div class="card-head"><div><h2 class="card-title">Bento 画布管理与安全逃生舱</h2><p class="zora-card-desc">重置 Bento 网格排布，或一键切回 OpenWrt 官方默认 Bootstrap 主题</p></div></div>' +
					'<div class="zora-set-stack">' +
						'<div class="switch-row">' +
							'<div class="switch-info"><span class="switch-title">Bento 画布管理</span><span class="switch-desc">重置所有卡片宽度、高度与显隐状态为 12 列平衡排布</span></div>' +
							'<button type="button" class="btn-tactile" id="zora-set-reset-bento">恢复默认 Bento 布局</button>' +
						'</div>' +
						'<div class="switch-row">' +
							'<div class="switch-info"><span class="switch-title">安全逃生舱（切换回官方默认 Bootstrap）</span><span class="switch-desc">通过 UCI 立即切换主题，绝不触碰 fw4 / dnsmasq</span></div>' +
							'<button type="button" class="btn-tactile is-danger-soft" id="zora-set-escape-bootstrap">切换回官方默认 Bootstrap</button>' +
						'</div>' +
						'<div style="display:flex;justify-content:flex-end;">' +
							'<a class="btn-ghost" href="' + L.url('admin/system/system') + '">前往系统语言与主题管理 <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17 17 7M7 7h10v10"/></svg></a>' +
						'</div>' +
					'</div>' +
				'</article>' +
			'</div>';

		this.bodyEl.querySelectorAll('[data-set-pref]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var p = btn.getAttribute('data-set-pref');
				if (window.ZoraShell && window.ZoraShell.setThemePref) {
					window.ZoraShell.setThemePref(p);
				} else {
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
				}
				self.renderAppearance();
			});
		});

		this.bodyEl.querySelectorAll('[data-set-poll]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var sec = zrpc.setPollIntervalSec(Number(btn.getAttribute('data-set-poll')));
				if (self.opts.onPollChange) self.opts.onPollChange(sec);
				toast('已将实时刷新频率设为 ' + sec + ' 秒', 'ok');
				self.renderAppearance();
			});
		});

		var resetBtn = this.byId('zora-set-reset-bento');
		if (resetBtn) {
			resetBtn.addEventListener('click', function() {
				if (self.opts.onResetBento) self.opts.onResetBento();
				else zrpc.resetBentoLayout();
				toast('已恢复默认 Bento 12 列网格布局', 'ok');
			});
		}

		var escBtn = this.byId('zora-set-escape-bootstrap');
		if (escBtn) {
			escBtn.addEventListener('click', function() {
				escBtn.disabled = true;
				toast('正在通过 UCI 切换至 Bootstrap...');
				uci.load('luci').then(function() {
					uci.set('luci', 'main', 'mediaurlbase', '/luci-static/bootstrap');
					return uci.save();
				}).then(function() {
					return uci.apply();
				}).then(function() {
					window.location.reload();
				}).catch(function(err) {
					escBtn.disabled = false;
					toast('切换失败: ' + (err && err.message ? err.message : ''), 'danger');
				});
			});
		}
	},

	/* ======================================================================
	   SECTION 2: GUARD (AUTO-BAN, TRUSTED PROXIES, IP BLACKLIST, DOMAINS, WL, SCHED)
	   ====================================================================== */
	renderGuard: function() {
		var self = this;
		this.guardIpCat = this.guardIpCat || '';
		this.guardDomQuery = this.guardDomQuery || '';
		this.bodyEl.innerHTML = '<div class="bento-card" style="padding:28px;display:grid;place-items:center;"><div class="spinning">正在加载安全策略与内核规则…</div></div>';

		Promise.all([
			safeCall(zrpc.callAutoGet()),
			safeCall(zrpc.callProxyList()),
			safeCall(zrpc.callIpList('500', this.guardIpCat)),
			safeCall(zrpc.callDomainList()),
			safeCall(zrpc.callWlList()),
			safeCall(zrpc.callSchedList()),
			safeCall(zrpc.callList('0')),
			safeCall(zrpc.callKnownList())
		]).then(function(res) {
			if (self.section !== 'guard') return;
			self.guardData = {
				auto: res[0] || {},
				proxies: (res[1] && res[1].proxies) || [],
				ipsRes: res[2] || {},
				domainsRes: res[3] || {},
				wlRes: res[4] || {},
				scheds: (res[5] && res[5].rules) || [],
				devices: (res[6] && res[6].devices) || [],
				knownRes: res[7] || {}
			};
			self.cache.devices = self.guardData.devices;
			self.paintGuard();
		});
	},

	paintGuard: function() {
		var self = this;
		var g = this.guardData || {};
		var a = g.auto || {};
		var proxies = g.proxies || [];
		var ips = (g.ipsRes && g.ipsRes.ips) || [];
		var ipTotal = (g.ipsRes && g.ipsRes.count) || ips.length;
		var domRes = g.domainsRes || {};
		var domains = domRes.domains || [];
		var wlMacs = (g.wlRes && g.wlRes.macs) || [];
		var scheds = g.scheds || [];
		var devs = g.devices || [];
		var knownRes = g.knownRes || {};

		var blockedDevs = devs.filter(function(d) { return !!d.blocked; }).sort(function(x, y) {
			return String(x.host || x.mac || '').localeCompare(String(y.host || y.mac || ''));
		});
		var pendingMap = {};
		var pendingDevs = [];
		(knownRes.pending || []).forEach(function(p) {
			if (!p || !p.mac) return;
			var k = String(p.mac).toLowerCase();
			if (!pendingMap[k]) {
				pendingMap[k] = true;
				pendingDevs.push(p);
			}
		});
		devs.forEach(function(d) {
			if (!d || !d.is_new || !d.mac) return;
			var k = String(d.mac).toLowerCase();
			if (!pendingMap[k]) {
				pendingMap[k] = true;
				pendingDevs.push(d);
			}
		});

		var ipCats = [
			{ k: '',       l: '全部' },
			{ k: 'manual', l: '手动' },
			{ k: 'auto',   l: '自动' },
			{ k: 'feed',   l: '订阅' }
		];

		var dayNames = ['日', '一', '二', '三', '四', '五', '六'];
		var devOpts = devs.slice().sort(function(x, y) {
			return String(x.host || x.ip || '').localeCompare(String(y.host || y.ip || ''));
		}).map(function(d) {
			return '<option value="' + esc(d.mac) + '">' + esc((d.host || d.mac) + (d.ip ? ' · ' + d.ip : '')) + '</option>';
		}).join('');

		this.bodyEl.innerHTML =
			'<div class="zora-settings-grid">' +
				/* Card 1: Auto Brute-Force Protection + Trusted Reverse Proxy */
				'<article class="bento-card zora-set-card">' +
					'<div class="card-head">' +
						'<div><h2 class="card-title">登录防爆破自动封禁</h2><p class="zora-card-desc">实时检测 SSH 与 LuCI 登录失败，自动写入 inet zora_block</p></div>' +
						'<button type="button" class="zora-switch" id="zora-g-auto-sw" role="switch" aria-checked="' + String(!!a.enabled) + '"></button>' +
					'</div>' +
					'<div class="zora-set-stack">' +
						'<div class="zora-chip-toggles">' +
							'<label class="zora-check-pill"><input type="checkbox" id="zora-g-ssh-pw" ' + (a.ssh_password !== false ? 'checked' : '') + '><span>SSH 密码错误</span></label>' +
							'<label class="zora-check-pill"><input type="checkbox" id="zora-g-ssh-usr" ' + (a.ssh_user !== false ? 'checked' : '') + '><span>SSH 不存在用户</span></label>' +
							'<label class="zora-check-pill"><input type="checkbox" id="zora-g-web" ' + (a.web_auth !== false ? 'checked' : '') + '><span>LuCI Web 登录失败</span></label>' +
						'</div>' +
						'<div class="zora-form-grid-3">' +
							'<label class="zora-field"><span>失败阈值 (次)</span><input type="number" class="zora-input" id="zora-g-thr" min="1" max="100" value="' + esc(a.threshold || 5) + '"></label>' +
							'<label class="zora-field"><span>时间窗口 (秒)</span><input type="number" class="zora-input" id="zora-g-win" min="60" max="86400" value="' + esc(a.window || 600) + '"></label>' +
							'<label class="zora-field"><span>封禁时长 (秒, 0=永久)</span><input type="number" class="zora-input" id="zora-g-ttl" min="0" max="2592000" value="' + esc(a.ttl === 0 ? 0 : (a.ttl || 86400)) + '"></label>' +
						'</div>' +
						'<div class="zora-btn-row">' +
							'<button type="button" class="btn-tactile is-primary" id="zora-g-auto-save">保存防护策略</button>' +
							'<button type="button" class="btn-tactile" id="zora-g-scan">立即扫描日志</button>' +
						'</div>' +
						'<div class="zora-divider"></div>' +
						'<div>' +
							'<div class="zora-field-label">信任反向代理 (Lucky :1443 永不封禁，并透传真实 IP)</div>' +
							'<div class="zora-chip-list" id="zora-g-proxies">' +
								(proxies.length ? proxies.map(function(p) {
									return '<span class="zora-chip mono">' + esc(p.ip) + '<button type="button" class="zora-chip-x" data-del-proxy="' + esc(p.ip) + '" title="移除" aria-label="移除"><svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg></button></span>';
								}).join('') : '<span class="zora-muted-note">尚未配置信任代理</span>') +
							'</div>' +
							'<div class="zora-inline-form" style="margin-top:8px;">' +
								'<input type="text" class="zora-input mono" id="zora-g-proxy-ip" placeholder="反代 IP，如 192.168.1.5">' +
								'<button type="button" class="btn-tactile" id="zora-g-proxy-add">+ 添加反代</button>' +
							'</div>' +
						'</div>' +
					'</div>' +
				'</article>' +

				/* Card 2: Manual IP Blacklist */
				'<article class="bento-card zora-set-card">' +
					'<div class="card-head">' +
						'<div><h2 class="card-title">手动 IP 封禁黑名单</h2><p class="zora-card-desc" id="zora-g-ip-desc">共 ' + ipTotal + ' 条内核封禁记录（显示当前分类 ' + ips.length + ' 条）</p></div>' +
						'<button type="button" class="btn-ghost is-danger-txt" id="zora-g-ip-flush">清空黑名单</button>' +
					'</div>' +
					'<div class="zora-set-stack">' +
						'<div class="zora-inline-form">' +
							'<input type="text" class="zora-input mono" id="zora-g-ip-val" placeholder="IP 或 CIDR (如 1.2.3.0/24)">' +
							'<input type="text" class="zora-input" id="zora-g-ip-note" placeholder="备注 (可选)">' +
							'<button type="button" class="btn-tactile is-primary" id="zora-g-ip-add">封禁 IP</button>' +
						'</div>' +
						'<div class="zora-day-pills" id="zora-g-ip-cats">' +
							ipCats.map(function(c) {
								return '<button type="button" class="micro-pill ' + ((self.guardIpCat || '') === c.k ? 'is-live' : '') + '" data-ip-cat="' + c.k + '">' + c.l + '</button>';
							}).join('') +
						'</div>' +
						'<input type="text" class="zora-input" id="zora-g-ip-filter" placeholder="过滤当前黑名单 IP / 备注 / 来源...">' +
						'<div class="zora-scroll-table" id="zora-g-ip-list">' +
							self.renderIpRowsHtml(ips, '') +
						'</div>' +
					'</div>' +
				'</article>' +

				/* Card 3: Domain Blocking (dnsmasq) */
				'<article class="bento-card zora-set-card">' +
					'<div class="card-head">' +
						'<div><h2 class="card-title">域名拦截 (Dnsmasq)</h2><p class="zora-card-desc">已生效 ' + esc(domRes.count || domains.length) + ' 个拦截域名</p></div>' +
						'<button type="button" class="zora-switch" id="zora-g-dom-sw" role="switch" aria-checked="' + String(domRes.enabled !== false) + '"></button>' +
					'</div>' +
					'<div class="zora-set-stack">' +
						'<div class="zora-inline-form">' +
							'<input type="text" class="zora-input mono" id="zora-g-dom-val" placeholder="输入要屏蔽的域名 (如 ads.example.com)">' +
							'<button type="button" class="btn-tactile is-primary" id="zora-g-dom-add">+ 添加域名</button>' +
						'</div>' +
						'<input type="text" class="zora-input" id="zora-g-dom-filter" value="' + esc(self.guardDomQuery || '') + '" placeholder="搜索已屏蔽域名…">' +
						'<div class="zora-chip-list zora-chip-scroll" id="zora-g-dom-list">' +
							self.renderDomainChipsHtml(domains, self.guardDomQuery || '') +
						'</div>' +
					'</div>' +
				'</article>' +

				/* Card 4: MAC Whitelist & Scheduled Block Rules */
				'<article class="bento-card zora-set-card">' +
					'<div class="card-head"><div><h2 class="card-title">MAC 白名单与定时断网规则</h2><p class="zora-card-desc">白名单设备在开启「陌生隔离 Panic」或手动封禁时受保护</p></div></div>' +
					'<div class="zora-set-stack">' +
						'<div>' +
							'<div class="zora-field-label">受保护 MAC 白名单 (' + wlMacs.length + ')</div>' +
							'<div class="zora-chip-list">' +
								(wlMacs.length ? wlMacs.map(function(m) {
									return '<span class="zora-chip"><span class="mono">' + esc(m.host ? (m.host + ' · ' + m.mac) : m.mac) + '</span><button type="button" class="zora-chip-x" data-del-wl="' + esc(m.mac) + '" aria-label="移除"><svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg></button></span>';
								}).join('') : '<span class="zora-muted-note">暂无白名单设备</span>') +
							'</div>' +
							'<div class="zora-inline-form" style="margin-top:8px;">' +
								'<select class="zora-select" id="zora-g-wl-pick"><option value="">从在线设备快速选择…</option>' + devOpts + '</select>' +
								'<input type="text" class="zora-input mono" id="zora-g-wl-mac" placeholder="或输入 MAC (aa:bb:cc:dd:ee:ff)">' +
								'<button type="button" class="btn-tactile" id="zora-g-wl-add">+ 加入白名单</button>' +
							'</div>' +
						'</div>' +
						'<div class="zora-divider"></div>' +
						'<div>' +
							'<div class="zora-field-label">定时断网规则 (' + scheds.length + ')</div>' +
							'<div class="zora-sched-builder">' +
								'<select class="zora-select" id="zora-g-sch-mac"><option value="">选择设备…</option>' + devOpts + '</select>' +
								'<input type="time" class="zora-input" id="zora-g-sch-start" value="23:00">' +
								'<input type="time" class="zora-input" id="zora-g-sch-stop" value="07:00">' +
								'<button type="button" class="btn-tactile is-primary" id="zora-g-sch-add">+ 添加时段</button>' +
							'</div>' +
							'<div class="zora-day-pills" id="zora-g-sch-days">' +
								[1, 2, 3, 4, 5, 6, 0].map(function(d) {
									return '<button type="button" class="micro-pill is-live" data-day="' + d + '">周' + dayNames[d] + '</button>';
								}).join('') +
							'</div>' +
							'<div class="zora-list-stack" style="margin-top:8px;">' +
								(scheds.length ? scheds.map(function(r) {
									var dTxt = (r.days || []).map(function(d) { return '周' + (dayNames[d] || d); }).join(' ');
									return '<div class="switch-row">' +
										'<div class="switch-info">' +
											'<span class="switch-title">' + esc(r.name || r.mac) + ' <span class="badge-pill ' + (r.active ? 'is-danger' : (r.enabled ? 'is-ok' : '')) + '">' + (r.active ? '阻断中' : (r.enabled ? '已启用' : '已暂停')) + '</span></span>' +
											'<span class="switch-desc mono">' + esc(dTxt) + ' · ' + esc(r.start) + ' - ' + esc(r.stop) + '</span>' +
										'</div>' +
										'<div class="zora-btn-row">' +
											'<button type="button" class="btn-ghost" data-tog-sch="' + esc(r.id) + '" data-sch-en="' + (r.enabled ? '0' : '1') + '">' + (r.enabled ? '暂停' : '启用') + '</button>' +
											'<button type="button" class="btn-ghost is-danger-txt" data-del-sch="' + esc(r.id) + '">删除</button>' +
										'</div>' +
									'</div>';
								}).join('') : '<div class="zora-muted-note">暂无定时断网规则</div>') +
							'</div>' +
						'</div>' +
					'</div>' +
				'</article>' +

				/* Card 5: Blocked LAN MACs & Pending Unknown Devices */
				'<article class="bento-card zora-set-card" style="grid-column:1 / -1;">' +
					'<div class="card-head">' +
						'<div><h2 class="card-title">终端封禁与新设备准入 (MAC 管控)</h2><p class="zora-card-desc">管理已封禁终端（即使 0 流量也可直接解封），以及「陌生隔离 Panic」待审未知设备 · 已信任 ' + (knownRes.trusted || 0) + ' 台</p></div>' +
						'<button type="button" class="btn-ghost is-danger-txt" id="zora-g-unblock-all" ' + (blockedDevs.length ? '' : 'disabled') + '>全部解封 (' + blockedDevs.length + ')</button>' +
					'</div>' +
					'<div class="zora-qos-split">' +
						'<div>' +
							'<div class="zora-field-label">已封禁 LAN 终端 (' + blockedDevs.length + ')</div>' +
							'<div class="zora-scroll-table">' +
								(blockedDevs.length ? blockedDevs.map(function(d) {
									return '<div class="zora-compact-row">' +
										'<div class="zora-compact-main">' +
											'<strong>' + esc(d.host || d.vendor || d.ip || d.mac) + '</strong>' +
											'<span class="mono zora-muted-note">' + esc(d.mac) + (d.ip ? (' · ' + esc(d.ip)) : '') + '</span>' +
											(d.block_source ? '<span class="badge-pill is-danger">' + esc(d.block_source) + '</span>' : '') +
										'</div>' +
										'<button type="button" class="btn-tactile" data-unblock-mac="' + esc(d.mac) + '">解封</button>' +
									'</div>';
								}).join('') : '<div class="zora-muted-note" style="padding:12px;">当前无被封禁的 LAN 终端</div>') +
							'</div>' +
						'</div>' +
						'<div>' +
							'<div class="zora-field-label">待准入未知 MAC (' + pendingDevs.length + ')</div>' +
							'<div class="zora-scroll-table">' +
								(pendingDevs.length ? pendingDevs.map(function(p) {
									return '<div class="zora-compact-row">' +
										'<div class="zora-compact-main">' +
											'<strong>' + esc(p.host || p.vendor || p.ip || p.mac) + '</strong>' +
											'<span class="mono zora-muted-note">' + esc(p.mac) + (p.ip ? (' · ' + esc(p.ip)) : '') + '</span>' +
										'</div>' +
										'<button type="button" class="btn-tactile is-primary" data-known-add="' + esc(p.mac) + '">准入信任</button>' +
									'</div>';
								}).join('') : '<div class="zora-muted-note" style="padding:12px;">当前无待审新设备</div>') +
							'</div>' +
						'</div>' +
					'</div>' +
				'</article>' +
			'</div>';

		this.bindGuardEvents(ips, domains);
	},

	renderDomainChipsHtml: function(domains, query) {
		var q = String(query || '').trim().toLowerCase();
		var filtered = (domains || []).filter(function(d) {
			if (!q) return true;
			return String(d.domain || '').toLowerCase().indexOf(q) !== -1;
		});
		if (!filtered.length)
			return '<span class="zora-muted-note">' + (q ? '暂无匹配的屏蔽域名' : '暂无屏蔽域名') + '</span>';
		return filtered.slice(0, 180).map(function(d) {
			return '<span class="zora-chip mono">' + esc(d.domain) + '<button type="button" class="zora-chip-x" data-del-dom="' + esc(d.domain) + '" aria-label="移除"><svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg></button></span>';
		}).join('');
	},

	renderIpRowsHtml: function(ips, query) {
		var q = String(query || '').trim().toLowerCase();
		var list = (ips || []).filter(function(item) {
			if (!q) return true;
			return (item.ip || '').toLowerCase().indexOf(q) !== -1 ||
				(item.note || '').toLowerCase().indexOf(q) !== -1 ||
				(item.source || '').toLowerCase().indexOf(q) !== -1 ||
				(item.feed_name || '').toLowerCase().indexOf(q) !== -1;
		});
		if (!list.length)
			return '<div class="zora-muted-note" style="padding:14px;text-align:center;">暂无匹配的封禁 IP</div>';
		return list.map(function(r) {
			var srcTxt = r.feed_name || r.source || 'manual';
			return '<div class="zora-compact-row">' +
				'<div class="zora-compact-main">' +
					'<span class="mono" style="font-weight:600;">' + esc(r.ip) + '</span>' +
					'<span class="badge-pill">' + esc(srcTxt) + '</span>' +
					(r.geo ? '<span class="zora-muted-note">' + esc(String(r.geo).split('|').filter(Boolean).slice(0, 3).join(' ')) + '</span>' : '') +
					(r.note ? '<span class="zora-muted-note">' + esc(r.note) + '</span>' : '') +
				'</div>' +
				'<div class="zora-compact-actions">' +
					(r.drop_packets ? '<span class="mono zora-muted-note">' + r.drop_packets + ' pkts</span>' : '') +
					'<button type="button" class="btn-ghost is-danger-txt" data-del-ip="' + esc(r.ip) + '">解封</button>' +
				'</div>' +
			'</div>';
		}).join('');
	},

	bindGuardEvents: function(ips, domains) {
		var self = this;
		var curIps = ips || [];
		var curDomains = domains || [];

		var autoSw = document.getElementById('zora-g-auto-sw');
		if (autoSw) {
			autoSw.addEventListener('click', function() {
				var next = autoSw.getAttribute('aria-checked') !== 'true';
				zrpc.callAutoSet(next ? '1' : '0').then(function() {
					toast(next ? '已开启登录防爆破自动封禁' : '已关闭自动封禁', 'ok');
					self.renderGuard();
				}).catch(function(e) { toast(e.message || '操作失败', 'danger'); });
			});
		}

		var autoSave = document.getElementById('zora-g-auto-save');
		if (autoSave) {
			autoSave.addEventListener('click', function() {
				var en = document.getElementById('zora-g-auto-sw').getAttribute('aria-checked') === 'true' ? '1' : '0';
				var thr = document.getElementById('zora-g-thr').value;
				var win = document.getElementById('zora-g-win').value;
				var ttl = document.getElementById('zora-g-ttl').value;
				var sPw = document.getElementById('zora-g-ssh-pw').checked ? '1' : '0';
				var sUs = document.getElementById('zora-g-ssh-usr').checked ? '1' : '0';
				var wAu = document.getElementById('zora-g-web').checked ? '1' : '0';
				autoSave.disabled = true;
				zrpc.callAutoSet(en, thr, win, ttl, sPw, sUs, wAu).then(function(res) {
					if (res && res.success === false) throw new Error(res.error || '保存失败');
					toast('防爆破配置已保存', 'ok');
					self.renderGuard();
				}).catch(function(e) {
					autoSave.disabled = false;
					toast(e.message || '保存失败', 'danger');
				});
			});
		}

		var scanBtn = document.getElementById('zora-g-scan');
		if (scanBtn) {
			scanBtn.addEventListener('click', function() {
				scanBtn.disabled = true;
				zrpc.callScan().then(function(res) {
					var banned = (res && res.banned) || [];
					toast(banned.length ? ('新封禁 ' + banned.length + ' 个地址: ' + banned.join(', ')) : '日志扫描完成，未发现新的暴力破解源', 'ok');
					self.renderGuard();
				}).catch(function(e) {
					scanBtn.disabled = false;
					toast(e.message || '扫描失败', 'danger');
				});
			});
		}

		var proxyAdd = document.getElementById('zora-g-proxy-add');
		if (proxyAdd) {
			proxyAdd.addEventListener('click', function() {
				var ip = (document.getElementById('zora-g-proxy-ip').value || '').trim();
				if (!ip) return;
				proxyAdd.disabled = true;
				zrpc.callProxyAdd(ip).then(function(res) {
					if (res && res.success === false) throw new Error(res.error || '添加失败');
					toast('已添加信任反向代理 ' + ip, 'ok');
					self.renderGuard();
				}).catch(function(e) {
					proxyAdd.disabled = false;
					toast(e.message || '添加失败', 'danger');
				});
			});
		}

		this.bodyEl.querySelectorAll('[data-del-proxy]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var ip = btn.getAttribute('data-del-proxy');
				zrpc.callProxyDel(ip).then(function() {
					toast('已移除代理 ' + ip, 'ok');
					self.renderGuard();
				}).catch(function(e) { toast(e.message || '移除失败', 'danger'); });
			});
		});

		var ipAdd = document.getElementById('zora-g-ip-add');
		if (ipAdd) {
			ipAdd.addEventListener('click', function() {
				var ip = (document.getElementById('zora-g-ip-val').value || '').trim();
				var note = (document.getElementById('zora-g-ip-note').value || '').trim();
				if (!ip) return;
				ipAdd.disabled = true;
				zrpc.callIpAdd(ip, note).then(function(res) {
					if (res && res.success === false) throw new Error(res.error || '封禁失败');
					toast('已封禁 ' + ip, 'ok');
					self.renderGuard();
				}).catch(function(e) {
					ipAdd.disabled = false;
					toast(e.message || '封禁失败', 'danger');
				});
			});
		}

		var ipFlush = document.getElementById('zora-g-ip-flush');
		if (ipFlush) {
			ipFlush.addEventListener('click', function() {
				if (!confirm('确认清空全部已封禁 IP？')) return;
				ipFlush.disabled = true;
				zrpc.callIpFlush('yes').then(function() {
					toast('已清空 IP 封禁黑名单', 'warn');
					self.renderGuard();
				}).catch(function(e) {
					ipFlush.disabled = false;
					toast(e.message || '清空失败', 'danger');
				});
			});
		}

		var ipFilter = document.getElementById('zora-g-ip-filter');
		var ipListBox = document.getElementById('zora-g-ip-list');
		var ipDesc = document.getElementById('zora-g-ip-desc');
		var bindIpDel = function() {
			if (!ipListBox) return;
			ipListBox.querySelectorAll('[data-del-ip]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var ip = btn.getAttribute('data-del-ip');
					btn.disabled = true;
					zrpc.callIpDel(ip).then(function() {
						toast('已解封 ' + ip, 'ok');
						self.renderGuard();
					}).catch(function(e) {
						btn.disabled = false;
						toast(e.message || '解封失败', 'danger');
					});
				});
			});
		};
		bindIpDel();
		if (ipFilter && ipListBox) {
			ipFilter.addEventListener('input', function() {
				ipListBox.innerHTML = self.renderIpRowsHtml(curIps, ipFilter.value);
				bindIpDel();
			});
		}

		this.bodyEl.querySelectorAll('#zora-g-ip-cats [data-ip-cat]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var cat = btn.getAttribute('data-ip-cat') || '';
				self.guardIpCat = cat;
				var reqSeq = ++self._ipCatSeq;
				self.bodyEl.querySelectorAll('#zora-g-ip-cats [data-ip-cat]').forEach(function(b) {
					b.classList.toggle('is-live', b === btn);
				});
				if (ipListBox) ipListBox.innerHTML = '<div class="zora-muted-note" style="padding:14px;text-align:center;">加载中…</div>';
				safeCall(zrpc.callIpList('500', cat)).then(function(res) {
					if (self.section !== 'guard' || reqSeq !== self._ipCatSeq) return;
					curIps = (res && res.ips) || [];
					var tot = (res && res.count) || curIps.length;
					if (ipDesc) ipDesc.textContent = '共 ' + tot + ' 条内核封禁记录（显示当前分类 ' + curIps.length + ' 条）';
					if (ipListBox) {
						ipListBox.innerHTML = self.renderIpRowsHtml(curIps, ipFilter ? ipFilter.value : '');
						bindIpDel();
					}
				});
			});
		});

		var domSw = document.getElementById('zora-g-dom-sw');
		if (domSw) {
			domSw.addEventListener('click', function() {
				var next = domSw.getAttribute('aria-checked') !== 'true';
				zrpc.callDomainToggle(next ? '1' : '0').then(function() {
					toast(next ? '已开启域名拦截' : '已暂停域名拦截', 'ok');
					self.renderGuard();
				}).catch(function(e) { toast(e.message || '切换失败', 'danger'); });
			});
		}

		var domAdd = document.getElementById('zora-g-dom-add');
		if (domAdd) {
			domAdd.addEventListener('click', function() {
				var d = (document.getElementById('zora-g-dom-val').value || '').trim();
				if (!d) return;
				domAdd.disabled = true;
				zrpc.callDomainAdd(d).then(function() {
					toast('已添加拦截域名 ' + d, 'ok');
					self.renderGuard();
				}).catch(function(e) {
					domAdd.disabled = false;
					toast(e.message || '添加失败', 'danger');
				});
			});
		}

		var domListBox = document.getElementById('zora-g-dom-list');
		var domFilter = document.getElementById('zora-g-dom-filter');
		if (domListBox) {
			domListBox.addEventListener('click', function(ev) {
				var btn = ev.target && ev.target.closest ? ev.target.closest('[data-del-dom]') : null;
				if (!btn) return;
				var d = btn.getAttribute('data-del-dom');
				btn.disabled = true;
				zrpc.callDomainDel(d).then(function() {
					toast('已移除域名 ' + d, 'ok');
					self.renderGuard();
				}).catch(function(e) {
					btn.disabled = false;
					toast(e.message || '删除失败', 'danger');
				});
			});
		}
		if (domFilter && domListBox) {
			domFilter.addEventListener('input', function() {
				self.guardDomQuery = domFilter.value || '';
				domListBox.innerHTML = self.renderDomainChipsHtml(curDomains, self.guardDomQuery);
			});
		}

		var wlPick = document.getElementById('zora-g-wl-pick');
		var wlMac = document.getElementById('zora-g-wl-mac');
		if (wlPick && wlMac) {
			wlPick.addEventListener('change', function() {
				if (wlPick.value) wlMac.value = wlPick.value;
			});
		}
		var wlAdd = document.getElementById('zora-g-wl-add');
		if (wlAdd) {
			wlAdd.addEventListener('click', function() {
				var m = (wlMac && wlMac.value || '').trim();
				if (!m) return;
				wlAdd.disabled = true;
				zrpc.callWlAdd(m).then(function(res) {
					if (res && res.success === false) throw new Error(res.error || '添加失败');
					toast('已加入白名单 ' + m, 'ok');
					self.renderGuard();
				}).catch(function(e) {
					wlAdd.disabled = false;
					toast(e.message || '添加失败', 'danger');
				});
			});
		}

		this.bodyEl.querySelectorAll('[data-del-wl]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var m = btn.getAttribute('data-del-wl');
				zrpc.callWlDel(m).then(function() {
					toast('已移出白名单 ' + m, 'ok');
					self.renderGuard();
				}).catch(function(e) { toast(e.message || '移除失败', 'danger'); });
			});
		});

		this.bodyEl.querySelectorAll('#zora-g-sch-days [data-day]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				btn.classList.toggle('is-live');
			});
		});

		var schAdd = document.getElementById('zora-g-sch-add');
		if (schAdd) {
			schAdd.addEventListener('click', function() {
				var sel = document.getElementById('zora-g-sch-mac');
				var st = document.getElementById('zora-g-sch-start').value;
				var sp = document.getElementById('zora-g-sch-stop').value;
				var days = [];
				self.bodyEl.querySelectorAll('#zora-g-sch-days [data-day].is-live').forEach(function(b) {
					days.push(b.getAttribute('data-day'));
				});
				if (!sel || !sel.value) { toast('请先选择目标设备', 'warn'); return; }
				if (!days.length) { toast('请至少选择一天', 'warn'); return; }
				if (!st || !sp || st === sp) { toast('请设置不同的起止时间', 'warn'); return; }
				var label = sel.options[sel.selectedIndex] ? sel.options[sel.selectedIndex].text : sel.value;
				schAdd.disabled = true;
				zrpc.callSchedAdd(sel.value, days.join(','), st, sp, label).then(function(res) {
					if (res && res.success === false) throw new Error(res.error || '添加失败');
					toast('已添加定时断网规则', 'ok');
					self.renderGuard();
				}).catch(function(e) {
					schAdd.disabled = false;
					toast(e.message || '添加失败', 'danger');
				});
			});
		}

		this.bodyEl.querySelectorAll('[data-tog-sch]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var id = btn.getAttribute('data-tog-sch');
				var en = btn.getAttribute('data-sch-en');
				zrpc.callSchedToggle(id, en).then(function() {
					toast(en === '1' ? '已启用定时规则' : '已暂停定时规则', 'ok');
					self.renderGuard();
				}).catch(function(e) { toast(e.message || '操作失败', 'danger'); });
			});
		});

		this.bodyEl.querySelectorAll('[data-del-sch]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var id = btn.getAttribute('data-del-sch');
				zrpc.callSchedDel(id).then(function() {
					toast('已删除定时规则', 'ok');
					self.renderGuard();
				}).catch(function(e) { toast(e.message || '删除失败', 'danger'); });
			});
		});

		var unblockAllBtn = document.getElementById('zora-g-unblock-all');
		if (unblockAllBtn) {
			unblockAllBtn.addEventListener('click', function() {
				if (!confirm('确认解封全部已封禁的 LAN 终端？')) return;
				unblockAllBtn.disabled = true;
				zrpc.callUnblockAll('yes').then(function() {
					toast('已解封全部 LAN 终端', 'ok');
					self.renderGuard();
				}).catch(function(e) {
					unblockAllBtn.disabled = false;
					toast(e.message || '全部解封失败', 'danger');
				});
			});
		}

		this.bodyEl.querySelectorAll('[data-unblock-mac]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var mac = btn.getAttribute('data-unblock-mac');
				btn.disabled = true;
				zrpc.callUnblock(mac).then(function() {
					toast('已解封终端 ' + mac, 'ok');
					self.renderGuard();
				}).catch(function(e) {
					btn.disabled = false;
					toast(e.message || '解封失败', 'danger');
				});
			});
		});

		this.bodyEl.querySelectorAll('[data-known-add]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var mac = btn.getAttribute('data-known-add');
				btn.disabled = true;
				zrpc.callKnownAdd(mac).then(function() {
					toast('已准入并信任设备 ' + mac, 'ok');
					self.renderGuard();
				}).catch(function(e) {
					btn.disabled = false;
					toast(e.message || '准入失败', 'danger');
				});
			});
		});
	},

	/* ======================================================================
	   SECTION 3: BLACKLIST FEEDS (CUSTOM TACTILE FROSTED UPLOAD!)
	   ====================================================================== */
	renderFeeds: function() {
		var self = this;
		this.bodyEl.innerHTML = '<div class="bento-card" style="padding:28px;display:grid;place-items:center;"><div class="spinning">正在加载黑名单订阅列表…</div></div>';
		safeCall(zrpc.callFeedList()).then(function(res) {
			if (self.section !== 'feeds') return;
			self.feedsList = (res && res.feeds) || [];
			self.paintFeeds();
		});
	},

	paintFeeds: function() {
		var self = this;
		var feeds = this.feedsList || [];

		this.bodyEl.innerHTML =
			'<div class="zora-settings-stack">' +
				'<article class="bento-card zora-set-card">' +
					'<div class="card-head"><div><h2 class="card-title">添加远程订阅或本地名单文件</h2><p class="zora-card-desc">支持 IP/CIDR 列表、Dnsmasq 域名列表或应用特征库；本地上传通过 /cgi-bin/zora-upload 持久化保存</p></div></div>' +
					'<div class="zora-feed-form-grid">' +
						'<label class="zora-field"><span>订阅名称</span><input type="text" class="zora-input" id="zora-fd-name" placeholder="例如：Spamhaus DROP"></label>' +
						'<label class="zora-field"><span>规则类型</span><select class="zora-select" id="zora-fd-kind"><option value="ip">IP 列表 (nftables 拦截)</option><option value="domain">域名列表 (Dnsmasq 拦截)</option><option value="app">应用特征列表</option><option value="geosite">Geosite 域名包 (geosite.dat)</option></select></label>' +
						'<label class="zora-field zora-feed-url-col"><span>订阅 URL</span><input type="text" class="zora-input mono" id="zora-fd-url" placeholder="https://... 或 file:///etc/zora/uploads/..."></label>' +
						'<div class="zora-field zora-feed-act-col"><span>&nbsp;</span><button type="button" class="btn-tactile is-primary" id="zora-fd-add">+ 添加订阅</button></div>' +
					'</div>' +
					'<div class="zora-upload-bar">' +
						'<label class="btn-tactile zora-file-label">' +
							'<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>' +
							'<span>选择本地规则文件…</span>' +
							'<input type="file" id="zora-fd-file" hidden>' +
						'</label>' +
						'<span class="zora-file-chip mono" id="zora-fd-file-chip">未选择文件 (.txt / .list / .cidr)</span>' +
						'<button type="button" class="btn-tactile" id="zora-fd-upload" disabled>上传并导入订阅</button>' +
					'</div>' +
				'</article>' +
				'<article class="bento-card zora-set-card">' +
					'<div class="card-head"><div><h2 class="card-title">已配置的订阅源 (' + feeds.length + ')</h2><p class="zora-card-desc">定时刷新仅增量更新集合，绝不重载防火墙</p></div></div>' +
					'<div class="zora-list-stack">' +
						(feeds.length ? feeds.map(function(f) {
							var kindLbl = f.kind === 'domain' ? '域名列表' : (f.kind === 'app' ? '应用特征' : (f.kind === 'geosite' ? 'Geosite 库' : 'IP 列表'));
							var curIv = Number(f.interval) || 0;
							return '<div class="zora-feed-row">' +
								'<div class="zora-feed-meta">' +
									'<div class="zora-feed-title-line">' +
										'<strong>' + esc(f.name || ('Feed #' + f.id)) + '</strong>' +
										'<span class="badge-pill is-accent">' + kindLbl + '</span>' +
										'<span class="badge-pill tabular">' + (f.imported || 0) + ' 条目</span>' +
										(f.last_error ? '<span class="badge-pill is-danger" title="' + esc(f.last_error) + '">拉取失败</span>' : '') +
										(f.truncated ? '<span class="badge-pill is-warn">已截断 ' + (f.imported || 0) + '/' + (f.total || 0) + '</span>' : '') +
									'</div>' +
									'<div class="zora-feed-sub mono">' + esc(f.url || '') + ' · 上次刷新: ' + (f.last ? fmtTime(f.last) : '从未') + '</div>' +
								'</div>' +
								'<div class="zora-feed-controls">' +
									'<select class="zora-select" data-feed-iv="' + esc(f.id) + '">' +
										FEED_INTERVALS.map(function(o) {
											return '<option value="' + o.v + '" ' + (curIv === o.v ? 'selected' : '') + '>' + o.l + '</option>';
										}).join('') +
									'</select>' +
									'<button type="button" class="btn-tactile" data-feed-refresh="' + esc(f.id) + '">立即刷新</button>' +
									'<button type="button" class="btn-ghost is-danger-txt" data-feed-del="' + esc(f.id) + '">删除</button>' +
								'</div>' +
							'</div>';
						}).join('') : '<div class="zora-muted-note" style="padding:18px;text-align:center;">暂无黑名单订阅源</div>') +
					'</div>' +
				'</article>' +
			'</div>';

		var fileInp = document.getElementById('zora-fd-file');
		var fileChip = document.getElementById('zora-fd-file-chip');
		var uploadBtn = document.getElementById('zora-fd-upload');
		if (fileInp && fileChip && uploadBtn) {
			fileInp.addEventListener('change', function() {
				var f = fileInp.files && fileInp.files[0];
				if (f) {
					fileChip.textContent = f.name + ' (' + fmtBytes(f.size) + ')';
					fileChip.classList.add('has-file');
					uploadBtn.disabled = false;
				} else {
					fileChip.textContent = '未选择文件 (.txt / .list / .cidr)';
					fileChip.classList.remove('has-file');
					uploadBtn.disabled = true;
				}
			});
			uploadBtn.addEventListener('click', function() {
				var f = fileInp.files && fileInp.files[0];
				if (!f) return;
				var kind = document.getElementById('zora-fd-kind').value || 'ip';
				var name = (document.getElementById('zora-fd-name').value || '').trim() || f.name;
				var ext = (f.name.match(/\.[A-Za-z0-9]{1,8}$/) || ['.txt'])[0];
				var stem = f.name.replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9_-]/g, '_').replace(/^_+/, '').slice(0, 44) || ('feed_' + Date.now());
				var safeName = stem + ext;
				uploadBtn.disabled = true;
				uploadBtn.textContent = '上传中…';
				var sid = (window.L && L.env && L.env.sessionid) ? L.env.sessionid : '';
				var uploadUrl = '/cgi-bin/zora-upload?name=' + encodeURIComponent(safeName) + (sid ? ('&token=' + encodeURIComponent(sid)) : '');
				fetch(uploadUrl, {
					method: 'POST',
					body: f,
					headers: sid ? { 'X-Zora-Token': sid } : {},
					credentials: 'same-origin'
				}).then(function(r) {
					if (!r.ok) throw new Error('文件上传失败 (HTTP ' + r.status + ')');
					return r.json();
				}).then(function(res) {
					if (!res || !res.path) throw new Error((res && res.error) || '文件上传失败');
					return zrpc.callFeedAdd(name, 'file://' + res.path, '', kind, '');
				}).then(function(res) {
					uploadBtn.textContent = '导入中…';
					return zrpc.callFeedRefresh(res.id);
				}).then(function(refRes) {
					fileInp.value = '';
					toast('本地文件已上传并导入 ' + (refRes.added || 0) + ' 条规则', 'ok');
					self.renderFeeds();
				}).catch(function(e) {
					fileInp.value = '';
					fileChip.textContent = '未选择文件 (.txt / .list / .cidr)';
					fileChip.classList.remove('has-file');
					uploadBtn.disabled = true;
					uploadBtn.textContent = '上传并导入订阅';
					toast(e.message || '上传失败', 'danger');
				});
			});
		}

		var addBtn = document.getElementById('zora-fd-add');
		if (addBtn) {
			addBtn.addEventListener('click', function() {
				var name = (document.getElementById('zora-fd-name').value || '').trim();
				var url = (document.getElementById('zora-fd-url').value || '').trim();
				var kind = document.getElementById('zora-fd-kind').value || 'ip';
				if (!url) { toast('请输入订阅 URL', 'warn'); return; }
				addBtn.disabled = true;
				zrpc.callFeedAdd(name, url, '', kind, '').then(function(res) {
					if (res && res.success === false) throw new Error(res.error || '添加失败');
					toast('已添加订阅源', 'ok');
					self.renderFeeds();
				}).catch(function(e) {
					addBtn.disabled = false;
					toast(e.message || '添加失败', 'danger');
				});
			});
		}

		this.bodyEl.querySelectorAll('[data-feed-iv]').forEach(function(sel) {
			sel.addEventListener('change', function() {
				var id = sel.getAttribute('data-feed-iv');
				zrpc.callFeedSet(id, sel.value).then(function() {
					toast('已更新订阅刷新周期', 'ok');
				}).catch(function(e) { toast(e.message || '更新失败', 'danger'); });
			});
		});

		this.bodyEl.querySelectorAll('[data-feed-refresh]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var id = btn.getAttribute('data-feed-refresh');
				btn.disabled = true;
				btn.textContent = '拉取中…';
				zrpc.callFeedRefresh(id).then(function(res) {
					if (res && res.success === false) throw new Error(res.error || '刷新失败');
					toast('同步完成: 新增 ' + (res.added || 0) + '，移除 ' + (res.removed || 0), 'ok');
					self.renderFeeds();
				}).catch(function(e) {
					btn.disabled = false;
					btn.textContent = '立即刷新';
					toast(e.message || '刷新失败', 'danger');
				});
			});
		});

		this.bodyEl.querySelectorAll('[data-feed-del]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var id = btn.getAttribute('data-feed-del');
				btn.disabled = true;
				zrpc.callFeedDel(id).then(function() {
					toast('已删除订阅并清理对应条目', 'ok');
					self.renderFeeds();
				}).catch(function(e) {
					btn.disabled = false;
					toast(e.message || '删除失败', 'danger');
				});
			});
		});
	},

	/* ======================================================================
	   SECTION 4: QOS & DSCP TAGGING
	   ====================================================================== */
	renderQos: function() {
		var self = this;
		this.bodyEl.innerHTML = '<div class="bento-card" style="padding:28px;display:grid;place-items:center;"><div class="spinning">正在加载 QoSmate 与 DSCP 策略…</div></div>';
		Promise.all([
			safeCall(zrpc.callGameQosGet()),
			safeCall(zrpc.callQosList()),
			safeCall(zrpc.callAppList()),
			safeCall(zrpc.callList('0'))
		]).then(function(res) {
			if (self.section !== 'qos') return;
			self.qosData = {
				game: res[0] || {},
				rules: (res[1] && res[1].rules) || [],
				apps: (res[2] && res[2].apps) || [],
				devices: (res[3] && res[3].devices) || []
			};
			self.paintQos();
		});
	},

	paintQos: function() {
		var self = this;
		var q = this.qosData || {};
		var g = q.game || {};
		var rules = q.rules || [];
		var apps = q.apps || [];
		this.qosApps = apps;
		var devs = q.devices || [];

		var gDevsStr = (g.devices || []).map(function(d) { return d.ip; }).filter(Boolean).join(', ');
		var gPortsStr = (g.extra_ports || []).join(', ');
		var gHits = g.hits || {};
		var hitTotal = 0;
		Object.keys(gHits).forEach(function(k) { hitTotal += Number(gHits[k] || 0); });

		var devOpts = devs.filter(function(d) { return !!d.ip; }).map(function(d) {
			return '<option value="' + esc(d.ip) + '">' + esc((d.host || d.mac) + ' · ' + d.ip) + '</option>';
		}).join('');
		var buildAppOpts = function(list) {
			return (list || []).map(function(a) {
				var disp = zrpc.stripEmoji(a.name) || a.name;
				return '<option value="' + esc(a.name) + '">' + esc(disp) + '</option>';
			}).join('');
		};
		var appOpts = buildAppOpts(apps);

		this.bodyEl.innerHTML =
			'<div class="zora-settings-grid">' +
				'<article class="bento-card zora-set-card" style="grid-column:1 / -1;">' +
					'<div class="card-head" style="margin-bottom:0;">' +
						'<div style="min-width:0;flex:1;">' +
							'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
								'<h2 class="card-title">应用识别精细特征库</h2>' +
								'<span class="badge-pill is-accent tabular" id="zora-app-seed-count">已加载 ' + apps.length + ' 个应用</span>' +
							'</div>' +
							'<p class="zora-card-desc">内置小红书、微信、抖音、哔哩哔哩、淘宝、支付宝、拼多多、美团、飞书、企业微信、钉钉、网易云音乐、DeepSeek、豆包等 98 项国内外高频应用精细域名与 IP 学习特征</p>' +
						'</div>' +
						'<button type="button" class="btn-tactile is-primary" id="zora-app-seed-btn">同步内置特征库</button>' +
					'</div>' +
				'</article>' +

				'<article class="bento-card zora-set-card">' +
					'<div class="card-head">' +
						'<div><h2 class="card-title">游戏 UDP 自动高优 (Game QoS)</h2><p class="zora-card-desc">直连 UDP 游戏包在 zora_tag (-160) 自动打标 EF/CS5 进入 QoSmate 1:11</p></div>' +
						'<button type="button" class="zora-switch" id="zora-q-game-sw" role="switch" aria-checked="' + String(!!g.enabled) + '"></button>' +
					'</div>' +
					'<div class="zora-set-stack">' +
						'<label class="zora-field"><span>优先设备 IP（逗号分隔；仅对所列设备的直连 UDP 生效）</span><input type="text" class="zora-input mono" id="zora-q-game-devs" value="' + esc(gDevsStr) + '" placeholder="192.168.1.20, 192.168.1.35"></label>' +
						'<div class="zora-inline-form">' +
							'<select class="zora-select" id="zora-q-game-pick"><option value="">快速追加局域网设备 IP…</option>' + devOpts + '</select>' +
						'</div>' +
						'<div class="zora-form-grid-2">' +
							'<label class="zora-field"><span>额外 UDP 游戏端口 (逗号分隔)</span><input type="text" class="zora-input mono" id="zora-q-game-ports" value="' + esc(gPortsStr) + '" placeholder="例如: 3074, 27015-27030"></label>' +
							'<label class="zora-field"><span>动态刷新周期 (3–300 秒)</span><input type="number" class="zora-input" id="zora-q-game-iv" min="3" max="300" value="' + esc(g.interval || 10) + '"></label>' +
						'</div>' +
						'<div class="switch-row">' +
							'<div class="switch-info"><span class="switch-title">当前游戏链命中计数</span><span class="switch-desc">来自 nft chain inet zora_tag post</span></div>' +
							'<span class="badge-pill is-ok tabular">' + hitTotal + ' packets</span>' +
						'</div>' +
						'<div class="zora-btn-row">' +
							'<button type="button" class="btn-tactile is-primary" id="zora-q-game-save">保存游戏加速配置</button>' +
						'</div>' +
					'</div>' +
				'</article>' +

				'<article class="bento-card zora-set-card">' +
					'<div class="card-head"><div><h2 class="card-title">分应用 / 分设备 DSCP 队列规则</h2><p class="zora-card-desc">注意：DSCP 仅对直连流量有效；Honk TPROXY 代理流量会以新 skb 重建</p></div></div>' +
					'<div class="zora-set-stack">' +
						'<div class="zora-form-grid-2">' +
							'<label class="zora-field"><span>目标设备</span><select class="zora-select" id="zora-q-dev"><option value="">全部设备</option>' + devOpts + '</select></label>' +
							'<label class="zora-field"><span>识别应用</span><select class="zora-select" id="zora-q-app"><option value="">全部应用</option>' + appOpts + '</select></label>' +
						'</div>' +
						'<div class="zora-inline-form">' +
							'<select class="zora-select" id="zora-q-dscp">' +
								DSCP_OPTIONS.map(function(o) { return '<option value="' + o.v + '">' + o.l + '</option>'; }).join('') +
							'</select>' +
							'<button type="button" class="btn-tactile is-primary" id="zora-q-add">+ 添加 DSCP 规则</button>' +
						'</div>' +
						'<div class="zora-list-stack">' +
							(rules.length ? rules.map(function(r) {
								var appDisp = r.app ? (zrpc.stripEmoji(r.app) || r.app) : '全部应用';
								return '<div class="zora-compact-row">' +
									'<div class="zora-compact-main">' +
										'<span class="mono" style="font-weight:600;">' + esc(r.ip || '全部设备') + '</span>' +
										'<span>·</span>' +
										'<strong>' + esc(appDisp) + '</strong>' +
										'<span class="badge-pill is-accent mono">' + esc((r.action === 'block' ? 'BLOCK' : (r.dscp || 'cs0')).toUpperCase()) + '</span>' +
										'<span class="zora-muted-note tabular">' + (r.ips || 0) + ' IPs</span>' +
									'</div>' +
									'<button type="button" class="btn-ghost is-danger-txt" data-del-qos="' + esc(r.id) + '">删除</button>' +
								'</div>';
							}).join('') : '<div class="zora-muted-note" style="padding:14px;text-align:center;">暂无分应用 DSCP 规则</div>') +
						'</div>' +
					'</div>' +
				'</article>' +
			'</div>';

		var seedBtn = document.getElementById('zora-app-seed-btn');
		if (seedBtn) {
			seedBtn.addEventListener('click', function() {
				seedBtn.disabled = true;
				seedBtn.textContent = '同步中…';
				var seedRes = {};
				zrpc.callAppSeed().then(function(r) {
					seedRes = r || {};
					return safeCall(zrpc.callAppList());
				}).then(function(appRes) {
					var newApps = (appRes && Array.isArray(appRes.apps)) ? appRes.apps : (self.qosApps || []);
					if (self.qosData) self.qosData.apps = newApps;
					self.qosApps = newApps;
					var cntEl = document.getElementById('zora-app-seed-count');
					var totalApps = seedRes.total || newApps.length || 0;
					if (cntEl) cntEl.textContent = '已加载 ' + totalApps + ' 个应用';
					var selEl = document.getElementById('zora-q-app');
					if (selEl) {
						var prev = selEl.value;
						selEl.innerHTML = '<option value="">全部应用</option>' + buildAppOpts(newApps);
						if (prev) selEl.value = prev;
					}
					toast('已同步 ' + (seedRes.seeded || 98) + ' 项精细应用特征（共 ' + totalApps + ' 个应用）', 'ok');
				}).catch(function(e) {
					toast(e.message || '同步内置特征库失败', 'danger');
				}).finally(function() {
					seedBtn.disabled = false;
					seedBtn.textContent = '同步内置特征库';
				});
			});
		}

		var gSw = document.getElementById('zora-q-game-sw');
		if (gSw) {
			gSw.addEventListener('click', function() {
				var next = gSw.getAttribute('aria-checked') !== 'true';
				gSw.setAttribute('aria-checked', String(next));
			});
		}

		var gPick = document.getElementById('zora-q-game-pick');
		var gDevs = document.getElementById('zora-q-game-devs');
		if (gPick && gDevs) {
			gPick.addEventListener('change', function() {
				var ip = gPick.value;
				if (!ip) return;
				var cur = gDevs.value.split(/[\s,]+/).filter(Boolean);
				if (cur.indexOf(ip) === -1) cur.push(ip);
				gDevs.value = cur.join(', ');
				gPick.value = '';
			});
		}

		var gSave = document.getElementById('zora-q-game-save');
		if (gSave) {
			gSave.addEventListener('click', function() {
				var en = gSw.getAttribute('aria-checked') === 'true' ? '1' : '0';
				var devsStr = document.getElementById('zora-q-game-devs').value.trim();
				var portsStr = document.getElementById('zora-q-game-ports').value.trim();
				var iv = document.getElementById('zora-q-game-iv').value.trim();

				var rawIps = devsStr ? devsStr.split(/[\s,]+/).filter(Boolean) : [];
				for (var i = 0; i < rawIps.length; i++) {
					var ip = rawIps[i];
					if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(ip)) {
						toast('无效的设备 IPv4 地址: ' + ip, 'danger');
						return;
					}
					var octets = ip.split('.');
					for (var j = 0; j < 4; j++) {
						var o = Number(octets[j]);
						if (o < 0 || o > 255) {
							toast('IPv4 地址段越界 (0–255): ' + ip, 'danger');
							return;
						}
					}
				}
				var devsArr = rawIps.map(function(ip) { return { ip: ip }; });

				var rawPorts = portsStr ? portsStr.split(/[\s,]+/).filter(Boolean) : [];
				for (var k = 0; k < rawPorts.length; k++) {
					var pr = rawPorts[k];
					var pm = pr.match(/^(\d{1,5})(?:-(\d{1,5}))?$/);
					if (!pm) {
						toast('无效的 UDP 端口或范围: ' + pr, 'danger');
						return;
					}
					var p1 = Number(pm[1]);
					var p2 = pm[2] !== undefined ? Number(pm[2]) : p1;
					if (p1 < 1 || p1 > 65535 || p2 < 1 || p2 > 65535 || p1 > p2) {
						toast('UDP 端口范围无效 (1–65535): ' + pr, 'danger');
						return;
					}
				}

				gSave.disabled = true;
				zrpc.callGameQosSet(en, devsArr, rawPorts.join(','), iv).then(function() {
					toast('已保存并重新渲染 QoS 标签链', 'ok');
					self.renderQos();
				}).catch(function(e) {
					gSave.disabled = false;
					toast(e.message || '保存失败', 'danger');
				});
			});
		}

		var qAdd = document.getElementById('zora-q-add');
		if (qAdd) {
			qAdd.addEventListener('click', function() {
				var ip = document.getElementById('zora-q-dev').value;
				var app = document.getElementById('zora-q-app').value;
				var dscp = document.getElementById('zora-q-dscp').value;
				if (!ip && !app) { toast('请至少选择一个设备或一个应用', 'warn'); return; }
				qAdd.disabled = true;
				zrpc.callQosAdd(ip, app, dscp).then(function(res) {
					if (res && res.success === false) throw new Error(res.error || '添加失败');
					toast('已添加 DSCP 规则', 'ok');
					self.renderQos();
				}).catch(function(e) {
					qAdd.disabled = false;
					toast(e.message || '添加失败', 'danger');
				});
			});
		}

		this.bodyEl.querySelectorAll('[data-del-qos]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var id = btn.getAttribute('data-del-qos');
				btn.disabled = true;
				zrpc.callQosDel(id).then(function() {
					toast('已移除 DSCP 规则并同步内核', 'ok');
					self.renderQos();
				}).catch(function(e) {
					btn.disabled = false;
					toast(e.message || '删除失败', 'danger');
				});
			});
		});
	},

	/* ======================================================================
	   SECTION 5: WIREGUARD (WG-HOME SING-BOX ENDPOINT)
	   ====================================================================== */
	renderWg: function() {
		var self = this;
		this.bodyEl.innerHTML = '<div class="bento-card" style="padding:28px;display:grid;place-items:center;"><div class="spinning">正在读取 wg-home 节点状态…</div></div>';
		safeCall(zrpc.callWgGet()).then(function(res) {
			if (self.section !== 'wg') return;
			self.wgData = res || {};
			self.paintWg();
		});
	},

	paintWg: function() {
		var self = this;
		var d = this.wgData || {};
		if (d.success === false) {
			this.bodyEl.innerHTML = '<div class="bento-card"><div class="alert-message warning"><h4>WireGuard 端点未就绪</h4><p>' + esc(d.error || '无法读取 wg-home 配置') + '</p></div></div>';
			return;
		}
		var running = !!d.service_running;
		var listening = !!d.listening;
		var peers = d.peers || [];
		var addr0 = (d.addresses || [])[0] || '';
		var epHost = d.endpoint_host || window.location.hostname || '192.168.1.5';
		var endpoint = epHost + (d.listen_port ? ':' + d.listen_port : '');

		this.bodyEl.innerHTML =
			'<div class="zora-settings-grid">' +
				'<article class="bento-card zora-set-card">' +
					'<div class="card-head">' +
						'<div><h2 class="card-title">wg-home 服务端状态与参数</h2><p class="zora-card-desc mono">' + esc(endpoint) + ' · ' + esc(d.version || 'sing-box') + '</p></div>' +
						'<span class="badge-pill ' + (listening ? 'is-ok' : (running ? 'is-warn' : 'is-danger')) + '">' + (!running ? '已停止' : (listening ? 'UDP 监听中' : '未监听')) + '</span>' +
					'</div>' +
					'<div class="zora-set-stack">' +
						'<div class="zora-btn-row">' +
							'<button type="button" class="btn-tactile is-primary" data-wg-svc="start" ' + (running ? 'disabled' : '') + '>启动服务</button>' +
							'<button type="button" class="btn-tactile" data-wg-svc="restart">重启服务</button>' +
							'<button type="button" class="btn-ghost is-danger-txt" data-wg-svc="stop" ' + (!running ? 'disabled' : '') + '>停止</button>' +
							'<label class="zora-check-pill" style="margin-left:auto;"><input type="checkbox" id="zora-wg-boot" ' + (d.enabled ? 'checked' : '') + '><span>开机自启</span></label>' +
						'</div>' +
						'<div class="zora-form-grid-3">' +
							'<label class="zora-field"><span>监听端口</span><input type="number" class="zora-input mono" id="zora-wg-port" value="' + esc(d.listen_port || '') + '"></label>' +
							'<label class="zora-field"><span>隧道网段 (CIDR)</span><input type="text" class="zora-input mono" id="zora-wg-addr" value="' + esc(addr0) + '"></label>' +
							'<label class="zora-field"><span>MTU</span><input type="number" class="zora-input mono" id="zora-wg-mtu" value="' + esc(d.mtu != null ? d.mtu : '') + '" placeholder="默认"></label>' +
						'</div>' +
						'<div class="switch-row">' +
							'<div class="switch-info"><span class="switch-title">服务端公钥</span><span class="switch-desc mono" style="word-break:break-all;">' + esc(d.server_public_key || '-') + '</span></div>' +
							'<button type="button" class="btn-tactile" id="zora-wg-save-cfg">保存端口/网段</button>' +
						'</div>' +
					'</div>' +
				'</article>' +

				'<article class="bento-card zora-set-card">' +
					'<div class="card-head"><div><h2 class="card-title">客户端节点管理 (' + peers.length + ')</h2><p class="zora-card-desc">新建节点自动分配隧道 IP 并生成完整配置文件与二维码</p></div></div>' +
					'<div class="zora-set-stack">' +
						'<div class="zora-inline-form">' +
							'<input type="text" class="zora-input" id="zora-wg-new-name" placeholder="新设备名称 (如 iPhone-16, MacBook)">' +
							'<button type="button" class="btn-tactile is-primary" id="zora-wg-add">+ 新建客户端节点</button>' +
						'</div>' +
						'<div class="zora-list-stack">' +
							(peers.length ? peers.map(function(p) {
								var pk = p.public_key || '';
								var shortPk = pk.length > 20 ? (pk.slice(0, 10) + '…' + pk.slice(-6)) : pk;
								var hasKey = !!(pk && self.cache.wgConfigs[pk]);
								return '<div class="zora-wg-peer-card">' +
									'<div class="zora-wg-peer-top">' +
										'<div>' +
											'<strong>' + esc(zrpc.stripEmoji(p.name) || '未命名节点') + '</strong>' +
											'<span class="badge-pill is-accent mono" style="margin-left:6px;">' + esc(p.tunnel_ip || '-') + '</span>' +
										'</div>' +
										'<div class="zora-btn-row">' +
											'<button type="button" class="btn-tactile" data-wg-qr="' + esc(pk) + '">' + (hasKey ? 'QR / 配置' : '配置') + '</button>' +
											'<button type="button" class="btn-ghost" data-wg-rename="' + esc(pk) + '">改名</button>' +
											'<button type="button" class="btn-ghost" data-wg-ips="' + esc(pk) + '">路由段</button>' +
											'<button type="button" class="btn-ghost is-danger-txt" data-wg-del="' + esc(pk) + '">删除</button>' +
										'</div>' +
									'</div>' +
									'<div class="zora-muted-note mono">公钥: ' + esc(shortPk) + ' · AllowedIPs: ' + esc((p.allowed_ips || []).join(', ')) + '</div>' +
									'<div class="zora-wg-inline-edit" data-wg-edit-box="' + esc(pk) + '" hidden></div>' +
								'</div>';
							}).join('') : '<div class="zora-muted-note" style="padding:16px;text-align:center;">暂无客户端 Peer</div>') +
						'</div>' +
					'</div>' +
				'</article>' +
			'</div>';

		this.bodyEl.querySelectorAll('[data-wg-svc]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var act = btn.getAttribute('data-wg-svc');
				if (act === 'stop' && !confirm('确认停止 wg-home 服务？所有远程隧道将断开。')) return;
				btn.disabled = true;
				toast('正在执行 wg-home ' + act + '...');
				zrpc.callWgService(act).then(function(res) {
					if (res && res.success === false) throw new Error(res.error || '操作失败');
					toast('wg-home ' + act + ' 完成', 'ok');
					self.renderWg();
				}).catch(function(e) {
					toast(e.message || '操作失败', 'danger');
					self.renderWg();
				});
			});
		});

		var bootChk = document.getElementById('zora-wg-boot');
		if (bootChk) {
			bootChk.addEventListener('change', function() {
				var act = bootChk.checked ? 'enable' : 'disable';
				bootChk.disabled = true;
				zrpc.callWgService(act).then(function(res) {
					if (res && res.success === false) throw new Error(res.error || '设置失败');
					toast(bootChk.checked ? '已开启 wg-home 开机自启' : '已关闭开机自启', 'ok');
					self.renderWg();
				}).catch(function(e) {
					toast(e.message || '操作失败', 'danger');
					self.renderWg();
				});
			});
		}

		var saveCfg = document.getElementById('zora-wg-save-cfg');
		if (saveCfg) {
			saveCfg.addEventListener('click', function() {
				var pVal = document.getElementById('zora-wg-port').value.trim();
				var aVal = document.getElementById('zora-wg-addr').value.trim();
				var mVal = document.getElementById('zora-wg-mtu').value.trim();
				var argP = (pVal !== '' && Number(pVal) !== d.listen_port) ? Number(pVal) : undefined;
				var argA = (aVal !== '' && aVal !== addr0) ? aVal : undefined;
				var argM = (mVal === '' && d.mtu != null) ? '' : ((mVal !== '' && Number(mVal) !== d.mtu) ? Number(mVal) : undefined);
				if (argP === undefined && argA === undefined && argM === undefined) {
					toast('配置未发生变化');
					return;
				}
				saveCfg.disabled = true;
				zrpc.callWgSet(argP, argA, argM).then(function(res) {
					if (res && res.success === false) throw new Error(res.error || '保存失败');
					toast('WireGuard 服务端配置已更新', 'ok');
					self.renderWg();
				}).catch(function(e) {
					saveCfg.disabled = false;
					toast(e.message || '保存失败', 'danger');
				});
			});
		}

		var addBtn = document.getElementById('zora-wg-add');
		if (addBtn) {
			addBtn.addEventListener('click', function() {
				var name = (document.getElementById('zora-wg-new-name').value || '').trim();
				addBtn.disabled = true;
				zrpc.callWgAdd(name).then(function(res) {
					if (!res || res.success === false) throw new Error((res && res.error) || '创建失败');
					if (res.public_key && res.config)
						self.cache.wgConfigs[res.public_key] = res.config;
					toast('已创建 WireGuard 节点 ' + (zrpc.stripEmoji(res.name) || ''), 'ok');
					self.showWgModal(zrpc.stripEmoji(res.name) || '新客户端节点', res.config || '', {
						public_key: res.public_key,
						tunnel_ip: (res.address || '').replace(/\/\d+$/, '')
					});
					self.renderWg();
				}).catch(function(e) {
					addBtn.disabled = false;
					toast(e.message || '创建失败', 'danger');
				});
			});
		}

		var findEditBox = function(pk) {
			var boxes = self.bodyEl.querySelectorAll('[data-wg-edit-box]');
			for (var i = 0; i < boxes.length; i++) {
				if (boxes[i].getAttribute('data-wg-edit-box') === pk) return boxes[i];
			}
			return null;
		};

		this.bodyEl.querySelectorAll('[data-wg-qr]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var pk = btn.getAttribute('data-wg-qr');
				var peer = peers.find(function(x) { return x.public_key === pk; }) || {};
				var cached = self.cache.wgConfigs[pk] || '';
				var tmpl = cached || zrpc.buildWgTemplate(d, peer, endpoint);
				self.showWgModal(zrpc.stripEmoji(peer.name) || peer.tunnel_ip || 'WireGuard 节点', tmpl, peer, !cached);
			});
		});

		this.bodyEl.querySelectorAll('[data-wg-rename]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var pk = btn.getAttribute('data-wg-rename');
				var peer = peers.find(function(x) { return x.public_key === pk; }) || {};
				var box = findEditBox(pk);
				if (!box) return;
				box.hidden = false;
				box.innerHTML =
					'<div class="zora-inline-form" style="margin-top:8px;">' +
						'<input type="text" class="zora-input" value="' + esc(peer.name || '') + '" placeholder="节点名称">' +
						'<button type="button" class="btn-tactile is-primary">保存名称</button>' +
						'<button type="button" class="btn-ghost">取消</button>' +
					'</div>';
				var inp = box.querySelector('input');
				box.querySelector('.btn-tactile').addEventListener('click', function() {
					zrpc.callWgRename(pk, inp.value.trim()).then(function() {
						toast('节点已重命名', 'ok');
						self.renderWg();
					}).catch(function(e) { toast(e.message || '操作失败', 'danger'); });
				});
				box.querySelector('.btn-ghost').addEventListener('click', function() { box.hidden = true; });
			});
		});

		this.bodyEl.querySelectorAll('[data-wg-ips]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var pk = btn.getAttribute('data-wg-ips');
				var peer = peers.find(function(x) { return x.public_key === pk; }) || {};
				var box = findEditBox(pk);
				if (!box) return;
				box.hidden = false;
				box.innerHTML =
					'<div class="zora-inline-form" style="margin-top:8px;">' +
						'<input type="text" class="zora-input mono" value="' + esc((peer.allowed_ips || []).join(', ')) + '" placeholder="例如 10.66.66.2/32">' +
						'<button type="button" class="btn-tactile is-primary">更新 AllowedIPs</button>' +
						'<button type="button" class="btn-ghost">取消</button>' +
					'</div>';
				var inp = box.querySelector('input');
				box.querySelector('.btn-tactile').addEventListener('click', function() {
					zrpc.callWgPeerIps(pk, inp.value.trim()).then(function() {
						toast('已更新 Peer AllowedIPs', 'ok');
						self.renderWg();
					}).catch(function(e) { toast(e.message || '更新失败', 'danger'); });
				});
				box.querySelector('.btn-ghost').addEventListener('click', function() { box.hidden = true; });
			});
		});

		this.bodyEl.querySelectorAll('[data-wg-del]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var pk = btn.getAttribute('data-wg-del');
				var peer = peers.find(function(x) { return x.public_key === pk; }) || {};
				if (!confirm('确认删除 WireGuard 节点 ' + (peer.name || peer.tunnel_ip || '') + '？')) return;
				btn.disabled = true;
				zrpc.callWgDel(pk).then(function() {
					if (pk && self.cache && self.cache.wgConfigs)
						delete self.cache.wgConfigs[pk];
					toast('已删除 WireGuard 节点', 'ok');
					self.renderWg();
				}).catch(function(e) {
					btn.disabled = false;
					toast(e.message || '删除失败', 'danger');
				});
			});
		});
	},

	showWgModal: function(title, confText, peer, isTemplate) {
		if (window.ZoraShell && window.ZoraShell.closeOverlays)
			window.ZoraShell.closeOverlays();

		var host = document.getElementById('zora-overlays-root') || document.body;
		var old = document.getElementById('zora-wg-modal');
		if (old) old.remove();

		var modal = E('div', { 'class': 'glass-modal glass-overlay-panel is-open', 'id': 'zora-wg-modal', 'role': 'dialog', 'aria-modal': 'true' }, [
			E('div', { 'class': 'sheet-grabber', 'aria-hidden': 'true' }),
			E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:12px;' }, [
				E('div', {}, [
					E('div', { 'style': 'font-size:16px;font-weight:700;' }, title),
					E('div', { 'class': 'mono', 'style': 'font-size:11.5px;color:var(--ink-muted);' },
						isTemplate ? '配置模板 (sing-box 不保存客户端私钥)' : '完整客户端配置 (.conf) · 可直接扫码导入')
				]),
				E('button', { 'type': 'button', 'class': 'btn-ghost', 'id': 'zora-wg-modal-close' }, '关闭')
			]),
			isTemplate ? E('div', { 'class': 'alert-message info', 'style': 'margin-bottom:12px;font-size:12px;' }, '服务端不存储客户端私钥，已有节点仅展示配置模板；如需扫码导入请新建节点') : null,
			E('div', { 'class': 'zora-wg-modal-grid', 'style': isTemplate ? 'grid-template-columns:1fr;' : '' }, [
				isTemplate ? null : E('div', { 'class': 'zora-wg-qr-box', 'id': 'zora-wg-modal-qr' }),
				E('pre', { 'class': 'zora-wg-conf-pre mono', 'id': 'zora-wg-modal-conf' }, confText)
			].filter(Boolean)),
			E('div', { 'class': 'zora-btn-row', 'style': 'margin-top:14px;justify-content:flex-end;' }, [
				E('button', { 'type': 'button', 'class': 'btn-tactile', 'id': 'zora-wg-modal-copy' }, '复制配置'),
				E('button', { 'type': 'button', 'class': 'btn-tactile is-primary', 'id': 'zora-wg-modal-dl' }, '下载 .conf')
			])
		].filter(Boolean));

		var scrim = document.getElementById('zora-scrim');
		if (scrim) scrim.classList.add('is-open');
		document.body.classList.add('zora-overlay-lock');
		host.appendChild(modal);

		if (!isTemplate)
			zrpc.renderQrInto(document.getElementById('zora-wg-modal-qr'), confText);

		var closeFn = function() {
			if (window.ZoraShell) window.ZoraShell.closeOverlays();
			else {
				modal.remove();
				var sEl = document.getElementById('zora-scrim');
				if (sEl) sEl.classList.remove('is-open');
				document.body.classList.remove('zora-overlay-lock');
			}
		};
		document.getElementById('zora-wg-modal-close').addEventListener('click', closeFn);
		var fallbackCopy = function(text) {
			var ta = document.createElement('textarea');
			ta.value = text;
			ta.setAttribute('readonly', '');
			ta.style.position = 'fixed';
			ta.style.top = '-9999px';
			ta.style.left = '-9999px';
			document.body.appendChild(ta);
			ta.select();
			var ok = false;
			try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
			document.body.removeChild(ta);
			if (ok) toast('已复制到剪贴板', 'ok');
			else toast('复制失败，请手动选择文本复制', 'warn');
		};
		document.getElementById('zora-wg-modal-copy').addEventListener('click', function() {
			if (navigator.clipboard && navigator.clipboard.writeText) {
				navigator.clipboard.writeText(confText).then(function() {
					toast('已复制到剪贴板', 'ok');
				}).catch(function() {
					fallbackCopy(confText);
				});
			} else {
				fallbackCopy(confText);
			}
		});
		document.getElementById('zora-wg-modal-dl').addEventListener('click', function() {
			var blob = new Blob([confText], { type: 'text/plain;charset=utf-8' });
			var url = URL.createObjectURL(blob);
			var a = document.createElement('a');
			a.href = url;
			a.download = (title || 'wg-home').replace(/[^A-Za-z0-9._-]/g, '_') + '.conf';
			document.body.appendChild(a);
			a.click();
			document.body.removeChild(a);
			setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
		});
	},

	/* ======================================================================
	   SECTION 6: NOTIFICATIONS, ALERTS, 13-CHECK SELF-DIAGNOSTIC, BACKUP
	   ====================================================================== */
	renderSystem: function() {
		var self = this;
		this.bodyEl.innerHTML = '<div class="bento-card" style="padding:28px;display:grid;place-items:center;"><div class="spinning">正在加载通知渠道、系统自检与备份状态…</div></div>';
		Promise.all([
			safeCall(zrpc.callNotifyGet()),
			safeCall(zrpc.callAlertCfgGet()),
			safeCall(zrpc.callSelfCheck())
		]).then(function(res) {
			if (self.section !== 'system') return;
			self.sysData = {
				notify: res[0] || {},
				alertCfg: (res[1] && res[1].config) || {},
				selfcheck: res[2] || {}
			};
			self.paintSystem();
		});
	},

	paintSystem: function() {
		var self = this;
		var s = this.sysData || {};
		var n = s.notify || {};
		var channels = n.channels || [];
		var evNames = n.event_names || [];
		var evMap = n.events || {};
		var ac = s.alertCfg || {};
		var sc = s.selfcheck || {};
		var checks = sc.checks || [];

		this.bodyEl.innerHTML =
			'<div class="zora-settings-grid">' +
				/* Card 1: Notification Channels & Alert Thresholds */
				'<article class="bento-card zora-set-card">' +
					'<div class="card-head"><div><h2 class="card-title">通知渠道与告警阈值</h2><p class="zora-card-desc">支持 Bark、Webhook 与 Telegram Bot；每日流量汇报与资源/OOM 告警</p></div></div>' +
					'<div class="zora-set-stack">' +
						'<div class="zora-form-grid-2">' +
							'<label class="zora-field"><span>渠道类型</span><select class="zora-select" id="zora-nt-type"><option value="bark">Bark (iOS 推送)</option><option value="webhook">Webhook (JSON POST)</option><option value="telegram">Telegram Bot</option></select></label>' +
							'<label class="zora-field"><span>渠道备注名</span><input type="text" class="zora-input" id="zora-nt-name" placeholder="例如：iPhone Bark"></label>' +
						'</div>' +
						'<div id="zora-nt-url-wrap"><label class="zora-field"><span>推送 URL</span><input type="text" class="zora-input mono" id="zora-nt-url" placeholder="https://api.day.app/YOUR_KEY/"></label></div>' +
						'<div id="zora-nt-tg-wrap" hidden class="zora-form-grid-2">' +
							'<label class="zora-field"><span>Bot Token</span><input type="text" class="zora-input mono" id="zora-nt-token" placeholder="123456:ABC-DEF..."></label>' +
							'<label class="zora-field"><span>Chat ID</span><input type="text" class="zora-input mono" id="zora-nt-chat" placeholder="987654321"></label>' +
						'</div>' +
						'<div class="zora-btn-row"><button type="button" class="btn-tactile is-primary" id="zora-nt-add">+ 添加通知渠道</button></div>' +
						'<div class="zora-list-stack">' +
							(channels.length ? channels.map(function(c) {
								var tgt = c.type === 'telegram' ? ('chat ' + (c.chat || '?')) : (c.url || '');
								return '<div class="zora-compact-row">' +
									'<div class="zora-compact-main">' +
										'<span class="badge-pill ' + (c.enabled ? 'is-ok' : '') + '">' + esc(c.type) + '</span>' +
										'<strong>' + esc(c.name || '') + '</strong>' +
										'<span class="zora-muted-note mono">' + esc(String(tgt).slice(0, 42)) + '</span>' +
									'</div>' +
									'<div class="zora-compact-actions">' +
										'<button type="button" class="btn-ghost" data-nt-test="' + esc(c.id) + '">测试</button>' +
										'<button type="button" class="btn-ghost" data-nt-tog="' + esc(c.id) + '" data-nt-en="' + (c.enabled ? '0' : '1') + '">' + (c.enabled ? '暂停' : '启用') + '</button>' +
										'<button type="button" class="btn-ghost is-danger-txt" data-nt-del="' + esc(c.id) + '">删除</button>' +
									'</div>' +
								'</div>';
							}).join('') : '<div class="zora-muted-note">暂无通知渠道</div>') +
						'</div>' +
						'<div class="zora-divider"></div>' +
						'<div>' +
							'<div class="zora-field-label">触发推送的事件类型</div>' +
							'<div class="zora-day-pills" id="zora-nt-events">' +
								evNames.map(function(ev) {
									var on = evMap[ev] !== false;
									return '<button type="button" class="micro-pill ' + (on ? 'is-live' : '') + '" data-nt-ev="' + esc(ev) + '">' + esc(NOTIFY_EVENT_LABELS[ev] || ev) + '</button>';
								}).join('') +
							'</div>' +
							'<div style="margin-top:8px;"><button type="button" class="btn-tactile" id="zora-nt-ev-save">保存事件订阅</button></div>' +
						'</div>' +
						'<div class="zora-divider"></div>' +
						'<div>' +
							'<div class="zora-field-label">日报与资源 / QoS 告警阈值</div>' +
							'<div class="zora-form-grid-3">' +
								'<label class="zora-field"><span>日报小时 (0-23)</span><input type="number" class="zora-input" id="zora-ac-hour" min="0" max="23" value="' + esc(ac.report_hour !== undefined ? ac.report_hour : 8) + '"></label>' +
								'<label class="zora-field"><span>日报 Top 终端</span><input type="number" class="zora-input" id="zora-ac-top" min="1" max="10" value="' + esc(ac.report_top !== undefined ? ac.report_top : 3) + '"></label>' +
								'<label class="zora-field"><span>CT 告警阈值 (%)</span><input type="number" class="zora-input" id="zora-ac-ct" min="20" max="99" value="' + esc(ac.ct_pct !== undefined ? ac.ct_pct : 80) + '"></label>' +
								'<label class="zora-field"><span>可用内存告警 (MB)</span><input type="number" class="zora-input" id="zora-ac-mem" min="32" max="1500" value="' + esc(ac.mem_avail_mb !== undefined ? ac.mem_avail_mb : 200) + '"></label>' +
								'<label class="zora-field"><span>系统告警冷却 (分)</span><input type="number" class="zora-input" id="zora-ac-syscd" min="5" max="1440" value="' + esc(ac.sys_cooldown_min !== undefined ? ac.sys_cooldown_min : 30) + '"></label>' +
								'<label class="zora-field"><span>1:11 丢包阈值</span><input type="number" class="zora-input" id="zora-ac-qosdrop" min="1" max="1000" value="' + esc(ac.qos_rt_drop_min !== undefined ? ac.qos_rt_drop_min : 1) + '"></label>' +
							'</div>' +
							'<div class="zora-chip-toggles" style="margin-top:8px;">' +
								'<label class="zora-check-pill"><input type="checkbox" id="zora-ac-oom" ' + (ac.oom_enabled !== false ? 'checked' : '') + '><span>OOM 杀进程告警</span></label>' +
								'<label class="zora-check-pill"><input type="checkbox" id="zora-ac-qosdn" ' + (ac.qos_check_down !== false ? 'checked' : '') + '><span>QoSmate 掉线检测</span></label>' +
								'<input type="hidden" id="zora-ac-qoscd" value="' + esc(ac.qos_cooldown_min !== undefined ? ac.qos_cooldown_min : 30) + '">' +
							'</div>' +
							'<div style="margin-top:10px;"><button type="button" class="btn-tactile is-primary" id="zora-ac-save">保存告警阈值</button></div>' +
						'</div>' +
					'</div>' +
				'</article>' +

				/* Card 2: Selfcheck + STUN + Backup/Restore */
				'<article class="bento-card zora-set-card">' +
					'<div class="card-head">' +
						'<div><h2 class="card-title">系统健康自检 (' + checks.length + ' 项)</h2><p class="zora-card-desc">内核集合、规则链与关键依赖巡检</p></div>' +
						'<div class="zora-btn-row">' +
							'<span class="badge-pill ' + (sc.ok ? 'is-ok' : 'is-warn') + '">' + (sc.ok ? '全部正常' : '存在异常') + '</span>' +
							'<button type="button" class="btn-tactile" id="zora-sc-sync">内核同步 sync</button>' +
						'</div>' +
					'</div>' +
					'<div class="zora-set-stack">' +
						'<div class="zora-check-grid">' +
							checks.map(function(c) {
								var ok = !!c.ok;
								var markSvg = ok
									? '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>'
									: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';
								return '<div class="zora-check-item ' + (ok ? 'is-ok' : 'is-bad') + '">' +
									'<div class="zora-check-left">' +
										'<span class="zora-check-mark">' + markSvg + '</span>' +
										'<div>' +
											'<div class="zora-check-name">' + esc(CHECK_NAMES[c.id] || c.id) + '</div>' +
											'<div class="zora-check-detail mono">' + esc(c.detail || '') + (c.hint && !ok ? (' · ' + esc(c.hint)) : '') + '</div>' +
										'</div>' +
									'</div>' +
									(!ok && FIXABLE_CHECKS[c.id] ? '<button type="button" class="btn-tactile is-primary" data-sc-fix="' + esc(c.id) + '">一键修复</button>' : '') +
								'</div>';
							}).join('') +
						'</div>' +
						'<div class="zora-divider"></div>' +
						'<div>' +
							'<div class="zora-field-label">Fullcone NAT (STUN) 探测与流量维护</div>' +
							'<div class="zora-btn-row">' +
								'<button type="button" class="btn-tactile" id="zora-sys-stun">检测 Fullcone STUN</button>' +
								'<button type="button" class="btn-ghost is-danger-txt" id="zora-sys-tr-reset">重置今日流量统计</button>' +
							'</div>' +
							'<div id="zora-sys-stun-out" class="zora-muted-note mono" style="margin-top:8px;"></div>' +
						'</div>' +
						'<div class="zora-divider"></div>' +
						'<div>' +
							'<div class="zora-field-label">配置备份导出与恢复导入</div>' +
							'<div class="zora-btn-row">' +
								'<button type="button" class="btn-tactile is-primary" id="zora-bk-export">导出 JSON 备份</button>' +
								'<label class="btn-tactile zora-file-label">' +
									'<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>' +
									'<span>选择 .json 备份恢复…</span>' +
									'<input type="file" id="zora-bk-file" accept=".json,application/json" hidden>' +
								'</label>' +
								'<span class="zora-file-chip mono" id="zora-bk-file-chip">未选择备份文件</span>' +
							'</div>' +
							'<textarea class="zora-textarea mono" id="zora-bk-text" placeholder="或直接在此粘贴备份 JSON 文本后点击「从文本恢复」"></textarea>' +
							'<div style="margin-top:8px;"><button type="button" class="btn-tactile" id="zora-bk-import-txt">从文本恢复配置</button></div>' +
						'</div>' +
					'</div>' +
				'</article>' +
			'</div>';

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
					if (res && res.success === false) throw new Error(res.error || '添加失败');
					toast('已添加通知渠道', 'ok');
					self.renderSystem();
				}).catch(function(e) {
					ntAdd.disabled = false;
					toast(e.message || '添加失败', 'danger');
				});
			});
		}

		this.bodyEl.querySelectorAll('[data-nt-test]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				btn.disabled = true;
				zrpc.callNotifyTest(btn.getAttribute('data-nt-test')).then(function(res) {
					if (res && res.success === false) throw new Error(res.error || '测试发送失败');
					toast('测试消息已发送', 'ok');
				}).catch(function(e) {
					toast(e.message || '发送失败', 'danger');
				}).finally(function() { btn.disabled = false; });
			});
		});

		this.bodyEl.querySelectorAll('[data-nt-tog]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				zrpc.callNotifyToggle(btn.getAttribute('data-nt-tog'), btn.getAttribute('data-nt-en')).then(function() {
					toast('已更新通知渠道状态', 'ok');
					self.renderSystem();
				}).catch(function(e) { toast(e.message || '操作失败', 'danger'); });
			});
		});

		this.bodyEl.querySelectorAll('[data-nt-del]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				zrpc.callNotifyDel(btn.getAttribute('data-nt-del')).then(function() {
					toast('已删除通知渠道', 'ok');
					self.renderSystem();
				}).catch(function(e) { toast(e.message || '删除失败', 'danger'); });
			});
		});

		this.bodyEl.querySelectorAll('#zora-nt-events [data-nt-ev]').forEach(function(btn) {
			btn.addEventListener('click', function() { btn.classList.toggle('is-live'); });
		});

		var evSave = document.getElementById('zora-nt-ev-save');
		if (evSave) {
			evSave.addEventListener('click', function() {
				var picked = [];
				self.bodyEl.querySelectorAll('#zora-nt-events [data-nt-ev].is-live').forEach(function(b) {
					picked.push(b.getAttribute('data-nt-ev'));
				});
				zrpc.callNotifyEvents(picked.join(',')).then(function() {
					toast('已保存推送事件订阅', 'ok');
					self.renderSystem();
				}).catch(function(e) { toast(e.message || '保存失败', 'danger'); });
			});
		}

		var acSave = document.getElementById('zora-ac-save');
		if (acSave) {
			acSave.addEventListener('click', function() {
				var gVal = function(id) { return (document.getElementById(id) || {}).value || ''; };
				var gChk = function(id) { var el = document.getElementById(id); return (el && el.checked) ? '1' : '0'; };
				acSave.disabled = true;
				zrpc.callAlertCfgSet(
					gVal('zora-ac-hour'), gVal('zora-ac-top'), gVal('zora-ac-ct'), gVal('zora-ac-mem'),
					gChk('zora-ac-oom'), gVal('zora-ac-syscd'), gChk('zora-ac-qosdn'), gVal('zora-ac-qosdrop'), gVal('zora-ac-qoscd')
				).then(function() {
					toast('已保存日报与资源告警阈值', 'ok');
				}).catch(function(e) {
					toast(e.message || '保存失败', 'danger');
				}).finally(function() { acSave.disabled = false; });
			});
		}

		var scSync = document.getElementById('zora-sc-sync');
		if (scSync) {
			scSync.addEventListener('click', function() {
				scSync.disabled = true;
				zrpc.callSync().then(function() {
					toast('内核 nftables 状态同步完成', 'ok');
					self.renderSystem();
				}).catch(function(e) {
					scSync.disabled = false;
					toast(e.message || '同步失败', 'danger');
				});
			});
		}

		this.bodyEl.querySelectorAll('[data-sc-fix]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var id = btn.getAttribute('data-sc-fix');
				btn.disabled = true;
				zrpc.callFix(id).then(function(res) {
					toast('已触发修复: ' + ((res && res.action) || id), 'ok');
					setTimeout(function() { if (self.section === 'system') self.renderSystem(); }, 2500);
				}).catch(function(e) {
					btn.disabled = false;
					toast(e.message || '修复失败', 'danger');
				});
			});
		});

		var stunBtn = document.getElementById('zora-sys-stun');
		var stunOut = document.getElementById('zora-sys-stun-out');
		if (stunBtn && stunOut) {
			stunBtn.addEventListener('click', function() {
				stunBtn.disabled = true;
				stunOut.textContent = '正在向 CN/INTL STUN 节点发起探测…';
				zrpc.callStunCheck().then(function(res) {
					if (!res || res.success === false) throw new Error((res && res.error) || 'STUN 探测失败');
					stunOut.textContent = (res.verdict || '') + ' · 端口数: ' + (res.unique_ports || 0) + ' · IP 数: ' + (res.unique_ips || 0);
					toast(res.fullcone ? 'Fullcone EIM NAT 检测通过' : (res.verdict || 'STUN 检测完成'), res.fullcone ? 'ok' : 'warn');
				}).catch(function(e) {
					stunOut.textContent = e.message || 'STUN 探测失败';
				}).finally(function() { stunBtn.disabled = false; });
			});
		}

		var trReset = document.getElementById('zora-sys-tr-reset');
		if (trReset) {
			trReset.addEventListener('click', function() {
				if (!confirm('确认重置今日实时流量统计？')) return;
				trReset.disabled = true;
				zrpc.callTrafficReset().then(function() {
					toast('今日流量统计已重置', 'ok');
				}).catch(function(e) {
					toast(e.message || '重置失败', 'danger');
				}).finally(function() { trReset.disabled = false; });
			});
		}

		var bkExport = document.getElementById('zora-bk-export');
		if (bkExport) {
			bkExport.addEventListener('click', function() {
				bkExport.disabled = true;
				zrpc.callExportConfig().then(function(res) {
					if (!res || res.success === false || !res.data)
						throw new Error((res && res.error) || '导出失败');
					var d = new Date();
					var p = function(x) { return (x < 10 ? '0' : '') + x; };
					var name = 'zora-backup-' + d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + '.json';
					var jsonStr = JSON.stringify({ version: res.version || 1, data: res.data }, null, 2);
					var blob = new Blob([jsonStr], { type: 'application/json;charset=utf-8' });
					var url = URL.createObjectURL(blob);
					var a = document.createElement('a');
					a.href = url;
					a.download = name;
					document.body.appendChild(a);
					a.click();
					document.body.removeChild(a);
					setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
					toast('已导出备份 ' + name + ' (' + Math.max(1, Math.round(jsonStr.length / 1024)) + ' KB)', 'ok');
				}).catch(function(e) {
					toast(e.message || '导出失败', 'danger');
				}).finally(function() { bkExport.disabled = false; });
			});
		}

		var bkFile = document.getElementById('zora-bk-file');
		var bkChip = document.getElementById('zora-bk-file-chip');
		if (bkFile && bkChip) {
			bkFile.addEventListener('change', function() {
				var f = bkFile.files && bkFile.files[0];
				if (!f) return;
				bkChip.textContent = f.name + ' (' + fmtBytes(f.size) + ')';
				bkChip.classList.add('has-file');
				if (!confirm('确认使用备份文件 ' + f.name + ' 覆盖当前全部规则与列表？')) {
					bkFile.value = '';
					bkChip.textContent = '未选择备份文件';
					bkChip.classList.remove('has-file');
					return;
				}
				var sid = (window.L && L.env && L.env.sessionid) ? L.env.sessionid : '';
				var bkUrl = '/cgi-bin/zora-upload?name=zora-backup.json' + (sid ? ('&token=' + encodeURIComponent(sid)) : '');
				fetch(bkUrl, {
					method: 'POST',
					body: f,
					headers: sid ? { 'X-Zora-Token': sid } : {},
					credentials: 'same-origin'
				}).then(function(r) {
					if (!r.ok) throw new Error('文件上传失败');
					return zrpc.callImportFile('zora-backup.json');
				}).then(function(res) {
					bkFile.value = '';
					toast('配置已恢复 (' + (res.imported || 0) + ' 个模块)', 'ok');
					self.renderSystem();
				}).catch(function(e) {
					bkFile.value = '';
					bkChip.textContent = '未选择备份文件';
					bkChip.classList.remove('has-file');
					toast(e.message || '恢复失败', 'danger');
				});
			});
		}

		var bkTxtBtn = document.getElementById('zora-bk-import-txt');
		if (bkTxtBtn) {
			bkTxtBtn.addEventListener('click', function() {
				var ta = document.getElementById('zora-bk-text');
				var payload = ta ? ta.value.trim() : '';
				if (!payload) { toast('请先粘贴备份 JSON 文本', 'warn'); return; }
				if (!confirm('确认导入此备份并覆盖当前配置？')) return;
				bkTxtBtn.disabled = true;
				zrpc.callImport(payload).then(function(res) {
					if (res && res.success === false) throw new Error(res.error || '导入失败');
					toast('已从文本恢复 ' + (res.imported || 0) + ' 个配置模块', 'ok');
					self.renderSystem();
				}).catch(function(e) {
					toast(e.message || '导入失败', 'danger');
				}).finally(function() { bkTxtBtn.disabled = false; });
			});
		}
	}
});
