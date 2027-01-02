'use strict';
'require baseclass';
'require zora.rpc as zrpc';
'require zora.i18n as zi18n';
'require zora.icons as zicons';
'require zora.ui_controls as zui';

var esc = zrpc.esc, safeCall = zrpc.safeCall, fmtBytes = zrpc.fmtBytes, stripEmoji = zrpc.stripEmoji, toast = zrpc.toast;

function patchHtmlAnchored(box, html, scrollSelectors) {
	if (!box) return;
	if (typeof window !== 'undefined' && window.ZoraShell && typeof window.ZoraShell.patchHtmlAnchored === 'function') {
		window.ZoraShell.patchHtmlAnchored(box, html, scrollSelectors);
		return;
	}
	box.innerHTML = (typeof html === 'function') ? html() : String(html || '');
}

function mkIcon(sz, sw, body) {
	return '<svg width="' + sz + '" height="' + sz + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="' + sw + '" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + body + '</svg>';
}
var SVG_CHEVRON = mkIcon(11, 2.2, '<polyline points="9 18 15 12 9 6"/>');
var SVG_ZOOM_IN = mkIcon(13, 2.2, '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>');
var SVG_ZOOM_OUT = mkIcon(13, 2.2, '<line x1="5" y1="12" x2="19" y2="12"/>');
var SVG_BOX_ZOOM = mkIcon(13, 2, '<rect x="4" y="4" width="16" height="16" rx="2.5" stroke-dasharray="3.5 2.5"/><path d="M12 9v6M9 12h6"/>');
var SVG_RESET_VIEW = mkIcon(13, 2.1, '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>');

var MAP_W = 800, MAP_H = 380, MAP_ASPECT = MAP_W / MAP_H, MIN_VP_W = 100, MAX_VP_W = 800;
var PRESET_GLOBAL = { x: 0, y: 0, w: 800, h: 380 }, PRESET_APAC = { x: 475, y: 68, w: 320, h: 176 };

function clampViewport(vp, preserveAspect) {
	var w = Number(vp && vp.w);
	if (!isFinite(w) || w <= 0) w = MAX_VP_W;
	w = Math.max(MIN_VP_W, Math.min(MAX_VP_W, w));
	var h = (preserveAspect === false && vp && isFinite(Number(vp.h)) && Number(vp.h) > 0)
		? Math.max(MIN_VP_W / MAP_ASPECT, Math.min(MAP_H, Number(vp.h))) : (w / MAP_ASPECT);
	var x = Number(vp && vp.x), y = Number(vp && vp.y);
	x = Math.max(0, Math.min(MAP_W - w, isFinite(x) ? x : 0));
	y = Math.max(0, Math.min(MAP_H - h, isFinite(y) ? y : 0));
	return { x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100, w: Math.round(w * 100) / 100, h: Math.round(h * 100) / 100 };
}
function formatViewBox(vp) { return vp.x.toFixed(2) + ' ' + vp.y.toFixed(2) + ' ' + vp.w.toFixed(2) + ' ' + vp.h.toFixed(2); }
function viewportScale(vp) { return Math.max(0.18, Math.min(1, ((vp && isFinite(vp.w) && vp.w > 0) ? vp.w : MAX_VP_W) / MAX_VP_W)); }
function asArr(v) { return Array.isArray(v) ? v : []; }
function byId(ov, id) { return (ov && typeof ov.byId === 'function') ? ov.byId(id) : document.getElementById(id); }
function prefersReducedMotion() { try { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) { return false; } }

function screenToSvg(svg, clientX, clientY) {
	if (!svg) return null;
	var ctm = svg.getScreenCTM && svg.getScreenCTM();
	if (ctm && typeof ctm.inverse === 'function' && typeof svg.createSVGPoint === 'function') {
		try {
			var pt = svg.createSVGPoint(); pt.x = clientX; pt.y = clientY;
			var inv = pt.matrixTransform(ctm.inverse());
			if (isFinite(inv.x) && isFinite(inv.y)) return { x: inv.x, y: inv.y };
		} catch (e) {}
	}
	var rect = svg.getBoundingClientRect(), vb = svg.viewBox && svg.viewBox.baseVal;
	if (!rect.width || !rect.height || !vb || !vb.width || !vb.height) return null;
	var scale = Math.min(rect.width / vb.width, rect.height / vb.height);
	return { x: vb.x + (clientX - (rect.left + (rect.width - vb.width * scale) / 2)) / scale, y: vb.y + (clientY - (rect.top + (rect.height - vb.height * scale) / 2)) / scale };
}

function setTxt(el, txt) {
	if (!el) return;
	var s = String(txt == null ? '' : txt);
	if (s === '') { if (el.textContent !== '') el.textContent = ''; return; }
	if (el.childNodes.length === 1 && el.firstChild.nodeType === 3) {
		if (el.firstChild.nodeValue !== s) el.firstChild.nodeValue = s;
	} else if (el.textContent !== s) el.textContent = s;
}

function copyText(txt, label) {
	if (!txt) return;
	var ok = function() { toast(zi18n.t('common.copy_item', { name: label || txt }), 'ok'); };
	var fb = function() {
		try {
			var ta = document.createElement('textarea');
			ta.value = txt; ta.style.position = 'fixed'; ta.style.opacity = '0';
			document.body.appendChild(ta); ta.select(); document.execCommand('copy'); document.body.removeChild(ta);
			ok();
		} catch (e) { toast(zi18n.isEn() ? 'Copy failed, please copy manually' : '复制失败，请手动选中复制', 'warn'); }
	};
	if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(txt).then(ok).catch(fb);
	else fb();
}

function maskIp(ip) {
	var s = String(ip || '').trim();
	if (!s) return '--';
	if (s.indexOf(':') >= 0) { var p6 = s.split(':'); return p6.length >= 3 ? (p6[0] + ':' + p6[1] + ':•••:' + p6[p6.length - 1]) : s; }
	var p4 = s.split('.');
	return p4.length === 4 ? (p4[0] + '.' + p4[1] + '.•••.' + p4[3]) : s;
}

/* ==========================================================================
   1. PROJECTION & EMBEDDED WORLD LANDMASS GEOMETRY (ZERO CDN)
   ========================================================================== */
function projectLonLat(lon, lat) {
	var ln = Math.max(-180, Math.min(180, Number(lon) || 0)), lt = Math.max(-62, Math.min(78, Number(lat) || 0));
	var t = Math.abs(lt) / 90;
	return [Math.round((400 + (ln / 180) * 386 * (1 - 0.15 * t * t)) * 10) / 10, Math.round((12 + ((78 - lt) / 140) * 356) * 10) / 10];
}

var WORLD_POLYGONS = [
	[[-168,66],[-164,71],[-156,71],[-141,70],[-130,70],[-115,69],[-96,70],[-82,69],[-80,62],[-94,59],[-83,52],[-77,56],[-64,60],[-56,52],[-60,46],[-67,45],[-70,42],[-75,38],[-76,35],[-81,31],[-80,25],[-82,27],[-84,30],[-90,29],[-97,26],[-96,19],[-90,21],[-87,21],[-88,16],[-83,14],[-83,10],[-78,8],[-80,7],[-85,10],[-92,14],[-105,19],[-107,24],[-110,23],[-114,31],[-110,27],[-117,32],[-122,37],[-124,42],[-124,48],[-130,54],[-138,59],[-150,60],[-162,55],[-166,60],[-162,64]],
	[[-72,77],[-48,78],[-20,77],[-18,71],[-24,68],[-38,65],[-44,60],[-52,64],[-54,70],[-66,75]], [[-24,66],[-14,66],[-14,64],[-22,64]], [[-85,22],[-78,22],[-74,20],[-78,20],[-83,21]],
	[[-78,9],[-74,11],[-68,11],[-61,10],[-52,5],[-49,0],[-41,-3],[-35,-6],[-38,-13],[-40,-21],[-48,-28],[-53,-34],[-58,-38],[-64,-41],[-67,-47],[-68,-54],[-74,-53],[-75,-46],[-72,-37],[-71,-30],[-70,-18],[-77,-12],[-81,-5],[-79,2]],
	[[-9,37],[-9,43],[-2,44],[-5,48],[2,51],[8,54],[8,57],[11,58],[5,60],[6,63],[14,68],[22,71],[30,70],[33,69],[42,67],[55,69],[60,69],[60,56],[52,50],[45,46],[39,45],[34,45],[30,46],[28,42],[26,40],[23,38],[22,36],[20,39],[16,43],[14,45],[16,40],[18,40],[15,38],[12,42],[9,44],[5,43],[3,42],[0,38],[-6,36]],
	[[-5,50],[-3,52],[-5,55],[-6,58],[-2,58],[-1,54],[2,52],[1,51]], [[-10,52],[-9,55],[-6,55],[-6,52],[-8,51]],
	[[-6,36],[10,37],[12,33],[24,32],[32,31],[35,27],[40,18],[43,12],[51,12],[49,4],[41,-2],[40,-11],[35,-20],[32,-27],[26,-34],[18,-35],[15,-26],[12,-16],[12,-5],[9,4],[3,6],[-8,5],[-14,10],[-17,15],[-16,21],[-12,28]],
	[[49,-12],[50,-16],[47,-25],[44,-24],[45,-16]],
	[[26,41],[36,42],[41,41],[44,43],[48,46],[53,45],[58,52],[60,68],[72,73],[90,75],[105,77],[125,73],[145,71],[168,69],[178,66],[170,61],[162,59],[157,51],[154,54],[142,58],[138,53],[141,47],[135,44],[130,42],[129,35],[126,35],[126,38],[124,40],[120,40],[122,37],[120,34],[122,31],[120,26],[116,23],[114,22],[110,20],[108,21],[109,13],[105,9],[101,13],[104,2],[103,1],[100,6],[98,13],[96,16],[93,20],[88,22],[82,16],[78,8],[73,15],[70,22],[66,25],[58,25],[56,26],[50,29],[56,22],[60,21],[53,16],[44,13],[39,21],[35,29],[35,36],[28,36]],
	[[130,32],[132,34],[136,34],[140,35],[141,38],[141,41],[139,39],[137,37],[132,35],[130,34]], [[140,42],[142,45],[145,44],[144,42]],
	[[120.2,22.0],[121.4,22.7],[121.9,25.1],[121.1,25.1],[120.1,23.6]], [[80,9.5],[81.8,7.5],[80.6,6.0],[79.8,7.5]],
	[[120,18],[122,18],[123,14],[121,13],[120,15]], [[122,8],[126,9],[126,6],[123,6]],
	[[95,5],[99,3],[105,-2],[106,-6],[102,-4],[97,1]], [[106,-6],[114,-7],[114,-8.5],[106,-7.2]],
	[[109,1],[115,5],[118,6],[118,1],[116,-3],[111,-3]], [[119,1],[125,1],[123,-4],[120,-5],[119,-2]],
	[[114,-22],[122,-17],[130,-12],[136,-12],[136,-15],[141,-17],[142,-11],[146,-18],[153,-26],[151,-34],[147,-38],[140,-38],[135,-34],[129,-32],[122,-34],[115,-34],[114,-28]],
	[[145,-41],[148,-41],[147,-43],[145,-43]], [[173,-35],[178,-38],[175,-41],[174,-39]], [[172,-41],[174,-42],[169,-46],[167,-45]]
];

var LAND_PATH_D = (function() {
	var parts = [], i, j, poly, pt;
	for (i = 0; i < WORLD_POLYGONS.length; i++) {
		poly = WORLD_POLYGONS[i];
		for (j = 0; j < poly.length; j++) { pt = projectLonLat(poly[j][0], poly[j][1]); parts.push((j === 0 ? 'M' : 'L') + pt[0] + ' ' + pt[1]); }
		parts.push('Z');
	}
	return parts.join(' ');
})();

var GRATICULE_PATH_D = (function() {
	var parts = [], lats = [-30, 0, 30, 60], lons = [-150, -120, -90, -60, -30, 0, 30, 60, 90, 120, 150], i, k, p;
	for (i = 0; i < lats.length; i++) for (k = -180; k <= 180; k += 15) { p = projectLonLat(k, lats[i]); parts.push((k === -180 ? 'M' : 'L') + p[0] + ' ' + p[1]); }
	for (i = 0; i < lons.length; i++) for (k = -60; k <= 75; k += 5) { p = projectLonLat(lons[i], k); parts.push((k === -60 ? 'M' : 'L') + p[0] + ' ' + p[1]); }
	return parts.join(' ');
})();

/* ==========================================================================
   2. OFFLINE GEO COORDINATE DICTIONARY (55+ COUNTRIES + CN PROVINCES)
   ========================================================================== */
var CC_COORDS = {
	CN:[116.40,39.90,'中国大陆','China'], HK:[114.17,22.32,'中国香港','Hong Kong'], MO:[113.54,22.20,'中国澳门','Macau'], TW:[121.56,25.03,'中国台湾','Taiwan'], JP:[139.69,35.69,'日本','Japan'],
	SG:[103.82,1.35,'新加坡','Singapore'], KR:[126.98,37.57,'韩国','South Korea'], KP:[125.76,39.04,'朝鲜','North Korea'], TH:[100.50,13.76,'泰国','Thailand'], VN:[105.85,21.03,'越南','Vietnam'],
	MY:[101.69,3.14,'马来西亚','Malaysia'], ID:[106.85,-6.21,'印度尼西亚','Indonesia'], PH:[120.98,14.60,'菲律宾','Philippines'], IN:[72.88,19.08,'印度','India'], PK:[73.05,33.68,'巴基斯坦','Pakistan'],
	BD:[90.41,23.81,'孟加拉国','Bangladesh'], KH:[104.92,11.56,'柬埔寨','Cambodia'], LA:[102.63,17.97,'老挝','Laos'], MM:[96.17,16.84,'缅甸','Myanmar'], MN:[106.92,47.92,'蒙古','Mongolia'],
	LK:[79.86,6.93,'斯里兰卡','Sri Lanka'], NP:[85.32,27.72,'尼泊尔','Nepal'], KZ:[71.45,51.16,'哈萨克斯坦','Kazakhstan'], US:[-121.89,37.34,'美国','United States'], CA:[-79.38,43.65,'加拿大','Canada'],
	MX:[-99.13,19.43,'墨西哥','Mexico'], BR:[-46.63,-23.55,'巴西','Brazil'], AR:[-58.38,-34.60,'阿根廷','Argentina'], CL:[-70.67,-33.45,'智利','Chile'], CO:[-74.07,4.71,'哥伦比亚','Colombia'],
	PE:[-77.04,-12.05,'秘鲁','Peru'], GB:[-0.13,51.51,'英国','United Kingdom'], DE:[8.68,50.11,'德国','Germany'], FR:[2.35,48.86,'法国','France'], NL:[4.90,52.37,'荷兰','Netherlands'],
	CH:[8.54,47.37,'瑞士','Switzerland'], SE:[18.07,59.33,'瑞典','Sweden'], NO:[10.75,59.91,'挪威','Norway'], FI:[24.94,60.17,'芬兰','Finland'], DK:[12.57,55.68,'丹麦','Denmark'],
	PL:[21.01,52.23,'波兰','Poland'], IT:[9.19,45.46,'意大利','Italy'], ES:[-3.70,40.42,'西班牙','Spain'], PT:[-9.14,38.72,'葡萄牙','Portugal'], IE:[-6.26,53.35,'爱尔兰','Ireland'],
	AT:[16.37,48.21,'奥地利','Austria'], BE:[4.35,50.85,'比利时','Belgium'], CZ:[14.44,50.08,'捷克','Czechia'], RO:[26.10,44.43,'罗马尼亚','Romania'], BG:[23.32,42.70,'保加利亚','Bulgaria'],
	GR:[23.73,37.98,'希腊','Greece'], HU:[19.04,47.50,'匈牙利','Hungary'], LU:[6.13,49.61,'卢森堡','Luxembourg'], UA:[30.52,50.45,'乌克兰','Ukraine'], RU:[37.62,55.76,'俄罗斯','Russia'],
	TR:[28.98,41.01,'土耳其','Turkey'], AE:[55.27,25.20,'阿联酋','UAE'], IL:[34.78,32.09,'以色列','Israel'], SA:[46.68,24.71,'沙特阿拉伯','Saudi Arabia'], QA:[51.53,25.29,'卡塔尔','Qatar'],
	EG:[31.24,30.04,'埃及','Egypt'], ZA:[28.05,-26.20,'南非','South Africa'], NG:[3.38,6.52,'尼日利亚','Nigeria'], KE:[36.82,-1.29,'肯尼亚','Kenya'], MA:[-7.59,33.57,'摩洛哥','Morocco'],
	AU:[151.21,-33.87,'澳大利亚','Australia'], NZ:[174.76,-36.85,'新西兰','New Zealand'], UN:[169.00,24.50,'未知节点','Unknown']
};

var CN_PROVINCE_COORDS = {
	'北京':[116.40,39.90],'上海':[121.47,31.23],'广东':[113.26,23.13],'广州':[113.26,23.13],'深圳':[114.06,22.54],'珠海':[113.58,22.27],'佛山':[113.12,23.02],
	'东莞':[113.75,23.02],'浙江':[120.15,30.27],'杭州':[120.15,30.27],'宁波':[121.55,29.87],'温州':[120.70,28.00],'江苏':[118.80,32.06],'南京':[118.80,32.06],
	'苏州':[120.59,31.30],'无锡':[120.31,31.49],'四川':[104.07,30.57],'成都':[104.07,30.57],'湖北':[114.30,30.60],'武汉':[114.30,30.60],'福建':[119.30,26.08],
	'福州':[119.30,26.08],'厦门':[118.09,24.48],'泉州':[118.68,24.87],'山东':[117.12,36.65],'济南':[117.12,36.65],'青岛':[120.38,36.07],'陕西':[108.94,34.34],
	'西安':[108.94,34.34],'重庆':[106.55,29.56],'天津':[117.20,39.08],'辽宁':[123.43,41.80],'沈阳':[123.43,41.80],'大连':[121.61,38.91],'湖南':[112.94,28.23],
	'长沙':[112.94,28.23],'安徽':[117.23,31.82],'合肥':[117.23,31.82],'河南':[113.62,34.75],'郑州':[113.62,34.75],'河北':[114.51,38.04],'石家庄':[114.51,38.04],
	'云南':[102.83,24.88],'昆明':[102.83,24.88],'广西':[108.37,22.82],'南宁':[108.37,22.82],'海南':[110.20,20.04],'海口':[110.20,20.04],'三亚':[109.51,18.25],
	'黑龙江':[126.53,45.80],'哈尔滨':[126.53,45.80],'吉林':[125.32,43.82],'长春':[125.32,43.82],'山西':[112.55,37.87],'太原':[112.55,37.87],'江西':[115.86,28.68],
	'南昌':[115.86,28.68],'贵州':[106.63,26.65],'贵阳':[106.63,26.65],'新疆':[87.62,43.82],'乌鲁木齐':[87.62,43.82],'内蒙古':[111.75,40.84],'呼和浩特':[111.75,40.84],
	'甘肃':[103.83,36.06],'兰州':[103.83,36.06],'宁夏':[106.23,38.49],'银川':[106.23,38.49],'青海':[101.78,36.62],'西宁':[101.78,36.62],'西藏':[91.11,29.65],
	'拉萨':[91.11,29.65],'香港':[114.17,22.32],'澳门':[113.54,22.20],'台湾':[121.56,25.03],'台北':[121.56,25.03]
};

var LABEL_OFFSETS = {
	HK:[8,12,'start'], MO:[-14,4,'end'], TW:[11,2,'start'], CN:[-10,-8,'end'], KR:[6,-9,'start'], JP:[10,-5,'start'], SG:[9,10,'start'], MY:[-9,8,'end'],
	VN:[-8,3,'end'], TH:[-8,10,'end'], PH:[9,6,'start'], IN:[-8,8,'end'], GB:[-9,-7,'end'], IE:[-9,5,'end'], NL:[-7,-11,'end'], BE:[-9,6,'end'],
	DE:[9,-7,'start'], FR:[-9,8,'end'], CH:[-8,-6,'end'], IT:[9,10,'start'], ES:[-9,7,'end'], PL:[9,-6,'start'], US:[0,-10,'middle'], UN:[0,-10,'middle']
};
var DIRECT_LABEL_OFFSETS = {
	JP:[10,12,'start'], KR:[8,10,'start'], TW:[11,13,'start'], HK:[-8,12,'end'], SG:[-9,10,'end'], MY:[9,-6,'start'], US:[0,13,'middle'],
	GB:[9,-7,'start'], IE:[-9,-6,'end'], BE:[-9,12,'end'], DE:[9,8,'start'], ES:[-9,-6,'end'], RU:[9,-6,'start']
};

