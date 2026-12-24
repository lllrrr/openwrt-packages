'use strict';
'require baseclass';
'require zora.rpc as zrpc';
'require zora.i18n as zi18n';

var esc = zrpc.esc;
var fmtTime = zrpc.fmtTime;
var stripEmoji = zrpc.stripEmoji;

var BUCKET_SECS = {
	'1m': 60,
	'5m': 300,
	'15m': 900,
	'1h': 3600
};

var MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
var KIND_CYCLE = ['all', 'online', 'offline'];

function kindLabel(kind, en) {
	if (kind === 'online') return en ? 'Joined' : '上线';
	if (kind === 'offline') return en ? 'Left' : '离线';
	return en ? 'All' : '全部';
}

function modeLabel(mode, en) {
	if (mode === 'exact') return en ? 'Exact' : '逐秒';
	if (mode === '1m') return en ? '1m' : '1分';
	if (mode === '5m') return en ? '5m' : '5分';
	if (mode === '15m') return en ? '15m' : '15分';
	if (mode === '1h') return en ? '1h' : '1时';
	return mode;
}

function byId(ov, id) {
	if (ov && typeof ov.byId === 'function') return ov.byId(id);
	return document.getElementById(id);
}

function asArr(v) {
	return Array.isArray(v) ? v : [];
}

function pad2(n) {
	return (n < 10 ? '0' : '') + n;
}

function fmtClockHM(ts) {
	var n = Number(ts) || 0;
	if (!n) return '--:--';
	var d = new Date(n * 1000);
	return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}

function fmtClockHMS(ts) {
	var n = Number(ts) || 0;
	if (!n) return '--:--:--';
	var d = new Date(n * 1000);
	return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
}

function dateKey(ts) {
	var n = Number(ts) || 0;
	if (!n) return '';
	var d = new Date(n * 1000);
	return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}

function fmtDayDivider(ts, todayKey, yestKey, en) {
	var n = Number(ts) || 0;
	if (!n) return '';
	var d = new Date(n * 1000);
	var md = en ? (MONTH_SHORT[d.getMonth()] + ' ' + d.getDate()) : ((d.getMonth() + 1) + '月' + d.getDate() + '日');
	var dk = dateKey(n);
	if (dk === todayKey) return (en ? 'Today · ' : '今天 · ') + md;
	if (dk === yestKey) return (en ? 'Yesterday · ' : '昨天 · ') + md;
	return md;
}

function fmtRelAge(ts, nowTs, en) {
	var n = Number(ts) || 0;
	var now = Number(nowTs) || Math.floor(Date.now() / 1000);
	if (!n) return '';
	var diff = Math.max(0, now - n);
	if (diff < 45) return en ? 'Just now' : '刚刚';
	if (diff < 3600) return Math.floor(diff / 60) + (en ? 'm ago' : 'm前');
	if (diff < 86400) return Math.floor(diff / 3600) + (en ? 'h ago' : 'h前');
	return Math.floor(diff / 86400) + (en ? 'd ago' : 'd前');
}

function fmtDurCN(sec) {
	var s = Math.max(0, Math.floor(Number(sec) || 0));
	if (s < 60) return s + 's';
	var d = Math.floor(s / 86400);
	var h = Math.floor((s % 86400) / 3600);
	var m = Math.floor((s % 3600) / 60);
	if (d > 0) return h > 0 ? (d + 'd ' + h + 'h') : (d + 'd');
	if (h > 0) return m > 0 ? (h + 'h ' + m + 'm') : (h + 'h');
	return m + 'm';
}

function devDisplayName(item) {
	var fallback = zi18n.isEn() ? 'Unknown Client' : '未知设备';
	if (!item) return fallback;
	var clean = stripEmoji(item.name || item.host || '');
	return clean || item.ip || item.mac || fallback;
}

