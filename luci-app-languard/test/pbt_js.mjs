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

function createLuciSandbox(opts = {}) {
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
				const fn = function(...args) {
					if (opts.rpcHandlers && typeof opts.rpcHandlers[spec.method] === 'function') {
						const r = opts.rpcHandlers[spec.method](...args);
						if (r && r.__syncThenable) {
							return { then(cb) { cb(r.value); return Promise.resolve(r.value); } };
						}
						return Promise.resolve(r);
					}
					return Promise.resolve({});
				};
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

check('P6.8a Domains/Flows log links scroll with body in every state (Security pattern)', () => {
	const widgetsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/widgets.js'), 'utf8');
	assert.ok(/function cardLogLinkHtml\(subtab\)/.test(widgetsSrc), 'cardLogLinkHtml helper must exist');
	assert.ok(/data-zora-open-logs/.test(widgetsSrc), 'log links must use delegated data-zora-open-logs binding');
	assert.equal((widgetsSrc.match(/cardLogLinkHtml\('flows'\)/g) || []).length, 3, 'Flows loading/empty/normal renders must each include the log link');
	assert.equal((widgetsSrc.match(/cardLogLinkHtml\('dns'\)/g) || []).length, 3, 'Domains loading/panel/general renders must each include the log link');
	assert.ok(!widgetsSrc.includes('zora-card-foot') && !widgetsSrc.includes('zora-card-log-link'), 'old fixed card footer must be removed');
	const css = fs.readFileSync(CASCADE_CSS_PATH, 'utf8');
	assert.ok(!css.includes('.zora-card-foot') && !css.includes('.zora-card-log-link'), 'old fixed card footer CSS must be removed');
	assert.ok(/\.zora-ev-more-link\s*\{[^}]*margin-top:\s*8px/.test(css), 'log links must reuse Security .zora-ev-more-link style');
});

check('P6.8b Flows app badge is the classify/reclassify button; separate row button removed', () => {
	const widgetsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/widgets.js'), 'utf8');
	assert.ok(/zora-lf-app zora-lf-app-btn/.test(widgetsSrc), 'flow app badge must be a clickable button');
	assert.ok(/data-lf-classify="' \+ idx \+ '"[^\n]*aria-label=/.test(widgetsSrc), 'flow app button must carry data-lf-classify and aria-label');
	assert.ok(!widgetsSrc.includes('zora-ep-cls-btn'), 'separate classify button must be removed from flow rows');
	assert.ok(widgetsSrc.includes("is-unclassified") && widgetsSrc.includes('Unclassified'), 'unclassified state must be represented');
	const css = fs.readFileSync(CASCADE_CSS_PATH, 'utf8');
	assert.ok(/\.zora-lf-app-btn\s*\{[^}]*cursor:\s*pointer/.test(css), 'app button needs pointer cursor');
	assert.ok(/\.zora-lf-app-btn:focus-visible\s*\{/.test(css), 'app button needs theme focus-visible ring');
	assert.ok(/@media \(hover: hover\) and \(pointer: fine\)\s*\{[\s\S]*?\.zora-lf-app-btn:hover/.test(css), 'app button needs pointer-fine hover style');
});

check('P6.9a Space-saving UI: History/Security/Domains/Topology/Real-Time', () => {
	const overviewSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'view/zora/overview.js'), 'utf8');
	const widgetsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/widgets.js'), 'utf8');
	const proxySrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/proxy_map.js'), 'utf8');
	const liveSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/live_chart.js'), 'utf8');
	const css = fs.readFileSync(CASCADE_CSS_PATH, 'utf8');
	assert.ok(overviewSrc.includes('/* space #1:'), '#1 marker missing');
	assert.ok(overviewSrc.includes('/* space #2:'), '#2 marker missing');
	assert.ok(widgetsSrc.includes('/* space #5:'), '#5 marker missing');
	assert.ok(proxySrc.includes('/* space #6:'), '#6 marker missing');
	assert.ok(liveSrc.includes('/* space #8:'), '#8 marker missing');
	// #1 History: compact KPI row omitted at normal heights, summary in header
	assert.ok(overviewSrc.includes("'id': 'zora-tr-head-summary'"), 'History header summary missing');
	assert.ok(/var compactKpi = !\(cfg\.h >= 3 \|\| cfg\.w >= 8\)/.test(overviewSrc), 'History compact threshold missing');
	assert.ok(overviewSrc.includes('var kpiHtml = compactKpi ?'), 'History KPI row must be conditional');
	assert.ok(/\.zora-tr-head-summary\s*\{/.test(css), 'History header summary CSS missing');
	// #2 Security: compact healthy banner, full on anomaly, duplicate summaries removed
	assert.ok(/var healExpanded = mismatch \|\| !realipOk \|\| fail24h > 0/.test(overviewSrc), 'Security compact/anomaly condition missing');
	assert.ok(overviewSrc.includes("(healExpanded ? healMetaHtml : '')"), 'Security meta must collapse when healthy');
	assert.ok(!overviewSrc.includes('zora-ev-summary'), 'Security duplicate summary rows must be removed');
	assert.ok(overviewSrc.includes('data-ev-open-logs') && overviewSrc.includes('data-ev-open-ips'), 'Security actions must remain available');
	assert.ok(/\.zora-heal-banner\.is-compact|#zora-sunburst-heal\.is-compact/.test(css), 'Security compact banner CSS missing');
	// #5 Domains: health pill in header, body status strip removed, suffix hint tooltip
	assert.ok(widgetsSrc.includes("id: 'zora-dr-health-pill'") && widgetsSrc.includes("'class': 'zora-card-status', id: 'zora-dr-health-pill'"), 'Domains header health status must use .zora-card-status');
	assert.ok(!widgetsSrc.includes('class="zora-dr-health tabular"'), 'Domains body health strip must be removed');
	assert.ok(/zora-dr-meta-hint" title=/.test(widgetsSrc), 'Domains suffix hint must move to tooltip');
	assert.ok(!/\.zora-dr-health-pill\s*\{/.test(css) && /#zora-dr-health-pill\s*\{/.test(css), 'Domains health pill box CSS must be replaced by id layout only');
	// #6 Topology: chips row gone; Proxy Egress / Direct pills open the right-side drawer
	assert.ok(!proxySrc.includes('zora-pm-chips') && !proxySrc.includes('showChips'), 'Topology layout-shifting chips row must be removed');
	assert.ok(proxySrc.includes('data-pm-open-kind="egress" data-pm-open-key=""') && proxySrc.includes('data-pm-open-kind="direct" data-pm-open-key=""'), 'Topology egress/direct pills must open drawer');
	assert.ok(!proxySrc.includes('zora-pm-popover') && !/\.zora-pm-popover/.test(css), 'Topology floating popover must be removed');
	// #8 Real-Time: custom range capsule overlays chart stage
	assert.ok(liveSrc.includes("E('div', { 'class': 'bento-body', id: 'zora-live-chart-body' }, [customBar])"), 'Real-Time custom bar must mount inside chart body/stage');
	assert.ok(liveSrc.includes('newStage.appendChild(keepCustomBar)'), 'Real-Time custom bar must survive skeleton rebuilds');
	assert.ok(liveSrc.includes("e.target.closest('.zora-lc-custom-bar')"), 'Real-Time stage handlers must ignore custom capsule clicks');
	assert.ok(/\.zora-lc-custom-bar\s*\{[^}]*position:\s*absolute/.test(css), 'Real-Time custom bar must be an absolute overlay');
});

check('P6.9b Space-saving UI: Curfew/QoS/Flows overflow menu', () => {
	const overviewSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'view/zora/overview.js'), 'utf8');
	const widgetsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/widgets.js'), 'utf8');
	const css = fs.readFileSync(CASCADE_CSS_PATH, 'utf8');
	// #11 Curfew: compact edit icon, quiet status text, no colored pill stack
	assert.ok(widgetsSrc.includes('/* space #11:'), '#11 marker missing');
	assert.ok(widgetsSrc.includes('zora-gc-edit-btn') && widgetsSrc.includes('SVG_PENCIL'), 'Curfew edit icon missing');
	assert.ok(!widgetsSrc.includes('zora-gc-curfew-lbl'), 'Curfew redundant Control label must be removed');
	assert.ok(!widgetsSrc.includes('scopePill + statusBadge') && !widgetsSrc.includes('zora-gc-scope'), 'Curfew colored scope/status pill stack must be removed');
	assert.ok(widgetsSrc.includes('zora-gc-block-dot') && widgetsSrc.includes('zora-gc-sub'), 'Curfew quiet blocked dot + muted subline missing');
	assert.ok(/\.zora-gc-edit-btn/.test(css), 'Curfew edit icon CSS missing');
	// #12 QoS: DSCP strip removed, direct rules & app blocks collapsible
	assert.ok(overviewSrc.includes('/* space #12:'), '#12 marker missing');
	assert.ok(!overviewSrc.includes('zora-qos-dscp-strip'), 'QoS DSCP strip must be removed');
	assert.ok(overviewSrc.includes('<details class="zora-qos-fold"') && overviewSrc.includes('data-qos-fold="rules"') && overviewSrc.includes('data-qos-fold="blocks"'), 'QoS collapsible sections missing');
	assert.ok(/\.zora-qos-fold\s*\{/.test(css), 'QoS fold CSS missing');
	// #13 Flows: overflow menu removed -> compact native icon row actions + callbacks preserved
	assert.ok(widgetsSrc.includes('/* space #13:'), '#13 marker missing');
	assert.ok(!widgetsSrc.includes('zora-lf-more-btn') && !widgetsSrc.includes('zora-lf-menu'), 'Flows overflow menu markup must be removed');
	assert.ok(!widgetsSrc.includes('openFlowMenu') && !widgetsSrc.includes('closeFlowMenu') && !widgetsSrc.includes('_lfMenuOpen'), 'Flows overflow menu state/methods must be removed');
	assert.ok(widgetsSrc.includes('data-lf-blockdom') && widgetsSrc.includes('data-lf-blockip'), 'Flows block callbacks must remain');
	assert.ok(widgetsSrc.includes('data-lf-classify'), 'Flows app-badge classify trigger must remain');
	assert.ok(!/\.zora-lf-menu\s*\{/.test(css) && !/\.zora-lf-more-btn/.test(css), 'Flows overflow menu CSS must be removed');
});

check('P6.10a No undefined Ltxt() helper calls in standalone widget modules', () => {
	for (const rel of ['zora/widgets.js', 'zora/live_chart.js', 'zora/proxy_map.js']) {
		const src = fs.readFileSync(path.join(RESOURCES_DIR, rel), 'utf8');
		assert.ok(!/\bLtxt\s*\(/.test(src), `${rel} must use L()/zi18n, not undefined Ltxt()`);
	}
	const widgetsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/widgets.js'), 'utf8');
	assert.ok(/\bfunction L\(zh, en\)/.test(widgetsSrc), 'widgets.js must define L(zh, en)');
	assert.ok(!/[^a-zA-Z0-9_$.](?:setTextIf|setTitleIf|setAttrIf|setStyleIf)\s*\(/.test(widgetsSrc), 'widgets.js must call dom.setTextIf/setTitleIf/setAttrIf/setStyleIf, not bare undefined helpers');
});

check('P6.10d Gateway 4 action buttons use strict 1-row 4-column grid with compact spacing', () => {
	const overviewSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'view/zora/overview.js'), 'utf8');
	const css = fs.readFileSync(CASCADE_CSS_PATH, 'utf8');
	assert.ok(overviewSrc.includes("E('div', { 'class': 'orb-quick-row' }, ["), 'Gateway quick row container missing');
	for (const act of ['ipv6', 'panic', 'sync', 'adblock']) {
		assert.ok(overviewSrc.includes(`data-orb-act="${act}"`) || overviewSrc.includes(`'data-orb-act': '${act}'`), `Gateway button ${act} missing`);
	}
	assert.ok(/\.orb-quick-row\s*\{[^}]*display:\s*grid/.test(css), 'Gateway action row must be CSS grid');
	assert.ok(/\.orb-quick-row\s*\{[^}]*grid-template-columns:\s*repeat\(4,\s*minmax\(0,\s*1fr\)\)/.test(css), 'Gateway action grid must be 4 equal columns');
	assert.ok(/\.orb-quick-row\s*\{[^}]*gap:\s*6px/.test(css), 'Gateway action grid gap must be 6px');
	assert.ok(/\.orb-quick-row \.orb-action-pill\s*\{[^}]*min-width:\s*0/.test(css), 'Gateway buttons must allow shrink');
	assert.ok(/\.orb-quick-row \.orb-action-pill\s*\{[^}]*text-overflow:\s*ellipsis/.test(css), 'Gateway button labels must ellipsize');
	assert.ok(/\.orb-quick-row \.orb-action-pill\s*\{[^}]*white-space:\s*nowrap/.test(css), 'Gateway buttons must stay on one line');
	assert.ok(/\.bento-widget-orb:not\(\.bento-h-1\) \.orb-net-row\s*\{[^}]*min-height:\s*26px/.test(css), 'Gateway h=2 net rows must be compacted to avoid body scroll');
});

check('P6.10e Apps device mode #10A uses inline micro app icons instead of second-row wide chips', () => {
	const overviewSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'view/zora/overview.js'), 'utf8');
	const css = fs.readFileSync(CASCADE_CSS_PATH, 'utf8');
	assert.ok(overviewSrc.includes('/* space #10A:'), '#10A marker missing');
	assert.ok(overviewSrc.includes('zora-apps-inline-icons') && overviewSrc.includes('zora-apps-inline-ico'), 'inline app icon strip missing');
	assert.ok(overviewSrc.includes('zora-app-bottom') && overviewSrc.includes("(dDirHtml || appIconsHtml) ? ('<div class=\"zora-app-bottom\">'"), 'icons must sit on the bottom meta/direction line');
	const appTopLine = overviewSrc.split('\n').find((l) => l.includes('class="zora-app-top"'));
	assert.ok(appTopLine && !appTopLine.includes('appIconsHtml'), 'icons must not remain in the top row');
	assert.ok(overviewSrc.includes("zicons.appBadgeHTML(rawApp, ap.class || '', 16, 'is-micro')"), 'inline icons must use existing 16px micro app badges');
	assert.ok(overviewSrc.includes('role="img" title="\' + esc(appTip) + \'" aria-label="\' + esc(appAria) + \'"'), 'icon strip needs full title tooltip and aria-label');
	assert.ok(overviewSrc.includes('appTotal > 3') && overviewSrc.includes('zora-apps-more-pill'), 'overflow +N pill missing for >3 apps');
	assert.ok(!overviewSrc.includes("hRow('zora-apps-chips'") && !overviewSrc.includes('class="zora-apps-chip"'), 'second-row wide app chips must be removed');
	assert.ok(/\.zora-app-bottom\s*\{[^}]*display:\s*flex/.test(css), 'bottom meta row CSS missing');
	assert.ok(/\.zora-apps-inline-icons\s*\{[^}]*margin-left:\s*auto/.test(css) && /\.zora-apps-inline-ico\s*\{/.test(css) && /\.zora-apps-more-pill\s*\{/.test(css), 'right-aligned inline app icon CSS missing');
	assert.ok(!/\.zora-apps-chips\s*\{/.test(css) && !/\.zora-apps-chip\s*\{/.test(css), 'old wide app chips CSS must be removed');
});

check('P6.10c DNS/Flows log links sit at end of single .bento-body scroller (no nested list scroll)', () => {
	const widgetsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/widgets.js'), 'utf8');
	const overviewSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'view/zora/overview.js'), 'utf8');
	const css = fs.readFileSync(CASCADE_CSS_PATH, 'utf8');
	assert.ok(/E\('div', \{ 'class': 'bento-body', id: bodyId \}\)/.test(widgetsSrc), 'widget shell body must be the single .bento-body scroller');
	assert.ok(widgetsSrc.includes("}).join('') + '</div>' + cardLogLinkHtml('flows');"), 'Flows log link must follow .zora-lf-list inside #zora-lf-body');
	assert.ok(widgetsSrc.includes("return bodyHtml + cardLogLinkHtml('dns');"), 'Domains samples/general log link must follow body content');
	assert.ok(/return metaHtml \+ trendHtml \+ listHtml[\s\S]*?\+ cardLogLinkHtml\('dns'\);/.test(widgetsSrc), 'Domains hits log link must follow panel content');
	assert.ok(/E\('div', \{ 'class': 'bento-body', 'id': 'zora-events-stack' \}\)/.test(overviewSrc), 'Security stack must share the same .bento-body scroller');
	assert.ok(/\.bento-body\s*\{[^}]*overflow-y:\s*auto/.test(css), '.bento-body must be the scrolling container');
	assert.ok(/#zora-dr-panel,\s*\.zora-dr-list,\s*\.zora-lf-list\s*\{[^}]*overflow:\s*visible/.test(css), 'DNS/Flows lists must not be nested scroll containers');
	assert.ok(!/\.(zora-dr-list|zora-lf-list)\s*\{[^}]*overflow(?:-y)?:\s*(auto|scroll)/.test(css), 'DNS/Flows lists must not define internal scrolling');
	assert.ok(!/#zora-dr-panel\s*\{[^}]*overflow(?:-y)?:\s*(auto|scroll)/.test(css), '#zora-dr-panel must not define internal scrolling');
});

check('P6.11a Polling cadence tiers/defaults and capability-gated 1s sampling are in lockstep', () => {
	const cases = [
		{ key: 'zora_slow_poll_sec', get: zrpc.getSlowPollIntervalSec, set: zrpc.setSlowPollIntervalSec, tiers: [5, 15, 30], def: 15, legacy: 10 },
		{ key: 'zora_dns_poll_sec', get: zrpc.getDnsPollSec, set: zrpc.setDnsPollSec, tiers: [0, 1, 3, 10], def: 3, legacy: 5 },
		{ key: 'zora_history_poll_sec', get: zrpc.getHistoryPollSec, set: zrpc.setHistoryPollSec, tiers: [5, 15, 30], def: 15, legacy: 60 },
		{ key: 'zora_site_probe_sec', get: zrpc.getSiteProbeSec, set: zrpc.setSiteProbeSec, tiers: [0, 15, 30, 60], def: 30, legacy: 120 },
		{ key: 'zora_evlog_poll_sec', get: zrpc.getEvlogPollSec, set: zrpc.setEvlogPollSec, tiers: [1, 3, 10], def: 3, legacy: 5 }
	];
	for (const c of cases) {
		sandbox.storageMap.delete(c.key);
		assert.equal(c.get(), c.def, `${c.key} default must be ${c.def}`);
		for (const t of c.tiers) {
			sandbox.storageMap.delete(c.key);
			assert.equal(c.set(t, true), t, `${c.key} setter must accept ${t}`);
			assert.equal(sandbox.storageMap.get(c.key), String(t), `${c.key} setter must persist ${t}`);
			assert.equal(c.get(), t, `${c.key} getter must read ${t}`);
		}
		assert.equal(c.set(999, true), c.def, `${c.key} invalid setter must fall back to ${c.def}`);
		assert.equal(sandbox.storageMap.get(c.key), String(c.def), `${c.key} invalid setter must persist default`);
		sandbox.storageMap.set(c.key, String(c.legacy));
		assert.equal(c.get(), c.def, `${c.key} legacy value ${c.legacy} must coerce to ${c.def}`);
		assert.equal(sandbox.storageMap.get(c.key), String(c.def), `${c.key} legacy value must be rewritten to ${c.def}`);
		sandbox.storageMap.delete(c.key);
	}

	// Real-time poll cadence: [1,2,5,10] with default 2s; 1s is only truthful on v4 zorad.
	const pollKey = 'zora_poll_sec';
	sandbox.storageMap.delete(pollKey);
	zrpc.setLive1sSupport(false);
	assert.equal(zrpc.supports1sSampling(), false, '1s support must default off until capabilities confirm it');
	assert.equal(zrpc.getPollIntervalSec(), 2, 'poll_sec default must be 2s');
	assert.equal(zrpc.setPollIntervalSec(1, true), 2, 'v3/unsupported backend must degrade 1s to 2s');
	assert.equal(sandbox.storageMap.get(pollKey), '2', 'unsupported 1s must persist 2s');
	zrpc.setLive1sSupport(true);
	assert.equal(zrpc.supports1sSampling(), true, 'v4 capability must enable 1s sampling');
	for (const t of [1, 2, 5, 10]) {
		sandbox.storageMap.delete(pollKey);
		assert.equal(zrpc.setPollIntervalSec(t, true), t, `poll_sec setter must accept ${t} when 1s is supported`);
		assert.equal(sandbox.storageMap.get(pollKey), String(t), `poll_sec setter must persist ${t}`);
		assert.equal(zrpc.getPollIntervalSec(), t, `poll_sec getter must read ${t}`);
	}
	assert.equal(zrpc.setPollIntervalSec(999, true), 2, 'invalid poll_sec must fall back to 2s');
	sandbox.storageMap.set(pollKey, '1');
	zrpc.setLive1sSupport(false);
	assert.equal(zrpc.getPollIntervalSec(), 2, 'v3 capability confirmation degrades stored 1s to 2s');
	assert.equal(sandbox.storageMap.get(pollKey), '2', 'v3 confirmation rewrites stored 1s to 2s');
	zrpc.setLive1sSupport(true);
	sandbox.storageMap.set(pollKey, '1');
	assert.equal(zrpc.getPollIntervalSec(), 1, 'stored 1s is effective when v4 capability is confirmed');
	sandbox.storageMap.delete(pollKey);

	const overviewSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'view/zora/overview.js'), 'utf8');
	const rpcSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/rpc.js'), 'utf8');
	const settingsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings.js'), 'utf8');
	const menuSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'menu-zora.js'), 'utf8');
	const i18nSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/i18n.js'), 'utf8');
	assert.ok(rpcSrc.includes("'want_1s'") && rpcSrc.includes('setLive1sSupport'), 'rpc.js must expose v4 want_1s demand and capability gate');
	assert.ok(overviewSrc.includes('supports_1s_sampling') && overviewSrc.includes('wants1sSampling') && overviewSrc.includes('want_1s'), 'overview.js must gate 1s demand on capabilities');
	assert.ok(settingsSrc.includes('pollTiers') && settingsSrc.includes("studio.poll_hint"), 'settings.js must gate 1s option and show honest hint');
	assert.ok(menuSrc.includes("['1', '1s']") && menuSrc.includes('applyLive1sSupportUI'), 'menu-zora.js must expose gated 1s option');
	assert.ok(i18nSrc.includes('1 秒仅在有活跃页面订阅时按需采样，后台空闲自动回落 2 秒；v3 模式固定 2 秒'), 'i18n.js must carry honest zh poll hint');
	assert.ok(/getSlowPollMs: function\(\) \{ return Math\.max\(5, Number\(this\.slowPollSec\) \|\| 15\) \* 1000; \}/.test(overviewSrc), 'slow poll floor must allow 5s and default to 15s');
	assert.ok(!/Math\.max\(10, Number\(this\.slowPollSec\)/.test(overviewSrc), 'old 10s slow poll floor must be removed');
});

check('P6.11b Clients total live speed sits right-aligned on bottom split row; header capsule stays iface+mode', () => {
	const overviewSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'view/zora/overview.js'), 'utf8');
	const css = fs.readFileSync(CASCADE_CSS_PATH, 'utf8');
	const capStart = overviewSrc.indexOf("'id': 'zora-wan-meta'");
	assert.ok(capStart > 0, 'Clients header capsule missing');
	const capChunk = overviewSrc.slice(capStart, capStart + 700);
	assert.ok(capChunk.includes("'id': 'zora-wan-iface'") && capChunk.includes("'id': 'zora-wan-mode'"), 'header capsule must keep iface + mode');
	assert.ok(!capChunk.includes('zora-wan-dn') && !capChunk.includes('zora-wan-up') && !capChunk.includes('wan-metric') && !capChunk.includes('zora-wan-if-sep'), 'header capsule must not contain speed spans or extra separator');
	assert.ok(/split-metrics split-metrics-bottom[^\n]*split-metric-group/.test(overviewSrc), 'bottom split row must contain cumulative byte group');
	assert.ok(/split-live-speed[^\n]*id="zora-wan-dn"[^\n]*id="zora-wan-up"/.test(overviewSrc), 'bottom split row must contain live speed ids right side');
	assert.ok(overviewSrc.includes("wanDn: splitEl.querySelector('#zora-wan-dn')") && overviewSrc.includes("wanUp: splitEl.querySelector('#zora-wan-up')"), 'split refs must capture live speed nodes across rebuilds');
	assert.ok(/if \(sr\.wanDn\) tweenNum\(this\._tweens, 'wan-dn', sr\.wanDn/.test(overviewSrc), 'live download speed must update after split rebuild');
	assert.ok(/if \(sr\.wanUp\) tweenNum\(this\._tweens, 'wan-up', sr\.wanUp/.test(overviewSrc), 'live upload speed must update after split rebuild');
	assert.ok(/\.split-metrics-bottom\s*\{/.test(css) && /\.split-live-speed\s*\{[^}]*margin-left:\s*auto/.test(css), 'bottom live speed must be right-aligned CSS');
	assert.ok(!overviewSrc.includes('zora-wan-if-sep') && !css.includes('zora-wan-if-sep'), 'extra header separator must be removed');
});

check('P6.12 AutoDirect UX copy is plain-language and preserves IDs/RPC actions', () => {
	const widgetsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/widgets.js'), 'utf8');
	const i18nSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/i18n.js'), 'utf8');
	const settingsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings.js'), 'utf8');
	const css = fs.readFileSync(CASCADE_CSS_PATH, 'utf8');
	assert.ok(i18nSrc.includes("'card.autodirect.title': ['自动直连', 'Auto-Direct']"), 'card title must be 自动直连 / Auto-Direct');
	assert.ok(i18nSrc.includes("'card.autodirect.badge': ['自动直连', 'Auto-Direct']"), 'card badge must be 自动直连 / Auto-Direct');
	assert.ok(i18nSrc.includes('自动检测掉入兜底代理的域名，可直连的切到直连'), 'card desc explanation missing');
	assert.ok(widgetsSrc.includes('自动检测掉入兜底代理的域名，可直连的切到直连') && widgetsSrc.includes('Patrols fallback-proxied domains and routes reachable ones direct'), 'card hint/tooltip missing');
	for (const label of ['新发现', '待测速', '已直连', '上次检查', '直连测试', '加入直连', '保持代理', '模拟检测结果', '待测速名单', '上次无新发现域名，规则未变动', '暂无待检测的兜底域名']) {
		assert.ok(widgetsSrc.includes(label), `AutoDirect copy missing: ${label}`);
	}
	for (const tip of ['最近掉入兜底代理、尚未处理的域名', '下次巡检优先检测直连可达性', '已同步到 Honk 直连分组的域名', '立即临时直连测试该域名，不修改当前规则', '保持代理，自动移出队列并加入排除名单', '仅预览检测结果，不修改规则']) {
		assert.ok(widgetsSrc.includes(tip), `AutoDirect tooltip missing: ${tip}`);
	}
	assert.ok(widgetsSrc.includes('Preview Result') && widgetsSrc.includes('Direct Test') && widgetsSrc.includes('Add Direct') && widgetsSrc.includes('Keep Proxy') && widgetsSrc.includes('Testing…') && widgetsSrc.includes('runs in a row'), 'AutoDirect English labels missing');
	for (const oldCopy of ['待审兜底', '优先队列', '已晋升直连', '上次运行', '优先直连', '取消优先', '试运行输出', 'Dry Run Output', '优先探测白名单', '昨晚无新增候选', '当前暂无落入 Final 兜底组', 'Prioritize', 'Unprioritize', 'Queue Test', '加入测速']) {
		assert.ok(!widgetsSrc.includes(oldCopy), `old AutoDirect jargon still present in widgets.js: ${oldCopy}`);
	}
	assert.ok(!/昨晚|连续[^'"\n]{0,12}晚|\bnights\b/.test(widgetsSrc), 'AutoDirect 晚/nights copy must be replaced with 次/runs');
	assert.ok(!settingsSrc.includes('nights') && !/连续[^'"\n]{0,12}晚/.test(settingsSrc), 'Settings AutoDirect 晚/nights copy must be replaced with 次/runs');
	assert.ok(widgetsSrc.includes("'（连续 ' + consec + ' 次）'") && widgetsSrc.includes('runs in a row'), 'AutoDirect failure streak copy must use 次/runs');
	assert.ok(settingsSrc.includes("L('（连续 ' + consec + ' 次）', ' (' + consec + ' runs in a row)')"), 'Settings failure streak copy must use 次/runs');
	// Probe state machine: per-domain state, explicit Direct Test -> Add Direct / Keep Proxy.
	assert.ok(widgetsSrc.includes('self._adProbeState') && widgetsSrc.includes("state: 'probing'") && widgetsSrc.includes('res.probe && typeof res.probe === \'object\'') && widgetsSrc.includes("var ok = !!(p && p.ok === true);"), 'AutoDirect probe state machine must unwrap res.probe');
	assert.ok(widgetsSrc.includes('TLS 已通 · ') && widgetsSrc.includes('data-ad-route-menu="1"') && widgetsSrc.includes("_openAdRouteMenu") && widgetsSrc.includes("callAutoDirectAct('route_to'"), 'AutoDirect fail state must distinguish TLS OK without HTTP and provide policy group routing menu');
	for (const field of ['tls_s:', 'code:', 'host:', 'grade:', 'rule:', 'error:']) {
		assert.ok(widgetsSrc.includes(field), `AutoDirect probe state field missing: ${field}`);
	}
	assert.ok(widgetsSrc.includes("callAutoDirectAct('probe_one'") && widgetsSrc.includes("callAutoDirectAct('add_member'"), 'AutoDirect probe/add RPC actions missing');
	assert.ok(widgetsSrc.includes('zora-ad-probe-res') && widgetsSrc.includes('data-ad-act="probe_one"') && widgetsSrc.includes('data-ad-act="add_member"') && widgetsSrc.includes('data-ad-act="ignore"'), 'AutoDirect probe/add/ignore row actions missing');
	assert.ok(widgetsSrc.includes('delete self._adProbeState[tgt]') && widgetsSrc.includes('zora-ad-pri-wrap'), 'AutoDirect probe cleanup or priority section missing');
	assert.ok(widgetsSrc.includes('renderAdRow') && widgetsSrc.includes('zora-ad-sec-head') && !widgetsSrc.includes('zora-ad-pri-list') && !widgetsSrc.includes('<details class="zora-ad-pri-box') && !widgetsSrc.includes('zora-ad-chip'), 'AutoDirect priority queue must reuse peer .zora-ad-list with no nested scroll or X-chips');
	assert.ok(!/\.zora-ad-pri-wrap\s*\{[^}]*overflow-y:\s*auto/.test(css) && !/\.zora-ad-pri-wrap\s*\{[^}]*max-height:/.test(css), 'cascade.css must not give .zora-ad-pri-wrap nested scroll or max-height');
	assert.ok(widgetsSrc.includes('priorities.slice(0, 70).map(function(p) { return p + \'~\' + probeSigFor(p); })'), 'adSig must hash priority row probe state');
	assert.ok(settingsSrc.includes("L('自动直连', 'Auto-Direct')") && settingsSrc.includes('自动检测掉入兜底代理的域名，可直连的切到直连'), 'Settings AutoDirect title/desc must match plain wording');
	assert.ok(settingsSrc.includes("L('模拟检测', 'Preview')") && settingsSrc.includes('仅预览检测结果，不修改规则'), 'Settings preview button/tooltip missing');
	assert.ok(settingsSrc.includes("L('上次检查', 'Checked')") && settingsSrc.includes('已直连 '), 'Settings checked/direct summary missing');
	// Preserve IDs, data-ad-act values and RPC action names.
	for (const id of ["id: 'zora-ad-toggle'", "id: 'zora-ad-dryrun'", "id: 'zora-ad-settings'", "id: 'zora-ad-mode'", "id: 'zora-ad-fail-dot'", "id: 'zora-ad-hint'"]) {
		assert.ok(widgetsSrc.includes(id), `AutoDirect widget id changed/missing: ${id}`);
	}
	for (const id of ['id="zora-ad-set-en"', 'id="zora-ad-set-dry"', 'id="zora-ad-set-run"', 'id="zora-ad-set-save"']) {
		assert.ok(settingsSrc.includes(id), `AutoDirect settings id changed/missing: ${id}`);
	}
	assert.ok(widgetsSrc.includes("act === 'unprioritize'"), 'legacy priority remove handler toast kept for backwards compat');
	for (const act of ["callAutoDirectAct('set_enabled'", "callAutoDirectAct('set_config'", "callAutoDirectAct('dry_run'", "callAutoDirectAct('run'"]) {
		assert.ok(settingsSrc.includes(act), `AutoDirect RPC action changed/missing: ${act}`);
	}
});

check('P6.13 Full error visibility: AutoDirect banner, Feeds inline error, wrapping error toasts', () => {
	const widgetsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/widgets.js'), 'utf8');
	const settingsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings.js'), 'utf8');
	const menuSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'menu-zora.js'), 'utf8');
	const css = fs.readFileSync(CASCADE_CSS_PATH, 'utf8');
	// AutoDirect: any non-empty last_run.error triggers banner, not only status == failed.
	assert.ok(/errMsg = String\(lastRun\.error \|\| ''\), hasErr = errMsg\.trim\(\)\.length > 0, failing = \(lastRun\.status === 'failed'\) \|\| hasErr/.test(widgetsSrc), 'AutoDirect error banner must trigger on any non-empty error');
	assert.ok(/if \(failing\) \{[\s\S]*?esc\(errMsg\)/.test(widgetsSrc), 'AutoDirect banner must render full escaped error message');
	assert.ok(/\.zora-ad-fail-banner\s*\{[^}]*flex-direction:\s*column/.test(css), 'AutoDirect banner must stack error below heading');
	assert.ok(/\.zora-ad-fail-banner \.mono\s*\{[^}]*white-space:\s*pre-wrap[^}]*overflow-wrap:\s*anywhere/.test(css), 'AutoDirect error text must wrap fully');
	// Feeds: inline full error string with safe escape and muted danger styling.
	assert.ok(settingsSrc.includes('zora-feed-error') && settingsSrc.includes('esc(String(f.last_error))'), 'Feeds must render full escaped inline error');
	assert.ok(/\.zora-feed-error\s*\{[^}]*color:\s*var\(--danger\)[^}]*overflow-wrap:\s*anywhere/.test(css), 'Feeds error must use muted danger token and wrap');
	// Toast: danger tone gets class, message wraps up to 3 lines with ellipsis + click-to-copy.
	assert.ok(menuSrc.includes("tone === 'danger' ? ' is-danger' : ''"), 'showToast must apply is-danger class for danger tone');
	assert.ok(/\.zora-toast\.is-danger \.zora-toast-msg[\s\S]*?-webkit-line-clamp:\s*3/.test(css), 'danger toast message must wrap up to 3 lines');
	assert.ok(/\.zora-toast\.is-danger \.zora-toast-msg[^{]*\{[^}]*text-overflow:\s*ellipsis/.test(css), 'danger toast keeps 3-line clamp with ellipsis affordance');
});

check('P6.14 Curfew UI polish: fixed-height schedule button, locked popover edge, distinct perm/release buttons', () => {
	const widgetsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/widgets.js'), 'utf8');
	const css = fs.readFileSync(CASCADE_CSS_PATH, 'utf8');
	// 1) No dynamic schedule-tags row; count lives inside the trigger button; full names+state in tooltip.
	assert.ok(!widgetsSrc.includes('zora-gc-sched-tags'), 'dynamic .zora-gc-sched-tags row must be removed from widgets.js');
	assert.ok(!widgetsSrc.includes('schedTagsHtml'), 'dynamic schedule tags markup must be removed');
	assert.ok(!css.includes('.zora-gc-sched-tags') && !css.includes('.zora-gc-sched-tag '), 'unused schedule-tags CSS must be removed');
	assert.ok(/var schedCount = gs\.boundProfiles\.length;/.test(widgetsSrc), 'schedule trigger count must use boundProfiles.length');
	assert.ok(widgetsSrc.includes("esc(L('断网 ▾', 'Block ▾'))"), 'schedule trigger label must be compact Block ▾');
	assert.ok(widgetsSrc.includes("L('已绑定定时策略: ', 'Bound schedules: ')") && widgetsSrc.includes('r.active ? L(') && widgetsSrc.includes("'（生效中）'") && widgetsSrc.includes("'（未生效）'"), 'button tooltip must list full bound schedule names with active state');
	assert.ok(widgetsSrc.includes("esc(boundScheduleTip)"), 'bound schedule tooltip must be escaped into the trigger title');
	assert.ok(widgetsSrc.includes('var optName = stripEmoji(r.name) || metaTxt;') && widgetsSrc.includes("var optTip = optName + ' · ' + stateTxt"), 'popover items must expose full name + active state in title');
	// 2) Popover placement locked to initial edge, re-synced after updates, scroll/resize rAF-coalesced and cleaned up.
	assert.ok(widgetsSrc.includes('var placement = null;'), 'popover placement lock variable missing');
	assert.ok(widgetsSrc.includes("placement = (!fitsBelow && fitsAbove) ? 'top' : 'bottom';"), 'initial popover edge must be decided once from fit');
	assert.ok(widgetsSrc.includes("var openAbove = placement === 'top';"), 'repositioning must reuse the locked edge, not flip across the button');
	assert.ok(!/flipped\s*=/.test(widgetsSrc), 'old per-call flip logic must be removed');
	assert.ok(/self\.updateGroupsCurfew\(\);[\s\S]{0,180}?positionMenu\(\)/.test(widgetsSrc), 'checkbox handler must re-sync positionMenu after updateGroupsCurfew');
	assert.ok(/renderMenu\(false\); self\.updateGroupsCurfew\(\);[\s\S]{0,220}?positionMenu\(\);/.test(widgetsSrc), 'async schedule render must re-sync positionMenu after updateGroupsCurfew');
	assert.ok(widgetsSrc.includes("window.addEventListener('scroll', onScroll, { capture: true, passive: true });"), 'scroll capture listener must be passive');
	assert.ok(widgetsSrc.includes("window.addEventListener('resize', onResize, { passive: true });"), 'resize listener must be passive');
	assert.ok(widgetsSrc.includes('requestAnimationFrame(function()') && widgetsSrc.includes('cancelAnimationFrame(rafId)'), 'scroll/resize repositioning must coalesce with rAF and cancel on cleanup');
	assert.ok(/window\.removeEventListener\('scroll', onScroll, true\);\s*window\.removeEventListener\('resize', onResize\);/.test(widgetsSrc), '_schedMenuCleanup must remove scroll and resize listeners');
	assert.ok(widgetsSrc.includes('var schedulePosition = function()') && widgetsSrc.includes('schedulePosition();'), 'scroll/resize handlers must schedule repositioning');
	// 3) Permanent block lives inside popover; release is standard btn-ghost row button with semantic tints.
	assert.ok(widgetsSrc.includes('zora-gc-sched-perm zora-gc-perm-btn is-danger-txt') && widgetsSrc.includes('data-gc-mins="0"') && widgetsSrc.includes('data-gc-perm-forever="1"'), 'Forever item must live inside schedule popover with danger tint');
	assert.ok(widgetsSrc.includes('class="btn-ghost is-xs zora-gc-rel-btn is-ok-txt"'), 'Release button must use standard btn-ghost row button with ok tint');
	assert.ok(!widgetsSrc.includes('class="btn-ghost is-xs zora-gc-perm-btn is-danger-txt"'), 'Standalone row-level Forever button must be removed');
	assert.ok(!widgetsSrc.includes('class="micro-pill is-xs zora-gc-perm-btn"') && !widgetsSrc.includes('class="micro-pill is-xs zora-gc-rel-btn"'), 'Curfew perm/release must not use flashy custom micro-pill styling');
	assert.ok(/\.zora-gc-sched-perm\s*\{[^}]*color:\s*var\(--danger\)/.test(css), 'perm item CSS must use danger text tint');
	assert.ok(/\.zora-gc-controls \.btn-ghost\.zora-gc-rel-btn\.is-ok-txt\s*\{[^}]*color:\s*var\(--ok\)/.test(css), 'release button CSS must use ok text tint');
	assert.ok(/html\[data-zora-mode="dark"[\s\S]*?\.zora-gc-sched-perm\s*\{[^}]*color:\s*#FCA5A5/.test(css), 'perm item needs dark-theme token override');
	assert.ok(/html\[data-zora-mode="dark"[\s\S]*?\.zora-gc-controls \.btn-ghost\.zora-gc-rel-btn\.is-ok-txt/.test(css), 'release button needs dark-theme token override');
	assert.ok(/\.zora-gc-sched-perm:hover:not\(\[disabled\]\)\s*\{[^}]*var\(--danger-soft\)/.test(css), 'perm item hover state missing');
	assert.ok(/\.zora-gc-controls \.btn-ghost\.zora-gc-rel-btn\.is-ok-txt:hover:not\(\[disabled\]\)\s*\{[^}]*var\(--ok-soft\)/.test(css), 'release button hover state missing');
	assert.ok(/\.zora-gc-sched-perm:focus-visible/.test(css) && /\.zora-gc-controls \.btn-ghost\.zora-gc-rel-btn:focus-visible/.test(css), 'perm/release focus-visible states missing');
});

check('P6.15 Three-mode Block Schedules: weekly/monthly/once backend UI, formatting, expired state', () => {
	const rpcSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/rpc.js'), 'utf8');
	const settingsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings.js'), 'utf8');
	const widgetsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/widgets.js'), 'utf8');
	const css = fs.readFileSync(CASCADE_CSS_PATH, 'utf8');
	// rpc.js trailing optional args preserve existing callers while exposing new params.
	assert.ok(rpcSrc.includes("callSchedAdd: ['schedadd', 'mac,days,start,stop,name,mode,month_days,start_at,end_at', 1]"), 'callSchedAdd signature must include mode/month_days/start_at/end_at');
	assert.ok(rpcSrc.includes("callSchedSet: ['schedset', 'id,days,start,stop,name,mode,month_days,start_at,end_at', 1]"), 'callSchedSet signature must include mode/month_days/start_at/end_at');
	// Settings 3-mode segmented control + panels.
	assert.ok(settingsSrc.includes('zora-sch-mode-seg') && settingsSrc.includes('data-sch-mode="weekly"') && settingsSrc.includes('data-sch-mode="monthly"') && settingsSrc.includes('data-sch-mode="once"'), '3-mode segmented toggle missing');
	for (const label of ["L('每周循环', 'Weekly')", "L('每月固定日', 'Monthly')", "L('指定时间段', 'One-time')"]) {
		assert.ok(settingsSrc.includes(label), `missing mode label: ${label}`);
	}
	assert.ok(settingsSrc.includes('for (var d = 1; d <= 31; d++)') && settingsSrc.includes('data-mday="'), '1–31 month-day grid missing');
	assert.ok(settingsSrc.includes('data-sch-month-preset="') && settingsSrc.includes('月初 1') && settingsSrc.includes('月中 15') && settingsSrc.includes('月末 28–31'), 'month-day presets missing');
	assert.ok(settingsSrc.includes('type="datetime-local"') && settingsSrc.includes('id="zora-g-sch-start-at"') && settingsSrc.includes('id="zora-g-sch-end-at"'), 'one-time datetime-local inputs missing');
	assert.ok(settingsSrc.includes('nowMs + 10 * 60 * 1000') && settingsSrc.includes('nowMs + 2 * 60 * 60 * 1000'), 'one-time defaults must be now+10m / now+2h');
	assert.ok(settingsSrc.includes('writeMonthDays') && settingsSrc.includes('applySchedMode') && settingsSrc.includes('schStartAt') && settingsSrc.includes('schEndAt'), 'edit form must populate monthly/month/once fields');
	assert.ok(settingsSrc.includes('zrpc.callSchedSet(editId, daysStr, st, sp, name, mode, monthStr, startAt, endAt)'), 'schedset must send mode/month_days/start_at/end_at');
	assert.ok(settingsSrc.includes("zrpc.callSchedAdd('', daysStr, st, sp, name, mode, monthStr, startAt, endAt)"), 'schedadd must send mode/month_days/start_at/end_at');
	assert.ok(settingsSrc.includes('zwidgets.formatSchedSummary(r, zi18n.isEn())') && settingsSrc.includes('r.expired === true') && settingsSrc.includes("L('已结束', 'Expired')"), 'settings list must use summary labels and expired pill');
	// Widgets formatting helpers + popover/tooltip monthly/once labels and expired badge.
	assert.ok(widgetsSrc.includes('function formatSchedSummary(rule, en)') && widgetsSrc.includes('function formatSchedMonthLabel(') && widgetsSrc.includes('function formatSchedWeekLabel('), 'schedule formatting helpers missing');
	assert.ok(widgetsSrc.includes('formatSchedSummary(r, en)') && widgetsSrc.includes('formatSchedStateLabel(r, en)'), 'popover/tooltip must use shared schedule formatter/state');
	assert.ok(widgetsSrc.includes('r.expired === true') && widgetsSrc.includes("L('已结束', 'Expired')") && widgetsSrc.includes('zora-sched-expired'), 'popover must show expired badge');
	assert.ok(widgetsSrc.includes("r.expired === true ? L('（已结束）', ' (expired)')"), 'tooltip must indicate expired state');
	// Actual summary formatter outputs match examples.
	const wmod = createLuciSandbox().load('zora.widgets', ['formatSchedSummary', 'formatSchedStateLabel']);
	const fmt = wmod.locals.formatSchedSummary, st = wmod.locals.formatSchedStateLabel;
	assert.equal(typeof fmt, 'function');
	assert.equal(fmt({ mode: 'weekly', days: [1, 2, 3, 4, 5], start: '23:00', stop: '07:00' }, false), '每周一~五 23:00–07:00');
	assert.equal(fmt({ mode: 'monthly', month_days: '15,1,15', start: '23:00', stop: '07:00' }, false), '每月 1、15 日 23:00–07:00');
	assert.equal(fmt({ mode: 'once', start_at: '2026-12-31 20:00', end_at: '2027-01-01 02:00' }, false), '2026-12-31 20:00 → 2027-01-01 02:00');
	assert.equal(fmt({ mode: 'monthly', month_days: [1], start: '23:00', stop: '07:00' }, true), 'Monthly 1 23:00–07:00');
	assert.equal(fmt({ mode: 'once', start_at: '2026-12-31 20:00', end_at: '2027-01-01 02:00' }, true), '2026-12-31 20:00 → 2027-01-01 02:00');
	assert.equal(st({ expired: true, active: false }, false), '已结束');
	assert.equal(st({ expired: true }, true), 'Expired');
	// CSS: month grid, datetime inputs, theme tokens, expired pill.
	assert.ok(/\.zora-sch-mode-seg\s*\{/.test(css), 'mode segment CSS missing');
	assert.ok(/\.zora-sch-month-grid\s*\{[^}]*display:\s*grid[^}]*grid-template-columns:\s*repeat\(7,\s*minmax\(0,\s*1fr\)\)/.test(css), 'month day grid CSS missing');
	assert.ok(/\.zora-sch-month-presets\s*\{/.test(css) && /\.zora-day-btn\.zora-sch-mday-btn\s*\{/.test(css), 'month presets/button CSS missing');
	assert.ok(/\.zora-sch-dt-wrap\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/.test(css), 'datetime input layout CSS missing');
	assert.ok(/\.zora-sch-dt\s*\{[^}]*color-scheme:\s*light/.test(css) && /html\[data-zora-mode="dark"[\s\S]*?\.zora-sch-dt\s*\{[^}]*color-scheme:\s*dark/.test(css), 'datetime input must be styled for Light/Dark themes');
	assert.ok(/\.badge-pill\.zora-sched-expired|\.zora-sched-expired/.test(css), 'expired pill CSS missing');
});

check('P6.16 Topology drawer triggers: no floating popover, Proxy Egress / Direct overview drill, hover jitter + selection clear', () => {
	const proxySrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/proxy_map.js'), 'utf8');
	const css = fs.readFileSync(CASCADE_CSS_PATH, 'utf8');
	// 1) Floating popover fully removed from JS and CSS.
	for (const gone of ['zora-pm-popover', 'zora-pm-pop-', 'zora-pm-pill-caret', 'buildPillPopoverHtml', 'openPillPopover', 'closePillPopover', 'togglePillPopover', '_pmPopEl', 'data-pm-pop']) {
		assert.ok(!proxySrc.includes(gone), `floating popover remnant in proxy_map.js: ${gone}`);
	}
	assert.ok(!/\.zora-pm-(popover|pop-|pill-caret)/.test(css), 'floating popover CSS must be removed');
	// 2) Pills are clean <button type="button"> triggers matching Blocked pattern.
	assert.ok(proxySrc.includes("pillHtml('button', 'is-egress', ' type=\"button\" data-pm-open-kind=\"egress\" data-pm-open-key=\"\"'"), 'Proxy Egress pill must be a clean drawer button trigger');
	assert.ok(proxySrc.includes("pillHtml('button', 'is-direct', ' type=\"button\" data-pm-open-kind=\"direct\" data-pm-open-key=\"\"'"), 'Direct pill must be a clean drawer button trigger');
	assert.ok(proxySrc.includes("pillHtml('button', 'is-attack', ' type=\"button\" data-pm-open-kind=\"ingress\" data-pm-open-key=\"attack\"'"), 'Blocked pill must stay a direct drawer button');
	assert.ok(proxySrc.includes("body.querySelectorAll('[data-pm-open-kind]').forEach(function(btn) {") && proxySrc.includes("self.openRegionDrawer(btn.getAttribute('data-pm-open-kind'), btn.getAttribute('data-pm-open-key') || '')"), 'all three pills must share direct openRegionDrawer binding');
	assert.ok(proxySrc.includes('/* space #6:'), '#6 marker missing');
	// 3) Overview builders render all expected items; actual output checked.
	assert.ok(proxySrc.includes('function buildEgressDrawerOverviewHtml(model, en)') && proxySrc.includes('function buildDirectDrawerOverviewHtml(model, en)'), 'drawer overview builders missing');
	assert.ok(proxySrc.includes('function pmDrillItemHtml(') && proxySrc.includes('data-pm-drill-kind=') && proxySrc.includes('data-pm-drill-key='), 'drill item markup missing');
	const pmod = createLuciSandbox().load('zora.proxy_map', ['buildEgressDrawerOverviewHtml', 'buildDirectDrawerOverviewHtml']);
	const buildE = pmod.locals.buildEgressDrawerOverviewHtml, buildD = pmod.locals.buildDirectDrawerOverviewHtml;
	assert.equal(typeof buildE, 'function'); assert.equal(typeof buildD, 'function');
	const sample = {
		lucky: true, active_proxy_flows: 3,
		wg: { available: true, running: true, online_peers: 1, peer_count: 2, listen_port: 51820 },
		egress_nodes: [{ cc: 'JP' }, { cc: 'US' }],
		egress_regions: [{ cc: 'JP', node_count: 2, active_flows: 3, min_latency_ms: 42 }],
		active_direct_flows: 7,
		direct_egress: { cn_ms: 25, regions: [{ cc: 'US', active_flows: 4 }] }
	};
	const eh = buildE(sample, false);
	for (const needle of ['Lucky 反代', 'WireGuard', 'JP', '2 节点', '42ms', 'data-pm-drill-kind="ingress"', 'data-pm-drill-key="proxy"', 'data-pm-drill-kind="egress"', 'data-pm-drill-key="JP"']) assert.ok(eh.includes(needle), `egress overview missing ${needle}`);
	const dh = buildD(sample, false);
	for (const needle of ['US', '4 活跃直连', 'data-pm-drill-kind="direct"', 'data-pm-drill-key="US"']) assert.ok(dh.includes(needle), `direct overview missing ${needle}`);
	// 4) openRegionDrawer overview branches + item drill into specific drawer + map highlight.
	assert.ok(proxySrc.includes("if (k === 'egress' && !keyStr) {") && proxySrc.includes("if (k === 'direct' && !keyStr) {"), 'overview branches missing in openRegionDrawer');
	assert.ok(proxySrc.includes("d.titleEl.textContent = en ? 'Proxy Egress' : '代理出口总览'") && proxySrc.includes("d.titleEl.textContent = en ? 'Direct Egress' : '直连出口总览'"), 'overview drawer titles missing');
	assert.ok(proxySrc.includes("d.bodyEl.innerHTML = buildEgressDrawerOverviewHtml(model, en);") && proxySrc.includes("d.bodyEl.innerHTML = buildDirectDrawerOverviewHtml(model, en);"), 'overview drawer bodies must use builders');
	assert.ok(proxySrc.includes("d.bodyEl.querySelectorAll('[data-pm-drill-kind]').forEach(function(btn) {") && proxySrc.includes("self.openRegionDrawer(btn.getAttribute('data-pm-drill-kind'), btn.getAttribute('data-pm-drill-key') || '', { kind: k, key: '' });"), 'overview item drill binds missing');
	assert.ok(proxySrc.includes('this.selected = { kind: k, key: keyStr }; this.render();'), 'drill must select + highlight item on map');
	assert.ok(proxySrc.includes("if (k === 'egress') {") && proxySrc.includes("} else if (k === 'direct') {"), 'specific egress/direct detail branches must remain');
	// 5) Strip pill hover/focus has zero transform/border/height jitter.
	assert.ok(/button\.zora-pm-pill\s*\{[^}]*border-radius:\s*0[^}]*transform:\s*none/.test(css), 'strip pill buttons must not animate border-radius/transform');
	assert.ok(/button\.zora-pm-pill\s*\{[^}]*transition:\s*background-color\s+140ms[^}]*color\s+140ms/.test(css), 'strip pill transition must stay color/background only');
	assert.ok(/button\.zora-pm-pill:hover\s*\{[^}]*border-radius:\s*0[^}]*transform:\s*none/.test(css), 'strip pill hover must not change radius/transform');
	assert.ok(!/button\.zora-pm-pill:hover[^}]*border-radius:\s*10px/.test(css), 'old hover radius jitter must be removed');
	// 6) Drawer drill list CSS + selection clear behavior.
	assert.ok(/\.zora-pm-drill-list\s*\{/.test(css) && /\.zora-pm-drill-item\s*\{/.test(css), 'drawer drill list CSS missing');
	assert.ok(/html\[data-zora-mode="dark"[\s\S]*?\.zora-pm-drill-item\s*\{/.test(css), 'drawer drill list needs dark theme styling');
	assert.ok(/stage\.addEventListener\('click', function\(ev\) \{[\s\S]*?self\.clearSelection\(\);/.test(proxySrc), 'empty canvas click must clear selection');
	assert.ok(proxySrc.includes('clearSelection: function()') && proxySrc.includes('this.selected = null;'), 'clearSelection helper missing');
	assert.ok(/if \(self\.selected\) \{ self\.clearSelection\(\); return; \}/.test(proxySrc), 'Escape must clear current selection');
});

check('P6.18 Overview row-level icon buttons: shared .zora-act-ico, flows/domains/security/groups/autodirect icons', () => {
	const widgetsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/widgets.js'), 'utf8');
	const overviewSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'view/zora/overview.js'), 'utf8');
	const css = fs.readFileSync(CASCADE_CSS_PATH, 'utf8');
	// Shared crisp icon button system + SVG contract.
	assert.ok(/\.btn-ghost\.is-ico,\s*\.btn-ghost\.is-ico\.zora-act-ico,\s*\.zora-act-ico\s*\{/.test(css), 'shared .btn-ghost.is-ico/.zora-act-ico rule missing');
	assert.ok(/\.zora-act-ico\s*\{[^}]*width:\s*24px[^}]*height:\s*24px[^}]*padding:\s*0/.test(css), 'icon button must be 24x24 zero-padding tap target');
	assert.ok(/\.zora-act-ico svg[^{]*\{[^}]*width:\s*14px[^}]*height:\s*14px[^}]*pointer-events:\s*none/.test(css), 'icon SVG must be 14px and non-intercepting');
	assert.ok(widgetsSrc.includes("stroke-width=\"1.8\"") && widgetsSrc.includes("aria-hidden=\"true\"") && widgetsSrc.includes("stroke=\"currentColor\""), 'widgets icon SVGs must use currentColor, stroke-width 1.8, aria-hidden');
	assert.ok(overviewSrc.includes("stroke-width=\"1.8\"") && overviewSrc.includes("aria-hidden=\"true\"") && overviewSrc.includes("stroke=\"currentColor\""), 'overview icon SVGs must use currentColor, stroke-width 1.8, aria-hidden');
	assert.ok(/\.zora-act-ico\.is-ok-txt\s*\{[^}]*color:\s*var\(--ok\)/.test(css) && /\.zora-act-ico\.is-danger-txt\s*\{[^}]*color:\s*var\(--danger\)/.test(css), 'ok/danger semantic icon tints missing');
	assert.ok(/\.zora-act-ico:focus-visible[^{]*\{[^}]*outline:/.test(css), 'icon button focus-visible ring missing');
	assert.ok(/\.zora-act-ico\.is-ok-txt:hover:not\(\[disabled\]\)\s*\{[^}]*var\(--ok-soft\)/.test(css) && /\.zora-act-ico\.is-danger-txt:hover:not\(\[disabled\]\)\s*\{[^}]*var\(--danger-soft\)/.test(css), 'semantic icon hover tints missing');
	assert.ok(/\.btn-ghost\.is-ico\[disabled\],[\s\S]*?\{[^}]*opacity:\s*0\.42/.test(css), 'disabled icon state missing');
	// 1) Flows: two native icon buttons side by side, no overflow menu, preserved callbacks/disabled.
	assert.ok(widgetsSrc.includes('var ACT_ICO_BLOCK_HOST =') && widgetsSrc.includes('var ACT_ICO_BLOCK_IP ='), 'Flows block host/IP icons missing');
	assert.ok(widgetsSrc.includes("data-lf-blockdom=\"' + idx + '\"'") && widgetsSrc.includes("data-lf-blockip=\"' + idx + '\"'"), 'Flows block data attributes changed');
	assert.ok(widgetsSrc.includes("!dom ? (' disabled aria-label=") && widgetsSrc.includes("!f.dst_ip ? (' disabled aria-label="), 'Flows disabled states must remain clean');
	assert.ok(widgetsSrc.includes("class=\"btn-ghost is-xs is-bare is-ico zora-act-ico\" data-lf-blockdom=") && widgetsSrc.includes("class=\"btn-ghost is-xs is-bare is-ico zora-act-ico is-danger-txt\" data-lf-blockip="), 'Flows icon buttons missing shared classes');
	assert.ok(widgetsSrc.includes('zrpc.callDomainAdd(domName)') && widgetsSrc.includes('zrpc.callDomainDel(domName)') && widgetsSrc.includes('zrpc.callIpAdd(dstIp') && widgetsSrc.includes('zrpc.callIpDel(dstIp)'), 'Flows block/undo callbacks must remain');
	assert.ok(widgetsSrc.includes("zora-lf-app-btn") && widgetsSrc.includes('data-lf-classify='), 'Flows app badge classify/reclassify trigger must stay intact');
	assert.ok(!widgetsSrc.includes('zora-lf-more-wrap') && !widgetsSrc.includes('openFlowMenu') && !widgetsSrc.includes('closeFlowMenu'), 'Flows menu remnants must be gone');
	// 2) Domains hit/sample icon actions.
	assert.ok(widgetsSrc.includes("data-dr-allow=\"' + esc(dom) + '\"") && widgetsSrc.includes('ACT_ICO_CHECK'), 'Domain allow check icon button missing');
	assert.ok(/allowBtn = function\(dom\)[^\n]*title="' \+ esc\(lbl\) \+ '" aria-label="' \+ esc\(lbl\) \+ '"/.test(widgetsSrc), 'Domain allow icon needs title + aria-label');
	assert.ok(widgetsSrc.includes('ACT_ICO_BAN') && widgetsSrc.includes("data-dr-block=\"' + esc(host) + '\""), 'Domain sample block ban icon missing');
	assert.ok(/data-dr-block="' \+ esc\(host\)[^\n]*title="' \+ esc\(lbl\) \+ '" aria-label="' \+ esc\(lbl\) \+ '"/.test(widgetsSrc), 'Domain sample block icon needs title + aria-label');
	// 3) Security pending trust/block + attacks unblock icons.
	assert.ok(overviewSrc.includes('function actIcoBtn(icon, toneCls, label, attrs)') && overviewSrc.includes('var ACT_ICO_SHIELD_CHECK =') && overviewSrc.includes('var ACT_ICO_BAN =') && overviewSrc.includes('var ACT_ICO_UNLOCK ='), 'overview action icon helpers/missing');
	assert.ok(overviewSrc.includes("actIcoBtn(ACT_ICO_SHIELD_CHECK, 'is-ok-txt', Ltxt('信任终端', 'Trust device'), { 'data-ev-trust': idx })"), 'Pending trust shield-check icon missing');
	assert.ok(overviewSrc.includes("actIcoBtn(ACT_ICO_BAN, 'is-danger-txt', Ltxt('封禁终端', 'Block device'), { 'data-ev-ban': idx })"), 'Pending block ban icon missing');
	assert.ok(overviewSrc.includes("actIcoBtn(ACT_ICO_UNLOCK, 'is-ok-txt', Ltxt('解禁 IP ', 'Unblock IP ') + ipStr, { 'data-ev-unblock-ip': ipStr })"), 'Attack unblock unlock icon missing');
	assert.ok(overviewSrc.includes("var a = Object.assign({ 'type': 'button', 'class': 'btn-ghost is-xs is-bare is-ico zora-act-ico'") && overviewSrc.includes("'title': label, 'aria-label': label"), 'overview icon helper must set title + aria-label');
	// 4) Groups port delete trash icon (toggle pill preserved).
	assert.ok(widgetsSrc.includes('var ACT_ICO_TRASH =') && widgetsSrc.includes('data-gd-pdel=') && widgetsSrc.includes("title=\"' + esc(zi18n.t('common.delete')) + '\" aria-label=\"' + esc(zi18n.t('common.delete')) + '\">' + ACT_ICO_TRASH"), 'Groups port delete trash icon missing title/aria');
	assert.ok(widgetsSrc.includes("data-gd-ptoggle=\"' + esc(String(r.id)) + '\"") && widgetsSrc.includes("micro-pill is-xs' + (r.enabled ? ' is-live' : '')"), 'Groups port enable/disable toggle pill must stay intact');
	assert.ok(widgetsSrc.includes('ACT_ICO_TRASH +') && widgetsSrc.includes('data-gd-pdel='), 'Groups port delete icon must replace text button');
	// 5) AutoDirect dry-run toolbar refresh/chevron icons + preserved handlers.
	assert.ok(widgetsSrc.includes('var ACT_ICO_REFRESH =') && widgetsSrc.includes('var ACT_ICO_CHEV_UP =') && widgetsSrc.includes('var ACT_ICO_CHEV_DOWN ='), 'AutoDirect dry-run icons missing');
	assert.ok(widgetsSrc.includes("data-ad-dry-refresh=\"1\" title=\"' + esc(en ? 'Refresh preview result' : '刷新模拟检测结果') + '\" aria-label=\"' + esc(en ? 'Refresh preview result' : '刷新模拟检测结果') + '\">' + ACT_ICO_REFRESH"), 'AutoDirect refresh icon/title/aria missing');
	assert.ok(widgetsSrc.includes("data-ad-dry-close=\"1\" title=\"' + esc(en ? 'Hide preview result' : '收起模拟检测结果') + '\" aria-label=\"' + esc(en ? 'Hide preview result' : '收起模拟检测结果') + '\">' + ACT_ICO_CHEV_UP"), 'AutoDirect hide chevron-up icon missing');
	assert.ok(widgetsSrc.includes("data-ad-dry-open=\"1\" title=\"' + esc(en ? 'Show preview result' : '展开模拟检测结果') + '\" aria-label=\"' + esc(en ? 'Show preview result' : '展开模拟检测结果') + '\">' + ACT_ICO_CHEV_DOWN"), 'AutoDirect show chevron-down icon missing');
	assert.ok(widgetsSrc.includes("box.querySelector('[data-ad-dry-open]')") && widgetsSrc.includes("box.querySelector('[data-ad-dry-close]')") && widgetsSrc.includes("box.querySelector('[data-ad-dry-refresh]')"), 'AutoDirect dry-run callbacks must remain');
	// Preserve Curfew text buttons and AutoDirect row text actions (not part of icon conversion).
	assert.ok(widgetsSrc.includes('zora-gc-perm-btn') && widgetsSrc.includes('zora-gc-rel-btn') && widgetsSrc.includes('zora-gc-sched-btn'), 'Curfew row text buttons must remain');
	assert.ok(widgetsSrc.includes("(en ? 'Direct Test' : '直连测试')") && widgetsSrc.includes("(en ? 'Add Direct' : '加入直连')") && widgetsSrc.includes("(en ? 'Keep Proxy' : '保持代理')"), 'AutoDirect row text buttons must remain');
});

check('P6.20 Topology drawer back button: overview parent tracking, fallback inference, highlight clear, light/dark styles', () => {
	const proxySrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/proxy_map.js'), 'utf8');
	const css = fs.readFileSync(CASCADE_CSS_PATH, 'utf8');
	const pmod = createLuciSandbox().load('zora.proxy_map', ['inferRegionDrawerParent']);
	const inf = pmod.locals.inferRegionDrawerParent;
	assert.equal(typeof inf, 'function', 'inferRegionDrawerParent must be exported for testing');
	assert.equal(JSON.stringify(inf('egress', 'HK')), JSON.stringify({ kind: 'egress', key: '' }), 'egress region detail must fall back to egress overview');
	assert.equal(JSON.stringify(inf('direct', 'CN')), JSON.stringify({ kind: 'direct', key: '' }), 'direct region detail must fall back to direct overview');
	assert.equal(JSON.stringify(inf('ingress', 'proxy')), JSON.stringify({ kind: 'egress', key: '' }), 'Lucky/ingress proxy detail should fall back to egress overview');
	assert.equal(JSON.stringify(inf('ingress', 'wg')), JSON.stringify({ kind: 'egress', key: '' }), 'WireGuard detail should fall back to egress overview');
	assert.equal(inf('attack', 'US'), null, 'attack/blocked drawer must not show a back button');
	assert.equal(inf('ingress', 'attack'), null, 'blocked ingress must not show a back button');
	assert.equal(inf('egress', ''), null, 'egress overview itself must not show a back button');
	assert.ok(proxySrc.includes("id: 'zora-pmd-back'") && proxySrc.includes("'class': 'zora-pmd-back'") && proxySrc.includes('hidden: true'), 'back button missing from drawer header');
	assert.ok(proxySrc.includes("'aria-label': en ? 'Back to overview' : '返回总览'") && proxySrc.includes("btn.setAttribute('aria-label', al)"), 'back button aria-label missing');
	assert.ok(proxySrc.includes("self.openRegionDrawer(btn.getAttribute('data-pm-drill-kind'), btn.getAttribute('data-pm-drill-key') || '', { kind: k, key: '' });") && proxySrc.includes("this._pmDrawerParent = explicitParent || inferRegionDrawerParent(k, keyStr);"), 'overview parent tracking missing');
	assert.ok(proxySrc.includes("self.openRegionDrawer(parent.kind, parent.key || '')") && proxySrc.includes("this._pmDrawerParent = null;"), 'back navigation/highlight clear missing');
	assert.ok(/\.zora-pmd-back\s*\{[^}]*border-radius:\s*999px[^}]*font-weight:\s*var\(--fw-semibold\)/.test(css), 'back button base CSS missing');
	assert.ok(/\.zora-pmd-back\[hidden\]\s*\{[^}]*display:\s*none\s*!important/.test(css), 'back hidden CSS missing');
	assert.ok(/\.zora-pmd-back:hover\s*\{[^}]*var\(--accent-soft\)/.test(css) && /\.zora-pmd-back:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--accent\)/.test(css), 'back hover/focus styles missing');
	assert.ok(/html\[data-zora-mode="dark"\]\s+\.zora-pmd-back/.test(css), 'back dark theme override missing');
});

check('P6.21 Batch 1 UX acceptance: mobile icon targets, confirms, Topology sections, app badge, 480px Gateway grid, copyable danger toast', () => {
	const widgetsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/widgets.js'), 'utf8');
	const proxySrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/proxy_map.js'), 'utf8');
	const menuSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'menu-zora.js'), 'utf8');
	const css = fs.readFileSync(CASCADE_CSS_PATH, 'utf8');

	// #1 Mobile/coarse icon tap targets: sleek borderless 24x24 visual + invisible 36x36 ::after touch hit area + >=6px row gap.
	const touchRe = /@media \(hover: none\), \(pointer: coarse\)\s*\{[\s\S]*?\.zora-act-ico\s*\{[^}]*border-radius:\s*999px[^}]*background:\s*transparent[^}]*border:\s*0[\s\S]*?\.zora-act-ico::after\s*\{[^}]*inset:\s*-6px/;
	const mobRe = /@media \(max-width: 760px\)\s*\{[\s\S]*?\.zora-act-ico\s*\{[^}]*border-radius:\s*999px[^}]*background:\s*transparent[^}]*border:\s*0[\s\S]*?\.zora-act-ico::after\s*\{[^}]*inset:\s*-6px/;
	assert.ok(touchRe.test(css), 'coarse-pointer icon buttons must be borderless transparent circle with -6px invisible touch target');
	assert.ok(mobRe.test(css), 'narrow-mobile icon buttons must be borderless transparent circle with -6px invisible touch target');
	assert.ok(/\.zora-lf-acts\s*\{\s*gap:\s*6px\s*!important/.test(css) && /\.zora-lf-line2\s*\{\s*gap:\s*6px\s*!important/.test(css), 'icon action row gap must be >=6px on touch/mobile');
	assert.ok(widgetsSrc.includes('class="zora-lf-acts" style="flex-shrink:0;"') && !widgetsSrc.includes('class="zora-lf-acts" style="gap:2px'), 'Flows icon row must not force 2px inline gap');

	// #1/#2 Lightweight confirm guards (Zora confirm helper if present, else window.confirm).
	assert.ok(widgetsSrc.includes('function confirmDestructive(opts)') && widgetsSrc.includes('window.ZoraShell.confirm') && widgetsSrc.includes('window.confirm'), 'confirm helper must use ZoraShell.confirm with window.confirm fallback');
	assert.ok((widgetsSrc.match(/confirmDestructive\(\{/g) || []).length >= 3, 'Block IP, Port Delete and Curfew Forever must each use confirm guard');
	assert.ok(widgetsSrc.includes("L('确认封禁目标 IP', 'Confirm IP Block')") && widgetsSrc.includes('Block destination IP ') && widgetsSrc.includes("L('封禁 IP', 'Block IP')"), 'Flows Block IP confirm copy missing');
	assert.ok(widgetsSrc.includes("L('确认删除端口规则', 'Confirm Delete Port Rule')") && widgetsSrc.includes("L('删除规则', 'Delete Rule')"), 'Groups port-rule delete confirm copy missing');
	assert.ok(widgetsSrc.includes("L('确认永久断网', 'Confirm Permanent Block')") && widgetsSrc.includes('需要手动解除才会恢复') && widgetsSrc.includes('You must release manually to restore') && widgetsSrc.includes("if (String(minsStr) === '0')"), 'Curfew Forever confirm copy/guard missing');
	assert.ok(widgetsSrc.includes('runCurfew') && widgetsSrc.includes('if (ok) runCurfew();'), 'Curfew must only invoke callCurfew after confirmation');

	// #6 Topology Proxy Egress overview must separate outbound regions from inbound/home access.
	const pmod = createLuciSandbox().load('zora.proxy_map', ['buildEgressDrawerOverviewHtml']);
	const buildE = pmod.locals.buildEgressDrawerOverviewHtml;
	const sample = {
		lucky: true, active_proxy_flows: 3,
		wg: { available: true, running: true, online_peers: 1, peer_count: 2, listen_port: 51820 },
		egress_nodes: [{ cc: 'JP' }, { cc: 'HK' }],
		egress_regions: [{ cc: 'HK', node_count: 2, active_flows: 3, min_latency_ms: 42 }, { cc: 'JP', node_count: 1, active_flows: 1, min_latency_ms: 60 }]
	};
	const zhOverview = buildE(sample, false), enOverview = buildE(sample, true);
	assert.ok(zhOverview.includes('data-pm-section="egress"') && zhOverview.includes('代理出口地区'), 'zh egress section heading missing');
	assert.ok(zhOverview.includes('data-pm-section="inbound"') && zhOverview.includes('入站 / 回家服务'), 'zh inbound section heading missing');
	assert.ok(enOverview.includes('Proxy Egress Regions') && enOverview.includes('Inbound / Home Access'), 'en inbound/outbound headings missing');
	const egStart = zhOverview.indexOf('data-pm-section="egress"'), inStart = zhOverview.indexOf('data-pm-section="inbound"');
	assert.ok(egStart >= 0 && inStart > egStart, 'outbound egress section must render before inbound/home section');
	const egressChunk = zhOverview.slice(egStart, inStart), inboundChunk = zhOverview.slice(inStart);
	assert.ok(egressChunk.includes('HK') && egressChunk.includes('JP') && !egressChunk.includes('Lucky 反代') && !egressChunk.includes('WireGuard'), 'outbound section must contain only egress regions');
	assert.ok(inboundChunk.includes('Lucky 反代') && inboundChunk.includes('WireGuard'), 'inbound section must contain Lucky/WireGuard services');
	assert.ok(proxySrc.includes("data-pm-section=\"egress\"") && proxySrc.includes("data-pm-section=\"inbound\""), 'separate section markers missing');
	assert.ok(/\.zora-pm-drill-section\s*\{/.test(css) && /\.zora-pm-drill-subhead\s*\{/.test(css), 'Topology drill section/subhead CSS missing');

	// #8 Flows app badge clickable affordance.
	assert.ok(widgetsSrc.includes('zora-lf-app-cue') && widgetsSrc.includes('▾'), 'Flows app button needs subtle caret cue');
	assert.ok(/\.zora-lf-app-btn\.is-unclassified\s*\{[^}]*border-style:\s*dashed[^}]*background:\s*var\(--surface-recessed\)/.test(css), 'unclassified app badge needs dashed hairline + recessed affordance');
	assert.ok(/\.zora-lf-app-btn:hover\s*\{[^}]*box-shadow:\s*0 0 0 2px var\(--accent-soft\)/.test(css), 'app badge hover needs crisp focus ring');
	assert.ok(/\.zora-lf-app-cue\s*\{[^}]*opacity:/.test(css), 'app badge cue styling missing');

	// #9 Gateway 4 actions collapse to 2x2 on narrow phones while desktop stays 4 columns.
	assert.ok(/@media \(max-width: 480px\)\s*\{[\s\S]*?\.orb-quick-row\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/.test(css), '<=480px Gateway action grid must be 2 columns');
	assert.ok(/\.orb-quick-row\s*\{[^}]*grid-template-columns:\s*repeat\(4,\s*minmax\(0,\s*1fr\)\)/.test(css), 'desktop Gateway action grid must stay 4 equal columns');

	// #11 Danger toast ellipsis + click copies full error text.
	assert.ok(/\.zora-toast\.is-danger \.zora-toast-msg[^{]*\{[^}]*text-overflow:\s*ellipsis[^}]*overflow-wrap:\s*anywhere/.test(css), 'danger toast must use ellipsis with 3-line clamp wrapping');
	assert.ok(/\.zora-toast\.is-danger\s*\{[^}]*cursor:\s*pointer/.test(css), 'danger toast must signal click-to-copy cursor');
	assert.ok(menuSrc.includes('fullMsg') && menuSrc.includes("el.classList.add('is-copyable')") && menuSrc.includes('Click to copy full error') && menuSrc.includes('点击复制完整错误信息'), 'danger toast copy tooltip/class missing');
	assert.ok(menuSrc.includes('dom.copyText(fullMsg') && menuSrc.includes("self.showToast(isEn() ? 'Full error copied' : '已复制完整错误信息', 'ok')"), 'danger toast click must copy full error and confirm with ok toast');
	assert.ok(!/\.zora-toast\.is-danger \.zora-toast-msg[^{]*\{[^}]*text-overflow:\s*clip/.test(css), 'old clip rule must be gone');
});

check('P6.17 Time-Slice drill-down: snapshotslice RPC, click-vs-drag dispatch, drawer render + listener cleanup', () => {
	const rpcSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/rpc.js'), 'utf8');
	const liveSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/live_chart.js'), 'utf8');
	const widgetsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/widgets.js'), 'utf8');
	const overviewSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'view/zora/overview.js'), 'utf8');
	const css = fs.readFileSync(CASCADE_CSS_PATH, 'utf8');
	// RPC registration + exported callable.
	assert.ok(rpcSrc.includes("callSnapshotSlice: ['snapshotslice', 'ts,window_sec']"), 'callSnapshotSlice RPC def missing');
	assert.equal(typeof zrpc.callSnapshotSlice, 'function', 'zrpc.callSnapshotSlice must be exposed');
	assert.ok(zrpc.callSnapshotSlice._spec && zrpc.callSnapshotSlice._spec.method === 'snapshotslice' && zrpc.callSnapshotSlice._spec.params.join(',') === 'ts,window_sec', 'callSnapshotSlice spec must declare ts,window_sec');
	// Real-Time chart: desktop fine short click dispatches live event; touch tap does not hijack.
	assert.ok(liveSrc.includes("new CustomEvent('zora:time-slice'") && liveSrc.includes("source: 'live'"), 'live_chart must dispatch zora:time-slice');
	assert.ok(liveSrc.includes('if (wasBrushing && Math.abs(curX - startX) >= 12)') && liveSrc.includes('if (!wasBrushing && Math.abs(curX - startX) < 6 && !touchLike)'), 'live_chart must separate drag-brush zoom from short desktop click and suppress touch taps');
	assert.ok(/var clickPt = \(self\._plotState && self\._plotState\.pts && self\._hoverIdx != null\)/.test(liveSrc), 'live_chart must dispatch nearest sample timestamp');
	assert.ok(liveSrc.includes("ev.pointerType === 'touch'") && liveSrc.includes("window.matchMedia('(pointer: coarse)').matches"), 'live_chart coarse/touch detection missing');
	assert.ok(liveSrc.includes('data-lc-ts-inspect=') && liveSrc.includes('zora-ts-inspect-btn') && liveSrc.includes('SVG_TS_INSPECT') && liveSrc.includes("title=\"' + esc(inspectLabel) + '\" aria-label=\"' + esc(inspectLabel) + '\""), 'Real-Time tooltip readout needs compact icon Inspect moment button with title + aria-label');
	assert.ok(!liveSrc.includes("'Inspect moment →'") && !liveSrc.includes("'透视此时刻 →'"), 'Real-Time inspect button must use icon instead of long text label');
	assert.ok(liveSrc.includes('var SVG_TS_INSPECT = mkSvg(13,') && liveSrc.includes('stroke="currentColor" stroke-width="2"') && liveSrc.includes('aria-hidden="true"'), 'Real-Time inspect icon must be 13px currentColor stroke-width 2 aria-hidden SVG');
	assert.ok(liveSrc.includes("aria-label=\"' + esc(en ? 'Real-time traffic chart — Click any point to inspect' : '实时流量曲线 — 点击任意时刻可透视')") && !liveSrc.includes('zora-lc-click-hint') && !liveSrc.includes('id="zora-lc-click-hint"'), 'Real-Time stage must keep aria-label hint but remove visible click-hint watermark');
	// Latency chart: touch tap shows readout + inspect button; desktop short click dispatches; scrubber jumps window.
	assert.ok((widgetsSrc.match(/new CustomEvent\('zora:time-slice'/g) || []).length >= 2, 'widgets must dispatch from Latency chart + Inspect moment button');
	assert.ok((widgetsSrc.match(/source: 'latency'/g) || []).length >= 2, 'widgets dispatch must mark source latency');
	assert.ok(widgetsSrc.includes("ev.pointerType === 'touch'") && widgetsSrc.includes("window.matchMedia('(pointer: coarse)').matches"), 'Latency coarse/touch detection missing');
	assert.ok(widgetsSrc.includes('var touchLike = coarsePointer || isCoarseTouchEvent(e);') && widgetsSrc.includes('if (!wasBrushing && !touchLike && self._wpChartPts'), 'Latency chart must suppress touch tap dispatch while keeping desktop click');
	assert.ok(widgetsSrc.includes('data-wp-ts-inspect=') && widgetsSrc.includes('zora-ts-inspect-btn') && widgetsSrc.includes('SVG_TS_INSPECT') && widgetsSrc.includes("title=\"' + esc(inspectLabel) + '\" aria-label=\"' + esc(inspectLabel) + '\""), 'Latency readout needs compact icon Inspect moment button with title + aria-label');
	assert.ok(!widgetsSrc.includes("'Inspect moment →'") && !widgetsSrc.includes("'透视此时刻 →'"), 'Latency inspect button must use icon instead of long text label');
	assert.ok(widgetsSrc.includes('var SVG_TS_INSPECT = mkSvg(13, S_STROKE,') && widgetsSrc.includes('stroke="currentColor" stroke-width="2"') && widgetsSrc.includes('aria-hidden="true"'), 'Latency inspect icon must be 13px currentColor stroke-width 2 aria-hidden SVG');
	assert.ok(widgetsSrc.includes("aria-label=\"' + esc(en ? 'WAN latency timeline — Click any point to inspect' : 'WAN 延迟趋势 — 点击任意时刻可透视')") && !widgetsSrc.includes('zora-wp-click-hint') && !widgetsSrc.includes('id="zora-wp-click-hint"'), 'Latency stage must keep aria-label hint but remove visible click-hint watermark');
	assert.ok(liveSrc.includes('zora-chart-zoombar') && liveSrc.includes('zora-zb-info') && liveSrc.includes('zora-zb-badge') && liveSrc.includes('zora-zb-acts') && liveSrc.includes('zora-zb-btn') && liveSrc.includes('zora-zb-live'), 'Real-Time zoombar must use shared .zora-chart-zoombar/.zora-zb-* classes');
	assert.ok(liveSrc.includes('class="zora-chart-zoombar" id="zora-lc-zoombar" hidden') && !liveSrc.includes('zora-lc-zoombar" hidden style='), 'Real-Time zoombar must use shared CSS + hidden attr with no inline style/border-bottom override');
	assert.ok(liveSrc.includes("zoombar.hidden = isLive; setStyleIf(zoombar, 'display', isLive ? 'none' : '');"), 'Real-Time zoombar show/hide must toggle hidden + style.display cleanly');
	assert.ok(liveSrc.includes("'Back to Live'") && liveSrc.includes("'● 返回实时'"), 'Real-Time live button must keep Back to Live label');
	assert.ok(widgetsSrc.includes('zora-chart-zoombar') && widgetsSrc.includes('zora-zb-info') && widgetsSrc.includes('zora-zb-badge') && widgetsSrc.includes('zora-zb-acts') && widgetsSrc.includes('zora-zb-btn') && widgetsSrc.includes('zora-zb-live'), 'Latency zoombar must use shared .zora-chart-zoombar/.zora-zb-* classes');
	// Latency header symmetry: no uptime status, icon buttons, 3-way mode toggle + site dimming.
	assert.ok(!widgetsSrc.includes('zora-wp-status') && !css.includes('#zora-wp-status'), 'wan_pulse online uptime badge must be removed from header/CSS');
	assert.ok(widgetsSrc.includes('var SVG_WP_SPLIT = mkSvg(13,') && widgetsSrc.includes('stroke-width="1.8"') && widgetsSrc.includes("'class': 'micro-pill zora-icon-pill', id: 'zora-wp-split-btn'"), 'Latency split must be compact zora-icon-pill 13px SVG button');
	assert.ok(!widgetsSrc.includes('zora-wp-probe-btn') && !widgetsSrc.includes('SVG_WP_PROBE') && !widgetsSrc.includes('wpProbeBtn'), 'Latency header probe button + dead SVG/lookup must be removed');
	assert.ok(widgetsSrc.includes('data-sp-reprobe-sites="1"') && widgetsSrc.includes('self.probeAllSites(true, reprobeBtn)'), 'Split drawer Probe All action must stay wired');
	assert.ok(widgetsSrc.includes('出口分流自检（国内 / 海外 / ASN）') && widgetsSrc.includes("'Split-Routing IP Check'"), 'Latency split icon title/aria copy missing');
	assert.ok(!widgetsSrc.includes('pBtn.textContent') && widgetsSrc.includes("pBtn.classList.add('is-spinning')") && widgetsSrc.includes("pBtn.classList.remove('is-spinning')") && widgetsSrc.includes("'Probing…'") && widgetsSrc.includes("'测速中…'"), 'probe must use spinning/disabled state without clobbering SVG');
	assert.ok(widgetsSrc.includes("id: 'zora-wp-modes'") && widgetsSrc.includes("'data-wp-mode': o.k") && widgetsSrc.includes("_wpMode: 'all'") && widgetsSrc.includes('_setWpMode') && widgetsSrc.includes('_syncWpModeVisibility'), 'Latency 3-way mode toggle/state missing');
	assert.ok(widgetsSrc.includes("data-wp-grp=\"' + (s.group === 'cn' ? 'direct' : 'proxy')") && widgetsSrc.includes('_syncWpModeSiteDim') && widgetsSrc.includes('is-mode-proxy') && widgetsSrc.includes('is-mode-direct'), 'Latency site card data-wp-grp/dimming sync missing');
	// Real-Time header symmetry: no span select, segmented range row + calendar presets.
	assert.ok(!liveSrc.includes('zora-lc-span-sel'), 'Real-Time span <select> must be removed');
	assert.ok(liveSrc.includes("E('div', { 'class': 'card-head-right' }, [modeSeg, scaleBtn, pauseBtn])"), 'Real-Time header must order mode/scale/pause controls');
	assert.ok(widgetsSrc.includes("wpModeSeg, wpSplitBtn, wpPauseBtn"), 'Latency header must order mode/split/pause controls (matching Real-Time twin)');
	assert.ok(widgetsSrc.includes("id: 'zora-wp-pause-btn'") && widgetsSrc.includes('_wpPaused: false') && widgetsSrc.includes("if (this._wpPaused && !this._wpForceRender)") && widgetsSrc.includes('this._wpLiveDirty = true;') && widgetsSrc.includes('self._wpLiveDirty = false; self.updateWanPulse();'), 'Latency pause button/state/_wpPaused guard missing');
	assert.ok(/syncFreezeBtn\(ov\.byId\('zora-wp-pause-btn'\), this\._wpPaused, '_wpPauseSig'\)/.test(widgetsSrc), 'Latency pause button must reuse syncFreezeBtn states');
	assert.ok(/svg_pause|SVG_PAUSE/.test(widgetsSrc) && /SVG_PAUSE_ICON/.test(liveSrc), 'pause/play SVG assets missing');
	assert.ok(liveSrc.includes('zora-lc-chart-head') && liveSrc.includes('zora-wp-ranges zora-lc-ranges') && liveSrc.includes('data-lc-range="') && liveSrc.includes("['3m', '1h', '24h', '7d'].map") && liveSrc.includes('SVG_CALENDAR'), 'Real-Time segmented range toggle + calendar icon missing');
	assert.ok(liveSrc.includes("if (act === 'cal') self._openCustomCalPopover(btn);") && liveSrc.includes('else self._setSpan(act);'), 'Real-Time range button handlers missing');
	assert.ok(liveSrc.includes('zora-lc-cal-presets') && liveSrc.includes("'30d'") && liveSrc.includes("'90d'") && liveSrc.includes("'180d'") && liveSrc.includes("'all'") && liveSrc.includes("zh: '半年'") && liveSrc.includes("zh: '全部'"), 'Real-Time calendar popover quick presets missing');
	assert.ok(liveSrc.includes('activeKey = (!this.zoomWindow && quickKeys.indexOf(this.span) !== -1) ? this.span : \'\''), 'Real-Time range active sync missing');
	assert.ok(!liveSrc.includes("最近 ' + spanMins + ' 分钟") && !liveSrc.includes("Last ' + spanMins + 'm"), 'Real-Time live detail compact span must be removed');
	assert.ok(widgetsSrc.includes("fmtWpWindowRange(winStart, winEnd, resolution) + ' · ' + resolution") && widgetsSrc.includes('id="zora-wp-zb-range"') && !widgetsSrc.includes('zora-wp-zb-res'), 'Latency zoombar must combine range + resolution into one .zora-zb-badge pill');
	assert.ok(widgetsSrc.includes("'Back to Live'") && widgetsSrc.includes("'● 返回实时'") && widgetsSrc.includes("'● 实时'"), 'Latency live button must keep Back to Live / Live labels');
	assert.ok(widgetsSrc.includes('var calcClickSlice = function(ratio)') && widgetsSrc.includes('var target = wasDrag ? calcBrush(startX, curX) : calcClickSlice(Math.max(0, Math.min(1, curX / rect.width)));'), 'Latency scrubber short click must restore calcClickSlice window jump');
	assert.ok(!widgetsSrc.includes('/* short click on scrubber -> inspect Time Slice drawer instead of zooming */'), 'Latency scrubber must not open Time Slice drawer');
	assert.ok(widgetsSrc.includes("点击跳转时间窗或拖拽框选任意时间段") && widgetsSrc.includes("click to jump window or drag to brush a range"), 'Latency scrubber aria-label must describe window jump not time-slice');
	// Overview drawer listener + cleanup.
	assert.ok(overviewSrc.includes("window.addEventListener('zora:time-slice', this._onTimeSlice)"), 'overview must listen for zora:time-slice');
	assert.ok(overviewSrc.includes("window.removeEventListener('zora:time-slice', self._onTimeSlice)"), 'overview teardown must remove time-slice listener');
	assert.ok(overviewSrc.includes('this._teardown = teardown;') && overviewSrc.includes('destroy: function() {'), 'overview destroy must invoke teardown/listener cleanup');
	assert.ok(overviewSrc.includes('mountTimeSliceDrawer: function()') && overviewSrc.includes('openTimeSliceDrawer: function(ts, source)') && overviewSrc.includes('renderTimeSliceDrawer: function()') && overviewSrc.includes('closeTimeSliceDrawer: function(alsoCloseScrim)'), 'Time Slice drawer lifecycle methods missing');
	assert.ok(overviewSrc.includes("zora-timeslice-drawer") && /id: 'zora-timeslice-drawer'|'id': 'zora-timeslice-drawer'/.test(overviewSrc), 'right-side drawer shell missing');
	assert.ok(overviewSrc.includes('zrpc.callSnapshotSlice(String(ts), \'30\')'), 'drawer must call snapshotslice with ts/window');
	assert.ok(overviewSrc.includes("Ltxt('连接日志', 'Flow Logs')") && !overviewSrc.includes("Ltxt('Flows 日志'"), 'Time Slice log button must localize Flows 日志 to 连接日志');
	assert.ok(overviewSrc.includes("Ltxt('约前后 ' + winSec + ' 秒', 'Around ±' + winSec + 's')") && overviewSrc.includes("Ltxt('采样时刻 ', 'Sampled at ')") && !overviewSrc.includes("Ltxt('窗口 ±' + winSec + 's'") && !overviewSrc.includes("Ltxt('快照帧 ', 'Frame ')"), 'Time Slice window/frame copy must localize to 约前后 N 秒 · 采样时刻');
	assert.ok(overviewSrc.includes("status === 'blocked' ? Ltxt('已拦截', 'Blocked')") && overviewSrc.includes("status === 'nxdomain' ? Ltxt('域名不存在', 'NXDOMAIN')") && overviewSrc.includes("status === 'ok' ? Ltxt('正常', 'OK')") && overviewSrc.includes('esc(statusLabel)'), 'DNS status pills must map blocked/nxdomain/ok with safe escaped fallback');
	assert.ok(overviewSrc.includes("Ltxt('精确 2s 快照', 'Exact 2s Snapshot')") && overviewSrc.includes("Ltxt('历史日志窗口', 'Historical Window')"), 'honest snapshot vs history badges missing');
	// Hierarchical Device -> App -> expandable Flows hero + By App toggle.
	assert.ok(overviewSrc.includes("_tsView: 'device'") && overviewSrc.includes("self._tsView = next;"), 'Time Slice view mode must persist in _tsView (device default)');
	assert.ok(overviewSrc.includes('data-ts-view="device"') && overviewSrc.includes('data-ts-view="app"') && overviewSrc.includes("Ltxt('按设备', 'By Device')") && overviewSrc.includes("Ltxt('按应用', 'By App')"), 'By Device / By App segmented toggle missing');
	assert.ok(overviewSrc.includes("Ltxt('按设备透视', 'By Device')") && overviewSrc.includes("Ltxt('按应用透视', 'By App')"), 'By Device / By App hero headings missing');
	assert.ok(overviewSrc.includes('data-ts-section="devices"') && overviewSrc.includes('data-ts-section="apps"') && overviewSrc.includes('data-ts-view-panel='), 'hero section view markers missing');
	assert.ok(overviewSrc.includes('data-ts-device=') && overviewSrc.includes('zora-ts-dev-card') && overviewSrc.includes('zora-ts-dev-head') && overviewSrc.includes('zora-ts-dev-rate') && overviewSrc.includes('zora-ts-dev-bytes'), 'device header card markup missing');
	assert.ok(overviewSrc.includes('asArr(c.apps)') && overviewSrc.includes('renderAppDetails') && overviewSrc.includes('data-ts-app=') && overviewSrc.includes('data-ts-app-ip=') && overviewSrc.includes('zora-ts-app-row'), 'nested app rows missing');
	assert.ok(overviewSrc.includes("appBadgeHTML(appRaw, appClass || '', 16, 'is-micro')") && overviewSrc.includes('zora-ts-app-ico') && overviewSrc.includes('zora-ts-app-name'), 'nested app rows need 16px micro app icon + name');
	assert.ok(overviewSrc.includes('fmtRate(a.dn_bps)') && overviewSrc.includes('fmtRate(a.up_bps)') && overviewSrc.includes('fmtBytes(a.bytes || 0)'), 'nested app rows need ↓/↑ rate + bytes');
	assert.ok(overviewSrc.includes("'—'") && overviewSrc.includes('zora-ts-route-pill') && overviewSrc.includes('is-mixed') && overviewSrc.includes("Ltxt('直连', 'Direct')") && overviewSrc.includes("Ltxt('代理', 'Proxy')") && overviewSrc.includes("Ltxt('混合', 'Mixed')"), 'app rows need bytes-only dash fallback + route pill 直连/代理/混合');
	assert.ok(overviewSrc.includes('appFlowsFor') && overviewSrc.includes('f.src_ip') && overviewSrc.includes('f.app') && overviewSrc.includes('<details class="zora-ts-app"') && overviewSrc.includes('data-ts-flow=') && overviewSrc.includes('zora-ts-subflow-node'), 'app rows must expand inline matching flows domains/nodes');
	// By App view derives purely in JS from clients[].apps + flows.
	assert.ok(overviewSrc.includes('appGroupMap') && overviewSrc.includes('appGroups.sort') && overviewSrc.includes('renderAppGroupCard'), 'By App grouping derivation missing');
	assert.ok(overviewSrc.includes('data-ts-app-card=') && overviewSrc.includes('zora-ts-app-card-head') && overviewSrc.includes('zora-ts-app-devcount') && overviewSrc.includes("Ltxt(' 台设备', ' devices')"), 'By App app cards need device count + header');
	assert.ok(overviewSrc.includes('<details class="zora-ts-app-dev"') && overviewSrc.includes('data-ts-app-dev=') && overviewSrc.includes('zora-ts-app-dev-row') && overviewSrc.includes('zora-ts-app-dev-id'), 'By App nested device rows missing');
	// Flows + DNS stay available in compact collapsible sections below hero.
	assert.ok(overviewSrc.includes('data-ts-section="flows"') && overviewSrc.includes('data-ts-section="dns"') && overviewSrc.includes('zora-ts-fold') && overviewSrc.includes("Ltxt('全部连接明细', 'All Flows')") && overviewSrc.includes("Ltxt('DNS 查询', 'DNS')"), 'collapsible all-flows + DNS sections missing');
	assert.ok(overviewSrc.includes("window.dispatchEvent(new CustomEvent('zora:open-logs', { detail: { subtab: subtab } }))"), 'quick Flow/DNS log button must dispatch zora:open-logs');
	assert.ok(overviewSrc.includes("Ltxt('时刻透视加载失败', 'Time Slice query failed')") && overviewSrc.includes('zora-ts-retry'), 'error/retry state missing');
	assert.ok(overviewSrc.includes("zora-ts-loading") && overviewSrc.includes("zora-ts-empty"), 'loading/empty states missing');
	assert.ok(overviewSrc.includes('self.closeTimeSliceDrawer(false)'), 'other drawers/overlays must close Time Slice drawer');
	// CSS: fixed right-side drawer sections/render badges with theme tokens.
	assert.ok(/\.zora-timeslice-drawer\s*\{/.test(css), 'Time Slice drawer CSS missing');
	assert.ok(/\.zora-ts-section\s*\{[^}]*background:\s*var\(--surface-pure\)/.test(css), 'Time Slice section tokens missing');
	assert.ok(/\.zora-ts-badge\.is-snapshot\s*\{[^}]*var\(--ok\)/.test(css) && /\.zora-ts-badge\.is-history\s*\{[^}]*var\(--warn\)/.test(css), 'snapshot/history badge tokens missing');
	assert.ok(/html\[data-zora-mode="dark"[\s\S]*?\.zora-ts-section\s*\{/.test(css), 'Time Slice dark-theme styling missing');
	assert.ok(/\.zora-ts-inspect-btn\s*\{[^}]*width:\s*22px[^}]*height:\s*22px[^}]*min-width:\s*22px[^}]*min-height:\s*22px[^}]*padding:\s*0[^}]*border-radius:\s*999px[^}]*border:\s*1px solid color-mix\(in srgb, var\(--accent\) 45%[^}]*background:\s*rgba\(var\(--accent-rgb\),\s*0\.20\)[^}]*color:\s*var\(--accent-bright/.test(css), 'desktop Inspect icon button must be 22x22 circle with soft-accent fill + accent border/color');
	assert.ok(/\.zora-ts-inspect-btn svg\s*\{[^}]*width:\s*13px[^}]*height:\s*13px/.test(css), 'Inspect icon SVG must be 13px');
	assert.ok(/@media \(hover: none\), \(pointer: coarse\)\s*\{[\s\S]*?\.zora-ts-inspect-btn\s*\{[^}]*width:\s*32px[^}]*height:\s*32px[^}]*min-width:\s*32px[^}]*min-height:\s*32px/.test(css), 'touch Inspect icon button must be 32x32 target');
	// Shared chart zoombar design across Real-Time + Latency.
	assert.ok(/\.zora-chart-zoombar\s*\{[^}]*display:\s*flex[^}]*padding:\s*3px 6px[^}]*border-radius:\s*10px[^}]*background:\s*var\(--surface-recessed\)[^}]*border:\s*1px solid var\(--hairline\)[^}]*flex-shrink:\s*0/.test(css) && /\.zora-chart-zoombar\[hidden\]\s*\{[^}]*display:\s*none\s*!important/.test(css), 'shared .zora-chart-zoombar styling + hidden guard missing');
	assert.ok(/\.zora-zb-info\s*\{[^}]*display:\s*inline-flex[^}]*min-width:\s*0[^}]*flex:\s*1 1 auto[^}]*overflow:\s*hidden[^}]*white-space:\s*nowrap/.test(css), 'shared .zora-zb-info missing');
	assert.ok(/\.zora-zb-badge\s*\{[^}]*background:\s*var\(--accent-soft\)[^}]*color:\s*var\(--accent\)[^}]*font-family:\s*var\(--font-mono\)[^}]*border-radius:\s*999px[^}]*text-overflow:\s*ellipsis[^}]*max-width:\s*100%/.test(css), 'shared .zora-zb-badge styling missing');
	assert.ok(/\.zora-zb-acts\s*\{[^}]*display:\s*inline-flex[^}]*gap:\s*3px[^}]*flex-shrink:\s*0/.test(css), 'shared .zora-zb-acts missing');
	assert.ok(/\.zora-zb-btn,\s*\.btn-ghost\.zora-zb-btn\s*\{[^}]*width:\s*24px[^}]*height:\s*24px[^}]*padding:\s*0[^}]*border-radius:\s*999px/.test(css) && /\.zora-zb-btn svg[^{]*\{[^}]*width:\s*12px[^}]*height:\s*12px/.test(css), 'shared .zora-zb-btn 24x24 + 12x12 SVG missing');
	assert.ok(/\.zora-zb-live\s*\{[^}]*height:\s*24px[^}]*min-height:\s*24px[^}]*padding:\s*0 9px[^}]*border-radius:\s*var\(--radius-pill\)[^}]*font-size:\s*var\(--fs-micro\)[^}]*font-weight:\s*600/.test(css), 'shared .zora-zb-live pill missing');
	assert.ok(/html\[data-zora-mode="dark"\]\s+\.zora-zb-badge[^{]*\{[^}]*color:\s*var\(--accent-bright/.test(css) && /html\[data-zora-mode="dark"\]\s+\.zora-chart-zoombar[^{]*\{/.test(css), 'shared zoombar/badge need dark-mode contrast overrides');
	assert.ok(!/\.zora-lc-zoombar\s*\{/.test(css) && !/\.zora-wp-zoombar\s*\{/.test(css) && !/\.zora-wp-zb-/.test(css), 'duplicate divergent chart zoombar CSS must be removed');
	assert.ok(/\.zora-ts-inspect-btn:hover\s*\{[^}]*box-shadow:/.test(css), 'Inspect icon button needs smooth hover glow');
	assert.ok(/\.zora-lc-xaxis \.is-now\s*\{[^}]*color:\s*var\(--ink-muted\)[^}]*font-weight:\s*400/.test(css), 'Real-Time Now axis label must be muted regular matching Latency');
	assert.ok(/html\[data-zora-mode="dark"[\s\S]*?\.zora-ts-inspect-btn\s*\{/.test(css), 'Inspect moment button needs dark theme tint');
	// Fixed single-line Real-Time detail bar: zero hover height shift, pinned badge/button, ellipsis text.
	assert.ok(/\.zora-lc-detail\s*\{[^}]*height:\s*28px/.test(css) && /\.zora-lc-detail\s*\{[^}]*min-height:\s*28px/.test(css) && /\.zora-lc-detail\s*\{[^}]*max-height:\s*28px/.test(css) && /\.zora-lc-detail\s*\{[^}]*flex-wrap:\s*nowrap/.test(css) && /\.zora-lc-detail\s*\{[^}]*overflow:\s*hidden/.test(css) && /\.zora-lc-detail\s*\{[^}]*white-space:\s*nowrap/.test(css), 'Real-Time detail bar must be fixed 28px single-line height with nowrap/hidden overflow');
	assert.ok(liveSrc.includes('zlc-d-text') && /\.zlc-d-text\s*\{[^}]*min-width:\s*0[^}]*overflow:\s*hidden[^}]*text-overflow:\s*ellipsis/.test(css), 'hover readout text span needs min-width 0 + ellipsis overflow');
	assert.ok(/\.zora-lc-detail \.zlc-d-badge,\s*\.zora-lc-detail \.zora-ts-inspect-btn,\s*\.zora-lc-detail \.ztd-sep\s*\{[^}]*flex-shrink:\s*0/.test(css), 'badge + Inspect button must stay pinned/unclipped in detail bar');
	assert.ok(!/\.zora-lc-click-hint/.test(css) && !/\.zora-wp-click-hint/.test(css), 'visible click-hint watermark CSS must be removed');
	assert.ok(/\.zora-tooltip\s*\{[^}]*background:\s*rgba\(255,\s*255,\s*255,\s*0\.97\)[^}]*backdrop-filter:\s*blur\(20px\)/.test(css), 'global tooltip needs opaque light glass surface + blur(20px)');
	assert.ok(/html\[data-zora-mode="dark"\]\s+\.zora-tooltip[^{]*\{[^}]*background:\s*rgba\(24,\s*24,\s*22,\s*0\.96\)[^}]*backdrop-filter:\s*blur\(20px\)/.test(css), 'global tooltip needs opaque dark glass surface + blur(20px)');
	assert.ok(/\.zora-pm-tooltip\s*\{[^}]*background:\s*rgba\(255,\s*255,\s*255,\s*0\.97\)[^}]*backdrop-filter:\s*blur\(20px\)/.test(css) && /html\[data-zora-mode="dark"\]\s+\.zora-pm-tooltip[^{]*\{[^}]*background:\s*rgba\(24,\s*24,\s*22,\s*0\.96\)[^}]*backdrop-filter:\s*blur\(20px\)/.test(css), 'topology tooltip needs opaque light/dark glass surface + blur');
	assert.ok(/\.cbi-tooltip\s*\{[^}]*background:\s*rgba\(255,\s*255,\s*255,\s*0\.97\)[^}]*backdrop-filter:\s*blur\(20px\)/.test(css), 'stock OpenWrt tooltip needs opaque light glass surface + blur');
	assert.ok(/\.zora-wp-scrub-track,\s*\.zora-lc-scrub-track\s*\{[^}]*height:\s*22px[^}]*background:\s*transparent[^}]*border:\s*0/.test(css), 'both scrubber tracks must share 22px transparent borderless style');
	assert.ok(/\.zora-lc-scrub-sel\.is-live\s*\{[^}]*rgba\(22,\s*163,\s*74,\s*0\.16\)[^}]*var\(--ok\)/.test(css) && /\.zora-wp-scrub-sel\.is-live\s*\{[^}]*rgba\(22,\s*163,\s*74,\s*0\.16\)[^}]*var\(--ok\)/.test(css), 'both scrubbers must use green live selection tint');
	assert.ok(!/\.zora-lc-scrubber\s*\{[^}]*height:\s*28px/.test(css) && /\.zora-wp-scrubber\s*\{[^}]*gap:\s*2px/.test(css) && /\.zora-lc-scrubber\s*\{[^}]*gap:\s*2px/.test(css), 'scrubbers must align with gap 2px and no fixed 28px height');
	assert.ok(/\.zora-wp-scrub-ticks,\s*\.zora-lc-scrub-ticks\s*\{[^}]*font-size:\s*9\.5px[^}]*line-height:\s*11px/.test(css), 'both scrubbers must share 3-tick mono row typography');
	assert.ok(liveSrc.includes('zora-lc-scrub-track') && liveSrc.includes('zora-lc-scrub-ticks') && liveSrc.includes('fmtScrubTick') && widgetsSrc.includes('zora-wp-scrub-ticks') && widgetsSrc.includes('fmtWpScrubTick'), 'both charts must render 3-tick scrubber rows');
	assert.ok(/\.zora-lc-chart-head\s*\{[^}]*display:\s*flex[^}]*justify-content:\s*space-between[^}]*height:\s*28px/.test(css) && /\.zora-lc-chart-head,\s*\.zora-lc-detail\s*\{[^}]*height:\s*36px/.test(css), 'Real-Time detail+ranges row must match Latency layout and keep fixed height');
	assert.ok(/\.zora-wp-sites\.is-mode-proxy\s+\.zora-wp-site\[data-wp-grp="direct"\][^{]*\{[^}]*opacity:\s*0\.32[^}]*filter:\s*saturate\(0\.25\)/.test(css) && /\.zora-wp-sites\.is-mode-direct\s+\.zora-wp-site\[data-wp-grp="proxy"\]/.test(css), 'Latency site dimming CSS missing');
	assert.ok(/\.zora-icon-pill\.is-spinning svg\s*\{[^}]*animation:/.test(css) && /@keyframes zoraWpSpin/.test(css) && /prefers-reduced-motion[\s\S]*?zoraWpSpin/.test(css), 'probe spinning animation + reduced-motion guard missing');
	assert.ok(/\.zora-ts-view-seg\s*\{/.test(css) && /\.zora-ts-dev-card\s*\{/.test(css) && /\.zora-ts-app-card\s*\{/.test(css), 'hierarchical Time-Slice card CSS missing');
	assert.ok(/\.zora-ts-app\s*\{/.test(css) && /\.zora-ts-app-flows\s*\{/.test(css) && /\.zora-ts-subflow\s*\{/.test(css), 'nested app/flow CSS missing');
	assert.ok(/\.zora-ts-route-pill\.is-direct\s*\{[^}]*var\(--direct-down\)/.test(css) && /\.zora-ts-route-pill\.is-proxy\s*\{[^}]*var\(--proxy-down\)/.test(css) && /\.zora-ts-route-pill\.is-mixed\s*\{/.test(css), 'route pill semantic CSS missing');
	assert.ok(/@media \(max-width: 560px\)\s*\{[\s\S]*?\.zora-ts-dev-head[\s\S]*?\.zora-ts-app-flows/.test(css), '<=560px mobile wrapping CSS missing');
	assert.ok(/html\[data-zora-mode="dark"[\s\S]*?\.zora-ts-dev-card\s*\{/.test(css), 'hierarchical cards need dark theme styling');
	// Backend hierarchical schema + history nesting + 1m ring / disk archive assertions.
	const timesliceSrc = fs.readFileSync(path.join(REPO_ROOT, 'zorad/crates/zora-core/src/timeslice.rs'), 'utf8');
	const schedulerSrc = fs.readFileSync(path.join(REPO_ROOT, 'zorad/crates/zora-core/src/scheduler.rs'), 'utf8');
	const settingsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings.js'), 'utf8');
	assert.ok(timesliceSrc.includes('pub const TOP_CLIENT_APPS: usize = 8;') && timesliceSrc.includes('pub const TOP_FLOWS: usize = 50;'), 'TOP_CLIENT_APPS=8 / TOP_FLOWS=50 missing');
	assert.ok(timesliceSrc.includes('pub struct MinuteSliceRing'), 'MinuteSliceRing missing in timeslice.rs');
	assert.ok(settingsSrc.includes('timeslice_archive_days') && settingsSrc.includes('zora-sp-ts-archive') && settingsSrc.includes('timeslice_archive'), 'timeslice_archive_days UI/storage wiring missing in settings.js');
	assert.ok(overviewSrc.includes("source === 'archive_1m'") && overviewSrc.includes('ret.archive_oldest_ts') && overviewSrc.includes('ret.archive_days') && /\.zora-ts-badge\.is-archive\s*\{/.test(css), 'archive_1m drawer badge/retention support missing');
	assert.ok(timesliceSrc.includes('pub struct SliceClientApp') && timesliceSrc.includes('pub apps: Vec<SliceClientApp>') && timesliceSrc.includes('pub dn_bps: u64') && timesliceSrc.includes('pub up_bps: u64') && timesliceSrc.includes('pub bytes: u64'), 'SliceClientApp / SliceClient nested fields missing');
	assert.ok(timesliceSrc.includes('test_record_tick_snapshot_sorts_and_caps_client_apps') && timesliceSrc.includes('test_history_window_builds_nested_client_apps_with_routes'), 'Rust nested timeslice tests missing');
	assert.ok(schedulerSrc.includes('SliceClientApp') && schedulerSrc.includes('TOP_CLIENT_APPS') && schedulerSrc.includes('client_apps'), 'scheduler per-device app aggregation missing');
});

check('P6.19 Semantic traffic palettes + multi-WAN/LAN/VLAN colors: CSS light/dark, validation, prepaint, repaint, gating', () => {
	const css = fs.readFileSync(CASCADE_CSS_PATH, 'utf8');
	const headerSrc = fs.readFileSync('luci-theme-zora/ucode/template/themes/zora/header.ut', 'utf8');
	const sysauthSrc = fs.readFileSync('luci-theme-zora/ucode/template/themes/zora/sysauth.ut', 'utf8');
	const rpcSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/rpc.js'), 'utf8');
	const settingsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings.js'), 'utf8');
	const liveChartSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/live_chart.js'), 'utf8');
	const paletteSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/palette.js'), 'utf8');
	const rpcRust = fs.readFileSync(path.join(REPO_ROOT, 'zorad/crates/zora-core/src/rpc_write_config.rs'), 'utf8');

	// 1) CSS preset blocks exist for light + dark-calibrated themes with distinct 4-channel values.
	const presetExpect = {
		contrast: {
			light: ['#1D4ED8', '#6D28D9', '#D97706', '#E11D48'],
			dark: ['#60A5FA', '#A78BFA', '#FBBF24', '#FB7185']
		},
		colorblind: {
			light: ['#0072B2', '#009E73', '#E69F00', '#CC79A7'],
			dark: ['#56B4E9', '#34D3A8', '#F6B843', '#E48FB8']
		},
		soft: {
			light: ['#5B6B8C', '#6E8F7E', '#B3986A', '#B07F84'],
			dark: ['#9FB0C8', '#A8C4B4', '#D6C29A', '#D4A7AB']
		}
	};
	// Default palette values still live on :root and dark root.
	assert.ok(/--direct-down:\s*#2563D8/.test(css) && /--proxy-down:\s*#0D9488/.test(css) && /--direct-up:\s*#C46A15/.test(css) && /--proxy-up:\s*#C85A78/.test(css), 'default light traffic colors must remain Blue/Teal/Amber/Rose');
	assert.ok(/--direct-down:\s*#6496FF/.test(css) && /--proxy-down:\s*#2DD4BF/.test(css) && /--direct-up:\s*#F0A658/.test(css) && /--proxy-up:\s*#F28CA6/.test(css), 'default dark traffic colors must remain calibrated');
	const vars = ['--direct-down', '--proxy-down', '--direct-up', '--proxy-up'];
	for (const [id, exp] of Object.entries(presetExpect)) {
		const lightRe = new RegExp(`html\\[data-zora-palette="${id}"\\]\\s*\\{([^}]*)\\}`);
		const darkRe = new RegExp(`html\\[data-zora-mode="dark"\\]\\[data-zora-palette="${id}"\\][^{]*\\{([^}]*)\\}`);
		const lm = css.match(lightRe), dm = css.match(darkRe);
		assert.ok(lm, `missing light palette block for ${id}`);
		assert.ok(dm, `missing dark-calibrated palette block for ${id}`);
		vars.forEach((v, i) => {
			assert.ok(new RegExp(`${v}:\\s*${exp.light[i]}`).test(lm[1]), `${id} light ${v} mismatch`);
			assert.ok(new RegExp(`${v}:\\s*${exp.dark[i]}`).test(dm[1]), `${id} dark ${v} mismatch`);
		});
	}
	assert.ok(!/html\[data-zora-palette="default"\]\s*\{/.test(css) || /html\[data-zora-palette="default"\]\s*\{[^}]*--direct-down:\s*#2563D8/.test(css), 'default palette should rely on :root values without conflicting overrides');

	// 2) Palette module validation + deterministic interface coloring.
	const sb = createLuciSandbox();
	const pal = sb.load('zora.palette');
	assert.equal(Array.isArray(pal.PRESETS) && pal.PRESETS.length, 4, 'expected 4 preset cards');
	assert.equal(pal.ALL_PALETTES.length, 5, 'expected 4 presets + custom');
	for (const [id, exp] of Object.entries(presetExpect)) {
		assert.equal(JSON.stringify(pal.presetSwatches(id, false)), JSON.stringify(exp.light), `palette metadata light mismatch ${id}`);
		assert.equal(JSON.stringify(pal.presetSwatches(id, true)), JSON.stringify(exp.dark), `palette metadata dark mismatch ${id}`);
	}
	assert.equal(pal.normalizePalette('CONTRAST'), 'contrast');
	assert.equal(pal.normalizePalette('nope'), 'default');
	assert.equal(pal.normalizePalette('custom'), 'custom');
	for (const ok of ['#112233', '#AABBCC', '#ddeeff']) assert.equal(pal.isHexColor(ok), true, `hex should validate: ${ok}`);
	for (const bad of ['112233', '#12345', '#1234567', '#GGGGGG', 'rgb(0,0,0)', '#11223344', null, 123]) assert.equal(pal.isHexColor(bad), false, `hex must reject: ${bad}`);
	const validCustom = { direct_down: '#112233', proxy_down: '#445566', direct_up: '#AABBCC', proxy_up: '#ddeeff' };
	assert.equal(JSON.stringify(pal.normalizeCustomPalette(validCustom)), JSON.stringify(validCustom));
	assert.equal(pal.normalizeCustomPalette({ direct_down: '#112233', proxy_down: '#445566', direct_up: '#AABBCC' }), null, 'missing channel must reject');
	assert.equal(pal.normalizeCustomPalette({ ...validCustom, extra: '#000000' }), null, 'extra channel must reject');
	assert.equal(pal.normalizeCustomPalette({ ...validCustom, direct_up: '#12345' }), null, 'invalid hex channel must reject');
	assert.equal(pal.normalizeCustomPalette(JSON.stringify(validCustom)).proxy_up, '#ddeeff');
	assert.equal(pal.normalizeCustomPalette('not json'), null);
	// Interface normalization bounds + validation.
	const ifaceMap = { 'pppoe-wan': '#112233', wan2: '#445566', 'br-lan.10': '#AABBCC', wg0: '#ddeeff' };
	assert.equal(JSON.stringify(pal.normalizeIfaceColors(ifaceMap)), JSON.stringify(ifaceMap));
	assert.equal(pal.normalizeIfaceColors({ 'bad iface': '#112233' }), null);
	assert.equal(pal.normalizeIfaceColors({ 'wan0': '#12345' }), null);
	assert.equal(pal.normalizeIfaceColors('{bad json'), null);
	const tooMany = {};
	for (let i = 0; i < 33; i++) tooMany['iface' + i] = '#112233';
	assert.equal(pal.normalizeIfaceColors(tooMany), null, 'more than 32 iface colors must reject');
	// #12 virtual tunnel/container interfaces must be filtered; br-lan + br-lan.<id> kept.
	assert.equal(pal.isVirtualInterface('lo'), true);
	assert.equal(pal.isVirtualInterface('wg0'), true);
	assert.equal(pal.isVirtualInterface('wg-home'), true);
	assert.equal(pal.isVirtualInterface('docker0'), true);
	assert.equal(pal.isVirtualInterface('veth9a8b'), true);
	assert.equal(pal.isVirtualInterface('tailscale0'), true);
	assert.equal(pal.isVirtualInterface('utun3'), true);
	assert.equal(pal.isVirtualInterface('br-0242ac110002'), true, 'Docker br-<hex> bridge must be filtered');
	assert.equal(pal.isVirtualInterface('br-lan'), false);
	assert.equal(pal.isVirtualInterface('br-lan.10'), false);
	const filtered = pal.classifyInterfaces({ interfaces: ['pppoe-wan', 'wg0', 'docker0', 'veth123', 'tailscale0', 'utun3', 'lo', 'br-0242ac110002', 'br-lan', 'br-lan.20'] });
	assert.equal(JSON.stringify(filtered.wans), JSON.stringify(['pppoe-wan']), 'virtual tunnels must not create extra WANs');
	assert.equal(JSON.stringify(filtered.lans), JSON.stringify(['br-lan', 'br-lan.20']), 'Docker/tunnel vifs must not create extra LANs; VLAN kept');
	assert.equal(JSON.stringify(filtered.vlans), JSON.stringify(['br-lan.20']));
	const singleHousehold = pal.classifyInterfaces({ gateway: { wan_dev: 'pppoe-wan', lan_dev: 'br-lan', lan_devs: ['br-lan', 'wg0', 'docker0', 'veth9a8b', 'br-abcdef123456', 'tailscale0', 'utun2', 'lo'] } });
	assert.equal(JSON.stringify(singleHousehold.wans), JSON.stringify(['pppoe-wan']));
	assert.equal(JSON.stringify(singleHousehold.lans), JSON.stringify(['br-lan']));
	assert.equal(pal.shouldShowIfaceColors(singleHousehold), false, 'single-WAN/LAN with WireGuard/Docker must hide iface colors');
	assert.equal(pal.shouldShowIfaceColors(['wan', 'wg0'], ['br-lan', 'docker0', 'lo']), false, 'raw virtual interface arrays must not trigger iface colors');
	// #5 adaptHexForMode helper preserves hue but fixes contrast in Light/Dark.
	assert.equal(typeof pal.adaptHexForMode, 'function', 'adaptHexForMode must be exported');
	const lumOf = (h) => {
		const n = parseInt(h.slice(1), 16), c = [n >> 16 & 255, n >> 8 & 255, n & 255].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
		return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
	};
	const darkLift = pal.adaptHexForMode('#101010', true);
	const lightTame = pal.adaptHexForMode('#FFFF00', false);
	assert.ok(pal.isHexColor(darkLift) && darkLift !== '#101010', 'dark mode must lift overly dark custom hex');
	assert.ok(lumOf(darkLift) > lumOf('#101010') && lumOf(darkLift) >= 0.17, 'lifted dark color must reach comfortable relative luminance');
	assert.ok(pal.isHexColor(lightTame) && lightTame !== '#FFFF00', 'light mode must tame overly bright custom hex');
	assert.ok(lumOf(lightTame) < lumOf('#FFFF00') && lumOf(lightTame) <= 0.39, 'tamed light color must reduce bright luminance');
	assert.equal(pal.adaptHexForMode('not-a-color', true), 'not-a-color', 'invalid hex must pass through safely');
	const greenLight = pal.adaptHexForMode('#00FF00', false);
	const gn = parseInt(greenLight.slice(1), 16);
	assert.ok((gn >> 8 & 255) > (gn >> 16 & 255) && (gn >> 8 & 255) > (gn & 255), 'adaptHexForMode must preserve green hue while darkening');
	const adaptedAll = pal.adaptCustomPaletteForMode(validCustom, true);
	assert.equal(JSON.stringify(Object.keys(adaptedAll)), JSON.stringify(pal.CUSTOM_KEYS), 'adaptCustomPaletteForMode must cover all 4 channels');
	// Single WAN + single LAN must hide the section.
	const single = pal.classifyInterfaces({ gateway: { wan_dev: 'wan', lan_dev: 'br-lan', lan_devs: ['br-lan'] } });
	assert.equal(JSON.stringify(single.wans), JSON.stringify(['wan']));
	assert.equal(pal.shouldShowIfaceColors(single.wans, single.lans), false, 'single WAN/LAN must hide iface colors');
	assert.equal(pal.shouldShowIfaceColors({ wans: ['wan'], lans: ['br-lan'] }), false);
	// Multi-WAN + multi-LAN/VLAN (one virtual VLAN beyond primary LAN) must show.
	const multi = pal.classifyInterfaces({ interfaces: ['pppoe-wan', 'wan2', 'eth1', 'br-lan', 'br-lan.10', 'wg0'] });
	assert.equal(JSON.stringify(multi.wans), JSON.stringify(['pppoe-wan', 'wan2']), 'multi-WAN interfaces must classify + sort');
	assert.ok(multi.vlans.includes('br-lan.10'), 'VLAN interface must be classified');
	assert.ok(multi.lans.length > 1, 'multi-LAN/VLAN must produce >1 lans');
	assert.equal(pal.shouldShowIfaceColors(multi.wans, multi.lans), true, 'multi-WAN must show section');
	assert.equal(pal.shouldShowIfaceColors(multi), true, 'group object overload must show section');
	const vlanOnly = pal.classifyInterfaces({ gateway: { wan_dev: 'wan', lan_dev: 'br-lan', lan_devs: ['br-lan', 'br-lan.10'] } });
	assert.equal(pal.shouldShowIfaceColors(vlanOnly), true, 'main LAN + VLAN must show section');
	// Deterministic colors by sorted interface list; independent of input order; overrides honored.
	const multi2 = pal.classifyInterfaces({ interfaces: ['wg0', 'br-lan.10', 'wan2', 'eth1', 'br-lan', 'pppoe-wan'] });
	const colors1 = Array.from(multi.all).map((n) => pal.ifaceColor(n, multi.all));
	const colors2 = Array.from(multi2.all).map((n) => pal.ifaceColor(n, multi2.all));
	assert.equal(JSON.stringify(colors1), JSON.stringify(colors2), 'interface colors must be deterministic regardless of input order');
	assert.equal(new Set(colors1).size, colors1.length, 'first multi-interface colors should be distinct');
	assert.equal(pal.ifaceColor('pppoe-wan', multi.all, { 'pppoe-wan': '#112233' }), '#112233', 'user override must win');
	assert.equal(pal.ifaceColor('pppoe-wan', multi.all, { 'pppoe-wan': 'bad' }), colors1[multi.all.indexOf('pppoe-wan')], 'invalid override must fall back to deterministic color');
	const cmap = pal.ifaceColorMap(multi.all, { wan2: '#ABCDEF' });
	assert.equal(cmap.wan2, '#ABCDEF');

	// 3) Zero-flash pre-paint in header.ut AND sysauth.ut.
	for (const [name, src] of [['header.ut', headerSrc], ['sysauth.ut', sysauthSrc]]) {
		assert.ok(src.includes('zora_palette'), `${name} must read zora_palette`);
		assert.ok(src.includes('zora_palette_custom'), `${name} must read zora_palette_custom`);
		assert.ok(src.includes('data-zora-palette'), `${name} must set data-zora-palette`);
		assert.ok(src.includes('data-zora-accent'), `${name} must set data-zora-accent`);
		assert.ok(src.includes("setProperty('--direct-down'") && src.includes("setProperty('--proxy-up'"), `${name} must apply custom vars pre-paint`);
		assert.ok(src.includes('isHex') || src.includes('isPalHex'), `${name} must validate custom hex pre-paint`);
	}
	assert.ok(headerSrc.includes('data-zora-palette="default"') && headerSrc.includes('data-zora-accent="default"'), 'header html root must seed default palette attrs');
	// Verify the prepaint script is inside <head> before cascade.css link (no FOUC).
	const headEnd = headerSrc.indexOf('</head>');
	const palPrepaintIdx = headerSrc.indexOf("setProperty('--direct-down'");
	const cssLinkIdx = headerSrc.indexOf('rel="stylesheet" href="{{ media }}/cascade.css');
	assert.ok(palPrepaintIdx > 0 && cssLinkIdx > palPrepaintIdx && palPrepaintIdx < headEnd, 'palette pre-paint must run before cascade.css in header');

	// 4) Persistence wiring in rpc.js + live repaint listener.
	for (const needle of ['PALETTE_STORAGE_KEY', 'PALETTE_CUSTOM_STORAGE_KEY', 'IFACE_COLORS_STORAGE_KEY', 'getPalette', 'setPalette', 'getPaletteCustom', 'setPaletteCustom', 'getIfaceColors', 'setIfaceColors', 'applyPalette', "'zora:palette-changed'", 'syncRemotePrefs({ palette: p })', 'syncRemotePrefs({ palette_custom: c })', 'syncRemotePrefs({ iface_colors: c })']) {
		assert.ok(rpcSrc.includes(needle), `rpc.js missing palette wiring: ${needle}`);
	}
	assert.ok(rpcSrc.includes('hydrateRemotePrefs') && rpcSrc.includes('p.palette_custom') && rpcSrc.includes('p.iface_colors'), 'hydrateRemotePrefs must sync palette prefs');
	assert.ok(liveChartSrc.includes("'zora:palette-changed'") && liveChartSrc.includes('_onPaletteChanged') && liveChartSrc.includes("removeEventListener('zora:palette-changed'"), 'live_chart must repaint on palette change and cleanup listener');
	assert.ok(rpcSrc.includes('zpalette.adaptHexForMode(c[k], isDark)') && rpcSrc.includes('function _paletteIsDarkMode()'), 'applyPalette must adapt custom colors via adaptHexForMode for current Light/Dark mode');
	assert.ok(rpcSrc.includes("window.addEventListener('zora:theme-changed', function() { _refreshCustomPaletteForTheme(); })") && rpcSrc.includes("function _refreshCustomPaletteForTheme()") && rpcSrc.includes("applyPalette('custom', c, false)"), 'rpc.js must re-apply custom palette on zora:theme-changed');
	// Initial page load with stored custom palette + dark mode must also apply adapted vars.
	const sbDark = createLuciSandbox();
	sbDark.storageMap.set('zora_palette', 'custom');
	sbDark.storageMap.set('zora_palette_custom', JSON.stringify(validCustom));
	sbDark.ctx.document.documentElement.setAttribute('data-zora-mode', 'dark');
	sbDark.ctx.document.documentElement.setAttribute('data-darkmode', 'true');
	sbDark.load('zora.rpc');
	const palDark = sbDark.load('zora.palette');
	assert.equal(sbDark.ctx.document.documentElement.style.getPropertyValue('--direct-down'), palDark.adaptHexForMode(validCustom.direct_down, true), 'stored custom palette must adapt on initial load');
	// Runtime behavior of rpc palette helpers in sandbox.
	const zrpc = sb.load('zora.rpc');
	assert.equal(typeof zrpc.setPalette, 'function');
	assert.equal(typeof zrpc.setPaletteCustom, 'function');
	assert.equal(zrpc.getPalette(), 'default');
	assert.equal(zrpc.setPalette('contrast', true), 'contrast');
	assert.equal(sb.storageMap.get('zora_palette'), 'contrast');
	assert.equal(sb.ctx.document.documentElement.getAttribute('data-zora-palette'), 'contrast');
	assert.equal(sb.ctx.document.documentElement.getAttribute('data-zora-accent'), 'contrast');
	assert.equal(sb.ctx.document.documentElement.style.getPropertyValue('--direct-down'), '');
	assert.equal(zrpc.setPaletteCustom(validCustom, true).direct_up, '#AABBCC');
	assert.equal(JSON.parse(sb.storageMap.get('zora_palette_custom')).direct_down, '#112233');
	assert.equal(zrpc.setPalette('custom', true), 'custom');
	assert.equal(sb.ctx.document.documentElement.style.getPropertyValue('--direct-down'), pal.adaptHexForMode(validCustom.direct_down, false));
	assert.equal(sb.ctx.document.documentElement.style.getPropertyValue('--proxy-up'), pal.adaptHexForMode(validCustom.proxy_up, false));
	// Custom palette adapts per Light/Dark mode and re-applies on theme change hook.
	sb.ctx.document.documentElement.setAttribute('data-zora-mode', 'dark');
	sb.ctx.document.documentElement.setAttribute('data-darkmode', 'true');
	const darkApplied = zrpc.applyPalette('custom', validCustom, true);
	assert.equal(darkApplied.applied.direct_down, pal.adaptHexForMode(validCustom.direct_down, true), 'dark apply must lift custom color');
	assert.equal(sb.ctx.document.documentElement.style.getPropertyValue('--direct-down'), pal.adaptHexForMode(validCustom.direct_down, true));
	assert.notEqual(darkApplied.applied.direct_down, validCustom.direct_down, 'dark mode must lift overly dark custom color');
	sb.ctx.document.documentElement.setAttribute('data-zora-mode', 'light');
	sb.ctx.document.documentElement.setAttribute('data-darkmode', 'false');
	const lightApplied = zrpc.applyPalette('custom', validCustom, true);
	assert.equal(lightApplied.applied.proxy_up, pal.adaptHexForMode(validCustom.proxy_up, false), 'light apply must tame overly bright custom color');
	assert.notEqual(lightApplied.applied.proxy_up, validCustom.proxy_up, 'light mode must darken overly bright custom color');
	assert.equal(sb.ctx.document.documentElement.style.getPropertyValue('--proxy-up'), pal.adaptHexForMode(validCustom.proxy_up, false));
	// Switching back to a preset clears inline custom CSS properties.
	assert.equal(zrpc.setPalette('soft', true), 'soft');
	assert.equal(sb.ctx.document.documentElement.style.getPropertyValue('--direct-down'), '');
	assert.equal(sb.ctx.document.documentElement.style.getPropertyValue('--proxy-up'), '');
	assert.equal(sb.ctx.document.documentElement.getAttribute('data-zora-palette'), 'soft');
	// Invalid custom payload does not overwrite stored custom.
	assert.equal(zrpc.setPaletteCustom({ ...validCustom, direct_up: 'red' }, true), null);
	assert.equal(JSON.parse(sb.storageMap.get('zora_palette_custom')).direct_up, '#AABBCC');
	assert.equal(JSON.stringify(zrpc.setIfaceColors(ifaceMap, true)), JSON.stringify(ifaceMap));
	assert.equal(JSON.stringify(JSON.parse(sb.storageMap.get('zora_iface_colors'))), JSON.stringify(ifaceMap));
	assert.equal(JSON.stringify(zrpc.getIfaceColors()), JSON.stringify(ifaceMap));
	// Expanding to custom with no stored custom falls back to default safely.
	sb.storageMap.delete('zora_palette_custom');
	assert.equal(zrpc.setPalette('custom', true), 'default');
	// Note: load() returns baseclass-derived object; ensure clear reset removes storage.
	assert.equal(JSON.stringify(zrpc.setIfaceColors(null, true)), '{}');
	assert.equal(sb.storageMap.has('zora_iface_colors'), false);
	// Palette change dispatches the window event.
	const origDispatch = sb.ctx.dispatchEvent;
	let seenEvt = null;
	sb.ctx.dispatchEvent = (ev) => { seenEvt = ev; return true; };
	zrpc.setPalette('contrast', true);
	assert.ok(seenEvt && seenEvt.type === 'zora:palette-changed' && seenEvt.detail.palette === 'contrast', 'setPalette must dispatch zora:palette-changed');
	sb.ctx.dispatchEvent = origDispatch;

	// 5) Settings card: 4 preset cards + swatches, expandable custom 4 channels, reset, conditional iface section.
	for (const needle of [
		"secCard(L('流量语义配色', 'Traffic Colors')",
		'data-set-palette=',
		'zora-pal-swatches', 'zora-pal-dot',
		'zpalette.PRESETS.map',
		'zpalette.presetSwatches',
		"L('自定义 4 通道', 'Custom 4 Channels')",
		'data-pal-custom=',
		'id="zora-pal-reset"',
		"L('恢复默认', 'Reset')",
		'id="zora-pal-iface-sec"',
		'id="zora-pal-iface-list"',
		'zpalette.shouldShowIfaceColors',
		'zpalette.classifyInterfaces',
		'zrpc.callSysHealth()',
		'sec.hidden = !show',
		'zrpc.setPaletteCustom(', 'zrpc.setPalette(', 'zrpc.setIfaceColors(',
		'zrpc.applyPalette('
	]) assert.ok(settingsSrc.includes(needle), `settings.js missing palette UI hook: ${needle}`);
	assert.ok(settingsSrc.includes("L('直连↓', 'Direct↓')") && settingsSrc.includes("L('代理↓', 'Proxy↓')") && settingsSrc.includes("L('直连↑', 'Direct↑')") && settingsSrc.includes("L('代理↑', 'Proxy↑')"), '4-channel swatch labels missing');
	// #4 iface color section gated behind explicit false flag + input preview / change persistence.
	assert.ok(settingsSrc.includes('var ENABLE_IFACE_COLOR_UI = false;'), 'iface color UI must be hidden behind explicit false flag');
	assert.ok(settingsSrc.includes('wait until Overview/Gateway consumers render iface colors'), 'flag must document why iface UI is hidden');
	assert.ok(settingsSrc.includes("if (!ENABLE_IFACE_COLOR_UI) { sec.hidden = true; list.innerHTML = ''; return; }"), 'paintIfaceColors must bail out when flag disabled');
	assert.ok(settingsSrc.includes('if (!ENABLE_IFACE_COLOR_UI) {\n\t\t\t\tpaintIfaceColors(null);'), 'syshealth fetch must be gated by flag');
	assert.ok(!settingsSrc.includes('type="color"') && !settingsSrc.includes('zora-pal-color-inp') && !settingsSrc.includes('zora-pal-iface-color'), 'native <input type="color"> must be removed from settings UI');
	assert.ok(settingsSrc.includes('class="zora-pal-custom-field') && settingsSrc.includes('data-pal-custom=') && settingsSrc.includes('data-pal-swatch=') && settingsSrc.includes('data-pal-value='), 'custom channel pills must be single buttons with data hooks');
	assert.ok(settingsSrc.includes('<span class="zora-pal-swatch-ring" aria-hidden="true"></span>') && settingsSrc.includes('zora-pal-hex-lbl mono" data-pal-hex='), 'channel pills must contain span swatch ring + read-only hex label');
	assert.ok(!settingsSrc.includes('zora-pal-hex-inp') && !settingsSrc.includes('syncHexToColor') && !settingsSrc.includes("querySelectorAll('[data-pal-hex]')"), 'duplicate panel hex input/listeners must be removed');
	assert.ok(settingsSrc.includes("querySelectorAll('[data-pal-custom]')") && settingsSrc.includes('openColorPicker(btn, cur,') && settingsSrc.includes('data-cp-hex'), 'clicking pill must open .zora-cp-pop with the single editable hex input');
	assert.ok(settingsSrc.includes('class="zora-pal-swatch-ring zora-pal-iface-swatch-ring" data-iface-color=') && settingsSrc.includes('data-iface-value='), 'iface color swatches must be circular buttons with data hooks');
	assert.ok(settingsSrc.includes('var openColorPicker = function') && settingsSrc.includes('var closeColorPicker = function') && settingsSrc.includes("pop.className = 'zora-cp-pop'"), 'custom Zora color picker open/close helpers missing');
	assert.ok(settingsSrc.includes('zora-cp-sv') && settingsSrc.includes('zora-cp-hue') && settingsSrc.includes('zora-cp-preview') && settingsSrc.includes('zora-cp-hex') && settingsSrc.includes('zora-cp-done') && settingsSrc.includes('zora-cp-presets') && settingsSrc.includes('zora-cp-preset'), 'custom picker SV/hue/preview/hex/done/preset markup missing');
	assert.ok(settingsSrc.includes('data-cp-sv') && settingsSrc.includes('data-cp-hue') && settingsSrc.includes('data-cp-thumb') && settingsSrc.includes('data-cp-hue-thumb') && settingsSrc.includes('data-cp-hex') && settingsSrc.includes('data-cp-done') && settingsSrc.includes('data-cp-preset'), 'custom picker control hooks missing');
	assert.ok(settingsSrc.includes('setPointerCapture') && settingsSrc.includes('pointermove') && settingsSrc.includes('pointerup') && settingsSrc.includes('pointercancel'), 'picker drag pointer events/capture missing');
	assert.ok(settingsSrc.includes("document.addEventListener('keydown', onKey, true)") && settingsSrc.includes("ev.key === 'Escape'") && settingsSrc.includes("window.addEventListener('scroll', onScroll, true)") && settingsSrc.includes("window.addEventListener('resize', onScroll)") && settingsSrc.includes("window.addEventListener('zora:overlays-close', close)") && settingsSrc.includes('self._colorPicker'), 'picker cleanup listeners missing');
	assert.ok(settingsSrc.includes('onPreview: function(hex)') && settingsSrc.includes('onCommit: function(hex)') && settingsSrc.includes('onPaletteInput(false)') && settingsSrc.includes('onPaletteInput(true)'), 'picker preview/commit callbacks missing');
	assert.ok(/if \(persist\) \{[\s\S]*?zrpc\.setPaletteCustom\([^\n]*\)[\s\S]*?zrpc\.setPalette\('custom'[\s\S]*?\} else if \(typeof zrpc\.applyPalette === 'function'\)/.test(settingsSrc), 'preview must only call applyPalette; commit must persist via setPaletteCustom/setPalette');
	// Appearance layout: left stack Appearance, right stack Traffic Colors + Layout.
	assert.ok(/'<div class="zora-settings-stack">' \+\s*secCard\(L\('外观与语言', 'Appearance'\)/.test(settingsSrc), 'Appearance card must be in left settings stack');
	assert.ok(/'<div class="zora-settings-stack">' \+\s*secCard\(L\('流量语义配色', 'Traffic Colors'\)[\s\S]*?secCard\(L\('布局与回退', 'Layout'\)/.test(settingsSrc), 'Traffic Colors + Layout must share right settings stack');
	assert.ok(settingsSrc.includes("L('多 WAN / 多 LAN / VLAN 区分色', 'Multi-WAN / Multi-LAN / VLAN Colors')"), 'conditional iface section label missing');
	assert.ok(/\.zora-pal-card\.is-active\s*\{/.test(css) && /\.zora-pal-swatch-ring\s*\{/.test(css) && /\.zora-pal-iface-sec\[hidden\]\s*\{[^}]*display:\s*none/.test(css), 'palette card CSS missing active ring/swatch button/iface hidden rule');
	// Swatch chip + hex input + live preview bar + quick-pick dots polish.
	assert.ok(settingsSrc.includes('zora-pal-live-bar') && settingsSrc.includes('data-pal-live=') && settingsSrc.includes('zora-pal-live-seg') && settingsSrc.includes('syncPaletteVisuals'), 'live 4-segment preview bar markup/sync missing');
	assert.ok(settingsSrc.includes('zora-pal-swatch-ring') && settingsSrc.includes('data-pal-swatch=') && settingsSrc.includes('data-pal-hex=') && settingsSrc.includes('zora-pal-hex-lbl') && settingsSrc.includes('maxlength="7"'), 'circular swatch ring + read-only hex label + single popover hex input markup missing');
	assert.ok(/syncPaletteVisuals[\s\S]*?hexLbl\.textContent\s*=\s*up/.test(settingsSrc), 'syncPaletteVisuals must update read-only [data-pal-hex] textContent');
	assert.ok(!settingsSrc.includes('paletteQuickHtml') && !settingsSrc.includes('zora-pal-quick-row') && !settingsSrc.includes('data-pal-quick='), 'redundant panel quick-color strip must be removed');
	assert.ok(settingsSrc.includes('zora-cp-presets') && settingsSrc.includes('zora-cp-preset') && settingsSrc.includes('data-cp-preset=') && settingsSrc.includes('palQuickColors.slice(0, 8)') && (settingsSrc.match(/\{ hex: '#[0-9A-Fa-f]{6}', zh:/g) || []).length >= 10, 'quick preset dots must live only inside the .zora-cp-pop glass popover');
	assert.ok(settingsSrc.includes('setActivePalField') && settingsSrc.includes('activePalField') && settingsSrc.includes('aria-invalid') && settingsSrc.includes('hexInp.addEventListener(\'blur\''), 'active channel / hex validation / blur revert behavior missing');
	assert.ok(!settingsSrc.includes('syncHexToColor') && settingsSrc.includes("hexInp.addEventListener('input'") && settingsSrc.includes("hexInp.addEventListener('change'") && settingsSrc.includes("hexInp.addEventListener('blur'"), 'only picker hex input listeners should remain');
	assert.ok(settingsSrc.includes('zora-pal-iface-swatch-ring') && settingsSrc.includes('class="zora-pal-swatch-ring zora-pal-iface-swatch-ring"'), 'iface color picker must reuse circular swatch ring');
	assert.ok(/\.zora-pal-live-bar\s*\{[^}]*display:\s*flex[^}]*height:\s*10px/.test(css) && /\.zora-pal-live-seg\s*\{[^}]*flex:\s*1 1 0/.test(css), 'live preview bar CSS missing');
	assert.ok(/\.zora-pal-swatch-ring\s*\{[^}]*width:\s*24px[^}]*height:\s*24px[^}]*border-radius:\s*50%/.test(css), '24x24 circular swatch ring CSS missing');
	assert.ok(!/\.zora-pal-color-inp/.test(css) && !/\.zora-pal-iface-color/.test(css), 'native color input CSS must be removed');
	assert.ok(/\.zora-pal-swatch-ring\s*\{[^}]*border:\s*0/.test(css) && /\.zora-pal-swatch-ring\s*\{[^}]*appearance:\s*none/.test(css), 'swatch ring must be a clean native-button reset');
	assert.ok(/\.zora-pal-custom-field\s*\{[^}]*padding:\s*7px 10px/.test(css) && /\.zora-pal-custom-field\s*\{[^}]*min-height:\s*0/.test(css) && /\.zora-pal-custom-field\s*\{[^}]*align-items:\s*center/.test(css), 'channel card must be compact single-row (7px 10px, min-height 0, centered)');
	assert.ok(/\.zora-pal-custom-meta\s*\{[^}]*flex-direction:\s*row/.test(css), 'channel label + read-only hex must sit on one compact row');
	assert.ok(/\.zora-pal-custom-field\s*\{[^}]*width:\s*100%/.test(css) && /\.zora-pal-custom-field\s*\{[^}]*appearance:\s*none/.test(css), 'channel pill must be a clean native-button reset');
	assert.ok(!/\.zora-pal-hex-inp/.test(css) && /\.zora-pal-hex-lbl\s*\{[^}]*font-family:\s*var\(--font-mono\)/.test(css) && /\.zora-pal-hex-lbl\s*\{[^}]*font-size:\s*12px/.test(css) && /\.zora-pal-hex-lbl\s*\{[^}]*white-space:\s*nowrap/.test(css), 'read-only hex label mono CSS missing / old hex input CSS must be removed');
	assert.ok(/\.zora-cp-hex\s*\{[^}]*font-family:\s*var\(--font-mono\)/.test(css) && /\.zora-cp-hex\[aria-invalid="true"\]\s*\{[^}]*var\(--danger\)/.test(css), 'picker editable hex input mono / invalid flag CSS missing');
	assert.ok(!/\.zora-pal-quick-(wrap|hint|row|dot)/.test(css), 'redundant panel quick-pick CSS must be removed');
	assert.ok(/\.zora-pal-custom-field\.is-active\s*\{[^}]*var\(--accent-soft\)/.test(css) && /@media \(max-width: 760px\)[\s\S]*?\.zora-pal-custom-grid\s*\{[^}]*repeat\(2,\s*minmax\(0,\s*1fr\)\)/.test(css), 'active channel ring + <=760px 2x2 grid CSS missing');
	// Custom Zora Glass color picker CSS + no native popup.
	assert.ok(/\.zora-cp-pop\s*\{[^}]*position:\s*fixed[^}]*z-index:\s*9600[^}]*border-radius:\s*16px/.test(css), 'picker popover must be fixed z-index 9600 rounded 16px');
	assert.ok(/\.zora-cp-pop\s*\{[^}]*background:\s*var\(--glass-bg[^}]*backdrop-filter:/.test(css), 'picker popover needs glass surface + blur');
	assert.ok(/\.zora-cp-sv\s*\{[^}]*border-radius:\s*10px[^}]*linear-gradient\(to top, #000[^}]*linear-gradient\(to right, #fff/.test(css), 'picker SV square gradients/radius missing');
	assert.ok(/\.zora-cp-hue\s*\{[^}]*height:\s*12px[^}]*border-radius:\s*999px[^}]*linear-gradient\(90deg/.test(css), 'picker hue slider styling missing');
	assert.ok(/\.zora-cp-sv-thumb\s*\{[^}]*border-radius:\s*50%/.test(css) && /\.zora-cp-hue-thumb\s*\{[^}]*border-radius:\s*50%/.test(css) && /\.zora-cp-sv\s*\{[^}]*touch-action:\s*none/.test(css) && /\.zora-cp-hue\s*\{[^}]*touch-action:\s*none/.test(css), 'picker thumbs/touch-action styling missing');
	assert.ok(/\.zora-cp-presets\s*\{/.test(css) && /\.zora-cp-preset\s*\{[^}]*border-radius:\s*50%/.test(css), 'picker preset dots CSS missing');
	// Pure HSV <-> RGB <-> HEX math roundtrip + edge cases.
	const smod = createLuciSandbox().load('zora.settings', ['hexToRgb', 'rgbToHex', 'rgbToHsv', 'hsvToRgb', 'hsvToHex', 'hexToHsv']);
	const cm = smod.locals;
	assert.equal(typeof cm.hexToHsv, 'function', 'color math helpers must be exposed');
	assert.equal(JSON.stringify(cm.hexToRgb('#606AFB')), JSON.stringify({ r: 96, g: 106, b: 251 }));
	assert.equal(cm.rgbToHex(96, 106, 251), '#606AFB');
	assert.equal(cm.hsvToHex(0, 1, 1), '#FF0000');
	assert.equal(cm.hsvToHex(360, 1, 1), '#FF0000');
	assert.equal(cm.hsvToHex(120, 1, 1), '#00FF00');
	assert.equal(cm.hsvToHex(240, 1, 1), '#0000FF');
	assert.equal(cm.hsvToHex(NaN, NaN, NaN), '#000000');
	assert.equal(cm.hsvToHex(-50, 5, -2), '#000000');
	for (const h of ['#606AFB', '#2563D8', '#89E8F0', '#000000', '#FFFFFF', '#FF0000', '#00FF00', '#0000FF']) {
		const hsv = cm.hexToHsv(h);
		assert.equal(cm.hsvToHex(hsv.h, hsv.s, hsv.v), h, `HSV roundtrip failed for ${h}`);
	}
	const hsv606 = cm.hexToHsv('#606AFB');
	assert.ok(hsv606.h > 230 && hsv606.h < 250 && hsv606.s > 0.5 && hsv606.v > 0.9, 'hexToHsv #606AFB out of expected range');
	assert.equal(cm.hexToHsv('bad').v, 0, 'invalid hex must safely return zero HSV');

	// 6) Rust PREF_KEYS + strict validators + tests.
	assert.ok(rpcRust.includes('"palette",') && rpcRust.includes('"palette_custom",') && rpcRust.includes('"iface_colors",') && rpcRust.includes('"site_probes",') && rpcRust.includes('"stun_servers",'), 'PREF_KEYS must export palette keys, site_probes, and stun_servers');
	assert.ok(rpcRust.includes('const PREF_KEYS: [&str; 19]'), 'PREF_KEYS length must be 19');
	assert.ok(rpcRust.includes('fn is_hex_rgb(s: &str) -> bool') && rpcRust.includes('obj.len() > 32') && rpcRust.includes('"invalid palette_custom"') && rpcRust.includes('"invalid iface_colors"'), 'Rust validation for palette_custom/iface_colors missing');
	assert.ok(rpcRust.includes('test_prefsset_palette_custom_and_iface_colors_validation'), 'Rust palette validation test missing');
});

check('P6.22 Bento layout save never poisoned by legacy cadence + immediate Done flush', () => {
	const rpcSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/rpc.js'), 'utf8');
	const overviewSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'view/zora/overview.js'), 'utf8');
	// Hydrate normalizes cadence values back into _remotePrefsCache.
	for (const pair of [
		['poll_sec', 'ppNorm'], ['slow_poll_sec', 'spNorm'], ['dns_poll_sec', 'dpNorm'],
		['history_poll_sec', 'hpNorm'], ['site_probe_sec', 'wpNorm'], ['evlog_poll_sec', 'epNorm']
	]) {
		assert.ok(rpcSrc.includes(`_remotePrefsCache.${pair[0]} = ${pair[1]};`), `hydrateRemotePrefs must write normalized ${pair[0]} back to cache`);
	}
	// Outgoing prefsset sanitizes cadence keys and surfaces backend rejections.
	assert.ok(rpcSrc.includes('var REMOTE_CADENCE_SPEC =') && rpcSrc.includes('function sanitizeRemoteCadence(key, value)'), 'cadence sanitizer missing');
	assert.ok(rpcSrc.includes('res && res.success === false') && rpcSrc.includes("console.warn('[zora] prefsset rejected:'") && rpcSrc.includes("console.warn('[zora] prefsset failed:'"), 'prefsset failures must warn instead of silently swallowing');
	assert.ok(rpcSrc.includes('function saveBentoLayout(layout, skipRemote, immediate)') && rpcSrc.includes('syncRemotePrefs({ bento: layout }, immediate)'), 'saveBentoLayout must support immediate flush');
	assert.ok(overviewSrc.includes('zrpc.saveBentoLayout(self.layout, false, true);'), 'Done editing must flush bento layout immediately');

	// Runtime: legacy remote slow_poll_sec=10 gets normalized; bento save sends valid payload.
	const sent = [];
	const sb = createLuciSandbox({
		rpcHandlers: {
			prefsget: () => ({ __syncThenable: true, value: { prefs: { slow_poll_sec: 10, bento: [{ id: 'clients', w: 4, h: 2, visible: true }], updated_at: 100 } } }),
			prefsset: (payload) => { sent.push(JSON.parse(payload)); return { success: true, prefs: { updated_at: 101 } }; }
		}
	});
	const zrpc = sb.load('zora.rpc');
	zrpc.hydrateRemotePrefs();
	const layout = [{ id: 'clients', w: 4, h: 2, visible: true }];
	zrpc.syncRemotePrefs({ bento: layout }, true);
	assert.equal(sent.length, 1, 'immediate prefsset must fire synchronously');
	assert.equal(sent[0].slow_poll_sec, 15, 'legacy slow_poll_sec=10 must be coerced to 15 before sending');
	assert.equal(sent[0].bento[0].id, 'clients', 'bento payload must survive');
	// Invalid cadence patch is sanitized on cache write and in outgoing payload.
	zrpc.syncRemotePrefs({ bento: layout, slow_poll_sec: 10, dns_poll_sec: 999 }, true);
	assert.equal(sent.length, 2);
	assert.equal(sent[1].slow_poll_sec, 15);
	assert.equal(sent[1].dns_poll_sec, 3);
	// saveBentoLayout(..., true) flushes immediately without waiting for debounce timer.
	sent.length = 0;
	const newLayout = [{ id: 'gateway', w: 4, h: 2, visible: true }];
	zrpc.saveBentoLayout(newLayout, false, true);
	assert.equal(sent.length, 1, 'saveBentoLayout immediate=true must flush now');
	assert.equal(sent[0].bento[0].id, 'gateway');
	assert.equal(sent[0].slow_poll_sec, 15);
	zrpc.saveBentoLayout(newLayout, false);
	assert.equal(sent.length, 1, 'debounced save must not flush synchronously');
});

check('P6.23 Dashboard header-left 3-tier primitives: live status, unified badge-pill, muted meta, Apps/QoS wrappers', () => {
	const css = fs.readFileSync(CASCADE_CSS_PATH, 'utf8');
	const widgetsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/widgets.js'), 'utf8');
	const overviewSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'view/zora/overview.js'), 'utf8');
	const proxySrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/proxy_map.js'), 'utf8');
	// Live status tier: Latency + Domains use .zora-card-status + .zora-status-dot (no bespoke pill box).
	assert.ok(widgetsSrc.includes("'class': 'zora-card-status', id: 'zora-wp-grade'") && widgetsSrc.includes("E('span', { 'class': 'zora-status-dot', 'aria-hidden': 'true' })") && widgetsSrc.includes("gradeEl.className = 'zora-card-status'"), 'Latency #zora-wp-grade must use .zora-card-status + dot');
	assert.ok(!/\.zora-wp-grade\s*\{/.test(css) && !/\.zora-wp-grade\.is-(ok|warn|danger)/.test(css), 'Latency grade bespoke pill CSS must be removed');
	assert.ok(widgetsSrc.includes('if (gradeEl) gradeEl.hidden = true;'), 'Latency grade must hide cleanly in history mode');
	assert.ok(widgetsSrc.includes("'class': 'zora-card-status', id: 'zora-dr-health-pill'") && widgetsSrc.includes("pill.className = 'zora-card-status'"), 'Domains #zora-dr-health-pill must use .zora-card-status');
	assert.ok(!/\.zora-dr-health-pill\s*\{/.test(css), 'Domains bespoke health pill box CSS must be removed');
	assert.ok(widgetsSrc.includes("role: 'status', tabindex: '0'") && widgetsSrc.includes("pill.setAttribute('data-tip', fullTip)"), 'Domains health status must keep role/tabindex/data-tip');
	// Mode/engine/granularity tier: unified .badge-pill 20px flat soft tint.
	assert.ok(overviewSrc.includes("'id': 'zora-wan-mode', 'class': 'badge-pill is-accent'") && overviewSrc.includes("wanModeEl.className = 'badge-pill' + (honkOn ? ' is-accent' : '')") && !/zora-wan-mode[^\n]*zora-card-status/.test(overviewSrc), 'Clients #zora-wan-mode must use .badge-pill.is-accent/neutral, not .zora-card-status');
	assert.ok(/\.badge-pill,\s*\.status-pill\s*\{[^}]*height:\s*20px[^}]*min-height:\s*20px[^}]*border-radius:\s*999px[^}]*font-size:\s*var\(--fs-xs\)[^}]*line-height:\s*18px[^}]*box-shadow:\s*none/.test(css), 'unified .badge-pill must be 20px height, 999px radius, fs-xs, flat no heavy shadow');
	assert.ok(/\.badge-pill\.is-accent,\s*\.status-pill\.is-accent\s*\{[^}]*background:\s*var\(--accent-soft\)[^}]*box-shadow:\s*none/.test(css), 'badge-pill semantic variants must use flat soft tint');
	for (const id of ['zora-pm-engine-badge', 'zora-lf-mode', 'zora-ad-mode', 'zora-orb-upd-pill']) {
		assert.ok((overviewSrc + widgetsSrc + proxySrc).includes(id), `mode/engine badge missing: ${id}`);
	}
	// Secondary meta tier: muted plain text + CSS-class AutoDirect help icon.
	assert.ok(overviewSrc.includes("'class': 'mono wan-iface zora-wan-if zora-muted-note', 'id': 'zora-wan-iface'") && overviewSrc.includes("'class': 'orb-live-tag mono tabular zora-muted-note', 'id': 'zora-orb-live-tag'") && overviewSrc.includes("'class': 'zora-tr-head-summary tabular zora-muted-note', 'id': 'zora-tr-head-summary'") && overviewSrc.includes("'class': 'mono zora-muted-note zora-orb-ver', 'id': 'zora-orb-ver'"), 'secondary meta elements must carry .zora-muted-note');
	assert.ok(/#zora-orb-ver,\s*#zora-orb-live-tag,\s*#zora-tr-head-summary,\s*#zora-wan-iface\s*\{[^}]*font-size:\s*var\(--fs-xs\)[^}]*color:\s*var\(--ink-muted\)/.test(css), 'secondary meta must stay fs-xs muted');
	assert.ok(widgetsSrc.includes("'class': 'zora-ad-hint', id: 'zora-ad-hint', title: adHint, 'aria-label': adHint, tabindex: '0'") && !widgetsSrc.includes("id: 'zora-ad-hint', title: adHint, 'aria-label': adHint, tabindex: '0', style:"), 'AutoDirect help icon must use CSS class instead of inline styles');
	assert.ok(/\.zora-ad-hint\s*\{[^}]*width:\s*15px[^}]*height:\s*15px[^}]*border-radius:\s*50%[^}]*color:\s*var\(--ink-muted\)/.test(css), 'AutoDirect help icon CSS missing');
	// Header-left structural parity + Apps/QoS wrappers.
	assert.ok(/\.card-head-left\s*\{[^}]*display:\s*flex[^}]*align-items:\s*center[^}]*gap:\s*6px[^}]*flex-wrap:\s*nowrap[^}]*min-width:\s*0/.test(css), 'card-head-left alignment must be unified flex/center/gap6/nowrap');
	assert.ok(/E\('div', \{ 'class': 'card-head-left' \}, \[E\('h2', \{ 'class': 'card-title' \}, meta\.title\)[\s\S]{0,3000}?appsBody/.test(overviewSrc), 'Apps h2.card-title must be wrapped in .card-head-left');
	assert.ok(/if \(id === 'qos'\) \{[\s\S]*?E\('div', \{ 'class': 'card-head-left' \}, \[E\('h2', \{ 'class': 'card-title' \}, meta\.title\)\]\)[\s\S]*?zora-qos-widget-body/.test(overviewSrc), 'QoS h2.card-title must be wrapped in .card-head-left');
});

check('P6.24 AutoDirect excluded domains searchable table: no textarea, search, normalize/dedup, remove, dirty, array payload', () => {
	const settingsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings.js'), 'utf8');
	const widgetsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/widgets.js'), 'utf8');
	const css = fs.readFileSync(CASCADE_CSS_PATH, 'utf8');
	// Textarea replaced by structured searchable table/list.
	assert.ok(!settingsSrc.includes('zora-ad-set-excl') && !/<textarea[^>]*zora-ad-set-excl/.test(settingsSrc), 'Auto-Direct exclude textarea must be removed');
	for (const id of ['zora-ad-excl-wrap', 'zora-ad-excl-count', 'zora-ad-excl-search', 'zora-ad-excl-input', 'zora-ad-excl-add-btn', 'zora-ad-excl-list']) {
		assert.ok(settingsSrc.includes(id), `exclude table id missing: ${id}`);
	}
	for (const copy of ['已排除 ', 'excluded', '搜索排除域名…', 'Search excluded domains…', '添加', 'Add', '暂无排除域名', 'No excluded domains yet', '没有匹配的域名', 'No matching domains']) {
		assert.ok(settingsSrc.includes(copy), `exclude table copy missing: ${copy}`);
	}
	// Normalization/validation/dedup and state wiring.
	assert.ok(settingsSrc.includes('normalizeAdExclDomain') && settingsSrc.includes('isValidAdExclDomain'), 'exclude normalize/validate helpers missing');
	assert.ok(settingsSrc.includes("s.replace(/^[a-z][a-z0-9+.-]*:\\/\\//, '')") && settingsSrc.includes("s = s.replace(/^\\/+/, '');") && settingsSrc.includes("s = s.split(/[\\/?#]/)[0] || '';") && settingsSrc.includes("s = s.replace(/\\s+/g, '');"), 'exclude normalization must strip protocol/path/whitespace');
	assert.ok(settingsSrc.includes("s.indexOf('.') < 0") && settingsSrc.includes('s.length > 128'), 'exclude validation must reject empty/no-dot/oversized values');
	assert.ok(settingsSrc.includes('if (adExclState.indexOf(clean) >= 0)') && settingsSrc.includes('Domain already excluded: '), 'exclude dedup must toast');
	assert.ok(settingsSrc.includes('adExclState.push(clean)') && settingsSrc.includes('adExclState.splice(idx, 1)'), 'exclude add/remove must mutate shared state');
	assert.ok(settingsSrc.includes("data-ad-excl-remove=") && settingsSrc.includes('is-ico zora-act-ico is-danger-txt') && settingsSrc.includes('AD_TRASH_SVG'), 'exclude row remove must use compact red icon button');
	assert.ok(settingsSrc.includes('adExclSearch') && settingsSrc.includes("adExclState.filter(function(d) { return !q || d.indexOf(q) >= 0; })"), 'exclude search filter missing');
	// Dirty tracking: typing add/search must not dirty; add/remove mark save button dirty.
	assert.ok(settingsSrc.includes("'zora-ad-excl-search': 1, 'zora-ad-excl-input': 1"), 'exclude inputs must be skipped by generic dirty tracker');
	assert.ok(settingsSrc.includes('var markAdExclDirty = function()') && settingsSrc.includes("sb.classList.add('is-dirty'); self.updateDirtyBar();"), 'exclude mutations must mark dirty');
	assert.ok(/markAdExclDirty\(\);[\s\S]{0,80}renderAdExclTable\(\)/.test(settingsSrc), 'exclude add/remove must mark dirty and re-render');
	// Save payload remains string[] with zero backend schema change.
	assert.ok(settingsSrc.includes('payload.exclude = adExclState.slice();'), 'save payload must send exclude as array');
	assert.ok(!settingsSrc.includes('exclRaw.split'), 'old textarea parsing must be removed');
	assert.ok(/var exList = Array\.isArray\(c\.exclude\)[\s\S]{0,400}renderAdExclTable\(\)/.test(settingsSrc), 'syncAutoDirectUi must refresh exclude table state');
	// Light/Dark token styles + responsive <=560px.
	for (const sel of ['.zora-ad-probe-res', '.zora-ad-probe-res.is-ok', '.zora-ad-probe-res.is-fail', '.zora-ad-excl', '.zora-ad-excl-head', '.zora-ad-excl-search', '.zora-ad-excl-add', '.zora-ad-excl-list', '.zora-ad-excl-row', '.zora-ad-excl-dom', '.zora-ad-excl-empty']) {
		assert.ok(css.includes(sel), `AutoDirect CSS missing: ${sel}`);
	}
	assert.ok(/\.zora-ad-excl-list\s*\{[^}]*max-height:\s*260px[^}]*overflow-y:\s*auto/.test(css), 'exclude list must scroll within 260px');
	assert.ok(/\.zora-ad-probe-res\.is-ok\s*\{[^}]*color:\s*var\(--ok\)[^}]*background:\s*var\(--ok-soft\)/.test(css) && /\.zora-ad-probe-res\.is-fail\s*\{[^}]*color:\s*var\(--danger\)[^}]*background:\s*var\(--danger-soft\)/.test(css), 'probe result pills must use semantic tokens');
	assert.ok(widgetsSrc.includes('!hasActiveProbe') && widgetsSrc.includes('self._adDryOpen || (self._adDryPending && !self._adDryDismissed)'), 'probe_one must not auto-expand dry-run preview box or spin dry-run button');
	assert.ok(widgetsSrc.includes('<div class="zora-ad-sub"><span class="zora-muted-note tabular zora-ad-meta">') && /\.zora-ad-sub\s*\{[^}]*height:\s*18px[^}]*flex-wrap:\s*nowrap/.test(css) && /\.zora-ad-probe-res\s*\{[^}]*display:\s*inline-block[^}]*height:\s*18px[^}]*text-overflow:\s*ellipsis/.test(css), 'probe result pill must stay inline on row 2 without growing row height');
	assert.ok(/@media \(max-width:\s*560px\)\s*\{[\s\S]{0,220}\.zora-ad-excl-search\s*\{[^}]*flex-basis:\s*100%/.test(css), 'exclude table needs <=560px responsive rule');
});

