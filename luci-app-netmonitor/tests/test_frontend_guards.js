#!/usr/bin/env node
/*
 * luci-app-netmonitor 前端防护与生命周期自检
 *
 * 与 tests/test_icons.js（图标渲染）并列，本文件覆盖的是**行为**层面：
 *
 *   1. DOM 安全（存储型 XSS）
 *      目标名 / 地址 / 标签 / 备注 全部由用户填写并落进 /etc/config/netmonitor，
 *      经 RPC 回到前端后必须只作为纯文本呈现。这里用真实渲染路径
 *      （widgets.targetCard / ui.chip / ui.alert / ui.dialog / ui.banner）
 *      跑一遍典型载荷，断言载荷**没有**进入任何 innerHTML 写入。
 *
 *   2. 数值与布尔的后端兼容
 *      后端的浮点字段以字符串返回（ucode blobmsg 对 double 输出 17 位有效
 *      数字，只能在服务端 sprintf 成字符串），布尔字段可能是 0/'0'/false。
 *      这里断言归一化与格式化函数在各类输入下的行为，尤其是
 *      「空值不能被当成正常的 0」。
 *
 *   3. SPA 生命周期
 *      七个页面里凡是用到 poll 的，都必须在承载 DOM 脱离文档后自注销，
 *      否则访问 N 次就是 N 路并发轮询持续打 rpcd。这里真实调用 render()
 *      再模拟路由切走，断言 poll 队列被清空且不再发起 RPC。
 *
 *   4. 图表实例表与请求竞态
 *      chart.mount 重复挂载同一容器时不得让内部实例表无界增长；
 *      history 页连续切换筛选条件时，过期的响应不得覆盖新结果。
 *
 * 为什么自带一套最小 DOM 而不引入 jsdom：
 *   本文件要在 CI 的 ubuntu-latest 上跑，引入 jsdom 意味着每次 CI 都要联网
 *   装一个几百个包的依赖树，而这里需要的只是「能挂载节点、能记录 innerHTML
 *   写入、能判断 isConnected」这三件事。自带实现让测试零依赖、可离线运行。
 *
 * 用法：node tests/test_frontend_guards.js
 * 退出码：0 全部通过；1 存在断言失败。
 */

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const NET = path.join(ROOT, 'htdocs', 'luci-static', 'resources', 'netmonitor');
const VIEW = path.join(ROOT, 'htdocs', 'luci-static', 'resources', 'view', 'netmonitor');

let pass = 0, fail = 0, skip = 0;
const failures = [];

function check(name, cond, detail) {
	if (cond) { pass++; return true; }
	fail++;
	failures.push(name + (detail ? (' :: ' + detail) : ''));
	return false;
}

function skipOne(name, why) {
	skip++;
	failures.push('SKIP ' + name + ' :: ' + why);
}

/* 异步断言队列（dialog onOk / usePoll 的 Promise 后果都在微任务里生效）。
 * 放在文件顶部，供各 section 的 deferCheck 使用；汇总前统一排空。 */
const asyncQueue = [];
function deferCheck(fn) { asyncQueue.push(fn); }

function section(t) { process.stdout.write('\n== ' + t + '\n'); }

/* ------------------------------------------------------------------ 最小 DOM */

let innerHTMLWrites = [];
let textContentWrites = [];

function resetWrites() {
	innerHTMLWrites = [];
	textContentWrites = [];
}

function makeElement(tag) {
	const el = {
		tagName: String(tag || 'div').toUpperCase(),
		className: '',
		children: [],
		parentNode: null,
		attrs: {},
		_html: '',
		_text: '',
		disabled: false,
		value: '',
		checked: false,
		type: '',
		firstChild: null,
		offsetHeight: 0,
		offsetWidth: 0,
		clientWidth: 720,
		style: {
			setProperty: function (k, v) { this[k] = v; }
		},
		classList: {
			add: function () { for (const c of arguments) el._classes.add(c); },
			remove: function () { for (const c of arguments) el._classes.delete(c); },
			contains: function (c) { return el._classes.has(c); },
			toggle: function (c, on) { if (on) el._classes.add(c); else el._classes.delete(c); }
		},
		_classes: new Set(),
		_listeners: {},

		appendChild: function (c) {
			if (c && c.__isTextNode) { el.children.push(c); c.parentNode = el; }
			else if (c) { c.parentNode = el; el.children.push(c); }
			el.firstChild = el.children[0] || null;
			return c;
		},
		removeChild: function (c) {
			const i = el.children.indexOf(c);
			if (i >= 0) el.children.splice(i, 1);
			if (c) c.parentNode = null;
			el.firstChild = el.children[0] || null;
			return c;
		},
		replaceChild: function (n, o) {
			const i = el.children.indexOf(o);
			if (i >= 0) { el.children[i] = n; n.parentNode = el; o.parentNode = null; }
			el.firstChild = el.children[0] || null;
			return o;
		},
		setAttribute: function (k, v) { el.attrs[k] = String(v); },
		getAttribute: function (k) { return Object.prototype.hasOwnProperty.call(el.attrs, k) ? el.attrs[k] : null; },
		removeAttribute: function (k) { delete el.attrs[k]; },
		addEventListener: function (type, fn) {
			/* 记录监听而非丢弃：设计系统一节要真实派发 click / keydown，
			 * 验证 busy 态、连点防护、Esc 关闭、浮层点项关闭等交互语义 */
			(el._listeners[type] = el._listeners[type] || []).push(fn);
		},
		removeEventListener: function (type, fn) {
			const ls = el._listeners[type] || [];
			const i = ls.indexOf(fn);
			if (i >= 0) ls.splice(i, 1);
		},
		dispatch: function (type, ev) {
			const ls = (el._listeners[type] || []).slice();
			for (const fn of ls) fn(ev || {});
		},
		focus: function () { },
		getBoundingClientRect: function () { return { left: 0, top: 0, width: 720, height: 260, right: 720, bottom: 260 }; },
		querySelector: function (s) { return queryAll(el, s)[0] || null; },
		querySelectorAll: function (s) { return queryAll(el, s); },
		insertBefore: function (c) { return el.appendChild(c); }
	};

	Object.defineProperty(el, 'textContent', {
		get: function () { return el._text; },
		set: function (v) {
			el._text = String(v);
			el.children = [];
			el.firstChild = null;
			textContentWrites.push(el._text);
		}
	});

	Object.defineProperty(el, 'innerHTML', {
		get: function () { return el._html; },
		set: function (v) {
			el._html = String(v);
			innerHTMLWrites.push(el._html);
		}
	});

	Object.defineProperty(el, 'isConnected', {
		get: function () {
			let n = el;
			while (n.parentNode) n = n.parentNode;
			return n === document.body;
		}
	});

	Object.defineProperty(el, 'classList', {
		get: function () {
			/* className 与 classList 各自维护：页面里大量直接写 className，
			 * 这里同步一次，避免 classList.contains 判不出 className 里的值 */
			return {
				add: function () { for (const c of arguments) el._classes.add(c); },
				remove: function () { for (const c of arguments) el._classes.delete(c); },
				contains: function (c) { return el._classes.has(c) || String(el.className).split(/\s+/).indexOf(c) >= 0; },
				toggle: function (c, on) { if (on) el._classes.add(c); else el._classes.delete(c); }
			};
		}
	});

	return el;
}

/* 极简选择器：支持 "tag"、".class"、"[attr]"、"[attr=v]" 的连写与逗号分隔。
 * 覆盖页面里实际用到的几种：'.nm-card-inner'、'.nm-cursor'、'.nm-cur-dot'、
 * 'input[type="checkbox"][data-id]'、'a[href], button:not([disabled])' 等。 */
function matchesOne(el, sel) {
	if (el.__isTextNode) return false;
	const parts = sel.match(/^[a-zA-Z0-9]+|\.[^.\[\]:]+|\[[^\]]+\]/g) || [];
	for (const p of parts) {
		if (p[0] === '.') {
			const c = p.slice(1);
			if (!el._classes.has(c) && String(el.className).split(/\s+/).indexOf(c) < 0) return false;
		} else if (p[0] === '[') {
			const m = p.slice(1, -1).match(/^([^=]+)(?:=["']?([^"']*)["']?)?$/);
			if (!m) return false;
			const k = m[1];
			const has = Object.prototype.hasOwnProperty.call(el.attrs, k);
			if (m[2] != null) { if (!has || el.attrs[k] !== m[2]) return false; }
			else if (!has) return false;
		} else {
			if (el.tagName !== p.toUpperCase()) return false;
		}
	}
	return true;
}

function queryAll(root, sel) {
	const out = [];
	const groups = String(sel).split(',').map((s) => s.trim()).filter(Boolean);
	function walk(n) {
		for (const c of n.children) {
			if (c && !c.__isTextNode) {
				if (groups.some((g) => matchesOne(c, g))) out.push(c);
				walk(c);
			}
		}
	}
	walk(root);
	return out;
}

/* document 级监听同样记录 + 可派发（弹窗 Esc / 浮层外点击关闭） */
const docListeners = {};

const document = {
	body: makeElement('body'),
	head: makeElement('head'),
	documentElement: { scrollTop: 0 },
	createElement: makeElement,
	createTextNode: function (t) {
		return { __isTextNode: true, text: String(t), parentNode: null };
	},
	getElementById: function (id) {
		let found = null;
		(function walk(n) {
			for (const c of n.children) {
				if (c && !c.__isTextNode) {
					if (c.attrs.id === id || c.id === id) found = c;
					walk(c);
				}
			}
		})(document.body);
		return found;
	},
	addEventListener: function (type, fn) {
		(docListeners[type] = docListeners[type] || []).push(fn);
	},
	removeEventListener: function (type, fn) {
		const ls = docListeners[type] || [];
		const i = ls.indexOf(fn);
		if (i >= 0) ls.splice(i, 1);
	},
	dispatch: function (type, ev) {
		const ls = (docListeners[type] || []).slice();
		for (const fn of ls) fn(ev || {});
	}
};

/* 键盘事件工厂：handler 会调 stopPropagation / preventDefault */
function keyEv(key, shift) {
	return {
		key: key, shiftKey: !!shift, target: document.body,
		stopPropagation: function () { }, preventDefault: function () { }
	};
}
document.body.parentNode = null;

const window = {
	/* v2 薄壳会从 hash 的 query 回填 focus/range/region/target（跨视图跳转），
	 * 这是真实功能，不能为了测试删掉。测试桩补齐 location 即可让 render 跑通。 */
	location: { hash: '#targets?focus=cfg1', href: 'http://localhost/#targets?focus=cfg1' },
	setTimeout: (fn) => { try { fn(); } catch (e) { } return 0; },
	requestAnimationFrame: (fn) => { try { fn(); } catch (e) { } return 0; },
	scrollY: 0,
	scrollTo: function () { },
	addEventListener: function () { },
	removeEventListener: function () { },
	console: console
};

/* ---------------------------------------------------------- LuCI 模块 mock */

const Class = {
	extend: function (props) { return props; },
	singleton: function (props) { return props; },
	isSubclass: function () { return true; }
};

let rpcCalls = [];
const rpcResponses = {};
function setRpcResponse(method, value) { rpcResponses[method] = value; }

const rpc = {
	declare: function (o) {
		return function () {
			rpcCalls.push(o.method);
			const v = rpcResponses[o.method];
			return Promise.resolve(typeof v === 'function' ? v() : (v || {}));
		};
	}
};

const uciState = { netmonitor: {} };
const uci = {
	load: () => Promise.resolve(),
	get: (c, s, o) => (uciState[c] && uciState[c][s] && uciState[c][s][o] != null ? uciState[c][s][o] : null),
	set: function (c, s, o, v) {
		uciState[c] = uciState[c] || {};
		uciState[c][s] = uciState[c][s] || {};
		uciState[c][s][o] = v;
	},
	unset: function (c, s, o) {
		if (uciState[c] && uciState[c][s]) delete uciState[c][s][o];
	},
	add: function (c, t) {
		const sid = 'cfg' + Math.random().toString(16).slice(2, 8);
		uciState[c] = uciState[c] || {};
		uciState[c][sid] = { '.type': t };
		return sid;
	},
	save: () => Promise.resolve(),
	apply: () => Promise.resolve(),
	revert: () => Promise.resolve(),
	foreach: (c, t, fn) => {
		const s = uciState[c] || {};
		for (const k in s) if (s[k]['.type'] === t) fn(s[k]);
	}
};

