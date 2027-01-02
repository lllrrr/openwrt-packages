'use strict';
'require baseclass';
'require zora.dom as dom';

/* zora/icons.js — Offline zero-build SVG icon library (static SVG bodies only) */

function cleanClass(s) { return String(s || '').replace(/[^A-Za-z0-9 _-]/g, '').trim(); }
function F(bg, body, fg) { return { bg: bg, fg: fg || '#FFFFFF', stroke: false, body: body }; }
function S(bg, body, fg) { return { bg: bg, fg: fg || '#FFFFFF', stroke: true, body: body }; }
function DF(label, bg, body, fg) { return { label: label, bg: bg, fg: fg || '#FFFFFF', stroke: false, body: body }; }
function DS(label, bg, body, fg) { return { label: label, bg: bg, fg: fg || '#FFFFFF', stroke: true, body: body }; }

function wrapSvg(entry, sz, forceMono) {
	var n = Math.max(10, Math.round(Number(sz) || 16));
	var vb = entry.vb || '0 0 24 24';
	if (entry.stroke)
		return '<svg viewBox="' + vb + '" width="' + n + '" height="' + n + '" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + entry.body + '</svg>';
	return '<svg viewBox="' + vb + '" width="' + n + '" height="' + n + '" fill="currentColor" aria-hidden="true"' + (forceMono ? ' data-mono="1"' : '') + '>' + entry.body + '</svg>';
}

function buildBadgeHTML(entry, title, size, extraClass) {
	var sz = Math.max(14, Math.round(Number(size) || 28));
	var extra = cleanClass(extraClass);
	var style = '--zico-bg:' + entry.bg + ';--zico-fg:' + entry.fg + ';width:' + sz + 'px;height:' + sz + 'px';
	return '<span class="zora-ico-badge' + (extra ? ' ' + extra : '') + '" style="' + style + '"' +
		(title ? ' title="' + dom.esc(title) + '"' : '') + '>' + wrapSvg(entry, Math.max(10, Math.round(sz * 0.62)), false) + '</span>';
}

function buildBadgeEl(entry, title, size, extraClass) {
	var sz = Math.max(14, Math.round(Number(size) || 28));
	var extra = cleanClass(extraClass);
	var el = document.createElement('span');
	el.className = 'zora-ico-badge' + (extra ? ' ' + extra : '');
	el.style.setProperty('--zico-bg', entry.bg);
	el.style.setProperty('--zico-fg', entry.fg);
	el.style.width = sz + 'px';
	el.style.height = sz + 'px';
	if (title) el.title = String(title);
	el.innerHTML = wrapSvg(entry, Math.max(10, Math.round(sz * 0.62)), false);
	return el;
}

var PATH_APPLE = '<path d="M16.4 12.6c0-2 1.6-3 1.7-3.1-1-1.4-2.4-1.6-2.9-1.6-1.2-.1-2.4.7-3 .7-.6 0-1.6-.7-2.6-.7-1.4 0-2.6.8-3.3 2-1.4 2.5-.4 6.1 1 8.1.7 1 1.5 2.1 2.5 2 1 0 1.4-.6 2.6-.6 1.2 0 1.5.6 2.6.6 1.1 0 1.8-1 2.4-2 .8-1.1 1.1-2.2 1.1-2.3 0 0-2.1-.8-2.1-3.1zM14.3 6.5c.6-.7 1-1.7.9-2.7-.8 0-1.9.6-2.5 1.3-.5.6-1 1.6-.9 2.6.9.1 1.9-.5 2.5-1.2z"/>';
var PATH_DOCKER = '<path d="M13.5 9.2h2.2v2h-2.2zm-2.7 0H13v2h-2.2zm-2.7 0h2.2v2H8.1zm-2.7 0h2.2v2H5.4zm5.4-2.5H13v2h-2.2zm-2.7 0h2.2v2H8.1zm5.4 0h2.2v2h-2.2zm-2.7-2.5H13v2h-2.2zm10.6 6.4c-.5-.3-1.6-.5-2.5-.2-.1-.9-.7-1.7-1.4-2.2l-.5-.3-.3.5c-.4.7-.5 1.9-.1 2.7-.4.2-1.1.5-2.1.5H2.8c-.3 1.7.1 3.9 1.4 5.4 1.2 1.4 3 2.1 5.4 2.1 5.1 0 8.9-2.4 10.6-6.7.7 0 2.2 0 3-1.5l.1-.3-.3-.2z"/>';
var PATH_XBOX = '<path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm-5.2 3.1a8 8 0 0 1 10.4 0c-1.5-.3-3.4.5-5.2 2-1.8-1.5-3.7-2.3-5.2-2zm-1.4 1.5c1.7.8 3.6 2.6 5.1 4.6-2 2.4-3.7 5-4.3 7A8 8 0 0 1 5.4 6.6zm13.2 0a8 8 0 0 1-.8 11.6c-.6-2-2.3-4.6-4.3-7 1.5-2 3.4-3.8 5.1-4.6zM12 12.7c1.9 2.1 3.5 4.3 4.2 6.2a8 8 0 0 1-8.4 0c.7-1.9 2.3-4.1 4.2-6.2z"/>';
var PATH_NINTENDO = '<path d="M10.5 3H7.4A4.4 4.4 0 0 0 3 7.4v9.2A4.4 4.4 0 0 0 7.4 21h3.1c.3 0 .5-.2.5-.5v-17c0-.3-.2-.5-.5-.5zm-1.2 16.2H7.4A2.6 2.6 0 0 1 4.8 16.6V7.4A2.6 2.6 0 0 1 7.4 4.8h1.9v14.4zM7.1 7.3a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zM16.6 3h-3.1c-.3 0-.5.2-.5.5v17c0 .3.2.5.5.5h3.1a4.4 4.4 0 0 0 4.4-4.4V7.4A4.4 4.4 0 0 0 16.6 3zm-.3 11.7a1.7 1.7 0 1 1 0-3.4 1.7 1.7 0 0 1 0 3.4z"/>';
var PATH_PLAYSTATION = '<path d="M9.6 4.2v15.4l3 .9V8.4c0-.6.3-1 .8-.8.6.2.8.8.8 1.5v4.4c2.3 1.1 4.3.1 4.3-2.9 0-2.8-1.4-4.3-4.4-5.3L9.6 4.2zm-1.3 10.6-4.4 1.5c-1.5.5-1.8 1.5-.6 2.1 1.2.5 2.9.5 4.3 0l.7-.3v-2l-1.3.4c-.6.2-1.1.1-1.3-.1-.2-.2.1-.5.6-.7l2-.7v-.2zm6.4-.8-1.1.4v2.1l3.6-1.3c1.6-.6 3.2-.4 3.7.2.4.4 0 1-1.1 1.4l-5.1 1.8v2.1l6.4-2.3c2-.7 2.5-2.1 1.2-3.2-1.2-1-3.7-1.2-6-.5l-1.6.3z"/>';

