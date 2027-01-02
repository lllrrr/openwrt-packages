'use strict';
'require baseclass';
'require zora.dom as dom';
'require zora.i18n as zi18n';
'require zora.rpc as zrpc';
'require zora.ui_controls as zui';
'require zora.widgets as zwidgets';
'require zora.settings.shared as S';

var esc = S.esc, safeCall = S.safeCall, fmtBytes = S.fmtBytes, fmtTime = S.fmtTime, toast = S.toast, CLOSE_SVG = S.CLOSE_SVG, L = S.L, Tf = S.Tf, fmtNum = S.fmtNum, gEl = S.gEl, zConfirm = S.zConfirm, callUpdateCheck = S.callUpdateCheck, callUpdateApply = S.callUpdateApply, callUpdateStatus = S.callUpdateStatus, callStorageStatus = S.callStorageStatus, callStorageClean = S.callStorageClean;

var DEFAULT_STUN_SERVERS = [
	{ host: 'stun.chat.bilibili.com', port: 3478, region: 'CN', enabled: true, builtin: true },
	{ host: 'stun.miwifi.com', port: 3478, region: 'CN', enabled: true, builtin: true },
	{ host: 'stun.douyucdn.cn', port: 18000, region: 'CN', enabled: true, builtin: true },
	{ host: 'stun.voipbuster.com', port: 3478, region: 'INTL', enabled: true, builtin: true },
	{ host: 'stun.cloudflare.com', port: 3478, region: 'INTL', enabled: true, builtin: true },
	{ host: 'stun.l.google.com', port: 19302, region: 'INTL', enabled: true, builtin: true }
];
var DEFAULT_STUN_MAP = {};
DEFAULT_STUN_SERVERS.forEach(function(s) { DEFAULT_STUN_MAP[s.host.toLowerCase() + ':' + s.port] = s; });
var MAX_STUN_SERVERS = 12;

function isValidStunHost(host) {
	if (typeof host !== 'string') return false;
	var h = host.trim();
	if (!h || h.length > 128 || h.indexOf('..') !== -1) return false;
	if (!/^[a-zA-Z0-9][a-zA-Z0-9.-]{0,126}[a-zA-Z0-9]?$/.test(h)) return false;
	var last = h.charAt(h.length - 1);
	return last !== '.' && last !== '-';
}
function parseStunPort(val) {
	var raw = String(val == null ? '' : val).trim();
	if (!/^\d+$/.test(raw)) return 0;
	var n = parseInt(raw, 10);
	return (n >= 1 && n <= 65535) ? n : 0;
}
function stunServerKey(host, port) {
	return String(host || '').trim().toLowerCase() + ':' + Number(port || 0);
}
function cloneStunServer(s) {
	return {
		host: s.host,
		port: s.port,
		region: s.region,
		enabled: s.enabled !== false,
		builtin: !!s.builtin
	};
}
function getConfiguredStunServers() {
	var saved = (typeof zrpc.getStunServers === 'function') ? zrpc.getStunServers() : null;
	if (!Array.isArray(saved) || !saved.length) return DEFAULT_STUN_SERVERS.map(cloneStunServer);
	var out = [], seen = Object.create(null);
	for (var i = 0; i < saved.length && out.length < MAX_STUN_SERVERS; i++) {
		var item = saved[i];
		if (!item || typeof item !== 'object') continue;
		var host = String(item.host || '').trim();
		var port = parseStunPort(item.port);
		if (!isValidStunHost(host) || !port) continue;
		var key = stunServerKey(host, port);
		if (seen[key]) continue;
		var def = Object.prototype.hasOwnProperty.call(DEFAULT_STUN_MAP, key) ? DEFAULT_STUN_MAP[key] : null;
		var regRaw = String(item.region || '').trim().toUpperCase();
		var region = (regRaw === 'CN' || regRaw === 'INTL') ? regRaw : (def ? def.region : 'INTL');
		out.push({
			host: def ? def.host : host,
			port: port,
			region: region,
			enabled: item.enabled !== false,
			builtin: !!def
		});
		seen[key] = true;
	}
	return out.length ? out : DEFAULT_STUN_SERVERS.map(cloneStunServer);
}

var STORAGE_ALIASES = {
	traffic: 'traffic', traffic_history: 'traffic',
	proxy_ledger: 'ledger', proxyledger: 'ledger', ledger: 'ledger',
	app_stats: 'apps', appstats: 'apps', apps: 'apps',
	presence: 'presence', device_activity: 'presence', timeline: 'presence', devicetimeline: 'presence',
	dev_apps: 'devapps', devapps: 'devapps', app_usage: 'devapps', dev_app_history: 'devapps',
	security_logs: 'sec', security: 'sec', loginlog: 'sec', login_logs: 'sec', audit: 'sec', block_audit: 'sec',
	evlog: 'evlog', event_log: 'evlog', events: 'evlog', runtime_log: 'evlog',
	dnshits: 'dnshits',
	dns_log: 'dns_log', dnslog: 'dns_log', dns_query_log: 'dns_log',
	flow_log: 'flow_log', flowlog: 'flow_log', flow_history: 'flow_log',
	wan_pulse: 'wan_pulse', wanpulse: 'wan_pulse', latency: 'wan_pulse', latency_pulse: 'wan_pulse',
	timeslice_archive: 'timeslice_archive', timeslice_1m_archive: 'timeslice_archive', ts_archive: 'timeslice_archive',
	history_db: 'history_db', historydb: 'history_db', 'history-db': 'history_db', sqlite: 'history_db',
	logs_db: 'logs_db', logsdb: 'logs_db', 'logs-db': 'logs_db',
	legacy: 'legacy', obsolete: 'legacy', orphan: 'legacy'
};
function getStorageItemMeta(id) {
	var c = STORAGE_ALIASES[String(id || '').toLowerCase()];
	if (!c) return null;
	var defs = {
		traffic:   [L('流量历史', 'Traffic History'),         L('1m 分钟级、小时/日流量趋势与实时采样数据', '1m minute-level, hourly/daily trends & live traffic ring')],
		ledger:    [L('代理账本', 'Proxy Ledger'),            L('代理节点与分流组月度流量账本', 'Monthly proxy node and group traffic ledger')],
		apps:      [L('应用统计', 'App Statistics'),          L('被动应用识别流量与命中统计', 'Passive AppID traffic and hit statistics')],
		presence:  [L('上下线记录', 'Device Activity'),       L('终端上下线状态切换时间轴与快照', 'Client online/offline timeline and checkpoints')],
		devapps:   [L('设备应用时长', 'App Usage History'),   L('单终端应用使用时长与明细历史', 'Per-device app usage duration history')],
		sec:       [L('安全与登录日志', 'Security & Login Logs'), L('登录审计、封禁记录与攻击来源统计', 'Login audit, ban history, and attack sources')],
		evlog:     [L('运行事件日志', 'Runtime Event Log'),   L('守护进程调度与系统运行事件记录', 'Daemon scheduling and runtime event log')],
		dnshits:   [L('DNS 拦截历史', 'DNS Block History'),   L('按小时聚合的持久化 DNS 拦截趋势与明细', 'Persistent hourly DNS block history and recent hits')],
		dns_log:   [L('DNS 查询日志', 'DNS Query Log'),       L('最近 DNS 解析与广告拦截决策环形日志（支持搜索与筛选）', 'Searchable ring log of recent DNS queries and block decisions')],
		flow_log:  [L('连接流历史日志', 'Flow History Log'),  L('已完成连接的四元组、应用、路由与流量环形日志', 'Searchable ring log of completed flows with app, route, and traffic')],
		wan_pulse: [L('延迟监测', 'Latency Pulse'),           L('WAN/DNS/代理延迟与公网 IP 变更历史', 'WAN/DNS/Proxy latency & public IP change history')],
		timeslice_archive: [L('时刻透视磁盘归档', 'Time-Slice Disk Archive'), L('按天 gzip 压缩的 1 分钟时刻透视历史归档（可安全清理）', 'Daily gzip-compressed 1m Time-Slice historical archive (safe to clear)')],
		history_db: [L('SQLite 历史库', 'SQLite History DB'), L('长周期流量、应用与在线状态 WAL 数据库（90 天小时级）', 'Long-term traffic, app & presence WAL database (90d hourly)')],
		logs_db:   [L('SQLite 日志库', 'SQLite Logs DB'), L('独立高周转日志 WAL 库与 gzip 时刻切片归档', 'Isolated high-churn logs WAL DB & gzip timeslice blob archive')],
		legacy:    [L('历史遗留缓存', 'Obsolete Legacy Files'), L('旧版本残留数据文件，可安全清理', 'Leftover files from earlier versions, safe to clear')]
	};
	return defs[c] ? { name: defs[c][0], desc: defs[c][1] } : null;
}

function getCheckNames() {
	return {
		watcher:     L('核心调度守护进程 (zorad)', 'Core Scheduler (zorad)'),
		logread:     L('系统日志流 (logread)', 'System Log Stream (logread)'),
		rulesfile:   L('持久化防火墙规则文件', 'Persistent Firewall Rule File'),
		nftset:      L('内核 nftables IP 集合同步', 'Kernel nftables IP Set Sync'),
		nfthook:     L('防火墙阻断链挂载状态', 'Firewall Block Chain Hook'),
		geodb:       L('离线 IP 归属地库 (ip2region)', 'Offline GeoIP Database (ip2region)'),
		state:       L('配置存储目录可写性 (/etc/zora)', 'State Directory Writable (/etc/zora)'),
		appstats:    L('应用统计调度周期 (tick)', 'App Stats Scheduler (tick)'),
		autoprot:    L('登录防爆破自动封禁', 'Login Brute-Force Auto-Ban'),
		luci_realip: L('LuCI 真实客户端 IP 透传', 'LuCI Real Client IP Forwarding'),
		proxyengine: L('代理分流引擎 (Honk / Mihomo / OpenClash / sing-box)', 'Proxy Engine (Honk / Mihomo / OpenClash / sing-box)'),
		qosmate:     L('QoSmate HFSC + CAKE 队列', 'QoSmate HFSC + CAKE Queue'),
		dnsmasq:     L('Dnsmasq DNS 与 DNSSEC 代理', 'Dnsmasq DNS & DNSSEC Proxy')
	};
}
var FIXABLE_CHECKS = { nftset: 1, rulesfile: 1, nfthook: 1, watcher: 1, appstats: 1, logread: 1, luci_realip: 1 };

function refreshBackupList(self) {
	if (typeof zrpc.callBackupList !== 'function') return Promise.resolve();
	if (typeof document === 'undefined' || !document.getElementById) return Promise.resolve();
	return Promise.resolve().then(function() {
		return zrpc.callBackupList();
	}).then(function(res) {
		if (!self || self._destroyed || self.section !== 'system') return;
		var listEl = document.getElementById('zora-db-backup-list');
		if (!listEl) return;
		if (!res || res.success === false || res.ok === false) {
			listEl.innerHTML = '';
			listEl.hidden = true;
			return;
		}
		var items = Array.isArray(res) ? res : (Array.isArray(res.files) ? res.files : (Array.isArray(res.backups) ? res.backups : (Array.isArray(res.items) ? res.items : null)));
		if (!items) {
			listEl.innerHTML = '';
			listEl.hidden = true;
			return;
		}
		listEl.hidden = false;
		if (!items.length) {
			listEl.innerHTML = '<div class="z-empty is-inline">' + esc(L('暂无已保存快照', 'No saved snapshots')) + '</div>';
			return;
		}
		var rowsHtml = items.map(function(item) {
			if (!item || typeof item !== 'object') return '';
			var fname = String(item.name || item.file || '').replace(/^.*[\\/]/, '').trim();
			if (!fname) return '';
			var szNum = item.bytes != null ? Number(item.bytes) : (item.size != null ? Number(item.size) : NaN);
			var mtNum = item.mtime != null ? Number(item.mtime) : (item.modified != null ? Number(item.modified) : (item.ts != null ? Number(item.ts) : (item.created_at != null ? Number(item.created_at) : NaN)));
			var metaParts = [];
			if (isFinite(szNum) && szNum >= 0) metaParts.push(fmtBytes(szNum));
			if (isFinite(mtNum) && mtNum > 0) metaParts.push(fmtTime(mtNum));
			return '<div class="zora-sdui-row">' +
				'<div style="flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:2px;">' +
					'<div class="mono" style="font-size:var(--fs-sm);color:var(--ink-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="' + esc(fname) + '">' + esc(fname) + '</div>' +
					(metaParts.length ? ('<div class="zora-muted-note mono tabular" style="font-size:var(--fs-xs);">' + esc(metaParts.join(' · ')) + '</div>') : '') +
				'</div>' +
				'<div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">' +
					'<button type="button" class="btn-ghost is-xs" data-bk-dl="' + esc(fname) + '">' + esc(L('下载', 'Download')) + '</button>' +
					'<button type="button" class="btn-ghost is-xs is-danger-txt" data-bk-del="' + esc(fname) + '">' + esc(L('删除', 'Delete')) + '</button>' +
				'</div>' +
			'</div>';
		}).join('');
		if (!rowsHtml) {
			listEl.innerHTML = '<div class="z-empty is-inline">' + esc(L('暂无已保存快照', 'No saved snapshots')) + '</div>';
			return;
		}
		listEl.innerHTML =
			'<div class="zora-drawer-sec-head" style="padding:2px 0 4px;">' +
				'<span>' + esc(L('已保存快照', 'Saved Snapshots')) + '</span>' +
				'<span class="z-tag is-mono mono tabular">' + items.length + '</span>' +
			'</div>' +
			'<div style="display:flex;flex-direction:column;">' + rowsHtml + '</div>';
		listEl.querySelectorAll('[data-bk-dl]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var fname = btn.getAttribute('data-bk-dl');
				if (!fname || typeof zrpc.downloadBackup !== 'function') return;
				btn.disabled = true;
				zrpc.downloadBackup(fname).then(function() {
					toast(L('已开始下载 ', 'Downloading ') + fname, 'ok');
				}).catch(function(err) {
					toast(L('下载失败: ', 'Download failed: ') + ((err && err.message) || L('未知错误', 'Unknown error')), 'danger');
				}).finally(function() { btn.disabled = false; });
			});
		});
		listEl.querySelectorAll('[data-bk-del]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var fname = btn.getAttribute('data-bk-del');
				if (!fname) return;
				if (typeof zrpc.callBackupDelete !== 'function') {
					toast(L('删除快照 RPC 不可用', 'Delete snapshot RPC unavailable'), 'warn');
					return;
				}
				zConfirm(L('确认删除已保存快照 ' + fname + '？', 'Delete saved snapshot ' + fname + '?'), {
					title: L('删除快照', 'Delete Snapshot'),
					confirmText: L('删除', 'Delete'),
					danger: true
				}).then(function(ok) {
					if (!ok) return;
					btn.disabled = true;
					return zrpc.callBackupDelete(fname).then(function(delRes) {
						if (delRes && (delRes.success === false || delRes.ok === false))
							throw new Error(delRes.error || L('删除快照失败', 'Failed to delete snapshot'));
						toast(L('已删除快照 ', 'Deleted snapshot ') + fname, 'ok');
						return refreshBackupList(self);
					}).catch(function(err) {
						toast(L('删除快照失败: ', 'Failed to delete snapshot: ') + ((err && err.message) || L('未知错误', 'Unknown error')), 'danger');
					}).finally(function() { btn.disabled = false; });
				});
			});
		});
	}).catch(function() {
		var listEl = document.getElementById('zora-db-backup-list');
		if (listEl) {
			listEl.innerHTML = '';
			listEl.hidden = true;
		}
	});
}

function hasStandaloneTokenApi() {
	return !!(typeof window !== 'undefined' && window.__ZORA_STANDALONE && typeof window.__ZORA_STANDALONE.listTokens === 'function');
}

function hasTokenBackend() {
	return hasStandaloneTokenApi() || typeof zrpc.callTokenList === 'function';
}

function apiListTokens() {
	if (hasStandaloneTokenApi()) return window.__ZORA_STANDALONE.listTokens();
	if (typeof zrpc.callTokenList === 'function') return zrpc.callTokenList();
	return Promise.reject(new Error(L('API 令牌接口不可用', 'API token RPC unavailable')));
}

function apiCreateToken(payload) {
	var p = (payload && typeof payload === 'object') ? payload : {};
	if (hasStandaloneTokenApi() && typeof window.__ZORA_STANDALONE.createToken === 'function') {
		return window.__ZORA_STANDALONE.createToken(p);
	}
	if (typeof zrpc.callTokenCreate === 'function') {
		return (p.ttl_days > 0)
			? zrpc.callTokenCreate(p.label, p.scope, String(p.ttl_days))
			: zrpc.callTokenCreate(p.label, p.scope);
	}
	return Promise.reject(new Error(L('创建令牌接口不可用', 'Create token RPC unavailable')));
}

function apiRevokeToken(id) {
	if (hasStandaloneTokenApi() && typeof window.__ZORA_STANDALONE.revokeToken === 'function') {
		return window.__ZORA_STANDALONE.revokeToken(id);
	}
	if (typeof zrpc.callTokenRevoke === 'function') return zrpc.callTokenRevoke(id);
	return Promise.reject(new Error(L('吊销令牌接口不可用', 'Revoke token RPC unavailable')));
}

function copySecretToClipboard(text) {
	var val = String(text || '');
	if (!val) return Promise.resolve(false);
	if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
		return navigator.clipboard.writeText(val).then(function() { return true; }, function() { return false; });
	}
	try {
		if (typeof document !== 'undefined' && document.body && typeof document.createElement === 'function') {
			var ta = document.createElement('textarea');
			ta.value = val;
			ta.setAttribute('readonly', '');
			ta.style.position = 'fixed';
			ta.style.opacity = '0';
			document.body.appendChild(ta);
			ta.select();
			var ok = !!(typeof document.execCommand === 'function' && document.execCommand('copy'));
			document.body.removeChild(ta);
			return Promise.resolve(ok);
		}
	} catch (e) {}
	return Promise.resolve(false);
}

function buildApiTokensCardHtml() {
	var isStandalone = hasStandaloneTokenApi();
	var cardDesc = isStandalone
		? L('管理 :9530 Bearer API 访问令牌（明文仅在创建时显示一次，服务端仅保存 SHA-256 哈希）', 'Manage :9530 Bearer API tokens (plaintext secret is shown once on creation; server stores SHA-256 hashes only)')
		: L('用于独立面板 (:9530) / PWA 与外部 API 访问 · 明文仅在创建时显示一次，服务端仅保存 SHA-256 哈希', 'For Standalone Panel (:9530), PWA & external API access · Plaintext secret is shown once on creation; server stores SHA-256 hashes only');
	return '<article class="bento-card zora-set-card" id="zora-api-tokens-card" style="grid-column:1 / -1;">' +
		'<div class="card-head">' +
			'<div style="min-width:0;flex:1;">' +
				'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
					'<h2 class="card-title">' + esc(L('API 令牌', 'API Tokens')) + '</h2>' +
					'<span class="z-tag is-mono mono tabular" id="zora-tok-count">0</span>' +
				'</div>' +
				'<p class="zora-card-desc">' + esc(cardDesc) + '</p>' +
			'</div>' +
			'<div class="zora-btn-row">' +
				'<button type="button" class="btn-ghost is-sm" id="zora-tok-refresh">' + esc(L('刷新', 'Refresh')) + '</button>' +
			'</div>' +
		'</div>' +
		'<div class="zora-set-stack">' +
			'<div class="z-banner" id="zora-tok-created-banner" hidden style="flex-direction:column;align-items:stretch;gap:8px;">' +
				'<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">' +
					'<div style="display:inline-flex;align-items:center;gap:7px;">' +
						'<span class="z-status-dot is-ok" aria-hidden="true"></span><span style="font-size:var(--fs-sm);font-weight:600;color:var(--ink-primary);">' + esc(L('新令牌已创建 — 请立即复制保存，关闭后无法再次查看明文', 'Token created — copy and save it now; plaintext will not be shown again')) + '</span>' +
					'</div>' +
					'<div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">' +
						'<button type="button" class="btn-ghost is-xs" id="zora-tok-copy">' + esc(L('复制令牌', 'Copy Token')) + '</button>' +
						'<button type="button" class="btn-ghost is-xs" id="zora-tok-dismiss">' + esc(L('关闭', 'Dismiss')) + '</button>' +
					'</div>' +
				'</div>' +
				'<code class="mono" id="zora-tok-created-val" style="font-size:var(--fs-sm);color:var(--ink-primary);word-break:break-all;user-select:all;"></code>' +
			'</div>' +
			'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;" id="zora-tok-form">' +
				'<input type="text" class="zora-input" id="zora-tok-label" maxlength="64" style="width:auto;flex:1 1 180px;" placeholder="' + esc(L('令牌名称（如：监控大屏 / 手机面板）', 'Token label (e.g. Wallboard / Mobile Panel)')) + '" aria-label="' + esc(L('令牌名称', 'Token Label')) + '">' +
				'<select class="zora-select" id="zora-tok-scope" style="width:auto;min-width:136px;flex:0 0 auto;" aria-label="' + esc(L('令牌权限', 'Token Scope')) + '">' +
					'<option value="read_only">' + esc(L('只读 (Read-Only)', 'Read-Only')) + '</option>' +
					'<option value="admin">' + esc(L('管理员 (Admin)', 'Admin')) + '</option>' +
				'</select>' +
				'<input type="number" class="zora-input mono tabular" id="zora-tok-ttl" min="0" max="3650" value="0" style="width:128px;flex:0 0 128px;" placeholder="' + esc(L('有效天数 (0=永久)', 'TTL days (0=never)')) + '" title="' + esc(L('有效天数，0 表示永不过期（1–3650 天）', 'Expiration in days; 0 means never expires (1–3650)')) + '" aria-label="' + esc(L('有效天数', 'TTL Days')) + '">' +
				'<button type="button" class="btn-tactile is-primary" id="zora-tok-create" style="flex:0 0 auto;">' + esc(L('创建令牌', 'Create Token')) + '</button>' +
			'</div>' +
			'<div id="zora-tok-list" style="display:flex;flex-direction:column;">' +
				'<div class="z-empty is-inline">' + esc(L('正在加载令牌列表…', 'Loading API tokens…')) + '</div>' +
			'</div>' +
		'</div>' +
	'</article>';
}

