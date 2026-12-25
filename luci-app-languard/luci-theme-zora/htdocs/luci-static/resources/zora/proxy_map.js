'use strict';
'require baseclass';
'require zora.rpc as zrpc';
'require zora.i18n as zi18n';

var esc = zrpc.esc;
var safeCall = zrpc.safeCall;
var fmtBytes = zrpc.fmtBytes;
var stripEmoji = zrpc.stripEmoji;
var toast = zrpc.toast;

var SVG_CHEVRON = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>';
var SVG_ZOOM_IN = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>';
var SVG_ZOOM_OUT = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="5" y1="12" x2="19" y2="12"/></svg>';
var SVG_BOX_ZOOM = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="2.5" stroke-dasharray="3.5 2.5"/><path d="M12 9v6M9 12h6"/></svg>';
var SVG_RESET_VIEW = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>';

var MAP_W = 800;
var MAP_H = 380;
var MAP_ASPECT = MAP_W / MAP_H;
var MIN_VP_W = 100;
var MAX_VP_W = 800;
var PRESET_GLOBAL = { x: 0, y: 0, w: 800, h: 380 };
var PRESET_APAC = { x: 475, y: 68, w: 320, h: 176 };
var VIEWBOX_GLOBAL = '0 0 800 380';
var VIEWBOX_APAC = '475 68 320 176';

function clampViewport(vp, preserveAspect) {
	var w = Number(vp && vp.w);
	if (!isFinite(w) || w <= 0) w = MAX_VP_W;
	w = Math.max(MIN_VP_W, Math.min(MAX_VP_W, w));
	var h;
	if (preserveAspect === false && vp && isFinite(Number(vp.h)) && Number(vp.h) > 0) {
		h = Math.max(MIN_VP_W / MAP_ASPECT, Math.min(MAP_H, Number(vp.h)));
	} else {
		h = w / MAP_ASPECT;
	}
	var x = Number(vp && vp.x);
	var y = Number(vp && vp.y);
	if (!isFinite(x)) x = 0;
	if (!isFinite(y)) y = 0;
	x = Math.max(0, Math.min(MAP_W - w, x));
	y = Math.max(0, Math.min(MAP_H - h, y));
	return {
		x: Math.round(x * 100) / 100,
		y: Math.round(y * 100) / 100,
		w: Math.round(w * 100) / 100,
		h: Math.round(h * 100) / 100
	};
}

function formatViewBox(vp) {
	return vp.x.toFixed(2) + ' ' + vp.y.toFixed(2) + ' ' + vp.w.toFixed(2) + ' ' + vp.h.toFixed(2);
}

function viewportScale(vp) {
	var w = (vp && isFinite(vp.w) && vp.w > 0) ? vp.w : MAX_VP_W;
	return Math.max(0.18, Math.min(1, w / MAX_VP_W));
}

function screenToSvg(svg, clientX, clientY) {
	if (!svg) return null;
	var ctm = svg.getScreenCTM && svg.getScreenCTM();
	if (ctm && typeof ctm.inverse === 'function' && typeof svg.createSVGPoint === 'function') {
		try {
			var pt = svg.createSVGPoint();
			pt.x = clientX;
			pt.y = clientY;
			var inv = pt.matrixTransform(ctm.inverse());
			if (isFinite(inv.x) && isFinite(inv.y)) {
				return { x: inv.x, y: inv.y };
			}
		} catch (e) {}
	}
	var rect = svg.getBoundingClientRect();
	var vb = svg.viewBox && svg.viewBox.baseVal;
	if (!rect.width || !rect.height || !vb || !vb.width || !vb.height) return null;
	var scale = Math.min(rect.width / vb.width, rect.height / vb.height);
	var drawW = vb.width * scale;
	var drawH = vb.height * scale;
	var offX = rect.left + (rect.width - drawW) / 2;
	var offY = rect.top + (rect.height - drawH) / 2;
	return {
		x: vb.x + (clientX - offX) / scale,
		y: vb.y + (clientY - offY) / scale
	};
}

function prefersReducedMotion() {
	try {
		return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
	} catch (e) {
		return false;
	}
}

function asArr(v) {
	return Array.isArray(v) ? v : [];
}

function byId(ov, id) {
	if (ov && typeof ov.byId === 'function') return ov.byId(id);
	return document.getElementById(id);
}

function copyText(txt, label) {
	if (!txt) return;
	if (navigator.clipboard && navigator.clipboard.writeText) {
		navigator.clipboard.writeText(txt).then(function() {
			toast(zi18n.t('common.copy_item', { name: label || txt }), 'ok');
		}).catch(function() {
			fallbackCopy(txt, label);
		});
	} else {
		fallbackCopy(txt, label);
	}
}

function fallbackCopy(txt, label) {
	try {
		var ta = document.createElement('textarea');
		ta.value = txt;
		ta.style.position = 'fixed';
		ta.style.opacity = '0';
		document.body.appendChild(ta);
		ta.select();
		document.execCommand('copy');
		document.body.removeChild(ta);
		toast(zi18n.t('common.copy_item', { name: label || txt }), 'ok');
	} catch (e) {
		toast(zi18n.isEn() ? 'Copy failed, please copy manually' : '复制失败，请手动选中复制', 'warn');
	}
}

function maskIp(ip) {
	var s = String(ip || '').trim();
	if (!s) return '--';
	if (s.indexOf(':') >= 0) {
		var p6 = s.split(':');
		if (p6.length >= 3) return p6[0] + ':' + p6[1] + ':•••:' + p6[p6.length - 1];
		return s;
	}
	var p4 = s.split('.');
	if (p4.length === 4) return p4[0] + '.' + p4[1] + '.•••.' + p4[3];
	return s;
}

/* ==========================================================================
   1. PROJECTION & ACCURATE EMBEDDED WORLD LANDMASS GEOMETRY (ZERO CDN)
   ========================================================================== */
function projectLonLat(lon, lat) {
	var ln = Math.max(-180, Math.min(180, Number(lon) || 0));
	var lt = Math.max(-62, Math.min(78, Number(lat) || 0));
	var t = Math.abs(lt) / 90;
	var kx = 1 - 0.15 * t * t;
	var x = 400 + (ln / 180) * 386 * kx;
	var y = 12 + ((78 - lt) / 140) * 356;
	return [Math.round(x * 10) / 10, Math.round(y * 10) / 10];
}

var WORLD_POLYGONS = [
	// North America mainland
	[
		[-168, 66], [-164, 71], [-156, 71], [-141, 70], [-130, 70], [-115, 69], [-96, 70], [-82, 69],
		[-80, 62], [-94, 59], [-83, 52], [-77, 56], [-64, 60], [-56, 52], [-60, 46], [-67, 45],
		[-70, 42], [-75, 38], [-76, 35], [-81, 31], [-80, 25], [-82, 27], [-84, 30], [-90, 29],
		[-97, 26], [-96, 19], [-90, 21], [-87, 21], [-88, 16], [-83, 14], [-83, 10], [-78, 8],
		[-80, 7], [-85, 10], [-92, 14], [-105, 19], [-107, 24], [-110, 23], [-114, 31], [-110, 27],
		[-117, 32], [-122, 37], [-124, 42], [-124, 48], [-130, 54], [-138, 59], [-150, 60], [-162, 55],
		[-166, 60], [-162, 64]
	],
	// Greenland
	[
		[-72, 77], [-48, 78], [-20, 77], [-18, 71], [-24, 68], [-38, 65], [-44, 60], [-52, 64],
		[-54, 70], [-66, 75]
	],
	// Iceland
	[[-24, 66], [-14, 66], [-14, 64], [-22, 64]],
	// Cuba
	[[-85, 22], [-78, 22], [-74, 20], [-78, 20], [-83, 21]],
	// South America
	[
		[-78, 9], [-74, 11], [-68, 11], [-61, 10], [-52, 5], [-49, 0], [-41, -3], [-35, -6],
		[-38, -13], [-40, -21], [-48, -28], [-53, -34], [-58, -38], [-64, -41], [-67, -47], [-68, -54],
		[-74, -53], [-75, -46], [-72, -37], [-71, -30], [-70, -18], [-77, -12], [-81, -5], [-79, 2]
	],
	// Europe mainland
	[
		[-9, 37], [-9, 43], [-2, 44], [-5, 48], [2, 51], [8, 54], [8, 57], [11, 58],
		[5, 60], [6, 63], [14, 68], [22, 71], [30, 70], [33, 69], [42, 67], [55, 69],
		[60, 69], [60, 56], [52, 50], [45, 46], [39, 45], [34, 45], [30, 46], [28, 42],
		[26, 40], [23, 38], [22, 36], [20, 39], [16, 43], [14, 45], [16, 40], [18, 40],
		[15, 38], [12, 42], [9, 44], [5, 43], [3, 42], [0, 38], [-6, 36]
	],
	// Great Britain
	[[-5, 50], [-3, 52], [-5, 55], [-6, 58], [-2, 58], [-1, 54], [2, 52], [1, 51]],
	// Ireland
	[[-10, 52], [-9, 55], [-6, 55], [-6, 52], [-8, 51]],
	// Africa
	[
		[-6, 36], [10, 37], [12, 33], [24, 32], [32, 31], [35, 27], [40, 18], [43, 12],
		[51, 12], [49, 4], [41, -2], [40, -11], [35, -20], [32, -27], [26, -34], [18, -35],
		[15, -26], [12, -16], [12, -5], [9, 4], [3, 6], [-8, 5], [-14, 10], [-17, 15],
		[-16, 21], [-12, 28]
	],
	// Madagascar
	[[49, -12], [50, -16], [47, -25], [44, -24], [45, -16]],
	// Asia mainland
	[
		[26, 41], [36, 42], [41, 41], [44, 43], [48, 46], [53, 45], [58, 52], [60, 68],
		[72, 73], [90, 75], [105, 77], [125, 73], [145, 71], [168, 69], [178, 66], [170, 61],
		[162, 59], [157, 51], [154, 54], [142, 58], [138, 53], [141, 47], [135, 44], [130, 42],
		[129, 35], [126, 35], [126, 38], [124, 40], [120, 40], [122, 37], [120, 34], [122, 31],
		[120, 26], [116, 23], [114, 22], [110, 20], [108, 21], [109, 13], [105, 9], [101, 13],
		[104, 2], [103, 1], [100, 6], [98, 13], [96, 16], [93, 20], [88, 22], [82, 16],
		[78, 8], [73, 15], [70, 22], [66, 25], [58, 25], [56, 26], [50, 29], [56, 22],
		[60, 21], [53, 16], [44, 13], [39, 21], [35, 29], [35, 36], [28, 36]
	],
	// Japan (Honshu + Kyushu + Shikoku)
	[[130, 32], [132, 34], [136, 34], [140, 35], [141, 38], [141, 41], [139, 39], [137, 37], [132, 35], [130, 34]],
	// Japan (Hokkaido)
	[[140, 42], [142, 45], [145, 44], [144, 42]],
	// Taiwan
	[[120.2, 22.0], [121.4, 22.7], [121.9, 25.1], [121.1, 25.1], [120.1, 23.6]],
	// Sri Lanka
	[[80, 9.5], [81.8, 7.5], [80.6, 6.0], [79.8, 7.5]],
	// Philippines (Luzon + Mindanao)
	[[120, 18], [122, 18], [123, 14], [121, 13], [120, 15]],
	[[122, 8], [126, 9], [126, 6], [123, 6]],
	// Sumatra
	[[95, 5], [99, 3], [105, -2], [106, -6], [102, -4], [97, 1]],
	// Java
	[[106, -6], [114, -7], [114, -8.5], [106, -7.2]],
	// Borneo
	[[109, 1], [115, 5], [118, 6], [118, 1], [116, -3], [111, -3]],
	// Sulawesi
	[[119, 1], [125, 1], [123, -4], [120, -5], [119, -2]],
	// Australia
	[
		[114, -22], [122, -17], [130, -12], [136, -12], [136, -15], [141, -17], [142, -11], [146, -18],
		[153, -26], [151, -34], [147, -38], [140, -38], [135, -34], [129, -32], [122, -34], [115, -34],
		[114, -28]
	],
	// Tasmania
	[[145, -41], [148, -41], [147, -43], [145, -43]],
	// New Zealand (North + South)
	[[173, -35], [178, -38], [175, -41], [174, -39]],
	[[172, -41], [174, -42], [169, -46], [167, -45]]
];

function buildLandPath() {
	var parts = [];
	for (var i = 0; i < WORLD_POLYGONS.length; i++) {
		var poly = WORLD_POLYGONS[i];
		for (var j = 0; j < poly.length; j++) {
			var pt = projectLonLat(poly[j][0], poly[j][1]);
			parts.push((j === 0 ? 'M' : 'L') + pt[0] + ' ' + pt[1]);
		}
		parts.push('Z');
	}
	return parts.join(' ');
}

function buildGraticulePath() {
	var parts = [];
	var lats = [-30, 0, 30, 60];
	var lons = [-150, -120, -90, -60, -30, 0, 30, 60, 90, 120, 150];
	var i, k, p;
	for (i = 0; i < lats.length; i++) {
		var lat = lats[i];
		for (k = -180; k <= 180; k += 15) {
			p = projectLonLat(k, lat);
			parts.push((k === -180 ? 'M' : 'L') + p[0] + ' ' + p[1]);
		}
	}
	for (i = 0; i < lons.length; i++) {
		var lon = lons[i];
		for (k = -60; k <= 75; k += 5) {
			p = projectLonLat(lon, k);
			parts.push((k === -60 ? 'M' : 'L') + p[0] + ' ' + p[1]);
		}
	}
	return parts.join(' ');
}

var LAND_PATH_D = buildLandPath();
var GRATICULE_PATH_D = buildGraticulePath();

/* ==========================================================================
   2. OFFLINE GEO COORDINATE DICTIONARY (55+ COUNTRIES + CN PROVINCES)
   ========================================================================== */
var CC_COORDS = {
	CN: [116.40, 39.90, '中国大陆', 'China'],
	HK: [114.17, 22.32, '中国香港', 'Hong Kong'],
	MO: [113.54, 22.20, '中国澳门', 'Macau'],
	TW: [121.56, 25.03, '中国台湾', 'Taiwan'],
	JP: [139.69, 35.69, '日本', 'Japan'],
	SG: [103.82, 1.35,  '新加坡', 'Singapore'],
	KR: [126.98, 37.57, '韩国', 'South Korea'],
	KP: [125.76, 39.04, '朝鲜', 'North Korea'],
	TH: [100.50, 13.76, '泰国', 'Thailand'],
	VN: [105.85, 21.03, '越南', 'Vietnam'],
	MY: [101.69, 3.14,  '马来西亚', 'Malaysia'],
	ID: [106.85, -6.21, '印度尼西亚', 'Indonesia'],
	PH: [120.98, 14.60, '菲律宾', 'Philippines'],
	IN: [72.88, 19.08,  '印度', 'India'],
	PK: [73.05, 33.68,  '巴基斯坦', 'Pakistan'],
	BD: [90.41, 23.81,  '孟加拉国', 'Bangladesh'],
	KH: [104.92, 11.56, '柬埔寨', 'Cambodia'],
	LA: [102.63, 17.97, '老挝', 'Laos'],
	MM: [96.17, 16.84,  '缅甸', 'Myanmar'],
	MN: [106.92, 47.92, '蒙古', 'Mongolia'],
	LK: [79.86, 6.93,   '斯里兰卡', 'Sri Lanka'],
	NP: [85.32, 27.72,  '尼泊尔', 'Nepal'],
	KZ: [71.45, 51.16,  '哈萨克斯坦', 'Kazakhstan'],
	US: [-121.89, 37.34, '美国', 'United States'],
	CA: [-79.38, 43.65, '加拿大', 'Canada'],
	MX: [-99.13, 19.43, '墨西哥', 'Mexico'],
	BR: [-46.63, -23.55, '巴西', 'Brazil'],
	AR: [-58.38, -34.60, '阿根廷', 'Argentina'],
	CL: [-70.67, -33.45, '智利', 'Chile'],
	CO: [-74.07, 4.71,  '哥伦比亚', 'Colombia'],
	PE: [-77.04, -12.05, '秘鲁', 'Peru'],
	GB: [-0.13, 51.51,  '英国', 'United Kingdom'],
	DE: [8.68, 50.11,   '德国', 'Germany'],
	FR: [2.35, 48.86,   '法国', 'France'],
	NL: [4.90, 52.37,   '荷兰', 'Netherlands'],
	CH: [8.54, 47.37,   '瑞士', 'Switzerland'],
	SE: [18.07, 59.33,  '瑞典', 'Sweden'],
	NO: [10.75, 59.91,  '挪威', 'Norway'],
	FI: [24.94, 60.17,  '芬兰', 'Finland'],
	DK: [12.57, 55.68,  '丹麦', 'Denmark'],
	PL: [21.01, 52.23,  '波兰', 'Poland'],
	IT: [9.19, 45.46,   '意大利', 'Italy'],
	ES: [-3.70, 40.42,  '西班牙', 'Spain'],
	PT: [-9.14, 38.72,  '葡萄牙', 'Portugal'],
	IE: [-6.26, 53.35,  '爱尔兰', 'Ireland'],
	AT: [16.37, 48.21,  '奥地利', 'Austria'],
	BE: [4.35, 50.85,   '比利时', 'Belgium'],
	CZ: [14.44, 50.08,  '捷克', 'Czechia'],
	RO: [26.10, 44.43,  '罗马尼亚', 'Romania'],
	BG: [23.32, 42.70,  '保加利亚', 'Bulgaria'],
	GR: [23.73, 37.98,  '希腊', 'Greece'],
	HU: [19.04, 47.50,  '匈牙利', 'Hungary'],
	LU: [6.13, 49.61,   '卢森堡', 'Luxembourg'],
	UA: [30.52, 50.45,  '乌克兰', 'Ukraine'],
	RU: [37.62, 55.76,  '俄罗斯', 'Russia'],
	TR: [28.98, 41.01,  '土耳其', 'Turkey'],
	AE: [55.27, 25.20,  '阿联酋', 'UAE'],
	IL: [34.78, 32.09,  '以色列', 'Israel'],
	SA: [46.68, 24.71,  '沙特阿拉伯', 'Saudi Arabia'],
	QA: [51.53, 25.29,  '卡塔尔', 'Qatar'],
	EG: [31.24, 30.04,  '埃及', 'Egypt'],
	ZA: [28.05, -26.20, '南非', 'South Africa'],
	NG: [3.38, 6.52,    '尼日利亚', 'Nigeria'],
	KE: [36.82, -1.29,  '肯尼亚', 'Kenya'],
	MA: [-7.59, 33.57,  '摩洛哥', 'Morocco'],
	AU: [151.21, -33.87, '澳大利亚', 'Australia'],
	NZ: [174.76, -36.85, '新西兰', 'New Zealand'],
	UN: [169.00, 24.50, '未知节点', 'Unknown']
};

var CN_PROVINCE_COORDS = {
	'北京': [116.40, 39.90],
	'上海': [121.47, 31.23],
	'广东': [113.26, 23.13],
	'广州': [113.26, 23.13],
	'深圳': [114.06, 22.54],
	'珠海': [113.58, 22.27],
	'佛山': [113.12, 23.02],
	'东莞': [113.75, 23.02],
	'浙江': [120.15, 30.27],
	'杭州': [120.15, 30.27],
	'宁波': [121.55, 29.87],
	'温州': [120.70, 28.00],
	'江苏': [118.80, 32.06],
	'南京': [118.80, 32.06],
	'苏州': [120.59, 31.30],
	'无锡': [120.31, 31.49],
	'四川': [104.07, 30.57],
	'成都': [104.07, 30.57],
	'湖北': [114.30, 30.60],
	'武汉': [114.30, 30.60],
	'福建': [119.30, 26.08],
	'福州': [119.30, 26.08],
	'厦门': [118.09, 24.48],
	'泉州': [118.68, 24.87],
	'山东': [117.12, 36.65],
	'济南': [117.12, 36.65],
	'青岛': [120.38, 36.07],
	'陕西': [108.94, 34.34],
	'西安': [108.94, 34.34],
	'重庆': [106.55, 29.56],
	'天津': [117.20, 39.08],
	'辽宁': [123.43, 41.80],
	'沈阳': [123.43, 41.80],
	'大连': [121.61, 38.91],
	'湖南': [112.94, 28.23],
	'长沙': [112.94, 28.23],
	'安徽': [117.23, 31.82],
	'合肥': [117.23, 31.82],
	'河南': [113.62, 34.75],
	'郑州': [113.62, 34.75],
	'河北': [114.51, 38.04],
	'石家庄': [114.51, 38.04],
	'云南': [102.83, 24.88],
	'昆明': [102.83, 24.88],
	'广西': [108.37, 22.82],
	'南宁': [108.37, 22.82],
	'海南': [110.20, 20.04],
	'海口': [110.20, 20.04],
	'三亚': [109.51, 18.25],
	'黑龙江': [126.53, 45.80],
	'哈尔滨': [126.53, 45.80],
	'吉林': [125.32, 43.82],
	'长春': [125.32, 43.82],
	'山西': [112.55, 37.87],
	'太原': [112.55, 37.87],
	'江西': [115.86, 28.68],
	'南昌': [115.86, 28.68],
	'贵州': [106.63, 26.65],
	'贵阳': [106.63, 26.65],
	'新疆': [87.62, 43.82],
	'乌鲁木齐': [87.62, 43.82],
	'内蒙古': [111.75, 40.84],
	'呼和浩特': [111.75, 40.84],
	'甘肃': [103.83, 36.06],
	'兰州': [103.83, 36.06],
	'宁夏': [106.23, 38.49],
	'银川': [106.23, 38.49],
	'青海': [101.78, 36.62],
	'西宁': [101.78, 36.62],
	'西藏': [91.11, 29.65],
	'拉萨': [91.11, 29.65],
	'香港': [114.17, 22.32],
	'澳门': [113.54, 22.20],
	'台湾': [121.56, 25.03],
	'台北': [121.56, 25.03]
};

var LABEL_OFFSETS = {
	HK: [8, 12, 'start'],
	MO: [-14, 4, 'end'],
	TW: [11, 2, 'start'],
	CN: [-10, -8, 'end'],
	KR: [6, -9, 'start'],
	JP: [10, -5, 'start'],
	SG: [9, 10, 'start'],
	MY: [-9, 8, 'end'],
	VN: [-8, 3, 'end'],
	TH: [-8, 10, 'end'],
	PH: [9, 6, 'start'],
	IN: [-8, 8, 'end'],
	GB: [-9, -7, 'end'],
	IE: [-9, 5, 'end'],
	NL: [-7, -11, 'end'],
	BE: [-9, 6, 'end'],
	DE: [9, -7, 'start'],
	FR: [-9, 8, 'end'],
	CH: [-8, -6, 'end'],
	IT: [9, 10, 'start'],
	ES: [-9, 7, 'end'],
	PL: [9, -6, 'start'],
	US: [0, -10, 'middle'],
	UN: [0, -10, 'middle']
};