var DEVICE_ICONS = {
	macbook: DS('MacBook', '#2C2C2E', '<rect x="4" y="5" width="16" height="11" rx="1.6"/><path d="M10 5.4h4M2 18.5h20M5 16h14"/>'),
	imac: DS('iMac', '#3A3A3C', '<rect x="3" y="4" width="18" height="12.5" rx="1.8"/><path d="M3 14h18M9.5 16.5L8.5 20h7l-1-3.5M7.5 20h9"/>'),
	iphone: DS('iPhone', '#1D1D1F', '<rect x="6.5" y="2.5" width="11" height="19" rx="2.6"/><path d="M10.2 5.2h3.6M10 18.8h4"/>'),
	ipad: DS('iPad', '#2C2C2E', '<rect x="4.5" y="3" width="15" height="18" rx="2"/><circle cx="12" cy="5.5" r=".6" fill="currentColor" stroke="none"/><path d="M9.5 18.5h5"/>'),
	watch: DS('Apple Watch', '#1D1D1F', '<rect x="6.5" y="6" width="11" height="12" rx="3"/><path d="M9 6V3h6v3M9 18v3h6v-3M18.5 9.5v3M12 9.5v2.8l2 1.2"/>'),
	homepod: DS('HomePod', '#2C2C2E', '<rect x="5.5" y="5" width="13" height="14.5" rx="4.5"/><ellipse cx="12" cy="7.5" rx="3.8" ry="1.3"/><path d="M6.5 11.5h11M6.5 15h11"/>'),
	appletv: DS('Apple TV', '#1D1D1F', '<rect x="3.5" y="5.5" width="17" height="13" rx="3.5"/><polygon points="10.2,9.2 15.2,12 10.2,14.8" fill="currentColor" stroke="none"/><circle cx="17.5" cy="15.8" r=".7" fill="currentColor" stroke="none"/>'),
	apple: DF('Apple', '#1D1D1F', PATH_APPLE),
	proxmox: DS('Proxmox', '#E57000', '<path d="M4.5 6.5L9.5 12l-5 5.5M19.5 6.5L14.5 12l5 5.5" stroke-width="2.3"/><path d="M7.8 4.8L12 9.2l4.2-4.4M7.8 19.2L12 14.8l4.2 4.4" stroke-width="2"/>'),
	qnap: DS('QNAP NAS', '#0068B5', '<rect x="4" y="3.5" width="16" height="17" rx="2"/><path d="M9.5 3.5v17M14.5 3.5v17M6.8 15.5v2M12 15.5v2M17.2 15.5v2"/><circle cx="6.8" cy="7" r=".8" fill="currentColor" stroke="none"/><circle cx="12" cy="7" r=".8" fill="currentColor" stroke="none"/><circle cx="17.2" cy="7" r=".8" fill="currentColor" stroke="none"/>'),
	docker: DF('Docker', '#1D63ED', PATH_DOCKER),
	homeassistant: DF('Home Assistant', '#18BCF2', '<path d="M12 3.2 3.3 11.4a.8.8 0 0 0 .5 1.4H6v6.7c0 .8.6 1.5 1.5 1.5h9c.9 0 1.5-.7 1.5-1.5v-6.7h2.2a.8.8 0 0 0 .5-1.4L12 3.2zm0 5.4a1.3 1.3 0 1 1 0 2.6 1.3 1.3 0 0 1 0-2.6zm-3.2 3.2a1.2 1.2 0 1 1 0 2.4 1.2 1.2 0 0 1 0-2.4zm6.4 0a1.2 1.2 0 1 1 0 2.4 1.2 1.2 0 0 1 0-2.4zM11.3 19.5v-6.7h1.4v2.3l1.7-1.7.9.9-2.6 2.6v2.6h-1.4zm-1.4-2.5L8.2 15.3l.9-.9 1.7 1.7v.9h-.9z"/>'),
	jellyfin: DF('Jellyfin', '#00A4DC', '<path d="M12 3C8.8 3 2.8 14.3 4.3 17.5c1.5 3.1 13.9 3.1 15.4 0C21.2 14.3 15.2 3 12 3zm0 4.6c1.9 0 5.4 6.6 4.5 8.5-.9 1.8-8.1 1.8-9 0-.9-1.9 2.6-8.5 4.5-8.5zm0 3.2c-.8 0-2.3 2.8-1.9 3.6.4.8 3.4.8 3.8 0 .4-.8-1.1-3.6-1.9-3.6z"/>'),
	vaultwarden: DF('Vaultwarden', '#175DDC', '<path d="M12 2.5 4 5.5v6.4c0 4.8 3.4 8.7 8 9.9 4.6-1.2 8-5.1 8-9.9V5.5l-8-3zm0 2.2 5.8 2.2v5c0 3.5-2.3 6.5-5.8 7.6V4.7z"/>'),
	frigate: DS('Frigate NVR', '#1E88E5', '<path d="M3.5 12s3.2-5.5 8.5-5.5S20.5 12 20.5 12s-3.2 5.5-8.5 5.5S3.5 12 3.5 12zM4.5 5.5L7 4M19.5 5.5L17 4M4.5 18.5L7 20M19.5 18.5L17 20"/><circle cx="12" cy="12" r="2.6"/>'),
	qbittorrent: DS('qBittorrent', '#2F67BA', '<circle cx="8.2" cy="12" r="3.4"/><circle cx="15.8" cy="12" r="3.4"/><path d="M11.6 8.6v10.9M12.4 4.5v10.9"/>'),
	transmission: DS('Transmission', '#B50D0D', '<path d="M8 5h8" stroke-width="2.4"/><path d="M12 5v11M9.5 15.8l2.5 2 2.5-2"/><rect x="5" y="13" width="14" height="6.5" rx="1.8"/>'),
	qinglong: DS('Qinglong', '#16A34A', '<rect x="3.5" y="4" width="17" height="16" rx="2.5"/><path d="M7.5 9.5l3 2.5-3 2.5M12.5 14.5h4"/><circle cx="16.5" cy="8.5" r="1.2" fill="currentColor" stroke="none"/>'),
	moviepilot: DS('MoviePilot', '#6366F1', '<rect x="3.5" y="5" width="17" height="14" rx="2.2"/><path d="M3.5 9.2h17M8.2 5L6.8 9.2M13.5 5l-1.4 4.2M18.2 5l-1.4 4.2"/><polygon points="10.2,11.6 15.2,14.1 10.2,16.6" fill="currentColor" stroke="none"/>'),
	server: DS('Server', '#475569', '<rect x="3.5" y="4" width="17" height="6.5" rx="1.6"/><rect x="3.5" y="13.5" width="17" height="6.5" rx="1.6"/><circle cx="7" cy="7.25" r=".8" fill="currentColor" stroke="none"/><circle cx="7" cy="16.75" r=".8" fill="currentColor" stroke="none"/><path d="M11 7.25h6M11 16.75h6"/>'),
	nas: DS('NAS', '#0284C7', '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 9.5h16M4 14.5h16M12 6.8h4.8M12 12h4.8M12 17.2h4.8"/><circle cx="7.5" cy="6.8" r=".7" fill="currentColor" stroke="none"/><circle cx="7.5" cy="12" r=".7" fill="currentColor" stroke="none"/><circle cx="7.5" cy="17.2" r=".7" fill="currentColor" stroke="none"/>'),
	ups: DS('UPS', '#D97706', '<rect x="6" y="3.5" width="12" height="17" rx="2"/><polygon points="12.6,7 9.4,12.2 12,12.2 11.4,16.8 14.6,11.6 12,11.6" fill="currentColor" stroke="none"/>'),
	desktop: DS('Desktop PC', '#334155', '<rect x="3" y="4.5" width="13.5" height="10" rx="1.5"/><path d="M7.5 18H12M9.75 14.5V18"/><rect x="17.5" y="7" width="3.5" height="11" rx="1"/><circle cx="19.25" cy="10" r=".6" fill="currentColor" stroke="none"/>'),
	router: DS('Router / AP', '#0EA5E9', '<rect x="3.5" y="13.5" width="17" height="6" rx="1.8"/><path d="M7.5 13.5L6 6.5M16.5 13.5L18 6.5M9.5 8.8a3.6 3.6 0 0 1 5 0M7.8 6.2a6 6 0 0 1 8.4 0"/><circle cx="7.5" cy="16.5" r=".8" fill="currentColor" stroke="none"/><circle cx="11" cy="16.5" r=".8" fill="currentColor" stroke="none"/>'),
	tv: DS('Smart TV', '#374151', '<rect x="3" y="5" width="18" height="12" rx="1.8"/><path d="M8 20h8M12 17v3"/>'),
	xbox: DF('Xbox', '#107C10', PATH_XBOX),
	nintendo: DF('Nintendo Switch', '#E60012', PATH_NINTENDO),
	playstation: DF('PlayStation', '#00439C', PATH_PLAYSTATION),
	console: DS('Game Console', '#6D28D9', '<path d="M6.2 8.5h11.6a3.5 3.5 0 0 1 3.4 4.2l-.7 3.4a2.3 2.3 0 0 1-3.9 1.1L14.8 15.5H9.2l-1.8 1.7a2.3 2.3 0 0 1-3.9-1.1l-.7-3.4a3.5 3.5 0 0 1 3.4-4.2zM7.5 12h3M9 10.5v3"/><circle cx="15.2" cy="11.2" r=".8" fill="currentColor" stroke="none"/><circle cx="16.8" cy="12.8" r=".8" fill="currentColor" stroke="none"/>'),
	speaker: DS('Speaker', '#4F46E5', '<rect x="5.5" y="3" width="13" height="18" rx="2.2"/><circle cx="12" cy="7.8" r="1.4"/><circle cx="12" cy="14.6" r="3.2"/><circle cx="12" cy="14.6" r=".8" fill="currentColor" stroke="none"/>'),
	printer: DS('Printer', '#64748B', '<path d="M7 9V4h10v5"/><rect x="3.5" y="9" width="17" height="7.5" rx="1.8"/><rect x="7" y="14" width="10" height="6" rx=".8"/><circle cx="17" cy="11.8" r=".7" fill="currentColor" stroke="none"/>'),
	camera: DS('Camera', '#0D9488', '<path d="M3.5 8.5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2zM16.5 10.5l4-2.2v7.4l-4-2.2"/><circle cx="10" cy="12" r="2.4"/>'),
	doorbell: DS('Doorbell', '#2563EB', '<rect x="7" y="2.8" width="10" height="18.4" rx="4.5"/><circle cx="12" cy="8.2" r="2.2"/><circle cx="12" cy="15.5" r="1.9"/><circle cx="12" cy="15.5" r=".6" fill="currentColor" stroke="none"/>'),
	ac: DS('Air Conditioner', '#0284C7', '<rect x="3" y="4.5" width="18" height="8.5" rx="2"/><path d="M6.5 10h11M7.5 15.8c0 1.4-1 2.2-1 3.4M12 15.8c0 1.4-1 2.2-1 3.4M16.5 15.8c0 1.4-1 2.2-1 3.4"/>'),
	purifier: DS('Air Purifier', '#14B8A6', '<rect x="6" y="4" width="12" height="16.5" rx="2.6"/><circle cx="12" cy="10" r="2.8"/><path d="M9 15.5h6M9 18h6"/>'),
	fan: DS('Fan', '#06B6D4', '<circle cx="12" cy="10" r="6"/><circle cx="12" cy="10" r="1.5" fill="currentColor" stroke="none"/><path d="M12 8.5c0-2 1.6-3.2 2.8-2.5M13.3 10.8c1.7 1 2 2.9.8 3.6M10.7 10.8c-1.7 1-3.3.3-3.3-1.1M12 16v4.5M8.5 20.5h7"/>'),
	light: DS('Smart Light', '#F59E0B', '<path d="M9 17.5h6M10 20.5h4M12 3.5a5.5 5.5 0 0 0-3.3 9.9c.7.6 1.1 1.4 1.3 2.1h4c.2-.7.6-1.5 1.3-2.1A5.5 5.5 0 0 0 12 3.5z"/>'),
	plug: DS('Smart Plug', '#10B981', '<path d="M9 3.5V8M15 3.5V8M6.5 8h11v4a5.5 5.5 0 0 1-11 0V8zM12 17.5v3.3"/>'),
	appliance: DS('Appliance', '#EA580C', '<rect x="4.5" y="3.5" width="15" height="17" rx="2"/><path d="M4.5 8.2h15"/><circle cx="8" cy="5.8" r=".7" fill="currentColor" stroke="none"/><circle cx="11" cy="5.8" r=".7" fill="currentColor" stroke="none"/><circle cx="12" cy="14.2" r="3.4"/>'),
	pet: DF('Pet Device', '#D97706', '<circle cx="7.2" cy="9.2" r="1.8"/><circle cx="10.4" cy="6.6" r="1.8"/><circle cx="13.8" cy="6.6" r="1.8"/><circle cx="17" cy="9.2" r="1.8"/><path d="M12 11c-2.6 0-5 2.2-5 4.6 0 1.7 1.3 2.8 3 2.8 1 0 1.5-.4 2-.4s1 .4 2 .4c1.7 0 3-1.1 3-2.8 0-2.4-2.4-4.6-5-4.6z"/>'),
	ecoflow: DS('EcoFlow', '#16A34A', '<path d="M7.5 7.5V5.2A1.7 1.7 0 0 1 9.2 3.5h5.6a1.7 1.7 0 0 1 1.7 1.7v2.3"/><rect x="3.5" y="7.5" width="17" height="12.5" rx="2.2"/><polygon points="12.6,10.2 9.8,14.2 12,14.2 11.4,17.4 14.2,13.4 12,13.4" fill="currentColor" stroke="none"/>'),
	iot: DS('Smart IoT', '#64748B', '<rect x="7" y="7" width="10" height="10" rx="2"/><circle cx="12" cy="12" r="1.8" fill="currentColor" stroke="none"/><path d="M9.5 3.5V7M14.5 3.5V7M9.5 17v3.5M14.5 17v3.5M3.5 9.5H7M3.5 14.5H7M17 9.5h3.5M17 14.5h3.5"/>'),
	generic: DS('Generic Device', '#6B7280', '<path d="M12 3.5 19.5 7.8v8.4L12 20.5l-7.5-4.3V7.8L12 3.5zM12 12l7.5-4.2M12 12 4.5 7.8M12 12v8.5"/>')
};

var DEVICE_GROUPS = [
	{ group: 'apple', labelKey: 'icon.group.apple', label: 'Apple', labelZh: 'Apple 生态', keys: ['macbook', 'imac', 'iphone', 'ipad', 'watch', 'homepod', 'appletv', 'apple'] },
	{ group: 'homelab', labelKey: 'icon.group.homelab', label: 'Homelab & Services', labelZh: '服务与主机', keys: ['proxmox', 'qnap', 'docker', 'homeassistant', 'jellyfin', 'vaultwarden', 'frigate', 'qbittorrent', 'transmission', 'qinglong', 'moviepilot', 'server', 'nas', 'ups', 'desktop'] },
	{ group: 'media', labelKey: 'icon.group.media', label: 'Network & Media', labelZh: '网络与影音', keys: ['router', 'tv', 'xbox', 'nintendo', 'playstation', 'console', 'speaker', 'printer'] },
	{ group: 'iot', labelKey: 'icon.group.iot', label: 'Smart Home & IoT', labelZh: '智能家居', keys: ['camera', 'doorbell', 'ac', 'purifier', 'fan', 'light', 'plug', 'appliance', 'pet', 'ecoflow', 'iot', 'generic'] }
];

// Order matters: plug before pve, router before -ac, strict boundary on fan
var DEV_NAME_RULES = [
	[/homeassistant|home-assistant|hassio|\bhass\b/, 'homeassistant'], [/jellyfin/, 'jellyfin'],
	[/vaultwarden|bitwarden/, 'vaultwarden'], [/frigate/, 'frigate'], [/qbittorrent|qbit/, 'qbittorrent'],
	[/transmission/, 'transmission'], [/qinglong/, 'qinglong'], [/moviepilot/, 'moviepilot'],
	[/smartplug|plug|socket|chazuo|插座/, 'plug'], [/(^|[^a-z0-9])ups([^a-z0-9]|$)|santak|apc-ups/, 'ups'],
	[/be6500|rt-ac|rt-ax|tp-link|tplink|openwrt|unifi|router|(^|[^a-z])ap-|ax6000|ax3000|mesh-ap/, 'router'],
	[/proxmox|dockerhost|(^|[^a-z0-9])pve([^a-z0-9]|$)/, 'proxmox'], [/qnap/, 'qnap'],
	[/synology|truenas|unraid|(^|[^a-z0-9])nas([^a-z0-9]|$)/, 'nas'], [/docker/, 'docker'],
	[/imac/, 'imac'], [/macbook|chars-air|mac-air|mac-pro|macmini|mac-mini|macstudio|(^|[^a-z])mac([^a-z]|$)/, 'macbook'],
	[/ipad/, 'ipad'], [/watch/, 'watch'], [/iphone|kihitokou/, 'iphone'],
	[/homepod|apple-woshi|apple-keting|apple-shufang/, 'homepod'], [/appletv|apple-tv/, 'appletv'],
	[/xbox/, 'xbox'], [/nintendo|alarmo|(^|[^a-z])switch([^a-z]|$)/, 'nintendo'],
	[/playstation|(^|[^a-z0-9])ps[45]([^a-z0-9]|$)/, 'playstation'],
	[/doorbell|menling/, 'doorbell'], [/camera|(^|[^a-z])cam([^a-z]|$)|ezviz|hikvision|dahua/, 'camera'],
	[/lg-tv|oppo-tv|sony-tv|samsung-tv|hisense|tcl-tv|(^|[^a-z])tv([^a-z]|$)/, 'tv'],
	[/purifier|airfresh/, 'purifier'], [/standingfan|(^|[^a-z])fan([^a-z]|$)/, 'fan'],
	[/hualing|aqara-ac|aircon|(^|[^a-z])ac-|-ac([^a-z]|$)|(^|[^a-z])ac([^a-z]|$)/, 'ac'],
	[/yeelight|yuba|lamp|light|ceiling/, 'light'], [/ecoflow/, 'ecoflow'],
	[/pet-feeder|feeder|litter|(^|[^a-z])pet([^a-z]|$)/, 'pet'],
	[/ricecooker|dishwasher|air-fryer|airfryer|waterheater|ariston|washer|dryer|fridge|vacuum|roborock|dreame/, 'appliance'],
	[/printer|epson|canon|brother|hp-laser/, 'printer'], [/speaker|sonos|marshall|bose|jbl|xiaoai/, 'speaker']
];
var DEV_VENDOR_RULES = [
	[/proxmox/, 'proxmox'], [/qnap/, 'qnap'], [/synology/, 'nas'], [/nintendo/, 'nintendo'], [/ecoflow/, 'ecoflow']
];
var APPLE_DTYPE = { phone: 'iphone', tablet: 'ipad', wearable: 'watch', computer: 'macbook', speaker: 'homepod', tv: 'appletv' };
var DTYPE_MAP = {
	phone: 'iphone', mobile: 'iphone', tablet: 'ipad', wearable: 'watch', watch: 'watch',
	laptop: 'macbook', computer: 'desktop', desktop: 'desktop', pc: 'desktop', tv: 'tv', media: 'tv',
	camera: 'camera', speaker: 'speaker', audio: 'speaker', printer: 'printer', console: 'console',
	game: 'console', network: 'router', router: 'router', ap: 'router', server: 'server', nas: 'nas',
	iot: 'iot', smart: 'iot'
};

