'use strict';

/* Loads the LuCI modules of this package in node, with stand-ins for the parts
 * of LuCI they name. A LuCI module is a script that ends in a top-level return
 * and takes its dependencies from 'require' lines; here the script becomes the
 * body of a function whose parameters are those dependencies. */

const fs = require('fs');
const path = require('path');
const fakeDom = require('./dom.js');

const REPO = path.join(__dirname, '..');
const RESOURCES = path.join(REPO, 'htdocs', 'luci-static', 'resources');

const METRIC_UNITS = [ ' ', ' K', ' M', ' G', ' T', ' P', ' E' ];

/**
 * The %m conversion of LuCI's format: a figure with a metric unit prefix.
 *
 * @param {*} param The argument.
 * @param {string} minLength The digits between "%" and the precision, which %m reads as the divisor; "" for 1000.
 * @param {string} precision The precision with its leading dot, or "".
 * @returns {string}
 */
function metric(param, minLength, precision) {
	const mf = minLength ? +minLength : 1000;
	const pr = precision ? ~~(10 * +('0' + precision)) : 2;
	let val = (+param || 0);
	let i;

	for (i = 0; (i < METRIC_UNITS.length) && (val > mf); i++)
		val /= mf;

	return i ? val.toFixed(pr) + METRIC_UNITS[i] + (mf == 1024 ? 'i' : '') : val + ' ';
}

/**
 * LuCI's String.prototype.format for positional arguments, with the
 * conversions %%, %d, %s, %f and %m and with the padding rules of cbi.js. A
 * conversion that this function does not have throws, so that a case cannot
 * pass on text that LuCI makes in another way.
 *
 * @param {string} fmt
 * @param {Array<*>} args
 * @returns {string}
 */