check('P6.25 Apps custom date calendar + AutoDirect manual policy group route_to', () => {
	const rpcSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/rpc.js'), 'utf8');
	const overviewSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'view/zora/overview.js'), 'utf8');
	const widgetsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/widgets.js'), 'utf8');
	const css = fs.readFileSync(CASCADE_CSS_PATH, 'utf8');
	assert.ok(rpcSrc.includes("callAppStats: ['appstats', 'range,start,end']"), 'callAppStats must accept start/end');
	assert.ok(rpcSrc.includes("callAutoDirectAct: ['autodirectact', 'action,target,group', 1]"), 'callAutoDirectAct must accept group');
	assert.ok(overviewSrc.includes("id': 'zora-apps-range-btn") && overviewSrc.includes('_openAppsCalPopover') && overviewSrc.includes('zui.mountRangeCalendar') && overviewSrc.includes('avail_days'), 'Apps card must mount shared range calendar popover with avail_days');
	assert.ok(overviewSrc.includes("this._fetchAppsForRange") || overviewSrc.includes("zrpc.callAppStats('custom', startDate, endDate)"), 'Apps calendar Apply must query custom start/end');
	assert.ok(widgetsSrc.includes("callAutoDirectAct('route_to', domName, grp)") && widgetsSrc.includes('zora-ad-route-pop') && widgetsSrc.includes("Array.isArray(d.groups)"), 'AutoDirect row must open dynamic policy group routing menu');
	assert.ok(css.includes('.zora-ad-route-pop') && /zora-ad-route-item\s*\{[^}]*flex-shrink:\s*0[^}]*min-height:\s*32px/.test(css) && css.includes('.zora-apps-cal-btn'), 'CSS styles for route menu (non-shrinking 32px items) and apps calendar missing');
});