function resolveDeviceKey(dev) {
	if (!dev) return 'generic';
	if (typeof dev === 'string') dev = { name: dev };
	if (dev.icon && DEVICE_ICONS[dev.icon]) return dev.icon;
	var s = ((dev.name || '') + ' ' + (dev.host || '') + ' ' + (dev.hostname || '')).toLowerCase();
	var vendor = String(dev.vendor || '').toLowerCase();
	var dtype = String(dev.device_type || dev.type || '').toLowerCase();
	var mac = String(dev.mac || '').toLowerCase();
	for (var i = 0; i < DEV_NAME_RULES.length; i++) {
		if (DEV_NAME_RULES[i][0].test(s)) return DEV_NAME_RULES[i][1];
	}
	if (/enics/.test(s) || (/msi|micro-star/.test(vendor) && (dtype === 'computer' || !dtype))) return 'desktop';
	if (mac.indexOf('02:42:') === 0) return 'docker';
	for (var j = 0; j < DEV_VENDOR_RULES.length; j++) {
		if (DEV_VENDOR_RULES[j][0].test(vendor)) return DEV_VENDOR_RULES[j][1];
	}
	if (/apple/.test(vendor)) return APPLE_DTYPE[dtype] || 'apple';
	if (/(^|[^a-z])lg([^a-z]|$)|lg electronics/.test(vendor)) return 'tv';
	return DTYPE_MAP[dtype] || 'generic';
}