var DIRECT_LABEL_OFFSETS = {
	JP: [10, 12, 'start'],
	KR: [8, 10, 'start'],
	TW: [11, 13, 'start'],
	HK: [-8, 12, 'end'],
	SG: [-9, 10, 'end'],
	MY: [9, -6, 'start'],
	US: [0, 13, 'middle'],
	GB: [9, -7, 'start'],
	IE: [-9, -6, 'end'],
	BE: [-9, 12, 'end'],
	DE: [9, 8, 'start'],
	ES: [-9, -6, 'end'],
	RU: [9, -6, 'start']
};

var CLIENT_CC_RULES = [
	[/香港|hong\s*kong|hongkong|(?:^|[^a-z])(?:hk|hkg)(?:$|[^a-z])/i, 'HK'],
	[/台湾|台灣|台北|臺北|taiwan|taipei|(?:^|[^a-z])(?:tw|tpe|khh|twn)(?:$|[^a-z])/i, 'TW'],
	[/澳门|澳門|macau|macao|(?:^|[^a-z])(?:mo|mfm)(?:$|[^a-z])/i, 'MO'],
	[/日本|东京|東京|大阪|名古屋|japan|tokyo|osaka|(?:^|[^a-z])(?:jp|tyo|osa|nrt|kix|jpn)(?:$|[^a-z])/i, 'JP'],
	[/新加坡|狮城|獅城|singapore|(?:^|[^a-z])(?:sg|sin|sgp)(?:$|[^a-z])/i, 'SG'],
	[/韩国|韓國|首尔|首爾|釜山|korea|seoul|(?:^|[^a-z])(?:kr|icn|sel|kor)(?:$|[^a-z])/i, 'KR'],
	[/美国|美國|洛杉矶|洛杉磯|圣何塞|聖何塞|西雅图|西雅圖|硅谷|纽约|紐約|芝加哥|达拉斯|united\s*states|los\s*angeles|san\s*jose|seattle|new\s*york|silicon\s*valley|(?:^|[^a-z])(?:us|usa|lax|sjc|sea|nyc|ords?|dfw)(?:$|[^a-z])/i, 'US'],
	[/德国|德國|法兰克福|法蘭克福|germany|frankfurt|(?:^|[^a-z])(?:de|fra|deu)(?:$|[^a-z])/i, 'DE'],
	[/英国|英國|伦敦|倫敦|united\s*kingdom|britain|london|england|(?:^|[^a-z])(?:uk|lon|lhr|gbr)(?:$|[^a-z])/i, 'GB'],
	[/法国|法國|巴黎|france|paris|(?:^|[^a-z])(?:fr|cdg)(?:$|[^a-z])/i, 'FR'],
	[/荷兰|荷蘭|阿姆斯特丹|netherlands|amsterdam|(?:^|[^a-z])(?:nl|ams|nld)(?:$|[^a-z])/i, 'NL'],
	[/加拿大|多伦多|温哥华|canada|toronto|vancouver|(?:^|[^a-z])(?:ca|yyz|yvr)(?:$|[^a-z])/i, 'CA'],
	[/澳大利亚|澳洲|悉尼|墨尔本|australia|sydney|melbourne|(?:^|[^a-z])(?:au|syd|mel|aus)(?:$|[^a-z])/i, 'AU'],
	[/印度|孟买|新德里|india|mumbai|(?:^|[^a-z])(?:bom|ind)(?:$|[^a-z])/i, 'IN'],
	[/俄罗斯|俄羅斯|莫斯科|圣彼得堡|russia|moscow|(?:^|[^a-z])(?:ru|mow|svo|rus)(?:$|[^a-z])/i, 'RU'],
	[/土耳其|伊斯坦布尔|turkey|istanbul|(?:^|[^a-z])(?:tr|ist|tur)(?:$|[^a-z])/i, 'TR'],
	[/巴西|圣保罗|brazil|sao\s*paulo|(?:^|[^a-z])(?:br|gru|bra)(?:$|[^a-z])/i, 'BR'],
	[/马来西亚|馬來西亞|吉隆坡|malaysia|kuala\s*lumpur|(?:^|[^a-z])(?:my|kul|mys)(?:$|[^a-z])/i, 'MY'],
	[/泰国|泰國|曼谷|thailand|bangkok|(?:^|[^a-z])(?:th|bkk|tha)(?:$|[^a-z])/i, 'TH'],
	[/越南|河内|胡志明|vietnam|hanoi|ho\s*chi\s*minh|(?:^|[^a-z])(?:vn|sgn|han|vnm)(?:$|[^a-z])/i, 'VN'],
	[/菲律宾|菲律賓|马尼拉|philippines|manila|(?:^|[^a-z])(?:ph|mnl|phl)(?:$|[^a-z])/i, 'PH'],
	[/印度尼西亚|印尼|雅加达|indonesia|jakarta|(?:^|[^a-z])(?:cgk|idn)(?:$|[^a-z])/i, 'ID'],
	[/阿联酋|阿聯酋|迪拜|dubai|(?:^|[^a-z])(?:ae|dxb|uae)(?:$|[^a-z])/i, 'AE'],
	[/瑞士|苏黎世|switzerland|zurich|(?:^|[^a-z])(?:ch|zrh)(?:$|[^a-z])/i, 'CH'],
	[/瑞典|斯德哥尔摩|sweden|stockholm|(?:^|[^a-z])(?:arn)(?:$|[^a-z])/i, 'SE'],
	[/芬兰|赫尔辛基|finland|helsinki|(?:^|[^a-z])(?:hel)(?:$|[^a-z])/i, 'FI'],
	[/挪威|奥斯陆|norway|oslo|(?:^|[^a-z])(?:osl)(?:$|[^a-z])/i, 'NO'],
	[/意大利|米兰|罗马|italy|milan|rome|(?:^|[^a-z])(?:mxp)(?:$|[^a-z])/i, 'IT'],
	[/西班牙|马德里|spain|madrid|(?:^|[^a-z])(?:mad)(?:$|[^a-z])/i, 'ES'],
	[/波兰|华沙|poland|warsaw|(?:^|[^a-z])(?:waw)(?:$|[^a-z])/i, 'PL'],
	[/爱尔兰|都柏林|ireland|dublin|(?:^|[^a-z])(?:dub)(?:$|[^a-z])/i, 'IE'],
	[/以色列|特拉维夫|israel|tel\s*aviv|(?:^|[^a-z])(?:tlv)(?:$|[^a-z])/i, 'IL'],
	[/南非|约翰内斯堡|south\s*africa|johannesburg|(?:^|[^a-z])(?:za|jnb)(?:$|[^a-z])/i, 'ZA'],
	[/智利|圣地亚哥|chile|(?:^|[^a-z])(?:cl|scl)(?:$|[^a-z])/i, 'CL'],
	[/阿根廷|argentina|(?:^|[^a-z])(?:ar|eze)(?:$|[^a-z])/i, 'AR'],
	[/哥伦比亚|波哥大|colombia|(?:^|[^a-z])(?:bog)(?:$|[^a-z])/i, 'CO'],
	[/沙特|吉达|saudi|(?:^|[^a-z])(?:jed|ruh)(?:$|[^a-z])/i, 'SA'],
	[/新西兰|奥克兰|new\s*zealand|(?:^|[^a-z])(?:nz|akl)(?:$|[^a-z])/i, 'NZ'],
	[/哈萨克|kazakh/i, 'KZ'],
	[/乌克兰|基辅|ukraine|kyiv/i, 'UA']
];

function extractFlagCC(s) {
	for (var i = 0; i + 3 < s.length; i++) {
		if (s.charCodeAt(i) === 55356 && s.charCodeAt(i + 2) === 55356) {
			var c1 = s.charCodeAt(i + 1);
			var c2 = s.charCodeAt(i + 3);
			if (c1 >= 56806 && c1 <= 56831 && c2 >= 56806 && c2 <= 56831) {
				var cc = String.fromCharCode(65 + c1 - 56806, 65 + c2 - 56806);
				if (cc === 'UK') cc = 'GB';
				if (CC_COORDS[cc]) return cc;
			}
		}
	}
	return '';
}

function isInfoPseudoNode(name) {
	var s = String(name || '').trim();
	if (!s) return false;
	if (/剩余流量|套餐到期|距离下次重置|下次重置|到期时间|流量重置|重置日|重置时间|官网|订阅|最新网址|建议[：:]|请切换|公告|客服|续费|有效期/.test(s)) {
		return true;
	}
	if (/(?:^|\s)(?:traffic|expire|expired|reset|remaining|bandwidth|website|subscription|notice|support)\s*[:：]/i.test(s)) {
		return true;
	}
	if (/\d+(?:\.\d+)?\s*[KMGTPE]?B\s*\/\s*\d+(?:\.\d+)?\s*[KMGTPE]?B/i.test(s)) {
		return true;
	}
	return false;
}

function inferClientNodeCC(name) {
	var s = String(name || '');
	if (!s) return 'UN';
	var flagCC = extractFlagCC(s);
	if (flagCC) return flagCC;
	for (var i = 0; i < CLIENT_CC_RULES.length; i++) {
		if (CLIENT_CC_RULES[i][0].test(s)) return CLIENT_CC_RULES[i][1];
	}
	// Guarded standalone GB tag check (never match "64.75 GB", "200GB", etc.)
	var cleanedGB = s.replace(/\d+(?:\.\d+)?\s*[KMGTPE]?B\b/gi, ' ');
	if (/[\[【(]\s*GB\s*[\]】)]/i.test(cleanedGB)) return 'GB';
	if (/(?:^|[^A-Za-z0-9])GB(?:[-_|]|(?=\d)|$|\s)/i.test(cleanedGB)) {
		if (!/\d[\d.\s]*GB/i.test(s) || /(?:^|\s)GB[-_|0-9]/i.test(s)) return 'GB';
	}
	// Case-sensitive fallback for uppercase ISO codes (avoids matching English words like "in", "no", "it", "at")
	var padOrig = ' ' + s + ' ';
	var codes = Object.keys(CC_COORDS);
	for (var j = 0; j < codes.length; j++) {
		var cc = codes[j];
		if (cc === 'UN' || cc === 'CN' || cc === 'GB') continue;
		if (new RegExp('[^A-Za-z]' + cc + '[^A-Za-z]').test(padOrig)) return cc;
	}
	return 'UN';
}

function getCCInfo(cc) {
	var code = String(cc || 'UN').toUpperCase();
	var en = zi18n.isEn();
	if (CC_COORDS[code]) {
		return {
			cc: code,
			lon: CC_COORDS[code][0],
			lat: CC_COORDS[code][1],
			label: en ? CC_COORDS[code][3] : CC_COORDS[code][2]
		};
	}
	return {
		cc: code || 'UN',
		lon: CC_COORDS.UN[0],
		lat: CC_COORDS.UN[1],
		label: (code && code !== 'UN') ? code : (en ? CC_COORDS.UN[3] : CC_COORDS.UN[2])
	};
}

function resolveHubGeo(hub) {
	hub = hub || {};
	var city = String(hub.city || '').trim();
	var prov = String(hub.province || '').trim();
	var cc = String(hub.cc || '').trim().toUpperCase();
	var en = zi18n.isEn();

	var keys = Object.keys(CN_PROVINCE_COORDS);
	for (var i = 0; i < keys.length; i++) {
		if (city && city.indexOf(keys[i]) >= 0) {
			return { lon: CN_PROVINCE_COORDS[keys[i]][0], lat: CN_PROVINCE_COORDS[keys[i]][1], cc: cc || 'CN', place: city };
		}
	}
	for (var j = 0; j < keys.length; j++) {
		if (prov && prov.indexOf(keys[j]) >= 0) {
			return { lon: CN_PROVINCE_COORDS[keys[j]][0], lat: CN_PROVINCE_COORDS[keys[j]][1], cc: cc || 'CN', place: city || prov };
		}
	}
	if (cc && CC_COORDS[cc]) {
		return { lon: CC_COORDS[cc][0], lat: CC_COORDS[cc][1], cc: cc, place: city || prov || (en ? CC_COORDS[cc][3] : CC_COORDS[cc][2]) };
	}
	return { lon: 121.47, lat: 31.23, cc: cc || 'CN', place: city || prov || (en ? 'Gateway' : '家庭路由') };
}

function buildArcGeometry(p1, p2, archSign) {
	var x1 = p1[0], y1 = p1[1];
	var x2 = p2[0], y2 = p2[1];
	var dx = x2 - x1;
	var dy = y2 - y1;
	var dist = Math.sqrt(dx * dx + dy * dy);
	if (dist < 1) {
		return { d: 'M' + x1 + ' ' + y1 + ' L' + (x1 + 1) + ' ' + y1, cx: x1, cy: y1 - 8, dist: 1 };
	}
	var mx = (x1 + x2) / 2;
	var my = (y1 + y2) / 2;
	var nx = -dy / dist;
	var ny = dx / dist;
	// Prefer northward (upward) great-circle arch unless archSign overrides
	if (archSign == null) {
		if (ny > 0) { nx = -nx; ny = -ny; }
	} else if (archSign < 0) {
		if (ny < 0) { nx = -nx; ny = -ny; }
	}
	var lift = Math.min(54, Math.max(10, dist * 0.22));
	var cx = Math.round((mx + nx * lift) * 10) / 10;
	var cy = Math.round((my + ny * lift) * 10) / 10;
	return {
		d: 'M' + x1 + ' ' + y1 + ' Q' + cx + ' ' + cy + ' ' + x2 + ' ' + y2,
		cx: cx,
		cy: cy,
		dist: dist
	};
}

function pointOnQuadArc(p1, c, p2, t) {
	var u = 1 - t;
	return [
		Math.round((u * u * p1[0] + 2 * u * t * c[0] + t * t * p2[0]) * 10) / 10,
		Math.round((u * u * p1[1] + 2 * u * t * c[1] + t * t * p2[1]) * 10) / 10
	];
}

var NON_SELECTABLE_GROUPS = {
	'direct': true,
	'reject': true,
	'reject-drop': true,
	'pass': true,
	'compatible': true,
	'block': true,
	'dns-out': true
};

function getSelectableGroups(groups) {
	var seen = {};
	var out = [];
	asArr(groups).forEach(function(g) {
		var raw = String(g || '').trim();
		if (!raw || NON_SELECTABLE_GROUPS[raw.toLowerCase()] || seen[raw]) return;
		seen[raw] = true;
		out.push(raw);
	});
	return out;
}

function normalizeProxyModel(raw) {
	raw = (raw && typeof raw === 'object') ? raw : {};
	var rawNodes = asArr(raw.egress_nodes);
	var rawRegions = asArr(raw.egress_regions);

	// Filter out zero-traffic subscription info pseudo-nodes and resolve client-side fallback CC
	var nodes = rawNodes.filter(function(n) {
		if (!n || !n.name) return false;
		if (isInfoPseudoNode(n.name) && !(Number(n.total_bytes) > 0) && !(Number(n.active_flows) > 0)) {
			return false;
		}
		return true;
	}).map(function(n) {
		var rawName = String((n && (n.raw_name || n.name)) || '');
		var cc = String((n && n.cc) || '').trim().toUpperCase();
		if (!cc || cc === 'UN') cc = inferClientNodeCC(rawName);
		return Object.assign({}, n || {}, {
			raw_name: rawName,
			cc: cc || 'UN',
			groups: asArr(n && n.groups),
			top_hosts: asArr(n && n.top_hosts),
			active_flows: Number(n && n.active_flows) || 0,
			live_bytes: Number(n && n.live_bytes) || 0,
			total_bytes: Number(n && n.total_bytes) || 0,
			effective_bytes: Number(n && n.effective_bytes) || 0,
			mult: Number((n && n.mult) != null ? n.mult : 1) || 1
		});
	});

	// Reconcile egress_regions with resolved node CCs if any node moved out of UN
	var regMap = {};
	var regHostMap = {};
	if (nodes.length > 0) {
		nodes.forEach(function(n) {
			var rcc = n.cc || 'UN';
			if (!regMap[rcc]) {
				regMap[rcc] = {
					cc: rcc,
					kind: 'proxy',
					node_count: 0,
					active_flows: 0,
					total_bytes: 0,
					min_latency_ms: null,
					nodes: [],
					top_hosts: []
				};
				regHostMap[rcc] = {};
			}
			var r = regMap[rcc];
			r.node_count += 1;
			r.active_flows += n.active_flows;
			r.total_bytes += n.total_bytes;
			if (n.latency_ms != null && !isNaN(Number(n.latency_ms))) {
				var lat = Number(n.latency_ms);
				if (r.min_latency_ms == null || lat < r.min_latency_ms) r.min_latency_ms = lat;
			}
			r.nodes.push(n.name);
			asArr(n.top_hosts).forEach(function(th) {
				if (th && th.host) {
					regHostMap[rcc][th.host] = (regHostMap[rcc][th.host] || 0) + (Number(th.bytes) || 0);
				}
			});
		});
	} else {
		rawRegions.forEach(function(r) {
			if (!r) return;
			var rcc = String(r.cc || 'UN').trim().toUpperCase() || 'UN';
			regMap[rcc] = Object.assign({}, r, {
				cc: rcc,
				node_count: Number(r.node_count) || asArr(r.nodes).length || 0,
				active_flows: Number(r.active_flows) || 0,
				total_bytes: Number(r.total_bytes) || 0,
				min_latency_ms: r.min_latency_ms != null ? Number(r.min_latency_ms) : null,
				nodes: asArr(r.nodes),
				top_hosts: asArr(r.top_hosts)
			});
		});
	}

	var regions = Object.keys(regMap).map(function(rcc) {
		var r = regMap[rcc];
		if (regHostMap[rcc]) {
			r.top_hosts = Object.keys(regHostMap[rcc]).map(function(h) {
				return { host: h, bytes: regHostMap[rcc][h] };
			}).sort(function(a, b) { return b.bytes - a.bytes; }).slice(0, 6);
		}
		return r;
	}).sort(function(a, b) {
		if (a.active_flows !== b.active_flows) return b.active_flows - a.active_flows;
		if (a.total_bytes !== b.total_bytes) return b.total_bytes - a.total_bytes;
		return a.cc < b.cc ? -1 : 1;
	});

	var directObj = (raw.direct_egress && typeof raw.direct_egress === 'object') ? raw.direct_egress : {};
	var directRegions = asArr(directObj.regions).map(function(dr) {
		var dcc = String((dr && dr.cc) || 'UN').trim().toUpperCase() || 'UN';
		return {
			cc: dcc,
			active_flows: Number(dr && dr.active_flows) || 0,
			sample_hosts: asArr(dr && dr.sample_hosts)
		};
	});

	var wgObj = (raw.wg && typeof raw.wg === 'object') ? raw.wg : {};
	var wg = {
		available: !!wgObj.available,
		running: !!wgObj.running,
		listening: !!wgObj.listening,
		endpoint_host: String(wgObj.endpoint_host || ''),
		listen_port: Number(wgObj.listen_port) || 0,
		addresses: asArr(wgObj.addresses),
		server_public_key: String(wgObj.server_public_key || ''),
		mtu: wgObj.mtu != null ? Number(wgObj.mtu) : null,
		peer_count: Number(wgObj.peer_count) || 0,
		peers: asArr(wgObj.peers).map(function(p) {
			return {
				name: String((p && p.name) || ''),
				public_key: String((p && p.public_key) || ''),
				tunnel_ip: String((p && p.tunnel_ip) || ''),
				allowed_ips: asArr(p && p.allowed_ips)
			};
		})
	};

	return {
		ts: Number(raw.ts) || 0,
		engine: String(raw.engine || 'none'),
		engine_label: String(raw.engine_label || raw.engine || 'Proxy'),
		hub: (raw.hub && typeof raw.hub === 'object') ? raw.hub : {},
		trusted_proxies: asArr(raw.trusted_proxies),
		lucky: !!raw.lucky,
		wg: wg,
		attack_countries: asArr(raw.attack_countries),
		fail_24h: Number(raw.fail_24h) || 0,
		auto_24h: Number(raw.auto_24h) || 0,
		realip_ok: raw.realip_ok !== false,
		egress_nodes: nodes,
		egress_regions: regions,
		direct_egress: {
			active_flows: Number(directObj.active_flows) || Number(raw.active_direct_flows) || 0,
			cn_ms: directObj.cn_ms != null ? Number(directObj.cn_ms) : (raw.hub && raw.hub.cn_ms != null ? Number(raw.hub.cn_ms) : null),
			regions: directRegions
		},
		active_proxy_flows: Number(raw.active_proxy_flows) || 0,
		active_direct_flows: Number(raw.active_direct_flows) || 0,
		total_proxy_bytes: Number(raw.total_proxy_bytes) || 0
	};
}

function latTone(ms) {
	if (ms == null || isNaN(Number(ms))) return '';
	var n = Number(ms);
	if (n <= 80) return 'is-ok';
	if (n <= 180) return 'is-warn';
	return 'is-danger';
}

function estimateLabelBox(cand, s) {
	var fs = cand.fontSize;
	var txt = String(cand.text || '');
	var w = 0;
	for (var i = 0; i < txt.length; i++) {
		w += (txt.charCodeAt(i) > 255) ? (fs * 1.0) : (fs * 0.62);
	}
	w = Math.max(fs * 2, w);
	var padX = 3.5 * s;
	var padY = 2.5 * s;
	var left, right;
	if (cand.anchor === 'end') {
		left = cand.x - w - padX;
		right = cand.x + padX;
	} else if (cand.anchor === 'middle') {
		left = cand.x - w / 2 - padX;
		right = cand.x + w / 2 + padX;
	} else {
		left = cand.x - padX;
		right = cand.x + w + padX;
	}
	return {
		left: left,
		right: right,
		top: cand.y - fs * 0.92 - padY,
		bottom: cand.y + fs * 0.35 + padY
	};
}

function boxesOverlap(a, b) {
	return !(a.right < b.left || a.left > b.right || a.bottom < b.top || a.top > b.bottom);
}

/* Sort region labels by importance and skip overlapping static text while keeping circle pins interactive. */
function cullLabelCandidates(candidates, s) {
	candidates.sort(function(a, b) {
		return (b.priority || 0) - (a.priority || 0);
	});
	var placed = [];
	var out = [];
	for (var i = 0; i < candidates.length; i++) {
		var c = candidates[i];
		var box = estimateLabelBox(c, s);
		var hit = false;
		if (!c.force) {
			for (var j = 0; j < placed.length; j++) {
				if (boxesOverlap(box, placed[j])) {
					hit = true;
					break;
				}
			}
		}
		if (!hit) {
			placed.push(box);
			out.push(
				'<text class="zora-pm-label ' + c.cls + '"' + (c.id ? (' data-pm-label-id="' + esc(c.id) + '"') : '') + ' x="' + c.x.toFixed(1) + '" y="' + c.y.toFixed(1) + '" text-anchor="' + c.anchor + '" font-size="' + c.fontSize.toFixed(1) + '">' +
					esc(c.text) +
				'</text>'
			);
		}
	}
	return out;
}

