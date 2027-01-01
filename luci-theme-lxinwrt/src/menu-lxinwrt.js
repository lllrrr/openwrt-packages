'use strict';
'require baseclass';
'require ui';

import { DOWNLOAD_D, SLIDERS_D, SORT_D, SEARCH_D, CHEV_D, D, R, IS_ZH, tr, byId, h, on, setA, svgEl, makeSvgIcon, getStore, setStore } from './lib/dom.js';
import { initNftChains } from './lib/nftables.js';
import { initSyslogView } from './lib/syslog.js';

const IS_MAC = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');
const kids = (n) => ui.menu.getChildren(n);

const ICONS = {
	act: 'M22 12h-4l-3 9L9 3l-3 9H2',
	dash: 'M3 3h7v9H3zM14 3h7v5h-7zM14 12h7v9h-7zM3 16h7v5H3z',
	grid: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
	slid: SLIDERS_D,
	lay: 'M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5',
	glob: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zM2 12h20M12 2a15 15 0 0 1 4 10 15 15 0 0 1-4 10 15 15 0 0 1-4-10 15 15 0 0 1 4-10z',
	shld: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z',
	srv: 'M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5zM3 15a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4zM7 7h.01M7 17h.01',
	box: 'M21 16V8a2 2 0 0 0-1-2l-7-4a2 2 0 0 0-2 0L4 6a2 2 0 0 0-1 2v8a2 2 0 0 0 1 2l7 4a2 2 0 0 0 2 0l7-4a2 2 0 0 0 1-2zM3 7l9 5 9-5M12 22V12',
	chrt: 'M18 20V10M12 20V4M6 20v-6',
	line: 'M3 3v16a2 2 0 0 0 2 2h16M7 15l4-4 3 3 6-6',
	rt: 'M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 9a9 9 0 0 1-9 9',
	doc: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M8 13h8M8 17h5',
	term: 'M4 17l6-5-6-5M12 19h8',
	cpu: 'M9 3v2M15 3v2M9 19v2M15 19v2M3 9h2M3 15h2M19 9h2M19 15h2M6 6h12v12H6zM9 9h6v6H9z',
	mem: 'M4 7h16v10H4zM8 7V4M12 7V4M16 7V4M8 20v-3M12 20v-3M16 20v-3M8 11h2M14 11h2',
	wifi: 'M5 13a11 11 0 0 1 14 0M9 16a6 6 0 0 1 6 0M2 9a16 16 0 0 1 20 0M12 20h.01',
	lock: 'M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2zM7 11V7a5 5 0 0 1 10 0v4',
	play: 'M6 4l14 8-14 8V4z',
	clk: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zM12 6v6l4 2',
	hdd: 'M22 12H2M5 5L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3-7a2 2 0 0 0-2-1H7a2 2 0 0 0-2 1zM6 16h.01M10 16h.01',
	bulb: 'M9 18h6M10 22h4M12 2a7 7 0 0 0-4 13v1h8v-1a7 7 0 0 0-4-13z',
	dl: DOWNLOAD_D,
	pwr: 'M18 7a9 9 0 1 1-12 0M12 2v10',
	net: 'M9 3h6v5H9zM3 16h6v5H3zM15 16h6v5h-6zM6 16v-3a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v3M12 8v4',
	port: 'M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5zM7 19v-3h10v3M8.5 7.5V10M12 7.5V10M15.5 7.5V10',
	mon: 'M3 5h18v11H3zM8 20h8M12 16v4',
	srch: SEARCH_D,
	cmp: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zM16 8l-2 6-6 2 2-6 6-2z',
	link: 'M10 13a5 5 0 0 0 8 0l3-3a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-8 0l-3 3a5 5 0 0 0 7 7l2-2',
	dir: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z',
	usr: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM22 21v-2a4 4 0 0 0-3-4M16 3a4 4 0 0 1 0 8',
	flow: SORT_D,
	gaug: 'M12 14l4-4M3 17a10 10 0 1 1 18 0',
	zap: 'M13 2L3 14h7l-1 8 10-12h-7l1-8z',
	cld: 'M17.5 19H9a7 7 0 1 1 7-9h1.5a4.5 4.5 0 0 1 0 9z',
	rad: 'M5 19a10 10 0 0 1 0-14M8 16a6 6 0 0 1 0-8M16 8a6 6 0 0 1 0 8M19 5a10 10 0 0 1 0 14M12 12h.01',
	db: 'M12 3c4 0 8 1 8 3s-4 3-8 3-8-1-8-3 4-3 8-3zM4 6v12c0 2 4 3 8 3s8-1 8-3V6M4 12c0 2 4 3 8 3s8-1 8-3',
	tool: 'M15 6a1 1 0 0 0 0 1l2 2a1 1 0 0 0 1 0l4-4a6 6 0 0 1-8 8l-7 7a2 2 0 0 1-3-3l7-7a6 6 0 0 1 8-8l-4 4z',
	ref: 'M21 12a9 9 0 1 1-3-6L21 8M21 3v5h-5',
	moon: 'M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9z',
	pan: 'M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5zM9 3v18',
	out: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9',
	chev: CHEV_D,
	gear: 'M10 2h4l1 3 3 1 3 1-1 4 1 3-2 3-3 1-2 4h-4l-1-3-4-1-2-3 1-3-1-4 3-2 3-1zM15 12a3 3 0 1 0-6 0 3 3 0 0 0 6 0z',
	key: 'M14 3a6 6 0 1 1-2 11l-7 7H2v-4l7-7a6 6 0 0 1 5-7zM16 7h.01',
	badge: 'M12 2l3 2 4 1 1 4 2 3-2 3-1 4-4 1-3 2-3-2-4-1-1-4-2-3 2-3 1-4 4-1zM8 12l3 3 5-6',
	browser: 'M3 4h18v16H3zM3 9h18M6 6.5h.1',
	clip: 'M8 5H5v16h14V5h-3M9 3h6v4H9zM8 12h8M8 16h5',
	sign: 'M12 2v20M4 5h13l4 4-4 4H4z',
	zones: 'M3 3h18v18H3zM3 9h18M10 9v12',
	turn: 'M4 20v-7a4 4 0 0 1 4-4h12M14 3l6 6-6 6',
	filter: 'M3 5h18M6 11h12M10 17h4',
	shuffle: 'M3 6h2c5 0 8 12 13 12h3M17 14l4 4-4 4M3 18h2c2 0 4-3 5-5M14 8l3-2h4M17 2l4 4-4 4',
	wall: 'M2 4h20v16H2zM2 9h20M2 15h20M9 4v5M16 9v6M8 15v5',
	files: 'M8 3h12v14H8zM4 7v14h12M11 8h6M11 12h4',
	chip: 'M5 5h14v14H5zM2 9h3M2 15h3M19 9h3M19 15h3M8 10l3 2-3 2M13 15h3',
	tree: 'M5 3v15h5M5 7h5M12 5h9v4h-9zM12 16h9v4h-9z',
	cable: 'M3 3h6v5H3zM15 16h6v5h-6zM6 8v5a3 3 0 0 0 6 0v-2a3 3 0 0 1 6 0v5',
	dot: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM12 10a2 2 0 1 0 0 4 2 2 0 0 0 0-4z'
};