var APP_ICONS = {
	apple: F('#1D1D1F', PATH_APPLE),
	icloud: F('#2B8AF6', '<path d="M18.2 18.5H7.1a4.3 4.3 0 0 1-.6-8.5 5.4 5.4 0 0 1 10.3-1.2 4.1 4.1 0 0 1 1.4 9.7z"/>'),
	itunes: F('#EA4CC0', '<path d="M17.5 4.2 9.2 6.1c-.6.1-1 .7-1 1.3v8.4a2.7 2.7 0 1 0 1.8 2.5V10.1l6.5-1.5v5.5a2.7 2.7 0 1 0 1.8 2.5V5.2c0-.7-.2-1.1-.8-1z"/>'),
	microsoft: F('#0078D4', '<rect x="4" y="4" width="7.2" height="7.2" rx=".6"/><rect x="12.8" y="4" width="7.2" height="7.2" rx=".6"/><rect x="4" y="12.8" width="7.2" height="7.2" rx=".6"/><rect x="12.8" y="12.8" width="7.2" height="7.2" rx=".6"/>'),
	azure: F('#0078D4', '<path d="M13.2 4.2 6.4 18.4H3.2l5.6-11.2 4.4-3zm.6.8 7 14.2H9.6l4.6-2.4 2.4.8-2.8-6.4-2.8 5.2-1.8-.8 4.6-10.6z"/>'),
	bing: F('#008373', '<path d="M6.8 3.5v14.8l3.8 2.2 6.6-3.9v-4.2l-5.2-2.2 1.8 3.2-3.2 1.9V5.4L6.8 3.5z"/>'),
	xbox: F('#107C10', PATH_XBOX),
	onedrive: F('#0364B8', '<path d="M10.4 7.6a4.7 4.7 0 0 1 4.4 3.1 3.7 3.7 0 0 1 4.4 3.7 3.6 3.6 0 0 1-3.6 3.6H7.4a3.9 3.9 0 0 1-1.3-7.6 4.7 4.7 0 0 1 4.3-2.8z"/>'),
	copilot: S('#2563EB', '<path d="M4.5 13.5c0-3.2 2.4-6 7.5-6s7.5 2.8 7.5 6v2.2a2.3 2.3 0 0 1-2.3 2.3H6.8a2.3 2.3 0 0 1-2.3-2.3v-2.2zM8.5 7.7L9.8 5h4.4l1.3 2.7"/><path d="M9.5 12v2.5M14.5 12v2.5" stroke-width="2.2"/>'),
	google: F('#4285F4', '<path d="M20.4 12.2c0-.7-.1-1.3-.2-1.9H12v3.6h4.7a4 4 0 0 1-1.7 2.6v2.2h2.8c1.6-1.5 2.6-3.7 2.6-6.5zM12 20.8c2.4 0 4.4-.8 5.8-2.1l-2.8-2.2c-.8.5-1.8.9-3 .9-2.3 0-4.3-1.6-5-3.7H4.1v2.3a8.8 8.8 0 0 0 7.9 4.8zM7 13.7a5.3 5.3 0 0 1 0-3.4V8H4.1a8.8 8.8 0 0 0 0 8L7 13.7zM12 6.6c1.3 0 2.5.4 3.4 1.3l2.5-2.5A8.5 8.5 0 0 0 12 3.2 8.8 8.8 0 0 0 4.1 8L7 10.3c.7-2.1 2.7-3.7 5-3.7z"/>'),
	gemini: F('#4285F4', '<path d="M12 2.6c.7 5.2 4.2 8.7 9.4 9.4-5.2.7-8.7 4.2-9.4 9.4-.7-5.2-4.2-8.7-9.4-9.4 5.2-.7 8.7-4.2 9.4-9.4z"/>'),
	youtube: F('#FF0000', '<path d="M21 8.2a2.6 2.6 0 0 0-1.8-1.8C17.6 6 12 6 12 6s-5.6 0-7.2.4A2.6 2.6 0 0 0 3 8.2 27 27 0 0 0 2.6 12c0 1.4.2 2.6.4 3.8a2.6 2.6 0 0 0 1.8 1.8c1.6.4 7.2.4 7.2.4s5.6 0 7.2-.4a2.6 2.6 0 0 0 1.8-1.8c.2-1.2.4-2.4.4-3.8 0-1.4-.2-2.6-.4-3.8zM10.1 14.8V9.2l4.9 2.8-4.9 2.8z"/>'),
	googleplay: F('#0F9D58', '<path d="M5.4 3.6c-.4.3-.6.8-.6 1.4v14c0 .6.2 1.1.6 1.4l7.8-8.4-7.8-8.4zm9.1 7.2 2.5-2.6-9.8-5.5 7.3 8.1zm0 2.4-7.3 8.1 9.8-5.5-2.5-2.6zm3.7-4.1-2.5 2.9 2.5 2.9 2.2-1.2c.9-.5.9-1.9 0-2.4l-2.2-2.2z"/>'),
	github: F('#24292F', '<path d="M12 2.5a9.5 9.5 0 0 0-3 18.5c.5.1.7-.2.7-.5v-1.8c-2.8.6-3.4-1.2-3.4-1.2-.5-1.1-1.1-1.4-1.1-1.4-.9-.6.1-.6.1-.6 1 .1 1.5 1 1.5 1 .9 1.5 2.3 1.1 2.9.8.1-.6.3-1.1.6-1.3-2.2-.2-4.6-1.1-4.6-5 0-1.1.4-2 1-2.7-.1-.3-.4-1.3.1-2.6 0 0 .8-.3 2.7 1a9.4 9.4 0 0 1 5 0c1.9-1.3 2.7-1 2.7-1 .5 1.3.2 2.3.1 2.6.6.7 1 1.6 1 2.7 0 3.9-2.4 4.8-4.6 5 .4.3.7.9.7 1.8v2.7c0 .3.2.6.7.5A9.5 9.5 0 0 0 12 2.5z"/>'),
	docker: F('#1D63ED', PATH_DOCKER),
	npm: F('#CB3837', '<path d="M4 4v16h16V4H4zm13.2 13.2h-2.8V9.6h-2.8v7.6H6.8V6.8h10.4v10.4z"/>'),
	cloudflare: F('#F38020', '<path d="M16.4 17.2H5.8a2.8 2.8 0 0 1-.5-5.5 4.7 4.7 0 0 1 9.1-1.4 3.4 3.4 0 0 1 4.4 3.3 2.5 2.5 0 0 1-2.4 3.6z"/><path d="M18.6 9.8l1.8-.6M17.4 7.7l1.3-1.4M15.1 6.5l.5-1.9" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>'),
	aws: S('#232F3E', '<path d="M12 4.5 18 7.8v5.4L12 16.5 6 13.2V7.8L12 4.5zM12 11l6-3.2M12 11 6 7.8M12 11v5.5"/><path d="M4.5 17.5c4.2 3 10.8 3 15 0" stroke-width="2"/><polyline points="17.5,16.5 20,17.2 19,19.6"/>', '#FF9900'),
	homebrew: S('#E89B2D', '<path d="M6.5 9h9.5v9a2 2 0 0 1-2 2H8.5a2 2 0 0 1-2-2V9zM16 10.5h2.2a1.8 1.8 0 0 1 0 3.6H16M6.5 9a2.5 2.5 0 0 1 2-3.5 2.8 2.8 0 0 1 5 0 2.5 2.5 0 0 1 2.5 3.5"/>', '#1D1D1F'),
	jsdelivr: F('#E84D3D', '<path d="M12 2.8 4.2 7.3v9.4L12 21.2l7.8-4.5V7.3L12 2.8zm1 4.2-1 4.4h3.2L11 17l1-4.4H8.8L13 7z"/>'),
	linuxdo: F('#1F2937', '<circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8.5 9.2h7V11h-7zm0 3.8h4.8v1.8H8.5z"/><circle cx="15.2" cy="13.9" r="1.2"/>'),
	v2ex: S('#2E2E32', '<polyline points="4.5,7.5 8.5,16.5 12.5,7.5" stroke-width="2.2"/><path d="M14.5 9.5a2.3 2.3 0 0 1 4.4.8c0 1.8-4.4 3.4-4.4 6.2h4.8" stroke-width="2.1"/>'),
	nvidia: S('#76B900', '<path d="M3.5 12c2.2-4.2 5.4-6 8.5-6 4 0 7.2 2.5 8.5 6-1.3 3.5-4.5 6-8.5 6-3.1 0-6.3-1.8-8.5-6z" stroke-width="2"/><path d="M8.2 12c1.2-2.2 2.8-3 4.3-3 1.9 0 3.3 1.3 3.3 3s-1.4 3-3.3 3c-1.4 0-2.5-.8-2.8-2" stroke-width="1.9"/><circle cx="12.2" cy="12" r="1.1" fill="currentColor" stroke="none"/>'),
	trae: S('#111827', '<rect x="4" y="4" width="16" height="16" rx="4" stroke-width="2"/><polyline points="8.5,9 12.5,12 8.5,15" stroke-width="2.2"/><path d="M13 15h3.5" stroke-width="2.2"/>', '#10B981'),
	cursor: F('#18181B', '<path d="M12 2.8 4.2 7.3v9.4L12 21.2l7.8-4.5V7.3L12 2.8zm0 2.3 5.5 3.2-5.5 9.6V5.1z"/>'),
	openai: S('#10A37F', '<path d="M12 5.2a3.3 3.3 0 0 1 5.7 2.2 3.3 3.3 0 0 1 1.4 5.9 3.3 3.3 0 0 1-4.3 4.6 3.3 3.3 0 0 1-5.8-.9 3.3 3.3 0 0 1-2.8-5.3 3.3 3.3 0 0 1 2.9-5.4A3.3 3.3 0 0 1 12 5.2z"/><polygon points="12,9.2 14.4,10.6 14.4,13.4 12,14.8 9.6,13.4 9.6,10.6" stroke-width="1.5"/>'),
	claude: S('#D97757', '<path d="M12 3.2v17.6M3.2 12h17.6" stroke-width="2"/><path d="M5.8 5.8l12.4 12.4M18.2 5.8L5.8 18.2" stroke-width="1.9"/><path d="M7.5 4.2l9 15.6M16.5 4.2l-9 15.6" stroke-width="1.4"/>'),
	deepseek: F('#4D6BFE', '<path d="M18.6 7.4c-1-.3-2 .4-2.5 1.3-.9-1.7-3-2.9-5.4-2.9-3.6 0-6.5 2.7-6.5 6.1 0 3.5 2.9 6.3 6.8 6.3 3.5 0 6.2-2.2 6.8-5.4 1-.4 2.1-1.3 2.5-2.6.2-.7-.2-1.2-.8-1.1-.5.1-.8.4-1.2.4.2-.8.9-1.6.3-2.1zM9.4 11.4a1.1 1.1 0 1 1 0 2.2 1.1 1.1 0 0 1 0-2.2z"/>'),
	xai: F('#111111', '<path d="M15.8 4h3.1l-6.7 8.4L19.4 20h-3.2l-5.3-6.1L6.2 20H3.1l7.1-8.8L4.4 4h3.2l4.7 5.5L15.8 4z"/><circle cx="17.8" cy="11.8" r="1.6"/>'),
	meta: S('#0668E1', '<path d="M4.2 14.2c0-3.4 2.1-6.2 4.3-6.2 2 0 3.1 2 4.2 4 1.1 2 2.2 4 4.1 4 1.7 0 3-1.4 3-3.4 0-2.8-1.8-5.2-3.9-5.2-2 0-3.1 1.8-4.2 3.8-1.1 2-2.3 4.8-4.3 4.8-1.8 0-3.2-1.3-3.2-1.8z" stroke-width="2.2"/>'),
	huggingface: S('#F59E0B', '<circle cx="12" cy="11.5" r="7.2"/><circle cx="9.6" cy="10.2" r=".9" fill="currentColor" stroke="none"/><circle cx="14.4" cy="10.2" r=".9" fill="currentColor" stroke="none"/><path d="M9.4 13.5c.8 1.2 4.4 1.2 5.2 0M5 15.5c-1.3.4-1.6 2-.3 2.7l2.5 1.3M19 15.5c1.3.4 1.6 2 .3 2.7l-2.5 1.3"/>', '#1D1D1F'),
	doubao: F('#2563EB', '<path d="M12 3.2c-4.7 0-8.4 3.6-8.4 8.2 0 2.1.8 4 2.1 5.4l-.8 3.2 3.3-.9a8.7 8.7 0 0 0 3.8.9c4.7 0 8.4-3.6 8.4-8.2S16.7 3.2 12 3.2zm-2.8 9.2a1.4 1.4 0 1 1 0-2.8 1.4 1.4 0 0 1 0 2.8zm5.6 0a1.4 1.4 0 1 1 0-2.8 1.4 1.4 0 0 1 0 2.8z"/>'),
	kimi: F('#18181B', '<path d="M14.8 4.2a7.8 7.8 0 1 0 5 13.6 6.4 6.4 0 0 1-5-13.6zM17.2 5.2l.6 1.8 1.8.6-1.8.6-.6 1.8-.6-1.8-1.8-.6 1.8-.6z"/>'),
	qwen: F('#6366F1', '<path d="M12 3.2 14.3 8l5.2.8-3.7 3.7.8 5.2L12 15.3l-4.6 2.4.8-5.2L4.5 8.8 9.7 8 12 3.2z"/>'),
	perplexity: S('#1F8E94', '<path d="M12 3.5v17M6 7.5L12 3.5l6 4M6 16.5L12 20.5l6-4M6 12h12"/><rect x="6" y="7.5" width="12" height="9" rx="1"/>'),
	yuanbao: F('#0EA5E9', '<path d="M12 5.5c2.2 0 4 1.4 4.4 3.3 2 .4 3.6 1.7 3.6 3.5 0 2.9-3.6 5.2-8 5.2s-8-2.3-8-5.2c0-1.8 1.6-3.1 3.6-3.5C8 6.9 9.8 5.5 12 5.5z"/>'),
	x: F('#111111', '<path d="M17.5 3.8h2.8l-6.1 7 7.2 9.4h-5.6l-4.4-5.7-5 5.7H3.6l6.5-7.5L3.2 3.8h5.7l4 5.2 4.6-5.2zm-1 14.7h1.5L8.2 5.4H6.6l9.9 13.1z"/>'),
	telegram: F('#26A5E4', '<path d="M20.3 4.6 3.4 11.1c-1.1.4-1.1 1.1-.2 1.4l4.3 1.3 1.7 5.2c.2.6.1.8.8.8.5 0 .8-.2 1.1-.5l2.2-2.1 4.4 3.2c.8.5 1.4.2 1.6-.8l2.8-13.2c.3-1.2-.5-1.8-1.8-1.8zm-2.9 3.6-7.6 6.8-.3 3.1-1.3-4 9.2-5.9z"/>'),
	discord: F('#5865F2', '<path d="M19 6.3a14 14 0 0 0-3.5-1.1l-.4.9a13 13 0 0 0-6.2 0l-.4-.9A14 14 0 0 0 5 6.3C2.8 9.6 2.2 12.8 2.5 16a14.3 14.3 0 0 0 4.3 2.2l.9-1.5a9.3 9.3 0 0 1-1.5-.7l.4-.3a10 10 0 0 0 10.8 0l.4.3a9.3 9.3 0 0 1-1.5.7l.9 1.5a14.3 14.3 0 0 0 4.3-2.2c.4-3.7-.6-6.9-2.5-9.7zM9.2 14.1c-.9 0-1.6-.8-1.6-1.8s.7-1.8 1.6-1.8 1.6.8 1.6 1.8-.7 1.8-1.6 1.8zm5.6 0c-.9 0-1.6-.8-1.6-1.8s.7-1.8 1.6-1.8 1.6.8 1.6 1.8-.7 1.8-1.6 1.8z"/>'),
	reddit: F('#FF4500', '<path d="M19.5 11.4a1.9 1.9 0 0 0-3.2-1.3 8.8 8.8 0 0 0-4.8-1.5l.8-3.8 2.7.6a1.4 1.4 0 1 0 .2-1l-3.2-.7a.5.5 0 0 0-.6.4l-.9 4.5a8.8 8.8 0 0 0-4.9 1.5 1.9 1.9 0 1 0-2.1 3.1v.6c0 3 3.5 5.4 7.8 5.4s7.8-2.4 7.8-5.4v-.6a1.9 1.9 0 0 0 .4-1.8zM9.2 14a1.2 1.2 0 1 1 0-2.4 1.2 1.2 0 0 1 0 2.4zm5.6 0a1.2 1.2 0 1 1 0-2.4 1.2 1.2 0 0 1 0 2.4zm-5.5 2.4c.8.8 2.3 1.1 3.4 1.1s2.6-.3 3.4-1.1a.5.5 0 0 1 .8.8c-1.1 1.1-2.8 1.4-4.2 1.4s-3.1-.3-4.2-1.4a.5.5 0 0 1 .8-.8z"/>'),
	instagram: S('#E1306C', '<rect x="4" y="4" width="16" height="16" rx="4.5" stroke-width="2"/><circle cx="12" cy="12" r="3.6" stroke-width="2"/><circle cx="16.8" cy="7.2" r="1" fill="currentColor" stroke="none"/>'),
	facebook: F('#1877F2', '<path d="M13.8 20.5v-7.8h2.6l.4-3h-3V7.8c0-.9.3-1.5 1.5-1.5h1.6V3.6c-.3 0-1.3-.1-2.4-.1-2.4 0-4 1.4-4 4.1v2.1H8v3h2.5v7.8h3.3z"/>'),
	whatsapp: F('#25D366', '<path d="M12 3a8.8 8.8 0 0 0-7.7 13.1L3.2 21l5-1.3A8.8 8.8 0 1 0 12 3zm4.8 12.2c-.2.6-1.2 1.1-1.7 1.2-.5.1-1 .1-1.7-.1-1.6-.5-3.4-2-4.4-3.7-.7-1.1-1.1-2.2-1.1-3.1 0-.9.5-1.5.9-1.8.3-.2.7-.2.9-.2h.6c.2 0 .5 0 .7.6l.9 2.1c.1.2.1.4 0 .6l-.5.6c-.2.2-.3.4-.1.7.5.9 1.3 1.7 2.2 2.1.3.1.5.1.7-.1l.8-.9c.2-.2.4-.2.6-.1l2 .9c.3.1.5.2.5.4.1.2.1.7-.3 1.4z"/>'),
	twitch: F('#9146FF', '<path d="M4.8 3.5 3.5 6.8v11.6h4.2V21l2.8-2.6h3.5l5.5-5.2V3.5H4.8zm12.8 8.8-2.8 2.6h-3.6l-2.4 2.2v-2.2H6.4V5.4h11.2v6.9zm-2.8-4.5h1.6V12h-1.6zm-4.2 0h1.6V12h-1.6z"/>'),
	netflix: F('#E50914', '<path d="M6.5 3.5h3.3l4.4 11.4V3.5h3.3v17h-3.3L9.8 9.1v11.4H6.5v-17z"/>'),
	disney: S('#113CCF', '<path d="M4 13.5a8.5 8.5 0 0 1 14.2-3.5M6 12v6h2.8a3 3 0 0 0 0-6H6z" stroke-width="2"/><path d="M16.5 12.5v6M13.5 15.5h6" stroke-width="2.2"/>'),
	primevideo: S('#00A8E1', '<polygon points="9.5,6.5 16.5,10.5 9.5,14.5" fill="currentColor" stroke="none"/><path d="M5 16.8c4.2 2.8 9.8 2.8 14 0" stroke-width="2"/><polyline points="17,15.8 19.3,16.5 18.4,18.8"/>'),
	spotify: S('#1DB954', '<path d="M5.2 9.2c4.5-1.3 9.8-1 13.6 1.1" stroke-width="2.2"/><path d="M6.4 13c3.8-1 8.1-.7 11.2 1" stroke-width="2"/><path d="M7.6 16.6c3-.8 6.4-.5 8.8.8" stroke-width="1.8"/>'),
	steam: F('#1B2838', '<path d="M12 2.5a9.5 9.5 0 0 0-9.4 8.2l5 2.1a2.7 2.7 0 0 1 1.6-.4l2.3-3.3a3.7 3.7 0 1 1 3.7 3.8l-3.2 2.3a2.7 2.7 0 0 1-5.3.7l-3.6-1.5A9.5 9.5 0 1 0 12 2.5zm3.2 4.3a2.2 2.2 0 1 0 0 4.4 2.2 2.2 0 0 0 0-4.4zm-6 7.4a1.6 1.6 0 1 0 0 3.2 1.6 1.6 0 0 0 0-3.2z"/>'),
	playstation: F('#00439C', PATH_PLAYSTATION),
	nintendo: F('#E60012', PATH_NINTENDO),
	slack: F('#4A154B', '<rect x="10.2" y="3.5" width="3" height="6.8" rx="1.5"/><circle cx="7.4" cy="8.8" r="1.5"/><rect x="13.7" y="10.2" width="6.8" height="3" rx="1.5"/><circle cx="15.2" cy="7.4" r="1.5"/><rect x="10.8" y="13.7" width="3" height="6.8" rx="1.5"/><circle cx="16.6" cy="15.2" r="1.5"/><rect x="3.5" y="10.8" width="6.8" height="3" rx="1.5"/><circle cx="8.8" cy="16.6" r="1.5"/>'),
	webex: S('#00BCEB', '<circle cx="9.2" cy="12" r="4.8" stroke-width="2.2"/><circle cx="14.8" cy="12" r="4.8" stroke-width="2.2"/>'),
	zoom: F('#2D8CFF', '<path d="M3.5 8.5a2 2 0 0 1 2-2h7.8a3.2 3.2 0 0 1 3.2 3.2v5.8a2 2 0 0 1-2 2H6.7a3.2 3.2 0 0 1-3.2-3.2V8.5zm14 2.2 3.5-2.6a.6.6 0 0 1 1 .5v6.8a.6.6 0 0 1-1 .5l-3.5-2.6v-2.6z"/>'),
	notion: S('#191919', '<rect x="4.5" y="4" width="15" height="16" rx="2" stroke-width="2"/><path d="M9 15.8V8.5l6 7.3V8.5" stroke-width="2"/>'),
	dropbox: F('#0061FF', '<polygon points="7.5,4.2 3,7.3 7.5,10.4 12,7.3"/><polygon points="16.5,4.2 12,7.3 16.5,10.4 21,7.3"/><polygon points="3,13.5 7.5,16.6 12,13.5 7.5,10.4"/><polygon points="16.5,10.4 12,13.5 16.5,16.6 21,13.5"/><polygon points="12,14.8 7.5,17.8 12,20.5 16.5,17.8"/>'),
	mihoyo: F('#2563EB', '<path d="M12 2.5 14.6 9.4 21.5 12l-6.9 2.6L12 21.5l-2.6-6.9L2.5 12l6.9-2.6L12 2.5zm0 5.7-1.4 2.4L8.2 12l2.4 1.4L12 15.8l1.4-2.4L15.8 12l-2.4-1.4L12 8.2z"/>'),
	riot: F('#D13639', '<path d="M12.6 4.2 4.4 8l2 7.2h2.2l-.7-4.5.9-.3 1.1 4.8h2.2l-.4-5.4.9-.3.9 5.7h2.2l.2-6 .9-.3.5 6.3h2.3l1.3-7.4-8.3-3.6zM6.8 17l11 2.2.4-2.2H6.8z"/>'),
	wechat: F('#07C160', '<path d="M9.4 4.5C5.5 4.5 2.4 7 2.4 10.2c0 1.8 1 3.4 2.6 4.4l-.6 2.1 2.3-1.1c.9.2 1.8.4 2.7.4h.5a5.5 5.5 0 0 1-.4-2c0-3.3 3-5.9 6.8-5.9h.5C15.9 5.9 12.9 4.5 9.4 4.5zM7.2 8.8a.9.9 0 1 1 0-1.8.9.9 0 0 1 0 1.8zm4.4 0a.9.9 0 1 1 0-1.8.9.9 0 0 1 0 1.8z"/><path d="M16.2 9.4c-3.1 0-5.6 2.1-5.6 4.6s2.5 4.6 5.6 4.6c.7 0 1.4-.1 2.1-.4l1.9 1-.5-1.8c1.3-.8 2.1-2 2.1-3.4 0-2.5-2.5-4.6-5.6-4.6zm-1.8 3.9a.8.8 0 1 1 0-1.6.8.8 0 0 1 0 1.6zm3.6 0a.8.8 0 1 1 0-1.6.8.8 0 0 1 0 1.6z"/>'),
	qq: F('#12B7F5', '<path d="M12 2.8c-3.2 0-5.4 2.5-5.4 5.9v.7c-1.5 1.4-2.5 3.6-2.4 5.1.1.9.7.9 1.4.2.2 1.3.9 2.4 1.9 3.1-.7.4-1.3.9-1.2 1.4.1.7 1.6 1 3.3.7.8.2 1.6.3 2.4.3s1.6-.1 2.4-.3c1.7.3 3.2 0 3.3-.7.1-.5-.5-1-1.2-1.4 1-.7 1.7-1.8 1.9-3.1.7.7 1.3.7 1.4-.2.1-1.5-.9-3.7-2.4-5.1v-.7C17.4 5.3 15.2 2.8 12 2.8z"/>'),
	xiaohongshu: S('#FE2C55', '<path d="M5.5 5.2A1.7 1.7 0 0 1 7.2 3.5h9.6a1.7 1.7 0 0 1 1.7 1.7v13.6a1.7 1.7 0 0 1-1.7 1.7H7.2a1.7 1.7 0 0 1-1.7-1.7V5.2zM8.8 3.5v17"/><path d="M14.2 14.5c-1.8-1.3-2.8-2.3-2.8-3.4a1.5 1.5 0 0 1 2.8-.7 1.5 1.5 0 0 1 2.8.7c0 1.1-1 2.1-2.8 3.4z" fill="currentColor" stroke="none"/>'),
	douyin: F('#161823', '<path d="M16.5 4.2c.6 1.8 2 3 3.8 3.2v2.9a6.7 6.7 0 0 1-3.8-1.2v5.4a5.4 5.4 0 1 1-4.8-5.4v3a2.4 2.4 0 1 0 1.8 2.3V4.2h3z"/>'),
	bilibili: S('#FB7299', '<path d="M8.5 4.2L10.8 7M15.5 4.2L13.2 7"/><rect x="3.5" y="7" width="17" height="12.5" rx="3.2" stroke-width="2"/><path d="M8.2 11.8l1.6 1.2M15.8 11.8l-1.6 1.2" stroke-width="2.2"/><path d="M10.2 15.5c.7.7 1.3.7 1.8 0 .5.7 1.1.7 1.8 0" stroke-width="1.6"/>'),
	kuaishou: F('#FF4906', '<circle cx="8.2" cy="7.4" r="3"/><circle cx="14.6" cy="7.4" r="3"/><path d="M5 10.8h12.8a1.6 1.6 0 0 1 1.6 1.6v5.2a1.6 1.6 0 0 1-1.6 1.6H5a1.6 1.6 0 0 1-1.6-1.6v-5.2A1.6 1.6 0 0 1 5 10.8zm14.4 2.4 2.6-1.5v5.6l-2.6-1.5z"/>'),
	weibo: F('#E6162D', '<path d="M10.3 18.6c-4 0-7.1-1.9-7.1-4.5 0-1.6 1.1-3.5 2.9-5.1 2-1.8 4.2-2.6 5.1-1.8.4.4.3 1-.1 1.8 1.5-.6 3-.6 3.6.2.3.4.3 1-.1 1.7 1.6.5 2.7 1.5 2.7 2.9 0 2.7-3.2 4.8-7 4.8zm-.7-6.3c-1.7.3-2.9 1.5-2.6 2.8.3 1.2 1.8 1.9 3.5 1.5 1.7-.3 2.9-1.5 2.6-2.8-.3-1.2-1.8-1.9-3.5-1.5z"/><path d="M16.5 6.8a4.2 4.2 0 0 1 2.8 3.6m-2-6a6.8 6.8 0 0 1 4.5 5.8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>'),
	zhihu: S('#0066FF', '<path d="M6.8 5.5 5.2 11.2M6.2 8.8h5.2M5.2 12.6h6.4M8.6 8.8c0 4.5-1.2 7.5-3.4 9.5M8.8 14.5l2.8 3.2"/><rect x="13.5" y="7.8" width="5.5" height="9.2" rx="1"/>'),
	douban: S('#00B51D', '<path d="M5 6h14M4.5 18.5h15" stroke-width="2.1"/><rect x="6.5" y="9" width="11" height="5.5" rx="1" stroke-width="2"/><path d="M8.8 14.5l-1 4M15.2 14.5l1 4"/>'),
	baidu: F('#2932E1', '<ellipse cx="6.2" cy="10.2" rx="1.7" ry="2.2" transform="rotate(-18 6.2 10.2)"/><ellipse cx="10" cy="6.8" rx="1.7" ry="2.3"/><ellipse cx="14.2" cy="6.8" rx="1.7" ry="2.3"/><ellipse cx="17.8" cy="10.2" rx="1.7" ry="2.2" transform="rotate(18 17.8 10.2)"/><path d="M12 11.2c-2.8 0-5.4 2.4-5.4 4.8 0 1.8 1.5 3 3.3 3 1 0 1.5-.3 2.1-.3s1.1.3 2.1.3c1.8 0 3.3-1.2 3.3-3 0-2.4-2.6-4.8-5.4-4.8z"/>'),
	baidupan: F('#06A7FF', '<path d="M16.5 18.2H7.2a3.8 3.8 0 0 1-.8-7.5 5 5 0 0 1 9.6-.8 3.6 3.6 0 0 1 .5 8.3zm-4.5-8.7v4.6l-1.8-1.8-.9.9 3.4 3.4 3.4-3.4-.9-.9-1.8 1.8V9.5H12z"/>'),
	tencent: F('#0052D9', '<path d="M4.2 6.8h15.6l-1.2 2.8H13l-2.6 8.6H7.2l2.6-8.6H3l1.2-2.8z"/>'),
	qcloud: F('#006EFF', '<path d="M17.5 18H7a4.1 4.1 0 0 1-.6-8.1 5.3 5.3 0 0 1 10.1-1.3A3.9 3.9 0 0 1 17.5 18zm-6.8-4.5h4.2l.8-2H11.5l-.8 2z"/>'),
	tencentvideo: F('#FF6A00', '<path d="M6.8 4.4c-1.4-.8-3 .2-3 1.8v11.6c0 1.6 1.6 2.6 3 1.8l11.8-5.8c1.5-.8 1.5-2.8 0-3.6L6.8 4.4zm1.7 4.2 6.6 3.4-6.6 3.4V8.6z"/>'),
	iqiyi: F('#00BE06', '<path d="M12 3.2a8.8 8.8 0 1 0 0 17.6 8.8 8.8 0 0 0 0-17.6zM9.8 15.6V8.4l6.2 3.6-6.2 3.6z"/>'),
	youku: S('#00A0E9', '<path d="M18.6 7.5a8 8 0 1 0 1.2 6.5" stroke-width="2.4"/><polygon points="10.2,8.8 15.6,12 10.2,15.2" fill="currentColor" stroke="none"/>'),
	mangotv: F('#FF6F00', '<path d="M15.8 4.2C10.5 4.5 5 8.8 5 14.5c0 3 2.3 5.2 5.4 5.2 5.4 0 9-5.3 9-11.2 0-2.7-1.4-4.4-3.6-4.3zM10.4 15.2V9.8l4.8 2.7-4.8 2.7z"/>'),
	huya: F('#FF9600', '<path d="M5.2 5.5 8.8 8a7.4 7.4 0 0 1 6.4 0l3.6-2.5.7 6.2c.2 4-3.2 7.8-7.5 7.8s-7.7-3.8-7.5-7.8l.7-6.2zm4.2 6.8a1.2 1.2 0 1 0 0 2.4 1.2 1.2 0 0 0 0-2.4zm5.2 0a1.2 1.2 0 1 0 0 2.4 1.2 1.2 0 0 0 0-2.4z"/>'),
	douyu: F('#FF5D23', '<path d="M19.8 12c-2-3.4-5.5-5.6-9.3-5.6-2.4 0-4.4.8-5.7 2.2l-2-1.8v10.4l2-1.8c1.3 1.4 3.3 2.2 5.7 2.2 3.8 0 7.3-2.2 9.3-5.6zm-5.2-1.3a1.2 1.2 0 1 1 0 2.4 1.2 1.2 0 0 1 0-2.4z"/>'),
	taobao: S('#FF5000', '<path d="M6 8h12l1.2 11a1.5 1.5 0 0 1-1.5 1.6H6.3A1.5 1.5 0 0 1 4.8 19L6 8zM9 8V6.2a3 3 0 0 1 6 0V8M9 12.5c1 1.6 5 1.6 6 0"/>'),
	xianyu: F('#F5C700', '<path d="M19.5 12c-2.2-3.2-5.4-4.8-8.8-4.8-2.2 0-4 .8-5.2 2l-2.4-2v9.6l2.4-2c1.2 1.2 3 2 5.2 2 3.4 0 6.6-1.6 8.8-4.8zm-5.6-.8a1.1 1.1 0 1 1 0 2.2 1.1 1.1 0 0 1 0-2.2z"/>', '#1D1D1F'),
	jd: F('#E1251B', '<path d="M8.5 5.2h2.8v9.4c0 2.6-1.5 4.2-4.2 4.2-1.2 0-2.2-.3-2.9-.9l1-2.2c.5.4 1 .6 1.6.6 1 0 1.7-.6 1.7-1.8V5.2zm5.2 0h3.6c3.2 0 5.3 2.5 5.3 6.5s-2.1 6.5-5.3 6.5h-3.6v-13zm2.8 2.5v8h.8c1.6 0 2.5-1.4 2.5-4s-.9-4-2.5-4h-.8z"/>'),
	pdd: F('#E02E24', '<path d="M12 19.6 4.8 12.8a4.8 4.8 0 0 1 6.8-6.8l.4.4.4-.4a4.8 4.8 0 0 1 6.8 6.8L12 19.6zm0-9.6a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6z"/>'),
	alipay: S('#1677FF', '<path d="M6.5 7.2h11M12 4.5v5.7M7.5 10.5h9M15.2 10.5c-.8 4.2-3.4 7.3-7.5 8-2.2.4-3.3-.9-2.8-2.4.5-1.6 2.5-2.3 5.2-1.6 3 .8 6 2.2 9.4 3.7" stroke-width="2"/>'),
	meituan: F('#F5B800', '<path d="M6.4 4.2c1.4-.3 3 1.7 3.7 4.2a8 8 0 0 1 3.8 0c.7-2.5 2.3-4.5 3.7-4.2 1.3.3 1.1 3.2-.2 5.6 1.1 1.2 1.8 2.8 1.8 4.5 0 3.1-3.2 5.5-7.2 5.5s-7.2-2.4-7.2-5.5c0-1.7.7-3.3 1.8-4.5-1.3-2.4-1.5-5.3-.2-5.6zm3.2 10a1.1 1.1 0 1 0 0 2.2 1.1 1.1 0 0 0 0-2.2zm4.8 0a1.1 1.1 0 1 0 0 2.2 1.1 1.1 0 0 0 0-2.2z"/>', '#1D1D1F'),
	eleme: S('#0095FF', '<path d="M18.2 15.8a7.2 7.2 0 1 1 1.2-4.6c-.4 1.8-4.2 3-10.2 1.2" stroke-width="2.4"/>'),
	amap: F('#1677FF', '<path d="M12 3.2 4.2 19.8c-.3.6.3 1.2.9.9l6.9-3.1 6.9 3.1c.6.3 1.2-.3.9-.9L12 3.2zm0 4.6 3.7 8.4-3.7-1.6-3.7 1.6L12 7.8z"/>'),
	didi: S('#FF7733', '<path d="M5.5 7.5h13V12a6.5 6.5 0 0 1-13 0V7.5z" stroke-width="2.5"/>'),
	netease: S('#E60026', '<path d="M14.2 4.5a2.4 2.4 0 0 0-2.4 2.4v8.4a2.8 2.8 0 1 1-2.2-2.7M16.8 6.8a7.2 7.2 0 1 1-9.6 0" stroke-width="1.9"/>'),
	qqmusic: F('#16A34A', '<path d="M16.4 4.5 9.8 6.2v8.4a2.8 2.8 0 1 0 1.9 2.6V9.7l4.7-1.2v4.9a2.8 2.8 0 1 0 1.9 2.6V5.6c0-.8-.9-1.4-1.9-1.1z"/>'),
	feishu: F('#00BFA5', '<path d="M4.5 6.2 13.8 11l-9.3 3.2V6.2zm9.8 5.1 5.2-3.5-2.6 10.4-7.6-3.7 5-3.2zm-9.8 4.4 5.2-1.8 6 4.7-11.2 1.2v-4.1z"/>'),
	wecom: S('#2B7DE9', '<circle cx="12" cy="12" r="7.5" stroke-width="2"/><circle cx="12" cy="7.6" r="1.1" fill="currentColor" stroke="none"/><circle cx="16.2" cy="10.6" r="1.1" fill="currentColor" stroke="none"/><circle cx="14.6" cy="15.4" r="1.1" fill="currentColor" stroke="none"/><circle cx="9.4" cy="15.4" r="1.1" fill="currentColor" stroke="none"/><circle cx="7.8" cy="10.6" r="1.1" fill="currentColor" stroke="none"/>'),
	dingtalk: F('#0089FF', '<path d="M19.8 8.2c-3.8-.5-7.4-2.1-11.2-4.2-.6-.3-1.2.3-.9.9 1 2 2.5 3.8 4.2 5l-5.8-1.4c-.6-.1-1 .5-.7 1 1.4 2.1 3.7 3.7 6.3 4.3l-2.6 5.6c-.3.6.4 1.1.9.7l7.1-6.5-2.6-.7 5.5-3.5c.5-.3.4-1.1-.2-1.2z"/>'),
	wps: S('#E62E2D', '<polyline points="4,7 7.8,17 12,10.2 16.2,17 20,7" stroke-width="2.4"/>'),
	aliyun: S('#FF6A00', '<path d="M8.5 6.5h-3A1.5 1.5 0 0 0 4 8v8a1.5 1.5 0 0 0 1.5 1.5h3M15.5 6.5h3A1.5 1.5 0 0 1 20 8v8a1.5 1.5 0 0 1-1.5 1.5h-3M9 12h6" stroke-width="2.4"/>'),
	quark: S('#2563EB', '<circle cx="12" cy="12" r="7.2" stroke-width="2.3"/><circle cx="16.5" cy="16.5" r="2.2" fill="currentColor" stroke="none"/>'),
	uc: F('#FF6A00', '<path d="M17.5 6.2c-2.6-.6-4.8.8-5.8 3-.5-1.5-1.8-2.6-3.5-2.6-2.2 0-4 1.8-4 4.1 0 3.7 3.6 7.5 8 7.5 4.2 0 7.5-3.2 7.5-7.4 0-2-.8-4.2-2.2-4.6zm-6.8 6.3a1.4 1.4 0 1 1 0-2.8 1.4 1.4 0 0 1 0 2.8z"/>'),
	bytedance: F('#325AB4', '<rect x="4.2" y="8.5" width="2.8" height="10" rx="1.2"/><rect x="8.8" y="11" width="2.8" height="7.5" rx="1.2"/><rect x="13.4" y="7.5" width="2.8" height="11" rx="1.2"/><rect x="18" y="4.5" width="2.8" height="14" rx="1.2"/>'),
	fanqie: F('#FF4D3F', '<path d="M12 7.8c-4.1 0-7.2 2.9-7.2 6.5S7.9 20.5 12 20.5s7.2-2.6 7.2-6.2S16.1 7.8 12 7.8zM12 3.8c.5 1.8 1.7 3 3.4 3.2-1.2.9-2.3 1-3.4.5-1.1.5-2.2.4-3.4-.5 1.7-.2 2.9-1.4 3.4-3.2z"/>'),
	xiaomi: F('#FF6900', '<path d="M4.5 7h8.2c1.7 0 2.8 1.1 2.8 2.8V17H13v-6.8c0-.5-.3-.8-.8-.8H7V17H4.5V7zm4.3 4h2.4v6H8.8v-6zm8.2-4h2.5v10H17V7z"/>'),
	lg: S('#A50034', '<path d="M19.5 12a7.5 7.5 0 1 1-7.5-7.5M15.5 12h4" stroke-width="2"/><polyline points="12,8 12,15 14.5,15" stroke-width="1.9"/><circle cx="9" cy="9.8" r="1" fill="currentColor" stroke="none"/>'),
	xunlei: F('#1A8CFF', '<path d="M13.6 3.2 5.4 13.2h5.2l-1.8 7.6 9.8-10.6h-5.4l.4-7z"/>'),
	wemeet: S('#006EFF', '<rect x="3.5" y="6.2" width="12.5" height="11.6" rx="2.8" stroke-width="2"/><path d="M16 10.2l4.5-2.6v8.8L16 13.8" stroke-width="2"/>'),
	honorofkings: F('#D97706', '<path d="M4 17.5 5.5 7.5 10 11.2 12 5.2l2 6 4.5-3.7 1.5 10H4zm1.5 2h13v1.8h-13v-1.8z"/>'),
	gameforpeace: S('#4D7C0F', '<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2.5"/><path d="M12 3v4M12 17v4M3 12h4M17 12h4"/>'),
	game4399: S('#F97316', '<rect x="4" y="6" width="16" height="12" rx="3.5"/><path d="M8 12h3.5M9.75 10.25v3.5"/><circle cx="15" cy="11" r=".9" fill="currentColor" stroke="none"/><circle cx="16.8" cy="13" r=".9" fill="currentColor" stroke="none"/>'),
	ctrip: S('#2577E3', '<circle cx="12" cy="12" r="7.5"/><path d="M8.2 14.8c2.2-1.8 5.2-4.2 8.2-6.2"/><polyline points="12.5,8.2 16.6,8.4 15.6,12.4"/>'),
	sfexpress: S('#1F2937', '<path d="M12 3.5 19.5 7.5v9L12 20.5l-7.5-4v-9L12 3.5zM4.5 7.5 12 11.5l7.5-4M12 11.5v9"/>'),
	ximalaya: S('#F86442', '<path d="M5 14v-4M8.5 17V7M12 19V5M15.5 16.5v-9M19 14v-4" stroke-width="2.2"/>'),
	dewu: S('#111827', '<path d="M4.5 15.5h15v2.2a1.3 1.3 0 0 1-1.3 1.3H5.8a1.3 1.3 0 0 1-1.3-1.3v-2.2zM5.5 15.5l1.7-7 3 2.5 3.8-4.5 4.5 9"/>', '#00D4C5'),
	hupu: S('#C8102E', '<circle cx="12" cy="12" r="8"/><path d="M4 12h16M12 4a11 11 0 0 1 0 16M12 4a11 11 0 0 0 0 16"/>'),
	nga: S('#B45309', '<path d="M12 3.5 5 6.5V12c0 4.2 3 7.5 7 8.5 4-1 7-4.3 7-8.5V6.5l-7-3zM9 10h6M9 14h6"/>'),
	nodeseek: S('#16A34A', '<circle cx="12" cy="6" r="2.2"/><circle cx="6.5" cy="17" r="2.2"/><circle cx="17.5" cy="17" r="2.2"/><path d="M10.8 7.9l-3.1 7.2M13.2 7.9l3.1 7.2M8.7 17h6.6"/>'),
	rail12306: S('#0EA5E9', '<rect x="6" y="4" width="12" height="12.5" rx="2.5"/><path d="M6 11.5h12M8.5 16.5l-2 3.5M15.5 16.5l2 3.5"/><circle cx="9" cy="14.2" r=".8" fill="currentColor" stroke="none"/><circle cx="15" cy="14.2" r=".8" fill="currentColor" stroke="none"/>'),
	pan115: S('#2563EB', '<path d="M4.5 7.5a2 2 0 0 1 2-2h4l2 2h5a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2V7.5zM12 11v4.5"/><polyline points="9.8,13.5 12,15.7 14.2,13.5"/>'),
	pan123: S('#3B82F6', '<path d="M17.5 17.5H7.2a3.8 3.8 0 0 1-.6-7.5 5 5 0 0 1 9.6-1 3.6 3.6 0 0 1 1.3 8.5zM12 11.2v4.6"/><polyline points="10,13.2 12,11.2 14,13.2"/>'),
	homelab: S('#0284C7', '<path d="M4 11 12 4.5 20 11M6.5 15.2h11"/><rect x="6.5" y="11" width="11" height="8.5" rx="1.4"/><circle cx="9.2" cy="13.1" r=".6" fill="currentColor" stroke="none"/><circle cx="9.2" cy="17.4" r=".6" fill="currentColor" stroke="none"/>'),
	qishui: S('#00C4A7', '<path d="M9 17.5a2.5 2.5 0 1 1-2.5-2.5c1.4 0 2.5 1.1 2.5 2.5v-11l9-2v10"/><circle cx="15.5" cy="14.5" r="2.5"/>'),
	xiaoyuzhou: S('#0EA5E9', '<circle cx="12" cy="12" r="4.5"/><ellipse cx="12" cy="12" rx="9" ry="3.2" transform="rotate(-24 12 12)"/>'),
	samsclub: S('#0067A0', '<polygon points="12,3.5 20.5,12 12,20.5 3.5,12" stroke-width="2"/><polygon points="12,8 16,12 12,16 8,12" fill="currentColor" stroke="none"/>')
};

