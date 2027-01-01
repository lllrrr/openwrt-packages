'use strict';
'require view';
'require rpc';
'require fs';
'require ui';
'require uci';

import { D, R, tr, h, on, setA, svgEl, makeSvgIcon, getStore, setStore } from '../../lib/dom.js';

const SNAP_KEY = 'lxinwrt_dash_snap_v7';
const SNAP_TTL = 300000;
const EXCL_DEV = /^(lo|br-|tailscale|wg|zt|tun|tap|docker|veth|virbr|phy|wlan|wlp|ra\d|rax|apcli|sit|ip6tnl|gre|ifb|teql|ppp|pppoe|ovpn|mihomo|utun)/i;
const PHYS_PORT = /^(eth|lan|wan|enp|ens|eno|em|sfp|sw\d|port)\d*/i;
const TUN_DEV = /^(tailscale|wg|zt|tun|tap)/i;

const rpcCall = (object, method, expect) => rpc.declare(expect ? { object, method, expect } : { object, method });
const callSystemInfo = rpcCall('system', 'info');
const callDeviceStatus = rpcCall('network.device', 'status');
const callInterfaceDump = rpcCall('network.interface', 'dump');
const callSystemBoard = rpcCall('system', 'board');
const callBuiltinPorts = rpcCall('luci', 'getBuiltinEthernetPorts', { result: [] });
const callCPUInfo = rpcCall('luci', 'getCPUInfo');
const callTempInfo = rpcCall('luci', 'getTempInfo');
const callNetworkDevices = rpcCall('luci-rpc', 'getNetworkDevices');
const callHostHints = rpcCall('luci-rpc', 'getHostHints');
const callDHCPLeases = rpcCall('luci-rpc', 'getDHCPLeases');

const pill = (cls, ch) => h('span', 'lx-pill ' + cls, Array.isArray(ch) ? ch : [ch]);
const skel = (w, px) => E('span', { 'class': 'lx-skel', 'style': 'width:' + w + ';height:' + (px || 18) + 'px' });
const rDef = (fn, fb) => L.resolveDefault(fn(), fb !== undefined ? fb : {});
const readTrim = (p) => fs.trimmed(p).catch(() => '');
const icon = (name, size, sw) => (window.__lxIcons?.svg
	? window.__lxIcons.svg(name, size || 16, sw || 1.65)
	: makeSvgIcon('', size, sw, { 'data-lx-ico': name }));

const heroCard = (ico, label, badge, body) => h('article', 'lx-hero-card', [
	h('div', 'lx-hero-top', [
		h('div', 'lx-hero-label', [h('span', 'lx-hero-ico', [icon(ico, 17, 1.65)]), h('span', '', [label])]),
		badge
	])
].concat(body));

const setText = (el, val) => { const s = String(val); if (el && (el.firstElementChild || el.textContent !== s)) el.textContent = s; };
const setClass = (el, cls) => { if (el && el.className !== cls) el.className = cls; };
const setWidth = (el, pct) => { const w = pct.toFixed(1) + '%'; if (el && el.style.width !== w) el.style.width = w; };
const joinDot = (arr) => arr.filter(Boolean).join(' · ');

function fmtBytes(bytes, compact) {
	const n = Number(bytes);
	if (!Number.isFinite(n) || n < 0) return '0 B';
	const u = compact ? ['B', 'K', 'M', 'G', 'T'] : ['B', 'KB', 'MB', 'GB', 'TB'];
	let v = n, i = 0;
	while (v >= 1024 && i < 4) { v /= 1024; i++; }
	const dec = i === 0 ? 0 : (v >= 100 ? 0 : (v >= 10 ? 1 : 2));
	return v.toFixed(dec) + (compact ? u[i] : ' ' + u[i]);
}

const fmtRate = (bps) => { const n = Number(bps); return (!Number.isFinite(n) || n <= 0) ? '0 B/s' : fmtBytes(n, false) + '/s'; };
const fmtRxTx = (st) => st ? ('↓' + fmtBytes(st.rx_bytes || 0, true) + ' ↑' + fmtBytes(st.tx_bytes || 0, true)) : '';

function fmtMemPair(used, total) {
	const mib = 1048576, gib = 1024 * mib;
	if (!total || !Number.isFinite(total)) return '—';
	return total >= 1.5 * gib
		? (used / gib).toFixed(2) + ' / ' + (total / gib).toFixed(2) + ' GB'
		: Math.round(used / mib) + ' / ' + Math.round(total / mib) + ' MB';
}

function fmtUptime(sec) {
	const s = Math.floor(Number(sec) || 0);
	if (s <= 0) return '0m';
	const d = Math.floor(s / 86400), hr = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
	return d > 0 ? d + 'd ' + hr + 'h' : (hr > 0 ? hr + 'h ' + m + 'm' : m + 'm ' + (s % 60) + 's');
}

function parseSpeed(speed) {
	if (!speed || speed === 'unknown') return 0;
	const m = String(speed).match(/(\d+)/);
	const n = m ? parseInt(m[1], 10) : 0;
	return (n > 0 && n < 65535) ? n : 0;
}

function fmtSpeed(speed, short) {
	const n = parseSpeed(speed);
	if (!n) return '';
	if (n >= 1000) return (n % 1000 === 0 ? String(n / 1000) : (n / 1000).toFixed(1).replace(/\.0$/, '')) + (short ? 'G' : 'Gb/s');
	return n + (short ? 'M' : 'Mb/s');
}

const shortModel = (m) => (m ? String(m).replace(/^Friendly(?:Elec|ARM)\s+/i, '').replace(/^Raspberry Pi Foundation\s+/i, '').trim() : '');
const formatDevice = (b) => shortModel(b?.model) || (b?.hostname ? String(b.hostname).trim() : '');
const formatSub = (b) => joinDot([[b?.release?.distribution, b?.release?.version].filter(Boolean).join(' '), b?.kernel ? ('Linux ' + b.kernel) : '']);

function parseProcStat(raw) {
	const line = raw ? String(raw).split('\n')[0] : '';
	if (!line.startsWith('cpu')) return null;
	const nums = line.trim().split(/\s+/).slice(1).map(Number);
	if (nums.length < 4 || !Number.isFinite(nums[0])) return null;
	let total = 0;
	for (let i = 0; i < Math.min(nums.length, 8); i++) if (Number.isFinite(nums[i])) total += nums[i];
	return total > 0 ? { idle: (nums[3] || 0) + (nums[4] || 0), total, ts: Date.now() } : null;
}

function parseThermal(raw) {
	const n = parseFloat(String(raw || '').trim());
	if (!Number.isFinite(n) || n <= 0) return '';
	const c = n > 200 ? n / 1000 : n;
	return (c > 0 && c < 140) ? c.toFixed(1) + '°C' : '';
}

function truncVis(str, max) {
	const s = String(str || '');
	let u = 0, out = '';
	for (const ch of s) {
		const w = ch.charCodeAt(0) > 255 ? 1.75 : 1;
		if (u + w > max) return out + '…';
		u += w;
		out += ch;
	}
	return s;
}

const svgText = (attrs, txt) => { const el = svgEl('text', attrs); el.textContent = txt; return el; };

function createDotMatrix() {
	const dots = [];
	for (let i = 0; i < 90; i++) dots.push(h('i', 'lx-dot-off'));
	return { el: E('div', { 'class': 'lx-dotmatrix', 'aria-hidden': 'true' }, dots), dots };
}

function patchDotMatrix(dots, samples, accent, fixedMax) {
	const slice = samples.slice(Math.max(0, samples.length - 18));
	const pad = Math.max(0, 18 - slice.length);
	let maxVal = fixedMax || 0;
	if (!fixedMax) {
		for (let i = 0; i < slice.length; i++) if (slice[i] != null && slice[i] > maxVal) maxVal = slice[i];
		if (maxVal < 1024) maxVal = 1024;
	}
	let idx = 0;
	for (let c = 0; c < 18; c++) {
		const val = c < pad ? null : slice[c - pad];
		const isLatest = c === 17 && val != null;
		const lit = val == null ? 0 : (val > 0 ? Math.max(1, Math.round(Math.min(1, val / maxVal) * 5)) : 1);
		for (let r = 0; r < 5; r++) {
			const fromBot = 4 - r;
			const cls = (val != null && fromBot < lit)
				? (isLatest ? 'lx-dot-peak ' + accent : (fromBot === 0 && lit >= 2 ? 'lx-dot-base ' + accent : 'lx-dot-on'))
				: 'lx-dot-off';
			setClass(dots[idx++], cls);
		}
	}
}

const prunePool = (pool, keys) => { for (const [k, e] of pool) if (!keys.has(k)) { e.el.remove(); pool.delete(k); } };
const placeNode = (p, el, i) => { if (p.children[i] !== el) p.insertBefore(el, p.children[i] || null); };
const ipKey = (ip) => (ip && ip.includes('.') ? ip.split('.').map((p) => p.padStart(3, '0')).join('.') : (ip || ''));
const clientName = (c) => c.name || c.ip || c.mac;
const srcTone = (s) => (s === 'DHCP' ? 'is-blue' : (s === 'Wi-Fi' ? 'is-green' : 'is-neutral'));
const clientDet = (c) => ({
	dt: clientName(c),
	di: joinDot([c.hasName ? (c.ip || '—') : '', 'MAC ' + c.mac]),
	bg: c.source,
	bt: srcTone(c.source)
});

const TYPE_ICONS = {
	router: 'M4 14h16a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2zM7 17.5h.01M11 17.5h.01M17 14V7M13.5 9.5a5 5 0 0 1 7 0',
	tv: 'M3 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7zM17 2l-5 3-5-3',
	iot: 'M9 3v2M15 3v2M9 19v2M15 19v2M3 9h2M3 15h2M19 9h2M19 15h2M6 6h12v12H6zM10 10h4v4h-4z',
	server: 'M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5zM3 15a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4zM7 7h.01M7 17h.01',
	tablet: 'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM12 17h.01',
	laptop: 'M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v9H4V6zM2 18h20',
	phone: 'M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM12 18h.01',
	pc: 'M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5zM8 21h8M12 16v5'
};

function classifyHost(name) {
	if (!name) return 'pc';
	const s = ' ' + String(name).toLowerCase().replace(/[^a-z0-9]+/g, ' ') + ' ';
	if (!s.includes(' nintendo ') && / (miwifi|openwrt|immortalwrt|unifi|ubiquiti|mikrotik|router|gateway|mesh|repeater|switch|tplink|tp link|gl inet|rp0\w*|ap\d*|ax\d{3,4}\w*|be\d{3,4}\w*) /.test(s)) return 'router';
	if (/ (mitv|appletv|apple tv|smarttv|smart tv|bravia|roku|firetv|fire tv|chromecast|shield|ps[45]|playstation|xbox|nintendo|steamdeck|steam deck|tv) /.test(s)) return 'tv';
	if (/ (curtain|light|lamp|bulb|vacuum|camera|ipc\d*|hood|plug|socket|sensor|thermostat|humidifier|purifier|washer|fridge|aircon|kettle|feeder|lock|doorbell|speaker|homepod|echo|xiaoai|mijia|aqara|yeelight|chuangmi|lumi|roborock|dreame|mibt\w*|ysj|gxj|philips|espressif|esp32\w*|esp8266\w*|tuya|sonoff|shelly|printer|epson|canon|brother|hub\d*) /.test(s)) return 'iot';
	if (/ (nas|synology|qnap|truenas|unraid|pve|proxmox|esxi|vmware|ubuntu|debian|centos|alpine|fedora|arch|linux|server|docker|k8s|qemu|raspberry\w*|rpi\d*|orangepi|nanopi|armbian|fnos|ugreen) /.test(s)) return 'server';
	if (/ (ipad|matepad|mipad|galaxy tab|tablet|pad) /.test(s)) return 'tablet';
	if (/ (macbook|thinkpad|ideapad|yoga|zenbook|vivobook|xps|elitebook|probook|surface|laptop|notebook|matebook|magicbook|redmibook|xiaoxin) /.test(s)) return 'laptop';
	if (/ (iphone|android|redmi|pixel|galaxy|oneplus|oppo|vivo|realme|honor|huawei|meizu|iqoo|poco|mi ?\d+|xiaomi ?(1\d|mix|civi|fold|flip|phone|note)\w*) /.test(s)) return 'phone';
	return 'pc';
}

