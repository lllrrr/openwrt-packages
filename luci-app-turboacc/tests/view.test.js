'use strict';

const { ok, eq, summary, read, loadUtils } = require('./lib');

/*
 * The view is an AMD module, so it is loaded here with a hand-written LuCI
 * sandbox: just enough of view/dom/form/poll/rpc/uci/L to execute render()
 * and inspect the resulting widget tree without a browser. Promises are
 * replaced by a synchronous thenable so the whole suite stays linear.
 */

function Sync(value) {
	this.value = value;
}

Sync.prototype.then = function(onFulfilled, onRejected) {
	try {
		return new Sync(onFulfilled ? onFulfilled(this.value) : this.value);
	}
	catch (e) {
		if (onRejected)
			return new Sync(onRejected(e));
		throw e;
	}
};

Sync.prototype.catch = function(onRejected) {
	return this.then(undefined, onRejected);
};

function classes(node) {
	return String(node.attrs['class'] || '').split(/\s+/).filter(Boolean);
}

function hasClass(node, name) {
	return classes(node).indexOf(name) >= 0;
}

function setClass(node, name, enabled) {
	const list = classes(node).filter(function(c) { return c !== name; });

	if (enabled)
		list.push(name);

	node.attrs['class'] = list.join(' ');
}

function matches(node, selector) {
	if (selector[0] === '#')
		return node.attrs.id === selector.slice(1);

	if (selector[0] === '.')
		return hasClass(node, selector.slice(1));

	return node.tag === selector;
}

function find(node, selector) {
	for (const child of node.children) {
		if (child == null || typeof child !== 'object' || child.tag == null)
			continue;

		if (matches(child, selector))
			return child;

		const found = find(child, selector);

		if (found != null)
			return found;
	}

	return null;
}

function E(tag, attrs, children) {
	const node = {
		tag: tag,
		attrs: attrs || {},
		children: children == null ? [] : (Array.isArray(children) ? children : [ children ]),
		parent: null,
		listeners: {},

		querySelector: function(selector) { return find(this, selector); },

		closest: function(selector) {
			let cur = this;

			while (cur != null) {
				if (cur.tag != null && matches(cur, selector))
					return cur;

				cur = cur.parent;
			}

			return null;
		},

		appendChild: function(child) {
			child.parent = this;
			this.children.push(child);
			return child;
		},

		insertBefore: function(child, ref) {
			const index = this.children.indexOf(ref);

			child.parent = this;

			if (index < 0)
				this.children.push(child);
			else
				this.children.splice(index, 0, child);

			return child;
		},

		addEventListener: function(type, fn) {
			(this.listeners[type] = this.listeners[type] || []).push(fn);
		},

		dispatchEvent: function(ev) {
			for (const fn of this.listeners[ev.type] || [])
				fn(ev);

			return true;
		},

		setAttribute: function(name, value) {
			this.attrs[name] = String(value);
		},

		removeAttribute: function(name) {
			delete this.attrs[name];
		},

		classList: {
			contains: function(name) { return hasClass(node, name); },
			add: function(name) { setClass(node, name, true); },
			remove: function(name) { setClass(node, name, false); },
			toggle: function(name, force) {
				const on = force == null ? !hasClass(node, name) : !!force;

				setClass(node, name, on);

				return on;
			}
		}
	};

	for (const child of node.children) {
		if (child != null && typeof child === 'object' && child.tag != null)
			child.parent = node;
	}

	return node;
}