var CLIENT_CC_RULES = [
	[/香港|hong\s*kong|hongkong|(?:^|[^a-z])(?:hk|hkg)(?:$|[^a-z])/i, 'HK'], [/台湾|台灣|台北|臺北|taiwan|taipei|(?:^|[^a-z])(?:tw|tpe|khh|twn)(?:$|[^a-z])/i, 'TW'],
	[/澳门|澳門|macau|macao|(?:^|[^a-z])(?:mo|mfm)(?:$|[^a-z])/i, 'MO'], [/日本|东京|東京|大阪|名古屋|japan|tokyo|osaka|(?:^|[^a-z])(?:jp|tyo|osa|nrt|kix|jpn)(?:$|[^a-z])/i, 'JP'],
	[/新加坡|狮城|獅城|singapore|(?:^|[^a-z])(?:sg|sin|sgp)(?:$|[^a-z])/i, 'SG'], [/韩国|韓國|首尔|首爾|釜山|korea|seoul|(?:^|[^a-z])(?:kr|icn|sel|kor)(?:$|[^a-z])/i, 'KR'],
	[/美国|美國|洛杉矶|洛杉磯|圣何塞|聖何塞|西雅图|西雅圖|硅谷|纽约|紐約|芝加哥|达拉斯|united\s*states|los\s*angeles|san\s*jose|seattle|new\s*york|silicon\s*valley|(?:^|[^a-z])(?:us|usa|lax|sjc|sea|nyc|ords?|dfw)(?:$|[^a-z])/i, 'US'],
	[/德国|德國|法兰克福|法蘭克福|germany|frankfurt|(?:^|[^a-z])(?:de|fra|deu)(?:$|[^a-z])/i, 'DE'], [/英国|英國|伦敦|倫敦|united\s*kingdom|britain|london|england|(?:^|[^a-z])(?:uk|lon|lhr|gbr)(?:$|[^a-z])/i, 'GB'],
	[/法国|法國|巴黎|france|paris|(?:^|[^a-z])(?:fr|cdg)(?:$|[^a-z])/i, 'FR'], [/荷兰|荷蘭|阿姆斯特丹|netherlands|amsterdam|(?:^|[^a-z])(?:nl|ams|nld)(?:$|[^a-z])/i, 'NL'],
	[/加拿大|多伦多|温哥华|canada|toronto|vancouver|(?:^|[^a-z])(?:ca|yyz|yvr)(?:$|[^a-z])/i, 'CA'], [/澳大利亚|澳洲|悉尼|墨尔本|australia|sydney|melbourne|(?:^|[^a-z])(?:au|syd|mel|aus)(?:$|[^a-z])/i, 'AU'],
	[/印度|孟买|新德里|india|mumbai|(?:^|[^a-z])(?:bom|ind)(?:$|[^a-z])/i, 'IN'], [/俄罗斯|俄羅斯|莫斯科|圣彼得堡|russia|moscow|(?:^|[^a-z])(?:ru|mow|svo|rus)(?:$|[^a-z])/i, 'RU'],
	[/土耳其|伊斯坦布尔|turkey|istanbul|(?:^|[^a-z])(?:tr|ist|tur)(?:$|[^a-z])/i, 'TR'], [/巴西|圣保罗|brazil|sao\s*paulo|(?:^|[^a-z])(?:br|gru|bra)(?:$|[^a-z])/i, 'BR'],
	[/马来西亚|馬來西亞|吉隆坡|malaysia|kuala\s*lumpur|(?:^|[^a-z])(?:my|kul|mys)(?:$|[^a-z])/i, 'MY'], [/泰国|泰國|曼谷|thailand|bangkok|(?:^|[^a-z])(?:th|bkk|tha)(?:$|[^a-z])/i, 'TH'],
	[/越南|河内|胡志明|vietnam|hanoi|ho\s*chi\s*minh|(?:^|[^a-z])(?:vn|sgn|han|vnm)(?:$|[^a-z])/i, 'VN'], [/菲律宾|菲律賓|马尼拉|philippines|manila|(?:^|[^a-z])(?:ph|mnl|phl)(?:$|[^a-z])/i, 'PH'],
	[/印度尼西亚|印尼|雅加达|indonesia|jakarta|(?:^|[^a-z])(?:cgk|idn)(?:$|[^a-z])/i, 'ID'], [/阿联酋|阿聯酋|迪拜|dubai|(?:^|[^a-z])(?:ae|dxb|uae)(?:$|[^a-z])/i, 'AE'],
	[/瑞士|苏黎世|switzerland|zurich|(?:^|[^a-z])(?:ch|zrh)(?:$|[^a-z])/i, 'CH'], [/瑞典|斯德哥尔摩|sweden|stockholm|(?:^|[^a-z])(?:arn)(?:$|[^a-z])/i, 'SE'],
	[/芬兰|赫尔辛基|finland|helsinki|(?:^|[^a-z])(?:hel)(?:$|[^a-z])/i, 'FI'], [/挪威|奥斯陆|norway|oslo|(?:^|[^a-z])(?:osl)(?:$|[^a-z])/i, 'NO'],
	[/意大利|米兰|罗马|italy|milan|rome|(?:^|[^a-z])(?:mxp)(?:$|[^a-z])/i, 'IT'], [/西班牙|马德里|spain|madrid|(?:^|[^a-z])(?:mad)(?:$|[^a-z])/i, 'ES'],
	[/波兰|华沙|poland|warsaw|(?:^|[^a-z])(?:waw)(?:$|[^a-z])/i, 'PL'], [/爱尔兰|都柏林|ireland|dublin|(?:^|[^a-z])(?:dub)(?:$|[^a-z])/i, 'IE'],
	[/以色列|特拉维夫|israel|tel\s*aviv|(?:^|[^a-z])(?:tlv)(?:$|[^a-z])/i, 'IL'], [/南非|约翰内斯堡|south\s*africa|johannesburg|(?:^|[^a-z])(?:za|jnb)(?:$|[^a-z])/i, 'ZA'],
	[/智利|圣地亚哥|chile|(?:^|[^a-z])(?:cl|scl)(?:$|[^a-z])/i, 'CL'], [/阿根廷|argentina|(?:^|[^a-z])(?:ar|eze)(?:$|[^a-z])/i, 'AR'],
	[/哥伦比亚|波哥大|colombia|(?:^|[^a-z])(?:bog)(?:$|[^a-z])/i, 'CO'], [/沙特|吉达|saudi|(?:^|[^a-z])(?:jed|ruh)(?:$|[^a-z])/i, 'SA'],
	[/新西兰|奥克兰|new\s*zealand|(?:^|[^a-z])(?:nz|akl)(?:$|[^a-z])/i, 'NZ'], [/哈萨克|kazakh/i, 'KZ'], [/乌克兰|基辅|ukraine|kyiv/i, 'UA']
];

