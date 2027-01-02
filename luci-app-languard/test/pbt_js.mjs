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

const SETTINGS_BUNDLE_FILES = [
	'zora/settings.js',
	'zora/settings/shared.js',
	'zora/settings/appearance.js',
	'zora/settings/guard.js',
	'zora/settings/feeds.js',
	'zora/settings/modules.js',
	'zora/settings/qos.js',
	'zora/settings/wg.js',
	'zora/settings/notify.js',
	'zora/settings/system.js',
	'zora/settings/logs.js'
];
const OVERVIEW_BUNDLE_FILES = [
	'view/zora/overview.js',
	'zora/overview/format.js',
	'zora/overview/bento.js',
	'zora/overview/time_slice.js',
	'zora/overview/trend_drawer.js',
	'zora/overview/icon_picker.js',
	'zora/overview/inspector_apps.js',
	'zora/overview/inspector_endpoints.js',
	'zora/overview/inspector_flows_history.js',
	'zora/overview/inspector.js'
];

function readSettingsBundleSrc() {
	return SETTINGS_BUNDLE_FILES.map((rel) => fs.readFileSync(path.join(RESOURCES_DIR, rel), 'utf8')).join('\n');
}

function readOverviewBundleSrc() {
	return OVERVIEW_BUNDLE_FILES.map((rel) => fs.readFileSync(path.join(RESOURCES_DIR, rel), 'utf8')).join('\n');
}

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

async function checkAsync(name, fn) {
	try {
		await fn();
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

function createFakeTimers() {
	let now = 0;
	let seq = 0;
	const tasks = new Map();
	function setTimeoutFn(fn, ms) {
		const id = ++seq;
		tasks.set(id, { fn, due: now + Math.max(0, Number(ms) || 0) });
		return id;
	}
	function clearTimeoutFn(id) {
		tasks.delete(id);
	}
	function advance(ms) {
		now += Math.max(0, Number(ms) || 0);
		while (true) {
			const due = [...tasks.entries()].filter(([, t]) => t.due <= now).sort((a, b) => a[1].due - b[1].due);
			if (!due.length) break;
			const [id, task] = due[0];
			tasks.delete(id);
			task.fn();
		}
	}
	return {
		setTimeout: setTimeoutFn,
		clearTimeout: clearTimeoutFn,
		advance,
		pendingCount: () => tasks.size
	};
}

async function flushMicrotasks(rounds = 10) {
	for (let i = 0; i < rounds; i++) await Promise.resolve();
}

function deferred() {
	let resolve, reject;
	const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
	return { promise, resolve, reject };
}

function installTestEventBus(ctx) {
	const listeners = new Map();
	ctx.addEventListener = function(type, fn) {
		if (!listeners.has(type)) listeners.set(type, []);
		listeners.get(type).push(fn);
	};
	ctx.removeEventListener = function(type, fn) {
		const arr = listeners.get(type);
		if (!arr) return;
		const idx = arr.indexOf(fn);
		if (idx >= 0) arr.splice(idx, 1);
	};
	ctx.dispatchEvent = function(ev) {
		const arr = (listeners.get(ev && ev.type) || []).slice();
		for (const fn of arr) fn(ev);
		return true;
	};
	return {
		listeners,
		fire(type, detail) { return ctx.dispatchEvent({ type, detail }); },
		count(type) { return (listeners.get(type) || []).length; }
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

	const lazyRequires = [];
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
			url(p) { return '/cgi-bin/luci/' + p; },
			require(modName) {
				lazyRequires.push(modName);
				if (typeof opts.requireHandler === 'function') {
					return Promise.resolve().then(() => opts.requireHandler(modName));
				}
				return Promise.resolve().then(() => load(modName));
			}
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
		if (opts.protoExtend === 'demo_constructor') {
			var DemoParent = this && this.prototype ? this : function DemoBase() {};
			function DemoSub() {
				if (this && typeof this.__init__ === 'function') return this.__init__.apply(this, arguments);
			}
			DemoSub.prototype = Object.create(DemoParent.prototype || Object.prototype);
			DemoSub.prototype.constructor = DemoSub;
			DemoSub.extend = extendClass;
			DemoSub.instantiate = function(args) {
				var inst = Object.create(DemoSub.prototype);
				if (typeof inst.__init__ === 'function') inst.__init__.apply(inst, args || []);
				return inst;
			};
			DemoSub.singleton = function(props) {
				var obj = Object.create(DemoSub.prototype);
				if (props) Object.assign(obj, props);
				return obj;
			};
			if (proto && typeof proto === 'object') Object.assign(DemoSub.prototype, proto);
			return DemoSub;
		}
		if (opts.protoExtend === 'object_create') {
			const spec = Object.create(this);
			if (proto && typeof proto === 'object') {
				Object.defineProperties(spec, Object.getOwnPropertyDescriptors(proto));
			}
			return Object.create(spec);
		}
		if (opts.protoExtend === 'luci_class') {
			const baseProto = Object.create(Object.prototype);
			baseProto.__init__ = function() {};
			baseProto.__name__ = 'LuCI.baseclass';
			baseProto.__base__ = null;
			baseProto.super = function() {};
			baseProto.extend = extendClass;
			baseProto.instantiate = function() { return Object.create(this); };
			baseProto.singleton = function(p) { return extendClass.call(this, p); };
			baseProto.isSubclass = function() { return false; };
			baseProto.varargs = function() { return []; };
			baseProto.call = function() {};
			baseProto.apply = function() {};
			baseProto.bind = function() {};
			function SubClass() {
				this._luciInst = true;
			}
			SubClass.prototype = Object.create(baseProto);
			SubClass.prototype.constructor = SubClass;
			if (proto && typeof proto === 'object') {
				// Mirror OpenWrt LuCI Class.extend: Object.create defaults enumerable:false, configurable:false.
				const descs = {
					__id__: { value: 1, writable: false, enumerable: false, configurable: false }
				};
				for (const k of Object.keys(proto)) {
					descs[k] = { value: proto[k], writable: true, enumerable: false, configurable: false };
				}
				Object.defineProperties(SubClass.prototype, descs);
			}
			return new SubClass();
		}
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

	return { load, ctx: ctxObj, storageMap, lazyRequires };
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
		assert.match(outputs.fmtBytes, /^-?\d+(?:\.\d+)? (?:B|KB|MB|GB|TB|PB|EB)$/);
		assert.match(outputs.fmtRate, /^-?\d+(?:\.\d+)? (?:B|KB|MB|GB|TB|PB|EB)\/s$/);
		if (typeof v !== 'number' || !Number.isFinite(v) || v >= 0) {
			assert.match(outputs.fmtUptime, /^(?:\d+d \d+h|\d+h \d+m|\d+m)$/);
		}
	},
	{
		seedOffset: 53,
		edgeCases: [
			0, 0.001, 0.99, 1, 59, 60, 3599, 3600, 86399, 86400,
			1023, 1024, 1024 ** 2, 1024 ** 3, 1024 ** 4, 1024 ** 5, 1e15, 1e18,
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
		const directExport = /\nreturn\s+(?:baseclass|view)\.extend\(/.test(src);
		const assignedExport = /\nvar\s+([A-Za-z_$][\w$]*)\s*=\s*(?:baseclass|view)\.extend\([\s\S]*?\nreturn\s+\1\s*;/.test(src);
		assert.ok(
			directExport || assignedExport,
			`${rel} must export baseclass.extend(...) or view.extend(...) (returned directly or via assigned module var)`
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
	const overviewSrc = readOverviewBundleSrc();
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
	// #5 Domains: health pill in header, body status strip removed, quiet disable action in meta, split panel containers
	assert.ok(widgetsSrc.includes("id: 'zora-dr-health-pill'") && widgetsSrc.includes("'class': 'z-status is-muted', id: 'zora-dr-health-pill'") && widgetsSrc.includes("E('span', { 'class': 'z-status-dot', 'aria-hidden': 'true' })"), 'Domains header health status must use .z-status + .z-status-dot');
	assert.ok(!widgetsSrc.includes('class="zora-dr-health tabular"'), 'Domains body health strip must be removed');
	assert.ok(!widgetsSrc.includes('zora-dr-meta-hint') && widgetsSrc.includes('class="zora-dr-log-off" id="zora-dr-log-off"'), 'Domains quiet Disable stats link must sit in .zora-dr-meta instead of floating * hint');
	assert.ok(
		widgetsSrc.includes('id="zora-dr-meta"') &&
		widgetsSrc.includes('id="zora-dr-trend"') &&
		widgetsSrc.includes('id="zora-dr-list"') &&
		widgetsSrc.includes('id="zora-dr-clients"') &&
		widgetsSrc.includes("'_drMetaSig'") &&
		widgetsSrc.includes('_drTrendSig') &&
		widgetsSrc.includes("'_drListSig'") &&
		widgetsSrc.includes("'_drClientsSig'"),
		'Domains panel must split into independent meta/trend/list/clients containers with per-section signatures'
	);
	assert.ok(widgetsSrc.includes('zora-dr-repeat') && widgetsSrc.includes('prevHit._repeat += 1'), 'Domains log view must collapse consecutive identical (domain, ip) hits with xN badge');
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
	const overviewSrc = readOverviewBundleSrc();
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
	const overviewSrc = readOverviewBundleSrc();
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
	assert.ok(/\.bento-widget-orb:not\(\.bento-h-1\) \.orb-tree-row\s*\{[^}]*min-height:\s*20px/.test(css), 'Gateway h=2 tree rows must be compacted to avoid body scroll');
});

check('P6.10e Apps device mode #10A uses inline micro app icons instead of second-row wide chips', () => {
	const overviewSrc = readOverviewBundleSrc();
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
	const overviewSrc = readOverviewBundleSrc();
	const css = fs.readFileSync(CASCADE_CSS_PATH, 'utf8');
	assert.ok(/E\('div', \{ 'class': 'bento-body', id: bodyId \}\)/.test(widgetsSrc), 'widget shell body must be the single .bento-body scroller');
	assert.ok(widgetsSrc.includes("}).join('') + '</div>' + cardLogLinkHtml('flows');"), 'Flows log link must follow .zora-lf-list inside #zora-lf-body');
	assert.ok(widgetsSrc.includes("return bodyHtml + cardLogLinkHtml('dns');"), 'Domains samples/general log link must follow body content');
	assert.ok(widgetsSrc.includes('<div id="zora-dr-meta"></div><div id="zora-dr-trend"></div><div id="zora-dr-list"></div><div id="zora-dr-clients"></div>\' + cardLogLinkHtml(\'dns\') + \'</div>'), 'Domains hits log link must follow panel content');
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

	const overviewSrc = readOverviewBundleSrc();
	const rpcSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/rpc.js'), 'utf8');
	const settingsSrc = readSettingsBundleSrc();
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
	const overviewSrc = readOverviewBundleSrc();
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
	const settingsSrc = readSettingsBundleSrc();
	const css = fs.readFileSync(CASCADE_CSS_PATH, 'utf8');
	assert.ok(i18nSrc.includes("'card.autodirect.title': ['自动直连', 'Auto-Direct']"), 'card title must be 自动直连 / Auto-Direct');
	assert.ok(i18nSrc.includes("'card.autodirect.badge': ['自动直连', 'Auto-Direct']"), 'card badge must be 自动直连 / Auto-Direct');
	assert.ok(i18nSrc.includes('自动检测掉入兜底代理的域名，可直连的切到直连'), 'card desc explanation missing');
	assert.ok(widgetsSrc.includes('自动检测掉入兜底代理的域名，可直连的切到直连') && widgetsSrc.includes('Patrols fallback-proxied domains and routes reachable ones direct'), 'card hint/tooltip missing');
	for (const label of ['新发现', '待测速', '已直连', '上次检查', '直连测试', '加入直连', '保持代理', '模拟检测结果', '待测速名单', '上次无新发现域名，规则未变动', '暂无待检测的兜底域名']) {
		assert.ok(widgetsSrc.includes(label), `AutoDirect copy missing: ${label}`);
	}
	for (const tip of ['最近掉入兜底代理、尚未处理的域名', '下次巡检优先检测直连可达性', "('已同步到 ' + adEngTxt + ' 直连分组的域名')", '立即临时直连测试该域名，不修改当前规则', '保持代理，自动移出队列并加入排除名单', '仅预览检测结果，不修改规则']) {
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
	assert.ok(widgetsSrc.includes('<span class="z-status is-ok is-xs"') && widgetsSrc.includes('<span class="z-status is-danger is-xs"') && widgetsSrc.includes('data-ad-act="probe_one"') && widgetsSrc.includes('data-ad-act="add_member"') && widgetsSrc.includes('data-ad-act="ignore"'), 'AutoDirect probe/add/ignore row actions missing');
	assert.ok(widgetsSrc.includes('delete self._adProbeState[tgt]') && widgetsSrc.includes('zora-ad-pri-wrap'), 'AutoDirect probe cleanup or priority section missing');
	assert.ok(widgetsSrc.includes('renderAdRow') && widgetsSrc.includes('zora-sec-head') && widgetsSrc.includes('<details class="zora-fold zora-ad-fold" data-ad-fold="priorities"') && !widgetsSrc.includes('zora-ad-pri-list') && !widgetsSrc.includes('<details class="zora-ad-pri-box') && !widgetsSrc.includes('zora-ad-chip'), 'AutoDirect Found/Test Queue must use universal .zora-sec-head / default-collapsed .zora-fold and peer .zora-ad-list');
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
	const settingsSrc = readSettingsBundleSrc();
	const menuSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'menu-zora.js'), 'utf8');
	const css = fs.readFileSync(CASCADE_CSS_PATH, 'utf8');
	// AutoDirect: any non-empty last_run.error triggers banner, not only status == failed.
	assert.ok(/errMsg = String\(lastRun\.error \|\| ''\), hasErr = errMsg\.trim\(\)\.length > 0, failing = \(lastRun\.status === 'failed'\) \|\| hasErr/.test(widgetsSrc), 'AutoDirect error banner must trigger on any non-empty error');
	assert.ok(/if \(failing\) \{[\s\S]*?esc\(errMsg\)/.test(widgetsSrc), 'AutoDirect banner must render full escaped error message');
	assert.ok(settingsSrc.includes('class="z-banner is-danger is-compact" id="zora-ad-set-fail"'), 'AutoDirect settings failure banner must use canonical .z-banner.is-danger.is-compact');
	assert.ok(/\.z-banner-body\s*\{[^}]*flex-direction:\s*column/.test(css), 'Canonical .z-banner-body must stack error below heading');
	assert.ok(settingsSrc.includes('white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;'), 'AutoDirect and Feeds error text must wrap fully');
	// Feeds: inline full error string with safe escape using canonical .z-banner.is-danger.is-compact.
	assert.ok(settingsSrc.includes('class="z-banner is-danger is-compact" role="alert"') && settingsSrc.includes('esc(String(f.last_error))'), 'Feeds must render full escaped inline error inside .z-banner.is-danger.is-compact');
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
	assert.ok(widgetsSrc.includes("esc(zi18n.t('gc.sched_btn'))"), 'schedule trigger label must use gc.sched_btn (Schedule ▾)');
	assert.ok(widgetsSrc.includes("L('已绑定定时规则: ', 'Bound schedules: ')") && widgetsSrc.includes('r.active ? L(') && widgetsSrc.includes("'（生效中）'") && widgetsSrc.includes("'（未生效）'"), 'button tooltip must list full bound schedule names with active state');
	assert.ok(widgetsSrc.includes("esc(boundScheduleTip)"), 'bound schedule tooltip must be escaped into the trigger title');
	assert.ok(widgetsSrc.includes('id="zora-gc-add-pol"') && widgetsSrc.includes('id="zora-gc-add-when"') && widgetsSrc.includes('id="zora-gc-add-rule-btn"') && widgetsSrc.includes('data-gc-del-rule=') && widgetsSrc.includes('callGroupRuleAdd') && widgetsSrc.includes('callGroupRuleDel'), 'unified Policy × Time popover controls missing');
	// 2) Popover placement locked to initial edge, re-synced after updates, scroll/resize rAF-coalesced and cleaned up.
	assert.ok(widgetsSrc.includes('var placement = null;'), 'popover placement lock variable missing');
	assert.ok(widgetsSrc.includes("placement = (!fitsBelow && fitsAbove) ? 'top' : 'bottom';"), 'initial popover edge must be decided once from fit');
	assert.ok(widgetsSrc.includes("var openAbove = placement === 'top';"), 'repositioning must reuse the locked edge, not flip across the button');
	assert.ok(!/flipped\s*=/.test(widgetsSrc), 'old per-call flip logic must be removed');
	assert.ok(/renderMenu\(\); positionMenu\(\);/.test(widgetsSrc), 'popover must render and sync positionMenu immediately');
	assert.ok(/renderMenu\(\); self\.updateGroupsCurfew\(\);[\s\S]{0,220}?positionMenu\(\);/.test(widgetsSrc), 'async schedule/policy render must re-sync positionMenu after updateGroupsCurfew');
	assert.ok(widgetsSrc.includes("window.addEventListener('scroll', onScroll, { capture: true, passive: true });"), 'scroll capture listener must be passive');
	assert.ok(widgetsSrc.includes("window.addEventListener('resize', onResize, { passive: true });"), 'resize listener must be passive');
	assert.ok(widgetsSrc.includes('requestAnimationFrame(function()') && widgetsSrc.includes('cancelAnimationFrame(rafId)'), 'scroll/resize repositioning must coalesce with rAF and cancel on cleanup');
	assert.ok(/window\.removeEventListener\('scroll', onScroll, true\);\s*window\.removeEventListener\('resize', onResize\);/.test(widgetsSrc), '_schedMenuCleanup must remove scroll and resize listeners');
	assert.ok(widgetsSrc.includes('var schedulePosition = function()') && widgetsSrc.includes('schedulePosition();'), 'scroll/resize handlers must schedule repositioning');
	// 3) Unified Policy × Time popover removes legacy permanent/row-release actions; rule removal lives per row.
	assert.ok(!widgetsSrc.includes('data-gc-perm-forever="1"'), 'Permanent-block item must be removed from decoupled Schedule popover');
	assert.ok(!widgetsSrc.includes('data-gc-pop-release="1"'), 'Legacy on-demand Unblock action must be removed in favor of per-rule removal');
	assert.ok(widgetsSrc.includes('data-gc-del-rule='), 'Per-rule removal button must live inside Control ▾ popover');
	assert.ok(!widgetsSrc.includes('class="btn-ghost is-xs zora-gc-rel-btn is-ok-txt"'), 'Standalone row-level Release button must be removed');
	assert.ok(!widgetsSrc.includes('class="btn-ghost is-xs zora-gc-perm-btn is-danger-txt"'), 'Standalone row-level Forever button must be removed');
	assert.ok(!widgetsSrc.includes('class="micro-pill is-xs zora-gc-perm-btn"') && !widgetsSrc.includes('class="micro-pill is-xs zora-gc-rel-btn"'), 'Curfew perm/release must not use flashy custom micro-pill styling');
	assert.ok(!css.includes('.zora-gc-rel-btn'), 'dead .zora-gc-rel-btn CSS must stay pruned');
});

check('P6.15 Three-mode Block Schedules: weekly/monthly/once backend UI, formatting, expired state', () => {
	const rpcSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/rpc.js'), 'utf8');
	const settingsSrc = readSettingsBundleSrc();
	const widgetsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/widgets.js'), 'utf8');
	const css = fs.readFileSync(CASCADE_CSS_PATH, 'utf8');
	// rpc.js trailing optional args preserve existing callers while exposing new params.
	assert.ok(rpcSrc.includes("callSchedAdd: ['schedadd', 'mac,days,start,stop,name,mode,month_days,start_at,end_at,actions,policy_ids', 1]"), 'callSchedAdd signature must include mode/month_days/start_at/end_at/actions/policy_ids');
	assert.ok(rpcSrc.includes("callSchedSet: ['schedset', 'id,days,start,stop,name,mode,month_days,start_at,end_at,actions,policy_ids', 1]"), 'callSchedSet signature must include mode/month_days/start_at/end_at/actions/policy_ids');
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
	assert.ok(settingsSrc.includes("zrpc.callSchedSet(editId, daysStr, st, sp, name, mode, monthStr, startAt, endAt, '', '')"), 'schedset must send mode/month_days/start_at/end_at with pure time window');
	assert.ok(settingsSrc.includes("zrpc.callSchedAdd('', daysStr, st, sp, name, mode, monthStr, startAt, endAt, '', '')"), 'schedadd must send mode/month_days/start_at/end_at with pure time window');
	assert.ok(settingsSrc.includes('zwidgets.formatSchedSummary(r, zi18n.isEn())') && settingsSrc.includes('r.expired === true') && settingsSrc.includes("L('已结束', 'Expired')"), 'settings list must use summary labels and expired pill');
	// Widgets formatting helpers + tooltip monthly/once labels and expired state.
	assert.ok(widgetsSrc.includes('function formatSchedSummary(rule, en)') && widgetsSrc.includes('function formatSchedMonthLabel(') && widgetsSrc.includes('function formatSchedWeekLabel('), 'schedule formatting helpers missing');
	assert.ok(widgetsSrc.includes('formatSchedSummary(r, en)') && widgetsSrc.includes('formatSchedStateLabel(r, en)'), 'popover/tooltip must use shared schedule formatter/state');
	assert.ok(settingsSrc.includes('zora-sched-expired'), 'settings schedule list must show expired badge');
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
	const overviewSrc = readOverviewBundleSrc();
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
	// 4) Policy port rule chip removal moved into Settings -> Guard -> Curfew Rules -> Policies.
	assert.ok(widgetsSrc.includes('zora-gd-mem-search') && widgetsSrc.includes('zora-gd-open-rules'), 'Slim member drawer must provide search and jump to Curfew Rules');
	// 5) AutoDirect dry-run toolbar refresh/chevron icons + preserved handlers.
	assert.ok(widgetsSrc.includes('var ACT_ICO_REFRESH =') && widgetsSrc.includes('var ACT_ICO_CHEV_UP =') && widgetsSrc.includes('var ACT_ICO_CHEV_DOWN ='), 'AutoDirect dry-run icons missing');
	assert.ok(widgetsSrc.includes("data-ad-dry-refresh=\"1\" title=\"' + esc(en ? 'Refresh preview result' : '刷新模拟检测结果') + '\" aria-label=\"' + esc(en ? 'Refresh preview result' : '刷新模拟检测结果') + '\">' + ACT_ICO_REFRESH"), 'AutoDirect refresh icon/title/aria missing');
	assert.ok(widgetsSrc.includes("data-ad-dry-close=\"1\" title=\"' + esc(en ? 'Hide preview result' : '收起模拟检测结果') + '\" aria-label=\"' + esc(en ? 'Hide preview result' : '收起模拟检测结果') + '\">' + ACT_ICO_CHEV_UP"), 'AutoDirect hide chevron-up icon missing');
	assert.ok(widgetsSrc.includes("data-ad-dry-open=\"1\" title=\"' + esc(en ? 'Show preview result' : '展开模拟检测结果') + '\" aria-label=\"' + esc(en ? 'Show preview result' : '展开模拟检测结果') + '\">' + ACT_ICO_CHEV_DOWN"), 'AutoDirect show chevron-down icon missing');
	assert.ok(widgetsSrc.includes("box.querySelector('[data-ad-dry-open]')") && widgetsSrc.includes("box.querySelector('[data-ad-dry-close]')") && widgetsSrc.includes("box.querySelector('[data-ad-dry-refresh]')"), 'AutoDirect dry-run callbacks must remain');
	// Preserve Curfew text button and AutoDirect row text actions (not part of icon conversion).
	assert.ok(widgetsSrc.includes('zora-gc-sched-btn'), 'Curfew row Control ▾ button must remain');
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
	assert.ok((widgetsSrc.match(/confirmDestructive\(\{/g) || []).length >= 2, 'Block IP and Curfew Forever must each use confirm guard');
	assert.ok(widgetsSrc.includes("L('确认封禁目标 IP', 'Confirm IP Block')") && widgetsSrc.includes('Block destination IP ') && widgetsSrc.includes("L('封禁 IP', 'Block IP')"), 'Flows Block IP confirm copy missing');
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
	assert.ok(widgetsSrc.includes('zora-lf-app-cue') && widgetsSrc.includes('zicons.CHEV_DN'), 'Flows app button needs subtle caret cue');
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
	const overviewSrc = readOverviewBundleSrc();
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
	assert.ok(liveSrc.includes('zora-chart-zoombar') && liveSrc.includes('zora-zb-info') && liveSrc.includes('class="z-tag is-mono"') && liveSrc.includes('id="zora-lc-zb-info"') && liveSrc.includes('zora-zb-acts') && liveSrc.includes('zora-zb-btn') && liveSrc.includes('zora-zb-live'), 'Real-Time zoombar must use shared .zora-chart-zoombar/.zora-zb-* + .z-tag.is-mono classes');
	assert.ok(liveSrc.includes('class="zora-chart-zoombar" id="zora-lc-zoombar" hidden') && !liveSrc.includes('zora-lc-zoombar" hidden style='), 'Real-Time zoombar must use shared CSS + hidden attr with no inline style/border-bottom override');
	assert.ok(liveSrc.includes("zoombar.hidden = isLive; setStyleIf(zoombar, 'display', isLive ? 'none' : '');"), 'Real-Time zoombar show/hide must toggle hidden + style.display cleanly');
	assert.ok(liveSrc.includes("'Back to Live'") && liveSrc.includes("'● 返回实时'"), 'Real-Time live button must keep Back to Live label');
	assert.ok(widgetsSrc.includes('zora-chart-zoombar') && widgetsSrc.includes('zora-zb-info') && widgetsSrc.includes('class="z-tag is-mono" id="zora-wp-zb-range"') && widgetsSrc.includes('zora-zb-acts') && widgetsSrc.includes('zora-zb-btn') && widgetsSrc.includes('zora-zb-live'), 'Latency zoombar must use shared .zora-chart-zoombar/.zora-zb-* + .z-tag.is-mono classes');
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
	assert.ok(liveSrc.includes('zora-lc-chart-head') && liveSrc.includes('zora-wp-ranges zora-lc-ranges') && liveSrc.includes('data-lc-range="') && liveSrc.includes("['3m', '24h'].map") && liveSrc.includes('SVG_CALENDAR'), 'Real-Time segmented range toggle + calendar icon missing');
	assert.ok(liveSrc.includes("if (act === 'cal') self._openCustomCalPopover(btn);") && liveSrc.includes('else self._setSpan(act);'), 'Real-Time range button handlers missing');
	assert.ok(liveSrc.includes('zora-lc-cal-presets') && liveSrc.includes("'1h'") && liveSrc.includes("'7d'") && liveSrc.includes("'30d'") && liveSrc.includes("'90d'") && liveSrc.includes("'180d'") && liveSrc.includes("'all'") && liveSrc.includes("zh: '半年'") && liveSrc.includes("zh: '全部'"), 'Real-Time calendar popover quick presets missing');
	assert.ok(liveSrc.includes('activeKey = (!this.zoomWindow && quickKeys.indexOf(this.span) !== -1) ? this.span : \'\''), 'Real-Time range active sync missing');
	assert.ok(!liveSrc.includes("最近 ' + spanMins + ' 分钟") && !liveSrc.includes("Last ' + spanMins + 'm"), 'Real-Time live detail compact span must be removed');
	assert.ok(widgetsSrc.includes("fmtWpWindowRange(winStart, winEnd, resolution) + ' · ' + resolution") && widgetsSrc.includes('id="zora-wp-zb-range"') && !widgetsSrc.includes('zora-wp-zb-res'), 'Latency zoombar must combine range + resolution into one .zora-zb-badge pill');
	assert.ok(widgetsSrc.includes("'Back to Live'") && widgetsSrc.includes("'● 返回实时'") && widgetsSrc.includes("'● 实时'"), 'Latency live button must keep Back to Live / Live labels');
	assert.ok(widgetsSrc.includes('var calcClickSlice = function(ratio)') && widgetsSrc.includes('var target = wasDrag ? calcBrush(startX, curX) : calcClickSlice(Math.max(0, Math.min(1, curX / rect.width)));'), 'Latency scrubber short click must restore calcClickSlice window jump');
	assert.ok(!widgetsSrc.includes('/* short click on scrubber -> inspect Time Slice drawer instead of zooming */'), 'Latency scrubber must not open Time Slice drawer');
	assert.ok(widgetsSrc.includes("点击跳转时间窗或拖拽框选任意时间段") && widgetsSrc.includes("click to jump window or drag to brush a range"), 'Latency scrubber aria-label must describe window jump not time-slice');
	// Overview drawer listener + AbortController cleanup.
	assert.ok(overviewSrc.includes("window.addEventListener('zora:time-slice', this._onTimeSlice, evSig)"), 'overview must listen for zora:time-slice with AbortController signal');
	assert.ok(overviewSrc.includes('this._evAbort = (typeof AbortController === \'function\') ? new AbortController() : null;') && overviewSrc.includes('self._evAbort.abort();'), 'overview teardown must abort window/document AbortController');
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
	assert.ok(overviewSrc.includes("'—'") && overviewSrc.includes('data-route-kind=') && overviewSrc.includes('is-mixed') && overviewSrc.includes("Ltxt('直连', 'Direct')") && overviewSrc.includes("Ltxt('代理', 'Proxy')") && overviewSrc.includes("Ltxt('混合', 'Mixed')"), 'app rows need bytes-only dash fallback + route pill 直连/代理/混合');
	assert.ok(overviewSrc.includes('appFlowsFor') && overviewSrc.includes('f.src_ip') && overviewSrc.includes('f.app') && overviewSrc.includes('<details class="zora-ts-app"') && overviewSrc.includes('data-ts-flow=') && overviewSrc.includes('zora-ts-subflow-node'), 'app rows must expand inline matching flows domains/nodes');
	// By App view derives purely in JS from clients[].apps + flows.
	assert.ok(overviewSrc.includes('appGroupMap') && overviewSrc.includes('appGroups.sort') && overviewSrc.includes('renderAppGroupCard'), 'By App grouping derivation missing');
	assert.ok(overviewSrc.includes('data-ts-app-card=') && overviewSrc.includes('zora-ts-app-card-head') && overviewSrc.includes('<span class="z-tag is-mono">\' + esc(devCountTxt)') && overviewSrc.includes("Ltxt(' 台设备', ' devices')"), 'By App app cards need device count + header');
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
	assert.ok(/\.z-tag\.is-mono\s*\{[^}]*font-family:\s*var\(--font-mono\)/.test(css) && liveSrc.includes('<span class="z-tag is-mono" id="zora-lc-zb-info">'), 'zoombar info badge must use canonical .z-tag.is-mono');
	assert.ok(/\.zora-zb-acts\s*\{[^}]*display:\s*inline-flex[^}]*gap:\s*3px[^}]*flex-shrink:\s*0/.test(css), 'shared .zora-zb-acts missing');
	assert.ok(/\.zora-zb-btn,\s*\.btn-ghost\.zora-zb-btn\s*\{[^}]*width:\s*24px[^}]*height:\s*24px[^}]*padding:\s*0[^}]*border-radius:\s*999px/.test(css) && /\.zora-zb-btn svg[^{]*\{[^}]*width:\s*12px[^}]*height:\s*12px/.test(css), 'shared .zora-zb-btn 24x24 + 12x12 SVG missing');
	assert.ok(/\.zora-zb-live\s*\{[^}]*height:\s*24px[^}]*min-height:\s*24px[^}]*padding:\s*0 9px[^}]*border-radius:\s*var\(--radius-pill\)[^}]*font-size:\s*var\(--fs-micro\)[^}]*font-weight:\s*600/.test(css), 'shared .zora-zb-live pill missing');
	assert.ok(/html\[data-zora-mode="dark"\]\s+\.zora-chart-zoombar[^{]*\{/.test(css), 'shared zoombar needs dark-mode contrast override');
	assert.ok(!/\.zora-lc-zoombar\s*\{/.test(css) && !/\.zora-wp-zoombar\s*\{/.test(css) && !/\.zora-wp-zb-/.test(css), 'duplicate divergent chart zoombar CSS must be removed');
	assert.ok(/\.zora-ts-inspect-btn:hover\s*\{[^}]*box-shadow:/.test(css), 'Inspect icon button needs smooth hover glow');
	assert.ok(/\.zora-lc-xaxis \.is-now\s*\{[^}]*color:\s*var\(--ink-muted\)[^}]*font-weight:\s*400/.test(css), 'Real-Time Now axis label must be muted regular matching Latency');
	assert.ok(/html\[data-zora-mode="dark"[\s\S]*?\.zora-ts-inspect-btn\s*\{/.test(css), 'Inspect moment button needs dark theme tint');
	// Fixed single-line Real-Time detail bar: zero hover height shift, pinned badge/button, ellipsis text.
	assert.ok(/\.zora-lc-detail\s*\{[^}]*height:\s*28px/.test(css) && /\.zora-lc-detail\s*\{[^}]*min-height:\s*28px/.test(css) && /\.zora-lc-detail\s*\{[^}]*max-height:\s*28px/.test(css) && /\.zora-lc-detail\s*\{[^}]*flex-wrap:\s*nowrap/.test(css) && /\.zora-lc-detail\s*\{[^}]*overflow:\s*hidden/.test(css) && /\.zora-lc-detail\s*\{[^}]*white-space:\s*nowrap/.test(css), 'Real-Time detail bar must be fixed 28px single-line height with nowrap/hidden overflow');
	assert.ok(liveSrc.includes('zlc-d-text') && /\.zlc-d-text\s*\{[^}]*min-width:\s*0[^}]*overflow:\s*hidden[^}]*text-overflow:\s*ellipsis/.test(css), 'hover readout text span needs min-width 0 + ellipsis overflow');
	assert.ok(/\.zora-lc-detail \.z-status,\s*\.zora-lc-detail \.zora-ts-inspect-btn,\s*\.zora-lc-detail \.ztd-sep\s*\{[^}]*flex-shrink:\s*0/.test(css), 'status badge + Inspect button must stay pinned/unclipped in detail bar');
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
	assert.ok(/\.z-status\.is-ok \.z-status-dot\s*\{[^}]*var\(--ok\)/.test(css) && /\.z-status\.is-accent \.z-status-dot\s*\{[^}]*var\(--accent\)/.test(css) && /\.z-status\.is-warn \.z-status-dot\s*\{[^}]*var\(--warn\)/.test(css), 'canonical .z-status semantic dot CSS missing');
	assert.ok(/@media \(max-width: 560px\)\s*\{[\s\S]*?\.zora-ts-dev-head[\s\S]*?\.zora-ts-app-flows/.test(css), '<=560px mobile wrapping CSS missing');
	assert.ok(/html\[data-zora-mode="dark"[\s\S]*?\.zora-ts-dev-card\s*\{/.test(css), 'hierarchical cards need dark theme styling');
	// Backend hierarchical schema + history nesting + 1m ring / disk archive assertions.
	const timesliceSrc = fs.readFileSync(path.join(REPO_ROOT, 'zorad/crates/zora-core/src/timeslice.rs'), 'utf8');
	const schedulerDir = path.join(REPO_ROOT, 'zorad/crates/zora-core/src/scheduler');
	const schedulerSrc = fs.readdirSync(schedulerDir)
		.filter((f) => f.endsWith('.rs'))
		.sort()
		.map((f) => fs.readFileSync(path.join(schedulerDir, f), 'utf8'))
		.join('\n');
	const settingsSrc = readSettingsBundleSrc();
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
	const settingsSrc = readSettingsBundleSrc();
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
	assert.ok(rpcRust.includes('const PREF_KEYS: [&str; 20]'), 'PREF_KEYS length must be 20');
	assert.ok(rpcRust.includes('fn is_hex_rgb(s: &str) -> bool') && rpcRust.includes('obj.len() > 32') && rpcRust.includes('"invalid palette_custom"') && rpcRust.includes('"invalid iface_colors"'), 'Rust validation for palette_custom/iface_colors missing');
	assert.ok(rpcRust.includes('test_prefsset_palette_custom_and_iface_colors_validation'), 'Rust palette validation test missing');
});

check('P6.22 Bento layout save never poisoned by legacy cadence + immediate Done flush', () => {
	const rpcSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/rpc.js'), 'utf8');
	const overviewSrc = readOverviewBundleSrc();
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
	const overviewSrc = readOverviewBundleSrc();
	const proxySrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/proxy_map.js'), 'utf8');
	// Live status tier: Latency + Domains + Clients use DESIGN.md .z-status + .z-status-dot (neutral pill + glowing dot).
	assert.ok(widgetsSrc.includes("'class': 'z-status is-ok', id: 'zora-wp-grade'") && widgetsSrc.includes("E('span', { 'class': 'z-status-dot', 'aria-hidden': 'true' })") && widgetsSrc.includes('setStatusBadge(gradeEl, gradeCls, zi18n.t(gradeKey))'), 'Latency #zora-wp-grade must use .z-status + .z-status-dot');
	assert.ok(!/\.zora-wp-grade\s*\{/.test(css) && !/\.zora-wp-grade\.is-(ok|warn|danger)/.test(css), 'Latency grade bespoke pill CSS must be removed');
	assert.ok(widgetsSrc.includes('if (gradeEl) gradeEl.hidden = true;'), 'Latency grade must hide cleanly in history mode');
	assert.ok(widgetsSrc.includes("'class': 'z-status is-muted', id: 'zora-dr-health-pill'") && widgetsSrc.includes("pill.className = 'z-status is-muted'") && widgetsSrc.includes("pill.className = 'z-status ' + ((dnssecOk && learnOk) ? 'is-ok' : 'is-warn')"), 'Domains #zora-dr-health-pill must use .z-status + .z-status-dot');
	assert.ok(!/\.zora-dr-health-pill\s*\{/.test(css), 'Domains bespoke health pill box CSS must be removed');
	assert.ok(widgetsSrc.includes("role: 'status', tabindex: '0'") && widgetsSrc.includes("pill.setAttribute('data-tip', fullTip)"), 'Domains health status must keep role/tabindex/data-tip');
	// Mode/engine/status tier: unified DESIGN.md .z-status + .z-tag + .z-banner primitives.
	assert.ok(overviewSrc.includes("'id': 'zora-wan-mode', 'class': 'z-status is-accent'") && overviewSrc.includes("setClassIf(wanModeEl, 'z-status ' + wmTone)") && !/zora-wan-mode[^\n]*zora-card-status/.test(overviewSrc), 'Clients #zora-wan-mode must use .z-status + .z-status-dot');
	assert.ok(/--fs-pill:\s*10px/.test(css), ':root must define --fs-pill: 10px');
	const zStatusBlock = (css.match(/^\.z-status\s*\{[^}]*\}/m) || [''])[0];
	assert.ok(/height:\s*20px/.test(zStatusBlock) && /border-radius:\s*var\(--radius-pill\)/.test(zStatusBlock) && /font-size:\s*var\(--fs-pill\)/.test(zStatusBlock) && /line-height:\s*1;/.test(zStatusBlock) && !/text-box:\s*trim-both\s+cap\s+alphabetic/.test(zStatusBlock), 'canonical .z-status must be 20px pill with fs-pill, line-height: 1, and no unconditional cap-alphabetic CJK upward shift');
	assert.ok(/html\[data-zora-lang="en"\][\s\S]{0,420}\.mono,\s*\.is-mono,\s*\[class\*="is-dscp-"\]\)\s*,[\s\S]{0,200}\{\s*text-box:\s*trim-both\s+cap\s+alphabetic;\s*\}/.test(css), 'script-aware EN + mono/DSCP pill rule must apply text-box: trim-both cap alphabetic');
	assert.ok(/html\[data-zora-lang="en"\][\s\S]{0,160}\.z-status\s*>\s*span:not\(\.z-status-dot\)[\s\S]{0,240}\{\s*padding-block:\s*2px;\s*\}/.test(css), 'EN/mono .z-status label span must apply 2px symmetric padding-block descender guard when text-box-trim is active');
	assert.ok(/\.z-status\s*>\s*span:not\(\.z-status-dot\)\s*\{[^}]*line-height:\s*1\.2[^}]*padding-block:\s*1px/.test(css), '.z-status label span must pair line-height: 1.2 with symmetric 1px padding-block descender guard');
	assert.ok(/\.z-banner\.is-compact,\s*\.bento-card\s+\.z-banner/.test(css), 'compact .z-banner rule for Bento cards missing');
	for (const id of ['zora-pm-engine-badge', 'zora-lf-mode', 'zora-ad-mode']) {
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
	const settingsSrc = readSettingsBundleSrc();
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
	for (const sel of ['.z-status', '.z-status.is-ok .z-status-dot', '.z-status.is-danger .z-status-dot', '.zora-ad-excl', '.zora-ad-excl-head', '.zora-ad-excl-search', '.zora-ad-excl-add', '.zora-ad-excl-list', '.zora-ad-excl-row', '.zora-ad-excl-dom', '.zora-ad-excl-empty']) {
		assert.ok(css.includes(sel), `AutoDirect CSS missing: ${sel}`);
	}
	assert.ok(/\.zora-ad-excl-list\s*\{[^}]*max-height:\s*260px[^}]*overflow-y:\s*auto/.test(css), 'exclude list must scroll within 260px');
	assert.ok(/\.z-status\.is-ok \.z-status-dot\s*\{[^}]*background:\s*var\(--ok\)/.test(css) && /\.z-status\.is-danger \.z-status-dot\s*\{[^}]*background:\s*var\(--danger\)/.test(css), 'probe result .z-status pills must use semantic dot tokens');
	assert.ok(widgetsSrc.includes('!hasActiveProbe') && widgetsSrc.includes('self._adDryOpen || (self._adDryPending && !self._adDryDismissed)'), 'probe_one must not auto-expand dry-run preview box or spin dry-run button');
	assert.ok(widgetsSrc.includes('<div class="zora-ad-sub"><span class="zora-muted-note tabular zora-ad-meta">') && /\.zora-ad-sub\s*\{[^}]*height:\s*18px[^}]*flex-wrap:\s*nowrap/.test(css) && /\.z-status\.is-xs\s*\{[^}]*height:\s*20px/.test(css), 'probe result .z-status.is-xs pill must stay inline on row 2');
	assert.ok(/@media \(max-width:\s*560px\)\s*\{[\s\S]{0,220}\.zora-ad-excl-search\s*\{[^}]*flex-basis:\s*100%/.test(css), 'exclude table needs <=560px responsive rule');
});

check('P6.25 Apps custom date calendar + AutoDirect manual policy group route_to', () => {
	const rpcSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/rpc.js'), 'utf8');
	const overviewSrc = readOverviewBundleSrc();
	const widgetsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/widgets.js'), 'utf8');
	const css = fs.readFileSync(CASCADE_CSS_PATH, 'utf8');
	assert.ok(rpcSrc.includes("callAppStats: ['appstats', 'range,start,end']"), 'callAppStats must accept start/end');
	assert.ok(rpcSrc.includes("callAutoDirectAct: ['autodirectact', 'action,target,group', 1]"), 'callAutoDirectAct must accept group');
	assert.ok(overviewSrc.includes("id': 'zora-apps-range-btn") && overviewSrc.includes('_openAppsCalPopover') && overviewSrc.includes('zui.mountRangeCalendar') && overviewSrc.includes('avail_days'), 'Apps card must mount shared range calendar popover with avail_days');
	assert.ok(overviewSrc.includes("this._fetchAppsForRange") || overviewSrc.includes("zrpc.callAppStats('custom', startDate, endDate)"), 'Apps calendar Apply must query custom start/end');
	assert.ok(widgetsSrc.includes("callAutoDirectAct('route_to', domName, grp)") && widgetsSrc.includes('zora-ad-route-pop') && widgetsSrc.includes("Array.isArray(d.groups)"), 'AutoDirect row must open dynamic policy group routing menu');
	assert.ok(css.includes('.zora-ad-route-pop') && /zora-ad-route-item\s*\{[^}]*flex-shrink:\s*0[^}]*min-height:\s*32px/.test(css) && !css.includes('.zora-apps-cal-btn'), 'CSS styles for route menu (non-shrinking 32px items) required and dead .zora-apps-cal-btn must stay pruned');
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
	const surfPrepaintIdx = headerSrc.search(/(?:localStorage\.getItem|lsGet)\('zora_surface'\)/);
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

	// 4) Backend PREF_KEYS (Rust) and UI controls (menu-zora.js + settings.js) wire "surface".
	const rpcRust = fs.readFileSync(path.join(REPO_ROOT, 'zorad/crates/zora-core/src/rpc_write_config.rs'), 'utf8');
	const menuSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'menu-zora.js'), 'utf8');
	const settingsSrc = readSettingsBundleSrc();
	const rustPrefKeysMatch = rpcRust.match(/const\s+PREF_KEYS:\s*\[&str;\s*\d+\]\s*=\s*\[[\s\S]*?\];/);
	assert.ok(rustPrefKeysMatch && rustPrefKeysMatch[0].includes('"surface"'), 'rpc_write_config.rs PREF_KEYS must include "surface"');
	assert.ok(menuSrc.includes('data-zora-set-surface'), 'menu-zora.js must wire data-zora-set-surface');
	assert.ok(settingsSrc.includes('data-set-surface'), 'settings.js must wire data-set-surface');
});

check('P6.27 Multi-core Auto-Direct UI: callAutoDirectStatus, Mihomo/sing-box i18n, dynamic mode badge & mount guides', () => {
	const rpcSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/rpc.js'), 'utf8');
	const i18nSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/i18n.js'), 'utf8');
	const widgetsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/widgets.js'), 'utf8');
	const settingsSrc = readSettingsBundleSrc();
	const proxySrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/proxy_map.js'), 'utf8');
	const overviewSrc = readOverviewBundleSrc();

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
	const settingsSrc = readSettingsBundleSrc();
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
	const settingsSrc = readSettingsBundleSrc();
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

check('P6.30 Scheme C Time-Slice 3-tier slider UI, archive-lock hot hours, unified borderless budget & Rust parity', () => {
	const settingsSrc = readSettingsBundleSrc();
	const overviewSrc = readOverviewBundleSrc();
	const i18nSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/i18n.js'), 'utf8');
	const css = fs.readFileSync(CASCADE_CSS_PATH, 'utf8');
	const stateRs = fs.readFileSync(path.join(REPO_ROOT, 'zorad/crates/zora-core/src/state.rs'), 'utf8');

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

	// 4) state.rs: policy defaults, bounds & 10|30|60 snap parity
	for (const k of ['timeslice_2s_minutes', 'timeslice_bucket_sec', 'timeslice_1m_hours', 'timeslice_1m_max_flows', 'timeslice_archive_days', 'dns_log_max_rows', 'flow_log_max_rows']) {
		assert.ok(stateRs.includes(k), `state.rs missing policy field "${k}"`);
	}
	assert.ok(/timeslice_2s_minutes:\s*5/.test(stateRs) && stateRs.includes('normalize_timeslice_bucket_sec'), 'state.rs must define timeslice_2s_minutes default=5 and normalize_timeslice_bucket_sec');
	assert.ok(/timeslice_bucket_sec:\s*60/.test(stateRs), 'state.rs must define timeslice_bucket_sec default=60');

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
	const overviewSrc = readOverviewBundleSrc();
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
		/var metaSig = \[\s*lang,\s*this\.dnsFrozen \? 1 : 0,\s*dnsSec,/.test(widgetsSrc) &&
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
	const overviewSrc = readOverviewBundleSrc();
	const i18nSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/i18n.js'), 'utf8');
	const rpcSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/rpc.js'), 'utf8');
	assert.ok(overviewSrc.includes('showHours: true'), 'Apps calendar must enable showHours');
	assert.ok(overviewSrc.includes('res.startKey') && overviewSrc.includes('res.endKey'), 'Apps calendar Apply must use startKey/endKey');
	assert.ok(overviewSrc.includes("zrpc.callAppStats('custom', startDate, endDate)") || overviewSrc.includes("callAppStats('custom',"), 'custom hour range must pass key bounds to callAppStats');
	assert.ok(overviewSrc.includes('hourly_available') && overviewSrc.includes('fallback_daily_only') && overviewSrc.includes('apps.hour_fallback_note') && overviewSrc.includes('apps.daily_only_note'), 'Apps UI must surface daily-only/hour fallback honesty');
	assert.ok(overviewSrc.includes('sK.hr') && overviewSrc.includes('eK.hr') && overviewSrc.includes('–'), 'getAppsRangeLabel must format compact hour ranges');
	assert.ok(i18nSrc.includes("'apps.daily_only_note'") && i18nSrc.includes("'apps.hour_fallback_note'") && i18nSrc.includes("'apps.daily_only_tip'"), 'i18n must define daily-only fallback labels');
	assert.ok(rpcSrc.includes("callAppStats: ['appstats', 'range,start,end']"), 'appstats RPC must accept start/end bounds');
	// Rust unified ledger invariants and hour-range contract.
	const rustSrc = fs.readFileSync(path.join(REPO_ROOT, 'zorad/crates/zora-core/src/app_ledger.rs'), 'utf8');
	const rpcAppSrc = fs.readFileSync(path.join(REPO_ROOT, 'zorad/crates/zora-core/src/rpc_appid.rs'), 'utf8');
	assert.ok(rustSrc.includes('pub struct AppLedgerDoc') && rustSrc.includes('pub hours: BTreeMap') && rustSrc.includes('fn fold_hours'), 'Rust unified ledger model missing');
	assert.ok(rpcAppSrc.includes('hourly_available') && rpcAppSrc.includes('fallback_daily_only') && rpcAppSrc.includes('parse_ledger_bound'), 'Rust appstats hour-range/fallback contract missing');
});

check('P6.33 Apps header custom-hour guard: preset week with folded history never shows hour-filter-ignored warning', () => {
	const overviewSrc = readOverviewBundleSrc();
	const sig = '\tupdateAppsHeader: function() {';
	const start = overviewSrc.indexOf(sig);
	const end = overviewSrc.indexOf('\n\tupdateAppsCard: function()', start);
	assert.ok(start > 0 && end > start, 'updateAppsHeader method must be extractable');
	const body = overviewSrc.slice(start + sig.length, end).replace(/\n\t\},\s*$/, '');
	const fn = new Function('zi18n', 'Ltxt', 'return function() {' + body + '\n};')(
		{ t: (k) => k, isEn: () => false },
		(zh, en) => zh
	);
	// Must not throw when called from load() before rebuildBentoGrid() initializes cardEls.
	fn.call({ appsRange: 'today', appStats: {} });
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
	const settingsSrc = readSettingsBundleSrc();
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

	// Empirical PVE CT 102 x86_64-musl (mallocng) Step 2 measured presets (SQLite-only history.db + logs.db, MiB)
	const baseLogs = { ld: 35, dh: 30, wp: 7, kb: 256, ev: 800, dl: 2000, fl: 2000, ts2s: 5, bsec: 60, tsH: 24, tsF: 50, tsA: 0 };
	assert.ok(
		i18nSrc.includes('1s/2s {m2s}'),
		'i18n.js st.ts_calc_ram_split should label the ring as 1s/2s {m2s}'
	);
	assert.ok(
		settingsSrc.includes("caps.storage_tier === 'tiny'") &&
		settingsSrc.includes("st.storage_tier === 'tiny'") &&
		settingsSrc.includes('hasSqlite && !isTiny'),
		'getBudgetCaps must derive isTiny from storage_tier and gate has1s on !isTiny (not !sqliteOnly)'
	);
	const sqOnly = calcPolicyBudget(
		{ ...baseLogs, '1m': 7, '1h': 30, '1d': 90, app: 7, pr: 7 },
		{ hasSqlite: true, has1s: true, sqliteOnly: true, storageTier: 'balanced' }
	);
	assert.equal(sqOnly.sqliteOnly, true);
	assert.equal(sqOnly.jsonFlash, 0, 'SQLite-only history must have 0 legacy JSON flash');
	assert.equal(sqOnly.storageTier, 'balanced');

	// 2a) ALL 6 measured Step 2 history.db presets (steady main + 900s -wal + 32 KiB -shm) within ±2.0%
	const presets = [
		{ name: 'tier_tiny',      p: { ...baseLogs, '1m': 3,  '1h': 14,  '1d': 60,  app: 3,   pr: 3   }, tier: 'tiny',     sqliteMeas: 1.91  },
		{ name: 'default_7d',     p: { ...baseLogs, '1m': 7,  '1h': 30,  '1d': 90,  app: 7,   pr: 7   }, tier: 'balanced', sqliteMeas: 3.57  },
		{ name: 'balanced_30d',   p: { ...baseLogs, '1m': 30, '1h': 30,  '1d': 90,  app: 30,  pr: 30  }, tier: 'balanced', sqliteMeas: 10.08 },
		{ name: 'halfyear_180d',  p: { ...baseLogs, '1m': 30, '1h': 180, '1d': 365, app: 180, pr: 180 }, tier: 'archive',  sqliteMeas: 34.82 },
		{ name: 'year_365d',      p: { ...baseLogs, '1m': 30, '1h': 365, '1d': 365, app: 365, pr: 365 }, tier: 'archive',  sqliteMeas: 51.56 },
		{ name: 'year_ui_preset', p: { ...baseLogs, '1m': 60, '1h': 365, '1d': 730, app: 365, pr: 365 }, tier: 'archive',  sqliteMeas: 53.17 }
	];
	for (const c of presets) {
		const r = calcPolicyBudget(c.p, { hasSqlite: true, has1s: true, storageTier: c.tier });
		const sqErr = Math.abs(r.sqliteFlash - c.sqliteMeas) / c.sqliteMeas;
		assert.ok(sqErr <= 0.02, `${c.name} sqliteFlash ${r.sqliteFlash.toFixed(3)} vs measured ${c.sqliteMeas} exceeded 2% (${(sqErr * 100).toFixed(2)}%)`);
		assert.equal(r.jsonFlash, 0, `${c.name} must have 0 legacy JSON flash`);
		assert.equal(r.sqliteOnly, true);
		assert.equal(r.hasSqlite, true);
		assert.equal(r.storageTier, c.tier);
		assert.equal(r.has1s, c.tier !== 'tiny');
		assert.equal(r.genDisk, r.genFlash);
		assert.equal(r.ram2s, r.ram2sTyp);
		assert.equal(r.ramAgg, r.ramAggTyp);
	}

	// 2b) logs.db flash accuracy across dns / flow / evlog sweeps (within ±2.0% for all >= 0.23 MiB checkpoints)
	const logsSweeps = [
		{ name: '2k_dns',   dl: 2000,  fl: 0,     ev: 0,    meas: 0.23 },
		{ name: '20k_dns',  dl: 20000, fl: 0,     ev: 0,    meas: 1.77 },
		{ name: '50k_dns',  dl: 50000, fl: 0,     ev: 0,    meas: 4.40 },
		{ name: '2k_flow',  dl: 0,     fl: 2000,  ev: 0,    meas: 0.30 },
		{ name: '20k_flow', dl: 0,     fl: 20000, ev: 0,    meas: 2.45 },
		{ name: '50k_flow', dl: 0,     fl: 50000, ev: 0,    meas: 6.13 },
		{ name: '5k_ev',    dl: 0,     fl: 0,     ev: 5000, meas: 1.10 }
	];
	for (const s of logsSweeps) {
		const r = calcPolicyBudget(
			{ ...baseLogs, '1m': 7, '1h': 30, '1d': 90, app: 7, pr: 7, dl: s.dl, fl: s.fl, ev: s.ev },
			{ storageTier: 'balanced', has1s: true }
		);
		const err = Math.abs(r.logsDbFlash - s.meas) / s.meas;
		assert.ok(err <= 0.02, `logs.db ${s.name} flash ${r.logsDbFlash.toFixed(4)} vs measured ${s.meas} exceeded 2% (${(err * 100).toFixed(2)}%)`);
	}
	const ev500 = calcPolicyBudget(
		{ ...baseLogs, '1m': 7, '1h': 30, '1d': 90, app: 7, pr: 7, dl: 0, fl: 0, ev: 500 },
		{ storageTier: 'balanced', has1s: true }
	);
	assert.ok(Math.abs(ev500.logsDbFlash - 0.17) <= 0.01, `logs.db 500_ev flash ${ev500.logsDbFlash.toFixed(4)} should be within 0.01 MiB of 0.17 MiB`);
	const combLogs = calcPolicyBudget(
		{ ...baseLogs, '1m': 7, '1h': 30, '1d': 90, app: 7, pr: 7, dl: 2000, fl: 2000, ev: 1500 },
		{ storageTier: 'balanced', has1s: true }
	);
	assert.ok(Math.abs(combLogs.logsDbFlash - 0.75) <= 0.05, `logs.db combined default truncated ${combLogs.logsDbFlash.toFixed(3)} should track 0.75 MiB`);
	assert.ok(Math.abs((combLogs.logsDbFlash + combLogs.logsDbWal) - 1.10) <= 0.05, `logs.db combined pre-ckpt active WAL ${(combLogs.logsDbFlash + combLogs.logsDbWal).toFixed(3)} should track 1.10 MiB`);
	assert.ok(combLogs.diskPeak > combLogs.diskTotal, 'Balanced diskPeak must include logs.db active WAL headroom');

	// 2c) Tiny tier moves logs.db from Flash to RAM/tmpfs and uses cache_size=-512 HistoryDb/LogsDb RSS
	const tinyLow = calcPolicyBudget(
		{ ...baseLogs, '1m': 3, '1h': 14, '1d': 60, app: 3, pr: 3, dl: 2000, fl: 2000, ev: 1500 },
		{ storageTier: 'tiny', has1s: true }
	);
	const tinyHigh = calcPolicyBudget(
		{ ...baseLogs, '1m': 3, '1h': 14, '1d': 60, app: 3, pr: 3, dl: 20000, fl: 2000, ev: 1500 },
		{ storageTier: 'tiny', has1s: true }
	);
	const balSame = calcPolicyBudget(
		{ ...baseLogs, '1m': 3, '1h': 14, '1d': 60, app: 3, pr: 3, dl: 2000, fl: 2000, ev: 1500 },
		{ storageTier: 'balanced', has1s: true }
	);
	const balMaxLogs = calcPolicyBudget(
		{ ...baseLogs, '1m': 7, '1h': 30, '1d': 90, app: 7, pr: 7, dl: 50000, fl: 50000, ev: 5000 },
		{ storageTier: 'balanced', has1s: true }
	);
	assert.equal(tinyLow.storageTier, 'tiny');
	assert.equal(tinyLow.has1s, false, 'Tiny tier must gate has1s off');
	assert.equal(tinyLow.logsDbFlash, 0, 'Tiny tier logs.db lives on tmpfs and contributes 0 Flash');
	assert.equal(tinyLow.genFlash, tinyHigh.genFlash, 'Growing logs.db rows on Tiny tier must not increase Flash');
	const expectedTmpfsDelta = (18000 * 0.0890) / 1024;
	assert.ok(Math.abs((tinyHigh.genRam - tinyLow.genRam) - expectedTmpfsDelta) < 1e-9, 'Growing logs.db rows on Tiny tier must add exact tmpfs delta to genRam');
	assert.ok(Math.abs(tinyLow.histRam - 3.65) < 1e-9, `Tiny HistoryDb RSS must be 3.65 MiB (-512 cache), got ${tinyLow.histRam}`);
	assert.ok(tinyLow.histRam < balSame.histRam, 'Tiny HistoryDb RSS (-512) must be lower than Balanced (-2000)');
	assert.ok(Math.abs(tinyLow.logsRam - (2.12 + balSame.logsDbFlash)) < 1e-9, 'Tiny LogsDb RSS must be 2.12 + logsDb tmpfs size');
	assert.ok(Math.abs(balSame.logsRam - (2.15 + 5500 * 0.000032)) < 1e-9, 'Balanced LogsDb RSS must match calibrated 5.5k row delta');
	assert.ok(Math.abs(balMaxLogs.logsRam - 3.75) < 1e-9, `Balanced LogsDb RSS must cap at 3.75 MiB at >=50k rows, got ${balMaxLogs.logsRam}`);

	// 3) 90d hourly fold inflection: app_days > 90 marginal daily growth drops by >= 3.5x vs <= 90
	const p89 = calcPolicyBudget({ ...baseLogs, '1m': 7, '1h': 30, '1d': 90, app: 89, pr: 7 }, { storageTier: 'balanced', has1s: true });
	const p90 = calcPolicyBudget({ ...baseLogs, '1m': 7, '1h': 30, '1d': 90, app: 90, pr: 7 }, { storageTier: 'balanced', has1s: true });
	const p91 = calcPolicyBudget({ ...baseLogs, '1m': 7, '1h': 30, '1d': 90, app: 91, pr: 7 }, { storageTier: 'balanced', has1s: true });
	const dPre = p90.genFlash - p89.genFlash;
	const dPost = p91.genFlash - p90.genFlash;
	assert.ok(dPre / dPost >= 3.5, `expected >= 3.5x drop in marginal daily flash after 90d fold, got ${(dPre / dPost).toFixed(2)}x`);
	assert.ok((p90.sqliteFlash - p89.sqliteFlash) / (p91.sqliteFlash - p90.sqliteFlash) >= 3.5, 'SQLite marginal daily growth must drop >= 3.5x after 90d');

	// 4) On-demand 1s sampling doubles peak 1s/2s ring RAM exactly (2.0x)
	const p1sOn = calcPolicyBudget({ ...baseLogs, '1m': 7, '1h': 30, '1d': 90, app: 7, pr: 7, ts2s: 15, tsF: 100 }, { storageTier: 'balanced', has1s: true });
	const p1sOff = calcPolicyBudget({ ...baseLogs, '1m': 7, '1h': 30, '1d': 90, app: 7, pr: 7, ts2s: 15, tsF: 100 }, { storageTier: 'balanced', has1s: false });
	assert.ok(Math.abs((p1sOn.ram2sPeak / p1sOff.ram2sPeak) - 2.0) < 1e-9, `expected exact 2.0x ram2sPeak with has1s=true, got ${p1sOn.ram2sPeak / p1sOff.ram2sPeak}`);
	assert.equal(p1sOn.ram2sTyp, p1sOff.ram2sTyp, 'steady 2s background ram2sTyp must stay identical regardless of 1s peak ceiling');
	assert.equal(p1sOn.procBaseRam, 8.5, 'procBaseRam must reflect measured zorad idle VmRSS');
	assert.ok(Math.abs(p1sOn.ram2sLive - (p1sOn.ram2sTyp * 2)) < 1e-9, 'ram2sLive must double for active 1s sampling');
	assert.equal(p1sOff.ram2sLive, p1sOff.ram2sTyp, 'ram2sLive must equal ram2sTyp when 1s is gated off');
	assert.ok(Math.abs(p1sOn.ramTotal - (p1sOn.procBaseRam + p1sOn.genRam + p1sOn.ram2sLive + p1sOn.ramAggTyp)) < 1e-9, 'ramTotal must align with VmRSS (proc + gen + active 1s/2s + rollup)');

	// 5) 730d (2-year) long-run monotonicity & bounded RAM sanity
	const yr365 = calcPolicyBudget(presets[4].p, { storageTier: 'archive', has1s: true });
	const yrUi = calcPolicyBudget(presets[5].p, { storageTier: 'archive', has1s: true });
	const yr730 = calcPolicyBudget({ ...baseLogs, '1m': 60, '1h': 730, '1d': 730, app: 730, pr: 730 }, { storageTier: 'archive', has1s: true });
	assert.ok(yr365.sqliteFlash < yrUi.sqliteFlash && yrUi.sqliteFlash < yr730.sqliteFlash, 'history.db flash must stay strictly monotonic through 730d');
	assert.ok(yr730.sqliteFlash > 70 && yr730.sqliteFlash < 100, `730d sqliteFlash expected in (70, 100) MiB, got ${yr730.sqliteFlash.toFixed(2)} MiB`);
	assert.ok(yr365.genRam > 0 && yr365.genRam < 10 && yr730.genRam < 10, `expected bounded steady genRam < 10 MB at 365d/730d, got ${yr730.genRam.toFixed(2)} MB`);
	assert.ok(Math.abs((yr365.genRamPeak - yr365.genRam) - 1.48) < 1e-9, `expected TrafficRamState surge delta 1.48 MB, got ${(yr365.genRamPeak - yr365.genRam).toFixed(4)}`);

	// 6) Legacy v3 !hasSqlite branch is retired: SQLite-only model is always used.
	assert.ok(
		!/opts\.hasSqlite/.test(fnSrc) && !/if\s*\(\s*hasSqlite\s*\)/.test(fnSrc) && !/hasSqlite\s*\?/.test(fnSrc) && !/appHrV3|appFoldV3/.test(fnSrc),
		'calcPolicyBudget must not contain the dead !hasSqlite legacy v3 branch'
	);
	const legacyOpt = calcPolicyBudget({ ...baseLogs, '1m': 7, '1h': 30, '1d': 90, app: 7, pr: 7 }, { hasSqlite: false, has1s: false });
	const sqliteOpt = calcPolicyBudget({ ...baseLogs, '1m': 7, '1h': 30, '1d': 90, app: 7, pr: 7 }, { hasSqlite: true, has1s: false });
	assert.equal(legacyOpt.hasSqlite, true, 'calcPolicyBudget always reports SQLite model');
	assert.equal(legacyOpt.jsonFlash, 0, 'legacy JSON flash is permanently 0 in SQLite-only v4');
	assert.ok(legacyOpt.sqliteFlash > 0, 'SQLite flash model must always be used');
	assert.equal(legacyOpt.sqliteFlash, sqliteOpt.sqliteFlash, 'hasSqlite option must no longer switch to a legacy model');
	const l89 = calcPolicyBudget({ ...baseLogs, '1m': 7, '1h': 30, '1d': 90, app: 89, pr: 7 }, { hasSqlite: false, has1s: false });
	const l90 = calcPolicyBudget({ ...baseLogs, '1m': 7, '1h': 30, '1d': 90, app: 90, pr: 7 }, { hasSqlite: false, has1s: false });
	const l91 = calcPolicyBudget({ ...baseLogs, '1m': 7, '1h': 30, '1d': 90, app: 91, pr: 7 }, { hasSqlite: false, has1s: false });
	assert.ok((l90.sqliteFlash - l89.sqliteFlash) / (l91.sqliteFlash - l90.sqliteFlash) >= 3.5, 'SQLite model must fold app_hourly at 90d');
});

check('P6.35 Frontend split DAG acyclicity & LuCI baseclass.extend prototype-chain mixin preservation', () => {
	function extractRequires(relPath) {
		const src = fs.readFileSync(path.join(RESOURCES_DIR, relPath), 'utf8');
		const out = [];
		const re = /^['"]require\s+([a-zA-Z0-9_.-]+)(?:\s+as\s+[a-zA-Z0-9_$]+)?['"];?\s*$/gm;
		let m;
		while ((m = re.exec(src)) !== null) out.push(m[1]);
		return out;
	}

	// 1) Acyclic DAG rules for settings & overview split modules
	const settingsSharedReqs = extractRequires('zora/settings/shared.js');
	assert.ok(
		!settingsSharedReqs.some((r) => r === 'zora.settings' || r.startsWith('zora.settings.')),
		`zora/settings/shared.js must not require zora.settings or zora.settings.*: ${settingsSharedReqs.join(', ')}`
	);
	const overviewFormatReqs = extractRequires('zora/overview/format.js');
	assert.ok(
		!overviewFormatReqs.some((r) => r === 'view.zora.overview' || r.startsWith('zora.overview.')),
		`zora/overview/format.js must not require view.zora.overview or zora.overview.*: ${overviewFormatReqs.join(', ')}`
	);

	const settingsTabs = ['appearance', 'guard', 'feeds', 'modules', 'qos', 'wg', 'notify', 'system', 'logs'];
	for (const tab of settingsTabs) {
		const reqs = extractRequires(`zora/settings/${tab}.js`);
		assert.ok(!reqs.includes('zora.settings'), `zora/settings/${tab}.js must not require zora.settings`);
		const badSiblings = reqs.filter((r) => r.startsWith('zora.settings.') && r !== 'zora.settings.shared');
		assert.deepEqual(badSiblings, [], `zora/settings/${tab}.js must not require sibling tab(s): ${badSiblings.join(', ')}`);
	}

	const overviewMods = ['bento', 'time_slice', 'trend_drawer', 'icon_picker', 'inspector_apps', 'inspector_endpoints', 'inspector_flows_history', 'inspector'];
	for (const mod of overviewMods) {
		const reqs = extractRequires(`zora/overview/${mod}.js`);
		assert.ok(!reqs.includes('view.zora.overview'), `zora/overview/${mod}.js must not require view.zora.overview`);
		const badSiblings = reqs.filter((r) => r.startsWith('zora.overview.') && r !== 'zora.overview.format');
		assert.deepEqual(badSiblings, [], `zora/overview/${mod}.js must not require sibling module(s): ${badSiblings.join(', ')}`);
	}

	// Global DFS cycle check across all JS modules under resources/
	const graph = new Map();
	for (const file of walkJsFiles(RESOURCES_DIR)) {
		const rel = path.relative(RESOURCES_DIR, file).replace(/\\/g, '/');
		const modName = rel.replace(/\.js$/, '').replace(/\//g, '.');
		graph.set(modName, extractRequires(rel));
	}
	const state = new Map(); // 0=unvisited, 1=visiting, 2=done
	function dfs(node, trail) {
		state.set(node, 1);
		for (const dep of graph.get(node) || []) {
			if (!graph.has(dep)) continue;
			const st = state.get(dep) || 0;
			assert.notEqual(st, 1, `Circular require detected: ${trail.concat(dep).join(' -> ')}`);
			if (st === 0) dfs(dep, trail.concat(dep));
		}
		state.set(node, 2);
	}
	for (const node of graph.keys()) {
		if (!state.get(node)) dfs(node, [node]);
	}

	// 2) Prototype-chain mixin compatibility under both Object.create(spec) and LuCI Class.extend
	const expectedSettingsMethods = [
		'create', 'mount', 'buildShell', 'switchSection', 'renderSection', 'destroy',
		'renderAppearance', 'syncAppearanceSegments', 'formatWallpaperMeta',
		'renderGuard', 'paintGuard', 'bindGuardEvents',
		'renderFeeds', 'paintFeeds', 'buildGeoipCardInner', 'startGeoipPoll',
		'renderModules', 'paintModules', 'bindModulesEvents', '_openAutoDirectConfig', '_openApConfig',
		'renderQos', 'paintQos',
		'renderWg', 'paintWg', 'showWgModal',
		'renderNotify', 'paintNotify', 'bindNotifyEvents',
		'renderSystem', 'paintSystem', 'refreshStorageCard', 'buildDoctorParts', 'buildStorageParts',
		'renderLogs', 'switchLogsSubtab', 'stopLogsPoll', 'syncLogsPollTimer', 'loadLogs', 'loadDnsLog', 'loadFlowLog'
	];
	const expectedOverviewMethods = [
		'load', 'render', 'switchSurface', 'updateAllWidgets', 'updateWidget', 'bindEvents', 'destroy',
		'buildEditToolbar', 'setEditMode', 'rebuildBentoGrid', 'mountWidgetDrawer', 'openWidgetDrawer', 'closeWidgetDrawer',
		'mountTimeSliceDrawer', 'openTimeSliceDrawer', 'renderTimeSliceDrawer', 'renderTimeSliceBody', 'closeTimeSliceDrawer',
		'mountTrendDrawer', 'openTrendDrawer', 'renderTrendDrawerBody', 'closeTrendDrawer',
		'closeIconPicker', 'toggleIconPicker', 'applyDeviceIcon',
		'_ensureInspectorAppsShell', 'mountInspectorApps', 'renderInspectorApps', 'findDevAppBlockRule',
		'renderAppInspector', 'renderDevAppInspector', 'renderEndpointsSection',
		'mountDeviceInspectorFlows', 'mountInspectorHistory', 'renderInspectorHistory',
		'mountDeviceDrawer', 'openInspector', 'openAppInspector', 'pushInspector', 'popInspector', 'closeInspector'
	];
	const forbiddenCopiedInternals = [
		'__init__', '__name__', '__base__', '__id__', 'super', 'extend', 'varargs', 'call', 'apply', 'bind', 'instantiate', 'singleton', 'isSubclass', 'constructor'
	];

	for (const mode of ['object_create', 'luci_class']) {
		const sb = createLuciSandbox({ protoExtend: mode });
		const settingsMod = sb.load('zora.settings', ['settingsProto']);
		const settingsExports = settingsMod.exports;
		const settingsProto = settingsMod.locals.settingsProto;
		for (const fnName of expectedSettingsMethods) {
			assert.equal(typeof settingsExports[fnName], 'function', `[${mode}] zora.settings missing method ${fnName}`);
			assert.equal(typeof settingsProto[fnName], 'function', `[${mode}] settingsProto missing method ${fnName}`);
		}
		const ctrl = settingsExports.create({ section: 'appearance' });
		for (const fnName of ['renderAppearance', 'renderGuard', 'renderFeeds', 'renderModules', 'renderQos', 'renderWg', 'renderNotify', 'renderSystem', 'renderLogs']) {
			assert.equal(typeof ctrl[fnName], 'function', `[${mode}] settings controller instance missing ${fnName}`);
		}
		for (const k of forbiddenCopiedInternals) {
			assert.equal(Object.prototype.hasOwnProperty.call(settingsProto, k), false, `[${mode}] settingsProto must not copy LuCI internal key ${k}`);
		}

		const overviewMod = sb.load('view.zora.overview', ['viewSpec']);
		const overviewExports = overviewMod.exports;
		const viewSpec = overviewMod.locals.viewSpec;
		for (const fnName of expectedOverviewMethods) {
			assert.equal(typeof overviewExports[fnName], 'function', `[${mode}] view.zora.overview missing method ${fnName}`);
			assert.equal(typeof viewSpec[fnName], 'function', `[${mode}] viewSpec missing method ${fnName}`);
		}
		for (const k of forbiddenCopiedInternals) {
			assert.equal(Object.prototype.hasOwnProperty.call(viewSpec, k), false, `[${mode}] viewSpec must not copy LuCI internal key ${k}`);
		}
	}
});


// ============================================================================
// Suite 6.36: Real WS telemetry stream & lazy settings tabs
// ============================================================================

function makeWsSandbox(locationPatch, opts = {}) {
	const sb = createLuciSandbox(opts);
	const timers = createFakeTimers();
	sb.ctx.setTimeout = timers.setTimeout;
	sb.ctx.clearTimeout = timers.clearTimeout;
	const bus = installTestEventBus(sb.ctx);
	sb.ctx.location = Object.assign({
		protocol: 'http:',
		host: 'router.lan',
		hostname: 'router.lan',
		port: '',
		pathname: '/cgi-bin/luci/admin/zora',
		search: '',
		hash: ''
	}, locationPatch || {});
	return { sb, timers, bus };
}

function makeRecordingWebSocket() {
	const instances = [];
	class RecordingWebSocket {
		constructor(url) {
			this.url = url;
			this.readyState = 0;
			this.closed = false;
			this.sent = [];
			instances.push(this);
		}
		close() {
			this.closed = true;
			this.readyState = 3;
		}
		send(data) {
			this.sent.push(data);
		}
	}
	return { instances, WebSocketImpl: RecordingWebSocket };
}

check('P6.36e getBudgetCaps executes with storage_tier tiny gating has1s', () => {
	const systemSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings/system.js'), 'utf8');
	const startSig = '\t\t\tvar getBudgetCaps = function() {';
	const endSig = '\t\t\t// Empirically calibrated';
	const start = systemSrc.indexOf(startSig);
	const end = systemSrc.indexOf(endSig, start);
	assert.ok(start > 0 && end > start, 'getBudgetCaps must be extractable from system.js');
	const fnSrc = systemSrc.slice(start, end);
	const mockZrpc = {
		supports1sSampling: () => true,
		supportsLive1s: () => true
	};
	const makeGetBudgetCaps = new Function('self', 'zrpc', `${fnSrc}\nreturn getBudgetCaps;`);
	function makeSelf(caps, storage) {
		return { getCaps: () => caps, sysData: { storage }, storageData: null };
	}
	function runBudgetCaps(caps, storage) {
		const fn = makeGetBudgetCaps(makeSelf(caps, storage), mockZrpc);
		return fn();
	}
	const tinyCaps = { storage_tier: 'tiny', supports_1s_sampling: true, sqlite_only: true, history_mode: 'sqlite' };
	const tinyStorage = { storage_tier: 'tiny', sqlite_only: true, history_mode: 'sqlite', items: [{ id: 'history_db', sqlite_only: true }] };
	let r = runBudgetCaps(tinyCaps, tinyStorage);
	assert.equal(r.isTiny, true, 'tiny caps/storage must derive isTiny');
	assert.equal(r.storageTier, 'tiny', 'tiny caps/storage must report storageTier=tiny');
	assert.equal(r.has1s, false, 'tiny tier must gate has1s off even when supports_1s_sampling is true');
	assert.equal(r.hasSqlite, true);
	assert.equal(r.sqliteOnly, true);

	r = runBudgetCaps({ supports_1s_sampling: true }, { storage_tier: 'tiny', items: [{ id: 'history_db' }] });
	assert.equal(r.isTiny, true, 'storage_tier tiny alone must derive isTiny');
	assert.equal(r.storageTier, 'tiny', 'storage_tier tiny alone must report storageTier=tiny');
	assert.equal(r.has1s, false, 'storage_tier tiny alone must gate has1s off');

	const balancedCaps = { storage_tier: 'balanced', supports_1s_sampling: true, sqlite_only: true, history_mode: 'sqlite' };
	const balancedStorage = { storage_tier: 'balanced', sqlite_only: true, history_mode: 'sqlite', items: [{ id: 'history_db', sqlite_only: true }] };
	r = runBudgetCaps(balancedCaps, balancedStorage);
	assert.equal(r.isTiny, false);
	assert.equal(r.storageTier, 'balanced');
	assert.equal(r.has1s, true, 'balanced tier with 1s support allows has1s');

	const archiveCaps = { storage_tier: 'archive', supports_1s_sampling: true, sqlite_only: true, history_mode: 'sqlite' };
	const archiveStorage = { storage_tier: 'archive', sqlite_only: true, history_mode: 'sqlite', items: [{ id: 'history_db', sqlite_only: true }] };
	r = runBudgetCaps(archiveCaps, archiveStorage);
	assert.equal(r.isTiny, false);
	assert.equal(r.storageTier, 'archive');
	assert.equal(r.has1s, true, 'archive tier with 1s support allows has1s');

	// Legacy/no-capability fallback remains honest (unknown non-tiny -> balanced & has1s when sqlite available).
	r = runBudgetCaps({}, null);
	assert.equal(r.isTiny, false);
	assert.equal(r.storageTier, 'balanced');
	assert.equal(r.hasSqlite, true);
	assert.equal(r.has1s, true);
});

await checkAsync('P6.36a no implicit /zora-ws probe; explicit HTTPS ws:// refused; standalone token/ticket uses real /api/v1/ws', async () => {
	// Stock LuCI page without explicit opt-in: zero WebSocket attempts.
	const luci = makeWsSandbox({ protocol: 'http:', host: 'router.lan', pathname: '/cgi-bin/luci/admin/zora' });
	const wsL = makeRecordingWebSocket();
	luci.sb.ctx.WebSocket = wsL.WebSocketImpl;
	const zrpcL = luci.sb.load('zora.rpc');
	assert.equal(wsL.instances.length, 0, 'stock LuCI page must never probe /zora-ws or any implicit WS endpoint');
	assert.equal(zrpcL.getTransportStatus(), 'ubus');
	assert.equal(zrpcL.transportStatus, 'ubus');

	// HTTPS page + explicit mixed-content ws:// URL must never construct a socket.
	const mixed = makeWsSandbox({ protocol: 'https:', host: 'router.lan', pathname: '/cgi-bin/luci/admin/zora' });
	const wsM = makeRecordingWebSocket();
	mixed.sb.ctx.WebSocket = wsM.WebSocketImpl;
	mixed.sb.ctx.__ZORA_WS_URL = 'ws://router.lan/api/v1/ws';
	mixed.sb.ctx.__ZORA_WS_TOKEN = 'zora_tok_mixed';
	const zrpcM = mixed.sb.load('zora.rpc');
	assert.equal(wsM.instances.length, 0, 'HTTPS mixed-content ws:// must be refused before construction');
	assert.equal(zrpcM.getTransportStatus(), 'ubus');

	// HTTPS page with explicit same-origin wss:// uses first-frame auth and waits for auth_ok.
	const sec = makeWsSandbox({ protocol: 'https:', host: 'router.lan', pathname: '/cgi-bin/luci/admin/zora' });
	const wsS = makeRecordingWebSocket();
	sec.sb.ctx.WebSocket = wsS.WebSocketImpl;
	sec.sb.ctx.__ZORA_WS_URL = 'wss://router.lan/api/v1/ws';
	sec.sb.ctx.__ZORA_WS_TOKEN = 'zora_tok_secure';
	const zrpcS = sec.sb.load('zora.rpc');
	assert.equal(wsS.instances.length, 1);
	assert.equal(wsS.instances[0].url, 'wss://router.lan/api/v1/ws');
	assert.equal(zrpcS.getTransportStatus(), 'ubus', 'status must stay ubus until auth_ok');
	wsS.instances[0].onopen();
	assert.deepEqual(JSON.parse(wsS.instances[0].sent[0]), { type: 'auth', token: 'zora_tok_secure' });
	assert.equal(zrpcS.getTransportStatus(), 'ubus', 'onopen alone must never flip status to ws');
	wsS.instances[0].onmessage({ data: JSON.stringify({ type: 'auth_ok', scope: 'readonly' }) });
	assert.equal(zrpcS.getTransportStatus(), 'ws');
	assert.equal(zrpcS.transportStatus, 'ws', 'post-extend transportStatus getter must stay live');

	// Standalone page + __ZORA_WS_TOKEN derives /api/v1/ws (no token in query).
	const standalone = makeWsSandbox({ protocol: 'http:', host: 'router.lan', pathname: '/panel' });
	const wsT = makeRecordingWebSocket();
	standalone.sb.ctx.WebSocket = wsT.WebSocketImpl;
	standalone.sb.ctx.__ZORA_WS_TOKEN = 'zora_tok_standalone';
	const zrpcT = standalone.sb.load('zora.rpc');
	assert.equal(wsT.instances.length, 1);
	assert.equal(wsT.instances[0].url, 'ws://router.lan/api/v1/ws');
	assert.ok(!wsT.instances[0].url.includes('zora_tok_standalone'), 'permanent token must never be in query string');
	wsT.instances[0].onopen();
	assert.deepEqual(JSON.parse(wsT.instances[0].sent[0]), { type: 'auth', token: 'zora_tok_standalone' });
	assert.equal(zrpcT.getTransportStatus(), 'ubus');
	wsT.instances[0].onmessage({ data: JSON.stringify({ type: 'auth_ok', scope: 'admin' }) });
	assert.equal(zrpcT.getTransportStatus(), 'ws');

	// Standalone ticket endpoint opt-in fetches /api/v1/ws-ticket and connects with ?ticket=.
	const ticketEnv = makeWsSandbox({ protocol: 'http:', host: 'router.lan', pathname: '/panel' });
	const wsK = makeRecordingWebSocket();
	ticketEnv.sb.ctx.WebSocket = wsK.WebSocketImpl;
	ticketEnv.sb.ctx.__ZORA_WS_TOKEN = 'zora_tok_ticket';
	ticketEnv.sb.ctx.__ZORA_WS_USE_TICKET = true;
	const fetchCalls = [];
	ticketEnv.sb.ctx.fetch = (url, init) => {
		fetchCalls.push({ url, init });
		return Promise.resolve({
			ok: true,
			json: () => Promise.resolve({ ticket: 'tkt+123', expires_in: 30 })
		});
	};
	const zrpcK = ticketEnv.sb.load('zora.rpc');
	await flushMicrotasks();
	assert.equal(fetchCalls.length, 1);
	assert.equal(fetchCalls[0].url, 'http://router.lan/api/v1/ws-ticket');
	assert.equal(fetchCalls[0].init.method, 'POST');
	assert.equal(fetchCalls[0].init.headers.Authorization, 'Bearer zora_tok_ticket');
	assert.equal(wsK.instances.length, 1);
	assert.equal(wsK.instances[0].url, 'ws://router.lan/api/v1/ws?ticket=tkt%2B123');
	wsK.instances[0].onopen();
	assert.equal(wsK.instances[0].sent.length, 0, 'ticket-auth connection must not send first-frame auth');
	assert.equal(zrpcK.getTransportStatus(), 'ubus');
	wsK.instances[0].onmessage({ data: JSON.stringify({ type: 'auth_ok', scope: 'readonly' }) });
	assert.equal(zrpcK.getTransportStatus(), 'ws');
});

await checkAsync('P6.36g demo/luci-shim Object.assign class extend preserves live transportStatus getter', async () => {
	const sb = createLuciSandbox({ protoExtend: 'demo_constructor' });
	const timers = createFakeTimers();
	sb.ctx.setTimeout = timers.setTimeout;
	sb.ctx.clearTimeout = timers.clearTimeout;
	installTestEventBus(sb.ctx);
	sb.ctx.location = { protocol: 'http:', host: 'router.lan', hostname: 'router.lan', port: '', pathname: '/panel' };
	const ws = makeRecordingWebSocket();
	sb.ctx.WebSocket = ws.WebSocketImpl;
	sb.ctx.__ZORA_WS_TOKEN = 'zora_tok_demo_shim';
	const RpcClass = sb.load('zora.rpc');
	assert.equal(typeof RpcClass, 'function', 'baseclass.extend returns a constructor under demo shim semantics');
	const zrpcDemo = new RpcClass();
	assert.equal(zrpcDemo.getTransportStatus(), 'ubus');
	assert.equal(zrpcDemo.transportStatus, 'ubus', 'post-extend prototype getter must survive demo Object.assign');
	ws.instances[0].onopen();
	ws.instances[0].onmessage({ data: JSON.stringify({ type: 'auth_ok', scope: 'readonly' }) });
	assert.equal(zrpcDemo.getTransportStatus(), 'ws');
	assert.equal(zrpcDemo.transportStatus, 'ws', 'demo shim getter must remain live after auth_ok');
});

await checkAsync('P6.36b 1.5s auth timeout and 4001 latch permanent /ubus fallback without reconnect loop', async () => {
	const unhandled = [];
	const onUnhandled = (err) => unhandled.push(err);
	process.on('unhandledRejection', onUnhandled);
	try {
		const t = makeWsSandbox({ protocol: 'http:', host: 'router.lan', pathname: '/panel' }, {
			rpcHandlers: { selfcheck: () => ({ success: true, transport: 'ubus' }) }
		});
		const ws = makeRecordingWebSocket();
		t.sb.ctx.WebSocket = ws.WebSocketImpl;
		t.sb.ctx.__ZORA_WS_TOKEN = 'zora_tok_timeout';
		const zrpcWs = t.sb.load('zora.rpc');
		assert.equal(ws.instances.length, 1);
		ws.instances[0].onopen();
		// Pre-auth telemetry must not flip status or populate snapshot.
		ws.instances[0].onmessage({ data: JSON.stringify({ type: 'telemetry', mode: 'full', seq: 1, data: { secret: 1 } }) });
		assert.equal(zrpcWs.getTransportStatus(), 'ubus');
		assert.equal(zrpcWs.getTelemetrySnapshot(), null);
		t.timers.advance(1499);
		assert.equal(ws.instances[0].closed, false, 'must wait full 1.5s for auth_ok');
		t.timers.advance(1);
		assert.equal(ws.instances[0].closed, true);
		assert.equal(ws.instances[0].onopen, null, 'onopen cleaned up on close');
		assert.equal(ws.instances[0].onmessage, null, 'onmessage cleaned up on close');
		assert.equal(ws.instances[0].onerror, null, 'onerror cleaned up on close');
		assert.equal(ws.instances[0].onclose, null, 'onclose cleaned up on close');
		assert.equal(zrpcWs.getTransportStatus(), 'ubus');
		assert.equal(t.timers.pendingCount(), 0, 'auth timeout must latch permanent fallback, no reconnect timer');
		t.timers.advance(60000);
		assert.equal(ws.instances.length, 1, 'no reconnect loop after auth timeout');
		const res = await zrpcWs.callSelfCheck();
		assert.equal(res.transport, 'ubus');
		await flushMicrotasks();
		assert.equal(unhandled.length, 0, `auth timeout caused unhandled rejection: ${unhandled.map(String).join('; ')}`);

		// Close code 4001 immediately latches permanent fallback (no 1s reconnect DoS).
		const t2 = makeWsSandbox({ protocol: 'http:', host: 'router.lan', pathname: '/panel' });
		const ws2 = makeRecordingWebSocket();
		t2.sb.ctx.WebSocket = ws2.WebSocketImpl;
		t2.sb.ctx.__ZORA_WS_TOKEN = 'zora_tok_bad';
		const zrpcB = t2.sb.load('zora.rpc');
		ws2.instances[0].onopen();
		ws2.instances[0].onclose({ code: 4001, reason: 'unauthorized' });
		assert.equal(ws2.instances[0].onclose, null);
		assert.equal(zrpcB.getTransportStatus(), 'ubus');
		assert.equal(t2.timers.pendingCount(), 0, '4001 must clear timers and latch permanent fallback');
		t2.timers.advance(60000);
		assert.equal(ws2.instances.length, 1, '4001 must never reconnect');
	} finally {
		process.off('unhandledRejection', onUnhandled);
	}
});

await checkAsync('P6.36c real auth_ok telemetry full/delta/resync/subscribe while all RPCs stay permanently on /ubus', async () => {
	const ubusCalls = { selfcheck: 0, ipadd: 0 };
	const t = makeWsSandbox({ protocol: 'http:', host: 'router.lan', pathname: '/panel' }, {
		rpcHandlers: {
			selfcheck: () => { ubusCalls.selfcheck += 1; return { success: true, via: 'ubus' }; },
			ipadd: () => { ubusCalls.ipadd += 1; return { success: true }; }
		}
	});
	const ws = makeRecordingWebSocket();
	t.sb.ctx.WebSocket = ws.WebSocketImpl;
	t.sb.ctx.__ZORA_WS_TOKEN = 'zora_tok_real';
	const zrpcWs = t.sb.load('zora.rpc');
	const sock = ws.instances[0];
	assert.equal(sock.url, 'ws://router.lan/api/v1/ws');
	sock.onopen();
	assert.deepEqual(JSON.parse(sock.sent[0]), { type: 'auth', token: 'zora_tok_real' });
	sock.onmessage({ data: JSON.stringify({ type: 'auth_ok', scope: 'readonly' }) });
	assert.equal(zrpcWs.getTransportStatus(), 'ws');

	// Full telemetry frame populates the snapshot.
	const full1 = { type: 'telemetry', ts: 1, status: { ok: true }, trafficlive: { rx: 10, tx: 2 }, ebpf: { active: false }, obsolete: { drop: true } };
	sock.onmessage({ data: JSON.stringify({ type: 'telemetry', mode: 'full', seq: 1, data: full1 }) });
	assert.equal(JSON.stringify(zrpcWs.getTelemetrySnapshot()), JSON.stringify(full1));

	// Delta frame applies RFC 7396 merge patch.
	sock.onmessage({
		data: JSON.stringify({
			type: 'telemetry',
			mode: 'delta',
			seq: 2,
			base_seq: 1,
			patch: { trafficlive: { rx: 25, tx: 5 }, extra: { a: 1 }, obsolete: null }
		})
	});
	const snap2 = zrpcWs.getTelemetrySnapshot();
	assert.equal(snap2.trafficlive.rx, 25);
	assert.equal(snap2.trafficlive.tx, 5);
	assert.equal(snap2.status.ok, true);
	assert.equal(snap2.extra.a, 1);
	assert.equal(Object.prototype.hasOwnProperty.call(snap2, 'obsolete'), false, 'null merge-patch key must be deleted');

	// Gap delta requests resync and clears stale snapshot until full frame arrives.
	sock.onmessage({
		data: JSON.stringify({
			type: 'telemetry',
			mode: 'delta',
			seq: 5,
			base_seq: 4,
			patch: { trafficlive: { rx: 99 } }
		})
	});
	assert.equal(zrpcWs.getTelemetrySnapshot(), null, 'gap delta must not fabricate state');
	assert.deepEqual(JSON.parse(sock.sent[sock.sent.length - 1]), { type: 'resync' });
	assert.equal(zrpcWs.wsSubscribe({ delta: false, want_1s: true }), true);
	assert.deepEqual(JSON.parse(sock.sent[sock.sent.length - 1]), { type: 'subscribe', delta: false, want_1s: true });
	assert.equal(zrpcWs.wsResync(), true);
	assert.deepEqual(JSON.parse(sock.sent[sock.sent.length - 1]), { type: 'resync' });

	// ALL RPCs stay permanently on LuCI /ubus, including reads, and writes execute once.
	const readRes = await zrpcWs.callSelfCheck();
	assert.equal(readRes.via, 'ubus');
	assert.equal(ubusCalls.selfcheck, 1);
	const writeRes = await zrpcWs.callIpAdd('1.2.3.4', 'note', '', '', '', '');
	assert.equal(writeRes.success, true);
	assert.equal(ubusCalls.ipadd, 1, 'write RPC must execute exactly once on ubus');
	const sentFrames = sock.sent.map((x) => {
		try { return JSON.parse(x); } catch (_) { return {}; }
	});
	assert.ok(!sentFrames.some((f) => f.type === 'rpc'), 'zero invented WS RPC frames');
	assert.ok(!sentFrames.some((f) => f.method === 'selfcheck' || f.method === 'ipadd'), 'no RPC method over WS');
	assert.equal(ubusCalls.ipadd, 1, 'no WS write retry/double execution');
});

await checkAsync('P6.36d working WS drop reconnects with capped exponential backoff; 4001/pagehide stop cleanly', async () => {
	const t = makeWsSandbox({ protocol: 'http:', host: 'router.lan', pathname: '/panel' });
	const ws = makeRecordingWebSocket();
	t.sb.ctx.WebSocket = ws.WebSocketImpl;
	t.sb.ctx.__ZORA_WS_TOKEN = 'zora_tok_reconnect';
	const zrpcWs = t.sb.load('zora.rpc');
	const first = ws.instances[0];
	first.onopen();
	first.onmessage({ data: JSON.stringify({ type: 'auth_ok', scope: 'readonly' }) });
	assert.equal(zrpcWs.getTransportStatus(), 'ws');

	// Authenticated socket drops -> ubus immediately + handlers cleaned + 1s backoff.
	first.onclose({ code: 1006 });
	assert.equal(zrpcWs.getTransportStatus(), 'ubus');
	assert.equal(first.onopen, null);
	assert.equal(first.onmessage, null);
	assert.equal(first.onerror, null);
	assert.equal(first.onclose, null);
	assert.equal(t.timers.pendingCount(), 1);
	// Reconnect network failures follow 1s,2s,4s,8s,16s,30s,30s cap.
	const expectedDelays = [1000, 2000, 4000, 8000, 16000, 30000, 30000];
	for (const delay of expectedDelays) {
		const before = ws.instances.length;
		t.timers.advance(delay - 1);
		assert.equal(ws.instances.length, before, `reconnect too early before ${delay}ms`);
		t.timers.advance(1);
		assert.equal(ws.instances.length, before + 1, `missing reconnect after ${delay}ms`);
		const attempt = ws.instances[ws.instances.length - 1];
		attempt.onclose({ code: 1006 });
	}
	// Next reconnect after the 30s cap authenticates successfully.
	const afterCap = ws.instances.length;
	t.timers.advance(30000);
	assert.equal(ws.instances.length, afterCap + 1, 'reconnect after capped 30s backoff');
	const last = ws.instances[ws.instances.length - 1];
	last.onopen();
	last.onmessage({ data: JSON.stringify({ type: 'auth_ok', scope: 'readonly' }) });
	assert.equal(zrpcWs.getTransportStatus(), 'ws');
	// auth_ok resets backoff back to 1s.
	last.onclose({ code: 1006 });
	const beforeReset = ws.instances.length;
	t.timers.advance(999);
	assert.equal(ws.instances.length, beforeReset);
	t.timers.advance(1);
	assert.equal(ws.instances.length, beforeReset + 1, 'auth_ok must reset reconnect backoff to 1s');
	// Reconnect auth timeout latches permanent fallback (no ongoing 429 DoS).
	const authAttempt = ws.instances[ws.instances.length - 1];
	authAttempt.onopen();
	t.timers.advance(1500);
	assert.equal(zrpcWs.getTransportStatus(), 'ubus');
	assert.equal(t.timers.pendingCount(), 0, 'reconnect auth failure must not reschedule');
	const countAfterLatch = ws.instances.length;
	t.timers.advance(60000);
	assert.equal(ws.instances.length, countAfterLatch);

	// 4001 after a working stream also latches permanent fallback.
	const t2 = makeWsSandbox({ protocol: 'http:', host: 'router.lan', pathname: '/panel' });
	const ws2 = makeRecordingWebSocket();
	t2.sb.ctx.WebSocket = ws2.WebSocketImpl;
	t2.sb.ctx.__ZORA_WS_TOKEN = 'zora_tok_4001';
	const zrpc2 = t2.sb.load('zora.rpc');
	ws2.instances[0].onopen();
	ws2.instances[0].onmessage({ data: JSON.stringify({ type: 'auth_ok', scope: 'readonly' }) });
	assert.equal(zrpc2.getTransportStatus(), 'ws');
	ws2.instances[0].onclose({ code: 4001 });
	assert.equal(zrpc2.getTransportStatus(), 'ubus');
	assert.equal(t2.timers.pendingCount(), 0);
	t2.timers.advance(60000);
	assert.equal(ws2.instances.length, 1, '4001 after drop must not reconnect');
	assert.equal(ws2.instances[0].onclose, null);

	// Static single-use ?ticket= connects once and latches on drop (burned ticket must not reconnect).
	const staticTicket = makeWsSandbox({ protocol: 'http:', host: 'router.lan', pathname: '/panel' });
	const wsST = makeRecordingWebSocket();
	staticTicket.sb.ctx.WebSocket = wsST.WebSocketImpl;
	staticTicket.sb.ctx.__ZORA_WS_TICKET = 'single-use-ticket';
	const zrpcST = staticTicket.sb.load('zora.rpc');
	assert.equal(wsST.instances.length, 1);
	assert.equal(wsST.instances[0].url, 'ws://router.lan/api/v1/ws?ticket=single-use-ticket');
	wsST.instances[0].onopen();
	wsST.instances[0].onmessage({ data: JSON.stringify({ type: 'auth_ok', scope: 'readonly' }) });
	assert.equal(zrpcST.getTransportStatus(), 'ws');
	wsST.instances[0].onclose({ code: 1006 });
	assert.equal(zrpcST.getTransportStatus(), 'ubus');
	assert.equal(staticTicket.timers.pendingCount(), 0, 'static single-use ticket must latch with zero reconnect timer');
	staticTicket.timers.advance(120000);
	assert.equal(wsST.instances.length, 1, 'burned static ticket must never reconnect');
	// Explicit URL with existing ?ticket= plus __ZORA_WS_TICKET must not duplicate ticket=.
	const noDup = makeWsSandbox({ protocol: 'http:', host: 'router.lan', pathname: '/cgi-bin/luci/admin/zora' });
	const wsND = makeRecordingWebSocket();
	noDup.sb.ctx.WebSocket = wsND.WebSocketImpl;
	noDup.sb.ctx.__ZORA_WS_URL = 'ws://router.lan/api/v1/ws?ticket=already';
	noDup.sb.ctx.__ZORA_WS_TICKET = 'ignored-dup';
	noDup.sb.load('zora.rpc');
	assert.equal(wsND.instances.length, 1);
	assert.equal(wsND.instances[0].url, 'ws://router.lan/api/v1/ws?ticket=already', 'must not append duplicate ticket=');

	// pagehide clears pending reconnect timers and closes the socket.
	const t3 = makeWsSandbox({ protocol: 'http:', host: 'router.lan', pathname: '/panel' });
	const ws3 = makeRecordingWebSocket();
	t3.sb.ctx.WebSocket = ws3.WebSocketImpl;
	t3.sb.ctx.__ZORA_WS_TOKEN = 'zora_tok_pagehide';
	const zrpc3 = t3.sb.load('zora.rpc');
	ws3.instances[0].onopen();
	ws3.instances[0].onmessage({ data: JSON.stringify({ type: 'auth_ok', scope: 'readonly' }) });
	ws3.instances[0].onclose({ code: 1006 });
	assert.equal(t3.timers.pendingCount(), 1);
	t3.bus.fire('pagehide');
	assert.equal(t3.timers.pendingCount(), 0, 'pagehide must clear reconnect timer');
	assert.equal(zrpc3.getTransportStatus(), 'ubus');
	const countBeforeAdvance = ws3.instances.length;
	t3.timers.advance(120000);
	assert.equal(ws3.instances.length, countBeforeAdvance, 'pagehide must prevent future reconnects');
});

await checkAsync('P6.36f settings lazy tabs avoid double/async A->B->A renders, poll-changed never loads logs, and revert/destroy are safe', async () => {
	const settingsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings.js'), 'utf8');
	assert.ok(settingsSrc.includes('return this.renderSection(this.section, true);'), 'revertDirtyChanges must route through renderSection');

	// 1) Double-click while the same tab is loading -> one render only.
	const required1 = [];
	const appDef = deferred();
	const sb1 = createLuciSandbox({
		requireHandler: (modName) => {
			required1.push(modName);
			if (modName === 'zora.settings.appearance') return appDef.promise;
			return Promise.resolve({});
		}
	});
	const mod1 = sb1.load('zora.settings', ['settingsProto']);
	const ctrl1 = mod1.exports.create({ section: 'appearance' });
	ctrl1.hostEl = makeFakeElement('div');
	ctrl1.bodyEl = makeFakeElement('div');
	ctrl1.hostEl.querySelector = () => null;
	ctrl1.bodyEl.querySelector = () => null;
	const p1 = ctrl1.switchSection('appearance', true);
	const p2 = ctrl1.switchSection('appearance', true);
	await flushMicrotasks(3);
	assert.deepEqual(required1, ['zora.settings.appearance'], 'concurrent opens share one lazy require');
	appDef.resolve({ renderAppearance: function() { this._appRenders = (this._appRenders || 0) + 1; return 'app'; } });
	await Promise.all([p1, p2]);
	assert.equal(ctrl1._appRenders, 1, 'double-click must not render twice');

	// 2) A -> B -> A mid-load: only the final A request renders; stale B/A resolutions ignored.
	const required2 = [];
	const appDef2 = deferred();
	const guardDef2 = deferred();
	const sb2 = createLuciSandbox({
		requireHandler: (modName) => {
			required2.push(modName);
			if (modName === 'zora.settings.appearance') return appDef2.promise;
			if (modName === 'zora.settings.guard') return guardDef2.promise;
			return Promise.resolve({});
		}
	});
	const mod2 = sb2.load('zora.settings', ['settingsProto']);
	const ctrl2 = mod2.exports.create({ section: 'appearance' });
	ctrl2.hostEl = makeFakeElement('div');
	ctrl2.bodyEl = makeFakeElement('div');
	ctrl2.hostEl.querySelector = () => null;
	ctrl2.bodyEl.querySelector = () => null;
	const pa = ctrl2.switchSection('appearance', true);
	const pb = ctrl2.switchSection('guard', true);
	const pa2 = ctrl2.switchSection('appearance', true);
	await flushMicrotasks(3);
	assert.deepEqual(required2, ['zora.settings.appearance', 'zora.settings.guard']);
	guardDef2.resolve({ renderGuard: function() { this._guardRenders = (this._guardRenders || 0) + 1; return 'guard'; } });
	await flushMicrotasks();
	assert.equal(ctrl2._guardRenders || 0, 0, 'stale guard load must not render after A->B->A');
	appDef2.resolve({
		renderAppearance: function() { this._appRenders = (this._appRenders || 0) + 1; return 'app'; },
		syncAppearanceSegments: function() { this._syncApp = (this._syncApp || 0) + 1; }
	});
	await Promise.all([pa, pb, pa2]);
	assert.equal(ctrl2._appRenders, 1, 'only final A render happens');
	assert.equal(ctrl2._guardRenders || 0, 0);

	// 3) zora:poll-changed must never defeat lazy loading of logs.
	const required3 = [];
	const sb3 = createLuciSandbox({
		requireHandler: (modName) => {
			required3.push(modName);
			return {
				renderAppearance: function() { this._appRenders3 = (this._appRenders3 || 0) + 1; return 'appearance'; },
				syncAppearanceSegments: function() { this._syncApp3 = (this._syncApp3 || 0) + 1; }
			};
		}
	});
	const bus3 = installTestEventBus(sb3.ctx);
	const mod3 = sb3.load('zora.settings', ['settingsProto']);
	const ctrl3 = mod3.exports.create({ section: 'appearance' });
	const host3 = makeFakeElement('div');
	host3.hidden = false;
	host3.querySelector = () => null;
	ctrl3.mount(host3, 'appearance');
	await flushMicrotasks();
	assert.deepEqual(required3, ['zora.settings.appearance']);
	bus3.fire('zora:poll-changed', { detail: { key: 'poll_sec' } });
	bus3.fire('zora:poll-changed', { detail: { key: 'evlog_poll_sec' } });
	bus3.fire('zora:theme-changed');
	await flushMicrotasks();
	assert.deepEqual(required3, ['zora.settings.appearance'], 'poll-changed/theme-changed must not load lazy logs module');
	assert.equal(ctrl3._syncApp3, 3, 'appearance sync runs when appearance already loaded');
	const rendersBeforeRevert = ctrl3._appRenders3 || 0;
	await ctrl3.revertDirtyChanges();
	assert.equal(ctrl3._appRenders3, rendersBeforeRevert + 1, 'revertDirtyChanges must re-render via renderSection');
	assert.equal(bus3.count('zora:open-settings'), 1);
	ctrl3.destroy();
	assert.equal(bus3.count('zora:open-settings'), 0, 'destroy must remove _onOpenSettings listener');
	assert.equal(bus3.count('zora:open-logs'), 0, 'destroy must remove _onOpenLogs listener');
	// destroyed controller never renders again.
	const seqBefore = ctrl3._renderSeq;
	await ctrl3.renderSection('appearance', true);
	assert.equal(ctrl3._renderSeq, seqBefore, 'destroyed controller ignores renderSection');
});

check('P6.37 Frontend v4 wiring: lazy modules broker UI, doctor/VACUUM backup hooks, device identity hooks, logs_db metadata, jq removal and i18n parity', () => {
	const settingsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings.js'), 'utf8');
	const sharedSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings/shared.js'), 'utf8');
	const modulesSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings/modules.js'), 'utf8');
	const systemSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings/system.js'), 'utf8');
	const inspectorSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/overview/inspector.js'), 'utf8');
	const rpcSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/rpc.js'), 'utf8');
	const widgetsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/widgets.js'), 'utf8');
	const i18nSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/i18n.js'), 'utf8');

	// 1) Lazy-loaded Settings -> Modules tab (never eagerly required)
	assert.ok(settingsSrc.includes("modules: 'renderModules'") && /modules:\s*\[[^\]]*renderModules/.test(settingsSrc), 'settings.js must register modules in SECTION_RENDERERS and TAB_METHODS');
	assert.ok(sharedSrc.includes("id: 'modules'") && sharedSrc.includes("'modules'"), 'settings/shared.js must expose modules section in SECTION_IDS/getSections');
	assert.ok(!/^['"]require\s+zora\.settings\.modules['"]/m.test(settingsSrc) && !/^['"]require\s+zora\.settings\.modules['"]/m.test(sharedSrc), 'settings.js/shared.js must lazy-load settings/modules.js');
	assert.ok(modulesSrc.includes("require zora.settings.shared as S"), 'settings/modules.js must reuse shared helpers');

	// 2) Two-zone module manager (Installed + manual HTTPS Catalog), fixed broker RPCs, native config panels (no Open UI iframe viewer), unsigned warning + graceful empty/unavailable states
	for (const method of ['module_list', 'module_status', 'module_read', 'module_write', 'module_manage']) {
		assert.ok(rpcSrc.includes("['" + method + "'"), `rpc.js missing fixed broker RPC ${method}`);
	}
	for (const fn of ['callModuleList', 'callModuleStatus', 'callModuleManage']) {
		assert.ok(modulesSrc.includes('zrpc.' + fn), `settings/modules.js must call zrpc.${fn}`);
	}
	assert.ok(!modulesSrc.includes('data-mod-ui') && !modulesSrc.includes('打开界面') && !modulesSrc.includes('<iframe'), 'settings/modules.js must only expose configuration panels, not an Open UI iframe viewer');
	for (const needle of ['已安装', 'Installed', '模块商店', 'Module Store', '本地', '远程', 'catalog', 'set_catalog_url', 'upgrade', 'rollback', 'uninstall', 'purge_data']) {
		assert.ok(modulesSrc.includes(needle), `settings/modules.js missing two-zone module manager hook: ${needle}`);
	}
	assert.ok(modulesSrc.includes('zora-ad-set-card') && modulesSrc.includes('zora-ext-mod-set-card') && modulesSrc.includes('BUILTIN_CONFIG_MODULES') && modulesSrc.includes('validUiModule'), 'AutoDirect builtin and dynamic ui_module loader must be wired');
	assert.ok(!modulesSrc.includes('zora.ap.ssh') && !modulesSrc.includes('ap_ssh'), 'settings/modules.js must stay 100% plugin-agnostic');
	assert.ok(!widgetsSrc.includes('SVG_REFRESH'), 'widgets.js must not reference undefined SVG_REFRESH');
	assert.ok(modulesSrc.includes('未签名') && modulesSrc.includes('Unsigned') && modulesSrc.includes('Enable Unsigned Module?') && modulesSrc.includes('zConfirm'), 'unsigned module enable must require explicit confirmation warning');
	assert.ok(modulesSrc.includes('Install Unsigned Module?') && modulesSrc.includes('allow_unsigned'), 'unsigned catalog install must require explicit confirmation warning');
	assert.ok(modulesSrc.includes('模块 broker 暂不可用') && modulesSrc.includes('尚未安装任何 L1 / L2 模块'), 'modules tab must handle broker unavailable and empty states');
	assert.ok(!modulesSrc.includes('清除已配置私钥？'), 'settings/modules.js must not carry stale AP SSH warnings');

	// 3) Doctor panel + safe SQLite VACUUM INTO backup/restore hooks
	assert.ok(rpcSrc.includes("callDoctor: ['doctor']") && systemSrc.includes('zrpc.callDoctor()'), 'system.js must call doctor RPC');
	assert.ok(systemSrc.includes('zora-doctor-card') && systemSrc.includes('quick_check') && systemSrc.includes('logs_db') && systemSrc.includes('flow_offloading') && systemSrc.includes('ctnetlink') && systemSrc.includes('ebpf') && systemSrc.includes('proxy_core') && systemSrc.includes('storage_tier'), 'doctor panel must cover WAL/quick_check, logs.db, flow offloading, ctnetlink/eBPF, proxy core and tier');
	assert.ok(systemSrc.includes('VACUUM INTO') && systemSrc.includes('zrpc.callBackupCreate') && systemSrc.includes('zrpc.callBackupRestore') && systemSrc.includes('zora-db-backup-create'), 'system.js must expose VACUUM INTO backup/restore UI hooks');
	assert.ok(systemSrc.includes('.tar.gz') && systemSrc.includes('accept=".db,.sqlite,.sqlite3,.tar.gz,application/gzip,application/octet-stream"') && systemSrc.includes('handleDbRestoreFileChange') && systemSrc.includes('self.handleDbRestoreFileChange(dbRestoreFile, dbRestoreChip)'), 'restore UI must accept .db and .tar.gz and handle missing restore RPC cleanly');
	assert.ok(!systemSrc.includes("raw copy" ) && !/cp history\.db/.test(systemSrc), 'backup UI must not suggest raw cp of WAL databases');

	// 4) logs_db storage metadata (calibrated, no internal T4B label) + no legacy !hasSqlite branch
	assert.ok(systemSrc.includes("logs_db: 'logs_db'") && systemSrc.includes("L('SQLite 日志库', 'SQLite Logs DB')") && !/T4B/.test(systemSrc) && !systemSrc.includes('pendingCalibration'), 'system.js must register logs_db without stale internal T4B calibration labels');
	const startSig = '\t\t\tvar calcPolicyBudget = function(p) {';
	const endSig = '\t\t\tvar getRouterRamMb = function() {';
	const start = systemSrc.indexOf(startSig);
	const end = systemSrc.indexOf(endSig, start);
	assert.ok(start > 0 && end > start, 'calcPolicyBudget must remain extractable');
	const fnSrc = systemSrc.slice(start, end);
	assert.ok(!/opts\.hasSqlite/.test(fnSrc) && !/if\s*\(\s*hasSqlite\s*\)/.test(fnSrc) && !/hasSqlite\s*\?/.test(fnSrc) && !/appHrV3|appFoldV3/.test(fnSrc), 'calcPolicyBudget must not contain dead !hasSqlite legacy v3 branch');
	const normBsec = (v) => { const n = (v != null && Number.isFinite(Number(v))) ? Number(v) : 60; return n <= 20 ? 10 : (n <= 45 ? 30 : 60); };
	const calcPolicyBudget = new Function('normBsec', 'getBudgetCaps', `${fnSrc}\nreturn calcPolicyBudget;`)(normBsec, () => ({ hasSqlite: false, has1s: false }));
	const budget = calcPolicyBudget({ '1m': 7, '1h': 30, '1d': 90, ld: 35, app: 7, pr: 7, dh: 30, wp: 7, kb: 256, ev: 800, dl: 2000, fl: 2000, ts2s: 5, bsec: 60, tsH: 24, tsF: 50, tsA: 0 }, { hasSqlite: false, has1s: false });
	assert.equal(budget.hasSqlite, true);
	assert.ok(budget.sqliteFlash > 0, 'SQLite budget must always be computed');

	// 5) Device identity hooks in inspector + RPC wrappers
	for (const needle of ['device_id', 'identity_mode', 'devicepinmode', 'devicemerge', 'devicemergeundo']) {
		assert.ok(inspectorSrc.includes(needle) || rpcSrc.includes(needle), `device identity hook missing: ${needle}`);
	}
	assert.ok(rpcSrc.includes("callDevicePinMode: ['devicepinmode'") && rpcSrc.includes("callDeviceMerge: ['devicemerge'") && rpcSrc.includes("callDeviceMergeUndo: ['devicemergeundo'"), 'rpc.js must declare device identity RPCs');
	assert.ok(inspectorSrc.includes('zrpc.callDevicePinMode') && inspectorSrc.includes('zrpc.callDeviceMerge') && inspectorSrc.includes('zrpc.callDeviceMergeUndo'), 'inspector.js must wire pin/merge/undo RPCs');
	assert.ok(inspectorSrc.includes('confirmIdentityAction') && inspectorSrc.includes('后端 RPC 不可用'), 'inspector identity actions must confirm and handle absent RPC errors cleanly');

	// 6) Obsolete +jq AutoDirect requirement copy removed
	assert.ok(!widgetsSrc.includes('apk add jq') && !widgetsSrc.includes('no_jq') && !widgetsSrc.includes('has_jq'), 'widgets.js must not carry obsolete AutoDirect jq requirement');
	assert.ok(!i18nSrc.includes('dep.autodirect.no_jq') && !i18nSrc.includes('+jq'), 'i18n.js must not carry obsolete AutoDirect jq requirement copy');

	// 7) zh/en key parity remains exact
	const zhKeys = Object.keys(zi18n.DICT.zh).sort();
	const enKeys = Object.keys(zi18n.DICT.en).sort();
	assert.deepEqual(zhKeys, enKeys, 'i18n zh/en keys must stay strictly paired');
	assert.ok(fs.readFileSync(path.join(RESOURCES_DIR, 'menu-zora.js'), 'utf8').includes("id: 'settings:modules'"), 'command palette must include settings:modules');
});

await checkAsync('P6.37b modules fail-closed unsigned, two-zone catalog, and safe AP SSH config panels', async () => {
	const sb = createLuciSandbox();
	const mod = sb.load('zora.settings.modules', ['moduleIsUnsigned', 'normalizeModuleList', 'buildModuleCard', 'buildCatalogCard', 'renderCatalogZoneHtml']);
	const { moduleIsUnsigned, normalizeModuleList, buildModuleCard, buildCatalogCard, renderCatalogZoneHtml } = mod.locals;

	// Fail closed: signature presence alone must NOT mark a module signed.
	assert.equal(moduleIsUnsigned({ id: 'x', signature: 'deadbeef' }), true, 'signature string presence alone must stay unsigned');
	assert.equal(moduleIsUnsigned({ id: 'x', manifest: { signature: 'deadbeef', signed: true, verified: true } }), true, 'manifest-level signed/verified/signature alone must stay unsigned');
	assert.equal(moduleIsUnsigned({ id: 'x', verified: false }), true);
	assert.equal(moduleIsUnsigned({ id: 'x', signed: false }), true);
	assert.equal(moduleIsUnsigned({ id: 'x', verified: true }), false);
	assert.equal(moduleIsUnsigned({ id: 'x', signed: true }), false);

	assert.equal(normalizeModuleList({ ok: false, status: 'broker denied' }).error, 'broker denied', 'empty error must be replaced by non-empty status error');
	assert.ok(normalizeModuleList({}).error.length > 0, 'empty module_list failure must carry a non-empty error');

	const l1CardHtml = buildModuleCard({ id: 'zora.autodirect', kind: 'l1', scope: 'local', source: 'builtin', enabled: true, verified: true }, 0, {});
	assert.ok((l1CardHtml.includes('本地') || l1CardHtml.includes('Local')) && (l1CardHtml.includes('内置') || l1CardHtml.includes('Built-in')), 'L1 builtin card must display local/builtin badges');
	assert.ok(!l1CardHtml.includes('data-mod-action="uninstall"') && !l1CardHtml.includes('data-mod-versions='), 'builtin L1 module must NOT show Uninstall or Versions buttons');

	const apCardHtml = buildModuleCard(
		{ id: 'zora.ap.ssh', kind: 'l2', scope: 'remote', source: 'installed', has_prev: true, enabled: true, verified: true, version: '0.1.2', ui_module: 'zora.modules.ap_ssh', ui_entry: 'ui/index.html', read_actions: ['ap_list'], write_actions: ['ap_upsert'] },
		0,
		{ 'zora.ap.ssh': { id: 'zora.ap.ssh', version: '0.2.0', update_available: true, arch_supported: true, compatible: true } }
	);
	assert.ok(apCardHtml.includes('data-mod-config="zora.ap.ssh"'), 'zora.ap.ssh card must expose Configure button');
	assert.ok(apCardHtml.includes('远程') || apCardHtml.includes('Remote'), 'remote module card must show remote scope badge');
	assert.ok(apCardHtml.includes('已安装') || apCardHtml.includes('Installed'), 'installed module card must show installed source badge');
	assert.ok(!apCardHtml.includes('data-mod-action="rollback"'), 'installed module card must NOT render bare Rollback button in card footer');
	assert.ok(apCardHtml.includes('data-mod-versions="zora.ap.ssh"'), 'installed L2 module card must expose Versions modal button');
	assert.ok(apCardHtml.includes('data-mod-action="uninstall"'), 'installed module card must expose Uninstall button');
	assert.ok(apCardHtml.includes('data-cat-install="upgrade"'), 'update_available catalog entry must expose Upgrade button on installed card');
	assert.ok(!apCardHtml.includes('data-mod-ui') && !apCardHtml.includes('打开界面') && !apCardHtml.includes('Open UI') && !apCardHtml.includes('<iframe'), 'module card must not expose Open UI button or iframe');

	const catInstallHtml = buildCatalogCard({ id: 'zora.new', name: 'New Mod', version: '1.0.0', scope: 'remote', size_bytes: 2048, arch_supported: true, compatible: true }, true, '');
	assert.ok(catInstallHtml.includes('data-cat-install="install"') && catInstallHtml.includes('2.0 KB'), 'catalog install card must show install button and formatted size');
	const catUpgradeHtml = buildCatalogCard({ id: 'zora.ap.ssh', name: 'AP SSH', version: '0.2.0', installed_version: '0.1.0', update_available: true, arch_supported: true, compatible: true, changelog: 'fix key' }, true, '');
	assert.ok(catUpgradeHtml.includes('data-cat-install="upgrade"') && catUpgradeHtml.includes('v0.2.0') && catUpgradeHtml.includes('fix key'), 'catalog upgrade card must show target version and changelog');
	const catLatestHtml = buildCatalogCard({ id: 'zora.ok', name: 'OK Mod', version: '1.0.0', installed_version: '1.0.0', update_available: false, arch_supported: true, compatible: true }, true, '');
	assert.ok((catLatestHtml.includes('已安装最新') || catLatestHtml.includes('Up to date')) && catLatestHtml.includes('disabled'), 'up-to-date catalog card must be disabled');
	const catIncompatHtml = buildCatalogCard({ id: 'zora.bad', name: 'Bad Mod', version: '2.0.0', min_zorad_version: '9.0.0', arch_supported: true, compatible: false }, true, '');
	assert.ok((catIncompatHtml.includes('不兼容') || catIncompatHtml.includes('Incompatible')) && catIncompatHtml.includes('disabled'), 'incompatible catalog card must be disabled');
	const idleCatHtml = renderCatalogZoneHtml({ status: 'idle', url: 'https://example.com/index.json', modules: [] });
	assert.ok(idleCatHtml.includes('data-cat-load="1"') && idleCatHtml.includes('data-cat-save-url="1"') && idleCatHtml.includes('https://example.com/index.json'), 'idle catalog zone must render manual load and save-url controls');

	const writeCalls = [], manageCalls = [];
	const sb2 = createLuciSandbox({
		rpcHandlers: {
			module_list: () => ({ success: true, modules: [{ id: 'zora.demo.ext', kind: 'l2', scope: 'remote', source: 'installed', ui_module: 'zora.modules.demo_ext', enabled: true, verified: true }] }),
			module_status: () => ({ success: true, state: 'running', enabled: true, verified: true }),
			module_manage: (...args) => { manageCalls.push(args); return { success: true, modules: [] }; }
		}
	});
	const mod2 = sb2.load('zora.settings.modules');
	const fakeExtMod = {
		openConfig: (c, card) => { card.innerHTML = '<button id="zora-ext-save">Save</button>192.0.2.1'; return Promise.resolve(); },
		closeConfig: (c, card) => { card.hidden = true; card.innerHTML = ''; }
	};
	sb2.ctx.window.L = { require: (name) => name === 'zora.modules.demo_ext' ? Promise.resolve(fakeExtMod) : Promise.reject(new Error('unexpected ' + name)) };
	const ctrl = Object.create(mod2);
	ctrl.section = 'modules';
	ctrl.bodyEl = makeFakeElement('div');
	await ctrl.renderModules(true);
	assert.equal(manageCalls.length, 0, 'renderModules must NEVER auto-fetch catalog on page load');
	const extCard = makeFakeElement('article'), adCard = makeFakeElement('article');
	const cfgDrawer = makeFakeElement('aside'), cfgBackdrop = makeFakeElement('div');
	extCard.hidden = true; adCard.hidden = true;
	const elems = { 'zora-ext-mod-set-card': extCard, 'zora-ad-set-card': adCard, 'zora-mod-cfg-drawer': cfgDrawer, 'zora-mod-cfg-backdrop': cfgBackdrop };
	sb2.ctx.document.getElementById = (id) => elems[id] || null;
	await ctrl._openApConfig('zora.demo.ext', 'zora.modules.demo_ext');
	assert.equal(extCard.hidden, false, 'opening dynamic ui_module config must unhide card');
	assert.equal(cfgDrawer.classList.contains('is-open'), true, 'opening dynamic ui_module config must open right-side drawer');
	assert.equal(cfgBackdrop.classList.contains('is-open'), true, 'opening dynamic ui_module config must open drawer backdrop');
	assert.ok(extCard.innerHTML.includes('zora-ext-save') && extCard.innerHTML.includes('192.0.2.1'), 'dynamic ui_module config card must render');
	assert.equal(ctrl._activeModuleConfig, 'zora.demo.ext');
	ctrl._closeApConfig();
	assert.equal(extCard.hidden, true);
	assert.equal(cfgDrawer.classList.contains('is-open'), false, 'closing config must close right-side drawer');
	assert.equal(cfgBackdrop.classList.contains('is-open'), false, 'closing config must close drawer backdrop');
	assert.equal(writeCalls.length, 0);
});

await checkAsync('P6.37c inspector identity badges cleared on App switch and close', async () => {
	const sb = createLuciSandbox();
	const inspector = sb.load('zora.overview.inspector');
	const identityEl = makeFakeElement('div');
	sb.ctx.document.getElementById = (id) => id === 'zora-insp-identity' ? identityEl : null;
	const ctrl = Object.create(inspector);
	ctrl.closeIconPicker = () => {};
	ctrl.syncInspectorBackBtn = () => {};
	ctrl.renderAppInspector = () => {};
	ctrl.renderDevAppInspector = () => {};
	ctrl.renderDeviceInspector = () => {};
	ctrl._currentInspEntry = () => null;
	identityEl.hidden = false;
	identityEl.innerHTML = '<span id="zora-insp-device-id">dev_abc</span>';
	ctrl.renderInspectorEntry({ kind: 'app', app: 'YouTube' });
	assert.equal(identityEl.innerHTML, '', 'App view must clear stale device identity badges');
	assert.equal(identityEl.hidden, true, 'App view must hide identity container');
	identityEl.hidden = false;
	identityEl.innerHTML = '<span>dev</span>';
	ctrl.drawerEl = makeFakeElement('aside');
	ctrl.drawerEl.classList.add('is-open');
	ctrl.closeInspector(false);
	assert.equal(identityEl.innerHTML, '', 'closing inspector must clear identity badges');
	assert.equal(identityEl.hidden, true, 'closing inspector must hide identity container');
});

await checkAsync('P6.37d doctor tab-switch guard and missing restore RPC reset without unhandled rejection', async () => {
	const sb = createLuciSandbox();
	sb.ctx.ZoraShell = { confirm: () => Promise.resolve(true), showToast: () => {} };
	const zrpc = sb.load('zora.rpc');
	zrpc.callBackupRestore = undefined;
	const systemMod = sb.load('zora.settings.system');
	const ctrl = Object.create(systemMod);
	const dbFile = makeFakeElement('input');
	dbFile.files = [{ name: 'snap.tar.gz', size: 1234 }];
	dbFile.value = 'snap.tar.gz';
	const chip = makeFakeElement('span');
	chip.textContent = 'snap.tar.gz (1.2 KB)';
	chip.classList.add('has-file');
	let unhandled = null;
	const onUnhandled = (err) => { unhandled = err; };
	process.on('unhandledRejection', onUnhandled);
	await ctrl.handleDbRestoreFileChange(dbFile, chip);
	await flushMicrotasks(5);
	process.off('unhandledRejection', onUnhandled);
	assert.equal(unhandled, null, 'missing restore RPC must not cause unhandled rejection');
	assert.equal(dbFile.value, '', 'missing restore RPC must reset file input');
	assert.equal(chip.classList.contains('has-file'), false, 'missing restore RPC must reset chip state');
	assert.notEqual(chip.textContent, 'snap.tar.gz (1.2 KB)', 'missing restore RPC must reset chip text');

	const doctorDef = deferred();
	const sbD = createLuciSandbox({ rpcHandlers: { doctor: () => doctorDef.promise } });
	const systemD = sbD.load('zora.settings.system');
	const ctrlD = Object.create(systemD);
	ctrlD.section = 'appearance';
	ctrlD._destroyed = false;
	ctrlD.sysData = { doctor: { keep: true } };
	let painted = 0, preserved = 0;
	ctrlD.paintSystem = () => { painted++; };
	ctrlD.paintPreservingScroll = (silent, fn) => { preserved++; fn(); };
	const btn = makeFakeElement('button');
	const p = ctrlD.refreshDoctorStatus(btn);
	doctorDef.resolve({ ok: true, tier: 'archive' });
	await p;
	await flushMicrotasks(3);
	assert.equal(painted, 0, 'switched-away tab must not paint doctor result');
	assert.equal(preserved, 0, 'switched-away tab must not preserve-scroll paint');
	assert.equal(ctrlD.sysData.doctor.keep, true, 'switched-away tab must not overwrite sysData.doctor');

	const sbE = createLuciSandbox();
	const zrpcE = sbE.load('zora.rpc');
	const systemE = sbE.load('zora.settings.system');
	const ctrlE = Object.create(systemE);
	ctrlE.section = 'modules';
	ctrlE._destroyed = false;
	ctrlE.sysData = { doctor: { keep: 1 } };
	let paintedE = 0, toastE = 0;
	sbE.ctx.ZoraShell = { showToast: () => { toastE++; } };
	ctrlE.paintSystem = () => { paintedE++; };
	ctrlE.paintPreservingScroll = (silent, fn) => { fn(); };
	zrpcE.callDoctor = () => Promise.reject(new Error('boom'));
	await ctrlE.refreshDoctorStatus(makeFakeElement('button'));
	await flushMicrotasks(3);
	assert.equal(paintedE, 0, 'doctor catch must not paint after tab switch');
	assert.equal(toastE, 0, 'doctor catch must not toast after tab switch');
	assert.equal(ctrlE.sysData.doctor.keep, 1, 'doctor catch must not overwrite sysData after tab switch');
	ctrlE.section = 'system';
	zrpcE.callDoctor = () => Promise.resolve({ ok: true, tier: 'archive' });
	await ctrlE.refreshDoctorStatus(makeFakeElement('button'));
	assert.equal(paintedE, 1, 'active system tab must paint doctor result');
	assert.equal(ctrlE.sysData.doctor.tier, 'archive');

	// Restore kind/uploadName inference: .tgz => all + .tar.gz; .db NEVER sends kind:'all'
	const sbR = createLuciSandbox();
	const kindSel = makeFakeElement('select');
	kindSel.value = 'all';
	sbR.ctx.document.getElementById = (id) => (id === 'zora-db-backup-kind' ? kindSel : null);
	const confirms = [];
	const toasts = [];
	sbR.ctx.ZoraShell = {
		confirm: (opts) => { confirms.push(typeof opts === 'string' ? opts : String((opts && opts.message) || '')); return Promise.resolve(true); },
		showToast: (msg, tone) => { toasts.push({ msg, tone }); }
	};
	const zrpcR = sbR.load('zora.rpc');
	const upLog = [];
	const restoreLog = [];
	zrpcR.uploadFile = (kind, name, file) => {
		upLog.push({ kind, name, fileName: file.name });
		return Promise.resolve({ ok: true, path: '/etc/zora/uploads/' + name });
	};
	zrpcR.callBackupRestore = (kind, source) => {
		restoreLog.push({ kind, source });
		return Promise.resolve({ ok: true, path: source, bytes: 4096, reconciled: { nft: true, dnsmasq: true } });
	};
	const sysR = sbR.load('zora.settings.system');
	const ctrlR = Object.create(sysR);
	ctrlR.section = 'system';
	ctrlR._destroyed = false;
	ctrlR.renderSystem = () => {};
	for (const tc of [
		{ sel: 'all', fname: 'snap-2026.tgz', expKind: 'all', expUp: 'zora-db-restore.tar.gz', expTarget: '.tar.gz' },
		{ sel: 'all', fname: 'zora-logs-20260101.db', expKind: 'logs', expUp: 'zora-logs-restore.db', expTarget: 'logs.db' },
		{ sel: 'all', fname: 'zora-history-20260101.db', expKind: 'history', expUp: 'zora-history-restore.db', expTarget: 'history.db' },
		{ sel: 'all', fname: 'custom-backup.db', expKind: 'history', expUp: 'zora-history-restore.db', expTarget: 'history.db' },
		{ sel: 'logs', fname: 'custom-backup.db', expKind: 'logs', expUp: 'zora-logs-restore.db', expTarget: 'logs.db' }
	]) {
		kindSel.value = tc.sel;
		const fIn = makeFakeElement('input');
		fIn.files = [{ name: tc.fname, size: 2048 }];
		const fChip = makeFakeElement('span');
		await ctrlR.handleDbRestoreFileChange(fIn, fChip);
		await flushMicrotasks(5);
		const lastUp = upLog[upLog.length - 1];
		const lastRes = restoreLog[restoreLog.length - 1];
		const lastConfirm = confirms[confirms.length - 1];
		assert.equal(lastUp.name, tc.expUp, `uploadName mismatch for ${tc.fname}`);
		assert.equal(lastRes.kind, tc.expKind, `restore kind mismatch for ${tc.fname} (select=${tc.sel})`);
		assert.notEqual(tc.fname.endsWith('.db') && lastRes.kind === 'all', true, '.db restore must NEVER send kind:all');
		assert.ok(lastConfirm.includes(tc.expTarget), `confirm message must name target ${tc.expTarget}`);
	}
	assert.ok(toasts.some((t) => /dnsmasq|reconciled|重同步/.test(t.msg)), 'restore toast must surface reconciled summary');
});

await checkAsync('P6.37e i18n static keys used by wired frontend exist in PAIRS', async () => {
	const files = [
		'menu-zora.js', 'zora/settings/modules.js', 'zora/settings/system.js',
		'zora/settings.js', 'zora/settings/shared.js', 'zora/overview/inspector.js',
		'zora/rpc.js', 'zora/widgets.js'
	];
	for (const rel of files) {
		const src = fs.readFileSync(path.join(RESOURCES_DIR, rel), 'utf8');
		for (const m of src.matchAll(/\b(?:T|zi18n\.t|zrpc\.t)\(\s*'([^']+)'\s*(?=[,)])/g)) {
			const key = m[1];
			assert.ok(Object.prototype.hasOwnProperty.call(zi18n.DICT.zh, key), `${rel} uses missing zh i18n key ${key}`);
			assert.ok(Object.prototype.hasOwnProperty.call(zi18n.DICT.en, key), `${rel} uses missing en i18n key ${key}`);
		}
	}
	assert.ok(Object.prototype.hasOwnProperty.call(zi18n.DICT.zh, 'settings.modules_full') && Object.prototype.hasOwnProperty.call(zi18n.DICT.en, 'settings.modules_full'), 'settings.modules_full must exist in zh/en PAIRS');
});

await checkAsync('P6.37f v4 RPC MethodSpec param alignment and ops.rs doctor checks[] mapping', async () => {
	const rpcSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/rpc.js'), 'utf8');
	for (const expected of [
		"callModuleStatus: ['module_status', 'id']",
		"callModuleRead: ['module_read', 'id,action,params']",
		"callModuleWrite: ['module_write', 'id,action,params', 1]",
		"callModuleManage: ['module_manage', 'op,id,path', 1]",
		"callDevicePinMode: ['devicepinmode', 'id,mode', 1]",
		"callDeviceMerge: ['devicemerge', 'src_id,dst_id', 1]",
		"callDeviceMergeUndo: ['devicemergeundo', 'alias_key', 1]",
		"callDoctor: ['doctor']",
		"callBackupCreate: ['backupcreate', 'kind', 1]",
		"callBackupRestore: ['backuprestore', 'kind,source', 1]"
	]) {
		assert.ok(rpcSrc.includes(expected), `rpc.js must align MethodSpec params: ${expected}`);
	}

	const sb = createLuciSandbox();
	const systemMod = sb.load('zora.settings.system');
	const ctrl = Object.create(systemMod);
	const realDoctor = {
		success: true,
		healthy: true,
		status: 'ok',
		version: '4.0.0',
		ts: 1735516800,
		checks: [
			{ name: 'history_db', ok: true, path: '/etc/zora/history.db', detail: 'quick_check ok' },
			{ name: 'logs_db', ok: true, path: '/etc/zora/logs.db', detail: 'quick_check ok' },
			{ name: 'flow_offload', ok: true, info: { software_offload: true, hardware_offload: false, offload_active: true, note: 'hw bypassed' } },
			{ name: 'telemetry_collectors', ok: true, conntrack_source: 'ctnetlink', ebpf_active: true },
			{ name: 'modules', ok: true, info: { l1_count: 1, l2_manifests: 0 } },
			{ name: 'proxy_core', ok: true, engine: 'honk' },
			{ name: 'resources', ok: true, storage_tier: 'archive', mem_total_kb: 2048000, mem_avail_kb: 1536000, state_dir: '/etc/zora', tmp_dir: '/tmp' }
		]
	};
	const parts = ctrl.buildDoctorParts(realDoctor);
	assert.equal(parts.available, true);
	assert.ok(/Healthy|全部正常/.test(parts.summary), `expected healthy summary, got: ${parts.summary}`);
	assert.ok(!/Not reported|未报告|Reported|已报告/.test(parts.listHtml), `all 7 ops.rs checks must map cleanly without fallback: ${parts.listHtml}`);
	for (const needle of ['integrity OK', '完整性正常', '/etc/zora/history.db', '/etc/zora/logs.db', 'software', 'hardware', 'ctnetlink', 'eBPF', 'honk', '1.5 GB', '2.0 GB']) {
		if (needle === 'integrity OK' || needle === '完整性正常') {
			assert.ok(parts.listHtml.includes('integrity OK') || parts.listHtml.includes('完整性正常'), `doctor HTML missing DB integrity label: ${parts.listHtml}`);
			continue;
		}
		assert.ok(parts.listHtml.includes(needle) || parts.listHtml.includes(needle === 'software' ? '软件' : needle === 'hardware' ? '硬件' : needle), `doctor HTML missing mapped detail: ${needle}`);
	}
	const flatParts = ctrl.buildDoctorParts({ ok: true, wal: 'ok', quick_check: 'ok', tier: 'balanced' });
	assert.equal(flatParts.available, true);
	assert.ok(flatParts.listHtml.includes('balanced'), 'flat backward-compatible doctor shape must still render tier');
});

await checkAsync('P6.37g 3-lane non-blocking scheduler isolates slow plugins from 1s poll and first load', async () => {
	const ovSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'view/zora/overview.js'), 'utf8');
	const wSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/widgets.js'), 'utf8');
	const slowStart = ovSrc.indexOf('fetchSlowDashboard: function(');
	const slowEnd = ovSrc.indexOf('getSlowPollSecSafe: function(');
	assert.ok(slowStart > 0 && slowEnd > slowStart, 'fetchSlowDashboard must be extractable');
	const slowBody = ovSrc.slice(slowStart, slowEnd);
	assert.ok(!slowBody.includes('callModuleRead'), 'fetchSlowDashboard must NEVER await external/L2 module_read RPCs');
	assert.ok(ovSrc.includes('scheduleModulePoll: function(') && ovSrc.includes('nextRetryAt') && ovSrc.includes('timeoutMs'), 'overview.js must isolate external plugins with single-flight, timeout, and backoff');
	assert.ok(ovSrc.includes('scheduleExternalModules: function(') && ovSrc.includes('getExternalModules'), 'overview.js must dispatch external modules generically on Lane C');
	assert.ok(!ovSrc.includes("'zora.ap.ssh'"), 'overview.js must NOT hardcode zora.ap.ssh');
	assert.ok(ovSrc.includes('timingForScope') && ovSrc.includes('30000 : 15000') && ovSrc.includes('8000 : 4000'), 'scheduleExternalModules must pick default intervalMs/timeoutMs by scope (remote 30s/8s, local 15s/4s)');
	assert.ok(!/Promise\.all\(\[this\.fetchFastTraffic\(\),\s*slowJob\]\)/.test(ovSrc), '1s fast poll must NEVER block on slow core dashboard refresh');
	assert.ok(ovSrc.includes('deferMs') && ovSrc.includes('setTimeout(function()'), 'Lane C must defer outside current tick to avoid LuCI rpc.batch() head-of-line blocking');
	assert.ok(wSrc.includes('discoverExternalModules: function(') && !wSrc.includes('zora.ap.ssh'), 'widgets.js must discover external modules dynamically via ui_module');
});

await checkAsync('P6.37h decoupled client link metadata API and plugin-agnostic Zora host UI', async () => {
	const ovSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'view/zora/overview.js'), 'utf8');
	const wSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/widgets.js'), 'utf8');
	const cssSrc = fs.readFileSync(path.join(RESOURCES_DIR, '../zora/cascade.css'), 'utf8');

	// Decoupling: Clients renderer reads normalized getClientMeta() only, zero AP plugin coupling.
	const clStart = ovSrc.indexOf('updateClientsWidget: function(');
	const clPatchStart = ovSrc.indexOf('_patchClientCardEl: function(');
	const clPatchEnd = ovSrc.indexOf('updateTrendHeader: function(');
	const patchBody = (clPatchStart > 0 && clPatchEnd > clPatchStart) ? ovSrc.slice(clPatchStart, clPatchEnd) : ovSrc.slice(clPatchStart, clPatchStart + 4500);
	assert.ok(patchBody.includes('this.getClientMeta(d.mac)'), '_patchClientCardEl must read normalized getClientMeta(d.mac)');
	assert.ok(patchBody.includes('viewBox="3 9.5 18 12"'), 'Wi-Fi badge SVG must use tightly centered viewBox');
	assert.ok(!patchBody.includes('zora.ap.ssh') && !patchBody.includes('ap_stations'), 'Clients renderer must stay decoupled from AP module');
	assert.ok(clStart > 0 && (!ovSrc.slice(clStart, clPatchStart).includes('zora.ap.ssh')));
	assert.ok(!wSrc.includes('ap_stations') && !wSrc.includes('ap_radios') && !wSrc.includes('ap_health') && !wSrc.includes('ap_ssh'), 'widgets.js must NOT contain AP SSH plugin code');

	// Functional check on setClientMeta/getClientMeta merging & clearing
	const fnStart = ovSrc.indexOf('setClientMeta: function(');
	const fnEnd = ovSrc.indexOf('fetchAllDashboardData: function(');
	assert.ok(fnStart > 0 && fnEnd > fnStart, 'setClientMeta/getClientMeta block must exist');
	const metaObj = vm.runInNewContext('({' + ovSrc.slice(fnStart, fnEnd).trim().replace(/,\s*$/, '') + '})');
	metaObj.surface = 'overview';
	metaObj.setClientMeta('zora.ap.ssh', { 'AA:BB:CC:DD:EE:01': { link: 'wifi', band: '5GHz', bandShort: '5G', rssi: -52, signalLevel: 4, apName: 'AP-1' } });
	assert.equal(metaObj.getClientMeta('aa:bb:cc:dd:ee:01').bandShort, '5G');
	metaObj.setClientMeta('zora.switch', { 'AA:BB:CC:DD:EE:02': { link: 'wired', note: 'Port 3' } });
	assert.equal(metaObj.getClientMeta('aa:bb:cc:dd:ee:02').link, 'wired');
	metaObj.setClientMeta('zora.ap.ssh', null);
	assert.equal(metaObj.getClientMeta('aa:bb:cc:dd:ee:01'), null, 'clearing AP source must remove stale wireless badges');
	assert.equal(metaObj.getClientMeta('aa:bb:cc:dd:ee:02').link, 'wired', 'clearing one source must preserve other sources');

	assert.ok(cssSrc.includes('.client-link-badge') && cssSrc.includes('.zora-ap-radio-bar'), 'cascade.css must style link badges and radio load bars');
});

await checkAsync('P6.38 Standalone Web Panel (:9530): zora-panel.html, standalone-shim.js, unified uploadFile & backup download', async () => {
	const panelHtmlPath = path.join(REPO_ROOT, 'luci-theme-zora/htdocs/zora-panel.html');
	const shimJsPath = path.join(REPO_ROOT, 'luci-theme-zora/htdocs/luci-static/zora/standalone-shim.js');
	assert.ok(fs.existsSync(panelHtmlPath), 'zora-panel.html must exist');
	assert.ok(fs.existsSync(shimJsPath), 'luci-static/zora/standalone-shim.js must exist');

	const panelRaw = fs.readFileSync(panelHtmlPath);
	const shimRaw = fs.readFileSync(shimJsPath);
	assert.equal(panelRaw.includes(13), false, 'zora-panel.html must have 0 CR bytes');
	assert.equal(shimRaw.includes(13), false, 'standalone-shim.js must have 0 CR bytes');

	const panelHtml = panelRaw.toString('utf8');
	const shimJs = shimRaw.toString('utf8');
	new vm.Script(shimJs, { filename: 'standalone-shim.js' });

	// Pre-paint hooks before cascade.css in zora-panel.html
	const headEnd = panelHtml.indexOf('</head>');
	const cssIdx = panelHtml.search(/href="\/luci-static\/zora\/cascade\.css(?:\?v=[^"]+)?"/);
	assert.ok(headEnd > 0 && cssIdx > 0 && cssIdx < headEnd, 'zora-panel.html must load cascade.css in <head>');
	for (const hook of ['window.__ZORA_CORE = true', 'data-zora-core', 'zora_lang', 'zora_wallpaper', 'zora_surface', 'zora_palette', 'zora_palette_custom', 'zora_theme_pref', 'matchMedia']) {
		const idx = panelHtml.indexOf(hook);
		assert.ok(idx > 0 && idx < cssIdx, `zora-panel.html pre-paint hook "${hook}" must run before cascade.css`);
	}
	for (const id of ['zora-host-pill', 'zora-top-nav', 'indicators', 'zora-btn-conn', 'zora-btn-update', 'zora-btn-cmd', 'zora-btn-lang-toggle', 'zora-btn-mode-toggle', 'maincontent', 'tabmenu', 'view', 'zora-dock-root', 'zora-overlays-root']) {
		assert.ok(panelHtml.includes(`id="${id}"`), `zora-panel.html missing shell element #${id}`);
	}
	assert.ok(panelHtml.includes('/luci-static/zora/standalone-shim.js'), 'zora-panel.html must load standalone-shim.js');
	assert.ok(!panelHtml.includes('cbi.js') && !panelHtml.includes('mock-data.js'), 'zora-panel.html must not load LuCI cbi.js or mock data');

	// Standalone shim wires all :9530 endpoints, storage keys, LuCI core modules & command provider
	for (const ep of ['/api/v1/health', '/api/v1/rpc/', '/api/v1/upload/', '/api/v1/backup/download/', '/api/v1/ws-ticket', '/api/v1/ws']) {
		assert.ok(shimJs.includes(ep), `standalone-shim.js missing endpoint wiring: ${ep}`);
	}
	for (const hook of ['zora_standalone_nodes', 'zora_standalone_active', 'window.__ZORA_STANDALONE', '__ZORA_WS_URL', '__ZORA_WS_TOKEN', '__ZORA_WS_USE_TICKET', '__ZORA_WS_TICKET_ENDPOINT', 'registerCommandProvider', 'Standalone mode']) {
		assert.ok(shimJs.includes(hook), `standalone-shim.js missing hook: ${hook}`);
	}

	// Unified zrpc.uploadFile & zrpc.downloadBackup + zero hardcoded /cgi-bin/zora-upload in settings/system.js & feeds.js
	const rpcSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/rpc.js'), 'utf8');
	const sysSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings/system.js'), 'utf8');
	const feedsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings/feeds.js'), 'utf8');
	const cssSrc = fs.readFileSync(CASCADE_CSS_PATH, 'utf8');
	assert.ok(rpcSrc.includes('function uploadFile(') && rpcSrc.includes('function downloadBackup('), 'rpc.js must define uploadFile and downloadBackup');
	assert.equal(typeof zrpc.uploadFile, 'function', 'zrpc.uploadFile must be exported');
	assert.equal(typeof zrpc.downloadBackup, 'function', 'zrpc.downloadBackup must be exported');
	assert.ok(!sysSrc.includes('/cgi-bin/zora-upload'), 'settings/system.js must not hardcode /cgi-bin/zora-upload');
	assert.ok(!feedsSrc.includes('/cgi-bin/zora-upload'), 'settings/feeds.js must not hardcode /cgi-bin/zora-upload');
	assert.ok(sysSrc.includes("zrpc.uploadFile('backup'") && sysSrc.includes("zrpc.uploadFile('config'") && feedsSrc.includes("zrpc.uploadFile('feed'"), 'all 3 upload call sites must delegate through zrpc.uploadFile');
	assert.ok(sysSrc.includes('zrpc.downloadBackup(') && sysSrc.includes('zora-db-backup-dl'), 'settings/system.js must offer standalone backup download button');
	assert.ok(cssSrc.includes('.zora-sa-modal') && cssSrc.includes('.zora-sa-conn-btn') && cssSrc.includes('.zora-sa-node'), 'cascade.css must define .zora-sa-* standalone modal styles');

	// Runtime delegation check for zrpc.uploadFile & zrpc.downloadBackup
	const sbSa = createLuciSandbox();
	const upCalls = [];
	const dlCalls = [];
	sbSa.ctx.__ZORA_STANDALONE = {
		active: true,
		upload: (kind, name, file) => { upCalls.push({ kind, name, file }); return Promise.resolve({ ok: true, path: '/etc/zora/uploads/' + name, bytes: 12 }); },
		downloadBackup: (file) => { dlCalls.push(file); return Promise.resolve({ ok: true, file }); }
	};
	const zrpcSa = sbSa.load('zora.rpc');
	const upRes = await zrpcSa.uploadFile('feed', 'list.txt', 'data');
	assert.equal(upRes.path, '/etc/zora/uploads/list.txt');
	assert.equal(upCalls.length, 1);
	assert.equal(upCalls[0].kind, 'feed');
	const dlRes = await zrpcSa.downloadBackup('zora-backup-1.tar.gz');
	assert.equal(dlRes.ok, true);
	assert.deepEqual(dlCalls, ['zora-backup-1.tar.gz']);

	// LuCI mode: callBackupList/callBackupDelete exported, uploadFile omits ?token=, downloadBackup uses /cgi-bin/zora-download
	assert.ok(rpcSrc.includes("callBackupList: ['backuplist', '', 0]") && rpcSrc.includes("callBackupDelete: ['backupdelete', 'file', 1]"), 'rpc.js must declare callBackupList and callBackupDelete');
	assert.equal(typeof zrpc.callBackupList, 'function', 'zrpc.callBackupList must be exported');
	assert.equal(typeof zrpc.callBackupDelete, 'function', 'zrpc.callBackupDelete must be exported');
	const sbLuci = createLuciSandbox();
	sbLuci.ctx.L.env.sessionid = '0123456789abcdef0123456789abcdef';
	const fetchCalls = [];
	sbLuci.ctx.fetch = (url, init) => {
		fetchCalls.push({ url, init });
		if (String(url).startsWith('/cgi-bin/zora-upload')) {
			return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ ok: true, path: '/etc/zora/uploads/test.db', bytes: 4 }) });
		}
		return Promise.resolve({ ok: true, status: 200, blob: () => Promise.resolve({ size: 99 }) });
	};
	let clickedDownload = '';
	sbLuci.ctx.URL = { createObjectURL: () => 'blob:mock', revokeObjectURL: () => {} };
	sbLuci.ctx.document.createElement = (tag) => {
		const el = makeFakeElement(tag);
		el.click = () => { clickedDownload = el.download || ''; };
		return el;
	};
	const zrpcLuci = sbLuci.load('zora.rpc');
	await zrpcLuci.uploadFile('backup', 'test.db', 'DATA');
	assert.equal(fetchCalls[0].url, '/cgi-bin/zora-upload?name=test.db', 'LuCI uploadFile must not leak token= in URL query string');
	assert.equal(fetchCalls[0].init.headers['X-Zora-Token'], '0123456789abcdef0123456789abcdef', 'LuCI uploadFile must pass X-Zora-Token header');
	assert.equal(fetchCalls[0].init.credentials, 'same-origin');
	const dlLuci = await zrpcLuci.downloadBackup('zora-backup-1.tar.gz');
	assert.equal(fetchCalls[1].url, '/cgi-bin/zora-download?file=zora-backup-1.tar.gz', 'LuCI downloadBackup must fetch /cgi-bin/zora-download');
	assert.equal(fetchCalls[1].init.headers['X-Zora-Token'], '0123456789abcdef0123456789abcdef', 'LuCI downloadBackup must pass X-Zora-Token header');
	assert.equal(fetchCalls[1].init.credentials, 'same-origin');
	assert.equal(dlLuci.ok, true);
	assert.equal(dlLuci.file, 'zora-backup-1.tar.gz');
	assert.equal(dlLuci.bytes, 99);
	assert.equal(clickedDownload, 'zora-backup-1.tar.gz');

	// PWA manifest, apple-mobile-web-app tags, and packaging scripts parity
	const manifestPath = path.join(REPO_ROOT, 'luci-theme-zora/htdocs/manifest.webmanifest');
	assert.ok(fs.existsSync(manifestPath), 'luci-theme-zora/htdocs/manifest.webmanifest must exist');
	const manifestRaw = fs.readFileSync(manifestPath);
	assert.equal(manifestRaw.includes(13), false, 'manifest.webmanifest must have 0 CR bytes');
	const manifest = JSON.parse(manifestRaw.toString('utf8'));
	assert.equal(manifest.name, 'Zora Console');
	assert.equal(manifest.short_name, 'Zora');
	assert.equal(manifest.start_url, '/zora-panel.html');
	assert.equal(manifest.display, 'standalone');
	assert.equal(manifest.background_color, '#16181C');
	assert.equal(manifest.theme_color, '#16181C');
	assert.ok(Array.isArray(manifest.icons) && manifest.icons.some(ic => ic && ic.src === '/luci-static/zora/logo.svg'), 'manifest.webmanifest must reference /luci-static/zora/logo.svg');
	for (const pwaTag of [
		'<link rel="manifest" href="/manifest.webmanifest">',
		'name="apple-mobile-web-app-capable" content="yes"',
		'name="apple-mobile-web-app-status-bar-style" content="black-translucent"',
		'name="apple-mobile-web-app-title" content="Zora"'
	]) {
		assert.ok(panelHtml.includes(pwaTag), `zora-panel.html missing PWA tag: ${pwaTag}`);
	}
	for (const scriptName of ['install.sh', 'uninstall.sh', 'get-zora.sh']) {
		const sRaw = fs.readFileSync(path.join(REPO_ROOT, scriptName));
		assert.equal(sRaw.includes(13), false, `${scriptName} must have 0 CR bytes`);
		assert.ok(sRaw.toString('utf8').includes('/www/manifest.webmanifest'), `${scriptName} must manage /www/manifest.webmanifest alongside /www/zora-panel.html`);
	}

	// Cross-node L2 module JS URL, Token Management helpers, and silent LuCI translations in Standalone
	assert.ok(
		shimJs.includes('/api/v1/modules/') && shimJs.includes("'/luci/'") && shimJs.includes('zora\\.modules\\.([A-Za-z0-9_-]+)'),
		'standalone-shim.js must fetch remote L2 module JS via /api/v1/modules/<stem>/luci/<stem>.js with local fallback'
	);
	assert.ok(
		shimJs.includes('/api/v1/tokens') && shimJs.includes('listTokens: listTokens') && shimJs.includes('createToken: createToken') && shimJs.includes('revokeToken: revokeToken'),
		'standalone-shim.js must expose listTokens, createToken, revokeToken on window.__ZORA_STANDALONE'
	);
	const menuSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'menu-zora.js'), 'utf8');
	assert.ok(
		/refreshLuciTranslations:\s*function\(\)\s*\{[\s\S]{0,160}window\.__ZORA_STANDALONE/.test(menuSrc),
		'menu-zora.js refreshLuciTranslations must skip fetching LuCI translations in Standalone mode'
	);

	// Settings -> System UI: timeslice_archive_max_mb input & Standalone API Token Management card
	assert.ok(
		sysSrc.includes('zora-sp-ts-max-mb') && sysSrc.includes('timeslice_archive_max_mb') && sysSrc.includes('min="16" max="2048"'),
		'settings/system.js must render #zora-sp-ts-max-mb (16-2048 MB) wired into storagepolicyset'
	);
	for (const tokUi of ['zora-api-tokens-card', 'zora-tok-list', 'zora-tok-label', 'zora-tok-scope', 'zora-tok-ttl', 'zora-tok-create', 'zora-tok-created-banner', 'data-tok-revoke', 'window.__ZORA_STANDALONE.listTokens']) {
		assert.ok(sysSrc.includes(tokUi), `settings/system.js missing API Token Management UI hook: ${tokUi}`);
	}
});

await checkAsync('P6.39 Modules UI: top compact catalog strip, right config drawer, Version History modal, and multi-source manager', async () => {
	const modulesSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings/modules.js'), 'utf8');
	const cssSrc = fs.readFileSync(CASCADE_CSS_PATH, 'utf8');
	for (const op of ['catalog_sources', 'catalog_add_source', 'catalog_remove_source', 'catalog_toggle_source']) {
		assert.ok(modulesSrc.includes("'" + op + "'"), `settings/modules.js must wire multi-source RPC ${op}`);
	}
	for (const cls of ['.zora-mod-card', '.zora-mod-perms-fold', '.zora-mod-cat-grid', '.zora-cat-src-panel', '.zora-mod-drawer', '.zora-mod-drawer-backdrop', '.zora-mod-skel', '.zora-mod-ver-modal']) {
		assert.ok(cssSrc.includes(cls), `cascade.css must style ${cls}`);
	}
	assert.ok(/\.zora-mod-drawer\.is-open\s*\{[^}]*transform:\s*translateX\(0\)[^}]*340ms cubic-bezier\(0\.22,\s*1,\s*0\.36,\s*1\)/.test(cssSrc), 'config drawer must animate with 340ms cubic-bezier(0.22, 1, 0.36, 1) translateX(0)');
	assert.ok(modulesSrc.includes("addEventListener('pointerenter'") && modulesSrc.includes('renderModSkelHtml()'), 'modules.js must preload ui_module on pointerenter and render 3-bar skeleton shimmer');

	const sb = createLuciSandbox();
	const mod = sb.load('zora.settings.modules', ['buildModuleCard', 'buildCatalogCard', 'renderCatalogZoneHtml', 'buildVersionModalHtml']);
	const { buildModuleCard, buildCatalogCard, renderCatalogZoneHtml, buildVersionModalHtml } = mod.locals;

	const cardHtml = buildModuleCard(
		{
			id: 'zora.demo.mod',
			name: 'Demo Mod',
			kind: 'l2',
			scope: 'remote',
			source: 'installed',
			has_prev: true,
			enabled: true,
			verified: true,
			version: '4.4.0',
			read_actions: ['list_items'],
			write_actions: ['save_item'],
			limits: { mem_mb: 32, rpc_timeout_ms: 2000, job_timeout_ms: 10000 }
		},
		0,
		{}
	);
	assert.ok(!cardHtml.includes('grid-column:1 / -1') && !cardHtml.includes('grid-column: 1 / -1'), 'buildModuleCard must NOT hardcode grid-column:1 / -1');
	assert.ok(cardHtml.includes('zora-mod-card') && cardHtml.includes('zora-mod-card-foot'), 'buildModuleCard must render .zora-mod-card and footer bar');
	assert.ok(cardHtml.includes('<details class="zora-mod-perms-fold">') && !cardHtml.includes('<details class="zora-mod-perms-fold" open'), 'buildModuleCard must fold permissions inside collapsed <details class="zora-mod-perms-fold">');
	assert.ok(cardHtml.includes('list_items') && cardHtml.includes('save_item'), 'folded permissions must preserve read/write action pills');
	assert.ok(!cardHtml.includes('data-mod-action="rollback"') && cardHtml.includes('data-mod-versions="zora.demo.mod"'), 'installed L2 card must replace bare rollback with data-mod-versions button');

	// Compact idle catalog strip: single header row, no redundant second Load Catalog banner
	const compactIdleHtml = renderCatalogZoneHtml({ status: 'idle', url: 'https://official.example/index.json', modules: [], sourcesOpen: false });
	assert.ok(compactIdleHtml.includes('is-compact') && compactIdleHtml.includes('is-compact-empty'), 'idle catalog strip with closed sources must render compact class');
	assert.equal((compactIdleHtml.match(/data-cat-load="1"/g) || []).length, 1, 'compact idle catalog strip must have only 1 catalog load button (no redundant banner)');

	// Version History Modal: current version, local .prev snapshot, unloaded catalog prompt, and loaded catalog historical versions
	const verIdleHtml = buildVersionModalHtml(
		{ id: 'zora.demo.mod', name: 'Demo Mod', version: '0.1.2', has_prev: true, prev_version: '0.1.1', verified: true },
		null,
		{ status: 'idle', modules: [] }
	);
	assert.ok(verIdleHtml.includes('v0.1.2') && verIdleHtml.includes('v0.1.1') && verIdleHtml.includes('data-mod-action="rollback"') && verIdleHtml.includes('data-mod-ver-load-cat="1"'), 'version modal must render current version, local .prev rollback button, and catalog load CTA when idle');

	const verLoadedHtml = buildVersionModalHtml(
		{ id: 'zora.demo.mod', name: 'Demo Mod', version: '0.1.2', has_prev: true, prev_version: '0.1.1', verified: true },
		{
			id: 'zora.demo.mod',
			version: '0.2.0',
			source_id: 'official',
			verified: true,
			changelog: 'new dashboard hooks',
			size_bytes: 4096,
			versions: [
				{ version: '0.1.2', changelog: 'current build', size_bytes: 3072 },
				{ version: '0.1.0', changelog: 'initial release', size_bytes: 2048 }
			]
		},
		{ status: 'loaded', verified: true, modules: [] }
	);
	assert.ok(verLoadedHtml.includes('data-mod-ver-install="upgrade"') && verLoadedHtml.includes('data-cat-version="0.2.0"') && verLoadedHtml.includes('data-cat-version="0.1.0"') && verLoadedHtml.includes('initial release'), 'loaded version modal must render catalog latest + historical versions with versioned install actions');

	const multiSources = [
		{ id: 'official', name: 'Official', url: 'https://official.example/index.json', enabled: true, official: true },
		{ id: 'src_comm', name: 'Community', url: 'https://community.example/index.json', enabled: true, official: false, pubkey_hex: 'a'.repeat(64) }
	];
	const multiMods = [
		{ id: 'zora.m1', name: 'Mod One', version: '1.0.0', scope: 'local', source_id: 'official', source_name: 'Official', source_official: true, verified: true, arch_supported: true, compatible: true, versions: [{ version: '0.9.0', changelog: 'prev' }] },
		{ id: 'zora.m2', name: 'Mod Two', version: '2.0.0', scope: 'remote', source_id: 'src_comm', source_name: 'Community', source_official: false, verified: false, arch_supported: true, compatible: true }
	];
	const loadedCatHtml = renderCatalogZoneHtml({
		status: 'loaded',
		url: 'https://official.example/index.json',
		verified: true,
		modules: multiMods,
		sources: multiSources,
		source_results: [
			{ source_id: 'official', ok: true, count: 1 },
			{ source_id: 'src_comm', ok: false, error: 'timeout', count: 1 }
		],
		activeSource: 'all',
		sourcesOpen: false
	});
	assert.ok(loadedCatHtml.includes('class="zora-mod-cat-grid"'), 'loaded catalog must render 2-column .zora-mod-cat-grid');
	assert.ok(
		loadedCatHtml.includes('data-cat-toggle-sources="1"') &&
		loadedCatHtml.includes('class="zora-collapse zora-cat-src-collapse" id="zora-cat-src-collapse" aria-hidden="true" inert>') &&
		loadedCatHtml.includes('id="zora-cat-src-panel"'),
		'source manager drawer must be collapsed by default via .zora-collapse with aria-hidden="true" inert'
	);
	assert.ok(loadedCatHtml.includes('data-cat-filter-src="all"') && loadedCatHtml.includes('data-cat-filter-src="official"') && loadedCatHtml.includes('data-cat-filter-src="src_comm"'), 'multi-source catalog must render source filter pills');
	assert.ok(loadedCatHtml.includes('zora-cat-dot is-ok') && loadedCatHtml.includes('zora-cat-dot is-err'), 'source filter pills must reflect ok/error dots from source_results');
	assert.ok(loadedCatHtml.includes('id="zora-cat-src-name"') && loadedCatHtml.includes('id="zora-cat-src-url"') && loadedCatHtml.includes('id="zora-cat-src-pubkey"') && loadedCatHtml.includes('data-cat-add-src="1"'), 'source manager must expose add-source inputs and button');
	assert.ok(loadedCatHtml.includes('data-cat-toggle-src="official"') && loadedCatHtml.includes('data-cat-remove-src="src_comm"') && !loadedCatHtml.includes('data-cat-remove-src="official"'), 'official source must be toggleable without delete button; custom source must expose remove');

	const filteredCatHtml = renderCatalogZoneHtml({
		status: 'loaded',
		url: 'https://official.example/index.json',
		verified: true,
		modules: multiMods,
		sources: multiSources,
		activeSource: 'src_comm',
		sourcesOpen: true
	});
	assert.ok(!filteredCatHtml.includes('data-catalog-card="zora.m1"') && filteredCatHtml.includes('data-catalog-card="zora.m2"'), 'activeSource filter must narrow catalog grid to selected source');
	assert.ok(
		filteredCatHtml.includes('class="zora-collapse zora-cat-src-collapse is-open" id="zora-cat-src-collapse" aria-hidden="false">') &&
		filteredCatHtml.includes('id="zora-cat-src-panel">'),
		'sourcesOpen=true must open #zora-cat-src-collapse with is-open and aria-hidden="false"'
	);

	const catCardWithSrc = buildCatalogCard(multiMods[1], true, '');
	assert.ok(catCardWithSrc.includes('data-cat-source-id="src_comm"') && catCardWithSrc.includes('Community'), 'catalog card must tag source_id and source_name');

	// Runtime RPC delegation for layout order, multi-source CRUD, drawer slots, version modal, and versioned install
	const manageCalls = [];
	const sbRun = createLuciSandbox({
		rpcHandlers: {
			module_list: () => ({ success: true, modules: [{ id: 'zora.m1', name: 'Mod One', kind: 'l2', scope: 'local', source: 'installed', version: '1.0.0', has_prev: true, enabled: true, verified: true }] }),
			module_status: () => ({ success: true, state: 'running', enabled: true, verified: true }),
			module_manage: (op, id, arg) => {
				manageCalls.push({ op, id, arg });
				if (op === 'catalog_sources') return { success: true, sources: multiSources };
				if (op === 'catalog_add_source') return { success: true, sources: multiSources.concat([{ id: 'src_new', name: 'Mirror', url: 'https://mirror.example/index.json', enabled: true, official: false }]) };
				if (op === 'catalog_toggle_source') return { success: true, sources: multiSources.map((s) => s.id === id ? Object.assign({}, s, { enabled: false }) : s) };
				if (op === 'catalog_remove_source') return { success: true, sources: [multiSources[0]] };
				return { success: true, modules: multiMods, sources: multiSources, verified: true };
			}
		}
	});
	sbRun.ctx.ZoraShell = { confirm: () => Promise.resolve(true), showToast: () => {} };
	const modRun = sbRun.load('zora.settings.modules');
	const ctrl = Object.create(modRun);
	ctrl.section = 'modules';
	ctrl.bodyEl = makeFakeElement('div');
	ctrl.modulesData = { available: true, modules: [{ id: 'zora.m1', name: 'Mod One', kind: 'l2', scope: 'local', source: 'installed', version: '1.0.0', has_prev: true, enabled: true, verified: true }], error: '' };
	ctrl.paintModules();
	const paintedHtml = ctrl.bodyEl.innerHTML;
	const catIdx = paintedHtml.indexOf('id="zora-mod-catalog-card"');
	const instHeadIdx = Math.max(paintedHtml.indexOf('已安装'), paintedHtml.indexOf('Installed'));
	const drawerIdx = paintedHtml.indexOf('id="zora-mod-cfg-drawer"');
	const adSlotIdx = paintedHtml.indexOf('id="zora-ad-set-card"');
	const extSlotIdx = paintedHtml.indexOf('id="zora-ext-mod-set-card"');
	assert.ok(catIdx >= 0 && instHeadIdx > catIdx, 'paintModules must render #zora-mod-catalog-card BEFORE Installed Modules');
	assert.ok(drawerIdx > instHeadIdx && adSlotIdx > drawerIdx && extSlotIdx > drawerIdx, '#zora-ad-set-card and #zora-ext-mod-set-card must live inside #zora-mod-cfg-drawer');

	const fakeColEl = makeFakeElement('div'), fakeSrcPanel = makeFakeElement('div');
	fakeColEl.setAttribute('aria-hidden', 'true');
	fakeColEl.setAttribute('inert', '');
	const prevGetById = sbRun.ctx.document.getElementById;
	sbRun.ctx.document.getElementById = (id) => (id === 'zora-cat-src-collapse' ? fakeColEl : (id === 'zora-cat-src-panel' ? fakeSrcPanel : prevGetById(id)));
	let paintCallsOnToggle = 0;
	const origPaintModules = ctrl.paintModules;
	ctrl.paintModules = function() { paintCallsOnToggle++; return origPaintModules.apply(this, arguments); };
	await ctrl.toggleCatalogSources();
	assert.equal(manageCalls[0].op, 'catalog_sources', 'opening source manager must fetch catalog_sources');
	assert.equal(paintCallsOnToggle, 0, 'toggleCatalogSources must animate #zora-cat-src-collapse via setCollapseOpen without tearing down paintModules() when mounted');
	assert.equal(fakeColEl.classList.contains('is-open'), true, 'toggleCatalogSources(open) must add is-open to #zora-cat-src-collapse');
	assert.equal(fakeColEl.getAttribute('aria-hidden'), 'false', 'toggleCatalogSources(open) must set aria-hidden="false"');
	await ctrl.toggleCatalogSources();
	assert.equal(paintCallsOnToggle, 0, 'closing mounted #zora-cat-src-collapse must not call paintModules()');
	assert.equal(fakeColEl.classList.contains('is-open'), false, 'toggleCatalogSources(close) must remove is-open from #zora-cat-src-collapse');
	assert.equal(fakeColEl.getAttribute('aria-hidden'), 'true', 'toggleCatalogSources(close) must set aria-hidden="true"');
	ctrl.paintModules = origPaintModules;
	sbRun.ctx.document.getElementById = prevGetById;

	const fakeVerModal = makeFakeElement('div'), fakeVerBackdrop = makeFakeElement('div');
	const fakeInputs = {
		'zora-cat-src-name': { value: 'Mirror' },
		'zora-cat-src-url': { value: 'https://mirror.example/index.json' },
		'zora-cat-src-pubkey': { value: 'b'.repeat(64) },
		'zora-mod-ver-modal': fakeVerModal,
		'zora-mod-ver-backdrop': fakeVerBackdrop
	};
	sbRun.ctx.document.getElementById = (id) => fakeInputs[id] || null;
	await ctrl.addCatalogSource();
	const addCall = manageCalls.find((c) => c.op === 'catalog_add_source');
	assert.ok(addCall, 'addCatalogSource must invoke catalog_add_source');
	assert.deepEqual(JSON.parse(addCall.arg), { name: 'Mirror', url: 'https://mirror.example/index.json', pubkey_hex: 'b'.repeat(64) });

	await ctrl.toggleCatalogSource('src_comm', false);
	const togCall = manageCalls.find((c) => c.op === 'catalog_toggle_source');
	assert.ok(togCall && togCall.id === 'src_comm' && JSON.parse(togCall.arg).enabled === false, 'toggleCatalogSource must invoke catalog_toggle_source');

	await ctrl.removeCatalogSource('src_comm');
	const rmCall = manageCalls.find((c) => c.op === 'catalog_remove_source');
	assert.ok(rmCall && rmCall.id === 'src_comm', 'removeCatalogSource must invoke catalog_remove_source');

	ctrl.catalogData = Object.assign({}, ctrl.catalogData, { status: 'loaded', verified: true, modules: multiMods });
	ctrl.openModuleVersions('zora.m1');
	assert.equal(fakeVerModal.classList.contains('is-open'), true, 'openModuleVersions must open #zora-mod-ver-modal');
	assert.ok(fakeVerModal.innerHTML.includes('data-mod-action="rollback"') && fakeVerModal.innerHTML.includes('data-cat-version="0.9.0"'), 'openModuleVersions must populate local rollback and historical catalog versions');
	ctrl.closeModuleVersions();
	assert.equal(fakeVerModal.classList.contains('is-open'), false, 'closeModuleVersions must close #zora-mod-ver-modal');

	await ctrl.handleCatalogInstall('install', 'zora.m1', 'official');
	const instCall = manageCalls.find((c) => c.op === 'install');
	assert.ok(instCall && instCall.id === 'zora.m1', 'handleCatalogInstall must invoke install');
	assert.deepEqual(JSON.parse(instCall.arg), { allow_unsigned: false, source_id: 'official' }, 'install must forward source_id in path JSON');

	await ctrl.handleCatalogInstall('upgrade', 'zora.m1', 'official', '0.9.0');
	const verInstCall = manageCalls.find((c) => c.op === 'upgrade');
	assert.ok(verInstCall && verInstCall.id === 'zora.m1', 'versioned handleCatalogInstall must invoke upgrade');
	assert.deepEqual(JSON.parse(verInstCall.arg), { allow_unsigned: false, source_id: 'official', version: '0.9.0' }, 'versioned install must forward version + source_id + allow_unsigned');

	// Verify settings.js TAB_METHODS.modules exposes all multi-source, drawer, and version-modal methods for lazy delegation
	const settingsShellSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings.js'), 'utf8');
	for (const fnName of ['_ensureCatalogState', 'toggleCatalogSources', 'setCatalogSourceFilter', 'loadCatalogSources', 'addCatalogSource', 'removeCatalogSource', 'toggleCatalogSource', '_syncModOverlayKey', '_openConfigDrawer', '_closeConfigDrawer', '_paintModuleVersionsModal', 'openModuleVersions', 'closeModuleVersions']) {
		assert.ok(settingsShellSrc.includes("'" + fnName + "'"), `settings.js TAB_METHODS.modules missing lazy proxy for ${fnName}`);
	}
});

check('P6.40 Live-Chart 3-pill single-line desktop header and unblocked fine-pointer hover-to-hide', () => {
	const css = fs.readFileSync(CASCADE_CSS_PATH, 'utf8');
	const liveSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/live_chart.js'), 'utf8');

	// 3 inline pills (3m | 24h | cal) + 1h & 7d selectable in calendar popover + cal button active on 1h/7d/30d/custom
	assert.ok(liveSrc.includes("['3m', '24h'].map") && !liveSrc.includes("['3m', '1h', '24h']"), 'live_chart.js must render 3 inline range pills (3m | 24h | cal)');
	assert.ok(liveSrc.includes("var quickKeys = ['3m', '24h'];"), 'live_chart.js _syncHeader must treat 1h/7d/30d/custom as active on .zora-lc-cal-btn');
	assert.ok(liveSrc.includes("{ k: '1h', zh: '1h', en: '1h' }") && liveSrc.includes("{ k: '7d', zh: '7d', en: '7d' }"), 'live_chart.js calendar popover must include 1h and 7d presets');

	// Strictly single-line desktop header with shrinkable detail bar
	const baseHeadMatch = css.match(/^\.zora-lc-chart-head\s*\{([^}]*)\}/m);
	assert.ok(baseHeadMatch && /flex-wrap:\s*nowrap/.test(baseHeadMatch[1]) && /height:\s*28px/.test(baseHeadMatch[1]) && /min-height:\s*28px/.test(baseHeadMatch[1]), '.zora-lc-chart-head must stay strictly 1-line (28px nowrap) on desktop');
	const baseDetailMatch = css.match(/^\.zora-lc-detail\s*\{([^}]*)\}/m);
	assert.ok(baseDetailMatch, 'base .zora-lc-detail rule missing');
	assert.ok(!/flex-shrink:\s*0/.test(baseDetailMatch[1]), '.zora-lc-detail must not contain stray flex-shrink: 0 that clips .zora-lc-ranges');
	assert.ok(/flex:\s*1 1 auto/.test(baseDetailMatch[1]) && /min-width:\s*0/.test(baseDetailMatch[1]) && /overflow:\s*hidden/.test(baseDetailMatch[1]) && /white-space:\s*nowrap/.test(baseDetailMatch[1]), '.zora-lc-detail must stay shrinkable single-line');

	// No desktop 2-row wrapping overrides and ZERO inline-flex hover-to-hide blockers
	assert.ok(!/\.zora-lc-wrap\.is-w4\s+\.zora-lc-chart-head/.test(css), '.is-w4 2-row wrap override must be removed');
	assert.ok(!/@media \(max-width: 1360px\) and \(min-width: 761px\)\s*\{[\s\S]*?\.bento-w-6\.bento-widget-live_chart\s+\.zora-lc-chart-head/.test(css), '761..1360px 2-row wrap override must be removed');
	assert.ok(!/\.is-hovering\s*>\s*\.zora-lc-ranges\s*\{[^}]*display:\s*inline-flex/.test(css), 'all .is-hovering > .zora-lc-ranges { display: inline-flex; } overrides must be removed');
	assert.ok(/@media \(hover: hover\) and \(pointer: fine\)\s*\{\s*\.zora-lc-chart-head\.is-hovering\s*>\s*\.zora-lc-ranges,\s*\.zora-wp-chart-head\.is-hovering\s*>\s*\.zora-wp-ranges\s*\{\s*display:\s*none;\s*\}/.test(css), 'fine-pointer hover-to-hide rule must remain active');

	// Mobile <=680px wrap rule preserved after coarse-pointer 36px rule (without blocking hover-to-hide)
	const coarseIdx = css.indexOf('.zora-lc-chart-head, .zora-lc-detail { height: 36px;');
	const mobileWrapMatch = /@media \(max-width: 680px\)\s*\{\s*\.zora-lc-chart-head\s*\{[^}]*height:\s*auto[^}]*max-height:\s*none[^}]*flex-wrap:\s*wrap[\s\S]*?\.zora-lc-ranges\s*\{[^}]*margin-left:\s*auto/.exec(css);
	assert.ok(coarseIdx >= 0 && mobileWrapMatch && mobileWrapMatch.index > coarseIdx, '<=680px .zora-lc-chart-head wrap override must remain after coarse-pointer 36px rule');
});

check('P6.41 Symmetric 3-pill Latency range bar + Scheme B 4-way proto tags/filters + L1 Liquid Glass rails + drawer card reset', () => {
	const css = fs.readFileSync(CASCADE_CSS_PATH, 'utf8');
	const rules = parseCssRules(css);
	const widgetsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/widgets.js'), 'utf8');
	const inspFlowsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/overview/inspector_flows_history.js'), 'utf8');
	const logsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings/logs.js'), 'utf8');
	const settingsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings.js'), 'utf8');
	const rpcSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/rpc.js'), 'utf8');
	const menuSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'menu-zora.js'), 'utf8');
	const modulesSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings/modules.js'), 'utf8');

	// Latency 3-pill range bar: 15m | 24h | cal, keeping 7d valid in WP_SPANS and 1-click accessible in popover
	assert.ok(widgetsSrc.includes("var WP_SPANS = ['15m', '24h', '7d'];"), 'widgets.js must preserve WP_SPANS including 7d');
	assert.ok(widgetsSrc.includes("var WP_INLINE_SPANS = ['15m', '24h'];"), 'widgets.js must define WP_INLINE_SPANS = [15m, 24h]');
	assert.ok(widgetsSrc.includes('WP_INLINE_SPANS.map(') && !widgetsSrc.includes('WP_SPANS.map('), 'widgets.js must render 3 inline Latency range pills (15m | 24h | cal)');
	assert.ok(widgetsSrc.includes("var calActive = (span === '7d' && !this._wpZoom) || span === 'custom';") && widgetsSrc.includes("(calActive ? ' is-active' : '')"), 'widgets.js [data-wp-cal] must highlight on 7d and custom');
	assert.ok(widgetsSrc.includes("'class': 'zora-lc-cal-presets'") && widgetsSrc.includes("'data-wp-span-preset': '7d'") && widgetsSrc.includes("self._setWpSpan('7d')") && widgetsSrc.includes("'Last 7d'") && widgetsSrc.includes("'近 7 天'"), 'widgets.js _openWpCalPopover must render 7d quick-preset pill row');

	// Scheme B unified borderless compact tonal micro-pills for TCP / UDP / QUIC / OTHER (zero hue, distinct neutral surface + weight)
	const protoBase = css.match(/^\.zora-proto-tag\s*\{([^}]*)\}/m);
	const protoTcp = css.match(/^\.zora-proto-tag\.is-tcp\s*\{([^}]*)\}/m);
	const protoTcpDark = css.match(/^html\[data-zora-mode="dark"\]\s+\.zora-proto-tag\.is-tcp[^{]*\{([^}]*)\}/m);
	const protoUdp = css.match(/^\.zora-proto-tag\.is-udp\s*\{([^}]*)\}/m);
	const protoUdpDark = css.match(/^html\[data-zora-mode="dark"\]\s+\.zora-proto-tag\.is-udp[^{]*\{([^}]*)\}/m);
	const protoQuic = css.match(/^\.zora-proto-tag\.is-quic\s*\{([^}]*)\}/m);
	const protoQuicDark = css.match(/^html\[data-zora-mode="dark"\]\s+\.zora-proto-tag\.is-quic[^{]*\{([^}]*)\}/m);
	const protoOther = css.match(/^\.zora-proto-tag\.is-other\s*\{([^}]*)\}/m);
	const protoOtherDark = css.match(/^html\[data-zora-mode="dark"\]\s+\.zora-proto-tag\.is-other[^{]*\{([^}]*)\}/m);
	const protoLf = css.match(/^\.zora-lf-meta\s*>\s*\.zora-proto-tag\s*\{([^}]*)\}/m);
	const dfProto = css.match(/^\.zora-df-proto\s*\{([^}]*)\}/m);
	assert.ok(protoBase && /font-family:\s*var\(--font-mono\)/.test(protoBase[1]) && /border:\s*0/.test(protoBase[1]) && /border-radius:\s*5px/.test(protoBase[1]) && /flex-shrink:\s*0/.test(protoBase[1]), '.zora-proto-tag base rule must define borderless 5px micro-pill geometry');
	assert.ok(protoTcp && /font-weight:\s*500/.test(protoTcp[1]) && /color:\s*var\(--ink-muted\)/.test(protoTcp[1]) && /background:\s*rgba\(15,\s*23,\s*42,\s*0\.05\)/.test(protoTcp[1]), '.zora-proto-tag.is-tcp must use light neutral tonal surface + weight 500');
	assert.ok(protoUdp && /font-weight:\s*600/.test(protoUdp[1]) && /color:\s*var\(--ink-primary\)/.test(protoUdp[1]) && /background:\s*rgba\(15,\s*23,\s*42,\s*0\.12\)/.test(protoUdp[1]), '.zora-proto-tag.is-udp must use deeper neutral tonal surface + weight 600');
	assert.ok(protoQuic && /font-weight:\s*600/.test(protoQuic[1]) && /color:\s*var\(--ink-primary\)/.test(protoQuic[1]) && /background:\s*rgba\(15,\s*23,\s*42,\s*0\.16\)/.test(protoQuic[1]), '.zora-proto-tag.is-quic must use strongest neutral tonal surface + weight 600');
	assert.ok(protoOther && /font-weight:\s*500/.test(protoOther[1]) && /color:\s*var\(--ink-secondary\)/.test(protoOther[1]) && /background:\s*rgba\(15,\s*23,\s*42,\s*0\.08\)/.test(protoOther[1]), '.zora-proto-tag.is-other must use mid neutral tonal surface + weight 500');
	assert.ok(protoTcpDark && /rgba\(255,\s*255,\s*255,\s*0\.06\)/.test(protoTcpDark[1]) && protoUdpDark && /rgba\(255,\s*255,\s*255,\s*0\.15\)/.test(protoUdpDark[1]) && protoQuicDark && /rgba\(255,\s*255,\s*255,\s*0\.20\)/.test(protoQuicDark[1]) && protoOtherDark && /rgba\(255,\s*255,\s*255,\s*0\.10\)/.test(protoOtherDark[1]), 'dark mode TCP/UDP/QUIC/OTHER tags must use distinct neutral white alpha surfaces');
	assert.ok(!/--accent|--ok|--warn|--danger|--proxy|--direct/i.test(protoBase[1] + protoTcp[1] + protoUdp[1] + protoQuic[1] + protoOther[1] + protoTcpDark[1] + protoUdpDark[1] + protoQuicDark[1] + protoOtherDark[1]), '.zora-proto-tag rules must use zero accent/semantic colors');
	assert.ok(protoLf && /overflow:\s*visible/.test(protoLf[1]) && /flex-shrink:\s*0/.test(protoLf[1]), '.zora-lf-meta > .zora-proto-tag must prevent pill clipping');
	assert.ok(dfProto && !/\b(color|border|padding)\s*:/.test(dfProto[1]), '.zora-df-proto must not override .zora-proto-tag color/border/padding');

	// Live Flows (widgets.js), Device Inspector Flows (inspector_flows_history.js), and Flow Log (settings/logs.js) emit 4-way .zora-proto-tag with QUIC (UDP/443) + protocol filter selects
	for (const [name, src] of [['widgets.js', widgetsSrc], ['inspector_flows_history.js', inspFlowsSrc], ['settings/logs.js', logsSrc]]) {
		assert.ok(src.includes("var proto = isQuic ? 'QUIC' : rawProto.toUpperCase();"), `${name} must label UDP/443 as QUIC`);
		assert.ok(src.includes("var protoCls = isQuic ? 'is-quic' : (rawProto === 'udp' ? 'is-udp' : (rawProto === 'tcp' ? 'is-tcp' : 'is-other'));"), `${name} must emit 4-way proto classes is-quic/is-udp/is-tcp/is-other`);
		assert.ok(src.includes('title="QUIC (UDP/443)"'), `${name} must expose QUIC (UDP/443) tooltip`);
	}
	assert.ok(widgetsSrc.includes('<span class="zora-proto-tag \' + protoCls + \' mono"\' + protoTitle + \'>'), 'widgets.js updateLiveFlows must emit .zora-proto-tag with protoCls');
	assert.ok(widgetsSrc.includes("'class': 'micro-pill zora-sort-select zora-lf-proto-sel', id: 'zora-lf-proto'") && widgetsSrc.includes("zrpc.callLiveFlows('30', this.flowsMode || 'all', '', protoParam)"), 'widgets.js must render #zora-lf-proto as micro-pill zora-sort-select and pass proto to callLiveFlows');
	assert.ok(widgetsSrc.includes("{ k: 'all', l: L('全部', 'All') }") && widgetsSrc.includes("var protoLabels = { all: en ? 'All' : '全部'"), 'widgets.js #zora-lf-proto must label all option as 全部 / All');
	assert.ok(inspFlowsSrc.includes('<span class="zora-df-proto zora-proto-tag \' + protoCls + \' mono"\' + protoTitle + \'>'), 'inspector_flows_history.js must emit .zora-df-proto.zora-proto-tag with protoCls');
	assert.ok(inspFlowsSrc.includes('class="micro-pill zora-sort-select zora-df-proto-sel is-hidden" data-df-proto="1"') && inspFlowsSrc.includes("zrpc.callLiveFlows('20', 'all', ip, protoParam)"), 'inspector_flows_history.js must render [data-df-proto] as micro-pill zora-sort-select and pass proto to callLiveFlows');
	assert.ok(inspFlowsSrc.includes("{ k: 'all', l: Ltxt('全部', 'All') }") && inspFlowsSrc.includes("var pLabels = { all: enP ? 'All' : '全部'"), 'inspector_flows_history.js [data-df-proto] must label all option as 全部 / All');
	const adRouteIdx = widgetsSrc.indexOf('_openAdRouteMenu:');
	const adRouteEnd = adRouteIdx >= 0 ? widgetsSrc.indexOf('handleAutoDirectDryRun:', adRouteIdx) : -1;
	const adRouteSlice = (adRouteIdx >= 0 && adRouteEnd > adRouteIdx) ? widgetsSrc.slice(adRouteIdx, adRouteEnd) : '';
	assert.ok(adRouteSlice.includes("document.addEventListener('scroll', onScroll, { capture: true, passive: true })") && adRouteSlice.includes("document.removeEventListener('scroll', onScroll, true)") && adRouteSlice.includes("window.addEventListener('resize', closePop, { passive: true })") && adRouteSlice.includes("window.removeEventListener('resize', closePop)") && adRouteSlice.includes('if (ev && ev.target && pop.contains(ev.target)) return;'), '_openAdRouteMenu must register and clean up capture-scroll and resize close guards while allowing inner popover scroll');
	const wpCalIdx = widgetsSrc.indexOf('_openWpCalPopover:');
	const wpCalEnd = wpCalIdx >= 0 ? widgetsSrc.indexOf('_startWpStageBrush:', wpCalIdx) : -1;
	const wpCalSlice = (wpCalIdx >= 0 && wpCalEnd > wpCalIdx) ? widgetsSrc.slice(wpCalIdx, wpCalEnd) : '';
	assert.ok(wpCalSlice.includes("document.addEventListener('scroll', onScroll, { capture: true, passive: true })") && wpCalSlice.includes("document.removeEventListener('scroll', onScroll, true)") && wpCalSlice.includes("window.addEventListener('resize', closePop, { passive: true })"), '_openWpCalPopover must register and clean up capture-scroll and resize close guards');
	assert.ok(logsSrc.includes('<span class="zora-proto-tag \' + protoCls + \' mono"\' + protoTitle + \'>'), 'settings/logs.js must emit .zora-proto-tag with protoCls');
	assert.ok(logsSrc.includes('id="zora-flowlog-proto"') && logsSrc.includes("proto: (st.proto && st.proto !== 'all') ? st.proto : ''"), 'settings/logs.js must render #zora-flowlog-proto select and pass proto to callFlowLog');
	assert.ok(settingsSrc.includes("'zora-flowlog-proto': 1"), 'settings.js SKIP_DIRTY must include zora-flowlog-proto');
	assert.ok(rpcSrc.includes("callLiveFlows: ['liveflows', 'limit,mode,ip,proto']"), 'rpc.js callLiveFlows must include proto param');
	assert.ok(rpcSrc.includes("method: 'flowlog', params: ['q', 'client', 'mode', 'app', 'offset', 'limit', 'proto']"), 'rpc.js callFlowLog must include proto param');

	// Floating/sticky rail blur & L1 Liquid Glass optical chrome (refractive --glass-blur-2, pointer sheen, no dock isolation)
	const rootRule = rules.find((r) => !r.media && r.selectors.includes(':root') && r.decls['--rail-backdrop']);
	const liquidLight = rules.find((r) => !r.media && r.selectors.includes('html[data-zora-surface="liquid"]'));
	const liquidDark = rules.find((r) => !r.media && r.selectors.includes('html[data-zora-mode="dark"][data-zora-surface="liquid"]'));
	const rtLight = rules.find((r) => /prefers-reduced-transparency:\s*reduce/i.test(r.media) && r.selectors.includes('html[data-zora-surface="liquid"]'));
	assert.ok(rootRule && rootRule.decls['--rail-backdrop'] === 'var(--glass-blur-2)' && rootRule.decls['--card-backdrop'] === 'none', ':root must set --rail-backdrop: var(--glass-blur-2) and keep --card-backdrop: none');
	assert.ok(liquidLight && liquidLight.decls['--rail-backdrop'] === 'var(--glass-blur-2)' && liquidDark && liquidDark.decls['--rail-backdrop'] === 'var(--glass-blur-2)', 'liquid light/dark must set --rail-backdrop: var(--glass-blur-2)');
	assert.ok(liquidLight && /^blur\(\d+px\)\s+saturate\(\d+%\)$/.test(liquidLight.decls['--glass-blur-2'] || ''), 'liquid light --glass-blur-2 must define blur + saturate without chained brightness()');
	assert.ok(liquidDark && /^blur\(\d+px\)\s+saturate\(\d+%\)$/.test(liquidDark.decls['--glass-blur-2'] || ''), 'liquid dark --glass-blur-2 must define blur + saturate without chained brightness()');
	const topbarRule = css.match(/^\.zora-topbar\s*\{([^}]*)\}/m);
	const topbarBeforeRule = css.match(/^\.zora-topbar::before\s*\{([^}]*)\}/m);
	const editToolbarRule = css.match(/^\.bento-edit-toolbar\s*\{([^}]*)\}/m);
	const editToolbarBeforeRule = css.match(/^\.bento-edit-toolbar::before\s*\{([^}]*)\}/m);
	assert.ok(topbarRule && /box-shadow:\s*var\(--topbar-shadow\)/.test(topbarRule[1]) && !/\bisolation\s*:\s*isolate\b/.test(topbarRule[1]), '.zora-topbar must own outer --topbar-shadow without Backdrop Root isolation');
	assert.ok(topbarBeforeRule && /box-shadow:\s*none/.test(topbarBeforeRule[1]) && /contain:\s*strict/.test(topbarBeforeRule[1]) && /overflow:\s*hidden/.test(topbarBeforeRule[1]) && /backdrop-filter:\s*var\(--rail-backdrop\)/.test(topbarBeforeRule[1]), '.zora-topbar::before must decouple live backdrop-filter with box-shadow:none + contain:strict + overflow:hidden');
	assert.ok(!/html\[data-zora-surface="liquid"\]\s+\.zora-topbar::before\s*\{[^}]*translateZ\(0\)/.test(css), 'liquid .zora-topbar::before must not force transform: translateZ(0)');
	assert.ok(editToolbarRule && /box-shadow:\s*var\(--rail-shadow\)/.test(editToolbarRule[1]) && /backdrop-filter:\s*none/.test(editToolbarRule[1]) && !/\bisolation\s*:\s*isolate\b/.test(editToolbarRule[1]), '.bento-edit-toolbar must own outer --rail-shadow without Backdrop Root isolation');
	assert.ok(editToolbarBeforeRule && /box-shadow:\s*none/.test(editToolbarBeforeRule[1]) && /contain:\s*strict/.test(editToolbarBeforeRule[1]) && /overflow:\s*hidden/.test(editToolbarBeforeRule[1]) && /backdrop-filter:\s*var\(--rail-backdrop\)/.test(editToolbarBeforeRule[1]), '.bento-edit-toolbar::before must decouple live backdrop-filter with box-shadow:none + contain:strict + overflow:hidden');
	assert.ok(rtLight && rtLight.decls['--rail-backdrop'] === 'none', 'prefers-reduced-transparency must keep --rail-backdrop: none');
	assert.ok(!/initLiquidRailSheen/.test(menuSrc) && !menuSrc.includes('--lg-x') && !menuSrc.includes('--lg-y') && !menuSrc.includes('--lg-o'), 'menu-zora.js must not retain initLiquidRailSheen or --lg-* spotlight variables');
	assert.ok(!css.includes('--lg-x') && !css.includes('--lg-y') && !css.includes('--lg-o'), 'cascade.css must not retain --lg-* pointer-tracking spotlight rules');
	assert.ok(
		liquidLight.decls['--rail-shadow'].includes('inset 0 1px 0.75px rgba(255, 255, 255, 0.82)') &&
		liquidLight.decls['--rail-shadow'].includes('inset 0 -1px 0.75px rgba(255, 255, 255, 0.82)') &&
		!liquidLight.decls['--rail-shadow'].includes('inset 0 12px 16px') &&
		!liquidLight.decls['--rail-shadow'].includes('inset 1px 1px 0'),
		'Light liquid --rail-shadow must use symmetrical top/bottom highlights without top fog or top-left skew'
	);
	assert.ok(
		liquidDark.decls['--dock-shadow'].includes('inset 0 1px 0.75px rgba(255, 255, 255, 0.26)') &&
		liquidDark.decls['--dock-shadow'].includes('inset 0 -1px 0.75px rgba(255, 255, 255, 0.26)') &&
		!liquidDark.decls['--dock-shadow'].includes('inset 0 12px 16px') &&
		!liquidDark.decls['--dock-shadow'].includes('inset 1px 1px 0'),
		'Dark liquid --dock-shadow must use symmetrical top/bottom highlights without top fog or top-left skew'
	);

	const dirtyBarRule = css.match(/^\.zora-dirty-bar\s*\{([^}]*)\}/m);
	assert.ok(dirtyBarRule && /backdrop-filter:\s*var\(--glass-blur-2\)/.test(dirtyBarRule[1]), '.zora-dirty-bar must apply backdrop-filter: var(--glass-blur-2)');

	const bottomDockRule = css.match(/^\.zora-bottom-dock\s*\{([^}]*)\}/m);
	assert.ok(bottomDockRule && !/\bisolation\s*:\s*isolate\b/.test(bottomDockRule[1]), '.zora-bottom-dock must not set isolation: isolate (Backdrop Root blocks ::after backdrop-filter)');

	// Module config drawer card reset & inner title hiding, plus no bento-card on drawer slots
	const drawerCardReset = css.match(/^#zora-mod-cfg-drawer\s+\.zora-mod-drawer-card\s*\{([^}]*)\}/m);
	assert.ok(drawerCardReset && /box-shadow:\s*none/.test(drawerCardReset[1]) && /border-radius:\s*0/.test(drawerCardReset[1]), '#zora-mod-cfg-drawer .zora-mod-drawer-card must reset box-shadow and border-radius');
	assert.ok(/#zora-mod-cfg-drawer\s+\.zora-mod-drawer-card\s*>\s*\.card-head\s+\.card-title[\s\S]*?display:\s*none/.test(css), '#zora-mod-cfg-drawer .zora-mod-drawer-card must hide inner .card-title');
	assert.ok(modulesSrc.includes('<article class="zora-set-card zora-mod-drawer-card" id="zora-ad-set-card" hidden></article>'), '#zora-ad-set-card must not carry bento-card');
	assert.ok(modulesSrc.includes('<article class="zora-set-card zora-mod-drawer-card" id="zora-ext-mod-set-card" hidden></article>'), '#zora-ext-mod-set-card must not carry bento-card');
});

check('P6.42 Permanent invariant: every settings/<tab>.js method registered in settings.js TAB_METHODS + drawer error fallbacks', () => {
	const settingsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings.js'), 'utf8');
	const tabMatch = settingsSrc.match(/var\s+TAB_METHODS\s*=\s*(\{[\s\S]*?\n\});/);
	assert.ok(tabMatch, 'settings.js must define TAB_METHODS');
	const tabMethods = new Function('return (' + tabMatch[1] + ');')();

	for (const [tab, registered] of Object.entries(tabMethods)) {
		const tabPath = path.join(RESOURCES_DIR, 'zora/settings', tab + '.js');
		const tabSrc = fs.readFileSync(tabPath, 'utf8');
		const extIdx = tabSrc.lastIndexOf('return baseclass.extend({');
		assert.ok(extIdx >= 0, `settings/${tab}.js must export via return baseclass.extend({`);
		const body = tabSrc.slice(extIdx);
		const exportedMethods = [];
		for (const m of body.matchAll(/^\t([A-Za-z0-9_$]+)\s*:\s*function\s*\(/gm)) {
			exportedMethods.push(m[1]);
		}
		assert.ok(exportedMethods.length > 0, `settings/${tab}.js must define at least one method`);
		const missing = exportedMethods.filter((name) => !registered.includes(name));
		assert.deepEqual(missing, [], `settings.js TAB_METHODS.${tab} is missing lazy delegates for: ${missing.join(', ')}`);
	}

	const modulesSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings/modules.js'), 'utf8');
	assert.ok(
		modulesSrc.includes("throw new Error('Module UI missing openConfig: ' + reqPath);"),
		'_openApConfig must throw when lazy module lacks openConfig so drawer renders an error instead of skeleton'
	);
	const adOpenIdx = modulesSrc.indexOf('_openAutoDirectConfig: function()');
	const adPaintIdx = modulesSrc.indexOf('_paintAutoDirectConfigCard: function(', adOpenIdx);
	const adOpenSlice = (adOpenIdx >= 0 && adPaintIdx > adOpenIdx) ? modulesSrc.slice(adOpenIdx, adPaintIdx) : '';
	assert.ok(
		adOpenSlice.includes('.catch(function(err)') && adOpenSlice.includes('card.innerHTML = \'<div class="zora-empty">\''),
		'_openAutoDirectConfig must catch errors and render an error message instead of hanging on skeleton'
	);
});

check('P6.43 Centered SVG icon buttons, in-place QoS sig-pane patching, and unified smooth details selectors', () => {
	const timeSliceSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/overview/time_slice.js'), 'utf8');
	const uiControlsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/ui_controls.js'), 'utf8');
	const menuSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'menu-zora.js'), 'utf8');
	const inspAppsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/overview/inspector_apps.js'), 'utf8');
	const qosSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings/qos.js'), 'utf8');

	// 1. All 7 icon-only buttons render inline <svg viewBox="0 0 24 24"> instead of Unicode ←/→/−/+/× glyphs
	const prevBtnLine = timeSliceSrc.match(/id="zora-ts-prev"[^\n]+/);
	const nextBtnLine = timeSliceSrc.match(/id="zora-ts-next"[^\n]+/);
	assert.ok(prevBtnLine && prevBtnLine[0].includes('<svg ') && !prevBtnLine[0].includes('>←<'), '#zora-ts-prev must render inline <svg> instead of ←');
	assert.ok(nextBtnLine && nextBtnLine[0].includes('<svg ') && !nextBtnLine[0].includes('>→<'), '#zora-ts-next must render inline <svg> instead of →');

	const decBtnLine = uiControlsSrc.match(/data-st-dir="-1"[^\n]+/);
	const incBtnLine = uiControlsSrc.match(/data-st-dir="1"[^\n]+/);
	assert.ok(decBtnLine && decBtnLine[0].includes('<svg ') && !decBtnLine[0].includes('>−<'), '.zora-stepper-btn[data-st-dir="-1"] must render inline <svg> instead of −');
	assert.ok(incBtnLine && incBtnLine[0].includes('<svg ') && !incBtnLine[0].includes('>+<'), '.zora-stepper-btn[data-st-dir="1"] must render inline <svg> instead of +');

	const cselectClearLine = menuSrc.match(/zora-cselect-search-clear[^\n]+/);
	assert.ok(cselectClearLine && cselectClearLine[0].includes('<svg ') && !cselectClearLine[0].includes('&times;'), '.zora-cselect-search-clear must render inline <svg> instead of &times;');

	const toastIdx = menuSrc.indexOf("class': 'zora-toast-x'");
	const toastSlice = toastIdx >= 0 ? menuSrc.slice(toastIdx, toastIdx + 320) : '';
	assert.ok(toastSlice.includes('closeBtn.innerHTML = \'<svg ') && !toastSlice.includes("'×'"), '.zora-toast-x must render inline <svg> via innerHTML instead of ×');

	const scopeCloseLine = inspAppsSrc.match(/zora-da-scope-close[^\n]+/);
	assert.ok(scopeCloseLine && scopeCloseLine[0].includes('<svg ') && !scopeCloseLine[0].includes('>×<'), '.zora-da-scope-close must render inline <svg> instead of ×');

	// 2. qos.js patches [data-sig-pane-body] in-place without unmounting .zora-sig-pane-head
	const patchIdx = qosSrc.indexOf('var patchSigDetailPaneBody = function(');
	const renderIdx = qosSrc.indexOf('var renderSigDetailPane = function(', patchIdx);
	const patchSlice = (patchIdx >= 0 && renderIdx > patchIdx) ? qosSrc.slice(patchIdx, renderIdx) : '';
	assert.ok(
		patchSlice.includes("sigDetailPaneEl.querySelector('[data-sig-pane-body]')") &&
		patchSlice.includes('bodyEl.innerHTML = buildSigPaneBodyHtml(') &&
		!patchSlice.includes('sigDetailPaneEl.innerHTML'),
		'qos.js patchSigDetailPaneBody must patch [data-sig-pane-body] in-place without replacing sigDetailPaneEl or unmounting .zora-sig-pane-head'
	);
	const renderEnd = qosSrc.indexOf('var ensureSigLoaded = function(', renderIdx);
	const renderSlice = (renderIdx >= 0 && renderEnd > renderIdx) ? qosSrc.slice(renderIdx, renderEnd) : '';
	assert.ok(
		renderSlice.includes("var existingBody = sigDetailPaneEl.querySelector('[data-sig-pane-body]')") &&
		renderSlice.includes('patchSigDetailPaneBody(appObj)') &&
		renderSlice.includes('<div class="zora-sig-pane-head">') &&
		renderSlice.includes('data-sig-pane-body="1"'),
		'qos.js renderSigDetailPane must reuse mounted .zora-sig-pane-head and delegate updates to patchSigDetailPaneBody'
	);

	// 3. menu-zora.js DET_SEL includes zora-mod-perms-fold and zora-insp-id-fold
	const detSelLine = menuSrc.match(/var\s+DET_SEL\s*=\s*[^\n]+/);
	assert.ok(
		detSelLine && detSelLine[0].includes('details.zora-mod-perms-fold') && detSelLine[0].includes('details.zora-insp-id-fold'),
		'menu-zora.js DET_SEL must include details.zora-mod-perms-fold and details.zora-insp-id-fold'
	);
});

check('P6.44 Trend Drawer pure helpers, close/cal/race/filter contracts, and CSS/settings polish invariants', () => {
	const tdSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/overview/trend_drawer.js'), 'utf8');
	const uiCtrlSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/ui_controls.js'), 'utf8');
	const css = fs.readFileSync(CASCADE_CSS_PATH, 'utf8');
	const modulesSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings/modules.js'), 'utf8');

	// 1) Execute trend_drawer.js pure helpers in VM sandbox
	const appStatsCalls = [];
	const sb = createLuciSandbox({
		rpcHandlers: {
			appstats: (range, start, end) => {
				appStatsCalls.push({ range, start, end });
				return { success: true, apps: [] };
			}
		}
	});
	const { locals } = sb.load('zora.overview.trend_drawer', [
		'normalizeCustomBound',
		'hasCustomHourBounds',
		'ledgerRangeOf',
		'appStatsCallFor',
		'rangeTitle'
	]);
	const { normalizeCustomBound, hasCustomHourBounds, ledgerRangeOf, appStatsCallFor, rangeTitle } = locals;
	assert.equal(typeof normalizeCustomBound, 'function', 'normalizeCustomBound must be exposed');
	assert.equal(typeof hasCustomHourBounds, 'function', 'hasCustomHourBounds must be exposed');
	assert.equal(typeof ledgerRangeOf, 'function', 'ledgerRangeOf must be exposed');
	assert.equal(typeof appStatsCallFor, 'function', 'appStatsCallFor must be exposed');
	assert.equal(typeof rangeTitle, 'function', 'rangeTitle must be exposed');

	// normalizeCustomBound: valid dates/hours & rejection of impossible dates/hours
	assert.equal(normalizeCustomBound('2026-04-01'), '2026-04-01');
	assert.equal(normalizeCustomBound('  2026-04-01   09  '), '2026-04-01 09');
	assert.equal(normalizeCustomBound('2026-02-28 23'), '2026-02-28 23');
	assert.equal(normalizeCustomBound('2024-02-29 00'), '2024-02-29 00');
	assert.equal(normalizeCustomBound('2026-02-30'), '', 'impossible Feb 30 must be rejected');
	assert.equal(normalizeCustomBound('2026-13-01'), '', 'month 13 must be rejected');
	assert.equal(normalizeCustomBound('2026-04-01 25'), '', 'hour 25 must be rejected');
	assert.equal(normalizeCustomBound(''), '', 'empty bound must be rejected');
	assert.equal(normalizeCustomBound(null), '', 'null bound must be rejected');

	// hasCustomHourBounds
	assert.equal(hasCustomHourBounds({ kind: 'range', range: 'custom', cs: '2026-04-01 08', ce: '2026-04-01 18' }), true);
	assert.equal(hasCustomHourBounds({ kind: 'range', range: 'custom', cs: '2026-04-01 08', ce: '2026-04-02' }), true);
	assert.equal(hasCustomHourBounds({ kind: 'range', range: 'custom', cs: '2026-04-01', ce: '2026-04-02 20' }), true);
	assert.equal(hasCustomHourBounds({ kind: 'range', range: 'custom', cs: '2026-04-01', ce: '2026-04-02' }), false);
	assert.equal(hasCustomHourBounds({ kind: 'range', range: 'today', cs: '2026-04-01 08', ce: '2026-04-01 18' }), false);
	assert.equal(hasCustomHourBounds({ kind: 'bar', range: 'custom', cs: '2026-04-01 08', ce: '2026-04-01 18' }), false);
	assert.equal(hasCustomHourBounds(null), false);

	// ledgerRangeOf
	assert.equal(ledgerRangeOf({ kind: 'range', range: 'all' }), 'total');
	assert.equal(ledgerRangeOf({ kind: 'range', range: 'this_week' }), 'this_week');
	assert.equal(ledgerRangeOf({ kind: 'range', range: '30d' }), '30d');
	assert.equal(ledgerRangeOf({ kind: 'range', range: 'week' }), '7d');
	assert.equal(ledgerRangeOf({ kind: 'range', range: 'custom', cs: '2026-04-05', ce: '2026-04-05' }), '2026-04-05');
	assert.equal(ledgerRangeOf({ kind: 'range', range: 'custom', cs: '2026-04-01 08', ce: '2026-04-05 18' }), '2026-04-01..2026-04-05');
	assert.equal(ledgerRangeOf({ kind: 'range', range: 'custom', cs: '2026-04-09', ce: '2026-04-03' }), '2026-04-03..2026-04-09', 'reversed custom dates must be normalized');
	assert.equal(ledgerRangeOf({ kind: 'range', range: 'custom', cs: '2026-02-30', ce: '2026-04-05' }), 'today', 'invalid custom bound must fall back to today, never total');
	assert.equal(ledgerRangeOf({ kind: 'range', range: 'custom', cs: '', ce: '' }), 'today', 'empty custom bounds must fall back to today, never total');
	assert.equal(ledgerRangeOf({ kind: 'bar', key: '2026-04-05 14' }), '2026-04-05');
	assert.equal(ledgerRangeOf({ kind: 'bar', key: '2026-04-05' }), '2026-04-05');

	// appStatsCallFor
	appStatsCalls.length = 0;
	appStatsCallFor({ kind: 'range', range: 'all' });
	appStatsCallFor({ kind: 'range', range: 'this_week' });
	appStatsCallFor({ kind: 'range', range: '30d' });
	appStatsCallFor({ kind: 'range', range: 'custom', cs: '2026-04-01 08', ce: '2026-04-02 20' });
	appStatsCallFor({ kind: 'range', range: 'custom', cs: '2026-04-03 18', ce: '2026-04-01 06' });
	appStatsCallFor({ kind: 'range', range: 'custom', cs: '2026-02-30', ce: '2026-04-01' });
	appStatsCallFor({ kind: 'range', range: 'custom', cs: '', ce: '' });
	assert.deepEqual(appStatsCalls.map((c) => [c.range, c.start, c.end]), [
		['all', undefined, undefined],
		['this_week', undefined, undefined],
		['30d', undefined, undefined],
		['custom', '2026-04-01 08', '2026-04-02 20'],
		['custom', '2026-04-01 06', '2026-04-03 18'],
		['today', undefined, undefined],
		['today', undefined, undefined]
	], 'appStatsCallFor must pass presets, normalized custom hour bounds, and safe today fallback');

	// rangeTitle
	assert.equal(rangeTitle('custom', '2026-04-01 08', '2026-04-01 18'), '2026-04-01 08 ~ 2026-04-01 18');
	assert.ok(rangeTitle('all').length > 0 && rangeTitle('this_week').length > 0 && rangeTitle('30d').length > 0 && rangeTitle('unknown').length > 0);

	// 2) Structural/contract assertions on trend_drawer.js & ui_controls.js
	const bindStaticStart = tdSrc.indexOf('var bindStaticEvents = function()');
	const bindStaticEnd = tdSrc.indexOf('var langKey =', bindStaticStart);
	assert.ok(bindStaticStart > 0 && bindStaticEnd > bindStaticStart, 'bindStaticEvents block must exist');
	const bindStaticSlice = tdSrc.slice(bindStaticStart, bindStaticEnd);
	assert.ok(
		bindStaticSlice.includes("if (target.closest('#zora-td-close'))") &&
		bindStaticSlice.includes('self.closeTrendDrawer(true)') &&
		!/byId\(['"]zora-td-close['"]\)\s*\.addEventListener/.test(tdSrc),
		'#zora-td-close must be handled via delegated click handler without one-shot addEventListener'
	);

	const toggleCalStart = tdSrc.indexOf('var toggleCalBox = function(forceOpen)');
	const toggleCalEnd = tdSrc.indexOf('var bindStaticEvents = function()', toggleCalStart);
	const toggleCalSlice = (toggleCalStart > 0 && toggleCalEnd > toggleCalStart) ? tdSrc.slice(toggleCalStart, toggleCalEnd) : '';
	assert.ok(
		toggleCalSlice.includes("if (!nextOpen)") &&
		toggleCalSlice.includes("if (typeof calHost._zoraCalDestroy === 'function') calHost._zoraCalDestroy();"),
		'toggleCalBox(false) must invoke _zoraCalDestroy()'
	);
	const closeDrawerStart = tdSrc.indexOf('closeTrendDrawer: function(alsoCloseScrim)');
	const closeDrawerSlice = closeDrawerStart > 0 ? tdSrc.slice(closeDrawerStart) : '';
	assert.ok(
		closeDrawerSlice.includes("if (calHost && typeof calHost._zoraCalDestroy === 'function') calHost._zoraCalDestroy();"),
		'closeTrendDrawer() must invoke _zoraCalDestroy()'
	);

	const renderListStart = tdSrc.indexOf('_renderTrendDrawerList: function(resetScroll)');
	const renderListEnd = tdSrc.indexOf('closeTrendDrawer: function(', renderListStart);
	const renderListSlice = (renderListStart > 0 && renderListEnd > renderListStart) ? tdSrc.slice(renderListStart, renderListEnd) : '';
	assert.ok(
		renderListSlice.includes('if (!listEl || !comp || !data || data.loading) return;'),
		'_renderTrendDrawerList must guard on data.loading'
	);
	const pUnavailIdx = renderListSlice.indexOf('if (pRes.available === false)');
	const pUnavailSlice = pUnavailIdx > 0 ? renderListSlice.slice(pUnavailIdx, pUnavailIdx + 360) : '';
	assert.ok(
		pUnavailSlice.includes("listEl.style.opacity = '';"),
		'pRes.available === false branch must reset listEl.style.opacity'
	);
	assert.ok(
		renderListSlice.includes('hasCustomHourBounds(data.scope)') &&
		renderListSlice.includes('<div class="ztd-note">') &&
		renderListSlice.includes('hour bounds ignored'),
		'Proxy tab must render honest daily-only .ztd-note when hasCustomHourBounds(data.scope)'
	);
	assert.ok(
		tdSrc.includes('devSumDirect: devSumDirect') &&
		tdSrc.includes('devSumProxy: devSumProxy') &&
		renderListSlice.includes('comp.devSumProxy > 0 ? comp.devSumProxy : comp.sumProxy') &&
		renderListSlice.includes('comp.devSumDirect > 0 ? comp.devSumDirect : comp.sumDirect') &&
		tdSrc.includes("'data-td-sort': o[0], hidden: o[0] === 'proxy' && !honkOn") &&
		tdSrc.includes("if (sk === 'proxy') b.hidden = !honkOn;") &&
		renderListSlice.includes("var fallbackSeg = honkOn ? '<span class=\"seg-pd\" style=\"width:100%\"></span>' : '<span class=\"seg-dd\" style=\"width:100%\"></span>';"),
		'trend_drawer.js must use devSumProxy/devSumDirect, hide [data-td-sort="proxy"] when !honkOn, and use .seg-dd fallback on apps when !honkOn'
	);

	assert.ok(
		/if\s*\(state\.startYmd\s*&&\s*state\.endYmd\s*&&\s*state\.startYmd\s*>\s*state\.endYmd\)\s*\{[\s\S]{0,180}state\.startHour\s*=\s*state\.endHour;\s*state\.endHour\s*=\s*th;/.test(uiCtrlSrc) &&
		/if\s*\(state\.startYmd\s*&&\s*state\.startYmd\s*===\s*state\.endYmd\s*&&\s*state\.startHour\s*>\s*state\.endHour\)\s*\{[\s\S]{0,140}state\.startHour\s*=\s*state\.endHour;\s*state\.endHour\s*=\s*sh;/.test(uiCtrlSrc) &&
		/if\s*\(sY\s*===\s*eY\s*&&\s*sHr\s*>\s*eHr\)\s*\{[\s\S]{0,100}sHr\s*=\s*eHr;\s*eHr\s*=\s*hx;/.test(uiCtrlSrc),
		'ui_controls.js must swap startHour/endHour when startYmd > endYmd and clamp same-day startHour > endHour'
	);

	// 3) Structural assertions on CSS/settings fixes
	const tdContentRule = css.match(/^\.zora-td-content\s*\{([^}]*)\}/m);
	assert.ok(
		tdContentRule && /overflow-y:\s*auto/.test(tdContentRule[1]) && /overflow-x:\s*hidden/.test(tdContentRule[1]),
		'.zora-td-content must scroll vertically (overflow-y: auto) with overflow-x: hidden'
	);
	assert.ok(
		/@media \(pointer: coarse\)\s*\{[\s\S]*?\.zora-evlog-toolbar\s*>\s*\.seg-control[\s\S]*?\.zora-dg-compact-field\s+\.seg-control[\s\S]*?\.zora-sch-mode-seg\.seg-control\s*\{[^}]*height:\s*auto/.test(css),
		'@media (pointer: coarse) must allow fixed-height .seg-control tracks to expand via height: auto'
	);
	assert.ok(
		/^\.zora-stepper:focus-within\s*\{[^}]*border-color:\s*var\(--accent\)[^}]*box-shadow:/m.test(css) &&
		css.includes('#maincontent input:not(.zora-bare-input):not(.cmd-input):not(.zora-menu-filter-input):not(.zora-stepper-inp):not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not(:where(.oc *)):focus') &&
		css.includes('#maincontent input[type="number"]:not(.zora-input):not(.zora-stepper-inp):not(:where(.oc *))') &&
		css.includes('.modal input[type="number"]:not(.zora-stepper-inp):not(:where(.oc *))'),
		'cascade.css must define .zora-stepper:focus-within and exclude .zora-stepper-inp from generic input/focus rules'
	);

	const uiModCalls = modulesSrc.match(/\bmoduleUiModule\([A-Za-z0-9_$]+\)/g) || [];
	// 1 definition + call sites >= 6 matches
	assert.ok(uiModCalls.length >= 6, 'modules.js must define moduleUiModule and use it across all call sites');
	assert.ok(
		modulesSrc.includes("querySelector('details.zora-cat-legacy-details')") &&
		modulesSrc.includes("findCatEl(ctrl, 'zora-cat-url')") &&
		modulesSrc.includes('if (legDet2 && legacyOpen) legDet2.open = true;') &&
		modulesSrc.includes('if (legUrlEl2 && hasLegacyUrl) legUrlEl2.value = draftLegacyUrl;'),
		'modules.js patchCatalogSourcesPanel must preserve zora-cat-legacy-details open state and #zora-cat-url draft'
	);
});

check('P6.45 Smooth details collapse without snap-back and unclipped Device Inspector active-flow app pills', () => {
	const menuSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'menu-zora.js'), 'utf8');
	const cssSrc = fs.readFileSync(CASCADE_CSS_PATH, 'utf8');

	const closeIdx = menuSrc.indexOf('var closeAnim = det.animate(');
	assert.ok(closeIdx > 0, 'closeAnim missing in menu-zora.js');
	const closeSlice = menuSrc.slice(closeIdx, closeIdx + 1200);
	assert.ok(closeSlice.includes("{ duration: 290, easing: EASE, fill: 'forwards' }"), 'closeAnim and closeBodies must use fill: forwards to prevent 1-frame snap-back');
	const openFalseIdx = closeSlice.indexOf('det.open = false;');
	const cancelIdx = closeSlice.indexOf('cancelAnims(det);');
	assert.ok(openFalseIdx > 0 && cancelIdx > openFalseIdx, 'closeAnim.onfinish must call cancelAnims(det) after det.open = false');

	assert.ok(
		cssSrc.includes('.zora-ts-app[open]:not(.is-closing), .zora-ts-app-dev[open]:not(.is-closing)'),
		'Time-Slice open styling must exclude .is-closing so collapse transitions cleanly'
	);
	assert.ok(
		!/\.zora-ts-app\[open\]\s*>\s*summary\s*[,{]/.test(cssSrc),
		'Time-Slice summary padding must stay constant between closed and open to prevent horizontal jump on collapse'
	);

	const zTagAppLine = cssSrc.match(/^\.z-tag\.is-app\s*\{[^\n]+/m);
	const daLivePillLine = cssSrc.match(/^\.zora-da-live-pill[^{]*\{[^\n]+/m);
	const dfLine2 = cssSrc.match(/^\.zora-df-line2\s*\{[^\n]+/m);
	assert.ok(zTagAppLine && zTagAppLine[0].includes('padding: 0 7.5px 0 4px') && zTagAppLine[0].includes('max-width: 152px'), '.z-tag.is-app must define unified static app tag padding & max-width');
	assert.ok(!/^\.zora-df-app\s*\{/m.test(cssSrc), '.zora-df-app ghost-pill chrome must be removed in favor of .z-tag.is-app');
	assert.ok(daLivePillLine && daLivePillLine[0].includes('height: var(--ctrl-h-xs)') && daLivePillLine[0].includes('padding: 0 9px 0 5px'), '.zora-da-live-pill must use 24px (--ctrl-h-xs) clickable ghost button geometry');
	assert.ok(dfLine2 && dfLine2[0].includes('overflow: visible'), '.zora-df-line2 must not vertically clip tags or metadata');
});

check('P6.46 Strict SI (1000/GB) vs IEC (1024/GiB) byte-unit preference across formatters and Settings UI', () => {
	const prevUnit = zrpc.getByteUnitMode();
	try {
		zrpc.setByteUnitMode('si', true);
		assert.equal(zrpc.getByteUnitMode(), 'si');
		assert.equal(zrpc.fmtBytes(1000), '1.0 KB');
		assert.equal(zrpc.fmtBytes(13348016226), '13.3 GB');
		assert.equal(zrpc.fmtBytes(1e15), '1.0 PB');
		assert.equal(zrpc.fmtBytes(1e18), '1.0 EB');
		assert.equal(zrpc.fmtRate(1500), '1.5 KB/s');
		assert.equal(zrpc.fmtRate(2500000), '2.50 MB/s');
		assert.equal(zrpc.fmtRate(1.5e9), '1.50 GB/s');

		zrpc.setByteUnitMode('iec', true);
		assert.equal(zrpc.getByteUnitMode(), 'iec');
		assert.equal(zrpc.fmtBytes(1000), '1000 B');
		assert.equal(zrpc.fmtBytes(1024), '1.0 KiB');
		assert.equal(zrpc.fmtBytes(13348016226), '12.4 GiB');
		assert.equal(zrpc.fmtBytes(1024 ** 5), '1.0 PiB');
		assert.equal(zrpc.fmtBytes(1024 ** 6), '1.0 EiB');
		assert.equal(zrpc.fmtRate(1024), '1.0 KiB/s');
		assert.equal(zrpc.fmtRate(1048576), '1.00 MiB/s');
		assert.equal(zrpc.fmtRate(1024 ** 3), '1.00 GiB/s');
	} finally {
		zrpc.setByteUnitMode(prevUnit, true);
	}

	const appSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings/appearance.js'), 'utf8');
	const fmtSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/overview/format.js'), 'utf8');
	const lcSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/live_chart.js'), 'utf8');
	const cfgRs = fs.readFileSync(path.join(REPO_ROOT, 'zorad/crates/zora-core/src/rpc_write_config.rs'), 'utf8');
	assert.ok(appSrc.includes('data-set-byte-unit') && appSrc.includes("zi18n.t('unit.label')"), 'appearance.js must expose SI/IEC byte-unit segmented control');
	assert.ok(fmtSrc.includes("['B', 'Ki', 'Mi', 'Gi', 'Ti', 'Pi', 'Ei']") && fmtSrc.includes("['B', 'K', 'M', 'G', 'T', 'P', 'E']"), 'overview/format.js fmtBytesCompact must distinguish SI and IEC suffixes up to EB/EiB');
	assert.ok(lcSrc.includes('zora:byte-unit-changed') && lcSrc.includes("iec ? 'Gi' : 'G'"), 'live_chart.js must honor IEC/SI unit switches and repaint live');
	assert.ok(cfgRs.includes('"byte_unit"') && cfgRs.includes('matches!(s, "si" | "iec")'), 'rpc_write_config.rs must whitelist and validate byte_unit in prefsset');
});

check('P6.47 QoS card/banner scoping, App Signatures & IP Blocklist Feeds jumps, and transparent compact dep guides', () => {
	const qosSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings/qos.js'), 'utf8');
	const guardSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings/guard.js'), 'utf8');
	const cssSrc = fs.readFileSync(CASCADE_CSS_PATH, 'utf8');

	// 1. QoS tab renders App Signatures ABOVE QoSmate dep banner, and QoSmate banner ABOVE merged Custom DSCP Rules
	const gridIdx = qosSrc.indexOf("this.bodyEl.innerHTML = '<div class=\"zora-settings-grid\">'");
	assert.ok(gridIdx > 0, 'qos.js settings grid missing');
	const gridSlice = qosSrc.slice(gridIdx, gridIdx + 1800);
	const sigIdx = gridSlice.indexOf("id: 'zora-sig-mgr-card'");
	const depIdx = gridSlice.indexOf('(qosDepHtml ?');
	const gameIdx = gridSlice.indexOf("L('自定义 DSCP 规则', 'Custom DSCP Rules')");
	assert.ok(sigIdx > 0 && depIdx > sigIdx && gameIdx > depIdx, 'QoS layout must place App Signatures above QoSmate dep banner and banner above Custom DSCP Rules');
	assert.ok(
		qosSrc.includes("id: 'zora-sig-goto-feeds'") &&
		qosSrc.includes("'data-sig-goto-feeds': '1'") &&
		qosSrc.includes("onClick('zora-sig-goto-feeds', function() { self.switchSection('feeds'); })"),
		'App Signatures must expose Feeds jump in header and empty state'
	);

	// 2. Guard IP Blocklist also links to Feeds like DNS Protection
	assert.ok(
		guardSrc.includes("id: 'zora-g-ip-goto-feeds'") &&
		guardSrc.includes("onClick('zora-g-ip-goto-feeds', function() { self.switchSection('feeds'); })"),
		'Guard IP Blocklist must expose Feeds jump button'
	);

	// 3. Compact dependency guides (e.g. DNS learning unavailable) never inherit warn/amber/brown background
	assert.ok(
		cssSrc.includes('.zora-dep-guide:not(.is-compact).is-stopped, .zora-dep-guide:not(.is-compact).is-readonly') &&
		cssSrc.includes(':where(html[data-zora-mode="dark"], html[data-darkmode="true"]) .zora-dep-guide:not(.is-compact).is-stopped') &&
		cssSrc.includes(':where(html[data-zora-mode="dark"], html[data-darkmode="true"]) .zora-dep-guide:not(.is-compact).is-readonly'),
		'Dark/light .is-stopped/.is-readonly warn tint must exclude .is-compact guides'
	);
});

check('P6.48 LuCI ucode shell & cold-boot hardening (boardinfo null-guard, L guard, coreUnavailable retry, standalone single auth pre-check)', () => {
	const headerUt = fs.readFileSync(path.join(REPO_ROOT, 'luci-theme-zora/ucode/template/themes/zora/header.ut'), 'utf8');
	const footerUt = fs.readFileSync(path.join(REPO_ROOT, 'luci-theme-zora/ucode/template/themes/zora/footer.ut'), 'utf8');
	const sysauthUt = fs.readFileSync(path.join(REPO_ROOT, 'luci-theme-zora/ucode/template/themes/zora/sysauth.ut'), 'utf8');
	const ovSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'view/zora/overview.js'), 'utf8');
	const shimSrc = fs.readFileSync(path.join(REPO_ROOT, 'luci-theme-zora/htdocs/luci-static/zora/standalone-shim.js'), 'utf8');
	const panelHtml = fs.readFileSync(path.join(REPO_ROOT, 'luci-theme-zora/htdocs/zora-panel.html'), 'utf8');

	assert.ok(headerUt.includes("const boardinfo = ubus.call('system', 'board') ?? {};"), 'header.ut must null-guard ubus system.board');
	assert.ok(headerUt.includes('ctx.dispatch_path ?? ctx.request_path ?? []'), 'header.ut must null-guard dispatch_path/request_path');
	assert.ok(headerUt.includes('style="{{ entityencode(wp_inline_style, true) }}"'), 'header.ut must entityencode wp_inline_style');
	assert.ok(headerUt.includes('var lsGet = function(k)'), 'header.ut must isolate localStorage throws so OS dark mode still applies');
	assert.ok(footerUt.includes("typeof L !== 'undefined' && L.require"), 'footer.ut must guard L.require on LuCI error pages');
	assert.ok(sysauthUt.includes("entityencode('' + field.value, true)") && sysauthUt.includes('unlockTimer = setTimeout(unlockBtn, 12000)'), 'sysauth.ut must stringify auth field values and auto-unlock login submit');
	assert.ok(ovSrc.includes('coreUnavailable: false') && ovSrc.includes('if (hasZoraCore()) self.coreUnavailable = true;') && ovSrc.includes('Zora Backend Starting / Unavailable'), 'overview.js must distinguish cold-boot backend restart from theme-only mode');
	assert.ok(shimSrc.includes("fetch(node.endpoint + '/api/v1/rpc/capabilities'") && shimSrc.includes('Single pre-boot auth/connectivity check'), 'standalone-shim.js must pre-check auth once before firing parallel dashboard RPCs');
	assert.ok(panelHtml.includes('var lsGet = function(k)') && /cascade\.css\?v=\d+\.\d+\.\d+/.test(panelHtml) && /standalone-shim\.js\?v=\d+\.\d+\.\d+/.test(panelHtml), 'zora-panel.html must isolate localStorage and cache-bust CSS/JS assets');
});

check('P6.49 Capability re-probe on focus/visibility & Re-detect actions in dependency banners, Widget Library, QoS, and System Doctor', () => {
	const ovSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'view/zora/overview.js'), 'utf8');
	const bentoSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/overview/bento.js'), 'utf8');
	const qosSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings/qos.js'), 'utf8');
	const sysSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings/system.js'), 'utf8');

	// 1) widgets.js renderDepGuideHtml runtime verification in VM sandbox
	const sb = createLuciSandbox();
	const sbI18n = sb.load('zora.i18n');
	const sbWidgets = sb.load('zora.widgets');
	sbI18n.setLang('en', true);

	const qosMissingHtml = sbWidgets.renderDepGuideHtml('qosmate', { qosmate: false, deps: { qosmate: { status: 'missing' } } }, { reprobeId: 'zora-q-reprobe-qos' });
	assert.ok(qosMissingHtml.includes('data-zora-reprobe="1"') && qosMissingHtml.includes('id="zora-q-reprobe-qos"') && qosMissingHtml.includes('Re-detect'), 'missing dep guide must emit data-zora-reprobe="1" with optional reprobeId');

	const qosStoppedHtml = sbWidgets.renderDepGuideHtml('qosmate', { qosmate: false, deps: { qosmate: { status: 'stopped' } } }, { compact: true });
	assert.ok(qosStoppedHtml.includes('data-zora-reprobe="1"') && !qosStoppedHtml.includes('id="zora-q-reprobe-qos"'), 'stopped compact dep guide must emit data-zora-reprobe="1" without unsolicited id');

	const proxyMissingNoCmd = sbWidgets.renderDepGuideHtml('proxy', { proxy_active: false, proxy_installed: false, deps: { proxy: { status: 'missing' } } });
	assert.ok(proxyMissingNoCmd.includes('data-zora-reprobe="1"') && proxyMissingNoCmd.includes('zora-dep-act-row'), 'missing dep without shell cmd must still render standalone Re-detect action row');

	const geoipMissing = sbWidgets.renderDepGuideHtml('geoip', { deps: { geoip: { status: 'missing' } } });
	assert.ok(geoipMissing.includes('data-zora-reprobe="1"') && geoipMissing.includes('data-dep-goto="feeds"'), 'missing geoip guide must include both Feeds jump and Re-detect button');

	const qosRunningHtml = sbWidgets.renderDepGuideHtml('qosmate', { qosmate: true, deps: { qosmate: { status: 'running' } } }, { hideWhenRunning: false, reprobeId: 'zora-q-reprobe-qos' });
	assert.ok(!qosRunningHtml.includes('data-zora-reprobe="1"') && !qosRunningHtml.includes('id="zora-q-reprobe-qos"'), 'running dep guide must omit data-zora-reprobe');

	const adReadonlyHtml = sbWidgets.renderDepGuideHtml('autodirect', {
		proxy_active: true,
		proxy_engine: 'mihomo',
		deps: { autodirect: { status: 'readonly', writable: false, mounted: true, reason: 'read_only_mode' } }
	});
	assert.ok(!adReadonlyHtml.includes('data-zora-reprobe="1"'), 'readonly dep guide must omit data-zora-reprobe');

	// 2) overview.js capabilitySig behavior + reprobeCapabilities contracts
	const capSigMatch = ovSrc.match(/function capabilitySig\(cap\)\s*\{[\s\S]*?\n\}/);
	assert.ok(capSigMatch, 'overview.js must define capabilitySig(cap)');
	const capSigFn = vm.runInNewContext('(' + capSigMatch[0] + ')');
	assert.equal(capSigFn(null), capSigFn({}), 'capabilitySig must normalize null and empty objects identically');
	const sigA = capSigFn({ proxy_engine: 'honk', proxy_active: true, qosmate: false, wghome: false, deps: { qosmate: { status: 'missing' } } });
	const sigB = capSigFn({ proxy_engine: 'honk', proxy_active: true, qosmate: true, wghome: false, deps: { qosmate: { status: 'running' } } });
	assert.notEqual(sigA, sigB, 'capabilitySig must detect qosmate status transitions');
	assert.equal(
		capSigFn({ wghome: true }),
		capSigFn({ wg_home: true }),
		'capabilitySig must treat wghome and wg_home aliases identically'
	);

	assert.ok(
		ovSrc.includes('_lastCapReprobeTs: 0, _capReprobeInFlight: null') &&
		ovSrc.includes('reprobeCapabilities: function(opts)') &&
		ovSrc.includes('if (this._capReprobeInFlight) return this._capReprobeInFlight;') &&
		ovSrc.includes('if (!force && this._lastCapReprobeTs && (now - this._lastCapReprobeTs) < 3000)') &&
		ovSrc.includes('self._capReprobeInFlight = null;'),
		'overview.js reprobeCapabilities must implement 3000ms throttle and _capReprobeInFlight dedupe'
	);
	assert.ok(
		ovSrc.includes("var wdgDrawer = self.widgetDrawerEl || dom.byId('zora-widget-drawer');") &&
		ovSrc.includes("wdgDrawer.classList.contains('is-open') && typeof self.renderWidgetDrawerList === 'function'") &&
		ovSrc.includes('self.renderWidgetDrawerList();'),
		'overview.js reprobeCapabilities must live-refresh open #zora-widget-drawer'
	);
	assert.ok(
		ovSrc.includes('var AFFECTED = { qos: 1, wg: 1, system: 1, appearance: 1, modules: 1 };') &&
		ovSrc.includes("typeof self.settingsCtrl.hasDirtyChanges === 'function' && self.settingsCtrl.hasDirtyChanges()") &&
		ovSrc.includes('if ((changed || force) && self.surface === \'settings\' && self.settingsCtrl && AFFECTED[sec] && !dirty)') &&
		ovSrc.includes('self.settingsCtrl.renderSection(sec, true);'),
		'overview.js Settings re-probe must guard active section re-render behind !hasDirtyChanges()'
	);
	assert.ok(
		ovSrc.includes("document.addEventListener('visibilitychange', this._onVisibilityChange, evSig);") &&
		ovSrc.includes("window.addEventListener('focus', this._onWindowFocus, evSig);") &&
		ovSrc.includes("document.addEventListener('click', this._onDepReprobeClick, evSig);") &&
		ovSrc.includes("ev.target.closest('[data-zora-reprobe]')") &&
		ovSrc.includes('self._evAbort.abort();'),
		'overview.js must register visibilitychange, focus, and [data-zora-reprobe] listeners with AbortController signal and abort in teardown()'
	);

	// 3) bento.js, qos.js, and system.js integration contracts
	assert.ok(
		bentoSrc.includes("'id': 'zora-wdg-reprobe'") && bentoSrc.includes("'data-zora-reprobe': '1'"),
		'bento.js Widget Library header must expose #zora-wdg-reprobe with data-zora-reprobe="1"'
	);
	assert.ok(
		qosSrc.includes("reprobeId: 'zora-q-reprobe-qos'") &&
		qosSrc.includes('id="zora-q-dep-banner"') &&
		qosSrc.includes("var qosReprobeBtn = gEl('zora-q-reprobe-qos');") &&
		qosSrc.includes('safeCall(zrpc.callCapabilities())') &&
		qosSrc.includes('if (!dirty) self.renderQos(true);') &&
		qosSrc.includes("var banner = gEl('zora-q-dep-banner');"),
		'qos.js must wire #zora-q-reprobe-qos with dirty-safe refresh or #zora-q-dep-banner removal'
	);
	assert.ok(
		sysSrc.includes("var capJob = (typeof zrpc.callCapabilities === 'function') ? safeCall(zrpc.callCapabilities()) : Promise.resolve(null);") &&
		sysSrc.includes('Promise.all([zrpc.callDoctor(), capJob])') &&
		sysSrc.includes('ov.capabilities = cap;') &&
		sysSrc.includes("typeof ov._applyLiveCapabilities === 'function'"),
		'system.js refreshDoctorStatus must refresh capabilities alongside doctor'
	);
});

check('P6.50 Honk-vs-OpenClash UI parity: dynamic labels, proxy start commands, non-Honk route menu, no stale tcpdump hints, QoS DSCP disclaimer', () => {
	const ovSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'view/zora/overview.js'), 'utf8');
	const pmSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/proxy_map.js'), 'utf8');
	const widgetsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/widgets.js'), 'utf8');
	const i18nSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/i18n.js'), 'utf8');
	const qosSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings/qos.js'), 'utf8');

	// 1) overview.js Gateway summarizeOrbServices derives proxy label dynamically (no hardcoded 5-item svcDefs or lbl: 'Honk')
	assert.ok(
		ovSrc.includes('function summarizeOrbServices(svcs, capProxyLbl)') &&
		ovSrc.includes("var proxyFallback = String(capProxyLbl || '').trim() || Ltxt('代理', 'Proxy');") &&
		!ovSrc.includes('var svcDefs =') &&
		!ovSrc.includes("lbl: 'Honk'"),
		'overview.js Gateway summarizeOrbServices must derive proxy label dynamically without hardcoded svcDefs or lbl: Honk'
	);

	// 2) proxy_map.js & widgets.js avoid hardcoded 'Honk' fallback badge labels
	assert.ok(
		pmSrc.includes("var initEngLbl = caps.proxy_label || (en ? 'Proxy' : '代理');") &&
		pmSrc.includes("id: 'zora-pm-engine-badge' }, initEngLbl") &&
		!/zora-pm-engine-badge[^\n]*'Honk'/.test(pmSrc),
		'proxy_map.js must initialize #zora-pm-engine-badge from caps.proxy_label / Proxy instead of hardcoded Honk'
	);
	assert.ok(
		widgetsSrc.includes("(d.engine_label || caps.proxy_label || (en ? 'Proxy' : '代理'))") &&
		!widgetsSrc.includes("d.engine_label || caps.proxy_label || 'Honk'") &&
		widgetsSrc.includes("var adEngTxt = d.engine_label || caps.proxy_label || (engLabel !== 'Proxy' ? engLabel : (en ? 'Proxy' : '代理'));"),
		'widgets.js must avoid hardcoded Honk fallback badge/tooltip labels'
	);

	// 3) widgets.js proxyStartCmd maps openclash/nikki/mihomo/singbox/honk cleanly & _openAdRouteMenu skips non-writable rawGroups when isNonHonk
	const sb = createLuciSandbox();
	sb.load('zora.i18n').setLang('en', true);
	const wMod = sb.load('zora.widgets', ['proxyStartCmd']);
	const proxyStartCmd = wMod.locals.proxyStartCmd;
	assert.equal(typeof proxyStartCmd, 'function', 'widgets.js must define proxyStartCmd');
	assert.equal(proxyStartCmd({ proxy_engine: 'openclash' }), '/etc/init.d/openclash start');
	assert.equal(proxyStartCmd({ proxy_engine: 'nikki' }), '/etc/init.d/nikki start');
	assert.equal(proxyStartCmd({ proxy_engine: 'mihomo' }), '/etc/init.d/mihomo start');
	assert.equal(proxyStartCmd({ proxy_engine: 'singbox' }), '/etc/init.d/sing-box start');
	assert.equal(proxyStartCmd({ proxy_engine: 'sing-box' }), '/etc/init.d/sing-box start');
	assert.equal(proxyStartCmd({ proxy_engine: 'homeproxy' }), '/etc/init.d/sing-box start');
	assert.equal(proxyStartCmd({ proxy_engine: 'honk' }), '/etc/init.d/honk start');
	assert.equal(proxyStartCmd({ proxy_engine: 'none' }), '');
	const ocStoppedHtml = wMod.exports.renderDepGuideHtml('proxy', { proxy_active: false, proxy_installed: true, proxy_engine: 'openclash', deps: { proxy: { status: 'stopped', proxy_engine: 'openclash' } } });
	assert.ok(ocStoppedHtml.includes('/etc/init.d/openclash start'), 'stopped OpenClash dep guide must emit openclash start command');
	assert.ok(
		widgetsSrc.includes("var effEngine = String(d.engine || caps.proxy_engine || '').trim().toLowerCase();") &&
		widgetsSrc.includes("var isNonHonk = !!(effEngine && effEngine !== 'honk');") &&
		/if\s*\(!isNonHonk\)\s*\{\s*pushGrp\('direct'\);\s*rawGroups\.forEach\(pushGrp\);\s*\}/.test(widgetsSrc),
		'widgets.js _openAdRouteMenu must skip non-writable rawGroups when isNonHonk is true'
	);

	// 4) Zero stale apk add tcpdump hints in widgets.js & i18n.js; QoS DSCP disclaimer lists Honk / OpenClash / Mihomo / sing-box
	assert.ok(!widgetsSrc.includes('apk add tcpdump') && !/tcpdump/i.test(i18nSrc), 'widgets.js and i18n.js must have zero stale tcpdump hints');
	assert.ok(
		qosSrc.includes('Honk / OpenClash / Mihomo / sing-box'),
		'settings/qos.js DSCP disclaimer must list Honk / OpenClash / Mihomo / sing-box'
	);
});

check('P6.51 Curfew v2 fine-grained controls: RPC declarations, Guard settings gear, timed/snooze popover, 4 presets, honest flat-LAN boundary, custom port range/direction, ACLs', () => {
	const rpcSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/rpc.js'), 'utf8');
	const widgetsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/widgets.js'), 'utf8');
	const coreAcl = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'root/usr/share/rpcd/acl.d/zora-core.json'), 'utf8'));
	const themeAcl = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'luci-theme-zora/root/usr/share/rpcd/acl.d/luci-theme-zora.json'), 'utf8'));

	// 1) rpc.js exposes callCurfewSnooze, callGroupAdd/callGroupSet with extra, and callPortAdd with direction
	assert.ok(
		rpcSrc.includes("callCurfewSnooze: ['curfewsnooze', 'id,minutes', 1]") &&
		rpcSrc.includes("callGroupAdd: ['groupadd', 'name,macs,schedules,policy,extra', 1]") &&
		rpcSrc.includes("callGroupSet: ['groupset', 'id,name,macs,schedules,policy,extra', 1]") &&
		rpcSrc.includes("callPortAdd: ['portadd', 'mac,port,proto,note,direction', 1]"),
		'rpc.js must declare callCurfewSnooze, callGroupAdd/callGroupSet with extra, and callPortAdd with direction'
	);

	// 2) Curfew card header has #zora-gc-settings navigating to Settings -> guard
	assert.ok(
		widgetsSrc.includes("id: 'zora-gc-settings'") &&
		/id:\s*'zora-gc-settings'[^\n]*switchSurface\('settings',\s*false,\s*'guard'\)/.test(widgetsSrc),
		'widgets.js Curfew card header must expose #zora-gc-settings navigating to guard'
	);

	// 3) openGroupSchedMenu offers gc.pop_1h + gc.pop_until_8 (no removed gc.pop_30m / gc.pop_2h / gc.pop_snooze_60) plus single gc.pop_snooze_30 + gc.pop_resume_now
	const schedMenuStart = widgetsSrc.indexOf('openGroupSchedMenu: function');
	const schedMenuEnd = widgetsSrc.indexOf('openGroupDrawer: function', schedMenuStart);
	assert.ok(schedMenuStart > 0 && schedMenuEnd > schedMenuStart, 'widgets.js must define openGroupSchedMenu before openGroupDrawer');
	const schedMenuSrc = widgetsSrc.slice(schedMenuStart, schedMenuEnd);
	assert.ok(
		schedMenuSrc.includes("zi18n.t('gc.rule_add_hdr')") &&
		schedMenuSrc.includes("zi18n.t('gc.rule_when_always')") &&
		schedMenuSrc.includes("zi18n.t('gc.rule_when_1h')") &&
		schedMenuSrc.includes("zi18n.t('gc.rule_when_8am')") &&
		schedMenuSrc.includes("zi18n.t('gc.pop_snooze_30')") &&
		schedMenuSrc.includes("zi18n.t('gc.pop_resume_now')") &&
		schedMenuSrc.includes('zrpc.callGroupRuleAdd') &&
		schedMenuSrc.includes('zrpc.callGroupRuleDel') &&
		!widgetsSrc.includes('gc.pop_30m') &&
		!widgetsSrc.includes('gc.pop_2h') &&
		!widgetsSrc.includes('gc.pop_snooze_60'),
		'openGroupSchedMenu must offer unified Policy × Time builder, always/1h/8am, snooze/resume, and exclude removed pop_30m/pop_2h/pop_snooze_60'
	);

	// 4) #zora-group-drawer renders 4 presets, honest .zora-gd-boundary box, allow_dests, soft_limit, blocked_apps, auto_enroll_unknown, custom port range/direction form, and router_admin preset
	const drawerStart = widgetsSrc.indexOf("id: 'zora-group-drawer'");
	assert.ok(drawerStart > 0, 'widgets.js must render #zora-group-drawer');
	const drawerSrc = widgetsSrc.slice(drawerStart);
	// Slim member drawer: name + auto-enroll + searchable members + bound rules summary
	for (const tok of ['id="zora-gd-name"', 'id="zora-gd-auto-enroll"', 'auto_enroll_unknown:', 'id="zora-gd-mem-search"', 'id="zora-gd-open-rules"']) {
		assert.ok(drawerSrc.includes(tok), `#zora-group-drawer missing expected slim control/wiring: ${tok}`);
	}
	// Policies & 4 presets now live in Settings -> Guard -> Curfew Rules -> Policies
	const guardSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings/guard.js'), 'utf8');
	for (const preset of ['kids', 'iot', 'guest', 'isolate']) {
		assert.ok(guardSrc.includes(`data-pol-preset="${preset}"`), `guard.js missing policy preset: ${preset}`);
	}
	for (const tok of ['id="zora-g-cr-tabs"', 'id="zora-g-pol-save"', 'id="zora-g-pol-ports"', 'callPolicyAdd', 'callPolicySet', 'callPolicyDel']) {
		assert.ok(guardSrc.includes(tok), `guard.js missing Curfew Rules control/wiring: ${tok}`);
	}
	assert.ok(rpcSrc.includes("callGroupRuleAdd: ['groupruleadd', 'group_id,policy_id,when,schedule_id,minutes', 1]") && rpcSrc.includes("callGroupRuleDel: ['groupruledel', 'group_id,rule_id', 1]"), 'rpc.js must expose callGroupRuleAdd/callGroupRuleDel');

	// 5) ACLs in zora-core.json and luci-theme-zora.json grant curfewsnooze + curfew policy CRUD
	const coreReads = (((coreAcl || {})['zora-core'] || {}).read || {}).ubus?.['zora.core'] || [];
	const themeReads = (((themeAcl || {})['luci-theme-zora'] || {}).read || {}).ubus?.['zora.core'] || [];
	const coreWrites = (((coreAcl || {})['zora-core'] || {}).write || {}).ubus?.['zora.core'] || [];
	const themeWrites = (((themeAcl || {})['luci-theme-zora'] || {}).write || {}).ubus?.['zora.core'] || [];
	assert.ok(coreReads.includes('policylist') && themeReads.includes('policylist'), 'ACLs must include policylist read');
	for (const m of ['curfewsnooze', 'policyadd', 'policyset', 'policydel']) {
		assert.ok(coreWrites.includes(m), `zora-core.json write ACL must include ${m}`);
		assert.ok(themeWrites.includes(m), `luci-theme-zora.json write ACL must include ${m}`);
	}
});

await checkAsync('P6.52 Declarative ui_schema v1 SDUI renderer, zero-hardcoding dynamic Bento widgets, and Module Store polish', async () => {
	const sduiPath = path.join(RESOURCES_DIR, 'zora/module_sdui.js');
	assert.ok(fs.existsSync(sduiPath), 'zora/module_sdui.js must exist');
	const sduiSrc = fs.readFileSync(sduiPath, 'utf8');
	const rpcSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/rpc.js'), 'utf8');
	const widgetsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/widgets.js'), 'utf8');
	const i18nSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/i18n.js'), 'utf8');
	const bentoSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/overview/bento.js'), 'utf8');
	const modulesSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings/modules.js'), 'utf8');

	// 1) Zero hardcoded game_radar across host UI
	assert.ok(!rpcSrc.includes('game_radar'), 'rpc.js must not hardcode game_radar');
	assert.ok(!widgetsSrc.includes('game_radar') && !widgetsSrc.includes('zora.game.radar'), 'widgets.js must not hardcode game_radar');
	assert.ok(!i18nSrc.includes('card.game_radar'), 'i18n.js must not hardcode card.game_radar');
	assert.ok(!modulesSrc.includes('game_radar') && !modulesSrc.includes('zora.game.radar'), 'settings/modules.js must not hardcode game_radar');
	assert.ok(bentoSrc.includes('syncDynamicWidgets: function('), 'overview/bento.js must implement syncDynamicWidgets');
	assert.ok(modulesSrc.includes('模块商店') && modulesSrc.includes('Module Store') && modulesSrc.includes('软件源管理') && modulesSrc.includes('Manage Sources'), 'settings/modules.js must use Module Store / Sources naming');
	assert.ok(!modulesSrc.includes('模块目录') && !modulesSrc.includes('浏览目录') && !modulesSrc.includes('刷新目录') && !modulesSrc.includes('目录源管理'), 'settings/modules.js must not keep awkward 目录 store copy');

	// 2) SDUI pure-JSON renderer XSS safety + all block types + status_pill + pickText
	const sb = createLuciSandbox();
	const sdui = sb.load('zora.module_sdui');
	const rpcMod = sb.load('zora.rpc');
	assert.equal(sdui.pickText('Plain'), 'Plain');
	assert.equal(sdui.pickText({ zh: '游戏', en: 'Gaming' }), '游戏');

	const sampleSchema = {
		schema_version: 1,
		module_id: 'zora.demo.sdui',
		poll_sec: 5,
		card: {
			widget_id: 'demo_sdui',
			title: { zh: '示例卡片', en: 'Demo Card' },
			badge: 'L2 · SDUI',
			desc: { zh: '纯 JSON 卡片', en: 'Pure JSON card' },
			default_w: 4,
			default_h: 2,
			status_pill: { text: '<script>alert(1)</script>', tone: 'ok' },
			blocks: [
				{ type: 'kpi', items: [{ value: '3', label: { zh: '活跃', en: 'Active' }, sub: 'UDP', tone: 'accent' }] },
				{ type: 'kv', rows: [{ key: 'Engine', value: '<b>v1</b>', mono: true }] },
				{ type: 'list', title: 'Matches', empty: 'None', items: [{ title: '192.168.1.99', meta: '10ms', inspect_ip: '192.168.1.99', badges: [{ text: 'EF', tone: 'ok' }, { text: '王者荣耀', kind: 'app', app_class: 'game' }, { text: 'Tokyo <img onerror=1>', geo_cc: 'JP', tone: 'accent' }] }, { title: '192.168.1.100', meta: '12ms', geo_cc: 'SG', geo_label: 'Singapore' }] },
				{ type: 'badge', items: [{ text: 'Safe', tone: 'warn', geo_cc: '<script>' }] },
				{ type: 'empty', text: 'Idle' }
			]
		},
		config: {
			write_action: 'config_set',
			fields: [
				{ key: 'enabled', type: 'bool', label: 'Enable', value: true },
				{ key: 'mode', type: 'select', label: 'Mode', value: 'auto', options: [{ value: 'auto', label: 'Auto' }] },
				{ key: 'limit', type: 'number', label: 'Limit', value: 10, min: 1, max: 100 },
				{ key: 'allow_ips', type: 'list_ip', label: 'IPs', value: ['192.168.1.10'] }
			],
			sections: [
				{ title: 'Learned', empty: 'Empty', header_action: { label: 'Clear', action: 'clear_all', confirm: true, tone: 'danger' }, items: [{ title: '1.2.3.4', meta: '5 hits', actions: [{ label: 'Del', action: 'del_one', params: { ip: '1.2.3.4' }, tone: 'danger' }] }] }
			]
		}
	};
	const bodyEl = makeFakeElement('div'), pillEl = makeFakeElement('span');
	sdui.renderCard(sampleSchema, bodyEl, pillEl, { openInspector: () => {} });
	assert.equal(pillEl.className, 'z-status is-ok');
	assert.ok(pillEl.innerHTML.includes('z-status-dot') && pillEl.innerHTML.includes('&lt;script&gt;alert(1)&lt;/script&gt;') && !pillEl.innerHTML.includes('<script>alert(1)</script>'), 'SDUI status_pill must render .z-status-dot and escape HTML');
	assert.ok(!bodyEl.innerHTML.includes('<b>v1</b>') && bodyEl.innerHTML.includes('&lt;b&gt;v1&lt;/b&gt;'), 'SDUI renderer must strictly escape all HTML from JSON');
	assert.ok(bodyEl.innerHTML.includes('data-sdui-inspect-ip="192.168.1.99"'), 'SDUI list block must expose clickable inspect_ip');
	assert.ok(bodyEl.innerHTML.includes('zora-flag-svg') && bodyEl.innerHTML.includes('Tokyo &lt;img onerror=1&gt;') && !bodyEl.innerHTML.includes('<img onerror=1>'), 'SDUI geo_cc badge must render inline SVG flag and escape region text');
	assert.ok(bodyEl.innerHTML.includes('class="z-tag is-app" title="王者荣耀"') && bodyEl.innerHTML.includes('<span class="z-tag-lbl">王者荣耀</span>') && bodyEl.innerHTML.includes('is-micro'), 'SDUI kind=app badge must render canonical .z-tag.is-app with 13px micro app icon and .z-tag-lbl');
	assert.ok(bodyEl.innerHTML.includes('Singapore') && !bodyEl.innerHTML.includes('<script>'), 'SDUI item.geo_cc must render flag safely and reject non-ISO geo_cc');

	// 3) Dynamic widget registration in rpc.js is idempotent and preserves layout invariants
	const baseLen = rpcMod.getWidgetCatalog().length;
	const reg1 = rpcMod.registerDynamicWidget({ id: 'demo_sdui', title: { zh: '示例', en: 'Demo' }, badge: 'L2', desc: { zh: '说明', en: 'Desc' }, defW: 4, defH: 2, defVisible: true, extModId: 'zora.demo.sdui' });
	assert.equal(reg1.id, 'demo_sdui');
	assert.equal(reg1.title, '示例');
	assert.equal(rpcMod.getWidgetCatalog().length, baseLen + 1);
	rpcMod.registerDynamicWidget({ id: 'demo_sdui', title: { zh: '示例2', en: 'Demo2' }, badge: 'L2', desc: 'Updated', defW: 6, defH: 2, defVisible: true, extModId: 'zora.demo.sdui' });
	assert.equal(rpcMod.getWidgetCatalog().length, baseLen + 1, 'registerDynamicWidget must be idempotent by id');
	assert.equal(rpcMod.getWidgetMeta('demo_sdui').title, '示例2');
	assert.equal(rpcMod.getWidgetMeta('demo_sdui').defW, 6);

	// 4) settings/modules.js exposes Configure for pure ui_schema modules even when ui_module is null
	const modTab = sb.load('zora.settings.modules', ['buildModuleCard']);
	const sduiCardHtml = modTab.locals.buildModuleCard({ id: 'zora.demo.sdui', kind: 'l2', scope: 'local', source: 'installed', enabled: true, verified: false, ui_module: null, read_actions: ['status', 'ui_schema'], write_actions: ['config_set'] }, 0, {});
	assert.ok(sduiCardHtml.includes('data-mod-config="zora.demo.sdui"'), 'pure ui_schema module without ui_module must show Configure button');

	// 5) Native LAN Device Multi-Select Picker for list_ip and list_mac in openConfig + validators + collectFormPayload
	assert.equal(sdui.normalizeMac('AA-BB-CC-DD-EE-FF'), 'aa:bb:cc:dd:ee:ff');
	assert.equal(sdui.normalizeMac('12:34:56:78:9A:BC'), '12:34:56:78:9a:bc');
	assert.equal(sdui.isMac('aa-bb-cc-dd-ee-ff'), true);
	assert.equal(sdui.normalizeMac('00:00:00:00:00:00'), '');
	assert.equal(sdui.normalizeMac('ff:ff:ff:ff:ff:ff'), '');
	assert.equal(sdui.normalizeMac('FF-FF-FF-FF-FF-FF'), '');
	assert.equal(sdui.normalizeMac('aa:bb-cc:dd:ee:ff'), '');
	assert.equal(sdui.normalizeMac('zz:bb:cc:dd:ee:ff'), '');
	assert.equal(sdui.isMac('not-a-mac'), false);
	assert.ok(sdui.ipv4ToNum('192.168.1.2') < sdui.ipv4ToNum('192.168.1.10') && sdui.ipv4ToNum('192.168.1.10') < sdui.ipv4ToNum('192.168.1.100'), 'ipv4ToNum must sort IPv4 numerically');

	// Fallback chain & deduplication in normalizeLanDevices
	const fallbackDevs = sdui.normalizeLanDevices(null, {
		ov: {
			trafficClients: {
				devices: [
					{ ip: '192.168.1.50', mac: 'AA-BB-CC-DD-EE-01', name: 'OfflinePhone', online: false },
					{ ip: '192.168.1.50', mac: 'aa:bb:cc:dd:ee:01', alias: 'OnlinePhone', online: true },
					{ ip: 'bad-ip', mac: '00:00:00:00:00:00', name: 'Invalid' }
				]
			}
		}
	});
	assert.equal(fallbackDevs.length, 1, 'normalizeLanDevices must deduplicate by MAC and drop invalid entries');
	assert.equal(fallbackDevs[0].mac, 'aa:bb:cc:dd:ee:01');
	assert.equal(fallbackDevs[0].name, 'OnlinePhone');
	assert.equal(fallbackDevs[0].online, true);

	// openConfig renders native picker markup for list_ip and list_mac, preserves single [data-sdui-field] per key, escapes XSS, and async-patches chips/pool only
	const listDef = deferred();
	const pickerSchema = {
		schema_version: 1,
		module_id: 'zora.demo.picker',
		poll_sec: 10,
		card: { title: 'Picker Mod', status_pill: { text: 'OK', tone: 'ok' }, blocks: [] },
		config: {
			write_action: 'config_set',
			fields: [
				{ key: 'allow_ips', type: 'list_ip', label: 'IPs <img src=x onerror=1>', max_items: 4, value: ['192.168.1.10', '192.168.1.10', 'bad-ip'] },
				{ key: 'allow_macs', type: 'list_mac', label: 'MACs <script>x()</script>', max: 6, value: ['AA-BB-CC-DD-EE-01', 'aa:bb:cc:dd:ee:01', 'ff:ff:ff:ff:ff:ff'] }
			]
		}
	};
	const sbPicker = createLuciSandbox({
		rpcHandlers: {
			module_read: () => ({ ok: true, data: pickerSchema }),
			list: () => listDef.promise
		}
	});
	const sduiPicker = sbPicker.load('zora.module_sdui');
	const cfgCard = makeFakeElement('article');
	cfgCard.isConnected = true;
	const chipsMap = new Map();
	const poolMap = new Map();
	const makeMockPart = (attr, key) => {
		const el = makeFakeElement('div');
		el.setAttribute(attr, key);
		return el;
	};
	chipsMap.set('allow_ips', makeMockPart('data-sdui-picker-chips', 'allow_ips'));
	chipsMap.set('allow_macs', makeMockPart('data-sdui-picker-chips', 'allow_macs'));
	poolMap.set('allow_ips', makeMockPart('data-sdui-picker-pool', 'allow_ips'));
	poolMap.set('allow_macs', makeMockPart('data-sdui-picker-pool', 'allow_macs'));
	cfgCard.querySelectorAll = (sel) => {
		if (sel === '[data-sdui-picker-chips]') return [...chipsMap.values()];
		if (sel === '[data-sdui-picker-pool]') return [...poolMap.values()];
		return [];
	};
	const pickerCtrl = { section: 'modules', _activeModuleConfig: 'zora.demo.picker', _destroyed: false, cache: { devices: [] } };
	await sduiPicker.openConfig(pickerCtrl, cfgCard, { id: 'zora.demo.picker' });

	assert.equal((cfgCard.innerHTML.match(/data-sdui-field="allow_ips"/g) || []).length, 1, 'list_ip must render exactly ONE [data-sdui-field="allow_ips"]');
	assert.equal((cfgCard.innerHTML.match(/data-sdui-field="allow_macs"/g) || []).length, 1, 'list_mac must render exactly ONE [data-sdui-field="allow_macs"]');
	assert.ok(cfgCard.innerHTML.includes('data-sdui-type="list_ip" data-sdui-max="4" value="192.168.1.10"'), 'list_ip hidden field must store deduplicated valid IPv4 list and max');
	assert.ok(cfgCard.innerHTML.includes('data-sdui-type="list_mac" data-sdui-max="6" value="aa:bb:cc:dd:ee:01"'), 'list_mac hidden field must store normalized deduplicated MAC list and max');
	assert.ok(cfgCard.innerHTML.includes('data-sdui-picker-filter="allow_ips"') && cfgCard.innerHTML.includes('data-sdui-picker-filter="allow_macs"'), 'picker filter inputs must use data-sdui-picker-filter');
	assert.ok(cfgCard.innerHTML.includes('class="zora-ag-editor"') && cfgCard.innerHTML.includes('class="zora-ag-pool"') && cfgCard.innerHTML.includes('class="zora-chip-list zora-ag-sel-chips"'), 'picker must use canonical DESIGN.md classes');
	assert.ok(cfgCard.innerHTML.includes('max-height:148px;') && cfgCard.innerHTML.includes('data-sdui-picker-clear="allow_ips"') && cfgCard.innerHTML.includes('data-sdui-picker-add="allow_macs"'), 'picker must render pool height cap, clear, and add controls');
	assert.ok(!cfgCard.innerHTML.includes('<img src=x onerror=1>') && !cfgCard.innerHTML.includes('<script>x()</script>'), 'picker must escape malicious field labels');
	assert.ok(cfgCard._sduiClickBound && cfgCard._sduiInputBound && cfgCard._sduiKeyBound, 'openConfig must bind delegated click/input/keydown listeners once');

	// Resolve async callList('0') with malicious device names and verify ONLY chips & pool update (not cardEl.innerHTML)
	const cardHtmlBeforeAsync = cfgCard.innerHTML;
	listDef.resolve({
		devices: [
			{ ip: '192.168.1.100', mac: 'aa:bb:cc:dd:ee:03', name: 'Gaming <img src=x onerror=alert(1)>', online: true },
			{ ip: '192.168.1.2', mac: 'aa:bb:cc:dd:ee:02', name: 'NAS <script>boom()</script>', online: true },
			{ ip: '192.168.1.10', mac: 'aa:bb:cc:dd:ee:01', name: 'SelectedPC', online: false }
		]
	});
	await flushMicrotasks();
	assert.equal(cfgCard.innerHTML, cardHtmlBeforeAsync, 'async callList resolve must NEVER clobber rendered form HTML');
	const ipPoolHtml = poolMap.get('allow_ips').innerHTML;
	const macChipsHtml = chipsMap.get('allow_macs').innerHTML;
	assert.ok(ipPoolHtml.includes('data-sdui-picker-toggle="allow_ips"') && ipPoolHtml.includes('zora-toggle-chip') && ipPoolHtml.includes('zora-toggle-box'), 'pool must render toggle pills with checkbox SVG');
	assert.ok(!ipPoolHtml.includes('<img src=x onerror=alert(1)>') && !ipPoolHtml.includes('<script>boom()</script>'), 'pool must escape malicious device names');
	assert.ok(ipPoolHtml.includes('&lt;img src=x onerror=alert(1)&gt;') && ipPoolHtml.includes('&lt;script&gt;boom()&lt;/script&gt;'), 'escaped device names must appear in pool');
	assert.ok(!/<span class="z-status-dot[^"]*"[^>]*><\/span>(?!<span\b)/.test(ipPoolHtml), 'pool status dots must satisfy P6.59 dot+span invariant');
	assert.ok(ipPoolHtml.indexOf('192.168.1.10') < ipPoolHtml.indexOf('192.168.1.2') && ipPoolHtml.indexOf('192.168.1.2') < ipPoolHtml.indexOf('192.168.1.100'), 'pool must sort selected -> online -> IPv4 ascending');
	assert.ok(macChipsHtml.includes('SelectedPC') && macChipsHtml.includes('aa:bb:cc:dd:ee:01') && macChipsHtml.includes('data-sdui-picker-rm="allow_macs"'), 'chips must enrich selected MAC with device name and remove button');
	sduiPicker.closeConfig(pickerCtrl, cfgCard);

	// collectFormPayload validation, normalization, deduplication, and max cap checks
	const makeFieldMock = (key, type, value, extra = {}) => {
		const el = makeFakeElement('input');
		el.value = value;
		el.setAttribute('data-sdui-field', key);
		el.setAttribute('data-sdui-type', type);
		for (const [k, v] of Object.entries(extra)) el.setAttribute(k, v);
		return el;
	};
	const okForm = {
		querySelectorAll: () => [
			makeFieldMock('ips', 'list_ip', '192.168.1.10, 192.168.1.20，192.168.1.10；192.168.1.30', { 'data-sdui-max': '4' }),
			makeFieldMock('macs', 'list_mac', 'AA-BB-CC-DD-EE-01, aa:bb:cc:dd:ee:01；12:34:56:78:9A:BC', { 'data-sdui-max': '4' })
		]
	};
	const okRes = sdui.collectFormPayload(okForm);
	assert.ok(!okRes.error && okRes.payload, 'valid list_ip & list_mac must pass collectFormPayload');
	assert.deepEqual(Array.from(okRes.payload.ips), ['192.168.1.10', '192.168.1.20', '192.168.1.30']);
	assert.deepEqual(Array.from(okRes.payload.macs), ['aa:bb:cc:dd:ee:01', '12:34:56:78:9a:bc']);

	const badIpRes = sdui.collectFormPayload({ querySelectorAll: () => [makeFieldMock('ips', 'list_ip', '192.168.1.999')] });
	assert.ok(badIpRes.error, 'collectFormPayload must reject invalid IPv4');
	const badMacRes = sdui.collectFormPayload({ querySelectorAll: () => [makeFieldMock('macs', 'list_mac', 'ff:ff:ff:ff:ff:ff')] });
	assert.ok(badMacRes.error, 'collectFormPayload must reject broadcast MAC');
	const badMacRes2 = sdui.collectFormPayload({ querySelectorAll: () => [makeFieldMock('macs', 'list_mac', '00:00:00:00:00:00')] });
	assert.ok(badMacRes2.error, 'collectFormPayload must reject zero MAC');
	const overMaxRes = sdui.collectFormPayload({ querySelectorAll: () => [makeFieldMock('ips', 'list_ip', '192.168.1.1, 192.168.1.2, 192.168.1.3', { 'data-sdui-max': '2' })] });
	assert.ok(overMaxRes.error, 'collectFormPayload must reject lists exceeding data-sdui-max');
});

await checkAsync('P6.53 Module update/install refresh awareness: header.ut zora_build modules/*.js, ZoraShell.promptUiRefresh dedup, and SDUI hot-sync', async () => {
	const headerSrc = fs.readFileSync(path.join(REPO_ROOT, 'luci-theme-zora/ucode/template/themes/zora/header.ut'), 'utf8');
	const menuSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'menu-zora.js'), 'utf8');

	// 1) header.ut scans all core Zora JS/CSS assets & directories into max_mt / zora_build and emits data-zora-mod-js
	assert.ok(
		headerSrc.includes("fs.lsdir(mod_dir)") &&
		headerSrc.includes("'/www/luci-static/resources/view/zora/overview.js'") &&
		headerSrc.includes("'/www/luci-static/resources/zora'") &&
		headerSrc.includes("'/www/luci-static/resources/zora/overview'") &&
		headerSrc.includes("'/www/luci-static/resources/zora/settings'") &&
		headerSrc.includes("'/www/luci-static/resources/zora/modules'") &&
		headerSrc.includes("match(f, /\\.js$/)") &&
		headerSrc.includes("if (mmt > max_mt) max_mt = mmt;") &&
		headerSrc.includes('data-zora-mod-js='),
		'header.ut must include all core Zora JS/CSS files and directories in zora_build max_mt and emit data-zora-mod-js'
	);

	// 2) menu-zora.js exposes promptUiRefresh, deduplicates sticky ui-reload toast, watches data-zora-build + focus + core probes, and revalidates all lazy Zora submodules + exact ?v= cache keys in hardReload
	const expectedExplicitAssets = [
		'/luci-static/zora/cascade.css',
		'/luci-static/resources/menu-zora.js',
		'/luci-static/resources/view/zora/overview.js',
		'/luci-static/resources/zora/rpc.js',
		'/luci-static/resources/zora/i18n.js',
		'/luci-static/resources/zora/dom.js',
		'/luci-static/resources/zora/icons.js',
		'/luci-static/resources/zora/qrcode.js',
		'/luci-static/resources/zora/palette.js',
		'/luci-static/resources/zora/widgets.js',
		'/luci-static/resources/zora/settings.js',
		'/luci-static/resources/zora/device_timeline.js',
		'/luci-static/resources/zora/live_chart.js',
		'/luci-static/resources/zora/proxy_map.js',
		'/luci-static/resources/zora/ui_controls.js',
		'/luci-static/resources/zora/module_sdui.js',
		'/luci-static/resources/zora/overview/bento.js',
		'/luci-static/resources/zora/overview/format.js',
		'/luci-static/resources/zora/overview/time_slice.js',
		'/luci-static/resources/zora/overview/trend_drawer.js',
		'/luci-static/resources/zora/overview/icon_picker.js',
		'/luci-static/resources/zora/overview/inspector.js',
		'/luci-static/resources/zora/overview/inspector_apps.js',
		'/luci-static/resources/zora/overview/inspector_endpoints.js',
		'/luci-static/resources/zora/overview/inspector_flows_history.js',
		'/luci-static/resources/zora/settings/shared.js',
		'/luci-static/resources/zora/settings/appearance.js',
		'/luci-static/resources/zora/settings/guard.js',
		'/luci-static/resources/zora/settings/feeds.js',
		'/luci-static/resources/zora/settings/qos.js',
		'/luci-static/resources/zora/settings/wg.js',
		'/luci-static/resources/zora/settings/notify.js',
		'/luci-static/resources/zora/settings/modules.js',
		'/luci-static/resources/zora/settings/system.js',
		'/luci-static/resources/zora/settings/logs.js'
	];
	for (const asset of expectedExplicitAssets) {
		assert.ok(menuSrc.includes(`'${asset}'`), `menu-zora.js hardReload must explicitly include ${asset}`);
	}
	assert.ok(
		menuSrc.includes('promptUiRefresh: function(msg, opts)') &&
		menuSrc.includes('data-toast-tag="ui-reload"') &&
		menuSrc.includes("getAttribute('data-zora-build')") &&
		menuSrc.includes('data-zora-build="([^"]+)"') &&
		menuSrc.includes("getAttribute('data-zora-mod-js')") &&
		menuSrc.includes('L.env.resource_version') &&
		menuSrc.includes("querySelectorAll('script[src], link[rel=\"stylesheet\"][href]')") &&
		menuSrc.includes('pathname + search') &&
		menuSrc.includes("pathname.indexOf('/luci-static/') !== 0") &&
		menuSrc.includes("window.addEventListener('focus'") &&
		menuSrc.includes('setTimeout(finish, 4500)'),
		'menu-zora.js must expose promptUiRefresh, scan DOM script/link tags, preserve exact pathname+search & ?v= resource_version cache keys, and use 4500ms timeout'
	);

	// 2b) Behavioral verification of hardReload() cache-key matching
	const hrMatch = menuSrc.match(/\thardReload:\s*function\(\)\s*\{[\s\S]*?\n\t\},/);
	assert.ok(hrMatch, 'must locate hardReload method body in menu-zora.js');
	const fetchedCalls = [];
	let replacedUrl = null;
	const fakeDomNodes = [
		{ getAttribute: (a) => a === 'href' ? '/luci-static/zora/cascade.css?v=4.5.4-1700000001' : null },
		{ getAttribute: (a) => a === 'src' ? '/luci-static/resources/cbi.js?v=4.5.4' : null },
		{ getAttribute: (a) => a === 'src' ? 'https://evil.example.com/luci-static/resources/x.js?v=1' : null }
	];
	const hrSandbox = {
		URL,
		Promise,
		Object,
		Array,
		String,
		Date,
		setTimeout: (fn) => 1,
		clearTimeout: () => {},
		L: { env: { resource_version: '26.360.27089~eb5f9cd-1798702307' } },
		window: {
			location: {
				origin: 'http://192.168.1.5',
				href: 'http://192.168.1.5/cgi-bin/luci/admin/zora',
				replace: (u) => { replacedUrl = u; },
				reload: () => { replacedUrl = 'RELOAD'; }
			}
		},
		document: {
			documentElement: {
				getAttribute: (k) => k === 'data-zora-mod-js' ? 'ap_ssh.js,game_boost.js,../bad.js' : ''
			},
			querySelector: () => null,
			querySelectorAll: (sel) => sel.includes('script[src]') ? fakeDomNodes : []
		},
		performance: {
			getEntriesByType: () => [
				{ name: 'http://192.168.1.5/luci-static/resources/zora/overview/inspector_flows_history.js?v=26.360.27089~eb5f9cd-1798702307' },
				{ name: 'http://192.168.1.5/luci-static/zora/custom.css?v=999' }
			]
		},
		fetch: (url, opts) => {
			fetchedCalls.push({ url, opts });
			return Promise.resolve({ ok: true });
		}
	};
	const hrObj = vm.runInNewContext(`({ ${hrMatch[0].replace(/,\s*$/, '')} })`, hrSandbox);
	hrObj._uiRefreshExtraUrls = ['/luci-static/resources/zora/modules/extra_mod.js'];
	hrObj.hardReload();
	await new Promise((r) => setImmediate(r));
	const fetchedUrlSet = new Set(fetchedCalls.map((c) => c.url));
	const rv = '26.360.27089~eb5f9cd-1798702307';
	assert.ok(fetchedCalls.every((c) => c.opts && c.opts.cache === 'reload' && c.opts.credentials === 'same-origin'), 'all hardReload fetches must use cache: reload & credentials: same-origin');
	assert.ok(fetchedUrlSet.has(`/luci-static/resources/zora/overview/inspector_flows_history.js?v=${rv}`), 'must revalidate exact ?v= cache key for lazy inspector_flows_history.js');
	assert.ok(fetchedUrlSet.has('/luci-static/resources/zora/overview/inspector_flows_history.js'), 'must also revalidate bare pathname for inspector_flows_history.js');
	assert.ok(fetchedUrlSet.has(`/luci-static/resources/zora/overview/inspector_apps.js?v=${rv}`), 'must revalidate exact ?v= cache key for inspector_apps.js');
	assert.ok(fetchedUrlSet.has(`/luci-static/resources/zora/dom.js?v=${rv}`), 'must revalidate exact ?v= cache key for dom.js');
	assert.ok(fetchedUrlSet.has(`/luci-static/resources/zora/settings/shared.js?v=${rv}`), 'must revalidate exact ?v= cache key for settings/shared.js');
	assert.ok(fetchedUrlSet.has(`/luci-static/resources/zora/modules/ap_ssh.js?v=${rv}`), 'must revalidate exact ?v= cache key for data-zora-mod-js ap_ssh.js');
	assert.ok(fetchedUrlSet.has(`/luci-static/resources/zora/modules/game_boost.js?v=${rv}`), 'must revalidate exact ?v= cache key for data-zora-mod-js game_boost.js');
	assert.ok(fetchedUrlSet.has(`/luci-static/resources/zora/modules/extra_mod.js?v=${rv}`), 'must revalidate exact ?v= cache key for _uiRefreshExtraUrls');
	assert.ok(fetchedUrlSet.has('/luci-static/zora/cascade.css?v=4.5.4-1700000001') && fetchedUrlSet.has('/luci-static/zora/cascade.css'), 'must preserve exact DOM <link> ?v= query string AND bare pathname');
	assert.ok(fetchedUrlSet.has('/luci-static/resources/cbi.js?v=4.5.4') && fetchedUrlSet.has('/luci-static/resources/cbi.js'), 'must preserve exact DOM <script> ?v= query string AND bare pathname');
	assert.ok(fetchedUrlSet.has('/luci-static/zora/custom.css?v=999') && fetchedUrlSet.has('/luci-static/zora/custom.css'), 'must preserve performance entry ?v= query string AND bare pathname');
	assert.ok(!Array.from(fetchedUrlSet).some((u) => u.includes('evil.example.com') || u.includes('bad.js')), 'must reject cross-origin and invalid module filenames');
	assert.ok(replacedUrl && replacedUrl.includes('_zr='), 'hardReload must navigate via location.replace with _zr cache-buster');

	// 3) Behavioral test on settings/modules.js
	let modListState = [
		{ id: 'zora.ui.mod', name: 'UI Mod', kind: 'l2', scope: 'remote', source: 'installed', version: '1.0.0', has_prev: true, enabled: true, verified: true, ui_module: 'zora.modules.demo_ui', read_actions: ['status'] },
		{ id: 'zora.sdui.mod', name: 'SDUI Mod', kind: 'l2', scope: 'local', source: 'installed', version: '1.0.0', enabled: true, verified: true, ui_module: null, read_actions: ['status', 'ui_schema'] }
	];
	let discoverForceCalls = 0;
	const refreshPrompts = [];
	const toasts = [];
	const sb = createLuciSandbox({
		rpcHandlers: {
			module_list: () => ({ success: true, modules: modListState.map((m) => Object.assign({}, m)) }),
			module_status: () => ({ success: true, enabled: true, state: 'running' }),
			module_manage: () => ({ success: true })
		}
	});
	sb.ctx.window.ZoraShell = {
		showToast: (msg, tone, opts) => { toasts.push({ msg: String(msg || ''), tone, opts }); },
		confirm: () => Promise.resolve(true),
		promptUiRefresh: (msg, opts) => { refreshPrompts.push({ msg: String(msg || ''), opts: opts || {} }); return true; }
	};
	const modProto = sb.load('zora.settings.modules');
	const ctrl = Object.create(modProto);
	ctrl.section = 'modules';
	ctrl.bodyEl = makeFakeElement('div');
	ctrl.ov = { zwidgets: { discoverExternalModules: (force) => { if (force === true) discoverForceCalls++; return Promise.resolve([]); } } };

	// Initial snapshot should NOT trigger newly-added prompts or extra discover calls
	await ctrl.renderModules(true);
	assert.equal(discoverForceCalls, 0, 'initial renderModules snapshot must not fire newly-added sync');
	assert.equal(refreshPrompts.length, 0, 'initial renderModules snapshot must not fire refresh prompt');

	// Upgrade of a ui_module module triggers promptUiRefresh + discoverExternalModules(true)
	ctrl.catalogData = {
		status: 'idle',
		verified: true,
		modules: [{ id: 'zora.ui.mod', name: 'UI Mod', version: '1.1.0', verified: true, ui_module: 'zora.modules.demo_ui' }]
	};
	modListState[0].version = '1.1.0';
	await ctrl.handleCatalogInstall('upgrade', 'zora.ui.mod');
	assert.equal(discoverForceCalls, 1, 'upgrade must call discoverExternalModules(true)');
	assert.equal(refreshPrompts.length, 1, 'upgrade of ui_module must call ZoraShell.promptUiRefresh');
	assert.ok(refreshPrompts[0].msg.includes('UI Mod') && refreshPrompts[0].opts.uiModule === 'zora.modules.demo_ui', 'promptUiRefresh must carry module name and uiModule');

	// Rollback of a ui_module module triggers promptUiRefresh + discoverExternalModules(true)
	modListState[0].version = '1.0.0';
	await ctrl.handleModuleAction('rollback', 'zora.ui.mod');
	assert.equal(discoverForceCalls, 2, 'rollback must call discoverExternalModules(true)');
	assert.equal(refreshPrompts.length, 2, 'rollback of ui_module must call ZoraShell.promptUiRefresh');

	// Disable/reload/enable/uninstall on pure ui_schema module triggers discoverExternalModules(true) without refresh nag
	await ctrl.handleModuleAction('reload', 'zora.sdui.mod');
	await ctrl.handleModuleAction('disable', 'zora.sdui.mod');
	await ctrl.handleModuleAction('enable', 'zora.sdui.mod');
	assert.equal(discoverForceCalls, 5, 'reload/disable/enable must each call discoverExternalModules(true)');
	assert.equal(refreshPrompts.length, 2, 'reload/disable/enable must not fire sticky refresh prompt');

	// Out-of-band newly added pure ui_schema module detected on refresh -> discoverExternalModules(true) + clean toast (no sticky refresh)
	const toastBefore = toasts.length;
	modListState.push({ id: 'zora.ssh.sdui', name: 'SSH SDUI', kind: 'l2', scope: 'local', source: 'installed', version: '0.1.0', enabled: true, verified: true, ui_module: null, read_actions: ['ui_schema'] });
	await ctrl.renderModules(true);
	assert.equal(discoverForceCalls, 6, 'newly detected pure ui_schema module must trigger discoverExternalModules(true)');
	assert.equal(refreshPrompts.length, 2, 'newly detected pure ui_schema module must not trigger sticky refresh prompt');
	assert.ok(toasts.slice(toastBefore).some((t) => t.msg.includes('SSH SDUI')), 'newly detected pure ui_schema module must show clean hot-mount toast');

	// Out-of-band newly added ui_module detected on refresh -> discoverExternalModules(true) + sticky refresh prompt
	modListState.push({ id: 'zora.ssh.ui', name: 'SSH UI', kind: 'l2', scope: 'remote', source: 'installed', version: '0.2.0', enabled: true, verified: true, ui_module: 'zora.modules.ssh_ui', read_actions: ['status'] });
	await ctrl.renderModules(true);
	assert.equal(discoverForceCalls, 7, 'newly detected ui_module must trigger discoverExternalModules(true)');
	assert.equal(refreshPrompts.length, 3, 'newly detected ui_module must trigger sticky refresh prompt');
	assert.ok(refreshPrompts[2].msg.includes('SSH UI'), 'newly detected ui_module refresh prompt must include module name');
});

check('P6.54 Apps card bytes/mins dual-metric toggle, duration sorting, and backend/demo mins parity', () => {
	const ovSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'view/zora/overview.js'), 'utf8');
	const i18nSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/i18n.js'), 'utf8');
	const demoSrc = fs.readFileSync(path.join(REPO_ROOT, 'demo/mock-data.js'), 'utf8');
	const appidRs = fs.readFileSync(path.join(REPO_ROOT, 'zorad/crates/zora-core/src/rpc_appid.rs'), 'utf8');

	assert.ok(
		i18nSrc.includes("'apps.metric_bytes'") &&
		i18nSrc.includes("'apps.metric_mins'") &&
		i18nSrc.includes("'apps.metric_mins_tip'"),
		'i18n.js must define apps.metric_bytes, apps.metric_mins, and apps.metric_mins_tip'
	);
	assert.ok(
		ovSrc.includes("appsMetric: savedAppsMetric") &&
		ovSrc.includes("'data-app-metric': o.k") &&
		ovSrc.includes("localStorage.setItem('zora_apps_metric', o.k)") &&
		ovSrc.includes("self._inspAppsMetric = self.appsMetric || 'bytes'") &&
		ovSrc.includes("(Number(b.mins || 0) - Number(a.mins || 0)) || (Number(b.bytes || 0) - Number(a.bytes || 0))"),
		'overview.js Apps card must persist bytes/mins toggle, sort by mins desc, and sync _inspAppsMetric'
	);
	assert.ok(
		appidRs.includes('out.insert("total_mins".to_string(), Value::from(total_m));') &&
		appidRs.includes('obj.insert("mins".to_string(), Value::from(r.mins));') &&
		appidRs.includes('dev_obj.insert("mins".to_string(), Value::from(rm));'),
		'rpc_appid.rs rpc_appstats must emit conserved total_mins, apps[].mins, and dev[].mins'
	);
	assert.ok(
		demoSrc.includes('total_mins: totalM') && demoSrc.includes('slot.mins += dm'),
		'demo/mock-data.js appstats must populate total_mins and per-device mins'
	);
});

check('P6.55 App Groups & Quota RPCs/ACLs: QoS App Groups card, Guard quota removal & backend hooks', () => {
	const rpcSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/rpc.js'), 'utf8');
	const guardSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings/guard.js'), 'utf8');
	const qosSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings/qos.js'), 'utf8');
	const notifySrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings/notify.js'), 'utf8');
	const cssSrc = fs.readFileSync(CASCADE_CSS_PATH, 'utf8');
	const mockSrc = fs.readFileSync(path.join(REPO_ROOT, 'demo/mock-data.js'), 'utf8');
	const coreAcl = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'root/usr/share/rpcd/acl.d/zora-core.json'), 'utf8'));
	const themeAcl = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'luci-theme-zora/root/usr/share/rpcd/acl.d/luci-theme-zora.json'), 'utf8'));
	const rustSrc = fs.readFileSync(path.join(REPO_ROOT, 'zorad/crates/zora-core/src/app_quotas.rs'), 'utf8');

	for (const m of ['callAppQuotaList', 'callAppGroupSet', 'callAppGroupDel', 'callAppQuotaSet', 'callAppQuotaDel', 'callAppQuotaBonus']) {
		assert.ok(rpcSrc.includes(m), `rpc.js missing ${m}`);
		assert.equal(typeof zrpc[m], 'function', `zrpc.${m} must be exported`);
	}
	for (const acl of [coreAcl['zora-core'], themeAcl['luci-theme-zora']]) {
		assert.ok(acl.read.ubus['zora.core'].includes('appquotalist'), 'ACL read missing appquotalist');
		for (const w of ['appgroupset', 'appgroupdel', 'appquotaset', 'appquotadel', 'appquotabonus']) {
			assert.ok(acl.write.ubus['zora.core'].includes(w), `ACL write missing ${w}`);
		}
	}
	assert.ok(!guardSrc.includes('zora-guard-quota-card') && !guardSrc.includes('zora-g-aq-'), 'guard.js must remove complex #zora-guard-quota-card UI');
	assert.ok(guardSrc.includes('callAppQuotaList'), 'guard.js must still fetch callAppQuotaList for Curfew App Blocking groups');
	for (const token of [
		'zora-qos-appgroups-card', 'zora-q-ag-presets', 'zora-q-ag-new-btn', 'zora-q-ag-editor',
		'zora-q-ag-name', 'zora-q-ag-chips', 'zora-q-ag-search', 'zora-q-ag-pool',
		'zora-q-ag-save', 'zora-q-ag-cancel', 'zora-q-ag-list',
		'callAppQuotaList', 'callAppGroupSet', 'callAppGroupDel'
	]) {
		assert.ok(qosSrc.includes(token), `qos.js missing App Groups UI token: ${token}`);
	}
	assert.ok(notifySrc.includes('app_quota:'), 'notify.js must expose app_quota notification event');
	assert.ok(cssSrc.includes('.zora-ag-split') && cssSrc.includes('.zora-app-combo-menu'), 'cascade.css missing .zora-ag-split / .zora-app-combo-menu styles');
	assert.ok(mockSrc.includes("case 'appgroupset':") && mockSrc.includes("case 'appquotabonus':"), 'demo/mock-data.js missing app quota mocks');
	assert.ok(rustSrc.includes('evaluate_app_quotas_on_tick') && rustSrc.includes('active_quota_enforcement') && rustSrc.includes('rpc_appgroupset'), 'app_quotas.rs missing core evaluator hooks');
});

check('P6.56 Slim sqlite_only Storage UI collapses secondary items into details while preserving every storageclean target', () => {
	const sb = createLuciSandbox();
	sb.load('zora.i18n').setLang('en', true);
	const sysMod = sb.load('zora.settings.system');
	const sampleItems = [
		{ id: 'traffic', location: 'tmpfs', flash_bytes: 0, tmpfs_bytes: 4096, bytes: 4096, cleanable: true },
		{ id: 'proxyledger', location: 'flash', flash_bytes: 512, tmpfs_bytes: 0, bytes: 512, cleanable: true },
		{ id: 'appstats', location: 'flash+tmpfs', flash_bytes: 1024, tmpfs_bytes: 2048, bytes: 3072, cleanable: true },
		{ id: 'presence', location: 'tmpfs', flash_bytes: 0, tmpfs_bytes: 1024, bytes: 1024, cleanable: true },
		{ id: 'history_db', location: 'flash', flash_bytes: 3600000, tmpfs_bytes: 0, bytes: 3600000, cleanable: true },
		{ id: 'loginlog', location: 'flash', flash_bytes: 2048, tmpfs_bytes: 0, bytes: 2048, cleanable: true },
		{ id: 'evlog', location: 'tmpfs', flash_bytes: 0, tmpfs_bytes: 1024, bytes: 1024, cleanable: true },
		{ id: 'dnshits', location: 'flash+tmpfs', flash_bytes: 1500, tmpfs_bytes: 500, bytes: 2000, cleanable: true },
		{ id: 'dns_log', location: 'flash+tmpfs', flash_bytes: 1000, tmpfs_bytes: 1000, bytes: 2000, cleanable: true },
		{ id: 'flow_log', location: 'flash+tmpfs', flash_bytes: 1000, tmpfs_bytes: 1000, bytes: 2000, cleanable: true },
		{ id: 'wan_pulse', location: 'flash+tmpfs', flash_bytes: 3000, tmpfs_bytes: 1000, bytes: 4000, cleanable: true },
		{ id: 'timeslice_archive', location: 'flash', flash_bytes: 0, tmpfs_bytes: 0, bytes: 0, days: 0, cleanable: true },
		{ id: 'logs_db', location: 'flash', flash_bytes: 800000, tmpfs_bytes: 0, bytes: 800000, cleanable: true }
	];

	// 1) sqlite_only with timeslice_archive=0/off: only history_db & logs_db at top level, rest inside collapsed <details>
	const slim = sysMod.buildStorageParts({
		sqlite_only: true,
		flash_total_bytes: 4410000,
		tmpfs_total_bytes: 11000,
		items: sampleItems
	});
	const detailsIdx = slim.listHtml.indexOf('<details class="zora-storage-details"');
	assert.ok(detailsIdx > 0, 'sqlite_only must render collapsible .zora-storage-details');
	const topHalf = slim.listHtml.slice(0, detailsIdx);
	const drawerHalf = slim.listHtml.slice(detailsIdx);
	assert.ok(topHalf.includes('data-st-clean="history_db"') && topHalf.includes('data-st-clean="logs_db"'), 'top view must show history_db and logs_db');
	assert.ok(!topHalf.includes('data-st-clean="timeslice_archive"') && !topHalf.includes('data-st-clean="traffic"'), 'off/0B timeslice_archive and tmpfs items must live inside details');
	for (const id of ['wan_pulse', 'dnshits', 'loginlog', 'traffic', 'proxyledger', 'appstats', 'presence', 'dns_log', 'flow_log', 'evlog', 'timeslice_archive']) {
		assert.ok(drawerHalf.includes(`data-st-clean="${id}"`), `details drawer must keep ${id} cleanable`);
	}

	// 2) sqlite_only with timeslice_archive enabled (>0 days): promoted to top level
	const withArch = sysMod.buildStorageParts({
		sqlite_only: true,
		items: sampleItems.map(it => it.id === 'timeslice_archive' ? { ...it, days: 7 } : it)
	});
	const archTop = withArch.listHtml.slice(0, withArch.listHtml.indexOf('<details class="zora-storage-details"'));
	assert.ok(archTop.includes('data-st-clean="timeslice_archive"'), 'enabled timeslice_archive must appear at top level');

	// 3) Legacy non-sqlite_only mode retains flat list without <details>
	const flat = sysMod.buildStorageParts({ sqlite_only: false, items: sampleItems });
	assert.ok(!flat.listHtml.includes('<details class="zora-storage-details"'), 'non-sqlite_only mode must keep flat storage list');
});

check('P6.57 Merged Custom DSCP Rules card: 5-tier selector, (ip,dscp) multi-tier dedup, note field, and preserved IDs', () => {
	const qosSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings/qos.js'), 'utf8');
	const sysSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings/system.js'), 'utf8');
	const settingsSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings.js'), 'utf8');

	// 1) Merged full-width card directly below #zora-q-dep-banner with both subsections and preserved IDs
	assert.ok(
		qosSrc.includes("id: 'zora-q-custom-dscp-card'") &&
		qosSrc.includes("L('自定义 DSCP 规则', 'Custom DSCP Rules')") &&
		!qosSrc.includes("L('游戏优先', 'Game UDP')") &&
		!qosSrc.includes("L('DSCP 规则', 'DSCP Rules')"),
		'qos.js must merge Game UDP and DSCP Rules into one Custom DSCP Rules card'
	);
	for (const id of [
		'zora-q-game-sw', 'zora-q-game-help-btn', 'zora-q-game-guide', 'zora-q-game-devs',
		'zora-q-game-pick', 'zora-q-game-add', 'zora-q-game-iv', 'zora-q-game-save',
		'zora-q-game-dry', 'zora-q-game-dry-box', 'zora-q-dev', 'zora-q-app', 'zora-q-dscp', 'zora-q-add'
	]) {
		assert.ok(qosSrc.includes(id), `qos.js must preserve element id ${id}`);
	}

	// 2) 5-tier DSCP selector (ef/cs4/af41/cs0/cs1), note input, and ip|dscp deduplication
	assert.ok(
		qosSrc.includes('data-f="dscp"') &&
		qosSrc.includes('data-f="note"') &&
		qosSrc.includes("var dedupKey = ip + '|' + dscp;") &&
		qosSrc.includes("v: 'ef'") && qosSrc.includes("v: 'cs4'") &&
		qosSrc.includes("v: 'af41'") && qosSrc.includes("v: 'cs0'") && qosSrc.includes("v: 'cs1'"),
		'qos.js must expose 5-tier DSCP selector, note input, and (ip, dscp) dedup'
	);

	// 3) system.js feature toggle keeps key game_qos with updated Custom DSCP Rules label; settings.js skips dirty on subsection B selects
	assert.ok(
		sysSrc.includes("{ k: 'game_qos',  t: L('自定义 DSCP 规则', 'Custom DSCP Rules')"),
		'system.js feature toggle must keep key game_qos with Custom DSCP Rules label'
	);
	assert.ok(
		settingsSrc.includes("'zora-q-dev': 1") &&
		settingsSrc.includes("'zora-q-app': 1") &&
		settingsSrc.includes("'zora-q-dscp': 1"),
		'settings.js SKIP_DIRTY must exclude subsection B selectors inside merged Custom DSCP Rules card'
	);
});

await checkAsync('P6.58 Choreographed module drawer, QoS App Groups card, and Guard searchable grouped combobox', async () => {
	const modulesSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings/modules.js'), 'utf8');
	const qosSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings/qos.js'), 'utf8');
	const guardSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings/guard.js'), 'utf8');
	const cssSrc = fs.readFileSync(CASCADE_CSS_PATH, 'utf8');

	// 1) Choreographed module settings jump & smooth right-drawer transition
	for (const tok of [
		'data-mod-card="', '_cancelPendingDrawer', '_pendingDrawerTimer', '_pendingDrawerRaf',
		'is-mod-focus', 'prefers-reduced-motion: reduce', 'reduced ? 0 : 210',
		'requestAnimationFrame', 'void drawer.offsetWidth'
	]) {
		assert.ok(modulesSrc.includes(tok), `modules.js missing choreographed drawer token: ${tok}`);
	}
	assert.ok(
		cssSrc.includes('translateX(100%) scale(0.985)') &&
		cssSrc.includes('translateX(0) scale(1)') &&
		cssSrc.includes('transform 340ms cubic-bezier(0.22, 1, 0.36, 1)') &&
		cssSrc.includes('.zora-mod-card.is-mod-focus') &&
		cssSrc.includes('@keyframes zoraModFocusRing'),
		'cascade.css must refine .zora-mod-drawer scale/340ms curve and .zora-mod-card.is-mod-focus ring'
	);

	// Runtime check: pending module jump clears flag, defers open via timer + double rAF, focuses card, and cancels cleanly
	const timers = createFakeTimers();
	const rafQueue = [];
	let rafSeq = 0;
	const sbMod = createLuciSandbox();
	sbMod.ctx.setTimeout = timers.setTimeout;
	sbMod.ctx.clearTimeout = timers.clearTimeout;
	sbMod.ctx.requestAnimationFrame = (fn) => { const id = ++rafSeq; rafQueue.push({ id, fn }); return id; };
	sbMod.ctx.cancelAnimationFrame = (id) => { const i = rafQueue.findIndex((x) => x.id === id); if (i >= 0) rafQueue.splice(i, 1); };
	const modProto = sbMod.load('zora.settings.modules');
	const ctrl = Object.create(modProto);
	ctrl.section = 'modules';
	ctrl.bodyEl = makeFakeElement('div');
	const fakeCard = makeFakeElement('article');
	let scrolled = false;
	fakeCard.scrollIntoView = () => { scrolled = true; };
	ctrl.bodyEl.querySelector = (sel) => sel.includes('data-mod-card="zora.autodirect"') ? fakeCard : null;
	let openedAd = 0;
	ctrl._openAutoDirectConfig = () => { openedAd++; };
	ctrl.modulesData = { available: true, modules: [{ id: 'zora.autodirect', name: 'Auto-Direct', kind: 'l1', enabled: true, verified: true }], error: '' };
	sbMod.ctx.window.__zoraPendingModuleConfig = 'zora.autodirect';
	ctrl.paintModules();
	assert.equal(sbMod.ctx.window.__zoraPendingModuleConfig, null, 'paintModules must consume __zoraPendingModuleConfig immediately');
	assert.equal(openedAd, 0, 'paintModules must NOT synchronously open drawer before 210ms settle + double rAF');
	assert.equal(scrolled, true, 'paintModules must scroll target [data-mod-card] into view');
	assert.equal(fakeCard.classList.contains('is-mod-focus'), true, 'paintModules must add .is-mod-focus breadcrumb to target card');
	timers.advance(210);
	assert.equal(openedAd, 0, 'drawer must wait for double rAF after 210ms timer');
	assert.equal(rafQueue.length, 1, 'first rAF must be queued after 210ms');
	rafQueue.shift().fn();
	assert.equal(openedAd, 0, 'drawer must wait for second rAF');
	assert.equal(rafQueue.length, 1, 'second rAF must be queued');
	rafQueue.shift().fn();
	assert.equal(openedAd, 1, 'drawer must open after 210ms + double rAF');
	timers.advance(900);
	assert.equal(fakeCard.classList.contains('is-mod-focus'), false, '.is-mod-focus must clear after 900ms');

	// Verify cancellation prevents stale open
	sbMod.ctx.window.__zoraPendingModuleConfig = 'zora.autodirect';
	ctrl.paintModules();
	ctrl._closeConfigDrawer();
	timers.advance(300);
	while (rafQueue.length) rafQueue.shift().fn();
	assert.equal(openedAd, 1, '_closeConfigDrawer must cancel any pending choreographed open');

	// 2) QoS #zora-qos-appgroups-card right after #zora-sig-mgr-card with 9 canonical preset categories + custom groups
	const sigIdx = qosSrc.indexOf("id: 'zora-sig-mgr-card'");
	const agIdx = qosSrc.indexOf("id: 'zora-qos-appgroups-card'");
	const dscpIdx = qosSrc.indexOf("id: 'zora-q-custom-dscp-card'");
	assert.ok(sigIdx > 0 && agIdx > sigIdx && dscpIdx > agIdx, '#zora-qos-appgroups-card must sit between #zora-sig-mgr-card and #zora-q-custom-dscp-card');
	for (const cat of ['game', 'video', 'social', 'music', 'shopping', 'work', 'ai', 'cloud', 'dev']) {
		assert.ok(qosSrc.includes(`'preset:${cat}'`), `qos.js missing canonical preset category preset:${cat}`);
		assert.ok(guardSrc.includes(`'preset:${cat}'`), `guard.js missing canonical preset category preset:${cat}`);
	}
	assert.ok(qosSrc.includes('data-qag-edit') && qosSrc.includes('data-qag-del') && qosSrc.includes('bound_policies'), 'qos.js App Groups must support edit, delete, and bound_policies badge');
	assert.ok(!qosSrc.includes('callAppQuotaSet') && !qosSrc.includes('callAppQuotaBonus'), 'qos.js App Groups must stay clean with zero quota duration/bonus UI');

	// 3) Guard Curfew App Blocking searchable grouped combobox & blocked_app_groups
	assert.ok(!guardSrc.includes('zora-g-pol-app-pool'), 'guard.js must replace old flat #zora-g-pol-app-pool chip wall with floating combobox');
	for (const tok of [
		'zora-app-combo', 'id="zora-g-pol-app-search"', 'role="combobox"', 'aria-expanded="false"',
		'aria-autocomplete="list"', 'id="zora-g-pol-app-toggle"', 'id="zora-g-pol-app-menu"',
		'data-pol-grp', 'data-pol-gdel', 'data-pol-custom', 'data-pol-goto-ag',
		'blocked_app_groups', 'polSelectedGroups', 'zora-cselect-menu', 'ArrowDown', 'ArrowUp'
	]) {
		assert.ok(guardSrc.includes(tok), `guard.js missing searchable grouped combobox token: ${tok}`);
	}
});

check('P6.59 Design System v1 invariants: DESIGN.md, dual-material primitives, zero undefined tokens, zero "+" action prefixes, and smooth storage details', () => {
	const designPath = path.join(REPO_ROOT, 'DESIGN.md');
	const agentsSrc = fs.readFileSync(path.join(REPO_ROOT, 'AGENTS.md'), 'utf8');
	const cssSrc = fs.readFileSync(CASCADE_CSS_PATH, 'utf8');
	const menuSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'menu-zora.js'), 'utf8');

	// 1) DESIGN.md exists and AGENTS.md links to it
	assert.ok(fs.existsSync(designPath) && fs.statSync(designPath).size > 0, 'DESIGN.md must exist and be non-empty');
	assert.ok(agentsSrc.includes('[DESIGN.md](DESIGN.md)'), 'AGENTS.md must link to [DESIGN.md](DESIGN.md)');

	// 2) Zero banned undefined CSS tokens in cascade.css
	for (const banned of ['var(--ink-tertiary', 'var(--border-subtle', 'var(--surface-raised', 'var(--surface-panel']) {
		assert.ok(!cssSrc.includes(banned), `cascade.css must not reference undefined token ${banned}`);
	}

	// 3) Dual-material primitive tokens across flat (before liquid section) and liquid modes, plus canonical primitive rules
	const liquidIdx = cssSrc.indexOf('html[data-zora-surface="liquid"]');
	assert.ok(liquidIdx > 0, 'cascade.css must define html[data-zora-surface="liquid"]');
	const flatSlice = cssSrc.slice(0, liquidIdx);
	const liquidSlice = cssSrc.slice(liquidIdx);
	for (const tok of ['--z-sheen-bg:', '--z-sheen-border:', '--z-sheen-shadow:', '--z-banner-bg:', '--z-banner-shadow:']) {
		const flatHits = flatSlice.split(tok).length - 1;
		const liquidHits = liquidSlice.split(tok).length - 1;
		assert.ok(flatHits >= 2, `cascade.css flat mode must define ${tok} for light & dark (found ${flatHits})`);
		assert.ok(liquidHits >= 2, `cascade.css liquid mode must define ${tok} for light & dark (found ${liquidHits})`);
	}
	for (const sel of ['.z-status {', '.z-status-dot {', '.z-tag {', '.z-chip {', '.z-chip.is-grp {', '.z-banner {', '.z-banner-dot {', '.z-empty']) {
		assert.ok(cssSrc.includes(sel), `cascade.css must define canonical primitive selector ${sel}`);
	}
	// .z-banner must not flood background with soft semantic tints
	const bannerRules = cssSrc.match(/\.z-banner[^{]*\{[^}]*\}/g) || [];
	assert.ok(bannerRules.length >= 2, 'cascade.css must contain .z-banner rules');
	for (const rule of bannerRules) {
		for (const flood of ['--ok-soft', '--warn-soft', '--danger-soft', '--accent-soft']) {
			assert.ok(!rule.includes(flood), `.z-banner rule must not flood background with ${flood}: ${rule}`);
		}
	}

	// 4) Zero literal "+ " action prefixes on buttons/labels in i18n, bento, and settings modules
	const actionFiles = [
		'zora/i18n.js',
		'zora/overview/bento.js',
		'zora/settings/guard.js',
		'zora/settings/qos.js',
		'zora/settings/feeds.js',
		'zora/settings/notify.js',
		'zora/settings/wg.js'
	];
	const bannedPrefixes = [
		'+ 添加', '+ 新增', '+ 新建', '+ 放行', '+ 一键', '+ 下载',
		'+ Add ', '+ New ', '+ Allow', '+ Download', '+ Manage '
	];
	for (const rel of actionFiles) {
		const src = fs.readFileSync(path.join(RESOURCES_DIR, rel), 'utf8');
		for (const pfx of bannedPrefixes) {
			assert.ok(!src.includes(`'${pfx}`) && !src.includes(`"${pfx}`), `${rel} must not contain literal action prefix "${pfx}"`);
		}
	}

	// 5) menu-zora.js binds smooth <details> animation on .zora-storage-details
	const smoothMatch = menuSrc.match(/function\s+bindSmoothDetails\s*\([^)]*\)\s*\{[\s\S]*?\n\}/);
	assert.ok(smoothMatch, 'menu-zora.js must define bindSmoothDetails()');
	assert.ok(smoothMatch[0].includes('zora-storage-details'), 'menu-zora.js bindSmoothDetails() must include zora-storage-details');

	// 6) .z-chip.is-allow Light+Dark accents, zero fractional font-weights, zero bare .z-status text nodes, and AbortController cleanup
	assert.ok(cssSrc.includes('.z-chip.is-allow {') && cssSrc.includes('html[data-zora-mode="dark"] .z-chip.is-allow'), 'cascade.css must define .z-chip.is-allow for Light and Dark modes');
	assert.ok(!/font-weight:\s*(450|550|650)\b/.test(cssSrc), 'cascade.css must not use fractional font-weight 450/550/650');
	const statusFiles = [
		'luci-theme-zora/htdocs/luci-static/resources/zora/module_sdui.js',
		'luci-theme-zora/htdocs/luci-static/resources/zora/settings/guard.js',
		'luci-theme-zora/htdocs/luci-static/resources/zora/settings/logs.js',
		'luci-theme-zora/htdocs/luci-static/resources/zora/settings/modules.js',
		'luci-theme-zora/htdocs/luci-static/resources/zora/settings/system.js',
		'luci-theme-zora/htdocs/luci-static/resources/zora/settings/wg.js',
		'demo/modules/ap_ssh.js'
	];
	for (const rel of statusFiles) {
		const src = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
		assert.ok(!/<span class="z-status-dot[^"]*"[^>]*><\/span>(?!<span\b)/.test(src), `${rel} must wrap .z-status label text in <span>`);
	}
	const settingsRootSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings.js'), 'utf8');
	assert.ok(settingsRootSrc.includes('this._evAbort = (typeof AbortController === \'function\') ? new AbortController() : null;') && settingsRootSrc.includes('this._evAbort.abort();'), 'settings.js must manage window listeners with AbortController');
	assert.ok(/zora:subview-changed[\s\S]{0,300}?clearInterval\(self\._updPollTimer\)/.test(settingsRootSrc), 'settings.js must clear _updPollTimer on zora:subview-changed when leaving settings');
});

await checkAsync('P6.60 Zero-Drift Global Search Coverage: all Settings tabs/cards, Logs subtabs, runtime WidgetCatalog/L2 modules, Gateway quick actions & full device search', async () => {
	const sb = createLuciSandbox();
	const shared = sb.load('zora.settings.shared');
	const zsearch = sb.load('zora.search_index');
	const zrpc = sb.load('zora.rpc');
	const zi18n = sb.load('zora.i18n');
	const menu = sb.load('menu-zora');
	const menuSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'menu-zora.js'), 'utf8');
	const overviewSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'view/zora/overview.js'), 'utf8');
	const i18nSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/i18n.js'), 'utf8');

	// 0) Fix stale i18n settings.notify_full copy & hardReload includes search_index.js
	assert.ok(!String(zi18n.DICT.zh['settings.notify_full']).includes('自动直连') && !String(zi18n.DICT.en['settings.notify_full']).includes('Auto-Direct'), 'settings.notify_full must no longer reference Auto-Direct');
	assert.ok(menuSrc.includes("'/luci-static/resources/zora/search_index.js'"), 'menu-zora.js hardReload must include zora/search_index.js');

	// 1) Every search manifest entry has non-empty bilingual zh/en titles, keywords, tab, anchor
	const cards = zsearch.SETTINGS_CARDS;
	assert.ok(Array.isArray(cards) && cards.length >= 30, `SETTINGS_CARDS must list all settings cards (got ${cards && cards.length})`);
	const entryIdSet = new Set();
	const anchorByTab = new Map();
	for (const c of cards) {
		assert.ok(c && typeof c.id === 'string' && c.id.trim(), 'every search entry needs non-empty id');
		assert.ok(!entryIdSet.has(c.id), `duplicate search entry id: ${c.id}`);
		entryIdSet.add(c.id);
		assert.ok(typeof c.tab === 'string' && shared.SECTION_IDS.includes(c.tab), `search entry ${c.id} has invalid tab: ${c.tab}`);
		assert.ok(typeof c.anchor === 'string' && c.anchor.trim(), `search entry ${c.id} missing anchor`);
		assert.ok(typeof c.zh === 'string' && c.zh.trim().length > 0, `search entry ${c.id} missing zh title`);
		assert.ok(typeof c.en === 'string' && c.en.trim().length > 0, `search entry ${c.id} missing en title`);
		assert.ok(typeof c.keywords === 'string' && c.keywords.trim().length > 0, `search entry ${c.id} missing keywords`);
		if (!anchorByTab.has(c.tab)) anchorByTab.set(c.tab, new Set());
		anchorByTab.get(c.tab).add(c.anchor);
	}

	// 2) Every SECTION_IDS tab in shared.js exists in getZoraTabs() AND in SETTINGS_CARDS
	for (const sec of shared.SECTION_IDS) {
		assert.ok(menuSrc.includes(`id: 'settings:${sec}'`), `menu-zora.js getZoraTabs() missing settings:${sec}`);
		assert.ok(anchorByTab.has(sec) && anchorByTab.get(sec).size > 0, `zora/search_index.js missing card entries for tab: ${sec}`);
	}

	// 3) Every static settings card across all 9 zora/settings/*.js files has an explicit id AND matching anchor in SETTINGS_CARDS
	const IGNORED_CARD_IDS = new Set(['zora-modules-unavailable', 'zora-modules-empty', 'zora-ad-set-card', 'zora-ext-mod-set-card']);
	function extractSecCardIds(src, tabFile) {
		const found = [];
		const re = /\bsecCard\s*\(/g;
		let m;
		while ((m = re.exec(src)) !== null) {
			// Skip function definition/export lines
			const before = src.slice(Math.max(0, m.index - 20), m.index);
			if (/\bfunction\s+$/.test(before)) continue;
			// Walk balanced parens to capture the full secCard(...) call
			let depth = 1, i = m.index + m[0].length, inStr = null, escNext = false;
			while (i < src.length && depth > 0) {
				const ch = src[i++];
				if (escNext) { escNext = false; continue; }
				if (inStr) {
					if (ch === '\\') escNext = true;
					else if (ch === inStr) inStr = null;
					continue;
				}
				if (ch === '\'' || ch === '"' || ch === '`') inStr = ch;
				else if (ch === '(') depth++;
				else if (ch === ')') depth--;
			}
			const callText = src.slice(m.index, i);
			let idMatch = callText.match(/\bid\s*:\s*['"]([a-zA-Z0-9_-]+)['"]/);
			if (!idMatch) {
				// Allow options variable like `adPresetsOpts` defined immediately above with `{ id: '...' }`
				const varArg = callText.match(/,\s*([a-zA-Z_$][a-zA-Z0-9_$]*)\s*\)$/);
				if (varArg) {
					const declRe = new RegExp(`\\b${varArg[1]}\\s*=\\s*\\{[^}]*\\bid\\s*:\\s*['"]([a-zA-Z0-9_-]+)['"]`);
					const dm = src.slice(Math.max(0, m.index - 400), m.index).match(declRe);
					if (dm) idMatch = dm;
				}
			}
			assert.ok(idMatch, `${tabFile} has a secCard(...) without an explicit DOM id: ${callText.slice(0, 140)}`);
			found.push(idMatch[1]);
		}
		return found;
	}
	function extractArticleCardIds(src, tabFile) {
		const found = [];
		const re = /<article\b[^>]*class="[^"]*\bzora-set-card\b[^"]*"[^>]*>/g;
		let m;
		while ((m = re.exec(src)) !== null) {
			const tag = m[0];
			// Ignore dynamic per-module cards and drawer cards
			if (tag.includes('data-module-card') || tag.includes('zora-mod-drawer-card')) continue;
			const idMatch = tag.match(/\bid="([a-zA-Z0-9_-]+)"/);
			assert.ok(idMatch, `${tabFile} has a static <article class="...zora-set-card..."> without an explicit DOM id: ${tag}`);
			if (!IGNORED_CARD_IDS.has(idMatch[1])) found.push(idMatch[1]);
		}
		return found;
	}

	const allDiscoveredAnchors = new Set();
	for (const sec of shared.SECTION_IDS) {
		const rel = `zora/settings/${sec}.js`;
		const tabSrc = fs.readFileSync(path.join(RESOURCES_DIR, rel), 'utf8');
		const ids = [...new Set([...extractSecCardIds(tabSrc, rel), ...extractArticleCardIds(tabSrc, rel)])];
		const registered = anchorByTab.get(sec) || new Set();
		for (const cardId of ids) {
			allDiscoveredAnchors.add(cardId);
			assert.ok(registered.has(cardId), `Zero-drift violation: card #${cardId} in ${rel} is missing from zora/search_index.js SETTINGS_CARDS!`);
		}
		// Bidirectional check: every registered anchor for this tab must exist in the tab's source
		for (const anc of registered) {
			assert.ok(
				tabSrc.includes(`id="${anc}"`) || tabSrc.includes(`id: '${anc}'`) || tabSrc.includes(`id: "${anc}"`),
				`Zero-drift violation: anchor #${anc} registered for tab "${sec}" in zora/search_index.js does not exist in ${rel}`
			);
		}
	}
	assert.ok(allDiscoveredAnchors.size >= 30, `expected >= 30 static settings cards across 9 tabs (found ${allDiscoveredAnchors.size})`);

	// 4) Every logs subtab (events, dns, flows) has a search entry
	for (const sub of ['events', 'dns', 'flows']) {
		const hit = cards.find((c) => c.tab === 'logs' && c.subtab === sub);
		assert.ok(hit, `zora/search_index.js missing logs subtab entry for "${sub}"`);
	}

	// 5) Runtime auto-indexing in menu-zora.js:
	//    (a) Every WIDGET_DEFS entry is indexed via getWidgetCatalog()
	//    (b) Calling registerDynamicWidget() automatically appears in buildCommandList()
	//    (c) window.__zoraModuleListCache automatically appears in buildCommandList()
	//    (d) filterCommands() matches across full device list (> 24) while capping empty query cleanly
	const bus = installTestEventBus(sb.ctx);
	const shellInst = Object.create(menu);
	shellInst.routes = [];
	shellInst._cmdProviders = {};
	shellInst.zoraVersion = '4.6.1';
	shellInst.isZoraRoute = () => true;
	shellInst.currentZoraTab = () => 'dashboard';
	shellInst.navigateZoraSubView = () => {};
	shellInst.renderCommandResults = () => {};

	const baseCmds = shellInst.buildCommandList();
	const catalogIds = zrpc.getWidgetCatalog().map((w) => w.id);
	assert.ok(catalogIds.length >= 15, `expected >= 15 built-in widgets in WIDGET_DEFS (got ${catalogIds.length})`);
	for (const wid of catalogIds) {
		assert.ok(baseCmds.some((it) => it.id === `widget:${wid}`), `buildCommandList() missing Dashboard card widget:${wid}`);
	}
	for (const c of cards) {
		assert.ok(baseCmds.some((it) => it.id === c.id), `buildCommandList() missing settings manifest entry ${c.id}`);
	}

	// Register a dynamic L2/SDUI widget at runtime -> must auto-appear without editing search_index.js or menu-zora.js
	zrpc.registerDynamicWidget({
		id: 'game_boost_sdui',
		title: { zh: '游戏加速', en: 'Game Boost' },
		badge: 'L2',
		desc: { zh: 'UDP 加速状态', en: 'UDP boost status' },
		extModId: 'zora.game.boost'
	});
	sb.ctx.window.__zoraModuleListCache = [
		{ id: 'zora.ap.ssh', name: 'AP SSH Monitor', kind: 'l2', description: 'Wi-Fi AP telemetry' },
		{ id: 'zora.game.boost', name: 'Game Boost', kind: 'l2', description: 'Latency optimizer' }
	];
	const dynCmds = shellInst.buildCommandList();
	assert.ok(dynCmds.some((it) => it.id === 'widget:game_boost_sdui'), 'registerDynamicWidget must auto-appear in buildCommandList()');
	const apModCmd = dynCmds.find((it) => it.id === 'mod:zora.ap.ssh');
	assert.ok(apModCmd && dynCmds.some((it) => it.id === 'mod:zora.game.boost'), 'installed L2 modules in __zoraModuleListCache must auto-appear in buildCommandList()');

	// Executing an installed module entry must set __zoraPendingModuleConfig & dispatch zora:open-settings { tab: 'modules' }
	const dispatched = [];
	sb.ctx.addEventListener('zora:open-settings', (ev) => dispatched.push(ev.detail));
	sb.ctx.addEventListener('zora:open-logs', (ev) => dispatched.push({ logs: ev.detail }));
	apModCmd.run();
	assert.equal(sb.ctx.window.__zoraPendingModuleConfig, 'zora.ap.ssh', 'executing module command must set __zoraPendingModuleConfig');
	assert.ok(dispatched.some((d) => d && d.tab === 'modules'), 'executing module command must dispatch zora:open-settings tab=modules');

	// Executing a logs subtab entry dispatches zora:open-logs { subtab: 'dns' }
	const dnsLogCmd = dynCmds.find((it) => it.id === 'logs:dns');
	assert.ok(dnsLogCmd, 'buildCommandList() must contain logs:dns');
	dnsLogCmd.run();
	assert.ok(dispatched.some((d) => d && d.logs && d.logs.subtab === 'dns'), 'executing logs:dns must dispatch zora:open-logs subtab=dns');

	// Full device search beyond old 24-device slice + crisp empty-query cap
	shellInst.registerCommandProvider('overview', () => {
		const devs = [];
		for (let i = 1; i <= 60; i++) {
			devs.push({
				id: `dev:00:11:22:33:44:${String(i).padStart(2, '0')}`,
				icon: 'device',
				group: 'LAN Clients',
				title: `Device-${i}`,
				kbd: `192.168.1.${100 + i}`,
				search: `device-${i} 192.168.1.${100 + i} 00:11:22:33:44:${String(i).padStart(2, '0')}`,
				run: () => {}
			});
		}
		return devs;
	});
	shellInst.filterCommands('');
	assert.ok(shellInst.cmdFiltered.length <= 48, `unqueried Cmd+K view must stay crisp (got ${shellInst.cmdFiltered.length})`);
	shellInst.filterCommands('Device-57');
	assert.ok(shellInst.cmdFiltered.some((it) => it.title === 'Device-57'), 'queried Cmd+K must search full device inventory beyond 24');

	// 6) Overview Gateway quick actions (ipv6, panic, sync, adblock) & no slice(0, 24) pre-truncation
	const provIdx = overviewSrc.indexOf("registerCommandProvider('overview'");
	assert.ok(provIdx > 0, 'overview.js must register overview command provider');
	const provSlice = overviewSrc.slice(provIdx, provIdx + 2800);
	for (const actId of ['gw:ipv6', 'gw:panic', 'gw:sync', 'gw:adblock']) {
		assert.ok(provSlice.includes(`'${actId}'`), `overview.js command provider missing Gateway quick action ${actId}`);
	}
	assert.ok(provSlice.includes('handleToggleIpv6'), 'gw:ipv6 must invoke handleToggleIpv6');
	assert.ok(!provSlice.includes('.slice(0, 24)'), 'overview.js must not pre-truncate devInv.slice(0, 24)');
	assert.ok(provSlice.includes('d.alias') && provSlice.includes('d.device_type') && provSlice.includes('d.ingress'), 'overview.js device search must index alias, device_type, and ingress');
	assert.ok(i18nSrc.includes("'settings.notify_full': ['通知、日报与告警阈值', 'Alerts, Digest & Thresholds']"), 'i18n.js must update settings.notify_full');
});

await checkAsync('P6.61 L2 Module Version History Modal UX Polish: multiline pre-line, auto-load catalog on idle, and current/.prev changelog cross-match', async () => {
	const cssSrc = fs.readFileSync(CASCADE_CSS_PATH, 'utf8');
	assert.ok(/\.zora-mod-ver-sub\s*\{[^}]*white-space:\s*pre-line;[^}]*\}/.test(cssSrc), 'cascade.css .zora-mod-ver-sub must set white-space: pre-line');
	assert.ok(/\.zora-mod-ver-sub\s*\{[^}]*line-height:\s*1\.5;[^}]*\}/.test(cssSrc), 'cascade.css .zora-mod-ver-sub must set line-height: 1.5');

	const sb = createLuciSandbox();
	const modRes = sb.load('zora.settings.modules', ['buildVersionModalHtml']);
	const { buildVersionModalHtml } = modRes.locals;

	// Cross-match changelogs for both current installed version and .prev snapshot (incl. top-level catItem.version + catItem.versions[])
	const matchedHtml = buildVersionModalHtml(
		{ id: 'zora.ap.ssh', name: 'AP SSH', version: '1.2.0', has_prev: true, prev_version: '1.1.0', verified: true },
		{
			id: 'zora.ap.ssh',
			version: '1.2.0',
			changelog: 'Line 1: MLO telemetry\nLine 2: Faster SSH poll',
			versions: [
				{ version: '1.1.0', changelog: 'Prev fix: dual-band SNR' },
				{ version: '1.0.0', changelog: 'Initial release' }
			]
		},
		{ status: 'loaded', verified: true, modules: [] }
	);
	assert.ok(matchedHtml.includes('Line 1: MLO telemetry\nLine 2: Faster SSH poll'), 'current installed version row must display matching changelog from catalog');
	assert.ok(matchedHtml.includes('Prev fix: dual-band SNR'), 'local .prev snapshot row must display matching changelog from catalog');

	// Muted fallback when loaded catalog has no changelog for current/.prev
	const emptyHtml = buildVersionModalHtml(
		{ id: 'zora.ap.ssh', name: 'AP SSH', version: '0.5.0', has_prev: true, prev_version: '0.4.0', verified: true },
		{ id: 'zora.ap.ssh', version: '1.0.0', changelog: 'Latest only', versions: [] },
		{ status: 'loaded', verified: true, modules: [] }
	);
	assert.ok(emptyHtml.includes('暂无更新说明') || emptyHtml.includes('No release notes'), 'empty changelog rows must display muted No release notes fallback');

	// openModuleVersions auto-triggers loadCatalog(false) when catalogData.status === 'idle' and repaints open modal
	const fakeModal = makeFakeElement('div'), fakeBackdrop = makeFakeElement('div');
	sb.ctx.document.getElementById = (id) => (id === 'zora-mod-ver-modal' ? fakeModal : (id === 'zora-mod-ver-backdrop' ? fakeBackdrop : null));
	const ctrl = Object.create(modRes.exports);
	ctrl.section = 'modules';
	ctrl.bodyEl = makeFakeElement('div');
	ctrl.modulesData = { available: true, modules: [{ id: 'zora.ap.ssh', name: 'AP SSH', version: '1.2.0', has_prev: true, prev_version: '1.1.0', verified: true }], error: '' };
	ctrl.catalogData = { status: 'idle', url: '', modules: [], sources: [], source_results: null, activeSource: 'all', sourcesOpen: false, sourcesLoaded: false, verified: false, error: '' };
	let loadCalls = [];
	ctrl.loadCatalog = (forceRefresh) => {
		loadCalls.push(forceRefresh);
		ctrl.catalogData = Object.assign({}, ctrl.catalogData, {
			status: 'loaded',
			verified: true,
			modules: [{ id: 'zora.ap.ssh', version: '1.2.0', changelog: 'Auto-loaded release note', versions: [{ version: '1.1.0', changelog: 'Auto-loaded prev note' }] }]
		});
		return Promise.resolve();
	};
	ctrl.openModuleVersions('zora.ap.ssh');
	await flushMicrotasks();
	assert.deepEqual(loadCalls, [false], 'openModuleVersions must auto-trigger loadCatalog(false) when catalog status is idle');
	assert.ok(fakeModal.innerHTML.includes('Auto-loaded release note') && fakeModal.innerHTML.includes('Auto-loaded prev note'), 'openModuleVersions must re-paint open modal after auto-loading catalog');
});

check('P6.62 Gateway (orb) Adaptive 3-Column Hairline Tree-Grid, header order, 6/6 dynamic services, and proxy_dns contract', () => {
	const ovSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'view/zora/overview.js'), 'utf8');
	const cssSrc = fs.readFileSync(CASCADE_CSS_PATH, 'utf8');

	// 1) Header title row: flush-left without .zora-orb-stage / #zora-orb; #zora-orb-status-pill directly precedes #zora-orb-ver inside .orb-title-meta beside #zora-orb-live-tag
	assert.ok(!ovSrc.includes('zora-orb-stage') && !ovSrc.includes("'id': 'zora-orb'") && !ovSrc.includes('SVG_GATEWAY_HOST'), 'overview.js Gateway header must not render redundant .zora-orb-stage / #zora-orb icon box');
	assert.ok(!cssSrc.includes('.zora-orb-stage') && !cssSrc.includes('.zora-gw-icon'), 'cascade.css must remove dead .zora-orb-stage and .zora-gw-icon box rules');
	assert.ok(ovSrc.includes("'class': 'orb-hero-band', 'id': 'zora-orb-hero', 'data-gw-state': 'healthy', 'data-orb-state': 'healthy'"), 'overview.js .orb-hero-band must carry data-gw-state and data-orb-state');
	const titleRowIdx = ovSrc.indexOf("E('div', { 'class': 'orb-title-row' }");
	assert.ok(titleRowIdx > 0, '.orb-title-row markup missing in overview.js');
	const titleRowSlice = ovSrc.slice(titleRowIdx, titleRowIdx + 900);
	const titlePos = titleRowSlice.indexOf("'id': 'zora-orb-title'");
	const pillPos = titleRowSlice.indexOf("'id': 'zora-orb-status-pill'");
	const metaPos = titleRowSlice.indexOf("'class': 'orb-title-meta'");
	const verPos = titleRowSlice.indexOf("'id': 'zora-orb-ver'");
	const livePos = titleRowSlice.indexOf("'id': 'zora-orb-live-tag'");
	assert.ok(titlePos > 0 && pillPos > titlePos && metaPos > pillPos && verPos > metaPos && livePos > verPos,
		'orb-title-row order must be #zora-orb-title -> #zora-orb-status-pill -> .orb-title-meta(#zora-orb-ver, #zora-orb-live-tag)');

	// 2) Adaptive 3-Column Hairline Tree-Grid group order: WAN -> LAN -> DNS · Dnsmasq -> NAT · STUN
	const treeStart = ovSrc.indexOf('<div class="orb-tree tabular">');
	const treeEnd = ovSrc.indexOf("specsEl.setAttribute('data-gw-lang'", treeStart);
	assert.ok(treeStart > 0 && treeEnd > treeStart, '.orb-tree container missing in overview.js');
	const treeSlice = ovSrc.slice(treeStart, treeEnd);
	const wanPos = treeSlice.indexOf('data-gw-grp="wan"');
	const lanPos = treeSlice.indexOf('data-gw-grp="lan"');
	const dnsPos = treeSlice.indexOf('DNS · Dnsmasq');
	const natPos = treeSlice.indexOf('NAT · STUN');
	assert.ok(wanPos > 0 && lanPos > wanPos && dnsPos > lanPos && natPos > dnsPos,
		'orb-tree group order must be WAN -> LAN -> DNS · Dnsmasq -> NAT · STUN');
	assert.ok(treeSlice.includes('data-gw="dns-up-row"') && treeSlice.includes('data-gw="dns-proxy-row"'),
		'DNS group must include adaptive Direct DNS and Proxy DNS rows');
	assert.ok(!ovSrc.includes('orb-net-rows') && !ovSrc.includes('orb-v6-copy'),
		'legacy flat .orb-net-rows and redundant .orb-v6-copy pill must be removed');

	// 3) Hairline tree CSS & responsive rules (no banned tokens)
	assert.ok(/\.orb-title-meta\s*\{[^}]*margin-left:\s*auto[^}]*display:\s*inline-flex/.test(cssSrc), '.orb-title-meta must right-align flex group');
	assert.ok(/\.orb-tree-row\s*\{[^}]*display:\s*grid[^}]*grid-template-columns:\s*62px minmax\(0,\s*1fr\) auto/.test(cssSrc), '.orb-tree-row must use 3-column CSS Grid');
	assert.ok(/\.orb-tree-row::before\s*\{/.test(cssSrc) && /\.orb-tree-row\.is-last::before\s*\{/.test(cssSrc) && /\.orb-tree-row::after\s*\{/.test(cssSrc), 'hairline tree connectors must terminate cleanly on .is-last');
	assert.ok(/@media \(max-width: 520px\)[\s\S]{0,260}?\.orb-tree-row\s*\{[^}]*grid-template-columns:\s*52px/.test(cssSrc), 'mobile <= 520px must adjust column 1 width smoothly');

	// 4) Runtime verification of summarizeOrbServices (6/6 dynamic count), parseOrbProxyDns, and collectExtraWans
	const sb = createLuciSandbox();
	const i18nMod = sb.load('zora.i18n');
	i18nMod.setLang('zh', true);
	const ovMod = sb.load('view.zora.overview', ['summarizeOrbServices', 'parseOrbProxyDns', 'collectExtraWans']);
	const { summarizeOrbServices, parseOrbProxyDns, collectExtraWans } = ovMod.locals;

	const sixSvcs = [
		{ id: 'honk', label: 'Honk', ok: true, installed: true, optional: true },
		{ id: 'qosmate', label: 'QoS', ok: true, installed: true, optional: true },
		{ id: 'wghome', label: 'WG', ok: true, installed: true, optional: true },
		{ id: 'lucky', label: 'Lucky', ok: true, installed: true, optional: true },
		{ id: 'dnsmasq', label: 'Dnsmasq', ok: true, installed: true, optional: false },
		{ id: 'zorawatch', label: 'ZoraWatch', ok: true, installed: true, optional: false }
	];
	const sum6 = summarizeOrbServices(sixSvcs, 'Honk');
	assert.equal(sum6.installed, 6, 'all 6 installed services including zorawatch must be counted');
	assert.equal(sum6.running, 6);
	assert.equal(sum6.allOk, true);
	assert.equal(sum6.summaryTxt, '6/6 服务');

	i18nMod.setLang('en', true);
	assert.equal(summarizeOrbServices(sixSvcs, 'Honk').summaryTxt, '6/6 svcs');

	// Optional not-installed skipped; required stopped counted as down; empty honk label falls back to capProxyLbl
	const mixedSvcs = [
		{ id: 'honk', ok: true, installed: true, optional: true },
		{ id: 'wghome', label: 'WG', ok: false, state: 'not_installed', installed: false, optional: true },
		{ id: 'zorawatch', label: 'ZoraWatch', ok: false, installed: true, optional: false }
	];
	const sumMix = summarizeOrbServices(mixedSvcs, 'OpenClash');
	assert.equal(sumMix.installed, 2);
	assert.equal(sumMix.running, 1);
	assert.deepEqual(Array.from(sumMix.downNames), ['ZoraWatch']);
	assert.ok(sumMix.tipLines[0].startsWith('OpenClash:'), 'empty honk label must fall back to capProxyLbl');

	// gw.proxy_dns parsing: object, deduplicated protocols, array fallback, and empty returns null
	assert.equal(parseOrbProxyDns(null), null);
	assert.equal(parseOrbProxyDns({ engine: 'honk', upstreams: [] }), null);
	assert.equal(parseOrbProxyDns([]), null);

	i18nMod.setLang('zh', true);
	const pdObj = parseOrbProxyDns({
		engine: 'honk',
		label: 'Honk',
		upstreams: [
			{ name: 'ali', addr: 'udp://223.5.5.5:53', proto: 'UDP' },
			{ name: 'cf', addr: 'https://1.1.1.1/dns-query', proto: 'DoH' },
			{ name: 'google', addr: 'https://8.8.8.8/dns-query', proto: 'DoH' }
		]
	});
	assert.ok(pdObj, 'valid gw.proxy_dns object must parse');
	assert.equal(pdObj.mainTxt, 'Honk · 3 上游');
	assert.equal(pdObj.protoTxt, 'UDP / DoH', 'duplicate protocols must be deduplicated');
	assert.ok(pdObj.tipSub.includes('udp://223.5.5.5:53') && pdObj.tipSub.includes('https://1.1.1.1/dns-query'), 'tooltip must list all proxy DNS upstreams');

	const pdArr = parseOrbProxyDns([
		{ name: 'ali', addr: 'udp://223.5.5.5:53', proto: 'UDP' },
		{ name: 'dot-google', addr: 'tls://8.8.8.8:853' }
	]);
	assert.ok(pdArr && pdArr.mainTxt === 'ali, dot-google' && pdArr.protoTxt === 'UDP / DoT', 'array fallback must infer scheme proto and summarize names');

	// Multi-WAN capability adaptation: zero rows for single-WAN, rows only when >1 distinct active interface
	assert.equal(collectExtraWans({ wan_devs: ['eth1'] }, {}, 'pppoe-wan', 'eth1').length, 0);
	assert.equal(collectExtraWans({}, {}, 'pppoe-wan', 'eth1').length, 0);
	const dualWans = collectExtraWans({ wan_devs: [{ dev: 'eth1', ip: '1.1.1.1', up: true }, { dev: 'eth2', ip: '2.2.2.2', up: true }, { dev: 'eth3', ip: '3.3.3.3', up: false }] }, {}, 'pppoe-wan', 'eth1');
	assert.equal(dualWans.length, 1);
	assert.equal(dualWans[0].dev, 'eth2');
	assert.equal(dualWans[0].ip, '2.2.2.2');
});

await checkAsync('P6.63 Gateway WAN alignment & sub-10ms RTT, LAN VLAN tree child rows, and API Tokens card in LuCI + Standalone', async () => {
	const ovSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'view/zora/overview.js'), 'utf8');
	const cssSrc = fs.readFileSync(CASCADE_CSS_PATH, 'utf8');
	const rpcSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/rpc.js'), 'utf8');
	const sysSrc = fs.readFileSync(path.join(RESOURCES_DIR, 'zora/settings/system.js'), 'utf8');
	const themeAcl = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'luci-theme-zora/root/usr/share/rpcd/acl.d/luci-theme-zora.json'), 'utf8'));

	// 1) Task 1: WAN row unified flex alignment + sub-10ms RTT formatting
	assert.ok(/\.orb-wan-meta\s*\{[^}]*display:\s*inline-flex[^}]*align-items:\s*center[^}]*gap:\s*4px[^}]*max-width:\s*190px[^}]*line-height:\s*1\.25/.test(cssSrc),
		'cascade.css .orb-wan-meta must use inline-flex + align-items:center + gap:4px + max-width:190px + line-height:1.25');
	assert.ok(/\.orb-wan-isp\s*\{[^}]*display:\s*inline-flex[^}]*align-items:\s*center[^}]*gap:\s*5px[^}]*line-height:\s*1\.25/.test(cssSrc),
		'cascade.css .orb-wan-isp must use inline-flex + align-items:center + gap:5px + line-height:1.25');
	assert.ok(/@media \(max-width: 520px\)[\s\S]{0,260}?\.orb-wan-meta\s*\{\s*max-width:\s*140px;\s*\}/.test(cssSrc),
		'cascade.css mobile .orb-wan-meta must widen to max-width: 140px');
	assert.ok(!cssSrc.includes('.orb-wan-sep') && !cssSrc.includes('.orb-wan-ping'),
		'cascade.css must not keep dead .orb-wan-sep or .orb-wan-ping rules');
	assert.ok(ovSrc.includes('<span class="orb-net-meta orb-wan-meta tabular" data-gw="wan-meta" style="display:none"><span class="orb-wan-isp" data-gw="wan-isp"></span></span>'),
		'overview.js wan-v4-row must render .orb-wan-isp cleanly without visible #zora-gw-ping or .orb-wan-sep');
	assert.ok(!ovSrc.includes('zora-gw-ping') && !ovSrc.includes('orb-wan-sep') && !ovSrc.includes("'gw-ping'"),
		'overview.js must remove dead #zora-gw-ping, .orb-wan-sep, and gw-ping tween code');
	assert.ok(!ovSrc.includes("Math.round(Number(cnMs)) + 'ms'"),
		'overview.js must not round WAN latency with Math.round(Number(cnMs))');
	assert.ok(ovSrc.includes('fmtWanPing(Number(cnMs))') && ovSrc.includes("setTitleIf(gr.wanMeta, [wanMeta, wanV6Info].filter(Boolean).join(' · '))"),
		'overview.js must keep fmtWanPing latency inside wanMeta hover tooltip');

	const sbOv = createLuciSandbox();
	const ovMod = sbOv.load('view.zora.overview', ['fmtWanPing', 'collectLanVlans']);
	const { fmtWanPing, collectLanVlans } = ovMod.locals;
	assert.equal(fmtWanPing(0.2), '0.2ms', '0.2ms must format with 1 decimal place, never 0ms');
	assert.equal(fmtWanPing(0.04), '0.1ms', 'positive sub-0.05ms must never collapse to 0ms');
	assert.equal(fmtWanPing(1.8), '1.8ms');
	assert.equal(fmtWanPing(9.94), '9.9ms');
	assert.equal(fmtWanPing(9.96), '10ms');
	assert.equal(fmtWanPing(12.4), '12ms');
	assert.equal(fmtWanPing(0), '0ms');

	// 2) Task 2: LAN VLANs moved out of header into real LAN tree child rows
	assert.ok(!ovSrc.includes("+ ' VLAN'") && !ovSrc.includes("VLAN')"),
		'overview.js LAN header must no longer append +N VLAN suffix');
	assert.ok(ovSrc.includes("var lanLblTxt = 'LAN · ' + lanPhys;"),
		'overview.js LAN header must stay clean as LAN · <lanPhys>');
	const lanGrpStart = ovSrc.indexOf('data-gw-grp="lan"');
	const dnsGrpStart = ovSrc.indexOf('data-gw-grp="dns"');
	assert.ok(lanGrpStart > 0 && dnsGrpStart > lanGrpStart, 'LAN group must precede DNS group');
	const lanGrpSlice = ovSrc.slice(lanGrpStart, dnsGrpStart);
	assert.ok(lanGrpSlice.includes('<div class="orb-tree-extra-slot" data-gw="lan-vlan-slot" style="display:none"></div>'),
		'LAN children must include data-gw="lan-vlan-slot" extra slot');

	const explicitVlans = collectLanVlans(
		{
			lan_vlans: [
				{ dev: 'br-lan.10', ip: '192.168.10.1', subnet: '192.168.10.0/24', label: 'VLAN 10' },
				{ dev: 'eth1', ip: '10.0.0.1', subnet: '10.0.0.0/24', label: 'WAN leak' }
			]
		},
		'br-lan', 'eth0', 'pppoe-wan', 'eth1'
	);
	assert.equal(explicitVlans.length, 1, 'collectLanVlans must filter out wanPhys/wanDev entries');
	assert.equal(explicitVlans[0].label, 'VLAN 10');
	assert.equal(explicitVlans[0].ip, '192.168.10.1');
	assert.equal(explicitVlans[0].subnet, '192.168.10.0/24');

	assert.equal(
		collectLanVlans({ lan_vlans: [], lan_devs: ['br-lan', 'br-lan.20'] }, 'br-lan', 'eth0', 'pppoe-wan', 'eth1').length,
		0,
		'explicit empty gw.lan_vlans must not fall back to raw lan_devs'
	);
	const fallbackVlans = collectLanVlans(
		{ lan_devs: ['br-lan', 'eth0', 'eth1', 'pppoe-wan', 'br-lan.10', 'br-lan.20'] },
		'br-lan', 'eth0', 'pppoe-wan', 'eth1'
	);
	assert.equal(fallbackVlans.length, 2, 'fallback lan_devs must exclude primary LAN and WAN devs');
	assert.equal(fallbackVlans[0].dev, 'br-lan.10');
	assert.equal(fallbackVlans[0].label, 'VLAN 10');
	assert.equal(fallbackVlans[1].dev, 'br-lan.20');
	assert.equal(fallbackVlans[1].label, 'VLAN 20');

	// 3) Task 3: API Tokens card enabled in BOTH LuCI (ubus RPC) and Standalone (:9530 REST)
	const themeRead = themeAcl['luci-theme-zora'].read.ubus['zora.core'];
	const themeWrite = themeAcl['luci-theme-zora'].write.ubus['zora.core'];
	assert.ok(themeRead.includes('tokenlist'), 'luci-theme-zora.json read ACL must include tokenlist');
	assert.ok(themeWrite.includes('tokencreate') && themeWrite.includes('tokenrevoke'), 'luci-theme-zora.json write ACL must include tokencreate & tokenrevoke');
	assert.ok(
		rpcSrc.includes("callTokenList: ['tokenlist']") &&
		rpcSrc.includes("callTokenCreate: ['tokencreate'") &&
		rpcSrc.includes("callTokenRevoke: ['tokenrevoke', 'id', 1]"),
		'rpc.js must declare callTokenList, callTokenCreate, callTokenRevoke'
	);
	assert.ok(!/function buildApiTokensCardHtml\(\)\s*\{\s*if \(!hasStandaloneTokenApi\(\)\) return '';/.test(sysSrc),
		'settings/system.js buildApiTokensCardHtml must not hide #zora-api-tokens-card in LuCI');

	const rpcCalls = [];
	const sbSys = createLuciSandbox({
		rpcHandlers: {
			tokenlist: () => { rpcCalls.push(['tokenlist']); return { success: true, tokens: [{ id: 'tok_1', label: 'PWA', scope: 'admin' }] }; },
			tokencreate: (label, scope, ttlDays) => { rpcCalls.push(['tokencreate', label, scope, ttlDays]); return { success: true, token: 'zora_tok_secret_123' }; },
			tokenrevoke: (id) => { rpcCalls.push(['tokenrevoke', id]); return { success: true }; }
		}
	});
	const sysMod = sbSys.load('zora.settings.system', ['buildApiTokensCardHtml', 'apiListTokens', 'apiCreateToken', 'apiRevokeToken']);
	const luciCardHtml = sysMod.locals.buildApiTokensCardHtml();
	assert.ok(luciCardHtml.includes('id="zora-api-tokens-card"'), 'buildApiTokensCardHtml must render #zora-api-tokens-card in LuCI (without __ZORA_STANDALONE)');
	assert.ok(luciCardHtml.includes(':9530'), 'LuCI API Tokens card must display :9530 standalone/PWA usage hint');

	const listed = await sysMod.locals.apiListTokens();
	assert.equal(listed.tokens.length, 1);
	const created = await sysMod.locals.apiCreateToken({ label: 'Phone PWA', scope: 'read_only', ttl_days: 30 });
	assert.equal(created.token, 'zora_tok_secret_123');
	await sysMod.locals.apiRevokeToken('tok_1');
	assert.deepEqual(rpcCalls, [
		['tokenlist'],
		['tokencreate', 'Phone PWA', 'read_only', '30'],
		['tokenrevoke', 'tok_1']
	], 'LuCI mode must dispatch token list/create/revoke through zora.core ubus RPCs');

	// Verify Standalone mode still routes through window.__ZORA_STANDALONE.*
	const standaloneCalls = [];
	sbSys.ctx.__ZORA_STANDALONE = {
		listTokens: () => { standaloneCalls.push(['list']); return Promise.resolve({ tokens: [] }); },
		createToken: (p) => { standaloneCalls.push(['create', p]); return Promise.resolve({ token: 'zora_tok_st' }); },
		revokeToken: (id) => { standaloneCalls.push(['revoke', id]); return Promise.resolve({ ok: true }); }
	};
	await sysMod.locals.apiListTokens();
	await sysMod.locals.apiCreateToken({ label: 'TV', scope: 'read_only' });
	await sysMod.locals.apiRevokeToken('tok_2');
	assert.deepEqual(standaloneCalls, [
		['list'],
		['create', { label: 'TV', scope: 'read_only' }],
		['revoke', 'tok_2']
	], 'Standalone mode must continue dispatching through window.__ZORA_STANDALONE REST helpers');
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