check('P6.26 Optional Liquid Glass surface: SSR seed, pre-paint hydration, Light/Dark & reduced-transparency CSS', () => {
	const headerSrc = fs.readFileSync(path.join(REPO_ROOT, 'luci-theme-zora/ucode/template/themes/zora/header.ut'), 'utf8');
	const css = fs.readFileSync(CASCADE_CSS_PATH, 'utf8');
	const rules = parseCssRules(css);

	// 1) header.ut SSR reads pj.surface from ui_prefs.json and seeds data-zora-surface on <html>.
	assert.ok(/let\s+srv_surface\s*=\s*'flat'/.test(headerSrc), 'header.ut must initialize srv_surface to flat');
	assert.ok(/pj\.surface\s*==\s*'flat'\s*\|\|\s*pj\.surface\s*==\s*'liquid'/.test(headerSrc), 'header.ut must validate pj.surface against flat|liquid');
	assert.ok(/<html\b[^>]*data-zora-surface="\{\{\s*srv_surface\s*\}\}"/.test(headerSrc), 'header.ut <html> root must seed data-zora-surface from srv_surface');

	// 2) Pre-paint script hydrates zora_surface from localStorage BEFORE cascade.css loads (zero FOUC).
	const headEnd = headerSrc.indexOf('</head>');
	const surfPrepaintIdx = headerSrc.indexOf("localStorage.getItem('zora_surface')");
	const cssLinkIdx = headerSrc.indexOf('rel="stylesheet" href="{{ media }}/cascade.css');
	assert.ok(surfPrepaintIdx > 0 && cssLinkIdx > surfPrepaintIdx && surfPrepaintIdx < headEnd, 'zora_surface pre-paint must run inside <head> before cascade.css');
	assert.ok(/r\.setAttribute\('data-zora-surface',\s*lsSurf\)/.test(headerSrc), 'pre-paint must apply validated localStorage zora_surface');

	// 3) cascade.css defines html[data-zora-surface="liquid"] Light, Dark, ambient mesh, and prefers-reduced-transparency overrides.
	const liquidLight = rules.find((r) => !r.media && r.selectors.includes('html[data-zora-surface="liquid"]'));
	assert.ok(liquidLight, 'cascade.css missing Light html[data-zora-surface="liquid"] token block');
	assert.ok(liquidLight.decls['--card-backdrop'] && liquidLight.decls['--rail-backdrop'] && liquidLight.decls['--card-fill'], 'Light liquid block must define backdrop and fill tokens');

	const liquidDark = rules.find((r) => !r.media && r.selectors.includes('html[data-zora-mode="dark"][data-zora-surface="liquid"]'));
	assert.ok(liquidDark, 'cascade.css missing Dark html[data-zora-mode="dark"][data-zora-surface="liquid"] token block');
	assert.ok(liquidDark.decls['--card-backdrop'] && liquidDark.decls['--card-fill'] && liquidDark.decls['--rim-top'], 'Dark liquid block must define backdrop, fill, and rim tokens');

	const hasMeshLight = rules.some((r) => !r.media && r.selectors.some((s) => s.includes('html[data-zora-surface="liquid"][data-zora-wallpaper="solid"] body::before')) && /radial-gradient/i.test(r.decls['background-image'] || r.decls['background'] || ''));
	const hasMeshDark = rules.some((r) => !r.media && r.selectors.some((s) => s.includes('html[data-zora-mode="dark"][data-zora-surface="liquid"][data-zora-wallpaper="solid"] body::before')) && /radial-gradient/i.test(r.decls['background-image'] || r.decls['background'] || ''));
	assert.ok(hasMeshLight && hasMeshDark, 'cascade.css must define Light and Dark ambient radial mesh canvases on body::before for liquid + solid');

	const rtLight = rules.find((r) => /prefers-reduced-transparency:\s*reduce/i.test(r.media) && r.selectors.includes('html[data-zora-surface="liquid"]'));
	const rtDark = rules.find((r) => /prefers-reduced-transparency:\s*reduce/i.test(r.media) && r.selectors.includes('html[data-zora-mode="dark"][data-zora-surface="liquid"]'));
	assert.ok(rtLight && rtLight.decls['--card-backdrop'] === 'none' && rtLight.decls['--rail-backdrop'] === 'none', 'prefers-reduced-transparency must override Light liquid tokens');
	assert.ok(rtDark && rtDark.decls['--card-backdrop'] === 'none' && rtDark.decls['--rail-backdrop'] === 'none', 'prefers-reduced-transparency must override Dark liquid tokens');
	const rtBlurOff = rules.some((r) => /prefers-reduced-transparency:\s*reduce/i.test(r.media) && r.selectors.some((s) => s.includes('html[data-zora-surface="liquid"]')) && /none/i.test(r.decls['backdrop-filter'] || ''));
	assert.ok(rtBlurOff, 'prefers-reduced-transparency must explicitly disable backdrop-filter on liquid surfaces');

	// 4) Backend PREF_KEYS (Rust + Lua) and UI controls (menu-zora.js + settings.js) wire "surface".
	const rpcRust = fs.readFileSync(path.join(REPO_ROOT, 'zorad/crates/zora-core/src/rpc_write_config.rs'), 'utf8');
	const appsLua = fs.readFileSync(path.join(REPO_ROOT, 'root/usr/lib/lua/zora/apps.lua'), 'utf8');
	const menuSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'menu-zora.js'), 'utf8');
	const settingsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings.js'), 'utf8');
	const rustPrefKeysMatch = rpcRust.match(/const\s+PREF_KEYS:\s*\[&str;\s*\d+\]\s*=\s*\[[\s\S]*?\];/);
	assert.ok(rustPrefKeysMatch && rustPrefKeysMatch[0].includes('"surface"'), 'rpc_write_config.rs PREF_KEYS must include "surface"');
	const luaPrefKeysMatch = appsLua.match(/local\s+PREF_KEYS\s*=\s*\{[^}]*\}/);
	assert.ok(luaPrefKeysMatch && /\bsurface\s*=\s*true\b/.test(luaPrefKeysMatch[0]), 'apps.lua PREF_KEYS must include surface = true');
	assert.ok(menuSrc.includes('data-zora-set-surface'), 'menu-zora.js must wire data-zora-set-surface');
	assert.ok(settingsSrc.includes('data-set-surface'), 'settings.js must wire data-set-surface');
});

