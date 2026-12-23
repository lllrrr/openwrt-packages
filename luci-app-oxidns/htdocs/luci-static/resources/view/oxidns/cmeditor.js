'use strict';
'require baseclass';

/*
 * Ace Editor 包装器：把普通 <textarea> 换成带行号、折叠、全文查找替换、自动缩进
 * 与 YAML 语法诊断的编辑器。Ctrl+F / Ctrl+H 由 ace/ext/searchbox 接管，检索整份
 * YAML 文档，而不是浏览器原生查找只能覆盖 Ace 虚拟视口已渲染的行。
 *
 * 使用 ace-builds 1.45.2 的 src-min-noconflict 预构建产物随包分发（零构建链、
 * 无外网/CDN 依赖），YAML worker 基于完整 YAML 解析器给出行列级语法错误标注。
 * 前代 CodeMirror 5 包装器解决了固定视口滚动与页面跳动问题，Ace 同样把内容
 * 放进固定高度的滚动容器，滚动只发生在编辑器内部。
 *
 * 兼容既有代码：所有调用点仍然通过 textarea.value 读写内容 —— 这里把编辑器的
 * change 事件回写到 textarea，同时派发 input 事件，因此保存 / 校验 / dirty 判断
 * 都不需要改。加载失败时（资源缺失、老浏览器、SRI 不匹配）自动退回原来的 textarea
 * 行为。
 */

