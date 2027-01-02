'use strict';
'require baseclass';
'require zora.dom as dom';
'require zora.rpc as zrpc';
'require zora.i18n as zi18n';
'require zora.icons as zicons';
'require zora.ui_controls as zui';
'require zora.overview.format as F';

var esc = dom.esc, byId = dom.byId, asArr = dom.asArr, pad2 = dom.pad2;
var fmtClockHM = dom.fmtClockHM, fmtClockHMS = dom.fmtClockHMS;
var fmtTime = zrpc.fmtTime, stripEmoji = zrpc.stripEmoji;
var ingressTagTitle = F.ingressTagTitle, Ltxt = F.Ltxt;

function patchHtmlAnchored(box, html, scrollSelectors) {
	if (!box) return;
	if (typeof window !== 'undefined' && window.ZoraShell && typeof window.ZoraShell.patchHtmlAnchored === 'function') {
		window.ZoraShell.patchHtmlAnchored(box, html, scrollSelectors);
		return;
	}
	box.innerHTML = (typeof html === 'function') ? html() : String(html || '');
}

var BUCKET_SECS = { '5m': 300, '1h': 3600 };
var MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
var KIND_CYCLE = ['all', 'online', 'offline'];
var MODE_LABELS = { exact: ['逐秒', 'Exact'], '5m': ['5分', '5m'], '1h': ['1时', '1h'] };
var CHEV_SVG = '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
var WIFI_BADGE_SVG = '<svg style="display:block" width="11" height="9" viewBox="3 9.5 18 12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.55a11 11 0 0 1 14.08 0"/><path d="M8.53 16.11a6 6 0 0 1 6.95 0"/><circle cx="12" cy="20" r="1" fill="currentColor"/></svg>';
var WIRED_BADGE_SVG = '<svg style="display:block" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8M12 17v4"/></svg>';
var WG_BADGE_SVG = '<svg style="display:block" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>';

function connBadgeHtml(ev, ov) {
	if (!ev) return '';
	var tag = String(ev.ingress_tag || '').trim();
	if (tag) {
		var tipTag = (typeof ingressTagTitle === 'function') ? ingressTagTitle(tag) : (tag + ' Tunnel');
		return '<span class="client-link-badge mono is-wg is-ut-badge" title="' + esc(tipTag) + '">' + WG_BADGE_SVG + '<span>' + esc(tag) + '</span></span>';
	}
	var band = String(ev.band || '').trim();
	if (!band && ev.kind === 'online' && ev._dev && ev._dev.online && ev.mac) {
		var meta = (ov && typeof ov.getClientMeta === 'function') ? ov.getClientMeta(ev.mac) : null;
		if (meta) {
			if (meta.link === 'wifi') band = String(meta.bandShort || meta.band || '').trim();
			else if (meta.link === 'wired' || meta.link === 'lan') band = 'LAN';
		}
	}
	if (!band) return '';
	var low = band.toLowerCase(), cls = '', svg = '', lbl = '', tip = '';
	if (low.indexOf('6') >= 0) {
		cls = 'is-6g'; svg = WIFI_BADGE_SVG; lbl = '6G'; tip = 'Wi-Fi 6GHz';
	} else if (low.indexOf('5') >= 0) {
		cls = 'is-5g'; svg = WIFI_BADGE_SVG; lbl = '5G'; tip = 'Wi-Fi 5GHz';
	} else if (low.indexOf('2.4') >= 0 || low.indexOf('2g') >= 0) {
		cls = 'is-2g'; svg = WIFI_BADGE_SVG; lbl = '2.4G'; tip = 'Wi-Fi 2.4GHz';
	} else if (low === 'lan' || low === 'wired' || low === 'eth' || low === 'ethernet') {
		cls = 'is-wired'; svg = WIRED_BADGE_SVG; lbl = Ltxt('有线', 'LAN'); tip = Ltxt('有线连接', 'Wired LAN');
	} else {
		return '';
	}
	return '<span class="client-link-badge mono ' + cls + ' is-ut-badge" title="' + esc(tip) + '">' + svg + '<span>' + esc(lbl) + '</span></span>';
}

function startOfDayTs(ts) {
	var d = new Date((Number(ts) || 0) * 1000);
	d.setHours(0, 0, 0, 0);
	return Math.floor(d.getTime() / 1000);
}

function fmtShortMD(dk, en) {
	var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dk || ''));
	if (!m) return dk;
	var mo = Number(m[2]), dy = Number(m[3]);
	return en ? (MONTH_SHORT[mo - 1] + ' ' + dy) : (mo + '月' + dy + '日');
}

function formatHourKeyLabel(startKey, endKey, en) {
	var p = function(k) {
		var m = /^(\d{4})-(\d{2})-(\d{2})(?:\s+(\d{2}))?/.exec(String(k || ''));
		return m ? { ymd: m[1] + '-' + m[2] + '-' + m[3], md: en ? (MONTH_SHORT[Number(m[2]) - 1] + ' ' + Number(m[3])) : (Number(m[2]) + '月' + Number(m[3]) + '日'), hr: m[4] != null ? m[4] : null } : null;
	};
	var s = p(startKey), e = p(endKey);
	if (!s) return en ? 'Custom' : '自定义';
	if (!e || s.ymd === e.ymd) {
		if (s.hr != null && e && e.hr != null && !(s.hr === '00' && e.hr === '23')) return s.md + ' ' + s.hr + '–' + e.hr;
		return s.md;
	}
	return s.md + '–' + e.md;
}

function parseRangeHourBounds(startKey, endKey) {
	var parse = function(k, fallbackHr) {
		var m = /^(\d{4})-(\d{2})-(\d{2})(?:\s+(\d{2}))?/.exec(String(k || ''));
		if (!m) return null;
		var hr = m[4] != null ? Number(m[4]) : fallbackHr;
		var d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), hr, fallbackHr === 23 ? 59 : 0, fallbackHr === 23 ? 59 : 0);
		return Math.floor(d.getTime() / 1000);
	};
	var s = parse(startKey, 0), e = parse(endKey, 23);
	if (s != null && e != null && e < s) { var t = s; s = e; e = t; }
	// Extend end bound to :59:59 when hour is specified so the full end hour is included.
	if (e != null) {
		var em = /^\d{4}-\d{2}-\d{2}\s+(\d{2})$/.exec(String(endKey || ''));
		if (em) e += 3599;
	}
	return { start: s, end: e };
}