const EXACT = {
	admin: { dashboard: 'dash', status: 'act', system: 'slid', services: 'lay', network: 'glob', logout: 'out', vpn: 'shld', nas: 'srv', modem: 'rad', statistics: 'chrt' },
	'admin/status': { overview: 'gaug', routesj: 'rt', nftables: 'wall', logs: 'files', processes: 'tree', realtime: 'line' },
	'admin/status/logs': { syslog: 'doc', dmesg: 'chip' },
	'admin/status/realtime': { load: 'chrt', bandwidth: 'flow', connections: 'cable' },
	'admin/system': { system: 'gear', admin: 'usr', 'package-manager': 'box', startup: 'play', crontab: 'clk', mounts: 'hdd', leds: 'bulb', flash: 'dl', attendedsysupgrade: 'ref', cpufreq: 'cpu', reboot: 'pwr' },
	'admin/system/attendedsysupgrade': { overview: 'clip', configuration: 'tool' },
	'admin/system/admin': { password: 'lock', dropbear: 'term', sshkeys: 'key', uhttpd: 'browser', repokeys: 'badge' },
	'admin/services': { tailscale: 'link' },
	'admin/network': { network: 'net', routes: 'sign', firewall: 'shld', dhcp: 'srv', dns: 'db', diagnostics: 'srch' },
	'admin/network/firewall': { zones: 'zones', forwards: 'turn', rules: 'filter', snats: 'shuffle', ipsets: 'grid' }
};

const ALIASES = {
	routes: 'rt', routing: 'sign', iptables: 'wall', wireless: 'wifi', switch: 'port', channel_analysis: 'rad',
	hostnames: 'mon', staticroutes: 'sign', sqm: 'gaug', mwan3: 'tree', ddns: 'cld', mdns: 'rad', upnp: 'port',
	samba: 'dir', samba4: 'dir', ksmbd: 'dir', docker: 'box', dockerman: 'box', proxy: 'cmp', passwall: 'cmp',
	passwall2: 'cmp', openclash: 'cmp', mihomo: 'cmp', nikki: 'cmp', adguardhome: 'badge', ttyd: 'term',
	filemanager: 'dir', wireguard: 'key', zerotier: 'net', mounts: 'hdd', statistics: 'chrt', nlbwmon: 'flow',
	opkg: 'box', software: 'box', fstab: 'hdd', wol: 'zap', memory: 'mem', uhttpd: 'browser'
};