const deviceTypeIcon = (type) => makeSvgIcon(TYPE_ICONS[type] || TYPE_ICONS.pc, 14, 1.75);

function ipv4Int(ip) {
	const p = String(ip || '').split('.');
	if (p.length !== 4) return null;
	let v = 0;
	for (let i = 0; i < 4; i++) {
		const n = Number(p[i]);
		if (!Number.isInteger(n) || n < 0 || n > 255) return null;
		v = ((v << 8) | n) >>> 0;
	}
	return v;
}

function parseProcArp(raw) {
	const map = new Map();
	const ok = Boolean(raw && String(raw).includes('IP address'));
	if (!ok) return { ok: false, map };
	const lines = String(raw).split('\n');
	for (let i = 1; i < lines.length; i++) {
		const p = lines[i].trim().split(/\s+/);
		if (p.length < 4) continue;
		const ip = p[0], flags = parseInt(p[2], 16) || 0, mac = (p[3] || '').toLowerCase(), dev = p[5] || '';
		if (!(flags & 2) || !mac || mac === '00:00:00:00:00:00' || !/^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/.test(mac)) continue;
		if (!map.has(mac)) map.set(mac, []);
		const list = map.get(mac);
		if (!list.some((x) => x.ip === ip && x.dev === dev)) list.push({ ip, dev });
	}
	return { ok: true, map };
}

function tunTitle(name) {
	if (/^tailscale/i.test(name)) return 'Tailscale';
	if (/^wg/i.test(name)) return 'WireGuard' + (name.length > 2 ? ' ' + name.slice(2).replace(/^[_-]/, '') : '');
	return /^zt/i.test(name) ? 'ZeroTier' : name.toUpperCase();
}

function hasMenuPath(tree, parts) {
	let cur = tree;
	for (let i = 0; i < parts.length; i++) if (!(cur = cur?.children?.[parts[i]]) || cur.satisfied === false) return null;
	return cur;
}

function resolveMenuUrl(tree, candidates) {
	for (let i = 0; i < candidates.length; i++) {
		if (hasMenuPath(tree, candidates[i])) return L.url.apply(L, candidates[i]);
	}
	return null;
}

let board, builtinPorts, cpuCores, tempStr, tHist, cHist, lastNet, lastCpu, lastTraffic, cpuPct;
let sysInfo, devStatus, ifDump, netDevs, hosts, rawHints, rawLeases, arpState, resolvDns, uciByMac, uciByIp, gwHosts, ctCount, ctMax;
let staticDone, timer, ticks, coreBusy, secBusy;
let generation = 0, events, quickTimer, snapTimer, lowerFrame;
let selTopo, selOverflowMac, selPort, lastTopoSig, lastDnsSig, lastTunSig, topoMap, portPool, rowPool, clientQuery, clientsExpanded;

let elRoot, elDevice, elSub, elLive;
let elTBadge, elTVal, elTRx, elTTx, elTMeta, elTDots;
let elCBadge, elCVal, elCMeta, elCDots;
let elMBadge, elMVal, elMMeta, elMUsed, elMBuf, elMCache;
let elSVal, elSMeta, elSCtText, elSCtBar;
let elTopoPill, elTopoSvg, elDetTitle, elDetInfo, elDetBadge;
let elPortPill, elPortBank, elPortKv, elManageLink;
let elIfaceLink, elNiDot, elNiMode, elNiTag, elNiUp, elNiIp, elNiMask, elNiIfChip;
let elNiGw, elNiSecRow, elNiSecLbl, elNiSecVal, elNiDns, elNiV6Main, elNiV6Sub, elNiTunRow, elNiTuns;
let elClientsCard, elClientsPill, elClientsBody, elRoutesLink, elClientSearch, elClientsFoot, elClientsToggle;

function readSnap() {
	try {
		const s = JSON.parse(getStore('sessionStorage', SNAP_KEY) || 'null');
		return (s && s.ts && (Date.now() - s.ts) <= SNAP_TTL) ? s : null;
	} catch { return null; }
}

function saveSnap() {
	if (snapTimer) return;
	snapTimer = setTimeout(() => { snapTimer = null; writeSnap(); }, 12000);
}

function writeSnap() {
	setStore('sessionStorage', SNAP_KEY, JSON.stringify({
		ts: Date.now(), staticDone, board, ports: builtinPorts, cores: cpuCores, temp: tempStr,
		tHist: tHist.slice(-20), cHist: cHist.slice(-20), lastNet, lastCpu, lastTraffic, cpuPct,
		info: sysInfo, devStatus, ifDump, hosts, gwHosts, ctCount, ctMax
	}));
}

function initState(snap) {
	const s = snap || {}, ds = R.dataset || {}, now = Date.now();
	const fresh = (o) => (o && (now - o.ts) < 60000 ? o : null);
	const arr = (a) => (Array.isArray(a) ? a : null);

	board = (s.board && s.board.hostname) ? s.board : ((ds.lxHost || ds.lxModel || ds.lxDist) ? {
		hostname: ds.lxHost || 'LxinWrt', model: ds.lxModel || '', kernel: ds.lxKernel || '',
		release: { distribution: ds.lxDist || '', version: ds.lxDistVer || '' }
	} : {});
	builtinPorts = arr(s.ports) || [];
	cpuCores = s.cores || '';
	tempStr = s.temp || '';
	tHist = (arr(s.tHist) || []).slice(-20);
	cHist = (arr(s.cHist) || []).slice(-20);
	lastNet = fresh(s.lastNet);
	lastCpu = fresh(s.lastCpu);
	lastTraffic = s.lastTraffic || null;
	cpuPct = typeof s.cpuPct === 'number' ? s.cpuPct : null;
	sysInfo = s.info || null;
	devStatus = s.devStatus || null;
	ifDump = arr(s.ifDump);
	netDevs = {};
	hosts = arr(s.hosts);
	rawHints = rawLeases = null;
	arpState = { ok: false, map: new Map() };
	resolvDns = [];
	uciByMac = {};
	uciByIp = {};
	gwHosts = (s.gwHosts && typeof s.gwHosts === 'object') ? s.gwHosts : {};
	ctCount = +s.ctCount || 0;
	ctMax = +s.ctMax || 0;
	staticDone = Boolean(s.staticDone);
	timer = null;
	ticks = 0;
	coreBusy = secBusy = false;
	selTopo = 'self';
	selOverflowMac = selPort = null;
	lastTopoSig = lastDnsSig = lastTunSig = '';
	topoMap = new Map();
	portPool = new Map();
	rowPool = new Map();
	clientQuery = '';
	clientsExpanded = false;
}

const interfaces = () => (ifDump || []).filter((i) => i && i.interface !== 'loopback');
const isTunnel = (dev, ifc) => TUN_DEV.test(dev) || TUN_DEV.test(ifc.interface) || /wireguard|openvpn|tailscale/i.test(ifc.proto || '');
const fmtCidr = (a) => (a?.address ? (a.mask != null ? a.address + '/' + a.mask : a.address) : '');
const addDnsAddress = (list, ip) => {
	if (ip && !/^127\.|^::1$/.test(ip) && !list.includes(ip)) list.push(ip);
};

function isLanInterface(ifc) {
	if (!ifc || ifc.interface === 'loopback') return false;
	const name = String(ifc.interface || '');
	const dev = String(ifc.l3_device || ifc.device || '');
	return /^lan(\d|$|[_-])/i.test(name) || /^br-lan/i.test(dev);
}

function getNetZones() {
	const lanNets = [], lanDevs = new Set(), wanDevs = new Set();
	const all = interfaces();
	let lanIfs = all.filter(isLanInterface);
	if (!lanIfs.length) {
		lanIfs = all.filter((ifc) => {
			const name = String(ifc.interface || ''), dev = String(ifc.l3_device || ifc.device || '');
			return !/^(wan|iptv|modem|wwan|mob)/i.test(name) && !TUN_DEV.test(name) && !TUN_DEV.test(dev) && ifc.proto !== 'pppoe';
		});
	}
	const lanSet = new Set(lanIfs);

	all.forEach((ifc) => {
		const d1 = ifc.device || '', d2 = ifc.l3_device || '';
		if (lanSet.has(ifc)) {
			if (d2) lanDevs.add(d2);
			else if (d1) lanDevs.add(d1);
			(ifc['ipv4-address'] || []).forEach((a) => {
				const v = ipv4Int(a?.address), m = Number(a?.mask);
				if (v != null && m >= 0 && m <= 32) {
					const mask = m === 0 ? 0 : ((0xffffffff << (32 - m)) >>> 0);
					lanNets.push({ net: (v & mask) >>> 0, mask });
				}
			});
		} else {
			if (d1) wanDevs.add(d1);
			if (d2) wanDevs.add(d2);
		}
	});
	return { lanNets, lanDevs, wanDevs };
}

function parseResolvConf(raw) {
	const out = [];
	if (!raw) return out;
	String(raw).split('\n').forEach((line) => {
		const m = line.trim().match(/^nameserver\s+(\S+)/i);
		if (m) addDnsAddress(out, m[1]);
	});
	return out;
}

