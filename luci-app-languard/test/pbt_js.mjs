#!/usr/bin/env node
'use strict';

// Zora Frontend JS & CSS Property-Based & Invariant Test Suite (Suite 6: P6.1–P6.6)
// Zero external dependencies — Node.js built-ins only.
// Run: node test/pbt_js.mjs
// Env: PBT_SEED=20261226 PBT_RUNS=100

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const RESOURCES_DIR = path.join(REPO_ROOT, 'luci-theme-zora/htdocs/luci-static/resources');
const CASCADE_CSS_PATH = path.join(REPO_ROOT, 'luci-theme-zora/htdocs/luci-static/zora/cascade.css');

const PBT_SEED = parseInt(process.env.PBT_SEED || '20261226', 10) || 20261226;
const PBT_RUNS = Math.max(1, parseInt(process.env.PBT_RUNS || '100', 10) || 100);

// ============================================================================
// 1. Deterministic Seeded PRNG (Mulberry32) & Minimal Shrinking PBT Engine
// ============================================================================

function makeRng(seed) {
	let state = (seed >>> 0) || 0x9e3779b9;
	function next() {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = Math.imul(state ^ (state >>> 15), 1 | state);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	}
	return {
		next,
		int(lo, hi) {
			return lo + Math.floor(next() * (hi - lo + 1));
		},
		float(lo, hi) {
			return lo + next() * (hi - lo);
		},
		bool(p = 0.5) {
			return next() < p;
		},
		pick(arr) {
			return arr[Math.floor(next() * arr.length)];
		},
		string(alphabet, minLen, maxLen) {
			const len = this.int(minLen, maxLen);
			let out = '';
			for (let i = 0; i < len; i++) {
				out += alphabet[Math.floor(next() * alphabet.length)];
			}
			return out;
		}
	};
}

function shrinkCandidates(val) {
	const out = [];
	if (typeof val === 'string') {
		if (val.length === 0) return out;
		out.push('');
		if (val.length > 1) {
			const half = Math.floor(val.length / 2);
			out.push(val.slice(0, half));
			out.push(val.slice(half));
			for (let i = 0; i < Math.min(val.length, 16); i++) {
				out.push(val.slice(0, i) + val.slice(i + 1));
			}
		}
		return out;
	}
	if (typeof val === 'number') {
		if (!Number.isFinite(val) || val === 0) return out;
		out.push(0);
		if (val < 0) out.push(-val);
		const half = val / 2;
		if (Math.abs(half) < Math.abs(val)) out.push(half);
		const trunc = Math.trunc(val);
		if (trunc !== val) out.push(trunc);
		return out;
	}
	if (Array.isArray(val)) {
		if (val.length === 0) return out;
		out.push([]);
		if (val.length > 1) {
			const half = Math.floor(val.length / 2);
			out.push(val.slice(0, half));
			out.push(val.slice(half));
			for (let i = 0; i < Math.min(val.length, 12); i++) {
				out.push(val.slice(0, i).concat(val.slice(i + 1)));
			}
		}
		for (let i = 0; i < Math.min(val.length, 8); i++) {
			for (const s of shrinkCandidates(val[i]).slice(0, 4)) {
				const copy = val.slice();
				copy[i] = s;
				out.push(copy);
			}
		}
		return out;
	}
	if (val && typeof val === 'object') {
		const keys = Object.keys(val);
		for (const k of keys.slice(0, 8)) {
			for (const s of shrinkCandidates(val[k]).slice(0, 4)) {
				out.push({ ...val, [k]: s });
			}
		}
	}
	return out;
}

function shrinkFailure(initial, predicate, maxSteps = 120) {
	let best = initial;
	let steps = 0;
	let improved = true;
	while (improved && steps < maxSteps) {
		improved = false;
		const cands = shrinkCandidates(best);
		for (const cand of cands) {
			steps++;
			if (steps > maxSteps) break;
			try {
				predicate(cand);
			} catch (_) {
				best = cand;
				improved = true;
				break;
			}
		}
	}
	return best;
}

function fmtSample(v) {
	try {
		const s = JSON.stringify(v);
		if (s !== undefined) return s.length > 180 ? s.slice(0, 177) + '...' : s;
	} catch (_) {}
	return String(v);
}

let totalPass = 0;
let totalFail = 0;
const failures = [];

function check(name, fn) {
	try {
		fn();
		totalPass++;
		console.log(`PASS ${name}`);
	} catch (err) {
		totalFail++;
		const msg = err && err.message ? err.message : String(err);
		failures.push({ name, msg });
		console.log(`FAIL ${name}: ${msg}`);
	}
}

function forall(name, gen, prop, opts = {}) {
	const runs = opts.runs || PBT_RUNS;
	const edgeCases = Array.isArray(opts.edgeCases) ? opts.edgeCases : [];
	const seedOffset = opts.seedOffset || 0;

	try {
		for (let e = 0; e < edgeCases.length; e++) {
			const sample = edgeCases[e];
			try {
				prop(sample);
			} catch (err) {
				const shrunk = shrinkFailure(sample, prop);
				let shrunkMsg = err && err.message ? err.message : String(err);
				try { prop(shrunk); } catch (e2) { shrunkMsg = e2 && e2.message ? e2.message : shrunkMsg; }
				throw new Error(`edge[${e}] failed | minimal=${fmtSample(shrunk)} | ${shrunkMsg}`);
			}
		}

		for (let i = 0; i < runs; i++) {
			const rng = makeRng((PBT_SEED + seedOffset * 7919 + i * 2654435761) >>> 0);
			const sample = gen(rng, i);
			try {
				prop(sample);
			} catch (err) {
				const shrunk = shrinkFailure(sample, prop);
				let shrunkMsg = err && err.message ? err.message : String(err);
				try { prop(shrunk); } catch (e2) { shrunkMsg = e2 && e2.message ? e2.message : shrunkMsg; }
				throw new Error(
					`iter=${i} seed=${PBT_SEED} | minimal=${fmtSample(shrunk)} | ${shrunkMsg}`
				);
			}
		}
		totalPass++;
		console.log(`PASS ${name} (${edgeCases.length} edge + ${runs} random runs)`);
	} catch (err) {
		totalFail++;
		const msg = err && err.message ? err.message : String(err);
		failures.push({ name, msg });
		console.log(`FAIL ${name}: ${msg}`);
	}
}

// ============================================================================
// 2. Minimal LuCI `baseclass.extend(...)` + `'require ...'` VM Sandbox Loader
// ============================================================================

function makeFakeElement(tag = 'div') {
	const attrs = new Map();
	const styles = new Map();
	const classes = new Set();
	return {
		tagName: String(tag).toUpperCase(),
		nodeType: 1,
		childNodes: [],
		firstChild: null,
		textContent: '',
		innerHTML: '',
		className: '',
		hidden: false,
		lang: 'zh-CN',
		isConnected: false,
		style: {
			setProperty(k, v) { styles.set(k, String(v)); },
			removeProperty(k) { styles.delete(k); },
			getPropertyValue(k) { return styles.get(k) || ''; }
		},
		classList: {
			add(...cs) { cs.forEach((c) => classes.add(c)); },
			remove(...cs) { cs.forEach((c) => classes.delete(c)); },
			toggle(c, force) {
				const on = force !== undefined ? !!force : !classes.has(c);
				if (on) classes.add(c); else classes.delete(c);
				return on;
			},
			contains(c) { return classes.has(c); }
		},
		getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
		setAttribute(k, v) { attrs.set(k, String(v)); },
		removeAttribute(k) { attrs.delete(k); },
		appendChild(child) { this.childNodes.push(child); return child; },
		addEventListener() {},
		removeEventListener() {},
		querySelector() { return null; },
		querySelectorAll() { return []; },
		closest() { return null; },
		contains() { return false; }
	};
}