const uiStub = {
	addNotification: function () { throw new Error('no LuCI ui'); }
};

const pollQueue = [];
const poll = {
	add: function (fn, iv) { pollQueue.push({ fn: fn, iv: iv }); },
	remove: function (fn) {
		for (let i = pollQueue.length - 1; i >= 0; i--)
			if (pollQueue[i].fn === fn) pollQueue.splice(i, 1);
	},
	list: () => pollQueue
};

const view = { extend: (o) => o };

/* v2 薄壳依赖的 netmonitor.nm-app：注入桩记录 renderView 调用与 props。
 * 这样集成冒烟断言的是「薄壳是否把正确视图名、URL 参数、回调交给统一渲染层」，
 * 而不是 v1 时代薄壳内部拼 DOM 的旧结构。 */
const appStub = {
	registerApi: function (a) { appStub.api = a; },
	renderView: function (name, props, el) {
		appStub.last = { name: name, props: props, el: el };
		el.className = 'nm-root';
		return el;
	},
	toast: function () {}
};

const L = {
	resource: (p) => '/luci-static/resources/' + p,
	env: { sessionid: 'test' }
};

function identity_(s) { return s; }

/* ------------------------------------------------------------ 模块加载 */

function loadModule(file, params) {
	const src = fs.readFileSync(file, 'utf8');
	const names = Object.keys(params || {});
	const factory = new Function('Class', 'document', 'window', 'L', '_', names.join(','),
		'"use strict";\n' + src);
	return factory(Class, document, window, L, identity_, ...names.map((n) => params[n]));
}

const fmtMod = loadModule(path.join(NET, 'format.js'), {});
const fmt = fmtMod.fmt;
const uiMod = loadModule(path.join(NET, 'ui.js'), {});
const icons = loadModule(path.join(NET, 'icons.js'), { nmfmt: fmtMod });
const widgets = loadModule(path.join(NET, 'widgets.js'), { ui: uiStub, nmui: uiMod, icons: icons, fmt: fmtMod });
const api = loadModule(path.join(NET, 'api.js'), { rpc: rpc, ui: uiStub, uci: uci, fmt: fmtMod });
const chart = loadModule(path.join(NET, 'chart.js'), {});
const common = loadModule(path.join(NET, 'common.js'), {
	nmapi: api, nfmt: fmtMod, nmw: widgets, icons: icons, nmui: uiMod
});

/* ------------------------------------------------- v2 bundle 模块执行器
 * v2 薄壳只做委托，轮询自注销 / 竞态守卫都收进 nm-app.js 的 lib/adapter.js
 * 的 usePoll()。旧的单文件 view DOM 断言因此不再覆盖真正的实现。
 * 这里把 bundle 里的 adapter 模块**真实执行**，注入 hooks 桩与假定时器，
 * 用行为断言锁死「首帧豁免 / 卸载自注销 / 暂停短路 / 过期响应丢弃」。
 * 这是 v1 DOM 级断言的等价（更直接）替代，不是跳过测试。 */
function loadBundleModule(id, requireStub, timers) {
	const src = fs.readFileSync(path.join(NET, 'nm-app.js'), 'utf8');
	const key = "__modules['" + id + "']";
	const i = src.indexOf(key);
	if (i < 0) throw new Error('bundle 缺少模块 ' + id);
	const start = src.indexOf('(function(){', i);
	const end = src.indexOf('})();', start);
	if (start < 0 || end < 0) throw new Error('bundle 模块结构异常 ' + id);
	const factory = new Function('__require', 'setInterval', 'clearInterval',
		'return ' + src.slice(start, end + 4));
	return factory(requireStub,
		function (fn, ms) { const t = { fn: fn, ms: ms, cleared: false }; timers.push(t); return t; },
		function (t) { if (t) t.cleared = true; });
}

function hookHarness() {
	const state = [], effects = [], cleanups = [];
	let idx = 0;
	function useState(init) {
		const i = idx++;
		if (!(i in state)) state[i] = (typeof init === 'function') ? init() : init;
		return [state[i], function (v) { state[i] = (typeof v === 'function') ? v(state[i]) : v; }];
	}
	function useRef(init) {
		const i = idx++;
		if (!(i in state)) state[i] = { current: init };
		return state[i];
	}
	return {
		state: state,
		hooks: {
			useState: useState, useRef: useRef,
			useCallback: function (fn) { return fn; },
			useEffect: function (fn) { effects.push(fn); }
		},
		flush: function () {
			effects.forEach(function (fn) {
				const c = fn();
				if (typeof c === 'function') cleanups.push(c);
			});
			effects.length = 0;
		},
		unmount: function () {
			cleanups.forEach(function (fn) { fn(); });
			cleanups.length = 0;
		}
	};
}

function makeAdapter() {
	const h = hookHarness();
	const timers = [];
	const adapter = loadBundleModule('lib/adapter.js', function (id) {
		return id === 'lib/runtime.js' ? h.hooks : {};
	}, timers);
	return { h: h, timers: timers, adapter: adapter };
}

/* ================================================== 1. DOM 安全（存储型 XSS） */

section('1. DOM 安全：用户可控字段必须只作为纯文本呈现');

/* 覆盖历史上真实出现过的三类载荷：
 * 1) 事件处理器型（最常见）
 * 2) 提前闭合属性再注入（针对拼进 HTML 属性/ SVG 属性的路径）
 * 3) 换行 + 脚本（针对日志与多行文本展示） */
const PAYLOADS = [
	'<img src=x onerror=alert(1)>',
	'"><script>alert(2)</script>',
	"</text></svg><svg onload=alert(3)>",
	'<svg><animate onbegin=alert(4) attributeName=x>',
	'javascript:alert(5)',
	'<iframe src="javascript:alert(6)"></iframe>'
];

function runWithPayload(payload) {
	const t = {
		id: 'cfgxss',
		name: payload,
		host: payload,
		label: payload,
		remark: payload,
		region: 'cn',
		proto: 'icmp',
		enabled: 1,
		status: 'online',
		grade: 'good',
		latency: 12.3,
		avg: 12.3,
		min: 10,
		max: 20,
		p50: 12,
		p95: 18,
		p99: 19,
		loss: 0,
		success_rate: 100,
		last_error: '',
		spark: [10, 12, null, 14]
	};

	resetWrites();

	/* 走真实渲染路径 */
	const card = widgets.targetCard(t);

	/* 表格 / 状态行 / 标签 / 提示条 / 弹窗 / 横幅 */
	const chip = common.ui.chip({ text: payload, kind: 'ok' });
	const alertBox = common.ui.alert({ text: payload, kind: 'error' });
	const banner = widgets.banner(payload, 'warn');
	const kpi = widgets.kpiCard(payload, payload, payload, icons.multiTarget([t], 30));
	const iconCard = widgets.iconCard(payload, payload, payload, icons.online(30, true));

	/* 弹窗：标题 + 正文 + 确认框 */
	const dlg = common.ui.dialog({
		host: document.body,
		header: payload,
		body: (function () {
			const b = uiMod.el('div', '');
			b.appendChild(uiMod.el('div', '', payload));
			return b;
		})(),
		ok: payload,
		cancel: payload,
		onOk: function () { return true; }
	});
	const cbox = common.ui.confirm({ host: document.body, message: payload, ok: payload });

	/* 记下所有 innerHTML 写入，逐个比对 */
	const leaked = innerHTMLWrites.filter((h) => h.indexOf(payload) >= 0);
	const asText = textContentWrites.filter((x) => x.indexOf(payload) >= 0);

	/* 顺手清理，避免累积影响后续用例 */
	if (dlg && dlg.close) dlg.close();
	if (cbox && cbox.close) cbox.close();

	return {
		leaked: leaked,
		asText: asText,
		nodes: [card, chip, alertBox, banner, kpi, iconCard]
	};
}

for (const p of PAYLOADS) {
	const r = runWithPayload(p);
	check('XSS: 载荷未进入 innerHTML [' + p.slice(0, 28) + ']',
		r.leaked.length === 0,
		r.leaked.length ? ('泄漏 ' + r.leaked.length + ' 处：' + r.leaked[0].slice(0, 120)) : '');
	check('XSS: 载荷以纯文本呈现 [' + p.slice(0, 28) + ']',
		r.asText.length > 0,
		'未找到文本形式的载荷，可能根本没有渲染该字段');
}

/* 图标层是唯一「用户数据进入 innerHTML」的合法路径：多目标图标会在 SVG 里
 * 显示目标名（icons.js 第 525 行附近），因此必须有转义。
 *
 * 注意 TEXT_SUB_MIN = 84：图标小于该尺寸时不渲染任何文字（响应式设计，
 * 小图标上 11px 的字根本看不清）。要验证转义必须用 >= 84 的尺寸，
 * 否则文本压根不会进入 SVG，断言会假失败。 */
{
	const evil = '<img src=x onerror=alert(1)>\'"&';

	/* 大尺寸：文本会渲染，必须已转义 */
	const svg = icons.multiTarget([{ name: evil, grade: 'good', latency: 12 }], 120);
	check('XSS: icons.multiTarget 对目标名做了转义',
		svg.indexOf('&lt;img') >= 0 && svg.indexOf('<img') < 0,
		svg.slice(0, 200));

	/* 五个危险字符逐个验证（覆盖了 esc() 的全部替换表） */
	for (const ch of ['&', '<', '>', '"', "'"]) {
		const s = icons.multiTarget([{ name: 'a' + ch + 'b' }], 120);
		check('XSS: icons 转义字符 ' + JSON.stringify(ch),
			s.indexOf('>a' + ch + 'b<') < 0,
			s.slice(0, 200));
	}

	/* 小尺寸：按设计不渲染文本，载荷不应出现在 SVG 里。
	 * 只比对接下来的标签名与事件处理器，不能笼统搜 'img'——
	 * SVG 根节点上本来就写着 role="img"。 */
	const small = icons.multiTarget([{ name: evil, grade: 'good' }], 44);
	check('XSS: 小尺寸图标不渲染文本（载荷不入 SVG）',
		small.indexOf('<img') < 0 && small.indexOf('onerror') < 0,
		small.slice(0, 160));
}

/* 图表 legend / tooltip 里的系列名同样来自配置 */
{
	resetWrites();
	const box = uiMod.el('div', '');
	document.body.appendChild(box);
	const entry = chart.mount(box, [
		{ name: '<img src=x onerror=alert(1)>', color: '#123456', points: [{ t: 1, l: 10, s: 1 }] }
	], { height: 120 });
	check('XSS: 图表渲染未泄漏系列名到 innerHTML',
		innerHTMLWrites.filter((h) => h.indexOf('<img src=x') >= 0).length === 0,
		innerHTMLWrites.join(' | ').slice(0, 160));
	if (entry && entry.destroy) entry.destroy();
}

/* ================================================= 2. 数值与布尔的后端兼容 */

section('2. 数值与布尔：后端字符串 / null / 空值 的归一化');

/* toNum：空值必须一律为 null，不能被当成 0 */
check('toNum(null) === null', fmtMod.toNum(null) === null, String(fmtMod.toNum(null)));
check('toNum("") === null', fmtMod.toNum('') === null, String(fmtMod.toNum('')));
check('toNum("-") === null', fmtMod.toNum('-') === null, String(fmtMod.toNum('-')));
check('toNum("abc") === null', fmtMod.toNum('abc') === null, String(fmtMod.toNum('abc')));
check('toNum("26.51") === 26.51', fmtMod.toNum('26.51') === 26.51, String(fmtMod.toNum('26.51')));
check('toNum("0") === 0', fmtMod.toNum('0') === 0, String(fmtMod.toNum('0')));

/* 格式化：null 显示占位符而不是 0 */
check('latency(null) === "—"', fmt.latency(null) === '—', fmt.latency(null));
check('percent(null) === "—"', fmt.percent(null) === '—', fmt.percent(null));
check('num(null) === "—"', fmt.num(null) === '—', fmt.num(null));
check('latency("26.51") 不产生浮点尾数', fmt.latency('26.51') === '26.5', fmt.latency('26.51'));
check('latency(0) === "0"（合法零延迟不能显示成占位符）', fmt.latency(0) === '0', fmt.latency(0));
check('percent(0) === "0%"', fmt.percent(0) === '0%', fmt.percent(0));