function timeFilterLabel(tf, en, customStartKey, customEndKey) {
	if (!tf || tf === 'all') return en ? 'All Time' : '全部时间';
	if (tf === 'today') return en ? 'Today' : '今天';
	if (tf === 'yesterday') return en ? 'Yesterday' : '昨天';
	if (tf === '24h') return en ? 'Last 24h' : '近 24 小时';
	if (tf === '3d') return en ? 'Last 3d' : '近 3 天';
	if (tf === 'custom') return formatHourKeyLabel(customStartKey, customEndKey, en);
	if (tf.indexOf('day:') === 0) return fmtShortMD(tf.slice(4), en);
	return en ? 'All Time' : '全部时间';
}

function matchTimeFilter(evTs, tf, nowTs, customStartKey, customEndKey) {
	if (!tf || tf === 'all') return true;
	var ts = Number(evTs) || 0;
	if (!ts) return false;
	if (tf === '24h') return ts >= nowTs - 86400;
	if (tf === '3d') return ts >= nowTs - 3 * 86400;
	if (tf === 'today') return dateKey(ts) === dateKey(nowTs);
	if (tf === 'yesterday') return dateKey(ts) === dateKey(startOfDayTs(nowTs) - 1);
	if (tf === 'custom') {
		var b = parseRangeHourBounds(customStartKey, customEndKey);
		if (b.start != null && ts < b.start) return false;
		if (b.end != null && ts > b.end) return false;
		return true;
	}
	if (tf.indexOf('day:') === 0) return dateKey(ts) === tf.slice(4);
	return true;
}

function kindLabel(k, en) { return k === 'online' ? (en ? 'Joined' : '上线') : (k === 'offline' ? (en ? 'Left' : '离线') : (en ? 'All' : '全部')); }
function modeLabel(m, en) { return MODE_LABELS[m] ? MODE_LABELS[m][en ? 1 : 0] : m; }

function dateKey(ts) {
	var n = Number(ts) || 0;
	if (!n) return '';
	var d = new Date(n * 1000);
	return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}

function fmtDayDivider(ts, todayKey, yestKey, en) {
	var n = Number(ts) || 0;
	if (!n) return '';
	var d = new Date(n * 1000), dk = dateKey(n);
	var md = en ? (MONTH_SHORT[d.getMonth()] + ' ' + d.getDate()) : ((d.getMonth() + 1) + '月' + d.getDate() + '日');
	return (dk === todayKey ? (en ? 'Today · ' : '今天 · ') : (dk === yestKey ? (en ? 'Yesterday · ' : '昨天 · ') : '')) + md;
}

function fmtRelAge(ts, nowTs, en) {
	var n = Number(ts) || 0;
	if (!n) return '';
	var diff = Math.max(0, (Number(nowTs) || Math.floor(Date.now() / 1000)) - n);
	if (diff < 45) return en ? 'Just now' : '刚刚';
	if (diff < 3600) return Math.floor(diff / 60) + (en ? 'm ago' : 'm前');
	if (diff < 86400) return Math.floor(diff / 3600) + (en ? 'h ago' : 'h前');
	return Math.floor(diff / 86400) + (en ? 'd ago' : 'd前');
}

function fmtDurCN(sec) {
	var s = Math.max(0, Math.floor(Number(sec) || 0));
	if (s < 60) return s + 's';
	var d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
	return d > 0 ? (h > 0 ? d + 'd ' + h + 'h' : d + 'd') : (h > 0 ? (m > 0 ? h + 'h ' + m + 'm' : h + 'h') : m + 'm');
}

function devDisplayName(item) {
	var fb = zi18n.isEn() ? 'Unknown Client' : '未知设备';
	return item ? (stripEmoji(item.name || item.host || '') || item.ip || item.mac || fb) : fb;
}

function timelineDevKey(obj) {
	if (!obj) return '';
	var mac = String(obj.mac || '').toLowerCase();
	if (mac) return mac;
	var did = String(obj.device_id || obj.deviceId || '').trim();
	if (did) return did;
	var ing = String(obj.ingress || '').trim();
	var ip = String(obj.ip || '').trim();
	if (ing && ip) return 'ing_' + ing + '_' + ip.replace(/\./g, '_');
	return ip ? ('ip:' + ip) : '';
}

function formatEventTitle(ev) {
	var en = zi18n.isEn(), name = devDisplayName(ev);
	var parts = [ev.ingress_tag ? (name + ' [' + String(ev.ingress_tag) + ']') : name];
	if (ev.ip) parts.push(ev.ip);
	if (ev.vendor) parts.push(stripEmoji(ev.vendor));
	parts.push(ev.kind === 'offline' ? (en ? 'Disconnected' : '已离线') : (en ? 'Connected' : '已上线'), fmtTime(ev.ts));
	if (ev.inferred) parts.push(en ? 'Hourly est.' : '历史小时推算');
	return parts.join(' · ');
}

function fmtEvDur(ev, en) {
	if (ev.kind === 'offline')
		return ev.duration_s >= 60 ? ((en ? 'Online ' : '在线 ') + fmtDurCN(ev.duration_s)) : (en ? 'Brief session' : '短暂连接');
	return ev.duration_s >= 60
		? (en ? ('Reconnected after ' + fmtDurCN(ev.duration_s)) : ('离线 ' + fmtDurCN(ev.duration_s) + ' 后重连'))
		: (en ? 'New session' : '刚刚接入');
}