function createLuciSandbox() {
	const storageMap = new Map();
	const docEl = makeFakeElement('html');
	const bodyEl = makeFakeElement('body');
	const headEl = makeFakeElement('head');

	const localStorage = {
		getItem(k) { return storageMap.has(String(k)) ? storageMap.get(String(k)) : null; },
		setItem(k, v) { storageMap.set(String(k), String(v)); },
		removeItem(k) { storageMap.delete(String(k)); },
		clear() { storageMap.clear(); }
	};

	const document = {
		documentElement: docEl,
		body: bodyEl,
		head: headEl,
		hidden: false,
		getElementById() { return null; },
		createElement(tag) { return makeFakeElement(tag); },
		querySelector() { return null; },
		querySelectorAll() { return []; },
		addEventListener() {},
		removeEventListener() {}
	};

	const ctxObj = {
		console,
		document,
		localStorage,
		navigator: { language: 'zh-CN', userLanguage: 'zh-CN' },
		location: { hostname: '192.168.1.5', pathname: '/cgi-bin/luci/admin/zora', search: '', hash: '' },
		CustomEvent: class CustomEvent {
			constructor(type, init = {}) {
				this.type = type;
				this.detail = init.detail;
			}
		},
		E(tag, attrs, children) {
			const el = makeFakeElement(tag);
			if (attrs && typeof attrs === 'object') {
				for (const [k, v] of Object.entries(attrs)) {
					if (typeof v !== 'function') el.setAttribute(k, v);
				}
			}
			if (typeof children === 'string') el.textContent = children;
			return el;
		},
		L: {
			env: { lang: 'zh_cn' },
			resource(p) { return '/luci-static/resources/' + p; },
			url(p) { return '/cgi-bin/luci/' + p; }
		},
		matchMedia() { return { matches: false, addEventListener() {}, removeEventListener() {} }; },
		addEventListener() {},
		removeEventListener() {},
		dispatchEvent() { return true; },
		requestAnimationFrame() { return 1; },
		cancelAnimationFrame() {},
		setTimeout(fn) { return 0; },
		clearTimeout() {},
		setInterval() { return 0; },
		clearInterval() {},
		performance: { now: () => 0 }
	};
	ctxObj.window = ctxObj;
	ctxObj.self = ctxObj;
	ctxObj.globalThis = ctxObj;

	const vmCtx = vm.createContext(ctxObj);

	function extendClass(proto) {
		const obj = Object.create(this);
		if (proto && typeof proto === 'object') {
			Object.defineProperties(obj, Object.getOwnPropertyDescriptors(proto));
		}
		return obj;
	}

	const builtins = {
		baseclass: {
			extend: extendClass,
			instantiate() { return Object.create(this); }
		},
		view: {
			extend: extendClass,
			instantiate() { return Object.create(this); }
		},
		rpc: {
			declare(spec) {
				const fn = function() { return Promise.resolve({}); };
				fn._spec = spec;
				return fn;
			}
		},
		uci: {
			load: () => Promise.resolve(),
			get: () => '',
			set: () => {},
			save: () => Promise.resolve(),
			apply: () => Promise.resolve()
		},
		ui: {
			addNotification: () => {},
			showModal: () => {},
			hideModal: () => {}
		},
		poll: {
			add: () => {},
			remove: () => {},
			active: () => false
		}
	};

	const cache = new Map();

	function resolveModuleFile(modName) {
		const rel = modName.replace(/\./g, '/') + '.js';
		return path.join(RESOURCES_DIR, rel);
	}

	function parseDirectives(source) {
		const deps = [];
		const re = /^['"]require\s+([a-zA-Z0-9_.-]+)(?:\s+as\s+([a-zA-Z0-9_$]+))?['"];?\s*$/gm;
		let m;
		while ((m = re.exec(source)) !== null) {
			const mod = m[1];
			const alias = m[2] || mod.split('.').pop().replace(/-/g, '_');
			deps.push({ mod, alias });
		}
		return deps;
	}

	function load(modName, exposeLocals = []) {
		const cacheKey = exposeLocals.length ? `${modName}::${exposeLocals.join(',')}` : modName;
		if (cache.has(cacheKey)) return cache.get(cacheKey);
		if (builtins[modName]) return builtins[modName];

		const filePath = resolveModuleFile(modName);
		let source = fs.readFileSync(filePath, 'utf8');
		const deps = parseDirectives(source);
		const resolvedArgs = deps.map((d) => load(d.mod));
		const paramNames = deps.map((d) => d.alias);

		let captured = {};
		if (exposeLocals.length > 0) {
			const returnRe = /\n(return\s+(?:baseclass|view)\.extend\()/;
			if (!returnRe.test(source)) {
				throw new Error(`Module ${modName} does not have top-level return (baseclass|view).extend(`);
			}
			const capLines = exposeLocals
				.map((id) => `__capture[${JSON.stringify(id)}] = (typeof ${id} !== 'undefined') ? ${id} : undefined;`)
				.join('\n');
			source = source.replace(returnRe, `\n${capLines}\n$1`);
			paramNames.push('__capture');
			resolvedArgs.push(captured);
		}

		const wrapped = `(function(${paramNames.join(', ')}) {\n${source}\n})`;
		const factory = vm.runInContext(wrapped, vmCtx, { filename: filePath });
		const exported = factory.apply(null, resolvedArgs);

		const result = exposeLocals.length ? { exports: exported, locals: captured } : exported;
		cache.set(cacheKey, result);
		return result;
	}

	return { load, ctx: ctxObj, storageMap };
}

// ============================================================================
// 3. Lua `IDX.parse_game_expr` Reference Oracle (zora.core lines 2442–2580)
// ============================================================================

function luaParseGameExpr(raw) {
	if (raw == null) return { ok: true, branches: [] };
	let s;
	if (Array.isArray(raw)) {
		s = raw.map((v) => String(v == null ? '' : v).trim()).filter(Boolean).join(', ');
	} else if (typeof raw === 'string') {
		s = raw;
	} else {
		return { ok: false, error: 'invalid expression type' };
	}
	s = s.trim();
	if (s === '') return { ok: true, branches: [] };

	// Step A: standalone keyword OR -> |
	let normOr = ' ' + s + ' ';
	while (true) {
		const next = normOr.replace(/\s+[Oo][Rr]\s+/g, ' | ');
		if (next === normOr) break;
		normOr = next;
	}
	normOr = normOr.trim();

	const branches = [];
	const rawBranches = normOr.split('|');
	for (const rawBr of rawBranches) {
		const brStr = rawBr.trim();
		if (!brStr) return { ok: false, error: 'empty OR branch' };

		// Step B: standalone keyword AND -> &
		let normAnd = ' ' + brStr + ' ';
		while (true) {
			const next = normAnd.replace(/\s+[Aa][Nn][Dd]\s+/g, ' & ');
			if (next === normAnd) break;
			normAnd = next;
		}
		normAnd = normAnd.trim();

		let hasUdp = false;
		let hasTcp = false;
		let lenOp = null;
		let lenVal = null;
		const posSet = new Set();
		const negSet = new Set();

		const rawClauses = normAnd.split('&');
		for (const rawCl of rawClauses) {
			const cl = rawCl.trim();
			if (!cl) return { ok: false, error: 'empty AND clause' };

			const toks = cl.split(/[,\s]+/).filter(Boolean);
			if (toks.length === 0) return { ok: false, error: 'empty AND clause' };

			for (const tok of toks) {
				const low = tok.toLowerCase();
				if (low.startsWith('len')) {
					const lm = low.match(/^len(<=?)(\d+)$/);
					const n = lm ? Number(lm[2]) : NaN;
					if (!lm || !Number.isFinite(n) || n < 64 || n > 1500) {
						return { ok: false, error: 'invalid length: ' + tok };
					}
					const op = lm[1];
					const effNew = op === '<' ? n - 1 : n;
					const effCur = lenVal != null ? (lenOp === '<' ? lenVal - 1 : lenVal) : null;
					if (effCur == null || effNew < effCur) {
						lenOp = op;
						lenVal = n;
					}
				} else {
					let rest = tok;
					const udpM = tok.match(/^([Uu][Dd][Pp]):(.+)$/);
					if (udpM) {
						hasUdp = true;
						rest = udpM[2];
					} else {
						const tcpM = tok.match(/^([Tt][Cc][Pp]):(.+)$/);
						if (tcpM) {
							hasTcp = true;
							rest = tcpM[2];
						}
					}
					if (hasUdp && hasTcp) {
						return { ok: false, error: 'cannot mix tcp and udp in the same AND branch' };
					}
					if (rest.startsWith('=')) return { ok: false, error: 'invalid port: ' + tok };
					let negated = false;
					if (rest.startsWith('!=')) {
						negated = true;
						rest = rest.slice(2);
					} else if (rest.startsWith('!')) {
						negated = true;
						rest = rest.slice(1);
					}
					const rangeM = rest.match(/^(\d+)-(\d+)$/);
					let normP;
					if (rangeM) {
						const lo = Number(rangeM[1]);
						const hi = Number(rangeM[2]);
						if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo < 1 || hi > 65535 || lo > hi) {
							return { ok: false, error: 'invalid port range: ' + tok };
						}
						normP = lo === hi ? String(lo) : `${lo}-${hi}`;
					} else if (/^\d+$/.test(rest)) {
						const n = Number(rest);
						if (!Number.isFinite(n) || n < 1 || n > 65535) {
							return { ok: false, error: 'invalid port: ' + tok };
						}
						normP = String(n);
					} else {
						return { ok: false, error: 'invalid port: ' + tok };
					}
					if (negated) negSet.add(normP);
					else posSet.add(normP);
				}
			}
		}

		if (lenVal == null && posSet.size === 0 && negSet.size === 0) {
			return { ok: false, error: 'empty expression branch' };
		}
		branches.push({
			proto: hasTcp ? 'tcp' : 'udp',
			lenOp,
			lenVal,
			pos: Array.from(posSet),
			neg: Array.from(negSet)
		});
	}
	return { ok: true, branches };
}

// ============================================================================
// 4. Lightweight CSS Rule Parser for Suite P6.6 Architectural Guards
// ============================================================================

function stripCssComments(css) {
	return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function parseCssRules(rawCss) {
	const css = stripCssComments(rawCss);
	const rules = [];

	function parseBlock(src, startIdx, endIdx, mediaStack) {
		let i = startIdx;
		while (i < endIdx) {
			// Skip whitespace
			while (i < endIdx && /\s/.test(src[i])) i++;
			if (i >= endIdx) break;

			// Read prelude until '{' or ';'
			const preludeStart = i;
			let quote = null;
			while (i < endIdx) {
				const ch = src[i];
				if (quote) {
					if (ch === '\\') { i += 2; continue; }
					if (ch === quote) quote = null;
					i++;
					continue;
				}
				if (ch === '"' || ch === "'") { quote = ch; i++; continue; }
				if (ch === '{' || ch === ';') break;
				i++;
			}
			if (i >= endIdx) break;

			const prelude = src.slice(preludeStart, i).trim();
			if (src[i] === ';') {
				i++;
				continue;
			}

			// Find matching '}'
			const bodyStart = i + 1;
			let depth = 1;
			i++;
			quote = null;
			while (i < endIdx && depth > 0) {
				const ch = src[i];
				if (quote) {
					if (ch === '\\') { i += 2; continue; }
					if (ch === quote) quote = null;
					i++;
					continue;
				}
				if (ch === '"' || ch === "'") { quote = ch; i++; continue; }
				if (ch === '{') depth++;
				else if (ch === '}') depth--;
				i++;
			}
			const bodyEnd = i - 1;

			if (!prelude) continue;

			if (prelude.startsWith('@')) {
				const lower = prelude.toLowerCase();
				if (lower.startsWith('@media') || lower.startsWith('@supports') || lower.startsWith('@layer')) {
					parseBlock(src, bodyStart, bodyEnd, mediaStack.concat(prelude));
				}
				// Skip @keyframes, @font-face, etc.
				continue;
			}

			// Split selector list respecting parentheses/brackets/quotes
			const selectors = splitCssSelectors(prelude);
			const declText = src.slice(bodyStart, bodyEnd);
			const decls = parseCssDecls(declText);
			rules.push({
				media: mediaStack.join(' && '),
				selectors,
				decls,
				rawDecls: declText
			});
		}
	}

	parseBlock(css, 0, css.length, []);
	return rules;
}

function splitCssSelectors(prelude) {
	const out = [];
	let cur = '';
	let paren = 0;
	let bracket = 0;
	let quote = null;
	for (let i = 0; i < prelude.length; i++) {
		const ch = prelude[i];
		if (quote) {
			cur += ch;
			if (ch === '\\' && i + 1 < prelude.length) { cur += prelude[++i]; continue; }
			if (ch === quote) quote = null;
			continue;
		}
		if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
		if (ch === '(') { paren++; cur += ch; continue; }
		if (ch === ')') { paren = Math.max(0, paren - 1); cur += ch; continue; }
		if (ch === '[') { bracket++; cur += ch; continue; }
		if (ch === ']') { bracket = Math.max(0, bracket - 1); cur += ch; continue; }
		if (ch === ',' && paren === 0 && bracket === 0) {
			const trimmed = cur.trim();
			if (trimmed) out.push(trimmed);
			cur = '';
			continue;
		}
		cur += ch;
	}
	const trimmed = cur.trim();
	if (trimmed) out.push(trimmed);
	return out;
}

function parseCssDecls(text) {
	const decls = {};
	let cur = '';
	let paren = 0;
	let quote = null;
	const commit = (raw) => {
		const idx = raw.indexOf(':');
		if (idx === -1) return;
		const prop = raw.slice(0, idx).trim().toLowerCase();
		const val = raw.slice(idx + 1).trim();
		if (prop) decls[prop] = val;
	};
	for (let i = 0; i < text.length; i++) {
		const ch = text[i];
		if (quote) {
			cur += ch;
			if (ch === '\\' && i + 1 < text.length) { cur += text[++i]; continue; }
			if (ch === quote) quote = null;
			continue;
		}
		if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
		if (ch === '(') { paren++; cur += ch; continue; }
		if (ch === ')') { paren = Math.max(0, paren - 1); cur += ch; continue; }
		if (ch === ';' && paren === 0) {
			commit(cur);
			cur = '';
			continue;
		}
		cur += ch;
	}
	if (cur.trim()) commit(cur);
	return decls;
}

// ============================================================================
// 5. Boot Sandbox & Load Zora Modules
// ============================================================================

console.log(`=== Zora JS/CSS PBT Suite (PBT_SEED=${PBT_SEED}, PBT_RUNS=${PBT_RUNS}) ===`);

const sandbox = createLuciSandbox();
const zi18n = sandbox.load('zora.i18n');
const zrpc = sandbox.load('zora.rpc');
const zsettingsMod = sandbox.load('zora.settings', ['parseGameExprPreview', 'normGameMode']);
const zlivechartMod = sandbox.load('zora.live_chart', [
	'niceCeilRate', 'buildMonotonePaths', 'fmtAxisRate', 'fmtRateCompact', 'nonNeg'
]);
const zproxymapMod = sandbox.load('zora.proxy_map', ['clampViewport', 'formatViewBox', 'viewportScale']);
const zwidgetsMod = sandbox.load('zora.widgets', ['computeSeriesStats', 'isIpOrCidr']);

const { parseGameExprPreview } = zsettingsMod.locals;
const { niceCeilRate, buildMonotonePaths, fmtAxisRate, fmtRateCompact } = zlivechartMod.locals;
const { clampViewport } = zproxymapMod.locals;
const { computeSeriesStats } = zwidgetsMod.locals;

// ============================================================================
// P6.1: XSS Escaping & Safe Wallpaper URL
// ============================================================================

const XSS_ALPHABET = [
	'<', '>', '&', '"', "'", '/', '\\', '=', '(', ')', '`', ';', ':', ' ', '\t', '\n',
	'a', 'Z', '0', '9', '_', '-', '.', '!', '?',
	'中', '文', '🔥', '🚀', '🛡',
	'<script>', '</script>', 'onerror=', 'javascript:', 'data:', 'url(', '&#39;', '&amp;'
];

forall(
	'P6.1a esc(s) neutralizes HTML metacharacters and round-trips losslessly',
	(rng) => {
		const count = rng.int(0, 24);
		let s = '';
		for (let i = 0; i < count; i++) s += rng.pick(XSS_ALPHABET);
		return s;
	},
	(s) => {
		const out = zrpc.esc(s);
		assert.equal(typeof out, 'string');
		assert.ok(!/[<>"']/.test(out), `raw HTML metachar survived in esc(): ${out}`);
		// Every '&' must begin one of the 5 escaped entities
		const badAmp = out.replace(/&(amp|lt|gt|quot|#39);/g, '');
		assert.ok(!badAmp.includes('&'), `unescaped '&' survived in esc(): ${out}`);
		// Lossless unescape round-trip
		const unescaped = out
			.replace(/&#39;/g, "'")
			.replace(/&quot;/g, '"')
			.replace(/&gt;/g, '>')
			.replace(/&lt;/g, '<')
			.replace(/&amp;/g, '&');
		const expected = String(s == null ? '' : s);
		assert.equal(unescaped, expected, 'round-trip mismatch');
	},
	{
		seedOffset: 11,
		edgeCases: [
			'',
			null,
			undefined,
			0,
			'<script>alert("xss")</script>',
			'"><img src=x onerror=alert(1)>',
			"' onload='javascript:alert(1)'",
			'&<>\"\'',
			'🔥🚀🛡️👨‍👩‍👧‍👦<svg/onload=alert(1)>',
			'url("javascript:alert(1)")'
		]
	}
);

const BAD_SCHEMES = [
	'javascript:', 'JAVASCRIPT:', 'data:', 'DATA:image/svg+xml,', 'vbscript:',
	'file://', 'ftp://', 'blob:https://', '//', 'ws://', 'wss://',
	'url(', '/etc/', '../', 'custom.jpg', 'HTTP://', 'HTTPS://'
];
const FORBIDDEN_URL_CHARS = [' ', '\t', '\n', '\r', '"', "'", '(', ')', '\\', '<', '>'];
const SAFE_URL_CHARS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._~:/?#[]@!$&*+,;=%-';

forall(
	'P6.1b isSafeWallpaperUrl(u) rejects all unsafe schemes, injection chars, and oversize URLs',
	(rng) => {
		const kind = rng.int(0, 3);
		if (kind === 0) {
			// Disallowed scheme or relative path
			return rng.pick(BAD_SCHEMES) + rng.string(SAFE_URL_CHARS, 0, 40);
		}
		if (kind === 1) {
			// Valid prefix poisoned with at least one forbidden char
			const pfx = rng.pick(['https://', 'http://', '/luci-static/']);
			const left = rng.string(SAFE_URL_CHARS, 0, 20);
			const bad = rng.pick(FORBIDDEN_URL_CHARS);
			const right = rng.string(SAFE_URL_CHARS, 0, 20);
			return pfx + left + bad + right;
		}
		if (kind === 2) {
			// CSS url(...) injection with valid prefix
			const pfx = rng.pick(['https://example.com/', '/luci-static/zora/']);
			return pfx + 'a.jpg);background:url(javascript:alert(1)';
		}
		// Oversize (> 512 chars)
		const pfx = rng.pick(['https://example.com/', '/luci-static/zora/']);
		return pfx + rng.string('abcdef0123456789', 513, 560);
	},
	(u) => {
		assert.equal(zrpc.isSafeWallpaperUrl(u), false, `unsafe wallpaper URL was accepted: ${fmtSample(u)}`);
		if (typeof u === 'string') {
			const stored = zrpc.setCustomWallpaperUrl(u, true);
			assert.ok(
				stored === '' || zrpc.isSafeWallpaperUrl(stored),
				`setCustomWallpaperUrl stored unsafe value: ${fmtSample(stored)}`
			);
			if (!zrpc.isSafeWallpaperUrl(u.trim())) {
				assert.equal(stored, '', 'setCustomWallpaperUrl must reject unsafe trimmed URL');
			}
		}
	},
	{
		seedOffset: 12,
		edgeCases: [
			'',
			' ',
			null,
			undefined,
			123,
			{},
			'javascript:alert(1)',
			'data:image/png;base64,AAAA',
			'url(https://example.com/a.jpg)',
			'https://example.com/a b.jpg',
			"https://example.com/a'b.jpg",
			'https://example.com/a"b.jpg',
			'https://example.com/a(b).jpg',
			'https://example.com/a<b>.jpg',
			'https://example.com/a\\b.jpg',
			'/luci-static/zora/a.jpg\n',
			'https://',
			'http://',
			'/luci-static/',
			'https://example.com/' + 'a'.repeat(500)
		]
	}
);

forall(
	'P6.1c isSafeWallpaperUrl(u) accepts well-formed http(s):// and /luci-static/ URLs <= 512 chars',
	(rng) => {
		const pfx = rng.pick(['https://', 'http://', '/luci-static/']);
		const maxTail = 512 - pfx.length;
		const tail = rng.string(SAFE_URL_CHARS, 1, Math.min(80, maxTail));
		return pfx + tail;
	},
	(u) => {
		assert.equal(zrpc.isSafeWallpaperUrl(u), true, `valid wallpaper URL rejected: ${u}`);
	},
	{
		seedOffset: 13,
		edgeCases: [
			'https://example.com/bg.webp',
			'http://192.168.1.5:8080/wall.png?v=123&x=1#top',
			'/luci-static/zora/custom-wallpaper.jpg?t=1700000000',
			'https://a.co/' + 'x'.repeat(512 - 'https://a.co/'.length)
		]
	}
);

// ============================================================================
// P6.2: Bento Layout Normalization Invariants
// ============================================================================

const RETIRED_IDS = ['caps', 'ingress_radar', 'proxy_ledger', 'wg'];
const CATALOG_IDS = zrpc.WIDGET_CATALOG.map((w) => w.id);
const CATALOG_ID_SET = new Set(CATALOG_IDS);
const VALID_WIDTH_SET = new Set(zrpc.VALID_WIDTHS);
const VALID_HEIGHT_SET = new Set(zrpc.VALID_HEIGHTS);

function assertValidBentoLayout(out) {
	assert.ok(Array.isArray(out), 'normalized layout must be an Array');
	assert.equal(out.length, CATALOG_IDS.length, `expected ${CATALOG_IDS.length} widgets, got ${out.length}`);
	const seen = new Set();
	for (const item of out) {
		assert.ok(item && typeof item === 'object', 'layout entry must be object');
		assert.ok(CATALOG_ID_SET.has(item.id), `unknown widget id survived: ${item.id}`);
		assert.ok(!RETIRED_IDS.includes(item.id), `retired widget id survived: ${item.id}`);
		assert.ok(!seen.has(item.id), `duplicate widget id: ${item.id}`);
		seen.add(item.id);
		assert.ok(VALID_WIDTH_SET.has(item.w), `invalid width ${item.w} for ${item.id}`);
		assert.ok(VALID_HEIGHT_SET.has(item.h), `invalid height ${item.h} for ${item.id}`);
		assert.equal(typeof item.visible, 'boolean', `non-boolean visible for ${item.id}`);
	}
	assert.equal(seen.size, CATALOG_ID_SET.size, 'normalized layout missing catalog widgets');
}

const BENTO_POOL_IDS = [
	...CATALOG_IDS,
	...RETIRED_IDS,
	'unknown_widget', 'legacy_panel', 'nonexistent', ''
];
const BENTO_WIDTHS = [4, 6, 8, 12, 0, -4, 3, 5, 10, 99, '6', 'bad', null, undefined, NaN];
const BENTO_HEIGHTS = [1, 2, 3, 0, -1, 4, 9, '2', 'tall', null, undefined, NaN];
const BENTO_VIS = [true, false, 0, 1, null, undefined, 'false', 'true'];

forall(
	'P6.2a normalizeBentoLayout(raw) produces unique catalog widgets, valid dims, zero retired IDs, and is idempotent',
	(rng) => {
		if (rng.bool(0.12)) {
			return rng.pick([null, undefined, {}, 'corrupted', 42, []]);
		}
		const len = rng.int(0, 26);
		const arr = [];
		for (let i = 0; i < len; i++) {
			if (rng.bool(0.15)) {
				arr.push(rng.pick([null, undefined, 0, 'bad', {}]));
			} else {
				arr.push({
					id: rng.pick(BENTO_POOL_IDS),
					w: rng.pick(BENTO_WIDTHS),
					h: rng.pick(BENTO_HEIGHTS),
					visible: rng.pick(BENTO_VIS)
				});
			}
		}
		return arr;
	},
	(raw) => {
		const out = zrpc.normalizeBentoLayout(raw);
		assertValidBentoLayout(out);
		const out2 = zrpc.normalizeBentoLayout(out);
		assert.deepEqual(out2, out, 'normalizeBentoLayout must be idempotent');
	},
	{
		seedOffset: 21,
		edgeCases: [
			null,
			undefined,
			[],
			[null, undefined, {}, { id: '' }],
			RETIRED_IDS.map((id) => ({ id, w: 6, h: 2, visible: true })),
			[
				{ id: 'clients', w: 99, h: -5, visible: false },
				{ id: 'clients', w: 4, h: 1, visible: true },
				{ id: 'caps', w: 4, h: 2, visible: true },
				{ id: 'ingress_radar', w: 6, h: 2, visible: true },
				{ id: 'proxy_ledger', w: 6, h: 2, visible: true },
				{ id: 'wg', w: 6, h: 2, visible: true }
			]
		]
	}
);

forall(
	'P6.2b isPreV5Bento & migratePreV5Bento drop retired IDs and preserve valid catalog structure',
	(rng) => {
		const arr = [];
		// Guarantee at least one retired ID so it is definitely pre-v5
		arr.push({ id: rng.pick(RETIRED_IDS), w: 6, h: 2, visible: rng.bool() });
		const extra = rng.int(0, 18);
		for (let i = 0; i < extra; i++) {
			arr.push({
				id: rng.pick(BENTO_POOL_IDS),
				w: rng.pick(BENTO_WIDTHS),
				h: rng.pick(BENTO_HEIGHTS),
				visible: rng.pick([true, false, undefined])
			});
		}
		return arr;
	},
	(raw) => {
		assert.equal(zrpc.isPreV5Bento(raw), true, 'pre-v5 array with retired ID must be detected');
		const migrated = zrpc.migratePreV5Bento(raw);
		assertValidBentoLayout(migrated);
		const qos = migrated.find((x) => x.id === 'qos');
		assert.equal(qos.visible, false, 'pre-v5 migration keeps qos default hidden');
	},
	{
		seedOffset: 22,
		edgeCases: [
			[{ id: 'caps', visible: true }, { id: 'qos', visible: true }, { id: 'clients', visible: false }],
			[{ id: 'wg', visible: true }, { id: 'proxy_ledger', visible: true }, { id: 'ingress_radar', visible: true }]
		]
	}
);

// ============================================================================
// P6.3: Game QoS Expression Parser Soundness & Parity with Lua IDX.parse_game_expr
// ============================================================================

function genValidPortToken(rng, proto, explicitProto) {
	const pfx = explicitProto ? `${proto}:` : '';
	const neg = rng.bool(0.35) ? (rng.bool(0.5) ? '!' : '!=') : '';
	if (rng.bool(0.4)) {
		const lo = rng.int(1, 65000);
		const hi = rng.int(lo, Math.min(65535, lo + rng.int(0, 500)));
		return `${pfx}${neg}${lo}-${hi}`;
	}
	return `${pfx}${neg}${rng.int(1, 65535)}`;
}

function genValidBranch(rng) {
	const proto = rng.bool(0.45) ? 'tcp' : 'udp';
	const clauses = [];
	const hasLen = rng.bool(0.5);
	const hasPorts = !hasLen || rng.bool(0.8);

	if (hasLen) {
		const op = rng.bool() ? '<' : '<=';
		const lv = rng.int(64, 1500);
		clauses.push(`len${op}${lv}`);
	}
	if (hasPorts) {
		const portCount = rng.int(1, 3);
		const portToks = [];
		for (let i = 0; i < portCount; i++) {
			// If proto is tcp, first port must explicitly declare tcp: so both JS and Lua bind tcp
			const explicit = (proto === 'tcp' && i === 0) ? true : rng.bool(0.55);
			portToks.push(genValidPortToken(rng, proto, explicit));
		}
		// Put port tokens either comma-separated in one clause or split across AND clauses
		if (rng.bool(0.5)) {
			clauses.push(portToks.join(', '));
		} else {
			for (const pt of portToks) clauses.push(pt);
		}
	}
	const andJoiner = rng.bool(0.75) ? ' & ' : ' AND ';
	return clauses.join(andJoiner);
}

forall(
	'P6.3a Valid Game QoS expressions match Lua IDX.parse_game_expr acceptance, branch count & proto',
	(rng) => {
		if (rng.bool(0.08)) return '';
		const brCount = rng.int(1, 3);
		const branches = [];
		for (let i = 0; i < brCount; i++) branches.push(genValidBranch(rng));
		const orJoiner = rng.bool(0.75) ? ' | ' : ' OR ';
		return branches.join(orJoiner);
	},
	(expr) => {
		const jsRes = parseGameExprPreview('ports', '512', expr);
		const luaRes = luaParseGameExpr(expr);
		assert.equal(luaRes.ok, true, `Lua oracle unexpectedly rejected valid expr: ${expr} (${luaRes.error})`);
		assert.equal(jsRes.ok, true, `JS preview rejected valid expr accepted by Lua: ${expr} (${jsRes.error})`);
		assert.equal(jsRes.rules.length, luaRes.branches.length, `branch count mismatch for: ${expr}`);
		for (let i = 0; i < jsRes.rules.length; i++) {
			const jr = jsRes.rules[i];
			const lr = luaRes.branches[i];
			assert.equal(jr.proto, lr.proto, `proto mismatch on branch ${i} for: ${expr}`);
			if (jr.lenVal != null) {
				assert.ok(jr.lenVal >= 64 && jr.lenVal <= 1500, `lenVal out of range: ${jr.lenVal}`);
			}
			for (const p of [...jr.posPorts, ...jr.negPorts]) {
				const m = String(p).match(/^(\d+)(?:-(\d+))?$/);
				assert.ok(m, `malformed normalized port: ${p}`);
				const lo = Number(m[1]);
				const hi = m[2] ? Number(m[2]) : lo;
				assert.ok(lo >= 1 && hi <= 65535 && lo <= hi, `port out of range: ${p}`);
			}
		}
	},
	{
		seedOffset: 31,
		edgeCases: [
			'',
			'len<200',
			'len<=64',
			'len<=1500',
			'tcp:443',
			'udp:8000-8010',
			'!443',
			'!=53',
			'len<300 & !443, !53 | 3074, 27015-27030',
			'3074, 27015-27030 | tcp:7000-7100',
			'tcp:80 & 443 | udp:53',
			'len<256 AND tcp:!443 OR udp:1000-2000'
		]
	}
);

forall(
	'P6.3b Malformed & tcp/udp-mixed Game QoS expressions rejected by both JS and Lua oracle',
	(rng) => {
		const kind = rng.int(0, 7);
		if (kind === 0) {
			// Mixed tcp: and udp: in same AND branch
			const p1 = rng.int(1, 65535);
			const p2 = rng.int(1, 65535);
			const sep = rng.pick([' & ', ' AND ', ', ', ' ']);
			return rng.bool() ? `tcp:${p1}${sep}udp:${p2}` : `udp:${p1}${sep}tcp:${p2}`;
		}
		if (kind === 1) {
			// Out-of-range length (<64 or >1500)
			const badLen = rng.bool() ? rng.int(0, 63) : rng.int(1501, 9999);
			const op = rng.pick(['<', '<=']);
			return `len${op}${badLen}`;
		}
		if (kind === 2) {
			// Bad length operator or syntax
			return rng.pick(['len>200', 'len=200', 'len>=100', 'len<abc', 'len', 'length<200']);
		}
		if (kind === 3) {
			// Trailing or leading or double | / & / OR / AND
			const p = rng.int(1, 65535);
			return rng.pick([
				`${p} |`, `| ${p}`, `${p} || ${p}`, `${p} &`, `& ${p}`, `${p} && ${p}`,
				`${p} | `, `${p} & `, `OR ${p}`, `${p} OR`, `AND ${p}`, `${p} AND`
			]);
		}
		if (kind === 4) {
			// Out-of-range or inverted port
			const hi = rng.int(2, 65535);
			const lo = rng.int(1, hi - 1);
			return rng.pick(['0', '65536', '99999', `${hi}-${lo}`, `0-${hi}`, `${lo}-70000`, 'tcp:0', 'udp:65536']);
		}
		if (kind === 5) {
			// Unsupported protocol prefix
			const pfx = rng.pick(['icmp', 'sctp', 'quic', 'http', 'raw']);
			return `${pfx}:${rng.int(1, 65535)}`;
		}
		if (kind === 6) {
			// Malformed port tokens
			return rng.pick(['=80', '443-', '-443', 'tcp:', 'udp:', '!', '!=', ':::', 'abc']);
		}
		// Valid branch followed by malformed branch
		return `udp:${rng.int(1, 65535)} | ` + rng.pick(['len<10', 'tcp:80 & udp:53', '65536', 'icmp:443', '']);
	},
	(expr) => {
		const jsRes = parseGameExprPreview('ports', '512', expr);
		const luaRes = luaParseGameExpr(expr);
		assert.equal(luaRes.ok, false, `Lua oracle unexpectedly accepted invalid expr: ${expr}`);
		assert.equal(jsRes.ok, false, `JS preview unexpectedly accepted invalid expr: ${expr}`);
	},
	{
		seedOffset: 32,
		edgeCases: [
			'tcp:80 & udp:53',
			'udp:53, tcp:80',
			'len<10',
			'len<63',
			'len<=0',
			'len<1501',
			'len>200',
			'443 &',
			'443 |',
			'| 443',
			'& 443',
			'443 || 53',
			'443 && 53',
			'0',
			'65536',
			'8010-8000',
			'icmp:80',
			'=443'
		]
	}
);

forall(
	'P6.3c Game QoS mode & threshold contract (small/and/or/ports)',
	(rng) => {
		const mode = rng.pick(['small', 'and', 'or', 'ports', 'both']);
		const validMl = rng.bool(0.7);
		const maxLen = validMl
			? String(rng.int(0, 1500))
			: rng.pick(['-1', '1501', '9999', 'abc', '', '12.5']);
		const expr = rng.bool(0.6) ? genValidBranch(rng) : '';
		return { mode, maxLen, expr, validMl };
	},
	({ mode, maxLen, expr, validMl }) => {
		const res = parseGameExprPreview(mode, maxLen, expr);
		if (mode !== 'ports' && !validMl) {
			assert.equal(res.ok, false, `invalid maxLen ${maxLen} must fail in mode=${mode}`);
			return;
		}
		assert.equal(res.ok, true, `unexpected failure in mode=${mode}, maxLen=${maxLen}, expr=${expr}: ${res.error}`);
		const ml = Number(maxLen);
		if (mode === 'small') {
			assert.equal(res.rules.length, ml > 0 ? 1 : 0);
		}
		if ((mode === 'or' || mode === 'both') && ml > 0) {
			assert.ok(res.rules.length >= 1, 'or mode with ml>0 must emit small-packet rule');
			assert.equal(res.rules[0].lenVal, ml);
		}
	},
	{ seedOffset: 33 }
);

// ============================================================================
// P6.4: i18n Completeness & Interpolation
// ============================================================================

function extractPlaceholders(str) {
	const set = new Set();
	const re = /\{([a-zA-Z0-9_]+)\}/g;
	let m;
	while ((m = re.exec(String(str))) !== null) set.add(m[1]);
	return Array.from(set).sort();
}

check('P6.4a DICT.zh and DICT.en have symmetric non-empty keys and matching {var} placeholders', () => {
	const zhKeys = Object.keys(zi18n.DICT.zh);
	const enKeys = Object.keys(zi18n.DICT.en);
	assert.ok(zhKeys.length > 0, 'DICT.zh must not be empty');
	assert.ok(enKeys.length > 0, 'DICT.en must not be empty');

	const missingInEn = zhKeys.filter((k) => !Object.prototype.hasOwnProperty.call(zi18n.DICT.en, k));
	const missingInZh = enKeys.filter((k) => !Object.prototype.hasOwnProperty.call(zi18n.DICT.zh, k));
	assert.deepEqual(missingInEn, [], `keys missing in DICT.en: ${missingInEn.join(', ')}`);
	assert.deepEqual(missingInZh, [], `keys missing in DICT.zh: ${missingInZh.join(', ')}`);

	for (const k of zhKeys) {
		const zv = zi18n.DICT.zh[k];
		const ev = zi18n.DICT.en[k];
		assert.ok(typeof zv === 'string' && zv.trim().length > 0, `empty DICT.zh[${k}]`);
		assert.ok(typeof ev === 'string' && ev.trim().length > 0, `empty DICT.en[${k}]`);
		assert.deepEqual(
			extractPlaceholders(zv),
			extractPlaceholders(ev),
			`placeholder mismatch between zh/en for key "${k}"`
		);
	}
});

const TEMPLATE_KEYS = Object.keys(zi18n.DICT.zh)
	.map((k) => ({ key: k, vars: extractPlaceholders(zi18n.DICT.zh[k]) }))
	.filter((item) => item.vars.length > 0);

const SUB_VALS = [
	0, '', 1, -42, 999999, 'example.com', '测试', 'Wi-Fi 6E', '$&', '$$', '$1', '100%', '00:11:22:33:44:55'
];

forall(
	'P6.4b t(key, vars) interpolates all {var} placeholders cleanly including 0 and ""',
	(rng) => {
		const entry = rng.pick(TEMPLATE_KEYS);
		const lang = rng.pick(['zh', 'en']);
		const vars = {};
		for (const v of entry.vars) {
			vars[v] = rng.pick(SUB_VALS);
		}
		return { key: entry.key, lang, vars };
	},
	({ key, lang, vars }) => {
		zi18n.setLang(lang, true);
		const out = zi18n.t(key, vars);
		assert.equal(typeof out, 'string');
		assert.ok(
			!/\{[a-zA-Z0-9_]+\}/.test(out),
			`unresolved placeholder in t(${key}, ${JSON.stringify(vars)}) [${lang}]: "${out}"`
		);
		for (const val of Object.values(vars)) {
			const s = String(val);
			if (s.length > 0) {
				assert.ok(out.includes(s), `expected substituted value "${s}" in "${out}"`);
			}
		}
	},
	{
		seedOffset: 41,
		edgeCases: TEMPLATE_KEYS.flatMap((entry) => [
			{ key: entry.key, lang: 'zh', vars: Object.fromEntries(entry.vars.map((v) => [v, 0])) },
			{ key: entry.key, lang: 'en', vars: Object.fromEntries(entry.vars.map((v) => [v, ''])) }
		])
	}
);

// ============================================================================
// P6.5: Chart Math & Formatters Stability
// ============================================================================

function genRateLike(rng) {
	const bucket = rng.int(0, 6);
	if (bucket === 0) return 0;
	if (bucket === 1) return rng.float(0, 1);                      // sub-unit
	if (bucket === 2) return rng.float(1, 1024);                   // B/s
	if (bucket === 3) return rng.float(1024, 1024 * 1024);         // KB/s
	if (bucket === 4) return rng.float(1024 ** 2, 1024 ** 3);      // MB/s
	if (bucket === 5) return rng.float(1024 ** 3, 1024 ** 4);      // GB/s
	return rng.float(1024 ** 4, 1e15);                             // huge TB/s
}

forall(
	'P6.5a niceCeilRate(v) >= v and finite for all non-negative rates (0 to TB)',
	(rng) => (rng.bool(0.1) ? rng.pick([-1, -1e9, NaN, null, undefined, Infinity]) : genRateLike(rng)),
	(v) => {
		const res = niceCeilRate(v);
		assert.equal(typeof res, 'number');
		assert.ok(Number.isFinite(res) && res > 0, `niceCeilRate(${v}) returned non-finite/non-positive: ${res}`);
		if (typeof v === 'number' && Number.isFinite(v) && v >= 0) {
			assert.ok(res >= v, `niceCeilRate(${v}) = ${res} < ${v}`);
		}
	},
	{
		seedOffset: 51,
		edgeCases: [
			0, 0.0001, 0.5, 1, 228, 256, 512, 914.28, 1023, 1024, 1025,
			1024 * 1024, 1024 ** 3, 1024 ** 4, 1e15,
			-10, NaN, null, undefined, Infinity
		]
	}
);

forall(
	'P6.5b buildMonotonePaths yields finite bounded SVG coordinates without overshoot',
	(rng) => {
		const n = rng.int(0, 48);
		const rangeKind = rng.int(0, 2);
		const midY = 90;
		const minY = rangeKind === 2 ? 90 : 4;
		const maxY = rangeKind === 1 ? 90 : 176;
		const xs = [];
		const ys = [];
		let curX = 0;
		for (let i = 0; i < n; i++) {
			if (i > 0 && !rng.bool(0.12)) {
				curX += rng.float(0.5, 25);
			}
			xs.push(Math.min(528, curX));
			// Include values outside [minY, maxY] to verify clamping
			ys.push(rng.float(minY - 40, maxY + 40));
		}
		return { xs, ys, midY, minY, maxY };
	},
	({ xs, ys, midY, minY, maxY }) => {
		const res = buildMonotonePaths(xs, ys, midY, minY, maxY);
		assert.equal(typeof res.stroke, 'string');
		assert.equal(typeof res.area, 'string');
		assert.ok(!/NaN|Infinity|undefined/.test(res.stroke), `invalid token in stroke: ${res.stroke}`);
		assert.ok(!/NaN|Infinity|undefined/.test(res.area), `invalid token in area: ${res.area}`);
		if (xs.length === 0) {
			assert.equal(res.stroke, '');
			assert.equal(res.area, '');
			return;
		}
		assert.ok(res.stroke.startsWith('M'), `stroke must start with M: ${res.stroke}`);
		assert.ok(res.area.startsWith('M') && res.area.endsWith('Z'), `area must be closed path: ${res.area}`);
		const pairs = [...res.stroke.matchAll(/(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/g)];
		assert.ok(pairs.length >= 2, 'stroke must contain coordinate pairs');
		for (const p of pairs) {
			const x = Number(p[1]);
			const y = Number(p[2]);
			assert.ok(Number.isFinite(x) && Number.isFinite(y), `non-finite coordinate (${p[1]},${p[2]})`);
			assert.ok(
				y >= minY - 0.02 && y <= maxY + 0.02,
				`monotone control point overshot [${minY}, ${maxY}]: y=${y}`
			);
		}
	},
	{
		seedOffset: 52,
		edgeCases: [
			{ xs: [], ys: [], midY: 90, minY: 4, maxY: 176 },
			{ xs: [0], ys: [50], midY: 90, minY: 4, maxY: 176 },
			{ xs: [0, 0, 0], ys: [10, 90, 170], midY: 90, minY: 4, maxY: 176 },
			{ xs: [0, 100, 200, 300], ys: [90, 4, 90, 4], midY: 90, minY: 4, maxY: 90 }
		]
	}
);

forall(
	'P6.5c Formatters (fmtBytes/fmtRate/fmtMbps/fmtUptime/fmtAxisRate/fmtRateCompact) never emit NaN/undefined',
	(rng) => {
		if (rng.bool(0.12)) {
			return rng.pick([0, null, undefined, NaN, '', 'not-a-number']);
		}
		return genRateLike(rng);
	},
	(v) => {
		const outputs = {
			fmtBytes: zrpc.fmtBytes(v),
			fmtRate: zrpc.fmtRate(v),
			fmtMbps: zrpc.fmtMbps(v),
			fmtUptime: zrpc.fmtUptime(v),
			fmtAxisRate: fmtAxisRate(v),
			fmtRateCompact: fmtRateCompact(v)
		};
		for (const [fnName, str] of Object.entries(outputs)) {
			assert.equal(typeof str, 'string', `${fnName}(${v}) did not return string`);
			assert.ok(str.length > 0, `${fnName}(${v}) returned empty string`);
			assert.ok(
				!/NaN|undefined|null|Infinity/i.test(str),
				`${fnName}(${v}) emitted invalid output: "${str}"`
			);
		}
		assert.match(outputs.fmtBytes, /^-?\d+(?:\.\d+)? (?:B|KB|MB|GB|TB)$/);
		assert.match(outputs.fmtRate, /^-?\d+(?:\.\d+)? (?:B|KB|MB)\/s$/);
		if (typeof v !== 'number' || !Number.isFinite(v) || v >= 0) {
			assert.match(outputs.fmtUptime, /^(?:\d+d \d+h|\d+h \d+m|\d+m)$/);
		}
	},
	{
		seedOffset: 53,
		edgeCases: [
			0, 0.001, 0.99, 1, 59, 60, 3599, 3600, 86399, 86400,
			1023, 1024, 1024 ** 2, 1024 ** 3, 1024 ** 4, 1e15,
			null, undefined, NaN, ''
		]
	}
);

forall(
	'P6.5d proxy_map.clampViewport & widgets.computeSeriesStats stay finite and in-bounds',
	(rng) => {
		const vp = {
			x: rng.bool(0.1) ? NaN : rng.float(-500, 1500),
			y: rng.bool(0.1) ? Infinity : rng.float(-500, 1000),
			w: rng.bool(0.1) ? -50 : rng.float(0, 2000),
			h: rng.float(-10, 1000)
		};
		const n = rng.int(1, 30);
		const arr = [];
		for (let i = 0; i < n; i++) arr.push(rng.float(0, 500));
		return { vp, arr };
	},
	({ vp, arr }) => {
		const c = clampViewport(vp, true);
		assert.ok(Number.isFinite(c.x) && Number.isFinite(c.y) && Number.isFinite(c.w) && Number.isFinite(c.h));
		assert.ok(c.w >= 100 && c.w <= 800, `width out of bounds: ${c.w}`);
		assert.ok(c.x >= 0 && c.x + c.w <= 800.05, `x bounds exceeded: x=${c.x} w=${c.w}`);
		assert.ok(c.y >= 0 && c.y + c.h <= 380.05, `y bounds exceeded: y=${c.y} h=${c.h}`);

		const st = computeSeriesStats(arr);
		assert.ok(st && Number.isFinite(st.min) && Number.isFinite(st.avg) && Number.isFinite(st.p95) && Number.isFinite(st.max));
		assert.ok(st.min <= st.avg + 1e-9 && st.avg <= st.max + 1e-9);
		assert.ok(st.min <= st.p95 + 1e-9 && st.p95 <= st.max + 1e-9);
	},
	{ seedOffset: 54 }
);

// ============================================================================
// P6.6: CSS & JS Architectural Regression Guards (INV-R2)
// ============================================================================

function walkJsFiles(dir) {
	const out = [];
	for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
		const full = path.join(dir, ent.name);
		if (ent.isDirectory()) out.push(...walkJsFiles(full));
		else if (ent.isFile() && ent.name.endsWith('.js')) out.push(full);
	}
	return out.sort();
}

check('P6.6a Every Zora JS module under resources/ exports baseclass.extend(...) or view.extend(...) and loads in VM', () => {
	const files = walkJsFiles(RESOURCES_DIR);
	assert.ok(files.length >= 10, `expected >= 10 JS files under resources/, found ${files.length}`);
	const freshSandbox = createLuciSandbox();

	for (const file of files) {
		const rel = path.relative(RESOURCES_DIR, file).replace(/\\/g, '/');
		const src = fs.readFileSync(file, 'utf8');

		// Third-party vendored library (loaded via <script> tag by rpc.js)
		if (rel === 'zora/qrcode.js' && src.includes('QR Code Generator for JavaScript')) {
			continue;
		}

		assert.match(
			src,
			/^['"]require\s+(?:baseclass|view)['"];?\s*$/m,
			`${rel} must declare 'require baseclass' or 'require view'`
		);
		assert.match(
			src,
			/\nreturn\s+(?:baseclass|view)\.extend\(/,
			`${rel} must export return baseclass.extend(...) or return view.extend(...)`
		);

		const modName = rel.replace(/\.js$/, '').replace(/\//g, '.');
		const exported = freshSandbox.load(modName);
		assert.ok(exported && typeof exported === 'object', `${rel} did not return an object when loaded in VM`);
	}
});

const rawCascadeCss = fs.readFileSync(CASCADE_CSS_PATH, 'utf8');
const strippedCascadeCss = stripCssComments(rawCascadeCss);
const cssRules = parseCssRules(rawCascadeCss);

check('P6.6b Zero mask-composite in cascade.css', () => {
	const m = strippedCascadeCss.match(/(?:-webkit-)?mask-composite\b/i);
	assert.equal(m, null, `forbidden mask-composite found in cascade.css: ${m && m[0]}`);
});

check('P6.6c Zero permanent animation-fill-mode: both in cascade.css', () => {
	const offenders = [];
	for (const rule of cssRules) {
		const afm = rule.decls['animation-fill-mode'];
		if (afm && /\bboth\b/i.test(afm)) {
			offenders.push(`${rule.selectors.join(', ')} -> animation-fill-mode: ${afm}`);
		}
		const anim = rule.decls['animation'];
		if (anim && /\bboth\b/i.test(anim)) {
			offenders.push(`${rule.selectors.join(', ')} -> animation: ${anim}`);
		}
	}
	assert.deepEqual(
		offenders,
		[],
		`permanent animation-fill-mode: both creates transform Backdrop Roots:\n  ${offenders.join('\n  ')}`
	);
});

check('P6.6d Zero scrolling containers paired with ::before { position: absolute; inset: 0 } (CE-20)', () => {
	function isAbsoluteInsetZero(decls) {
		const pos = (decls['position'] || '').replace(/\s*!important\s*$/i, '').trim().toLowerCase();
		const inset = (decls['inset'] || '').replace(/\s*!important\s*$/i, '').trim().toLowerCase();
		return pos === 'absolute' && (inset === '0' || inset === '0px');
	}
	function isDisabledPseudo(decls) {
		const disp = (decls['display'] || '').replace(/\s*!important\s*$/i, '').trim().toLowerCase();
		const cont = (decls['content'] || '').replace(/\s*!important\s*$/i, '').trim().toLowerCase();
		return disp === 'none' || cont === 'none';
	}
	function hasScrollOverflow(decls) {
		for (const prop of ['overflow', 'overflow-x', 'overflow-y']) {
			const val = (decls[prop] || '').toLowerCase();
			if (/\b(auto|scroll)\b/.test(val)) return `${prop}: ${decls[prop]}`;
		}
		return null;
	}

	const offenders = [];

	// 1. Direct forbidden ::before { position: absolute; inset: 0 } on known overlay/dock scrollers
	const directForbidden = [
		{ name: '.glass-overlay-panel', re: /\.glass-overlay-panel(?::[^,\s]+)*::before$/ },
		{ name: '#modal_overlay > .modal', re: /#modal_overlay\s*>\s*\.modal(?:\.[a-z0-9_-]+)*(?::[^,\s]+)*::before$/i },
		{ name: '.zora-bottom-dock', re: /\.zora-bottom-dock(?::[^,\s]+)*::before$/ }
	];
	for (const rule of cssRules) {
		if (!isAbsoluteInsetZero(rule.decls)) continue;
		for (const sel of rule.selectors) {
			for (const target of directForbidden) {
				if (target.re.test(sel)) {
					offenders.push(`${target.name} has ::before { position: absolute; inset: 0 } via "${sel}"`);
				}
			}
		}
	}

	// 2. CE-20: .cbi-section:not(:has(.oc)) scrolling paired with active .cbi-section...::before { position: absolute; inset: 0 }
	const cbiBeforeSelectorRe = /\.cbi-section(?::not\([^)]*(?:\([^)]*\)[^)]*)*\))*::before$/;
	const cbiContainerSelectorRe = /(?:^|[\s>+~])\.cbi-section(?::not\([^)]*(?:\([^)]*\)[^)]*)*\))*$/;

	const hasGlobalCbiBeforeInset = cssRules.some(
		(r) => !r.media && isAbsoluteInsetZero(r.decls) && r.selectors.some((s) => cbiBeforeSelectorRe.test(s))
	);

	for (const rule of cssRules) {
		const ov = hasScrollOverflow(rule.decls);
		if (!ov) continue;
		const matchingCbiSels = rule.selectors.filter((s) => cbiContainerSelectorRe.test(s));
		if (matchingCbiSels.length === 0) continue;

		// Check if .cbi-section...::before is active in this rule's media context
		const beforeActiveHere = hasGlobalCbiBeforeInset || cssRules.some(
			(r) => r.media === rule.media && isAbsoluteInsetZero(r.decls) && r.selectors.some((s) => cbiBeforeSelectorRe.test(s))
		);
		const beforeDisabledHere = cssRules.some(
			(r) => r.media === rule.media && isDisabledPseudo(r.decls) && r.selectors.some((s) => cbiBeforeSelectorRe.test(s))
		);

		if (beforeActiveHere && !beforeDisabledHere) {
			offenders.push(
				`CE-20: "${matchingCbiSels.join(', ')}" sets ${ov} (${rule.media || 'top-level'}) while .cbi-section::before has position: absolute; inset: 0`
			);
		}
	}

	assert.deepEqual(
		offenders,
		[],
		`scrolling container(s) paired with ::before { position: absolute; inset: 0 }:\n  ${offenders.join('\n  ')}`
	);
});

check('P6.6e LuCI dark-mode #view div[style] > svg rule excludes Zora SVGs (d38c8bc)', () => {
	const matching = [];
	for (const rule of cssRules) {
		for (const sel of rule.selectors) {
			if (sel.includes('#view') && sel.includes('div[style]') && /\bsvg\b/.test(sel)) {
				matching.push(sel);
			}
		}
	}
	assert.ok(matching.length >= 4, `expected >= 4 dark-mode #view div[style] svg selectors, found ${matching.length}`);
	for (const sel of matching) {
		assert.ok(
			sel.includes(':not([id^="zora-"])') && sel.includes(':not([class*="zora-"])'),
			`selector missing Zora container exclusion: ${sel}`
		);
		assert.ok(
			/svg:not\(\[class\*="zora-"\]\)/.test(sel),
			`selector missing Zora SVG exclusion: ${sel}`
		);
	}
});

check('P6.6f data-zora-wallpaper="custom" does NOT hardcode a 404 default URL', () => {
	const customRules = cssRules.filter((r) =>
		r.selectors.some((s) => s.includes('data-zora-wallpaper="custom"'))
	);
	assert.ok(customRules.length > 0, 'no data-zora-wallpaper="custom" rules found in cascade.css');

	const hasBodyBefore = customRules.some((r) =>
		r.selectors.some((s) => s.includes('data-zora-wallpaper="custom"') && s.includes('body::before'))
	);
	assert.ok(hasBodyBefore, 'missing html[data-zora-wallpaper="custom"] body::before rule');

	for (const r of customRules) {
		for (const prop of ['background', 'background-image']) {
			const val = r.decls[prop];
			if (val) {
				assert.ok(
					!/url\(/i.test(val),
					`data-zora-wallpaper="custom" hardcodes a fallback url() in ${prop}: ${val}`
				);
			}
		}
	}
});

check('P6.6g Zero + + HTML string-concat typos across Zora JS files', () => {
	const offenders = [];
	const re = /\+\s*\+\s*(['"`])/g;
	for (const file of walkJsFiles(RESOURCES_DIR)) {
		const rel = path.relative(RESOURCES_DIR, file).replace(/\\/g, '/');
		const src = fs.readFileSync(file, 'utf8');
		let m;
		re.lastIndex = 0;
		while ((m = re.exec(src))) {
			const line = src.slice(0, m.index).split('\n').length;
			offenders.push(`${rel}:${line}`);
		}
	}
	assert.deepEqual(offenders, [], `+ + string-concat typo(s) found:\n  ${offenders.join('\n  ')}`);
});

check('P6.7a ui_controls calendar & 24h time-track math + backend HH:MM contract (<=23:59)', () => {
	const zui = createLuciSandbox().load('zora.ui_controls');
	assert.equal(zui.timeToMin('23:00'), 1380);
	assert.equal(zui.timeToMin('24:00'), 1440);
	assert.equal(zui.minToTime(1380, false), '23:00');
	assert.equal(zui.minToTime(1439, false), '23:59');
	const ov = zui.calcSpanMinutes(23 * 60, 7 * 60);
	assert.equal(ov.overnight, true);
	assert.equal(ov.mins, 8 * 60);
	const same = zui.calcSpanMinutes(19 * 60, 21 * 60 + 30);
	assert.equal(same.overnight, false);
	assert.equal(same.mins, 150);
	const fullDay = zui.calcSpanMinutes(0, 1439);
	assert.equal(fullDay.overnight, false);
	assert.equal(fullDay.mins, 1440);
	// Rendered time-track must never emit 24:00 in input values or presets (Lua backends reject h > 23)
	const html24 = zui.buildTimeTrackHtml({ start: '00:00', stop: '24:00', startId: 's1', stopId: 'e1' });
	assert.ok(!/data-tt-pre-e="24:00"/.test(html24), 'All Day preset must not emit 24:00');
	assert.ok(/data-tt-pre-e="23:59"/.test(html24), 'All Day preset must emit 23:59');
	assert.ok(/id="e1"[^>]*value="23:59"/.test(html24), 'Stop input must clamp 24:00 to 23:59');
	const cells = zui.buildMonthCells(2026, 11);
	const realDays = cells.filter((c) => !c.empty);
	assert.equal(realDays.length, 31);
	assert.equal(realDays[0].ymd, '2026-12-01');
	assert.equal(realDays[30].ymd, '2026-12-31');
	assert.equal(zui.parseYmd('2026-02-30'), null);
	assert.equal(zui.fmtYmd(zui.parseYmd('2026-12-27')), '2026-12-27');
});

check('P6.7b ui_controls log slider reaches advertised max & stepper markup is escaped', () => {
	const zui = createLuciSandbox().load('zora.ui_controls');
	const stops = [0, 5, 10, 25, 50, 100, 300, 1000, 10000];
	let prevPct = -1;
	for (const s of stops) {
		const pct = zui.valToSliderPct(s, stops);
		assert.ok(pct >= prevPct && pct >= 0 && pct <= 100, `monotonic pct failed for ${s}: ${pct}`);
		assert.equal(zui.sliderPctToVal(pct, stops), s, `exact stop round-trip failed for ${s}`);
		prevPct = pct;
	}
	assert.equal(zui.valToSliderPct(-5, stops), 0);
	assert.equal(zui.sliderPctToVal(100, stops), 10000);
	// Auto-appends max when stops end below max
	const lsHtml = zui.buildLogSliderHtml({ inputId: 'cap', label: 'Rate', value: 5000, max: 10000, stops: [0, 100, 1000], unit: 'Mbps', unitShort: 'M' });
	assert.ok(/data-ls-stops="0,100,1000,10000"/.test(lsHtml), 'buildLogSliderHtml must include max in stops');
	const stHtml = zui.buildStepperHtml({ id: 'st-1', min: 1, max: 50, step: 1, value: 10 });
	assert.ok(/id="st-1"/.test(stHtml) && /data-st-dir="-1"/.test(stHtml) && /data-st-dir="1"/.test(stHtml));
});

check('P6.7c UI modernization CSS & sysauth.ut invariants (mobile sheet, a11y, bar transition, login hooks)', () => {
	const css = fs.readFileSync(CASCADE_CSS_PATH, 'utf8');
	assert.ok(/@media \(min-width: 761px\)\s*\{\s*\.zora-range-popover/.test(css), 'desktop .zora-range-popover width must be media-scoped so mobile width:100% wins');
	assert.ok(/\.zora-bar-stack,\s*\.zora-bar-seg\s*\{\s*transition:/.test(css), 'trend bar transition must target .zora-bar-stack and .zora-bar-seg');
	assert.ok(/\.zora-evlog-latest-btn\s*\{[^}]*position:\s*absolute/.test(css), 'live log jump-to-latest button must be position:absolute inside wrap');
	assert.ok(/@media \(prefers-reduced-transparency: reduce\)[\s\S]*\.zora-login-card/.test(css), 'login card must honor prefers-reduced-transparency');
	assert.ok(/@media \(prefers-contrast: more\)[\s\S]*\.zora-login-card/.test(css), 'login card must honor prefers-contrast');
	const ut = fs.readFileSync(path.join(REPO_ROOT, 'luci-theme-zora/ucode/template/themes/zora/sysauth.ut'), 'utf8');
	assert.ok(ut.includes('name="luci_username"') && ut.includes('name="luci_password"'), 'sysauth.ut must submit luci_username/luci_password');
	assert.ok(ut.includes('auth_fields') && ut.includes('auth_message') && ut.includes('pageshow'), 'sysauth.ut must preserve auth extension hooks and bfcache pageshow reset');
	assert.ok(!ut.includes('aria-label="Toggle password visibility"'), 'sysauth.ut eye aria-label must be localized');
});

// ============================================================================
// Summary
// ============================================================================

console.log(`\n=== Result: ${totalPass} passed, ${totalFail} failed ===`);
if (totalFail > 0) {
	console.error('\nFailed properties:');
	for (const f of failures) {
		console.error(`  - ${f.name}: ${f.msg}`);
	}
	process.exit(1);
}
