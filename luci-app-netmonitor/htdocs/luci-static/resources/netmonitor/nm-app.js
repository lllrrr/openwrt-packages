/* netmonitor v2 预构建单文件 ESM — 由 build-dist.py 生成，请勿手改。
 * 模块数: 13；无外部依赖；设备端零构建。 */
var __modules = {};
function __require(id){ return __modules[id]; }
__modules['lib/runtime.js'] = (function(){
var __exports = {};
/*
 * UI 运行时（同构接口：h / render / useState / useEffect / useMemo / Fragment）
 *
 * 设计意图（见 FRAMEWORK-DECISION.md §5）：
 *   视图代码只依赖本文件导出的同构接口，不直接 import 任何框架。
 *   - 产物模式：app.entry.js 注入 Preact 实现（preact + preact/hooks），体积/心智最优。
 *   - 无构建回退：本文件内置一个 ~2KB 的 micro 实现（keyed diff + hooks），
 *     设备端只要有原生 ES module 即可运行，零构建、零外部依赖。
 *   两者 API 完全同构，切换只改注入，不改任何视图/组件代码。
 *
 * 说明：micro 实现刻意保持精简（监控面板场景：节点结构稳定、字段固定、
 * 高频轮询需要 keyed 局部更新），不追求覆盖 React 全部语义；需要完整生态时
 * 注入 Preact 即可。
 */

/* ---------------------------------------------------------------- 注入点 */
var impl = null;

/** 由 app.entry.js 在启动时注入框架实现（Preact）。未注入时使用内置 micro。 */
function useImplementation(preact, hooks) {
	impl = {
		h: preact.h,
		Fragment: preact.Fragment,
		render: preact.render,
		useState: hooks.useState,
		useEffect: hooks.useEffect,
		useMemo: hooks.useMemo,
		useRef: hooks.useRef,
		useCallback: hooks.useCallback
	};
	return impl;
}

/* ---------------------------------------------------------------- 内置 micro 实现 */

var SVG_NS = 'http://www.w3.org/2000/svg';
var VOID_TAGS = { input: 1, br: 1, img: 1, hr: 1, meta: 1, link: 1, source: 1, use: 1, path: 1, circle: 1, line: 1, rect: 1, polyline: 1, polygon: 1 };

/** 创建虚拟节点。 */
function microH(tag, props, children) {
	var args = Array.prototype.slice.call(arguments, 2);
	var flat = [];
	for (var i = 0; i < args.length; i++) {
		var c = args[i];
		if (c == null || c === false || c === true) continue;
		if (Array.isArray(c)) flat = flat.concat(c);
		else flat.push(c);
	}
	props = props || {};
	/* 与 React/Preact 的 h() 对齐：把 children 同步挂到 props 上。
	 * 组件层 Field / Dialog / ConfirmDialog / ConfigPanel 全部通过
	 * props.children 渲染插槽内容；旧实现只把 children 存在 vnode.children，
	 * 函数组件拿到的 props.children 恒为 undefined —— 表单输入框、弹窗正文、
	 * 确认框文案在真实设备上全部空白（静态单测不执行 micro runtime，漏检）。 */
	if (!('children' in props) && flat.length)
		props.children = (flat.length === 1) ? flat[0] : flat;
	return {
		tag: tag,
		key: (props.key != null) ? props.key : null,
		props: props,
		children: flat
	};
}

/* hooks 状态：以组件实例为单位存储，currentInstance 指向正在渲染的函数组件 */
var currentInstance = null;
var pendingEffects = [];

function makeInstance(vnode) {
	return { vnode: vnode, hooks: [], idx: 0, dom: null, children: [], mounted: false };
}

function getHook(inst, init) {
	var i = inst.idx++;
	/* init() 返回的已经是各 hook 自己的状态对象（useState 是 {value,set}，
	 * useRef 是 {current}，useEffect 是 {deps,cleanup}）。再包一层会让
	 * useState 返回状态对象本身而不是初值，是此前 q.trim/list.map 报错的根因。 */
	if (inst.hooks[i] === undefined) inst.hooks[i] = init();
	return inst.hooks[i];
}

function microUseState(initial) {
	var inst = currentInstance;
	var h = getHook(inst, function() {
		return {
			value: (typeof initial === 'function') ? initial() : initial,
			set: function(v) {
				var nv = (typeof v === 'function') ? v(h.value) : v;
				if (nv === h.value) return;
				h.value = nv;
				scheduleRender(inst);
			}
		};
	});
	return [h.value, h.set];
}

function microUseEffect(fn, deps) {
	var inst = currentInstance;
	var h = getHook(inst, function() { return { deps: undefined, cleanup: null }; });
	var changed = (h.deps === undefined) ||
		(!deps) ||
		(deps.length !== h.deps.length) ||
		deps.some(function(d, i) { return d !== h.deps[i]; });
	if (changed) {
		h.deps = deps ? deps.slice() : undefined;
		pendingEffects.push(function() {
			if (typeof h.cleanup === 'function') { try { h.cleanup(); } catch (e) {} }
			h.cleanup = fn() || null;
		});
	}
}

function microUseMemo(fn, deps) {
	var inst = currentInstance;
	var h = getHook(inst, function() { return { deps: undefined, value: undefined, has: false }; });
	var changed = !h.has || !deps || deps.length !== h.deps.length ||
		deps.some(function(d, i) { return d !== h.deps[i]; });
	if (changed) {
		h.value = fn();
		h.deps = deps ? deps.slice() : [];
		h.has = true;
	}
	return h.value;
}

function microUseRef(initial) {
	var h = getHook(currentInstance, function() { return { current: initial }; });
	return h;
}

function microUseCallback(fn, deps) { return microUseMemo(function() { return fn; }, deps); }

/* 重渲染调度：微任务合并同一实例的多次 setState */
var renderQueue = [];
var renderScheduled = false;
function scheduleRender(inst) {
	renderQueue.push(inst);
	if (renderScheduled) return;
	renderScheduled = true;
	Promise.resolve().then(function() {
		renderScheduled = false;
		var q = renderQueue; renderQueue = [];
		for (var i = 0; i < q.length; i++) flushInstance(q[i]);
	});
}

function isVNode(v) { return v && typeof v === 'object' && typeof v.tag !== 'undefined'; }
function toVNode(c) {
	if (isVNode(c)) return c;
	return microH('#text', null, [String(c)]);
}

/* DOM props 应用：事件以 on* 绑定，className/class 兼容，表单 value/checked 同步 */
function applyProps(dom, props, prev) {
	prev = prev || {};
	for (var k in props) {
		if (k === 'key' || k === 'children') continue;
		var v = props[k];
		if (v === prev[k] && k !== 'value' && k !== 'checked') continue;
		if (k === 'class' || k === 'className') {
			dom.setAttribute('class', v == null ? '' : String(v));
		} else if (k === 'style' && v && typeof v === 'object') {
			for (var sk in v) dom.style[sk] = v[sk];
		} else if (/^on[A-Z]/.test(k)) {
			var evt = k.slice(2).toLowerCase();
			if (prev[k] !== v) {
				if (prev[k]) dom.removeEventListener(evt, prev[k]);
				if (typeof v === 'function') dom.addEventListener(evt, v);
			}
		} else if (k === 'dangerouslySetInnerHTML') {
			if (v && v.__html != null) dom.innerHTML = v.__html;
		} else if (k === 'innerHTML') {
			/* 源码里大量 SVG 宿主用 innerHTML: svgString 注入内置图形。
			 * 若不当作特殊属性处理，会落到下方 setAttribute('innerHTML', ...)
			 * 只设置一个同名 DOM 属性而不产生任何子节点，SVG 全部不可见。
			 * 这些字符串均为内置常量，无用户输入，可安全注入。 */
			if (v !== prev[k]) dom.innerHTML = v == null ? '' : String(v);
		} else if (k === 'value' || k === 'checked') {
			try { dom[k] = v == null ? '' : v; } catch (e) {}
			if (v == null || v === false) dom.removeAttribute(k);
			else dom.setAttribute(k, v === true ? '' : String(v));
		} else if (k === 'ref') {
			if (typeof v === 'function') v(dom);
			else if (v && typeof v === 'object') v.current = dom;
		} else if (v === false || v == null) {
			dom.removeAttribute(k);
		} else if (v === true) {
			dom.setAttribute(k, '');
		} else {
			dom.setAttribute(k, String(v));
		}
	}
	for (var pk in prev) {
		if (pk === 'key' || pk === 'children' || pk in props) continue;
		if (/^on[A-Z]/.test(pk) && typeof prev[pk] === 'function')
			dom.removeEventListener(pk.slice(2).toLowerCase(), prev[pk]);
		else dom.removeAttribute(pk === 'className' ? 'class' : pk);
	}
}

/* 表格结构守卫：micro runtime 对 <table> 子节点做 diff 时，浏览器会把
 * 失配的 <tbody>/<tr> foster-parenting 到 table 外，导致数据行脱离列宽约束、
 * 全部挤到左侧。给 .nm-table-box 挂此 ref，用 MutationObserver 持续把游离的
 * THEAD/TBODY/TFOOT 移回 table，保证列布局正确。 */
var __nmGuardTableBox = function guardTableBox(el) {
	if (!el || el.__nmTableGuard) return;
	el.__nmTableGuard = true;
	function fix() {
		var table = el.querySelector(':scope > table');
		if (!table) return;
		var kids = [].slice.call(el.childNodes);
		for (var i = 0; i < kids.length; i++) {
			var k = kids[i];
			if (k.nodeType === 1 && /^(THEAD|TBODY|TFOOT|COLGROUP|CAPTION)$/.test(k.tagName)) {
				table.appendChild(k);
			}
		}
	}
	fix();
	if (typeof MutationObserver !== 'undefined') {
		var mo = new MutationObserver(function() { fix(); });
		mo.observe(el, { childList: true });
	}
};

function createDom(vnode, parentIsSvg) {
	if (vnode.tag === '#text') return document.createTextNode(vnode.children[0]);
	/* SVG 命名空间要沿子树继承：path/circle/line 等子节点本身没有 __svg 标记，
	 * 若只判断 <svg> 根节点，它们会被 createElement 建成 HTML 元素而不显示。 */
	var isSvg = !!(parentIsSvg || vnode.tag === 'svg' || (vnode.props && vnode.props.__svg));
	var dom = isSvg
		? document.createElementNS(SVG_NS, vnode.tag)
		: document.createElement(vnode.tag);
	applyProps(dom, vnode.props, null);
	if (!isSvg && vnode.props && typeof vnode.props.class === 'string' &&
	    /(^|\s)nm-table-box(\s|$)/.test(vnode.props.class) && typeof __nmGuardTableBox === 'function') {
		Promise.resolve().then(function() { __nmGuardTableBox(dom); });
	}
	/* 只建当前节点外壳；children 交给 diffChildren 建立独立实例。
	 * 这样函数组件不会被误当成 HTML 标签创建，hooks 也能落到实例上。 */
	return dom;
}

/* 函数组件的稳定锚点：用 display:contents 的 span 隔离子树，
 * 避免 diffChildren 的顺序纠正把兄弟节点（ToastHost/其它组件）误算进来。 */
function fnAnchor(parentDom) {
	var isSvg = !!(parentDom && parentDom.namespaceURI === SVG_NS);
	var a = isSvg
		? document.createElementNS(SVG_NS, 'g')
		: document.createElement('span');
	if (!isSvg) {
		a.style.display = 'contents';
		a.setAttribute('data-nm-fn', '');
	}
	return a;
}

/* 建立并挂载一个实例（含函数组件展开）。 */
function mountInstance(vnode, parentDom, parentIsSvg) {
	var ci = makeInstance(vnode);
	if (typeof vnode.tag === 'function') {
		ci.dom = fnAnchor(parentDom);
		parentDom.appendChild(ci.dom);
		renderFunction(ci);
	} else {
		ci.dom = createDom(vnode, parentIsSvg);
		parentDom.appendChild(ci.dom);
		if (vnode.tag !== '#text') diffChildren(ci.dom, ci, vnode.children);
		/* 表格规范化：浏览器会对 <table> 的非法子节点做 foster-parenting，
		 * 微运行时按顺序 append 时 tbody 可能被挂到 table 外，导致数据行脱离列宽
		 * 约束、全部挤到左侧。挂载完成后把游离的 thead/tbody/tfoot 强制移回 table。 */
		if (vnode.tag === 'table' && parentDom) {
			var kids = [].slice.call(parentDom.childNodes);
			for (var q = 0; q < kids.length; q++) {
				var k = kids[q];
				if (k.nodeType === 1 && /^(THEAD|TBODY|TFOOT|COLGROUP|CAPTION)$/.test(k.tagName) && k !== ci.dom) {
					ci.dom.appendChild(k);
				}
			}
		}
	}
	return ci;
}

/* 卸载实例子树：递归执行所有 useEffect 的 cleanup。
 * 旧实现只在依赖变化时执行 cleanup，移除子节点/替换组件类型时直接丢弃
 * 实例——轮询定时器、document 级 keydown/beforeunload 监听全部泄漏。 */
function unmountInstance(inst) {
	if (!inst) return;
	if (inst.children && inst.children.length) {
		for (var i = 0; i < inst.children.length; i++)
			unmountInstance(inst.children[i]);
	}
	if (inst.hooks && inst.hooks.length) {
		for (var j = 0; j < inst.hooks.length; j++) {
			var hk = inst.hooks[j];
			if (hk && typeof hk.cleanup === 'function') {
				try { hk.cleanup(); } catch (e) {}
				hk.cleanup = null;
			}
		}
	}
	inst.children = [];
	inst.mounted = false;
}

/* 按位置对齐的 children diff。
 * 历史坑：曾实现「跨位置按 key/tag 复用任意旧实例」，在函数组件根节点结构剧变
 * （early-return Loading → 完整页面）时，会把同名 tag 的旧实例错配到语义完全不同的
 * 新 vnode，导致 inst.children 与 inst.dom 指向错位，最终整棵视图被最后一个子节点
 * 顶替（charts 只剩 footer、targets 只剩说明行）。监控面板的列表顺序稳定（按 id），
 * 不需要跨位置复用；改为严格「同位置同 tag 才 patch，否则先删旧再挂新」，正确性优先。 */
function diffChildren(parentDom, inst, newChildren) {
	var oldInsts = inst.children || [];
	var vchildren = newChildren.map(toVNode);
	var newInsts = [];
	var parentIsSvg = !!(parentDom && parentDom.namespaceURI === SVG_NS);

	for (var j = 0; j < vchildren.length; j++) {
		var nv = vchildren[j];
		var oi = oldInsts[j];
		/* 同位置、同 tag、同 key 才就地 patch（保留焦点/滚动，Phase 2 §3.2） */
		if (oi && oi.vnode.tag === nv.tag && oi.vnode.key === nv.key) {
			patch(oi, nv);
			newInsts.push(oi);
		} else {
			/* 结构变了：先移除该位置的旧实例（含函数组件锚点子树），再挂载新实例 */
			if (oi) unmountInstance(oi);
			if (oi && oi.dom && oi.dom.parentNode) oi.dom.parentNode.removeChild(oi.dom);
			newInsts.push(mountInstance(nv, parentDom, parentIsSvg));
		}
	}
	/* 移除多出的旧实例（新 children 更短） */
	for (var m = vchildren.length; m < oldInsts.length; m++) {
		var oi2 = oldInsts[m];
		unmountInstance(oi2);
		if (oi2.dom && oi2.dom.parentNode) oi2.dom.parentNode.removeChild(oi2.dom);
	}
	/* 顺序纠正：从后往前把每个新实例 dom 放回对应位置，避免 insertBefore 改变索引。
	 * 表格上下文（table/thead/tbody/tr）必须跳过：浏览器会对这些元素的非法子节点
	 * 做 foster-parenting，且 <table> 有隐式 <tbody>，导致 childNodes 索引与 vnode
	 * 列表不再一一对应——顺序纠正会把真正的 tbody 用 insertBefore 挤到 table 外，
	 * 数据行脱离列宽约束后全部挤到左侧（表头与数据对不上）。表格节点的 mountInstance
	 * 已按 j 顺序 append，patch 又是原地更新，不需要额外的顺序纠正。 */
	var inTable = parentDom && /^(TABLE|THEAD|TBODY|TFOOT|TR)$/.test(parentDom.tagName || '');
	if (!inTable) {
		for (var n = newInsts.length - 1; n >= 0; n--) {
			var want = newInsts[n].dom;
			var cur = parentDom.childNodes[n];
			if (cur !== want) parentDom.insertBefore(want, cur || null);
		}
	}
	inst.children = newInsts;
}

function patch(inst, vnode) {
	var oldVNode = inst.vnode;
	/* 类型不同：替换 */
	if (oldVNode.tag !== vnode.tag) {
		var parentIsSvg = !!(inst.dom && inst.dom.parentNode && inst.dom.parentNode.namespaceURI === SVG_NS);
		if (typeof vnode.tag === 'function') {
			unmountInstance(inst);
			var anchor = fnAnchor(inst.dom && inst.dom.parentNode);
			if (inst.dom && inst.dom.parentNode) inst.dom.parentNode.replaceChild(anchor, inst.dom);
			inst.dom = anchor;
			inst.vnode = vnode;
			/* 组件类型变了，旧 hooks 不能沿用（否则 useState 初值会串到新视图）。 */
			inst.hooks = [];
			inst.idx = 0;
			inst.children = [];
			renderFunction(inst);
			return;
		}
		unmountInstance(inst);
		var nd = createDom(vnode, parentIsSvg);
		if (inst.dom && inst.dom.parentNode) inst.dom.parentNode.replaceChild(nd, inst.dom);
		inst.dom = nd;
		inst.vnode = vnode;
		inst.children = [];
		if (vnode.tag !== '#text') diffChildren(nd, inst, vnode.children);
		return;
	}
	if (typeof vnode.tag === 'function') {
		inst.vnode = vnode;
		renderFunction(inst);
		return;
	}
	if (vnode.tag === '#text') {
		if (inst.dom.nodeValue !== vnode.children[0]) inst.dom.nodeValue = vnode.children[0];
		inst.vnode = vnode;
		return;
	}
	applyProps(inst.dom, vnode.props, oldVNode.props);
	inst.vnode = vnode;
	diffChildren(inst.dom, inst, vnode.children);
}

function renderFunction(inst) {
	var fn = inst.vnode.tag;
	var prevInst = currentInstance;
	currentInstance = inst;
	inst.idx = 0;
	var out;
	try {
		out = fn(inst.vnode.props || {});
	} catch (e) {
		currentInstance = prevInst;
		throw e;
	}
	currentInstance = prevInst;
	if (out == null || out === false) out = microH('#text', null, ['']);
	if (!Array.isArray(out)) out = [toVNode(out)];
	else out = out.map(toVNode);

	/* 函数组件始终用 display:contents 的 span 当稳定锚点，子树挂在这个锚点内部，
	 * 与 ToastHost 等兄弟组件彻底隔离；旧实现把子树当兄弟节点并在父层做顺序纠正，
	 * 轮询数据到达后会误移/误删视图节点（概览页首屏 Loading 后空白）。 */
	if (!inst.dom) inst.dom = fnAnchor(document.body);
	if (!inst.dom.parentNode) return;       // 已卸载：离开页面后的迟到 setState 直接丢弃
	diffChildren(inst.dom, inst, out);
	inst.mounted = true;
}

function flushInstance(inst) {
	if (!inst || !inst.dom) return;
	renderFunction(inst);
	runEffects();
}

function runEffects() {
	var q = pendingEffects; pendingEffects = [];
	for (var i = 0; i < q.length; i++) { try { q[i](); } catch (e) { console.error(e); } }
}

var roots = new WeakMap();

function microRender(vnode, container) {
	var rootVNode = microH('#fragment', null, [vnode]);
	var prev = roots.get(container);
	if (!prev) {
		var inst = makeInstance(rootVNode);
		inst.dom = document.createComment('nm-root');
		container.appendChild(inst.dom);
		/* fragment 容器用 container 本身做 diff 父节点 */
		inst.children = [];
		var child = mountInstance(toVNode(vnode), container, false);
		inst.children.push(child);
		roots.set(container, { inst: inst, last: vnode });
		runEffects();
		return;
	}
	/* 更新根：直接 patch 单个子实例 */
	var rootInst = prev.inst;
	var childInst = rootInst.children[0];
	patch(childInst, toVNode(vnode));
	if (!childInst.dom.parentNode) container.appendChild(childInst.dom);
	runEffects();
}

/* Fragment 支持：返回一个特殊 tag，渲染时摊平 children */
var Fragment = function Fragment(props) { return props && props.children ? props.children : []; };

/* ---------------------------------------------------------------- 统一导出 */
var api = impl || {
	h: microH,
	Fragment: Fragment,
	render: microRender,
	useState: microUseState,
	useEffect: microUseEffect,
	useMemo: microUseMemo,
	useRef: microUseRef,
	useCallback: microUseCallback
};

/* 注入后需要刷新导出引用（视图模块通过 getter 取用） */
function h() { return (impl || api).h.apply(null, arguments); }
function render() { return (impl || api).render.apply(null, arguments); }
function useState() { return (impl || api).useState.apply(null, arguments); }
function useEffect() { return (impl || api).useEffect.apply(null, arguments); }
function useMemo() { return (impl || api).useMemo.apply(null, arguments); }
function useRef() { return (impl || api).useRef.apply(null, arguments); }
function useCallback() { return (impl || api).useCallback.apply(null, arguments); }

__exports.useImplementation = useImplementation;
__exports.h = h;
__exports.render = render;
__exports.useState = useState;
__exports.useEffect = useEffect;
__exports.useMemo = useMemo;
__exports.useRef = useRef;
__exports.useCallback = useCallback;
__exports.Fragment = Fragment;
return __exports;
})();
__modules['lib/adapter.js'] = (function(){
var __exports = {};
/*
 * 数据适配层（v2）
 *
 * 职责：把现有 api.js 的 RPC 契约桥接成视图可用的 hook，并把两份规范强调的
 * 「历史坑」在**框架层一次性封死**，避免每个视图各写一份：
 *   §8.1 轮询自注销（具名函数 + firstRun 首帧豁免 + root.isConnected 判定）
 *   §8.2 请求竞态（递增序号，只接受最新响应，按钮只由最新请求解禁）
 *   §4.2 轮询保留上一帧（pending 计数，失败收起刷新指示，不闪屏）
 *
 * 本模块不臆造后端字段，全部取自：
 *   getStatus  → { running, tick, stale, updated, health, overall, regions, thresholds, targets[] }
 *   getTargets → { targets[] }
 *   getHistory → { range, source, from, to, persistence, series[]{id,name,points:[{t,l,mn,mx,s,e}],summary} }
 *   getStatistics → { range, source, targets[], regions[] }
 *   getConfig / serviceStatus / 各写操作 ...
 *
 * api 对象由 LuCI 薄壳注入（现有 htdocs/.../api.js 的 api 命名空间），
 * 这样数据层契约一字未改，v2 只是消费方。
 */

var { useEffect, useState, useRef, useCallback } = __require('lib/runtime.js');
/* 由入口注入现有 api 实现（{ getStatus, getTargets, getHistory, getStatistics,
 * getConfig, serviceStatus, ... }），返回 Promise。 */
var api = null;
function provideApi(impl) { api = impl; return api; }
function getApi() { return api; }

/* ---------------------------------------------------------------- 通用取数 hook */
/* 一次性加载：status=loading|ready|error，data 保留上一帧 */
function useResource(loader, deps) {
	var [state, setState] = useState({ status: 'loading', data: null, error: null });
	var seqRef = useRef(0);
	var depsKey = JSON.stringify(deps || []);

	useEffect(function() {
		var seq = ++seqRef.current;
		setState(function(s) { return { status: 'loading', data: s.data, error: null }; });
		Promise.resolve()
			.then(function() { return loader(); })
			.then(function(data) {
				if (seq !== seqRef.current) return;            // 竞态守卫
				setState({ status: 'ready', data: data, error: null });
			})
			.catch(function(err) {
				if (seq !== seqRef.current) return;
				setState({ status: 'error', data: null, error: err });
			});
	}, [depsKey]);

	return state;
}

/* ---------------------------------------------------------------- 轮询 hook（§8.1 / §4.2） */
/*
 * poll(fn, intervalSec, hostRef, enabled)
 *   - fn：具名回调，返回 Promise
 *   - hostRef：React ref（.current = DOM 容器）；离开页面后 isConnected=false 自注销
 *   - enabled：暂停时传 false，回调短路（realtime 暂停）
 * 返回 { data, pending, error, refresh }，refresh() 手动触发一次。
 *
 * 首帧豁免：首轮调用时容器可能尚未挂载（isConnected=false），用 firstRun 跳过注销判定。
 */
function usePoll(fn, intervalSec, hostRef, enabled) {
	var [data, setData] = useState(null);
	var [pending, setPending] = useState(false);
	var [error, setError] = useState(null);
	var seqRef = useRef(0);
	var fnRef = useRef(fn);
	var timerRef = useRef(null);
	var inFlightRef = useRef(0);
	fnRef.current = fn;

	var tick = useCallback(function(firstRun, force) {
		/* 离开页面：自注销时必须把定时器也清掉。旧实现只 return，
		 * 定时器仍每 N 秒空转一次，连续切页会累积 N 个永不释放的 interval。 */
		if (!firstRun && hostRef && hostRef.current && !hostRef.current.isConnected) {
			if (timerRef.current) { clearInterval(timerRef.current); timerRef.current = null; }
			return;
		}
		if (enabled === false) return;                          // 暂停短路
		/* 周期轮询：上一轮 RPC 还没回来就跳过本次，避免设备慢/网络抖动时
		 * 请求叠加成雪崩（手动刷新 force=true 不受限）。 */
		if (!force && inFlightRef.current) return;

		var seq = ++seqRef.current;
		inFlightRef.current = seq;
		setPending(true);
		return Promise.resolve()
			.then(function() { return fnRef.current(); })
			.then(function(d) {
				if (seq !== seqRef.current) return;             // 竞态：只接受最新
				setData(d); setError(null);
			})
			.catch(function(e) {
				if (seq !== seqRef.current) return;
				setError(e);                                    // 不清空 data：保留上一帧
			})
			.then(function() {
				if (seq === seqRef.current) {
					inFlightRef.current = 0;
					setPending(false);
				}
			});
	}, [hostRef, enabled]);

	useEffect(function() {
		var timer = null;
		var alive = true;
		tick(true, true);                                       // 首帧豁免
		var sec = Math.max(1, Number(intervalSec) || 2);
		timer = setInterval(function() { if (alive) tick(false, false); }, sec * 1000);
		timerRef.current = timer;
		return function() {
			alive = false;
			if (timer) clearInterval(timer);
			if (timerRef.current === timer) timerRef.current = null;
		};
	}, [tick, intervalSec]);

	return { data: data, pending: pending, error: error, refresh: function() { return tick(false, true); } };
}

/* ---------------------------------------------------------------- 语义化取数（供各视图直接调用） */
function apiGetStatus(withSpark) {
	return function() { return api.getStatus(withSpark); };
}
function apiGetHistory(opts) {
	return function() { return api.getHistory(opts); };
}
function apiGetStatistics(opts) {
	return function() { return api.getStatistics(opts); };
}

/* ---------------------------------------------------------------- 写操作 + Toast 反馈 */
/* 统一处理 busy / 错误本地化 / Toast，视图只关心成功回调 */
function useAction(opts) {
	var [busy, setBusy] = useState(false);
	opts = opts || {};
	var run = useCallback(function() {
		setBusy(true);
		return Promise.resolve()
			.then(function() { return opts.run(); })
			.then(function(res) {
				setBusy(false);
				if (opts.onSuccess) opts.onSuccess(res);
				return res;
			})
			.catch(function(e) {
				setBusy(false);
				if (opts.onError) opts.onError(e);
			});
	}, [opts]);
	return { busy: busy, run: run };
}

__exports.provideApi = provideApi;
__exports.getApi = getApi;
__exports.useResource = useResource;
__exports.usePoll = usePoll;
__exports.apiGetStatus = apiGetStatus;
__exports.apiGetHistory = apiGetHistory;
__exports.apiGetStatistics = apiGetStatistics;
__exports.useAction = useAction;
return __exports;
})();
__modules['lib/format.js'] = (function(){
var __exports = {};
/*
 * 格式化与语义映射层（v2）
 *
 * 与现有 htdocs/.../netmonitor/format.js **逐口径一致**地从后端契约取值：
 *   数值归一化 toNum / latency / percent / num / clock / dateTime / ago
 *   等级判定 gradeForLatency（严格小于，与后端 gradeOf 同口径）
 *   丢包/可用率 lossGrade / rateGrade（UCI 阈值驱动）
 *   错误文案 errorText / 区域 regionText / 报错本地化 localizeError
 *
 * v2 新增：三通道编码的「符号」通道 SYMBOL（色 + 文案 + 符号），
 * 与 Phase 1 §2.3 / Phase 2 §4.5 / §7.5 一一对应。
 * 本模块为纯函数，不 require 任何东西、不碰 DOM。
 */

/* i18n：LuCI 注入全局 _()；缺失时退化为英文原文，结构不受影响 */
function t(s) {
	return (typeof _ === 'function') ? _(s) : s;
}

/* ------------------------------------------------------------ 数值 */
function toNum(v) {
	if (v == null || v === '') return null;
	var n = parseFloat(v);
	return isNaN(n) ? null : n;
}

/* 延迟：≥100 取整，否则 1 位小数（Phase 2 §5.7） */
function latency(v) {
	var n = toNum(v);
	if (n == null) return '—';
	if (n >= 100) return String(Math.round(n));
	return String(Math.round(n * 10) / 10);
}

function percent(v, digits) {
	var n = toNum(v);
	if (n == null) return '—';
	var p = Math.pow(10, digits == null ? 1 : digits);
	return (Math.round(n * p) / p) + '%';
}

function num(v, digits) {
	var n = toNum(v);
	if (n == null) return '—';
	var p = Math.pow(10, digits == null ? 1 : digits);
	return String(Math.round(n * p) / p);
}

function pad2(x) { return (x < 10 ? '0' : '') + x; }

function clockOf(ts) {
	if (!ts) return '—';
	var d = new Date(ts * 1000);
	return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
}

function dateTimeOf(ts) {
	if (!ts) return '—';
	var d = new Date(ts * 1000);
	return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}

function ago(ts) {
	if (!ts) return t('Never checked');
	var d = Math.floor(Date.now() / 1000) - ts;
	if (d < 0) d = 0;
	if (d < 5) return t('Just now');
	if (d < 60) return t('%d seconds ago').replace('%d', d);
	if (d < 3600) return t('%d minutes ago').replace('%d', Math.floor(d / 60));
	if (d < 86400) return t('%d hours ago').replace('%d', Math.floor(d / 3600));
	return t('%d days ago').replace('%d', Math.floor(d / 86400));
}

/* ------------------------------------------------------------ 三通道编码（§2.3 / §7.5） */
/* 符号是颜色之外的第二视觉通道；文案是第三通道（读屏只读文案即可判级）。 */
var GRADE_TEXT = {
	excellent: 'Excellent', good: 'Good', fair: 'Fair', poor: 'Poor',
	severe: 'Severe', down: 'Offline', disabled: 'Disabled', unknown: 'Unknown'
};
var GRADE_SYMBOL = {
	excellent: '●●', good: '●', fair: '▲', poor: '▲▲',
	severe: '!', down: '✕', disabled: '—', unknown: '?'
};
/* 语义类别（语义色档）：ok/warn/poor/bad/idle —— 对应 CSS 类后缀 */
var GRADE_CLASS = {
	excellent: 'excellent', good: 'good', fair: 'fair', poor: 'poor',
	severe: 'severe', down: 'down', disabled: 'unknown', unknown: 'unknown'
};

function gradeText(g) { return t(GRADE_TEXT[g] || 'Unknown'); }
function gradeSymbol(g) { return GRADE_SYMBOL[g] || '?'; }
function gradeClass(g) { return 'nm-chip-' + (GRADE_CLASS[g] || 'unknown'); }
function dotClass(g) { return 'nm-dot nm-dot-' + (GRADE_CLASS[g] || 'unknown'); }

/* 延迟 -> 等级，严格小于（与后端 luci.netmonitor gradeOf 的 lat>=阈值 同口径） */
function gradeForLatency(ms, th) {
	if (ms == null || isNaN(ms)) return 'unknown';
	th = th || {};
	var ex = toNum(th.latency_excellent) || 50;
	var gd = toNum(th.latency_good) || 100;
	var fr = toNum(th.latency_fair) || 200;
	var pr = toNum(th.latency_poor) || 500;
	if (ms < ex) return 'excellent';
	if (ms < gd) return 'good';
	if (ms < fr) return 'fair';
	if (ms < pr) return 'poor';
	return 'severe';
}

/* 丢包率 -> 语义档（UCI loss_warn / loss_critical 驱动，默认 5 / 20） */
function lossGrade(loss, th) {
	var n = toNum(loss);
	if (n == null) return 'unknown';
	th = th || {};
	var warn = toNum(th.loss_warn), crit = toNum(th.loss_critical);
	if (warn == null) warn = 5;
	if (crit == null) crit = 20;
	if (crit < warn) crit = warn;
	if (n >= crit) return 'down';
	if (n >= warn) return 'fair';
	return 'excellent';
}

/* 可用率 -> 语义档（rate = 100 - loss） */
function rateGrade(rate, th) {
	var n = toNum(rate);
	if (n == null) return 'unknown';
	return lossGrade(100 - n, th);
}

function regionText(r) {
	if (r === 'cn') return t('China');
	if (r === 'overseas') return t('Overseas');
	return t('Other');
}

/* 失败原因文案（Phase 2 §4.5 / last_error 触发） */
function errorText(e) {
	switch (e) {
		case 'timeout': return t('Timeout');
		case 'dns':     return t('DNS resolve failed');
		case 'unreachable': return t('Network unreachable');
		case 'invalid': return t('Invalid target');
		case 'error':   return t('Check failed');
	}
	return '';
}

/* 后端英文报错 -> 可翻译文案（覆盖 luci.netmonitor 全部 err() 字面量） */
var BACKEND_MSG = {
	'invalid arguments': 'Invalid arguments', 'invalid id': 'Invalid ID',
	'invalid ids': 'Invalid target selection', 'invalid name': 'Invalid name',
	'invalid host': 'Invalid host', 'invalid region': 'Invalid region',
	'invalid label': 'Invalid label', 'invalid proto': 'Invalid protocol',
	'invalid family': 'Invalid address family', 'invalid interface': 'Invalid interface',
	'invalid source': 'Invalid source address', 'invalid remark': 'Invalid remark',
	'invalid direction': 'Invalid direction', 'target not found': 'Target not found',
	'target id already exists': 'Target already exists',
	'cannot create section': 'Cannot create configuration section',
	'already at boundary': 'Already at the boundary'
};
function localizeError(msg) {
	var s = (msg == null) ? '' : String(msg);
	if (BACKEND_MSG[s]) return t(BACKEND_MSG[s]);
	if (s.indexOf('invalid value for ') === 0)
		return t('Invalid value for %s').replace('%s', s.slice('invalid value for '.length));
	return s;
}

/* ------------------------------------------------------------ 图表 8 色（与 Vantage --v-chart-* 同步） */
var PALETTE = [
	'#6f9c00', '#2a78d6', '#e0632f', '#0f9fb0',
	'#8b5cf6', '#d55181', '#9a6b00', '#5f666f'
];
/* 第二通道：第 4/6/7 用虚线/点线（色盲友好） */
var LINE_DASH = [null, null, null, '6 3', null, '6 3', '2 3', null];
function chartColor(i) { return PALETTE[i % PALETTE.length]; }
function chartDash(i) { return LINE_DASH[i % LINE_DASH.length]; }

__exports.t = t;
__exports.toNum = toNum;
__exports.latency = latency;
__exports.percent = percent;
__exports.num = num;
__exports.clockOf = clockOf;
__exports.dateTimeOf = dateTimeOf;
__exports.ago = ago;
__exports.gradeText = gradeText;
__exports.gradeSymbol = gradeSymbol;
__exports.gradeClass = gradeClass;
__exports.dotClass = dotClass;
__exports.gradeForLatency = gradeForLatency;
__exports.lossGrade = lossGrade;
__exports.rateGrade = rateGrade;
__exports.regionText = regionText;
__exports.errorText = errorText;
__exports.localizeError = localizeError;
__exports.chartColor = chartColor;
__exports.chartDash = chartDash;
__exports.GRADE_TEXT = GRADE_TEXT;
__exports.GRADE_SYMBOL = GRADE_SYMBOL;
__exports.GRADE_CLASS = GRADE_CLASS;
__exports.PALETTE = PALETTE;
__exports.LINE_DASH = LINE_DASH;
return __exports;
})();
__modules['components/primitives.js'] = (function(){
var __exports = {};
/*
 * 基础组件：状态徽章 / 圆点 / 分段控件 / 表单行 Field / Toast / Dialog / 进度条 / 空态 / 加载态
 *
 * 全部由 h() 构建（htm 模板或手写），样式取 components.css。
 * 遵循 Phase 1 §6 五态 + Phase 2 §7 a11y：
 *   状态三通道（色+文案+符号）、图标 aria-hidden、Toast role=status/alert、
 *   Dialog role=dialog + aria-modal + 焦点圈养(Esc/归还)、分段 aria-pressed。
 */

var { h, Fragment, useState, useEffect, useRef } = __require('lib/runtime.js');
var { gradeText, gradeSymbol, gradeClass, dotClass, t } = __require('lib/format.js');
/* ---------------------------------------------------------------- 状态徽章（三通道） */
function StatusChip(props) {
	var g = props.grade || 'unknown';
	var cls = 'nm-chip ' + gradeClass(g) + (props.className ? (' ' + props.className) : '');
	return h('span', { class: cls, title: gradeText(g) },
		h('span', { class: 'nm-chip-sym', 'aria-hidden': 'true' }, gradeSymbol(g)),
		h('span', null, props.text || gradeText(g))
	);
}

/* ---------------------------------------------------------------- 圆点（live 呼吸） */
function Dot(props) {
	var cls = dotClass(props.grade || 'unknown').replace('nm-dot ', '');
	if (props.live) cls += ' nm-dot-live';
	return h('span', { class: 'nm-dot ' + cls, 'aria-hidden': 'true' });
}

/* ---------------------------------------------------------------- 分段控件（aria-pressed） */
function Segmented(props) {
	var options = props.options || [];
	return h('div', { class: 'nm-seg', role: 'group', 'aria-label': props.label || '' },
		options.map(function(o) {
			var on = (o.value === props.value);
			return h('button', {
				type: 'button',
				class: 'nm-seg-item' + (on ? ' is-on' : ''),
				'aria-pressed': on ? 'true' : 'false',
				onClick: function() { if (props.onChange) props.onChange(o.value); }
			}, o.label);
		})
	);
}

/* ---------------------------------------------------------------- 表单行（单一来源）
 * targets / settings 两个视图曾各自内联一份完全相同的 Field，违反「控件工厂
 * 只有一个实现来源」的防护意图。上收到组件层统一导出：改 label / hint / error
 * 的呈现只需改一处，页面级再内联 Field 即视为回归。 */
function Field(props) {
	/* label/hint 来自 GROUPS 的数据字段（英文原文），必须经 t() 翻译，
	   否则中文固件上设置页字段标签会以英文透出。调用方若已传译文，
	   LuCI 的 _() 查不到 msgid 会原样返回，二次包裹安全。 */
	return h('div', { class: 'nm-form-row' },
		h('label', { class: 'nm-form-label' }, t(props.label)),
		h('div', null, props.children,
			props.hint ? h('div', { class: 'nm-form-hint' }, t(props.hint)) : null,
			props.error ? h('div', { class: 'nm-form-error', role: 'alert' }, props.error) : null));
}

/* ---------------------------------------------------------------- Toast（host 挂 body 级，role 分类型） */
/* Toast 用模块级队列 + 订阅，任何组件都能 toast()，无需逐层透传 */
var toastListeners = [];
var toastQueue = [];
function emitToasts() { toastListeners.forEach(function(fn) { fn(toastQueue.slice()); }); }
function toast(msg, kind, ms) {
	var k = kind || 'info';
	if (k === 'warning') k = 'warn';
	var id = Date.now() + '-' + Math.random().toString(36).slice(2, 7);
	toastQueue = toastQueue.concat([{ id: id, msg: msg, kind: k }]);
	emitToasts();
	var stay = ms || (k === 'error' ? 4000 : k === 'warn' ? 3500 : k === 'success' ? 2500 : 3000);
	setTimeout(function() { dismissToast(id); }, stay);
	return id;
}
function dismissToast(id) {
	toastQueue = toastQueue.filter(function(x) { return x.id !== id; });
	emitToasts();
}

function ToastHost() {
	var [items, setItems] = useState(toastQueue.slice());
	useEffect(function() {
		var fn = function(q) { setItems(q); };
		toastListeners.push(fn);
		return function() { toastListeners = toastListeners.filter(function(x) { return x !== fn; }); };
	}, []);
	return h('div', { class: 'nm-toast-host', 'aria-live': 'polite' },
		items.map(function(it) {
			var role = it.kind === 'error' ? 'alert' : 'status';
			return h('div', { class: 'nm-toast nm-toast-' + it.kind, role: role, key: it.id },
				h('span', { class: 'nm-toast-dot', 'aria-hidden': 'true' }),
				h('span', null, it.msg),
				h('button', {
					type: 'button', class: 'nm-btn-icon nm-toast-close', 'aria-label': t('Close'),
					onClick: function() { dismissToast(it.id); }
				}, '\u00d7')
			);
		})
	);
}

/* ---------------------------------------------------------------- Dialog（焦点圈养 / Esc / 归还 / host=root） */
/*
 * props: { open, title, onClose, children, footer, danger, sheet }
 * - 焦点圈养：Tab 在弹层内循环；Esc 关闭；关闭后焦点归还触发元素。
 * - 危险确认框 danger=true：遮罩点击不关闭（Phase 2 §8.4）。
 */
function Dialog(props) {
	var ref = useRef(null);
	var openerRef = useRef(null);

	useEffect(function() {
		if (!props.open) return;
		openerRef.current = document.activeElement;
		var node = ref.current;
		var timer = setTimeout(function() {
			if (!node) return;
			var f = node.querySelector('input:not([disabled]):not([type="checkbox"]), select:not([disabled]), textarea:not([disabled])');
			if (!f) f = node.querySelector('button:not([disabled]), [tabindex]:not([tabindex="-1"])');
			(f || node).focus();
		}, 30);                                                  // 等入场动画
		function onKey(e) {
			if (!node || !node.isConnected) {
				document.removeEventListener('keydown', onKey);
				return;
			}
			if (e.key === 'Escape') { e.preventDefault(); props.onClose && props.onClose(); return; }
			if (e.key !== 'Tab' || !node) return;
			var f = node.querySelectorAll('a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])');
			if (!f.length) return;
			var first = f[0], last = f[f.length - 1];
			if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
			else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
		}
		document.addEventListener('keydown', onKey);
		return function() {
			clearTimeout(timer);
			document.removeEventListener('keydown', onKey);
			var op = openerRef.current;
			if (op && typeof op.focus === 'function') op.focus();  // 焦点归还
		};
	}, [props.open]);

	if (!props.open) return null;
	return h('div', {
		class: 'nm-dlg-mask is-on',
		onMouseDown: function(e) {
			if (e.target === e.currentTarget && !props.danger && props.onClose) props.onClose();
		}
	},
		h('div', {
			class: 'nm-dlg' + (props.sheet ? ' is-sheet' : ''),
			ref: ref,
			role: 'dialog', 'aria-modal': 'true',
			'aria-labelledby': props.titleId || 'nm-dlg-title'
		},
			h('div', { class: 'nm-dlg-head' },
				h('h3', { class: 'nm-dlg-title', id: props.titleId || 'nm-dlg-title' }, props.title || ''),
				h('button', {
					type: 'button', class: 'nm-btn nm-btn-icon', 'aria-label': t('Close'),
					onClick: props.onClose
				}, '\u00d7')
			),
			h('div', { class: 'nm-dlg-body' }, props.children),
			props.footer ? h('div', { class: 'nm-dlg-foot' }, props.footer) : null
		)
	);
}

/* ---------------------------------------------------------------- 确认框（danger，遮罩不关） */
function ConfirmDialog(props) {
	return h(Dialog, {
		open: props.open, title: props.title, onClose: props.onCancel,
		danger: true,
		footer: h('div', { style: { display: 'contents' } },
			h('button', { type: 'button', class: 'nm-btn nm-btn-secondary', onClick: props.onCancel }, t('Cancel')),
			h('button', { type: 'button', class: 'nm-btn nm-btn-danger', onClick: props.onOk }, props.okText || t('Delete'))
		)
	}, h('div', null, props.message));
}

/* ---------------------------------------------------------------- 响应式配置面板
 * PC（>768px）右侧抽屉 Right Drawer，移动端（≤768px）底部弹出面板 Bottom Sheet。
 *
 * 【交互硬约束】
 *   - 禁止点击遮罩或面板外部关闭：遮罩上不挂任何关闭逻辑（只拦截事件冒泡），
 *     防止用户误触导致正在编辑的配置丢失。
 *   - Esc 也不关闭：关闭动作必须由明确的关闭按钮（右上角 × 或底部取消）触发。
 *   - 关闭按钮回调统一走 props.onRequestClose，由业务层根据 dirty 状态决定
 *     是直接关闭，还是弹出「放弃未保存修改」二次确认。
 *   - PC 与移动端共用同一套渲染/焦点圈养/键盘/脏状态逻辑，仅由 matchMedia
 *     切换容器 class（is-drawer / is-sheet），不复制两套行为。
 */
function ConfigPanel(props) {
	var ref = useRef(null);
	var openerRef = useRef(null);
	var [isSheet, setIsSheet] = useState(function() {
		try {
			return !!(typeof window !== 'undefined' && window.matchMedia &&
				window.matchMedia('(max-width: 768px)').matches);
		} catch (e) { return false; }
	});

	/* 断点监听：PC/移动端实时切换形态（仅影响布局 class，交互逻辑一致） */
	useEffect(function() {
		if (typeof window === 'undefined' || !window.matchMedia) return;
		var mq = window.matchMedia('(max-width: 768px)');
		var onChange = function() { setIsSheet(!!mq.matches); };
		onChange();
		if (mq.addEventListener) mq.addEventListener('change', onChange);
		else if (mq.addListener) mq.addListener(onChange);
		return function() {
			if (mq.removeEventListener) mq.removeEventListener('change', onChange);
			else if (mq.removeListener) mq.removeListener(onChange);
		};
	}, []);

	/* 打开期间：焦点圈养 + 阻止 Esc 关闭 + 归还焦点 */
	useEffect(function() {
		if (!props.open) return;
		openerRef.current = document.activeElement;
		var node = ref.current;
		var timer = setTimeout(function() {
			if (!node || !node.isConnected) return;
			/* 优先聚焦首个可编辑控件，而不是右上角关闭按钮。
			 * querySelector 的逗号选择器按 DOM 顺序取首个命中，关闭按钮在
			 * 头部必然先于表单控件，所以必须分两次查询。 */
			var f = node.querySelector('input:not([disabled]):not([type="checkbox"]), select:not([disabled]), textarea:not([disabled])');
			if (!f) f = node.querySelector('button:not([disabled]), [tabindex]:not([tabindex="-1"])');
			(f || node).focus();
		}, 30);
		function onKey(e) {
			if (!node || !node.isConnected) {
				document.removeEventListener('keydown', onKey, true);
				return;
			}
			if (e.key === 'Escape') {
				/* 显式拦截：不调用 onRequestClose，也不让事件冒泡到其他弹层 */
				e.preventDefault();
				e.stopPropagation();
				return;
			}
			if (e.key !== 'Tab') return;
			var f = node.querySelectorAll('a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])');
			if (!f.length) return;
			var first = f[0], last = f[f.length - 1];
			if (e.shiftKey && (document.activeElement === first || document.activeElement === node)) {
				e.preventDefault(); last.focus();
			} else if (!e.shiftKey && document.activeElement === last) {
				e.preventDefault(); first.focus();
			}
		}
		document.addEventListener('keydown', onKey, true);
		return function() {
			clearTimeout(timer);
			document.removeEventListener('keydown', onKey, true);
			var op = openerRef.current;
			if (op && typeof op.focus === 'function' && op.isConnected) {
				try { op.focus(); } catch (e) {}
			}
		};
	}, [props.open]);

	/* 有未保存修改时，刷新/关闭浏览器页面前触发原生确认 */
	useEffect(function() {
		if (!props.open || !props.dirty || typeof window === 'undefined') return;
		function onBeforeUnload(e) {
			e.preventDefault();
			e.returnValue = '';
			return '';
		}
		window.addEventListener('beforeunload', onBeforeUnload);
		return function() { window.removeEventListener('beforeunload', onBeforeUnload); };
	}, [props.open, props.dirty]);

	if (!props.open) return null;
	var titleId = props.titleId || 'nm-config-title';
	return h('div', {
		class: 'nm-dlg-mask is-on nm-config-mask',
		/* 遮罩不承担关闭职责：点击/触摸只拦截冒泡，不调用任何关闭回调 */
		onMouseDown: function(e) { e.stopPropagation(); },
		onClick: function(e) { e.stopPropagation(); }
	},
		h('div', {
			class: 'nm-panel nm-config-panel ' + (isSheet ? 'is-sheet' : 'is-drawer'),
			ref: ref,
			role: 'dialog', 'aria-modal': 'true',
			'aria-labelledby': titleId,
			tabIndex: -1
		},
			h('div', { class: 'nm-panel-head' },
				h('div', { class: 'nm-panel-head-text' },
					h('h3', { class: 'nm-panel-title', id: titleId }, props.title || ''),
					props.dirty
						? h('span', { class: 'nm-dirty-pill nm-dirty-dirty', role: 'status' }, t('Unsaved changes'))
						: null
				),
				h('button', {
					type: 'button', class: 'nm-btn nm-btn-icon nm-panel-close',
					'aria-label': t('Close'), title: t('Close'),
					onClick: function() { if (props.onRequestClose) props.onRequestClose(); }
				}, '\u00d7')
			),
			h('div', { class: 'nm-panel-body' }, props.children),
			props.footer ? h('div', { class: 'nm-panel-foot' }, props.footer) : null
		)
	);
}

/* ---------------------------------------------------------------- 进度条（role=progressbar） */
function Progress(props) {
	var val = props.value;
	var indeterminate = props.indeterminate || val == null;
	var pct = Math.max(0, Math.min(100, Number(val) || 0));
	var cls = 'nm-progress' + (props.kind ? (' nm-progress-' + props.kind) : '') + (indeterminate ? ' nm-progress-indeterminate' : '');
	return h('div', { class: cls, role: 'progressbar', 'aria-valuenow': indeterminate ? undefined : pct, 'aria-valuemin': '0', 'aria-valuemax': '100' },
		h('div', { class: 'nm-progress-track' },
			h('div', { class: 'nm-progress-fill', style: { transform: 'scaleX(' + (indeterminate ? 1 : pct / 100) + ')' } })
		),
		indeterminate ? null : h('span', { class: 'nm-progress-val' }, pct + '%')
	);
}

/* ---------------------------------------------------------------- 空态（原因 + CTA，含 24px SVG） */
var EMPTY_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M8 15h5"/></svg>';
function EmptyState(props) {
	var cls = 'nm-empty' + (props.size ? (' nm-empty-' + props.size) : '') + (props.kind === 'error' ? ' nm-empty-error' : '');
	return h('div', { class: cls, role: props.kind === 'error' ? 'alert' : undefined },
		h('div', { class: 'nm-svg-host', innerHTML: EMPTY_SVG, 'aria-hidden': 'true' }),
		h('div', null, props.message || ''),
		props.cta ? h('button', { type: 'button', class: 'nm-btn nm-btn-primary nm-empty-cta', onClick: props.onCta }, props.cta) : null
	);
}

/* ---------------------------------------------------------------- 加载态（spinner + role=status） */
function Loading(props) {
	return h('div', { class: 'nm-loading', role: 'status' },
		h('span', { class: 'nm-spinner', 'aria-hidden': 'true' }),
		h('span', null, props.text || t('Loading…'))
	);
}

/* ---------------------------------------------------------------- 「估算」上标（P95/P99 统一标注） */
function EstMark(props) {
	return h('sup', { class: 'nm-est', title: t('Estimated percentile from histogram samples') }, props.text || t('est.'));
}

__exports.StatusChip = StatusChip;
__exports.Dot = Dot;
__exports.Segmented = Segmented;
__exports.Field = Field;
__exports.toast = toast;
__exports.dismissToast = dismissToast;
__exports.ToastHost = ToastHost;
__exports.Dialog = Dialog;
__exports.ConfirmDialog = ConfirmDialog;
__exports.ConfigPanel = ConfigPanel;
__exports.Progress = Progress;
__exports.EmptyState = EmptyState;
__exports.Loading = Loading;
__exports.EstMark = EstMark;
return __exports;
})();
__modules['components/charts.js'] = (function(){
var __exports = {};
/*
 * 图表组件（v2）：RTT 时序 / P50-P95-P99 分位数对比 / 丢包分布
 *
 * 承接现有 chart.js 的成熟算法（按容器实际宽度 1:1 viewBox、时间并集轴、
 * 按时间切片 tooltip、null 断点 + 红竖线、registry 清理），改为 h() 驱动的
 * 组件。所有数据契约沿用 getHistory 的 series.points[{t,l,mn,mx,s,e}]。
 *
 * Phase 2 §5 可视化规则：
 *   §5.1 单目标面积填充、多目标绝不填充；stroke-width 2.2/1.8；端点 r=3.5
 *   §5.4 tooltip 一次给所有曲线同一时刻值；失败样本显示 — (原因)，不显示 0
 *   §5.5 null 断线 + 红色半透明竖线（贯穿绘图区）+ 脚注
 *   §5.6 niceMax(vmax*1.15) 向上取整，4 等分 Y 轴
 *   双通道：颜色 + 线型（第 4/6/7 虚线/点线），图例带线型样本
 * 动效：只 stroke-dashoffset 首次绘制，常态直接重绘 path，无逐帧动画。
 */

var { h, useState, useRef, useEffect } = __require('lib/runtime.js');
var { chartColor, chartDash, latency, t } = __require('lib/format.js');
/* ---------------------------------------------------------------- 几何工具 */
function niceMax(v) {
	if (!(v > 0)) return 10;
	var p = Math.pow(10, Math.floor(Math.log(v) / Math.LN10));
	var n = v / p, m;
	if (n <= 1) m = 1; else if (n <= 2) m = 2; else if (n <= 2.5) m = 2.5; else if (n <= 5) m = 5; else m = 10;
	return m * p;
}
function fmtTime(ts, span) {
	var d = new Date(ts * 1000);
	var p = function(x) { return (x < 10 ? '0' : '') + x; };
	if (span <= 3600) return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
	if (span <= 172800) return p(d.getHours()) + ':' + p(d.getMinutes());
	return p(d.getMonth() + 1) + '/' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}
function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }

/* 计算布局：render 与命中测试共用 */
function layout(series, opts) {
	opts = opts || {};
	var W = opts.width || 720, H = opts.height || 260;
	var padL = 42, padR = 12, padT = 12, padB = 26;
	var iw = Math.max(10, W - padL - padR), ih = Math.max(10, H - padT - padB);
	var t0 = Infinity, t1 = -Infinity, vmax = 0;
	series.forEach(function(se) {
		(se.points || []).forEach(function(pt) {
			if (pt.t < t0) t0 = pt.t;
			if (pt.t > t1) t1 = pt.t;
			if (pt.mx != null && pt.mx > vmax) vmax = pt.mx;
			if (pt.l != null && pt.l > vmax) vmax = pt.l;
		});
	});
	if (!isFinite(t0)) { t0 = 0; t1 = 1; }
	if (t1 - t0 < 1) t1 = t0 + 1;
	return { W: W, H: H, padL: padL, padR: padR, padT: padT, padB: padB,
		iw: iw, ih: ih, t0: t0, t1: t1, span: t1 - t0, yMax: opts.yMax || niceMax(vmax * 1.15 || 10) };
}

/* 生成 SVG 字符串（内置常量 + 数据，走 dangerouslySetInnerHTML） */
function renderSvg(series, opts) {
	var g = layout(series, opts);
	function X(t) { return g.padL + (t - g.t0) / g.span * g.iw; }
	function Y(v) { return g.padT + g.ih - (v / g.yMax) * g.ih; }
	var out = '<svg class="nm-chart" viewBox="0 0 ' + g.W + ' ' + g.H + '" width="100%" height="' + g.H + '" preserveAspectRatio="xMidYMid meet" role="img" aria-label="' + esc(opts.ariaLabel || 'RTT trend chart') + '">';

	/* Y 轴 4 等分 */
	for (var k = 0; k <= 4; k++) {
		var yv = g.yMax * k / 4, y = Y(yv);
		out += '<line x1="' + g.padL + '" y1="' + y.toFixed(1) + '" x2="' + (g.padL + g.iw) + '" y2="' + y.toFixed(1) + '" stroke="currentColor" stroke-opacity="0.15"/>';
		out += '<text class="nm-chart-axis" x="' + (g.padL - 6) + '" y="' + (y + 3.5).toFixed(1) + '" text-anchor="end" font-size="11" fill="currentColor" fill-opacity="0.72">' + (Math.round(yv * 10) / 10) + '</text>';
	}
	/* X 轴：宽图 5 刻度，窄图（<420）3，跨 2 天且窄 2 */
	var xt = (g.W < 420) ? 3 : 5;
	if (g.span > 172800 && g.W < 420) xt = 2;
	for (var m = 0; m <= xt; m++) {
		var tt = g.t0 + g.span * m / xt;
		var anchor = m === 0 ? 'start' : (m === xt ? 'end' : 'middle');
		out += '<text class="nm-chart-axis" x="' + X(tt).toFixed(1) + '" y="' + (g.H - 6) + '" text-anchor="' + anchor + '" font-size="11" fill="currentColor" fill-opacity="0.72">' + fmtTime(tt, g.span) + '</text>';
	}

	/* 阈值参考线（丢包图用，UCI 驱动） */
	(opts.refLines || []).forEach(function(rl) {
		var y = Y(rl.value);
		out += '<line x1="' + g.padL + '" y1="' + y.toFixed(1) + '" x2="' + (g.padL + g.iw) + '" y2="' + y.toFixed(1) + '" stroke="' + rl.color + '" stroke-opacity="0.55" stroke-width="1.2" stroke-dasharray="6 3"/>';
	});

	/* 数据系列 */
	var multi = series.length > 1;
	series.forEach(function(se, si) {
		var pts = se.points || [];
		if (!pts.length) return;
		var color = se.color || chartColor(si);
		var dash = se.dash || chartDash(si);
		var d = '', dArea = '', started = false, lastX = g.padL;
		pts.forEach(function(pt) {
			var px = X(pt.t);
			if (pt.l == null) { started = false; lastX = px; return; }   // null 断线
			var py = Y(pt.l);
			if (!started) {
				d += (d ? ' M' : 'M') + px.toFixed(1) + ' ' + py.toFixed(1);
				dArea += (dArea ? ' L' : 'M') + px.toFixed(1) + ' ' + (g.padT + g.ih) + ' L' + px.toFixed(1) + ' ' + py.toFixed(1);
				started = true;
			} else {
				d += ' L' + px.toFixed(1) + ' ' + py.toFixed(1);
				dArea += ' L' + px.toFixed(1) + ' ' + py.toFixed(1);
			}
			lastX = px;
		});
		/* 单目标面积填充；多目标绝不填充 */
		if (opts.area && !multi && dArea) {
			dArea += ' L' + lastX + ' ' + (g.padT + g.ih) + ' Z';
			out += '<path d="' + dArea + '" fill="' + color + '" fill-opacity="0.12"/>';
		}
		if (d) {
			out += '<path d="' + d + '" fill="none" stroke="' + color + '" stroke-width="' + (multi ? 1.8 : 2.2) + '"' +
				(dash ? ' stroke-dasharray="' + dash + '"' : '') +
				' stroke-linejoin="round" stroke-linecap="round"' + (opts.draw ? ' class="nm-chart-draw"' : '') + '/>';
		}
		/* 失败点：红色半透明竖线贯穿绘图区（§5.5 第二通道） */
		pts.forEach(function(pt) {
			if (pt.l == null || pt.s === 0) {
				var x = X(pt.t).toFixed(1);
				out += '<line x1="' + x + '" y1="' + (g.padT + 2) + '" x2="' + x + '" y2="' + (g.padT + g.ih) + '" stroke="var(--nm-state-down)" stroke-opacity="0.42" stroke-width="1.3"/>';
			}
		});
		/* 当前值圆点：只画在最后有效点；末点失败则不画 */
		var last = null;
		for (var q = pts.length - 1; q >= 0; q--) { if (pts[q].l != null) { last = pts[q]; break; } }
		if (last)
			out += '<circle cx="' + X(last.t).toFixed(1) + '" cy="' + Y(last.l).toFixed(1) + '" r="3.5" fill="' + color + '" stroke="#fff" stroke-width="1.5"/>';
	});

	/* 悬停游标（默认隐藏） */
	out += '<g class="nm-cursor" opacity="0">';
	out += '<line class="nm-cur-line" x1="0" y1="' + g.padT + '" x2="0" y2="' + (g.padT + g.ih) + '" stroke="currentColor" stroke-opacity="0.45" stroke-dasharray="4 3"/>';
	series.forEach(function(se, ci) {
		out += '<circle class="nm-cur-dot" cx="-10" cy="-10" r="4.5" fill="' + (se.color || chartColor(ci)) + '" stroke="#fff" stroke-opacity="0.95" stroke-width="1.5"/>';
	});
	out += '</g></svg>';
	return out;
}

function nearest(pts, tv) {
	if (!pts || !pts.length) return null;
	var lo = 0, hi = pts.length - 1;
	if (tv <= pts[lo].t) return pts[lo];
	if (tv >= pts[hi].t) return pts[hi];
	while (hi - lo > 1) { var mid = (lo + hi) >> 1; if (pts[mid].t <= tv) lo = mid; else hi = mid; }
	return (tv - pts[lo].t <= pts[hi].t - tv) ? pts[lo] : pts[hi];
}

/* ---------------------------------------------------------------- 通用时序图组件 */
function TimeSeries(props) {
	var series = props.series || [];                 // [{name,color,points:[{t,l,s,e}]}]
	var hostRef = useRef(null);
	var geoRef = useRef(null);
	var tipRef = useRef(null);
	var [w, setW] = useState(720);
	var H = props.height || 260;

	useEffect(function() {
		function measure() { if (hostRef.current) setW(hostRef.current.clientWidth || 720); }
		measure();
		window.addEventListener('resize', measure);
		return function() { window.removeEventListener('resize', measure); };
	}, []);

	var geo = layout(series, { width: w, height: H, yMax: props.yMax });
	geoRef.current = geo;

	function onMove(clientX, clientY) {
		var host = hostRef.current, tip = tipRef.current, g = geoRef.current;
		if (!host || !tip || !g) return;
		var svg = host.querySelector('svg');
		if (!svg) return;
		var rect = svg.getBoundingClientRect();
		var vx = (clientX - rect.left) * (g.W / (rect.width || 1));
		var ratio = Math.max(0, Math.min(1, (vx - g.padL) / g.iw));
		var tv = g.t0 + ratio * g.span;

		/* tooltip：一次给所有曲线同一时刻值（§5.4） */
		var rows = '';
		series.forEach(function(se, i) {
			var p = nearest(se.points || [], tv);
			if (!p) return;
			var color = se.color || chartColor(i);
			var val = (p.l == null)
				? '<b class="nm-tip-val is-fail">— (' + esc(p.e ? errLabel(p.e) : t('Timeout')) + ')</b>'
				: '<b class="nm-tip-val">' + latency(p.l) + ' ms</b>';
			rows += '<div class="nm-tip-row"><i style="background:' + color + '"></i><span class="nm-tip-name">' + esc(se.name || '#' + (i + 1)) + '</span>' + val + '</div>';
		});
		tip.innerHTML = '<div class="nm-tip-hd">' + fmtTime(tv, g.span) + '</div>' + rows;

		/* 游标定位（transform translate，不改 left/top） */
		var cur = svg.querySelector('.nm-cursor');
		var line = svg.querySelector('.nm-cur-line');
		var dots = svg.querySelectorAll('.nm-cur-dot');
		if (cur) cur.setAttribute('opacity', '1');
		if (line) { var cx = g.padL + ratio * g.iw; line.setAttribute('x1', cx); line.setAttribute('x2', cx); }
		series.forEach(function(se, i) {
			var dot = dots[i]; if (!dot) return;
			var p = nearest(se.points || [], tv);
			if (!p || p.l == null) { dot.setAttribute('opacity', '0'); return; }
			dot.setAttribute('cx', (g.padL + (p.t - g.t0) / g.span * g.iw).toFixed(1));
			dot.setAttribute('cy', (g.padT + g.ih - (p.l / g.yMax) * g.ih).toFixed(1));
			dot.setAttribute('opacity', '1');
		});

		var px = (clientX - host.getBoundingClientRect().left);
		px = Math.max(80, Math.min((host.clientWidth || w) - 80, px));
		tip.style.left = px + 'px';
		tip.classList.toggle('is-below', (clientY - rect.top) < 72);
		tip.classList.add('is-on');
	}
	function onLeave() {
		if (tipRef.current) tipRef.current.classList.remove('is-on');
		var svg = hostRef.current && hostRef.current.querySelector('svg');
		var cur = svg && svg.querySelector('.nm-cursor');
		if (cur) cur.setAttribute('opacity', '0');
	}

	var svgHtml = renderSvg(series, { width: w, height: H, area: props.area, yMax: props.yMax,
		refLines: props.refLines, draw: props.draw, ariaLabel: props.ariaLabel });
	var legend = series.map(function(se, i) {
		return h('span', { class: 'nm-legend-item', key: se.id || i },
			h('i', { class: 'nm-legend-line ' + (se.dash ? (se.dash.indexOf('2') === 0 ? 'dotted' : 'dashed') : 'solid'), style: { borderTopColor: se.color || chartColor(i) }, 'aria-hidden': 'true' }),
			se.name);
	});

	return h('div', null,
		h('div', {
			class: 'nm-chart-box', ref: hostRef,
			onMouseMove: function(e) { onMove(e.clientX, e.clientY); },
			onMouseLeave: onLeave,
			onTouchStart: function(e) { if (e.touches[0]) onMove(e.touches[0].clientX, e.touches[0].clientY); },
			onTouchMove: function(e) { if (e.touches[0]) onMove(e.touches[0].clientX, e.touches[0].clientY); },
			onTouchEnd: onLeave
		},
			h('div', { innerHTML: svgHtml }),
			h('div', { class: 'nm-tip', ref: tipRef, 'aria-live': 'polite' })
		),
		legend.length ? h('div', { class: 'nm-legend' }, legend) : null,
		h('div', { class: 'nm-chart-note' },
			h('span', { class: 'nm-mark' }, '│'), ' ', t('Gaps and red marks indicate failed probes'))
	);
}

function errLabel(e) {
	if (e === 2) return t('DNS resolve failed');
	if (e === 3) return t('Network unreachable');
	if (e === 4) return t('Check failed');
	if (e === 5) return t('Invalid target');
	return t('Timeout');
}

/* ---------------------------------------------------------------- 分位数对比小图（P50/P95/P99） */
/* 数据：{ name, p50, p95, p99 } 数组。并列柱，Y 与 RTT 同量纲。 */
function QuantileBars(props) {
	var rows = props.rows || [];
	var max = 0;
	rows.forEach(function(r) { [r.p50, r.p95, r.p99].forEach(function(v) { if (v != null && v > max) max = v; }); });
	var yMax = niceMax(max * 1.15 || 10);
	return h('div', { class: 'nm-tcard' },
		h('div', { class: 'nm-card-title' }, t('Percentile distribution')),
		h('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px', marginTop: '12px' } },
			rows.map(function(r, i) {
				return h('div', { key: i },
					h('div', { class: 'nm-card-title', style: { marginBottom: '6px' } }, r.name),
					h('div', { style: { display: 'flex', gap: '6px', alignItems: 'flex-end', height: '96px' } },
						[['p50', chartColor(0)], ['p95', chartColor(1)], ['p99', chartColor(2)]].map(function(pair) {
							var v = r[pair[0]];
							var pct = v == null ? 0 : Math.max(2, (v / yMax) * 100);
							return h('div', { style: { flex: '1', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '4px', height: '100%' } },
								h('span', { class: 'nm-num', style: { fontSize: '11px', color: v == null ? 'var(--nm-text-tertiary)' : 'var(--nm-text-primary)' } }, v == null ? '—' : latency(v)),
								h('div', { style: { width: '100%', height: pct + '%', background: pair[1], borderRadius: '4px 4px 0 0', opacity: v == null ? 0.15 : 0.85 } }),
								h('span', { style: { fontSize: '10px', color: 'var(--nm-text-tertiary)' } }, pair[0].toUpperCase() + (pair[0] === 'p50' ? '' : '*'))
							);
						})
					)
				);
			})
		),
		h('div', { class: 'nm-chart-note' }, '* ', t('Estimated percentiles'))
	);
}