check('P6.27 Multi-core Auto-Direct UI: callAutoDirectStatus, Mihomo/sing-box i18n, dynamic mode badge & mount guides', () => {
	const rpcSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/rpc.js'), 'utf8');
	const i18nSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/i18n.js'), 'utf8');
	const widgetsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/widgets.js'), 'utf8');
	const settingsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings.js'), 'utf8');
	const proxySrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/proxy_map.js'), 'utf8');
	const overviewSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'view/zora/overview.js'), 'utf8');

	// 1) rpc.js declares callAutoDirectStatus
	assert.ok(rpcSrc.includes("callAutoDirectStatus: ['autodirectstatus', '', 1]"), 'rpc.js must declare callAutoDirectStatus');
	assert.equal(typeof zrpc.callAutoDirectStatus, 'function', 'zrpc.callAutoDirectStatus must be exported');

	// 2) i18n.js includes Mihomo in proxy dep copy and has zh/en keys for multi-core Auto-Direct
	assert.ok(zi18n.DICT.zh['dep.proxy.desc'].includes('Mihomo') && zi18n.DICT.en['dep.proxy.desc'].includes('Mihomo'), 'dep.proxy.desc must include Mihomo in zh & en');
	assert.ok(zi18n.DICT.zh['dep.proxy.stopped'].includes('Mihomo') && zi18n.DICT.en['dep.proxy.stopped'].includes('Mihomo'), 'dep.proxy.stopped must include Mihomo in zh & en');
	for (const key of [
		'dep.autodirect.unmounted_mihomo',
		'dep.autodirect.unmounted_singbox',
		'dep.autodirect.singbox_old',
		'dep.autodirect.mode_writable',
		'dep.autodirect.mode_unmounted',
		'dep.autodirect.mode_readonly'
	]) {
		assert.ok(typeof zi18n.DICT.zh[key] === 'string' && zi18n.DICT.zh[key].length > 0, `missing DICT.zh[${key}]`);
		assert.ok(typeof zi18n.DICT.en[key] === 'string' && zi18n.DICT.en[key].length > 0, `missing DICT.en[${key}]`);
	}
	assert.ok(i18nSrc.includes("dep.autodirect.mode_writable': ['{engine} · 可写', '{engine} · Writable']"), 'mode_writable copy mismatch');
	assert.ok(i18nSrc.includes("dep.autodirect.mode_unmounted': ['{engine} · 待挂载规则集', '{engine} · Mount rule-set']"), 'mode_unmounted copy mismatch');
	assert.ok(i18nSrc.includes("dep.autodirect.mode_readonly': ['{engine} · 只读', '{engine} · Read-only']"), 'mode_readonly copy mismatch');

	// 3) widgets.js runtime tests: getDepStatus + renderDepGuideHtml for Mihomo/sing-box/old sing-box
	const sb = createLuciSandbox();
	const sbI18n = sb.load('zora.i18n');
	const sbWidgets = sb.load('zora.widgets');

	const mihomoHint = 'rule-providers:\n  zora-autodirect:\n    type: file\n    path: /etc/zora/autodirect.yaml';
	const mihomoCaps = {
		proxy_active: true,
		proxy_engine: 'mihomo',
		proxy_label: 'Mihomo',
		deps: {
			autodirect: {
				status: 'readonly',
				writable: false,
				mounted: false,
				adapter: 'mihomo_rule_provider',
				provider_name: 'zora-autodirect',
				provider_path: '/etc/zora/autodirect.yaml',
				mount_hint: mihomoHint,
				proxy_engine: 'mihomo',
				engine_label: 'Mihomo'
			}
		}
	};
	const mSt = sbWidgets.getDepStatus('autodirect', mihomoCaps);
	assert.equal(mSt.status, 'readonly');
	assert.equal(mSt.adapter, 'mihomo_rule_provider');
	assert.equal(mSt.writable, false);
	assert.equal(mSt.mounted, false);
	assert.equal(mSt.provider_name, 'zora-autodirect');
	assert.equal(mSt.provider_path, '/etc/zora/autodirect.yaml');
	assert.equal(mSt.mount_hint, mihomoHint);
	sbI18n.setLang('zh', true);
	const mHtmlZh = sbWidgets.renderDepGuideHtml('autodirect', mihomoCaps);
	assert.ok(mHtmlZh.includes('zora-dep-guide') && mHtmlZh.includes('<pre class="zora-dep-cmd') && mHtmlZh.includes('zora-autodirect') && mHtmlZh.includes('/etc/zora/autodirect.yaml') && mHtmlZh.includes('data-dep-copy='), 'Mihomo unmounted guide must render mount_hint and copy button (zh)');
	sbI18n.setLang('en', true);
	const mHtmlEn = sbWidgets.renderDepGuideHtml('autodirect', mihomoCaps, { compact: true });
	assert.ok(mHtmlEn.includes('Mount rule-set') && mHtmlEn.includes('rule-provider') && mHtmlEn.includes('<pre class="zora-dep-cmd') && mHtmlEn.includes('data-dep-copy='), 'Mihomo unmounted compact guide must render mount_hint and copy button (en)');

	const sbHint = '{"type":"local","tag":"zora-autodirect","path":"/etc/zora/autodirect.srs"}';
	const singboxCaps = {
		proxy_active: true,
		proxy_engine: 'singbox',
		proxy_label: 'sing-box',
		deps: {
			autodirect: {
				writable: false,
				mounted: false,
				adapter: 'singbox_rule_set',
				provider_name: 'zora-autodirect',
				provider_path: '/etc/zora/autodirect.srs',
				mount_hint: sbHint,
				singbox_version: '1.11.4',
				proxy_engine: 'singbox',
				engine_label: 'sing-box'
			}
		}
	};
	const sSt = sbWidgets.getDepStatus('autodirect', singboxCaps);
	assert.equal(sSt.status, 'readonly');
	assert.equal(sSt.adapter, 'singbox_rule_set');
	assert.equal(sSt.singbox_version, '1.11.4');
	sbI18n.setLang('zh', true);
	const sHtml = sbWidgets.renderDepGuideHtml('autodirect', singboxCaps);
	assert.ok(sHtml.includes('fsnotify') && sHtml.includes('/etc/zora/autodirect.srs') && sHtml.includes('<pre class="zora-dep-cmd') && sHtml.includes('data-dep-copy='), 'sing-box unmounted guide must render mount_hint and fsnotify copy');

	const oldSingboxCaps = {
		proxy_active: true,
		proxy_engine: 'singbox',
		proxy_label: 'sing-box',
		deps: {
			autodirect: {
				status: 'readonly',
				writable: false,
				mounted: false,
				adapter: 'singbox_rule_set',
				singbox_version: '1.9.7',
				reason: 'sing-box < 1.10 lacks fsnotify',
				proxy_engine: 'singbox',
				engine_label: 'sing-box'
			}
		}
	};
	const oldSt = sbWidgets.getDepStatus('autodirect', oldSingboxCaps);
	assert.equal(oldSt.status, 'readonly');
	assert.equal(oldSt.singbox_version, '1.9.7');
	sbI18n.setLang('zh', true);
	const oldHtmlZh = sbWidgets.renderDepGuideHtml('autodirect', oldSingboxCaps);
	assert.ok(oldHtmlZh.includes('1.9.7') && oldHtmlZh.includes('1.10') && !oldHtmlZh.includes('<pre class="zora-dep-cmd'), 'old sing-box must render < 1.10 caveat without mount snippet (zh)');
	sbI18n.setLang('en', true);
	const oldHtmlEn = sbWidgets.renderDepGuideHtml('autodirect', oldSingboxCaps);
	assert.ok(oldHtmlEn.includes('1.9.7') && oldHtmlEn.includes('&lt; 1.10'), 'old sing-box must render escaped < 1.10 caveat (en)');

	// 4) No hardcoded OpenClash/sing-box readonly badge in widgets.js; Mihomo included in settings/proxy_map/overview
	assert.ok(!widgetsSrc.includes('只读 · OpenClash/sing-box') && !widgetsSrc.includes('Read-only · OpenClash/sing-box'), 'widgets.js must not hardcode OpenClash/sing-box readonly badge');
	assert.ok(widgetsSrc.includes("zi18n.t('dep.autodirect.mode_writable'") && widgetsSrc.includes("zi18n.t('dep.autodirect.mode_unmounted'") && widgetsSrc.includes("zi18n.t('dep.autodirect.mode_readonly'"), 'widgets.js #zora-ad-mode must use dynamic mode_* i18n keys');
	assert.ok(settingsSrc.includes('Honk / Mihomo / OpenClash / sing-box'), 'settings.js proxyengine label must include Mihomo');
	assert.ok(settingsSrc.includes('id="zora-ad-set-adapter"') && settingsSrc.includes('mihomo_rule_provider') && settingsSrc.includes('singbox_rule_set'), 'settings.js must display active rule adapter status line');
	assert.ok(proxySrc.includes('Honk / Mihomo / OpenClash / sing-box'), 'proxy_map.js fallback copy must include Mihomo');
	assert.ok(overviewSrc.includes('Honk / Mihomo / OpenClash / sing-box'), 'overview.js fallback copy must include Mihomo');
});

