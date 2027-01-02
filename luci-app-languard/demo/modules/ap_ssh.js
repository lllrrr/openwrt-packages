'use strict';
'require baseclass';
'require zora.rpc as zrpc';
'require zora.i18n as zi18n';
'require zora.icons as zicons';
'require zora.ui_controls as zui';

var esc = zrpc.esc, safeCall = zrpc.safeCall, toast = zrpc.toast;
var MODULE_ID = 'zora.ap.ssh';
var WIDGET_ID = 'aps';
var SVG_ZOOM_MINUS = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" style="display:block;" aria-hidden="true"><line x1="5" y1="12" x2="19" y2="12"/></svg>';
var SVG_ZOOM_PLUS = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" style="display:block;" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>';
var WIFI_GLYPH_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:block;" aria-hidden="true"><path d="M5 12.55a11 11 0 0 1 14.08 0"/><path d="M1.42 9a16 16 0 0 1 21.16 0"/><path d="M8.53 16.11a6 6 0 0 1 6.95 0"/><circle cx="12" cy="20" r="1"/></svg>';
var SVG_ROAM_STEER = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:block;" aria-hidden="true"><path d="M17 3l4 4-4 4"/><path d="M3 11V9a2 2 0 0 1 2-2h16"/><path d="M7 21l-4-4 4-4"/><path d="M21 13v2a2 2 0 0 1-2 2H3"/></svg>';
var CLOSE_SVG = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="display:block;" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';
var TOGGLE_CHECK_SVG = '<svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" style="display:block;" aria-hidden="true"><polyline points="2.2 6.3 4.8 8.9 9.8 3.2"/></svg>';
var MAX_WHITELIST_MACS = 128;
var ROAMING_PRESETS = {
	aggressive: { min_rssi_5g: -70, min_rssi_24g: -76, min_rssi_6g: -68 },
	balanced: { min_rssi_5g: -75, min_rssi_24g: -80, min_rssi_6g: -72 },
	conservative: { min_rssi_5g: -80, min_rssi_24g: -85, min_rssi_6g: -76 }
};

