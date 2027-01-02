'use strict';
'require baseclass';
'require zora.dom as dom';
'require zora.i18n as zi18n';
'require zora.rpc as zrpc';
'require zora.icons as zicons';
'require zora.ui_controls as zui';
'require zora.widgets as zwidgets';
'require zora.settings.shared as S';

var esc = S.esc, pad2 = S.pad2, safeCall = S.safeCall, fmtBytes = S.fmtBytes, toast = S.toast, COPY_SVG = S.COPY_SVG, L = S.L, fmtNum = S.fmtNum, toggleRow = S.toggleRow, copyWithToast = S.copyWithToast, zConfirm = S.zConfirm, formatGeoHtml = S.formatGeoHtml, getEvlogPollSec = S.getEvlogPollSec, normalizeLogsSubtab = S.normalizeLogsSubtab, setCollapseOpen = S.setCollapseOpen;

function fmtLogTime(ts) {
	var n = Number(ts) || 0;
	if (!n) return '--/-- --:--:--';
	var d = new Date(n > 1e12 ? n : (n * 1000));
	return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
}
function fmtLogTimeFull(ts) {
	var n = Number(ts) || 0;
	if (!n) return '0000-00-00 00:00:00';
	var d = new Date(n > 1e12 ? n : (n * 1000));
	return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
}
function fmtLogHms(ts) {
	var n = Number(ts) || 0;
	if (!n) return '--:--:--';
	var d = new Date(n > 1e12 ? n : (n * 1000));
	return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
}
function fmtFlowDuration(ts, startTs) {
	var end = Number(ts) || 0, start = Number(startTs) || 0;
	if (!end || !start || end < start) return '';
	var sec = Math.floor(end - start);
	if (sec < 1) return '<1s';
	if (sec < 60) return sec + 's';
	if (sec < 3600) {
		var m = Math.floor(sec / 60), s = sec % 60;
		return s ? (m + 'm ' + s + 's') : (m + 'm');
	}
	var h = Math.floor(sec / 3600), rm = Math.floor((sec % 3600) / 60);
	return rm ? (h + 'h ' + rm + 'm') : (h + 'h');
}

function normalizeLogLevel(raw) {
	var s = String(raw || 'info').toLowerCase();
	if (s === 'err' || s === 'error' || s === 'crit' || s === 'fatal') return 'error';
	if (s === 'warn' || s === 'warning') return 'warn';
	return (s === 'debug' || s === 'trace') ? 'debug' : 'info';
}
function hasLogMeta(meta) {
	if (meta == null) return false;
	if (typeof meta === 'string') return meta.trim().length > 0;
	if (Array.isArray(meta)) return meta.length > 0;
	return typeof meta === 'object' ? Object.keys(meta).length > 0 : true;
}
function formatLogMeta(meta) {
	if (!hasLogMeta(meta)) return '';
	if (typeof meta === 'string') return meta.trim();
	try { return JSON.stringify(meta, null, 2); } catch (e) { return String(meta); }
}
function formatLogMetaInline(meta) {
	if (!hasLogMeta(meta)) return '';
	if (typeof meta === 'string') return meta.replace(/\s+/g, ' ').trim();
	try { return JSON.stringify(meta); } catch (e) { return String(meta); }
}
function logSourceLabel(src) {
	var k = String(src || 'system').toLowerCase();
	return (k === 'auth' || k === 'action' || k === 'daemon' || k === 'system') ? zi18n.t('logs.src_' + k) : (src || zi18n.t('logs.src_system'));
}

function highlightLogText(raw, query) {
	var text = String(raw == null ? '' : raw);
	var q = String(query == null ? '' : query).trim();
	if (!q) return esc(text);
	var lower = text.toLowerCase(), needle = q.toLowerCase();
	if (lower.indexOf(needle) === -1) return esc(text);
	var out = [], pos = 0, idx, step = q.length;
	if (step <= 0) return esc(text);
	while ((idx = lower.indexOf(needle, pos)) !== -1) {
		out.push(esc(text.slice(pos, idx)));
		out.push('<mark class="zora-evlog-mark">' + esc(text.slice(idx, idx + step)) + '</mark>');
		pos = idx + step;
	}
	out.push(esc(text.slice(pos)));
	return out.join('');
}

