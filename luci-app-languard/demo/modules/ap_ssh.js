'use strict';
'require baseclass';
'require zora.rpc as zrpc';
'require zora.i18n as zi18n';
'require zora.icons as zicons';
'require zora.ui_controls as zui';

var esc = zrpc.esc, safeCall = zrpc.safeCall, toast = zrpc.toast;
var MODULE_ID = 'zora.ap.ssh';
var WIDGET_ID = 'aps';
var WIFI_GLYPH_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.55a11 11 0 0 1 14.08 0"/><path d="M1.42 9a16 16 0 0 1 21.16 0"/><path d="M8.53 16.11a6 6 0 0 1 6.95 0"/><circle cx="12" cy="20" r="1"/></svg>';

function L(zh, en) { return zi18n.isEn() ? en : zh; }
function asArray(v) { return Array.isArray(v) ? v : []; }
function emptyBox(msg) { return '<div class="zora-empty">' + msg + '</div>'; }
function gEl(id) { return document.getElementById(id); }
function finishSpin(btn, startTs) {
	if (!btn) return;
	var wait = Math.max(0, 420 - (Date.now() - (startTs || 0)));
	setTimeout(function() { btn.classList.remove('is-spinning'); btn.disabled = false; }, wait);
}
function hasRealMlo(v) {
	var s = String(v == null ? '' : v).trim().toLowerCase();
	return !!s && s !== 'none' && s !== 'no' && s !== 'disabled' && s !== 'false' && s !== '0' && s !== '-';
}
function hasRealMld(v) {
	var s = String(v || '').trim().toLowerCase();
	return !!s && s !== '00:00:00:00:00:00' && s !== 'none';
}
function bandCls(b) {
	var s = String(b || '').toLowerCase();
	if (s.indexOf('6') >= 0) return 'is-6g';
	if (s.indexOf('5') >= 0) return 'is-5g';
	if (s.indexOf('2.4') >= 0 || s.indexOf('2g') >= 0) return 'is-2g';
	return '';
}
function bandRank(b) {
	var s = String(b || '').toLowerCase();
	if (s.indexOf('6') >= 0) return 0;
	if (s.indexOf('5') >= 0) return 1;
	if (s.indexOf('2.4') >= 0 || s.indexOf('2g') >= 0) return 2;
	return 3;
}
function fmtUp(sec) {
	var n = Number(sec); if (!isFinite(n) || n <= 0) return '—';
	var days = Math.floor(n / 86400), hrs = Math.floor((n % 86400) / 3600), mins = Math.floor((n % 3600) / 60);
	return days > 0 ? (days + 'd ' + hrs + 'h') : (hrs > 0 ? (hrs + 'h ' + mins + 'm') : (Math.max(1, mins) + 'm'));
}
function normMemMb(v) {
	var n = Number(v);
	if (!isFinite(n) || n <= 0) return null;
	return n > 16384 ? (n / 1024) : n;
}
function fmtMode(m) {
	var s = String(m || '').toLowerCase();
	if (!s || s === 'wme') return '';
	if (s.indexOf('11be') >= 0 || s.indexOf('eht') >= 0) return 'Wi-Fi 7';
	if (s.indexOf('11ax') >= 0 || s.indexOf('he') >= 0) return 'Wi-Fi 6';
	if (s.indexOf('11ac') >= 0 || s.indexOf('vht') >= 0) return 'Wi-Fi 5';
	if (s.indexOf('11n') >= 0 || s.indexOf('ht') >= 0) return 'Wi-Fi 4';
	if (s.indexOf('11g') >= 0) return 'Wi-Fi 3';
	if (s.indexOf('11a') >= 0 || s.indexOf('11b') >= 0) return '802.11';
	return '';
}
function fmtNss(txN, rxN) {
	var t = Number(txN), r = Number(rxN);
	var okT = isFinite(t) && t >= 1 && t <= 8;
	var okR = isFinite(r) && r >= 1 && r <= 8;
	if (okT && okR) return t + '×' + r;
	if (okT) return t + '×' + t;
	if (okR) return r + '×' + r;
	return '';
}
function signalInfo(st) {
	var rssi = Number(st && st.rssi);
	if (st && st.rssi != null && isFinite(rssi)) {
		if (rssi >= -55) return { level: 4, cls: 'is-ok', text: Math.round(rssi) + ' dBm' };
		if (rssi >= -65) return { level: 3, cls: 'is-ok', text: Math.round(rssi) + ' dBm' };
		if (rssi >= -75) return { level: 2, cls: 'is-warn', text: Math.round(rssi) + ' dBm' };
		return { level: 1, cls: 'is-danger', text: Math.round(rssi) + ' dBm' };
	}
	var snr = Number(st && st.snr);
	if (st && st.snr != null && isFinite(snr) && snr > 0) {
		if (snr >= 38) return { level: 4, cls: 'is-ok', text: 'SNR ' + Math.round(snr) + 'dB' };
		if (snr >= 28) return { level: 3, cls: 'is-ok', text: 'SNR ' + Math.round(snr) + 'dB' };
		if (snr >= 18) return { level: 2, cls: 'is-warn', text: 'SNR ' + Math.round(snr) + 'dB' };
		return { level: 1, cls: 'is-danger', text: 'SNR ' + Math.round(snr) + 'dB' };
	}
	return { level: 0, cls: '', text: '—' };
}
function signalBarsHtml(info) {
	var h = '';
	for (var i = 1; i <= 4; i++) h += '<span class="zora-ap-bar' + (i <= info.level ? ' is-on' : '') + '"></span>';
	return '<span class="zora-ap-bars ' + info.cls + '" aria-hidden="true">' + h + '</span>';
}
function filterVisibleRadios(list) {
	var userSsids = list.filter(function(r) {
		var ifn = String(r && r.iface || '').toLowerCase();
		var ssid = String(r && r.ssid || '').trim();
		if (/^(wifi|bh|hostap|mld-)/.test(ifn)) return false;
		return !!ssid && !/^mimesh/i.test(ssid);
	});
	if (userSsids.length) return userSsids;
	var withSsid = list.filter(function(r) {
		var ifn = String(r && r.iface || '').toLowerCase();
		if (/^(wifi|bh|hostap|mld-)/.test(ifn)) return false;
		return !!String(r && r.ssid || '').trim();
	});
	return withSsid.length ? withSsid : list;
}
function lookupClient(ov, macRaw) {
	var mac = String(macRaw || '').trim().toLowerCase();
	if (!mac || !ov) return null;
	var inv = Array.isArray(ov.devInv) ? ov.devInv : [];
	var devs = (ov.trafficClients && Array.isArray(ov.trafficClients.devices)) ? ov.trafficClients.devices : [];
	var matchInv = null, matchDev = null;
	for (var i = 0; i < inv.length; i++) {
		if (String((inv[i] && inv[i].mac) || '').toLowerCase() === mac) { matchInv = inv[i]; break; }
	}
	for (var j = 0; j < devs.length; j++) {
		if (String((devs[j] && devs[j].mac) || '').toLowerCase() === mac) { matchDev = devs[j]; break; }
	}
	if (!matchInv && !matchDev) return null;
	var ip = (matchDev && matchDev.ip) || (matchInv && matchInv.ip) || '';
	var name = (matchInv && (matchInv.alias || matchInv.host)) || (matchDev && (matchDev.alias || matchDev.name || matchDev.host)) || (matchInv && matchInv.vendor) || '';
	return {
		ip: ip,
		mac: (matchInv && matchInv.mac) || (matchDev && matchDev.mac) || macRaw,
		name: name,
		vendor: (matchInv && matchInv.vendor) || (matchDev && matchDev.vendor) || '',
		icon: (matchInv && matchInv.icon != null) ? matchInv.icon : ((matchDev && matchDev.icon) || ''),
		device_type: (matchInv && matchInv.device_type) || (matchDev && matchDev.device_type) || '',
		dn_bps: Number((matchDev && matchDev.dn_bps) || 0),
		up_bps: Number((matchDev && matchDev.up_bps) || 0),
		raw: matchDev || matchInv
	};
}
function bandColorHex(b) {
	var s = String(b || '').toLowerCase();
	if (s.indexOf('6') >= 0) return '#A78BFA';
	if (s.indexOf('5') >= 0) return '#60A5FA';
	if (s.indexOf('2.4') >= 0 || s.indexOf('2g') >= 0) return '#34D399';
	return 'var(--accent)';
}
function trunc(str, n) { var s = String(str || ''); return s.length > n ? (s.slice(0, n - 1) + '…') : s; }
function responseError(res, fallback) {
	var e = (res && typeof res === 'object') ? (res.error || res.message || res.status || res.state || res.detail) : '';
	e = String(e == null ? '' : e).trim();
	return e || fallback;
}
function zConfirm(msg, opts) {
	if (zui && typeof zui.confirm === 'function') return zui.confirm(msg, opts || {});
	return Promise.resolve(typeof window !== 'undefined' && typeof window.confirm === 'function' ? window.confirm(msg) : false);
}