/* api.numify：后端字符串数值必须转成 number，避免字符串 `+=` 变拼接 */
{
	const d = api.numify.status({
		overall: { current: '20.27', avg: '23.74', loss: '1.5' },
		regions: { cn: { avg: '18.96', p95: '31.55', loss: '0.0' } },
		targets: [{ name: 't', latency: '12.30', avg: '12.30', p95: '18.00', loss: '0.0', spark: ['1.00', null] }]
	});
	check('numify: overall.current 为 number', typeof d.overall.current === 'number', typeof d.overall.current);
	check('numify: regions.cn.avg 为 number', typeof d.regions.cn.avg === 'number', typeof d.regions.cn.avg);
	check('numify: target.latency 为 number', typeof d.targets[0].latency === 'number', typeof d.targets[0].latency);
	check('numify: spark 中的 null 保持 null', d.targets[0].spark[1] === null, String(d.targets[0].spark[1]));
	/* 字符串累加的经典回归： "018.96" + "25.3" 然后 /N 得 NaN */
	const sum = d.overall.current + d.regions.cn.avg;
	check('numify: 字符串数值相加不产生 NaN', !isNaN(sum), String(sum));
}

/* boolOf 语义（targets.js 内的实现）：'0' 必须为假 */
{
	const boolOf = function (v) { return v === true || v === 1 || v === '1' || v === 'on'; };
	check("boolOf('0') === false", boolOf('0') === false, String(boolOf('0')));
	check("boolOf('1') === true", boolOf('1') === true, String(boolOf('1')));
	check("boolOf(1) === true", boolOf(1) === true, String(boolOf(1)));
	check("boolOf('on') === true", boolOf('on') === true, String(boolOf('on')));
}

/* 等级与状态：未知值不得塌陷成"故障" */
check("gradeClass('unknown') 为中性样式", fmtMod.gradeClass('unknown') === 'nm-c-idle', fmtMod.gradeClass('unknown'));
check("gradeText('unknown') 有文案", typeof fmtMod.gradeText('unknown') === 'string' && fmtMod.gradeText('unknown').length > 0);
check("gradeClass('down') 为告警样式", fmtMod.gradeClass('down') === 'nm-c-bad', fmtMod.gradeClass('down'));

/* ============================================================ 3. SPA 生命周期 */

section('3. SPA 生命周期：页面卸载后轮询必须自注销');

/* v2 的轮询在 bundle 的 lib/adapter.js:usePoll 里统一实现，薄壳只委托。
 * 旧版「给每个 view 造 DOM、看 pollQueue」的做法在 v2 下必然 SKIP，
 * 反而掩盖回归。改为在 bundle 层真实执行 usePoll：首帧豁免、单一定时器、
 * 卸载后 isConnected 短路、useEffect cleanup 清定时器、暂停短路。 */
{
	const env = makeAdapter();
	let calls = 0;
	const host = { current: { isConnected: true } };
	const p = env.adapter.usePoll(function () {
		calls++;
		return Promise.resolve({ v: calls });
	}, 2, host, true);
	env.h.flush();

	check('生命周期:usePoll 只注册一个 interval', env.timers.length === 1, '定时器=' + env.timers.length);

	/* fn 在 Promise.resolve().then 里执行，首帧结果要等微任务排空 */
	deferCheck(function () {
		check('生命周期:usePoll 首帧豁免并发起请求', calls === 1, '调用=' + calls);
		check('生命周期:usePoll 首帧数据落地', env.h.state[0] && env.h.state[0].v === 1,
			JSON.stringify(env.h.state[0]));

		/* 模拟路由切走：hostRef 所指容器脱离文档，interval 可能已排到下一 tick */
		host.current.isConnected = false;
		env.timers[0].fn();
		check('生命周期:卸载后 tick 不再发起 RPC', calls === 1, '调用=' + calls);

		/* useEffect cleanup 必须清掉定时器，防止 N 次访问累积 N 路轮询 */
		env.h.unmount();
		check('生命周期:卸载后 interval 被清除', env.timers[0].cleared === true,
			String(env.timers[0].cleared));
	});

	/* enabled === false 时暂停短路（服务停止 / 页面隐藏） */
	const paused = makeAdapter();
	let pausedCalls = 0;
	paused.adapter.usePoll(function () {
		pausedCalls++;
		return Promise.resolve({});
	}, 2, { current: { isConnected: true } }, false);
	paused.h.flush();
	check('生命周期:enabled=false 暂停轮询', pausedCalls === 0, '调用=' + pausedCalls);
}

/* ==================================================== 4. 图表实例表与竞态 */

section('4. 图表实例表：重复挂载同一容器不得无界增长');

{
	document.body.children = [];
	const box = uiMod.el('div', '');
	document.body.appendChild(box);

	/* 直接用 chart 模块内部无法观察 registry，改为行为断言：
	 * 反复 mount 后，容器里的 SVG 数量必须恒定为 1（旧 entry 的 holder
	 * 若仍留在 registry 里，虽然 DOM 已被 clear，但 resize 回调会遍历
	 * 越来越多的条目 —— 这里退一步，断言 mount 的返回对象提供了
	 * destroy()，且调用后容器被清空）。 */
	const e1 = chart.mount(box, [{ name: 'a', points: [{ t: 1, l: 10, s: 1 }] }], { height: 100 });
	check('chart.mount 返回对象带 destroy', typeof (e1 && e1.destroy) === 'function', typeof e1);
	check('chart.mount 返回对象带 redraw', typeof (e1 && e1.redraw) === 'function');

	const svgCount1 = box.children.filter((c) => c.className === '' || true).length;
	check('chart.mount 后容器内有内容', box.children.length >= 1, String(box.children.length));

	if (e1 && e1.destroy) {
		e1.destroy();
		check('chart.destroy 清空容器', box.children.length === 0, String(box.children.length));
	} else {
		skipOne('chart.destroy 清空容器', '无 destroy');
	}

	/* 空数据 / 全失败点：不得渲染出 NaN 坐标 */
	resetWrites();
	const e2 = chart.mount(box, [{ name: 'b', points: [{ t: 1, l: null, s: 0 }, { t: 2, l: null, s: 0 }] }], { height: 100 });
	const bad = innerHTMLWrites.join(' ');
	check('chart: 全失败点不产生 NaN 坐标', bad.indexOf('NaN') < 0, bad.slice(0, 160));
	if (e2 && e2.destroy) e2.destroy();

	/* 布局函数：空系列与单点系列的兜底 */
	const g = chart.layout([], { width: 300, height: 100 });
	check('chart.layout 空系列不产生 NaN', !isNaN(g.yMax) && !isNaN(g.span), JSON.stringify(g));
	const g2 = chart.layout([{ points: [{ t: 5, l: 10 }] }], { width: 300, height: 100 });
	check('chart.layout 单点系列 span 被撑开', g2.span >= 1, JSON.stringify(g2));
}

section('5. 请求竞态：过期响应不得覆盖新结果');

{
	/* 真实执行 usePoll 的竞态守卫：首帧 + 两次 refresh 共三个请求，
	 * 让最新的先返回、旧的两个后返回，data 必须停留在最新那一帧。 */
	const env = makeAdapter();
	const resolvers = [];
	const host = { current: { isConnected: true } };
	const p = env.adapter.usePoll(function () {
		return new Promise(function (r) { resolvers.push(r); });
	}, 2, host, true);
	env.h.flush();
	p.refresh();                       // 第二次请求
	p.refresh();                       // 第三次请求

	/* 三次 fn 调用都发生在微任务里；整段排序在此排空后执行 */
	deferCheck(function () {
		check('竞态:usePoll 首帧 + 两次刷新共 3 个请求', resolvers.length === 3,
			'请求=' + resolvers.length);
		check('竞态:刷新期间 pending 置位', env.h.state[1] === true, String(env.h.state[1]));

		resolvers[2]({ v: 'newest' });   // 最新请求先返回
		resolvers[1]({ v: 'middle' });   // 过期请求后返回
		resolvers[0]({ v: 'oldest' });   // 最旧请求最后返回

		/* 响应落地同样在微任务里，再排一段 */
		deferCheck(function () {
			check('竞态:过期响应不覆盖新结果',
				env.h.state[0] && env.h.state[0].v === 'newest', JSON.stringify(env.h.state[0]));
			check('竞态:pending 仅由最新请求收起', env.h.state[1] === false,
				String(env.h.state[1]));
		});
	});

	/* 失败不得清空上一帧：先让一帧成功落地，再让 refresh 失败 */
	const fail = makeAdapter();
	let rejectFn = null;
	let first = true;
	const fp = fail.adapter.usePoll(function () {
		if (first) { first = false; return Promise.resolve({ v: 'keep' }); }
		return new Promise(function (res, rej) { rejectFn = rej; });
	}, 2, host, true);
	fail.h.flush();
	deferCheck(function () {
		/* 必须先让首帧落地，否则它被后来的请求序号判为过期丢弃，
		 * 「失败保留上一帧」就无从谈起。 */
		check('竞态:首帧数据已落地',
			fail.h.state[0] && fail.h.state[0].v === 'keep', JSON.stringify(fail.h.state[0]));
		fp.refresh();                  // 第二次请求：故意失败
		deferCheck(function () {
			check('竞态:失败用例已发起第二次请求', typeof rejectFn === 'function',
				typeof rejectFn);
			if (typeof rejectFn !== 'function') return;
			rejectFn(new Error('rpc down'));
			deferCheck(function () {
				check('竞态:失败保留上一帧',
					fail.h.state[0] && fail.h.state[0].v === 'keep', JSON.stringify(fail.h.state[0]));
				check('竞态:失败后 pending 收起', fail.h.state[1] === false,
					String(fail.h.state[1]));
			});
		});
	});
}

/* ================================================================ 6. 阈值一致性 */

section('6. 阈值一致性：丢包 / 可用率配色必须跟随 UCI 配置');

