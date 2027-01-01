'use strict';

const SVG_NS = 'http://www.w3.org/2000/svg';
export const D = document;
export const R = D.documentElement;
export const IS_ZH = /^zh/i.test(R.lang || window.L?.env?.lang || '');

export const tr = (zh, en) => (IS_ZH ? zh : en);
export const byId = (id) => D.getElementById(id);
export const h = (tag, cls, ch) => E(tag, cls ? { 'class': cls } : {}, ch);
export const on = (el, ev, fn, opt) => el.addEventListener(ev, fn, opt);
export const setA = (el, k, v) => el.setAttribute(k, v);

export function svgEl(tag, attrs, children) {
	const el = D.createElementNS(SVG_NS, tag);
	if (attrs) for (const k in attrs) setA(el, k, String(attrs[k]));
	if (children) children.forEach((c) => c && el.appendChild(c));
	return el;
}

export function makeSvgIcon(d, size, sw, extra) {
	const s = size || 16;
	return svgEl('svg', Object.assign({
		viewBox: '0 0 24 24',
		width: s,
		height: s,
		fill: 'none',
		stroke: 'currentColor',
		'stroke-width': sw || 1.65,
		'stroke-linecap': 'round',
		'stroke-linejoin': 'round',
		'aria-hidden': 'true'
	}, extra), [svgEl('path', { d: d || '' })]);
}

export function getStore(store, key) {
	try { return window[store].getItem(key); } catch { return null; }
}

export function setStore(store, key, val) {
	try { window[store].setItem(key, val); } catch {}
}

export const CHEV_D = 'M9 6l6 6-6 6';
export const SEARCH_D = 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-4-4';
export const SORT_D = 'M7 16V4M7 4L3 8M7 4l4 4M17 8v12M17 20l4-4M17 20l-4-4';
export const SLIDERS_D = 'M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M2 14h4M10 8h4M18 16h4';
export const DOWNLOAD_D = 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3';
export const CLOSE_D = 'M18 6L6 18M6 6l12 12';
export function createSegmentedTabs(options, change) {
	const buttons = new Map();
	const element = E('div', { 'class': 'lx-switcher-tabs', role: 'tablist' }, options.map(([key, label]) => {
		const button = E('button', { type: 'button', 'class': 'lx-stab', role: 'tab' }, [label]);
		buttons.set(key, button);
		on(button, 'click', () => change(key));
		return button;
	}));
	return { element, sync(mode) {
		for (const [key, button] of buttons) {
			button.classList.toggle('is-active', key === mode);
			setA(button, 'aria-selected', String(key === mode));
		}
	} };
}