function collectHosts(hints, leases, liveArp) {
	const localMacs = new Set(), localIps = new Set(), gwIps = new Set(), gwMacs = new Set(), nextGw = {};
	const { lanNets, lanDevs, wanDevs } = getNetZones();
	const onLan = (ip) => { const v = ipv4Int(ip); return v != null && lanNets.some((s) => ((v & s.mask) >>> 0) === s.net); };

	for (const k in netDevs) {
		const d = netDevs[k];
		if (!d) continue;
		if (d.mac) localMacs.add(String(d.mac).toLowerCase());
		(d.ipaddrs || []).forEach((a) => a && a.address && localIps.add(a.address));
	}
	for (const k in (devStatus || {})) {
		const m = devStatus[k]?.macaddr;
		if (m && m !== '00:00:00:00:00:00') localMacs.add(String(m).toLowerCase());
	}
	(ifDump || []).forEach((ifc) => {
		if (!ifc || ifc.interface === 'loopback') return;
		(ifc['ipv4-address'] || []).concat(ifc['ipv6-address'] || []).forEach((a) => a && a.address && localIps.add(a.address));
		(ifc.route || []).forEach((rt) => { if (rt && (rt.target === '0.0.0.0' || rt.target === '::') && rt.nexthop) gwIps.add(rt.nexthop); });
	});

	for (const rawMac in hints) {
		const hnt = hints[rawMac], mLow = String(rawMac).toLowerCase(), macU = mLow.toUpperCase();
		(hnt?.ipaddrs || []).forEach((ip) => { if (gwIps.has(ip)) { nextGw[ip] = { mac: macU, name: hnt.name || '' }; gwMacs.add(mLow); } });
	}
	if (liveArp?.ok) {
		for (const [m, entries] of liveArp.map) {
			entries.forEach(({ ip }) => {
				if (gwIps.has(ip)) {
					if (!nextGw[ip]) nextGw[ip] = { mac: m.toUpperCase(), name: '' };
					gwMacs.add(m);
				}
			});
		}
	}
	gwHosts = nextGw;

	const rawByMac = new Map();
	const ensure = (m) => {
		const k = String(m || '').toLowerCase();
		if (!k || k === '00:00:00:00:00:00') return null;
		let e = rawByMac.get(k);
		if (!e) { e = { mac: k, leaseIp: '', leaseName: '', hintV4: [], hintV6: [], hintName: '', arpEntries: [], wireless: false }; rawByMac.set(k, e); }
		return e;
	};

	(leases.dhcp_leases || []).forEach((l) => {
		const e = l && ensure(l.macaddr);
		if (!e) return;
		if (l.ipaddr) e.leaseIp = l.ipaddr;
		if (l.hostname) e.leaseName = l.hostname;
	});
	for (const rawMac in hints) {
		const hnt = hints[rawMac], e = hnt && ensure(rawMac);
		if (!e) continue;
		if (Array.isArray(hnt.ipaddrs)) hnt.ipaddrs.forEach((ip) => ip && !e.hintV4.includes(ip) && e.hintV4.push(ip));
		if (Array.isArray(hnt.ip6addrs)) hnt.ip6addrs.forEach((ip) => ip && !/^fe80:/i.test(ip) && !e.hintV6.includes(ip) && e.hintV6.push(ip));
		if (hnt.name) e.hintName = hnt.name;
		if (hnt.wireless) e.wireless = true;
	}
	if (liveArp?.ok) {
		for (const [m, entries] of liveArp.map) {
			const e = ensure(m);
			if (e) e.arpEntries = entries;
		}
	}

	const isLanArp = ({ ip, dev }) => {
		if (!ip || ipv4Int(ip) == null || localIps.has(ip) || gwIps.has(ip)) return false;
		if (lanDevs.size) return Boolean(dev && lanDevs.has(dev));
		if (dev && (wanDevs.has(dev) || TUN_DEV.test(dev))) return false;
		return lanNets.length ? onLan(ip) : true;
	};

	const strictArp = Boolean(liveArp?.ok);
	const out = [];
	for (const [mac, e] of rawByMac) {
		if (localMacs.has(mac) || gwMacs.has(mac)) continue;

		let bestIp;
		if (strictArp) {
			const lanEntries = e.arpEntries.filter(isLanArp);
			if (!lanEntries.length) continue;
			bestIp = (lanEntries.find((x) => onLan(x.ip)) || lanEntries[0]).ip;
		} else {
			const allV4 = e.hintV4.concat(e.leaseIp ? [e.leaseIp] : []);
			if (allV4.some((ip) => localIps.has(ip) || gwIps.has(ip))) continue;
			const lanHints = e.hintV4.filter(onLan);
			const nonLeaseLanHint = lanHints.find((ip) => ip !== e.leaseIp);
			const nonLeaseHint = e.hintV4.find((ip) => ip !== e.leaseIp);
			bestIp = nonLeaseLanHint || lanHints[lanHints.length - 1] || nonLeaseHint || e.hintV4[e.hintV4.length - 1] || e.leaseIp || '';
			if (!bestIp && e.hintV6.length && (uciByMac[mac] || e.leaseName)) bestIp = e.hintV6[0];
		}
		if (!bestIp || localIps.has(bestIp) || gwIps.has(bestIp)) continue;

		const uciName = uciByMac[mac] || uciByIp[bestIp] || '';
		const realName = String(uciName || e.hintName || e.leaseName || '').trim();
		const hasName = Boolean(realName);
		const macU = mac.toUpperCase();
		const source = e.wireless ? 'Wi-Fi' : (e.leaseIp ? 'DHCP' : 'ARP');
		out.push({
			mac: macU,
			ip: bestIp,
			name: realName || bestIp,
			hasName,
			type: classifyHost(realName),
			source
		});
	}
	return out.sort((a, b) =>
		(a.hasName !== b.hasName) ? (a.hasName ? -1 : 1) : ipKey(a.ip).localeCompare(ipKey(b.ip))
	);
}

function computeTraffic(advance) {
	if (!advance && lastTraffic) return lastTraffic;
	const members = Object.create(null);
	let comparable = Boolean(lastNet?.members);
	let rxTotal = 0, txTotal = 0, activeLinks = 0, primaryLink = '';
	for (const name in devStatus) {
		const d = devStatus[name];
		if (!d || name === 'lo' || d.type === 'bridge' || d.devtype === 'bridge' || !d.statistics) continue;
		const rx = Number(d.statistics.rx_bytes) || 0, tx = Number(d.statistics.tx_bytes) || 0;
		members[name] = [rx, tx];
		const prev = lastNet?.members?.[name];
		if (!prev || rx < prev[0] || tx < prev[1]) comparable = false;
		rxTotal += rx;
		txTotal += tx;
		if (d.up && d.carrier !== false && !/^(ifb|sit|gre|ip6tnl|teql|docker|veth|br-)/i.test(name)) {
			activeLinks++;
			if (!primaryLink && /^eth|^en|^wan/i.test(name)) primaryLink = name.toUpperCase();
		}
	}
	const now = Date.now();
	let rxRate = 0, txRate = 0, ready = false;
	if (comparable && Object.keys(members).length === Object.keys(lastNet.members).length && now > lastNet.ts) {
		const dt = (now - lastNet.ts) / 1000;
		if (dt >= 0.4 && dt <= 60) {
			rxRate = Math.max(0, (rxTotal - lastNet.rx) / dt);
			txRate = Math.max(0, (txTotal - lastNet.tx) / dt);
			ready = true;
		}
	}
	lastNet = { ts: now, rx: rxTotal, tx: txTotal, members };
	if (ready) {
		tHist.push(rxRate + txRate);
		if (tHist.length > 20) tHist.shift();
	} else if (!tHist.length) tHist.push(0);
	lastTraffic = { rxTotal, txTotal, rxRate, txRate, ready, activeLinks, primaryLink };
	return lastTraffic;
}

function getPhysicalPorts() {
	const devs = devStatus || {}, order = new Map(), names = new Set(Object.keys(devs));
	builtinPorts.forEach((p, i) => { if (p && p.device) { order.set(p.device, i); names.add(p.device); } });
	const isBr = (d) => Boolean(d && (d.type === 'bridge' || d.devtype === 'bridge'));
	let list = [];
	for (const n of names) {
		const d = devs[n];
		if (EXCL_DEV.test(n) || isBr(d) || (!order.has(n) && /[.@]/.test(n))) continue;
		if (PHYS_PORT.test(n) || order.has(n)) list.push(n);
	}
	if (!list.length) {
		for (const n of names) {
			const d = devs[n];
			if (d && !EXCL_DEV.test(n) && !isBr(d) && !/[.@]/.test(n) && (d.devtype === 'ethernet' || d.type === 'Network device')) list.push(n);
		}
	}
	return list.sort((a, b) => {
		const ba = order.has(a) ? order.get(a) : 999, bb = order.has(b) ? order.get(b) : 999;
		return ba !== bb ? ba - bb : a.localeCompare(b, undefined, { numeric: true });
	});
}

function fmtProto(proto) {
	const p = (proto && proto !== 'none') ? String(proto).toLowerCase() : '';
	return p === 'pppoe' ? 'PPPoE' : (p === 'dhcpv6' ? 'DHCPv6' : p.toUpperCase());
}

function resolvePortIface(port) {
	const ifaces = interfaces();
	const devs = devStatus || {};
	const devSet = new Set([port]);

	for (let pass = 0; pass < 4; pass++) {
		let added = false;
		for (const name in devs) {
			if (devSet.has(name)) continue;
			const d = devs[name];
			if (!d) continue;
			const members = d['bridge-members'] || d.ports || [];
			const match = (d.parent && devSet.has(d.parent)) ||
				name.startsWith(port + '.') ||
				(Array.isArray(members) && members.some((m) => devSet.has(m) || String(m).startsWith(port + '.')));
			if (match) {
				devSet.add(name);
				added = true;
			}
		}
		if (!added) break;
	}

	const matched = [];
	const seenIf = new Set();
	for (let pass = 0; pass < 2; pass++) {
		ifaces.forEach((ifc) => {
			if (seenIf.has(ifc.interface)) return;
			const d1 = ifc.device || '', d2 = ifc.l3_device || '';
			if (devSet.has(d1) || devSet.has(d2) || d1.startsWith(port + '.') || d2.startsWith(port + '.')) {
				seenIf.add(ifc.interface);
				matched.push(ifc);
				if (d2) devSet.add(d2);
			}
		});
	}

	if (!matched.length) return { text: tr('未分配', 'Unassigned'), title: tr('未分配', 'Unassigned') };

	const rank = (name) => {
		const n = String(name || '').toLowerCase();
		if (n === 'wan') return 0;
		if (n === 'wan6') return 1;
		if (n === 'lan') return 2;
		if (/^wan/.test(n)) return 3;
		if (/^lan/.test(n)) return 4;
		if (n === 'iptv') return 5;
		return 6;
	};
	matched.sort((a, b) => rank(a.interface) - rank(b.interface) || a.interface.localeCompare(b.interface));

	if (matched.length === 1) {
		const ifc = matched[0], u = String(ifc.interface || '').toUpperCase();
		const dev = ifc.l3_device || ifc.device || '';
		const lbl = (dev && dev !== port && /^br-/i.test(dev)) ? (u + ' (' + dev + ')') : u;
		return { text: lbl, title: dev && dev !== port ? (u + ' (' + dev + ')') : u };
	}

	const names = [];
	matched.forEach((ifc) => {
		const u = String(ifc.interface || '').toUpperCase();
		if (u && !names.includes(u)) names.push(u);
	});
	const full = names.join(' / ');
	const text = names.length > 3 ? names.slice(0, 3).join(' / ') : full;
	return { text, title: full };
}

