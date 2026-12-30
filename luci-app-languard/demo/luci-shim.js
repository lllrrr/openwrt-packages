/*
 * Lightweight LuCI runtime shim for running luci-theme-zora as a pure-static
 * Cloudflare Pages interactive demo with zero changes to router UI modules.
 */
(function () {
	'use strict';

	window.__ZORA_CORE = true;
	window.__ZORA_DEMO = true;

	/* ---- Translation helper ---- */
	window._ = function (s) { return s == null ? '' : String(s); };

	/* ---- DOM builder E(tag, attrs, children) matching LuCI semantics ---- */
	var SVG_TAGS = { svg: 1, path: 1, circle: 1, rect: 1, line: 1, polyline: 1, polygon: 1, g: 1, defs: 1, lineargradient: 1, radialgradient: 1, stop: 1, clippath: 1, text: 1, tspan: 1, ellipse: 1, use: 1 };

	function appendChildren(el, children) {
		if (children == null || children === false) return;
		if (Array.isArray(children)) {
			for (var i = 0; i < children.length; i++) appendChildren(el, children[i]);
			return;
		}
		if (children && typeof children === 'object' && children.nodeType) {
			el.appendChild(children);
			return;
		}
		var s = String(children);
		if (s.charAt(0) === '<' || /<[a-zA-Z!/][^>]*>/.test(s)) {
			var tpl = document.createElement('template');
			tpl.innerHTML = s;
			el.appendChild(tpl.content);
			return;
		}
		el.appendChild(document.createTextNode(s));
	}

	window.E = function (tag, attrs, children) {
		if (Array.isArray(attrs) || (attrs && attrs.nodeType) || typeof attrs === 'string' || typeof attrs === 'number') {
			children = attrs;
			attrs = null;
		}
		var isSvg = !!(tag && SVG_TAGS[String(tag).toLowerCase()]);
		var el = isSvg
			? document.createElementNS('http://www.w3.org/2000/svg', tag)
			: document.createElement(tag || 'div');
		if (attrs && typeof attrs === 'object') {
			var keys = Object.keys(attrs);
			for (var i = 0; i < keys.length; i++) {
				var k = keys[i], v = attrs[k];
				if (v === undefined || v === null || v === false) continue;
				if (typeof v === 'function') {
					el.addEventListener(k, v);
				} else if (k === 'style' && typeof v === 'object') {
					Object.assign(el.style, v);
				} else if (k === 'class') {
					if (isSvg) el.setAttribute('class', String(v));
					else el.className = String(v);
				} else if (k === 'value' && !isSvg && 'value' in el) {
					el.value = String(v);
				} else if (k === 'checked' && !isSvg && 'checked' in el) {
					el.checked = !!v;
				} else if (v === true) {
					el.setAttribute(k, k === 'disabled' || k === 'hidden' || k === 'readonly' || k === 'checked' || k === 'selected' ? '' : 'true');
				} else {
					el.setAttribute(k, String(v));
				}
			}
		}
		appendChildren(el, children);
		return el;
	};

	/* ---- Tiny class/baseclass inheritance matching LuCI ---- */
	function Class() {}
	Class.extend = function (proto) {
		var Parent = this;
		function Sub() {
			if (this && typeof this.__init__ === 'function') {
				return this.__init__.apply(this, arguments);
			}
		}
		Sub.prototype = Object.create(Parent.prototype);
		Sub.prototype.constructor = Sub;
		Sub.extend = Class.extend;
		Sub.instantiate = function (args) {
			var inst = Object.create(Sub.prototype);
			if (typeof inst.__init__ === 'function') inst.__init__.apply(inst, args || []);
			return inst;
		};
		Sub.singleton = function (props) {
			var obj = Object.create(Sub.prototype);
			if (props) Object.assign(obj, props);
			if (typeof obj.__init__ === 'function') obj.__init__();
			return obj;
		};
		Sub.prototype.super = function (methodName, args) {
			var fn = Parent.prototype[methodName];
			return typeof fn === 'function' ? fn.apply(this, args || []) : undefined;
		};
		if (proto && typeof proto === 'object') Object.assign(Sub.prototype, proto);
		return Sub;
	};

	/* ---- Built-in virtual modules ---- */
	var _pollTasks = [];
	var _pollRunning = false;
	var _pollTimer = null;
	var _pollTick = 0;

	var pollMod = {
		add: function (fn, interval) {
			if (typeof fn !== 'function') return;
			var sec = Math.max(1, Number(interval) || 1);
			for (var i = 0; i < _pollTasks.length; i++) {
				if (_pollTasks[i].fn === fn) { _pollTasks[i].interval = sec; return; }
			}
			_pollTasks.push({ fn: fn, interval: sec });
			if (!_pollRunning) this.start();
		},
		remove: function (fn) {
			_pollTasks = _pollTasks.filter(function (t) { return t.fn !== fn; });
		},
		start: function () {
			if (_pollRunning) return;
			_pollRunning = true;
			_pollTimer = setInterval(function () {
				_pollTick++;
				for (var i = 0; i < _pollTasks.length; i++) {
					var t = _pollTasks[i];
					if (_pollTick % t.interval === 0) {
						try { t.fn(); } catch (e) { console.warn('[demo poll]', e); }
					}
				}
			}, 1000);
		},
		stop: function () {
			_pollRunning = false;
			if (_pollTimer) { clearInterval(_pollTimer); _pollTimer = null; }
		},
		active: function () { return _pollRunning; }
	};

	var _uciData = {
		luci: {
			main: {
				lang: 'zh_cn',
				mediaurlbase: '/luci-static/zora'
			}
		}
	};
	var uciMod = {
		load: function () { return Promise.resolve(); },
		get: function (cfg, sec, opt) {
			var c = _uciData[cfg];
			if (!c) return null;
			var s = c[sec];
			if (!s) return null;
			return opt === undefined ? s : (s[opt] !== undefined ? s[opt] : null);
		},
		set: function (cfg, sec, opt, val) {
			if (!_uciData[cfg]) _uciData[cfg] = {};
			if (!_uciData[cfg][sec]) _uciData[cfg][sec] = {};
			_uciData[cfg][sec][opt] = val;
		},
		sections: function () { return []; },
		save: function () { return Promise.resolve(); },
		apply: function () { return Promise.resolve(); },
		changes: function () { return {}; }
	};

	var uiMod = {
		addNotification: function (_title, content, _kind) {
			var msg = (content && content.textContent) ? content.textContent : String(content || '');
			console.info('[Zora Demo]', msg);
		},
		showModal: function (title, body) {
			var ov = document.getElementById('modal_overlay');
			if (!ov) {
				ov = E('div', { id: 'modal_overlay' });
				document.body.appendChild(ov);
			}
			ov.innerHTML = '';
			ov.appendChild(E('div', { 'class': 'modal', role: 'dialog', 'aria-modal': 'true' }, [
				E('h4', {}, title || ''),
				body || ''
			]));
			document.body.classList.add('modal-overlay-active');
			return ov;
		},
		hideModal: function () {
			document.body.classList.remove('modal-overlay-active');
			var ov = document.getElementById('modal_overlay');
			if (ov && ov.parentNode) ov.parentNode.removeChild(ov);
		},
		createHandlerFn: function (ctx, fn) {
			return function () { return fn.apply(ctx, arguments); };
		},
		menu: {
			load: function () {
				return Promise.resolve({
					title: 'Root',
					children: {
						admin: {
							title: 'Administration',
							order: 1,
							children: {
								zora: { title: 'Zora', order: 1 },
								status: {
									title: 'Status', order: 10,
									children: {
										overview: { title: 'Overview', order: 1 },
										iptables: { title: 'Firewall', order: 2 },
										routes: { title: 'Routes', order: 3 }
									}
								},
								system: {
									title: 'System', order: 20,
									children: {
										system: { title: 'System', order: 1 },
										admin: { title: 'Administration', order: 2 }
									}
								},
								network: {
									title: 'Network', order: 30,
									children: {
										network: { title: 'Interfaces', order: 1 },
										firewall: { title: 'Firewall', order: 2 },
										dhcp: { title: 'DHCP and DNS', order: 3 }
									}
								},
								logout: { title: 'Log out', order: 99 }
							}
						}
					}
				});
			},
			getChildren: function (node) {
				if (!node || !node.children) return [];
				return Object.keys(node.children).map(function (k) {
					return Object.assign({ name: k }, node.children[k]);
				}).sort(function (a, b) { return (a.order || 999) - (b.order || 999); });
			}
		}
	};

	var rpcMod = {
		declare: function (opts) {
			var method = opts && opts.method;
			var paramNames = (opts && Array.isArray(opts.params)) ? opts.params : [];
			return function () {
				var params = {};
				for (var i = 0; i < paramNames.length; i++) {
					if (arguments[i] !== undefined) params[paramNames[i]] = arguments[i];
				}
				if (typeof window.__ZORA_DEMO_RPC__ === 'function') {
					try {
						var res = window.__ZORA_DEMO_RPC__(method, params);
						return Promise.resolve(res);
					} catch (e) {
						return Promise.reject(e);
					}
				}
				return Promise.resolve({ success: true });
			};
		}
	};

	/* ---- Module loader matching LuCI 'require ...' syntax ---- */
	var _modules = {
		baseclass: Class.extend({}),
		view: Class.extend({
			load: function () { return Promise.resolve(); },
			render: function () { return document.createElement('div'); },
			handleSave: null,
			handleSaveApply: null,
			handleReset: null
		}),
		poll: pollMod,
		ui: uiMod,
		uci: uciMod,
		rpc: rpcMod
	};
	/* baseclass.extend returns a constructor; wrap so require('baseclass') behaves like LuCI */
	_modules.baseclass = Class;

	var _pendingLoads = {};

	function moduleUrl(name) {
		return '/luci-static/resources/' + name.replace(/\./g, '/') + '.js';
	}

	function parseModuleSource(src) {
		var deps = [];
		var re = /^\s*'require\s+([A-Za-z0-9_.\-/]+)(?:\s+as\s+([A-Za-z0-9_$]+))?'\s*;/gm;
		var m;
		var stripped = src.replace(re, function (_all, dep, alias) {
			deps.push({ dep: dep, alias: alias || dep.split(/[./]/).pop() });
			return '';
		});
		return { deps: deps, code: stripped };
	}

	function loadModule(name) {
		if (_modules[name]) return Promise.resolve(_modules[name]);
		if (_pendingLoads[name]) return _pendingLoads[name];
		var url = moduleUrl(name);
		var p = fetch(url).then(function (res) {
			if (!res.ok) throw new Error('Failed to load module ' + name + ' (' + res.status + ')');
			return res.text();
		}).then(function (src) {
			var parsed = parseModuleSource(src);
			return Promise.all(parsed.deps.map(function (d) {
				return loadModule(d.dep).then(function (mod) { return { alias: d.alias, mod: mod }; });
			})).then(function (resolved) {
				var argNames = ['L', 'E', '_'].concat(resolved.map(function (r) { return r.alias; }));
				var argVals = [window.L, window.E, window._].concat(resolved.map(function (r) { return r.mod; }));
				var wrapped = '"use strict";\n' + parsed.code;
				var fn;
				try {
					fn = Function.apply(null, argNames.concat([wrapped]));
				} catch (e) {
					console.error('[demo loader] Syntax error in', name, e);
					throw e;
				}
				var exported = fn.apply(window, argVals);
				/* Convert view/baseclass classes to singleton instances where LuCI expects it */
				if (name === 'menu-zora' && exported && typeof exported.extend === 'function' && typeof exported.load !== 'function') {
					exported = exported.singleton ? exported.singleton() : new exported();
				} else if (exported && typeof exported === 'function' && name.indexOf('view.') !== 0 && name !== 'baseclass') {
					try { exported = new exported(); } catch (_e) {}
				}
				_modules[name] = exported;
				return exported;
			});
		});
		_pendingLoads[name] = p;
		return p;
	}

	/* ---- Global window.L namespace ---- */
	window.L = {
		env: {
			requestpath: ['admin', 'zora'],
			dispatchpath: ['admin', 'zora'],
			lang: 'zh_cn',
			sessionid: 'demo-session',
			mediaurlbase: '/luci-static/zora',
			resource: '/luci-static/resources'
		},
		Class: Class,
		ui: uiMod,
		dom: {
			content: function (node, content) {
				if (!node) return;
				while (node.firstChild) node.removeChild(node.firstChild);
				appendChildren(node, content);
			},
			parent: function (node, selector) {
				return (node && node.closest) ? node.closest(selector) : null;
			}
		},
		url: function () {
			var parts = Array.prototype.slice.call(arguments).filter(Boolean).join('/');
			if (parts === 'admin/zora') return '#dashboard';
			return '#demo-' + parts.replace(/\//g, '-');
		},
		resource: function (path) {
			return '/luci-static/resources/' + String(path || '').replace(/^\/+/, '');
		},
		require: function (name) {
			return loadModule(name);
		},
		resolveDefault: function (p, def) {
			return Promise.resolve(p).then(function (v) { return v !== undefined && v !== null ? v : def; }, function () { return def; });
		},
		bind: function (fn, ctx) {
			var args = Array.prototype.slice.call(arguments, 2);
			return function () { return fn.apply(ctx, args.concat(Array.prototype.slice.call(arguments))); };
		},
		hasViewPermission: function () { return true; },
		hasSystemFeature: function () { return true; }
	};
})();