function guessCategory(name, vendor) {
	var s = (String(name || '') + ' ' + String(vendor || '')).toLowerCase();
	if (/watch|garmin|band/.test(s)) return 'watch';
	if (/ipad|tablet|matepad/.test(s)) return 'tablet';
	if (/iphone|android|pixel|xiaomi|redmi|oppo|vivo|oneplus|huawei|phone|mobile|galaxy/.test(s)) return 'phone';
	if (/macbook|laptop|thinkpad|notebook|mbp|mba|surface/.test(s)) return 'laptop';
	if (/imac|mac mini|mac studio|mac pro|desktop|workstation|\bpc\b/.test(s)) return 'desktop';
	if (/appletv|apple tv|bravia|chromecast|shield|roku|projector|\btv\b/.test(s)) return 'tv';
	if (/router|unifi|ubiquiti|openwrt|mesh|nas|synology|qnap|pve|server|docker|homelab|raspberry|\bpi\b/.test(s)) return 'server';
	if (/esp|tuya|yeelight|aqara|mijia|camera|cam|printer|epson|brother|homekit|echo|homepod|sonos|switch|plug|sensor|robot|vacuum/.test(s)) return 'iot';
	if (/apple/.test(s)) return 'phone';
	return 'generic';
}

function categorySvg(cat, size) {
	var sz = size || 15;
	var head = '<svg width="' + sz + '" height="' + sz + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">';
	if (cat === 'phone') {
		return head + '<rect x="6" y="2" width="12" height="20" rx="2.5"/><line x1="11" y1="18.5" x2="13" y2="18.5"/></svg>';
	}
	if (cat === 'watch') {
		return head + '<rect x="7" y="6" width="10" height="12" rx="2.5"/><path d="M9 6V3h6v3M9 18v3h6v-3"/></svg>';
	}
	if (cat === 'tablet') {
		return head + '<rect x="4" y="3" width="16" height="18" rx="2"/><line x1="11" y1="17.5" x2="13" y2="17.5"/></svg>';
	}
	if (cat === 'laptop') {
		return head + '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M2 20h20"/></svg>';
	}
	if (cat === 'desktop') {
		return head + '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/></svg>';
	}
	if (cat === 'tv') {
		return head + '<rect x="2" y="6" width="20" height="13" rx="2"/><path d="M17 2l-5 4-5-4"/></svg>';
	}
	if (cat === 'server') {
		return head + '<rect x="3" y="4" width="18" height="6" rx="1.5"/><rect x="3" y="14" width="18" height="6" rx="1.5"/><line x1="7" y1="7" x2="7.01" y2="7"/><line x1="7" y1="17" x2="7.01" y2="17"/></svg>';
	}
	if (cat === 'iot') {
		return head + '<path d="M12 3a6 6 0 0 1 6 6c0 2.3-1.2 4-2.3 5.1-.5.6-.7 1.2-.7 1.9v1H9v-1c0-.7-.2-1.3-.7-1.9C7.2 13 6 11.3 6 9a6 6 0 0 1 6-6z"/><line x1="9.5" y1="20" x2="14.5" y2="20"/></svg>';
	}
	return head + '<rect x="4" y="4" width="16" height="16" rx="3"/><circle cx="12" cy="12" r="2.5"/></svg>';
}

function formatEventTitle(ev) {
	var en = zi18n.isEn();
	var parts = [devDisplayName(ev)];
	if (ev.ip) parts.push(ev.ip);
	if (ev.vendor) parts.push(stripEmoji(ev.vendor));
	parts.push(ev.kind === 'offline' ? (en ? 'Disconnected' : '已离线') : (en ? 'Connected' : '已上线'));
	parts.push(fmtTime(ev.ts));
	if (ev.inferred) parts.push(en ? 'Hourly est.' : '历史小时推算');
	return parts.join(' · ');
}