function buildTopoModel(physPorts) {
	const ifaces = interfaces();
	const devs = devStatus || {}, left = [], seenTun = new Set();
	let defGw = null, wanHasDef = false;

	const addTun = (key, ip, stats, uptime, up) => {
		if (seenTun.has(key)) return;
		seenTun.add(key);
		const name = tunTitle(key);
		left.push({
			id: 'tun:' + key, kind: 'vpn', up, title: name, sub: ip || key,
			dt: name + ' ' + tr('隧道', 'Tunnel') + ' (' + key + ')',
			di: joinDot([ip || tr('未分配地址', 'No IP'), fmtRxTx(stats), uptime ? fmtUptime(uptime) : '']),
			bg: 'VPN', bt: 'is-violet'
		});
	};

	ifaces.forEach((ifc) => {
		const devName = ifc.l3_device || ifc.device || '', nd = netDevs[devName] || {};
		const ownV4 = ifc['ipv4-address']?.[0] || null;
		const v6Addr = (ifc['ipv6-address'] || []).find((a) => a?.address && !/^fe80:/i.test(a.address)) || null;
		const v6Pd = (ifc['ipv6-prefix'] || []).find((a) => a?.address) || null;
		const v6 = v6Addr || v6Pd || (nd.ip6addrs || []).find((a) => a?.address && !/^fe80:/i.test(a.address)) || null;
		const isV6If = /6$/.test(ifc.interface || '') || /^(dhcpv6|6in4|6rd|6to4|dslite|map)$/i.test(ifc.proto || '') || (!ownV4 && Boolean(v6));
		const v4 = isV6If ? null : (ownV4 || nd.ipaddrs?.[0] || null);
		const ip = isV6If ? (v6?.address || '') : (v4 ? v4.address : (v6?.address || ''));
		const cidr = isV6If ? fmtCidr(v6) : (fmtCidr(v4) || fmtCidr(v6));
		const gw = isV6If ? null : (ifc.route || []).find((rt) => rt && rt.target === '0.0.0.0' && rt.nexthop);
		const isTun = isTunnel(devName, ifc);
		const isWan = !isTun && (/^wan/i.test(ifc.interface) || ifc.proto === 'pppoe');
		if (gw && !defGw) defGw = { ip: gw.nexthop, ifc, devName };

		if (isWan) {
			if (!ifc.up && ifc.interface !== 'wan') return;
			if (gw) wanHasDef = true;
			const up = Boolean(ifc.up), proto = fmtProto(ifc.proto);
			const uName = ifc.interface.toUpperCase();
			const pdNote = (isV6If && v6Addr && v6Pd && v6Pd.address !== v6Addr.address) ? ('PD ' + fmtCidr(v6Pd)) : '';
			left.push({
				id: 'if:' + ifc.interface, kind: 'uplink', up, title: uName,
				sub: ip || (gw ? gw.nexthop : (devName || tr('未连接', 'Down'))),
				dt: uName + (proto || devName ? ' (' + joinDot([proto, devName]) + ')' : ''),
				di: joinDot([cidr || (gw ? 'GW ' + gw.nexthop : tr('未分配地址', 'No IP')), pdNote, gw && cidr ? 'GW ' + gw.nexthop : '', ifc.uptime ? tr('运行 ', 'Up ') + fmtUptime(ifc.uptime) : '', fmtRxTx(devs[devName]?.statistics || nd.stats)]),
				bg: up ? tr('在线', 'Online') : tr('离线', 'Offline'), bt: up ? 'is-green' : 'is-neutral'
			});
		} else if (isTun) {
			const key = devName || ifc.interface;
			addTun(key, ip, devs[key]?.statistics || nd.stats, ifc.uptime, Boolean(ifc.up || devs[key]?.up));
		}
	});

	if (defGw && !wanHasDef) {
		const gm = gwHosts[defGw.ip], dns = defGw.ifc['dns-server']?.[0], up = Boolean(defGw.ifc.up);
		left.unshift({
			id: 'gw:' + defGw.ip, kind: 'uplink', up, title: tr('上游网关', 'Upstream GW'), sub: defGw.ip,
			dt: tr('上游网关', 'Upstream Gateway') + (defGw.devName ? ' (' + defGw.devName + ')' : ''),
			di: joinDot([defGw.ip, gm?.mac ? 'MAC ' + gm.mac : '', dns ? 'DNS ' + dns : '']),
			bg: gm?.mac ? 'ARP' : (up ? tr('在线', 'Online') : tr('离线', 'Offline')), bt: up ? 'is-green' : 'is-neutral'
		});
	}

	for (const key of new Set(Object.keys(devs).concat(Object.keys(netDevs || {})))) {
		if (TUN_DEV.test(key)) {
			const d = devs[key] || {}, nd = netDevs[key] || {};
			addTun(key, nd.ipaddrs?.[0]?.address || '', d.statistics || nd.stats, 0, Boolean(d.up || nd.up));
		}
	}

	const linkCount = left.filter((n) => n.up).length || left.length;
	if (!left.length) {
		left.push({
			id: 'no-up', kind: 'muted', up: false, title: tr('无上行链路', 'No Uplink'), sub: tr('未检测到网关', 'No gateway'),
			dt: tr('上行链路', 'Uplink'), di: tr('当前未配置 WAN 或默认网关', 'No WAN or default gateway detected'),
			bg: tr('离线', 'Offline'), bt: 'is-neutral'
		});
	}

	const lanIf = ifaces.find((i) => i.interface === 'lan') || ifaces.find((i) => !/^wan/i.test(i.interface) && !TUN_DEV.test(i.l3_device || i.device || i.interface));
	const lanDev = lanIf ? (lanIf.l3_device || lanIf.device || '') : 'br-lan';
	const lanV4 = lanIf?.['ipv4-address']?.[0] || netDevs[lanDev]?.ipaddrs?.[0] || null;
	const lanIp = lanV4?.address || location.hostname || '—';
	const lanCidr = lanV4?.mask ? (lanIp + '/' + lanV4.mask) : lanIp;
	const upPorts = physPorts.filter((p) => devs[p]?.up && devs[p].carrier !== false);
	const pSum = upPorts.length === 1
		? (upPorts[0] + (fmtSpeed(devs[upPorts[0]]?.speed || netDevs[upPorts[0]]?.link?.speed, true) ? ' ' + fmtSpeed(devs[upPorts[0]]?.speed || netDevs[upPorts[0]]?.link?.speed, true) : ''))
		: (upPorts.length > 1 ? upPorts.length + ' ' + tr('口在线', 'ports') : (physPorts.length ? tr('网口离线', 'Ports down') : ''));
	const upStr = sysInfo?.uptime ? fmtUptime(sysInfo.uptime) : '';
	const hostTitle = board?.hostname || 'LxinWrt';

	const center = {
		id: 'self', kind: 'router', up: true, title: hostTitle, sub: lanIp, sub2: joinDot([pSum, upStr]),
		dt: hostTitle + ' (' + joinDot([tr('本机', 'Router'), lanDev]) + ')',
		di: joinDot([lanCidr, upStr ? tr('运行 ', 'Up ') + upStr : '', defGw ? tr('网关 ', 'GW ') + defGw.ip : '']),
		bg: tr('在线', 'Online'), bt: 'is-green'
	};

	const list = hosts || [], right = [];
	if (!list.length) {
		right.push({
			id: 'idle', kind: 'muted', up: false, title: tr('暂无终端', 'No Clients'), sub: tr('局域网空闲', 'LAN Idle'),
			dt: tr('局域网终端', 'LAN Clients'), di: tr('当前无在线下游终端设备', 'No active downstream clients detected'),
			bg: '0', bt: 'is-neutral'
		});
	} else {
		const over = list.length > 5;
		(over ? list.slice(0, 4) : list).forEach((c) => {
			const lbl = clientName(c);
			const sub = c.hasName ? (c.ip || c.mac) : (lbl === c.mac ? c.source : c.mac);
			right.push(Object.assign({ id: 'c:' + c.mac, kind: 'client', up: true, title: lbl, sub }, clientDet(c)));
		});
		if (over) {
			const rest = list.length - 4;
			right.push({
				id: 'more', kind: 'more', up: true,
				title: tr('+' + rest + ' 台终端', '+' + rest + ' more'), sub: tr('查看全部终端', 'View all clients'),
				dt: tr('更多在线终端', 'Additional Clients') + ' (' + rest + ')',
				di: tr('共 ' + list.length + ' 台在线终端，点击下方终端表查看详情', list.length + ' total clients — select a row below for details'),
				bg: String(list.length), bt: 'is-neutral'
			});
		}
	}
	return { left, center, right, linkCount, clientCount: list.length };
}

function syncTopoSel() {
	elTopoSvg.querySelectorAll('.lx-topo-node').forEach((g) => g.classList.toggle('is-selected', g.dataset.nid === selTopo));
	const activeMac = selTopo.startsWith('c:') ? selTopo.slice(2) : selOverflowMac;
	for (const [mac, e] of rowPool) e.el.classList.toggle('is-selected', Boolean(activeMac && mac === activeMac));

	let det = null;
	if (selTopo === 'more' && selOverflowMac && Array.isArray(hosts)) {
		const c = hosts.find((x) => x.mac === selOverflowMac);
		if (c) det = clientDet(c);
		else selOverflowMac = null;
	}
	if (!det) det = topoMap.get(selTopo) || topoMap.get('self');
	if (!det) return;
	setText(elDetTitle, det.dt);
	setText(elDetInfo, det.di);
	setClass(elDetBadge, 'lx-pill ' + (det.bt || 'is-neutral'));
	setText(elDetBadge, det.bg);
}