check('P6.28 Multi-core Auto-Direct P2 hardening: numeric sing-box version check, badge precedence, mounted-rejected guide & callAutoDirectStatus wiring', () => {
	const widgetsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/widgets.js'), 'utf8');
	const settingsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings.js'), 'utf8');
	const sb = createLuciSandbox();
	const sbI18n = sb.load('zora.i18n');
	const sbWidgets = sb.load('zora.widgets');

	// 1) isSingboxOldVersion numeric parsing & strict reason fallback
	assert.equal(typeof sbWidgets.isSingboxOldVersion, 'function', 'widgets.js must export isSingboxOldVersion');
	const unknownVerReason = 'Unable to determine sing-box version; sing-box >= 1.10 is required';
	assert.equal(sbWidgets.isSingboxOldVersion({ adapter: 'singbox_rule_set', singbox_version: '', reason: unknownVerReason }), false, 'unknown sing-box version with ">= 1.10" reason must NOT be treated as < 1.10');
	assert.equal(sbWidgets.isSingboxOldVersion({ adapter: 'singbox_rule_set', singbox_version: 'unknown', reason: unknownVerReason }), false, 'unparseable sing-box version string must NOT be treated as < 1.10');
	assert.equal(sbWidgets.isSingboxOldVersion({ adapter: 'singbox_rule_set', singbox_version: '1.9.7', reason: '' }), true, 'sing-box 1.9.7 must be treated as old (< 1.10)');
	assert.equal(sbWidgets.isSingboxOldVersion({ adapter: 'singbox_rule_set', singbox_version: '0.9.1', reason: '' }), true, 'sing-box 0.9.1 must be treated as old (< 1.10)');
	assert.equal(sbWidgets.isSingboxOldVersion({ adapter: 'singbox_rule_set', singbox_version: '1.10.0', reason: '' }), false, 'sing-box 1.10.0 is NOT old');
	assert.equal(sbWidgets.isSingboxOldVersion({ adapter: 'singbox_rule_set', singbox_version: '1.14.12', reason: '' }), false, 'sing-box 1.14.12 is NOT old');
	assert.equal(sbWidgets.isSingboxOldVersion({ adapter: 'singbox_rule_set', singbox_version: '', reason: 'sing-box < 1.10 lacks fsnotify' }), true, 'explicit "< 1.10" reason fallback returns true');
	assert.equal(sbWidgets.isSingboxOldVersion({ adapter: 'singbox_rule_set', singbox_version: '', reason: 'sing-box below 1.10 unsupported' }), true, 'explicit "below 1.10" reason fallback returns true');
	assert.equal(sbWidgets.isSingboxOldVersion({ adapter: 'mihomo_rule_provider', singbox_version: '', reason: '< 1.10' }), false, 'non-singbox adapter must return false');

	// 2) renderDepGuideHtml: unknown sing-box version does NOT render singbox_old and renders readonly reason cleanly
	const unknownSbCaps = {
		proxy_active: true,
		proxy_engine: 'singbox',
		proxy_label: 'sing-box',
		deps: {
			autodirect: {
				status: 'readonly',
				writable: false,
				mounted: true,
				adapter: 'singbox_rule_set',
				singbox_version: '',
				reason: unknownVerReason,
				mount_hint: '{"type":"local","tag":"zora-autodirect"}',
				proxy_engine: 'singbox',
				engine_label: 'sing-box'
			}
		}
	};
	sbI18n.setLang('en', true);
	const unkHtmlEn = sbWidgets.renderDepGuideHtml('autodirect', unknownSbCaps);
	assert.ok(unkHtmlEn.includes('sing-box · Read-only'), 'unknown sing-box version must show Read-only title');
	assert.ok(unkHtmlEn.includes('Unable to determine sing-box version'), 'unknown sing-box version must show backend reason');
	assert.ok(!unkHtmlEn.includes('lacks built-in fsnotify'), 'unknown sing-box version must NOT render singbox_old copy');
	assert.ok(!unkHtmlEn.includes('<pre class="zora-dep-cmd'), 'mounted unknown sing-box version must NOT render unmounted mount_hint');
	assert.ok(!unkHtmlEn.includes('Mount rule-set'), 'mounted unknown sing-box version must NOT claim unmounted');

	// 3) renderDepGuideHtml: explicit 1.9.7 beats non-empty mount_hint when mounted === false
	const oldSbWithHintCaps = {
		proxy_active: true,
		proxy_engine: 'singbox',
		proxy_label: 'sing-box',
		deps: {
			autodirect: {
				status: 'readonly',
				writable: false,
				mounted: false,
				adapter: 'singbox_rule_set',
				singbox_version: '1.9.7',
				mount_hint: '{"type":"local","tag":"zora-autodirect","path":"/etc/zora/providers/autodirect.json"}',
				reason: 'sing-box < 1.10 does not support fsnotify auto-reload',
				proxy_engine: 'singbox',
				engine_label: 'sing-box'
			}
		}
	};
	sbI18n.setLang('en', true);
	const oldHintHtml = sbWidgets.renderDepGuideHtml('autodirect', oldSbWithHintCaps);
	assert.ok(oldHintHtml.includes('sing-box · Read-only') && oldHintHtml.includes('1.9.7') && oldHintHtml.includes('&lt; 1.10'), 'sing-box 1.9.7 with mount_hint must render singbox_old');
	assert.ok(!oldHintHtml.includes('<pre class="zora-dep-cmd') && !oldHintHtml.includes('Mount rule-set'), 'sing-box 1.9.7 must beat unmounted mount_hint');

	// 4) renderDepGuideHtml: sing-box 1.14.12 unmounted renders unmounted guide cleanly
	const newSbUnmountedCaps = {
		proxy_active: true,
		proxy_engine: 'singbox',
		proxy_label: 'sing-box',
		deps: {
			autodirect: {
				status: 'readonly',
				writable: false,
				mounted: false,
				adapter: 'singbox_rule_set',
				singbox_version: '1.14.12',
				provider_name: 'zora-autodirect',
				provider_path: '/etc/zora/providers/autodirect.json',
				mount_hint: '{"type":"local","tag":"zora-autodirect","path":"/etc/zora/providers/autodirect.json"}',
				proxy_engine: 'singbox',
				engine_label: 'sing-box'
			}
		}
	};
	sbI18n.setLang('en', true);
	const newSbHtml = sbWidgets.renderDepGuideHtml('autodirect', newSbUnmountedCaps);
	assert.ok(newSbHtml.includes('sing-box · Mount rule-set') && newSbHtml.includes('<pre class="zora-dep-cmd') && !newSbHtml.includes('lacks built-in fsnotify'), 'sing-box 1.14.12 unmounted must render mount guide, not old-version warning');

	// 5) renderDepGuideHtml: mounted-but-rejected provider renders readonly reason without claiming unmounted
	for (const rejReason of [
		'Unsupported Mihomo rule-provider behavior/format: ipcidr/mrs',
		'Provider path must be inside /etc/zora/providers/'
	]) {
		const rejCaps = {
			proxy_active: true,
			proxy_engine: 'mihomo',
			proxy_label: 'Mihomo',
			deps: {
				autodirect: {
					status: 'readonly',
					writable: false,
					mounted: true,
					adapter: 'mihomo_rule_provider',
					provider_name: 'zora-autodirect',
					provider_path: '/etc/other/autodirect.mrs',
					mount_hint: 'rule-providers:\n  zora-autodirect:\n    type: file',
					reason: rejReason,
					proxy_engine: 'mihomo',
					engine_label: 'Mihomo'
				}
			}
		};
		sbI18n.setLang('en', true);
		const rejHtml = sbWidgets.renderDepGuideHtml('autodirect', rejCaps);
		assert.ok(rejHtml.includes('zora-dep-guide') && rejHtml.includes('Mihomo · Read-only'), `mounted-rejected must show Read-only title for: ${rejReason}`);
		assert.ok(rejHtml.includes(rejReason), `mounted-rejected must render exact backend reason: ${rejReason}`);
		assert.ok(!rejHtml.includes('Mount rule-set') && !rejHtml.includes('<pre class="zora-dep-cmd'), `mounted-rejected must NOT claim unmounted or show mount_hint: ${rejReason}`);
	}

	// 6) #zora-ad-mode & #zora-ad-set-badge precedence checks
	assert.equal(typeof sbWidgets.resolveAutoDirectModeKey, 'function', 'widgets.js must export resolveAutoDirectModeKey');
	assert.equal(typeof sbWidgets.resolveAutoDirectModeText, 'function', 'widgets.js must export resolveAutoDirectModeText');
	sbI18n.setLang('en', true);
	assert.equal(sbWidgets.resolveAutoDirectModeText({ writable: true, mounted: true, engine_label: 'Mihomo' }), 'Mihomo · Writable');
	assert.equal(sbWidgets.resolveAutoDirectModeText({ writable: false, mounted: false, adapter: 'singbox_rule_set', singbox_version: '1.9.7', mount_hint: '{"type":"local"}', engine_label: 'sing-box' }), 'sing-box · Read-only', 'old sing-box must beat unmounted mount_hint');
	assert.equal(sbWidgets.resolveAutoDirectModeText({ writable: false, mounted: true, adapter: 'mihomo_rule_provider', mount_hint: 'rule-providers:', reason: 'Unsupported format', engine_label: 'Mihomo' }), 'Mihomo · Read-only', 'mounted-rejected must beat non-empty mount_hint');
	assert.equal(sbWidgets.resolveAutoDirectModeText({ writable: false, mounted: true, adapter: 'singbox_rule_set', singbox_version: '', reason: unknownVerReason, engine_label: 'sing-box' }), 'sing-box · Read-only', 'mounted unknown sing-box version must show Read-only');
	assert.equal(sbWidgets.resolveAutoDirectModeText({ writable: false, mounted: false, adapter: 'singbox_rule_set', singbox_version: '1.14.12', mount_hint: '{"type":"local"}', engine_label: 'sing-box' }), 'sing-box · Mount rule-set', 'unmounted sing-box 1.14.12 must show Mount rule-set');
	assert.equal(sbWidgets.resolveAutoDirectModeText({ writable: false, engine_label: 'Honk' }), 'Honk · Read-only', 'fallback must show Read-only');
	assert.ok(!widgetsSrc.includes('(d.mount_hint || d.mounted === false)'), 'widgets.js must not use legacy mount_hint-first check');
	assert.ok(!settingsSrc.includes('(ad.mount_hint || ad.mounted === false)'), 'settings.js must not use legacy mount_hint-first check');
	assert.ok(widgetsSrc.includes('resolveAutoDirectModeText(adDep, engLabel)'), 'widgets.js #zora-ad-mode must use resolveAutoDirectModeText');
	assert.ok(settingsSrc.includes('zwidgets.resolveAutoDirectModeText(mergedDep, engLabel)'), 'settings.js #zora-ad-set-badge must use resolveAutoDirectModeText');

	// 7) callAutoDirectStatus is actively wired in settings.js (no dead export)
	assert.ok(settingsSrc.includes('zrpc.callAutoDirectStatus()'), 'settings.js must actively call zrpc.callAutoDirectStatus()');
	assert.ok(settingsSrc.includes('id="zora-ad-set-status"') && settingsSrc.includes('applyAutoDirectStatusUi'), 'settings.js must wire status refresh button and UI updater for callAutoDirectStatus');
});