/* 用 LuCI 的 resource 前缀，避免硬编码 /luci-static；老版本 LuCI 回退到常见路径 */
function assetBase() {
	if (typeof L === 'object' && L && typeof L.resource === 'function') {
		var base = L.resource('oxidns-ace');
		if (base)
			return base.replace(/\/*$/, '/');
	}

	return '/luci-static/resources/oxidns-ace/';
}

/* 资源版本：改动 oxidns-ace.css 或随包脚本时递增。manifest.json 保存同一版本与 sha384。 */
var ASSET_VERSION = '20261223b';

var STYLES = [ 'oxidns-ace.css' ];
/* 顺序加载：ace.js 定义全局 ace 与模块系统，后续模式/主题/搜索扩展依赖它 */
var SCRIPTS = [ 'ace.js', 'mode-yaml.js', 'theme-clouds.js', 'theme-clouds_midnight.js', 'ext-searchbox.js' ];

/* 本地计算得到的 sha384；SRI 校验失败时 onerror 会短路并退回 textarea */
var INTEGRITY = {
	'oxidns-ace.css': 'sha384-NcZqVYVtKVKxJC9tZr26rh+zEW45mRXxdUjvzoCu2c7aDz10Xwi1W/fW027dEFjW',
	'ace.js': 'sha384-yFIVH+Hs0mSBfPOms35Mea9z4rgsTORbiDmp261RcsdCJO5UporcOo/Owq7SqrZ8',
	'mode-yaml.js': 'sha384-Dr6jnWfrx6qwjpo3tseuLd1WiQwOEa29k2J5swt4sXFlEXJDCLAvC4ilOIdOjI75',
	'theme-clouds.js': 'sha384-dsiRq/0XczOHvKNVeDLHN/0oe6uorVrTk7a/V1bYhpnBu1oYzreSUaryWtVB8zq/',
	'theme-clouds_midnight.js': 'sha384-ryb4/vEIyubBx8R3tuigESU4tPB9B8/3RqiVwHDrNywl+p1/deQeRUigi4m9weRs',
	'ext-searchbox.js': 'sha384-LRJtdX7s/2zXGXuVjTTV2HRBTxhSnH1RSz7octXy7QHaXSlmCvRe2esC66Ox4l8o'
};

var THEME_LIGHT = 'ace/theme/clouds';
var THEME_DARK = 'ace/theme/clouds_midnight';
var DARK_CLASS = 'oxidns-ace-dark';

var themeWatches = [];
var cleanupObserver = null;

function isAttached(el) {
	return !!(el && document.body && typeof document.body.contains === 'function' && document.body.contains(el));
}

function setDarkClass(node, dark) {
	if (!node)
		return;

	var list = node.classList;

	if (!list) {
		var classes = String(node.className || '').split(/\s+/).filter(function(c) { return c && c !== DARK_CLASS; });
		if (dark)
			classes.push(DARK_CLASS);
		node.className = classes.join(' ');
		return;
	}

	if (typeof list.toggle === 'function') {
		list.toggle(DARK_CLASS, dark);
		/* 老浏览器把第二个参数当真值：用 contains 兜底校正 */
		if (list.contains && list.contains(DARK_CLASS) !== dark) {
			if (dark)
				list.add(DARK_CLASS);
			else
				list.remove(DARK_CLASS);
		}
		return;
	}

	if (dark)
		list.add(DARK_CLASS);
	else
		list.remove(DARK_CLASS);
}

/*
 * 判断当前 LuCI 主题是深色还是浅色。
 *
 * 三条依据，按可靠性排序：
 *   1. <html>/<body> 上的 data-darkmode="true" —— bootstrap 主题的显式信号；
 *   2. 从编辑器自身往上找第一个不透明背景色（有的主题只给容器上色，body 是透明白）；
 *   3. 以上都判不出来就按浅色。
 *
 * 不认具体主题的类名（bootstrap / argon / material 各有一套），换主题也不会误判。
 */
function preferDark(el) {
	if (typeof window === 'undefined' || !window.getComputedStyle)
		return false;

	var attr = function(node) {
		return (node && typeof node.getAttribute === 'function')
			? node.getAttribute('data-darkmode') : null;
	};

	if (attr(document.documentElement) === 'true' || attr(document.body) === 'true')
		return true;

	for (var node = el || document.body; node && node.nodeType === 1; node = node.parentElement) {
		var m = /^rgba?\(([^)]+)\)/.exec(window.getComputedStyle(node).backgroundColor || '');
		if (!m)
			continue;

		var p = m[1].split(',').map(function(v) { return parseFloat(v); });

		/* 完全透明 = 这一层没上色，继续往上 */
		if (p.length >= 4 && p[3] === 0)
			continue;

		return (0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2]) / 255 < 0.5;
	}

	return false;
}

function disposeThemeWatch(watch) {
	if (!watch)
		return;

	var idx = themeWatches.indexOf(watch);
	if (idx >= 0)
		themeWatches.splice(idx, 1);

	try {
		if (watch.observer)
			watch.observer.disconnect();
	} catch (e) {}

	try {
		if (watch.mq) {
			if (typeof watch.mq.removeEventListener === 'function')
				watch.mq.removeEventListener('change', watch.onChange);
			else if (typeof watch.mq.removeListener === 'function')
				watch.mq.removeListener('change', watch.onChange);
		}
	} catch (e) {}

	watch.observer = null;
	watch.mq = null;
	watch.onChange = null;
	watch.el = null;
	watch.editor = null;
}

function stopDetachedWatchers() {
	themeWatches.slice().forEach(function(watch) {
		if (!isAttached(watch.el))
			disposeThemeWatch(watch);
	});
}

function ensureCleanupObserver() {
	if (cleanupObserver || typeof MutationObserver !== 'function')
		return;

	var vp = document.getElementById('view');
	if (!vp)
		return;

	cleanupObserver = new MutationObserver(stopDetachedWatchers);
	cleanupObserver.observe(vp, { childList: true, subtree: false });
}

/*
 * 主题可能在编辑器挂载之后才被切换（bootstrap 的深色按钮就是运行时改
 * <html data-darkmode>，不刷新页面），所以挂载时判一次、之后持续跟随。
 * 返回的 watch 对象在视图卸载时必须 dispose()，否则 Observer 会泄漏。
 */
function watchTheme(editor, el) {
	var apply = function() {
		if (!editor || !editor.setTheme || !editor.container)
			return;

		var dark = preferDark(el);
		setDarkClass(editor.container, dark);
		editor.setTheme(dark ? THEME_DARK : THEME_LIGHT);
	};

	var watch = { editor: editor, el: el, observer: null, mq: null, onChange: apply };

	apply();
	themeWatches.push(watch);
	ensureCleanupObserver();

	if (typeof MutationObserver === 'function') {
		watch.observer = new MutationObserver(apply);
		var opts = { attributes: true, attributeFilter: [ 'data-darkmode', 'class', 'style' ] };

		if (document.documentElement)
			watch.observer.observe(document.documentElement, opts);
		if (document.body)
			watch.observer.observe(document.body, opts);
	}

	if (typeof window.matchMedia === 'function') {
		watch.mq = window.matchMedia('(prefers-color-scheme: dark)');

		if (typeof watch.mq.addEventListener === 'function')
			watch.mq.addEventListener('change', apply);
		else if (typeof watch.mq.addListener === 'function')
			watch.mq.addListener('change', apply);
	}

	return watch;
}

return baseclass.extend({
	_promise: null,

	/* 资源只注入一次；返回 Promise<boolean> 表示 Ace 是否可用 */
	load: function() {
		if (this._promise)
			return this._promise;

		if (typeof document === 'undefined') {
			this._promise = Promise.resolve(false);
			return this._promise;
		}

		var base = assetBase();

		STYLES.forEach(function(name) {
			var link = document.createElement('link');
			link.rel = 'stylesheet';
			link.href = base + name + '?v=' + ASSET_VERSION;
			if (INTEGRITY[name]) {
				link.integrity = INTEGRITY[name];
				link.crossOrigin = 'anonymous';
			}
			document.head.appendChild(link);
		});

		this._promise = SCRIPTS.reduce(function(chain, name) {
			return chain.then(function(ok) {
				if (!ok)
					return false;

				return new Promise(function(resolve) {
					var script = document.createElement('script');
					script.src = base + name + '?v=' + ASSET_VERSION;
					if (INTEGRITY[name]) {
						script.integrity = INTEGRITY[name];
						script.crossOrigin = 'anonymous';
					}
					script.onload = function() { resolve(true); };
					script.onerror = function() { resolve(false); };
					document.head.appendChild(script);
				});
			});
		}, Promise.resolve(true)).then(function(ok) {
			if (!ok || typeof ace === 'undefined' || !ace || typeof ace.edit !== 'function')
				return false;

			/* worker-yaml.js 由 Ace 以 Worker 方式按需加载：同源静态资源，
			   带版本查询参数避免升级后沿用旧缓存。 */
			if (ace.config && typeof ace.config.setModuleUrl === 'function') {
				ace.config.set('basePath', base);
				ace.config.set('loadWorkerFromBlob', false);
				ace.config.setModuleUrl('ace/mode/yaml_worker',
					base + 'worker-yaml.js?v=' + ASSET_VERSION);
			}

			return true;
		});

		return this._promise;
	},

	/* 视口高度固定：页面不滚，只有编辑器内部滚 */
	defaultHeight: function() {
		var vh = (typeof window !== 'undefined' && window.innerHeight) ? window.innerHeight : 0;
		var px = vh ? Math.round(vh * 0.62) : 480;

		return Math.max(320, Math.min(560, px)) + 'px';
	},

	attach: function(textarea, opts) {
		if (!textarea || typeof ace === 'undefined' || !ace || typeof ace.edit !== 'function')
			return null;

		if (textarea._cmeditor)
			return textarea._cmeditor;

		opts = opts || {};
		var height = opts.height || this.defaultHeight();

		var host = document.createElement('div');
		host.className = 'oxidns-ace-host';
		host.style.width = '100%';
		host.style.height = height;
		if (!textarea.parentNode)
			return null;

		textarea.style.display = 'none';
		textarea.parentNode.insertBefore(host, textarea.nextSibling);

		var editor = ace.edit(host);
		editor.setOptions({
			mode: 'ace/mode/yaml',
			theme: THEME_LIGHT,
			fontSize: '12.5px',
			lineHeight: '24px',
			useSoftTabs: true,
			tabSize: 2,
			wrap: true,
			indentedSoftWrap: false,
			displayIndentGuides: true,
			highlightActiveLine: true,
			highlightGutterLine: true,
			showFoldWidgets: true,
			showPrintMargin: false,
			showLineNumbers: true,
			vScrollbarAlwaysVisible: false,
			hScrollbarAlwaysVisible: false,
			scrollPastEnd: 0,
			enableBasicAutocompletion: false,
			enableLiveAutocompletion: false
		});
		editor.session.setMode('ace/mode/yaml');
		editor.setValue(String(textarea.value === null || textarea.value === undefined ? '' : textarea.value), -1);

		/* 挂载 Ace 全文搜索栏并接管 Ctrl+F / Ctrl+H：搜索范围是整份 YAML
		   文档（editor.getValue()），不受虚拟视口当前可见行限制。 */
		try {
			if (typeof ace.require === 'function') {
				var searchExt = ace.require('ace/ext/searchbox');
				if (searchExt && typeof searchExt.SearchBox === 'function')
					editor._oxidnsSearchBox = new searchExt.SearchBox(editor, false);
			}
		} catch (e) {}

		editor._oxidnsThemeWatch = watchTheme(editor, textarea.parentElement || document.body);

		/* change -> 回写 textarea + 派发 input，既有逻辑零改动 */
		editor.on('change', function() {
			textarea.value = editor.getValue();

			if (typeof Event === 'function')
				textarea.dispatchEvent(new Event('input'));
		});

		textarea._cmeditor = editor;

		return editor;
	},

	/* 视图卸载时调用：断开 Observer / matchMedia 监听并恢复 textarea */
	detach: function(textarea) {
		if (!textarea)
			return;

		var editor = textarea._cmeditor;

		if (editor) {
			if (editor._oxidnsThemeWatch)
				disposeThemeWatch(editor._oxidnsThemeWatch);

			editor._oxidnsSearchBox = null;

			try {
				if (typeof editor.destroy === 'function')
					editor.destroy();
			} catch (e) {}

			var host = editor.container;
			if (host && host.parentNode)
				host.parentNode.removeChild(host);

			delete textarea._cmeditor;
		}

		textarea.style.display = '';
		stopDetachedWatchers();
	},

	/*
	 * ace.edit 必须量到已挂载的尺寸，而 view 渲染出的节点要等 LuCI
	 * 插进文档后才在 DOM 里，所以这里轮询等待挂载（最多 6 秒），然后挂编辑器。
	 */
	defer: function(textarea, opts) {
		var self = this;
		var tries = 0;

		var tick = function() {
			if (typeof document === 'undefined')
				return;

			if (isAttached(textarea)) {
				self.attach(textarea, opts);
				return;
			}

			/* 最多等 6 秒，视图卸载时由调用方通过 detach() 主动清理 */
			if (++tries < 120)
				setTimeout(tick, 50);
		};

		setTimeout(tick, 0);
	},

	getValue: function(textarea) {
		if (textarea && textarea._cmeditor)
			return textarea._cmeditor.getValue();

		return textarea ? String(textarea.value === null || textarea.value === undefined ? '' : textarea.value) : '';
	},

	setValue: function(textarea, value) {
		if (!textarea)
			return;

		var text = (value === null || value === undefined) ? '' : String(value);

		if (textarea._cmeditor)
			textarea._cmeditor.setValue(text, -1);

		textarea.value = text;
	}
});