/* ==========================================================================
   3. MODULE CONTROLLER
   ========================================================================== */
return baseclass.extend({
	create: function(ov) {
		var inst = Object.create(this);
		inst.ov = ov;
		inst.data = null;
		inst.ledgerData = null;
		inst.ledgerTab = 'nodes';
		inst.ledgerRange = 'today';
		inst.mode = 'all';
		inst.zoom = 'global';
		inst.vp = Object.assign({}, PRESET_GLOBAL);
		inst.customZoom = false;
		inst.boxZoomMode = false;
		inst._didDrag = false;
		inst._gestureActive = false;
		inst._pendingRender = false;
		inst._animRaf = 0;
		inst._panRaf = 0;
		inst._zoomRenderTimer = 0;
		inst._boundKeyEvt = false;
		inst.maskWanIp = false;
		inst.selected = null;
		inst.drawerEl = null;
		inst._boundCloseEvt = false;
		inst._lastRenderSig = '';
		inst._lastStructSig = '';
		inst._lastLedgerSig = '';
		inst._lastLedgerTab = '';
		inst._lastLedgerRange = '';
		inst._ledgerReqSeq = 0;
		inst._ledgerLoading = false;
		inst._ledgerPruning = false;
		inst._pinMeta = {};
		inst._model = null;
		inst._selfObserver = null;
		inst._observedCard = null;
		return inst;
	},

	destroy: function() {
		this.stopCameraAnim();
		if (this._selfObserver) {
			try { this._selfObserver.disconnect(); } catch (e) {}
			this._selfObserver = null;
		}
		this._observedCard = null;
	},

	ensureViewportObserver: function(body) {
		var card = (body && body.closest) ? (body.closest('.bento-widget-proxy_map') || body.closest('.bento-card')) : null;
		if (!card) return;
		if (card._zoraObserved || card._zoraInView !== undefined) {
			if (this._selfObserver) {
				try { this._selfObserver.disconnect(); } catch (e) {}
				this._selfObserver = null;
				this._observedCard = null;
			}
			return;
		}
		if (typeof IntersectionObserver !== 'function') {
			card._zoraInView = true;
			card.classList.add('is-in-view');
			return;
		}
		if (this._observedCard === card && this._selfObserver) return;
		if (this._selfObserver) {
			try { this._selfObserver.disconnect(); } catch (e) {}
			this._selfObserver = null;
		}
		this._observedCard = card;
		this._selfObserver = new IntersectionObserver(function(entries) {
			for (var i = 0; i < entries.length; i++) {
				var entry = entries[i];
				var target = entry.target;
				var inView = !!entry.isIntersecting;
				target._zoraInView = inView;
				target.classList.toggle('is-in-view', inView);
			}
		}, { rootMargin: '80px 0px', threshold: 0.01 });
		this._selfObserver.observe(card);
	},

	getPresetViewport: function(name) {
		return Object.assign({}, (name === 'apac') ? PRESET_APAC : PRESET_GLOBAL);
	},

	isAtActivePreset: function(vp) {
		var p = this.getPresetViewport(this.zoom);
		return Math.abs(vp.x - p.x) < 0.8 &&
			Math.abs(vp.y - p.y) < 0.8 &&
			Math.abs(vp.w - p.w) < 0.8 &&
			Math.abs(vp.h - p.h) < 0.8;
	},

	stopCameraAnim: function() {
		if (this._animRaf) {
			cancelAnimationFrame(this._animRaf);
			this._animRaf = 0;
		}
		if (this._panRaf) {
			cancelAnimationFrame(this._panRaf);
			this._panRaf = 0;
		}
		if (this._zoomRenderTimer) {
			clearTimeout(this._zoomRenderTimer);
			this._zoomRenderTimer = 0;
		}
	},

	applyLiveViewport: function(stage, svg) {
		if (!stage) stage = byId(this.ov, 'zora-pm-stage');
		if (!svg && stage) svg = stage.querySelector('.zora-pm-svg');
		if (svg) {
			svg.setAttribute('viewBox', formatViewBox(this.vp));
			svg.style.setProperty('--pm-s', viewportScale(this.vp).toFixed(3));
		}
		if (stage) {
			var canPan = this.vp.w < 799 && !this.boxZoomMode;
			stage.classList.toggle('is-pannable', canPan);
			stage.classList.toggle('is-boxzoom', !!this.boxZoomMode);
			var badge = stage.querySelector('#zora-pm-zoom-badge');
			if (badge) {
				badge.textContent = (MAP_W / this.vp.w).toFixed(1) + '×';
				badge.hidden = !this.customZoom;
			}
			var resetBtn = stage.querySelector('[data-pm-ctrl="reset"]');
			if (resetBtn) resetBtn.hidden = !this.customZoom;
			var inBtn = stage.querySelector('[data-pm-ctrl="in"]');
			if (inBtn) inBtn.disabled = (this.vp.w <= MIN_VP_W + 0.5);
			var outBtn = stage.querySelector('[data-pm-ctrl="out"]');
			if (outBtn) outBtn.disabled = (this.vp.w >= MAX_VP_W - 0.5);
			var boxBtn = stage.querySelector('[data-pm-ctrl="box"]');
			if (boxBtn) {
				boxBtn.classList.toggle('is-active', !!this.boxZoomMode);
				boxBtn.setAttribute('aria-pressed', this.boxZoomMode ? 'true' : 'false');
			}
		}
	},

	scheduleZoomRender: function(delayMs) {
		var self = this;
		if (this._zoomRenderTimer) clearTimeout(this._zoomRenderTimer);
		this._zoomRenderTimer = setTimeout(function() {
			self._zoomRenderTimer = 0;
			if (!self._gestureActive && self.mode !== 'ledger') {
				self.render();
			}
		}, delayMs || 120);
	},

	animateViewportTo: function(targetVp, opts) {
		var self = this;
		opts = opts || {};
		var target = clampViewport(targetVp, opts.preserveAspect);
		this.stopCameraAnim();
		this.customZoom = (opts.customZoom != null) ? !!opts.customZoom : !this.isAtActivePreset(target);

		var stage = byId(this.ov, 'zora-pm-stage');
		var svg = stage ? stage.querySelector('.zora-pm-svg') : null;
		if (!stage || !svg || prefersReducedMotion() || this.mode === 'ledger') {
			this.vp = target;
			this.render();
			return;
		}

		var start = Object.assign({}, this.vp);
		var dur = opts.duration || 220;
		var t0 = performance.now();
		var step = function(now) {
			var t = Math.min(1, (now - t0) / dur);
			var ease = 1 - Math.pow(1 - t, 3);
			self.vp = {
				x: start.x + (target.x - start.x) * ease,
				y: start.y + (target.y - start.y) * ease,
				w: start.w + (target.w - start.w) * ease,
				h: start.h + (target.h - start.h) * ease
			};
			self.applyLiveViewport(stage, svg);
			if (t < 1) {
				self._animRaf = requestAnimationFrame(step);
			} else {
				self._animRaf = 0;
				self.vp = target;
				if (!self._gestureActive && self.mode !== 'ledger') {
					self.render();
				}
			}
		};
		this._animRaf = requestAnimationFrame(step);
	},

	zoomByFactor: function(factor, anchorSvg, centerOnAnchor) {
		var newW = Math.max(MIN_VP_W, Math.min(MAX_VP_W, this.vp.w / factor));
		var newH = newW / MAP_ASPECT;
		var x, y;
		if (anchorSvg && centerOnAnchor) {
			x = anchorSvg.x - newW / 2;
			y = anchorSvg.y - newH / 2;
		} else if (anchorSvg) {
			var rx = (anchorSvg.x - this.vp.x) / this.vp.w;
			var ry = (anchorSvg.y - this.vp.y) / this.vp.h;
			x = anchorSvg.x - rx * newW;
			y = anchorSvg.y - ry * newH;
		} else {
			var cx = this.vp.x + this.vp.w / 2;
			var cy = this.vp.y + this.vp.h / 2;
			x = cx - newW / 2;
			y = cy - newH / 2;
		}
		var target = clampViewport({ x: x, y: y, w: newW, h: newH });
		this.animateViewportTo(target, { customZoom: !this.isAtActivePreset(target) });
	},

	buildShell: function(cfg, meta) {
		var self = this;
		var en = zi18n.isEn();
		var title = (meta && meta.title) ? meta.title : zi18n.t('card.proxy_map.title');

		var zoomBtn = E('button', {
			'type': 'button',
			'class': 'micro-pill',
			'id': 'zora-pm-zoom-btn',
			'title': en ? 'Toggle Global / APAC viewport' : '切换全球 / 亚太视口',
			'click': function() {
				self.zoom = (self.zoom === 'global') ? 'apac' : 'global';
				self.customZoom = false;
				self.boxZoomMode = false;
				self.syncHeader(self.data ? normalizeProxyModel(self.data) : null);
				self.animateViewportTo(self.getPresetViewport(self.zoom), { customZoom: false, preserveAspect: false });
			}
		}, this.zoom === 'apac' ? (en ? 'APAC' : '亚太') : (en ? 'Global' : '全球'));

		var modeSeg = E('div', { 'class': 'seg-control zora-mini-seg', 'id': 'zora-pm-modes' }, [
			{ k: 'all',     l: en ? 'All' : '全景' },
			{ k: 'egress',  l: en ? 'Egress' : '出口' },
			{ k: 'ingress', l: en ? 'Ingress' : '入口' },
			{ k: 'ledger',  l: en ? 'Ledger' : '账本' }
		].map(function(o) {
			return E('button', {
				'type': 'button',
				'class': 'seg-btn' + (self.mode === o.k ? ' is-active' : ''),
				'data-pm-mode': o.k,
				'click': function() {
					self.mode = o.k;
					if (o.k === 'ledger' && (!self.ledgerData || String(self.ledgerData.range || 'total') !== (self.ledgerRange || 'today'))) {
						self.fetchLedgerRange(self.ledgerRange || 'today');
					} else {
						self.render();
					}
				}
			}, o.l);
		}));

		return E('div', { 'class': 'bento-inner' }, [
			E('div', { 'class': 'card-head' }, [
				E('div', { 'class': 'card-head-left' }, [
					E('h2', { 'class': 'card-title' }, title),
					E('span', { 'class': 'badge-pill is-accent', 'id': 'zora-pm-engine-badge' }, 'Honk')
				]),
				E('div', { 'class': 'card-head-right' }, [
					modeSeg,
					zoomBtn
				])
			]),
			E('div', { 'class': 'bento-body zora-pm-body', 'id': 'zora-proxy-map-body' })
		]);
	},

	mountOverlays: function() {
		var old = document.getElementById('zora-proxymap-drawer');
		if (old) old.remove();
		var self = this;
		var en = zi18n.isEn();
		var host = document.getElementById('zora-overlays-root') || document.body;
		var drawer = E('aside', {
			'class': 'glass-drawer glass-overlay-panel',
			'id': 'zora-proxymap-drawer',
			'aria-label': en ? 'Topology Node Details' : '出入口节点详情'
		}, [
			E('div', { 'class': 'sheet-grabber', 'aria-hidden': 'true' }),
			E('div', { 'style': 'display:flex;justify-content:space-between;align-items:flex-start;gap:10px;' }, [
				E('div', { 'style': 'min-width:0;' }, [
					E('div', { 'class': 'zora-overlay-title', 'style': 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;', 'id': 'zora-pmd-title' }, '-'),
					E('div', { 'class': 'zora-overlay-sub mono', 'id': 'zora-pmd-sub' }, '-')
				]),
				E('button', {
					'type': 'button',
					'class': 'btn-ghost is-sm',
					'id': 'zora-pmd-close',
					'click': function() { self.closeOverlays(true); }
				}, zi18n.t('common.close'))
			]),
			E('div', { 'id': 'zora-pmd-body', 'style': 'display:flex;flex-direction:column;gap:12px;flex:1;' })
		]);
		host.appendChild(drawer);
		this.drawerEl = drawer;
		if (window.ZoraShell && typeof window.ZoraShell.bindSheetSwipe === 'function') {
			window.ZoraShell.bindSheetSwipe(drawer, function() { self.closeOverlays(true); });
		}

		if (!this._boundCloseEvt) {
			this._boundCloseEvt = true;
			window.addEventListener('zora:overlays-close', function() {
				self.closeOverlays(false);
			});
		}
	},

	closeOverlays: function(alsoScrim) {
		var el = this.drawerEl || document.getElementById('zora-proxymap-drawer');
		if (el) el.classList.remove('is-open');
		if (alsoScrim) {
			var scrim = document.getElementById('zora-scrim');
			if (scrim) scrim.classList.remove('is-open');
			document.body.classList.remove('zora-overlay-lock');
		}
	},

	ingest: function(mapData) {
		if (!mapData || typeof mapData !== 'object') return;
		this.data = mapData;
	},

	ingestLedger: function(ledgerData) {
		if (!ledgerData || typeof ledgerData !== 'object') return;
		var incomingRange = String(ledgerData.range || 'total');
		if (this.ledgerRange && incomingRange !== this.ledgerRange) {
			if (this.mode === 'ledger' && !this._ledgerLoading) {
				this.fetchLedgerRange(this.ledgerRange, { silent: true });
			}
			return;
		}
		this.ledgerData = ledgerData;
	},

	fetchLedgerRange: function(range, opts) {
		var self = this;
		var targetRange = range || this.ledgerRange || 'today';
		var silent = !!(opts && opts.silent);
		var seq = ++this._ledgerReqSeq;
		this._ledgerLoading = true;
		if (!silent) {
			this._lastLedgerSig = '';
			this.render();
		}
		return safeCall(zrpc.callProxyLedger(targetRange)).then(function(res) {
			if (seq !== self._ledgerReqSeq) return;
			self._ledgerLoading = false;
			if (res && res.success !== false && res.ok !== false &&
				(Array.isArray(res.nodes) || Array.isArray(res.groups) || res.available === false)) {
				self.ledgerData = res;
			}
			self._lastLedgerSig = '';
			self.render();
		}).catch(function() {
			if (seq !== self._ledgerReqSeq) return;
			self._ledgerLoading = false;
			self._lastLedgerSig = '';
			self.render();
		});
	},

	syncHeader: function(model) {
		var setTxt = function(el, txt) {
			if (!el) return;
			var s = String(txt == null ? '' : txt);
			if (s === '') {
				if (el.textContent !== '') el.textContent = '';
				return;
			}
			if (el.childNodes.length === 1 && el.firstChild.nodeType === 3) {
				if (el.firstChild.nodeValue !== s) el.firstChild.nodeValue = s;
			} else if (el.textContent !== s) {
				el.textContent = s;
			}
		};
		var en = zi18n.isEn();
		var engEl = byId(this.ov, 'zora-pm-engine-badge');
		if (engEl) {
			var ld = this.ledgerData;
			var lbl = (model && model.engine_label) ? model.engine_label
				: (ld && ld.available ? (ld.engine_label || ld.engine || 'Proxy')
					: (ld && ld.available === false ? (en ? 'Disabled' : '未启用') : 'Proxy'));
			var isOff = (model && model.engine === 'none') || (!model && ld && ld.available === false);
			setTxt(engEl, lbl);
			var engCls = 'badge-pill ' + (isOff ? 'is-warn' : 'is-accent');
			if (engEl.className !== engCls) engEl.className = engCls;
		}
		var modesEl = byId(this.ov, 'zora-pm-modes');
		if (modesEl) {
			var self = this;
			var modeLabels = {
				all: en ? 'All' : '全景',
				egress: en ? 'Egress' : '出口',
				ingress: en ? 'Ingress' : '入口',
				ledger: en ? 'Ledger' : '账本'
			};
			modesEl.querySelectorAll('[data-pm-mode]').forEach(function(b) {
				var k = b.getAttribute('data-pm-mode');
				if (modeLabels[k]) setTxt(b, modeLabels[k]);
				b.classList.toggle('is-active', k === self.mode);
			});
		}
		var zoomBtn = byId(this.ov, 'zora-pm-zoom-btn');
		if (zoomBtn) {
			var hideZoom = (this.mode === 'ledger');
			if (zoomBtn.hidden !== hideZoom) zoomBtn.hidden = hideZoom;
			var isApac = this.zoom === 'apac';
			setTxt(zoomBtn, isApac ? (en ? 'APAC' : '亚太') : (en ? 'Global' : '全球'));
			var zTitle = en ? 'Toggle Global / APAC viewport' : '切换全球 / 亚太视口';
			if (zoomBtn.title !== zTitle) zoomBtn.title = zTitle;
			zoomBtn.classList.toggle('is-live', isApac);
		}
		var closeBtn = document.getElementById('zora-pmd-close');
		if (closeBtn) setTxt(closeBtn, zi18n.t('common.close'));
	},

	render: function() {
		var body = byId(this.ov, 'zora-proxy-map-body');
		if (!body) return;
		this.ensureViewportObserver(body);
		var lang = zi18n.getLang();
		var en = (lang === 'en');

		if (this.mode === 'ledger') {
			this.stopCameraAnim();
			this._lastRenderSig = '';
			this._lastStructSig = '';
			var lModel = this.data ? normalizeProxyModel(this.data) : null;
			this.syncHeader(lModel);
			this.renderLedger(body, lModel);
			return;
		}

		// Never tear down the SVG mid-pan or mid-box-select; defer until pointerup
		if (this._gestureActive) {
			this._pendingRender = true;
			return;
		}

		if (!this.data) {
			var loadSig = 'loading:' + lang + ':' + this.mode + ':' + this.zoom;
			this._lastStructSig = '';
			this._lastLedgerSig = '';
			if (this._lastRenderSig === loadSig && body.childNodes.length > 0) return;
			this.syncHeader(null);
			body.innerHTML = '<div class="zora-empty-state">' + esc(zi18n.t('common.loading')) + '</div>';
			this._lastRenderSig = loadSig;
			return;
		}

		var model = normalizeProxyModel(this.data);

		if (!this.vp) this.vp = this.getPresetViewport(this.zoom);
		var vpKey = this.vp.x.toFixed(1) + ',' + this.vp.y.toFixed(1) + ',' + this.vp.w.toFixed(1) + ',' + this.vp.h.toFixed(1);
		var selKey = this.selected ? (this.selected.kind + ':' + this.selected.key) : '';

		var hub = model.hub || {};
		var hubGeo = resolveHubGeo(hub);
		var hubPx = projectLonLat(hubGeo.lon, hubGeo.lat);

		var showEgress = (this.mode === 'all' || this.mode === 'egress');
		var showIngress = (this.mode === 'all' || this.mode === 'ingress');
		var atkLimit = (this.mode === 'ingress') ? 8 : 5;
		var tp0 = model.trusted_proxies[0] || {};
		var tpCC = String(tp0.cc || '').trim().toUpperCase();
		var atkList = model.attack_countries.slice(0, atkLimit);

		var renderSig = [
			this.mode, this.zoom, lang,
			this.maskWanIp ? 1 : 0, selKey,
			this.customZoom ? 1 : 0, this.boxZoomMode ? 1 : 0, vpKey,
			model.engine, model.engine_label,
			hub.wan_up ? 1 : 0, hub.wan_ip || '', hub.city || '', hub.province || '', hub.cc || '', hub.isp || '',
			hub.cn_ms != null ? hub.cn_ms : '', hub.proxy_ms != null ? hub.proxy_ms : '',
			hub.dns_ms != null ? hub.dns_ms : '', hub.loss_pct || 0,
			model.active_proxy_flows, model.active_direct_flows, model.total_proxy_bytes, model.egress_nodes.length,
			model.egress_regions.map(function(r) {
				return r.cc + ':' + r.node_count + ':' + r.active_flows + ':' + r.total_bytes + ':' + (r.min_latency_ms != null ? r.min_latency_ms : '');
			}).join(','),
			model.direct_egress.active_flows,
			model.direct_egress.cn_ms != null ? model.direct_egress.cn_ms : '',
			model.direct_egress.regions.map(function(dr) {
				return dr.cc + ':' + dr.active_flows + ':' + dr.sample_hosts.slice(0, 2).join('/');
			}).join(','),
			model.fail_24h, model.auto_24h, model.realip_ok ? 1 : 0, model.lucky ? 1 : 0,
			model.trusted_proxies.length, tp0.ip || '', tpCC, tp0.isp || '',
			model.wg.available ? 1 : 0, model.wg.running ? 1 : 0, model.wg.listening ? 1 : 0,
			model.wg.peer_count, model.wg.listen_port || 0, model.wg.endpoint_host || '',
			atkList.map(function(a) { return (a && a.cc ? String(a.cc).toUpperCase() : '') + ':' + (Number(a && a.count) || 0); }).join(',')
		].join('|');

		// Dirty Fingerprint Skip: zero DOM writes when state is unchanged
		var mountedStage = body.querySelector('#zora-pm-stage');
		if (renderSig === this._lastRenderSig && mountedStage) {
			return;
		}

		this.syncHeader(model);
		this._model = model;
		this._lastLedgerSig = '';

		// Build pinMeta & telemetry strings once (shared by both in-place patch and full rebuild)
		var pinMeta = {};
		var labelTextMap = {};
		var wanShow = hub.wan_ip ? (this.maskWanIp ? maskIp(hub.wan_ip) : hub.wan_ip) : '--';
		var wgStatusTxt = !model.wg.available
			? (en ? 'WG Off' : 'WG 未启用')
			: (model.wg.running ? ('WG ' + model.wg.peer_count + ' peers') : (en ? 'WG Stopped' : 'WG 已停'));
		var luckyTxt = model.lucky
			? (en ? 'Lucky Proxy' : 'Lucky 反代')
			: ((en ? 'Proxy ' : '反代 ') + model.trusted_proxies.length);

		if (showEgress) {
			model.egress_regions.forEach(function(r) {
				var info = getCCInfo(r.cc);
				var pinId = 'egress:' + r.cc;
				pinMeta[pinId] = {
					cc: r.cc,
					title: info.label,
					subtitle: en ? ('Proxy Egress · ' + r.node_count + ' nodes') : ('代理出口 · ' + r.node_count + ' 节点'),
					rows: [
						[en ? 'Active Flows' : '活跃连接', en ? String(r.active_flows) : (String(r.active_flows) + ' 条')],
						[en ? 'Min Latency' : '最低延迟', r.min_latency_ms != null ? (r.min_latency_ms + ' ms') : (en ? 'Unknown' : '未知')],
						[en ? 'Total Traffic' : '累计流量', fmtBytes(r.total_bytes)]
					]
				};
				labelTextMap[pinId] = r.cc + (r.min_latency_ms != null ? (' · ' + r.min_latency_ms + 'ms') : (' · ' + r.node_count));
			});
			model.direct_egress.regions.forEach(function(dr) {
				var info = getCCInfo(dr.cc);
				var pinId = 'direct:' + dr.cc;
				pinMeta[pinId] = {
					cc: dr.cc,
					title: info.label,
					subtitle: en ? 'Direct Egress' : '直连分流出口',
					rows: [
						[en ? 'Active Direct' : '活跃直连', en ? String(dr.active_flows) : (String(dr.active_flows) + ' 条')],
						[en ? 'Domestic RTT' : '国内延迟', model.direct_egress.cn_ms != null ? (model.direct_egress.cn_ms + ' ms') : '--'],
						[en ? 'Sample Hosts' : '样本目标', dr.sample_hosts.length ? dr.sample_hosts.slice(0, 2).join(', ') : (en ? 'None' : '无')]
					]
				};
				labelTextMap[pinId] = dr.cc + (en ? ' Direct ' : ' 直连 ') + dr.active_flows;
			});
		}
		if (showIngress) {
			if (model.trusted_proxies.length > 0 || model.lucky) {
				pinMeta['ingress:proxy'] = {
					title: model.lucky ? (en ? 'Lucky Reverse Proxy' : 'Lucky 反向代理') : (en ? 'Trusted Reverse Proxy' : '受信任反向代理'),
					subtitle: model.realip_ok ? (en ? 'Real-IP Passthrough OK' : 'Real-IP 透传正常') : (en ? 'Real-IP Unpatched' : 'Real-IP 未补丁'),
					rows: [
						[en ? 'Trusted Nodes' : '受信任节点', en ? String(model.trusted_proxies.length) : (String(model.trusted_proxies.length) + ' 个')],
						[en ? 'Address' : '代表地址', tp0.ip ? (this.maskWanIp ? maskIp(tp0.ip) : tp0.ip) : (model.lucky ? '127.0.0.1:1443' : '--')],
						[en ? 'ISP' : '所属运营商', tp0.isp || (model.lucky ? (en ? 'Local Reverse Proxy' : '本机逆向代理') : '--')]
					]
				};
				labelTextMap['ingress:proxy'] = model.lucky
					? (en ? 'Proxy · Lucky' : '反代 · Lucky')
					: ((en ? 'Proxy · ' : '反代 · ') + model.trusted_proxies.length);
			}
			if (model.wg.available && (model.wg.running || model.wg.listening || model.wg.peer_count > 0)) {
				var wgLive0 = model.wg.running && model.wg.listening;
				pinMeta['ingress:wg'] = {
					title: en ? 'WireGuard Home Tunnel' : 'WireGuard Home 隧道',
					subtitle: wgLive0 ? (en ? 'Listening · Ready' : '监听中 · 远端接入就绪') : (model.wg.running ? (en ? 'Running' : '运行中') : (en ? 'Stopped' : '已停用')),
					rows: [
						[en ? 'Peers' : '对端设备', en ? String(model.wg.peer_count) : (String(model.wg.peer_count) + ' 台')],
						[en ? 'Listen Port' : '监听端口', model.wg.listen_port ? String(model.wg.listen_port) : '--'],
						[en ? 'Endpoint' : '出口域名', model.wg.endpoint_host || '--']
					]
				};
				labelTextMap['ingress:wg'] = 'WG · ' + model.wg.peer_count + (en ? ' peers' : ' 节点');
			}
			atkList.forEach(function(ac) {
				if (!ac || !ac.cc) return;
				var cc = String(ac.cc).toUpperCase();
				var info = getCCInfo(cc);
				var cnt = Number(ac.count) || 0;
				var atkId = 'attack:' + cc;
				pinMeta[atkId] = {
					cc: cc,
					title: info.label,
					subtitle: en ? '24h Blocked Origins' : '24h 入侵拦截源',
					rows: [
						[en ? 'Failed / Blocked' : '失败/拦截次数', en ? String(cnt) : (String(cnt) + ' 次')],
						[en ? '24h Auto-Ban' : '24h 自动封禁', String(model.auto_24h) + ' IP'],
						[en ? 'Status' : '防御状态', en ? 'Dropped at WAN' : '已在网关外沿拦截']
					]
				};
				labelTextMap[atkId] = cc + ' · ' + cnt;
			});
		}
		pinMeta['hub:hub'] = {
			title: (en ? 'Gateway · ' : '家庭路由 · ') + hubGeo.place,
			subtitle: (hub.wan_up ? (en ? 'WAN Online' : 'WAN 在线') : (en ? 'WAN Offline' : 'WAN 离线')) + (hub.isp ? (' · ' + hub.isp) : ''),
			rows: [
				['WAN IPv4', wanShow],
				['CN / Proxy', (hub.cn_ms != null ? hub.cn_ms + 'ms' : '--') + ' / ' + (hub.proxy_ms != null ? hub.proxy_ms + 'ms' : '--')],
				[en ? 'Loss / DNS' : '丢包 / DNS', (hub.loss_pct || 0) + '% / ' + (hub.dns_ms != null ? hub.dns_ms + 'ms' : '--')]
			]
		};

		var hubSubTxt = (hub.isp || hubGeo.place) + ' · CN ' + (hub.cn_ms != null ? hub.cn_ms + 'ms' : '--') + ' · ' + wgStatusTxt + ' · ' + luckyTxt;
		var egressValTxt = en ? (model.egress_regions.length + ' regions / ' + model.egress_nodes.length + ' nodes') : (model.egress_regions.length + ' 地区 / ' + model.egress_nodes.length + ' 节点');
		var egressSubTxt = en ? (model.active_proxy_flows + ' active · ' + fmtBytes(model.total_proxy_bytes)) : (model.active_proxy_flows + ' 活跃流 · ' + fmtBytes(model.total_proxy_bytes));
		var directValTxt = en ? (model.active_direct_flows + ' active') : (model.active_direct_flows + ' 活跃直连');
		var directSubTxt = en ? (model.direct_egress.regions.length + ' regions · CN ' + (model.direct_egress.cn_ms != null ? model.direct_egress.cn_ms + 'ms' : '--')) : (model.direct_egress.regions.length + ' 目的地区 · CN ' + (model.direct_egress.cn_ms != null ? model.direct_egress.cn_ms + 'ms' : '--'));
		var atkValTxt = en ? ('24h Ban ' + model.auto_24h + ' / Fail ' + model.fail_24h) : ('24h 拦截 ' + model.auto_24h + ' / 失败 ' + model.fail_24h);
		var atkSubTxt = model.attack_countries.length ? ((en ? 'Top: ' : 'Top 源: ') + model.attack_countries.slice(0, 3).map(function(a) { return a.cc; }).join(', ')) : (en ? 'No attack spikes in 24h' : '过去 24h 无高频入侵');

		var structSig = [
			this.mode, lang, vpKey, selKey,
			this.customZoom ? 1 : 0, this.boxZoomMode ? 1 : 0,
			hubPx[0], hubPx[1], hubGeo.cc, hub.city || hub.province || '', hub.wan_ip ? 1 : 0,
			showEgress ? model.egress_regions.map(function(r) { return r.cc + ':' + (r.active_flows > 0 ? 1 : 0); }).join(',') : '',
			showEgress ? model.direct_egress.regions.map(function(dr) { return dr.cc + ':' + (dr.active_flows > 0 ? 1 : 0); }).join(',') : '',
			(model.trusted_proxies.length > 0 || model.lucky) ? ('1:' + tpCC + ':' + (model.lucky ? 1 : 0)) : '0',
			model.wg.available ? ('1:' + ((model.wg.running || model.wg.listening || model.wg.peer_count > 0) ? 1 : 0) + ':' + ((model.wg.running && model.wg.listening) ? 1 : 0)) : '0',
			showIngress ? atkList.map(function(ac) { return ac && ac.cc ? String(ac.cc).toUpperCase() : ''; }).join(',') : ''
		].join('|');

		// Zero-Animation-Restart Map Patching: preserve <svg>, arc animations, hover tooltip, and scroll
		if (mountedStage && structSig === this._lastStructSig) {
			this._pinMeta = pinMeta;
			var setTxt = function(el, txt) {
				if (!el) return;
				var s = String(txt == null ? '' : txt);
				if (s === '') {
					if (el.textContent !== '') el.textContent = '';
					return;
				}
				if (el.childNodes.length === 1 && el.firstChild.nodeType === 3) {
					if (el.firstChild.nodeValue !== s) el.firstChild.nodeValue = s;
				} else if (el.textContent !== s) {
					el.textContent = s;
				}
			};
			setTxt(body.querySelector('#zora-pm-wan-mask-btn'), this.maskWanIp ? (en ? 'Show' : '显示') : (en ? 'Mask' : '脱敏'));
			setTxt(body.querySelector('.zora-pm-pill.is-hub .zora-pm-pill-val'), wanShow);
			setTxt(body.querySelector('.zora-pm-pill.is-hub .zora-pm-pill-sub'), hubSubTxt);
			setTxt(body.querySelector('.zora-pm-pill.is-egress .zora-pm-pill-val'), egressValTxt);
			setTxt(body.querySelector('.zora-pm-pill.is-egress .zora-pm-pill-sub'), egressSubTxt);
			setTxt(body.querySelector('.zora-pm-pill.is-direct .zora-pm-pill-val'), directValTxt);
			setTxt(body.querySelector('.zora-pm-pill.is-direct .zora-pm-pill-sub'), directSubTxt);
			setTxt(body.querySelector('.zora-pm-pill.is-attack .zora-pm-pill-val'), atkValTxt);
			setTxt(body.querySelector('.zora-pm-pill.is-attack .zora-pm-pill-sub'), atkSubTxt);

			var chipsEl = body.querySelector('#zora-pm-chips');
			if (chipsEl) {
				var proxyChipLbl = chipsEl.querySelector('[data-pm-open-kind="ingress"][data-pm-open-key="proxy"] span:last-child');
				if (proxyChipLbl) {
					setTxt(proxyChipLbl, model.lucky ? (en ? 'Lucky Proxy' : 'Lucky 反代') : ((en ? 'Proxy ×' : '反代 ×') + model.trusted_proxies.length));
				}
				var wgChipLbl = chipsEl.querySelector('[data-pm-open-kind="ingress"][data-pm-open-key="wg"] span:last-child');
				if (wgChipLbl) {
					setTxt(wgChipLbl, 'WG · ' + model.wg.peer_count);
				}
				var egressByCC = {};
				model.egress_regions.forEach(function(r) { egressByCC[r.cc] = r; });
				chipsEl.querySelectorAll('[data-pm-open-kind="egress"]').forEach(function(btn) {
					var cc = btn.getAttribute('data-pm-open-key');
					var r = cc ? egressByCC[cc] : null;
					if (!r) return;
					setTxt(btn.querySelector('.zora-pm-chip-meta'), r.node_count + (r.min_latency_ms != null ? (' · ' + r.min_latency_ms + 'ms') : ''));
				});
				var directByCC = {};
				model.direct_egress.regions.forEach(function(dr) { directByCC[dr.cc] = dr; });
				chipsEl.querySelectorAll('[data-pm-open-kind="direct"]').forEach(function(btn) {
					var cc = btn.getAttribute('data-pm-open-key');
					var dr = cc ? directByCC[cc] : null;
					if (!dr) return;
					setTxt(btn.querySelector('.zora-pm-chip-meta'), String(dr.active_flows));
				});
			}

			mountedStage.querySelectorAll('[data-pm-label-id]').forEach(function(lblEl) {
				var lid = lblEl.getAttribute('data-pm-label-id');
				if (lid && labelTextMap[lid] != null) setTxt(lblEl, labelTextMap[lid]);
			});

			this._lastRenderSig = renderSig;
			return;
		}

		var prevChips = body.querySelector('#zora-pm-chips');
		var prevChipsScrollLeft = prevChips ? prevChips.scrollLeft : 0;
		var prevBodyScrollTop = body.scrollTop || 0;

		var s = viewportScale(this.vp);
		var isZoomed = this.vp.w < 760;
		var viewBox = formatViewBox(this.vp);

		// Pre-compute deterministic micro-separation (spiderfy) for stacked same-CC layers
		var ccSlots = {};
		function registerCCSlot(cc, layer) {
			if (!cc) return;
			if (!ccSlots[cc]) ccSlots[cc] = [];
			if (ccSlots[cc].indexOf(layer) === -1) ccSlots[cc].push(layer);
		}
		if (showEgress) {
			model.egress_regions.forEach(function(r) { registerCCSlot(r.cc, 'egress'); });
			model.direct_egress.regions.forEach(function(dr) {
				if (dr.cc !== hubGeo.cc) registerCCSlot(dr.cc, 'direct');
			});
		}
		if (showIngress) {
			atkList.forEach(function(ac) {
				if (ac && ac.cc) registerCCSlot(String(ac.cc).toUpperCase(), 'attack');
			});
			if (model.trusted_proxies.length > 0) {
				if (tpCC && tpCC !== hubGeo.cc && CC_COORDS[tpCC]) {
					registerCCSlot(tpCC, 'proxy');
				}
			}
		}
		function applySpiderfy(pt, cc, layer) {
			var slots = ccSlots[cc];
			if (!slots || slots.length < 2) return pt;
			var slotIdx = slots.indexOf(layer);
			if (slotIdx < 0) return pt;
			var dx = 0;
			var dy = 0;
			if (slots.length === 2) {
				var sign = slotIdx === 0 ? -1 : 1;
				dx = sign * 3.2 * s;
				dy = sign * 1.6 * s;
			} else {
				var angle = (-90 + slotIdx * (360 / slots.length)) * Math.PI / 180;
				var radius = (slots.length === 3 ? 3.8 : 4.2) * s;
				dx = Math.cos(angle) * radius;
				dy = Math.sin(angle) * radius;
			}
			return [
				Math.round((pt[0] + dx) * 10) / 10,
				Math.round((pt[1] + dy) * 10) / 10
			];
		}

		var arcsSvg = [];
		var flowArcsSvg = [];
		var arcHitsSvg = [];
		var nodesSvg = [];
		var labelCandidates = [];
		var arcHitSw = (11 * s).toFixed(2);

		// --- 1) Proxy Egress Arcs & Region Pins ---
		if (showEgress) {
			model.egress_regions.forEach(function(r, idx) {
				var info = getCCInfo(r.cc);
				var pt = projectLonLat(info.lon, info.lat);
				// Avoid zero-length collision if a node resolves to exact same spot as Hub
				if (Math.abs(pt[0] - hubPx[0]) < 4 && Math.abs(pt[1] - hubPx[1]) < 4) {
					pt = [Math.round((pt[0] + 14 * s) * 10) / 10, Math.round((pt[1] + 8 * s) * 10) / 10];
				}
				pt = applySpiderfy(pt, r.cc, 'egress');
				var arc = buildArcGeometry(hubPx, pt);
				var sw = Math.min(3.6, Math.max(1.4, 1.4 + Math.log10(1 + (r.total_bytes || 0) / 1048576) * 0.65 + (r.active_flows > 0 ? 0.4 : 0))) * s;
				var isAct = r.active_flows > 0;
				var pinId = 'egress:' + r.cc;

				arcsSvg.push(
					'<path class="zora-pm-arc is-egress' + (isAct ? ' is-active' : '') + '" data-pm-arc-id="' + esc(pinId) + '" d="' + arc.d + '" stroke-width="' + sw.toFixed(2) + '" />'
				);
				if (isAct) {
					flowArcsSvg.push(
						'<path class="zora-pm-arc-flow is-egress" d="' + arc.d + '" stroke-width="' + Math.max(1.2 * s, sw * 0.72).toFixed(2) + '" stroke-dasharray="' + (5 * s).toFixed(1) + ' ' + (11 * s).toFixed(1) + '" />'
					);
				}
				arcHitsSvg.push(
					'<path class="zora-pm-arc-hit" d="' + arc.d + '" data-pm-kind="egress" data-pm-cc="' + esc(r.cc) + '" data-pm-key="' + esc(r.cc) + '" data-pm-id="' + esc(pinId) + '" stroke="transparent" stroke-width="' + arcHitSw + '" fill="none" />'
				);

				var isSel = !!(this.selected && this.selected.kind === 'egress' && this.selected.key === r.cc);
				var rad = (isAct ? 5.2 : 3.9) * s;
				if (r.total_bytes > 1073741824) rad += 0.9 * s;
				if (isSel) rad += 1.0 * s;
				var hitRad = Math.max(10 * s, rad + 5 * s);

				nodesSvg.push(
					'<g class="zora-pm-node is-egress' + (isAct ? ' is-active' : '') + (isSel ? ' is-selected' : '') + '" ' +
					'data-pm-kind="egress" data-pm-cc="' + esc(r.cc) + '" data-pm-key="' + esc(r.cc) + '" data-pm-id="' + esc(pinId) + '" ' +
					'tabindex="0" role="button" aria-label="' + esc(info.label + (en ? ' Proxy Egress' : ' 代理出口')) + '">' +
						'<circle class="zora-pm-hit" cx="' + pt[0] + '" cy="' + pt[1] + '" r="' + hitRad.toFixed(1) + '" fill="transparent" />' +
						(isAct ? '<circle class="zora-pm-halo is-egress" cx="' + pt[0] + '" cy="' + pt[1] + '" r="' + (rad + 4.2 * s).toFixed(1) + '" />' : '') +
						'<circle class="zora-pm-dot" cx="' + pt[0] + '" cy="' + pt[1] + '" r="' + rad.toFixed(1) + '" />' +
					'</g>'
				);

				if (isAct || idx < 10 || isZoomed || isSel) {
					var off = LABEL_OFFSETS[r.cc] || [8, -5, 'start'];
					var latBonus = r.min_latency_ms != null ? Math.max(0, 300 - Math.min(300, r.min_latency_ms)) : 0;
					var prio = (isSel ? 900000 : (isAct ? 200000 : 10000)) +
						r.active_flows * 1500 +
						Math.log10(1 + (r.total_bytes || 0)) * 80 +
						r.node_count * 40 +
						latBonus * 0.5;
					labelCandidates.push({
						id: pinId,
						x: pt[0] + off[0] * s,
						y: pt[1] + off[1] * s,
						anchor: off[2],
						fontSize: 8.5 * s,
						text: labelTextMap[pinId],
						cls: 'is-egress',
						priority: prio,
						force: isSel
					});
				}
			}, this);

			// --- 2) Direct Egress Arcs & Pins ---
			model.direct_egress.regions.forEach(function(dr) {
				var info = getCCInfo(dr.cc);
				var pt;
				if (dr.cc === hubGeo.cc) {
					// Domestic direct loop anchor offset inside China so arc is clean & never collides with Hub
					var domLon = (hubGeo.lon > 108) ? (hubGeo.lon - 15) : (hubGeo.lon + 14);
					var domLat = (hubGeo.lat > 32) ? (hubGeo.lat - 3) : (hubGeo.lat + 4);
					pt = projectLonLat(domLon, domLat);
				} else {
					pt = projectLonLat(info.lon, info.lat);
					pt = applySpiderfy(pt, dr.cc, 'direct');
				}
				var arc = buildArcGeometry(hubPx, pt, -1);
				var sw = Math.min(2.8, Math.max(1.3, 1.3 + Math.log10(1 + dr.active_flows) * 1.1)) * s;
				var isAct = dr.active_flows > 0;
				var pinId = 'direct:' + dr.cc;

				arcsSvg.push(
					'<path class="zora-pm-arc is-direct' + (isAct ? ' is-active' : '') + '" data-pm-arc-id="' + esc(pinId) + '" d="' + arc.d + '" stroke-width="' + sw.toFixed(2) + '" />'
				);
				if (isAct) {
					flowArcsSvg.push(
						'<path class="zora-pm-arc-flow is-direct" d="' + arc.d + '" stroke-width="' + Math.max(1.1 * s, sw * 0.72).toFixed(2) + '" stroke-dasharray="' + (4 * s).toFixed(1) + ' ' + (10 * s).toFixed(1) + '" />'
					);
				}
				arcHitsSvg.push(
					'<path class="zora-pm-arc-hit" d="' + arc.d + '" data-pm-kind="direct" data-pm-cc="' + esc(dr.cc) + '" data-pm-key="' + esc(dr.cc) + '" data-pm-id="' + esc(pinId) + '" stroke="transparent" stroke-width="' + arcHitSw + '" fill="none" />'
				);

				var isSel = !!(this.selected && this.selected.kind === 'direct' && this.selected.key === dr.cc);
				var rad = (isAct ? 4.1 : 3.2) * s + (isSel ? 0.9 * s : 0);
				var hitRad = Math.max(10 * s, rad + 5 * s);

				nodesSvg.push(
					'<g class="zora-pm-node is-direct' + (isAct ? ' is-active' : '') + (isSel ? ' is-selected' : '') + '" ' +
					'data-pm-kind="direct" data-pm-cc="' + esc(dr.cc) + '" data-pm-key="' + esc(dr.cc) + '" data-pm-id="' + esc(pinId) + '" ' +
					'tabindex="0" role="button" aria-label="' + esc(info.label + (en ? ' Direct Egress' : ' 直连出口')) + '">' +
						'<circle class="zora-pm-hit" cx="' + pt[0] + '" cy="' + pt[1] + '" r="' + hitRad.toFixed(1) + '" fill="transparent" />' +
						'<circle class="zora-pm-dot" cx="' + pt[0] + '" cy="' + pt[1] + '" r="' + rad.toFixed(1) + '" />' +
					'</g>'
				);

				if (dr.cc === hubGeo.cc || isAct || isZoomed || isSel) {
					var offD = DIRECT_LABEL_OFFSETS[dr.cc] || [-7, 11, 'end'];
					labelCandidates.push({
						id: pinId,
						x: pt[0] + offD[0] * s,
						y: pt[1] + offD[1] * s,
						anchor: offD[2],
						fontSize: 8.2 * s,
						text: labelTextMap[pinId],
						cls: 'is-direct',
						priority: (isSel ? 890000 : (dr.cc === hubGeo.cc ? 150000 : 80000)) + dr.active_flows * 400,
						force: isSel
					});
				}
			}, this);
		}

		// --- 3) Ingress Arcs & Pins (Trusted Proxy / Lucky, WireGuard, Attacks) ---
		if (showIngress) {
			// 3a) Trusted Reverse Proxy / Lucky
			if (model.trusted_proxies.length > 0 || model.lucky) {
				var tpPt;
				if (tpCC && tpCC !== hubGeo.cc && CC_COORDS[tpCC]) {
					tpPt = projectLonLat(CC_COORDS[tpCC][0], CC_COORDS[tpCC][1]);
					tpPt = applySpiderfy(tpPt, tpCC, 'proxy');
				} else {
					tpPt = [
						Math.round((hubPx[0] - 46 * s) * 10) / 10,
						Math.round((hubPx[1] + 22 * s) * 10) / 10
					];
				}
				var tpArc = buildArcGeometry(tpPt, hubPx, -1);
				var tpId = 'ingress:proxy';
				arcsSvg.push('<path class="zora-pm-arc is-ingress is-active" data-pm-arc-id="' + tpId + '" d="' + tpArc.d + '" stroke-width="' + (1.8 * s).toFixed(2) + '" />');
				flowArcsSvg.push('<path class="zora-pm-arc-flow is-ingress" d="' + tpArc.d + '" stroke-width="' + (1.3 * s).toFixed(2) + '" stroke-dasharray="' + (4.5 * s).toFixed(1) + ' ' + (9.5 * s).toFixed(1) + '" />');
				arcHitsSvg.push('<path class="zora-pm-arc-hit" d="' + tpArc.d + '" data-pm-kind="ingress" data-pm-key="proxy" data-pm-id="' + tpId + '" stroke="transparent" stroke-width="' + arcHitSw + '" fill="none" />');

				var tpSel = !!(this.selected && this.selected.kind === 'ingress' && this.selected.key === 'proxy');
				var tpRad = 4.2 * s;
				var tpHitRad = Math.max(10 * s, tpRad + 5 * s);

				nodesSvg.push(
					'<g class="zora-pm-node is-ingress is-active' + (tpSel ? ' is-selected' : '') + '" ' +
					'data-pm-kind="ingress" data-pm-key="proxy" data-pm-id="' + tpId + '" ' +
					'tabindex="0" role="button" aria-label="' + (en ? 'Reverse Proxy Ingress' : '反向代理入口') + '">' +
						'<circle class="zora-pm-hit" cx="' + tpPt[0] + '" cy="' + tpPt[1] + '" r="' + tpHitRad.toFixed(1) + '" fill="transparent" />' +
						'<circle class="zora-pm-halo is-ingress" cx="' + tpPt[0] + '" cy="' + tpPt[1] + '" r="' + (7.5 * s).toFixed(1) + '" />' +
						'<circle class="zora-pm-dot" cx="' + tpPt[0] + '" cy="' + tpPt[1] + '" r="' + tpRad.toFixed(1) + '" />' +
					'</g>'
				);
				labelCandidates.push({
					id: tpId,
					x: tpPt[0] - 6 * s,
					y: tpPt[1] + 12 * s,
					anchor: 'end',
					fontSize: 8.2 * s,
					text: labelTextMap[tpId],
					cls: 'is-ingress',
					priority: tpSel ? 910000 : 500000,
					force: tpSel
				});
			}

			// 3b) WireGuard Home Tunnel
			if (model.wg.available && (model.wg.running || model.wg.listening || model.wg.peer_count > 0)) {
				var wgPt = [
					Math.round((hubPx[0] - 42 * s) * 10) / 10,
					Math.round((hubPx[1] - 25 * s) * 10) / 10
				];
				var wgArc = buildArcGeometry(wgPt, hubPx, 1);
				var wgLive = model.wg.running && model.wg.listening;
				var wgId = 'ingress:wg';
				arcsSvg.push('<path class="zora-pm-arc is-wg' + (wgLive ? ' is-active' : '') + '" data-pm-arc-id="' + wgId + '" d="' + wgArc.d + '" stroke-width="' + (1.7 * s).toFixed(2) + '" />');
				if (wgLive) {
					flowArcsSvg.push('<path class="zora-pm-arc-flow is-wg" d="' + wgArc.d + '" stroke-width="' + (1.25 * s).toFixed(2) + '" stroke-dasharray="' + (4 * s).toFixed(1) + ' ' + (9 * s).toFixed(1) + '" />');
				}
				arcHitsSvg.push('<path class="zora-pm-arc-hit" d="' + wgArc.d + '" data-pm-kind="ingress" data-pm-key="wg" data-pm-id="' + wgId + '" stroke="transparent" stroke-width="' + arcHitSw + '" fill="none" />');

				var wgSel = !!(this.selected && this.selected.kind === 'ingress' && this.selected.key === 'wg');
				var wgRad = 4.0 * s;
				var wgHitRad = Math.max(10 * s, wgRad + 5 * s);

				nodesSvg.push(
					'<g class="zora-pm-node is-wg' + (wgLive ? ' is-active' : '') + (wgSel ? ' is-selected' : '') + '" ' +
					'data-pm-kind="ingress" data-pm-key="wg" data-pm-id="' + wgId + '" ' +
					'tabindex="0" role="button" aria-label="' + (en ? 'WireGuard Tunnel Ingress' : 'WireGuard 隧道入口') + '">' +
						'<circle class="zora-pm-hit" cx="' + wgPt[0] + '" cy="' + wgPt[1] + '" r="' + wgHitRad.toFixed(1) + '" fill="transparent" />' +
						'<circle class="zora-pm-dot" cx="' + wgPt[0] + '" cy="' + wgPt[1] + '" r="' + wgRad.toFixed(1) + '" />' +
					'</g>'
				);
				labelCandidates.push({
					id: wgId,
					x: wgPt[0] - 6 * s,
					y: wgPt[1] - 7 * s,
					anchor: 'end',
					fontSize: 8.2 * s,
					text: labelTextMap[wgId],
					cls: 'is-wg',
					priority: wgSel ? 910000 : 490000,
					force: wgSel
				});
			}

			// 3c) 24h Blocked / Attack Origins
			atkList.forEach(function(ac) {
				if (!ac || !ac.cc) return;
				var cc = String(ac.cc).toUpperCase();
				var info = getCCInfo(cc);
				var pt = projectLonLat(info.lon, info.lat);
				if (Math.abs(pt[0] - hubPx[0]) < 8 && Math.abs(pt[1] - hubPx[1]) < 8) {
					pt = [Math.round((pt[0] + 22 * s) * 10) / 10, Math.round((pt[1] + 18 * s) * 10) / 10];
				}
				pt = applySpiderfy(pt, cc, 'attack');
				var fullArc = buildArcGeometry(pt, hubPx);
				// Terminate arc cleanly at a shield-block perimeter ~14px before reaching Hub
				var stopT = Math.max(0.55, Math.min(0.92, 1 - (14 * s) / Math.max(18 * s, fullArc.dist)));
				var endPt = pointOnQuadArc(pt, [fullArc.cx, fullArc.cy], hubPx, stopT);
				var segArc = buildArcGeometry(pt, endPt);
				var isSel = !!(this.selected && this.selected.kind === 'attack' && this.selected.key === cc);
				var op = (this.mode === 'ingress') ? '0.88' : '0.52';
				var atkId = 'attack:' + cc;

				arcsSvg.push(
					'<path class="zora-pm-arc is-attack" data-pm-arc-id="' + esc(atkId) + '" d="' + segArc.d + '" stroke-width="' + (1.35 * s).toFixed(2) + '" stroke-dasharray="' + (3.5 * s).toFixed(1) + ' ' + (4.5 * s).toFixed(1) + '" style="opacity:' + op + ';" />'
				);
				arcHitsSvg.push(
					'<path class="zora-pm-arc-hit" d="' + segArc.d + '" data-pm-kind="attack" data-pm-cc="' + esc(cc) + '" data-pm-key="' + esc(cc) + '" data-pm-id="' + esc(atkId) + '" stroke="transparent" stroke-width="' + arcHitSw + '" fill="none" />'
				);

				// Perpendicular shield-block tick at endPt
				var tdx = hubPx[0] - endPt[0];
				var tdy = hubPx[1] - endPt[1];
				var td = Math.sqrt(tdx * tdx + tdy * tdy) || 1;
				var px = (-tdy / td) * 3.8 * s;
				var py = (tdx / td) * 3.8 * s;
				arcsSvg.push(
					'<line class="zora-pm-shield-tick" x1="' + (endPt[0] - px).toFixed(1) + '" y1="' + (endPt[1] - py).toFixed(1) + '" x2="' + (endPt[0] + px).toFixed(1) + '" y2="' + (endPt[1] + py).toFixed(1) + '" stroke-width="' + (1.7 * s).toFixed(2) + '" style="opacity:' + op + ';" />'
				);

				var cnt = Number(ac.count) || 0;
				var atkRad = (3.2 + Math.min(1.6, Math.log10(1 + cnt) * 0.8)) * s;
				var atkHitRad = Math.max(10 * s, atkRad + 5 * s);

				nodesSvg.push(
					'<g class="zora-pm-node is-attack' + (isSel ? ' is-selected' : '') + '" ' +
					'data-pm-kind="attack" data-pm-cc="' + esc(cc) + '" data-pm-key="' + esc(cc) + '" data-pm-id="' + esc(atkId) + '" ' +
					'tabindex="0" role="button" aria-label="' + esc(info.label + (en ? ' Attack Origin' : ' 攻击源')) + '">' +
						'<circle class="zora-pm-hit" cx="' + pt[0] + '" cy="' + pt[1] + '" r="' + atkHitRad.toFixed(1) + '" fill="transparent" />' +
						'<circle class="zora-pm-dot" cx="' + pt[0] + '" cy="' + pt[1] + '" r="' + atkRad.toFixed(1) + '" />' +
					'</g>'
				);

				if (this.mode === 'ingress' || isZoomed || isSel) {
					var offA = LABEL_OFFSETS[cc] || [7, -4, 'start'];
					labelCandidates.push({
						id: atkId,
						x: pt[0] + offA[0] * s,
						y: pt[1] + offA[1] * s,
						anchor: offA[2],
						fontSize: 8.0 * s,
						text: labelTextMap[atkId],
						cls: 'is-attack',
						priority: (isSel ? 880000 : 50000) + cnt * 10,
						force: isSel
					});
				}
			}, this);
		}

		// --- 4) Home Router Hub Beacon ---
		var hubSel = !!(this.selected && (this.selected.kind === 'hub' || this.selected.kind === 'ingress'));
		var hubSvg =
			'<g class="zora-pm-hub' + (hubSel ? ' is-selected' : '') + '" data-pm-kind="hub" data-pm-key="hub" data-pm-id="hub:hub" tabindex="0" role="button" aria-label="' + (en ? 'Gateway' : '家庭路由网关') + '">' +
				'<circle class="zora-pm-hit" cx="' + hubPx[0] + '" cy="' + hubPx[1] + '" r="' + (12 * s).toFixed(1) + '" fill="transparent" />' +
				'<circle class="zora-pm-hub-pulse" cx="' + hubPx[0] + '" cy="' + hubPx[1] + '" r="' + (12 * s).toFixed(1) + '" />' +
				'<circle class="zora-pm-hub-ring" cx="' + hubPx[0] + '" cy="' + hubPx[1] + '" r="' + (7.5 * s).toFixed(1) + '" stroke-width="' + (1.5 * s).toFixed(2) + '" />' +
				'<circle class="zora-pm-hub-core" cx="' + hubPx[0] + '" cy="' + hubPx[1] + '" r="' + (4.2 * s).toFixed(1) + '" />' +
			'</g>';
		labelCandidates.push({
			x: hubPx[0] + 9 * s,
			y: hubPx[1] + 3 * s,
			anchor: 'start',
			fontSize: 8.8 * s,
			text: hub.city || hub.province || (en ? 'Gateway' : '家庭路由'),
			cls: 'is-hub',
			priority: 1000000,
			force: true
		});
		var labelsSvg = cullLabelCandidates(labelCandidates, s);

		var svgHtml =
			'<svg class="zora-pm-svg" viewBox="' + viewBox + '" style="--pm-s:' + s.toFixed(3) + ';" preserveAspectRatio="xMidYMid meet" role="img" aria-label="' + (en ? 'Zora Network Topology Map' : 'Zora 代理出入口拓扑地图') + '">' +
				'<defs>' +
					'<pattern id="zora-pm-dots" width="5" height="5" patternUnits="userSpaceOnUse">' +
						'<circle cx="2.5" cy="2.5" r="0.85" class="zora-pm-dot-pat" />' +
					'</pattern>' +
				'</defs>' +
				'<path class="zora-pm-graticule" d="' + GRATICULE_PATH_D + '" stroke-width="' + (0.65 * s).toFixed(2) + '" />' +
				'<path class="zora-pm-land" d="' + LAND_PATH_D + '" stroke-width="' + (0.75 * s).toFixed(2) + '" />' +
				'<path class="zora-pm-land-dots" d="' + LAND_PATH_D + '" fill="url(#zora-pm-dots)" />' +
				'<g class="zora-pm-arcs-layer">' + arcsSvg.join('') + '</g>' +
				'<g class="zora-pm-flows-layer">' + flowArcsSvg.join('') + '</g>' +
				'<g class="zora-pm-arc-hits-layer">' + arcHitsSvg.join('') + '</g>' +
				'<g class="zora-pm-nodes-layer">' + nodesSvg.join('') + hubSvg + '</g>' +
				'<g class="zora-pm-labels-layer">' + labelsSvg.join('') + '</g>' +
			'</svg>';

		var zoomReadout = (MAP_W / this.vp.w).toFixed(1) + '×';
		var stageCls = 'zora-pm-stage' + (this.boxZoomMode ? ' is-boxzoom' : (this.vp.w < 799 ? ' is-pannable' : ''));
		var controlsHtml =
			'<div class="zora-pm-controls" id="zora-pm-controls" role="toolbar" aria-label="' + esc(en ? 'Map zoom controls' : '地图缩放控制') + '">' +
				'<span class="zora-pm-zoom-badge mono tabular" id="zora-pm-zoom-badge"' + (this.customZoom ? '' : ' hidden') + '>' + esc(zoomReadout) + '</span>' +
				'<button type="button" class="zora-pm-ctrl-btn" data-pm-ctrl="in" title="' + esc(zi18n.t('pm.zoom_in')) + '" aria-label="' + esc(zi18n.t('pm.zoom_in')) + '"' + (this.vp.w <= MIN_VP_W + 0.5 ? ' disabled' : '') + '>' + SVG_ZOOM_IN + '</button>' +
				'<button type="button" class="zora-pm-ctrl-btn" data-pm-ctrl="out" title="' + esc(zi18n.t('pm.zoom_out')) + '" aria-label="' + esc(zi18n.t('pm.zoom_out')) + '"' + (this.vp.w >= MAX_VP_W - 0.5 ? ' disabled' : '') + '>' + SVG_ZOOM_OUT + '</button>' +
				'<button type="button" class="zora-pm-ctrl-btn' + (this.boxZoomMode ? ' is-active' : '') + '" data-pm-ctrl="box" aria-pressed="' + (this.boxZoomMode ? 'true' : 'false') + '" title="' + esc(zi18n.t('pm.box_zoom')) + '" aria-label="' + esc(zi18n.t('pm.box_zoom')) + '">' + SVG_BOX_ZOOM + '</button>' +
				'<button type="button" class="zora-pm-ctrl-btn" data-pm-ctrl="reset" title="' + esc(zi18n.t('pm.reset_view')) + '" aria-label="' + esc(zi18n.t('pm.reset_view')) + '"' + (this.customZoom ? '' : ' hidden') + '>' + SVG_RESET_VIEW + '</button>' +
			'</div>';

		// --- 5) 4-Pill Telemetry Strip ---
		var stripHtml =
			'<div class="zora-pm-strip">' +
				'<div class="zora-pm-pill is-hub">' +
					'<div class="zora-pm-pill-top">' +
						'<span class="zora-pm-pill-label">' + (en ? 'Gateway' : '网关') + '</span>' +
						'<span class="zora-pm-pill-acts">' +
							'<button type="button" class="btn-ghost is-xs is-bare" id="zora-pm-wan-mask-btn" title="' + (en ? 'Toggle WAN IP mask' : '切换 WAN IP 脱敏') + '">' + (this.maskWanIp ? (en ? 'Show' : '显示') : (en ? 'Mask' : '脱敏')) + '</button>' +
							(hub.wan_ip ? '<span style="opacity:0.35;font-size:10px;">·</span><button type="button" class="btn-ghost is-xs is-bare is-accent-txt" id="zora-pm-wan-copy-btn" title="' + (en ? 'Copy WAN IP' : '复制 WAN IP') + '">' + (en ? 'Copy' : '复制') + '</button>' : '') +
						'</span>' +
					'</div>' +
					'<div class="zora-pm-pill-val mono">' + esc(wanShow) + '</div>' +
					'<div class="zora-pm-pill-sub">' + esc(hubSubTxt) + '</div>' +
				'</div>' +
				'<div class="zora-pm-pill is-egress">' +
					'<div class="zora-pm-pill-top"><span class="zora-pm-pill-label">' + (en ? 'Proxy Egress' : '代理出口') + '</span></div>' +
					'<div class="zora-pm-pill-val tabular">' + esc(egressValTxt) + '</div>' +
					'<div class="zora-pm-pill-sub tabular">' + esc(egressSubTxt) + '</div>' +
				'</div>' +
				'<div class="zora-pm-pill is-direct">' +
					'<div class="zora-pm-pill-top"><span class="zora-pm-pill-label">' + (en ? 'Direct' : '直连') + '</span></div>' +
					'<div class="zora-pm-pill-val tabular">' + esc(directValTxt) + '</div>' +
					'<div class="zora-pm-pill-sub tabular">' + esc(directSubTxt) + '</div>' +
				'</div>' +
				'<button type="button" class="zora-pm-pill is-attack" data-pm-open-kind="ingress" data-pm-open-key="attack">' +
					'<div class="zora-pm-pill-top"><span class="zora-pm-pill-label">' + (en ? 'Blocked' : '拦截') + '</span></div>' +
					'<div class="zora-pm-pill-val tabular">' + esc(atkValTxt) + '</div>' +
					'<div class="zora-pm-pill-sub">' + esc(atkSubTxt) + '</div>' +
				'</button>' +
			'</div>';

		// --- 6) Interactive Region & Ingress Chips ---
		var chips = [];
		chips.push(
			'<button type="button" class="zora-pm-chip is-hub' + (this.selected && this.selected.kind === 'hub' ? ' is-selected' : '') + '" data-pm-open-kind="hub" data-pm-open-key="hub">' +
				'<span class="zora-pm-chip-dot is-hub"></span>' +
				'<span>' + (en ? 'Gateway' : '网关') + '</span>' +
			'</button>'
		);
		if (model.trusted_proxies.length > 0 || model.lucky) {
			chips.push(
				'<button type="button" class="zora-pm-chip is-ingress' + (this.selected && this.selected.kind === 'ingress' && this.selected.key === 'proxy' ? ' is-selected' : '') + '" data-pm-open-kind="ingress" data-pm-open-key="proxy">' +
					'<span class="zora-pm-chip-dot is-ingress"></span>' +
					'<span>' + (model.lucky ? (en ? 'Lucky Proxy' : 'Lucky 反代') : ((en ? 'Proxy ×' : '反代 ×') + model.trusted_proxies.length)) + '</span>' +
				'</button>'
			);
		}
		if (model.wg.available) {
			chips.push(
				'<button type="button" class="zora-pm-chip is-wg' + (this.selected && this.selected.kind === 'ingress' && this.selected.key === 'wg' ? ' is-selected' : '') + '" data-pm-open-kind="ingress" data-pm-open-key="wg">' +
					'<span class="zora-pm-chip-dot is-wg"></span>' +
					'<span>WG · ' + model.wg.peer_count + '</span>' +
				'</button>'
			);
		}
		model.egress_regions.forEach(function(r) {
			var isSel = !!(this.selected && this.selected.kind === 'egress' && this.selected.key === r.cc);
			chips.push(
				'<button type="button" class="zora-pm-chip is-egress' + (r.active_flows > 0 ? ' is-live' : '') + (isSel ? ' is-selected' : '') + '" data-pm-open-kind="egress" data-pm-open-key="' + esc(r.cc) + '">' +
					'<span class="mono" style="font-weight:700;color:var(--ink-primary);letter-spacing:0.02em;">' + esc(r.cc) + '</span>' +
					'<span class="mono zora-pm-chip-meta">' + r.node_count + (r.min_latency_ms != null ? (' · ' + r.min_latency_ms + 'ms') : '') + '</span>' +
				'</button>'
			);
		}, this);
		model.direct_egress.regions.slice(0, 4).forEach(function(dr) {
			var info = getCCInfo(dr.cc);
			var isSel = !!(this.selected && this.selected.kind === 'direct' && this.selected.key === dr.cc);
			chips.push(
				'<button type="button" class="zora-pm-chip is-direct' + (isSel ? ' is-selected' : '') + '" data-pm-open-kind="direct" data-pm-open-key="' + esc(dr.cc) + '">' +
					'<span class="zora-pm-chip-dot is-direct"></span>' +
					'<span>' + (en ? 'Direct ' : '直连 ') + esc(info.cc) + '</span>' +
					'<span class="mono zora-pm-chip-meta">' + dr.active_flows + '</span>' +
				'</button>'
			);
		}, this);

		body.innerHTML =
			'<div class="zora-pm-wrap">' +
				'<div class="' + stageCls + '" id="zora-pm-stage">' +
					svgHtml +
					'<div class="zora-pm-box" id="zora-pm-box" hidden></div>' +
					controlsHtml +
					'<div class="zora-pm-tooltip" id="zora-pm-tooltip" hidden></div>' +
				'</div>' +
				stripHtml +
				'<div class="zora-pm-chips" id="zora-pm-chips">' + chips.join('') + '</div>' +
			'</div>';

		if (prevChipsScrollLeft > 0) {
			var newChips = body.querySelector('#zora-pm-chips');
			if (newChips) newChips.scrollLeft = prevChipsScrollLeft;
		}
		if (prevBodyScrollTop > 0) {
			body.scrollTop = prevBodyScrollTop;
		}

		this._pinMeta = pinMeta;
		this._lastStructSig = structSig;
		this._lastRenderSig = renderSig;
		this.bindStageEvents(body);
	},

	bindStageEvents: function(body) {
		var self = this;
		var stage = body.querySelector('#zora-pm-stage') || byId(this.ov, 'zora-pm-stage');
		var svg = stage ? stage.querySelector('.zora-pm-svg') : null;
		var boxEl = stage ? stage.querySelector('#zora-pm-box') : null;
		var tooltip = body.querySelector('#zora-pm-tooltip') || byId(this.ov, 'zora-pm-tooltip');

		var maskBtn = body.querySelector('#zora-pm-wan-mask-btn') || byId(this.ov, 'zora-pm-wan-mask-btn');
		if (maskBtn) {
			maskBtn.addEventListener('click', function(ev) {
				ev.stopPropagation();
				self.maskWanIp = !self.maskWanIp;
				self.render();
			});
		}
		var copyBtn = body.querySelector('#zora-pm-wan-copy-btn') || byId(this.ov, 'zora-pm-wan-copy-btn');
		if (copyBtn) {
			copyBtn.addEventListener('click', function(ev) {
				ev.stopPropagation();
				var curWanIp = self._model && self._model.hub && self._model.hub.wan_ip;
				if (curWanIp) copyText(curWanIp, 'WAN IP');
			});
		}

		function showTip(el, clientX, clientY) {
			if (!stage || !tooltip || self._gestureActive) return;
			var pid = el.getAttribute('data-pm-id');
			var meta = (pid && self._pinMeta) ? self._pinMeta[pid] : null;
			if (!meta) return;

			tooltip.innerHTML =
				'<div class="zora-pm-tt-head" style="display:flex;align-items:center;gap:6px;">' +
					(meta.cc ? ('<span class="zora-pm-cc-badge">' + esc(meta.cc) + '</span>') : '') +
					'<span>' + esc(meta.title) + '</span>' +
				'</div>' +
				'<div class="zora-pm-tt-sub">' + esc(meta.subtitle) + '</div>' +
				'<div class="zora-pm-tt-rows">' +
					meta.rows.map(function(row) {
						return '<div class="zora-pm-tt-row"><span>' + esc(row[0]) + '</span><strong class="mono tabular">' + esc(row[1]) + '</strong></div>';
					}).join('') +
				'</div>';
			tooltip.hidden = false;

			var sr = stage.getBoundingClientRect();
			var tr = tooltip.getBoundingClientRect();
			var er = el.getBoundingClientRect();
			var px = (clientX != null ? clientX : (er.left + er.width / 2)) - sr.left;
			var py = (clientY != null ? clientY : (er.top + er.height / 2)) - sr.top;

			var left = px + 12;
			if (left + tr.width > sr.width - 8) left = Math.max(8, px - tr.width - 12);
			var top = py - tr.height - 10;
			if (top < 8) top = Math.min(sr.height - tr.height - 8, py + 14);
			tooltip.style.left = Math.round(left) + 'px';
			tooltip.style.top = Math.round(top) + 'px';
		}

		function hideTip() {
			if (tooltip) tooltip.hidden = true;
		}

		function setArcHover(pid, on) {
			if (!svg || !pid) return;
			var arcs = svg.querySelectorAll('.zora-pm-arc');
			for (var i = 0; i < arcs.length; i++) {
				if (arcs[i].getAttribute('data-pm-arc-id') === pid) {
					var arcEl = arcs[i];
					arcEl.classList.toggle('is-arc-hover', !!on);
					var baseSw = arcEl.getAttribute('data-base-sw');
					if (!baseSw) {
						baseSw = arcEl.getAttribute('stroke-width') || '1.6';
						arcEl.setAttribute('data-base-sw', baseSw);
					}
					var n = Number(baseSw);
					if (isFinite(n) && n > 0) {
						arcEl.setAttribute('stroke-width', (on ? n * 1.38 : n).toFixed(2));
					}
				}
			}
		}

		body.querySelectorAll('[data-pm-kind]').forEach(function(el) {
			var kind = el.getAttribute('data-pm-kind');
			var key = el.getAttribute('data-pm-key') || el.getAttribute('data-pm-cc') || '';
			var pid = el.getAttribute('data-pm-id') || '';
			el.addEventListener('mouseenter', function(ev) {
				if (self._gestureActive) return;
				setArcHover(pid, true);
				showTip(el, ev.clientX, ev.clientY);
			});
			el.addEventListener('mousemove', function(ev) {
				if (self._gestureActive) return;
				showTip(el, ev.clientX, ev.clientY);
			});
			el.addEventListener('mouseleave', function() {
				setArcHover(pid, false);
				hideTip();
			});
			el.addEventListener('click', function() {
				if (self._didDrag || self.boxZoomMode) return;
				setArcHover(pid, false);
				hideTip();
				self.openRegionDrawer(kind, key);
			});
			// Guard focus/blur/keydown behind tabindex so Blink never treats .zora-pm-arc-hit <path> as focusable
			if (el.hasAttribute('tabindex')) {
				el.addEventListener('focus', function() {
					setArcHover(pid, true);
					showTip(el, null, null);
				});
				el.addEventListener('blur', function() {
					setArcHover(pid, false);
					hideTip();
				});
				el.addEventListener('keydown', function(ev) {
					if (ev.key === 'Enter' || ev.key === ' ') {
						ev.preventDefault();
						setArcHover(pid, false);
						hideTip();
						self.openRegionDrawer(kind, key);
					}
				});
			}
		});

		body.querySelectorAll('[data-pm-open-kind]').forEach(function(btn) {
			btn.addEventListener('click', function() {
				var k = btn.getAttribute('data-pm-open-kind');
				var key = btn.getAttribute('data-pm-open-key') || '';
				self.openRegionDrawer(k, key);
			});
		});

		// Floating Liquid Glass Map Controls Pill
		if (stage) {
			var ctrlWrap = stage.querySelector('#zora-pm-controls');
			if (ctrlWrap) {
				ctrlWrap.addEventListener('pointerdown', function(ev) { ev.stopPropagation(); });
				ctrlWrap.addEventListener('dblclick', function(ev) { ev.stopPropagation(); });
				ctrlWrap.querySelectorAll('[data-pm-ctrl]').forEach(function(btn) {
					btn.addEventListener('click', function(ev) {
						ev.stopPropagation();
						var act = btn.getAttribute('data-pm-ctrl');
						if (act === 'in') {
							self.zoomByFactor(1.55);
						} else if (act === 'out') {
							self.zoomByFactor(1 / 1.55);
						} else if (act === 'box') {
							self.boxZoomMode = !self.boxZoomMode;
							self.applyLiveViewport(stage, svg);
						} else if (act === 'reset') {
							self.customZoom = false;
							self.boxZoomMode = false;
							self.animateViewportTo(self.getPresetViewport(self.zoom), { customZoom: false, preserveAspect: false });
						}
					});
				});
			}

			// Pinch / Cmd or Ctrl + Wheel Zoom (plain wheel passes straight through to page scroll)
			stage.addEventListener('wheel', function(ev) {
				if (!ev.ctrlKey && !ev.metaKey) return;
				if (!svg) return;
				ev.preventDefault();
				self.stopCameraAnim();
				hideTip();

				var anchor = screenToSvg(svg, ev.clientX, ev.clientY);
				if (!anchor) return;
				var dy = Number(ev.deltaY) || 0;
				if (ev.deltaMode === 1) dy *= 16;
				dy = Math.max(-120, Math.min(120, dy));
				var factor = Math.exp(dy * 0.008);
				var newW = Math.max(MIN_VP_W, Math.min(MAX_VP_W, self.vp.w * factor));
				var newH = newW / MAP_ASPECT;
				var rx = (anchor.x - self.vp.x) / self.vp.w;
				var ry = (anchor.y - self.vp.y) / self.vp.h;
				var nextVp = clampViewport({
					x: anchor.x - rx * newW,
					y: anchor.y - ry * newH,
					w: newW,
					h: newH
				});
				self.vp = nextVp;
				self.customZoom = !self.isAtActivePreset(nextVp);
				if (!self._panRaf) {
					self._panRaf = requestAnimationFrame(function() {
						self._panRaf = 0;
						self.applyLiveViewport(stage, svg);
					});
				}
				self.scheduleZoomRender(120);
			}, { passive: false });

			// Double-Click empty map space to Zoom In 1.8x centered at cursor
			stage.addEventListener('dblclick', function(ev) {
				if (!svg) return;
				if (ev.target && ev.target.closest && (ev.target.closest('.zora-pm-controls') || ev.target.closest('[data-pm-kind]'))) {
					return;
				}
				var anchor = screenToSvg(svg, ev.clientX, ev.clientY);
				if (!anchor) return;
				hideTip();
				self.zoomByFactor(1.8, anchor, true);
			});

			// Box-Select Zoom (armed or Shift+drag) & Drag-to-Pan (when zoomed in)
			stage.addEventListener('pointerdown', function(ev) {
				if (ev.button !== 0 || !svg) return;
				if (ev.target && ev.target.closest && ev.target.closest('.zora-pm-controls')) return;

				var isBox = !!(self.boxZoomMode || ev.shiftKey);
				var isPan = !isBox && self.vp.w < 799;
				if (!isBox && !isPan) return;

				if (isBox) ev.preventDefault();

				var startX = ev.clientX;
				var startY = ev.clientY;
				var startVp = Object.assign({}, self.vp);
				var startCtm = svg.getScreenCTM && svg.getScreenCTM();
				var scaleX = (startCtm && startCtm.a) ? startCtm.a : 1;
				var scaleY = (startCtm && startCtm.d) ? startCtm.d : 1;
				var stageRect = stage.getBoundingClientRect();
				var moved = false;
				var curX = startX;
				var curY = startY;

				function onMove(me) {
					curX = me.clientX;
					curY = me.clientY;
					var dist = Math.hypot(curX - startX, curY - startY);
					if (!moved) {
						if (dist < 5) return;
						moved = true;
						self._didDrag = true;
						self._gestureActive = true;
						self.stopCameraAnim();
						hideTip();
						if (isPan) stage.classList.add('is-panning');
					}

					if (isBox && boxEl) {
						var x0 = Math.max(0, Math.min(stageRect.width, Math.min(startX, curX) - stageRect.left));
						var y0 = Math.max(0, Math.min(stageRect.height, Math.min(startY, curY) - stageRect.top));
						var x1 = Math.max(0, Math.min(stageRect.width, Math.max(startX, curX) - stageRect.left));
						var y1 = Math.max(0, Math.min(stageRect.height, Math.max(startY, curY) - stageRect.top));
						boxEl.hidden = false;
						boxEl.style.left = x0.toFixed(1) + 'px';
						boxEl.style.top = y0.toFixed(1) + 'px';
						boxEl.style.width = Math.max(0, x1 - x0).toFixed(1) + 'px';
						boxEl.style.height = Math.max(0, y1 - y0).toFixed(1) + 'px';
					} else if (isPan) {
						var dxSvg = (curX - startX) / scaleX;
						var dySvg = (curY - startY) / scaleY;
						var nextVp = clampViewport({
							x: startVp.x - dxSvg,
							y: startVp.y - dySvg,
							w: startVp.w,
							h: startVp.h
						}, false);
						self.vp = nextVp;
						self.customZoom = !self.isAtActivePreset(nextVp);
						if (!self._panRaf) {
							self._panRaf = requestAnimationFrame(function() {
								self._panRaf = 0;
								self.applyLiveViewport(stage, svg);
							});
						}
					}
				}

				function onEnd(ue) {
					window.removeEventListener('pointermove', onMove);
					window.removeEventListener('pointerup', onEnd);
					window.removeEventListener('pointercancel', onEnd);

					stage.classList.remove('is-panning');
					self._gestureActive = false;

					var zoomedByBox = false;
					if (isBox && boxEl) {
						boxEl.hidden = true;
						if (moved && ue.type !== 'pointercancel') {
							var bx0 = Math.max(stageRect.left, Math.min(stageRect.right, Math.min(startX, curX)));
							var by0 = Math.max(stageRect.top, Math.min(stageRect.bottom, Math.min(startY, curY)));
							var bx1 = Math.max(stageRect.left, Math.min(stageRect.right, Math.max(startX, curX)));
							var by1 = Math.max(stageRect.top, Math.min(stageRect.bottom, Math.max(startY, curY)));
							if ((bx1 - bx0) >= 12 && (by1 - by0) >= 12) {
								var p0 = screenToSvg(svg, bx0, by0);
								var p1 = screenToSvg(svg, bx1, by1);
								if (p0 && p1) {
									var sx0 = Math.min(p0.x, p1.x);
									var sx1 = Math.max(p0.x, p1.x);
									var sy0 = Math.min(p0.y, p1.y);
									var sy1 = Math.max(p0.y, p1.y);
									var bw = Math.max(1, sx1 - sx0);
									var bh = Math.max(1, sy1 - sy0);
									var cx = (sx0 + sx1) / 2;
									var cy = (sy0 + sy1) / 2;
									var targetW = (bw / bh > MAP_ASPECT) ? bw : (bh * MAP_ASPECT);
									targetW = Math.max(MIN_VP_W, Math.min(MAX_VP_W, targetW));
									var targetH = targetW / MAP_ASPECT;
									var targetVp = clampViewport({
										x: cx - targetW / 2,
										y: cy - targetH / 2,
										w: targetW,
										h: targetH
									});
									self.boxZoomMode = false;
									self.applyLiveViewport(stage, svg);
									self.animateViewportTo(targetVp, { customZoom: !self.isAtActivePreset(targetVp) });
									zoomedByBox = true;
								}
							}
						}
					}

					if (moved) {
						setTimeout(function() { self._didDrag = false; }, 0);
					}
					if (!zoomedByBox && self._pendingRender) {
						self._pendingRender = false;
						self.render();
					}
				}

				window.addEventListener('pointermove', onMove);
				window.addEventListener('pointerup', onEnd);
				window.addEventListener('pointercancel', onEnd);
			});

			if (!this._boundKeyEvt) {
				this._boundKeyEvt = true;
				window.addEventListener('keydown', function(ev) {
					if (ev.key === 'Escape' && self.boxZoomMode) {
						self.boxZoomMode = false;
						self.applyLiveViewport();
					}
				});
			}
		}
	},

	renderLedger: function(body, model) {
		var self = this;
		var lang = zi18n.getLang();
		var en = (lang === 'en');
		var d = this.ledgerData;
		if (!d) {
			var emptySig = (model && model.engine === 'none') ? ('inactive-none:' + lang) : ('loading:' + lang);
			if (this._lastLedgerSig === emptySig && body.childNodes.length > 0) return;
			if (model && model.engine === 'none') {
				body.innerHTML = '<div class="zora-inactive-card">' +
					'<div class="zora-inactive-title">' + (en ? 'Proxy Ledger Inactive' : '代理账本未激活') + '</div>' +
					'<div class="zora-inactive-reason">' + (en ? 'No Honk / OpenClash / sing-box engine detected' : '未检测到 Honk / OpenClash / sing-box 代理内核，无法采集代理节点与出口组消耗') + '</div>' +
				'</div>';
			} else {
				body.innerHTML = '<div class="zora-empty-state">' + esc(zi18n.t('common.loading')) + '</div>';
			}
			this._lastLedgerSig = emptySig;
			return;
		}

		if (d.available === false) {
			var offSig = 'inactive:' + lang + ':' + (d.reason || '');
			if (this._lastLedgerSig === offSig && body.childNodes.length > 0) return;
			body.innerHTML = '<div class="zora-inactive-card">' +
				'<div class="zora-inactive-title">' + (en ? 'Proxy Ledger Inactive' : '代理账本未激活') + '</div>' +
				'<div class="zora-inactive-reason">' + esc(d.reason || (en ? 'No proxy engine detected' : '未检测到代理内核')) + '</div>' +
			'</div>';
			this._lastLedgerSig = offSig;
			return;
		}

		// Do not clobber an open node/group switcher dropdown during periodic polling
		if (this._lastLedgerTab === this.ledgerTab && this._lastLedgerRange === this.ledgerRange) {
			var pickers = body.querySelectorAll('[data-pmd-ledger-picker]');
			for (var pk = 0; pk < pickers.length; pk++) {
				if (!pickers[pk].hidden) return;
			}
		}

		var nodes = asArr(d.nodes);
		var groups = asArr(d.groups);
		var hosts = asArr(d.hosts);
		var staleCount = Math.max(0, Number(d.stale_count) || 0);

		var basis = nodes.length ? nodes : groups;
		var sumRaw = 0;
		var sumEff = 0;
		var quotaWarnings = 0;
		basis.forEach(function(item) {
			sumRaw += Number(item.bytes || 0);
			sumEff += Number(item.effective_bytes || item.bytes || 0);
		});
		nodes.concat(groups).forEach(function(item) {
			var lim = Number(item.limit_gb || 0);
			if (lim > 0 && (Number(item.effective_bytes || 0) / (lim * 1073741824)) >= 0.8) {
				quotaWarnings++;
			}
		});

		var nodeGroupsByName = {};
		var groupNodesByName = {};
		var pushNodeGroup = function(rawNode, rawGrp) {
			if (!rawNode || !rawGrp) return;
			if (!nodeGroupsByName[rawNode]) nodeGroupsByName[rawNode] = [];
			if (nodeGroupsByName[rawNode].indexOf(rawGrp) === -1) nodeGroupsByName[rawNode].push(rawGrp);
			if (!groupNodesByName[rawGrp]) groupNodesByName[rawGrp] = [];
			if (groupNodesByName[rawGrp].indexOf(rawNode) === -1) groupNodesByName[rawGrp].push(rawNode);
		};
		if (model && Array.isArray(model.egress_nodes)) {
			model.egress_nodes.forEach(function(enode) {
				var rn = enode.raw_name || enode.name;
				getSelectableGroups(enode.groups).forEach(function(g) { pushNodeGroup(rn, g); });
			});
		}
		hosts.forEach(function(h) {
			if (h && h.node && h.group) {
				getSelectableGroups([h.group]).forEach(function(g) { pushNodeGroup(h.node, g); });
			}
		});

		var activeListSig = '';
		if (this.ledgerTab === 'hosts') {
			activeListSig = hosts.slice(0, 25).map(function(h) {
				return (h.host || '') + '~' + (Number(h.bytes) || 0) + '~' + (h.node || '') + '~' + (h.group || '');
			}).join(',');
		} else {
			var sigKind = (this.ledgerTab === 'groups') ? 'group' : 'node';
			var sigItems = (sigKind === 'group') ? groups : nodes;
			activeListSig = sigItems.slice(0, 30).map(function(item) {
				var rn = String(item.raw_name || item.name || '');
				var isActive = (item.active === false) ? 0 : 1;
				var opts = (isActive && sigKind === 'node')
					? getSelectableGroups(item.groups && item.groups.length ? item.groups : nodeGroupsByName[rn]).join('/')
					: ((isActive && getSelectableGroups([rn]).length) ? asArr(groupNodesByName[rn]).slice(0, 16).join('/') : '');
				return rn + '~' + isActive + '~' + (Number(item.bytes) || 0) + '~' + (Number(item.effective_bytes) || 0) + '~' + (Number(item.mult) || 1) + '~' + (Number(item.limit_gb) || 0) + '~' + opts;
			}).join(',');
		}

		var ledgerSig = [
			lang, this.ledgerTab, this.ledgerRange, this._ledgerLoading ? 1 : 0, staleCount,
			nodes.length, groups.length, hosts.length,
			sumRaw, sumEff, quotaWarnings, activeListSig
		].join('|');

		var existingWrap = body.querySelector('.zora-pm-ledger-wrap');
		if (ledgerSig === this._lastLedgerSig && existingWrap) {
			return;
		}
		var sameView = (this._lastLedgerTab === this.ledgerTab && this._lastLedgerRange === this.ledgerRange);
		var prevWrapScrollTop = (existingWrap && sameView) ? (existingWrap.scrollTop || 0) : 0;
		var prevBodyScrollTop = sameView ? (body.scrollTop || 0) : 0;

		var tabSpecs = [
			{ k: 'nodes',  l: (en ? 'Nodes (' : '节点 (') + nodes.length + ')' },
			{ k: 'groups', l: (en ? 'Groups (' : '策略组 (') + groups.length + ')' },
			{ k: 'hosts',  l: (en ? 'Domains (' : '域名 (') + hosts.length + ')' }
		];
		var rangeSpecs = [
			{ k: 'today',     l: en ? 'Today' : '今天' },
			{ k: 'yesterday', l: en ? 'Yesterday' : '昨天' },
			{ k: '7d',        l: en ? '7d' : '7天' },
			{ k: 'month',     l: en ? 'Month' : '本月' },
			{ k: 'total',     l: en ? 'All' : '总计' }
		];
		var pruneTxt = en ? ('Prune ' + staleCount + ' Stale') : ('清理 ' + staleCount + ' 条失效');
		var noteTxt = en ? 'Click node or group to set multiplier & quota' : '点击节点或策略组设置倍率与月度配额';
		var filterBar =
			'<div class="zora-pm-ledger-bar">' +
				'<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;">' +
					'<div class="seg-control zora-mini-seg" id="zora-pm-ledger-tabs">' +
						tabSpecs.map(function(o) {
							return '<button type="button" class="seg-btn' + (self.ledgerTab === o.k ? ' is-active' : '') + '" data-pm-ltab="' + o.k + '">' + o.l + '</button>';
						}).join('') +
					'</div>' +
					'<div class="seg-control zora-mini-seg" id="zora-pm-ledger-range">' +
						rangeSpecs.map(function(o) {
							return '<button type="button" class="seg-btn' + (self.ledgerRange === o.k ? ' is-active' : '') + '" data-pm-lrange="' + o.k + '">' + o.l + '</button>';
						}).join('') +
					'</div>' +
				'</div>' +
				'<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0;">' +
					'<button type="button" class="btn-ghost is-xs" id="zora-pm-ledger-prune"' + (staleCount > 0 ? '' : ' hidden') + ' style="display:' + (staleCount > 0 ? 'inline-flex' : 'none') + ';" title="' + esc(en ? 'Remove stale nodes/groups no longer in active proxy config' : '清理当前代理配置中已不存在的失效节点与策略组记录') + '">' + esc(pruneTxt) + '</button>' +
					'<span class="zora-muted-note" id="zora-pm-ledger-note">' + noteTxt + '</span>' +
				'</div>' +
			'</div>';

		var summaryHtml =
			'<div class="zora-pl-summary tabular">' +
				'<div class="zora-pl-sum-item"><span class="zora-kpi-lbl">' + (en ? 'Raw Usage' : '原始消耗') + '</span><strong>' + fmtBytes(sumRaw) + '</strong></div>' +
				'<div class="zora-pl-sum-item"><span class="zora-kpi-lbl">' + (en ? 'Effective' : '折算消耗') + '</span><strong>' + fmtBytes(sumEff) + '</strong></div>' +
				'<div class="zora-pl-sum-item"><span class="zora-kpi-lbl">' + (en ? 'Quota Alert' : '配额预警') + '</span><span class="badge-pill ' + (quotaWarnings > 0 ? 'is-warn' : 'is-ok') + '">' + (quotaWarnings > 0 ? (en ? (quotaWarnings + ' near limit') : (quotaWarnings + ' 项接近上限')) : (en ? 'OK' : '正常')) + '</span></div>' +
			'</div>';

		var listHtml = '';
		if (this.ledgerTab === 'hosts') {
			if (!hosts.length) {
				listHtml = '<div class="clients-empty">' + (en ? 'No proxied domain traffic recorded' : '暂无代理域名明细数据') + '</div>';
			} else {
				var maxH = Math.max(1, Number(hosts[0].bytes || 1));
				listHtml = '<div class="zora-pl-list">' + hosts.slice(0, 25).map(function(h) {
					var pct = Math.max(4, Math.round((Number(h.bytes || 0) * 100) / maxH));
					var nLabel = stripEmoji(h.node) || h.node || '';
					var gLabel = stripEmoji(h.group) || h.group || '';
					return '<div class="zora-pl-row is-static">' +
						'<div class="zora-pl-row-top">' +
							'<span class="zora-pl-name mono">' + esc(h.host || '-') + '</span>' +
							'<span class="zora-pl-bytes mono tabular">' + fmtBytes(h.bytes || 0) + '</span>' +
						'</div>' +
						'<div class="zora-pl-row-bot">' +
							'<div class="zora-app-track" style="flex:1;"><div class="zora-app-fill" style="width:' + pct + '%;background:var(--proxy-down)"></div></div>' +
							'<span class="zora-muted-note">' + esc([gLabel, nLabel].filter(Boolean).join(' · ') || 'Proxy') + '</span>' +
						'</div>' +
					'</div>';
				}).join('') + '</div>';
			}
		} else {
			var kind = (this.ledgerTab === 'groups') ? 'group' : 'node';
			var items = (kind === 'group') ? groups : nodes;
			if (!items.length) {
				listHtml = '<div class="clients-empty">' + (en ? ('No ' + (kind === 'group' ? 'group' : 'node') + ' traffic stats') : ('暂无' + (kind === 'group' ? '策略组' : '节点') + '流量统计')) + '</div>';
			} else {
				var maxE = Math.max(1, Number(items[0].effective_bytes || items[0].bytes || 1));
				listHtml = '<div class="zora-pl-list">' + items.slice(0, 30).map(function(item, idx) {
					var rawItemName = String(item.raw_name || item.name || '');
					var cleanName = stripEmoji(rawItemName) || rawItemName || '-';
					var mult = Number(item.mult || 1);
					var limGb = Number(item.limit_gb || 0);
					var eff = Number(item.effective_bytes || item.bytes || 0);
					var raw = Number(item.bytes || 0);
					var hasQuota = limGb > 0;
					var quotaRatio = hasQuota ? (eff / (limGb * 1073741824)) : 0;
					var pct = hasQuota
						? Math.max(2, Math.min(100, Math.round(quotaRatio * 100)))
						: Math.max(3, Math.round((eff * 100) / maxE));
					var barColor = quotaRatio >= 1 ? 'var(--danger)' : (quotaRatio >= 0.8 ? 'var(--warn)' : 'var(--proxy-down)');
					var multCls = mult !== 1 ? 'badge-pill is-accent mono' : 'badge-pill mono';
					var quotaTxt = hasQuota
						? ((en ? 'Quota ' : '配额 ') + Math.round(quotaRatio * 100) + '% / ' + limGb + ' GB')
						: (en ? 'Set multiplier / quota' : '点击设置倍率/配额');

					var isInactive = (item.active === false);
					var selGroups = (!isInactive && kind === 'node') ? getSelectableGroups(item.groups && item.groups.length ? item.groups : nodeGroupsByName[rawItemName]) : [];
					var grpLeafNodes = (!isInactive && kind === 'group' && getSelectableGroups([rawItemName]).length) ? asArr(groupNodesByName[rawItemName]) : [];
					var switchBtnHtml = '';
					var switchPickerHtml = '';
					if (kind === 'node' && selGroups.length) {
						switchBtnHtml = '<button type="button" class="micro-pill zora-pm-mini-btn is-live" data-pmd-select-node="' + idx + '" title="' + esc(en ? 'Switch active proxy node' : '将策略组切换至此节点') + '">' + (en ? 'Use Node' : '切换节点') + '</button>';
						if (selGroups.length > 1) {
							switchPickerHtml = '<div class="zora-pm-node-groups" data-pmd-ledger-picker="' + idx + '" hidden style="padding-top:4px;border-top:1px dashed var(--hairline);">' +
								'<span class="zora-muted-note" style="font-size:10.5px;">' + (en ? 'Switch group:' : '选择策略组:') + '</span>' +
								selGroups.map(function(g) {
									return '<button type="button" class="micro-pill is-xs" data-pmd-pick-group="' + esc(g) + '" data-pmd-pick-node="' + esc(rawItemName) + '">' + esc(stripEmoji(g) || g) + '</button>';
								}).join('') +
							'</div>';
						}
					} else if (kind === 'group' && grpLeafNodes.length) {
						switchBtnHtml = '<button type="button" class="micro-pill zora-pm-mini-btn is-live" data-pmd-select-group="' + idx + '" title="' + esc(en ? 'Switch active node for this group' : '为此策略组切换叶节点') + '">' + (en ? 'Use Node' : '切换节点') + '</button>';
						switchPickerHtml = '<div class="zora-pm-node-groups" data-pmd-ledger-picker="' + idx + '" hidden style="padding-top:4px;border-top:1px dashed var(--hairline);">' +
							'<span class="zora-muted-note" style="font-size:10.5px;">' + (en ? 'Select node:' : '选择叶节点:') + '</span>' +
							grpLeafNodes.slice(0, 16).map(function(rn) {
								return '<button type="button" class="micro-pill is-xs" data-pmd-pick-group="' + esc(rawItemName) + '" data-pmd-pick-node="' + esc(rn) + '">' + esc(stripEmoji(rn) || rn) + '</button>';
							}).join('') +
						'</div>';
					}
					var inactiveBadgeHtml = isInactive
						? '<span class="badge-pill" style="opacity:0.72;font-size:10px;padding:0 5px;">' + (en ? 'Inactive' : '已失效') + '</span>'
						: '';

					return '<div class="zora-pl-row' + (isInactive ? ' is-inactive' : '') + '" role="button" tabindex="0" data-pm-ledger-kind="' + kind + '" data-pm-ledger-idx="' + idx + '"' + (isInactive ? ' style="opacity:0.72;"' : '') + '>' +
						'<div class="zora-pl-row-top">' +
							'<span class="zora-pl-name">' + esc(cleanName) + '</span>' +
							inactiveBadgeHtml +
							switchBtnHtml +
							'<span class="' + multCls + '">' + esc(String(mult)) + 'x</span>' +
							'<span class="zora-pl-bytes mono tabular">' + fmtBytes(eff) + '</span>' +
							'<span class="client-chevron" aria-hidden="true">' + SVG_CHEVRON + '</span>' +
						'</div>' +
						'<div class="zora-pl-row-bot">' +
							'<div class="zora-app-track" style="flex:1;"><div class="zora-app-fill" style="width:' + pct + '%;background:' + (isInactive ? 'var(--ink-muted)' : barColor) + '"></div></div>' +
							'<span class="zora-muted-note tabular">' + (en ? 'Raw ' : '原始 ') + fmtBytes(raw) + ' · ' + esc(quotaTxt) + '</span>' +
						'</div>' +
						switchPickerHtml +
					'</div>';
				}).join('') + '</div>';
			}
		}

		var existingTabs = existingWrap ? existingWrap.querySelector('#zora-pm-ledger-tabs') : null;
		var existingRange = existingWrap ? existingWrap.querySelector('#zora-pm-ledger-range') : null;
		var contentEl = existingWrap ? existingWrap.querySelector('.zora-pm-ledger-content') : null;
		if (existingTabs && existingRange && contentEl) {
			var tabLabelByKey = {};
			tabSpecs.forEach(function(o) { tabLabelByKey[o.k] = o.l; });
			existingTabs.querySelectorAll('[data-pm-ltab]').forEach(function(btn) {
				var k = btn.getAttribute('data-pm-ltab');
				if (tabLabelByKey[k] && btn.textContent !== tabLabelByKey[k]) {
					btn.textContent = tabLabelByKey[k];
				}
				btn.classList.toggle('is-active', self.ledgerTab === k);
			});
			var rangeLabelByKey = {};
			rangeSpecs.forEach(function(o) { rangeLabelByKey[o.k] = o.l; });
			existingRange.querySelectorAll('[data-pm-lrange]').forEach(function(btn) {
				var k = btn.getAttribute('data-pm-lrange');
				if (rangeLabelByKey[k] && btn.textContent !== rangeLabelByKey[k]) {
					btn.textContent = rangeLabelByKey[k];
				}
				btn.classList.toggle('is-active', self.ledgerRange === k);
			});
			var existingPrune = existingWrap.querySelector('#zora-pm-ledger-prune');
			if (existingPrune) {
				existingPrune.hidden = !(staleCount > 0);
				existingPrune.style.display = staleCount > 0 ? 'inline-flex' : 'none';
				if (existingPrune.textContent !== pruneTxt) existingPrune.textContent = pruneTxt;
				existingPrune.disabled = !!self._ledgerPruning;
			}
			var noteEl = existingWrap.querySelector('#zora-pm-ledger-note');
			if (noteEl && noteEl.textContent !== noteTxt) noteEl.textContent = noteTxt;
			contentEl.style.opacity = self._ledgerLoading ? '0.65' : '';
			contentEl.innerHTML = summaryHtml + listHtml;
			if (!sameView) {
				existingWrap.scrollTop = 0;
				body.scrollTop = 0;
			}
		} else {
			body.innerHTML =
				'<div class="zora-pm-ledger-wrap">' +
					filterBar +
					'<div class="zora-pm-ledger-content" style="display:flex;flex-direction:column;gap:8px;min-width:0;transition:opacity 120ms ease;' + (self._ledgerLoading ? 'opacity:0.65;' : '') + '">' +
						summaryHtml + listHtml +
					'</div>' +
				'</div>';
			var newWrap = body.querySelector('.zora-pm-ledger-wrap');
			var tabsEl = body.querySelector('#zora-pm-ledger-tabs');
			var rangeEl = body.querySelector('#zora-pm-ledger-range');
			var pruneBtn = body.querySelector('#zora-pm-ledger-prune');
			contentEl = body.querySelector('.zora-pm-ledger-content');
			if (prevWrapScrollTop > 0 && newWrap) newWrap.scrollTop = prevWrapScrollTop;
			if (prevBodyScrollTop > 0) body.scrollTop = prevBodyScrollTop;
			if (tabsEl) {
				tabsEl.querySelectorAll('[data-pm-ltab]').forEach(function(btn) {
					btn.addEventListener('click', function() {
						var nextTab = btn.getAttribute('data-pm-ltab') || 'nodes';
						if (self.ledgerTab === nextTab) return;
						self.ledgerTab = nextTab;
						tabsEl.querySelectorAll('[data-pm-ltab]').forEach(function(b) {
							b.classList.toggle('is-active', b === btn);
						});
						self.render();
					});
				});
			}
			if (rangeEl) {
				rangeEl.querySelectorAll('[data-pm-lrange]').forEach(function(btn) {
					btn.addEventListener('click', function() {
						var nextRange = btn.getAttribute('data-pm-lrange') || 'today';
						if (self.ledgerRange === nextRange) return;
						self.ledgerRange = nextRange;
						rangeEl.querySelectorAll('[data-pm-lrange]').forEach(function(b) {
							b.classList.toggle('is-active', b === btn);
						});
						self.fetchLedgerRange(nextRange);
					});
				});
			}
			if (pruneBtn) {
				pruneBtn.addEventListener('click', function() {
					if (self._ledgerPruning) return;
					var curEn = zi18n.isEn();
					self._ledgerPruning = true;
					pruneBtn.disabled = true;
					zrpc.callProxyLedgerPrune('stale').then(function(res) {
						var removed = (res && res.removed != null) ? (Number(res.removed) || 0) : ((Number(res && res.removed_groups) || 0) + (Number(res && res.removed_nodes) || 0));
						toast(curEn
							? ('Pruned ' + removed + ' stale ledger ' + (removed === 1 ? 'entry' : 'entries'))
							: ('已清理 ' + removed + ' 条失效代理记录'), 'ok');
						return self.fetchLedgerRange(self.ledgerRange, { silent: true });
					}).catch(function(err) {
						toast((curEn ? 'Prune failed: ' : '清理失败: ') + (err && err.message ? err.message : ''), 'danger');
					}).then(function() {
						self._ledgerPruning = false;
						var curBtn = body.querySelector('#zora-pm-ledger-prune');
						if (curBtn) curBtn.disabled = false;
					});
				});
			}
		}
		this._lastLedgerSig = ledgerSig;
		this._lastLedgerTab = this.ledgerTab;
		this._lastLedgerRange = this.ledgerRange;

		if (!contentEl) return;

		contentEl.querySelectorAll('[data-pmd-select-node]').forEach(function(btn) {
			btn.addEventListener('click', function(ev) {
				ev.stopPropagation();
				var idx = Number(btn.getAttribute('data-pmd-select-node'));
				var item = nodes[idx];
				if (!item) return;
				var rawName = String(item.raw_name || item.name || '');
				var selGroups = getSelectableGroups(item.groups && item.groups.length ? item.groups : (nodeGroupsByName && nodeGroupsByName[rawName]));
				if (!selGroups.length) return;
				if (selGroups.length === 1) {
					self.selectProxyNode(selGroups[0], rawName, btn, null);
				} else {
					var picker = contentEl.querySelector('[data-pmd-ledger-picker="' + idx + '"]');
					if (picker) picker.hidden = !picker.hidden;
				}
			});
		});

		contentEl.querySelectorAll('[data-pmd-select-group]').forEach(function(btn) {
			btn.addEventListener('click', function(ev) {
				ev.stopPropagation();
				var idx = btn.getAttribute('data-pmd-select-group');
				var picker = contentEl.querySelector('[data-pmd-ledger-picker="' + idx + '"]');
				if (picker) picker.hidden = !picker.hidden;
			});
		});

		contentEl.querySelectorAll('[data-pmd-ledger-picker]').forEach(function(picker) {
			picker.addEventListener('click', function(ev) { ev.stopPropagation(); });
		});

		contentEl.querySelectorAll('[data-pmd-pick-group]').forEach(function(btn) {
			btn.addEventListener('click', function(ev) {
				ev.stopPropagation();
				var g = btn.getAttribute('data-pmd-pick-group');
				var rn = btn.getAttribute('data-pmd-pick-node');
				self.selectProxyNode(g, rn, btn, null);
			});
		});

		contentEl.querySelectorAll('[data-pm-ledger-idx]').forEach(function(row) {
			var openFn = function() {
				var k = row.getAttribute('data-pm-ledger-kind');
				var i = Number(row.getAttribute('data-pm-ledger-idx'));
				var list = (k === 'group') ? groups : nodes;
				if (list[i]) self.openLedgerDrawer(k, list[i]);
			};
			row.addEventListener('click', openFn);
			row.addEventListener('keydown', function(ev) {
				if (ev.target && ev.target !== row && ev.target.closest && ev.target.closest('button')) return;
				if (ev.key === 'Enter' || ev.key === ' ') {
					ev.preventDefault();
					openFn();
				}
			});
		});
	},

	selectProxyNode: function(groupName, rawNodeName, triggerBtn, reopenCtx) {
		var self = this;
		var en = zi18n.isEn();
		if (!groupName || !rawNodeName) return;
		if (triggerBtn) triggerBtn.disabled = true;
		var grpDisp = stripEmoji(groupName) || groupName;
		var nodeDisp = stripEmoji(rawNodeName) || rawNodeName;
		zrpc.callProxySelect(groupName, rawNodeName).then(function() {
			toast(en
				? ('Switched ' + grpDisp + ' to ' + nodeDisp)
				: ('已将 ' + grpDisp + ' 切换至 ' + nodeDisp), 'ok');
			return Promise.all([
				safeCall(zrpc.callProxyMap()),
				safeCall(zrpc.callProxyLedger(self.ledgerRange || 'today'))
			]);
		}).then(function(res) {
			if (res && res[0] && res[0].success !== false) self.data = res[0];
			if (res && res[1] && res[1].success !== false) self.ledgerData = res[1];
			if (reopenCtx && reopenCtx.kind && self.drawerEl && self.drawerEl.classList.contains('is-open')) {
				self.openRegionDrawer(reopenCtx.kind, reopenCtx.key);
			} else {
				self.render();
			}
		}).catch(function(err) {
			if (triggerBtn) triggerBtn.disabled = false;
			toast((en ? 'Switch failed: ' : '切换节点失败: ') + (err && err.message ? err.message : ''), 'danger');
		});
	},

	openLedgerDrawer: function(kind, item) {
		if (!this.drawerEl) this.mountOverlays();
		if (!this.drawerEl || !item) return;
		if (window.ZoraShell && window.ZoraShell.closeOverlays) window.ZoraShell.closeOverlays();

		var en = zi18n.isEn();
		var closeBtn = document.getElementById('zora-pmd-close');
		if (closeBtn) closeBtn.textContent = zi18n.t('common.close');

		var titleEl = document.getElementById('zora-pmd-title');
		var subEl = document.getElementById('zora-pmd-sub');
		var bodyEl = document.getElementById('zora-pmd-body');
		if (!titleEl || !subEl || !bodyEl) return;

		var cleanName = stripEmoji(item.name) || item.name;
		var rawBytes = Number(item.bytes != null ? item.bytes : (item.total_bytes || 0));
		var effBytes = Number(item.effective_bytes != null ? item.effective_bytes : rawBytes);
		titleEl.textContent = cleanName;
		subEl.textContent = en
			? ((kind === 'group' ? 'Group' : 'Node') + ' · Raw ' + fmtBytes(rawBytes) + ' · Effective ' + fmtBytes(effBytes))
			: ((kind === 'group' ? '策略组' : '叶节点') + ' · 原始 ' + fmtBytes(rawBytes) + ' · 折算 ' + fmtBytes(effBytes));

		var topHosts = asArr(item.top_hosts);
		var multVal = Number(item.mult || 1);
		var limVal = Number(item.limit_gb || 0);

		bodyEl.innerHTML =
			'<div class="switch-row" style="flex-direction:column;align-items:stretch;gap:10px;">' +
				'<span class="switch-title">' + (en ? 'Multiplier & Monthly Quota' : '倍率与月度配额设定') + '</span>' +
				'<div class="zora-form-grid-2">' +
					'<label class="zora-field"><span>' + (en ? 'Multiplier (0.1–20)' : '倍率系数 (0.1–20)') + '</span><input type="number" class="zora-input mono" id="zora-ld-mult" min="0.1" max="20" step="0.1" value="' + esc(String(multVal)) + '"></label>' +
					'<label class="zora-field"><span>' + (en ? 'Monthly Cap GB (0=unlim)' : '月度上限 GB (0=不限)') + '</span><input type="number" class="zora-input mono" id="zora-ld-limit" min="0" max="100000" step="1" value="' + esc(String(limVal)) + '"></label>' +
				'</div>' +
				'<div class="zora-day-pills">' +
					[0.5, 1, 1.5, 2, 3, 5].map(function(m) {
						return '<button type="button" class="micro-pill is-xs' + (multVal === m ? ' is-live' : '') + '" data-ld-mult="' + m + '">' + m + 'x</button>';
					}).join('') +
				'</div>' +
				'<div style="display:flex;justify-content:flex-end;">' +
					'<button type="button" class="btn-tactile is-primary" id="zora-ld-save">' + (en ? 'Save Quota' : '保存配额配置') + '</button>' +
				'</div>' +
			'</div>' +
			'<div class="switch-row" style="flex-direction:column;align-items:stretch;gap:8px;">' +
				'<span class="switch-title">' + (en ? ('Top Domains (' + topHosts.length + ')') : ('关联高频域名 Top ' + topHosts.length)) + '</span>' +
				(topHosts.length ? topHosts.map(function(h) {
					return '<div class="zora-audit-row">' +
						'<span class="mono zora-audit-ip">' + esc(h.host || '-') + '</span>' +
						'<span class="mono tabular zora-muted-note">' + fmtBytes(h.bytes || 0) + '</span>' +
					'</div>';
				}).join('') : '<div class="zora-muted-note">' + (en ? 'No domain records' : '暂无域名下钻记录') + '</div>') +
			'</div>';

		var multInp = document.getElementById('zora-ld-mult');
		var limInp = document.getElementById('zora-ld-limit');
		bodyEl.querySelectorAll('[data-ld-mult]').forEach(function(b) {
			b.addEventListener('click', function() {
				var v = b.getAttribute('data-ld-mult');
				if (multInp) multInp.value = v;
				bodyEl.querySelectorAll('[data-ld-mult]').forEach(function(x) {
					x.classList.toggle('is-live', x === b);
				});
			});
		});

		var self = this;
		var saveBtn = document.getElementById('zora-ld-save');
		saveBtn.addEventListener('click', function() {
			var m = Number(multInp ? multInp.value : 1);
			var l = Number(limInp ? limInp.value : 0);
			if (isNaN(m) || m < 0.1 || m > 20 || isNaN(l) || l < 0 || l > 100000) {
				toast(en ? 'Enter valid multiplier (0.1–20) and GB limit (0–100000)' : '请输入合法的倍率 (0.1–20) 和上限 GB (0–100000)', 'danger');
				return;
			}
			saveBtn.disabled = true;
			zrpc.callProxyBudgetSet(JSON.stringify({
				kind: kind,
				name: item.name,
				mult: m,
				limit_gb: l
			})).then(function() {
				toast(en ? ('Updated quota for ' + cleanName) : ('已更新 ' + cleanName + ' 倍率与配额'), 'ok');
				self.closeOverlays(true);
				return Promise.all([
					safeCall(zrpc.callProxyLedger(self.ledgerRange || 'today')),
					safeCall(zrpc.callProxyMap())
				]);
			}).then(function(res) {
				if (res[0] && res[0].success !== false) self.ledgerData = res[0];
				if (res[1] && res[1].success !== false) self.data = res[1];
				self.render();
			}).catch(function(err) {
				saveBtn.disabled = false;
				toast((en ? 'Save failed: ' : '保存失败: ') + (err.message || ''), 'danger');
			});
		});

		var scrim = document.getElementById('zora-scrim');
		if (scrim) scrim.classList.add('is-open');
		document.body.classList.add('zora-overlay-lock');
		this.drawerEl.classList.add('is-open');
	},

	openRegionDrawer: function(kind, key) {
		if (!this.drawerEl) this.mountOverlays();
		if (!this.drawerEl || !this.data) return;
		if (window.ZoraShell && window.ZoraShell.closeOverlays) window.ZoraShell.closeOverlays();

		var self = this;
		var en = zi18n.isEn();
		var closeBtn = document.getElementById('zora-pmd-close');
		if (closeBtn) closeBtn.textContent = zi18n.t('common.close');

		var model = normalizeProxyModel(this.data);
		this.selected = { kind: kind, key: key };
		this.render();

		var titleEl = document.getElementById('zora-pmd-title');
		var subEl = document.getElementById('zora-pmd-sub');
		var bodyEl = document.getElementById('zora-pmd-body');
		if (!titleEl || !subEl || !bodyEl) return;

		if (kind === 'egress') {
			var cc = String(key || 'UN').toUpperCase();
			var info = getCCInfo(cc);
			var reg = null;
			for (var i = 0; i < model.egress_regions.length; i++) {
				if (model.egress_regions[i].cc === cc) { reg = model.egress_regions[i]; break; }
			}
			var regNodes = model.egress_nodes.filter(function(n) { return n.cc === cc; });
			var topHosts = reg ? asArr(reg.top_hosts) : [];
			var ledgerNodeByName = {};
			if (this.ledgerData && Array.isArray(this.ledgerData.nodes)) {
				this.ledgerData.nodes.forEach(function(ln) {
					if (ln && ln.name) ledgerNodeByName[ln.name] = ln;
				});
			}

			titleEl.innerHTML = '<span class="zora-pm-cc-badge">' + esc(cc) + '</span><span>' + esc(info.label) + '</span>';
			subEl.textContent = en
				? ('Proxy Egress · ' + regNodes.length + ' nodes · ' + model.engine_label)
				: ('代理出口地区 · ' + regNodes.length + ' 个叶节点 · ' + model.engine_label);

			var nodeCards = regNodes.map(function(n, nIdx) {
				var rawName = n.raw_name || n.name;
				var cleanName = stripEmoji(rawName) || rawName;
				var latTxt = n.latency_ms != null ? (n.latency_ms + ' ms') : (en ? 'Untested' : '未测速');
				var nHosts = asArr(n.top_hosts);
				var selGroups = getSelectableGroups(n.groups);
				var ln = ledgerNodeByName[rawName] || {};
				var mult = Number(ln.mult != null ? ln.mult : (n.mult != null ? n.mult : 1));
				var limGb = Number(ln.limit_gb || 0);
				var effBytes = Number(ln.effective_bytes != null ? ln.effective_bytes : (n.effective_bytes || n.total_bytes || 0));
				var multBadge = (mult && mult !== 1) ? ('<span class="badge-pill is-accent mono">' + mult + 'x</span>') : '';
				var quotaBadge = limGb > 0 ? ('<span class="badge-pill mono">' + Math.round((effBytes / (limGb * 1073741824)) * 100) + '%/' + limGb + 'G</span>') : '';
				var effTxt = (effBytes && effBytes !== n.total_bytes)
					? ((en ? ' · Eff ' : ' · 折算 ') + fmtBytes(effBytes))
					: '';
				var selectBtnHtml = selGroups.length
					? ('<button type="button" class="micro-pill zora-pm-mini-btn is-live" data-pmd-select-node="' + nIdx + '" title="' + esc(en ? 'Switch active proxy node' : '将策略组切换至此节点') + '">' + (en ? 'Use Node' : '切换节点') + '</button>')
					: '';
				var selectPickerHtml = selGroups.length > 1
					? ('<div class="zora-pm-node-groups" data-pmd-select-picker="' + nIdx + '" hidden style="padding-top:4px;border-top:1px dashed var(--hairline);">' +
						'<span class="zora-muted-note" style="font-size:10.5px;">' + (en ? 'Switch group:' : '选择策略组:') + '</span>' +
						selGroups.map(function(g) {
							return '<button type="button" class="micro-pill is-xs" data-pmd-pick-group="' + esc(g) + '" data-pmd-pick-node="' + esc(rawName) + '">' + esc(stripEmoji(g) || g) + '</button>';
						}).join('') +
					'</div>')
					: '';
				return '<div class="zora-pm-node-card">' +
					'<div class="zora-pm-node-head">' +
						'<strong class="zora-pm-node-name" title="' + esc(rawName) + '">' + esc(cleanName) + '</strong>' +
						'<div class="zora-pm-node-badges">' +
							(n.protocol ? '<span class="badge-pill">' + esc(n.protocol) + '</span>' : '') +
							'<span class="badge-pill ' + latTone(n.latency_ms) + '">' + esc(latTxt) + '</span>' +
							multBadge +
							quotaBadge +
							selectBtnHtml +
							'<button type="button" class="micro-pill zora-pm-mini-btn" data-pmd-node-budget="' + nIdx + '" title="' + (en ? 'Set multiplier & monthly quota' : '设置节点倍率与月度配额') + '">' + (en ? 'Quota' : '倍率/配额') + '</button>' +
						'</div>' +
					'</div>' +
					'<div class="zora-pm-node-meta mono tabular">' +
						'<span>' + (en ? ('Active ' + n.active_flows) : ('活跃 ' + n.active_flows + ' 流')) + '</span>' +
						'<span>' + (en ? 'Live ' : '实时 ') + fmtBytes(n.live_bytes) + '</span>' +
						'<span>' + (en ? 'Total ' : '累计 ') + fmtBytes(n.total_bytes) + effTxt + '</span>' +
					'</div>' +
					(n.groups.length ? (
						'<div class="zora-pm-node-groups">' +
							n.groups.map(function(g) { return '<span class="micro-pill">' + esc(stripEmoji(g) || g) + '</span>'; }).join('') +
						'</div>'
					) : '') +
					selectPickerHtml +
					(nHosts.length ? (
						'<div class="zora-pm-host-list">' +
							nHosts.slice(0, 3).map(function(h) {
								return '<div class="zora-audit-row"><span class="mono zora-audit-ip">' + esc(h.host || '-') + '</span><span class="mono tabular zora-muted-note">' + fmtBytes(h.bytes || 0) + '</span></div>';
							}).join('') +
						'</div>'
					) : '') +
				'</div>';
			}).join('');

			bodyEl.innerHTML =
				'<div class="zora-pm-drawer-kpis">' +
					'<div class="zora-pm-drawer-kpi"><span class="zora-muted-note">' + (en ? 'Active Flows' : '活跃连接') + '</span><strong class="mono tabular">' + (reg ? reg.active_flows : 0) + '</strong></div>' +
					'<div class="zora-pm-drawer-kpi"><span class="zora-muted-note">' + (en ? 'Min Latency' : '最低延迟') + '</span><strong class="mono tabular">' + (reg && reg.min_latency_ms != null ? (reg.min_latency_ms + ' ms') : '--') + '</strong></div>' +
					'<div class="zora-pm-drawer-kpi"><span class="zora-muted-note">' + (en ? 'Total Traffic' : '累计流量') + '</span><strong class="mono tabular">' + fmtBytes(reg ? reg.total_bytes : 0) + '</strong></div>' +
				'</div>' +
				'<div class="switch-row" style="flex-direction:column;align-items:stretch;gap:8px;">' +
					'<span class="switch-title">' + (en ? ('Region Nodes (' + regNodes.length + ')') : ('地区成员节点 (' + regNodes.length + ')')) + '</span>' +
					(nodeCards || '<div class="zora-muted-note">' + (en ? 'No nodes recorded' : '暂无成员节点记录') + '</div>') +
				'</div>' +
				'<div class="switch-row" style="flex-direction:column;align-items:stretch;gap:8px;">' +
					'<span class="switch-title">' + (en ? ('Top Domains (' + topHosts.length + ')') : ('高频路由域名 Top ' + topHosts.length)) + '</span>' +
					(topHosts.length ? topHosts.map(function(h) {
						return '<div class="zora-audit-row"><span class="mono zora-audit-ip">' + esc(h.host || '-') + '</span><span class="mono tabular zora-muted-note">' + fmtBytes(h.bytes || 0) + '</span></div>';
					}).join('') : '<div class="zora-muted-note">' + (en ? 'No domain records' : '暂无域名下钻记录') + '</div>') +
				'</div>';

			bodyEl.querySelectorAll('[data-pmd-select-node]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var idx = Number(btn.getAttribute('data-pmd-select-node'));
					var n = regNodes[idx];
					if (!n) return;
					var rawName = n.raw_name || n.name;
					var selGroups = getSelectableGroups(n.groups);
					if (!selGroups.length) return;
					if (selGroups.length === 1) {
						self.selectProxyNode(selGroups[0], rawName, btn, { kind: 'egress', key: cc });
					} else {
						var picker = bodyEl.querySelector('[data-pmd-select-picker="' + idx + '"]');
						if (picker) picker.hidden = !picker.hidden;
					}
				});
			});

			bodyEl.querySelectorAll('[data-pmd-pick-group]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var g = btn.getAttribute('data-pmd-pick-group');
					var rn = btn.getAttribute('data-pmd-pick-node');
					self.selectProxyNode(g, rn, btn, { kind: 'egress', key: cc });
				});
			});

			bodyEl.querySelectorAll('[data-pmd-node-budget]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var n = regNodes[Number(btn.getAttribute('data-pmd-node-budget'))];
					if (!n) return;
					var rawName = n.raw_name || n.name;
					var ln = ledgerNodeByName[rawName] || {};
					self.openLedgerDrawer('node', {
						name: rawName,
						bytes: ln.bytes != null ? ln.bytes : n.total_bytes,
						effective_bytes: ln.effective_bytes != null ? ln.effective_bytes : (n.effective_bytes || n.total_bytes),
						mult: ln.mult != null ? ln.mult : n.mult,
						limit_gb: ln.limit_gb || 0,
						top_hosts: (ln.top_hosts && ln.top_hosts.length) ? ln.top_hosts : n.top_hosts
					});
				});
			});
		} else if (kind === 'direct') {
			var dcc = String(key || 'UN').toUpperCase();
			var dInfo = getCCInfo(dcc);
			var dReg = null;
			for (var j = 0; j < model.direct_egress.regions.length; j++) {
				if (model.direct_egress.regions[j].cc === dcc) { dReg = model.direct_egress.regions[j]; break; }
			}
			var samples = dReg ? asArr(dReg.sample_hosts) : [];
			titleEl.innerHTML = '<span class="zora-pm-cc-badge">' + esc(dcc) + '</span><span>' + esc(dInfo.label) + (en ? ' · Direct' : ' · 直连分流') + '</span>';
			subEl.textContent = en ? 'Direct Egress · Bypassing proxy' : 'Direct Egress · 绕过代理直接出站';

			bodyEl.innerHTML =
				'<div class="zora-pm-drawer-kpis">' +
					'<div class="zora-pm-drawer-kpi"><span class="zora-muted-note">' + (en ? 'Active Direct' : '活跃直连') + '</span><strong class="mono tabular">' + (dReg ? dReg.active_flows : 0) + '</strong></div>' +
					'<div class="zora-pm-drawer-kpi"><span class="zora-muted-note">' + (en ? 'Domestic RTT' : '国内探测延迟') + '</span><strong class="mono tabular">' + (model.direct_egress.cn_ms != null ? (model.direct_egress.cn_ms + ' ms') : '--') + '</strong></div>' +
					'<div class="zora-pm-drawer-kpi"><span class="zora-muted-note">' + (en ? 'Total Direct' : '全站直连数') + '</span><strong class="mono tabular">' + model.active_direct_flows + '</strong></div>' +
				'</div>' +
				'<div class="switch-row" style="flex-direction:column;align-items:stretch;gap:8px;">' +
					'<span class="switch-title">' + (en ? ('Active Direct Samples (' + samples.length + ')') : ('直连活跃目标样本 (' + samples.length + ')')) + '</span>' +
					(samples.length ? samples.map(function(h) {
						return '<div class="zora-audit-row"><span class="mono zora-audit-ip">' + esc(h) + '</span><span class="badge-pill is-accent">Direct</span></div>';
					}).join('') : '<div class="zora-muted-note">' + (en ? 'No active direct domains' : '暂无活跃直连域名/目标') + '</div>') +
				'</div>';
		} else {
			// Hub / Ingress / Proxy / WG / Attack detail drawer
			var hub = model.hub || {};
			var hubGeo = resolveHubGeo(hub);
			var maxAtk = 1;
			model.attack_countries.forEach(function(a) {
				if ((Number(a.count) || 0) > maxAtk) maxAtk = Number(a.count) || 1;
			});

			titleEl.textContent = (kind === 'attack' || key === 'attack')
				? (en ? 'Blocked Origins & Edge Guard' : '边缘防护与攻击来源')
				: (key === 'wg' ? (en ? 'WireGuard Home & Ingress' : 'WireGuard Home 隧道入口')
					: (key === 'proxy' ? (en ? 'Trusted Reverse Proxy' : '反向代理与受信任入口') : (en ? 'Gateway & Ingress Overview' : '家庭路由网关与入口')));
			subEl.textContent = hubGeo.place + (hub.isp ? (' · ' + hub.isp) : '') + ' · ' + (hub.wan_dev || 'WAN');

			var tpRows = model.trusted_proxies.map(function(tp) {
				var tpIp = tp.ip || '-';
				return '<div class="zora-audit-row">' +
					'<span class="mono zora-audit-ip">' + esc(tpIp) + '</span>' +
					'<span class="zora-muted-note">' + esc([tp.cc, tp.city, tp.isp].filter(Boolean).join(' · ') || (en ? 'Trusted Proxy' : '受信任代理')) + '</span>' +
				'</div>';
			}).join('');

			var wgCache = (this.ov && this.ov.settingsCtrl && this.ov.settingsCtrl.cache && this.ov.settingsCtrl.cache.wgConfigs) || {};
			var wgRows = model.wg.peers.map(function(pr, idx) {
				var pName = stripEmoji(pr.name) || pr.name || (en ? 'Unnamed Peer' : '未命名终端');
				var hasKey = !!(pr.public_key && wgCache[pr.public_key]);
				var ipsTxt = pr.allowed_ips.length ? pr.allowed_ips.join(', ') : '-';
				return '<div class="zora-audit-row">' +
					'<div class="zora-audit-ip" style="display:flex;flex-direction:column;gap:1px;">' +
						'<span><strong>' + esc(pName) + '</strong> <span class="mono zora-muted-note">' + esc(pr.tunnel_ip || '') + '</span></span>' +
						'<span class="mono zora-muted-note" style="font-size:10.5px;overflow:hidden;text-overflow:ellipsis;">' + esc(ipsTxt) + '</span>' +
					'</div>' +
					'<button type="button" class="micro-pill zora-pm-mini-btn" data-pmd-wg-qr="' + idx + '">' + (hasKey ? 'QR' : (en ? 'QR / Config' : 'QR / 配置')) + '</button>' +
				'</div>';
			}).join('');

			var atkRows = model.attack_countries.map(function(ac) {
				var aInfo = getCCInfo(ac.cc);
				var cnt = Number(ac.count) || 0;
				var pct = Math.max(6, Math.round((cnt / maxAtk) * 100));
				var focusCls = (kind === 'attack' && String(key).toUpperCase() === String(ac.cc).toUpperCase()) ? ' is-focused' : '';
				return '<div class="zora-pm-atk-row' + focusCls + '">' +
					'<span class="zora-pm-atk-lbl" style="display:inline-flex;align-items:center;gap:6px;"><span class="zora-pm-cc-badge">' + esc(ac.cc) + '</span><span>' + esc(aInfo.label) + '</span></span>' +
					'<div class="zora-pm-atk-bar-wrap"><div class="zora-pm-atk-bar" style="width:' + pct + '%;"></div></div>' +
					'<span class="mono tabular">' + cnt + '</span>' +
				'</div>';
			}).join('');

			bodyEl.innerHTML =
				'<div class="switch-row" style="flex-direction:column;align-items:stretch;gap:8px;">' +
					'<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">' +
						'<span class="switch-title">' + (en ? 'WAN Interface' : 'WAN 链路身份') + '</span>' +
						'<span class="badge-pill ' + (hub.wan_up ? 'is-ok' : 'is-danger') + '">' + (hub.wan_up ? zi18n.t('common.online') : zi18n.t('common.offline')) + '</span>' +
					'</div>' +
					'<div class="zora-audit-row">' +
						'<span class="zora-muted-note">IPv4</span>' +
						'<span class="mono tabular" style="display:inline-flex;align-items:center;gap:6px;">' +
							esc(hub.wan_ip || '--') +
							(hub.wan_ip ? '<button type="button" class="micro-pill is-xs" id="zora-pmd-copy-v4">' + zi18n.t('common.copy') + '</button>' : '') +
						'</span>' +
					'</div>' +
					(hub.wan_ip6 ? (
						'<div class="zora-audit-row">' +
							'<span class="zora-muted-note">IPv6</span>' +
							'<span class="mono tabular" style="display:inline-flex;align-items:center;gap:6px;max-width:75%;overflow:hidden;text-overflow:ellipsis;">' +
								esc(hub.wan_ip6) +
								'<button type="button" class="micro-pill is-xs" id="zora-pmd-copy-v6">' + zi18n.t('common.copy') + '</button>' +
							'</span>' +
						'</div>'
					) : '') +
					'<div class="zora-pm-drawer-kpis">' +
						'<div class="zora-pm-drawer-kpi"><span class="zora-muted-note">' + (en ? 'Domestic CN' : '国内 CN') + '</span><strong class="mono tabular">' + (hub.cn_ms != null ? hub.cn_ms + 'ms' : '--') + '</strong></div>' +
						'<div class="zora-pm-drawer-kpi"><span class="zora-muted-note">' + (en ? 'DNS / Proxy' : 'DNS / 代理') + '</span><strong class="mono tabular">' + (hub.dns_ms != null ? hub.dns_ms : '--') + ' / ' + (hub.proxy_ms != null ? hub.proxy_ms + 'ms' : '--') + '</strong></div>' +
						'<div class="zora-pm-drawer-kpi"><span class="zora-muted-note">' + (en ? 'Loss' : '丢包率') + '</span><strong class="mono tabular">' + (hub.loss_pct || 0) + '%</strong></div>' +
					'</div>' +
				'</div>' +
				'<div class="switch-row" style="flex-direction:column;align-items:stretch;gap:8px;">' +
					'<div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">' +
						'<span class="switch-title">' + (en ? 'Reverse Proxy Ingress' : '反向代理入口') + '</span>' +
						'<span style="display:inline-flex;gap:5px;">' +
							(model.lucky ? '<span class="badge-pill is-ok">Lucky :1443</span>' : '') +
							'<span class="badge-pill ' + (model.realip_ok ? 'is-ok' : 'is-warn') + '">' + (model.realip_ok ? (en ? 'Real-IP OK' : 'Real-IP 正常') : (en ? 'Real-IP Unpatched' : 'Real-IP 未补丁')) + '</span>' +
						'</span>' +
					'</div>' +
					(tpRows || '<div class="zora-muted-note">' + (en ? 'No trusted reverse proxy configured' : '未配置受信任反向代理 IP') + '</div>') +
				'</div>' +
				'<div class="switch-row" style="flex-direction:column;align-items:stretch;gap:8px;">' +
					'<div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">' +
						'<span class="switch-title">' + (en ? 'WireGuard Home Tunnel' : 'WireGuard Home 隧道') + '</span>' +
						'<div style="display:inline-flex;align-items:center;gap:5px;">' +
							'<span class="badge-pill ' + (model.wg.running && model.wg.listening ? 'is-ok' : (model.wg.available ? 'is-warn' : '')) + '">' +
								(model.wg.available ? (model.wg.running ? (model.wg.listening ? (en ? 'Listening' : '监听中') : (en ? 'Running' : '运行中')) : (en ? 'Stopped' : '已停止')) : (en ? 'Not Installed' : '未安装')) +
							'</span>' +
							'<button type="button" class="micro-pill zora-pm-mini-btn" id="zora-pmd-wg-manage">' + (en ? 'Manage WG' : '管理 WG 节点') + '</button>' +
						'</div>' +
					'</div>' +
					(model.wg.available ? (
						'<div class="zora-muted-note mono">' + esc((model.wg.endpoint_host || (en ? 'No endpoint host' : '未设公网域名')) + (model.wg.listen_port ? (':' + model.wg.listen_port) : '') + ' · ' + model.wg.peer_count + ' peers') + '</div>' +
						(wgRows || '<div class="zora-muted-note">' + (en ? 'No peers configured' : '暂无对端设备') + '</div>')
					) : '<div class="zora-muted-note">' + (en ? 'wg-home service not detected' : '当前系统未检测到 wg-home 服务') + '</div>') +
				'</div>' +
				'<div class="switch-row" style="flex-direction:column;align-items:stretch;gap:8px;">' +
					'<div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">' +
						'<span class="switch-title">' + (en ? '24h Blocked Origins' : '24h 拦截与攻击源') + '</span>' +
						'<span class="badge-pill ' + (model.auto_24h > 0 ? 'is-danger' : 'is-ok') + '">' + (en ? ('Ban ' + model.auto_24h + ' · Fail ' + model.fail_24h) : ('自动封禁 ' + model.auto_24h + ' · 失败 ' + model.fail_24h)) + '</span>' +
					'</div>' +
					(atkRows || '<div class="zora-muted-note">' + (en ? 'No external attack blocks in 24h' : '过去 24 小时无境外攻击失败记录') + '</div>') +
				'</div>';

			var c4 = document.getElementById('zora-pmd-copy-v4');
			if (c4 && hub.wan_ip) c4.addEventListener('click', function() { copyText(hub.wan_ip, 'WAN IPv4'); });
			var c6 = document.getElementById('zora-pmd-copy-v6');
			if (c6 && hub.wan_ip6) c6.addEventListener('click', function() { copyText(hub.wan_ip6, 'WAN IPv6'); });

			var wgManageBtn = document.getElementById('zora-pmd-wg-manage');
			if (wgManageBtn) {
				wgManageBtn.addEventListener('click', function() {
					self.closeOverlays(true);
					if (self.ov) self.ov.switchSurface('settings', false, 'wg');
				});
			}

			bodyEl.querySelectorAll('[data-pmd-wg-qr]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var idx = Number(btn.getAttribute('data-pmd-wg-qr'));
					var peer = model.wg.peers[idx];
					if (!peer) return;
					var epHost = model.wg.endpoint_host || window.location.hostname || '192.168.1.5';
					var endpoint = epHost + (model.wg.listen_port ? (':' + model.wg.listen_port) : '');
					var cached = (peer.public_key && wgCache[peer.public_key]) || '';
					var tmpl = cached || zrpc.buildWgTemplate(model.wg, peer, endpoint);
					if (self.ov && self.ov.settingsCtrl && self.ov.settingsCtrl.showWgModal) {
						self.ov.settingsCtrl.showWgModal(stripEmoji(peer.name) || peer.tunnel_ip || (en ? 'WireGuard Peer' : 'WireGuard 节点'), tmpl, peer, !cached);
					}
				});
			});
		}

		var scrim = document.getElementById('zora-scrim');
		if (scrim) scrim.classList.add('is-open');
		document.body.classList.add('zora-overlay-lock');
		this.drawerEl.classList.add('is-open');
	}
});