var CLASS_ICONS = {
	social: S('#2563EB', '<path d="M5 18.5 6.2 15A7 7 0 1 1 19 11.5a7 7 0 0 1-10.2 6.2L5 18.5z"/><circle cx="9.5" cy="11.5" r=".8" fill="currentColor" stroke="none"/><circle cx="12.5" cy="11.5" r=".8" fill="currentColor" stroke="none"/><circle cx="15.5" cy="11.5" r=".8" fill="currentColor" stroke="none"/>'),
	video: S('#EF4444', '<rect x="3.5" y="5.5" width="17" height="13" rx="2.6"/><polygon points="10.2,9.2 15.4,12 10.2,14.8" fill="currentColor" stroke="none"/>'),
	shopping: S('#F97316', '<path d="M6 8h12l1 11.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 19.5L6 8zM9 8V6a3 3 0 0 1 6 0v2"/>'),
	music: S('#EC4899', '<path d="M9 17.5v-11l10-2v11"/><circle cx="6.8" cy="17.5" r="2.2"/><circle cx="16.8" cy="15.5" r="2.2"/>'),
	work: S('#0EA5E9', '<rect x="3.5" y="7.5" width="17" height="12" rx="2"/><path d="M9 7.5v-2A1.5 1.5 0 0 1 10.5 4h3A1.5 1.5 0 0 1 15 5.5v2M3.5 12.5h17"/>'),
	ai: F('#8B5CF6', '<path d="M10.5 3.5 12 8.5l5 1.5-5 1.5-1.5 5L9 11.5 4 10l5-1.5 1.5-5zm7.5 10.5.9 2.6 2.6.9-2.6.9-.9 2.6-.9-2.6-2.6-.9 2.6-.9.9-2.6z"/>'),
	cloud: S('#06B6D4', '<path d="M17.5 17.5H7.2a3.8 3.8 0 0 1-.6-7.5 5 5 0 0 1 9.6-1 3.6 3.6 0 0 1 1.3 8.5z"/>'),
	game: S('#10B981', '<path d="M6.2 8.5h11.6a3.5 3.5 0 0 1 3.4 4.2l-.7 3.4a2.3 2.3 0 0 1-3.9 1.1L14.8 15.5H9.2l-1.8 1.7a2.3 2.3 0 0 1-3.9-1.1l-.7-3.4a3.5 3.5 0 0 1 3.4-4.2zM7.5 12h3M9 10.5v3"/><circle cx="15.4" cy="11.2" r=".8" fill="currentColor" stroke="none"/><circle cx="17" cy="12.8" r=".8" fill="currentColor" stroke="none"/>'),
	dev: S('#475569', '<polyline points="8,7.5 3.5,12 8,16.5"/><polyline points="16,7.5 20.5,12 16,16.5"/><path d="M13.8 5.5l-3.6 13"/>'),
	other: S('#64748B', '<circle cx="12" cy="12" r="8"/><ellipse cx="12" cy="12" rx="3.8" ry="8"/><path d="M4 12h16"/>')
};