return baseclass.extend({
	id: MODULE_ID,
	widgetId: WIDGET_ID,
	defaultScope: 'remote',
	_hasRealMlo: hasRealMlo,
	_signalInfo: signalInfo,

	publishClientMeta: function(ov, aps, stations) {
		if (!ov || typeof ov.setClientMeta !== 'function') return;
		var list = Array.isArray(stations) ? stations : [];
		if (!list.length) {
			ov.setClientMeta(MODULE_ID, null);
			return;
		}
		var apNames = {};
		(Array.isArray(aps) ? aps : []).forEach(function(a) {
			if (a && a.id) apNames[a.id] = a.name || a.id;
		});
		var meta = {};
		for (var i = 0; i < list.length; i++) {
			var st = list[i];
			var mac = String((st && st.mac) || '').trim().toLowerCase();
			if (!mac) continue;
			var b = String(st.band || '').trim();
			var bLow = b.toLowerCase();
			var bShort = bLow.indexOf('6') >= 0 ? '6G' : (bLow.indexOf('5') >= 0 ? '5G' : ((bLow.indexOf('2.4') >= 0 || bLow.indexOf('2g') >= 0) ? '2.4G' : 'Wi-Fi'));
			var sig = signalInfo(st);
			var txr = st.txrate || (st.txrate_mbps ? (Math.round(st.txrate_mbps) + 'M') : '');
			meta[mac] = {
				link: 'wifi',
				band: b,
				bandShort: bShort,
				apName: apNames[st.ap_id] || String(st.ap_id || ''),
				rssi: (st.rssi != null && isFinite(Number(st.rssi))) ? Number(st.rssi) : null,
				snr: (st.snr != null && isFinite(Number(st.snr))) ? Number(st.snr) : null,
				signalLevel: sig.level,
				txrate: txr,
				mode: String(st.mode || ''),
				mlo: hasRealMlo(st.mlo)
			};
		}
		ov.setClientMeta(MODULE_ID, meta);
	},

	ingest: function(host, arr) {
		var unwrap = function(r) {
			return (r && typeof r === 'object' && r.success !== false && r.data && typeof r.data === 'object') ? r.data : null;
		};
		var list = Array.isArray(arr) ? unwrap(arr[0]) : null;
		var health = Array.isArray(arr) ? unwrap(arr[1]) : null;
		var radios = Array.isArray(arr) ? unwrap(arr[2]) : null;
		var stations = Array.isArray(arr) ? unwrap(arr[3]) : null;
		if (!list && !health && !radios && !stations) {
			host.data.aps = { available: false };
			this.publishClientMeta(host.ov, [], []);
			return;
		}
		var apsArr = (list && Array.isArray(list.aps)) ? list.aps : [];
		var staArr = (stations && Array.isArray(stations.stations)) ? stations.stations : [];
		host.data.aps = {
			available: true,
			fixtureMode: !!(list && list.fixture_mode),
			aps: apsArr,
			health: (health && Array.isArray(health.aps)) ? health.aps : [],
			radios: (radios && Array.isArray(radios.radios)) ? radios.radios : [],
			stations: staArr
		};
		this.publishClientMeta(host.ov, apsArr, staArr);
	},

	refresh: function(host, btn) {
		var self = this, startTs = Date.now();
		if (typeof zrpc.callModuleRead !== 'function') return Promise.resolve(false);
		if (host._apsPromise) return host._apsPromise;
		if (btn) { btn.disabled = true; btn.classList.add('is-spinning'); }
		host._apsPromise = Promise.all([
			safeCall(zrpc.callModuleRead(MODULE_ID, 'ap_list', '{}')),
			safeCall(zrpc.callModuleRead(MODULE_ID, 'ap_health', '{}')),
			safeCall(zrpc.callModuleRead(MODULE_ID, 'ap_radios', '{}')),
			safeCall(zrpc.callModuleRead(MODULE_ID, 'ap_stations', '{}'))
		]).then(function(arr) {
			self.ingest(host, arr);
			self.renderCard(host);
			return true;
		}, function() {
			return false;
		}).finally(function() {
			host._apsPromise = null;
			finishSpin(btn, startTs);
		});
		return host._apsPromise;
	},

	_renderFlowSvg: function(ov, aps, health, radios, stations, en, fixtureMode) {
		var hById = {}; health.forEach(function(h) { if (h && h.ap_id) hById[h.ap_id] = h; });
		var rByAp = {}; radios.forEach(function(r) { if (r && r.ap_id) { if (!rByAp[r.ap_id]) rByAp[r.ap_id] = []; rByAp[r.ap_id].push(r); } });
		var sByAp = {}; stations.forEach(function(s) { if (s && s.ap_id) { if (!sByAp[s.ap_id]) sByAp[s.ap_id] = []; sByAp[s.ap_id].push(s); } });

		var useGrouped = stations.length > 6;
		var bandOrder = ['6GHz', '5GHz', '2.4GHz'];
		var maxNodes = useGrouped ? Math.max(2, bandOrder.length) : Math.max(2, stations.length, aps.length);
		var W = 580, rowH = useGrouped ? 64 : 54, padY = 26;
		var H = Math.max(220, Math.min(360, padY * 2 + maxNodes * rowH + Math.max(0, aps.length - 1) * 18));
		var rx = 14, rw = 108, rh = 58, ry = (H - rh) / 2;
		var ax = 178, aw = 146, ah = 60;
		var sx = 412, sw = 156, sh = useGrouped ? 48 : 42;
		var paths = [], nodes = [], staSlot = 0;
		var activeGroups = useGrouped ? bandOrder.filter(function(b) { return stations.some(function(s) { return String(s.band || '') === b; }); }) : [];
		if (useGrouped && !activeGroups.length) activeGroups = ['Wi-Fi'];
		var totalSta = useGrouped ? Math.max(1, activeGroups.length) : Math.max(1, stations.length);
		var staSpan = Math.max(rh, H - padY * 2);
		var apSlotGap = aps.length > 1 ? ((H - padY * 2 - aps.length * ah) / Math.max(1, aps.length - 1)) : 0;

		var rName = en ? 'Zora Router' : '主路由 Zora';
		var rSub = (aps.length + ' AP · ' + stations.length + (en ? ' Wi-Fi' : ' 无线'));
		nodes.push(
			'<g class="zora-apf-node is-router">' +
				'<rect x="' + rx + '" y="' + ry + '" width="' + rw + '" height="' + rh + '" rx="12"/>' +
				'<circle cx="' + (rx + 14) + '" cy="' + (ry + 21) + '" r="3.5" fill="var(--ok)"/>' +
				'<text x="' + (rx + 24) + '" y="' + (ry + 25) + '" class="zora-apf-title">' + esc(rName) + '</text>' +
				'<text x="' + (rx + 14) + '" y="' + (ry + 43) + '" class="zora-apf-sub mono">' + esc(rSub) + '</text>' +
			'</g>'
		);

		aps.forEach(function(ap, ai) {
			var h = hById[ap.id] || {};
			var online = String(h.status || '').toLowerCase() === 'online';
			var apStas = (sByAp[ap.id] || []).slice().sort(function(a, b) {
				return bandRank(a.band) - bandRank(b.band) || (Number(b.rssi || b.snr) || -999) - (Number(a.rssi || a.snr) || -999);
			});
			var apRads = (rByAp[ap.id] || []).filter(function(r) {
				var ifn = String(r && r.iface || '').toLowerCase();
				return !/^(wifi|bh|hostap|mld-)/.test(ifn) && !!String(r && r.ssid || '').trim();
			});
			var radCount = apRads.length || (rByAp[ap.id] || []).length;
			var ay = aps.length === 1 ? ((H - ah) / 2) : (padY + ai * (ah + apSlotGap));
			var x1 = rx + rw, y1 = ry + rh / 2, x2 = ax, y2 = ay + ah / 2, cx = (x1 + x2) / 2;
			paths.push(
				'<path class="zora-apf-edge is-uplink' + (online ? '' : ' is-off') + '" d="M' + x1 + ',' + y1 + ' C' + cx + ',' + y1 + ' ' + cx + ',' + y2 + ' ' + x2 + ',' + y2 + '"/>' +
				'<text x="' + cx + '" y="' + ((y1 + y2) / 2 - 7) + '" text-anchor="middle" class="zora-apf-edge-lbl mono">' + esc(en ? 'LAN' : '有线') + '</text>'
			);
			var apMeta = [];
			if (h.max_temp_c != null && isFinite(Number(h.max_temp_c))) apMeta.push(Number(h.max_temp_c).toFixed(0) + '°C');
			apMeta.push(radCount + (en ? 'R' : '射频'));
			nodes.push(
				'<g class="zora-apf-node is-ap">' +
					'<rect x="' + ax + '" y="' + ay + '" width="' + aw + '" height="' + ah + '" rx="12"/>' +
					'<circle cx="' + (ax + 14) + '" cy="' + (ay + 22) + '" r="3.5" fill="' + (online ? 'var(--ok)' : 'var(--warn)') + '"/>' +
					'<text x="' + (ax + 24) + '" y="' + (ay + 26) + '" class="zora-apf-title">' + esc(trunc(ap.name || ap.id, 14)) + '</text>' +
					'<text x="' + (ax + 14) + '" y="' + (ay + 45) + '" class="zora-apf-sub mono">' + esc(apMeta.join(' · ') + ' · ' + apStas.length + (en ? ' sta' : ' 终端')) + '</text>' +
				'</g>'
			);

			if (useGrouped) {
				activeGroups.forEach(function(bandName) {
					var grpStas = apStas.filter(function(s) { return bandName === 'Wi-Fi' || String(s.band || '') === bandName; });
					if (!grpStas.length) return;
					var idx = staSlot++, cy = padY + (staSpan / totalSta) * (idx + 0.5), sy = cy - sh / 2;
					var sx1 = ax + aw, sy1 = ay + ah / 2, sx2 = sx, sy2 = cy, scx = (sx1 + sx2) / 2;
					var col = bandColorHex(bandName);
					var radMatch = apRads.find(function(r) { return String(r.band || '') === bandName && !/^mimesh/i.test(String(r.ssid || '')); }) || {};
					var maxMbps = grpStas.reduce(function(m, s) { return Math.max(m, Number(s.txrate_mbps || s.rxrate_mbps || 0)); }, 0);
					var swLine = Math.max(1.8, Math.min(4.2, 1.4 + Math.log10(grpStas.length + 1) * 1.4));
					var lblY = sy2 < sy1 ? (sy2 - 10) : (sy2 > sy1 ? (sy2 + 17) : (sy2 - 10));
					var grpSub = [radMatch.channel != null ? ('CH' + radMatch.channel) : '', radMatch.width_mhz ? (radMatch.width_mhz + 'M') : '', maxMbps > 0 ? ('≤' + Math.round(maxMbps) + 'M') : ''].filter(Boolean).join(' · ');
					paths.push(
						'<path class="zora-apf-edge is-wifi" d="M' + sx1 + ',' + sy1 + ' C' + scx + ',' + sy1 + ' ' + scx + ',' + sy2 + ' ' + sx2 + ',' + sy2 + '" stroke="' + col + '" stroke-width="' + swLine.toFixed(2) + '"/>' +
						'<circle cx="' + sx2 + '" cy="' + sy2 + '" r="3.2" fill="' + col + '"/>' +
						'<text x="' + (sx2 - 10) + '" y="' + lblY.toFixed(1) + '" text-anchor="end" class="zora-apf-edge-lbl mono" fill="' + col + '">' + esc(grpStas.length + (en ? ' dev' : ' 台')) + '</text>'
					);
					nodes.push(
						'<g class="zora-apf-node is-sta">' +
							'<rect x="' + sx + '" y="' + sy + '" width="' + sw + '" height="' + sh + '" rx="10" stroke-opacity="0.55"/>' +
							'<text x="' + (sx + 10) + '" y="' + (sy + 19) + '" class="zora-apf-sta-name" fill="' + col + '">' + esc(trunc(bandName + (radMatch.ssid ? (' · ' + radMatch.ssid) : ''), 20)) + '</text>' +
							'<text x="' + (sx + 10) + '" y="' + (sy + 36) + '" class="zora-apf-sub mono">' + esc(grpSub || (grpStas.length + (en ? ' clients' : ' 终端'))) + '</text>' +
						'</g>'
					);
				});
			} else {
				apStas.forEach(function(st) {
					var idx = staSlot++, cy = padY + (staSpan / totalSta) * (idx + 0.5), sy = cy - sh / 2;
					var sx1 = ax + aw, sy1 = ay + ah / 2, sx2 = sx, sy2 = cy, scx = (sx1 + sx2) / 2;
					var col = bandColorHex(st.band), mloOn = hasRealMlo(st.mlo);
					var mbps = Number(st.txrate_mbps || st.rxrate_mbps || 0);
					var swLine = Math.max(1.4, Math.min(3.4, mbps > 0 ? (1.2 + Math.log10(mbps + 10) * 0.55) : 1.6));
					var edgeLbl = [st.band || '', mloOn ? 'MLO' : ''].filter(Boolean).join(' · ');
					var lblY = sy2 < sy1 ? (sy2 - 10) : (sy2 > sy1 ? (sy2 + 17) : (sy2 - 10));
					paths.push(
						'<path class="zora-apf-edge is-wifi' + (mloOn ? ' is-mlo' : '') + '" d="M' + sx1 + ',' + sy1 + ' C' + scx + ',' + sy1 + ' ' + scx + ',' + sy2 + ' ' + sx2 + ',' + sy2 + '" stroke="' + col + '" stroke-width="' + swLine.toFixed(2) + '"/>' +
						'<circle cx="' + sx2 + '" cy="' + sy2 + '" r="3" fill="' + col + '"/>' +
						(edgeLbl ? ('<text x="' + (sx2 - 10) + '" y="' + lblY.toFixed(1) + '" text-anchor="end" class="zora-apf-edge-lbl mono" fill="' + col + '">' + esc(edgeLbl) + '</text>') : '')
					);
					var cli = lookupClient(ov, st.mac);
					var nameTxt = trunc((cli && cli.name) ? cli.name : (st.mac || '—'), 18);
					var gen = fmtMode(st.mode);
					var rateTxt = st.txrate || (st.txrate_mbps ? (Math.round(st.txrate_mbps) + 'M') : '');
					var sigTxt = (st.rssi != null && isFinite(Number(st.rssi))) ? (Math.round(Number(st.rssi)) + 'dBm') : (st.snr != null ? ('SNR ' + Math.round(Number(st.snr))) : '');
					var subTxt = [gen, sigTxt, rateTxt].filter(Boolean).join(' · ');
					var clickAttrs = (cli && (cli.ip || cli.mac))
						? (' data-ap-open-ip="' + esc(cli.ip || '') + '" data-ap-open-mac="' + esc(cli.mac || st.mac || '') + '" style="cursor:pointer;"')
						: '';
					nodes.push(
						'<g class="zora-apf-node is-sta' + (cli ? ' is-linked' : '') + '"' + clickAttrs + '>' +
							'<rect x="' + sx + '" y="' + sy + '" width="' + sw + '" height="' + sh + '" rx="10" stroke-opacity="0.45"/>' +
							'<text x="' + (sx + 10) + '" y="' + (sy + 18) + '" class="zora-apf-sta-name' + (cli && cli.name ? '' : ' mono') + '">' + esc(nameTxt) + '</text>' +
							'<text x="' + (sx + 10) + '" y="' + (sy + 33) + '" class="zora-apf-sub mono">' + esc(subTxt || '—') + '</text>' +
						'</g>'
					);
				});
			}
		});

		var legend =
			'<div class="zora-apf-legend">' +
				'<span><i style="background:#A78BFA"></i>6GHz</span>' +
				'<span><i style="background:#60A5FA"></i>5GHz</span>' +
				'<span><i style="background:#34D399"></i>2.4GHz</span>' +
				'<span class="zora-apf-legend-dash">' + esc(en ? 'Bold = MLO · width ∝ rate' : '粗线 = MLO · 线宽按速率缩放') + '</span>' +
				(fixtureMode ? ('<button type="button" class="btn-ghost is-xs is-bare zora-ap-demo-link" data-ap-goto-cfg="1">' + esc(en ? 'Demo · Setup →' : '演示 · 去配置 →') + '</button>') : '') +
			'</div>';
		return '<div class="zora-apf-wrap">' +
			'<svg class="zora-apf-svg" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="xMidYMid meet" role="img" aria-label="' + esc(en ? 'AP Wireless Flow Diagram' : 'AP 无线网络流向图') + '">' +
				paths.join('') + nodes.join('') +
			'</svg>' + legend +
		'</div>';
	},

	renderCard: function(host) {
		var self = this, ov = host.ov, box = ov.byId('zora-aps-body'), pill = ov.byId('zora-aps-pill');
		if (!box) return;
		var en = zi18n.isEn(), d = host.data.aps;
		var viewMode = host._apsViewMode || 'list';
		var modeWrap = ov.byId('zora-aps-modes');
		if (modeWrap) {
			modeWrap.querySelectorAll('[data-aps-mode]').forEach(function(b) {
				b.classList.toggle('is-active', b.getAttribute('data-aps-mode') === viewMode);
			});
		}
		if (!d) { box.innerHTML = emptyBox(esc(zi18n.t('common.loading'))); return; }
		if (!d.available) {
			if (pill) { pill.className = 'badge-pill'; pill.textContent = en ? 'Offline' : '未启用'; }
			box.innerHTML = host.renderInactiveCard(WIDGET_ID, en ? 'AP SSH Module Inactive' : 'AP 模块未运行', en ? 'Enable zora.ap.ssh in Settings → Modules' : '请在「设置 → 模块」中启用 zora.ap.ssh');
			host.bindHideButtons(box);
			return;
		}
		var aps = asArray(d.aps), health = asArray(d.health), radios = asArray(d.radios), stations = asArray(d.stations);
		var maxTemp = 0, onlineCnt = 0;
		health.forEach(function(h) {
			if (h && String(h.status || '').toLowerCase() === 'online') onlineCnt++;
			var t = Number(h && h.max_temp_c);
			if (isFinite(t) && t > maxTemp) maxTemp = t;
		});
		if (pill) {
			var pillCls = onlineCnt === 0 ? '' : (maxTemp >= 80 ? 'is-danger' : (maxTemp >= 65 || onlineCnt < aps.length ? 'is-warn' : 'is-ok'));
			pill.className = 'badge-pill mono tabular' + (pillCls ? ' ' + pillCls : '');
			var bits = [];
			if (onlineCnt === 0) bits.push(en ? 'Offline' : '离线');
			else if (aps.length === 1) bits.push(en ? 'Online' : '在线');
			else bits.push(onlineCnt + '/' + aps.length + (en ? ' online' : ' 在线'));
			if (maxTemp >= 65) bits.push(Math.round(maxTemp) + '°C');
			if (d.fixtureMode) bits.push(en ? 'Demo' : '演示');
			pill.textContent = bits.join(' · ');
		}
		if (!aps.length) {
			box.innerHTML = emptyBox(en ? 'No AP configured yet. Click gear to add one.' : '暂未配置 AP，请点击右上角齿轮添加。');
			return;
		}
		if (!box._zoraApsBound) {
			box._zoraApsBound = true;
			box.addEventListener('click', function(ev) {
				var t = ev.target;
				if (!t || !t.closest) return;
				var fb = t.closest('[data-ap-filter]');
				if (fb) { host._apsBandFilter = fb.getAttribute('data-ap-filter') || 'all'; self.renderCard(host); return; }
				var togBtn = t.closest('[data-ap-toggle-stas]');
				if (togBtn) {
					var tid = togBtn.getAttribute('data-ap-toggle-stas') || '';
					if (!host._apsExpanded) host._apsExpanded = {};
					host._apsExpanded[tid] = !host._apsExpanded[tid];
					self.renderCard(host);
					return;
				}
				var wkBtn = t.closest('[data-ap-jump-weak]');
				if (wkBtn) {
					var wid = wkBtn.getAttribute('data-ap-jump-weak') || '';
					if (!host._apsExpanded) host._apsExpanded = {};
					host._apsExpanded[wid] = true;
					host._apsBandFilter = 'weak';
					self.renderCard(host);
					return;
				}
				var cfgBtn = t.closest('[data-ap-goto-cfg]');
				if (cfgBtn) {
					window.__zoraPendingModuleConfig = MODULE_ID;
					host.ov.switchSurface('settings', false, 'modules');
					return;
				}
				var row = t.closest('[data-ap-open-ip], [data-ap-open-mac]');
				if (row && host.ov && typeof host.ov.openInspector === 'function') {
					var rip = row.getAttribute('data-ap-open-ip') || '';
					var rmac = row.getAttribute('data-ap-open-mac') || '';
					if (rip || rmac) host.ov.openInspector(rip, rmac, false);
				}
			});
		}
		if (viewMode === 'flow') {
			box.innerHTML = this._renderFlowSvg(ov, aps, health, radios, stations, en, d.fixtureMode);
			return;
		}
		var activeFilter = String(host._apsBandFilter || 'all');
		var hById = {}; health.forEach(function(h) { if (h && h.ap_id) hById[h.ap_id] = h; });

		var apHtml = aps.map(function(ap) {
			var h = hById[ap.id] || {};
			var online = String(h.status || '').toLowerCase() === 'online';
			var allApRadios = radios.filter(function(r) { return r.ap_id === ap.id; });
			var hasMeshBackhaul = allApRadios.some(function(r) { return String(r.mimesh || r.mesh || '').toLowerCase() === 'enabled' || /^mimesh/i.test(String(r.ssid || '')); });
			var apRadios = filterVisibleRadios(allApRadios).slice().sort(function(a, b) { return bandRank(a.band) - bandRank(b.band); });
			var allStas = stations.filter(function(s) { return s.ap_id === ap.id; }).slice().sort(function(a, b) {
				var dr = bandRank(a.band) - bandRank(b.band);
				if (dr !== 0) return dr;
				return (b.rssi != null ? Number(b.rssi) : (Number(b.snr) || -999)) - (a.rssi != null ? Number(a.rssi) : (Number(a.snr) || -999));
			});
			var mloCnt = allStas.filter(function(s) { return hasRealMlo(s.mlo); }).length;
			var weakCnt = allStas.filter(function(s) { return signalInfo(s).level === 1; }).length;
			var bandCnt = {};
			allStas.forEach(function(s) { var b = String(s.band || '').trim(); if (b) bandCnt[b] = (bandCnt[b] || 0) + 1; });
			var bandsPresent = Object.keys(bandCnt).sort(function(a, b) { return bandRank(a) - bandRank(b); });
			var validFilters = ['all'].concat(bandsPresent);
			if (weakCnt > 0) validFilters.push('weak');
			if (mloCnt > 0) validFilters.push('mlo');
			var effFilter = validFilters.indexOf(activeFilter) >= 0 ? activeFilter : 'all';
			var isExpanded = !!(host._apsExpanded && host._apsExpanded[ap.id]);
			var filteredStas = allStas.filter(function(s) {
				if (effFilter === 'all') return true;
				if (effFilter === 'weak') return signalInfo(s).level === 1;
				if (effFilter === 'mlo') return hasRealMlo(s.mlo);
				return String(s.band || '').trim() === effFilter;
			});

			var memUsed = normMemMb(h.memory_used_mb), memTot = normMemMb(h.memory_total_mb);
			var memPct = (memUsed != null && memTot != null && memTot > 0) ? Math.min(100, Math.round(memUsed * 100 / memTot)) : null;
			var memCls = memPct != null ? (memPct >= 90 ? 'is-danger' : (memPct >= 75 ? 'is-warn' : '')) : '';
			var tempNum = (h.max_temp_c != null && isFinite(Number(h.max_temp_c))) ? Number(h.max_temp_c) : null;
			var tempCls = tempNum != null ? (tempNum >= 80 ? 'is-danger' : (tempNum >= 65 ? 'is-warn' : 'is-ok')) : '';
			var tempTitle = Array.isArray(h.temperatures_c) && h.temperatures_c.length ? h.temperatures_c.map(function(x) { return Number(x).toFixed(1) + '°C'; }).join(' / ') : '';
			var loadFirst = h.loadavg ? String(h.loadavg).split(',')[0].trim() : '';
			var subMeta = [ap.model || '', ap.host || ''].filter(Boolean).join(' · ');

			var kpiHtml =
				'<div class="zora-ap-kpis">' +
					'<div class="zora-ap-kpi">' +
						'<span class="zora-ap-kpi-lbl">' + esc(en ? 'Uptime' : '运行') + '</span>' +
						'<strong class="zora-ap-kpi-val mono tabular">' + esc(fmtUp(h.uptime_sec)) + '</strong>' +
						'<span class="zora-ap-kpi-sub mono tabular"' + (h.loadavg ? (' title="Load ' + esc(h.loadavg) + '"') : '') + '>' + esc(loadFirst ? ((en ? 'Load ' : '负载 ') + loadFirst) : '—') + '</span>' +
					'</div>' +
					'<div class="zora-ap-kpi">' +
						'<span class="zora-ap-kpi-lbl">' + esc(en ? 'Memory' : '内存') + '</span>' +
						'<strong class="zora-ap-kpi-val mono tabular">' + esc(memPct != null ? (memPct + '%') : '—') + '</strong>' +
						'<div class="zora-ap-bar-track"><div class="zora-ap-bar-fill ' + memCls + '" style="width:' + (memPct != null ? memPct : 0) + '%"></div></div>' +
						'<span class="zora-ap-kpi-sub mono tabular">' + esc(memPct != null ? (Math.round(memUsed) + '/' + Math.round(memTot) + 'M') : '—') + '</span>' +
					'</div>' +
					'<div class="zora-ap-kpi">' +
						'<span class="zora-ap-kpi-lbl">' + esc(en ? 'Temp' : '温度') + '</span>' +
						'<strong class="zora-ap-kpi-val mono tabular ' + tempCls + '"' + (tempTitle ? (' title="' + esc(tempTitle) + '"') : '') + '>' + esc(tempNum != null ? (tempNum.toFixed(1) + '°C') : '—') + '</strong>' +
						'<span class="zora-ap-kpi-sub mono tabular">' + esc(Array.isArray(h.temperatures_c) && h.temperatures_c.length > 1 ? (h.temperatures_c.length + (en ? ' sensors' : ' 探头')) : (en ? 'Peak' : '峰值')) + '</span>' +
					'</div>' +
					'<div class="zora-ap-kpi">' +
						'<span class="zora-ap-kpi-lbl">' + esc(en ? 'Clients' : '终端') + '</span>' +
						'<strong class="zora-ap-kpi-val mono tabular">' + esc(String(allStas.length)) + '</strong>' +
						'<span class="zora-ap-kpi-sub mono tabular">' + esc(mloCnt > 0 ? (mloCnt + ' MLO') : (weakCnt > 0 ? (weakCnt + (en ? ' weak' : ' 弱信号')) : (apRadios.length + (en ? ' radios' : ' 射频')))) + '</span>' +
					'</div>' +
				'</div>';

			var radiosHtml = apRadios.length ? ('<div class="zora-ap-radios">' + apRadios.map(function(r) {
				var bc = bandCls(r.band);
				var meshOn = String(r.mimesh || r.mesh || '').toLowerCase() === 'enabled' || /^mimesh/i.test(String(r.ssid || ''));
				var spec = [r.channel != null ? ('CH' + r.channel) : '', r.width_mhz ? (r.width_mhz + 'MHz') : '', r.txpower_dbm != null ? (r.txpower_dbm + 'dBm') : ''].filter(Boolean).join(' · ');
				var rBand = String(r.band || '').trim();
				var rCnt = bandCnt[rBand] || 0;
				var rPct = allStas.length > 0 ? Math.round(rCnt * 100 / allStas.length) : 0;
				return '<div class="zora-ap-radio ' + bc + '">' +
					'<div class="zora-ap-radio-top">' +
						'<span class="zora-ap-band ' + bc + '">' + esc(r.band || r.iface || 'Wi-Fi') + '</span>' +
						'<span class="zora-ap-ssid" title="' + esc(r.ssid || '') + '">' + esc(r.ssid || r.iface || '—') + '</span>' +
						(meshOn ? '<span class="badge-pill is-xs is-ok">Mesh</span>' : '') +
						(hasRealMld(r.mld_addr) ? ('<span class="badge-pill is-xs" title="MLD ' + esc(r.mld_addr) + '">MLD</span>') : '') +
					'</div>' +
					'<div class="zora-ap-radio-bot mono tabular">' +
						'<span>' + esc(spec || '—') + '</span>' +
						'<span class="zora-ap-radio-load">' + esc(rCnt + (en ? ' sta' : ' 台') + (allStas.length > 0 ? (' · ' + rPct + '%') : '')) + '</span>' +
					'</div>' +
					'<div class="zora-ap-bar-track zora-ap-radio-bar" title="' + esc(r.iface || '') + '"><div class="zora-ap-bar-fill ' + bc + '" style="width:' + rPct + '%"></div></div>' +
				'</div>';
			}).join('') + '</div>') : '';

			var filterTabsHtml = '';
			if (isExpanded && (validFilters.length > 2 || (allStas.length > 0 && validFilters.length > 1))) {
				filterTabsHtml = '<div class="seg-control zora-mini-seg zora-ap-filters">' + validFilters.map(function(fk) {
					var label = fk === 'all' ? (en ? 'All' : '全部') : (fk === 'mlo' ? 'MLO' : (fk === 'weak' ? (en ? 'Weak' : '弱信号') : fk));
					return '<button type="button" class="seg-btn' + (effFilter === fk ? ' is-active' : '') + '" data-ap-filter="' + esc(fk) + '">' + esc(label) + '</button>';
				}).join('') + '</div>';
			}

			var staRowsHtml = !isExpanded ? '' : (filteredStas.length ? filteredStas.map(function(s) {
				var cli = lookupClient(ov, s.mac);
				var ri = signalInfo(s);
				var gen = fmtMode(s.mode), mloReal = hasRealMlo(s.mlo), nssTxt = fmtNss(s.tx_nss, s.rx_nss);
				var txR = s.txrate || (s.txrate_mbps ? (Math.round(s.txrate_mbps) + 'M') : '');
				var rxR = s.rxrate || (s.rxrate_mbps ? (Math.round(s.rxrate_mbps) + 'M') : '');
				var rateTxt = (txR && rxR && txR !== rxR) ? ('↓' + txR + ' ↑' + rxR) : (txR || rxR || '—');
				var icoHtml = cli ? zicons.deviceBadgeHTML(cli, 28, 'is-micro') : ('<span class="zora-ap-sta-ico">' + WIFI_GLYPH_SVG + '</span>');
				var titleTxt = (cli && cli.name) ? cli.name : (s.mac || '—');
				var metaParts = [];
				if (cli && cli.ip) metaParts.push(cli.ip);
				if (cli && cli.name && s.mac) metaParts.push(s.mac);
				if (s.chan != null) metaParts.push('CH' + s.chan);
				if (s.rssi != null && s.snr != null && isFinite(Number(s.snr))) metaParts.push('SNR ' + Math.round(Number(s.snr)) + 'dB');
				if (s.assoc_time) metaParts.push(s.assoc_time);
				else if (s.assoc_time_sec) metaParts.push(fmtUp(s.assoc_time_sec));
				var clickable = !!(cli && (cli.ip || cli.mac));
				return '<div class="zora-ap-sta-row' + (clickable ? ' is-interactive' : '') + '"' +
					(clickable ? (' role="button" tabindex="0" data-ap-open-ip="' + esc(cli.ip || '') + '" data-ap-open-mac="' + esc(cli.mac || s.mac || '') + '"') : '') + '>' +
					'<div class="zora-ap-sta-ico-wrap">' + icoHtml + '</div>' +
					'<div class="zora-ap-sta-main">' +
						'<div class="zora-ap-sta-top">' +
							'<span class="zora-ap-sta-name' + (cli && cli.name ? '' : ' mono') + '">' + esc(titleTxt) + '</span>' +
							(s.band ? ('<span class="zora-ap-band is-xs ' + bandCls(s.band) + '">' + esc(s.band) + '</span>') : '') +
							(gen ? ('<span class="badge-pill is-xs">' + esc(gen) + '</span>') : '') +
							(nssTxt ? ('<span class="badge-pill is-xs mono">' + esc(nssTxt) + '</span>') : '') +
							(mloReal ? ('<span class="badge-pill is-xs is-accent mono" title="' + esc(String(s.mlo)) + '">MLO</span>') : '') +
						'</div>' +
						'<div class="zora-ap-sta-sub mono tabular">' + esc(metaParts.join(' · ') || (s.iface || '—')) + '</div>' +
					'</div>' +
					'<div class="zora-ap-sta-right">' +
						'<div class="zora-ap-sig ' + ri.cls + '">' + signalBarsHtml(ri) + '<span class="mono tabular">' + esc(ri.text) + '</span></div>' +
						'<div class="zora-ap-rate mono tabular">' + esc(rateTxt) + '</div>' +
					'</div>' +
				'</div>';
			}).join('') : ('<div class="zora-ap-empty">' + esc(en ? 'No matching connected devices.' : '暂无匹配的连接设备。') + '</div>'));

			var demoHint = d.fixtureMode
				? ('<button type="button" class="btn-ghost is-xs is-bare zora-ap-demo-link" data-ap-goto-cfg="1">' + esc(en ? 'Demo · Setup →' : '演示 · 去配置 →') + '</button>')
				: '';

			return '<div class="zora-ap-card">' +
				'<div class="zora-ap-head">' +
					'<div class="zora-ap-title-wrap" title="' + esc(h.driver ? ('driver: ' + h.driver) : '') + '">' +
						'<span class="zora-status-dot ' + (online ? 'is-ok' : '') + '"></span>' +
						'<strong class="zora-ap-name">' + esc(ap.name || ap.id) + '</strong>' +
						(subMeta ? ('<span class="zora-ap-sub mono">' + esc(subMeta) + '</span>') : '') +
					'</div>' +
					'<div class="zora-ap-head-right">' +
						demoHint +
						(hasMeshBackhaul ? '<span class="badge-pill is-xs">Mesh</span>' : '') +
						'<span class="badge-pill is-xs ' + (online ? 'is-ok' : 'is-warn') + '">' + esc(online ? (en ? 'Online' : '在线') : (h.status || '—')) + '</span>' +
					'</div>' +
				'</div>' +
				kpiHtml + radiosHtml +
				'<div class="zora-ap-stas">' +
					'<div class="zora-ap-stas-head">' +
						'<span class="zora-ap-section-lbl">' + esc(en ? 'Wi-Fi Stations' : '无线终端') + ' <span class="mono tabular zora-muted-note">(' + (isExpanded ? filteredStas.length : allStas.length) + ')</span>' +
							(weakCnt > 0 ? (' <button type="button" class="badge-pill is-xs is-danger zora-ap-weak-pill" data-ap-jump-weak="' + esc(ap.id) + '">' + esc(en ? (weakCnt + ' weak') : ('弱信号 ' + weakCnt)) + '</button>') : '') +
							(mloCnt > 0 ? (' <span class="badge-pill is-xs is-accent mono">MLO ' + mloCnt + '</span>') : '') +
						'</span>' +
						'<div class="zora-ap-stas-actions">' +
							filterTabsHtml +
							(allStas.length > 0 ? ('<button type="button" class="micro-pill zora-ap-stas-toggle" data-ap-toggle-stas="' + esc(ap.id) + '" aria-expanded="' + (isExpanded ? 'true' : 'false') + '">' + esc(isExpanded ? (en ? 'Hide ▴' : '收起明细 ▴') : (en ? ('Details ' + allStas.length + ' ▾') : ('展开明细 ' + allStas.length + ' ▾'))) + '</button>') : '') +
						'</div>' +
					'</div>' +
					(isExpanded ? ('<div class="zora-ap-sta-list">' + staRowsHtml + '</div>') : '') +
				'</div>' +
			'</div>';
		}).join('');

		box.innerHTML = '<div class="zora-ap-stack">' + apHtml + '</div>';
	},

	/* === Native Settings Config Panel (lazy-loaded by settings/modules.js) === */
	closeConfig: function(ctrl, card) {
		if (ctrl && ctrl._activeModuleConfig === MODULE_ID) ctrl._activeModuleConfig = null;
		var el = card || gEl('zora-ext-mod-set-card') || gEl('zora-ap-set-card');
		if (el) { el.hidden = true; el.innerHTML = ''; }
	},

	openConfig: function(ctrl, card) {
		var self = this, el = card || gEl('zora-ap-set-card');
		if (!el) return Promise.resolve();
		if (typeof ctrl._closeAutoDirectConfig === 'function') ctrl._closeAutoDirectConfig();
		ctrl._activeModuleConfig = MODULE_ID;
		el.hidden = false;
		el.innerHTML = '<div class="zora-empty"><div class="spinning">' + esc(L('正在加载 AP SSH 配置…', 'Loading AP SSH config…')) + '</div></div>';
		var reqSeq = (ctrl._apCfgSeq || 0) + 1;
		ctrl._apCfgSeq = reqSeq;
		if (typeof zrpc.callModuleRead !== 'function') {
			el.innerHTML = '<div class="zora-empty">' + esc(L('模块读取 RPC 不可用', 'module_read RPC unavailable')) + '</div>';
			return Promise.resolve();
		}
		return safeCall(zrpc.callModuleRead(MODULE_ID, 'ap_list', '{}')).then(function(res) {
			if (ctrl._destroyed || ctrl.section !== 'modules' || ctrl._apCfgSeq !== reqSeq || ctrl._activeModuleConfig !== MODULE_ID) return;
			ctrl._apConfigData = (res && res.success !== false && res.data && typeof res.data === 'object') ? res.data : { aps: [], fixture_mode: false, error: responseError(res, '') };
			self.paintConfigCard(ctrl, el, ctrl._apConfigData);
			try { el.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch (e) {}
		});
	},

	paintConfigCard: function(ctrl, card, dataInput) {
		var self = this, el = card || gEl('zora-ap-set-card');
		if (!el || (ctrl && (ctrl._destroyed || ctrl.section !== 'modules'))) return;
		var d = dataInput || {};
		var aps = asArray(d.aps), fixture = !!d.fixture_mode;
		var modeBadge = fixture
			? '<span class="badge-pill is-warn">' + esc(L('演示数据', 'Fixture Mode')) + '</span>'
			: '<span class="badge-pill is-ok">' + esc(L('实时 SSH', 'Live SSH')) + '</span>';
		var rowsHtml = aps.length ? aps.map(function(ap) {
			var id = String(ap.id || ''), name = String(ap.name || id), host = String(ap.host || '');
			var port = ap.port != null ? String(ap.port) : '22', user = String(ap.user || 'root'), driver = String(ap.driver || 'auto');
			return '<div class="zora-compact-row">' +
				'<div class="zora-compact-main">' +
					'<strong style="font-size:13px;">' + esc(name) + '</strong>' +
					'<span class="badge-pill mono">' + esc(id) + '</span>' +
					'<span class="badge-pill mono">' + esc(driver) + '</span>' +
					(ap.key_configured ? ('<span class="badge-pill is-ok">' + esc(L('已配私钥', 'Key Set')) + '</span>') : '') +
					(ap.allow_legacy_ssh_rsa ? '<span class="badge-pill mono">ssh-rsa</span>' : '') +
					'<span class="zora-muted-note mono" style="font-size:11.5px;">' + esc(user + '@' + host + ':' + port) + '</span>' +
				'</div>' +
				'<div class="zora-btn-row">' +
					'<button type="button" class="btn-ghost is-sm" data-ap-edit="' + esc(id) + '">' + esc(L('编辑', 'Edit')) + '</button>' +
					'<button type="button" class="btn-ghost is-sm is-danger-txt" data-ap-del="' + esc(id) + '">' + esc(L('移除', 'Remove')) + '</button>' +
				'</div>' +
			'</div>';
		}).join('') : '<div class="zora-muted-note">' + esc(L('尚未配置 AP，请在下方添加。', 'No AP configured yet. Add one below.')) + '</div>';
		el.innerHTML =
			'<div class="card-head">' +
				'<div style="min-width:0;flex:1;">' +
					'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
						'<h2 class="card-title">' + esc(L('无线 AP (SSH)', 'AP SSH')) + '</h2>' +
						modeBadge +
						'<span class="badge-pill mono">' + esc(aps.length + ' AP' + (aps.length === 1 ? '' : 's')) + '</span>' +
					'</div>' +
					'<p class="zora-card-desc">' + esc(L('配置 AP 只读 SSH 采集目标；运行状态请在首页 Bento「无线」卡片查看。', 'Configure read-only SSH targets; view live telemetry in the Overview APs Bento card.')) + '</p>' +
				'</div>' +
				'<div class="zora-btn-row"><button type="button" class="btn-ghost is-sm" id="zora-ap-set-close">' + esc(L('收起', 'Close')) + '</button></div>' +
			'</div>' +
			'<div class="zora-set-stack" style="gap:12px;">' +
				(fixture ? '<div class="zora-muted-note">' + esc(L('当前模块以演示模式启动（--fixture-dir），保存实机 AP 后需切换到 SSH 模式生效。', 'Module is running in fixture mode (--fixture-dir); live SSH polling activates once switched off fixtures.')) + '</div>' : '') +
				'<div class="zora-list-stack" id="zora-ap-list">' + rowsHtml + '</div>' +
				'<div class="zora-form-grid-2">' +
					'<label class="zora-field"><span>' + esc(L('AP ID（小写字母/数字/连字符）', 'AP ID')) + '</span><input type="text" class="zora-input mono" id="zora-ap-id" placeholder="living-room"></label>' +
					'<label class="zora-field"><span>' + esc(L('显示名称', 'Display Name')) + '</span><input type="text" class="zora-input" id="zora-ap-name" placeholder="' + esc(L('客厅 BE6500 Pro', 'Living Room AP')) + '"></label>' +
					'<label class="zora-field"><span>' + esc(L('主机地址（IP / 主机名）', 'Host')) + '</span><input type="text" class="zora-input mono" id="zora-ap-host" placeholder="192.168.1.2"></label>' +
					'<label class="zora-field"><span>' + esc(L('SSH 端口', 'SSH Port')) + '</span><input type="number" class="zora-input mono" id="zora-ap-port" min="1" max="65535" value="22"></label>' +
					'<label class="zora-field"><span>' + esc(L('SSH 用户名', 'SSH User')) + '</span><input type="text" class="zora-input mono" id="zora-ap-user" value="root"></label>' +
					'<label class="zora-field"><span>' + esc(L('解析驱动', 'Driver')) + '</span><select class="zora-select" id="zora-ap-driver"><option value="">' + esc(L('自动检测', 'Auto Detect')) + '</option><option value="qca_wlanconfig">qca_wlanconfig (Qualcomm)</option><option value="iw_nl80211">iw_nl80211 (Standard/MTK)</option></select></label>' +
					'<label class="zora-field"><span>' + esc(L('私钥路径（相对 data/，可选）', 'Key File (relative to data/)')) + '</span><input type="text" class="zora-input mono" id="zora-ap-key" placeholder="id_ed25519"></label>' +
					'<label class="zora-field"><span>' + esc(L('允许旧版 ssh-rsa', 'Allow Legacy ssh-rsa')) + '</span><div style="padding-top:6px;"><button type="button" class="zora-switch" id="zora-ap-legacy-rsa" role="switch" aria-checked="false"></button></div></label>' +
				'</div>' +
				'<div class="zora-btn-row">' +
					'<button type="button" class="btn-tactile is-primary" id="zora-ap-save">' + esc(L('保存 AP', 'Save AP')) + '</button>' +
					'<button type="button" class="btn-ghost" id="zora-ap-refresh">' + esc(L('刷新列表', 'Refresh')) + '</button>' +
				'</div>' +
			'</div>';
		var legacySw = gEl('zora-ap-legacy-rsa');
		if (legacySw) legacySw.addEventListener('click', function() {
			legacySw.setAttribute('aria-checked', String(legacySw.getAttribute('aria-checked') !== 'true'));
		});
		var fillForm = function(ap) {
			var setV = function(id, v) { var f = gEl(id); if (f) f.value = v == null ? '' : String(v); };
			setV('zora-ap-id', ap.id || '');
			setV('zora-ap-name', ap.name || '');
			setV('zora-ap-host', ap.host || '');
			setV('zora-ap-port', ap.port != null ? ap.port : 22);
			setV('zora-ap-user', ap.user || 'root');
			setV('zora-ap-driver', ap.driver || '');
			setV('zora-ap-key', ap.key_file || '');
			var keyEl = gEl('zora-ap-key');
			if (keyEl) keyEl.placeholder = (ap.key_configured && !ap.key_file) ? L('已配私钥（留空保持不变）', 'Key configured (leave blank to keep)') : 'id_ed25519';
			if (legacySw) legacySw.setAttribute('aria-checked', String(!!ap.allow_legacy_ssh_rsa));
		};
		el.querySelectorAll('[data-ap-edit]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var targetId = btn.getAttribute('data-ap-edit');
				for (var i = 0; i < aps.length; i++) if (String(aps[i].id) === targetId) { fillForm(aps[i]); break; }
			});
		});
		el.querySelectorAll('[data-ap-del]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var targetId = btn.getAttribute('data-ap-del');
				if (!targetId || typeof zrpc.callModuleWrite !== 'function') return;
				zConfirm(L('确认移除 AP「' + targetId + '」？', 'Remove AP "' + targetId + '"?'), { title: L('移除 AP', 'Remove AP'), confirmText: L('移除', 'Remove'), danger: true }).then(function(ok) {
					if (!ok || (ctrl && (ctrl._destroyed || ctrl.section !== 'modules'))) return;
					return Promise.resolve(zrpc.callModuleWrite(MODULE_ID, 'ap_remove', JSON.stringify({ id: targetId }))).then(function(res) {
						if (res && res.success === false) throw new Error(res.error || res.message || L('移除失败', 'Remove failed'));
						toast(L('已移除 AP: ' + targetId, 'Removed AP: ' + targetId), 'ok');
						return self.openConfig(ctrl, el);
					}).catch(function(err) { toast(L('移除失败: ', 'Remove failed: ') + ((err && err.message) || ''), 'danger'); });
				});
			});
		});
		var refBtn = gEl('zora-ap-refresh');
		if (refBtn) refBtn.addEventListener('click', function() { self.openConfig(ctrl, el); });
		var saveBtn = gEl('zora-ap-save');
		if (saveBtn) saveBtn.addEventListener('click', function() {
			if (typeof zrpc.callModuleWrite !== 'function') { toast(L('模块写入 RPC 不可用', 'module_write RPC unavailable'), 'warn'); return; }
			var val = function(id) { var f = gEl(id); return f ? String(f.value || '').trim() : ''; };
			var id = val('zora-ap-id'), host = val('zora-ap-host'), user = val('zora-ap-user') || 'root';
			var portNum = Number(val('zora-ap-port') || '22');
			if (!id || !host) { toast(L('请填写 AP ID 和主机地址', 'AP ID and host are required'), 'warn'); return; }
			if (!isFinite(portNum) || portNum < 1 || portNum > 65535) { toast(L('SSH 端口需在 1–65535 之间', 'Port must be 1–65535'), 'warn'); return; }
			var payload = {
				id: id,
				name: val('zora-ap-name'),
				host: host,
				port: Math.round(portNum),
				user: user,
				allow_legacy_ssh_rsa: legacySw ? (legacySw.getAttribute('aria-checked') === 'true') : false
			};
			var drv = val('zora-ap-driver'); if (drv) payload.driver = drv;
			var key = val('zora-ap-key'); if (key) payload.key_file = key;
			saveBtn.disabled = true;
			Promise.resolve(zrpc.callModuleWrite(MODULE_ID, 'ap_upsert', JSON.stringify(payload))).then(function(res) {
				if (res && res.success === false) throw new Error(res.error || res.message || L('保存失败', 'Save failed'));
				toast(L('已保存 AP: ' + id, 'Saved AP: ' + id), 'ok');
				return self.openConfig(ctrl, el);
			}).catch(function(err) {
				toast(L('保存 AP 失败: ', 'Failed to save AP: ') + ((err && err.message) || ''), 'danger');
			}).finally(function() { if (saveBtn) saveBtn.disabled = false; });
		});
	}
});