/* ---------------------------------------------------------------- 丢包分布（离散柱 + 阈值参考线） */
/* 复用 TimeSeries，points 里 l=丢包率、s=1，e 保留；refLines 由 UCI loss_warn/loss_critical 注入。 */
function LossChart(props) {
	return h(TimeSeries, Object.assign({}, props, {
		area: false,
		ariaLabel: t('Packet loss distribution'),
		refLines: props.refLines || []
	}));
}

__exports.TimeSeries = TimeSeries;
__exports.QuantileBars = QuantileBars;
__exports.LossChart = LossChart;
return __exports;
})();
__modules['views/overview.js'] = (function(){
var __exports = {};
/*
 * 视图 ① Overview 总览 — 全局健康快照（默认落地页）
 *
 * 遵循 Phase 2 §3.1 + Phase 1 §7.1：
 *   首屏 P0 Hero 健康度 + 异常横幅（插在 Hero 与 KPI 之间，不可折叠到下方）
 *   P1 六张 KPI（空值填 —）；P2 三张迷你折线（取异常优先级最高目标）
 *   P3 目标卡网格（>10 折叠）；P4 页脚服务状态栏（按运行态禁用按钮）
 *   轮询保留上一帧不闪屏、pending 收起、失败不误报健康。
 * 数据契约：getStatus(true) 的字段，不臆造。
 */

var { h, Fragment, useState, useMemo, useRef } = __require('lib/runtime.js');
var { usePoll, apiGetStatus } = __require('lib/adapter.js');
var { latency, percent, ago, clockOf, gradeText, gradeClass, errorText, t } = __require('lib/format.js');
var { StatusChip, Dot, Loading, EmptyState, EstMark, toast } = __require('components/primitives.js');
var { TimeSeries } = __require('components/charts.js');
var HEALTH = {
	good:     { text: 'Network is healthy',        grade: 'excellent', sym: '●' },
	warning:  { text: 'Network problems detected',  grade: 'fair',      sym: '▲' },
	critical: { text: 'Serious network failure',    grade: 'down',      sym: '✕' },
	unknown:  { text: 'No monitoring data',         grade: 'unknown',   sym: '?' }
};

/* 异常优先级：离线 > 严重 > 高延迟，用于选 3 张迷你折线 */
function abnormalRank(tg) {
	var g = tg.grade;
	if (g === 'down') return 0;
	if (g === 'severe') return 1;
	if (g === 'poor') return 2;
	if (tg.loss != null && Number(tg.loss) >= 5) return 3;
	return 9;
}

function Overview(props) {
	var hostRef = useRef(null);
	var refreshSec = props.refreshSec || 2;
	var st = usePoll(apiGetStatus(true), refreshSec, hostRef, true);
	var [showAll, setShowAll] = useState(false);
	var [svcBusy, setSvcBusy] = useState(false);
	var d = st.data;
	var targets = (d && d.targets) || [];
	var overall = (d && d.overall) || {};
	var th = (d && d.thresholds) || {};

	/* 首屏加载：标题/工具栏已在，数据区 spinner */
	if (!d && st.status !== 'error')
		return h('div', { class: 'nm-page', ref: hostRef }, h(Loading, { text: t('Loading…') }));

	if (st.status === 'error' && !d)
		return h('div', { class: 'nm-page', ref: hostRef },
			h(EmptyState, { kind: 'error', message: t('Unable to load status') + ' — ' + (st.error && st.error.message || ''),
				cta: t('Retry'), onCta: st.refresh }));

	var hinfo = HEALTH[d.health] || HEALTH.unknown;
	var visibleTargets = showAll ? targets : targets.slice(0, 10);
	var sparkTargets = targets.slice().sort(function(a, b) { return abnormalRank(a) - abnormalRank(b); }).slice(0, 3);

	function service(action) {
		setSvcBusy(true);
		var api = props.api;
		var fn = action === 'start' ? api.startService : action === 'stop' ? api.stopService : api.restartService;
		Promise.resolve().then(fn).then(function() {
			setSvcBusy(false);
			toast(t('Done'), 'success');
			st.refresh();
		}).catch(function(e) {
			setSvcBusy(false);
			toast(t('Operation failed') + ' — ' + (e.message || ''), 'error');
		});
	}

	return h('div', { class: 'nm-page nm-page-enter', ref: hostRef },
		/* 标题行 */
		h('div', { class: 'nm-page-head' },
			h('div', { class: 'nm-page-head-text' },
				h('h2', { class: 'nm-page-title' }, t('Overview')),
				h('p', { class: 'nm-page-sub' }, t('Network health at a glance'))),
			h('div', { class: 'nm-page-actions' },
				h('button', { type: 'button', class: 'nm-btn nm-btn-secondary', onClick: st.refresh },
					st.pending ? h('span', { class: 'nm-spinner', style: { width: '14px', height: '14px' } }) : null,
					t('Refresh')))),

		/* P0 Hero 健康度（雷达球 + 大字评级） */
		h('section', { class: 'nm-tcard nm-hero-showcase' },
			h('div', { class: 'nm-hero-orb-wrap', innerHTML: heroSvg(hinfo.grade), 'aria-hidden': 'true' }),
			h('div', { class: 'nm-hero-main' },
				h('h3', { class: 'nm-hero-title nm-c-' + hinfo.grade }, hinfo.sym + ' ' + t(hinfo.text)),
				h('div', { class: 'nm-hero-desc' }, t(hinfo.grade === 'excellent' ? 'All monitored targets respond normally.' :
					hinfo.grade === 'unknown' ? 'Add and enable monitoring targets to start collecting data.' :
					'Some targets are unreachable or unstable. Check detailed target cards below.')),
				h('div', { class: 'nm-hero-stats-row' },
					stat(latency(overall.current) + ' ms', t('Current latency')),
					stat(percent(overall.loss), t('Packet loss')),
					stat(String(overall.online || 0), t('Online')),
					stat(String(overall.offline || 0), t('Abnormal')),
					stat(String(overall.total || 0), t('Targets'))))),

		/* 异常通知条（Hero 与 KPI 之间，不可折叠到下方） */
		d && !d.running ? h('div', { class: 'nm-banner nm-banner-warn', role: 'alert' },
			h('span', { class: 'nm-dot nm-dot-warn' }),
			h('span', null, t('Background service is not running. Monitoring is stopped.')),
			h('button', { type: 'button', class: 'nm-btn nm-btn-mini', disabled: svcBusy, onClick: function() { service('start'); } }, t('Start'))) : null,
		d && d.running && d.stale ? h('div', { class: 'nm-banner nm-banner-warn', role: 'status' },
			h('span', { class: 'nm-dot nm-dot-warn' }),
			h('span', null, t('Background service did not update data recently. Check the service status.'))) : null,
		targets.length === 0 ? h('div', { class: 'nm-banner nm-banner-info' },
			h('span', null, t('No targets configured')),
			h('button', { type: 'button', class: 'nm-btn nm-btn-mini', onClick: props.onAddTarget }, t('Add target'))) : null,

		/* P1 六张 KPI（固定存在，空值 —） */
		h('div', { class: 'nm-grid' },
			kpi(t('Avg RTT'), latency(overall.avg), 'ms'),
			kpi(t('Current RTT'), latency(overall.current), 'ms'),
			kpi(t('Packet loss'), percent(overall.loss), ''),
			kpi(t('China') + ' ' + t('Avg RTT'), latency(d.regions && d.regions.cn && d.regions.cn.avg), 'ms'),
			kpi(t('Overseas') + ' ' + t('Avg RTT'), latency(d.regions && d.regions.overseas && d.regions.overseas.avg), 'ms'),
			kpi(t('Online targets'), String(overall.online || 0) + '/' + String(overall.total || 0), '')),

		/* P2 三张迷你折线（异常优先） */
		sparkTargets.length ? h('div', { class: 'nm-grid-3' }, sparkTargets.map(function(tg) {
			var pts = (tg.spark || []).map(function(v, i) { return { t: i, l: v, s: v != null ? 1 : 0 }; });
			return h('section', { class: 'nm-tcard' },
				h('div', { class: 'nm-card-head' },
					h('span', { class: 'nm-card-title' }, tg.name || tg.id),
					h(StatusChip, { grade: tg.grade })),
				h('div', { class: 'nm-card-value' }, latency(tg.latency), h('span', { class: 'nm-unit' }, 'ms')),
				h(TimeSeries, { series: [{ name: tg.name, color: 'var(--nm-accent)', points: pts }], height: 90, area: true, draw: false }));
		})) : null,

		/* P3 目标卡网格 */
		targets.length ? h('div', { style: { display: 'contents' } },
			h('div', { class: 'nm-grid-wide' }, visibleTargets.map(function(tg) {
				return h('section', {
					key: tg.id, class: 'nm-tcard nm-target is-clickable',
					role: 'button', tabindex: '0',
					onClick: function() { props.onFocus && props.onFocus(tg.id); },
					onKeyDown: function(e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); props.onFocus && props.onFocus(tg.id); } }
				},
					h('div', { class: 'nm-target-head' },
						h(Dot, { grade: tg.grade, live: tg.status === 'online' }),
						h('div', { style: { minWidth: '0', flex: '1' } },
							h('div', { class: 'nm-target-name' }, tg.name || tg.id),
							h('div', { class: 'nm-target-host' }, (tg.host || '') + (tg.last_error ? ' · ' + (errorText(tg.last_error) || t('Check failed')) : ''))),
						h(StatusChip, { grade: tg.grade })),
					h('div', { class: 'nm-target-latency' },
						h('span', { class: 'nm-latency-num nm-c-' + gradeClass(tg.grade).replace('nm-chip-', '') }, latency(tg.latency)),
						h('span', { class: 'nm-latency-unit' }, 'ms'),
						h('span', { class: 'nm-latency-note nm-muted' }, gradeText(tg.grade))),
					h('div', { class: 'nm-target-metrics' },
						metric(t('Avg'), latency(tg.avg) + ' ms'),
						metric(t('P95'), h('span', null, latency(tg.p95) + ' ms ', h(EstMark))),
						metric(t('Loss'), percent(tg.loss)),
						metric(t('Availability'), percent(tg.success_rate, 0)))
				);
			})),
			targets.length > 10 ? h('button', { type: 'button', class: 'nm-btn nm-btn-secondary', onClick: function() { setShowAll(!showAll); } },
				showAll ? t('Show less') : t('Show all') + ' ' + targets.length + ' ' + t('targets')) : null
		) : null,

		/* P4 页脚状态栏 */
		h('section', { class: 'nm-tcard nm-footer-panel' },
			h('span', { class: 'nm-footer-live' },
				h(Dot, { grade: d.running ? 'excellent' : 'down', live: d.running }),
				d.running ? (st.pending ? t('Refreshing') : t('Live')) : t('Stopped')),
			h('span', { class: 'nm-muted' }, t('Last check') + ': ' + ago(d.updated) + ' (' + clockOf(d.updated) + ')'),
			h('span', { class: 'nm-footer-spacer' }),
			h('div', { class: 'nm-btn-row' },
				h('button', { type: 'button', class: 'nm-btn nm-btn-mini', disabled: svcBusy || !!d.running, onClick: function() { service('start'); } }, t('Start')),
				h('button', { type: 'button', class: 'nm-btn nm-btn-mini', disabled: svcBusy || !d.running, onClick: function() { service('stop'); } }, t('Stop')),
				h('button', { type: 'button', class: 'nm-btn nm-btn-mini', disabled: svcBusy, onClick: function() { service('restart'); } }, t('Restart')))))
	;
}