function renderTopology(physPorts) {
	const m = buildTopoModel(physPorts);
	topoMap = new Map();
	m.left.forEach((n) => topoMap.set(n.id, n));
	topoMap.set('self', m.center);
	m.right.forEach((n) => topoMap.set(n.id, n));
	if (!topoMap.has(selTopo)) { selTopo = 'self'; selOverflowMac = null; }

	const anyUp = m.left.some((n) => n.up);
	const txt = tr(
		m.linkCount + ' 链路 · ' + m.clientCount + ' 终端',
		m.linkCount + (m.linkCount === 1 ? ' link' : ' links') + ' · ' + m.clientCount + (m.clientCount === 1 ? ' client' : ' clients')
	);
	setClass(elTopoPill, 'lx-pill ' + (anyUp ? 'is-green' : 'is-neutral'));
	if (!elTopoPill.firstElementChild) {
		elTopoPill.textContent = '';
		elTopoPill.appendChild(h('span', 'lx-dot-inline')).style.display = anyUp ? '' : 'none';
		elTopoPill.appendChild(D.createTextNode(txt));
	} else {
		elTopoPill.firstElementChild.style.display = anyUp ? '' : 'none';
		if (elTopoPill.lastChild?.nodeType === 3) { if (elTopoPill.lastChild.data !== txt) elTopoPill.lastChild.data = txt; }
		else elTopoPill.appendChild(D.createTextNode(txt));
	}

	const W = 540, lx = 10, lw = 140, lh = 48, lg = 12, cx = 204, cw = 132, ch = 80, rx = 390, rw = 140, rh = 42, rg = 8;
	const lTot = m.left.length * lh + Math.max(0, m.left.length - 1) * lg;
	const rTot = m.right.length * rh + Math.max(0, m.right.length - 1) * rg;
	const H = Math.max(166, Math.max(lTot, rTot, ch) + 20), midY = H / 2;

	const sig = [
		H,
		m.left.map((n) => n.id + n.kind + n.up + n.title + n.sub).join(';'),
		m.center.title + m.center.sub + Boolean(m.center.sub2),
		m.right.map((n) => n.id + n.kind + n.title + n.sub).join(';')
	].join('#');

	if (sig !== lastTopoSig) {
		lastTopoSig = sig;
		setA(elTopoSvg, 'viewBox', `0 0 ${W} ${H}`);
		elTopoSvg.style.height = H + 'px';

		const frag = D.createDocumentFragment();
		const x1L = lx + lw, cL = (x1L + cx) / 2, x1R = cx + cw, cR = (x1R + rx) / 2;

		m.left.forEach((n, i) => {
			const ny = midY - lTot / 2 + lh / 2 + i * (lh + lg);
			const cls = 'lx-topo-line' + (n.kind === 'vpn' ? ' is-vpn' : (n.kind === 'muted' ? ' is-muted' : (n.up ? ' is-active' : '')));
			frag.appendChild(svgEl('path', { 'class': cls, d: `M ${x1L} ${ny} C ${cL} ${ny}, ${cL} ${midY}, ${cx} ${midY}` }));
		});
		m.right.forEach((n, i) => {
			const ny = midY - rTot / 2 + rh / 2 + i * (rh + rg);
			frag.appendChild(svgEl('path', { 'class': 'lx-topo-line' + (n.kind === 'muted' ? ' is-muted' : ''), d: `M ${x1R} ${midY} C ${cR} ${midY}, ${cR} ${ny}, ${rx} ${ny}` }));
		});

		const addNode = (id, cls, x, y, w, bh, rxv, dotCls, lbl, s1, s2) => {
			const chd = [svgEl('rect', { 'class': 'lx-topo-box', x, y, width: w, height: bh, rx: rxv })];
			const tip = svgEl('title', {});
			tip.textContent = joinDot([lbl, s1, s2]);
			chd.push(tip);
			if (dotCls) chd.push(svgEl('circle', { 'class': 'lx-topo-dot ' + dotCls, cx: x + 16, cy: y + (s2 ? 20 : 18), r: 3.5 }));
			chd.push(svgText({ 'class': 'lx-topo-lbl', x: x + (dotCls ? 26 : 12), y: y + (s2 ? 23 : (dotCls ? 21 : 18)) }, truncVis(lbl, dotCls ? (s2 ? 11 : 12) : 16)));
			chd.push(svgText({ 'class': 'lx-topo-sub', x: x + 12, y: y + (s2 ? 43 : (dotCls ? 37 : 33)) }, truncVis(s1, s2 ? 17 : 18)));
			if (s2 !== undefined) chd.push(svgText({ 'class': 'lx-topo-sub', x: x + 12, y: y + 61 }, truncVis(s2 || '—', 17)));
			frag.appendChild(svgEl('g', { 'class': 'lx-topo-node' + (cls ? ' ' + cls : ''), 'data-nid': id, 'tabindex': '0', 'role': 'button' }, chd));
		};

		m.left.forEach((n, i) => addNode(n.id, '', lx, midY - lTot / 2 + i * (lh + lg), lw, lh, 10, n.kind === 'vpn' ? 'is-vpn' : (n.up ? 'is-up' : 'is-down'), n.title, n.sub));
		addNode('self', '', cx, midY - ch / 2, cw, ch, 12, 'is-up', m.center.title, m.center.sub, m.center.sub2);
		m.right.forEach((n, i) => addNode(n.id, n.kind === 'more' ? 'is-more' : '', rx, midY - rTot / 2 + i * (rh + rg), rw, rh, 9, '', n.title, n.sub));

		elTopoSvg.textContent = '';
		elTopoSvg.appendChild(frag);
	} else {
		const center = elTopoSvg.querySelector('[data-nid="self"]');
		setText(center.lastElementChild, truncVis(m.center.sub2 || '—', 17));
		setText(center.querySelector('title'), joinDot([m.center.title, m.center.sub, m.center.sub2]));
	}
	syncTopoSel();
}

function updatePortDetail(physPorts) {
	if (!selPort || !physPorts.includes(selPort)) return;
	const d = devStatus?.[selPort] || {}, nd = netDevs?.[selPort] || {};
	const isUp = Boolean(d.up && d.carrier !== false), st = d.statistics || nd.stats || {};
	const raw = d.speed || nd.link?.speed, mbps = parseSpeed(raw);
	const isHalf = /H$/i.test(String(raw || '')) || nd.link?.duplex === 'half';
	const spdTxt = mbps ? (mbps + ' Mb/s ' + (isHalf ? tr('半双工', 'Half') : tr('全双工', 'Full'))) : tr('已连接', 'Connected');

	const ifaceInfo = resolvePortIface(selPort);
	const spdFull = isUp ? spdTxt : tr('未连接', 'Disconnected');
	const rxTxt = '↓ ' + fmtBytes(st.rx_bytes || 0);
	const txTxt = '↑ ' + fmtBytes(st.tx_bytes || 0);

	setText(elPortKv[0].k, tr('协商速率', 'Link Speed'));
	setText(elPortKv[0].v, spdFull);
	elPortKv[0].v.title = spdFull;
	setText(elPortKv[1].k, tr('所属接口', 'Interface'));
	setText(elPortKv[1].v, ifaceInfo.text);
	elPortKv[1].v.title = ifaceInfo.title;
	setText(elPortKv[2].k, tr('累计接收', 'RX'));
	setText(elPortKv[2].v, rxTxt);
	elPortKv[2].v.title = rxTxt;
	setText(elPortKv[3].k, tr('累计发送', 'TX'));
	setText(elPortKv[3].v, txTxt);
	elPortKv[3].v.title = txTxt;
}

function renderPorts(physPorts) {
	const devs = devStatus || {};
	let upCount = 0, firstUp = null;
	physPorts.forEach((n) => { if (devs[n]?.up && devs[n].carrier !== false) { upCount++; if (!firstUp) firstUp = n; } });
	if (!selPort || !physPorts.includes(selPort)) selPort = firstUp || physPorts[0] || null;

	setClass(elPortPill, 'lx-pill ' + (upCount > 0 ? 'is-green' : 'is-neutral'));
	setText(elPortPill, upCount + '/' + physPorts.length + ' ' + tr('在线', 'Up'));

	if (!physPorts.length) {
		if (!elPortBank.querySelector('.lx-empty-row')) {
			portPool.clear();
			elPortBank.replaceChildren(h('div', 'lx-empty-row', [tr('未检测到物理网口', 'No physical ports')]));
			for (const { v } of elPortKv) { setText(v, '—'); v.removeAttribute('title'); }
		}
		return;
	}
	if (elPortBank.querySelector('.lx-skel, .lx-empty-row')) { elPortBank.textContent = ''; portPool.clear(); }

	prunePool(portPool, new Set(physPorts));
	physPorts.forEach((name, idx) => {
		const d = devs[name] || {}, nd = netDevs[name] || {};
		const isUp = Boolean(d.up && d.carrier !== false), raw = d.speed || nd.link?.speed;
		const mbps = parseSpeed(raw), spd = fmtSpeed(raw, false);

		let e = portPool.get(name);
		if (!e) {
			const idxEl = h('span', '', ['#' + (idx + 1)]), spdEl = h('span', 'lx-rj45-spd lx-mono');
			const el = E('button', { 'type': 'button', 'class': 'lx-rj45', 'data-port': name }, [
				h('div', 'lx-rj45-top', [idxEl, E('span', { 'class': 'lx-rj45-led', 'aria-hidden': 'true' })]),
				h('div', 'lx-rj45-jack', [0, 1, 2, 3].map(() => h('span', 'lx-rj45-pin'))),
				h('span', 'lx-rj45-name lx-mono', [name]),
				spdEl
			]);
			e = { el, idxEl, spdEl };
			portPool.set(name, e);
		}
		setText(e.idxEl, '#' + (idx + 1));
		setClass(e.el, 'lx-rj45' + (isUp ? ' is-up' : '') + (isUp && mbps >= 2500 ? ' is-multi' : '') + (name === selPort ? ' is-selected' : ''));
		setText(e.spdEl, isUp ? (spd || 'Up') : tr('未连接', 'Down'));
		placeNode(elPortBank, e.el, idx);
	});
	updatePortDetail(physPorts);
}

function renderClientsTable() {
	const list = hosts || [];
	const q = clientQuery.trim().toLowerCase();
	const showSearch = list.length > 6 || Boolean(q);
	if (elClientSearch) elClientSearch.style.display = showSearch ? '' : 'none';

	const filtered = q ? list.filter((c) =>
		clientName(c).toLowerCase().includes(q) ||
		(c.ip || '').toLowerCase().includes(q) ||
		(c.mac || '').toLowerCase().includes(q) ||
		(c.source || '').toLowerCase().includes(q)
	) : list;

	setText(elClientsPill, q ? (filtered.length + ' / ' + list.length) : String(list.length));
	if (elClientsBody.querySelector('.lx-skel, .lx-empty-tr')) { elClientsBody.textContent = ''; rowPool.clear(); }

	if (!filtered.length) {
		rowPool.clear();
		elClientsBody.textContent = '';
		const msg = list.length ? tr('无匹配终端', 'No matching clients') : tr('暂无在线终端', 'No connected clients');
		elClientsBody.appendChild(h('tr', 'lx-empty-tr', [E('td', { 'class': 'lx-empty-row', 'colspan': '4' }, [msg])]));
		if (elClientsFoot) elClientsFoot.style.display = 'none';
		return;
	}

	const canCollapse = filtered.length > 10;
	const visible = (canCollapse && !clientsExpanded) ? filtered.slice(0, 10) : filtered;
	prunePool(rowPool, new Set(visible.map((c) => c.mac)));
	const activeMac = selTopo.startsWith('c:') ? selTopo.slice(2) : selOverflowMac;

	visible.forEach((c, idx) => {
		const lbl = clientName(c), type = c.type || 'pc';
		let e = rowPool.get(c.mac);
		if (!e) {
			const avEl = h('span', 'lx-client-av', [deviceTypeIcon(type)]);
			const nameEl = h('span', 'lx-client-name');
			const ipEl = h('td', 'lx-client-ip lx-mono'), srcEl = h('span', 'lx-pill');
			const el = E('tr', { 'class': 'lx-crow', 'data-mac': c.mac }, [
				h('td', '', [h('div', 'lx-client-cell', [avEl, nameEl])]), ipEl, h('td', 'lx-client-mac lx-mono', [c.mac]), h('td', '', [srcEl])
			]);
			e = { el, avEl, type, nameEl, ipEl, srcEl };
			rowPool.set(c.mac, e);
		} else if (e.type !== type) {
			e.type = type;
			e.avEl.textContent = '';
			e.avEl.appendChild(deviceTypeIcon(type));
		}
		setText(e.nameEl, lbl);
		e.nameEl.title = lbl;
		setClass(e.nameEl, 'lx-client-name' + (c.hasName ? '' : ' lx-mono'));
		setText(e.ipEl, c.ip || '—');
		setClass(e.srcEl, 'lx-pill ' + srcTone(c.source));
		setText(e.srcEl, c.source);
		e.el.classList.toggle('is-selected', Boolean(activeMac && c.mac === activeMac));
		placeNode(elClientsBody, e.el, idx);
	});

	if (elClientsFoot && elClientsToggle) {
		elClientsFoot.style.display = canCollapse ? '' : 'none';
		if (canCollapse) {
			setText(elClientsToggle, clientsExpanded
				? tr('收起', 'Collapse to 10')
				: tr('展开全部 ' + filtered.length + ' 台终端', 'Show all ' + filtered.length + ' clients'));
		}
	}
}