function refreshApiTokensList(self) {
	if (!hasTokenBackend()) return Promise.resolve();
	if (typeof document === 'undefined' || !document.getElementById) return Promise.resolve();
	var listEl = document.getElementById('zora-tok-list');
	var cntEl = document.getElementById('zora-tok-count');
	if (!listEl) return Promise.resolve();
	return Promise.resolve().then(function() {
		return apiListTokens();
	}).then(function(res) {
		if (!self || self._destroyed || self.section !== 'system') return;
		if (res && (res.success === false || res.ok === false)) {
			throw new Error(res.error || L('无法加载 API 令牌列表', 'Unable to load API tokens'));
		}
		var tokens = (res && Array.isArray(res.tokens)) ? res.tokens : (Array.isArray(res) ? res : []);
		if (cntEl) cntEl.textContent = String(tokens.length);
		if (!tokens.length) {
			listEl.innerHTML = '<div class="z-empty is-inline">' + esc(L('暂无已保存的 API 令牌', 'No API tokens found')) + '</div>';
			return;
		}
		listEl.innerHTML = tokens.map(function(tok) {
			if (!tok || typeof tok !== 'object') return '';
			var tid = String(tok.id || '');
			var lbl = String(tok.label || tok.name || tid || '-');
			var isAdmin = String(tok.scope || '').toLowerCase() === 'admin';
			var scopeLabel = isAdmin ? L('管理员', 'Admin') : L('只读', 'Read-Only');
			var metaParts = [];
			if (tok.created_at) metaParts.push(L('创建 ', 'Created ') + fmtTime(Number(tok.created_at)));
			if (tok.expires_at) metaParts.push(L('过期 ', 'Expires ') + fmtTime(Number(tok.expires_at)));
			else metaParts.push(L('永不过期', 'Never expires'));
			return '<div class="zora-sdui-row" data-tok-row="' + esc(tid) + '">' +
				'<div style="flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:3px;">' +
					'<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' +
						'<span style="font-size:var(--fs-sm);font-weight:600;color:var(--ink-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="' + esc(lbl) + '">' + esc(lbl) + '</span>' +
						'<span class="z-tag">' + esc(scopeLabel) + '</span>' +
						'<span class="z-tag is-mono mono">' + esc(tid) + '</span>' +
					'</div>' +
					'<div class="zora-muted-note mono tabular" style="font-size:var(--fs-xs);">' + esc(metaParts.join(' · ')) + '</div>' +
				'</div>' +
				'<div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">' +
					'<button type="button" class="btn-ghost is-xs is-danger-txt" data-tok-revoke="' + esc(tid) + '" data-tok-lbl="' + esc(lbl) + '">' + esc(L('吊销', 'Revoke')) + '</button>' +
				'</div>' +
			'</div>';
		}).join('');
		listEl.querySelectorAll('[data-tok-revoke]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var tid = btn.getAttribute('data-tok-revoke');
				var tlbl = btn.getAttribute('data-tok-lbl') || tid;
				if (!tid) return;
				zConfirm(L('确认吊销令牌「' + tlbl + '」(' + tid + ')？吊销后使用该令牌的面板将立即失去访问权限', 'Revoke token "' + tlbl + '" (' + tid + ')? Clients using this token will lose access immediately'), {
					title: L('吊销 API 令牌', 'Revoke API Token'),
					confirmText: L('确认吊销', 'Revoke'),
					danger: true
				}).then(function(ok) {
					if (!ok) return;
					btn.disabled = true;
					return apiRevokeToken(tid).then(function() {
						toast(L('已吊销令牌「' + tlbl + '」', 'Revoked token "' + tlbl + '"'), 'ok');
						return refreshApiTokensList(self);
					}).catch(function(err) {
						toast((err && err.message) || L('吊销令牌失败', 'Failed to revoke token'), 'danger');
					}).finally(function() { btn.disabled = false; });
				});
			});
		});
	}).catch(function(err) {
		if (!self || self._destroyed || self.section !== 'system') return;
		if (cntEl) cntEl.textContent = '–';
		var fallbackErr = hasStandaloneTokenApi()
			? L('无法加载 API 令牌列表（需要管理员令牌）', 'Unable to load API tokens (Admin token required)')
			: L('无法加载 API 令牌列表', 'Unable to load API tokens');
		listEl.innerHTML = '<div class="z-empty is-inline">' + esc((err && err.message) || fallbackErr) + '</div>';
	});
}

function bindApiTokensHandlers(self) {
	if (!hasTokenBackend()) return;
	if (typeof document === 'undefined' || !document.getElementById) return;
	var card = document.getElementById('zora-api-tokens-card');
	if (!card) return;
	var refreshBtn = document.getElementById('zora-tok-refresh');
	if (refreshBtn) {
		refreshBtn.addEventListener('click', function() {
			refreshBtn.disabled = true;
			refreshApiTokensList(self).finally(function() { refreshBtn.disabled = false; });
		});
	}
	var bannerEl = document.getElementById('zora-tok-created-banner');
	var valEl = document.getElementById('zora-tok-created-val');
	var copyBtn = document.getElementById('zora-tok-copy');
	var dismissBtn = document.getElementById('zora-tok-dismiss');
	if (copyBtn && valEl) {
		copyBtn.addEventListener('click', function() {
			copySecretToClipboard(valEl.textContent || '').then(function(ok) {
				toast(ok ? L('已复制明文令牌到剪贴板', 'Copied token to clipboard') : L('复制失败，请手动选中文本复制', 'Copy failed — select and copy manually'), ok ? 'ok' : 'warn');
			});
		});
	}
	if (dismissBtn && bannerEl && valEl) {
		dismissBtn.addEventListener('click', function() {
			valEl.textContent = '';
			bannerEl.hidden = true;
		});
	}
	var createBtn = document.getElementById('zora-tok-create');
	var labelInp = document.getElementById('zora-tok-label');
	var scopeSel = document.getElementById('zora-tok-scope');
	var ttlInp = document.getElementById('zora-tok-ttl');
	var doCreate = function() {
		var lbl = labelInp ? String(labelInp.value || '').trim() : '';
		if (!lbl || lbl.length > 64) {
			toast(L('请输入 1–64 个字符的令牌名称', 'Enter a token label (1–64 characters)'), 'warn');
			if (labelInp) { try { labelInp.focus(); } catch (e) {} }
			return;
		}
		var scope = (scopeSel && scopeSel.value === 'admin') ? 'admin' : 'read_only';
		var ttlRaw = ttlInp ? Number(ttlInp.value) : 0;
		if (!isFinite(ttlRaw) || ttlRaw < 0 || ttlRaw > 3650) {
			toast(L('有效天数需在 0–3650 之间（0 表示永不过期）', 'TTL days must be between 0 and 3650 (0 = never expires)'), 'warn');
			if (ttlInp) { try { ttlInp.focus(); } catch (e) {} }
			return;
		}
		var payload = { label: lbl, scope: scope };
		var ttlDays = Math.round(ttlRaw);
		if (ttlDays > 0) payload.ttl_days = ttlDays;
		if (createBtn) createBtn.disabled = true;
		apiCreateToken(payload).then(function(res) {
			var secret = res && (res.token || res.secret);
			if (!secret) throw new Error((res && res.error) || L('创建令牌失败', 'Failed to create token'));
			if (labelInp) labelInp.value = '';
			if (ttlInp) ttlInp.value = '0';
			if (bannerEl && valEl) {
				valEl.textContent = String(secret);
				bannerEl.hidden = false;
			}
			toast(L('已创建 API 令牌「' + lbl + '」', 'Created API token "' + lbl + '"'), 'ok');
			return refreshApiTokensList(self);
		}).catch(function(err) {
			toast((err && err.message) || L('创建令牌失败', 'Failed to create token'), 'danger');
		}).finally(function() {
			if (createBtn) createBtn.disabled = false;
		});
	};
	if (createBtn) createBtn.addEventListener('click', doCreate);
	if (labelInp) {
		labelInp.addEventListener('keydown', function(ev) {
			if (ev && ev.key === 'Enter') { ev.preventDefault(); doCreate(); }
		});
	}
	refreshApiTokensList(self);
}