var ALIAS_GROUPS = {
	apple: ['apple-update', 'apple系统更新', 'apple-cn', 'apple-pki', 'apple-connect', 'appleconnect', 'apple-intelligence', 'apple-dev', 'apple-tv', 'appletv', 'apple-tvplus', 'appletv+'],
	icloud: ['icloudprivaterelay', 'icloud-private-relay'],
	itunes: ['apple-music', 'applemusic'],
	microsoft: ['microsoft-dev', 'win-extra', 'windows', 'windows-update', 'office'],
	copilot: ['github-copilot', 'githubcopilot'],
	google: ['alphabet', 'google-cn', 'google-registry-tld', 'google-dev', 'gmail'],
	googleplay: ['google-play'],
	gemini: ['google-gemini', 'google-deepmind', 'deepmind'],
	npm: ['npmjs'], aws: ['amazon-aws'], homebrew: ['brew'], linuxdo: ['linux.do'],
	openai: ['chatgpt'], claude: ['anthropic'], xai: ['grok'], meta: ['meta-ai'], huggingface: ['hf'],
	doubao: ['豆包', 'bytedance-ai-!cn', 'bytedance-ai', 'cici'],
	kimi: ['moonshot'], qwen: ['qianwen', 'tongyi', '通义千问'], yuanbao: ['腾讯元宝'],
	x: ['twitter', 'x(twitter)', 'x (twitter)'], facebook: ['messenger'],
	disney: ['disney+', 'bamtech'], primevideo: ['prime-video'], steam: ['valve'], playstation: ['sony-psn'],
	mihoyo: ['mihoyo-cn', 'hoyoverse', 'yuanshen', '米哈游', '米哈游/原神/崩铁', '米哈游原神崩铁'],
	riot: ['leagueoflegends', 'valorant', '英雄联盟/无畏契约', '英雄联盟无畏契约'],
	wechat: ['weixin', '微信'], xiaohongshu: ['xhs', 'redbook', '小红书'], douyin: ['抖音', 'tiktok'],
	bilibili: ['bilibili-cdn', 'bilibili2', 'bilibili-game', '哔哩哔哩', 'b站'],
	kuaishou: ['快手'], weibo: ['微博'], zhihu: ['知乎'], douban: ['豆瓣'],
	baidu: ['tieba', '百度', '百度贴吧', '百度贴吧/百度', '百度贴吧百度'],
	baidupan: ['baidunetdisk', '百度网盘'], tencent: ['tencent-dev', '腾讯'], qcloud: ['tencent-cloud', '腾讯云'],
	tencentvideo: ['tencent-video', 'vqq', 'wetv', '腾讯视频'], iqiyi: ['gitv', '爱奇艺'], youku: ['优酷'],
	mangotv: ['mgtv', 'hunantv', '芒果tv'], huya: ['虎牙', '虎牙直播'], douyu: ['斗鱼', '斗鱼直播'],
	taobao: ['tmall', '1688', '淘宝', '天猫', '淘宝/天猫', '淘宝天猫'], xianyu: ['goofish', '闲鱼'],
	jd: ['jingdong', '京东'], pdd: ['pinduoduo', '拼多多'], alipay: ['支付宝'],
	meituan: ['dianping', '美团', '美团/点评', '美团点评'], eleme: ['饿了么'],
	amap: ['autonavi', 'gaode', '高德地图', '高德'], didi: ['滴滴', '滴滴出行'],
	netease: ['netease-music', '163music', '网易', '网易云音乐'],
	qqmusic: ['qq音乐', 'kugou', 'kuwo', 'tencent-tme'], feishu: ['lark', 'lark-global', '飞书'],
	wecom: ['wxwork', '企业微信'], dingtalk: ['钉钉'], wemeet: ['tencent-meeting', '腾讯会议'],
	wps: ['kdocs', 'kingsoft', 'wps/金山文档', 'wps金山文档', '金山文档'],
	aliyun: ['alibaba', 'aliyundrive', 'aliyun-drive', 'alipan', '阿里云', '阿里云盘'],
	quark: ['夸克'], uc: ['ucweb'], bytedance: ['volcengine', '字节跳动', '火山引擎'],
	fanqie: ['fqnovel', '番茄小说'], xiaomi: ['mi', 'miui', '小米'], lg: ['lge'], xunlei: ['迅雷'],
	honorofkings: ['smoba', '王者荣耀'], gameforpeace: ['和平精英'], game4399: ['4399', '4399游戏'],
	ctrip: ['qunar', '携程', '携程/去哪儿', '携程去哪儿'], sfexpress: ['sf-express', '顺丰', '顺丰速运'],
	ximalaya: ['喜马拉雅'], dewu: ['poizon', '得物'], hupu: ['虎扑'],
	rail12306: ['12306'], pan115: ['115', '115网盘'], pan123: ['123pan', '123云盘'],
	homelab: ['homelab / nas', 'homelabnas', 'qnap', 'homeassistant'],
	qishui: ['汽水音乐'], xiaoyuzhou: ['小宇宙'], samsclub: ['freshhippo', '山姆/盒马', '山姆盒马']
};