return baseclass.extend({
	/* ======================================================================
	   SECTION 8: LOGS CENTER (EVENT LOG | DNS QUERY LOG | FLOW HISTORY LOG)
	   ====================================================================== */
	stopLogsPoll: function() {
		if (this._logsPollTimer) { clearInterval(this._logsPollTimer); this._logsPollTimer = null; }
		if (this._logsSearchTimer) { clearTimeout(this._logsSearchTimer); this._logsSearchTimer = null; }
		if (this._dnsLogSearchTimer) { clearTimeout(this._dnsLogSearchTimer); this._dnsLogSearchTimer = null; }
		if (this._flowLogSearchTimer) { clearTimeout(this._flowLogSearchTimer); this._flowLogSearchTimer = null; }
	},

	updateLogsLatestButton: function(awayOverride) {
		var listEl = this.byId('zora-evlog-list');
		var btn = this.byId('zora-evlog-latest');
		if (!btn) return;
		var away = (awayOverride !== undefined) ? !!awayOverride : !!(listEl && listEl.scrollTop > 12);
		btn.hidden = !away;
		btn.setAttribute('aria-hidden', away ? 'false' : 'true');
		if (listEl) listEl._zoraAway = away;
	},

	isLogsAutoPausedByPage: function() {
		if (this._logsSubtab === 'dns') return !!(this._dnsLogState && Number(this._dnsLogState.offset) > 0);
		if (this._logsSubtab === 'flows') return !!(this._flowLogState && Number(this._flowLogState.offset) > 0);
		return false;
	},

	refreshActiveLogs: function() {
		if (this._logsSubtab === 'dns') return this.loadDnsLog(false);
		if (this._logsSubtab === 'flows') return this.loadFlowLog(false);
		return this.loadLogs(false);
	},

	syncLogsPollTimer: function() {
		var self = this;
		if (this._logsPollTimer) { clearInterval(this._logsPollTimer); this._logsPollTimer = null; }
		var evSec = getEvlogPollSec();
		var autoOn = !!this._logsAuto;
		var pausedByPage = autoOn && this.isLogsAutoPausedByPage();
		var autoBtn = this.byId('zora-logs-auto');
		if (autoBtn) {
			autoBtn.classList.toggle('is-primary', autoOn && !pausedByPage);
			autoBtn.classList.toggle('is-paused', pausedByPage);
			autoBtn.setAttribute('aria-pressed', autoOn ? 'true' : 'false');
			var lbl = autoOn
				? (pausedByPage ? L('自动刷新（翻页暂停）', 'Auto (paused)') : zi18n.t('logs.auto_on', { sec: evSec }))
				: zi18n.t('logs.auto_off');
			autoBtn.innerHTML = (autoOn ? '<span class="zora-logs-auto-dot" aria-hidden="true"></span>' : '') + '<span>' + esc(lbl) + '</span>';
		}
		if (this.section === 'logs' && autoOn) {
			this._logsPollTimer = setInterval(function() {
				if (self.section !== 'logs' || !self.hostEl || self.hostEl.hidden) { self.stopLogsPoll(); return; }
				if (document.hidden || self.isLogsAutoPausedByPage()) return;
				if (self._logsSubtab === 'dns' || self._logsSubtab === 'flows') {
					var wrap = self.byId(self._logsSubtab === 'dns' ? 'zora-dnslog-wrap' : 'zora-flowlog-wrap');
					if (wrap && wrap.querySelector('tbody tr:hover')) return;
				}
				self.refreshActiveLogs();
			}, evSec * 1000);
		}
	},

	renderLogs: function(silent) {
		var self = this;
		if (window._zoraPendingLogsSubtab) {
			this._logsSubtab = normalizeLogsSubtab(window._zoraPendingLogsSubtab);
			window._zoraPendingLogsSubtab = null;
		} else {
			this._logsSubtab = normalizeLogsSubtab(this._logsSubtab);
		}

		var subtabs = [
			{ id: 'events', label: zi18n.t('logs.tab_events') },
			{ id: 'dns',    label: zi18n.t('logs.tab_dns') },
			{ id: 'flows',  label: zi18n.t('logs.tab_flows') }
		];

		var autoOn = !!this._logsAuto;
		this.bodyEl.innerHTML =
			'<div class="zora-settings-grid">' +
				'<div class="zora-logs-subtabs-bar" style="grid-column:1 / -1;">' +
					'<div class="seg-control zora-logs-subtabs" role="tablist" aria-label="' + esc(zi18n.t('logs.title')) + '">' +
						subtabs.map(function(tab) {
							var on = self._logsSubtab === tab.id;
							return '<button type="button" class="seg-btn' + (on ? ' is-active' : '') + '" role="tab" data-logs-subtab="' + esc(tab.id) + '" aria-selected="' + (on ? 'true' : 'false') + '">' + esc(tab.label) + '</button>';
						}).join('') +
					'</div>' +
					'<div class="zora-logs-top-acts">' +
						'<button type="button" class="btn-tactile zora-logs-auto-btn' + (autoOn ? ' is-primary' : '') + '" id="zora-logs-auto" data-logs-auto="1" aria-pressed="' + (autoOn ? 'true' : 'false') + '">' + (autoOn ? '<span class="zora-logs-auto-dot" aria-hidden="true"></span>' : '') + '<span>' + esc(autoOn ? zi18n.t('logs.auto_on', { sec: getEvlogPollSec() }) : zi18n.t('logs.auto_off')) + '</span></button>' +
						'<button type="button" class="btn-tactile" id="zora-logs-refresh">' + esc(zi18n.t('common.refresh')) + '</button>' +
					'</div>' +
				'</div>' +
				'<div id="zora-logs-panel" style="grid-column:1 / -1;"></div>' +
			'</div>';

		this.bodyEl.querySelectorAll('[data-logs-subtab]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				self.switchLogsSubtab(btn.getAttribute('data-logs-subtab') || 'events');
			});
		});

		var topAutoBtn = this.byId('zora-logs-auto');
		if (topAutoBtn) {
			topAutoBtn.addEventListener('click', function() {
				self._logsAuto = !self._logsAuto;
				self.syncLogsPollTimer();
				if (self._logsAuto && !self.isLogsAutoPausedByPage()) self.refreshActiveLogs();
			});
		}
		var topRefBtn = this.byId('zora-logs-refresh');
		if (topRefBtn) {
			topRefBtn.addEventListener('click', function() {
				topRefBtn.disabled = true;
				Promise.resolve(self.refreshActiveLogs()).finally(function() { topRefBtn.disabled = false; });
			});
		}

		this.renderActiveLogsPanel(silent);
		this.syncLogsPollTimer();
		this._consumePendingAnchor();
	},

	switchLogsSubtab: function(rawSub, silent) {
		var sub = normalizeLogsSubtab(rawSub);
		this._logsSubtab = sub;
		window._zoraPendingLogsSubtab = null;
		if (this.bodyEl) {
			this.bodyEl.querySelectorAll('[data-logs-subtab]').forEach(function(btn) {
				var on = btn.getAttribute('data-logs-subtab') === sub;
				btn.classList.toggle('is-active', on);
				btn.setAttribute('aria-selected', on ? 'true' : 'false');
			});
		}
		this.renderActiveLogsPanel(silent);
		this.syncLogsPollTimer();
	},

	renderActiveLogsPanel: function(silent) {
		if (this._logsSubtab === 'dns') this.renderLogsDnsPanel(silent);
		else if (this._logsSubtab === 'flows') this.renderLogsFlowsPanel(silent);
		else this.renderLogsEventsPanel(silent);
	},

	jumpToStorageRetention: function() {
		window._zoraSettingsAnchor = 'zora-st-policy-box';
		this.switchSection('system');
	},

	renderLogsEventsPanel: function(silent) {
		var self = this;
		var panel = this.byId('zora-logs-panel');
		if (!panel) return;
		var st = this._logsState || (this._logsState = {
			level: 'all', source: 'all', q: '', auto: false, debug: false,
			items: [], counts: {}, sources: {}, total: 0, limit: 200
		});

		var levels = [
			{ id: 'all',   label: L('全部', 'All') },
			{ id: 'error', label: 'Error' },
			{ id: 'warn',  label: 'Warn' },
			{ id: 'info',  label: 'Info' },
			{ id: 'debug', label: 'Debug' }
		];
		var sources = [
			{ id: 'all',    label: zi18n.t('logs.src_all') },
			{ id: 'auth',   label: zi18n.t('logs.src_auth') },
			{ id: 'action', label: zi18n.t('logs.src_action') },
			{ id: 'daemon', label: zi18n.t('logs.src_daemon') },
			{ id: 'system', label: zi18n.t('logs.src_system') }
		];

		panel.innerHTML =
			'<article class="bento-card zora-set-card" id="zora-logs-events-card">' +
				'<div class="card-head">' +
					'<div style="min-width:0;flex:1;">' +
						'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
							'<h2 class="card-title">' + esc(zi18n.t('logs.title')) + '</h2>' +
							'<span class="badge-pill tabular" id="zora-evlog-total">' + esc(String(st.total || 0)) + '</span>' +
						'</div>' +
						'<p class="zora-card-desc">' + esc(zi18n.t('logs.desc')) + '</p>' +
					'</div>' +
					'<div class="zora-btn-row">' +
						'<button type="button" class="btn-tactile' + (st.debug ? ' is-primary' : '') + '" id="zora-evlog-debug" data-evlog-debug="1" aria-pressed="' + (st.debug ? 'true' : 'false') + '">' + esc(st.debug ? zi18n.t('logs.debug_on') : zi18n.t('logs.debug_off')) + '</button>' +
						'<button type="button" class="btn-tactile" id="zora-evlog-export">' + esc(zi18n.t('logs.export')) + '</button>' +
						'<button type="button" class="btn-ghost is-danger-txt" id="zora-evlog-clear">' + esc(zi18n.t('logs.clear')) + '</button>' +
					'</div>' +
				'</div>' +
				'<div class="zora-evlog-toolbar">' +
					'<div class="seg-control" role="group" aria-label="' + esc(L('日志级别', 'Log level')) + '">' +
						levels.map(function(lv) {
							var active = st.level === lv.id;
							return '<button type="button" class="seg-btn' + (active ? ' is-active' : '') + '" data-evlog-level="' + esc(lv.id) + '" aria-pressed="' + (active ? 'true' : 'false') + '">' +
								'<span>' + esc(lv.label) + '</span>' +
								' <span class="zora-evlog-cnt tabular" data-evlog-cnt="' + esc(lv.id) + '"></span>' +
							'</button>';
						}).join('') +
					'</div>' +
					'<div class="seg-control" role="group" aria-label="' + esc(L('日志来源', 'Log source')) + '">' +
						sources.map(function(src) {
							var active = st.source === src.id;
							return '<button type="button" class="seg-btn' + (active ? ' is-active' : '') + '" data-evlog-source="' + esc(src.id) + '" aria-pressed="' + (active ? 'true' : 'false') + '">' +
								'<span>' + esc(src.label) + '</span>' +
								' <span class="zora-evlog-cnt zora-evlog-src-cnt tabular" data-evlog-src-cnt="' + esc(src.id) + '">0</span>' +
							'</button>';
						}).join('') +
					'</div>' +
					'<input type="text" class="zora-input zora-evlog-search" id="zora-evlog-q" value="' + esc(st.q || '') + '" placeholder="' + esc(zi18n.t('logs.search')) + '" autocomplete="off">' +
				'</div>' +
				'<div class="zora-evlog-list-wrap">' +
					'<div class="zora-evlog-list" id="zora-evlog-list"></div>' +
					'<button type="button" class="zora-evlog-latest-btn" id="zora-evlog-latest" hidden>' + esc(L('回到最新', 'Jump to latest')) + '</button>' +
				'</div>' +
			'</article>';

		panel.querySelectorAll('[data-evlog-level]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var lv = btn.getAttribute('data-evlog-level') || 'all';
				if (st.level === lv) return;
				st.level = lv;
				panel.querySelectorAll('[data-evlog-level]').forEach(function(b) {
					var on = b === btn;
					b.classList.toggle('is-active', on);
					b.setAttribute('aria-pressed', on ? 'true' : 'false');
				});
				self.loadLogs(false);
			});
		});

		panel.querySelectorAll('[data-evlog-source]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var src = btn.getAttribute('data-evlog-source') || 'all';
				if (st.source === src) return;
				st.source = src;
				panel.querySelectorAll('[data-evlog-source]').forEach(function(b) {
					var on = b === btn;
					b.classList.toggle('is-active', on);
					b.setAttribute('aria-pressed', on ? 'true' : 'false');
				});
				self.loadLogs(false);
			});
		});

		var qInput = this.byId('zora-evlog-q');
		if (qInput) {
			qInput.addEventListener('input', function() {
				st.q = qInput.value.trim();
				if (self._logsSearchTimer) clearTimeout(self._logsSearchTimer);
				self._logsSearchTimer = setTimeout(function() {
					self._logsSearchTimer = null;
					if (self.section === 'logs' && self._logsSubtab === 'events') self.loadLogs(false);
				}, 250);
			});
		}

		var dbgBtn = this.byId('zora-evlog-debug');
		if (dbgBtn) {
			dbgBtn.addEventListener('click', function() {
				var next = !st.debug;
				dbgBtn.disabled = true;
				zrpc.callEvLogDebug(next ? '1' : '0').then(function(res) {
					if (res && res.success === false) throw new Error(res.error || L('切换 Debug 失败', 'Failed to toggle Debug'));
					st.debug = (res && res.debug !== undefined) ? !!res.debug : next;
					dbgBtn.classList.toggle('is-primary', st.debug);
					dbgBtn.setAttribute('aria-pressed', st.debug ? 'true' : 'false');
					dbgBtn.textContent = st.debug ? zi18n.t('logs.debug_on') : zi18n.t('logs.debug_off');
					toast(st.debug ? L('已开启 Debug 调试日志', 'Debug logging enabled') : L('已关闭 Debug 调试日志', 'Debug logging disabled'), 'ok');
					self.loadLogs(false);
				}).catch(function(e) {
					toast((e && e.message) || L('操作失败', 'Operation failed'), 'danger');
				}).finally(function() {
					dbgBtn.disabled = false;
				});
			});
		}

		var expBtn = this.byId('zora-evlog-export');
		if (expBtn) {
			expBtn.addEventListener('click', function() {
				self.exportLogs();
			});
		}

		var clrBtn = this.byId('zora-evlog-clear');
		if (clrBtn) {
			clrBtn.addEventListener('click', function() {
				zConfirm(zi18n.t('logs.confirm_clear'), {
					title: L('清空运行日志', 'Clear Event Log'),
					confirmText: L('确认清空', 'Clear'),
					danger: true
				}).then(function(ok) {
					if (!ok) return;
					clrBtn.disabled = true;
					return zrpc.callEvLogClear().then(function(res) {
						if (res && res.success === false) throw new Error(res.error || L('清空失败', 'Clear failed'));
						toast(zi18n.t('logs.cleared'), 'ok');
						self.loadLogs(false);
					}).catch(function(e) {
						toast((e && e.message) || L('清空失败', 'Clear failed'), 'danger');
					}).finally(function() {
						clrBtn.disabled = false;
					});
				});
			});
		}

		var listEl = this.byId('zora-evlog-list');
		var latestBtn = this.byId('zora-evlog-latest');
		if (listEl) {
			listEl.addEventListener('scroll', function() {
				if (listEl._zoraJumpAt) {
					if (Date.now() - listEl._zoraJumpAt < 800) {
						if (listEl.scrollTop > 12) { self.updateLogsLatestButton(false); return; }
						listEl._zoraJumpAt = 0;
					} else {
						listEl._zoraJumpAt = 0;
					}
				}
				self.updateLogsLatestButton();
			}, { passive: true });
			var toggleRow = function(row) {
				var wrapEl = row && row.querySelector('.zora-evlog-meta-wrap');
				if (!wrapEl) return;
				var next = !row.classList.contains('is-open');
				row.classList.toggle('is-open', next);
				row.setAttribute('aria-expanded', next ? 'true' : 'false');
				setCollapseOpen(wrapEl, next);
			};
			listEl.addEventListener('click', function(ev) {
				if (ev.target && ev.target.closest && ev.target.closest('.zora-evlog-meta')) return;
				var row = ev.target && ev.target.closest ? ev.target.closest('.zora-evlog-row.is-expandable') : null;
				if (row) toggleRow(row);
			});
			listEl.addEventListener('keydown', function(ev) {
				if (ev.key !== 'Enter' && ev.key !== ' ') return;
				var row = ev.target && ev.target.closest ? ev.target.closest('.zora-evlog-row.is-expandable') : null;
				if (!row) return;
				ev.preventDefault();
				toggleRow(row);
			});
		}
		if (latestBtn) {
			latestBtn.addEventListener('click', function() {
				if (listEl) {
					listEl._zoraJumpAt = Date.now();
					var reduced = dom.prefersReducedMotion();
					if (typeof listEl.scrollTo === 'function') {
						try { listEl.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' }); } catch (e) { listEl.scrollTop = 0; }
					} else {
						listEl.scrollTop = 0;
					}
					listEl._zoraAway = false;
				}
				latestBtn.hidden = true;
				latestBtn.setAttribute('aria-hidden', 'true');
			});
		}

		this.syncLogsPollTimer();
		this.loadLogs(!silent);
	},

	/* ---- Sub-View 2: DNS Query Log (AdGuard Home style) ---- */
	renderLogsDnsPanel: function(silent) {
		var self = this;
		var panel = this.byId('zora-logs-panel');
		if (!panel) return;
		var st = this._dnsLogState || (this._dnsLogState = {
			q: '', client: '', status: 'all', qtype: 'all', offset: 0, limit: 50,
			total: 0, matched: 0, max_rows: 2000, stats: {}, entries: [], running: true
		});

		var statuses = [
			{ id: 'all',      label: zi18n.t('logs.dns_status_all') },
			{ id: 'blocked',  label: zi18n.t('logs.dns_status_blocked') },
			{ id: 'allowed',  label: zi18n.t('logs.dns_status_allowed') },
			{ id: 'nxdomain', label: zi18n.t('logs.dns_status_nxdomain') },
			{ id: 'error',    label: zi18n.t('logs.dns_status_error') }
		];
		var qtypes = [
			{ id: 'all',   label: zi18n.t('logs.dns_qtype_all') },
			{ id: 'A',     label: 'A' },
			{ id: 'AAAA',  label: 'AAAA' },
			{ id: 'HTTPS', label: 'HTTPS' },
			{ id: 'CNAME', label: 'CNAME' },
			{ id: 'TXT',   label: 'TXT' },
			{ id: 'PTR',   label: 'PTR' }
		];

		panel.innerHTML =
			'<article class="bento-card zora-set-card" id="zora-logs-dns-card">' +
				'<div class="card-head">' +
					'<div style="min-width:0;flex:1;">' +
						'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
							'<h2 class="card-title">' + esc(zi18n.t('logs.dns_title')) + '</h2>' +
							'<span class="badge-pill tabular" id="zora-dnslog-badge">' + esc(fmtNum(st.total || 0)) + '</span>' +
						'</div>' +
						'<p class="zora-card-desc">' + esc(zi18n.t('logs.dns_desc')) + '</p>' +
					'</div>' +
				'</div>' +
				'<div class="zora-log-stats" id="zora-dnslog-stats">' +
					'<button type="button" class="zora-log-stat' + (st.status === 'all' ? ' is-active' : '') + '" data-dnslog-stat="all">' +
						'<span class="zora-log-stat-lbl">' + esc(zi18n.t('logs.dns_stat_total')) + '</span>' +
						'<span class="zora-log-stat-val tabular" id="zora-dnslog-st-total">0 / 2,000</span>' +
					'</button>' +
					'<button type="button" class="zora-log-stat is-danger' + (st.status === 'blocked' ? ' is-active' : '') + '" data-dnslog-stat="blocked">' +
						'<span class="zora-log-stat-lbl">' + esc(zi18n.t('logs.dns_stat_blocked')) + '</span>' +
						'<span class="zora-log-stat-val tabular" id="zora-dnslog-st-blocked">0</span>' +
					'</button>' +
					'<button type="button" class="zora-log-stat is-ok' + (st.status === 'allowed' ? ' is-active' : '') + '" data-dnslog-stat="allowed">' +
						'<span class="zora-log-stat-lbl">' + esc(zi18n.t('logs.dns_stat_allowed')) + '</span>' +
						'<span class="zora-log-stat-val tabular" id="zora-dnslog-st-allowed">0</span>' +
					'</button>' +
					'<button type="button" class="zora-log-stat is-warn' + (st.status === 'nxdomain' ? ' is-active' : '') + '" data-dnslog-stat="nxdomain">' +
						'<span class="zora-log-stat-lbl">' + esc(zi18n.t('logs.dns_stat_nxdomain')) + '</span>' +
						'<span class="zora-log-stat-val tabular" id="zora-dnslog-st-nxdomain">0</span>' +
					'</button>' +
					'<button type="button" class="zora-log-stat is-err' + (st.status === 'error' ? ' is-active' : '') + '" data-dnslog-stat="error">' +
						'<span class="zora-log-stat-lbl">' + esc(zi18n.t('logs.dns_stat_error')) + '</span>' +
						'<span class="zora-log-stat-val tabular" id="zora-dnslog-st-error">0</span>' +
					'</button>' +
				'</div>' +
				'<div class="zora-evlog-toolbar zora-ringlog-toolbar">' +
					'<input type="text" class="zora-input zora-evlog-search" id="zora-dnslog-q" value="' + esc(st.q || '') + '" placeholder="' + esc(zi18n.t('logs.dns_search')) + '" autocomplete="off">' +
					'<div class="seg-control" role="group" aria-label="' + esc(zi18n.t('logs.dns_col_status')) + '">' +
						statuses.map(function(s) {
							var active = st.status === s.id;
							return '<button type="button" class="seg-btn' + (active ? ' is-active' : '') + '" data-dnslog-status="' + esc(s.id) + '" aria-pressed="' + (active ? 'true' : 'false') + '">' + esc(s.label) + '</button>';
						}).join('') +
					'</div>' +
					'<select class="zora-select zora-log-select" id="zora-dnslog-qtype" aria-label="' + esc(zi18n.t('logs.dns_col_type')) + '">' +
						qtypes.map(function(qt) {
							return '<option value="' + esc(qt.id) + '"' + (st.qtype === qt.id ? ' selected' : '') + '>' + esc(qt.label) + '</option>';
						}).join('') +
					'</select>' +
				'</div>' +
				'<div class="zora-ringlog-table-wrap" id="zora-dnslog-wrap">' +
					'<table class="zora-ringlog-table zora-dnslog-table">' +
						'<thead><tr>' +
							'<th class="col-time">' + esc(zi18n.t('logs.dns_col_time')) + '</th>' +
							'<th class="col-client">' + esc(zi18n.t('logs.dns_col_client')) + '</th>' +
							'<th class="col-domain">' + esc(zi18n.t('logs.dns_col_domain')) + '</th>' +
							'<th class="col-type">' + esc(zi18n.t('logs.dns_col_type')) + '</th>' +
							'<th class="col-status">' + esc(zi18n.t('logs.dns_col_status')) + '</th>' +
							'<th class="col-answers">' + esc(zi18n.t('logs.dns_col_answers')) + '</th>' +
						'</tr></thead>' +
						'<tbody id="zora-dnslog-tbody"></tbody>' +
					'</table>' +
				'</div>' +
				'<div class="zora-log-pager">' +
					'<div class="zora-log-pager-left">' +
						'<span class="zora-log-pager-info tabular" id="zora-dnslog-pager-info"></span>' +
						'<button type="button" class="btn-ghost is-sm zora-log-ret-link" data-log-goto-storage="1">' + esc(zi18n.t('logs.retention_link')) + '</button>' +
					'</div>' +
					'<div class="zora-log-pager-btns">' +
						'<button type="button" class="btn-tactile is-sm" id="zora-dnslog-prev" disabled>' + esc(zi18n.t('logs.page_prev')) + '</button>' +
						'<button type="button" class="btn-tactile is-sm" id="zora-dnslog-next" disabled>' + esc(zi18n.t('logs.page_next')) + '</button>' +
					'</div>' +
				'</div>' +
			'</article>';

		var applyStatus = function(nextStatus) {
			if (st.status === nextStatus) return;
			st.status = nextStatus;
			st.offset = 0;
			panel.querySelectorAll('[data-dnslog-status]').forEach(function(b) {
				var on = b.getAttribute('data-dnslog-status') === nextStatus;
				b.classList.toggle('is-active', on);
				b.setAttribute('aria-pressed', on ? 'true' : 'false');
			});
			panel.querySelectorAll('[data-dnslog-stat]').forEach(function(b) {
				b.classList.toggle('is-active', b.getAttribute('data-dnslog-stat') === nextStatus);
			});
			self.syncLogsPollTimer();
			self.loadDnsLog(false);
		};

		panel.querySelectorAll('[data-dnslog-status]').forEach(function(btn) {
			btn.addEventListener('click', function() { applyStatus(btn.getAttribute('data-dnslog-status') || 'all'); });
		});
		panel.querySelectorAll('[data-dnslog-stat]').forEach(function(btn) {
			btn.addEventListener('click', function() { applyStatus(btn.getAttribute('data-dnslog-stat') || 'all'); });
		});

		var qInput = this.byId('zora-dnslog-q');
		if (qInput) {
			qInput.addEventListener('input', function() {
				st.q = qInput.value.trim();
				st.offset = 0;
				if (self._dnsLogSearchTimer) clearTimeout(self._dnsLogSearchTimer);
				self._dnsLogSearchTimer = setTimeout(function() {
					self._dnsLogSearchTimer = null;
					if (self.section === 'logs' && self._logsSubtab === 'dns') { self.syncLogsPollTimer(); self.loadDnsLog(false); }
				}, 250);
			});
		}

		var qtSel = this.byId('zora-dnslog-qtype');
		if (qtSel) {
			qtSel.addEventListener('change', function() {
				st.qtype = qtSel.value || 'all';
				st.offset = 0;
				self.syncLogsPollTimer();
				self.loadDnsLog(false);
			});
		}

		var prevBtn = this.byId('zora-dnslog-prev');
		if (prevBtn) {
			prevBtn.addEventListener('click', function() {
				if (st.offset <= 0) return;
				st.offset = Math.max(0, st.offset - (st.limit || 50));
				self.syncLogsPollTimer();
				self.loadDnsLog(false);
			});
		}
		var nextBtn = this.byId('zora-dnslog-next');
		if (nextBtn) {
			nextBtn.addEventListener('click', function() {
				if (st.offset + (st.limit || 50) >= (st.matched || 0)) return;
				st.offset = st.offset + (st.limit || 50);
				self.syncLogsPollTimer();
				self.loadDnsLog(false);
			});
		}

		panel.querySelectorAll('[data-log-goto-storage]').forEach(function(btn) {
			btn.addEventListener('click', function() { self.jumpToStorageRetention(); });
		});

		var tbody = this.byId('zora-dnslog-tbody');
		if (tbody) {
			tbody.addEventListener('click', function(ev) {
				var el = ev.target && ev.target.closest ? ev.target.closest('[data-copy-text]') : null;
				if (!el) return;
				var txt = el.getAttribute('data-copy-text') || '';
				if (txt) copyWithToast(txt, zi18n.t('logs.copied', { val: txt }), zi18n.t('logs.copy_failed'));
			});
		}

		this.loadDnsLog(!silent);
	},

	loadDnsLog: function(showSpinner) {
		var self = this;
		var st = this._dnsLogState;
		var reqSeq = ++this._dnsLogReqSeq;
		var tbody = this.byId('zora-dnslog-tbody');

		if (showSpinner && tbody) {
			tbody.innerHTML = '<tr><td colspan="6" class="zora-ringlog-state"><div class="spinning">' + esc(zi18n.t('logs.dns_loading')) + '</div></td></tr>';
		}

		return safeCall(zrpc.callDnsLog({
			q: st.q || '',
			client: st.client || '',
			status: (st.status && st.status !== 'all') ? st.status : '',
			qtype: (st.qtype && st.qtype !== 'all') ? st.qtype : '',
			offset: String(st.offset || 0),
			limit: String(st.limit || 50)
		})).then(function(res) {
			if (reqSeq !== self._dnsLogReqSeq || self.section !== 'logs' || self._logsSubtab !== 'dns') return;
			var d = (res && typeof res === 'object') ? res : {};
			st.entries = Array.isArray(d.entries) ? d.entries : [];
			st.total = Number(d.total) || 0;
			st.matched = (d.matched != null) ? (Number(d.matched) || 0) : st.entries.length;
			st.offset = (d.offset != null) ? (Number(d.offset) || 0) : st.offset;
			st.limit = (d.limit != null && Number(d.limit) > 0) ? Number(d.limit) : (st.limit || 50);
			st.max_rows = (d.max_rows != null && Number(d.max_rows) > 0) ? Number(d.max_rows) : (st.max_rows || 2000);
			st.stats = (d.stats && typeof d.stats === 'object') ? d.stats : {};
			st.running = d.running !== false;
			self.paintDnsLogState();
		});
	},

	paintDnsLogState: function() {
		var st = this._dnsLogState || {};
		var stats = st.stats || {};
		var entries = st.entries || [];
		var total = Number(st.total) || 0;
		var matched = Number(st.matched) || 0;
		var maxRows = Number(st.max_rows) || 2000;
		var offset = Number(st.offset) || 0;
		var limit = Number(st.limit) || 50;
		var q = st.q || '';

		var badge = this.byId('zora-dnslog-badge');
		if (badge) badge.textContent = (matched !== total && total > 0) ? (fmtNum(matched) + ' / ' + fmtNum(total)) : fmtNum(total);

		var setTxt = function(id, val) { var el = document.getElementById(id); if (el) el.textContent = val; };
		setTxt('zora-dnslog-st-total', fmtNum(total) + ' / ' + fmtNum(maxRows));
		setTxt('zora-dnslog-st-blocked', fmtNum(stats.blocked || 0));
		setTxt('zora-dnslog-st-allowed', fmtNum(stats.allowed || 0));
		setTxt('zora-dnslog-st-nxdomain', fmtNum(stats.nxdomain || 0));
		setTxt('zora-dnslog-st-error', fmtNum(stats.error || 0));

		var statusMeta = function(raw) {
			var s = String(raw || '').toLowerCase();
			if (s === 'blocked') return { cls: 'is-danger', lbl: zi18n.t('logs.dns_status_blocked') };
			if (s === 'allowed') return { cls: 'is-ok', lbl: zi18n.t('logs.dns_status_allowed') };
			if (s === 'nxdomain') return { cls: 'is-warn', lbl: zi18n.t('logs.dns_status_nxdomain') };
			if (s === 'error') return { cls: 'is-danger', lbl: zi18n.t('logs.dns_status_error') };
			return { cls: 'is-muted', lbl: raw || '-' };
		};

		var tbody = this.byId('zora-dnslog-tbody');
		if (tbody) {
			if (!entries.length) {
				tbody.innerHTML = '<tr><td colspan="6" class="zora-ringlog-state"><div class="zora-empty">' + esc(zi18n.t('logs.dns_empty')) + '</div></td></tr>';
			} else {
				tbody.innerHTML = entries.map(function(e) {
					var row = e || {};
					var hms = fmtLogHms(row.ts);
					var fullTs = fmtLogTimeFull(row.ts);
					var cName = String(row.client_name || '').trim();
					var cIp = String(row.client_ip || '').trim();
					var showName = !!(cName && cName !== cIp);
					var domain = String(row.domain || '').trim();
					var qtype = String(row.qtype || 'A').toUpperCase();
					var sm = statusMeta(row.status);
					var stTip = [row.source ? ('src: ' + row.source) : '', row.rcode != null ? ('rcode: ' + row.rcode) : ''].filter(Boolean).join(' · ');
					var ansList = Array.isArray(row.answers) ? row.answers.filter(Boolean) : [];
					var ansStr = ansList.length ? ansList.join(', ') : '';

					return '<tr data-dns-status="' + esc(String(row.status || '').toLowerCase()) + '">' +
						'<td class="col-time mono tabular" title="' + esc(fullTs) + '">' + esc(hms) + '</td>' +
						'<td class="col-client">' +
							'<div class="zora-log-client">' +
								(showName ? '<span class="zora-log-client-name" title="' + esc(cName) + '">' + highlightLogText(cName, q) + '</span>' : '') +
								'<span class="zora-log-client-ip mono">' + highlightLogText(cIp || '—', q) + '</span>' +
							'</div>' +
						'</td>' +
						'<td class="col-domain">' +
							(domain
								? '<button type="button" class="zora-log-copy mono" data-copy-text="' + esc(domain) + '" title="' + esc(domain + ' · ' + zi18n.t('logs.copy_hint')) + '"><span>' + highlightLogText(domain, q) + '</span>' + COPY_SVG + '</button>'
								: '<span class="zora-muted-note">—</span>') +
						'</td>' +
						'<td class="col-type"><span class="z-tag is-mono mono">' + esc(qtype) + '</span></td>' +
						'<td class="col-status"><span class="z-status ' + sm.cls + '"' + (stTip ? (' title="' + esc(stTip) + '"') : '') + '><span class="z-status-dot" aria-hidden="true"></span><span>' + esc(sm.lbl) + '</span></span></td>' +
						'<td class="col-answers mono">' +
							(ansStr
								? '<span class="zora-log-answers" title="' + esc(ansStr) + '">' + highlightLogText(ansStr, q) + '</span>'
								: '<span class="zora-muted-note">—</span>') +
						'</td>' +
					'</tr>';
				}).join('');
			}
		}

		var pagerInfo = this.byId('zora-dnslog-pager-info');
		if (pagerInfo) {
			if (matched > 0 && entries.length > 0) {
				var from = offset + 1;
				var to = Math.min(matched, offset + entries.length);
				pagerInfo.textContent = zi18n.t('logs.page_showing', { from: fmtNum(from), to: fmtNum(to), total: fmtNum(matched) });
			} else {
				pagerInfo.textContent = zi18n.t('logs.page_empty');
			}
		}
		var prevBtn = this.byId('zora-dnslog-prev');
		var nextBtn = this.byId('zora-dnslog-next');
		if (prevBtn) prevBtn.disabled = offset <= 0;
		if (nextBtn) nextBtn.disabled = (offset + limit) >= matched;
	},

	/* ---- Sub-View 3: Flow History Log ---- */
	renderLogsFlowsPanel: function(silent) {
		var self = this;
		var panel = this.byId('zora-logs-panel');
		if (!panel) return;
		var st = this._flowLogState || (this._flowLogState = {
			q: '', client: '', mode: 'all', proto: 'all', app: '', offset: 0, limit: 50,
			total: 0, matched: 0, max_rows: 2000, stats: {}, entries: [], running: true
		});
		if (!st.proto) st.proto = 'all';

		var modes = [
			{ id: 'all',    label: zi18n.t('logs.flow_mode_all') },
			{ id: 'proxy',  label: zi18n.t('logs.flow_mode_proxy') },
			{ id: 'direct', label: zi18n.t('logs.flow_mode_direct') }
		];
		var protos = [
			{ id: 'all',   label: L('全部协议', 'All Protocols') },
			{ id: 'tcp',   label: 'TCP' },
			{ id: 'udp',   label: 'UDP' },
			{ id: 'quic',  label: 'QUIC' },
			{ id: 'icmp',  label: 'ICMP' },
			{ id: 'other', label: L('其他', 'Other') }
		];

		panel.innerHTML =
			'<article class="bento-card zora-set-card" id="zora-logs-flows-card">' +
				'<div class="card-head">' +
					'<div style="min-width:0;flex:1;">' +
						'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
							'<h2 class="card-title">' + esc(zi18n.t('logs.flow_title')) + '</h2>' +
							'<span class="badge-pill tabular" id="zora-flowlog-badge">' + esc(fmtNum(st.total || 0)) + '</span>' +
						'</div>' +
						'<p class="zora-card-desc">' + esc(zi18n.t('logs.flow_desc')) + '</p>' +
					'</div>' +
				'</div>' +
				'<div class="zora-log-stats" id="zora-flowlog-stats">' +
					'<button type="button" class="zora-log-stat' + (st.mode === 'all' ? ' is-active' : '') + '" data-flowlog-stat="all">' +
						'<span class="zora-log-stat-lbl">' + esc(zi18n.t('logs.flow_stat_total')) + '</span>' +
						'<span class="zora-log-stat-val tabular" id="zora-flowlog-st-total">0 / 2,000</span>' +
					'</button>' +
					'<button type="button" class="zora-log-stat is-proxy' + (st.mode === 'proxy' ? ' is-active' : '') + '" data-flowlog-stat="proxy">' +
						'<span class="zora-log-stat-lbl">' + esc(zi18n.t('logs.flow_stat_proxy')) + '</span>' +
						'<span class="zora-log-stat-val tabular" id="zora-flowlog-st-proxy">0</span>' +
					'</button>' +
					'<button type="button" class="zora-log-stat is-direct' + (st.mode === 'direct' ? ' is-active' : '') + '" data-flowlog-stat="direct">' +
						'<span class="zora-log-stat-lbl">' + esc(zi18n.t('logs.flow_stat_direct')) + '</span>' +
						'<span class="zora-log-stat-val tabular" id="zora-flowlog-st-direct">0</span>' +
					'</button>' +
					'<div class="zora-log-stat is-static">' +
						'<span class="zora-log-stat-lbl">' + esc(zi18n.t('logs.flow_stat_bytes')) + '</span>' +
						'<span class="zora-log-stat-val tabular" id="zora-flowlog-st-bytes">0 B</span>' +
					'</div>' +
				'</div>' +
				'<div class="zora-evlog-toolbar zora-ringlog-toolbar">' +
					'<input type="text" class="zora-input zora-evlog-search" id="zora-flowlog-q" value="' + esc(st.q || '') + '" placeholder="' + esc(zi18n.t('logs.flow_search')) + '" autocomplete="off">' +
					'<div class="seg-control" role="group" aria-label="' + esc(zi18n.t('logs.flow_col_route')) + '">' +
						modes.map(function(m) {
							var active = st.mode === m.id;
							return '<button type="button" class="seg-btn' + (active ? ' is-active' : '') + '" data-flowlog-mode="' + esc(m.id) + '" aria-pressed="' + (active ? 'true' : 'false') + '">' + esc(m.label) + '</button>';
						}).join('') +
					'</div>' +
					'<select class="zora-select zora-log-select" id="zora-flowlog-proto" aria-label="' + esc(L('按协议筛选', 'Filter by protocol')) + '">' +
						protos.map(function(p) {
							return '<option value="' + esc(p.id) + '"' + (st.proto === p.id ? ' selected' : '') + '>' + esc(p.label) + '</option>';
						}).join('') +
					'</select>' +
				'</div>' +
				'<div class="zora-ringlog-table-wrap" id="zora-flowlog-wrap">' +
					'<table class="zora-ringlog-table zora-flowlog-table">' +
						'<thead><tr>' +
							'<th class="col-time">' + esc(zi18n.t('logs.flow_col_time')) + '</th>' +
							'<th class="col-client">' + esc(zi18n.t('logs.flow_col_client')) + '</th>' +
							'<th class="col-target">' + esc(zi18n.t('logs.flow_col_target')) + '</th>' +
							'<th class="col-app">' + esc(zi18n.t('logs.flow_col_app')) + '</th>' +
							'<th class="col-route">' + esc(zi18n.t('logs.flow_col_route')) + '</th>' +
							'<th class="col-traffic">' + esc(zi18n.t('logs.flow_col_traffic')) + '</th>' +
						'</tr></thead>' +
						'<tbody id="zora-flowlog-tbody"></tbody>' +
					'</table>' +
				'</div>' +
				'<div class="zora-log-pager">' +
					'<div class="zora-log-pager-left">' +
						'<span class="zora-log-pager-info tabular" id="zora-flowlog-pager-info"></span>' +
						'<button type="button" class="btn-ghost is-sm zora-log-ret-link" data-log-goto-storage="1">' + esc(zi18n.t('logs.retention_link')) + '</button>' +
					'</div>' +
					'<div class="zora-log-pager-btns">' +
						'<button type="button" class="btn-tactile is-sm" id="zora-flowlog-prev" disabled>' + esc(zi18n.t('logs.page_prev')) + '</button>' +
						'<button type="button" class="btn-tactile is-sm" id="zora-flowlog-next" disabled>' + esc(zi18n.t('logs.page_next')) + '</button>' +
					'</div>' +
				'</div>' +
			'</article>';

		var applyMode = function(nextMode) {
			if (st.mode === nextMode) return;
			st.mode = nextMode;
			st.offset = 0;
			panel.querySelectorAll('[data-flowlog-mode]').forEach(function(b) {
				var on = b.getAttribute('data-flowlog-mode') === nextMode;
				b.classList.toggle('is-active', on);
				b.setAttribute('aria-pressed', on ? 'true' : 'false');
			});
			panel.querySelectorAll('[data-flowlog-stat]').forEach(function(b) {
				b.classList.toggle('is-active', b.getAttribute('data-flowlog-stat') === nextMode);
			});
			self.syncLogsPollTimer();
			self.loadFlowLog(false);
		};

		panel.querySelectorAll('[data-flowlog-mode]').forEach(function(btn) {
			btn.addEventListener('click', function() { applyMode(btn.getAttribute('data-flowlog-mode') || 'all'); });
		});
		panel.querySelectorAll('[data-flowlog-stat]').forEach(function(btn) {
			btn.addEventListener('click', function() { applyMode(btn.getAttribute('data-flowlog-stat') || 'all'); });
		});

		var qInput = this.byId('zora-flowlog-q');
		if (qInput) {
			qInput.addEventListener('input', function() {
				st.q = qInput.value.trim();
				st.offset = 0;
				if (self._flowLogSearchTimer) clearTimeout(self._flowLogSearchTimer);
				self._flowLogSearchTimer = setTimeout(function() {
					self._flowLogSearchTimer = null;
					if (self.section === 'logs' && self._logsSubtab === 'flows') { self.syncLogsPollTimer(); self.loadFlowLog(false); }
				}, 250);
			});
		}

		var protoSel = this.byId('zora-flowlog-proto');
		if (protoSel) {
			protoSel.addEventListener('change', function() {
				st.proto = protoSel.value || 'all';
				st.offset = 0;
				self.syncLogsPollTimer();
				self.loadFlowLog(false);
			});
		}

		var prevBtn = this.byId('zora-flowlog-prev');
		if (prevBtn) {
			prevBtn.addEventListener('click', function() {
				if (st.offset <= 0) return;
				st.offset = Math.max(0, st.offset - (st.limit || 50));
				self.syncLogsPollTimer();
				self.loadFlowLog(false);
			});
		}
		var nextBtn = this.byId('zora-flowlog-next');
		if (nextBtn) {
			nextBtn.addEventListener('click', function() {
				if (st.offset + (st.limit || 50) >= (st.matched || 0)) return;
				st.offset = st.offset + (st.limit || 50);
				self.syncLogsPollTimer();
				self.loadFlowLog(false);
			});
		}

		panel.querySelectorAll('[data-log-goto-storage]').forEach(function(btn) {
			btn.addEventListener('click', function() { self.jumpToStorageRetention(); });
		});

		var tbody = this.byId('zora-flowlog-tbody');
		if (tbody) {
			tbody.addEventListener('click', function(ev) {
				var el = ev.target && ev.target.closest ? ev.target.closest('[data-copy-text]') : null;
				if (!el) return;
				var txt = el.getAttribute('data-copy-text') || '';
				if (txt) copyWithToast(txt, zi18n.t('logs.copied', { val: txt }), zi18n.t('logs.copy_failed'));
			});
		}

		this.loadFlowLog(!silent);
	},

	loadFlowLog: function(showSpinner) {
		var self = this;
		var st = this._flowLogState;
		var reqSeq = ++this._flowLogReqSeq;
		var tbody = this.byId('zora-flowlog-tbody');

		if (showSpinner && tbody) {
			tbody.innerHTML = '<tr><td colspan="6" class="zora-ringlog-state"><div class="spinning">' + esc(zi18n.t('logs.flow_loading')) + '</div></td></tr>';
		}

		return safeCall(zrpc.callFlowLog({
			q: st.q || '',
			client: st.client || '',
			mode: (st.mode && st.mode !== 'all') ? st.mode : '',
			proto: (st.proto && st.proto !== 'all') ? st.proto : '',
			app: (st.app && st.app !== 'all') ? st.app : '',
			offset: String(st.offset || 0),
			limit: String(st.limit || 50)
		})).then(function(res) {
			if (reqSeq !== self._flowLogReqSeq || self.section !== 'logs' || self._logsSubtab !== 'flows') return;
			var d = (res && typeof res === 'object') ? res : {};
			st.entries = Array.isArray(d.entries) ? d.entries : [];
			st.total = Number(d.total) || 0;
			st.matched = (d.matched != null) ? (Number(d.matched) || 0) : st.entries.length;
			st.offset = (d.offset != null) ? (Number(d.offset) || 0) : st.offset;
			st.limit = (d.limit != null && Number(d.limit) > 0) ? Number(d.limit) : (st.limit || 50);
			st.max_rows = (d.max_rows != null && Number(d.max_rows) > 0) ? Number(d.max_rows) : (st.max_rows || 2000);
			st.stats = (d.stats && typeof d.stats === 'object') ? d.stats : {};
			st.running = d.running !== false;
			self.paintFlowLogState();
		});
	},

	paintFlowLogState: function() {
		var st = this._flowLogState || {};
		var stats = st.stats || {};
		var entries = st.entries || [];
		var total = Number(st.total) || 0;
		var matched = Number(st.matched) || 0;
		var maxRows = Number(st.max_rows) || 2000;
		var offset = Number(st.offset) || 0;
		var limit = Number(st.limit) || 50;
		var q = st.q || '';

		var badge = this.byId('zora-flowlog-badge');
		if (badge) badge.textContent = (matched !== total && total > 0) ? (fmtNum(matched) + ' / ' + fmtNum(total)) : fmtNum(total);

		var setTxt = function(id, val) { var el = document.getElementById(id); if (el) el.textContent = val; };
		setTxt('zora-flowlog-st-total', fmtNum(total) + ' / ' + fmtNum(maxRows));
		setTxt('zora-flowlog-st-proxy', fmtNum(stats.proxy || 0));
		setTxt('zora-flowlog-st-direct', fmtNum(stats.direct || 0));
		setTxt('zora-flowlog-st-bytes', fmtBytes(stats.total_bytes || 0));

		var tbody = this.byId('zora-flowlog-tbody');
		if (tbody) {
			if (!entries.length) {
				tbody.innerHTML = '<tr><td colspan="6" class="zora-ringlog-state"><div class="zora-empty">' + esc(zi18n.t('logs.flow_empty')) + '</div></td></tr>';
			} else {
				tbody.innerHTML = entries.map(function(e) {
					var row = e || {};
					var hms = fmtLogHms(row.ts);
					var fullTs = fmtLogTimeFull(row.ts);
					var dur = fmtFlowDuration(row.ts, row.start_ts);
					var cName = String(row.client_name || '').trim();
					var cIp = String(row.client_ip || '').trim();
					var showName = !!(cName && cName !== cIp);
					var domain = String(row.domain || '').trim();
					var dstIp = String(row.dst_ip || '').trim();
					var dstPort = Number(row.dst_port) || 0;
					var dstAddr = dstIp ? (dstPort > 0 ? (dstIp + ':' + dstPort) : dstIp) : '';
					var rawProto = String(row.proto || row.network || 'tcp').trim().toLowerCase() || 'tcp';
					var isQuic = (rawProto === 'udp' && dstPort === 443);
					var proto = isQuic ? 'QUIC' : rawProto.toUpperCase();
					var protoCls = isQuic ? 'is-quic' : (rawProto === 'udp' ? 'is-udp' : (rawProto === 'tcp' ? 'is-tcp' : 'is-other'));
					var protoTitle = isQuic ? ' title="QUIC (UDP/443)"' : '';
					var app = String(row.app || '').trim();
					var isProxy = String(row.mode || '').toLowerCase() === 'proxy';
					var routeParts = [String(row.outbound || '').trim(), String(row.node || '').trim()].filter(Boolean);
					var routeLabel = isProxy ? (routeParts.join(' · ') || zi18n.t('common.proxy')) : zi18n.t('common.direct');
					var up = Number(row.up) || 0;
					var dn = Number(row.dn) || 0;
					var totBytes = (row.bytes != null) ? (Number(row.bytes) || 0) : (up + dn);

					return '<tr data-flow-mode="' + (isProxy ? 'proxy' : 'direct') + '">' +
						'<td class="col-time mono tabular" title="' + esc(fullTs + (row.start_ts ? (' (start: ' + fmtLogTimeFull(row.start_ts) + ')') : '')) + '">' +
							'<div class="zora-log-time-col">' +
								'<span>' + esc(hms) + '</span>' +
								(dur ? '<span class="z-tag is-mono mono tabular">' + esc(dur) + '</span>' : '') +
							'</div>' +
						'</td>' +
						'<td class="col-client">' +
							'<div class="zora-log-client">' +
								(showName ? '<span class="zora-log-client-name" title="' + esc(cName) + '">' + highlightLogText(cName, q) + '</span>' : '') +
								'<span class="zora-log-client-ip mono">' + highlightLogText(cIp || '—', q) + '</span>' +
							'</div>' +
						'</td>' +
						'<td class="col-target">' +
							'<div class="zora-log-target">' +
								(domain
									? '<button type="button" class="zora-log-copy mono" data-copy-text="' + esc(domain) + '" title="' + esc(domain + ' · ' + zi18n.t('logs.copy_hint')) + '"><span>' + highlightLogText(domain, q) + '</span>' + COPY_SVG + '</button>'
									: '') +
								'<div class="zora-log-target-sub">' +
									'<span class="zora-proto-tag ' + protoCls + ' mono"' + protoTitle + '>' + esc(proto) + '</span>' +
									(dstAddr
										? '<button type="button" class="zora-log-copy is-sub mono" data-copy-text="' + esc(dstAddr) + '" title="' + esc(dstAddr + ' · ' + zi18n.t('logs.copy_hint')) + '"><span>' + highlightLogText(dstAddr, q) + '</span>' + COPY_SVG + '</button>'
										: '<span class="zora-muted-note">—</span>') +
								'</div>' +
							'</div>' +
						'</td>' +
						'<td class="col-app">' +
							(app ? '<span class="zora-log-app" title="' + esc(app) + '">' + highlightLogText(app, q) + '</span>' : '<span class="zora-muted-note">—</span>') +
						'</td>' +
						'<td class="col-route">' +
							'<span class="z-status ' + (isProxy ? 'is-accent' : 'is-ok') + '" title="' + esc(routeLabel) + '" style="max-width:210px;"><span class="z-status-dot" aria-hidden="true"></span><span>' + highlightLogText(routeLabel, q) + '</span></span>' +
						'</td>' +
						'<td class="col-traffic mono tabular">' +
							'<div class="zora-log-traffic">' +
								'<span class="zora-log-bytes-tot">' + esc(fmtBytes(totBytes)) + '</span>' +
								'<span class="zora-log-bytes-sub"><span class="zora-dir-dn">' + zicons.ARROW_DN + ' ' + esc(fmtBytes(dn)) + '</span> / <span class="zora-dir-up">' + zicons.ARROW_UP + ' ' + esc(fmtBytes(up)) + '</span></span>' +
							'</div>' +
						'</td>' +
					'</tr>';
				}).join('');
			}
		}

		var pagerInfo = this.byId('zora-flowlog-pager-info');
		if (pagerInfo) {
			if (matched > 0 && entries.length > 0) {
				var from = offset + 1;
				var to = Math.min(matched, offset + entries.length);
				pagerInfo.textContent = zi18n.t('logs.page_showing', { from: fmtNum(from), to: fmtNum(to), total: fmtNum(matched) });
			} else {
				pagerInfo.textContent = zi18n.t('logs.page_empty');
			}
		}
		var prevBtn = this.byId('zora-flowlog-prev');
		var nextBtn = this.byId('zora-flowlog-next');
		if (prevBtn) prevBtn.disabled = offset <= 0;
		if (nextBtn) nextBtn.disabled = (offset + limit) >= matched;
	},

	loadLogs: function(showSpinner) {
		var self = this;
		var st = this._logsState;
		var reqSeq = ++this._logsReqSeq;
		var listEl = this.byId('zora-evlog-list');

		if (showSpinner && listEl) {
			listEl.innerHTML = '<div style="padding:24px 12px;display:grid;place-items:center;"><div class="spinning">' + esc(zi18n.t('logs.loading')) + '</div></div>';
			var latestBtn = this.byId('zora-evlog-latest');
			if (latestBtn) latestBtn.hidden = true;
		}

		var lvlParam = (st.level && st.level !== 'all') ? st.level : '';
		var srcParam = (st.source && st.source !== 'all') ? st.source : '';
		var qParam = st.q || '';
		var limParam = String(st.limit || 200);

		return safeCall(zrpc.callEvLogList(lvlParam, srcParam, qParam, limParam)).then(function(res) {
			if (reqSeq !== self._logsReqSeq || self.section !== 'logs' || self._logsSubtab !== 'events') return;
			var data = (res && typeof res === 'object') ? res : {};
			var items = Array.isArray(data.entries)
				? data.entries
				: (Array.isArray(data.logs) ? data.logs : (Array.isArray(data.items) ? data.items : []));
			var counts = (data.counts && typeof data.counts === 'object') ? data.counts : {};
			var sources = (data.sources && typeof data.sources === 'object') ? data.sources : {};
			var countSum = (Number(counts.error) || 0) + (Number(counts.warn) || 0) + (Number(counts.info) || 0) + (Number(counts.debug) || 0);
			var total = (data.total != null)
				? Number(data.total)
				: (counts.all != null ? Number(counts.all) : (countSum || items.length));

			st.items = items;
			st.counts = counts;
			st.sources = sources;
			st.total = total;
			if (data.debug !== undefined) st.debug = !!data.debug;
			else if (data.debug_enabled !== undefined) st.debug = !!data.debug_enabled;

			self.paintLogsState();
		});
	},

	paintLogsState: function() {
		var st = this._logsState;
		var counts = st.counts || {};
		var items = st.items || [];
		var total = Number(st.total) || 0;

		var totalEl = this.byId('zora-evlog-total');
		if (totalEl) {
			totalEl.textContent = (items.length !== total && total > 0)
				? (items.length + ' / ' + total)
				: String(total || items.length);
		}

		var dbgBtn = this.byId('zora-evlog-debug');
		if (dbgBtn) {
			dbgBtn.classList.toggle('is-primary', !!st.debug);
			dbgBtn.setAttribute('aria-pressed', st.debug ? 'true' : 'false');
			dbgBtn.textContent = st.debug ? zi18n.t('logs.debug_on') : zi18n.t('logs.debug_off');
		}

		var sumAll = (counts.all != null)
			? Number(counts.all)
			: ((Number(counts.error) || 0) + (Number(counts.warn) || 0) + (Number(counts.info) || 0) + (Number(counts.debug) || 0) || total);
		var cntMap = {
			all: sumAll,
			error: Number(counts.error) || 0,
			warn: Number(counts.warn) || 0,
			info: Number(counts.info) || 0,
			debug: Number(counts.debug) || 0
		};
		this.bodyEl.querySelectorAll('[data-evlog-cnt]').forEach(function(el) {
			var k = el.getAttribute('data-evlog-cnt');
			var v = cntMap[k];
			el.textContent = (v !== undefined) ? String(v) : '';
		});

		var srcs = st.sources || {};
		var srcSum = (Number(srcs.auth) || 0) + (Number(srcs.action) || 0) + (Number(srcs.daemon) || 0) + (Number(srcs.system) || 0);
		var srcMap = {
			all: (srcs.all != null) ? Number(srcs.all) : (srcSum || sumAll),
			auth: Number(srcs.auth) || 0,
			action: Number(srcs.action) || 0,
			daemon: Number(srcs.daemon) || 0,
			system: Number(srcs.system) || 0
		};
		this.bodyEl.querySelectorAll('[data-evlog-src-cnt]').forEach(function(el) {
			var k = el.getAttribute('data-evlog-src-cnt');
			var v = srcMap[k];
			el.textContent = (v !== undefined) ? String(v) : '0';
		});

		var listEl = this.byId('zora-evlog-list');
		if (listEl) {
			var prevScroll = Number(listEl.scrollTop) || 0;
			var wasAway = prevScroll > 12;
			var first = items.length ? (items[0] || {}) : {};
			var newKey = items.length ? [first.ts || first.time || first.timestamp || '', first.event || first.evt || first.type || '', first.msg || first.message || first.detail || ''].join('|') : '';
			listEl.innerHTML = this.renderLogRowsHtml(items, st.q || '');
			listEl._zoraTopKey = newKey;
			if (wasAway) {
				listEl.scrollTop = prevScroll;
				this.updateLogsLatestButton(true);
			} else {
				listEl.scrollTop = 0;
				this.updateLogsLatestButton(false);
			}
		}
	},

	renderLogRowsHtml: function(items, query) {
		if (!items || !items.length) {
			return '<div class="zora-empty">' + esc(zi18n.t('logs.empty')) + '</div>';
		}
		var q = (query === undefined) ? (((this && this._logsState) && this._logsState.q) || '') : query;
		return items.map(function(e, idx) {
			var row = e || {};
			var ts = fmtLogTime(row.ts || row.time || row.timestamp);
			var lvl = normalizeLogLevel(row.level);
			var lvlTxt = lvl.toUpperCase();
			var srcTxt = logSourceLabel(row.source || row.src || 'system');
			var evtTxt = String(row.event || row.evt || row.type || '').trim();
			var geoInner = formatGeoHtml(row.geo, row.cc || row.country_code);
			var msgTxt = String(row.msg || row.message || row.detail || '').trim();
			var hasMeta = hasLogMeta(row.meta);
			var metaStr = hasMeta ? formatLogMeta(row.meta) : '';
			var geoHtml = geoInner ? ('<span class="zora-muted-note" style="margin-right:6px;">' + geoInner + '</span>') : '';
			var msgHtml = highlightLogText(msgTxt, q);

			return '<div class="zora-evlog-row' + (hasMeta ? ' is-expandable' : '') + '" data-evlog-lv="' + esc(lvl) + '" data-evlog-idx="' + idx + '"' +
				(hasMeta ? ' role="button" tabindex="0" aria-expanded="false"' : '') + '>' +
				'<div class="zora-evlog-main">' +
					'<span class="zora-evlog-ts">' + esc(ts) + '</span>' +
					'<span class="zora-evlog-lvl is-' + esc(lvl) + '">' + esc(lvlTxt) + '</span>' +
					'<span class="zora-evlog-src">' + esc(srcTxt) + '</span>' +
					'<span class="zora-evlog-evt" title="' + esc(evtTxt || '-') + '">' + esc(evtTxt || '-') + '</span>' +
					'<span class="zora-evlog-msg">' + geoHtml + msgHtml + '</span>' +
				'</div>' +
				(hasMeta ? '<div class="zora-collapse zora-evlog-meta-wrap" aria-hidden="true" inert><div class="zora-collapse-inner"><pre class="zora-evlog-meta">' + esc(metaStr) + '</pre></div></div>' : '') +
			'</div>';
		}).join('');
	},

	exportLogs: function() {
		var st = this._logsState || {};
		var items = st.items || [];
		if (!items.length) {
			toast(L('当前没有可导出的日志', 'No log entries to export'), 'warn');
			return;
		}
		var pad = function(s, n) {
			var str = String(s || '');
			while (str.length < n) str += ' ';
			return str;
		};
		var lines = items.map(function(e) {
			var row = e || {};
			var ts = fmtLogTimeFull(row.ts || row.time || row.timestamp);
			var lvl = normalizeLogLevel(row.level).toUpperCase();
			var src = String(row.source || row.src || 'system').toLowerCase();
			var evt = String(row.event || row.evt || row.type || '-').trim();
			var msg = String(row.msg || row.message || row.detail || '').replace(/\r?\n/g, ' ').trim();
			var meta = formatLogMetaInline(row.meta);
			return ts + ' [' + pad(lvl, 5) + '] [' + pad(src, 6) + '] ' + evt + (msg ? (' - ' + msg) : '') + (meta ? (' ' + meta) : '');
		});
		var now = new Date();
		var p = function(x) { return (x < 10 ? '0' : '') + x; };
		var stamp = now.getFullYear() + p(now.getMonth() + 1) + p(now.getDate()) + '-' + p(now.getHours()) + p(now.getMinutes()) + p(now.getSeconds());
		var filename = 'zora-logs-' + stamp + '.log';
		var blob = new Blob([lines.join('\n') + '\n'], { type: 'text/plain;charset=utf-8' });
		var url = URL.createObjectURL(blob);
		var a = document.createElement('a');
		a.href = url;
		a.download = filename;
		document.body.appendChild(a);
		a.click();
		document.body.removeChild(a);
		setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
		toast(zi18n.t('logs.exported', { count: items.length }), 'ok');
	}
});
