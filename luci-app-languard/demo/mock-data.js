/*
 * Deterministic, purely synthetic telemetry engine + in-memory RPC dispatcher
 * for the Zora Cloudflare Workers interactive demo. Zero real router data.
 *
 * Every view (live chart, trend, WAN pulse, live flows, DNS radar, security,
 * device timeline, app/device inspectors, flow/DNS logs, and Time Slice)
 * derives from the same seeded PRNG + diurnal curve + RFC 5737/2606 fixtures
 * so clicking any timestamp correlates coherently across all panels.
 */
(function () {
	'use strict';

	var NOW = function () { return Math.floor(Date.now() / 1000); };
	var BOOT_TS = NOW() - 86400 * 11 - 3600 * 7 - 1840;
	var pad2 = function (n) { n = Math.floor(Number(n) || 0); return (n < 10 ? '0' : '') + n; };
	var fmtYmd = function (dt) { return dt.getFullYear() + '-' + pad2(dt.getMonth() + 1) + '-' + pad2(dt.getDate()); };
	var fmtYmdTs = function (ts) { return fmtYmd(new Date(ts * 1000)); };
	var fmtHM = function (ts) { var d = new Date(ts * 1000); return pad2(d.getHours()) + ':' + pad2(d.getMinutes()); };

	/* Deterministic PRNG (mulberry32) so identical timestamps yield identical data. */
	function makeRng(seed) {
		var a = (Number(seed) >>> 0) || 1;
		return function () {
			a = (a + 0x6D2B79F5) >>> 0;
			var t = Math.imul(a ^ (a >>> 15), 1 | a);
			t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
			return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
		};
	}

	/* Realistic household traffic curve (0.18 at 04:00 -> 1.35 at 21:00). */
	function diurnal(hour) {
		var h = ((Number(hour) % 24) + 24) % 24;
		if (h >= 0 && h <= 6) return 0.16 + 0.04 * Math.sin(h);
		if (h <= 9) return 0.25 + (h - 6) * 0.16;
		if (h <= 12) return 0.72 + 0.12 * Math.sin((h - 9) / 1.5);
		if (h <= 14) return 0.92;
		if (h <= 18) return 0.74 + 0.10 * Math.cos((h - 14) / 2);
		if (h <= 22) return 1.05 + 0.28 * Math.sin(((h - 18) / 4) * Math.PI);
		return 0.62 - (h - 22) * 0.14;
	}

	function dayFactor(dayIdx) {
		var r = makeRng(20261200 + Math.abs(Math.floor(dayIdx)));
		return 0.68 + r() * 0.62;
	}

	var DEVICES = [
		{ mac: '02:11:22:33:44:01', ip: '192.168.10.11', host: 'Studio-MacBook', vendor: 'Apple', device_type: 'laptop', icon: 'laptop', online: true, trusted: true, blocked: false, group: 'Work', d_dn: 1840000, d_up: 340000, p_dn: 4120000, p_up: 620000, direct: 1640000000, proxy: 2820000000, always_online: false },
		{ mac: '02:11:22:33:44:02', ip: '192.168.10.12', host: 'iPhone-16-Pro', vendor: 'Apple', device_type: 'phone', icon: 'phone', online: true, trusted: true, blocked: false, group: 'Family', d_dn: 460000, d_up: 95000, p_dn: 1290000, p_up: 145000, direct: 840000000, proxy: 1320000000, always_online: false },
		{ mac: '02:11:22:33:44:03', ip: '192.168.10.20', host: 'Apple-TV-4K', vendor: 'Apple', device_type: 'tv', icon: 'tv', online: true, trusted: true, blocked: false, group: 'Living', d_dn: 110000, d_up: 18000, p_dn: 6820000, p_up: 128000, direct: 1180000000, proxy: 5940000000, always_online: true },
		{ mac: '02:11:22:33:44:04', ip: '192.168.10.25', host: 'Home-NAS', vendor: 'Synology', device_type: 'nas', icon: 'nas', online: true, trusted: true, blocked: false, group: 'Infra', d_dn: 360000, d_up: 810000, p_dn: 64000, p_up: 48000, direct: 4120000000, proxy: 520000000, always_online: true },
		{ mac: '02:11:22:33:44:05', ip: '192.168.10.31', host: 'PS5-Console', vendor: 'Sony', device_type: 'console', icon: 'gamepad', online: true, trusted: true, blocked: false, group: 'Living', d_dn: 240000, d_up: 78000, p_dn: 310000, p_up: 62000, direct: 1620000000, proxy: 480000000, always_online: false },
		{ mac: '02:11:22:33:44:06', ip: '192.168.10.42', host: 'iPad-Air', vendor: 'Apple', device_type: 'tablet', icon: 'tablet', online: false, trusted: true, blocked: false, group: 'Family', d_dn: 0, d_up: 0, p_dn: 0, p_up: 0, direct: 310000000, proxy: 520000000, always_online: false },
		{ mac: '02:11:22:33:44:07', ip: '192.168.10.55', host: 'HomePod-Mini', vendor: 'Apple', device_type: 'speaker', icon: 'speaker', online: true, trusted: true, blocked: false, group: 'IoT', d_dn: 48000, d_up: 16000, p_dn: 0, p_up: 0, direct: 112000000, proxy: 0, always_online: true },
		{ mac: '02:11:22:33:44:08', ip: '192.168.10.61', host: 'Desk-Camera', vendor: 'Aqara', device_type: 'camera', icon: 'camera', online: true, trusted: true, blocked: true, block_source: 'curfew', group: 'IoT', d_dn: 0, d_up: 0, p_dn: 0, p_up: 0, direct: 28500000, proxy: 0, always_online: true }
	];

	var GROUPS = [
		{ id: '1', name: 'IoT', policy: 'wan_only', macs: ['02:11:22:33:44:07', '02:11:22:33:44:08'], blocked: true, blocked_until: 0, schedules: [] },
		{ id: '2', name: 'Living', policy: 'isolate', macs: ['02:11:22:33:44:03', '02:11:22:33:44:05'], blocked: false, blocked_until: 0, schedules: [{ id: 's1', name: 'Weekday Night', days: [1, 2, 3, 4, 5], start: '00:30', stop: '06:30', enabled: true, mode: 'weekly' }] },
		{ id: '3', name: 'Family', policy: 'wan_only', macs: ['02:11:22:33:44:02', '02:11:22:33:44:06'], blocked: false, blocked_until: 0, schedules: [] }
	];

	var APPS = [
		{ name: 'YouTube', app: 'YouTube', class: 'streaming', icon: 'youtube', bytes: 4820000000, mode: 'proxy', direct: 0, proxy: 4820000000, dd: 0, du: 0, pd: 4580000000, pu: 240000000, dn_bytes: 4580000000, up_bytes: 240000000, dev_count: 4, hits: 1640, mins: 186 },
		{ name: 'Apple', app: 'Apple', class: 'system', icon: 'apple', bytes: 3240000000, mode: 'direct', direct: 3240000000, proxy: 0, dd: 2890000000, du: 350000000, pd: 0, pu: 0, dn_bytes: 2890000000, up_bytes: 350000000, dev_count: 5, hits: 1120, mins: 242 },
		{ name: 'Netflix', app: 'Netflix', class: 'streaming', icon: 'netflix', bytes: 2180000000, mode: 'proxy', direct: 0, proxy: 2180000000, dd: 0, du: 0, pd: 2090000000, pu: 90000000, dn_bytes: 2090000000, up_bytes: 90000000, dev_count: 2, hits: 480, mins: 118 },
		{ name: 'GitHub', app: 'GitHub', class: 'dev', icon: 'github', bytes: 1740000000, mode: 'proxy', direct: 0, proxy: 1740000000, dd: 0, du: 0, pd: 1380000000, pu: 360000000, dn_bytes: 1380000000, up_bytes: 360000000, dev_count: 2, hits: 640, mins: 112 },
		{ name: 'Steam', app: 'Steam', class: 'gaming', icon: 'steam', bytes: 1420000000, mode: 'direct', direct: 1420000000, proxy: 0, dd: 1310000000, du: 110000000, pd: 0, pu: 0, dn_bytes: 1310000000, up_bytes: 110000000, dev_count: 2, hits: 218, mins: 74 },
		{ name: '微信', app: '微信', class: 'social', icon: 'wechat', bytes: 1160000000, mode: 'direct', direct: 1160000000, proxy: 0, dd: 860000000, du: 300000000, pd: 0, pu: 0, dn_bytes: 860000000, up_bytes: 300000000, dev_count: 3, hits: 2480, mins: 164 },
		{ name: 'Bilibili', app: 'Bilibili', class: 'streaming', icon: 'bilibili', bytes: 920000000, mode: 'direct', direct: 920000000, proxy: 0, dd: 848000000, du: 72000000, pd: 0, pu: 0, dn_bytes: 848000000, up_bytes: 72000000, dev_count: 3, hits: 590, mins: 88 },
		{ name: 'ChatGPT', app: 'ChatGPT', class: 'ai', icon: 'openai', bytes: 740000000, mode: 'proxy', direct: 0, proxy: 740000000, dd: 0, du: 0, pd: 632000000, pu: 108000000, dn_bytes: 632000000, up_bytes: 108000000, dev_count: 2, hits: 410, mins: 79 },
		{ name: 'Google', app: 'Google', class: 'search', icon: 'google', bytes: 580000000, mode: 'proxy', direct: 0, proxy: 580000000, dd: 0, du: 0, pd: 492000000, pu: 88000000, dn_bytes: 492000000, up_bytes: 88000000, dev_count: 4, hits: 860, mins: 96 },
		{ name: 'Docker', app: 'Docker', class: 'dev', icon: 'docker', bytes: 490000000, mode: 'proxy', direct: 0, proxy: 490000000, dd: 0, du: 0, pd: 458000000, pu: 32000000, dn_bytes: 458000000, up_bytes: 32000000, dev_count: 2, hits: 148, mins: 34 },
		{ name: 'Zoom', app: 'Zoom', class: 'video', icon: 'zoom', bytes: 380000000, mode: 'direct', direct: 380000000, proxy: 0, dd: 215000000, du: 165000000, pd: 0, pu: 0, dn_bytes: 215000000, up_bytes: 165000000, dev_count: 2, hits: 94, mins: 62 },
		{ name: 'Spotify', app: 'Spotify', class: 'music', icon: 'spotify', bytes: 245000000, mode: 'proxy', direct: 0, proxy: 245000000, dd: 0, du: 0, pd: 232000000, pu: 13000000, dn_bytes: 232000000, up_bytes: 13000000, dev_count: 3, hits: 312, mins: 128 }
	];

	var APP_HOSTS = {
		'YouTube': { cls: 'streaming', group: 'Video', node: 'Singapore 01', hosts: [['rr1.example-video.net', ['198.51.100.21', '198.51.100.22'], 0.56], ['rr3.example-video.net', ['198.51.100.23'], 0.22], ['i.ytimg.example.com', ['198.51.100.24'], 0.14], ['youtubei.exampleapis.com', ['198.51.100.28'], 0.08]], sigs: ['googlevideo.com', 'youtube.com', 'ytimg.com'], learned: ['198.51.100.21', '198.51.100.22'] },
		'Apple': { cls: 'system', group: 'direct', node: '', hosts: [['updates.example-apple.cn', ['203.0.113.34'], 0.48], ['icloud.example.cn', ['203.0.113.35'], 0.26], ['swcdn.example-apple.cn', ['203.0.113.36'], 0.16], ['gateway.fe.example-apple.cn', ['203.0.113.37'], 0.10]], sigs: ['apple.com', 'icloud.com', 'mzstatic.com'], learned: ['203.0.113.34', '203.0.113.35'] },
		'Netflix': { cls: 'streaming', group: 'Video', node: 'Singapore 02', hosts: [['occ-01.example-nflx.net', ['198.51.100.91'], 0.64], ['api-global.example-nflx.com', ['198.51.100.92'], 0.22], ['assets.example-nflx.net', ['198.51.100.93'], 0.14]], sigs: ['nflxvideo.net', 'netflix.com'], learned: ['198.51.100.91'] },
		'GitHub': { cls: 'dev', group: 'Dev', node: 'Tokyo 01', hosts: [['api.github.example.com', ['198.51.100.34'], 0.42], ['objects.example-gh.com', ['198.51.100.35', '198.51.100.36'], 0.36], ['collector.example-gh.com', ['198.51.100.37'], 0.12], ['github.example.com', ['198.51.100.38'], 0.10]], sigs: ['github.com', 'githubusercontent.com'], learned: ['198.51.100.34'] },
		'Steam': { cls: 'gaming', group: 'direct', node: '', hosts: [['dl.steam.example.cn', ['203.0.113.48'], 0.62], ['relay.steam.example.cn', ['203.0.113.49'], 0.20], ['store.example-steam.com', ['198.51.100.71'], 0.12], ['203.0.113.99', ['203.0.113.99'], 0.06]], sigs: ['steampowered.com', 'steamcontent.com'], learned: ['203.0.113.48', '203.0.113.99'] },
		'微信': { cls: 'social', group: 'direct', node: '', hosts: [['res.wx.example.cn', ['203.0.113.88'], 0.48], ['szextshort.wx.example.cn', ['203.0.113.89'], 0.28], ['mmbiz.wx.example.cn', ['203.0.113.90'], 0.14], ['file.wx.example.cn', ['203.0.113.91'], 0.10]], sigs: ['weixin.qq.com', 'qpic.cn'], learned: ['203.0.113.88', '203.0.113.89'] },
		'Bilibili': { cls: 'streaming', group: 'direct', node: '', hosts: [['upos-sz.example-bili.cn', ['203.0.113.10'], 0.60], ['api.bili.example.cn', ['203.0.113.11'], 0.24], ['i0.hdslb.example.cn', ['203.0.113.12'], 0.16]], sigs: ['bilibili.com', 'hdslb.com'], learned: ['203.0.113.10'] },
		'ChatGPT': { cls: 'ai', group: 'AI', node: 'Los Angeles 01', hosts: [['chatgpt.example.com', ['198.51.100.60'], 0.56], ['api.openai.example.com', ['198.51.100.61'], 0.28], ['cdn.oaistatic.example.com', ['198.51.100.62'], 0.16]], sigs: ['openai.com', 'chatgpt.com'], learned: ['198.51.100.60'] },
		'Google': { cls: 'search', group: 'Google', node: 'Tokyo 01', hosts: [['www.google.example.com', ['198.51.100.41'], 0.46], ['clients2.exampleusercontent.com', ['198.51.100.42'], 0.30], ['fonts.exampleapis.com', ['198.51.100.43'], 0.14], ['safebrowsing.exampleapis.com', ['198.51.100.44'], 0.10]], sigs: ['google.com', 'gstatic.com'], learned: ['198.51.100.41'] },
		'Docker': { cls: 'dev', group: 'Dev', node: 'Tokyo 02', hosts: [['registry.example-docker.io', ['198.51.100.110'], 0.72], ['auth.example-docker.io', ['198.51.100.111'], 0.28]], sigs: ['docker.io', 'docker.com'], learned: ['198.51.100.110'] },
		'Zoom': { cls: 'video', group: 'direct', node: '', hosts: [['meet.zoom.example.cn', ['203.0.113.71'], 0.68], ['us05web.example-zoom.us', ['198.51.100.77'], 0.32]], sigs: ['zoom.us', 'zoom.cn'], learned: ['203.0.113.71'] },
		'Spotify': { cls: 'music', group: 'Social', node: 'Hong Kong 01', hosts: [['audio-ak.example-sp.com', ['198.51.100.120'], 0.74], ['spclient.example-sp.com', ['198.51.100.121'], 0.26]], sigs: ['spotify.com', 'scdn.co'], learned: ['198.51.100.120'] }
	};

	var PREFS = { wallpaper: 'solid', poll_interval: 2, palette: 'default', lang: 'auto', bento_layout: null };
	var FEATURES = { adblock: true, appid: true, dns_learn: true, dns_radar: true, feeds: true, game_qos: true, presence: true, wg: true, profile: 'full' };

	var BLOCKED_DOMAIN_DB = [
		['telemetry.sample.org', 1842, 'feed', '18', 'AWAvenue CN Ads'],
		['metrics.analytics.example', 1420, 'feed', '20', 'Anti-AD (CN)'],
		['ads.example.com', 1126, 'feed', '20', 'Anti-AD (CN)'],
		['beacon.cdn.example.net', 894, 'feed', '18', 'AWAvenue CN Ads'],
		['log-sdk.tracker.example', 762, 'feed', '20', 'Anti-AD (CN)'],
		['adservice.mobile.example', 684, 'feed', '18', 'AWAvenue CN Ads'],
		['pixel.ads.demo.test', 591, 'feed', '22', 'OISD Small'],
		['stats.report.example.net', 518, 'feed', '20', 'Anti-AD (CN)'],
		['events.telemetry.demo', 462, 'feed', '22', 'OISD Small'],
		['banner.media.example.com', 418, 'feed', '18', 'AWAvenue CN Ads'],
		['collect.crash.example.org', 384, 'feed', '20', 'Anti-AD (CN)'],
		['push-ad.iot.example.cn', 342, 'manual', '', 'manual'],
		['trk.click.demo.net', 298, 'feed', '22', 'OISD Small'],
		['diag.smarttv.example.cn', 264, 'manual', '', 'manual'],
		['promo.cdn.example.org', 231, 'feed', '18', 'AWAvenue CN Ads'],
		['impression.adx.example', 208, 'feed', '20', 'Anti-AD (CN)'],
		['sdk-log.video.example.cn', 184, 'feed', '18', 'AWAvenue CN Ads'],
		['heartbeat.ads.demo.test', 162, 'feed', '22', 'OISD Small'],
		['mon.analytics.example.cn', 146, 'feed', '20', 'Anti-AD (CN)'],
		['rtb.exchange.example.net', 128, 'feed', '22', 'OISD Small'],
		['doubleclick.demo.example', 114, 'feed', '20', 'Anti-AD (CN)'],
		['ads-static.example.io', 98, 'feed', '18', 'AWAvenue CN Ads'],
		['trace.app.example.org', 86, 'feed', '22', 'OISD Small'],
		['popup.promo.example.test', 72, 'feed', '20', 'Anti-AD (CN)']
	];
	var ALLOW_DOMAINS = [
		{ name: 't.co', note: 'Shortener', since: NOW() - 86400 * 9 },
		{ name: 'cdn.example.org', note: 'Allowlisted CDN', since: NOW() - 86400 * 5 },
		{ name: 'stats.dev-ci.example', note: 'CI webhook', since: NOW() - 86400 * 3 },
		{ name: 'ota.example-home.cn', note: 'Firmware updates', since: NOW() - 86400 }
	];

	var DNS_SAMPLES_BASE = [
		['cdn.example.cn', '203.0.113.10', '中国上海', 'CN', 'Bilibili'],
		['img.demo.cn', '203.0.113.21', '中国广东', 'CN', '微信'],
		['updates.example-apple.cn', '203.0.113.34', '中国北京', 'CN', 'Apple'],
		['dl.steam.example.cn', '203.0.113.48', '中国浙江', 'CN', 'Steam'],
		['static.media.cn', '203.0.113.62', '中国江苏', 'CN', ''],
		['icloud.example.cn', '203.0.113.35', '中国上海', 'CN', 'Apple'],
		['res.wx.example.cn', '203.0.113.88', '中国广东', 'CN', '微信'],
		['upos-sz.example-bili.cn', '203.0.113.12', '中国广东', 'CN', 'Bilibili'],
		['meet.zoom.example.cn', '203.0.113.71', '中国北京', 'CN', 'Zoom'],
		['relay.steam.example.cn', '203.0.113.49', '中国浙江', 'CN', 'Steam'],
		['swcdn.example-apple.cn', '203.0.113.36', '中国江苏', 'CN', 'Apple'],
		['mmbiz.wx.example.cn', '203.0.113.90', '中国广东', 'CN', '微信'],
		['api.bili.example.cn', '203.0.113.11', '中国上海', 'CN', 'Bilibili'],
		['mirrors.example.cn', '203.0.113.150', '中国北京', 'CN', ''],
		['time.example.cn', '203.0.113.123', '中国上海', 'CN', ''],
		['oss.cloud.example.cn', '203.0.113.164', '中国浙江', 'CN', '']
	];

	var AUTODIRECT_FOUND = [
		{ domain: 'static.example.org', bytes: 28400000, hits: 42, in_priority: false },
		{ domain: 'assets.demo-cdn.net', bytes: 19240000, hits: 28, in_priority: true },
		{ domain: 'updates.sample.io', bytes: 11412000, hits: 19, in_priority: false },
		{ domain: 'mirrors.example.cn', bytes: 8640000, hits: 14, in_priority: true },
		{ domain: 'files.docs-demo.org', bytes: 5120000, hits: 9, in_priority: false },
		{ domain: 'fonts.static-demo.cn', bytes: 2940000, hits: 6, in_priority: false }
	];
	var AUTODIRECT_PRIORITIES = ['assets.demo-cdn.net', 'mirrors.example.cn', 'pkg.example.cn'];
	var AUTODIRECT_MEMBERS = [
		'cdn.example.cn', 'dl.steam.example.cn', 'updates.example-apple.cn', 'res.wx.example.cn',
		'upos-sz.example-bili.cn', 'icloud.example.cn', 'meet.zoom.example.cn', 'img.demo.cn',
		'api.bili.example.cn', 'swcdn.example-apple.cn', 'time.example.cn', 'oss.cloud.example.cn'
	];

	var QOS_RULES = [
		{ id: '1', ip: '192.168.10.31', app: 'PS5-Console', dscp: 'ef', cls: 'ef', tag: 'PS5-Console · udp/3074', active_now: true, packets: 128420, bytes: 28420000 },
		{ id: '2', ip: '192.168.10.11', app: 'Zoom', dscp: 'cs4', cls: 'cs4', tag: 'Zoom · udp/8801', active_now: true, packets: 34210, bytes: 19640000 },
		{ id: '3', ip: '192.168.10.11', app: 'STUN', dscp: 'af41', cls: 'af41', tag: 'STUN · udp/3478', active_now: true, packets: 18420, bytes: 9120000 },
		{ id: '4', ip: '192.168.10.25', app: 'Home-NAS', dscp: 'cs1', cls: 'cs1', tag: 'Home-NAS · tcp/22', active_now: true, packets: 12480, bytes: 8210000 }
	];

	/* RFC 5737 TEST-NET attackers for realistic Security card & logs. */
	var ATTACK_POOL = [
		['198.51.100.200', 'RU', '俄罗斯', 'SSH brute force (5 fails/10m)', 'root', 'auto', 184],
		['203.0.113.214', 'US', '美国', 'Port scan (tcp/22,80,443,8080)', 'admin', 'auto', 142],
		['192.0.2.44', 'NL', '荷兰', 'SSH brute force (7 fails/10m)', 'ubuntu', 'auto', 118],
		['198.51.100.217', 'DE', '德国', 'Web auth brute force', 'admin', 'auto', 96],
		['203.0.113.198', 'CN', '中国广东', 'Invalid SSH key attempts', 'root', 'auto', 84],
		['192.0.2.91', 'BR', '巴西', 'Telnet/SSH scanner', 'support', 'auto', 76],
		['198.51.100.233', 'US', '美国', 'SYN probe on WAN:8622', 'root', 'auto', 64],
		['203.0.113.241', 'RU', '俄罗斯', 'Credential stuffing', 'pi', 'auto', 58],
		['192.0.2.156', 'FR', '法国', 'Reverse proxy probe :1443', '', 'manual', 49],
		['198.51.100.184', 'SG', '新加坡', 'Suspicious port sweep', '', 'auto', 41],
		['203.0.113.177', 'KR', '韩国', 'SSH brute force (6 fails/10m)', 'test', 'auto', 37],
		['192.0.2.203', 'DE', '德国', 'HTTP path traversal probe', '', 'auto', 32],
		['198.51.100.209', 'US', '美国', 'Repeated auth failures', 'guest', 'auto', 28],
		['203.0.113.229', 'RU', '俄罗斯', 'Automated SSH bot', 'root', 'auto', 24],
		['192.0.2.72', 'NL', '荷兰', 'Threat feed match', '', 'feed', 21],
		['198.51.100.245', 'BR', '巴西', 'WAN scanner', '', 'auto', 18]
	];

	var PROXY_NODES = [
		{ id: 'sg-01', name: 'Singapore 01', raw_name: 'Singapore 01', cc: 'SG', country: '新加坡', lat: 1.35, lon: 103.82, proto: 'VLESS', latency_ms: 46.2, rtt_ms: 46.2, active_flows: 18, total_bytes: 3420000000, bytes_total: 3420000000, rate_bps: 3820000, groups: ['Video', 'Final', 'Auto'] },
		{ id: 'sg-02', name: 'Singapore 02', raw_name: 'Singapore 02', cc: 'SG', country: '新加坡', lat: 1.35, lon: 103.82, proto: 'VLESS', latency_ms: 52.8, rtt_ms: 52.8, active_flows: 11, total_bytes: 2180000000, bytes_total: 2180000000, rate_bps: 1940000, groups: ['Video', 'Auto'] },
		{ id: 'jp-01', name: 'Tokyo 01', raw_name: 'Tokyo 01', cc: 'JP', country: '日本', lat: 35.68, lon: 139.65, proto: 'VLESS', latency_ms: 61.4, rtt_ms: 61.4, active_flows: 14, total_bytes: 2640000000, bytes_total: 2640000000, rate_bps: 1480000, groups: ['Dev', 'Google', 'AI'] },
		{ id: 'jp-02', name: 'Tokyo 02', raw_name: 'Tokyo 02', cc: 'JP', country: '日本', lat: 35.68, lon: 139.65, proto: 'TROJAN', latency_ms: 69.2, rtt_ms: 69.2, active_flows: 4, total_bytes: 490000000, bytes_total: 490000000, rate_bps: 320000, groups: ['Dev', 'Backup'] },
		{ id: 'hk-01', name: 'Hong Kong 01', raw_name: 'Hong Kong 01', cc: 'HK', country: '中国香港', lat: 22.32, lon: 114.17, proto: 'TROJAN', latency_ms: 33.6, rtt_ms: 33.6, active_flows: 9, total_bytes: 1620000000, bytes_total: 1620000000, rate_bps: 520000, groups: ['Social', 'Auto'] },
		{ id: 'hk-02', name: 'Hong Kong 02', raw_name: 'Hong Kong 02', cc: 'HK', country: '中国香港', lat: 22.32, lon: 114.17, proto: 'VLESS', latency_ms: 37.9, rtt_ms: 37.9, active_flows: 2, total_bytes: 340000000, bytes_total: 340000000, rate_bps: 110000, groups: ['Social'] },
		{ id: 'us-01', name: 'Los Angeles 01', raw_name: 'Los Angeles 01', cc: 'US', country: '美国', lat: 34.05, lon: -118.24, proto: 'VLESS', latency_ms: 146.4, rtt_ms: 146.4, active_flows: 6, total_bytes: 980000000, bytes_total: 980000000, rate_bps: 240000, groups: ['AI', 'Final'] },
		{ id: 'us-02', name: 'San Jose 01', raw_name: 'San Jose 01', cc: 'US', country: '美国', lat: 37.33, lon: -121.89, proto: 'VLESS', latency_ms: 154.1, rtt_ms: 154.1, active_flows: 1, total_bytes: 280000000, bytes_total: 280000000, rate_bps: 42000, groups: ['AI', 'Backup'] },
		{ id: 'de-01', name: 'Frankfurt 01', raw_name: 'Frankfurt 01', cc: 'DE', country: '德国', lat: 50.11, lon: 8.68, proto: 'TROJAN', latency_ms: 174.3, rtt_ms: 174.3, active_flows: 0, total_bytes: 215000000, bytes_total: 215000000, rate_bps: 0, groups: ['Backup'] },
		{ id: 'gb-01', name: 'London 01', raw_name: 'London 01', cc: 'GB', country: '英国', lat: 51.51, lon: -0.13, proto: 'TROJAN', latency_ms: 188.9, rtt_ms: 188.9, active_flows: 0, total_bytes: 92000000, bytes_total: 92000000, rate_bps: 0, groups: ['Backup'] },
		{ id: 'nl-01', name: 'Amsterdam 01', raw_name: 'Amsterdam 01', cc: 'NL', country: '荷兰', lat: 52.37, lon: 4.90, proto: 'VLESS', latency_ms: 181.2, rtt_ms: 181.2, active_flows: 0, total_bytes: 64000000, bytes_total: 64000000, rate_bps: 0, groups: ['Backup'] },
		{ id: 'au-01', name: 'Sydney 01', raw_name: 'Sydney 01', cc: 'AU', country: '澳大利亚', lat: -33.87, lon: 151.21, proto: 'TROJAN', latency_ms: 128.4, rtt_ms: 128.4, active_flows: 0, total_bytes: 48000000, bytes_total: 48000000, rate_bps: 0, groups: ['Backup'] }
	];

	/* Unified deterministic sample generators (shared by live_chart, trend, wan_pulse, Time Slice). */
	function rateAt(ts) {
		var d = new Date(ts * 1000);
		var h = d.getHours() + d.getMinutes() / 60;
		var base = diurnal(h) * dayFactor(Math.floor(ts / 86400));
		var rng = makeRng(Math.floor(ts / 10));
		var burst = (Math.floor(ts / 900) % 7 === 0) ? 1.55 : 1.0;
		var dd = Math.round((1900000 * base * burst) * (0.75 + rng() * 0.55));
		var du = Math.round((460000 * base) * (0.75 + rng() * 0.55));
		var pd = Math.round((4400000 * base * burst) * (0.72 + rng() * 0.62));
		var pu = Math.round((710000 * base) * (0.72 + rng() * 0.62));
		return { ts: ts, dd: dd, du: du, pd: pd, pu: pu };
	}

	function wanAt(ts) {
		var rng = makeRng(Math.floor(ts / 15));
		var d = new Date(ts * 1000);
		var peak = (d.getHours() >= 20 && d.getHours() <= 23) ? 1.18 : 1.0;
		var hiccup = (Math.floor(ts / 1800) % 9 === 0 && rng() > 0.65);
		var cn = Math.round((11.5 * peak + rng() * 6.5 + (hiccup ? 28 + rng() * 22 : 0)) * 10) / 10;
		var dns = Math.round((5.8 + rng() * 4.5 + (hiccup ? 11 + rng() * 8 : 0)) * 10) / 10;
		var prx = Math.round((45.0 * peak + rng() * 19.0 + (hiccup ? 55 + rng() * 45 : 0)) * 10) / 10;
		var loss = hiccup ? (rng() > 0.5 ? 2 : 1) : 0;
		return { ts: ts, cn_ms: cn, cn_loss: loss, dns_ms: dns, proxy_ms: prx, q11_drops: hiccup ? 1 : 0 };
	}

	var RING = [];
	(function initRing() {
		var t = NOW() - 179;
		for (var i = 0; i < 180; i++) {
			var s = rateAt(t + i);
			RING.push({ ts: s.ts, dd: s.dd, du: s.du, pd: s.pd, pu: s.pu, direct_dn: s.dd, direct_up: s.du, proxy_dn: s.pd, proxy_up: s.pu, direct_down: s.dd, proxy_down: s.pd, d_dn: s.dd, d_up: s.du, p_dn: s.pd, p_up: s.pu });
		}
	})();

	function tickRing() {
		var now = NOW();
		var last = RING[RING.length - 1];
		if (!last || now <= last.ts) return last;
		var s = rateAt(now);
		var pt = { ts: s.ts, dd: s.dd, du: s.du, pd: s.pd, pu: s.pu, direct_dn: s.dd, direct_up: s.du, proxy_dn: s.pd, proxy_up: s.pu, direct_down: s.dd, proxy_down: s.pd, d_dn: s.dd, d_up: s.du, p_dn: s.pd, p_up: s.pu };
		RING.push(pt);
		if (RING.length > 180) RING.shift();
		return pt;
	}

	function findDev(ip, mac) {
		for (var i = 0; i < DEVICES.length; i++) if ((ip && DEVICES[i].ip === ip) || (mac && DEVICES[i].mac === mac)) return DEVICES[i];
		return DEVICES[0];
	}
	function findApp(name) {
		var want = String(name || '').toLowerCase();
		for (var i = 0; i < APPS.length; i++) if (APPS[i].name.toLowerCase() === want) return APPS[i];
		return APPS[0];
	}

	/* Compute one day's 24 hourly traffic buckets deterministically. */
	function buildDayBuckets(dayStartTs, upToHour) {
		var nowTs = NOW(), ymd = fmtYmdTs(dayStartTs), maxH = upToHour != null ? upToHour : 23;
		var hours = [];
		for (var h = 0; h <= maxH; h++) {
			var hts = dayStartTs + h * 3600;
			if (hts > nowTs) break;
			var frac = (h === maxH && hts + 3600 > nowTs) ? Math.max(0.12, (nowTs - hts) / 3600) : 1.0;
			var s = rateAt(hts + 1800);
			var mul = 3600 * 0.28 * frac;
			var dd = Math.round(s.dd * mul), du = Math.round(s.du * mul);
			var pd = Math.round(s.pd * mul), pu = Math.round(s.pu * mul);
			hours.push({
				ts: hts, day: ymd, hour: pad2(h), label: pad2(h) + ':00', key: ymd + ' ' + pad2(h),
				dd: dd, du: du, pd: pd, pu: pu,
				direct_dn: dd, direct_up: du, proxy_dn: pd, proxy_up: pu,
				direct: dd + du, proxy: pd + pu, dn: dd + pd, up: du + pu, total: dd + du + pd + pu
			});
		}
		return hours;
	}

	function sumBuckets(list) {
		var s = { dd: 0, du: 0, pd: 0, pu: 0 };
		for (var i = 0; i < list.length; i++) {
			s.dd += Number(list[i].dd) || 0; s.du += Number(list[i].du) || 0;
			s.pd += Number(list[i].pd) || 0; s.pu += Number(list[i].pu) || 0;
		}
		return s;
	}

	function buildDailyHistory(daysCount) {
		var today = new Date(); today.setHours(0, 0, 0, 0);
		var out = [];
		for (var i = 0; i < daysCount; i++) {
			var ds = Math.floor(today.getTime() / 1000) - i * 86400;
			var hb = buildDayBuckets(ds, i === 0 ? new Date().getHours() : 23);
			var sm = sumBuckets(hb);
			out.push({
				day: fmtYmdTs(ds), ts: ds,
				dd: sm.dd, du: sm.du, pd: sm.pd, pu: sm.pu,
				direct: sm.dd + sm.du, proxy: sm.pd + sm.pu,
				dn: sm.dd + sm.pd, up: sm.du + sm.pu, total: sm.dd + sm.du + sm.pd + sm.pu
			});
		}
		return out;
	}

	function buildCapabilities() {
		return {
			success: true, running: true,
			proxy_engine: 'honk', proxy_label: 'Honk', proxy_active: true,
			autodirect: true, dns_learn: true, domain_log: true,
			has_tcpdump: true, geoip_ready: true, has_geoip: true, dnsmasq: true,
			qosmate: true, wg_home: true, lucky: true, tunnels: true,
			mem_mb: 2048, mem_total_mb: 2048, recommend_full: false,
			features: Object.assign({}, FEATURES),
			ebpf: { active: true, attached: true, dns_cache_entries: 428 },
			deps: {
				proxy: { status: 'running', installed: true, running: true, engine: 'Honk' },
				autodirect: { status: 'running', installed: true, running: true, engine: 'Honk', has_jq: true },
				dns_learn: { status: 'running', installed: true, running: true, ebpf: true },
				qosmate: { status: 'running', installed: true, running: true },
				wg: { status: 'running', installed: true, running: true },
				appid: { status: 'running', installed: true, running: true, has_tcpdump: true },
				geoip: { status: 'running', installed: true, running: true },
				dnsmasq: { status: 'running', installed: true, running: true }
			}
		};
	}

	function buildAutoDirect() {
		return {
			success: true, running: true, available: true, writable: true, enabled: true, run_hour: 2,
			last_run: { updated: NOW() - 3600 * 6, members_count: AUTODIRECT_MEMBERS.length, status: 'ok', error: '', consecutive_failures: 0 },
			members_count: AUTODIRECT_MEMBERS.length, found_count: AUTODIRECT_FOUND.length, queued_count: AUTODIRECT_PRIORITIES.length,
			candidates: AUTODIRECT_FOUND.slice(), found: AUTODIRECT_FOUND.slice(),
			priorities: AUTODIRECT_PRIORITIES.slice(), members: AUTODIRECT_MEMBERS.slice(),
			dry_run: { running: false, ts: NOW() - 7200, log: ['[dry-run] Probing 4 fallback candidates...', '[ok] assets.demo-cdn.net  tls=0.28s code=200 -> direct candidate', '[ok] mirrors.example.cn   tls=0.14s code=200 -> direct candidate', '[fail] api.blocked.example timeout -> keep proxy'] },
			exclude: ['example-bank.com', 'auth.corp.example.org'],
			groups: ['direct', 'Final', 'AI', 'Dev', 'Video', 'Social']
		};
	}

	function buildSysHealth() {
		var now = NOW(), rng = makeRng(Math.floor(now / 2));
		var cpu = 11 + Math.round(rng() * 9), memUsed = 392, memTotal = 2048;
		var wp = wanAt(now);
		return {
			success: true, running: true,
			system: { cpu_pct: cpu, load1: 0.44, load5: 0.39, load15: 0.33, uptime_s: now - BOOT_TS, uptime_sec: now - BOOT_TS, oom_count: 0, cpu_cores: 4, temp_c: 44 },
			memory: { used_kb: memUsed * 1024, total_kb: memTotal * 1024, pct: Math.round(memUsed * 1000 / memTotal) / 10 },
			conntrack: { count: 158, max: 65536, pct: 0.2 },
			storage: { used_mb: 62, total_mb: 1024, pct: 6.1 },
			services: [
				{ id: 'honk', ok: true, installed: true, optional: true },
				{ id: 'qosmate', ok: true, installed: true, optional: true },
				{ id: 'wghome', ok: true, installed: true, optional: true },
				{ id: 'lucky', ok: true, installed: true, optional: true },
				{ id: 'dnsmasq', ok: true, installed: true, optional: false }
			],
			gateway: {
				cpu_pct: cpu, mem_used_mb: memUsed, mem_total_mb: memTotal, temp_c: 44,
				cpu_model: 'Intel N100 (Demo)', cpu_cores: 4, openwrt_ver: '25.12.7', kernel: '6.12.112',
				uptime_s: now - BOOT_TS, uptime_sec: now - BOOT_TS,
				wan_dev: 'pppoe-wan', wan_phys: 'eth1', wan_up: true, wan_ip: '203.0.113.42',
				wan_loc: { country: 'CN', province: '上海', city: '上海', isp: 'China Telecom', cc: 'CN' },
				wan_isp: 'China Telecom', wan_latency_ms: wp.cn_ms,
				wan_latency: { cn_ms: wp.cn_ms, intl_ms: wp.proxy_ms, dns_ms: wp.dns_ms },
				lan_dev: 'br-lan', lan_phys: 'eth0', lan_ip: '192.168.10.1', dnssec_proxy: true,
				services: [
					{ id: 'honk', ok: true, installed: true, optional: true },
					{ id: 'qosmate', ok: true, installed: true, optional: true },
					{ id: 'wghome', ok: true, installed: true, optional: true },
					{ id: 'lucky', ok: true, installed: true, optional: true },
					{ id: 'dnsmasq', ok: true, installed: true, optional: false }
				]
			}
		};
	}

	function buildDashboard() {
		return {
			success: true, running: true,
			devices_total: DEVICES.length,
			devices_online: DEVICES.filter(function (d) { return d.online; }).length,
			devices_blocked: DEVICES.filter(function (d) { return d.blocked; }).length,
			ips_blocked: 142, ips_auto: 18,
			logins_ok_today: 8, logins_fail_today: 26, logins_fail_24h: 34, arp_24h: 4,
			schedules: 1, schedules_active: 0, groups: GROUPS.length, ports: 2, channels: 2,
			auto_enabled: true, threshold: 5, window: 600, ttl: 86400,
			health_ok: true, health_failing: [], trusted: DEVICES.length, pending: 0,
			panic_on: false, ipv6_on: true,
			adblock_feature: true, adblock_enabled: true, adblock_count: 113068,
			proxy_active: true
		};
	}

	function splitInt(total, weights) {
		var t = Math.max(0, Math.round(Number(total) || 0));
		var wSum = 0, maxIdx = 0, maxW = -1;
		for (var i = 0; i < weights.length; i++) {
			var w = Math.max(0, Number(weights[i]) || 0);
			wSum += w;
			if (w > maxW) { maxW = w; maxIdx = i; }
		}
		var out = [], used = 0;
		for (var j = 0; j < weights.length; j++) {
			var v = wSum > 0 ? Math.floor(t * (Math.max(0, Number(weights[j]) || 0) / wSum)) : 0;
			out.push(v); used += v;
		}
		if (weights.length) out[maxIdx] += (t - used);
		return out;
	}

	function buildDevices(targetSum, targetCur) {
		var cur = targetCur || tickRing();
		var sum = targetSum;
		if (!sum) {
			var todayStart = Math.floor(new Date().setHours(0, 0, 0, 0) / 1000);
			sum = sumBuckets(buildDayBuckets(todayStart, new Date().getHours()));
		}
		var rng = makeRng(Math.floor(cur.ts / 2));
		var wDirDn = [], wDirUp = [], wPrxDn = [], wPrxUp = [];
		var wDD = [], wDU = [], wPD = [], wPU = [], connsArr = [];
		for (var i = 0; i < DEVICES.length; i++) {
			var d = DEVICES[i], jit = d.online ? (0.86 + rng() * 0.28) : 0;
			wDirDn.push(d.online ? d.d_dn * jit : 0);
			wDirUp.push(d.online ? d.d_up * jit : 0);
			wPrxDn.push(d.online ? d.p_dn * jit : 0);
			wPrxUp.push(d.online ? d.p_up * jit : 0);
			wDD.push(d.direct * 0.85);
			wDU.push(d.direct * 0.15);
			wPD.push(d.proxy * 0.88);
			wPU.push(d.proxy * 0.12);
			connsArr.push(d.online ? (d.host === 'Home-NAS' ? 34 : (d.host === 'Studio-MacBook' ? 42 : (d.host === 'Apple-TV-4K' ? 22 : (d.host === 'iPhone-16-Pro' ? 26 : (d.host === 'PS5-Console' ? 18 : 8))))) : 0);
		}
		var ddb = splitInt(cur.dd, wDirDn), dub = splitInt(cur.du, wDirUp);
		var pdb = splitInt(cur.pd, wPrxDn), pub = splitInt(cur.pu, wPrxUp);
		var ddT = splitInt(sum.dd, wDD), duT = splitInt(sum.du, wDU);
		var pdT = splitInt(sum.pd, wPD), puT = splitInt(sum.pu, wPU);
		var ctTotal = connsArr.reduce(function (s, v) { return s + v; }, 0);
		return {
			success: true, running: true, ct_count: ctTotal, ct_max: 65536,
			devices: DEVICES.map(function (d, idx) {
				var dir = ddT[idx] + duT[idx], prx = pdT[idx] + puT[idx];
				return {
					mac: d.mac, ip: d.ip, host: d.host, name: d.host, vendor: d.vendor,
					device_type: d.device_type, icon: d.icon, group: d.group,
					online: d.online, trusted: d.trusted, blocked: d.blocked, block_source: d.block_source || '',
					is_new: false, conns: connsArr[idx],
					direct: dir, proxy: prx, total: dir + prx,
					direct_dn: ddT[idx], direct_up: duT[idx],
					proxy_dn: pdT[idx], proxy_up: puT[idx],
					direct_dn_bps: ddb[idx], direct_up_bps: dub[idx], proxy_dn_bps: pdb[idx], proxy_up_bps: pub[idx],
					dn_bps: ddb[idx] + pdb[idx], up_bps: dub[idx] + pub[idx]
				};
			})
		};
	}

	function buildTrafficLive(p) {
		var cur = tickRing(), range = String(p.range || 'today');
		var daily = buildDailyHistory(30);
		var todayStart = Math.floor(new Date().setHours(0, 0, 0, 0) / 1000);
		var series = [], devScale = 1;
		if (range === 'yesterday') {
			series = buildDayBuckets(todayStart - 86400, 23);
			devScale = 0.96;
		} else if (range === '7d') {
			series = daily.slice(0, 7).reverse().map(function (d) { return { label: d.day.slice(5), key: d.day, ts: d.ts, dd: d.dd, du: d.du, pd: d.pd, pu: d.pu }; });
			devScale = 6.6;
		} else if (range === 'this_week') {
			var wday = new Date().getDay();
			var isoW = wday === 0 ? 7 : wday;
			series = daily.slice(0, isoW).reverse().map(function (d) { return { label: d.day.slice(5), key: d.day, ts: d.ts, dd: d.dd, du: d.du, pd: d.pd, pu: d.pu }; });
			devScale = Math.max(1, isoW);
		} else if (range === 'this_month') {
			var mday = Math.min(daily.length, new Date().getDate());
			series = daily.slice(0, Math.max(1, mday)).reverse().map(function (d) { return { label: d.day.slice(5), key: d.day, ts: d.ts, dd: d.dd, du: d.du, pd: d.pd, pu: d.pu }; });
			devScale = Math.max(1, mday);
		} else if (range === '30d' || range === 'all') {
			series = daily.slice().reverse().map(function (d) { return { label: d.day.slice(5), key: d.day, ts: d.ts, dd: d.dd, du: d.du, pd: d.pd, pu: d.pu }; });
			devScale = range === 'all' ? 30 : 27.4;
		} else if (range === 'day' && p.day) {
			var dp = String(p.day).split('-');
			var dts = dp.length === 3 ? Math.floor(new Date(Number(dp[0]), Number(dp[1]) - 1, Number(dp[2])).getTime() / 1000) : todayStart;
			series = buildDayBuckets(dts, dts >= todayStart ? new Date().getHours() : 23);
			devScale = 0.92;
		} else if (range === 'custom' && (p.start_ts && p.end_ts || p.start_at || p.end_at)) {
			var parseDemoBound = function (raw, isEnd) {
				var s = String(raw || '').trim();
				var m = /^(\d{4})-(\d{2})-(\d{2})(?:\s+(\d{2}))?$/.exec(s);
				if (!m) return 0;
				var hr = m[4] != null ? Number(m[4]) : (isEnd ? 23 : 0);
				var mn = (m[4] != null && isEnd) ? 59 : (isEnd ? 59 : 0);
				return Math.floor(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), hr, mn, isEnd ? 59 : 0).getTime() / 1000);
			};
			var st = p.start_ts ? Number(p.start_ts) : parseDemoBound(p.start_at || p.end_at, false);
			var et = p.end_ts ? Number(p.end_ts) : parseDemoBound(p.end_at || p.start_at, true);
			if (!st || !et) { st = todayStart; et = NOW(); }
			if (st > et) { var tmp = st; st = et; et = tmp; }
			if (et - st <= 86400 * 2) {
				var base = Math.floor(st / 3600) * 3600;
				for (var t = base; t <= et; t += 3600) {
					var r = rateAt(t + 1800), m = 3600 * 0.28;
					series.push({ ts: t, label: fmtHM(t), key: fmtYmdTs(t) + ' ' + pad2(new Date(t * 1000).getHours()), dd: Math.round(r.dd * m), du: Math.round(r.du * m), pd: Math.round(r.pd * m), pu: Math.round(r.pu * m) });
				}
			} else {
				var d0 = Math.floor(st / 86400) * 86400;
				for (var dt = d0; dt <= et; dt += 86400) {
					var sm = sumBuckets(buildDayBuckets(dt, 23));
					series.push({ ts: dt, label: fmtYmdTs(dt).slice(5), key: fmtYmdTs(dt), dd: sm.dd, du: sm.du, pd: sm.pd, pu: sm.pu });
				}
			}
			devScale = Math.max(0.4, (et - st) / 86400);
		} else {
			series = buildDayBuckets(todayStart, new Date().getHours());
		}
		var sum = sumBuckets(series);
		var totDirect = sum.dd + sum.du, totProxy = sum.pd + sum.pu;
		var devPack = buildDevices(sum, cur);
		return {
			success: true, running: true, range: range, proxy_active: true,
			summary: {
				ts: cur.ts,
				direct_dn: sum.dd, direct_up: sum.du, proxy_dn: sum.pd, proxy_up: sum.pu,
				direct_dn_bps: cur.dd, direct_up_bps: cur.du, proxy_dn_bps: cur.pd, proxy_up_bps: cur.pu,
				dn_bps: cur.dd + cur.pd, up_bps: cur.du + cur.pu,
				ct_count: devPack.ct_count, ct_max: devPack.ct_max
			},
			current: cur, now: cur,
			totals: { direct_dn: sum.dd, direct_up: sum.du, proxy_dn: sum.pd, proxy_up: sum.pu, direct: totDirect, proxy: totProxy, total: totDirect + totProxy },
			devices: devPack.devices,
			series: series, daily: daily, points: RING.slice(-90), ring: RING.slice()
		};
	}

	function buildTrafficSeries(p) {
		var now = NOW(), span = String(p.span || '1h'), maxPts = Math.min(200, Math.max(30, Number(p.max_points) || 120));
		var endTs = Number(p.end_ts) || now, startTs = Number(p.start_ts) || 0, res = '1m', step = 60;
		if (!startTs) {
			if (span === '3m') { startTs = endTs - 180; res = '1s'; step = 1; }
			else if (span === '1h') { startTs = endTs - 3600; res = '1m'; step = 60; }
			else if (span === '24h') { startTs = endTs - 86400; res = '15m'; step = 900; }
			else if (span === '7d') { startTs = endTs - 86400 * 7; res = '1h'; step = 3600; }
			else if (span === '30d' || span === 'all') { startTs = endTs - 86400 * 30; res = '6h'; step = 21600; }
			else { startTs = endTs - 3600; res = '1m'; step = 60; }
		} else {
			var dur = Math.max(60, endTs - startTs);
			step = Math.max(1, Math.ceil(dur / maxPts));
			res = step <= 2 ? '1s' : (step <= 120 ? '1m' : (step <= 3600 ? '1h' : '1d'));
		}
		step = Math.max(step, Math.ceil((endTs - startTs) / maxPts));
		var points = [], peak = 0, tot = { dd: 0, du: 0, pd: 0, pu: 0 };
		for (var ts = Math.floor(startTs / step) * step; ts <= endTs; ts += step) {
			var r = rateAt(ts);
			var pt = { ts: ts, dd: Math.round(r.dd * step), du: Math.round(r.du * step), pd: Math.round(r.pd * step), pu: Math.round(r.pu * step) };
			tot.dd += pt.dd; tot.du += pt.du; tot.pd += pt.pd; tot.pu += pt.pu;
			var bps = (pt.dd + pt.pd) / step; if (bps > peak) peak = bps;
			points.push(pt);
		}
		return {
			success: true, running: true, span: span, resolution: res, step_sec: step,
			start_ts: startTs, end_ts: endTs, min_ts: now - 86400 * 30, max_ts: now,
			peak_bps: Math.round(peak), totals: tot, points: points
		};
	}

	function buildProxyMap() {
		var regionMap = {}, regions = [];
		PROXY_NODES.forEach(function (n) {
			var rg = regionMap[n.cc];
			var hosts = n.active_flows ? [
				{ host: 'rr1.example-video.net', domain: 'rr1.example-video.net', bytes: Math.round(n.bytes_total * 0.44) },
				{ host: 'api.github.example.com', domain: 'api.github.example.com', bytes: Math.round(n.bytes_total * 0.26) },
				{ host: 'chatgpt.example.com', domain: 'chatgpt.example.com', bytes: Math.round(n.bytes_total * 0.16) }
			] : [];
			if (!rg) {
				rg = regionMap[n.cc] = { cc: n.cc, name: n.country, lat: n.lat, lon: n.lon, node_count: 0, active_flows: 0, min_latency_ms: n.rtt_ms, min_rtt_ms: n.rtt_ms, total_bytes: 0, bytes_total: 0, top_hosts: hosts, top_domains: hosts, members: [] };
				regions.push(rg);
			}
			rg.node_count++; rg.active_flows += n.active_flows;
			rg.min_latency_ms = Math.min(rg.min_latency_ms, n.rtt_ms); rg.min_rtt_ms = rg.min_latency_ms;
			rg.total_bytes += n.bytes_total; rg.bytes_total = rg.total_bytes; rg.members.push(n);
		});
		return {
			success: true, running: true, engine: 'honk', engine_label: 'Honk', proxy_mode: 'honk',
			proxy_active: true, active_proxy_flows: 57, active_direct_flows: 22,
			total_proxy_bytes: PROXY_NODES.reduce(function (s, n) { return s + n.bytes_total; }, 0),
			hub: { cc: 'CN', name: 'Shanghai', lat: 31.23, lon: 121.47 },
			egress_nodes: PROXY_NODES, egress_regions: regions, nodes: PROXY_NODES, regions: regions,
			group_now: { Final: 'Singapore 01', Video: 'Singapore 01', Dev: 'Tokyo 01', AI: 'Los Angeles 01', Social: 'Hong Kong 01' },
			direct_egress: { active_flows: 22, cn_ms: 14, regions: [{ cc: 'CN', name: '中国大陆', active_flows: 22, sample_hosts: ['cdn.example.cn', 'updates.example-apple.cn', 'res.wx.example.cn'] }] },
			ingresses: [{ id: 'wg-home', name: 'wg-home', kind: 'wireguard', active_flows: 3, bytes: 184000000 }],
			trusted_proxies: [{ ip: '192.168.10.2', name: 'Lucky' }]
		};
	}

	function buildWanPulse() {
		var now = NOW(), samples = [];
		for (var i = 59; i >= 0; i--) samples.push(wanAt(now - i * 15));
		var latest = samples[samples.length - 1];
		return {
			success: true, running: true, wan_up: true, proxy_active: true, proxy_label: 'Honk', qosmate: true,
			wan_target: '203.0.113.1', wan_target_label: 'Telecom CN', dns_target: '203.0.113.53', proxy_target: 'Singapore 01',
			loss_pct: latest.cn_loss ? 1.7 : 0, jitter_ms: 2.8,
			latest: latest, current: latest, samples: samples, points: samples, grade: latest.cn_loss ? 'warn' : 'ok', wan_ip: '203.0.113.42'
		};
	}

	function buildWanPulseSeries(p) {
		var now = NOW(), span = String(p.span || '24h'), maxPts = Math.min(180, Number(p.max_points) || 120);
		var endTs = Number(p.end_ts) || now, startTs = Number(p.start_ts) || 0;
		if (!startTs) {
			if (span === '1h') startTs = endTs - 3600;
			else if (span === '24h') startTs = endTs - 86400;
			else if (span === '7d') startTs = endTs - 86400 * 7;
			else startTs = endTs - 86400 * 14;
		}
		var step = Math.max(15, Math.ceil((endTs - startTs) / maxPts)), res = step <= 60 ? '1m' : (step <= 3600 ? '1h' : '1d');
		var points = [], cnSum = 0;
		for (var ts = startTs; ts <= endTs; ts += step) {
			var wp = wanAt(ts); cnSum += wp.cn_ms; points.push(wp);
		}
		return {
			success: true, running: true, span: span, resolution: res, step_sec: step,
			start_ts: startTs, end_ts: endTs, proxy_active: true,
			summary: { count: points.length, cn_avg: points.length ? Math.round((cnSum / points.length) * 10) / 10 : 0 },
			points: points, samples: points
		};
	}

	function buildDeviceTimeline() {
		var now = NOW(), evs = [], rng = makeRng(Math.floor(now / 3600));
		var pairs = [
			[0, 'online', 420, 14400], [1, 'online', 1240, 28200], [5, 'offline', 1900, 5400],
			[4, 'online', 3480, 19800], [1, 'offline', 6120, 2100], [0, 'online', 9240, 32400],
			[5, 'online', 12800, 7200], [4, 'offline', 16400, 10800], [1, 'online', 21000, 4800],
			[0, 'offline', 28400, 24600], [5, 'offline', 34200, 18000], [1, 'offline', 41600, 14200],
			[4, 'online', 48800, 9600], [0, 'online', 54000, 12800], [5, 'online', 61200, 4400],
			[1, 'online', 68400, 28800], [4, 'offline', 74200, 15200], [0, 'offline', 82800, 21600]
		];
		pairs.forEach(function (it) {
			var d = DEVICES[it[0]];
			evs.push({ ts: now - it[2] - Math.round(rng() * 180), mac: d.mac, ip: d.ip, name: d.host, host: d.host, vendor: d.vendor, kind: it[1], duration_s: it[3] });
		});
		evs.sort(function (a, b) { return b.ts - a.ts; });
		return {
			success: true, running: true, ts: now,
			summary: { total_devices: DEVICES.length, online_devices: DEVICES.filter(function (d) { return d.online; }).length },
			devices: DEVICES.map(function (d) { return { mac: d.mac, ip: d.ip, host: d.host, name: d.host, vendor: d.vendor, icon: d.icon, online: d.online, always_online: d.always_online }; }),
			events: evs
		};
	}

	function matchFlowProto(network, dport, filter) {
		var f = String(filter || '').trim().toLowerCase();
		if (!f || f === 'all') return true;
		var net = String(network || '').trim().toLowerCase();
		var port = Number(dport) || 0;
		if (f === 'quic') return net === 'udp' && port === 443;
		return net === f;
	}

	function makeFlowRow(rng, dev, app, idx, ts) {
		var meta = APP_HOSTS[app.name] || APP_HOSTS.YouTube;
		var h = meta.hosts[Math.floor(rng() * meta.hosts.length)];
		var isDirect = app.mode === 'direct' || (h[0].indexOf('.cn') !== -1);
		var isFinal = !isDirect && (idx % 9 === 0);
		var net = 'tcp', dport = 443;
		if (idx % 13 === 11) {
			net = 'icmp';
			dport = 0;
		} else if ((app.name === 'YouTube' || app.name === 'Google' || app.name === 'Bilibili' || app.name === 'Netflix') && (idx % 3 === 0 || rng() > 0.62)) {
			// QUIC rides over UDP/443
			net = 'udp';
			dport = 443;
		} else if ((app.name === 'Steam' || app.name === 'Zoom') && (idx % 2 === 1 || rng() > 0.45)) {
			net = 'udp';
			dport = app.name === 'Zoom' ? 8801 : 3478;
		}
		var dnBps = dev.online ? Math.round((85000 + rng() * (app.name === 'YouTube' || app.name === 'Netflix' ? 5200000 : 1200000))) : 0;
		var upBps = dev.online ? Math.round(dnBps * (0.06 + rng() * 0.22)) : 0;
		var bytes = Math.round((dnBps + upBps) * (18 + rng() * 95) + 420000);
		var geoMap = { 'Singapore 01': ['新加坡', 'SG'], 'Singapore 02': ['新加坡', 'SG'], 'Tokyo 01': ['日本', 'JP'], 'Tokyo 02': ['日本', 'JP'], 'Hong Kong 01': ['中国香港', 'HK'], 'Los Angeles 01': ['美国', 'US'] };
		var g = isDirect ? ['中国上海', 'CN'] : (geoMap[meta.node] || ['新加坡', 'SG']);
		return {
			src_ip: dev.ip, src_port: 36000 + Math.floor(rng() * 24000), dev_name: dev.host,
			domain: h[0] === h[1][0] ? '' : h[0], dst_ip: h[1][0], dst_port: dport,
			dst_geo: g[0], dst_cc: g[1], network: net,
			app: app.name, app_class: meta.cls,
			is_direct: isDirect, is_final: isFinal,
			outbound: isFinal ? 'Final' : (isDirect ? 'direct' : meta.group),
			node: isDirect ? '' : (isFinal ? 'Singapore 01' : meta.node),
			dn_bps: dnBps, up_bps: upBps,
			dn: Math.round(bytes * 0.86), up: Math.round(bytes * 0.14), bytes: bytes,
			ts: ts || NOW()
		};
	}

	function buildLiveFlows(p) {
		var rng = makeRng(Math.floor(NOW() / 4));
		var list = [];
		var combos = [
			[2, 'YouTube'], [2, 'Netflix'], [0, 'GitHub'], [0, 'ChatGPT'], [0, 'Google'],
			[0, 'Docker'], [0, 'Zoom'], [1, '微信'], [1, 'Bilibili'], [1, 'Spotify'],
			[1, 'Apple'], [4, 'Steam'], [4, 'Apple'], [3, 'Apple'], [3, 'Docker'],
			[6, 'Apple'], [0, 'YouTube'], [2, 'Apple'], [1, 'Google'], [0, '微信'],
			[0, 'Steam'], [1, 'Zoom'], [2, 'Bilibili'], [3, 'GitHub'], [4, 'YouTube'],
			[0, 'Google'], [1, 'YouTube'], [2, 'Google'], [3, 'Apple'], [4, 'Steam'],
			[0, 'Bilibili'], [1, 'Apple']
		];
		combos.forEach(function (c, i) { list.push(makeFlowRow(rng, DEVICES[c[0]], findApp(c[1]), i, NOW())); });
		var mode = String((p && p.mode) || 'all').toLowerCase(), filterIp = String((p && p.ip) || ''), proto = String((p && p.proto) || '').toLowerCase();
		list = list.filter(function (f) {
			if (filterIp && f.src_ip !== filterIp) return false;
			if (mode === 'proxy') { if (f.is_direct || f.is_final) return false; }
			else if (mode === 'direct') { if (!f.is_direct) return false; }
			else if (mode === 'final') { if (!f.is_final) return false; }
			if (!matchFlowProto(f.network, f.dst_port, proto)) return false;
			return true;
		});
		var lim = Number((p && p.limit) || 20);
		return { success: true, running: true, mode: 'split', engine_label: 'Honk', flows: list.slice(0, Math.max(5, Math.min(60, lim))) };
	}

	function buildTagView() {
		return {
			success: true, running: true, iface: 'pppoe-wan',
			classes: [
				{ cls: '1:11', name: 'EF/CS5', bytes: 248200000, packets: 1120400 },
				{ cls: '1:12', name: 'CS4/AF41', bytes: 142600000, packets: 318200 },
				{ cls: '1:13', name: 'CS0', bytes: 3280000000, packets: 4180000 },
				{ cls: '1:14', name: 'AF11/CS2', bytes: 420000000, packets: 540000 },
				{ cls: '1:15', name: 'CS1', bytes: 684000000, packets: 492000 }
			],
			marked_total: 10,
			marked_flows: [
				{ dscp_name: 'ef', proto: 'udp', src: '192.168.10.31', dst: '203.0.113.99', dport: 3074, geo: '中国上海', cc: 'CN', bytes: 6410000 },
				{ dscp_name: 'cs5', proto: 'udp', src: '192.168.10.31', dst: '203.0.113.49', dport: 27015, domain: 'relay.steam.example.cn', geo: '中国浙江', cc: 'CN', bytes: 2820000 },
				{ dscp_name: 'cs4', proto: 'udp', src: '192.168.10.11', dst: '198.51.100.77', dport: 8801, domain: 'meet.zoom.example.cn', geo: '中国北京', cc: 'CN', bytes: 4120000 },
				{ dscp_name: 'af41', proto: 'udp', src: '192.168.10.11', dst: '203.0.113.15', dport: 3478, geo: '中国广东', cc: 'CN', bytes: 1840000 },
				{ dscp_name: 'af11', proto: 'tcp', src: '192.168.10.20', dst: '203.0.113.10', dport: 443, domain: 'upos-sz.example-bili.cn', geo: '中国上海', cc: 'CN', bytes: 9420000 },
				{ dscp_name: 'cs2', proto: 'tcp', src: '192.168.10.12', dst: '203.0.113.34', dport: 443, domain: 'updates.example-apple.cn', geo: '中国北京', cc: 'CN', bytes: 5180000 },
				{ dscp_name: 'cs1', proto: 'tcp', src: '192.168.10.25', dst: '198.51.100.88', dport: 22, geo: '德国', cc: 'DE', bytes: 1980000 },
				{ dscp_name: 'ef', proto: 'udp', src: '192.168.10.12', dst: '203.0.113.88', dport: 16285, domain: 'res.wx.example.cn', geo: '中国广东', cc: 'CN', bytes: 1420000 },
				{ dscp_name: 'af41', proto: 'udp', src: '192.168.10.20', dst: '203.0.113.35', dport: 5900, domain: 'icloud.example.cn', geo: '中国上海', cc: 'CN', bytes: 980000 },
				{ dscp_name: 'cs1', proto: 'tcp', src: '192.168.10.25', dst: '198.51.100.110', dport: 443, domain: 'registry.example-docker.io', geo: '日本', cc: 'JP', bytes: 3240000 }
			],
			rules: QOS_RULES
		};
	}

	function buildDomainHits(p) {
		var now = NOW(), rng = String((p && p.range) || '24h');
		var mult = rng === '1h' ? 0.08 : (rng === '7d' ? 6.4 : (rng === '30d' ? 24.5 : (rng === 'all' ? 38.0 : 1.0)));
		var nBuckets = rng === '1h' ? 12 : (rng === '7d' ? 28 : (rng === '30d' ? 30 : 24));
		var stepSec = rng === '1h' ? 300 : (rng === '7d' ? 21600 : (rng === '30d' ? 86400 : 3600));
		var series = [];
		for (var i = nBuckets - 1; i >= 0; i--) {
			var ts = now - i * stepSec;
			var r = makeRng(Math.floor(ts / stepSec));
			series.push({ ts: ts, count: Math.max(4, Math.round((78 * diurnal(new Date(ts * 1000).getHours()) + r() * 44) * (stepSec / 3600))) });
		}
		var topDomains = BLOCKED_DOMAIN_DB.slice(0, 15).map(function (b, idx) {
			return { domain: b[0], count: Math.max(1, Math.round(b[1] * mult)), source: b[2], feed: b[3], feed_name: b[4], blocked_by: b[4], last_ts: now - idx * 42 - 9 };
		});
		var hitTotal = topDomains.reduce(function (s, x) { return s + x.count; }, 0);
		var hits = [];
		for (var hi = 0; hi < 24; hi++) {
			var b = BLOCKED_DOMAIN_DB[hi % BLOCKED_DOMAIN_DB.length];
			var dev = DEVICES[hi % 6];
			hits.push({ ts: now - hi * 58 - 7, domain: b[0], ip: dev.ip, name: dev.host, source: b[2], feed: b[3], feed_name: b[4], blocked_by: b[4] });
		}
		return {
			success: true, running: true, enabled: true, feature_enabled: true,
			dnssec_proxy: true, dns_learn_active: true, learned_count: 148,
			domain_log: true, retention_days: 30,
			count: hitTotal, hit_count: hitTotal, range: rng,
			samples: DNS_SAMPLES_BASE.map(function (s, idx) { return { host: s[0], ip: s[1], geo: s[2], cc: s[3], app: s[4], ts: now - idx * 48 - 11 }; }),
			top_domains: topDomains, hits: hits,
			top_clients: [
				{ ip: '192.168.10.11', name: 'Studio-MacBook', count: Math.round(2840 * mult) },
				{ ip: '192.168.10.12', name: 'iPhone-16-Pro', count: Math.round(1920 * mult) },
				{ ip: '192.168.10.20', name: 'Apple-TV-4K', count: Math.round(1240 * mult) },
				{ ip: '192.168.10.31', name: 'PS5-Console', count: Math.round(640 * mult) },
				{ ip: '192.168.10.25', name: 'Home-NAS', count: Math.round(420 * mult) }
			],
			series: series
		};
	}

	function buildIngressRadar() {
		var now = NOW(), ccCount = {};
		var recentBlocks = ATTACK_POOL.map(function (a, i) {
			ccCount[a[1]] = (ccCount[a[1]] || 0) + a[6];
			return { ip: a[0], cc: a[1], geo: a[2], note: a[3], user: a[4], source: a[5], drop_packets: a[6], ts: now - i * 1940 - 180, expires: a[5] === 'auto' ? now + 86400 - i * 1200 : 0 };
		});
		var countries = Object.keys(ccCount).map(function (cc) { return { cc: cc, count: ccCount[cc] }; }).sort(function (a, b) { return b.count - a.count; });
		return {
			success: true, running: true, realip_ok: true,
			pending: [], countries: countries, recent_blocks: recentBlocks,
			active_blocks: recentBlocks.length, feed_rules: 126, fail_24h: 34, auto_24h: 14,
			blocked_count: 142, pending_count: 0, items: recentBlocks
		};
	}

	function buildLogList(p) {
		var now = NOW(), lim = Number((p && p.limit) || 25), entries = [];
		for (var i = 0; i < 30; i++) {
			var isOk = (i % 4 === 1);
			if (isOk) {
				var dev = DEVICES[i % 2];
				entries.push({ ts: now - i * 2400 - 180, kind: (i % 8 === 1 ? 'luci' : 'ssh'), result: 'success', ip: dev.ip, geo: '局域网', cc: '', user: 'root', detail: 'pubkey auth accepted' });
			} else {
				var a = ATTACK_POOL[i % ATTACK_POOL.length];
				entries.push({ ts: now - i * 1820 - 95, kind: (i % 5 === 0 ? 'luci' : 'ssh'), result: 'failure', ip: a[0], geo: a[2], cc: a[1], user: a[4] || 'root', detail: a[3] });
			}
		}
		return { success: true, running: true, entries: entries.slice(0, lim), logs: entries.slice(0, lim), total: entries.length };
	}

	function buildEvLogList(p) {
		var now = NOW();
		var templates = [
			['info', 'honk', 'Reloaded route table with 12 auto-direct members.'],
			['info', 'autodirect', 'Probed 6 fallback candidates; 2 reachable directly.'],
			['warn', 'guard', 'Auto-blocked 198.51.100.200 (SSH brute force, 5 fails/10m).'],
			['info', 'feeds', 'Synced Anti-AD (CN): 112,201 domains (unchanged handle).'],
			['info', 'dns_learn', 'Learned domestic CDN 203.0.113.10 for Bilibili.'],
			['info', 'presence', 'iPhone-16-Pro joined LAN (192.168.10.12).'],
			['warn', 'guard', 'Auto-blocked 203.0.113.214 (port scan on WAN).'],
			['info', 'qosmate', 'HFSC 5-tier queue healthy on pppoe-wan (0 drops).'],
			['info', 'presence', 'iPad-Air left LAN after 1h 30m session.'],
			['info', 'feeds', 'Synced AWAvenue CN Ads: 867 domains.'],
			['info', 'wg', 'Peer Demo-Laptop handshake refreshed (10.66.0.2).'],
			['warn', 'wan_pulse', 'Brief international RTT spike (118 ms) recovered in 30s.']
		];
		var all = [];
		for (var i = 0; i < 36; i++) {
			var t = templates[i % templates.length];
			all.push({ ts: now - i * 420 - 30, level: t[0], source: t[1], msg: t[2], message: t[2] });
		}
		var lvl = String((p && p.level) || '').toLowerCase(), src = String((p && p.source) || '').toLowerCase(), q = String((p && p.q) || '').toLowerCase();
		var filtered = all.filter(function (e) {
			if (lvl && lvl !== 'all' && e.level !== lvl) return false;
			if (src && src !== 'all' && e.source !== src) return false;
			if (q && (e.msg + ' ' + e.source).toLowerCase().indexOf(q) === -1) return false;
			return true;
		});
		var counts = { all: all.length, error: 0, warn: all.filter(function (e) { return e.level === 'warn'; }).length, info: all.filter(function (e) { return e.level === 'info'; }).length, debug: 0 };
		var sources = {};
		all.forEach(function (e) { sources[e.source] = (sources[e.source] || 0) + 1; });
		return { success: true, running: true, entries: filtered.slice(0, Number((p && p.limit) || 200)), events: filtered.slice(0, Number((p && p.limit) || 200)), counts: counts, sources: sources, total: all.length, debug: false };
	}

	function buildDevApps(p) {
		var dev = findDev(p.ip, p.mac), now = NOW(), range = String(p.range || 'today');
		var rScale = range === '7d' ? 6.4 : (range === 'custom' ? 3.2 : 1.0);
		var subset = [APPS[0], APPS[1], APPS[3], APPS[5], APPS[7], APPS[8]].map(function (a, idx) {
			var scale = [0.34, 0.24, 0.16, 0.12, 0.08, 0.06][idx];
			var base = Math.round(((dev.direct + dev.proxy) * scale * rScale) || (a.bytes * 0.15 * rScale));
			var isP = a.mode === 'proxy', dn = Math.round(base * 0.86), up = base - dn;
			return {
				name: a.name, class: a.class, bytes: base, mins: Math.round((18 + (5 - idx) * 14) * (range === '7d' ? 4.8 : 1)),
				dn_bytes: dn, up_bytes: up, dd: isP ? 0 : dn, du: isP ? 0 : up, pd: isP ? dn : 0, pu: isP ? up : 0,
				hits: Math.round(a.hits * 0.4 * rScale), active: idx < 2 && dev.online,
				last_ts: now - idx * 140, blocked: false, dscp: (dev.ip === '192.168.10.31' && idx === 0) ? 'ef' : ''
			};
		});
		var hours = [], curH = new Date().getHours();
		for (var h = 0; h < 24; h++) {
			var active = h <= curH && (diurnal(h) > 0.22 || dev.always_online);
			var f = active ? diurnal(h) : 0;
			var hApps = active ? subset.slice(0, (h % 3) + 2).map(function (a, i) {
				var b = Math.round((a.bytes / 18) * f * (i === 0 ? 1 : 0.55));
				return { name: a.name, bytes: b, mins: Math.max(1, Math.round(f * (12 - i * 3))), dn_bytes: Math.round(b * 0.85), up_bytes: Math.round(b * 0.15) };
			}) : [];
			var tb = hApps.reduce(function (s, x) { return s + x.bytes; }, 0);
			var tm = hApps.reduce(function (s, x) { return s + x.mins; }, 0);
			hours.push({ hour: pad2(h), total_bytes: tb, total_mins: tm, total_dn_bytes: Math.round(tb * 0.85), total_up_bytes: Math.round(tb * 0.15), apps: hApps });
		}
		var totB = subset.reduce(function (s, x) { return s + x.bytes; }, 0);
		var totM = subset.reduce(function (s, x) { return s + x.mins; }, 0);
		return {
			success: true, running: true, ip: dev.ip, mac: dev.mac, range: range,
			total_bytes: totB, total_mins: totM, total_dn_bytes: Math.round(totB * 0.86), total_up_bytes: Math.round(totB * 0.14),
			active_now: dev.online ? [subset[0].name, subset[1].name] : [], apps: subset, hours: hours
		};
	}

	function buildAppEndpoints(p) {
		var app = findApp(p.app), meta = APP_HOSTS[app.name] || APP_HOSTS.YouTube;
		var now = NOW(), filterIp = p.ip || '', isP = app.mode === 'proxy';
		var devList = DEVICES.slice(0, 5).filter(function (d) { return !filterIp || d.ip === filterIp; });
		if (!devList.length) devList = [findDev(filterIp, p.mac)];
		var devs = devList.map(function (d, idx) {
			var b = Math.round(app.bytes * [0.46, 0.24, 0.15, 0.10, 0.05][idx % 5]);
			var dn = Math.round(b * 0.86), up = b - dn;
			return {
				ip: d.ip, mac: d.mac, name: d.host, vendor: d.vendor, bytes: b,
				dn_bytes: dn, up_bytes: up, dd: isP ? 0 : dn, du: isP ? 0 : up, pd: isP ? dn : 0, pu: isP ? up : 0,
				direct_bytes: isP ? 0 : b, proxy_bytes: isP ? b : 0,
				dn_bps: d.online && idx < 2 ? Math.round(d.p_dn * 0.45 + d.d_dn * 0.35) : 0,
				up_bps: d.online && idx < 2 ? Math.round(d.p_up * 0.4 + d.d_up * 0.3) : 0,
				endpoints_count: meta.hosts.length, active: d.online && idx < 2, last_ts: now - idx * 65
			};
		});
		var totB = devs.reduce(function (s, d) { return s + d.bytes; }, 0);
		var eps = meta.hosts.map(function (h, idx) {
			var b = Math.round(totB * h[2]), dn = Math.round(b * 0.87), up = b - dn;
			var hostP = h[0].indexOf('.cn') === -1 && isP;
			return {
				key: h[0], host: h[0], ips: h[1], bytes: b, dn_bytes: dn, up_bytes: up,
				dd: hostP ? 0 : dn, du: hostP ? 0 : up, pd: hostP ? dn : 0, pu: hostP ? up : 0,
				direct_bytes: hostP ? 0 : b, proxy_bytes: hostP ? b : 0,
				dn_bps: idx === 0 ? 1240000 : (idx === 1 ? 185000 : 0),
				up_bps: idx === 0 ? 142000 : (idx === 1 ? 28000 : 0),
				outbound: hostP ? (meta.group + ' · ' + meta.node) : 'direct',
				hits: Math.round(app.hits * h[2]), dev_count: Math.max(1, devs.length - idx),
				active: idx < 2, last_ts: now - idx * 32
			};
		});
		return {
			success: true, running: true, app: app.name, app_class: meta.cls,
			total_bytes: totB, direct_bytes: isP ? 0 : totB, proxy_bytes: isP ? totB : 0,
			total_dn_bytes: Math.round(totB * 0.86), total_up_bytes: Math.round(totB * 0.14),
			dn_bps: devs.reduce(function (s, d) { return s + d.dn_bps; }, 0),
			up_bps: devs.reduce(function (s, d) { return s + d.up_bps; }, 0),
			devices: devs, endpoints: eps, sigs: meta.sigs, learned_ips: meta.learned
		};
	}

	function buildDeviceTraffic(p) {
		var dev = findDev(p.ip, p.mac), now = new Date(), curH = now.getHours();
		var avail = [], days = [], hours = [];
		for (var i = 0; i < 14; i++) {
			var dt = new Date(now.getTime() - i * 86400000), ymd = fmtYmd(dt);
			var f = dayFactor(Math.floor(dt.getTime() / 86400000));
			var dd = Math.round(dev.direct * 0.85 * f), du = Math.round(dev.direct * 0.15 * f);
			var pd = Math.round(dev.proxy * 0.88 * f), pu = Math.round(dev.proxy * 0.12 * f);
			avail.push(ymd);
			days.push({ day: ymd, dd: dd, du: du, pd: pd, pu: pu, direct: dd + du, proxy: pd + pu, dn: dd + pd, up: du + pu, total: dd + du + pd + pu });
			if (i === 0) {
				for (var h = 0; h <= curH; h++) {
					var hf = diurnal(h) / Math.max(1, curH * 0.65);
					var hdd = Math.round(dd * hf), hdu = Math.round(du * hf), hpd = Math.round(pd * hf), hpu = Math.round(pu * hf);
					hours.push({ day: ymd, hour: pad2(h), dd: hdd, du: hdu, pd: hpd, pu: hpu, direct: hdd + hdu, proxy: hpd + hpu, dn: hdd + hpd, up: hdu + hpu, total: hdd + hdu + hpd + hpu });
				}
			}
		}
		return { success: true, running: true, ip: dev.ip, today: fmtYmd(now), now_hour: pad2(curH), available_days: avail, days: days, hours: hours };
	}

	/* Timestamp-correlated Time Slice: reflects exact hour diurnal load, WAN latency & flows. */
	function buildSnapshotSlice(p) {
		var now = NOW(), ts = Number(p.ts) || now, winSec = Number(p.window_sec) || 30;
		var age = Math.max(0, now - ts);
		var source = age <= 180 ? 'snapshot_2s' : (age <= 86400 ? 'minute_ring_1m' : 'archive_1m');
		var frameTs = source === 'snapshot_2s' ? Math.floor(ts / 2) * 2 : Math.floor(ts / 60) * 60;
		var rng = makeRng(frameTs);
		var hour = new Date(frameTs * 1000).getHours(), dMult = diurnal(hour);
		var wp = wanAt(frameTs);

		var activePool = hour >= 1 && hour <= 6
			? [[3, ['Apple', 'Docker']], [6, ['Apple']], [7, ['Apple']]]
			: (hour >= 19 || hour <= 0
				? [[2, ['YouTube', 'Netflix', 'Apple']], [0, ['GitHub', 'ChatGPT', 'Apple']], [1, ['微信', 'Bilibili', 'Google']], [4, ['Steam']], [3, ['Apple']]]
				: [[0, ['GitHub', 'ChatGPT', 'Google', 'Zoom']], [1, ['微信', 'Spotify', 'Apple']], [3, ['Apple', 'Docker']], [2, ['YouTube', 'Apple']]]);

		var clients = [], flows = [], dns = [];
		activePool.forEach(function (entry, cIdx) {
			var dev = DEVICES[entry[0]], cApps = [], cDn = 0, cUp = 0, cDir = 0, cPrx = 0, cBytes = 0;
			entry[1].forEach(function (appName, aIdx) {
				var app = findApp(appName), meta = APP_HOSTS[app.name] || APP_HOSTS.YouTube;
				var isPrx = app.mode === 'proxy';
				var dn = Math.round((90000 + rng() * (appName === 'YouTube' || appName === 'Netflix' ? 5400000 : 1200000)) * dMult);
				var up = Math.round(dn * (0.08 + rng() * 0.2));
				var bytes = Math.round((dn + up) * (source === 'snapshot_2s' ? 2 : 60));
				cDn += dn; cUp += up; cBytes += bytes;
				if (isPrx) cPrx += dn + up; else cDir += dn + up;
				cApps.push({ app: app.name, class: meta.cls, dn_bps: dn, up_bps: up, total_bps: dn + up, bytes: bytes, direct_bps: isPrx ? 0 : dn + up, proxy_bps: isPrx ? dn + up : 0, is_direct: !isPrx, is_proxy: isPrx });
				var nSub = rng() > 0.4 ? 2 : 1;
				for (var si = 0; si < nSub; si++) {
					var h = meta.hosts[(aIdx + si) % meta.hosts.length];
					var fDn = Math.round(dn / nSub), fUp = Math.round(up / nSub), fB = Math.round(bytes / nSub);
					var target = h[0] + (appName === 'Steam' ? ':3478' : ':443');
					flows.push({ src_ip: dev.ip, app: app.name, target: target, route: isPrx ? (meta.group + ' · ' + meta.node) : 'direct', is_direct: !isPrx, is_final: false, dn_bps: fDn, up_bps: fUp, bytes: fB });
					if (h[0] !== h[1][0]) {
						dns.push({ domain: h[0], qtype: si === 0 ? 'A' : 'AAAA', status: 'ok', client_name: dev.host, client_ip: dev.ip, ts: Math.min(now, frameTs - Math.floor(rng() * winSec)) });
					}
				}
			});
			clients.push({ ip: dev.ip, name: dev.host, dn_bps: cDn, up_bps: cUp, total_bps: cDn + cUp, direct_bps: cDir, proxy_bps: cPrx, bytes: cBytes, apps: cApps });
			if (cIdx < 3) {
				var blk = BLOCKED_DOMAIN_DB[Math.floor(rng() * BLOCKED_DOMAIN_DB.length)];
				dns.push({ domain: blk[0], qtype: 'A', status: 'blocked', client_name: dev.host, client_ip: dev.ip, ts: Math.min(now, frameTs - Math.floor(rng() * winSec)) });
			}
		});
		if (hour % 3 === 0) dns.push({ domain: 'legacy.internal.test', qtype: 'A', status: 'nxdomain', client_name: 'Home-NAS', client_ip: '192.168.10.25', ts: frameTs - 12 });
		dns.sort(function (a, b) { return b.ts - a.ts; });

		return {
			success: true, running: true, source: source, requested_ts: ts, frame_ts: frameTs, window_sec: winSec,
			retention: { minute_hours: 24, minute_oldest_ts: now - 86400, archive_days: 30, archive_oldest_ts: now - 30 * 86400, snapshot_oldest_ts: now - 180 },
			latency: { wan_ms: wp.cn_ms, dns_ms: wp.dns_ms, proxy_ms: wp.proxy_ms, loss_pct: wp.cn_loss },
			total_clients: clients.length, total_apps: clients.reduce(function (s, c) { return s + c.apps.length; }, 0),
			total_flows: flows.length, total_dns: dns.length, clients: clients, flows: flows, dns: dns
		};
	}

	function buildDnsLog(p) {
		var now = NOW(), all = [];
		for (var i = 0; i < 60; i++) {
			var r = makeRng(9000 + i), dev = DEVICES[Math.floor(r() * 6)];
			var ts = now - i * 48 - 5;
			var roll = r();
			if (roll < 0.28) {
				var b = BLOCKED_DOMAIN_DB[Math.floor(r() * BLOCKED_DOMAIN_DB.length)];
				all.push({ ts: ts, client_name: dev.host, client_ip: dev.ip, domain: b[0], qtype: r() > 0.72 ? 'AAAA' : 'A', status: 'blocked', source: b[2], rcode: 'NXDOMAIN', answers: [] });
			} else if (roll < 0.36) {
				all.push({ ts: ts, client_name: dev.host, client_ip: dev.ip, domain: 'old-nas-' + (i % 5) + '.internal.test', qtype: 'A', status: 'nxdomain', source: 'dnsmasq', rcode: 'NXDOMAIN', answers: [] });
			} else {
				var s = DNS_SAMPLES_BASE[Math.floor(r() * DNS_SAMPLES_BASE.length)];
				var isProxy = r() > 0.45;
				var host = isProxy ? ['rr1.example-video.net', 'api.github.example.com', 'chatgpt.example.com', 'www.google.example.com', 'occ-01.example-nflx.net'][i % 5] : s[0];
				var ans = isProxy ? '198.51.100.' + (20 + (i % 80)) : s[1];
				all.push({ ts: ts, client_name: dev.host, client_ip: dev.ip, domain: host, qtype: ['A', 'A', 'AAAA', 'HTTPS'][i % 4], status: 'allowed', source: r() > 0.5 ? 'upstream' : 'cache', rcode: 'NOERROR', answers: [ans] });
			}
		}
		var q = String(p.q || '').trim().toLowerCase(), cli = String(p.client || '').trim(), st = String(p.status || '').trim().toLowerCase(), qt = String(p.qtype || '').trim().toUpperCase();
		var filtered = all.filter(function (e) {
			if (q && (e.domain + ' ' + e.client_name + ' ' + e.client_ip).toLowerCase().indexOf(q) === -1) return false;
			if (cli && e.client_ip !== cli && e.client_name !== cli) return false;
			if (st && e.status !== st) return false;
			if (qt && e.qtype !== qt) return false;
			return true;
		});
		var off = Number(p.offset) || 0, lim = Number(p.limit) || 50;
		return {
			success: true, running: true, entries: filtered.slice(off, off + lim),
			total: all.length, matched: filtered.length, offset: off, limit: lim, max_rows: 2000,
			stats: {
				blocked: all.filter(function (e) { return e.status === 'blocked'; }).length,
				allowed: all.filter(function (e) { return e.status === 'allowed'; }).length,
				nxdomain: all.filter(function (e) { return e.status === 'nxdomain'; }).length,
				error: 0
			}
		};
	}

	function buildFlowLog(p) {
		var now = NOW(), all = [];
		for (var i = 0; i < 60; i++) {
			var r = makeRng(12000 + i);
			var dev = DEVICES[Math.floor(r() * 7)], app = APPS[Math.floor(r() * APPS.length)];
			var ts = now - i * 95 - 8, f = makeFlowRow(r, dev, app, i, ts);
			all.push({
				ts: ts, start_ts: ts - Math.round(12 + r() * 240),
				client_name: dev.host, client_ip: dev.ip,
				domain: f.domain, dst_ip: f.dst_ip, dst_port: f.dst_port, proto: f.network,
				app: f.app, mode: f.is_direct ? 'direct' : 'proxy',
				outbound: f.outbound, node: f.node, dn: f.dn, up: f.up, bytes: f.bytes
			});
		}
		var q = String(p.q || '').trim().toLowerCase(), cli = String(p.client || '').trim(), mode = String(p.mode || '').trim().toLowerCase(), proto = String(p.proto || '').trim().toLowerCase(), app = String(p.app || '').trim().toLowerCase();
		var filtered = all.filter(function (e) {
			if (q && (e.domain + ' ' + e.dst_ip + ' ' + e.client_name + ' ' + e.client_ip + ' ' + e.app).toLowerCase().indexOf(q) === -1) return false;
			if (cli && e.client_ip !== cli && e.client_name !== cli) return false;
			if (mode && e.mode !== mode) return false;
			if (!matchFlowProto(e.proto, e.dst_port, proto)) return false;
			if (app && e.app.toLowerCase() !== app) return false;
			return true;
		});
		var off = Number(p.offset) || 0, lim = Number(p.limit) || 50;
		return {
			success: true, running: true, entries: filtered.slice(off, off + lim),
			total: all.length, matched: filtered.length, offset: off, limit: lim, max_rows: 2000,
			stats: {
				proxy: all.filter(function (e) { return e.mode === 'proxy'; }).length,
				direct: all.filter(function (e) { return e.mode === 'direct'; }).length,
				total_bytes: all.reduce(function (s, x) { return s + x.bytes; }, 0)
			}
		};
	}

	var APP_QUOTA_CATALOG = [
		{ name: 'Steam', class: 'game' }, { name: '王者荣耀', class: 'game' }, { name: '和平精英', class: 'game' },
		{ name: '微信', class: 'social' }, { name: '小红书', class: 'social' }, { name: 'Discord', class: 'social' },
		{ name: 'YouTube', class: 'video' }, { name: 'Bilibili', class: 'video' }, { name: 'Netflix', class: 'video' },
		{ name: 'Spotify', class: 'music' }, { name: 'QQ音乐', class: 'music' }, { name: 'ChatGPT', class: 'ai' }
	];
	var APP_CUSTOM_GROUPS = [
		{ id: 'ag_games', name: '游戏组', apps: ['Steam', '王者荣耀', '和平精英'] },
		{ id: 'ag_social', name: '社交组', apps: ['微信', '小红书'] },
		{ id: 'ag_kids', name: '儿童防沉迷', apps: ['王者荣耀', '小红书', 'QQ音乐'] }
	];
	var APP_QUOTA_RULES = [
		{
			id: 'q_games', name: '游戏限时', enabled: true, target_type: 'device', target: '02:11:22:33:44:05',
			app_groups: ['ag_games'], apps: [], daily_limit_min: 60, bonus_min: 0, warn_pct: 80,
			action: 'app_block', limit_kbps: 128, days: [1, 2, 3, 4, 5, 6, 7], used_min: 52
		},
		{
			id: 'q_kids', name: '儿童防沉迷', enabled: true, target_type: 'group', target: 'g1',
			app_groups: ['ag_kids'], apps: ['和平精英'], daily_limit_min: 45, bonus_min: 0, warn_pct: 80,
			action: 'limit', limit_kbps: 256, days: [1, 2, 3, 4, 5], used_min: 48
		}
	];
	function splitMockList(v) {
		if (Array.isArray(v)) return v.map(function (x) { return String(x || '').trim(); }).filter(Boolean);
		var s = String(v || '').trim();
		if (!s) return [];
		if (s.charAt(0) === '[') { try { var a = JSON.parse(s); if (Array.isArray(a)) return a.map(String).filter(Boolean); } catch (_e) {} }
		return s.split(/[,\n]/).map(function (x) { return x.trim(); }).filter(Boolean);
	}
	function buildAppQuotaList() {
		var today = new Date().toISOString().slice(0, 10);
		var allApps = APP_QUOTA_CATALOG.map(function (x) { return x.name; });
		var grpById = {};
		APP_CUSTOM_GROUPS.forEach(function (g) { grpById[g.id] = g; });
		var appGroupsOut = APP_CUSTOM_GROUPS.map(function (g) {
			var bound = APP_QUOTA_RULES.filter(function (r) { return (r.app_groups || []).indexOf(g.id) !== -1; }).map(function (r) { return r.name || r.id; });
			return Object.assign({}, g, { bound_rules: bound });
		});
		var rules = APP_QUOTA_RULES.map(function (r) {
			var eff = Math.max(1, (Number(r.daily_limit_min) || 60) + (Number(r.bonus_min) || 0));
			var used = Number(r.used_min) || 0;
			var pct = Math.min(999, Math.floor((used * 100) / eff));
			var resolved = {};
			var gNames = [];
			(r.app_groups || []).forEach(function (gid) {
				var g = grpById[gid];
				gNames.push(g ? g.name : gid);
				if (g) (g.apps || []).forEach(function (a) { resolved[a] = true; });
			});
			(r.apps || []).forEach(function (a) { resolved[a] = true; });
			var status = !r.enabled ? 'inactive' : (used >= eff ? 'exceeded' : (r.warn_pct > 0 && pct >= r.warn_pct ? 'warn' : 'ok'));
			var tName = r.target;
			if (r.target_type === 'group') {
				var dg = GROUPS.filter(function (x) { return x.id === r.target; })[0];
				if (dg) tName = dg.name;
			} else {
				var d = DEVICES.filter(function (x) { return String(x.mac).toLowerCase() === String(r.target).toLowerCase(); })[0];
				if (d) tName = d.name || d.host || d.ip;
			}
			var resolvedList = Object.keys(resolved);
			return Object.assign({}, r, {
				target_name: tName, app_group_names: gNames, resolved_apps: resolvedList,
				resolved_apps_count: resolvedList.length, effective_limit_min: eff, pct: pct,
				active_today: !!r.enabled, status: status
			});
		});
		return { success: true, running: true, day: today, apps: allApps, app_catalog: APP_QUOTA_CATALOG, app_groups: appGroupsOut, rules: rules };
	}
	function mutateAppGroupSet(p) {
		var id = String(p.id || '').trim() || ('ag_' + (APP_CUSTOM_GROUPS.length + 1));
		var next = { id: id, name: String(p.name || '').trim() || id, apps: splitMockList(p.apps) };
		var idx = APP_CUSTOM_GROUPS.findIndex(function (g) { return g.id === id; });
		if (idx >= 0) APP_CUSTOM_GROUPS[idx] = next; else APP_CUSTOM_GROUPS.push(next);
		var res = buildAppQuotaList();
		res.id = id;
		return res;
	}
	function mutateAppGroupDel(p) {
		var id = String(p.id || '');
		APP_CUSTOM_GROUPS = APP_CUSTOM_GROUPS.filter(function (g) { return g.id !== id; });
		APP_QUOTA_RULES.forEach(function (r) { r.app_groups = (r.app_groups || []).filter(function (gid) { return gid !== id; }); });
		return buildAppQuotaList();
	}
	function mutateAppQuotaSet(p) {
		var id = String(p.id || '').trim() || ('q_' + (APP_QUOTA_RULES.length + 1));
		var days = splitMockList(p.days).map(Number).filter(function (n) { return n >= 1 && n <= 7; });
		var next = {
			id: id, name: String(p.name || '').trim(),
			enabled: !(p.enabled === false || p.enabled === 'false' || p.enabled === '0'),
			target_type: p.target_type === 'group' ? 'group' : 'device',
			target: String(p.target || '').trim(),
			app_groups: splitMockList(p.app_groups), apps: splitMockList(p.apps),
			daily_limit_min: Math.max(5, Math.min(1440, Number(p.daily_limit_min) || 60)),
			bonus_min: 0, warn_pct: Number(p.warn_pct != null ? p.warn_pct : 80) || 0,
			action: String(p.action || 'app_block'), limit_kbps: Math.max(16, Number(p.limit_kbps) || 128),
			days: days, used_min: 0
		};
		var idx = APP_QUOTA_RULES.findIndex(function (r) { return r.id === id; });
		if (idx >= 0) { next.bonus_min = APP_QUOTA_RULES[idx].bonus_min; next.used_min = APP_QUOTA_RULES[idx].used_min; APP_QUOTA_RULES[idx] = next; }
		else APP_QUOTA_RULES.push(next);
		var res = buildAppQuotaList();
		res.id = id;
		return res;
	}
	function mutateAppQuotaDel(p) {
		APP_QUOTA_RULES = APP_QUOTA_RULES.filter(function (r) { return r.id !== String(p.id || ''); });
		return buildAppQuotaList();
	}
	function mutateAppQuotaBonus(p) {
		var r = APP_QUOTA_RULES.filter(function (x) { return x.id === String(p.id || ''); })[0];
		if (r) {
			if (p.reset === true || p.reset === 'true' || p.reset === '1') r.bonus_min = 0;
			else r.bonus_min = Math.min(720, (Number(r.bonus_min) || 0) + (Number(p.add_min) || 30));
		}
		return buildAppQuotaList();
	}

	window.__ZORA_DEMO_RPC__ = function (method, params) {
		var p = params || {};
		switch (method) {
			case 'capabilities': return buildCapabilities();
			case 'syshealth': return buildSysHealth();
			case 'status': return buildDashboard();
			case 'dashboard': return buildDashboard();
			case 'list': return buildDevices(null, null);
			case 'modules_snapshot':
				var pm = buildProxyMap(), dt = buildDeviceTimeline(), wp = buildWanPulse(), lf = buildLiveFlows({ limit: 20 }), dr = buildDomainHits({ range: '24h' });
				return {
					success: true, running: true,
					modules: {
						live_flows: lf, liveflows: lf, proxy_map: pm, proxymap: pm,
						device_timeline: dt, devicetimeline: dt, wan_pulse: wp, dns_radar: dr,
						proxy_ledger: { success: true, running: true, range: 'today', total_bytes: pm.total_proxy_bytes, nodes: pm.nodes },
						ingress_radar: buildIngressRadar(),
						autodirect: buildAutoDirect(),
						groups_curfew: { success: true, running: true, groups: GROUPS }
					}
				};
			case 'trafficlive': return buildTrafficLive(p);
			case 'trafficseries': return buildTrafficSeries(p);
			case 'snapshotslice': return buildSnapshotSlice(p);
			case 'proxymap': return buildProxyMap();
			case 'proxyledger': {
				var lr = String(p.range || 'total');
				var lm = lr === 'today' ? 0.35 : (lr === 'yesterday' ? 0.31 : (lr === 'this_week' || lr === '7d' ? 1.8 : (lr === 'month' || lr === 'this_month' ? 5.2 : (lr === '30d' ? 5.2 : (lr === 'total' || lr === 'all' ? 12.4 : 0.45)))));
				if (/^\d{4}-\d{2}-\d{2}\.\.\d{4}-\d{2}-\d{2}$/.test(lr)) {
					var sp = lr.split('..'), dA = new Date(sp[0]).getTime(), dB = new Date(sp[1]).getTime();
					var spanDays = Math.max(1, Math.min(60, Math.round(Math.abs(dB - dA) / 86400000) + 1));
					lm = spanDays * 0.36;
				}
				var buildTopHostsFor = function (pred, totalB) {
					var list = [];
					Object.keys(APP_HOSTS).forEach(function (ak) {
						var ah = APP_HOSTS[ak];
						if (!ah || ah.group === 'direct' || !pred(ah)) return;
						(ah.hosts || []).forEach(function (h) { list.push({ host: h[0], w: Number(h[2]) || 0.1 }); });
					});
					var wSum = list.reduce(function (s, x) { return s + x.w; }, 0) || 1;
					return list.slice(0, 3).map(function (x) { return { host: x.host, bytes: Math.max(1024, Math.round(totalB * (x.w / wSum) * 0.85)) }; });
				};
				var lNodes = PROXY_NODES.map(function (n) {
					var b = Math.round(n.bytes_total * lm);
					var th = buildTopHostsFor(function (ah) { return ah.node === n.name || (n.groups || []).indexOf(ah.group) >= 0; }, b);
					return Object.assign({}, n, { bytes: b, effective_bytes: b, mult: 1, top_hosts: th });
				});
				var grpMap = {};
				lNodes.forEach(function (n) { (n.groups || []).forEach(function (g) { grpMap[g] = (grpMap[g] || 0) + Math.round(n.bytes / Math.max(1, n.groups.length)); }); });
				var lGroups = Object.keys(grpMap).map(function (g) {
					var b = grpMap[g];
					var th = buildTopHostsFor(function (ah) { return ah.group === g || g === 'Final' || g === 'Auto' || g === 'Backup'; }, b);
					return { name: g, bytes: b, effective_bytes: b, mult: 1, top_hosts: th };
				}).sort(function (a, b) { return b.bytes - a.bytes; });
				return { success: true, running: true, available: true, range: lr, total_bytes: lNodes.reduce(function (s, n) { return s + n.bytes; }, 0), groups: lGroups, nodes: lNodes };
			}
			case 'devicetimeline': return buildDeviceTimeline();
			case 'devicetraffic': return buildDeviceTraffic(p);
			case 'trend': return buildTrafficLive({ range: p.range || 'today' });
			case 'wanpulse': return buildWanPulse();
			case 'wanpulseseries': return buildWanPulseSeries(p);
			case 'liveflows': return buildLiveFlows(p);
			case 'flows': return buildLiveFlows(p);
			case 'appstats': {
				var ar = String(p.range || 'today');
				var am = ar === '7d' || ar === 'week' ? 6.4 : (ar === 'this_week' ? 4.2 : (ar === 'this_month' || ar === '30d' ? 14.5 : (ar === 'all' ? 28.0 : (ar === 'custom' ? 3.2 : (ar === 'yesterday' ? 0.9 : 1.0)))));
				var scaledApps = APPS.map(function (a) {
					var dd = Math.round(a.dd * am), du = Math.round(a.du * am), pd = Math.round(a.pd * am), pu = Math.round(a.pu * am);
					var b = dd + du + pd + pu;
					return Object.assign({}, a, { bytes: b, direct: dd + du, proxy: pd + pu, dd: dd, du: du, pd: pd, pu: pu, dd_bytes: dd, du_bytes: du, pd_bytes: pd, pu_bytes: pu, dn_bytes: dd + pd, up_bytes: du + pu, hits: Math.round(a.hits * am), mins: Math.round(a.mins * (ar === '7d' || ar === 'week' ? 5.2 : (ar === 'all' ? 18 : 1))) });
				});
				var perAppMap = {}, devBuckets = {};
				var appDevWeights = {
					'YouTube': [[0, 0.34], [1, 0.22], [2, 0.32], [5, 0.12]],
					'Apple': [[0, 0.36], [1, 0.28], [2, 0.16], [5, 0.12], [6, 0.08]],
					'Netflix': [[2, 0.72], [0, 0.18], [5, 0.10]],
					'GitHub': [[0, 0.68], [3, 0.32]],
					'Steam': [[4, 0.76], [0, 0.24]],
					'微信': [[1, 0.56], [0, 0.30], [5, 0.14]],
					'Bilibili': [[1, 0.42], [2, 0.36], [0, 0.22]],
					'ChatGPT': [[0, 0.72], [1, 0.28]],
					'Google': [[0, 0.46], [1, 0.28], [2, 0.14], [5, 0.12]],
					'Docker': [[3, 0.64], [0, 0.36]],
					'Zoom': [[0, 0.70], [1, 0.30]],
					'Spotify': [[1, 0.44], [6, 0.36], [0, 0.20]]
				};
				scaledApps.forEach(function (a) {
					var dist = appDevWeights[a.name] || [[0, 0.5], [1, 0.5]];
					var pa = [];
					dist.forEach(function (pair) {
						var dv = DEVICES[pair[0]], w = pair[1];
						if (!dv) return;
						var dd = Math.round(a.dd_bytes * w), du = Math.round(a.du_bytes * w), pd = Math.round(a.pd_bytes * w), pu = Math.round(a.pu_bytes * w);
						var b = dd + du + pd + pu;
						var dm = Math.max(b > 0 ? 1 : 0, Math.round((a.mins || 0) * w));
						if (b <= 0) return;
						pa.push({ ip: dv.ip, bytes: b, mins: dm });
						var slot = devBuckets[dv.ip] || (devBuckets[dv.ip] = { ip: dv.ip, mac: dv.mac, name: dv.host, vendor: dv.vendor, bytes: 0, mins: 0, up_bytes: 0, dn_bytes: 0, dd_bytes: 0, du_bytes: 0, pd_bytes: 0, pu_bytes: 0, apps: [] });
						slot.bytes += b; slot.mins += dm; slot.dd_bytes += dd; slot.du_bytes += du; slot.pd_bytes += pd; slot.pu_bytes += pu;
						slot.dn_bytes += dd + pd; slot.up_bytes += du + pu;
						slot.apps.push({ name: a.name, class: a.class || '', bytes: b, mins: dm });
					});
					pa.sort(function (x, y) { return y.bytes - x.bytes; });
					perAppMap[a.name] = pa;
				});
				var devListOut = Object.keys(devBuckets).map(function (k) {
					var s = devBuckets[k];
					s.apps.sort(function (x, y) { return y.bytes - x.bytes; });
					return s;
				}).sort(function (x, y) { return y.bytes - x.bytes; });
				var totalB = scaledApps.reduce(function (s, a) { return s + a.bytes; }, 0);
				var totalM = scaledApps.reduce(function (s, a) { return s + (a.mins || 0); }, 0);
				var totalDn = scaledApps.reduce(function (s, a) { return s + a.dn_bytes; }, 0);
				var totalUp = scaledApps.reduce(function (s, a) { return s + a.up_bytes; }, 0);
				var proxyTot = scaledApps.reduce(function (s, a) { return s + a.proxy; }, 0);
				var availDays = []; for (var di = 0; di < 14; di++) availDays.push(fmtYmd(new Date(Date.now() - di * 86400000)));
				var todayStr = fmtYmd(new Date());
				return {
					success: true, running: true, range: ar, day: todayStr,
					requested_start: p.start || todayStr, requested_end: p.end || todayStr,
					granularity: ar === 'all' || ar === 'this_month' || ar === '30d' ? 'daily' : 'hourly',
					hourly_available: ar !== 'all' && ar !== 'this_month' && ar !== '30d',
					hourly_days: 7, fallback_daily_only: false,
					apps: scaledApps, dev: devListOut, per_app: perAppMap,
					proxy: [], proxy_total: proxyTot,
					total: totalB, total_bytes: totalB, total_mins: totalM, total_dn_bytes: totalDn, total_up_bytes: totalUp,
					avail_days: availDays
				};
			}
			case 'applist': return { success: true, running: true, apps: APPS };
			case 'devapps': return buildDevApps(p);
			case 'appendpoints': return buildAppEndpoints(p);
			case 'dnsradar': return buildDomainHits(p);
			case 'domainhits': return buildDomainHits(p);
			case 'dnslog': return buildDnsLog(p);
			case 'flowlog': return buildFlowLog(p);
			case 'domainlist':
				var q = String(p.q || '').trim().toLowerCase();
				var items = BLOCKED_DOMAIN_DB.filter(function (b) { return !q || b[0].indexOf(q) !== -1; }).map(function (b) { return { domain: b[0], source: b[2], feed: b[3], feed_name: b[4] }; });
				return { success: true, running: true, enabled: true, count: 113068, total: 113068, matched: q ? items.length : 113068, truncated: !q, max_domains: 150000, allow: ALLOW_DOMAINS, allow_count: ALLOW_DOMAINS.length, items: items };
			case 'adguardstatus': return { success: true, running: true, enabled: true, feature_enabled: true, count: 113068, max_domains: 150000, paused: false, paused_until: 0, topology: { mode: 'honk_behind_dnsmasq', rule_mode: 'suffix' } };
			case 'grouplist': return { success: true, running: true, groups: GROUPS };
			case 'schedlist': return { success: true, running: true, schedules: [{ id: 's1', name: 'Weekday Night', days: [1, 2, 3, 4, 5], start: '00:30', stop: '06:30', enabled: true, mode: 'weekly', is_template: true }], rules: [{ id: 's1', name: 'Weekday Night', days: [1, 2, 3, 4, 5], start: '00:30', stop: '06:30', enabled: true, mode: 'weekly', is_template: true }] };
			case 'appquotalist': return buildAppQuotaList();
			case 'appgroupset': return mutateAppGroupSet(p);
			case 'appgroupdel': return mutateAppGroupDel(p);
			case 'appquotaset': return mutateAppQuotaSet(p);
			case 'appquotadel': return mutateAppQuotaDel(p);
			case 'appquotabonus': return mutateAppQuotaBonus(p);
			case 'portlist': return { success: true, running: true, rules: [{ id: 'p1', mac: '02:11:22:33:44:08', proto: 'udp', port: '123', note: 'NTP allow', enabled: true }, { id: 'p2', mac: '02:11:22:33:44:05', proto: 'udp', port: '3074', note: 'PSN voice', enabled: true }] };
			case 'portpresets': return { success: true, running: true, presets: [] };
			case 'qoslist': return { success: true, running: true, rules: QOS_RULES, levels: { ef: '1:11', cs5: '1:11', cs4: '1:12', af41: '1:12', cs0: '1:13', af11: '1:14', cs2: '1:14', cs1: '1:15' } };
			case 'tagview': return buildTagView();
			case 'gameqosget': return { success: true, running: true, enabled: true, devices: [{ ip: '192.168.10.31', mode: 'and', max_len: 400, extra_ports: '10000-65535' }] };
			case 'ingressradar': return buildIngressRadar();
			case 'iplist':
				var ips = ATTACK_POOL.map(function (a) { return { ip: a[0], cc: a[1], geo: a[2], note: a[3], source: a[5], drop_packets: a[6] }; });
				return { success: true, running: true, count: ips.length, ips: ips };
			case 'blockaudit':
				return { success: true, running: true, items: ATTACK_POOL.map(function (a, i) { return { ts: NOW() - i * 2400 - 120, action: i % 6 === 5 ? 'unblock' : 'block', ip: a[0], geo: a[2], cc: a[1], reason: a[3] }; }) };
			case 'loglist': return buildLogList(p);
			case 'autodirectview': return buildAutoDirect();
			case 'autodirectact':
				if (p.action === 'probe_one') return { success: true, running: true, probe: { ok: true, tls_s: 0.34, code: 200, host: p.target, grade: 'good' } };
				AUTODIRECT_FOUND = AUTODIRECT_FOUND.filter(function (x) { return x.domain !== p.target; });
				AUTODIRECT_PRIORITIES = AUTODIRECT_PRIORITIES.filter(function (x) { return x !== p.target; });
				return { success: true, running: true };
			case 'prefsget': return { success: true, prefs: Object.assign({}, PREFS) };
			case 'prefsset':
				try { Object.assign(PREFS, typeof p.payload === 'string' ? JSON.parse(p.payload) : (p.payload || {})); } catch (_e) {}
				return { success: true };
			case 'featuresget': return { success: true, features: Object.assign({}, FEATURES) };
			case 'selfcheck': return { success: true, ok: true, running: true, checks: [{ id: 'nftset', ok: true, detail: 'synced' }, { id: 'demo', ok: true, msg: 'Demo mode active' }] };
			case 'updatecheck': return { success: true, current: '4.5.4', latest: '4.5.4', has_update: false };
			case 'updatestatus': return { success: true, state: 'idle' };
			case 'wgget': return { success: true, running: true, enabled: true, listen_port: 51820, address: '10.66.0.1/24', peers: [{ name: 'Demo-Laptop', pubkey: 'DEMO_PUBKEY_PLACEHOLDER', allowed_ips: '10.66.0.2/32', online: true }, { name: 'Demo-Phone', pubkey: 'DEMO_PUBKEY_PLACEHOLDER_2', allowed_ips: '10.66.0.3/32', online: false }] };
			case 'tunnelsget': return { success: true, running: true, tunnels: [{ id: 'wg-home', name: 'wg-home', kind: 'wireguard', online: true, peers: 2 }] };
			case 'feedlist': return { success: true, running: true, feeds: [{ id: 18, name: 'AWAvenue CN Ads', kind: 'domain', enabled: true, last_count: 867 }, { id: 20, name: 'Anti-AD (CN)', kind: 'domain', enabled: true, last_count: 112201 }, { id: 22, name: 'OISD Small', kind: 'domain', enabled: true, last_count: 42180 }] };
			case 'feedpresets': return { success: true, presets: [] };
			case 'geoipstatus': return { success: true, ready: true, version: 'demo' };
			case 'storagestatus': return { success: true, running: true, items: [] };
			case 'evloglist': return buildEvLogList(p);
			case 'wllist': return { success: true, items: [] };
			case 'knownlist': return { success: true, known: DEVICES.map(function (d) { return d.mac; }), pending: [] };
			case 'proxylist': return { success: true, proxies: [{ ip: '192.168.10.2', name: 'Lucky' }] };
			case 'autoget': return { success: true, enabled: true, threshold: 5, window: 600, ttl: 86400 };
			case 'notifyget': return { success: true, channels: [{ id: '1', type: 'bark', name: 'iPhone Bark (Demo)', enabled: true }], events: {} };
			case 'alertcfgget': return { success: true, config: {} };
			case 'customiconsget': return { success: true, icons: {} };
			case 'ipv6get': return { success: true, enabled: true };
			case 'wallpaperget': {
				var curWp = window.__ZORA_DEMO_BING__ || {
					url: 'https://www.bing.com/th?id=OHR.BoholHills_ZH-CN4967737103_1920x1080.jpg',
					copyright: '巧克力山，薄荷岛，菲律宾 (© Maciej Rutkowski/Getty Images)',
					date: '20261228'
				};
				return {
					success: true, running: true, ready: true,
					mode: PREFS.wallpaper || 'solid',
					url: curWp.url, title: '', copyright: curWp.copyright, date: curWp.date, ts: NOW()
				};
			}
			case 'wallpaperrefresh': {
				var fallbacks = [
					{ url: 'https://www.bing.com/th?id=OHR.BoholHills_ZH-CN4967737103_1920x1080.jpg', copyright: '巧克力山，薄荷岛，菲律宾 (© Maciej Rutkowski/Getty Images)', date: '20261228' },
					{ url: 'https://www.bing.com/th?id=OHR.SantaStockings_ZH-CN9883648008_1920x1080.jpg', copyright: '圣诞集市上的雪花球，萨尔茨堡，奥地利 (© George Pachantouris/Getty Images)', date: '20261223' }
				];
				var isForce = (p.force === '1' || p.force === 1 || p.force === true);
				var idx = Number(window.__ZORA_DEMO_BING_IDX__ || 0);
				if (isForce) idx = (idx + 1) % 8;
				window.__ZORA_DEMO_BING_IDX__ = idx;
				var fb = fallbacks[idx % fallbacks.length];
				var toRes = function (item) {
					window.__ZORA_DEMO_BING__ = item;
					return { success: true, running: true, ready: true, url: item.url, title: '', copyright: item.copyright, date: item.date || '', ts: NOW() };
				};
				if (typeof fetch !== 'function') return toRes(fb);
				var apiUrl = 'https://bing.biturl.top/?resolution=1920&format=json&index=' + idx + '&mkt=zh-CN';
				return fetch(apiUrl, { cache: 'no-store' }).then(function (r) {
					if (!r || !r.ok) throw new Error('bing_http_' + (r ? r.status : 0));
					return r.json();
				}).then(function (j) {
					if (j && j.url) return toRes({ url: String(j.url), copyright: String(j.copyright || ''), date: String(j.start_date || '') });
					return toRes(fb);
				}).catch(function () { return toRes(fb); });
			}
			case 'curfew':
				GROUPS.forEach(function (g) { if (String(g.id) === String(p.id)) g.blocked = Number(p.minutes) !== -1; });
				return { success: true };
			case 'block':
				DEVICES.forEach(function (d) { if (d.mac === p.mac) d.blocked = true; });
				return { success: true };
			case 'unblock':
				DEVICES.forEach(function (d) { if (d.mac === p.mac) d.blocked = false; });
				return { success: true };
			case 'module_list':
				return {
					success: true,
					modules: [
						{ id: 'zora.autodirect', name: 'AutoDirect', kind: 'l1', scope: 'local', source: 'builtin', version: '4.5.4', enabled: true, state: 'running', verified: true, description: 'Built-in L1 passive direct-routing engine (Demo)', read_actions: ['autodirect_status', 'autodirect_view'], write_actions: ['autodirect_set', 'autodirect_run'], limits: { max_rss_mb: 32, rpc_timeout_ms: 2000, task_timeout_ms: 10000 } },
						{ id: 'zora.ap.ssh', name: 'AP SSH', kind: 'l2', scope: 'remote', source: 'installed', version: '0.1.2', enabled: true, state: 'running', verified: true, ui_module: 'zora.modules.ap_ssh', ui_entry: 'ui/index.html', description: 'Read-only AP health, radio, MLO and client telemetry over SSH (Demo)', read_actions: ['ap_list', 'ap_health', 'ap_radios', 'ap_stations'], write_actions: ['ap_upsert', 'ap_remove', 'sta_kick', 'led_set'], limits: { max_rss_mb: 32, rpc_timeout_ms: 5000, task_timeout_ms: 15000 } }
					]
				};
			case 'module_status':
				return { success: true, id: String(p.id || 'zora.ap.ssh'), state: 'running', enabled: true, verified: true };
			case 'module_read': {
				var mid = String(p.id || ''), act = String(p.action || '');
				if (mid === 'zora.ap.ssh') {
					var demoAps = [
						{ id: 'ap-office', name: 'Office-AP-Pro', model: 'BE6500 Pro', host: '192.0.2.10', port: 22, user: 'root', driver: 'qca_wlanconfig', enabled: true, readonly: true },
						{ id: 'ap-living', name: 'Living-AP-Lite', model: 'AX3000 Lite', host: '192.0.2.11', port: 22, user: 'root', driver: 'iw_nl80211', enabled: true, readonly: true }
					];
					var data = {};
					if (act === 'ap_list') {
						data = { aps: demoAps, fixture_mode: true, errors: [] };
					} else if (act === 'ap_health') {
						data = {
							fixture_mode: true, errors: [],
							aps: [
								{ ap_id: 'ap-office', status: 'online', uptime_sec: 86400 * 14 + 7200, loadavg: '0.24, 0.19, 0.15', memory_used_mb: 214, memory_total_mb: 512, max_temp_c: 56.2, temperatures_c: [52.4, 56.2] },
								{ ap_id: 'ap-living', status: 'online', uptime_sec: 86400 * 9 + 1800, loadavg: '0.12, 0.10, 0.08', memory_used_mb: 92, memory_total_mb: 256, max_temp_c: 48.8, temperatures_c: [48.8] }
							]
						};
					} else if (act === 'ap_radios') {
						data = {
							fixture_mode: true, errors: [],
							radios: [
								{ ap_id: 'ap-office', iface: 'ath0', band: '2.4GHz', ssid: 'Zora-Home', channel: 6, width_mhz: 20, txpower_dbm: 18, mode: 'AP' },
								{ ap_id: 'ap-office', iface: 'ath1', band: '5GHz', ssid: 'Zora-Home-5G', channel: 36, width_mhz: 160, txpower_dbm: 23, mode: 'AP', mld_addr: '02:11:22:aa:bb:01' },
								{ ap_id: 'ap-living', iface: 'wlan0', band: '2.4GHz', ssid: 'Zora-Home', channel: 11, width_mhz: 20, txpower_dbm: 17, mode: 'AP' },
								{ ap_id: 'ap-living', iface: 'wlan1', band: '5GHz', ssid: 'Zora-Home-5G', channel: 149, width_mhz: 80, txpower_dbm: 21, mode: 'AP' }
							]
						};
					} else if (act === 'ap_stations') {
						data = {
							fixture_mode: true, errors: [],
							stations: [
								{ ap_id: 'ap-office', iface: 'ath1', mac: '02:11:22:33:44:01', hostname: 'Studio-MacBook', ip: '192.168.10.11', band: '5GHz', chan: 36, rssi: -46, snr: 49, txrate_mbps: 2401, rxrate_mbps: 2161, mode: '11be EHT', rx_nss: 2, tx_nss: 2, mlo: '5G+2.4G', assoc_time_sec: 14200 },
								{ ap_id: 'ap-office', iface: 'ath1', mac: '02:11:22:33:44:02', hostname: 'iPhone-16-Pro', ip: '192.168.10.12', band: '5GHz', chan: 36, rssi: -54, snr: 41, txrate_mbps: 1200, rxrate_mbps: 1080, mode: '11ax HE', rx_nss: 2, tx_nss: 2, assoc_time_sec: 9800 },
								{ ap_id: 'ap-office', iface: 'ath0', mac: '02:11:22:33:44:08', hostname: 'Desk-Camera', ip: '192.168.10.61', band: '2.4GHz', chan: 6, rssi: -79, snr: 17, txrate_mbps: 58, rxrate_mbps: 43, mode: '11ax HE', rx_nss: 1, tx_nss: 1, assoc_time_sec: 43200 },
								{ ap_id: 'ap-living', iface: 'wlan1', mac: '02:11:22:33:44:03', hostname: 'Apple-TV-4K', ip: '192.168.10.20', band: '5GHz', chan: 149, rssi: -51, snr: 44, txrate_mbps: 1200, rxrate_mbps: 1200, mode: '11ax HE', rx_nss: 2, tx_nss: 2, assoc_time_sec: 86400 },
								{ ap_id: 'ap-living', iface: 'wlan0', mac: '02:11:22:33:44:07', hostname: 'HomePod-Mini', ip: '192.168.10.55', band: '2.4GHz', chan: 11, rssi: -59, snr: 35, txrate_mbps: 72, rxrate_mbps: 65, mode: '11n HT', rx_nss: 1, tx_nss: 1, assoc_time_sec: 61200 }
							]
						};
					}
					return { success: true, id: mid, action: act, data: data };
				}
				return { success: true, id: mid, action: act, data: {} };
			}
			case 'module_write':
				return { success: true, demo: true, message: 'Demo mode: changes are simulated in memory.' };
			case 'module_manage':
				return { success: true, demo: true, modules: [] };
			case 'rename':
				DEVICES.forEach(function (d) { if (d.mac === p.mac && p.name) d.host = String(p.name); });
				return { success: true };
			default:
				return { success: true, running: true, demo: true };
		}
	};
})();