function groupByDay(list, getTs, getCount, snapTs, en) {
	var todayKey = dateKey(snapTs), yestKey = dateKey(snapTs - 86400), secs = [], cur = null;
	for (var i = 0; i < list.length; i++) {
		var ts = getTs(list[i]), dk = dateKey(ts);
		if (!cur || cur.dk !== dk) { cur = { dk: dk, label: fmtDayDivider(ts, todayKey, yestKey, en), items: [], count: 0 }; secs.push(cur); }
		cur.items.push(list[i]);
		cur.count += getCount(list[i]);
	}
	return secs;
}

function dayHeaderHtml(label, count) {
	return '<div class="zora-ut-day"><span class="zora-ut-day-lbl">' + esc(label) + '</span><span class="zora-ut-day-rule" aria-hidden="true"></span>' +
		'<span class="tabular" style="font-size:11px;font-weight:500;color:var(--ink-muted);padding:0 2px;">' + count + '</span></div>';
}
function statusPillHtml(isOff, en) {
	return '<span class="z-status ' + (isOff ? 'is-muted' : 'is-ok') + '"><span class="z-status-dot" aria-hidden="true"></span><span>' +
		esc(isOff ? (en ? 'Left' : '已离线') : (en ? 'Joined' : '已上线')) + '</span></span>';
}
function spineHtml(dotCls) {
	return '<div class="zora-ut-spine" aria-hidden="true"><span class="zora-ut-line"></span><span class="zora-ut-dot ' + dotCls + '"></span></div>';
}