check('P6.29 Desktop wide-screen Settings layouts (feeds, qos master-detail, system balanced stacks, wg auto-fit)', () => {
	const settingsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings.js'), 'utf8');
	const css = fs.readFileSync(CASCADE_CSS_PATH, 'utf8');

	// 1) Feeds tab: 2-col zora-settings-grid, orphan single-preset full-width guard, 2-row feed form, full-width feed list
	const feedsStart = settingsSrc.indexOf('paintFeeds: function()');
	const feedsEnd = settingsSrc.indexOf('paintQos: function()');
	assert.ok(feedsStart > 0 && feedsEnd > feedsStart, 'paintFeeds block found');
	const feedsSrc = settingsSrc.slice(feedsStart, feedsEnd);
	assert.ok(feedsSrc.includes("this.bodyEl.innerHTML = '<div class=\"zora-settings-grid\">'"), 'paintFeeds root must use zora-settings-grid');
	assert.ok(feedsSrc.includes("if (!appidPresets.length) adPresetsOpts.style = 'grid-column:1 / -1;'") && feedsSrc.includes("if (!adPresets.length) appidPresetsOpts.style = 'grid-column:1 / -1;'"), 'paintFeeds must span full width when only one preset group exists');
	assert.ok(feedsSrc.includes('zora-feed-url-row') && feedsSrc.includes("style: 'grid-column:1 / -1;'"), 'paintFeeds must wrap URL+Add row and span Feeds list full width');
	assert.ok(/\.zora-feed-form-grid\s*\{[^}]*repeat\(2,\s*minmax\(0,\s*1fr\)\)/.test(css) && /\.zora-feed-url-row\s*\{[^}]*grid-column:\s*1\s*\/\s*-1/.test(css), 'cascade.css must define 2-col zora-feed-form-grid and full-width zora-feed-url-row');

	// 2) QoS App Signatures master-detail split & preserved DOM IDs / actions
	const qosStart = settingsSrc.indexOf('paintQos: function()');
	const qosEnd = settingsSrc.indexOf('paintWg: function()');
	assert.ok(qosStart > 0 && qosEnd > qosStart, 'paintQos block found');
	const qosSrc = settingsSrc.slice(qosStart, qosEnd);
	assert.ok(qosSrc.includes('class="zora-sig-split"') && qosSrc.includes('class="zora-sig-master"') && qosSrc.includes('id="zora-sig-detail-pane"') && qosSrc.includes('zora-sig-inline-collapse') && qosSrc.includes('zora-sig-chevron'), 'paintQos must render desktop master-detail split + mobile inline collapse');
	assert.ok(/if\s*\(isExp\s*&&\s*!isDesktop\)/.test(qosSrc), 'paintQos renderSigList must guard inline accordion rendering with !isDesktop so desktop never duplicates rules in the left pane');
	for (const id of [
		'zora-sig-mgr-card', 'zora-sig-add-panel', 'zora-sig-add-toggle', 'zora-sig-name',
		'zora-sig-host', 'zora-sig-ip', 'zora-sig-proto', 'zora-sig-dport',
		'zora-sig-save-btn', 'zora-sig-cancel-btn', 'zora-sig-filter-seg', 'zora-sig-search',
		'zora-sig-list', 'zora-app-seed-count', 'zora-app-custom-count', 'zora-app-seed-btn'
	]) {
		assert.ok(qosSrc.includes(id), `paintQos must preserve DOM id "${id}"`);
	}
	for (const attr of ['data-sig-del-idx', 'data-sig-restore', 'data-sig-quick-add', 'data-sig-del-whole', 'zora-sig-more-btn', 'data-sig-rule-search', 'data-sig-rule-rows', 'data-sig-rule-more']) {
		assert.ok(qosSrc.includes(attr), `paintQos must preserve signature action "${attr}"`);
	}
	assert.ok(/\.zora-sig-rule-toolbar\s*\{/.test(css) && /\.zora-sig-rule-search\s*\{/.test(css) && /\.zora-sig-rule-count\s*\{/.test(css) && /\.zora-sig-rule-more\s*\{/.test(css), 'cascade.css must define in-app signature rule toolbar, search, count, and show-more styles');
	assert.ok(/\.zora-sig-split\s*\{[^}]*minmax\(300px,\s*42%\)\s+minmax\(0,\s*1fr\)/.test(css), 'cascade.css must define 42%/1fr zora-sig-split');
	assert.ok(css.includes('@media (min-width: 1024px)') && css.includes('@media (max-width: 1023px)') && /\.zora-sig-detail-pane\s*\{[^}]*max-height:\s*492px/.test(css), 'cascade.css must define desktop detail pane and mobile fallback');
	assert.ok(/\.zora-sig-inline-collapse,\s*\.zora-sig-inline-collapse\.is-open\s*\{\s*display:\s*none\s*!important;\s*\}/.test(css), 'cascade.css must force-hide .zora-sig-inline-collapse on desktop >= 1024px');

	// 3) System tab: Self-Check Row 1 (3-col >= 1100px), balanced Left (Features + Probes) and Right (Updates + Storage + Backup) stacks
	const sysStart = settingsSrc.indexOf('paintSystem: function()');
	const sysEnd = settingsSrc.indexOf('/* Update Check & Apply handlers */', sysStart);
	assert.ok(sysStart > 0 && sysEnd > sysStart, 'paintSystem block found');
	const sysSrc = settingsSrc.slice(sysStart, sysEnd);
	const bodyIdx = sysSrc.indexOf('this.bodyEl.innerHTML =');
	assert.ok(bodyIdx > 0, 'paintSystem bodyEl assignment found');
	const sysHtmlSrc = sysSrc.slice(bodyIdx);
	const scIdx = sysHtmlSrc.indexOf('zora-check-grid');
	const featIdx = sysHtmlSrc.indexOf('id="zora-sys-features-card"');
	const diagIdx = sysHtmlSrc.indexOf('id="zora-sys-diag-card"');
	const updIdx = sysHtmlSrc.indexOf('updateCardHtml');
	const storIdx = sysHtmlSrc.indexOf('id="zora-sys-storage-card"');
	const bkIdx = sysHtmlSrc.indexOf('backupCardHtml');
	assert.ok(scIdx > 0 && featIdx > scIdx && diagIdx > featIdx && updIdx > diagIdx && storIdx > updIdx && bkIdx > storIdx, 'paintSystem must order Self-Check -> Left(Features, Probes) -> Right(Updates, Storage, Backup)');
	assert.ok(!sysSrc.slice(0, bodyIdx).includes('grid-column:1 / -1'), 'Updates card inside right stack must not span grid-column:1 / -1');
	assert.ok(/\.zora-check-grid\s*\{[^}]*repeat\(3,\s*minmax\(0,\s*1fr\)\)/.test(css) && css.includes('@media (max-width: 1099px)') && css.includes('@media (max-width: 759px)'), 'cascade.css must define 3/2/1-col responsive zora-check-grid');

	// 4) Tunnel grid: auto-fit minmax(250px, 1fr) so 3 providers fill the full row cleanly
	assert.ok(/\.zora-tunnel-grid\s*\{[^}]*repeat\(auto-fit,\s*minmax\(250px,\s*1fr\)\)/.test(css), 'cascade.css .zora-tunnel-grid must use auto-fit minmax(250px, 1fr)');
});

check('P6.30 Scheme C Time-Slice 3-tier slider UI, archive-lock hot hours, unified borderless budget & Lua parity', () => {
	const settingsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings.js'), 'utf8');
	const overviewSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'view/zora/overview.js'), 'utf8');
	const i18nSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/i18n.js'), 'utf8');
	const css = fs.readFileSync(CASCADE_CSS_PATH, 'utf8');
	const jsonLua = fs.readFileSync(path.join(REPO_ROOT, 'root/usr/lib/lua/zora/json.lua'), 'utf8');

	// 1) settings.js: all 12 general + 4 Time-Slice sliders, 3-option bsec segmented pill, archive-disables-hot-hours, unified borderless .zora-sp-budget
	assert.ok(settingsSrc.includes('class="zora-ts-cfg-box"') && settingsSrc.includes('id="zora-ts-cfg-box"'), 'settings.js must render .zora-ts-cfg-box sub-panel');
	for (const tier of ['low_ram', 'balanced', 'aggressive']) {
		assert.ok(settingsSrc.includes(`data-ts-tier="${tier}"`), `settings.js missing tier button data-ts-tier="${tier}"`);
	}
	assert.ok(
		/low_ram:\s*\{[^}]*ts2s:\s*5,\s*bsec:\s*60,\s*tsH:\s*6,\s*tsF:\s*20,\s*tsA:\s*0/.test(settingsSrc) &&
		/balanced:\s*\{[^}]*ts2s:\s*15,\s*bsec:\s*30,\s*tsH:\s*24,\s*tsF:\s*50,\s*tsA:\s*7/.test(settingsSrc) &&
		/aggressive:\s*\{[^}]*ts2s:\s*60,\s*bsec:\s*10,\s*tsH:\s*24,\s*tsF:\s*250,\s*tsA:\s*14/.test(settingsSrc),
		'settings.js TS_TIERS must define exact low_ram/balanced/aggressive parameters'
	);
	for (const id of [
		'zora-sp-1m', 'zora-sp-1h', 'zora-sp-1d', 'zora-sp-ld', 'zora-sp-app', 'zora-sp-pr',
		'zora-sp-dh', 'zora-sp-wp', 'zora-sp-kb', 'zora-sp-ev', 'zora-sp-dl', 'zora-sp-fl',
		'zora-sp-ts2s-m', 'zora-sp-ts-bsec', 'zora-sp-ts1m-h', 'zora-sp-ts1m-f', 'zora-sp-ts-archive'
	]) {
		assert.ok(settingsSrc.includes(`'${id}'`) || settingsSrc.includes(`id="${id}"`), `settings.js missing retention control ${id}`);
	}
	assert.ok(
		settingsSrc.includes('<input type="range" class="zora-sp-range"') &&
		settingsSrc.includes('class="zora-sp-slider-field') &&
		settingsSrc.includes('data-sp-val="') &&
		settingsSrc.includes('data-sp-stops="') &&
		settingsSrc.includes("r.style.setProperty('--pct'"),
		'settings.js must render .zora-sp-slider-field + .zora-sp-range sliders with data-sp-val, data-sp-stops & live --pct'
	);
	assert.ok(
		settingsSrc.includes('class="seg-control zora-mini-seg zora-ts-bsec-seg" id="zora-sp-ts-bsec" data-ts-bsec="') &&
		settingsSrc.includes('data-ts-bsec-opt="'),
		'settings.js must render 3-option segmented pill #zora-sp-ts-bsec with data-ts-bsec & data-ts-bsec-opt'
	);
	assert.ok(
		settingsSrc.includes('var tsHDisabled = (cur.tsA > 0);') &&
		settingsSrc.includes("setFieldDisabled('zora-sp-ts1m-h', tsHDisabled)") &&
		settingsSrc.includes("zi18n.t('st.ts_1m_archived')") &&
		settingsSrc.includes("setFieldDisabled('zora-sp-ts1m-f', tsOff)"),
		'settings.js must disable #zora-sp-ts1m-h with st.ts_1m_archived when timeslice_archive_days > 0 and disable #zora-sp-ts1m-f when both hours and archive are 0'
	);
	assert.ok(settingsSrc.includes("key: 'timeslice_2s_minutes'") && settingsSrc.includes("key: 'timeslice_bucket_sec'"), 'settings.js save specs must include timeslice_2s_minutes and timeslice_bucket_sec');
	assert.ok(
		settingsSrc.includes('class="zora-sp-budget" id="zora-ts-calc"') &&
		!settingsSrc.includes('zora-ts-calc-grid') &&
		!settingsSrc.includes('zora-ts-calc-card') &&
		settingsSrc.includes('id="zora-ts-calc-ram-val"') &&
		settingsSrc.includes('id="zora-ts-calc-ram-delta"') &&
		settingsSrc.includes('id="zora-ts-calc-ram-bar"') &&
		settingsSrc.includes('id="zora-ts-calc-disk-val"') &&
		settingsSrc.includes('id="zora-ts-calc-disk-delta"') &&
		settingsSrc.includes('id="zora-ts-calc-disk-bar"'),
		'settings.js must render unified borderless #zora-ts-calc (.zora-sp-budget) with RAM & Flash value, meter & delta badges and zero nested calc cards'
	);
	assert.ok(
		settingsSrc.includes("'zora-ts-calc-delta mono tabular ' + (isUp ? 'is-up' : 'is-down')") &&
		settingsSrc.includes('var savedPolicy = extractPolicy(') &&
		settingsSrc.includes('savedPolicy = extractPolicy(pol, payload)') &&
		settingsSrc.includes('var calcPolicyBudget = function(p)') &&
		settingsSrc.includes('ramPeakPct > 25') &&
		settingsSrc.includes('diskPeakPct > 90') &&
		settingsSrc.includes('peak: fmtEstMb(est.ramPeak)') &&
		settingsSrc.includes('peak: fmtEstMb(est.diskPeak)'),
		'settings.js must compute calibrated 17-field RAM/Flash typical+peak budget, early peak meter warnings & delta badges vs savedPolicy'
	);
	assert.ok(
		settingsSrc.includes('条/切片') && settingsSrc.includes('/ slice') && !settingsSrc.includes('条/分'),
		'settings.js flow slider must use per-slice labels'
	);
	assert.ok(/lite:\s*\{[^}]*ts2s:[^}]*bsec:/.test(settingsSrc) && /year:\s*\{[^}]*ts2s:[^}]*bsec:/.test(settingsSrc), 'settings.js ST_PRESETS must include ts2s and bsec');

	// 2) overview.js: dynamic bucket_sec badges, delta labels, and prev/next stepping controls
	const tsStart = overviewSrc.indexOf('renderTimeSliceDrawer: function()');
	const tsEnd = overviewSrc.indexOf('var lat = (res.latency', tsStart);
	assert.ok(tsStart > 0 && tsEnd > tsStart, 'renderTimeSliceDrawer/Body slice found');
	const tsSrc = overviewSrc.slice(tsStart, tsEnd);
	assert.ok(tsSrc.includes('Number(res && res.bucket_sec) || 60'), 'overview.js must read res.bucket_sec with 60s default');
	assert.ok(tsSrc.includes("Tf('ts.src_agg_sec'") && tsSrc.includes("Tf('ts.src_archive_sec'") && tsSrc.includes("Tf('ts.src_minute_1m'") && tsSrc.includes("Tf('ts.src_archive_1m'"), 'overview.js must format dynamic bucket_sec and 1m drawer badges');
	assert.ok(tsSrc.includes('id="zora-ts-prev"') && tsSrc.includes('id="zora-ts-next"') && tsSrc.includes('class="zora-ts-step-grp"'), 'overview.js must render #zora-ts-prev/#zora-ts-next inside .zora-ts-step-grp');
	assert.ok(tsSrc.includes('self.openTimeSliceDrawer(baseTs - stepSec') && tsSrc.includes('self.openTimeSliceDrawer(baseTs + stepSec'), 'overview.js prev/next buttons must step openTimeSliceDrawer by stepSec');
	assert.ok(tsSrc.includes("bsec + 's delta'") && tsSrc.includes("'2s delta'") && tsSrc.includes("'1m delta'"), 'overview.js must format dynamic 2s/bsec/1m delta labels');

	// 3) cascade.css: sleek sliders, segmented bsec pill, borderless .zora-sp-budget & drawer stepping styles
	assert.ok(
		/\.zora-ts-cfg-box\s*\{/.test(css) &&
		/\.zora-ts-step-grp\s*\{/.test(css) &&
		/\.zora-sp-slider-field\s*\{/.test(css) &&
		/\.zora-sp-slider-field\.is-disabled\s*\{/.test(css) &&
		/\.zora-sp-range\s*\{/.test(css) &&
		/\.zora-ts-bsec-seg\s*\{/.test(css) &&
		/\.zora-sp-budget\s*\{[^}]*background:\s*transparent[^}]*border-top:\s*1px solid var\(--hairline\)/.test(css) &&
		!/\.zora-ts-calc-card\s*\{/.test(css) &&
		/\.zora-ts-calc-delta\.is-up\s*\{/.test(css) &&
		/\.zora-ts-calc-delta\.is-down\s*\{/.test(css) &&
		/\.zora-ts-meter\s*\{[^}]*height:\s*3px/.test(css),
		'cascade.css must define .zora-sp-slider-field, .zora-sp-range, .zora-ts-bsec-seg, borderless .zora-sp-budget, 3px .zora-ts-meter, and remove nested .zora-ts-calc-card'
	);

	// 4) json.lua: policy defaults, bounds & 10|30|60 snap parity
	for (const k of ['timeslice_2s_minutes', 'timeslice_bucket_sec', 'timeslice_1m_hours', 'timeslice_1m_max_flows', 'timeslice_archive_days', 'dns_log_max_rows', 'flow_log_max_rows']) {
		assert.ok(jsonLua.includes(k), `json.lua missing policy field "${k}"`);
	}
	assert.ok(/timeslice_2s_minutes\s*=\s*5/.test(jsonLua) && /timeslice_2s_minutes\s*=\s*\{\s*5,\s*60\s*\}/.test(jsonLua), 'json.lua timeslice_2s_minutes default=5 bounds=5..60');
	assert.ok(/timeslice_bucket_sec\s*=\s*60/.test(jsonLua) && /timeslice_bucket_sec\s*=\s*\{\s*10,\s*60\s*\}/.test(jsonLua) && jsonLua.includes('out.timeslice_bucket_sec = 30'), 'json.lua timeslice_bucket_sec default=60 bounds=10..60 with 10|30|60 snap');

	// 5) i18n.js: Scheme C, slider readouts & unified budget symmetric zh/en keys present
	for (const key of [
		'st.ts_tier_label', 'st.ts_tier_low', 'st.ts_tier_bal', 'st.ts_tier_agg', 'st.ts_tier_custom',
		'st.ts_2s_min', 'st.ts_2s_min_desc', 'st.ts_bucket_sec', 'st.ts_bucket_sec_desc',
		'st.ts_bsec_10', 'st.ts_bsec_30', 'st.ts_bsec_60', 'st.ts_1m_archived', 'st.ts_off', 'st.ts_archive_off_short',
		'st.ts_calc_ram', 'st.ts_calc_disk', 'st.ts_calc_ram_split', 'st.ts_calc_disk_split',
		'st.ts_calc_disk_off', 'st.ts_calc_of', 'st.ts_calc_of_avail',
		'ts.src_agg_sec', 'ts.src_archive_sec', 'ts.step_prev', 'ts.step_next'
	]) {
		const re = new RegExp(`'${key.replace(/\./g, '\\.')}':\\s*\\['[^']+','[^']+'\\]`.replace("','", "',\\s*'"));
		assert.ok(re.test(i18nSrc), `i18n.js missing symmetric zh/en key "${key}"`);
	}
	assert.ok(i18nSrc.includes("'st.ts_1m_flows': ['单切片最大流采样', 'Max Flows / Slice']"), 'i18n.js st.ts_1m_flows must use per-slice copy');
	assert.ok(
		/'st\.ts_calc_ram_split':\s*\['[^']*\{peak\}[^']*',\s*'[^']*\{peak\}[^']*'\]/.test(i18nSrc) &&
		/'st\.ts_calc_disk_split':\s*\['[^']*\{peak\}[^']*',\s*'[^']*\{peak\}[^']*'\]/.test(i18nSrc),
		'i18n.js st.ts_calc_ram_split & st.ts_calc_disk_split must include symmetric {peak} placeholders'
	);
});

check('P6.31 Polling-interval label honesty for Gateway slowPollSec & Domains dns_poll_sec', () => {
	const overviewSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'view/zora/overview.js'), 'utf8');
	const widgetsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/widgets.js'), 'utf8');
	const i18nSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/i18n.js'), 'utf8');

	// 1) Gateway (#zora-orb-live-tag) must use slowPollSec, never pollSec
	assert.ok(
		!/zora-orb-live-tag[^\n]*pollSec/.test(overviewSrc),
		'overview.js #zora-orb-live-tag must not bind fast pollSec'
	);
	assert.ok(
		overviewSrc.includes("getSlowPollSecSafe: function()") &&
		overviewSrc.includes("formatOrbLiveTag: function()") &&
		overviewSrc.includes("this.getSlowPollSecSafe() + 's ' + T('common.sync')") &&
		overviewSrc.includes("'id': 'zora-orb-live-tag', 'title': T('orb.live_tag_title') }, self.formatOrbLiveTag()") &&
		overviewSrc.includes("setTextIf(liveTagEl, this.formatOrbLiveTag());"),
		'overview.js #zora-orb-live-tag must format from slowPollSec with orb.live_tag_title tooltip'
	);
	assert.ok(
		overviewSrc.includes("applySlowPollSec: function(sec)") &&
		overviewSrc.includes("onSlowPollChange: function(sec) { self.applySlowPollSec(sec); }") &&
		/key === 'slow_poll_sec'[\s\S]{0,160}self\.applySlowPollSec\(/.test(overviewSrc) &&
		/_onSlowPollChanged = function\(ev\)[\s\S]{0,180}self\.applySlowPollSec\(/.test(overviewSrc) &&
		/applySlowPollSec: function\(sec\)[\s\S]{0,480}this\.updateOrbCard\(\)[\s\S]{0,260}this\.fetchSlowDashboard\(false\)/.test(overviewSrc),
		'overview.js slow_poll_sec handlers must immediately updateOrbCard and trigger fetchSlowDashboard when due'
	);
	for (const key of ['common.sync', 'orb.live_tag_title']) {
		const re = new RegExp(`'${key.replace(/\./g, '\\.')}':\\s*\\['[^']+',\\s*'[^']+'\\]`);
		assert.ok(re.test(i18nSrc), `i18n.js missing symmetric zh/en key "${key}"`);
	}

	// 2) Domains (dns_radar) Blocked Hits tab must derive cadence dynamically from zrpc.getDnsPollSec()
	assert.ok(
		!widgetsSrc.includes("'实时 3s'") && !widgetsSrc.includes("'live 3s'"),
		'widgets.js DNS Radar Hits tab must not hardcode "实时 3s" or "live 3s"'
	);
	assert.ok(
		widgetsSrc.includes('function getDnsPollSecSafe()') &&
		widgetsSrc.includes('zrpc.getDnsPollSec') &&
		widgetsSrc.includes("var dnsSec = getDnsPollSecSafe();") &&
		/var panelSig = \[\s*lang,\s*curRange,\s*selfHitsView,\s*this\.dnsFrozen \? 1 : 0,\s*dnsSec,/.test(widgetsSrc) &&
		widgetsSrc.includes("('live ' + dnsSec + 's')") &&
		widgetsSrc.includes("('实时 ' + dnsSec + 's')") &&
		widgetsSrc.includes("(en ? 'manual' : '手动')"),
		'widgets.js DNS Radar Hits tab must read getDnsPollSec(), include dnsSec in panelSig, and handle manual (0s) mode'
	);
	assert.ok(
		/k === 'dns_poll_sec'[\s\S]{0,120}inst\.syncDnsLiveTimer\(\);[\s\S]{0,80}if \(inst\.data && inst\.data\.dns_radar\) inst\.updateDnsRadar\(\);/.test(widgetsSrc),
		'widgets.js _onPollChanged must re-render DNS Radar immediately on dns_poll_sec change when data is loaded'
	);
});

check('P6.32 Unified App Hourly Ledger UI contract: hours picker, exact key pass-through, honest daily-only fallback + i18n', () => {
	const overviewSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'view/zora/overview.js'), 'utf8');
	const i18nSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/i18n.js'), 'utf8');
	const rpcSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/rpc.js'), 'utf8');
	assert.ok(overviewSrc.includes('showHours: true'), 'Apps calendar must enable showHours');
	assert.ok(overviewSrc.includes('res.startKey') && overviewSrc.includes('res.endKey'), 'Apps calendar Apply must use startKey/endKey');
	assert.ok(overviewSrc.includes("zrpc.callAppStats('custom', startDate, endDate)") || overviewSrc.includes("callAppStats('custom',"), 'custom hour range must pass key bounds to callAppStats');
	assert.ok(overviewSrc.includes('hourly_available') && overviewSrc.includes('fallback_daily_only') && overviewSrc.includes('apps.hour_fallback_note') && overviewSrc.includes('apps.daily_only_note'), 'Apps UI must surface daily-only/hour fallback honesty');
	assert.ok(overviewSrc.includes('sK.hr') && overviewSrc.includes('eK.hr') && overviewSrc.includes('–'), 'getAppsRangeLabel must format compact hour ranges');
	assert.ok(i18nSrc.includes("'apps.daily_only_note'") && i18nSrc.includes("'apps.hour_fallback_note'") && i18nSrc.includes("'apps.daily_only_tip'"), 'i18n must define daily-only fallback labels');
	assert.ok(rpcSrc.includes("callAppStats: ['appstats', 'range,start,end']"), 'appstats RPC must accept start/end bounds');
	// Rust/Lua unified ledger invariants and hour-range contract.
	const rustSrc = fs.readFileSync(path.join(REPO_ROOT, 'zorad/crates/zora-core/src/app_ledger.rs'), 'utf8');
	const rpcAppSrc = fs.readFileSync(path.join(REPO_ROOT, 'zorad/crates/zora-core/src/rpc_appid.rs'), 'utf8');
	const luaLedger = fs.readFileSync(path.join(REPO_ROOT, 'root/usr/lib/lua/zora/app_ledger.lua'), 'utf8');
	assert.ok(rustSrc.includes('pub struct AppLedgerDoc') && rustSrc.includes('pub hours: BTreeMap') && rustSrc.includes('fn fold_hours'), 'Rust unified ledger model missing');
	assert.ok(rpcAppSrc.includes('hourly_available') && rpcAppSrc.includes('fallback_daily_only') && rpcAppSrc.includes('parse_ledger_bound'), 'Rust appstats hour-range/fallback contract missing');
	assert.ok(luaLedger.includes('hourly_available') && luaLedger.includes('fallback_daily_only') && luaLedger.includes('record_events'), 'Lua unified ledger parity missing');
});

check('P6.33 Apps header custom-hour guard: preset week with folded history never shows hour-filter-ignored warning', () => {
	const overviewSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'view/zora/overview.js'), 'utf8');
	const sig = '\tupdateAppsHeader: function() {';
	const start = overviewSrc.indexOf(sig);
	const end = overviewSrc.indexOf('\n\tupdateAppsCard: function()', start);
	assert.ok(start > 0 && end > start, 'updateAppsHeader method must be extractable');
	const body = overviewSrc.slice(start + sig.length, end).replace(/\n\t\},\s*$/, '');
	const fn = new Function('zi18n', 'Ltxt', 'return function() {' + body + '\n};')(
		{ t: (k) => k, isEn: () => false },
		(zh, en) => zh
	);
	const note = { textContent: '', hidden: true, title: '' };
	const lbl = { textContent: '' };
	const rangeBtn = {
		querySelector: () => lbl,
		classList: { toggle() {} },
		title: '',
		setAttribute() {}
	};
	const appsBox = {
		querySelectorAll: () => [],
		querySelector: (sel) => sel === '#zora-apps-hour-note' ? note : (sel === '#zora-apps-range-btn' ? rangeBtn : null)
	};
	const self = {
		cardEls: { apps: appsBox },
		appsViewMode: 'device',
		appStats: { hourly_available: false },
		appsRange: 'week',
		appsCustomStart: '2026-12-28 10',
		appsCustomEnd: '2026-12-28 18',
		getAppsRangeLabel: () => '7d'
	};
	fn.call(self);
	assert.equal(note.hidden, false, 'folded week must still show daily-only note');
	assert.equal(note.textContent, 'apps.daily_only_note', 'preset week must not inherit stale custom-hour fallback warning');
	self.appsRange = 'custom';
	fn.call(self);
	assert.equal(note.textContent, 'apps.hour_fallback_note', 'custom hourly range with daily-only data must show hour-filter-ignored note');
});

check('P6.34 Recalibrated x86_64-musl SQLite + 1s RAM/Flash budget calculator & history_db storage metadata', () => {
	const settingsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings.js'), 'utf8');
	const i18nSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/i18n.js'), 'utf8');

	// 1) Storage item metadata for history_db + refreshStorageCard re-sync + 1s/2s RAM split copy
	assert.ok(
		settingsSrc.includes("history_db: 'history_db'") &&
		settingsSrc.includes("L('SQLite 历史库', 'SQLite History DB')") &&
		settingsSrc.includes('90 天小时级') && settingsSrc.includes('90d hourly'),
		'settings.js must register history_db in STORAGE_ALIASES and getStorageItemMeta'
	);
	assert.ok(
		/refreshStorageCard:\s*function\(\)[\s\S]{0,650}self\._syncTs1mEst\(\)/.test(settingsSrc) &&
		settingsSrc.includes('self._syncTs1mEst = syncTs1mEst;'),
		'settings.js refreshStorageCard must re-trigger syncTs1mEst after storage status refreshes'
	);
	assert.ok(
		i18nSrc.includes('1s/2s {m2s}'),
		'i18n.js st.ts_calc_ram_split should label the ring as 1s/2s {m2s}'
	);

	// 2) Extract actual calcPolicyBudget from settings.js and run numerical assertions in Node
	const startSig = '\t\t\tvar calcPolicyBudget = function(p) {';
	const endSig = '\t\t\tvar getRouterRamMb = function() {';
	const start = settingsSrc.indexOf(startSig);
	const end = settingsSrc.indexOf(endSig, start);
	assert.ok(start > 0 && end > start, 'calcPolicyBudget must be cleanly extractable from settings.js');
	const fnSrc = settingsSrc.slice(start, end);
	const normBsec = (v) => {
		const n = (v != null && Number.isFinite(Number(v))) ? Number(v) : 60;
		return n <= 20 ? 10 : (n <= 45 ? 30 : 60);
	};
	const calcPolicyBudget = new Function('normBsec', 'getBudgetCaps', `${fnSrc}\nreturn calcPolicyBudget;`)(
		normBsec,
		() => ({ hasSqlite: true, has1s: true })
	);

	// Empirical PVE CT 102 x86_64-musl (mallocng) measured presets (MiB)
	const baseLogs = { ld: 35, dh: 30, wp: 7, kb: 256, ev: 800, dl: 2000, fl: 2000, ts2s: 5, bsec: 60, tsH: 24, tsF: 50, tsA: 0 };
	const presets = [
		{ name: 'default_7d',     p: { ...baseLogs, '1m': 7,  '1h': 30,  '1d': 90,  app: 7,   pr: 7   }, sqliteMeas: 3.20,  jsonMeas: 2.19 },
		{ name: 'balanced_30d',   p: { ...baseLogs, '1m': 30, '1h': 30,  '1d': 90,  app: 30,  pr: 30  }, sqliteMeas: 8.81,  jsonMeas: 6.60 },
		{ name: 'halfyear_180d',  p: { ...baseLogs, '1m': 30, '1h': 180, '1d': 365, app: 180, pr: 180 }, sqliteMeas: 31.26, jsonMeas: 21.47 },
		{ name: 'year_365d',      p: { ...baseLogs, '1m': 30, '1h': 365, '1d': 365, app: 365, pr: 365 }, sqliteMeas: 47.39, jsonMeas: 31.91 },
		{ name: 'year_ui_preset', p: { ...baseLogs, '1m': 60, '1h': 365, '1d': 730, app: 365, pr: 365 }, sqliteMeas: 49.19, jsonMeas: 34.09 }
	];
	for (const c of presets) {
		const r = calcPolicyBudget(c.p, { hasSqlite: true, has1s: true });
		const sqErr = Math.abs(r.sqliteFlash - c.sqliteMeas) / c.sqliteMeas;
		const jsErr = Math.abs(r.jsonFlash - c.jsonMeas) / c.jsonMeas;
		const totMeas = c.sqliteMeas + c.jsonMeas;
		const totEst = r.sqliteFlash + r.jsonFlash;
		const totErr = Math.abs(totEst - totMeas) / totMeas;
		assert.ok(sqErr <= 0.03, `${c.name} sqliteFlash ${r.sqliteFlash.toFixed(2)} vs measured ${c.sqliteMeas} exceeded 3% (${(sqErr * 100).toFixed(2)}%)`);
		assert.ok(jsErr <= 0.03, `${c.name} jsonFlash ${r.jsonFlash.toFixed(2)} vs measured ${c.jsonMeas} exceeded 3% (${(jsErr * 100).toFixed(2)}%)`);
		assert.ok(totErr <= 0.03, `${c.name} total SQLite+JSON flash ${totEst.toFixed(2)} vs measured ${totMeas.toFixed(2)} exceeded 3% (${(totErr * 100).toFixed(2)}%)`);
		assert.equal(r.hasSqlite, true);
		assert.equal(r.has1s, true);
		assert.equal(r.genDisk, r.genFlash);
		assert.equal(r.ram2s, r.ram2sTyp);
		assert.equal(r.ramAgg, r.ramAggTyp);
	}

	// 3) 90d hourly fold inflection: app_days > 90 marginal daily growth drops by >= 3.5x vs <= 90
	const p89 = calcPolicyBudget({ ...baseLogs, '1m': 7, '1h': 30, '1d': 90, app: 89, pr: 7 }, { hasSqlite: true, has1s: true });
	const p90 = calcPolicyBudget({ ...baseLogs, '1m': 7, '1h': 30, '1d': 90, app: 90, pr: 7 }, { hasSqlite: true, has1s: true });
	const p91 = calcPolicyBudget({ ...baseLogs, '1m': 7, '1h': 30, '1d': 90, app: 91, pr: 7 }, { hasSqlite: true, has1s: true });
	const dPre = p90.genFlash - p89.genFlash;
	const dPost = p91.genFlash - p90.genFlash;
	assert.ok(dPre / dPost >= 3.5, `expected >= 3.5x drop in marginal daily flash after 90d fold, got ${(dPre / dPost).toFixed(2)}x`);
	assert.ok((p90.sqliteFlash - p89.sqliteFlash) / (p91.sqliteFlash - p90.sqliteFlash) >= 3.5, 'SQLite marginal daily growth must drop >= 3.5x after 90d');

	// 4) On-demand 1s sampling doubles peak 1s/2s ring RAM exactly (2.0x)
	const p1sOn = calcPolicyBudget({ ...baseLogs, '1m': 7, '1h': 30, '1d': 90, app: 7, pr: 7, ts2s: 15, tsF: 100 }, { hasSqlite: true, has1s: true });
	const p1sOff = calcPolicyBudget({ ...baseLogs, '1m': 7, '1h': 30, '1d': 90, app: 7, pr: 7, ts2s: 15, tsF: 100 }, { hasSqlite: true, has1s: false });
	assert.ok(Math.abs((p1sOn.ram2sPeak / p1sOff.ram2sPeak) - 2.0) < 1e-9, `expected exact 2.0x ram2sPeak with has1s=true, got ${p1sOn.ram2sPeak / p1sOff.ram2sPeak}`);
	assert.equal(p1sOn.ram2sTyp, p1sOff.ram2sTyp, 'steady 2s background ram2sTyp must stay identical regardless of 1s peak ceiling');

	// 5) Steady genRam with SQLite stays bounded (< 10 MB) even at year_365d due to PRAGMA cache_size=-2000
	const yr = calcPolicyBudget(presets[3].p, { hasSqlite: true, has1s: true });
	assert.ok(yr.genRam > 0 && yr.genRam < 10, `expected bounded steady genRam < 10 MB at year_365d, got ${yr.genRam.toFixed(2)} MB`);
	assert.ok(Math.abs((yr.genRamPeak - yr.genRam) - 1.48) < 1e-9, `expected TrafficRamState surge delta 1.48 MB, got ${(yr.genRamPeak - yr.genRam).toFixed(4)}`);

	// 6) v3 Lua fallback (!hasSqlite): sqliteFlash === 0 and 7d app_hourly fold
	const v3d7 = calcPolicyBudget({ ...baseLogs, '1m': 7, '1h': 30, '1d': 90, app: 7, pr: 7 }, { hasSqlite: false, has1s: false });
	const v3d6 = calcPolicyBudget({ ...baseLogs, '1m': 7, '1h': 30, '1d': 90, app: 6, pr: 7 }, { hasSqlite: false, has1s: false });
	const v3d8 = calcPolicyBudget({ ...baseLogs, '1m': 7, '1h': 30, '1d': 90, app: 8, pr: 7 }, { hasSqlite: false, has1s: false });
	assert.equal(v3d7.sqliteFlash, 0, 'v3 Lua fallback must report 0 sqliteFlash');
	assert.ok((v3d7.jsonFlash - v3d6.jsonFlash) / (v3d8.jsonFlash - v3d7.jsonFlash) >= 3.5, 'v3 Lua fallback must fold app_hourly at 7d');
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