function format(fmt, args) {
	const re = /^(([^%]*)%('.|0|\x20)?(-)?(\d+)?(\.\d+)?(%|b|c|d|u|f|o|s|x|X|q|h|j|t|m))/;
	let str = fmt, out = '', used = 0;

	for (;;) {
		const a = re.exec(str);
		let subst, pad = ' ', minLength, param;

		if (!a)
			break;

		minLength = a[5];

		if (a[7] == '%') {
			out += a[2] + '%';
			str = str.substr(a[1].length);
			continue;
		}

		if (used < args.length)
			param = args[used++];

		if (a[3] && a[3].substr(0, 1) == "'")
			pad = a[3].substr(1, 1);
		else if (a[3])
			pad = a[3];

		if (param === undefined) {
			subst = '';

			if (a[7] == 'm')
				minLength = null;
		}
		else {
			switch (a[7]) {
			case 'd':
				subst = Math.floor(+param || 0).toFixed(0);
				break;

			case 's':
				subst = param;
				break;

			case 'f':
				subst = a[6] ? (+param || 0.0).toFixed(+a[6].substring(1)) : (+param || 0.0);
				break;

			case 'm':
				subst = metric(param, a[5], a[6]);
				minLength = null;
				break;

			default:
				throw new Error('the format stand-in has no conversion %' + a[7]);
			}
		}

		if (minLength) {
			subst = subst.toString();

			for (let i = subst.length; i < minLength; i++)
				subst = (a[4] == '-') ? subst + ' ' : pad + subst;
		}

		out += a[2] + subst;
		str = str.substr(a[1].length);
	}

	return out + str;
}

/**
 * Gives String the format method that LuCI adds in the browser.
 */
function installFormat() {
	Object.defineProperty(String.prototype, 'format', {
		value: function(...args) { return format(String(this), args); },
		configurable: true,
		writable: true
	});
}

/**
 * @typedef {Object} RpcCall
 * @property {string} object Name of the ubus object.
 * @property {string} method Name of the method.
 * @property {Array<*>} args Arguments the caller gave.
 * @property {Object<string, *>} params The arguments by name as the router gets them: built from the declared names as rpc.js does and passed through JSON, which drops a value that is undefined.
 * @property {boolean} nobatch True when the declaration asks for a request of its own.
 */

/**
 * @typedef {Object} FormOption
 * @property {string} option Name of the UCI option.
 * @property {string} tab Name of the tab.
 * @property {string} [title]
 * @property {string} [description]
 * @property {string[]} [keylist] Values of the choices.
 * @property {string[]} [vallist] Labels of the choices.
 * @property {Object<string, *>} data Values by section, as cfgvalue stores them.
 */

/**
 * @typedef {Object} Stage
 * @property {Object} L Stand-in for the LuCI object.
 * @property {Object} rpc Stand-in for the rpc class.
 * @property {Object} poll Stand-in for the poll class.
 * @property {Object} baseclass Stand-in for the base class.
 * @property {Object} dom Stand-in for the dom class.
 * @property {function(string, (Object|Array|string)=, (Array|string)=): Object} E Stand-in for the global E.
 * @property {Object} ui Stand-in for the ui class.
 * @property {Object} uci Stand-in for the uci class; it reads uciData.
 * @property {Object<string, Object<string, Object<string, *>>>} uciData Sections by configuration and name.
 * @property {Object} form Stand-in for the form classes.
 * @property {Object} network Stand-in for the network class.
 * @property {Object<string, string>} errorCodes Sentences given to network.registerErrorCode, by code.
 * @property {Object<string, Object>} protocols Members given to network.registerProtocol, by name.
 * @property {Array<function>} polled Functions in the poll queue.
 * @property {Array<RpcCall>} calls Every rpc call that was made.
 * @property {function(RpcCall): *} answer Decides what an rpc call resolves to; replace it in a test.
 */

const UNMODELLED_RPC_OPTIONS = [ 'expect', 'reject', 'filter' ];

/**
 * A stand-in for rpc.declare with the rules of rpc.js for the parameter
 * object. It has no model of the options expect, reject and filter, which
 * change what a call resolves to, so a declaration with one of them throws.
 *
 * @param {Stage} s
 * @param {Object} options The declaration.
 * @returns {function(...*): Promise<*>}
 */
function declareCall(s, options) {
	UNMODELLED_RPC_OPTIONS.forEach(function(name) {
		if (Object.prototype.hasOwnProperty.call(options, name))
			throw new Error('the rpc stand-in has no model of the option ' + name);
	});

	return function(...args) {
		const params = {};
		let call;

		if (Array.isArray(options.params)) {
			for (let i = 0; i < options.params.length; i++)
				params[options.params[i]] = args[i];
		}
		else if (options.params != null) {
			throw new Error('the rpc stand-in has no model of params that are not a list of names');
		}

		call = {
			object: options.object,
			method: options.method,
			args: args,
			params: JSON.parse(JSON.stringify(params)),
			nobatch: options.nobatch === true
		};

		s.calls.push(call);

		return new Promise(function(resolve) { resolve(s.answer(call)); });
	};
}

/**
 * A stand-in for LuCI's poll class with the rules of luci.js for add and
 * remove. It has no timer: a case runs a function of s.polled itself.
 *
 * @param {Stage} s
 * @returns {Object}
 */
function makePoll(s) {
	return {
		add: function(fn, interval) {
			if (interval == null || interval <= 0)
				interval = null;

			if (isNaN(interval) || typeof fn != 'function')
				throw new TypeError('Invalid argument to LuCI.poll.add()');

			if (s.polled.indexOf(fn) > -1)
				return false;

			s.polled.push(fn);

			return true;
		},
		remove: function(fn) {
			const len = s.polled.length;

			if (typeof fn != 'function')
				throw new TypeError('Invalid argument to LuCI.poll.remove()');

			s.polled = s.polled.filter(function(f) { return f !== fn; });

			return (s.polled.length != len);
		}
	};
}

/**
 * A stand-in for LuCI's uci class: get and sections with the return values of
 * uci.js for a configuration that has no change to save.
 *
 * @param {Stage} s
 * @returns {Object}
 */
function makeUci(s) {
	return {
		get: function(conf, sid, opt) {
			const section = (s.uciData[conf] || {})[sid];

			if (opt == null)
				return section || null;

			return section ? section[opt] : null;
		},
		sections: function(conf, type, cb) {
			const all = s.uciData[conf] || {};
			const list = Object.keys(all).filter(function(name) {
				return !type || all[name]['.type'] == type;
			}).map(function(name) { return Object.assign({}, all[name]); });

			if (typeof cb == 'function')
				list.forEach(function(section) { cb(section, section['.name']); });

			return list;
		}
	};
}

/**
 * Stand-ins for the form classes that the protocol form names. An option has
 * the members of form.js that the form code and the cases use: value, depends,
 * load and cfgvalue, and for a Flag the words for its two states.
 *
 * @param {Stage} s
 * @returns {Object} The classes Value, DynamicList, ListValue and Flag.
 */
function makeForm(s) {
	class Value {
		constructor(name, title, description) {
			this.option = name;
			this.title = title;
			this.description = description;
			this.dependencies = [];
			this.data = {};
		}

		value(key, val) {
			this.keylist ??= [];
			this.keylist.push(String(key));

			this.vallist ??= [];
			this.vallist.push(String(val != null ? val : key));
		}

		depends(...args) {
			this.dependencies.push(args);
		}

		load(section_id) {
			return s.uci.get('network', section_id, this.ucioption ?? this.option);
		}

		cfgvalue(section_id, set_value) {
			if (arguments.length == 2)
				this.data[section_id] = set_value;

			return this.data[section_id];
		}
	}

	class DynamicList extends Value {}

	class ListValue extends Value {}

	class Flag extends Value {
		constructor(name, title, description) {
			super(name, title, description);
			this.enabled = '1';
			this.disabled = '0';
			this.default = this.disabled;
		}
	}

	return { Value: Value, DynamicList: DynamicList, ListValue: ListValue, Flag: Flag };
}

/**
 * A stand-in for a form section: taboption makes the option and keeps it by
 * name.
 *
 * @returns {{options: Object<string, FormOption>, taboption: function(string, function, string, ...string): FormOption}}
 */
function formSection() {
	const section = {
		options: {},
		taboption: function(tab, Cls, name, ...rest) {
			const o = new Cls(name, ...rest);

			o.tab = tab;
			section.options[name] = o;

			return o;
		}
	};

	return section;
}

/**
 * Loads the value of one option for one section in the two steps of form.js:
 * load, then cfgvalue with the loaded value, and gives what cfgvalue returns
 * to the widget.
 *
 * @param {FormOption} o
 * @param {string} section_id
 * @returns {Promise<*>}
 */
function formValue(o, section_id) {
	return Promise.resolve(o.load(section_id)).then(function(value) {
		o.cfgvalue(section_id, value);

		return o.cfgvalue(section_id);
	});
}

/**
 * @returns {Stage} A fresh set of stand-ins.
 */
function stage() {
	const s = {
		polled: [],
		calls: [],
		uciData: {},
		errorCodes: {},
		protocols: {},
		answer: function() { return 4; }
	};

	s.L = {
		isObject: function(v) { return (v != null && typeof v == 'object'); },
		resolveDefault: function(value, def) { return Promise.resolve(value).catch(function() { return def; }); },
		resource: function(name) { return '/luci-static/resources/' + name; },
		url: function(...parts) { return '/cgi-bin/luci/' + parts.join('/'); },
		hasSystemFeature: function() { return true; }
	};

	s.rpc = {
		declare: function(options) { return declareCall(s, options); },
		getStatusText: function(code) { return 'status ' + code; }
	};

	s.poll = makePoll(s);

	s.baseclass = { extend: function(members) { return members; } };

	s.dom = fakeDom.makeDom();
	s.E = function(...args) { return s.dom.create(...args); };
	s.ui = { menu: { load: function() { return Promise.resolve(null); } } };

	s.uci = makeUci(s);
	s.form = makeForm(s);

	s.network = {
		registerPatternVirtual: function() {},
		registerErrorCode: function(code, text) {
			s.errorCodes[code] = text;
			return true;
		},
		registerProtocol: function(name, members) {
			s.protocols[name] = members;
			return members;
		},
		getIfnameOf: function(ifname) { return ifname; }
	};

	return s;
}

/**
 * Evaluates one LuCI module of this package.
 *
 * @param {string} rel Path of the file under htdocs/luci-static/resources.
 * @param {Object<string, *>} deps Value for each name the module uses and does not define.
 * @returns {*} What the module returns.
 */
function load(rel, deps) {
	const src = fs.readFileSync(path.join(RESOURCES, rel), 'utf8');
	const names = Object.keys(deps);
	const fn = new Function(...names, src);

	return fn(...names.map(function(n) { return deps[n]; }));
}

/**
 * Loads the shared module on a stage.
 *
 * @param {Stage} s
 * @returns {Object} The module.
 */
function loadShared(s) {
	return load('hysteria.js', {
		baseclass: s.baseclass,
		rpc: s.rpc,
		poll: s.poll,
		L: s.L,
		_: function(text) { return text; }
	});
}

/**
 * Loads the realtime view on a stage; the view class is returned as the plain
 * object of its members.
 *
 * @param {Stage} s
 * @param {Object} hy The shared module.
 * @returns {Object} The members of the view.
 */
function loadRealtime(s, hy) {
	return load('view/hysteria/realtime.js', {
		view: { extend: function(members) { return members; } },
		dom: s.dom,
		poll: s.poll,
		request: {},
		ui: s.ui,
		hy: hy,
		L: s.L,
		E: s.E,
		_: function(text) { return text; }
	});
}

/**
 * Loads the status page on a stage; the view class is returned as the plain
 * object of its members.
 *
 * @param {Stage} s
 * @param {Object} hy The shared module.
 * @returns {Object} The members of the view.
 */
function loadMultilink(s, hy) {
	return load('view/hysteria/multilink.js', {
		view: { extend: function(members) { return members; } },
		poll: s.poll,
		dom: s.dom,
		ui: s.ui,
		hy: hy,
		L: s.L,
		E: s.E,
		_: function(text) { return text; }
	});
}

/**
 * Loads the protocol class on a stage. The class is returned as the plain
 * object of its members, so a case calls a member with an object of its own
 * as the instance.
 *
 * @param {Stage} s
 * @param {Object} hy The shared module.
 * @returns {Object} The members of the protocol class.
 */
function loadProtocol(s, hy) {
	return load('protocol/hysteria.js', {
		uci: s.uci,
		form: s.form,
		network: s.network,
		hy: hy,
		L: s.L,
		_: function(text) { return text; }
	});
}

/**
 * @param {string} dir Directory under the repository.
 * @returns {string[]} Every file under it, as a path from the repository root with forward slashes.
 */
function filesUnder(dir) {
	const out = [];

	fs.readdirSync(path.join(REPO, dir), { withFileTypes: true }).forEach(function(entry) {
		const rel = dir + '/' + entry.name;

		if (entry.isDirectory())
			filesUnder(rel).forEach(function(f) { out.push(f); });
		else
			out.push(rel);
	});

	return out.sort();
}

/**
 * @param {string} rel Path from the repository root.
 * @returns {string} The text of the file.
 */
function read(rel) {
	return fs.readFileSync(path.join(REPO, rel), 'utf8');
}

installFormat();

module.exports = {
	stage: stage,
	load: load,
	loadShared: loadShared,
	loadRealtime: loadRealtime,
	loadMultilink: loadMultilink,
	loadProtocol: loadProtocol,
	formSection: formSection,
	formValue: formValue,
	dom: fakeDom,
	filesUnder: filesUnder,
	read: read,
	format: format
};