function patchHeader() {
	const dev = formatDevice(board) || (staticDone ? 'OpenWrt' : '');
	if (dev && elDevice) { setText(elDevice, dev); elDevice.title = dev; }
	const sub = formatSub(board);
	if (sub && elSub) { setText(elSub, sub); elSub.title = sub; }
}

function patchCpuAndSys(advance) {
	const info = sysInfo || {};
	const loadArr = Array.isArray(info.load) ? info.load.map((v) => (v / 65536).toFixed(2)) : null;
	const val = cpuPct != null ? (Math.round(cpuPct) + '%') : (loadArr ? loadArr[0] : '0%');
	if (advance) {
		cHist.push(cpuPct != null ? cpuPct : (loadArr ? Math.min(100, parseFloat(loadArr[0]) * 25) : 0));
		if (cHist.length > 20) cHist.shift();
	}
	const badge = joinDot([tempStr, cpuCores]) || (loadArr ? ('Load ' + loadArr[0]) : tr('正常', 'OK'));
	const tone = (cpuPct != null && cpuPct >= 80) ? 'is-rose' : ((cpuPct != null && cpuPct >= 50) ? 'is-amber' : 'is-blue');
	setClass(elCBadge, 'lx-pill ' + tone);
	setText(elCBadge, badge);
	setText(elCVal, val);
	setText(elCMeta, loadArr ? (tr('负载 ', 'Load ') + loadArr.join(' · ')) : tr('运行正常', 'Normal'));
	patchDotMatrix(elCDots, cHist, 'is-blue', 100);
	setText(elSMeta, tr('已运行 ', 'Uptime ') + fmtUptime(info.uptime));
}

function renderNetInfo(physPorts) {
	if (!elNiIp) return;
	const ifaces = interfaces();
	const devs = devStatus || {};
	const wanIfs = ifaces.filter((i) => (/^wan/i.test(i.interface) || i.proto === 'pppoe') && !TUN_DEV.test(i.l3_device || i.device || i.interface));
	const wan4 = wanIfs.find((i) => i.interface === 'wan') || wanIfs.find((i) => i['ipv4-address']?.length) || wanIfs.find((i) => i.up) || wanIfs[0] || null;
	const wan6 = wanIfs.find((i) => i.interface === 'wan6') || wanIfs.find((i) => (i['ipv6-address'] || []).some((a) => a && !/^fe80:/i.test(a.address)) || i['ipv6-prefix']?.length) || null;
	const lanIf = ifaces.find((i) => i.interface === 'lan') || ifaces.find(isLanInterface) || null;

	const primary = wan4 || lanIf;
	const up = Boolean(primary?.up);
	const rawProto = (primary?.proto && primary.proto !== 'none') ? String(primary.proto).toLowerCase() : 'static';
	const proto = rawProto === 'pppoe' ? 'PPPoE' : (rawProto === 'dhcpv6' ? 'DHCPv6' : rawProto.toUpperCase());
	const upStr = primary?.uptime ? fmtUptime(primary.uptime) : '';
	const devName = primary ? (primary.l3_device || primary.device || '') : '';
	const gwRoute = (primary?.route || []).find((rt) => rt && rt.target === '0.0.0.0' && rt.nexthop);
	const gwIp = gwRoute?.nexthop || primary?.['ipv4-address']?.[0]?.ptpaddress || '';
	const isBypass = !wan4 && Boolean(lanIf && gwIp);

	setClass(elNiDot, 'lx-ni-dot' + (up ? ' is-up' : ''));
	setText(elNiMode, primary ? proto : tr('未配置', 'Unconfigured'));
	elNiTag.style.display = isBypass ? '' : 'none';
	setText(elNiUp, upStr);
	elNiUp.style.display = upStr ? '' : 'none';

	const priV4Obj = primary?.['ipv4-address']?.[0] || netDevs[devName]?.ipaddrs?.[0] || null;
	const lanV4Obj = lanIf?.['ipv4-address']?.[0] || netDevs[lanIf?.l3_device || 'br-lan']?.ipaddrs?.[0] || null;
	const ipMain = priV4Obj?.address || lanV4Obj?.address || '—';
	const ipMask = priV4Obj?.mask != null ? ('/' + priV4Obj.mask) : (lanV4Obj?.mask != null && !priV4Obj ? ('/' + lanV4Obj.mask) : '');
	setText(elNiIp, ipMain);
	setText(elNiMask, ipMask);
	elNiMask.style.display = ipMask ? '' : 'none';
	setText(elNiIfChip, devName || '—');
	elNiIfChip.style.display = devName ? '' : 'none';

	setText(elNiGw, gwIp || '—');
	elNiGw.classList.toggle('is-muted', !gwIp);

	if (wan4 && lanV4Obj?.address) {
		const lanCidr = fmtCidr(lanV4Obj);
		elNiSecRow.style.display = '';
		setText(elNiSecLbl, tr('局域网', 'LAN'));
		setText(elNiSecVal, lanCidr);
	} else {
		const upPorts = (physPorts || []).filter((p) => devs[p]?.up && devs[p].carrier !== false);
		if (upPorts.length) {
			const parts = upPorts.slice(0, 2).map((p) => {
				const spd = fmtSpeed(devs[p]?.speed || netDevs[p]?.link?.speed, false);
				return spd ? (p + ' · ' + spd) : p;
			});
			elNiSecRow.style.display = '';
			setText(elNiSecLbl, tr('物理出口', 'Uplink'));
			setText(elNiSecVal, parts.join(', '));
		} else {
			elNiSecRow.style.display = 'none';
		}
	}

	const dnsAll = [];
	const addDns = (arr) => (arr || []).forEach((ip) => {
		const s = String(ip || '').trim();
		addDnsAddress(dnsAll, s);
	});
	if (wan4?.up) addDns(wan4['dns-server']);
	if (wan6?.up) addDns(wan6['dns-server']);
	wanIfs.forEach((i) => { if (i.up) addDns(i['dns-server']); });
	if (lanIf?.up) addDns(lanIf['dns-server']);
	if (!dnsAll.length) addDns(resolvDns);

	const dns4 = dnsAll.filter((d) => !d.includes(':'));
	const dns6 = dnsAll.filter((d) => d.includes(':'));
	const shownDns = dns4.slice(0, 2).concat(dns6.slice(0, 2));
	const dnsSig = shownDns.join('|') + '#' + dnsAll.join(',');
	if (dnsSig !== lastDnsSig) {
		lastDnsSig = dnsSig;
		elNiDns.textContent = '';
		elNiDns.title = dnsAll.join(', ');
		if (shownDns.length) {
			shownDns.forEach((ip) => elNiDns.appendChild(E('span', { 'class': 'lx-ni-chip lx-mono', 'title': ip }, [ip])));
		} else {
			elNiDns.appendChild(h('span', 'lx-ni-val is-muted', ['—']));
		}
	}

	const findGlobalV6 = (ifc) => {
		if (!ifc) return '';
		const a = (ifc['ipv6-address'] || []).find((x) => x?.address && !/^fe80:/i.test(x.address));
		if (a) return fmtCidr(a);
		const la = (ifc['ipv6-prefix-assignment'] || []).find((x) => x?.['local-address']?.address);
		return la ? fmtCidr(la['local-address']) : '';
	};
	const v6Addr = findGlobalV6(wan6) || findGlobalV6(wan4) || findGlobalV6(lanIf);
	const pdObj = wan6?.['ipv6-prefix']?.[0] || lanIf?.['ipv6-prefix-assignment']?.[0] || null;
	const v6Pd = pdObj?.address ? (pdObj.address + '/' + pdObj.mask) : '';

	if (v6Addr || v6Pd) {
		const mainV6 = v6Addr || v6Pd;
		setText(elNiV6Main, mainV6);
		elNiV6Main.title = mainV6;
		elNiV6Main.classList.remove('is-muted');
		if (v6Addr && v6Pd) {
			const pdTxt = 'PD ' + v6Pd;
			setText(elNiV6Sub, pdTxt);
			elNiV6Sub.title = pdTxt;
			elNiV6Sub.style.display = '';
		} else {
			elNiV6Sub.style.display = 'none';
		}
	} else {
		setText(elNiV6Main, tr('未分配', 'Not assigned'));
		elNiV6Main.title = '';
		elNiV6Main.classList.add('is-muted');
		elNiV6Sub.style.display = 'none';
	}

	const tuns = [];
	const seenTun = new Set();
	ifaces.forEach((ifc) => {
		const d = ifc.l3_device || ifc.device || '';
		if (!(isTunnel(d, ifc))) return;
		const key = d || ifc.interface;
		if (seenTun.has(key)) return;
		seenTun.add(key);
		if (!(ifc.up || devs[key]?.up)) return;
		const ip = ifc['ipv4-address']?.[0]?.address || netDevs[key]?.ipaddrs?.[0]?.address || '';
		tuns.push({ name: tunTitle(key), ip });
	});
	for (const key of new Set(Object.keys(devs).concat(Object.keys(netDevs || {})))) {
		if (!TUN_DEV.test(key) || seenTun.has(key)) continue;
		const d = devs[key] || {}, nd = netDevs[key] || {};
		if (!(d.up || nd.up)) continue;
		seenTun.add(key);
		tuns.push({ name: tunTitle(key), ip: nd.ipaddrs?.[0]?.address || '' });
	}

	elNiTunRow.style.display = tuns.length ? '' : 'none';
	const tunSig = tuns.map((t) => t.name + ':' + t.ip).join('|');
	if (tunSig !== lastTunSig) {
		lastTunSig = tunSig;
		elNiTuns.textContent = '';
		tuns.forEach((t) => {
			elNiTuns.appendChild(h('span', 'lx-ni-tun', [
				h('span', 'lx-ni-dot is-up'),
				h('span', 'lx-ni-tun-name', [t.name]),
				t.ip ? h('span', 'lx-ni-tun-ip lx-mono', [t.ip]) : null
			]));
		});
	}
}

function scheduleLower() {
	if (lowerFrame) return;
	lowerFrame = requestAnimationFrame(() => {
		lowerFrame = null;
		if (rawHints) hosts = collectHosts(rawHints, rawLeases || {}, arpState);
		patchSecondary();
	});
}

function patchLower() {
	const physPorts = getPhysicalPorts();
	renderTopology(physPorts);
	renderPorts(physPorts);
	renderNetInfo(physPorts);
}