function extractFlagCC(s) {
	for (var i = 0; i + 3 < s.length; i++) {
		if (s.charCodeAt(i) === 55356 && s.charCodeAt(i + 2) === 55356) {
			var c1 = s.charCodeAt(i + 1), c2 = s.charCodeAt(i + 3);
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
	return !!s && (/剩余流量|套餐到期|距离下次重置|下次重置|到期时间|流量重置|重置日|重置时间|官网|订阅|最新网址|建议[：:]|请切换|公告|客服|续费|有效期/.test(s) ||
		/(?:^|\s)(?:traffic|expire|expired|reset|remaining|bandwidth|website|subscription|notice|support)\s*[:：]/i.test(s) ||
		/\d+(?:\.\d+)?\s*[KMGTPE]?B\s*\/\s*\d+(?:\.\d+)?\s*[KMGTPE]?B/i.test(s));
}

function inferClientNodeCC(name) {
	var s = String(name || '');
	if (!s) return 'UN';
	var flagCC = extractFlagCC(s);
	if (flagCC) return flagCC;
	for (var i = 0; i < CLIENT_CC_RULES.length; i++) if (CLIENT_CC_RULES[i][0].test(s)) return CLIENT_CC_RULES[i][1];
	// Guarded standalone GB tag check (never match "64.75 GB", "200GB", etc.)
	var cleanedGB = s.replace(/\d+(?:\.\d+)?\s*[KMGTPE]?B\b/gi, ' ');
	if (/[\[【(]\s*GB\s*[\]】)]/i.test(cleanedGB)) return 'GB';
	if (/(?:^|[^A-Za-z0-9])GB(?:[-_|]|(?=\d)|$|\s)/i.test(cleanedGB) && (!/\d[\d.\s]*GB/i.test(s) || /(?:^|\s)GB[-_|0-9]/i.test(s))) return 'GB';
	// Case-sensitive fallback for uppercase ISO codes (avoids English words like "in", "no", "it", "at")
	var padOrig = ' ' + s + ' ', codes = Object.keys(CC_COORDS);
	for (var j = 0; j < codes.length; j++) {
		var cc = codes[j];
		if (cc !== 'UN' && cc !== 'CN' && cc !== 'GB' && new RegExp('[^A-Za-z]' + cc + '[^A-Za-z]').test(padOrig)) return cc;
	}
	return 'UN';
}

function getCCInfo(cc) {
	var code = String(cc || 'UN').toUpperCase(), en = zi18n.isEn(), row = CC_COORDS[code];
	if (row) return { cc: code, lon: row[0], lat: row[1], label: en ? row[3] : row[2] };
	return { cc: code || 'UN', lon: CC_COORDS.UN[0], lat: CC_COORDS.UN[1], label: (code && code !== 'UN') ? code : (en ? CC_COORDS.UN[3] : CC_COORDS.UN[2]) };
}

function resolveHubGeo(hub) {
	hub = hub || {};
	var city = String(hub.city || '').trim(), prov = String(hub.province || '').trim(), cc = String(hub.cc || '').trim().toUpperCase(), en = zi18n.isEn();
	var keys = Object.keys(CN_PROVINCE_COORDS), i;
	for (i = 0; i < keys.length; i++) if (city && city.indexOf(keys[i]) >= 0) return { lon: CN_PROVINCE_COORDS[keys[i]][0], lat: CN_PROVINCE_COORDS[keys[i]][1], cc: cc || 'CN', place: city };
	for (i = 0; i < keys.length; i++) if (prov && prov.indexOf(keys[i]) >= 0) return { lon: CN_PROVINCE_COORDS[keys[i]][0], lat: CN_PROVINCE_COORDS[keys[i]][1], cc: cc || 'CN', place: city || prov };
	if (cc && CC_COORDS[cc]) return { lon: CC_COORDS[cc][0], lat: CC_COORDS[cc][1], cc: cc, place: city || prov || (en ? CC_COORDS[cc][3] : CC_COORDS[cc][2]) };
	return { lon: 121.47, lat: 31.23, cc: cc || 'CN', place: city || prov || (en ? 'Gateway' : '家庭路由') };
}

function buildArcGeometry(p1, p2, archSign) {
	var x1 = p1[0], y1 = p1[1], x2 = p2[0], y2 = p2[1], dx = x2 - x1, dy = y2 - y1, dist = Math.sqrt(dx * dx + dy * dy);
	if (dist < 1) return { d: 'M' + x1 + ' ' + y1 + ' L' + (x1 + 1) + ' ' + y1, cx: x1, cy: y1 - 8, dist: 1 };
	var nx = -dy / dist, ny = dx / dist;
	if ((archSign == null && ny > 0) || (archSign != null && archSign < 0 && ny < 0)) { nx = -nx; ny = -ny; }
	var lift = Math.min(54, Math.max(10, dist * 0.22));
	var cx = Math.round(((x1 + x2) / 2 + nx * lift) * 10) / 10, cy = Math.round(((y1 + y2) / 2 + ny * lift) * 10) / 10;
	return { d: 'M' + x1 + ' ' + y1 + ' Q' + cx + ' ' + cy + ' ' + x2 + ' ' + y2, cx: cx, cy: cy, dist: dist };
}

function pointOnQuadArc(p1, c, p2, t) {
	var u = 1 - t;
	return [Math.round((u * u * p1[0] + 2 * u * t * c[0] + t * t * p2[0]) * 10) / 10, Math.round((u * u * p1[1] + 2 * u * t * c[1] + t * t * p2[1]) * 10) / 10];
}

var NON_SELECTABLE_GROUPS = { direct: true, reject: true, 'reject-drop': true, pass: true, compatible: true, block: true, 'dns-out': true };
function getSelectableGroups(groups) {
	var seen = {}, out = [];
	asArr(groups).forEach(function(g) {
		var raw = String(g || '').trim();
		if (raw && !NON_SELECTABLE_GROUPS[raw.toLowerCase()] && !seen[raw]) { seen[raw] = true; out.push(raw); }
	});
	return out;
}

function normalizeProxyModel(raw) {
	raw = (raw && typeof raw === 'object') ? raw : {};
	var nodes = asArr(raw.egress_nodes).filter(function(n) {
		return n && n.name && !(isInfoPseudoNode(n.name) && !(Number(n.total_bytes) > 0) && !(Number(n.active_flows) > 0));
	}).map(function(n) {
		var rawName = String(n.raw_name || n.name || ''), cc = String(n.cc || '').trim().toUpperCase();
		if (!cc || cc === 'UN') cc = inferClientNodeCC(rawName);
		return Object.assign({}, n, {
			raw_name: rawName, cc: cc || 'UN', groups: asArr(n.groups), top_hosts: asArr(n.top_hosts),
			active_flows: Number(n.active_flows) || 0, live_bytes: Number(n.live_bytes) || 0,
			total_bytes: Number(n.total_bytes) || 0, effective_bytes: Number(n.effective_bytes) || 0,
			mult: Number(n.mult != null ? n.mult : 1) || 1
		});
	});
	var regMap = {}, regHostMap = {};
	if (nodes.length > 0) {
		nodes.forEach(function(n) {
			var rcc = n.cc || 'UN';
			if (!regMap[rcc]) { regMap[rcc] = { cc: rcc, kind: 'proxy', node_count: 0, active_flows: 0, total_bytes: 0, min_latency_ms: null, nodes: [], top_hosts: [] }; regHostMap[rcc] = {}; }
			var r = regMap[rcc];
			r.node_count += 1; r.active_flows += n.active_flows; r.total_bytes += n.total_bytes;
			if (n.latency_ms != null && !isNaN(Number(n.latency_ms))) {
				var lat = Number(n.latency_ms);
				if (r.min_latency_ms == null || lat < r.min_latency_ms) r.min_latency_ms = lat;
			}
			r.nodes.push(n.name);
			asArr(n.top_hosts).forEach(function(th) { if (th && th.host) regHostMap[rcc][th.host] = (regHostMap[rcc][th.host] || 0) + (Number(th.bytes) || 0); });
		});
	} else {
		asArr(raw.egress_regions).forEach(function(r) {
			if (!r) return;
			var rcc = String(r.cc || 'UN').trim().toUpperCase() || 'UN';
			regMap[rcc] = Object.assign({}, r, {
				cc: rcc, node_count: Number(r.node_count) || asArr(r.nodes).length || 0,
				active_flows: Number(r.active_flows) || 0, total_bytes: Number(r.total_bytes) || 0,
				min_latency_ms: r.min_latency_ms != null ? Number(r.min_latency_ms) : null, nodes: asArr(r.nodes), top_hosts: asArr(r.top_hosts)
			});
		});
	}
	var regions = Object.keys(regMap).map(function(rcc) {
		var r = regMap[rcc];
		if (regHostMap[rcc]) {
			r.top_hosts = Object.keys(regHostMap[rcc]).map(function(h) { return { host: h, bytes: regHostMap[rcc][h] }; })
				.sort(function(a, b) { return b.bytes - a.bytes; }).slice(0, 6);
		}
		return r;
	}).sort(function(a, b) { return (b.active_flows - a.active_flows) || (b.total_bytes - a.total_bytes) || (a.cc < b.cc ? -1 : 1); });

	var directObj = (raw.direct_egress && typeof raw.direct_egress === 'object') ? raw.direct_egress : {};
	var wgObj = (raw.wg && typeof raw.wg === 'object') ? raw.wg : {};
	var wgPeers = asArr(wgObj.peers).map(function(p) {
		return {
			name: String((p && p.name) || ''),
			public_key: String((p && p.public_key) || ''),
			tunnel_ip: String((p && p.tunnel_ip) || ''),
			allowed_ips: asArr(p && p.allowed_ips),
			endpoint: String((p && p.endpoint) || ''),
			endpoint_geo: String((p && p.endpoint_geo) || ''),
			last_handshake: Number(p && p.last_handshake) || 0,
			rx_bytes: Number(p && p.rx_bytes) || 0,
			tx_bytes: Number(p && p.tx_bytes) || 0,
			online: !!(p && p.online)
		};
	});
	var wgOnlinePeers = wgObj.online_peers != null
		? (Number(wgObj.online_peers) || 0)
		: wgPeers.filter(function(p) { return p.online; }).length;
	return {
		ts: Number(raw.ts) || 0, engine: String(raw.engine || 'none'), engine_label: String(raw.engine_label || raw.engine || 'Proxy'),
		hub: (raw.hub && typeof raw.hub === 'object') ? raw.hub : {}, trusted_proxies: asArr(raw.trusted_proxies), lucky: !!raw.lucky,
		wg: {
			available: !!wgObj.available, running: !!wgObj.running, listening: !!wgObj.listening,
			engine: String(wgObj.engine || ''), interface: String(wgObj.interface || ''), version: String(wgObj.version || ''),
			online_peers: wgOnlinePeers,
			endpoint_host: String(wgObj.endpoint_host || ''), listen_port: Number(wgObj.listen_port) || 0,
			addresses: asArr(wgObj.addresses), server_public_key: String(wgObj.server_public_key || ''),
			mtu: wgObj.mtu != null ? Number(wgObj.mtu) : null, peer_count: Number(wgObj.peer_count) || 0,
			peers: wgPeers
		},
		ingresses: Array.isArray(raw.ingresses) ? raw.ingresses : [],
		attack_countries: asArr(raw.attack_countries), fail_24h: Number(raw.fail_24h) || 0, auto_24h: Number(raw.auto_24h) || 0,
		realip_ok: raw.realip_ok !== false, egress_nodes: nodes, egress_regions: regions,
		direct_egress: {
			active_flows: Number(directObj.active_flows) || Number(raw.active_direct_flows) || 0,
			cn_ms: directObj.cn_ms != null ? Number(directObj.cn_ms) : (raw.hub && raw.hub.cn_ms != null ? Number(raw.hub.cn_ms) : null),
			regions: asArr(directObj.regions).map(function(dr) {
				return { cc: String((dr && dr.cc) || 'UN').trim().toUpperCase() || 'UN', active_flows: Number(dr && dr.active_flows) || 0, sample_hosts: asArr(dr && dr.sample_hosts) };
			})
		},
		active_proxy_flows: Number(raw.active_proxy_flows) || 0, active_direct_flows: Number(raw.active_direct_flows) || 0, total_proxy_bytes: Number(raw.total_proxy_bytes) || 0
	};
}

function pmDrillItemHtml(kind, key, tone, cc, name, meta, metric, metricTone) {
	var aria = name + ' · ' + meta + (metric ? (' · ' + metric) : '');
	return '<button type="button" class="zora-pm-drill-item zora-drawer-card is-interactive" data-pm-drill-kind="' + esc(kind) + '" data-pm-drill-key="' + esc(key) + '" aria-label="' + esc(aria) + '">' +
		'<span class="zora-pm-drill-row1">' +
			'<span class="zora-pm-drill-dot is-' + esc(tone) + '"></span>' +
			(cc ? '<span class="zora-pm-drill-cc mono">' + esc(cc) + '</span>' : '') +
			'<span class="zora-pm-drill-name">' + esc(name) + '</span>' +
			(metric ? '<span class="zora-pm-drill-metric mono tabular' + (metricTone ? ' ' + metricTone : '') + '">' + esc(metric) + '</span>' : '') +
		'</span>' +
		'<span class="zora-pm-drill-row2"><span class="zora-pm-drill-meta mono tabular">' + esc(meta) + '</span>' +
			'<span class="zora-pm-drill-arrow" aria-hidden="true">' + zicons.CHEV_RIGHT + '</span></span>' +
		'</button>';
}

function buildEgressDrawerOverviewHtml(model, en) {
	model = model || {};
	var inboundItems = [], egressItems = [];
	if (model.lucky) inboundItems.push(pmDrillItemHtml('ingress', 'proxy', 'proxy', '', en ? 'Lucky Proxy' : 'Lucky 反代', ':1443', '', ''));
	if (model.wg && model.wg.available) {
		var wgMeta = model.wg.running
			? ((Number(model.wg.online_peers) || 0) + '/' + (Number(model.wg.peer_count) || 0) + (en ? ' peers' : ' 节点'))
			: (en ? 'Stopped' : '已停止');
		if (model.wg.listen_port) wgMeta += ' · :' + model.wg.listen_port;
		inboundItems.push(pmDrillItemHtml('ingress', 'wg', 'wg', '', 'WireGuard', wgMeta, '', ''));
	}
	(model.egress_regions || []).forEach(function(r) {
		var cc = String(r.cc || 'UN').toUpperCase(), info = getCCInfo(cc);
		var meta = (Number(r.node_count) || 0) + (en ? ' nodes' : ' 节点') + ' · ' + (Number(r.active_flows) || 0) + (en ? ' active' : ' 活跃');
		var latTxt = (r.min_latency_ms != null) ? (r.min_latency_ms + 'ms') : '--';
		egressItems.push(pmDrillItemHtml('egress', cc, 'egress', cc, info.label, meta, latTxt, latTone(r.min_latency_ms)));
	});
	var egressSection = egressItems.length
		? '<div class="zora-pm-drill-section zora-drawer-sec" data-pm-section="egress"><div class="zora-pm-drill-subhead zora-drawer-sec-head"><span>' + (en ? 'Proxy Egress Regions' : '代理出口地区') + '</span></div><div class="zora-pm-drill-list">' + egressItems.join('') + '</div></div>'
		: '';
	var inboundSection = inboundItems.length
		? '<div class="zora-pm-drill-section zora-drawer-sec" data-pm-section="inbound"><div class="zora-pm-drill-subhead zora-drawer-sec-head"><span>' + (en ? 'Inbound / Home Access' : '入站 / 回家服务') + '</span></div><div class="zora-pm-drill-list">' + inboundItems.join('') + '</div></div>'
		: '';
	return '<div class="zora-pm-drawer-kpis">' +
		pmKpi(en ? 'Active Flows' : '活跃连接', Number(model.active_proxy_flows) || 0) +
		pmKpi(en ? 'Egress Regions' : '出口地区', (model.egress_regions || []).length) +
		pmKpi(en ? 'Proxy Nodes' : '代理节点', (model.egress_nodes || []).length) + '</div>' +
		(egressSection + inboundSection || '<div class="zora-muted-note">' + (en ? 'No proxy egress yet' : '暂无代理出口') + '</div>');
}

function buildDirectDrawerOverviewHtml(model, en) {
	model = model || {};
	var regs = (model.direct_egress && model.direct_egress.regions) || [];
	var items = regs.map(function(dr) {
		var cc = String(dr.cc || 'UN').toUpperCase(), info = getCCInfo(cc);
		var meta = (Number(dr.active_flows) || 0) + (en ? ' active flows' : ' 活跃直连');
		return pmDrillItemHtml('direct', cc, 'direct', cc, info.label, meta, '', '');
	});
	var cnTxt = (model.direct_egress && model.direct_egress.cn_ms != null) ? (model.direct_egress.cn_ms + ' ms') : '--';
	return '<div class="zora-pm-drawer-kpis">' +
		pmKpi(en ? 'Active Direct' : '活跃直连', Number(model.active_direct_flows) || 0) +
		pmKpi(en ? 'Direct Regions' : '直连地区', regs.length) +
		pmKpi(en ? 'Domestic RTT' : '国内延迟', cnTxt) + '</div>' +
		(items.length ? '<div class="zora-pm-drill-section zora-drawer-sec" data-pm-section="direct"><div class="zora-pm-drill-subhead zora-drawer-sec-head"><span>' + (en ? 'Direct Regions' : '直连地区') + '</span></div><div class="zora-pm-drill-list">' + items.join('') + '</div></div>' : '<div class="zora-muted-note">' + (en ? 'No direct egress records' : '暂无直连出口记录') + '</div>');
}

function latTone(ms) { return (ms == null || isNaN(Number(ms))) ? '' : (Number(ms) <= 80 ? 'is-ok' : (Number(ms) <= 180 ? 'is-warn' : 'is-danger')); }
function fmtAgo(ts, en) {
	var n = Number(ts) || 0;
	if (n <= 0) return en ? 'Never' : '从未';
	var diff = Math.max(0, Math.floor(Date.now() / 1000) - n);
	if (diff < 60) return diff + (en ? 's ago' : '秒前');
	if (diff < 3600) return Math.floor(diff / 60) + (en ? 'm ago' : '分钟前');
	if (diff < 86400) return Math.floor(diff / 3600) + (en ? 'h ago' : '小时前');
	return Math.floor(diff / 86400) + (en ? 'd ago' : '天前');
}
function wgEngineLabel(wg) {
	if (!wg) return 'WireGuard';
	return wg.version || (wg.engine === 'kernel' ? 'WireGuard (kernel)' : wg.engine === 'wireguard-go' ? 'WireGuard (wireguard-go)' : wg.engine === 'sing-box' ? 'WireGuard (sing-box)' : 'WireGuard');
}

function cullLabelCandidates(candidates, s) {
	candidates.sort(function(a, b) { return (b.priority || 0) - (a.priority || 0); });
	var placed = [], out = [];
	for (var i = 0; i < candidates.length; i++) {
		var c = candidates[i], fs = c.fontSize, txt = String(c.text || ''), w = 0;
		for (var k = 0; k < txt.length; k++) w += (txt.charCodeAt(k) > 255) ? fs : (fs * 0.62);
		w = Math.max(fs * 2, w);
		var px = 3.5 * s, py = 2.5 * s;
		var box = {
			left: c.anchor === 'end' ? (c.x - w - px) : (c.anchor === 'middle' ? (c.x - w / 2 - px) : (c.x - px)),
			right: c.anchor === 'end' ? (c.x + px) : (c.anchor === 'middle' ? (c.x + w / 2 + px) : (c.x + w + px)),
			top: c.y - fs * 0.92 - py, bottom: c.y + fs * 0.35 + py
		};
		var hit = false;
		if (!c.force) for (var j = 0; j < placed.length; j++) {
			var p = placed[j];
			if (!(box.right < p.left || box.left > p.right || box.bottom < p.top || box.top > p.bottom)) { hit = true; break; }
		}
		if (!hit) {
			placed.push(box);
			out.push('<text class="zora-pm-label ' + c.cls + '"' + (c.id ? (' data-pm-label-id="' + esc(c.id) + '"') : '') + ' x="' + c.x.toFixed(1) + '" y="' + c.y.toFixed(1) + '" text-anchor="' + c.anchor + '" font-size="' + fs.toFixed(1) + '">' + esc(c.text) + '</text>');
		}
	}
	return out;
}

/* ==========================================================================
   3. SHARED HTML / SVG BUILDER HELPERS
   ========================================================================== */
function pmKpi(lbl, val) { return '<div class="zora-pm-drawer-kpi"><span class="zora-muted-note">' + lbl + '</span><strong class="mono tabular">' + val + '</strong></div>'; }
function pmStatus(tone, text) { return '<span class="z-status ' + (tone || 'is-muted') + '"><span class="z-status-dot" aria-hidden="true"></span><span>' + esc(text) + '</span></span>'; }
function pmAuditRow(left, right) { return '<div class="zora-audit-row"><span class="mono zora-audit-ip">' + left + '</span>' + right + '</div>'; }
function pmSection(headHtml, bodyHtml, gap) {
	return '<div class="zora-drawer-sec is-divided"><div class="zora-drawer-sec-head">' + headHtml + '</div><div class="zora-drawer-list"' + (gap ? (' style="gap:' + gap + 'px;"') : '') + '>' + bodyHtml + '</div></div>';
}
function pmHostRows(hosts, emptyTxt) {
	return hosts.length ? hosts.map(function(h) { return pmAuditRow(esc(h.host || '-'), '<span class="mono tabular zora-muted-note zora-audit-val">' + fmtBytes(h.bytes || 0) + '</span>'); }).join('')
		: '<div class="zora-muted-note">' + emptyTxt + '</div>';
}
function pmPicker(attr, idx, prompt, items, groupFn, nodeFn, labelFn) {
	return '<div class="zora-pm-node-groups" ' + attr + '="' + idx + '" hidden style="padding-top:4px;border-top:1px dashed var(--hairline);"><span class="zora-muted-note" style="font-size:var(--fs-xs);">' + prompt + '</span>' +
		items.map(function(it) { return '<button type="button" class="micro-pill is-xs" data-pmd-pick-group="' + esc(groupFn(it)) + '" data-pmd-pick-node="' + esc(nodeFn(it)) + '">' + esc(labelFn(it)) + '</button>'; }).join('') + '</div>';
}
function disconnectObs(inst) {
	if (inst._selfObserver) { try { inst._selfObserver.disconnect(); } catch (e) {} inst._selfObserver = null; }
	inst._observedCard = null;
}

function inferRegionDrawerParent(kind, key) {
	var k = String(kind || '').trim(), ky = (key == null) ? '' : String(key).trim();
	if (k === 'egress' && ky) return { kind: 'egress', key: '' };
	if (k === 'direct' && ky) return { kind: 'direct', key: '' };
	if (k === 'ingress' && (ky === 'proxy' || ky === 'wg')) return { kind: 'egress', key: '' };
	return null;
}

/* ==========================================================================
   4. MODULE CONTROLLER
   ========================================================================== */
return baseclass.extend({
	buildEgressDrawerOverviewHtml: buildEgressDrawerOverviewHtml,
	buildDirectDrawerOverviewHtml: buildDirectDrawerOverviewHtml,
	inferRegionDrawerParent: inferRegionDrawerParent,
	create: function(ov) {
		var inst = Object.create(this);
		Object.assign(inst, {
			ov: ov, data: null, ledgerData: null, ledgerTab: 'nodes', ledgerRange: 'today',
			mode: 'all', zoom: 'global', vp: Object.assign({}, PRESET_GLOBAL),
			customZoom: false, boxZoomMode: false, _didDrag: false, _gestureActive: false, _pendingRender: false,
			_animRaf: 0, _panRaf: 0, _zoomRenderTimer: 0, _boundKeyEvt: false,
			maskWanIp: false, selected: null, drawerEl: null, _pmDrawerParent: null, _boundCloseEvt: false,
			_lastRenderSig: '', _lastStructSig: '', _lastLedgerSig: '', _lastLedgerTab: '', _lastLedgerRange: '',
			_ledgerReqSeq: 0, _ledgerLoading: false, _ledgerPruning: false,
			_pinMeta: {}, _model: null, _selfObserver: null, _observedCard: null,
			_keyHandler: null
		});
		return inst;
	},

	destroy: function() {
		if (this._boundKeyEvt && this._keyHandler) { window.removeEventListener('keydown', this._keyHandler); this._keyHandler = null; this._boundKeyEvt = false; }
		this.stopCameraAnim(); disconnectObs(this);
	},

	ensureViewportObserver: function(body) {
		var card = (body && body.closest) ? (body.closest('.bento-widget-proxy_map') || body.closest('.bento-card')) : null;
		if (!card) return;
		if (card._zoraObserved || card._zoraInView !== undefined) { disconnectObs(this); return; }
		if (typeof IntersectionObserver !== 'function') { card._zoraInView = true; card.classList.add('is-in-view'); return; }
		if (this._observedCard === card && this._selfObserver) return;
		disconnectObs(this);
		this._observedCard = card;
		this._selfObserver = new IntersectionObserver(function(entries) {
			for (var i = 0; i < entries.length; i++) {
				var target = entries[i].target, inView = !!entries[i].isIntersecting;
				target._zoraInView = inView; target.classList.toggle('is-in-view', inView);
			}
		}, { rootMargin: '80px 0px', threshold: 0.01 });
		this._selfObserver.observe(card);
	},

	getPresetViewport: function(name) { return Object.assign({}, (name === 'apac') ? PRESET_APAC : PRESET_GLOBAL); },

	isAtActivePreset: function(vp) {
		var p = this.getPresetViewport(this.zoom);
		return Math.abs(vp.x - p.x) < 0.8 && Math.abs(vp.y - p.y) < 0.8 && Math.abs(vp.w - p.w) < 0.8 && Math.abs(vp.h - p.h) < 0.8;
	},

	stopCameraAnim: function() {
		if (this._animRaf) { cancelAnimationFrame(this._animRaf); this._animRaf = 0; }
		if (this._panRaf) { cancelAnimationFrame(this._panRaf); this._panRaf = 0; }
		if (this._zoomRenderTimer) { clearTimeout(this._zoomRenderTimer); this._zoomRenderTimer = 0; }
	},

	applyLiveViewport: function(stage, svg) {
		if (!stage) stage = byId(this.ov, 'zora-pm-stage');
		if (!svg && stage) svg = stage.querySelector('.zora-pm-svg');
		if (svg) { svg.setAttribute('viewBox', formatViewBox(this.vp)); svg.style.setProperty('--pm-s', viewportScale(this.vp).toFixed(3)); }
		if (!stage) return;
		stage.classList.toggle('is-pannable', this.vp.w < 799 && !this.boxZoomMode);
		stage.classList.toggle('is-boxzoom', !!this.boxZoomMode);
		var badge = stage.querySelector('#zora-pm-zoom-badge');
		if (badge) { badge.textContent = (MAP_W / this.vp.w).toFixed(1) + '×'; badge.hidden = !this.customZoom; }
		var resetBtn = stage.querySelector('[data-pm-ctrl="reset"]'); if (resetBtn) resetBtn.hidden = !this.customZoom;
		var inBtn = stage.querySelector('[data-pm-ctrl="in"]'); if (inBtn) inBtn.disabled = (this.vp.w <= MIN_VP_W + 0.5);
		var outBtn = stage.querySelector('[data-pm-ctrl="out"]'); if (outBtn) outBtn.disabled = (this.vp.w >= MAX_VP_W - 0.5);
		var boxBtn = stage.querySelector('[data-pm-ctrl="box"]');
		if (boxBtn) { boxBtn.classList.toggle('is-active', !!this.boxZoomMode); boxBtn.setAttribute('aria-pressed', this.boxZoomMode ? 'true' : 'false'); }
	},

	scheduleZoomRender: function(delayMs) {
		var self = this;
		if (this._zoomRenderTimer) clearTimeout(this._zoomRenderTimer);
		this._zoomRenderTimer = setTimeout(function() { self._zoomRenderTimer = 0; if (!self._gestureActive && self.mode !== 'ledger') self.render(); }, delayMs || 120);
	},

	animateViewportTo: function(targetVp, opts) {
		var self = this; opts = opts || {};
		var target = clampViewport(targetVp, opts.preserveAspect);
		this.stopCameraAnim();
		this.customZoom = (opts.customZoom != null) ? !!opts.customZoom : !this.isAtActivePreset(target);
		var stage = byId(this.ov, 'zora-pm-stage'), svg = stage ? stage.querySelector('.zora-pm-svg') : null;
		if (!stage || !svg || prefersReducedMotion() || this.mode === 'ledger') { this.vp = target; this.render(); return; }
		var start = Object.assign({}, this.vp), dur = opts.duration || 220, t0 = performance.now();
		var step = function(now) {
			var t = Math.min(1, (now - t0) / dur), ease = 1 - Math.pow(1 - t, 3);
			self.vp = { x: start.x + (target.x - start.x) * ease, y: start.y + (target.y - start.y) * ease, w: start.w + (target.w - start.w) * ease, h: start.h + (target.h - start.h) * ease };
			self.applyLiveViewport(stage, svg);
			if (t < 1) self._animRaf = requestAnimationFrame(step);
			else { self._animRaf = 0; self.vp = target; if (!self._gestureActive && self.mode !== 'ledger') self.render(); }
		};
		this._animRaf = requestAnimationFrame(step);
	},

	zoomByFactor: function(factor, anchorSvg, centerOnAnchor) {
		var newW = Math.max(MIN_VP_W, Math.min(MAX_VP_W, this.vp.w / factor)), newH = newW / MAP_ASPECT, x, y;
		if (anchorSvg && centerOnAnchor) { x = anchorSvg.x - newW / 2; y = anchorSvg.y - newH / 2; }
		else if (anchorSvg) { x = anchorSvg.x - ((anchorSvg.x - this.vp.x) / this.vp.w) * newW; y = anchorSvg.y - ((anchorSvg.y - this.vp.y) / this.vp.h) * newH; }
		else { x = this.vp.x + (this.vp.w - newW) / 2; y = this.vp.y + (this.vp.h - newH) / 2; }
		var target = clampViewport({ x: x, y: y, w: newW, h: newH });
		this.animateViewportTo(target, { customZoom: !this.isAtActivePreset(target) });
	},

	buildShell: function(cfg, meta) {
		var self = this, en = zi18n.isEn(), title = (meta && meta.title) ? meta.title : zi18n.t('card.proxy_map.title');
		var zoomBtn = E('button', {
			type: 'button', 'class': 'micro-pill' + (this.zoom === 'apac' ? ' is-active' : ''), id: 'zora-pm-zoom-btn', 'aria-pressed': this.zoom === 'apac' ? 'true' : 'false', title: en ? 'Toggle Global / APAC viewport' : '切换全球 / 亚太视口',
			click: function() {
				self.zoom = (self.zoom === 'global') ? 'apac' : 'global'; self.customZoom = false; self.boxZoomMode = false;
				self.syncHeader(self.data ? normalizeProxyModel(self.data) : null);
				self.animateViewportTo(self.getPresetViewport(self.zoom), { customZoom: false, preserveAspect: false });
			}
		}, [E('span', { 'class': 'pill-mini-dot', 'aria-hidden': 'true' }), E('span', { id: 'zora-pm-zoom-lbl' }, this.zoom === 'apac' ? (en ? 'APAC' : '亚太') : (en ? 'Global' : '全球'))]);

		var modeSeg = E('div', { 'class': 'seg-control zora-mini-seg', id: 'zora-pm-modes' }, [
			{ k: 'all', l: en ? 'All' : '全景' }, { k: 'egress', l: en ? 'Egress' : '出口' },
			{ k: 'ingress', l: en ? 'Ingress' : '入口' }, { k: 'ledger', l: en ? 'Ledger' : '账本' }
		].map(function(o) {
			return E('button', {
				type: 'button', 'class': 'seg-btn' + (self.mode === o.k ? ' is-active' : ''), 'data-pm-mode': o.k,
				click: function() {
					self.mode = o.k;
					if (o.k === 'ledger' && (!self.ledgerData || String(self.ledgerData.range || 'total') !== (self.ledgerRange || 'today'))) self.fetchLedgerRange(self.ledgerRange || 'today');
					else self.render();
				}
			}, o.l);
		}));
		var caps = (this.ov && this.ov.capabilities) || {};
		var initEngLbl = caps.proxy_label || (en ? 'Proxy' : '代理');
		var engBadge = E('span', { 'class': 'z-status is-accent', id: 'zora-pm-engine-badge' }, initEngLbl);
		engBadge.innerHTML = '<span class="z-status-dot" aria-hidden="true"></span><span class="z-status-lbl">' + esc(initEngLbl) + '</span>';
		return E('div', { 'class': 'bento-inner' }, [
			E('div', { 'class': 'card-head' }, [
				E('div', { 'class': 'card-head-left' }, [E('h2', { 'class': 'card-title' }, title), engBadge]),
				E('div', { 'class': 'card-head-right' }, [modeSeg, zoomBtn])
			]),
			E('div', { 'class': 'bento-body zora-pm-body', id: 'zora-proxy-map-body' })
		]);
	},

	mountOverlays: function() {
		var old = document.getElementById('zora-proxymap-drawer'); if (old) old.remove();
		var self = this, en = zi18n.isEn();
		var drawer = E('aside', { 'class': 'glass-drawer glass-overlay-panel', id: 'zora-proxymap-drawer', 'aria-label': en ? 'Topology Node Details' : '出入口节点详情' }, [
			E('div', { 'class': 'sheet-grabber', 'aria-hidden': 'true' }),
			E('div', { style: 'display:flex;justify-content:space-between;align-items:flex-start;gap:12px;' }, [
				E('div', { style: 'min-width:0;flex:1;display:flex;flex-direction:column;gap:6px;' }, [
					E('button', { type: 'button', id: 'zora-pmd-back', 'class': 'zora-pmd-back', hidden: true, 'aria-label': en ? 'Back to overview' : '返回总览', click: function(ev) { if (ev && ev.stopPropagation) ev.stopPropagation(); var parent = self._pmDrawerParent; if (parent && parent.kind) self.openRegionDrawer(parent.kind, parent.key || ''); } }, '← ' + (en ? 'Back' : '返回')),
					E('div', { style: 'min-width:0;display:flex;flex-direction:column;gap:4px;' }, [
						E('div', { 'class': 'zora-overlay-title', style: 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;', id: 'zora-pmd-title' }, '-'),
						E('div', { 'class': 'zora-overlay-sub mono', style: 'line-height:1.45;margin-top:0;', id: 'zora-pmd-sub' }, '-')
					])
				]),
				E('button', { type: 'button', 'class': 'btn-ghost is-sm', id: 'zora-pmd-close', style: 'flex-shrink:0;', click: function() { self.closeOverlays(true); } }, zi18n.t('common.close'))
			]),
			E('div', { id: 'zora-pmd-body', style: 'display:flex;flex-direction:column;gap:12px;flex:1;' })
		]);
		(document.getElementById('zora-overlays-root') || document.body).appendChild(drawer);
		this.drawerEl = drawer;
		if (window.ZoraShell && typeof window.ZoraShell.bindSheetSwipe === 'function') window.ZoraShell.bindSheetSwipe(drawer, function() { self.closeOverlays(true); });
		if (!this._boundCloseEvt) { this._boundCloseEvt = true; window.addEventListener('zora:overlays-close', function() { self.closeOverlays(false); }); }
	},

	closeOverlays: function(alsoScrim) {
		var el = this.drawerEl || document.getElementById('zora-proxymap-drawer'); if (el) el.classList.remove('is-open');
		if (alsoScrim) {
			var scrim = document.getElementById('zora-scrim'); if (scrim) scrim.classList.remove('is-open');
			document.body.classList.remove('zora-overlay-lock');
		}
	},

	clearSelection: function() {
		var hadSel = !!this.selected;
		if (this.drawerEl && this.drawerEl.classList && this.drawerEl.classList.contains('is-open')) this.closeOverlays(true);
		this.selected = null;
		if (hadSel) this.render();
	},

	ingest: function(mapData) { if (mapData && typeof mapData === 'object') this.data = mapData; },

	ingestLedger: function(ledgerData) {
		if (!ledgerData || typeof ledgerData !== 'object') return;
		if (this.ledgerRange && String(ledgerData.range || 'total') !== this.ledgerRange) {
			if (this.mode === 'ledger' && !this._ledgerLoading) this.fetchLedgerRange(this.ledgerRange, { silent: true });
			return;
		}
		this.ledgerData = ledgerData;
	},

	fetchLedgerRange: function(range, opts) {
		var self = this, targetRange = range || this.ledgerRange || 'today', seq = ++this._ledgerReqSeq;
		this._ledgerLoading = true;
		if (!(opts && opts.silent)) { this._lastLedgerSig = ''; this.render(); }
		var done = function(res) {
			if (seq !== self._ledgerReqSeq) return;
			self._ledgerLoading = false;
			if (res && res.success !== false && res.ok !== false && (Array.isArray(res.nodes) || Array.isArray(res.groups) || res.available === false)) self.ledgerData = res;
			self._lastLedgerSig = ''; self.render();
		};
		return safeCall(zrpc.callProxyLedger(targetRange)).then(done).catch(function() { done(null); });
	},

	syncHeader: function(model) {
		var self = this, en = zi18n.isEn(), engEl = byId(this.ov, 'zora-pm-engine-badge');
		if (engEl) {
			var ld = this.ledgerData;
			var lbl = (model && model.engine_label) ? model.engine_label : (ld && ld.available ? (ld.engine_label || ld.engine || 'Proxy') : (ld && ld.available === false ? (en ? 'Disabled' : '未启用') : 'Proxy'));
			var isOff = (model && model.engine === 'none') || (!model && ld && ld.available === false);
			var engCls = 'z-status ' + (isOff ? 'is-warn' : 'is-accent');
			if (engEl.className !== engCls) engEl.className = engCls;
			var engLblEl = engEl.querySelector('.z-status-lbl');
			if (engLblEl) setTxt(engLblEl, lbl);
			else engEl.innerHTML = '<span class="z-status-dot" aria-hidden="true"></span><span class="z-status-lbl">' + esc(lbl) + '</span>';
		}
		var modesEl = byId(this.ov, 'zora-pm-modes');
		if (modesEl) {
			var modeLabels = { all: en ? 'All' : '全景', egress: en ? 'Egress' : '出口', ingress: en ? 'Ingress' : '入口', ledger: en ? 'Ledger' : '账本' };
			modesEl.querySelectorAll('[data-pm-mode]').forEach(function(b) {
				var k = b.getAttribute('data-pm-mode');
				if (modeLabels[k]) setTxt(b, modeLabels[k]);
				b.classList.toggle('is-active', k === self.mode);
			});
		}
		var zoomBtn = byId(this.ov, 'zora-pm-zoom-btn');
		if (zoomBtn) {
			var hideZoom = (this.mode === 'ledger'), isApac = this.zoom === 'apac';
			if (zoomBtn.hidden !== hideZoom) zoomBtn.hidden = hideZoom;
			var zLbl = zoomBtn.querySelector('#zora-pm-zoom-lbl');
			if (zLbl) setTxt(zLbl, isApac ? (en ? 'APAC' : '亚太') : (en ? 'Global' : '全球'));
			var zTitle = en ? 'Toggle Global / APAC viewport' : '切换全球 / 亚太视口';
			if (zoomBtn.title !== zTitle) zoomBtn.title = zTitle;
			zoomBtn.classList.toggle('is-active', isApac);
			zoomBtn.classList.remove('is-live');
			zoomBtn.setAttribute('aria-pressed', isApac ? 'true' : 'false');
		}
		setTxt(document.getElementById('zora-pmd-close'), zi18n.t('common.close'));
	},

	render: function() {
		var body = byId(this.ov, 'zora-proxy-map-body');
		if (!body) return;
		this.ensureViewportObserver(body);
		var lang = zi18n.getLang(), en = (lang === 'en');

		if (this.mode === 'ledger') {
			this.stopCameraAnim(); this._lastRenderSig = ''; this._lastStructSig = '';
			var lModel = this.data ? normalizeProxyModel(this.data) : null;
			this.syncHeader(lModel); this.renderLedger(body, lModel); return;
		}
		// Never tear down the SVG mid-pan or mid-box-select; defer until pointerup
		if (this._gestureActive) { this._pendingRender = true; return; }
		if (!this.data) {
			var loadSig = 'loading:' + lang + ':' + this.mode + ':' + this.zoom;
			this._lastStructSig = ''; this._lastLedgerSig = '';
			if (this._lastRenderSig === loadSig && body.childNodes.length > 0) return;
			this.syncHeader(null); patchHtmlAnchored(body, '<div class="zora-empty-state">' + esc(zi18n.t('common.loading')) + '</div>');
			this._lastRenderSig = loadSig; return;
		}

		var model = normalizeProxyModel(this.data);
		if (!this.vp) this.vp = this.getPresetViewport(this.zoom);
		var vpKey = this.vp.x.toFixed(1) + ',' + this.vp.y.toFixed(1) + ',' + this.vp.w.toFixed(1) + ',' + this.vp.h.toFixed(1);
		var selKey = this.selected ? (this.selected.kind + ':' + this.selected.key) : '';
		var hub = model.hub || {}, hubGeo = resolveHubGeo(hub), hubPx = projectLonLat(hubGeo.lon, hubGeo.lat);
		var showEgress = (this.mode === 'all' || this.mode === 'egress'), showIngress = (this.mode === 'all' || this.mode === 'ingress');
		var tp0 = model.trusted_proxies[0] || {}, tpCC = String(tp0.cc || '').trim().toUpperCase();
		var atkList = model.attack_countries.slice(0, (this.mode === 'ingress') ? 8 : 5);

		var renderSig = [
			this.mode, this.zoom, lang, this.maskWanIp ? 1 : 0, selKey, this.customZoom ? 1 : 0, this.boxZoomMode ? 1 : 0, vpKey, model.engine, model.engine_label,
			hub.wan_up ? 1 : 0, hub.wan_ip || '', hub.wan_ip6 || '', hub.wan_ip6_geo || '', hub.city || '', hub.province || '', hub.cc || '', hub.isp || '',
			hub.cn_ms != null ? hub.cn_ms : '', hub.proxy_ms != null ? hub.proxy_ms : '', hub.dns_ms != null ? hub.dns_ms : '', hub.loss_pct || 0,
			model.active_proxy_flows, model.active_direct_flows, model.total_proxy_bytes, model.egress_nodes.length,
			model.egress_regions.map(function(r) { return r.cc + ':' + r.node_count + ':' + r.active_flows + ':' + r.total_bytes + ':' + (r.min_latency_ms != null ? r.min_latency_ms : ''); }).join(','),
			model.direct_egress.active_flows, model.direct_egress.cn_ms != null ? model.direct_egress.cn_ms : '',
			model.direct_egress.regions.map(function(dr) { return dr.cc + ':' + dr.active_flows + ':' + dr.sample_hosts.slice(0, 2).join('/'); }).join(','),
			model.fail_24h, model.auto_24h, model.realip_ok ? 1 : 0, model.lucky ? 1 : 0, model.trusted_proxies.length, tp0.ip || '', tpCC, tp0.isp || '',
			model.wg.available ? 1 : 0, model.wg.running ? 1 : 0, model.wg.listening ? 1 : 0, model.wg.peer_count, model.wg.online_peers, model.wg.engine, model.wg.interface, model.wg.listen_port || 0, model.wg.endpoint_host || '',
			model.wg.peers.map(function(pr) { return (pr.endpoint || '') + ':' + (pr.endpoint_geo || ''); }).join(','),
			model.ingresses.length,
			atkList.map(function(a) { return (a && a.cc ? String(a.cc).toUpperCase() : '') + ':' + (Number(a && a.count) || 0); }).join(',')
		].join('|');

		var mountedStage = body.querySelector('#zora-pm-stage');
		if (renderSig === this._lastRenderSig && mountedStage) return;

		this.syncHeader(model); this._model = model; this._lastLedgerSig = '';

		var pinMeta = {}, labelTextMap = {};
		function setPin(id, cc, title, subtitle, rows, lbl) {
			pinMeta[id] = cc ? { cc: cc, title: title, subtitle: subtitle, rows: rows } : { title: title, subtitle: subtitle, rows: rows };
			if (lbl != null) labelTextMap[id] = lbl;
		}
		var wanShow = hub.wan_ip ? (this.maskWanIp ? maskIp(hub.wan_ip) : hub.wan_ip) : '--';
		var wgChipTxt = (model.wg.online_peers > 0) ? ('WG · ' + model.wg.online_peers + '/' + model.wg.peer_count) : ('WG · ' + model.wg.peer_count);
		var wgStatusTxt = !model.wg.available ? (en ? 'WG Off' : 'WG 未启用') : (model.wg.running ? (model.wg.online_peers > 0 ? ('WG ' + model.wg.online_peers + '/' + model.wg.peer_count + (en ? ' online' : ' 在线')) : ('WG ' + model.wg.peer_count + ' peers')) : (en ? 'WG Stopped' : 'WG 已停'));
		var luckyTxt = model.lucky ? (en ? 'Lucky Proxy' : 'Lucky 反代') : ((en ? 'Proxy ' : '反代 ') + model.trusted_proxies.length);
		var hasProxy = model.trusted_proxies.length > 0 || model.lucky;
		var hasWg = model.wg.available && (model.wg.running || model.wg.listening || model.wg.peer_count > 0);
		var wgLive = model.wg.running && model.wg.listening;

		if (showEgress) {
			model.egress_regions.forEach(function(r) {
				setPin('egress:' + r.cc, r.cc, getCCInfo(r.cc).label, en ? ('Proxy Egress · ' + r.node_count + ' nodes') : ('代理出口 · ' + r.node_count + ' 节点'), [
					[en ? 'Active Flows' : '活跃连接', en ? String(r.active_flows) : (r.active_flows + ' 条')],
					[en ? 'Min Latency' : '最低延迟', r.min_latency_ms != null ? (r.min_latency_ms + ' ms') : (en ? 'Unknown' : '未知')],
					[en ? 'Total Traffic' : '累计流量', fmtBytes(r.total_bytes)]
				], r.cc + (r.min_latency_ms != null ? (' · ' + r.min_latency_ms + 'ms') : (' · ' + r.node_count)));
			});
			model.direct_egress.regions.forEach(function(dr) {
				setPin('direct:' + dr.cc, dr.cc, getCCInfo(dr.cc).label, en ? 'Direct Egress' : '直连分流出口', [
					[en ? 'Active Direct' : '活跃直连', en ? String(dr.active_flows) : (dr.active_flows + ' 条')],
					[en ? 'Domestic RTT' : '国内延迟', model.direct_egress.cn_ms != null ? (model.direct_egress.cn_ms + ' ms') : '--'],
					[en ? 'Sample Hosts' : '样本目标', dr.sample_hosts.length ? dr.sample_hosts.slice(0, 2).join(', ') : (en ? 'None' : '无')]
				], dr.cc + (en ? ' Direct ' : ' 直连 ') + dr.active_flows);
			});
		}
		if (showIngress) {
			if (hasProxy) {
				setPin('ingress:proxy', '', model.lucky ? (en ? 'Lucky Reverse Proxy' : 'Lucky 反向代理') : (en ? 'Trusted Reverse Proxy' : '受信任反向代理'),
					model.realip_ok ? (en ? 'Real-IP Passthrough OK' : 'Real-IP 透传正常') : (en ? 'Real-IP Unpatched' : 'Real-IP 未补丁'), [
						[en ? 'Trusted Nodes' : '受信任节点', en ? String(model.trusted_proxies.length) : (model.trusted_proxies.length + ' 个')],
						[en ? 'Address' : '代表地址', tp0.ip ? (this.maskWanIp ? maskIp(tp0.ip) : tp0.ip) : (model.lucky ? '127.0.0.1:1443' : '--')],
						[en ? 'ISP' : '所属运营商', tp0.isp || (model.lucky ? (en ? 'Local Reverse Proxy' : '本机逆向代理') : '--')]
					], model.lucky ? (en ? 'Proxy · Lucky' : '反代 · Lucky') : ((en ? 'Proxy · ' : '反代 · ') + model.trusted_proxies.length));
			}
			if (hasWg) {
				setPin('ingress:wg', '', en ? 'WireGuard Home Tunnel' : 'WireGuard Home 隧道',
					wgLive ? (en ? 'Listening · Ready' : '监听中 · 远端接入就绪') : (model.wg.running ? (en ? 'Running' : '运行中') : (en ? 'Stopped' : '已停用')), [
						[en ? 'Peers' : '对端设备', model.wg.online_peers > 0 ? (model.wg.online_peers + '/' + model.wg.peer_count + (en ? ' online' : ' 在线')) : (en ? String(model.wg.peer_count) : (model.wg.peer_count + ' 台'))],
						[en ? 'Listen Port' : '监听端口', model.wg.listen_port ? String(model.wg.listen_port) : '--'],
						[en ? 'Endpoint' : '出口域名', model.wg.endpoint_host || '--']
					], model.wg.online_peers > 0 ? ('WG · ' + model.wg.online_peers + '/' + model.wg.peer_count) : ('WG · ' + model.wg.peer_count + (en ? ' peers' : ' 节点')));
			}
			atkList.forEach(function(ac) {
				if (!ac || !ac.cc) return;
				var cc = String(ac.cc).toUpperCase(), cnt = Number(ac.count) || 0;
				setPin('attack:' + cc, cc, getCCInfo(cc).label, en ? '24h Blocked Origins' : '24h 入侵拦截源', [
					[en ? 'Failed / Blocked' : '失败/拦截次数', en ? String(cnt) : (cnt + ' 次')],
					[en ? '24h Auto-Ban' : '24h 自动封禁', model.auto_24h + ' IP'],
					[en ? 'Status' : '防御状态', en ? 'Dropped at WAN' : '已在网关外沿拦截']
				], cc + ' · ' + cnt);
			});
		}
		setPin('hub:hub', '', (en ? 'Gateway · ' : '家庭路由 · ') + hubGeo.place,
			(hub.wan_up ? (en ? 'WAN Online' : 'WAN 在线') : (en ? 'WAN Offline' : 'WAN 离线')) + (hub.isp ? (' · ' + hub.isp) : ''), [
				['WAN IPv4', wanShow],
				['CN / Proxy', (hub.cn_ms != null ? hub.cn_ms + 'ms' : '--') + ' / ' + (hub.proxy_ms != null ? hub.proxy_ms + 'ms' : '--')],
				[en ? 'Loss / DNS' : '丢包 / DNS', (hub.loss_pct || 0) + '% / ' + (hub.dns_ms != null ? hub.dns_ms + 'ms' : '--')]
			], null);

		var hubSubTxt = (hub.isp || hubGeo.place) + ' · CN ' + (hub.cn_ms != null ? hub.cn_ms + 'ms' : '--') + ' · ' + wgStatusTxt + ' · ' + luckyTxt;
		var egressValTxt = en ? (model.egress_regions.length + ' regions / ' + model.egress_nodes.length + ' nodes') : (model.egress_regions.length + ' 地区 / ' + model.egress_nodes.length + ' 节点');
		var egressSubTxt = en ? (model.active_proxy_flows + ' active · ' + fmtBytes(model.total_proxy_bytes)) : (model.active_proxy_flows + ' 活跃流 · ' + fmtBytes(model.total_proxy_bytes));
		var directValTxt = en ? (model.active_direct_flows + ' active') : (model.active_direct_flows + ' 活跃直连');
		var directSubTxt = en ? (model.direct_egress.regions.length + ' regions · CN ' + (model.direct_egress.cn_ms != null ? model.direct_egress.cn_ms + 'ms' : '--')) : (model.direct_egress.regions.length + ' 目的地区 · CN ' + (model.direct_egress.cn_ms != null ? model.direct_egress.cn_ms + 'ms' : '--'));
		var atkValTxt = en ? ('24h Ban ' + model.auto_24h + ' / Fail ' + model.fail_24h) : ('24h 拦截 ' + model.auto_24h + ' / 失败 ' + model.fail_24h);
		var atkSubTxt = model.attack_countries.length ? ((en ? 'Top: ' : 'Top 源: ') + model.attack_countries.slice(0, 3).map(function(a) { return a.cc; }).join(', ')) : (en ? 'No attack spikes in 24h' : '过去 24h 无高频入侵');

		var structSig = [
			this.mode, lang, vpKey, selKey, this.customZoom ? 1 : 0, this.boxZoomMode ? 1 : 0,
			hubPx[0], hubPx[1], hubGeo.cc, hub.city || hub.province || '', hub.wan_ip ? 1 : 0,
			showEgress ? model.egress_regions.map(function(r) { return r.cc + ':' + (r.active_flows > 0 ? 1 : 0); }).join(',') : '',
			showEgress ? model.direct_egress.regions.map(function(dr) { return dr.cc + ':' + (dr.active_flows > 0 ? 1 : 0); }).join(',') : '',
			hasProxy ? ('1:' + tpCC + ':' + (model.lucky ? 1 : 0)) : '0',
			model.wg.available ? ('1:' + (hasWg ? 1 : 0) + ':' + (wgLive ? 1 : 0)) : '0',
			showIngress ? atkList.map(function(ac) { return ac && ac.cc ? String(ac.cc).toUpperCase() : ''; }).join(',') : ''
		].join('|');

		// Zero-Animation-Restart Map Patching: preserve <svg>, arc animations, hover tooltip, and scroll
		if (mountedStage && structSig === this._lastStructSig) {
			this._pinMeta = pinMeta;
			setTxt(body.querySelector('#zora-pm-wan-mask-btn'), this.maskWanIp ? (en ? 'Show' : '显示') : (en ? 'Mask' : '脱敏'));
			[['.is-hub .zora-pm-pill-val', wanShow], ['.is-hub .zora-pm-pill-sub', hubSubTxt],
			 ['.is-egress .zora-pm-pill-val', egressValTxt], ['.is-egress .zora-pm-pill-sub', egressSubTxt],
			 ['.is-direct .zora-pm-pill-val', directValTxt], ['.is-direct .zora-pm-pill-sub', directSubTxt],
			 ['.is-attack .zora-pm-pill-val', atkValTxt], ['.is-attack .zora-pm-pill-sub', atkSubTxt]
			].forEach(function(p) { setTxt(body.querySelector('.zora-pm-pill' + p[0]), p[1]); });

			mountedStage.querySelectorAll('[data-pm-label-id]').forEach(function(lblEl) {
				var lid = lblEl.getAttribute('data-pm-label-id');
				if (lid && labelTextMap[lid] != null) setTxt(lblEl, labelTextMap[lid]);
			});
			this._lastRenderSig = renderSig; return;
		}

		var prevBodyScrollTop = body.scrollTop || 0;
		var s = viewportScale(this.vp), isZoomed = this.vp.w < 760, viewBox = formatViewBox(this.vp), ccSlots = {};
		function registerCCSlot(cc, layer) { if (cc) { if (!ccSlots[cc]) ccSlots[cc] = []; if (ccSlots[cc].indexOf(layer) === -1) ccSlots[cc].push(layer); } }
		if (showEgress) {
			model.egress_regions.forEach(function(r) { registerCCSlot(r.cc, 'egress'); });
			model.direct_egress.regions.forEach(function(dr) { if (dr.cc !== hubGeo.cc) registerCCSlot(dr.cc, 'direct'); });
		}
		if (showIngress) {
			atkList.forEach(function(ac) { if (ac && ac.cc) registerCCSlot(String(ac.cc).toUpperCase(), 'attack'); });
			if (model.trusted_proxies.length > 0 && tpCC && tpCC !== hubGeo.cc && CC_COORDS[tpCC]) registerCCSlot(tpCC, 'proxy');
		}
		function applySpiderfy(pt, cc, layer) {
			var slots = ccSlots[cc]; if (!slots || slots.length < 2) return pt;
			var slotIdx = slots.indexOf(layer); if (slotIdx < 0) return pt;
			var dx, dy;
			if (slots.length === 2) { var sign = slotIdx === 0 ? -1 : 1; dx = sign * 3.2 * s; dy = sign * 1.6 * s; }
			else { var ang = (-90 + slotIdx * (360 / slots.length)) * Math.PI / 180, rad = (slots.length === 3 ? 3.8 : 4.2) * s; dx = Math.cos(ang) * rad; dy = Math.sin(ang) * rad; }
			return [Math.round((pt[0] + dx) * 10) / 10, Math.round((pt[1] + dy) * 10) / 10];
		}

		var arcsSvg = [], flowArcsSvg = [], arcHitsSvg = [], nodesSvg = [], labelCandidates = [], arcHitSw = (11 * s).toFixed(2), sel = this.selected;
		function isSelected(kind, key) { return !!(sel && sel.kind === kind && sel.key === key); }
		function emitArcPin(o) {
			var da = 'data-pm-kind="' + o.kind + '"' + (o.cc ? ' data-pm-cc="' + esc(o.cc) + '"' : '') + ' data-pm-key="' + esc(o.key) + '" data-pm-id="' + esc(o.id) + '"';
			arcsSvg.push('<path class="zora-pm-arc ' + o.cls + (o.active ? ' is-active' : '') + '" data-pm-arc-id="' + esc(o.id) + '" d="' + o.d + '" stroke-width="' + o.sw.toFixed(2) + '"' + (o.dash ? ' stroke-dasharray="' + o.dash + '"' : '') + (o.op ? ' style="opacity:' + o.op + ';"' : '') + ' />');
			if (o.flowSw && o.flowDash) flowArcsSvg.push('<path class="zora-pm-arc-flow ' + o.cls + '" d="' + o.d + '" stroke-width="' + o.flowSw.toFixed(2) + '" stroke-dasharray="' + o.flowDash + '" />');
			arcHitsSvg.push('<path class="zora-pm-arc-hit" d="' + o.d + '" ' + da + ' stroke="transparent" stroke-width="' + arcHitSw + '" fill="none" />');
			nodesSvg.push('<g class="zora-pm-node ' + o.cls + (o.active ? ' is-active' : '') + (o.sel ? ' is-selected' : '') + '" ' + da + ' tabindex="0" role="button" aria-label="' + esc(o.aria) + '"><circle class="zora-pm-hit" cx="' + o.pt[0] + '" cy="' + o.pt[1] + '" r="' + Math.max(10 * s, o.rad + 5 * s).toFixed(1) + '" fill="transparent" />' +
				(o.haloR ? '<circle class="zora-pm-halo ' + o.cls + '" cx="' + o.pt[0] + '" cy="' + o.pt[1] + '" r="' + o.haloR.toFixed(1) + '" />' : '') +
				'<circle class="zora-pm-dot" cx="' + o.pt[0] + '" cy="' + o.pt[1] + '" r="' + o.rad.toFixed(1) + '" /></g>');
			if (o.label) labelCandidates.push(o.label);
		}

		if (showEgress) {
			model.egress_regions.forEach(function(r, idx) {
				var info = getCCInfo(r.cc), pt = projectLonLat(info.lon, info.lat);
				if (Math.abs(pt[0] - hubPx[0]) < 4 && Math.abs(pt[1] - hubPx[1]) < 4) pt = [Math.round((pt[0] + 14 * s) * 10) / 10, Math.round((pt[1] + 8 * s) * 10) / 10];
				pt = applySpiderfy(pt, r.cc, 'egress');
				var isAct = r.active_flows > 0, isSel = isSelected('egress', r.cc), pinId = 'egress:' + r.cc, off = LABEL_OFFSETS[r.cc] || [8, -5, 'start'];
				var sw = Math.min(3.6, Math.max(1.4, 1.4 + Math.log10(1 + (r.total_bytes || 0) / 1048576) * 0.65 + (isAct ? 0.4 : 0))) * s;
				var rad = ((isAct ? 5.2 : 3.9) + (r.total_bytes > 1073741824 ? 0.9 : 0) + (isSel ? 1.0 : 0)) * s;
				var latBonus = r.min_latency_ms != null ? Math.max(0, 300 - Math.min(300, r.min_latency_ms)) : 0;
				emitArcPin({
					kind: 'egress', cls: 'is-egress', cc: r.cc, key: r.cc, id: pinId, d: buildArcGeometry(hubPx, pt).d, pt: pt,
					sw: sw, active: isAct, sel: isSel, rad: rad, haloR: isAct ? (rad + 4.2 * s) : 0,
					flowSw: isAct ? Math.max(1.2 * s, sw * 0.72) : 0, flowDash: (5 * s).toFixed(1) + ' ' + (11 * s).toFixed(1),
					aria: info.label + (en ? ' Proxy Egress' : ' 代理出口'),
					label: (isAct || idx < 10 || isZoomed || isSel) ? { id: pinId, x: pt[0] + off[0] * s, y: pt[1] + off[1] * s, anchor: off[2], fontSize: 8.5 * s, text: labelTextMap[pinId], cls: 'is-egress', force: isSel, priority: (isSel ? 900000 : (isAct ? 200000 : 10000)) + r.active_flows * 1500 + Math.log10(1 + (r.total_bytes || 0)) * 80 + r.node_count * 40 + latBonus * 0.5 } : null
				});
			});
			model.direct_egress.regions.forEach(function(dr) {
				var info = getCCInfo(dr.cc);
				var pt = (dr.cc === hubGeo.cc) ? projectLonLat(hubGeo.lon > 108 ? hubGeo.lon - 15 : hubGeo.lon + 14, hubGeo.lat > 32 ? hubGeo.lat - 3 : hubGeo.lat + 4) : applySpiderfy(projectLonLat(info.lon, info.lat), dr.cc, 'direct');
				var isAct = dr.active_flows > 0, isSel = isSelected('direct', dr.cc), pinId = 'direct:' + dr.cc, offD = DIRECT_LABEL_OFFSETS[dr.cc] || [-7, 11, 'end'];
				var sw = Math.min(2.8, Math.max(1.3, 1.3 + Math.log10(1 + dr.active_flows) * 1.1)) * s;
				emitArcPin({
					kind: 'direct', cls: 'is-direct', cc: dr.cc, key: dr.cc, id: pinId, d: buildArcGeometry(hubPx, pt, -1).d, pt: pt,
					sw: sw, active: isAct, sel: isSel, rad: (isAct ? 4.1 : 3.2) * s + (isSel ? 0.9 * s : 0),
					flowSw: isAct ? Math.max(1.1 * s, sw * 0.72) : 0, flowDash: (4 * s).toFixed(1) + ' ' + (10 * s).toFixed(1),
					aria: info.label + (en ? ' Direct Egress' : ' 直连出口'),
					label: (dr.cc === hubGeo.cc || isAct || isZoomed || isSel) ? { id: pinId, x: pt[0] + offD[0] * s, y: pt[1] + offD[1] * s, anchor: offD[2], fontSize: 8.2 * s, text: labelTextMap[pinId], cls: 'is-direct', force: isSel, priority: (isSel ? 890000 : (dr.cc === hubGeo.cc ? 150000 : 80000)) + dr.active_flows * 400 } : null
				});
			});
		}

		if (showIngress) {
			if (hasProxy) {
				var tpPt = (tpCC && tpCC !== hubGeo.cc && CC_COORDS[tpCC]) ? applySpiderfy(projectLonLat(CC_COORDS[tpCC][0], CC_COORDS[tpCC][1]), tpCC, 'proxy') : [Math.round((hubPx[0] - 46 * s) * 10) / 10, Math.round((hubPx[1] + 22 * s) * 10) / 10];
				var tpSel = isSelected('ingress', 'proxy');
				emitArcPin({
					kind: 'ingress', cls: 'is-ingress', key: 'proxy', id: 'ingress:proxy', d: buildArcGeometry(tpPt, hubPx, -1).d, pt: tpPt,
					sw: 1.8 * s, active: true, sel: tpSel, rad: 4.2 * s, haloR: 7.5 * s, flowSw: 1.3 * s, flowDash: (4.5 * s).toFixed(1) + ' ' + (9.5 * s).toFixed(1),
					aria: en ? 'Reverse Proxy Ingress' : '反向代理入口',
					label: { id: 'ingress:proxy', x: tpPt[0] - 6 * s, y: tpPt[1] + 12 * s, anchor: 'end', fontSize: 8.2 * s, text: labelTextMap['ingress:proxy'], cls: 'is-ingress', priority: tpSel ? 910000 : 500000, force: tpSel }
				});
			}
			if (hasWg) {
				var wgPt = [Math.round((hubPx[0] - 42 * s) * 10) / 10, Math.round((hubPx[1] - 25 * s) * 10) / 10], wgSel = isSelected('ingress', 'wg');
				emitArcPin({
					kind: 'ingress', cls: 'is-wg', key: 'wg', id: 'ingress:wg', d: buildArcGeometry(wgPt, hubPx, 1).d, pt: wgPt,
					sw: 1.7 * s, active: wgLive, sel: wgSel, rad: 4.0 * s, flowSw: wgLive ? 1.25 * s : 0, flowDash: (4 * s).toFixed(1) + ' ' + (9 * s).toFixed(1),
					aria: en ? 'WireGuard Tunnel Ingress' : 'WireGuard 隧道入口',
					label: { id: 'ingress:wg', x: wgPt[0] - 6 * s, y: wgPt[1] - 7 * s, anchor: 'end', fontSize: 8.2 * s, text: labelTextMap['ingress:wg'], cls: 'is-wg', priority: wgSel ? 910000 : 490000, force: wgSel }
				});
			}
			atkList.forEach(function(ac) {
				if (!ac || !ac.cc) return;
				var cc = String(ac.cc).toUpperCase(), info = getCCInfo(cc), pt = projectLonLat(info.lon, info.lat);
				if (Math.abs(pt[0] - hubPx[0]) < 8 && Math.abs(pt[1] - hubPx[1]) < 8) pt = [Math.round((pt[0] + 22 * s) * 10) / 10, Math.round((pt[1] + 18 * s) * 10) / 10];
				pt = applySpiderfy(pt, cc, 'attack');
				var fullArc = buildArcGeometry(pt, hubPx), stopT = Math.max(0.55, Math.min(0.92, 1 - (14 * s) / Math.max(18 * s, fullArc.dist)));
				var endPt = pointOnQuadArc(pt, [fullArc.cx, fullArc.cy], hubPx, stopT), isSel = isSelected('attack', cc), op = (this.mode === 'ingress') ? '0.88' : '0.52', atkId = 'attack:' + cc;
				var cnt = Number(ac.count) || 0, offA = LABEL_OFFSETS[cc] || [7, -4, 'start'];
				emitArcPin({
					kind: 'attack', cls: 'is-attack', cc: cc, key: cc, id: atkId, d: buildArcGeometry(pt, endPt).d, pt: pt,
					sw: 1.35 * s, dash: (3.5 * s).toFixed(1) + ' ' + (4.5 * s).toFixed(1), op: op, active: false, sel: isSel, rad: (3.2 + Math.min(1.6, Math.log10(1 + cnt) * 0.8)) * s,
					aria: info.label + (en ? ' Attack Origin' : ' 攻击源'),
					label: (this.mode === 'ingress' || isZoomed || isSel) ? { id: atkId, x: pt[0] + offA[0] * s, y: pt[1] + offA[1] * s, anchor: offA[2], fontSize: 8.0 * s, text: labelTextMap[atkId], cls: 'is-attack', priority: (isSel ? 880000 : 50000) + cnt * 10, force: isSel } : null
				});
				var tdx = hubPx[0] - endPt[0], tdy = hubPx[1] - endPt[1], td = Math.sqrt(tdx * tdx + tdy * tdy) || 1, px = (-tdy / td) * 3.8 * s, py = (tdx / td) * 3.8 * s;
				arcsSvg.push('<line class="zora-pm-shield-tick" x1="' + (endPt[0] - px).toFixed(1) + '" y1="' + (endPt[1] - py).toFixed(1) + '" x2="' + (endPt[0] + px).toFixed(1) + '" y2="' + (endPt[1] + py).toFixed(1) + '" stroke-width="' + (1.7 * s).toFixed(2) + '" style="opacity:' + op + ';" />');
			}, this);
		}

		var hubSel = !!(sel && (sel.kind === 'hub' || sel.kind === 'ingress'));
		var hubSvg = '<g class="zora-pm-hub' + (hubSel ? ' is-selected' : '') + '" data-pm-kind="hub" data-pm-key="hub" data-pm-id="hub:hub" tabindex="0" role="button" aria-label="' + (en ? 'Gateway' : '家庭路由网关') + '">' +
			'<circle class="zora-pm-hit" cx="' + hubPx[0] + '" cy="' + hubPx[1] + '" r="' + (12 * s).toFixed(1) + '" fill="transparent" />' +
			'<circle class="zora-pm-hub-ring" cx="' + hubPx[0] + '" cy="' + hubPx[1] + '" r="' + (7.5 * s).toFixed(1) + '" stroke-width="' + (1.5 * s).toFixed(2) + '" />' +
			'<circle class="zora-pm-hub-core" cx="' + hubPx[0] + '" cy="' + hubPx[1] + '" r="' + (4.2 * s).toFixed(1) + '" /></g>';
		labelCandidates.push({ x: hubPx[0] + 9 * s, y: hubPx[1] + 3 * s, anchor: 'start', fontSize: 8.8 * s, text: hub.city || hub.province || (en ? 'Gateway' : '家庭路由'), cls: 'is-hub', priority: 1000000, force: true });

		var svgHtml = '<svg class="zora-pm-svg" viewBox="' + viewBox + '" style="--pm-s:' + s.toFixed(3) + ';" preserveAspectRatio="xMidYMid meet" role="img" aria-label="' + (en ? 'Zora Network Topology Map' : 'Zora 代理出入口拓扑地图') + '">' +
			'<defs><pattern id="zora-pm-dots" width="5" height="5" patternUnits="userSpaceOnUse"><circle cx="2.5" cy="2.5" r="0.85" class="zora-pm-dot-pat" /></pattern></defs>' +
			'<path class="zora-pm-graticule" d="' + GRATICULE_PATH_D + '" stroke-width="' + (0.65 * s).toFixed(2) + '" />' +
			'<path class="zora-pm-land" d="' + LAND_PATH_D + '" stroke-width="' + (0.75 * s).toFixed(2) + '" />' +
			'<path class="zora-pm-land-dots" d="' + LAND_PATH_D + '" fill="url(#zora-pm-dots)" />' +
			'<g class="zora-pm-arcs-layer">' + arcsSvg.join('') + '</g><g class="zora-pm-flows-layer">' + flowArcsSvg.join('') + '</g>' +
			'<g class="zora-pm-arc-hits-layer">' + arcHitsSvg.join('') + '</g><g class="zora-pm-nodes-layer">' + nodesSvg.join('') + hubSvg + '</g>' +
			'<g class="zora-pm-labels-layer">' + cullLabelCandidates(labelCandidates, s).join('') + '</g></svg>';

		var ctrlBtn = function(act, key, icon, cls, extra) {
			var lbl = esc(zi18n.t(key));
			return '<button type="button" class="zora-pm-ctrl-btn' + (cls || '') + '" data-pm-ctrl="' + act + '" title="' + lbl + '" aria-label="' + lbl + '"' + (extra || '') + '>' + icon + '</button>';
		};
		var controlsHtml = '<div class="zora-pm-controls" id="zora-pm-controls" role="toolbar" aria-label="' + esc(en ? 'Map zoom controls' : '地图缩放控制') + '">' +
			'<span class="zora-pm-zoom-badge mono tabular" id="zora-pm-zoom-badge"' + (this.customZoom ? '' : ' hidden') + '>' + esc((MAP_W / this.vp.w).toFixed(1) + '×') + '</span>' +
			ctrlBtn('in', 'pm.zoom_in', SVG_ZOOM_IN, '', this.vp.w <= MIN_VP_W + 0.5 ? ' disabled' : '') +
			ctrlBtn('out', 'pm.zoom_out', SVG_ZOOM_OUT, '', this.vp.w >= MAX_VP_W - 0.5 ? ' disabled' : '') +
			ctrlBtn('box', 'pm.box_zoom', SVG_BOX_ZOOM, this.boxZoomMode ? ' is-active' : '', ' aria-pressed="' + (this.boxZoomMode ? 'true' : 'false') + '"') +
			ctrlBtn('reset', 'pm.reset_view', SVG_RESET_VIEW, '', this.customZoom ? '' : ' hidden') + '</div>';

		var hubActs = '<span class="zora-pm-pill-acts"><button type="button" class="btn-ghost is-xs is-bare" id="zora-pm-wan-mask-btn" title="' + (en ? 'Toggle WAN IP mask' : '切换 WAN IP 脱敏') + '">' + (this.maskWanIp ? (en ? 'Show' : '显示') : (en ? 'Mask' : '脱敏')) + '</button>' +
			(hub.wan_ip ? '<span style="opacity:0.35;font-size:var(--fs-xs);">·</span><button type="button" class="btn-ghost is-xs is-bare is-accent-txt" id="zora-pm-wan-copy-btn" title="' + (en ? 'Copy WAN IP' : '复制 WAN IP') + '">' + (en ? 'Copy' : '复制') + '</button>' : '') + '</span>';
		var pillHtml = function(tag, cls, attrs, lbl, topExtra, valCls, val, subCls, sub) {
			return '<' + tag + ' class="zora-pm-pill ' + cls + '"' + attrs + '><div class="zora-pm-pill-top"><span class="zora-pm-pill-label">' + lbl + '</span>' + topExtra + '</div><div class="zora-pm-pill-val ' + valCls + '">' + esc(val) + '</div><div class="zora-pm-pill-sub' + subCls + '">' + esc(sub) + '</div></' + tag + '>';
		};
		/* space #6: zero-shift summary pills open the right-side drawer (same as Blocked) */
		var stripHtml = '<div class="zora-pm-strip">' +
			pillHtml('div', 'is-hub', '', en ? 'Gateway' : '网关', hubActs, 'mono', wanShow, '', hubSubTxt) +
			pillHtml('button', 'is-egress', ' type="button" data-pm-open-kind="egress" data-pm-open-key=""', en ? 'Proxy Egress' : '代理出口', '', 'tabular', egressValTxt, ' tabular', egressSubTxt) +
			pillHtml('button', 'is-direct', ' type="button" data-pm-open-kind="direct" data-pm-open-key=""', en ? 'Direct' : '直连', '', 'tabular', directValTxt, ' tabular', directSubTxt) +
			pillHtml('button', 'is-attack', ' type="button" data-pm-open-kind="ingress" data-pm-open-key="attack"', en ? 'Blocked' : '拦截', '', 'tabular', atkValTxt, '', atkSubTxt) + '</div>';

		patchHtmlAnchored(body, '<div class="zora-pm-wrap"><div class="zora-pm-stage' + (this.boxZoomMode ? ' is-boxzoom' : (this.vp.w < 799 ? ' is-pannable' : '')) + '" id="zora-pm-stage">' +
			svgHtml + '<div class="zora-pm-box" id="zora-pm-box" hidden></div>' + controlsHtml + '<div class="zora-pm-tooltip" id="zora-pm-tooltip" hidden></div></div>' +
			stripHtml + '</div>');

		if (prevBodyScrollTop > 0) body.scrollTop = prevBodyScrollTop;
		this._pinMeta = pinMeta; this._lastStructSig = structSig; this._lastRenderSig = renderSig;
		this.bindStageEvents(body);
	},

	bindStageEvents: function(body) {
		var self = this, stage = body.querySelector('#zora-pm-stage') || byId(this.ov, 'zora-pm-stage');
		var svg = stage ? stage.querySelector('.zora-pm-svg') : null, boxEl = stage ? stage.querySelector('#zora-pm-box') : null;
		var tooltip = body.querySelector('#zora-pm-tooltip') || byId(this.ov, 'zora-pm-tooltip');

		var maskBtn = body.querySelector('#zora-pm-wan-mask-btn') || byId(this.ov, 'zora-pm-wan-mask-btn');
		if (maskBtn) maskBtn.addEventListener('click', function(ev) { ev.stopPropagation(); self.maskWanIp = !self.maskWanIp; self.render(); });
		var copyBtn = body.querySelector('#zora-pm-wan-copy-btn') || byId(this.ov, 'zora-pm-wan-copy-btn');
		if (copyBtn) copyBtn.addEventListener('click', function(ev) { ev.stopPropagation(); var ip = self._model && self._model.hub && self._model.hub.wan_ip; if (ip) copyText(ip, 'WAN IP'); });

		function showTip(el, clientX, clientY) {
			if (!stage || !tooltip || self._gestureActive) return;
			var pid = el.getAttribute('data-pm-id'), meta = (pid && self._pinMeta) ? self._pinMeta[pid] : null;
			if (!meta) return;
			tooltip.innerHTML = '<div class="zora-pm-tt-head" style="display:flex;align-items:center;gap:6px;">' + (meta.cc ? '<span class="zora-pm-cc-badge">' + esc(meta.cc) + '</span>' : '') + '<span>' + esc(meta.title) + '</span></div>' +
				'<div class="zora-pm-tt-sub">' + esc(meta.subtitle) + '</div><div class="zora-pm-tt-rows">' +
				meta.rows.map(function(row) { return '<div class="zora-pm-tt-row"><span>' + esc(row[0]) + '</span><strong class="mono tabular">' + esc(row[1]) + '</strong></div>'; }).join('') + '</div>';
			tooltip.hidden = false;
			var sr = stage.getBoundingClientRect(), tr = tooltip.getBoundingClientRect(), er = el.getBoundingClientRect();
			var px = (clientX != null ? clientX : (er.left + er.width / 2)) - sr.left, py = (clientY != null ? clientY : (er.top + er.height / 2)) - sr.top;
			tooltip.style.left = Math.round((px + 12 + tr.width > sr.width - 8) ? Math.max(8, px - tr.width - 12) : (px + 12)) + 'px';
			tooltip.style.top = Math.round((py - tr.height - 10 < 8) ? Math.min(sr.height - tr.height - 8, py + 14) : (py - tr.height - 10)) + 'px';
		}
		function hideTip() { if (tooltip) tooltip.hidden = true; }
		function setArcHover(pid, on) {
			if (!svg || !pid) return;
			var arcs = svg.querySelectorAll('.zora-pm-arc');
			for (var i = 0; i < arcs.length; i++) {
				if (arcs[i].getAttribute('data-pm-arc-id') !== pid) continue;
				var arcEl = arcs[i]; arcEl.classList.toggle('is-arc-hover', !!on);
				var baseSw = arcEl.getAttribute('data-base-sw') || arcEl.getAttribute('stroke-width') || '1.6';
				if (!arcEl.getAttribute('data-base-sw')) arcEl.setAttribute('data-base-sw', baseSw);
				var n = Number(baseSw);
				if (isFinite(n) && n > 0) arcEl.setAttribute('stroke-width', (on ? n * 1.38 : n).toFixed(2));
			}
		}

		body.querySelectorAll('[data-pm-kind]').forEach(function(el) {
			var kind = el.getAttribute('data-pm-kind'), key = el.getAttribute('data-pm-key') || el.getAttribute('data-pm-cc') || '', pid = el.getAttribute('data-pm-id') || '';
			var off = function() { setArcHover(pid, false); hideTip(); };
			el.addEventListener('mouseenter', function(ev) { if (!self._gestureActive) { setArcHover(pid, true); showTip(el, ev.clientX, ev.clientY); } });
			el.addEventListener('mousemove', function(ev) { if (!self._gestureActive) showTip(el, ev.clientX, ev.clientY); });
			el.addEventListener('mouseleave', off);
			el.addEventListener('click', function() { if (!self._didDrag && !self.boxZoomMode) { off(); self.openRegionDrawer(kind, key); } });
			// Guard focus/blur/keydown behind tabindex so Blink never treats .zora-pm-arc-hit <path> as focusable
			if (el.hasAttribute('tabindex')) {
				el.addEventListener('focus', function() { setArcHover(pid, true); showTip(el, null, null); });
				el.addEventListener('blur', off);
				el.addEventListener('keydown', function(ev) { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); off(); self.openRegionDrawer(kind, key); } });
			}
		});
		body.querySelectorAll('[data-pm-open-kind]').forEach(function(btn) {
			btn.addEventListener('click', function() { self.openRegionDrawer(btn.getAttribute('data-pm-open-kind'), btn.getAttribute('data-pm-open-key') || ''); });
		});

		if (!stage) return;
		var ctrlWrap = stage.querySelector('#zora-pm-controls');
		if (ctrlWrap) {
			ctrlWrap.addEventListener('pointerdown', function(ev) { ev.stopPropagation(); });
			ctrlWrap.addEventListener('dblclick', function(ev) { ev.stopPropagation(); });
			ctrlWrap.querySelectorAll('[data-pm-ctrl]').forEach(function(btn) {
				btn.addEventListener('click', function(ev) {
					ev.stopPropagation();
					var act = btn.getAttribute('data-pm-ctrl');
					if (act === 'in') self.zoomByFactor(1.55);
					else if (act === 'out') self.zoomByFactor(1 / 1.55);
					else if (act === 'box') { self.boxZoomMode = !self.boxZoomMode; self.applyLiveViewport(stage, svg); }
					else if (act === 'reset') { self.customZoom = false; self.boxZoomMode = false; self.animateViewportTo(self.getPresetViewport(self.zoom), { customZoom: false, preserveAspect: false }); }
				});
			});
		}

		stage.addEventListener('wheel', function(ev) {
			if ((!ev.ctrlKey && !ev.metaKey) || !svg) return;
			ev.preventDefault(); self.stopCameraAnim(); hideTip();
			var anchor = screenToSvg(svg, ev.clientX, ev.clientY); if (!anchor) return;
			var dy = Math.max(-120, Math.min(120, (Number(ev.deltaY) || 0) * (ev.deltaMode === 1 ? 16 : 1)));
			var newW = Math.max(MIN_VP_W, Math.min(MAX_VP_W, self.vp.w * Math.exp(dy * 0.008))), newH = newW / MAP_ASPECT;
			var nextVp = clampViewport({ x: anchor.x - ((anchor.x - self.vp.x) / self.vp.w) * newW, y: anchor.y - ((anchor.y - self.vp.y) / self.vp.h) * newH, w: newW, h: newH });
			self.vp = nextVp; self.customZoom = !self.isAtActivePreset(nextVp);
			if (!self._panRaf) self._panRaf = requestAnimationFrame(function() { self._panRaf = 0; self.applyLiveViewport(stage, svg); });
			self.scheduleZoomRender(120);
		}, { passive: false });

		stage.addEventListener('dblclick', function(ev) {
			if (!svg || (ev.target && ev.target.closest && (ev.target.closest('.zora-pm-controls') || ev.target.closest('[data-pm-kind]')))) return;
			var anchor = screenToSvg(svg, ev.clientX, ev.clientY);
			if (anchor) { hideTip(); self.zoomByFactor(1.8, anchor, true); }
		});

		stage.addEventListener('pointerdown', function(ev) {
			if (ev.button !== 0 || !svg || (ev.target && ev.target.closest && ev.target.closest('.zora-pm-controls'))) return;
			var isBox = !!(self.boxZoomMode || ev.shiftKey), isPan = !isBox && self.vp.w < 799;
			if (!isBox && !isPan) return;
			if (isBox) ev.preventDefault();
			var startX = ev.clientX, startY = ev.clientY, startVp = Object.assign({}, self.vp), startCtm = svg.getScreenCTM && svg.getScreenCTM();
			var scaleX = (startCtm && startCtm.a) ? startCtm.a : 1, scaleY = (startCtm && startCtm.d) ? startCtm.d : 1;
			var stageRect = stage.getBoundingClientRect(), moved = false, curX = startX, curY = startY;
			function onMove(me) {
				curX = me.clientX; curY = me.clientY;
				if (!moved) {
					if (Math.hypot(curX - startX, curY - startY) < 5) return;
					moved = true; self._didDrag = true; self._gestureActive = true; self.stopCameraAnim(); hideTip();
					if (isPan) stage.classList.add('is-panning');
				}
				if (isBox && boxEl) {
					var x0 = Math.max(0, Math.min(stageRect.width, Math.min(startX, curX) - stageRect.left)), y0 = Math.max(0, Math.min(stageRect.height, Math.min(startY, curY) - stageRect.top));
					var x1 = Math.max(0, Math.min(stageRect.width, Math.max(startX, curX) - stageRect.left)), y1 = Math.max(0, Math.min(stageRect.height, Math.max(startY, curY) - stageRect.top));
					boxEl.hidden = false; boxEl.style.left = x0.toFixed(1) + 'px'; boxEl.style.top = y0.toFixed(1) + 'px';
					boxEl.style.width = Math.max(0, x1 - x0).toFixed(1) + 'px'; boxEl.style.height = Math.max(0, y1 - y0).toFixed(1) + 'px';
				} else if (isPan) {
					var nextVp = clampViewport({ x: startVp.x - (curX - startX) / scaleX, y: startVp.y - (curY - startY) / scaleY, w: startVp.w, h: startVp.h }, false);
					self.vp = nextVp; self.customZoom = !self.isAtActivePreset(nextVp);
					if (!self._panRaf) self._panRaf = requestAnimationFrame(function() { self._panRaf = 0; self.applyLiveViewport(stage, svg); });
				}
			}
			function onEnd(ue) {
				window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onEnd); window.removeEventListener('pointercancel', onEnd);
				stage.classList.remove('is-panning'); self._gestureActive = false;
				var zoomedByBox = false;
				if (isBox && boxEl) {
					boxEl.hidden = true;
					if (moved && ue.type !== 'pointercancel') {
						var bx0 = Math.max(stageRect.left, Math.min(stageRect.right, Math.min(startX, curX))), by0 = Math.max(stageRect.top, Math.min(stageRect.bottom, Math.min(startY, curY)));
						var bx1 = Math.max(stageRect.left, Math.min(stageRect.right, Math.max(startX, curX))), by1 = Math.max(stageRect.top, Math.min(stageRect.bottom, Math.max(startY, curY)));
						if ((bx1 - bx0) >= 12 && (by1 - by0) >= 12) {
							var p0 = screenToSvg(svg, bx0, by0), p1 = screenToSvg(svg, bx1, by1);
							if (p0 && p1) {
								var bw = Math.max(1, Math.abs(p1.x - p0.x)), bh = Math.max(1, Math.abs(p1.y - p0.y));
								var targetW = Math.max(MIN_VP_W, Math.min(MAX_VP_W, (bw / bh > MAP_ASPECT) ? bw : (bh * MAP_ASPECT))), targetH = targetW / MAP_ASPECT;
								var targetVp = clampViewport({ x: (p0.x + p1.x - targetW) / 2, y: (p0.y + p1.y - targetH) / 2, w: targetW, h: targetH });
								self.boxZoomMode = false; self.applyLiveViewport(stage, svg);
								self.animateViewportTo(targetVp, { customZoom: !self.isAtActivePreset(targetVp) }); zoomedByBox = true;
							}
						}
					}
				}
				if (moved) setTimeout(function() { self._didDrag = false; }, 0);
				if (!zoomedByBox && self._pendingRender) { self._pendingRender = false; self.render(); }
			}
			window.addEventListener('pointermove', onMove); window.addEventListener('pointerup', onEnd); window.addEventListener('pointercancel', onEnd);
		});

		stage.addEventListener('click', function(ev) {
			if (!svg || self._didDrag) return;
			var t = ev.target;
			if (t && t.closest && (t.closest('.zora-pm-controls') || t.closest('[data-pm-kind]') || t.closest('.zora-pm-tooltip'))) return;
			self.clearSelection();
		});

		if (!this._boundKeyEvt) {
			this._boundKeyEvt = true;
			this._keyHandler = function(ev) {
				if (ev.key !== 'Escape') return;
				if (self.boxZoomMode) { self.boxZoomMode = false; self.applyLiveViewport(); return; }
				if (self.selected) { self.clearSelection(); return; }
				if (self.drawerEl && self.drawerEl.classList && self.drawerEl.classList.contains('is-open')) self.closeOverlays(true);
			};
			window.addEventListener('keydown', this._keyHandler);
		}
	},

	_bindNodeSwitchers: function(root, list, groupsFn, pickerAttr, reopenCtx, stopProp) {
		var self = this;
		root.querySelectorAll('[data-pmd-select-node]').forEach(function(btn) {
			btn.addEventListener('click', function(ev) {
				if (stopProp) ev.stopPropagation();
				var idx = Number(btn.getAttribute('data-pmd-select-node')), item = list[idx];
				if (!item) return;
				var rawName = String(item.raw_name || item.name || ''), selGroups = groupsFn(item, rawName);
				if (!selGroups.length) return;
				if (selGroups.length === 1) self.selectProxyNode(selGroups[0], rawName, btn, reopenCtx);
				else { var picker = root.querySelector('[' + pickerAttr + '="' + idx + '"]'); if (picker) picker.hidden = !picker.hidden; }
			});
		});
		root.querySelectorAll('[data-pmd-pick-group]').forEach(function(btn) {
			btn.addEventListener('click', function(ev) {
				if (stopProp) ev.stopPropagation();
				self.selectProxyNode(btn.getAttribute('data-pmd-pick-group'), btn.getAttribute('data-pmd-pick-node'), btn, reopenCtx);
			});
		});
	},

	renderLedger: function(body, model) {
		var self = this, lang = zi18n.getLang(), en = (lang === 'en'), d = this.ledgerData;
		var inactiveCard = function(reason) { return '<div class="zora-inactive-card"><div class="zora-inactive-title">' + (en ? 'Proxy Ledger Inactive' : '代理账本未激活') + '</div><div class="zora-inactive-reason">' + reason + '</div></div>'; };
		if (!d) {
			var emptySig = (model && model.engine === 'none') ? ('inactive-none:' + lang) : ('loading:' + lang);
			if (this._lastLedgerSig === emptySig && body.childNodes.length > 0) return;
			patchHtmlAnchored(body, (model && model.engine === 'none')
				? inactiveCard(en ? 'No Honk / Mihomo / OpenClash / sing-box engine detected' : '未检测到 Honk / Mihomo / OpenClash / sing-box 代理内核，无法采集代理节点与出口组消耗')
				: '<div class="zora-empty-state">' + esc(zi18n.t('common.loading')) + '</div>');
			this._lastLedgerSig = emptySig; return;
		}
		if (d.available === false) {
			var offSig = 'inactive:' + lang + ':' + (d.reason || '');
			if (this._lastLedgerSig === offSig && body.childNodes.length > 0) return;
			patchHtmlAnchored(body, inactiveCard(esc(d.reason || (en ? 'No proxy engine detected' : '未检测到代理内核'))));
			this._lastLedgerSig = offSig; return;
		}
		// Do not clobber an open node/group switcher dropdown during periodic polling
		if (this._lastLedgerTab === this.ledgerTab && this._lastLedgerRange === this.ledgerRange) {
			var pickers = body.querySelectorAll('[data-pmd-ledger-picker]');
			for (var pk = 0; pk < pickers.length; pk++) if (!pickers[pk].hidden) return;
		}

		var nodes = asArr(d.nodes), groups = asArr(d.groups), hosts = asArr(d.hosts), staleCount = Math.max(0, Number(d.stale_count) || 0);
		var sumRaw = 0, sumEff = 0, quotaWarnings = 0;
		(nodes.length ? nodes : groups).forEach(function(it) { sumRaw += Number(it.bytes || 0); sumEff += Number(it.effective_bytes || it.bytes || 0); });
		nodes.concat(groups).forEach(function(it) { var lim = Number(it.limit_gb || 0); if (lim > 0 && (Number(it.effective_bytes || 0) / (lim * 1073741824)) >= 0.8) quotaWarnings++; });

		var nodeGroupsByName = {}, groupNodesByName = {};
		var pushNodeGroup = function(rn, rg) {
			if (!rn || !rg) return;
			if (!nodeGroupsByName[rn]) nodeGroupsByName[rn] = []; if (nodeGroupsByName[rn].indexOf(rg) === -1) nodeGroupsByName[rn].push(rg);
			if (!groupNodesByName[rg]) groupNodesByName[rg] = []; if (groupNodesByName[rg].indexOf(rn) === -1) groupNodesByName[rg].push(rn);
		};
		if (model && Array.isArray(model.egress_nodes)) model.egress_nodes.forEach(function(enode) { getSelectableGroups(enode.groups).forEach(function(g) { pushNodeGroup(enode.raw_name || enode.name, g); }); });
		hosts.forEach(function(h) { if (h && h.node && h.group) getSelectableGroups([h.group]).forEach(function(g) { pushNodeGroup(h.node, g); }); });

		var activeListSig = (this.ledgerTab === 'hosts')
			? hosts.slice(0, 25).map(function(h) { return (h.host || '') + '~' + (Number(h.bytes) || 0) + '~' + (h.node || '') + '~' + (h.group || ''); }).join(',')
			: (function() {
				var sk = (self.ledgerTab === 'groups') ? 'group' : 'node';
				return ((sk === 'group') ? groups : nodes).slice(0, 30).map(function(item) {
					var rn = String(item.raw_name || item.name || ''), isAct = (item.active === false) ? 0 : 1;
					var opts = (isAct && sk === 'node') ? getSelectableGroups(item.groups && item.groups.length ? item.groups : nodeGroupsByName[rn]).join('/') : ((isAct && getSelectableGroups([rn]).length) ? asArr(groupNodesByName[rn]).slice(0, 16).join('/') : '');
					return rn + '~' + isAct + '~' + (Number(item.bytes) || 0) + '~' + (Number(item.effective_bytes) || 0) + '~' + (Number(item.mult) || 1) + '~' + (Number(item.limit_gb) || 0) + '~' + opts;
				}).join(',');
			})();

		var ledgerSig = [lang, this.ledgerTab, this.ledgerRange, this._ledgerLoading ? 1 : 0, staleCount, nodes.length, groups.length, hosts.length, sumRaw, sumEff, quotaWarnings, activeListSig].join('|');
		var existingWrap = body.querySelector('.zora-pm-ledger-wrap');
		if (ledgerSig === this._lastLedgerSig && existingWrap) return;

		var sameView = (this._lastLedgerTab === this.ledgerTab && this._lastLedgerRange === this.ledgerRange);
		var prevWrapScrollTop = (existingWrap && sameView) ? (existingWrap.scrollTop || 0) : 0, prevBodyScrollTop = sameView ? (body.scrollTop || 0) : 0;
		var tabSpecs = [{ k: 'nodes', l: (en ? 'Nodes (' : '节点 (') + nodes.length + ')' }, { k: 'groups', l: (en ? 'Groups (' : '策略组 (') + groups.length + ')' }, { k: 'hosts', l: (en ? 'Domains (' : '域名 (') + hosts.length + ')' }];
		var rangeSpecs = [{ k: 'today', l: en ? 'Today' : '今天' }, { k: 'yesterday', l: en ? 'Yesterday' : '昨天' }, { k: '7d', l: en ? '7d' : '7天' }, { k: 'month', l: en ? 'Month' : '本月' }, { k: 'total', l: en ? 'All' : '总计' }];
		var pruneTxt = en ? ('Prune ' + staleCount + ' Stale') : ('清理 ' + staleCount + ' 条失效');
		var noteTxt = en ? 'Click node or group to set multiplier & quota' : '点击节点或策略组设置倍率与月度配额';
		var mkSeg = function(id, attr, specs, cur) {
			return '<div class="seg-control zora-mini-seg" id="' + id + '">' + specs.map(function(o) { return '<button type="button" class="seg-btn' + (cur === o.k ? ' is-active' : '') + '" ' + attr + '="' + o.k + '">' + o.l + '</button>'; }).join('') + '</div>';
		};
		var filterBar = '<div class="zora-pm-ledger-bar"><div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;">' +
			mkSeg('zora-pm-ledger-tabs', 'data-pm-ltab', tabSpecs, this.ledgerTab) + mkSeg('zora-pm-ledger-range', 'data-pm-lrange', rangeSpecs, this.ledgerRange) +
			'</div><div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0;">' +
			'<button type="button" class="btn-ghost is-sm is-danger-txt" id="zora-pm-ledger-prune"' + (staleCount > 0 ? '' : ' hidden') + ' style="display:' + (staleCount > 0 ? 'inline-flex' : 'none') + ';" title="' + esc(en ? 'Remove stale nodes/groups no longer in active proxy config' : '清理当前代理配置中已不存在的失效节点与策略组记录') + '">' + esc(pruneTxt) + '</button>' +
			'<span class="zora-muted-note" id="zora-pm-ledger-note">' + noteTxt + '</span></div></div>';

		var summaryHtml = '<div class="zora-pl-summary tabular">' +
			'<div class="zora-pl-sum-item"><span class="zora-kpi-lbl">' + (en ? 'Raw Usage' : '原始消耗') + '</span><strong>' + fmtBytes(sumRaw) + '</strong></div>' +
			'<div class="zora-pl-sum-item"><span class="zora-kpi-lbl">' + (en ? 'Effective' : '折算消耗') + '</span><strong>' + fmtBytes(sumEff) + '</strong></div>' +
			'<div class="zora-pl-sum-item"><span class="zora-kpi-lbl">' + (en ? 'Quota Alert' : '配额预警') + '</span>' + pmStatus(quotaWarnings > 0 ? 'is-warn' : 'is-ok', quotaWarnings > 0 ? (en ? (quotaWarnings + ' near limit') : (quotaWarnings + ' 项接近上限')) : (en ? 'OK' : '正常')) + '</div></div>';

		var listHtml = '';
		if (this.ledgerTab === 'hosts') {
			listHtml = !hosts.length ? ('<div class="clients-empty">' + (en ? 'No proxied domain traffic recorded' : '暂无代理域名明细数据') + '</div>')
				: '<div class="zora-pl-list">' + hosts.slice(0, 25).map(function(h) {
					var pct = Math.max(4, Math.round((Number(h.bytes || 0) * 100) / Math.max(1, Number(hosts[0].bytes || 1))));
					return '<div class="zora-pl-row is-static"><div class="zora-pl-row-top"><span class="zora-pl-name mono">' + esc(h.host || '-') + '</span><span class="zora-pl-bytes mono tabular">' + fmtBytes(h.bytes || 0) + '</span></div>' +
						'<div class="zora-pl-row-bot"><div class="zora-app-track" style="flex:1;"><div class="zora-app-fill" style="width:' + pct + '%;background:var(--proxy-down)"></div></div>' +
						'<span class="zora-muted-note">' + esc([stripEmoji(h.group) || h.group || '', stripEmoji(h.node) || h.node || ''].filter(Boolean).join(' · ') || 'Proxy') + '</span></div></div>';
				}).join('') + '</div>';
		} else {
			var kind = (this.ledgerTab === 'groups') ? 'group' : 'node', items = (kind === 'group') ? groups : nodes;
			if (!items.length) {
				listHtml = '<div class="clients-empty">' + (en ? ('No ' + (kind === 'group' ? 'group' : 'node') + ' traffic stats') : ('暂无' + (kind === 'group' ? '策略组' : '节点') + '流量统计')) + '</div>';
			} else {
				var maxE = Math.max(1, Number(items[0].effective_bytes || items[0].bytes || 1));
				listHtml = '<div class="zora-pl-list">' + items.slice(0, 30).map(function(item, idx) {
					var rawItemName = String(item.raw_name || item.name || ''), cleanName = stripEmoji(rawItemName) || rawItemName || '-';
					var mult = Number(item.mult || 1), limGb = Number(item.limit_gb || 0), eff = Number(item.effective_bytes || item.bytes || 0), raw = Number(item.bytes || 0);
					var hasQuota = limGb > 0, quotaRatio = hasQuota ? (eff / (limGb * 1073741824)) : 0;
					var pct = hasQuota ? Math.max(2, Math.min(100, Math.round(quotaRatio * 100))) : Math.max(3, Math.round((eff * 100) / maxE));
					var barColor = quotaRatio >= 1 ? 'var(--danger)' : (quotaRatio >= 0.8 ? 'var(--warn)' : 'var(--proxy-down)');
					var quotaTxt = hasQuota ? ((en ? 'Quota ' : '配额 ') + Math.round(quotaRatio * 100) + '% / ' + limGb + ' GB') : (en ? 'Set multiplier / quota' : '点击设置倍率/配额');
					var isInactive = (item.active === false);
					var selGroups = (!isInactive && kind === 'node') ? getSelectableGroups(item.groups && item.groups.length ? item.groups : nodeGroupsByName[rawItemName]) : [];
					var grpLeafNodes = (!isInactive && kind === 'group' && getSelectableGroups([rawItemName]).length) ? asArr(groupNodesByName[rawItemName]) : [];
					var switchBtnHtml = '', switchPickerHtml = '';
					if (kind === 'node' && selGroups.length) {
						switchBtnHtml = '<button type="button" class="btn-ghost is-xs zora-pm-mini-btn" data-pmd-select-node="' + idx + '" title="' + esc(en ? 'Switch active proxy node' : '将策略组切换至此节点') + '">' + (en ? 'Use Node' : '切换节点') + '</button>';
						if (selGroups.length > 1) switchPickerHtml = pmPicker('data-pmd-ledger-picker', idx, en ? 'Switch group:' : '选择策略组:', selGroups, function(g) { return g; }, function() { return rawItemName; }, function(g) { return stripEmoji(g) || g; });
					} else if (kind === 'group' && grpLeafNodes.length) {
						switchBtnHtml = '<button type="button" class="btn-ghost is-xs zora-pm-mini-btn" data-pmd-select-group="' + idx + '" title="' + esc(en ? 'Switch active node for this group' : '为此策略组切换叶节点') + '">' + (en ? 'Use Node' : '切换节点') + '</button>';
						switchPickerHtml = pmPicker('data-pmd-ledger-picker', idx, en ? 'Select node:' : '选择叶节点:', grpLeafNodes.slice(0, 16), function() { return rawItemName; }, function(rn) { return rn; }, function(rn) { return stripEmoji(rn) || rn; });
					}
					return '<div class="zora-pl-row' + (isInactive ? ' is-inactive' : '') + '" role="button" tabindex="0" data-pm-ledger-kind="' + kind + '" data-pm-ledger-idx="' + idx + '"' + (isInactive ? ' style="opacity:0.72;"' : '') + '>' +
						'<div class="zora-pl-row-top"><span class="zora-pl-name">' + esc(cleanName) + '</span>' +
							(isInactive ? pmStatus('is-muted', en ? 'Inactive' : '已失效') : '') +
							switchBtnHtml + '<span class="z-tag is-mono">' + esc(String(mult)) + 'x</span>' +
							'<span class="zora-pl-bytes mono tabular">' + fmtBytes(eff) + '</span><span class="client-chevron" aria-hidden="true">' + SVG_CHEVRON + '</span></div>' +
						'<div class="zora-pl-row-bot"><div class="zora-app-track" style="flex:1;"><div class="zora-app-fill" style="width:' + pct + '%;background:' + (isInactive ? 'var(--ink-muted)' : barColor) + '"></div></div>' +
							'<span class="zora-muted-note tabular">' + (en ? 'Raw ' : '原始 ') + fmtBytes(raw) + ' · ' + esc(quotaTxt) + '</span></div>' + switchPickerHtml + '</div>';
				}).join('') + '</div>';
			}
		}

		var existingTabs = existingWrap ? existingWrap.querySelector('#zora-pm-ledger-tabs') : null;
		var existingRange = existingWrap ? existingWrap.querySelector('#zora-pm-ledger-range') : null;
		var contentEl = existingWrap ? existingWrap.querySelector('.zora-pm-ledger-content') : null;
		if (existingTabs && existingRange && contentEl) {
			var syncSeg = function(el, attr, specs, cur) {
				var map = {}; specs.forEach(function(o) { map[o.k] = o.l; });
				el.querySelectorAll('[' + attr + ']').forEach(function(btn) { var k = btn.getAttribute(attr); if (map[k]) setTxt(btn, map[k]); btn.classList.toggle('is-active', cur === k); });
			};
			syncSeg(existingTabs, 'data-pm-ltab', tabSpecs, this.ledgerTab);
			syncSeg(existingRange, 'data-pm-lrange', rangeSpecs, this.ledgerRange);
			var existingPrune = existingWrap.querySelector('#zora-pm-ledger-prune');
			if (existingPrune) { existingPrune.hidden = !(staleCount > 0); existingPrune.style.display = staleCount > 0 ? 'inline-flex' : 'none'; setTxt(existingPrune, pruneTxt); existingPrune.disabled = !!this._ledgerPruning; }
			setTxt(existingWrap.querySelector('#zora-pm-ledger-note'), noteTxt);
			contentEl.style.opacity = this._ledgerLoading ? '0.65' : ''; patchHtmlAnchored(contentEl, summaryHtml + listHtml);
			if (!sameView) { existingWrap.scrollTop = 0; body.scrollTop = 0; }
		} else {
			patchHtmlAnchored(body, '<div class="zora-pm-ledger-wrap">' + filterBar + '<div class="zora-pm-ledger-content" style="display:flex;flex-direction:column;gap:8px;min-width:0;transition:opacity 120ms ease;' + (this._ledgerLoading ? 'opacity:0.65;' : '') + '">' + summaryHtml + listHtml + '</div></div>', sameView ? ['.zora-pm-ledger-wrap'] : null);
			var newWrap = body.querySelector('.zora-pm-ledger-wrap'); contentEl = body.querySelector('.zora-pm-ledger-content');
			if (prevWrapScrollTop > 0 && newWrap) newWrap.scrollTop = prevWrapScrollTop;
			if (prevBodyScrollTop > 0) body.scrollTop = prevBodyScrollTop;
			var bindSeg = function(selId, attr, prop, defVal, afterFn) {
				var el = body.querySelector(selId); if (!el) return;
				el.querySelectorAll('[' + attr + ']').forEach(function(btn) {
					btn.addEventListener('click', function() {
						var nv = btn.getAttribute(attr) || defVal; if (self[prop] === nv) return;
						self[prop] = nv; el.querySelectorAll('[' + attr + ']').forEach(function(b) { b.classList.toggle('is-active', b === btn); });
						afterFn(nv);
					});
				});
			};
			bindSeg('#zora-pm-ledger-tabs', 'data-pm-ltab', 'ledgerTab', 'nodes', function() { self.render(); });
			bindSeg('#zora-pm-ledger-range', 'data-pm-lrange', 'ledgerRange', 'today', function(r) { self.fetchLedgerRange(r); });
			var pruneBtn = body.querySelector('#zora-pm-ledger-prune');
			if (pruneBtn) pruneBtn.addEventListener('click', function() {
				if (self._ledgerPruning) return;
				var curEn = zi18n.isEn(); self._ledgerPruning = true; pruneBtn.disabled = true;
				zrpc.callProxyLedgerPrune('stale').then(function(res) {
					var removed = (res && res.removed != null) ? (Number(res.removed) || 0) : ((Number(res && res.removed_groups) || 0) + (Number(res && res.removed_nodes) || 0));
					toast(curEn ? ('Pruned ' + removed + ' stale ledger ' + (removed === 1 ? 'entry' : 'entries')) : ('已清理 ' + removed + ' 条失效代理记录'), 'ok');
					return self.fetchLedgerRange(self.ledgerRange, { silent: true });
				}).catch(function(err) { toast((curEn ? 'Prune failed: ' : '清理失败: ') + (err && err.message ? err.message : ''), 'danger'); })
				.then(function() { self._ledgerPruning = false; var curBtn = body.querySelector('#zora-pm-ledger-prune'); if (curBtn) curBtn.disabled = false; });
			});
		}
		this._lastLedgerSig = ledgerSig; this._lastLedgerTab = this.ledgerTab; this._lastLedgerRange = this.ledgerRange;
		if (!contentEl) return;

		this._bindNodeSwitchers(contentEl, nodes, function(it, rn) { return getSelectableGroups(it.groups && it.groups.length ? it.groups : nodeGroupsByName[rn]); }, 'data-pmd-ledger-picker', null, true);
		contentEl.querySelectorAll('[data-pmd-select-group]').forEach(function(btn) {
			btn.addEventListener('click', function(ev) {
				ev.stopPropagation();
				var picker = contentEl.querySelector('[data-pmd-ledger-picker="' + btn.getAttribute('data-pmd-select-group') + '"]');
				if (picker) picker.hidden = !picker.hidden;
			});
		});
		contentEl.querySelectorAll('[data-pmd-ledger-picker]').forEach(function(p) { p.addEventListener('click', function(ev) { ev.stopPropagation(); }); });
		contentEl.querySelectorAll('[data-pm-ledger-idx]').forEach(function(row) {
			var openFn = function() {
				var k = row.getAttribute('data-pm-ledger-kind'), it = ((k === 'group') ? groups : nodes)[Number(row.getAttribute('data-pm-ledger-idx'))];
				if (it) self.openLedgerDrawer(k, it);
			};
			row.addEventListener('click', openFn);
			row.addEventListener('keydown', function(ev) {
				if (ev.target && ev.target !== row && ev.target.closest && ev.target.closest('button')) return;
				if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); openFn(); }
			});
		});
	},

	_refreshMapAndLedger: function(reopenCtx) {
		var self = this;
		return Promise.all([safeCall(zrpc.callProxyMap()), safeCall(zrpc.callProxyLedger(self.ledgerRange || 'today'))]).then(function(res) {
			if (res && res[0] && res[0].success !== false) self.data = res[0];
			if (res && res[1] && res[1].success !== false) self.ledgerData = res[1];
			if (reopenCtx && reopenCtx.kind && self.drawerEl && self.drawerEl.classList.contains('is-open')) self.openRegionDrawer(reopenCtx.kind, reopenCtx.key);
			else self.render();
		});
	},

	selectProxyNode: function(groupName, rawNodeName, triggerBtn, reopenCtx) {
		var self = this, en = zi18n.isEn();
		if (!groupName || !rawNodeName) return;
		if (triggerBtn) triggerBtn.disabled = true;
		var grpDisp = stripEmoji(groupName) || groupName, nodeDisp = stripEmoji(rawNodeName) || rawNodeName;
		zrpc.callProxySelect(groupName, rawNodeName).then(function() {
			toast(en ? ('Switched ' + grpDisp + ' to ' + nodeDisp) : ('已将 ' + grpDisp + ' 切换至 ' + nodeDisp), 'ok');
			return self._refreshMapAndLedger(reopenCtx);
		}).catch(function(err) {
			if (triggerBtn) triggerBtn.disabled = false;
			toast((en ? 'Switch failed: ' : '切换节点失败: ') + (err && err.message ? err.message : ''), 'danger');
		});
	},

	_prepDrawer: function() {
		if (!this.drawerEl) this.mountOverlays();
		if (!this.drawerEl) return null;
		if (window.ZoraShell && window.ZoraShell.closeOverlays) window.ZoraShell.closeOverlays();
		setTxt(document.getElementById('zora-pmd-close'), zi18n.t('common.close'));
		var titleEl = document.getElementById('zora-pmd-title'), subEl = document.getElementById('zora-pmd-sub'), bodyEl = document.getElementById('zora-pmd-body');
		return (titleEl && subEl && bodyEl) ? { titleEl: titleEl, subEl: subEl, bodyEl: bodyEl } : null;
	},

	_showDrawer: function() {
		var scrim = document.getElementById('zora-scrim'); if (scrim) scrim.classList.add('is-open');
		document.body.classList.add('zora-overlay-lock'); this.drawerEl.classList.add('is-open');
	},

	_updateDrawerBack: function(en) {
		var btn = document.getElementById('zora-pmd-back');
		if (!btn) return;
		var parent = this._pmDrawerParent;
		btn.textContent = '← ' + (en ? 'Back' : '返回');
		if (!parent || !parent.kind) {
			btn.hidden = true;
			btn.setAttribute('aria-label', en ? 'Back to overview' : '返回总览');
			btn.setAttribute('title', en ? 'Back to overview' : '返回总览');
			return;
		}
		btn.hidden = false;
		var target = parent.kind === 'direct' ? (en ? 'Direct Egress overview' : '直连出口总览')
			: (parent.kind === 'egress' ? (en ? 'Proxy Egress overview' : '代理出口总览')
			: (en ? 'overview' : '总览'));
		var al = (en ? 'Back to ' : '返回') + target;
		btn.setAttribute('aria-label', al);
		btn.setAttribute('title', al);
	},

	openLedgerDrawer: function(kind, item) {
		if (!item) return;
		var d = this._prepDrawer(); if (!d) return;
		var self = this, en = zi18n.isEn(), cleanName = stripEmoji(item.name) || item.name;
		this._pmDrawerParent = null;
		this._updateDrawerBack(en);
		var rawBytes = Number(item.bytes != null ? item.bytes : (item.total_bytes || 0)), effBytes = Number(item.effective_bytes != null ? item.effective_bytes : rawBytes);
		d.titleEl.textContent = cleanName;
		d.subEl.textContent = en ? ((kind === 'group' ? 'Group' : 'Node') + ' · Raw ' + fmtBytes(rawBytes) + ' · Effective ' + fmtBytes(effBytes)) : ((kind === 'group' ? '策略组' : '叶节点') + ' · 原始 ' + fmtBytes(rawBytes) + ' · 折算 ' + fmtBytes(effBytes));

		var topHosts = asArr(item.top_hosts), multVal = Number(item.mult || 1), limVal = Number(item.limit_gb || 0);
		d.bodyEl.innerHTML =
			pmSection('<span>' + (en ? 'Multiplier & Monthly Quota' : '倍率与月度配额设定') + '</span>',
				'<div class="zora-form-grid-2">' +
					'<label class="zora-field"><span>' + (en ? 'Multiplier (0.1–20)' : '倍率系数 (0.1–20)') + '</span>' + zui.buildStepperHtml({ id: 'zora-ld-mult', min: 0.1, max: 20, step: 0.1, value: multVal }) + '</label>' +
					'<label class="zora-field"><span>' + (en ? 'Monthly Cap GB (0=unlim)' : '月度上限 GB (0=不限)') + '</span>' + zui.buildStepperHtml({ id: 'zora-ld-limit', min: 0, max: 100000, step: 10, value: limVal }) + '</label></div>' +
				'<div class="zora-day-pills">' + [0.5, 1, 1.5, 2, 3, 5].map(function(m) { return '<button type="button" class="micro-pill is-xs' + (multVal === m ? ' is-live' : '') + '" data-ld-mult="' + m + '">' + m + 'x</button>'; }).join('') + '</div>' +
				'<div style="display:flex;justify-content:flex-end;"><button type="button" class="btn-tactile is-primary" id="zora-ld-save">' + (en ? 'Save Quota' : '保存配额配置') + '</button></div>', 10) +
			pmSection('<span>' + (en ? ('Top Domains (' + topHosts.length + ')') : ('关联高频域名 Top ' + topHosts.length)) + '</span>', pmHostRows(topHosts, en ? 'No domain records' : '暂无域名下钻记录'));

		zui.bindSteppers(d.bodyEl);
		var multInp = document.getElementById('zora-ld-mult'), limInp = document.getElementById('zora-ld-limit');
		d.bodyEl.querySelectorAll('[data-ld-mult]').forEach(function(b) {
			b.addEventListener('click', function() {
				if (multInp) multInp.value = b.getAttribute('data-ld-mult');
				d.bodyEl.querySelectorAll('[data-ld-mult]').forEach(function(x) { x.classList.toggle('is-live', x === b); });
			});
		});
		var saveBtn = document.getElementById('zora-ld-save');
		saveBtn.addEventListener('click', function() {
			var m = Number(multInp ? multInp.value : 1), l = Number(limInp ? limInp.value : 0);
			if (isNaN(m) || m < 0.1 || m > 20 || isNaN(l) || l < 0 || l > 100000) {
				toast(en ? 'Enter valid multiplier (0.1–20) and GB limit (0–100000)' : '请输入合法的倍率 (0.1–20) 和上限 GB (0–100000)', 'danger'); return;
			}
			saveBtn.disabled = true;
			zrpc.callProxyBudgetSet(JSON.stringify({ kind: kind, name: item.name, mult: m, limit_gb: l })).then(function() {
				toast(en ? ('Updated quota for ' + cleanName) : ('已更新 ' + cleanName + ' 倍率与配额'), 'ok');
				self.closeOverlays(true); return self._refreshMapAndLedger(null);
			}).catch(function(err) { saveBtn.disabled = false; toast((en ? 'Save failed: ' : '保存失败: ') + (err.message || ''), 'danger'); });
		});
		this._showDrawer();
	},

	openRegionDrawer: function(kind, key, parent) {
		if (!this.data) return;
		var d = this._prepDrawer(); if (!d) return;
		var self = this, en = zi18n.isEn(), model = normalizeProxyModel(this.data);
		var k = String(kind || '').trim(), keyStr = (key == null) ? '' : String(key).trim();

		if (k === 'egress' && !keyStr) {
			this._pmDrawerParent = null;
			this._updateDrawerBack(en);
			this.selected = null; this.render();
			d.titleEl.textContent = en ? 'Proxy Egress' : '代理出口总览';
			d.subEl.textContent = en
				? (model.egress_regions.length + ' regions · ' + model.egress_nodes.length + ' nodes · ' + model.engine_label)
				: (model.egress_regions.length + ' 个地区 · ' + model.egress_nodes.length + ' 个节点 · ' + model.engine_label);
			d.bodyEl.innerHTML = buildEgressDrawerOverviewHtml(model, en);
			d.bodyEl.querySelectorAll('[data-pm-drill-kind]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					self.openRegionDrawer(btn.getAttribute('data-pm-drill-kind'), btn.getAttribute('data-pm-drill-key') || '', { kind: k, key: '' });
				});
			});
			this._showDrawer();
			return;
		}
		if (k === 'direct' && !keyStr) {
			this._pmDrawerParent = null;
			this._updateDrawerBack(en);
			this.selected = null; this.render();
			d.titleEl.textContent = en ? 'Direct Egress' : '直连出口总览';
			d.subEl.textContent = en
				? (model.direct_egress.regions.length + ' regions · ' + model.direct_egress.active_flows + ' active · CN ' + (model.direct_egress.cn_ms != null ? model.direct_egress.cn_ms + 'ms' : '--'))
				: (model.direct_egress.regions.length + ' 个目的地区 · ' + model.direct_egress.active_flows + ' 活跃直连 · CN ' + (model.direct_egress.cn_ms != null ? model.direct_egress.cn_ms + 'ms' : '--'));
			d.bodyEl.innerHTML = buildDirectDrawerOverviewHtml(model, en);
			d.bodyEl.querySelectorAll('[data-pm-drill-kind]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					self.openRegionDrawer(btn.getAttribute('data-pm-drill-kind'), btn.getAttribute('data-pm-drill-key') || '', { kind: k, key: '' });
				});
			});
			this._showDrawer();
			return;
		}

		var explicitParent = (parent && parent.kind) ? { kind: String(parent.kind), key: (parent.key == null) ? '' : String(parent.key) } : null;
		this._pmDrawerParent = explicitParent || inferRegionDrawerParent(k, keyStr);
		this._updateDrawerBack(en);
		this.selected = { kind: k, key: keyStr }; this.render();

		if (k === 'egress') {
			var cc = String(keyStr || 'UN').toUpperCase(), info = getCCInfo(cc);
			var reg = model.egress_regions.filter(function(r) { return r.cc === cc; })[0] || null;
			var regNodes = model.egress_nodes.filter(function(n) { return n.cc === cc; }), topHosts = reg ? asArr(reg.top_hosts) : [], ledgerNodeByName = {};
			if (this.ledgerData && Array.isArray(this.ledgerData.nodes)) this.ledgerData.nodes.forEach(function(ln) { if (ln && ln.name) ledgerNodeByName[ln.name] = ln; });
			d.titleEl.innerHTML = '<span class="zora-pm-cc-badge">' + esc(cc) + '</span><span>' + esc(info.label) + '</span>';
			d.subEl.textContent = en ? ('Proxy Egress · ' + regNodes.length + ' nodes · ' + model.engine_label) : ('代理出口地区 · ' + regNodes.length + ' 个叶节点 · ' + model.engine_label);

			var nodeRows = regNodes.map(function(n, nIdx) {
				var rawName = n.raw_name || n.name, cleanName = stripEmoji(rawName) || rawName, nHosts = asArr(n.top_hosts), selGroups = getSelectableGroups(n.groups), ln = ledgerNodeByName[rawName] || {};
				var mult = Number(ln.mult != null ? ln.mult : (n.mult != null ? n.mult : 1)), limGb = Number(ln.limit_gb || 0);
				var effBytes = Number(ln.effective_bytes != null ? ln.effective_bytes : (n.effective_bytes || n.total_bytes || 0));
				var latCls = latTone(n.latency_ms);
				var hasActiveFlows = (Number(n.active_flows) || 0) > 0;
				return '<div class="zora-pm-node-row zora-drawer-card">' +
					'<div class="zora-pm-node-head"><div class="zora-pm-node-title">' +
						(hasActiveFlows ? '<span class="zora-pm-node-dot" aria-hidden="true"></span>' : '') +
						'<strong class="zora-pm-node-name" title="' + esc(rawName) + '">' + esc(cleanName) + '</strong></div>' +
						'<div class="zora-pm-node-metrics">' +
							(n.protocol ? '<span class="zora-pm-node-proto">' + esc(n.protocol) + '</span>' : '') +
							'<span class="zora-pm-node-lat mono tabular' + (latCls ? ' ' + latCls : '') + '">' + esc(n.latency_ms != null ? (n.latency_ms + 'ms') : (en ? 'Untested' : '未测速')) + '</span>' +
							((mult && mult !== 1) ? '<span class="zora-pm-node-mult mono tabular">' + mult + 'x</span>' : '') +
							(limGb > 0 ? '<span class="zora-pm-node-quota mono tabular">' + Math.round((effBytes / (limGb * 1073741824)) * 100) + '%/' + limGb + 'G</span>' : '') +
						'</div></div>' +
					'<div class="zora-pm-node-meta mono tabular"><span>' + (en ? ('Active ' + n.active_flows) : ('活跃 ' + n.active_flows + ' 流')) + '</span><span>' + (en ? 'Live ' : '实时 ') + fmtBytes(n.live_bytes) + '</span><span>' + (en ? 'Total ' : '累计 ') + fmtBytes(n.total_bytes) + ((effBytes && effBytes !== n.total_bytes) ? ((en ? ' · Eff ' : ' · 折算 ') + fmtBytes(effBytes)) : '') + '</span></div>' +
					'<div class="zora-pm-node-foot">' +
						(n.groups.length ? '<div class="zora-pm-node-groups">' + n.groups.map(function(g) { return '<span class="zora-pm-node-group">' + esc(stripEmoji(g) || g) + '</span>'; }).join('') + '</div>' : '') +
						'<div class="zora-pm-node-actions">' +
							(selGroups.length ? '<button type="button" class="btn-ghost is-xs zora-pm-mini-btn" data-pmd-select-node="' + nIdx + '" title="' + esc(en ? 'Switch active proxy node' : '将策略组切换至此节点') + '">' + (en ? 'Use Node' : '切换节点') + '</button>' : '') +
							'<button type="button" class="btn-ghost is-xs zora-pm-mini-btn" data-pmd-node-budget="' + nIdx + '" title="' + (en ? 'Set multiplier & monthly quota' : '设置节点倍率与月度配额') + '">' + (en ? 'Quota' : '倍率/配额') + '</button>' +
						'</div></div>' +
					(selGroups.length > 1 ? pmPicker('data-pmd-select-picker', nIdx, en ? 'Switch group:' : '选择策略组:', selGroups, function(g) { return g; }, function() { return rawName; }, function(g) { return stripEmoji(g) || g; }) : '') +
					(nHosts.length ? '<div class="zora-pm-host-list">' + pmHostRows(nHosts.slice(0, 3), '') + '</div>' : '') +
				'</div>';
			}).join('');

			d.bodyEl.innerHTML = '<div class="zora-pm-drawer-kpis">' +
				pmKpi(en ? 'Active Flows' : '活跃连接', reg ? reg.active_flows : 0) +
				pmKpi(en ? 'Min Latency' : '最低延迟', reg && reg.min_latency_ms != null ? (reg.min_latency_ms + ' ms') : '--') +
				pmKpi(en ? 'Total Traffic' : '累计流量', fmtBytes(reg ? reg.total_bytes : 0)) + '</div>' +
				'<div class="zora-drawer-sec"><div class="zora-drawer-sec-head"><span>' + (en ? ('Region Nodes (' + regNodes.length + ')') : ('地区成员节点 (' + regNodes.length + ')')) + '</span></div>' +
					(nodeRows ? '<div class="zora-pm-node-list">' + nodeRows + '</div>' : '<div class="zora-muted-note">' + (en ? 'No nodes recorded' : '暂无成员节点记录') + '</div>') + '</div>' +
				pmSection('<span>' + (en ? ('Top Domains (' + topHosts.length + ')') : ('高频路由域名 Top ' + topHosts.length)) + '</span>', pmHostRows(topHosts, en ? 'No domain records' : '暂无域名下钻记录'));

			this._bindNodeSwitchers(d.bodyEl, regNodes, function(n) { return getSelectableGroups(n.groups); }, 'data-pmd-select-picker', { kind: 'egress', key: cc }, false);
			d.bodyEl.querySelectorAll('[data-pmd-node-budget]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var n = regNodes[Number(btn.getAttribute('data-pmd-node-budget'))]; if (!n) return;
					var rawName = n.raw_name || n.name, ln = ledgerNodeByName[rawName] || {};
					self.openLedgerDrawer('node', {
						name: rawName, bytes: ln.bytes != null ? ln.bytes : n.total_bytes,
						effective_bytes: ln.effective_bytes != null ? ln.effective_bytes : (n.effective_bytes || n.total_bytes),
						mult: ln.mult != null ? ln.mult : n.mult, limit_gb: ln.limit_gb || 0,
						top_hosts: (ln.top_hosts && ln.top_hosts.length) ? ln.top_hosts : n.top_hosts
					});
				});
			});
		} else if (k === 'direct') {
			var dcc = String(keyStr || 'UN').toUpperCase(), dReg = model.direct_egress.regions.filter(function(r) { return r.cc === dcc; })[0] || null, samples = dReg ? asArr(dReg.sample_hosts) : [];
			d.titleEl.innerHTML = '<span class="zora-pm-cc-badge">' + esc(dcc) + '</span><span>' + esc(getCCInfo(dcc).label) + (en ? ' · Direct' : ' · 直连分流') + '</span>';
			d.subEl.textContent = en ? 'Direct Egress · Bypassing proxy' : 'Direct Egress · 绕过代理直接出站';
			d.bodyEl.innerHTML = '<div class="zora-pm-drawer-kpis">' +
				pmKpi(en ? 'Active Direct' : '活跃直连', dReg ? dReg.active_flows : 0) +
				pmKpi(en ? 'Domestic RTT' : '国内探测延迟', model.direct_egress.cn_ms != null ? (model.direct_egress.cn_ms + ' ms') : '--') +
				pmKpi(en ? 'Total Direct' : '全站直连数', model.active_direct_flows) + '</div>' +
				pmSection('<span>' + (en ? ('Active Direct Samples (' + samples.length + ')') : ('直连活跃目标样本 (' + samples.length + ')')) + '</span>',
					samples.length ? samples.map(function(h) { return pmAuditRow(esc(h), pmStatus('is-ok', en ? 'Direct' : '直连')); }).join('') : '<div class="zora-muted-note">' + (en ? 'No active direct domains' : '暂无活跃直连域名/目标') + '</div>');
		} else {
			var hub = model.hub || {}, hubGeo = resolveHubGeo(hub), maxAtk = 1;
			model.attack_countries.forEach(function(a) { if ((Number(a.count) || 0) > maxAtk) maxAtk = Number(a.count) || 1; });
			d.titleEl.textContent = (k === 'attack' || keyStr === 'attack') ? (en ? 'Blocked Origins & Edge Guard' : '边缘防护与攻击来源')
				: (keyStr === 'wg' ? (en ? 'WireGuard Home & Ingress' : 'WireGuard Home 隧道入口') : (keyStr === 'proxy' ? (en ? 'Trusted Reverse Proxy' : '反向代理与受信任入口') : (en ? 'Gateway & Ingress Overview' : '家庭路由网关与入口')));
			d.subEl.textContent = hubGeo.place + (hub.isp ? (' · ' + hub.isp) : '') + ' · ' + (hub.wan_dev || 'WAN');

			var tpRows = model.trusted_proxies.map(function(tp) {
				return pmAuditRow(esc(tp.ip || '-'), '<span class="zora-muted-note">' + esc([tp.cc, tp.city, tp.isp].filter(Boolean).join(' · ') || (en ? 'Trusted Proxy' : '受信任代理')) + '</span>');
			}).join('');
			var wgCache = (this.ov && this.ov.settingsCtrl && this.ov.settingsCtrl.cache && this.ov.settingsCtrl.cache.wgConfigs) || {};
			var wgEngLbl = wgEngineLabel(model.wg);
			var wgMetaParts = [wgEngLbl];
			if (model.wg.interface) wgMetaParts.push(model.wg.interface);
			wgMetaParts.push((model.wg.endpoint_host || (en ? 'No endpoint host' : '未设公网域名')) + (model.wg.listen_port ? (':' + model.wg.listen_port) : ''));
			wgMetaParts.push(model.wg.peer_count > 0
				? (model.wg.online_peers + '/' + model.wg.peer_count + (en ? ' online' : ' 在线'))
				: (en ? '0 peers' : '0 节点'));
			var wgRows = model.wg.peers.map(function(pr, idx) {
				var pName = stripEmoji(pr.name) || pr.name || (en ? 'Unnamed Peer' : '未命名终端'), hasKey = !!(pr.public_key && wgCache[pr.public_key]);
				var hsTs = Number(pr.last_handshake) || 0;
				var liveParts = [esc(hsTs > 0 ? ((en ? 'Handshake ' : '握手 ') + fmtAgo(hsTs, en)) : (en ? 'Never connected' : '从未握手'))];
				var epGeo = String(pr.endpoint_geo || '').trim();
				if (pr.endpoint) liveParts.push(esc(pr.endpoint + (epGeo ? (' (' + epGeo + ')') : '')));
				if (pr.rx_bytes > 0 || pr.tx_bytes > 0) liveParts.push(zicons.ARROW_DN + ' ' + esc(fmtBytes(pr.rx_bytes)) + ' · ' + zicons.ARROW_UP + ' ' + esc(fmtBytes(pr.tx_bytes)));
				return '<div class="zora-audit-row"><div class="zora-audit-ip" style="display:flex;flex-direction:column;gap:2px;white-space:normal;">' +
					'<span style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;"><span class="zora-wg-dot' + (pr.online ? ' is-on' : '') + '" title="' + esc(pr.online ? (en ? 'Online' : '在线') : (en ? 'Offline' : '离线')) + '"></span><strong>' + esc(pName) + '</strong> <span class="mono zora-muted-note zora-mono-token">' + esc(pr.tunnel_ip || '') + '</span></span>' +
					'<span class="mono zora-muted-note tabular" style="font-size:var(--fs-xs);white-space:normal;overflow-wrap:anywhere;">' + liveParts.join(' · ') + '</span></div>' +
					'<button type="button" class="btn-ghost is-xs zora-pm-mini-btn" data-pmd-wg-qr="' + idx + '">' + (hasKey ? 'QR' : (en ? 'QR / Config' : 'QR / 配置')) + '</button></div>';
			}).join('');
			var otherIngresses = asArr(model.ingresses).filter(function(p) {
				return p && p.id !== 'wireguard' && (p.installed || p.running);
			});
			var ingLabel = function(pr) {
				if (pr.id === 'https_proxy') return en ? 'HTTPS Proxy' : 'HTTPS 反代';
				if (pr.id === 'socks_http') return 'SOCKS5 / HTTP';
				if (pr.id === 'tailscale') return 'Tailscale';
				if (pr.id === 'zerotier') return 'ZeroTier';
				var rawLbl = String(pr.label || pr.id || 'Ingress');
				return /^HTTPS\s*\/\s*Reverse Proxy$/i.test(rawLbl) ? (en ? 'HTTPS Proxy' : 'HTTPS 反代') : rawLbl;
			};
			var otherIngSection = otherIngresses.length ? pmSection(
				'<span>' + (en ? 'Other Active Ingress' : '其他已探测入口') + '</span><span class="z-tag is-mono">' + otherIngresses.length + '</span>',
				otherIngresses.map(function(pr) {
					var kindLbl = pr.kind === 'vpn' ? 'VPN' : (pr.kind === 'mesh' ? 'Mesh' : (pr.kind === 'proxy_inbound' ? (en ? 'Inbound' : '入站') : String(pr.kind || '')));
					var cleanDetail = (pr.detail && !/^(reverse proxy|https\s*\/\s*reverse proxy)$/i.test(String(pr.detail).trim())) ? pr.detail : '';
					var sub = [pr.engine, pr.listen, Array.isArray(pr.ips) && pr.ips.length ? pr.ips.join(', ') : '', cleanDetail].filter(Boolean).join(' · ');
					return '<div class="zora-audit-row"><div class="zora-audit-ip" style="display:flex;flex-direction:column;gap:2px;white-space:normal;">' +
						'<span style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;"><strong>' + esc(ingLabel(pr)) + '</strong>' + (kindLbl ? '<span class="zora-kind-tag">' + esc(kindLbl) + '</span>' : '') + '</span>' +
						(sub ? '<span class="mono zora-muted-note" style="font-size:var(--fs-xs);white-space:normal;overflow-wrap:anywhere;">' + esc(sub) + '</span>' : '') +
						'</div>' + pmStatus(pr.running ? 'is-ok' : 'is-warn', pr.running ? (en ? 'Active' : '运行中') : (en ? 'Stopped' : '已停止')) + '</div>';
				}).join('')
			) : '';
			var atkRows = model.attack_countries.map(function(ac) {
				var cnt = Number(ac.count) || 0, pct = Math.max(6, Math.round((cnt / maxAtk) * 100));
				return '<div class="zora-pm-atk-row' + ((k === 'attack' && String(keyStr).toUpperCase() === String(ac.cc).toUpperCase()) ? ' is-focused' : '') + '"><span class="zora-pm-atk-lbl" style="display:inline-flex;align-items:center;gap:6px;"><span class="zora-pm-cc-badge">' + esc(ac.cc) + '</span><span>' + esc(getCCInfo(ac.cc).label) + '</span></span>' +
					'<div class="zora-pm-atk-bar-wrap"><div class="zora-pm-atk-bar" style="width:' + pct + '%;"></div></div><span class="mono tabular">' + cnt + '</span></div>';
			}).join('');

			var wanIp6Geo = String(hub.wan_ip6_geo || '').trim();
			var wanSection = pmSection('<span>' + (en ? 'WAN Interface' : 'WAN 链路身份') + '</span>' + pmStatus(hub.wan_up ? 'is-ok' : 'is-danger', hub.wan_up ? zi18n.t('common.online') : zi18n.t('common.offline')),
				'<div class="zora-audit-row"><span class="zora-muted-note">IPv4</span><span class="mono tabular" style="display:inline-flex;align-items:center;gap:6px;">' + esc(hub.wan_ip || '--') + (hub.wan_ip ? '<button type="button" class="btn-ghost is-xs" id="zora-pmd-copy-v4">' + zi18n.t('common.copy') + '</button>' : '') + '</span></div>' +
				(hub.wan_ip6 ? '<div class="zora-audit-row"><span class="zora-muted-note">IPv6</span><span class="mono tabular" style="display:inline-flex;align-items:center;gap:6px;max-width:80%;min-width:0;" title="' + esc(hub.wan_ip6 + (wanIp6Geo ? (' · ' + wanIp6Geo) : '')) + '"><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;">' + esc(hub.wan_ip6) + '</span>' + (wanIp6Geo ? '<span class="zora-muted-note" style="font-family:var(--font-sans);font-size:var(--fs-xs);white-space:nowrap;flex-shrink:0;">' + esc(wanIp6Geo) + '</span>' : '') + '<button type="button" class="btn-ghost is-xs" id="zora-pmd-copy-v6" style="flex-shrink:0;">' + zi18n.t('common.copy') + '</button></span></div>' : '') +
				'<div class="zora-pm-drawer-kpis">' + pmKpi(en ? 'Domestic CN' : '国内 CN', hub.cn_ms != null ? hub.cn_ms + 'ms' : '--') + pmKpi(en ? 'DNS / Proxy' : 'DNS / 代理', (hub.dns_ms != null ? hub.dns_ms : '--') + ' / ' + (hub.proxy_ms != null ? hub.proxy_ms + 'ms' : '--')) + pmKpi(en ? 'Loss' : '丢包率', (hub.loss_pct || 0) + '%') + '</div>');
			var rpSection = pmSection('<span>' + (en ? 'Reverse Proxy Ingress' : '反向代理入口') + '</span><span style="display:inline-flex;align-items:center;gap:5px;flex-wrap:wrap;">' + (model.lucky ? pmStatus('is-ok', 'Lucky :1443') : '') + pmStatus(model.realip_ok ? 'is-ok' : 'is-warn', model.realip_ok ? (en ? 'Real-IP OK' : 'Real-IP 正常') : (en ? 'Real-IP Unpatched' : 'Real-IP 未补丁')) + '</span>',
				tpRows || '<div class="zora-muted-note">' + (en ? 'No trusted reverse proxy configured' : '未配置受信任反向代理 IP') + '</div>');
			var wgSection = pmSection('<span>' + (en ? 'WireGuard Home Tunnel' : 'WireGuard Home 隧道') + '</span><div style="display:inline-flex;align-items:center;gap:5px;flex-wrap:wrap;">' +
				pmStatus(model.wg.running && model.wg.listening ? 'is-ok' : (model.wg.available ? 'is-warn' : 'is-muted'),
					model.wg.available ? (model.wg.running ? (model.wg.listening ? (en ? 'Listening' : '监听中') : (en ? 'Running' : '运行中')) : (en ? 'Stopped' : '已停止')) : (en ? 'Not Installed' : '未安装')) +
				'<button type="button" class="btn-ghost is-xs zora-pm-mini-btn" id="zora-pmd-wg-manage">' + (en ? 'Manage WG' : '管理 WG 节点') + '</button></div>',
				model.wg.available ? ('<div class="zora-muted-note mono tabular">' + esc(wgMetaParts.join(' · ')) + '</div>' + (wgRows || '<div class="zora-muted-note">' + (en ? 'No peers configured' : '暂无对端设备') + '</div>')) : '<div class="zora-muted-note">' + (en ? 'WireGuard service not detected' : '当前系统未检测到 WireGuard 服务') + '</div>');
			var atkSection = pmSection('<span>' + (en ? '24h Blocked Origins' : '24h 拦截与攻击源') + '</span>' + pmStatus(model.auto_24h > 0 ? 'is-danger' : 'is-ok', en ? ('Ban ' + model.auto_24h + ' · Fail ' + model.fail_24h) : ('自动封禁 ' + model.auto_24h + ' · 失败 ' + model.fail_24h)),
				atkRows || '<div class="zora-muted-note">' + (en ? 'No external attack blocks in 24h' : '过去 24 小时无境外攻击失败记录') + '</div>');

			d.bodyEl.innerHTML = (k === 'ingress' && keyStr === 'wg')
				? (wgSection + wanSection + rpSection + atkSection + otherIngSection)
				: (wanSection + rpSection + wgSection + atkSection + otherIngSection);

			var c4 = document.getElementById('zora-pmd-copy-v4'), c6 = document.getElementById('zora-pmd-copy-v6'), wgManageBtn = document.getElementById('zora-pmd-wg-manage');
			if (c4 && hub.wan_ip) c4.addEventListener('click', function() { copyText(hub.wan_ip, 'WAN IPv4'); });
			if (c6 && hub.wan_ip6) c6.addEventListener('click', function() { copyText(hub.wan_ip6, 'WAN IPv6'); });
			if (wgManageBtn) wgManageBtn.addEventListener('click', function() { self.closeOverlays(true); if (self.ov) self.ov.switchSurface('settings', false, 'wg'); });
			d.bodyEl.querySelectorAll('[data-pmd-wg-qr]').forEach(function(btn) {
				btn.addEventListener('click', function() {
					var peer = model.wg.peers[Number(btn.getAttribute('data-pmd-wg-qr'))]; if (!peer) return;
					var endpoint = (model.wg.endpoint_host || window.location.hostname || '192.168.1.5') + (model.wg.listen_port ? (':' + model.wg.listen_port) : '');
					var cached = (peer.public_key && wgCache[peer.public_key]) || '';
					if (self.ov && self.ov.settingsCtrl && self.ov.settingsCtrl.showWgModal) {
						self.ov.settingsCtrl.showWgModal(stripEmoji(peer.name) || peer.tunnel_ip || (en ? 'WireGuard Peer' : 'WireGuard 节点'), cached || zrpc.buildWgTemplate(model.wg, peer, endpoint), peer, !cached);
					}
				});
			});
		}
		this._updateDrawerBack(en);
		this._showDrawer();
	}
});