function makeForm() {
	function Option(type, name, title, desc) {
		this.type = type;
		this.name = name;
		this.title = title;
		this.desc = desc;
		this.values = [];
		this.dependsOn = [];
		this.def = null;
		this.rmempty = true;
		this.widget = null;
	}

	Option.prototype.getUIElement = function() {
		return this.widget;
	};

	Option.prototype.value = function(value, label, desc) {
		this.values.push({ value: value, label: label, desc: desc });
		return this;
	};

	Option.prototype.depends = function(field, value) {
		if (field && typeof field === 'object') {
			for (const name of Object.keys(field))
				this.dependsOn.push({ name: name, value: field[name] });
		}
		else {
			this.dependsOn.push({ name: field, value: value });
		}

		return this;
	};

	function Section(type, config, section, title) {
		this.type = type;
		this.config = config;
		this.section = section;
		this.title = title;
		this.options = [];
		this.addremove = true;
	}

	Section.prototype.option = function(OptionType, name, title, desc) {
		const option = new OptionType(name, title, desc);
		this.options.push(option);
		return option;
	};

	function Map(config, title, desc) {
		this.config = config;
		this.title = title;
		this.desc = desc;
		this.sections = [];
	}

	Map.prototype.section = function(SectionType, config, section, title) {
		const node = new Section('section', config, section, title);
		this.sections.push(node);
		return node;
	};

	Map.prototype.renderContents = function() {
		const mapEl = (this.root ??= E('div', { 'class': 'cbi-map' }));

		/* Like the real map, re-rendering replaces every child of the root. */
		mapEl.children = [];
		mapEl.appendChild(E('h2', { 'name': 'content' }, this.title));
		mapEl.appendChild(E('div', { 'class': 'cbi-map-descr' }, this.desc));

		for (const section of this.sections) {
			const sectionEl = E('div', { 'class': 'cbi-section' }, [ E('h3', {}, section.title) ]);

			for (const option of section.options) {
				option.widget = {
					value: (option.name === 'fastpath' && this.fastpath != null)
						? this.fastpath : (option.def != null ? option.def : '0'),
					getValue: function() { return this.value; }
				};

				/* Section() receives the UCI section id in its config slot. */
				sectionEl.appendChild(E('div', {
					'class': 'cbi-value',
					'id': 'cbi-' + this.config + '-' + section.config + '-' + option.name
				}, [
					E('div', { 'id': 'cbid.' + this.config + '.' + section.config + '.' + option.name })
				]));
			}

			mapEl.appendChild(sectionEl);
		}

		return new Sync(mapEl);
	};

	Map.prototype.render = function() {
		return this.renderContents();
	};

	function ListValue(name, title, desc) { Option.call(this, 'ListValue', name, title, desc); }
	ListValue.prototype = Object.create(Option.prototype);

	function RichListValue(name, title, desc) {
		Option.call(this, 'RichListValue', name, title, desc);
	}
	RichListValue.prototype = Object.create(Option.prototype);

	function Flag(name, title, desc) { Option.call(this, 'Flag', name, title, desc); }
	Flag.prototype = Object.create(Option.prototype);

	return {
		Map: Map,
		NamedSection: 'NamedSection',
		ListValue: ListValue,
		RichListValue: RichListValue,
		Flag: Flag,
		maps: []
	};
}

function loadView(options) {
	options = options || {};

	const src = read('htdocs/luci-static/resources/view/turboacc.js');
	const appended = [];
	const polls = [];
	const form = makeForm();

	const document = {
		querySelector: function() { return null; },
		head: { appendChild: function(node) { appended.push(node); } }
	};

	const L = {
		resource: function(path) { return '/luci-static/resources/' + path; },
		bind: function(fn, ctx) { return fn.bind(ctx); },
		resolveDefault: function(promise, fallback) {
			if (promise instanceof Sync)
				return new Sync(promise.value == null ? fallback : promise.value);
			return new Sync(fallback);
		}
	};

	const uci = {
		get: function(config, section, option) {
			if (config === 'turboacc' && section === 'config' && option === 'fastpath')
				return options.fastpath;
			return null;
		}
	};

	const poll = {
		add: function(fn, interval) { polls.push({ fn: fn, interval: interval }); }
	};

	const rpc = {
		declare: function(decl) {
			return function() {
				return new Sync(decl.method === 'getStatus' ? options.status : options.features);
			};
		}
	};

	const view = { extend: function(props) { return props; } };
	const dom = {
		content: function(node, content) {
			node.children = Array.isArray(content) ? content : [ content ];
		}
	};

	const MapClass = form.Map;
	form.Map = function(config, title, desc) {
		const instance = new MapClass(config, title, desc);
		instance.fastpath = options.fastpath;
		form.maps.push(instance);
		return instance;
	};
	form.Map.prototype = MapClass.prototype;

	const instance = new Function(
		'view', 'dom', 'form', 'poll', 'rpc', 'uci', 'L', 'E', 'document', '_', 'utils',
		src
	)(view, dom, form, poll, rpc, uci, L, E, document, function(s) { return s; }, loadUtils());

	return { view: instance, form: form, appended: appended, polls: polls, E: E };
}