const POOLS = {
	status: ['line', 'chrt', 'act', 'mon'], system: ['tool', 'slid', 'cpu', 'mem'],
	services: ['lay', 'box', 'link', 'cld'], network: ['net', 'port', 'rad', 'flow'],
	vpn: ['lock', 'key', 'link'], nas: ['hdd', 'dir', 'db']
};

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const pathIcons = new Map();
const spareIcons = Object.keys(ICONS).filter(key => !['chev', 'moon', 'pan', 'out', 'dot'].includes(key));

function assignMenuIcons(tree) {
	pathIcons.clear();
	function visit(node, path, parentIcon, ancestry) {
		const children = kids(node).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
		const used = new Set([parentIcon]);
		const assigned = new Map();
		const reserve = (child, key) => {
			if (key && !used.has(key)) {
				used.add(key);
				assigned.set(child.name, key);
			}
		};
		for (const child of children) reserve(child, hasOwn(EXACT, path) && hasOwn(EXACT[path], child.name) && EXACT[path][child.name]);
		for (const child of children) if (!assigned.has(child.name)) reserve(child, hasOwn(ALIASES, child.name) && ALIASES[child.name]);
		const section = path.split('/')[1];
		const pool = (hasOwn(POOLS, section) ? POOLS[section] : []).concat(spareIcons);
		let ordinal = 1;
		for (const child of children) {
			let key = assigned.get(child.name);
			if (!key) {
				key = pool.find(candidate => !used.has(candidate));
				if (!key) {
					while (used.has('#' + ordinal)) ordinal++;
					key = '#' + ordinal++;
				}
				used.add(key);
			}
			const full = path ? path + '/' + child.name : child.name;
			pathIcons.set(full, key);
			const raw = node.children[child.name];
			const branch = raw.children ? raw : child;
			if (branch.children && !ancestry.has(branch.children)) {
				ancestry.add(branch.children);
				visit(branch, full, key, ancestry);
				ancestry.delete(branch.children);
			}
		}
	}
	for (const mode of kids(tree)) visit(mode, mode.name, null, new Set([mode.children]));
}

function iconSvg(name, size, sw, extra) {
	const svg = makeSvgIcon(ICONS[name] || ICONS.dot, size, sw || 1.8, extra);
	if (name?.startsWith('#')) {
		const label = svgEl('text', { x: 12, y: 16, 'text-anchor': 'middle', 'font-size': 12, fill: 'currentColor', stroke: 'none' });
		label.textContent = name.slice(1);
		svg.replaceChildren(label);
	}
	return svg;
}

function menuTitle(node, key) {
	const raw = node && node.title ? _(node.title) : '';
	return (IS_ZH && (key || (node && node.name)) === 'dashboard' && raw === 'Dashboard') ? '仪表盘' : raw;
}

const isLeafAction = (n) => Boolean(n && n.action && n.action.type !== 'firstchild');
const closeMobile = () => D.body.classList.remove('lx-mobile-open');
const flushMenu = () => {
	if (ui.menu.flushCache) ui.menu.flushCache();
	ui.menu.menu = null;
};

// Exposed for dashboard.js; hydrates placeholder SVGs if dashboard renders first
window.__lxIcons = { svg: iconSvg };
D.querySelectorAll('svg[data-lx-ico]').forEach((el) => {
	if (el.firstChild) setA(el.firstChild, 'd', ICONS[el.dataset.lxIco] || ICONS.dot);
	el.removeAttribute('data-lx-ico');
});

let paletteItems = [], paletteOpen = false, paletteIndex = 0, filteredItems = [];
let previousFocus, cmdInput, cmdList, cmdOverlay;

function toggleSidebar() {
	setStore('localStorage', 'lxinwrt_sidebar', R.classList.toggle('lx-collapsed') ? '1' : '0');
}

const toggleTheme = () => window.__lxTheme?.();

function highlightPaletteItem(scroll) {
	cmdList.querySelectorAll('.lx-cmd-item').forEach((n, idx) => {
		const active = idx === paletteIndex;
		n.classList.toggle('is-selected', active);
		setA(n, 'aria-selected', String(active));
		if (active && scroll !== false) n.scrollIntoView({ block: 'nearest' });
	});
}

function closePalette() {
	if (!cmdOverlay) return;
	paletteOpen = false;
	cmdOverlay.hidden = true;
	previousFocus?.focus();
}

function executePaletteItem(item) {
	closePalette();
	if (typeof item.action === 'function') item.action();
	else if (item.href) window.location.href = item.href;
}