var APP_ALIASES = {};
Object.keys(ALIAS_GROUPS).forEach(function(target) {
	ALIAS_GROUPS[target].forEach(function(alias) { APP_ALIASES[alias] = target; });
});

var VARIANT_SUFFIX_RE = /-(update|cn|!cn|dev|pki|ai|cdn|game|global|extra|ads|tracker|oversea|intl|registry-tld|intelligence|privaterelay|2)$/;

function hitBrand(k) { return APP_ICONS[k] ? k : (APP_ALIASES[k] || null); }

function lookupBrandKey(raw) {
	var lower = String(raw || '').trim().toLowerCase();
	if (!lower) return null;
	var norm = lower.replace(/[\s_]+/g, '-');
	var compact = lower.replace(/[\s_\-\.\/()（）!！+]/g, '');
	var hit = hitBrand(lower) || hitBrand(norm) || hitBrand(compact);
	if (hit) return hit;
	var trimmed = norm;
	for (var i = 0; i < 3; i++) {
		var next = trimmed.replace(VARIANT_SUFFIX_RE, '');
		if (next === trimmed) break;
		trimmed = next;
		hit = hitBrand(trimmed);
		if (hit) return hit;
	}
	var parts = norm.split(/[-/]+/);
	if (parts.length > 1) {
		hit = hitBrand(parts[0] + '-' + parts[1]) || (parts[0].length >= 2 ? hitBrand(parts[0]) : null);
		if (hit) return hit;
	}
	return null;
}

function resolveAppKey(name, cls) {
	var brandKey = lookupBrandKey(name);
	var isBrand = !!(brandKey && APP_ICONS[brandKey]);
	var key = isBrand ? brandKey : (CLASS_ICONS[String(cls || '').trim().toLowerCase()] ? String(cls || '').trim().toLowerCase() : 'other');
	var entry = isBrand ? APP_ICONS[key] : CLASS_ICONS[key];
	return { key: key, bg: entry.bg, fg: entry.fg, svg: wrapSvg(entry, 16, false), isBrand: isBrand, _entry: entry };
}

function deviceTitle(dev, key) {
	return (dev && typeof dev === 'object' && (dev.name || dev.host)) || DEVICE_ICONS[key].label;
}

var CUSTOM_ICON_STORAGE_KEY = 'zora_custom_icons_v1';
var CUSTOM_KEY_RE = /^ext-[a-z0-9][a-z0-9_-]*$/;
var HEX_COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;
var VB_RE = /^\d+(?:\.\d+)?\s+\d+(?:\.\d+)?\s+\d+(?:\.\d+)?\s+\d+(?:\.\d+)?$/;
var CUSTOM_ICONS = {};

var SVG_ALLOWED_TAGS = { path: 1, circle: 1, rect: 1, line: 1, polyline: 1, polygon: 1, ellipse: 1, g: 1 };
var SVG_ALLOWED_ATTRS = {
	d: 1, cx: 1, cy: 1, r: 1, rx: 1, ry: 1, x: 1, y: 1, x1: 1, y1: 1, x2: 1, y2: 1,
	width: 1, height: 1, points: 1, transform: 1, 'fill-rule': 1, 'clip-rule': 1
};

var ICON_ZH_QUERY_MAP = [
	// 3-char phrases first so longer keywords match before shorter substrings
	['洗衣机', 'washing-machine'], ['无人机', 'drone'], ['服务器', 'server'], ['传感器', 'thermometer'],
	['笔记本', 'laptop'], ['威联通', 'qnap'], ['特斯拉', 'tesla'], ['显示器', 'monitor'],
	['台式机', 'desktop'], ['极空间', 'nas'], ['黑群晖', 'synology'], ['铁威马', 'nas'],
	['树莓派', 'raspberrypi'], ['香橙派', 'cpu'], ['软路由', 'router'], ['交换机', 'network'],
	['低音炮', 'speaker'], ['游戏机', 'gamepad'], ['任天堂', 'nintendo'], ['净化器', 'air-purifier'],
	['加湿器', 'droplets'], ['除湿机', 'droplets'], ['微波炉', 'microwave'], ['电饭煲', 'utensils'],
	['烘干机', 'washing-machine'], ['洗碗机', 'utensils'], ['热水器', 'flame'], ['扫地机', 'robot-vacuum'],
	['体脂秤', 'scale'], ['机顶盒', 'tv'], ['电视盒', 'tv'], ['投影仪', 'projector'],
	['电动车', 'car-electric'], ['比亚迪', 'car'], ['智能锁', 'lock'], ['指纹锁', 'fingerprint'],
	['温湿度', 'thermometer'], ['太阳能', 'sun'], ['虚拟机', 'layers'],
	// 2-char keywords
	['小米', 'xiaomi'], ['华为', 'huawei'], ['群晖', 'synology'], ['华硕', 'asus'],
	['苹果', 'apple'], ['索尼', 'sony'], ['微软', 'microsoft'], ['三星', 'samsung'],
	['联想', 'lenovo'], ['戴尔', 'dell'], ['惠普', 'hp'], ['海康', 'cctv'],
	['大华', 'cctv'], ['萤石', 'cctv'], ['小爱', 'speaker'], ['米家', 'xiaomi'],
	['飞牛', 'nas'], ['绿联', 'nas'], ['光猫', 'router'], ['网关', 'router'],
	['无线', 'wifi'], ['台式', 'desktop'], ['主机', 'server'], ['容器', 'container'],
	['汽车', 'car'], ['电车', 'car-electric'], ['蔚来', 'car'], ['理想', 'car'],
	['极氪', 'car'], ['问界', 'car'], ['扫地', 'vacuum'], ['空调', 'air-conditioner'],
	['冰箱', 'fridge'], ['电视', 'tv'], ['音箱', 'speaker'], ['音响', 'speaker'],
	['功放', 'speaker'], ['监控', 'camera'], ['摄像', 'camera'], ['相机', 'camera'],
	['打印', 'printer'], ['游戏', 'gamepad'], ['手柄', 'gamepad'], ['路由', 'router'],
	['手机', 'smartphone'], ['电脑', 'laptop'], ['平板', 'tablet'], ['手表', 'watch'],
	['耳机', 'headphones'], ['投影', 'projector'], ['门锁', 'lock'], ['插座', 'plug'],
	['风扇', 'fan'], ['宠物', 'cat'], ['鱼缸', 'fish'], ['咖啡', 'coffee'],
	['硬盘', 'hard-drive'], ['存储', 'hard-drive'], ['开关', 'toggle'], ['除湿', 'droplets'],
	['窗帘', 'blinds'], ['门铃', 'bell'], ['猫眼', 'eye'], ['血压', 'heart'],
	['蓝牙', 'bluetooth'], ['键盘', 'keyboard'], ['鼠标', 'mouse'], ['烟雾', 'flame'],
	['水浸', 'droplets'], ['电池', 'battery'], ['电源', 'zap'], ['储能', 'battery-charging'],
	['音乐', 'music'], ['影音', 'film'], ['电影', 'film'],
	// 1-char fallbacks
	['车', 'car'], ['灯', 'lamp'], ['猫', 'cat'], ['狗', 'dog'], ['书', 'book']
];