function render(features, status, fastpath) {
	const env = loadView({ features: features, status: status, fastpath: fastpath });
	const page = env.view.render([ features, status ]).value;

	return { env: env, page: page, map: env.form.maps[0] };
}

function optionNames(section) {
	return section.options.map(function(o) { return o.name; });
}

function findOption(map, name) {
	for (const section of map.sections) {
		for (const option of section.options) {
			if (option.name === name)
				return option;
		}
	}

	return null;
}

function values(option) {
	return option ? option.values.map(function(v) { return v.value; }) : null;
}

const source = read('htdocs/luci-static/resources/view/turboacc.js');

ok(/^'use strict';$/m.test(source), 'view is strict');
ok(/'require view'/.test(source), 'view requires the LuCI view class');
ok(/'require turboacc\.utils as utils'/.test(source), 'view shares helpers with utils');
ok(!/'require fs'/.test(source), 'view does not touch the filesystem');
ok(!/luci\.sys|luci\.fs/.test(source), 'view has no Lua-specific APIs');
ok(!/#[0-9a-fA-F]{3,8}\b/.test(source), 'view keeps colours out of JavaScript');
ok(source.includes('viewport-fit=cover'), 'view opts into the notch-safe viewport');

/* --- stock OpenWrt: firewall4 flow offloading only ------------------------ */

const stockFeatures = {
	offloading: true,
	offloading_hw: false,
	engines: {},
	cca: [ 'cubic' ],
	target: 'x86/64',
	arch: 'x86_64',
	kernel: '6.6.93'
};

const stockStatus = { engine: 'flow_offloading', hw: false, fullcone: '0', cca: 'cubic' };

const stock = render(stockFeatures, stockStatus, 'flow_offloading');

eq(stock.page.attrs['class'], 'turboacc-page', 'page wraps the map in a styled container');
eq(stock.page.children.length, 1, 'page contains only the form map');
eq(stock.page.children[0].attrs['class'], 'cbi-map', 'form map fills the page');
eq(stock.page.children[0].children[0].tag, 'h2', 'map title is rendered first');
eq(stock.page.children[0].children[0].children, [ 'TurboACC' ], 'map title text');
eq(stock.page.children[0].children[1].attrs['class'], 'cbi-map-descr', 'description follows the title');
eq(stock.page.children[0].children[2].attrs['class'], 'cbi-section turboacc-status',
	'status card follows the description');
eq(stock.page.children[0].children[3].attrs['class'], 'cbi-section',
	'acceleration section follows the status card');

eq(stock.env.appended.length, 1, 'stylesheet injected once');
eq(stock.env.appended[0].attrs.rel, 'stylesheet', 'stylesheet link has rel');
eq(stock.env.appended[0].attrs.href, '/luci-static/resources/view/turboacc/turboacc.css',
	'stylesheet points at the packaged css');
eq(stock.env.appended[0].attrs['data-turboacc-style'], '', 'stylesheet is tagged for dedupe');

eq(stock.env.polls.length, 1, 'status polling registered');
eq(stock.env.polls[0].interval, 5, 'status poll interval is five seconds');

eq(stock.map.sections.length, 1, 'stock system hides the full-cone and CCA sections');
eq(stock.map.sections[0].title, 'Acceleration', 'first section is acceleration');
eq(optionNames(stock.map.sections[0]), [ 'fastpath' ], 'acceleration has only the engine selector');
eq(values(findOption(stock.map, 'fastpath')), [ 'disabled', 'flow_offloading' ],
	'stock system offers disabled and flow offloading only');
eq(findOption(stock.map, 'tcpcca'), null, 'one available algorithm hides the CCA selector');

const card = stock.page.children[0].children[2];
eq(card.children[0].tag, 'h3', 'status card has a heading');
eq(card.children[0].children, [ 'Runtime status' ], 'status card heading text');
eq(card.children[1].tag, 'table', 'status card renders a table');
eq(card.children[1].children[0].children.length, 5, 'status card lists five rows');

const engineCell = card.children[1].children[0].children[0].children[1];
eq(engineCell.children[0].attrs['class'], 'turboacc-dot is-on', 'running engine shows a lit dot');
eq(engineCell.children[1].children, [ 'Flow offloading' ], 'engine row shows the engine name');

const hwCell = card.children[1].children[0].children[1].children[1];
eq(hwCell.children, [ 'Disabled' ], 'software-only offloading reports hardware disabled');

const platformCell = card.children[1].children[0].children[4].children[1];
eq(platformCell.children, [ 'x86/64 · x86_64 · 6.6.93' ], 'platform row joins target, arch and kernel');

const nftFullcone = render(stockFeatures,
	{ engine: 'flow_offloading', hw: false, fullcone: 'nft', cca: 'cubic' }, 'flow_offloading');
const fullconeCell = nftFullcone.page.children[0].children[2].children[1].children[0].children[2].children[1];
eq(fullconeCell.children, [ 'FULLCONENAT (nftables)' ],
	'status card understands the runtime full-cone mode names');

/* --- narrow screens: collapsible status heading --------------------------- */

const previousWindow = global.window;

global.window = {
	matchMedia: function() {
		return { matches: true, addEventListener: function() {} };
	}
};

try {
	const narrow = render(stockFeatures, stockStatus, 'flow_offloading');
	const narrowCard = narrow.page.children[0].children[2];
	const narrowHeading = narrowCard.children[0];

	ok(hasClass(narrowCard, 'is-collapsed'), 'narrow viewport folds the status card');
	eq(narrowHeading.attrs.role, 'button', 'narrow status heading becomes a toggle');
	eq(narrowHeading.attrs['aria-expanded'], 'false', 'collapsed status announces its state');

	narrowHeading.dispatchEvent({ type: 'click' });
	ok(!hasClass(narrowCard, 'is-collapsed'), 'tapping the heading expands the status card');
	eq(narrowHeading.attrs['aria-expanded'], 'true', 'expanded status announces its state');

	let prevented = false;

	narrowHeading.dispatchEvent({
		type: 'keydown',
		key: 'Enter',
		preventDefault: function() { prevented = true; }
	});
	ok(hasClass(narrowCard, 'is-collapsed'), 'Enter toggles the status card');
	ok(prevented, 'activating the heading prevents the default key action');
}
finally {
	if (previousWindow === undefined)
		delete global.window;
	else
		global.window = previousWindow;
}

/* --- Save & Apply re-renders the map without dropping the status card ----- */

const saved = render(stockFeatures, stockStatus, 'flow_offloading');

saved.map.renderContents();

eq(saved.page.children[0].children[2].attrs['class'], 'cbi-section turboacc-status',
	'status card stays visible when Save & Apply re-renders the form');
eq(saved.page.children[0].children[3].attrs['class'], 'cbi-section',
	'acceleration section remains after the status card');


/* --- MediaTek: HNAT, WED and nftables full-cone --------------------------- */

const mediaTekFeatures = {
	offloading: true,
	offloading_hw: true,
	offloading_hw_ipv6: true,
	engines: { mediatek_hnat: true },
	fullcone_nft: true,
	fullcone_broadcom: false,
	wed: true,
	cca: [ 'cubic', 'bbr' ]
};

const mediaTek = render(mediaTekFeatures,
	{ engine: 'mediatek_hnat', hw: true, fullcone: '1', cca: 'bbr' }, 'mediatek_hnat');

const mediaTekHwCell =
	mediaTek.page.children[0].children[2].children[1].children[0].children[1].children[1];
eq(mediaTekHwCell.children, [ 'Enabled' ],
	'MediaTek HNAT reports hardware offload as enabled');

eq(mediaTek.map.sections.length, 3, 'MediaTek system shows the full-cone section');
eq(mediaTek.map.sections.map(function(s) { return s.title; }),
	[ 'Acceleration', 'Full-cone NAT', 'TCP congestion control' ], 'section order');
eq(values(findOption(mediaTek.map, 'fastpath')),
	[ 'disabled', 'flow_offloading', 'mediatek_hnat' ], 'engine list includes HNAT');
eq(values(findOption(mediaTek.map, 'fastpath_fo_hw')), [], 'hardware offload is a flag');
eq(findOption(mediaTek.map, 'fastpath_fo_hw').dependsOn,
	[ { name: 'fastpath', value: 'flow_offloading' } ], 'hardware offload only applies to flow offloading');
eq(findOption(mediaTek.map, 'fastpath_fo_hw_ipv6').dependsOn,
	[ { name: 'fastpath_fo_hw', value: '1' } ], 'IPv6 hardware offload requires hardware offload');
eq(values(findOption(mediaTek.map, 'fastpath_fo_hw_ipv6')), [], 'IPv6 hardware offload is a flag');
eq(findOption(mediaTek.map, 'fastpath_mh_eth_hnat').dependsOn,
	[ { name: 'fastpath', value: 'mediatek_hnat' } ], 'HNAT flag only applies to HNAT');
eq(findOption(mediaTek.map, 'fastpath_mh_eth_hnat_v6').dependsOn,
	[ { name: 'fastpath_mh_eth_hnat', value: '1' } ], 'IPv6 HNAT requires ethernet HNAT');
eq(findOption(mediaTek.map, 'fastpath_mh_eth_hnat_wed').dependsOn,
	[ { name: 'fastpath', value: 'flow_offloading' }, { name: 'fastpath_fo_hw', value: '1' } ],
	'WED is offered for hardware flow offloading only');
eq(values(findOption(mediaTek.map, 'fullcone')), [ '0', '1' ],
	'full-cone offers nftables mode when fw4 supports it');
eq(values(findOption(mediaTek.map, 'tcpcca')), [ 'cubic', 'bbr' ], 'cca dropdown lists both algorithms');

/* --- engines not currently installable stay selectable -------------------- */

const retained = render({ offloading: true, engines: {} }, {}, 'shortcut_fe_cm');

eq(values(findOption(retained.map, 'fastpath')),
	[ 'disabled', 'flow_offloading', 'shortcut_fe_cm' ],
	'a configured engine stays selectable when its module is missing');

/* --- QCA NSS on a firmware without firewall4 flow offloading -------------- */

const qca = render({ offloading: false, engines: { qca_nss_ecm: true }, cca: [ 'cubic' ] }, {}, 'qca_nss_ecm');

eq(values(findOption(qca.map, 'fastpath')), [ 'disabled', 'qca_nss_ecm' ],
	'engine list adapts when flow offloading is unavailable');

/* --- QCA NSS held back by the NSS tier ------------------------------------ */

const blockedFeatures = {
	offloading: false,
	engines: { qca_nss_ecm: true },
	nss_ecm_ready: false,
	cca: [ 'cubic' ]
};

const blocked = render(blockedFeatures,
	{ engine: null, deferred: 'qca_nss_ecm', cca: 'cubic' }, 'qca_nss_ecm');
const blockedOption = findOption(blocked.map, 'fastpath');

eq(values(blockedOption), [ 'disabled', 'qca_nss_ecm' ],
	'a tier-blocked engine stays selectable while it is configured');
ok(/wired tier/.test(blockedOption.values[1].desc),
	'the blocked engine explains which tier enables it');

const blockedEngineCell =
	blocked.page.children[0].children[2].children[1].children[0].children[0].children[1];

eq(blockedEngineCell.children[0].attrs['class'], 'turboacc-dot is-off',
	'a deferred engine keeps the status dot off');
eq(blockedEngineCell.children[1].children,
	[ 'Not running · waiting for the full NSS tier' ],
	'the status card explains why the engine is idle');

const blockedIdle = render(blockedFeatures, { engine: null, cca: 'cubic' }, 'disabled');

eq(values(findOption(blockedIdle.map, 'fastpath')), [ 'disabled' ],
	'the QCA engine is hidden while the tier holds it back');

const readyFeatures = {
	offloading: false,
	engines: { qca_nss_ecm: true },
	nss_ecm_ready: true,
	cca: [ 'cubic' ]
};

const ready = render(readyFeatures, {}, 'qca_nss_ecm');
const readyOption = findOption(ready.map, 'fastpath');

eq(values(readyOption), [ 'disabled', 'qca_nss_ecm' ],
	'the QCA engine is offered once the tier starts ECM');
ok(!/wired tier/.test(readyOption.values[1].desc),
	'the full tier adds no warning to the engine description');

/* --- hardware offload is inherent to vendor hardware engines -------------- */

const qcaHardware = render(readyFeatures,
	{ engine: 'qca_nss_ecm', hw: true, cca: 'cubic' }, 'qca_nss_ecm');
const qcaHardwareHwCell =
	qcaHardware.page.children[0].children[2].children[1].children[0].children[1].children[1];

eq(qcaHardwareHwCell.children, [ 'Enabled' ],
	'QCA NSS ECM reports hardware offload as enabled');

/* --- engines without sub-options leave room below the section ------------- */

const sparsePage = qca.page.children[0];
const sparseSection = sparsePage.querySelector('#cbi-turboacc-config-fastpath')
	.closest('.cbi-section');

ok(hasClass(sparseSection, 'turboacc-sparse'),
	'the QCA NSS ECM engine pads the acceleration section');

const engineWidget = findOption(qca.map, 'fastpath').widget;

engineWidget.value = 'disabled';
sparsePage.dispatchEvent({ type: 'widget-change' });
ok(hasClass(sparseSection, 'turboacc-sparse'),
	'the disabled engine pads the acceleration section');

engineWidget.value = 'flow_offloading';
sparsePage.dispatchEvent({ type: 'widget-change' });
ok(!hasClass(sparseSection, 'turboacc-sparse'),
	'engines with sub-options drop the extra padding');

/* --- stylesheet: theme neutral and dark-mode aware ------------------------ */

const css = read('htdocs/luci-static/resources/view/turboacc/turboacc.css');

ok(css.includes(':root[data-darkmode="true"]'), 'dark rules cover luci-theme-bootstrap');
ok(css.includes(':root[data-argon-mode="dark"]'), 'dark rules cover luci-theme-argon 3.x');
ok(/prefers-color-scheme:\s*dark/.test(css), 'dark rules honour the system preference');
ok(/:not\(\[data-argon-mode="light"\]\)/.test(css),
	'system preference does not override an explicit argon light choice');
ok(/:not\(\[data-darkmode="false"\]\)/.test(css),
	'system preference does not override an explicit bootstrap light choice');
ok(!/!important/.test(css), 'stylesheet never forces values with !important');
ok(!/^\s*body\s*\{/m.test(css), 'stylesheet does not restyle the page body');
ok(!/\bbackground-color\s*:/.test(css), 'stylesheet leaves page backgrounds to the theme');
ok(/\.turboacc-page \.cbi-section\.turboacc-sparse\s*\{/.test(css),
	'stylesheet pads sections that have no sub-options');
ok(/\.turboacc-status\.is-collapsed\s*>\s*\.turboacc-status-table/.test(css),
	'stylesheet folds the status table when collapsed');
ok(/body:has\(\.turboacc-page\) \.cbi-page-actions/.test(css),
	'stylesheet stacks the footer actions only on this page');
ok(/body:has\(\.turboacc-page\) #modal_overlay \.modal/.test(css),
	'stylesheet turns dialogs into bottom sheets on this page');
ok(/env\(safe-area-inset-bottom/.test(css),
	'stylesheet reserves the bottom safe area for notched screens');
ok(/\.turboacc-page \.cbi-value-field/.test(css),
	'stylesheet stacks form labels and fields on narrow screens');

summary('view.test.js');