function stat(v, label) {
	return h('div', { class: 'nm-stat-badge' }, h('b', null, v), h('span', null, label));
}
function kpi(title, value, unit) {
	return h('section', { class: 'nm-tcard' },
		h('div', { class: 'nm-card-title' }, title),
		h('div', { class: 'nm-kpi-value nm-num' }, value, unit ? h('span', { class: 'nm-unit' }, unit) : null));
}
function metric(label, value) {
	return h('div', { class: 'nm-metric' }, h('span', null, label), h('b', null, value));
}
function heroSvg(grade) {
	var color = grade === 'excellent' ? 'var(--nm-state-excellent)' :
		grade === 'fair' ? 'var(--nm-state-fair)' : grade === 'down' ? 'var(--nm-state-down)' : 'var(--nm-state-unknown)';
	return '<svg viewBox="0 0 104 104" fill="none" xmlns="http://www.w3.org/2000/svg">' +
		'<circle cx="52" cy="52" r="48" fill="' + color + '" fill-opacity="0.06"/>' +
		'<circle class="nm-svg-radar-1" cx="52" cy="52" r="46" stroke="' + color + '" stroke-opacity="0.3" stroke-width="1.6"/>' +
		'<circle class="nm-svg-radar-2" cx="52" cy="52" r="39" stroke="' + color + '" stroke-opacity="0.55" stroke-width="1.8"/>' +
		'<circle class="nm-svg-rotate-dash" cx="52" cy="52" r="30" stroke="' + color + '" stroke-opacity="0.7" stroke-width="2.4" stroke-dasharray="10 9" stroke-linecap="round"/>' +
		'<circle cx="52" cy="52" r="19" fill="' + color + '" fill-opacity="0.18"/>' +
		'<circle cx="52" cy="52" r="6" fill="' + color + '"/></svg>';
}