function persistCustomIcons() {
	try {
		if (typeof localStorage !== 'undefined')
			localStorage.setItem(CUSTOM_ICON_STORAGE_KEY, JSON.stringify(CUSTOM_ICONS));
	} catch (_) {}
}

function registerCustomIcon(key, entry, skipPersist) {
	var k = String(key || '').trim();
	if (!k || k.length > 64 || !CUSTOM_KEY_RE.test(k) || !entry || typeof entry !== 'object') return null;
	var body = String(entry.body || '').trim();
	if (!body || body.length > 3800 || /<script|javascript:|on[a-z]+\s*=/i.test(body)) return null;
	var rawBg = String(entry.bg || '').trim();
	var rawVb = String(entry.vb || '').trim();
	var stored = {
		label: String(entry.label || k.replace(/^ext-[a-z0-9]+-/, '') || k).trim().slice(0, 48) || k,
		bg: HEX_COLOR_RE.test(rawBg) ? rawBg : '#1D1D1F',
		fg: '#FFFFFF',
		stroke: entry.stroke === true || entry.stroke === 1 || entry.stroke === '1' || entry.stroke === 'true',
		body: body,
		vb: VB_RE.test(rawVb) ? rawVb : '0 0 24 24',
		custom: true
	};
	DEVICE_ICONS[k] = stored;
	CUSTOM_ICONS[k] = stored;
	if (!skipPersist) persistCustomIcons();
	return stored;
}

function hydrateCustomIcons(map) {
	if (!map || typeof map !== 'object') return 0;
	var count = 0;
	Object.keys(map).forEach(function(k) {
		if (registerCustomIcon(k, map[k], true)) count++;
	});
	if (count > 0) persistCustomIcons();
	return count;
}

function listCustomIcons() {
	return Object.keys(CUSTOM_ICONS).map(function(k) {
		var e = CUSTOM_ICONS[k];
		return { key: k, label: e.label, bg: e.bg, stroke: e.stroke, body: e.body, vb: e.vb };
	});
}

function sanitizeIconifyBody(rawBody, width, height, prefix) {
	var raw = String(rawBody || '').trim();
	if (!raw) return null;
	var w = Number(width) || 24, h = Number(height) || 24;
	if (!isFinite(w) || w <= 0 || w > 4096) w = 24;
	if (!isFinite(h) || h <= 0 || h > 4096) h = 24;
	var vb = '0 0 ' + w + ' ' + h;
	var stroke = (prefix === 'lucide' || prefix === 'tabler') ||
		(/stroke\s*=\s*["']currentColor["']/i.test(raw) && /fill\s*=\s*["']none["']/i.test(raw));
	var body = '';
	if (typeof DOMParser !== 'undefined') {
		try {
			var doc = new DOMParser().parseFromString('<svg xmlns="http://www.w3.org/2000/svg">' + raw + '</svg>', 'image/svg+xml');
			if (!doc || !doc.documentElement || doc.querySelector('parsererror')) return null;
			var walk = function(node) {
				var out = '', kids = node.childNodes || [];
				for (var i = 0; i < kids.length; i++) {
					var ch = kids[i];
					if (ch.nodeType !== 1) continue;
					var tag = String(ch.localName || ch.tagName || '').toLowerCase();
					if (!SVG_ALLOWED_TAGS[tag]) continue;
					var attrs = '';
					if (ch.attributes) {
						for (var j = 0; j < ch.attributes.length; j++) {
							var a = ch.attributes[j], an = String(a.name || '').toLowerCase();
							if (!SVG_ALLOWED_ATTRS[an]) continue;
							var av = String(a.value || '').trim();
							if (!av || /javascript:|url\s*\(/i.test(av)) continue;
							attrs += ' ' + an + '="' + dom.esc(av) + '"';
						}
					}
					if (tag === 'g') {
						var inner = walk(ch);
						if (!inner) continue;
						out += attrs ? ('<g' + attrs + '>' + inner + '</g>') : inner;
					} else {
						out += '<' + tag + attrs + '/>';
					}
				}
				return out;
			};
			body = walk(doc.documentElement);
		} catch (_) { return null; }
	} else {
		var tagRe = /<\s*(\/?)\s*([a-zA-Z0-9]+)([^>]*?)(\/?)\s*>/g, m, parts = [];
		while ((m = tagRe.exec(raw)) !== null) {
			var isClose = m[1] === '/', tag = m[2].toLowerCase(), attrStr = m[3] || '';
			if (!SVG_ALLOWED_TAGS[tag]) continue;
			if (isClose) { if (tag === 'g') parts.push('</g>'); continue; }
			var safeAttrs = '', attrRe = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g, am;
			while ((am = attrRe.exec(attrStr)) !== null) {
				var an = am[1].toLowerCase(), av = (am[2] != null ? am[2] : am[3] || '').trim();
				if (!SVG_ALLOWED_ATTRS[an] || !av || /javascript:|url\s*\(/i.test(av)) continue;
				safeAttrs += ' ' + an + '="' + dom.esc(av) + '"';
			}
			parts.push(tag === 'g' ? ('<g' + safeAttrs + '>') : ('<' + tag + safeAttrs + '/>'));
		}
		body = parts.join('');
	}
	if (!body || body.length > 3800) return null;
	return { vb: vb, stroke: stroke, body: body };
}

function hasNonAscii(s) {
	return /[^\x00-\x7f]/.test(String(s || ''));
}

function translateIconQuery(raw) {
	var q = String(raw || '').trim();
	if (!q) return '';
	for (var i = 0; i < ICON_ZH_QUERY_MAP.length; i++) {
		if (q.indexOf(ICON_ZH_QUERY_MAP[i][0]) !== -1) return ICON_ZH_QUERY_MAP[i][1];
	}
	return q;
}

// Returns '' for unmatched CJK-only queries so Iconify isn't queried with raw Chinese
function translateIconQueryStrict(raw) {
	var q = translateIconQuery(raw);
	if (!q) return '';
	if (/[\u4e00-\u9fff]/.test(q)) {
		var ascii = q.replace(/[^\x20-\x7e]+/g, ' ').replace(/\s+/g, ' ').trim();
		return /[a-z0-9]/i.test(ascii) ? ascii : '';
	}
	return q;
}

// Synchronous hydration from localStorage before RPC resolves (zero flicker)
(function() {
	try {
		if (typeof localStorage === 'undefined') return;
		var raw = localStorage.getItem(CUSTOM_ICON_STORAGE_KEY);
		if (!raw) return;
		var parsed = JSON.parse(raw);
		if (parsed && typeof parsed === 'object') {
			Object.keys(parsed).forEach(function(k) { registerCustomIcon(k, parsed[k], true); });
		}
	} catch (_) {}
})();

var UI_ICON_SVGS = {
	dn: '<svg class="zora-ico-arrow is-dn" width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 2.25v7.5"/><path d="M3 6.75 6 9.75l3-3"/></svg>',
	up: '<svg class="zora-ico-arrow is-up" width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9.75v-7.5"/><path d="M3 5.25 6 2.25l3 3"/></svg>',
	'chev-dn': '<svg class="zora-ico-chev is-dn" width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4.5 6 7.5 9 4.5"/></svg>',
	'chev-right': '<svg class="zora-ico-chev is-right" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 3 7.5 6 4.5 9"/></svg>'
};

return baseclass.extend({
	ARROW_DN: UI_ICON_SVGS.dn,
	ARROW_UP: UI_ICON_SVGS.up,
	CHEV_DN: UI_ICON_SVGS['chev-dn'],
	CHEV_RIGHT: UI_ICON_SVGS['chev-right'],
	uiIconHTML: function(name) { return UI_ICON_SVGS[name] || ''; },
	arrowDownHTML: function() { return UI_ICON_SVGS.dn; },
	arrowUpHTML: function() { return UI_ICON_SVGS.up; },
	chevDownHTML: function() { return UI_ICON_SVGS['chev-dn']; },
	chevRightHTML: function() { return UI_ICON_SVGS['chev-right']; },
	resolveDeviceKey: resolveDeviceKey,
	hydrateCustomIcons: hydrateCustomIcons,
	registerCustomIcon: registerCustomIcon,
	listCustomIcons: listCustomIcons,
	sanitizeIconifyBody: sanitizeIconifyBody,
	hasNonAscii: hasNonAscii,
	translateIconQuery: translateIconQuery,
	translateIconQueryStrict: translateIconQueryStrict,
	getDeviceIcon: function(key) {
		var k = DEVICE_ICONS[key] ? key : 'generic', e = DEVICE_ICONS[k];
		return { key: k, label: e.label, bg: e.bg, fg: e.fg, svg: wrapSvg(e, 16, false) };
	},
	deviceBadgeHTML: function(dev, size, extraClass) {
		if (dev && typeof dev === 'object' && typeof dev.body === 'string' && dev.body) {
			var bg = HEX_COLOR_RE.test(String(dev.bg || '').trim()) ? String(dev.bg).trim() : '#1D1D1F';
			var vb = VB_RE.test(String(dev.vb || '').trim()) ? String(dev.vb).trim() : '0 0 24 24';
			return buildBadgeHTML({ label: dev.label || '', bg: bg, fg: dev.fg || '#FFFFFF', stroke: !!dev.stroke, body: dev.body, vb: vb }, dev.label || dev.name || '', size || 28, extraClass);
		}
		var k = resolveDeviceKey(dev);
		return buildBadgeHTML(DEVICE_ICONS[k] || DEVICE_ICONS.generic, deviceTitle(dev, k), size || 28, extraClass);
	},
	deviceBadgeEl: function(dev, size, extraClass) {
		var k = resolveDeviceKey(dev);
		return buildBadgeEl(DEVICE_ICONS[k] || DEVICE_ICONS.generic, deviceTitle(dev, k), size || 28, extraClass);
	},
	deviceGlyphHTML: function(dev, size) {
		var k = resolveDeviceKey(dev);
		return wrapSvg(DEVICE_ICONS[k] || DEVICE_ICONS.generic, size || 15, true);
	},
	listDeviceIcons: function() {
		return DEVICE_GROUPS.map(function(g) {
			return {
				group: g.group, labelKey: g.labelKey, label: g.label, labelZh: g.labelZh,
				items: g.keys.map(function(k) {
					var e = DEVICE_ICONS[k];
					return { key: k, label: e.label, bg: e.bg, fg: e.fg, svg: wrapSvg(e, 16, false) };
				})
			};
		});
	},
	resolveAppKey: function(name, cls) {
		var r = resolveAppKey(name, cls);
		return { key: r.key, bg: r.bg, fg: r.fg, svg: r.svg, isBrand: r.isBrand };
	},
	appBadgeHTML: function(name, cls, size, extraClass) {
		var r = resolveAppKey(name, cls);
		return buildBadgeHTML(r._entry, String(name || r.key), size || 26, extraClass);
	},
	appBadgeEl: function(name, cls, size, extraClass) {
		var r = resolveAppKey(name, cls);
		return buildBadgeEl(r._entry, String(name || r.key), size || 26, extraClass);
	},
	appGlyphHTML: function(name, cls, size) {
		return wrapSvg(resolveAppKey(name, cls)._entry, size || 15, true);
	}
});