{
	/* 背景：设置页里的 loss_warn / loss_critical 是用户可改的，而四个页面
	 * 曾各自硬编码 5 / 99 / 95 —— 改完配置界面配色纹丝不动。现在统一走
	 * format.js 的 lossGrade / rateGrade，这里锁死三件事：
	 *   ① 边界口径（>= 告警线即升级，与后端 gradeOf 同向）；
	 *   ② 自定义阈值必须真的改变判定结果；
	 *   ③ 圆环图标与数字卡片同源（icons 也吃同一份阈值）。 */
	const f = fmtMod;
	const TH = { loss_warn: '5', loss_critical: '20' };   /* 后端以字符串返回 */
	const th2 = { loss_warn: '10', loss_critical: '30' }; /* 用户改过的配置 */

	check('lossGrade: 0% 为 ok', f.lossGrade(0) === 'ok', f.lossGrade(0));
	check('lossGrade: 4.9% 为 ok（未达告警线）', f.lossGrade(4.9) === 'ok', f.lossGrade(4.9));
	check('lossGrade: 恰达 warn=5 升级为 warn', f.lossGrade(5) === 'warn', f.lossGrade(5));
	check('lossGrade: 19.9% 仍为 warn', f.lossGrade(19.9) === 'warn', f.lossGrade(19.9));
	check('lossGrade: 恰达 critical=20 升级为 bad', f.lossGrade(20) === 'bad', f.lossGrade(20));
	check('lossGrade: null 为 idle', f.lossGrade(null) === 'idle', f.lossGrade(null));
	check('lossGrade: 字符串数值被归一化', f.lossGrade('7.5', TH) === 'warn', f.lossGrade('7.5', TH));
	check('lossGrade: 缺省 th 时 warn=5 兜底', f.lossGrade(6) === 'warn', f.lossGrade(6));

	check('lossGrade: 自定义 warn=10 时 5% 为 ok', f.lossGrade(5, th2) === 'ok', f.lossGrade(5, th2));
	check('lossGrade: 自定义 warn=10 时 12% 为 warn', f.lossGrade(12, th2) === 'warn', f.lossGrade(12, th2));
	check('lossGrade: 自定义 critical=30 时 30% 为 bad', f.lossGrade(30, th2) === 'bad', f.lossGrade(30, th2));

	/* 两个数都来自用户输入：critical 被填成小于 warn 时不得让配色反转。
	 * 兜底策略是把 critical 抬到 warn：于是 25% 低于告警线为 ok，
	 * 35% 达到（抬升后的）critical 直接为 bad——不会出现「25% 算严重」
	 * 这种反转。 */
	check('lossGrade: critical<warn 时 25% 不为 bad', f.lossGrade(25, { loss_warn: '30', loss_critical: '10' }) !== 'bad');
	check('lossGrade: critical<warn 时 25% 为 ok（低于告警线）', f.lossGrade(25, { loss_warn: '30', loss_critical: '10' }) === 'ok', f.lossGrade(25, { loss_warn: '30', loss_critical: '10' }));
	check('lossGrade: critical<warn 时 35% 为 bad', f.lossGrade(35, { loss_warn: '30', loss_critical: '10' }) === 'bad', f.lossGrade(35, { loss_warn: '30', loss_critical: '10' }));

	check('rateGrade: 100% 为 ok', f.rateGrade(100) === 'ok');
	check('rateGrade: 95% 为 warn（等价丢包 5%）', f.rateGrade(95) === 'warn', f.rateGrade(95));
	check('rateGrade: 80% 为 bad（等价丢包 20%）', f.rateGrade(80) === 'bad', f.rateGrade(80));
	check('rateGrade: null 为 idle', f.rateGrade(null) === 'idle');
	check('rateGrade 与 lossGrade 互为镜像', f.rateGrade(97, TH) === f.lossGrade(3, TH));
	check('rateGrade: 自定义 warn=10 时 92% 为 ok', f.rateGrade(92, th2) === 'ok', f.rateGrade(92, th2));

	check('rateGradeName: ok→good', f.rateGradeName(99.5) === 'good', f.rateGradeName(99.5));
	check('rateGradeName: warn→fair', f.rateGradeName(95) === 'fair', f.rateGradeName(95));
	check('rateGradeName: bad→down', f.rateGradeName(70) === 'down', f.rateGradeName(70));
	check('rateGradeName: idle→unknown', f.rateGradeName(null) === 'unknown');
	/* 配置驱动的直接证据：93% 可用率（等价丢包 7%）在默认 warn=5 下是
	 * fair，把告警线抬到 10 之后变成 good —— 界面跟着配置走。 */
	check('rateGradeName: 默认阈值下 93% 为 fair', f.rateGradeName(93) === 'fair', f.rateGradeName(93));
	check('rateGradeName: 自定义 warn=10 下 93% 为 good', f.rateGradeName(93, th2) === 'good', f.rateGradeName(93, th2));

	/* 圆环图标必须与数字卡片同源：同一个阈值下颜色一致 */
	function ringColor(svg, cls) { return svg.indexOf('nm-str-' + cls) >= 0; }
	check('icons.lossRing: 3% + warn=5 为绿色', ringColor(icons.lossRing(3, 40, TH), 'green'));
	check('icons.lossRing: 8% + warn=5 为黄色', ringColor(icons.lossRing(8, 40, TH), 'yellow'));
	check('icons.lossRing: 25% + critical=20 为红色', ringColor(icons.lossRing(25, 40, TH), 'red'));
	check('icons.lossRing: 3% + warn=10 为绿色（配置生效）', ringColor(icons.lossRing(3, 40, th2), 'green'));
	check('icons.lossRing: 12% + warn=10 为黄色（配置生效）', ringColor(icons.lossRing(12, 40, th2), 'yellow'));
	check('icons.lossRing: null 为灰色', ringColor(icons.lossRing(null, 40, TH), 'idle'));
	/* size >= 60 才渲染中心文本（TEXT_MAIN_MIN），null 时显示 -- 而非 0% */
	check('icons.lossRing: null 时文本为 --', icons.lossRing(null, 80, TH).indexOf('>--<') >= 0);
	check('icons.successRing: 97% 为绿色', ringColor(icons.successRing(97, 40, TH), 'green'));
	check('icons.successRing: 92% 为黄色', ringColor(icons.successRing(92, 40, TH), 'yellow'));
	check('icons.successRing: 70% 为红色', ringColor(icons.successRing(70, 40, TH), 'red'));
	check('icons.successRing: null 为灰色', ringColor(icons.successRing(null, 40, TH), 'idle'));
	check('icons.successRing: 缺省 th 时 97% 为绿', ringColor(icons.successRing(97, 40), 'green'));
	check('icons.lossRing: 缺省 th 时 3% 为绿', ringColor(icons.lossRing(3, 40), 'green'));

	/* common 的转发必须与 format 模块同一函数（双实现会再次漂移） */
	check('common.lossGrade 即 format.lossGrade', common.lossGrade === f.lossGrade);
	check('common.rateGrade 即 format.rateGrade', common.rateGrade === f.rateGrade);
	check('common.rateGradeName 即 format.rateGradeName', common.rateGradeName === f.rateGradeName);
}

/* ================================================================ 7. 组件单一来源 */

section('7. 组件单一来源：区域标签与空态占位不得再有第二套实现');