return baseclass.extend({
	/* ======================================================================
	   SECTION 7: SYSTEM (UPDATES, SELF-CHECK, MODULES, STORAGE, BACKUP)
	   ====================================================================== */
	renderSystem: function(silent) {
		var self = this;
		if (!silent) this.bodyEl.innerHTML = zui.skeletonSettingsGridHtml();
		var updPromise = safeCall(callUpdateCheck('0'));
		Promise.all([
			safeCall(zrpc.callSelfCheck()),
			safeCall(callStorageStatus()),
			safeCall(zrpc.callFeaturesGet ? zrpc.callFeaturesGet() : Promise.resolve({})),
			safeCall(zrpc.callCapabilities()),
			safeCall(typeof zrpc.callSysHealth === 'function' ? zrpc.callSysHealth() : Promise.resolve({})),
			safeCall(typeof zrpc.callDoctor === 'function' ? zrpc.callDoctor() : Promise.resolve({}))
		]).then(function(res) {
			if (self._destroyed || self.section !== 'system') return;
			if (res[3] && typeof res[3] === 'object') self.caps = res[3];
			self.sysData = {
				update: (self.sysData && self.sysData.update) || { current: self.currentVersion || '4.6.2' },
				selfcheck: res[0] || {},
				storage: res[1] || null,
				featuresData: res[2] || {},
				health: res[4] || {},
				doctor: res[5] || {}
			};
			self.paintPreservingScroll(silent, function() { self.paintSystem(); });
			updPromise.then(function(upd) {
				if (!upd || typeof upd !== 'object') return;
				if (upd.current) {
					self.currentVersion = String(upd.current);
					var sub = self.byId('zora-settings-sub');
					if (sub) sub.textContent = 'Zora v' + self.currentVersion + ' · OpenWrt';
				}
				if (self.sysData) self.sysData.update = upd;
				if (self.section === 'system' && self.bodyEl) {
					self.updateSystemUpdateCard(upd);
				}
			});
		});
	},

	refreshDoctorStatus: function(btn) {
		var self = this;
		if (typeof zrpc.callDoctor !== 'function') {
			toast(L('doctor RPC 不可用', 'doctor RPC unavailable'), 'warn');
			return Promise.resolve();
		}
		if (btn) btn.disabled = true;
		var capJob = (typeof zrpc.callCapabilities === 'function') ? safeCall(zrpc.callCapabilities()) : Promise.resolve(null);
		return Promise.all([zrpc.callDoctor(), capJob]).then(function(pair) {
			if (self._destroyed || self.section !== 'system') return;
			var res = pair[0], cap = pair[1];
			if (cap && typeof cap === 'object' && Object.keys(cap).length) {
				self.caps = cap;
				var ov = self.ov || (self.opts && self.opts.ov);
				if (ov) {
					ov.capabilities = cap;
					if (typeof ov._applyLiveCapabilities === 'function') ov._applyLiveCapabilities(cap);
				}
			}
			if (self.sysData) self.sysData.doctor = res || {};
			self.paintPreservingScroll(true, function() { self.paintSystem(); });
		}).catch(function(e) {
			if (self._destroyed || self.section !== 'system') return;
			if (self.sysData) self.sysData.doctor = {};
			self.paintPreservingScroll(true, function() { self.paintSystem(); });
			toast((e && e.message) || L('doctor 检测失败', 'doctor check failed'), 'warn');
		});
	},

	handleDbRestoreFileChange: function(dbRestoreFile, dbRestoreChip) {
		var self = this;
		if (!dbRestoreFile || !dbRestoreChip) return Promise.resolve();
		var f = dbRestoreFile.files && dbRestoreFile.files[0];
		if (!f) return Promise.resolve();
		var reset = function() {
			dbRestoreFile.value = '';
			dbRestoreChip.textContent = L('未选择快照文件', 'No snapshot selected');
			dbRestoreChip.classList.remove('has-file');
		};
		var origName = String(f.name || '');
		dbRestoreChip.textContent = origName + ' (' + fmtBytes(f.size) + ')';
		dbRestoreChip.classList.add('has-file');
		var isArchive = /\.(tar\.gz|tgz)$/i.test(origName);
		var kindEl = (typeof document !== 'undefined' && document.getElementById) ? document.getElementById('zora-db-backup-kind') : null;
		var selKind = kindEl ? String(kindEl.value || '').trim().toLowerCase() : '';
		var kind, uploadName, targetLabel;
		if (isArchive) {
			kind = 'all';
			uploadName = 'zora-db-restore.tar.gz';
			targetLabel = L('完整归档快照 (.tar.gz)', 'full .tar.gz archive snapshot');
		} else {
			if (/logs/i.test(origName)) kind = 'logs';
			else if (/history/i.test(origName)) kind = 'history';
			else if (selKind === 'history' || selKind === 'logs') kind = selKind;
			else kind = 'history';
			uploadName = (kind === 'logs') ? 'zora-logs-restore.db' : 'zora-history-restore.db';
			targetLabel = (kind === 'logs') ? 'logs.db' : 'history.db';
		}
		var confirmMsg = L(
			'恢复目标：' + targetLabel + '。将校验完整性并原子替换目标数据库（清理陈旧 -wal/-shm），当前数据会被覆盖且规则将自动重同步（不中断局域网），确定继续？',
			'Restore target: ' + targetLabel + '. Validates integrity and atomically replaces the target database (removing stale -wal/-shm). Current data will be overwritten and rules will be reconciled automatically without interrupting LAN. Continue?'
		);
		return zConfirm(confirmMsg, {
			title: L('恢复 SQLite 快照', 'Restore SQLite Snapshot'),
			confirmText: L('覆盖恢复', 'Restore'),
			danger: true
		}).then(function(ok) {
			if (!ok) { reset(); return; }
			if (typeof zrpc.callBackupRestore !== 'function') {
				toast(L('SQLite 快照恢复 RPC 不可用', 'SQLite snapshot restore RPC unavailable'), 'warn');
				reset();
				return;
			}
			return zrpc.uploadFile('backup', uploadName, f).then(function(upRes) {
				if (upRes && (upRes.ok === false || upRes.success === false))
					throw new Error(upRes.error || L('快照上传失败', 'Snapshot upload failed'));
				return zrpc.callBackupRestore(kind, (upRes && upRes.path) || uploadName);
			}).then(function(res) {
				if (!res || res.success === false || res.ok === false) throw new Error((res && (res.error || res.message)) || L('快照恢复失败', 'Restore failed'));
				var detail = [];
				var where = res.path || res.file || res.snapshot;
				if (where) detail.push(String(where));
				if (res.bytes != null && isFinite(Number(res.bytes)) && Number(res.bytes) > 0) detail.push(fmtBytes(Number(res.bytes)));
				var rec = res.reconciled;
				if (Array.isArray(rec) && rec.length) {
					detail.push(L('已自动重同步: ', 'reconciled: ') + rec.join(', '));
				} else if (rec && typeof rec === 'object') {
					var recParts = [];
					if (rec.nft || rec.block || rec.rules || rec.firewall || rec.zora_block) recParts.push(L('防火墙规则', 'firewall rules'));
					if (rec.dnsmasq || rec.domains || rec.domainblock) recParts.push('dnsmasq');
					if (rec.qos || rec.limit || rec.zora_limit || rec.zora_tag) recParts.push('QoS');
					if (rec.honk) recParts.push('honk');
					if (Array.isArray(rec.actions) && rec.actions.length) recParts = rec.actions.map(String);
					else if (typeof rec.summary === 'string' && rec.summary.trim()) recParts = [rec.summary.trim()];
					else if (!recParts.length) {
						Object.keys(rec).forEach(function(k) {
							if (k !== 'ok' && k !== 'success' && rec[k] === true) recParts.push(k);
						});
					}
					if (recParts.length) detail.push(L('已自动重同步: ', 'reconciled: ') + recParts.join(', '));
					else if (rec.ok !== false && rec.success !== false) detail.push(L('规则与 dnsmasq 已自动重同步（未中断局域网）', 'rules & dnsmasq reconciled without interrupting LAN'));
				} else if (rec === true) {
					detail.push(L('规则与 dnsmasq 已自动重同步（未中断局域网）', 'rules & dnsmasq reconciled without interrupting LAN'));
				} else if (typeof rec === 'string' && rec.trim()) {
					detail.push(L('已自动重同步: ', 'reconciled: ') + rec.trim());
				}
				var msg = L('SQLite 快照已恢复', 'SQLite snapshot restored') + (detail.length ? (' · ' + detail.join(' · ')) : '');
				toast(msg, 'ok');
				var resBox = (typeof document !== 'undefined' && document.getElementById) ? document.getElementById('zora-db-backup-result') : null;
				if (resBox) {
					resBox.hidden = false;
					resBox.innerHTML = '<span class="zora-file-chip has-file mono">' + esc(msg) + '</span>';
				}
				if (!self._destroyed && self.section === 'system') self.renderSystem(true);
			}).catch(function(e) {
				toast(L('快照恢复失败: ', 'Restore failed: ') + ((e && e.message) || L('未知错误', 'Unknown error')), 'danger');
			});
		}).catch(function(e) {
			toast(L('快照恢复失败: ', 'Restore failed: ') + ((e && e.message) || L('未知错误', 'Unknown error')), 'danger');
		}).finally(reset);
	},

	buildDoctorParts: function(doc) {
		var d = (doc && typeof doc === 'object' && !Array.isArray(doc)) ? doc : {};
		var hasData = Object.keys(d).length > 0 && d.success !== false;
		if (d.ok === false) hasData = false;
		if (!hasData) {
			var errText = String(d.error || d.message || d.status || '').trim();
			return {
				available: false,
				tone: 'is-warn',
				summary: L('不可用', 'Unavailable'),
				listHtml: '<div class="zora-muted-note" id="zora-doctor-unavailable">' + esc(errText || L('doctor RPC 暂不可用或返回错误', 'doctor RPC unavailable or returned an error')) + '</div>'
			};
		}
		var checks = Array.isArray(d.checks) ? d.checks : [];
		var findCheck = function(keys) {
			for (var i = 0; i < checks.length; i++) {
				var c = checks[i];
				if (!c || typeof c !== 'object') continue;
				var cid = String(c.id || c.key || c.name || '').toLowerCase();
				if (keys.indexOf(cid) !== -1) return c;
			}
			return null;
		};
		var pick = function(keys) {
			for (var i = 0; i < keys.length; i++) {
				if (d[keys[i]] != null) return d[keys[i]];
			}
			return null;
		};
		var pickOrCheck = function(keys, checkKeys) {
			var v = pick(keys);
			return v != null ? v : (checkKeys ? findCheck(checkKeys) : null);
		};
		var describe = function(v) {
			if (v == null) return { text: L('未报告', 'Not reported'), ok: null };
			if (typeof v === 'boolean') return { text: v ? L('正常', 'OK') : L('异常', 'Issue'), ok: v };
			if (typeof v === 'string') {
				var s = v.trim();
				if (!s) return { text: L('未报告', 'Not reported'), ok: null };
				var low = s.toLowerCase();
				var ok = /^(ok|pass|passed|healthy|true|running|active|enabled|sqlite|tiny|balanced|archive|incremental|wal)/.test(low) ? true : (/^(fail|failed|error|bad|corrupt|false|disabled|missing|off|none)/.test(low) ? false : null);
				return { text: s, ok: ok };
			}
			if (typeof v === 'number') return { text: String(v), ok: null };
			if (Array.isArray(v)) {
				var arrParts = v.map(function(item) {
					if (item == null) return '';
					if (typeof item === 'object') {
						try { return JSON.stringify(item); } catch (e) { return String(item); }
					}
					return String(item);
				}).filter(Boolean);
				return { text: arrParts.length ? arrParts.join(', ') : L('已报告', 'Reported'), ok: null };
			}
			var o = (v && typeof v === 'object') ? v : {};
			var ok2 = (typeof o.ok === 'boolean') ? o.ok : (typeof o.healthy === 'boolean' ? o.healthy : (typeof o.passed === 'boolean' ? o.passed : null));
			var st = String(o.status || o.state || '').trim().toLowerCase();
			if (ok2 == null && st) {
				if (/^(ok|pass|passed|healthy|running|active|enabled)/.test(st)) ok2 = true;
				else if (/^(fail|failed|error|bad|corrupt|disabled|stopped|missing)/.test(st)) ok2 = false;
			}
			var bits = [];
			['status', 'state', 'mode', 'result', 'detail', 'message', 'engine', 'active', 'software', 'hardware', 'tier', 'version', 'reason', 'error', 'path', 'db_path', 'size_bytes', 'bytes', 'wal_bytes'].forEach(function(k) {
				if (o[k] != null && typeof o[k] !== 'object') bits.push((k === 'status' ? '' : k + '=') + String(o[k]));
			});
			if (!bits.length) bits.push(L('已报告', 'Reported'));
			return { text: bits.join(' · '), ok: ok2 };
		};
		var joinVals = function(vals) {
			var out = [], ok = null;
			vals.forEach(function(v) {
				if (v == null) return;
				var r = describe(v);
				if (r.ok === false) ok = false;
				else if (r.ok === true && ok !== false) ok = true;
				if (r.text) out.push(r.text);
			});
			return { text: out.length ? out.join(' · ') : L('未报告', 'Not reported'), ok: ok };
		};
		var describeFlowOffload = function(raw) {
			if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) return describe(raw);
			var ok = (typeof raw.ok === 'boolean') ? raw.ok : (typeof raw.healthy === 'boolean' ? raw.healthy : (typeof raw.passed === 'boolean' ? raw.passed : null));
			var info = (raw.info && typeof raw.info === 'object' && !Array.isArray(raw.info)) ? raw.info : raw;
			var sw = info.software_offload != null ? info.software_offload : (info.software != null ? info.software : raw.software);
			var hw = info.hardware_offload != null ? info.hardware_offload : (info.hardware != null ? info.hardware : raw.hardware);
			var act = info.offload_active != null ? info.offload_active : (info.active != null ? info.active : raw.active);
			if (act != null || sw != null || hw != null) {
				if (ok == null) ok = true;
				var onTxt = function(v) { return v ? L('开', 'on') : L('关', 'off'); };
				var msg = act
					? L('已开启（软件 ' + onTxt(sw) + ' · 硬件 ' + onTxt(hw) + '）', 'Active (software ' + onTxt(sw) + ' · hardware ' + onTxt(hw) + ')')
					: L('未开启（软件关 · 硬件关）', 'Off (software off · hardware off)');
				return { text: msg, ok: ok };
			}
			return describe(raw);
		};
		var describeCollectors = function() {
			var ctVal = pickOrCheck(['ctnetlink', 'ct_netlink'], ['ctnetlink']);
			var ebpfVal = pickOrCheck(['ebpf', 'ebpf_stats', 'ebpf_active'], ['ebpf', 'ebpf_stats']);
			if (ctVal != null || ebpfVal != null) return joinVals([ctVal, ebpfVal]);
			var tel = pickOrCheck(['telemetry_collectors', 'collectors'], ['telemetry_collectors', 'collectors']);
			if (tel == null || typeof tel !== 'object' || Array.isArray(tel)) return describe(tel);
			var ok = (typeof tel.ok === 'boolean') ? tel.ok : (typeof tel.healthy === 'boolean' ? tel.healthy : null);
			var info = (tel.info && typeof tel.info === 'object' && !Array.isArray(tel.info)) ? tel.info : tel;
			var ctSrc = info.conntrack_source != null ? info.conntrack_source : tel.conntrack_source;
			var ebpfAct = info.ebpf_active != null ? info.ebpf_active : tel.ebpf_active;
			var bits = [];
			if (ctSrc != null && String(ctSrc).trim()) bits.push(String(ctSrc).trim() + L(' 连接跟踪', ' conntrack'));
			if (ebpfAct != null) bits.push('eBPF ' + (ebpfAct ? L('运行中', 'active') : L('未启用', 'inactive')));
			if (bits.length) return { text: bits.join(' · '), ok: ok };
			return describe(tel);
		};
		var describeDbCheck = function(raw, labelZh, labelEn) {
			if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) return describe(raw);
			var ok = (typeof raw.ok === 'boolean') ? raw.ok : (typeof raw.healthy === 'boolean' ? raw.healthy : null);
			var p = raw.path || raw.db_path || (raw.info && (raw.info.path || raw.info.db_path)) || '';
			var det = String(raw.detail || raw.message || '').trim();
			if (ok === true && (!det || /quick_check\s*ok/i.test(det))) {
				return { text: L(labelZh + '完整性正常', labelEn + ' integrity OK'), ok: true, title: p ? String(p) : '' };
			}
			var r = describe(raw);
			r.title = p ? String(p) : '';
			return r;
		};
		var describeProxyCore = function(raw) {
			if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) return describe(raw);
			var ok = (typeof raw.ok === 'boolean') ? raw.ok : (typeof raw.healthy === 'boolean' ? raw.healthy : null);
			var eng = raw.engine || (raw.info && raw.info.engine) || '';
			if (eng && String(eng).trim()) {
				return { text: (ok === false ? L('异常：', 'Issue: ') : L('运行中：', 'Running: ')) + String(eng).trim(), ok: ok };
			}
			return describe(raw);
		};
		var describeStorageTier = function() {
			var direct = pickOrCheck(['storage_tier', 'tier', 'history_tier'], ['storage_tier', 'tier']);
			if (direct != null) return describe(direct);
			var res = pickOrCheck(['resources'], ['resources']);
			if (res == null || typeof res !== 'object' || Array.isArray(res)) return describe(res);
			var ok = (typeof res.ok === 'boolean') ? res.ok : (typeof res.healthy === 'boolean' ? res.healthy : null);
			var info = (res.info && typeof res.info === 'object' && !Array.isArray(res.info)) ? res.info : res;
			var tier = info.storage_tier != null ? info.storage_tier : (info.tier != null ? info.tier : (res.storage_tier != null ? res.storage_tier : res.tier));
			var memMb = info.mem_total_mb != null ? info.mem_total_mb : res.mem_total_mb;
			var memKb = info.mem_total_kb != null ? info.mem_total_kb : res.mem_total_kb;
			var availKb = info.mem_avail_kb != null ? info.mem_avail_kb : res.mem_avail_kb;
			var fmtMem = function(mb) { return mb >= 1024 ? ((mb / 1024).toFixed(1) + ' GB') : (Math.round(mb) + ' MB'); };
			var bits = [];
			if (tier != null && String(tier).trim()) {
				var tk = String(tier).trim().toLowerCase();
				var tLabel = tk === 'tiny' ? L('轻量档', 'Tiny') : (tk === 'balanced' ? L('均衡档', 'Balanced') : (tk === 'archive' ? L('归档档', 'Archive') : String(tier).trim()));
				bits.push(tLabel);
			}
			if (memMb != null && isFinite(Number(memMb))) bits.push(L('内存 ', 'RAM ') + fmtMem(Number(memMb)));
			else if (memKb != null && isFinite(Number(memKb))) {
				var totMb = Number(memKb) / 1024;
				if (availKb != null && isFinite(Number(availKb))) bits.push(L('可用内存 ', 'RAM free ') + fmtMem(Number(availKb) / 1024) + ' / ' + fmtMem(totMb));
				else bits.push(L('内存 ', 'RAM ') + fmtMem(totMb));
			}
			if (bits.length) {
				if (ok == null && tier != null) ok = /^(tiny|balanced|archive)/.test(String(tier).trim().toLowerCase()) ? true : null;
				return { text: bits.join(' · '), ok: ok };
			}
			return describe(res);
		};
		var sqliteInfo = pickOrCheck(['sqlite', 'history_db'], ['sqlite', 'history_db']);
		var walVal = (sqliteInfo && typeof sqliteInfo === 'object') ? (sqliteInfo.wal != null ? sqliteInfo.wal : (sqliteInfo.wal_check != null ? sqliteInfo.wal_check : sqliteInfo.wal_ok)) : null;
		var qcVal = (sqliteInfo && typeof sqliteInfo === 'object') ? (sqliteInfo.quick_check != null ? sqliteInfo.quick_check : (sqliteInfo.quick_check_ok != null ? sqliteInfo.quick_check_ok : sqliteInfo.integrity)) : null;
		if (walVal == null) walVal = pickOrCheck(['wal', 'wal_check'], ['wal', 'wal_check']);
		if (qcVal == null) qcVal = pickOrCheck(['quick_check', 'quick_check_ok'], ['quick_check', 'quick_check_ok']);
		var walRowVal = (walVal != null || qcVal != null) ? joinVals([walVal, qcVal]) : describeDbCheck(sqliteInfo, '历史库', 'History DB');
		var rows = [
			{ id: 'wal_quick_check', label: L('历史库 (WAL / quick_check)', 'History DB (WAL / quick_check)'), val: walRowVal },
			{ id: 'logs_db', label: L('日志库 (logs.db)', 'Logs DB (logs.db)'), val: describeDbCheck(pickOrCheck(['logs_db', 'logsDb'], ['logs_db', 'logsdb', 'logs_quick_check']), '日志库', 'Logs DB') },
			{ id: 'flow_offloading', label: L('硬件/软件转发加速', 'Flow Offloading'), val: describeFlowOffload(pickOrCheck(['flow_offloading', 'flow_offload', 'offload'], ['flow_offloading', 'flow_offload', 'offload'])) },
			{ id: 'ctnetlink_ebpf', label: L('采集引擎 (ctnetlink / eBPF)', 'Collectors (ctnetlink / eBPF)'), val: describeCollectors() },
			{ id: 'proxy_core', label: L('代理内核', 'Proxy Core'), val: describeProxyCore(pickOrCheck(['proxy_core', 'proxy', 'proxy_engine', 'proxyengine'], ['proxy_core', 'proxy', 'proxyengine'])) },
			{ id: 'storage_tier', label: L('存储档位与内存', 'Storage Tier & RAM'), val: describeStorageTier() }
		];
		var modsCheck = pickOrCheck(['modules'], ['modules']);
		if (modsCheck && typeof modsCheck === 'object') {
			var mi = (modsCheck.info && typeof modsCheck.info === 'object') ? modsCheck.info : modsCheck;
			var l1n = Number(mi.l1_count || 0), l2n = Number(mi.l2_count || 0), trip = Number(mi.circuit_open || 0);
			rows.push({
				id: 'modules',
				label: L('扩展模块', 'Modules'),
				val: {
					text: L('内置 ' + l1n + ' · 外部 ' + l2n + (trip ? (' · 熔断 ' + trip) : ''), l1n + ' built-in · ' + l2n + ' external' + (trip ? (' · ' + trip + ' tripped') : '')),
					ok: typeof modsCheck.ok === 'boolean' ? modsCheck.ok : (trip === 0)
				}
			});
		}
		var okCount = 0, badCount = 0, unknownCount = 0;
		var rowsHtml = rows.map(function(r) {
			var ok = r.val.ok;
			if (ok === true) okCount++; else if (ok === false) badCount++; else unknownCount++;
			var cls = ok === true ? 'is-ok' : (ok === false ? 'is-bad' : 'is-opt');
			var pill = ok === true ? L('正常', 'OK') : (ok === false ? L('异常', 'Issue') : L('未报告', 'N/A'));
			var mark = ok === true ? '✓' : (ok === false ? '✗' : '–');
			var dotCls = ok === true ? 'is-ok' : (ok === false ? 'is-danger' : 'is-muted');
			var titleAttr = r.val.title ? (' title="' + esc(r.val.title) + '"') : '';
			return '<div class="zora-check-item ' + cls + '" data-doctor-check="' + esc(r.id) + '"' + titleAttr + ' style="padding:8px 11px;">' +
				'<div class="zora-check-left"><span class="zora-check-mark">' + mark + '</span><div><div class="zora-check-name">' + esc(r.label) + '</div><div class="zora-check-detail">' + esc(r.val.text) + '</div></div></div>' +
				'<span class="z-status ' + dotCls + '"><span class="z-status-dot" aria-hidden="true"></span><span>' + esc(pill) + '</span></span></div>';
		}).join('');
		return {
			available: true,
			tone: badCount ? 'is-danger' : (unknownCount ? 'is-muted' : 'is-ok'),
			summary: badCount ? L(badCount + ' 项异常', badCount + ' issue' + (badCount === 1 ? '' : 's')) : (unknownCount ? L(unknownCount + ' 项未报告', unknownCount + ' not reported') : L('全部正常', 'Healthy')),
			listHtml: '<div class="zora-check-grid">' + rowsHtml + '</div>'
		};
	},

	updateSystemUpdateCard: function(upd) {
		if (!upd || typeof upd !== 'object') return;
		var verEl = this.byId('zora-upd-cur-ver');
		if (verEl && upd.current) verEl.textContent = 'v' + upd.current;
		var badgeEl = this.byId('zora-upd-badge');
		if (badgeEl) {
			var b = this.renderUpdateStatusBadge(upd);
			var bTone = b.cls || 'is-muted';
			badgeEl.className = 'z-status ' + bTone;
			badgeEl.innerHTML = '<span class="z-status-dot" aria-hidden="true"></span><span>' + esc(b.text) + '</span>';
		}
		var canUpdate = !!(upd.has_update && upd.latest);
		var applyBtn = this.byId('zora-upd-apply');
		if (applyBtn) {
			applyBtn.disabled = !canUpdate;
			applyBtn.dataset.version = upd.latest ? String(upd.latest) : '';
		}
		var checkedEl = this.byId('zora-upd-checked');
		if (checkedEl) {
			checkedEl.textContent = L('上次检查', 'Last checked') + ': ' + (upd.checked_at ? fmtTime(upd.checked_at) : L('从未', 'Never')) +
				(canUpdate ? (' · ' + L('最新', 'Latest') + ': v' + upd.latest) : '');
		}
	},

	buildStorageParts: function(st) {
		var items = (st && Array.isArray(st.items)) ? st.items : null;
		if (!items) {
			return {
				summary: L('暂不可用', 'Unavailable'),
				listHtml: '<div class="zora-muted-note">' + esc(L('当前固件暂不支持存储占用统计查询', 'Storage usage breakdown is unavailable on this firmware')) + '</div>'
			};
		}
		var calcFlash = 0;
		var calcTmpfs = 0;
		var getLocKind = function(it) {
			if (!it) return 'flash';
			var loc = String(it.location || it.storage || it.medium || '').toLowerCase();
			if (loc === 'flash+tmpfs' || loc === 'hybrid') return 'hybrid';
			if (it.is_tmpfs === true || it.tmpfs === true || loc === 'tmpfs' || loc === 'ram' || loc === 'memory') return 'tmpfs';
			if (typeof it.path === 'string' && it.path.indexOf('/tmp/') === 0) return 'tmpfs';
			return 'flash';
		};
		items.forEach(function(it) {
			if (!it) return;
			if (it.flash_bytes != null || it.tmpfs_bytes != null) {
				calcFlash += Number(it.flash_bytes || 0) || 0;
				calcTmpfs += Number(it.tmpfs_bytes || 0) || 0;
				return;
			}
			var b = Number(it.bytes != null ? it.bytes : (it.size || 0)) || 0;
			if (getLocKind(it) === 'tmpfs') calcTmpfs += b;
			else calcFlash += b;
		});
		var flashTotal = (st.flash_total_bytes != null) ? (Number(st.flash_total_bytes) || 0)
			: ((st.flash_bytes != null) ? (Number(st.flash_bytes) || 0) : calcFlash);
		var tmpfsTotal = (st.tmpfs_total_bytes != null) ? (Number(st.tmpfs_total_bytes) || 0)
			: ((st.tmpfs_bytes != null) ? (Number(st.tmpfs_bytes) || 0) : ((st.ram_bytes != null) ? (Number(st.ram_bytes) || 0) : calcTmpfs));
		var summary = L('闪存 ', 'Flash ') + fmtBytes(flashTotal) + ' · ' + L('内存 ', 'RAM ') + fmtBytes(tmpfsTotal);

		if (!items.length) {
			return {
				summary: summary,
				listHtml: '<div class="zora-muted-note">' + esc(L('当前暂无可清理的存储项', 'No storage data items found')) + '</div>'
			};
		}

		var isEn = zi18n.isEn();
		var localizeRetention = function(raw) {
			var s = String(raw || '').trim();
			if (!s || isEn) return s;
			if (/^obsolete$/i.test(s)) return '旧版遗留';
			return s
				.replace(/^(\d+)d\s+rolling$/i, '滚动保留 $1 天')
				.replace(/^(\d+)d\s+daily\s*\+\s*total$/i, '$1 天日明细 + 累计')
				.replace(/^rolling\s*(≤\s*\d+\s*KB)$/i, '滚动 $1')
				.replace(/(\d+)d\s+hourly\s*\+\s*(\d+)\s+recent/i, '$1 天小时统计 + $2 条近期')
				.replace(/(\d+)h\s+slots/i, '$1h 时段')
				.replace(/(\d+)\s+events/i, '$1 条事件')
				.replace(/(\d+)d\s+offline/i, '$1 天离线')
				.replace(/(\d+)\s+rows\b/gi, '$1 条')
				.replace(/\brows\b/gi, '条')
				.replace(/\blines\b/gi, '条');
		};
		var renderRow = function(it) {
			var target = String(it.id || it.target || it.key || '');
			var meta = getStorageItemMeta(target);
			var rawLabel = isEn
				? (it.label_en || it.name_en || it.label || it.name || '')
				: (it.label_zh || it.name_zh || it.label || it.name || '');
			var name = (meta && meta.name) || rawLabel || target || '-';
			var locKind = getLocKind(it);
			var isTmpfs = (locKind === 'tmpfs');
			var locLabel = locKind === 'tmpfs' ? L('内存', 'RAM') : (locKind === 'hybrid' ? L('闪存+内存', 'Flash+RAM') : L('闪存', 'Flash'));
			var descSub = (meta && meta.desc) || (isEn ? (it.desc_en || it.desc || '') : (it.desc_zh || it.desc || ''));
			var rawRet = isEn ? (it.retention_en || it.retention || '') : (it.retention_zh || it.retention || '');
			var retTag = localizeRetention(rawRet);
			var rowTag = '';
			if (it.rows != null && isFinite(Number(it.rows))) {
				var rCnt = fmtNum(Number(it.rows));
				var rMax = (it.max_rows != null && isFinite(Number(it.max_rows))) ? (' / ' + fmtNum(Number(it.max_rows))) : '';
				rowTag = rCnt + rMax + L(' 条', ' rows');
			}
			var metaTag = rowTag && retTag && retTag.indexOf(String(it.rows)) === -1 ? (rowTag + ' · ' + retTag) : (rowTag || retTag);
			var sub = descSub || metaTag;
			var sz = Number(it.bytes != null ? it.bytes : (it.size || 0)) || 0;
			var pathTip = it.path ? String(it.path) : (Array.isArray(it.files) && it.files.length ? it.files.map(function(f) { return typeof f === 'string' ? f : (f && f.path ? f.path : ''); }).filter(Boolean).join(', ') : '');
			var canClean = it.cleanable !== false && !!target;
			return '<div class="zora-storage-row"' + (pathTip ? (' title="' + esc(pathTip) + '"') : '') + '>' +
				'<div class="zora-storage-info">' +
					'<div class="zora-storage-head">' +
						'<span class="zora-storage-name">' + esc(name) + '</span>' +
						'<span class="zora-storage-loc' + (isTmpfs ? ' is-tmpfs' : '') + '">' + esc(locLabel) + '</span>' +
						(metaTag && descSub ? '<span class="zora-muted-note mono" style="font-size:11px;">' + esc(metaTag) + '</span>' : '') +
					'</div>' +
					(sub ? '<span class="zora-storage-sub">' + esc(sub) + '</span>' : '') +
				'</div>' +
				'<div class="zora-storage-right">' +
					'<span class="zora-storage-size">' + esc(fmtBytes(sz)) + '</span>' +
					'<button type="button" class="btn-ghost is-xs is-danger-txt" data-st-clean="' + esc(target) + '" data-st-name="' + esc(name) + '"' + (canClean ? '' : ' disabled') + '>' + esc(L('清理', 'Clear')) + '</button>' +
				'</div>' +
			'</div>';
		};

		if (st.sqlite_only) {
			var canonOf = function(it) {
				var raw = String((it && (it.id || it.target || it.key)) || '').toLowerCase();
				return STORAGE_ALIASES[raw] || raw;
			};
			var bytesOf = function(it) {
				return Number(it && (it.bytes != null ? it.bytes : (it.size || 0))) || 0;
			};
			var byCanon = Object.create(null);
			var rest = [];
			items.forEach(function(it) {
				if (!it) return;
				var c = canonOf(it);
				if (!byCanon[c]) byCanon[c] = it;
				else rest.push(it);
			});
			var primary = [];
			var secondary = [];
			var picked = Object.create(null);
			var takePrimary = function(c) {
				if (byCanon[c] && !picked[c]) {
					picked[c] = true;
					primary.push(byCanon[c]);
				}
			};
			takePrimary('history_db');
			takePrimary('logs_db');
			if (byCanon.timeslice_archive) {
				var tsa = byCanon.timeslice_archive;
				var tsaDays = Number(tsa.days != null ? tsa.days : (tsa.retention_days || 0)) || 0;
				if (bytesOf(tsa) > 0 || tsaDays > 0) takePrimary('timeslice_archive');
			}
			if (byCanon.legacy && bytesOf(byCanon.legacy) > 0) {
				takePrimary('legacy');
			}
			var secOrder = ['wan_pulse', 'dnshits', 'sec', 'timeslice_archive', 'traffic', 'apps', 'ledger', 'presence', 'dns_log', 'flow_log', 'evlog'];
			secOrder.forEach(function(c) {
				if (byCanon[c] && !picked[c]) {
					picked[c] = true;
					secondary.push(byCanon[c]);
				}
			});
			items.forEach(function(it) {
				if (!it) return;
				var c = canonOf(it);
				if (!picked[c]) {
					picked[c] = true;
					secondary.push(it);
				}
			});
			rest.forEach(function(it) { secondary.push(it); });

			var secBytes = 0;
			secondary.forEach(function(it) {
				if (canonOf(it) === 'ledger') return;
				if (it.flash_bytes != null || it.tmpfs_bytes != null) {
					secBytes += (Number(it.flash_bytes || 0) || 0) + (Number(it.tmpfs_bytes || 0) || 0);
				} else {
					secBytes += bytesOf(it);
				}
			});
			var detailsHtml = secondary.length ? (
				'<details class="zora-storage-details" id="zora-storage-details">' +
					'<summary class="zora-storage-details-sum">' +
						'<span class="zora-storage-details-left">' +
							'<span class="zora-storage-details-chev" aria-hidden="true">▸</span>' +
							'<span class="zora-storage-details-title">' + esc(L('专项日志与实时内存缓存 (tmpfs)', 'Specialized Logs & Live RAM Cache (tmpfs)')) + '</span>' +
							'<span class="zora-storage-loc">' + esc(L(secondary.length + ' 项', secondary.length + ' items')) + '</span>' +
						'</span>' +
						'<span class="zora-storage-size">' + esc(fmtBytes(secBytes)) + '</span>' +
					'</summary>' +
					'<div class="zora-storage-details-body">' + secondary.map(renderRow).join('') + '</div>' +
				'</details>'
			) : '';
			return {
				summary: summary,
				listHtml: '<div class="zora-storage-list">' + primary.map(renderRow).join('') + detailsHtml + '</div>'
			};
		}

		var rowsHtml = items.map(renderRow).join('');

		return {
			summary: summary,
			listHtml: '<div class="zora-storage-list">' + rowsHtml + '</div>'
		};
	},

	bindStorageHandlers: function() {
		var self = this;
		var wrap = document.getElementById('zora-storage-body');
		if (!wrap) return;
		wrap.querySelectorAll('[data-st-clean]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var target = btn.getAttribute('data-st-clean') || '';
				var label = btn.getAttribute('data-st-name') || target;
				if (!target) return;
				zConfirm(L('确认清理「' + label + '」存储数据？此操作不可撤销，不会影响任何配置与规则。', 'Clear stored data for "' + label + '"? This cannot be undone; configs and rules are preserved.'), {
					title: L('清理存储数据', 'Clear Stored Data'),
					confirmText: L('确认清理', 'Clear'),
					danger: true
				}).then(function(ok) {
					if (!ok) return;
					btn.disabled = true;
					return callStorageClean(target).then(function() {
						toast(L('已清理「' + label + '」', 'Cleared "' + label + '"'), 'ok');
						return self.refreshStorageCard();
					}).catch(function(e) {
						btn.disabled = false;
						toast(e.message || L('清理失败', 'Cleanup failed'), 'danger');
					});
				});
			});
		});
	},

	refreshStorageCard: function() {
		var self = this;
		return safeCall(callStorageStatus()).then(function(st) {
			if (self.section !== 'system') return;
			if (self.sysData) self.sysData.storage = st || null;
			var parts = self.buildStorageParts(st || null);
			var sumEl = document.getElementById('zora-storage-summary');
			var bodyEl = document.getElementById('zora-storage-body');
			if (sumEl) sumEl.textContent = parts.summary;
			if (bodyEl) {
				bodyEl.innerHTML = parts.listHtml;
				self.bindStorageHandlers();
			}
			if (typeof self._syncTs1mEst === 'function') self._syncTs1mEst();
		});
	},

	renderUpdateStatusBadge: function(upd) {
		if (upd && upd.has_update) {
			return {
				cls: 'is-warn',
				text: L('发现新版本 v' + upd.latest, 'Update v' + upd.latest + ' available')
			};
		}
		if (upd && upd.status === 'up_to_date') {
			return { cls: 'is-ok', text: L('已是最新', 'Up to date') };
		}
		if (upd && upd.status === 'no_release') {
			return { cls: '', text: L('暂无发布版本', 'No release published') };
		}
		if (upd && upd.status === 'offline') {
			return {
				cls: 'is-danger',
				text: L('检查失败: ' + (upd.error || '离线'), 'Check failed: ' + (upd.error || 'offline'))
			};
		}
		return { cls: '', text: L('尚未检查', 'Not checked') };
	},

	paintSystem: function() {
		var self = this;
		var s = this.sysData || {};
		var upd = s.update || {};
		var updBadge = this.renderUpdateStatusBadge(upd);
		var curVer = upd.current || this.currentVersion || '4.6.2';
		var canUpdate = !!(upd.has_update && upd.latest);
		var updBody = (typeof upd.body === 'string') ? upd.body.trim() : '';
		var notesVer = String(upd.latest || curVer).replace(/^[vV]/, '');
		var updNotesHtml = '';
		if (updBody) {
			var mdHtml = (window.ZoraShell && typeof window.ZoraShell.renderMarkdown === 'function')
				? window.ZoraShell.renderMarkdown(updBody)
				: esc(updBody);
			updNotesHtml =
				'<div style="display:flex;flex-direction:column;gap:6px;">' +
					'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
						'<span class="zora-field-label" style="margin:0;">' + esc(L('更新日志', 'Release Notes')) + '</span>' +
						'<span class="z-tag is-mono mono">v' + esc(notesVer) + '</span>' +
					'</div>' +
					'<div class="zora-upd-notes zora-md">' + mdHtml + '</div>' +
				'</div>';
		}

		var sc = s.selfcheck || {};
		var checks = sc.checks || [];
		var checkNames = getCheckNames();
		var scCaps = this.getCaps();
		var ebpfTone = (scCaps && scCaps.ebpf && scCaps.ebpf.active) ? 'is-ok' : 'is-warn';
		var ebpfPillHtml = (scCaps && scCaps.ebpf)
			? ('<span class="z-status ' + ebpfTone + '"><span class="z-status-dot" aria-hidden="true"></span><span>' + esc(scCaps.ebpf.active ? L('CO-RE eBPF 已激活', 'CO-RE eBPF Active') : L('eBPF 回退模式', 'eBPF Fallback')) + '</span></span>')
			: '';
		var storageParts = this.buildStorageParts(s.storage || null);
		var doctorParts = this.buildDoctorParts(s.doctor || {});
		var doctorTone = doctorParts.tone || (doctorParts.available ? 'is-muted' : 'is-warn');
		var doctorCardHtml =
			'<article class="bento-card zora-set-card" id="zora-doctor-card" style="grid-column:1/-1;">' +
				'<div class="card-head">' +
					'<div style="min-width:0;flex:1;"><div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;"><h2 class="card-title">' + esc(L('系统诊断 (doctor)', 'System Doctor')) + '</h2><span class="z-status ' + doctorTone + '"><span class="z-status-dot" aria-hidden="true"></span><span>' + esc(doctorParts.summary) + '</span></span></div><p class="zora-card-desc">' + esc(L('SQLite WAL/quick_check、logs.db、Flow Offloading、ctnetlink/eBPF、代理内核与存储层级', 'SQLite WAL/quick_check, logs.db, Flow Offloading, ctnetlink/eBPF, proxy core and storage tier')) + '</p></div>' +
					'<div class="zora-btn-row"><button type="button" class="btn-tactile" id="zora-doctor-refresh">' + esc(L('重新检测', 'Refresh')) + '</button></div>' +
				'</div>' +
				doctorParts.listHtml +
			'</article>';

		var updTone = updBadge.cls || 'is-muted';
		var updateCardHtml =
			'<article class="bento-card zora-set-card" id="zora-sys-updates-card">' +
				'<div class="card-head" style="margin-bottom:10px;">' +
					'<div style="min-width:0;flex:1;">' +
						'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
							'<h2 class="card-title">' + esc(L('版本更新', 'Updates')) + '</h2>' +
							'<span class="z-status ' + updTone + '" id="zora-upd-badge"><span class="z-status-dot" aria-hidden="true"></span><span>' + esc(updBadge.text) + '</span></span>' +
						'</div>' +
						'<p class="zora-card-desc">' + esc(L('SHA-256 校验原地热更新，保留 /etc/zora 配置', 'SHA-256 verified hot update preserving /etc/zora config')) + '</p>' +
					'</div>' +
					'<div class="zora-btn-row">' +
						'<button type="button" class="btn-tactile" id="zora-upd-check">' + esc(L('检查更新', 'Check Updates')) + '</button>' +
						'<button type="button" class="btn-tactile is-primary" id="zora-upd-apply" data-version="' + esc(upd.latest || '') + '" ' + (canUpdate ? '' : 'disabled') + '>' + esc(L('立即更新', 'Update Now')) + '</button>' +
					'</div>' +
				'</div>' +
				'<div class="zora-set-stack">' +
					'<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;font-size:var(--fs-sm);">' +
						'<span style="color:var(--ink-secondary);font-weight:600;">' + esc(L('当前版本', 'Installed Version')) + ': <span class="mono" id="zora-upd-cur-ver" style="color:var(--ink-primary);">v' + esc(curVer) + '</span></span>' +
						'<span class="zora-muted-note mono" id="zora-upd-checked">' + esc(L('上次检查', 'Last checked')) + ': ' + (upd.checked_at ? fmtTime(upd.checked_at) : esc(L('从未', 'Never'))) + (upd.has_update && upd.latest ? (' · ' + esc(L('最新', 'Latest')) + ': v' + esc(upd.latest)) : '') + '</span>' +
					'</div>' +
					updNotesHtml +
					'<div id="zora-upd-progress" class="zora-muted-note mono" hidden></div>' +
				'</div>' +
			'</article>';

		var backupCardHtml =
			'<article class="bento-card zora-set-card" id="zora-sys-backup-card">' +
				'<div class="card-head">' +
					'<div><h2 class="card-title">' + esc(L('配置备份', 'Backup')) + '</h2><p class="zora-card-desc">' + esc(L('JSON 仅备份规则、分组、别名、图标、策略与界面偏好（不含历史流量/日志及运行期 IP 缓存）；如需迁移流量历史与应用/连接日志，请配合下方 SQLite 在线快照', 'JSON backs up rules, groups, aliases, icons, policies, and UI preferences only (no traffic history, logs, or runtime IP cache); pair with the SQLite snapshot below to migrate history and logs')) + '</p></div>' +
					'<button type="button" class="btn-tactile" id="zora-bk-export" style="flex-shrink:0;">' + esc(L('导出 JSON 备份', 'Export JSON Backup')) + '</button>' +
				'</div>' +
				'<div class="zora-set-stack">' +
					'<div class="zora-field-label" style="margin-bottom:0;">' + esc(L('从备份恢复', 'Import & Restore')) + '</div>' +
					'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
						'<label class="btn-tactile zora-file-label">' +
							'<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>' +
							'<span>' + esc(L('选择 .json 备份…', 'Choose .json backup…')) + '</span>' +
							'<input type="file" id="zora-bk-file" accept=".json,application/json" hidden>' +
						'</label>' +
						'<span class="zora-file-chip mono" id="zora-bk-file-chip">' + esc(L('未选择备份文件', 'No backup file selected')) + '</span>' +
					'</div>' +
					'<textarea class="zora-textarea mono" id="zora-bk-text" style="margin-top:0;" placeholder="' + esc(L('或在此粘贴备份 JSON 文本后点击「恢复配置」', 'Or paste backup JSON text here and click Restore')) + '"></textarea>' +
					'<div class="zora-btn-row"><button type="button" class="btn-tactile is-primary" id="zora-bk-import-txt">' + esc(L('恢复配置', 'Restore')) + '</button></div>' +
					'<div class="zora-drawer-sec is-divided" id="zora-db-backup-box" style="gap:8px;">' +
						'<div class="zora-field-label" style="margin:0;">' + esc(L('SQLite 在线快照 (VACUUM INTO)', 'SQLite Online Snapshot (VACUUM INTO)')) + '</div>' +
						'<p class="zora-muted-note" style="margin:0;">' + esc(L('SQLite 快照备份的是长期流量历史（history.db）与 DNS/连接/事件日志（logs.db），与上方 JSON 配置备份互补；使用 VACUUM INTO 生成事务一致的快照（绝不直接复制 WAL 文件），支持单库 .db 或完整 .tar.gz，恢复前校验完整性并清理陈旧 -wal/-shm', 'SQLite snapshots back up traffic history (history.db) and DNS/flow/event logs (logs.db), complementing the JSON config backup above; uses VACUUM INTO for a transactionally consistent snapshot, accepts .db or .tar.gz bundles, validates integrity and removes stale -wal/-shm on restore')) + '</p>' +
						'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
							'<select class="zora-select" id="zora-db-backup-kind" style="width:auto;min-width:120px;" aria-label="' + esc(L('数据库目标', 'Database Target')) + '">' +
								'<option value="all">' + esc(L('全部数据库', 'All Databases')) + '</option>' +
								'<option value="history">history.db</option>' +
								'<option value="logs">logs.db</option>' +
							'</select>' +
							'<button type="button" class="btn-tactile" id="zora-db-backup-create">' + esc(L('创建快照', 'Create Snapshot')) + '</button>' +
							'<span class="zora-db-backup-result" id="zora-db-backup-result" hidden></span>' +
						'</div>' +
						'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
							'<label class="btn-tactile zora-file-label">' +
								'<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>' +
								'<span>' + esc(L('选择快照 (.db / .tar.gz)…', 'Choose snapshot (.db / .tar.gz)…')) + '</span>' +
								'<input type="file" id="zora-db-restore-file" accept=".db,.sqlite,.sqlite3,.tar.gz,application/gzip,application/octet-stream" hidden>' +
							'</label>' +
							'<span class="zora-file-chip mono" id="zora-db-restore-chip">' + esc(L('未选择快照文件', 'No snapshot selected')) + '</span>' +
						'</div>' +
						'<div id="zora-db-backup-list" style="display:flex;flex-direction:column;margin-top:2px;" hidden></div>' +
					'</div>' +
				'</div>' +
			'</article>';

		var scTone = sc.ok ? 'is-ok' : 'is-warn';
		this.bodyEl.innerHTML =
			'<div class="zora-settings-grid">' +
				/* Row 1 (Full Width): Self-Check (3-col on wide desktop >= 1100px, 2-col 760-1099px, 1-col < 760px) */
				'<article class="bento-card zora-set-card" id="zora-sys-selfcheck-card" style="grid-column:1 / -1;">' +
					'<div class="card-head">' +
						'<div><div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;"><h2 class="card-title">' + esc(L('健康自检', 'Self-Check')) + '</h2><span class="z-tag is-mono mono tabular">' + checks.length + '</span>' + ebpfPillHtml + '</div><p class="zora-card-desc">' + esc(L('内核集合、规则链与关键依赖巡检', 'Kernel sets, nftables chains, and dependency checks')) + '</p></div>' +
						'<div class="zora-btn-row">' +
							'<span class="z-status ' + scTone + '"><span class="z-status-dot" aria-hidden="true"></span><span>' + esc(sc.ok ? L('全部正常', 'Healthy') : L('存在异常', 'Attention')) + '</span></span>' +
							'<button type="button" class="btn-tactile" id="zora-sc-sync">' + esc(L('内核同步', 'Sync')) + '</button>' +
						'</div>' +
					'</div>' +
					'<div class="zora-check-grid">' +
						checks.map(function(c) {
							var isOptMissing = !!(c.optional && c.installed === false);
							var ok = !!c.ok;
							var itemCls = isOptMissing ? 'is-opt' : (ok ? 'is-ok' : 'is-bad');
							var markSvg = isOptMissing
								? '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><line x1="8.5" y1="12" x2="15.5" y2="12"/></svg>'
								: (ok
									? '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>'
									: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>');
							var detailTxt = isOptMissing
								? L('未安装（可选）', 'Not installed (optional)')
								: (zrpc.stripEmoji(c.detail) || '');
							return '<div class="zora-check-item ' + itemCls + '" style="padding:8px 11px;">' +
								'<div class="zora-check-left">' +
									'<span class="zora-check-mark">' + markSvg + '</span>' +
									'<div>' +
										'<div class="zora-check-name">' + esc(checkNames[c.id] || c.id) + '</div>' +
										'<div class="zora-check-detail mono">' + esc(detailTxt) + (!isOptMissing && c.hint && !ok ? (' · ' + esc(zrpc.stripEmoji(c.hint))) : '') + '</div>' +
									'</div>' +
								'</div>' +
								(!isOptMissing && !ok && FIXABLE_CHECKS[c.id] ? '<button type="button" class="btn-tactile is-primary" data-sc-fix="' + esc(c.id) + '">' + esc(L('修复', 'Fix')) + '</button>' : '') +
							'</div>';
						}).join('') +
					'</div>' +
				'</article>' +
				doctorCardHtml +

				/* Row 2 Left Column: Plug-and-Play Modules + Probe Targets */
				'<div class="zora-settings-stack">' +
					'<article class="bento-card zora-set-card" id="zora-sys-features-card">' +
						(function() {
							var fd = s.featuresData || {};
							var ft = fd.features || {};
							var prof = fd.profile || ft.profile || 'light';
							var memMb = Number(fd.mem_total_mb) || 0;
							var items = [
								{ k: 'adblock',   t: L('DNS 广告防护', 'DNS AdBlock'),   d: L('dnsmasq servers-file 泛子域拦截、临时暂停与域名放行白名单（关闭后将停止 DNS 雷达命中计数）', 'Suffix blocking via dnsmasq servers-file with snooze & allowlist (disabling stops DNS Radar hit counters)') },
								{ k: 'feeds',     t: L('规则订阅刷新', 'Filter Feeds'),  d: L('定时拉取 IP / AdBlock / Geosite / AppID 扩展包 (urlpack) 订阅源与离线 IP 归属地库', 'Scheduled IP / AdBlock / Geosite / AppID packs (urlpack) & offline GeoIP DB') },
								{ k: 'dns_learn', t: L('被动 DNS 学习', 'DNS Learner'),  d: L('优先使用 CO-RE eBPF 内核零开销解析（无 eBPF 时回退 tcpdump）', 'Zero-overhead CO-RE eBPF kernel capture (falls back to tcpdump when unavailable)') },
								{ k: 'dns_radar', t: L('DNS 命中雷达', 'DNS Radar'),     d: L('汇总 DNS 拦截查询与客户端统计', 'Blocked DNS hits & client breakdown') },
								{ k: 'appid',     t: L('应用识别', 'AppID'),             d: L('按域名/IP 归类流量统计（关闭后将同步移除按应用 QoS DSCP/封禁规则与载荷指纹识别）', 'Per-app traffic attribution (disabling also removes per-app QoS DSCP/block rules & payload fingerprinting)') },
								{ k: 'game_qos',  t: L('自定义 DSCP 规则', 'Custom DSCP Rules'), d: L('zora_tag 5 档自定义 DSCP 标记（仅对未走代理的直连流量生效）', 'zora_tag 5-tier custom DSCP tagging (direct non-proxied traffic only)') },
								{ k: 'presence',  t: L('上下线时间线', 'Presence'),      d: L('15 秒设备在线状态变化记录', '15s transition-only presence timeline') },
								{ k: 'wg',        t: L('隧道管理', 'Tunnel Manager'),  d: L('自动发现与观测 WireGuard / Tailscale / ZeroTier / HTTPS 反代 / SOCKS5 入站隧道，支持 WireGuard 端点与对端配置', 'Auto-discover & monitor WireGuard, Tailscale, ZeroTier, HTTPS reverse proxy & SOCKS5 inbound tunnels; manage WireGuard peers') }
							];
							var featCaps = self.getCaps();
							var FEAT_DEP_MAP = { game_qos: 'qosmate', dns_learn: 'dns_learn', appid: 'appid', wg: 'wg', adblock: 'dnsmasq' };
							var featDepPillHtml = function(st) {
								if (!st) return '';
								var sKey = st.status === 'running' ? 'dep.status_running'
									: (st.status === 'stopped' ? 'dep.status_stopped'
									: (st.status === 'readonly' ? 'dep.status_readonly' : 'dep.status_missing'));
								var tone = st.status === 'running' ? 'is-ok' : (st.status === 'stopped' ? 'is-muted' : (st.status === 'readonly' ? 'is-warn' : 'is-danger'));
								return '<span class="z-status ' + tone + ' zora-dep-pill is-' + esc(st.status) + '"><span class="z-status-dot" aria-hidden="true"></span><span>' + esc(zi18n.t(sKey)) + '</span></span>';
							};
							return '<div class="card-head">' +
								'<div style="min-width:0;flex:1;">' +
									'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
										'<h2 class="card-title">' + esc(L('功能模块（即插即用）', 'Plug-and-Play Modules')) + '</h2>' +
										'<span class="z-tag">' + esc(prof === 'full' ? L('完整模式', 'Full') : (prof === 'light' ? L('轻量模式', 'Light') : L('自定义', 'Custom'))) + '</span>' +
									'</div>' +
									'<p class="zora-card-desc">' + esc(L('新装默认轻量模式（默认保留在线记录与隧道，关闭其余重负载模块以节省内存与 CPU）；关闭的模块将停止后台任务并释放规则内存', 'Fresh installs default to Light mode (keeps Presence & Tunnel enabled while stopping heavier modules); disabled modules stop background work and free rule memory')) + '</p>' +
								'</div>' +
							'</div>' +
							(fd.recommend_full
								? '<div class="zora-muted-note" style="margin-bottom:10px;padding:8px 10px;border-radius:10px;background:var(--accent-soft);color:var(--accent-bright);">' +
									esc(L('检测到当前路由器内存充足（' + memMb + ' MB），可一键切换至「完整模式」体验全部功能', 'Your router has ' + memMb + ' MB RAM — switch to Full mode to unlock all features')) +
								'</div>'
								: '') +
							'<div class="seg-control" style="margin-bottom:12px;">' +
								'<button type="button" class="seg-btn' + (prof === 'light' ? ' is-active' : '') + '" data-feat-profile="light">' + esc(L('轻量模式（默认）', 'Light Mode')) + '</button>' +
								'<button type="button" class="seg-btn' + (prof === 'full' ? ' is-active' : '') + '" data-feat-profile="full">' + esc(L('完整模式', 'Full Mode')) + '</button>' +
							'</div>' +
							'<div class="zora-set-stack">' +
								items.map(function(it) {
									var on = ft[it.k] !== false;
									var depId = FEAT_DEP_MAP[it.k] || '';
									var depSt = (depId && zwidgets && typeof zwidgets.getDepStatus === 'function') ? zwidgets.getDepStatus(depId, featCaps) : null;
									var showGuide = !!(on && depId && depSt && (depSt.status === 'missing' || depSt.status === 'stopped'));
									var guideHtml = (showGuide && zwidgets && typeof zwidgets.renderDepGuideHtml === 'function')
										? zwidgets.renderDepGuideHtml(depId, featCaps, { compact: true })
										: '';
									return '<div class="zora-feat-item" data-feat-row="' + it.k + '">' +
										'<div class="switch-row">' +
											'<div class="switch-info">' +
												'<span class="switch-title" style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;">' + esc(it.t) + featDepPillHtml(depSt) + '</span>' +
												'<span class="switch-desc">' + esc(it.d) + '</span>' +
											'</div>' +
											'<button type="button" class="zora-switch" data-feat-key="' + it.k + '" role="switch" aria-checked="' + String(on) + '"></button>' +
										'</div>' +
										(depId ? ('<div class="zora-feat-dep-wrap" data-feat-dep-wrap="' + it.k + '"' + (guideHtml ? '' : ' hidden') + '>' + guideHtml + '</div>') : '') +
									'</div>';
								}).join('') +
							'</div>';
						})() +
					'</article>' +

					'<article class="bento-card zora-set-card" id="zora-sys-diag-card">' +
						'<div class="card-head">' +
							'<div><h2 class="card-title">' + esc(L('探测节点', 'Probe Targets')) + '</h2><p class="zora-card-desc">' + esc(L('自定义 NAT FullCone (STUN) 与服务连通探测节点（供网关、延迟与分流诊断卡片使用）', 'Customize NAT FullCone (STUN) and connectivity probe targets for Gateway, Latency & Split-Routing cards')) + '</p></div>' +
						'</div>' +
						'<div class="zora-diag-probes is-first" id="zora-diag-stun">' +
							'<div class="zora-diag-probes-head">' +
								'<div class="zora-diag-probes-title-wrap">' +
									'<div class="zora-diag-probes-title-row">' +
										'<span class="zora-field-label" style="margin:0;">' + esc(Tf('diag.stun_title', null, 'STUN / FullCone 探测节点', 'STUN / FullCone Probe Servers')) + '</span>' +
										'<span class="badge-pill mono tabular" id="zora-diag-stun-cnt">0 / 0</span>' +
									'</div>' +
									'<p class="zora-muted-note zora-diag-probes-desc">' + esc(Tf('diag.stun_desc', null, '路由器同端口并发探测 NAT 映射类型（FullCone / 对称型），可开关默认节点或添加自定义 STUN 服务器（最多 12 个）', 'Concurrent UDP STUN servers used for FullCone vs Symmetric NAT detection — toggle defaults or add custom servers (up to 12)')) + '</p>' +
								'</div>' +
								'<button type="button" class="btn-ghost is-xs" id="zora-diag-stun-reset">' + esc(Tf('diag.stun_reset', null, '恢复默认 6 节点', 'Reset 6 Defaults')) + '</button>' +
							'</div>' +
							'<div class="zora-diag-probe-list" id="zora-diag-stun-list"></div>' +
							'<div class="zora-diag-probe-form" id="zora-diag-stun-form" style="display:flex;flex-wrap:wrap;">' +
								'<input type="text" class="zora-input mono" id="zora-ds-host" maxlength="128" style="width:auto;flex:1 1 160px;" placeholder="' + esc(Tf('diag.stun_host_ph', null, 'STUN 域名或 IP，如 stun.l.google.com', 'STUN host or IP, e.g. stun.l.google.com')) + '">' +
								'<input type="number" class="zora-input mono tabular" id="zora-ds-port" min="1" max="65535" value="3478" style="width:74px;flex:0 0 74px;" placeholder="' + esc(Tf('diag.stun_port_ph', null, '端口', 'Port')) + '" aria-label="' + esc(Tf('diag.stun_port_ph', null, '端口', 'Port')) + '">' +
								'<select class="zora-select" id="zora-ds-region" style="width:auto;min-width:74px;flex:0 0 auto;" aria-label="' + esc(L('区域', 'Region')) + '">' +
									'<option value="CN">CN</option>' +
									'<option value="INTL">INTL</option>' +
								'</select>' +
								'<button type="button" class="btn-tactile is-primary" id="zora-ds-add" style="flex:0 0 auto;">' + esc(Tf('diag.stun_add', null, '添加 STUN', 'Add STUN')) + '</button>' +
							'</div>' +
						'</div>' +
						'<div class="zora-diag-probes" id="zora-diag-probes">' +
							'<div class="zora-diag-probes-head">' +
								'<div class="zora-diag-probes-title-wrap">' +
									'<div class="zora-diag-probes-title-row">' +
										'<span class="zora-field-label" style="margin:0;">' + esc(Tf('diag.probes_title', null, '服务连通探测节点', 'Service Connectivity Probe Sites')) + '</span>' +
										'<span class="badge-pill mono tabular" id="zora-diag-probes-cnt">0 / 0</span>' +
									'</div>' +
									'<p class="zora-muted-note zora-diag-probes-desc">' + esc(Tf('diag.probes_desc', null, '自定义延迟卡片的站点连通性探测列表（最多 16 个节点）', 'Customize sites probed by the Latency card (up to 16 sites)')) + '</p>' +
								'</div>' +
								'<button type="button" class="btn-ghost is-xs" id="zora-diag-probes-reset">' + esc(Tf('diag.probes_reset', null, '恢复默认站点', 'Reset Default Sites')) + '</button>' +
							'</div>' +
							'<div class="zora-diag-probe-list" id="zora-diag-probe-list"></div>' +
							'<div class="zora-diag-probe-form" id="zora-diag-probe-form">' +
								'<input type="text" class="zora-input zora-dp-name" id="zora-dp-name" maxlength="32" placeholder="' + esc(Tf('diag.probes_name_ph', null, '节点名称（如 Apple）', 'Site name (e.g. Apple)')) + '">' +
								'<select class="zora-select zora-dp-group" id="zora-dp-group" aria-label="' + esc(L('分组', 'Group')) + '">' +
									'<option value="cn">' + esc(Tf('diag.probes_group_cn', null, '国内直连', 'CN Direct')) + '</option>' +
									'<option value="intl">' + esc(Tf('diag.probes_group_intl', null, '海外代理', 'Intl Proxy')) + '</option>' +
								'</select>' +
								'<input type="url" class="zora-input mono zora-dp-url" id="zora-dp-url" maxlength="256" placeholder="' + esc(Tf('diag.probes_url_ph', null, 'https://example.com/favicon.ico', 'https://example.com/favicon.ico')) + '">' +
								'<button type="button" class="btn-tactile is-primary" id="zora-dp-add">' + esc(Tf('diag.probes_add', null, '添加', 'Add')) + '</button>' +
							'</div>' +
						'</div>' +
					'</article>' +
				'</div>' +

				/* Row 2 Right Column: Updates + Storage & Data + Backup */
				'<div class="zora-settings-stack">' +
					updateCardHtml +
					'<article class="bento-card zora-set-card" id="zora-sys-storage-card">' +
						'<div class="card-head">' +
							'<div style="min-width:0;flex:1;">' +
								'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
									'<h2 class="card-title">' + esc(L('数据与存储', 'Storage & Data')) + '</h2>' +
									'<span class="badge-pill mono tabular" id="zora-storage-summary">' + esc(storageParts.summary) + '</span>' +
								'</div>' +
								'<p class="zora-card-desc">' + esc(L('查看闪存与内存（tmpfs）各模块占用，自定义数据持久化天数与日志回滚上限；离线 GeoIP (.xdb) 库请在「订阅」页管理', 'Inspect Flash & RAM usage, customize retention periods and log rollover caps; offline GeoIP (.xdb) files are managed under Subscriptions')) + '</p>' +
							'</div>' +
						'</div>' +
						'<div id="zora-storage-body">' + storageParts.listHtml + '</div>' +
						'<div class="zora-muted-note" style="margin:6px 0 0;">' + esc(L('logs.db 独立于 history.db，用于隔离高频 DNS、连接流与事件日志写入', 'logs.db is isolated from history.db to separate high-churn DNS, flow, and event log writes')) + '</div>' +
						(function() {
							var pol = (s.storage && s.storage.policy) || {};
							var p1m = pol.traffic_1m_days || 7;
							var p1h = pol.traffic_1h_days || 30;
							var p1d = pol.traffic_1d_days || 90;
							var pld = pol.ledger_days || 35;
							var pap = pol.app_days || 7;
							var ppr = pol.presence_days || 7;
							var pdh = pol.dnshits_days || 30;
							var pwp = pol.wan_pulse_days || 7;
							var pkb = pol.log_max_kb || 256;
							var pev = pol.evlog_max_lines || 800;
							var pdl = pol.dns_log_max_rows || 2000;
							var pfl = pol.flow_log_max_rows || 2000;
							var pts2s = pol.timeslice_2s_minutes != null && isFinite(Number(pol.timeslice_2s_minutes)) ? Number(pol.timeslice_2s_minutes) : 5;
							var ptsBsecRaw = pol.timeslice_bucket_sec != null && isFinite(Number(pol.timeslice_bucket_sec)) ? Number(pol.timeslice_bucket_sec) : 60;
							var ptsBsec = ptsBsecRaw <= 20 ? 10 : (ptsBsecRaw <= 45 ? 30 : 60);
							var ptsH = pol.timeslice_1m_hours != null && isFinite(Number(pol.timeslice_1m_hours)) ? Number(pol.timeslice_1m_hours) : 24;
							var ptsF = pol.timeslice_1m_max_flows != null && isFinite(Number(pol.timeslice_1m_max_flows)) ? Number(pol.timeslice_1m_max_flows) : 50;
							var ptsA = pol.timeslice_archive_days != null && isFinite(Number(pol.timeslice_archive_days)) ? Number(pol.timeslice_archive_days) : 0;
							var ptsMaxMb = pol.timeslice_archive_max_mb != null && isFinite(Number(pol.timeslice_archive_max_mb)) ? Number(pol.timeslice_archive_max_mb) : 128;
							var fmtDays = function(v) { return L(v + ' 天', v + 'd'); };
							var fmtKb = function(v) { return v < 1024 ? (v + ' KB') : ((v % 1024 === 0 ? (v / 1024) : (v / 1024).toFixed(1)) + ' MB'); };
							var fmtRows = function(v) { return L(Number(v).toLocaleString('en-US') + ' 条', Number(v).toLocaleString('en-US')); };
							var fmtMin = function(v) { return L(v + ' 分钟', v + ' min'); };
							var fmtBsec = function(v) { return v <= 20 ? zi18n.t('st.ts_bsec_10') : (v <= 45 ? zi18n.t('st.ts_bsec_30') : zi18n.t('st.ts_bsec_60')); };
							var fmtTsH = function(v, arch) { return arch > 0 ? zi18n.t('st.ts_1m_archived') : (v === 0 ? zi18n.t('st.ts_off') : (v + 'h')); };
							var fmtTsF = function(v) { return L(v + ' 条/切片', v + ' / slice'); };
							var fmtTsA = function(v) { return v === 0 ? zi18n.t('st.ts_archive_off_short') : fmtDays(v); };
							var buildStops = function(base, savedVal, minV, maxV) {
								var arr = base.slice();
								var sv = Number(savedVal);
								if (isFinite(sv) && sv >= minV && sv <= maxV && arr.indexOf(sv) === -1) {
									arr.push(sv);
									arr.sort(function(a, b) { return a - b; });
								}
								var idx = arr.indexOf(sv);
								if (idx === -1) {
									idx = 0;
									for (var i = 0; i < arr.length; i++) {
										if (Math.abs(arr[i] - sv) < Math.abs(arr[idx] - sv)) idx = i;
									}
								}
								return { stops: arr, idx: idx, val: arr[idx] };
							};
							var pctOf = function(v, mn, mx) {
								return mx > mn ? Math.max(0, Math.min(100, ((v - mn) / (mx - mn)) * 100)).toFixed(2) + '%' : '0%';
							};
							var renderSlider = function(o) {
								var isDisc = !!o.stops;
								var mn = isDisc ? 0 : o.min;
								var mx = isDisc ? (o.stops.length - 1) : o.max;
								var st = isDisc ? 1 : (o.step || 1);
								var rawV = isDisc ? o.idx : o.val;
								var pct = pctOf(rawV, mn, mx);
								return '<div class="zora-sp-slider-field' + (o.disabled ? ' is-disabled' : '') + '" data-sp-field="' + o.id + '"' +
									(o.full ? ' style="grid-column:1 / -1;"' : '') +
									(o.title ? ' title="' + esc(o.title) + '"' : '') + '>' +
									'<div class="zora-sp-slider-top">' +
										'<label class="zora-sp-slider-lbl" for="' + o.id + '">' + esc(o.label) + '</label>' +
										'<span class="zora-sp-slider-val mono tabular" data-sp-val="' + o.id + '">' + esc(o.valText) + '</span>' +
									'</div>' +
									'<input type="range" class="zora-sp-range" id="' + o.id + '" min="' + mn + '" max="' + mx + '" step="' + st + '" value="' + esc(rawV) + '"' +
										(isDisc ? ' data-sp-stops="' + o.stops.join(',') + '"' : '') +
										(o.disabled ? ' disabled' : '') +
										' style="--pct:' + pct + ';">' +
								'</div>';
							};
							var kbStop = buildStops([64, 128, 256, 512, 1024, 2048, 4096, 8192, 16384], pkb, 64, 16384);
							var evStop = buildStops([200, 400, 800, 1500, 3000, 5000, 10000, 20000], pev, 200, 20000);
							var dlStop = buildStops([500, 1000, 2000, 5000, 10000, 20000], pdl, 500, 20000);
							var flStop = buildStops([500, 1000, 2000, 5000, 10000, 20000], pfl, 500, 20000);
							var tsAStop = buildStops([0, 3, 7, 14, 30, 60, 90, 120, 180, 270, 365], ptsA, 0, 365);
							var tsOff = (ptsH === 0 && ptsA === 0);
							var tsHDisabled = (ptsA > 0);
							return '<div class="zora-st-policy-box" id="zora-st-policy-box">' +
								'<div class="zora-st-policy-head">' +
									'<span class="zora-field-label" style="margin:0;">' + esc(L('保留策略与回滚上限', 'Retention & Rollover Policy')) + '</span>' +
									'<div class="zora-st-presets">' +
										'<button type="button" class="micro-pill is-xs" data-st-preset="lite">' + esc(L('省空间', 'Compact')) + '</button>' +
										'<button type="button" class="micro-pill is-xs" data-st-preset="balanced">' + esc(L('均衡 (默认)', 'Balanced')) + '</button>' +
										'<button type="button" class="micro-pill is-xs" data-st-preset="halfyear">' + esc(L('半年归档', '6 Months')) + '</button>' +
										'<button type="button" class="micro-pill is-xs" data-st-preset="year">' + esc(L('年度满配', '1 Year+')) + '</button>' +
									'</div>' +
								'</div>' +
								'<div class="zora-form-grid-2">' +
									renderSlider({ id: 'zora-sp-1m',  label: L('1m 精细流量', '1m Traffic'),        min: 1,  max: 90,  step: 1, val: p1m, valText: fmtDays(p1m) }) +
									renderSlider({ id: 'zora-sp-1h',  label: L('1h 小时趋势', '1h Traffic'),        min: 7,  max: 365, step: 1, val: p1h, valText: fmtDays(p1h) }) +
									renderSlider({ id: 'zora-sp-1d',  label: L('1d 日趋势', '1d Traffic'),          min: 30, max: 730, step: 5, val: p1d, valText: fmtDays(p1d) }) +
									renderSlider({ id: 'zora-sp-ld',  label: L('代理账本日明细', 'Proxy Ledger'),   min: 7,  max: 365, step: 1, val: pld, valText: fmtDays(pld) }) +
									renderSlider({ id: 'zora-sp-app', label: L('应用/设备统计', 'App & Device'),    min: 3,  max: 365, step: 1, val: pap, valText: fmtDays(pap) }) +
									renderSlider({ id: 'zora-sp-pr',  label: L('离线终端记录', 'Offline Presence'), min: 1,  max: 365, step: 1, val: ppr, valText: fmtDays(ppr) }) +
									renderSlider({ id: 'zora-sp-dh',  label: L('DNS 拦截历史', 'DNS Block History'),min: 1,  max: 365, step: 1, val: pdh, valText: fmtDays(pdh) }) +
									renderSlider({ id: 'zora-sp-wp',  label: L('延迟监测历史', 'Latency History'),  min: 1,  max: 90,  step: 1, val: pwp, valText: fmtDays(pwp) }) +
									renderSlider({ id: 'zora-sp-kb',  label: L('日志回滚上限', 'Log Rollover Cap'), stops: kbStop.stops, idx: kbStop.idx, valText: fmtKb(kbStop.val) }) +
									renderSlider({ id: 'zora-sp-ev',  label: L('事件日志条数', 'Event Log Lines'),  stops: evStop.stops, idx: evStop.idx, valText: fmtRows(evStop.val) }) +
									renderSlider({ id: 'zora-sp-dl',  label: L('DNS 查询日志', 'DNS Query Log'),    stops: dlStop.stops, idx: dlStop.idx, valText: fmtRows(dlStop.val) }) +
									renderSlider({ id: 'zora-sp-fl',  label: L('连接流日志', 'Flow History Log'),   stops: flStop.stops, idx: flStop.idx, valText: fmtRows(flStop.val) }) +
								'</div>' +
								'<div class="zora-ts-cfg-box" id="zora-ts-cfg-box">' +
									'<div class="zora-ts-cfg-head">' +
										'<span class="zora-field-label" style="margin:0;">' + esc(zi18n.t('st.ts_tier_label')) + '</span>' +
										'<div class="zora-ts-tiers">' +
											'<button type="button" class="micro-pill is-xs" data-ts-tier="low_ram">' + esc(zi18n.t('st.ts_tier_low')) + '</button>' +
											'<button type="button" class="micro-pill is-xs" data-ts-tier="balanced">' + esc(zi18n.t('st.ts_tier_bal')) + '</button>' +
											'<button type="button" class="micro-pill is-xs" data-ts-tier="aggressive">' + esc(zi18n.t('st.ts_tier_agg')) + '</button>' +
											'<span class="z-tag" id="zora-ts-tier-custom" hidden>' + esc(zi18n.t('st.ts_tier_custom')) + '</span>' +
										'</div>' +
									'</div>' +
									'<div class="zora-form-grid-2">' +
										renderSlider({ id: 'zora-sp-ts2s-m', label: zi18n.t('st.ts_2s_min'), title: zi18n.t('st.ts_2s_min_desc'), min: 5, max: 60, step: 5, val: pts2s, valText: fmtMin(pts2s) }) +
										'<div class="zora-sp-slider-field zora-sp-seg-field' + (tsOff ? ' is-disabled' : '') + '" data-sp-field="zora-sp-ts-bsec" title="' + esc(zi18n.t('st.ts_bucket_sec_desc')) + '">' +
											'<div class="zora-sp-slider-top">' +
												'<span class="zora-sp-slider-lbl">' + esc(zi18n.t('st.ts_bucket_sec')) + '</span>' +
												'<span class="zora-sp-slider-val mono tabular" data-sp-val="zora-sp-ts-bsec">' + esc(tsOff ? zi18n.t('st.ts_off') : fmtBsec(ptsBsec)) + '</span>' +
											'</div>' +
											'<div class="seg-control zora-mini-seg zora-ts-bsec-seg" id="zora-sp-ts-bsec" data-ts-bsec="' + ptsBsec + '" role="group" aria-label="' + esc(zi18n.t('st.ts_bucket_sec')) + '">' +
												[10, 30, 60].map(function(v) {
													var on = ptsBsec === v;
													return '<button type="button" class="seg-btn' + (on ? ' is-active' : '') + '" data-ts-bsec-opt="' + v + '" aria-pressed="' + (on ? 'true' : 'false') + '"' + (tsOff ? ' disabled' : '') + '>' + esc(fmtBsec(v)) + '</button>';
												}).join('') +
											'</div>' +
										'</div>' +
										renderSlider({ id: 'zora-sp-ts1m-h', label: zi18n.t('st.ts_1m_hours'), title: zi18n.t('st.ts_1m_hours_desc'), min: 0, max: 48, step: 6, val: ptsH, valText: fmtTsH(ptsH, ptsA), disabled: tsHDisabled }) +
										renderSlider({ id: 'zora-sp-ts1m-f', label: zi18n.t('st.ts_1m_flows'), title: zi18n.t('st.ts_1m_flows_desc'), min: 10, max: 500, step: 10, val: ptsF, valText: fmtTsF(ptsF), disabled: tsOff }) +
										renderSlider({ id: 'zora-sp-ts-archive', label: zi18n.t('st.ts_archive_days'), title: zi18n.t('st.ts_archive_days_desc'), stops: tsAStop.stops, idx: tsAStop.idx, valText: fmtTsA(tsAStop.val) }) +
										'<div class="zora-sp-slider-field" data-sp-field="zora-sp-ts-max-mb" title="' + esc(L('1 分钟时刻透视归档磁盘上限（16–2048 MB），超出后按最早日期自动淘汰', 'Disk budget cap for 1m Time-Slice archive (16–2048 MB); oldest days are pruned when exceeded')) + '">' +
											'<div class="zora-sp-slider-top">' +
												'<label class="zora-sp-slider-lbl" for="zora-sp-ts-max-mb">' + esc(L('归档空间上限 (MB)', 'Archive Disk Cap (MB)')) + '</label>' +
												'<span class="zora-sp-slider-val mono tabular" data-sp-val="zora-sp-ts-max-mb">' + esc(ptsMaxMb + ' MB') + '</span>' +
											'</div>' +
											'<input type="number" class="zora-input mono tabular" id="zora-sp-ts-max-mb" min="16" max="2048" step="16" value="' + esc(ptsMaxMb) + '" aria-label="' + esc(L('归档空间上限 (MB)', 'Archive Disk Cap (MB)')) + '">' +
										'</div>' +
									'</div>' +
								'</div>' +
								'<div class="zora-sp-budget" id="zora-ts-calc">' +
									'<div class="zora-sp-budget-col">' +
										'<div class="zora-ts-calc-top">' +
											'<span class="zora-ts-calc-lbl">' + esc(zi18n.t('st.ts_calc_ram')) + '</span>' +
											'<span class="zora-ts-calc-pct mono tabular" id="zora-ts-calc-ram-pct" hidden></span>' +
										'</div>' +
										'<div class="zora-ts-calc-val-row">' +
											'<span class="zora-ts-calc-val mono tabular" id="zora-ts-calc-ram-val"></span>' +
											'<span class="zora-ts-calc-delta mono tabular" id="zora-ts-calc-ram-delta" hidden></span>' +
										'</div>' +
										'<div class="zora-ts-meter"><div class="zora-ts-meter-fill is-ok" id="zora-ts-calc-ram-bar" style="width:2%;"></div></div>' +
										'<div class="zora-ts-calc-sub" id="zora-ts-calc-ram-sub"></div>' +
									'</div>' +
									'<div class="zora-sp-budget-col">' +
										'<div class="zora-ts-calc-top">' +
											'<span class="zora-ts-calc-lbl">' + esc(zi18n.t('st.ts_calc_disk')) + '</span>' +
											'<span class="zora-ts-calc-pct mono tabular" id="zora-ts-calc-disk-pct" hidden></span>' +
										'</div>' +
										'<div class="zora-ts-calc-val-row">' +
											'<span class="zora-ts-calc-val mono tabular" id="zora-ts-calc-disk-val"></span>' +
											'<span class="zora-ts-calc-delta mono tabular" id="zora-ts-calc-disk-delta" hidden></span>' +
										'</div>' +
										'<div class="zora-ts-meter"><div class="zora-ts-meter-fill is-ok" id="zora-ts-calc-disk-bar" style="width:2%;"></div></div>' +
										'<div class="zora-ts-calc-sub" id="zora-ts-calc-disk-sub"></div>' +
									'</div>' +
								'</div>' +
								'<div class="zora-btn-row" style="justify-content:space-between;align-items:center;">' +
									'<span class="zora-muted-note">' + esc(L('调低上限后将立即裁剪超出部分，不影响网络转发', 'Lowering limits trims excess data immediately without interrupting LAN')) + '</span>' +
									'<button type="button" class="btn-tactile is-primary" id="zora-sp-save">' + esc(L('保存策略', 'Save Policy')) + '</button>' +
								'</div>' +
							'</div>' +
							'<div class="zora-st-danger-row">' +
								'<div class="zora-st-danger-info">' +
									'<div class="zora-field-label" style="margin:0;">' + esc(L('重置全部流量统计', 'Reset All Traffic Stats')) + '</div>' +
									'<div class="zora-muted-note">' + esc(L('彻底清空实时曲线、分钟/小时/日历史流量与内存流量缓存；不影响防火墙封禁、设备别名、QoS 或任何配置', 'Permanently wipe live ring, 1m/1h/1d traffic history & tmpfs counters; firewall rules, aliases, QoS & settings are untouched')) + '</div>' +
								'</div>' +
								'<button type="button" class="btn-ghost is-danger-txt" id="zora-st-traffic-reset" style="flex-shrink:0;">' + esc(L('清空流量统计', 'Reset Traffic')) + '</button>' +
							'</div>';
						})() +
					'</article>' +
					backupCardHtml +
				'</div>' +
				buildApiTokensCardHtml() +
			'</div>';
		/* Update Check & Apply handlers */
		var updCheckBtn = document.getElementById('zora-upd-check');
		if (updCheckBtn) {
			updCheckBtn.addEventListener('click', function() {
				updCheckBtn.disabled = true;
				updCheckBtn.textContent = L('检查中…', 'Checking…');
				callUpdateCheck('1').then(function(res) {
					var r = res || {};
					if (self.sysData) self.sysData.update = r;
					if (r.current) {
						self.currentVersion = String(r.current);
						var sub = self.byId('zora-settings-sub');
						if (sub) sub.textContent = 'Zora v' + self.currentVersion + ' · OpenWrt';
					}
					if (r.has_update) {
						toast(L('发现新版本 v' + r.latest, 'Update v' + r.latest + ' available'), 'ok');
					} else if (r.status === 'offline') {
						toast(L('检查失败: ' + (r.error || '离线'), 'Check failed: ' + (r.error || 'offline')), 'warn');
					} else {
						toast(L('当前已是最新版本', 'Already up to date'), 'ok');
					}
					if (self.section === 'system') self.paintPreservingScroll(true, function() { self.paintSystem(); });
				}).catch(function(e) {
					updCheckBtn.disabled = false;
					updCheckBtn.textContent = L('检查更新', 'Check Updates');
					toast(e.message || L('检查更新失败', 'Update check failed'), 'danger');
				});
			});
		}

		var updApplyBtn = document.getElementById('zora-upd-apply');
		if (updApplyBtn) {
			updApplyBtn.addEventListener('click', function() {
				var curUpd = (self.sysData && self.sysData.update) || {};
				if (window.ZoraShell && typeof window.ZoraShell.openUpdateModal === 'function') {
					window.ZoraShell.openUpdateModal(curUpd);
					return;
				}
				var target = curUpd.latest || '';
				if (!target) return;
				zConfirm(L('确认升级至 Zora v' + target + '？将保留 /etc/zora 配置并自动重载服务。', 'Update to Zora v' + target + '? /etc/zora config will be preserved.'), {
					title: L('确认在线热更新', 'Install Update'),
					confirmText: L('立即更新', 'Update Now'),
					danger: false
				}).then(function(ok) {
					if (!ok) return;
					updApplyBtn.disabled = true;
					var progEl = document.getElementById('zora-upd-progress');
					if (progEl) {
						progEl.hidden = false;
						progEl.textContent = L('正在启动更新…', 'Starting update…');
					}
					return callUpdateApply(target).then(function(res) {
						if (res && res.success === false) throw new Error(res.error || L('启动更新失败', 'Failed to start update'));
						if (self._updPollTimer) clearInterval(self._updPollTimer);
						self._updPollTimer = setInterval(function() {
							safeCall(callUpdateStatus()).then(function(st) {
								if (!st || self.section !== 'system') return;
								var stKey = st.state ? ('update.state.' + st.state) : '';
								var stLabel = stKey ? zi18n.t(stKey) : (st.state || '');
								if (progEl) {
									progEl.hidden = false;
									progEl.textContent = stLabel + ' (' + (st.progress || 0) + '%)' + (st.message ? (' · ' + st.message) : '');
								}
								if (st.state === 'done') {
									clearInterval(self._updPollTimer);
									self._updPollTimer = null;
									toast(zi18n.t('update.done'), 'ok');
									setTimeout(function() { window.location.reload(); }, 1500);
								} else if (st.state === 'error') {
									clearInterval(self._updPollTimer);
									self._updPollTimer = null;
									updApplyBtn.disabled = false;
									toast(zi18n.t('update.error', { msg: st.message || 'unknown' }), 'danger');
								}
							});
						}, 1200);
					}).catch(function(e) {
						updApplyBtn.disabled = false;
						toast(e.message || L('更新失败', 'Update failed'), 'danger');
					});
				});
			});
		}

		var docRefresh = document.getElementById('zora-doctor-refresh');
		if (docRefresh) {
			docRefresh.addEventListener('click', function() { self.refreshDoctorStatus(docRefresh); });
		}

		var scSync = document.getElementById('zora-sc-sync');
		if (scSync) {
			scSync.addEventListener('click', function() {
				scSync.disabled = true;
				zrpc.callSync().then(function() {
					toast(L('内核 nftables 状态同步完成', 'Kernel nftables synced'), 'ok');
					self.renderSystem(true);
				}).catch(function(e) {
					scSync.disabled = false;
					toast(e.message || L('同步失败', 'Sync failed'), 'danger');
				});
			});
		}

		this.bodyEl.querySelectorAll('[data-sc-fix]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var id = btn.getAttribute('data-sc-fix');
				btn.disabled = true;
				zrpc.callFix(id).then(function(res) {
					toast(L('已触发修复: ', 'Fix triggered: ') + ((res && res.action) || id), 'ok');
					setTimeout(function() { if (self.section === 'system') self.renderSystem(true); }, 2500);
				}).catch(function(e) {
					btn.disabled = false;
					toast(e.message || L('修复失败', 'Fix failed'), 'danger');
				});
			});
		});

		var diagStunBox = document.getElementById('zora-diag-stun');
		if (diagStunBox) {
			var serializeStunServers = function(list) {
				return list.map(function(item) {
					return {
						host: item.host,
						port: item.port,
						region: item.region,
						enabled: item.enabled !== false
					};
				});
			};
			var commitStunServers = function(nextVal, msg) {
				var payload = nextVal == null ? null : serializeStunServers(nextVal);
				if (typeof zrpc.setStunServers === 'function') zrpc.setStunServers(payload, false, true);
				renderDiagStunList();
				if (msg) toast(msg, 'ok');
			};
			var renderDiagStunList = function() {
				var listEl = document.getElementById('zora-diag-stun-list');
				var cntEl = document.getElementById('zora-diag-stun-cnt');
				if (!listEl) return;
				var servers = getConfiguredStunServers();
				var enabledCnt = 0;
				servers.forEach(function(s) { if (s && s.enabled !== false) enabledCnt++; });
				if (cntEl) cntEl.textContent = enabledCnt + ' / ' + servers.length;
				listEl.innerHTML = servers.map(function(s) {
					var key = stunServerKey(s.host, s.port);
					var disp = String(s.host || '') + ':' + String(s.port || 3478);
					var enabled = s.enabled !== false;
					var builtin = !!s.builtin;
					var isCn = s.region === 'CN';
					var tagTxt = builtin ? Tf('diag.probes_builtin', null, '内置', 'Built-in') : Tf('diag.probes_custom', null, '自定义', 'Custom');
					return '<div class="zora-diag-probe-row' + (enabled ? '' : ' is-disabled') + '" data-ds-row="' + esc(key) + '">' +
						'<button type="button" class="zora-switch" data-ds-toggle="' + esc(key) + '" role="switch" aria-checked="' + String(enabled) + '" aria-label="' + esc(disp) + '"></button>' +
						'<div class="zora-diag-probe-info">' +
							'<div class="zora-diag-probe-top">' +
								'<span class="zora-diag-probe-name mono" title="' + esc(disp) + '">' + esc(disp) + '</span>' +
								'<span class="z-tag is-mono mono">' + esc(isCn ? 'CN' : 'INTL') + '</span>' +
								'<span class="z-tag">' + esc(tagTxt) + '</span>' +
							'</div>' +
						'</div>' +
						(!builtin ? ('<button type="button" class="btn-ghost is-xs is-bare is-ico is-danger-txt zora-diag-probe-del" data-ds-del="' + esc(key) + '" title="' + esc(L('删除', 'Delete')) + '" aria-label="' + esc(L('删除 ' + disp, 'Delete ' + disp)) + '">' + CLOSE_SVG + '</button>') : '') +
					'</div>';
				}).join('');
				listEl.querySelectorAll('[data-ds-toggle]').forEach(function(sw) {
					sw.addEventListener('click', function() {
						var tkey = sw.getAttribute('data-ds-toggle');
						var cur = getConfiguredStunServers().map(cloneStunServer);
						var idx = -1, enCnt = 0;
						for (var i = 0; i < cur.length; i++) {
							if (cur[i].enabled !== false) enCnt++;
							if (stunServerKey(cur[i].host, cur[i].port) === tkey) idx = i;
						}
						if (idx === -1) return;
						var nextOn = !(cur[idx].enabled !== false);
						if (!nextOn && enCnt <= 1) {
							toast(Tf('diag.stun_min_warn', null, '至少启用 1 个 STUN 节点（建议 ≥ 2 个以区分 FullCone 与对称型 NAT）', 'Enable at least 1 STUN server (2+ recommended for FullCone vs Symmetric detection)'), 'warn');
							return;
						}
						cur[idx].enabled = nextOn;
						commitStunServers(cur, Tf('diag.stun_saved', null, 'STUN 节点已保存，下次探测生效', 'STUN servers saved for next probe'));
					});
				});
				listEl.querySelectorAll('[data-ds-del]').forEach(function(btn) {
					btn.addEventListener('click', function() {
						var tkey = btn.getAttribute('data-ds-del');
						var cur = getConfiguredStunServers();
						var next = [];
						var nextEnabled = 0;
						for (var i = 0; i < cur.length; i++) {
							if (stunServerKey(cur[i].host, cur[i].port) === tkey && !cur[i].builtin) continue;
							var copy = cloneStunServer(cur[i]);
							if (copy.enabled !== false) nextEnabled++;
							next.push(copy);
						}
						if (nextEnabled < 1) {
							toast(Tf('diag.stun_min_warn', null, '至少启用 1 个 STUN 节点（建议 ≥ 2 个以区分 FullCone 与对称型 NAT）', 'Enable at least 1 STUN server (2+ recommended for FullCone vs Symmetric detection)'), 'warn');
							return;
						}
						commitStunServers(next, Tf('diag.stun_saved', null, 'STUN 节点已保存，下次探测生效', 'STUN servers saved for next probe'));
					});
				});
			};
			renderDiagStunList();

			var addStunServer = function() {
				var hostEl = document.getElementById('zora-ds-host');
				var portEl = document.getElementById('zora-ds-port');
				var regEl = document.getElementById('zora-ds-region');
				var host = hostEl ? String(hostEl.value || '').trim() : '';
				var port = parseStunPort(portEl ? portEl.value : '');
				var region = (regEl && regEl.value === 'CN') ? 'CN' : 'INTL';
				if (!isValidStunHost(host) || !port) {
					toast(Tf('diag.stun_invalid', null, '请输入有效 STUN 主机名与端口（1–65535）', 'Enter a valid STUN hostname and port (1–65535)'), 'warn');
					var focusTarget = !isValidStunHost(host) ? hostEl : portEl;
					if (focusTarget) { try { focusTarget.focus(); } catch (e) {} }
					return;
				}
				var cur = getConfiguredStunServers().map(cloneStunServer);
				if (cur.length >= MAX_STUN_SERVERS) {
					toast(Tf('diag.stun_max', null, '最多支持 12 个 STUN 探测节点', 'Maximum 12 STUN servers reached'), 'warn');
					return;
				}
				var newKey = stunServerKey(host, port);
				if (cur.some(function(item) { return stunServerKey(item.host, item.port) === newKey; })) {
					toast(Tf('diag.stun_dup', null, '该 STUN 主机与端口已存在', 'This STUN host:port already exists'), 'warn');
					if (hostEl) { try { hostEl.focus(); } catch (e) {} }
					return;
				}
				cur.push({
					host: host,
					port: port,
					region: region,
					enabled: true,
					builtin: false
				});
				if (hostEl) hostEl.value = '';
				if (portEl) portEl.value = '3478';
				commitStunServers(cur, Tf('diag.stun_saved', null, 'STUN 节点已保存，下次探测生效', 'STUN servers saved for next probe'));
			};
			var dsAddBtn = document.getElementById('zora-ds-add');
			if (dsAddBtn) dsAddBtn.addEventListener('click', addStunServer);
			['zora-ds-host', 'zora-ds-port'].forEach(function(inpId) {
				var inp = document.getElementById(inpId);
				if (inp) inp.addEventListener('keydown', function(ev) {
					if (ev && ev.key === 'Enter') { ev.preventDefault(); addStunServer(); }
				});
			});
			var dsResetBtn = document.getElementById('zora-diag-stun-reset');
			if (dsResetBtn) {
				dsResetBtn.addEventListener('click', function() {
					commitStunServers(null, Tf('diag.stun_reset_ok', null, '已恢复默认 6 个 STUN 节点', 'Restored 6 default STUN servers'));
				});
			}
		}

		var diagProbesBox = document.getElementById('zora-diag-probes');
		if (diagProbesBox) {
			var BUILTIN_PROBE_IDS = { taobao: 1, wechat: 1, bytedance: 1, bilibili: 1, github: 1, cloudflare: 1, google: 1, youtube: 1 };
			var getConfiguredProbes = function() {
				if (zwidgets && typeof zwidgets.getConfiguredSiteProbes === 'function') {
					var arr = zwidgets.getConfiguredSiteProbes();
					if (Array.isArray(arr)) return arr;
				}
				return [];
			};
			var probeLabel = function(s) {
				if (zwidgets && typeof zwidgets.siteProbeLabel === 'function') return zwidgets.siteProbeLabel(s);
				if (!s) return '';
				return zi18n.isEn() ? (s.en || s.name || s.zh || s.id || '') : (s.zh || s.name || s.en || s.id || '');
			};
			var isBuiltinProbe = function(s) {
				if (!s) return false;
				if (typeof s.builtin === 'boolean') return s.builtin;
				return !!BUILTIN_PROBE_IDS[s.id];
			};
			var cloneProbeList = function(list) {
				return list.map(function(item) { return Object.assign({}, item); });
			};
			var commitSiteProbes = function(nextVal, msg) {
				if (typeof zrpc.setSiteProbes === 'function') zrpc.setSiteProbes(nextVal);
				try { window.dispatchEvent(new CustomEvent('zora:site-probes-changed')); } catch (e) {}
				renderDiagProbesList();
				if (msg) toast(msg, 'ok');
			};
			var renderDiagProbesList = function() {
				var listEl = document.getElementById('zora-diag-probe-list');
				var cntEl = document.getElementById('zora-diag-probes-cnt');
				if (!listEl) return;
				var sites = getConfiguredProbes();
				var enabledCnt = 0;
				sites.forEach(function(s) { if (s && s.enabled !== false) enabledCnt++; });
				if (cntEl) cntEl.textContent = enabledCnt + ' / ' + sites.length;
				if (!sites.length) {
					listEl.innerHTML = '<div class="zora-muted-note" style="padding:6px 2px;">' + esc(Tf('diag.probes_empty', null, '暂无探测节点', 'No probe sites configured')) + '</div>';
					return;
				}
				listEl.innerHTML = sites.map(function(s) {
					var id = String(s.id || '');
					var enabled = s.enabled !== false;
					var builtin = isBuiltinProbe(s);
					var isCn = s.group === 'cn';
					var lbl = probeLabel(s) || id;
					var url = String(s.url || '');
					var grpTxt = isCn ? Tf('diag.probes_group_cn', null, '国内直连', 'CN Direct') : Tf('diag.probes_group_intl', null, '海外代理', 'Intl Proxy');
					var tagTxt = builtin ? Tf('diag.probes_builtin', null, '内置', 'Built-in') : Tf('diag.probes_custom', null, '自定义', 'Custom');
					return '<div class="zora-diag-probe-row' + (enabled ? '' : ' is-disabled') + '" data-dp-row="' + esc(id) + '">' +
						'<button type="button" class="zora-switch" data-dp-toggle="' + esc(id) + '" role="switch" aria-checked="' + String(enabled) + '" aria-label="' + esc(lbl) + '"></button>' +
						'<div class="zora-diag-probe-info">' +
							'<div class="zora-diag-probe-top">' +
								'<span class="zora-diag-probe-name" title="' + esc(lbl) + '">' + esc(lbl) + '</span>' +
								'<span class="z-tag">' + esc(grpTxt) + '</span>' +
								'<span class="z-tag">' + esc(tagTxt) + '</span>' +
							'</div>' +
							'<span class="zora-diag-probe-url mono" title="' + esc(url) + '">' + esc(url) + '</span>' +
						'</div>' +
						(!builtin ? ('<button type="button" class="btn-ghost is-xs is-bare is-ico is-danger-txt zora-diag-probe-del" data-dp-del="' + esc(id) + '" title="' + esc(L('删除', 'Delete')) + '" aria-label="' + esc(L('删除 ' + lbl, 'Delete ' + lbl)) + '">' + CLOSE_SVG + '</button>') : '') +
					'</div>';
				}).join('');
				listEl.querySelectorAll('[data-dp-toggle]').forEach(function(sw) {
					sw.addEventListener('click', function() {
						var tid = sw.getAttribute('data-dp-toggle');
						var cur = cloneProbeList(getConfiguredProbes());
						var nextOn = false, lbl = tid;
						for (var i = 0; i < cur.length; i++) {
							if (String(cur[i].id) === tid) {
								nextOn = !(cur[i].enabled !== false);
								cur[i].enabled = nextOn;
								lbl = probeLabel(cur[i]) || tid;
								break;
							}
						}
						commitSiteProbes(cur, nextOn
							? L('已启用探测节点「' + lbl + '」', 'Enabled probe site "' + lbl + '"')
							: L('已停用探测节点「' + lbl + '」', 'Disabled probe site "' + lbl + '"'));
					});
				});
				listEl.querySelectorAll('[data-dp-del]').forEach(function(btn) {
					btn.addEventListener('click', function() {
						var tid = btn.getAttribute('data-dp-del');
						var cur = getConfiguredProbes();
						var removedLbl = tid;
						var next = [];
						for (var i = 0; i < cur.length; i++) {
							if (String(cur[i].id) === tid && !isBuiltinProbe(cur[i])) {
								removedLbl = probeLabel(cur[i]) || tid;
								continue;
							}
							next.push(Object.assign({}, cur[i]));
						}
						commitSiteProbes(next, L('已删除探测节点「' + removedLbl + '」', 'Removed probe site "' + removedLbl + '"'));
					});
				});
			};
			renderDiagProbesList();

			var addProbeSite = function() {
				var nameEl = document.getElementById('zora-dp-name');
				var grpEl = document.getElementById('zora-dp-group');
				var urlEl = document.getElementById('zora-dp-url');
				var name = nameEl ? String(nameEl.value || '').trim() : '';
				var grp = (grpEl && grpEl.value === 'cn') ? 'cn' : 'intl';
				var url = urlEl ? String(urlEl.value || '').trim() : '';
				if (!name || !/^https?:\/\/[^\s"'<>]+$/i.test(url)) {
					toast(Tf('diag.probes_invalid', null, '请输入有效名称与 http(s):// 探测地址', 'Enter a valid name and http(s):// probe URL'), 'warn');
					var focusTarget = !name ? nameEl : urlEl;
					if (focusTarget) { try { focusTarget.focus(); } catch (e) {} }
					return;
				}
				var cur = cloneProbeList(getConfiguredProbes());
				if (cur.length >= 16) {
					toast(Tf('diag.probes_max', null, '最多支持 16 个探测节点', 'Maximum 16 probe sites reached'), 'warn');
					return;
				}
				var slug = 'custom_' + Date.now();
				var suffix = 1;
				while (cur.some(function(item) { return String(item.id) === slug; })) {
					slug = 'custom_' + Date.now() + '_' + (suffix++);
				}
				cur.push({
					id: slug,
					name: name,
					zh: name,
					en: name,
					group: grp,
					url: url,
					icon: 'globe',
					enabled: true,
					builtin: false
				});
				if (nameEl) nameEl.value = '';
				if (urlEl) urlEl.value = '';
				commitSiteProbes(cur, L('已添加探测节点「' + name + '」', 'Added probe site "' + name + '"'));
			};
			var dpAddBtn = document.getElementById('zora-dp-add');
			if (dpAddBtn) dpAddBtn.addEventListener('click', addProbeSite);
			['zora-dp-name', 'zora-dp-url'].forEach(function(inpId) {
				var inp = document.getElementById(inpId);
				if (inp) inp.addEventListener('keydown', function(ev) {
					if (ev && ev.key === 'Enter') { ev.preventDefault(); addProbeSite(); }
				});
			});
			var dpResetBtn = document.getElementById('zora-diag-probes-reset');
			if (dpResetBtn) {
				dpResetBtn.addEventListener('click', function() {
					commitSiteProbes(null, Tf('diag.probes_reset_ok', null, '已恢复默认探测节点', 'Restored default probe sites'));
				});
			}
		}

		this.bindStorageHandlers();
		var featCard = document.getElementById('zora-sys-features-card');
		if (featCard && zwidgets && typeof zwidgets.bindDepGuideActions === 'function') {
			zwidgets.bindDepGuideActions(featCard);
		}
		if (featCard && typeof zrpc.callFeaturesSet === 'function') {
			var FEAT_DEP_MAP_EVT = { game_qos: 'qosmate', dns_learn: 'dns_learn', appid: 'appid', wg: 'wg', adblock: 'dnsmasq' };
			featCard.querySelectorAll('[data-feat-profile]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var prof = btn.getAttribute('data-feat-profile');
					btn.disabled = true;
					zrpc.callFeaturesSet(prof).then(function() {
						toast(prof === 'full'
							? L('已切换至完整模式，全部模块已启用', 'Switched to Full mode')
							: L('已切换至轻量模式，重负载模块已停止', 'Switched to Light mode'), 'ok');
						self.renderSystem(true);
					}).catch(function(e) {
						btn.disabled = false;
						toast((e && e.message) || L('切换失败', 'Failed to switch mode'), 'danger');
					});
				});
			});
			featCard.querySelectorAll('[data-feat-key]').forEach(function(sw) {
				sw.addEventListener('click', function() {
					var k = sw.getAttribute('data-feat-key');
					var prev = sw.getAttribute('aria-checked') === 'true';
					var next = !prev;
					sw.setAttribute('aria-checked', String(next));
					var depId = FEAT_DEP_MAP_EVT[k] || '';
					var depWrap = depId ? featCard.querySelector('[data-feat-dep-wrap="' + k + '"]') : null;
					if (depWrap && depId && zwidgets && typeof zwidgets.getDepStatus === 'function' && typeof zwidgets.renderDepGuideHtml === 'function') {
						var curCaps = self.getCaps();
						var st = zwidgets.getDepStatus(depId, curCaps);
						if (next && (st.status === 'missing' || st.status === 'stopped')) {
							depWrap.innerHTML = zwidgets.renderDepGuideHtml(depId, curCaps, { compact: true });
							depWrap.hidden = false;
							if (typeof zwidgets.bindDepGuideActions === 'function') zwidgets.bindDepGuideActions(featCard);
						} else {
							depWrap.innerHTML = '';
							depWrap.hidden = true;
						}
					}
					var body = {};
					body[k] = next;
					zrpc.callFeaturesSet(JSON.stringify(body)).then(function() {
						toast(next ? L('模块已启用', 'Module enabled') : L('模块已停用并释放资源', 'Module disabled'), 'ok');
						self.renderSystem(true);
					}).catch(function(e) {
						sw.setAttribute('aria-checked', String(prev));
						toast((e && e.message) || L('切换失败', 'Toggle failed'), 'danger');
					});
				});
			});
		}

		self._syncTs1mEst = null;
		var stPolicyBox = document.getElementById('zora-st-policy-box');
		if (stPolicyBox) {
			var ST_PRESETS = {
				lite:     { label: L('省空间', 'Compact'),    '1m': 2,  '1h': 14,  '1d': 30,  ld: 14,  app: 3,   pr: 3,   dh: 7,   wp: 3,  kb: 128,  ev: 400,   dl: 1000,  fl: 1000,  ts2s: 5,  bsec: 60, tsH: 6,  tsF: 20,  tsA: 0 },
				balanced: { label: L('均衡 (默认)', 'Balanced'), '1m': 7,  '1h': 30,  '1d': 90,  ld: 35,  app: 7,   pr: 7,   dh: 30,  wp: 7,  kb: 256,  ev: 800,   dl: 2000,  fl: 2000,  ts2s: 5,  bsec: 60, tsH: 24, tsF: 50,  tsA: 0 },
				halfyear: { label: L('半年归档', '6 Months'),   '1m': 30, '1h': 180, '1d': 365, ld: 180, app: 180, pr: 180, dh: 180, wp: 30, kb: 2048, ev: 3000,  dl: 5000,  fl: 5000,  ts2s: 15, bsec: 30, tsH: 48, tsF: 50,  tsA: 7 },
				year:     { label: L('年度满配', '1 Year+'),    '1m': 60, '1h': 365, '1d': 730, ld: 365, app: 365, pr: 365, dh: 365, wp: 90, kb: 8192, ev: 10000, dl: 10000, fl: 10000, ts2s: 30, bsec: 30, tsH: 48, tsF: 100, tsA: 30 }
			};
			var TS_TIERS = {
				low_ram:    { label: zi18n.t('st.ts_tier_low'), ts2s: 5,  bsec: 60, tsH: 6,  tsF: 20,  tsA: 0 },
				balanced:   { label: zi18n.t('st.ts_tier_bal'), ts2s: 15, bsec: 30, tsH: 24, tsF: 50,  tsA: 7 },
				aggressive: { label: zi18n.t('st.ts_tier_agg'), ts2s: 60, bsec: 10, tsH: 24, tsF: 250, tsA: 14 }
			};
			var normBsec = function(v) {
				var n = (v != null && isFinite(Number(v))) ? Number(v) : 60;
				return n <= 20 ? 10 : (n <= 45 ? 30 : 60);
			};
			var getSpVal = function(id, fallback) {
				var el = document.getElementById(id);
				if (!el) return fallback;
				if (id === 'zora-sp-ts-bsec') return normBsec(el.getAttribute('data-ts-bsec'));
				var rawStops = el.getAttribute('data-sp-stops');
				if (rawStops) {
					var stops = rawStops.split(',').map(Number);
					var idx = Math.max(0, Math.min(stops.length - 1, Math.round(Number(el.value) || 0)));
					return isFinite(stops[idx]) ? stops[idx] : fallback;
				}
				var n = Number(el.value);
				return isFinite(n) ? n : fallback;
			};
			var setSpVal = function(id, v) {
				var el = document.getElementById(id);
				if (!el) return;
				if (id === 'zora-sp-ts-bsec') {
					var b = normBsec(v);
					el.setAttribute('data-ts-bsec', String(b));
					el.querySelectorAll('[data-ts-bsec-opt]').forEach(function(opt) {
						var on = Number(opt.getAttribute('data-ts-bsec-opt')) === b;
						opt.classList.toggle('is-active', on);
						opt.setAttribute('aria-pressed', on ? 'true' : 'false');
					});
					return;
				}
				var rawStops = el.getAttribute('data-sp-stops');
				if (rawStops) {
					var stops = rawStops.split(',').map(Number);
					var nv = Number(v);
					if (isFinite(nv) && stops.indexOf(nv) === -1) {
						stops.push(nv);
						stops.sort(function(a, b) { return a - b; });
						el.setAttribute('data-sp-stops', stops.join(','));
						el.max = String(stops.length - 1);
					}
					var idx = stops.indexOf(nv);
					if (idx === -1) idx = 0;
					el.value = String(idx);
					return;
				}
				el.value = String(v);
			};
			var fmtDays = function(v) { return L(v + ' 天', v + 'd'); };
			var fmtKb = function(v) { return v < 1024 ? (v + ' KB') : ((v % 1024 === 0 ? (v / 1024) : (v / 1024).toFixed(1)) + ' MB'); };
			var fmtRows = function(v) { return L(Number(v).toLocaleString('en-US') + ' 条', Number(v).toLocaleString('en-US')); };
			var fmtMin = function(v) { return L(v + ' 分钟', v + ' min'); };
			var fmtBsec = function(v) { return v <= 20 ? zi18n.t('st.ts_bsec_10') : (v <= 45 ? zi18n.t('st.ts_bsec_30') : zi18n.t('st.ts_bsec_60')); };
			var fmtEstMb = function(mb) {
				var v = Number(mb);
				if (!isFinite(v) || v <= 0) return '0 MB';
				if (v >= 1024) return (v / 1024).toFixed(2) + ' GB';
				if (v < 0.1) return '<0.1 MB';
				return v.toFixed(1) + ' MB';
			};
			var fmtPct = function(p) {
				if (!isFinite(p) || p <= 0) return '0';
				if (p < 0.1) return '<0.1';
				if (p >= 10) return String(Math.round(p));
				return p.toFixed(1);
			};
			var extractPolicy = function(src, fb) {
				var s0 = src || {};
				var f0 = fb || {};
				var num = function(k, def) {
					var v = s0[k] != null ? s0[k] : f0[k];
					return (v != null && isFinite(Number(v))) ? Number(v) : def;
				};
				return {
					'1m': num('traffic_1m_days', 7),
					'1h': num('traffic_1h_days', 30),
					'1d': num('traffic_1d_days', 90),
					ld:   num('ledger_days', 35),
					app:  num('app_days', 7),
					pr:   num('presence_days', 7),
					dh:   num('dnshits_days', 30),
					wp:   num('wan_pulse_days', 7),
					kb:   num('log_max_kb', 256),
					ev:   num('evlog_max_lines', 800),
					dl:   num('dns_log_max_rows', 2000),
					fl:   num('flow_log_max_rows', 2000),
					ts2s: num('timeslice_2s_minutes', 5),
					bsec: normBsec(num('timeslice_bucket_sec', 60)),
					tsH:  num('timeslice_1m_hours', 24),
					tsF:  num('timeslice_1m_max_flows', 50),
					tsA:  num('timeslice_archive_days', 0),
					tsMaxMb: num('timeslice_archive_max_mb', 128)
				};
			};
			var readPolicy = function() {
				return {
					'1m': getSpVal('zora-sp-1m', 7),
					'1h': getSpVal('zora-sp-1h', 30),
					'1d': getSpVal('zora-sp-1d', 90),
					ld:   getSpVal('zora-sp-ld', 35),
					app:  getSpVal('zora-sp-app', 7),
					pr:   getSpVal('zora-sp-pr', 7),
					dh:   getSpVal('zora-sp-dh', 30),
					wp:   getSpVal('zora-sp-wp', 7),
					kb:   getSpVal('zora-sp-kb', 256),
					ev:   getSpVal('zora-sp-ev', 800),
					dl:   getSpVal('zora-sp-dl', 2000),
					fl:   getSpVal('zora-sp-fl', 2000),
					ts2s: getSpVal('zora-sp-ts2s-m', 5),
					bsec: normBsec(getSpVal('zora-sp-ts-bsec', 60)),
					tsH:  getSpVal('zora-sp-ts1m-h', 24),
					tsF:  getSpVal('zora-sp-ts1m-f', 50),
					tsA:  getSpVal('zora-sp-ts-archive', 0),
					tsMaxMb: getSpVal('zora-sp-ts-max-mb', 128)
				};
			};
			var getBudgetCaps = function() {
				var st = (self.sysData && self.sysData.storage) || self.storageData || null;
				var caps = (self.getCaps && self.getCaps()) || {};
				var capsLoaded = Object.keys(caps).length > 0;
				var supports1s = !!(caps && caps.supports_1s_sampling === true)
					|| !!(zrpc && typeof zrpc.supports1sSampling === 'function' && zrpc.supports1sSampling())
					|| !!(zrpc && typeof zrpc.supportsLive1s === 'function' && zrpc.supportsLive1s());
				var hasItems = !!(st && Array.isArray(st.items));
				var hasHistoryDbItem = hasItems && st.items.some(function(i) { return !!(i && i.id === 'history_db'); });
				var hasHistoryDb = hasHistoryDbItem;
				var sqliteOnly = !!(caps && (caps.sqlite_only === true || caps.history_mode === 'sqlite'))
					|| !!(st && (st.sqlite_only === true || st.history_mode === 'sqlite'))
					|| (hasItems && st.items.some(function(i) { return !!(i && i.id === 'history_db' && i.sqlite_only === true); }));
				var isTiny = !!((caps && caps.storage_tier === 'tiny') || (st && st.storage_tier === 'tiny'));
				var rawTier = String((caps && caps.storage_tier) || (st && st.storage_tier) || (isTiny ? 'tiny' : 'balanced')).toLowerCase();
				var storageTier = (rawTier === 'tiny' || rawTier === 'balanced' || rawTier === 'archive') ? rawTier : 'balanced';
				var hasSqlite = hasHistoryDb || supports1s || sqliteOnly || !hasItems;
				var has1s = !isTiny && (supports1s || (!capsLoaded && hasSqlite && !isTiny));
				return { hasSqlite: hasSqlite, has1s: has1s, sqliteOnly: sqliteOnly, isTiny: isTiny, storageTier: storageTier };
			};
			// Empirically calibrated x86_64-musl (mallocng) VmRSS, SQLite-only history.db + logs.db WAL & gzip archive model (R^2 >= 0.9999)
			var calcPolicyBudget = function(p) {
				var opts = arguments[1] || getBudgetCaps();
				var rawTier = opts.storageTier || opts.storage_tier || opts.tier || (opts.isTiny ? 'tiny' : 'balanced');
				var storageTier = String(rawTier).toLowerCase();
				if (storageTier !== 'tiny' && storageTier !== 'balanced' && storageTier !== 'archive') storageTier = 'balanced';
				var isTiny = (storageTier === 'tiny');
				var has1s = isTiny ? false : (opts.has1s !== undefined ? !!opts.has1s : true);
				var d1m = p['1m'], d1h = p['1h'], d1d = p['1d'], dld = p.ld, dapp = p.app, dpr = p.pr, ddh = p.dh, dwp = p.wp;
				var kb = p.kb, ev = p.ev, dl = p.dl, fl = p.fl;
				var m2s = p.ts2s, bsec = normBsec(p.bsec), hours = p.tsH, flows = p.tsF, archiveDays = p.tsA;

				// logs.db (zora-logs-db): truncated steady logs.db + shm (R^2 = 0.99995) + pre-checkpoint active WAL headroom.
				// On Tiny tier, logs.db lives on /tmp/zora-logs.db (tmpfs): 0 Flash, counted in genRam instead.
				var logsDbSize = 0.06 + (dl * 0.0890 + fl * 0.1246 + ev * 0.2118) / 1024;
				var logsDbWal = (dl + fl + ev > 0) ? 0.35 : 0;
				var logsDbFlash = isTiny ? 0 : logsDbSize;

				// General RAM: HistoryDb VmRSS + LogsDb VmRSS (+tmpfs on Tiny) + misc state + TrafficRamState (+live.json).
				// v3 Lua legacy JSON model is retired (SQLite-only v4).
				var histRam = isTiny ? 3.65 : (4.20 + 0.0005 * Math.min(dapp, 365));
				var logsRam = isTiny ? (2.12 + logsDbSize) : (2.15 + Math.min(1.60, (dl + fl + ev) * 0.000032));
				var miscRam = (ddh * 12 + dwp * 40) / 1024;
				var genRam = histRam + logsRam + miscRam + 0.41;
				var genRamPeak = histRam + logsRam + miscRam + 1.89;

				// General Flash: SQLite-only history.db (+900s -wal + 32 KiB -shm, 90d hourly fold) + logs.db + misc logs/state.
				var miscFlash = (dld * 8 + ddh * 12 + dwp * 40) / 1024 + (kb * 2) / 1024 + 0.30;
				var appHr = Math.min(dapp, 90);
				var appFold = Math.max(0, dapp - 90);
				var walBase = 0.665 + 0.005 * Math.min(dapp, 365);
				var sqliteFlash = walBase + (d1m * 44.16 + d1h * 24.64 + d1d * 1.02 + appHr * 238.44 + appFold * 51.40 + dpr * 10.88) / 1024;
				var jsonFlash = 0;
				var genFlash = miscFlash + sqliteFlash + logsDbFlash;

				// Time-Slice 2s / 1s ring (typical 2s steady 15c×4a vs saturated 32c×8a; 2× frames when 1s enabled)
				var effF_2s = Math.min(flows, 50);
				var ram2sTyp = (m2s * 30 * (14.33 + effF_2s * 0.238)) / 1024;
				var peakFpm = has1s ? 60 : 30;
				var ram2sPeak = (m2s * peakFpm * (50.21 + flows * 0.245)) / 1024;

				// Time-Slice aggregated ring (hourly flush oscillates 1.0x -> 2.0x fph when archiving)
				var fph = 3600 / bsec;
				var aggFramesTyp = archiveDays > 0 ? (1.5 * fph) : (hours * fph);
				var aggFramesPeak = archiveDays > 0 ? (2.0 * fph) : (hours * fph);
				var effF_agg = Math.min(flows, 84);
				var ramAggTyp = (hours === 0 && archiveDays === 0) ? 0 : (aggFramesTyp * (22.9 + effF_agg * 0.178)) / 1024;
				var ramAggPeak = (hours === 0 && archiveDays === 0) ? 0 : (aggFramesPeak * (29.3 + flows * 0.235)) / 1024;

				// Time-Slice cold daily .jsonl.gz archive
				var perDayTyp = archiveDays > 0 ? ((3.65 + 0.0407 * effF_agg) * (60 / bsec)) : 0;
				var perDayPeak = archiveDays > 0 ? ((9.71 + 0.0375 * flows) * (60 / bsec)) : 0;
				var diskTsTyp = archiveDays > 0 ? (perDayTyp * archiveDays) : 0;
				var diskTsPeak = archiveDays > 0 ? (perDayPeak * archiveDays) : 0;

				var procBaseRam = 8.5; // zorad static musl idle VmRSS (~8.1-8.9 MiB measured on VM 200)
				var ram2sLive = has1s ? (ram2sTyp * 2) : ram2sTyp;
				var ramTotal = Math.max(0.5, procBaseRam + genRam + ram2sLive + ramAggTyp);
				var ramPeak = Math.max(0.5, procBaseRam + genRamPeak + ram2sPeak + ramAggPeak);
				var diskTotal = Math.max(0, genFlash + diskTsTyp);
				var diskPeak = Math.max(0, genFlash + (isTiny ? 0 : logsDbWal) + diskTsPeak);
				return {
					procBaseRam: procBaseRam,
					genRam: genRam, genRamPeak: genRamPeak,
					histRam: histRam, logsRam: logsRam,
					ram2s: ram2sTyp, ram2sTyp: ram2sTyp, ram2sLive: ram2sLive, ram2sPeak: ram2sPeak,
					ramAgg: ramAggTyp, ramAggTyp: ramAggTyp, ramAggPeak: ramAggPeak,
					ramTotal: ramTotal, ramPeak: ramPeak,
					genDisk: genFlash, genFlash: genFlash,
					sqliteFlash: sqliteFlash, logsDbFlash: logsDbFlash, logsDbWal: isTiny ? 0 : logsDbWal, jsonFlash: jsonFlash,
					diskPerDay: perDayTyp, perDayTyp: perDayTyp, diskPerDayPeak: perDayPeak, perDayPeak: perDayPeak,
					diskArchive: diskTsTyp, diskTsTyp: diskTsTyp, diskArchivePeak: diskTsPeak, diskTsPeak: diskTsPeak,
					diskTotal: diskTotal, diskPeak: diskPeak,
					hasSqlite: true, has1s: has1s, sqliteOnly: true, storageTier: storageTier
				};
			};
			var getRouterRamMb = function() {
				var sysD = self.sysData || {};
				var h = sysD.health || {};
				var mem = (h.memory && typeof h.memory === 'object') ? h.memory : {};
				if (Number(mem.total_kb) > 0) return Number(mem.total_kb) / 1024;
				if (Number(h.mem_total_kb) > 0) return Number(h.mem_total_kb) / 1024;
				var fd = sysD.featuresData || {};
				if (Number(fd.mem_total_mb) > 0) return Number(fd.mem_total_mb);
				return 0;
			};
			var getDiskAvailMb = function() {
				var sysD = self.sysData || {};
				var h = sysD.health || {};
				var gwSt = (h.gateway && h.gateway.storage && typeof h.gateway.storage === 'object') ? h.gateway.storage : {};
				if (Number(gwSt.avail_kb) > 0) return Number(gwSt.avail_kb) / 1024;
				var st = sysD.storage || {};
				if (st.mount && Number(st.mount.avail_bytes) > 0) return Number(st.mount.avail_bytes) / 1048576;
				if (Number(st.avail_bytes) > 0) return Number(st.avail_bytes) / 1048576;
				if (Number(st.flash_free_bytes) > 0) return Number(st.flash_free_bytes) / 1048576;
				return 0;
			};
			var savedPolicy = extractPolicy((s.storage && s.storage.policy) || {});
			var applyDeltaBadge = function(el, deltaMb) {
				if (!el) return;
				if (Math.abs(deltaMb) >= 0.1) {
					var isUp = deltaMb > 0;
					el.textContent = (isUp ? '+' : '-') + fmtEstMb(Math.abs(deltaMb));
					el.className = 'zora-ts-calc-delta mono tabular ' + (isUp ? 'is-up' : 'is-down');
					el.hidden = false;
				} else {
					el.textContent = '';
					el.className = 'zora-ts-calc-delta mono tabular';
					el.hidden = true;
				}
			};
			var syncSliderUI = function(cur) {
				var setValText = function(id, txt) {
					var el = stPolicyBox.querySelector('[data-sp-val="' + id + '"]');
					if (el) el.textContent = txt;
				};
				var setFieldDisabled = function(id, dis) {
					var wrap = stPolicyBox.querySelector('[data-sp-field="' + id + '"]');
					if (wrap) wrap.classList.toggle('is-disabled', !!dis);
					var inp = document.getElementById(id);
					if (inp && inp.tagName && inp.tagName.toLowerCase() === 'input') inp.disabled = !!dis;
				};
				setValText('zora-sp-1m', fmtDays(cur['1m']));
				setValText('zora-sp-1h', fmtDays(cur['1h']));
				setValText('zora-sp-1d', fmtDays(cur['1d']));
				setValText('zora-sp-ld', fmtDays(cur.ld));
				setValText('zora-sp-app', fmtDays(cur.app));
				setValText('zora-sp-pr', fmtDays(cur.pr));
				setValText('zora-sp-dh', fmtDays(cur.dh));
				setValText('zora-sp-wp', fmtDays(cur.wp));
				setValText('zora-sp-kb', fmtKb(cur.kb));
				setValText('zora-sp-ev', fmtRows(cur.ev));
				setValText('zora-sp-dl', fmtRows(cur.dl));
				setValText('zora-sp-fl', fmtRows(cur.fl));
				setValText('zora-sp-ts2s-m', fmtMin(cur.ts2s));
				var tsOff = (cur.tsH === 0 && cur.tsA === 0);
				var tsHDisabled = (cur.tsA > 0);
				setFieldDisabled('zora-sp-ts-bsec', tsOff);
				setValText('zora-sp-ts-bsec', tsOff ? zi18n.t('st.ts_off') : fmtBsec(cur.bsec));
				var bsecSeg = document.getElementById('zora-sp-ts-bsec');
				if (bsecSeg) {
					bsecSeg.setAttribute('data-ts-bsec', String(cur.bsec));
					bsecSeg.querySelectorAll('[data-ts-bsec-opt]').forEach(function(opt) {
						var on = Number(opt.getAttribute('data-ts-bsec-opt')) === cur.bsec;
						opt.classList.toggle('is-active', on);
						opt.setAttribute('aria-pressed', on ? 'true' : 'false');
						opt.disabled = tsOff;
					});
				}
				setFieldDisabled('zora-sp-ts1m-h', tsHDisabled);
				setValText('zora-sp-ts1m-h', tsHDisabled ? zi18n.t('st.ts_1m_archived') : (cur.tsH === 0 ? zi18n.t('st.ts_off') : (cur.tsH + 'h')));
				setFieldDisabled('zora-sp-ts1m-f', tsOff);
				setValText('zora-sp-ts1m-f', L(cur.tsF + ' 条/切片', cur.tsF + ' / slice'));
				setValText('zora-sp-ts-archive', cur.tsA === 0 ? zi18n.t('st.ts_archive_off_short') : fmtDays(cur.tsA));
				setValText('zora-sp-ts-max-mb', (isFinite(cur.tsMaxMb) ? cur.tsMaxMb : 128) + ' MB');
				stPolicyBox.querySelectorAll('.zora-sp-range').forEach(function(r) {
					var mn = Number(r.min), mx = Number(r.max), rv = Number(r.value);
					var pct = mx > mn ? Math.max(0, Math.min(100, ((rv - mn) / (mx - mn)) * 100)) : 0;
					r.style.setProperty('--pct', pct.toFixed(2) + '%');
				});
			};
			var syncTs1mEst = function(curPol) {
				var cur = curPol || readPolicy();
				syncSliderUI(cur);
				var customEl = document.getElementById('zora-ts-tier-custom');
				var matchedTier = false;
				stPolicyBox.querySelectorAll('[data-ts-tier]').forEach(function(b) {
					var t = TS_TIERS[b.getAttribute('data-ts-tier')];
					var match = !!(t && cur.ts2s === t.ts2s && cur.bsec === t.bsec && (t.tsA > 0 ? cur.tsA === t.tsA : (cur.tsA === 0 && cur.tsH === t.tsH)) && cur.tsF === t.tsF);
					if (match) matchedTier = true;
					b.classList.toggle('is-active', match);
					b.setAttribute('aria-pressed', match ? 'true' : 'false');
				});
				if (customEl) customEl.hidden = matchedTier;

				var budgetCaps = getBudgetCaps();
				var est = calcPolicyBudget(cur, budgetCaps);
				var base = calcPolicyBudget(savedPolicy, budgetCaps);

				var ramValEl = document.getElementById('zora-ts-calc-ram-val');
				var ramPctEl = document.getElementById('zora-ts-calc-ram-pct');
				var ramBarEl = document.getElementById('zora-ts-calc-ram-bar');
				var ramSubEl = document.getElementById('zora-ts-calc-ram-sub');
				var ramDeltaEl = document.getElementById('zora-ts-calc-ram-delta');
				if (ramValEl) ramValEl.textContent = '~' + fmtEstMb(est.ramTotal);
				if (ramSubEl) ramSubEl.textContent = zi18n.t('st.ts_calc_ram_split', { proc: fmtEstMb(est.procBaseRam), gen: fmtEstMb(est.genRam), m2s: fmtEstMb(est.ram2sLive), agg: fmtEstMb(est.ramAgg), peak: fmtEstMb(est.ramPeak) });
				applyDeltaBadge(ramDeltaEl, est.ramTotal - base.ramTotal);
				var routerRamMb = getRouterRamMb();
				if (routerRamMb > 0) {
					var ramPct = (est.ramTotal / routerRamMb) * 100;
					var ramPeakPct = (est.ramPeak / routerRamMb) * 100;
					if (ramPctEl) {
						ramPctEl.textContent = zi18n.t('st.ts_calc_of', { tot: fmtEstMb(routerRamMb), pct: fmtPct(ramPct) });
						ramPctEl.hidden = false;
					}
					if (ramBarEl) {
						ramBarEl.style.width = Math.max(2, Math.min(100, ramPct)).toFixed(1) + '%';
						ramBarEl.className = 'zora-ts-meter-fill ' + ((ramPct > 15 || ramPeakPct > 40) ? 'is-danger' : ((ramPct >= 5 || ramPeakPct > 25) ? 'is-warn' : 'is-ok'));
					}
				} else {
					if (ramPctEl) { ramPctEl.textContent = ''; ramPctEl.hidden = true; }
					if (ramBarEl) {
						var fbRamPct = Math.max(2, Math.min(100, (est.ramTotal / 128) * 100));
						ramBarEl.style.width = fbRamPct.toFixed(1) + '%';
						ramBarEl.className = 'zora-ts-meter-fill ' + ((est.ramTotal > 96 || est.ramPeak > 128) ? 'is-danger' : ((est.ramTotal >= 32 || est.ramPeak > 64) ? 'is-warn' : 'is-ok'));
					}
				}

				var diskValEl = document.getElementById('zora-ts-calc-disk-val');
				var diskPctEl = document.getElementById('zora-ts-calc-disk-pct');
				var diskBarEl = document.getElementById('zora-ts-calc-disk-bar');
				var diskSubEl = document.getElementById('zora-ts-calc-disk-sub');
				var diskDeltaEl = document.getElementById('zora-ts-calc-disk-delta');
				if (diskValEl) diskValEl.textContent = '~' + fmtEstMb(est.diskTotal);
				applyDeltaBadge(diskDeltaEl, est.diskTotal - base.diskTotal);
				if (diskSubEl) {
					diskSubEl.textContent = cur.tsA > 0
						? zi18n.t('st.ts_calc_disk_split', { gen: fmtEstMb(est.genDisk), arch: fmtEstMb(est.diskArchive), day: fmtEstMb(est.diskPerDay), days: cur.tsA, peak: fmtEstMb(est.diskPeak) })
						: zi18n.t('st.ts_calc_disk_off', { gen: fmtEstMb(est.genDisk) });
				}
				var diskAvailMb = getDiskAvailMb();
				if (diskAvailMb > 0) {
					var diskPct = (est.diskTotal / diskAvailMb) * 100;
					var diskPeakPct = (est.diskPeak / diskAvailMb) * 100;
					if (diskPctEl) {
						diskPctEl.textContent = zi18n.t('st.ts_calc_of_avail', { tot: fmtEstMb(diskAvailMb), pct: fmtPct(diskPct) });
						diskPctEl.hidden = false;
					}
					if (diskBarEl) {
						diskBarEl.style.width = Math.max(est.diskTotal > 0 ? 2 : 0, Math.min(100, diskPct)).toFixed(1) + '%';
						diskBarEl.className = 'zora-ts-meter-fill ' + ((diskPct > 80 || diskPeakPct > 100) ? 'is-danger' : ((diskPct >= 50 || diskPeakPct > 90) ? 'is-warn' : 'is-ok'));
					}
				} else {
					if (diskPctEl) { diskPctEl.textContent = ''; diskPctEl.hidden = true; }
					if (diskBarEl) {
						var fbDiskPct = Math.max(est.diskTotal > 0 ? 2 : 0, Math.min(100, (est.diskTotal / 1024) * 100));
						diskBarEl.style.width = fbDiskPct.toFixed(1) + '%';
						diskBarEl.className = 'zora-ts-meter-fill ' + ((est.diskTotal > 1024 || est.diskPeak > 2048) ? 'is-danger' : ((est.diskTotal >= 512 || est.diskPeak > 1024) ? 'is-warn' : 'is-ok'));
					}
				}
			};
			self._syncTs1mEst = syncTs1mEst;
			var syncPresetHighlight = function() {
				var cur = readPolicy();
				syncTs1mEst(cur);
				stPolicyBox.querySelectorAll('[data-st-preset]').forEach(function(b) {
					var p = ST_PRESETS[b.getAttribute('data-st-preset')];
					var match = !!(p && cur['1m'] === p['1m'] && cur['1h'] === p['1h'] && cur['1d'] === p['1d'] && cur.ld === p.ld && cur.app === p.app && cur.pr === p.pr && cur.dh === p.dh && cur.wp === p.wp && cur.kb === p.kb && cur.ev === p.ev && cur.dl === p.dl && cur.fl === p.fl && cur.ts2s === p.ts2s && cur.bsec === p.bsec && (p.tsA > 0 ? cur.tsA === p.tsA : (cur.tsA === 0 && cur.tsH === p.tsH)) && cur.tsF === p.tsF);
					b.classList.toggle('is-active', match);
					b.setAttribute('aria-pressed', match ? 'true' : 'false');
				});
			};
			stPolicyBox.addEventListener('input', syncPresetHighlight);
			stPolicyBox.addEventListener('change', syncPresetHighlight);
			var bsecSegEl = document.getElementById('zora-sp-ts-bsec');
			if (bsecSegEl) {
				bsecSegEl.addEventListener('click', function(ev) {
					var btn = ev.target && ev.target.closest ? ev.target.closest('[data-ts-bsec-opt]') : null;
					if (!btn || btn.disabled) return;
					setSpVal('zora-sp-ts-bsec', Number(btn.getAttribute('data-ts-bsec-opt')));
					syncPresetHighlight();
					var sb = document.getElementById('zora-sp-save');
					if (sb) sb.classList.add('is-dirty');
					self.updateDirtyBar();
				});
			}
			stPolicyBox.querySelectorAll('[data-ts-tier]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var t = TS_TIERS[btn.getAttribute('data-ts-tier')];
					if (!t) return;
					setSpVal('zora-sp-ts2s-m', t.ts2s);
					setSpVal('zora-sp-ts-bsec', t.bsec);
					setSpVal('zora-sp-ts1m-h', t.tsH);
					setSpVal('zora-sp-ts1m-f', t.tsF);
					setSpVal('zora-sp-ts-archive', t.tsA);
					syncPresetHighlight();
					var sb = document.getElementById('zora-sp-save');
					if (sb) sb.classList.add('is-dirty');
					self.updateDirtyBar();
					toast(L('已填入「' + t.label + '」采样档位，点击「保存策略」生效', 'Applied "' + t.label + '" Time-Slice profile — click Save Policy to apply'), 'info');
				});
			});
			stPolicyBox.querySelectorAll('[data-st-preset]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var p = ST_PRESETS[btn.getAttribute('data-st-preset')];
					if (!p) return;
					setSpVal('zora-sp-1m', p['1m']);
					setSpVal('zora-sp-1h', p['1h']);
					setSpVal('zora-sp-1d', p['1d']);
					setSpVal('zora-sp-ld', p.ld);
					setSpVal('zora-sp-app', p.app);
					setSpVal('zora-sp-pr', p.pr);
					setSpVal('zora-sp-dh', p.dh);
					setSpVal('zora-sp-wp', p.wp);
					setSpVal('zora-sp-kb', p.kb);
					setSpVal('zora-sp-ev', p.ev);
					setSpVal('zora-sp-dl', p.dl);
					setSpVal('zora-sp-fl', p.fl);
					setSpVal('zora-sp-ts2s-m', p.ts2s);
					setSpVal('zora-sp-ts-bsec', p.bsec);
					setSpVal('zora-sp-ts1m-h', p.tsH);
					setSpVal('zora-sp-ts1m-f', p.tsF);
					setSpVal('zora-sp-ts-archive', p.tsA);
					syncPresetHighlight();
					var sb = document.getElementById('zora-sp-save');
					if (sb) sb.classList.add('is-dirty');
					self.updateDirtyBar();
					toast(L('已填入「' + p.label + '」预设，点击「保存策略」生效', 'Applied "' + p.label + '" preset — click Save Policy to apply'), 'info');
				});
			});
			syncPresetHighlight();
			var spSaveBtn = document.getElementById('zora-sp-save');
			if (spSaveBtn) {
				spSaveBtn.addEventListener('click', function() {
					var specs = [
						{ id: 'zora-sp-1m',         key: 'traffic_1m_days',        min: 1,   max: 90,    label: L('1 分钟流量明细', '1m Traffic') },
						{ id: 'zora-sp-1h',         key: 'traffic_1h_days',        min: 7,   max: 365,   label: L('小时流量历史', 'Hourly Traffic') },
						{ id: 'zora-sp-1d',         key: 'traffic_1d_days',        min: 30,  max: 730,   label: L('每日流量汇总', 'Daily Traffic') },
						{ id: 'zora-sp-ld',         key: 'ledger_days',            min: 7,   max: 365,   label: L('代理节点账本', 'Proxy Ledger') },
						{ id: 'zora-sp-app',        key: 'app_days',               min: 3,   max: 365,   label: L('应用识别历史', 'App History') },
						{ id: 'zora-sp-pr',         key: 'presence_days',          min: 1,   max: 365,   label: L('在线状态记录', 'Presence History') },
						{ id: 'zora-sp-dh',         key: 'dnshits_days',           min: 1,   max: 365,   label: L('DNS 拦截历史', 'DNS Block History') },
						{ id: 'zora-sp-wp',         key: 'wan_pulse_days',         min: 1,   max: 90,    label: L('延迟监测历史', 'Latency History') },
						{ id: 'zora-sp-kb',         key: 'log_max_kb',             min: 64,  max: 16384, label: L('单日志上限 (KB)', 'Log Cap (KB)') },
						{ id: 'zora-sp-ev',         key: 'evlog_max_lines',        min: 200, max: 20000, label: L('运行日志条数', 'Event Log Lines') },
						{ id: 'zora-sp-dl',         key: 'dns_log_max_rows',       min: 500, max: 20000, label: L('DNS 查询日志条数', 'DNS Query Log Rows') },
						{ id: 'zora-sp-fl',         key: 'flow_log_max_rows',      min: 500, max: 20000, label: L('连接流日志条数', 'Flow History Rows') },
						{ id: 'zora-sp-ts2s-m',     key: 'timeslice_2s_minutes',   min: 5,   max: 60,    label: zi18n.t('st.ts_2s_min') },
						{ id: 'zora-sp-ts-bsec',    key: 'timeslice_bucket_sec',   min: 10,  max: 60,    label: zi18n.t('st.ts_bucket_sec'), snap: [10, 30, 60] },
						{ id: 'zora-sp-ts1m-h',     key: 'timeslice_1m_hours',     min: 0,   max: 48,    label: zi18n.t('st.ts_1m_hours') },
						{ id: 'zora-sp-ts1m-f',     key: 'timeslice_1m_max_flows',   min: 10,  max: 500,   label: zi18n.t('st.ts_1m_flows') },
						{ id: 'zora-sp-ts-archive', key: 'timeslice_archive_days',   min: 0,   max: 365,   label: zi18n.t('st.ts_archive_days') },
						{ id: 'zora-sp-ts-max-mb',  key: 'timeslice_archive_max_mb', min: 16,  max: 2048,  label: L('归档空间上限 (MB)', 'Archive Disk Cap (MB)') }
					];
					var payload = {};
					for (var si = 0; si < specs.length; si++) {
						var spc = specs[si];
						var el = document.getElementById(spc.id);
						var n = getSpVal(spc.id, NaN);
						if (!isFinite(n) || n < spc.min || n > spc.max) {
							toast(L(spc.label + ' 需在 ' + spc.min + '–' + spc.max + ' 范围内', spc.label + ' must be between ' + spc.min + ' and ' + spc.max), 'warn');
							if (el) { try { el.focus(); } catch (err) {} }
							return;
						}
						var rounded = Math.round(n);
						if (spc.snap && spc.snap.indexOf(rounded) === -1) {
							rounded = rounded <= 20 ? 10 : (rounded <= 45 ? 30 : 60);
						}
						payload[spc.key] = rounded;
					}
					spSaveBtn.disabled = true;
					zrpc.callStoragePolicySet(JSON.stringify(payload)).then(function(r) {
						var pol = (r && r.policy) || payload;
						setSpVal('zora-sp-1m', pol.traffic_1m_days);
						setSpVal('zora-sp-1h', pol.traffic_1h_days);
						setSpVal('zora-sp-1d', pol.traffic_1d_days);
						setSpVal('zora-sp-ld', pol.ledger_days);
						setSpVal('zora-sp-app', pol.app_days);
						setSpVal('zora-sp-pr', pol.presence_days);
						setSpVal('zora-sp-dh', pol.dnshits_days);
						setSpVal('zora-sp-wp', pol.wan_pulse_days != null ? pol.wan_pulse_days : payload.wan_pulse_days);
						setSpVal('zora-sp-kb', pol.log_max_kb);
						setSpVal('zora-sp-ev', pol.evlog_max_lines);
						setSpVal('zora-sp-dl', pol.dns_log_max_rows != null ? pol.dns_log_max_rows : payload.dns_log_max_rows);
						setSpVal('zora-sp-fl', pol.flow_log_max_rows != null ? pol.flow_log_max_rows : payload.flow_log_max_rows);
						setSpVal('zora-sp-ts2s-m', pol.timeslice_2s_minutes != null ? pol.timeslice_2s_minutes : payload.timeslice_2s_minutes);
						setSpVal('zora-sp-ts-bsec', pol.timeslice_bucket_sec != null ? pol.timeslice_bucket_sec : payload.timeslice_bucket_sec);
						setSpVal('zora-sp-ts1m-h', pol.timeslice_1m_hours != null ? pol.timeslice_1m_hours : payload.timeslice_1m_hours);
						setSpVal('zora-sp-ts1m-f', pol.timeslice_1m_max_flows != null ? pol.timeslice_1m_max_flows : payload.timeslice_1m_max_flows);
						setSpVal('zora-sp-ts-archive', pol.timeslice_archive_days != null ? pol.timeslice_archive_days : payload.timeslice_archive_days);
						setSpVal('zora-sp-ts-max-mb', pol.timeslice_archive_max_mb != null ? pol.timeslice_archive_max_mb : payload.timeslice_archive_max_mb);
						savedPolicy = extractPolicy(pol, payload);
						if (self.sysData && self.sysData.storage) self.sysData.storage.policy = pol;
						syncPresetHighlight();
						spSaveBtn.classList.remove('is-dirty');
						self.updateDirtyBar();
						toast(L('存储保留策略已保存并生效', 'Storage retention policy saved'), 'ok');
						return self.refreshStorageCard();
					}).catch(function(e) {
						toast(e.message || L('保存策略失败', 'Failed to save storage policy'), 'danger');
					}).finally(function() {
						spSaveBtn.disabled = false;
					});
				});
			}
		}

		var trafficResetBtn = document.getElementById('zora-st-traffic-reset');
		if (trafficResetBtn) {
			trafficResetBtn.addEventListener('click', function() {
				zConfirm(
					L('实时流量曲线、1 分钟/小时/日历史流量（/etc/zora 与 /tmp）将被全部清零且无法恢复；不影响防火墙封禁、设备别名、QoS 或任何配置。', 'Live traffic ring and 1m/1h/1d traffic history (/etc/zora & /tmp) will be permanently wiped and cannot be recovered. Firewall rules, aliases, QoS & settings are untouched.'),
					{
						title: L('确认彻底清空全部流量统计？', 'Permanently reset all traffic stats?'),
						confirmText: L('确认彻底清空', 'Wipe Traffic Stats'),
						danger: true
					}
				).then(function(ok) {
					if (!ok) return;
					trafficResetBtn.disabled = true;
					return zrpc.callTrafficReset().then(function(res) {
						if (res && res.success === false) {
							throw new Error(res.error || L('重置流量统计失败', 'Failed to reset traffic stats'));
						}
						toast(L('全部流量统计已重置清零', 'All traffic stats have been reset'), 'ok');
						return self.refreshStorageCard();
					}).catch(function(e) {
						toast((e && e.message) || L('重置流量统计失败', 'Failed to reset traffic stats'), 'danger');
					}).finally(function() {
						trafficResetBtn.disabled = false;
					});
				});
			});
		}

		var bkExport = document.getElementById('zora-bk-export');
		if (bkExport) {
			bkExport.addEventListener('click', function() {
				bkExport.disabled = true;
				zrpc.callExportConfig().then(function(res) {
					if (!res || res.success === false || !res.data)
						throw new Error((res && res.error) || L('导出失败', 'Export failed'));
					var d = new Date();
					var p = function(x) { return (x < 10 ? '0' : '') + x; };
					var name = 'zora-backup-' + d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + '.json';
					var omitted = Array.isArray(res.omitted_large_keys) ? res.omitted_large_keys : [];
					var payloadObj = { version: res.version || 1, data: res.data };
					if (omitted.length) {
						payloadObj.truncated = true;
						payloadObj.omitted_large_keys = omitted;
					}
					var jsonStr = JSON.stringify(payloadObj, null, 2);
					var blob = new Blob([jsonStr], { type: 'application/json;charset=utf-8' });
					var url = URL.createObjectURL(blob);
					var a = document.createElement('a');
					a.href = url;
					a.download = name;
					document.body.appendChild(a);
					a.click();
					document.body.removeChild(a);
					setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
					var kb = Math.max(1, Math.round(jsonStr.length / 1024));
					if (omitted.length) {
						toast(L('已导出 ', 'Exported ') + name + ' (' + kb + ' KB)' + L('；已跳过超大文件: ', '; skipped oversized: ') + omitted.join(', '), 'warn');
					} else {
						toast(L('已导出配置备份 ', 'Exported config backup ') + name + ' (' + kb + ' KB)', 'ok');
					}
				}).catch(function(e) {
					toast(e.message || L('导出失败', 'Export failed'), 'danger');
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
				zConfirm(L('确认使用备份文件 ' + f.name + ' 覆盖当前全部配置与列表？', 'Overwrite current configuration with ' + f.name + '?'), {
					title: L('导入备份配置', 'Import Backup'),
					confirmText: L('覆盖导入', 'Import'),
					danger: true
				}).then(function(ok) {
					if (!ok) {
						bkFile.value = '';
						bkChip.textContent = L('未选择备份文件', 'No backup file selected');
						bkChip.classList.remove('has-file');
						return;
					}
					return zrpc.uploadFile('config', 'zora-backup.json', f).then(function(upRes) {
						if (upRes && (upRes.ok === false || upRes.success === false))
							throw new Error(upRes.error || L('文件上传失败', 'Upload failed'));
						return zrpc.callImportFile('zora-backup.json');
					}).then(function(res) {
						bkFile.value = '';
						toast(L('配置已恢复 (' + (res.imported || 0) + ' 个模块)', 'Configuration restored (' + (res.imported || 0) + ' modules)'), 'ok');
						self.renderSystem(true);
					}).catch(function(e) {
						bkFile.value = '';
						bkChip.textContent = L('未选择备份文件', 'No backup file selected');
						bkChip.classList.remove('has-file');
						toast(e.message || L('恢复失败', 'Restore failed'), 'danger');
					});
				});
			});
		}

		var dbBackupCreate = document.getElementById('zora-db-backup-create');
		if (dbBackupCreate) {
			dbBackupCreate.addEventListener('click', function() {
				var kindEl = document.getElementById('zora-db-backup-kind');
				var kind = kindEl ? String(kindEl.value || 'all') : 'all';
				if (typeof zrpc.callBackupCreate !== 'function') {
					toast(L('SQLite 快照备份 RPC 不可用', 'SQLite snapshot backup RPC unavailable'), 'warn');
					return;
				}
				dbBackupCreate.disabled = true;
				zrpc.callBackupCreate(kind).then(function(res) {
					if (!res || res.success === false || res.ok === false) throw new Error((res && (res.error || res.message)) || L('快照创建失败', 'Snapshot failed'));
					var where = res.path || res.file || res.snapshot;
					var dlFile = String(res.file || (where ? String(where).replace(/^.*[\\/]/, '') : '')).trim();
					var size = (res.bytes != null && isFinite(Number(res.bytes)) && Number(res.bytes) > 0) ? (' (' + fmtBytes(Number(res.bytes)) + ')') : '';
					toast(L('SQLite 快照已创建', 'SQLite snapshot created') + (where ? (' · ' + where) : '') + size, 'ok');
					var resBox = document.getElementById('zora-db-backup-result');
					if (resBox && dlFile && typeof zrpc.downloadBackup === 'function') {
						resBox.hidden = false;
						resBox.innerHTML = '<span class="zora-file-chip has-file mono">' + esc(dlFile + size) + '</span>' +
							'<button type="button" class="btn-tactile is-primary" id="zora-db-backup-dl">' + esc(L('下载快照', 'Download')) + '</button>';
						var dlBtn = resBox.querySelector('#zora-db-backup-dl');
						if (dlBtn) {
							dlBtn.addEventListener('click', function() {
								dlBtn.disabled = true;
								zrpc.downloadBackup(dlFile).then(function() {
									toast(L('已开始下载 ', 'Downloading ') + dlFile, 'ok');
								}).catch(function(err) {
									toast(L('下载失败: ', 'Download failed: ') + ((err && err.message) || L('未知错误', 'Unknown error')), 'danger');
								}).finally(function() { dlBtn.disabled = false; });
							});
						}
					}
					refreshBackupList(self);
				}).catch(function(e) {
					toast(L('快照创建失败: ', 'Snapshot failed: ') + ((e && e.message) || L('未知错误', 'Unknown error')), 'danger');
				}).finally(function() { dbBackupCreate.disabled = false; });
			});
		}

		var dbRestoreFile = document.getElementById('zora-db-restore-file');
		var dbRestoreChip = document.getElementById('zora-db-restore-chip');
		if (dbRestoreFile && dbRestoreChip) {
			dbRestoreFile.addEventListener('change', function() { self.handleDbRestoreFileChange(dbRestoreFile, dbRestoreChip); });
		}
		refreshBackupList(self);

		var bkTxtBtn = document.getElementById('zora-bk-import-txt');
		if (bkTxtBtn) {
			bkTxtBtn.addEventListener('click', function() {
				var ta = document.getElementById('zora-bk-text');
				var payload = ta ? ta.value.trim() : '';
				if (!payload) { toast(L('请先粘贴备份 JSON 文本', 'Paste backup JSON text first'), 'warn'); return; }
				zConfirm(L('确认导入此备份并覆盖当前配置？', 'Import this backup and overwrite current configuration?'), {
					title: L('导入备份配置', 'Import Backup'),
					confirmText: L('覆盖导入', 'Import'),
					danger: true
				}).then(function(ok) {
					if (!ok) return;
					bkTxtBtn.disabled = true;
					return zrpc.callImport(payload).then(function(res) {
						if (res && res.success === false) throw new Error(res.error || L('导入失败', 'Import failed'));
						toast(L('已恢复 ' + (res.imported || 0) + ' 个配置模块', 'Restored ' + (res.imported || 0) + ' modules'), 'ok');
						self.renderSystem(true);
					}).catch(function(e) {
						toast(e.message || L('导入失败', 'Import failed'), 'danger');
					}).finally(function() { bkTxtBtn.disabled = false; });
				});
			});
		}
		bindApiTokensHandlers(self);
		this._consumePendingFocus();
	}
});