function renderPaletteResults(query) {
	const q = String(query || '').trim().toLowerCase();
	filteredItems = q ? paletteItems.filter((it) => it.search.includes(q)).slice(0, 18) : paletteItems.slice(0, 12);
	cmdList.textContent = '';

	if (!filteredItems.length) {
		cmdList.appendChild(h('li', 'lx-cmd-empty', [tr('无匹配项', 'No matches')]));
		return;
	}

	filteredItems.forEach((item, idx) => {
		const li = E('li', {
			'class': 'lx-cmd-item' + (idx === paletteIndex ? ' is-selected' : ''),
			'role': 'option', 'aria-selected': String(idx === paletteIndex)
		}, [
			h('span', 'lx-cmd-ico', [iconSvg(item.icon || 'dot', 15.5)]),
			h('span', 'lx-cmd-main', [h('span', 'lx-cmd-title', [item.title]), h('span', 'lx-cmd-path', [item.subtitle])]),
			h('span', 'lx-cmd-hint', [item.pathHint])
		]);
		li._i = idx;
		cmdList.appendChild(li);
	});
}

function openPalette(event) {
	if (!cmdOverlay) return;
	previousFocus = event?.currentTarget || D.activeElement;
	paletteOpen = true;
	paletteIndex = 0;
	cmdOverlay.hidden = false;
	cmdInput.value = '';
	renderPaletteResults('');
	cmdInput.focus();
}

function bindChrome() {
	const collapseBtn = byId('lx-collapse-btn'), mobileBtn = byId('lx-mobile-btn'), backdrop = byId('lx-backdrop');
	if (collapseBtn) on(collapseBtn, 'click', toggleSidebar);
	if (mobileBtn) on(mobileBtn, 'click', () => D.body.classList.toggle('lx-mobile-open'));
	if (backdrop) on(backdrop, 'click', closeMobile);
}

function initThemeSwitcher() {
	const btn = byId('lx-theme-btn');
	if (!btn) return;
	on(btn, 'click', toggleTheme);
}

function initCommandPalette() {
	const trigger = byId('lx-cmd-btn'), ph = byId('lx-cmd-placeholder'), kbd = byId('lx-cmd-kbd');
	const phTxt = tr('搜索菜单…', 'Search menu…');
	if (ph) ph.textContent = phTxt;
	if (kbd) kbd.textContent = IS_MAC ? '⌘K' : 'Ctrl K';
	if (trigger) {
		trigger.title = phTxt;
		on(trigger, 'click', openPalette);
	}

	cmdInput = E('input', { 'type': 'search', 'class': 'lx-cmd-input', 'placeholder': phTxt, 'autocomplete': 'off', 'spellcheck': 'false' });
	cmdList = E('ul', { 'class': 'lx-cmd-list', 'role': 'listbox' });

	cmdOverlay = E('div', { 'class': 'lx-cmd-overlay', 'hidden': '', 'role': 'dialog', 'aria-modal': 'true' }, [
		h('div', 'lx-cmd-dialog', [
			h('div', 'lx-cmd-head', [iconSvg('srch', 16, 1.7), cmdInput, h('kbd', 'lx-cmd-esc', ['ESC'])]),
			cmdList,
			h('div', 'lx-cmd-foot', [
				['↑↓ ', '选择', 'Navigate'], ['↵ ', '跳转', 'Open'], ['ESC ', '关闭', 'Close']
			].map(([k, z, e]) => h('span', '', [k + tr(z, e)])))
		])
	]);

	D.body.appendChild(cmdOverlay);

	on(cmdOverlay, 'click', (ev) => { if (ev.target === cmdOverlay) closePalette(); });
	on(cmdList, 'mousemove', (ev) => { const li = ev.target.closest('.lx-cmd-item'); if (li && li._i !== paletteIndex) { paletteIndex = li._i; highlightPaletteItem(false); } });
	on(cmdList, 'click', (ev) => { const li = ev.target.closest('.lx-cmd-item'); if (li && filteredItems[li._i]) executePaletteItem(filteredItems[li._i]); });

	on(cmdInput, 'input', () => {
		paletteIndex = 0;
		renderPaletteResults(cmdInput.value);
	});

	on(cmdInput, 'keydown', (ev) => {
		if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
			ev.preventDefault();
			const n = filteredItems.length;
			if (n) {
				paletteIndex = (paletteIndex + (ev.key === 'ArrowDown' ? 1 : -1) + n) % n;
				highlightPaletteItem();
			}
		} else if (ev.key === 'Enter') {
			ev.preventDefault();
			const item = filteredItems[paletteIndex];
			if (item) executePaletteItem(item);
		}
	});
}