function patchCore(advance, trafficValid = advance) {
	patchHeader();
	if (devStatus) {
		const t = computeTraffic(trafficValid);
		setText(elTBadge, t.primaryLink || (t.activeLinks > 0 ? (t.activeLinks + ' UP') : '—'));
		setText(elTVal, fmtRate(t.ready ? (t.rxRate + t.txRate) : 0));
		setText(elTRx, '↓ ' + fmtRate(t.rxRate));
		setText(elTTx, '↑ ' + fmtRate(t.txRate));
		setText(elTMeta, tr('累计 ', 'Total ') + '↓ ' + fmtBytes(t.rxTotal) + ' · ↑ ' + fmtBytes(t.txTotal));
		patchDotMatrix(elTDots, tHist, 'is-orange', 0);
	}
	if (sysInfo) {
		patchCpuAndSys(advance);
		const mem = sysInfo.memory || {};
		const total = Number(mem.total) || 0, buf = Number(mem.buffered) || 0, cached = Number(mem.cached) || 0;
		const avail = Number(mem.available) || ((Number(mem.free) || 0) + buf + cached);
		const used = Math.max(0, total - avail);
		const pct = total > 0 ? Math.min(100, (used / total) * 100) : 0;
		const bPct = total > 0 ? Math.min(100 - pct, (buf / total) * 100) : 0;
		const cPct = total > 0 ? Math.min(100 - pct - bPct, (cached / total) * 100) : 0;
		setClass(elMBadge, 'lx-pill ' + (pct >= 85 ? 'is-rose' : (pct >= 65 ? 'is-amber' : 'is-green')));
		setText(elMBadge, pct.toFixed(1) + '%');
		setText(elMVal, fmtMemPair(used, total));
		setText(elMMeta, tr('可用 ', 'Avail ') + fmtBytes(avail) + ' · ' + tr('缓存 ', 'Cache ') + fmtBytes(cached + buf));
		setWidth(elMUsed, pct);
		setWidth(elMBuf, bPct);
		setWidth(elMCache, cPct);
	}
	const ctPct = ctMax > 0 ? Math.min(100, (ctCount / ctMax) * 100) : 0;
	setText(elSCtText, ctMax > 0 ? (ctCount + ' / ' + ctMax) : String(ctCount || '—'));
	setWidth(elSCtBar, Math.max(ctCount > 0 ? 4 : 0, ctPct));
}

function patchSecondary() {
	setText(elSVal, String((hosts || []).length));
	renderClientsTable();
	if (devStatus) patchLower();
}

function pollCore() {
	if (coreBusy || D.hidden) return Promise.resolve();
	coreBusy = true;
	const gen = generation;
	return Promise.all([
		rDef(callSystemInfo, null), rDef(callDeviceStatus, null),
		readTrim('/proc/stat'), readTrim('/sys/class/thermal/thermal_zone0/temp'),
		readTrim('/proc/sys/net/netfilter/nf_conntrack_count'), readTrim('/proc/sys/net/netfilter/nf_conntrack_max')
	]).then(([info, devs, procStat, thermal, ctC, ctM]) => {
		if (gen !== generation) return;
		const first = !devStatus && devs;
		if (info) sysInfo = info;
		if (devs) devStatus = devs;
		if (ctC) ctCount = Number(ctC) || 0;
		if (ctM) ctMax = Number(ctM) || 0;
		const liveTemp = parseThermal(thermal);
		if (liveTemp) tempStr = liveTemp;
		const curCpu = parseProcStat(procStat);
		if (curCpu) {
			if (lastCpu && curCpu.total > lastCpu.total) {
				const dt = curCpu.total - lastCpu.total, di = Math.max(0, curCpu.idle - lastCpu.idle);
				cpuPct = Math.min(100, Math.max(0, ((dt - di) / dt) * 100));
			}
			lastCpu = curCpu;
		}
		patchCore(Boolean(curCpu), Boolean(devs));
		if (first) scheduleLower();
		saveSnap();
	}).finally(() => { if (gen === generation) coreBusy = false; });
}

function pollSecondary() {
	if (secBusy || D.hidden) return Promise.resolve();
	secBusy = true;
	const gen = generation;
	return Promise.all([
		rDef(callNetworkDevices), rDef(callHostHints), rDef(callDHCPLeases),
		readTrim('/proc/net/arp'),
		rDef(callInterfaceDump, null),
		(ifDump || []).some((i) => i?.up && i['dns-server']?.length) ? Promise.resolve('') : readTrim('/tmp/resolv.conf.d/resolv.conf.auto')
	]).then(([nDevs, hints, leases, arpRaw, ifRes, resolvRaw]) => {
		if (gen !== generation) return;
		if (Array.isArray(ifRes?.interface)) ifDump = ifRes.interface;
		netDevs = nDevs || {};
		rawHints = hints || {};
		rawLeases = leases || {};
		arpState = parseProcArp(arpRaw);
		if (resolvRaw) resolvDns = parseResolvConf(resolvRaw);
		scheduleLower();
		saveSnap();
	}).finally(() => { if (gen === generation) secBusy = false; });
}

function loadUciHosts() {
	const gen = generation;
	const u = (typeof uci !== 'undefined' && uci?.load) ? uci : L?.uci;
	if (!u?.load) return;
	L.resolveDefault(u.load('dhcp'), null).then(() => {
		if (gen !== generation) return;
		const byMac = {}, byIp = {};
		try {
			(u.sections('dhcp', 'host') || []).forEach((s) => {
				const name = s?.name ? String(s.name).trim() : '';
				if (!name) return;
				const macs = Array.isArray(s.mac) ? s.mac : (s.mac ? String(s.mac).split(/\s+/) : []);
				macs.forEach((m) => { const k = String(m || '').trim().toLowerCase(); if (k) byMac[k] = name; });
				if (s.ip) byIp[String(s.ip).trim()] = name;
			});
			(u.sections('dhcp', 'domain') || []).forEach((s) => {
				const name = s?.name ? String(s.name).trim() : '';
				const ip = s?.ip ? String(s.ip).trim() : '';
				if (name && ip && !byIp[ip]) byIp[ip] = name;
			});
		} catch {}
		uciByMac = byMac;
		uciByIp = byIp;
		if (rawHints) {
			scheduleLower();
			saveSnap();
		}
	});
}

function resolveNavLinks() {
	const gen = generation;
	const menu = (typeof ui !== 'undefined' && ui?.menu?.load) ? ui.menu : L?.ui?.menu;
	if (!menu?.load) return;
	menu.load().then((tree) => {
		if (gen !== generation) return;
		const bind = (el, url) => {
			if (!el) return;
			if (url) { setA(el, 'href', url); el.style.display = ''; }
			else { el.removeAttribute('href'); el.style.display = 'none'; }
		};
		const networkUrl = resolveMenuUrl(tree, [['admin', 'network', 'network']]);
		bind(elManageLink, networkUrl);
		bind(elIfaceLink, networkUrl);
		bind(elRoutesLink, resolveMenuUrl(tree, [['admin', 'status', 'routesj'], ['admin', 'status', 'routes'], ['admin', 'network', 'routes']]));
	}).catch(() => {});
}

function loadStaticMeta() {
	const gen = generation;
	if (staticDone && board && board.hostname) return;
	Promise.all([
		rDef(callSystemBoard, null), rDef(callBuiltinPorts, null), rDef(callCPUInfo, null),
		tempStr ? null : rDef(callTempInfo, null)
	]).then(([b, ports, cpuInfo, tempInfo]) => {
		if (gen !== generation) return;
		if (b && b.hostname) board = b;
		if (Array.isArray(ports) && ports.length) builtinPorts = ports;
		const infoStr = cpuInfo?.cpuinfo ? String(cpuInfo.cpuinfo) : '';
		const tStr = tempInfo?.tempinfo ? String(tempInfo.tempinfo) : '';
		const tm = (infoStr + ' ' + tStr).match(/(-?\d+(?:\.\d+)?)\s*°?\s*C/i);
		const cm = infoStr.match(/x\s*(\d+)/i);
		if (cm) cpuCores = cm[1] + 'C';
		if (!tempStr && tm) tempStr = tm[1] + '°C';
		staticDone = Boolean(b || ports || cpuInfo || tempInfo);
		patchHeader();
		if (sysInfo) patchCpuAndSys(false);
		if (devStatus) scheduleLower();
		saveSnap();
	});
}

function disposeMount() {
	generation++;
	events?.abort();
	stopPolling();
	clearTimeout(quickTimer);
	clearTimeout(snapTimer);
	cancelAnimationFrame(lowerFrame);
	quickTimer = snapTimer = lowerFrame = null;
	coreBusy = secBusy = false;
}

function stopPolling() { if (timer) { clearInterval(timer); timer = null; } }
function startPolling() {
	if (timer || D.hidden) return;
	timer = setInterval(() => {
		if (D.hidden) return;
		ticks++;
		pollCore();
		if (ticks % 4 === 0) { pollSecondary(); if (!staticDone) loadStaticMeta(); }
	}, 3000);
}