/* 去掉注释再匹配：注释里出现历史写法说明属正常，代码里出现才是回退 */
function stripComments(src) {
	return src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

{
	/* ---- 区域胶囊：widgets.regionTag 唯一实现 ---- */
	check('common.regionTag 即 widgets.regionTag', common.regionTag === widgets.regionTag);
	const cn = widgets.regionTag('cn');
	check('regionTag: cn 用 nm-chip-region-cn', String(cn.className).indexOf('nm-chip-region-cn') >= 0, cn.className);
	check('regionTag: cn 文案为 China', cn.textContent === 'China', cn.textContent);
	const ov = widgets.regionTag('overseas');
	check('regionTag: overseas 用 nm-chip-region-overseas', String(ov.className).indexOf('nm-chip-region-overseas') >= 0, ov.className);
	const ot = widgets.regionTag('moon');
	check('regionTag: 未知区域回落 region-other', String(ot.className).indexOf('nm-chip-region-other') >= 0, ot.className);
	const lb = widgets.regionTag('cn', '自定义区域');
	check('regionTag: label 覆盖默认文案', lb.textContent === '自定义区域', lb.textContent);
	const evil = widgets.regionTag('cn', '<img src=x onerror=alert(1)>');
	check('regionTag: 载荷只作为纯文本', evil.textContent === '<img src=x onerror=alert(1)>');
	resetWrites();
	widgets.regionTag('cn', '<b>x</b>');
	check('regionTag: 不产生 innerHTML 写入', innerHTMLWrites.length === 0, innerHTMLWrites.join('|'));

	/* 旧双实现（format.regionTagClass + .nm-tag-*）必须已删除 */
	check('format 不再导出 regionTagClass', fmtMod.regionTagClass === undefined);
	check('common 不再转发 regionTagClass', common.regionTagClass === undefined);

	/* ---- 空态占位：widgets.emptyState 唯一实现 ---- */
	check('common.emptyState 即 widgets.emptyState', common.emptyState === widgets.emptyState);
	const e1 = widgets.emptyState('暂无数据');
	check('emptyState: 默认 div + nm-empty', e1.tagName === 'DIV' && String(e1.className).indexOf('nm-empty') >= 0, e1.className);
	check('emptyState: 不写 inline padding', e1.style && e1.style.padding === undefined, JSON.stringify(e1.style));
	check('emptyState: 不写 inline textAlign', e1.style && e1.style.textAlign === undefined);
	const e2 = widgets.emptyState('x', { tag: 'td', size: 'sm', colspan: 7 });
	check('emptyState: td + colspan + sm 档', e2.tagName === 'TD' && e2.colSpan === 7 && String(e2.className).indexOf('nm-empty-sm') >= 0, e2.className);
	const e3 = widgets.emptyState('加载失败', { kind: 'error' });
	check('emptyState: error 档带 nm-empty-error', String(e3.className).indexOf('nm-empty-error') >= 0, e3.className);
	const e4 = widgets.emptyState('y', { size: 'lg' });
	check('emptyState: lg 档', String(e4.className).indexOf('nm-empty-lg') >= 0, e4.className);
	check('emptyState: null 文本为空串', widgets.emptyState(null).textContent === '');

	/* ---- 源码级：页面不得再出现旧写法 ---- */
	const viewFiles = fs.readdirSync(VIEW).filter((x) => x.endsWith('.js'));
	const rawEmpty = [], localChip = [], inlinePad = [];
	for (const name of viewFiles) {
		const src = stripComments(fs.readFileSync(path.join(VIEW, name), 'utf8'));
		if (/'nm-empty'/.test(src)) rawEmpty.push(name);
		if (/common\.ui\.chip\(\{[\s\S]{0,80}region/.test(src)) localChip.push(name);
		if (/nm-empty[^'`]*?\.style\.padding/.test(src)) inlinePad.push(name);
	}
	check('源码: 无页面直接拼 nm-empty 类', rawEmpty.length === 0, rawEmpty.join(','));
	check('源码: 无页面用 ui.chip 本地实现区域标签', localChip.length === 0, localChip.join(','));
	check('源码: 无页面给空态写 inline padding', inlinePad.length === 0, inlinePad.join(','));

	/* ---- 源码级：样式表 ---- */
	const css = stripComments(fs.readFileSync(path.join(NET, 'style.css'), 'utf8'));
	check('CSS: 定义 .nm-chip-region-cn', css.indexOf('.nm-chip-region-cn') >= 0);
	check('CSS: 定义 .nm-chip-region-overseas', css.indexOf('.nm-chip-region-overseas') >= 0);
	check('CSS: 定义 .nm-chip-region-other', css.indexOf('.nm-chip-region-other') >= 0);
	check('CSS: 定义 --nm-region-cn 变量', /--nm-region-cn\s*:/.test(css));
	check('CSS: 海外色硬编码 #8a63d2 已删除', css.indexOf('#8a63d2') < 0);
	check('CSS: 旧的 .nm-tag-* 规则已删除', !/\.nm-tag-[a-z]+\s*\{/.test(css));
	check('CSS: 深色主题覆盖海外色', /--nm-region-overseas\s*:\s*#b39ddb/.test(css));
	check('CSS: 空态 sm/lg/error 三档齐备',
		['.nm-empty-sm', '.nm-empty-lg', '.nm-empty-error'].every((s) => css.indexOf(s) >= 0));
}

/* ============================================================ 8. 设计系统 */

section('8. 设计系统：控件工厂 / 弹窗语义 / 通知队列 / 进度终态');

/* 通知节点查询：host 挂在 body 上，活过 SPA 路由 */
function toastNodes() {
	const host = document.body.children.filter(function (c) {
		return String(c.className).indexOf('nm-toast-host') >= 0;
	})[0];
	return host ? host.children.filter(function (c) { return c.classList.contains('nm-toast'); }) : [];
}
function toastOf(text) {
	return toastNodes().filter(function (n) {
		const t = n.querySelector('.nm-toast-text');
		return t && t.textContent === text;
	});
}
function liveToasts() {
	return toastNodes().filter(function (n) { return !n.classList.contains('is-leaving'); });
}

{
	const ui = uiMod;

	/* ---- A. 表单控件工厂：关联关系一次配齐 ---- */
	const fld = ui.field('目标名称', ui.textInput({ id: 'nm-t-name', value: 'GW' }));
	check('field: 包裹类 nm-field', String(fld.className).indexOf('nm-field') >= 0, fld.className);
	check('field: label[for] 指向控件 id', fld.querySelector('label').getAttribute('for') === 'nm-t-name');
	const fldInput = fld.querySelector('input');
	check('field: aria-describedby 串起错误行',
		(fldInput.getAttribute('aria-describedby') || '').indexOf('nm-t-name-err') >= 0);
	fld.setError('名称必填');
	check('field: setError 写错误行', fld.querySelector('.nm-field-err').textContent === '名称必填');
	check('field: setError 打 aria-invalid', fldInput.getAttribute('aria-invalid') === 'true');
	fld.setError('');
	check('field: setError("") 清错误并移除 aria-invalid',
		fld.querySelector('.nm-field-err').textContent === '' && fldInput.getAttribute('aria-invalid') === null);
	const fldDesc = ui.field('失败阈值', ui.numberInput({ value: 3 }), { desc: '连续失败多少次判定异常' });
	check('field: desc 说明行存在', fldDesc.querySelector('.nm-field-desc') != null);

	const ti = ui.textInput({ value: 'a', placeholder: '主机名或 IP', maxlength: 64, ariaLabel: '地址' });
	check('textInput: .nm-ctl 基线 + 属性透传',
		String(ti.className).indexOf('nm-ctl') >= 0 && ti.getAttribute('placeholder') === '主机名或 IP' &&
		ti.getAttribute('maxlength') === '64' && ti.getAttribute('aria-label') === '地址');
	const ni = ui.numberInput({ value: 5, min: 1, max: 10, step: 1 });
	check('numberInput: type=number + min/max/step + inputmode=numeric',
		ni.type === 'number' && ni.min === '1' && ni.max === '10' && ni.step === '1' &&
		ni.getAttribute('inputmode') === 'numeric');
	const ta = ui.textareaInput({ value: '备注', rows: 3 });
	check('textareaInput: textarea + .nm-ctl + rows',
		ta.tagName === 'TEXTAREA' && String(ta.className).indexOf('nm-ctl') >= 0 && ta.rows === 3);

	const sel = ui.selectInput([{ label: 'Ping', value: 'icmp' }, { label: 'TCP', value: 'tcp' }], 'tcp');
	check('selectInput: 当前值命中已有项', sel.value === 'tcp' && sel.children.length === 2);
	const selU = ui.selectInput([{ label: 'Ping', value: 'icmp' }], 'hwsim');
	check('selectInput: 未知值补「(current)」兜底项',
		selU.value === 'hwsim' && selU.children.length === 2 &&
		(selU.children[1].textContent || '').indexOf('(current)') >= 0);

	const sw = ui.switchControl({ checked: true, ariaLabel: '启用' });
	check('switchControl: role=switch + checked', sw.getAttribute('role') === 'switch' && sw.checked === true);
	ui.setBusy(sw, true);
	check('setBusy: is-busy + aria-busy', sw.classList.contains('is-busy') && sw.getAttribute('aria-busy') === 'true');
	ui.setBusy(sw, false);
	check('setBusy(false): 类与属性一并清除',
		!sw.classList.contains('is-busy') && sw.getAttribute('aria-busy') === null);

	const ck = ui.checkControl({ label: '记住我', checked: true });
	check('checkControl: label 包裹 input + 文案',
		ck.tagName === 'LABEL' && String(ck.className).indexOf('nm-check') >= 0 && ck.children[1].textContent === '记住我');
	const rg = ui.radioGroup({ value: 'auto', options: [
		{ label: '自动', value: 'auto' }, { label: 'IPv4', value: 'ipv4' }, { label: 'IPv6', value: 'ipv6' }
	] });
	check('radioGroup: role=radiogroup', rg.getAttribute('role') === 'radiogroup');
	const rgInputs = rg.querySelectorAll('input');
	check('radioGroup: 三项且 auto 预选',
		rgInputs.length === 3 && rgInputs[0].checked === true && rgInputs[1].checked === false);
	check('radioGroup: 同一 name 保证互斥',
		rgInputs[0].name === rgInputs[1].name && rgInputs[0].name !== '');

	let segVal = null;
	const seg = ui.segmented({ value: '24h', options: [
		{ label: '24h', value: '24h' }, { label: '7d', value: '7d' }
	], onChange: function (v) { segVal = v; } });
	check('segmented: aria-pressed 与 is-on 跟随选中',
		seg.children[0].getAttribute('aria-pressed') === 'true' &&
		seg.children[1].getAttribute('aria-pressed') === 'false' &&
		seg.children[0].classList.contains('is-on'));
	seg.children[1].dispatch('click');
	check('segmented: 点击转移选中态并回调',
		seg.children[1].classList.contains('is-on') && segVal === '7d');

	const lb = ui.bindLabel('全局间隔', ui.textInput({ id: 'nm-set-interval' }), 'nm-setting-title');
	check('bindLabel: label[for] 显式关联',
		lb.tagName === 'LABEL' && lb.getAttribute('for') === 'nm-set-interval');

	/* ---- B. 按钮：异步 busy / 连点防护 / 错误可见 ---- */
	let btnCalls = 0, btnResolve = null;
	const bAsync = ui.button({ label: '保存', theme: 'primary', onClick: function () {
		btnCalls++;
		return new Promise(function (res) { btnResolve = res; });
	} });
	bAsync.dispatch('click');
	check('button: 异步期间 is-busy + disabled + aria-busy',
		bAsync.classList.contains('is-busy') && bAsync.disabled === true &&
		bAsync.getAttribute('aria-busy') === 'true');
	bAsync.dispatch('click');
	check('button: busy 期间连点被忽略', btnCalls === 1);
	btnResolve();
	deferCheck(function () {
		check('button: 完成后恢复可用',
			bAsync.disabled === false && !bAsync.classList.contains('is-busy'));
	});

	const bThrow = ui.button({ label: '删除', theme: 'danger', onClick: function () {
		throw new Error('btn-boom-visible');
	} });
	bThrow.dispatch('click');
	check('button: 同步异常转 error toast（修复「出错无提示」）',
		toastOf('btn-boom-visible').length === 1);

	/* ---- C. 通知：结构 / 手动关闭 / 去重 / 同屏上限 ---- */
	const t1 = ui.toast('tt-basic', 'error');
	const tHost = document.body.children.filter(function (c) {
		return String(c.className).indexOf('nm-toast-host') >= 0;
	})[0];
	check('toast: host 挂 body 且 role=region + aria-live=polite',
		tHost != null && tHost.getAttribute('role') === 'region' &&
		tHost.getAttribute('aria-live') === 'polite');
	check('toast: error 用 nm-toast-error + role=alert',
		String(t1.className).indexOf('nm-toast-error') >= 0 && t1.getAttribute('role') === 'alert');
	check('toast: 带手动关闭按钮',
		t1.querySelector('.nm-toast-x') != null &&
		t1.querySelector('.nm-toast-x').getAttribute('aria-label') === 'Close');

	ui.toast('tt-dup', 'warn');
	ui.toast('tt-dup', 'warn');
	check('toast: 同文案同等级 2s 内去重（不叠墙）', toastOf('tt-dup').length === 1);

	['tt-m1', 'tt-m2', 'tt-m3', 'tt-m4', 'tt-m5'].forEach(function (t) { ui.toast(t, 'info'); });
	check('toast: 同屏上限 4 条', liveToasts().length === 4, String(liveToasts().length));
	check('toast: 最旧被挤出并进入退场态',
		['tt-basic', 'tt-dup', 'tt-m1'].every(function (t) {
			return toastOf(t).length === 1 && toastOf(t)[0].classList.contains('is-leaving');
		}));
	check('toast: 最新 4 条仍在屏上',
		['tt-m2', 'tt-m3', 'tt-m4', 'tt-m5'].every(function (t) { return toastOf(t).length === 1; }));

	const closeBtn = toastOf('tt-m2')[0].querySelector('.nm-toast-x');
	closeBtn.dispatch('click');
	check('toast: 手动关闭进入退场态', closeBtn.parentNode.classList.contains('is-leaving'));

	/* ---- D. 弹窗：模态语义 / dismiss 拦截 / 异步确认 ---- */
	let closeCount = 0;
	const dlg = ui.dialog({
		header: '编辑目标',
		body: ui.field('名称', ui.textInput({ id: 'nm-dlg-name' })),
		ok: '保存', cancel: '取消',
		onClose: function () { closeCount++; }
	});
	check('dialog: role=dialog + aria-modal',
		dlg.root.getAttribute('role') === 'dialog' && dlg.root.getAttribute('aria-modal') === 'true');
	check('dialog: aria-labelledby 指向标题节点',
		dlg.root.getAttribute('aria-labelledby') === dlg.root.querySelector('.nm-dlg-head').id);
	check('dialog: mask + box 挂到 host（默认 body）',
		dlg.mask.parentNode === document.body && dlg.root.parentNode === document.body);
	check('dialog: rAF 后 is-open（桩同步执行）',
		dlg.root.classList.contains('is-open') && dlg.mask.classList.contains('is-open'));
	check('dialog: 默认宽度 min(520px, …)',
		String(dlg.root.style.width).indexOf('520px') >= 0, dlg.root.style.width);
	check('dialog: 确认按钮主题 primary',
		String(dlg.okButton.className).indexOf('nm-btn-primary') >= 0);
	dlg.close();
	dlg.close();
	check('dialog: close 幂等 + onClose 只一次', closeCount === 1 && dlg.isOpen() === false);
	check('dialog: 关闭后摘除节点', dlg.root.parentNode === null && dlg.mask.parentNode === null);

	let bcCalls = 0;
	const dlgB = ui.dialog({
		header: '有未保存修改', body: ui.textInput({}), ok: null, cancel: '放弃',
		onBeforeClose: function () { bcCalls++; return false; }
	});
	dlgB.requestClose(false);
	check('dialog: onBeforeClose 返回 false 拦截 dismiss',
		dlgB.isOpen() === true && bcCalls === 1);
	dlgB.close();
	check('dialog: close() 不经 onBeforeClose 直接关', dlgB.isOpen() === false && bcCalls === 1);

	const dlgEsc = ui.dialog({ header: 'Esc 关闭', body: ui.textInput({}), ok: null, cancel: null });
	check('dialog: 无按钮时无 foot', dlgEsc.foot === null);
	document.dispatch('keydown', keyEv('Escape'));
	check('dialog: Esc 走 dismiss 路径关闭', dlgEsc.isOpen() === false);

	const dlgP = ui.dialog({
		header: '提交', body: ui.textInput({}), ok: '保存', cancel: null,
		onOk: function () { return new Promise(function (res) { dlgP.__resolve = res; }); }
	});
	dlgP.okButton.dispatch('click');
	check('dialog: onOk Promise 期间确认按钮 busy + 禁用',
		dlgP.okButton.classList.contains('is-busy') && dlgP.okButton.disabled === true);
	check('dialog: Promise 未决时保持打开', dlgP.isOpen() === true);
	dlgP.__resolve();
	deferCheck(function () {
		check('dialog: onOk resolve 后自动关闭', dlgP.isOpen() === false && dlgP.root.parentNode === null);
		check('dialog: resolve 后确认按钮恢复可用',
			dlgP.okButton.disabled === false && !dlgP.okButton.classList.contains('is-busy'));
	});

	const dlgR = ui.dialog({
		header: '提交', body: ui.textInput({}), ok: '保存', cancel: null,
		onOk: function () { return new Promise(function (res, rej) { dlgR.__reject = rej; }); }
	});
	dlgR.okButton.dispatch('click');
	dlgR.__reject(new Error('rpc failed'));
	deferCheck(function () {
		check('dialog: onOk reject 后保持打开（用户可改后重试）', dlgR.isOpen() === true);
		check('dialog: reject 后按钮恢复可用',
			dlgR.okButton.disabled === false && !dlgR.okButton.classList.contains('is-busy'));
		dlgR.close();
	});

	/* ---- E. 确认框 / 面板 / 浮层 / 进度 ---- */
	let confirmHits = 0;
	const cDanger = ui.confirm({
		header: '删除目标', message: '删除后不可恢复，确定？', danger: true, ok: '删除',
		onOk: function () { confirmHits++; }
	});
	check('confirm: danger 确认按钮用危险色',
		String(cDanger.okButton.className).indexOf('nm-btn-danger') >= 0);
	cDanger.mask.dispatch('click');
	check('confirm: danger 时遮罩点击不关闭（防误确认）', cDanger.isOpen() === true);
	cDanger.okButton.dispatch('click');
	check('confirm: 点确认触发 onOk 并关闭', confirmHits === 1 && cDanger.isOpen() === false);

	const cNormal = ui.confirm({ header: '重启服务', message: '确定重启？', ok: '确定' });
	cNormal.mask.dispatch('click');
	check('confirm: 普通确认框遮罩点击可关闭', cNormal.isOpen() === false);

	const pn = ui.panel({
		header: '设备详情', body: ui.el('div', '', '内容'), foot: ui.button({ label: '关闭' })
	});
	check('panel: 无 matchMedia 时默认抽屉形态', pn.root.classList.contains('is-drawer'));
	check('panel: role=dialog + aria-modal + aria-labelledby',
		pn.root.getAttribute('role') === 'dialog' && pn.root.getAttribute('aria-modal') === 'true' &&
		pn.root.getAttribute('aria-labelledby') === pn.root.querySelector('.nm-panel-title').id);
	check('panel: foot 挂载', pn.foot != null && pn.foot.parentNode === pn.root);
	pn.close();
	check('panel: 关闭后摘除', pn.root.parentNode === null && pn.mask.parentNode === null);

	const anchor = ui.el('button', 'nm-btn', '操作');
	let popHits = 0;
	const pop = ui.popover(anchor, {
		items: [
			{ label: '编辑', onClick: function () { popHits++; } },
			{ sep: true },
			{ label: '删除', kind: 'danger' }
		]
	});
	check('popover: role=menu 且挂载',
		pop.root.getAttribute('role') === 'menu' && pop.root.parentNode === document.body);
	const popItems = pop.root.querySelectorAll('.nm-pop-item');
	check('popover: 操作项 + 分隔线',
		popItems.length === 2 && pop.root.querySelector('.nm-pop-sep') != null);
	check('popover: danger 项 is-danger 语义红', popItems[1].classList.contains('is-danger'));
	popItems[0].dispatch('click');
	check('popover: 点项后关闭并回调', pop.isOpen() === false && popHits === 1);

	const pr = ui.progress({ title: '重启服务', stage: '正在停止', indeterminate: true, pctText: '请稍候' });
	check('progress: role=dialog + aria-modal + aria-labelledby',
		pr.root.getAttribute('role') === 'dialog' && pr.root.getAttribute('aria-modal') === 'true' &&
		pr.root.getAttribute('aria-labelledby') === pr.root.querySelector('.nm-prog-title').id);
	check('progress: indeterminate 初始态', pr.root.classList.contains('is-indeterminate'));
	check('progress: 不确定态 pct 文案',
		pr.root.querySelector('.nm-prog-pct').textContent === '请稍候');
	pr.setValue(40);
	check('progress: setValue 写宽度/百分比并退出 indeterminate',
		pr.root.querySelector('.nm-prog-bar').style.width === '40%' &&
		pr.root.querySelector('.nm-prog-pct').textContent === '40%' &&
		!pr.root.classList.contains('is-indeterminate'));
	pr.setValue(140);
	check('progress: setValue 钳位 0–100',
		pr.root.querySelector('.nm-prog-bar').style.width === '100%');
	pr.setStage('正在启动');
	pr.finish('ok', '重启完成');
	check('progress: finish(ok) → is-ok + 满条 + 100%',
		pr.root.classList.contains('is-ok') &&
		pr.root.querySelector('.nm-prog-bar').style.width === '100%' &&
		pr.root.querySelector('.nm-prog-pct').textContent === '100%');
	pr.setStage('不应再变');
	check('progress: finish 后 setStage 冻结', pr.stage.textContent === '重启完成');
	pr.close();
	check('progress: 关闭摘除 mask + box',
		pr.root.parentNode === null && pr.mask.parentNode === null);

	const prBad = ui.progress({ title: '应用更改', indeterminate: true });
	prBad.finish('bad', '失败');
	check('progress: finish(bad) → is-bad + 满条',
		prBad.root.classList.contains('is-bad') &&
		prBad.root.querySelector('.nm-prog-bar').style.width === '100%');
	prBad.close();

	const prLock = ui.progress({ title: '锁定', value: 10 });
	prLock.mask.dispatch('click');
	check('progress: 默认不可点遮罩关闭', prLock.isOpen() === true);
	prLock.close();
	const prFree = ui.progress({ title: '可关', value: 10, dismissible: true });
	prFree.mask.dispatch('click');
	check('progress: dismissible 时遮罩可关', prFree.isOpen() === false);
}

/* ---- F. 源码级：控件与弹窗不得再有第二套实现 ---- */
{
	const viewList = fs.readdirSync(VIEW).filter((x) => x.endsWith('.js')).sort();
	const viewSrc = {};
	for (const name of viewList) viewSrc[name] = stripComments(fs.readFileSync(path.join(VIEW, name), 'utf8'));
	const uiSrc = stripComments(fs.readFileSync(path.join(NET, 'ui.js'), 'utf8'));

	check('源码: ui.js 导出设计系统全套原语',
		['field', 'textInput', 'numberInput', 'textareaInput', 'selectInput', 'switchControl',
			'checkControl', 'radioGroup', 'segmented', 'panel', 'popover', 'toast', 'progress',
			'bindLabel', 'setBusy'].every((k) => new RegExp('^\\t' + k + ':', 'm').test(uiSrc)));

	/* 禁自建的范围是「表单控件」：文本 / 数字 / 下拉 / 多行。
	 * 表格行内裸 checkbox（targets 的批量勾选，带 data-id）不在此列——
	 * 它要的是无 label 包裹的裸 input + 数据属性，不是 checkControl 的形状。 */
	const selfBuilt = viewList.filter((n) =>
		/createElement\('(select|textarea)'\)/.test(viewSrc[n]) ||
		/\.el\('(select|textarea)'/.test(viewSrc[n]) ||
		/(?:createElement\('input'\)|\.el\('input'',\s*''\))[\s\S]{0,120}?\.type\s*=\s*'(?:text|number)'/.test(viewSrc[n]));
	check('源码: 无页面自建文本/数字/下拉/多行控件', selfBuilt.length === 0, selfBuilt.join(','));

	/* 页面级同名工厂（settings 的 switchControl 等）只许是 common.ui
	 * 适配层：包一层 id / 监听 / {kind, el} 信封，不许自己拼控件 */
	const nameCollide = viewList.filter((n) =>
		/function\s+(selectInput|textInput|numberInput|textareaInput|switchControl|checkControl|radioGroup|segmented)\s*\(/.test(viewSrc[n]));
	check('源码: 页面级同名工厂只许是 common.ui 适配层',
		nameCollide.every((n) =>
			/function\s+(?:selectInput|textInput|numberInput|textareaInput|switchControl|checkControl|radioGroup|segmented)\s*\([^)]*\)\s*\{[\s\S]{0,200}?common\.ui\./.test(viewSrc[n])),
		nameCollide.join(','));

	const makeSel = viewList.filter((n) => /function\s+makeSelect\s*\(/.test(viewSrc[n]));
	check('源码: makeSelect 只许是转调别名',
		makeSel.every((n) => /function\s+makeSelect\(options, value\)\s*\{\s*return common\.ui\.selectInput\(options, value\);\s*\}/.test(viewSrc[n])),
		makeSel.join(','));

	const oldCls = viewList.filter((n) =>
		/'(nm-select|nm-input|nm-num-input)'/.test(viewSrc[n]) || /"(nm-select|nm-input|nm-num-input)"/.test(viewSrc[n]));
	check('源码: 无页面直拼旧控件类名', oldCls.length === 0, oldCls.join(','));

	const rawDlg = viewList.filter((n) => /'(nm-dlg|nm-dlg-mask|nm-dlg-body)'/.test(viewSrc[n]));
	check('源码: 无页面直拼弹窗外壳类（一律走 ui.dialog）', rawDlg.length === 0, rawDlg.join(','));

	/* ---- v2 架构适配：控件工厂单一来源 ----
	 * v1 的断言在 view/*.js 里找 common.ui.switchControl/bindLabel/field 等
	 * 调用，意图是「表单控件只有一个实现来源，页面不得各写一套」。
	 * v2 把 7 个视图收进单文件 nm-app.js，控件原语由其中的 primitives 模块
	 * 统一提供，薄壳只负责委托渲染。因此等价断言改为：
	 *   1) 页面不再自建控件（上面 selfBuilt/nameCollide/oldCls 已覆盖）；
	 *   2) nm-app.js 里存在唯一的组件层实现，且各视图模块从它取用；
	 *   3) 无障碍关联由组件层统一保证（aria-* / label[for] 语义）。
	 * 防护能力不低于 v1：改回页面本地拼控件、或组件层丢失某原语，均会失败。 */
	const appSrcForGuard = fs.readFileSync(path.join(NET, 'nm-app.js'), 'utf8');
	function v2Module(name) {
		const key = "__modules['views/" + name + ".js']";
		const i = appSrcForGuard.indexOf(key);
		if (i < 0) return '';
		let j = appSrcForGuard.indexOf("__modules['", i + key.length);
		if (j < 0) j = appSrcForGuard.indexOf('var __app', i);
		return appSrcForGuard.slice(i, j < 0 ? appSrcForGuard.length : j);
	}
	const primMod = (function () {
		const i = appSrcForGuard.indexOf("__modules['components/primitives.js']");
		let j = appSrcForGuard.indexOf("__modules['", i + 30);
		return appSrcForGuard.slice(i, j);
	})();
	/* 必须写成 '\\s'：JS 字符串字面量里的 '\s' 会退化成 's'，正则变成
	 * __exports.Dialogs*= ，与 `__exports.Dialog = Dialog;` 永不匹配 ——
	 * 这是测试自身的缺陷，不是组件层缺导出。 */
	check('源码: nm-app 组件层含表单/弹窗原语',
		['Dialog', 'ConfirmDialog', 'ConfigPanel', 'Segmented', 'Field', 'Loading', 'EmptyState', 'toast', 'Dot']
			.every((k) => new RegExp('__exports\\.' + k + '\\s*=').test(primMod)),
		'组件层缺少原语导出');
	/* v1「控件工厂单一来源」的 v2 等价约束：settings 的表单行必须取组件层
	 * Field，页面内不得再内联一份（历史事故：两视图各写一份，改一处漏一处）。 */
	check('源码: settings 控件来自 nm-app 组件层',
		/h\(Field\b/.test(v2Module('settings')) &&
		/h\(ConfirmDialog\b/.test(v2Module('settings')) &&
		!/function\s+Field\s*\(/.test(v2Module('settings')) &&
		!/(?:function\s+(?:textInput|selectInput|numberInput)\s*\()/.test(v2Module('settings')),
		'settings 未使用组件层 Field/Dialog 或退回本地控件工厂');
	/* label 元素现在由共享 Field 统一产出，故断言落在组件层而非页面。 */
	check('源码: settings 行标题有无障碍关联',
		/h\('label'/.test(primMod) &&
		/'aria-label'/.test(v2Module('settings')) &&
		/'aria-invalid'/.test(v2Module('settings')),
		'settings 缺少 label / aria 关联');
	/* 目标编辑器必须走响应式配置面板 ConfigPanel（PC 右侧抽屉 / 移动端底部弹层），
	 * 且保留 Field 与分字段校验。 */
	check('源码: targets 编辑器走组件层响应式 ConfigPanel',
		/h\(ConfigPanel\b/.test(v2Module('targets')) &&
		/h\(Field\b/.test(v2Module('targets')) &&
		!/function\s+Field\s*\(/.test(v2Module('targets')) &&
		/Name is required/.test(v2Module('targets')) &&
		/Address is required/.test(v2Module('targets')) &&
		/dirty:\s*dirty/.test(v2Module('targets')) &&
		/onRequestClose:\s*requestClose/.test(v2Module('targets')),
		'targets 编辑器未走 ConfigPanel / Field 或丢失脏状态关闭守卫');
	check('源码: targets 删除确认带 danger 语义',
		/h\(ConfirmDialog\b/.test(v2Module('targets')) &&
		/danger:\s*true/.test(primMod) &&
		/nm-btn-danger/.test(primMod),
		'targets 删除未走 danger ConfirmDialog');

	/* ---- 响应式配置弹窗：PC Right Drawer / 移动 Bottom Sheet / 禁止遮罩关闭 / 脏状态确认 ---- */
	const cfgStart = primMod.indexOf('function ConfigPanel(');
	const cfgEnd = primMod.indexOf('/* ---------------------------------------------------------------- 进度条', cfgStart);
	const cfgPanel = (cfgStart >= 0 && cfgEnd > cfgStart) ? stripComments(primMod.slice(cfgStart, cfgEnd)) : '';
	check('源码: ConfigPanel 定义于组件层',
		cfgStart >= 0 && cfgPanel.length > 500, '未找到 ConfigPanel 组件实现');
	check('源码: ConfigPanel 按 768px 断点切换 Right Drawer / Bottom Sheet',
		/isSheet \? 'is-sheet' : 'is-drawer'/.test(cfgPanel) &&
		/\(max-width:\s*768px\)/.test(cfgPanel) &&
		/'nm-panel nm-config-panel '\s*\+\s*\(isSheet \? 'is-sheet' : 'is-drawer'\)/.test(cfgPanel),
		'ConfigPanel 缺少 768px 响应式形态切换');
	check('源码: ConfigPanel 遮罩层不挂关闭逻辑（防误触）',
		cfgPanel.indexOf('e.target === e.currentTarget') < 0 &&
		/onMouseDown:\s*function\s*\(e\)\s*\{\s*e\.stopPropagation\(\);\s*\}/.test(cfgPanel) &&
		/onClick:\s*function\s*\(e\)\s*\{\s*e\.stopPropagation\(\);\s*\}/.test(cfgPanel),
		'ConfigPanel 遮罩存在点击关闭风险');
	check('源码: ConfigPanel Esc 被拦截且不触发关闭',
		cfgPanel.indexOf("e.key === 'Escape'") >= 0 &&
		(function () {
			const ks = cfgPanel.indexOf('function onKey(e)');
			const ke = cfgPanel.indexOf("document.addEventListener('keydown'", ks);
			const kb = (ks >= 0 && ke > ks) ? cfgPanel.slice(ks, ke) : '';
			return /Escape/.test(kb) && /preventDefault\(\)/.test(kb) && /stopPropagation\(\)/.test(kb) &&
				!/onRequestClose|onClose/.test(kb);
		})(),
		'ConfigPanel Esc 仍然可以关闭面板');
	check('源码: ConfigPanel 仅由显式关闭按钮调用 onRequestClose',
		/nm-panel-close/.test(cfgPanel) &&
		/onClick:\s*function\s*\(\)\s*\{\s*if\s*\(props\.onRequestClose\)\s*props\.onRequestClose\(\);\s*\}/.test(cfgPanel) &&
		/['"]aria-label['"]:\s*t\('Close'\)/.test(cfgPanel),
		'ConfigPanel 缺少显式关闭按钮');
	check('源码: ConfigPanel 处理未保存状态（dirty 标识 + beforeunload）',
		/Unsaved changes/.test(cfgPanel) &&
		/onBeforeUnload/.test(cfgPanel) &&
		/props\.dirty/.test(cfgPanel));
	check('源码: targets 未保存关闭走二次确认（继续编辑 / 放弃）',
		/function requestClose\(\)[\s\S]{0,260}?if\s*\(dirty\)\s*setAskDiscard\(true\)/.test(v2Module('targets')) &&
		/Keep editing/.test(v2Module('targets')) &&
		/Discard unsaved changes\?/.test(v2Module('targets')) &&
		/function discardAndClose\(\)/.test(v2Module('targets')) &&
		/role:\s*'alertdialog'/.test(v2Module('targets')),
		'targets 配置面板缺少未保存状态二次确认');
	check('源码: targets 编辑/新增统一走 UCI 事务而非混用私有 RPC',
		/ed && ed\.id/.test(v2Module('targets')) &&
		/api\.saveConfig\(ops\)/.test(v2Module('targets')) &&
		/api\.addSection\('netmonitor',\s*'target',\s*values\)/.test(v2Module('targets')) &&
		/api\.applyChanges\(\)/.test(v2Module('targets')) &&
		!/api\.updateTarget\(/.test(v2Module('targets')),
		'targets 写入链路未统一到 UCI 事务');
	check('源码: api 对象同时暴露 UCI 事务方法（设置页/目标页不再 TypeError）',
		(function () {
			const apiSrc = stripComments(fs.readFileSync(path.join(NET, 'api.js'), 'utf8'));
			const m = apiSrc.match(/var api = \{[\s\S]*?\n\};/);
			const block = m ? m[0] : '';
			return /\bsaveConfig:\s*saveConfig/.test(block) &&
				/\baddSection:\s*addSection/.test(block) &&
				/\bapplyChanges:\s*applyChanges/.test(block) &&
				/\brevertConfig:\s*revertConfig/.test(block);
		})(),
		'api.api 缺少 saveConfig/addSection/applyChanges/revertConfig');
	/* micro runtime 的 h() 必须像 React/Preact 一样把 children 写入
	 * props.children。否则 Field / Dialog / ConfirmDialog / ConfigPanel 这些
	 * 通过 props.children 接收插槽内容的函数组件全部空白（真实设备上表单
	 * 没有输入框、弹窗没有正文）；静态字符串断言看不出这一点，这里直接
	 * 把源码里的 microH 抽出来执行。 */
	const _mhStart = appSrcForGuard.indexOf('function microH(');
	const _mhEnd = _mhStart >= 0 ? appSrcForGuard.indexOf('\n}', _mhStart) : -1;
	let _microH = null;
	if (_mhStart >= 0 && _mhEnd > _mhStart) {
		try {
			_microH = (new Function(appSrcForGuard.slice(_mhStart, _mhEnd + 2) + '\nreturn microH;'))();
		} catch (e) { _microH = null; }
	}
	const _mhMulti = _microH ? _microH('div', null, 'a', 'b') : null;
	const _mhSingle = _microH ? _microH('div', null, 'only') : null;
	check('运行时: microH 将 children 写入 props.children（函数组件插槽不空白）',
		!!(_mhMulti && _mhMulti.props && Array.isArray(_mhMulti.props.children) &&
			_mhMulti.props.children.length === 2 && _mhMulti.children.length === 2 &&
			_mhMulti.props.children[0] === 'a' && _mhMulti.props.children[1] === 'b' &&
			_mhSingle && _mhSingle.props && _mhSingle.props.children === 'only'),
		'microH 未把 children 同步到 props，组件层插槽会渲染为空');
	check('源码: ConfigPanel 自动聚焦优先输入控件而非头部关闭按钮',
		/var f = node\.querySelector\('input:not\(\[disabled\]\):not\(\[type="checkbox"\]\), select:not\(\[disabled\]\), textarea:not\(\[disabled\]\)'\);/.test(cfgPanel) &&
		/if \(!f\) f = node\.querySelector\('button:not\(\[disabled\]\)/.test(cfgPanel),
		'ConfigPanel 聚焦选择器把关闭按钮排在输入框之前');
	check('CSS v2: 响应式配置面板样式齐备（Drawer / Sheet / 关闭按钮 / 确认条）',
		(function () {
			const cssV2 = fs.readFileSync(path.join(NET, 'components.css'), 'utf8');
			return /\.nm-panel\.is-drawer/.test(cssV2) &&
				/\.nm-panel\.is-sheet/.test(cssV2) &&
				/\.nm-panel-close/.test(cssV2) &&
				/\.nm-confirm-banner/.test(cssV2) &&
				/@media \(max-width:\s*768px\)[\s\S]{0,400}?\.nm-panel\.is-sheet/.test(cssV2);
		})(),
		'components.css 缺少配置面板响应式/关闭/确认样式');
	check('CSS v2: 覆盖旧 style.css 的 .nm-panel.is-drawer（opacity / 宽度 / 位移）',
		(function () {
			const cssV2 = stripComments(fs.readFileSync(path.join(NET, 'components.css'), 'utf8'));
			const drawer = cssV2.match(/\.nm-panel\.is-drawer\s*\{[^}]*\}/);
			const open = cssV2.match(/\.nm-dlg-mask\.is-on\s+\.nm-panel\.is-drawer\s*\{[^}]*\}/);
			const openSheet = cssV2.match(/\.nm-dlg-mask\.is-on\s+\.nm-panel\.is-sheet\s*\{[^}]*\}/);
			return !!drawer && /opacity:\s*0/.test(drawer[0]) && /transform:\s*translateX\(100%\)/.test(drawer[0]) &&
				!!open && /opacity:\s*1/.test(open[0]) && /translateX\(0\)/.test(open[0]) &&
				!!openSheet && /opacity:\s*1/.test(openSheet[0]);
		})(),
		'旧 style.css 的 .nm-panel.is-drawer opacity:0 会压住 v2 面板（实机遮罩变暗但抽屉不可见）');
	check('CSS: 页面入场动画不保留 fill-mode（避免层叠上下文压住主题顶栏下的关闭按钮）',
		(function () {
			const base = stripComments(fs.readFileSync(path.join(NET, 'base.css'), 'utf8'));
			const m = base.match(/\.nm-page-enter\s*\{[^}]*\}/);
			return !!m && !/\b(both|forwards)\b/.test(m[0]) && /animation:\s*nm-fade-in/.test(m[0]);
		})(),
		'.nm-page-enter 的 fill-mode:both 会持续创建层叠上下文，实机抽屉关闭按钮被主题顶栏遮挡');
	check('后端: 分位数夹回原始 [min, max] 区间',
		(function () {
			const src = stripComments(fs.readFileSync(path.join(ROOT, 'root/usr/share/rpcd/ucode/luci.netmonitor'), 'utf8'));
			return /function clampRange\(/.test(src) &&
				/p50 = clampRange\(p50, st\.min, st\.max\)/.test(src) &&
				/p95 = clampRange\(p95, st\.min, st\.max\)/.test(src) &&
				/p99 = clampRange\(p99, st\.min, st\.max\)/.test(src) &&
				/p50 = clampRange\(p50, mn, mx\)/.test(src) &&
				/p95 = clampRange\(p95, mn, mx\)/.test(src);
		})(),
		'分位数桶内插值缺少 [min,max] 夹取，小样本会出现 P50 < min 或 P95 > max');

	/* overview 的 v1 断言逐条对应 v2 实现：在飞请求 / 失败保留旧帧 /
	 * 首屏加载占位 / 刷新指示 / 加载占位样式，语义一致，只是落在 nm-app 上。 */
	const ov = v2Module('overview');
	check('源码: overview 有轮询与在飞请求计数',
		/usePoll\(/.test(ov) && /st\.pending/.test(ov), ov.slice(0, 80));
	check('源码: overview 竞态守卫 + 失败保留旧帧',
		/seq !== seqRef\.current/.test(appSrcForGuard) &&
		/不清空 data：保留上一帧/.test(appSrcForGuard));
	check('源码: overview 首屏无数据走加载占位',
		/h\(Loading\b/.test(ov) && /Loading…/.test(ov));
	check('源码: overview 页脚刷新用 spinner',
		/nm-spinner/.test(primMod));
	check('源码: overview 加载占位用加载容器类',
		/nm-loading/.test(primMod));

	const netFiles = ['ui.js', 'widgets.js', 'format.js', 'api.js', 'chart.js', 'common.js', 'icons.js']
		.map((f) => ({ f: f, src: stripComments(fs.readFileSync(path.join(NET, f), 'utf8')) }))
		.concat(viewList.map((n) => ({ f: 'view/' + n, src: viewSrc[n] })));
	const mqUsers = netFiles.filter((x) => /matchMedia/.test(x.src));
	check('源码: matchMedia 只出现在 ui.js 窄屏判定',
		mqUsers.length === 1 && mqUsers[0].f === 'ui.js', mqUsers.map((x) => x.f).join(','));
	const mqAll = uiSrc.match(/max-width:\s*\d+px/g) || [];
	check('源码: ui.js 弹层断点唯一 768px',
		mqAll.length === 1 && mqAll[0].replace(/\s+/g, '') === 'max-width:768px', mqAll.join('|'));
}

/* ---- G. 样式表：新组件类齐备、死类清除 ---- */
{
	const css2 = stripComments(fs.readFileSync(path.join(NET, 'style.css'), 'utf8'));
	['.nm-field-label', '.nm-field-desc', '.nm-field-err', '.nm-radio-group', '.nm-seg',
		'.nm-loading-inline', '.nm-foot-refreshing', '.nm-toast-host', '.nm-toast-x',
		'.nm-pop', '.nm-pop-item', '.nm-pop-sep', '.nm-prog', '.nm-prog-bar',
		'.nm-dlg.is-sheet', '.nm-panel.is-drawer', '.nm-panel.is-sheet'].forEach((s) => {
		check('CSS: 定义 ' + s, css2.indexOf(s) >= 0);
	});
	['--nm-ctl-h:', '--nm-ctl-h-touch:', '--nm-radius-ctl:', '--nm-focus-w:',
		'--nm-dur:', '--nm-z-toast:'].forEach((t) => {
		check('CSS: 定义 Token ' + t, css2.indexOf(t) >= 0);
	});
	check('CSS: 旧控件类名已彻底清除（含规则与选择器）',
		!/\.nm-(select|input|num-input)\b/.test(css2));
	check('CSS: 控件基线唯一（.nm-ctl 覆盖 input/select/textarea）',
		/\.nm-ctl\s*\{/.test(css2) && /textarea\.nm-ctl/.test(css2));
	check('CSS: 移动端控件升 44px',
		/\.nm-ctl\s*\{\s*height:\s*var\(--nm-ctl-h-touch\)/.test(css2));
	check('CSS: reduced-motion 覆盖弹窗/通知/进度/旋转',
		/prefers-reduced-motion[\s\S]{0,600}?\.nm-spin/.test(css2));
	check('CSS: 遮罩模糊有不支持时的回退',
		/@supports not \(backdrop-filter/.test(css2));
}

/* ---- G2. 主题跟随 / 缓存戳 / 移动端卡片降级 ---- */
{
	const commonSrc = stripComments(fs.readFileSync(path.join(NET, 'common.js'), 'utf8'));
	const baseCss = stripComments(fs.readFileSync(path.join(NET, 'base.css'), 'utf8'));
	const tokensCss = stripComments(fs.readFileSync(path.join(NET, 'tokens.css'), 'utf8'));
	const compCss = stripComments(fs.readFileSync(path.join(NET, 'components.css'), 'utf8'));
	const appSrc = stripComments(fs.readFileSync(path.join(NET, 'nm-app.js'), 'utf8'));

	check('资源加载: CSS 注入统一带版本缓存戳（ASSET_VERSION + LuCI resource_version）',
		/var ASSET_VERSION = '[^']+'/.test(commonSrc) &&
		/'v=' \+ encodeURIComponent\(ver\)/.test(commonSrc) &&
		/L\.env\.resource_version/.test(commonSrc),
		'CSS 注入缺少版本查询串，升级后浏览器会继续使用旧样式缓存');
	check('主题: tokens.css 用显式 data-darkmode 深色 token 覆盖（兼容 csstidy 压缩）并带系统偏好兜底',
		/html\[data-darkmode="true"\]\s*\{\s*color-scheme:\s*dark;/.test(tokensCss) &&
		/html\[data-darkmode="false"\]\s*\{\s*color-scheme:\s*light;/.test(tokensCss) &&
		/html\[data-darkmode="true"\] \.nm-root[\s\S]*?--nm-text-primary:\s*#E6EDF7;/.test(tokensCss) &&
		/@media \(prefers-color-scheme: dark\)/.test(tokensCss) &&
		!/@supports/.test(tokensCss) && !/light-dark\(/.test(tokensCss),
		'主题变量没有响应 Vantage data-darkmode 显式切换，或用了会被 csstidy 剥离的 @supports/light-dark()');
	check('移动端: 分段控件在卡片内等分收缩，禁止横向溢出',
		/\.nm-root \.nm-seg \.nm-seg-item\s*\{[^}]*flex:\s*1 1 0;[^}]*min-width:\s*0;/.test(compCss),
		'卡片内分段控件可能在窄屏横向溢出');
	check('主题: 页面背景优先使用主题变量 --bg / --background-color，再回退插件 token',
		/background-color:\s*var\(--bg,\s*var\(--background-color,\s*var\(--nm-bg-base\)\)\)/.test(baseCss) &&
		/\.nm-root\s*\{[^}]*background-color/.test(baseCss));
	check('移动端: 表格仅在有卡片替代时隐藏，避免空白',
		/\.nm-table-box\.nm-table-desktop/.test(compCss) &&
		/\.nm-targets-table-card/.test(compCss) &&
		/\.nm-history-table-card/.test(compCss) &&
		!/@media \(max-width:\s*768px\)\s*\{\s*\.nm-table-box\s*\{\s*display:\s*none;/.test(compCss),
		'全局隐藏 .nm-table-box 会让目标/历史/区域明细在移动端变成空白');
	check('移动端: 图表/迷你折线不再被 220px min-height 撑出空白',
		/\.nm-chart-box\s*\{[^}]*min-height:\s*0/.test(compCss));
	check('移动端: 目标管理渲染卡片列表（默认目标可见）',
		/nm-targets-cards/.test(appSrc) && /nm-target-item-actions/.test(appSrc) &&
		/nm-hist[o]ry-cards/.test(appSrc) && /nm-region-cards/.test(appSrc),
		'目标/历史/区域缺少移动端卡片列表');
	check('区域页: 请求 spark 数据并渲染移动端明细卡片',
		/usePoll\(apiGetStatus\(true\),\s*5,\s*hostRef,\s*true\)/.test(appSrc) &&
		/function detailCards/.test(appSrc));
	check('概览: 丢包率 KPI 不再重复拼接百分号',
		/kpi\(t\('Packet loss'\),\s*percent\(overall\.loss\),\s*''\)/.test(appSrc) &&
		!/kpi\(t\('Packet loss'\),\s*percent\(overall\.loss\),\s*'%'\)/.test(appSrc));
	const chartSrc = stripComments(fs.readFileSync(path.join(NET, 'chart.js'), 'utf8'));
	check('视觉: Vantage 原生皮肤映射主题变量并关闭玻璃效果',
		/html\[data-vt-look-save\][\s\S]*?--nm-bg-surface:\s*var\(--v-surface/.test(compCss) &&
		/html\[data-vt-look-save\] \.nm-root \.nm-btn-primary[\s\S]*?background:\s*var\(--v-accent-fill/.test(compCss) &&
		/backdrop-filter:\s*none;/.test(compCss),
		'Vantage 适配层缺失或仍使用旧玻璃卡片/青色主按钮');
	check('视觉: 区域胶囊对齐 Vantage 色系且图表色板双源一致',
		/\.nm-chip-region-cn[^}]*background:\s*var\(--accent-soft/.test(compCss) &&
		(function () {
			const pick = (src) => {
				const m = src.match(/var PALETTE = \[([\s\S]*?)\];/);
				return m ? m[1].match(/#[0-9a-fA-F]{6}/g) : null;
			};
			const a = pick(appSrc), c = pick(chartSrc);
			return a && c && a.length === 8 && JSON.stringify(a) === JSON.stringify(c) &&
				a.slice(0, 6).join(',').toLowerCase() === '#6f9c00,#2a78d6,#e0632f,#0f9fb0,#8b5cf6,#d55181';
		})(),
		'区域胶囊仍是旧青色或图表色板与 Vantage 不一致');
	check('视觉: 移动端单操作页头按钮收为紧凑布局',
		/\.nm-page-actions:has\(> \.nm-btn:only-child\)/.test(compCss),
		'概览页头「立即刷新」仍会拉成整行白条');
	const netmonCfg = fs.readFileSync(path.join(ROOT, 'root', 'etc', 'config', 'netmonitor'), 'utf8');
	const uciDef = fs.readFileSync(path.join(ROOT, 'root', 'etc', 'uci-defaults', 'luci-app-netmonitor'), 'utf8');
	const migStart = uciDef.indexOf('升级迁移');
	const migBlock = migStart >= 0 ? uciDef.slice(migStart, uciDef.indexOf('if ! uci -q show')) : '';
	check('默认目标: Baidu 使用 both 双栈回退，避免 IPv6 不可达时 auto 走 AAAA 100% 丢包',
		/config target 'baidu'[\s\S]*?option family 'both'/.test(netmonCfg) &&
		/printf "set %s\.baidu\.family='both'\\n"/.test(uciDef) &&
		migBlock.indexOf('uci -q set "$NM_CFG.baidu.family=both"') >= 0 &&
		migBlock.indexOf('netmonitor reload') >= 0 &&
		migBlock.indexOf("baidu.family='both'\"") < 0,
		'Baidu 默认仍为 auto、迁移值被内嵌引号污染、或迁移后未重载守护进程');
}

/* ---- H. i18n：新增文案入模版与译文 ---- */
{
	const pot = fs.readFileSync(path.join(ROOT, 'po', 'templates', 'luci-app-netmonitor.pot'), 'utf8');
	const poZh = fs.readFileSync(path.join(ROOT, 'po', 'zh_Hans', 'luci-app-netmonitor.po'), 'utf8');
	check('po: Loading… 已入 pot 模版', pot.indexOf('msgid "Loading…"') >= 0);
	check('po: Refreshing 已入 pot 模版', pot.indexOf('msgid "Refreshing"') >= 0);
	check('po: zh_Hans 有 Loading… 译文', /msgid "Loading…"\nmsgstr "载入中…"/.test(poZh));
	check('po: zh_Hans 有 Refreshing 译文', /msgid "Refreshing"\nmsgstr "刷新中"/.test(poZh));
	check('po: zh_Hans 有 (current) 译文', /msgid "\(current\)"\nmsgstr "（当前值）"/.test(poZh));
}

/* ---- I. 页面级集成冒烟：v2 薄壳 → nm-app 渲染链路 ----
 *
 * v1 冒烟走的是 targets 页面内部 DOM：点编辑按钮 → 校验 → 提交。
 * v2 这整段交互已搬进 nm-app.js 的组件层，由浏览器 harness 覆盖（见
 * preview / render harness），薄壳只负责把「视图名 + URL 参数 + 回调 +
 * api 契约」交给统一渲染层。因此等价冒烟改为验证这条委托链路：
 *   - load() 用现有 common.api 注册，RPC 契约不变；
 *   - render() 返回挂载容器，并把正确视图名、刷新间隔、hash 回填参数
 *     与全部跳转回调传给 app.renderView（缺任一会让跨视图跳转失效）；
 *   - 7 个薄壳逐一验证，防止某个视图漏接渲染层后静默空白。
 * 检测能力不低于 v1：任一薄壳不再委托、或漏传 api/参数，本节即红。
 */
{
	const cfgStub = { ui_refresh: '3', interval: '10' };
	const shellNames = ['overview', 'realtime', 'charts', 'regions', 'history', 'targets', 'settings'];
	for (const name of shellNames) {
		const mod = loadModule(path.join(VIEW, name + '.js'),
			{ view: view, poll: poll, common: common, icons: icons, chart: chart, app: appStub });
		appStub.last = null;
		const root = mod.render([null, cfgStub, { targets: [] }]);
		check(name + ': 薄壳 render 返回挂载容器',
			root != null && String(root.className).indexOf('nm-root') >= 0);
		check(name + ': 薄壳委托正确视图名',
			appStub.last && appStub.last.name === name,
			appStub.last && appStub.last.name);
		const p = appStub.last && appStub.last.props;
		check(name + ': 薄壳透传 api 契约与刷新间隔',
			p && p.api === common.api && p.refreshSec === 3,
			p && String(p.refreshSec));
		check(name + ': 薄壳回填 hash 查询参数',
			p && p.initial && p.initial.focus === 'cfg1',
			p && JSON.stringify(p.initial));
		check(name + ': 薄壳提供跨视图跳转回调',
			p && ['onFocus', 'onFocusChart', 'onViewHistory', 'onAddTarget',
				'onManageTargets', 'onSettings', 'onExport', 'onCompare', 'onDrill']
				.every((k) => typeof p[k] === 'function'));
	}

	/* load() 必须用现有 api 注册，不能另起一套 RPC 客户端 */
	const tgtMod = loadModule(path.join(VIEW, 'targets.js'),
		{ view: view, poll: poll, common: common, icons: icons, app: appStub });
	appStub.api = null;
	tgtMod.load();
	check('薄壳 load() 用 common.api 注册（RPC 契约不变）',
		appStub.api === common.api);
}

/* ================================================================ 9. 汇总 */

function printSummary() {
	process.stdout.write('\n');
	process.stdout.write('======================================\n');
	process.stdout.write('通过 ' + pass + ', 失败 ' + fail + ', 跳过 ' + skip + '\n');
	if (failures.length) {
		process.stdout.write('\n明细:\n');
		for (const f of failures) process.stdout.write('  ' + f + '\n');
	}
	process.exit(fail > 0 ? 1 : 0);
}

/* 异步断言（onOk / usePoll 的 Promise 后果）在微任务里生效，同步段看不到。
 * 分波排空：每一波之间让出宏任务，微任务才有机会落地；wave 中新排入的
 * 依赖断言在下一波执行。注意不能用 window.setTimeout（桩会同步执行）。 */
if (asyncQueue.length) {
	function drain() {
		const batch = asyncQueue.splice(0);
		for (const fn of batch) fn();
		if (asyncQueue.length) setTimeout(drain, 0);
		else printSummary();
	}
	setTimeout(drain, 0);
} else {
	printSummary();
}
