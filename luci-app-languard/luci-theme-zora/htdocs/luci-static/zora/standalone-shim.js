/*
 * Zora Standalone Panel Runtime Shim & Multi-Router Connection Manager (:9530 API).
 * Reuses 100% of luci-theme-zora UI modules with zero LuCI backend dependencies.
 */
(function () {
	'use strict';

	window.__ZORA_CORE = true;

	var NODES_KEY = 'zora_standalone_nodes';
	var ACTIVE_KEY = 'zora_standalone_active';
	var SVG_TAGS = { svg: 1, path: 1, circle: 1, rect: 1, line: 1, polyline: 1, polygon: 1, g: 1, defs: 1, lineargradient: 1, radialgradient: 1, stop: 1, clippath: 1, text: 1, tspan: 1, ellipse: 1, use: 1 };

	function isEn() {
		return !!(document.documentElement && document.documentElement.getAttribute('data-zora-lang') === 'en');
	}
	function S(zh, en) { return isEn() ? en : zh; }
	function esc(v) {
		return String(v == null ? '' : v)
			.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
			.replace(/"/g, '&quot;').replace(/'/g, '&#39;');
	}

	/* ---- 1. LuCI Core Helpers: _, E(), L.Class ---- */
	window._ = function (s) { return s == null ? '' : String(s); };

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
		el.appendChild(document.createTextNode(String(children)));
	}

	window.E = function (tag, attrs, children) {
		if (Array.isArray(tag)) {
			var frag = document.createDocumentFragment();
			appendChildren(frag, tag);
			return frag;
		}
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
					el.setAttribute(k, (k === 'disabled' || k === 'hidden' || k === 'readonly' || k === 'checked' || k === 'selected') ? '' : 'true');
				} else {
					el.setAttribute(k, String(v));
				}
			}
		}
		appendChildren(el, children);
		return el;
	};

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
			if (props && typeof props === 'object') {
				if (Object.getOwnPropertyDescriptors) Object.defineProperties(obj, Object.getOwnPropertyDescriptors(props));
				else Object.assign(obj, props);
			}
			if (typeof obj.__init__ === 'function') obj.__init__();
			return obj;
		};
		Sub.prototype.super = function (methodName, args) {
			var fn = Parent.prototype[methodName];
			return typeof fn === 'function' ? fn.apply(this, args || []) : undefined;
		};
		if (proto && typeof proto === 'object') {
			if (Object.getOwnPropertyDescriptors) Object.defineProperties(Sub.prototype, Object.getOwnPropertyDescriptors(proto));
			else Object.assign(Sub.prototype, proto);
		}
		return Sub;
	};

	/* ---- 2. Multi-Router Node Persistence ---- */
	function normalizeEndpoint(raw) {
		var s = String(raw || '').trim().replace(/\/+$/, '');
		if (!s) return '';
		if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
		try {
			var u = new URL(s);
			if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
			return u.origin + u.pathname.replace(/\/+$/, '');
		} catch (e) {
			return '';
		}
	}

	function endpointHost(ep) {
		try { return new URL(ep).host; } catch (e) { return String(ep || ''); }
	}

	function defaultEndpoint() {
		try {
			var proto = String((window.location && window.location.protocol) || '').toLowerCase();
			if ((proto === 'http:' || proto === 'https:') && window.location.origin) {
				return String(window.location.origin).replace(/\/+$/, '');
			}
		} catch (e) {}
		return 'http://192.168.1.1:9530';
	}

	function loadNodes() {
		try {
			var raw = localStorage.getItem(NODES_KEY);
			var parsed = raw ? JSON.parse(raw) : [];
			if (!Array.isArray(parsed)) return [];
			return parsed.filter(function (n) {
				return n && typeof n === 'object' && typeof n.id === 'string' && n.id && typeof n.endpoint === 'string' && n.endpoint;
			}).map(function (n) {
				return {
					id: String(n.id),
					name: String(n.name || endpointHost(n.endpoint) || 'Router'),
					endpoint: normalizeEndpoint(n.endpoint) || String(n.endpoint).replace(/\/+$/, ''),
					token: String(n.token || '')
				};
			});
		} catch (e) {
			return [];
		}
	}

	function saveNodes(nodes) {
		try { localStorage.setItem(NODES_KEY, JSON.stringify(nodes)); } catch (e) {}
	}

	function getActiveId() {
		try { return String(localStorage.getItem(ACTIVE_KEY) || ''); } catch (e) { return ''; }
	}

	function setActiveId(id) {
		try {
			if (id) localStorage.setItem(ACTIVE_KEY, String(id));
			else localStorage.removeItem(ACTIVE_KEY);
		} catch (e) {}
	}

	function getActiveNode() {
		var nodes = loadNodes();
		if (!nodes.length) return null;
		var aid = getActiveId();
		for (var i = 0; i < nodes.length; i++) {
			if (nodes[i].id === aid) return nodes[i];
		}
		return nodes[0];
	}

	function genNodeId() {
		return 'node_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
	}

	/* ---- 3. Live :9530 HTTP RPC, Upload & Backup Download ---- */
	var _booted = false;
	var _booting = false;
	var _authBannerShownFor = '';
	var _modalEl = null;
	var _backdropEl = null;
	var _editingId = null;
	var _discoveredHost = '';

	function triggerAuthModal(msg) {
		var node = getActiveNode();
		var key = (node ? (node.id + ':' + node.token) : 'none');
		syncTopbarConnection(node, 'error');
		if (_authBannerShownFor === key && _backdropEl && _backdropEl.classList.contains('is-open')) return;
		_authBannerShownFor = key;
		openConnectModal({
			authError: msg || S('认证失败 (HTTP 401)，请检查 Bearer Token 是否有效', 'Authentication failed (HTTP 401). Check your Bearer token.'),
			editId: node ? node.id : null
		});
	}

	function parseJsonSafe(resp) {
		return resp.text().then(function (txt) {
			if (!txt || !txt.trim()) return {};
			try { return JSON.parse(txt); } catch (e) { return { error: txt.slice(0, 180) }; }
		});
	}

	function rpcFetch(method, params) {
		var node = getActiveNode();
		if (!node || !node.endpoint || !node.token) {
			triggerAuthModal(S('请先配置路由器端点与 Bearer Token', 'Configure a router endpoint and Bearer token first.'));
			return Promise.reject(new Error(S('未连接到路由器', 'No active router connection')));
		}
		var url = node.endpoint + '/api/v1/rpc/' + encodeURIComponent(method);
		return fetch(url, {
			method: 'POST',
			headers: {
				'Authorization': 'Bearer ' + node.token,
				'Content-Type': 'application/json'
			},
			body: JSON.stringify(params || {}),
			credentials: 'omit'
		}).then(function (resp) {
			if (resp.status === 401) {
				return parseJsonSafe(resp).then(function (doc) {
					var m = (doc && doc.error) || S('令牌无效或已过期 (HTTP 401)', 'Invalid or expired Bearer token (HTTP 401)');
					triggerAuthModal(m);
					throw new Error(m);
				});
			}
			if (resp.status === 403) {
				return parseJsonSafe(resp).then(function (doc) {
					var raw = String((doc && doc.error) || '');
					var m = /readonly/i.test(raw)
						? S('只读令牌无权执行写操作 (HTTP 403)', 'Read-only token cannot invoke write operations (HTTP 403)')
						: (raw || S('当前令牌权限不足 (HTTP 403)', 'Permission denied (HTTP 403)'));
					throw new Error(m);
				});
			}
			if (resp.status === 429) {
				var ra = resp.headers && resp.headers.get ? resp.headers.get('Retry-After') : '';
				var rm = S('认证失败次数过多，请稍后重试', 'Too many failed auth attempts, retry later') + (ra ? (' (' + ra + 's)') : '');
				throw new Error(rm);
			}
			if (!resp.ok) {
				return parseJsonSafe(resp).then(function (doc) {
					throw new Error((doc && doc.error) || ('RPC ' + method + ' failed (HTTP ' + resp.status + ')'));
				});
			}
			return parseJsonSafe(resp);
		});
	}

	function uploadFile(kind, name, file) {
		var node = getActiveNode();
		if (!node || !node.endpoint || !node.token) {
			return Promise.reject(new Error(S('未连接到路由器', 'No active router connection')));
		}
		var safeKind = encodeURIComponent(String(kind || 'feed'));
		var safeName = encodeURIComponent(String(name || 'upload.bin'));
		var url = node.endpoint + '/api/v1/upload/' + safeKind + '?name=' + safeName;
		return fetch(url, {
			method: 'POST',
			headers: {
				'Authorization': 'Bearer ' + node.token,
				'Content-Type': 'application/octet-stream'
			},
			body: file,
			credentials: 'omit'
		}).then(function (resp) {
			if (resp.status === 401) {
				triggerAuthModal(S('上传认证失败 (HTTP 401)，请检查令牌', 'Upload unauthorized (HTTP 401). Check your token.'));
				throw new Error(S('认证失败 (HTTP 401)', 'Unauthorized (HTTP 401)'));
			}
			if (resp.status === 403) {
				throw new Error(S('上传需要管理员令牌 (HTTP 403)', 'Admin token required for file upload (HTTP 403)'));
			}
			return parseJsonSafe(resp).then(function (doc) {
				if (!resp.ok) throw new Error((doc && doc.error) || S('文件上传失败 (HTTP ' + resp.status + ')', 'Upload failed (HTTP ' + resp.status + ')'));
				return doc;
			});
		});
	}

	function downloadBackup(file) {
		var node = getActiveNode();
		if (!node || !node.endpoint || !node.token) {
			return Promise.reject(new Error(S('未连接到路由器', 'No active router connection')));
		}
		var fname = String(file || '').replace(/^.*[\\/]/, '').trim();
		if (!fname) return Promise.reject(new Error(S('缺少备份文件名', 'Missing backup filename')));
		var url = node.endpoint + '/api/v1/backup/download/' + encodeURIComponent(fname);
		return fetch(url, {
			method: 'GET',
			headers: { 'Authorization': 'Bearer ' + node.token },
			credentials: 'omit'
		}).then(function (resp) {
			if (resp.status === 401) {
				triggerAuthModal(S('下载认证失败 (HTTP 401)，请检查令牌', 'Download unauthorized (HTTP 401). Check your token.'));
				throw new Error(S('认证失败 (HTTP 401)', 'Unauthorized (HTTP 401)'));
			}
			if (resp.status === 403) {
				throw new Error(S('下载快照需要管理员令牌 (HTTP 403)', 'Admin token required to download backups (HTTP 403)'));
			}
			if (!resp.ok) {
				return parseJsonSafe(resp).then(function (doc) {
					throw new Error((doc && doc.error) || S('快照下载失败 (HTTP ' + resp.status + ')', 'Backup download failed (HTTP ' + resp.status + ')'));
				});
			}
			return resp.blob();
		}).then(function (blob) {
			var burl = URL.createObjectURL(blob);
			var a = document.createElement('a');
			a.href = burl;
			a.download = fname;
			document.body.appendChild(a);
			a.click();
			document.body.removeChild(a);
			setTimeout(function () { try { URL.revokeObjectURL(burl); } catch (e) {} }, 1500);
			return { ok: true, file: fname, bytes: blob.size };
		});
	}

	function tokenFetch(pathSuffix, method, body) {
		var node = getActiveNode();
		if (!node || !node.endpoint || !node.token) {
			return Promise.reject(new Error(S('未连接到路由器', 'No active router connection')));
		}
		var headers = { 'Authorization': 'Bearer ' + node.token };
		var opts = { method: method, headers: headers, credentials: 'omit' };
		if (body !== undefined) {
			headers['Content-Type'] = 'application/json';
			opts.body = JSON.stringify(body);
		}
		return fetch(node.endpoint + '/api/v1/tokens' + (pathSuffix || ''), opts).then(function (resp) {
			if (resp.status === 401) {
				return parseJsonSafe(resp).then(function (doc) {
					var m = (doc && doc.error) || S('令牌无效或已过期 (HTTP 401)', 'Invalid or expired Bearer token (HTTP 401)');
					triggerAuthModal(m);
					throw new Error(m);
				});
			}
			if (resp.status === 403) {
				return parseJsonSafe(resp).then(function (doc) {
					throw new Error((doc && doc.error) || S('管理 API 令牌需要管理员令牌 (HTTP 403)', 'Admin token required to manage API tokens (HTTP 403)'));
				});
			}
			return parseJsonSafe(resp).then(function (doc) {
				if (!resp.ok) throw new Error((doc && doc.error) || S('API 令牌请求失败 (HTTP ' + resp.status + ')', 'Token request failed (HTTP ' + resp.status + ')'));
				return doc;
			});
		});
	}

	function listTokens() {
		return tokenFetch('', 'GET');
	}

	function createToken(payload) {
		return tokenFetch('', 'POST', payload || {});
	}

	function revokeToken(id) {
		var tid = String(id || '').trim();
		if (!tid) return Promise.reject(new Error(S('缺少令牌 ID', 'Missing token ID')));
		return tokenFetch('/' + encodeURIComponent(tid), 'DELETE');
	}

	/* ---- 4. Virtual LuCI Core Modules ---- */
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
						try { t.fn(); } catch (e) { console.warn('[zora-standalone poll]', e); }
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

	function currentUciLang() {
		var lp = (document.documentElement && document.documentElement.getAttribute('data-zora-lang-pref')) || 'auto';
		if (lp === 'en') return 'en';
		if (lp === 'zh') return 'zh_cn';
		return 'auto';
	}

	var uciMod = {
		load: function () { return Promise.resolve(); },
		get: function (cfg, sec, opt) {
			if (cfg === 'luci' && sec === 'main') {
				if (opt === 'lang') return currentUciLang();
				if (opt === 'mediaurlbase') return '/luci-static/zora';
			}
			return '';
		},
		set: function () {},
		sections: function () { return []; },
		changes: function () { return {}; },
		save: function () {
			return Promise.reject(new Error(S('独立面板模式 — LuCI 主题切换仅在 OpenWrt LuCI 内可用', 'Standalone mode — LuCI theme switch is only available inside OpenWrt LuCI')));
		},
		apply: function () {
			return Promise.reject(new Error(S('独立面板模式 — LuCI 主题切换仅在 OpenWrt LuCI 内可用', 'Standalone mode — LuCI theme switch is only available inside OpenWrt LuCI')));
		}
	};

	var uiMod = {
		addNotification: function (_title, content, kind) {
			var msg = (content && content.textContent) ? content.textContent : String(content || '');
			if (window.ZoraShell && typeof window.ZoraShell.showToast === 'function') {
				window.ZoraShell.showToast(msg, kind === 'error' ? 'danger' : 'info');
			} else {
				console.info('[Zora Standalone]', msg);
			}
		},
		showModal: function (title, body) {
			var ov = document.getElementById('modal_overlay');
			if (!ov) { ov = E('div', { id: 'modal_overlay' }); document.body.appendChild(ov); }
			ov.innerHTML = '';
			ov.appendChild(E('div', { 'class': 'modal', role: 'dialog', 'aria-modal': 'true' }, [E('h4', {}, title || ''), body || '']));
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
								zora: { title: 'Zora', order: 1, action: { type: 'view', path: 'zora/overview' } }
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
			var fn = function () {
				var payload = {};
				for (var i = 0; i < paramNames.length; i++) {
					if (arguments[i] !== undefined) payload[paramNames[i]] = arguments[i];
				}
				return rpcFetch(method, payload);
			};
			fn._spec = opts;
			return fn;
		}
	};

	/* ---- 5. Module Loader ('require foo.bar [as alias]') ---- */
	var _modules = {
		baseclass: Class,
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
	var _pendingLoads = {};

	function moduleUrl(name) {
		return '/luci-static/resources/' + String(name).replace(/\./g, '/') + '.js';
	}

	function isSameOriginEndpoint(ep) {
		try {
			return !!(window.location && window.location.origin && new URL(ep).origin === window.location.origin);
		} catch (e) {
			return false;
		}
	}

	function fetchModuleSource(name) {
		var localUrl = moduleUrl(name);
		var modMatch = String(name || '').match(/^zora\.modules\.([A-Za-z0-9_-]+)$/);
		if (modMatch) {
			var stem = modMatch[1];
			var node = getActiveNode();
			if (node && node.endpoint && node.token && !isSameOriginEndpoint(node.endpoint)) {
				var remoteUrl = node.endpoint + '/api/v1/modules/' + encodeURIComponent(stem) + '/luci/' + encodeURIComponent(stem + '.js');
				return fetch(remoteUrl, {
					method: 'GET',
					headers: { 'Authorization': 'Bearer ' + node.token },
					credentials: 'omit'
				}).then(function (res) {
					if (res.ok) return res.text();
					if (res.status === 404) {
						return fetch(localUrl).then(function (localRes) {
							if (!localRes.ok) throw new Error('Failed to load module ' + name + ' (HTTP ' + localRes.status + ')');
							return localRes.text();
						});
					}
					throw new Error('Failed to load remote module ' + name + ' (HTTP ' + res.status + ')');
				}, function () {
					return fetch(localUrl).then(function (localRes) {
						if (!localRes.ok) throw new Error('Failed to load module ' + name + ' (HTTP ' + localRes.status + ')');
						return localRes.text();
					});
				});
			}
		}
		return fetch(localUrl).then(function (res) {
			if (!res.ok) throw new Error('Failed to load module ' + name + ' (HTTP ' + res.status + ')');
			return res.text();
		});
	}

	function parseModuleSource(src) {
		var deps = [];
		var re = /^\s*['"]require\s+([A-Za-z0-9_.\-/]+)(?:\s+as\s+([A-Za-z0-9_$]+))?['"]\s*;?/gm;
		var stripped = src.replace(re, function (_all, dep, alias) {
			var fallbackAlias = dep.split(/[./]/).pop().replace(/-/g, '_');
			deps.push({ dep: dep, alias: alias || fallbackAlias });
			return '';
		});
		return { deps: deps, code: stripped };
	}

	function loadModule(name) {
		if (_modules[name]) return Promise.resolve(_modules[name]);
		if (_pendingLoads[name]) return _pendingLoads[name];
		var p = fetchModuleSource(name).then(function (src) {
			var parsed = parseModuleSource(src);
			return Promise.all(parsed.deps.map(function (d) {
				return loadModule(d.dep).then(function (mod) { return { alias: d.alias, mod: mod }; });
			})).then(function (resolved) {
				var argNames = ['L', 'E', '_'].concat(resolved.map(function (r) { return r.alias; }));
				var argVals = [window.L, window.E, window._].concat(resolved.map(function (r) { return r.mod; }));
				var fn = Function.apply(null, argNames.concat(['"use strict";\n' + parsed.code]));
				var exported = fn.apply(window, argVals);
				if (name === 'menu-zora' && exported && typeof exported.extend === 'function' && typeof exported.load !== 'function') {
					exported = exported.singleton ? exported.singleton() : new exported();
				} else if (exported && typeof exported === 'function' && name.indexOf('view.') !== 0 && name !== 'baseclass') {
					try { exported = new exported(); } catch (e) {}
				}
				_modules[name] = exported;
				delete _pendingLoads[name];
				return exported;
			});
		}).catch(function (err) {
			delete _pendingLoads[name];
			throw err;
		});
		_pendingLoads[name] = p;
		return p;
	}

	window.L = {
		env: {
			requestpath: ['admin', 'zora'],
			dispatchpath: ['admin', 'zora'],
			lang: 'auto',
			sessionid: '',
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
			var base = (window.location && window.location.pathname) || '/zora-panel.html';
			if (parts === 'admin/zora') return base;
			if (parts.indexOf('admin/system') === 0) return base + '#settings:system';
			if (parts.indexOf('admin/network') === 0) return base + '#settings:guard';
			return base + '#dashboard';
		},
		resource: function (path) {
			return '/luci-static/resources/' + String(path || '').replace(/^\/+/, '');
		},
		require: function (name) { return loadModule(name); },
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

	window.__ZORA_STANDALONE = {
		active: true,
		getNode: getActiveNode,
		getNodes: loadNodes,
		openConnectModal: openConnectModal,
		upload: uploadFile,
		downloadBackup: downloadBackup,
		listTokens: listTokens,
		createToken: createToken,
		revokeToken: revokeToken
	};

	/* ---- 6. Topbar & WS Configuration ---- */
	function configureWsForNode(node) {
		var ep = normalizeEndpoint(node && node.endpoint);
		var tok = String((node && node.token) || '').trim();
		var pageProto = String((window.location && window.location.protocol) || 'http:').toLowerCase();
		var isHttpsEp = /^https:\/\//i.test(ep);
		if (!ep || !tok || (pageProto === 'https:' && !isHttpsEp)) {
			window.__ZORA_WS_URL = '';
			window.__ZORA_WS_TOKEN = '';
			window.__ZORA_WS_USE_TICKET = false;
			window.__ZORA_WS_TICKET_ENDPOINT = '';
			return;
		}
		var wsOrigin = ep.replace(/^http/i, 'ws');
		window.__ZORA_WS_URL = wsOrigin + '/api/v1/ws';
		window.__ZORA_WS_TOKEN = tok;
		window.__ZORA_WS_USE_TICKET = true;
		window.__ZORA_WS_TICKET_ENDPOINT = ep + '/api/v1/ws-ticket';
	}

	function syncTopbarConnection(node, state) {
		var btn = document.getElementById('zora-btn-conn');
		var lbl = document.getElementById('zora-sa-conn-lbl');
		var dot = document.getElementById('zora-sa-conn-dot');
		var hostPill = document.getElementById('zora-host-pill');
		var footerMode = document.getElementById('zora-footer-mode');
		var footerEp = document.getElementById('zora-footer-ep');
		var footerSep = document.getElementById('zora-footer-ep-sep');
		var st = state || (node ? 'connected' : 'idle');

		if (footerMode) footerMode.textContent = S('独立面板', 'Standalone Panel');
		if (btn) {
			btn.classList.toggle('is-connected', st === 'connected');
			btn.classList.toggle('is-error', st === 'error');
			var tip = node
				? (node.name + ' · ' + node.endpoint + ' — ' + S('点击切换或管理路由器', 'Click to switch or manage routers'))
				: S('连接路由器 (:9530 API)', 'Connect to a router (:9530 API)');
			btn.title = tip;
			btn.setAttribute('aria-label', tip);
		}
		if (dot) {
			dot.classList.toggle('is-ok', st === 'connected');
			dot.classList.toggle('is-err', st === 'error');
		}
		if (lbl) lbl.textContent = node ? node.name : S('连接路由器', 'Connect');
		var displayHost = _discoveredHost || (node ? node.name : 'Zora');
		if (hostPill) hostPill.textContent = displayHost;
		if (node) document.title = displayHost + ' · Zora';
		if (footerEp && footerSep) {
			if (node) {
				footerEp.textContent = endpointHost(node.endpoint);
				footerEp.hidden = false;
				footerSep.hidden = false;
			} else {
				footerEp.hidden = true;
				footerSep.hidden = true;
			}
		}
	}

	/* ---- 7. Clash/Zashboard-Style Connection & Multi-Router Modal ---- */
	function testNodeConnection(rawEndpoint, rawToken) {
		var ep = normalizeEndpoint(rawEndpoint);
		var tok = String(rawToken || '').trim();
		if (!ep) return Promise.reject(new Error(S('请输入有效的 http:// 或 https:// API 端点', 'Enter a valid http:// or https:// API endpoint')));
		if (!tok) return Promise.reject(new Error(S('请输入 Bearer Token', 'Enter a Bearer token')));
		var pageProto = String((window.location && window.location.protocol) || 'http:').toLowerCase();
		if (pageProto === 'https:' && /^http:\/\//i.test(ep)) {
			return Promise.reject(new Error(S('当前为 HTTPS 页面，无法连接明文 HTTP 端点（浏览器混合内容限制）', 'HTTPS page cannot connect to an http:// endpoint (mixed content blocked)')));
		}
		var t0 = Date.now();
		return fetch(ep + '/api/v1/health', { method: 'GET', credentials: 'omit' }).then(function (r) {
			if (!r.ok) throw new Error(S('健康检查失败 (HTTP ' + r.status + ')', 'Health check failed (HTTP ' + r.status + ')'));
			return parseJsonSafe(r);
		}).then(function (health) {
			return fetch(ep + '/api/v1/rpc/capabilities', {
				method: 'POST',
				headers: { 'Authorization': 'Bearer ' + tok, 'Content-Type': 'application/json' },
				body: '{}',
				credentials: 'omit'
			}).then(function (r) {
				if (r.status === 401) throw new Error(S('Bearer Token 无效或已过期 (HTTP 401)', 'Invalid or expired Bearer token (HTTP 401)'));
				if (r.status === 429) throw new Error(S('认证失败次数过多，已触发限流 (HTTP 429)', 'Rate limited after failed auth attempts (HTTP 429)'));
				if (!r.ok) throw new Error(S('capabilities 校验失败 (HTTP ' + r.status + ')', 'Capabilities check failed (HTTP ' + r.status + ')'));
				return parseJsonSafe(r);
			}).then(function (caps) {
				var sysP = fetch(ep + '/api/v1/rpc/syshealth', {
					method: 'POST',
					headers: { 'Authorization': 'Bearer ' + tok, 'Content-Type': 'application/json' },
					body: '{}',
					credentials: 'omit'
				}).then(function (r) { return r.ok ? parseJsonSafe(r) : {}; }).catch(function () { return {}; });
				var scopeP = fetch(ep + '/api/v1/backup/download/_scope_probe', {
					method: 'GET',
					headers: { 'Authorization': 'Bearer ' + tok },
					credentials: 'omit'
				}).then(function (r) {
					if (r.status === 403) return 'readonly';
					if (r.status === 400) return 'admin';
					return '';
				}).catch(function () { return ''; });
				return Promise.all([sysP, scopeP]).then(function (extra) {
					var sys = extra[0] || {};
					var host = String(sys.hostname || (sys.gateway && sys.gateway.hostname) || '').trim();
					var ver = String((health && health.version) || (caps && caps.version) || '').trim();
					var scope = extra[1] || '';
					return {
						ok: true,
						endpoint: ep,
						service: (health && health.service) || 'zorad',
						version: ver,
						hostname: host,
						scope: scope,
						proxyLabel: (caps && caps.proxy_label) || '',
						rttMs: Math.max(1, Date.now() - t0)
					};
				});
			});
		});
	}

	function closeConnectModal() {
		if (!_booted) return;
		if (_backdropEl) _backdropEl.classList.remove('is-open');
		if (_modalEl) _modalEl.classList.remove('is-open');
		document.body.classList.remove('zora-overlay-lock');
	}

	function ensureModalDom() {
		if (_backdropEl && _modalEl) return;
		_backdropEl = E('div', { id: 'zora-sa-backdrop', 'class': 'zora-sa-backdrop' });
		_modalEl = E('div', {
			id: 'zora-sa-modal',
			'class': 'zora-sa-modal glass-overlay-panel',
			role: 'dialog',
			'aria-modal': 'true',
			'aria-labelledby': 'zora-sa-title'
		});
		_backdropEl.appendChild(_modalEl);
		_backdropEl.addEventListener('click', function (ev) {
			if (ev.target === _backdropEl) closeConnectModal();
		});
		document.addEventListener('keydown', function (ev) {
			if (ev.key === 'Escape' && _backdropEl && _backdropEl.classList.contains('is-open')) {
				closeConnectModal();
			}
		});
		document.body.appendChild(_backdropEl);
	}

	function renderConnectModal(opts) {
		ensureModalDom();
		var o = opts || {};
		var nodes = loadNodes();
		var active = getActiveNode();
		var editing = null;
		if (o.editId) {
			for (var i = 0; i < nodes.length; i++) if (nodes[i].id === o.editId) { editing = nodes[i]; break; }
		}
		_editingId = editing ? editing.id : null;

		var initName = editing ? editing.name : '';
		var initEp = editing ? editing.endpoint : (nodes.length ? '' : defaultEndpoint());
		var initTok = editing ? editing.token : '';
		var authErr = String(o.authError || '').trim();

		var nodesHtml = '';
		if (nodes.length) {
			nodesHtml = '<div class="zora-sa-section">' +
				'<div class="zora-sa-sec-head">' +
					'<span class="zora-sa-sec-lbl">' + esc(S('已保存的路由器', 'Saved Routers')) + ' (' + nodes.length + ')</span>' +
					(_editingId ? '<button type="button" class="btn-ghost is-xs" id="zora-sa-new-btn">+ ' + esc(S('新增节点', 'New Router')) + '</button>' : '') +
				'</div>' +
				'<div class="zora-sa-list">' +
				nodes.map(function (n) {
					var isAct = !!(active && active.id === n.id);
					return '<div class="zora-sa-node' + (isAct ? ' is-active' : '') + '">' +
						'<span class="zora-sa-dot' + (isAct ? ' is-ok' : '') + '" aria-hidden="true"></span>' +
						'<div class="zora-sa-node-meta">' +
							'<div class="zora-sa-node-name">' + esc(n.name) + (isAct ? ' <span class="badge-pill is-ok">' + esc(S('当前', 'Active')) + '</span>' : '') + '</div>' +
							'<div class="zora-sa-node-ep mono">' + esc(n.endpoint) + '</div>' +
						'</div>' +
						'<div class="zora-sa-node-acts">' +
							(!isAct ? '<button type="button" class="btn-tactile is-xs" data-sa-switch="' + esc(n.id) + '">' + esc(S('切换', 'Switch')) + '</button>' : '') +
							'<button type="button" class="btn-ghost is-xs" data-sa-edit="' + esc(n.id) + '">' + esc(S('编辑', 'Edit')) + '</button>' +
							'<button type="button" class="btn-ghost is-xs is-danger-txt" data-sa-del="' + esc(n.id) + '">' + esc(S('删除', 'Delete')) + '</button>' +
						'</div>' +
					'</div>';
				}).join('') +
				'</div></div>';
		}

		var formTitle = _editingId
			? S('编辑路由器节点', 'Edit Router Endpoint')
			: (nodes.length ? S('添加新路由器', 'Add Router Endpoint') : S('连接到 Zora 路由器', 'Connect to Zora Router'));

		_modalEl.innerHTML =
			'<div class="zora-sa-head">' +
				'<div class="zora-sa-brand-row">' +
					'<img src="/luci-static/zora/logo.svg" width="26" height="26" alt="Zora" class="zora-brand-logo">' +
					'<div>' +
						'<h2 class="zora-sa-title" id="zora-sa-title">' + esc(S('连接管理', 'Connection Manager')) + '</h2>' +
						'<div class="zora-sa-sub">' + esc(S('Zora 独立控制面板 · :9530 Bearer API', 'Zora Standalone Panel · :9530 Bearer API')) + '</div>' +
					'</div>' +
				'</div>' +
				(_booted ? '<button type="button" class="btn-ghost is-sm" id="zora-sa-close">' + esc(S('关闭', 'Close')) + '</button>' : '') +
			'</div>' +
			(authErr ? '<div class="zora-sa-banner is-error" id="zora-sa-banner" role="alert">' + esc(authErr) + '</div>' : '<div class="zora-sa-banner" id="zora-sa-banner" hidden role="alert"></div>') +
			nodesHtml +
			'<form class="zora-sa-form" id="zora-sa-form" autocomplete="off">' +
				'<div class="zora-sa-sec-lbl">' + esc(formTitle) + '</div>' +
				'<div class="zora-sa-field">' +
					'<label class="zora-sa-lbl" for="zora-sa-name">' + esc(S('路由器名称', 'Router Name')) + '</label>' +
					'<input type="text" class="zora-input" id="zora-sa-name" value="' + esc(initName) + '" placeholder="' + esc(S('例如：主路由 / Main Router', 'e.g. Main Router')) + '">' +
				'</div>' +
				'<div class="zora-sa-field">' +
					'<label class="zora-sa-lbl" for="zora-sa-endpoint">' + esc(S('API 端点 URL', 'API Endpoint URL')) + '</label>' +
					'<input type="url" class="zora-input mono" id="zora-sa-endpoint" value="' + esc(initEp) + '" placeholder="http://192.168.1.1:9530" required>' +
				'</div>' +
				'<div class="zora-sa-field">' +
					'<label class="zora-sa-lbl" for="zora-sa-token">' + esc(S('Bearer 令牌 (Token)', 'Bearer Token')) + '</label>' +
					'<div class="zora-sa-tok-wrap">' +
						'<input type="password" class="zora-input mono" id="zora-sa-token" value="' + esc(initTok) + '" placeholder="zora_tok_..." autocomplete="off" spellcheck="false" required>' +
						'<button type="button" class="btn-ghost is-sm zora-sa-eye" id="zora-sa-eye" aria-label="' + esc(S('显示或隐藏令牌', 'Show or hide token')) + '">' + esc(S('显示', 'Show')) + '</button>' +
					'</div>' +
				'</div>' +
				'<div class="zora-sa-test-res" id="zora-sa-test-res" hidden></div>' +
				'<div class="zora-sa-actions">' +
					'<button type="button" class="btn-tactile" id="zora-sa-test">' + esc(S('测试连接', 'Test Connection')) + '</button>' +
					'<button type="submit" class="btn-tactile is-primary" id="zora-sa-connect">' + esc(_editingId ? S('保存并连接', 'Save & Connect') : S('连接', 'Connect')) + '</button>' +
				'</div>' +
			'</form>' +
			'<div class="zora-sa-tip">' +
				esc(S('安全提示：Admin 令牌拥有完整控制与配置读写权限；Read-Only 令牌仅用于只读监控大屏。令牌保存在当前浏览器 localStorage 中。',
					'Security tip: Admin tokens grant full control; Read-Only tokens enable safe monitoring wallboards. Tokens are stored in this browser\'s localStorage.')) +
			'</div>';

		var closeBtn = _modalEl.querySelector('#zora-sa-close');
		if (closeBtn) closeBtn.addEventListener('click', closeConnectModal);

		var newBtn = _modalEl.querySelector('#zora-sa-new-btn');
		if (newBtn) newBtn.addEventListener('click', function () { renderConnectModal({}); });

		var eyeBtn = _modalEl.querySelector('#zora-sa-eye');
		var tokInp = _modalEl.querySelector('#zora-sa-token');
		if (eyeBtn && tokInp) {
			eyeBtn.addEventListener('click', function () {
				var reveal = tokInp.type === 'password';
				tokInp.type = reveal ? 'text' : 'password';
				eyeBtn.textContent = reveal ? S('隐藏', 'Hide') : S('显示', 'Show');
			});
		}

		_modalEl.querySelectorAll('[data-sa-switch]').forEach(function (btn) {
			btn.addEventListener('click', function () {
				var tid = btn.getAttribute('data-sa-switch');
				if (!tid) return;
				setActiveId(tid);
				window.location.reload();
			});
		});

		_modalEl.querySelectorAll('[data-sa-edit]').forEach(function (btn) {
			btn.addEventListener('click', function () {
				renderConnectModal({ editId: btn.getAttribute('data-sa-edit') });
			});
		});

		_modalEl.querySelectorAll('[data-sa-del]').forEach(function (btn) {
			btn.addEventListener('click', function () {
				var did = btn.getAttribute('data-sa-del');
				var cur = loadNodes();
				var next = cur.filter(function (n) { return n.id !== did; });
				saveNodes(next);
				var wasActive = (getActiveId() === did);
				if (wasActive) {
					setActiveId(next.length ? next[0].id : '');
					if (_booted && next.length) { window.location.reload(); return; }
				}
				syncTopbarConnection(getActiveNode(), next.length ? 'connected' : 'idle');
				renderConnectModal({});
			});
		});

		var nameInp = _modalEl.querySelector('#zora-sa-name');
		var epInp = _modalEl.querySelector('#zora-sa-endpoint');
		var testBtn = _modalEl.querySelector('#zora-sa-test');
		var connBtn = _modalEl.querySelector('#zora-sa-connect');
		var testResEl = _modalEl.querySelector('#zora-sa-test-res');
		var formEl = _modalEl.querySelector('#zora-sa-form');

		function showTestResult(ok, text) {
			if (!testResEl) return;
			testResEl.hidden = false;
			testResEl.className = 'zora-sa-test-res ' + (ok ? 'is-ok' : 'is-err');
			testResEl.textContent = text;
		}

		function formatProbeSummary(info) {
			var parts = [];
			parts.push(info.hostname || info.service || 'zorad');
			if (info.version) parts.push('v' + info.version);
			if (info.scope === 'admin') parts.push('Admin');
			else if (info.scope === 'readonly') parts.push(S('只读 (Read-Only)', 'Read-Only'));
			if (info.proxyLabel) parts.push(info.proxyLabel);
			parts.push(info.rttMs + 'ms');
			return '✓ ' + parts.join(' · ');
		}

		if (testBtn) {
			testBtn.addEventListener('click', function () {
				testBtn.disabled = true;
				showTestResult(true, S('正在检测端点与令牌…', 'Testing endpoint and token...'));
				testNodeConnection(epInp ? epInp.value : '', tokInp ? tokInp.value : '').then(function (info) {
					if (nameInp && !nameInp.value.trim() && info.hostname) nameInp.value = info.hostname;
					showTestResult(true, formatProbeSummary(info));
				}).catch(function (err) {
					showTestResult(false, '✗ ' + ((err && err.message) || S('连接测试失败', 'Connection test failed')));
				}).finally(function () { testBtn.disabled = false; });
			});
		}

		if (formEl) {
			formEl.addEventListener('submit', function (ev) {
				ev.preventDefault();
				var ep = normalizeEndpoint(epInp ? epInp.value : '');
				var tok = String((tokInp ? tokInp.value : '') || '').trim();
				if (!ep || !tok) {
					showTestResult(false, '✗ ' + S('请填写有效的 API 端点与 Bearer Token', 'Enter a valid API endpoint and Bearer token'));
					return;
				}
				if (connBtn) connBtn.disabled = true;
				if (testBtn) testBtn.disabled = true;
				showTestResult(true, S('正在验证并连接…', 'Verifying and connecting...'));
				testNodeConnection(ep, tok).then(function (info) {
					var finalName = String((nameInp ? nameInp.value : '') || '').trim() || info.hostname || endpointHost(ep);
					if (info.hostname) _discoveredHost = info.hostname;
					var list = loadNodes();
					var savedId = _editingId;
					if (savedId) {
						var updated = false;
						for (var j = 0; j < list.length; j++) {
							if (list[j].id === savedId) {
								list[j] = { id: savedId, name: finalName, endpoint: info.endpoint, token: tok };
								updated = true;
								break;
							}
						}
						if (!updated) list.push({ id: savedId, name: finalName, endpoint: info.endpoint, token: tok });
					} else {
						savedId = genNodeId();
						list.push({ id: savedId, name: finalName, endpoint: info.endpoint, token: tok });
					}
					saveNodes(list);
					setActiveId(savedId);
					_authBannerShownFor = '';
					var chosen = getActiveNode();
					if (_booted) {
						window.location.reload();
						return;
					}
					if (_backdropEl) _backdropEl.classList.remove('is-open');
					if (_modalEl) _modalEl.classList.remove('is-open');
					document.body.classList.remove('zora-overlay-lock');
					bootApp(chosen);
				}).catch(function (err) {
					showTestResult(false, '✗ ' + ((err && err.message) || S('连接失败', 'Connection failed')));
					if (connBtn) connBtn.disabled = false;
					if (testBtn) testBtn.disabled = false;
				});
			});
		}
	}

	function openConnectModal(opts) {
		renderConnectModal(opts || {});
		if (_backdropEl) _backdropEl.classList.add('is-open');
		if (_modalEl) _modalEl.classList.add('is-open');
		document.body.classList.add('zora-overlay-lock');
		var focusEl = _modalEl && (_modalEl.querySelector('#zora-sa-token') && !_modalEl.querySelector('#zora-sa-token').value
			? _modalEl.querySelector('#zora-sa-token')
			: _modalEl.querySelector('#zora-sa-endpoint'));
		if (focusEl && typeof focusEl.focus === 'function') {
			try { focusEl.focus(); } catch (e) {}
		}
	}

	/* ---- 8. Command Palette Provider & App Boot ---- */
	function registerStandaloneCommands() {
		if (!window.ZoraShell || typeof window.ZoraShell.registerCommandProvider !== 'function') return;
		window.ZoraShell.registerCommandProvider('standalone', function () {
			var grp = S('独立面板 · 路由器切换', 'Standalone · Routers');
			var nodes = loadNodes();
			var active = getActiveNode();
			var items = [{
				id: 'sa:manage',
				icon: 'action',
				group: grp,
				title: S('打开路由器连接管理器', 'Open Router Connection Manager'),
				kbd: 'API',
				search: 'standalone router connect switch token endpoint 路由器 连接 切换 令牌',
				run: function () { openConnectModal({}); }
			}];
			nodes.forEach(function (n) {
				if (active && active.id === n.id) return;
				items.push({
					id: 'sa:node:' + n.id,
					icon: 'route',
					group: grp,
					title: S('切换路由器 → ', 'Switch Router → ') + n.name,
					kbd: endpointHost(n.endpoint),
					search: ('switch router ' + n.name + ' ' + n.endpoint + ' 切换 路由器').toLowerCase(),
					run: function () { setActiveId(n.id); window.location.reload(); }
				});
			});
			return items;
		});
	}

	function bootApp(node) {
		if (_booting || _booted || !node) return;
		_booting = true;
		var mount = document.getElementById('view');
		syncTopbarConnection(node, 'idle');

		/* Single pre-boot auth/connectivity check so a stale token never fires 12+ parallel 401s and trips the 429 lockout. */
		fetch(node.endpoint + '/api/v1/rpc/capabilities', {
			method: 'POST',
			headers: {
				'Authorization': 'Bearer ' + node.token,
				'Content-Type': 'application/json'
			},
			body: '{}',
			credentials: 'omit'
		}).then(function (resp) {
			if (resp.status === 401) {
				return parseJsonSafe(resp).then(function (doc) {
					_booting = false;
					triggerAuthModal((doc && doc.error) || S('令牌无效或已过期 (HTTP 401)', 'Invalid or expired Bearer token (HTTP 401)'));
					return false;
				});
			}
			if (resp.status === 429) {
				var ra = resp.headers && resp.headers.get ? resp.headers.get('Retry-After') : '';
				_booting = false;
				triggerAuthModal(S('认证失败次数过多，请稍后重试', 'Too many failed auth attempts, retry later') + (ra ? (' (' + ra + 's)') : ''));
				return false;
			}
			if (!resp.ok) {
				return parseJsonSafe(resp).then(function (doc) {
					_booting = false;
					triggerAuthModal((doc && doc.error) || S('无法连接到路由器接口 (HTTP ' + resp.status + ')', 'Router API returned HTTP ' + resp.status));
					return false;
				});
			}
			return true;
		}, function (err) {
			_booting = false;
			triggerAuthModal(S('无法连接路由器：', 'Cannot reach router: ') + ((err && err.message) || String(err)));
			return false;
		}).then(function (ok) {
			if (!ok) return;
			configureWsForNode(node);
			syncTopbarConnection(node, 'connected');
			return Promise.all([
				L.require('menu-zora'),
				L.require('view.zora.overview')
			]).then(function (mods) {
				_booted = true;
				_booting = false;
				registerStandaloneCommands();
				var ViewCls = mods[1];
				var inst = (typeof ViewCls === 'function') ? new ViewCls() : ViewCls;
				return Promise.resolve(inst.load ? inst.load() : undefined).then(function (data) {
					return Promise.resolve(inst.render(data));
				}).then(function (domNode) {
					if (mount && domNode) L.dom.content(mount, domNode);
					if (inst && inst.health && inst.health.hostname) {
						_discoveredHost = String(inst.health.hostname);
						syncTopbarConnection(getActiveNode(), 'connected');
					}
				});
			});
		}).catch(function (err) {
			_booting = false;
			console.error('[Zora Standalone] Failed to boot:', err);
			syncTopbarConnection(node, 'error');
			if (mount) {
				mount.innerHTML = '<div class="zora-sa-boot-err">' +
					esc(S('面板初始化失败：', 'Failed to initialize Zora Standalone Panel: ')) +
					esc((err && err.message) || String(err)) +
					'</div>';
			}
		});
	}

	function init() {
		var connBtn = document.getElementById('zora-btn-conn');
		if (connBtn) {
			connBtn.addEventListener('click', function () { openConnectModal({}); });
		}
		window.addEventListener('zora:lang-changed', function () {
			syncTopbarConnection(getActiveNode(), _booted ? 'connected' : 'idle');
			if (_backdropEl && _backdropEl.classList.contains('is-open')) {
				renderConnectModal({ editId: _editingId });
			}
		});
		var active = getActiveNode();
		if (active && active.endpoint && active.token) {
			bootApp(active);
		} else {
			syncTopbarConnection(null, 'idle');
			openConnectModal({});
		}
	}

	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', init, { once: true });
	} else {
		init();
	}
})();