return baseclass.extend({
	create: function(ov) {
		var inst = Object.create(this);
		inst.ov = ov || null; inst.data = null; inst.mode = 'exact'; inst.kindFilter = 'all'; inst.timeFilter = 'today'; inst.customStartKey = ''; inst.customEndKey = ''; inst.searchQuery = '';
		inst._cfg = { w: 6, h: 2 }; inst._renderedKey = ''; inst._renderedLang = null;
		inst._lastRenderSig = ''; inst._lastBadgeSig = ''; inst._eventRefs = []; inst._shellMounted = false;
		return inst;
	},

	buildShell: function(cfg, meta) {
		var self = this, en = zi18n.isEn();
		if (cfg) this._cfg = cfg;
		meta = meta || {};
		var rangeBtn = E('button', {
			'type': 'button', 'id': 'zora-dt-range-btn', 'class': 'micro-pill zora-range-trigger',
			'data-range-trigger': '1', 'aria-haspopup': 'dialog',
			'title': en ? 'Filter by time range' : '按时间范围筛选',
			'click': function(ev) { self._toggleRangePop(ev.currentTarget); }
		}, [
			E('span', { 'class': 'zora-range-trigger-lbl', 'id': 'zora-dt-range-lbl' }, timeFilterLabel(this.timeFilter, en, this.customStartKey, this.customEndKey)),
			(function() {
				var sp = E('span', { 'class': 'zora-range-trigger-chev', 'aria-hidden': 'true' });
				sp.innerHTML = CHEV_SVG;
				return sp;
			})()
		]);

		var kindBtn = E('button', {
			'type': 'button', 'id': 'zora-dt-kind-btn', 'class': 'micro-pill',
			'title': en ? 'Filter events: All / Joined / Left' : '筛选事件类型：全部 / 上线 / 离线',
			'click': function() { self.kindFilter = KIND_CYCLE[(KIND_CYCLE.indexOf(self.kindFilter) + 1) % KIND_CYCLE.length]; self._syncHeader(); self.render(); }
		}, [E('span', { 'class': 'pill-mini-dot', 'aria-hidden': 'true' }), E('span', { 'id': 'zora-dt-kind-lbl' }, kindLabel(this.kindFilter, en))]);

		var modeSeg = E('div', { 'class': 'seg-control zora-mini-seg', 'id': 'zora-dt-modes' },
			['exact', '1h'].map(function(k) {
				return E('button', {
					'type': 'button', 'class': 'seg-btn' + (self.mode === k ? ' is-active' : ''), 'data-dt-mode': k,
					'click': function() { if (self.mode !== k) { self.mode = k; self._syncHeader(); self.render(); } }
				}, modeLabel(k, en));
			}));

		return E('div', { 'class': 'bento-inner' }, [
			E('div', { 'class': 'card-head' }, [
				E('div', { 'class': 'card-head-left' }, [
					E('h2', { 'class': 'card-title' }, meta.title || zi18n.t('card.device_timeline.title')),
					E('span', { 'class': 'z-status is-muted tabular', 'id': 'zora-dt-online-badge' }, [
						E('span', { 'class': 'z-status-dot', 'aria-hidden': 'true' }),
						E('span', {}, en ? '0 Online' : '0 在线')
					])
				]),
				E('div', { 'class': 'card-head-right' }, [rangeBtn, kindBtn, modeSeg])
			]),
			E('div', { 'class': 'bento-body', 'id': 'zora-device-timeline-body' })
		]);
	},

	ingest: function(data) {
		if (!data || typeof data !== 'object') return;
		var p = data;
		if (p.modules && typeof p.modules === 'object' && p.modules.device_timeline) p = p.modules.device_timeline;
		else if (p.device_timeline && typeof p.device_timeline === 'object' && !Array.isArray(p.devices)) p = p.device_timeline;
		this.data = p;
	},

	_getCfg: function() {
		var ov = this.ov;
		this._cfg = (ov && typeof ov.getWidgetCfg === 'function' && ov.getWidgetCfg('device_timeline')) || this._cfg || { w: 6, h: 2 };
		return this._cfg;
	},

	_computeSnapshot: function() {
		var d = this.data || {}, rawDevices = asArr(d.devices), rawEvents = asArr(d.events);
		var nowTs = Number(d.ts) || Math.floor(Date.now() / 1000);
		var devByMac = {}, devByKey = {}, devByIp = {}, onlineCount = 0, steadyCount = 0, invByMac = {}, invByIp = {};
		for (var i = 0; i < rawDevices.length; i++) {
			var dev = rawDevices[i];
			if (!dev) continue;
			var mac = String(dev.mac || '').toLowerCase();
			if (mac) devByMac[mac] = dev;
			var dkey = timelineDevKey(dev);
			if (dkey) devByKey[dkey] = dev;
			if (dev.ip) devByIp[dev.ip] = dev;
			if (dev.online) onlineCount++;
			if (dev.always_online) steadyCount++;
		}
		var invList = (this.ov && Array.isArray(this.ov.devInv)) ? this.ov.devInv : [];
		for (var ii = 0; ii < invList.length; ii++) {
			var iv = invList[ii];
			if (!iv) continue;
			if (iv.mac) invByMac[String(iv.mac).toLowerCase()] = iv;
			if (iv.ip) invByIp[iv.ip] = iv;
		}
		var events = [], joins24 = 0, leaves24 = 0, cutoff24 = nowTs - 86400;
		for (var j = 0; j < rawEvents.length; j++) {
			var ev = rawEvents[j];
			if (!ev || typeof ev !== 'object') continue;
			var evTs = Number(ev.ts) || 0;
			var emac = String(ev.mac || '').toLowerCase(), evKey = timelineDevKey(ev), rawIp = ev.ip || '';
			var refDev = (emac && devByMac[emac]) || (evKey && devByKey[evKey]) || (rawIp && devByIp[rawIp]) || null;
			var eip = rawIp || (refDev && refDev.ip) || '', inv = (emac && invByMac[emac]) || (eip && invByIp[eip]) || null;
			var kind = (ev.kind === 'offline') ? 'offline' : 'online';
			if (evTs >= cutoff24) {
				if (kind === 'online') joins24++; else leaves24++;
			}
			var evIngress = ev.ingress || (refDev && refDev.ingress) || (inv && inv.ingress) || '';
			var evIngressTag = ev.ingress_tag || (refDev && refDev.ingress_tag) || (inv && inv.ingress_tag) || '';
			var evDeviceId = ev.device_id || ev.deviceId || (refDev && (refDev.device_id || refDev.deviceId)) || (inv && (inv.device_id || inv.deviceId)) || '';
			var evIdentityMode = ev.identity_mode || ev.identityMode || (refDev && (refDev.identity_mode || refDev.identityMode)) || (inv && (inv.identity_mode || inv.identityMode)) || '';
			events.push({
				ts: evTs, kind: kind, mac: emac, ip: eip || (inv && inv.ip) || '',
				device_id: evDeviceId, identity_mode: evIdentityMode,
				ingress: evIngress, ingress_tag: evIngressTag,
				band: String(ev.band || '').trim(),
				name: ev.name || (refDev && refDev.name) || (inv && inv.host) || '',
				host: ev.host || (refDev && refDev.host) || (inv && inv.host) || '',
				vendor: ev.vendor || (refDev && refDev.vendor) || (inv && inv.vendor) || '',
				device_type: (inv && inv.device_type) || ev.device_type || (refDev && refDev.device_type) || '',
				icon: (inv && inv.icon != null) ? inv.icon : (ev.icon || (refDev && refDev.icon) || ''),
				duration_s: Number(ev.duration_s) || 0, inferred: !!ev.inferred, _dev: refDev || null
			});
		}
		events.sort(function(a, b) {
			if (a.ts !== b.ts) return b.ts - a.ts;
			if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
			var ka = (a.mac || a.device_id || a.ip || '') + ':' + (a.ingress_tag || '');
			var kb = (b.mac || b.device_id || b.ip || '') + ':' + (b.ingress_tag || '');
			return ka < kb ? -1 : (ka > kb ? 1 : 0);
		});
		var sum = (d.summary && typeof d.summary === 'object') ? d.summary : {};
		var events24 = joins24 + leaves24;
		return {
			ts: nowTs, devByMac: devByMac, devByKey: devByKey, devByIp: devByIp, events: events, events24: events24, joins24: joins24, leaves24: leaves24,
			summary: {
				total: sum.total_devices != null ? Number(sum.total_devices) : rawDevices.length,
				online: sum.online_now != null ? Number(sum.online_now) : onlineCount,
				steady: sum.steady_online != null ? Number(sum.steady_online) : steadyCount
			}
		};
	},

	_syncHeader: function(snap) {
		var ov = this.ov, lang = zi18n.getLang(), en = (lang === 'en'), self = this;
		var badge = byId(ov, 'zora-dt-online-badge');
		if (badge && snap) {
			var badgeSig = snap.summary.online + '|' + snap.summary.steady + '|' + lang;
			if (this._lastBadgeSig !== badgeSig || !badge.childNodes.length) {
				var txt = snap.summary.online + (en ? ' Online' : ' 在线') + (snap.summary.steady > 0 ? (' · ' + snap.summary.steady + (en ? ' Steady' : ' 常驻')) : '');
				badge.className = 'z-status ' + (snap.summary.online > 0 ? 'is-ok' : 'is-muted') + ' tabular';
				badge.style.color = '';
				badge.innerHTML = '<span class="z-status-dot" aria-hidden="true"></span><span>' + esc(txt) + '</span>';
				this._lastBadgeSig = badgeSig;
			}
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
		if (modeEl) modeEl.querySelectorAll('[data-dt-mode]').forEach(function(btn) {
			var k = btn.getAttribute('data-dt-mode');
			btn.textContent = modeLabel(k, en);
			btn.classList.toggle('is-active', k === self.mode);
		});
	},

	_openEventInspector: function(ev) {
		var ov = this.ov;
		if (!ov || typeof ov.openInspector !== 'function' || !ev) return;
		var d = ev._dev || {};
		var ingress = ev.ingress || d.ingress || '';
		var ingressTag = ev.ingress_tag || d.ingress_tag || '';
		var deviceId = ev.device_id || d.device_id || d.deviceId || '';
		var identityMode = ev.identity_mode || d.identity_mode || d.identityMode || (ingress ? 'ip' : '');
		ov.openInspector(ev.ip || d.ip || '', ev.mac || d.mac || '', false, {
			ip: ev.ip || d.ip || '', mac: ev.mac || d.mac || '', host: ev.host || ev.name || d.name || '',
			name: devDisplayName(ev), vendor: ev.vendor || d.vendor || '', device_type: ev.device_type || d.device_type || '',
			icon: ev.icon || d.icon || '', ingress: ingress, ingress_tag: ingressTag,
			device_id: deviceId, identity_mode: identityMode,
			blocked: !!d.blocked, dn_bps: Number(d.dn_bps) || 0, up_bps: Number(d.up_bps) || 0,
			dn: Number(d.bytes_24h) || 0, up: 0, conns: Number(d.conns) || 0
		});
	},

	_closeRangePop: function() {
		var pop = document.getElementById('zora-dt-range-popover');
		if (!pop) return;
		if (window.ZoraShell && typeof window.ZoraShell.dismissDynamicOverlay === 'function') window.ZoraShell.dismissDynamicOverlay(pop);
		else if (pop.parentNode) pop.parentNode.removeChild(pop);
	},

	_toggleRangePop: function(btn) {
		var existing = document.getElementById('zora-dt-range-popover'), self = this;
		if (existing) {
			if (window.ZoraShell && typeof window.ZoraShell.closeOverlays === 'function') window.ZoraShell.closeOverlays();
			else this._closeRangePop();
			return;
		}
		if (!btn || !zui || typeof zui.mountRangeCalendar !== 'function') return;
		if (window.ZoraShell && typeof window.ZoraShell.closeOverlays === 'function') window.ZoraShell.closeOverlays();
		var en = zi18n.isEn();
		var overlays = document.getElementById('zora-overlays-root') || document.body;
		var snap = this._lastSnap || this._computeSnapshot();
		var activeDays = {};
		var events = snap.events || [];
		for (var i = 0; i < events.length; i++) {
			var dk = dateKey(events[i].ts);
			if (dk) activeDays[dk] = true;
		}
		var pop = E('div', {
			'id': 'zora-dt-range-popover',
			'class': 'glass-popover zora-range-popover glass-overlay-panel',
			'role': 'dialog', 'aria-modal': 'true',
			'aria-label': en ? 'Activity Time Range' : '动态时间范围'
		});
		pop.innerHTML =
			'<div class="sheet-grabber" aria-hidden="true"></div>' +
			'<div class="zora-range-pop-head"><div><div class="zora-range-pop-title">' + esc(en ? 'Time Range' : '时间范围选择') +
			'</div><div class="zora-overlay-sub">' + esc(en ? 'Filter retained client join/leave events' : '按日期或时段筛选留存的上下线记录') +
			'</div></div><button type="button" class="btn-ghost is-sm" id="zora-dt-range-close">' + esc(zi18n.t('common.close')) + '</button></div>' +
			'<div id="zora-dt-range-cal-host"></div>';
		var closePop = function() {
			if (window.ZoraShell && typeof window.ZoraShell.closeOverlays === 'function') window.ZoraShell.closeOverlays();
			else {
				self._closeRangePop();
				var sEl = document.getElementById('zora-scrim'); if (sEl) sEl.classList.remove('is-open');
				document.body.classList.remove('zora-overlay-lock');
			}
		};
		var scrim = document.getElementById('zora-scrim');
		if (scrim) scrim.classList.add('is-open');
		document.body.classList.add('zora-overlay-lock');
		overlays.appendChild(pop);

		var nowDt = new Date(), curTf = this.timeFilter || 'all';
		var initStartYmd = zui.fmtYmd(nowDt), initEndYmd = initStartYmd, initStartHr = 0, initEndHr = nowDt.getHours();
		if (curTf === 'custom' && this.customStartKey) {
			var sm = /^(\d{4}-\d{2}-\d{2})(?:\s+(\d{2}))?/.exec(this.customStartKey);
			var em = /^(\d{4}-\d{2}-\d{2})(?:\s+(\d{2}))?/.exec(this.customEndKey || this.customStartKey);
			if (sm) { initStartYmd = sm[1]; initStartHr = sm[2] != null ? Number(sm[2]) : 0; }
			if (em) { initEndYmd = em[1]; initEndHr = em[2] != null ? Number(em[2]) : 23; }
		} else if (curTf === 'yesterday') {
			var yDt = new Date(nowDt.getFullYear(), nowDt.getMonth(), nowDt.getDate() - 1);
			initStartYmd = zui.fmtYmd(yDt); initEndYmd = initStartYmd; initEndHr = 23;
		} else if (curTf === '3d') {
			initStartYmd = zui.fmtYmd(new Date(nowDt.getFullYear(), nowDt.getMonth(), nowDt.getDate() - 2));
		}

		zui.mountRangeCalendar(pop.querySelector('#zora-dt-range-cal-host'), {
			presets: [
				{ k: 'all', zh: '全部时间', en: 'All Time' },
				{ k: 'today', zh: '今天', en: 'Today' },
				{ k: 'yesterday', zh: '昨天', en: 'Yesterday' },
				{ k: '24h', zh: '近 24 小时', en: 'Last 24h' },
				{ k: '3d', zh: '近 3 天', en: 'Last 3d' },
				{ k: 'custom', zh: '自定义', en: 'Custom' }
			],
			activePreset: curTf,
			startDate: initStartYmd,
			endDate: initEndYmd,
			startHour: initStartHr,
			endHour: initEndHr,
			activeDays: activeDays,
			showHours: true,
			applyLabel: zi18n.t('range.apply'),
			onPreset: function(k) {
				closePop();
				if (self.timeFilter !== k) { self.timeFilter = k; self.render(); }
			},
			onApply: function(res) {
				closePop();
				self.timeFilter = 'custom';
				self.customStartKey = res.startKey || res.startDate;
				self.customEndKey = res.endKey || res.endDate;
				self.render();
			}
		});

		if (window.innerWidth > 760) {
			var r = btn.getBoundingClientRect(), pw = pop.offsetWidth || 468, ph = pop.offsetHeight || 390, margin = 12;
			var left = Math.min(Math.max(margin, r.right - pw), Math.max(margin, window.innerWidth - pw - margin));
			var top = (r.bottom + 8 + ph <= window.innerHeight - margin) ? (r.bottom + 8) : Math.max(margin, Math.min(r.top - 8 - ph, window.innerHeight - ph - margin));
			pop.style.left = Math.round(left) + 'px';
			pop.style.top = Math.round(top) + 'px';
			pop.style.right = 'auto';
			pop.style.bottom = 'auto';
		} else {
			pop.style.left = ''; pop.style.top = ''; pop.style.right = ''; pop.style.bottom = '';
		}
		if (window.ZoraShell && typeof window.ZoraShell.bindSheetSwipe === 'function') window.ZoraShell.bindSheetSwipe(pop, closePop);
		void pop.offsetWidth;
		pop.classList.add('is-open');
		pop.querySelector('#zora-dt-range-close').addEventListener('click', closePop);
	},

	_ensureScaffold: function(box) {
		var lang = zi18n.getLang(), en = (lang === 'en'), self = this;
		if (this._shellMounted && this._renderedLang === lang && box.querySelector('#zora-dt-scroll')) return;
		this._renderedLang = lang;
		var ph = en ? 'Filter client…' : '筛选终端…';
		box.innerHTML =
			'<div class="zora-ut-wrap" id="zora-dt-wrap"><div class="zora-ut-bar"><div class="zora-ut-stats tabular" id="zora-dt-stats"></div>' +
			'<div class="zora-ut-search-wrap"><svg class="zora-ut-search-ico" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>' +
			'<input type="search" id="zora-dt-search" class="zora-ut-search" placeholder="' + esc(ph) + '" autocomplete="off" spellcheck="false" aria-label="' + esc(ph) + '">' +
			'</div></div><div class="zora-ut-scroll" id="zora-dt-scroll"></div></div>';
		var searchEl = box.querySelector('#zora-dt-search');
		if (searchEl) {
			searchEl.value = this.searchQuery || '';
			searchEl.addEventListener('input', function() { self.searchQuery = String(searchEl.value || '').trim(); self.render(); });
		}
		if (!box._utBound) {
			box._utBound = true;
			var openRow = function(row) {
				var idx = Number(row.getAttribute('data-ut-ev-idx'));
				if (!isNaN(idx) && self._eventRefs[idx]) self._openEventInspector(self._eventRefs[idx]);
			};
			box.addEventListener('click', function(e) {
				var t = e.target;
				if (!t || !t.closest) return;
				if (t.closest('[data-ut-show-all]')) {
					self.timeFilter = 'all'; self.customStartKey = ''; self.customEndKey = '';
					self._closeRangePop(); self._syncHeader(); self.render(); return;
				}
				if (t.closest('[data-ut-reset]')) {
					self.kindFilter = 'all'; self.timeFilter = 'all'; self.customStartKey = ''; self.customEndKey = ''; self.searchQuery = '';
					var inp = box.querySelector('#zora-dt-search'); if (inp) inp.value = '';
					self._closeRangePop(); self._syncHeader(); self.render(); return;
				}
				var row = t.closest('[data-ut-ev-idx]'); if (row) openRow(row);
			});
			box.addEventListener('keydown', function(e) {
				if (e.key !== 'Enter' && e.key !== ' ') return;
				var row = e.target && e.target.closest && e.target.closest('[data-ut-ev-idx]');
				if (row) { e.preventDefault(); openRow(row); }
			});
		}
		this._shellMounted = true;
	},

	_filterEvents: function(events, nowTs) {
		var kind = this.kindFilter, tf = this.timeFilter, csk = this.customStartKey, cek = this.customEndKey, q = (this.searchQuery || '').toLowerCase();
		if (kind === 'all' && (!tf || tf === 'all') && !q) return events;
		return events.filter(function(ev) {
			if (!matchTimeFilter(ev.ts, tf, nowTs, csk, cek)) return false;
			if (kind !== 'all' && ev.kind !== kind) return false;
			if (!q) return true;
			return (devDisplayName(ev) + ' ' + (ev.name || '') + ' ' + (ev.ip || '') + ' ' + (ev.mac || '') + ' ' + (ev.vendor || '') + ' ' + (ev.ingress_tag || '') + ' ' + (ev.ingress || '')).toLowerCase().indexOf(q) !== -1;
		});
	},

	_renderExactSections: function(events, snap) {
		var en = zi18n.isEn(), html = [];
		var secs = groupByDay(events, function(e) { return e.ts; }, function() { return 1; }, snap.ts, en);
		for (var s = 0; s < secs.length; s++) {
			html.push(dayHeaderHtml(secs[s].label, secs[s].count), '<div class="zora-ut-group">');
			for (var r = 0; r < secs[s].items.length; r++) {
				var item = secs[s].items[r], evIdx = this._eventRefs.length;
				this._eventRefs.push(item);
				var isOff = item.kind === 'offline', stCls = isOff ? 'is-offline' : 'is-online';
				var relTxt = item.inferred ? (en ? '~Hourly' : '约整点') : fmtRelAge(item.ts, snap.ts, en);
				html.push(
					'<div class="zora-ut-row ' + stCls + (item.inferred ? ' is-inferred' : '') + '" role="button" tabindex="0" data-ut-ev-idx="' + evIdx + '" title="' + esc(formatEventTitle(item)) + '">' +
					'<div class="zora-ut-time"><span class="zora-ut-clock mono tabular">' + esc(fmtClockHMS(item.ts)) + '</span><span class="zora-ut-rel">' + esc(relTxt) + '</span></div>' +
					spineHtml(stCls) + '<div class="zora-ut-main">' + zicons.deviceBadgeHTML(item, 18, 'is-micro') +
					'<div class="zora-ut-ident"><span class="zora-ut-name">' + esc(devDisplayName(item)) + '</span>' + connBadgeHtml(item, this.ov) +
					(item.ip ? ('<span class="zora-ut-ip mono tabular">' + esc(item.ip) + '</span>') : '') + '</div>' +
					'<div class="zora-ut-meta">' + statusPillHtml(isOff, en) + '<span class="zora-ut-dur tabular">' + esc(fmtEvDur(item, en)) + '</span></div></div></div>'
				);
			}
			html.push('</div>');
		}
		return html.join('');
	},

	_renderBucketSections: function(events, snap, bucketSec) {
		var en = zi18n.isEn(), buckets = [], bMap = {}, html = [];
		for (var i = 0; i < events.length; i++) {
			var ev = events[i], bTs = Math.floor(ev.ts / bucketSec) * bucketSec, b = bMap[bTs];
			if (!b) { b = { ts: bTs, joins: 0, leaves: 0, events: [] }; bMap[bTs] = b; buckets.push(b); }
			b.events.push(ev);
			if (ev.kind === 'offline') b.leaves++; else b.joins++;
		}
		buckets.sort(function(a, b) { return b.ts - a.ts; });
		var secs = groupByDay(buckets, function(b) { return b.ts; }, function(b) { return b.events.length; }, snap.ts, en);
		for (var s = 0; s < secs.length; s++) {
			html.push(dayHeaderHtml(secs[s].label, secs[s].count), '<div class="zora-ut-group">');
			for (var k = 0; k < secs[s].items.length; k++) {
				var bkt = secs[s].items[k], dotCls = (bkt.joins && bkt.leaves) ? 'is-mixed' : (bkt.joins ? 'is-online' : 'is-offline'), deltas = [];
				if (bkt.joins) deltas.push('<span class="zora-ut-bdelta is-online tabular">+' + bkt.joins + (en ? ' Joined' : ' 上线') + '</span>');
				if (bkt.leaves) deltas.push('<span class="zora-ut-bdelta is-offline tabular">-' + bkt.leaves + (en ? ' Left' : ' 离线') + '</span>');
				var mini = [];
				for (var m = 0; m < bkt.events.length; m++) {
					var evItem = bkt.events[m], evIdx = this._eventRefs.length, isOff = evItem.kind === 'offline', stCls = isOff ? 'is-offline' : 'is-online';
					this._eventRefs.push(evItem);
					mini.push(
						'<div class="zora-ut-mini-row ' + stCls + '" role="button" tabindex="0" data-ut-ev-idx="' + evIdx + '" title="' + esc(formatEventTitle(evItem)) + '">' +
						'<span class="zora-ut-mini-dot ' + stCls + '" aria-hidden="true"></span>' + zicons.deviceBadgeHTML(evItem, 16, 'is-micro') +
						'<span class="zora-ut-name">' + esc(devDisplayName(evItem)) + '</span>' + connBadgeHtml(evItem, this.ov) +
						(evItem.ip ? ('<span class="zora-ut-ip mono tabular">' + esc(evItem.ip) + '</span>') : '') +
						'<span class="zora-ut-mini-right"><span class="zora-ut-mini-ts mono tabular">' + esc(fmtClockHMS(evItem.ts)) + '</span>' +
						statusPillHtml(isOff, en) + '<span class="zora-ut-dur tabular">' + esc(fmtEvDur(evItem, en)) + '</span></span></div>'
					);
				}
				html.push(
					'<div class="zora-ut-bucket"><div class="zora-ut-time"><span class="zora-ut-clock mono tabular">' + esc(fmtClockHM(bkt.ts)) +
					'</span><span class="zora-ut-rel">' + esc(fmtRelAge(bkt.ts, snap.ts, en)) + '</span></div>' + spineHtml(dotCls) +
					'<div class="zora-ut-bucket-body"><div class="zora-ut-bucket-head">' + deltas.join('<span class="zora-ut-stat-sep">·</span>') +
					'</div><div class="zora-ut-mini-list">' + mini.join('') + '</div></div></div>'
				);
			}
			html.push('</div>');
		}
		return html.join('');
	},

	render: function() {
		var box = byId(this.ov, 'zora-device-timeline-body');
		if (!box) return;
		var lang = zi18n.getLang(), en = (lang === 'en');
		if (!this.data) {
			this._shellMounted = false; this._renderedLang = null; this._lastRenderSig = '';
			if (box._dtLoadingLang === lang && box.childNodes.length > 0) return;
			this._syncHeader(null);
			patchHtmlAnchored(box, '<div class="clients-empty">' + esc(zi18n.t('common.loading')) + '</div>');
			box._dtLoadingLang = lang;
			return;
		}
		box._dtLoadingLang = '';
		this._ensureScaffold(box);
		var wrapEl = box.querySelector('#zora-dt-wrap'), statsEl = box.querySelector('#zora-dt-stats'), scrollEl = box.querySelector('#zora-dt-scroll');
		if (!wrapEl || !statsEl || !scrollEl) return;

		var snap = this._computeSnapshot(), cfg = this._getCfg(), w = Number(cfg && cfg.w) || 6, h = Number(cfg && cfg.h) || 2;
		this._lastSnap = snap;
		var ev0 = snap.events[0] || null, iconParts = [];
		for (var ii = 0, lim = Math.min(snap.events.length, 80); ii < lim; ii++) {
			var ie = snap.events[ii];
			iconParts.push((ie.mac || ie.device_id || ie.ip || '') + ':' + (ie.ingress_tag || '') + ':' + (ie.band || '') + ':' + (ie.name || '') + ':' + (ie.ip || '') + ':' + (ie.icon || '') + ':' + (ie.device_type || ''));
		}
		var metaVer = (this.ov && this.ov._clientMetaVer) ? this.ov._clientMetaVer : 0;
		var sig = [this.mode, this.kindFilter, this.timeFilter, this.customStartKey, this.customEndKey, this.searchQuery, lang, w, h, metaVer, snap.summary.online, snap.summary.steady, snap.events24, snap.joins24, snap.leaves24,
			snap.events.length, ev0 ? ev0.ts : 0, ev0 ? ev0.kind : '', Math.floor((snap.ts || 0) / 60), iconParts.join(',')].join('|');
		if (sig === this._lastRenderSig && scrollEl.childNodes.length > 0) return;

		var renderKey = this.mode + '|' + this.kindFilter + '|' + this.timeFilter + '|' + this.customStartKey + '|' + this.customEndKey + '|' + this.searchQuery;
		var prevScrollTop = (this._renderedKey === renderKey) ? scrollEl.scrollTop : 0;
		this._syncHeader(snap);
		var rangeLbl = byId(this.ov, 'zora-dt-range-lbl'), rangeBtn = byId(this.ov, 'zora-dt-range-btn');
		if (rangeLbl) rangeLbl.textContent = timeFilterLabel(this.timeFilter, en, this.customStartKey, this.customEndKey);
		if (rangeBtn) {
			rangeBtn.classList.toggle('is-active', this.timeFilter === 'custom');
			rangeBtn.title = en ? 'Filter by time range' : '按时间范围筛选';
		}

		wrapEl.className = 'zora-ut-wrap is-h' + h + (w <= 4 ? ' is-w4' : (w >= 12 ? ' is-w12' : ''));
		wrapEl.setAttribute('data-h', String(h)); wrapEl.setAttribute('data-w', String(w));

		var tfActive = (this.timeFilter && this.timeFilter !== 'all');
		var timeEvents = tfActive ? snap.events.filter(function(ev) { return matchTimeFilter(ev.ts, this.timeFilter, snap.ts, this.customStartKey, this.customEndKey); }, this) : snap.events;
		var filtered = this._filterEvents(snap.events, snap.ts), isFiltered = (this.kindFilter !== 'all' || tfActive || !!this.searchQuery);
		var statTotal = tfActive ? timeEvents.length : snap.events24;
		var statJoins = snap.joins24, statLeaves = snap.leaves24;
		if (tfActive) {
			statJoins = 0; statLeaves = 0;
			for (var ti = 0; ti < timeEvents.length; ti++) { if (timeEvents[ti].kind === 'offline') statLeaves++; else statJoins++; }
		}
		var statPrefix = tfActive ? timeFilterLabel(this.timeFilter, en, this.customStartKey, this.customEndKey) : '24h';
		patchHtmlAnchored(statsEl,
			'<span>' + (en ? (esc(statPrefix) + ' <strong>' + statTotal + '</strong> events') : (esc(statPrefix) + ' 变更 <strong>' + statTotal + '</strong> 次')) + '</span>' +
			(!tfActive && snap.events.length > snap.events24 ? ('<span class="zora-ut-stat-sep">·</span><span>' + (en ? (snap.events.length + ' retained') : ('留存 ' + snap.events.length + ' 条')) + '</span>') : '') +
			'<span class="zora-ut-stat-sep">·</span><span class="zora-ut-stat-up">' + zicons.ARROW_UP + ' ' + statJoins + (en ? ' Joined' : ' 上线') + '</span>' +
			'<span class="zora-ut-stat-dn">' + zicons.ARROW_DN + ' ' + statLeaves + (en ? ' Left' : ' 离线') + '</span>' +
			(snap.summary.steady > 0 ? ('<span class="zora-ut-stat-sep zora-ut-steady-sep">·</span><span class="zora-ut-steady">' +
				(en ? ('<strong>' + snap.summary.steady + '</strong> Steady (quiet)') : ('常驻 <strong>' + snap.summary.steady + '</strong> 台（已静默）')) + '</span>') : '') +
			(isFiltered && (this.kindFilter !== 'all' || !!this.searchQuery) ? ('<span class="zora-ut-stat-sep">·</span><span class="zora-ut-match">' + (en ? (filtered.length + ' matched') : ('匹配 ' + filtered.length + ' 条')) + '</span>') : '')
		);

		this._eventRefs = [];
		var scrollHtml = '';
		if (snap.events.length === 0) {
			scrollHtml = '<div class="zora-ut-empty"><span class="zora-ut-empty-ico" aria-hidden="true">' +
				'<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="m9 12 2 2 4-4"/></svg></span>' +
				'<div class="zora-ut-empty-title">' + (en ? 'No Transitions in Past 24h' : '过去 24 小时无上下线变更') + '</div>' +
				'<div class="zora-ut-empty-sub">' + (en ? (snap.summary.online + ' clients currently online with no state changes') : ('当前 ' + snap.summary.online + ' 台设备保持在线')) + '</div></div>';
		} else if (filtered.length === 0) {
			if (this.timeFilter === 'today' && this.kindFilter === 'all' && !this.searchQuery && snap.events.length > 0) {
				scrollHtml = dom.emptyState(
					en ? 'No Transitions Today Yet' : '今天暂无上下线变更',
					en ? (snap.summary.online + ' clients online · ' + snap.events.length + ' retained earlier events') : ('当前 ' + snap.summary.online + ' 台在线 · 留存 ' + snap.events.length + ' 条历史记录'),
					'<button type="button" class="btn-ghost is-xs" data-ut-show-all="1">' + (en ? ('View All (' + snap.events.length + ')') : ('查看全部留存 (' + snap.events.length + ')')) + '</button>',
					'zora-ut-empty is-filter'
				);
			} else {
				scrollHtml = dom.emptyState(en ? 'No Matching Events' : '无匹配记录',
					en ? 'No client state changes match the active filter' : '当前筛选条件下未命中任何记录',
					'<button type="button" class="btn-ghost is-xs" data-ut-reset="1">' + (en ? 'Reset Filter' : '重置筛选') + '</button>', 'zora-ut-empty is-filter');
			}
		} else if (this.mode === 'exact') {
			scrollHtml = this._renderExactSections(filtered, snap);
		} else {
			scrollHtml = this._renderBucketSections(filtered, snap, BUCKET_SECS[this.mode] || 300);
		}
		patchHtmlAnchored(scrollEl, scrollHtml);
		this._lastRenderSig = sig; this._renderedKey = renderKey;
		scrollEl.scrollTop = prevScrollTop;
	}
});