function initCustomSelects() {
	const pop = E('div', { 'class': 'lx-sp', 'role': 'listbox', 'hidden': '' }), M = Math;
	D.body.appendChild(pop);
	let cur, btn0, items = [], hi = -1, q = 0, needPrune = false;
	const btns = new Set();
	const dirty = new Set();
	const roots = new Set();

	const sync = (s, b = s._b) => {
		if (!b) return;
		const option = s.options[s.selectedIndex];
		b.firstChild.textContent = b.title = option?.label.trim() || '';
		b.disabled = s.disabled;
		b.hidden = s.hidden || getComputedStyle(s).display === 'none' || s.classList.contains('hidden');
		b.classList.toggle('cbi-input-invalid', s.classList.contains('cbi-input-invalid'));
		b.style.width = s.style.width;
		const label = s.getAttribute('aria-label') || Array.from(s.labels || [], l => {
			if (!l.contains(s)) return l.textContent.trim();
			const copy = l.cloneNode(true);
			copy.querySelectorAll('select, .lx-sb').forEach(node => node.remove());
			return copy.textContent.trim();
		}).join(' ');
		if (label) b.setAttribute('aria-label', label); else b.removeAttribute('aria-label');
		const labelledBy = s.getAttribute('aria-labelledby');
		if (labelledBy) b.setAttribute('aria-labelledby', labelledBy); else b.removeAttribute('aria-labelledby');
	};

	const enhanceSelect = (s) => {
		const native = s.multiple || s.size > 1 || s.hasAttribute('data-native') || s.closest('.cbi-dropdown');
		if (s._b && (native || s._b.previousElementSibling !== s)) release(s._b);
		if (native) return;
		if (s._b) return sync(s);
		const b = E('button', { 'type': 'button', 'class': 'lx-sb', 'aria-haspopup': 'listbox', 'aria-expanded': 'false' }, [h('span', 'lx-sv'), iconSvg('chev', 13.5, 1.75)]);
		b._s = s;
		b._original = [s.getAttribute('tabindex'), s.getAttribute('aria-hidden')];
		s._b = b;
		btns.add(b);
		s.classList.add('lx-sr');
		s.tabIndex = -1;
		setA(s, 'aria-hidden', 'true');
		s.after(b);
		sync(s);
	};

	const setHi = (i, scr) => {
		items[hi]?.classList.remove('is-hi');
		const el = items[hi = i];
		el?.classList.add('is-hi');
		if (scr) el?.scrollIntoView({ block: 'nearest' });
	};

	const close = (foc) => {
		if (!cur) return;
		const b = btn0;
		pop.hidden = true;
		setA(b, 'aria-expanded', 'false');
		cur = btn0 = null;
		items = [];
		hi = -1;
		if (foc === 1) b.focus();
	};

	const pick = (i) => {
		const s = cur, chg = s && s.selectedIndex !== i;
		if (!s) return;
		s.selectedIndex = i;
		sync(s);
		close(1);
		if (chg) for (const t of ['input', 'change']) s.dispatchEvent(new Event(t, { bubbles: true }));
	};

	const open = (s, b) => {
		if (s.disabled) return;
		if (cur === s) return close(1);
		close();
		cur = s;
		btn0 = b;
		pop.textContent = '';

		for (const c of s.querySelectorAll('optgroup,option')) {
			const g = c.tagName === 'OPTGROUP';
			if (g && !c.label) continue;
			const i = c.index, sel = !g && i === s.selectedIndex, d = c.disabled || c.parentNode.disabled;
			const row = E('div', g ? { 'class': 'lx-sg' } : { 'class': 'lx-so', 'role': 'option', 'aria-selected': String(sel), 'aria-disabled': d ? 'true' : null }, [g ? c.label : c.label.trim()]);
			if (!g && !d) { row._i = i; row._p = items.length; if (sel) hi = row._p; items.push(row); }
			pop.appendChild(row);
		}
		if (items.length) setHi(hi < 0 ? 0 : hi);

		const vw = innerWidth, vh = innerHeight;
		setA(b, 'aria-expanded', 'true');
		pop.hidden = false;
		const r = b.getBoundingClientRect();
		const w = M.max(r.width, 136), ph = pop.scrollHeight, bel = vh - r.bottom - 12, abv = r.top - 12;
		const up = bel < M.min(ph, 260) && abv > bel, mh = M.min(260, M.max(96, up ? abv : bel));
		pop.style.cssText = `top:${M.round(up ? M.max(8, r.top - M.min(ph, mh) - 4) : r.bottom + 4)}px;left:${M.round(M.max(8, M.min(r.left, vw - w - 8)))}px;min-width:${w}px;max-height:${mh}px`;
		items[hi]?.scrollIntoView({ block: 'nearest' });
	};

	const release = (b) => {
		const s = b._s;
		if (cur === s) close();
		delete s._b;
		s.classList.remove('lx-sr');
		['tabindex', 'aria-hidden'].forEach((attr, i) => {
			if (b._original[i] == null) s.removeAttribute(attr); else setA(s, attr, b._original[i]);
		});
		b.remove();
		btns.delete(b);
	};

	const flush = () => {
		q = 0;
		if (needPrune) {
			needPrune = false;
			for (const b of btns) {
				if (!b._s.isConnected) release(b);
			}
		}
		if (dirty.size) {
			for (const s of dirty) if (s.isConnected) enhanceSelect(s);
			dirty.clear();
		}
		if (roots.size) {
			for (const root of roots) {
				if (!root.isConnected) continue;
				if (root.tagName === 'SELECT') enhanceSelect(root);
				else {
					const sels = root.getElementsByTagName('select');
					for (let i = 0; i < sels.length; i++) enhanceSelect(sels[i]);
				}
			}
			roots.clear();
		}
	};

	const schedule = () => {
		if (!q) {
			q = 1;
			requestAnimationFrame(flush);
		}
	};

	on(pop, 'mousedown', (e) => e.preventDefault());
	on(pop, 'mousemove', (e) => { const r = e.target.closest('.lx-so'); if (r?._p != null && r._p !== hi) setHi(r._p); });
	on(D, 'change', (e) => e.target._b && sync(e.target));
	on(D, 'focusin', (e) => e.target._b?.focus());
	on(D, 'click', (e) => {
		const o = e.target.closest('.lx-so'), b = e.target.closest('.lx-sb');
		if (o?._i != null) pick(o._i);
		else if (b?._s) open(b._s, b);
		else if (cur && !pop.contains(e.target)) close();
	});
	on(D, 'keydown', (e) => {
		const k = e.key, n = items.length;
		if ((e.metaKey || e.ctrlKey) && k.toLowerCase() === 'k') {
			e.preventDefault();
			close();
			paletteOpen ? closePalette() : openPalette();
		} else if (cur) {
			if (k === 'Escape') { e.preventDefault(); e.stopPropagation(); close(1); }
			else if (k === 'Tab') close();
			else if (n && (k === 'ArrowDown' || k === 'ArrowUp')) { e.preventDefault(); setHi((hi + (k === 'ArrowDown' ? 1 : -1) + n) % n, 1); }
			else if (k === 'Enter' || k === ' ') { e.preventDefault(); if (items[hi]) pick(items[hi]._i); }
		} else if (k === 'Escape') {
			paletteOpen ? closePalette() : closeMobile();
		} else {
			const b = e.target.closest?.('.lx-sb');
			if (b?._s && /^(Arrow|Enter| )/.test(k)) { e.preventDefault(); open(b._s, b); }
		}
	}, true);
	on(window, 'resize', close);
	on(window, 'scroll', (e) => cur && !pop.contains(e.target) && close(), true);

	const initSels = D.getElementsByTagName('select');
	for (let i = 0; i < initSels.length; i++) enhanceSelect(initSels[i]);

	new MutationObserver((records) => {
		let hit = false;
		for (let i = 0; i < records.length; i++) {
			const m = records[i];
			const target = m.target.nodeType === 1 ? m.target : m.target.parentElement;
			const select = target?.closest('select');
			if (select) { dirty.add(select); hit = true; }
			if (m.type !== 'childList') continue;
			const added = m.addedNodes;
			for (let j = 0; j < added.length; j++) {
				const n = added[j];
				if (n.nodeType !== 1 || n.classList.contains('lx-sb') || n === pop) continue;
				if (n.tagName === 'SELECT') {
					roots.add(n);
					hit = true;
				} else if (n.childElementCount && n.getElementsByTagName('select').length) {
					roots.add(n);
					hit = true;
				}
			}
			if (!needPrune && btns.size) {
				const rem = m.removedNodes;
				for (let j = 0; j < rem.length; j++) {
					const n = rem[j];
					if (n.nodeType !== 1) continue;
					if (n._s?.isConnected) { dirty.add(n._s); hit = true; }
					if (n.tagName === 'SELECT' || (n.childElementCount && n.getElementsByTagName('select').length)) {
						needPrune = true;
						hit = true;
						break;
					}
				}
			}
		}
		if (hit) schedule();
	}).observe(D.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['disabled', 'hidden', 'class', 'style', 'multiple', 'size', 'selected', 'label', 'data-native', 'aria-label', 'aria-labelledby'] });
}