function selectTopo(nid) {
	if (!nid || !topoMap.has(nid)) return;
	selTopo = nid;
	if (nid !== 'more') selOverflowMac = null;
	syncTopoSel();
	if (nid === 'more' && elClientsCard) elClientsCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function buildShell() {
	const dev = formatDevice(board), sub = formatSub(board);
	const mSeg = (cls) => E('span', { 'class': 'lx-mem-seg ' + cls, 'style': 'width:0%' });

	elDevice = E('h1', { 'class': 'lx-dash-device', 'title': dev || '' }, [dev || skel('140px', 22)]);
	elSub = E('p', { 'class': 'lx-dash-sub', 'title': sub || '' }, [sub || skel('220px', 13)]);
	elLive = h('span', 'lx-live-pill', [E('span', { 'class': 'lx-pulse-dot', 'aria-hidden': 'true' }), tr('实时', 'Live')]);
	const refTip = tr('立即刷新', 'Refresh now');
	const refBtn = E('button', { 'type': 'button', 'class': 'lx-icon-btn', 'title': refTip, 'aria-label': refTip }, [icon('ref', 15, 1.65)]);

	elTBadge = pill('is-neutral', '—');
	elTVal = h('div', 'lx-hero-val', [skel('118px', 26)]);
	elTRx = pill('is-green', '↓ —');
	elTTx = pill('is-orange', '↑ —');
	elTMeta = h('div', 'lx-hero-meta', [skel('156px', 12)]);
	const tDots = createDotMatrix();
	elTDots = tDots.dots;

	elCBadge = pill('is-blue', tempStr || tr('正常', 'OK'));
	elCVal = h('div', 'lx-hero-val', [skel('72px', 26)]);
	elCMeta = h('div', 'lx-hero-meta', [skel('144px', 12)]);
	const cDots = createDotMatrix();
	elCDots = cDots.dots;

	elMBadge = pill('is-green', '—%');
	elMVal = h('div', 'lx-hero-val lx-hero-val-md', [skel('132px', 22)]);
	elMMeta = h('div', 'lx-hero-meta', [skel('150px', 12)]);
	elMUsed = mSeg('is-used');
	elMBuf = mSeg('is-buf');
	elMCache = mSeg('is-cache');

	elSVal = h('span', 'lx-hero-val', [skel('44px', 26)]);
	elSMeta = h('div', 'lx-hero-meta', [skel('140px', 12)]);
	elSCtText = h('span', 'lx-mono', ['—']);
	elSCtBar = E('span', { 'style': 'width:0%' });

	elTopoPill = pill('is-neutral', '—');
	elTopoSvg = svgEl('svg', { 'class': 'lx-topo-svg', 'viewBox': '0 0 540 166', 'preserveAspectRatio': 'xMidYMid meet' });
	elTopoSvg.style.height = '166px';
	elDetTitle = h('strong', 'lx-topo-det-title', [skel('96px', 13)]);
	elDetInfo = h('span', 'lx-topo-det-info lx-mono', [skel('180px', 12)]);
	elDetBadge = pill('is-neutral', '—');

	const topoCard = h('section', 'lx-card', [
		h('div', 'lx-card-head', [
			h('div', 'lx-card-title', [icon('net', 16, 1.65), h('span', 'lx-card-title-text', [tr('网络拓扑', 'Network Topology')]), elTopoPill]),
			h('span', 'lx-card-hint', [tr('点击节点查看详情', 'Click node for details')])
		]),
		h('div', 'lx-topo-wrap', [elTopoSvg]),
		h('div', 'lx-topo-detail', [h('div', 'lx-topo-det-main', [elDetTitle, elDetInfo]), elDetBadge])
	]);

	elPortPill = pill('is-neutral', '—');
	elPortBank = h('div', 'lx-ports-tray', [skel('64px', 74), skel('64px', 74)]);
	elPortKv = [0, 1, 2, 3].map(() => ({ k: h('div', 'lx-kv-k', ['—']), v: h('div', 'lx-kv-v lx-mono', [skel('72px', 13)]) }));
	elManageLink = E('a', { 'class': 'lx-card-link', 'style': 'display:none' }, [tr('管理 ›', 'Manage ›')]);

	const portCard = h('section', 'lx-card lx-ports-card', [
		h('div', 'lx-card-head', [
			h('div', 'lx-card-title', [icon('port', 16, 1.65), h('span', 'lx-card-title-text', [tr('物理网口', 'Physical Ports')]), elPortPill]),
			elManageLink
		]),
		h('div', 'lx-ports-1u', [
			elPortBank,
			h('div', 'lx-port-meta', elPortKv.map((kv) => h('div', 'lx-kv', [kv.k, kv.v])))
		])
	]);

	elIfaceLink = E('a', { 'class': 'lx-card-link', 'style': 'display:none' }, [tr('接口 ›', 'Interfaces ›')]);
	elNiDot = h('span', 'lx-ni-dot');
	elNiMode = h('span', '', ['—']);
	elNiTag = E('span', { 'class': 'lx-ni-tag', 'style': 'display:none' }, [tr('旁路由', 'Bypass')]);
	elNiUp = E('span', { 'class': 'lx-ni-up lx-mono', 'style': 'display:none' }, ['']);
	elNiIp = h('span', 'lx-ni-ip', [skel('116px', 18)]);
	elNiMask = h('span', 'lx-ni-mask', ['']);
	elNiIfChip = E('span', { 'class': 'lx-ni-ifchip lx-mono', 'style': 'display:none' }, ['']);

	elNiGw = h('span', 'lx-ni-val lx-mono', [skel('90px', 13)]);
	elNiSecLbl = h('span', 'lx-ni-lbl', [tr('局域网', 'LAN')]);
	elNiSecVal = h('span', 'lx-ni-val lx-mono', [skel('96px', 13)]);
	elNiSecRow = h('div', 'lx-ni-row', [elNiSecLbl, elNiSecVal]);
	elNiDns = h('div', 'lx-ni-val lx-ni-chips', [skel('108px', 20)]);
	elNiV6Main = h('span', 'lx-ni-v6-main lx-mono', [skel('132px', 13)]);
	elNiV6Sub = E('span', { 'class': 'lx-ni-v6-sub lx-mono', 'style': 'display:none' }, ['']);
	elNiTuns = h('div', 'lx-ni-val lx-ni-tuns', []);
	elNiTunRow = E('div', { 'class': 'lx-ni-row', 'style': 'display:none' }, [h('span', 'lx-ni-lbl', [tr('虚拟隧道', 'Tunnel')]), elNiTuns]);

	const netInfoCard = h('section', 'lx-card lx-netinfo-card', [
		h('div', 'lx-card-head', [
			h('div', 'lx-card-title', [icon('glob', 16, 1.65), h('span', 'lx-card-title-text', [tr('网络信息', 'Network Info')])]),
			elIfaceLink
		]),
		h('div', 'lx-ni-hero', [
			h('div', 'lx-ni-hero-top', [h('div', 'lx-ni-mode', [elNiDot, elNiMode, elNiTag]), elNiUp]),
			h('div', 'lx-ni-hero-main', [h('div', 'lx-ni-ip-wrap lx-mono', [elNiIp, elNiMask]), elNiIfChip])
		]),
		h('div', 'lx-ni-rows', [
			h('div', 'lx-ni-row', [h('span', 'lx-ni-lbl', [tr('默认网关', 'Gateway')]), elNiGw]),
			elNiSecRow,
			h('div', 'lx-ni-row', [h('span', 'lx-ni-lbl', [tr('DNS 服务器', 'DNS')]), elNiDns]),
			h('div', 'lx-ni-row', [h('span', 'lx-ni-lbl', ['IPv6']), h('div', 'lx-ni-val lx-ni-v6', [elNiV6Main, elNiV6Sub])]),
			elNiTunRow
		])
	]);

	elClientsPill = pill('is-neutral', '0');
	elClientsBody = h('tbody', '', [
		h('tr', '', [E('td', { 'colspan': '4' }, [skel('55%', 16)])]),
		h('tr', '', [E('td', { 'colspan': '4' }, [skel('42%', 16)])])
	]);
	elClientSearch = E('input', {
		'type': 'search', 'class': 'lx-client-search', 'style': 'display:none',
		'placeholder': tr('筛选设备 / IP / MAC…', 'Filter device / IP / MAC…'),
		'aria-label': tr('筛选在线终端', 'Filter connected clients'),
		'autocomplete': 'off', 'spellcheck': 'false'
	});
	elRoutesLink = E('a', { 'class': 'lx-card-link', 'style': 'display:none' }, [tr('路由 ›', 'Routes ›')]);
	elClientsToggle = E('button', { 'type': 'button', 'class': 'lx-clients-toggle' }, ['']);
	elClientsFoot = E('div', { 'class': 'lx-clients-foot', 'style': 'display:none' }, [elClientsToggle]);
	elClientsCard = h('section', 'lx-card', [
		h('div', 'lx-card-head', [
			h('div', 'lx-card-title', [icon('usr', 16, 1.65), h('span', 'lx-card-title-text', [tr('在线终端', 'Connected Clients')]), elClientsPill]),
			h('div', 'lx-card-tools', [elClientSearch, elRoutesLink])
		]),
		h('div', 'lx-clients-wrap', [
			h('table', 'lx-ctbl', [
				h('thead', '', [h('tr', '', [
					h('th', '', [tr('设备', 'Device')]),
					h('th', '', [tr('IP 地址', 'IP Address')]),
					h('th', '', [tr('MAC 地址', 'MAC Address')]),
					h('th', '', [tr('来源', 'Source')])
				])]),
				elClientsBody
			])
		]),
		elClientsFoot
	]);

	elRoot = E('section', { 'class': 'lx-dash', 'id': 'lx-dash' }, [
		h('div', 'lx-dash-head', [h('div', 'lx-dash-titles', [elDevice, elSub]), h('div', 'lx-dash-actions', [elLive, refBtn])]),
		h('div', 'lx-hero-grid', [
			heroCard('flow', tr('实时流量', 'Traffic'), elTBadge, [elTVal, h('div', 'lx-hero-pills', [elTRx, elTTx]), elTMeta, h('div', 'lx-hero-chart', [tDots.el])]),
			heroCard('cpu', 'CPU', elCBadge, [elCVal, elCMeta, h('div', 'lx-hero-chart', [cDots.el])]),
			heroCard('mem', tr('内存', 'Memory'), elMBadge, [
				elMVal, elMMeta,
				h('div', 'lx-mem-wrap', [
					h('div', 'lx-mem-bar', [elMUsed, elMBuf, elMCache]),
					h('div', 'lx-mem-legend', [
						h('span', '', [h('i', 'is-used'), tr('已用', 'Used')]),
						h('span', '', [h('i', 'is-buf'), tr('缓冲', 'Buf')]),
						h('span', '', [h('i', 'is-cache'), tr('缓存', 'Cache')])
					])
				])
			]),
			heroCard('usr', tr('在线终端', 'Clients'), pill('is-green', [h('span', 'lx-dot-inline'), 'LAN']), [
				h('div', 'lx-hero-val-row', [elSVal, h('span', 'lx-hero-unit', [tr('台', 'hosts')])]),
				elSMeta,
				h('div', 'lx-sys-foot', [
					h('div', 'lx-sys-ct', [h('span', '', [tr('连接跟踪', 'Conntrack')]), elSCtText]),
					h('div', 'lx-mini-track', [elSCtBar])
				])
			])
		]),
		h('div', 'lx-dash-mid', [topoCard, netInfoCard]),
		portCard,
		elClientsCard
	]);

	on(elTopoSvg, 'click', (ev) => { const g = ev.target.closest('.lx-topo-node'); if (g) selectTopo(g.dataset.nid); });
	on(elTopoSvg, 'keydown', (ev) => {
		if (ev.key !== 'Enter' && ev.key !== ' ') return;
		const g = ev.target.closest('.lx-topo-node');
		if (g) { ev.preventDefault(); selectTopo(g.dataset.nid); }
	});
	on(elPortBank, 'click', (ev) => {
		const btn = ev.target.closest('.lx-rj45[data-port]');
		if (!btn) return;
		selPort = btn.dataset.port;
		for (const [n, e] of portPool) e.el.classList.toggle('is-selected', n === selPort);
		updatePortDetail(getPhysicalPorts());
	});
	on(elClientSearch, 'input', () => {
		clientQuery = elClientSearch.value || '';
		renderClientsTable();
	});
	on(elClientsToggle, 'click', () => {
		clientsExpanded = !clientsExpanded;
		renderClientsTable();
	});
	on(elClientsBody, 'click', (ev) => {
		const row = ev.target.closest('tr.lx-crow[data-mac]');
		if (!row) return;
		const mac = row.dataset.mac, nid = 'c:' + mac;
		if (topoMap.has(nid)) { selTopo = nid; selOverflowMac = null; }
		else if (topoMap.has('more')) { selTopo = 'more'; selOverflowMac = mac; }
		syncTopoSel();
	});
	on(refBtn, 'click', () => {
		refBtn.classList.add('is-spinning');
		Promise.all([pollCore(), pollSecondary()]).finally(() => setTimeout(() => refBtn.classList.remove('is-spinning'), 320));
	});

	return elRoot;
}

export default view.extend({
	load() {
		disposeMount();
		const snap = readSnap();
		initState(snap);
		return snap || {};
	},

	render() {
		disposeMount();
		const gen = generation;
		events = new AbortController();
		lastTopoSig = lastTunSig = lastDnsSig = '';
		portPool.clear();
		rowPool.clear();
		const options = { signal: events.signal };
		const root = buildShell();
		if (sysInfo) patchCore(false);
		if (Array.isArray(hosts)) patchSecondary();

		on(D, 'visibilitychange', () => {
			if (D.hidden) {
				stopPolling();
				if (elLive) elLive.classList.add('is-paused');
			} else {
				lastNet = null;
				if (elLive) elLive.classList.remove('is-paused');
				pollCore();
				startPolling();
			}
		}, options);
		on(window, 'pagehide', (ev) => { if (ev.persisted) stopPolling(); else disposeMount(); }, options);
		on(window, 'pageshow', startPolling, options);

		Promise.resolve().then(() => {
			if (gen !== generation) return;
			const needQuick = !lastNet || !lastCpu;
			resolveNavLinks();
			loadUciHosts();
			loadStaticMeta();
			pollCore().then(() => {
				if (gen === generation && needQuick && !D.hidden) quickTimer = setTimeout(() => { if (!D.hidden) pollCore(); }, 850);
			});
			pollSecondary();
			startPolling();
		});

		return root;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