function L(zh, en) { return zi18n.isEn() ? en : zh; }
function asArray(v) { return Array.isArray(v) ? v : []; }
function emptyBox(msg) { return '<div class="zora-empty">' + msg + '</div>'; }
function connectingBox(msg) { return '<div class="zora-empty"><div class="spinning">' + esc(msg) + '</div></div>'; }
function replaceBoxHtmlAnchored(box, nextHtml, opts) {
	if (!box) return false;
	var skipSame = !opts || opts.skipSame !== false;
	var hasChildren = box.childNodes ? box.childNodes.length > 0 : Boolean(box.innerHTML);
	if (skipSame && box._apLastHtml === nextHtml && hasChildren) return false;

	var hasWin = typeof window !== 'undefined' && typeof window.scrollTo === 'function';
	var prevScrollY = hasWin ? (window.scrollY != null ? window.scrollY : (window.pageYOffset || 0)) : 0;
	var prevH = box.offsetHeight || 0;
	var rect = (typeof box.getBoundingClientRect === 'function') ? box.getBoundingClientRect() : null;
	var isAbove = !!(hasWin && rect && typeof rect.bottom === 'number' && rect.bottom <= 0);
	var prevMinH = box.style ? box.style.minHeight : '';

	if (box.style && prevH > 0) box.style.minHeight = prevH + 'px';
	box.innerHTML = nextHtml;
	box._apLastHtml = nextHtml;
	if (box.style) box.style.minHeight = prevMinH || '';

	if (hasWin) {
		var newH = box.offsetHeight || 0;
		var curY = window.scrollY != null ? window.scrollY : (window.pageYOffset || 0);
		if (isAbove && prevH > 0 && newH !== prevH) {
			// Compensate height delta above the viewport without double-scrolling if Safari already clamped at bottom.
			var targetY = Math.max(0, prevScrollY + (newH - prevH));
			var diff = targetY - curY;
			if (Math.abs(diff) > 1) {
				if (typeof window.scrollBy === 'function') {
					try { window.scrollBy(0, diff); } catch (e) {}
				} else {
					try { window.scrollTo(window.scrollX || 0, targetY); } catch (e) {}
				}
			}
		} else if (prevScrollY > 0 && Math.abs(curY - prevScrollY) > 1) {
			try { window.scrollTo(window.scrollX || 0, prevScrollY); } catch (e) {}
		}
	}
	return true;
}
function setStatusBadge(el, toneCls, text, extraCls) {
	if (!el) return;
	var cls = 'z-status' + (toneCls ? (' ' + toneCls) : '') + (extraCls ? (' ' + extraCls) : '');
	if (el.className !== cls) el.className = cls;
	var lbl = el.querySelector ? el.querySelector('.z-status-lbl') : null;
	if (lbl && el.querySelector('.z-status-dot')) {
		if (lbl.textContent !== text) lbl.textContent = text;
	} else {
		el.innerHTML = '<span class="z-status-dot" aria-hidden="true"></span><span class="z-status-lbl">' + esc(text) + '</span>';
	}
}
function statusPillHtml(toneCls, text, extraCls) {
	var cls = 'z-status' + (toneCls ? (' ' + toneCls) : '') + (extraCls ? (' ' + extraCls) : '');
	return '<span class="' + cls + '"><span class="z-status-dot" aria-hidden="true"></span><span>' + esc(text) + '</span></span>';
}
function renderStaRowHtml(ov, s, en, opts) {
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
	var canSteer = !!(opts && opts.canSteer && s.mac);
	var steerLbl = en ? 'Steer Client' : '引导漫游';
	var rightHtml = canSteer
		? ('<div class="zora-ap-sta-right" style="flex-direction:row;align-items:center;gap:6px;">' +
			'<div style="display:flex;flex-direction:column;align-items:flex-end;gap:2px;">' +
				'<div class="zora-ap-sig ' + ri.cls + '">' + signalBarsHtml(ri) + '<span class="mono tabular">' + esc(ri.text) + '</span></div>' +
				'<div class="zora-ap-rate mono tabular">' + esc(rateTxt) + '</div>' +
			'</div>' +
			'<button type="button" class="btn-ghost is-xs is-bare is-ico" style="width:24px;height:24px;padding:0;flex-shrink:0;" data-ap-steer-mac="' + esc(s.mac || '') + '" data-ap-steer-ap="' + esc(s.ap_id || '') + '" data-ap-steer-iface="' + esc(s.iface || '') + '" title="' + esc(steerLbl) + '" aria-label="' + esc(steerLbl) + '">' + SVG_ROAM_STEER + '</button>' +
		'</div>')
		: ('<div class="zora-ap-sta-right">' +
			'<div class="zora-ap-sig ' + ri.cls + '">' + signalBarsHtml(ri) + '<span class="mono tabular">' + esc(ri.text) + '</span></div>' +
			'<div class="zora-ap-rate mono tabular">' + esc(rateTxt) + '</div>' +
		'</div>');
	return '<div class="zora-ap-sta-row' + (clickable ? ' is-interactive' : '') + '"' +
		(clickable ? (' role="button" tabindex="0" data-ap-open-ip="' + esc(cli.ip || '') + '" data-ap-open-mac="' + esc(cli.mac || s.mac || '') + '"') : '') + '>' +
		'<div class="zora-ap-sta-ico-wrap">' + icoHtml + '</div>' +
		'<div class="zora-ap-sta-main">' +
			'<div class="zora-ap-sta-top">' +
				'<span class="zora-ap-sta-name' + (cli && cli.name ? '' : ' mono') + '">' + esc(titleTxt) + '</span>' +
				(s.band ? ('<span class="zora-ap-band is-xs ' + bandCls(s.band) + '">' + esc(s.band) + '</span>') : '') +
				(gen ? ('<span class="z-tag">' + esc(gen) + '</span>') : '') +
				(nssTxt ? ('<span class="z-tag is-mono">' + esc(nssTxt) + '</span>') : '') +
				(mloReal ? ('<span class="z-tag is-mono" title="' + esc(String(s.mlo)) + '">MLO</span>') : '') +
			'</div>' +
			'<div class="zora-ap-sta-sub mono tabular">' + esc(metaParts.join(' · ') || (s.iface || '—')) + '</div>' +
		'</div>' +
		rightHtml +
	'</div>';
}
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
	if (s.indexOf('6') >= 0) return 'var(--wg-color)';
	if (s.indexOf('5') >= 0) return 'var(--accent)';
	if (s.indexOf('2.4') >= 0 || s.indexOf('2g') >= 0) return 'var(--ok)';
	return 'var(--accent)';
}
function trunc(str, n) { var s = String(str || ''); return s.length > n ? (s.slice(0, n - 1) + '…') : s; }
function responseError(res, fallback) {
	var src = (res && typeof res === 'object' && res.data && typeof res.data === 'object' && res.data.ok === false) ? res.data : res;
	var e = (src && typeof src === 'object') ? (src.error || src.message || src.status || src.state || src.detail) : '';
	e = String(e == null ? '' : e).trim();
	return e || fallback;
}
function zConfirm(msg, opts) {
	if (zui && typeof zui.confirm === 'function') return zui.confirm(msg, opts || {});
	return Promise.resolve(typeof window !== 'undefined' && typeof window.confirm === 'function' ? window.confirm(msg) : false);
}
function unwrapModuleRes(r) {
	if (!r || typeof r !== 'object' || r.success === false) return null;
	var body = (r.data && typeof r.data === 'object' && !Array.isArray(r.data)) ? r.data : r;
	if (!body || typeof body !== 'object' || body.ok === false) return null;
	return body;
}
function normalizeMac(raw) {
	var s = String(raw == null ? '' : raw).trim().toLowerCase().replace(/-/g, ':');
	if (!/^[0-9a-f]{2}(?::[0-9a-f]{2}){5}$/.test(s)) return '';
	if (s === '00:00:00:00:00:00' || s === 'ff:ff:ff:ff:ff:ff') return '';
	if ((parseInt(s.slice(0, 2), 16) & 1) !== 0) return '';
	return s;
}
function parseWhitelistMacs(raw) {
	var parts = Array.isArray(raw) ? raw : String(raw == null ? '' : raw).split(/[\s,;，；]+/);
	var out = [], seen = Object.create(null);
	for (var i = 0; i < parts.length; i++) {
		var m = normalizeMac(parts[i]);
		if (!m || seen[m]) continue;
		seen[m] = true;
		out.push(m);
		if (out.length >= MAX_WHITELIST_MACS) break;
	}
	return out;
}
function parseManualMacInput(raw) {
	var parts = String(raw == null ? '' : raw).split(/[\s,;，；]+/);
	var valid = [], invalid = [], seen = Object.create(null);
	for (var i = 0; i < parts.length; i++) {
		var tok = parts[i].trim();
		if (!tok) continue;
		var norm = normalizeMac(tok);
		if (!norm) { invalid.push(tok); continue; }
		if (seen[norm]) continue;
		seen[norm] = true;
		valid.push(norm);
	}
	return { valid: valid, invalid: invalid };
}
function detectRoamingPreset(r5, r24) {
	var n5 = Math.round(Number(r5)), n24 = Math.round(Number(r24));
	if (n5 === -70 && n24 === -76) return 'aggressive';
	if (n5 === -75 && n24 === -80) return 'balanced';
	if (n5 === -80 && n24 === -85) return 'conservative';
	return 'custom';
}
function normalizeRoamingConfig(raw) {
	var c = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
	var clampInt = function(v, def, min, max) {
		var n = Number(v);
		if (!isFinite(n)) return def;
		return Math.max(min, Math.min(max, Math.round(n)));
	};
	var r5 = clampInt(c.min_rssi_5g, -75, -95, -45);
	var r24 = clampInt(c.min_rssi_24g, -80, -95, -45);
	var r6 = clampInt(c.min_rssi_6g, -72, -95, -45);
	var preset = String(c.preset || '').trim().toLowerCase();
	if (['aggressive', 'balanced', 'conservative', 'custom'].indexOf(preset) < 0) {
		preset = detectRoamingPreset(r5, r24);
	}
	var wlSrc = Array.isArray(c.whitelist_macs) ? c.whitelist_macs : (Array.isArray(c.whitelist) ? c.whitelist : []);
	var perApSrc = (c.per_ap_thresholds && typeof c.per_ap_thresholds === 'object' && !Array.isArray(c.per_ap_thresholds))
		? c.per_ap_thresholds
		: ((c.per_ap_overrides && typeof c.per_ap_overrides === 'object' && !Array.isArray(c.per_ap_overrides)) ? c.per_ap_overrides : {});
	var perAp = {};
	Object.keys(perApSrc).forEach(function(k) {
		var v = perApSrc[k];
		if (!v || typeof v !== 'object') return;
		var ent = {};
		if (v.min_rssi_5g != null && v.min_rssi_5g !== '' && isFinite(Number(v.min_rssi_5g))) ent.min_rssi_5g = clampInt(v.min_rssi_5g, r5, -95, -45);
		if (v.min_rssi_24g != null && v.min_rssi_24g !== '' && isFinite(Number(v.min_rssi_24g))) ent.min_rssi_24g = clampInt(v.min_rssi_24g, r24, -95, -45);
		if (v.min_rssi_6g != null && v.min_rssi_6g !== '' && isFinite(Number(v.min_rssi_6g))) ent.min_rssi_6g = clampInt(v.min_rssi_6g, r6, -95, -45);
		if (Object.keys(ent).length) perAp[k] = ent;
	});
	return {
		active_steering_enabled: !!c.active_steering_enabled,
		auto_steer_enabled: !!c.auto_steer_enabled,
		single_ap_guard: c.single_ap_guard !== false,
		band_steering_5g: !!c.band_steering_5g,
		preset: preset,
		min_rssi_5g: r5,
		min_rssi_24g: r24,
		min_rssi_6g: r6,
		per_ap_thresholds: perAp,
		consecutive_samples: clampInt(c.consecutive_samples, 3, 1, 10),
		cooldown_sec: clampInt(c.cooldown_sec, 180, 30, 3600),
		bounce_window_sec: clampInt(c.bounce_window_sec, 45, 15, 300),
		poll_sec: clampInt(c.poll_sec, 15, 5, 120),
		prefer_11v: c.prefer_11v !== false,
		allow_kick_fallback: c.allow_kick_fallback !== false,
		auto_sync_11k: !!c.auto_sync_11k,
		whitelist_macs: parseWhitelistMacs(wlSrc)
	};
}
function normalizeLanMacDevices(listRes, ctrl) {
	var raw = [];
	if (listRes && Array.isArray(listRes.devices) && listRes.devices.length) raw = listRes.devices;
	else if (Array.isArray(listRes) && listRes.length) raw = listRes;
	else if (ctrl && ctrl.cache && Array.isArray(ctrl.cache.devices) && ctrl.cache.devices.length) raw = ctrl.cache.devices;
	else if (ctrl && ctrl.ov && Array.isArray(ctrl.ov.devInv) && ctrl.ov.devInv.length) raw = ctrl.ov.devInv;
	var byMac = Object.create(null);
	var order = [];
	for (var i = 0; i < raw.length; i++) {
		var d = raw[i];
		if (!d || typeof d !== 'object') continue;
		var mac = normalizeMac(d.mac);
		if (!mac) continue;
		var ip = String(d.ip || '').trim();
		var rawName = String(d.alias || d.name || '').trim();
		var host = String(d.host || '').trim();
		var vendor = String(d.vendor || '').trim();
		var online = d.online !== false;
		var name = rawName || host || vendor || ip || mac;
		var named = !!(rawName || host);
		var item = { mac: mac, ip: ip, name: name, host: host, vendor: vendor, online: online, _named: named };
		var prev = byMac[mac];
		if (!prev) {
			byMac[mac] = item;
			order.push(mac);
		} else {
			var preferOnline = item.online && !prev.online;
			var preferName = (item.online === prev.online) && item._named && !prev._named;
			if (preferOnline || preferName) byMac[mac] = item;
		}
	}
	var out = [];
	for (var j = 0; j < order.length; j++) {
		var rec = byMac[order[j]];
		out.push({ mac: rec.mac, ip: rec.ip, name: rec.name, host: rec.host, vendor: rec.vendor, online: rec.online });
	}
	return out;
}
function fmtClockTs(ts) {
	var n = Number(ts);
	if (!isFinite(n) || n <= 0) return '—';
	var d = new Date(n < 1e12 ? n * 1000 : n);
	var pad = function(v) { return v < 10 ? ('0' + v) : String(v); };
	return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
}
function fmtSteerMethod(method, en, shortTag) {
	var s = String(method || '').trim().toLowerCase();
	if (!s) return '';
	if (s.indexOf('11v') >= 0 || s.indexOf('btm') >= 0) return shortTag ? '11v' : '802.11v BTM';
	if (s.indexOf('disassoc') >= 0 || s.indexOf('deauth') >= 0 || s.indexOf('kick') >= 0) return shortTag ? 'Kick' : (en ? 'Disassoc' : '踢线引导');
	return shortTag ? trunc(method, 10) : String(method);
}
function renderWlChipsHtml(picker) {
	var selected = asArray(picker && picker.selected);
	if (!selected.length) {
		return '<span class="zora-field-hint">' + esc(L('未添加免引导白名单终端（所有无线终端按策略参与检测）', 'No whitelisted clients — all wireless clients follow policy')) + '</span>';
	}
	var devByMac = (picker && picker.devByMac) || {};
	return selected.map(function(mac) {
		var dev = devByMac[mac];
		var devName = (dev && dev.name && dev.name.toLowerCase() !== mac) ? dev.name : '';
		var tipParts = [];
		if (devName) tipParts.push(devName);
		if (dev && dev.ip) tipParts.push(dev.ip);
		tipParts.push(mac);
		if (dev && dev.vendor && dev.vendor !== devName) tipParts.push(dev.vendor);
		return '<span class="z-chip" data-rm-wl-sel-mac="' + esc(mac) + '">' +
			'<span title="' + esc(tipParts.join(' · ')) + '" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;">' +
				(devName ? (esc(devName) + ' · ') : '') +
				'<span class="mono">' + esc(mac) + '</span>' +
			'</span>' +
			'<button type="button" class="zora-chip-x" data-rm-wl-remove-mac="' + esc(mac) + '" aria-label="' + esc(L('移除', 'Remove')) + '">' + CLOSE_SVG + '</button>' +
		'</span>';
	}).join('');
}
function renderWlPoolHtml(picker) {
	var devices = asArray(picker && picker.devices);
	var selected = asArray(picker && picker.selected);
	var selMap = Object.create(null);
	for (var i = 0; i < selected.length; i++) selMap[selected[i]] = true;
	var q = String((picker && picker.filter) || '').trim().toLowerCase();
	var list = [];
	for (var j = 0; j < devices.length; j++) {
		var d = devices[j];
		if (!d || !d.mac) continue;
		if (q) {
			var hay = (String(d.name || '') + ' ' + String(d.host || '') + ' ' + String(d.vendor || '') + ' ' + String(d.ip || '') + ' ' + String(d.mac || '')).toLowerCase();
			if (hay.indexOf(q) === -1) continue;
		}
		list.push(d);
	}
	list.sort(function(a, b) {
		var sa = selMap[a.mac] ? 0 : 1, sb = selMap[b.mac] ? 0 : 1;
		if (sa !== sb) return sa - sb;
		var oa = a.online ? 0 : 1, ob = b.online ? 0 : 1;
		if (oa !== ob) return oa - ob;
		return String(a.name || a.mac).localeCompare(String(b.name || b.mac));
	});
	if (!list.length) {
		return '<div class="z-empty is-inline" style="width:100%;">' + esc(L('未匹配到局域网设备，可直接输入 MAC 回车添加', 'No matching LAN devices — enter a MAC above to add')) + '</div>';
	}
	return list.map(function(dev) {
		var on = !!selMap[dev.mac];
		var hasName = !!(dev.name && dev.name.toLowerCase() !== dev.mac);
		var tipParts = [];
		if (hasName) tipParts.push(dev.name);
		if (dev.ip) tipParts.push(dev.ip);
		tipParts.push(dev.mac);
		if (dev.vendor && dev.vendor !== dev.name) tipParts.push(dev.vendor);
		var dotCls = dev.online ? 'z-status-dot is-ok' : 'z-status-dot is-muted';
		var dotStyle = dev.online ? ' style="background:var(--ok);"' : '';
		var dotAndLabel = hasName
			? ('<span class="' + dotCls + '"' + dotStyle + ' aria-hidden="true"></span><span style="max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + esc(dev.name) + '</span>' +
				'<span class="mono" style="opacity:0.78;flex-shrink:0;">' + esc(dev.mac) + '</span>')
			: ('<span class="' + dotCls + '"' + dotStyle + ' aria-hidden="true"></span><span class="mono">' + esc(dev.mac) + '</span>');
		return '<button type="button" class="micro-pill zora-toggle-chip' + (on ? ' is-on' : '') + '" data-rm-wl-toggle-mac="' + esc(dev.mac) + '" aria-pressed="' + (on ? 'true' : 'false') + '" title="' + esc(tipParts.join(' · ')) + '">' +
			'<span class="zora-toggle-box" aria-hidden="true">' + TOGGLE_CHECK_SVG + '</span>' +
			dotAndLabel +
		'</button>';
	}).join('');
}
function renderReadinessRowsHtml(readiness) {
	var rd = (readiness && typeof readiness === 'object') ? readiness : {};
	var perAp = asArray(rd.per_ap);
	var crossWarn = asArray(rd.cross_ap_warnings).filter(Boolean);
	var out = [];
	if (crossWarn.length) {
		out.push(
			'<div style="display:flex;align-items:flex-start;gap:6px;padding:7px 10px;border-radius:10px;background:var(--surface-recessed);border:1px solid var(--hairline);font-size:var(--fs-xs);color:var(--ink-secondary);">' +
				statusPillHtml('is-warn', L('跨 AP 提示', 'Cross-AP'), 'is-xs') +
				'<span style="min-width:0;line-height:1.45;">' + esc(crossWarn.join(' · ')) + '</span>' +
			'</div>'
		);
	}
	if (!perAp.length) {
		out.push('<div class="z-empty is-inline">' + esc(L('暂无 11k / 11v / 11r 体检结果，点击「重新体检 11k/v/r」检测', 'No 11k / 11v / 11r probe data yet — click Probe 11k/v/r')) + '</div>');
		return out.join('');
	}
	perAp.forEach(function(item) {
		if (!item || typeof item !== 'object') return;
		var name = item.ap_name || item.ap_id || '—';
		var warns = asArray(item.warnings).filter(Boolean);
		var metaTags = [];
		if (item.mobility_domain) metaTags.push('<span class="z-tag is-mono">MD ' + esc(item.mobility_domain) + '</span>');
		if (item.rrm_sta_count != null) metaTags.push('<span class="z-tag is-mono tabular">RRM ' + esc(String(item.rrm_sta_count)) + '</span>');
		if (item.btm_sta_count != null) metaTags.push('<span class="z-tag is-mono tabular">BTM ' + esc(String(item.btm_sta_count)) + '</span>');
		if (item.hostapd_cli) metaTags.push('<span class="z-tag is-mono">hostapd_cli</span>');
		if (item.wifitool) metaTags.push('<span class="z-tag is-mono">wifitool</span>');
		out.push(
			'<div class="zora-compact-row" style="align-items:flex-start;">' +
				'<div class="zora-compact-main" style="display:flex;flex-direction:column;gap:4px;min-width:0;">' +
					'<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' +
						'<strong style="font-size:var(--fs-base);">' + esc(name) + '</strong>' +
						statusPillHtml(item.k11 ? 'is-ok' : 'is-muted', '11k', 'is-xs') +
						statusPillHtml(item.v11 ? 'is-ok' : 'is-muted', '11v', 'is-xs') +
						statusPillHtml(item.r11 ? 'is-ok' : 'is-muted', '11r', 'is-xs') +
						metaTags.join('') +
					'</div>' +
					(warns.length ? ('<span class="zora-muted-note" style="font-size:var(--fs-xs);">' + esc(warns.join(' · ')) + '</span>') : '') +
				'</div>' +
			'</div>'
		);
	});
	return out.join('');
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
		var roaming = Array.isArray(arr) ? unwrapModuleRes(arr[4]) : null;
		if (!list && !health && !radios && !stations) {
			host.data.aps = { available: false, roaming: null };
			host._apsData = host.data.aps;
			this.publishClientMeta(host.ov, [], []);
			return;
		}
		var apsArr = (list && Array.isArray(list.aps)) ? list.aps : [];
		var healthArr = (health && Array.isArray(health.aps)) ? health.aps : [];
		var staArr = (stations && Array.isArray(stations.stations)) ? stations.stations : [];
		var prev = host.data && host.data.aps;
		var isConnecting = apsArr.length > 0 && healthArr.length === 0;
		if (isConnecting && prev && prev.available && !prev.connecting && Array.isArray(prev.health) && prev.health.length > 0) {
			// Preserve already-rendered AP cards on transient background refresh misses.
			return;
		}
		host.data.aps = {
			available: true,
			connecting: isConnecting,
			fixtureMode: !!(list && list.fixture_mode),
			aps: apsArr,
			health: healthArr,
			radios: (radios && Array.isArray(radios.radios)) ? radios.radios : [],
			stations: staArr,
			roaming: roaming
		};
		host._apsData = host.data.aps;
		this.publishClientMeta(host.ov, apsArr, staArr);
	},

	refresh: function(host, btn) {
		var self = this, startTs = Date.now();
		if (typeof zrpc.callModuleRead !== 'function') return Promise.resolve(false);
		if (host._apsPromise) return host._apsPromise;
		if (btn) { btn.disabled = true; btn.classList.add('is-spinning'); }
		if (!host.data.aps) self.renderCard(host);
		host._apsPromise = Promise.all([
			safeCall(zrpc.callModuleRead(MODULE_ID, 'ap_list', '{}')),
			safeCall(zrpc.callModuleRead(MODULE_ID, 'ap_health', '{}')),
			safeCall(zrpc.callModuleRead(MODULE_ID, 'ap_radios', '{}')),
			safeCall(zrpc.callModuleRead(MODULE_ID, 'ap_stations', '{}')),
			safeCall(zrpc.callModuleRead(MODULE_ID, 'roaming_status', '{}'))
		]).then(function(arr) {
			self.ingest(host, arr);
			if (host.data.aps && host.data.aps.connecting && !host._apsWarmupRetried) {
				host._apsWarmupRetried = true;
				setTimeout(function() { if (!host._apsPromise) self.refresh(host, null); }, 1800);
			}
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

	_renderFlowSvg: function(host, ov, aps, health, radios, stations, en, fixtureMode) {
		var hById = {}; health.forEach(function(h) { if (h && h.ap_id) hById[h.ap_id] = h; });
		var rByAp = {}; radios.forEach(function(r) { if (r && r.ap_id) { if (!rByAp[r.ap_id]) rByAp[r.ap_id] = []; rByAp[r.ap_id].push(r); } });
		var sByAp = {}; stations.forEach(function(s) { if (s && s.ap_id) { if (!sByAp[s.ap_id]) sByAp[s.ap_id] = []; sByAp[s.ap_id].push(s); } });
		var expMap = (host && host._apsFlowExpanded) || {};

		var useGrouped = stations.length > 6;
		var bandOrder = ['6GHz', '5GHz', '2.4GHz'];
		var padX = 16, padY = 24;
		var rw = 112, rh = 58, rx = padX;
		var aw = 148, ah = 60, ax = rx + rw + 54;
		var bw = 166, bh = 50, bx = ax + aw + 68;
		var cw = 176, ch = 44, cGap = 9, cColGap = 14, cxCol = bx + bw + 56;
		var bGap = 20, apGap = 28;
		var paths = [], nodes = [];
		var hasAnyExpanded = false;
		var maxCols = 0;

		// Pre-compute stacked vertical layout using compact multi-column grids for expanded bands
		// so wide Bento cards keep readable font sizes instead of shrinking tall single columns.
		var curY = padY;
		var apLayouts = aps.map(function(ap) {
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
			var apStartY = curY;
			var items = [];

			if (useGrouped) {
				var bNames = bandOrder.filter(function(b) { return apStas.some(function(s) { return String(s.band || '') === b; }); });
				var extra = [];
				apStas.forEach(function(s) {
					var b = String(s.band || 'Wi-Fi').trim() || 'Wi-Fi';
					if (bNames.indexOf(b) < 0 && extra.indexOf(b) < 0) extra.push(b);
				});
				bNames = bNames.concat(extra);
				if (!bNames.length) bNames = ['Wi-Fi'];

				bNames.forEach(function(bandName, bi) {
					var grpStas = apStas.filter(function(s) { return bandName === 'Wi-Fi' || String(s.band || 'Wi-Fi') === bandName; });
					if (!grpStas.length) return;
					var key = ap.id + '|' + bandName;
					var isExp = !!expMap[key];
					var cols = 1, rowsN = grpStas.length;
					if (isExp) {
						hasAnyExpanded = true;
						cols = grpStas.length > 10 ? 3 : (grpStas.length > 4 ? 2 : 1);
						if (cols > maxCols) maxCols = cols;
						rowsN = Math.ceil(grpStas.length / cols);
					}
					var slotH = isExp ? Math.max(bh, rowsN * ch + Math.max(0, rowsN - 1) * cGap) : bh;
					var slotTop = curY;
					var bandCy = slotTop + slotH / 2;
					items.push({ kind: 'band', key: key, band: bandName, isExp: isExp, cols: cols, rowsN: rowsN, stas: grpStas, slotTop: slotTop, slotH: slotH, cy: bandCy });
					curY += slotH + (bi < bNames.length - 1 ? bGap : 0);
				});
			} else {
				if (apStas.length) {
					apStas.forEach(function(st, si) {
						items.push({ kind: 'sta', st: st, cy: curY + ch / 2 });
						curY += ch + (si < apStas.length - 1 ? cGap : 0);
					});
				} else {
					curY += ah;
				}
			}
			var blockH = Math.max(ah, curY - apStartY);
			var apCy = apStartY + blockH / 2;
			curY = apStartY + blockH + apGap;
			return { ap: ap, h: h, online: online, apStas: apStas, apRads: apRads, radCount: radCount, cy: apCy, items: items };
		});

		var W = hasAnyExpanded ? (cxCol + maxCols * cw + Math.max(0, maxCols - 1) * cColGap + padX) : (bx + bw + padX);
		var H = Math.max(220, curY - apGap + padY);
		var routerCy = apLayouts.length ? ((apLayouts[0].cy + apLayouts[apLayouts.length - 1].cy) / 2) : (H / 2);
		var ry = routerCy - rh / 2;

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

		apLayouts.forEach(function(lay) {
			var ap = lay.ap, h = lay.h, online = lay.online, apStas = lay.apStas, apRads = lay.apRads;
			var ay = lay.cy - ah / 2;
			var x1 = rx + rw, y1 = routerCy, x2 = ax, y2 = lay.cy, cpx = (x1 + x2) / 2;
			paths.push(
				'<path class="zora-apf-edge is-uplink' + (online ? '' : ' is-off') + '" d="M' + x1 + ',' + y1 + ' C' + cpx + ',' + y1 + ' ' + cpx + ',' + y2 + ' ' + x2 + ',' + y2 + '"/>' +
				'<text x="' + cpx + '" y="' + ((y1 + y2) / 2 - 7) + '" text-anchor="middle" class="zora-apf-edge-lbl mono">' + esc(en ? 'LAN' : '有线') + '</text>'
			);
			var apMeta = [];
			if (h.max_temp_c != null && isFinite(Number(h.max_temp_c))) apMeta.push(Number(h.max_temp_c).toFixed(0) + '°C');
			apMeta.push(lay.radCount + (en ? 'R' : '射频'));
			nodes.push(
				'<g class="zora-apf-node is-ap">' +
					'<rect x="' + ax + '" y="' + ay + '" width="' + aw + '" height="' + ah + '" rx="12"/>' +
					'<circle cx="' + (ax + 14) + '" cy="' + (ay + 22) + '" r="3.5" fill="' + (online ? 'var(--ok)' : 'var(--warn)') + '"/>' +
					'<text x="' + (ax + 24) + '" y="' + (ay + 26) + '" class="zora-apf-title">' + esc(trunc(ap.name || ap.id, 14)) + '</text>' +
					'<text x="' + (ax + 14) + '" y="' + (ay + 45) + '" class="zora-apf-sub mono">' + esc(apMeta.join(' · ') + ' · ' + apStas.length + (en ? ' sta' : ' 终端')) + '</text>' +
				'</g>'
			);

			var barHeights = [3, 5.5, 8, 10.5];
			var truncFlowName = function(str, maxUnits) {
				var s = String(str || '');
				var total = 0;
				for (var k = 0; k < s.length; k++) total += s.charCodeAt(k) > 0x2e7f ? 1.75 : 1;
				if (total <= maxUnits) return s;
				var used = 0, out = '', limit = maxUnits - 1;
				for (var i = 0; i < s.length; i++) {
					var w = s.charCodeAt(i) > 0x2e7f ? 1.75 : 1;
					if (used + w > limit) break;
					used += w;
					out += s.charAt(i);
				}
				return out + '…';
			};
			var renderStaNode = function(st, px, py, col) {
				var cli = lookupClient(ov, st.mac);
				var nameTxt = truncFlowName((cli && cli.name) ? cli.name : (st.mac || '—'), 17);
				var gen = fmtMode(st.mode);
				var rateTxt = st.txrate || (st.txrate_mbps ? (Math.round(st.txrate_mbps) + 'M') : '');
				var sigTxt = (st.rssi != null && isFinite(Number(st.rssi)))
					? (Math.round(Number(st.rssi)) + 'dBm')
					: ((st.snr != null && isFinite(Number(st.snr))) ? ('SNR ' + Math.round(Number(st.snr))) : '');
				var ri = signalInfo(st);
				var isPoor = ri.level === 1;
				var poorFill = 'color-mix(in srgb, var(--danger) 7%, var(--surface-recessed))';
				var poorStroke = 'color-mix(in srgb, var(--danger) 42%, var(--hairline-strong))';
				// Inline style overrides .zora-apf-node rect rules in light & dark themes.
				var cardRect = isPoor
					? ('<rect x="' + px + '" y="' + py + '" width="' + cw + '" height="' + ch + '" rx="10" fill="' + poorFill + '" stroke="' + poorStroke + '" stroke-opacity="1" style="fill:' + poorFill + ';stroke:' + poorStroke + ';stroke-opacity:1;"/>')
					: ('<rect x="' + px + '" y="' + py + '" width="' + cw + '" height="' + ch + '" rx="10" stroke-opacity="0.5"/>');

				var barsX = px + cw - 10 - 12.5;
				var barsBaseY = py + 20;
				var litFill = ri.level >= 3 ? 'var(--ok)' : (ri.level === 2 ? 'var(--warn)' : (ri.level === 1 ? 'var(--danger)' : 'var(--ink-muted)'));
				var litOp = ri.level === 3 ? '0.82' : '';
				var barsHtml = '<g class="zora-apf-sig-bars" aria-hidden="true">';
				for (var bi = 0; bi < 4; bi++) {
					var bhBar = barHeights[bi];
					var bxBar = barsX + bi * 3.5;
					var byBar = barsBaseY - bhBar;
					var isLit = (bi + 1) <= ri.level;
					var bFill = isLit ? litFill : 'var(--ink-muted)';
					var bOp = isLit ? litOp : '0.22';
					barsHtml += '<rect x="' + bxBar + '" y="' + byBar + '" width="2" height="' + bhBar + '" rx="0.8" fill="' + bFill + '"' +
						(bOp ? (' fill-opacity="' + bOp + '"') : '') +
						' style="fill:' + bFill + ';' + (bOp ? ('fill-opacity:' + bOp + ';') : '') + 'stroke:none;"/>';
				}
				barsHtml += '</g>';

				var subParts = [];
				if (gen) subParts.push(esc(gen));
				if (sigTxt) {
					var sigAttrs = '';
					if (ri.level >= 3) sigAttrs = ' fill="var(--ok)" fill-opacity="0.88"';
					else if (ri.level === 2) sigAttrs = ' fill="var(--warn)" font-weight="600"';
					else if (ri.level === 1) sigAttrs = ' fill="var(--danger)" font-weight="600"';
					subParts.push(sigAttrs ? ('<tspan' + sigAttrs + '>' + esc(sigTxt) + '</tspan>') : esc(sigTxt));
				}
				if (rateTxt) subParts.push(esc(rateTxt));
				var subHtml = subParts.length ? subParts.join(' · ') : '—';

				var clickAttrs = (cli && (cli.ip || cli.mac))
					? (' data-ap-open-ip="' + esc(cli.ip || '') + '" data-ap-open-mac="' + esc(cli.mac || st.mac || '') + '" style="cursor:pointer;"')
					: '';
				return '<g class="zora-apf-node is-sta' + (cli ? ' is-linked' : '') + (isPoor ? ' is-poor' : '') + '"' + clickAttrs + '>' +
					cardRect +
					'<circle cx="' + (px + 11) + '" cy="' + (py + 16) + '" r="2.8" fill="' + col + '"/>' +
					'<text x="' + (px + 19) + '" y="' + (py + 20) + '" class="zora-apf-sta-name' + (cli && cli.name ? '' : ' mono') + '">' + esc(nameTxt) + '</text>' +
					barsHtml +
					'<text x="' + (px + 11) + '" y="' + (py + 35) + '" class="zora-apf-sub mono">' + subHtml + '</text>' +
				'</g>';
			};

			var drawClientNode = function(st, px, py, fromX, fromY, drawBandEdge) {
				var col = bandColorHex(st.band), mloOn = hasRealMlo(st.mlo);
				var mbps = Number(st.txrate_mbps || st.rxrate_mbps || 0);
				var swLine = Math.max(1.3, Math.min(3.2, mbps > 0 ? (1.1 + Math.log10(mbps + 10) * 0.5) : 1.5));
				var cyNode = py + ch / 2, scx = (fromX + px) / 2;
				paths.push(
					'<path class="zora-apf-edge is-wifi' + (mloOn ? ' is-mlo' : '') + '" d="M' + fromX + ',' + fromY + ' C' + scx + ',' + fromY + ' ' + scx + ',' + cyNode + ' ' + px + ',' + cyNode + '" stroke="' + col + '" stroke-width="' + swLine.toFixed(2) + '"/>' +
					'<circle cx="' + px + '" cy="' + cyNode + '" r="2.8" fill="' + col + '"/>'
				);
				if (drawBandEdge) {
					var edgeLbl = [st.band || '', mloOn ? 'MLO' : ''].filter(Boolean).join(' · ');
					var lblY = cyNode < fromY ? (cyNode - 8) : (cyNode > fromY ? (cyNode + 15) : (cyNode - 8));
					if (edgeLbl) paths.push('<text x="' + (px - 8) + '" y="' + lblY.toFixed(1) + '" text-anchor="end" class="zora-apf-edge-lbl mono" fill="' + col + '">' + esc(edgeLbl) + '</text>');
				} else if (mloOn) {
					paths.push('<text x="' + (px - 8) + '" y="' + (cyNode - 6).toFixed(1) + '" text-anchor="end" class="zora-apf-edge-lbl mono" fill="' + col + '">MLO</text>');
				}
				nodes.push(renderStaNode(st, px, py, col));
			};

			lay.items.forEach(function(it) {
				if (it.kind === 'band') {
					var bandName = it.band, grpStas = it.stas, isExp = it.isExp;
					var by = it.cy - bh / 2;
					var col = bandColorHex(bandName);
					var radMatch = apRads.find(function(r) { return String(r.band || '') === bandName && !/^mimesh/i.test(String(r.ssid || '')); }) || {};
					var maxMbps = grpStas.reduce(function(m, s) { return Math.max(m, Number(s.txrate_mbps || s.rxrate_mbps || 0)); }, 0);
					var swLine = Math.max(1.8, Math.min(4.2, 1.4 + Math.log10(grpStas.length + 1) * 1.4));
					var sx1 = ax + aw, sy1 = lay.cy, sx2 = bx, sy2 = it.cy, scx = (sx1 + sx2) / 2;
					var lblY = sy2 < sy1 ? (sy2 - 9) : (sy2 > sy1 ? (sy2 + 16) : (sy2 - 9));
					var grpSub = [radMatch.channel != null ? ('CH' + radMatch.channel) : '', radMatch.width_mhz ? (radMatch.width_mhz + 'M') : '', maxMbps > 0 ? ('≤' + Math.round(maxMbps) + 'M') : ''].filter(Boolean).join(' · ');
					paths.push(
						'<path class="zora-apf-edge is-wifi' + (isExp ? ' is-mlo' : '') + '" d="M' + sx1 + ',' + sy1 + ' C' + scx + ',' + sy1 + ' ' + scx + ',' + sy2 + ' ' + sx2 + ',' + sy2 + '" stroke="' + col + '" stroke-width="' + swLine.toFixed(2) + '"/>' +
						'<circle cx="' + sx2 + '" cy="' + sy2 + '" r="3.2" fill="' + col + '"/>' +
						'<text x="' + (sx2 - 9) + '" y="' + lblY.toFixed(1) + '" text-anchor="end" class="zora-apf-edge-lbl mono" fill="' + col + '">' + esc(grpStas.length + (en ? ' dev' : ' 台')) + '</text>'
					);
					nodes.push(
						'<g class="zora-apf-node is-sta is-band' + (isExp ? ' is-selected' : '') + '" role="button" tabindex="0" aria-expanded="' + (isExp ? 'true' : 'false') + '" data-ap-flow-ap="' + esc(ap.id) + '" data-ap-flow-band="' + esc(bandName) + '" style="cursor:pointer;">' +
							'<rect x="' + bx + '" y="' + by + '" width="' + bw + '" height="' + bh + '" rx="10" stroke-opacity="' + (isExp ? '0.95' : '0.55') + '"' + (isExp ? (' stroke="' + col + '"') : '') + '/>' +
							'<text x="' + (bx + 10) + '" y="' + (by + 20) + '" class="zora-apf-sta-name" fill="' + col + '">' + esc(trunc(bandName + (radMatch.ssid ? (' · ' + radMatch.ssid) : ''), 18)) + '</text>' +
							'<text x="' + (bx + 10) + '" y="' + (by + 37) + '" class="zora-apf-sub mono">' + esc(grpSub || (grpStas.length + (en ? ' clients' : ' 终端'))) + '</text>' +
							'<text x="' + (bx + bw - 12) + '" y="' + (by + bh / 2 + 4) + '" text-anchor="middle" class="zora-apf-chev" fill="' + col + '">' + (isExp ? '▾' : '▸') + '</text>' +
						'</g>'
					);
					if (isExp) {
						var cols = it.cols || 1, rowsN = it.rowsN || grpStas.length;
						var colW = cw + cColGap;
						var trunkX = bx + bw + 26;
						// Clean bus trunk from band node into multi-column client grid.
						if (cols > 1) {
							paths.push('<path class="zora-apf-edge is-wifi is-bus" d="M' + (bx + bw) + ',' + it.cy + ' L' + trunkX + ',' + it.cy + '" stroke="' + col + '" stroke-width="2"/>');
							var firstColTop = it.slotTop + ch / 2;
							var lastColBot = it.slotTop + (rowsN - 1) * (ch + cGap) + ch / 2;
							paths.push('<path class="zora-apf-edge is-wifi is-bus" d="M' + trunkX + ',' + firstColTop + ' L' + trunkX + ',' + lastColBot + '" stroke="' + col + '" stroke-width="1.4" stroke-opacity="0.45"/>');
							for (var ri = 0; ri < rowsN; ri++) {
								var ryRow = it.slotTop + ri * (ch + cGap) + ch / 2;
								paths.push('<path class="zora-apf-edge is-wifi is-bus" d="M' + trunkX + ',' + ryRow + ' L' + cxCol + ',' + ryRow + '" stroke="' + col + '" stroke-width="1.2" stroke-opacity="0.35"/>');
							}
						}
						grpStas.forEach(function(st, si) {
							var ci = Math.floor(si / rowsN), riIdx = si % rowsN;
							var pxSta = cxCol + ci * colW;
							var pySta = it.slotTop + riIdx * (ch + cGap);
							if (cols === 1) {
								drawClientNode(st, pxSta, pySta, bx + bw, it.cy, false);
							} else {
								// Draw horizontal link into each column slot without crossing text boxes.
								if (ci > 0) {
									var cyMid = pySta + ch / 2;
									paths.push('<line x1="' + (pxSta - cColGap) + '" y1="' + cyMid + '" x2="' + pxSta + '" y2="' + cyMid + '" stroke="' + col + '" stroke-width="1.2" stroke-opacity="0.32"/>');
								}
								nodes.push(renderStaNode(st, pxSta, pySta, col));
							}
						});
					}
				} else {
					drawClientNode(it.st, bx, it.cy - ch / 2, ax + aw, lay.cy, true);
				}
			});
		});

		// Store natural graph bounds for fit/pan/zoom controller.
		host._apsFlowBounds = { w: W, h: H };

		var zoomHud =
			'<div class="zora-apf-hud" role="group" aria-label="' + esc(en ? 'Zoom controls' : '画布缩放') + '">' +
				'<button type="button" class="zora-apf-hud-btn is-ico" data-ap-zoom="out" title="' + esc(en ? 'Zoom out' : '缩小') + '" aria-label="' + esc(en ? 'Zoom out' : '缩小') + '">' + SVG_ZOOM_MINUS + '</button>' +
				'<span class="zora-apf-hud-pct mono tabular" data-ap-zoom-pct="1">100%</span>' +
				'<button type="button" class="zora-apf-hud-btn is-ico" data-ap-zoom="in" title="' + esc(en ? 'Zoom in' : '放大') + '" aria-label="' + esc(en ? 'Zoom in' : '放大') + '">' + SVG_ZOOM_PLUS + '</button>' +
				'<button type="button" class="zora-apf-hud-btn is-fit" data-ap-zoom="fit" title="' + esc(en ? 'Fit view' : '适应画布') + '">' + esc(en ? 'Fit' : '适应') + '</button>' +
			'</div>';

		var legend =
			'<div class="zora-apf-legend">' +
				'<span><i style="background:var(--wg-color)"></i>6GHz</span>' +
				'<span><i style="background:var(--accent)"></i>5GHz</span>' +
				'<span><i style="background:var(--ok)"></i>2.4GHz</span>' +
				'<span class="zora-apf-legend-dash">' + esc(useGrouped ? (en ? 'Click band to focus · Drag / scroll' : '点击频段单段聚焦 · 拖动 / 滚轮缩放') : (en ? 'Drag / scroll to zoom · Width ∝ rate' : '拖动 / 滚轮缩放 · 线宽按速率缩放')) + '</span>' +
				(fixtureMode ? ('<button type="button" class="btn-ghost is-xs is-bare zora-ap-demo-link" data-ap-goto-cfg="1">' + esc(en ? 'Demo · Setup →' : '演示 · 去配置 →') + '</button>') : '') +
			'</div>';

		return '<div class="zora-apf-wrap">' +
			'<div class="zora-apf-stage" data-ap-flow-stage="1">' +
				zoomHud +
				'<svg class="zora-apf-svg" data-ap-flow-svg="1" width="100%" height="100%" role="img" aria-label="' + esc(en ? 'AP Wireless Flow Diagram' : 'AP 无线网络流向图') + '">' +
					'<g class="zora-apf-vp" data-ap-flow-vp="1">' +
						paths.join('') + nodes.join('') +
					'</g>' +
				'</svg>' +
			'</div>' +
			legend +
		'</div>';
	},

	_mountFlowViewport: function(host, box, forceFit) {
		var stage = box.querySelector('[data-ap-flow-stage]');
		var vp = box.querySelector('[data-ap-flow-vp]');
		var pctEl = box.querySelector('[data-ap-zoom-pct]');
		var bounds = host._apsFlowBounds || { w: 580, h: 260 };
		if (!stage || !vp) return;

		var apply = function() {
			var v = host._apsFlowView || { x: 0, y: 0, s: 1 };
			vp.setAttribute('transform', 'translate(' + v.x.toFixed(1) + ',' + v.y.toFixed(1) + ') scale(' + v.s.toFixed(3) + ')');
			if (pctEl) pctEl.textContent = Math.round(v.s * 100) + '%';
		};
		var computeFit = function() {
			var rect = stage.getBoundingClientRect();
			var sw = Math.max(200, rect.width || 560);
			var sh = Math.max(180, rect.height || 300);
			var s = Math.min(sw / bounds.w, sh / bounds.h, 1.35);
			s = Math.max(0.18, s * 0.94);
			return { x: (sw - bounds.w * s) / 2, y: (sh - bounds.h * s) / 2, s: s };
		};
		var zoomAt = function(factor, cx, cy) {
			var v = host._apsFlowView || computeFit();
			var nextS = Math.max(0.18, Math.min(3.0, v.s * factor));
			var ratio = nextS / v.s;
			host._apsFlowView = { x: cx - (cx - v.x) * ratio, y: cy - (cy - v.y) * ratio, s: nextS };
			apply();
		};
		host._apsFlowFit = function() { host._apsFlowView = computeFit(); apply(); };
		host._apsFlowZoomBtn = function(dir) {
			var rect = stage.getBoundingClientRect();
			var cx = (rect.width || 560) / 2, cy = (rect.height || 300) / 2;
			if (dir === 'fit') host._apsFlowFit();
			else zoomAt(dir === 'in' ? 1.25 : 0.8, cx, cy);
		};

		if (forceFit || !host._apsFlowView) {
			host._apsFlowView = computeFit();
			// Re-fit next frame if the card just transitioned into view.
			if (!stage.getBoundingClientRect().width && typeof requestAnimationFrame === 'function') {
				requestAnimationFrame(function() { if (stage.isConnected) host._apsFlowFit(); });
			}
		}
		apply();

		if (stage._zoraPanBound) return;
		stage._zoraPanBound = true;
		var dragging = false, moved = false, startX = 0, startY = 0, origX = 0, origY = 0, activePtr = null;
		var touches = {};
		var pinchDist = 0;

		stage.addEventListener('wheel', function(ev) {
			ev.preventDefault();
			var rect = stage.getBoundingClientRect();
			var cx = ev.clientX - rect.left, cy = ev.clientY - rect.top;
			var factor = ev.deltaY < 0 ? 1.14 : (1 / 1.14);
			zoomAt(factor, cx, cy);
		}, { passive: false });

		stage.addEventListener('dblclick', function(ev) {
			if (ev.target && ev.target.closest && ev.target.closest('[data-ap-flow-band], [data-ap-open-ip], [data-ap-open-mac], [data-ap-zoom]')) return;
			host._apsFlowFit();
		});

		stage.addEventListener('pointerdown', function(ev) {
			if (ev.button && ev.button !== 0) return;
			if (ev.target && ev.target.closest && ev.target.closest('[data-ap-zoom]')) return;
			touches[ev.pointerId] = { x: ev.clientX, y: ev.clientY };
			var tKeys = Object.keys(touches);
			if (tKeys.length === 2) {
				var a = touches[tKeys[0]], b = touches[tKeys[1]];
				pinchDist = Math.hypot(b.x - a.x, b.y - a.y);
				dragging = false;
				return;
			}
			activePtr = ev.pointerId;
			dragging = true;
			moved = false;
			startX = ev.clientX;
			startY = ev.clientY;
			var v = host._apsFlowView || computeFit();
			origX = v.x; origY = v.y;
		});

		stage.addEventListener('pointermove', function(ev) {
			if (touches[ev.pointerId]) touches[ev.pointerId] = { x: ev.clientX, y: ev.clientY };
			var tKeys = Object.keys(touches);
			if (tKeys.length === 2) {
				var a = touches[tKeys[0]], b = touches[tKeys[1]];
				var d = Math.hypot(b.x - a.x, b.y - a.y);
				if (pinchDist > 10 && d > 10) {
					var rect = stage.getBoundingClientRect();
					var mx = (a.x + b.x) / 2 - rect.left, my = (a.y + b.y) / 2 - rect.top;
					zoomAt(d / pinchDist, mx, my);
					pinchDist = d;
				}
				return;
			}
			if (!dragging || ev.pointerId !== activePtr) return;
			var dx = ev.clientX - startX, dy = ev.clientY - startY;
			if (!moved && Math.hypot(dx, dy) > 5) {
				moved = true;
				stage.classList.add('is-dragging');
				try { stage.setPointerCapture(ev.pointerId); } catch (e) {}
			}
			if (moved) {
				var v = host._apsFlowView || computeFit();
				host._apsFlowView = { x: origX + dx, y: origY + dy, s: v.s };
				apply();
			}
		});

		var endPtr = function(ev) {
			delete touches[ev.pointerId];
			if (Object.keys(touches).length < 2) pinchDist = 0;
			if (ev.pointerId === activePtr) {
				if (moved) host._apsFlowJustDragged = Date.now();
				dragging = false;
				activePtr = null;
				stage.classList.remove('is-dragging');
				try { stage.releasePointerCapture(ev.pointerId); } catch (e) {}
			}
		};
		stage.addEventListener('pointerup', endPtr);
		stage.addEventListener('pointercancel', endPtr);
	},

	_openRoamingSettings: function(host, tab) {
		if (typeof window !== 'undefined') {
			window.__zoraPendingModuleConfig = MODULE_ID;
			if (tab) window.__zoraPendingApConfigTab = tab;
		}
		if (host && host.ov) {
			if (typeof host.ov.switchSurface === 'function') {
				host.ov.switchSurface('settings', false, 'modules');
				return;
			}
			if (typeof host.ov.openSettings === 'function') {
				host.ov.openSettings('modules');
			}
		}
	},

	_triggerSteer: function(host, btn, payload) {
		var self = this, en = zi18n.isEn();
		if (!payload || !payload.mac) return;
		var d = host && (host.data && host.data.aps || host._apsData);
		var cfg = d && d.roaming && d.roaming.config;
		if (!cfg || !cfg.active_steering_enabled) {
			toast(en ? 'Enable Active Steering in Settings → Roaming Policy first' : '请先在设置 → 漫游策略中开启主动引导', 'warn');
			return;
		}
		if (typeof zrpc.callModuleWrite !== 'function') {
			toast(en ? 'module_write RPC unavailable' : '模块写入 RPC 不可用', 'warn');
			return;
		}
		var req = { mac: payload.mac };
		if (payload.ap_id) req.ap_id = payload.ap_id;
		if (payload.iface) req.iface = payload.iface;
		if (payload.target_ap_id) req.target_ap_id = payload.target_ap_id;
		if (payload.target_bssid) req.target_bssid = payload.target_bssid;
		if (btn) btn.disabled = true;
		Promise.resolve(zrpc.callModuleWrite(MODULE_ID, 'roaming_steer', JSON.stringify(req))).then(function(res) {
			if (res && (res.success === false || res.ok === false || (res.data && res.data.ok === false))) {
				throw new Error(responseError(res, en ? 'Steer failed' : '引导失败'));
			}
			var body = unwrapModuleRes(res) || {};
			var mLbl = fmtSteerMethod(body.method, en, false);
			toast((en ? 'Steer sent' : '已发送漫游引导') + (mLbl ? (' · ' + mLbl) : ''), 'ok');
			setTimeout(function() { self.refresh(host, null); }, 450);
		}).catch(function(err) {
			toast((en ? 'Steer failed: ' : '引导失败: ') + ((err && err.message) || ''), 'danger');
		}).finally(function() {
			if (btn) btn.disabled = false;
		});
	},

	_renderRoamingMode: function(host, ov, d, en) {
		var roaming = d && d.roaming;
		if (!roaming || typeof roaming !== 'object') {
			return '<div class="z-empty">' +
				esc(en ? 'Roaming telemetry is not supported by the running AP module version yet' : '当前 AP 模块版本暂不支持漫游检测，升级模块后即可查看粘滞终端与漫游记录') +
			'</div>';
		}
		var cfg = normalizeRoamingConfig(roaming.config);
		var rd = (roaming.readiness && typeof roaming.readiness === 'object') ? roaming.readiness : {};
		var perApRd = asArray(rd.per_ap);
		var crossWarns = asArray(rd.cross_ap_warnings).filter(Boolean);
		var sticky = asArray(roaming.sticky_clients);
		var events = asArray(roaming.events).slice().sort(function(a, b) {
			return (Number(b && b.ts) || 0) - (Number(a && a.ts) || 0);
		});
		var canSteer = !!cfg.active_steering_enabled;
		var min5g = cfg.min_rssi_5g;
		var min24g = cfg.min_rssi_24g;
		var presetKey = cfg.preset || detectRoamingPreset(min5g, min24g);
		var presetLabels = {
			aggressive: en ? 'Aggressive' : '激进',
			balanced: en ? 'Balanced' : '均衡',
			conservative: en ? 'Conservative' : '保守',
			custom: en ? 'Custom' : '自定义'
		};
		var presetLabel = presetLabels[presetKey] || presetLabels.custom;

		var k11 = !!rd.k11, v11 = !!rd.v11, r11 = !!rd.r11;
		var readyCnt = (k11 ? 1 : 0) + (v11 ? 1 : 0) + (r11 ? 1 : 0);
		var rrmCount = Math.max(0, Number(rd.rrm_sta_count) || 0);
		var btmCount = Math.max(0, Number(rd.btm_sta_count) || 0);
		if (!rrmCount && !btmCount && perApRd.length) {
			perApRd.forEach(function(item) {
				if (!item || typeof item !== 'object') return;
				rrmCount += Math.max(0, Number(item.rrm_sta_count) || 0);
				btmCount += Math.max(0, Number(item.btm_sta_count) || 0);
			});
		}
		var protoSubTxt = (rrmCount > 0 || btmCount > 0)
			? (en ? ('11k: ' + rrmCount + ' · 11v: ' + btmCount) : ('11k: ' + rrmCount + '台 · 11v: ' + btmCount + '台'))
			: (en ? (readyCnt + '/3 ready') : ('已就绪 ' + readyCnt + '/3'));
		var protoDot = function(ok, lbl) {
			return '<span style="display:inline-flex;align-items:center;gap:4px;font-size:var(--fs-sm);font-weight:600;color:' + (ok ? 'var(--ink-primary)' : 'var(--ink-muted)') + ';">' +
				'<span class="z-status-dot" style="background:' + (ok ? 'var(--ok)' : 'var(--ink-muted)') + ';opacity:' + (ok ? '1' : '0.45') + ';" aria-hidden="true"></span><span>' + esc(lbl) + '</span>' +
			'</span>';
		};

		var singleGuarded = !!roaming.single_ap_guarded;
		var autoActive = !singleGuarded && !!(cfg.active_steering_enabled && cfg.auto_steer_enabled);
		var onlineApCount = 0;
		asArray(d && d.health).forEach(function(h) {
			if (h && String(h.status || '').toLowerCase() === 'online') onlineApCount++;
		});
		if (!onlineApCount && roaming.online_ap_count != null && isFinite(Number(roaming.online_ap_count))) {
			onlineApCount = Math.max(0, Math.round(Number(roaming.online_ap_count)));
		}
		var autoValHtml = autoActive
			? ('<span style="color:var(--ok);">' + esc(en ? 'Active' : '已开启') + '</span>')
			: (singleGuarded
				? ('<span style="color:var(--ink-primary);">' + esc(en ? 'Single AP' : '单 AP 保护') + '</span>')
				: ('<span style="color:var(--ink-muted);">' + esc(en ? 'Off' : '未开启') + '</span>'));
		var autoSubTxt = (autoActive || singleGuarded) && onlineApCount > 0
			? (en ? (onlineApCount + ' AP online') : (onlineApCount + ' 台在线 AP'))
			: (cfg.active_steering_enabled
				? (en ? 'Manual steer ready' : '手动引导可用')
				: (en ? 'Read-only monitor' : '仅只读观测'));

		var summaryHtml =
			'<div class="zora-ap-roam-kpis">' +
				'<div class="zora-ap-roam-kpi">' +
					'<span style="font-size:var(--fs-xs);color:var(--ink-muted);font-weight:500;">' + esc(en ? 'Threshold' : '切换阈值') + '</span>' +
					'<div class="mono tabular" style="font-size:var(--fs-title);font-weight:600;color:var(--ink-primary);line-height:1.25;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' +
						esc(min5g + '/' + min24g) +
						'<span style="font-size:var(--fs-xs);font-weight:500;color:var(--ink-muted);margin-left:2px;">dBm</span>' +
					'</div>' +
					'<span style="font-size:var(--fs-xs);color:var(--ink-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + esc('5G / 2.4G · ' + presetLabel) + '</span>' +
				'</div>' +
				'<div class="zora-ap-roam-kpi">' +
					'<span style="font-size:var(--fs-xs);color:var(--ink-muted);font-weight:500;">' + esc(en ? 'Protocols' : '漫游协议') + '</span>' +
					'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;line-height:1.25;min-height:18px;">' +
						protoDot(k11, '11k') + protoDot(v11, '11v') + protoDot(r11, '11r') +
					'</div>' +
					'<span class="tabular" style="font-size:var(--fs-xs);color:var(--ink-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + esc(protoSubTxt) + '</span>' +
				'</div>' +
				'<div class="zora-ap-roam-kpi">' +
					'<div style="display:flex;align-items:center;justify-content:space-between;gap:6px;min-width:0;">' +
						'<span style="font-size:var(--fs-xs);color:var(--ink-muted);font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + esc(en ? 'Auto-Roam' : '自动漫游') + '</span>' +
						'<button type="button" data-ap-open-roam-policy="1" style="appearance:none;background:none;border:0;padding:0;margin:0;font-size:var(--fs-xs);font-weight:500;color:var(--accent);cursor:pointer;white-space:nowrap;flex-shrink:0;">' + esc(en ? 'Policy →' : '配置 →') + '</button>' +
					'</div>' +
					'<div style="font-size:var(--fs-title);font-weight:600;line-height:1.25;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + autoValHtml + '</div>' +
					'<span class="tabular" style="font-size:var(--fs-xs);color:var(--ink-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + esc(autoSubTxt) + '</span>' +
				'</div>' +
			'</div>';

		var warnHtml = crossWarns.length
			? ('<div class="zora-ap-roam-warn">' +
				'<span class="z-status-dot" style="background:var(--warn);flex-shrink:0;" aria-hidden="true"></span><span style="min-width:0;">' + esc(crossWarns.join(' · ')) + '</span>' +
			'</div>')
			: '';

		var lockedTip = en ? 'Enable Active Steering in Settings → Roaming Policy first' : '请先在设置 → 漫游策略中开启主动引导';
		var stickyRowsHtml = sticky.length ? ('<div class="zora-ap-sta-list" style="max-height:150px;overflow-y:auto;">' + sticky.map(function(sc) {
			if (!sc || typeof sc !== 'object') return '';
			var cli = lookupClient(ov, sc.mac);
			var titleTxt = (cli && cli.name) ? cli.name : (sc.mac || '—');
			var rssiNum = (sc.rssi != null && isFinite(Number(sc.rssi))) ? Math.round(Number(sc.rssi)) : null;
			var rssiTxt = rssiNum != null ? (rssiNum + ' dBm') : '—';
			var rssiCls = rssiNum != null ? (rssiNum < -75 ? 'is-danger' : 'is-warn') : '';
			var reasonTxt = sc.reason === 'band_mismatch'
				? (en ? 'Strong 2.4G → 5G' : '2.4G 强信号可回 5G')
				: (en
					? ('Weak ' + (sc.streak || 1) + '/' + (sc.required_streak || cfg.consecutive_samples))
					: ('弱信号连续 ' + (sc.streak || 1) + '/' + (sc.required_streak || cfg.consecutive_samples)));
			var subParts = [sc.ap_name || sc.ap_id || '—'];
			if (sc.band) subParts.push(sc.band);
			if (rssiNum != null) subParts.push(rssiTxt);
			var targetName = sc.recommended_ap_name || sc.recommended_ap_id || '';
			var subLine = subParts.join(' · ') + (targetName ? (' → ' + targetName) : '');
			var extraTags = '';
			if (sc.whitelisted) extraTags += '<span class="z-tag">' + esc(en ? 'Whitelisted' : '白名单') + '</span>';
			if (Number(sc.cooldown_remaining_sec) > 0) extraTags += '<span class="z-tag is-mono tabular">' + esc((en ? 'CD ' : '冷却 ') + Math.round(Number(sc.cooldown_remaining_sec)) + 's') + '</span>';
			if (Number(sc.bounce_backoff_sec) > 0) extraTags += '<span class="z-tag is-mono tabular">' + esc((en ? 'Backoff ' : '退避 ') + Math.round(Number(sc.bounce_backoff_sec)) + 's') + '</span>';
			return '<div class="zora-ap-sta-row" style="grid-template-columns:minmax(0,1fr) auto;">' +
				'<div class="zora-ap-sta-main">' +
					'<div class="zora-ap-sta-top">' +
						'<span class="zora-ap-sta-name' + (cli && cli.name ? '' : ' mono') + '">' + esc(titleTxt) + '</span>' +
						(sc.band ? ('<span class="zora-ap-band is-xs ' + bandCls(sc.band) + '">' + esc(sc.band) + '</span>') : '') +
						'<span class="zora-ap-sig ' + rssiCls + ' mono tabular" style="font-size:var(--fs-xs);">' + esc(rssiTxt) + '</span>' +
						'<span class="z-tag">' + esc(reasonTxt) + '</span>' +
						extraTags +
					'</div>' +
					'<div class="zora-ap-sta-sub mono tabular">' + esc(subLine) + '</div>' +
				'</div>' +
				'<button type="button" class="btn-ghost is-xs" data-ap-steer-mac="' + esc(sc.mac || '') + '" data-ap-steer-ap="' + esc(sc.ap_id || '') + '" data-ap-steer-iface="' + esc(sc.iface || '') + '" data-ap-steer-target-ap="' + esc(sc.recommended_ap_id || '') + '" data-ap-steer-target-bssid="' + esc(sc.recommended_bssid || '') + '" title="' + esc(canSteer ? (en ? 'Steer client now' : '立即引导该终端漫游') : lockedTip) + '">' + esc(en ? 'Steer' : '引导') + '</button>' +
			'</div>';
		}).join('') + '</div>') : ('<div class="zora-ap-roam-empty">' + esc(en ? 'All wireless clients look healthy — no sticky stations' : '当前所有无线终端信号良好，无粘滞设备') + '</div>');

		var eventsRowsHtml = events.length ? ('<div class="zora-ap-sta-list" style="max-height:155px;overflow-y:auto;">' + events.map(function(evItem) {
			if (!evItem || typeof evItem !== 'object') return '';
			var cli = lookupClient(ov, evItem.mac);
			var who = (cli && cli.name) ? cli.name : (evItem.mac || '—');
			var fromAp = evItem.from_ap_name || evItem.from_ap_id || '';
			var toAp = evItem.to_ap_name || evItem.to_ap_id || '';
			var fromBand = evItem.from_band || '';
			var toBand = evItem.to_band || '';
			var trans = '';
			if (evItem.kind === 'ap_roam') trans = (fromAp || '—') + ' → ' + (toAp || '—');
			else if (evItem.kind === 'band_switch') trans = (fromBand || '—') + ' → ' + (toBand || '—') + (toAp ? (' · ' + toAp) : '');
			else if (evItem.kind === 'reconnect') trans = (en ? 'Reconnect' : '重连') + ((toBand || fromBand) ? (' (' + (toBand || fromBand) + ')') : '') + (toAp ? (' · ' + toAp) : '');
			else if (evItem.kind === 'steer_sent') trans = (en ? 'Steer' : '主动引导') + (fromAp && toAp ? (' · ' + fromAp + ' → ' + toAp) : (toAp ? (' → ' + toAp) : ''));
			else if (evItem.kind === 'bounce_back') trans = (en ? 'Bounce backoff' : '回弹退避') + ((toAp || fromAp) ? (' · ' + (toAp || fromAp)) : '');
			else trans = evItem.detail || evItem.kind || '—';
			var rDelta = '';
			if (evItem.from_rssi != null && evItem.to_rssi != null) rDelta = Math.round(Number(evItem.from_rssi)) + ' → ' + Math.round(Number(evItem.to_rssi)) + ' dBm';
			else if (evItem.to_rssi != null) rDelta = Math.round(Number(evItem.to_rssi)) + ' dBm';
			else if (evItem.from_rssi != null) rDelta = Math.round(Number(evItem.from_rssi)) + ' dBm';
			var mTag = (evItem.steered || evItem.method) ? fmtSteerMethod(evItem.method || (evItem.steered ? '11v' : ''), en, true) : '';
			return '<div class="zora-ap-sta-row">' +
				'<span class="mono tabular" style="font-size:var(--fs-xs);color:var(--ink-muted);white-space:nowrap;">' + esc(fmtClockTs(evItem.ts)) + '</span>' +
				'<div class="zora-ap-sta-main">' +
					'<div class="zora-ap-sta-top">' +
						'<span class="zora-ap-sta-name' + (cli && cli.name ? '' : ' mono') + '">' + esc(who) + '</span>' +
						'<span class="zora-ap-sta-sub" style="color:var(--ink-secondary);">' + esc(trans) + '</span>' +
					'</div>' +
				'</div>' +
				'<div style="display:flex;align-items:center;gap:5px;flex-shrink:0;">' +
					(rDelta ? ('<span class="mono tabular" style="font-size:var(--fs-xs);color:var(--ink-secondary);white-space:nowrap;">' + esc(rDelta) + '</span>') : '') +
					(mTag ? ('<span class="z-tag is-mono">' + esc(mTag) + '</span>') : '') +
				'</div>' +
			'</div>';
		}).join('') + '</div>') : ('<div class="zora-ap-roam-empty">' + esc(en ? 'No roaming or reconnect events recorded yet' : '暂无漫游或重连记录') + '</div>');

		var stickyCountHtml = sticky.length > 0
			? statusPillHtml('is-warn', String(sticky.length), 'is-xs mono tabular')
			: '<span class="mono tabular" style="font-size:var(--fs-xs);color:var(--ink-muted);">· 0</span>';
		var eventsCountHtml = events.length > 0
			? '<span class="mono tabular" style="font-size:var(--fs-xs);color:var(--ink-secondary);">· ' + esc(String(events.length)) + '</span>'
			: '<span class="mono tabular" style="font-size:var(--fs-xs);color:var(--ink-muted);">· 0</span>';

		return '<div class="zora-ap-stack" style="gap:10px;">' +
			summaryHtml +
			warnHtml +
			'<div style="display:flex;flex-direction:column;gap:5px;">' +
				'<div style="display:flex;align-items:center;gap:6px;">' +
					'<span style="font-size:var(--fs-sm);font-weight:500;color:var(--ink-secondary);">' + esc(en ? 'Sticky Clients' : '粘滞 / 错配终端') + '</span>' +
					stickyCountHtml +
				'</div>' +
				stickyRowsHtml +
			'</div>' +
			'<div style="display:flex;flex-direction:column;gap:5px;padding-top:10px;border-top:1px solid var(--hairline);">' +
				'<div style="display:flex;align-items:center;gap:6px;">' +
					'<span style="font-size:var(--fs-sm);font-weight:500;color:var(--ink-secondary);">' + esc(en ? 'Recent Roaming & Reconnects' : '最近漫游 / 重连') + '</span>' +
					eventsCountHtml +
				'</div>' +
				eventsRowsHtml +
			'</div>' +
		'</div>';
	},

	renderCard: function(host) {
		var self = this, ov = host.ov, box = ov.byId('zora-aps-body'), pill = ov.byId('zora-aps-pill');
		if (!box) return;
		var en = zi18n.isEn(), d = host.data.aps;
		var viewMode = host._apsViewMode || 'list';
		var modeWrap = ov.byId('zora-aps-modes');
		if (modeWrap) {
			var roamBtn = modeWrap.querySelector ? modeWrap.querySelector('[data-aps-mode="roaming"]') : null;
			if (!roamBtn && typeof document !== 'undefined' && document.createElement) {
				roamBtn = document.createElement('button');
				roamBtn.type = 'button';
				roamBtn.className = 'seg-btn';
				roamBtn.setAttribute('data-aps-mode', 'roaming');
				roamBtn.addEventListener('click', function() {
					host._apsViewMode = 'roaming';
					self.renderCard(host);
				});
				modeWrap.appendChild(roamBtn);
			}
			if (roamBtn) roamBtn.textContent = en ? 'Roaming' : '漫游';
			modeWrap.querySelectorAll('[data-aps-mode]').forEach(function(b) {
				b.classList.toggle('is-active', b.getAttribute('data-aps-mode') === viewMode);
			});
		}
		var hasRenderedCards = !!(box.querySelector && box.querySelector('.zora-ap-card, .zora-ap-stack, .zora-ap-flow-wrap'));
		if (!d) {
			if (hasRenderedCards) return;
			setStatusBadge(pill, 'is-muted', en ? 'Connecting…' : '连接中…', 'mono tabular');
			replaceBoxHtmlAnchored(box, connectingBox(en ? 'Connecting to APs…' : '正在连接 AP…'));
			return;
		}
		if (!d.available) {
			setStatusBadge(pill, 'is-muted', en ? 'Offline' : '未启用');
			if (replaceBoxHtmlAnchored(box, host.renderInactiveCard(WIDGET_ID, en ? 'AP SSH Module Inactive' : 'AP 模块未运行', en ? 'Enable zora.ap.ssh in Settings → Modules' : '请在「设置 → 模块」中启用 zora.ap.ssh'))) {
				host.bindHideButtons(box);
			}
			return;
		}
		if (d.connecting) {
			if (hasRenderedCards) return;
			setStatusBadge(pill, 'is-warn', en ? 'Connecting…' : '连接中…', 'mono tabular');
			replaceBoxHtmlAnchored(box, connectingBox(en ? 'Connecting to APs via SSH…' : '正在通过 SSH 连接 AP…'));
			return;
		}
		var aps = asArray(d.aps), health = asArray(d.health), radios = asArray(d.radios), stations = asArray(d.stations);
		var roaming = d.roaming || (host._apsData && host._apsData.roaming) || null;
		var canSteer = !!(roaming && roaming.config && roaming.config.active_steering_enabled);
		var stickyByAp = Object.create(null);
		asArray(roaming && roaming.sticky_clients).forEach(function(sc) {
			if (sc && sc.ap_id) stickyByAp[sc.ap_id] = (stickyByAp[sc.ap_id] || 0) + 1;
		});
		var maxTemp = 0, onlineCnt = 0;
		health.forEach(function(h) {
			if (h && String(h.status || '').toLowerCase() === 'online') onlineCnt++;
			var t = Number(h && h.max_temp_c);
			if (isFinite(t) && t > maxTemp) maxTemp = t;
		});
		if (pill) {
			var pillCls = onlineCnt === 0 ? 'is-muted' : (maxTemp >= 80 ? 'is-danger' : (maxTemp >= 65 || onlineCnt < aps.length ? 'is-warn' : 'is-ok'));
			var bits = [];
			if (onlineCnt === 0) bits.push(en ? 'Offline' : '离线');
			else if (aps.length === 1) bits.push(en ? 'Online' : '在线');
			else bits.push(onlineCnt + '/' + aps.length + (en ? ' online' : ' 在线'));
			if (maxTemp >= 65) bits.push(Math.round(maxTemp) + '°C');
			if (d.fixtureMode) bits.push(en ? 'Demo' : '演示');
			setStatusBadge(pill, pillCls, bits.join(' · '), 'mono tabular');
		}
		if (!aps.length) {
			replaceBoxHtmlAnchored(box, emptyBox(en ? 'No AP configured yet. Click gear to add one.' : '暂未配置 AP，请点击右上角齿轮添加。'));
			return;
		}
		if (!box._zoraApsBound) {
			box._zoraApsBound = true;
			var handleFlowSelect = function(node) {
				var apId = node.getAttribute('data-ap-flow-ap') || '';
				var band = node.getAttribute('data-ap-flow-band') || '';
				if (!apId || !band) return;
				var key = apId + '|' + band;
				var wasExp = !!(host._apsFlowExpanded && host._apsFlowExpanded[key]);
				// Single-band focus mode keeps only one band expanded so labels stay readable after auto-fit.
				host._apsFlowExpanded = {};
				if (!wasExp) host._apsFlowExpanded[key] = true;
				host._apsFlowForceFit = true;
				self.renderCard(host);
			};
			box.addEventListener('click', function(ev) {
				var t = ev.target;
				if (!t || !t.closest) return;
				var steerBtn = t.closest('[data-ap-steer-mac]');
				if (steerBtn) {
					if (ev.stopPropagation) ev.stopPropagation();
					self._triggerSteer(host, steerBtn, {
						mac: steerBtn.getAttribute('data-ap-steer-mac') || '',
						ap_id: steerBtn.getAttribute('data-ap-steer-ap') || '',
						iface: steerBtn.getAttribute('data-ap-steer-iface') || '',
						target_ap_id: steerBtn.getAttribute('data-ap-steer-target-ap') || '',
						target_bssid: steerBtn.getAttribute('data-ap-steer-target-bssid') || ''
					});
					return;
				}
				var zoomBtn = t.closest('[data-ap-zoom]');
				if (zoomBtn) {
					if (typeof host._apsFlowZoomBtn === 'function') host._apsFlowZoomBtn(zoomBtn.getAttribute('data-ap-zoom'));
					return;
				}
				// Ignore synthetic click right after dragging the pan/zoom canvas.
				if (host._apsFlowJustDragged && (Date.now() - host._apsFlowJustDragged) < 220) return;
				var bandNode = t.closest('[data-ap-flow-band]');
				if (bandNode) { handleFlowSelect(bandNode); return; }
				var fb = t.closest('[data-ap-filter]');
				if (fb) { host._apsBandFilter = fb.getAttribute('data-ap-filter') || 'all'; self.renderCard(host); return; }
				var wkBtn = t.closest('[data-ap-jump-weak]');
				if (wkBtn) {
					if (ev.preventDefault) ev.preventDefault();
					if (ev.stopPropagation) ev.stopPropagation();
					var wid = wkBtn.getAttribute('data-ap-jump-weak') || '';
					var wDet = wkBtn.closest('details[data-ap-fold]');
					if (wDet) {
						if (wDet.classList) wDet.classList.remove('is-closing');
						wDet._zoraDetState = '';
					}
					if (!host._apsExpanded) host._apsExpanded = {};
					host._apsExpanded[wid] = true;
					host._apsBandFilter = 'weak';
					self.renderCard(host);
					return;
				}
				var jumpRoamBtn = t.closest('[data-ap-jump-roaming]');
				if (jumpRoamBtn) {
					if (ev.preventDefault) ev.preventDefault();
					if (ev.stopPropagation) ev.stopPropagation();
					host._apsViewMode = 'roaming';
					self.renderCard(host);
					return;
				}
				var roamCfgBtn = t.closest('[data-ap-open-roam-policy], [data-ap-goto-roam-cfg]');
				if (roamCfgBtn) {
					self._openRoamingSettings(host, 'roaming');
					return;
				}
				var cfgBtn = t.closest('[data-ap-goto-cfg]');
				if (cfgBtn) {
					self._openRoamingSettings(host, 'nodes');
					return;
				}
				var row = t.closest('[data-ap-open-ip], [data-ap-open-mac]');
				if (row && host.ov && typeof host.ov.openInspector === 'function') {
					var rip = row.getAttribute('data-ap-open-ip') || '';
					var rmac = row.getAttribute('data-ap-open-mac') || '';
					if (rip || rmac) host.ov.openInspector(rip, rmac, false);
				}
			});
			box.addEventListener('keydown', function(ev) {
				if (!ev || (ev.key !== 'Enter' && ev.key !== ' ')) return;
				var bandNode = ev.target && ev.target.closest ? ev.target.closest('[data-ap-flow-band]') : null;
				if (bandNode) { ev.preventDefault(); handleFlowSelect(bandNode); }
			});
		}
		if (viewMode === 'roaming') {
			replaceBoxHtmlAnchored(box, this._renderRoamingMode(host, ov, d, en));
			return;
		}
		if (viewMode === 'flow') {
			var flowHtml = this._renderFlowSvg(host, ov, aps, health, radios, stations, en, d.fixtureMode);
			var fitNow = !!host._apsFlowForceFit;
			host._apsFlowForceFit = false;
			if (replaceBoxHtmlAnchored(box, flowHtml)) {
				this._mountFlowViewport(host, box, fitNow);
			} else if (fitNow) {
				this._mountFlowViewport(host, box, true);
			}
			return;
		}
		if (typeof box.querySelectorAll === 'function') {
			box.querySelectorAll('details[data-ap-fold]').forEach(function(det) {
				var aid = det.getAttribute('data-ap-fold');
				if (!aid) return;
				var closing = (det.classList && det.classList.contains('is-closing')) || det._zoraDetState === 'closing';
				if (closing && host._apsExpanded) host._apsExpanded[aid] = false;
			});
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
			var apStickyCnt = stickyByAp[ap.id] || 0;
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
						(meshOn ? statusPillHtml('is-ok', 'Mesh', 'is-xs') : '') +
						(hasRealMld(r.mld_addr) ? ('<span class="z-tag is-mono" title="MLD ' + esc(r.mld_addr) + '">MLD</span>') : '') +
					'</div>' +
					'<div class="zora-ap-radio-bot mono tabular">' +
						'<span>' + esc(spec || '—') + '</span>' +
						'<span class="zora-ap-radio-load">' + esc(rCnt + (en ? ' sta' : ' 台') + (allStas.length > 0 ? (' · ' + rPct + '%') : '')) + '</span>' +
					'</div>' +
					'<div class="zora-ap-bar-track zora-ap-radio-bar" title="' + esc(r.iface || '') + '"><div class="zora-ap-bar-fill ' + bc + '" style="width:' + rPct + '%"></div></div>' +
				'</div>';
			}).join('') + '</div>') : '';

			var filterTabsHtml = '';
			if (validFilters.length > 2 || (allStas.length > 0 && validFilters.length > 1)) {
				filterTabsHtml = '<div class="zora-ap-stas-filters"><div class="seg-control zora-mini-seg zora-ap-filters">' + validFilters.map(function(fk) {
					var label = fk === 'all' ? (en ? 'All' : '全部') : (fk === 'mlo' ? 'MLO' : (fk === 'weak' ? (en ? 'Weak' : '弱信号') : fk));
					return '<button type="button" class="seg-btn' + (effFilter === fk ? ' is-active' : '') + '" data-ap-filter="' + esc(fk) + '">' + esc(label) + '</button>';
				}).join('') + '</div></div>';
			}

			var staRowsHtml = filteredStas.length ? filteredStas.map(function(s) {
				return renderStaRowHtml(ov, s, en, { canSteer: canSteer });
			}).join('') : ('<div class="zora-ap-empty">' + esc(en ? 'No matching connected devices.' : '暂无匹配的连接设备。') + '</div>');

			var staCountTxt = (effFilter !== 'all' && filteredStas.length !== allStas.length)
				? (filteredStas.length + ' / ' + allStas.length)
				: String(allStas.length);

			var demoHint = d.fixtureMode
				? ('<button type="button" class="btn-ghost is-xs is-bare zora-ap-demo-link" data-ap-goto-cfg="1">' + esc(en ? 'Demo · Setup →' : '演示 · 去配置 →') + '</button>')
				: '';

			return '<div class="zora-ap-card">' +
				'<div class="zora-ap-head">' +
					'<div class="zora-ap-title-wrap" title="' + esc(h.driver ? ('driver: ' + h.driver) : '') + '">' +
						'<strong class="zora-ap-name">' + esc(ap.name || ap.id) + '</strong>' +
						(subMeta ? ('<span class="zora-ap-sub mono">' + esc(subMeta) + '</span>') : '') +
					'</div>' +
					'<div class="zora-ap-head-right">' +
						demoHint +
						(hasMeshBackhaul ? '<span class="z-tag">Mesh</span>' : '') +
						statusPillHtml(online ? 'is-ok' : 'is-warn', online ? (en ? 'Online' : '在线') : (h.status || '—'), 'is-xs') +
					'</div>' +
				'</div>' +
				kpiHtml + radiosHtml +
				'<div class="zora-ap-stas">' +
					'<details class="zora-fold zora-ap-fold" data-ap-fold="' + esc(ap.id) + '"' + (isExpanded ? ' open' : '') + '>' +
						'<summary class="zora-fold-sum">' +
							'<span class="zora-fold-left">' +
								'<span class="zora-fold-title">' + esc(en ? 'Wi-Fi Stations' : '无线终端') + '</span>' +
								(weakCnt > 0 ? ('<button type="button" class="z-status is-xs is-danger" data-ap-jump-weak="' + esc(ap.id) + '"><span class="z-status-dot" aria-hidden="true"></span><span>' + esc(en ? (weakCnt + ' weak') : ('弱信号 ' + weakCnt)) + '</span></button>') : '') +
								(apStickyCnt > 0 ? ('<button type="button" class="z-status is-xs is-warn zora-ap-weak-pill" data-ap-jump-roaming="1"><span class="z-status-dot" aria-hidden="true"></span><span>' + esc(en ? ('Sticky ' + apStickyCnt) : ('粘滞 ' + apStickyCnt)) + '</span></button>') : '') +
								(mloCnt > 0 ? ('<span class="z-tag is-mono">MLO ' + mloCnt + '</span>') : '') +
							'</span>' +
							'<span class="zora-fold-meta mono tabular"><span>' + esc(staCountTxt) + '</span><span class="zora-fold-chev" aria-hidden="true">▸</span></span>' +
						'</summary>' +
						'<div class="zora-fold-body">' +
							filterTabsHtml +
							'<div class="zora-ap-sta-list">' + staRowsHtml + '</div>' +
						'</div>' +
					'</details>' +
				'</div>' +
			'</div>';
		}).join('');

		var nextHtml = '<div class="zora-ap-stack">' + apHtml + '</div>';
		if (!replaceBoxHtmlAnchored(box, nextHtml)) return;
		if (typeof box.querySelectorAll === 'function') {
			box.querySelectorAll('details[data-ap-fold]').forEach(function(det) {
				det.addEventListener('toggle', function() {
					var aid = det.getAttribute('data-ap-fold');
					if (!aid) return;
					if (!host._apsExpanded) host._apsExpanded = {};
					var closing = (det.classList && det.classList.contains('is-closing')) || det._zoraDetState === 'closing';
					host._apsExpanded[aid] = !!(det.open && !closing);
					if (typeof window !== 'undefined' && window.ZoraShell && window.ZoraShell.syncScrollFades) {
						window.ZoraShell.syncScrollFades(box);
					}
				});
			});
		}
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
		var pendingTab = (typeof window !== 'undefined' && window.__zoraPendingApConfigTab) ? String(window.__zoraPendingApConfigTab) : '';
		if (pendingTab) { try { window.__zoraPendingApConfigTab = null; } catch (e) {} }
		if (pendingTab === 'roaming' || pendingTab === 'nodes') ctrl._apCfgTab = pendingTab;
		else if (!ctrl._apCfgTab) ctrl._apCfgTab = 'nodes';
		el.hidden = false;
		el.innerHTML = '<div class="zora-empty"><div class="spinning">' + esc(L('正在加载 AP SSH 配置…', 'Loading AP SSH config…')) + '</div></div>';
		var reqSeq = (ctrl._apCfgSeq || 0) + 1;
		ctrl._apCfgSeq = reqSeq;
		if (typeof zrpc.callModuleRead !== 'function') {
			el.innerHTML = '<div class="zora-empty">' + esc(L('模块读取 RPC 不可用', 'module_read RPC unavailable')) + '</div>';
			return Promise.resolve();
		}
		var lanPromise = (typeof zrpc.callList === 'function') ? safeCall(zrpc.callList('0')) : Promise.resolve(null);
		return Promise.all([
			safeCall(zrpc.callModuleRead(MODULE_ID, 'ap_list', '{}')),
			safeCall(zrpc.callModuleRead(MODULE_ID, 'roaming_config_get', '{}')),
			safeCall(zrpc.callModuleRead(MODULE_ID, 'roaming_status', '{}')),
			lanPromise
		]).then(function(arr) {
			if (ctrl._destroyed || ctrl.section !== 'modules' || ctrl._apCfgSeq !== reqSeq || ctrl._activeModuleConfig !== MODULE_ID) return;
			var apRes = arr[0], roamCfgRaw = arr[1], roamStRaw = arr[2], lanRaw = arr[3];
			var apData = (apRes && apRes.success !== false && apRes.data && typeof apRes.data === 'object') ? apRes.data : { aps: [], fixture_mode: false, error: responseError(apRes, '') };
			var roamCfgRes = unwrapModuleRes(roamCfgRaw);
			var roamStRes = unwrapModuleRes(roamStRaw);
			var rawCfg = (roamCfgRes && roamCfgRes.config) || (roamStRes && roamStRes.config) || null;
			ctrl._apConfigData = {
				aps: asArray(apData.aps),
				fixture_mode: !!apData.fixture_mode,
				error: apData.error || '',
				roamingSupported: !!(roamCfgRes || roamStRes),
				roamingConfig: normalizeRoamingConfig(rawCfg),
				roamingStatus: roamStRes,
				lanDevices: normalizeLanMacDevices(lanRaw, ctrl)
			};
			self.paintConfigCard(ctrl, el, ctrl._apConfigData);
			try { el.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch (e) {}
		});
	},

	paintConfigCard: function(ctrl, card, dataInput) {
		var self = this, el = card || gEl('zora-ap-set-card');
		if (!el || (ctrl && (ctrl._destroyed || ctrl.section !== 'modules'))) return;
		var d = dataInput || (ctrl && ctrl._apConfigData) || {};
		var aps = asArray(d.aps), fixture = !!d.fixture_mode;
		var activeTab = (ctrl && ctrl._apCfgTab === 'roaming') ? 'roaming' : 'nodes';
		var modeBadge = fixture
			? statusPillHtml('is-warn', L('演示数据', 'Fixture Mode'))
			: statusPillHtml('is-ok', L('实时 SSH', 'Live SSH'));

		el.innerHTML =
			'<div class="card-head">' +
				'<div style="min-width:0;flex:1;">' +
					'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
						'<h2 class="card-title">' + esc(L('无线 AP (SSH)', 'AP SSH')) + '</h2>' +
						modeBadge +
						'<span class="z-tag is-mono">' + esc(aps.length + ' AP' + (aps.length === 1 ? '' : 's')) + '</span>' +
					'</div>' +
					'<p class="zora-card-desc">' + esc(L('配置 AP 节点采集与多 AP 漫游策略；运行状态请在首页「无线」卡片查看', 'Configure AP SSH targets and multi-AP roaming policy; view live telemetry in Overview APs')) + '</p>' +
				'</div>' +
				'<div class="zora-btn-row"><button type="button" class="btn-ghost is-sm" id="zora-ap-set-close">' + esc(L('收起', 'Close')) + '</button></div>' +
			'</div>' +
			'<div style="margin-bottom:12px;">' +
				'<div class="seg-control" id="zora-ap-cfg-tabs" role="tablist">' +
					'<button type="button" class="seg-btn' + (activeTab === 'nodes' ? ' is-active' : '') + '" role="tab" aria-selected="' + (activeTab === 'nodes' ? 'true' : 'false') + '" data-ap-cfg-tab="nodes">' + esc(L('AP 节点', 'AP Nodes')) + '</button>' +
					'<button type="button" class="seg-btn' + (activeTab === 'roaming' ? ' is-active' : '') + '" role="tab" aria-selected="' + (activeTab === 'roaming' ? 'true' : 'false') + '" data-ap-cfg-tab="roaming">' + esc(L('漫游策略', 'Roaming Policy')) + '</button>' +
				'</div>' +
			'</div>' +
			'<div id="zora-ap-cfg-panel"></div>';

		var tabBar = gEl('zora-ap-cfg-tabs');
		if (tabBar) {
			tabBar.querySelectorAll('[data-ap-cfg-tab]').forEach(function(tb) {
				tb.addEventListener('click', function() {
					var nextTab = tb.getAttribute('data-ap-cfg-tab') === 'roaming' ? 'roaming' : 'nodes';
					if (ctrl) ctrl._apCfgTab = nextTab;
					self.paintConfigCard(ctrl, el, d);
				});
			});
		}

		var panel = gEl('zora-ap-cfg-panel');
		if (!panel) return;
		if (activeTab === 'roaming') {
			this._paintRoamingTab(ctrl, el, panel, d);
		} else {
			this._paintNodesTab(ctrl, el, panel, d);
		}
	},

	_paintNodesTab: function(ctrl, el, panel, d) {
		var self = this, aps = asArray(d.aps), fixture = !!d.fixture_mode;
		var rowsHtml = aps.length ? aps.map(function(ap) {
			var id = String(ap.id || ''), name = String(ap.name || id), host = String(ap.host || '');
			var port = ap.port != null ? String(ap.port) : '22', user = String(ap.user || 'root'), driver = String(ap.driver || 'auto');
			return '<div class="zora-compact-row">' +
				'<div class="zora-compact-main">' +
					'<strong style="font-size:var(--fs-base);">' + esc(name) + '</strong>' +
					'<span class="z-tag is-mono">' + esc(id) + '</span>' +
					'<span class="z-tag is-mono">' + esc(driver) + '</span>' +
					(ap.key_configured ? statusPillHtml('is-ok', L('已配私钥', 'Key Set')) : '') +
					(ap.allow_legacy_ssh_rsa ? '<span class="z-tag is-mono">ssh-rsa</span>' : '') +
					'<span class="zora-muted-note mono" style="font-size:var(--fs-xs);">' + esc(user + '@' + host + ':' + port) + '</span>' +
				'</div>' +
				'<div class="zora-btn-row">' +
					'<button type="button" class="btn-ghost is-sm" data-ap-edit="' + esc(id) + '">' + esc(L('编辑', 'Edit')) + '</button>' +
					'<button type="button" class="btn-ghost is-sm is-danger-txt" data-ap-del="' + esc(id) + '">' + esc(L('移除', 'Remove')) + '</button>' +
				'</div>' +
			'</div>';
		}).join('') : '<div class="zora-muted-note">' + esc(L('尚未配置 AP，请在下方添加', 'No AP configured yet — add one below')) + '</div>';

		panel.innerHTML =
			'<div class="zora-set-stack" style="gap:12px;">' +
				(fixture ? '<div class="zora-muted-note">' + esc(L('当前模块以演示模式启动（--fixture-dir），保存实机 AP 后需切换到 SSH 模式生效', 'Module is running in fixture mode (--fixture-dir); live SSH polling activates once switched off fixtures')) + '</div>' : '') +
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
		panel.querySelectorAll('[data-ap-edit]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var targetId = btn.getAttribute('data-ap-edit');
				for (var i = 0; i < aps.length; i++) if (String(aps[i].id) === targetId) { fillForm(aps[i]); break; }
			});
		});
		panel.querySelectorAll('[data-ap-del]').forEach(function(btn) {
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
	},

	_paintRoamingTab: function(ctrl, el, panel, d) {
		var self = this;
		var aps = asArray(d.aps);
		var cfg = normalizeRoamingConfig(d.roamingConfig);
		var st = (d.roamingStatus && typeof d.roamingStatus === 'object') ? d.roamingStatus : {};
		var readiness = (st.readiness && typeof st.readiness === 'object') ? st.readiness : {};
		var lanDevs = asArray(d.lanDevices);
		var devByMac = Object.create(null);
		lanDevs.forEach(function(dev) { if (dev && dev.mac) devByMac[dev.mac] = dev; });
		var wlPicker = {
			devices: lanDevs,
			devByMac: devByMac,
			selected: cfg.whitelist_macs.slice(),
			filter: ''
		};
		el._apWlPicker = wlPicker;
		var activePreset = cfg.preset || detectRoamingPreset(cfg.min_rssi_5g, cfg.min_rssi_24g);

		var switchRow = function(id, checked, title, desc) {
			return '<div class="switch-row">' +
				'<div class="switch-info" style="min-width:0;flex:1;">' +
					'<span class="switch-title">' + esc(title) + '</span>' +
					'<span class="switch-desc">' + esc(desc) + '</span>' +
				'</div>' +
				'<button type="button" class="zora-switch" id="' + esc(id) + '" role="switch" aria-checked="' + String(!!checked) + '"></button>' +
			'</div>';
		};

		var perApHtml = aps.length ? (
			'<div class="zora-set-stack" style="gap:6px;">' +
				'<span class="zora-field-label" style="margin:0;">' + esc(L('单 AP 阈值覆盖（可选，留空沿用全局）', 'Per-AP Threshold Overrides (optional, blank uses global)')) + '</span>' +
				'<div class="zora-list-stack">' +
				aps.map(function(ap) {
					var ovAp = (cfg.per_ap_thresholds && cfg.per_ap_thresholds[ap.id]) || {};
					var v5 = (ovAp.min_rssi_5g != null) ? String(ovAp.min_rssi_5g) : '';
					var v24 = (ovAp.min_rssi_24g != null) ? String(ovAp.min_rssi_24g) : '';
					return '<div class="zora-compact-row" style="gap:8px;">' +
						'<div class="zora-compact-main" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;">' +
							'<strong style="font-size:var(--fs-base);">' + esc(ap.name || ap.id) + '</strong>' +
							'<span class="z-tag is-mono">' + esc(ap.id) + '</span>' +
						'</div>' +
						'<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' +
							'<input type="number" class="zora-input mono tabular" style="width:96px;" min="-95" max="-45" data-rm-ap-5g="' + esc(ap.id) + '" value="' + esc(v5) + '" placeholder="' + esc('5G: ' + cfg.min_rssi_5g) + '" aria-label="' + esc((ap.name || ap.id) + ' 5G') + '">' +
							'<input type="number" class="zora-input mono tabular" style="width:96px;" min="-95" max="-45" data-rm-ap-24g="' + esc(ap.id) + '" value="' + esc(v24) + '" placeholder="' + esc('2.4G: ' + cfg.min_rssi_24g) + '" aria-label="' + esc((ap.name || ap.id) + ' 2.4G') + '">' +
						'</div>' +
					'</div>';
				}).join('') +
				'</div>' +
			'</div>'
		) : '';

		var selLen = wlPicker.selected.length;
		var presetItems = [
			{ k: 'aggressive', l: L('激进 (-70/-76)', 'Aggressive (-70/-76)') },
			{ k: 'balanced', l: L('均衡 (-75/-80)', 'Balanced (-75/-80)') },
			{ k: 'conservative', l: L('保守 (-80/-85)', 'Conservative (-80/-85)') },
			{ k: 'custom', l: L('自定义', 'Custom') }
		];

		panel.innerHTML =
			'<div class="zora-set-stack" style="gap:14px;">' +
				(!d.roamingSupported ? ('<div class="z-empty is-inline">' + esc(L('当前 AP 模块尚未启用漫游 RPC，升级模块后即可保存并生效', 'Running AP module does not expose roaming RPC yet — upgrade module to save')) + '</div>') : '') +

				'<section class="zora-set-stack" style="gap:8px;">' +
					switchRow('zora-rm-active', cfg.active_steering_enabled,
						L('允许主动漫游引导', 'Allow Active Steering'),
						L('默认关闭；手动引导、弱信号自动漫游与 11k 邻居表同步均需先开启此总开关', 'Off by default; required for manual steer, auto-roam, and 11k neighbor sync')) +
					switchRow('zora-rm-auto', cfg.auto_steer_enabled,
						L('开启弱信号自动漫游', 'Auto Min-RSSI Roaming'),
						L('终端连续低于阈值且冷却结束后自动触发漫游引导', 'Automatically steer clients staying below RSSI threshold after cooldown')) +
					switchRow('zora-rm-single-guard', cfg.single_ap_guard,
						L('单 AP 自动保护', 'Single-AP Safety Guard'),
						L('在线 AP 少于 2 台时自动暂停踢线引导，防止无线终端断连', 'Prevent auto-kicking clients when fewer than 2 APs are online')) +
					switchRow('zora-rm-band5g', cfg.band_steering_5g,
						L('5G 优先频段引导', '5G Band Steering'),
						L('当双频终端停留在强信号 2.4GHz 时温和引导回到 5GHz', 'Guide dual-band clients stuck on strong 2.4GHz back to 5GHz')) +
				'</section>' +

				'<section class="zora-set-stack" style="gap:10px;">' +
					'<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">' +
						'<span class="zora-field-label" style="margin:0;">' + esc(L('RSSI 阈值预设与微调', 'Min-RSSI Presets & Fine Tuning')) + '</span>' +
						'<div class="seg-control" id="zora-rm-presets">' +
							presetItems.map(function(p) {
								return '<button type="button" class="seg-btn' + (activePreset === p.k ? ' is-active' : '') + '" data-rm-preset="' + esc(p.k) + '">' + esc(p.l) + '</button>';
							}).join('') +
						'</div>' +
					'</div>' +
					'<div class="zora-form-grid-3">' +
						'<label class="zora-field"><span>' + esc(L('5GHz 阈值 (dBm)', '5GHz Min RSSI (dBm)')) + '</span><input type="number" class="zora-input mono tabular" id="zora-rm-5g" min="-95" max="-45" value="' + esc(String(cfg.min_rssi_5g)) + '"></label>' +
						'<label class="zora-field"><span>' + esc(L('2.4GHz 阈值 (dBm)', '2.4GHz Min RSSI (dBm)')) + '</span><input type="number" class="zora-input mono tabular" id="zora-rm-24g" min="-95" max="-45" value="' + esc(String(cfg.min_rssi_24g)) + '"></label>' +
						'<label class="zora-field"><span>' + esc(L('6GHz 阈值 (dBm)', '6GHz Min RSSI (dBm)')) + '</span><input type="number" class="zora-input mono tabular" id="zora-rm-6g" min="-95" max="-45" value="' + esc(String(cfg.min_rssi_6g)) + '"></label>' +
					'</div>' +
					perApHtml +
				'</section>' +

				'<section class="zora-set-stack" style="gap:10px;">' +
					'<span class="zora-field-label" style="margin:0;">' + esc(L('防乒乓与协议选项', 'Anti-Ping-Pong & Protocol Options')) + '</span>' +
					'<div class="zora-form-grid-2">' +
						'<label class="zora-field"><span>' + esc(L('连续弱信号次数 (1–10)', 'Consecutive Weak Samples (1–10)')) + '</span><input type="number" class="zora-input mono tabular" id="zora-rm-samples" min="1" max="10" value="' + esc(String(cfg.consecutive_samples)) + '"></label>' +
						'<label class="zora-field"><span>' + esc(L('同设备冷却时间 (秒)', 'Per-Client Cooldown (sec)')) + '</span><input type="number" class="zora-input mono tabular" id="zora-rm-cooldown" min="30" max="3600" value="' + esc(String(cfg.cooldown_sec)) + '"></label>' +
						'<label class="zora-field"><span>' + esc(L('回弹保护窗口 (秒)', 'Bounce Protection Window (sec)')) + '</span><input type="number" class="zora-input mono tabular" id="zora-rm-bounce" min="15" max="300" value="' + esc(String(cfg.bounce_window_sec)) + '"></label>' +
						'<label class="zora-field"><span>' + esc(L('后台采样周期 (秒)', 'Background Poll Interval (sec)')) + '</span><input type="number" class="zora-input mono tabular" id="zora-rm-poll" min="5" max="120" value="' + esc(String(cfg.poll_sec)) + '"></label>' +
					'</div>' +
					switchRow('zora-rm-prefer-11v', cfg.prefer_11v,
						L('优先 802.11v 优雅切换', 'Prefer 802.11v BTM'),
						L('优先发送 BTM Request 由终端平滑切换到推荐 AP', 'Send BTM Request first so clients transition smoothly to target AP')) +
					switchRow('zora-rm-kick', cfg.allow_kick_fallback,
						L('11v 不可用时允许踢线兜底', 'Allow Disassoc Fallback'),
						L('仅在客户端不支持 802.11v 时短时断开促使其重新选网', 'Fall back to disassoc only when the client lacks 802.11v support')) +
					switchRow('zora-rm-sync11k', cfg.auto_sync_11k,
						L('多 AP 自动同步 11k 邻居表', 'Auto-Sync 11k Neighbor Reports'),
						L('自动汇总各 AP BSSID 与信道信息并同步邻居表', 'Automatically exchange BSSID and channel reports across APs')) +
				'</section>' +

				'<section class="zora-field" style="gap:8px;width:100%;min-width:0;">' +
					'<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;min-width:0;">' +
						'<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;">' +
							'<span>' + esc(L('免引导白名单（按 MAC）', 'Never-Steer Whitelist (MAC)')) + '</span>' +
							'<span class="badge-pill is-xs mono tabular" id="zora-rm-wl-count"' + (selLen ? '' : ' hidden') + '>' + esc(selLen + ' / ' + MAX_WHITELIST_MACS) + '</span>' +
						'</div>' +
						'<button type="button" class="btn-ghost is-xs" id="zora-rm-wl-clear"' + (selLen ? '' : ' hidden disabled') + '>' + esc(L('清空', 'Clear')) + '</button>' +
					'</div>' +
					'<div class="zora-chip-list zora-ag-sel-chips" id="zora-rm-wl-chips">' + renderWlChipsHtml(wlPicker) + '</div>' +
					'<div class="zora-ag-editor">' +
						'<div style="display:flex;gap:6px;align-items:center;min-width:0;">' +
							'<input type="text" class="zora-input" id="zora-rm-wl-filter" autocomplete="off" style="flex:1 1 auto;min-width:0;" placeholder="' + esc(L('搜索设备名 / IP / MAC，亦可输入 aa:bb:cc:dd:ee:ff 回车添加…', 'Search name / IP / MAC, or type aa:bb:cc:dd:ee:ff and press Enter…')) + '" aria-label="' + esc(L('搜索局域网设备或输入 MAC', 'Search LAN devices or enter MAC')) + '">' +
							'<button type="button" class="btn-ghost" id="zora-rm-wl-add" style="flex-shrink:0;">' + esc(L('添加', 'Add')) + '</button>' +
						'</div>' +
						'<div class="zora-ag-pool" id="zora-rm-wl-pool" style="max-height:156px;">' + renderWlPoolHtml(wlPicker) + '</div>' +
					'</div>' +
				'</section>' +

				'<section class="zora-set-stack" style="gap:8px;">' +
					'<span class="zora-field-label" style="margin:0;">' + esc(L('协议就绪体检（802.11k / v / r）', 'Protocol Readiness (802.11k / v / r)')) + '</span>' +
					'<div class="zora-list-stack" id="zora-rm-readiness-box">' + renderReadinessRowsHtml(readiness) + '</div>' +
					'<div class="zora-btn-row" style="flex-wrap:wrap;">' +
						'<button type="button" class="btn-tactile is-primary" id="zora-rm-save">' + esc(L('保存漫游策略', 'Save Roaming Policy')) + '</button>' +
						'<button type="button" class="btn-ghost" id="zora-rm-probe">' + esc(L('重新体检 11k/v/r', 'Probe 11k/v/r')) + '</button>' +
						'<button type="button" class="btn-ghost" id="zora-rm-sync-btn">' + esc(L('同步 11k 邻居表', 'Sync 11k Neighbors')) + '</button>' +
						'<button type="button" class="btn-ghost is-danger-txt" id="zora-rm-clear-events">' + esc(L('清空漫游日志', 'Clear Roaming Logs')) + '</button>' +
					'</div>' +
				'</section>' +
			'</div>';

		var bindSwitch = function(id) {
			var sw = gEl(id);
			if (!sw) return null;
			sw.addEventListener('click', function() {
				sw.setAttribute('aria-checked', String(sw.getAttribute('aria-checked') !== 'true'));
			});
			return sw;
		};
		['zora-rm-active', 'zora-rm-auto', 'zora-rm-single-guard', 'zora-rm-band5g', 'zora-rm-prefer-11v', 'zora-rm-kick', 'zora-rm-sync11k'].forEach(bindSwitch);

		var in5 = gEl('zora-rm-5g'), in24 = gEl('zora-rm-24g'), in6 = gEl('zora-rm-6g');
		var presetWrap = gEl('zora-rm-presets');
		var syncPerApPlaceholders = function() {
			var v5 = in5 ? String(in5.value || '').trim() : String(cfg.min_rssi_5g);
			var v24 = in24 ? String(in24.value || '').trim() : String(cfg.min_rssi_24g);
			panel.querySelectorAll('[data-rm-ap-5g]').forEach(function(inp) { inp.placeholder = '5G: ' + v5; });
			panel.querySelectorAll('[data-rm-ap-24g]').forEach(function(inp) { inp.placeholder = '2.4G: ' + v24; });
		};
		var setActivePreset = function(key) {
			activePreset = key;
			if (!presetWrap) return;
			presetWrap.querySelectorAll('[data-rm-preset]').forEach(function(b) {
				b.classList.toggle('is-active', b.getAttribute('data-rm-preset') === key);
			});
		};
		if (presetWrap) {
			presetWrap.querySelectorAll('[data-rm-preset]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var key = btn.getAttribute('data-rm-preset') || 'custom';
					setActivePreset(key);
					var p = ROAMING_PRESETS[key];
					if (p) {
						if (in5) in5.value = String(p.min_rssi_5g);
						if (in24) in24.value = String(p.min_rssi_24g);
						if (in6) in6.value = String(p.min_rssi_6g);
						syncPerApPlaceholders();
					}
				});
			});
		}
		[in5, in24, in6].forEach(function(inp) {
			if (!inp) return;
			inp.addEventListener('input', function() {
				setActivePreset('custom');
				syncPerApPlaceholders();
			});
		});

		var selChipsEl = gEl('zora-rm-wl-chips');
		var selCountEl = gEl('zora-rm-wl-count');
		var selClearBtn = gEl('zora-rm-wl-clear');
		var devFilterEl = gEl('zora-rm-wl-filter');
		var devAddBtn = gEl('zora-rm-wl-add');
		var devPoolEl = gEl('zora-rm-wl-pool');

		var paintWlHeaderAndChips = function() {
			var p = el._apWlPicker;
			if (!p) return;
			var cnt = p.selected.length;
			if (selCountEl) {
				selCountEl.textContent = cnt + ' / ' + MAX_WHITELIST_MACS;
				selCountEl.hidden = cnt === 0;
			}
			if (selClearBtn) {
				selClearBtn.hidden = cnt === 0;
				selClearBtn.disabled = cnt === 0;
			}
			if (selChipsEl) selChipsEl.innerHTML = renderWlChipsHtml(p);
		};
		var paintWlPool = function() {
			var p = el._apWlPicker;
			if (!p || !devPoolEl) return;
			devPoolEl.innerHTML = renderWlPoolHtml(p);
		};
		var paintWlAll = function() { paintWlHeaderAndChips(); paintWlPool(); };

		var addManualMacsFromFilter = function() {
			var p = el._apWlPicker;
			if (!p || !devFilterEl) return;
			var raw = String(devFilterEl.value || '').trim();
			if (!raw) return;
			var parsed = parseManualMacInput(raw);
			if (parsed.invalid.length > 0 || !parsed.valid.length) {
				toast(L('请输入有效的 MAC 地址：', 'Enter a valid MAC address: ') + (parsed.invalid[0] || raw), 'danger');
				return;
			}
			var existing = Object.create(null);
			for (var i = 0; i < p.selected.length; i++) existing[p.selected[i]] = true;
			var toAdd = [];
			for (var j = 0; j < parsed.valid.length; j++) {
				if (!existing[parsed.valid[j]]) toAdd.push(parsed.valid[j]);
			}
			if (!toAdd.length) {
				toast(L('该 MAC 已在白名单中', 'MAC is already whitelisted'), 'info');
				devFilterEl.value = '';
				p.filter = '';
				paintWlPool();
				return;
			}
			if (p.selected.length + toAdd.length > MAX_WHITELIST_MACS) {
				toast(L('最多可添加 ' + MAX_WHITELIST_MACS + ' 个白名单 MAC', 'At most ' + MAX_WHITELIST_MACS + ' whitelisted MACs allowed'), 'warn');
				return;
			}
			for (var k = 0; k < toAdd.length; k++) p.selected.push(toAdd[k]);
			devFilterEl.value = '';
			p.filter = '';
			paintWlAll();
		};

		if (selClearBtn) {
			selClearBtn.addEventListener('click', function() {
				var p = el._apWlPicker;
				if (!p || !p.selected.length) return;
				p.selected = [];
				paintWlAll();
			});
		}
		if (selChipsEl) {
			selChipsEl.addEventListener('click', function(ev) {
				var t = ev && ev.target;
				var rmBtn = (t && t.closest) ? t.closest('[data-rm-wl-remove-mac]') : null;
				if (!rmBtn || !el._apWlPicker) return;
				var mac = normalizeMac(rmBtn.getAttribute('data-rm-wl-remove-mac'));
				if (!mac) return;
				el._apWlPicker.selected = el._apWlPicker.selected.filter(function(x) { return x !== mac; });
				paintWlAll();
			});
		}
		if (devFilterEl) {
			devFilterEl.addEventListener('input', function() {
				if (!el._apWlPicker) return;
				el._apWlPicker.filter = String(devFilterEl.value || '');
				paintWlPool();
			});
			devFilterEl.addEventListener('keydown', function(ev) {
				if (!ev || ev.key !== 'Enter') return;
				ev.preventDefault();
				addManualMacsFromFilter();
			});
		}
		if (devAddBtn) {
			devAddBtn.addEventListener('click', function() { addManualMacsFromFilter(); });
		}
		if (devPoolEl) {
			devPoolEl.addEventListener('click', function(ev) {
				var t = ev && ev.target;
				var pillBtn = (t && t.closest) ? t.closest('[data-rm-wl-toggle-mac]') : null;
				if (!pillBtn || !el._apWlPicker) return;
				var mac = normalizeMac(pillBtn.getAttribute('data-rm-wl-toggle-mac'));
				if (!mac) return;
				var p = el._apWlPicker;
				var idx = p.selected.indexOf(mac);
				if (idx >= 0) {
					p.selected.splice(idx, 1);
				} else {
					if (p.selected.length >= MAX_WHITELIST_MACS) {
						toast(L('最多可添加 ' + MAX_WHITELIST_MACS + ' 个白名单 MAC', 'At most ' + MAX_WHITELIST_MACS + ' whitelisted MACs allowed'), 'warn');
						return;
					}
					p.selected.push(mac);
				}
				paintWlAll();
			});
		}

		var saveRmBtn = gEl('zora-rm-save');
		if (saveRmBtn) {
			saveRmBtn.addEventListener('click', function() {
				if (typeof zrpc.callModuleWrite !== 'function') { toast(L('模块写入 RPC 不可用', 'module_write RPC unavailable'), 'warn'); return; }
				var getSw = function(id) { var s = gEl(id); return !!(s && s.getAttribute('aria-checked') === 'true'); };
				var readInt = function(id, min, max, label) {
					var f = gEl(id);
					var n = Number(f ? String(f.value || '').trim() : '');
					if (!isFinite(n) || n < min || n > max) {
						toast(label + L(' 需在 ', ' must be between ') + min + '–' + max, 'warn');
						return null;
					}
					return Math.round(n);
				};
				var r5 = readInt('zora-rm-5g', -95, -45, '5GHz RSSI'); if (r5 == null) return;
				var r24 = readInt('zora-rm-24g', -95, -45, '2.4GHz RSSI'); if (r24 == null) return;
				var r6 = readInt('zora-rm-6g', -95, -45, '6GHz RSSI'); if (r6 == null) return;
				var samples = readInt('zora-rm-samples', 1, 10, L('连续弱信号次数', 'Consecutive samples')); if (samples == null) return;
				var cooldown = readInt('zora-rm-cooldown', 30, 3600, L('冷却时间', 'Cooldown')); if (cooldown == null) return;
				var bounce = readInt('zora-rm-bounce', 15, 300, L('回弹保护窗口', 'Bounce window')); if (bounce == null) return;
				var pollSec = readInt('zora-rm-poll', 5, 120, L('采样周期', 'Poll interval')); if (pollSec == null) return;

				var perApOverrides = {};
				var badOverride = false;
				aps.forEach(function(ap) {
					if (badOverride) return;
					var f5 = panel.querySelector('[data-rm-ap-5g="' + ap.id + '"]');
					var f24 = panel.querySelector('[data-rm-ap-24g="' + ap.id + '"]');
					var s5 = f5 ? String(f5.value || '').trim() : '';
					var s24 = f24 ? String(f24.value || '').trim() : '';
					var ent = {};
					if (s5 !== '') {
						var n5 = Number(s5);
						if (!isFinite(n5) || n5 < -95 || n5 > -45) { toast((ap.name || ap.id) + ' 5G RSSI (-95–-45)', 'warn'); badOverride = true; return; }
						ent.min_rssi_5g = Math.round(n5);
					}
					if (s24 !== '') {
						var n24 = Number(s24);
						if (!isFinite(n24) || n24 < -95 || n24 > -45) { toast((ap.name || ap.id) + ' 2.4G RSSI (-95–-45)', 'warn'); badOverride = true; return; }
						ent.min_rssi_24g = Math.round(n24);
					}
					if (Object.keys(ent).length) perApOverrides[ap.id] = ent;
				});
				if (badOverride) return;

				var payload = {
					active_steering_enabled: getSw('zora-rm-active'),
					auto_steer_enabled: getSw('zora-rm-auto'),
					single_ap_guard: getSw('zora-rm-single-guard'),
					band_steering_5g: getSw('zora-rm-band5g'),
					preset: activePreset,
					min_rssi_5g: r5,
					min_rssi_24g: r24,
					min_rssi_6g: r6,
					per_ap_thresholds: perApOverrides,
					consecutive_samples: samples,
					cooldown_sec: cooldown,
					bounce_window_sec: bounce,
					poll_sec: pollSec,
					prefer_11v: getSw('zora-rm-prefer-11v'),
					allow_kick_fallback: getSw('zora-rm-kick'),
					auto_sync_11k: getSw('zora-rm-sync11k'),
					whitelist_macs: (el._apWlPicker && Array.isArray(el._apWlPicker.selected)) ? el._apWlPicker.selected.slice() : []
				};
				saveRmBtn.disabled = true;
				Promise.resolve(zrpc.callModuleWrite(MODULE_ID, 'roaming_config_set', JSON.stringify(payload))).then(function(res) {
					if (res && (res.success === false || res.ok === false || (res.data && res.data.ok === false))) {
						throw new Error(responseError(res, L('保存漫游策略失败', 'Failed to save roaming policy')));
					}
					var body = unwrapModuleRes(res);
					if (ctrl && ctrl._apConfigData) {
						ctrl._apConfigData.roamingConfig = normalizeRoamingConfig((body && body.config) || payload);
						ctrl._apConfigData.roamingSupported = true;
					}
					toast(L('漫游策略已保存', 'Roaming policy saved'), 'ok');
				}).catch(function(err) {
					toast(L('保存漫游策略失败: ', 'Save roaming policy failed: ') + ((err && err.message) || ''), 'danger');
				}).finally(function() { if (saveRmBtn) saveRmBtn.disabled = false; });
			});
		}

		var probeBtn = gEl('zora-rm-probe');
		if (probeBtn) {
			probeBtn.addEventListener('click', function() {
				if (typeof zrpc.callModuleRead !== 'function') { toast(L('模块读取 RPC 不可用', 'module_read RPC unavailable'), 'warn'); return; }
				probeBtn.disabled = true;
				Promise.resolve(zrpc.callModuleRead(MODULE_ID, 'roaming_probe', '{}')).then(function(res) {
					if (res && (res.success === false || res.ok === false || (res.data && res.data.ok === false))) {
						throw new Error(responseError(res, L('体检失败', 'Probe failed')));
					}
					var body = unwrapModuleRes(res) || {};
					var nextRd = body.readiness || body;
					if (ctrl && ctrl._apConfigData) {
						if (!ctrl._apConfigData.roamingStatus) ctrl._apConfigData.roamingStatus = {};
						ctrl._apConfigData.roamingStatus.readiness = nextRd;
					}
					var rdBox = gEl('zora-rm-readiness-box');
					if (rdBox) rdBox.innerHTML = renderReadinessRowsHtml(nextRd);
					toast(L('已完成 11k / 11v / 11r 体检', 'Completed 11k / 11v / 11r probe'), 'ok');
				}).catch(function(err) {
					toast(L('体检失败: ', 'Probe failed: ') + ((err && err.message) || ''), 'danger');
				}).finally(function() { if (probeBtn) probeBtn.disabled = false; });
			});
		}

		var syncBtn = gEl('zora-rm-sync-btn');
		if (syncBtn) {
			syncBtn.addEventListener('click', function() {
				if (typeof zrpc.callModuleWrite !== 'function') { toast(L('模块写入 RPC 不可用', 'module_write RPC unavailable'), 'warn'); return; }
				syncBtn.disabled = true;
				Promise.resolve(zrpc.callModuleWrite(MODULE_ID, 'roaming_sync_neighbors', '{}')).then(function(res) {
					if (res && (res.success === false || res.ok === false || (res.data && res.data.ok === false))) {
						throw new Error(responseError(res, L('同步邻居表失败', 'Neighbor sync failed')));
					}
					var body = unwrapModuleRes(res) || {};
					var cnt = Number(body.synced_count || 0);
					var errs = asArray(body.errors).filter(Boolean);
					if (errs.length) {
						toast(L('邻居表部分同步 (' + cnt + ')：', 'Partial sync (' + cnt + '): ') + errs[0], 'warn');
					} else {
						toast(L('已同步 ' + cnt + ' 条 11k 邻居表记录', 'Synced ' + cnt + ' 11k neighbor entries'), 'ok');
					}
				}).catch(function(err) {
					toast(L('同步邻居表失败: ', 'Neighbor sync failed: ') + ((err && err.message) || ''), 'danger');
				}).finally(function() { if (syncBtn) syncBtn.disabled = false; });
			});
		}

		var clearEvBtn = gEl('zora-rm-clear-events');
		if (clearEvBtn) {
			clearEvBtn.addEventListener('click', function() {
				if (typeof zrpc.callModuleWrite !== 'function') { toast(L('模块写入 RPC 不可用', 'module_write RPC unavailable'), 'warn'); return; }
				zConfirm(L('确认清空所有漫游与重连日志？', 'Clear all roaming and reconnect logs?'), { title: L('清空漫游日志', 'Clear Roaming Logs'), confirmText: L('清空', 'Clear'), danger: true }).then(function(ok) {
					if (!ok || (ctrl && (ctrl._destroyed || ctrl.section !== 'modules'))) return;
					clearEvBtn.disabled = true;
					return Promise.resolve(zrpc.callModuleWrite(MODULE_ID, 'roaming_events_clear', '{}')).then(function(res) {
						if (res && (res.success === false || res.ok === false || (res.data && res.data.ok === false))) {
							throw new Error(responseError(res, L('清空失败', 'Clear failed')));
						}
						if (ctrl && ctrl._apConfigData && ctrl._apConfigData.roamingStatus) {
							ctrl._apConfigData.roamingStatus.events = [];
							ctrl._apConfigData.roamingStatus.event_count = 0;
						}
						toast(L('已清空漫游日志', 'Cleared roaming logs'), 'ok');
					}).catch(function(err) {
						toast(L('清空日志失败: ', 'Clear logs failed: ') + ((err && err.message) || ''), 'danger');
					}).finally(function() { if (clearEvBtn) clearEvBtn.disabled = false; });
				});
			});
		}
	}
});