function resolveCrumbUrl(node, segs, depth = 0) {
	if (!node || depth > 6) return null;
	if (isLeafAction(node)) return L.url(...segs);
	for (const ch of kids(node)) {
		if (ch.firstchild_ineligible || ch.name === 'logout') continue;
		const u = resolveCrumbUrl(ch, segs.concat(ch.name), depth + 1);
		if (u) return u;
	}
	return null;
}

function renderBreadcrumb(tree) {
	const el = byId('lx-breadcrumb');
	if (!el) return;

	const dp = L.env.dispatchpath || [], crumbs = [], segs = [];
	let cur = tree;

	for (let i = 0; i < dp.length && cur?.children; i++) {
		const key = dp[i];
		if (!(cur = cur.children[key])) break;
		segs.push(key);
		if (i && cur.title) {
			const title = menuTitle(cur, key);
			const prev = crumbs[crumbs.length - 1];
			const item = { title, node: cur, segs: segs.slice() };
			if (prev?.title === title) crumbs[crumbs.length - 1] = item;
			else crumbs.push(item);
		}
	}
	if (!crumbs.length) return;

	el.textContent = '';
	crumbs.forEach((crumb, idx) => {
		if (idx) el.appendChild(E('span', { 'class': 'lx-crumb-sep', 'aria-hidden': 'true' }, [iconSvg('chev', 14, 1.5)]));
		const isCur = idx === crumbs.length - 1;
		const href = isCur ? null : resolveCrumbUrl(crumb.node, crumb.segs);
		const content = [
			iconSvg(pathIcons.get(crumb.segs.join('/')), 14.5),
			h('span', 'lx-crumb-text', [crumb.title])
		];
		el.appendChild(
			isCur
				? E('span', { 'class': 'lx-crumb-current', 'aria-current': 'page' }, content)
				: (href
					? E('a', { 'class': 'lx-crumb-parent', 'href': href }, content)
					: h('span', 'lx-crumb-parent', content))
		);
	});
}