return baseclass.extend({
	create: function(ov) {
		var inst = Object.create(this);
		inst.ov = ov || null;
		inst.data = null;
		inst.mode = 'exact';
		inst.kindFilter = 'all';
		inst.searchQuery = '';
		inst._cfg = { w: 6, h: 2 };
		inst._renderedKey = '';
		inst._renderedLang = null;
		inst._eventRefs = [];
		inst._shellMounted = false;
		return inst;
	},

	buildShell: function(cfg, meta) {
		var self = this;
		if (cfg) this._cfg = cfg;
		meta = meta || {};
		var en = zi18n.isEn();

		var kindBtn = E('button', {
			'type': 'button',
			'id': 'zora-dt-kind-btn',
			'class': 'micro-pill',
			'title': en ? 'Filter events: All / Joined / Left' : '筛选事件类型：全部 / 上线 / 离线',
			'click': function() {
				var idx = KIND_CYCLE.indexOf(self.kindFilter);
				self.kindFilter = KIND_CYCLE[(idx + 1) % KIND_CYCLE.length];
				self._syncHeader();
				self.render();
			}
		}, [
			E('span', { 'class': 'pill-mini-dot', 'aria-hidden': 'true' }),
			E('span', { 'id': 'zora-dt-kind-lbl' }, kindLabel(this.kindFilter, en))
		]);

		var modeSeg = E('div', { 'class': 'seg-control zora-mini-seg', 'id': 'zora-dt-modes' }, [
			'exact', '1m', '5m', '15m', '1h'
		].map(function(k) {
			return E('button', {
				'type': 'button',
				'class': 'seg-btn' + (self.mode === k ? ' is-active' : ''),
				'data-dt-mode': k,
				'click': function() {
					if (self.mode === k) return;
					self.mode = k;
					self._syncHeader();
					self.render();
				}
			}, modeLabel(k, en));
		}));

		return E('div', { 'class': 'bento-inner' }, [
			E('div', { 'class': 'card-head' }, [
				E('div', { 'class': 'card-head-left' }, [
					E('h2', { 'class': 'card-title' }, meta.title || zi18n.t('card.device_timeline.title')),
					E('span', { 'class': 'tabular', 'id': 'zora-dt-online-badge', 'style': 'display:inline-flex;align-items:center;gap:5px;font-size:11.5px;font-weight:600;color:var(--ok);white-space:nowrap;' }, en ? '0 Online' : '0 在线')
				]),
				E('div', { 'class': 'card-head-right' }, [
					kindBtn,
					modeSeg
				])
			]),
			E('div', { 'class': 'bento-body', 'id': 'zora-device-timeline-body' })
		]);
	},

	ingest: function(data) {
		if (!data || typeof data !== 'object') return;
		var payload = data;
		if (payload.modules && typeof payload.modules === 'object' && payload.modules.device_timeline) {
			payload = payload.modules.device_timeline;
		} else if (payload.device_timeline && typeof payload.device_timeline === 'object' && !Array.isArray(payload.devices)) {
			payload = payload.device_timeline;
		}
		this.data = payload;
	},

	_getCfg: function() {
		var ov = this.ov;
		var cfg = (ov && typeof ov.getWidgetCfg === 'function' && ov.getWidgetCfg('device_timeline')) || this._cfg || { w: 6, h: 2 };
		this._cfg = cfg;
		return cfg;
	},

	_computeSnapshot: function() {
		var d = this.data || {};
		var rawDevices = asArr(d.devices);
		var rawEvents = asArr(d.events);
		var nowTs = Number(d.ts) || Math.floor(Date.now() / 1000);

		var devByMac = {};
		var onlineCount = 0;
		var steadyCount = 0;
		for (var i = 0; i < rawDevices.length; i++) {
			var dev = rawDevices[i];
			if (!dev) continue;
			var mac = String(dev.mac || '').toLowerCase();
			if (mac) devByMac[mac] = dev;
			if (dev.online) onlineCount++;
			if (dev.always_online) steadyCount++;
		}

		var events = [];
		var joins24 = 0;
		var leaves24 = 0;
		for (var j = 0; j < rawEvents.length; j++) {
			var ev = rawEvents[j];
			if (!ev || typeof ev !== 'object') continue;
			var emac = String(ev.mac || '').toLowerCase();
			var refDev = emac ? devByMac[emac] : null;
			var kind = (ev.kind === 'offline') ? 'offline' : 'online';
			if (kind === 'online') joins24++;
			else leaves24++;
			events.push({
				ts: Number(ev.ts) || 0,
				kind: kind,
				mac: emac,
				ip: ev.ip || (refDev && refDev.ip) || '',
				name: ev.name || (refDev && refDev.name) || '',
				vendor: ev.vendor || (refDev && refDev.vendor) || '',
				duration_s: Number(ev.duration_s) || 0,
				inferred: !!ev.inferred,
				_dev: refDev || null
			});
		}

		events.sort(function(a, b) {
			if (a.ts !== b.ts) return b.ts - a.ts;
			if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
			return a.mac < b.mac ? -1 : (a.mac > b.mac ? 1 : 0);
		});

		var sum = (d.summary && typeof d.summary === 'object') ? d.summary : {};
		var totalDevices = sum.total_devices != null ? Number(sum.total_devices) : rawDevices.length;
		var onlineNow = sum.online_now != null ? Number(sum.online_now) : onlineCount;
		var steadyOnline = sum.steady_online != null ? Number(sum.steady_online) : steadyCount;

		return {
			ts: nowTs,
			devByMac: devByMac,
			events: events,
			joins24: joins24,
			leaves24: leaves24,
			summary: {
				total: totalDevices,
				online: onlineNow,
				steady: steadyOnline
			}
		};
	},

	_syncHeader: function(snap) {
		var ov = this.ov;
		var en = zi18n.isEn();
		var badge = byId(ov, 'zora-dt-online-badge');
		if (badge && snap) {
			var txt = snap.summary.online + (en ? ' Online' : ' 在线');
			if (snap.summary.steady > 0) {
				txt += ' · ' + snap.summary.steady + (en ? ' Steady' : ' 常驻');
			}
			badge.className = 'tabular';
			badge.style.color = snap.summary.online > 0 ? 'var(--ok)' : 'var(--ink-muted)';
			badge.innerHTML = '<span style="width:6px;height:6px;border-radius:50%;background:currentColor;display:inline-block;flex-shrink:0;"></span><span>' + esc(txt) + '</span>';
		}

		var kindBtn = byId(ov, 'zora-dt-kind-btn');
		if (kindBtn) {
			kindBtn.title = en ? 'Filter events: All / Joined / Left' : '筛选事件类型：全部 / 上线 / 离线';
			kindBtn.classList.toggle('is-active', this.kindFilter !== 'all');
			kindBtn.classList.toggle('is-online', this.kindFilter === 'online');
			kindBtn.classList.toggle('is-offline', this.kindFilter === 'offline');
			var lbl = byId(ov, 'zora-dt-kind-lbl');
			if (lbl) lbl.textContent = kindLabel(this.kindFilter, en);
		}

		var modeEl = byId(ov, 'zora-dt-modes');
		if (modeEl) {
			var self = this;
			modeEl.querySelectorAll('[data-dt-mode]').forEach(function(btn) {
				var k = btn.getAttribute('data-dt-mode');
				btn.textContent = modeLabel(k, en);
				btn.classList.toggle('is-active', k === self.mode);
			});
		}
	},

	_openEventInspector: function(ev) {
		var ov = this.ov;
		if (!ov || typeof ov.openInspector !== 'function' || !ev) return;
		var d = ev._dev || {};
		var fallback = {
			ip: ev.ip || d.ip || '',
			mac: ev.mac || d.mac || '',
			host: ev.name || d.name || '',
			name: devDisplayName(ev),
			vendor: ev.vendor || d.vendor || '',
			blocked: !!d.blocked,
			dn_bps: Number(d.dn_bps) || 0,
			up_bps: Number(d.up_bps) || 0,
			dn: Number(d.bytes_24h) || 0,
			up: 0,
			conns: Number(d.conns) || 0
		};
		ov.openInspector(fallback.ip, fallback.mac, false, fallback);
	},

	_ensureScaffold: function(box) {
		var lang = zi18n.getLang();
		var en = (lang === 'en');
		if (this._shellMounted && this._renderedLang === lang && box.querySelector('#zora-dt-scroll')) return;
		var self = this;
		this._renderedLang = lang;
		var ph = en ? 'Filter client...' : '筛选终端...';

		box.innerHTML =
			'<div class="zora-ut-wrap" id="zora-dt-wrap">' +
				'<div class="zora-ut-bar">' +
					'<div class="zora-ut-stats tabular" id="zora-dt-stats"></div>' +
					'<div class="zora-ut-search-wrap">' +
						'<svg class="zora-ut-search-ico" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>' +
						'<input type="search" id="zora-dt-search" class="zora-ut-search" placeholder="' + esc(ph) + '" autocomplete="off" spellcheck="false" aria-label="' + esc(ph) + '">' +
					'</div>' +
				'</div>' +
				'<div class="zora-ut-scroll" id="zora-dt-scroll"></div>' +
			'</div>';

		var searchEl = box.querySelector('#zora-dt-search');
		if (searchEl) {
			searchEl.value = this.searchQuery || '';
			searchEl.addEventListener('input', function() {
				self.searchQuery = String(searchEl.value || '').trim();
				self.render();
			});
		}

		if (!box._utBound) {
			box._utBound = true;
			box.addEventListener('click', function(e) {
				var t = e.target;
				if (!t || !t.closest) return;
				var resetBtn = t.closest('[data-ut-reset]');
				if (resetBtn) {
					self.kindFilter = 'all';
					self.searchQuery = '';
					var inp = box.querySelector('#zora-dt-search');
					if (inp) inp.value = '';
					self._syncHeader();
					self.render();
					return;
				}
				var row = t.closest('[data-ut-ev-idx]');
				if (row) {
					var idx = Number(row.getAttribute('data-ut-ev-idx'));
					var ev = (!isNaN(idx) && self._eventRefs[idx]) ? self._eventRefs[idx] : null;
					if (ev) self._openEventInspector(ev);
				}
			});
			box.addEventListener('keydown', function(e) {
				if (e.key !== 'Enter' && e.key !== ' ') return;
				var t = e.target;
				if (!t || !t.closest) return;
				var row = t.closest('[data-ut-ev-idx]');
				if (row) {
					e.preventDefault();
					var idx = Number(row.getAttribute('data-ut-ev-idx'));
					var ev = (!isNaN(idx) && self._eventRefs[idx]) ? self._eventRefs[idx] : null;
					if (ev) self._openEventInspector(ev);
				}
			});
		}
		this._shellMounted = true;
	},

	_filterEvents: function(events) {
		var kind = this.kindFilter;
		var q = (this.searchQuery || '').toLowerCase();
		if (kind === 'all' && !q) return events;

		var out = [];
		for (var i = 0; i < events.length; i++) {
			var ev = events[i];
			if (kind !== 'all' && ev.kind !== kind) continue;
			if (q) {
				var hay = (devDisplayName(ev) + ' ' + (ev.name || '') + ' ' + (ev.ip || '') + ' ' + (ev.mac || '') + ' ' + (ev.vendor || '')).toLowerCase();
				if (hay.indexOf(q) === -1) continue;
			}
			out.push(ev);
		}
		return out;
	},

	_renderExactSections: function(events, snap) {
		var en = zi18n.isEn();
		var todayKey = dateKey(snap.ts);
		var yestKey = dateKey(snap.ts - 86400);
		var sections = [];
		var curSec = null;

		for (var i = 0; i < events.length; i++) {
			var ev = events[i];
			var dk = dateKey(ev.ts);
			if (!curSec || curSec.dk !== dk) {
				curSec = {
					dk: dk,
					label: fmtDayDivider(ev.ts, todayKey, yestKey, en),
					items: []
				};
				sections.push(curSec);
			}
			curSec.items.push(ev);
		}

		var html = [];
		for (var s = 0; s < sections.length; s++) {
			var sec = sections[s];
			html.push(
				'<div class="zora-ut-day">' +
					'<span class="zora-ut-day-lbl">' + esc(sec.label) + '</span>' +
					'<span class="zora-ut-day-rule" aria-hidden="true"></span>' +
					'<span class="tabular" style="font-size:11px;font-weight:500;color:var(--ink-muted);padding:0 2px;">' + sec.items.length + '</span>' +
				'</div>'
			);
			html.push('<div class="zora-ut-group">');
			for (var r = 0; r < sec.items.length; r++) {
				var item = sec.items[r];
				var evIdx = this._eventRefs.length;
				this._eventRefs.push(item);

				var isOff = item.kind === 'offline';
				var cat = guessCategory(item.name, item.vendor);
				var relTxt = item.inferred ? (en ? '~Hourly' : '约整点') : fmtRelAge(item.ts, snap.ts, en);
				var pillTxt = isOff ? (en ? 'Left' : '已离线') : (en ? 'Joined' : '已上线');
				var durTxt = '';
				if (isOff) {
					durTxt = item.duration_s >= 60
						? ((en ? 'Online ' : '在线 ') + fmtDurCN(item.duration_s))
						: (en ? 'Brief session' : '短暂连接');
				} else {
					durTxt = item.duration_s >= 60
						? (en ? ('Reconnected after ' + fmtDurCN(item.duration_s)) : ('离线 ' + fmtDurCN(item.duration_s) + ' 后重连'))
						: (en ? 'New session' : '刚刚接入');
				}

				html.push(
					'<div class="zora-ut-row ' + (isOff ? 'is-offline' : 'is-online') + (item.inferred ? ' is-inferred' : '') + '" role="button" tabindex="0" data-ut-ev-idx="' + evIdx + '" title="' + esc(formatEventTitle(item)) + '">' +
						'<div class="zora-ut-time">' +
							'<span class="zora-ut-clock mono tabular">' + esc(fmtClockHMS(item.ts)) + '</span>' +
							'<span class="zora-ut-rel">' + esc(relTxt) + '</span>' +
						'</div>' +
						'<div class="zora-ut-spine" aria-hidden="true">' +
							'<span class="zora-ut-line"></span>' +
							'<span class="zora-ut-dot ' + (isOff ? 'is-offline' : 'is-online') + '"></span>' +
						'</div>' +
						'<div class="zora-ut-main">' +
							'<span style="display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;flex-shrink:0;color:var(--ink-muted);opacity:0.85;">' + categorySvg(cat, 14) + '</span>' +
							'<div class="zora-ut-ident">' +
								'<span class="zora-ut-name">' + esc(devDisplayName(item)) + '</span>' +
								(item.ip ? ('<span class="zora-ut-ip mono tabular">' + esc(item.ip) + '</span>') : '') +
							'</div>' +
							'<div class="zora-ut-meta">' +
								'<span style="display:inline-flex;align-items:center;gap:4px;font-size:11px;font-weight:500;white-space:nowrap;color:' + (isOff ? 'var(--ink-muted)' : 'var(--ok)') + ';"><span style="width:5px;height:5px;border-radius:50%;background:currentColor;flex-shrink:0;"></span>' + esc(pillTxt) + '</span>' +
								'<span class="zora-ut-dur tabular">' + esc(durTxt) + '</span>' +
							'</div>' +
						'</div>' +
					'</div>'
				);
			}
			html.push('</div>');
		}
		return html.join('');
	},

	_renderBucketSections: function(events, snap, bucketSec) {
		var en = zi18n.isEn();
		var todayKey = dateKey(snap.ts);
		var yestKey = dateKey(snap.ts - 86400);
		var buckets = [];
		var bucketMap = {};

		for (var i = 0; i < events.length; i++) {
			var ev = events[i];
			var bTs = Math.floor(ev.ts / bucketSec) * bucketSec;
			var bKey = String(bTs);
			var b = bucketMap[bKey];
			if (!b) {
				b = { ts: bTs, dk: dateKey(bTs), joins: 0, leaves: 0, events: [] };
				bucketMap[bKey] = b;
				buckets.push(b);
			}
			b.events.push(ev);
			if (ev.kind === 'offline') b.leaves++;
			else b.joins++;
		}

		buckets.sort(function(a, b) { return b.ts - a.ts; });

		var sections = [];
		var curSec = null;
		for (var j = 0; j < buckets.length; j++) {
			var bk = buckets[j];
			if (!curSec || curSec.dk !== bk.dk) {
				curSec = {
					dk: bk.dk,
					label: fmtDayDivider(bk.ts, todayKey, yestKey, en),
					buckets: [],
					evCount: 0
				};
				sections.push(curSec);
			}
			curSec.buckets.push(bk);
			curSec.evCount += bk.events.length;
		}

		var html = [];
		for (var s = 0; s < sections.length; s++) {
			var sec = sections[s];
			html.push(
				'<div class="zora-ut-day">' +
					'<span class="zora-ut-day-lbl">' + esc(sec.label) + '</span>' +
					'<span class="zora-ut-day-rule" aria-hidden="true"></span>' +
					'<span class="tabular" style="font-size:11px;font-weight:500;color:var(--ink-muted);padding:0 2px;">' + sec.evCount + '</span>' +
				'</div>'
			);
			html.push('<div class="zora-ut-group">');
			for (var k = 0; k < sec.buckets.length; k++) {
				var bkt = sec.buckets[k];
				var dotCls = (bkt.joins > 0 && bkt.leaves > 0)
					? 'is-mixed'
					: (bkt.joins > 0 ? 'is-online' : 'is-offline');

				var headDeltas = [];
				if (bkt.joins > 0) headDeltas.push('<span class="zora-ut-bdelta is-online tabular">+' + bkt.joins + (en ? ' Joined' : ' 上线') + '</span>');
				if (bkt.leaves > 0) headDeltas.push('<span class="zora-ut-bdelta is-offline tabular">-' + bkt.leaves + (en ? ' Left' : ' 离线') + '</span>');

				var miniRows = new Array(bkt.events.length);
				for (var m = 0; m < bkt.events.length; m++) {
					var evItem = bkt.events[m];
					var evIdx = this._eventRefs.length;
					this._eventRefs.push(evItem);
					var isOff = evItem.kind === 'offline';
					var cat = guessCategory(evItem.name, evItem.vendor);
					var durTxt = isOff
						? (evItem.duration_s >= 60 ? ((en ? 'Online ' : '在线 ') + fmtDurCN(evItem.duration_s)) : (en ? 'Brief session' : '短暂连接'))
						: (evItem.duration_s >= 60 ? (en ? ('Reconnected after ' + fmtDurCN(evItem.duration_s)) : ('离线 ' + fmtDurCN(evItem.duration_s) + ' 后重连')) : (en ? 'New session' : '刚刚接入'));

					miniRows[m] =
						'<div class="zora-ut-mini-row ' + (isOff ? 'is-offline' : 'is-online') + '" role="button" tabindex="0" data-ut-ev-idx="' + evIdx + '" title="' + esc(formatEventTitle(evItem)) + '">' +
							'<span class="zora-ut-mini-dot ' + (isOff ? 'is-offline' : 'is-online') + '" aria-hidden="true"></span>' +
							'<span style="display:inline-flex;align-items:center;justify-content:center;width:15px;height:15px;flex-shrink:0;color:var(--ink-muted);opacity:0.85;">' + categorySvg(cat, 13) + '</span>' +
							'<span class="zora-ut-name">' + esc(devDisplayName(evItem)) + '</span>' +
							(evItem.ip ? ('<span class="zora-ut-ip mono tabular">' + esc(evItem.ip) + '</span>') : '') +
							'<span class="zora-ut-mini-right">' +
								'<span class="zora-ut-mini-ts mono tabular">' + esc(fmtClockHMS(evItem.ts)) + '</span>' +
								'<span style="display:inline-flex;align-items:center;gap:4px;font-size:11px;font-weight:500;white-space:nowrap;color:' + (isOff ? 'var(--ink-muted)' : 'var(--ok)') + ';"><span style="width:5px;height:5px;border-radius:50%;background:currentColor;flex-shrink:0;"></span>' + esc(isOff ? (en ? 'Left' : '已离线') : (en ? 'Joined' : '已上线')) + '</span>' +
								'<span class="zora-ut-dur tabular">' + esc(durTxt) + '</span>' +
							'</span>' +
						'</div>';
				}

				html.push(
					'<div class="zora-ut-bucket">' +
						'<div class="zora-ut-time">' +
							'<span class="zora-ut-clock mono tabular">' + esc(fmtClockHM(bkt.ts)) + '</span>' +
							'<span class="zora-ut-rel">' + esc(fmtRelAge(bkt.ts, snap.ts, en)) + '</span>' +
						'</div>' +
						'<div class="zora-ut-spine" aria-hidden="true">' +
							'<span class="zora-ut-line"></span>' +
							'<span class="zora-ut-dot ' + dotCls + '"></span>' +
						'</div>' +
						'<div class="zora-ut-bucket-body">' +
							'<div class="zora-ut-bucket-head">' +
								headDeltas.join('<span class="zora-ut-stat-sep">·</span>') +
							'</div>' +
							'<div class="zora-ut-mini-list">' + miniRows.join('') + '</div>' +
						'</div>' +
					'</div>'
				);
			}
			html.push('</div>');
		}
		return html.join('');
	},

	render: function() {
		var ov = this.ov;
		var box = byId(ov, 'zora-device-timeline-body');
		if (!box) return;
		var en = zi18n.isEn();

		if (!this.data) {
			this._shellMounted = false;
			this._renderedLang = null;
			this._syncHeader(null);
			box.innerHTML = '<div class="clients-empty">' + esc(zi18n.t('common.loading')) + '</div>';
			return;
		}

		this._ensureScaffold(box);

		var wrapEl = box.querySelector('#zora-dt-wrap');
		var statsEl = box.querySelector('#zora-dt-stats');
		var scrollEl = box.querySelector('#zora-dt-scroll');
		if (!wrapEl || !statsEl || !scrollEl) return;

		var renderKey = this.mode + '|' + this.kindFilter + '|' + this.searchQuery;
		var prevScrollTop = (this._renderedKey === renderKey) ? scrollEl.scrollTop : 0;

		var snap = this._computeSnapshot();
		this._syncHeader(snap);

		var cfg = this._getCfg();
		var w = Number(cfg && cfg.w) || 6;
		var h = Number(cfg && cfg.h) || 2;
		wrapEl.className = 'zora-ut-wrap is-h' + h + (w <= 4 ? ' is-w4' : (w >= 12 ? ' is-w12' : ''));
		wrapEl.setAttribute('data-h', String(h));
		wrapEl.setAttribute('data-w', String(w));

		var filtered = this._filterEvents(snap.events);
		var isFiltered = (this.kindFilter !== 'all' || !!this.searchQuery);

		statsEl.innerHTML = en
			? ('<span>24h <strong>' + snap.events.length + '</strong> events</span>' +
				'<span class="zora-ut-stat-sep">·</span>' +
				'<span class="zora-ut-stat-up">↑ ' + snap.joins24 + ' Joined</span>' +
				'<span class="zora-ut-stat-dn">↓ ' + snap.leaves24 + ' Left</span>' +
				(snap.summary.steady > 0
					? ('<span class="zora-ut-stat-sep zora-ut-steady-sep">·</span><span class="zora-ut-steady"><strong>' + snap.summary.steady + '</strong> Steady (quiet)</span>')
					: '') +
				(isFiltered ? ('<span class="zora-ut-stat-sep">·</span><span class="zora-ut-match">' + filtered.length + ' matched</span>') : ''))
			: ('<span>24h 变更 <strong>' + snap.events.length + '</strong> 次</span>' +
				'<span class="zora-ut-stat-sep">·</span>' +
				'<span class="zora-ut-stat-up">↑ ' + snap.joins24 + ' 上线</span>' +
				'<span class="zora-ut-stat-dn">↓ ' + snap.leaves24 + ' 离线</span>' +
				(snap.summary.steady > 0
					? ('<span class="zora-ut-stat-sep zora-ut-steady-sep">·</span><span class="zora-ut-steady">常驻 <strong>' + snap.summary.steady + '</strong> 台（已静默）</span>')
					: '') +
				(isFiltered ? ('<span class="zora-ut-stat-sep">·</span><span class="zora-ut-match">匹配 ' + filtered.length + ' 条</span>') : ''));

		this._eventRefs = [];

		if (snap.events.length === 0) {
			scrollEl.innerHTML =
				'<div class="zora-ut-empty">' +
					'<span class="zora-ut-empty-ico" aria-hidden="true">' +
						'<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="m9 12 2 2 4-4"/></svg>' +
					'</span>' +
					'<div class="zora-ut-empty-title">' + (en ? 'No Transitions in Past 24h' : '过去 24 小时无上下线变更') + '</div>' +
					'<div class="zora-ut-empty-sub">' + (en ? (snap.summary.online + ' clients currently online with no state changes') : ('当前 ' + snap.summary.online + ' 台设备保持在线')) + '</div>' +
				'</div>';
		} else if (filtered.length === 0) {
			scrollEl.innerHTML =
				'<div class="zora-ut-empty is-filter">' +
					'<div class="zora-ut-empty-title">' + (en ? 'No Matching Events' : '无匹配记录') + '</div>' +
					'<div class="zora-ut-empty-sub">' + (en ? 'No client state changes match the active filter' : '当前筛选条件下未命中任何记录') + '</div>' +
					'<button type="button" class="micro-pill" data-ut-reset="1">' + (en ? 'Reset Filter' : '重置筛选') + '</button>' +
				'</div>';
		} else if (this.mode === 'exact') {
			scrollEl.innerHTML = this._renderExactSections(filtered, snap);
		} else {
			var bSec = BUCKET_SECS[this.mode] || 300;
			scrollEl.innerHTML = this._renderBucketSections(filtered, snap, bSec);
		}

		this._renderedKey = renderKey;
		if (prevScrollTop > 0) {
			scrollEl.scrollTop = prevScrollTop;
		}
	}
});