__exports.Overview = Overview;
return __exports;
})();
__modules['views/realtime.js'] = (function(){
var __exports = {};
/*
 * 视图 ② Realtime 实时 — 每个目标的最新值 + 失败原因就地可读
 *
 * 遵循 Phase 2 §3.2 + §4.5：
 *   暂停：轮询短路、数值冻结、暂停态 fair 描边；筛选仍可用（本地即时）
 *   表格 keyed 更新（不整表重建）；窄屏卡片流；状态列给具体失败原因
 *   延迟失败显示 — 非 0；按严重度排序切换默认关。
 */

var { h, Fragment, useState, useMemo, useRef } = __require('lib/runtime.js');
var { usePoll, apiGetStatus } = __require('lib/adapter.js');
var { latency, percent, ago, gradeText, errorText, regionText, t } = __require('lib/format.js');
var { StatusChip, Dot, Loading, EmptyState, EstMark, Segmented } = __require('components/primitives.js');
var { TimeSeries } = __require('components/charts.js');
var SEV = { down: 0, severe: 1, poor: 2, fair: 3, good: 4, excellent: 5, disabled: 6, unknown: 7 };

function Realtime(props) {
	var hostRef = useRef(null);
	var [paused, setPaused] = useState(false);
	var [q, setQ] = useState('');
	var [statusFilter, setStatusFilter] = useState('all');
	var [sortBySev, setSortBySev] = useState(false);
	var st = usePoll(apiGetStatus(true), props.refreshSec || 2, hostRef, !paused);
	var d = st.data;
	var targets = (d && d.targets) || [];

	/* 本地即时过滤（不发 RPC），暂停期间对冻结数据过滤 */
	var filtered = useMemo(function() {
		var kw = q.trim().toLowerCase();
		var list = targets.filter(function(tg) {
			if (kw && [tg.name, tg.host, tg.label].some(function(x) {
				return String(x || '').toLowerCase().indexOf(kw) >= 0;
			}) === false) return false;
			if (statusFilter === 'online' && tg.status !== 'online') return false;
			if (statusFilter === 'failed' && !(tg.enabled && (tg.last_error || tg.status === 'failed'))) return false;
			if (statusFilter === 'disabled' && tg.enabled) return false;
			return true;
		});
		if (sortBySev) list = list.slice().sort(function(a, b) { return SEV[a.grade] - SEV[b.grade]; });
		return list;
	}, [targets, q, statusFilter, sortBySev]);

	var allSeries = useMemo(function() {
		return filtered.slice(0, 8).map(function(tg, i) {
			return {
				id: tg.id,
				name: tg.name || tg.id,
				color: 'var(--nm-chart-' + ((i % 8) + 1) + ')',
				points: (tg.spark || []).map(function(v, k) { return { t: k, l: v, s: v != null ? 1 : 0 }; })
			};
		});
	}, [filtered]);

	if (!d && !st.error) return h('div', { class: 'nm-page', ref: hostRef }, h(Loading));
	if (st.error && !d) return h('div', { class: 'nm-page', ref: hostRef },
		h(EmptyState, { kind: 'error', message: t('Unable to load status'), cta: t('Retry'), onCta: st.refresh }));

	/* P1 实时折线主图（单独构造，降低嵌套） */
	var chart = null;
	if (allSeries.length) {
		var chartHead = h('div', { class: 'nm-card-head' },
			h('div', { class: 'nm-card-title' }, t('Live RTT')),
			h('label', { class: 'nm-card-title', style: { display: 'flex', gap: '8px', alignItems: 'center' } },
				h('input', { type: 'checkbox', checked: sortBySev,
					onChange: function(e) { setSortBySev(e.target.checked); } }),
				t('Sort by severity')
			)
		);
		chart = h('section', { class: 'nm-tcard' },
			chartHead,
			h(TimeSeries, { series: allSeries, height: 320, area: allSeries.length === 1, draw: false })
		);
	}

	/* P0 明细表行（桌面） */
	var tableRows = filtered.map(function(tg) {
		return h('tr', { key: tg.id, class: tg.enabled ? 'nm-row-clickable' : 'nm-row-disabled',
			onClick: function() { props.onFocusChart && props.onFocusChart(tg.id); } },
			h('td', null, h('button', { type: 'button', class: 'nm-btn nm-btn-text',
				onClick: function(e) { e.stopPropagation(); props.onFocusChart && props.onFocusChart(tg.id); } }, tg.name || tg.id)),
			h('td', null, h('span', { class: 'nm-chip nm-chip-region-' + tg.region }, regionText(tg.region))),
			h('td', { class: 'nm-num' }, tg.latency == null ? dash() : latency(tg.latency) + ' ms'),
			h('td', { class: 'nm-num' }, tg.avg == null ? dash() : latency(tg.avg) + ' ms'),
			h('td', { class: 'nm-num' }, tg.p95 == null ? dash() : latency(tg.p95) + ' ms ', h(EstMark)),
			h('td', { class: 'nm-num' }, percent(tg.loss)),
			h('td', { class: 'nm-num' }, percent(tg.success_rate, 0)),
			h('td', { class: 'nm-num' }, String(tg.streak_fail || 0)),
			h('td', { class: 'nm-num nm-clock' }, ago(tg.last_check)),
			h('td', null, statusCell(tg))
		);
	});
	var tableHead = h('tr', null,
		th(t('Target')), th(t('Region')), th(t('Current'), 'nm-num'), th(t('Avg'), 'nm-num'),
		th(t('P95') + '*', 'nm-num'), th(t('Loss'), 'nm-num'), th(t('Online rate'), 'nm-num'),
		th(t('Streak'), 'nm-num'), th(t('Last check'), 'nm-num'), th(t('Status'))
	);
	var tableBlock = filtered.length ? h('div', { style: { display: 'contents' } },
		h('div', { class: 'nm-table-box nm-table-desktop' },
			h('table', { class: 'nm-table' },
				h('thead', null, tableHead),
				h('tbody', null, tableRows)
			)
		),
		h('div', { class: 'nm-cards-mobile' }, filtered.map(function(tg) {
			return h('section', { class: 'nm-tcard', key: tg.id },
				h('div', { class: 'nm-target-head' },
					h(Dot, { grade: tg.grade }),
					h('strong', null, tg.name || tg.id),
					h(StatusChip, { grade: tg.grade })
				),
				tg.last_error ? h('div', { class: 'nm-form-error' }, errorText(tg.last_error)) : null,
				h('div', { class: 'nm-target-metrics' },
					metric(t('Current'), tg.latency == null ? '—' : latency(tg.latency) + ' ms'),
					metric(t('P95') + '*', tg.p95 == null ? '—' : latency(tg.p95) + ' ms'),
					metric(t('Loss'), percent(tg.loss)),
					metric(t('Last check'), ago(tg.last_check))
				)
			);
		}))
	) : h(EmptyState, { message: t('No matching targets'), cta: t('Clear filters'),
		onCta: function() { setQ(''); setStatusFilter('all'); } });

	return h('div', { class: 'nm-page nm-page-enter', ref: hostRef },
		h('div', { class: 'nm-page-head' },
			h('div', { class: 'nm-page-head-text' },
				h('h2', { class: 'nm-page-title' }, t('Realtime')),
				h('p', { class: 'nm-page-sub' }, t('Latest values and failures, as they happen'))
			),
			h('div', { class: 'nm-page-actions' },
				h('button', {
					type: 'button',
					class: 'nm-btn ' + (paused ? 'nm-btn-secondary' : 'nm-btn-primary'),
					style: paused ? { borderColor: 'var(--nm-state-fair)', color: 'var(--nm-state-fair)' } : null,
					onClick: function() { setPaused(!paused); }
				}, paused ? t('Resume') : t('Pause')),
				h('button', { type: 'button', class: 'nm-btn nm-btn-secondary',
					onClick: props.onManageTargets }, t('Manage targets'))
			)
		),
		h('div', { class: 'nm-summary-strip' },
			summary(t('Online'), String((d.overall && d.overall.online) || 0)),
			summary(t('Current latency'), latency(d.overall && d.overall.current) + ' ms'),
			summary(t('Packet loss'), percent(d.overall && d.overall.loss)),
			summary(t('Last check'), ago(d.updated)),
			summary(t('Refresh'), paused ? t('Paused') : (st.pending ? t('Refreshing') : t('Live')))
		),
		chart,
		h('div', { class: 'nm-page-actions' },
			h('input', { class: 'nm-input', style: { maxWidth: '260px' },
				placeholder: t('Search') + ' (name/host/label)', value: q,
				'aria-label': t('Search'), onInput: function(e) { setQ(e.target.value); } }),
			h(Segmented, { value: statusFilter, onChange: setStatusFilter, label: t('Status'),
				options: [
					{ value: 'all', label: t('All') },
					{ value: 'online', label: t('Online') },
					{ value: 'failed', label: t('Failed') },
					{ value: 'disabled', label: t('Disabled') }
				]
			})
		),
		tableBlock,
		h('div', { class: 'nm-footer-panel nm-tcard' },
			h('span', { class: 'nm-muted' }, t('Updated') + ': ' + ago(d.updated)),
			h('span', { class: 'nm-muted' }, t('Probe interval') + ': ' + (props.interval || '—') + 's'),
			h('span', { class: 'nm-muted' }, t('UI refresh') + ': ' + props.refreshSec + 's'),
			paused ? h('span', { class: 'nm-c-fair' }, t('Paused — data is frozen')) : null
		)
	);
}

/* 状态列：色点 + 文案 + 符号 + 失败原因就地可读 */
function statusCell(tg) {
	return h('span', { class: 'nm-status-cell' },
		h(Dot, { grade: tg.grade }),
		h(StatusChip, { grade: tg.grade }),
		tg.last_error ? h('span', { class: 'nm-muted' }, errorText(tg.last_error)) : null
	);
}
function th(label, cls) { return h('th', { scope: 'col', class: cls || null }, label); }
function dash() { return h('span', { class: 'nm-dash', 'aria-label': t('No data (probe failed)') }, '—'); }
function summary(label, value) {
	return h('div', { class: 'nm-summary-cell' }, h('span', null, label), h('b', null, value));
}
function metric(label, value) {
	return h('div', { class: 'nm-metric' }, h('span', null, label), h('b', null, value));
}

__exports.Realtime = Realtime;
return __exports;
})();
__modules['views/charts.js'] = (function(){
var __exports = {};
/*
 * 视图 ③ Charts 图表分析 — 多目标对比 + 摘要 + 三小图
 *
 * 遵循 Phase 2 §3.3 + §5：
 *   目标 Chip 多选（aria-pressed）；Chip 色 == 曲线色 == 图例色（同源 chartColor）
 *   ≤8 条曲线，>8 不复用颜色并给「N hidden」提示；默认 15m，切换竞态守卫
 *   摘要 5 格；tooltip 一次给全；重载锁 minHeight + 恢复 scrollY 防移动端弹回
 *   P95/P99 带「估算」标注。
 */

var { h, Fragment, useState, useMemo, useEffect, useRef } = __require('lib/runtime.js');
var { usePoll, apiGetHistory } = __require('lib/adapter.js');
var { latency, chartColor, chartDash, percent, t } = __require('lib/format.js');
var { Loading, EmptyState, EstMark, Segmented, toast } = __require('components/primitives.js');
var { TimeSeries, QuantileBars, LossChart } = __require('components/charts.js');
var RANGES = ['1m', '5m', '15m', '30m', '1h', '6h', '24h'];
var MAX_LINES = 8;

function Charts(props) {
	var hostRef = useRef(null);
	var boxRef = useRef(null);
	var [metric, setMetric] = useState('rtt');
	var [range, setRange] = useState('15m');
	var [selected, setSelected] = useState(null);     // Set of target id；null=全选
	var [hydrated, setHydrated] = useState(false);

	/* 一次取全部目标（无 target 过滤），本地按选中项绘制 */
	var st = usePoll(apiGetHistory({ range: range, target: 'all', max_points: '600' }), 30, hostRef, true);
	var data = st.data;
	var series = (data && data.series) || [];

	/* 恢复滚动位置：重载期间锁 minHeight，数据到达后恢复 scrollY（§3.3） */
	var scrollRef = useRef(0);
	useEffect(function() { if (boxRef.current) boxRef.current.style.minHeight = '420px'; }, []);
	useEffect(function() {
		if (boxRef.current) { boxRef.current.style.minHeight = ''; window.scrollTo(0, scrollRef.current); }
	}, [data]);

	/* 选中集：首次数据到达时全选 */
	useEffect(function() {
		if (series.length && !hydrated) {
			setSelected(new Set(series.map(function(s) { return s.id; })));
			setHydrated(true);
		}
	}, [series.length, hydrated]);

	var shown = useMemo(function() {
		return series.map(function(se, i) { return Object.assign({ _i: i }, se); })
			.filter(function(se) { return !selected || selected.has(se.id); })
			.slice(0, MAX_LINES);
	}, [series, selected]);
	var hiddenCount = (selected ? series.filter(function(s) { return selected.has(s.id); }).length : series.length) - shown.length;

	function toggle(id) {
		setSelected(function(prev) {
			var s = new Set(prev || series.map(function(x) { return x.id; }));
			if (s.has(id)) s.delete(id); else s.add(id);
			return s;
		});
	}
	function quickFilter(region) {
		if (region === 'all') setSelected(new Set(series.map(function(s) { return s.id; })));
		else setSelected(new Set(series.filter(function(s) { return s.region === region; }).map(function(s) { return s.id; })));
	}

	/* 图表 series：颜色/线型与 Chip 同源 */
	var chartSeries = shown.map(function(se, i) {
		var color = chartColor(se._i);       // 用原始索引，保证筛选后颜色不乱跳
		var dash = chartDash(se._i);
		var pts = (se.points || []).map(function(p) {
			return { t: p.t, l: metric === 'rtt' ? p.l : (p.loss != null ? p.loss : null),
				s: p.s, e: p.e };
		});
		return { id: se.id, name: se.name, color: color, dash: dash, points: pts };
	});

	if (!data && !st.error) return h('div', { class: 'nm-page', ref: hostRef }, h(Loading));
	if (st.error && !data) return h('div', { class: 'nm-page', ref: hostRef },
		h(EmptyState, { kind: 'error', message: t('Unable to load history'), cta: t('Retry'), onCta: st.refresh }));

	/* 摘要：当前/最大/最小/范围/Live（固定 5 格，空值 —） */
	var allVals = [];
	shown.forEach(function(se) { (se.points || []).forEach(function(p) { if (p.l != null) allVals.push(p.l); }); });
	var cur = allVals.length ? allVals[allVals.length - 1] : null;
	var mx = allVals.length ? Math.max.apply(null, allVals) : null;
	var mn = allVals.length ? Math.min.apply(null, allVals) : null;

	return h('div', { class: 'nm-page nm-page-enter', ref: hostRef },
		h('div', { class: 'nm-page-head' },
			h('div', { class: 'nm-page-head-text' },
				h('h2', { class: 'nm-page-title' }, t('Charts')),
				h('p', { class: 'nm-page-sub' }, t('Compare targets on a shared timeline'))),
			h('div', { class: 'nm-page-actions' },
				h(Segmented, { value: metric, onChange: setMetric, label: t('Metric'),
					options: [{ value: 'rtt', label: 'RTT' }, { value: 'loss', label: t('Loss') }] }),
				h(Segmented, { value: range, onChange: function(v) { scrollRef.current = window.scrollY; setRange(v); }, label: t('Time range'),
					options: RANGES.map(function(r) { return { value: r, label: r }; }) }))),

		/* 目标 Chip 组（色 == 曲线色 == 图例色） */
		series.length ? h('div', { class: 'nm-tcard' },
			h('div', { class: 'nm-card-head' },
				h('div', { class: 'nm-card-title' }, t('Targets')),
				h('div', { class: 'nm-btn-row' }, ['all', 'cn', 'overseas', 'other'].map(function(r) {
					return h('button', { type: 'button', class: 'nm-btn nm-btn-mini', onClick: function() { quickFilter(r); } },
						r === 'all' ? t('All') : regionName(r));
				}))),
			h('div', { class: 'nm-chips-container', style: { marginTop: '12px' } },
				series.map(function(se, i) {
					var on = !selected || selected.has(se.id);
					return h('button', {
						type: 'button', key: se.id,
						class: 'nm-chip-tag ' + (on ? 'is-on' : 'is-off'),
						style: { '--nm-chip-color': chartColor(i) },
						'aria-pressed': on ? 'true' : 'false',
						onClick: function() { toggle(se.id); }
					}, h('span', { class: 'nm-chip-dot', 'aria-hidden': 'true' }), se.name || se.id);
				}))) : null,

		/* 摘要条 5 格 */
		h('div', { class: 'nm-summary-strip' },
			sum(t('Current'), cur == null ? dash() : latency(cur) + ' ms'),
			sum(t('Max'), mx == null ? dash() : latency(mx) + ' ms'),
			sum(t('Min'), mn == null ? dash() : latency(mn) + ' ms'),
			sum(t('Range'), (mx == null || mn == null) ? dash() : latency(mx - mn) + ' ms'),
			sum(t('Live sampling'), st.pending ? t('Refreshing') : (data && data.source === 'persistent' ? t('Persistent history') : t('Memory ring')))),

		/* 对比折线主图 */
		h('div', { ref: boxRef },
			chartSeries.length ? h('section', { class: 'nm-tcard' },
				h(TimeSeries, { series: chartSeries, height: 360, area: false, draw: true,
					ariaLabel: t('Multi-target comparison chart') })) :
				h(EmptyState, { message: t('No target selected'), size: 'lg' })),
			hiddenCount > 0 ? h('div', { class: 'nm-banner nm-banner-warn' },
				t('N targets hidden — narrow your filter').replace('N', hiddenCount)) : null,

		/* 三小图：分位数分布 / 协议对比 / 双栈对比 */
		h('div', { class: 'nm-grid-3' },
			h(QuantileBars, { rows: shown.map(function(se) {
				var s = se.summary || {};
				return { name: se.name, p50: s.p50, p95: s.p95, p99: s.p99 };
			}) }),
			h(ProtocolBars, { rows: shown }),
			h(DualStackBars, { rows: shown })),

		/* 数据来源提示 + 跳历史 */
		h('div', { class: 'nm-footer-panel nm-tcard' },
			h('span', { class: 'nm-muted' }, t('Source') + ': ' + (data && data.source === 'persistent' ? t('Persistent history') : t('In-memory ring buffer'))),
			h('span', { class: 'nm-muted' }, t('Range') + ': ' + range),
			h('span', { class: 'nm-footer-spacer' }),
			h('button', { type: 'button', class: 'nm-btn nm-btn-secondary', onClick: props.onViewHistory }, t('View history details') + ' \u2192')))
	;
}

/* 协议对比：按目标的 proto 聚合 P95（getHistory series 无 proto 字段时用 name 提示，不臆造） */
function ProtocolBars(props) {
	return h('section', { class: 'nm-tcard' },
		h('div', { class: 'nm-card-title' }, t('Per-target P95') + ' (' + t('Estimated') + ')'),
		h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px', marginTop: '12px' } },
			props.rows.slice(0, 5).map(function(se, i) {
				var v = se.summary && se.summary.p95;
				return h('div', { key: i },
					h('div', { class: 'nm-card-head' },
						h('span', { class: 'nm-card-title' }, se.name),
						h('b', { class: 'nm-num' }, v == null ? dash() : latency(v) + ' ms ', h(EstMark))),
					miniProgress(v));
			})));
}
/* 双栈对比占位：后端 series 不含 family 字段，按已选目标数显示双栈可用提示，不臆造数据 */
function DualStackBars(props) {
	return h('section', { class: 'nm-tcard' },
		h('div', { class: 'nm-card-title' }, t('Dual-stack view')),
		h('div', { class: 'nm-muted', style: { marginTop: '12px', fontSize: 'var(--nm-fs-sm)' } },
			t('Address family per target is configured on the Targets page (auto / ipv4 / ipv6 / both).')),
		h('div', { class: 'nm-chips-container', style: { marginTop: '12px' } },
			props.rows.slice(0, 6).map(function(se, i) {
				return h('span', { class: 'nm-dual', key: i },
					h('span', { class: 'v4' }, 'IPv4'), ' / ', h('span', { class: 'v6' }, 'IPv6'), ' ', se.name);
			})));
}
function miniProgress(v) {
	var pct = v == null ? 0 : Math.min(100, v / 5);
	return h('div', { class: 'nm-progress nm-progress-success' },
		h('div', { class: 'nm-progress-track' },
			h('div', { class: 'nm-progress-fill', style: { transform: 'scaleX(' + pct / 100 + ')' } })));
}
function regionName(r) { return r === 'cn' ? t('China') : r === 'overseas' ? t('Overseas') : t('Other'); }
function sum(label, value) { return h('div', { class: 'nm-summary-cell' }, h('span', null, label), h('b', null, value)); }
function dash() { return h('span', { class: 'nm-dash' }, '—'); }

__exports.Charts = Charts;
return __exports;
})();
__modules['views/regions.js'] = (function(){
var __exports = {};
/*
 * 视图 ④ Regions 区域对比 — cn / overseas 并排同构 + other 折叠
 * 遵循 Phase 2 §3.4：区域色条 + 6 微型指标；other 不进主卡、折叠列出；
 * 默认 1h；区域曲线 null 桶断点；明细按 RTT 降序；点目标下钻 history(带 target+region)。
 */

var { h, useState, useRef } = __require('lib/runtime.js');
var { usePoll, apiGetStatus } = __require('lib/adapter.js');
var { latency, percent, regionText, t } = __require('lib/format.js');
var { Loading, EmptyState, EstMark, Segmented } = __require('components/primitives.js');
var { TimeSeries } = __require('components/charts.js');
function Regions(props) {
	var hostRef = useRef(null);
	var [metric, setMetric] = useState('rtt');
	var [range, setRange] = useState('1h');
	var [showOther, setShowOther] = useState(false);
	var st = usePoll(apiGetStatus(true), 5, hostRef, true);
	var d = st.data;
	var regions = (d && d.regions) || {};
	var targets = (d && d.targets) || [];

	if (!d && !st.error) return h('div', { class: 'nm-page', ref: hostRef }, h(Loading));
	if (st.error && !d) return h('div', { class: 'nm-page', ref: hostRef },
		h(EmptyState, { kind: 'error', message: t('Unable to load status'), cta: t('Retry'), onCta: st.refresh }));

	/* 分区明细：桌面表格 + 移动端卡片（同一份数据；移动端不隐藏内容） */
	function detailRows(rk) {
		return targets.filter(function(tg) { return tg.region === rk; })
			.sort(function(a, b) { return (Number(b.avg) || 0) - (Number(a.avg) || 0); });
	}
	function detailTable(rows, rk) {
		var head = h('tr', null,
			h('th', { scope: 'col' }, t('Target')), h('th', { scope: 'col', class: 'nm-num' }, t('Current')),
			h('th', { scope: 'col', class: 'nm-num' }, t('Avg')), h('th', { scope: 'col', class: 'nm-num' }, t('P95') + '*'),
			h('th', { scope: 'col', class: 'nm-num' }, t('Loss')), h('th', { scope: 'col', class: 'nm-num' }, t('Availability'))
		);
		var body = rows.map(function(tg) {
			return h('tr', { key: tg.id },
				h('td', null, h('button', { type: 'button', class: 'nm-btn nm-btn-text',
					onClick: function() { props.onDrill && props.onDrill(tg.id, rk); } }, tg.name || tg.id)),
				h('td', { class: 'nm-num' }, tg.latency == null ? dash() : latency(tg.latency)),
				h('td', { class: 'nm-num' }, tg.avg == null ? dash() : latency(tg.avg)),
				h('td', { class: 'nm-num' }, tg.p95 == null ? dash() : latency(tg.p95), h(EstMark)),
				h('td', { class: 'nm-num' }, percent(tg.loss)),
				h('td', { class: 'nm-num' }, percent(tg.success_rate, 0))
			);
		});
		return h('div', { class: 'nm-table-box nm-table-desktop' },
			h('table', { class: 'nm-table' },
				h('thead', null, head),
				h('tbody', null, body)
			)
		);
	}
	function detailCards(rk, rows) {
		return h('div', { class: 'nm-cards-mobile nm-region-cards' }, rows.map(function(tg) {
			return h('button', { type: 'button', key: tg.id, class: 'nm-region-target',
				onClick: function() { props.onDrill && props.onDrill(tg.id, rk); } },
				h('div', { class: 'nm-region-target-head' },
					h('strong', null, tg.name || tg.id),
					h('span', { class: 'nm-region-avail' }, t('Availability') + ' ' + percent(tg.success_rate, 0))),
				h('div', { class: 'nm-target-metrics' },
					metricItem(t('Current'), tg.latency == null ? dash() : latency(tg.latency) + ' ms'),
					metricItem(t('Avg'), tg.avg == null ? dash() : latency(tg.avg) + ' ms'),
					metricItem(t('P95') + '*', tg.p95 == null ? dash() : latency(tg.p95) + ' ms'),
					metricItem(t('Loss'), percent(tg.loss))));
		}));
	}

	var detailSections = ['cn', 'overseas'].map(function(rk) {
		var rows = detailRows(rk);
		return h('section', { class: 'nm-tcard', key: rk },
			h('div', { class: 'nm-card-title' }, regionText(rk) + ' · ' + t('Details')),
			!rows.length ? h(EmptyState, { size: 'sm', message: t('No targets configured') }) :
				h('div', { style: { display: 'contents' } }, detailTable(rows, rk), detailCards(rk, rows))
		);
	});

	var otherRows = targets.filter(function(tg) { return tg.region === 'other'; });
	var otherBlock = otherRows.length ? h('section', { class: 'nm-tcard' },
		h('button', { type: 'button', class: 'nm-btn nm-btn-text',
			onClick: function() { setShowOther(!showOther); } },
			(showOther ? '\u25bc ' : '\u25b6 ') + t('Other') + ' (' + otherRows.length + ')'
		),
		showOther ? h('div', { class: 'nm-chips-container', style: { marginTop: '12px' } },
			otherRows.map(function(tg) {
				return h('button', { type: 'button', class: 'nm-btn nm-btn-mini', key: tg.id,
					onClick: function() { props.onDrill && props.onDrill(tg.id, 'other'); } }, tg.name || tg.id);
			})
		) : null
	) : null;

	return h('div', { class: 'nm-page nm-page-enter', ref: hostRef },
		h('div', { class: 'nm-page-head' },
			h('div', { class: 'nm-page-head-text' },
				h('h2', { class: 'nm-page-title' }, t('Regions')),
				h('p', { class: 'nm-page-sub' }, t('Compare link quality across regions'))
			),
			h('div', { class: 'nm-page-actions' },
				h(Segmented, { value: metric, onChange: setMetric, label: t('Metric'),
					options: [
						{ value: 'rtt', label: t('Avg RTT') },
						{ value: 'loss', label: t('Loss') }
					]
				}),
				h(Segmented, { value: range, onChange: setRange, label: t('Time range'),
					options: ['5m', '15m', '30m', '1h', '6h', '24h'].map(function(r) {
						return { value: r, label: r };
					})
				})
			)
		),
		h('div', { class: 'nm-grid-2' },
			regionCard('cn', regions.cn, 'var(--nm-region-cn)'),
			regionCard('overseas', regions.overseas, 'var(--nm-region-overseas)')
		),
		h(RegionCurve, { targets: targets }),
		detailSections,
		otherBlock
	);
}

function regionCard(key, r, color) {
	var data = r || {};
	var metrics = h('div', { class: 'nm-target-metrics', style: { marginTop: '12px' } },
		metric(t('P95') + '*', latency(data.p95) + ' ms'),
		metric(t('Loss'), percent(data.loss)),
		metric(t('Availability'), percent(data.online_rate, 0)),
		metric(t('Abnormal'), String(data.abnormal || 0)),
		metric(t('Online'), String(data.online || 0)),
		metric(t('Total'), String(data.total || 0))
	);
	return h('section', { class: 'nm-tcard' },
		h('div', { style: { borderLeft: '3px solid ' + color, paddingLeft: '12px' } },
			h('div', { class: 'nm-card-head' },
				h('span', { class: 'nm-card-title', style: { color: color } }, regionText(key)),
				h('span', { class: 'nm-chip nm-chip-idle' }, String(data.total || 0) + ' ' + t('targets'))
			),
			h('div', { class: 'nm-kpi-value nm-num' }, latency(data.avg), h('span', { class: 'nm-unit' }, 'ms')),
			metrics
		)
	);
}

/* 区域对比曲线：用 status.targets[].spark 按区域平均，null 桶保持断点 */
function RegionCurve(props) {
	var targets = props.targets || [];
	function regionSeries(rk, color) {
		var list = targets.filter(function(tg) { return tg.region === rk && tg.spark && tg.spark.length; });
		var n = list.length ? Math.max.apply(null, list.map(function(tg) { return tg.spark.length; })) : 0;
		var pts = [];
		for (var i = 0; i < n; i++) {
			var sum = 0, cnt = 0;
			list.forEach(function(tg) { var v = tg.spark[i]; if (v != null) { sum += v; cnt++; } });
			pts.push({ t: i, l: cnt ? sum / cnt : null, s: cnt ? 1 : 0 });
		}
		return { name: regionText(rk), color: color, points: pts };
	}
	return h('section', { class: 'nm-tcard' },
		h('div', { class: 'nm-card-title' }, t('Regional average latency')),
		h(TimeSeries, { series: [
			regionSeries('cn', 'var(--nm-region-cn)'),
			regionSeries('overseas', 'var(--nm-region-overseas)')
		], height: 280, area: false })
	);
}

function metric(label, value) {
	return metricItem(label, value);
}
function metricItem(label, value) {
	return h('div', { class: 'nm-metric' }, h('span', null, label), h('b', null, value));
}
function dash() { return h('span', { class: 'nm-dash' }, '—'); }

__exports.Regions = Regions;
return __exports;
})();
__modules['views/history.js'] = (function(){
var __exports = {};
/*
 * 视图 ⑤ History 历史 — 长周期检索/统计/回看
 * 遵循 Phase 2 §3.5 + §8.2：
 *   显式 Query；请求序号守卫（只接受最新）；Query 只由最新请求解禁；
 *   9 档时间范围默认 6h；持久化关闭告警常驻；P95/P99 估算标注；
 *   超缓冲区范围给带原因空态；表格分页 20 条。
 * 数据契约：getStatistics({range,region,target}) → {range,source,targets[],regions[]}
 */

var { h, Fragment, useState, useMemo, useEffect, useRef } = __require('lib/runtime.js');
var { getApi } = __require('lib/adapter.js');
var { latency, percent, regionText, num, t } = __require('lib/format.js');
var { Loading, EmptyState, EstMark } = __require('components/primitives.js');
var { TimeSeries } = __require('components/charts.js');
var RANGES = ['15m', '30m', '1h', '6h', '12h', '24h', '3d', '7d', '30d'];
var LONG_RANGES = { '3d': 1, '7d': 1, '30d': 1 };
var PAGE = 20;

function History(props) {
	var hostRef = useRef(null);
	var [range, setRange] = useState('6h');
	var [region, setRegion] = useState('all');
	var [target, setTarget] = useState('all');
	var [result, setResult] = useState(null);
	var [status, setStatus] = useState('idle');   // idle|querying|ready|error
	var [error, setError] = useState(null);
	var [page, setPage] = useState(1);
	var [targets, setTargets] = useState([]);
	var [persistence, setPersistence] = useState(1);
	var seqRef = useRef(0);

	/* 目标列表来自 getTargets（一次性） */
	useEffect(function() {
		var api = getApi();
		if (!api) return;
		Promise.resolve().then(function() { return api.getTargets(); })
			.then(function(d) { setTargets((d && d.targets) || []); })
			.catch(function() {});
		if (api.getConfig) Promise.resolve().then(function() { return api.getConfig(); })
			.then(function(c) { if (c) setPersistence(Number(c.persistence) || 0); }).catch(function() {});
	}, []);

	/* 显式查询（竞态守卫） */
	function query() {
		var api = getApi();
		if (!api) return;
		var seq = ++seqRef.current;                 // 递增序号
		setStatus('querying'); setError(null);
		Promise.resolve()
			.then(function() { return api.getStatistics({ range: range, region: region, target: target }); })
			.then(function(d) {
				if (seq !== seqRef.current) return;  // 旧响应丢弃
				setResult(d); setStatus('ready'); setPage(1);
			})
			.catch(function(e) {
				if (seq !== seqRef.current) return;
				setError(e); setStatus('error');
			});
	}

	/* 带入参数回填并自动触发一次（来自 charts/regions 跳转） */
	useEffect(function() {
		if (props.initial) {
			if (props.initial.range && RANGES.indexOf(props.initial.range) >= 0) setRange(props.initial.range);
			if (props.initial.region) setRegion(props.initial.region);
			if (props.initial.target) setTarget(props.initial.target);
		}
	}, [props.initial]);

	var rows = (result && result.targets) || [];
	var pageRows = rows.slice((page - 1) * PAGE, page * PAGE);
	var pages = Math.max(1, Math.ceil(rows.length / PAGE));
	var persistenceOff = persistence !== 1;
	var longNoData = persistenceOff && LONG_RANGES[range];

	/* 历史折线：用 getHistory 不方便（本视图用 statistics），此处以统计表为主 + 摘要卡 */
	var avgOf = function(field) {
		var vals = rows.map(function(r) { return Number(r[field]); }).filter(function(v) { return isFinite(v); });
		return vals.length ? vals.reduce(function(a, b) { return a + b; }, 0) / vals.length : null;
	};

	return h('div', { class: 'nm-page nm-page-enter', ref: hostRef },
		h('div', { class: 'nm-page-head' },
			h('div', { class: 'nm-page-head-text' },
				h('h2', { class: 'nm-page-title' }, t('History')),
				h('p', { class: 'nm-page-sub' }, t('Long-term statistics and lookup'))),
			h('div', { class: 'nm-page-actions' },
				h('button', { type: 'button', class: 'nm-btn nm-btn-primary', disabled: status === 'querying',
					onClick: query }, status === 'querying' ? t('Querying…') : t('Query')),
				h('button', { type: 'button', class: 'nm-btn nm-btn-secondary',
					onClick: function() { props.onExport && props.onExport(result); } }, t('Export')))),

		/* 持久化关闭告警常驻 */
		persistenceOff ? h('div', { class: 'nm-banner nm-banner-warn', role: 'status' },
			h('span', { class: 'nm-dot nm-dot-warn' }),
			h('span', null, t('History persistence is disabled. Ranges longer than the in-memory buffer may have no data.'))) : null,

		/* 筛选工具栏（变更不自动请求，需点 Query） */
		h('section', { class: 'nm-tcard' },
			h('div', { class: 'nm-form-row' },
				h('label', { class: 'nm-form-label' }, t('Time range')),
				h('select', { class: 'nm-select', value: range, 'aria-label': t('Time range'),
					onChange: function(e) { setRange(e.target.value); } },
					RANGES.map(function(r) { return h('option', { value: r, key: r }, r); }))),
			h('div', { class: 'nm-form-row' },
				h('label', { class: 'nm-form-label' }, t('Region')),
				h('select', { class: 'nm-select', value: region, 'aria-label': t('Region'),
					onChange: function(e) { setRegion(e.target.value); } },
					h('option', { value: 'all' }, t('All')),
					['cn', 'overseas', 'other'].map(function(r) { return h('option', { value: r, key: r }, regionText(r)); }))),
			h('div', { class: 'nm-form-row' },
				h('label', { class: 'nm-form-label' }, t('Target')),
				h('select', { class: 'nm-select', value: target, 'aria-label': t('Target'),
					onChange: function(e) { setTarget(e.target.value); } },
					h('option', { value: 'all' }, t('All')),
					targets.map(function(tg) { return h('option', { value: tg.id, key: tg.id }, tg.name || tg.id); })))),

		/* 结果区 */
		status === 'querying' ? h(Loading, { text: t('Querying…') }) : null,
		status === 'error' ? h(EmptyState, { kind: 'error', message: t('Query failed') + ' — ' + (error && error.message || ''),
			cta: t('Retry'), onCta: query }) : null,
		status === 'ready' && longNoData ? h(EmptyState, { size: 'lg',
			message: t('No data in this range') + ' — ' + t('History persistence is disabled, so ranges beyond the in-memory buffer have no data.'),
			cta: t('Shorten the time range'), onCta: function() { setRange('1h'); } }) : null,
		status === 'ready' && !longNoData && !rows.length ? h(EmptyState, { message: t('No data in this range') }) : null,

		status === 'ready' && !longNoData && rows.length ? h('div', { style: { display: 'contents' } },
			/* P1 统计速览 6 格 */
			h('div', { class: 'nm-grid' },
				summary(t('Targets'), String(rows.length)),
				summary(t('Avg latency'), latency(avgOf('avg')) + ' ms'),
				summary(t('Packet loss'), percent(avgOf('loss'))),
				summary(t('P95') + '*', latency(avgOf('p95')) + ' ms'),
				summary(t('P99') + '*', latency(avgOf('p99')) + ' ms'),
				summary(t('Availability'), percent(avgOf('success_rate'), 0))),

			/* 统计明细表 */
			h('section', { class: 'nm-tcard nm-history-table-card' },
				h('div', { class: 'nm-table-box nm-table-desktop' },
					h('table', { class: 'nm-table' },
						h('thead', null, h('tr', null,
							h('th', { scope: 'col' }, t('Target')), h('th', { scope: 'col' }, t('Region')),
							h('th', { scope: 'col', class: 'nm-num' }, t('Samples')), h('th', { scope: 'col', class: 'nm-num' }, t('Avg')),
							h('th', { scope: 'col', class: 'nm-num' }, t('Min')), h('th', { scope: 'col', class: 'nm-num' }, t('Max')),
							h('th', { scope: 'col', class: 'nm-num' }, 'P50'), h('th', { scope: 'col', class: 'nm-num' }, 'P95' + '*'),
							h('th', { scope: 'col', class: 'nm-num' }, 'P99' + '*'), h('th', { scope: 'col', class: 'nm-num' }, t('Loss')),
							h('th', { scope: 'col', class: 'nm-num' }, t('Availability'))))),
						h('tbody', null, pageRows.map(function(r) {
							return h('tr', { key: r.id, class: 'nm-row-clickable',
								onClick: function() { props.onCompare && props.onCompare(r.id, range); } },
								h('td', null, h('button', { type: 'button', class: 'nm-btn nm-btn-text',
									onClick: function(e) { e.stopPropagation(); props.onCompare && props.onCompare(r.id, range); } }, r.name || r.id)),
								h('td', null, regionText(r.region)),
								h('td', { class: 'nm-num' }, num(r.samples, 0)),
								h('td', { class: 'nm-num' }, latency(r.avg)),
								h('td', { class: 'nm-num' }, latency(r.min)),
								h('td', { class: 'nm-num' }, latency(r.max)),
								h('td', { class: 'nm-num' }, latency(r.p50)),
											h('td', { class: 'nm-num' }, latency(r.p95), h(EstMark)),
											h('td', { class: 'nm-num' }, latency(r.p99), h(EstMark)),
								h('td', { class: 'nm-num' }, percent(r.loss)),
								h('td', { class: 'nm-num' }, percent(r.success_rate, 0)));
						})))),
				h('div', { class: 'nm-cards-mobile nm-history-cards' }, pageRows.map(function(r) {
					return h('button', { type: 'button', key: r.id, class: 'nm-history-item',
						onClick: function() { props.onCompare && props.onCompare(r.id, range); } },
						h('div', { class: 'nm-history-item-head' },
							h('strong', null, r.name || r.id),
							h('span', { class: 'nm-chip nm-chip-region-' + r.region }, regionText(r.region)),
							h('span', { class: 'nm-history-samples' }, num(r.samples, 0) + ' ' + t('Samples'))),
						h('div', { class: 'nm-target-metrics' },
							h('div', { class: 'nm-metric' }, h('span', null, t('Avg')), h('b', null, latency(r.avg) + ' ms')),
							h('div', { class: 'nm-metric' }, h('span', null, t('P95') + '*'), h('b', null, latency(r.p95), h(EstMark))),
							h('div', { class: 'nm-metric' }, h('span', null, t('Loss')), h('b', null, percent(r.loss))),
							h('div', { class: 'nm-metric' }, h('span', null, t('Availability')), h('b', null, percent(r.success_rate, 0)))),
						h('div', { class: 'nm-history-sub' },
							'P50 ' + latency(r.p50) + ' · ' + t('Min') + ' ' + latency(r.min) + ' · ' + t('Max') + ' ' + latency(r.max) + ' · P99* ' + latency(r.p99)));
				})),
				h('div', { class: 'nm-pager' },
					h('span', { class: 'nm-pager-info' }, t('Total') + ' ' + rows.length + ' · ' + t('Source') + ': ' +
						(result.source === 'persistent' ? t('Persistent history') : t('Memory ring'))),
					h('button', { type: 'button', class: 'nm-btn nm-btn-mini', disabled: page <= 1, onClick: function() { setPage(page - 1); } }, t('Prev')),
					h('span', { class: 'nm-num' }, page + ' / ' + pages),
					h('button', { type: 'button', class: 'nm-btn nm-btn-mini', disabled: page >= pages, onClick: function() { setPage(page + 1); } }, t('Next'))))
			
		 : null,

		h('div', { class: 'nm-chart-note' }, '* ', t('Estimated at the 95th/99th percentile from histogram samples')))
	;
}

function summary(label, value) {
	return h('section', { class: 'nm-tcard' },
		h('div', { class: 'nm-card-title' }, label),
		h('div', { class: 'nm-kpi-value nm-num' }, value));
}

__exports.History = History;
return __exports;
})();
__modules['views/targets.js'] = (function(){
var __exports = {};
/*
 * 视图 ⑥ Targets 目标管理 — 可扫描清单 + 增删改/启停/排序/批量
 * 遵循 Phase 2 §3.6 + §8.3/§8.4/§8.5：
 *   新增/编辑 Dialog 单例（editorOpen）+ TCP 端口联动校验 + 无变更不 apply；
 *   全选三态 + 批量可用性 + 幽灵 id 剪枝；删除 danger confirm（遮罩不关）。
 * 配置写入走现有 saveConfig/addSection/applyChanges（LuCI 原生），不臆造 RPC。
 */

var { h, Fragment, useState, useEffect, useMemo, useRef } = __require('lib/runtime.js');
var { getApi } = __require('lib/adapter.js');
var { regionText, t } = __require('lib/format.js');
var { ConfigPanel, ConfirmDialog, Loading, EmptyState, toast, Dot, Field } = __require('components/primitives.js');
var REGIONS = ['cn', 'overseas', 'other'];
var FAMILIES = ['auto', 'ipv4', 'ipv6', 'both'];

function Targets(props) {
	var hostRef = useRef(null);
	var [targets, setTargets] = useState([]);
	var [loading, setLoading] = useState(true);
	var [q, setQ] = useState('');
	var [selected, setSelected] = useState(new Set());
	var [editorOpen, setEditorOpen] = useState(false);
	var [editing, setEditing] = useState(null);
	var [confirmDel, setConfirmDel] = useState(null);
	var [busy, setBusy] = useState(false);

	function load() {
		var api = getApi();
		setLoading(true);
		Promise.resolve().then(function() { return api.getTargets(); })
			.then(function(d) { var list = (d && d.targets) || []; setTargets(list); pruneGhosts(list); setLoading(false); })
			.catch(function(e) { setLoading(false); toast(t('Refresh failed') + ' — ' + (e.message || ''), 'error'); });
	}
	useEffect(function() { load(); }, []);

	/* 幽灵 id 剪枝：已删除目标的勾选残留会导致三态失真 + 批量整批失败 */
	function pruneGhosts(list) {
		var ids = new Set(list.map(function(x) { return x.id; }));
		setSelected(function(prev) {
			var next = new Set();
			prev.forEach(function(id) { if (ids.has(id)) next.add(id); });
			return next;
		});
	}

	var filtered = useMemo(function() {
		var kw = q.trim().toLowerCase();
		return targets.filter(function(tg) {
			return !kw || [tg.name, tg.host, tg.label].some(function(x) { return String(x || '').toLowerCase().indexOf(kw) >= 0; });
		});
	}, [targets, q]);

	var allOn = filtered.length > 0 && filtered.every(function(tg) { return selected.has(tg.id); });
	var someOn = filtered.some(function(tg) { return selected.has(tg.id); });

	function toggleOne(id) {
		setSelected(function(prev) { var s = new Set(prev); if (s.has(id)) s.delete(id); else s.add(id); return s; });
	}
	function toggleAll() {
		setSelected(function(prev) {
			var s = new Set(prev);
			if (allOn) filtered.forEach(function(tg) { s.delete(tg.id); });
			else filtered.forEach(function(tg) { s.add(tg.id); });
			return s;
		});
	}
	function batch(enabled) {
		var api = getApi();
		if (!selected.size) return;
		setBusy(true);
		Promise.resolve().then(function() { return api.batchTargets(Array.from(selected), enabled); })
			.then(function() { setBusy(false); toast(t('Applied to') + ' ' + selected.size + ' ' + t('targets'), 'success'); load(); })
			.catch(function(e) { setBusy(false); toast(t('Operation failed') + ' — ' + (e.message || ''), 'error'); });
	}
	function move(id, dir) {
		var api = getApi();
		setBusy(true);
		Promise.resolve().then(function() { return api.moveTarget(id, dir); })
			.then(function() { setBusy(false); load(); })
			.catch(function(e) { setBusy(false); toast(e.message || t('Operation failed'), 'error'); });
	}
	function doDelete() {
		var api = getApi();
		var id = confirmDel && confirmDel.id;
		setConfirmDel(null);
		if (!id) return;
		setBusy(true);
		Promise.resolve().then(function() { return api.deleteTarget(id); })
			.then(function() { setBusy(false); toast(t('Deleted'), 'success'); load(); })
			.catch(function(e) { setBusy(false); toast(t('Delete failed') + ' — ' + (e.message || ''), 'error'); });
	}

	return h('div', { class: 'nm-page nm-page-enter', ref: hostRef },
		h('div', { class: 'nm-page-head' },
			h('div', { class: 'nm-page-head-text' },
				h('h2', { class: 'nm-page-title' }, t('Targets')),
				h('p', { class: 'nm-page-sub' }, t('Manage probe targets'))),
			h('div', { class: 'nm-page-actions nm-targets-actions' },
				h('button', { type: 'button', class: 'nm-btn nm-btn-primary', onClick: function() { setEditing(null); setEditorOpen(true); } }, t('Add target')),
				h('div', { class: 'nm-targets-actions-row' },
					h('button', { type: 'button', class: 'nm-btn nm-btn-secondary', disabled: busy || !selected.size, onClick: function() { batch(true); } }, t('Enable selected')),
					h('button', { type: 'button', class: 'nm-btn nm-btn-secondary', disabled: busy || !selected.size, onClick: function() { batch(false); } }, t('Disable selected')),
					h('button', { type: 'button', class: 'nm-btn nm-btn-secondary', onClick: load }, t('Refresh'))),
				h('input', { class: 'nm-input nm-targets-search', style: { maxWidth: '220px' }, placeholder: t('Search'),
					'aria-label': t('Search'), value: q, onInput: function(e) { setQ(e.target.value); } }),
				h('button', { type: 'button', class: 'nm-btn nm-btn-text nm-targets-settings', onClick: props.onSettings }, t('Global settings')))),

		h('section', { class: 'nm-tcard nm-targets-table-card' },
				h('div', { class: 'nm-table-box nm-table-desktop' },
					h('table', { class: 'nm-table' },
						h('thead', null, h('tr', null,
							h('th', { scope: 'col', 'aria-label': t('Select') },
								h('span', { class: 'nm-check' },
									h('input', { type: 'checkbox', 'aria-label': t('Select all'),
										checked: allOn, ref: function(el) { if (el) el.indeterminate = !allOn && someOn; },
										onChange: toggleAll }))),
							h('th', { scope: 'col' }, t('Name')), h('th', { scope: 'col' }, t('Address')),
							h('th', { scope: 'col' }, t('Protocol')), h('th', { scope: 'col' }, t('Region')),
							h('th', { scope: 'col' }, t('Address family')), h('th', { scope: 'col', class: 'nm-num' }, t('Interval')),
							h('th', { scope: 'col', class: 'nm-num' }, t('Timeout')), h('th', { scope: 'col' }, t('Enabled')),
							h('th', { scope: 'col' }, t('Actions'))))),
						h('tbody', null,
							loading ? h('tr', null, h('td', { colspan: 10 }, h(Loading))) :
							!targets.length ? h('tr', null, h('td', { colspan: 10 }, h(EmptyState, { size: 'sm', message: t('No targets configured'),
								cta: t('Add target'), onCta: function() { setEditing(null); setEditorOpen(true); } }))) :
							filtered.map(function(tg, i) {
							return h('tr', { key: tg.id, class: tg.enabled ? '' : 'nm-row-disabled' },
								h('td', null, h('span', { class: 'nm-check' },
									h('input', { type: 'checkbox', 'aria-label': t('Select') + ' ' + (tg.name || tg.id),
										checked: selected.has(tg.id), onChange: function() { toggleOne(tg.id); } }))),
								h('td', null, tg.name || tg.id),
								h('td', { class: 'nm-wrap-anywhere' }, tg.host || '—'),
								h('td', null, tg.proto === 'tcp' ? ('TCP:' + (tg.tcp_port || '—')) : 'ICMP'),
								h('td', null, h('span', { class: 'nm-chip nm-chip-region-' + tg.region }, regionText(tg.region))),
								h('td', null, tg.family === 'both' ? t('Both stacks') : String(tg.family || 'auto')),
								h('td', { class: 'nm-num' }, Number(tg.interval) ? tg.interval + 's' : t('Inherit')),
								h('td', { class: 'nm-num' }, Number(tg.timeout) ? tg.timeout + 's' : t('Inherit')),
								h('td', null, h(Dot, { grade: tg.enabled ? 'excellent' : 'unknown' }), ' ',
									tg.enabled ? t('Enabled') : t('Disabled')),
								h('td', null, h('div', { class: 'nm-btn-row' },
									h('button', { type: 'button', class: 'nm-btn nm-btn-icon', title: t('Edit'), 'aria-label': t('Edit'),
										onClick: function() { setEditing(tg); setEditorOpen(true); } }, pencilSvg()),
									h('button', { type: 'button', class: 'nm-btn nm-btn-icon', title: t('Move up'), 'aria-label': t('Move up'),
										disabled: i === 0 || busy, onClick: function() { move(tg.id, -1); } }, upSvg()),
									h('button', { type: 'button', class: 'nm-btn nm-btn-icon', title: t('Move down'), 'aria-label': t('Move down'),
										disabled: i === filtered.length - 1 || busy, onClick: function() { move(tg.id, 1); } }, downSvg()),
									h('button', { type: 'button', class: 'nm-btn nm-btn-icon', title: t('Delete'), 'aria-label': t('Delete'),
										onClick: function() { setConfirmDel(tg); } }, trashSvg()))));
						})))),
		h('div', { class: 'nm-cards-mobile nm-targets-cards' },
			loading ? h(Loading) :
			!targets.length ? h(EmptyState, { size: 'sm', message: t('No targets configured'),
				cta: t('Add target'), onCta: function() { setEditing(null); setEditorOpen(true); } }) :
			!filtered.length ? h(EmptyState, { size: 'sm', message: t('No matching targets') }) :
			filtered.map(function(tg, i) {
				return h('section', { key: tg.id, class: 'nm-tcard nm-target-item' + (tg.enabled ? '' : ' is-disabled') },
					h('div', { class: 'nm-target-item-head' },
						h('span', { class: 'nm-check' },
							h('input', { type: 'checkbox', 'aria-label': t('Select') + ' ' + (tg.name || tg.id),
								checked: selected.has(tg.id), onChange: function() { toggleOne(tg.id); } })),
						h('div', { class: 'nm-target-item-title' },
							h('div', { class: 'nm-target-name' }, tg.name || tg.id),
							h('div', { class: 'nm-target-host' }, tg.host || '—')),
						h('span', { class: 'nm-chip ' + (tg.enabled ? 'nm-chip-excellent' : 'nm-chip-unknown') },
							h('span', { class: 'nm-chip-sym' }, tg.enabled ? '●' : '○'),
							' ' + t(tg.enabled ? 'Enabled' : 'Disabled'))),
					h('div', { class: 'nm-target-item-meta' },
						h('span', { class: 'nm-meta-pill' }, tg.proto === 'tcp' ? ('TCP:' + (tg.tcp_port || '—')) : 'ICMP'),
						h('span', { class: 'nm-chip nm-chip-region-' + tg.region }, regionText(tg.region)),
						h('span', { class: 'nm-meta-pill' }, tg.family === 'both' ? t('Both stacks') : String(tg.family || 'auto')),
						h('span', { class: 'nm-meta-pill' }, t('Interval') + ' ' + (Number(tg.interval) ? tg.interval + 's' : t('Inherit'))),
						h('span', { class: 'nm-meta-pill' }, t('Timeout') + ' ' + (Number(tg.timeout) ? tg.timeout + 's' : t('Inherit')))),
					h('div', { class: 'nm-target-item-actions' },
						h('button', { type: 'button', class: 'nm-btn nm-btn-icon', title: t('Edit'), 'aria-label': t('Edit'),
							onClick: function() { setEditing(tg); setEditorOpen(true); } }, pencilSvg()),
						h('button', { type: 'button', class: 'nm-btn nm-btn-icon', title: t('Move up'), 'aria-label': t('Move up'),
							disabled: i === 0 || busy, onClick: function() { move(tg.id, -1); } }, upSvg()),
						h('button', { type: 'button', class: 'nm-btn nm-btn-icon', title: t('Move down'), 'aria-label': t('Move down'),
							disabled: i === filtered.length - 1 || busy, onClick: function() { move(tg.id, 1); } }, downSvg()),
						h('button', { type: 'button', class: 'nm-btn nm-btn-icon', title: t('Delete'), 'aria-label': t('Delete'),
							onClick: function() { setConfirmDel(tg); } }, trashSvg())));
			}),
		),
		h('div', { class: 'nm-pager' },
			h('span', { class: 'nm-pager-info' }, t('Total') + ' ' + targets.length + ' ' + t('targets'))),

		/* 新增/编辑弹窗（单例守卫 editorOpen） */
		h(TargetEditor, { open: editorOpen, editing: editing, onClose: function() { setEditorOpen(false); },
			onSaved: function() { setEditorOpen(false); load(); } }),

		/* 删除确认（danger，遮罩不关，副作用只在 onOk） */
		h(ConfirmDialog, { open: !!confirmDel, title: t('Delete') + '?',
			message: confirmDel ? t('Delete this target?') + ' (' + (confirmDel.name || confirmDel.id) + ')' : '',
			okText: t('Delete'), onCancel: function() { setConfirmDel(null); }, onOk: doDelete }),

		h('div', { class: 'nm-chart-note' }, t('Interval / timeout = 0 inherits the global setting.')))
	;
}

/* ---------------------------------------------------------------- 目标编辑器（响应式配置面板） */
var TARGET_DEFAULTS = {
	proto: 'icmp', port: '80', region: 'other', family: 'auto',
	interval: '0', timeout: '0', label: '', remark: '', enabled: true
};
function formOf(ed) {
	ed = ed || {};
	var enabled = (ed.enabled == null) ? true : !(ed.enabled === 0 || ed.enabled === '0' || ed.enabled === false);
	return {
		name: String(ed.name || ''),
		host: String(ed.host || ''),
		proto: ed.proto === 'tcp' ? 'tcp' : 'icmp',
		port: String(ed.tcp_port != null && ed.tcp_port !== '' ? ed.tcp_port : TARGET_DEFAULTS.port),
		region: REGIONS.indexOf(ed.region) >= 0 ? ed.region : TARGET_DEFAULTS.region,
		family: FAMILIES.indexOf(ed.family) >= 0 ? ed.family : TARGET_DEFAULTS.family,
		interval: String(ed.interval || TARGET_DEFAULTS.interval),
		timeout: String(ed.timeout || TARGET_DEFAULTS.timeout),
		label: String(ed.label || TARGET_DEFAULTS.label),
		remark: String(ed.remark || TARGET_DEFAULTS.remark),
		enabled: enabled
	};
}
function sameForm(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
/* 与后端 validHost 同口径：只允许主机名 / IPv4 / IPv6 / 带 zone 的地址字符 */
function validTargetHost(h) {
	if (!h || h.length > 253 || h.charAt(0) === '-') return false;
	return /^[A-Za-z0-9._:%\[\]\-]+$/.test(h);
}
function intInRange(v, min, max) {
	var s = String(v == null ? '' : v).trim();
	if (!/^\d+$/.test(s)) return null;
	var n = parseInt(s, 10);
	return (n >= min && n <= max) ? n : null;
}

function TargetEditor(props) {
	var ed = props.editing || null;
	var [form, setForm] = useState(function() { return formOf(ed); });
	var [err, setErr] = useState({});
	var [submitting, setSubmitting] = useState(false);
	var [askDiscard, setAskDiscard] = useState(false);
	var keepRef = useRef(null);

	/* 编辑对象切换 / 重新打开时重置表单与错误态 */
	useEffect(function() {
		setForm(formOf(props.editing));
		setErr({});
		setAskDiscard(false);
	}, [props.editing && props.editing.id, props.open]);

	var baseline = formOf(ed);
	var dirty = !sameForm(form, baseline);

	/* 用户手动改回与初始值一致时，自动收起「放弃修改」确认条 */
	useEffect(function() {
		if (!dirty && askDiscard) setAskDiscard(false);
	}, [dirty]);

	/* 确认条出现时默认聚焦「继续编辑」，避免误按回车直接丢弃 */
	useEffect(function() {
		if (askDiscard && keepRef.current && keepRef.current.isConnected) {
			try { keepRef.current.focus(); } catch (e) {}
		}
	}, [askDiscard]);

	function setField(k, v) {
		setForm(function(prev) {
			var next = Object.assign({}, prev);
			next[k] = v;
			return next;
		});
	}

	/* 关闭入口统一走这里：有未保存修改先就地二次确认，绝不静默丢弃 */
	function requestClose() {
		if (submitting) return;
		if (dirty) setAskDiscard(true);
		else if (props.onClose) props.onClose();
	}
	function discardAndClose() {
		setAskDiscard(false);
		if (props.onClose) props.onClose();
	}

	function validate() {
		var e = {};
		var name = form.name.trim(), host = form.host.trim();
		if (!name) e.name = t('Name is required');
		else if (name.length > 64) e.name = t('Name is too long');
		if (!host) e.host = t('Address is required');
		else if (!validTargetHost(host)) e.host = t('Invalid host');
		if (form.proto === 'tcp') {
			var p = intInRange(form.port, 1, 65535);
			if (p == null) e.port = t('TCP port must be 1–65535');
		}
		if (intInRange(form.interval, 0, 3600) == null)
			e.interval = t('Interval must be 0–3600 seconds');
		if (intInRange(form.timeout, 0, 30) == null)
			e.timeout = t('Timeout must be 0–30 seconds');
		if (form.label.length > 32) e.label = t('Custom label is too long');
		if (form.remark.length > 128) e.remark = t('Remark is too long');
		return e;
	}

	function save() {
		var e = validate();
		setErr(e);
		if (Object.keys(e).length) return;

		var api = getApi();
		setSubmitting(true);
		setAskDiscard(false);
		var values = {
			name: form.name.trim(),
			host: form.host.trim(),
			proto: form.proto,
			tcp_port: form.proto === 'tcp' ? String(intInRange(form.port, 1, 65535)) : '0',
			region: form.region,
			family: form.family,
			interval: String(intInRange(form.interval, 0, 3600)),
			timeout: String(intInRange(form.timeout, 0, 30)),
			label: form.label.trim(),
			remark: form.remark.trim(),
			enabled: form.enabled ? '1' : '0'
		};

		/* 写入统一走 LuCI 原生 UCI 事务链路：
		 *   编辑 → saveConfig(增量选项) → changed>0 才 applyChanges()
		 *   新增 → addSection('netmonitor','target', values) → applyChanges()
		 * 不再走 update_target 私有 RPC：那条通道自己 commit+reload，
		 * 随后再调 applyChanges 时已无待应用改动，会触发 NO_DATA 报错；
		 * 新增分支此前还误调了 undefined 的 api.addSection 直接失败。 */
		var work;
		Promise.resolve().then(function() {
			if (ed && ed.id) {
				var ops = Object.keys(values).map(function(k) {
					return { sid: ed.id, opt: k, val: values[k] };
				});
				return api.saveConfig(ops).then(function(changed) {
					if (!changed) return { changed: 0 };
					return api.applyChanges().then(function() { return { changed: 1 }; });
				});
			}
			return api.addSection('netmonitor', 'target', values)
				.then(function() { return api.applyChanges(); })
				.then(function() { return { changed: 1 }; });
		}).then(function(res) {
			setSubmitting(false);
			if (res && res.changed === 0) {
				toast(t('No changes'), 'info');
			} else {
				toast(t('Saved'), 'success');
			}
			if (props.onSaved) props.onSaved();
		}).catch(function(ex) {
			setSubmitting(false);
			toast(ex && ex.message ? ex.message : t('Save failed'), 'error');
		});
	}

	return h(ConfigPanel, {
		open: props.open,
		title: props.editing ? t('Edit target') : t('Add target'),
		dirty: dirty,
		onRequestClose: requestClose,
		footer: h('div', { class: 'nm-panel-foot-inner' },
			h('button', { type: 'button', class: 'nm-btn nm-btn-secondary', disabled: submitting, onClick: requestClose }, t('Cancel')),
			h('button', { type: 'button', class: 'nm-btn nm-btn-primary', disabled: submitting, onClick: save },
				submitting ? t('Applying changes…') : t('Save & Apply')))
	},
		askDiscard ? h('div', { class: 'nm-confirm-banner', role: 'alertdialog', 'aria-label': t('Discard unsaved changes?') },
			h('div', { class: 'nm-confirm-text' },
				h('strong', null, t('Discard unsaved changes?')),
				h('span', null, t('Your changes have not been saved.'))),
			h('div', { class: 'nm-btn-row' },
				h('button', { type: 'button', class: 'nm-btn nm-btn-secondary', ref: keepRef,
					onClick: function() { setAskDiscard(false); } }, t('Keep editing')),
				h('button', { type: 'button', class: 'nm-btn nm-btn-danger',
					onClick: discardAndClose }, t('Discard')))) : null,
		h('div', { class: 'nm-form-group' },
			h(Field, { label: t('Name'), error: err.name },
				h('input', { class: 'nm-input', value: form.name, maxLength: 64, 'aria-invalid': err.name ? 'true' : undefined,
					onInput: function(e) { setField('name', e.target.value); } })),
			h(Field, { label: t('Address'), error: err.host },
				h('input', { class: 'nm-input', value: form.host, maxLength: 253, 'aria-invalid': err.host ? 'true' : undefined,
					placeholder: '223.5.5.5 / example.com', autocomplete: 'off', spellcheck: 'false',
					onInput: function(e) { setField('host', e.target.value); } })),
			h(Field, { label: t('Protocol'), hint: t('TCP connect handshake or ICMP echo') },
				h('select', { class: 'nm-select', value: form.proto, onChange: function(e) { setField('proto', e.target.value); } },
					h('option', { value: 'icmp' }, 'ICMP'), h('option', { value: 'tcp' }, 'TCP'))),
			h(Field, { label: t('TCP port'), error: err.port, hint: form.proto === 'icmp' ? t('Not used by ICMP') : '' },
				h('input', { class: 'nm-input', type: 'number', min: 0, max: 65535, value: form.port,
					disabled: form.proto !== 'tcp', 'aria-invalid': err.port ? 'true' : undefined,
					onInput: function(e) { setField('port', e.target.value); } })),
			h(Field, { label: t('Region') },
				h('select', { class: 'nm-select', value: form.region, onChange: function(e) { setField('region', e.target.value); } },
					REGIONS.map(function(r) { return h('option', { value: r, key: r }, regionText(r)); }))),
			h(Field, { label: t('Address family') },
				h('select', { class: 'nm-select', value: form.family, onChange: function(e) { setField('family', e.target.value); } },
					FAMILIES.map(function(f) { return h('option', { value: f, key: f }, f === 'both' ? t('Both stacks') : f); }))),
			h(Field, { label: t('Interval'), error: err.interval, hint: t('Seconds; 0 inherits the global setting') },
				h('input', { class: 'nm-input', type: 'number', min: 0, max: 3600, value: form.interval,
					'aria-invalid': err.interval ? 'true' : undefined,
					onInput: function(e) { setField('interval', e.target.value); } })),
			h(Field, { label: t('Timeout'), error: err.timeout, hint: t('Seconds; 0 inherits the global setting') },
				h('input', { class: 'nm-input', type: 'number', min: 0, max: 30, value: form.timeout,
					'aria-invalid': err.timeout ? 'true' : undefined,
					onInput: function(e) { setField('timeout', e.target.value); } })),
			h(Field, { label: t('Custom label'), error: err.label, hint: t('Optional short note shown next to the target') },
				h('input', { class: 'nm-input', value: form.label, maxLength: 32, 'aria-invalid': err.label ? 'true' : undefined,
					onInput: function(e) { setField('label', e.target.value); } })),
			h(Field, { label: t('Remark'), error: err.remark },
				h('input', { class: 'nm-input', value: form.remark, maxLength: 128, 'aria-invalid': err.remark ? 'true' : undefined,
					onInput: function(e) { setField('remark', e.target.value); } })),
			h(Field, { label: t('Enabled'), hint: t('Disabled targets are skipped by the daemon') },
				h('div', { class: 'nm-switch-row' },
					h('label', { class: 'nm-switch' },
						h('input', { type: 'checkbox', role: 'switch', checked: form.enabled, 'aria-label': t('Enabled'),
							onChange: function(e) { setField('enabled', !!e.target.checked); } }),
						h('span', { class: 'nm-switch-track' }, h('span', { class: 'nm-switch-thumb' }))),
					h('span', { class: 'nm-switch-label' }, form.enabled ? t('Enabled') : t('Disabled'))))
		)
	);
}

/* Field 统一来自 components/primitives.js；本页不得再内联控件工厂（CI 防护断言）。 */

/* 内联 SVG 图标（stroke-width 1.8，currentColor） */
function pencilSvg() { return h('span', { innerHTML: '<svg viewBox="0 0 24 24"><path d="M4 20h4l10-10-4-4L4 16v4z"/><path d="M14 6l4 4"/></svg>' }); }
function upSvg() { return h('span', { innerHTML: '<svg viewBox="0 0 24 24"><path d="M12 19V5M6 11l6-6 6 6"/></svg>' }); }
function downSvg() { return h('span', { innerHTML: '<svg viewBox="0 0 24 24"><path d="M12 5v14M6 13l6 6 6-6"/></svg>' }); }
function trashSvg() { return h('span', { innerHTML: '<svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/></svg>' }); }

__exports.Targets = Targets;
return __exports;
})();
__modules['views/settings.js'] = (function(){
var __exports = {};
/*
 * 视图 ⑦ Settings 设置 — 分组清晰的表单 + dirty 三态
 * 遵循 Phase 2 §3.7 + §8.3/§8.6：
 *   dirty 三态胶囊（clean/dirty/staged）与保存/放弃按钮联动；
 *   保存只暂存（saveConfig，changed=0 不 apply）；放弃复位并 revertConfig；
 *   5 个分组卡；阈值描述写明「严格小于/达到或超过」边界；
 *   服务控制 + 清空历史 danger confirm；离开页面自注销 serviceStatus 轮询。
 * 所有展示文案统一走翻译函数 t()（内部转调 LuCI 的 _()），无硬编码中文；
 * 这里不写 t('示例文案') 之类的示例字面量——po/gen_po.py 会扫描所有 JS
 * 的 t()/_( ) 字面量，注释里的示例会被误收成待翻译条目。
 */

var { h, Fragment, useState, useEffect, useRef } = __require('lib/runtime.js');
var { getApi } = __require('lib/adapter.js');
var { t } = __require('lib/format.js');
var { Dialog, ConfirmDialog, Segmented, Loading, EmptyState, toast, Dot, Field } = __require('components/primitives.js');
var GROUPS = [
	{ key: 'probe', title: 'Probing', icon: 'radar', fields: [
		{ k: 'enabled', label: 'Enable monitoring', type: 'switch' },
		{ k: 'interval', label: 'Probe interval (s)', type: 'int', min: 1, max: 3600, hint: '1–3600' },
		{ k: 'timeout', label: 'Timeout (s)', type: 'int', min: 1, max: 30, hint: '1–30' },
		{ k: 'count', label: 'Packets per probe', type: 'int', min: 1, max: 20 },
		{ k: 'default_proto', label: 'Default protocol', type: 'enum', options: ['icmp', 'tcp'] },
		{ k: 'default_tcp_port', label: 'Default TCP port', type: 'int', min: 1, max: 65535 }
	] },
	{ key: 'retention', title: 'Data retention', icon: 'db', fields: [
		{ k: 'persistence', label: 'Enable history persistence', type: 'switch' },
		{ k: 'history', label: 'History retention', type: 'enum', options: ['1h', '6h', '12h', '24h', '3d', '7d', '30d'] },
		{ k: 'persist_interval', label: 'Persist interval (s)', type: 'int', min: 60, max: 3600 },
		{ k: 'max_points', label: 'Max in-memory points', type: 'int', min: 60, max: 200000 }
	] },
	{ key: 'threshold', title: 'Thresholds', icon: 'gauge', fields: [
		{ k: 'latency_excellent', label: 'Excellent latency below (ms)', type: 'int', min: 1, max: 10000, hint: 'Strictly less than → Excellent' },
		{ k: 'latency_good', label: 'Good latency below (ms)', type: 'int', min: 1, max: 10000, hint: 'Strictly less than → Good' },
		{ k: 'latency_fair', label: 'Fair latency below (ms)', type: 'int', min: 1, max: 10000, hint: 'Strictly less than → Fair' },
		{ k: 'latency_poor', label: 'Poor latency below (ms)', type: 'int', min: 1, max: 10000, hint: 'At or above → Severe' },
		{ k: 'loss_warn', label: 'Packet loss warning (%)', type: 'int', min: 0, max: 100, hint: 'At or above → Warning' },
		{ k: 'loss_critical', label: 'Packet loss critical (%)', type: 'int', min: 0, max: 100, hint: 'At or above → Critical' },
		{ k: 'fail_warn', label: 'Consecutive failures warning', type: 'int', min: 1, max: 100 },
		{ k: 'fail_critical', label: 'Consecutive failures critical', type: 'int', min: 1, max: 1000 }
	] },
	{ key: 'ui', title: 'Interface & logging', icon: 'sliders', fields: [
		{ k: 'ui_refresh', label: 'UI refresh interval (s)', type: 'int', min: 1, max: 60 },
		{ k: 'log_level', label: 'Log level', type: 'enum', options: ['debug', 'info', 'warning', 'error'] },
		{ k: 'address_family', label: 'Default address family', type: 'enum', options: ['auto', 'ipv4', 'ipv6', 'both'] }
	] },
	{ key: 'notify', title: 'Notifications (reserved)', icon: 'bell', reserved: true, fields: [
		{ k: 'notify_enabled', label: 'Enable notifications (reserved)', type: 'switch' },
		{ k: 'notify_url', label: 'Notification URL (reserved)', type: 'text' }
	] }
];

function Settings(props) {
	var hostRef = useRef(null);
	var [cfg, setCfg] = useState(null);
	var [dirty, setDirty] = useState(false);
	var [staged, setStaged] = useState(false);
	var [errors, setErrors] = useState({});
	var [svc, setSvc] = useState({ running: 0 });
	var [confirmClear, setConfirmClear] = useState(false);
	var [busy, setBusy] = useState(false);

	useEffect(function() {
		var api = getApi();
		Promise.resolve().then(function() { return api.getConfig(); })
			.then(function(c) { setCfg(c || {}); })
			.catch(function() { toast(t('Unable to read configuration from backend.') + ' — ubus call luci.netmonitor get_config', 'error'); });
	}, []);

	/* serviceStatus 轮询，具名函数 + 离开页面自注销 */
	useEffect(function() {
		var api = getApi();
		var alive = true, timer = null;
		function poll() {
			if (!alive) return;
			/* 视图被 LuCI 路由卸载（容器直接移出 DOM）时 effect cleanup 不一定触发：
			 * 在这里检测到 isConnected=false 就连 timer 一起清掉，避免全局定时器泄漏。 */
			if (!hostRef.current || !hostRef.current.isConnected) {
				alive = false;
				if (timer) { clearInterval(timer); timer = null; }
				return;
			}
			Promise.resolve().then(function() { return api.serviceStatus(); })
				.then(function(s) { if (alive && s) setSvc(s); }).catch(function() {});
		}
		poll();
		timer = setInterval(poll, Math.max(1, Number(cfg && cfg.ui_refresh) || 2) * 1000);
		return function() { alive = false; if (timer) clearInterval(timer); };
	}, [cfg && cfg.ui_refresh]);

	if (!cfg) return h('div', { class: 'nm-page', ref: hostRef }, h(Loading));

	function setField(k, v, field) {
		var e = Object.assign({}, errors);
		if (field && field.type === 'int') {
			var n = Number(v);
			if (!isFinite(n) || n < field.min || n > field.max) e[k] = t('Invalid value') + ' — ' + field.label + ' [' + field.min + ', ' + field.max + ']';
			else delete e[k];
		}
		setErrors(e);
		setCfg(Object.assign({}, cfg, { [k]: v }));
		setDirty(true);
	}

	/* 保存 = 暂存：changed=0 不触发 apply（§8.3） */
	function save() {
		var api = getApi();
		var ops = [];
		var localErrors = {};
		GROUPS.forEach(function(g) {
			g.fields.forEach(function(f) {
				var v = cfg[f.k];
				if (f.type === 'int') {
					var n = Number(v);
					if (!isFinite(n) || n < f.min || n > f.max) localErrors[f.k] = t('Invalid value') + ' — ' + f.label;
					else ops.push({ sid: 'global', opt: f.k, val: String(n) });
				} else if (f.type === 'switch') ops.push({ sid: 'global', opt: f.k, val: (v === '1' || v === 1 || v === true) ? '1' : '0' });
				else ops.push({ sid: 'global', opt: f.k, val: v == null ? '' : String(v) });
			});
		});
		setErrors(localErrors);
		if (Object.keys(localErrors).length) { toast(t('Please fix the highlighted fields'), 'error'); return; }
		setBusy(true);
		Promise.resolve().then(function() { return api.saveConfig(ops); })
			.then(function(changed) {
				setBusy(false);
				if (changed === 0) { toast(t('No changes to save'), 'info'); setDirty(false); return; }
				setStaged(true); setDirty(false);
				toast(t('Changes staged. Click Save & Apply at the bottom of the page to activate them.'), 'success');
			})
			.catch(function(e) { setBusy(false); toast(e.message || t('Save failed'), 'error'); });
	}

	/* 放弃：revertConfig 撤回会话改动 + 复位表单 */
	function revert() {
		var api = getApi();
		setBusy(true);
		Promise.resolve().then(function() { return api.revertConfig && api.revertConfig('netmonitor'); })
			.then(function() { setBusy(false); setStaged(false); setDirty(false);
				return api.getConfig(); })
			.then(function(c) { if (c) setCfg(c); })
			.catch(function(e) { setBusy(false); toast(e.message || t('Revert failed'), 'error'); });
	}

	function serviceAction(action) {
		var api = getApi();
		setBusy(true);
		var fn = action === 'start' ? api.startService : action === 'stop' ? api.stopService : api.restartService;
		Promise.resolve().then(fn).then(function() { setBusy(false); toast(t('Done'), 'success');
			return api.serviceStatus(); }).then(function(s) { if (s) setSvc(s); })
			.catch(function(e) { setBusy(false); toast(e.message || t('Operation failed'), 'error'); });
	}

	function clearHistory() {
		var api = getApi();
		setConfirmClear(false);
		setBusy(true);
		Promise.resolve().then(function() { return api.clearHistory('all'); })
			.then(function() { setBusy(false); toast(t('History cleared'), 'success'); })
			.catch(function(e) { setBusy(false); toast(e.message || t('Operation failed'), 'error'); });
	}

	var state = staged ? 'staged' : (dirty ? 'dirty' : 'clean');
	return h('div', { class: 'nm-page nm-page-enter', ref: hostRef },
		h('div', { class: 'nm-page-head' },
			h('div', { class: 'nm-page-head-text' },
				h('h2', { class: 'nm-page-title' }, t('Settings')),
				h('p', { class: 'nm-page-sub' }, t('Global configuration and service control'))),
			h('div', { class: 'nm-page-actions' },
				h('span', { class: 'nm-dirty-pill nm-dirty-' + state },
					h(Dot, { grade: state === 'clean' ? 'unknown' : state === 'dirty' ? 'fair' : 'excellent' }),
					t(state === 'clean' ? 'No changes' : state === 'dirty' ? 'Unsaved changes' : 'Changes staged')),
				h('button', { type: 'button', class: 'nm-btn nm-btn-primary', disabled: busy || !dirty, onClick: save }, t('Save')),
				h('button', { type: 'button', class: 'nm-btn nm-btn-secondary', disabled: busy || (!dirty && !staged), onClick: revert }, t('Discard')))),

		/* 服务控制面板 */
		h('section', { class: 'nm-tcard nm-service-card' },
			h('div', { class: 'nm-card-head' },
				h('div', null,
					h('div', { class: 'nm-card-title' }, t('Service')),
					h('div', { class: 'nm-card-value' }, h(Dot, { grade: svc.running ? 'excellent' : 'down', live: !!svc.running }),
						' ' + t(svc.running ? 'Running' : 'Stopped'))),
				h('div', { class: 'nm-btn-row' },
					h('button', { type: 'button', class: 'nm-btn nm-btn-mini', disabled: busy || !!svc.running, onClick: function() { serviceAction('start'); } }, t('Start')),
					h('button', { type: 'button', class: 'nm-btn nm-btn-mini', disabled: busy || !svc.running, onClick: function() { serviceAction('stop'); } }, t('Stop')),
					h('button', { type: 'button', class: 'nm-btn nm-btn-mini', disabled: busy, onClick: function() { serviceAction('restart'); } }, t('Restart')),
					h('button', { type: 'button', class: 'nm-btn nm-btn-mini nm-btn-danger', disabled: busy, onClick: function() { setConfirmClear(true); } }, t('Clear history'))))),

		/* 5 个分组卡 */
		GROUPS.map(function(g) {
			return h('section', { class: 'nm-tcard nm-group-card', key: g.key },
				h('div', { class: 'nm-group-head' },
					h('span', { innerHTML: groupIcon(g.icon), 'aria-hidden': 'true' }),
					h('div', null,
						h('div', { class: 'nm-group-title' }, t(g.title)),
						g.reserved ? h('div', { class: 'nm-group-desc' }, t('Reserved — not active yet')) : null)),
				h('div', { class: 'nm-form-group' }, g.fields.map(function(f) {
					var v = cfg[f.k];
					return h(Field, { label: f.label, hint: f.hint, error: errors[f.k] }, fieldControl(f, v, function(nv) { setField(f.k, nv, f); }, !!errors[f.k]));
				})));
		}),

		h('div', { class: 'nm-chart-note' }, t('Save only stages changes. Use the page-bottom Save & Apply bar to activate them.')),
		h('div', { class: 'nm-page-actions' },
			h('button', { type: 'button', class: 'nm-btn nm-btn-secondary', onClick: props.onManageTargets }, t('Manage targets'))),

		h(ConfirmDialog, { open: confirmClear, title: t('Clear') + '?',
			message: t('Clear all history? This cannot be undone.'), okText: t('Clear'),
			onCancel: function() { setConfirmClear(false); }, onOk: clearHistory })
	);
}

function fieldControl(f, v, onChange, invalid) {
	if (f.type === 'switch') {
		var on = (v === '1' || v === 1 || v === true);
		return h('label', { class: 'nm-switch' + (f.reserved ? ' is-disabled' : '') },
			h('input', { type: 'checkbox', role: 'switch', checked: on, 'aria-label': f.label,
				onChange: function(e) { onChange(e.target.checked ? '1' : '0'); } }),
			h('span', { class: 'nm-switch-track' }, h('span', { class: 'nm-switch-thumb' })));
	}
	if (f.type === 'enum')
		return h('select', { class: 'nm-select', value: v == null ? '' : String(v), 'aria-label': f.label,
			'aria-invalid': invalid ? 'true' : undefined,
			onChange: function(e) { onChange(e.target.value); } },
			f.options.map(function(o) { return h('option', { value: o, key: o }, o); }));
	return h('input', { class: 'nm-input', type: f.type === 'int' ? 'number' : 'text',
		value: v == null ? '' : String(v), min: f.min, max: f.max, 'aria-label': f.label,
		/* 旧代码写成了 `!!arguments.length && false`（恒 false），校验失败时
		 * 输入框永远拿不到 aria-invalid，红色边框与读屏错误提示都失效。 */
		'aria-invalid': invalid ? 'true' : undefined,
		onInput: function(e) { onChange(e.target.value); } });
}

/* Field 统一来自 components/primitives.js；本页不得再内联控件工厂（CI 防护断言）。 */

function groupIcon(kind) {
	var paths = {
		radar: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4"/><path d="M12 12l6-6"/>',
		db: '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/>',
		gauge: '<path d="M4 18a9 9 0 1 1 16 0"/><path d="M12 14l5-5"/>',
		sliders: '<path d="M4 6h16M4 12h16M4 18h16"/><circle cx="9" cy="6" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="8" cy="18" r="2"/>',
		bell: '<path d="M6 9a6 6 0 0 1 12 0c0 7 2 7 2 9H4c0-2 2-2 2-9M10 21h4"/>'
	};
	return '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">' + (paths[kind] || paths.radar) + '</svg>';
}

__exports.Settings = Settings;
return __exports;
})();
__modules['app.entry.js'] = (function(){
var __exports = {};
/*
 * v2 应用入口（预构建单文件 ESM 的源码入口）
 *
 * 职责：
 *   1. 注入现有 api.js 契约（由 LuCI 薄壳在 render 前 provideApi）
 *   2. 注册 7 个视图到路由表，暴露 renderView(name, res, container)
 *   3. 挂载全局 ToastHost
 *
 * 构建（开发期一次性）：
 *   esbuild app.entry.js --bundle --format=esm --target=es2015 --minify --outfile=dist/nm-app.js
 * 产物不 import 任何外部包，设备端零构建。
 */

var { h, render, useImplementation } = __require('lib/runtime.js');
var { provideApi } = __require('lib/adapter.js');
var { ToastHost, toast } = __require('components/primitives.js');
var { Overview } = __require('views/overview.js');
var { Realtime } = __require('views/realtime.js');
var { Charts } = __require('views/charts.js');
var { Regions } = __require('views/regions.js');
var { History } = __require('views/history.js');
var { Targets } = __require('views/targets.js');
var { Settings } = __require('views/settings.js');
/* 若入口注入 Preact（preact + preact/hooks），调用 useImplementation 即可切换到 Preact 渲染；
 * 未注入时内置 micro runtime 直接可用（无构建回退）。 */
function adoptPreact(preact, hooks) { useImplementation(preact, hooks); }

function registerApi(impl) { return provideApi(impl); }

var VIEWS = {
	overview: Overview, realtime: Realtime, charts: Charts,
	regions: Regions, history: History, targets: Targets, settings: Settings
};

/* 视图分发：renderView(name, props, container)
 * props 携带 api、跨视图跳转参数（focus/metric/range/region/target）、
 * refreshSec/interval、各种导航回调。 */
function renderView(name, props, container) {
	var View = VIEWS[name] || Overview;
	var p = props || {};
	var host = h('div', { class: 'nm-root' },
		h(View, p),
		h(ToastHost)
	);
	render(host, container);
	return container;
}

function renderToastHost(container) {
	render(h(ToastHost), container);
}


__exports.adoptPreact = adoptPreact;
__exports.registerApi = registerApi;
__exports.renderView = renderView;
__exports.renderToastHost = renderToastHost;
__exports.Overview = Overview;
__exports.Realtime = Realtime;
__exports.Charts = Charts;
__exports.Regions = Regions;
__exports.History = History;
__exports.Targets = Targets;
__exports.Settings = Settings;
__exports.toast = toast;
return __exports;
})();
var __app = __modules['app.entry.js'];
return Class.extend({__name__:'NetMonitor.nmApp',adoptPreact:__app.adoptPreact,registerApi:__app.registerApi,renderView:__app.renderView,renderToastHost:__app.renderToastHost,Overview:__app.Overview,Realtime:__app.Realtime,Charts:__app.Charts,Regions:__app.Regions,History:__app.History,Targets:__app.Targets,Settings:__app.Settings,toast:__app.toast});