function renderTabMenu(tree, url, level) {
	const container = byId('tabmenu');
	if (!container) return;

	const ul = h('ul', 'tabs'), dp = L.env.dispatchpath || [];
	let activeNode = null;

	kids(tree).forEach((child) => {
		const isActive = dp[3 + (level || 0)] === child.name, title = _(child.title);
		ul.appendChild(
			h('li', 'tabmenu-item-' + child.name + (isActive ? ' active' : ''), [
				E('a', { 'href': L.url(url, child.name) }, [iconSvg(pathIcons.get(url + '/' + child.name), 14), title])
			])
		);
		if (isActive) activeNode = child;
	});

	if (!ul.children.length) return;
	container.appendChild(ul);
	container.style.display = '';
	if (activeNode) renderTabMenu(activeNode, url + '/' + activeNode.name, (level || 0) + 1);
}

function renderMainMenu(tree, baseUrl) {
	const nav = byId('topmenu');
	if (!nav) return;

	const items = [];
	const addPal = (title, subtitle, pathHint, icon, target, search) => items.push({
		title, subtitle, pathHint, icon,
		[typeof target === 'function' ? 'action' : 'href']: target,
		search: (search || `${title} ${subtitle} ${pathHint}`).toLowerCase()
	});

	const dp = L.env.dispatchpath || [], activeSection = dp[1] || '', activePage = dp[2] || '';
	const list = h('ul', 'lx-nav-list');

	kids(tree).forEach((section) => {
		const secTitle = menuTitle(section), children = kids(section), isSectionActive = activeSection === section.name;
		const secIco = pathIcons.get(baseUrl + '/' + section.name);
		const navIcon = h('span', 'lx-nav-ico', [iconSvg(secIco, 16.5)]);

		if (!children.length) {
			if (!isLeafAction(section)) return;
			const href = L.url(baseUrl, section.name);
			addPal(secTitle, secTitle, baseUrl + '/' + section.name, secIco, href);
			const direct = E('a', {
				'class': 'lx-nav-direct' + (isSectionActive ? ' is-active' : ''),
				'href': href, 'title': secTitle, 'aria-current': isSectionActive ? 'page' : null
			}, [navIcon, h('span', 'lx-nav-label', [secTitle])]);
			list.appendChild(h('li', 'lx-nav-group', [direct]));
			return;
		}

		const subList = h('ul', 'lx-tree');
		children.forEach((child) => {
			const childTitle = _(child.title), isChildActive = isSectionActive && activePage === child.name;
			const cIco = pathIcons.get(baseUrl + '/' + section.name + '/' + child.name), href = L.url(baseUrl, section.name, child.name);
			const p = section.name + '/' + child.name;
			addPal(childTitle, secTitle, p, cIco, href);
			kids(tree.children[section.name]?.children?.[child.name] || child).forEach((g) => {
				const gt = _(g.title);
				addPal(gt, secTitle + ' › ' + childTitle, p + '/' + g.name, pathIcons.get(baseUrl + '/' + p + '/' + g.name), L.url(baseUrl, section.name, child.name, g.name));
			});
			const link = E('a', {
				'class': 'lx-tree-link' + (isChildActive ? ' is-active' : ''),
				'href': href, 'title': childTitle
			}, [h('span', 'lx-tree-ico', [iconSvg(cIco, 14.5)]), h('span', 'lx-tree-label', [childTitle])]);
			subList.appendChild(h('li', 'lx-tree-item', [link]));
		});

		const btn = E('button', {
			'type': 'button', 'class': 'lx-nav-item-btn', 'title': secTitle, 'aria-expanded': String(isSectionActive)
		}, [navIcon, h('span', 'lx-nav-label', [secTitle]), iconSvg('chev', 13, 1.7)]);
		const groupLi = h('li', 'lx-nav-group' + (isSectionActive ? ' is-open is-active' : ''), [btn, subList]);

		on(btn, 'click', () => {
			if (R.classList.contains('lx-collapsed')) {
				toggleSidebar();
				groupLi.classList.add('is-open');
				setA(btn, 'aria-expanded', 'true');
				return;
			}
			setA(btn, 'aria-expanded', String(groupLi.classList.toggle('is-open')));
		});

		list.appendChild(groupLi);
	});

	addPal(tr('切换浅色 / 深色模式', 'Toggle Theme'), tr('外观', 'Appearance'), 'theme', 'moon', toggleTheme, 'theme dark light 深色 浅色');
	addPal(tr('折叠 / 展开侧边栏', 'Toggle Sidebar'), tr('布局', 'Layout'), 'sidebar', 'pan', toggleSidebar, 'sidebar collapse 侧边栏 折叠');
	paletteItems = items;

	nav.textContent = '';
	nav.appendChild(list);
	on(nav, 'click', (e) => e.target.closest('a') && closeMobile());
}

function renderModeMenu(tree) {
	const ul = byId('modemenu'), rp = L.env.requestpath || [];
	kids(tree).forEach((child, index) => {
		const isActive = rp.length ? child.name === rp[0] : !index;
		if (ul) ul.appendChild(h('li', isActive ? 'active' : '', [E('a', { 'href': L.url(child.name) }, [_(child.title)])]));
		if (isActive) renderMainMenu(child, child.name);
	});
	if (ul && ul.children.length > 1) ul.style.display = '';
}

function renderAll(tree) {
	const dp = L.env.dispatchpath || [];
	let node = tree, url = '';
	assignMenuIcons(tree);
	renderModeMenu(tree);
	renderBreadcrumb(tree);
	if (dp.length >= 3) {
		for (let i = 0; i < 3 && node; i++) {
			node = node.children ? node.children[dp[i]] : null;
			url = url + (url ? '/' : '') + dp[i];
		}
		if (node) renderTabMenu(node, url);
	}
}

function initTooltips() {
	on(D, 'tooltip-open', (ev) => {
		const tip = ev.target;
		if (!tip?.classList?.contains('cbi-tooltip')) return;
		const t = tip.firstChild;
		let above = t?.nodeType === 3 && t.data.startsWith('▼');
		if (t?.nodeType === 3) t.data = t.data.replace(/^[▲▼]\s*/, '');
		const r = ev.detail?.target?.getBoundingClientRect?.();
		if (!r) {
			tip.dataset.pos = above ? 'top' : 'bottom';
			return;
		}
		const sx = window.pageXOffset, sy = window.pageYOffset, gap = 7;

		const tw = tip.offsetWidth, th = tip.offsetHeight;
		if (!above && r.bottom + th + gap + 8 > window.innerHeight && r.top - th - gap - 8 > 0) above = true;
		const top = above ? r.top + sy - th - gap : r.bottom + sy + gap;
		const left = Math.max(8 + sx, Math.min(r.left + sx, window.innerWidth + sx - tw - 12));
		const pad = Math.min(14, tw / 2);
		const ax = Math.max(pad, Math.min(r.left + sx - left + Math.min(r.width / 2, 18), tw - pad));
		tip.dataset.pos = above ? 'top' : 'bottom';
		tip.style.top = `${Math.max(8, Math.round(top))}px`;
		tip.style.left = `${Math.round(left)}px`;
		tip.style.setProperty('--lx-ax', `${Math.round(ax)}px`);
	});
}

export default baseclass.extend({
	__init__() {
		bindChrome();
		initThemeSwitcher();
		initCommandPalette();
		initCustomSelects();
		initTooltips();
		const dp = L.env.dispatchpath || [];
		if (dp[dp.length - 1] === 'nftables') initNftChains();
		initSyslogView();

		const ver = R.dataset.lxVer || '';
		if (ver && getStore('sessionStorage', 'lxinwrt_menu_ver') !== ver) {
			flushMenu();
			setStore('sessionStorage', 'lxinwrt_menu_ver', ver);
		}

		let retried = false;
		const load = () => ui.menu.load().then((tree) => {
			if (tree?.children?.admin?.children && !tree.children.admin.children.dashboard && !retried) {
				retried = true;
				flushMenu();
				return load();
			}
			renderAll(tree);
		});
		load();
	}
});
